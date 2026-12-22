/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the footprint editor's pad table and Renumber Pads (see fp_pads.h). The steps follow
 * DIALOG_FP_EDIT_PAD_TABLE and PAD_TOOL::EnumeratePads(). Derived from KiCad sources (Copyright The KiCad Developers,
 * GPL-3.0-or-later).
 */

#include "fp_pads.h"
#include "capture.h"
#include "fp_library.h"
#include "harness.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <footprint.h>
#include <gal/graphics_abstraction_layer.h>
#include <io/csv.h>
#include <libeval/numeric_evaluator.h>
#include <pad.h>
#include <pad_table.h>
#include <pad_utils.h>
#include <pcb_painter.h>
#include <pin_numbers.h>
#include <string_utils.h>
#include <tool/tool_manager.h>
#include <tools/pad_tool.h>
#include <tools/pcb_selection_tool.h>
#include <view/view.h>
#include <widgets/ui_common.h>

#include <wx/sstream.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <map>
#include <memory>
#include <set>
#include <vector>

using json = nlohmann::json;
using namespace SHAREDCOPPER;
using namespace PAD_TABLE;

namespace
{

struct TABLE
{
    int                                  lib = 0;
    KIID                                 footprint = niluuid;
    std::map<KIID, std::unique_ptr<PAD>> before;               ///< the pads as they were when it opened
    std::vector<std::unique_ptr<PAD>>    pads;                 ///< as the table has them
    std::map<KIID, VECTOR2I>             drills;               ///< a pad's last hole, for when its type gets one again

    // The view: the order of the rows (a pad added stays at the end until the next sorting)
    int                                  column = COL_NUMBER;
    bool                                 ascending = true;

    PAD* Pad( const KIID& aId ) const
    {
        for( const std::unique_ptr<PAD>& pad : pads )
        {
            if( pad->m_Uuid == aId )
                return pad.get();
        }

        return nullptr;
    }
};

std::map<int, std::unique_ptr<TABLE>> g_tables;

/// The pad each library's footprint has in pad edit mode
std::map<int, KIID> g_editedPads;


UNITS_PROVIDER& units()
{
    static UNITS_PROVIDER provider( pcbIUScale, EDA_UNITS::MM );
    return provider;
}


std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


wxString text( const json& aValue )
{
    return aValue.is_string() ? wxString::FromUTF8( aValue.get<std::string>() ) : wxString();
}


std::string kiidStr( const KIID& aId )
{
    return utf8( aId.AsString() );
}


json fail( const std::string& aError )
{
    return { { "ok", false }, { "error", aError } };
}


/// The footprint shown, if it is @a aId (the tools edit it on its board)
FOOTPRINT* shownFootprint( int aLib, const KIID& aId )
{
    return FpLibShown( aLib ) == kiidStr( aId ) ? FpLibFootprint( aLib, aId ) : nullptr;
}


bool isDrill( int aCol )
{
    return aCol == COL_DRILL_X || aCol == COL_DRILL_Y;
}


/// What a length column sorts by
double sortValue( const PAD& aPad, int aCol )
{
    switch( aCol )
    {
    case COL_POS_X: return aPad.GetPosition().x;
    case COL_POS_Y: return aPad.GetPosition().y;
    case COL_SIZE_X: return aPad.GetSize( F_Cu ).x;
    case COL_SIZE_Y: return aPad.GetSize( F_Cu ).y;
    case COL_DRILL_X: return aPad.GetDrillSize().x;
    case COL_DRILL_Y: return aPad.GetDrillSize().y;
    case COL_P2D_LENGTH: return aPad.GetPadToDieLength();
    case COL_P2D_DELAY: return aPad.GetPadToDieDelay();
    default: return 0;
    }
}


/// By number, then place (the dialog's PAD_SNAPSHOT_COMPARE), in one order in every copy of the document
int compareNumbers( const PAD& a, const PAD& b )
{
    if( int c = StrNumCmp( a.GetNumber(), b.GetNumber() ) )
        return c;

    const VECTOR2I pa = a.GetPosition(), pb = b.GetPosition();

    if( pa.x != pb.x )
        return pa.x < pb.x ? -1 : 1;

    if( pa.y != pb.y )
        return pa.y < pb.y ? -1 : 1;

    return a.m_Uuid < b.m_Uuid ? -1 : b.m_Uuid < a.m_Uuid ? 1 : 0;
}


void sortRows( TABLE& t )
{
    std::stable_sort( t.pads.begin(), t.pads.end(),
                      [&]( const std::unique_ptr<PAD>& a, const std::unique_ptr<PAD>& b )
                      {
                          int c = 0;

                          if( t.column == COL_TYPE || t.column == COL_SHAPE )
                          {
                              c = GetValue( *a, (COLS) t.column, units() ).Cmp( GetValue( *b, (COLS) t.column, units() ) );
                          }
                          else if( t.column != COL_NUMBER )
                          {
                              const double va = sortValue( *a, t.column ), vb = sortValue( *b, t.column );
                              c = va < vb ? -1 : va > vb ? 1 : 0;
                          }

                          if( c == 0 )
                              c = compareNumbers( *a, *b );

                          return t.ascending ? c < 0 : c > 0;
                      } );
}


void setView( TABLE& t, const json& in )
{
    t.column = std::clamp( in.value( "column", t.column ), 0, (int) COL_COUNT - 1 );
    t.ascending = in.value( "ascending", t.ascending );
    sortRows( t );
}


json tableJson( TABLE& t )
{
    json        rows = json::array();
    PIN_NUMBERS numbers;

    for( const std::unique_ptr<PAD>& pad : t.pads )
    {
        json cells = json::array(), fixed = json::array();

        for( int col = 0; col < COL_COUNT; ++col )
        {
            cells.push_back( utf8( GetValue( *pad, (COLS) col, units() ) ) );

            if( isDrill( col ) && !DrillsAreEditable( *pad ) )
                fixed.push_back( col );
        }

        rows.push_back( { { "pads", { kiidStr( pad->m_Uuid ) } }, { "cells", cells }, { "fixed", fixed } } );

        // The dialog's updateSummary()
        if( pad->GetNumber().Length() )
            numbers.insert( pad->GetNumber() );
    }

    // (For none, KiCad has the word)
    const wxString duplicates = numbers.GetDuplicates();

    return { { "ok", true },
             { "rows", rows },
             { "count", t.pads.size() },
             { "numbers", utf8( numbers.GetSummary() ) },
             { "duplicates", duplicates == _( "none" ) ? std::string() : utf8( duplicates ) } };
}


json columnsJson()
{
    json out = json::array();

    for( int col = 0; col < COL_COUNT; ++col )
    {
        json c = { { "label", utf8( wxGetTranslation( GetColLabel( (COLS) col ) ) ) }, { "kind", "length" } };

        if( col == COL_NUMBER )
        {
            c["kind"] = "text";
        }
        else if( col == COL_TYPE )
        {
            // (the dialog's choices, in its order)
            c["kind"] = "choice";
            c["choices"] = json::array();

            for( const wxString& name : { _( "Through-hole" ), _( "SMD" ), _( "Connector" ), _( "NPTH" ),
                                          _( "Non-component" ), _( "Aperture" ) } )
                c["choices"].push_back( utf8( name ) );
        }
        else if( col == COL_SHAPE )
        {
            c["kind"] = "choice";
            c["choices"] = json::array();

            for( PAD_SHAPE shape : { PAD_SHAPE::CIRCLE, PAD_SHAPE::OVAL, PAD_SHAPE::RECTANGLE, PAD_SHAPE::TRAPEZOID,
                                     PAD_SHAPE::ROUNDRECT, PAD_SHAPE::CHAMFERED_RECT, PAD_SHAPE::CUSTOM } )
                c["choices"].push_back( utf8( PAD::ShowPadShape( shape ) ) );
        }

        out.push_back( c );
    }

    return out;
}


/// The dialog's OnCellChanged(). What's wrong with the value, or "".
std::string setCell( TABLE& t, PAD& aPad, int aCol, wxString aValue )
{
    if( aCol < 0 || aCol >= COL_COUNT )
        return "no such cell";

    if( aValue == INDETERMINATE_STATE )
        return "";

    if( isDrill( aCol ) && !DrillsAreEditable( aPad ) )
        return "A pad of this type has no hole.";

    // (a pad-to-die length or delay can be left out)
    const bool isDelay = aCol == COL_P2D_DELAY;
    const bool none = ( isDelay || aCol == COL_P2D_LENGTH ) && aValue.Strip( wxString::both ).IsEmpty();

    if( aCol >= COL_POS_X && !none )
    {
        NUMERIC_EVALUATOR eval( isDelay ? EDA_UNITS::PS : EDA_UNITS::MM );

        if( !eval.Process( aValue ) || eval.Result().IsEmpty() )
            return isDelay ? "That isn't a delay." : "That isn't a length.";

        aValue = eval.Result();

        // (KiCad's table takes any number, and leaves it to the pad's own check)
        if( ( aCol == COL_SIZE_X || aCol == COL_SIZE_Y ) && units().ValueFromString( aValue ) <= 0 )
            return "A pad's size is more than zero.";
    }

    if( isDrill( aCol ) )
    {
        // setPadFromGridCell(): no value is as good as a round hole's
        VECTOR2I  drill = aPad.GetDrillSize();
        const int value = units().ValueFromString( aValue );
        ( aCol == COL_DRILL_X ? drill.x : drill.y ) = value;

        if( drill.x <= 0 && drill.y <= 0 )
            return "";

        if( drill.x <= 0 )
            drill.x = drill.y;

        if( drill.y <= 0 )
            drill.y = drill.x;

        aPad.SetDrillSize( drill );
        return "";
    }

    const bool     hadDrill = DrillsAreEditable( aPad );
    const VECTOR2I drill = aPad.GetDrillSize();

    PAD_INFO_FORMATTER formatter( units(), true, COLUMN_FORMATTER::BOOL_FORMAT::ZERO_ONE, NULL_REPORTER::GetInstance() );
    formatter.UpdatePad( aPad, none ? wxString() : aValue, aCol );

    if( aCol == COL_TYPE )
    {
        // An SMD pad loses its hole: one that gets a hole again has the one it had, or KiCad's default
        if( hadDrill && drill.x > 0 )
            t.drills[aPad.m_Uuid] = drill;

        if( DrillsAreEditable( aPad ) && !hadDrill )
        {
            const int def = pcbIUScale.mmToIU( 1.0 );
            auto      last = t.drills.find( aPad.m_Uuid );
            aPad.SetDrillSize( last != t.drills.end() ? last->second : VECTOR2I( def, def ) );
        }
    }

    return "";
}


std::set<KIID> kiids( const json& aIds )
{
    std::set<KIID> out;

    for( const json& id : aIds )
        out.insert( KIID( text( id ) ) );

    return out;
}


/// Another person's change of the footprint can make it another object: the pads' parent is the one it is now
FOOTPRINT* parentPads( TABLE& t )
{
    FOOTPRINT* footprint = shownFootprint( t.lib, t.footprint );

    if( footprint )
    {
        for( const std::unique_ptr<PAD>& pad : t.pads )
            pad->SetParent( footprint );
    }

    return footprint;
}


/// The dialog's OnAddRow()
json addPad( TABLE& t, FOOTPRINT& aFootprint )
{
    std::unique_ptr<PAD> pad;

    if( t.pads.empty() )
    {
        pad = std::make_unique<PAD>( &aFootprint );
    }
    else
    {
        TOOL_MANAGER* tools = GetToolManager( FpLibBoard( t.lib ) );
        KIGFX::VIEW*  view = tools ? tools->GetView() : nullptr;
        const int     step = view ? KiROUND( view->GetGAL()->GetGridSize().y ) : pcbIUScale.mmToIU( 1.27 );

        pad.reset( static_cast<PAD*>( t.pads.back()->Duplicate( false, nullptr ) ) );
        pad->SetParent( &aFootprint );
        pad->Move( VECTOR2I( 0, step ) );
    }

    const std::string id = kiidStr( pad->m_Uuid );
    t.pads.push_back( std::move( pad ) );
    json j = tableJson( t );
    j["added"] = id;
    return j;
}


json importPads( TABLE& t, FOOTPRINT& aFootprint, const json& in )
{
    std::vector<std::vector<wxString>> data;

    if( !AutoDecodeCSV( text( in.value( "text", json() ) ), data ) )
        return fail( "That isn't a table: expected a CSV or TSV file with column names in its first row." );

    if( data.size() < 2 )
        return fail( "No pads found: expected column names in the first row, and a pad in each row after it." );

    const bool              replace = in.value( "replace", false );
    WX_STRING_REPORTER      reporter;
    const std::vector<COLS> cols = ImportColumns( data.front(), reporter );

    if( std::all_of( cols.begin(), cols.end(), []( COLS c ) { return c == COL_COUNT; } ) )
        return fail( "No pads found: none of the names in the first row is one of the pad table's columns." );

    if( replace && std::find( cols.begin(), cols.end(), COL_NUMBER ) == cols.end() )
        return fail( utf8( _( "Imported pad data must include pad numbers." ) ) );

    std::vector<PAD*> pads;

    for( const std::unique_ptr<PAD>& pad : t.pads )
        pads.push_back( pad.get() );

    IMPORTED imported = Import( data, cols, pads, replace, aFootprint, units() );

    std::erase_if( t.pads,
                   [&]( const std::unique_ptr<PAD>& pad )
                   {
                       return std::find( imported.unmatched.begin(), imported.unmatched.end(), pad.get() )
                              != imported.unmatched.end();
                   } );

    for( std::unique_ptr<PAD>& pad : imported.added )
        t.pads.push_back( std::move( pad ) );

    sortRows( t );
    json j = tableJson( t );

    if( reporter.HasMessage() )
        j["message"] = utf8( reporter.GetMessages() );

    return j;
}


/// What the table changed in a pad since it opened, onto the pad as it is now.
void applyChanges( PAD& aLive, const PAD& aBefore, const PAD& aNow )
{
    if( aNow.GetNumber() != aBefore.GetNumber() )
        aLive.SetNumber( aNow.GetNumber() );

    // (first: a type can take away the hole, and the layers)
    if( aNow.GetAttribute() != aBefore.GetAttribute() )
        aLive.SetAttribute( aNow.GetAttribute() );

    if( aNow.GetLayerSet() != aBefore.GetLayerSet() )
        aLive.SetLayerSet( aNow.GetLayerSet() );

    if( aNow.GetDrillSize() != aBefore.GetDrillSize() )
        aLive.SetDrillSize( aNow.GetDrillSize() );

    aLive.Padstack().ForEachUniqueLayer(
            [&]( PCB_LAYER_ID aLayer )
            {
                if( aNow.GetShape( aLayer ) != aBefore.GetShape( aLayer ) )
                    aLive.SetShape( aLayer, aNow.GetShape( aLayer ) );

                const VECTOR2I now = aNow.GetSize( aLayer ), before = aBefore.GetSize( aLayer );
                VECTOR2I       size = aLive.GetSize( aLayer );

                if( now.x != before.x )
                    size.x = now.x;

                if( now.y != before.y )
                    size.y = now.y;

                if( size != aLive.GetSize( aLayer ) )
                    aLive.SetSize( aLayer, size );
            } );

    VECTOR2I pos = aLive.GetPosition();

    if( aNow.GetPosition().x != aBefore.GetPosition().x )
        pos.x = aNow.GetPosition().x;

    if( aNow.GetPosition().y != aBefore.GetPosition().y )
        pos.y = aNow.GetPosition().y;

    if( pos != aLive.GetPosition() )
        aLive.SetPosition( pos );

    if( aNow.GetPadToDieLength() != aBefore.GetPadToDieLength() )
        aLive.SetPadToDieLength( aNow.GetPadToDieLength() );

    if( aNow.GetPadToDieDelay() != aBefore.GetPadToDieDelay() )
        aLive.SetPadToDieDelay( aNow.GetPadToDieDelay() );
}


/// The dialog's TransferDataFromWindow()
json apply( TABLE& t, FOOTPRINT& aFootprint )
{
    std::map<KIID, PAD*> live;

    for( PAD* pad : aFootprint.Pads() )
        live[pad->m_Uuid] = pad;

    return PushEdit( FpLibBoard( t.lib ),
                     [&]( BOARD_COMMIT& aCommit )
                     {
                         for( const auto& [id, before] : t.before )
                         {
                             auto it = live.find( id );

                             // (someone else may have deleted it: it stays deleted)
                             if( it == live.end() )
                                 continue;

                             if( const PAD* now = t.Pad( id ) )
                             {
                                 aCommit.Modify( it->second );
                                 applyChanges( *it->second, *before, *now );
                             }
                             else
                             {
                                 aCommit.Remove( it->second );
                             }
                         }

                         for( std::unique_ptr<PAD>& pad : t.pads )
                         {
                             if( t.before.count( pad->m_Uuid ) )
                                 continue;

                             pad->ClearFlags();
                             aCommit.Add( pad.release() );
                         }
                     },
                     _( "Edit Pads" ) );
}


json open( int aLib, const json& in )
{
    auto t = std::make_unique<TABLE>();
    t->lib = aLib;
    t->footprint = KIID( text( in.value( "kiid", json() ) ) );
    FOOTPRINT* footprint = shownFootprint( aLib, t->footprint );

    if( !footprint )
        return fail( "no such footprint (deleted?)" );

    for( const PAD* pad : footprint->Pads() )
    {
        for( std::unique_ptr<PAD>* copy : { &t->pads.emplace_back(), &t->before[pad->m_Uuid] } )
        {
            *copy = std::make_unique<PAD>( *pad );
            ( *copy )->ClearFlags();
        }
    }

    setView( *t, in );

    json j = tableJson( *t );
    j["columns"] = columnsJson();
    g_tables[aLib] = std::move( t );
    return j;
}


json step( int aLib, const json& in )
{
    const std::string op = in.value( "op", "" );

    if( op == "open" )
        return open( aLib, in );

    if( op == "close" )
    {
        g_tables.erase( aLib );
        return { { "ok", true } };
    }

    auto it = g_tables.find( aLib );

    if( it == g_tables.end() )
        return fail( "the pad table isn't open" );

    TABLE&     t = *it->second;
    FOOTPRINT* footprint = parentPads( t );

    if( !footprint )
        return fail( "the footprint was deleted" );

    if( op == "view" )
    {
        setView( t, in );
    }
    else if( op == "set" )
    {
        std::string error;

        for( const json& cell : in.value( "cells", json::array() ) )
        {
            for( const KIID& id : kiids( cell.value( "pads", json::array() ) ) )
            {
                PAD*        pad = t.Pad( id );
                std::string e = pad ? setCell( t, *pad, cell.value( "column", -1 ), text( cell.value( "value", json() ) ) )
                                    : "no such cell";

                if( error.empty() )
                    error = e;
            }
        }

        json j = tableJson( t );

        if( !error.empty() )
            j["message"] = error;

        return j;
    }
    else if( op == "add" )
    {
        return addPad( t, *footprint );
    }
    else if( op == "remove" )
    {
        const std::set<KIID> ids = kiids( in.value( "pads", json::array() ) );
        std::erase_if( t.pads, [&]( const std::unique_ptr<PAD>& pad ) { return ids.count( pad->m_Uuid ); } );
    }
    else if( op == "import" )
    {
        return importPads( t, *footprint, in );
    }
    else if( op == "export" )
    {
        std::vector<PAD*> pads;

        for( const std::unique_ptr<PAD>& pad : t.pads )
        {
            if( pad->GetPadstackMode() == PADSTACK::MODE::NORMAL )
                pads.push_back( pad.get() );
        }

        wxStringOutputStream out;
        CSV_WRITER           writer( out );
        writer.WriteLines( Export( pads, units() ) );
        json j = tableJson( t );
        j["csv"] = utf8( out.GetString() );

        if( const size_t left = t.pads.size() - pads.size() )
        {
            j["message"] = std::to_string( left ) + ( left == 1 ? " pad isn't in the file: its" : " pads aren't in the file: their" )
                           + " copper differs between layers, which the table can't show.";
        }

        return j;
    }
    else if( op == "apply" )
    {
        json j = apply( t, *footprint );
        g_tables.erase( aLib );
        return j;
    }
    else
    {
        return fail( "no such step" );
    }

    return tableJson( t );
}


/// PAD_TOOL::EnumeratePads()'s checkVisibility()
bool isVisible( KIGFX::VIEW& aView, const PAD& aPad )
{
    if( !aView.IsVisible( &aPad ) )
        return false;

    const KIGFX::RENDER_SETTINGS* settings = aView.GetPainter()->GetSettings();
    const std::set<int>&          active = settings->GetHighContrastLayers();

    for( PCB_LAYER_ID layer : aPad.GetLayerSet() )
    {
        if( ( settings->GetHighContrast() && active.count( layer ) ) || aView.IsLayerVisible( layer ) )
        {
            if( aPad.ViewGetLOD( layer, &aView ) < aView.GetScale() )
                return true;
        }
    }

    return false;
}

} // namespace


PAD_TOOL* SHAREDCOPPER::FpPadTool( int aBoard )
{
    TOOL_MANAGER* tools = GetToolManager( aBoard );

    if( !tools || !ForFootprintEditor( tools ) )
        return nullptr;

    PAD_TOOL* tool = tools->GetTool<PAD_TOOL>();

    if( !tool )
    {
        tool = new PAD_TOOL;
        tool->SetIsFootprintEditor( true );
        tools->RegisterTool( tool );
        tool->Reset( TOOL_BASE::MODEL_RELOAD );
    }

    return tool;
}


std::string SHAREDCOPPER::FpPadTable( int aLib, const std::string& aJson )
{
    json in = json::parse( aJson, nullptr, false );
    return ( in.is_object() ? step( aLib, in ) : fail( "a step is a JSON object" ) ).dump();
}


void SHAREDCOPPER::FpPadsForget( int aLib )
{
    g_tables.erase( aLib );
    g_editedPads.erase( aLib );
}


std::string SHAREDCOPPER::FpPadsAlong( int aLib, const std::string& aJson )
{
    const json    in = json::parse( aJson, nullptr, false );
    FOOTPRINT*    footprint = FpLibFootprint( aLib, KIID( FpLibShown( aLib ) ) );
    TOOL_MANAGER* tools = GetToolManager( FpLibBoard( aLib ) );
    KIGFX::VIEW*  view = tools ? tools->GetView() : nullptr;

    if( !footprint || !view )
        return fail( "no footprint is shown" ).dump();

    if( !in.is_object() || !in.contains( "from" ) || !in.contains( "to" ) )
        return fail( "bad request" ).dump();

    auto point = []( const json& aPoint )
    {
        return VECTOR2D( aPoint.at( 0 ).get<double>(), aPoint.at( 1 ).get<double>() );
    };

    const VECTOR2D from = point( in["from"] ), to = point( in["to"] );

    view->SyncLayerVisibilityCache();   // Required for ViewGetLOD() calls.

    // A pointer that moves fast skips over pads: look every 0.1 mm along the way
    const int      segments = (int) ( ( to - from ).EuclideanNorm() / ( 0.1 * pcbIUScale.IU_PER_MM ) ) + 1;
    std::set<PAD*> seen;
    json           found = json::array();

    for( int i = 0; i <= segments; ++i )
    {
        const VECTOR2D at = from + ( to - from ) * ( (double) i / segments );

        for( PAD* pad : footprint->Pads() )
        {
            if( seen.count( pad ) || !pad->CanHaveNumber() || !pad->HitTest( VECTOR2I( KiROUND( at.x ), KiROUND( at.y ) ), 0 )
                || !isVisible( *view, *pad ) )
            {
                continue;
            }

            seen.insert( pad );
            found.push_back( { { "kiid", kiidStr( pad->m_Uuid ) },
                               { "number", utf8( pad->GetNumber() ) },
                               { "x", pad->GetPosition().x },
                               { "y", pad->GetPosition().y } } );
        }
    }

    return json{ { "ok", true }, { "pads", found } }.dump();
}


std::string SHAREDCOPPER::FpRenumberPads( int aLib, const std::string& aJson )
{
    const json in = json::parse( aJson, nullptr, false );
    const int  board = FpLibBoard( aLib );
    FOOTPRINT* footprint = FpLibFootprint( aLib, KIID( FpLibShown( aLib ) ) );

    if( !footprint )
        return fail( "no footprint is shown" ).dump();

    if( !in.is_array() )
        return fail( "bad request" ).dump();

    return PushEdit( board,
                     [&]( BOARD_COMMIT& aCommit )
                     {
                         for( const json& row : in )
                         {
                             const KIID     id( text( row.at( 0 ) ) );
                             const wxString number = text( row.at( 1 ) );

                             for( PAD* pad : footprint->Pads() )
                             {
                                 // (one that someone else deleted meanwhile stays deleted)
                                 if( pad->m_Uuid != id || !pad->CanHaveNumber() )
                                     continue;

                                 aCommit.Modify( pad );
                                 pad->SetNumber( number );

                                 if( PAD_TOOL* tool = FpPadTool( board ) )
                                     tool->SetLastPadNumber( number );
                             }
                         }
                     },
                     _( "Renumber Pads" ) )
            .dump();
}


namespace
{
PAD* padOf( int aLib, const KIID& aId )
{
    if( FOOTPRINT* footprint = FpLibFootprint( aLib, KIID( FpLibShown( aLib ) ) ) )
    {
        for( PAD* pad : footprint->Pads() )
        {
            if( pad->m_Uuid == aId )
                return pad;
        }
    }

    return nullptr;
}


bool hasCustomShape( const PAD& aPad )
{
    bool custom = false;

    aPad.Padstack().ForEachUniqueLayer(
            [&]( PCB_LAYER_ID aLayer )
            {
                custom |= aPad.GetShape( aLayer ) == PAD_SHAPE::CUSTOM;
            } );

    return custom;
}
} // namespace


void SHAREDCOPPER::FpEditPadSync( int aLib )
{
    const int board = FpLibBoard( aLib );
    auto      it = g_editedPads.find( aLib );
    PAD*      pad = it != g_editedPads.end() ? padOf( aLib, it->second ) : nullptr;

    // While it is edited, its shape is among the graphics
    if( pad && hasCustomShape( *pad ) )
    {
        pad->ClearFlags( ENTERED );
        pad = nullptr;
    }

    if( pad )
    {
        // (a change replaces the pad's state, flags and all)
        pad->SetFlags( ENTERED );
    }
    else if( it != g_editedPads.end() )
    {
        g_editedPads.erase( it );

        if( PAD_TOOL* tool = FpPadTool( board ) )
            tool->SetEditedPad( niluuid );
    }

    TOOL_MANAGER* tools = GetToolManager( board );

    if( tools && tools->GetView() )
        static_cast<KIGFX::PCB_PAINTER*>( tools->GetView()->GetPainter() )->GetSettings()->m_PadEditModePad = pad;
}


std::string SHAREDCOPPER::FpEditedPad( int aLib )
{
    auto it = g_editedPads.find( aLib );
    return it == g_editedPads.end() ? "" : kiidStr( it->second );
}


std::string SHAREDCOPPER::FpEditPadShapes( int aLib, const std::string& aJson )
{
    const json in = json::parse( aJson, nullptr, false );
    const int  board = FpLibBoard( aLib );
    PAD_TOOL*  tool = FpPadTool( board );

    if( !in.is_object() )
        return fail( "bad request" ).dump();

    if( !tool )
        return fail( "no footprint is shown" ).dump();

    const bool start = in.contains( "kiid" );

    if( start == g_editedPads.contains( aLib ) )
        return fail( start ? "A pad is being edited already." : "No pad is being edited." ).dump();

    const KIID id = start ? KIID( text( in["kiid"] ) ) : g_editedPads[aLib];
    PAD*       pad = padOf( aLib, id );

    if( !pad )
        return fail( "That pad isn't there anymore." ).dump();

    // (RecombinePad() and explodePad() by whether one is being edited)
    tool->SetEditedPad( start ? niluuid : id );

    const PCB_LAYER_ID layer = pad->GetPrincipalLayer();

    if( !start )
    {
        g_editedPads.erase( aLib );
        pad->ClearFlags( ENTERED );
    }

    json r = PushEdit( board,
                       [&]( BOARD_COMMIT& aCommit )
                       {
                           tool->EditPadShapes( pad, aCommit );
                       },
                       _( "Edit Pad" ) );

    if( start && r.value( "ok", false ) )
    {
        if( TOOL_MANAGER* tools = GetToolManager( board ) )
        {
            if( PCB_SELECTION_TOOL* selection = tools->GetTool<PCB_SELECTION_TOOL>() )
                selection->ClearSelection( true );
        }

        g_editedPads[aLib] = id;
    }

    FpEditPadSync( aLib );
    r["pad"] = FpEditedPad( aLib );
    r["layer"] = (int) layer;
    return r.dump();
}
