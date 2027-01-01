/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the symbol editor's tools (see sym_tools.h). What they decide is eeschema's code (KiCad patches 0047,
 * 0144 and 0145); placing a pin follows SYMBOL_EDITOR_DRAWING_TOOLS::TwoClickPlace(), Repeat Last Item its
 * RepeatDrawItem(), and a pin's values DIALOG_PIN_PROPERTIES. Derived from KiCad sources (Copyright The KiCad
 * Developers, GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sym_tools.h"
#include "sch_properties.h"
#include "sym_tools_state.h"
#include "sym_viewer.h"

#include <lib_symbol.h>
#include <pgm_base.h>
#include <pin_type.h>
#include <sch_commit.h>
#include <sch_pin.h>
#include <settings/settings_manager.h>
#include <symbol_editor_settings.h>
#include <tool/actions.h>
#include <tools/ee_graphic_tool.h>
#include <tools/ee_grid_helper.h>
#include <tools/sch_actions.h>
#include <tools/sch_point_editor.h>
#include <tools/sch_selection_tool.h>
#include <tools/symbol_editor_edit_tool.h>
#include <tools/symbol_editor_move_tool.h>
#include <tools/symbol_editor_pin_tool.h>
#include <view/view.h>

using json = nlohmann::json;
using namespace SHAREDCOPPER;
using namespace SHAREDCOPPER::SCH_TOOL;
using namespace SHAREDCOPPER::SYM_TOOL;

TOOLS::~TOOLS()
{
    moveCommit.reset();
    placing.reset();
}


bool TOOLS::Syncable( const LIB_SYMBOL* s )
{
    return s && s->IsMultiUnit() && !s->UnitsLocked();
}


SYMBOL_EDIT_STATE TOOLS::State()
{
    const SYM_VIEW_STATE shown = SymViewerState( lib );
    LIB_SYMBOL*          s = shown.symbol ? shown.symbol : SymLibSymbol( lib, symbol );
    SYMBOL_EDIT_STATE    out;

    if( shown.symbol )
        symbol = shown.symbol->m_Uuid;

    out.m_symbol = s;
    out.m_unit = shown.unit;
    out.m_bodyStyle = shown.bodyStyle;
    out.m_synchronizePins = syncPins && Syncable( s );
    out.m_isAlias = s && !s->IsRoot();
    out.m_showHiddenFields = shown.hiddenFields;
    out.m_showHiddenPins = shown.hiddenPins;
    out.m_drawSpecificUnit = s && s->UnitsLocked();
    return out;
}


namespace
{

std::map<int, std::unique_ptr<TOOLS>> g_tools;


TOOLS* toolsOf( int aLib )
{
    auto it = g_tools.find( aLib );
    return it == g_tools.end() || !it->second->view ? nullptr : it->second.get();
}


SCH_PIN* itemPin( LIB_SYMBOL* aSymbol, const std::string& aKiid )
{
    return dynamic_cast<SCH_PIN*>( itemOf( aSymbol, aKiid ) );
}

} // namespace


json SYM_TOOL::fail( TOOLS& s, const std::string& aError )
{
    json j = s.Reply();
    j["ok"] = false;
    j["error"] = aError;
    return j;
}


SCH_ITEM* SYM_TOOL::itemOf( LIB_SYMBOL* aSymbol, const std::string& aKiid )
{
    const KIID id( wxString::FromUTF8( aKiid ) );

    if( aSymbol )
    {
        for( SCH_ITEM& item : aSymbol->GetDrawItems() )
        {
            if( item.m_Uuid == id )
                return &item;
        }
    }

    return nullptr;
}


void SYM_TOOL::selectAgain( TOOLS& s, const std::vector<KIID>& aKiids )
{
    LIB_SYMBOL* symbol = s.State().m_symbol;

    for( const KIID& id : aKiids )
    {
        SCH_ITEM* item = itemOf( symbol, kiidStr( id ) );

        if( item && s.sel->Selectable( item ) )
            s.sel->AddItemToSel( item, true );
    }
}


// ---- Moves

void SYM_TOOL::cancelMove( TOOLS& s )
{
    if( !s.move || !s.move->HostInProgress() )
        return;

    s.move->HostCancel();

    if( s.moveCommit )
        s.moveCommit->Revert();

    s.moveCommit.reset();
    s.moveEdit.reset();
}


json SYM_TOOL::moveBegin( TOOLS& s, const json& in, const std::function<bool( SCH_COMMIT& )>& aAdd )
{
    cancelMove( s );
    drawEndPoints( s );
    s.pending.reset();
    s.PointAt( in.value( "x", 0.0 ), in.value( "y", 0.0 ) );
    s.controls->ForceCursorPosition( false ); // (a drawing tool may have left the cursor held where it ended)

    if( in.contains( "choice" ) )
        s.choice = SCH_TOOL_CHOICE{ in.value( "choice", "" ), in.value( "more", false ) };

    LIB_SYMBOL* symbol = s.State().m_symbol;

    if( symbol )
    {
        s.moveEdit = std::make_unique<SYM_LIB_EDIT>( s.lib, symbol->m_Uuid );
        s.moveCommit = std::make_unique<SCH_COMMIT>( s.tools.get() );
    }

    if( !symbol || ( aAdd && !aAdd( *s.moveCommit ) ) || !s.move->HostBegin( s.moveCommit.get() ) )
    {
        // (What was added goes again)
        if( aAdd && s.moveCommit )
            s.moveCommit->Revert();

        s.moveCommit.reset();
        s.moveEdit.reset();
        return fail( s, "nothing to move" );
    }

    return s.Reply();
}


namespace
{

json moveEnd( TOOLS& s, const json& in )
{
    if( !s.move->HostInProgress() || !s.moveCommit )
        return fail( s, "no move in progress" );

    s.question.clear();
    s.anyway = in.value( "anyway", false );
    const bool done = s.move->HostEnd();
    s.anyway = false;

    if( !done )
    {
        json j = fail( s, "" );
        j["question"] = s.question;
        return j;
    }

    s.moveCommit->Push( wxS( "Move" ) );
    s.moveCommit.reset();

    if( s.sel->GetSelection().IsHover() )
        s.sel->ClearSelection( true );

    json ops = s.moveEdit->Finish();
    s.moveEdit.reset();

    json j = s.Reply();
    j["ops"] = ops;
    return j;
}


// ---- A new pin on the pointer

json pinJson( const SCH_PIN& aPin )
{
    json alternates = json::array();

    for( const auto& [name, alt] : aPin.GetAlternates() )
    {
        alternates.push_back( { { "name", utf8( alt.m_Name ) },
                                { "type", (int) alt.m_Type },
                                { "shape", (int) alt.m_Shape } } );
    }

    return { { "kiid", kiidStr( aPin.m_Uuid ) },
             { "name", utf8( aPin.GetName() ) },
             { "number", utf8( aPin.GetNumber() ) },
             { "nameSize", (double) aPin.GetNameTextSize() * 100 },
             { "numberSize", (double) aPin.GetNumberTextSize() * 100 },
             { "x", (double) aPin.GetPosition().x * 100 },
             { "y", (double) aPin.GetPosition().y * 100 },
             { "length", (double) aPin.GetLength() * 100 },
             { "orientation", PinOrientationIndex( aPin.GetOrientation() ) },
             { "type", (int) aPin.GetType() },
             { "shape", (int) aPin.GetShape() },
             { "allUnits", aPin.GetUnit() == ALL_UNITS },
             { "allBodyStyles", aPin.GetBodyStyle() == ALL_BODY_STYLES },
             { "visible", aPin.IsVisible() },
             { "alternates", alternates } };
}


json pinReply( TOOLS& s, const SCH_PIN& aPin )
{
    const SYMBOL_EDIT_STATE editor = s.State();

    auto labels = []( const wxArrayString& aNames )
    {
        json out = json::array();

        // (The last is a schematic pin's "as in the library")
        for( size_t i = 0; i + 1 < aNames.size(); ++i )
            out.push_back( utf8( aNames[i] ) );

        return out;
    };

    return { { "ok", true },
             { "pin", pinJson( aPin ) },
             { "choices",
               { { "orientations", labels( PinOrientationNames() ) },
                 { "types", labels( PinTypeNames() ) },
                 { "shapes", labels( PinShapeNames() ) } } },
             { "units", editor.m_symbol->GetUnitCount() },
             { "bodyStyles", editor.m_symbol->GetBodyStyleCount() },
             { "synchronized", editor.m_synchronizePins } };
}


/// DIALOG_PIN_PROPERTIES::TransferDataFromWindow(), for the values given. What's wrong with them, or "".
std::string setPin( SCH_PIN& aPin, const json& v, const SYMBOL_EDIT_STATE& aEditor )
{
    auto iu = [&]( const char* aKey )
    {
        return KiROUND( v[aKey].get<double>() / 100.0 );
    };

    auto flag = [&]( const char* aKey )
    {
        return v.contains( aKey ) && v[aKey].is_boolean();
    };

    for( const char* key : { "nameSize", "numberSize", "x", "y", "length", "orientation", "type", "shape" } )
    {
        if( v.contains( key ) && !v[key].is_number() )
            return std::string( key ) + " is a number";
    }

    auto among = [&]( const char* aKey, const json& aOf, const wxArrayString& aNames )
    {
        return !aOf.contains( aKey ) || ( aOf[aKey].is_number_integer() && aOf[aKey].get<int>() >= 0
                                          && aOf[aKey].get<int>() < (int) aNames.size() );
    };

    if( !among( "orientation", v, PinOrientationNames() ) || !among( "type", v, PinTypeNames() )
        || !among( "shape", v, PinShapeNames() ) )
    {
        return "no such orientation, type, or style";
    }

    if( v.contains( "length" ) && v["length"].get<double>() < 0 )
        return "a pin's length can't be negative";

    std::map<wxString, SCH_PIN::ALT> alternates;

    for( const json& a : v.value( "alternates", json::array() ) )
    {
        SCH_PIN::ALT alt;
        alt.m_Name = wxString::FromUTF8( a.value( "name", "" ) );

        if( alt.m_Name.IsEmpty() )
            return "Alternate pin definitions must have a name.";

        if( !among( "type", a, PinTypeNames() ) || !among( "shape", a, PinShapeNames() ) )
            return "no such type or style";

        alt.m_Type = (ELECTRICAL_PINTYPE) a.value( "type", 0 );
        alt.m_Shape = (GRAPHIC_PINSHAPE) a.value( "shape", 0 );
        alternates[alt.m_Name] = alt;
    }

    if( v.contains( "name" ) )
        aPin.SetName( wxString::FromUTF8( v.value( "name", "" ) ) );

    if( v.contains( "number" ) )
        aPin.SetNumber( wxString::FromUTF8( v.value( "number", "" ) ) );

    if( v.contains( "nameSize" ) )
        aPin.SetNameTextSize( iu( "nameSize" ) );

    if( v.contains( "numberSize" ) )
        aPin.SetNumberTextSize( iu( "numberSize" ) );

    if( v.contains( "orientation" ) )
        aPin.SetOrientation( PinOrientationCode( v["orientation"].get<int>() ) );

    if( v.contains( "x" ) || v.contains( "y" ) )
    {
        aPin.SetPosition( VECTOR2I( v.contains( "x" ) ? iu( "x" ) : aPin.GetPosition().x,
                                    v.contains( "y" ) ? iu( "y" ) : aPin.GetPosition().y ) );
    }

    if( v.contains( "length" ) )
        aPin.ChangeLength( iu( "length" ) );

    if( v.contains( "type" ) )
        aPin.SetType( (ELECTRICAL_PINTYPE) v["type"].get<int>() );

    if( v.contains( "shape" ) )
        aPin.SetShape( (GRAPHIC_PINSHAPE) v["shape"].get<int>() );

    if( flag( "allBodyStyles" ) )
        aPin.SetBodyStyle( v["allBodyStyles"].get<bool>() ? ALL_BODY_STYLES : aEditor.m_bodyStyle );

    if( flag( "allUnits" ) )
        aPin.SetUnit( v["allUnits"].get<bool>() ? ALL_UNITS : aEditor.m_unit );

    if( flag( "visible" ) )
        aPin.SetVisible( v["visible"].get<bool>() );

    // Body styles are a superclass of alternate pin functions: a symbol has one or the other
    if( v.contains( "alternates" ) && !aEditor.m_symbol->IsMultiBodyStyle() )
        aPin.GetAlternates() = alternates;

    return "";
}


void showPlacing( TOOLS& s )
{
    if( !s.view )
        return;

    s.view->ClearPreview();

    if( s.placing )
        s.view->AddToPreview( s.placing.get(), false );

    SymViewerRefresh( s.lib );
}


} // namespace


void SYM_TOOL::cancelPlacing( TOOLS& s )
{
    if( s.placing )
    {
        s.view->ClearPreview();
        s.placing.reset();
        SymViewerRefresh( s.lib );
    }
}


namespace
{

void placeTo( TOOLS& s, const json& in )
{
    if( !s.placing )
        return;

    s.PointAt( in.value( "x", 0.0 ), in.value( "y", 0.0 ) );

    EE_GRID_HELPER grid( s.tools.get() );
    grid.SetSnap( in.value( "snap", true ) );
    grid.SetUseGrid( s.view->GetGAL()->GetGridSnapping() );
    s.placing->SetPosition( grid.Align( toIU( in.value( "x", 0.0 ), in.value( "y", 0.0 ) ),
                                        grid.GetItemGrid( s.placing.get() ) ) );
    showPlacing( s );
}


json placeBegin( TOOLS& s, const json& in )
{
    const SYMBOL_EDIT_STATE editor = s.State();

    if( !editor.m_symbol || editor.m_isAlias )
        return fail( s, "pins can't be added here" );

    std::unique_ptr<SCH_PIN> pin( s.pins->NewPin( { 0, 0 }, editor.m_symbol ) );

    if( std::string error = setPin( *pin, in.value( "values", json::object() ), editor ); !error.empty() )
        return fail( s, error );

    // The next new pin will be like it
    s.pins->AfterPinEdit( pin.get(), SCH_PIN( *pin ) );
    return placeItem( s, in, std::move( pin ) );
}


/// The new text goes where it is.
json placeEndText( TOOLS& s, LIB_SYMBOL* aSymbol )
{
    SCH_ITEM* text = s.placing.release();
    s.view->ClearPreview();

    SYM_LIB_EDIT edit( s.lib, aSymbol->m_Uuid );
    SCH_COMMIT   commit( s.tools.get() );
    commit.Modify( aSymbol );
    text->ClearEditFlags();
    text->SetParent( aSymbol );
    aSymbol->AddDrawItem( text );
    commit.Push( wxS( "Draw Text" ) );

    const std::string kiid = kiidStr( text->m_Uuid );
    json              ops = edit.Finish();
    json              j = s.Reply();
    j["ops"] = ops;
    j["kiid"] = kiid;
    return j;
}


json placeEnd( TOOLS& s, const json& in )
{
    const SYMBOL_EDIT_STATE editor = s.State();

    if( !s.placing || !editor.m_symbol )
        return fail( s, "nothing on the pointer" );

    if( s.placing->Type() != SCH_PIN_T )
        return placeEndText( s, editor.m_symbol );

    // PlacePin() deletes a new pin that the user would rather not leave there, and ours stays on the pointer
    SCH_PIN* pin = new SCH_PIN( static_cast<SCH_PIN&>( *s.placing ) );
    pin->SetParent( editor.m_symbol );
    s.view->ClearPreview();

    SYM_LIB_EDIT edit( s.lib, editor.m_symbol->m_Uuid );
    SCH_COMMIT   commit( s.tools.get() );
    commit.Modify( editor.m_symbol );

    s.question.clear();
    s.anyway = in.value( "anyway", false );
    const bool placed = s.pins->PlacePin( &commit, pin );
    s.anyway = false;

    if( !placed )
    {
        showPlacing( s );
        json j = fail( s, "" );
        j["question"] = s.question;
        return j;
    }

    pin->ClearEditFlags();
    commit.Push( wxS( "Place Pin" ) );
    s.lastPin = pin->m_Uuid;
    s.placing.reset();

    json ops = edit.Finish();
    json j = s.Reply();
    j["ops"] = ops;
    j["kiid"] = kiidStr( s.lastPin );
    return j;
}


} // namespace


json SYM_TOOL::placeItem( TOOLS& s, const json& in, std::unique_ptr<SCH_ITEM> aItem )
{
    cancelMove( s );
    cancelPlacing( s );
    drawEndPoints( s );
    s.sel->ClearSelection( true );

    aItem->SetFlags( IS_NEW | IS_MOVING );
    s.placing = std::move( aItem );
    placeTo( s, in );
    return s.Reply();
}


// ---- Edits

json SYM_TOOL::runEdit( TOOLS& s, const json& in, const std::function<void()>& aRun )
{
    if( in.contains( "x" ) )
        s.PointAt( in.value( "x", 0.0 ), in.value( "y", 0.0 ) );

    if( in.contains( "choice" ) )
        s.choice = SCH_TOOL_CHOICE{ in.value( "choice", "" ), in.value( "more", false ) };

    LIB_SYMBOL* symbol = s.State().m_symbol;

    if( !symbol )
        return fail( s, "no symbol" );

    drawEndPoints( s );
    SYM_LIB_EDIT edit( s.lib, symbol->m_Uuid );
    s.edit->HostTakeMessage();
    aRun();
    const wxString message = s.edit->HostTakeMessage();

    // A hover selection (the item under the pointer, as nothing was selected) is dropped after, as the tools do
    if( s.sel->GetSelection().IsHover() )
        s.sel->ClearSelection( true );

    json ops = edit.Finish();
    json j = s.Reply();
    j["ops"] = ops;

    if( !message.IsEmpty() )
        j["message"] = utf8( message );

    return j;
}


namespace
{

/// R / Shift+R / X / Y while items move or a new item is on the pointer: they turn, and go on from there.
json turnMoving( TOOLS& s, const json& in, bool aRotate )
{
    if( s.placing )
    {
        SCH_ITEM& item = *s.placing;

        if( aRotate )
            item.Rotate( item.GetPosition(), !in.value( "clockwise", false ) );
        else if( in.value( "vertical", false ) )
            item.MirrorVertically( item.GetPosition().y );
        else
            item.MirrorHorizontally( item.GetPosition().x );

        showPlacing( s );
    }
    else
    {
        const TOOL_ACTION& action = aRotate ? ( in.value( "clockwise", false ) ? SCH_ACTIONS::rotateCW : SCH_ACTIONS::rotateCCW )
                                            : ( in.value( "vertical", false ) ? SCH_ACTIONS::mirrorV : SCH_ACTIONS::mirrorH );
        TOOL_EVENT evt = action.MakeEvent();
        evt.SetCommit( s.moveCommit.get() );

        if( aRotate )
            s.edit->Rotate( evt );
        else
            s.edit->Mirror( evt );

        s.move->HostAfterEdit();
        SymViewerRefresh( s.lib );
    }

    json j = s.Reply();
    j["moving"] = true;
    j["ops"] = json::array();
    return j;
}


json repeatPin( TOOLS& s, const json& in )
{
    LIB_SYMBOL* symbol = s.State().m_symbol;
    SCH_PIN*    source = itemPin( symbol, kiidStr( s.lastPin ) );

    if( !source )
        return fail( s, "Place a pin first: Repeat adds another one like it." );

    s.question.clear();
    s.anyway = in.value( "anyway", false );

    KIID made = niluuid;
    json j = runEdit( s, {},
                      [&]()
                      {
                          s.sel->ClearSelection( true );

                          if( SCH_PIN* pin = s.pins->RepeatPin( source ) )
                          {
                              pin->ClearEditFlags();
                              made = pin->m_Uuid;
                          }
                      } );
    s.anyway = false;

    if( made == niluuid )
    {
        j["ok"] = false;
        j["question"] = s.question;
        return j;
    }

    s.lastPin = made;
    s.sel->ClearSelection( true );
    selectAgain( s, { made } );
    json r = s.Reply();
    r["ops"] = j["ops"];
    r["kiid"] = kiidStr( made );
    return r;
}


/// An edit of one item's values: @a aSet changes it, and says what's wrong, or "".
json setValues( TOOLS& s, const json& in, const std::function<std::string( SCH_ITEM* )>& aSet )
{
    const std::string kiid = in.value( "kiid", "" );
    LIB_SYMBOL*       symbol = s.State().m_symbol;
    SCH_ITEM*         item = itemOf( symbol, kiid );

    if( !item )
        return fail( s, "no such item (deleted?)" );

    if( s.State().m_isAlias && item->Type() != SCH_FIELD_T )
        return fail( s, "a derived symbol's pins and graphics are its parent's" );

    std::string error;
    json        j = runEdit( s, {},
                             [&]()
                             {
                                 SCH_COMMIT commit( s.tools.get() );
                                 commit.Modify( symbol );

                                 SCH_PIN*                 pin = dynamic_cast<SCH_PIN*>( item );
                                 std::unique_ptr<SCH_PIN> before = pin ? std::make_unique<SCH_PIN>( *pin ) : nullptr;

                                 error = aSet( item );

                                 if( !error.empty() )
                                 {
                                     commit.Revert();
                                     return;
                                 }

                                 // The other units' pins follow in Synchronized Pins Mode, and may turn out redundant
                                 if( pin && s.pins->AfterPinEdit( pin, *before ) > 0 )
                                 {
                                     const std::vector<KIID> kept = s.kiids;
                                     s.host.RebuildView();
                                     selectAgain( s, kept );
                                 }

                                 commit.Push( wxS( "Edit Properties" ) );
                             } );

    if( !error.empty() )
    {
        j["ok"] = false;
        j["error"] = error;
    }

    return j;
}


/// A double click asks for the properties of what it's on (a symbol has no sheets or groups to enter).
json doubleClick( TOOLS& s, const VECTOR2I& aPos )
{
    s.sel->DoubleClickAt( aPos );
    json j = s.Reply();

    if( !j["selection"].empty() )
        j["action"] = "properties";

    return j;
}


json simpleEdit( TOOLS& s, const json& in, const TOOL_ACTION& aAction,
                 const std::function<int( const TOOL_EVENT& )>& aRun )
{
    return runEdit( s, in, [&]() { aRun( aAction.MakeEvent() ); } );
}


const HANDLERS& handlers()
{
    static const HANDLERS all = {
        { "configure",
          []( TOOLS& s, const json& in )
          {
              s.dragAction = dragActionFrom( in.value( "dragAction", "" ), s.dragAction );
              s.syncPins = in.value( "syncPins", s.syncPins );
              s.editable = in.value( "editable", s.editable );

              if( in.contains( "grid" ) && in["grid"].is_number() && in["grid"].get<double>() > 0 )
              {
                  const double size = in["grid"].get<double>() / 100.0;
                  s.view->GetGAL()->SetGridSize( VECTOR2D( size, size ) );
                  SymViewerRefresh( s.lib );
              }

              if( in.contains( "filter" ) && in["filter"].is_object() )
                  filterFrom( s.sel->GetFilter(), in["filter"] );

              json j = s.Reply();
              j["dragAction"] = dragActionName( s.dragAction );
              j["filter"] = filterJson( s.sel->GetFilter() );
              j["syncPins"] = s.syncPins;
              j["grid"] = s.view->GetGAL()->GetGridSize().x * 100;
              j["synchronized"] = s.State().m_synchronizePins;
              j["syncable"] = s.Syncable( s.State().m_symbol );
              return j;
          } },
        { "click",
          []( TOOLS& s, const json& in )
          {
              s.sel->ClickAt( s.StartEvent( x( in ), y( in ), mods( in ) ) );
              return s.Reply();
          } },
        { "disambiguate",
          []( TOOLS& s, const json& in )
          {
              s.sel->DisambiguateAt( s.StartEvent( x( in ), y( in ), mods( in ) ) );
              return s.Reply();
          } },
        { "double",
          []( TOOLS& s, const json& in )
          {
              return doubleClick( s, s.StartEvent( x( in ), y( in ), mods( in ) ) );
          } },
        { "choose",
          []( TOOLS& s, const json& in )
          {
              const std::string kind = in.value( "kind", "click" );
              const VECTOR2I    pos = s.StartEvent( x( in ), y( in ), mods( in ) );
              s.choice = SCH_TOOL_CHOICE{ in.value( "choice", "" ), in.value( "more", false ) };

              if( kind == "double" )
                  return doubleClick( s, pos );

              if( kind == "disambiguate" )
                  s.sel->DisambiguateAt( pos );
              else
                  s.sel->ClickAt( pos );

              return s.Reply();
          } },
        { "dragStart", []( TOOLS& s, const json& in ) { return s.DragStart( x( in ), y( in ), mods( in ) ); } },
        { "areaMove", []( TOOLS& s, const json& in ) { return s.AreaMove( x( in ), y( in ) ); } },
        { "areaEnd", []( TOOLS& s, const json& in ) { return s.AreaEnd( x( in ), y( in ) ); } },
        { "cancel", []( TOOLS& s, const json& in ) { return s.Cancel(); } },
        { "get", []( TOOLS& s, const json& in ) { return s.Reply(); } },
        { "set",
          []( TOOLS& s, const json& in )
          {
              std::vector<KIID> kiids;

              for( const json& id : in.value( "kiids", json::array() ) )
              {
                  if( id.is_string() )
                      kiids.push_back( KIID( wxString::FromUTF8( id.get<std::string>() ) ) );
              }

              s.sel->ClearSelection( true );
              selectAgain( s, kiids );
              return s.Reply();
          } },

        { "moveBegin", []( TOOLS& s, const json& in ) { return moveBegin( s, in ); } },
        { "moveTo",
          []( TOOLS& s, const json& in )
          {
              if( s.move->HostInProgress() )
              {
                  s.PointAt( x( in ), y( in ) );
                  s.move->HostMove( toIU( x( in ), y( in ) ), in.value( "snap", true ) );
                  SymViewerRefresh( s.lib );
              }

              return json{ { "ok", true } };
          } },
        { "moveEnd", moveEnd },
        { "moveCancel",
          []( TOOLS& s, const json& in )
          {
              cancelMove( s );
              return s.Reply();
          } },

        { "rotate",
          []( TOOLS& s, const json& in )
          {
              if( s.placing || s.move->HostInProgress() )
                  return turnMoving( s, in, true );

              return simpleEdit( s, in, in.value( "clockwise", false ) ? SCH_ACTIONS::rotateCW : SCH_ACTIONS::rotateCCW,
                                 [&]( const TOOL_EVENT& e ) { return s.edit->Rotate( e ); } );
          } },
        { "mirror",
          []( TOOLS& s, const json& in )
          {
              if( s.placing || s.move->HostInProgress() )
                  return turnMoving( s, in, false );

              return simpleEdit( s, in, in.value( "vertical", false ) ? SCH_ACTIONS::mirrorV : SCH_ACTIONS::mirrorH,
                                 [&]( const TOOL_EVENT& e ) { return s.edit->Mirror( e ); } );
          } },
        { "swap",
          []( TOOLS& s, const json& in )
          {
              return simpleEdit( s, in, SCH_ACTIONS::swap, [&]( const TOOL_EVENT& e ) { return s.edit->Swap( e ); } );
          } },
        { "deletable",
          []( TOOLS& s, const json& in )
          {
              json j = s.Deletable( in, [&]( const KIID& aId ) -> EDA_ITEM*
                                    { return itemOf( s.State().m_symbol, kiidStr( aId ) ); }, true );
              SymViewerRefresh( s.lib );
              return j;
          } },
        { "delete",
          []( TOOLS& s, const json& in )
          {
              return simpleEdit( s, in, ACTIONS::doDelete, [&]( const TOOL_EVENT& e ) { return s.edit->DoDelete( e ); } );
          } },
        { "align",
          []( TOOLS& s, const json& in )
          {
              return simpleEdit( s, in, SCH_ACTIONS::alignToGrid,
                                 [&]( const TOOL_EVENT& e ) { return s.move->AlignElements( e ); } );
          } },
        { "stack",
          []( TOOLS& s, const json& in )
          {
              return simpleEdit( s, in, SCH_ACTIONS::convertStackedPins,
                                 [&]( const TOOL_EVENT& e ) { return s.edit->ConvertStackedPins( e ); } );
          } },
        { "unstack",
          []( TOOLS& s, const json& in )
          {
              return simpleEdit( s, in, SCH_ACTIONS::explodeStackedPin,
                                 [&]( const TOOL_EVENT& e ) { return s.edit->ExplodeStackedPin( e ); } );
          } },
        { "push",
          []( TOOLS& s, const json& in )
          {
              const std::string what = in.value( "what", "" );
              const std::vector<KIID> kept = s.kiids;

              if( what != "length" && what != "nameSize" && what != "numberSize" )
                  return fail( s, "push: length, nameSize or numberSize" );

              return simpleEdit( s, in, what == "length"     ? SCH_ACTIONS::pushPinLength
                                        : what == "nameSize" ? SCH_ACTIONS::pushPinNameSize
                                                             : SCH_ACTIONS::pushPinNumSize,
                                 [&]( const TOOL_EVENT& e )
                                 {
                                     s.pins->PushPinProperties( e );
                                     selectAgain( s, kept );
                                     return 0;
                                 } );
          } },
        { "repeat", repeatPin },

        { "properties",
          []( TOOLS& s, const json& in )
          {
              SCH_ITEM* item = itemOf( s.State().m_symbol, in.value( "kiid", "" ) );

              if( !item )
                  return fail( s, "no such item (deleted?)" );

              json j = SchPropertiesOf( item, true );
              j["ok"] = true;
              j["kiid"] = kiidStr( item->m_Uuid );
              return j;
          } },
        { "setProperties",
          []( TOOLS& s, const json& in )
          {
              const json values = in.value( "values", json::object() );

              if( !values.is_object() )
                  return fail( s, "values are {\"<name>\": value}" );

              return setValues( s, in, [&]( SCH_ITEM* aItem ) { return SchSetProperties( aItem, values ); } );
          } },
        { "pin",
          []( TOOLS& s, const json& in )
          {
              SCH_PIN* pin = itemPin( s.State().m_symbol, in.value( "kiid", "" ) );
              return pin ? pinReply( s, *pin ) : fail( s, "no such pin (deleted?)" );
          } },
        { "setPin",
          []( TOOLS& s, const json& in )
          {
              const SYMBOL_EDIT_STATE editor = s.State();

              if( !itemPin( editor.m_symbol, in.value( "kiid", "" ) ) )
                  return fail( s, "no such pin (deleted?)" );

              return setValues( s, in,
                                [&]( SCH_ITEM* aItem )
                                {
                                    return setPin( *static_cast<SCH_PIN*>( aItem ), in.value( "values", json::object() ),
                                                   editor );
                                } );
          } },

        { "newPin",
          []( TOOLS& s, const json& in )
          {
              const SYMBOL_EDIT_STATE editor = s.State();

              if( !editor.m_symbol || editor.m_isAlias )
                  return fail( s, "pins can't be added here" );

              std::unique_ptr<SCH_PIN> pin( s.pins->NewPin( toIU( x( in ), y( in ) ), editor.m_symbol ) );
              return pinReply( s, *pin );
          } },
        { "placeBegin", placeBegin },
        { "placeTo",
          []( TOOLS& s, const json& in )
          {
              placeTo( s, in );
              return json{ { "ok", true } };
          } },
        { "placeEnd", placeEnd },
        { "placeCancel",
          []( TOOLS& s, const json& in )
          {
              cancelPlacing( s );
              return s.Reply();
          } },
    };

    return all;
}

} // namespace


std::string SHAREDCOPPER::SymTool( int aLib, const std::string& aJson )
{
    TOOLS* s = toolsOf( aLib );

    if( !s )
        return R"({"ok":false,"error":"the symbol editor's tools need its viewer","selection":[],"boxes":[]})";

    json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() )
        return fail( *s, "an event is a JSON object" ).dump();

    const std::string op = in.value( "op", "" );
    const HANDLERS&   of = drawHandlers().count( op ) ? drawHandlers() : handlers();
    auto              it = of.find( op );

    if( it == of.end() )
        return fail( *s, "no such event" ).dump();

    json reply = it->second( *s, in );

    // (Not what only follows the pointer: nothing waits for its reply)
    if( reply.contains( "selection" ) )
        drawSettle( *s, reply );

    return reply.dump();
}


void SHAREDCOPPER::SymToolsViewAttached( int aLib, KIGFX::VIEW* aView )
{
    auto s = std::make_unique<TOOLS>();
    TOOLS* raw = s.get();

    raw->lib = aLib;
    raw->view = aView;
    raw->controls = std::make_unique<WEB_VIEW_CONTROLS>( aView );
    raw->tools = std::make_unique<TOOL_MANAGER>();
    raw->tools->SetEnvironment( nullptr, aView, raw->controls.get(),
                                GetAppSettings<SYMBOL_EDITOR_SETTINGS>( "symbol_editor" ), nullptr );

    raw->host.State = [raw]() { return raw->State(); };
    raw->host.RebuildView = [raw]()
    {
        raw->rebuilt = true;
        raw->sel->ClearSelection( true );
        raw->kiids.clear();
        SymViewerRedraw( raw->lib );
        raw->sel->Reset( TOOL_BASE::MODEL_RELOAD );
    };
    raw->host.Confirm = [raw]( const wxString& aMessage )
    {
        raw->question = utf8( aMessage );
        return raw->anyway;
    };

    // eeschema's own tools, registered as SYMBOL_EDIT_FRAME::setupTools() does but without InitTools() (no menus, no
    // transitions: nothing may run in a coroutine here)
    raw->sel = new SCH_SELECTION_TOOL;
    raw->move = new SYMBOL_EDITOR_MOVE_TOOL;
    raw->edit = new SYMBOL_EDITOR_EDIT_TOOL;
    raw->pins = new SYMBOL_EDITOR_PIN_TOOL;
    raw->graphics = new EE_GRAPHIC_TOOL;
    raw->points = new SCH_POINT_EDITOR;
    raw->tools->RegisterTool( raw->sel );
    raw->tools->RegisterTool( raw->move );
    raw->tools->RegisterTool( raw->edit );
    raw->tools->RegisterTool( raw->pins );
    raw->tools->RegisterTool( raw->graphics );
    raw->tools->RegisterTool( raw->points );

    raw->sel->SetSymbolHost( &raw->host );
    raw->sel->GetFilter() = SCH_SELECTION_FILTER_OPTIONS();
    raw->AttachHandlers();
    raw->sel->Reset( TOOL_BASE::MODEL_RELOAD );
    raw->move->HostAttach();
    raw->edit->HostAttach();
    raw->pins->HostAttach();
    raw->graphics->HostAttach();
    raw->points->HostAttach();

    g_tools[aLib] = std::move( s );
}


void SHAREDCOPPER::SymToolsViewDetached( int aLib )
{
    TOOLS* s = toolsOf( aLib );

    if( !s )
        return;

    SymToolsLeave( aLib );
    s->view->Remove( &s->sel->GetSelection() );
    g_tools.erase( aLib );
}


void SHAREDCOPPER::SymToolsLeave( int aLib )
{
    if( TOOLS* s = toolsOf( aLib ) )
    {
        cancelMove( *s );
        cancelPlacing( *s );
        drawLeave( *s );
        s->AreaCancel();
        s->sel->ClearSelection( true );
        s->kiids.clear();
    }
}


void SHAREDCOPPER::SymToolsRedrawn( int aLib )
{
    if( TOOLS* s = toolsOf( aLib ) )
    {
        // (which unit and body style a click may take are the selection tool's own)
        const std::vector<KIID> kept = s->kiids;
        const bool              moving = s->move->HostInProgress();

        s->sel->Reset( moving ? TOOL_BASE::REDRAW : TOOL_BASE::MODEL_RELOAD );

        if( !moving )
            selectAgain( *s, kept );

        if( s->placing )
            s->view->AddToPreview( s->placing.get(), false );

        drawRedrawn( *s );
    }
}


void SHAREDCOPPER::SymToolsSuspend( int aLib )
{
    if( TOOLS* s = toolsOf( aLib ) )
    {
        cancelMove( *s );
        drawSuspend( *s );
        s->AreaCancel();
        s->SyncKiids();
        s->kept = s->kiids;
        s->sel->ClearSelection( true );
        s->kiids.clear();
    }
}


void SHAREDCOPPER::SymToolsResume( int aLib )
{
    if( TOOLS* s = toolsOf( aLib ) )
    {
        LIB_SYMBOL* symbol = SymViewerState( aLib ).symbol;

        if( s->placing && symbol )
            s->placing->SetParent( symbol );
        else
            cancelPlacing( *s );

        selectAgain( *s, s->kept );
        s->kept.clear();
        s->SyncKiids();
        drawResume( *s );
    }
}
