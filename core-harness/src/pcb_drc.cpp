/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper board DRC (see pcb_drc.h): DIALOG_DRC's Run DRC (OnRunDRCClick(), DRC_TOOL::RunTests())
 * without the dialog or a frame, the dialog's lists (its three RC_ITEMS_PROVIDERs and the ignored tests),
 * its exclusion actions on the project's exclusion set (Board Setup's piece), its Delete All Markers and
 * Save..., and a server report's markers shown as pcbnew loads exclusion markers (PCB_MARKER::FromProto).
 * Derived from KiCad sources (Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "pcb_drc.h"
#include "base64.h"
#include "collab.h"
#include "drc_libraries.h"
#include "harness.h"
#include "headless_app.h"
#include "project_libs.h"
#include "sch_collab.h"
#include "selection.h"
#include "viewer.h"
#include "zones.h"

#include <api/board/board_rules.pb.h>
#include <google/protobuf/any.pb.h>
#include <base_units.h>
#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <cli/exit_codes.h>
#include <drawing_sheet/ds_proxy_view_item.h>
#include <drc/drc_engine.h>
#include <drc/drc_exclusion.h>
#include <drc/drc_item.h>
#include <drc/drc_report.h>
#include <drc/drc_rule.h>
#include <footprint_library_adapter.h>
#include <jobs/job_pcb_drc.h>
#include <netlist_reader/pcb_netlist.h>
#include <pcb_marker.h>
#include <project.h>
#include <project_pcb.h>
#include <string_utils.h>
#include <tool/tool_manager.h>
#include <units_provider.h>

#include <wx/filename.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <map>
#include <memory>
#include <optional>
#include <sstream>
#include <tuple>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


std::string fail( const std::string& aMessage )
{
    return json{ { "ok", false }, { "error", aMessage }, { "ops", json::array() } }.dump();
}


UNITS_PROVIDER& unitsProvider()
{
    static UNITS_PROVIDER units( pcbIUScale, EDA_UNITS::MM );
    return units;
}


/// The drawing sheet DRC checks text variables on (pcbnew_jobs_handler.cpp getDrawingSheetProxyView()),
/// one per board, kept while the engine may use it.
std::map<BOARD*, std::unique_ptr<DS_PROXY_VIEW_ITEM>>& drawingSheets()
{
    static std::map<BOARD*, std::unique_ptr<DS_PROXY_VIEW_ITEM>> sheets;
    return sheets;
}


DS_PROXY_VIEW_ITEM* drawingSheet( BOARD* aBoard )
{
    auto sheet = std::make_unique<DS_PROXY_VIEW_ITEM>( pcbIUScale, &aBoard->GetPageSettings(), aBoard->GetProject(),
                                                       &aBoard->GetTitleBlock(), &aBoard->GetProperties() );
    sheet->SetSheetName( std::string() );
    sheet->SetSheetPath( std::string() );
    sheet->SetIsFirstPage( true );
    sheet->SetFileName( TO_UTF8( aBoard->GetFileName() ) );

    wxString variant = aBoard->GetCurrentVariant();
    sheet->SetVariantName( TO_UTF8( variant ) );
    sheet->SetVariantDesc( TO_UTF8( aBoard->GetVariantDescription( variant ) ) );

    std::unique_ptr<DS_PROXY_VIEW_ITEM>& kept = drawingSheets()[aBoard];
    kept = std::move( sheet );
    return kept.get();
}


std::string keyOf( const PCB_MARKER& aMarker )
{
    return SHAREDCOPPER::DrcExclusionKey( DRC_EXCLUSION::FromMarker( aMarker ).GetSortKey() );
}


/// The markers that are what a plugin found: whose they are, and the title that KiCad's generic errors don't have.
struct FINDING
{
    std::string plugin;
    std::string name;
    std::string title;
};


std::map<KIID, FINDING>& findings()
{
    static std::map<KIID, FINDING> s_all;
    return s_all;
}


/// Which list of the dialog a marker is in: the DRC_ITEMS_PROVIDERs' marker types.
enum class LIST
{
    VIOLATIONS,
    UNCONNECTED,
    FOOTPRINTS
};


LIST listOf( const PCB_MARKER& aMarker )
{
    switch( aMarker.GetMarkerType() )
    {
    case MARKER_BASE::MARKER_RATSNEST: return LIST::UNCONNECTED;
    case MARKER_BASE::MARKER_PARITY: return LIST::FOOTPRINTS;
    default: return LIST::VIOLATIONS;
    }
}


/// PCB_MARKER::GetSeverity() as if the marker were not excluded (the list an exclusion is taken from).
SEVERITY baseSeverity( BOARD& aBoard, const PCB_MARKER& aMarker )
{
    DRC_ITEM* item = static_cast<DRC_ITEM*>( aMarker.GetRCItem().get() );

    if( item->GetErrorCode() == DRCE_GENERIC_WARNING )
        return RPT_SEVERITY_WARNING;
    else if( item->GetErrorCode() == DRCE_GENERIC_ERROR )
        return RPT_SEVERITY_ERROR;

    if( DRC_RULE* rule = item->GetViolatingRule(); rule && rule->m_Severity != RPT_SEVERITY_UNDEFINED )
        return rule->m_Severity;

    return aBoard.GetDesignSettings().GetSeverity( item->GetErrorCode() );
}


json violationJson( BOARD& aBoard, PCB_MARKER& aMarker )
{
    std::shared_ptr<RC_ITEM> item = aMarker.GetRCItem();
    DRC_ITEM*                drcItem = static_cast<DRC_ITEM*>( item.get() );
    DRC_RULE*                rule = drcItem->GetViolatingRule();
    json                     v;

    v["key"] = keyOf( aMarker );
    v["code"] = utf8( item->GetSettingsKey() );
    v["title"] = utf8( item->GetErrorText( false ) );
    v["description"] = utf8( item->GetErrorMessage( false ) );
    v["severity"] = baseSeverity( aBoard, aMarker ) == RPT_SEVERITY_WARNING ? "warning" : "error";
    v["excluded"] = aMarker.IsExcluded();
    v["comment"] = utf8( aMarker.GetComment() );
    v["x"] = (double) aMarker.GetPosition().x;
    v["y"] = (double) aMarker.GetPosition().y;
    v["layer"] = aMarker.GetLayer() >= 0 && aMarker.GetLayer() < PCB_LAYER_ID_COUNT
                         ? utf8( aBoard.GetLayerName( aMarker.GetLayer() ) )
                         : "";
    v["rule"] = rule && !rule->IsImplicit() ? utf8( rule->m_Name ) : "";

    if( const auto it = findings().find( aMarker.m_Uuid ); it != findings().end() )
    {
        v["title"] = it->second.title;
        v["by"] = it->second.name;
    }

    v["items"] = json::array();

    for( const KIID& id : item->GetIDs() )
    {
        if( id == niluuid )
            continue;

        json i = { { "kiid", utf8( id.AsString() ) } };

        if( BOARD_ITEM* resolved = aBoard.ResolveItem( id, true ) )
            i["description"] = utf8( resolved->GetItemDescription( &unitsProvider(), true ) );

        v["items"].push_back( i );
    }

    kiapi::board::DrcMarker msg;
    PCB_MARKER::ToProto( msg, aMarker );
    v["marker"] = SHAREDCOPPER::Base64Encode( msg.SerializeAsString() );
    return v;
}


json report( BOARD& aBoard )
{
    json lists[3] = { json::array(), json::array(), json::array() };
    int  errors = 0, warnings = 0, excluded = 0;

    for( PCB_MARKER* marker : aBoard.Markers() )
    {
        if( !marker->GetRCItem() || baseSeverity( aBoard, *marker ) == RPT_SEVERITY_IGNORE )
            continue;

        json v = violationJson( aBoard, *marker );

        if( v["excluded"].get<bool>() )
            excluded++;
        else if( v["severity"] == "error" )
            errors++;
        else
            warnings++;

        lists[(int) listOf( *marker )].push_back( std::move( v ) );
    }

    // In a fixed order (the board keeps markers in the order DRC's threads found them)
    for( json& list : lists )
    {
        std::sort( list.begin(), list.end(),
                   []( const json& a, const json& b )
                   {
                       auto k = []( const json& v )
                       {
                           return std::make_tuple( v["severity"] != "error", v["code"].get<std::string>(),
                                                   v["y"].get<double>(), v["x"].get<double>(),
                                                   v["key"].get<std::string>() );
                       };
                       return k( a ) < k( b );
                   } );
    }

    // DIALOG_DRC::OnRunDRCClick()'s ignored tests
    json                   ignored = json::array();
    BOARD_DESIGN_SETTINGS& bds = aBoard.GetDesignSettings();

    for( const std::reference_wrapper<RC_ITEM>& ref : DRC_ITEM::GetItemsWithSeverities() )
    {
        const RC_ITEM& item = ref.get();

        if( item.GetErrorCode() > 0 && bds.GetSeverity( item.GetErrorCode() ) == RPT_SEVERITY_IGNORE )
            ignored.push_back( { { "code", utf8( item.GetSettingsKey() ) }, { "title", utf8( item.GetErrorText( false ) ) } } );
    }

    return { { "ok", true },
             { "errors", errors },
             { "warnings", warnings },
             { "excluded", excluded },
             { "violations", lists[0] },
             { "unconnected", lists[1] },
             { "footprints", lists[2] },
             { "ignored", ignored } };
}


/// Remove the markers @a aWhich picks; a selection holding one lets it go first (DIALOG_DRC's
/// selectionClear before DeleteMARKERs()).
void removeMarkers( int aBoard, BOARD& aPcb, const std::function<bool( PCB_MARKER* )>& aWhich )
{
    json     sel = json::parse( SHAREDCOPPER::SelectionGet( aBoard ), nullptr, false );
    json     keep = json::array();
    bool     dropped = false;

    if( sel.is_object() && sel.contains( "selection" ) )
    {
        for( const json& id : sel["selection"] )
        {
            BOARD_ITEM* item = aPcb.ResolveItem( KIID( wxString::FromUTF8( id.get<std::string>() ) ), true );

            if( item && item->Type() == PCB_MARKER_T && aWhich( static_cast<PCB_MARKER*>( item ) ) )
                dropped = true;
            else
                keep.push_back( id );
        }
    }

    if( dropped )
        SHAREDCOPPER::SelectionSet( aBoard, keep.dump() );

    std::vector<PCB_MARKER*> gone;

    for( PCB_MARKER* marker : aPcb.Markers() )
    {
        if( aWhich( marker ) )
            gone.push_back( marker );
    }

    if( gone.empty() )
        return;

    for( PCB_MARKER* marker : gone )
        aPcb.Remove( marker, REMOVE_MODE::BULK );

    std::vector<BOARD_ITEM*> items( gone.begin(), gone.end() );
    aPcb.FinalizeBulkRemove( items );

    // (a VIEW_ITEM leaves its view when it is deleted)
    for( PCB_MARKER* marker : gone )
    {
        findings().erase( marker->m_Uuid );
        delete marker;
    }
}


void clearMarkers( int aBoard, BOARD& aPcb )
{
    removeMarkers( aBoard, aPcb, []( PCB_MARKER* ) { return true; } );
}


/// The marker's exclusion state from the board's set, without changing the set (BOARD::
/// ResolveDRCExclusions() drops the exclusions it has no marker for: those are the document's).
void markExclusions( BOARD& aBoard )
{
    const auto& exclusions = aBoard.GetDesignSettings().m_DrcExclusions;

    for( PCB_MARKER* marker : aBoard.Markers() )
    {
        if( !marker->GetRCItem() )
            continue;

        auto it = exclusions.find( DRC_EXCLUSION::FromMarker( *marker ) );

        if( it != exclusions.end() )
            marker->SetExcluded( true, it->GetComment() );
        else
            marker->SetExcluded( false );
    }

    aBoard.UpdateRatsnestExclusions();
}


/// After markers changed: their view items and the ratsnest drawn again.
void redraw( int aBoard )
{
    SHAREDCOPPER::ViewerProjectSettingsChanged( aBoard );
    SHAREDCOPPER::ViewerAfterCommit( aBoard );
}

} // namespace


std::string SHAREDCOPPER::DrcExclusionKey( const std::string& aSortKey )
{
    std::string key = SHAREDCOPPER::Base64Encode( aSortKey );

    for( char& c : key )
    {
        if( c == '+' )
            c = '-';
        else if( c == '/' )
            c = '_';
    }

    while( !key.empty() && key.back() == '=' )
        key.pop_back();

    return key;
}


void SHAREDCOPPER::PcbDrcApplySettings( BOARD& aBoard )
{
    // (Ignore all: pcbnew removes the check's markers; the viewer's views drop a deleted item)
    std::vector<PCB_MARKER*> ignored;

    for( PCB_MARKER* marker : aBoard.Markers() )
    {
        if( marker->GetRCItem() && baseSeverity( aBoard, *marker ) == RPT_SEVERITY_IGNORE )
            ignored.push_back( marker );
    }

    if( !ignored.empty() )
    {
        for( PCB_MARKER* marker : ignored )
            aBoard.Remove( marker, REMOVE_MODE::BULK );

        std::vector<BOARD_ITEM*> items( ignored.begin(), ignored.end() );
        aBoard.FinalizeBulkRemove( items );

        for( PCB_MARKER* marker : ignored )
            delete marker;
    }

    markExclusions( aBoard );
}


std::string SHAREDCOPPER::PcbDrcRun( int aBoard, int aSch, const std::string& aOptsJson )
{
    BOARD*        board = GetBoard( aBoard );
    TOOL_MANAGER* tools = GetToolManager( aBoard );
    json          opts = json::parse( aOptsJson, nullptr, false );

    if( !board || !tools )
        return fail( "bad board handle" );

    if( !opts.is_object() )
        opts = json::object();

    auto start = std::chrono::steady_clock::now();

    // DIALOG_DRC::OnRunDRCClick(): the markers go (the exclusion set is the document's: it stays)
    BOARD_DESIGN_SETTINGS& bds = board->GetDesignSettings();
    auto                   exclusions = bds.m_DrcExclusions;
    std::shared_ptr<DRC_ENGINE> engine = bds.m_DRCEngine;

    clearMarkers( aBoard, *board );

    if( !engine )
        return fail( "the board has no DRC engine" );

    // This is not the time to have stale or buggy rules: up to date, and they at least parse
    try
    {
        engine->InitEngine( board->GetDesignRulesPath() );
    }
    catch( const PARSE_ERROR& error )
    {
        json r = report( *board );
        r["rulesError"] = utf8( error.What() );
        redraw( aBoard );
        return r.dump();
    }

    // Running DRC requires the footprint libraries be loaded (JobExportDrc())
    std::optional<DRC_LIBRARIES> libraries;

    if( const std::string root = opts.value( "libRoot", std::string() ); !root.empty() )
    {
        libraries.emplace( *board, aSch > 0 ? LibProject( aSch ) : board->GetProject(), root );
    }
    else if( board->GetProject() )
    {
        FOOTPRINT_LIBRARY_ADAPTER* adapter = PROJECT_PCB::FootprintLibAdapter( board->GetProject() );
        adapter->AsyncLoad();
        adapter->BlockUntilLoaded();
    }

    // DRC_TOOL::RunTests(): the schematic's netlist for the parity tests
    NETLIST netlist;
    bool    parity = false;
    json    parityError;

    if( opts.value( "parity", false ) && ( aSch <= 0 || !HeadlessFaces().schNetlist ) )
    {
        parityError = "No schematic is open.";
    }
    else if( opts.value( "parity", false ) )
    {
        if( std::optional<json> e = HeadlessFaces().schNetlist(
                    aSch, false, netlist, _( "Schematic parity tests require a fully annotated schematic." ) ) )
        {
            parityError = e->value( "error", "" );
        }
        else
        {
            parity = true;
        }
    }

    engine->SetSchematicNetlist( parity ? &netlist : nullptr );
    engine->SetDrawingSheet( drawingSheet( board ) );
    engine->SetProgressReporter( nullptr );

    BOARD_COMMIT commit( tools );

    engine->SetViolationHandler(
            [&]( const std::shared_ptr<DRC_ITEM>& aItem, const VECTOR2I& aPos, int aLayer,
                 const std::function<void( PCB_MARKER* )>& aPathGenerator )
            {
                PCB_MARKER* marker = new PCB_MARKER( aItem, aPos, aLayer );
                aPathGenerator( marker );
                commit.Add( marker );
            } );

    engine->RunTests( EDA_UNITS::MM, opts.value( "allTrackErrors", false ), parity, &commit );

    engine->SetSchematicNetlist( nullptr );
    engine->ClearViolationHandler();

    commit.Push( _( "DRC" ), SKIP_UNDO | SKIP_SET_DIRTY );

    bds.m_DrcExclusions = std::move( exclusions );
    markExclusions( *board );
    redraw( aBoard );

    json r = report( *board );
    r["parity"] = parity;

    if( !parityError.is_null() && !parityError.get<std::string>().empty() )
        r["parityError"] = parityError;

    r["ms"] = std::chrono::duration<double, std::milli>( std::chrono::steady_clock::now() - start ).count();
    return r.dump();
}


int SHAREDCOPPER::PcbDrcJob( int aBoard, int aSch, JOB_PCB_DRC& aJob, const wxString& aPath, const std::string& aLibRoot,
                             REPORTER& aReporter )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return CLI::EXIT_CODES::ERR_INVALID_INPUT_FILE;

    // PCBNEW_JOBS_HANDLER::JobExportDrc(), with its messages
    if( !aJob.m_variant.IsEmpty() && aJob.m_variant.CmpNoCase( GetDefaultVariantName() ) != 0
        && !board->HasVariant( aJob.m_variant ) )
    {
        aReporter.Report( wxString::Format( _( "The board has no variant named '%s'.\n" ), aJob.m_variant ),
                          RPT_SEVERITY_ERROR );
        return CLI::EXIT_CODES::ERR_ARGS;
    }

    const wxString viewed = board->GetCurrentVariant();
    board->SetCurrentVariant( aJob.m_variant );

    if( aJob.m_refillZones )
        ZoneFill( aBoard, "[]", false );

    const json ran = json::parse( PcbDrcRun( aBoard, aSch,
                                             json{ { "allTrackErrors", aJob.m_reportAllTrackErrors },
                                                   { "parity", aJob.m_parity },
                                                   { "libRoot", aLibRoot } }
                                                     .dump() ) );
    int        code = CLI::EXIT_CODES::SUCCESS;

    if( ran.contains( "rulesError" ) || !ran.value( "ok", false ) )
    {
        const wxString why = wxString::FromUTF8( ran.value( ran.contains( "rulesError" ) ? "rulesError" : "error", std::string() ) );
        aReporter.Report( ran.contains( "rulesError" )
                                  ? _( "DRC incomplete: could not compile custom design rules." ) + wxS( "\n" ) + why
                                  : why,
                          RPT_SEVERITY_ERROR );
        code = CLI::EXIT_CODES::ERR_INVALID_INPUT_FILE;
    }
    else
    {
        if( ran.contains( "parityError" ) )
            aReporter.Report( wxString::FromUTF8( ran["parityError"].get<std::string>() ), RPT_SEVERITY_ERROR );

        auto markers = std::make_shared<DRC_ITEMS_PROVIDER>( board, MARKER_BASE::MARKER_DRC, MARKER_BASE::MARKER_DRAWING_SHEET );
        auto ratsnest = std::make_shared<DRC_ITEMS_PROVIDER>( board, MARKER_BASE::MARKER_RATSNEST );
        auto footprints = std::make_shared<DRC_ITEMS_PROVIDER>( board, MARKER_BASE::MARKER_PARITY );

        markers->SetSeverities( aJob.m_severity );
        ratsnest->SetSeverities( aJob.m_severity );
        footprints->SetSeverities( aJob.m_severity );

        aReporter.Report( wxString::Format( _( "Found %d violations\n" ), markers->GetCount() ), RPT_SEVERITY_INFO );
        aReporter.Report( wxString::Format( _( "Found %d unconnected items\n" ), ratsnest->GetCount() ), RPT_SEVERITY_INFO );

        if( ran.value( "parity", false ) )
        {
            aReporter.Report( wxString::Format( _( "Found %d schematic parity issues\n" ), footprints->GetCount() ),
                              RPT_SEVERITY_INFO );
        }

        EDA_UNITS units = EDA_UNITS::MM;

        if( aJob.m_units == JOB_PCB_DRC::UNITS::INCH )
            units = EDA_UNITS::INCH;
        else if( aJob.m_units == JOB_PCB_DRC::UNITS::MILS )
            units = EDA_UNITS::MILS;

        DRC_REPORT writer( board, units, markers, ratsnest, footprints );
        const bool asJson = aJob.m_format == JOB_PCB_DRC::OUTPUT_FORMAT::JSON;

        if( !( asJson ? writer.WriteJsonReport( aPath ) : writer.WriteTextReport( aPath ) ) )
            code = CLI::EXIT_CODES::ERR_INVALID_OUTPUT_CONFLICT;
        else if( aJob.m_exitCodeViolations && markers->GetCount() + ratsnest->GetCount() + footprints->GetCount() > 0 )
            code = CLI::EXIT_CODES::ERR_RC_VIOLATIONS;
    }

    board->SetCurrentVariant( viewed );
    return code;
}


std::string SHAREDCOPPER::PcbDrcReport( int aBoard )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return fail( "bad board handle" );

    return report( *board ).dump();
}


std::string SHAREDCOPPER::PcbDrcFindings( int aBoard, const std::string& aJson )
{
    BOARD*        board = GetBoard( aBoard );
    TOOL_MANAGER* tools = GetToolManager( aBoard );
    json          in = json::parse( aJson, nullptr, false );

    if( !board || !tools || !in.is_object() )
        return fail( "bad findings" );

    const std::string plugin = in.value( "plugin", "" );

    if( !in.value( "add", false ) )
    {
        removeMarkers( aBoard, *board,
                       [&]( PCB_MARKER* aMarker )
                       {
                           const auto it = findings().find( aMarker->m_Uuid );
                           return it != findings().end() && it->second.plugin == plugin;
                       } );
    }

    BOARD_COMMIT commit( tools );
    json         added = json::array();

    for( const json& f : in.value( "findings", json::array() ) )
    {
        std::vector<KIID>       ids;
        std::optional<VECTOR2I> at;

        if( f.contains( "x" ) && f.contains( "y" ) )
            at = VECTOR2I( KiROUND( f["x"].get<double>() ), KiROUND( f["y"].get<double>() ) );

        for( const json& id : f.value( "items", json::array() ) )
        {
            const wxString text = wxString::FromUTF8( id.get<std::string>() );

            if( !KIID::SniffTest( text ) || ids.size() == 4 )
                continue;

            ids.emplace_back( text );

            if( BOARD_ITEM* item = at ? nullptr : board->ResolveItem( ids.back(), true ) )
                at = item->GetPosition();
        }

        if( !at )
            continue;

        const bool                warning = f.value( "severity", "" ) == "warning";
        std::shared_ptr<DRC_ITEM> item = DRC_ITEM::Create( warning ? DRCE_GENERIC_WARNING : DRCE_GENERIC_ERROR );
        const std::string         title = f.value( "title", "" );
        const std::string         detail = f.value( "detail", "" );

        // (As DRC's own messages: the title, and what is known about this one)
        item->SetErrorMessage( wxString::FromUTF8( detail.empty() ? title : title + " (" + detail + ")" ) );

        if( !ids.empty() )
            item->SetItems( ids );

        PCB_MARKER* marker = new PCB_MARKER( item, *at, F_Cu );
        findings()[marker->m_Uuid] = { plugin, in.value( "name", "" ), title };
        added.push_back( utf8( marker->m_Uuid.AsString() ) );
        commit.Add( marker );
    }

    commit.Push( _( "DRC" ), SKIP_UNDO | SKIP_SET_DIRTY );
    markExclusions( *board );
    redraw( aBoard );

    json r = report( *board );
    r["added"] = std::move( added );
    return r.dump();
}


std::string SHAREDCOPPER::PcbDrcShow( int aBoard, const std::string& aReportJson )
{
    BOARD*        board = GetBoard( aBoard );
    TOOL_MANAGER* tools = GetToolManager( aBoard );
    json          in = json::parse( aReportJson, nullptr, false );

    if( !board || !tools || !in.is_object() )
        return fail( "bad report" );

    removeMarkers( aBoard, *board,
                   []( PCB_MARKER* aMarker )
                   {
                       return !findings().contains( aMarker->m_Uuid );
                   } );
    BOARD_COMMIT commit( tools );

    for( const char* list : { "violations", "unconnected", "footprints" } )
    {
        for( const json& v : in.value( list, json::array() ) )
        {
            kiapi::board::DrcMarker msg;

            if( !msg.ParseFromString( SHAREDCOPPER::Base64Decode( v.value( "marker", "" ) ) ) )
                continue;

            PCB_MARKER* marker = PCB_MARKER::FromProto( msg );

            if( !marker )
                continue;

            // The items the report names may be gone since (the document moved on): those markers go,
            // as BOARD::ResolveDRCExclusions( true ) drops an exclusion's
            bool gone = false;

            for( const KIID& id : marker->GetRCItem()->GetIDs() )
                gone |= id != niluuid && !board->ResolveItem( id, true );

            if( gone )
            {
                delete marker;
                continue;
            }

            // The protobuf has the violation's kind, not DRC's message about this one ("(clearance 0.2 mm;
            // actual 0.1 mm)"): the report's
            std::string description = v.value( "description", "" );

            if( !description.empty() )
                marker->GetRCItem()->SetErrorMessage( wxString::FromUTF8( description ) );

            commit.Add( marker );
        }
    }

    commit.Push( _( "DRC" ), SKIP_UNDO | SKIP_SET_DIRTY );
    PcbDrcApplySettings( *board );
    redraw( aBoard );
    return report( *board ).dump();
}


void SHAREDCOPPER::PcbDrcClear( int aBoard )
{
    if( BOARD* board = GetBoard( aBoard ) )
    {
        clearMarkers( aBoard, *board );
        board->UpdateRatsnestExclusions();
        redraw( aBoard );
    }
}


std::string SHAREDCOPPER::PcbDrcExclude( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board || !in.is_object() || !in.contains( "keys" ) || !in["keys"].is_array() )
        return fail( "bad request" );

    std::map<std::string, PCB_MARKER*> byKey;

    for( PCB_MARKER* marker : board->Markers() )
    {
        if( marker->GetRCItem() )
            byKey[keyOf( *marker )] = marker;
    }

    // DIALOG_DRC's Exclude (with its comment), Edit exclusion comment and Remove exclusion, and their
    // forms for every violation of a custom rule: changes of the exclusion set
    json        changes = json::object();
    const bool  exclude = in.value( "exclude", true );
    std::string comment = in.value( "comment", "" );

    for( const json& k : in["keys"] )
    {
        std::string key = k.is_string() ? k.get<std::string>() : "";
        auto        it = byKey.find( key );

        if( it == byKey.end() )
            return fail( "This violation is no longer on the board. Run DRC again." );

        std::string pointer = ( json::json_pointer( "/drc_exclusions" ) / key ).to_string();

        if( exclude )
        {
            DRC_EXCLUSION exclusion = DRC_EXCLUSION::FromMarker( *it->second );
            exclusion.SetComment( wxString::FromUTF8( comment ) );
            changes[pointer] = json( exclusion );
        }
        else
        {
            changes[pointer] = nullptr;
        }
    }

    json r = json::parse( BoardProjectPieceSet( aBoard, json{ { "kiid", DRC_EXCLUSIONS_KIID },
                                                              { "changes", changes } }.dump() ),
                          nullptr, false );

    if( !r.is_object() || !r.value( "ok", false ) )
        return fail( r.is_object() ? r.value( "error", "Could not update the exclusion." ) : "Could not update the exclusion." );

    json out = report( *board );
    out["ops"] = r.value( "ops", json::array() );
    return out.dump();
}


std::string SHAREDCOPPER::PcbDrcSaveReport( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board )
        return fail( "bad board handle" );

    const bool asJson = in.is_object() && in.value( "format", "text" ) == "json";
    const int  severities = RPT_SEVERITY_ERROR | RPT_SEVERITY_WARNING | RPT_SEVERITY_EXCLUSION;

    auto markers = std::make_shared<DRC_ITEMS_PROVIDER>( board, MARKER_BASE::MARKER_DRC, MARKER_BASE::MARKER_DRAWING_SHEET );
    auto ratsnest = std::make_shared<DRC_ITEMS_PROVIDER>( board, MARKER_BASE::MARKER_RATSNEST );
    auto fpWarnings = std::make_shared<DRC_ITEMS_PROVIDER>( board, MARKER_BASE::MARKER_PARITY );

    markers->SetSeverities( severities );
    ratsnest->SetSeverities( severities );
    fpWarnings->SetSeverities( severities );

    std::filesystem::path path = std::filesystem::temp_directory_path()
                                 / ( asJson ? "sharedcopper-drc-report.json" : "sharedcopper-drc-report.rpt" );
    DRC_REPORT            writer( board, EDA_UNITS::MM, markers, ratsnest, fpWarnings );
    wxString              file = wxString::FromUTF8( path.string() );

    if( !( asJson ? writer.WriteJsonReport( file ) : writer.WriteTextReport( file ) ) )
        return fail( "Could not write the report." );

    std::ifstream      f( path, std::ios::binary );
    std::ostringstream text;
    text << f.rdbuf();
    f.close();
    std::filesystem::remove( path );
    return json{ { "ok", true }, { "text", text.str() } }.dump();
}
