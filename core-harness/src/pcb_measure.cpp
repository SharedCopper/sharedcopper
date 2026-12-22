/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper board Measure tool (see pcb_measure.h): pcbnew's PCB_VIEWER_TOOLS::MeasureTool one UI event
 * per call (KiCad patch 0126). Derived from KiCad sources (Copyright The KiCad Developers,
 * GPL-3.0-or-later).
 */

#include "pcb_measure.h"
#include "capture.h"
#include "harness.h"
#include "view_controls.h"

#include <eda_units.h>
#include <tool/actions.h>
#include <tool/tool_event.h>
#include <tool/tool_manager.h>
#include <tools/pcb_viewer_tools.h>

#include <nlohmann/json.hpp>

#include <map>

using json = nlohmann::json;

namespace
{

struct STATE
{
    PCB_VIEWER_TOOLS* tool = nullptr;
};

std::map<int, STATE> g_states;


/// The board's viewer tools, registered on first use; nullptr without a viewer.
PCB_VIEWER_TOOLS* toolOf( int aBoard, STATE& st )
{
    TOOL_MANAGER* tools = SHAREDCOPPER::GetToolManager( aBoard );

    if( !tools || !tools->GetView() || !SHAREDCOPPER::GetSessionControls( aBoard ) )
        return nullptr;

    if( !st.tool )
    {
        st.tool = tools->GetTool<PCB_VIEWER_TOOLS>();

        if( !st.tool )
        {
            st.tool = new PCB_VIEWER_TOOLS;
            st.tool->SetFootprintFrame( SHAREDCOPPER::ForFootprintEditor( tools ) );
            tools->RegisterTool( st.tool );
        }
    }

    return st.tool;
}


std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


json fail( const std::string& aError )
{
    return json{ { "ok", false }, { "error", aError } };
}


json stateJson( PCB_VIEWER_TOOLS* aTool )
{
    const bool active = aTool && aTool->HostRunning();
    const bool originSet = active && aTool->HostOriginSet();
    const bool visible = active && aTool->HostRulerShown();

    json j = { { "ok", true }, { "active", active }, { "originSet", originSet }, { "visible", visible } };

    if( originSet || visible )
    {
        const VECTOR2I origin = aTool->HostOrigin();
        const VECTOR2I end = aTool->HostEnd();

        j["origin"] = { origin.x, origin.y };
        j["end"] = { end.x, end.y };
        j["strings"] = json::array();

        for( const wxString& s : aTool->HostDimensionStrings() )
            j["strings"].push_back( utf8( s ) );
    }

    return j;
}


int kicadMods( int aMods )
{
    return ( aMods & 1 ? MD_SHIFT : 0 ) | ( aMods & 2 ? MD_CTRL : 0 ) | ( aMods & 4 ? MD_ALT : 0 );
}


bool unitsOf( const std::string& aName, EDA_UNITS* aUnits )
{
    static const std::map<std::string, EDA_UNITS> units = {
        { "mm", EDA_UNITS::MM },
        { "in", EDA_UNITS::INCH },
        { "mils", EDA_UNITS::MILS },
    };

    auto it = units.find( aName );

    if( it == units.end() )
        return false;

    *aUnits = it->second;
    return true;
}


std::string noViewer()
{
    return fail( "the board's Measure tool needs its viewer" ).dump();
}

} // namespace


std::string SHAREDCOPPER::PcbMeasureStart( int aBoard, const std::string& aJson )
{
    STATE&            st = g_states[aBoard];
    PCB_VIEWER_TOOLS* tool = toolOf( aBoard, st );

    if( !tool )
        return noViewer();

    json req = json::parse( aJson.empty() ? "{}" : aJson, nullptr, false );

    if( !req.is_object() )
        return fail( "bad request" ).dump();

    EDA_UNITS units = EDA_UNITS::MM;

    if( !unitsOf( req.value( "units", "mm" ), &units ) )
        return fail( "unknown units " + req.value( "units", std::string() ) ).dump();

    if( tool->HostRunning() )
        tool->HostSetUnits( units );
    else if( !tool->HostStart( ACTIONS::measureTool.MakeEvent(), units ) )
        return fail( "the Measure tool did not start" ).dump();

    return stateJson( tool ).dump();
}


std::string SHAREDCOPPER::PcbMeasureEvent( int aBoard, const std::string& aJson )
{
    STATE&            st = g_states[aBoard];
    PCB_VIEWER_TOOLS* tool = toolOf( aBoard, st );

    if( !tool )
        return noViewer();

    json req = json::parse( aJson, nullptr, false );

    if( !req.is_object() )
        return fail( "bad request" ).dump();

    if( !tool->HostRunning() )
    {
        json j = stateJson( tool );
        j["ok"] = false;
        j["error"] = "the Measure tool is not running";
        return j.dump();
    }

    const std::string type = req.value( "type", "" );
    const int         mods = kicadMods( req.value( "mods", 0 ) );
    TOOL_EVENT        evt;

    if( type == "cancel" )
    {
        evt = ACTIONS::cancelInteractive.MakeEvent();
    }
    else
    {
        TOOL_ACTIONS action;
        int          button;

        if( type == "motion" )
        {
            action = TA_MOUSE_MOTION;
            button = BUT_NONE;
        }
        else if( type == "click" )
        {
            action = TA_MOUSE_CLICK;
            button = BUT_LEFT;
        }
        else if( type == "down" )
        {
            action = TA_MOUSE_DRAG;
            button = BUT_LEFT;
        }
        else if( type == "up" )
        {
            action = TA_MOUSE_UP;
            button = BUT_LEFT;
        }
        else
        {
            return fail( "unknown event " + type ).dump();
        }

        const VECTOR2D pointer( req.value( "x", 0.0 ), req.value( "y", 0.0 ) );

        // The pointer is the view controls' mouse position too (what a cancel measures at)
        if( SHAREDCOPPER::WEB_VIEW_CONTROLS* controls = SHAREDCOPPER::GetSessionControls( aBoard ) )
            controls->SetMouse( pointer );

        evt = TOOL_EVENT( TC_MOUSE, action, button | mods );
        evt.SetMousePosition( pointer );
    }

    tool->HostEvent( evt );
    return stateJson( tool ).dump();
}


std::string SHAREDCOPPER::PcbMeasureStop( int aBoard )
{
    STATE&            st = g_states[aBoard];
    PCB_VIEWER_TOOLS* tool = toolOf( aBoard, st );

    if( !tool )
        return noViewer();

    tool->HostStop();
    return stateJson( tool ).dump();
}


void SHAREDCOPPER::PcbMeasureViewChanged( int aBoard )
{
    auto it = g_states.find( aBoard );

    if( it != g_states.end() && it->second.tool )
        it->second.tool->HostStop();
}


void SHAREDCOPPER::PcbMeasureForget( int aBoard )
{
    auto it = g_states.find( aBoard );

    if( it == g_states.end() )
        return;

    if( it->second.tool )
        it->second.tool->HostStop();

    g_states.erase( it );
}
