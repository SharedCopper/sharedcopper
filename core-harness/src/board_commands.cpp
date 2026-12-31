/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's commands on the selected items without its dialogs (board_commands.h): what EDIT_TOOL's and
 * CONVERT_TOOL's handlers do around KiCad's operations, and their menus' conditions. Derived from KiCad sources
 * (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "board_commands.h"
#include "board_net_chains.h"
#include "capture.h"
#include "harness.h"
#include "selection.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <footprint.h>
#include <increment.h>
#include <netinfo.h>
#include <pad.h>
#include <pcb_generator.h>
#include <pcb_shape.h>
#include <pcb_table.h>
#include <pcb_tablecell.h>
#include <pcb_text.h>
#include <pcb_textbox.h>
#include <pcb_track.h>
#include <tools/convert_ops.h>
#include <tools/generator_tool.h>
#include <tools/match_properties.h>
#include <tools/pcb_selection.h>
#include <tools/pcb_selection_conditions.h>
#include <tools/shape_edit_ops.h>
#include <zone.h>

#include <geometry/shape_poly_set.h>

#include <algorithm>
#include <cmath>
#include <functional>
#include <optional>

using json = nlohmann::json;

const char* const SHAREDCOPPER::LOCKED_ORIGINALS_STAY = "Locked items were kept.";

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


std::string err( const std::string& aMessage )
{
    return json{ { "ok", false }, { "error", aMessage }, { "ops", json::array() } }.dump();
}


/// What EDIT_TOOL::Increment() makes of a text, or in the footprint editor of a pad's number: nothing when there is
/// nothing in it to count up.
std::optional<wxString> incremented( BOARD_ITEM* aItem, bool aInFootprint, int aDelta )
{
    STRING_INCREMENTER incrementer;
    incrementer.SetSkipIOSQXZ( true );

    if( aItem->Type() == PCB_TEXT_T )
        return incrementer.Increment( static_cast<PCB_TEXT*>( aItem )->GetText(), aDelta, 0 );

    if( aItem->Type() == PCB_PAD_T && aInFootprint && static_cast<PAD*>( aItem )->CanHaveNumber() )
        return incrementer.Increment( static_cast<PAD*>( aItem )->GetNumber(), aDelta, 0 );

    return std::nullopt;
}


/// The outline "Edit Corners" is for (itemHasEditableCorners(), PCB_VERTEX_EDITOR_PANE::getPoly()), or null
SHAPE_POLY_SET* cornersOf( BOARD_ITEM* aItem )
{
    if( aItem && aItem->Type() == PCB_ZONE_T && !static_cast<ZONE*>( aItem )->IsTeardropArea() )
        return static_cast<ZONE*>( aItem )->Outline();

    if( aItem && aItem->IsType( { PCB_SHAPE_LOCATE_POLY_T } ) )
        return &static_cast<PCB_SHAPE*>( aItem )->GetPolyShape();

    return nullptr;
}


/// getItemText() of EDIT_TOOL::copyToClipboardAsText()
wxString textOf( const BOARD_ITEM& aItem )
{
    switch( aItem.Type() )
    {
    case PCB_TEXT_T:
    case PCB_FIELD_T:
    case PCB_DIM_ALIGNED_T:
    case PCB_DIM_LEADER_T:
    case PCB_DIM_CENTER_T:
    case PCB_DIM_RADIAL_T:
    case PCB_DIM_ORTHOGONAL_T: return static_cast<const PCB_TEXT&>( aItem ).GetShownText( FOR_CANVAS );

    case PCB_TEXTBOX_T:
    case PCB_TABLECELL_T: return static_cast<const PCB_TEXTBOX&>( aItem ).GetShownText( FOR_CANVAS );

    case PCB_TABLE_T:
    case PCB_DRILL_CHART_T:
    case PCB_STACKUP_TABLE_T:
    {
        const PCB_TABLE& table = static_cast<const PCB_TABLE&>( aItem );
        wxString         s;

        for( int row = 0; row < table.GetRowCount(); ++row )
        {
            for( int col = 0; col < table.GetColCount(); ++col )
                s << ( col ? "\t" : row ? "\n" : "" ) << table.GetCell( row, col )->GetShownText( FOR_CANVAS );
        }

        return s;
    }

    default: return wxEmptyString;
    }
}


/// The menus' conditions: EDIT_TOOL::Init(), makeShapeModificationMenu(), makeRoutingToolsMenu(), CONVERT_TOOL::Init()
json commandsFor( BOARD* aBoard, const SELECTION& aSelection )
{
    using S_C = SELECTION_CONDITIONS;
    using TYPES = std::vector<KICAD_T>;

    static const TYPES trackTypes = { PCB_TRACE_T, PCB_ARC_T, PCB_VIA_T };
    static const TYPES routableTypes = { PCB_TRACE_T, PCB_ARC_T, PCB_VIA_T, PCB_PAD_T, PCB_FOOTPRINT_T };
    static const TYPES cornerTypes = { PCB_SHAPE_LOCATE_POLY_T, PCB_SHAPE_LOCATE_RECT_T, PCB_SHAPE_LOCATE_SEGMENT_T };
    static const TYPES healTypes = { PCB_SHAPE_LOCATE_SEGMENT_T, PCB_SHAPE_LOCATE_ARC_T, PCB_SHAPE_LOCATE_BEZIER_T };
    static const TYPES booleanTypes = { PCB_SHAPE_LOCATE_RECT_T, PCB_SHAPE_LOCATE_POLY_T, PCB_SHAPE_LOCATE_CIRCLE_T };
    static const TYPES toArcTypes = { PCB_ARC_T, PCB_TRACE_T, PCB_SHAPE_LOCATE_SEGMENT_T };
    static const TYPES toTrackTypes = { PCB_SHAPE_LOCATE_SEGMENT_T, PCB_SHAPE_LOCATE_ARC_T };
    static const TYPES shapeTypes = { PCB_SHAPE_LOCATE_SEGMENT_T, PCB_SHAPE_LOCATE_RECT_T, PCB_SHAPE_LOCATE_CIRCLE_T,
                                      PCB_SHAPE_LOCATE_ARC_T,     PCB_SHAPE_LOCATE_BEZIER_T, PCB_FIELD_T,
                                      PCB_TEXT_T,                 PCB_BARCODE_T };
    static const TYPES polyTypes = { PCB_ZONE_T, PCB_SHAPE_LOCATE_POLY_T, PCB_SHAPE_LOCATE_RECT_T,
                                     PCB_SHAPE_LOCATE_ELLIPSE_T, PCB_SHAPE_LOCATE_ELLIPSE_ARC_T };

    static const TYPES textTypes = { PCB_FIELD_T,       PCB_TEXT_T,          PCB_TEXTBOX_T,         PCB_DIM_ALIGNED_T,
                                     PCB_DIM_LEADER_T,  PCB_DIM_CENTER_T,    PCB_DIM_RADIAL_T,      PCB_DIM_ORTHOGONAL_T,
                                     PCB_TABLE_T,       PCB_DRILL_CHART_T,   PCB_STACKUP_TABLE_T,   PCB_TABLECELL_T };

    json out = json::array();

    auto add = [&]( bool aFits, std::initializer_list<const char*> aNames )
    {
        if( aFits )
        {
            for( const char* name : aNames )
                out.push_back( name );
        }
    };

    auto only = [&]( const TYPES& aTypes ) { return S_C::OnlyTypes( aTypes )( aSelection ); };
    auto has = [&]( const TYPES& aTypes ) { return S_C::HasTypes( aTypes )( aSelection ); };

    const bool inFootprint = aBoard->IsFootprintHolder();
    const bool sameLayer = PCB_SELECTION_CONDITIONS::SameLayer()( aSelection );
    const int  count = aSelection.Size();
    int        swappable = 0, tracks = 0, straight = 0;
    bool       mirrorable = false, simplifiable = false, net = false, chain = false, generated = false;
    bool       numbered = false, tuned = false;

    // hasMatchableSource(): with several there is no saying which one to copy from
    add( count == 1 && !MATCH_PROPERTIES_CATALOG::Family( *aSelection.Front() ).IsEmpty(), { "matchProperties" } );

    for( EDA_ITEM* item : aSelection )
    {
        if( !item->IsBOARD_ITEM() )
            continue;

        mirrorable |= CanMirrorItem( static_cast<BOARD_ITEM*>( item ) );
        swappable += item->Type() != PCB_TRACE_T;
        straight += item->Type() == PCB_TRACE_T;
        tracks += item->Type() == PCB_TRACE_T || item->Type() == PCB_ARC_T;
        generated |= item->Type() == PCB_GENERATOR_T;
        tuned |= item->Type() == PCB_GENERATOR_T
                 && static_cast<PCB_GENERATOR*>( item )->GetGeneratorType() == wxS( "tuning_pattern" );
        numbered |= incremented( static_cast<BOARD_ITEM*>( item ), inFootprint, 1 ).has_value();
        simplifiable |= item->IsType( { PCB_SHAPE_LOCATE_POLY_T } )
                        || ( item->Type() == PCB_ZONE_T && !static_cast<ZONE*>( item )->IsTeardropArea() );

        if( BOARD_CONNECTED_ITEM* connected = dynamic_cast<BOARD_CONNECTED_ITEM*>( item );
            connected && connected->GetNetCode() > 0 )
        {
            net = true;
            chain |= !connected->GetNet()->GetNetChain().IsEmpty();
        }
    }

    const bool anyPolys = only( polyTypes );
    const bool toPoly = ( only( shapeTypes ) && sameLayer ) || anyPolys || ( only( trackTypes ) && sameLayer )
                        || ( inFootprint && only( { PCB_PAD_T } ) );

    add( mirrorable && ( inFootprint || !only( { PCB_PAD_T } ) ), { "mirror" } );
    add( swappable > 1, { "swap" } );
    add( has( healTypes ), { "healShapes" } );
    add( simplifiable, { "simplifyPolygons" } );
    add( only( cornerTypes ), { "filletLines", "chamferLines", "dogboneCorners" } );
    add( count == 2 && only( { PCB_SHAPE_LOCATE_SEGMENT_T } ), { "extendLines" } );
    add( count > 1 && only( booleanTypes ), { "mergePolygons", "subtractPolygons", "intersectPolygons" } );
    add( toPoly, { "convertToPoly", "convertToRuleArea" } );
    add( anyPolys, { "convertToLines" } );
    add( only( { PCB_PAD_T, PCB_SHAPE_T } ), { "outsetItems" } );
    add( count == 1 && only( toArcTypes ), { "convertToArc" } );

    add( count == 1 && simplifiable, { "editCorners" } );
    add( only( textTypes ), { "copyAsText" } );
    add( numbered, { "increment", "decrement" } );

    if( inFootprint )
        return out;

    add( toPoly, { "convertToZone" } );
    add( anyPolys || only( toTrackTypes ), { "convertToTracks" } );
    add( has( routableTypes ), { "routeSelected" } );
    add( has( routableTypes ) || generated, { "unrouteSelected", "selectConnection" } );
    add( has( trackTypes ) || generated, { "unrouteSegment", "deleteFull" } );
    add( generated, { "rebuild" } );
    add( tuned, { "rebuildTuning" } );
    add( tracks > 0, { "trackLayer", "optimizeTracks", "spreadTracks" } );
    add( count == 1 && tracks == 1, { "breakTrack" } );
    add( straight > 1 && only( trackTypes ), { "filletTracks" } );
    add( net, { "selectNet" } );
    add( chain, { "selectNetChain", "highlightNetChain" } );

    if( const PAD* pad = count == 1 && chain ? dynamic_cast<const PAD*>( aSelection.Front() ) : nullptr )
    {
        const std::vector<KIID> ends = SHAREDCOPPER::NetChainEnds( *aBoard, pad->GetNet()->GetNetChain() );
        const bool              isEnd = std::ranges::find( ends, pad->m_Uuid ) != ends.end();
        add( !isEnd, { "netChainStart" } );
        add( !isEnd && !ends.empty(), { "netChainEnd" } );
    }

    add( has( { PCB_PAD_T, PCB_FOOTPRINT_T } ), { "selectUnconnected" } );

    if( count == 1 && aSelection.Front()->Type() == PCB_FOOTPRINT_T )
        add( !static_cast<FOOTPRINT*>( aSelection.Front() )->GetPath().empty(), { "selectSameSheet" } );

    return out;
}

} // namespace


std::string SHAREDCOPPER::BoardCommandState( int aBoard )
{
    BOARD*               board = GetBoard( aBoard );
    const PCB_SELECTION* selection = CurrentSelection( aBoard );

    if( !board || !selection )
        return err( "no board is shown" );

    return json{ { "ok", true }, { "commands", commandsFor( board, *selection ) } }.dump();
}


std::string SHAREDCOPPER::BoardCorners( int aBoard, const std::string& aKiid )
{
    BOARD*      board = GetBoard( aBoard );
    BOARD_ITEM* item = board ? board->ResolveItem( KIID( aKiid ), true ) : nullptr;

    if( const SHAPE_POLY_SET* poly = cornersOf( item ) )
    {
        json corners = json::array(), starts = json::array();
        int  n = 0, outline = -1, contour = -1;

        for( auto it = poly->CIterateWithHoles(); it; ++it, ++n )
        {
            if( it.GetIndex().m_polygon != outline || it.GetIndex().m_contour != contour )
            {
                outline = it.GetIndex().m_polygon;
                contour = it.GetIndex().m_contour;
                starts.push_back( { { "at", n }, { "hole", contour > 0 } } );
            }

            corners.push_back( { it->x, it->y } );
        }

        return json{ { "ok", true }, { "corners", corners }, { "contours", starts }, { "locked", item->IsLocked() } }.dump();
    }

    return json{ { "ok", false }, { "error", "This item has no corners to edit." } }.dump();
}


std::string SHAREDCOPPER::BoardItemsText( int aBoard, const std::string& aKiids )
{
    BOARD*                   board = GetBoard( aBoard );
    std::vector<BOARD_ITEM*> items;

    if( !board )
        return err( "bad board handle" );

    if( std::string why = ItemsOf( board, json{ { "items", json::parse( aKiids, nullptr, false ) } }, items ); !why.empty() )
        return err( why );

    wxString text;

    for( const BOARD_ITEM* item : items )
    {
        wxString one = textOf( *item );
        one.Trim( false ).Trim( true );

        if( !one.IsEmpty() )
            text << ( text.IsEmpty() ? "" : "\n" ) << one;
    }

    return json{ { "ok", true }, { "text", utf8( text ) } }.dump();
}


std::string SHAREDCOPPER::ItemsOf( BOARD* aBoard, const json& aRequest, std::vector<BOARD_ITEM*>& aOut )
{
    if( !aRequest.contains( "items" ) || !aRequest["items"].is_array() || aRequest["items"].empty() )
        return "Nothing is selected.";

    for( const json& id : aRequest["items"] )
    {
        BOARD_ITEM* item = id.is_string()
                                   ? aBoard->ResolveItem( KIID( wxString::FromUTF8( id.get<std::string>() ) ), true )
                                   : nullptr;

        if( !item || item->Type() == PCB_NETINFO_T || item->Type() == PCB_T )
            return "no such item " + id.dump();

        aOut.push_back( item );
    }

    return "";
}


std::string SHAREDCOPPER::ConvertSettingsOf( const json& aRequest, CONVERT_SETTINGS& aOut )
{
    const std::string strategy = aRequest.value( "strategy", "centerline" );

    if( strategy == "copyWidth" )
        aOut.m_Strategy = COPY_LINEWIDTH;
    else if( strategy == "centerline" )
        aOut.m_Strategy = CENTERLINE;
    else if( strategy == "hull" )
        aOut.m_Strategy = BOUNDING_HULL;
    else
        return "strategy must be copyWidth, centerline, or hull";

    const double gap = aRequest.value( "gap", 0.0 ), width = aRequest.value( "width", 0.0 );

    if( gap < 0 || gap > 1e9 )
        return "Gap must be between 0 and 1000 mm.";

    if( width < 0 || width > 1e9 )
        return "Line width must be between 0 and 1000 mm.";

    aOut.m_Gap = (int) std::llround( gap );
    aOut.m_LineWidth = (int) std::llround( width );
    aOut.m_DeleteOriginals = aRequest.value( "deleteOriginals", true );
    return "";
}


std::string SHAREDCOPPER::NothingMade( const CONVERT_SETTINGS& aSettings )
{
    return aSettings.m_Strategy == BOUNDING_HULL ? "The result would be empty." : "The items must form a closed shape.";
}


bool SHAREDCOPPER::RemoveOriginals( const std::deque<EDA_ITEM*>& aItems, BOARD_COMMIT& aCommit, bool aUsedOnly )
{
    bool locked = false;

    for( EDA_ITEM* item : aItems )
    {
        if( aUsedOnly && !( item->GetFlags() & SKIP_STRUCT ) )
            continue;

        if( static_cast<BOARD_ITEM*>( item )->IsLocked() )
            locked = true;
        else
            aCommit.Remove( item );
    }

    return locked;
}


std::string SHAREDCOPPER::BoardGenerators( int aBoard )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "bad board handle" );

    json items = json::array();

    for( PCB_GENERATOR* generator : board->Generators() )
    {
        items.push_back( { { "kiid", utf8( generator->m_Uuid.AsString() ) },
                           { "type", utf8( generator->GetGeneratorType() ) } } );
    }

    return json{ { "ok", true }, { "items", items } }.dump();
}


std::string SHAREDCOPPER::BoardMergeOps( int aBoard, const std::string& aGroups )
{
    json groups = json::parse( aGroups, nullptr, false );

    if( !GetBoard( aBoard ) || !groups.is_array() )
        return err( "a board and its op groups are needed" );

    return json{ { "ok", true }, { "ops", MergeOpGroups( aBoard, groups.get<std::vector<json>>() ) } }.dump();
}


std::string SHAREDCOPPER::BoardCommand( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   req = json::parse( aJson, nullptr, false );

    if( !board )
        return err( "bad board handle" );

    if( !req.is_object() || !req.contains( "command" ) || !req["command"].is_string() )
        return err( "a command is needed" );

    const std::string        command = req["command"];
    std::vector<BOARD_ITEM*> items;


    if( std::string why = ItemsOf( board, req, items ); !why.empty() )
        return err( why );

    BOARD_ITEM_CONTAINER* parent = board;
    FOOTPRINT*            footprint = nullptr;

    if( board->IsFootprintHolder() )
    {
        parent = footprint = board->GetFirstFootprint();

        if( !footprint )
            return err( "no footprint is shown" );
    }

    // (a metre at most: KiCad's coordinates end at about two)
    auto length = [&]( const char* aKey ) -> int
    {
        double v = req.contains( aKey ) && req[aKey].is_number() ? req[aKey].get<double>() : 0.0;
        return std::abs( v ) <= 1e9 ? (int) std::llround( v ) : 0;
    };

    auto needs = [&]( const char* aKey, const char* aName ) -> std::string
    {
        return length( aKey ) > 0 ? "" : std::string( "Enter a " ) + aName + " above zero, up to 1000 mm.";
    };

    auto layerOf = [&]() -> PCB_LAYER_ID
    {
        int id = req.contains( "layer" ) && req["layer"].is_number_integer() ? req["layer"].get<int>() : -1;
        return id >= 0 && id < PCB_LAYER_ID_COUNT && board->IsLayerEnabled( ToLAYER_ID( id ) ) ? ToLAYER_ID( id )
                                                                                                : UNDEFINED_LAYER;
    };

    const PCB_LAYER_ID          layer = layerOf();
    const std::deque<EDA_ITEM*> all( items.begin(), items.end() );
    std::vector<PCB_SHAPE*>     shapes;

    for( BOARD_ITEM* item : items )
    {
        if( item->Type() == PCB_SHAPE_T )
            shapes.push_back( static_cast<PCB_SHAPE*>( item ) );
    }

    for( const char* name : { "swap", "trackLayer", "convertToPoly", "convertToLines", "convertToTracks", "outsetItems" } )
    {
        if( command == name && layer == UNDEFINED_LAYER )
            return err( "no such layer" );
    }

    if( ( command == "trackLayer" || command == "convertToTracks" ) && !IsCopperLayer( layer ) )
        return err( "Tracks need a copper layer." );

    std::function<void( BOARD_COMMIT& )> edit;
    SHAPE_EDIT_RESULT                    result;
    wxString                             message;
    std::string                          why;     // the request is wrong
    std::string                          refused; // the edit made nothing

    if( command == "filletTracks" )
    {
        why = needs( "radius", "radius" );
        message = _( "Fillet Tracks" );
        edit = [&]( BOARD_COMMIT& c )
        {
            result = FilletTrackCorners( board, items, length( "radius" ), c );
        };
    }
    else if( command == "filletLines" || command == "chamferLines" || command == "dogboneCorners"
             || command == "extendLines" )
    {
        using HANDLER = ITEM_MODIFICATION_ROUTINE::CHANGE_HANDLER;

        const int            segments = LineEditSegmentCount( shapes );
        LINE_ROUTINE_FACTORY make;

        if( command == "extendLines" && segments != 2 )
            return err( utf8( _( "Exactly two lines must be selected to extend them." ) ) );
        else if( segments < 2 )
            return err( utf8( _( "A shape with at least two lines must be selected." ) ) );

        if( command == "filletLines" )
        {
            why = needs( "radius", "radius" );
            message = _( "Fillet Lines" );
            make = [=]( HANDLER& aHandler )
            {
                return std::make_unique<LINE_FILLET_ROUTINE>( parent, aHandler, length( "radius" ) );
            };
        }
        else if( command == "chamferLines" )
        {
            why = needs( "setback", "setback" );
            message = _( "Chamfer Lines" );
            make = [=]( HANDLER& aHandler )
            {
                const CHAMFER_PARAMS params{ length( "setback" ), length( "setback" ) };
                return std::make_unique<LINE_CHAMFER_ROUTINE>( parent, aHandler, params );
            };
        }
        else if( command == "dogboneCorners" )
        {
            const DOGBONE_CORNER_ROUTINE::PARAMETERS params{ length( "radius" ), req.value( "slots", true ) };

            why = needs( "radius", "radius" );
            message = _( "Dogbone Corners" );
            make = [=]( HANDLER& aHandler )
            {
                return std::make_unique<DOGBONE_CORNER_ROUTINE>( parent, aHandler, params );
            };
        }
        else
        {
            message = _( "Extend Lines to Meet" );
            make = [=]( HANDLER& aHandler )
            {
                return std::make_unique<LINE_EXTENSION_ROUTINE>( parent, aHandler );
            };
        }

        edit = [&, make]( BOARD_COMMIT& c )
        {
            result = EditLinePairs( shapes, parent, make, c );
        };
    }
    else if( command == "simplifyPolygons" )
    {
        why = needs( "tolerance", "tolerance" );
        message = _( "Simplify Polygons" );
        edit = [&]( BOARD_COMMIT& c )
        {
            SimplifyPolygonItems( items, length( "tolerance" ), c );
        };
    }
    else if( command == "healShapes" )
    {
        why = needs( "tolerance", "tolerance" );
        message = _( "Heal Shapes" );
        edit = [&]( BOARD_COMMIT& c )
        {
            HealShapeEnds( shapes, length( "tolerance" ), c );
        };
    }
    else if( command == "mergePolygons" || command == "subtractPolygons" || command == "intersectPolygons" )
    {
        const POLYGON_BOOLEAN operation = command == "mergePolygons"      ? POLYGON_BOOLEAN::MERGE
                                          : command == "subtractPolygons" ? POLYGON_BOOLEAN::SUBTRACT
                                                                          : POLYGON_BOOLEAN::INTERSECT;

        if( shapes.size() < 2 )
            return err( "Select two or more unlocked polygons, rectangles, or circles." );

        message = operation == POLYGON_BOOLEAN::MERGE      ? _( "Merge Polygons" )
                  : operation == POLYGON_BOOLEAN::SUBTRACT ? _( "Subtract Polygons" )
                                                           : _( "Intersect Polygons" );
        edit = [&, operation]( BOARD_COMMIT& c )
        {
            result = CombinePolygons( shapes, operation, parent, c );
        };
    }
    else if( command == "swap" )
    {
        if( items.size() < 2 )
            return err( "Select two or more unlocked items to swap." );

        message = _( "Swap" );
        edit = [&]( BOARD_COMMIT& c )
        {
            SwapItemPositions( items, layer, c );
        };
    }
    else if( command == "rebuild" ) // GENERATOR_TOOL::RegenerateSelected, RegenerateAllOfType
    {
        GENERATOR_TOOL* genTool = GetGeneratorTool( aBoard );

        if( !genTool || items.size() != 1 || items[0]->Type() != PCB_GENERATOR_T )
            return err( "one tuning pattern, via stitching area, or microvia stack is needed" );

        message = wxS( "Rebuild" );
        edit = [&, genTool]( BOARD_COMMIT& c )
        {
            PCB_GENERATOR* generator = static_cast<PCB_GENERATOR*>( items[0] );
            generator->EditStart( genTool, board, &c );
            generator->Update( genTool, board, &c );
            generator->EditFinish( genTool, board, &c );
        };
    }
    else if( command == "increment" ) // EDIT_TOOL::Increment
    {
        const int delta = req.contains( "delta" ) && req["delta"] == -1 ? -1 : 1;

        message = delta > 0 ? _( "Increment" ) : _( "Decrement" );
        edit = [&, delta]( BOARD_COMMIT& c )
        {
            for( BOARD_ITEM* item : items )
            {
                std::optional<wxString> next = incremented( item, footprint != nullptr, delta );

                if( !next )
                    continue;

                c.Modify( item );

                if( item->Type() == PCB_PAD_T )
                    static_cast<PAD*>( item )->SetNumber( *next );
                else
                    static_cast<PCB_TEXT*>( item )->SetText( *next );
            }
        };
    }
    else if( command == "setCorner" ) // PCB_VERTEX_EDITOR_PANE::OnGridCellChange
    {
        SHAPE_POLY_SET* poly = items.size() == 1 ? cornersOf( items.front() ) : nullptr;
        const int       corner = req.contains( "corner" ) && req["corner"].is_number_integer() ? req["corner"].get<int>() : -1;

        if( !poly || corner < 0 || corner >= poly->TotalVertices() )
            return err( "This corner isn't there any more." );

        for( const char* key : { "x", "y" } )
        {
            // (KiCad's coordinates end at about two metres)
            if( !req.contains( key ) || !req[key].is_number() || std::abs( req[key].get<double>() ) > 2e9 )
                return err( "Enter a position within 2000 mm." );
        }

        const VECTOR2I to( KiROUND( req["x"].get<double>() ), KiROUND( req["y"].get<double>() ) );

        message = _( "Edit Vertex" );
        edit = [&, poly, corner, to]( BOARD_COMMIT& c )
        {
            if( poly->CVertex( corner ) == to )
                return;

            BOARD_ITEM* item = items.front();

            c.Modify( item );
            poly->SetVertex( corner, to );

            if( item->Type() == PCB_ZONE_T )
            {
                ZONE* zone = static_cast<ZONE*>( item );
                zone->UnFill();
                zone->SetNeedRefill( true );
                zone->HatchBorder();
            }
        };
    }
    else if( command == "trackLayer" ) // EDIT_TOOL::ChangeTrackLayer
    {
        message = _( "Edit Track Layer" );
        edit = [&]( BOARD_COMMIT& c )
        {
            for( BOARD_ITEM* item : items )
            {
                if( ( item->Type() == PCB_TRACE_T || item->Type() == PCB_ARC_T ) && item->GetLayer() != layer )
                {
                    c.Modify( item );
                    item->SetLayer( layer );
                }
            }
        };
    }
    else if( command == "convertToPoly" ) // CONVERT_TOOL::CreatePolys
    {
        CONVERT_SETTINGS settings;
        why = ConvertSettingsOf( req, settings );
        message = settings.m_DeleteOriginals ? _( "Convert to Polygon" ) : _( "Create Polygon" );
        edit = [&, settings]( BOARD_COMMIT& c )
        {
            result.m_Select = CreatePolygonsFromItems( all, settings, layer, board->GetDesignSettings(),
                                                       items[0]->GetParentFootprint(), c );

            if( result.m_Select.empty() )
                refused = NothingMade( settings );
            else if( settings.m_DeleteOriginals && RemoveOriginals( all, c, true ) )
                result.m_Message = LOCKED_ORIGINALS_STAY;
        };
    }
    else if( command == "convertToLines" || command == "convertToTracks" ) // CONVERT_TOOL::CreateLines
    {
        const bool tracks = command == "convertToTracks";
        message = tracks ? _( "Create Tracks" ) : _( "Create Lines" );
        edit = [&, tracks]( BOARD_COMMIT& c )
        {
            result.m_Select = CreateLinesFromItems( all, tracks, layer, parent, footprint, c );

            if( result.m_Select.empty() )
                refused = "The items have no lines to use.";
            else if( req.value( "deleteOriginals", true ) && RemoveOriginals( all, c, false ) )
                result.m_Message = LOCKED_ORIGINALS_STAY;
        };
    }
    else if( command == "convertToArc" ) // CONVERT_TOOL::SegmentToArc
    {
        message = _( "Create Arc" );
        edit = [&]( BOARD_COMMIT& c )
        {
            if( BOARD_ITEM* arc = CreateArcFromItem( items[0], parent, c ) )
                result.m_Select = { arc };
            else
                refused = "Select one line or track.";
        };
    }
    else if( command == "outsetItems" ) // CONVERT_TOOL::OutsetItems
    {
        OUTSET_ROUTINE::PARAMETERS params{ length( "distance" ),
                                           req.value( "round", true ),
                                           req.value( "sourceLayers", false ),
                                           req.value( "sourceWidths", false ),
                                           layer,
                                           length( "width" ),
                                           std::nullopt,
                                           req.value( "deleteOriginals", false ) };

        if( length( "grid" ) > 0 )
            params.gridRounding = length( "grid" );

        why = needs( "width", "line width" );
        message = _( "Outset Items" );
        edit = [&, params]( BOARD_COMMIT& c )
        {
            result = CreateOutsets( items, params, parent, c );
        };
    }
    else
    {
        return err( "unknown command " + command );
    }

    if( !why.empty() )
        return err( why );

    json select = json::array();

    // (once it is pushed, what it removed is gone)
    json r = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& c )
            {
                edit( c );

                for( EDA_ITEM* item : all )
                    item->ClearFlags( SKIP_STRUCT );

                for( BOARD_ITEM* item : result.m_Select )
                    select.push_back( utf8( item->m_Uuid.AsString() ) );
            },
            message );

    if( !refused.empty() )
        return err( refused );

    if( result.m_Message )
        r["message"] = utf8( *result.m_Message );

    if( !select.empty() )
        r["select"] = select;

    return r.dump();
}
