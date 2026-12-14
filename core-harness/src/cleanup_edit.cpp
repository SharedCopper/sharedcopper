/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Cleanup Tracks & Vias and Edit Teardrops without a frame (cleanup_edit.h): the
 * dialogs' own logic with their controls as a request. Derived from KiCad sources
 * (dialogs/dialog_cleanup_tracks_and_vias.cpp, dialogs/dialog_global_edit_teardrops.cpp; Copyright The KiCad
 * Developers, GPL-3.0-or-later).
 */

#include "cleanup_edit.h"
#include "board_setup.h"
#include "capture.h"
#include "harness.h"
#include "viewer.h"

#include <board.h>
#include <board_commit.h>
#include <board_design_settings.h>
#include <cleanup_item.h>
#include <footprint.h>
#include <netclass.h>
#include <netinfo.h>
#include <pad.h>
#include <pcb_group.h>
#include <pcb_track.h>
#include <teardrop/teardrop.h>
#include <tracks_cleaner.h>

#include <nlohmann/json.hpp>

#include <cmath>
#include <optional>
#include <set>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


json errJson( const std::string& aMessage )
{
    return json{ { "ok", false }, { "error", aMessage }, { "ops", json::array() } };
}


bool flagOf( const json& aObject, const char* aKey )
{
    return aObject.contains( aKey ) && aObject[aKey].is_boolean() && aObject[aKey].get<bool>();
}


/// The dialogs' filters (left out: off)
struct FILTER
{
    std::optional<int>            net;      // a net code
    std::optional<wxString>       netclass;
    std::optional<int>            layer;
    std::optional<std::set<KIID>> selected;
    bool                          existing = false;

    /// "Selected items only": the item, or a group it is in, is selected
    bool Selected( const BOARD_ITEM* aItem ) const
    {
        if( !selected || selected->contains( aItem->m_Uuid ) )
            return true;

        EDA_GROUP* group = aItem->GetParentGroup();

        while( group && !selected->contains( group->AsEdaItem()->m_Uuid ) )
            group = group->AsEdaItem()->GetParentGroup();

        return group != nullptr;
    }

    bool NetAndLayer( const BOARD_CONNECTED_ITEM* aItem ) const
    {
        if( net && aItem->GetNetCode() != *net )
            return false;

        if( netclass && !netclass->IsEmpty() )
        {
            NETCLASS* nc = aItem->GetEffectiveNetClass();

            if( !nc->ContainsNetclassWithName( *netclass ) )
                return false;
        }

        if( layer && *layer != UNDEFINED_LAYER && aItem->GetLayer() != *layer )
            return false;

        return true;
    }
};


/// The filter of a request, or an error
std::string parseFilter( BOARD& aBoard, const json& aIn, FILTER& aFilter )
{
    const json filter = aIn.value( "filter", json::object() );

    if( !filter.is_object() )
        return "filter: an object";

    if( filter.contains( "net" ) && !filter["net"].is_null() )
    {
        if( !filter["net"].is_string() )
            return "filter.net: a net name";

        NETINFO_ITEM* net = aBoard.FindNet( wxString::FromUTF8( filter["net"].get<std::string>() ) );

        if( !net )
            return "Net '" + filter["net"].get<std::string>() + "' is not on this board.";

        aFilter.net = net->GetNetCode();
    }

    if( filter.contains( "netclass" ) && !filter["netclass"].is_null() )
    {
        if( !filter["netclass"].is_string() )
            return "filter.netclass: a net class name";

        aFilter.netclass = wxString::FromUTF8( filter["netclass"].get<std::string>() );
    }

    if( filter.contains( "layer" ) && !filter["layer"].is_null() )
    {
        if( !filter["layer"].is_number_integer() )
            return "filter.layer: a layer id";

        int layer = filter["layer"].get<int>();

        if( !( IsCopperLayer( layer ) && aBoard.IsLayerEnabled( ToLAYER_ID( layer ) ) ) )
            return "Layer is not a copper layer of this board.";

        aFilter.layer = layer;
    }

    if( filter.contains( "selected" ) && !filter["selected"].is_null() )
    {
        if( !filter["selected"].is_array() )
            return "filter.selected: item ids";

        aFilter.selected.emplace();

        for( const json& kiid : filter["selected"] )
        {
            if( kiid.is_string() )
                aFilter.selected->insert( KIID( wxString::FromUTF8( kiid.get<std::string>() ) ) );
        }
    }

    aFilter.existing = flagOf( filter, "existing" );
    return "";
}


/// Edit Teardrops' "specified values" (left out: the 3-state "unchanged")
struct TEARDROP_VALUES
{
    std::optional<bool>   preferZoneConnection, useNextTrack, curvedEdges;
    std::optional<double> widthLimit, lengthPercent, heightPercent;
    std::optional<int>    maxLength, maxHeight;
};


class EDIT_TEARDROPS
{
public:
    enum class ACTION
    {
        REMOVE,
        REMOVE_ALL,
        ADD,
        SPECIFIED
    };

    EDIT_TEARDROPS( BOARD& aBoard, const FILTER& aFilter, ACTION aAction, const TEARDROP_VALUES& aValues,
                    bool aRoundOnly ) :
            m_board( aBoard ),
            m_filter( aFilter ),
            m_action( aAction ),
            m_values( aValues ),
            m_roundOnly( aRoundOnly )
    {
    }

    int Count() const { return m_count; }

    /// TransferDataFromWindow()'s walk (the targets are the design settings' by now)
    void Run( BOARD_COMMIT& aCommit, TOOL_MANAGER* aToolManager )
    {
        const TEARDROP_PARAMETERS_LIST& targets = m_board.GetDesignSettings().m_TeardropParamsList;
        const bool                      removeAll = m_action == ACTION::REMOVE_ALL;

        if( targets.m_TargetVias || removeAll )
        {
            for( PCB_TRACK* track : m_board.Tracks() )
            {
                if( track->Type() == PCB_VIA_T )
                    visitItem( aCommit, track, removeAll );
            }
        }

        for( FOOTPRINT* footprint : m_board.Footprints() )
        {
            for( PAD* pad : footprint->Pads() )
            {
                if( removeAll )
                {
                    visitItem( aCommit, pad, true );
                    continue;
                }

                if( targets.m_TargetPTHPads && pad->GetAttribute() == PAD_ATTRIB::PTH )
                {
                    visitItem( aCommit, pad, false );
                }
                else if( targets.m_TargetSMDPads
                         && ( pad->GetAttribute() == PAD_ATTRIB::SMD || pad->GetAttribute() == PAD_ATTRIB::CONN
                              || pad->GetAttribute() == PAD_ATTRIB::NON_COMPONENT ) )
                {
                    visitItem( aCommit, pad, false );
                }
            }
        }

        // "Remove all" has to reach track-to-track too, or the update rebuilds them at once
        if( targets.m_TargetTrack2Track || removeAll )
        {
            TEARDROP_PARAMETERS_LIST* paramsList = m_board.GetDesignSettings().GetTeadropParamsList();
            TEARDROP_PARAMETERS*      trackParams = paramsList->GetParameters( TARGET_TRACK );
            TEARDROP_MANAGER          teardropManager( &m_board, aToolManager );

            teardropManager.DeleteTrackToTrackTeardrops( aCommit );

            if( m_action == ACTION::REMOVE || removeAll )
            {
                trackParams->m_Enabled = false;
            }
            else if( m_action == ACTION::ADD )
            {
                trackParams->m_Enabled = true;
                teardropManager.BuildTrackCaches();
                teardropManager.AddTeardropsOnTracks( aCommit, nullptr, true );
            }
        }
    }

private:
    void visitItem( BOARD_COMMIT& aCommit, BOARD_CONNECTED_ITEM* aItem, bool aSelectAlways )
    {
        if( !m_filter.Selected( aItem ) )
            return;

        if( aSelectAlways )
        {
            processItem( aCommit, aItem );
            return;
        }

        if( !m_filter.NetAndLayer( aItem ) )
            return;

        if( m_roundOnly && !TEARDROP_MANAGER::IsUniformlyRound( aItem ) )
            return;

        if( m_filter.existing && !aItem->GetTeardropParams().m_Enabled )
            return;

        processItem( aCommit, aItem );
    }

    void processItem( BOARD_COMMIT& aCommit, BOARD_CONNECTED_ITEM* aItem )
    {
        BOARD_DESIGN_SETTINGS& bds = m_board.GetDesignSettings();
        TEARDROP_PARAMETERS&   targetParams = aItem->GetTeardropParams();

        m_count++;
        aCommit.Stage( aItem, CHT_MODIFY );

        if( m_action == ACTION::REMOVE || m_action == ACTION::REMOVE_ALL )
        {
            targetParams.m_Enabled = false;
        }
        else if( m_action == ACTION::ADD )
        {
            if( TEARDROP_MANAGER::IsUniformlyRound( aItem ) )
                targetParams = *bds.GetTeadropParamsList()->GetParameters( TARGET_ROUND );
            else
                targetParams = *bds.GetTeadropParamsList()->GetParameters( TARGET_RECT );

            targetParams.m_Enabled = true;
        }
        else
        {
            setSpecifiedParams( targetParams );

            if( !m_filter.existing )
                targetParams.m_Enabled = true;
        }
    }

    void setSpecifiedParams( TEARDROP_PARAMETERS& aParams ) const
    {
        if( m_values.preferZoneConnection )
            aParams.m_TdOnPadsInZones = !*m_values.preferZoneConnection;

        if( m_values.useNextTrack )
            aParams.m_AllowUseTwoTracks = *m_values.useNextTrack;

        if( m_values.widthLimit )
            aParams.m_WidthtoSizeFilterRatio = *m_values.widthLimit / 100.0;

        if( m_values.lengthPercent )
            aParams.m_BestLengthRatio = *m_values.lengthPercent / 100.0;

        if( m_values.maxLength )
            aParams.m_TdMaxLen = *m_values.maxLength;

        if( m_values.heightPercent )
            aParams.m_BestWidthRatio = *m_values.heightPercent / 100.0;

        if( m_values.maxHeight )
            aParams.m_TdMaxWidth = *m_values.maxHeight;

        if( m_values.curvedEdges )
            aParams.m_CurvedEdges = *m_values.curvedEdges;
    }

    BOARD&                 m_board;
    const FILTER&          m_filter;
    ACTION                 m_action;
    const TEARDROP_VALUES& m_values;
    bool                   m_roundOnly;
    int                    m_count = 0;
};

} // namespace


std::string SHAREDCOPPER::BoardCleanupTracksAndVias( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board )
        return errJson( "bad board handle" ).dump();

    if( !in.is_object() )
        return errJson( "{dryRun, options, filter}" ).dump();

    const json options = in.value( "options", json::object() );

    if( !options.is_object() )
        return errJson( "options: an object" ).dump();

    FILTER filter;

    if( std::string problem = parseFilter( *board, in, filter ); !problem.empty() )
        return errJson( problem ).dump();

    const bool dryRun = !in.contains( "dryRun" ) || !in["dryRun"].is_boolean() || in["dryRun"].get<bool>();

    std::vector<std::shared_ptr<CLEANUP_ITEM>> items;

    auto run = [&]( BOARD_COMMIT& aCommit )
    {
        TRACKS_CLEANER cleaner( board, aCommit );

        cleaner.SetFilter(
                [&]( BOARD_CONNECTED_ITEM* aItem ) -> bool
                {
                    // (true: leave the item alone)
                    return !filter.Selected( aItem ) || !filter.NetAndLayer( aItem );
                } );

        // Old model has to be refreshed, GAL normally does not keep updating it
        board->CompileRatsnest();

        cleaner.CleanupBoard( dryRun, &items, flagOf( options, "shortCircuits" ), flagOf( options, "redundantVias" ),
                              flagOf( options, "mergeSegments" ), flagOf( options, "unconnected" ),
                              flagOf( options, "tracksInPads" ), flagOf( options, "danglingVias" ) );
    };

    json result;

    if( dryRun )
    {
        BOARD_COMMIT commit( GetToolManager( aBoard ) );
        run( commit );
        result = { { "ok", true }, { "ops", json::array() } };
    }
    else
    {
        result = PushEdit( aBoard, run, wxS( "Board Cleanup" ) );
    }

    json list = json::array();

    for( const std::shared_ptr<CLEANUP_ITEM>& item : items )
    {
        json kiids = json::array();

        if( item->GetMainItemID() != niluuid )
            kiids.push_back( utf8( item->GetMainItemID().AsString() ) );

        if( item->GetAuxItemID() != niluuid )
            kiids.push_back( utf8( item->GetAuxItemID().AsString() ) );

        list.push_back( { { "code", item->GetErrorCode() },
                          { "text", utf8( item->GetErrorMessage( true ) ) },
                          { "kiids", kiids } } );
    }

    result["items"] = list;
    return result.dump();
}


std::string SHAREDCOPPER::BoardTeardropsInfo( int aBoard )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errJson( "bad board handle" ).dump();

    const TEARDROP_PARAMETERS_LIST& t = board->GetDesignSettings().m_TeardropParamsList;

    return json{ { "ok", true },
                 { "targets",
                   { { "vias", t.m_TargetVias },
                     { "pthPads", t.m_TargetPTHPads },
                     { "smdPads", t.m_TargetSMDPads },
                     { "trackToTrack", t.m_TargetTrack2Track },
                     { "roundShapesOnly", t.m_UseRoundShapesOnly } } },
                 { "legacy", board->LegacyTeardrops() } }
            .dump();
}


std::string SHAREDCOPPER::BoardEditTeardrops( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board )
        return errJson( "bad board handle" ).dump();

    if( !board->GetProject() )
        return errJson( "the board has no project" ).dump();

    if( !in.is_object() )
        return errJson( "{targets, filter, action, values}" ).dump();

    const json targets = in.value( "targets", json::object() );
    const json values = in.value( "values", json::object() );

    if( !targets.is_object() || !values.is_object() )
        return errJson( "{targets, filter, action, values}" ).dump();

    FILTER filter;

    if( std::string problem = parseFilter( *board, in, filter ); !problem.empty() )
        return errJson( problem ).dump();

    const std::string       action = in.value( "action", "" );
    EDIT_TEARDROPS::ACTION  act;

    if( action == "add" )
        act = EDIT_TEARDROPS::ACTION::ADD;
    else if( action == "specified" )
        act = EDIT_TEARDROPS::ACTION::SPECIFIED;
    else if( action == "remove" )
        act = EDIT_TEARDROPS::ACTION::REMOVE;
    else if( action == "removeAll" )
        act = EDIT_TEARDROPS::ACTION::REMOVE_ALL;
    else
        return errJson( "action: \"add\", \"specified\", \"remove\" or \"removeAll\"" ).dump();

    // Track-to-track teardrops follow the board's settings alone: the dialog turns "specified" into "add"
    if( act == EDIT_TEARDROPS::ACTION::SPECIFIED && flagOf( targets, "trackToTrack" ) )
        return errJson( "Track-to-track teardrops take the board's default values: add them instead." ).dump();

    TEARDROP_VALUES v;

    for( auto [key, out] : { std::pair{ "preferZoneConnection", &v.preferZoneConnection },
                             std::pair{ "useNextTrack", &v.useNextTrack },
                             std::pair{ "curvedEdges", &v.curvedEdges } } )
    {
        if( values.contains( key ) && !values[key].is_null() )
        {
            if( !values[key].is_boolean() )
                return errJson( std::string( "values." ) + key + ": true or false" ).dump();

            *out = values[key].get<bool>();
        }
    }

    // UNIT_BINDER's percentages and lengths, as the dialog's (KiCad's own ranges for the parameters: a
    // percentage from 0, a length from 0)
    for( auto [key, label, out] : { std::tuple{ "widthLimit", "Best width limit", &v.widthLimit },
                                    std::tuple{ "lengthPercent", "Best length", &v.lengthPercent },
                                    std::tuple{ "heightPercent", "Best width", &v.heightPercent } } )
    {
        if( values.contains( key ) && !values[key].is_null() )
        {
            if( !values[key].is_number() || values[key].get<double>() < 0 )
                return errJson( std::string( label ) + " must be a percentage of 0 or more." ).dump();

            *out = values[key].get<double>();
        }
    }

    for( auto [key, label, out] : { std::tuple{ "maxLength", "Maximum length", &v.maxLength },
                                    std::tuple{ "maxHeight", "Maximum width", &v.maxHeight } } )
    {
        if( values.contains( key ) && !values[key].is_null() )
        {
            if( !values[key].is_number() || values[key].get<double>() < 0 )
                return errJson( std::string( label ) + " must be 0 or more." ).dump();

            *out = (int) std::llround( values[key].get<double>() );
        }
    }

    // TransferDataFromWindow(): the board's teardrops are KiCad's own from now on, and the dialog's
    // targets are saved as design settings: the "board-teardrops" piece's op, in the same group
    const json piece = BoardPieceJson( *board, "board-teardrops" );

    board->SetLegacyTeardrops( false );

    TEARDROP_PARAMETERS_LIST& list = board->GetDesignSettings().m_TeardropParamsList;
    list.m_TargetVias = flagOf( targets, "vias" );
    list.m_TargetPTHPads = flagOf( targets, "pthPads" );
    list.m_TargetSMDPads = flagOf( targets, "smdPads" );
    list.m_TargetTrack2Track = flagOf( targets, "trackToTrack" );
    list.m_UseRoundShapesOnly = flagOf( targets, "roundShapesOnly" );

    // If there are no filters then a force-full-update is equivalent, and will be faster
    const bool forceFull = !filter.net && !filter.netclass && !filter.layer && !list.m_UseRoundShapesOnly
                           && !filter.existing && !filter.selected;

    TOOL_MANAGER*            toolManager = GetToolManager( aBoard );
    EDIT_TEARDROPS           edit( *board, filter, act, v, list.m_UseRoundShapesOnly );
    std::vector<json>        groups;
    std::vector<BOARD_ITEM*> orphans;
    const wxString           message = wxS( "Edit Teardrops" );

    {
        std::unique_ptr<BOARD_COMMIT> commit = MakeCaptureCommit( toolManager, &groups, &orphans );
        edit.Run( *commit, toolManager );

        if( forceFull )
        {
            if( !commit->Empty() )
                commit->Push( message, SKIP_TEARDROPS );

            TEARDROP_MANAGER teardropMgr( board, toolManager );
            teardropMgr.UpdateTeardrops( *commit, nullptr, nullptr, true /* forceFullUpdate */ );

            if( !commit->Empty() )
                commit->Push( message, SKIP_TEARDROPS | APPEND_UNDO );
        }
        else if( !commit->Empty() )
        {
            commit->Push( message );
        }
    }

    json ops = MergeOpGroups( aBoard, groups );

    for( BOARD_ITEM* item : orphans )
        delete item;

    ViewerAfterCommit( aBoard );

    if( BoardPieceJson( *board, "board-teardrops" ) != piece )
        ops.push_back( BoardPieceOp( *board, "board-teardrops", piece ) );

    return json{ { "ok", true }, { "ops", ops }, { "count", edit.Count() } }.dump();
}
