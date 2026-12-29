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

const std::vector<std::pair<std::string, const TOOL_ACTION*>>& drawActions()
{
    static const std::vector<std::pair<std::string, const TOOL_ACTION*>> all = {
        { "rectangle", &SCH_ACTIONS::drawRectangle },   { "circle", &SCH_ACTIONS::drawCircle },
        { "ellipse", &SCH_ACTIONS::drawEllipse },       { "arc", &SCH_ACTIONS::drawArc },
        { "ellipseArc", &SCH_ACTIONS::drawEllipseArc }, { "bezier", &SCH_ACTIONS::drawBezier },
        { "lines", &SCH_ACTIONS::drawSymbolLines },     { "polygon", &SCH_ACTIONS::drawSymbolPolygon },
        { "textBox", &SCH_ACTIONS::drawSymbolTextBox },
    };

    return all;
}


/// By ARC_DRAW_MODE
const char* const ARC_MODES[] = { "center", "startEndMid", "startEndCenter", "tangent", "startDirEnd" };

/// By ARC_EDIT_MODE
const char* const ARC_EDIT_MODES[] = { "center", "endpoints", "angle" };


template <size_t N>
std::optional<int> indexOf( const char* const ( &aNames )[N], const json& in )
{
    const std::string name = in.value( "mode", "" );

    for( size_t i = 0; i < N; ++i )
    {
        if( name == aNames[i] )
            return (int) i;
    }

    return std::nullopt;
}


SYMBOL_EDITOR_SETTINGS* settings()
{
    return GetAppSettings<SYMBOL_EDITOR_SETTINGS>( "symbol_editor" );
}


/// A mouse event at the pointer, which goes there.
TOOL_EVENT mouse( TOOLS& s, const json& in, TOOL_ACTIONS aAction, int aButton )
{
    const int m = mods( in );
    const int kicad = ( m & 1 ? MD_SHIFT : 0 ) | ( m & 2 ? MD_CTRL : 0 ) | ( m & 4 ? MD_ALT : 0 );

    s.PointAt( x( in ), y( in ) );

    TOOL_EVENT evt( TC_MOUSE, aAction, aButton | kicad );
    evt.SetMousePosition( VECTOR2D( x( in ) / 100.0, y( in ) / 100.0 ) );
    return evt;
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
    const TOOL_ACTION* action = nullptr;

    for( const auto& [tool, itsAction] : drawActions() )
    {
        if( tool == name )
            action = itsAction;
    }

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

    if( const std::optional<int> mode = indexOf( ARC_MODES, in ); mode && name == "arc" )
        action = &SCH_ACTIONS::DrawArcForMode( (ARC_DRAW_MODE) *mode );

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
    const std::string  key = in.value( "key", "" );
    const TOOL_ACTION* action = nullptr;

    if( key == "finish" )
        action = &ACTIONS::finishInteractive;
    else if( key == "back" )
        action = &ACTIONS::deleteLastPoint;
    else if( key == "posture" )
        action = &ACTIONS::arcPosture;
    else if( key == "cycle" )
        action = &ACTIONS::cycleArcDrawMode;
    else if( key == "cancel" )
        action = &ACTIONS::cancelInteractive;
    else if( const std::optional<int> mode = indexOf( ARC_MODES, in ); key == "mode" && mode )
        action = &SCH_ACTIONS::DrawArcForMode( (ARC_DRAW_MODE) *mode );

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

const SCH_SHAPE* editedArc( const TOOLS& s )
{
    const EDIT_POINTS* points = s.points->HostPoints();
    const SCH_SHAPE*   shape = points ? dynamic_cast<const SCH_SHAPE*>( points->GetParent() ) : nullptr;
    return shape && shape->GetShape() == SHAPE_T::ARC ? shape : nullptr;
}


json pointsJson( TOOLS& s )
{
    json at = json::array();

    if( const EDIT_POINTS* points = s.points->HostPoints() )
    {
        auto add = [&]( const EDIT_POINT& aPoint )
        {
            at.push_back( { (double) aPoint.GetPosition().x * 100, (double) aPoint.GetPosition().y * 100 } );
        };

        for( unsigned i = 0; i < points->PointsSize(); ++i )
            add( points->Point( i ) );

        for( unsigned i = 0; i < points->LinesSize(); ++i )
            add( points->Line( i ) );
    }

    json j = { { "at", at },
               { "hovered", s.points->HasPoint() },
               { "dragging", s.points->IsDragging() },
               { "corners",
                 { { "add", s.points->HostCanCorner( SCH_ACTIONS::pointEditorAddCorner ) },
                   { "remove", s.points->HostCanCorner( SCH_ACTIONS::pointEditorRemoveCorner ) } } } };

    if( editedArc( s ) )
        j["arcEditMode"] = ARC_EDIT_MODES[(int) settings()->m_ArcEditMode];

    return j;
}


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
              if( const std::optional<int> mode = indexOf( ARC_EDIT_MODES, in ) )
              {
                  drawEndPoints( s );
                  s.points->HostSetArcEditMode( (ARC_EDIT_MODE) *mode );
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
        for( const auto& [tool, action] : drawActions() )
        {
            if( tool != s.drawTool )
                continue;

            TOOL_EVENT evt = action->MakeEvent();
            evt.SetHasPosition( false );

            if( !s.graphics->HostStart( evt ) )
            {
                s.drawTool.clear();
                break;
            }
        }
    }

    syncPoints( s );

    aReply["tool"] = s.drawTool;

    if( !s.drawTool.empty() )
    {
        aReply["drawing"] = s.graphics->HostInProgress();
        aReply["needsText"] = s.graphics->HostDialogItem() != nullptr;

        if( s.drawTool == "arc" )
            aReply["arcMode"] = ARC_MODES[(int) settings()->m_ArcDrawMode];
    }

    if( s.points->HostActive() )
        aReply["points"] = pointsJson( s );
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
