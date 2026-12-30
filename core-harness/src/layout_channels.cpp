/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper Repeat Layout (see layout_channels.h). Derived from KiCad sources (pcbnew/tools/multichannel_tool.cpp,
 * pcbnew/dialogs/dialog_multichannel_repeat_layout.cpp; Copyright The KiCad Developers, GPL-3.0-or-later).
 */

#include "layout_channels.h"
#include "capture.h"
#include "harness.h"

#include <board.h>
#include <board_commit.h>
#include <footprint.h>
#include <pcb_group.h>
#include <string_utils.h>
#include <tools/repeat_channels.h>
#include <tools/repeat_layout.h>
#include <zone.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <deque>
#include <set>
#include <vector>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


std::string idOf( const EDA_ITEM& aItem )
{
    return aItem.m_Uuid.AsStdString();
}


std::string errorText( const std::string& aWhy )
{
    return json{ { "ok", false }, { "error", aWhy } }.dump();
}


std::vector<EDA_ITEM*> itemsOf( BOARD& aBoard, const json& aKiids )
{
    std::vector<EDA_ITEM*> items;

    if( !aKiids.is_array() )
        return items;

    for( const json& id : aKiids )
    {
        BOARD_ITEM* item = id.is_string()
                                   ? aBoard.ResolveItem( KIID( wxString::FromUTF8( id.get<std::string>() ) ), true )
                                   : nullptr;

        // (a pad or a text stands for its footprint)
        if( item && item->GetParentFootprint() )
            item = item->GetParentFootprint();

        if( item && std::ranges::find( items, item ) == items.end() )
            items.push_back( item );
    }

    return items;
}


std::set<ZONE*> linkedIn( BOARD& aBoard, const std::string& aKiidsJson )
{
    std::vector<EDA_ITEM*> items = itemsOf( aBoard, json::parse( aKiidsJson, nullptr, false ) );
    return REPEAT_CHANNELS::LinkedAreasIn( std::deque<EDA_ITEM*>( items.begin(), items.end() ) );
}


/// The placement rule areas among the items, and in groups among them (MULTICHANNEL_TOOL::repeatLayout())
std::set<ZONE*> areasIn( const std::vector<EDA_ITEM*>& aItems )
{
    std::set<ZONE*> areas;

    auto take =
            [&]( EDA_ITEM* aItem )
            {
                if( aItem->Type() != PCB_ZONE_T )
                    return;

                ZONE* zone = static_cast<ZONE*>( aItem );

                if( zone->GetIsRuleArea() && zone->GetPlacementAreaEnabled() )
                    areas.insert( zone );
            };

    for( EDA_ITEM* item : aItems )
    {
        take( item );

        if( item->Type() == PCB_GROUP_T )
        {
            for( EDA_ITEM* member : static_cast<PCB_GROUP*>( item )->GetItems() )
                take( member );
        }
    }

    return areas;
}


std::set<FOOTPRINT*> footprintsIn( const std::vector<EDA_ITEM*>& aItems )
{
    std::set<FOOTPRINT*> footprints;

    for( EDA_ITEM* item : aItems )
    {
        if( item->Type() == PCB_FOOTPRINT_T )
        {
            footprints.insert( static_cast<FOOTPRINT*>( item ) );
        }
        else if( item->Type() == PCB_GROUP_T )
        {
            static_cast<PCB_GROUP*>( item )->RunOnChildren(
                    [&]( BOARD_ITEM* aChild )
                    {
                        if( aChild->Type() == PCB_FOOTPRINT_T )
                            footprints.insert( static_cast<FOOTPRINT*>( aChild ) );
                    },
                    RECURSE_MODE::RECURSE );
        }
    }

    return footprints;
}


std::vector<FOOTPRINT*> byReference( const std::set<FOOTPRINT*>& aFootprints )
{
    std::vector<FOOTPRINT*> sorted( aFootprints.begin(), aFootprints.end() );

    std::ranges::sort( sorted,
                       []( const FOOTPRINT* aA, const FOOTPRINT* aB )
                       {
                           int order = StrNumCmp( aA->GetReference(), aB->GetReference() );
                           return order ? order < 0 : aA->m_Uuid < aB->m_Uuid;
                       } );
    return sorted;
}


json referencesOf( const std::set<FOOTPRINT*>& aFootprints )
{
    json refs = json::array();

    for( const FOOTPRINT* fp : byReference( aFootprints ) )
        refs.push_back( utf8( fp->GetReference() ) );

    return refs;
}


/// What to call a circuit: the sheet that all its parts are on, else its area's name
std::string nameOf( const std::set<FOOTPRINT*>& aFootprints, const ZONE& aZone )
{
    wxString sheet;

    for( const FOOTPRINT* fp : aFootprints )
    {
        if( fp->GetSheetname().IsEmpty() || ( !sheet.IsEmpty() && fp->GetSheetname() != sheet ) )
            return utf8( aZone.GetZoneName() );

        sheet = fp->GetSheetname();
    }

    return utf8( sheet.IsEmpty() ? aZone.GetZoneName() : sheet );
}


/// A channel's id for the page, which stays while the choices change: its area's id. One that was only discovered has
/// none yet, and goes by the first of all the parts that were found for it.
std::string channelId( const RULE_AREA& aArea, const RULE_AREA_COMPAT_DATA& aCompat )
{
    if( aCompat.m_discovered.empty() )
        return idOf( *aArea.m_zone );

    std::string id;

    for( const auto& [ref, target] : aCompat.m_discovered )
    {
        if( id.empty() || idOf( *target ) < id )
            id = idOf( *target );
    }

    return id;
}


json optionsJson( const REPEAT_LAYOUT_OPTIONS& aOptions )
{
    return { { "placement", aOptions.m_copyPlacement },
             { "routing", aOptions.m_copyRouting },
             { "connectedOnly", aOptions.m_connectedRoutingOnly },
             { "other", aOptions.m_copyOtherItems },
             { "group", aOptions.m_groupItems },
             { "locked", aOptions.m_includeLockedItems },
             { "anchor", aOptions.m_anchor == niluuid ? json() : json( aOptions.m_anchor.AsStdString() ) } };
}


void readOptions( const json& aJson, REPEAT_LAYOUT_OPTIONS& aOptions )
{
    aOptions.m_copyPlacement = aJson.value( "placement", aOptions.m_copyPlacement );
    aOptions.m_copyRouting = aJson.value( "routing", aOptions.m_copyRouting );
    aOptions.m_connectedRoutingOnly = aJson.value( "connectedOnly", aOptions.m_connectedRoutingOnly );
    aOptions.m_copyOtherItems = aJson.value( "other", aOptions.m_copyOtherItems );
    aOptions.m_groupItems = aJson.value( "group", aOptions.m_groupItems );
    aOptions.m_includeLockedItems = aJson.value( "locked", aOptions.m_includeLockedItems );

    if( auto anchor = aJson.find( "anchor" ); anchor != aJson.end() )
        aOptions.m_anchor = anchor->is_string() ? KIID( anchor->get<std::string>() ) : niluuid;
}

} // namespace


std::string SHAREDCOPPER::EditRepeatLayout( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   ask = json::parse( aJson, nullptr, false );

    if( !board || !GetToolManager( aBoard ) )
        return errorText( "bad board handle" );

    if( !ask.is_object() )
        return errorText( "bad request" );

    std::vector<EDA_ITEM*> items = itemsOf( *board, ask.value( "kiids", json::array() ) );
    std::set<ZONE*>        areas = areasIn( items );
    RULE_AREAS_DATA        data;
    REPEAT_CHANNELS        channels( board, data );
    const json             options = ask.value( "options", json() );
    std::set<std::string>  off;
    const bool             fromSelection = areas.empty();

    for( const json& id : ask.value( "off", json::array() ) )
    {
        if( id.is_string() )
            off.insert( id.get<std::string>() );
    }

    auto isOff =
            [&]( const RULE_AREA& aArea, const RULE_AREA_COMPAT_DATA& aCompat )
            {
                return off.contains( channelId( aArea, aCompat ) );
            };

    if( areas.size() > 1 )
        return errorText( "Select one placement rule area, the one to copy from." );

    if( fromSelection )
    {
        if( footprintsIn( items ).empty() )
            return errorText( "Select the footprints of the circuit to repeat." );

        channels.StartFromSelection( items );

        if( ask.value( "loose", false ) )
            channels.Discover( true );

        bool changed = options.is_object();

        if( changed )
            readOptions( options, data.m_options );

        for( auto& [area, compat] : data.m_compatMap )
        {
            if( compat.m_doCopy && isOff( *area, compat ) )
            {
                compat.m_doCopy = false;
                changed = true;
            }
        }

        if( changed )
            channels.UpdateChannels();
    }
    else
    {
        ZONE*      ref = *areas.begin();
        const KIID linkSet = ref->GetLinkSet();

        channels.FindExistingRuleAreas();

        if( data.m_areas.size() <= 1 )
            return errorText( "There is no other placement rule area to copy to." );

        channels.CheckCompatibility( ref );
        data.m_options = ref->GetRepeatOptions();
        data.m_linkAreas = linkSet != niluuid;

        if( options.is_object() )
            readOptions( options, data.m_options );

        // (a linked source's set is what was chosen before)
        for( auto& [area, compat] : data.m_compatMap )
        {
            compat.m_doCopy = compat.m_isOk && !isOff( *area, compat )
                              && ( options.is_object() || linkSet == niluuid || area->m_zone->GetLinkSet() == linkSet );
        }
    }

    if( ask.value( "link", json() ).is_boolean() )
        data.m_linkAreas = ask["link"].get<bool>();

    // (all that were chosen: while a channel that lacks one is on, the reference goes without it)
    const std::set<FOOTPRINT*>& parts = fromSelection ? data.m_selectedFootprints : data.m_refRA->m_components;
    const KIID                  linkSet = data.m_refRA->m_zone->GetLinkSet();
    bool                        any = false;
    json       reply = { { "ok", true },
                         { "from", fromSelection ? "selection" : "area" },
                         { "name", nameOf( parts, *data.m_refRA->m_zone ) },
                         { "options", optionsJson( data.m_options ) },
                         { "link", data.m_linkAreas },
                         { "parts", json::array() },
                         { "channels", json::array() },
                         { "ops", json::array() } };

    for( const FOOTPRINT* fp : byReference( parts ) )
        reply["parts"].push_back( { { "kiid", idOf( *fp ) }, { "ref", utf8( fp->GetReference() ) } } );

    for( RULE_AREA& area : data.m_areas )
    {
        auto it = data.m_compatMap.find( &area );

        if( it == data.m_compatMap.end() )
            continue;

        const RULE_AREA_COMPAT_DATA& compat = it->second;
        json                         parts = json::array();
        json                         reasons = json::array();

        for( const FOOTPRINT* fp : byReference( area.m_components ) )
            parts.push_back( idOf( *fp ) );

        for( const wxString& reason : compat.m_mismatchReasons )
            reasons.push_back( utf8( reason ) );

        any |= compat.m_doCopy && compat.m_isOk;

        reply["channels"].push_back(
                { { "id", channelId( area, compat ) },
                  { "name", nameOf( area.m_components, *area.m_zone ) },
                  { "parts", parts },
                  { "refs", referencesOf( area.m_components ) },
                  { "ok", compat.m_isOk },
                  { "on", compat.m_doCopy && compat.m_isOk },
                  { "linked", linkSet != niluuid && area.m_zone->GetLinkSet() == linkSet },
                  { "error", compat.m_isOk ? "" : utf8( compat.m_errorMsg ) },
                  { "reasons", reasons },
                  { "missing", referencesOf( compat.m_unmatched ) } } );
    }

    if( !any )
        return reply.dump();

    json r = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                if( !fromSelection )
                    channels.RepeatAreas( aCommit );
                else if( channels.CreateChannels( aCommit ) )
                    reply["created"] = idOf( *data.m_refRA->m_group );
            },
            wxS( "Repeat Layout" ) );

    if( !r.value( "ok", false ) )
        return r.dump();

    reply["ops"] = r["ops"];
    return reply.dump();
}


std::string SHAREDCOPPER::RepeatingParts( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   ask = json::parse( aJson, nullptr, false );

    if( !board )
        return errorText( "bad board handle" );

    if( !ask.is_object() )
        return errorText( "bad request" );

    std::set<FOOTPRINT*> seed = footprintsIn( itemsOf( *board, ask.value( "kiids", json::array() ) ) );

    if( seed.empty() )
        return errorText( "Select a footprint to start from." );

    RULE_AREAS_DATA      data;
    REPEAT_CHANNELS      channels( board, data );
    std::set<FOOTPRINT*> parts = channels.ExpandToMatchingTopology( seed, ask.value( "largest", false ) );

    if( parts.size() == seed.size() )
        return errorText( "Nothing larger repeats elsewhere on the board." );

    json kiids = json::array();

    for( const FOOTPRINT* fp : byReference( parts ) )
        kiids.push_back( idOf( *fp ) );

    return json{ { "ok", true }, { "kiids", kiids } }.dump();
}


std::string SHAREDCOPPER::LinkedLayouts( int aBoard, const std::string& aKiidsJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorText( "bad board handle" );

    const std::vector<EDA_ITEM*> items = itemsOf( *board, json::parse( aKiidsJson, nullptr, false ) );

    return json{ { "parts", footprintsIn( items ).size() },
                 { "areas", areasIn( items ).size() },
                 { "linked", linkedIn( *board, aKiidsJson ).size() } }.dump();
}


std::string SHAREDCOPPER::EditUpdateLinked( int aBoard, const std::string& aKiidsJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorText( "bad board handle" );

    std::set<ZONE*> sources = linkedIn( *board, aKiidsJson );

    if( sources.size() != 1 )
        return errorText( sources.empty() ? "Select a linked layout, or a part of one, to update the others from."
                                          : "Select items of only one linked layout." );

    RULE_AREAS_DATA       data;
    REPEAT_CHANNELS       channels( board, data );
    wxString              error;
    std::vector<wxString> skipped;
    int                   updated = 0;

    json r = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                updated = channels.UpdateLinked( aCommit, *sources.begin(), error, skipped );
            },
            wxS( "Update Linked Layouts" ) );

    if( !error.IsEmpty() )
        return errorText( utf8( error ) );

    r["updated"] = updated;
    r["skipped"] = json::array();

    for( const wxString& why : skipped )
        r["skipped"].push_back( utf8( why ) );

    return r.dump();
}


std::string SHAREDCOPPER::EditUnlinkLayouts( int aBoard, const std::string& aKiidsJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board || !GetToolManager( aBoard ) )
        return errorText( "bad board handle" );

    std::set<ZONE*> members = linkedIn( *board, aKiidsJson );

    if( members.empty() )
        return errorText( "Select a linked layout, or a part of one, to unlink." );

    RULE_AREAS_DATA data;
    REPEAT_CHANNELS channels( board, data );

    return PushEdit(
                   aBoard,
                   [&]( BOARD_COMMIT& aCommit )
                   {
                       channels.Unlink( aCommit, members );
                   },
                   wxS( "Unlink Layout" ) )
            .dump();
}
