/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's net inspector without a frame (pcb_net_inspector.h).
 */

#include "pcb_net_inspector.h"
#include "capture.h"
#include "harness.h"

#include <board.h>
#include <board_commit.h>
#include <connectivity/connectivity_algo.h>
#include <connectivity/connectivity_data.h>
#include <length_delay_calculation/length_delay_calculation.h>
#include <length_delay_calculation/length_delay_calculation_item.h>
#include <netclass.h>
#include <netinfo.h>
#include <ratsnest/ratsnest_data.h>
#include <string_utils.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <bitset>
#include <map>
#include <memory>
#include <vector>

using json = nlohmann::json;

namespace
{
std::string utf8( const wxString& aStr )
{
    return std::string( aStr.ToUTF8() );
}


json err( const std::string& aMessage )
{
    return json{ { "ok", false }, { "error", aMessage }, { "ops", json::array() } };
}


/// A net removed by Delete Net: the board no longer owns it, and items may still point at it until the
/// connectivity is rebuilt, so it is kept for the board's life.
std::map<int, std::vector<std::unique_ptr<NETINFO_ITEM>>> g_removedNets;


/// The net named, if a board item uses it
NETINFO_ITEM* usedNet( BOARD* aBoard, const std::string& aName, std::vector<BOARD_CONNECTED_ITEM*>* aItems )
{
    NETINFO_ITEM* net = aBoard->FindNet( wxString::FromUTF8( aName ) );

    if( !net || net->GetNetCode() <= 0 )
        return nullptr;

    bool used = false;

    for( BOARD_CONNECTED_ITEM* item : aBoard->AllConnectedItems() )
    {
        if( item->GetNet() == net )
        {
            used = true;

            if( aItems )
                aItems->push_back( item );
        }
    }

    return used ? net : nullptr;
}
} // namespace


std::string SHAREDCOPPER::PcbNetInspector( int aBoard )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "No board is open." ).dump();

    // relevantConnectivityItems(): tracks, arcs, vias and pads, by net
    const auto types = std::bitset<MAX_STRUCT_TYPE_ID>().set( PCB_TRACE_T ).set( PCB_ARC_T ).set( PCB_VIA_T ).set( PCB_PAD_T );
    std::shared_ptr<CONNECTIVITY_DATA>                                  conn = board->GetConnectivity();
    LENGTH_DELAY_CALCULATION*                                           calc = board->GetLengthCalculation();
    std::map<int, std::vector<LENGTH_DELAY_CALCULATION_ITEM>>          byNet;

    for( CN_ITEM* cn : conn->GetConnectivityAlgo()->ItemList() )
    {
        if( cn->Valid() && types[cn->Parent()->Type()] && cn->Net() > 0 )
            byNet[cn->Net()].emplace_back( calc->GetLengthCalculationItem( cn->Parent() ) );
    }

    // The nets other board items use (zones, shapes) are listed too, with no length
    for( BOARD_CONNECTED_ITEM* item : board->AllConnectedItems() )
    {
        if( item->GetNetCode() > 0 )
            byNet[item->GetNetCode()];
    }

    json nets = json::array();

    for( auto& [code, items] : byNet )
    {
        NETINFO_ITEM* net = board->FindNet( code );

        if( !net )
            continue;

        // calculateNets()'s options
        constexpr PATH_OPTIMISATIONS opts = { .OptimiseVias = true,
                                              .MergeTracks = true,
                                              .OptimiseTracesInPads = true,
                                              .InferViaInPad = false };
        LENGTH_DELAY_STATS stats = calc->CalculateLengthDetails( items, opts, nullptr, nullptr,
                                                                 LENGTH_DELAY_LAYER_OPT::WITH_LAYER_DETAIL );
        int64_t routed = 0;
        json    layers = json::object();

        if( stats.LayerLengths )
        {
            for( const auto& [layer, length] : *stats.LayerLengths )
            {
                routed += length;
                layers[utf8( board->GetLayerName( layer ) )] = length;
            }
        }

        int64_t unrouted = 0;

        if( RN_NET* rn = conn->GetRatsnestForNet( code ) )
            unrouted = rn->GetTotalAirlineLength();

        nets.push_back( json{ { "name", utf8( net->GetNetname() ) },
                              { "code", code },
                              { "netclass", utf8( net->GetNetClass()->GetHumanReadableName() ) },
                              { "pads", stats.NumPads },
                              { "vias", stats.NumVias },
                              { "viaLength", stats.ViaLength },
                              { "trackLength", routed },
                              { "dieLength", stats.PadToDieLength },
                              { "totalLength", routed + stats.ViaLength + stats.PadToDieLength },
                              { "unrouted", unrouted },
                              { "layers", layers } } );
    }

    std::sort( nets.begin(), nets.end(),
               []( const json& a, const json& b )
               {
                   return a["name"].get<std::string>() < b["name"].get<std::string>();
               } );

    return json{ { "ok", true }, { "copperLayers", board->GetCopperLayerCount() }, { "nets", nets } }.dump();
}


std::string SHAREDCOPPER::PcbNetRename( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board || !in.is_object() )
        return err( "No board is open." ).dump();

    std::vector<BOARD_CONNECTED_ITEM*> items;
    NETINFO_ITEM*                      net = usedNet( board, in.value( "net", "" ), &items );

    if( !net )
        return err( "This net is no longer on the board." ).dump();

    // onRenameSelectedNet(): the hierarchical path is kept, the short name escaped
    wxString fullNetName = net->GetNetname();
    wxString netPath;

    if( fullNetName.Contains( wxT( "/" ) ) )
        netPath = fullNetName.BeforeLast( '/' ) + '/';

    wxString unescapedShortName = wxString::FromUTF8( in.value( "name", "" ) );

    if( unescapedShortName.IsEmpty() )
        return err( "Net name cannot be empty." ).dump();

    // NETNAME_VALIDATOR
    if( unescapedShortName.Contains( '\r' ) || unescapedShortName.Contains( '\n' ) )
        return err( "Signal names cannot contain CR or LF characters" ).dump();

    wxString shortNetName = EscapeString( unescapedShortName, CTX_NETNAME );
    wxString newName = netPath + shortNetName;

    if( newName == fullNetName )
        return json{ { "ok", true }, { "ops", json::array() }, { "name", utf8( newName ) } }.dump();

    if( board->FindNet( shortNetName ) || board->FindNet( newName ) )
    {
        return err( utf8( wxString::Format( wxS( "Net name '%s' is already in use." ), unescapedShortName ) ) )
                .dump();
    }

    // KiCad renames the NETINFO_ITEM in place; the commit's copies of the items point at that same net, so
    // their before-states would read the new name and the rename would capture nothing. The items go to a new
    // net of the new name, made as every other copy makes it from the ops (BOARD_CONNECTED_ITEM::UnpackNet()),
    // and the old one leaves the board.
    json result = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                for( BOARD_CONNECTED_ITEM* item : items )
                    aCommit.Modify( item );

                NETINFO_ITEM* renamed = new NETINFO_ITEM( board, newName, 0 );
                board->Add( renamed );

                for( BOARD_CONNECTED_ITEM* item : items )
                    item->SetNet( renamed );

                board->Remove( net );
                g_removedNets[aBoard].emplace_back( net );
            },
            wxS( "Rename Net" ) );

    // (the new net's class from the project's patterns, as every copy resolves it: collab.cpp)
    board->SynchronizeNetsAndNetClasses( false );
    result["name"] = utf8( newName );
    return result.dump();
}


std::string SHAREDCOPPER::PcbNetDelete( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board || !in.is_object() )
        return err( "No board is open." ).dump();

    std::vector<BOARD_CONNECTED_ITEM*> items;
    NETINFO_ITEM*                      net = usedNet( board, in.value( "net", "" ), &items );

    if( !net )
        return err( "This net is no longer on the board." ).dump();

    json result = PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                for( BOARD_CONNECTED_ITEM* item : items )
                    aCommit.Modify( item );

                // BOARD::Remove() sets the net's items to no net
                board->Remove( net );
                g_removedNets[aBoard].emplace_back( net );
            },
            wxS( "Delete Net" ) );

    result["items"] = items.size();
    return result.dump();
}
