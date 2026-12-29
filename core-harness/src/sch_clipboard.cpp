/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper schematic clipboard (see sch_clipboard.h): SCH_EDITOR_CONTROL's Copy, Cut, Paste and
 * Duplicate through SCH_PASTE_OPS (KiCad patch 0055) with this core as the editor: the schematic's
 * current sheet, eeschema's settings, the selection tool and the move tool of sch_selection.h, the
 * schematic viewer's view. Derived from KiCad sources (Copyright The KiCad Developers,
 * GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_clipboard.h"
#include "sch_collab.h"
#include "sch_design_blocks.h"
#include "sch_drawing.h"
#include "sch_selection.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <annotate_ops.h>
#include <dialogs/dialog_paste_special.h>
#include <eeschema_settings.h>
#include <lib_id.h>
#include <pgm_base.h>
#include <reporter.h>
#include <sch_base_frame.h>
#include <sch_commit.h>
#include <sch_group.h>
#include <sch_screen.h>
#include <sch_sheet.h>
#include <sch_sheet_path.h>
#include <schematic.h>
#include <settings/settings_manager.h>
#include <tool/actions.h>
#include <tool/tool_manager.h>
#include <tools/sch_edit_tool.h>
#include <tools/sch_paste_ops.h>
#include <tools/sch_selection_tool.h>
#include <tools/sch_tool_utils.h>
#include <view/view_controls.h>

#include <wx/filename.h>

#include <nlohmann/json.hpp>

#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <vector>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


EESCHEMA_SETTINGS* settings()
{
    return GetAppSettings<EESCHEMA_SETTINGS>( "eeschema" );
}


/// What SCH_EDITOR_CONTROL keeps between a copy and a paste, per schematic
struct CLIPBOARD
{
    /// m_supplementaryClipboard: the copied sheets' screens, by file name
    std::map<wxString, SCH_SCREEN*> supplementary;

    /// The copied sheets' files as they were when copied ({"<path>": base64}), for a paste after
    /// the sheet (and its file) went: the core's "load the sheet from its file"
    json files = json::object();

    /// m_duplicateClipboard, m_duplicateIsHoverSelection
    std::string duplicate;
    bool        duplicateIsHover = false;
};

std::map<int, CLIPBOARD> g_clipboards;


/// doCopy(): the selection as the clipboard holds it, or "" with nothing to copy.
std::string doCopy( int aSch, const SHAREDCOPPER::SCH_TOOL_SET& t, double aX, double aY, bool aDuplicate )
{
    SCHEMATIC* sch = SHAREDCOPPER::GetSchematic( aSch );

    // RequestSelection() takes the item under the pointer when nothing is selected
    t.controls->SetCursorPosition( VECTOR2D( aX / 100.0, aY / 100.0 ), false );

    SCH_SELECTION& selection = t.sel->RequestSelection();

    if( selection.Empty() )
        return "";

    CLIPBOARD& clip = g_clipboards[aSch];

    if( aDuplicate )
        clip.duplicateIsHover = selection.IsHover();

    json files = json::object();

    for( EDA_ITEM* item : selection.GetItems() )
    {
        if( item->Type() == SCH_SHEET_T )
        {
            json sheetFiles = json::parse( SHAREDCOPPER::SchSheetFiles( aSch, static_cast<SCH_SHEET*>( item ) ) );

            for( const auto& [path, text] : sheetFiles.items() )
                files[path] = text;
        }
    }

    std::string text = SCH_PASTE_OPS::FormatSelection( selection, *sch, clip.supplementary );

    if( !aDuplicate )
        clip.files = files;

    if( selection.IsHover() )
        t.sel->ClearSelection( true );

    return text;
}


/// A design block to place
struct BLOCK_PLACE
{
    SHAREDCOPPER::DESIGN_BLOCK_REF ref;
    bool                           group = false;
};


/// Where a design block is held: designBlockAnchor() of sch_drawing_tools.cpp. A connection point keeps the pins on
/// grid; the topmost, then leftmost one is the same on every placement.
std::optional<VECTOR2I> blockAnchor( const std::vector<SCH_ITEM*>& aItems )
{
    std::optional<VECTOR2I> connection;
    std::optional<VECTOR2I> position;

    auto keep = []( std::optional<VECTOR2I>& aBest, const VECTOR2I& aPoint )
    {
        if( !aBest || aPoint.y < aBest->y || ( aPoint.y == aBest->y && aPoint.x < aBest->x ) )
            aBest = aPoint;
    };

    for( SCH_ITEM* item : aItems )
    {
        if( item->Type() == SCH_GROUP_T )
            continue;

        for( const VECTOR2I& point : item->GetConnectionPoints() )
            keep( connection, point );

        keep( position, item->GetPosition() );
    }

    return connection ? connection : position;
}


/// SCH_DRAWING_TOOLS::ImportSheet() with what it loaded: as one group if asked, held by its anchor
void takeBlock( SCHEMATIC& aSch, const SHAREDCOPPER::SCH_TOOL_SET& t, KIGFX::VIEW* aView, const BLOCK_PLACE& aBlock,
                SCH_COMMIT& aCommit )
{
    SCH_SCREEN*            screen = aSch.CurrentSheet().LastScreen();
    std::vector<SCH_ITEM*> top;

    for( EDA_ITEM* item : t.sel->GetSelection() )
        top.push_back( static_cast<SCH_ITEM*>( item ) );

    if( aBlock.group && !top.empty() )
    {
        const LIB_ID link( wxString::FromUTF8( aBlock.ref.lib ), wxString::FromUTF8( aBlock.ref.name ) );
        SCH_GROUP*   group = new SCH_GROUP( screen );

        group->SetName( UniqueGroupName( screen, link.GetUniStringLibItemName() ) );
        group->SetDesignBlockLibId( link );
        t.sel->ClearSelection( true );

        for( SCH_ITEM* item : top )
        {
            group->AddItem( item );

            // (as the members of a pasted group: they are drawn with it as it moves)
            aView->SetVisible( item );
            aView->AddToPreview( item, false );
        }

        group->SetFlags( IS_NEW | IS_PASTED | IS_MOVING );
        SchViewAddToScreen( aView, screen, group, screen );
        aCommit.Added( group, screen );
        t.sel->AddItemToSel( group );
    }

    if( std::optional<VECTOR2I> anchor = blockAnchor( FlattenGroups( EDA_ITEMS( top.begin(), top.end() ) ) ) )
        t.sel->GetSelection().SetReferencePoint( *anchor );
}


/// Paste(): the content loaded, then the move of what was pasted.
std::string doPaste( int aSch, const SHAREDCOPPER::SCH_TOOL_SET& t, const std::string& aContent, bool aDuplicate,
                     double aX, double aY, const std::optional<PASTE_MODE>& aMode, const BLOCK_PLACE* aBlock = nullptr,
                     const std::function<VECTOR2I()>& aHeldAt = nullptr )
{
    SCHEMATIC*         sch = SHAREDCOPPER::GetSchematic( aSch );
    EESCHEMA_SETTINGS* cfg = settings();
    CLIPBOARD&         clip = g_clipboards[aSch];

    if( aContent.empty() )
        return R"({"ok":false,"error":"nothing to paste","ops":[]})";

    SHAREDCOPPER::SchMoveCancel( aSch );
    SHAREDCOPPER::SchDrawTool( aSch, "" );
    t.controls->ForceCursorPosition( false ); // (a drawing tool may have left the cursor held where it ended)
    t.controls->SetCursorPosition( VECTOR2D( aX / 100.0, aY / 100.0 ), false );

    // The copied sheets' screens that are still in the hierarchy (a sheet cut since has given its
    // screen up; its file comes from the copy instead)
    std::map<wxString, SCH_SCREEN*> supplementary;
    SCH_SCREENS                     screens( sch->Root() );

    for( const auto& [name, screen] : clip.supplementary )
    {
        for( SCH_SCREEN* s = screens.GetFirst(); s; s = screens.GetNext() )
        {
            if( s == screen )
                supplementary[name] = screen;
        }
    }

    std::vector<std::string> messages;
    KIGFX::VIEW*             view = SHAREDCOPPER::SchToolManager( aSch )->GetView();
    std::string              files = clip.files.dump();

    SCH_PASTE_HOST host;
    host.annotateAutomatic = cfg && cfg->m_AnnotatePanel.automatic;
    host.addToScreen = [&]( SCH_ITEM* aItem, SCH_SCREEN* aScreen )
                       {
                           SchViewAddToScreen( view, sch->CurrentSheet().LastScreen(), aItem, aScreen );
                       };
    host.loadSheetFromFile = [&]( SCH_SHEET* aSheet, SCH_SHEET_PATH* aParent, const wxString& aFileName )
                             {
                                 // The sheet's file as it was copied here (the project's files are
                                 // the collaborative document's, never a disk's)
                                 return SHAREDCOPPER::SchAttachSheetFile( aSch, aSheet, aParent->LastScreen(), files );
                             };
    host.initSheet = [&]( SCH_SHEET* aSheet, const wxString& aFileName )
                     {
                         // A new, empty file next to the sheet it is pasted into (eeschema names it as
                         // the sheet does; its screens keep absolute file names)
                         wxFileName fn( aFileName );

                         if( fn.IsRelative() )
                             fn.MakeAbsolute( wxFileName( sch->CurrentSheet().LastScreen()->GetFileName() ).GetPath() );

                         InitSheetScreen( *sch, sch->CurrentSheet().LastScreen(), cfg, aSheet, fn.GetFullPath() );
                     };
    host.annotateSelection =
            [&]( SCH_COMMIT* aCommit )
            {
                SCHEMATIC_SETTINGS& s = sch->Settings();

                AnnotateSchematicSymbols( *sch, *t.sel, aCommit, ANNOTATE_SELECTION,
                                          static_cast<ANNOTATE_ORDER_T>( s.m_AnnotateSortOrder ),
                                          static_cast<ANNOTATE_ALGO_T>( s.m_AnnotateMethod ), true,
                                          s.m_AnnotateStartNum, false, false, false, NULL_REPORTER::GetInstance() );
            };
    host.displayError = [&]( const wxString& aMessage )
                        {
                            messages.push_back( utf8( aMessage ) );
                        };
    host.confirm = []( const wxString& )
                   {
                       return true;
                   };

    if( aMode )
    {
        host.pasteSpecial = [&]( PASTE_MODE& aChosen )
                            {
                                aChosen = *aMode;
                                return true;
                            };
    }

    host.clearSelection = [&]()
                          {
                              t.sel->ClearSelection( true );
                          };
    host.selectItems = [&]( EDA_ITEMS* aItems )
                       {
                           t.sel->AddItemsToSel( aItems, true );
                       };

    std::unique_ptr<SCH_COMMIT> commit = SHAREDCOPPER::SchMakeCaptureCommit( aSch );
    SCH_PASTE_OPS               paste( SHAREDCOPPER::SchToolManager( aSch ), *sch, std::move( host ) );
    bool                        sheetsPasted = false;
    VECTOR2I                    eventPos( KiROUND( aX / 100.0 ), KiROUND( aY / 100.0 ) );

    if( !paste.Load( aContent, aDuplicate, eventPos, clip.duplicateIsHover, supplementary, *commit, sheetsPasted ) )
    {
        commit->Revert();
        SHAREDCOPPER::SchViewerAfterEdit( aSch, {} );

        json j = json::parse( SHAREDCOPPER::SchSelectionReply( aSch ) );
        j["ok"] = false;
        j["error"] = messages.empty() ? std::string( "nothing to paste" ) : messages.front();
        j["ops"] = json::array();
        return j.dump();
    }

    if( aBlock )
        takeBlock( *sch, t, view, *aBlock, *commit );

    if( aHeldAt )
        t.sel->GetSelection().SetReferencePoint( aHeldAt() );

    json j = json::parse( SHAREDCOPPER::SchMoveBeginCommit( aSch, std::move( commit ), aX, aY ) );

    if( !messages.empty() )
        j["messages"] = messages;

    if( sheetsPasted )
        j["sheetsPasted"] = true;

    return j.dump();
}

} // namespace


std::string SHAREDCOPPER::SchClipboardCopy( int aSch, double aX, double aY )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.sel )
        return R"({"ok":false,"error":"the schematic's tools need its viewer"})";

    std::string text = doCopy( aSch, t, aX, aY, false );

    if( text.empty() )
        return R"({"ok":false,"error":"nothing to copy"})";

    json j = json::parse( SchSelectionReply( aSch ) );
    j["text"] = text;
    return j.dump();
}


std::string SHAREDCOPPER::SchClipboardCut( int aSch, double aX, double aY )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.sel )
        return R"({"ok":false,"error":"the schematic's tools need its viewer","ops":[]})";

    std::string text = doCopy( aSch, t, aX, aY, false );

    if( text.empty() )
        return R"({"ok":false,"error":"nothing to cut","ops":[]})";

    // Cut(): doCopy() then ACTIONS::doDelete (of the selection, or again of the item under the pointer)
    json j = json::parse( SchEditDeleteSelection( aSch, aX, aY ) );
    j["text"] = text;
    return j.dump();
}


std::string SHAREDCOPPER::SchClipboardPaste( int aSch, const std::string& aText, double aX, double aY,
                                             const std::string& aAnnotations )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.sel || !t.move )
        return R"({"ok":false,"error":"the schematic's tools need its viewer","ops":[]})";

    std::optional<PASTE_MODE> mode;

    if( aAnnotations == "unique" )
        mode = PASTE_MODE::UNIQUE_ANNOTATIONS;
    else if( aAnnotations == "keep" )
        mode = PASTE_MODE::KEEP_ANNOTATIONS;
    else if( aAnnotations == "remove" )
        mode = PASTE_MODE::REMOVE_ANNOTATIONS;

    return doPaste( aSch, t, aText, false, aX, aY, mode );
}


std::string SHAREDCOPPER::SchGraphicsPlace( int aSch, const std::string& aText, double aX, double aY, bool aByOrigin )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.sel || !t.move )
        return R"({"ok":false,"error":"the schematic's tools need its viewer","ops":[]})";

    // (The move takes the items from their reference point to the cursor: held by the cursor, they stay)
    return doPaste( aSch, t, aText, false, aX, aY, std::nullopt, nullptr,
                    [&]() -> VECTOR2I { return aByOrigin ? VECTOR2D() : t.controls->GetCursorPosition( true ); } );
}


std::string SHAREDCOPPER::SchClipboardDuplicate( int aSch, double aX, double aY )
{
    SCH_TOOL_SET t = SchTools( aSch );

    if( !t.sel || !t.move )
        return R"({"ok":false,"error":"the schematic's tools need its viewer","ops":[]})";

    // Duplicate(): doCopy( true ) into the duplicate clipboard, then Paste() of it
    std::string text = doCopy( aSch, t, aX, aY, true );

    if( text.empty() )
        return R"({"ok":false,"error":"nothing to duplicate","ops":[]})";

    g_clipboards[aSch].duplicate = text;
    return doPaste( aSch, t, text, true, aX, aY, std::nullopt );
}


std::string SHAREDCOPPER::SchBlockPlace( int aSch, const std::string& aJson, double aX, double aY )
{
    SCH_TOOL_SET t = SchTools( aSch );
    const json   in = json::parse( aJson, nullptr, false );
    BLOCK_PLACE  block;
    std::string  text, err;

    if( !t.sel || !t.move )
        return R"({"ok":false,"error":"the schematic's tools need its viewer","ops":[]})";

    if( !ParseDesignBlockRef( in, &block.ref ) )
        err = "no design block";
    else if( SchBlockContent( aSch, block.ref, &text, nullptr, &err ) )
        err.clear();

    if( !err.empty() )
        return json{ { "ok", false }, { "error", err }, { "ops", json::array() } }.dump();

    block.group = in.value( "group", false );

    const std::optional<PASTE_MODE> mode =
            in.value( "keepAnnotations", false ) ? std::optional( PASTE_MODE::KEEP_ANNOTATIONS ) : std::nullopt;

    return doPaste( aSch, t, text, false, aX, aY, mode, &block );
}


void SHAREDCOPPER::SchClipboardForget( int aSch )
{
    g_clipboards.erase( aSch );
}
