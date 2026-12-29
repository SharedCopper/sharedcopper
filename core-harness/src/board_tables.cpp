/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the tables KiCad makes of a board, drill maps, and drill symbols (board_tables.h).
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "board_tables.h"
#include "capture.h"
#include "collab.h"
#include "harness.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <board_tables/generated_table_schema.h>
#include <drill/drill_chart_model.h>
#include <drill/drill_enumerator.h>
#include <drill/drill_symbol_assigner.h>
#include <footprint.h>
#include <pad.h>
#include <pcb_drill_chart.h>
#include <pcb_drill_map.h>
#include <pcb_stackup_table.h>
#include <pcb_table.h>
#include <pcb_tablecell.h>
#include <pcb_track.h>
#include <plotters/drill_markers.h>
#include <tool/tool_manager.h>
#include <tools/pcb_selection_tool.h>
#include <view/view.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <map>
#include <memory>
#include <set>
#include <sstream>
#include <vector>

using json = nlohmann::json;

// (A board's units are nm, and so are the lengths here)

// (board_characteristics_table.cpp has no header)
extern PCB_TABLE* Build_Board_Characteristics_Table( BOARD* aBoard, EDA_UNITS aDisplayUnits );

namespace
{
std::string utf8( const wxString& aText )
{
    return std::string( aText.utf8_str() );
}


std::string err( const std::string& aText )
{
    return json{ { "ok", false }, { "error", aText } }.dump();
}


std::string kiidStr( const BOARD_ITEM& aItem )
{
    return utf8( aItem.m_Uuid.AsString() );
}


BOARD* boardOf( int aBoard )
{
    BOARD* board = SHAREDCOPPER::GetBoard( aBoard );
    return board && !board->IsFootprintHolder() ? board : nullptr;
}


PCB_GENERATED_TABLE* tableOf( BOARD* aBoard, const json& aReq )
{
    if( !aBoard || !aReq.is_object() || !aReq.contains( "kiid" ) || !aReq["kiid"].is_string() )
        return nullptr;

    BOARD_ITEM* item = aBoard->ResolveItem( KIID( aReq["kiid"].get<std::string>() ), true );

    // (one of its cells stands for it)
    if( item && item->Type() == PCB_TABLECELL_T )
        item = static_cast<BOARD_ITEM*>( item->GetParent() );

    return item && IsGeneratedTableType( item->Type() ) ? static_cast<PCB_GENERATED_TABLE*>( item ) : nullptr;
}


/// PCB_CONTROL::pickDocumentationLayer(): the active layer, or else the first one that will do
PCB_LAYER_ID documentationLayer( const BOARD& aBoard, int aActive, const std::function<bool( PCB_LAYER_ID )>& aFree )
{
    const LSET layers = DocumentationLayers() & aBoard.GetEnabledLayers();

    if( aActive >= 0 && aActive < PCB_LAYER_ID_COUNT && layers.Contains( ToLAYER_ID( aActive ) )
        && aFree( ToLAYER_ID( aActive ) ) )
    {
        return ToLAYER_ID( aActive );
    }

    for( PCB_LAYER_ID layer : layers.Seq() )
    {
        if( aFree( layer ) )
            return layer;
    }

    return UNDEFINED_LAYER;
}


EDA_UNITS unitsOf( const json& aReq )
{
    const std::string units = aReq.value( "units", std::string( "mm" ) );
    return units == "in" ? EDA_UNITS::INCH : units == "mils" ? EDA_UNITS::MILS : EDA_UNITS::MM;
}


/// The ids of @a aTable's cells that weren't in @a aBefore come from its own id and what they report
void nameNewCells( PCB_GENERATED_TABLE& aTable, const std::set<KIID>& aBefore )
{
    std::set<KIID> used;

    for( PCB_TABLECELL* cell : aTable.GetCells() )
        used.insert( cell->m_Uuid );

    for( int row = 0; row < aTable.GetRowCount(); ++row )
    {
        const auto     key = aTable.RowKeys().find( row );
        const wxString what = key != aTable.RowKeys().end() ? wxString::FromUTF8( key->second )
                              : row == 0                    ? wxString( wxT( "heading" ) )
                                                            : wxString( wxT( "trailer" ) );

        for( int col = 0; col < aTable.GetColCount(); ++col )
        {
            PCB_TABLECELL* cell = aTable.GetCell( row, col );

            if( !cell || aBefore.count( cell->m_Uuid ) )
                continue;

            const int column = col < (int) aTable.Columns().size() ? aTable.Columns()[col].m_Id : -1;

            for( int n = 0;; ++n )
            {
                const KIID id = KIID::FromDeterministicString( wxString::Format(
                        wxT( "%s/%s/%d/%d" ), aTable.m_Uuid.AsString(), what, column, n ) );

                if( used.count( id ) )
                    continue;

                used.erase( cell->m_Uuid );
                used.insert( id );
                cell->SetUuid( id );
                break;
            }
        }
    }
}


/// RefreshGeneratedTables(), but the board's drill symbols stay as they are: a copy of the board that kept the symbols
/// of new holes would differ from one that works them out later. Returns the tables that changed.
std::vector<BOARD_ITEM*> refreshTables( BOARD& aBoard )
{
    std::vector<BOARD_ITEM*> rebuilt;

    for( BOARD_ITEM* item : aBoard.Drawings() )
    {
        if( !IsGeneratedTableType( item->Type() ) )
            continue;

        PCB_GENERATED_TABLE* table = static_cast<PCB_GENERATED_TABLE*>( item );

        if( !table->IsStale( aBoard ) )
            continue;

        std::set<KIID> before;

        for( PCB_TABLECELL* cell : table->GetCells() )
            before.insert( cell->m_Uuid );

        table->RebuildCells( aBoard );
        nameNewCells( *table, before );
        rebuilt.push_back( table );
    }

    return rebuilt;
}


/// What the marks of a board's drill maps were last drawn from
struct DRAWN
{
    uint64_t                              generation = 0;
    uint64_t                              profile = 0;
    LSET                                  layers;
    std::vector<std::pair<VECTOR2I, int>> maps;

    bool operator==( const DRAWN& aOther ) const = default;
};

std::map<int, DRAWN> g_drawn;

/// The holes and the symbols a board had when DrillSymbolsToKeep() last looked
std::map<int, std::pair<uint64_t, uint64_t>> g_kept;


/// @a aColumns, and after them the others the table could have
json columnsJson( const PCB_GENERATED_TABLE& aTable, const std::vector<GENERATED_TABLE_COLUMN>& aColumns )
{
    const GENERATED_TABLE_SCHEMA& schema = aTable.Schema();
    json                          columns = json::array();
    std::set<int>                 placed;

    const auto add = [&]( const GENERATED_TABLE_COLUMN& aColumn, bool aShown )
    {
        const GENERATED_TABLE_COLUMN_DEF* def = schema.Find( aColumn.m_Id );

        if( !def )
            return;

        placed.insert( aColumn.m_Id );
        columns.push_back( { { "id", def->m_Token },
                             { "label", utf8( wxGetTranslation( wxString( def->m_Label ? def->m_Label : def->m_Heading ) ) ) },
                             { "heading", utf8( aColumn.m_Heading ) },
                             { "align", GeneratedTableAlignToken( aColumn.m_Align ) },
                             { "width", aColumn.m_Width },
                             { "shown", aShown } } );
    };

    for( const GENERATED_TABLE_COLUMN& column : aColumns )
        add( column, column.m_Visible );

    for( const GENERATED_TABLE_COLUMN_DEF& def : schema.Defs() )
    {
        if( !placed.count( def.m_Id ) )
            add( schema.DefaultColumn( def.m_Id ), false );
    }

    return columns;
}


json tableControls( const PCB_GENERATED_TABLE& aTable )
{
    const auto width = []( const STROKE_PARAMS& aStroke )
    {
        return aStroke.GetWidth() >= 0 ? json( aStroke.GetWidth() ) : json( nullptr );
    };

    json c = { { "layer", (int) aTable.GetLayer() },
               { "locked", aTable.IsLocked() },
               { "units", GeneratedTableUnitsToken( aTable.GetUnits() ) },
               { "precision", aTable.GetPrecision() },
               { "columns", columnsJson( aTable, aTable.AllColumns() ) },
               { "border", aTable.StrokeExternal() },
               { "headerBorder", aTable.StrokeHeaderSeparator() },
               { "borderWidth", width( aTable.GetBorderStroke() ) },
               { "rowSeparators", aTable.StrokeRows() },
               { "colSeparators", aTable.StrokeColumns() },
               { "separatorsWidth", width( aTable.GetSeparatorsStroke() ) } };

    if( aTable.Type() == PCB_DRILL_CHART_T )
    {
        const PCB_DRILL_CHART&    chart = static_cast<const PCB_DRILL_CHART&>( aTable );
        const DRILL_CHART_FILTER& filter = chart.Filter();

        c["totals"] = chart.GetShowTotals();
        c["filter"] = { { "plated", filter.m_Plated },       { "nonPlated", filter.m_NonPlated },
                        { "vias", filter.m_Vias },           { "slots", filter.m_Slots },
                        { "backdrills", filter.m_Backdrills }, { "castellated", filter.m_Castellated } };
    }

    return c;
}


/// DIALOG_GENERATED_TABLE_PROPERTIES::TransferDataFromWindow(), without the commit: "" or why not, with nothing changed
std::string applyControls( BOARD& aBoard, PCB_GENERATED_TABLE& aTable, const json& c, bool aTry )
{
    if( !c.is_object() || !c.contains( "columns" ) || !c["columns"].is_array() )
        return "The table's settings don't match it.";

    const GENERATED_TABLE_SCHEMA&       schema = aTable.Schema();
    std::vector<GENERATED_TABLE_COLUMN> placed, shown;
    std::set<int>                       had;

    for( const GENERATED_TABLE_COLUMN& column : aTable.AllColumns() )
        had.insert( column.m_Id );

    for( const json& j : c["columns"] )
    {
        const GENERATED_TABLE_COLUMN_DEF* def =
                j.is_object() ? schema.FindToken( wxString::FromUTF8( j.value( "id", std::string() ) ) ) : nullptr;

        if( !def )
            return "The table has no such column.";

        GENERATED_TABLE_COLUMN column = schema.DefaultColumn( def->m_Id );
        const double           width = j.value( "width", 0.0 );

        column.m_Heading = wxString::FromUTF8( j.value( "heading", std::string() ) );
        column.m_Visible = j.value( "shown", false );
        GeneratedTableAlignFromToken( wxString::FromUTF8( j.value( "align", std::string() ) ), column.m_Align );

        if( !( width >= 0 && width <= GENERATED_TABLE_MAX_COLUMN_WIDTH ) )
            return "A column's width must be from 0 to 1000 mm.";

        column.m_Width = (int) std::llround( width );

        // (one the table never had and nobody chose stays out)
        if( column.m_Visible || had.count( column.m_Id ) )
            placed.push_back( column );

        if( column.m_Visible )
            shown.push_back( column );
    }

    if( shown.empty() )
        return "Show at least one column.";

    if( !schema.Validate( shown ) )
        return "The columns are too wide in total.";

    const int layer = c.value( "layer", -1 );

    if( layer < 0 || layer >= PCB_LAYER_ID_COUNT || !aBoard.IsLayerEnabled( ToLAYER_ID( layer ) )
        || !DocumentationLayers().Contains( ToLAYER_ID( layer ) ) )
    {
        return "Choose one of the board's documentation layers.";
    }

    GENERATED_TABLE_UNITS units = aTable.GetUnits();

    if( !GeneratedTableUnitsFromToken( wxString::FromUTF8( c.value( "units", std::string() ) ), units ) )
        return "Choose the table's units.";

    const auto stroke = [&]( const STROKE_PARAMS& aStroke, bool aOn, const char* aWidth )
    {
        STROKE_PARAMS out = aStroke;
        const bool    given = c.contains( aWidth ) && c[aWidth].is_number();
        out.SetWidth( !aOn ? -1 : given ? std::max( 0, (int) std::llround( c[aWidth].get<double>() ) ) : 0 );
        return out;
    };

    if( aTry )
        return "";

    if( aTable.Type() == PCB_DRILL_CHART_T )
    {
        PCB_DRILL_CHART&    chart = static_cast<PCB_DRILL_CHART&>( aTable );
        DRILL_CHART_FILTER& filter = chart.Filter();
        const json          f = c.value( "filter", json::object() );

        filter.m_Plated = f.value( "plated", filter.m_Plated );
        filter.m_NonPlated = f.value( "nonPlated", filter.m_NonPlated );
        filter.m_Vias = f.value( "vias", filter.m_Vias );
        filter.m_Slots = f.value( "slots", filter.m_Slots );
        filter.m_Backdrills = f.value( "backdrills", filter.m_Backdrills );
        filter.m_Castellated = f.value( "castellated", filter.m_Castellated );
        chart.SetShowTotals( c.value( "totals", chart.GetShowTotals() ) );
    }

    aTable.SetLayer( ToLAYER_ID( layer ) );
    aTable.SetLocked( c.value( "locked", false ) );
    aTable.SetUnits( units );
    aTable.SetPrecision( c.value( "precision", aTable.GetPrecision() ) );
    aTable.SetColumns( placed );

    const bool border = c.value( "border", false ), header = c.value( "headerBorder", false );
    const bool rows = c.value( "rowSeparators", false ), cols = c.value( "colSeparators", false );

    aTable.SetStrokeExternal( border );
    aTable.SetStrokeHeaderSeparator( header );
    aTable.SetStrokeRows( rows );
    aTable.SetStrokeColumns( cols );
    aTable.SetBorderStroke( stroke( aTable.GetBorderStroke(), border || header, "borderWidth" ) );
    aTable.SetSeparatorsStroke( stroke( aTable.GetSeparatorsStroke(), rows || cols, "separatorsWidth" ) );

    std::set<KIID> before;

    for( PCB_TABLECELL* cell : aTable.GetCells() )
        before.insert( cell->m_Uuid );

    aTable.RebuildCells( aBoard );
    nameNewCells( aTable, before );
    return "";
}


/// One of DRILL_MARKERS' marks as an SVG path, in a circle of radius 1000 about the origin
std::string shapePath( int aIndex )
{
    std::ostringstream path;

    for( const DRILL_MARKERS::MARKER_PART& part :
         DRILL_MARKERS::BuildMarker( VECTOR2I( 0, 0 ), 1000, DRILL_MARKERS::CuratedShape( aIndex ) ) )
    {
        // (about the middle)
        if( part.m_Type == DRILL_MARKERS::MARKER_PART::CIRCLE )
        {
            const int r = part.m_Radius;
            path << "M" << -r << " 0a" << r << " " << r << " 0 1 0 " << 2 * r << " 0a" << r << " " << r << " 0 1 0 "
                 << -2 * r << " 0";
            continue;
        }

        for( size_t i = 0; i < part.m_Points.size(); ++i )
            path << ( i ? "L" : "M" ) << part.m_Points[i].x << " " << part.m_Points[i].y;
    }

    return path.str();
}
} // namespace


std::string SHAREDCOPPER::PlaceBoardTable( int aBoard, const std::string& aJson )
{
    BOARD*     board = boardOf( aBoard );
    const json req = json::parse( aJson, nullptr, false );

    if( !board || !req.is_object() )
        return err( "bad request" );

    const std::string  kind = req.value( "kind", std::string() );
    const PCB_LAYER_ID layer = documentationLayer( *board, req.value( "layer", -1 ),
                                                   []( PCB_LAYER_ID )
                                                   {
                                                       return true;
                                                   } );

    if( layer == UNDEFINED_LAYER )
        return err( "The board has no layer for drawings or comments. Turn one on in Board Setup." );

    std::unique_ptr<PCB_TABLE> table;
    wxString                   message;

    if( kind == "characteristics" )
    {
        table.reset( Build_Board_Characteristics_Table( board, unitsOf( req ) ) );
        message = _( "Place Board Characteristics" );

        for( PCB_TABLECELL* cell : table->GetCells() )
            cell->SetLayer( layer );
    }
    else if( kind == "stackup" || kind == "drillChart" )
    {
        std::unique_ptr<PCB_GENERATED_TABLE> generated;

        if( kind == "stackup" )
            generated = std::make_unique<PCB_STACKUP_TABLE>( board );
        else
            generated = std::make_unique<PCB_DRILL_CHART>( board );

        generated->SetUnits( ToGeneratedTableUnits( unitsOf( req ) ) );
        generated->SetLayer( layer );
        generated->RebuildCells( *board );
        message = kind == "stackup" ? _( "Place Board Stackup Table" ) : _( "Place Drill Chart" );
        table = std::move( generated );
    }
    else
    {
        return err( "no such table" );
    }

    table->SetLayer( layer );
    table->SetPosition( VECTOR2I( KiROUND( req.value( "x", 0.0 ) ), KiROUND( req.value( "y", 0.0 ) ) ) );

    const std::string kiid = kiidStr( *table );
    json              begun = json::parse( EditPlaceDrag( aBoard,
                                                          [&]
                                                          {
                                                              json r = PushEdit(
                                                                      aBoard,
                                                                      [&]( BOARD_COMMIT& c )
                                                                      {
                                                                          c.Add( table.release() );
                                                                      },
                                                                      message );
                                                              r["kiids"] = { kiid };
                                                              return r.dump();
                                                          } ),
                                           nullptr, false );

    if( begun.is_object() && begun.value( "ok", false ) )
        begun["layer"] = (int) layer;

    return begun.dump();
}


std::string SHAREDCOPPER::AddDrillMap( int aBoard, const std::string& aJson )
{
    BOARD*     board = boardOf( aBoard );
    const json req = json::parse( aJson, nullptr, false );

    if( !board || !req.is_object() )
        return err( "bad request" );

    // Two maps on one layer would draw their marks over each other
    const PCB_LAYER_ID layer = documentationLayer( *board, req.value( "layer", -1 ),
                                                   [&]( PCB_LAYER_ID aLayer )
                                                   {
                                                       return board->DrillMapsOnLayer( aLayer ).empty();
                                                   } );

    if( layer == UNDEFINED_LAYER )
        return err( "Every layer for drawings and comments already has a drill map." );

    auto map = std::make_unique<PCB_DRILL_MAP>( board );
    map->SetLayer( layer );

    const std::string kiid = kiidStr( *map );
    json              r = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& c )
            {
                c.Add( map.release() );
            },
            _( "Place Drill Map" ) );

    r["kiid"] = kiid;
    r["layer"] = (int) layer;
    return r.dump();
}


std::string SHAREDCOPPER::BoardTableProperties( int aBoard, const std::string& aJson )
{
    BOARD*               board = boardOf( aBoard );
    PCB_GENERATED_TABLE* table = tableOf( board, json::parse( aJson, nullptr, false ) );

    if( !table )
        return err( "This table isn't on the board any more." );

    json layers = json::array();

    for( PCB_LAYER_ID layer : LSET( DocumentationLayers() & board->GetEnabledLayers() ).Seq() )
        layers.push_back( { { "id", (int) layer }, { "name", utf8( board->GetLayerName( layer ) ) } } );

    return json{ { "ok", true },
                 { "type", table->Type() == PCB_DRILL_CHART_T ? "drillChart" : "stackup" },
                 { "layers", layers },
                 { "defaults", columnsJson( *table, table->Schema().Defaults() ) },
                 { "lineWidth", board->GetDesignSettings().GetLineThickness( table->GetLayer() ) },
                 { "controls", tableControls( *table ) } }
            .dump();
}


std::string SHAREDCOPPER::BoardSetTableProperties( int aBoard, const std::string& aJson )
{
    BOARD*               board = boardOf( aBoard );
    const json           req = json::parse( aJson, nullptr, false );
    PCB_GENERATED_TABLE* table = tableOf( board, req );

    if( !table )
        return err( "This table isn't on the board any more." );

    const json        controls = req.value( "controls", json() );
    const std::string wrong = applyControls( *board, *table, controls, true );

    if( !wrong.empty() )
        return err( wrong );

    return PushEdit(
                   aBoard,
                   [&]( BOARD_COMMIT& c )
                   {
                       c.Modify( table );
                       applyControls( *board, *table, controls, false );
                   },
                   wxString::Format( _( "Edit %s" ), table->GetFriendlyName() ) )
            .dump();
}


std::string SHAREDCOPPER::BoardDrillSymbols( int aBoard )
{
    BOARD* board = boardOf( aBoard );

    if( !board )
        return err( "bad board handle" );

    const DRILL_SYMBOL_PROFILE& profile = board->GetDesignSettings().GetDrillSymbolProfile();
    DRILL_CHART_MODEL           model( profile );

    model.Build( *board, EnumerateDrillSpans( *board ) );

    const std::shared_ptr<const DRILL_SYMBOL_CACHE> cache = board->DrillSymbolCache();
    json                                            groups = json::array(), shapes = json::array();

    for( const DRILL_CHART_GROUP& group : model.Groups() )
    {
        DRILL_SYMBOL_ASSIGNMENT symbol = group.m_Symbol;

        if( const auto it = cache->m_ByGroup.find( group.m_SymbolKey ); it != cache->m_ByGroup.end() )
            symbol = it->second;

        std::set<std::string> items;

        for( const DRILL_OPERATION_ID& member : group.m_Members )
            items.insert( utf8( member.m_Owner.AsString() ) );

        json row = { { "key", group.m_SymbolKey },
                     { "mark", DrillMarkModeToken( symbol.m_MarkMode ) },
                     { "shape", symbol.m_ShapeIndex },
                     { "letter", utf8( symbol.m_Letter ) },
                     { "description", utf8( symbol.m_Description ) },
                     { "diameter", group.m_Diameter },
                     { "plated", !group.m_NotPlated },
                     { "from", utf8( board->GetLayerName( group.m_TopLayer ) ) },
                     { "to", utf8( board->GetLayerName( group.m_BottomLayer ) ) },
                     { "backdrill", group.m_Kind != DRILL_OP_KIND::PRIMARY_DRILL },
                     { "operations", group.m_OperationCount },
                     { "sites", group.m_SiteCount },
                     { "items", items } };

        if( group.m_IsSlot )
            row["slot"] = { group.m_SizeXY.x, group.m_SizeXY.y };

        groups.push_back( row );
    }

    for( int i = 0; i < DRILL_MARKERS::CuratedShapeCount(); ++i )
        shapes.push_back( shapePath( i ) );

    return json{ { "ok", true }, { "frozen", profile.GetFreezeAssignments() }, { "groups", groups }, { "shapes", shapes } }
            .dump();
}


json SHAREDCOPPER::DrillSymbolsToKeep( int aBoard )
{
    BOARD* board = boardOf( aBoard );
    json   symbols = json::object();

    if( !board || !board->GetDesignSettings().GetDrillSymbolProfile().GetFreezeAssignments() )
        return symbols;

    if( std::none_of( board->Drawings().begin(), board->Drawings().end(),
                      []( const BOARD_ITEM* aItem )
                      {
                          return aItem->Type() == PCB_DRILL_CHART_T || aItem->Type() == PCB_DRILL_MAP_T;
                      } ) )
    {
        return symbols;
    }

    // (the same holes as last time have their symbols)
    const DRILL_SYMBOL_PROFILE&         profile = board->GetDesignSettings().GetDrillSymbolProfile();
    const std::pair<uint64_t, uint64_t> now( board->GetDrillModelGeneration(), profile.Fingerprint() );

    if( const auto it = g_kept.find( aBoard ); it != g_kept.end() && it->second == now )
        return symbols;

    g_kept[aBoard] = now;

    for( const auto& [key, symbol] : ResolveDrillSymbols( *board ) )
    {
        if( profile.Assignments().count( key ) )
            continue;

        symbols[key] = { { "mark", DrillMarkModeToken( symbol.m_MarkMode ) },
                         { "shape", symbol.m_ShapeIndex },
                         { "letter", utf8( symbol.m_Letter ) },
                         { "description", utf8( symbol.m_Description ) } };
    }

    return symbols;
}


void SHAREDCOPPER::RefreshBoardTables( BOARD& aBoard )
{
    refreshTables( aBoard );
}


void SHAREDCOPPER::BoardTablesAfterEdit( int aBoard )
{
    BOARD* board = boardOf( aBoard );

    if( !board )
        return;

    const std::vector<BOARD_ITEM*> rebuilt = refreshTables( *board );

    if( !rebuilt.empty() )
    {
        ViewerUpdateItems( aBoard, rebuilt, KIGFX::ALL );

        // (a cell that was selected may be gone: PCB_EDIT_FRAME::OnBoardItemsChanged())
        TOOL_MANAGER*       tools = GetToolManager( aBoard );
        PCB_SELECTION_TOOL* selection = tools ? tools->GetTool<PCB_SELECTION_TOOL>() : nullptr;

        if( selection && !selection->GetSelection().Empty() )
            selection->RebuildSelection();
    }

    // The holes draw the marks (PCB_EDIT_FRAME::RefreshDrillSymbols())
    board->RefreshDrillSymbolLayers();

    std::vector<BOARD_ITEM*> maps;
    DRAWN                    now;

    for( BOARD_ITEM* item : board->Drawings() )
    {
        if( item->Type() != PCB_DRILL_MAP_T )
            continue;

        const PCB_DRILL_MAP* map = static_cast<const PCB_DRILL_MAP*>( item );
        now.maps.emplace_back( map->GetOffset(), map->GetSymbolExtent() );
        maps.push_back( item );
    }

    if( !maps.empty() )
    {
        now.generation = board->GetDrillModelGeneration();
        now.profile = board->GetDesignSettings().GetDrillSymbolProfile().Fingerprint();
        now.layers = board->DrillSymbolLayers();
    }

    DRAWN& drawn = g_drawn[aBoard];

    if( drawn == now )
        return;

    drawn = now;

    std::vector<BOARD_ITEM*> holes;

    for( PCB_TRACK* track : board->Tracks() )
    {
        if( track->Type() == PCB_VIA_T )
            holes.push_back( track );
    }

    for( FOOTPRINT* footprint : board->Footprints() )
    {
        for( PAD* pad : footprint->Pads() )
        {
            if( pad->HasHole() )
                holes.push_back( pad );
        }
    }

    ViewerUpdateItems( aBoard, holes, KIGFX::LAYERS | KIGFX::GEOMETRY | KIGFX::REPAINT );
    ViewerUpdateItems( aBoard, maps, KIGFX::GEOMETRY | KIGFX::REPAINT );
}


void SHAREDCOPPER::BoardTablesForget( int aBoard )
{
    g_drawn.erase( aBoard );
    g_kept.erase( aBoard );
}
