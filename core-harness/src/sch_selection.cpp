/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper schematic selection and editing tools (see sch_selection.h): eeschema's
 * SCH_SELECTION_TOOL::Main() and SCH_MOVE_TOOL's move loop, one UI event per call, and SCH_EDIT_TOOL's
 * rotate, mirror and delete on a capturing commit (sch_collab.h). Everything they decide is
 * eeschema's code (KiCad patches 0047, 0048). The clarification menu's item texts are
 * SELECTION_TOOL::doSelectionMenu()'s (common/tool/selection_tool.cpp). Derived from KiCad sources
 * (Copyright The KiCad Developers, GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_selection.h"
#include "sch_collab.h"
#include "sch_drawing.h"
#include "sch_viewer.h"
#include "schematic.h"
#include "view_controls.h"

#include <base_units.h>
#include <eeschema_settings.h>
#include <mouse_drag_action.h>
#include <pgm_base.h>
#include <preview_items/selection_area.h>
#include <sch_collectors.h>
#include <sch_commit.h>
#include <sch_line.h>
#include <sch_screen.h>
#include <sch_sheet.h>
#include <sch_sheet_path.h>
#include <schematic.h>
#include <settings/settings_manager.h>
#include <tool/actions.h>
#include <tool/tool_manager.h>
#include <tools/sch_actions.h>
#include <tools/sch_drawing_tools.h>
#include <tools/sch_edit_tool.h>
#include <tools/sch_line_wire_bus_tool.h>
#include <tools/sch_move_tool.h>
#include <tools/sch_selection_tool.h>
#include <tools/sch_tool_utils.h>
#include <units_provider.h>
#include <view/view.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <map>
#include <memory>
#include <optional>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


std::string kiidStr( const KIID& aId )
{
    return utf8( aId.AsString() );
}


/// nm (the API's unit) to schematic IU (100 nm) and back
VECTOR2I toIU( double aX, double aY )
{
    return VECTOR2I( KiROUND( aX / 100.0 ), KiROUND( aY / 100.0 ) );
}


json boxNm( const BOX2I& aBox )
{
    return { (double) aBox.GetX() * 100, (double) aBox.GetY() * 100, (double) aBox.GetWidth() * 100,
             (double) aBox.GetHeight() * 100 };
}


UNITS_PROVIDER& unitsProvider()
{
    static UNITS_PROVIDER units( schIUScale, EDA_UNITS::MM );
    return units;
}


struct CHOICE
{
    std::string kiid;
    bool        more = false;
};


struct PENDING
{
    json candidates = json::array();
    bool more = false;
};


struct STATE
{
    SCH_SELECTION_TOOL*                         sel = nullptr;
    SCH_MOVE_TOOL*                              move = nullptr;
    SCH_EDIT_TOOL*                              edit = nullptr;
    SCH_LINE_WIRE_BUS_TOOL*                     wire = nullptr;
    SCH_DRAWING_TOOLS*                          draw = nullptr;
    KIGFX::VIEW*                                view = nullptr;
    std::unique_ptr<SHAREDCOPPER::WEB_VIEW_CONTROLS> controls;
    std::vector<KIID>                           kiids;
    MOUSE_DRAG_ACTION                           dragAction = MOUSE_DRAG_ACTION::DRAG_SELECTED;
    std::optional<CHOICE>                       choice;
    std::optional<PENDING>                      pending;
    std::optional<SCH_SELECTION_FILTER_OPTIONS> rejected;
    json                                        autostart;
    VECTOR2I                                    areaOrigin;
    bool                                        areaActive = false;
    std::unique_ptr<SCH_COMMIT>                 moveCommit;
};

std::map<int, std::unique_ptr<STATE>> g_states;


/// SELECTION_TOOL::doSelectionMenu()'s entries
PENDING menuOf( SCH_COLLECTOR& aCollector )
{
    PENDING p;
    int     limit = std::min( 100, aCollector.GetCount() );

    for( int i = 0; i < limit; ++i )
    {
        EDA_ITEM* item = aCollector[i];
        p.candidates.push_back( { { "kiid", kiidStr( item->m_Uuid ) },
                                  { "text", utf8( item->GetItemDescription( &unitsProvider(), false ) ) },
                                  { "class", utf8( item->GetClass() ) } } );
    }

    p.more = aCollector.HasAdditionalItems();
    return p;
}


json filterJson( const SCH_SELECTION_FILTER_OPTIONS& f )
{
    return { { "lockedItems", f.lockedItems }, { "symbols", f.symbols },     { "text", f.text },
             { "wires", f.wires },             { "labels", f.labels },       { "pins", f.pins },
             { "graphics", f.graphics },       { "images", f.images },       { "ruleAreas", f.ruleAreas },
             { "otherItems", f.otherItems } };
}


void filterFrom( SCH_SELECTION_FILTER_OPTIONS& f, const json& j )
{
    auto set = [&]( const char* aName, bool& aField )
    {
        if( j.contains( aName ) && j[aName].is_boolean() )
            aField = j[aName].get<bool>();
    };

    set( "lockedItems", f.lockedItems );
    set( "symbols", f.symbols );
    set( "text", f.text );
    set( "wires", f.wires );
    set( "labels", f.labels );
    set( "pins", f.pins );
    set( "graphics", f.graphics );
    set( "images", f.images );
    set( "ruleAreas", f.ruleAreas );
    set( "otherItems", f.otherItems );
}


json rejectedJson( const SCH_SELECTION_FILTER_OPTIONS& f )
{
    json out = json::array();
    json all = filterJson( f ); // items() refers into it: it must outlive the loop

    for( const auto& [name, on] : all.items() )
    {
        if( on.get<bool>() )
            out.push_back( name );
    }

    return out;
}


const char* dragActionName( MOUSE_DRAG_ACTION a )
{
    switch( a )
    {
    case MOUSE_DRAG_ACTION::SELECT: return "select";
    case MOUSE_DRAG_ACTION::DRAG_ANY: return "dragAny";
    default: return "dragSelected";
    }
}


STATE* stateOf( int aSch )
{
    auto it = g_states.find( aSch );
    return it == g_states.end() || !it->second->sel || !it->second->view ? nullptr : it->second.get();
}


void syncKiids( STATE& s )
{
    s.kiids.clear();

    for( EDA_ITEM* item : s.sel->GetSelection() )
        s.kiids.push_back( item->m_Uuid );

    // SELECTION keeps its items in pointer order; KIID order is the same in every build
    std::sort( s.kiids.begin(), s.kiids.end(), []( const KIID& a, const KIID& b ) { return a < b; } );
}


json reply( STATE& s )
{
    syncKiids( s );

    json j;
    j["ok"] = true;
    j["selection"] = json::array();
    j["boxes"] = json::array();

    for( const KIID& id : s.kiids )
        j["selection"].push_back( kiidStr( id ) );

    for( EDA_ITEM* item : s.sel->GetSelection() )
        j["boxes"].push_back( boxNm( item->GetBoundingBox() ) );

    if( s.sel->GetSelection().GetSize() == 1 )
        j["description"] = utf8( s.sel->GetSelection().Front()->GetItemDescription( &unitsProvider(), true ) );

    if( s.pending )
        j["pending"] = { { "candidates", s.pending->candidates }, { "more", s.pending->more } };

    if( s.rejected )
        j["rejected"] = rejectedJson( *s.rejected );

    if( !s.autostart.is_null() )
        j["autostart"] = s.autostart;

    s.pending.reset();
    s.rejected.reset();
    s.choice.reset();
    s.autostart = json();
    return j;
}


std::string noViewer()
{
    return R"({"ok":false,"error":"the schematic's tools need its viewer","selection":[]})";
}


/// Latch the event's modifiers and put the pointer there, as the tool dispatcher does.
VECTOR2I startEvent( STATE& s, double aX, double aY, int aMods )
{
    s.pending.reset();
    s.rejected.reset();
    s.autostart = json();
    s.sel->SetModifierState( aMods & 1, aMods & 2, aMods & 4 );
    s.controls->SetMouse( VECTOR2D( aX / 100.0, aY / 100.0 ) );
    return toIU( aX, aY );
}


/// What an automatic start of a drawing tool (a click on a pin end or a line end) would draw.
void noteAutostart( STATE& s, OPT_TOOL_EVENT& aEvent )
{
    const char* tool = aEvent->IsAction( &SCH_ACTIONS::drawBus )     ? "bus"
                       : aEvent->IsAction( &SCH_ACTIONS::drawLines ) ? "lines"
                                                                     : "wire";
    VECTOR2I pos = aEvent->Position();
    s.autostart = { { "tool", tool }, { "x", (double) pos.x * 100 }, { "y", (double) pos.y * 100 } };

    // The event's parameters were made for the drawing tool's handler, which does not run here: the
    // host starts the drawing (SchDrawBegin()) with the line to continue
    const DRAW_SEGMENT_EVENT_PARAMS* params = aEvent->Parameter<const DRAW_SEGMENT_EVENT_PARAMS*>();

    if( params && params->sourceSegment )
        s.autostart["source"] = kiidStr( params->sourceSegment->m_Uuid );

    delete params;
    s.controls->ForceCursorPosition( false );
}


/// Run an edit tool's action on a capturing commit; the ops. A hover selection (the item under the
/// pointer, taken because nothing was selected) is dropped after, as the edit tools do.
json runEdit( int aSch, STATE& s, const TOOL_ACTION& aAction, double aX, double aY,
              const std::function<void( TOOL_EVENT& )>& aRun, const wxString& aMessage )
{
    s.controls->SetMouse( VECTOR2D( aX / 100.0, aY / 100.0 ) );

    std::unique_ptr<SCH_COMMIT> commit = SHAREDCOPPER::SchMakeCaptureCommit( aSch );
    TOOL_EVENT                  evt = aAction.MakeEvent();
    evt.SetCommit( commit.get() );
    aRun( evt );

    bool hover = s.sel->GetSelection().IsHover();
    json ops = commit->Empty() ? json::array() : SHAREDCOPPER::SchPushCaptured( aSch, *commit, aMessage );

    if( hover )
        s.sel->ClearSelection( true );

    json j = reply( s );
    j["ops"] = ops;
    return j;
}

/// R / Shift+R / X / Y while a move is in progress: the edit tool turns the moving items on the
/// move's commit (they are moving, so it stages nothing of its own) and the move goes on from
/// there, as SCH_MOVE_TOOL's loop does with those actions.
json editWhileMoving( STATE& s, const TOOL_ACTION& aAction, bool aRotate )
{
    TOOL_EVENT evt = aAction.MakeEvent();
    evt.SetCommit( s.moveCommit.get() );

    if( aRotate )
        s.edit->Rotate( evt );
    else
        s.edit->Mirror( evt );

    s.move->HostAfterEdit( aRotate );

    json j = reply( s );
    j["moving"] = true;
    j["ops"] = json::array();
    return j;
}

} // namespace


void SHAREDCOPPER::SchToolsViewAttached( int aSch, KIGFX::VIEW* aView )
{
    SCHEMATIC*    sch = GetSchematic( aSch );
    TOOL_MANAGER* tools = SchToolManager( aSch );

    if( !sch || !tools || !aView )
        return;

    std::unique_ptr<STATE>& s = g_states[aSch];

    if( !s )
        s = std::make_unique<STATE>();

    s->view = aView;
    s->controls = std::make_unique<WEB_VIEW_CONTROLS>( aView );
    tools->SetEnvironment( sch, aView, s->controls.get(), tools->GetSettings(), nullptr );

    if( !s->sel )
    {
        // eeschema's own tools, registered as the edit frame registers them but without
        // InitTools() (no menus, no transitions: nothing may run in a coroutine here)
        s->sel = new SCH_SELECTION_TOOL;
        s->move = new SCH_MOVE_TOOL;
        s->edit = new SCH_EDIT_TOOL;
        s->wire = new SCH_LINE_WIRE_BUS_TOOL;
        s->draw = new SCH_DRAWING_TOOLS;
        tools->RegisterTool( s->sel );
        tools->RegisterTool( s->move );
        tools->RegisterTool( s->edit );
        tools->RegisterTool( s->wire );
        tools->RegisterTool( s->draw );

        // eeschema loads the project's selection filter over the tool's defaults; a project
        // without a .kicad_prl gets SCH_SELECTION_FILTER_OPTIONS() (everything, locked too)
        s->sel->GetFilter() = SCH_SELECTION_FILTER_OPTIONS();

        STATE* raw = s.get();

        s->sel->SetClarifyHandler(
                [raw]( SCH_COLLECTOR& aCollector ) -> bool
                {
                    if( !raw->choice )
                    {
                        raw->pending = menuOf( aCollector );
                        return false;
                    }

                    CHOICE choice = *raw->choice;

                    if( choice.more )
                        aCollector.Combine();

                    if( choice.kiid.empty() )
                    {
                        raw->pending = menuOf( aCollector );
                        return false;
                    }

                    if( choice.kiid == "all" )
                        return true;

                    for( int i = 0; i < aCollector.GetCount(); ++i )
                    {
                        if( kiidStr( aCollector[i]->m_Uuid ) == choice.kiid )
                        {
                            EDA_ITEM* current = aCollector[i];
                            aCollector.Empty();
                            aCollector.Append( current );
                            return true;
                        }
                    }

                    return false; // the item went meanwhile
                } );

        s->sel->SetRejectedHandler(
                [raw]( const SCH_SELECTION_FILTER_OPTIONS& aRejected )
                {
                    raw->rejected = aRejected;
                } );

        s->sel->Reset( TOOL_BASE::MODEL_RELOAD );
    }
    else
    {
        s->sel->Reset( TOOL_BASE::REDRAW );
    }

    s->move->HostAttach();
    s->edit->HostAttach();
    s->wire->HostAttach();
    s->draw->HostAttach();
}


SHAREDCOPPER::SCH_TOOL_SET SHAREDCOPPER::SchTools( int aSch )
{
    SCH_TOOL_SET out;

    if( STATE* s = stateOf( aSch ) )
        out = { s->sel, s->move, s->edit, s->wire, s->draw, s->controls.get() };

    return out;
}


std::string SHAREDCOPPER::SchSelectionReply( int aSch )
{
    STATE* s = stateOf( aSch );
    return s ? reply( *s ).dump() : noViewer();
}


void SHAREDCOPPER::SchToolsViewDetached( int aSch )
{
    auto it = g_states.find( aSch );

    if( it == g_states.end() || !it->second->sel || !it->second->view )
        return;

    STATE& s = *it->second;
    SchMoveCancel( aSch );
    SchDrawReset( aSch );

    if( s.areaActive )
        s.sel->AreaCancel();

    s.areaActive = false;
    s.sel->ClearSelection( true );
    s.kiids.clear();
    s.view->Remove( &s.sel->GetSelection() );
    s.view = nullptr;

    if( TOOL_MANAGER* tools = SchToolManager( aSch ) )
        tools->SetEnvironment( GetSchematic( aSch ), nullptr, nullptr, tools->GetSettings(), nullptr );

    s.controls.reset();
}


void SHAREDCOPPER::SchToolsSheetChanged( int aSch )
{
    if( STATE* s = stateOf( aSch ) )
    {
        // eeschema's DisplayCurrentSheet() clears the selection
        SchMoveCancel( aSch );
        SchDrawReset( aSch );
        s->sel->ClearSelection( true );
        s->kiids.clear();
        s->sel->Reset( TOOL_BASE::REDRAW );
    }
}


void SHAREDCOPPER::SchSelectionAfterCommit( int aSch )
{
    STATE* s = stateOf( aSch );

    if( !s )
        return;

    // Remote modifies swap an item's data (and its flags) and removes drop items: select again
    // what is still there, by KIID, on the sheet shown
    std::vector<KIID> keep = s->kiids;
    SCHEMATIC*        sch = GetSchematic( aSch );
    s->sel->ClearSelection( true );

    for( const KIID& id : keep )
    {
        if( SCH_ITEM* item = sch->CurrentSheet().ResolveItem( id ) )
        {
            if( item->Type() == SCH_LINE_T && !item->HasFlag( STARTPOINT | ENDPOINT ) )
                item->SetFlags( STARTPOINT | ENDPOINT );

            s->sel->AddItemToSel( item, true );
        }
    }

    // The sheet was shown again (VIEW::Clear() dropped the selection's group)
    s->sel->Reset( TOOL_BASE::REDRAW );
    syncKiids( *s );
}


std::string SHAREDCOPPER::SchSelectionConfigure( int aSch, const std::string& aJson )
{
    STATE* s = stateOf( aSch );

    if( !s )
        return noViewer();

    json in = json::parse( aJson, nullptr, false );

    if( in.is_object() )
    {
        std::string drag = in.value( "dragAction", "" );

        if( drag == "select" )
            s->dragAction = MOUSE_DRAG_ACTION::SELECT;
        else if( drag == "dragSelected" )
            s->dragAction = MOUSE_DRAG_ACTION::DRAG_SELECTED;
        else if( drag == "dragAny" )
            s->dragAction = MOUSE_DRAG_ACTION::DRAG_ANY;

        if( in.contains( "dragIsMove" ) && in["dragIsMove"].is_boolean() )
        {
            if( EESCHEMA_SETTINGS* cfg = GetAppSettings<EESCHEMA_SETTINGS>( "eeschema" ) )
                cfg->m_Input.drag_is_move = in["dragIsMove"].get<bool>();
        }

        if( in.contains( "allowPinSwaps" ) && in["allowPinSwaps"].is_boolean() )
        {
            if( EESCHEMA_SETTINGS* cfg = GetAppSettings<EESCHEMA_SETTINGS>( "eeschema" ) )
                cfg->m_Input.allow_unconstrained_pin_swaps = in["allowPinSwaps"].get<bool>();
        }

        if( in.contains( "filter" ) && in["filter"].is_object() )
            filterFrom( s->sel->GetFilter(), in["filter"] );
    }

    json j = reply( *s );
    j["dragAction"] = dragActionName( s->dragAction );

    if( EESCHEMA_SETTINGS* cfg = GetAppSettings<EESCHEMA_SETTINGS>( "eeschema" ) )
    {
        j["dragIsMove"] = cfg->m_Input.drag_is_move;
        j["allowPinSwaps"] = cfg->m_Input.allow_unconstrained_pin_swaps;
    }

    j["filter"] = filterJson( s->sel->GetFilter() );
    return j.dump();
}


std::string SHAREDCOPPER::SchSelectionClick( int aSch, double aX, double aY, int aMods )
{
    STATE* s = stateOf( aSch );

    if( !s )
        return noViewer();

    VECTOR2I       pos = startEvent( *s, aX, aY, aMods );
    OPT_TOOL_EVENT autostart = s->sel->ClickAt( pos );

    if( autostart )
        noteAutostart( *s, autostart );

    return reply( *s ).dump();
}


std::string SHAREDCOPPER::SchSelectionDisambiguate( int aSch, double aX, double aY, int aMods )
{
    STATE* s = stateOf( aSch );

    if( !s )
        return noViewer();

    s->sel->DisambiguateAt( startEvent( *s, aX, aY, aMods ) );
    return reply( *s ).dump();
}


std::string SHAREDCOPPER::SchSelectionChoose( int aSch, const std::string& aJson )
{
    STATE* s = stateOf( aSch );

    if( !s )
        return noViewer();

    json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() )
        return R"({"ok":false,"error":"bad choice"})";

    double      x = in.value( "x", 0.0 ), y = in.value( "y", 0.0 );
    int         mods = in.value( "mods", 0 );
    std::string kind = in.value( "kind", "click" );
    VECTOR2I    pos = startEvent( *s, x, y, mods );

    s->choice = CHOICE{ in.value( "choice", "" ), in.value( "more", false ) };

    if( kind == "disambiguate" )
    {
        s->sel->DisambiguateAt( pos );
    }
    else if( kind == "double" )
    {
        s->sel->DoubleClickAt( pos );
    }
    else
    {
        OPT_TOOL_EVENT autostart = s->sel->ClickAt( pos );

        if( autostart )
            noteAutostart( *s, autostart );
    }

    return reply( *s ).dump();
}


std::string SHAREDCOPPER::SchSelectionDoubleClick( int aSch, double aX, double aY, int aMods )
{
    STATE* s = stateOf( aSch );

    if( !s )
        return noViewer();

    VECTOR2I   pos = startEvent( *s, aX, aY, aMods );
    SCHEMATIC* sch = GetSchematic( aSch );
    auto       action = s->sel->DoubleClickAt( pos );
    json       j = reply( *s );

    switch( action )
    {
    case SCH_SELECTION_TOOL::DOUBLE_CLICK_ACTION::ENTER_SHEET:
    {
        j["action"] = "enterSheet";

        if( SCH_SHEET* sheet = dynamic_cast<SCH_SHEET*>( s->sel->GetSelection().Front() ) )
        {
            SCH_SHEET_PATH path = sch->CurrentSheet();
            path.push_back( sheet );
            j["sheet"] = utf8( path.Path().AsString() );
        }

        break;
    }

    case SCH_SELECTION_TOOL::DOUBLE_CLICK_ACTION::ENTER_GROUP: j["action"] = "enterGroup"; break;
    default: j["action"] = "properties"; break;
    }

    return j.dump();
}


std::string SHAREDCOPPER::SchSelectionDragStart( int aSch, double aX, double aY, int aMods )
{
    STATE* s = stateOf( aSch );

    if( !s )
        return noViewer();

    VECTOR2I pos = startEvent( *s, aX, aY, aMods );
    auto     action = s->sel->DragStartAt( pos, s->dragAction );
    json     j;

    switch( action )
    {
    case SCH_SELECTION_TOOL::DRAG_START_ACTION::NONE: j = reply( *s ); j["action"] = "none"; break;
    case SCH_SELECTION_TOOL::DRAG_START_ACTION::MOVE: j = reply( *s ); j["action"] = "move"; break;
    case SCH_SELECTION_TOOL::DRAG_START_ACTION::DRAG: j = reply( *s ); j["action"] = "drag"; break;
    case SCH_SELECTION_TOOL::DRAG_START_ACTION::TABLE_CELLS: j = reply( *s ); j["action"] = "tableCells"; break;
    case SCH_SELECTION_TOOL::DRAG_START_ACTION::LASSO:
    case SCH_SELECTION_TOOL::DRAG_START_ACTION::AREA:
        // The lasso is drawn as a rectangle here (eeschema's default selection mode)
        s->areaOrigin = pos;
        s->areaActive = true;
        j = reply( *s );
        j["action"] = "area";
        break;
    }

    return j.dump();
}


std::string SHAREDCOPPER::SchSelectionAreaMove( int aSch, double aX, double aY )
{
    STATE* s = stateOf( aSch );

    if( !s || !s->areaActive )
        return s ? reply( *s ).dump() : noViewer();

    const KIGFX::PREVIEW::SELECTION_AREA& area = s->sel->AreaUpdate( s->areaOrigin, toIU( aX, aY ) );
    json j = reply( *s );
    j["mode"] = area.GetMode() == SELECTION_MODE::TOUCHING_RECTANGLE ? "touching" : "inside";
    BOX2I box( area.GetOrigin(), area.GetEnd() - area.GetOrigin() );
    box.Normalize();
    j["box"] = boxNm( box );
    return j.dump();
}


std::string SHAREDCOPPER::SchSelectionAreaEnd( int aSch, double aX, double aY )
{
    STATE* s = stateOf( aSch );

    if( !s )
        return noViewer();

    if( s->areaActive )
    {
        s->sel->AreaUpdate( s->areaOrigin, toIU( aX, aY ) );
        s->sel->AreaEnd();
        s->areaActive = false;
    }

    return reply( *s ).dump();
}


std::string SHAREDCOPPER::SchSelectionCancel( int aSch )
{
    STATE* s = stateOf( aSch );

    if( !s )
        return noViewer();

    bool had = !s->sel->GetSelection().Empty();

    if( s->areaActive )
    {
        s->sel->AreaCancel();
        s->areaActive = false;
    }

    s->sel->ClearSelection();
    json j = reply( *s );
    j["cleared"] = had ? "selection" : "";
    return j.dump();
}


std::string SHAREDCOPPER::SchSelectionSet( int aSch, const std::string& aKiidsJson )
{
    STATE* s = stateOf( aSch );

    if( !s )
        return noViewer();

    json       ids = json::parse( aKiidsJson, nullptr, false );
    SCHEMATIC* sch = GetSchematic( aSch );
    s->sel->ClearSelection( true );

    if( ids.is_array() )
    {
        for( const json& id : ids )
        {
            if( !id.is_string() )
                continue;

            if( SCH_ITEM* item = sch->CurrentSheet().ResolveItem( KIID( wxString::FromUTF8( id.get<std::string>() ) ) ) )
            {
                // A whole line, as a click away from its ends selects it
                if( item->Type() == SCH_LINE_T )
                    item->SetFlags( STARTPOINT | ENDPOINT );

                s->sel->AddItemToSel( item, true );
            }
        }
    }

    return reply( *s ).dump();
}


std::string SHAREDCOPPER::SchSelectionGet( int aSch )
{
    STATE* s = stateOf( aSch );
    return s ? reply( *s ).dump() : noViewer();
}


std::string SHAREDCOPPER::SchMoveBegin( int aSch, bool aDrag, double aX, double aY )
{
    STATE* s = stateOf( aSch );

    if( !s )
        return noViewer();

    SchMoveCancel( aSch );
    s->pending.reset();
    s->controls->SetMouse( VECTOR2D( aX / 100.0, aY / 100.0 ) );
    s->moveCommit = SchMakeCaptureCommit( aSch );

    // The move tool's RequestSelection() asks the clarify handler where the item under the pointer
    // is ambiguous: without a choice it notes the candidates ("pending") and nothing moves
    if( !s->move->HostBegin( s->moveCommit.get(), aDrag ) )
    {
        s->moveCommit.reset();
        json j = reply( *s );
        j["ok"] = false;
        j["error"] = "nothing to move";
        return j.dump();
    }

    json j = reply( *s );
    j["items"] = j["selection"];
    return j.dump();
}


std::string SHAREDCOPPER::SchMoveChoose( int aSch, bool aDrag, double aX, double aY, const std::string& aChoice,
                                         bool aMore )
{
    STATE* s = stateOf( aSch );

    if( !s )
        return noViewer();

    SchMoveCancel( aSch );
    s->choice = CHOICE{ aChoice, aMore };
    std::string r = SchMoveBegin( aSch, aDrag, aX, aY );
    s->choice.reset();
    return r;
}


std::string SHAREDCOPPER::SchMoveBeginCommit( int aSch, std::unique_ptr<SCH_COMMIT> aCommit, double aX, double aY )
{
    STATE* s = stateOf( aSch );

    if( !s )
    {
        aCommit->Revert();
        return noViewer();
    }

    SchMoveCancel( aSch );
    s->controls->SetMouse( VECTOR2D( aX / 100.0, aY / 100.0 ) );
    s->moveCommit = std::move( aCommit );

    // Paste(): SCH_ACTIONS::move on the paste's commit
    if( !s->move->HostBegin( s->moveCommit.get(), false ) )
    {
        s->moveCommit->Revert();
        s->moveCommit.reset();
        SchViewerAfterEdit( aSch, {} );
        json j = reply( *s );
        j["ok"] = false;
        j["error"] = "nothing to move";
        return j.dump();
    }

    SchViewerRefresh( aSch );
    json j = reply( *s );
    j["items"] = j["selection"];
    return j.dump();
}


void SHAREDCOPPER::SchMoveTo( int aSch, double aX, double aY, bool aSnap )
{
    STATE* s = stateOf( aSch );

    if( !s || !s->move->HostInProgress() )
        return;

    s->controls->SetMouse( VECTOR2D( aX / 100.0, aY / 100.0 ) );
    s->move->HostMove( toIU( aX, aY ), aSnap );
    SchViewerRefresh( aSch );
}


std::string SHAREDCOPPER::SchMoveEnd( int aSch )
{
    STATE* s = stateOf( aSch );

    if( !s || !s->move->HostInProgress() || !s->moveCommit )
        return R"({"ok":false,"error":"no move in progress","ops":[]})";

    s->move->HostEnd();
    std::unique_ptr<SCH_COMMIT> commit = std::move( s->moveCommit );
    bool hover = s->sel->GetSelection().IsHover();
    json ops = commit->Empty() ? json::array() : SchPushCaptured( aSch, *commit, wxS( "Move" ) );

    // finalizeMoveOperation() asks the selection tool to drop a hover selection (an action, which
    // runs nothing here)
    if( hover )
        s->sel->ClearSelection( true );

    json j = reply( *s );
    j["ops"] = ops;
    return j.dump();
}


void SHAREDCOPPER::SchMoveCancel( int aSch )
{
    auto it = g_states.find( aSch );

    if( it == g_states.end() || !it->second->move || !it->second->move->HostInProgress() )
        return;

    STATE& s = *it->second;
    s.move->HostCancel();

    if( s.moveCommit )
        s.moveCommit->Revert();

    s.moveCommit.reset();
    SchViewerAfterEdit( aSch, {} );
}


std::string SHAREDCOPPER::SchEditRotate( int aSch, bool aClockwise, double aX, double aY )
{
    STATE* s = stateOf( aSch );

    if( !s )
        return noViewer();

    if( s->move->HostInProgress() )
        return editWhileMoving( *s, aClockwise ? SCH_ACTIONS::rotateCW : SCH_ACTIONS::rotateCCW, true ).dump();

    return runEdit( aSch, *s, aClockwise ? SCH_ACTIONS::rotateCW : SCH_ACTIONS::rotateCCW, aX, aY,
                    [&]( TOOL_EVENT& aEvt ) { s->edit->Rotate( aEvt ); }, wxS( "Rotate" ) )
            .dump();
}


std::string SHAREDCOPPER::SchEditMirror( int aSch, bool aVertical, double aX, double aY )
{
    STATE* s = stateOf( aSch );

    if( !s )
        return noViewer();

    if( s->move->HostInProgress() )
        return editWhileMoving( *s, aVertical ? SCH_ACTIONS::mirrorV : SCH_ACTIONS::mirrorH, false ).dump();

    return runEdit( aSch, *s, aVertical ? SCH_ACTIONS::mirrorV : SCH_ACTIONS::mirrorH, aX, aY,
                    [&]( TOOL_EVENT& aEvt ) { s->edit->Mirror( aEvt ); }, wxS( "Mirror" ) )
            .dump();
}


std::string SHAREDCOPPER::SchEditDeleteSelection( int aSch, double aX, double aY )
{
    STATE* s = stateOf( aSch );

    if( !s )
        return noViewer();

    return runEdit( aSch, *s, ACTIONS::doDelete, aX, aY,
                    [&]( TOOL_EVENT& aEvt ) { s->edit->DoDelete( aEvt ); }, wxS( "Delete" ) )
            .dump();
}


namespace
{

/// The attributes SCH_EDIT_TOOL::SetAttribute() toggles, by the page's names.
const TOOL_ACTION* attributeAction( const std::string& aName )
{
    if( aName == "dnp" )
        return &SCH_ACTIONS::setDNP;
    else if( aName == "excludeFromSim" )
        return &SCH_ACTIONS::setExcludeFromSim;
    else if( aName == "excludeFromBOM" )
        return &SCH_ACTIONS::setExcludeFromBOM;
    else if( aName == "excludeFromBoard" )
        return &SCH_ACTIONS::setExcludeFromBoard;
    else if( aName == "excludeFromPosFiles" )
        return &SCH_ACTIONS::setExcludeFromPosFiles;

    return nullptr;
}


bool attributeOf( SCH_ITEM* aItem, const std::string& aName, const SCH_SHEET_PATH* aSheet, const wxString& aVariant )
{
    if( aName == "dnp" )
        return aItem->GetDNP( aSheet, aVariant );
    else if( aName == "excludeFromSim" )
        return aItem->GetExcludedFromSim( aSheet, aVariant );
    else if( aName == "excludeFromBOM" )
        return aItem->GetExcludedFromBOM( aSheet, aVariant );
    else if( aName == "excludeFromBoard" )
        return aItem->GetExcludedFromBoard( aSheet, aVariant );
    else
        return aItem->GetExcludedFromPosFiles( aSheet, aVariant );
}

} // namespace


std::string SHAREDCOPPER::SchEditSwap( int aSch, const std::string& aKind, double aX, double aY )
{
    STATE* s = stateOf( aSch );

    if( !s )
        return noViewer();

    const TOOL_ACTION* action = nullptr;
    wxString           message;

    if( aKind == "swap" )
    {
        action = &SCH_ACTIONS::swap;
        message = wxS( "Swap" );
    }
    else if( aKind == "swapPins" )
    {
        action = &SCH_ACTIONS::swapPins;
        message = wxS( "Swap Pins" );
    }
    else if( aKind == "swapPinLabels" )
    {
        action = &SCH_ACTIONS::swapPinLabels;
        message = wxS( "Swap Pin Labels" );
    }
    else if( aKind == "swapUnitLabels" )
    {
        action = &SCH_ACTIONS::swapUnitLabels;
        message = wxS( "Swap Unit Labels" );
    }
    else
    {
        return json{ { "ok", false }, { "error", "swap: swap, swapPins, swapPinLabels or swapUnitLabels" } }.dump();
    }

    auto run = [&]( TOOL_EVENT& aEvt )
    {
        if( aKind == "swap" )
            s->edit->Swap( aEvt );
        else if( aKind == "swapPins" )
            s->edit->SwapPins( aEvt );
        else if( aKind == "swapPinLabels" )
            s->edit->SwapPinLabels( aEvt );
        else
            s->edit->SwapUnitLabels( aEvt );
    };

    // Alt+S during a move swaps the moving items on the move's commit, as eeschema's move loop
    // passes the swap to the edit tool
    if( aKind == "swap" && s->move->HostInProgress() )
    {
        TOOL_EVENT evt = action->MakeEvent();
        evt.SetCommit( s->moveCommit.get() );
        s->edit->Swap( evt );
        s->move->HostAfterEdit( false );
        json j = reply( *s );
        j["moving"] = true;
        j["ops"] = json::array();
        return j.dump();
    }

    s->edit->HostTakeMessage();
    json     j = runEdit( aSch, *s, *action, aX, aY, run, message );
    wxString msg = s->edit->HostTakeMessage();

    // What eeschema's info bar would say when the tool refuses
    if( !msg.IsEmpty() )
        j["message"] = utf8( msg );

    return j.dump();
}


std::string SHAREDCOPPER::SchEditToggleAttribute( int aSch, const std::string& aName, double aX, double aY )
{
    STATE* s = stateOf( aSch );

    if( !s )
        return noViewer();

    const TOOL_ACTION* action = attributeAction( aName );

    if( !action )
    {
        return json{ { "ok", false },
                     { "error", "attribute: dnp, excludeFromSim, excludeFromBOM, excludeFromBoard or excludeFromPosFiles" } }
                .dump();
    }

    return runEdit( aSch, *s, *action, aX, aY,
                    [&]( TOOL_EVENT& aEvt )
                    {
                        s->edit->SetAttribute( aEvt );
                    },
                    wxS( "Toggle Attribute" ) )
            .dump();
}


std::string SHAREDCOPPER::SchSelectionActions( int aSch )
{
    STATE*     s = stateOf( aSch );
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !s || !sch )
        return noViewer();

    // SCH_EDIT_TOOL::Init()'s and SCH_SELECTION_TOOL::Init()'s menu conditions on the selection
    SCH_SELECTION&     sel = s->sel->GetSelection();
    EESCHEMA_SETTINGS* cfg = GetAppSettings<EESCHEMA_SETTINGS>( "eeschema" );
    bool               multiplePins = sel.GetSize() > 1 && sel.OnlyContains( { SCH_PIN_T } );
    json               j;

    j["ok"] = true;
    j["swap"] = sel.GetSize() > 1 && sel.OnlyContains( SCH_EDIT_TOOL::SwappableItems );
    j["swapPinLabels"] = multiplePins;
    j["swapUnitLabels"] = !GetSameSymbolMultiUnitSelection( sel ).empty();
    j["swapPins"] = multiplePins && cfg && cfg->m_Input.allow_unconstrained_pin_swaps;

    // The Attributes submenu: shown when the selection has a symbol, sheet or rule area; each item
    // checked when every one of them has it (attribDNPCond() and friends)
    SCH_SHEET_PATH sheet = sch->CurrentSheet();
    wxString       variant = sch->GetCurrentVariant();
    json           attributes = json::object();
    bool           hasSymbol = sel.HasType( SCH_SYMBOL_T );

    if( hasSymbol || sel.HasType( SCH_SHEET_T ) || sel.HasType( SCH_RULE_AREA_T ) )
    {
        for( std::string name : { "excludeFromSim", "excludeFromBOM", "excludeFromBoard", "excludeFromPosFiles", "dnp" } )
        {
            if( name == "excludeFromPosFiles" && !hasSymbol )
                continue;

            int checked = 0;
            int unchecked = 0;

            for( EDA_ITEM* item : sel )
            {
                if( !item->IsType( { SCH_SYMBOL_T, SCH_SHEET_T, SCH_RULE_AREA_T } ) )
                    continue;

                if( attributeOf( static_cast<SCH_ITEM*>( item ), name, &sheet, variant ) )
                    checked++;
                else
                    unchecked++;
            }

            attributes[name] = checked > 0 && unchecked == 0;
        }
    }

    j["attributes"] = attributes;

    // Change / Update Symbol(s): offered for a selection of symbols only
    j["symbols"] = sel.OnlyContains( { SCH_SYMBOL_T } ) ? (int) sel.CountType( SCH_SYMBOL_T ) : 0;
    return j.dump();
}
