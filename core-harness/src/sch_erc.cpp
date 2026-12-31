/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper schematic ERC (see sch_erc.h): DIALOG_ERC's Run (OnRunERCClick(), testErc()) without
 * the dialog: the markers cleared as SCH_EDIT_FRAME::ClearErcMarkers() does, ERC_TESTER::RunTests()
 * with the drawing sheet, the cvpcb face and the project, as kicad-cli's ERC job calls it; the
 * exclusions as DIALOG_ERC's exclude and remove-exclusion actions keep them (ERC_EXCLUSION, the
 * project's ERC settings). Derived from KiCad sources (Copyright The KiCad Developers,
 * GPL-3.0-or-later).
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_erc.h"
#include "base64.h"
#include "headless_app.h"
#include "lib_tables.h"
#include "sch_collab.h"
#include "sch_selection.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <api/schematic/schematic_rules.pb.h>
#include <google/protobuf/any.pb.h>
#include <base_units.h>
#include <cli/exit_codes.h>
#include <drawing_sheet/ds_proxy_view_item.h>
#include <erc/erc.h>
#include <erc/erc_exclusion.h>
#include <erc/erc_item.h>
#include <erc/erc_report.h>
#include <erc/erc_settings.h>
#include <jobs/job_sch_erc.h>
#include <kiway.h>
#include <lib_id.h>
#include <libraries/library_manager.h>
#include <libraries/symbol_library_adapter.h>
#include <pgm_base.h>
#include <project.h>
#include <project/project_file.h>
#include <project_sch.h>
#include <sch_marker.h>
#include <sch_screen.h>
#include <sch_sheet.h>
#include <sch_sheet_path.h>
#include <sch_symbol.h>
#include <schematic.h>
#include <tools/sch_selection_tool.h>
#include <units_provider.h>

#include <wx/filename.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <tuple>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


UNITS_PROVIDER& unitsProvider()
{
    static UNITS_PROVIDER units( schIUScale, EDA_UNITS::MM );
    return units;
}


std::vector<std::pair<SCH_MARKER*, SCH_SCREEN*>> ercMarkers( SCHEMATIC& aSch )
{
    std::vector<std::pair<SCH_MARKER*, SCH_SCREEN*>> out;
    SCH_SCREENS                                      screens( aSch.Root() );

    for( SCH_SCREEN* screen = screens.GetFirst(); screen; screen = screens.GetNext() )
    {
        for( SCH_ITEM* item : screen->Items().OfType( SCH_MARKER_T ) )
        {
            SCH_MARKER* marker = static_cast<SCH_MARKER*>( item );

            if( marker->GetMarkerType() == MARKER_BASE::MARKER_ERC )
                out.emplace_back( marker, screen );
        }
    }

    return out;
}


/// The markers that are what a plugin found (as pcb_drc.cpp's)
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


/// The sheet a marker shows on: its violation's sheet, else the first sheet showing its file.
SCH_SHEET_PATH markerSheet( SCHEMATIC& aSch, SCH_MARKER* aMarker, SCH_SCREEN* aScreen )
{
    std::shared_ptr<ERC_ITEM> item = std::static_pointer_cast<ERC_ITEM>( aMarker->GetRCItem() );
    SCH_SHEET_LIST            sheets = aSch.Hierarchy();

    if( item && item->IsSheetSpecific() )
    {
        if( std::optional<SCH_SHEET_PATH> p = sheets.GetSheetPathByKIIDPath( item->GetSpecificSheetPath().Path() ) )
            return *p;
    }

    for( const SCH_SHEET_PATH& path : sheets )
    {
        if( path.LastScreen() == aScreen )
            return path;
    }

    return SCH_SHEET_PATH();
}


json violationJson( SCHEMATIC& aSch, SCH_MARKER* aMarker, SCH_SCREEN* aScreen )
{
    std::shared_ptr<ERC_ITEM> item = std::static_pointer_cast<ERC_ITEM>( aMarker->GetRCItem() );
    SCH_SHEET_PATH            sheet = markerSheet( aSch, aMarker, aScreen );
    json                      v;

    // (the sort key is bytes: base64, as the op states)
    v["key"] = SHAREDCOPPER::Base64Encode( ERC_EXCLUSION::FromMarker( *aMarker ).GetSortKey() );
    v["code"] = utf8( item->GetSettingsKey() );
    v["title"] = utf8( item->GetErrorText( false ) );
    v["description"] = utf8( item->GetErrorMessage( false ) );
    v["severity"] = aMarker->GetSeverity() == RPT_SEVERITY_ERROR ? "error" : "warning";
    v["excluded"] = aMarker->IsExcluded();
    v["comment"] = utf8( aMarker->GetComment() );
    v["sheet"] = utf8( sheet.Path().AsString() );
    v["sheetName"] = sheet.empty() ? "" : utf8( sheet.size() <= 1 ? wxString( wxS( "Root" ) ) : sheet.Last()->GetName() );
    v["page"] = sheet.empty() ? "" : utf8( sheet.GetPageNumber() );
    v["x"] = (double) aMarker->GetPosition().x * 100;
    v["y"] = (double) aMarker->GetPosition().y * 100;
    v["items"] = json::array();

    if( const auto it = findings().find( aMarker->m_Uuid ); it != findings().end() )
    {
        v["title"] = it->second.title;
        v["by"] = it->second.name;
    }

    for( const KIID& id : { item->GetMainItemID(), item->GetAuxItemID() } )
    {
        if( id == niluuid )
            continue;

        SCH_SHEET_PATH path;
        SCH_ITEM*      resolved = aSch.Hierarchy().ResolveItem( id, &path, true );
        json           i = { { "kiid", utf8( id.AsString() ) } };

        if( resolved )
        {
            // Described on its own sheet (a symbol's reference is its sheet's), not the one shown
            SCH_SHEET_PATH shown = aSch.CurrentSheet();
            aSch.SetCurrentSheet( path );
            i["description"] = utf8( resolved->GetItemDescription( &unitsProvider(), true ) );
            aSch.SetCurrentSheet( shown );
            i["sheet"] = utf8( path.Path().AsString() );
        }

        v["items"].push_back( i );
    }

    google::protobuf::Any any;
    aMarker->Serialize( any );
    std::string bytes;
    any.SerializeToString( &bytes );
    v["marker"] = SHAREDCOPPER::Base64Encode( bytes );
    return v;
}


json report( SCHEMATIC& aSch )
{
    json violations = json::array();
    int  errors = 0, warnings = 0, excluded = 0;

    for( auto& [marker, screen] : ercMarkers( aSch ) )
    {
        json v = violationJson( aSch, marker, screen );

        if( v["excluded"].get<bool>() )
            excluded++;
        else if( v["severity"] == "error" )
            errors++;
        else
            warnings++;

        violations.push_back( std::move( v ) );
    }

    // In a fixed order (the screens' R-trees list markers in an order of their own)
    std::sort( violations.begin(), violations.end(),
               []( const json& a, const json& b )
               {
                   auto k = []( const json& v )
                   {
                       return std::make_tuple( v["severity"] != "error", v["sheet"].get<std::string>(),
                                               v["y"].get<double>(), v["x"].get<double>(),
                                               v["key"].get<std::string>() );
                   };
                   return k( a ) < k( b );
               } );

    return { { "ok", true }, { "errors", errors }, { "warnings", warnings }, { "excluded", excluded },
             { "violations", violations } };
}


/// SCH_EDIT_FRAME::ClearErcMarkers() (the exclusions are the document's, not recorded from markers)
void clearMarkers( int aSchHandle, SCHEMATIC& aSch )
{
    if( SCH_SELECTION_TOOL* sel = SHAREDCOPPER::SchTools( aSchHandle ).sel )
        sel->ClearSelection( true );

    for( auto& [marker, screen] : ercMarkers( aSch ) )
    {
        SHAREDCOPPER::SchViewerForgetItem( aSchHandle, marker );
        findings().erase( marker->m_Uuid );
    }

    SCH_SCREENS screens( aSch.Root() );
    screens.DeleteAllMarkers( MARKER_BASE::MARKER_ERC, true );
}


/// Remove the markers that @a aWhich picks.
void removeMarkers( int aSchHandle, SCHEMATIC& aSch, const std::function<bool( const SCH_MARKER& )>& aWhich )
{
    std::vector<std::pair<SCH_MARKER*, SCH_SCREEN*>> gone;

    for( const auto& at : ercMarkers( aSch ) )
    {
        if( aWhich( *at.first ) )
            gone.push_back( at );
    }

    SCH_SELECTION_TOOL* sel = SHAREDCOPPER::SchTools( aSchHandle ).sel;

    // (The person's selection stays, unless it has one of them)
    if( sel && std::ranges::any_of( gone, []( const auto& aAt ) { return aAt.first->IsSelected(); } ) )
        sel->ClearSelection( true );

    for( auto& [marker, screen] : gone )
    {
        SHAREDCOPPER::SchViewerForgetItem( aSchHandle, marker );
        findings().erase( marker->m_Uuid );
        screen->DeleteItem( marker );
    }
}


/// Whether @a aMarker says something about one of @a aSheets, or about what is in it.
bool isAboutSheets( const SCH_MARKER& aMarker, const std::set<const SCH_SHEET*>& aSheets )
{
    const auto item = std::dynamic_pointer_cast<ERC_ITEM>( aMarker.GetRCItem() );

    const auto goesThrough = [&]( const SCH_SHEET_PATH& aPath )
    {
        for( unsigned i = 0; i < aPath.size(); ++i )
        {
            if( aSheets.contains( aPath.at( i ) ) )
                return true;
        }

        return false;
    };

    return item
           && ( ( item->IsSheetSpecific() && goesThrough( item->GetSpecificSheetPath() ) )
                || ( item->MainItemHasSheetPath() && goesThrough( item->GetMainItemSheetPath() ) )
                || ( item->AuxItemHasSheetPath() && goesThrough( item->GetAuxItemSheetPath() ) ) );
}


/// The markers follow the exclusion set (excluded or not, with its comment).
void applyExclusionsToMarkers( SCHEMATIC& aSch )
{
    ERC_SETTINGS& settings = aSch.ErcSettings();

    for( auto& [marker, screen] : ercMarkers( aSch ) )
    {
        auto it = settings.m_ErcExclusions.find( ERC_EXCLUSION::FromMarker( *marker ) );

        if( it != settings.m_ErcExclusions.end() )
            marker->SetExcluded( true, it->GetComment() );
        else
            marker->SetExcluded( false );
    }
}

} // namespace


std::string SHAREDCOPPER::SchProjectFileRel( SCHEMATIC& aSch )
{
    wxFileName pro( aSch.Project().GetProjectFullName() );
    pro.MakeRelativeTo( wxFileName( aSch.RootScreen()->GetFileName() ).GetPath() );
    return utf8( pro.GetFullPath( wxPATH_UNIX ) );
}


std::string SHAREDCOPPER::SchErcExclusionsState( SCHEMATIC& aSch )
{
    json js = json::array();

    for( const ERC_EXCLUSION& exclusion : aSch.ErcSettings().m_ErcExclusions )
        js.push_back( exclusion );

    return SHAREDCOPPER::Base64Encode( js.dump() );
}


bool SHAREDCOPPER::SchErcSetExclusionsState( SCHEMATIC& aSch, const std::string& aState, std::string* aError )
{
    json js = json::parse( SHAREDCOPPER::Base64Decode( aState ), nullptr, false );

    if( !js.is_array() )
    {
        *aError = "erc-exclusions: the state is not KiCad's exclusion list";
        return false;
    }

    // ERC_SETTINGS' "erc_exclusions" parameter's reader
    std::set<ERC_EXCLUSION, ERC_EXCLUSION_COMPARE> exclusions;

    for( const json& entry : js )
    {
        if( !entry.is_object() )
            continue;

        ERC_EXCLUSION exclusion = entry.get<ERC_EXCLUSION>();

        if( !exclusion.GetSortKey().empty() )
            exclusions.insert( exclusion );
    }

    aSch.ErcSettings().m_ErcExclusions = std::move( exclusions );
    applyExclusionsToMarkers( aSch );
    return true;
}


namespace
{

/// The libraries that the schematic's symbols and their footprints name: the symbols' first.
std::vector<SHAREDCOPPER::NAMED_LIBRARIES> namedLibraries( SCHEMATIC& aSch, const std::string& aSymbolRoot,
                                                           const std::string& aFootprintRoot )
{
    using SHAREDCOPPER::LIB_KIND;
    std::vector<SHAREDCOPPER::NAMED_LIBRARIES> named{ { LIB_KIND::SYMBOL, aSymbolRoot, {} },
                                                      { LIB_KIND::FOOTPRINT, aFootprintRoot, {} } };

    const auto add = [&]( int aList, const LIB_ID& aId )
    {
        if( aId.IsValid() && !aId.GetLibNickname().empty() )
            named[aList].items[aId.GetLibNickname()].insert( aId.GetLibItemName() );
    };

    SCH_SCREENS screens( aSch.Root() );

    for( SCH_SCREEN* screen = screens.GetFirst(); screen; screen = screens.GetNext() )
    {
        for( SCH_ITEM* item : screen->Items().OfType( SCH_SYMBOL_T ) )
        {
            const SCH_SYMBOL* symbol = static_cast<const SCH_SYMBOL*>( item );
            LIB_ID            footprint;

            add( 0, symbol->GetLibId() );

            if( footprint.Parse( symbol->GetField( FIELD_T::FOOTPRINT )->GetText(), true ) < 0 )
                add( 1, footprint );
        }
    }

    return named;
}

} // namespace


std::string SHAREDCOPPER::SchErcLibraryNeeds( int aSch, const std::string& aSymbolRoot, const std::string& aFootprintRoot )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return R"({"ok":false,"error":"bad schematic handle"})";

    json r = { { "ok", true } };

    for( const NAMED_LIBRARIES& named : namedLibraries( *sch, aSymbolRoot, aFootprintRoot ) )
    {
        LIBRARIES libs( named.kind, &sch->Project(), named.officialRoot );
        json      needs = json::array();

        for( const auto& [nickname, items] : named.items )
        {
            json need = json::parse( LibNeed( libs, nickname ) );
            need["items"] = json::array();

            for( const wxString& item : items )
                need["items"].push_back( utf8( item ) );

            needs.push_back( std::move( need ) );
        }

        r[named.kind == LIB_KIND::SYMBOL ? "symbols" : "footprints"] = std::move( needs );
    }

    return r.dump();
}


std::string SHAREDCOPPER::SchErcRun( int aSch, const std::string& aOptsJson )
{
    const json opts = json::parse( aOptsJson, nullptr, false );
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return R"({"ok":false,"error":"bad schematic handle"})";

    auto start = std::chrono::steady_clock::now();

    // The exclusion set is the document's: what ERC records of it on its way is put back
    ERC_SETTINGS& settings = sch->ErcSettings();
    auto          exclusions = settings.m_ErcExclusions;

    clearMarkers( aSch, *sch );

    // Running ERC requires libraries be loaded, so make sure they have been: those that the schematic's names mean here
    std::optional<CHECK_LIBRARIES> libraries;

    if( opts.is_object() && opts.contains( "symbolRoot" ) && opts.contains( "footprintRoot" ) )
        libraries.emplace( &sch->Project(), namedLibraries( *sch, opts["symbolRoot"], opts["footprintRoot"] ) );

    SYMBOL_LIBRARY_ADAPTER* adapter = PROJECT_SCH::SymbolLibAdapter( &sch->Project() );
    adapter->AsyncLoad();
    adapter->BlockUntilLoaded();

    if( std::optional<LIBRARY_MANAGER_ADAPTER*> footprints =
                Pgm().GetLibraryManager().Adapter( LIBRARY_TABLE_TYPE::FOOTPRINT ) )
    {
        ( *footprints )->AsyncLoad();
        ( *footprints )->BlockUntilLoaded();
    }

    ERC_TESTER                          tester( sch );
    std::unique_ptr<DS_PROXY_VIEW_ITEM> drawingSheet( SchDrawingSheetProxy( sch ) );

    tester.RunTests( drawingSheet.get(), nullptr, HeadlessKiway()->KiFACE( KIWAY::FACE_CVPCB ), &sch->Project(),
                     nullptr );

    settings.m_ErcExclusions = std::move( exclusions );
    applyExclusionsToMarkers( *sch );
    SchViewerAfterEdit( aSch, {} );

    json r = report( *sch );
    r["ms"] = std::chrono::duration<double, std::milli>( std::chrono::steady_clock::now() - start ).count();
    return r.dump();
}


int SHAREDCOPPER::SchErcJob( int aSch, JOB_SCH_ERC& aJob, const wxString& aPath, const std::string& aOptsJson, REPORTER& aReporter )
{
    // EESCHEMA_JOBS_HANDLER::JobSchErc(), with its messages
    SCHEMATIC* sch = GetSchematic( aSch );
    const json ran = json::parse( SchErcRun( aSch, aOptsJson ) );

    if( !sch || !ran.value( "ok", false ) )
    {
        aReporter.Report( wxString::FromUTF8( ran.value( "error", std::string( "ERC failed" ) ) ), RPT_SEVERITY_ERROR );
        return CLI::EXIT_CODES::ERR_UNKNOWN;
    }

    auto markers = std::make_shared<SHEETLIST_ERC_ITEMS_PROVIDER>( sch );
    markers->SetSeverities( aJob.m_severity );
    aReporter.Report( wxString::Format( _( "Found %d violations\n" ), markers->GetCount() ), RPT_SEVERITY_INFO );

    EDA_UNITS units = EDA_UNITS::MM;

    if( aJob.m_units == JOB_SCH_ERC::UNITS::INCH )
        units = EDA_UNITS::INCH;
    else if( aJob.m_units == JOB_SCH_ERC::UNITS::MILS )
        units = EDA_UNITS::MILS;

    ERC_REPORT writer( sch, units, markers );
    const bool asJson = aJob.m_format == JOB_SCH_ERC::OUTPUT_FORMAT::JSON;

    if( !( asJson ? writer.WriteJsonReport( aPath ) : writer.WriteTextReport( aPath ) ) )
        return CLI::EXIT_CODES::ERR_INVALID_OUTPUT_CONFLICT;

    return aJob.m_exitCodeViolations && markers->GetCount() > 0 ? CLI::EXIT_CODES::ERR_RC_VIOLATIONS : CLI::EXIT_CODES::SUCCESS;
}


void SHAREDCOPPER::SchErcForgetSheets( int aSch, const std::set<const SCH_SHEET*>& aSheets )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( sch && !aSheets.empty() )
        removeMarkers( aSch, *sch, [&]( const SCH_MARKER& aMarker ) { return isAboutSheets( aMarker, aSheets ); } );
}


std::string SHAREDCOPPER::SchErcReport( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    return sch ? report( *sch ).dump() : R"({"ok":false,"error":"bad schematic handle"})";
}


std::string SHAREDCOPPER::SchErcFindings( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    json       in = json::parse( aJson, nullptr, false );

    if( !sch || !in.is_object() )
        return R"({"ok":false,"error":"bad findings"})";

    const std::string plugin = in.value( "plugin", "" );

    if( !in.value( "add", false ) )
    {
        removeMarkers( aSch, *sch,
                       [&]( const SCH_MARKER& aMarker )
                       {
                           const auto it = findings().find( aMarker.m_Uuid );
                           return it != findings().end() && it->second.plugin == plugin;
                       } );
    }

    SCH_SHEET_LIST sheets = sch->Hierarchy();
    json           added = json::array();

    for( const json& f : in.value( "findings", json::array() ) )
    {
        std::vector<KIID>       ids;
        std::optional<VECTOR2I> at;
        SCH_SHEET_PATH          sheet;
        const std::string       wanted = f.value( "sheet", "" );

        // (The core's schematic counts in 100 nm)
        if( f.contains( "x" ) && f.contains( "y" ) )
            at = VECTOR2I( KiROUND( f["x"].get<double>() / 100 ), KiROUND( f["y"].get<double>() / 100 ) );

        for( const json& id : f.value( "items", json::array() ) )
        {
            const wxString text = wxString::FromUTF8( id.get<std::string>() );

            if( !KIID::SniffTest( text ) || ids.size() == 2 )
                continue;

            ids.emplace_back( text );

            SCH_SHEET_PATH path;
            SCH_ITEM*      item = sheets.ResolveItem( ids.back(), &path, true );

            if( item && sheet.empty() )
                sheet = path;

            if( item && !at )
                at = item->GetPosition();
        }

        std::shared_ptr<ERC_ITEM> item =
                ERC_ITEM::Create( f.value( "severity", "" ) == "warning" ? ERCE_GENERIC_WARNING : ERCE_GENERIC_ERROR );

        if( !wanted.empty() )
        {
            sheet = SCH_SHEET_PATH();

            for( const SCH_SHEET_PATH& path : sheets )
            {
                if( utf8( path.Path().AsString() ) == wanted )
                    sheet = path;
            }

            if( !sheet.empty() )
                item->SetSheetSpecificPath( sheet );
        }

        if( !at || ( sheet.empty() && ( !wanted.empty() || !ids.empty() ) ) )
            continue;

        const std::string title = f.value( "title", "" );
        const std::string detail = f.value( "detail", "" );
        item->SetErrorMessage( wxString::FromUTF8( detail.empty() ? title : title + " (" + detail + ")" ) );

        if( !ids.empty() )
            item->SetItems( ids );

        SCH_MARKER* marker = new SCH_MARKER( item, *at );
        findings()[marker->m_Uuid] = { plugin, in.value( "name", "" ), title };
        added.push_back( utf8( marker->m_Uuid.AsString() ) );
        ( sheet.empty() ? sch->RootScreen() : sheet.LastScreen() )->Append( marker );
    }

    applyExclusionsToMarkers( *sch );
    SchViewerAfterEdit( aSch, {} );

    json r = report( *sch );
    r["added"] = std::move( added );
    return r.dump();
}


std::string SHAREDCOPPER::SchErcShow( int aSch, const std::string& aReportJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    json       in = json::parse( aReportJson, nullptr, false );

    if( !sch || !in.is_object() )
        return R"({"ok":false,"error":"bad report"})";

    removeMarkers( aSch, *sch,
                   []( const SCH_MARKER& aMarker )
                   {
                       return !findings().contains( aMarker.m_Uuid );
                   } );
    SCH_SHEET_LIST sheets = sch->Hierarchy();

    for( const json& v : in.value( "violations", json::array() ) )
    {
        google::protobuf::Any any;
        kiapi::schematic::ErcMarker msg;

        if( !any.ParseFromString( SHAREDCOPPER::Base64Decode( v.value( "marker", "" ) ) ) || !any.UnpackTo( &msg ) )
            continue;

        // The sheets the report names may be gone since (the document moved on): those markers go
        SCH_MARKER* marker = SCH_MARKER::FromProto( msg, sheets );

        if( !marker )
            continue;

        // The protobuf has the violation's kind, not ERC's message about this one ("Netclass X is
        // not defined"): the report's
        std::string description = v.value( "description", "" );

        if( !description.empty() )
            marker->GetRCItem()->SetErrorMessage( wxString::FromUTF8( description ) );

        // Where ResolveERCExclusionsPostUpdate() puts a marker: its main item's sheet, else the root
        SCH_SHEET_PATH errorPath;
        std::ignore = sheets.ResolveItem( marker->GetRCItem()->GetMainItemID(), &errorPath );
        SCH_SCREEN* screen = errorPath.LastScreen() ? errorPath.LastScreen() : sch->RootScreen();

        std::shared_ptr<ERC_ITEM> item = std::static_pointer_cast<ERC_ITEM>( marker->GetRCItem() );

        if( item->IsSheetSpecific() && item->GetSpecificSheetPath().LastScreen() )
            screen = item->GetSpecificSheetPath().LastScreen();

        screen->Append( marker );
    }

    applyExclusionsToMarkers( *sch );
    SchViewerAfterEdit( aSch, {} );
    return report( *sch ).dump();
}


void SHAREDCOPPER::SchErcClear( int aSch )
{
    if( SCHEMATIC* sch = GetSchematic( aSch ) )
    {
        clearMarkers( aSch, *sch );
        SchViewerAfterEdit( aSch, {} );
    }
}


std::string SHAREDCOPPER::SchErcExclude( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    json       in = json::parse( aJson, nullptr, false );

    if( !sch || !in.is_object() )
        return R"({"ok":false,"error":"bad request","ops":[]})";

    std::string key = in.value( "key", "" );
    SCH_MARKER* marker = nullptr;

    for( auto& [m, screen] : ercMarkers( *sch ) )
    {
        if( SHAREDCOPPER::Base64Encode( ERC_EXCLUSION::FromMarker( *m ).GetSortKey() ) == key )
            marker = m;
    }

    if( !marker )
        return R"({"ok":false,"error":"That violation is no longer in the schematic. Run ERC again.","ops":[]})";

    // DIALOG_ERC's Exclude (with its comment) and Remove Exclusion, kept in the project's settings
    ERC_SETTINGS& settings = sch->ErcSettings();
    std::string   before = SchErcExclusionsState( *sch );
    ERC_EXCLUSION exclusion = ERC_EXCLUSION::FromMarker( *marker );
    wxString      comment = wxString::FromUTF8( in.value( "comment", "" ) );

    settings.m_ErcExclusions.erase( exclusion );

    if( in.value( "exclude", true ) )
    {
        exclusion.SetComment( comment );
        settings.m_ErcExclusions.insert( exclusion );
    }

    applyExclusionsToMarkers( *sch );
    SchViewerAfterEdit( aSch, {} );

    std::string after = SchErcExclusionsState( *sch );
    json        ops = json::array();

    if( after != before )
    {
        ops.push_back( { { "kind", "modify" },
                         { "kiid", ERC_EXCLUSIONS_KIID },
                         { "type", "ERC_EXCLUSIONS" },
                         { "parent", SchProjectFileRel( *sch ) },
                         { "before", before },
                         { "after", after } } );
    }

    json out = report( *sch );
    out["ops"] = ops;
    return out.dump();
}
