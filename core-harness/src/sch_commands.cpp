/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the schematic's menu commands (see sch_commands.h). What each does is eeschema's; what is offered follows
 * the menu conditions of SCH_EDIT_TOOL::Init(), SCH_SELECTION_TOOL::Init(), SCH_ALIGN_TOOL::Init(), and
 * EDIT_TABLE_TOOL_BASE::addMenus(). Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_commands.h"
#include "sch_collab.h"
#include "sch_links.h"
#include "sch_selection.h"
#include "sch_tool_state.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <annotate_ops.h>
#include <connection_graph.h>
#include <connectivity/conn_facade.h>
#include <eeschema_settings.h>
#include <increment.h>
#include <pgm_base.h>
#include <project/net_settings.h>
#include <reporter.h>
#include <sch_base_frame.h>
#include <sch_collectors.h>
#include <sch_commit.h>
#include <sch_group.h>
#include <sch_label.h>
#include <sch_line.h>
#include <sch_screen.h>
#include <sch_sheet.h>
#include <sch_symbol.h>
#include <sch_table.h>
#include <sch_tablecell.h>
#include <schematic.h>
#include <settings/settings_manager.h>
#include <tool/actions.h>
#include <tool/tool_manager.h>
#include <tools/ee_graphic_tool.h>
#include <tools/sch_actions.h>
#include <tools/sch_align_tool.h>
#include <tools/sch_drawing_tools.h>
#include <tools/sch_edit_table_tool.h>
#include <tools/sch_edit_tool.h>
#include <tools/sch_line_wire_bus_tool.h>
#include <tools/sch_move_tool.h>
#include <tools/sch_selection_tool.h>
#include <tools/sch_tool_utils.h>
#include <view/view.h>
#include <view/view_controls.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <functional>
#include <limits>
#include <map>
#include <memory>
#include <set>
#include <utility>
#include <vector>

using json = nlohmann::json;
using namespace SHAREDCOPPER;
using namespace SHAREDCOPPER::SCH_TOOL;

namespace
{

struct COMMANDS
{
    json                                   ops = json::array();
    std::vector<std::unique_ptr<SCH_ITEM>> repeat; ///< SCH_EDIT_FRAME's m_items_to_repeat
};

std::map<int, COMMANDS> g_commands;


using RUN = std::function<void( const SCH_TOOL_SET&, const TOOL_EVENT& )>;

struct COMMAND
{
    TOOL_EVENT  event;
    RUN         run;
    const char* message = nullptr; ///< for what the handler stages on the event's commit
};


const std::vector<KICAD_T> TEXT_TYPES = { SCH_LABEL_T,      SCH_DIRECTIVE_LABEL_T, SCH_GLOBAL_LABEL_T,
                                          SCH_HIER_LABEL_T, SCH_TEXT_T,            SCH_TEXTBOX_T };

const std::vector<std::pair<const char*, KICAD_T>> CHANGE_TO = {
    { "toLabel", SCH_LABEL_T },          { "toGlobalLabel", SCH_GLOBAL_LABEL_T },
    { "toHierLabel", SCH_HIER_LABEL_T }, { "toDirectiveLabel", SCH_DIRECTIVE_LABEL_T },
    { "toText", SCH_TEXT_T },            { "toTextBox", SCH_TEXTBOX_T },
};


/// A handler of one of the tools (its class can be a base of the tool's)
template <class TOOL, class CLASS>
RUN handler( TOOL* SCH_TOOL_SET::* aTool, int ( CLASS::*aHandler )( const TOOL_EVENT& ) )
{
    return [=]( const SCH_TOOL_SET& t, const TOOL_EVENT& aEvent )
    {
        ( ( t.*aTool )->*aHandler )( aEvent );
    };
}


COMMAND commandOf( const std::string& aName )
{
    using TOOLS = SCH_TOOL_SET;
    using EDIT = SCH_EDIT_TOOL;
    using ALIGN = SCH_ALIGN_TOOL;
    using SELECT = SCH_SELECTION_TOOL;
    using TABLE = SCH_EDIT_TABLE_TOOL;

    static const std::map<std::string, std::pair<const TOOL_ACTION*, RUN>> commands = {
        { "alignLeft", { &SCH_ACTIONS::alignLeft, handler( &TOOLS::align, &ALIGN::AlignLeft ) } },
        { "alignCenterX", { &SCH_ACTIONS::alignCenterX, handler( &TOOLS::align, &ALIGN::AlignCenterX ) } },
        { "alignRight", { &SCH_ACTIONS::alignRight, handler( &TOOLS::align, &ALIGN::AlignRight ) } },
        { "alignTop", { &SCH_ACTIONS::alignTop, handler( &TOOLS::align, &ALIGN::AlignTop ) } },
        { "alignCenterY", { &SCH_ACTIONS::alignCenterY, handler( &TOOLS::align, &ALIGN::AlignCenterY ) } },
        { "alignBottom", { &SCH_ACTIONS::alignBottom, handler( &TOOLS::align, &ALIGN::AlignBottom ) } },
        { "alignToGrid", { &SCH_ACTIONS::alignToGrid, handler( &TOOLS::move, &SCH_MOVE_TOOL::AlignToGrid ) } },
        { "justifyLeft", { &ACTIONS::leftJustify, handler( &TOOLS::edit, &EDIT::JustifyText ) } },
        { "justifyCenter", { &ACTIONS::centerJustify, handler( &TOOLS::edit, &EDIT::JustifyText ) } },
        { "justifyRight", { &ACTIONS::rightJustify, handler( &TOOLS::edit, &EDIT::JustifyText ) } },
        { "autoplaceFields", { &SCH_ACTIONS::autoplaceFields, handler( &TOOLS::edit, &EDIT::AutoplaceFields ) } },
        { "toLabel", { &SCH_ACTIONS::toLabel, handler( &TOOLS::edit, &EDIT::ChangeTextType ) } },
        { "toGlobalLabel", { &SCH_ACTIONS::toGLabel, handler( &TOOLS::edit, &EDIT::ChangeTextType ) } },
        { "toHierLabel", { &SCH_ACTIONS::toHLabel, handler( &TOOLS::edit, &EDIT::ChangeTextType ) } },
        { "toDirectiveLabel", { &SCH_ACTIONS::toDLabel, handler( &TOOLS::edit, &EDIT::ChangeTextType ) } },
        { "toText", { &SCH_ACTIONS::toText, handler( &TOOLS::edit, &EDIT::ChangeTextType ) } },
        { "toTextBox", { &SCH_ACTIONS::toTextBox, handler( &TOOLS::edit, &EDIT::ChangeTextType ) } },
        { "increment", { &ACTIONS::incrementPrimary, handler( &TOOLS::edit, &EDIT::Increment ) } },
        { "decrement", { &ACTIONS::decrementPrimary, handler( &TOOLS::edit, &EDIT::Increment ) } },
        { "lock", { &SCH_ACTIONS::lock, handler( &TOOLS::edit, &EDIT::Lock ) } },
        { "unlock", { &SCH_ACTIONS::unlock, handler( &TOOLS::edit, &EDIT::Unlock ) } },
        { "cleanupSheetPins", { &SCH_ACTIONS::cleanupSheetPins, handler( &TOOLS::edit, &EDIT::CleanupSheetPins ) } },
        { "addRowAbove", { &ACTIONS::addRowAbove, handler( &TOOLS::table, &TABLE::AddRowAbove ) } },
        { "addRowBelow", { &ACTIONS::addRowBelow, handler( &TOOLS::table, &TABLE::AddRowBelow ) } },
        { "addColBefore", { &ACTIONS::addColBefore, handler( &TOOLS::table, &TABLE::AddColumnBefore ) } },
        { "addColAfter", { &ACTIONS::addColAfter, handler( &TOOLS::table, &TABLE::AddColumnAfter ) } },
        { "deleteRows", { &ACTIONS::deleteRows, handler( &TOOLS::table, &TABLE::DeleteRows ) } },
        { "deleteColumns", { &ACTIONS::deleteColumns, handler( &TOOLS::table, &TABLE::DeleteColumns ) } },
        { "mergeCells", { &ACTIONS::mergeCells, handler( &TOOLS::table, &TABLE::MergeCells ) } },
        { "unmergeCells", { &ACTIONS::unmergeCells, handler( &TOOLS::table, &TABLE::UnmergeCells ) } },
        { "selectConnection", { &SCH_ACTIONS::selectConnection, handler( &TOOLS::sel, &SELECT::SelectConnection ) } },
        { "selectRows", { &ACTIONS::selectRows, handler( &TOOLS::sel, &SELECT::SelectRows ) } },
        { "selectColumns", { &ACTIONS::selectColumns, handler( &TOOLS::sel, &SELECT::SelectColumns ) } },
        { "selectTable", { &ACTIONS::selectTable, handler( &TOOLS::sel, &SELECT::SelectTable ) } },
        { "selectAll", { &ACTIONS::selectAll, handler( &TOOLS::sel, &SELECT::SelectAll ) } },
        { "unselectAll", { &ACTIONS::unselectAll, handler( &TOOLS::sel, &SELECT::UnselectAll ) } },
    };

    auto it = commands.find( aName );

    if( it == commands.end() )
        return {};

    COMMAND command{ it->second.first->MakeEvent(), it->second.second };

    if( aName.starts_with( "justify" ) )
        command.message = "Justify Text";
    else if( aName.starts_with( "to" ) )
        command.message = "Change To";
    else if( aName == "increment" || aName == "decrement" )
        command.message = "Increment";

    return command;
}


json reply( int aSch, json aOps = json::array() )
{
    json j = SchSelectionReplyJson( aSch );
    j["ops"] = std::move( aOps );
    return j;
}


/// Nothing was done: why.
std::string nothingDone( int aSch, const std::string& aMessage )
{
    json j = reply( aSch );
    j["message"] = aMessage;
    return j.dump();
}


/// The one table all the selected cells are in, or null
SCH_TABLE* cellsTable( const SCH_SELECTION& aSelection )
{
    SCH_TABLE* table = nullptr;

    for( const EDA_ITEM* item : aSelection )
    {
        if( item->Type() != SCH_TABLECELL_T || ( table && table != item->GetParent() ) )
            return nullptr;

        table = static_cast<SCH_TABLE*>( item->GetParent() );
    }

    return table;
}


/// AutoPlaceAllSheetPins()
std::string placeSheetPins( int aSch, const SCH_TOOL_SET& t, SCHEMATIC& aSchematic )
{
    const SCH_SELECTION& selection = t.sel->GetSelection();
    SCH_SHEET*           sheet = selection.Size() == 1 ? dynamic_cast<SCH_SHEET*>( selection.Front() ) : nullptr;

    if( !sheet )
        return nothingDone( aSch, "Select one sheet." );

    std::vector<SCH_HIERLABEL*> labels = GetUnplacedSheetPinLabels( *sheet );

    if( labels.empty() )
        return nothingDone( aSch, "All hierarchical labels in this sub-sheet have sheet pins." );

    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    commit->Modify( sheet, aSchematic.CurrentSheet().LastScreen() );
    AutoPlaceSheetPins( sheet, labels );
    SchSelectionSync( aSch );

    json ops = SchPushCaptured( aSch, *commit, wxS( "Auto-place Sheet Pins" ) );
    return reply( aSch, std::move( ops ) ).dump();
}


/// What repeating is for: items that stand by themselves.
bool repeatable( const SCH_ITEM& aItem )
{
    return aItem.IsType( { SCH_SYMBOL_T, SCH_LINE_T, SCH_BUS_WIRE_ENTRY_T, SCH_NO_CONNECT_T, SCH_LABEL_T,
                           SCH_GLOBAL_LABEL_T, SCH_HIER_LABEL_T, SCH_DIRECTIVE_LABEL_T, SCH_TEXT_T, SCH_TEXTBOX_T,
                           SCH_BITMAP_T } );
}


/// SaveCopyForRepeatItem(), AddCopyForRepeatItem()
void keepForRepeat( int aSch, const SCH_ITEM* aItem, bool aAdd )
{
    COMMANDS& c = g_commands[aSch];

    if( !aAdd )
        c.repeat.clear();

    if( !repeatable( *aItem ) )
        return;

    std::unique_ptr<SCH_ITEM> copy( static_cast<SCH_ITEM*>( aItem->Duplicate( IGNORE_PARENT_GROUP ) ) );
    copy->ClearFlags();
    copy->SetParent( nullptr );
    c.repeat.push_back( std::move( copy ) );
}


/// SCH_EDIT_TOOL::RepeatDrawItem(); @a aFollow: of a symbol, which is moved to where it goes
std::string repeatLast( int aSch, const SCH_TOOL_SET& t, SCHEMATIC& aSchematic, bool aFollow, double aX, double aY )
{
    COMMANDS&          c = g_commands[aSch];
    EESCHEMA_SETTINGS* cfg = GetAppSettings<EESCHEMA_SETTINGS>( "eeschema" );

    if( c.repeat.empty() || !cfg )
        return nothingDone( aSch, "Nothing to repeat yet. Draw or place something first." );

    if( c.repeat.front()->Type() == SCH_SYMBOL_T && !aFollow )
    {
        json j = reply( aSch );
        j["follow"] = true;
        return j.dump();
    }

    // (What is made here is kept for the next time)
    std::vector<std::unique_ptr<SCH_ITEM>> source = std::exchange( c.repeat, {} );
    std::unique_ptr<SCH_COMMIT>            commit = SchMakeCaptureCommit( aSch );
    SCH_SCREEN*                            screen = aSchematic.CurrentSheet().LastScreen();
    KIGFX::VIEW*                           view = SchToolManager( aSch )->GetView();
    SCH_SELECTION                          newItems;
    std::string                            message;

    t.sel->ClearSelection( true );

    for( const std::unique_ptr<SCH_ITEM>& item : source )
    {
        SCH_ITEM* newItem = static_cast<SCH_ITEM*>( item->Duplicate( IGNORE_PARENT_GROUP ) );
        newItem->SetParent( screen );

        if( SCH_GROUP* group = t.sel->GetEnteredGroup(); group && newItem->IsGroupableType() )
        {
            commit->Modify( group, screen, RECURSE_MODE::NO_RECURSE );
            group->AddItem( newItem );
        }

        if( SCH_LABEL_BASE* label = dynamic_cast<SCH_LABEL_BASE*>( newItem ) )
        {
            if( !label->IncrementLabel( cfg->m_Drawing.repeat_label_increment ) )
                message = "Label value cannot go below zero";
        }

        if( newItem->Type() == SCH_SYMBOL_T )
        {
            newItem->Move( KiROUND( t.controls->GetCursorPosition( true ) ) - newItem->GetPosition() );
        }
        else
        {
            newItem->Move( VECTOR2I( schIUScale.MilsToIU( cfg->m_Drawing.default_repeat_offset_x ),
                                     schIUScale.MilsToIU( cfg->m_Drawing.default_repeat_offset_y ) ) );
        }

        newItem->SetFlags( IS_NEW );
        SchViewAddToScreen( view, screen, newItem, screen );
        commit->Added( newItem, screen );
        t.sel->AddItemToSel( newItem, true );
        newItems.Add( newItem );
    }

    if( aFollow )
    {
        SCH_SYMBOL* symbol = static_cast<SCH_SYMBOL*>( newItems.Front() );

        if( cfg->m_AnnotatePanel.automatic )
        {
            const SCHEMATIC_SETTINGS& settings = aSchematic.Settings();

            symbol->ClearAnnotation( nullptr, false );
            AnnotateSchematicSymbols( aSchematic, *t.sel, commit.get(), ANNOTATE_SELECTION,
                                      static_cast<ANNOTATE_ORDER_T>( settings.m_AnnotateSortOrder ),
                                      static_cast<ANNOTATE_ALGO_T>( settings.m_AnnotateMethod ), true,
                                      settings.m_AnnotateStartNum, false, false, false, NULL_REPORTER::GetInstance() );

            // (which clears the selection)
            t.sel->ClearSelection( true );
            t.sel->AddItemToSel( symbol, true );
        }

        t.sel->GetSelection().SetReferencePoint( symbol->GetPosition() );

        // (Escape gives this one up: the next time is of the same again)
        c.repeat = std::move( source );
        return SchMoveBeginCommit( aSch, std::move( commit ), aX, aY );
    }

    for( EDA_ITEM* item : newItems )
        keepForRepeat( aSch, static_cast<SCH_ITEM*>( item ), true );

    t.wire->TrimOverLappingWires( commit.get(), &newItems );
    t.wire->AddJunctionsIfNeeded( commit.get(), &newItems );
    aSchematic.CleanUp( commit.get() );
    SchSelectionSync( aSch );

    json ops = SchPushCaptured( aSch, *commit, wxS( "Repeat Item" ) );

    for( EDA_ITEM* item : t.sel->GetSelection() )
        item->ClearFlags( IS_NEW );

    SchViewerRefresh( aSch );
    json j = reply( aSch, std::move( ops ) );

    if( !message.empty() )
        j["message"] = message;

    return j.dump();
}


/// What the clipboard, or a file, gets as text
std::string textOf( int aSch, const SCH_TOOL_SET& t, SCHEMATIC& aSchematic, bool aCsv )
{
    SCH_SELECTION& selection = t.sel->RequestSelection();
    SCH_TABLE*     table = cellsTable( selection );
    std::string    text;

    if( !aCsv )
        text = utf8( GetSelectedItemsAsText( selection ) );
    else if( table )
        text = SCH_EDIT_TABLE_TOOL::TableCSV( *table, aSchematic.CurrentSheet() );

    if( selection.IsHover() )
        t.sel->ClearSelection( true );

    if( text.empty() )
        return nothingDone( aSch, aCsv ? "Select cells of one table." : "The selection has no text to copy." );

    json j = reply( aSch );
    j["text"] = text;
    return j.dump();
}

/// The nets of the selection as SCH_EDITOR_CONTROL::AssignNetclass() names them for a net class: a bus by its prefix.
std::string netPatterns( int aSch, const SCH_TOOL_SET& t, SCHEMATIC& aSchematic )
{
    const SCH_SHEET_PATH& path = aSchematic.CurrentSheet();
    std::set<wxString>    patterns;

    for( EDA_ITEM* item : t.sel->GetSelection() )
    {
        const auto connection = aSchematic.Connectivity().Connection( item->m_Uuid, path.PathRef() );

        if( !connection )
            continue;

        wxString name = connection->Name(), prefix;

        if( connection->IsBus() )
        {
            if( NET_SETTINGS::ParseBusVector( name, &prefix, nullptr ) )
                name = prefix + wxS( "*" );
            else if( NET_SETTINGS::ParseBusGroup( name, &prefix, nullptr ) )
                name = prefix + wxS( ".*" );
        }
        else if( !connection->Driver() || CONNECTION_SUBGRAPH::GetDriverPriority( connection->Driver() )
                                                  < CONNECTION_SUBGRAPH::PRIORITY::SHEET_PIN )
        {
            return nothingDone( aSch, "All selected nets need a label before they can have a net class." );
        }

        patterns.insert( name );
    }

    if( patterns.empty() )
        return nothingDone( aSch, "Select a wire, a label, or a pin on a net." );

    json j = reply( aSch );
    j["patterns"] = json::array();

    for( const wxString& pattern : patterns )
        j["patterns"].push_back( utf8( pattern ) );

    return j.dump();
}


/// What can be unfolded from a bus: [{"net", "label"}, {"label", "members": [{"net", "label"}]}]
json busMembers( const SCH_LINE& aBus )
{
    auto entry = []( const wxString& aName )
    {
        return json{ { "net", utf8( aName ) }, { "label", utf8( SCH_CONNECTION::PrintBusForUI( aName ) ) } };
    };

    json members = json::array();

    for( const SCH_LINE_WIRE_BUS_TOOL::BUS_MEMBER& member : SCH_LINE_WIRE_BUS_TOOL::BusMembers( aBus ) )
    {
        json j = entry( member.name );

        if( member.bus )
        {
            j.erase( "net" );
            j["members"] = json::array();

            for( const wxString& name : member.members )
                j["members"].push_back( entry( name ) );
        }

        members.push_back( j );
    }

    return members;
}

} // namespace


void SHAREDCOPPER::SchCommandsAttach( int aSch )
{
    const SCH_TOOL_SET t = SchTools( aSch );

    auto pushed = [aSch]( const json& aOps )
    {
        json& ops = g_commands[aSch].ops;
        ops.insert( ops.end(), aOps.begin(), aOps.end() );
    };
    auto commits = [aSch, pushed]()
    {
        return SchMakeToolCommit( aSch, pushed );
    };
    auto repeat = [aSch]( const SCH_ITEM* aItem, bool aAdd )
    {
        keepForRepeat( aSch, aItem, aAdd );
    };

    t.edit->HostSetCommits( commits );
    t.move->HostSetCommits( commits );
    t.align->HostSetCommits( commits );
    t.table->HostSetCommits( commits );

    t.move->HostSetRepeat( repeat );
    t.wire->HostSetRepeat( repeat );
    t.draw->HostSetRepeat( repeat );
}


void SHAREDCOPPER::SchCommandsForget( int aSch )
{
    g_commands.erase( aSch );
}


std::string SHAREDCOPPER::SchCommand( int aSch, const std::string& aJson )
{
    const SCH_TOOL_SET t = SchTools( aSch );
    SCHEMATIC*         sch = GetSchematic( aSch );
    const json         in = json::parse( aJson, nullptr, false );

    if( !t.sel || !sch )
        return R"({"ok":false,"error":"the schematic's tools need its viewer","ops":[]})";

    if( !in.is_object() || t.move->HostInProgress() )
        return R"({"ok":false,"error":"finish the current move first","ops":[]})";

    const std::string name = in.value( "command", "" );
    const double      x = in.value( "x", 0.0 ), y = in.value( "y", 0.0 );

    t.controls->ForceCursorPosition( false );
    t.state->PointAt( x, y );

    if( name == "repeat" || name == "repeatSymbol" )
        return repeatLast( aSch, t, *sch, name == "repeatSymbol", x, y );

    if( name == "placeSheetPins" )
        return placeSheetPins( aSch, t, *sch );

    if( name == "copyAsText" || name == "exportTableCsv" )
        return textOf( aSch, t, *sch, name == "exportTableCsv" );

    if( name == "netPatterns" )
        return netPatterns( aSch, t, *sch );

    if( name == "datasheet" )
    {
        // (Of the symbol under the pointer when none is selected)
        const SCH_SELECTION& selection = t.sel->RequestSelection( { SCH_SYMBOL_T } );
        const SCH_SYMBOL*    symbol = selection.Empty() ? nullptr : static_cast<SCH_SYMBOL*>( selection.Front() );
        const json           link = symbol ? SchDatasheet( *sch, *symbol ) : json();

        if( selection.IsHover() )
            t.sel->ClearSelection( true );

        if( !symbol )
            return nothingDone( aSch, "Select a symbol to open its datasheet." );

        json j = reply( aSch );
        j["link"] = link;
        return j.dump();
    }

    if( name == "linkFile" )
    {
        const SCH_SELECTION& selection = t.sel->GetSelection();
        json                 j = reply( aSch );
        j["file"] = SchLinkFile( *sch, selection.Empty() ? nullptr : static_cast<SCH_ITEM*>( selection.Front() ),
                                 in.value( "name", "" ) );
        return j.dump();
    }

    COMMAND command = commandOf( name );

    if( !command.run )
        return json{ { "ok", false }, { "error", "no such command: " + name }, { "ops", json::array() } }.dump();

    COMMANDS&                   c = g_commands[aSch];
    std::unique_ptr<SCH_COMMIT> commit;
    c.ops = json::array();
    t.edit->HostTakeMessage();

    if( command.message )
    {
        commit = SchMakeToolCommit( aSch, [&c]( const json& aOps )
                                    {
                                        c.ops.insert( c.ops.end(), aOps.begin(), aOps.end() );
                                    } );
        command.event.SetCommit( commit.get() );
    }

    command.run( t, command.event );

    const bool hover = t.sel->GetSelection().IsHover();

    if( commit && !commit->Empty() )
        commit->Push( wxString::FromUTF8( command.message ) );

    // (What was taken because it was under the pointer: an edit drops it, a selection starts from it)
    if( hover && !name.starts_with( "select" ) )
        t.sel->ClearSelection( true );

    t.sel->GetSelection().SetIsHover( false );
    SchViewerRefresh( aSch );

    json j = reply( aSch, std::exchange( c.ops, json::array() ) );

    if( const wxString message = t.edit->HostTakeMessage(); !message.IsEmpty() )
        j["message"] = utf8( message );

    return j.dump();
}


void SHAREDCOPPER::SchCommandsOffered( int aSch, json& aActions )
{
    const SCH_TOOL_SET t = SchTools( aSch );

    if( !t.sel )
        return;

    const SCH_SELECTION&     selection = t.sel->GetSelection();
    const int                size = selection.Size();
    const STRING_INCREMENTER incrementer;
    json                     offered = json::array();
    std::string              justify;
    int                      movable = 0;
    bool                     fields = false, locked = false, unlocked = false, numbered = size > 0;
    std::set<int>            justified;
    std::set<KICAD_T>        types;

    auto offer = [&]( std::initializer_list<const char*> aNames )
    {
        for( const char* name : aNames )
            offered.push_back( name );
    };

    for( EDA_ITEM* edaItem : selection )
    {
        SCH_ITEM* item = static_cast<SCH_ITEM*>( edaItem );
        EDA_TEXT* text = dynamic_cast<EDA_TEXT*>( item );
        types.insert( item->Type() );

        if( item->Type() != SCH_TABLECELL_T && item->IsType( SCH_COLLECTOR::MovableItems )
            && !( item->GetParent() && item->GetParent()->IsSelected() ) )
        {
            movable++;
        }

        if( const SCH_LABEL_BASE* label = dynamic_cast<const SCH_LABEL_BASE*>( item ) )
            fields = fields || !label->GetFields().empty();
        else if( item->IsType( { SCH_SYMBOL_T, SCH_SHEET_T } ) )
            fields = true;

        if( !item->IsType( { SCH_PIN_T, SCH_FIELD_T, SCH_SHEET_PIN_T, SCH_TABLECELL_T } ) )
            ( item->IsLocked() ? locked : unlocked ) = true;

        if( item->IsType( { SCH_FIELD_T, SCH_TEXT_T, SCH_TEXTBOX_T } )
            || ( item->Type() == SCH_LABEL_T && text->GetTextAngle() == ANGLE_HORIZONTAL ) )
        {
            justified.insert( text->GetHorizJustify() );
        }

        numbered = numbered && item->IsType( { SCH_LABEL_T, SCH_GLOBAL_LABEL_T, SCH_HIER_LABEL_T, SCH_TEXT_T } )
                   && incrementer.Increment( text->GetText(), 1, 0 ).has_value();
    }

    if( movable > 1 )
        offer( { "alignLeft", "alignCenterX", "alignRight", "alignTop", "alignCenterY", "alignBottom" } );

    if( movable > 0 )
        offer( { "alignToGrid" } );

    if( !justified.empty() )
        offer( { "justifyLeft", "justifyCenter", "justifyRight" } );

    if( justified.size() == 1 )
    {
        justify = *justified.begin() == GR_TEXT_H_ALIGN_LEFT    ? "left"
                  : *justified.begin() == GR_TEXT_H_ALIGN_RIGHT ? "right"
                                                                : "center";
    }

    if( fields )
        offer( { "autoplaceFields" } );

    if( size > 0 && selection.OnlyContains( TEXT_TYPES ) )
    {
        for( const auto& [name, type] : CHANGE_TO )
        {
            if( types.size() > 1 || !types.contains( type ) )
                offer( { name } );
        }
    }

    if( numbered && types.size() == 1 )
        offer( { "increment", "decrement" } );

    if( unlocked )
        offer( { "lock" } );

    if( locked )
        offer( { "unlock" } );

    if( const SCH_SHEET* sheet = size == 1 ? dynamic_cast<const SCH_SHEET*>( selection.Front() ) : nullptr )
    {
        if( !GetUnplacedSheetPinLabels( *sheet ).empty() )
            offer( { "placeSheetPins", "placeSheetPin" } );

        if( sheet->HasUndefinedPins() )
            offer( { "cleanupSheetPins" } );
    }

    if( cellsTable( selection ) )
    {
        offer( { "addRowAbove", "addRowBelow", "addColBefore", "addColAfter", "deleteRows", "deleteColumns", "selectRows",
                 "selectColumns", "selectTable", "exportTableCsv" } );

        int  colMin = std::numeric_limits<int>::max(), rowMin = colMin, colMax = 0, rowMax = 0, area = 0;
        bool merged = false;

        for( EDA_ITEM* item : selection )
        {
            const SCH_TABLECELL* cell = static_cast<const SCH_TABLECELL*>( item );
            colMin = std::min( colMin, cell->GetColumn() );
            colMax = std::max( colMax, cell->GetColumn() + cell->GetColSpan() );
            rowMin = std::min( rowMin, cell->GetRow() );
            rowMax = std::max( rowMax, cell->GetRow() + cell->GetRowSpan() );
            area += cell->GetColSpan() * cell->GetRowSpan();
            merged = merged || cell->GetColSpan() > 1 || cell->GetRowSpan() > 1;
        }

        aActions["cells"] = { { "rows", rowMax - rowMin }, { "cols", colMax - colMin } };

        if( size > 1 && area == ( colMax - colMin ) * ( rowMax - rowMin ) )
            offer( { "mergeCells" } );

        if( merged )
            offer( { "unmergeCells" } );
    }

    if( size > 0 && selection.OnlyContains( { SCH_LINE_T } ) )
        offer( { "break", "slice" } );

    SCHEMATIC* sch = GetSchematic( aSch );

    if( const SCH_LINE* line = size == 1 ? dynamic_cast<const SCH_LINE*>( selection.Front() ) : nullptr )
    {
        if( json members = line->IsBus() ? busMembers( *line ) : json(); !members.empty() )
            aActions["unfold"] = std::move( members );
    }

    if( size == 1 )
        aActions["links"] = SchLinksOf( *sch, *static_cast<const SCH_ITEM*>( selection.Front() ) );

    if( const SCH_SYMBOL* symbol = size == 1 ? dynamic_cast<const SCH_SYMBOL*>( selection.Front() ) : nullptr )
        aActions["datasheet"] = SchDatasheet( *sch, *symbol )["label"] != "";

    if( std::any_of( selection.begin(), selection.end(),
                     [&]( EDA_ITEM* aItem )
                     {
                         return sch->Connectivity().Connection( aItem->m_Uuid, sch->CurrentSheet().PathRef() );
                     } ) )
    {
        offer( { "assignNetClass" } );
    }

    if( std::any_of( selection.begin(), selection.end(),
                     []( EDA_ITEM* aItem )
                     {
                         return aItem->IsType( { SCH_NO_CONNECT_T, SCH_SYMBOL_T, SCH_PIN_T, SCH_LINE_T,
                                                 SCH_BUS_WIRE_ENTRY_T, SCH_BUS_BUS_ENTRY_T, SCH_LABEL_T, SCH_HIER_LABEL_T,
                                                 SCH_GLOBAL_LABEL_T, SCH_SHEET_PIN_T, SCH_DIRECTIVE_LABEL_T,
                                                 SCH_JUNCTION_T, SCH_SHAPE_T } );
                     } ) )
    {
        offer( { "selectConnection" } );
    }

    if( size > 0 && !GetSelectedItemsAsText( selection ).IsEmpty() )
        offer( { "copyAsText" } );

    if( auto it = g_commands.find( aSch ); it != g_commands.end() && !it->second.repeat.empty() )
        offer( { "repeat" } );

    aActions["commands"] = offered;
    aActions["justify"] = justify;
}
