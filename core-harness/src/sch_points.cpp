/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: edit points on a schematic sheet (see sch_points.h). What each point moves, and how a shape, sheet, image,
 * text box, or table follows, is SCH_POINT_EDITOR's. Derived from KiCad sources (Copyright The KiCad Developers,
 * GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_points.h"
#include "sch_collab.h"
#include "sch_selection.h"
#include "sch_shape_events.h"
#include "sch_viewer.h"

#include <sch_commit.h>
#include <tool/actions.h>
#include <tool/edit_points.h>
#include <tools/sch_actions.h>
#include <tools/sch_point_editor.h>
#include <tools/sch_selection_tool.h>

#include <nlohmann/json.hpp>

#include <functional>
#include <map>
#include <memory>

using json = nlohmann::json;
using namespace SHAREDCOPPER;
using namespace SHAREDCOPPER::SCH_TOOL;

namespace
{

struct POINTS
{
    bool          inEvent = false; ///< the point editor is at work: what changes is its own doing
    ARC_EDIT_MODE arcMode = ARC_EDIT_MODE::KEEP_CENTER_ADJUST_ANGLE_RADIUS;
    json          ops = json::array();
};

std::map<int, POINTS> g_points;


std::string fail( int aSch, const std::string& aError )
{
    json j = SchSelectionReplyJson( aSch );
    j["ok"] = false;
    j["error"] = aError;
    return j.dump();
}


/// Run @a aStep of the point editor, and take the ops of what it pushed.
json run( int aSch, const std::function<void()>& aStep )
{
    POINTS& p = g_points[aSch];

    p.ops = json::array();
    p.inEvent = true;
    aStep();
    p.inEvent = false;
    SchViewerRefresh( aSch );
    return std::exchange( p.ops, json::array() );
}

} // namespace


void SHAREDCOPPER::SchPointsAttach( int aSch )
{
    auto pushed = [aSch]( const json& aOps )
    {
        json& ops = g_points[aSch].ops;
        ops.insert( ops.end(), aOps.begin(), aOps.end() );
    };

    SchTools( aSch ).points->HostSetCommits( [aSch, pushed]() { return SchMakeToolCommit( aSch, pushed ); } );
}


void SHAREDCOPPER::SchPointsSuspend( int aSch )
{
    SCH_POINT_EDITOR* points = SchTools( aSch ).points;

    if( points && !g_points[aSch].inEvent )
        points->HostEnd();
}


void SHAREDCOPPER::SchPointsSync( int aSch, bool aWanted )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.points || g_points[aSch].inEvent || t.points->IsDragging() )
        return;

    if( t.points->HostActive() )
    {
        const EDIT_POINTS* shown = t.points->HostPoints();

        if( aWanted && shown && shown->GetParent() == t.sel->GetSelection().Front() )
            return;

        t.points->HostEnd();
        SchViewerRefresh( aSch );
    }

    if( aWanted && t.points->HostBegin() )
        SchViewerRefresh( aSch );
}


json SHAREDCOPPER::SchPointsJson( int aSch )
{
    SCH_POINT_EDITOR* points = SchTools( aSch ).points;
    return points && points->HostActive() ? pointsJson( *points, g_points[aSch].arcMode ) : json();
}


std::string SHAREDCOPPER::SchPointEvent( int aSch, const std::string& aJson )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.points )
        return SchSelectionReply( aSch );

    const json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() )
        return fail( aSch, "bad event" );

    const std::string event = in.value( "event", "" );

    if( event == "cancel" )
    {
        if( t.points->IsDragging() )
        {
            run( aSch, [&]() { t.points->HostEvent( ACTIONS::cancelInteractive.MakeEvent() ); } );
            t.points->HostEnd();
            SchViewerAfterEdit( aSch, {} );
            SchSelectionAfterCommit( aSch );
        }

        return SchSelectionReply( aSch );
    }

    if( event == "arcEdit" )
    {
        if( const std::optional<ARC_EDIT_MODE> mode = arcEditModeFrom( in.value( "mode", "" ) ) )
        {
            t.points->HostEnd();
            t.points->HostSetArcEditMode( *mode );
            g_points[aSch].arcMode = *mode;
        }

        return SchSelectionReply( aSch );
    }

    if( !t.points->HostActive() )
        return fail( aSch, "nothing with points is selected" );

    auto mouse = [&]( TOOL_ACTIONS aAction, int aButton )
    {
        t.points->HostEvent( mouseEvent( *t.state, in.value( "x", 0.0 ), in.value( "y", 0.0 ), in.value( "mods", 0 ),
                                         aAction, aButton ) );
    };

    if( event == "motion" || event == "down" || event == "drag" )
    {
        run( aSch,
             [&]()
             {
                 if( event == "motion" )
                     mouse( TA_MOUSE_MOTION, BUT_NONE );
                 else
                     mouse( event == "down" ? TA_MOUSE_DOWN : TA_MOUSE_DRAG, BUT_LEFT );
             } );
        return SchSelectionReply( aSch );
    }

    json ops;

    if( event == "up" )
    {
        ops = run( aSch, [&]() { mouse( TA_MOUSE_UP, BUT_LEFT ); } );
    }
    else if( event == "add" || event == "remove" )
    {
        bool changed = false;

        ops = run( aSch,
                   [&]()
                   {
                       // (What is under the pointer)
                       mouse( TA_MOUSE_MOTION, BUT_NONE );
                       changed = t.points->HostCorner( event == "add" ? SCH_ACTIONS::pointEditorAddCorner
                                                                      : SCH_ACTIONS::pointEditorRemoveCorner );
                   } );

        if( !changed )
            return fail( aSch, "There is no corner to change here." );
    }
    else
    {
        return fail( aSch, "unknown event " + event );
    }

    json j = SchSelectionReplyJson( aSch );
    j["ops"] = ops;
    return j.dump();
}
