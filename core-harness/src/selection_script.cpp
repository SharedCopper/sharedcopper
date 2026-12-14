/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a scripted run of the selection tool (selection.h), so the same sequence of UI events
 * can be replayed by the native harness and the wasm one and their answers compared (the native
 * build is the oracle for the wasm build of KiCad's selection code). The placement tools (M6,
 * placement.h) run in the same scripts, on the items a forAction step took.
 */

#include "selection_script.h"
#include "collab.h"
#include "placement.h"
#include "selection.h"
#include "viewer.h"

#include <nlohmann/json.hpp>

using json = nlohmann::json;

namespace
{
/// One step: the selection call's JSON answer. @a aLast is the answer of the step before.
std::string runStep( int aBoard, int aViewer, const json& aStep, const json& aLast )
{
    std::string op = aStep.value( "op", std::string() );
    double      x = aStep.value( "x", 0.0 );
    double      y = aStep.value( "y", 0.0 );
    int         mods = aStep.value( "mods", 0 );

    if( op == "configure" )
        return SHAREDCOPPER::SelectionConfigure( aBoard, aStep.at( "config" ).dump() );
    if( op == "click" )
        return SHAREDCOPPER::SelectionClick( aBoard, x, y, mods );
    if( op == "disambiguate" )
        return SHAREDCOPPER::SelectionDisambiguate( aBoard, x, y, mods );
    if( op == "choose" )
        return SHAREDCOPPER::SelectionChoose( aBoard, aStep.at( "choice" ).dump() );
    if( op == "double" )
        return SHAREDCOPPER::SelectionDoubleClick( aBoard, x, y, mods );
    if( op == "dragStart" )
        return SHAREDCOPPER::SelectionDragStart( aBoard, x, y, mods );
    if( op == "areaMove" )
        return SHAREDCOPPER::SelectionAreaMove( aBoard, x, y );
    if( op == "areaEnd" )
        return SHAREDCOPPER::SelectionAreaEnd( aBoard, x, y );
    if( op == "cancel" )
        return SHAREDCOPPER::SelectionCancel( aBoard );
    if( op == "set" )
        return SHAREDCOPPER::SelectionSet( aBoard, aStep.at( "kiids" ).dump() );
    if( op == "get" )
        return SHAREDCOPPER::SelectionGet( aBoard );
    if( op == "expandConnection" )
        return SHAREDCOPPER::SelectionExpandConnection( aBoard );
    if( op == "forAction" )
        return SHAREDCOPPER::SelectionForAction( aBoard, aStep.value( "action", std::string() ), x, y );
    if( op == "endAction" )
        return SHAREDCOPPER::SelectionEndAction( aBoard );
    if( op == "candidates" )
        return R"({"items":)" + SHAREDCOPPER::SelectionCandidates( aBoard, x, y ) + "}";

    // Placement actions on the items a forAction step returned (placement.h)
    if( op == "align" )
        return SHAREDCOPPER::EditAlign( aBoard, aStep.at( "kiids" ).dump(), aStep.value( "mode", std::string() ), x, y );
    if( op == "distribute" )
        return SHAREDCOPPER::EditDistribute( aBoard, aStep.at( "kiids" ).dump(), aStep.value( "mode", std::string() ) );
    if( op == "moveExact" )
        return SHAREDCOPPER::EditMoveExact( aBoard, aStep.at( "kiids" ).dump(), aStep.at( "opts" ).dump() );
    if( op == "positionRelative" )
        return SHAREDCOPPER::EditPositionRelative( aBoard, aStep.at( "kiids" ).dump(), aStep.at( "opts" ).dump() );
    if( op == "positionRelativeInfo" )
        return SHAREDCOPPER::PositionRelativeInfo( aBoard, aStep.at( "kiids" ).dump(), aStep.at( "reference" ).dump() );
    if( op == "createArray" )
        return SHAREDCOPPER::EditCreateArray( aBoard, aStep.at( "kiids" ).dump(), aStep.at( "opts" ).dump() );
    if( op == "polar" )
        return SHAREDCOPPER::PolarConvert( aStep.at( "convert" ).dump() );
    if( op == "setProps" )
        return SHAREDCOPPER::EditSetProps( aBoard, aStep.value( "kiid", std::string() ), aStep.at( "values" ).dump() );
    // The boxes of what the step before selected (a created array: its new items and the originals)
    if( op == "boxesOfLast" )
        return R"({"items":)" + SHAREDCOPPER::PlacementBoxes( aBoard, aLast.value( "select", json::array() ).dump() ) + "}";
    if( op == "boxes" )
        return R"({"items":)" + SHAREDCOPPER::PlacementBoxes( aBoard, aStep.at( "kiids" ).dump() ) + "}";

    if( op == "activeLayer" )
    {
        SHAREDCOPPER::ViewerSetActiveLayer( aViewer, aStep.value( "layer", 0 ) );
        return "{}";
    }

    if( op == "layerVisible" )
    {
        SHAREDCOPPER::ViewerSetLayerVisible( aViewer, aStep.value( "layer", 0 ), aStep.value( "visible", true ) );
        return "{}";
    }

    return R"({"ok":false,"error":"unknown op"})";
}
} // namespace


std::string SHAREDCOPPER::SelectionRunScript( int aBoard, int aViewer, const std::string& aScriptJson )
{
    json script = json::parse( aScriptJson, nullptr, false );
    json out = json::array();

    if( !script.is_object() || !script.contains( "steps" ) || !script["steps"].is_array() )
        return R"({"ok":false,"error":"the script needs a steps array"})";

    json last = json::object();

    for( const json& step : script["steps"] )
    {
        json result;

        try
        {
            result = json::parse( runStep( aBoard, aViewer, step, last ), nullptr, false );
        }
        catch( const std::exception& e )
        {
            // An answer, not a crash: the comparison names the step
            result = { { "ok", false }, { "exception", e.what() } };
        }

        last = result;
        out.push_back( { { "op", step.value( "op", std::string() ) },
                         { "label", step.value( "label", std::string() ) },
                         { "result", result } } );
    }

    return json( { { "ok", true }, { "steps", out } } ).dump();
}
