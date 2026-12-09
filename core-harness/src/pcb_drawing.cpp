/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper board drawing tools (see pcb_drawing.h): pcbnew's DRAWING_TOOL one UI event per call
 * (KiCad patch 0094), its commits captured as ops (capture.h). Derived from KiCad sources
 * (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "pcb_drawing.h"
#include "capture.h"
#include "collab.h"
#include "harness.h"
#include "selection.h"
#include "view_controls.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <gal/painter.h>
#include <geometry/shape_arc.h>
#include <geometry/shape_circle.h>
#include <geometry/shape_line_chain.h>
#include <geometry/shape_poly_set.h>
#include <geometry/shape_segment.h>
#include <geometry/shape_simple.h>
#include <pcb_shape.h>
#include <pcbnew_settings.h>
#include <preview_items/polygon_geom_manager.h>
#include <settings/settings_manager.h>
#include <pgm_base.h>
#include <tool/actions.h>
#include <tool/tool_manager.h>
#include <tools/drawing_tool.h>
#include <tools/pcb_actions.h>
#include <tools/pcb_selection_tool.h>
#include <view/view.h>

#include <nlohmann/json.hpp>

#include <map>
#include <memory>

using json = nlohmann::json;

namespace
{

/// The tools by name: their action (setTransitions()'s)
const std::map<std::string, const TOOL_ACTION*>& toolActions()
{
    static const std::map<std::string, const TOOL_ACTION*> actions = {
        { "line", &PCB_ACTIONS::drawLine },
        { "rectangle", &PCB_ACTIONS::drawRectangle },
        { "circle", &PCB_ACTIONS::drawCircle },
        { "ellipse", &PCB_ACTIONS::drawEllipse },
        { "arc", &PCB_ACTIONS::drawArc },
        { "ellipseArc", &PCB_ACTIONS::drawEllipseArc },
        { "bezier", &PCB_ACTIONS::drawBezier },
        { "polygon", &PCB_ACTIONS::drawPolygon },
    };
    return actions;
}


/// The arc modes by name: the Draw Arc action of each (PCB_ACTIONS::DrawArcForMode())
const std::map<std::string, ARC_DRAW_MODE>& arcModes()
{
    static const std::map<std::string, ARC_DRAW_MODE> modes = {
        { "center", ARC_DRAW_MODE::CENTER_START_END },
        { "startEndMid", ARC_DRAW_MODE::START_END_MID },
        { "startEndCenter", ARC_DRAW_MODE::START_END_CENTER },
        { "tangent", ARC_DRAW_MODE::TANGENT },
        { "startDirEnd", ARC_DRAW_MODE::START_DIR_END },
    };
    return modes;
}


std::string arcModeName( ARC_DRAW_MODE aMode )
{
    for( const auto& [name, mode] : arcModes() )
    {
        if( mode == aMode )
            return name;
    }

    return "";
}


int kicadMods( int aMods )
{
    return ( aMods & 1 ? MD_SHIFT : 0 ) | ( aMods & 2 ? MD_CTRL : 0 ) | ( aMods & 4 ? MD_ALT : 0 );
}


std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


struct STATE
{
    DRAWING_TOOL*            tool = nullptr;
    bool                     needsReset = true;
    std::string              name;
    std::vector<json>        groups;     ///< this call's pushes
    std::vector<BOARD_ITEM*> orphans;
    json                     lastGroup;  ///< the last push (what the line tool's Backspace undoes)
    json                     retracted;  ///< this call's undo of the last push
    VECTOR2D                 pointer;
};

std::map<int, STATE> g_states;


/// The board's drawing tool, registered on first use; nullptr without a viewer.
DRAWING_TOOL* toolOf( int aBoard, STATE& st )
{
    TOOL_MANAGER* tools = SHAREDCOPPER::GetToolManager( aBoard );

    if( !tools || !tools->GetView() || !SHAREDCOPPER::GetSessionControls( aBoard ) )
        return nullptr;

    // The tool selects what it draws and clears the selection through the selection tool
    SHAREDCOPPER::SelectionGet( aBoard );

    if( !st.tool )
    {
        st.tool = tools->GetTool<DRAWING_TOOL>();

        if( !st.tool )
        {
            st.tool = new DRAWING_TOOL;
            tools->RegisterTool( st.tool );
        }

        STATE* raw = &st;

        st.tool->SetHostHandlers(
                [tools, raw]()
                {
                    return SHAREDCOPPER::MakeCaptureCommit( tools, &raw->groups, &raw->orphans );
                },
                [aBoard, raw]()
                {
                    // PopCommandFromUndoList() + PutDataInPreviousState(): the last push's ops
                    // inverted, as the page's undo inverts them
                    BOARD* board = SHAREDCOPPER::GetBoard( aBoard );
                    json   inverse = json::array();

                    for( auto it = raw->lastGroup.rbegin(); it != raw->lastGroup.rend(); ++it )
                    {
                        const json&       op = *it;
                        const std::string kind = op.value( "kind", "" );
                        const std::string kiid = op.value( "kiid", "" );
                        bool exists = board && board->ResolveItem( KIID( kiid ), true ) != nullptr;

                        if( kind == "add" && exists )
                        {
                            inverse.push_back( { { "kind", "remove" }, { "kiid", kiid } } );
                        }
                        else if( kind == "remove" && !exists && op.contains( "before" ) )
                        {
                            json add = { { "kind", "add" }, { "kiid", kiid }, { "state", op["before"] } };

                            if( op.contains( "parent" ) )
                                add["parent"] = op["parent"];

                            inverse.push_back( add );
                        }
                        else if( kind == "modify" && exists && op.contains( "before" ) )
                        {
                            if( op.value( "complete", false ) && op.contains( "props" ) && !op["props"].empty() )
                            {
                                inverse.push_back( { { "kind", "props" }, { "kiid", kiid }, { "state", op["before"] },
                                                     { "props", op["props"] } } );
                            }
                            else
                            {
                                inverse.push_back( { { "kind", "modify" }, { "kiid", kiid }, { "state", op["before"] } } );
                            }
                        }
                    }

                    raw->lastGroup = json();

                    if( inverse.empty() )
                        return;

                    json r = json::parse( SHAREDCOPPER::CollabApply( aBoard, inverse.dump(), true ) );

                    if( r.value( "ok", false ) )
                        raw->retracted = r["ops"];
                } );
    }

    if( st.needsReset )
    {
        st.tool->Reset( TOOL_BASE::MODEL_RELOAD );
        st.needsReset = false;
    }

    return st.tool;
}


/// A shape's outline as polylines (what the preview shows), nm
json linesOf( const PCB_SHAPE& aShape )
{
    json lines = json::array();

    auto chain = [&]( const SHAPE_LINE_CHAIN& aChain )
    {
        json pts = json::array();

        for( int i = 0; i < aChain.PointCount(); i++ )
            pts.push_back( { aChain.CPoint( i ).x, aChain.CPoint( i ).y } );

        if( aChain.IsClosed() && aChain.PointCount() )
            pts.push_back( { aChain.CPoint( 0 ).x, aChain.CPoint( 0 ).y } );

        lines.push_back( pts );
    };

    const int maxError = aShape.GetMaxError();

    std::vector<SHAPE*> shapes = aShape.MakeEffectiveShapes( true );

    for( SHAPE* raw : shapes )
    {
        std::unique_ptr<SHAPE> s( raw );

        switch( s->Type() )
        {
        case SH_SEGMENT:
        {
            const SEG& seg = static_cast<SHAPE_SEGMENT*>( s.get() )->GetSeg();
            lines.push_back( { { seg.A.x, seg.A.y }, { seg.B.x, seg.B.y } } );
            break;
        }
        case SH_ARC: chain( static_cast<SHAPE_ARC*>( s.get() )->ConvertToPolyline( maxError ) ); break;
        case SH_LINE_CHAIN: chain( *static_cast<SHAPE_LINE_CHAIN*>( s.get() ) ); break;
        case SH_SIMPLE: chain( static_cast<SHAPE_SIMPLE*>( s.get() )->Vertices() ); break;
        case SH_CIRCLE:
        {
            SHAPE_ARC arc( static_cast<SHAPE_CIRCLE*>( s.get() )->GetCenter(),
                           static_cast<SHAPE_CIRCLE*>( s.get() )->GetCenter()
                                   + VECTOR2I( static_cast<SHAPE_CIRCLE*>( s.get() )->GetRadius(), 0 ),
                           ANGLE_360 );
            chain( arc.ConvertToPolyline( maxError ) );
            break;
        }
        case SH_POLY_SET:
        {
            const SHAPE_POLY_SET* set = static_cast<SHAPE_POLY_SET*>( s.get() );

            for( int i = 0; i < set->OutlineCount(); i++ )
                chain( set->COutline( i ) );

            break;
        }
        default: break;
        }
    }

    return lines;
}


json stateJson( int aBoard, STATE& st )
{
    BOARD*        board = SHAREDCOPPER::GetBoard( aBoard );
    TOOL_MANAGER* tools = SHAREDCOPPER::GetToolManager( aBoard );
    DRAWING_TOOL* tool = st.tool;

    json j;
    j["ok"] = true;
    j["tool"] = tool && tool->HostRunning() ? st.name : "";
    j["inProgress"] = tool && tool->HostInProgress();

    PCB_LAYER_ID layer = F_SilkS;

    if( tools && tools->GetView() )
        layer = tools->GetView()->GetPainter()->GetSettings()->GetActiveLayer();

    j["layer"] = (int) layer;
    j["layerName"] = board ? utf8( board->GetLayerName( layer ) ) : "";

    if( board )
        j["width"] = board->GetDesignSettings().GetLineThickness( layer );

    if( PCBNEW_SETTINGS* cfg = GetAppSettings<PCBNEW_SETTINGS>( "pcbnew" ) )
        j["arcMode"] = arcModeName( cfg->m_ArcDrawMode );

    if( tool )
    {
        if( const PCB_SHAPE* shape = tool->HostShape() )
        {
            j["width"] = shape->GetWidth();
            j["preview"] = { { "lines", linesOf( *shape ) } };
        }
        else if( const POLYGON_GEOM_MANAGER* poly = tool->HostPolygon() )
        {
            json lines = json::array();

            for( const SHAPE_LINE_CHAIN& c : { poly->GetLockedInPoints(), poly->GetLeaderLinePoints(),
                                                poly->GetLoopLinePoints() } )
            {
                json pts = json::array();

                for( int i = 0; i < c.PointCount(); i++ )
                    pts.push_back( { c.CPoint( i ).x, c.CPoint( i ).y } );

                lines.push_back( pts );
            }

            j["preview"] = { { "lines", lines } };
        }
    }

    json sel = json::parse( SHAREDCOPPER::SelectionGet( aBoard ) );
    j["selection"] = sel.value( "selection", json::array() );
    return j;
}


std::string noViewer()
{
    return R"({"ok":false,"error":"the board's drawing tools need its viewer","tool":""})";
}


/// After a call into the tool: the ops of what it pushed (one group), or of its undo
void collect( int aBoard, STATE& st, json& aOut )
{
    if( !st.retracted.is_null() )
    {
        aOut["ops"] = st.retracted;
        aOut["retract"] = true;
        st.retracted = json();
    }
    else if( !st.groups.empty() )
    {
        json ops = SHAREDCOPPER::MergeOpGroups( aBoard, st.groups );
        st.groups.clear();

        for( BOARD_ITEM* item : st.orphans )
            delete item;

        st.orphans.clear();
        SHAREDCOPPER::ViewerAfterCommit( aBoard );

        if( !ops.empty() )
        {
            aOut["ops"] = ops;
            st.lastGroup = ops;
        }
    }
}


void setPointer( int aBoard, STATE& st, double aX, double aY )
{
    st.pointer = VECTOR2D( aX, aY );

    if( SHAREDCOPPER::WEB_VIEW_CONTROLS* c = SHAREDCOPPER::GetSessionControls( aBoard ) )
        c->SetMouse( st.pointer );
}


void stop( STATE& st )
{
    if( st.tool && st.tool->HostRunning() )
        st.tool->HostStop();

    st.name.clear();
}

} // namespace


std::string SHAREDCOPPER::PcbDrawTool( int aBoard, const std::string& aJson )
{
    STATE&        st = g_states[aBoard];
    DRAWING_TOOL* tool = toolOf( aBoard, st );

    if( !tool )
        return noViewer();

    json req = json::parse( aJson, nullptr, false );

    if( !req.is_object() )
        return R"({"ok":false,"error":"bad request","tool":""})";

    const std::string name = req.value( "tool", "" );
    json              out;

    stop( st );
    collect( aBoard, st, out );
    st.lastGroup = json();

    if( !name.empty() )
    {
        auto it = toolActions().find( name );

        if( it == toolActions().end() )
            return json{ { "ok", false }, { "error", "unknown tool " + name }, { "tool", "" } }.dump();

        const TOOL_ACTION* action = it->second;

        if( name == "arc" && req.contains( "arcMode" ) )
        {
            auto m = arcModes().find( req.value( "arcMode", "" ) );

            if( m == arcModes().end() )
                return json{ { "ok", false }, { "error", "unknown arc mode" }, { "tool", "" } }.dump();

            action = &PCB_ACTIONS::DrawArcForMode( m->second );
        }

        TOOL_EVENT evt = action->MakeEvent();

        // A hotkey's action has the pointer's position, a toolbar button's none
        if( req.contains( "at" ) && req["at"].is_array() && req["at"].size() == 2 )
        {
            setPointer( aBoard, st, req["at"][0].get<double>(), req["at"][1].get<double>() );
            evt.SetMousePosition( st.pointer );
            evt.SetHasPosition( true );
        }
        else
        {
            evt.SetHasPosition( false );
        }

        if( !tool->HostStart( evt ) )
            return json{ { "ok", false }, { "error", "the tool did not start" }, { "tool", "" } }.dump();

        st.name = name;
    }

    json j = stateJson( aBoard, st );

    for( auto& [k, v] : out.items() )
        j[k] = v;

    collect( aBoard, st, j );
    return j.dump();
}


std::string SHAREDCOPPER::PcbDrawEvent( int aBoard, const std::string& aJson )
{
    STATE&        st = g_states[aBoard];
    DRAWING_TOOL* tool = toolOf( aBoard, st );

    if( !tool )
        return noViewer();

    json req = json::parse( aJson, nullptr, false );

    if( !req.is_object() )
        return R"({"ok":false,"error":"bad request","tool":""})";

    if( !tool->HostRunning() )
    {
        st.name.clear();
        json j = stateJson( aBoard, st );
        j["ok"] = false;
        j["error"] = "no drawing tool is running";
        return j.dump();
    }

    const std::string type = req.value( "type", "" );
    const int         mods = kicadMods( req.value( "mods", 0 ) );
    TOOL_EVENT        evt;

    if( type == "motion" || type == "click" || type == "double" )
    {
        setPointer( aBoard, st, req.value( "x", 0.0 ), req.value( "y", 0.0 ) );

        if( type == "motion" )
            evt = TOOL_EVENT( TC_MOUSE, TA_MOUSE_MOTION, BUT_NONE | mods );
        else if( type == "click" )
            evt = TOOL_EVENT( TC_MOUSE, TA_MOUSE_CLICK, BUT_LEFT | mods );
        else
            evt = TOOL_EVENT( TC_MOUSE, TA_MOUSE_DBLCLICK, BUT_LEFT | mods );

        evt.SetMousePosition( st.pointer );
    }
    else if( type == "action" )
    {
        static const std::map<std::string, const TOOL_ACTION*> actions = {
            { "cancel", &ACTIONS::cancelInteractive },
            { "finish", &ACTIONS::finishInteractive },
            { "deleteLastPoint", &ACTIONS::deleteLastPoint },
            { "closeOutline", &PCB_ACTIONS::closeOutline },
            { "arcPosture", &ACTIONS::arcPosture },
            { "cycleArcMode", &ACTIONS::cycleArcDrawMode },
            { "incWidth", &PCB_ACTIONS::incWidth },
            { "decWidth", &PCB_ACTIONS::decWidth },
        };

        const std::string  name = req.value( "action", "" );
        const TOOL_ACTION* action = nullptr;

        if( name == "arcMode" )
        {
            auto m = arcModes().find( req.value( "arcMode", "" ) );

            if( m != arcModes().end() )
                action = &PCB_ACTIONS::DrawArcForMode( m->second );
        }
        else if( auto it = actions.find( name ); it != actions.end() )
        {
            action = it->second;
        }

        if( !action )
            return json{ { "ok", false }, { "error", "unknown action " + name }, { "tool", st.name } }.dump();

        // Actions carry the cursor's position (TOOL_MANAGER::doRunAction())
        evt = action->MakeEvent();
        evt.SetMousePosition( st.pointer );
    }
    else
    {
        return json{ { "ok", false }, { "error", "unknown event " + type }, { "tool", st.name } }.dump();
    }

    if( !tool->HostEvent( evt ) )
        st.name.clear();

    json j = stateJson( aBoard, st );
    collect( aBoard, st, j );
    return j.dump();
}


std::string SHAREDCOPPER::PcbDrawLayer( int aBoard, int aLayer )
{
    STATE&        st = g_states[aBoard];
    DRAWING_TOOL* tool = toolOf( aBoard, st );

    if( !tool )
        return noViewer();

    BOARD* board = GetBoard( aBoard );

    if( aLayer < 0 || aLayer >= PCB_LAYER_ID_COUNT || !board->IsLayerEnabled( ToLAYER_ID( aLayer ) ) )
        return json{ { "ok", false }, { "error", "the board has no such layer" }, { "tool", st.name } }.dump();

    if( int v = ViewerOfBoard( aBoard ) )
        ViewerSetActiveLayer( v, aLayer );

    // PCB_BASE_FRAME::SetActiveLayer() posts layerChanged for the running tool
    if( tool->HostRunning() )
    {
        TOOL_EVENT evt = PCB_ACTIONS::layerChanged.MakeEvent();
        evt.SetMousePosition( st.pointer );

        if( !tool->HostEvent( evt ) )
            st.name.clear();
    }

    json j = stateJson( aBoard, st );
    collect( aBoard, st, j );
    return j.dump();
}


std::string SHAREDCOPPER::PcbDrawState( int aBoard )
{
    STATE& st = g_states[aBoard];

    if( !toolOf( aBoard, st ) )
        return noViewer();

    return stateJson( aBoard, st ).dump();
}


void SHAREDCOPPER::PcbDrawViewChanged( int aBoard )
{
    auto it = g_states.find( aBoard );

    if( it == g_states.end() )
        return;

    stop( it->second );
    it->second.groups.clear();

    for( BOARD_ITEM* item : it->second.orphans )
        delete item;

    it->second.orphans.clear();
    it->second.needsReset = true;
}


void SHAREDCOPPER::PcbDrawForget( int aBoard )
{
    auto it = g_states.find( aBoard );

    if( it == g_states.end() )
        return;

    stop( it->second );
    g_states.erase( it );
}
