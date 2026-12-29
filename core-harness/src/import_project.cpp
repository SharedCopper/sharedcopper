/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: another tool's project as a KiCad project (import_project.h). import_sources.cpp finds the design; here
 * its libraries, its schematic, and its board are converted by kicad-cli's jobs, in the order KiCad's project manager
 * drives the two editors (kicad/import_proj.cpp). Compiled against pcbnew's headers; eeschema's half is sch_import.cpp.
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "import_kicad.h"
#include "import_project.h"
#include "import_sources.h"
#include "report_collector.h"
#include "sch_import.h"

#include <cli/exit_codes.h>
#include <import_proj_properties.h>
#include <jobs/job_pcb_import.h>
#include <jobs/job_sch_import.h>
#include <kiid.h>
#include <pcb_import_job.h>
#include <pcb_io/pcb_io_mgr.h>
#include <pgm_base.h>
#include <project.h>
#include <project/project_file.h>
#include <settings/settings_manager.h>
#include <string_utils.h>
#include <wildcards_and_files_ext.h>

#include <nlohmann/json.hpp>
#include <wx/base64.h>
#include <wx/dir.h>
#include <wx/filename.h>

#include <cstdlib>
#include <fstream>
#include <map>
#include <sstream>
#include <vector>

using json = nlohmann::json;
using SHAREDCOPPER::IMPORT_DESIGN;
using SHAREDCOPPER::REPORT_COLLECTOR;

namespace
{
std::string utf8( const wxString& aText )
{
    return std::string( aText.utf8_str() );
}


std::string readFile( const wxString& aPath )
{
    std::ifstream      in( utf8( aPath ), std::ios::binary );
    std::ostringstream ss;
    ss << in.rdbuf();
    return ss.str();
}


/// kicad-cli's report of a job, read back
json takeReport( const wxString& aPath )
{
    json report = json::parse( readFile( aPath ), nullptr, false );
    wxRemoveFile( aPath );
    return report.is_discarded() ? json() : report;
}


/// Why a job failed: the errors it reported since @p aFrom
wxString errorsSince( const REPORT_COLLECTOR& aReporter, size_t aFrom )
{
    const json messages = aReporter.Json();
    wxString   out;

    for( size_t i = aFrom; i < messages.size(); i++ )
    {
        if( messages[i]["severity"] != "error" )
            continue;

        wxString text = wxString::FromUTF8( messages[i]["text"].get<std::string>() );
        text.Trim( true ).Trim( false );
        out << ( out.IsEmpty() ? wxS( "" ) : wxS( " " ) ) << text;
    }

    return out;
}


json half( int aExitCode, const wxString& aReport, const REPORT_COLLECTOR& aReporter, size_t aFrom )
{
    json out = { { "ok", aExitCode == CLI::EXIT_CODES::OK }, { "report", takeReport( aReport ) } };

    if( aExitCode != CLI::EXIT_CODES::OK )
        out["error"] = utf8( errorsSince( aReporter, aFrom ) );

    return out;
}


/// The converted libraries' place: the KiCad project's folder, whose tables name them by it
struct LIBRARIES
{
    std::vector<wxString> symbols;
    std::vector<wxString> footprints;
};


/// The source project's libraries as KiCad's own, so its tables need no other tool's reader. One that can't be converted
/// is left out, and what the design uses of it comes with the design's own symbols and footprints.
LIBRARIES convertLibraries( const IMPORT_DESIGN& aDesign, const wxString& aOutDir, REPORTER& aReporter,
                            REPORTER& aNotes )
{
    LIBRARIES out;

    auto failed = [&]( const wxString& aPath )
    {
        aNotes.Report( wxString::Format( wxS( "The library '%s' couldn't be converted." ),
                                         wxFileName( aPath ).GetFullName() ),
                       RPT_SEVERITY_WARNING );
    };

    for( const wxString& path : aDesign.symbolLibraries )
    {
        wxFileName to( aOutDir, wxFileName( path ).GetName(), FILEEXT::KiCadSymbolLibFileExtension );

        if( SHAREDCOPPER::ConvertSymbolLibrary( path, to.GetFullPath(), aReporter ) )
            out.symbols.push_back( to.GetFullPath() );
        else
            failed( path );
    }

    for( const wxString& path : aDesign.footprintLibraries )
    {
        wxString to = aOutDir + wxFileName::GetPathSeparator() + wxFileName( path ).GetName() + wxS( "." )
                      + FILEEXT::KiCadFootprintLibPathExtension;

        if( PCB_IO_MGR::ConvertLibrary( {}, path, to, &aReporter ) )
            out.footprints.push_back( to );
        else
            failed( path );
    }

    return out;
}


/// @p aReporter takes what KiCad says, @p aNotes what didn't come along that its reports don't mention.
void convert( const SHAREDCOPPER::IMPORT_SOURCES& aSources, const IMPORT_DESIGN& aDesign, const wxString& aOutDir,
              REPORT_COLLECTOR& aReporter, REPORTER& aNotes, json& aReply )
{
    const wxString name = EscapeString( aDesign.name, CTX_FILENAME );
    wxFileName     pro( aOutDir, name, FILEEXT::ProjectFileExtension );
    wxFileName     sch( aOutDir, name, FILEEXT::KiCadSchematicFileExtension );
    wxFileName     pcb( aOutDir, name, FILEEXT::KiCadPcbFileExtension );

    aReply["name"] = utf8( name );

    for( const wxString& path : aDesign.sources )
        aReply["sources"].push_back( utf8( aSources.Relative( path ) ) );

    for( const wxString& path : aSources.Unused( aDesign ) )
        aReply["unused"].push_back( utf8( path ) );

    if( aDesign.kicad )
    {
        for( const wxString& path : SHAREDCOPPER::PrepareKicadProject( aSources, aDesign, pro.GetFullPath(), aReporter,
                                                                       aNotes ) )
        {
            aReply["sources"].push_back( utf8( aSources.Relative( path ) ) );
        }
    }

    // The project the import runs in, kept loaded so that its settings (net classes, design settings, the sheets) are
    // saved with it
    SETTINGS_MANAGER& mgr = Pgm().GetSettingsManager();
    mgr.LoadProject( pro.GetFullPath(), true );
    PROJECT* project = mgr.GetProject( pro.GetFullPath() );

    if( !project )
        THROW_IO_ERROR( wxS( "KiCad couldn't make a project for the design." ) );

    struct UNLOAD
    {
        SETTINGS_MANAGER& mgr;
        PROJECT*          project;
        ~UNLOAD() { mgr.UnloadProject( project, false ); }
    } unload{ mgr, project };

    const LIBRARIES libraries = convertLibraries( aDesign, aOutDir, aReporter, aNotes );

    // IMPORT_PROJ_HELPER::setImportCacheNickname(): both halves know where the design's own symbols and footprints go.
    // The footprints come from the board, so without one the symbols keep the footprints' names as they are.
    std::map<std::string, UTF8> properties = {
        { IMPORT_PROJ_PROPS::SYM_CACHE_NICKNAME, IMPORT_PROJ_PROPS::MakeSymbolCacheNickname( name ) },
    };

    if( !aDesign.board.IsEmpty() )
        properties[IMPORT_PROJ_PROPS::FP_CACHE_NICKNAME] = IMPORT_PROJ_PROPS::MakeCacheNickname( name );

    if( !aDesign.footprintNicknames.IsEmpty() )
        properties[IMPORT_PROJ_PROPS::SOURCE_FP_LIBS] = IMPORT_PROJ_PROPS::JoinList( aDesign.footprintNicknames );

    const wxString                     report = wxFileName::GetTempDir() + wxS( "/sharedcopper-import-report.json" );
    const wxString                     netlist = wxFileName::GetTempDir() + wxS( "/sharedcopper-import.net" );
    std::map<wxString, wxString>       netNames;
    bool                               haveNetlist = false;

    if( aDesign.kicad )
    {
        SHAREDCOPPER::UpgradeKicadProject( aDesign, name, aOutDir, libraries.symbols, *project, aReporter, aNotes,
                                           aReply );
    }

    if( !aDesign.schematic.IsEmpty() && !aDesign.kicad )
    {
        const size_t   from = aReporter.Json().size();
        JOB_SCH_IMPORT job;

        job.m_inputFile = aDesign.schematic;
        job.m_reportFormat = IMPORT_REPORT_FORMAT::JSON;
        job.m_reportFile = report;
        job.m_properties = properties;
        job.m_properties.insert( aDesign.schProperties.begin(), aDesign.schProperties.end() );
        job.m_sourceProjectDir = aOutDir;
        job.m_localLibraries = libraries.symbols;
        job.SetConfiguredOutputPath( sch.GetFullPath() );

        const int code = SHAREDCOPPER::RunSchImport( &job, aReporter );
        aReply["schematic"] = half( code, report, aReporter, from );

        if( code == CLI::EXIT_CODES::OK && !aDesign.board.IsEmpty() )
        {
            wxString error;
            netNames = std::move( job.m_netNameMap );
            haveNetlist = SHAREDCOPPER::WriteSchematicNetlist( sch.GetFullPath(), *project, netlist, &error );

            if( !haveNetlist )
            {
                aNotes.Report( wxString::Format( wxS( "The board's nets couldn't be matched to the schematic (%s), so they keep their "
                                                      "original names. Check them with Update PCB from Schematic." ), error ),
                               RPT_SEVERITY_WARNING );
            }
        }
    }

    if( !aDesign.board.IsEmpty() && !aDesign.kicad )
    {
        const size_t   from = aReporter.Json().size();
        JOB_PCB_IMPORT job;

        job.m_inputFile = aDesign.board;
        job.m_reportFormat = IMPORT_REPORT_FORMAT::JSON;
        job.m_reportFile = report;
        job.m_importPcbId = aDesign.pcbId;
        job.m_netNameMap = std::move( netNames );
        job.m_sourceProjectDir = aOutDir;
        job.m_localLibraries = libraries.footprints;
        job.SetConfiguredOutputPath( pcb.GetFullPath() );

        // A board alone goes as `kicad-cli pcb import` sends it
        if( !aDesign.schematic.IsEmpty() || !libraries.footprints.empty() )
            job.m_properties = properties;

        if( haveNetlist )
            job.m_netlistFile = netlist;

        aReply["board"] = half( RunPcbImportJob( &job, aReporter ), report, aReporter, from );

        if( haveNetlist )
            wxRemoveFile( netlist );
    }

    auto converted = [&]( const char* aHalf )
    {
        return aReply[aHalf].is_object() && aReply[aHalf]["ok"].get<bool>();
    };

    if( !converted( "schematic" ) && !converted( "board" ) )
    {
        aReply["error"] = aReply["board"].is_object() ? aReply["board"]["error"] : aReply["schematic"]["error"];
        return;
    }

    if( converted( "board" ) )
        project->GetProjectFile().GetBoards() = { { KIID(), pcb.GetFullName() } };

    if( !mgr.SaveProject( pro.GetFullPath(), project ) )
        aNotes.Report( wxS( "The project file (.kicad_pro) couldn't be saved." ), RPT_SEVERITY_WARNING );

    aReply["ok"] = true;

    wxArrayString found;
    wxDir::GetAllFiles( aOutDir, &found, wxEmptyString, wxDIR_FILES | wxDIR_DIRS );
    found.Sort();

    for( const wxString& path : found )
    {
        wxFileName fn( path );

        // the editor's per-user state and its lock on the project, nothing of the import; an older KiCad's project file,
        // which the new one replaces
        if( fn.GetExt() == FILEEXT::ProjectLocalSettingsFileExtension || fn.GetExt() == FILEEXT::LockFileExtension
            || fn.GetExt() == FILEEXT::LegacyProjectFileExtension )
        {
            continue;
        }

        fn.MakeRelativeTo( aOutDir );
        const std::string data = readFile( path );
        aReply["files"].push_back( { { "name", utf8( fn.GetFullPath( wxPATH_UNIX ) ) },
                                     { "data", wxBase64Encode( data.data(), data.size() ).ToStdString() } } );
    }
}

} // namespace


std::string SHAREDCOPPER::ImportProject( const std::string& aInDir, const std::string& aOptions,
                                         const std::string& aOutDir )
{
    REPORT_COLLECTOR reporter;
    REPORT_COLLECTOR notes;
    const json       options = json::parse( aOptions, nullptr, false );
    json             reply = { { "ok", false },          { "name", "" },         { "sources", json::array() },
                               { "unused", json::array() }, { "schematic", nullptr }, { "board", nullptr },
                               { "files", json::array() } };

    // UUIDs from this seed, so a test can compare every build's output byte for byte. Unset everywhere else.
    if( const char* seed = std::getenv( "KICAD_WEB_SEED" ) )
        KIID::SeedGenerator( static_cast<unsigned int>( std::strtoul( seed, nullptr, 10 ) ) );

    try
    {
        wxFileName in = wxFileName::DirName( wxString::FromUTF8( aInDir ) );
        wxFileName out = wxFileName::DirName( wxString::FromUTF8( aOutDir ) );
        in.MakeAbsolute();
        out.MakeAbsolute();

        IMPORT_SOURCES                    sources( in.GetPath(), notes );
        const std::vector<IMPORT_DESIGN>& designs = sources.Designs();
        size_t                            chosen = designs.size() == 1 ? 0 : designs.size();

        if( options.is_object() && options.contains( "choice" ) )
        {
            const std::string choice = options["choice"].get<std::string>();

            for( size_t i = 0; i < designs.size(); i++ )
            {
                if( std::to_string( i ) == choice )
                    chosen = i;
            }
        }

        if( designs.empty() )
        {
            const std::vector<wxString>& files = sources.Files();

            reply["error"] = files.size() == 1
                                     ? "'" + utf8( sources.Relative( files.front() ) )
                                               + "' isn't a design that KiCad can read. Check that its format is "
                                                 "supported, or export it again from its original tool."
                                     : "None of these files is a design that KiCad can read. Check that their format is "
                                       "supported, or add the whole project folder.";
        }
        else if( chosen == designs.size() )
        {
            reply["choices"] = json::array();

            for( size_t i = 0; i < designs.size(); i++ )
            {
                json files = json::array();

                for( const wxString& path : designs[i].sources )
                    files.push_back( utf8( sources.Relative( path ) ) );

                reply["choices"].push_back( { { "id", std::to_string( i ) },
                                              { "name", utf8( designs[i].name ) },
                                              { "files", files },
                                              { "schematic", !designs[i].schematic.IsEmpty() },
                                              { "board", !designs[i].board.IsEmpty() } } );
            }
        }
        else
        {
            convert( sources, designs[chosen], out.GetPath(), reporter, notes, reply );
        }
    }
    catch( const IO_ERROR& ioe )
    {
        reply["error"] = utf8( ioe.What() );
    }
    catch( const std::exception& e )
    {
        reply["error"] = e.what();
    }

    reply["notes"] = json::array();

    for( const json& note : notes.Json() )
        reply["notes"].push_back( note["text"] );

    reply["messages"] = reporter.Json();
    return reply.dump();
}
