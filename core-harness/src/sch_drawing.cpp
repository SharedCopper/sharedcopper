/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb schematic drawing tools (see sch_drawing.h): eeschema's SCH_LINE_WIRE_BUS_TOOL and
 * SCH_DRAWING_TOOLS one UI event per call, their edits on a capturing commit (sch_collab.h). What
 * the label dialog does with what it is given (escaping, the shape, the net class field) is
 * DIALOG_LABEL_PROPERTIES::TransferDataFromWindow()'s. Derived from KiCad sources (Copyright The
 * KiCad Developers, GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_drawing.h"
#include "sch_collab.h"
#include "sch_selection.h"
#include "sch_symbols.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <eeschema_settings.h>
#include <pgm_base.h>
#include <sch_commit.h>
#include <lib_symbol.h>
#include <sch_label.h>
#include <sch_line.h>
#include <sch_symbol.h>
#include <sch_screen.h>
#include <sch_sheet_path.h>
#include <sch_text.h>
#include <schematic.h>
#include <settings/settings_manager.h>
#include <string_utils.h>
#include <tool/tool_manager.h>
#include <tools/sch_actions.h>
#include <tools/sch_drawing_tools.h>
#include <tools/sch_edit_tool.h>
#include <tools/sch_line_wire_bus_tool.h>
#include <tools/sch_selection_tool.h>
#include <view/view_controls.h>

#include <nlohmann/json.hpp>

#include <map>
#include <memory>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


VECTOR2I toIU( double aX, double aY )
{
    return VECTOR2I( KiROUND( aX / 100.0 ), KiROUND( aY / 100.0 ) );
}


enum class TOOL
{
    NONE,
    WIRE,
    BUS,
    LINES,
    NO_CONNECT,
    JUNCTION,
    BUS_ENTRY,
    LABEL,
    GLOBAL_LABEL,
    HIER_LABEL,
    CLASS_LABEL,
    TEXT,
    SYMBOL,
    POWER
};


const std::map<std::string, TOOL>& toolNames()
{
    static const std::map<std::string, TOOL> names = {
        { "", TOOL::NONE },
        { "wire", TOOL::WIRE },
        { "bus", TOOL::BUS },
        { "lines", TOOL::LINES },
        { "noConnect", TOOL::NO_CONNECT },
        { "junction", TOOL::JUNCTION },
        { "busEntry", TOOL::BUS_ENTRY },
        { "label", TOOL::LABEL },
        { "globalLabel", TOOL::GLOBAL_LABEL },
        { "hierLabel", TOOL::HIER_LABEL },
        { "classLabel", TOOL::CLASS_LABEL },
        { "text", TOOL::TEXT },
        { "symbol", TOOL::SYMBOL },
        { "power", TOOL::POWER },
    };
    return names;
}


std::string nameOf( TOOL aTool )
{
    for( const auto& [name, t] : toolNames() )
    {
        if( t == aTool )
            return name;
    }

    return "";
}


bool isLines( TOOL t )
{
    return t == TOOL::WIRE || t == TOOL::BUS || t == TOOL::LINES;
}


bool isSingle( TOOL t )
{
    return t == TOOL::NO_CONNECT || t == TOOL::JUNCTION || t == TOOL::BUS_ENTRY;
}


bool isSymbol( TOOL t )
{
    return t == TOOL::SYMBOL || t == TOOL::POWER;
}


bool isTwoClick( TOOL t )
{
    return t == TOOL::LABEL || t == TOOL::GLOBAL_LABEL || t == TOOL::HIER_LABEL || t == TOOL::CLASS_LABEL
           || t == TOOL::TEXT;
}


int layerOf( TOOL t )
{
    switch( t )
    {
    case TOOL::WIRE: return LAYER_WIRE;
    case TOOL::BUS: return LAYER_BUS;
    case TOOL::LINES: return LAYER_NOTES;
    case TOOL::LABEL: return LAYER_LOCLABEL;
    case TOOL::GLOBAL_LABEL: return LAYER_GLOBLABEL;
    case TOOL::HIER_LABEL: return LAYER_HIERLABEL;
    case TOOL::CLASS_LABEL: return LAYER_NETCLASS_REFS;
    case TOOL::TEXT: return LAYER_NOTES;
    default: return LAYER_WIRE;
    }
}


KICAD_T singleType( TOOL t )
{
    switch( t )
    {
    case TOOL::NO_CONNECT: return SCH_NO_CONNECT_T;
    case TOOL::JUNCTION: return SCH_JUNCTION_T;
    default: return SCH_BUS_WIRE_ENTRY_T;
    }
}


const std::map<std::string, LABEL_FLAG_SHAPE>& shapeNames()
{
    static const std::map<std::string, LABEL_FLAG_SHAPE> names = {
        { "input", LABEL_FLAG_SHAPE::L_INPUT },      { "output", LABEL_FLAG_SHAPE::L_OUTPUT },
        { "bidirectional", LABEL_FLAG_SHAPE::L_BIDI }, { "tristate", LABEL_FLAG_SHAPE::L_TRISTATE },
        { "passive", LABEL_FLAG_SHAPE::L_UNSPECIFIED }, { "dot", LABEL_FLAG_SHAPE::F_DOT },
        { "round", LABEL_FLAG_SHAPE::F_ROUND },      { "diamond", LABEL_FLAG_SHAPE::F_DIAMOND },
        { "rectangle", LABEL_FLAG_SHAPE::F_RECTANGLE },
    };
    return names;
}


std::string shapeName( LABEL_FLAG_SHAPE aShape )
{
    for( const auto& [name, s] : shapeNames() )
    {
        if( s == aShape )
            return name;
    }

    return "";
}


const char* lineModeName( int aMode )
{
    switch( aMode )
    {
    case LINE_MODE::LINE_MODE_FREE: return "free";
    case LINE_MODE::LINE_MODE_45: return "45";
    default: return "90";
    }
}


EESCHEMA_SETTINGS* settings()
{
    return GetAppSettings<EESCHEMA_SETTINGS>( "eeschema" );
}


struct STATE
{
    TOOL                        tool = TOOL::NONE;
    std::unique_ptr<SCH_COMMIT> lineCommit;     ///< the line chain in progress
    bool                        placing = false;
};

std::map<int, STATE> g_states;


json stateJson( int aSch )
{
    STATE&                 st = g_states[aSch];
    KICADWEB::SCH_TOOL_SET t = KICADWEB::SchTools( aSch );
    EESCHEMA_SETTINGS*     cfg = settings();

    json j;
    j["ok"] = t.wire != nullptr;
    j["tool"] = nameOf( st.tool );
    j["drawing"] = t.wire && t.wire->HostDrawing();
    j["placing"] = t.draw && ( t.draw->HostTwoClickItem() != nullptr || t.draw->HostSymbol() != nullptr );

    if( t.draw && t.draw->HostSymbol() )
    {
        SCH_SYMBOL* s = t.draw->HostSymbol();
        j["symbol"] = { { "libId", std::string( s->GetLibId().Format().c_str() ) },
                        { "reference", utf8( s->GetRef( &s->Schematic()->CurrentSheet() ) ) },
                        { "unit", s->GetUnit() } };
    }
    j["lineMode"] = lineModeName( cfg ? cfg->m_Drawing.line_mode : LINE_MODE::LINE_MODE_90 );

    if( !t.wire )
        j["error"] = "the schematic's tools need its viewer";

    return j;
}


std::string noViewer()
{
    return R"({"ok":false,"error":"the schematic's tools need its viewer","ops":[]})";
}


/// Push the line chain's commit (the lines are finished): the ops.
json pushLines( int aSch, STATE& st, const wxString& aMessage )
{
    std::unique_ptr<SCH_COMMIT> commit = std::move( st.lineCommit );

    if( !commit || commit->Empty() )
        return json::array();

    return KICADWEB::SchPushCaptured( aSch, *commit, aMessage );
}


/// The label or text dialog's defaults for a new item (what the app's dialog starts from).
json defaultsOf( SCH_ITEM* aItem )
{
    json d;
    d["class"] = utf8( aItem->GetClass() );

    if( SCH_LABEL_BASE* label = dynamic_cast<SCH_LABEL_BASE*>( aItem ) )
    {
        d["text"] = utf8( UnescapeString( label->GetText() ) );

        if( label->Type() != SCH_LABEL_T )
            d["shape"] = shapeName( label->GetShape() );

        if( label->Type() == SCH_DIRECTIVE_LABEL_T )
        {
            for( SCH_FIELD& field : label->GetFields() )
            {
                if( field.GetUntranslatedName() == wxT( "Netclass" ) )
                    d["netclass"] = utf8( field.GetText() );
            }
        }
    }
    else if( SCH_TEXT* text = dynamic_cast<SCH_TEXT*>( aItem ) )
    {
        d["text"] = utf8( text->GetText() );
    }

    return d;
}


/// What DIALOG_LABEL_PROPERTIES / DIALOG_TEXT_PROPERTIES store for the values entered.
bool applyProps( SCH_ITEM* aItem, const json& aProps, json& aDefaults )
{
    aDefaults = defaultsOf( aItem );

    if( !aProps.is_object() )
        return false;

    wxString text = wxString::FromUTF8( aProps.value( "text", "" ) );

    if( SCH_LABEL_BASE* label = dynamic_cast<SCH_LABEL_BASE*>( aItem ) )
    {
        // labels need escaping
        text = EscapeString( text, CTX_NETNAME );

        if( SCHEMATIC* sch = label->Schematic() )
            text = sch->ConvertRefsToKIIDs( text );

        wxString visibleText = text;
        visibleText.Trim( false ).Trim( true );

        // "Label can not be empty." (directive labels have none)
        if( visibleText.IsEmpty() && label->Type() != SCH_DIRECTIVE_LABEL_T )
            return false;

        if( label->Type() != SCH_DIRECTIVE_LABEL_T )
            label->SetText( text );

        std::string shape = aProps.value( "shape", "" );

        if( !shape.empty() && label->Type() != SCH_LABEL_T && shapeNames().count( shape ) )
        {
            LABEL_FLAG_SHAPE s = shapeNames().at( shape );
            bool             flag = s >= LABEL_FLAG_SHAPE::F_FIRST;

            // Directive labels take the flag shapes, global and hierarchical labels the others
            if( flag == ( label->Type() == SCH_DIRECTIVE_LABEL_T ) )
                label->SetShape( s );
        }

        if( label->Type() == SCH_DIRECTIVE_LABEL_T && aProps.contains( "netclass" ) )
        {
            for( SCH_FIELD& field : label->GetFields() )
            {
                if( field.GetUntranslatedName() == wxT( "Netclass" ) )
                {
                    field.SetText( wxString::FromUTF8( aProps.value( "netclass", "" ) ) );
                    field.SetLayer( LAYER_NETCLASS_REFS );
                }
            }
        }

        return true;
    }

    if( SCH_TEXT* textItem = dynamic_cast<SCH_TEXT*>( aItem ) )
    {
        if( SCHEMATIC* sch = textItem->Schematic() )
            text = sch->ConvertRefsToKIIDs( text );

        wxString visibleText = text;
        visibleText.Trim( false ).Trim( true );

        if( visibleText.IsEmpty() )
            return false;

        textItem->SetText( text );
        return true;
    }

    return false;
}


/// Drop whatever the active tool has in progress (Esc, another tool, another sheet).
bool dropInProgress( int aSch, STATE& st, const KICADWEB::SCH_TOOL_SET& t )
{
    bool dropped = false;

    if( t.wire && t.wire->HostDrawing() )
    {
        t.wire->HostDrawCancel();
        dropped = true;
    }

    if( st.lineCommit )
    {
        st.lineCommit->Revert();
        st.lineCommit.reset();
    }

    if( t.draw && t.draw->HostTwoClickItem() )
    {
        t.draw->HostTwoClickCancel();
        dropped = true;
    }

    if( t.draw && t.draw->HostSymbol() )
    {
        t.draw->HostSymbolCancel();
        dropped = true;
    }

    if( dropped )
        KICADWEB::SchViewerRefresh( aSch );

    return dropped;
}


/// The pointer, as the tool dispatcher puts it before an event.
void pointerAt( const KICADWEB::SCH_TOOL_SET& t, double aX, double aY )
{
    if( t.controls )
        t.controls->SetCursorPosition( VECTOR2D( aX / 100.0, aY / 100.0 ), false );
}

} // namespace


std::string KICADWEB::SchDrawTool( int aSch, const std::string& aTool )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.wire || !t.draw )
        return noViewer();

    auto it = toolNames().find( aTool );

    if( it == toolNames().end() )
        return json{ { "ok", false }, { "error", "unknown tool " + aTool } }.dump();

    STATE& st = g_states[aSch];
    dropInProgress( aSch, st, t );
    t.draw->HostSingleEnd();
    st.tool = it->second;

    // eeschema's tools clear the selection as they start
    if( st.tool != TOOL::NONE )
        t.sel->ClearSelection();

    if( isSingle( st.tool ) )
        t.draw->HostSingleBegin( singleType( st.tool ) );

    SchViewerRefresh( aSch );
    return stateJson( aSch ).dump();
}


std::string KICADWEB::SchDrawConfigure( int aSch, const std::string& aJson )
{
    json               in = json::parse( aJson, nullptr, false );
    EESCHEMA_SETTINGS* cfg = settings();

    if( in.is_object() && cfg )
    {
        std::string mode = in.value( "lineMode", "" );

        if( mode == "free" )
            cfg->m_Drawing.line_mode = LINE_MODE::LINE_MODE_FREE;
        else if( mode == "90" )
            cfg->m_Drawing.line_mode = LINE_MODE::LINE_MODE_90;
        else if( mode == "45" )
            cfg->m_Drawing.line_mode = LINE_MODE::LINE_MODE_45;
    }

    return stateJson( aSch ).dump();
}


std::string KICADWEB::SchDrawState( int aSch )
{
    return stateJson( aSch ).dump();
}


std::string KICADWEB::SchDrawBegin( int aSch, double aX, double aY, bool aSnap, const std::string& aProps )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.wire || !t.draw )
        return noViewer();

    STATE& st = g_states[aSch];
    json   props = json::parse( aProps.empty() ? "null" : aProps, nullptr, false );
    pointerAt( t, aX, aY );

    if( isLines( st.tool ) )
    {
        if( t.wire->HostDrawing() )
            return SchDrawClick( aSch, aX, aY, aSnap, false );

        SCH_LINE* source = nullptr;

        if( props.is_object() && props.contains( "source" ) )
        {
            SCHEMATIC* sch = GetSchematic( aSch );
            KIID       id( wxString::FromUTF8( props.value( "source", "" ) ) );
            source = dynamic_cast<SCH_LINE*>( sch->CurrentSheet().ResolveItem( id ) );
        }

        st.lineCommit = SchMakeCaptureCommit( aSch );

        if( !t.wire->HostDrawBegin( st.lineCommit.get(), layerOf( st.tool ), toIU( aX, aY ), aSnap, source ) )
        {
            st.lineCommit.reset();
            json j = stateJson( aSch );
            j["ok"] = false;
            j["error"] = "a drawing is already in progress";
            return j.dump();
        }

        SchViewerRefresh( aSch );
        return stateJson( aSch ).dump();
    }

    if( isTwoClick( st.tool ) )
    {
        if( t.draw->HostTwoClickItem() )
            return SchDrawClick( aSch, aX, aY, aSnap, false );

        json defaults;
        bool tried = false;

        SCH_ITEM* item = t.draw->HostTwoClickBegin( layerOf( st.tool ), toIU( aX, aY ), aSnap,
                                                    [&]( SCH_ITEM* aItem )
                                                    {
                                                        tried = true;
                                                        return applyProps( aItem, props, defaults );
                                                    } );
        SchViewerRefresh( aSch );
        json j = stateJson( aSch );

        if( !item )
        {
            // eeschema's dialog: what the app shows to get the label's or text's properties
            j["needProps"] = tried;
            j["defaults"] = defaults;

            if( props.is_object() )
                j["message"] = "Label can not be empty.";
        }

        return j.dump();
    }

    if( isSingle( st.tool ) )
        return SchDrawClick( aSch, aX, aY, aSnap, false );

    if( isSymbol( st.tool ) )
    {
        // PlaceSymbol() once the chooser has picked: {"libPath", "lib", "name", "unit", "bodyStyle",
        // "keep", "allUnits"}
        if( !props.is_object() )
        {
            json j = stateJson( aSch );
            j["needProps"] = true;   // the chooser first
            return j.dump();
        }

        std::string       err;
        const LIB_SYMBOL* lib = SchLibSymbol( props.value( "libPath", "" ), props.value( "lib", "" ),
                                              props.value( "name", "" ), &err );

        if( !lib )
        {
            json j = stateJson( aSch );
            j["ok"] = false;
            j["error"] = err;
            return j.dump();
        }

        PICKED_SYMBOL picked;
        picked.LibId = lib->GetLibId();
        picked.Unit = std::max( 1, props.value( "unit", 1 ) );
        picked.BodyStyle = std::max( 1, props.value( "bodyStyle", 1 ) );
        picked.KeepSymbol = props.value( "keep", false );
        picked.PlaceAllUnits = props.value( "allUnits", true );

        t.draw->HostSymbolBegin( *lib, picked, toIU( aX, aY ) );
        SchViewerRefresh( aSch );
        return stateJson( aSch ).dump();
    }

    json j = stateJson( aSch );
    j["ok"] = false;
    j["error"] = "no drawing tool is active";
    return j.dump();
}


void KICADWEB::SchDrawMotion( int aSch, double aX, double aY, bool aSnap )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.wire || !t.draw )
        return;

    STATE& st = g_states[aSch];
    pointerAt( t, aX, aY );

    if( isLines( st.tool ) && t.wire->HostDrawing() )
        t.wire->HostDrawMotion( toIU( aX, aY ), aSnap );
    else if( isTwoClick( st.tool ) && t.draw->HostTwoClickItem() )
        t.draw->HostTwoClickMotion( toIU( aX, aY ), aSnap );
    else if( isSingle( st.tool ) )
        t.draw->HostSingleMotion( toIU( aX, aY ), aSnap );
    else if( isSymbol( st.tool ) && t.draw->HostSymbol() )
        t.draw->HostSymbolMotion( toIU( aX, aY ), aSnap );
    else
        return;

    SchViewerRefresh( aSch );
}


std::string KICADWEB::SchDrawClick( int aSch, double aX, double aY, bool aSnap, bool aDouble )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.wire || !t.draw )
        return noViewer();

    STATE& st = g_states[aSch];
    pointerAt( t, aX, aY );

    if( isLines( st.tool ) )
    {
        // A click with no line in progress starts one (the loop's first click)
        if( !t.wire->HostDrawing() )
            return aDouble ? stateJson( aSch ).dump() : SchDrawBegin( aSch, aX, aY, aSnap, "" );

        json ops = json::array();

        if( t.wire->HostDrawClick( toIU( aX, aY ), aSnap, aDouble ) )
            ops = pushLines( aSch, st, wxS( "Draw Wires" ) );

        SchViewerRefresh( aSch );
        json j = stateJson( aSch );

        if( !j["drawing"].get<bool>() )
            j["ops"] = ops;

        return j.dump();
    }

    if( isTwoClick( st.tool ) )
    {
        if( !t.draw->HostTwoClickItem() )
            return aDouble ? stateJson( aSch ).dump() : SchDrawBegin( aSch, aX, aY, aSnap, "" );

        // The second click places it where it follows the pointer to
        t.draw->HostTwoClickMotion( toIU( aX, aY ), aSnap );
        std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
        t.draw->HostTwoClickPlace( commit.get() );
        json ops = SchPushCaptured( aSch, *commit, wxS( "Add Label" ) );
        json j = stateJson( aSch );
        j["ops"] = ops;
        return j.dump();
    }

    if( isSymbol( st.tool ) )
    {
        if( !t.draw->HostSymbol() )
            return stateJson( aSch ).dump();   // the chooser first (the page opens it)

        // The click places it (and takes the next unit, or another copy, in hand)
        t.draw->HostSymbolMotion( toIU( aX, aY ), aSnap );

        // PlaceSymbol() trims wires and adds junctions for the selection: the symbol in hand
        t.sel->ClearSelection( true );
        t.sel->AddItemToSel( t.draw->HostSymbol(), true );

        std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
        t.draw->HostSymbolPlace( commit.get() );
        json ops = SchPushCaptured( aSch, *commit, wxS( "Place Symbol" ) );
        SchViewerRefresh( aSch );
        json j = stateJson( aSch );
        j["ops"] = ops;
        return j.dump();
    }

    if( isSingle( st.tool ) )
    {
        std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
        int  result = t.draw->HostSingleClick( commit.get(), toIU( aX, aY ), aSnap );
        json ops = json::array();

        if( result > 0 && !commit->Empty() )
            ops = SchPushCaptured( aSch, *commit, result == 2 ? wxS( "Remove No Connect Flag" ) : wxS( "Place" ) );
        else
            commit->Revert();

        SchViewerRefresh( aSch );
        json j = stateJson( aSch );
        j["ops"] = ops;

        if( result < 0 )
            j["message"] = "Junction location contains no joinable wires and/or pins.";

        // eeschema: a double click ends the tool
        if( aDouble )
        {
            t.draw->HostSingleEnd();
            st.tool = TOOL::NONE;
            j["tool"] = "";
        }

        return j.dump();
    }

    json j = stateJson( aSch );
    j["ok"] = false;
    j["error"] = "no drawing tool is active";
    return j.dump();
}


std::string KICADWEB::SchDrawFinish( int aSch )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.wire )
        return noViewer();

    STATE& st = g_states[aSch];
    json   ops = json::array();

    if( t.wire->HostDrawFinish() )
        ops = pushLines( aSch, st, wxS( "Draw Wires" ) );

    SchViewerRefresh( aSch );
    json j = stateJson( aSch );
    j["ops"] = ops;
    return j.dump();
}


std::string KICADWEB::SchDrawUndoSegment( int aSch )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.wire )
        return noViewer();

    json j = stateJson( aSch );
    j["undone"] = t.wire->HostDrawUndoSegment();
    SchViewerRefresh( aSch );
    return j.dump();
}


std::string KICADWEB::SchDrawPosture( int aSch )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.wire )
        return noViewer();

    t.wire->HostDrawSwitchPosture();
    SchViewerRefresh( aSch );
    return stateJson( aSch ).dump();
}


std::string KICADWEB::SchDrawCancel( int aSch )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.wire || !t.draw )
        return noViewer();

    STATE& st = g_states[aSch];

    // Esc drops what is in progress; with nothing in progress it ends the tool
    if( !dropInProgress( aSch, st, t ) )
    {
        t.draw->HostSingleEnd();
        st.tool = TOOL::NONE;
    }

    SchViewerRefresh( aSch );
    return stateJson( aSch ).dump();
}


std::string KICADWEB::SchDrawTransform( int aSch, bool aRotate, bool aCCWOrVertical )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.edit || !t.draw )
        return noViewer();

    STATE& st = g_states[aSch];

    if( isSingle( st.tool ) )
    {
        t.draw->HostSingleTransform( aRotate, aCCWOrVertical );
    }
    else if( t.draw->HostTwoClickItem() || t.draw->HostSymbol() )
    {
        // TwoClickPlace() passes rotate and mirror to the edit tool, which turns the selected item
        // (it is moving, so nothing is staged), then refreshes its preview
        // The item in hand is the selection (others' edits applied meanwhile reselect by KIID, which
        // an item not yet in the sheet does not survive)
        SCH_ITEM* inHand = t.draw->HostTwoClickItem() ? t.draw->HostTwoClickItem() : t.draw->HostSymbol();
        t.sel->ClearSelection( true );
        t.sel->AddItemToSel( inHand, true );

        SCH_COMMIT scratch( SchToolManager( aSch ) );
        TOOL_EVENT evt = aRotate ? ( aCCWOrVertical ? SCH_ACTIONS::rotateCCW : SCH_ACTIONS::rotateCW ).MakeEvent()
                                 : ( aCCWOrVertical ? SCH_ACTIONS::mirrorV : SCH_ACTIONS::mirrorH ).MakeEvent();
        evt.SetCommit( &scratch );

        if( aRotate )
            t.edit->Rotate( evt );
        else
            t.edit->Mirror( evt );

        t.draw->HostTwoClickRefresh();
        t.draw->HostSymbolRefresh();
    }

    SchViewerRefresh( aSch );
    return stateJson( aSch ).dump();
}


void KICADWEB::SchDrawReset( int aSch )
{
    auto it = g_states.find( aSch );

    if( it == g_states.end() )
        return;

    SCH_TOOL_SET t = SchTools( aSch );
    dropInProgress( aSch, it->second, t );

    if( t.draw )
    {
        t.draw->HostSingleEnd();

        if( isSingle( it->second.tool ) )
            t.draw->HostSingleBegin( singleType( it->second.tool ) );
    }
}
