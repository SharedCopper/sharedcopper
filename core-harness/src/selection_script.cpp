/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb: a scripted run of the selection tool (selection.h), so the same sequence of UI events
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
/// One step: the selection call's JSON answer.
std::string runStep( int aBoard, int aViewer, const json& aStep )
{
    std::string op = aStep.value( "op", std::string() );
    double      x = aStep.value( "x", 0.0 );
    double      y = aStep.value( "y", 0.0 );
    int         mods = aStep.value( "mods", 0 );

    if( op == "configure" )
        return KICADWEB::SelectionConfigure( aBoard, aStep.at( "config" ).dump() );
    if( op == "click" )
        return KICADWEB::SelectionClick( aBoard, x, y, mods );
    if( op == "disambiguate" )
        return KICADWEB::SelectionDisambiguate( aBoard, x, y, mods );
    if( op == "choose" )
        return KICADWEB::SelectionChoose( aBoard, aStep.at( "choice" ).dump() );
    if( op == "double" )
        return KICADWEB::SelectionDoubleClick( aBoard, x, y, mods );
    if( op == "dragStart" )
        return KICADWEB::SelectionDragStart( aBoard, x, y, mods );
    if( op == "areaMove" )
        return KICADWEB::SelectionAreaMove( aBoard, x, y );
    if( op == "areaEnd" )
        return KICADWEB::SelectionAreaEnd( aBoard, x, y );
    if( op == "cancel" )
        return KICADWEB::SelectionCancel( aBoard );
    if( op == "set" )
        return KICADWEB::SelectionSet( aBoard, aStep.at( "kiids" ).dump() );
    if( op == "get" )
        return KICADWEB::SelectionGet( aBoard );
    if( op == "forAction" )
        return KICADWEB::SelectionForAction( aBoard, aStep.value( "action", std::string() ), x, y );
    if( op == "endAction" )
        return KICADWEB::SelectionEndAction( aBoard );
    if( op == "candidates" )
        return R"({"items":)" + KICADWEB::SelectionCandidates( aBoard, x, y ) + "}";

    // Placement actions on the items a forAction step returned (placement.h)
    if( op == "align" )
        return KICADWEB::EditAlign( aBoard, aStep.at( "kiids" ).dump(), aStep.value( "mode", std::string() ), x, y );
    if( op == "distribute" )
        return KICADWEB::EditDistribute( aBoard, aStep.at( "kiids" ).dump(), aStep.value( "mode", std::string() ) );
    if( op == "setProps" )
        return KICADWEB::EditSetProps( aBoard, aStep.value( "kiid", std::string() ), aStep.at( "values" ).dump() );
    if( op == "boxes" )
        return R"({"items":)" + KICADWEB::PlacementBoxes( aBoard, aStep.at( "kiids" ).dump() ) + "}";

    if( op == "activeLayer" )
    {
        KICADWEB::ViewerSetActiveLayer( aViewer, aStep.value( "layer", 0 ) );
        return "{}";
    }

    if( op == "layerVisible" )
    {
        KICADWEB::ViewerSetLayerVisible( aViewer, aStep.value( "layer", 0 ), aStep.value( "visible", true ) );
        return "{}";
    }

    return R"({"ok":false,"error":"unknown op"})";
}
} // namespace


std::string KICADWEB::SelectionRunScript( int aBoard, int aViewer, const std::string& aScriptJson )
{
    json script = json::parse( aScriptJson, nullptr, false );
    json out = json::array();

    if( !script.is_object() || !script.contains( "steps" ) || !script["steps"].is_array() )
        return R"({"ok":false,"error":"the script needs a steps array"})";

    for( const json& step : script["steps"] )
    {
        json result;

        try
        {
            result = json::parse( runStep( aBoard, aViewer, step ), nullptr, false );
        }
        catch( const std::exception& e )
        {
            // An answer, not a crash: the comparison names the step
            result = { { "ok", false }, { "exception", e.what() } };
        }

        out.push_back( { { "op", step.value( "op", std::string() ) },
                         { "label", step.value( "label", std::string() ) },
                         { "result", result } } );
    }

    return json( { { "ok", true }, { "steps", out } } ).dump();
}
