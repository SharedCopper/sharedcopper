/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a schematic's pages (sch_page.h): DIALOG_EESCHEMA_PAGE_SETTINGS.
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_page.h"
#include "sch_collab.h"
#include "sch_setup.h"
#include "schematic.h"

#include <base_units.h>
#include <page_info.h>
#include <project.h>
#include <sch_screen.h>
#include <sch_sheet.h>
#include <sch_sheet_path.h>
#include <schematic.h>
#include <schematic_settings.h>
#include <title_block.h>
#include <schematic_text_var_adapter.h>

#include <optional>

#include <wx/filename.h>

using json = nlohmann::json;

namespace
{
std::string utf8( const wxString& aText )
{
    return std::string( aText.utf8_str() );
}


std::string errorReply( const std::string& aError )
{
    return json{ { "ok", false }, { "error", aError }, { "ops", json::array() } }.dump();
}


std::optional<SCH_SHEET_PATH> sheetAt( SCHEMATIC& aSch, const std::string& aPath )
{
    for( const SCH_SHEET_PATH& path : aSch.BuildSheetListSortedByPageNumbers() )
    {
        if( utf8( path.Path().AsString() ) == aPath )
            return path;
    }

    return std::nullopt;
}

} // namespace


SHAREDCOPPER::DRAWING_SHEET SHAREDCOPPER::SchDrawingSheet( SCHEMATIC& aSch )
{
    return { &aSch, &aSch.Project(), aSch.Settings().m_SchDrawingSheetFileName, aSch.GetEmbeddedFiles() };
}


json SHAREDCOPPER::SchPageJson( SCHEMATIC& aSch )
{
    json sheets = json::object();

    for( SCH_SCREEN* screen : SchSheetFiles( aSch ) )
        sheets[SchSheetFileRel( aSch, screen )] = PageJson( screen->GetPageSettings(), screen->GetTitleBlock() );

    return { { "sheets", sheets }, { "drawing_sheet", utf8( aSch.Settings().m_SchDrawingSheetFileName ) } };
}


bool SHAREDCOPPER::SchPageSet( SCHEMATIC& aSch, const json& aState )
{
    const json before = SchPageJson( aSch );
    const json sheets = aState.value( "sheets", json::object() );

    for( SCH_SCREEN* screen : SchSheetFiles( aSch ) )
    {
        const std::string file = SchSheetFileRel( aSch, screen );

        if( !sheets.contains( file ) || !sheets[file].is_object() )
            continue;

        PAGE_INFO   page = screen->GetPageSettings();
        TITLE_BLOCK title = screen->GetTitleBlock();
        PageSet( page, title, sheets[file] );
        screen->SetPageSettings( page );
        screen->SetTitleBlock( title );
    }

    if( aState.contains( "drawing_sheet" ) && aState["drawing_sheet"].is_string() )
        aSch.Settings().m_SchDrawingSheetFileName = wxString::FromUTF8( aState["drawing_sheet"].get<std::string>() );

    if( before == SchPageJson( aSch ) )
        return false;

    // The sheets' texts can show the title block's
    if( SCHEMATIC_TEXT_VAR_ADAPTER* adapter = aSch.GetTextVarAdapter() )
        adapter->Tracker().InvalidateProjectScoped();

    return true;
}


std::string SHAREDCOPPER::SchPageCheck( const json& aState, std::string* aInvalid )
{
    if( !aState.contains( "drawing_sheet" ) || !aState["drawing_sheet"].is_string() )
    {
        *aInvalid = "/drawing_sheet";
        return "The drawing sheet must be a file name.";
    }

    const json sheets = aState.value( "sheets", json() );

    if( !sheets.is_object() )
    {
        *aInvalid = "/sheets";
        return "The pages must be those of the schematic's sheets.";
    }

    for( const auto& [file, page] : sheets.items() )
    {
        const std::string at = ( json::json_pointer( "/sheets" ) / file ).to_string();

        if( std::string problem = PageCheck( page, MAX_PAGE_SIZE_EESCHEMA_MILS, at, aInvalid ); !problem.empty() )
            return problem;
    }

    return "";
}


std::string SHAREDCOPPER::SchPageSettings( int aSch, const std::string& aSheetPath )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" );

    json              out = PageChoices( SchDrawingSheet( *sch ), MAX_PAGE_SIZE_EESCHEMA_MILS );
    json              pages = json::array();
    const std::string root = SchSheetFileRel( *sch, sch->RootScreen() );
    std::string       page = root;

    for( SCH_SCREEN* screen : SchSheetFiles( *sch ) )
        pages.push_back( SchSheetFileRel( *sch, screen ) );

    if( std::optional<SCH_SHEET_PATH> path = sheetAt( *sch, aSheetPath ) )
        page = SchSheetFileRel( *sch, path->LastScreen() );

    out["ok"] = true;
    out["state"] = SchPageJson( *sch );
    out["page"] = page;
    out["pages"] = pages;
    return out.dump();
}


std::string SHAREDCOPPER::SchPageApply( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    json       in = json::parse( aJson, nullptr, false );

    if( !sch || !in.is_object() )
        return errorReply( "bad schematic handle" );

    json              ops = json::array();
    const std::string files = SchSetupPieceState( *sch, EMBEDDED_FILES_KIID );

    if( in.contains( "embed" ) && in["embed"].is_object() )
    {
        json added = json::parse( SchEmbeddedFileAdd( aSch, in["embed"].dump() ) );

        if( !added.value( "ok", false ) )
            return added.dump();

        for( const json& op : added["ops"] )
            ops.push_back( op );
    }

    json set = { { "kiid", SCH_PAGE_KIID }, { "changes", in.value( "changes", json::object() ) } };
    json out = json::parse( SchSetupSet( aSch, set.dump() ) );

    if( !out.value( "ok", false ) )
    {
        std::string error;
        SchSetupPieceSetState( *sch, EMBEDDED_FILES_KIID, files, &error );
        return out.dump();
    }

    for( const json& op : out["ops"] )
        ops.push_back( op );

    out["ops"] = ops;
    return out.dump();
}


std::string SHAREDCOPPER::SchPagePreview( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    json       in = json::parse( aJson, nullptr, false );

    if( !sch || !in.is_object() )
        return errorReply( "bad schematic handle" );

    std::optional<SCH_SHEET_PATH> path = sheetAt( *sch, in.value( "sheet", std::string() ) );
    SCH_SCREEN*                   screen = path ? path->LastScreen() : sch->RootScreen();
    PAGE_INFO                     page = screen->GetPageSettings();
    TITLE_BLOCK                   title = screen->GetTitleBlock();
    PageSet( page, title, in.value( "state", json::object() ) );

    PAGE_PREVIEW preview;
    preview.sheet = SchDrawingSheet( *sch );
    preview.sheet.name = wxString::FromUTF8( in.value( "drawing_sheet", std::string() ) );
    preview.page = &page;
    preview.title = &title;
    preview.fileName = wxFileName( screen->GetFileName() ).GetFullName();
    preview.pageCount = (int) sch->Hierarchy().size();
    preview.iuPerMil = schIUScale.IU_PER_MILS;

    if( path )
    {
        preview.pageNumber = path->GetPageNumber();
        preview.sheetName = path->Last()->GetName();
        preview.sheetPath = path->PathHumanReadable();
        preview.firstPage = path->GetVirtualPageNumber() == 1;
    }

    std::string layout = in.value( "layout", std::string() );

    if( !layout.empty() )
        preview.layout = &layout;

    preview.asFile = in.value( "file", false );
    return PagePreview( preview ).dump();
}
