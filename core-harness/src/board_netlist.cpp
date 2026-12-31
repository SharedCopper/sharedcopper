/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a netlist into a board (board_netlist.h).
 */

#include "board_netlist.h"
#include "board_net_chains.h"
#include "board_variants.h"
#include "board_setup.h"
#include "capture.h"
#include "collab.h"
#include "harness.h"
#include "lib_tables.h"
#include "report_collector.h"
#include "viewer.h"

#include <autorouter/spread_footprints.h>
#include <board.h>
#include <board_commit.h>
#include <component_classes/component_class_manager.h>
#include <footprint.h>
#include <netlist_reader/board_netlist_updater.h>
#include <netlist_reader/netlist_reader.h>
#include <netlist_reader/pcb_netlist.h>
#include <pcb_group.h>
#include <richio.h>

#include <algorithm>
#include <memory>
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

    std::unique_ptr<BOARD_COMMIT> commit = SHAREDCOPPER::MakeCaptureCommit( SHAREDCOPPER::GetToolManager( aBoard ), aGroups,
                                                                            aOrphans );

    for( FOOTPRINT* fp : aAdded )
        commit->Modify( fp );

    SpreadFootprints( &aAdded, { 0, 0 }, true );
    commit->Push( _( "Update Netlist" ) );
}


/// The netlist a file's text holds, as PCB_EDIT_FRAME::ReadNetlistFromFile() reads the file. The error reply, or nothing.
std::optional<json> readNetlist( const std::string& aText, NETLIST& aNetlist )
{
    try
    {
        STRING_LINE_READER guess( aText, _( "Netlist" ) );
        auto               text = std::make_unique<STRING_LINE_READER>( aText, _( "Netlist" ) );

        std::unique_ptr<NETLIST_READER> reader;

        switch( NETLIST_READER::GuessNetlistFileType( &guess ) )
        {
        case NETLIST_READER::KICAD:
            reader = std::make_unique<KICAD_NETLIST_READER>( text.release(), &aNetlist );
            break;

        case NETLIST_READER::LEGACY:
        case NETLIST_READER::ORCAD:
            reader = std::make_unique<LEGACY_NETLIST_READER>( text.release(), &aNetlist );
            break;

        default:
            return errorReply( "This file isn't a KiCad or OrCAD PCB2 netlist." );
        }

        reader->LoadNetlist();
    }
    catch( const IO_ERROR& e )
    {
        return errorReply( utf8( e.What() ) );
    }

    return std::nullopt;
}

} // namespace


json SHAREDCOPPER::NetlistUpdateDefaults()
{
    return { { "relink", false },         { "deleteExtraFootprints", false }, { "replaceFootprints", true },
             { "transferGroups", false }, { "applyBlockLayouts", false },     { "overrideLocks", false },
             { "updateFields", true },    { "removeExtraFields", false } };
}


json SHAREDCOPPER::RunNetlistUpdater( int aBoard, bool aDryRun,
                                      const std::function<std::vector<FOOTPRINT*>( std::optional<BOARD_NETLIST_UPDATER>& )>& aUpdate,
                                      const std::function<void( BOARD_COMMIT& )>& aThen )
{
    BOARD*                   board = GetBoard( aBoard );
    TOOL_MANAGER*            mgr = GetToolManager( aBoard );
    std::vector<json>        groups;
    std::vector<BOARD_ITEM*> orphans;

    // (the update sets them on the nets and the board, which aren't items: no commit has them)
    const json chains = aDryRun ? json() : BoardNetChainsJson( *board );
    const json variants = aDryRun ? json() : BoardVariantsJson( *board );

    {
        std::unique_ptr<BOARD_COMMIT>        commit;
        std::optional<BOARD_NETLIST_UPDATER> updater;

        if( aDryRun )
        {
            updater.emplace( mgr, board );
        }
        else
        {
            commit = MakeCaptureCommit( mgr, &groups, &orphans );
            updater.emplace( mgr, board, *commit );
        }

        std::vector<FOOTPRINT*> added = aUpdate( updater );

        if( !aDryRun )
            afterNetlistChanged( aBoard, board, added, &groups, &orphans );

        if( !aDryRun && aThen )
        {
            std::unique_ptr<BOARD_COMMIT> then = MakeCaptureCommit( mgr, &groups, &orphans );
            aThen( *then );

            if( !then->Empty() )
                then->Push( _( "Update Netlist" ) );
        }
    }

    if( !aDryRun && chains != BoardNetChainsJson( *board ) )
        groups.push_back( json::array( { BoardPieceOp( *board, BOARD_NET_CHAINS_KIID, chains ) } ) );

    if( !aDryRun && variants != BoardVariantsJson( *board ) )
        groups.push_back( json::array( { BoardPieceOp( *board, BOARD_VARIANTS_KIID, variants ) } ) );

    json ops = MergeOpGroups( aBoard, groups );

    for( BOARD_ITEM* item : orphans )
        delete item;

    if( !aDryRun )
        ViewerAfterCommit( aBoard );

    return ops;
}


json SHAREDCOPPER::UpdateBoardFromNetlist( int aBoard, NETLIST& aNetlist, const LIBRARY_SOURCE& aSource, const json& aOpts,
                                           bool aDryRun, const LAYOUT_APPLIER& aLayouts )
{
    BOARD* board = GetBoard( aBoard );

    // DIALOG_UPDATE_PCB: sorted by reference; DIALOG_UPDATE_PCB::PerformUpdate()'s settings, which
    // DIALOG_IMPORT_NETLIST::loadNetlist() shares
    const bool relink = aOpts.value( "relink", false );
    const bool replace = aOpts.value( "replaceFootprints", true );
    const bool groups = aOpts.value( "transferGroups", false );
    const bool layouts = aLayouts && groups && aOpts.value( "applyBlockLayouts", false );

    aNetlist.SortByReference();
    aNetlist.SetFindByTimeStamp( !relink );
    aNetlist.SetReplaceFootprints( replace );

    REPORT_COLLECTOR        reporter;
    int                     errors = 0, warnings = 0, newFootprints = 0;
    json                    added = json::array();
    std::vector<PCB_GROUP*> newGroups;

    auto update = [&]( std::optional<BOARD_NETLIST_UPDATER>& u ) -> std::vector<FOOTPRINT*>
    {
        u->SetReporter( &reporter );
        u->SetIsDryRun( aDryRun );
        // The dialog starts pcbnew's move of the new footprints; a page has no such move
        // in progress, so they are not marked just added (as the IPC API's ImportNetlist)
        u->SetWillDrag( false );
        u->SetLookupByTimestamp( !relink );
        u->SetDeleteUnusedFootprints( aOpts.value( "deleteExtraFootprints", false ) );
        u->SetReplaceFootprints( replace );
        u->SetTransferGroups( groups );
        u->SetApplyDesignBlockLayouts( layouts );
        u->SetOverrideLocks( aOpts.value( "overrideLocks", false ) );
        u->SetUpdateFields( aOpts.value( "updateFields", true ) );
        u->SetRemoveExtraFields( aOpts.value( "removeExtraFields", false ) );
        u->SetFootprintLoader( [&]( const LIB_ID& aId ) { return aSource.Load( board, aId ); } );
        u->UpdateNetlist( aNetlist );

        errors = u->GetErrorCount();
        warnings = u->GetWarningCount();
        newFootprints = u->GetNewFootprintCount();

        if( layouts )
            newGroups = u->GetAddedGroups();

        std::vector<FOOTPRINT*> fps = u->GetAddedFootprints();

        for( FOOTPRINT* fp : fps )
            added.push_back( utf8( fp->m_Uuid.AsString() ) );

        return fps;
    };

    json ops = RunNetlistUpdater( aBoard, aDryRun, update,
                                  [&]( BOARD_COMMIT& aCommit )
                                  {
                                      if( layouts )
                                          aLayouts( newGroups, reporter, warnings, aCommit );
                                  } );

    json j;
    j["ok"] = true;
    j["dryRun"] = aDryRun;
    j["options"] = aOpts;
    j["report"] = reporter.Json();
    j["errors"] = errors;
    j["warnings"] = warnings;
    j["newFootprints"] = newFootprints;
    j["added"] = added;
    j["ops"] = ops;
    return j;
}


json SHAREDCOPPER::NetlistFootprintLibs( NETLIST& aNetlist, const LIBRARY_SOURCE& aSource )
{
    std::set<wxString> nicknames;

    for( unsigned i = 0; i < aNetlist.GetCount(); i++ )
    {
        const LIB_ID& id = aNetlist.GetComponent( i )->GetFPID();

        if( !id.GetLibNickname().empty() )
            nicknames.insert( id.GetLibNickname() );
    }

    json libs = json::array();

    for( const wxString& nick : nicknames )
        libs.push_back( json::parse( LibNeed( aSource.Libraries(), nick ) ) );

    return { { "ok", true }, { "libs", libs } };
}


std::string SHAREDCOPPER::BoardNetlistInfo( int aBoard, int aSch, const std::string& aText, const std::string& aLibRoot )
{
    BOARD*  board = GetBoard( aBoard );
    NETLIST netlist;

    if( !board )
        return errorReply( "bad board handle" ).dump();

    if( std::optional<json> err = readNetlist( aText, netlist ) )
        return err->dump();

    std::set<KIID_PATH> paths;
    std::set<wxString>  references;
    int                 byId = 0, byReference = 0;

    for( const FOOTPRINT* fp : board->Footprints() )
    {
        paths.insert( fp->GetPath() );
        references.insert( fp->GetReference() );
    }

    for( unsigned i = 0; i < netlist.GetCount(); i++ )
    {
        const COMPONENT* part = netlist.GetComponent( i );

        byReference += references.count( part->GetReference() );

        // (as BOARD_NETLIST_UPDATER finds it)
        byId += std::any_of( part->GetKIIDs().begin(), part->GetKIIDs().end(),
                             [&]( const KIID& aId )
                             {
                                 KIID_PATH path = part->GetPath();
                                 path.push_back( aId );
                                 return paths.count( path ) > 0;
                             } );
    }

    json r = NetlistFootprintLibs( netlist, LIBRARY_SOURCE( LibProject( aSch ), aLibRoot ) );
    r["parts"] = netlist.GetCount();
    r["byId"] = byId;
    r["byReference"] = byReference;
    return r.dump();
}


std::string SHAREDCOPPER::BoardImportNetlist( int aBoard, int aSch, const std::string& aText, const std::string& aLibRoot,
                                              const std::string& aOptsJson, bool aDryRun )
{
    if( !GetBoard( aBoard ) || !GetToolManager( aBoard ) )
        return errorReply( "bad board handle" ).dump();

    json o = NetlistUpdateDefaults();

    if( json in = json::parse( aOptsJson, nullptr, false ); in.is_object() )
        o.update( in );

    NETLIST netlist;

    if( std::optional<json> err = readNetlist( aText, netlist ) )
        return err->dump();

    return UpdateBoardFromNetlist( aBoard, netlist, LIBRARY_SOURCE( LibProject( aSch ), aLibRoot ), o, aDryRun ).dump();
}
