/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper schematic drawing tools (see sch_drawing.h): eeschema's SCH_LINE_WIRE_BUS_TOOL and
 * SCH_DRAWING_TOOLS one UI event per call, their edits on a capturing commit (sch_collab.h). What
 * the label dialog does with what it is given (escaping, the shape, the net class field) is
 * DIALOG_LABEL_PROPERTIES::TransferDataFromWindow()'s. Derived from KiCad sources (Copyright The
 * KiCad Developers, GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_drawing.h"
#include "base64.h"
#include "sch_collab.h"
#include "sch_design_blocks.h"
#include "sch_points.h"
#include "sch_selection.h"
#include "sch_shape_events.h"
#include "sch_symbols.h"
#include "sch_table_properties.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <common.h>
#include <eeschema_settings.h>
#include <pgm_base.h>
#include <project.h>
#include <sch_bitmap.h>
#include <sch_commit.h>
#include <sch_group.h>
#include <sch_sheet.h>
#include <sch_table.h>
#include <sch_textbox.h>
#include <wildcards_and_files_ext.h>
#include <wx_filename.h>
#include <wx/filename.h>
#include <lib_symbol.h>
#include <sch_label.h>
#include <sch_line.h>
#include <sch_symbol.h>
#include <sch_screen.h>
#include <sch_sheet_path.h>
#include <sch_sheet_pin.h>
#include <sch_text.h>
#include <schematic.h>
#include <settings/settings_manager.h>
#include <string_utils.h>
#include <tool/actions.h>
#include <tool/tool_manager.h>
#include <tools/ee_graphic_tool.h>
#include <tools/sch_actions.h>
#include <tools/sch_drawing_tools.h>
#include <tools/sch_edit_tool.h>
#include <tools/sch_line_wire_bus_tool.h>
#include <tools/sch_selection_tool.h>
#include <tools/sch_tool_utils.h>
#include <view/view_controls.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <functional>
#include <map>
#include <memory>
#include <set>
#include <utility>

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
    POWER,
    SHEET,
    TABLE,
    IMAGE,
    RULE_AREA,
    SHEET_PIN,
    SHAPE ///< one of EE_GRAPHIC_TOOL's: STATE::shape
};


constexpr const char* NO_PIN_MISSING = "All hierarchical labels in this sub-sheet have sheet pins.";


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
        { "sheet", TOOL::SHEET },
        { "table", TOOL::TABLE },
        { "image", TOOL::IMAGE },
        { "ruleArea", TOOL::RULE_AREA },
        { "sheetPin", TOOL::SHEET_PIN },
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
    std::string                 shape;          ///< TOOL::SHAPE's name
    json                        ops = json::array(); ///< what the shape tool pushed during an event
    std::unique_ptr<SCH_COMMIT> lineCommit;     ///< the line chain in progress
    bool                        once = false;   ///< the tool ends with these lines (a bus member unfolded)
    KIID                        sheet = NilUuid(); ///< TOOL::SHEET_PIN's
    VECTOR2I                    pointer;        ///< where the sheet pin in hand last was
    bool                        placing = false;
};

std::map<int, STATE> g_states;


json stateJson( int aSch )
{
    STATE&                 st = g_states[aSch];
    SHAREDCOPPER::SCH_TOOL_SET t = SHAREDCOPPER::SchTools( aSch );
    EESCHEMA_SETTINGS*     cfg = settings();

    // (Esc with nothing in progress ends the shape tool)
    if( st.tool == TOOL::SHAPE && !( t.graphics && t.graphics->HostRunning() ) )
        st.tool = TOOL::NONE;

    json j;
    j["ok"] = t.wire != nullptr;
    j["tool"] = st.tool == TOOL::SHAPE ? st.shape : nameOf( st.tool );
    j["drawing"] = t.wire
                   && ( t.wire->HostDrawing() || t.graphics->HostInProgress() || t.draw->HostRuleAreaPoints() > 0 );
    j["step"] = t.graphics ? t.graphics->HostStep() : 0;

    if( t.wire && t.wire->HostUnfolding() )
        j["unfolding"] = true;

    if( t.draw && st.tool == TOOL::SHEET_PIN )
    {
        if( const SCH_SHEET_PIN* pin = dynamic_cast<const SCH_SHEET_PIN*>( t.draw->HostTwoClickItem() ) )
            j["pin"] = utf8( UnescapeString( pin->GetText() ) );
    }

    j["placing"] = t.draw && ( t.draw->HostTwoClickItem() != nullptr || t.draw->HostSymbol() != nullptr
                               || t.draw->HostSheet() != nullptr || t.draw->HostTable() != nullptr
                               || t.draw->HostImage() != nullptr );

    if( cfg && st.tool == TOOL::SHAPE && st.shape == "arc" )
        j["arcMode"] = SHAREDCOPPER::SCH_TOOL::arcModeName( cfg->m_ArcDrawMode );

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


/// The action that starts the shape tool @a aShape.
bool startShape( const SHAREDCOPPER::SCH_TOOL_SET& t, const std::string& aShape )
{
    // (From a hotkey, KiCad's tools start at the pointer; from a button they don't: ACTION_TOOLBAR::onToolEvent())
    TOOL_EVENT evt = SHAREDCOPPER::SCH_TOOL::shapeAction( aShape, false )->MakeEvent();
    evt.SetHasPosition( false );
    return t.graphics->HostStart( evt );
}


/// One step of the shape tool: the state, with the ops of the shape it finished, if it did, or the text box that waits
/// for its text.
json shapeStep( int aSch, STATE& st, const SHAREDCOPPER::SCH_TOOL_SET& t, const std::function<void()>& aStep )
{
    st.ops = json::array();
    aStep();

    // What was placed shows at once, not with the pointer's next move
    if( t.graphics->HostRunning() )
        t.graphics->HostEvent( ACTIONS::refreshPreview.MakeEvent() );

    SHAREDCOPPER::SchViewerRefresh( aSch );

    json j = stateJson( aSch );
    j["ops"] = std::exchange( st.ops, json::array() );

    if( SCH_TEXTBOX* box = dynamic_cast<SCH_TEXTBOX*>( t.graphics->HostDialogItem() ) )
    {
        j["needProps"] = true;
        j["defaults"] = { { "class", "SCH_TEXTBOX" }, { "text", utf8( box->GetText() ) } };
    }

    return j;
}


json shapeKeyStep( int aSch, STATE& st, const SHAREDCOPPER::SCH_TOOL_SET& t, const std::string& aKey,
                   const std::string& aArcMode = "" )
{
    const TOOL_ACTION* action = SHAREDCOPPER::SCH_TOOL::shapeKey( aKey, aArcMode );

    return shapeStep( aSch, st, t,
                      [&]()
                      {
                          if( action )
                              t.graphics->HostEvent( action->MakeEvent() );
                      } );
}


TOOL_EVENT shapeMouse( const SHAREDCOPPER::SCH_TOOL_SET& t, double aX, double aY, bool aSnap, TOOL_ACTIONS aAction,
                       int aButton )
{
    return SHAREDCOPPER::SCH_TOOL::mouseEvent( *t.state, aX, aY, aSnap ? 0 : 1, aAction, aButton );
}


/// Push the line chain's commit (the lines are finished): the ops.
json pushLines( int aSch, STATE& st, const wxString& aMessage )
{
    std::unique_ptr<SCH_COMMIT> commit = std::move( st.lineCommit );

    if( !commit || commit->Empty() )
        return json::array();

    return SHAREDCOPPER::SchPushCaptured( aSch, *commit, aMessage );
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
bool dropInProgress( int aSch, STATE& st, const SHAREDCOPPER::SCH_TOOL_SET& t )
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

    if( t.draw && t.draw->HostSheet() )
    {
        t.draw->HostSheetCancel();
        dropped = true;
    }

    if( t.draw && t.draw->HostTable() )
    {
        t.draw->HostTableCancel();
        dropped = true;
    }

    if( t.draw && t.draw->HostImage() )
    {
        t.draw->HostImageCancel();
        dropped = true;
    }

    if( t.draw && t.draw->HostRuleAreaPoints() > 0 )
    {
        t.draw->HostRuleAreaCancel();
        dropped = true;
    }

    // The lines were for one thing: the tool goes with them
    if( std::exchange( st.once, false ) )
        st.tool = TOOL::NONE;

    if( dropped )
        SHAREDCOPPER::SchViewerRefresh( aSch );

    return dropped;
}


/// The pointer, as the tool dispatcher puts it before an event.
void pointerAt( const SHAREDCOPPER::SCH_TOOL_SET& t, double aX, double aY )
{
    if( t.controls )
        t.controls->SetCursorPosition( VECTOR2D( aX / 100.0, aY / 100.0 ), false );
}


/// The sheet whose pins are placed, if it is on the sheet shown.
SCH_SHEET* pinSheet( int aSch, const STATE& st )
{
    return dynamic_cast<SCH_SHEET*>( SHAREDCOPPER::GetSchematic( aSch )->CurrentSheet().ResolveItem( st.sheet ) );
}


/// The next pin the sheet lacks in hand, or the tool ended: every label has one, or the sheet went.
bool nextSheetPin( int aSch, STATE& st, const SHAREDCOPPER::SCH_TOOL_SET& t, bool aSnap )
{
    SCH_SHEET* sheet = pinSheet( aSch, st );

    if( sheet && t.draw->HostSheetPinBegin( sheet, st.pointer, aSnap ) )
        return true;

    st.tool = TOOL::NONE;
    return false;
}


/// What a click or the End key finished with the rule area tool: its ops and the state.
std::string ruleAreaStep( int aSch, const std::function<bool( SCH_COMMIT* )>& aStep )
{
    std::unique_ptr<SCH_COMMIT> commit = SHAREDCOPPER::SchMakeCaptureCommit( aSch );
    json                        ops = json::array();

    if( aStep( commit.get() ) )
    {
        SHAREDCOPPER::SchSelectionSync( aSch );
        ops = SHAREDCOPPER::SchPushCaptured( aSch, *commit, wxS( "Draw Rule Area" ) );
    }

    SHAREDCOPPER::SchViewerRefresh( aSch );
    json j = stateJson( aSch );
    j["ops"] = ops;
    return j.dump();
}


/// The project directory: where sheet file names are relative to (sch_collab's sheet paths).
wxString projectDirOf( SCHEMATIC& aSch )
{
    return wxFileName( aSch.RootScreen()->GetFileName() ).GetPath();
}


std::string relativeName( SCHEMATIC& aSch, const wxString& aAbsolute )
{
    wxFileName fn( aAbsolute );
    fn.MakeRelativeTo( projectDirOf( aSch ) );
    return utf8( fn.GetFullPath( wxPATH_UNIX ) );
}


/// What eeschema's sheet dialog shows for the new sheet: its name and file, its page, and the sheet
/// files the hierarchy has (a sheet can be another instance of one of those).
json sheetDefaults( int aSch, SCH_SHEET* aSheet )
{
    SCHEMATIC* sch = SHAREDCOPPER::GetSchematic( aSch );
    json       d;
    d["name"] = utf8( aSheet->GetName() );
    d["file"] = utf8( aSheet->GetFileName() );

    SCH_SHEET_PATH instance = sch->CurrentSheet();
    instance.push_back( aSheet );
    d["page"] = utf8( instance.GetPageNumber() );

    std::set<std::string> files;
    SCH_SCREENS           screens( sch->Root() );

    for( SCH_SCREEN* screen = screens.GetFirst(); screen; screen = screens.GetNext() )
    {
        if( !screen->GetFileName().IsEmpty() )
            files.insert( relativeName( *sch, screen->GetFileName() ) );
    }

    d["files"] = files;
    return d;
}


/// The sheet dialog's checks of what was entered (DIALOG_SHEET_PROPERTIES::TransferDataFromWindow()
/// and SCH_EDIT_FRAME::ChangeSheetFile() for a new sheet): the file's absolute name, the screen it
/// links to (one the hierarchy has) or null for a new file; false with eeschema's message.
bool checkSheetProps( SCHEMATIC& aSch, SCH_SHEET* aSheet, const json& aProps, wxString& aRelative,
                      wxString& aAbsolute, SCH_SCREEN*& aUse, std::string* aError )
{
    wxString file = wxString::FromUTF8( aProps.value( "file", "" ) );
    file.Trim( true ).Trim( false );

    if( file.IsEmpty() )
    {
        *aError = "A sheet must have a valid file name.";
        return false;
    }

    file = EnsureFileExtension( file, FILEEXT::KiCadSchematicFileExtension );

    if( !IsFullFileNameValid( file ) )
    {
        *aError = "A sheet must have a valid file name.";
        return false;
    }

    // Inside Eeschema, filenames are stored using unix notation
    file.Replace( wxT( "\\" ), wxT( "/" ) );
    aRelative = file;

    SCH_SCREEN* currentScreen = aSch.CurrentSheet().LastScreen();
    wxFileName  screenFileName( file );

    if( !screenFileName.Normalize( FN_NORMALIZE_FLAGS | wxPATH_NORM_ENV_VARS,
                                   wxFileName( currentScreen->GetFileName() ).GetPath() ) )
    {
        *aError = "Cannot normalize new sheet schematic file path.";
        return false;
    }

    aAbsolute = screenFileName.GetFullPath();
    aAbsolute.Replace( wxT( "\\" ), wxT( "/" ) );
    aUse = nullptr;

    if( !aSch.Root().SearchHierarchy( aAbsolute, &aUse ) )
        aUse = nullptr;

    // A sheet file can only be in the project's directory or below it (the document's files)
    if( relativeName( aSch, aAbsolute ).rfind( "../", 0 ) == 0 )
    {
        *aError = "The sheet file must be inside the project folder.";
        return false;
    }

    if( aUse )
    {
        if( !aProps.value( "link", false ) )
        {
            *aError = utf8( wxString::Format( wxT( "'%s' already exists." ), screenFileName.GetFullName() ) );
            return false;
        }

        // CheckSheetForRecursion() with a temporary sheet showing that file
        SCH_SHEET tmpSheet( &aSch );
        tmpSheet.GetField( FIELD_T::SHEET_FILENAME )->SetText( aRelative );
        tmpSheet.SetScreen( aUse );

        SCH_SHEET_LIST schematicSheets = aSch.Hierarchy();
        SCH_SHEET_LIST loadedSheets( &tmpSheet );
        bool           recursive = schematicSheets.TestForRecursion( loadedSheets, currentScreen->GetFileName() );

        tmpSheet.SetScreen( nullptr );

        if( recursive )
        {
            *aError = utf8( wxString::Format( wxT( "The sheet changes cannot be made because the destination sheet "
                                                   "already has the sheet '%s' or one of its subsheets as a parent "
                                                   "somewhere in the schematic hierarchy." ),
                                              currentScreen->GetFileName() ) );
            return false;
        }
    }

    return true;
}


/// What the sheet dialog then does to the new sheet (checked by checkSheetProps()): its file (a new
/// one, InitSheetScreen(), or the one it links to, with the symbol and sheet instances eeschema adds
/// for the new sheet path, staged so they travel as edits of those items), its name and file name,
/// and its page. A design block's sheet (@a aBlock: its text) starts as the block's, with its fields.
void applySheetProps( SCHEMATIC& aSch, SCH_SHEET* aSheet, SCH_COMMIT& aCommit, const json& aProps,
                      const wxString& aRelative, const wxString& aAbsolute, SCH_SCREEN* aUse,
                      const std::string& aBlock )
{
    SCH_SHEET_PATH& currentSheet = aSch.CurrentSheet();
    SCH_SHEET_LIST  fullHierarchy = aSch.Hierarchy();

    if( aUse )
    {
        aSheet->SetScreen( aUse );

        // AddNewSymbolInstances() / AddNewSheetInstances() change the items of every file under the
        // sheet: staged first (in KIID order)
        SCH_SHEET_LIST        sheetHierarchy( aSheet );
        std::set<SCH_SCREEN*> staged;

        for( const SCH_SHEET_PATH& path : sheetHierarchy )
        {
            SCH_SCREEN* screen = path.LastScreen();

            if( !screen || !staged.insert( screen ).second )
                continue;

            std::vector<SCH_ITEM*> items;

            for( SCH_ITEM* item : screen->Items() )
            {
                if( item->Type() == SCH_SYMBOL_T || item->Type() == SCH_SHEET_T )
                    items.push_back( item );
            }

            std::sort( items.begin(), items.end(), []( SCH_ITEM* a, SCH_ITEM* b ) { return a->m_Uuid < b->m_Uuid; } );

            for( SCH_ITEM* item : items )
                aCommit.Modify( item, screen );
        }

        sheetHierarchy.AddNewSymbolInstances( currentSheet, aSch.Project().GetProjectName() );
        sheetHierarchy.AddNewSheetInstances( currentSheet, fullHierarchy.GetLastVirtualPageNumber() );
    }
    else if( !aBlock.empty() )
    {
        const int                      handle = SHAREDCOPPER::SchHandleOf( &aSch );
        SCH_SCREEN*                    parent = currentSheet.LastScreen();
        const wxString                 project = aSch.Project().GetProjectName();
        SHAREDCOPPER::DESIGN_BLOCK_REF ref;

        aSheet->SetFileName( aRelative );
        SHAREDCOPPER::SchAttachSheetFile(
                handle, aSheet, parent,
                json{ { relativeName( aSch, aAbsolute ), SHAREDCOPPER::Base64Encode( aBlock ) } }.dump() );

        // Its symbols' instances, wherever the sheet it is placed on is used
        SCH_SHEET_LIST sheetHierarchy( aSheet );
        SCH_SHEET_LIST parents = fullHierarchy.FindAllSheetsForScreen( parent );
        int            page = fullHierarchy.GetLastVirtualPageNumber();

        for( const SCH_SHEET_PATH& path : parents )
        {
            sheetHierarchy.AddNewSymbolInstances( path, project );
            sheetHierarchy.AddNewSheetInstances( path, page++ );
        }

        if( SHAREDCOPPER::ParseDesignBlockRef( aProps["block"], &ref ) )
        {
            for( const auto& field : SHAREDCOPPER::DesignBlockFields( handle, ref ) )
            {
                std::vector<SCH_FIELD>& fields = aSheet->GetFields();
                fields.emplace_back( aSheet, FIELD_T::SHEET_USER, wxString::FromUTF8( field[0].get<std::string>() ) );
                fields.back().SetText( wxString::FromUTF8( field[1].get<std::string>() ) );
                fields.back().SetTextPos( aSheet->GetPosition() );
                fields.back().SetVisible( false );
            }

            // DrawSheet(): the sheet in a group of its own, which holds the link to the block
            if( aProps["block"].value( "group", false ) )
            {
                const LIB_ID link( wxString::FromUTF8( ref.lib ), wxString::FromUTF8( ref.name ) );
                SCH_GROUP*   group = new SCH_GROUP( parent );

                group->SetName( UniqueGroupName( parent, link.GetUniStringLibItemName() ) );
                group->SetDesignBlockLibId( link );
                group->AddItem( aSheet );
                aCommit.Add( group, parent );
            }
        }
    }
    else
    {
        InitSheetScreen( aSch, currentSheet.LastScreen(), settings(), aSheet, aAbsolute );
    }

    wxString name = wxString::FromUTF8( aProps.value( "name", "" ) );
    name.Trim( true ).Trim( false );

    if( name.IsEmpty() )
        name = wxT( "Untitled Sheet" );

    aSheet->SetName( name );
    aSheet->SetFileName( aRelative );

    std::string page = aProps.value( "page", "" );

    if( !page.empty() )
    {
        SCH_SHEET_PATH instance = currentSheet;
        instance.push_back( aSheet );
        instance.SetPageNumber( wxString::FromUTF8( page ) );
    }
}

} // namespace


std::string SHAREDCOPPER::SchDrawTool( int aSch, const std::string& aTool )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.wire || !t.draw )
        return noViewer();

    auto       it = toolNames().find( aTool );
    const bool shape = it == toolNames().end() && SCH_TOOL::shapeAction( aTool, false );

    if( it == toolNames().end() && !shape )
        return json{ { "ok", false }, { "error", "unknown tool " + aTool } }.dump();

    STATE& st = g_states[aSch];
    dropInProgress( aSch, st, t );
    t.draw->HostSingleEnd();
    t.graphics->HostStop();
    st.tool = shape ? TOOL::SHAPE : it->second;
    st.shape = shape ? aTool : "";

    // eeschema's tools clear the selection as they start
    if( st.tool != TOOL::NONE )
        t.sel->ClearSelection();

    // (The points go with the selection)
    SchPointsSync( aSch, false );

    if( isSingle( st.tool ) )
        t.draw->HostSingleBegin( singleType( st.tool ) );
    else if( shape )
        startShape( t, aTool );

    SchViewerRefresh( aSch );
    return stateJson( aSch ).dump();
}


std::string SHAREDCOPPER::SchDrawConfigure( int aSch, const std::string& aJson )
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

        STATE&             st = g_states[aSch];
        const std::string  arcMode = in.value( "arcMode", "" );
        const SCH_TOOL_SET t = SchTools( aSch );

        if( !arcMode.empty() && st.tool == TOOL::SHAPE && st.shape == "arc" && t.graphics->HostRunning() )
            return shapeKeyStep( aSch, st, t, "mode", arcMode ).dump();
    }

    return stateJson( aSch ).dump();
}


std::string SHAREDCOPPER::SchDrawState( int aSch )
{
    return stateJson( aSch ).dump();
}


std::string SHAREDCOPPER::SchDrawBegin( int aSch, double aX, double aY, bool aSnap, const std::string& aProps )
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

        bool begun = false;

        // A member of a bus, unfolded from it: {"unfold": {"bus": KIID, "net"}}
        if( props.is_object() && props.contains( "unfold" ) )
        {
            const json& unfold = props["unfold"];
            KIID        id( wxString::FromUTF8( unfold.value( "bus", "" ) ) );
            SCH_LINE*   bus = dynamic_cast<SCH_LINE*>( GetSchematic( aSch )->CurrentSheet().ResolveItem( id ) );

            begun = st.tool == TOOL::WIRE && bus && bus->IsBus()
                    && t.wire->HostUnfoldBegin( st.lineCommit.get(), bus,
                                                wxString::FromUTF8( unfold.value( "net", "" ) ), toIU( aX, aY ),
                                                aSnap );
            st.once = begun;
        }
        else
        {
            begun = t.wire->HostDrawBegin( st.lineCommit.get(), layerOf( st.tool ), toIU( aX, aY ), aSnap, source );
        }

        if( !begun )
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

    if( isSingle( st.tool ) || st.tool == TOOL::RULE_AREA )
        return SchDrawClick( aSch, aX, aY, aSnap, false );

    if( st.tool == TOOL::SHEET_PIN )
    {
        // {"sheet": KIID}: its first missing pin
        st.sheet = KIID( wxString::FromUTF8( props.is_object() ? props.value( "sheet", "" ) : std::string() ) );
        st.pointer = toIU( aX, aY );

        const bool begun = nextSheetPin( aSch, st, t, aSnap );
        SchViewerRefresh( aSch );
        json j = stateJson( aSch );

        if( !begun )
            j["message"] = NO_PIN_MISSING;

        return j.dump();
    }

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

    if( st.tool == TOOL::SHEET )
    {
        if( t.draw->HostSheet() )
            return SchDrawClick( aSch, aX, aY, aSnap, false );

        t.draw->HostSheetBegin( toIU( aX, aY ), aSnap );
        SchViewerRefresh( aSch );
        return stateJson( aSch ).dump();
    }

    if( st.tool == TOOL::SHAPE )
        return SchDrawClick( aSch, aX, aY, aSnap, false );

    if( st.tool == TOOL::TABLE )
    {
        if( t.draw->HostTable() )
            return SchDrawClick( aSch, aX, aY, aSnap, false );

        t.draw->HostTableBegin( toIU( aX, aY ), aSnap );
        SchViewerRefresh( aSch );
        return stateJson( aSch ).dump();
    }

    if( st.tool == TOOL::IMAGE )
    {
        if( t.draw->HostImage() )
            return SchDrawClick( aSch, aX, aY, aSnap, false );

        if( !props.is_object() )
        {
            json j = stateJson( aSch );
            j["needProps"] = true;   // the file first
            return j.dump();
        }

        const std::string bytes = SHAREDCOPPER::Base64Decode( props.value( "image", "" ) );

        // (ReadImageFile() reads the whole buffer, not its data alone)
        wxMemoryBuffer buffer( bytes.size() );
        buffer.AppendData( bytes.data(), bytes.size() );

        auto image = std::make_unique<SCH_BITMAP>( toIU( aX, aY ) );

        if( bytes.empty() || !image->GetReferenceImage().ReadImageFile( buffer ) )
        {
            json j = stateJson( aSch );
            j["ok"] = false;
            j["error"] = "Couldn't read " + props.value( "name", std::string( "the image" ) )
                         + ". Use a PNG, JPEG, or BMP file.";
            return j.dump();
        }

        t.draw->HostImageBegin( std::move( image ), toIU( aX, aY ), aSnap );
        SchViewerRefresh( aSch );
        return stateJson( aSch ).dump();
    }

    json j = stateJson( aSch );
    j["ok"] = false;
    j["error"] = "no drawing tool is active";
    return j.dump();
}


void SHAREDCOPPER::SchDrawMotion( int aSch, double aX, double aY, bool aSnap )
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
    else if( st.tool == TOOL::SHEET_PIN && t.draw->HostTwoClickItem() )
        t.draw->HostTwoClickMotion( st.pointer = toIU( aX, aY ), aSnap );
    else if( st.tool == TOOL::RULE_AREA && t.draw->HostRuleAreaPoints() > 0 )
        t.draw->HostRuleAreaMotion( toIU( aX, aY ), aSnap );
    else if( isSingle( st.tool ) )
        t.draw->HostSingleMotion( toIU( aX, aY ), aSnap );
    else if( isSymbol( st.tool ) && t.draw->HostSymbol() )
        t.draw->HostSymbolMotion( toIU( aX, aY ), aSnap );
    else if( st.tool == TOOL::SHEET && t.draw->HostSheet() )
        t.draw->HostSheetMotion( toIU( aX, aY ), aSnap );
    else if( st.tool == TOOL::TABLE && t.draw->HostTable() )
        t.draw->HostTableMotion( toIU( aX, aY ), aSnap );
    else if( st.tool == TOOL::IMAGE && t.draw->HostImage() )
        t.draw->HostImageMotion( toIU( aX, aY ), aSnap );
    else if( st.tool == TOOL::SHAPE && t.graphics->HostRunning() )
        t.graphics->HostEvent( shapeMouse( t, aX, aY, aSnap, TA_MOUSE_MOTION, BUT_NONE ) );
    else
        return;

    SchViewerRefresh( aSch );
}


std::string SHAREDCOPPER::SchDrawClick( int aSch, double aX, double aY, bool aSnap, bool aDouble )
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
        {
            ops = pushLines( aSch, st, wxS( "Draw Wires" ) );

            if( std::exchange( st.once, false ) )
                st.tool = TOOL::NONE;
        }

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

    if( st.tool == TOOL::SHEET_PIN )
    {
        if( aDouble || !t.draw->HostTwoClickItem() )
            return stateJson( aSch ).dump();

        st.pointer = toIU( aX, aY );
        t.draw->HostTwoClickMotion( st.pointer, aSnap );
        std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
        t.draw->HostTwoClickPlace( commit.get() );
        json ops = SchPushCaptured( aSch, *commit, wxS( "Add Sheet Pin" ) );

        // The next one the sheet lacks follows at once
        const bool more = nextSheetPin( aSch, st, t, aSnap );
        SchViewerRefresh( aSch );
        json j = stateJson( aSch );
        j["ops"] = ops;

        if( !more )
            j["message"] = NO_PIN_MISSING;

        return j.dump();
    }

    if( st.tool == TOOL::RULE_AREA )
    {
        return ruleAreaStep( aSch,
                             [&]( SCH_COMMIT* aCommit )
                             {
                                 return t.draw->HostRuleAreaClick( aCommit, toIU( aX, aY ), aSnap, aDouble );
                             } );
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

    if( st.tool == TOOL::SHEET )
    {
        if( !t.draw->HostSheet() )
            return aDouble ? stateJson( aSch ).dump() : SchDrawBegin( aSch, aX, aY, aSnap, "" );

        // The second click sizes the sheet there, then eeschema opens the sheet dialog
        t.draw->HostSheetMotion( toIU( aX, aY ), aSnap );
        SchViewerRefresh( aSch );

        json j = stateJson( aSch );
        j["needProps"] = true;
        j["defaults"] = sheetDefaults( aSch, t.draw->HostSheet() );
        return j.dump();
    }

    if( st.tool == TOOL::SHAPE )
    {
        return shapeStep( aSch, st, t,
                          [&]()
                          {
                              t.graphics->HostEvent( shapeMouse( t, aX, aY, aSnap, TA_MOUSE_MOTION, BUT_NONE ) );
                              t.graphics->HostEvent( shapeMouse( t, aX, aY, aSnap,
                                                                 aDouble ? TA_MOUSE_DBLCLICK : TA_MOUSE_CLICK,
                                                                 BUT_LEFT ) );
                          } )
                .dump();
    }

    if( st.tool == TOOL::TABLE )
    {
        if( !t.draw->HostTable() )
            return aDouble ? stateJson( aSch ).dump() : SchDrawBegin( aSch, aX, aY, aSnap, "" );

        // The second click sizes the table there, then eeschema opens the table's dialog
        t.draw->HostTableMotion( toIU( aX, aY ), aSnap );
        SchViewerRefresh( aSch );

        json j = stateJson( aSch );
        j["needProps"] = true;
        j["dialog"] = SchTableDialogOf( *GetSchematic( aSch ), *t.draw->HostTable() );
        return j.dump();
    }

    if( st.tool == TOOL::IMAGE )
    {
        if( !t.draw->HostImage() )
            return stateJson( aSch ).dump();   // the file first (the page opens the picker)

        t.draw->HostImageMotion( toIU( aX, aY ), aSnap );

        std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
        t.draw->HostImagePlace( commit.get() );
        SchSelectionSync( aSch );
        json ops = SchPushCaptured( aSch, *commit, wxS( "Place Image" ) );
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


std::string SHAREDCOPPER::SchDrawFinish( int aSch )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.wire )
        return noViewer();

    STATE& st = g_states[aSch];
    json   ops = json::array();

    if( st.tool == TOOL::SHAPE )
        return shapeKeyStep( aSch, st, t, "finish" ).dump();

    if( st.tool == TOOL::RULE_AREA )
    {
        return ruleAreaStep( aSch,
                             [&]( SCH_COMMIT* aCommit )
                             {
                                 return t.draw->HostRuleAreaFinish( aCommit );
                             } );
    }

    if( t.wire->HostDrawFinish() )
    {
        ops = pushLines( aSch, st, wxS( "Draw Wires" ) );

        if( std::exchange( st.once, false ) )
            st.tool = TOOL::NONE;
    }

    SchViewerRefresh( aSch );
    json j = stateJson( aSch );
    j["ops"] = ops;
    return j.dump();
}


std::string SHAREDCOPPER::SchDrawUndoSegment( int aSch )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.wire )
        return noViewer();

    if( STATE& st = g_states[aSch]; st.tool == TOOL::SHAPE )
    {
        const bool drawing = t.graphics->HostInProgress();
        json       j = shapeKeyStep( aSch, st, t, "back" );
        j["undone"] = drawing;
        return j.dump();
    }

    const bool undone = g_states[aSch].tool == TOOL::RULE_AREA ? t.draw->HostRuleAreaUndoPoint()
                                                               : t.wire->HostDrawUndoSegment();
    json       j = stateJson( aSch );
    j["undone"] = undone;
    SchViewerRefresh( aSch );
    return j.dump();
}


std::string SHAREDCOPPER::SchDrawPosture( int aSch )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.wire )
        return noViewer();

    if( STATE& st = g_states[aSch]; st.tool == TOOL::SHAPE )
        return shapeKeyStep( aSch, st, t, "posture" ).dump();

    t.wire->HostDrawSwitchPosture();
    SchViewerRefresh( aSch );
    return stateJson( aSch ).dump();
}


std::string SHAREDCOPPER::SchDrawCancel( int aSch )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.wire || !t.draw )
        return noViewer();

    STATE& st = g_states[aSch];

    if( st.tool == TOOL::SHAPE )
        return shapeKeyStep( aSch, st, t, "cancel" ).dump();

    // Esc drops what is in progress; with nothing in progress it ends the tool. (The sheet pins come by themselves:
    // it ends that one at once.)
    const bool pins = st.tool == TOOL::SHEET_PIN;

    if( !dropInProgress( aSch, st, t ) || pins )
    {
        t.draw->HostSingleEnd();
        st.tool = TOOL::NONE;
    }

    SchViewerRefresh( aSch );
    return stateJson( aSch ).dump();
}


std::string SHAREDCOPPER::SchDrawTransform( int aSch, bool aRotate, bool aCCWOrVertical )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.edit || !t.draw )
        return noViewer();

    STATE& st = g_states[aSch];

    if( isSingle( st.tool ) )
    {
        t.draw->HostSingleTransform( aRotate, aCCWOrVertical );
    }
    else if( st.tool == TOOL::SHEET_PIN )
    {
        // (The edge it is on turns it)
    }
    else if( t.wire->HostUnfolding() )
    {
        if( aRotate )
            t.wire->HostUnfoldRotate( aCCWOrVertical );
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


std::string SHAREDCOPPER::SchDrawSheetPlace( int aSch, const std::string& aProps )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.draw || !t.draw->HostSheet() )
        return R"({"ok":false,"error":"no sheet in hand","ops":[]})";

    SCHEMATIC* sch = GetSchematic( aSch );
    json       props = json::parse( aProps, nullptr, false );
    wxString   relative, absolute;
    SCH_SCREEN* use = nullptr;
    std::string error;

    if( !props.is_object() )
        props = json::object();

    // The dialog stays open on what it refuses: the sheet stays in hand
    if( !checkSheetProps( *sch, t.draw->HostSheet(), props, relative, absolute, use, &error ) )
    {
        json j = stateJson( aSch );
        j["ok"] = false;
        j["error"] = error;
        j["ops"] = json::array();
        return j.dump();
    }

    // A design block placed as a sheet of its own: the new file starts as the block's
    std::string blockText;
    bool        keepAnnotations = false;

    if( props.contains( "block" ) && !use )
    {
        DESIGN_BLOCK_REF ref;

        if( !ParseDesignBlockRef( props["block"], &ref ) )
            error = "no design block";
        else if( SchBlockContent( aSch, ref, nullptr, &blockText, &error ) )
            keepAnnotations = props["block"].value( "keepAnnotations", false );

        if( !error.empty() )
        {
            json j = stateJson( aSch );
            j["ok"] = false;
            j["error"] = error;
            j["ops"] = json::array();
            return j.dump();
        }
    }

    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    EESCHEMA_SETTINGS*          cfg = settings();
    const bool                  automatic = cfg && cfg->m_AnnotatePanel.automatic;

    // DrawSheet() annotates the new sheet's symbols, unless they keep their references
    if( cfg && keepAnnotations )
        cfg->m_AnnotatePanel.automatic = false;

    bool placed = t.draw->HostSheetPlace( commit.get(),
                                          [&]( SCH_SHEET* aSheet )
                                          {
                                              applySheetProps( *sch, aSheet, *commit, props, relative, absolute, use,
                                                               blockText );
                                              return true;
                                          } );

    if( cfg )
        cfg->m_AnnotatePanel.automatic = automatic;

    json ops = placed ? SchPushCaptured( aSch, *commit, wxS( "Draw Sheet" ) ) : json::array();

    if( !placed )
        commit->Revert();

    SchViewerRefresh( aSch );
    json j = stateJson( aSch );
    j["ok"] = placed;
    j["ops"] = ops;
    return j.dump();
}


std::string SHAREDCOPPER::SchDrawProps( int aSch, const std::string& aProps )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.draw )
        return noViewer();

    STATE&     st = g_states[aSch];
    SCHEMATIC* sch = GetSchematic( aSch );
    const json props = json::parse( aProps, nullptr, false );
    const bool given = props.is_object();

    if( SCH_TEXTBOX* box = dynamic_cast<SCH_TEXTBOX*>( t.graphics->HostDialogItem() ) )
    {
        return shapeStep( aSch, st, t,
                          [&]()
                          {
                              if( given )
                                  box->SetText( sch->ConvertRefsToKIIDs( wxString::FromUTF8( props.value( "text", "" ) ) ) );

                              t.graphics->HostDialogDone( given );
                          } )
                .dump();
    }

    if( !t.draw->HostTable() )
        return R"({"ok":false,"error":"nothing waits for its properties","ops":[]})";

    json ops = json::array();

    if( given )
    {
        // The dialog stays open on what it refuses: the table stays in hand
        const std::string error = SchTableApply( *sch, *t.draw->HostTable(), props.value( "controls", json() ) );

        if( !error.empty() )
        {
            json j = stateJson( aSch );
            j["ok"] = false;
            j["error"] = error;
            j["ops"] = ops;
            return j.dump();
        }

        std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
        t.draw->HostTablePlace( commit.get(), []( SCH_TABLE* ) { return true; } );
        SchSelectionSync( aSch );
        ops = SchPushCaptured( aSch, *commit, wxS( "Draw Table" ) );
    }
    else
    {
        t.draw->HostTableCancel();
    }

    SchViewerRefresh( aSch );
    json j = stateJson( aSch );
    j["ops"] = ops;
    return j.dump();
}


void SHAREDCOPPER::SchDrawCheck( int aSch )
{
    auto it = g_states.find( aSch );

    if( it == g_states.end() || it->second.tool != TOOL::SHEET_PIN )
        return;

    SCH_TOOL_SET t = SchTools( aSch );
    SCH_ITEM*    pin = t.draw ? t.draw->HostTwoClickItem() : nullptr;

    if( !pin || pin->GetParent() == pinSheet( aSch, it->second ) )
        return;

    t.draw->HostTwoClickCancel();
    nextSheetPin( aSch, it->second, t, true );
}


bool SHAREDCOPPER::SchDrawActive( int aSch )
{
    auto it = g_states.find( aSch );
    return it != g_states.end() && it->second.tool != TOOL::NONE;
}


void SHAREDCOPPER::SchDrawAttach( int aSch )
{
    auto pushed = [aSch]( const json& aOps )
    {
        json& ops = g_states[aSch].ops;
        ops.insert( ops.end(), aOps.begin(), aOps.end() );
    };

    SchTools( aSch ).graphics->HostSetCommits( [aSch, pushed]() { return SchMakeToolCommit( aSch, pushed ); } );
}


void SHAREDCOPPER::SchDrawReset( int aSch )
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

        // (The tool goes on, on the sheet shown now)
        t.graphics->HostStop();

        if( it->second.tool == TOOL::SHAPE )
            startShape( t, it->second.shape );
    }
}
