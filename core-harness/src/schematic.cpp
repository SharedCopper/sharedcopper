/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper core harness: eeschema's engine on kicad-cli's code paths, so outputs can be compared
 * byte for byte (eeschema/eeschema_jobs_handler.cpp: getSchematic, JobUpgrade, JobSchErc,
 * JobExportNetlist; eeschema/eeschema.cpp IFACE::OnKifaceStart).
 *
 * This file is compiled against eeschema's headers only (not pcbnew's): eeschema's objects call
 * KifaceSch() where pcbnew's call Kiface() (KiCad patch "eeschema: build the schematic engine into
 * the web core"), and this file defines it.
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "schematic.h"
#include "headless_app.h"
#include "sch_viewer.h"
#include "sch_clipboard.h"
#include "sch_fields_table.h"

#include <advanced_config.h>
#include <connection_graph.h>
#include <connectivity/conn_facade.h>
#include <cvpcb_services.h>
#include <drawing_sheet/ds_proxy_view_item.h>
#include <eeschema_helpers.h>
#include <eeschema_settings.h>
#include <erc/erc.h>
#include <erc/erc_report.h>
#include <erc/erc_settings.h>
#include <kiface_base.h>
#include <kiface_ids.h>
#include <kiface_services.h>
#include <libraries/symbol_library_adapter.h>
#include <netlist_exporters/netlist_exporter_kicad.h>
#include <pgm_base.h>
#include <project.h>
#include <project_sch.h>
#include <reporter.h>
#include <sch_io/sch_io.h>
#include <sch_io/sch_io_mgr.h>
#include <sch_pin.h>
#include <sch_reference_list.h>
#include <sch_screen.h>
#include <sch_sheet.h>
#include <sch_sheet_path.h>
#include <sch_symbol.h>
#include <schematic.h>
#include <settings/settings_manager.h>
#include <string_utils.h>
#include <symbol_editor/symbol_editor_settings.h>
#include <tool/tool_manager.h>

#include <wx/filename.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <map>
#include <memory>
#include <set>


namespace
{
using CLOCK = std::chrono::steady_clock;

double msSince( CLOCK::time_point aStart )
{
    return std::chrono::duration<double, std::milli>( CLOCK::now() - aStart ).count();
}


/// eeschema's IFACE::OnKifaceStart (eeschema/eeschema.cpp) minus the job handler, the API
/// handlers and the git merge drivers.
struct HEADLESS_SCH_KIFACE : public KIFACE_BASE
{
    HEADLESS_SCH_KIFACE() :
            KIFACE_BASE( "eeschema", KIWAY::FACE_SCH )
    {
    }

    bool OnKifaceStart( PGM_BASE* aProgram, int aCtlBits, KIWAY* aKiway ) override
    {
        InitSettings( new EESCHEMA_SETTINGS );

        // Symbol editor settings before the kiface's own, as eeschema does (legacy-config migration
        // moves values into them).
        aProgram->GetSettingsManager().RegisterSettings( new SYMBOL_EDITOR_SETTINGS );
        aProgram->GetSettingsManager().RegisterSettings( KifaceSettings() );

        return start_common( aCtlBits );
    }

    wxWindow* CreateKiWindow( wxWindow* aParent, int aClassId, KIWAY* aKiway,
                              int aCtlBits = 0 ) override
    {
        return nullptr;
    }

    void* IfaceOrAddress( int aDataId ) override { return nullptr; }
};


/// cvpcb's KIFACE as ERC sees it: the footprint link test and the pad-number lookup
/// (cvpcb/cvpcb_services.cpp, the code cvpcb.cpp's IFACE::IfaceOrAddress returns).
struct HEADLESS_CVPCB_KIFACE : public KIFACE_BASE
{
    HEADLESS_CVPCB_KIFACE() :
            KIFACE_BASE( "cvpcb", KIWAY::FACE_CVPCB )
    {
    }

    bool OnKifaceStart( PGM_BASE* aProgram, int aCtlBits, KIWAY* aKiway ) override
    {
        return start_common( aCtlBits );
    }

    wxWindow* CreateKiWindow( wxWindow* aParent, int aClassId, KIWAY* aKiway,
                              int aCtlBits = 0 ) override
    {
        return nullptr;
    }

    void* IfaceOrAddress( int aDataId ) override
    {
        switch( aDataId )
        {
        case KIFACE_TEST_FOOTPRINT_LINK:
            return KifaceServiceAddress<KIFACE_TEST_FOOTPRINT_LINK_SERVICE>( &CV::testFootprintLink );

        case KIFACE_FOOTPRINT_PAD_NUMBERS:
            return KifaceServiceAddress<KIFACE_FOOTPRINT_PAD_NUMBERS_SERVICE>( &CV::getFootprintPadNumbers );

        default:
            return nullptr;
        }
    }
};


HEADLESS_SCH_KIFACE   g_schKiface;
HEADLESS_CVPCB_KIFACE g_cvpcbKiface;


struct SCH_SESSION
{
    std::unique_ptr<SCHEMATIC>    schematic;
    wxString                      path;
    std::map<std::string, double> timings;

    /// The tool environment eeschema's commits run in (no frame, no view: the headless API's,
    /// eeschema/api/headless_sch_context.cpp). Declared last, so it goes before the schematic.
    std::unique_ptr<TOOL_MANAGER> tools;

    ~SCH_SESSION()
    {
        // As kicad-cli's ClearCachedSchematic(): detach from the project before deleting.
        if( schematic )
            schematic->SetProject( nullptr );
    }
};

std::map<int, std::unique_ptr<SCH_SESSION>> g_sessions;
int                                         g_nextHandle = 1;


SCH_SESSION* session( int aHandle )
{
    auto it = g_sessions.find( aHandle );
    return it == g_sessions.end() ? nullptr : it->second.get();
}


nlohmann::json timingsJson( const SCH_SESSION& aSession )
{
    nlohmann::json j = nlohmann::json::object();

    for( const auto& [name, ms] : aSession.timings )
        j[name] = ms;

    return j;
}


/// eeschema_jobs_handler.cpp getDrawingSheetProxyView().
DS_PROXY_VIEW_ITEM* drawingSheetProxy( SCHEMATIC* aSch )
{
    DS_PROXY_VIEW_ITEM* drawingSheet =
            new DS_PROXY_VIEW_ITEM( schIUScale, &aSch->RootScreen()->GetPageSettings(), &aSch->Project(),
                                    &aSch->RootScreen()->GetTitleBlock(), aSch->GetProperties() );

    drawingSheet->SetPageNumber( TO_UTF8( aSch->RootScreen()->GetPageNumber() ) );
    drawingSheet->SetSheetCount( aSch->RootScreen()->GetPageCount() );
    drawingSheet->SetFileName( TO_UTF8( aSch->RootScreen()->GetFileName() ) );
    drawingSheet->SetColorLayer( LAYER_SCHEMATIC_DRAWINGSHEET );
    drawingSheet->SetPageBorderColorLayer( LAYER_SCHEMATIC_PAGE_LIMITS );
    drawingSheet->SetIsFirstPage( aSch->RootScreen()->GetVirtualPageNumber() == 1 );

    wxString currentVariant = aSch->GetCurrentVariant();
    wxString variantDesc = aSch->GetVariantDescription( currentVariant );
    drawingSheet->SetVariantName( TO_UTF8( currentVariant ) );
    drawingSheet->SetVariantDesc( TO_UTF8( variantDesc ) );

    drawingSheet->SetSheetName( "" );
    drawingSheet->SetSheetPath( "" );

    return drawingSheet;
}

/// Pins per net as the netlist exporters see them (netlist_exporter_base.cpp rebuildConnectivity()):
/// from the connectivity engine's net map when it is on (the default), else from the connection
/// graph's; each pin named "REF-NUMBER" with its symbol's reference on the pin's sheet.
std::map<wxString, std::set<std::string>> netPins( SCHEMATIC& aSch )
{
    std::map<wxString, std::set<std::string>> nets;

    auto add = [&]( std::set<std::string>& aNodes, SCH_ITEM* aItem, const SCH_SHEET_PATH& aSheet )
    {
        if( aItem->Type() != SCH_PIN_T )
            return;

        SCH_PIN*    pin = static_cast<SCH_PIN*>( aItem );
        SCH_SYMBOL* symbol = dynamic_cast<SCH_SYMBOL*>( pin->GetParentSymbol() );

        if( symbol )
            aNodes.insert( ( symbol->GetRef( &aSheet ) + wxS( "-" ) + pin->GetShownNumber() ).ToStdString( wxConvUTF8 ) );
    };

    SCH_SHEET_LIST sheets = aSch.Hierarchy();

    if( ADVANCED_CFG::GetCfg().m_ConnectivityEngine )
    {
        std::map<KIID_PATH, const SCH_SHEET_PATH*> paths;

        for( const SCH_SHEET_PATH& path : sheets )
            paths.emplace( path.Path(), &path );

        for( const SCH_CONNECTIVITY::NET_GROUP& group : aSch.Connectivity().GetNetMap() )
        {
            std::set<std::string>& nodes = nets[group.name];

            for( const SCH_CONNECTIVITY::NET_VIEW& net : group.instances )
            {
                auto path = paths.find( net.Instance() );

                if( !net.IsNet() || path == paths.end() )
                    continue;

                for( SCH_ITEM* item : net.Items() )
                    add( nodes, item, *path->second );
            }
        }
    }
    else
    {
        for( const auto& [key, subgraphs] : aSch.ConnectionGraph()->GetNetMap() )
        {
            std::set<std::string>& nodes = nets[key.Name];

            for( CONNECTION_SUBGRAPH* subgraph : subgraphs )
            {
                for( SCH_ITEM* item : subgraph->GetItems() )
                    add( nodes, item, subgraph->GetSheet() );
            }
        }
    }

    return nets;
}

} // namespace


DS_PROXY_VIEW_ITEM* SHAREDCOPPER::SchDrawingSheetProxy( SCHEMATIC* aSch )
{
    return drawingSheetProxy( aSch );
}


/// eeschema's objects reach their KIFACE through this (they are compiled with Kiface=KifaceSch).
KIFACE_BASE& KifaceSch()
{
    return g_schKiface;
}


KIFACE* SHAREDCOPPER::SchKiface()
{
    return &g_schKiface;
}


KIFACE* SHAREDCOPPER::CvpcbKiface()
{
    return &g_cvpcbKiface;
}


int SHAREDCOPPER::SchLoad( const wxString& aPath, bool aRequireRoot, wxString* aError )
{
    auto start = CLOCK::now();

    wxFileName fn( aPath );
    fn.MakeAbsolute();

    // getSchematic(), no project open yet (kicad-cli): LoadSchematic loads the project next to the
    // file and makes it active. A program holding several documents makes only the first project
    // active: activating another would unload the active one ("No MDI yet") under the documents
    // already loaded.
    SETTINGS_MANAGER& mgr = Pgm().GetSettingsManager();
    bool              setActive = !mgr.IsProjectOpenNotDummy();

    WX_STRING_REPORTER rootReporter;
    SCHEMATIC*         sch = EESCHEMA_HELPERS::LoadSchematic( fn.GetFullPath(), setActive, false, nullptr, true,
                                                              aRequireRoot ? &rootReporter : nullptr );

    if( !sch )
    {
        *aError = rootReporter.GetMessages().IsEmpty() ? wxString( wxS( "Failed to load schematic" ) )
                                                       : rootReporter.GetMessages();
        return 0;
    }

    auto s = std::make_unique<SCH_SESSION>();
    s->schematic.reset( sch );
    s->path = fn.GetFullPath();
    s->tools = std::make_unique<TOOL_MANAGER>();
    s->tools->SetEnvironment( sch, nullptr, nullptr, g_schKiface.KifaceSettings(), nullptr );
    s->timings["load"] = msSince( start );

    int handle = g_nextHandle++;
    g_sessions[handle] = std::move( s );
    return handle;
}


bool SHAREDCOPPER::SchUpgradeSave( int aHandle, const wxString& aOutPath, wxString* aError )
{
    SCH_SESSION* s = session( aHandle );

    if( !s )
    {
        *aError = wxS( "bad handle" );
        return false;
    }

    auto       start = CLOCK::now();
    SCHEMATIC* sch = s->schematic.get();

    // JobUpgrade() with --force: the root file is read again by a fresh plugin into the loaded
    // schematic, and that sheet is saved.
    try
    {
        IO_RELEASER<SCH_IO> pi( SCH_IO_MGR::FindPlugin( SCH_IO_MGR::SCH_KICAD ) );
        SCH_SHEET*          loadedSheet = pi->LoadSchematicFile( s->path, sch );
        pi->SaveSchematicFile( aOutPath, loadedSheet, sch );
    }
    catch( const IO_ERROR& ioe )
    {
        *aError = ioe.What();
        return false;
    }

    s->timings["upgrade_save"] = msSince( start );
    return true;
}


std::string SHAREDCOPPER::SchErc( int aHandle, const wxString& aJsonPath )
{
    SCH_SESSION* s = session( aHandle );

    if( !s )
        return "{\"error\":\"bad handle\"}";

    auto       start = CLOCK::now();
    SCHEMATIC* sch = s->schematic.get();

    // JobSchErc() for --format json --units mm --severity-all, no edit frame, no variables.
    sch->Project().ApplyTextVars( {} );

    auto markersProvider = std::make_shared<SHEETLIST_ERC_ITEMS_PROVIDER>( sch );

    // Running ERC requires libraries be loaded, so make sure they have been
    SYMBOL_LIBRARY_ADAPTER* adapter = PROJECT_SCH::SymbolLibAdapter( &sch->Project() );
    adapter->AsyncLoad();
    adapter->BlockUntilLoaded();

    ERC_TESTER ercTester( sch );

    std::unique_ptr<DS_PROXY_VIEW_ITEM> drawingSheet( drawingSheetProxy( sch ) );

    // kicad-cli runs jobs with no progress reporter (KIWAY::ProcessJob passes none).
    ercTester.RunTests( drawingSheet.get(), nullptr, HeadlessKiway()->KiFACE( KIWAY::FACE_CVPCB ), &sch->Project(),
                        nullptr );

    markersProvider->SetSeverities( RPT_SEVERITY_ERROR | RPT_SEVERITY_WARNING | RPT_SEVERITY_EXCLUSION );

    bool wrote = true;

    if( !aJsonPath.IsEmpty() )
    {
        ERC_REPORT reportWriter( sch, EDA_UNITS::MM, markersProvider );
        wrote = reportWriter.WriteJsonReport( aJsonPath );
    }

    s->timings["erc"] = msSince( start );

    nlohmann::json out = { { "violations", markersProvider->GetCount() },
                           { "report_written", wrote },
                           { "timings_ms", timingsJson( *s ) } };
    return out.dump();
}


std::string SHAREDCOPPER::SchNetlist( int aHandle, const wxString& aOutPath )
{
    SCH_SESSION* s = session( aHandle );

    if( !s )
        return "{\"error\":\"bad handle\"}";

    auto       start = CLOCK::now();
    SCHEMATIC* sch = s->schematic.get();

    // JobExportNetlist() for --format kicadsexpr, no variant, no variables.
    sch->Project().ApplyTextVars( {} );

    WX_STRING_REPORTER reporter;

    SCH_REFERENCE_LIST referenceList;
    sch->Hierarchy().GetSymbols( referenceList, SYMBOL_FILTER_NON_POWER );

    if( referenceList.GetCount() > 0 )
    {
        if( referenceList.CheckAnnotation(
                    []( ERCE_T, const wxString&, SCH_REFERENCE*, SCH_REFERENCE* )
                    {
                    } )
            > 0 )
        {
            reporter.Report( wxS( "Warning: schematic has annotation errors\n" ), RPT_SEVERITY_WARNING );
        }
    }

    ERC_TESTER erc( sch );

    if( erc.TestDuplicateSheetNames( false ) > 0 )
        reporter.Report( wxS( "Warning: duplicate sheet names.\n" ), RPT_SEVERITY_WARNING );

    NETLIST_EXPORTER_KICAD exporter( sch, HeadlessKiway() );
    bool                   ok = exporter.WriteNetlist( aOutPath, 0, reporter );

    s->timings["netlist"] = msSince( start );

    nlohmann::json out = { { "ok", ok },
                           { "warnings", reporter.GetMessages().ToStdString( wxConvUTF8 ) },
                           { "timings_ms", timingsJson( *s ) } };
    return out.dump();
}


std::string SHAREDCOPPER::SchStats( int aHandle )
{
    SCH_SESSION* s = session( aHandle );

    if( !s )
        return "{\"error\":\"bad handle\"}";

    SCHEMATIC*     sch = s->schematic.get();
    SCH_SHEET_LIST sheets = sch->Hierarchy();
    SCH_SCREENS    screens( sch->Root() );
    size_t         nScreens = 0;
    size_t         symbols = 0;

    for( SCH_SCREEN* screen = screens.GetFirst(); screen; screen = screens.GetNext() )
        ++nScreens;

    for( const SCH_SHEET_PATH& path : sheets )
    {
        for( SCH_ITEM* item : path.LastScreen()->Items().OfType( SCH_SYMBOL_T ) )
        {
            (void) item;
            ++symbols;
        }
    }

    nlohmann::json out = { { "sheets", sheets.size() },
                           { "screens", nScreens },
                           { "symbols", symbols },
                           { "nets", netPins( *sch ).size() },
                           { "timings_ms", timingsJson( *s ) } };
    return out.dump();
}


std::string SHAREDCOPPER::SchNets( int aHandle )
{
    SCH_SESSION* s = session( aHandle );

    if( !s )
        return "[]";

    nlohmann::json out = nlohmann::json::array();

    for( const auto& [name, nodes] : netPins( *s->schematic ) )
        out.push_back( { { "name", name.ToStdString( wxConvUTF8 ) }, { "nodes", nodes } } );

    return out.dump();
}


std::string SHAREDCOPPER::SchSelfCheck()
{
    // The eeschema face started with its settings, and the KiCad and legacy schematic plugins.
    IO_RELEASER<SCH_IO> kicad( SCH_IO_MGR::FindPlugin( SCH_IO_MGR::SCH_KICAD ) );
    IO_RELEASER<SCH_IO> legacy( SCH_IO_MGR::FindPlugin( SCH_IO_MGR::SCH_LEGACY ) );
    bool settings = dynamic_cast<EESCHEMA_SETTINGS*>( g_schKiface.KifaceSettings() ) != nullptr;
    bool ok = settings && kicad && legacy;

    nlohmann::json out = { { "eeschema_settings", settings },
                           { "kicad_plugin", (bool) kicad },
                           { "legacy_plugin", (bool) legacy },
                           { "ok", ok } };
    return out.dump();
}


SCHEMATIC* SHAREDCOPPER::GetSchematic( int aHandle )
{
    SCH_SESSION* s = session( aHandle );
    return s ? s->schematic.get() : nullptr;
}


TOOL_MANAGER* SHAREDCOPPER::SchToolManager( int aHandle )
{
    SCH_SESSION* s = session( aHandle );
    return s ? s->tools.get() : nullptr;
}


int SHAREDCOPPER::SchHandleOf( const SCHEMATIC* aSch )
{
    for( const auto& [handle, s] : g_sessions )
    {
        if( s && s->schematic.get() == aSch )
            return handle;
    }

    return 0;
}


void SHAREDCOPPER::SchFree( int aHandle )
{
    // Its viewers hold its items; what was copied from it points into it
    SchViewerFreeAllOf( aHandle );
    SchClipboardForget( aHandle );
    SchFieldsTableForget( aHandle );   // (it listens to the schematic)
    g_sessions.erase( aHandle );
}
