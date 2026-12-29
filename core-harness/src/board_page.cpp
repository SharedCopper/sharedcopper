/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a board's page (board_page.h): BOARD_EDITOR_CONTROL::PageSettings().
 */

#include "board_page.h"
#include "board_setup.h"
#include "collab.h"
#include "harness.h"

#include <base_units.h>
#include <board.h>
#include <eda_text.h>
#include <page_info.h>
#include <project.h>
#include <project/project_file.h>
#include <title_block.h>

#include <wx/filename.h>

using json = nlohmann::json;


SHAREDCOPPER::DRAWING_SHEET SHAREDCOPPER::BoardDrawingSheet( BOARD& aBoard )
{
    PROJECT* project = aBoard.GetProject();
    return { &aBoard, project, project ? project->GetProjectFile().m_BoardDrawingSheetFile : wxString(),
             aBoard.GetEmbeddedFiles() };
}


json SHAREDCOPPER::BoardPageJson( BOARD& aBoard )
{
    json state = PageJson( aBoard.GetPageSettings(), aBoard.GetTitleBlock() );
    state["drawing_sheet"] = std::string( BoardDrawingSheet( aBoard ).name.utf8_str() );
    return state;
}


json SHAREDCOPPER::BoardPageDefault()
{
    json state = PageJson( PAGE_INFO( PAGE_SIZE_TYPE::A4 ), TITLE_BLOCK() );
    state["drawing_sheet"] = "";
    return state;
}


bool SHAREDCOPPER::BoardPageSet( BOARD& aBoard, const json& aState )
{
    const json before = BoardPageJson( aBoard );

    PAGE_INFO   page = aBoard.GetPageSettings();
    TITLE_BLOCK title = aBoard.GetTitleBlock();
    PageSet( page, title, aState );
    aBoard.SetPageSettings( page );
    aBoard.SetTitleBlock( title );

    if( aBoard.GetProject() && aState.contains( "drawing_sheet" ) && aState["drawing_sheet"].is_string() )
    {
        aBoard.GetProject()->GetProjectFile().m_BoardDrawingSheetFile =
                wxString::FromUTF8( aState["drawing_sheet"].get<std::string>() );
    }

    if( before == BoardPageJson( aBoard ) )
        return false;

    // The board's texts can show the title block's (BOARD_EDITOR_CONTROL::PageSettings())
    for( BOARD_ITEM* item : aBoard.GetItemSet() )
    {
        EDA_TEXT* text = dynamic_cast<EDA_TEXT*>( item );

        if( text && text->HasTextVars() )
        {
            text->ClearRenderCache();
            text->ClearBoundingBoxCache();
        }
    }

    return true;
}


std::string SHAREDCOPPER::BoardPageCheck( const json& aState, std::string* aInvalid )
{
    if( !aState.contains( "drawing_sheet" ) || !aState["drawing_sheet"].is_string() )
    {
        *aInvalid = "/drawing_sheet";
        return "The drawing sheet must be a file name.";
    }

    return PageCheck( aState, MAX_PAGE_SIZE_PCBNEW_MILS, "", aInvalid );
}


std::string SHAREDCOPPER::BoardPageSettings( int aBoard )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !board->GetProject() )
        return R"({"ok":false,"error":"the board has no project"})";

    json out = PageChoices( BoardDrawingSheet( *board ), MAX_PAGE_SIZE_PCBNEW_MILS );
    out["ok"] = true;
    out["state"] = BoardPageJson( *board );
    return out.dump();
}


std::string SHAREDCOPPER::BoardPageApply( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board || !board->GetProject() || !in.is_object() )
        return R"({"ok":false,"error":"the board has no project","ops":[]})";

    json       ops = json::array();
    const json files = BoardPieceJson( *board, BOARD_EMBEDDED_FILES_KIID );

    if( in.contains( "embed" ) && in["embed"].is_object() )
    {
        json added = json::parse( BoardEmbeddedFileAdd( aBoard, in["embed"].dump() ) );

        if( !added.value( "ok", false ) )
            return added.dump();

        ops = added["ops"];
    }

    json set = { { "kiid", BOARD_PAGE_KIID }, { "changes", in.value( "changes", json::object() ) } };
    json out = json::parse( BoardProjectPieceSet( aBoard, set.dump() ) );

    if( !out.value( "ok", false ) )
    {
        BoardPieceSet( *board, BOARD_EMBEDDED_FILES_KIID, files );
        return out.dump();
    }

    for( const json& op : out["ops"] )
        ops.push_back( op );

    out["ops"] = ops;
    return out.dump();
}


std::string SHAREDCOPPER::BoardPagePreview( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board || !in.is_object() )
        return R"({"ok":false,"error":"no board"})";

    PAGE_INFO   page = board->GetPageSettings();
    TITLE_BLOCK title = board->GetTitleBlock();
    PageSet( page, title, in.value( "state", json::object() ) );

    PAGE_PREVIEW preview;
    preview.sheet = BoardDrawingSheet( *board );
    preview.sheet.name = wxString::FromUTF8( in.value( "drawing_sheet", std::string() ) );
    preview.page = &page;
    preview.title = &title;
    preview.fileName = wxFileName( board->GetFileName() ).GetFullName();

    // (the schematic's units: in nanometres a large page passes what the plotter's whole numbers hold)
    preview.iuPerMil = schIUScale.IU_PER_MILS;

    const std::string layout = in.value( "layout", std::string() );

    if( !layout.empty() )
        preview.layout = &layout;

    preview.asFile = in.value( "file", false );
    return PagePreview( preview ).dump();
}
