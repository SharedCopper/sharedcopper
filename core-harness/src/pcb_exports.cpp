/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: kicad-cli's board exports on a loaded board (pcb_exports.h). kicad-cli's command objects
 * (kicad/cli/command_pcb_export_*.cpp, command_export_bom.cpp) parse the options as kicad-cli's argument
 * parser does and send their job through the headless KIWAY; RunPcbJob() runs it with KiCad's PCB_EXPORT_JOBS
 * (KiCad patch 0081) on this call's board. Compiled against pcbnew's headers.
 */

#include "pcb_exports.h"
#include "autoroute.h"
#include "color_themes.h"
#include "drawing_sheets.h"
#include "harness.h"
#include "headless_app.h"
#include "jobset_type.h"
#include "pcb_drc.h"
#include "report_collector.h"

#include <cli/command_export_bom.h>
#include <cli/command_pcb_export_drill.h>
#include <cli/command_pcb_export_dxf.h>
#include <cli/command_pcb_export_gencad.h>
#include <cli/command_pcb_export_gerbers.h>
#include <cli/command_pcb_export_hpgl.h>
#include <cli/command_pcb_export_hyperlynx.h>
#include <cli/command_pcb_export_ipc2581.h>
#include <cli/command_pcb_export_ipcd356.h>
#include <cli/command_pcb_export_odb.h>
#include <cli/command_pcb_export_pdf.h>
#include <cli/command_pcb_export_png.h>
#include <cli/command_pcb_export_pos.h>
#include <cli/command_pcb_export_ps.h>
#include <cli/command_pcb_export_stackup.h>
#include <cli/command_pcb_export_stats.h>
#include <cli/command_pcb_export_svg.h>
#include <cli/command_pcb_render.h>
#include <cli/exit_codes.h>

#include <board.h>
#include <exporters/place_file_exporter.h>
#include <footprint.h>
#include <jobs/job.h>
#include <jobs/job_export_pcb_gerbers.h>
#include <jobs/job_export_pcb_plot.h>
#include <jobs/job_export_pcb_specctra_dsn.h>
#include <jobs/job_pcb_drc.h>
#include <locale_io.h>
#include <pcb_plot_params.h>
#include <pcb_export_jobs.h>
#include <string_utils.h>

#include <nlohmann/json.hpp>
#include <wx/base64.h>
#include <wx/dir.h>
#include <wx/filename.h>

#include <atomic>
#include <cstdio>
#include <fcntl.h>
#include <unistd.h>
#include <fstream>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <sstream>

using json = nlohmann::json;

namespace
{

/// The PcbExportJob() call in progress: the board its job runs on, where its files go, what KiCad reports
struct EXPORT_CALL
{
    int                        handle = 0;
    BOARD*                     board = nullptr;
    wxString                   dir;
    SHAREDCOPPER::REPORT_COLLECTOR reporter;
    std::vector<wxString>      outputs;
    bool                       ran = false;

    /// Not to run: what the job is in a jobset (PcbJobsetSettings())
    json* entry = nullptr;

    /// For a jobset's DRC: the schematic it compares with (0: none), and where the official footprints are
    int         sch = 0;
    std::string libRoot;
};

EXPORT_CALL*     g_call = nullptr;
std::atomic<int> g_serial{ 0 };


json errorReply( const std::string& aError )
{
    return json{ { "ok", false }, { "exitCode", CLI::EXIT_CODES::ERR_ARGS }, { "error", aError },
                 { "report", json::array() }, { "files", json::array() } };
}


std::string readFile( const wxString& aPath )
{
    std::ifstream      in( aPath.ToStdString( wxConvUTF8 ), std::ios::binary );
    std::ostringstream ss;
    ss << in.rdbuf();
    return ss.str();
}


std::string base64( const std::string& aBytes )
{
    return wxBase64Encode( aBytes.data(), aBytes.size() ).ToStdString();
}


/// What kicad-cli writes to stderr while it runs: a command's refusal of its options before any job (HPGL, a
/// board file that is not there) is only printed there
class STDERR_CAPTURE
{
public:
    explicit STDERR_CAPTURE( const wxString& aPath ) : m_path( aPath.ToStdString( wxConvUTF8 ) )
    {
        fflush( stderr );
        m_saved = dup( 2 );
        int fd = open( m_path.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0644 );

        if( m_saved >= 0 && fd >= 0 && dup2( fd, 2 ) >= 0 )
            m_active = true;

        if( fd >= 0 )
            close( fd );
    }

    /// Restore stderr; what was written
    std::string Finish()
    {
        if( !m_active )
            return {};

        fflush( stderr );
        dup2( m_saved, 2 );
        close( m_saved );
        m_active = false;

        std::string text = readFile( wxString::FromUTF8( m_path ) );
        remove( m_path.c_str() );
        return text;
    }

    ~STDERR_CAPTURE() { Finish(); }

private:
    std::string m_path;
    int         m_saved = -1;
    bool        m_active = false;
};


using MAKE_COMMAND = std::function<std::unique_ptr<CLI::COMMAND>()>;
using RUN_JOB = int ( PCB_EXPORT_JOBS::* )( JOB* );

/// The exports a build added (AddPcbExport): commands by name, jobs by type
std::map<std::string, MAKE_COMMAND>& addedCommands()
{
    static std::map<std::string, MAKE_COMMAND> commands;
    return commands;
}


std::map<std::string, RUN_JOB>& addedJobs()
{
    static std::map<std::string, RUN_JOB> jobs;
    return jobs;
}


/// kicad-cli's `pcb export` commands this core runs, and `pcb render`, as kicad_cli.cpp makes them
std::unique_ptr<CLI::COMMAND> makeCommand( const std::string& aName )
{
    static const std::map<std::string, std::function<std::unique_ptr<CLI::COMMAND>()>> commands = {
        { "bom", [] { return std::make_unique<CLI::EXPORT_BOM_COMMAND>( KIWAY::FACE_PCB ); } },
        { "drill", [] { return std::make_unique<CLI::PCB_EXPORT_DRILL_COMMAND>(); } },
        { "dxf", [] { return std::make_unique<CLI::PCB_EXPORT_DXF_COMMAND>(); } },
        { "gencad", [] { return std::make_unique<CLI::PCB_EXPORT_GENCAD_COMMAND>(); } },
        { "gerbers", [] { return std::make_unique<CLI::PCB_EXPORT_GERBERS_COMMAND>(); } },
        { "hpgl", [] { return std::make_unique<CLI::PCB_EXPORT_HPGL_COMMAND>(); } },
        { "hyperlynx", [] { return std::make_unique<CLI::PCB_EXPORT_HYPERLYNX_COMMAND>(); } },
        { "ipc2581", [] { return std::make_unique<CLI::PCB_EXPORT_IPC2581_COMMAND>(); } },
        { "ipcd356", [] { return std::make_unique<CLI::PCB_EXPORT_IPCD356_COMMAND>(); } },
        { "odb", [] { return std::make_unique<CLI::PCB_EXPORT_ODB_COMMAND>(); } },
        { "pdf", [] { return std::make_unique<CLI::PCB_EXPORT_PDF_COMMAND>(); } },
        { "png", [] { return std::make_unique<CLI::PCB_EXPORT_PNG_COMMAND>(); } },
        { "pos", [] { return std::make_unique<CLI::PCB_EXPORT_POS_COMMAND>(); } },
        { "ps", [] { return std::make_unique<CLI::PCB_EXPORT_PS_COMMAND>(); } },
        { "render", [] { return std::make_unique<CLI::PCB_RENDER_COMMAND>(); } },
        { "stackup", [] { return std::make_unique<CLI::PCB_EXPORT_STACKUP_COMMAND>(); } },
        { "stats", [] { return std::make_unique<CLI::PCB_EXPORT_STATS_COMMAND>(); } },
        { "svg", [] { return std::make_unique<CLI::PCB_EXPORT_SVG_COMMAND>(); } },
    };

    if( auto it = commands.find( aName ); it != commands.end() )
        return it->second();

    auto added = addedCommands().find( aName );
    return added == addedCommands().end() ? nullptr : added->second();
}


/// pcbnew's File > Export > Footprint Associations (its RecreateCmpFile() needs the editor's window for the name alone)
std::string footprintAssociations( const BOARD& aBoard )
{
    auto text = []( const wxString& aText ) { return std::string( aText.utf8_str() ); };
    auto named = [&]( const wxString& aText, const char* aNone ) { return aText.empty() ? std::string( aNone ) : text( aText ); };

    std::string out = "Cmp-Mod V01 Created by PcbNew   date = " + text( GetISO8601CurrentDateTime() ) + "\n";

    for( const FOOTPRINT* fp : aBoard.Footprints() )
    {
        out += "\nBeginCmp\nTimeStamp = " + text( fp->m_Uuid.AsString() ) + "\nPath = " + text( fp->GetPath().AsString() )
               + "\nReference = " + named( fp->GetReference(), "[NoRef]" ) + ";\nValeurCmp = "
               + named( fp->GetValue(), "[NoVal]" ) + ";\nIdModule  = " + std::string( fp->GetFPID().Format().c_str() )
               + ";\nEndCmp\n";
    }

    return out + "\nEndListe\n";
}


/// The board files of pcbnew's File menu that no kicad-cli command writes, or whose text the core has at hand
/// (autoroute.h's DSN). Nothing for another command.
std::optional<json> fileMenuExport( int aHandle, BOARD& aBoard, const std::string& aCommand, const std::string& aOptionsJson )
{
    json opts = json::parse( aOptionsJson.empty() ? "{}" : aOptionsJson, nullptr, false );

    if( !opts.is_object() )
        opts = json::object();

    std::string text, ext;

    if( aCommand == "specctra" )
    {
        const json dsn = json::parse( SHAREDCOPPER::AutorouteExportDsn( aHandle, "{}" ) );

        if( !dsn.contains( "dsn" ) )
            return errorReply( dsn.value( "error", std::string( "the DSN export failed" ) ) );

        text = dsn["dsn"].get<std::string>();
        ext = "dsn";
    }
    else if( aCommand == "footprint-report" )
    {
        // DIALOG_GEN_FOOTPRINT_POSITION::CreateFiles()'s report
        PLACE_FILE_EXPORTER exporter( &aBoard, opts.value( "units", std::string( "mm" ) ) != "in", false, false, false, false,
                                      true, true, false, true, false );
        exporter.SetVariant( aBoard.GetCurrentVariant() );
        text = exporter.GenReportData();
        ext = "rpt";
    }
    else if( aCommand == "footprint-associations" )
    {
        text = footprintAssociations( aBoard );
        ext = "cmp";
    }
    else
    {
        return std::nullopt;
    }

    const std::string name( wxFileName( aBoard.GetFileName() ).GetName().utf8_str() );

    return json{ { "ok", true }, { "exitCode", CLI::EXIT_CODES::OK }, { "report", json::array() },
                 { "files", { { { "name", ( name.empty() ? "board" : name ) + "." + ext }, { "data", base64( text ) } } } } };
}


/// The options as kicad-cli's arguments: a switch as --name, a value as --name value, an array as the option
/// repeated, define-var's object as --define-var NAME=value each
bool arguments( const std::string& aCommand, const std::string& aJson, const std::string& aInput,
                std::vector<std::string>* aArgs, std::string* aError )
{
    json in = json::parse( aJson.empty() ? "{}" : aJson, nullptr, false );

    if( !in.is_object() )
    {
        *aError = "expected a JSON object";
        return false;
    }

    // A theme that kicad-cli doesn't know by name (a canvas's, or theme-colors: a color theme file's text)
    if( in.contains( "theme" ) || in.contains( "theme-colors" ) )
    {
        const json name = in.value( "theme", json( "" ) );
        const json colors = in.value( "theme-colors", json( "" ) );

        if( !name.is_string() || !colors.is_string() )
        {
            *aError = "option 'theme' has the wrong type";
            return false;
        }

        in["theme"] = SHAREDCOPPER::PlotThemeName( name, colors, false, aError );
        in.erase( "theme-colors" );

        if( !aError->empty() )
            return false;
    }

    aArgs->push_back( aCommand );

    for( const auto& [key, value] : in.items() )
    {
        if( key.empty() || key[0] == '-' || key == "input" || key == "output" || key == "help" )
        {
            *aError = "option '" + key + "' cannot be given";
            return false;
        }

        std::string flag = "--" + key;

        if( value.is_boolean() )
        {
            if( value.get<bool>() )
                aArgs->push_back( flag );
        }
        else if( value.is_string() )
        {
            aArgs->insert( aArgs->end(), { flag, value.get<std::string>() } );
        }
        else if( value.is_number_integer() )
        {
            aArgs->insert( aArgs->end(), { flag, std::to_string( value.get<long long>() ) } );
        }
        else if( value.is_number() )
        {
            aArgs->insert( aArgs->end(), { flag, value.dump() } );
        }
        else if( value.is_array() )
        {
            for( const json& v : value )
            {
                if( !v.is_string() )
                {
                    *aError = "option '" + key + "' takes strings";
                    return false;
                }

                aArgs->insert( aArgs->end(), { flag, v.get<std::string>() } );
            }
        }
        else if( value.is_object() && key == "define-var" )
        {
            for( const auto& [name, v] : value.items() )
            {
                if( !v.is_string() )
                {
                    *aError = "define-var's values are strings";
                    return false;
                }

                aArgs->insert( aArgs->end(), { flag, name + "=" + v.get<std::string>() } );
            }
        }
        else
        {
            *aError = "option '" + key + "' has the wrong type";
            return false;
        }
    }

    // `pcb render` takes its image format from the output file's extension (and refuses without one): a PNG in
    // the call's folder (a relative output is the job's temp output directory's)
    if( aCommand == "render" )
        aArgs->insert( aArgs->end(), { "--output", "render.png" } );

    aArgs->push_back( aInput );
    return true;
}

/// Where @a aJob writes: the name in its settings, or the board's with @a aSuffix
wxString outputFile( JOB& aJob, PCB_EXPORT_JOBS& aJobs, BOARD& aBoard, const wxString& aSuffix )
{
    if( aJob.GetConfiguredOutputPath().IsEmpty() )
        aJob.SetWorkingOutputPath( wxFileName( aBoard.GetFileName() ).GetName() + aSuffix );

    const wxString path = aJobs.resolveJobOutputPath( &aJob, &aBoard );
    wxFileName::Mkdir( wxFileName( path ).GetPath(), wxS_DIR_DEFAULT, wxPATH_MKDIR_FULL );
    return path;
}


/// PCBNEW_JOBS_HANDLER::JobExportSpecctraDsn(), with the text of pcbnew's File > Export here
int exportSpecctra( EXPORT_CALL& aCall, JOB& aJob, PCB_EXPORT_JOBS& aJobs )
{
    const wxString path = outputFile( aJob, aJobs, *aCall.board, wxS( ".dsn" ) );
    const json     dsn = json::parse( SHAREDCOPPER::AutorouteExportDsn( aCall.handle, "{}" ) );

    if( !dsn.contains( "dsn" ) )
    {
        aCall.reporter.Report( wxString::FromUTF8( dsn.value( "error", std::string( "The export failed." ) ) ),
                               RPT_SEVERITY_ERROR );
        return CLI::EXIT_CODES::ERR_UNKNOWN;
    }

    std::ofstream out( path.ToStdString( wxConvUTF8 ), std::ios::binary );
    out << dsn["dsn"].get<std::string>();
    aJob.AddOutput( path );
    return out.good() ? CLI::EXIT_CODES::OK : CLI::EXIT_CODES::ERR_INVALID_OUTPUT_CONFLICT;
}


/// What a plot's job finds out only when it runs, for a jobset, which has the result: the layers that kicad-cli's options
/// name, and for `board-plot-params` the board's own plot settings (as DIALOG_PLOT gives them to a job)
void settleLayers( JOB& aJob, const PCB_EXPORT_JOBS& aJobs, BOARD& aBoard )
{
    auto* plot = dynamic_cast<JOB_EXPORT_PCB_PLOT*>( &aJob );

    if( !plot )
        return;

    if( plot->m_argLayers && !plot->m_argLayers->empty() )
        plot->m_plotLayerSequence = aJobs.convertLayerArg( plot->m_argLayers.value(), &aBoard );

    if( plot->m_argCommonLayers )
        plot->m_plotOnAllLayersSequence = aJobs.convertLayerArg( plot->m_argCommonLayers.value(), &aBoard );

    auto* gerbers = dynamic_cast<JOB_EXPORT_PCB_GERBERS*>( plot );

    if( !gerbers || !gerbers->m_useBoardPlotParams )
        return;

    const PCB_PLOT_PARAMS& board = aBoard.GetPlotOptions();
    gerbers->m_disableApertureMacros = board.GetDisableGerberMacros();
    gerbers->m_useProtelFileExtension = board.GetUseGerberProtelExtensions();
    gerbers->m_useX2Format = board.GetUseGerberX2format();
    gerbers->m_includeNetlistAttributes = board.GetIncludeGerberNetlistInfo();
    gerbers->m_precision = board.GetGerberPrecision();
    gerbers->m_createJobsFile = board.GetCreateGerberJobFile();
    gerbers->m_subtractSolderMaskFromSilk = board.GetSubtractMaskFromSilk();
    gerbers->m_useDrillOrigin = board.GetUseAuxOrigin();
    gerbers->m_crossoutDNPFPsOnFabLayers = board.GetCrossoutDNPFPsOnFabLayers();
    gerbers->m_hideDNPFPsOnFabLayers = board.GetHideDNPFPsOnFabLayers();
    gerbers->m_sketchDNPFPsOnFabLayers = board.GetSketchDNPFPsOnFabLayers();
    gerbers->m_sketchPadsOnFabLayers = board.GetSketchPadsOnFabLayers();
    gerbers->m_plotDrawingSheet = board.GetPlotFrameRef();
    gerbers->m_plotPadNumbers = board.GetPlotPadNumbers();
    gerbers->m_plotFootprintValues = board.GetPlotValue();
    gerbers->m_plotRefDes = board.GetPlotReference();
    gerbers->m_plotLayerSequence = LSET( ( board.GetLayerSelection() & LSET::AllNonCuMask() )
                                         | ( aBoard.GetEnabledLayers() & LSET::AllCuMask() ) )
                                           .SeqStackupForPlotting();
    gerbers->m_plotAllCopperLayers = true;
    gerbers->m_plotOnAllLayersSequence = board.GetPlotOnAllLayersSequence();
}


int runDrc( EXPORT_CALL& aCall, JOB_PCB_DRC& aJob, PCB_EXPORT_JOBS& aJobs )
{
    const bool     asJson = aJob.m_format == JOB_PCB_DRC::OUTPUT_FORMAT::JSON;
    const wxString path = outputFile( aJob, aJobs, *aCall.board, asJson ? wxS( "-drc.json" ) : wxS( "-drc.rpt" ) );

    return SHAREDCOPPER::PcbDrcJob( aCall.handle, aCall.sch, aJob, path, aCall.libRoot, aCall.reporter );
}


/// Run @a aRun, which sends a job to RunPcbJob() for @a aCall, in a scratch folder of its own: the reply, with every
/// file it wrote
json runInScratch( EXPORT_CALL& aCall, const std::function<int()>& aRun )
{
    BOARD* board = aCall.board;

    // ${KIPRJMOD} as this board's folder, not the first project's (harness.h): the models it names in its own
    // folder (the 3D render, STEP, ...)
    SHAREDCOPPER::PROJECT_DIR_ENV projectDir( board->GetProject() ? wxFileName( board->GetProject()->GetProjectFullName() ).GetPath() : wxString() );

    aCall.dir = wxFileName::GetTempDir() + wxString::Format( wxS( "/sharedcopper-pcb-export-%d" ), ++g_serial );
    wxFileName::Mkdir( aCall.dir, wxS_DIR_DEFAULT, wxPATH_MKDIR_FULL );

    int            code;
    STDERR_CAPTURE stderrText( aCall.dir + wxS( ".stderr" ) );
    g_call = &aCall;

    try
    {
        code = aRun();
    }
    catch( const std::exception& e )
    {
        g_call = nullptr;
        stderrText.Finish();
        wxFileName::Rmdir( aCall.dir, wxPATH_RMDIR_RECURSIVE );
        return errorReply( e.what() );
    }

    g_call = nullptr;

    // (a "drawing-sheet" option was read into the board's)
    SHAREDCOPPER::ReloadDrawingSheet( board );

    std::string printed = stderrText.Finish();

    // Every file the job wrote, by its path in the folder (ODB++ uncompressed is a folder tree), and any it
    // listed as an output outside the folder (an absolute path in the options), by name
    json          files = json::array();
    wxArrayString found;
    wxDir::GetAllFiles( aCall.dir, &found, wxEmptyString, wxDIR_FILES | wxDIR_DIRS );
    found.Sort();

    for( const wxString& path : found )
    {
        wxFileName fn( path );
        fn.MakeRelativeTo( aCall.dir );
        files.push_back( { { "name", std::string( fn.GetFullPath( wxPATH_UNIX ).utf8_str() ) },
                           { "data", base64( readFile( path ) ) } } );
    }

    for( const wxString& path : aCall.outputs )
    {
        wxFileName fn( path );

        if( !fn.IsAbsolute() || fn.GetFullPath().StartsWith( aCall.dir + wxS( "/" ) ) || !fn.FileExists() )
            continue;

        files.push_back( { { "name", std::string( fn.GetFullName().utf8_str() ) },
                           { "data", base64( readFile( path ) ) } } );
        wxRemoveFile( path );
    }

    wxFileName::Rmdir( aCall.dir, wxPATH_RMDIR_RECURSIVE );

    json reply = { { "ok", code == CLI::EXIT_CODES::OK }, { "exitCode", code }, { "report", aCall.reporter.Json() },
                   { "files", files } };

    // kicad-cli's refusals before the job come only as what it prints
    while( !printed.empty() && ( printed.back() == '\n' || printed.back() == '\r' ) )
        printed.pop_back();

    if( !aCall.ran && code != CLI::EXIT_CODES::OK )
        reply["error"] = printed.empty() ? "kicad-cli refused the options (exit code " + std::to_string( code ) + ")"
                                         : printed;
    else if( !printed.empty() )
        reply["stderr"] = printed;

    return reply;
}


/// kicad-cli's command @a aCommand with its options read, or null with why
std::unique_ptr<CLI::COMMAND> parsedCommand( const BOARD& aBoard, const std::string& aCommand,
                                             const std::string& aOptionsJson, std::string* aError )
{
    std::unique_ptr<CLI::COMMAND> command = makeCommand( aCommand );

    if( !command )
    {
        *aError = "unknown export '" + aCommand + "'";
        return nullptr;
    }

    std::vector<std::string> args;

    if( !arguments( aCommand, aOptionsJson, std::string( aBoard.GetFileName().utf8_str() ), &args, aError ) )
        return nullptr;

    try
    {
        // (kicad-cli parses its arguments in the C locale)
        LOCALE_IO dummy;
        command->GetArgParser().parse_args( args );
    }
    catch( const std::exception& e )
    {
        *aError = e.what();
        return nullptr;
    }

    return command;
}

} // namespace


int SHAREDCOPPER::RunPcbJob( JOB* aJob, REPORTER* aReporter, PROGRESS_REPORTER* aProgressReporter )
{
    if( !g_call )
        return CLI::EXIT_CODES::ERR_UNKNOWN;

    EXPORT_CALL& call = *g_call;
    call.ran = true;


    // The job's outputs go into the call's folder, as a jobset's do into its output folder
    aJob->SetTempOutputDirectory( call.dir );
    aJob->ClearExistingOutputs();

    int handle = call.handle;
    PCB_EXPORT_JOBS jobs(
            &call.reporter, aProgressReporter,
            [&call]( const wxString& )
            {
                return call.board;
            },
            [handle]( BOARD* )
            {
                return SHAREDCOPPER::GetToolManager( handle );
            } );

    // PCBNEW_JOBS_HANDLER's registrations for these jobs
    static const std::map<std::string, RUN_JOB> run = {
        { "bom", &PCB_EXPORT_JOBS::JobExportBom },
        { "svg", &PCB_EXPORT_JOBS::JobExportSvg },
        { "gencad", &PCB_EXPORT_JOBS::JobExportGencad },
        { "dxf", &PCB_EXPORT_JOBS::JobExportDxf },
        { "pdf", &PCB_EXPORT_JOBS::JobExportPdf },
        { "png", &PCB_EXPORT_JOBS::JobExportPng },
        { "ps", &PCB_EXPORT_JOBS::JobExportPs },
        { "stats", &PCB_EXPORT_JOBS::JobExportStats },
        { "stackup", &PCB_EXPORT_JOBS::JobExportStackup },
        { "hyperlynx", &PCB_EXPORT_JOBS::JobExportHyperlynx },
        { "gerber", &PCB_EXPORT_JOBS::JobExportGerber },
        { "gerbers", &PCB_EXPORT_JOBS::JobExportGerbers },
        { "drill", &PCB_EXPORT_JOBS::JobExportDrill },
        { "pos", &PCB_EXPORT_JOBS::JobExportPos },
        { "ipc2581", &PCB_EXPORT_JOBS::JobExportIpc2581 },
        { "ipcd356", &PCB_EXPORT_JOBS::JobExportIpcD356 },
        { "odb", &PCB_EXPORT_JOBS::JobExportOdb },
        { "render", &PCB_EXPORT_JOBS::JobExportRender },
    };

    if( call.entry )
    {
        settleLayers( *aJob, jobs, *call.board );
        *call.entry = JobsetEntry( *aJob, KIWAY::FACE_PCB );
        return CLI::EXIT_CODES::OK;
    }

    if( auto* drc = dynamic_cast<JOB_PCB_DRC*>( aJob ) )
        return runDrc( call, *drc, jobs );

    if( dynamic_cast<JOB_EXPORT_PCB_SPECCTRA_DSN*>( aJob ) )
        return exportSpecctra( call, *aJob, jobs );

    RUN_JOB fn = nullptr;

    if( auto it = run.find( aJob->GetType() ); it != run.end() )
        fn = it->second;
    else if( auto added = addedJobs().find( aJob->GetType() ); added != addedJobs().end() )
        fn = added->second;

    if( !fn )
    {
        call.reporter.Report( wxString::Format( wxS( "The '%s' job does not run here\n" ), aJob->GetType() ),
                              RPT_SEVERITY_ERROR );
        return CLI::EXIT_CODES::ERR_UNKNOWN;
    }

    int code = ( jobs.*fn )( aJob );

    for( const JOB_OUTPUT& output : aJob->GetOutputs() )
        call.outputs.push_back( output.m_outputPath );

    return code;
}


void SHAREDCOPPER::WarnPcbExport( const std::string& aText )
{
    if( g_call )
        g_call->reporter.Report( wxString::FromUTF8( aText ), RPT_SEVERITY_WARNING );
}


void SHAREDCOPPER::AddPcbExport( const std::string& aCommand, std::function<std::unique_ptr<CLI::COMMAND>()> aMake,
                                 const std::string& aJobType, int ( PCB_EXPORT_JOBS::*aRun )( JOB* ) )
{
    addedCommands()[aCommand] = std::move( aMake );
    addedJobs()[aJobType] = aRun;
}


std::string SHAREDCOPPER::PcbExportJob( int aBoard, const std::string& aCommand, const std::string& aOptionsJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorReply( "bad board handle" ).dump();

    if( std::optional<json> made = fileMenuExport( aBoard, *board, aCommand, aOptionsJson ) )
        return made->dump();

    std::string                   err;
    std::unique_ptr<CLI::COMMAND> command = parsedCommand( *board, aCommand, aOptionsJson, &err );

    if( !command )
        return errorReply( err ).dump();

    EXPORT_CALL call;
    call.handle = aBoard;
    call.board = board;
    return runInScratch( call, [&] { return command->Perform( *HeadlessKiway() ); } ).dump();
}


std::string SHAREDCOPPER::PcbJobsetSettings( int aBoard, const std::string& aCommand, const std::string& aOptionsJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorReply( "bad board handle" ).dump();

    // (pcbnew's File > Export: no kicad-cli command fills this job)
    if( aCommand == "specctra" )
        return JobsetEntry( JOB_EXPORT_PCB_SPECCTRA_DSN(), KIWAY::FACE_PCB ).dump();

    std::string                   err;
    std::unique_ptr<CLI::COMMAND> command = parsedCommand( *board, aCommand, aOptionsJson, &err );

    if( !command )
        return errorReply( err ).dump();

    json        entry;
    EXPORT_CALL call;
    call.handle = aBoard;
    call.board = board;
    call.entry = &entry;

    const json ran = runInScratch( call, [&] { return command->Perform( *HeadlessKiway() ); } );
    return ( entry.is_null() ? ran : entry ).dump();
}


std::string SHAREDCOPPER::PcbJobsetJob( int aBoard, int aSch, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board )
        return errorReply( "bad board handle" ).dump();

    std::string          err;
    std::unique_ptr<JOB> job = MakeJobsetJob( in, KIWAY::FACE_PCB, &err );

    if( !job )
        return errorReply( err ).dump();

    EXPORT_CALL call;
    call.handle = aBoard;
    call.board = board;
    call.sch = aSch;
    call.libRoot = in.value( "libRoot", std::string() );
    return runInScratch( call, [&] { return RunPcbJob( job.get(), nullptr, nullptr ); } ).dump();
}
