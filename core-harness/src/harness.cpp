/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper core harness: the engine calls, following kicad-cli's code paths so outputs can be
 * compared byte for byte (pcbnew/pcbnew_jobs_handler.cpp: getBoard, JobUpgrade, JobExportDrc).
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "harness.h"
#include "board_fields_table.h"
#include "board_tables.h"
#include "board_page.h"
#include "collab.h"
#include "drc_libraries.h"
#include "headless_app.h"
#include "design_rules.h"
#include "board_render.h"
#include "pcb_drawing.h"
#include "pcb_constraints.h"
#include "pcb_measure.h"
#include "point_edit.h"
#include "project_file.h"
#include "router.h"
#include "selection.h"
#include "view_controls.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <board_loader.h>
#include <board_tables/generated_table_refresh.h>
#include <build_version.h>
#include <drawing_sheet/ds_proxy_view_item.h>
#include <drc/drc_engine.h>
#include <drc/drc_item.h>
#include <drc/drc_report.h>
#include <drc/drc_test_provider.h>
#include <downgrade/board_downgrade.h>
#include <project/project_file_downgrade.h>
#include <footprint.h>
#include <footprint_library_adapter.h>
#include <generators_mgr.h>
#include <kiface_base.h>
#include <pad.h>
#include <pcb_generator.h>
#include <pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.h>
#include <pcb_io/pcb_io_mgr.h>
#include <pcb_marker.h>
#include <pcb_track.h>
#include <pgm_base.h>
#include <project.h>
#include <project_pcb.h>
#include <reporter.h>
#include <settings/settings_manager.h>
#include <string_utils.h>
#include <tool/tool_manager.h>
#include <tools/generator_tool.h>
#include <tools/zone_filler_tool.h>
#include <wildcards_and_files_ext.h>
#include <zone.h>

#include <wx/filename.h>

#include <nlohmann/json.hpp>

#include <chrono>
#include <map>
#include <memory>
#include <optional>
#include <sstream>

namespace
{
using CLOCK = std::chrono::steady_clock;

double msSince( CLOCK::time_point aStart )
{
    return std::chrono::duration<double, std::milli>( CLOCK::now() - aStart ).count();
}


struct SESSION
{
    std::unique_ptr<BOARD>                       board;
    std::unique_ptr<SHAREDCOPPER::WEB_VIEW_CONTROLS> controls; ///< pointer input for interactive tools
    std::unique_ptr<TOOL_MANAGER>                tools;
    KIGFX::VIEW*                                 view = nullptr;
    std::map<std::string, double>      timings;

    /// What the generator tool's router was set up for (GetGeneratorTool())
    BOARD*       generatorBoard = nullptr;
    KIGFX::VIEW* generatorView = nullptr;
};

std::map<int, std::unique_ptr<SESSION>> g_sessions;
int                                     g_nextHandle = 1;


SESSION* session( int aHandle )
{
    auto it = g_sessions.find( aHandle );

    if( it == g_sessions.end() )
        return nullptr;

    // Each document has a drawing sheet of its own (drawing_sheets.h): this one's is KiCad's now
    if( BOARD* board = it->second->board.get(); board && board->GetProject() && !board->IsFootprintHolder() )
        SHAREDCOPPER::UseDrawingSheet( SHAREDCOPPER::BoardDrawingSheet( *board ) );

    return it->second.get();
}


std::string jsonEscape( const std::string& aIn )
{
    std::string out;

    for( char c : aIn )
    {
        switch( c )
        {
        case '"':  out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\n': out += "\\n"; break;
        default:   out += c;
        }
    }

    return out;
}


std::string timingsJson( const SESSION& aSession )
{
    std::ostringstream os;
    os << "{";
    bool first = true;

    for( const auto& [name, ms] : aSession.timings )
    {
        os << ( first ? "" : "," ) << "\"" << name << "\":" << ms;
        first = false;
    }

    os << "}";
    return os.str();
}


/// pcbnew_jobs_handler.cpp getToolManager(), CLI branch.
TOOL_MANAGER* toolManager( SESSION& aSession )
{
    if( !aSession.tools )
        aSession.tools = std::make_unique<TOOL_MANAGER>();

    aSession.tools->SetEnvironment( aSession.board.get(), aSession.view, aSession.controls.get(),
                                    Kiface().KifaceSettings(), nullptr );
    return aSession.tools.get();
}


/// pcbnew_jobs_handler.cpp getDrawingSheetProxyView().
DS_PROXY_VIEW_ITEM* drawingSheetProxy( BOARD* aBrd )
{
    DS_PROXY_VIEW_ITEM* drawingSheet =
            new DS_PROXY_VIEW_ITEM( pcbIUScale, &aBrd->GetPageSettings(), aBrd->GetProject(),
                                    &aBrd->GetTitleBlock(), &aBrd->GetProperties() );

    drawingSheet->SetSheetName( std::string() );
    drawingSheet->SetSheetPath( std::string() );
    drawingSheet->SetIsFirstPage( true );
    drawingSheet->SetFileName( TO_UTF8( aBrd->GetFileName() ) );

    wxString currentVariant = aBrd->GetCurrentVariant();
    wxString variantDesc = aBrd->GetVariantDescription( currentVariant );
    drawingSheet->SetVariantName( TO_UTF8( currentVariant ) );
    drawingSheet->SetVariantDesc( TO_UTF8( variantDesc ) );

    return drawingSheet;
}


void fillAllZones( SESSION& aSession )
{
    TOOL_MANAGER* tools = toolManager( aSession );

    if( !tools->FindTool( ZONE_FILLER_TOOL_NAME ) )
        tools->RegisterTool( new ZONE_FILLER_TOOL );

    // kicad-cli runs jobs through KIWAY::ProcessJob() with no progress reporter, and a reporter
    // changes behaviour: CLI_PROGRESS_REPORTER::KeepRefreshing() returns false, which the zone
    // filler and the DRC cache generator treat as "cancelled".
    tools->GetTool<ZONE_FILLER_TOOL>()->FillAllZones( nullptr, nullptr, true );
}

} // namespace


namespace
{

/// An item's state names its board (the API's "parent"), whose id is made anew for each BOARD: with one id for all, the
/// state of an item is the same in every copy of a document, and a copy knows its own edit when the server sends it back.
/// The shapes a custom pad is made of have ids in its state, too, but none in the file: theirs come from the pad's.
void nameBoard( BOARD& aBoard )
{
    aBoard.SetUuidDirect( KIID( "5ca1ab1e-0000-4000-8000-000000000001" ) );

    for( FOOTPRINT* footprint : aBoard.Footprints() )
    {
        for( PAD* pad : footprint->Pads() )
        {
            pad->Padstack().ForEachUniqueLayer(
                    [&]( PCB_LAYER_ID aLayer )
                    {
                        const std::string prefix = pad->m_Uuid.AsStdString() + "/" + std::to_string( aLayer ) + "/";
                        int               index = 0;

                        for( const std::shared_ptr<PCB_SHAPE>& shape : pad->GetPrimitives( aLayer ) )
                            shape->SetUuidDirect( KIID::FromName( prefix + std::to_string( index++ ) ) );
                    } );
        }
    }
}

} // namespace


int SHAREDCOPPER::LoadBoard( const wxString& aPath, wxString* aError )
{
    auto              start = CLOCK::now();
    SETTINGS_MANAGER& settingsManager = Pgm().GetSettingsManager();

    // The custom rules the project file holds into <board>.kicad_dru, which KiCad's loader reads
    // (design_rules.h)
    WriteRulesForBoard( std::string( aPath.utf8_str() ) );

    // getBoard(): the project next to the board, loaded and made active.
    wxFileName pro = aPath;
    pro.SetExt( FILEEXT::ProjectFileExtension );
    pro.MakeAbsolute();

    PROJECT* project = settingsManager.GetProject( pro.GetFullPath() );

    if( !project )
    {
        // Only a first project is made active: making another active unloads the active one
        // (SETTINGS_MANAGER::LoadProject, "No MDI yet"), which would leave what was loaded with it
        // (a board, or a schematic: SchLoad makes its project active the same way) with a dangling
        // project, and the next call into it traps ("function signature mismatch"). Later documents
        // (a server holding several, a page's second board) get passive projects of their own.
        settingsManager.LoadProject( pro.GetFullPath(), !settingsManager.IsProjectOpenNotDummy() );
        project = settingsManager.GetProject( pro.GetFullPath() );
    }

    PCB_IO_MGR::PCB_FILE_T pluginType =
            PCB_IO_MGR::FindPluginTypeFromBoardPath( aPath, KICTL_KICAD_ONLY );

    if( !project || pluginType == PCB_IO_MGR::FILE_TYPE_NONE )
    {
        *aError = !project ? wxS( "no project" ) : wxS( "it isn't a KiCad board file (.kicad_pcb)" );
        return 0;
    }

    auto s = std::make_unique<SESSION>();

    // (KiCad's loader reads the project's drawing sheet into the instance there is)
    ReleaseDrawingSheet();

    try
    {
        s->board = BOARD_LOADER::Load( aPath, pluginType, project );
    }
    catch( const IO_ERROR& ioe )
    {
        *aError = ioe.What();
        return 0;
    }

    if( !s->board )
    {
        *aError = wxS( "Failed to load board" );
        return 0;
    }

    s->timings["load"] = msSince( start );
    nameBoard( *s->board );

    int handle = g_nextHandle++;
    g_sessions[handle] = std::move( s );
    return handle;
}


int SHAREDCOPPER::AdoptBoard( std::unique_ptr<BOARD> aBoard )
{
    auto s = std::make_unique<SESSION>();
    s->board = std::move( aBoard );
    nameBoard( *s->board );

    int handle = g_nextHandle++;
    g_sessions[handle] = std::move( s );
    return handle;
}


bool SHAREDCOPPER::UpgradeSave( int aHandle, const wxString& aOutPath, wxString* aError, bool aReloadOrder )
{
    SESSION* s = session( aHandle );

    if( !s )
        return false;

    auto start = CLOCK::now();

    try
    {
        if( aReloadOrder )
            RefreshBoardTables( *s->board );
        else
            RefreshGeneratedTables( *s->board );

        // A collaborative document's save: tracks in reload order (KiCad patch 0023) and teardrops with
        // their UUIDs (0063), so every copy that loads it names every item the same
        PCB_IO_KICAD_SEXPR io( CTL_FOR_BOARD | ( aReloadOrder ? CTL_TRACKS_IN_RELOAD_ORDER | CTL_TEARDROP_UUIDS : 0 ) );
        io.SaveBoard( aOutPath, *s->board );
    }
    catch( const IO_ERROR& ioe )
    {
        *aError = ioe.What();
        return false;
    }

    s->timings["upgrade_save"] = msSince( start );
    return true;
}


std::string SHAREDCOPPER::ProjectFileDowngrade( const std::string& aText, const std::string& aTarget )
{
    auto fail = []( const std::string& aError )
    { return nlohmann::json{ { "ok", false }, { "error", aError } }.dump(); };

    const DOWNGRADE_TARGET* target = aTarget.empty() ? &GetDowngradeTargets().front()
                                                     : FindDowngradeTarget( wxString::FromUTF8( aTarget ) );

    if( !target )
        return fail( "unknown target '" + aTarget + "'; valid: " + std::string( DowngradeTargetNames().utf8_str() ) );

    nlohmann::json doc = nlohmann::json::parse( aText, nullptr, false, true );

    if( !doc.is_object() )
        return fail( "the project file is not a KiCad project file (a JSON object)" );

    COMPATIBILITY_REPORT report;
    DowngradeProjectFileJson( doc, *target, report );

    nlohmann::json entries = nlohmann::json::array();

    for( const COMPAT_ENTRY& e : report.Entries() )
    {
        const char* bucket = e.m_bucket == DOWNGRADE_BUCKET::KEEP    ? "keep"
                             : e.m_bucket == DOWNGRADE_BUCKET::LOWER ? "lower"
                             : e.m_bucket == DOWNGRADE_BUCKET::DROP  ? "drop"
                                                                     : "block";
        entries.push_back( { { "bucket", bucket },
                             { "feature", std::string( e.m_feature.utf8_str() ) },
                             { "detail", std::string( e.m_detail.utf8_str() ) },
                             { "count", e.m_count } } );
    }

    return nlohmann::json{ { "ok", !report.IsBlocked() },
                           { "text", doc.dump( 2 ) + "\n" },
                           { "targetName", std::string( target->m_name.utf8_str() ) },
                           { "lossy", report.IsLossy() },
                           { "blocked", report.IsBlocked() },
                           { "entries", entries } }
            .dump();
}

std::string SHAREDCOPPER::ExportOlder( int aHandle, const wxString& aTarget, bool aDryRun, bool aForce,
                                       const wxString& aSrcPath, const wxString& aOutPath )
{
    SESSION* s = session( aHandle );

    if( !s )
        return "{\"ok\":false,\"error\":\"bad handle\"}";

    // pcbnew_jobs_handler.cpp JobDowngrade(), for a board file, no library folder, no variant.
    const DOWNGRADE_TARGET* target =
            aTarget.IsEmpty() ? &GetDowngradeTargets().front() : FindDowngradeTarget( aTarget );

    if( !target )
    {
        nlohmann::json out = { { "ok", false },
                               { "error", "unknown target '" + aTarget.ToStdString() + "'; valid: "
                                                  + DowngradeTargetNames().ToStdString() } };
        return out.dump();
    }

    auto start = CLOCK::now();

    // The classification the user approves runs on the live board (it does not modify it); the
    // export classifies its own fresh copy again and refuses if anything would block.
    COMPATIBILITY_REPORT report = ClassifyBoardForDowngrade( s->board.get(), *target );
    std::string          error;
    std::string          badToken;
    bool                 ok = true;

    if( aDryRun )
    {
        ok = !report.IsBlocked();
    }
    else if( report.IsBlocked() )
    {
        ok = false;
        error = "the board uses features " + target->m_name.ToStdString() + " cannot represent";
    }
    else if( report.IsLossy() && !aForce )
    {
        ok = false;
        error = "export would lose data; force it to export anyway";
    }
    else
    {
        wxString saveError;

        if( !UpgradeSave( aHandle, aSrcPath, &saveError, true ) )
        {
            ok = false;
            error = "save before export failed: " + saveError.ToStdString();
        }
        else
        {
            wxString bad;

            try
            {
                ok = ExportBoardToOlderVersion( aSrcPath, aOutPath, *target, report, &bad );
            }
            catch( const IO_ERROR& ioe )
            {
                ok = false;
                error = ioe.What().ToStdString();
            }
            catch( const std::exception& e )
            {
                ok = false;
                error = e.what();
            }

            if( !ok && error.empty() )
            {
                badToken = bad.ToStdString();
                error = badToken.empty() ? "could not export the downgraded board"
                                         : "the result still uses '" + badToken + "', which "
                                                   + target->m_name.ToStdString() + " cannot open";
            }
        }
    }

    s->timings[aDryRun ? "export_check" : "export_older"] = msSince( start );

    auto bucketName = []( DOWNGRADE_BUCKET aBucket )
    {
        switch( aBucket )
        {
        case DOWNGRADE_BUCKET::KEEP:  return "keep";
        case DOWNGRADE_BUCKET::LOWER: return "lower";
        case DOWNGRADE_BUCKET::DROP:  return "drop";
        case DOWNGRADE_BUCKET::BLOCK: return "block";
        }

        return "unknown";
    };

    nlohmann::json out;
    out["ok"] = ok;
    out["target"] = target->m_id.ToStdString();
    out["targetName"] = target->m_name.ToStdString();
    out["boardVersion"] = target->m_boardVersion;
    out["lossy"] = report.IsLossy();
    out["blocked"] = report.IsBlocked();
    out["entries"] = nlohmann::json::array();

    for( const COMPAT_ENTRY& e : report.Entries() )
    {
        out["entries"].push_back( { { "bucket", bucketName( e.m_bucket ) },
                                    { "feature", e.m_feature.ToStdString( wxConvUTF8 ) },
                                    { "detail", e.m_detail.ToStdString( wxConvUTF8 ) },
                                    { "count", e.m_count } } );
    }

    if( !error.empty() )
        out["error"] = error;

    if( !badToken.empty() )
        out["unsupportedToken"] = badToken;

    out["ms"] = msSince( start );
    return out.dump();
}


bool SHAREDCOPPER::SaveBoard( int aHandle, const wxString& aOutPath, wxString* aError )
{
    SESSION* s = session( aHandle );

    if( !s )
        return false;

    auto     start = CLOCK::now();
    wxString path = aOutPath;
    bool     ok = BOARD_LOADER::SaveBoard( path, *s->board );

    if( !ok )
        *aError = wxS( "Failed to save board" );

    s->timings["save"] = msSince( start );
    return ok;
}


std::string SHAREDCOPPER::RunDrc( int aHandle, bool aRefillZones, const wxString& aJsonPath,
                                  const std::string& aLibRoot )
{
    SESSION* s = session( aHandle );

    if( !s )
        return "{\"error\":\"bad handle\"}";

    BOARD* brd = s->board.get();
    auto   start = CLOCK::now();

    // JobExportDrc(), for --format json --units mm --severity-all, no parity, no variant.
    std::optional<DRC_LIBRARIES> libraries;

    if( !aLibRoot.empty() )
    {
        libraries.emplace( *brd, brd->GetProject(), aLibRoot );
    }
    else
    {
        FOOTPRINT_LIBRARY_ADAPTER* adapter = PROJECT_PCB::FootprintLibAdapter( brd->GetProject() );
        adapter->AsyncLoad();
        adapter->BlockUntilLoaded();
    }

    const EDA_UNITS units = EDA_UNITS::MM;
    const int severity = RPT_SEVERITY_ERROR | RPT_SEVERITY_WARNING | RPT_SEVERITY_EXCLUSION;

    std::shared_ptr<DRC_ENGINE> drcEngine = brd->GetDesignSettings().m_DRCEngine;

    if( !drcEngine->RulesValid() )
    {
        try
        {
            drcEngine->InitEngine( brd->GetDesignRulesPath() );
        }
        catch( const PARSE_ERROR& error )
        {
            return "{\"error\":\"" + jsonEscape( error.What().ToStdString() ) + "\"}";
        }
    }

    drcEngine->SetDrawingSheet( drawingSheetProxy( brd ) );

    TOOL_MANAGER* tools = toolManager( *s );
    BOARD_COMMIT  commit( tools );

    if( aRefillZones )
    {
        auto fillStart = CLOCK::now();
        fillAllZones( *s );
        s->timings["fill"] = msSince( fillStart );
    }

    auto testStart = CLOCK::now();

    drcEngine->SetProgressReporter( nullptr );     // as kicad-cli; see fillAllZones()
    drcEngine->SetViolationHandler(
            [&]( const std::shared_ptr<DRC_ITEM>& aItem, const VECTOR2I& aPos, int aLayer,
                 const std::function<void( PCB_MARKER* )>& aPathGenerator )
            {
                PCB_MARKER* marker = new PCB_MARKER( aItem, aPos, aLayer );
                aPathGenerator( marker );
                commit.Add( marker );
            } );

    brd->RecordDRCExclusions();
    brd->DeleteMARKERs( true, true );
    drcEngine->RunTests( units, false, false );
    drcEngine->ClearViolationHandler();
    drcEngine->SetProgressReporter( nullptr );

    commit.Push( _( "DRC" ), SKIP_UNDO | SKIP_SET_DIRTY );
    brd->ResolveDRCExclusions( false );

    s->timings["drc_tests"] = msSince( testStart );

    auto markers = std::make_shared<DRC_ITEMS_PROVIDER>( brd, MARKER_BASE::MARKER_DRC,
                                                         MARKER_BASE::MARKER_DRAWING_SHEET );
    auto ratsnest = std::make_shared<DRC_ITEMS_PROVIDER>( brd, MARKER_BASE::MARKER_RATSNEST );
    auto fpWarnings = std::make_shared<DRC_ITEMS_PROVIDER>( brd, MARKER_BASE::MARKER_PARITY );

    markers->SetSeverities( severity );
    ratsnest->SetSeverities( severity );
    fpWarnings->SetSeverities( severity );

    bool wrote = true;

    if( !aJsonPath.IsEmpty() )
    {
        DRC_REPORT reportWriter( brd, units, markers, ratsnest, fpWarnings );
        wrote = reportWriter.WriteJsonReport( aJsonPath );
    }

    s->timings["drc"] = msSince( start );

    std::ostringstream os;
    os << "{\"violations\":" << markers->GetCount() << ",\"unconnected\":" << ratsnest->GetCount()
       << ",\"report_written\":" << ( wrote ? "true" : "false" ) << ",\"timings_ms\":"
       << timingsJson( *s ) << "}";
    return os.str();
}


std::string SHAREDCOPPER::FillZones( int aHandle )
{
    SESSION* s = session( aHandle );

    if( !s )
        return "{\"error\":\"bad handle\"}";

    auto start = CLOCK::now();
    fillAllZones( *s );
    s->timings["fill"] = msSince( start );

    std::ostringstream os;
    os << "{\"zones\":" << s->board->Zones().size() << ",\"timings_ms\":" << timingsJson( *s )
       << "}";
    return os.str();
}


std::string SHAREDCOPPER::Stats( int aHandle )
{
    SESSION* s = session( aHandle );

    if( !s )
        return "{\"error\":\"bad handle\"}";

    BOARD*   brd = s->board.get();
    size_t   pads = 0;
    size_t   vias = 0;

    for( FOOTPRINT* fp : brd->Footprints() )
        pads += fp->Pads().size();

    for( PCB_TRACK* t : brd->Tracks() )
        vias += t->Type() == PCB_VIA_T ? 1 : 0;

    std::ostringstream os;
    os << "{\"footprints\":" << brd->Footprints().size() << ",\"pads\":" << pads
       << ",\"tracks\":" << brd->Tracks().size() - vias << ",\"vias\":" << vias
       << ",\"zones\":" << brd->Zones().size() << ",\"nets\":" << brd->GetNetCount()
       << ",\"timings_ms\":" << timingsJson( *s ) << "}";
    return os.str();
}


BOARD* SHAREDCOPPER::GetBoard( int aHandle )
{
    SESSION* s = session( aHandle );
    return s ? s->board.get() : nullptr;
}


TOOL_MANAGER* SHAREDCOPPER::GetToolManager( int aHandle )
{
    SESSION* s = session( aHandle );
    return s ? toolManager( *s ) : nullptr;
}


void SHAREDCOPPER::SetSessionView( int aHandle, KIGFX::VIEW* aView )
{
    if( SESSION* s = session( aHandle ) )
    {
        if( s->view == aView )
            return;

        // The router draws its previews into the view and the selection tool its overlays: they
        // let go of the old one first
        RouterViewChanged( aHandle );
        PcbDrawViewChanged( aHandle );
        PcbMeasureViewChanged( aHandle );
        PointEditViewChanged( aHandle );
        ConstraintsViewChanged( aHandle );
        SelectionViewDetach( aHandle );
        DragViewChanged( aHandle );

        // (after the drawing tool, which may have a tuning pattern of the generator tool's router in
        // progress)
        if( s->tools )
        {
            if( GENERATOR_TOOL* generators = s->tools->GetTool<GENERATOR_TOOL>() )
                generators->Reset( TOOL_BASE::SHUTDOWN );
        }

        s->view = aView;
        s->controls.reset( aView ? new WEB_VIEW_CONTROLS( aView ) : nullptr );

        if( s->tools )
            toolManager( *s );

        if( aView )
            SelectionViewAttach( aHandle );
    }
}


GENERATOR_TOOL* SHAREDCOPPER::GetGeneratorTool( int aHandle )
{
    SESSION* s = session( aHandle );

    if( !s )
        return nullptr;

    TOOL_MANAGER*   tools = toolManager( *s );
    GENERATOR_TOOL* tool = tools->GetTool<GENERATOR_TOOL>();

    if( !tool )
    {
        tool = new GENERATOR_TOOL;
        tools->RegisterTool( tool );
    }

    // Its router and the router's interface are made for a board and a view (Reset())
    if( !tool->Router() || s->generatorBoard != s->board.get() || s->generatorView != s->view )
    {
        tool->Reset( TOOL_BASE::MODEL_RELOAD );
        s->generatorBoard = s->board.get();
        s->generatorView = s->view;
    }

    return tool;
}


SHAREDCOPPER::WEB_VIEW_CONTROLS* SHAREDCOPPER::GetSessionControls( int aHandle )
{
    SESSION* s = session( aHandle );
    return s ? s->controls.get() : nullptr;
}


void SHAREDCOPPER::FreeBoard( int aHandle )
{
    BoardRenderForget( aHandle );
    PcbDrawForget( aHandle );
    PcbMeasureForget( aHandle );
    PointEditForget( aHandle );
    ConstraintsForget( aHandle );
    BoardTablesForget( aHandle );
    BoardFieldsTableClose( aHandle );
    SelectionForget( aHandle );
    ForgetDrawingSheet( GetBoard( aHandle ) );
    g_sessions.erase( aHandle );
}


std::string SHAREDCOPPER::SelfCheck()
{
    std::vector<DRC_TEST_PROVIDER*> providers =
            DRC_TEST_PROVIDER_REGISTRY::Instance().GetTestProviders();

    std::ostringstream os;
    os << "{\"drc_providers\":" << providers.size() << ",\"drc_provider_names\":[";

    for( size_t i = 0; i < providers.size(); ++i )
        os << ( i ? "," : "" ) << "\"" << jsonEscape( providers[i]->GetName().ToStdString() )
           << "\"";

    os << "],\"generators\":{";
    bool allGenerators = true;
    bool first = true;

    for( const wxString& type : { wxS( "tuning_pattern" ), wxS( "via_stack" ), wxS( "via_stitch" ) } )
    {
        std::unique_ptr<PCB_GENERATOR> gen( GENERATORS_MGR::Instance().CreateFromType( type ) );
        os << ( first ? "" : "," ) << "\"" << type.ToStdString() << "\":" << ( gen ? "true" : "false" );
        allGenerators &= gen != nullptr;
        first = false;
    }

    const auto& plugins = PCB_IO_MGR::PLUGIN_REGISTRY::Instance()->AllPlugins();
    os << "},\"io_plugins\":" << plugins.size();

    // The eeschema face (schematic.h), in a program that has it (headless_app.h)
    std::string sch = HeadlessFaces().schSelfCheck ? HeadlessFaces().schSelfCheck() : "null";
    os << ",\"schematic\":" << sch;

    // 31 providers on the pinned commit (drc/drc_test_provider_*.cpp).
    bool ok = providers.size() == 31 && allGenerators && plugins.size() > 1
              && ( !HeadlessFaces().schSelfCheck || sch.find( "\"ok\":true" ) != std::string::npos );
    os << ",\"ok\":" << ( ok ? "true" : "false" ) << "}";
    return os.str();
}


std::string SHAREDCOPPER::Version()
{
    return GetBuildVersion().ToStdString();
}
