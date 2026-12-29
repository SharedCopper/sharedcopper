/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: drawing sheets and page settings (drawing_sheets.h).
 * Derived from KiCad's DIALOG_PAGES_SETTINGS (common/dialogs/dialog_page_settings.cpp; Copyright The KiCad
 * Developers, GPL-3.0-or-later).
 */

#include "drawing_sheets.h"

#include <drawing_sheet/ds_data_item.h>
#include <drawing_sheet/ds_data_model.h>
#include <drawing_sheet/ds_painter.h>
#include <embedded_files.h>
#include <filename_resolver.h>
#include <io/kicad/kicad_io_utils.h>
#include <locale_io.h>
#include <page_info.h>
#include <pgm_base.h>
#include <plotters/plotter.h>
#include <plotters/plotters_pslike.h>
#include <project.h>
#include <title_block.h>
#include <wildcards_and_files_ext.h>

#include <magic_enum.hpp>

#include <cmath>
#include <map>
#include <memory>
#include <optional>
#include <vector>

#include <wx/dir.h>
#include <wx/ffile.h>
#include <wx/filename.h>

using json = nlohmann::json;

namespace
{
struct LOADED
{
    std::unique_ptr<DS_DATA_MODEL> model;
    wxString                       name;
    std::string                    problem;
};

std::map<const void*, LOADED> g_sheets;
DS_DATA_MODEL*                g_current = nullptr; ///< KiCad's alternate instance, as set here

constexpr double MM_PER_MIL = 0.0254;
constexpr int    COMMENTS = 9;


std::string utf8( const wxString& aText )
{
    return std::string( aText.utf8_str() );
}


wxString wx( const std::string& aText )
{
    return wxString::FromUTF8( aText );
}


void setInstance( DS_DATA_MODEL* aModel )
{
    if( g_current != aModel )
    {
        DS_DATA_MODEL::SetAltInstance( aModel );
        g_current = aModel;
    }
}


/// Load @a aSheet into @a aModel, KiCad's instance now (SCH_EDIT_FRAME::LoadDrawingSheet()); what went wrong.
std::string load( DS_DATA_MODEL& aModel, const SHAREDCOPPER::DRAWING_SHEET& aSheet )
{
    if( aSheet.name == DS_DATA_MODEL::EmptyLayoutName() )
    {
        aModel.SetEmptyLayout();
        return "";
    }

    if( aSheet.name.IsEmpty() )
    {
        aModel.SetDefaultLayout();
        return "";
    }

    FILENAME_RESOLVER resolver;
    resolver.SetProject( aSheet.project );
    resolver.SetProgramBase( PgmOrNull() );

    std::vector<const EMBEDDED_FILES*> embedded;

    if( aSheet.embedded )
        embedded.push_back( aSheet.embedded );

    const wxString folder = aSheet.project ? aSheet.project->GetProjectPath() : wxString();
    const wxString file = resolver.ResolvePath( aSheet.name, folder, embedded );
    wxString       problem;

    // (an embedded file that isn't there resolves to nothing, which would load the default without a word)
    if( file.IsEmpty() )
    {
        aModel.SetDefaultLayout();
        return "File not found.";
    }

    if( !aModel.LoadDrawingSheet( file, &problem ) )
    {
        aModel.SetDefaultLayout();
        return problem.IsEmpty() ? "File could not be read." : utf8( problem );
    }

    return "";
}


/// A length as the state holds it: what reads back from a file is what was set.
double mm( double aMils )
{
    return std::round( aMils * MM_PER_MIL * 1e4 ) / 1e4;
}


std::string commentKey( int aIndex )
{
    return "comment_" + std::to_string( aIndex + 1 );
}


std::optional<PAGE_SIZE_TYPE> paperType( const json& aPaper )
{
    if( !aPaper.is_object() || !aPaper.contains( "type" ) || !aPaper["type"].is_string() )
        return std::nullopt;

    return magic_enum::enum_cast<PAGE_SIZE_TYPE>( aPaper["type"].get<std::string>() );
}


double numberOr( const json& aObject, const char* aKey, double aNow )
{
    return aObject.contains( aKey ) && aObject[aKey].is_number() ? aObject[aKey].get<double>() : aNow;
}

} // namespace


void SHAREDCOPPER::UseDrawingSheet( const DRAWING_SHEET& aSheet )
{
    LOADED& sheet = g_sheets[aSheet.document];

    if( sheet.model && sheet.name == aSheet.name )
    {
        setInstance( sheet.model.get() );
        return;
    }

    if( !sheet.model )
        sheet.model = std::make_unique<DS_DATA_MODEL>();

    // (first: the parser's items read their model's defaults through KiCad's instance)
    setInstance( sheet.model.get() );
    sheet.name = aSheet.name;
    sheet.problem = load( *sheet.model, aSheet );
}


void SHAREDCOPPER::ReleaseDrawingSheet()
{
    setInstance( nullptr );
}


void SHAREDCOPPER::ReloadDrawingSheet( const void* aDocument )
{
    for( auto& [document, sheet] : g_sheets )
    {
        if( aDocument && document != aDocument )
            continue;

        if( g_current && g_current == sheet.model.get() )
            setInstance( nullptr );

        sheet.model.reset();
    }
}


void SHAREDCOPPER::ForgetDrawingSheet( const void* aDocument )
{
    if( !aDocument )
        return;

    ReloadDrawingSheet( aDocument );
    g_sheets.erase( aDocument );
}


std::string SHAREDCOPPER::DrawingSheetProblem( const void* aDocument )
{
    auto it = g_sheets.find( aDocument );
    return it == g_sheets.end() ? "" : it->second.problem;
}


json SHAREDCOPPER::PageJson( const PAGE_INFO& aPage, const TITLE_BLOCK& aTitle )
{
    json paper = { { "type", std::string( magic_enum::enum_name( aPage.GetType() ) ) } };

    if( aPage.GetType() == PAGE_SIZE_TYPE::User )
    {
        paper["width"] = mm( aPage.GetWidthMils() );
        paper["height"] = mm( aPage.GetHeightMils() );
    }
    else
    {
        paper["portrait"] = aPage.IsPortrait();
    }

    json title = { { "title", utf8( aTitle.GetTitle() ) },
                   { "date", utf8( aTitle.GetDate() ) },
                   { "rev", utf8( aTitle.GetRevision() ) },
                   { "company", utf8( aTitle.GetCompany() ) } };

    for( int i = 0; i < COMMENTS; i++ )
        title[commentKey( i )] = utf8( aTitle.GetComment( i ) );

    return { { "paper", paper }, { "title_block", title } };
}


void SHAREDCOPPER::PageSet( PAGE_INFO& aPage, TITLE_BLOCK& aTitle, const json& aState )
{
    const json                    paper = aState.value( "paper", json::object() );
    std::optional<PAGE_SIZE_TYPE> type = paperType( paper );

    if( type && *type == PAGE_SIZE_TYPE::User )
    {
        const double width = numberOr( paper, "width", mm( aPage.GetWidthMils() ) ) / MM_PER_MIL;
        const double height = numberOr( paper, "height", mm( aPage.GetHeightMils() ) ) / MM_PER_MIL;

        // (SetType() takes the program's last custom size)
        PAGE_INFO::SetCustomWidthMils( width );
        PAGE_INFO::SetCustomHeightMils( height );
        aPage.SetType( PAGE_SIZE_TYPE::User );
        aPage.SetWidthMils( width );
        aPage.SetHeightMils( height );
    }
    else if( type )
    {
        const bool portrait = paper.contains( "portrait" ) && paper["portrait"].is_boolean()
                                      ? paper["portrait"].get<bool>()
                                      : aPage.IsPortrait();
        aPage.SetType( *type, portrait );
    }

    const json title = aState.value( "title_block", json::object() );

    auto text = [&]( const std::string& aKey, const wxString& aNow ) -> wxString
    {
        return title.contains( aKey ) && title[aKey].is_string() ? wx( title[aKey].get<std::string>() ) : aNow;
    };

    aTitle.SetTitle( text( "title", aTitle.GetTitle() ) );
    aTitle.SetDate( text( "date", aTitle.GetDate() ) );
    aTitle.SetRevision( text( "rev", aTitle.GetRevision() ) );
    aTitle.SetCompany( text( "company", aTitle.GetCompany() ) );

    for( int i = 0; i < COMMENTS; i++ )
        aTitle.SetComment( i, text( commentKey( i ), aTitle.GetComment( i ) ) );
}


void SHAREDCOPPER::PageNormalize( json& aState )
{
    if( !aState.is_object() || !aState.contains( "paper" ) || !aState["paper"].is_object() )
        return;

    json& paper = aState["paper"];

    if( paper.value( "type", json() ) == "User" )
    {
        paper.erase( "portrait" );

        for( const char* key : { "width", "height" } )
        {
            if( paper.contains( key ) && paper[key].is_number() )
                paper[key] = std::round( paper[key].get<double>() * 1e4 ) / 1e4;
        }
    }
    else
    {
        paper.erase( "width" );
        paper.erase( "height" );

        if( !paper.contains( "portrait" ) )
            paper["portrait"] = false;
    }
}


std::string SHAREDCOPPER::PageCheck( const json& aState, int aMaxMils, const std::string& aAt, std::string* aInvalid )
{
    auto refuse = [&]( const std::string& aPointer, const std::string& aError )
    {
        *aInvalid = aAt + aPointer;
        return aError;
    };

    const json                    paper = aState.value( "paper", json() );
    std::optional<PAGE_SIZE_TYPE> type = paperType( paper );

    if( !type )
        return refuse( "/paper/type", "Unknown paper size." );

    if( *type == PAGE_SIZE_TYPE::User )
    {
        const double least = mm( MIN_PAGE_SIZE_MILS ), most = mm( aMaxMils );

        for( const char* key : { "width", "height" } )
        {
            const double size = numberOr( paper, key, -1 );

            if( size < least || size > most )
            {
                return refuse( std::string( "/paper/" ) + key,
                               std::string( key[0] == 'w' ? "Page width" : "Page height" ) + " must be between "
                                       + utf8( wxString::FromCDouble( least ) ) + " and "
                                       + utf8( wxString::FromCDouble( most ) ) + " mm." );
            }
        }
    }
    else if( !paper.contains( "portrait" ) || !paper["portrait"].is_boolean() )
    {
        return refuse( "/paper/portrait", "The page must be portrait or landscape." );
    }

    const json title = aState.value( "title_block", json() );

    if( !title.is_object() )
        return refuse( "/title_block", "The title block must have its fields." );

    for( const auto& [key, value] : title.items() )
    {
        if( !value.is_string() )
            return refuse( "/title_block/" + key, "Title block fields must be text." );
    }

    return "";
}


json SHAREDCOPPER::PagePapers( int aMaxMils )
{
    json papers = json::array();

    for( const PAGE_INFO& page : PAGE_INFO::GetPageFormatsList() )
    {
        if( page.GetType() == PAGE_SIZE_TYPE::User )
            continue;

        papers.push_back( { { "type", std::string( magic_enum::enum_name( page.GetType() ) ) },
                            { "width", mm( page.GetWidthMils() ) },
                            { "height", mm( page.GetHeightMils() ) } } );
    }

    return { { "papers", papers }, { "minSize", mm( MIN_PAGE_SIZE_MILS ) }, { "maxSize", mm( aMaxMils ) } };
}


json SHAREDCOPPER::PageChoices( const DRAWING_SHEET& aSheet, int aMaxMils )
{
    json           project = json::array(), embedded = json::array();
    const wxString extension = wxS( "." ) + wxString( FILEEXT::DrawingSheetFileExtension );

    if( aSheet.project && wxDir::Exists( aSheet.project->GetProjectPath() ) )
    {
        wxArrayString files;
        wxDir::GetAllFiles( aSheet.project->GetProjectPath(), &files, wxS( "*" ) + extension );
        files.Sort();

        for( const wxString& file : files )
        {
            wxFileName relative( file );
            relative.MakeRelativeTo( aSheet.project->GetProjectPath() );
            project.push_back( utf8( relative.GetFullPath( wxPATH_UNIX ) ) );
        }
    }

    if( aSheet.embedded )
    {
        for( const auto& [name, file] : aSheet.embedded->EmbeddedFileMap() )
        {
            if( name.Lower().EndsWith( extension ) )
                embedded.push_back( utf8( name ) );
        }
    }

    json choices = PagePapers( aMaxMils );
    choices["projectSheets"] = project;
    choices["embeddedSheets"] = embedded;
    choices["problem"] = DrawingSheetProblem( aSheet.document );
    return choices;
}


SHAREDCOPPER::DRAWING_SHEET_SCOPE::DRAWING_SHEET_SCOPE( DS_DATA_MODEL& aModel ) :
        m_before( g_current )
{
    setInstance( &aModel );
}


SHAREDCOPPER::DRAWING_SHEET_SCOPE::~DRAWING_SHEET_SCOPE()
{
    setInstance( m_before );
}


std::string SHAREDCOPPER::ReadDrawingSheet( DS_DATA_MODEL& aModel, const std::string& aText )
{
    // (through a file, as KiCad says what is wrong with one only then)
    const wxString path = wxFileName::CreateTempFileName( wxS( "sharedcopper-sheet" ) );
    wxString       message;

    {
        wxFFile file( path, wxS( "wb" ) );
        file.Write( aText.data(), aText.size() );
    }

    const bool read = aModel.LoadDrawingSheet( path, &message );
    wxRemoveFile( path );

    if( read )
        return "";

    message.Replace( path, wxS( "the file" ) );
    return message.IsEmpty() ? "File could not be read." : utf8( message );
}


json SHAREDCOPPER::PagePreview( const PAGE_PREVIEW& aPreview )
{
    DS_DATA_MODEL       model;
    DRAWING_SHEET_SCOPE scope( model );
    std::string         problem;

    if( aPreview.layout )
    {
        problem = ReadDrawingSheet( model, *aPreview.layout );

        if( !problem.empty() )
        {
            problem = "File isn't a drawing sheet. " + problem;
            model.SetDefaultLayout();
        }
    }
    else
    {
        problem = load( model, aPreview.sheet );
    }

    KIGFX::DS_RENDER_SETTINGS settings;
    settings.SetDefaultPenWidth( (int) ( aPreview.iuPerMil * 6 ) );

    const wxString file = wxFileName::CreateTempFileName( wxS( "sharedcopper-page" ) );
    bool           drawn = false;

    {
        SVG_PLOTTER plotter;
        plotter.SetRenderSettings( &settings );
        plotter.SetPageSettings( *aPreview.page );
        plotter.SetColorMode( false );
        plotter.SetViewport( VECTOR2I( 0, 0 ), aPreview.iuPerMil / 10, 1.0, false );
        plotter.SetCreator( wxS( "SharedCopper" ) );

        if( plotter.OpenFile( file ) )
        {
            LOCALE_IO toggle;
            plotter.StartPlot( wxS( "1" ) );
            PlotDrawingSheet( &plotter, aPreview.sheet.project, *aPreview.title, *aPreview.page,
                              aPreview.sheet.project ? &aPreview.sheet.project->GetTextVars() : nullptr,
                              aPreview.pageNumber, aPreview.pageCount, aPreview.sheetName, aPreview.sheetPath,
                              aPreview.fileName, KIGFX::COLOR4D::BLACK, aPreview.firstPage );
            plotter.EndPlot();
            drawn = true;
        }
    }

    wxString svg;

    {
        wxFFile in( file, wxS( "rb" ) );

        if( in.IsOpened() )
            in.ReadAll( &svg, wxConvUTF8 );
    }

    wxRemoveFile( file );

    if( !drawn || svg.IsEmpty() )
        return { { "ok", false }, { "error", "The preview could not be drawn." } };

    // Black, as the color of what shows it
    svg.Replace( wxS( "#000000" ), wxS( "currentColor" ) );
    json reply = { { "ok", true }, { "svg", utf8( svg ) }, { "problem", problem } };

    if( aPreview.asFile )
    {
        wxString text;
        model.SaveInString( &text );
        std::string saved = utf8( text );
        KICAD_FORMAT::Prettify( saved );
        reply["file"] = saved;
    }

    return reply;
}
