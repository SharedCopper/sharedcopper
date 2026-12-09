/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: `kicad-cli pcb import` (import_board.h). kicad-cli's command object parses the arguments
 * and sends its job through a KIWAY whose pcbnew face runs KiCad's RunPcbImportJob() (KiCad patch
 * 0086), with the importers registered by pcbnew_core_importers (patch 0085). Compiled against
 * pcbnew's headers.
 */

#include "import_board.h"
#include "headless_app.h"
#include "report_collector.h"

#include <cli/command_pcb_import.h>
#include <cli/exit_codes.h>

#include <kiface_base.h>
#include <kiid.h>
#include <kiway.h>
#include <locale_io.h>
#include <pcb_import_job.h>
#include <pgm_base.h>
#include <project.h>
#include <settings/settings_manager.h>
#include <wildcards_and_files_ext.h>

#include <nlohmann/json.hpp>
#include <wx/base64.h>
#include <wx/dir.h>
#include <wx/filename.h>

#include <cstdlib>
#include <fstream>
#include <sstream>

using json = nlohmann::json;

namespace
{

/// pcbnew's face for an import: only the import job runs here
struct IMPORT_KIFACE : public KIFACE_BASE
{
    explicit IMPORT_KIFACE( REPORTER& aReporter ) :
            KIFACE_BASE( "pcbnew", KIWAY::FACE_PCB ),
            m_reporter( aReporter )
    {
    }

    bool OnKifaceStart( PGM_BASE* aProgram, int aCtlBits, KIWAY* aKiway ) override { return true; }

    wxWindow* CreateKiWindow( wxWindow* aParent, int aClassId, KIWAY* aKiway, int aCtlBits = 0 ) override
    {
        return nullptr;
    }

    void* IfaceOrAddress( int aDataId ) override { return nullptr; }

    int HandleJob( JOB* aJob, REPORTER* aReporter, PROGRESS_REPORTER* aProgressReporter ) override
    {
        return RunPcbImportJob( aJob, m_reporter );
    }

    REPORTER& m_reporter;
};


struct IMPORT_KIWAY : public KIWAY
{
    explicit IMPORT_KIWAY( IMPORT_KIFACE& aKiface ) :
            KIWAY( KFCTL_CLI ),
            m_kiface( aKiface )
    {
    }

    KIFACE* KiFACE( FACE_T aFaceId, bool doLoad = true ) override
    {
        return aFaceId == FACE_PCB ? &m_kiface : nullptr;
    }

    IMPORT_KIFACE& m_kiface;
};


std::string readFile( const wxString& aPath )
{
    std::ifstream      in( aPath.ToStdString( wxConvUTF8 ), std::ios::binary );
    std::ostringstream ss;
    ss << in.rdbuf();
    return ss.str();
}


json reply( int aExitCode, const SHAREDCOPPER::REPORT_COLLECTOR& aReporter, const std::string& aError = {} )
{
    json out = { { "ok", aExitCode == CLI::EXIT_CODES::OK }, { "exitCode", aExitCode },
                 { "messages", aReporter.Json() }, { "report", nullptr }, { "files", json::array() } };

    if( !aError.empty() )
        out["error"] = aError;

    return out;
}

} // namespace


std::string SHAREDCOPPER::ImportBoard( const std::string& aInput, const std::string& aFormat, const std::string& aOutDir )
{
    REPORT_COLLECTOR reporter;
    wxFileName       input( wxString::FromUTF8( aInput ) );
    wxString         outDir = wxString::FromUTF8( aOutDir );

    if( !input.FileExists() )
        return reply( CLI::EXIT_CODES::ERR_INVALID_INPUT_FILE, reporter, "no such file" ).dump();

    wxFileName board( outDir, input.GetName(), FILEEXT::KiCadPcbFileExtension );
    board.MakeAbsolute();

    wxFileName reportFile( wxFileName::GetTempDir(), wxS( "sharedcopper-import-report.json" ) );
    wxRemoveFile( reportFile.GetFullPath() );

    CLI::PCB_IMPORT_COMMAND  command;
    std::vector<std::string> args = { "import",
                                      "--format", aFormat,
                                      "--report-format", "json",
                                      "--report-file", std::string( reportFile.GetFullPath().utf8_str() ),
                                      "--output", std::string( board.GetFullPath().utf8_str() ),
                                      aInput };

    try
    {
        // (kicad-cli parses its arguments in the C locale)
        LOCALE_IO dummy;
        command.GetArgParser().parse_args( args );
    }
    catch( const std::exception& e )
    {
        return reply( CLI::EXIT_CODES::ERR_ARGS, reporter, e.what() ).dump();
    }

    // The project the import runs in, at the output's place, as the job would load transiently: kept
    // loaded so its settings (net classes, design settings the importer read) can be saved after.
    wxFileName pro( board );
    pro.SetExt( FILEEXT::ProjectFileExtension );
    SETTINGS_MANAGER& mgr = Pgm().GetSettingsManager();
    mgr.LoadProject( pro.GetFullPath(), true );
    PROJECT* project = mgr.GetProject( pro.GetFullPath() );

    if( !project )
        return reply( CLI::EXIT_CODES::ERR_UNKNOWN, reporter, "could not make a project for the import" ).dump();

    // KICAD_WEB_SEED: UUIDs from this seed, so the test can compare every build's output byte for byte.
    // Unset everywhere else: converted boards get random UUIDs, as from the desktop.
    if( const char* seed = std::getenv( "KICAD_WEB_SEED" ) )
        KIID::SeedGenerator( static_cast<unsigned int>( std::strtoul( seed, nullptr, 10 ) ) );

    IMPORT_KIFACE kiface( reporter );
    IMPORT_KIWAY  kiway( kiface );
    int           code;

    try
    {
        code = command.Perform( kiway );
    }
    catch( const std::exception& e )
    {
        mgr.UnloadProject( project, false );
        return reply( CLI::EXIT_CODES::ERR_UNKNOWN, reporter, e.what() ).dump();
    }
    catch( const IO_ERROR& e )
    {
        mgr.UnloadProject( project, false );
        return reply( CLI::EXIT_CODES::ERR_UNKNOWN, reporter, std::string( e.What().utf8_str() ) ).dump();
    }

    if( code == CLI::EXIT_CODES::OK && !mgr.SaveProject( pro.GetFullPath(), project ) )
        reporter.Report( wxS( "the project file could not be saved" ), RPT_SEVERITY_WARNING );

    mgr.UnloadProject( project, false );

    json out = reply( code, reporter );

    if( reportFile.FileExists() )
    {
        json report = json::parse( readFile( reportFile.GetFullPath() ), nullptr, false );

        if( !report.is_discarded() )
            out["report"] = report;

        wxRemoveFile( reportFile.GetFullPath() );
    }

    if( code != CLI::EXIT_CODES::OK )
        return out.dump();

    wxArrayString found;
    wxDir::GetAllFiles( outDir, &found, wxEmptyString, wxDIR_FILES | wxDIR_DIRS );
    found.Sort();

    for( const wxString& path : found )
    {
        wxFileName fn( path );

        // the editor's per-user state, nothing of the import
        if( fn.GetExt() == FILEEXT::ProjectLocalSettingsFileExtension )
            continue;

        fn.MakeRelativeTo( outDir );
        std::string data = readFile( path );
        out["files"].push_back( { { "name", std::string( fn.GetFullPath( wxPATH_UNIX ).utf8_str() ) },
                                  { "data", wxBase64Encode( data.data(), data.size() ).ToStdString() } } );
    }

    return out.dump();
}
