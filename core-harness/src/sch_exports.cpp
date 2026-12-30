/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: kicad-cli's schematic plots and netlists on a loaded schematic (sch_exports.h). The jobs are filled
 * as kicad/cli/command_sch_export_plot.cpp and command_sch_export_netlist.cpp fill them; KiCad's own
 * RunSchPlotJob() / RunSchNetlistJob() run them. Derived from KiCad sources (Copyright The KiCad Developers,
 * GPL-3.0-or-later). Compiled against eeschema's headers only.
 */

#include "sch_exports.h"
#include "base64.h"
#include "drawing_sheets.h"
#include "report_collector.h"
#include "sch_collab.h"
#include "schematic.h"

#include <cli/exit_codes.h>
#include <jobs/job_export_sch_netlist.h>
#include <jobs/job_export_sch_plot.h>
#include <plotters/plotter_png.h>
#include <sch_export_jobs.h>
#include <schematic.h>

#include <nlohmann/json.hpp>
#include <wx/dir.h>
#include <wx/filename.h>
#include <wx/tokenzr.h>

#include <atomic>
#include <fstream>
#include <memory>
#include <sstream>

using json = nlohmann::json;

namespace
{

json errorReply( const std::string& aError )
{
    return json{ { "ok", false }, { "exitCode", CLI::EXIT_CODES::ERR_ARGS }, { "error", aError } };
}


wxString wx( const std::string& aText )
{
    return wxString::FromUTF8( aText );
}


std::string readFile( const wxString& aPath )
{
    std::ifstream      in( aPath.ToStdString( wxConvUTF8 ), std::ios::binary );
    std::ostringstream ss;
    ss << in.rdbuf();
    return ss.str();
}


/// kicad-cli's options with their defaults (the command's add_argument() defaults); the given ones checked
/// against them (a name kicad-cli has, a value of its type)
bool options( const json& aDefaults, const std::string& aJson, json* aOut, std::string* aError )
{
    json in = json::parse( aJson.empty() ? "{}" : aJson, nullptr, false );

    if( !in.is_object() )
    {
        *aError = "expected a JSON object";
        return false;
    }

    *aOut = aDefaults;

    for( const auto& [key, value] : in.items() )
    {
        if( !aDefaults.contains( key ) )
        {
            *aError = "unknown option '" + key + "'";
            return false;
        }

        if( aDefaults[key].type() != value.type()
            && !( aDefaults[key].is_number() && value.is_number() ) )
        {
            *aError = "option '" + key + "' has the wrong type";
            return false;
        }

        ( *aOut )[key] = value;
    }

    return true;
}


/// The variant the user of this copy views is put back after a job (kicad-cli's runs in the default)
struct VARIANT_KEEPER
{
    SCHEMATIC& sch;
    wxString   viewed;

    explicit VARIANT_KEEPER( SCHEMATIC& aSch ) : sch( aSch ), viewed( aSch.GetCurrentVariant() )
    {
        sch.SetCurrentVariant( wxEmptyString );
    }

    ~VARIANT_KEEPER() { sch.SetCurrentVariant( viewed ); }
};


std::atomic<int> g_serial{ 0 };

} // namespace


std::string SHAREDCOPPER::SchPlotJob( int aSch, const std::string& aOptionsJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    // CLI::SCH_EXPORT_PLOT_COMMAND's arguments
    static const json defaults = { { "format", "pdf" },
                                   { "theme", "" },
                                   { "black-and-white", false },
                                   { "exclude-drawing-sheet", false },
                                   { "default-font", "" },
                                   { "draw-hop-over", false },
                                   { "pages", "" },
                                   { "drawing-sheet", "" },
                                   { "variant", "" },
                                   { "exclude-pdf-property-popups", false },
                                   { "exclude-pdf-hierarchical-links", false },
                                   { "exclude-pdf-metadata", false },
                                   { "no-background-color", false },
                                   { "dpi", DEFAULT_PNG_DPI },
                                   { "no-antialias", false } };
    json        o;
    std::string err;

    if( !options( defaults, aOptionsJson, &o, &err ) )
        return errorReply( err ).dump();

    const std::string fmt = o["format"];
    std::unique_ptr<JOB_EXPORT_SCH_PLOT> job;
    SCH_PLOT_FORMAT                      format;

    if( fmt == "pdf" )
    {
        job = std::make_unique<JOB_EXPORT_SCH_PLOT_PDF>( false );
        format = SCH_PLOT_FORMAT::PDF;
    }
    else if( fmt == "svg" )
    {
        job = std::make_unique<JOB_EXPORT_SCH_PLOT_SVG>();
        format = SCH_PLOT_FORMAT::SVG;
    }
    else if( fmt == "dxf" )
    {
        job = std::make_unique<JOB_EXPORT_SCH_PLOT_DXF>();
        format = SCH_PLOT_FORMAT::DXF;
    }
    else if( fmt == "ps" )
    {
        job = std::make_unique<JOB_EXPORT_SCH_PLOT_PS>();
        format = SCH_PLOT_FORMAT::POST;
    }
    else if( fmt == "png" )
    {
        job = std::make_unique<JOB_EXPORT_SCH_PLOT_PNG>();
        format = SCH_PLOT_FORMAT::PNG;
    }
    else
    {
        return errorReply( "format is pdf, svg, dxf, ps or png" ).dump();
    }

    // SCH_EXPORT_PLOT_COMMAND::doPerform()
    std::vector<wxString> pages;
    wxStringTokenizer     tokenizer( wx( o["pages"].get<std::string>() ), ",", wxTOKEN_STRTOK );

    while( tokenizer.HasMoreTokens() )
        pages.push_back( tokenizer.GetNextToken().Trim( true ).Trim( false ) );

    job->m_filename = sch->GetFileName();
    job->m_plotFormat = format;
    job->m_plotPages = pages;
    job->m_plotDrawingSheet = !o["exclude-drawing-sheet"].get<bool>();
    job->m_pageSizeSelect = JOB_PAGE_SIZE::PAGE_SIZE_AUTO;
    job->m_defaultFont = wx( o["default-font"].get<std::string>() );
    job->m_show_hop_over = o["draw-hop-over"].get<bool>();

    if( format == SCH_PLOT_FORMAT::PDF || format == SCH_PLOT_FORMAT::POST || format == SCH_PLOT_FORMAT::SVG
        || format == SCH_PLOT_FORMAT::PNG )
    {
        job->m_useBackgroundColor = !o["no-background-color"].get<bool>();
    }

    job->m_blackAndWhite = o["black-and-white"].get<bool>();
    job->m_theme = wx( o["theme"].get<std::string>() );
    job->m_plotAll = job->m_plotPages.empty();
    job->m_drawingSheet = wx( o["drawing-sheet"].get<std::string>() );

    if( !o["variant"].get<std::string>().empty() )
        job->m_variantNames = { wx( o["variant"].get<std::string>() ) };

    if( format == SCH_PLOT_FORMAT::PDF )
    {
        job->m_PDFPropertyPopups = !o["exclude-pdf-property-popups"].get<bool>();
        job->m_PDFHierarchicalLinks = !o["exclude-pdf-hierarchical-links"].get<bool>();
        job->m_PDFMetadata = !o["exclude-pdf-metadata"].get<bool>();
    }

    if( format == SCH_PLOT_FORMAT::PNG )
    {
        int dpi = o["dpi"].get<int>();

        if( dpi < MIN_PNG_DPI || dpi > MAX_PNG_DPI )
            return errorReply( "DPI must be between " + std::to_string( MIN_PNG_DPI ) + " and " + std::to_string( MAX_PNG_DPI ) ).dump();

        auto* png = static_cast<JOB_EXPORT_SCH_PLOT_PNG*>( job.get() );
        png->m_dpi = dpi;
        png->m_antialias = !o["no-antialias"].get<bool>();
    }

    // The output: a scratch folder (one file per sheet), or a file in one for a PDF
    wxString dir = wxFileName::GetTempDir() + wxString::Format( wxS( "/sharedcopper-plot-%d" ), ++g_serial );
    wxFileName::Mkdir( dir, wxS_DIR_DEFAULT, wxPATH_MKDIR_FULL );
    job->SetConfiguredOutputPath( job->GetOutputPathIsDirectory() ? dir : dir + wxS( "/" ) + wxFileName( sch->GetFileName() ).GetName() + wxS( ".pdf" ) );

    SHAREDCOPPER::REPORT_COLLECTOR reporter;
    int                        code;

    {
        VARIANT_KEEPER keep( *sch );
        code = RunSchPlotJob( job.get(), sch, &reporter );
    }

    // (the job read a drawing sheet into the document's: the one in its options, or its own again)
    ReloadDrawingSheet( sch );

    json files = json::array();

    for( const JOB_OUTPUT& output : job->GetOutputs() )
    {
        wxFileName fn( output.m_outputPath );
        files.push_back( { { "name", std::string( fn.GetFullName().utf8_str() ) },
                           { "data", SHAREDCOPPER::Base64Encode( readFile( output.m_outputPath ) ) } } );
        wxRemoveFile( output.m_outputPath );
    }

    wxFileName::Rmdir( dir, wxPATH_RMDIR_RECURSIVE );

    return json{ { "ok", code == CLI::EXIT_CODES::OK }, { "exitCode", code }, { "report", reporter.Json() }, { "files", files } }
            .dump();
}


std::string SHAREDCOPPER::SchNetlistJob( int aSch, const std::string& aOptionsJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    static const json defaults = { { "format", "kicadsexpr" }, { "variant", "" } };
    json              o;
    std::string       err;

    if( !options( defaults, aOptionsJson, &o, &err ) )
        return errorReply( err ).dump();

    // SCH_EXPORT_NETLIST_COMMAND::doPerform()
    using FORMAT = JOB_EXPORT_SCH_NETLIST::FORMAT;
    static const std::map<std::string, FORMAT> formats = {
        { "kicadsexpr", FORMAT::KICADSEXPR }, { "kicadxml", FORMAT::KICADXML },   { "cadstar", FORMAT::CADSTAR },
        { "orcadpcb2", FORMAT::ORCADPCB2 },   { "spice", FORMAT::SPICE },         { "spicemodel", FORMAT::SPICEMODEL },
        { "pads", FORMAT::PADS },             { "allegro", FORMAT::ALLEGRO } };

    auto it = formats.find( o["format"].get<std::string>() );

    if( it == formats.end() )
        return errorReply( "Invalid format" ).dump();

    JOB_EXPORT_SCH_NETLIST job;
    job.m_filename = sch->GetFileName();
    job.format = it->second;

    if( !o["variant"].get<std::string>().empty() )
        job.m_variantNames = { wx( o["variant"].get<std::string>() ) };

    // The job names the file (its extension by format) inside the folder it is given
    wxString dir = wxFileName::GetTempDir() + wxString::Format( wxS( "/sharedcopper-netlist-%d/" ), ++g_serial );
    wxFileName::Mkdir( dir, wxS_DIR_DEFAULT, wxPATH_MKDIR_FULL );
    job.SetConfiguredOutputPath( dir );

    SHAREDCOPPER::REPORT_COLLECTOR reporter;
    int                        code;

    {
        VARIANT_KEEPER keep( *sch );
        code = RunSchNetlistJob( &job, sch, nullptr, &reporter );
    }

    std::string name, text;

    if( !job.GetOutputs().empty() )
    {
        const wxString& path = job.GetOutputs().front().m_outputPath;
        name = std::string( wxFileName( path ).GetFullName().utf8_str() );
        text = readFile( path );
    }

    // Every file the job wrote (Allegro's netlist comes with a folder of device files), by relative path
    json          files = json::array();
    wxArrayString found;
    wxDir::GetAllFiles( dir, &found, wxEmptyString, wxDIR_FILES | wxDIR_DIRS );
    found.Sort();

    for( const wxString& path : found )
    {
        wxFileName fn( path );
        fn.MakeRelativeTo( dir );
        files.push_back( { { "name", std::string( fn.GetFullPath( wxPATH_UNIX ).utf8_str() ) },
                           { "data", SHAREDCOPPER::Base64Encode( readFile( path ) ) } } );
    }

    wxFileName::Rmdir( dir, wxPATH_RMDIR_RECURSIVE );

    return json{ { "ok", code == CLI::EXIT_CODES::OK }, { "exitCode", code }, { "report", reporter.Json() }, { "name", name },
                 { "text", text }, { "files", files } }
            .dump();
}
