/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb: Update PCB from Schematic / Update Schematic from PCB (project_sync.h).
 */

#include "project_sync.h"
#include "project_libs.h"
#include "capture.h"
#include "footprints.h"
#include "harness.h"
#include "report_collector.h"
#include "sch_netlist.h"
#include "viewer.h"

#include <autorouter/spread_footprints.h>
#include <board.h>
#include <board_commit.h>
#include <component_classes/component_class_manager.h>
#include <footprint.h>
#include <env_vars.h>
#include <libraries/library_manager.h>
#include <libraries/library_table.h>
#include <netlist_reader/board_netlist_updater.h>
#include <netlist_reader/netlist_reader.h>
#include <netlist_reader/pcb_netlist.h>
#include <netlist_reader/pcb_netlist_utils.h>
#include <project.h>
#include <richio.h>

#include <wx/filename.h>

#include <nlohmann/json.hpp>

#include <map>
#include <memory>
#include <optional>
#include <set>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return aStr.ToStdString( wxConvUTF8 );
}


json errorReply( const std::string& aWhy )
{
    return { { "ok", false }, { "error", aWhy } };
}


json updatePcbDefaults()
{
    return { { "relink", false },         { "deleteExtraFootprints", false }, { "replaceFootprints", true },
             { "transferGroups", false }, { "overrideLocks", false },         { "updateFields", true },
             { "removeExtraFields", false } };
}


/// PCB_EDIT_FRAME::OnNetlistChanged() (HEADLESS_PCB_CONTEXT's, which has no canvas or drag): nets and
/// net classes, component classes, then the new footprints spread, here in a commit of their own
/// so their places travel with the update.
void afterNetlistChanged( int aBoard, BOARD* aPcb, std::vector<FOOTPRINT*> aAdded,
                          std::vector<json>* aGroups, std::vector<BOARD_ITEM*>* aOrphans )
{
    aPcb->SynchronizeNetsAndNetClasses( false );
    aPcb->GetComponentClassManager().InvalidateComponentClasses();
    aPcb->GetComponentClassManager().RebuildRequiredCaches();

    if( aAdded.empty() )
        return;

    std::unique_ptr<BOARD_COMMIT> commit = KICADWEB::MakeCaptureCommit( KICADWEB::GetToolManager( aBoard ), aGroups,
                                                                        aOrphans );

    for( FOOTPRINT* fp : aAdded )
        commit->Modify( fp );

    SpreadFootprints( &aAdded, { 0, 0 }, true );
    commit->Push( _( "Update Netlist" ) );
}


/// Run @a aUpdate on a capturing commit (or none, for a dry run) and return the merged op group.
json runUpdater( int aBoard, bool aDryRun,
                 const std::function<std::vector<FOOTPRINT*>( std::optional<BOARD_NETLIST_UPDATER>& )>& aUpdate )
{
    BOARD*                   board = KICADWEB::GetBoard( aBoard );
    TOOL_MANAGER*            mgr = KICADWEB::GetToolManager( aBoard );
    std::vector<json>        groups;
    std::vector<BOARD_ITEM*> orphans;

    {
        std::unique_ptr<BOARD_COMMIT>        commit;
        std::optional<BOARD_NETLIST_UPDATER> updater;

        if( aDryRun )
        {
            updater.emplace( mgr, board );
        }
        else
        {
            commit = KICADWEB::MakeCaptureCommit( mgr, &groups, &orphans );
            updater.emplace( mgr, board, *commit );
        }

        std::vector<FOOTPRINT*> added = aUpdate( updater );

        if( !aDryRun )
            afterNetlistChanged( aBoard, board, added, &groups, &orphans );
    }

    json ops = KICADWEB::MergeOpGroups( aBoard, groups );

    for( BOARD_ITEM* item : orphans )
        delete item;

    if( !aDryRun )
        KICADWEB::ViewerAfterCommit( aBoard );

    return ops;
}

} // namespace


std::string KICADWEB::ProjectUpdatePcbDefaults()
{
    return updatePcbDefaults().dump();
}


std::string KICADWEB::ProjectFootprintLibs( int aSch, const std::string& aLibRoot )
{
    NETLIST netlist;

    if( std::optional<json> err = KICADWEB::ReadSchematicNetlist( aSch, true, netlist ) )
        return err->dump();

    KICADWEB::LIBRARY_SOURCE     source( SchProject( aSch ), aLibRoot );
    std::set<wxString> nicknames;

    for( unsigned i = 0; i < netlist.GetCount(); i++ )
    {
        const LIB_ID& id = netlist.GetComponent( i )->GetFPID();

        if( !id.GetLibNickname().empty() )
            nicknames.insert( id.GetLibNickname() );
    }

    json libs = json::array();

    for( const wxString& nick : nicknames )
    {
        libs.push_back( { { "nickname", utf8( nick ) }, { "project", source.InProject( nick ) },
                          { "available", source.Available( nick ) } } );
    }

    return json( { { "ok", true }, { "libs", libs } } ).dump();
}


std::string KICADWEB::ProjectUpdatePcb( int aBoard, int aSch, const std::string& aLibRoot, const std::string& aOptsJson,
                                        bool aDryRun )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorReply( "bad board handle" ).dump();

    json o = updatePcbDefaults();
    json in = json::parse( aOptsJson, nullptr, false );

    if( in.is_object() )
        o.update( in );

    // BOARD_EDITOR_CONTROL::UpdatePCBFromSchematic(): the schematic's netlist, then the dialog
    NETLIST netlist;

    if( std::optional<json> err = KICADWEB::ReadSchematicNetlist( aSch, o.value( "allowDuplicateSheetNames", false ), netlist ) )
        return err->dump();

    // DIALOG_UPDATE_PCB: sorted by reference; DIALOG_UPDATE_PCB::PerformUpdate()'s settings
    const bool relink = o.value( "relink", false );
    const bool replace = o.value( "replaceFootprints", true );

    netlist.SortByReference();
    netlist.SetFindByTimeStamp( !relink );
    netlist.SetReplaceFootprints( replace );

    KICADWEB::LIBRARY_SOURCE   source( SchProject( aSch ), aLibRoot );
    REPORT_COLLECTOR reporter;
    int              errors = 0, warnings = 0, newFootprints = 0;
    json             added = json::array();

    json ops = runUpdater(
            aBoard, aDryRun,
            [&]( std::optional<BOARD_NETLIST_UPDATER>& u ) -> std::vector<FOOTPRINT*>
            {
                u->SetReporter( &reporter );
                u->SetIsDryRun( aDryRun );
                // The dialog starts pcbnew's move of the new footprints; a page has no such move
                // in progress, so they are not marked just added (as the IPC API's ImportNetlist)
                u->SetWillDrag( false );
                u->SetLookupByTimestamp( !relink );
                u->SetDeleteUnusedFootprints( o.value( "deleteExtraFootprints", false ) );
                u->SetReplaceFootprints( replace );
                u->SetTransferGroups( o.value( "transferGroups", false ) );
                u->SetApplyDesignBlockLayouts( false );
                u->SetOverrideLocks( o.value( "overrideLocks", false ) );
                u->SetUpdateFields( o.value( "updateFields", true ) );
                u->SetRemoveExtraFields( o.value( "removeExtraFields", false ) );
                u->SetFootprintLoader( [&]( const LIB_ID& aId ) { return source.Load( board, aId ); } );
                u->UpdateNetlist( netlist );

                errors = u->GetErrorCount();
                warnings = u->GetWarningCount();
                newFootprints = u->GetNewFootprintCount();

                std::vector<FOOTPRINT*> fps = u->GetAddedFootprints();

                for( FOOTPRINT* fp : fps )
                    added.push_back( utf8( fp->m_Uuid.AsString() ) );

                return fps;
            } );

    json j;
    j["ok"] = true;
    j["dryRun"] = aDryRun;
    j["options"] = o;
    j["report"] = reporter.Json();
    j["errors"] = errors;
    j["warnings"] = warnings;
    j["newFootprints"] = newFootprints;
    j["added"] = added;
    j["ops"] = ops;
    return j.dump();
}


std::string KICADWEB::ProjectUpdateSchematicDefaults()
{
    return SchUpdateFromPcbDefaults();
}


std::string KICADWEB::ProjectUpdateSchematic( int aSch, int aBoard, const std::string& aOptsJson, bool aDryRun )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorReply( "bad board handle" ).dump();

    // BACK_ANNOTATE::FetchNetlistFromPCB(): the board editor's answer to MAIL_PCB_GET_NETLIST
    return SchUpdateFromPcb( aSch, FormatBoardNetlist( board ), aOptsJson, aDryRun );
}


std::string KICADWEB::ProjectRelinkFootprints( int aBoard, int aSch, const std::string& aLibRoot )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorReply( "bad board handle" ).dump();

    // MAIL_PCB_UPDATE_LINKS: the schematic's netlist (no annotation question), by reference,
    // nothing replaced or deleted, then OnNetlistChanged()
    NETLIST netlist;

    if( std::optional<json> err = KICADWEB::ReadSchematicNetlist( aSch, true, netlist ) )
        return err->dump();

    KICADWEB::LIBRARY_SOURCE   source( SchProject( aSch ), aLibRoot );
    REPORT_COLLECTOR reporter;

    json ops = runUpdater( aBoard, false,
                           [&]( std::optional<BOARD_NETLIST_UPDATER>& u ) -> std::vector<FOOTPRINT*>
                           {
                               u->SetReporter( &reporter );
                               u->SetWillDrag( false );
                               u->SetLookupByTimestamp( false );
                               u->SetDeleteUnusedFootprints( false );
                               u->SetReplaceFootprints( false );
                               u->SetTransferGroups( false );
                               u->SetFootprintLoader( [&]( const LIB_ID& aId ) { return source.Load( board, aId ); } );
                               u->UpdateNetlist( netlist );
                               return u->GetAddedFootprints();
                           } );

    return json( { { "ok", true }, { "report", reporter.Json() }, { "ops", ops } } ).dump();
}


std::optional<json> KICADWEB::ReadSchematicNetlist( int aSch, bool aAllowDuplicateSheetNames, NETLIST& aNetlist,
                                                    const wxString& aNotAnnotatedMessage )
{
    json nl = json::parse( KICADWEB::SchNetlistForPcb( aSch, aAllowDuplicateSheetNames, aNotAnnotatedMessage ) );

    if( !nl.value( "ok", false ) )
        return nl;

    try
    {
        KICAD_NETLIST_READER reader( new STRING_LINE_READER( nl["netlist"].get<std::string>(), _( "Eeschema netlist" ) ),
                                     &aNetlist );
        reader.LoadNetlist();
    }
    catch( const IO_ERROR& e )
    {
        return errorReply( "the schematic's netlist could not be read: " + utf8( e.What() ) );
    }

    return std::nullopt;
}


KICADWEB::LIBRARY_SOURCE::LIBRARY_SOURCE( PROJECT* aProject, const std::string& aLibRoot ) :
        m_libRoot( aLibRoot )
{
    if( !aProject )
        return;

    wxFileName path( aProject->GetProjectPath(), wxS( "fp-lib-table" ) );

    if( !path.FileExists() )
        return;

    LIBRARY_TABLE table( path, LIBRARY_TABLE_SCOPE::PROJECT );

    // The official libraries live at the root here, as at KICAD10_FOOTPRINT_DIR on the desktop: a
    // project row naming one of them through that variable is that official library
    const wxString officialVar = wxS( "${" ) + ENV_VAR::GetVersionedEnvVarName( wxS( "FOOTPRINT_DIR" ) ) + wxS( "}" );

    for( const LIBRARY_TABLE_ROW& row : table.Rows() )
    {
        if( row.Disabled() )
            continue;

        wxString uri = row.URI();

        if( uri.StartsWith( officialVar ) )
        {
            wxString rest = uri.Mid( officialVar.length() );

            if( rest == wxS( "/" ) + row.Nickname() + wxS( ".pretty" ) )
                continue; // the official library of that name

            uri = wxString::FromUTF8( m_libRoot ) + rest;
        }

        m_project_rows[row.Nickname()] = utf8( LIBRARY_MANAGER::ExpandURI( uri, *aProject ) );
        m_project_uris[row.Nickname()] = utf8( row.URI() );
    }
}


std::string KICADWEB::LIBRARY_SOURCE::Dir( const wxString& aNickname ) const
{
    auto it = m_project_rows.find( aNickname );
    return it != m_project_rows.end() ? it->second : m_libRoot + "/" + utf8( aNickname ) + ".pretty";
}


bool KICADWEB::LIBRARY_SOURCE::Available( const wxString& aNickname ) const
{
    return wxFileName::DirExists( wxString::FromUTF8( Dir( aNickname ) ) );
}


FOOTPRINT* KICADWEB::LIBRARY_SOURCE::Load( BOARD* aBoard, const LIB_ID& aId ) const
{
    if( aId.GetLibNickname().empty() || aId.GetLibItemName().empty() )
        return nullptr;

    std::string                why;
    std::unique_ptr<FOOTPRINT> fp = KICADWEB::LoadLibraryFootprint( Dir( aId.GetLibNickname() ),
                                                                     utf8( aId.GetLibItemName() ), &why );

    if( !fp )
        return nullptr;

    LIB_ID id = fp->GetFPID();
    id.SetLibNickname( aId.GetLibNickname() );
    fp->SetFPID( id );
    fp->SetParent( nullptr );
    fp->SetParentGroup( nullptr );
    PrepareLibraryFootprint( aBoard, fp.get() );
    return fp.release();
}
