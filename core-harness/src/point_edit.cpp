/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper point editing (see point_edit.h): pcbnew's PCB_POINT_EDITOR one UI event per call (KiCad
 * patch 0096), its commits captured as ops (capture.h). Derived from KiCad sources (Copyright The
 * KiCad Developers, GPL-3.0-or-later).
 */

#include "point_edit.h"
#include "capture.h"
#include "collab.h"
#include "harness.h"
#include "selection.h"
#include "view_controls.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <footprint_editor_settings.h>
#include <pcbnew_settings.h>
#include <scoped_set_reset.h>
#include <settings/settings_manager.h>
#include <tool/edit_points.h>
#include <tool/tool_manager.h>
#include <tools/pcb_actions.h>
#include <tools/pcb_tool_base.h>
#include <tools/pcb_point_editor.h>
#include <tools/pcb_selection_tool.h>
#include <view/view.h>
#include <zone.h>

#include <nlohmann/json.hpp>

#include <map>

using json = nlohmann::json;

namespace
{

int kicadMods( int aMods )
{
    return ( aMods & 1 ? MD_SHIFT : 0 ) | ( aMods & 2 ? MD_CTRL : 0 ) | ( aMods & 4 ? MD_ALT : 0 );
}


/// The angles that drawn lines keep to (Configure's lineAngles) are the drawing tools'. KiCad's point editor would keep
/// every handle to them too, a rectangle's corner included; here the handles move freely.
class FREE_ANGLES
{
public:
    FREE_ANGLES()
    {
        if( PCBNEW_SETTINGS* cfg = GetAppSettings<PCBNEW_SETTINGS>( "pcbnew" ) )
            m_board.emplace( cfg->m_AngleSnapMode, LEADER_MODE::DIRECT );

        if( FOOTPRINT_EDITOR_SETTINGS* cfg = GetAppSettings<FOOTPRINT_EDITOR_SETTINGS>( "fpedit" ) )
            m_footprint.emplace( cfg->m_AngleSnapMode, LEADER_MODE::DIRECT );
    }

private:
    std::optional<SCOPED_SET_RESET<LEADER_MODE>> m_board;
    std::optional<SCOPED_SET_RESET<LEADER_MODE>> m_footprint;
};


struct STATE
{
    PCB_POINT_EDITOR*        editor = nullptr;
    bool                     needsReset = true;
    std::vector<json>        groups;
    std::vector<BOARD_ITEM*> orphans;
};

std::map<int, STATE> g_states;


PCB_POINT_EDITOR* editorOf( int aBoard, STATE& st )
{
    TOOL_MANAGER* tools = SHAREDCOPPER::GetToolManager( aBoard );

    if( !tools || !tools->GetView() || !SHAREDCOPPER::GetSessionControls( aBoard ) )
        return nullptr;

    // The editor edits the selection tool's selection
    SHAREDCOPPER::SelectionGet( aBoard );

    if( !st.editor )
    {
        st.editor = tools->GetTool<PCB_POINT_EDITOR>();

        if( !st.editor )
        {
            st.editor = new PCB_POINT_EDITOR;
            st.editor->SetIsFootprintEditor( SHAREDCOPPER::ForFootprintEditor( tools ) );
            tools->RegisterTool( st.editor );
        }

        STATE* raw = &st;
        st.editor->SetHostCommitFactory(
                [tools, raw]()
                {
                    return SHAREDCOPPER::MakeCaptureCommit( tools, &raw->groups, &raw->orphans );
                } );
    }

    if( st.needsReset )
    {
        st.editor->Reset( TOOL_BASE::MODEL_RELOAD );
        st.needsReset = false;
    }

    // A generator's handles run GENERATOR_TOOL's edit actions and its router; a client that only
    // received the generator (ops) has not registered the tool yet
    SHAREDCOPPER::GetGeneratorTool( aBoard );

    return st.editor;
}


json stateJson( STATE& st )
{
    PCB_POINT_EDITOR* editor = st.editor;
    json              j;

    j["ok"] = true;
    j["active"] = editor && editor->HostActive();
    j["hovered"] = editor && editor->HostActive() && editor->HasPoint();
    j["dragging"] = editor && editor->HostDragging();

    json points = json::array();

    if( editor && editor->HostActive() )
    {
        if( const EDIT_POINTS* p = editor->HostPoints() )
        {
            for( unsigned i = 0; i < p->PointsSize(); i++ )
                points.push_back( { p->Point( i ).GetPosition().x, p->Point( i ).GetPosition().y } );

            for( unsigned i = 0; i < p->LinesSize(); i++ )
                points.push_back( { p->Line( i ).GetPosition().x, p->Line( i ).GetPosition().y } );
        }
    }

    j["points"] = points;

    if( editor && editor->HostDragging() && editor->HostPoints() )
    {
        const ZONE* zone = dynamic_cast<const ZONE*>( editor->HostPoints()->GetParent() );

        if( zone && zone->Outline()->OutlineCount() > 0 )
        {
            json outline = json::array();

            for( const VECTOR2I& pt : zone->Outline()->COutline( 0 ).CPoints() )
                outline.push_back( { pt.x, pt.y } );

            j["outline"] = outline;
        }
    }

    if( editor && editor->HostActive() && !editor->HostDragging() )
    {
        j["corners"] = { { "add", editor->HostCanCorner( PCB_ACTIONS::pointEditorAddCorner ) },
                         { "remove", editor->HostCanCorner( PCB_ACTIONS::pointEditorRemoveCorner ) },
                         { "chamfer", editor->HostCanCorner( PCB_ACTIONS::pointEditorChamferCorner ) } };
    }

    return j;
}


/// After a call: the ops of what the editor pushed (one group)
void collect( int aBoard, STATE& st, json& aOut )
{
    if( st.groups.empty() )
        return;

    json ops = SHAREDCOPPER::MergeOpGroups( aBoard, st.groups );
    st.groups.clear();

    for( BOARD_ITEM* item : st.orphans )
        delete item;

    st.orphans.clear();
    SHAREDCOPPER::ViewerAfterCommit( aBoard );

    if( !ops.empty() )
        aOut["ops"] = ops;
}


std::string noViewer()
{
    return R"({"ok":false,"error":"point editing needs the board's viewer","active":false})";
}

} // namespace


std::string SHAREDCOPPER::PointEditBegin( int aBoard )
{
    STATE&            st = g_states[aBoard];
    PCB_POINT_EDITOR* editor = editorOf( aBoard, st );

    if( !editor )
        return noViewer();

    editor->HostBegin();
    json j = stateJson( st );
    collect( aBoard, st, j );
    return j.dump();
}


std::string SHAREDCOPPER::PointEditEvent( int aBoard, const std::string& aJson )
{
    STATE&            st = g_states[aBoard];
    PCB_POINT_EDITOR* editor = editorOf( aBoard, st );

    if( !editor )
        return noViewer();

    json req = json::parse( aJson, nullptr, false );

    if( !req.is_object() )
        return R"({"ok":false,"error":"bad request","active":false})";

    if( !editor->HostActive() )
    {
        json j = stateJson( st );
        j["ok"] = false;
        j["error"] = "no points are being edited";
        return j.dump();
    }

    const std::string type = req.value( "type", "" );
    const int         mods = kicadMods( req.value( "mods", 0 ) );
    const VECTOR2D    pos( req.value( "x", 0.0 ), req.value( "y", 0.0 ) );
    TOOL_EVENT        evt;

    if( type == "motion" || type == "corner" )
        evt = TOOL_EVENT( TC_MOUSE, TA_MOUSE_MOTION, BUT_NONE | mods );
    else if( type == "down" )
        evt = TOOL_EVENT( TC_MOUSE, TA_MOUSE_DOWN, BUT_LEFT | mods );
    else if( type == "drag" )
        evt = TOOL_EVENT( TC_MOUSE, TA_MOUSE_DRAG, BUT_LEFT | mods );
    else if( type == "up" )
        evt = TOOL_EVENT( TC_MOUSE, TA_MOUSE_UP, BUT_LEFT | mods );
    else if( type == "cancel" )
        evt = ACTIONS::cancelInteractive.MakeEvent();
    else
        return json{ { "ok", false }, { "error", "unknown event " + type }, { "active", true } }.dump();

    if( type != "cancel" )
    {
        evt.SetMousePosition( pos );

        if( WEB_VIEW_CONTROLS* c = GetSessionControls( aBoard ) )
            c->SetMouse( pos );
    }

    FREE_ANGLES free;

    editor->HostEvent( evt ); // (for a corner: what is under the pointer)

    bool offered = true;

    if( type == "corner" )
    {
        const std::string action = req.value( "action", "" );

        if( action == "add" )
            offered = editor->HostCorner( PCB_ACTIONS::pointEditorAddCorner );
        else if( action == "remove" )
            offered = editor->HostCorner( PCB_ACTIONS::pointEditorRemoveCorner );
        else if( action == "chamfer" )
            offered = editor->HostCorner( PCB_ACTIONS::pointEditorChamferCorner );
        else
            offered = false;
    }

    json j = stateJson( st );

    if( !offered )
    {
        j["ok"] = false;
        j["error"] = "there is no corner to change here";
    }

    collect( aBoard, st, j );
    return j.dump();
}


void SHAREDCOPPER::PointEditEnd( int aBoard )
{
    auto it = g_states.find( aBoard );

    if( it == g_states.end() || !it->second.editor )
        return;

    it->second.editor->HostEnd();
    it->second.groups.clear();

    for( BOARD_ITEM* item : it->second.orphans )
        delete item;

    it->second.orphans.clear();
}


void SHAREDCOPPER::PointEditAfterCommit( int aBoard )
{
    auto it = g_states.find( aBoard );

    if( it == g_states.end() || !it->second.editor )
        return;

    PCB_POINT_EDITOR* editor = it->second.editor;

    if( editor->HostActive() && !editor->HostDragging() )
    {
        editor->HostEnd();
        editor->HostBegin();
    }
}


void SHAREDCOPPER::PointEditViewChanged( int aBoard )
{
    auto it = g_states.find( aBoard );

    if( it == g_states.end() )
        return;

    PointEditEnd( aBoard );
    it->second.needsReset = true;
}


void SHAREDCOPPER::PointEditForget( int aBoard )
{
    PointEditEnd( aBoard );
    g_states.erase( aBoard );
}
