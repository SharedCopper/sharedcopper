/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a board's net chains (board_net_chains.h).
 */

#include "board_net_chains.h"
#include "board_setup.h"
#include "collab.h"
#include "harness.h"

#include <board.h>
#include <board_design_settings.h>
#include <footprint.h>
#include <netinfo.h>
#include <pad.h>
#include <pcb_track.h>
#include <project/net_settings.h>
#include <zone.h>

#include <nlohmann/json.hpp>

#include <map>
#include <set>

using json = nlohmann::json;

namespace
{

std::string utf8( const wxString& aStr )
{
    return aStr.utf8_string();
}


wxString wx( const std::string& aStr )
{
    return wxString::FromUTF8( aStr );
}


/// The nets that something is on: the board file has no others, so a copy that loads it doesn't either.
std::set<int> netsInUse( const BOARD& aBoard )
{
    std::set<int> codes;

    for( const FOOTPRINT* footprint : aBoard.Footprints() )
    {
        for( const PAD* pad : footprint->Pads() )
            codes.insert( pad->GetNetCode() );
    }

    for( const PCB_TRACK* track : aBoard.Tracks() )
        codes.insert( track->GetNetCode() );

    for( const ZONE* zone : aBoard.Zones() )
        codes.insert( zone->GetNetCode() );

    return codes;
}


std::shared_ptr<NET_SETTINGS> netSettings( BOARD& aBoard )
{
    return aBoard.GetDesignSettings().m_NetSettings;
}

} // namespace


json SHAREDCOPPER::BoardNetChainsJson( BOARD& aBoard )
{
    struct CHAIN
    {
        std::set<std::string> nets;
        std::vector<KIID>     pads; ///< the ends that the board has
    };

    std::map<wxString, CHAIN> chains;

    for( const NETINFO_ITEM* net : aBoard.GetNetInfo() )
    {
        if( net && !net->GetNetChain().IsEmpty() )
            chains[net->GetNetChain()];
    }

    json out = { { "chains", json::object() } };

    if( chains.empty() )
        return out;

    const std::set<int> used = netsInUse( aBoard );

    for( const NETINFO_ITEM* net : aBoard.GetNetInfo() )
    {
        if( !net || net->GetNetChain().IsEmpty() || !used.contains( net->GetNetCode() ) )
            continue;

        CHAIN& chain = chains[net->GetNetChain()];
        chain.nets.insert( utf8( net->GetNetname() ) );

    }

    for( auto& [name, chain] : chains )
        chain.pads = NetChainEnds( aBoard, name );

    const std::shared_ptr<NET_SETTINGS> settings = netSettings( aBoard );

    for( const auto& [name, chain] : chains )
    {
        if( chain.nets.empty() )
            continue;

        json j = { { "nets", chain.nets } };

        for( const KIID& pad : chain.pads )
            j["pads"].push_back( utf8( pad.AsString() ) );

        if( settings )
        {
            const auto& classes = settings->GetNetChainNetClasses();

            if( auto it = classes.find( name ); it != classes.end() && !it->second.IsEmpty() )
                j["net_class"] = utf8( it->second );
        }

        out["chains"][utf8( name )] = j;
    }

    return out;
}


std::vector<KIID> SHAREDCOPPER::NetChainEnds( const BOARD& aBoard, const wxString& aChain )
{
    std::vector<KIID> ends;

    // (as the board file has them, PCB_IO_KICAD_SEXPR::Format(): one that is missing isn't told apart from the other)
    for( int i = 0; i < 2 && !aChain.IsEmpty(); ++i )
    {
        for( const NETINFO_ITEM* net : aBoard.GetNetInfo() )
        {
            const PAD* pad = net && net->GetNetChain() == aChain ? net->GetTerminalPad( i ) : nullptr;

            if( pad )
            {
                ends.push_back( pad->m_Uuid );
                break;
            }
        }
    }

    return ends;
}


std::string SHAREDCOPPER::BoardNetChainEnd( int aBoard, const std::string& aKiid, int aEnd )
{
    BOARD*            board = GetBoard( aBoard );
    const PAD*        pad = board ? board->FindPadByUuid( KIID( aKiid ) ) : nullptr;
    const std::string name = pad && pad->GetNet() ? utf8( pad->GetNet()->GetNetChain() ) : std::string();

    if( name.empty() || aEnd < 0 || aEnd > 1 )
        return json{ { "ok", false }, { "error", "Select a pad on a net chain." }, { "ops", json::array() } }.dump();

    const json before = BoardNetChainsJson( *board );
    json       state = before;
    json&      chain = state["chains"][name];
    json       ends = chain.value( "pads", json::array() );

    if( (int) ends.size() > aEnd )
        ends[aEnd] = aKiid;
    else
        ends.push_back( aKiid );

    chain["pads"] = ends;
    json ops = json::array();

    if( BoardNetChainsSet( *board, state ) )
        ops.push_back( BoardPieceOp( *board, BOARD_NET_CHAINS_KIID, before ) );

    return json{ { "ok", true }, { "ops", ops } }.dump();
}


bool SHAREDCOPPER::BoardNetChainsSet( BOARD& aBoard, const json& aState )
{
    const json before = BoardNetChainsJson( aBoard );

    if( !aState.contains( "chains" ) || !aState["chains"].is_object() || before == aState )
        return false;

    std::map<wxString, wxString> chainOf;

    for( const auto& [name, chain] : aState["chains"].items() )
    {
        for( const json& net : chain.value( "nets", json::array() ) )
            chainOf[wx( net.get<std::string>() )] = wx( name );
    }

    for( NETINFO_ITEM* net : aBoard.GetNetInfo() )
    {
        auto it = chainOf.find( net->GetNetname() );
        net->SetNetChain( it == chainOf.end() ? wxString() : it->second );

        for( int i = 0; i < 2; ++i )
            net->ClearTerminalPad( i );
    }

    const std::shared_ptr<NET_SETTINGS> settings = netSettings( aBoard );

    if( settings )
        settings->ClearNetChainNetClasses();

    for( const auto& [name, chain] : aState["chains"].items() )
    {
        const json pads = chain.value( "pads", json::array() );

        for( size_t i = 0; i < 2 && i < pads.size(); ++i )
        {
            PAD* pad = pads[i].is_string() ? aBoard.FindPadByUuid( KIID( wx( pads[i].get<std::string>() ) ) ) : nullptr;

            // BOARD_NETLIST_UPDATER: an end is a pad on one of the chain's nets
            if( pad && pad->GetNet() && pad->GetNet()->GetNetChain() == wx( name ) )
                pad->GetNet()->SetTerminalPad( (int) i, pad );
        }

        if( settings && chain.contains( "net_class" ) )
            settings->SetNetChainNetClass( wx( name ), wx( chain["net_class"].get<std::string>() ) );
    }

    // What the update does after it (BOARD_NETLIST_UPDATER::ApplyChainNetclasses())
    if( settings )
        settings->ClearChainPatternAssignments( NET_CHAIN_SOURCE::BOARD );

    aBoard.SynchronizeNetsAndNetClasses( false );
    return before != BoardNetChainsJson( aBoard );
}


std::string SHAREDCOPPER::BoardNetChainsCheck( const json& aState, std::string* aInvalid )
{
    auto wrong = [&]( const std::string& aWhere )
    {
        *aInvalid = aWhere;
        return std::string( "A net chain has a list of nets, up to two pads, and a net class." );
    };

    if( !aState.contains( "chains" ) || !aState["chains"].is_object() )
        return wrong( "/chains" );

    for( const auto& [name, chain] : aState["chains"].items() )
    {
        const std::string where = ( json::json_pointer( "/chains" ) / name ).to_string();

        if( name.empty() || !chain.is_object() || !chain.contains( "nets" ) || !chain["nets"].is_array() )
            return wrong( where );

        for( const json& net : chain["nets"] )
        {
            if( !net.is_string() )
                return wrong( where );
        }

        const json pads = chain.value( "pads", json::array() );

        if( !pads.is_array() || pads.size() > 2 || ( chain.contains( "net_class" ) && !chain["net_class"].is_string() ) )
            return wrong( where );
    }

    return "";
}
