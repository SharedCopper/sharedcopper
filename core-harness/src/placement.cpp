/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper placement tools (plans/prototype.md, M6): Align/Distribute, Move Exactly, Position
 * Relative To and Create Array on KiCad's own code (pcbnew/tools/*_ops.h, KiCad patches 0034 and
 * 0035), each action one capturing commit.
 * Derived from KiCad sources (Copyright CERN and The KiCad Developers, GPL-3.0-or-later).
 */

#include "placement.h"
#include "capture.h"
#include "constraint_solve.h"
#include "harness.h"
#include "viewer.h"

#include <board.h>
#include <autorouter/ar_autoplacer.h>
#include <board_commit.h>
#include <footprint.h>
#include <pcbnew_settings.h>
#include <array_options.h>
#include <base_units.h>
#include <board_design_settings.h>
#include <tool/tool_manager.h>
#include <tools/align_distribute_ops.h>
#include <tools/array_ops.h>
#include <tools/move_exact_ops.h>
#include <tools/pcb_selection.h>
#include <tools/position_relative_ops.h>
#include <units_provider.h>

#include <nlohmann/json.hpp>

#include <cmath>
#include <functional>
#include <limits>
#include <map>
#include <set>

#include <wx/intl.h>

using json = nlohmann::json;

namespace
{

json errorJson( const std::string& aWhy )
{
    return { { "ok", false }, { "error", aWhy } };
}


/// The items named by a JSON array of KIIDs as a PCB_SELECTION (what RequestSelection() handed
/// SelectionForAction()); "" when every one exists, else why not.
std::string resolveSelection( BOARD* aBoard, const std::string& aKiidsJson, PCB_SELECTION& aOut )
{
    json ids = json::parse( aKiidsJson, nullptr, false );

    if( !ids.is_array() || ids.empty() )
        return "nothing selected";

    for( const json& id : ids )
    {
        BOARD_ITEM* item = id.is_string()
                                   ? aBoard->ResolveItem( KIID( wxString::FromUTF8( id.get<std::string>() ) ), true )
                                   : nullptr;

        if( !item || item->Type() == PCB_NETINFO_T || item->Type() == PCB_T )
            return "no such item " + id.dump();

        aOut.Add( item );
    }

    return "";
}


bool allowFreePads( int aBoard )
{
    if( SHAREDCOPPER::GetBoard( aBoard )->IsFootprintHolder() )
        return true;

    if( PCBNEW_SETTINGS* cfg = dynamic_cast<PCBNEW_SETTINGS*>( SHAREDCOPPER::GetToolManager( aBoard )->GetSettings() ) )
        return cfg->m_AllowFreePads;

    return false;
}

} // namespace


std::string SHAREDCOPPER::EditAlign( int aBoard, const std::string& aKiidsJson, const std::string& aMode, double aX,
                                     double aY )
{
    static const std::map<std::string, ALIGN_MODE> modes = {
        { "left", ALIGN_MODE::LEFT }, { "centerX", ALIGN_MODE::CENTER_X }, { "right", ALIGN_MODE::RIGHT },
        { "top", ALIGN_MODE::TOP },   { "centerY", ALIGN_MODE::CENTER_Y }, { "bottom", ALIGN_MODE::BOTTOM },
    };

    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorJson( "bad board handle" ).dump();

    auto mode = modes.find( aMode );

    if( mode == modes.end() )
        return errorJson( "align: unknown mode " + aMode ).dump();

    PCB_SELECTION selection;

    if( std::string err = resolveSelection( board, aKiidsJson, selection ); !err.empty() )
        return errorJson( "align: " + err ).dump();

    size_t   moved = 0;
    VECTOR2I cursor( KiROUND( aX ), KiROUND( aY ) );
    bool     freePads = allowFreePads( aBoard );

    // The view is never mirrored here, so no left/right swap (ALIGN_DISTRIBUTE_TOOL::AlignLeft)
    json r = SHAREDCOPPER::PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& c )
            {
                moved = AlignItems( selection, mode->second, cursor, freePads, c );
            },
            AlignCommitMessage( mode->second ) );

    r["moved"] = moved;
    return r.dump();
}


std::string SHAREDCOPPER::PlacementBoxes( int aBoard, const std::string& aKiidsJson )
{
    BOARD* board = GetBoard( aBoard );
    json   ids = json::parse( aKiidsJson, nullptr, false );
    json   out = json::array();

    if( !board || !ids.is_array() )
        return out.dump();

    for( const json& id : ids )
    {
        BOARD_ITEM* item = id.is_string()
                                   ? board->ResolveItem( KIID( wxString::FromUTF8( id.get<std::string>() ) ), true )
                                   : nullptr;

        if( !item )
        {
            out.push_back( nullptr );
            continue;
        }

        BOX2I box = item->Type() == PCB_FOOTPRINT_T ? static_cast<FOOTPRINT*>( item )->GetBoundingBox( false )
                                                    : item->GetBoundingBox();
        BOARD_ITEM* top = EditedItem( item );
        EDA_ANGLE   angle = item->Type() == PCB_FOOTPRINT_T ? static_cast<FOOTPRINT*>( item )->GetOrientation()
                                                            : ANGLE_0;

        json ref = nullptr;

        if( item->Type() == PCB_FOOTPRINT_T )
            ref = std::string( static_cast<FOOTPRINT*>( item )->GetReference().utf8_str() );

        out.push_back( { { "kiid", id }, { "top", std::string( top->m_Uuid.AsString().utf8_str() ) }, { "ref", ref },
                         { "box", { box.GetLeft(), box.GetTop(), box.GetRight(), box.GetBottom() } },
                         { "pos", { item->GetPosition().x, item->GetPosition().y } },
                         { "angle", angle.AsDegrees() }, { "locked", item->IsLocked() } } );
    }

    return out.dump();
}


std::string SHAREDCOPPER::EditAutoplace( int aBoard, const std::string& aKiidsJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorJson( "bad board handle" ).dump();

    // AUTOPLACE_TOOL::autoplace()
    const BOX2I edges = board->GetBoardEdgesBoundingBox();

    if( edges.GetWidth() == 0 || edges.GetHeight() == 0 )
        return errorJson( "the board has no outline on Edge.Cuts" ).dump();

    std::vector<FOOTPRINT*> footprints;
    const json              ids = json::parse( aKiidsJson );

    if( ids.is_null() )
    {
        SHAPE_POLY_SET shape;
        board->GetBoardPolygonOutlines( shape, true );

        for( FOOTPRINT* footprint : board->Footprints() )
        {
            if( !shape.Contains( footprint->GetPosition() ) )
                footprints.push_back( footprint );
        }
    }
    else
    {
        PCB_SELECTION selection;

        if( std::string err = resolveSelection( board, aKiidsJson, selection ); !err.empty() )
            return errorJson( err ).dump();

        for( EDA_ITEM* item : selection )
        {
            if( item->Type() == PCB_FOOTPRINT_T )
                footprints.push_back( static_cast<FOOTPRINT*>( item ) );
        }
    }

    std::erase_if( footprints, []( FOOTPRINT* aFootprint ) { return aFootprint->IsLocked(); } );

    if( footprints.empty() )
    {
        json none = { { "ok", true }, { "ops", json::array() }, { "placed", 0 } };
        return none.dump();
    }

    json r = SHAREDCOPPER::PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& c )
            {
                AR_AUTOPLACER( board ).AutoplaceFootprints( footprints, &c, false );
            },
            _( "Auto-Place Footprints" ) );

    r["placed"] = footprints.size();
    return r.dump();
}


std::string SHAREDCOPPER::EditDistribute( int aBoard, const std::string& aKiidsJson, const std::string& aMode )
{
    static const std::map<std::string, DISTRIBUTE_MODE> modes = {
        { "horizontalCenters", DISTRIBUTE_MODE::HORIZONTALLY_CENTERS },
        { "horizontalGaps", DISTRIBUTE_MODE::HORIZONTALLY_GAPS },
        { "verticalCenters", DISTRIBUTE_MODE::VERTICALLY_CENTERS },
        { "verticalGaps", DISTRIBUTE_MODE::VERTICALLY_GAPS },
    };

    // The undo descriptions pcbnew gives them (the actions' friendly names, pcb_actions.cpp)
    static const std::map<DISTRIBUTE_MODE, const char*> messages = {
        { DISTRIBUTE_MODE::HORIZONTALLY_CENTERS, "Distribute Horizontally by Centers" },
        { DISTRIBUTE_MODE::HORIZONTALLY_GAPS, "Distribute Horizontally with Even Gaps" },
        { DISTRIBUTE_MODE::VERTICALLY_CENTERS, "Distribute Vertically by Centers" },
        { DISTRIBUTE_MODE::VERTICALLY_GAPS, "Distribute Vertically with Even Gaps" },
    };

    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorJson( "bad board handle" ).dump();

    auto mode = modes.find( aMode );

    if( mode == modes.end() )
        return errorJson( "distribute: unknown mode " + aMode ).dump();

    PCB_SELECTION selection;

    if( std::string err = resolveSelection( board, aKiidsJson, selection ); !err.empty() )
        return errorJson( "distribute: " + err ).dump();

    // ALIGN_DISTRIBUTE_TOOL::DistributeItems: one at each end and at least one in the middle
    if( selection.Size() < 3 )
        return errorJson( "distribute: needs at least three items" ).dump();

    return SHAREDCOPPER::PushEdit(
                   aBoard,
                   [&]( BOARD_COMMIT& c )
                   {
                       DistributeItems( selection, mode->second, c );
                   },
                   wxString::FromUTF8( messages.at( mode->second ) ) )
            .dump();
}


namespace
{

/// An offset from a dialog's entries: {"dx", "dy"} or {"polar": true, "r", "angle"} (KiCad's
/// FromPolar, rounded as the dialogs round it).
VECTOR2I offsetFrom( const json& aOpts )
{
    if( aOpts.value( "polar", false ) )
    {
        VECTOR2D v = FromPolar( aOpts.value( "r", 0.0 ), EDA_ANGLE( aOpts.value( "angle", 0.0 ), DEGREES_T ) );
        return VECTOR2I( KiROUND( v.x ), KiROUND( v.y ) );
    }

    return VECTOR2I( KiROUND( aOpts.value( "dx", 0.0 ) ), KiROUND( aOpts.value( "dy", 0.0 ) ) );
}


VECTOR2I pointFrom( const json& aJson, const char* aKey, const VECTOR2I& aDefault = VECTOR2I() )
{
    if( !aJson.contains( aKey ) || !aJson[aKey].is_array() || aJson[aKey].size() != 2 )
        return aDefault;

    return VECTOR2I( KiROUND( aJson[aKey][0].get<double>() ), KiROUND( aJson[aKey][1].get<double>() ) );
}


UNITS_PROVIDER& mmUnits()
{
    static UNITS_PROVIDER units( pcbIUScale, EDA_UNITS::MM );
    return units;
}


/// A Position Relative To reference: where it is, and KiCad's description of a reference item.
std::string referenceOf( BOARD* aBoard, const json& aRef, VECTOR2I& aPos, std::string& aText )
{
    std::string kind = aRef.value( "kind", std::string() );

    if( kind == "item" )
    {
        BOARD_ITEM* item = aBoard->ResolveItem( KIID( wxString::FromUTF8( aRef.value( "kiid", std::string() ) ) ), true );

        if( !item )
            return "no reference item";

        aPos = item->GetPosition();
        aText = std::string( item->GetItemDescription( &mmUnits(), true ).utf8_str() );
        return "";
    }

    if( kind == "point" || kind == "localOrigin" )
    {
        aPos = VECTOR2I( KiROUND( aRef.value( "x", 0.0 ) ), KiROUND( aRef.value( "y", 0.0 ) ) );
        return "";
    }

    if( kind == "gridOrigin" )
    {
        aPos = aBoard->GetDesignSettings().GetGridOrigin();
        return "";
    }

    return "unknown reference " + kind;
}

/// More copies than this in one array is refused (a typo should not flood every collaborator).
constexpr int MAX_ARRAY_ITEMS = 10000;

} // namespace


std::string SHAREDCOPPER::EditMoveExact( int aBoard, const std::string& aKiidsJson, const std::string& aOptsJson )
{
    static const std::map<std::string, ROTATION_ANCHOR> anchors = {
        { "item", ROTATE_AROUND_ITEM_ANCHOR },
        { "selection", ROTATE_AROUND_SEL_CENTER },
        { "localOrigin", ROTATE_AROUND_USER_ORIGIN },
        { "auxOrigin", ROTATE_AROUND_AUX_ORIGIN },
    };

    BOARD* board = GetBoard( aBoard );
    json   opts = json::parse( aOptsJson, nullptr, false );

    if( !board || !GetToolManager( aBoard ) )
        return errorJson( "bad board handle" ).dump();

    if( !opts.is_object() )
        return errorJson( "move exactly: bad options" ).dump();

    PCB_SELECTION selection;

    if( std::string err = resolveSelection( board, aKiidsJson, selection ); !err.empty() )
        return errorJson( "move exactly: " + err ).dump();

    ROTATION_ANCHOR anchor = DefaultMoveExactAnchor( selection );

    if( opts.contains( "anchor" ) )
    {
        auto it = anchors.find( opts.value( "anchor", std::string() ) );

        if( it == anchors.end() )
            return errorJson( "move exactly: unknown anchor" ).dump();

        anchor = it->second;
    }

    VECTOR2I translation = offsetFrom( opts );

    // DIALOG_MOVE_EXACT::OnTextChanged: the move must keep the selection inside the board area
    BOX2I        bbox = selection.GetBoundingBox();
    const double maxBorder = std::numeric_limits<int>::max() * M_SQRT1_2;

    if( bbox.GetLeft() + (double) translation.x < -maxBorder || bbox.GetRight() + (double) translation.x > maxBorder
        || bbox.GetTop() + (double) translation.y < -maxBorder || bbox.GetBottom() + (double) translation.y > maxBorder )
    {
        return errorJson( "Invalid movement values. Movement would place selection outside of the maximum board area." )
                .dump();
    }

    EDA_ANGLE rotation( opts.value( "rotation", 0.0 ), DEGREES_T );
    VECTOR2I  localOrigin = pointFrom( opts, "localOrigin" );
    VECTOR2I  auxOrigin = board->GetDesignSettings().GetAuxOrigin();

    std::vector<BOARD_ITEM*> moved;

    for( EDA_ITEM* item : selection )
    {
        if( item->IsBOARD_ITEM() )
            moved.push_back( static_cast<BOARD_ITEM*>( item ) );
    }

    json r = SHAREDCOPPER::PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& c )
            {
                MoveExactly( selection, translation, rotation, anchor, localOrigin, auxOrigin, c );
                SolveAfterMove( board, moved, c );
            },
            _( "Move Exactly" ) );

    if( std::string notice = ConstraintNotice( board, moved ); !notice.empty() )
        r["notice"] = notice;

    return r.dump();
}


std::string SHAREDCOPPER::PositionRelativeInfo( int aBoard, const std::string& aKiidsJson, const std::string& aRefJson )
{
    BOARD* board = GetBoard( aBoard );
    json   ref = json::parse( aRefJson, nullptr, false );

    if( !board )
        return errorJson( "bad board handle" ).dump();

    PCB_SELECTION selection;

    if( std::string err = resolveSelection( board, aKiidsJson, selection ); !err.empty() )
        return errorJson( "position relative: " + err ).dump();

    VECTOR2I    refPos;
    std::string refText;

    if( std::string err = referenceOf( board, ref, refPos, refText ); !err.empty() )
        return errorJson( "position relative: " + err ).dump();

    // DIALOG_POSITION_RELATIVE::OnClear: the offset the selection has now
    VECTOR2I  anchor = PositionRelativeSelectionAnchor( selection );
    VECTOR2I  offset = anchor - refPos;
    double    r = 0;
    EDA_ANGLE q;
    ToPolarDeg( offset.x, offset.y, r, q );

    json j;
    j["ok"] = true;
    j["anchor"] = { anchor.x, anchor.y };
    j["reference"] = { refPos.x, refPos.y };
    j["referenceText"] = refText;
    j["offset"] = { offset.x, offset.y };
    j["polar"] = { { "r", r }, { "angle", q.AsDegrees() } };
    return j.dump();
}


std::string SHAREDCOPPER::EditPositionRelative( int aBoard, const std::string& aKiidsJson, const std::string& aOptsJson )
{
    BOARD* board = GetBoard( aBoard );
    json   opts = json::parse( aOptsJson, nullptr, false );

    if( !board || !GetToolManager( aBoard ) )
        return errorJson( "bad board handle" ).dump();

    if( !opts.is_object() || !opts.contains( "reference" ) )
        return errorJson( "position relative: no reference" ).dump();

    PCB_SELECTION selection;

    if( std::string err = resolveSelection( board, aKiidsJson, selection ); !err.empty() )
        return errorJson( "position relative: " + err ).dump();

    VECTOR2I    refPos;
    std::string refText;

    if( std::string err = referenceOf( board, opts["reference"], refPos, refText ); !err.empty() )
        return errorJson( "position relative: " + err ).dump();

    VECTOR2I offset = offsetFrom( opts );
    VECTOR2I anchor = PositionRelativeSelectionAnchor( selection );
    bool     freePads = allowFreePads( aBoard );

    return SHAREDCOPPER::PushEdit(
                   aBoard,
                   [&]( BOARD_COMMIT& c )
                   {
                       PositionRelative( selection, refPos, offset, anchor, freePads, c );
                   },
                   _( "Position Relative" ) )
            .dump();
}


std::string SHAREDCOPPER::EditCreateArray( int aBoard, const std::string& aKiidsJson, const std::string& aOptsJson )
{
    BOARD* board = GetBoard( aBoard );
    json   opts = json::parse( aOptsJson, nullptr, false );

    if( !board || !GetToolManager( aBoard ) )
        return errorJson( "bad board handle" ).dump();

    if( !opts.is_object() )
        return errorJson( "create array: bad options" ).dump();

    PCB_SELECTION selection;

    if( std::string err = resolveSelection( board, aKiidsJson, selection ); !err.empty() )
        return errorJson( "create array: " + err ).dump();

    // DIALOG_CREATE_ARRAY::TransferDataFromWindow() for the board editor (no pad numbering)
    std::unique_ptr<ARRAY_OPTIONS> options;
    std::string                    type = opts.value( "type", std::string( "grid" ) );

    if( type == "grid" )
    {
        json g = opts.value( "grid", json::object() );
        auto grid = std::make_unique<ARRAY_GRID_OPTIONS>();
        grid->m_nx = g.value( "nx", 0L );
        grid->m_ny = g.value( "ny", 0L );
        grid->m_delta = VECTOR2I( KiROUND( g.value( "dx", 0.0 ) ), KiROUND( g.value( "dy", 0.0 ) ) );
        grid->m_offset = VECTOR2I( KiROUND( g.value( "offsetX", 0.0 ) ), KiROUND( g.value( "offsetY", 0.0 ) ) );
        grid->m_centred = g.value( "centred", false );
        grid->m_stagger = g.value( "stagger", 1L );
        grid->m_stagger_rows = g.value( "staggerRows", true );
        grid->SetShouldNumber( false );
        options = std::move( grid );
    }
    else if( type == "circular" )
    {
        json c = opts.value( "circular", json::object() );
        auto circ = std::make_unique<ARRAY_CIRCULAR_OPTIONS>();
        circ->m_centre = VECTOR2I( KiROUND( c.value( "centerX", 0.0 ) ), KiROUND( c.value( "centerY", 0.0 ) ) );
        circ->m_nPts = c.value( "count", 0L );
        circ->m_angle = EDA_ANGLE( c.value( "angle", 0.0 ), DEGREES_T );

        // DIALOG_CREATE_ARRAY::calculateCircularArrayProperties(): a full circle divides 360°
        if( c.value( "fullCircle", false ) && circ->m_nPts > 0 )
            circ->m_angle = EDA_ANGLE( 360, DEGREES_T ) / circ->m_nPts;

        circ->m_angleOffset = EDA_ANGLE( c.value( "offsetAngle", 0.0 ), DEGREES_T );
        circ->m_clockwise = c.value( "clockwise", true );
        circ->m_rotateItems = c.value( "rotateItems", false );
        circ->SetShouldNumber( false );
        options = std::move( circ );
    }
    else
    {
        return errorJson( "create array: unknown type " + type ).dump();
    }

    const int size = options->GetArraySize();

    if( size < 1 )
        return errorJson( "create array: the array has no positions" ).dump();

    if( (long long) size * (long long) selection.Size() > MAX_ARRAY_ITEMS )
        return errorJson( "create array: more than " + std::to_string( MAX_ARRAY_ITEMS ) + " items" ).dump();

    options->SetShouldArrangeSelection( opts.value( "arrange", false ) );
    options->SetSShouldReannotateFootprints( opts.value( "reannotate", true ) );

    // The dialog asks before an array whose copies would sit on top of one another
    if( size > 1 && !opts.value( "confirmStacked", false ) && ArrayHasStackedPositions( *options, ArrayOrigin( selection ) ) )
    {
        json j = errorJson( wxString::Format( _( "The array configuration would place %d items at the same position "
                                                 "and rotation, stacking them on top of one another." ),
                                              size )
                                    .utf8_string() );
        j["stacked"] = size;
        return j.dump();
    }

    CREATE_ARRAY_RESULT result;
    json                select = json::array();

    json r = SHAREDCOPPER::PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& c )
            {
                result = CreateArray( selection, *options, false, board, c );

                // The originals are listed twice (as the array's first cell and again to keep them
                // selected); selecting them is one selection, as ACTIONS::selectItems makes it
                if( result.select )
                {
                    std::set<EDA_ITEM*> seen;

                    for( EDA_ITEM* item : *result.select )
                    {
                        if( seen.insert( item ).second )
                            select.push_back( std::string( item->m_Uuid.AsString().utf8_str() ) );
                    }
                }

                // CreateArray() staged nothing when it found nothing to arrange: an empty commit
                // pushes nothing
            },
            options->ShouldArrangeSelection() ? _( "Arrange selection" ) : _( "Create Array" ) );

    r["select"] = select;
    return r.dump();
}


std::string SHAREDCOPPER::PolarConvert( const std::string& aJson )
{
    json in = json::parse( aJson, nullptr, false );

    if( in.contains( "toPolar" ) && in["toPolar"].is_array() && in["toPolar"].size() == 2 )
    {
        double    r = 0;
        EDA_ANGLE q;
        ToPolarDeg( in["toPolar"][0].get<double>(), in["toPolar"][1].get<double>(), r, q );
        return json( { { "r", r }, { "angle", q.AsDegrees() } } ).dump();
    }

    if( in.contains( "fromPolar" ) && in["fromPolar"].is_array() && in["fromPolar"].size() == 2 )
    {
        VECTOR2D v = FromPolar( in["fromPolar"][0].get<double>(), EDA_ANGLE( in["fromPolar"][1].get<double>(), DEGREES_T ) );
        return json( { { "x", v.x }, { "y", v.y } } ).dump();
    }

    return errorJson( "polar: give toPolar or fromPolar" ).dump();
}
