/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Update PCB from Schematic / Update Schematic from PCB (project_sync.h).
 */

#include "project_sync.h"
#include "project_nets.h"
#include "project_libs.h"
#include "capture.h"
#include "footprints.h"
#include "harness.h"
#include "pcb_design_blocks.h"
#include "report_collector.h"
#include "sch_netlist.h"
#include "viewer.h"

#include <autorouter/spread_footprints.h>
#include <board.h>
#include <board_commit.h>
#include <component_classes/component_class_manager.h>
#include <footprint.h>
#include <netlist_reader/board_netlist_updater.h>
#include <netlist_reader/netlist_reader.h>
#include <netlist_reader/pcb_netlist.h>
#include <netlist_reader/pcb_netlist_utils.h>
#include <pcb_group.h>
#include <project.h>
#include <richio.h>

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
             { "transferGroups", false }, { "applyBlockLayouts", false },     { "overrideLocks", false },
             { "updateFields", true },    { "removeExtraFields", false } };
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


/// Run @a aUpdate on a capturing commit (or none, for a dry run), then @a aThen on another, once the new footprints have
/// their places, and return the merged op group.
json runUpdater( int aBoard, bool aDryRun,
                 const std::function<std::vector<FOOTPRINT*>( std::optional<BOARD_NETLIST_UPDATER>& )>& aUpdate,
                 const std::function<void( BOARD_COMMIT& )>& aThen = {} )
{
    BOARD*                   board = SHAREDCOPPER::GetBoard( aBoard );
    TOOL_MANAGER*            mgr = SHAREDCOPPER::GetToolManager( aBoard );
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
            commit = SHAREDCOPPER::MakeCaptureCommit( mgr, &groups, &orphans );
            updater.emplace( mgr, board, *commit );
        }

        std::vector<FOOTPRINT*> added = aUpdate( updater );

        if( !aDryRun )
            afterNetlistChanged( aBoard, board, added, &groups, &orphans );

        if( !aDryRun && aThen )
        {
            std::unique_ptr<BOARD_COMMIT> then = SHAREDCOPPER::MakeCaptureCommit( mgr, &groups, &orphans );
            aThen( *then );

            if( !then->Empty() )
                then->Push( _( "Update Netlist" ) );
        }
    }

    json ops = SHAREDCOPPER::MergeOpGroups( aBoard, groups );

    for( BOARD_ITEM* item : orphans )
        delete item;

    if( !aDryRun )
        SHAREDCOPPER::ViewerAfterCommit( aBoard );

    return ops;
}

} // namespace


std::string SHAREDCOPPER::ProjectUpdatePcbDefaults()
{
    return updatePcbDefaults().dump();
}


std::string SHAREDCOPPER::ProjectFootprintLibs( int aSch, const std::string& aLibRoot )
{
    NETLIST netlist;

    if( std::optional<json> err = SHAREDCOPPER::ReadSchematicNetlist( aSch, true, netlist ) )
        return err->dump();

    SHAREDCOPPER::LIBRARY_SOURCE     source( SchProject( aSch ), aLibRoot );
    std::set<wxString> nicknames;

    for( unsigned i = 0; i < netlist.GetCount(); i++ )
    {
        const LIB_ID& id = netlist.GetComponent( i )->GetFPID();

        if( !id.GetLibNickname().empty() )
            nicknames.insert( id.GetLibNickname() );
    }

    json libs = json::array();

    for( const wxString& nick : nicknames )
        libs.push_back( json::parse( LibNeed( source.Libraries(), nick ) ) );

    return json( { { "ok", true }, { "libs", libs } } ).dump();
}


std::string SHAREDCOPPER::ProjectUpdatePcb( int aBoard, int aSch, const std::string& aLibRoot, const std::string& aOptsJson,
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

    if( std::optional<json> err = SHAREDCOPPER::ReadSchematicNetlist( aSch, o.value( "allowDuplicateSheetNames", false ), netlist ) )
        return err->dump();

    // DIALOG_UPDATE_PCB: sorted by reference; DIALOG_UPDATE_PCB::PerformUpdate()'s settings
    const bool relink = o.value( "relink", false );
    const bool replace = o.value( "replaceFootprints", true );

    netlist.SortByReference();
    netlist.SetFindByTimeStamp( !relink );
    netlist.SetReplaceFootprints( replace );

    SHAREDCOPPER::LIBRARY_SOURCE   source( SchProject( aSch ), aLibRoot );
    REPORT_COLLECTOR reporter;
    int              errors = 0, warnings = 0, newFootprints = 0;
    json             added = json::array();

    std::vector<PCB_GROUP*> newGroups;

    // DIALOG_UPDATE_PCB::PerformUpdate(): the new groups that come from a design block get its layout
    auto applyLayouts = [&]( BOARD_COMMIT& aCommit )
    {
        for( PCB_GROUP* group : newGroups )
        {
            if( !group->HasDesignBlockLink() )
                continue;

            const wxString    block = group->GetDesignBlockLibId().GetUniStringLibId();
            const std::string why = ApplyBlockLayout( *board, aSch, *group, aCommit );

            if( why.empty() )
            {
                reporter.Report( wxString::Format( _( "Applied the layout of design block '%s'." ), block ),
                                 RPT_SEVERITY_ACTION );
            }
            else
            {
                warnings++;
                reporter.Report( wxString::Format( _( "The layout of design block '%s' was not applied. %s" ), block,
                                                   wxString::FromUTF8( why ) ),
                                 RPT_SEVERITY_WARNING );
            }
        }
    };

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
                u->SetApplyDesignBlockLayouts( o.value( "applyBlockLayouts", false ) );
                u->SetOverrideLocks( o.value( "overrideLocks", false ) );
                u->SetUpdateFields( o.value( "updateFields", true ) );
                u->SetRemoveExtraFields( o.value( "removeExtraFields", false ) );
                u->SetFootprintLoader( [&]( const LIB_ID& aId ) { return source.Load( board, aId ); } );
                u->UpdateNetlist( netlist );

                errors = u->GetErrorCount();
                warnings = u->GetWarningCount();
                newFootprints = u->GetNewFootprintCount();

                if( o.value( "transferGroups", false ) && o.value( "applyBlockLayouts", false ) )
                    newGroups = u->GetAddedGroups();

                std::vector<FOOTPRINT*> fps = u->GetAddedFootprints();

                for( FOOTPRINT* fp : fps )
                    added.push_back( utf8( fp->m_Uuid.AsString() ) );

                return fps;
            },
            applyLayouts );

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


std::string SHAREDCOPPER::ProjectUpdateSchematicDefaults()
{
    return SchUpdateFromPcbDefaults();
}


std::string SHAREDCOPPER::ProjectUpdateSchematic( int aSch, int aBoard, const std::string& aOptsJson, bool aDryRun )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorReply( "bad board handle" ).dump();

    // BACK_ANNOTATE::FetchNetlistFromPCB(): the board editor's answer to MAIL_PCB_GET_NETLIST
    return SchUpdateFromPcb( aSch, FormatBoardNetlist( board ), aOptsJson, aDryRun );
}


std::string SHAREDCOPPER::ProjectFollowReferences( int aBoard, int aSch, const std::string& aOptsJson,
                                                   const std::string& aOpsJson )
{
    const json ops = json::parse( aOpsJson, nullptr, false );

    if( !GetBoard( aBoard ) || !GetToolManager( aBoard ) || !ops.is_array() )
        return errorReply( "bad board handle" ).dump();

    const wxString                notAnnotated = wxS( "The schematic is not fully annotated." );
    std::map<wxString, SCH_PART>  partsBefore, partsAfter;
    std::map<PAD_ID, wxString>    before;

    try
    {
        before = SchematicPadNets( aSch, notAnnotated, &partsBefore );
    }
    catch( const std::exception& e )
    {
        return errorReply( e.what() ).dump();
    }

    json sch = json::parse( ProjectUpdateSchematic( aSch, aBoard, aOptsJson, false ) );

    if( !sch.value( "ok", false ) )
        return errorReply( sch.value( "error", "refused" ) ).dump();

    json reply = { { "ok", true }, { "ops", ops }, { "schOps", sch["ops"] }, { "notes", json::array() } };

    if( sch["ops"].empty() )
        return reply.dump();

    try
    {
        const std::map<PAD_ID, wxString> after = SchematicPadNets( aSch, notAnnotated, &partsAfter );

        // A part is what its symbols are (any of its units): what it was called
        std::map<KIID_PATH, wxString>                was;
        std::map<wxString, wxString>                 oldRef;
        std::map<PAD_ID, PAD_ID>                     cameFrom;

        auto symbolsOf = []( const SCH_PART& aPart )
        {
            std::vector<KIID_PATH> paths;

            for( const KIID& symbol : aPart.symbols )
            {
                KIID_PATH path = aPart.sheet;
                path.push_back( symbol );
                paths.push_back( path );
            }

            return paths;
        };

        for( const auto& [ref, part] : partsBefore )
        {
            for( const KIID_PATH& path : symbolsOf( part ) )
                was[path] = ref;
        }

        for( const auto& [ref, part] : partsAfter )
        {
            for( const KIID_PATH& path : symbolsOf( part ) )
            {
                if( auto it = was.find( path ); it != was.end() )
                    oldRef[ref] = it->second;
            }
        }

        for( const auto& [pad, net] : after )
        {
            if( auto it = oldRef.find( pad.first ); it != oldRef.end() )
                cameFrom[pad] = { it->second, pad.second };
        }

        const json names = RenameBoardNets( aBoard, RenamedNets( before, after, cameFrom ), {}, {}, _( "Annotation" ),
                                            reply["notes"] );
        reply["ops"] = MergeOpGroups( aBoard, { ops, names } );
    }
    catch( const std::runtime_error& e )
    {
        // (the references stand on both; Update PCB from Schematic names the nets)
        reply["notes"].push_back( "The board's nets keep their names, as " + std::string( e.what() ) + "." );
    }

    return reply.dump();
}


std::string SHAREDCOPPER::ProjectRelinkFootprints( int aBoard, int aSch, const std::string& aLibRoot )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorReply( "bad board handle" ).dump();

    // MAIL_PCB_UPDATE_LINKS: the schematic's netlist (no annotation question), by reference,
    // nothing replaced or deleted, then OnNetlistChanged()
    NETLIST netlist;

    if( std::optional<json> err = SHAREDCOPPER::ReadSchematicNetlist( aSch, true, netlist ) )
        return err->dump();

    SHAREDCOPPER::LIBRARY_SOURCE   source( SchProject( aSch ), aLibRoot );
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


std::optional<json> SHAREDCOPPER::ReadSchematicNetlist( int aSch, bool aAllowDuplicateSheetNames, NETLIST& aNetlist,
                                                        const wxString& aNotAnnotatedMessage )
{
    json nl = json::parse( SHAREDCOPPER::SchNetlistForPcb( aSch, aAllowDuplicateSheetNames, aNotAnnotatedMessage ) );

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
