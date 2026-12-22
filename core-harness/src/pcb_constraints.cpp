/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper's geometric constraint tool (see pcb_constraints.h): pcbnew's CONSTRAINT_EDIT_TOOL one UI event per
 * call (KiCad patch 0140), its commits captured as ops (capture.h). The panel's rows follow
 * widgets/constraint_list_view.cpp and the value rules dialogs/dialog_constraint_value.cpp. Derived from KiCad
 * sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "pcb_constraints.h"
#include "capture.h"
#include "harness.h"
#include "selection.h"
#include "view_controls.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <board_item.h>
#include <constraints/board_constraint_adapter.h>
#include <constraints/constraint_builder.h>
#include <constraints/pcb_constraint.h>
#include <pcb_shape.h>
#include <pcbnew_settings.h>
#include <settings/settings_manager.h>
#include <tool/actions.h>
#include <tool/tool_manager.h>
#include <tools/constraint_edit_tool.h>
#include <tools/constraint_overlay.h>
#include <tools/pcb_actions.h>
#include <tools/pcb_selection_tool.h>
#include <units_provider.h>
#include <view/view.h>

#include <wx/image.h>
#include <wx/mstream.h>

#include <algorithm>
#include <cmath>
#include <initializer_list>
#include <limits>
#include <map>
#include <optional>
#include <unordered_set>
#include <vector>

// The badge icons: resources/bitmaps_png/png/constraint_<token>_64.png, built in by CMakeLists.txt as
// { "token", bytes, size } rows
#include "constraint_icons.inc"

using json = nlohmann::json;

namespace
{

struct STATE
{
    CONSTRAINT_EDIT_TOOL*    tool = nullptr;
    bool                     needsReset = true;
    PCB_CONSTRAINT_TYPE      type = PCB_CONSTRAINT_TYPE::UNDEFINED; ///< of the running pick
    std::vector<json>        groups;
    std::vector<BOARD_ITEM*> orphans;
};

std::map<int, STATE> g_states;


std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


KIID kiidOf( const json& aReq )
{
    auto it = aReq.find( "id" );
    return it != aReq.end() && it->is_string() ? KIID( wxString::FromUTF8( it->get<std::string>() ) ) : niluuid;
}


int kicadMods( int aMods )
{
    return ( aMods & 1 ? MD_SHIFT : 0 ) | ( aMods & 2 ? MD_CTRL : 0 ) | ( aMods & 4 ? MD_ALT : 0 );
}


UNITS_PROVIDER& units()
{
    static UNITS_PROVIDER provider( pcbIUScale, EDA_UNITS::MM );
    return provider;
}


/// The icon of a constraint type, from the built-in images (there is no image archive here).
wxImage iconOf( PCB_CONSTRAINT_TYPE aType )
{
    if( !wxImage::FindHandler( wxBITMAP_TYPE_PNG ) )
        wxImage::AddHandler( new wxPNGHandler );

    const std::string token = ConstraintTypeToken( aType );

    for( const CONSTRAINT_ICON& icon : CONSTRAINT_ICONS )
    {
        if( token == icon.token )
        {
            wxMemoryInputStream stream( icon.data, icon.size );
            return wxImage( stream, wxBITMAP_TYPE_PNG );
        }
    }

    return wxImage();
}


/// The board's constraint tool, registered on first use; nullptr without a viewer.
CONSTRAINT_EDIT_TOOL* toolOf( int aBoard, STATE& st )
{
    TOOL_MANAGER* tools = SHAREDCOPPER::GetToolManager( aBoard );

    if( !tools || !tools->GetView() || !SHAREDCOPPER::GetSessionControls( aBoard ) )
        return nullptr;

    // The tool reads and sets the selection tool's selection
    SHAREDCOPPER::SelectionGet( aBoard );

    if( !st.tool )
    {
        CONSTRAINT_BADGE_ITEM::SetIconSource( iconOf );

        st.tool = tools->GetTool<CONSTRAINT_EDIT_TOOL>();

        if( !st.tool )
        {
            st.tool = new CONSTRAINT_EDIT_TOOL;
            st.tool->SetIsFootprintEditor( SHAREDCOPPER::ForFootprintEditor( tools ) );
            tools->RegisterTool( st.tool );
        }

        STATE* raw = &st;
        st.tool->SetHostCommitFactory(
                [tools, raw]()
                {
                    return SHAREDCOPPER::MakeCaptureCommit( tools, &raw->groups, &raw->orphans );
                } );
    }

    if( st.needsReset )
    {
        st.needsReset = false;
        st.tool->Reset( TOOL_BASE::MODEL_RELOAD );
    }

    return st.tool;
}


/// The tool while it is in a view, for the hooks that must not bring it up.
CONSTRAINT_EDIT_TOOL* liveTool( int aBoard )
{
    auto it = g_states.find( aBoard );
    return it != g_states.end() && !it->second.needsReset ? it->second.tool : nullptr;
}


json valueJson( const PCB_CONSTRAINT& aConstraint )
{
    return { { "type", ConstraintTypeToken( aConstraint.GetConstraintType() ) },
             { "label", utf8( ConstraintTypeLabel( aConstraint.GetConstraintType() ) ) },
             { "value", *aConstraint.GetValue() },
             { "driving", aConstraint.IsDriving() },
             { "length", ConstraintValueIsLength( aConstraint.GetConstraintType() ) } };
}


json rowJson( BOARD* aBoard, const PCB_CONSTRAINT& aConstraint, const BOARD_CONSTRAINT_DIAGNOSTICS& aDiag,
              const std::unordered_set<KIID>& aOnBoard )
{
    json items = json::array();
    json members = json::array();

    for( const CONSTRAINT_MEMBER& member : aConstraint.GetMembers() )
    {
        // Resolving a member that is not on the board scans the whole board
        BOARD_ITEM* item = aOnBoard.contains( member.m_item ) ? aBoard->ResolveItem( member.m_item, true ) : nullptr;

        items.push_back( utf8( ConstraintMemberLabel( item, member, &units() ) ) );
        members.push_back( utf8( member.m_item.AsString() ) );
    }

    auto in = [&]( const std::vector<KIID>& aIds )
    {
        return std::find( aIds.begin(), aIds.end(), aConstraint.m_Uuid ) != aIds.end();
    };

    const char* state = in( aDiag.errored )       ? "missing"
                        : in( aDiag.conflicting ) ? "over"
                        : in( aDiag.redundant )   ? "redundant"
                                                  : "ok";

    json row = { { "id", utf8( aConstraint.m_Uuid.AsString() ) },
                 { "type", ConstraintTypeToken( aConstraint.GetConstraintType() ) },
                 { "label", utf8( ConstraintDisplayLabel( aConstraint, EDA_UNITS::MM ) ) },
                 { "items", items },
                 { "members", members },
                 { "state", state } };

    if( aConstraint.HasValue() )
    {
        row["value"] = *aConstraint.GetValue();
        row["driving"] = aConstraint.IsDriving();
        row["length"] = ConstraintValueIsLength( aConstraint.GetConstraintType() );
    }

    return row;
}


json selectedRow( int aBoard, CONSTRAINT_EDIT_TOOL* aTool )
{
    BOARD*     board = SHAREDCOPPER::GetBoard( aBoard );
    const KIID id = aTool->HostSelected();

    if( !board || id == niluuid )
        return json();

    PCB_CONSTRAINT* constraint = dynamic_cast<PCB_CONSTRAINT*>( board->ResolveItem( id, true ) );

    return constraint ? rowJson( board, *constraint, aTool->HostDiagnosis(), CollectMemberCandidateIds( board ) )
                      : json();
}


/// DIALOG_CONSTRAINT_VALUE::TransferDataFromWindow()'s checks; "" when the dialog would take the value.
std::string valueError( PCB_CONSTRAINT_TYPE aType, double aValue, bool aDriving )
{
    if( !std::isfinite( aValue ) )
        return "The value is not a number.";

    if( !aDriving )
        return "";

    if( ConstraintValueIsLength( aType ) )
    {
        if( aValue <= 0 )
            return "Enter a value greater than zero.";

        return aValue > std::numeric_limits<int>::max() ? "The value is too large." : "";
    }

    if( aType == PCB_CONSTRAINT_TYPE::ARC_ANGLE )
        return aValue <= 0.0 || aValue >= 360.0 ? "Enter an arc angle between 0 and 360 degrees." : "";

    return aValue < 0.0 || aValue > 180.0 ? "Enter an angle between 0 and 180 degrees." : "";
}


/// The types CONSTRAINT_EDIT_TOOL::Init() offers in the Constraints menu for a selection; the types picked point by
/// point are always there.
json typesFor( const PCB_SELECTION& aSelection )
{
    json                 fits = json::array();
    std::vector<SHAPE_T> shapes;

    for( EDA_ITEM* item : aSelection )
    {
        if( item->Type() != PCB_SHAPE_T )
            return fits;

        shapes.push_back( static_cast<PCB_SHAPE*>( item )->GetShape() );
    }

    auto radial = []( SHAPE_T aShape )
    {
        return aShape == SHAPE_T::CIRCLE || aShape == SHAPE_T::ARC;
    };

    auto centered = [&]( SHAPE_T aShape )
    {
        return radial( aShape ) || aShape == SHAPE_T::ELLIPSE || aShape == SHAPE_T::ELLIPSE_ARC;
    };

    auto offer = [&]( bool aOffered, std::initializer_list<PCB_CONSTRAINT_TYPE> aTypes )
    {
        if( !aOffered )
            return;

        for( PCB_CONSTRAINT_TYPE type : aTypes )
            fits.push_back( ConstraintTypeToken( type ) );
    };

    using T = PCB_CONSTRAINT_TYPE;

    if( shapes.size() == 1 )
    {
        offer( shapes[0] == SHAPE_T::SEGMENT, { T::HORIZONTAL, T::VERTICAL, T::FIXED_LENGTH } );
        offer( radial( shapes[0] ), { T::FIXED_RADIUS } );
        offer( shapes[0] == SHAPE_T::ARC, { T::ARC_ANGLE } );
    }
    else if( shapes.size() == 2 )
    {
        const SHAPE_T a = shapes[0];
        const SHAPE_T b = shapes[1];
        const bool    lineA = a == SHAPE_T::SEGMENT;
        const bool    lineB = b == SHAPE_T::SEGMENT;

        offer( lineA && lineB, { T::PARALLEL, T::PERPENDICULAR, T::EQUAL_LENGTH, T::COLLINEAR, T::ANGULAR_DIMENSION } );
        offer( ( lineA && centered( b ) ) || ( lineB && centered( a ) ) || ( radial( a ) && radial( b ) ),
               { T::TANGENT } );
        offer( centered( a ) && centered( b ), { T::CONCENTRIC } );
        offer( radial( a ) && radial( b ), { T::EQUAL_RADIUS } );
    }

    return fits;
}


json fail( const std::string& aError )
{
    return json{ { "ok", false }, { "error", aError } };
}


/// After a call into the tool: the ops of what it pushed (the add and its solve are one group)
void collect( int aBoard, STATE& st, json& aOut )
{
    if( st.groups.empty() )
        return;

    json ops = SHAREDCOPPER::MergeOpGroups( aBoard, st.groups );
    st.groups.clear();

    for( BOARD_ITEM* item : st.orphans )
        delete item;

    st.orphans.clear();

    // (the tool diagnosed the board after its last push: ConstraintsAfterCommit() solves again only when
    // something shows the result)
    SHAREDCOPPER::ViewerAfterCommit( aBoard );

    if( !ops.empty() )
        aOut["ops"] = ops;
}


/// The call itself; what it returns is merged over the state.
json perform( int aBoard, STATE& st, const json& aReq )
{
    CONSTRAINT_EDIT_TOOL* tool = st.tool;
    BOARD*                board = SHAREDCOPPER::GetBoard( aBoard );
    const std::string     what = aReq.value( "do", "" );
    json                  out = json::object();

    auto withSelection = [&]()
    {
        out["selection"] = json::parse( SHAREDCOPPER::SelectionGet( aBoard ) );
    };

    if( what == "state" )
    {
        const PCB_SELECTION& selection =
                SHAREDCOPPER::GetToolManager( aBoard )->GetTool<PCB_SELECTION_TOOL>()->GetSelection();
        bool constrained = false;

        for( EDA_ITEM* item : selection )
        {
            for( const PCB_CONSTRAINT* constraint : board->Constraints() )
            {
                for( const CONSTRAINT_MEMBER& member : constraint->GetMembers() )
                    constrained |= member.m_item == item->m_Uuid;
            }
        }

        out["fits"] = typesFor( selection );
        out["constrained"] = constrained;
        return out;
    }

    if( what == "start" )
    {
        PCB_CONSTRAINT_TYPE type = ConstraintTypeFromToken( wxString::FromUTF8( aReq.value( "type", std::string() ) ) );

        if( type == PCB_CONSTRAINT_TYPE::UNDEFINED )
            return fail( "unknown constraint type " + aReq.value( "type", std::string() ) );

        st.type = type;
        tool->HostStart( type );
        return out;
    }

    if( what == "event" )
    {
        if( !tool->HostPicking() )
            return fail( "no constraint is being picked" );

        const std::string type = aReq.value( "type", "" );
        const int         mods = kicadMods( aReq.value( "mods", 0 ) );
        const VECTOR2D    pos( aReq.value( "x", 0.0 ), aReq.value( "y", 0.0 ) );
        TOOL_EVENT        evt;

        if( type == "motion" )
            evt = TOOL_EVENT( TC_MOUSE, TA_MOUSE_MOTION, BUT_NONE | mods );
        else if( type == "click" )
            evt = TOOL_EVENT( TC_MOUSE, TA_MOUSE_CLICK, BUT_LEFT | mods );
        else if( type == "cancel" )
            evt = ACTIONS::cancelInteractive.MakeEvent();
        else
            return fail( "unknown event " + type );

        if( type != "cancel" )
        {
            SHAREDCOPPER::GetSessionControls( aBoard )->SetMouse( pos );
            evt.SetMousePosition( pos );
        }

        tool->HostEvent( evt );
        return out;
    }

    if( what == "stop" )
    {
        tool->HostStop();
        return out;
    }

    if( what == "answer" )
    {
        const PCB_CONSTRAINT* pending = tool->HostPending();

        if( !pending )
            return fail( "no constraint is waiting for a value" );

        if( !aReq.contains( "value" ) )
        {
            tool->HostAnswer( std::nullopt );
            return out;
        }

        const double value = aReq["value"].get<double>();
        const bool   driving = aReq.value( "driving", true );

        if( std::string error = valueError( pending->GetConstraintType(), value, driving ); !error.empty() )
            return fail( error );

        tool->HostAnswer( std::make_pair( value, driving ) );
        return out;
    }

    if( what == "setValue" || what == "remove" || what == "highlight" )
    {
        const KIID      id = kiidOf( aReq );
        PCB_CONSTRAINT* constraint =
                id == niluuid ? nullptr : dynamic_cast<PCB_CONSTRAINT*>( board->ResolveItem( id, true ) );

        if( !constraint )
            return fail( "the constraint is not on the board any more" );

        if( what == "remove" )
        {
            tool->RemoveConstraintById( id );
            return out;
        }

        if( what == "setValue" )
        {
            const double value = aReq.value( "value", std::numeric_limits<double>::quiet_NaN() );
            const bool   driving = aReq.value( "driving", true );

            if( !constraint->HasValue() )
                return fail( "this constraint has no value" );

            if( std::string error = valueError( constraint->GetConstraintType(), value, driving ); !error.empty() )
                return fail( error );

            tool->HostSetValue( id, value, driving );
            return out;
        }

        tool->HighlightConstraintMembers( id, aReq.value( "member", -1 ) );
        withSelection();

        BOX2I box;

        for( EDA_ITEM* item : SHAREDCOPPER::GetToolManager( aBoard )->GetTool<PCB_SELECTION_TOOL>()->GetSelection() )
            box.Merge( item->ViewBBox() );

        if( box.GetWidth() || box.GetHeight() )
            out["box"] = { box.GetX(), box.GetY(), box.GetWidth(), box.GetHeight() };

        return out;
    }

    if( what == "removeSelected" )
    {
        if( !tool->TryDeleteSelectedConstraint() )
            return fail( "no constraint is selected" );

        return out;
    }

    if( what == "removeFromSelection" )
    {
        tool->RemoveConstraints( PCB_ACTIONS::removeConstraints.MakeEvent() );
        return out;
    }

    if( what == "hover" )
    {
        SHAREDCOPPER::GetSessionControls( aBoard )->SetMouse(
                VECTOR2D( aReq.value( "x", 0.0 ), aReq.value( "y", 0.0 ) ) );
        tool->onHoverMotion( TOOL_EVENT( TC_MOUSE, TA_MOUSE_MOTION, BUT_NONE ) );
        return out;
    }

    if( what == "show" )
    {
        tool->ShowConstraints( aReq.value( "always", false ) ? PCB_ACTIONS::showConstraints.MakeEvent()
                                                             : PCB_ACTIONS::hideConstraints.MakeEvent() );
        return out;
    }

    if( what == "auto" )
    {
        if( aReq.value( "on", true ) != tool->GetAutoConstraints() )
            tool->ToggleAutoConstraints( PCB_ACTIONS::toggleAutoConstraints.MakeEvent() );

        return out;
    }

    if( what == "list" )
    {
        const BOARD_CONSTRAINT_DIAGNOSTICS& diag = tool->HostDiagnosis();
        const std::unordered_set<KIID>      onBoard = CollectMemberCandidateIds( board );
        json                                rows = json::array();

        for( PCB_CONSTRAINT* constraint : CollectResolvedConstraints( board ) )
            rows.push_back( rowJson( board, *constraint, diag, onBoard ) );

        out["rows"] = rows;
        return out;
    }

    return fail( "unknown constraint call " + what );
}

} // namespace


std::string SHAREDCOPPER::PcbConstraints( int aBoard, const std::string& aJson )
{
    STATE&                st = g_states[aBoard];
    CONSTRAINT_EDIT_TOOL* tool = toolOf( aBoard, st );

    if( !tool )
        return fail( "the board's constraint tools need its viewer" ).dump();

    json req = json::parse( aJson, nullptr, false );

    if( !req.is_object() )
        return fail( "bad request" ).dump();

    json out = perform( aBoard, st, req );
    collect( aBoard, st, out );

    BOARD*           board = GetBoard( aBoard );
    PCBNEW_SETTINGS* cfg = GetAppSettings<PCBNEW_SETTINGS>( "pcbnew" );

    json j = { { "ok", true },
               { "picking", json() },
               { "pending", json() },
               { "selected", selectedRow( aBoard, tool ) },
               { "always", cfg && cfg->m_Display.m_ShowConstraints },
               { "auto", tool->GetAutoConstraints() },
               { "any", BoardHasConstraints( board ) } };

    if( tool->HostPicking() )
    {
        j["picking"] = { { "type", ConstraintTypeToken( st.type ) },
                         { "picked", tool->HostPickedCount() },
                         { "point", tool->HostNextIsPoint() } };
    }

    if( const PCB_CONSTRAINT* pending = tool->HostPending() )
        j["pending"] = valueJson( *pending );

    if( wxString notice = tool->HostTakeNotice(); !notice.IsEmpty() )
        j["notice"] = utf8( notice );

    j.update( out );
    return j.dump();
}


bool SHAREDCOPPER::ConstraintBadgeClick( int aBoard, const VECTOR2I& aPos )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !BoardHasConstraints( board ) )
        return false;

    CONSTRAINT_EDIT_TOOL* tool = toolOf( aBoard, g_states[aBoard] );

    if( !tool )
        return false;

    if( tool->SelectConstraintAt( aPos ) )
        return true;

    tool->ClearConstraintSelection();
    return false;
}


bool SHAREDCOPPER::ConstraintBadgeClear( int aBoard )
{
    CONSTRAINT_EDIT_TOOL* tool = liveTool( aBoard );
    return tool && tool->ClearConstraintSelection();
}


json SHAREDCOPPER::ConstraintSelected( int aBoard, bool aItemsSelected )
{
    CONSTRAINT_EDIT_TOOL* tool = liveTool( aBoard );

    if( !tool )
        return json();

    if( aItemsSelected )
        tool->ClearConstraintSelection();

    return selectedRow( aBoard, tool );
}


void SHAREDCOPPER::ConstraintsAfterCommit( int aBoard )
{
    if( CONSTRAINT_EDIT_TOOL* tool = liveTool( aBoard ) )
        tool->refreshOverlay( TOOL_EVENT( TC_MESSAGE, TA_MODEL_CHANGE ) );
}


void SHAREDCOPPER::ConstraintsViewChanged( int aBoard )
{
    if( CONSTRAINT_EDIT_TOOL* tool = liveTool( aBoard ) )
    {
        // Its overlay is in the old view
        tool->Reset( TOOL_BASE::SHUTDOWN );
        g_states[aBoard].needsReset = true;
    }
}


void SHAREDCOPPER::ConstraintsForget( int aBoard )
{
    ConstraintsViewChanged( aBoard );
    g_states.erase( aBoard );
}
