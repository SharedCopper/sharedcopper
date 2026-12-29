/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: drawing in a library document's symbol (see sym_tools.h): eeschema's EE_GRAPHIC_TOOL and
 * SCH_POINT_EDITOR one event at a time (KiCad patches 0148 and 0149), text as
 * SYMBOL_EDITOR_DRAWING_TOOLS::TwoClickPlace() places it, the anchor as its PlaceAnchor() does, and
 * SYMBOL_EDITOR_EDIT_TOOL's clipboard (patch 0150). Derived from KiCad sources (Copyright The KiCad Developers,
 * GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_shape_events.h"
#include "sym_tools_state.h"
#include "sym_viewer.h"

#include <lib_symbol.h>
#include <pgm_base.h>
#include <sch_text.h>
#include <sch_textbox.h>
#include <settings/settings_manager.h>
#include <string_utils.h>
#include <symbol_editor_settings.h>
#include <tool/actions.h>
#include <tool/edit_points.h>
#include <tools/ee_graphic_tool.h>
#include <tools/ee_grid_helper.h>
#include <tools/sch_actions.h>
#include <tools/sch_point_editor.h>
#include <tools/sch_selection_tool.h>
#include <tools/symbol_editor_edit_tool.h>
#include <tools/symbol_editor_move_tool.h>
#include <view/view.h>

using json = nlohmann::json;
using namespace SHAREDCOPPER;
using namespace SHAREDCOPPER::SCH_TOOL;
using namespace SHAREDCOPPER::SYM_TOOL;

namespace
{

SYMBOL_EDITOR_SETTINGS* settings()
{
    return GetAppSettings<SYMBOL_EDITOR_SETTINGS>( "symbol_editor" );
}


/// A mouse event at the pointer, which goes there.
TOOL_EVENT mouse( TOOLS& s, const json& in, TOOL_ACTIONS aAction, int aButton )
{
    return mouseEvent( s, x( in ), y( in ), mods( in ), aAction, aButton );
}


// ---- The drawing tools

/// One event for the drawing tool in use, and the ops of the shape it finished, if it did.
json drawEvent( TOOLS& s, const std::function<void()>& aRun )
{
    LIB_SYMBOL* symbol = s.State().m_symbol;

    if( s.drawTool.empty() || !symbol || !s.graphics->HostRunning() )
        return fail( s, "no drawing tool in use" );

    SYM_LIB_EDIT edit( s.lib, symbol->m_Uuid );
    s.rebuilt = false;
    aRun();

    // What was placed shows at once, not with the pointer's next move
    if( s.graphics->HostRunning() )
        s.graphics->HostEvent( ACTIONS::refreshPreview.MakeEvent() );
    else
        s.drawTool.clear();

    // (Most events commit nothing, and there is no need to look for changes)
    const json ops = s.rebuilt ? edit.Finish() : json::array();

    SymViewerRefresh( s.lib );
    json j = s.Reply();
    j["ops"] = ops;
    return j;
}


json drawTool( TOOLS& s, const json& in )
{
    const std::string  name = in.value( "tool", "" );
    const TOOL_ACTION* action = shapeAction( name, true, in.value( "mode", "" ) );

    if( !action && !name.empty() )
        return fail( s, "no such drawing tool" );

    cancelMove( s );
    cancelPlacing( s );
    drawEndPoints( s );
    s.graphics->HostStop();
    s.drawTool.clear();

    if( !action )
    {
        SymViewerRefresh( s.lib );
        return s.Reply();
    }

    // (From a hotkey, KiCad's tools start at the pointer; from a button they don't: ACTION_TOOLBAR::onToolEvent())
    TOOL_EVENT evt = action->MakeEvent();
    evt.SetHasPosition( false );

    if( in.contains( "x" ) )
    {
        s.PointAt( x( in ), y( in ) );
        evt.SetMousePosition( VECTOR2D( x( in ) / 100.0, y( in ) / 100.0 ) );
        evt.SetHasPosition( true );
    }

    if( !s.graphics->HostStart( evt ) )
        return fail( s, "Graphics can't be added here: a derived symbol has its parent's." );

    s.drawTool = name;
    SymViewerRefresh( s.lib );
    return s.Reply();
}


json drawKey( TOOLS& s, const json& in )
{
    const TOOL_ACTION* action = shapeKey( in.value( "key", "" ), in.value( "mode", "" ) );

    if( !action )
        return fail( s, "key: finish, back, posture, cycle, cancel, or mode" );

    return drawEvent( s, [&]() { s.graphics->HostEvent( action->MakeEvent() ); } );
}


json drawText( TOOLS& s, const json& in )
{
    SCH_TEXTBOX* box = dynamic_cast<SCH_TEXTBOX*>( s.graphics->HostDialogItem() );

    if( !box )
        return fail( s, "no text box waits for its text" );

    return drawEvent( s,
                      [&]()
                      {
                          if( in.contains( "text" ) )
                              box->SetText( wxString::FromUTF8( in.value( "text", "" ) ) );

                          s.graphics->HostDialogDone( in.contains( "text" ) );
                      } );
}


// ---- Text and the anchor

json placeText( TOOLS& s, const json& in )
{
    const SYMBOL_EDIT_STATE editor = s.State();
    const wxString          value = wxString::FromUTF8( in.value( "text", "" ) );

    if( !editor.m_symbol || editor.m_isAlias )
        return fail( s, "Text can't be added here: a derived symbol has its parent's." );

    if( NoPrintableChars( value ) )
        return fail( s, "Text needs at least one character you can see." );

    auto      text = std::make_unique<SCH_TEXT>( VECTOR2I( 0, 0 ), value, LAYER_DEVICE );
    const int size = schIUScale.MilsToIU( settings()->m_Defaults.text_size );

    text->SetParent( editor.m_symbol );
    text->SetTextSize( VECTOR2I( size, size ) );

    if( editor.m_drawSpecificUnit )
        text->SetUnit( editor.m_unit );

    if( editor.m_drawSpecificBodyStyle )
        text->SetBodyStyle( editor.m_bodyStyle );

    return placeItem( s, in, std::move( text ) );
}


json placeAnchor( TOOLS& s, const json& in )
{
    const SYMBOL_EDIT_STATE editor = s.State();

    if( !editor.m_symbol || editor.m_isAlias )
        return fail( s, "A derived symbol's anchor is its parent's." );

    s.PointAt( x( in ), y( in ) );

    EE_GRID_HELPER grid( s.tools.get() );
    const VECTOR2I at = in.value( "snap", true ) ? grid.AlignGrid( toIU( x( in ), y( in ) ), GRID_HELPER_GRIDS::GRID_CURRENT )
                                                 : toIU( x( in ), y( in ) );

    json j = runEdit( s, {},
                      [&]()
                      {
                          SCH_COMMIT commit( s.tools.get() );
                          commit.Modify( editor.m_symbol );
                          editor.m_symbol->Move( -at );
                          commit.Push( wxS( "Move Symbol Anchor" ) );
                      } );
    j["at"] = { (double) at.x * 100, (double) at.y * 100 };
    return j;
}


// ---- The clipboard

json copyItems( TOOLS& s, const json& in, bool aCut )
{
    std::string text;
    json        j;

    auto format = [&]()
    {
        text = s.edit->FormatSelection();

        if( aCut && !text.empty() )
            s.edit->DoDelete( ACTIONS::doDelete.MakeEvent() );
    };

    if( aCut )
    {
        j = runEdit( s, in, format );
    }
    else
    {
        if( in.contains( "x" ) )
            s.PointAt( x( in ), y( in ) );

        if( in.contains( "choice" ) )
            s.choice = SCH_TOOL_CHOICE{ in.value( "choice", "" ), in.value( "more", false ) };

        format();

        if( s.sel->GetSelection().IsHover() )
            s.sel->ClearSelection( true );

        j = s.Reply();
    }

    if( text.empty() )
    {
        j["ok"] = false;

        if( !j.contains( "pending" ) )
            j["error"] = "Nothing to copy: select pins, graphics, or text.";
    }
    else
    {
        j["text"] = text;
    }

    return j;
}


json pasteItems( TOOLS& s, const json& in )
{
    const std::string text = in.value( "text", "" );

    if( s.State().m_isAlias )
        return fail( s, "Nothing can be pasted here: a derived symbol has its parent's pins and graphics." );

    if( text.empty() )
        return fail( s, "Nothing to paste" );

    // ("graphics": Import Graphics' items. The pointer holds the drawing's origin; or with "stay" they stay where they are,
    // to be dropped there at once. KiCad's Paste brings the top left item to the pointer.)
    const bool graphics = in.value( "graphics", false );
    json j = moveBegin( s, in,
                        [&]( SCH_COMMIT& aCommit )
                        {
                            if( !s.edit->PasteItems( text, aCommit ) )
                                return false;

                            if( graphics )
                            {
                                SCH_SELECTION& selection = s.sel->GetSelection();

                                // (The move takes them from the reference point to the cursor, and keeps the point of
                                // what is moving)
                                for( EDA_ITEM* item : selection )
                                    item->SetFlags( IS_MOVING );

                                selection.SetReferencePoint( in.value( "stay", false )
                                                                     ? VECTOR2I( s.controls->GetCursorPosition( true ) )
                                                                     : VECTOR2I( 0, 0 ) );
                            }

                            return true;
                        } );

    if( !j.value( "ok", false ) )
        j["error"] = "Nothing to paste";

    return j;
}


json duplicateItems( TOOLS& s, const json& in )
{
    if( s.State().m_isAlias )
        return fail( s, "Nothing can be added here: a derived symbol has its parent's pins and graphics." );

    return moveBegin( s, in, [&]( SCH_COMMIT& aCommit ) { return s.edit->DuplicateItems( aCommit ); } );
}


// ---- Edit points

/// The points of what is selected, if it has any and nothing else is under way.
void syncPoints( TOOLS& s )
{
    if( s.points->IsDragging() )
        return;

    const SCH_SELECTION& selection = s.sel->GetSelection();
    EDA_ITEM*            item = selection.Size() == 1 && !selection.IsHover() ? selection.Front() : nullptr;

    const bool want = item && s.editable && s.drawTool.empty() && !s.placing && !s.areaActive && !s.pending
                      && !s.move->HostInProgress();

    if( s.points->HostActive() )
    {
        const EDIT_POINTS* points = s.points->HostPoints();

        if( want && points && points->GetParent() == item )
            return;

        drawEndPoints( s );
    }

    if( want && s.points->HostBegin() )
        SymViewerRefresh( s.lib );
}


json pointEvent( TOOLS& s, const TOOL_EVENT& aEvent )
{
    s.points->HostEvent( aEvent );
    SymViewerRefresh( s.lib );
    return s.Reply();
}


json pointDown( TOOLS& s, const json& in )
{
    LIB_SYMBOL*      symbol = s.State().m_symbol;
    const TOOL_EVENT evt = mouse( s, in, TA_MOUSE_DOWN, BUT_LEFT );

    if( !symbol || !s.points->HostActive() )
        return fail( s, "nothing with points is selected" );

    s.pointEdit = std::make_unique<SYM_LIB_EDIT>( s.lib, symbol->m_Uuid );
    s.pointDragged = false;
    return pointEvent( s, evt );
}


json pointUp( TOOLS& s, const json& in )
{
    if( !s.pointEdit )
        return fail( s, "no point is being dragged" );

    // (Finish() suspends the tools, which ends the points and what they were editing)
    const std::unique_ptr<SYM_LIB_EDIT> edit = std::move( s.pointEdit );
    const bool                          dragged = s.pointDragged;

    pointEvent( s, mouse( s, in, TA_MOUSE_UP, BUT_LEFT ) );

    // (A press without a drag changed nothing)
    const json ops = dragged ? edit->Finish() : json::array();

    json j = s.Reply();
    j["ops"] = ops;
    return j;
}


json corner( TOOLS& s, const json& in )
{
    const std::string what = in.value( "what", "" );
    LIB_SYMBOL*       symbol = s.State().m_symbol;

    if( !symbol || !s.points->HostActive() )
        return fail( s, "Select a line or a polygon first." );

    // (What is under the pointer)
    pointEvent( s, mouse( s, in, TA_MOUSE_MOTION, BUT_NONE ) );

    SYM_LIB_EDIT edit( s.lib, symbol->m_Uuid );

    if( ( what != "add" && what != "remove" )
        || !s.points->HostCorner( what == "add" ? SCH_ACTIONS::pointEditorAddCorner
                                                : SCH_ACTIONS::pointEditorRemoveCorner ) )
    {
        return fail( s, "There is no corner to change here." );
    }

    const json ops = edit.Finish();
    json       j = s.Reply();
    j["ops"] = ops;
    return j;
}

} // namespace


const HANDLERS& SYM_TOOL::drawHandlers()
{
    static const HANDLERS all = {
        { "drawTool", drawTool },
        { "drawMotion",
          []( TOOLS& s, const json& in )
          {
              s.graphics->HostEvent( mouse( s, in, TA_MOUSE_MOTION, BUT_NONE ) );
              SymViewerRefresh( s.lib );
              return json{ { "ok", true } };
          } },
        { "drawClick",
          []( TOOLS& s, const json& in )
          {
              const bool twice = in.value( "double", false );

              return drawEvent( s,
                                [&]()
                                {
                                    s.graphics->HostEvent( mouse( s, in, TA_MOUSE_MOTION, BUT_NONE ) );
                                    s.graphics->HostEvent( mouse( s, in, twice ? TA_MOUSE_DBLCLICK : TA_MOUSE_CLICK,
                                                                  BUT_LEFT ) );
                                } );
          } },
        { "drawKey", drawKey },
        { "drawText", drawText },

        { "placeText", placeText },
        { "anchor", placeAnchor },

        { "copy", []( TOOLS& s, const json& in ) { return copyItems( s, in, false ); } },
        { "cut", []( TOOLS& s, const json& in ) { return copyItems( s, in, true ); } },
        { "paste", pasteItems },
        { "duplicate", duplicateItems },

        { "pointMotion",
          []( TOOLS& s, const json& in ) { return pointEvent( s, mouse( s, in, TA_MOUSE_MOTION, BUT_NONE ) ); } },
        { "pointDown", pointDown },
        { "pointDrag",
          []( TOOLS& s, const json& in )
          {
              if( !s.pointEdit )
                  return fail( s, "no point is being dragged" );

              json j = pointEvent( s, mouse( s, in, TA_MOUSE_DRAG, BUT_LEFT ) );
              s.pointDragged |= s.points->IsDragging();
              return j;
          } },
        { "pointUp", pointUp },
        { "pointCancel",
          []( TOOLS& s, const json& in )
          {
              drawEndPoints( s );
              return s.Reply();
          } },
        { "corner", corner },
        { "arcEdit",
          []( TOOLS& s, const json& in )
          {
              if( const std::optional<ARC_EDIT_MODE> mode = arcEditModeFrom( in.value( "mode", "" ) ) )
              {
                  drawEndPoints( s );
                  s.points->HostSetArcEditMode( *mode );
              }

              return s.Reply();
          } },
    };

    return all;
}


void SYM_TOOL::drawEndPoints( TOOLS& s )
{
    if( s.points->HostActive() )
    {
        const std::vector<KIID> kept = s.kiids;
        const bool              dragging = s.points->IsDragging();

        // (A drag is undone, with the items as they were)
        if( dragging )
            s.points->HostEvent( ACTIONS::cancelInteractive.MakeEvent() );

        s.points->HostEnd();

        if( dragging )
            selectAgain( s, kept );

        SymViewerRefresh( s.lib );
    }

    s.pointEdit.reset();
    s.pointDragged = false;
}


void SYM_TOOL::drawSettle( TOOLS& s, json& aReply )
{
    // Another symbol, unit or body style is shown: the tool goes on there, where it can
    if( !s.drawTool.empty() && !s.graphics->HostRunning() )
    {
        TOOL_EVENT evt = shapeAction( s.drawTool, true )->MakeEvent();
        evt.SetHasPosition( false );

        if( !s.graphics->HostStart( evt ) )
            s.drawTool.clear();
    }

    syncPoints( s );

    aReply["tool"] = s.drawTool;

    if( !s.drawTool.empty() )
    {
        aReply["drawing"] = s.graphics->HostInProgress();
        aReply["step"] = s.graphics->HostStep();
        aReply["needsText"] = s.graphics->HostDialogItem() != nullptr;

        if( s.drawTool == "arc" )
            aReply["arcMode"] = arcModeName( settings()->m_ArcDrawMode );
    }

    if( s.points->HostActive() )
        aReply["points"] = pointsJson( *s.points, settings()->m_ArcEditMode );
}


void SYM_TOOL::drawLeave( TOOLS& s )
{
    drawEndPoints( s );
    s.graphics->HostStop();
}


void SYM_TOOL::drawRedrawn( TOOLS& s )
{
    s.graphics->HostRedrawn();
    s.points->HostRedrawn();
}


void SYM_TOOL::drawSuspend( TOOLS& s )
{
    drawEndPoints( s );
}


void SYM_TOOL::drawResume( TOOLS& s )
{
    // A shape being drawn stays, as long as there's a symbol to draw it in
    const SYMBOL_EDIT_STATE editor = s.State();

    if( !editor.m_symbol || editor.m_isAlias )
    {
        s.graphics->HostStop();
        s.drawTool.clear();
    }

    syncPoints( s );
}
