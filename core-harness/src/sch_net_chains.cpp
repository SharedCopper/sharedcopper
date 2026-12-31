/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a schematic's net chains (sch_net_chains.h).
 */

#include "sch_net_chains.h"
#include "sch_collab.h"
#include "sch_selection.h"
#include "sch_setup.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <connectivity/conn_netchain_manager.h>
#include <sch_commit.h>
#include <sch_line.h>
#include <sch_netchain.h>
#include <sch_pin.h>
#include <sch_reference_list.h>
#include <sch_screen.h>
#include <sch_sheet_path.h>
#include <sch_symbol.h>
#include <schematic.h>
#include <string_utils.h>
#include <tools/sch_selection.h>
#include <tools/sch_selection_tool.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <map>
#include <optional>
#include <set>
#include <tuple>
#include <vector>

using json = nlohmann::json;
using SCH_CONNECTIVITY::NETCHAIN_MANAGER;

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


json errorReply( const std::string& aWhy )
{
    return { { "ok", false }, { "error", aWhy }, { "ops", json::array() } };
}


struct PIN_AT
{
    SCH_PIN*       pin;
    SCH_SHEET_PATH sheet;
    wxString       ref;
};


/// The pins that "R1" or "R1.2" names, of every unit; empty: there are none.
std::vector<PIN_AT> pinsOf( const SCHEMATIC& aSch, const std::string& aWhat )
{
    const wxString      what = wx( aWhat ).Trim().Trim( false );
    std::vector<PIN_AT> all, one;
    SCH_REFERENCE_LIST  refs;
    aSch.Hierarchy().GetSymbols( refs, SYMBOL_FILTER_ALL );

    for( const SCH_REFERENCE& r : refs )
    {
        SCH_SYMBOL* symbol = r.GetSymbol();

        if( !symbol )
            continue;

        const wxString ref = symbol->GetRef( &r.GetSheetPath() );
        const bool     whole = ref.IsSameAs( what, false );
        wxString       number;

        if( !whole && !( what.Length() > ref.Length() + 1 && what.Left( ref.Length() ).IsSameAs( ref, false )
                         && what[ref.Length()] == '.' ) )
        {
            continue;
        }

        if( !whole )
            number = what.Mid( ref.Length() + 1 );

        for( SCH_PIN* pin : symbol->GetPins( &r.GetSheetPath() ) )
        {
            if( whole )
                all.push_back( { pin, r.GetSheetPath(), ref } );
            else if( pin->GetNumber().IsSameAs( number, false ) )
                one.push_back( { pin, r.GetSheetPath(), ref } );
        }
    }

    return all.empty() ? one : all;
}


/// The pins of these symbols, wherever they are on the sheets.
std::vector<PIN_AT> pinsOfSymbols( const SCHEMATIC& aSch, const std::map<SCH_SYMBOL*, SCH_SCREEN*>& aSymbols )
{
    std::vector<PIN_AT> pins;
    SCH_REFERENCE_LIST  refs;
    aSch.Hierarchy().GetSymbols( refs, SYMBOL_FILTER_ALL );

    for( const SCH_REFERENCE& r : refs )
    {
        if( !aSymbols.count( r.GetSymbol() ) )
            continue;

        for( SCH_PIN* pin : r.GetSymbol()->GetPins( &r.GetSheetPath() ) )
            pins.push_back( { pin, r.GetSheetPath(), r.GetSymbol()->GetRef( &r.GetSheetPath() ) } );
    }

    return pins;
}


/// What Schematic Setup has to change for @a aChain to lose @a aNet, whose bridging parts (@a aBridges) no longer join it:
/// the side with more nets stays, and ends at the part that joined the net. Fewer than two nets are no chain: it goes.
json withoutNet( const SCHEMATIC& aSch, const SCH_NETCHAIN& aChain, const wxString& aNet,
                 const std::map<SCH_SYMBOL*, SCH_SCREEN*>& aBridges )
{
    const NETCHAIN_MANAGER& manager = aSch.NetChains();
    const std::string       pointer = ( json::json_pointer( "/chains" ) / utf8( aChain.GetName() ) ).to_string();

    // The nets each part of the chain joins
    std::map<SCH_SYMBOL*, std::set<wxString>> joins;

    for( const wxString& n : aChain.GetNets() )
    {
        for( const auto& [symbol, screen] : manager.GetBridgeSymbols( aChain, n ) )
            joins[symbol].insert( n );
    }

    wxString ends[2];

    for( const auto& [i, uuid] : { std::pair( 0, aChain.GetTerminalPinA() ), std::pair( 1, aChain.GetTerminalPinB() ) } )
    {
        const std::optional<SCH_SHEET_PATH> path = aSch.Hierarchy().GetSheetPathByKIIDPath( aChain.GetTerminalPath( i ) );
        const SCH_ITEM* pin = path && path->LastScreen() ? path->LastScreen()->GetConnectivityItem( uuid ) : nullptr;

        if( pin )
            ends[i] = NETCHAIN_MANAGER::NetKeyForItem( *pin, *path );
    }

    // The sides of the chain without the net: the one with the most nets, the start's when they have as many
    std::set<wxString> rest = aChain.GetNets(), keep;
    rest.erase( aNet );

    while( !rest.empty() )
    {
        std::set<wxString>    side;
        std::vector<wxString> todo = { *rest.begin() };

        while( !todo.empty() )
        {
            const wxString n = todo.back();
            todo.pop_back();

            if( !rest.erase( n ) )
                continue;

            side.insert( n );

            for( const auto& [symbol, nets] : joins )
            {
                if( !aBridges.count( symbol ) && nets.count( n ) )
                    todo.insert( todo.end(), nets.begin(), nets.end() );
            }
        }

        if( side.size() > keep.size() || ( side.size() == keep.size() && side.count( ends[0] ) ) )
            keep = side;
    }

    if( keep.size() < 2 )
        return { { pointer, nullptr } };

    json changes = json::object();

    // An end that went with the net: the pin of the part that joined the net, on the side that stays
    std::vector<json> pins;

    for( const PIN_AT& p : pinsOfSymbols( aSch, aBridges ) )
    {
        if( keep.count( NETCHAIN_MANAGER::NetKeyForItem( *p.pin, p.sheet ) ) )
            pins.push_back( { utf8( p.ref ), utf8( p.pin->GetNumber() ) } );
    }

    for( int i = 0; i < 2; i++ )
    {
        if( keep.count( ends[i] ) )
            continue;

        if( pins.empty() )
            return { { pointer, nullptr } };

        changes[pointer + ( i ? "/to" : "/from" )] = pins.back();
        pins.pop_back();
    }

    json nets = json::array();

    for( const wxString& n : keep )
    {
        if( SCH_NETCHAIN::IsPersistableNet( n ) )
            nets.push_back( utf8( n ) );
    }

    changes[pointer + "/nets"] = nets;
    return changes;
}


json endOf( const SCH_NETCHAIN& aChain, int aEnd )
{
    return { utf8( aChain.GetTerminalRefDes( aEnd ) ), utf8( aChain.GetTerminalPinNum( aEnd ) ) };
}


bool hasEnds( const SCH_NETCHAIN& aChain )
{
    return !aChain.GetTerminalRefDes( 0 ).IsEmpty() && !aChain.GetTerminalRefDes( 1 ).IsEmpty();
}


/// A chain's ends in a stable order: which one an inferred chain starts from depends on the walk.
std::pair<json, json> endsOf( const SCH_NETCHAIN& aChain )
{
    json a = endOf( aChain, 0 ), b = endOf( aChain, 1 );
    return b < a ? std::make_pair( b, a ) : std::make_pair( a, b );
}


/// The nets that have a name of their own, which are the ones a file keeps.
json netNames( const std::set<wxString>& aNets )
{
    json names = json::array();

    for( const wxString& n : aNets )
    {
        if( SCH_NETCHAIN::IsPersistableNet( n ) )
            names.push_back( utf8( n ) );
    }

    return names;
}


/// The chain that has taken one of @a aNets already.
const SCH_NETCHAIN* ownerOf( NETCHAIN_MANAGER& aManager, const std::set<wxString>& aNets )
{
    for( const wxString& net : aNets )
    {
        if( const SCH_NETCHAIN* owner = aManager.GetNetChainForNet( net ) )
            return owner;
    }

    return nullptr;
}


/// A name for a new chain: its longest net's that was given by a person, without its sheets, or its ends'.
std::string suggestion( NETCHAIN_MANAGER& aManager, const std::set<wxString>& aNets, const json& aFrom, const json& aTo,
                        bool aFromEnds )
{
    wxString name;

    for( const wxString& net : aFromEnds ? std::set<wxString>() : aNets )
    {
        const wxString own = UnescapeString( net.AfterLast( '/' ) );

        if( SCH_NETCHAIN::IsPersistableNet( net ) && SCH_NETCHAIN::IsValidName( own ) && own.length() > name.length()
            && !own.StartsWith( wxS( "unconnected-" ) ) )
        {
            name = own;
        }
    }

    if( name.IsEmpty() )
        name = wx( aFrom[0].get<std::string>() + "_" + aTo[0].get<std::string>() );

    wxString unique = name;

    for( int i = 2; aManager.GetNetChainByName( unique ); ++i )
        unique = wxString::Format( wxS( "%s_%d" ), name, i );

    return utf8( unique );
}


json potentialJson( NETCHAIN_MANAGER& aManager, const SCH_NETCHAIN& aChain, bool aNameByEnds )
{
    const auto [from, to] = endsOf( aChain );
    return { { "name", suggestion( aManager, aChain.GetNets(), from, to, aNameByEnds ) },
             { "from", from },
             { "to", to },
             { "nets", netNames( aChain.GetNets() ) },
             { "count", aChain.GetNets().size() } };
}


/// OnFindPathClicked(): the chains between two parts, or the one that can be made by hand between two pins.
void between( SCHEMATIC& aSch, const std::string& aFrom, const std::string& aTo, json& aReply )
{
    NETCHAIN_MANAGER&         manager = aSch.NetChains();
    const std::vector<PIN_AT> from = pinsOf( aSch, aFrom ), to = pinsOf( aSch, aTo );
    json&                     list = aReply["potentials"];

    if( from.empty() || to.empty() )
    {
        aReply["problem"] = "The schematic has no " + ( from.empty() ? aFrom : aTo ) + ".";
        return;
    }

    std::set<const SCH_NETCHAIN*> found;
    const SCH_NETCHAIN*           owner = nullptr;

    for( const PIN_AT& a : from )
    {
        for( const PIN_AT& b : to )
        {
            const SCH_NETCHAIN* chain =
                    a.pin == b.pin ? nullptr : manager.FindPotentialNetChainBetweenPins( a.pin, a.sheet, b.pin, b.sheet );

            if( !chain || !hasEnds( *chain ) || !found.insert( chain ).second )
                continue;

            if( const SCH_NETCHAIN* has = ownerOf( manager, chain->GetNets() ) )
                owner = has;
            else
                list.push_back( potentialJson( manager, *chain, true ) );
        }
    }

    if( !list.empty() )
        return;

    if( owner )
    {
        aReply["problem"] = "These are in the net chain " + utf8( owner->GetName() ) + " already.";
        return;
    }

    if( from.size() != 1 || to.size() != 1 )
    {
        aReply["problem"] = "No parts join " + aFrom + " and " + aTo + ". Enter a pin of each, such as "
                            + utf8( from[0].ref + wxS( "." ) + from[0].pin->GetNumber() ) + ", to make the chain anyway.";
        return;
    }

    // By hand: the two pins' nets
    std::set<wxString> nets;

    for( const PIN_AT& end : { from[0], to[0] } )
    {
        const wxString net = NETCHAIN_MANAGER::NetKeyForItem( *end.pin, end.sheet );

        if( !SCH_NETCHAIN::IsPersistableNet( net ) )
        {
            aReply["problem"] = utf8( end.ref + wxS( "." ) + end.pin->GetNumber() ) + " isn't connected to anything.";
            return;
        }

        nets.insert( net );
    }

    if( nets.size() < 2 )
    {
        aReply["problem"] = "These two pins are on the same net.";
        return;
    }

    if( const SCH_NETCHAIN* has = ownerOf( manager, nets ) )
    {
        aReply["problem"] = "One of these pins is in the net chain " + utf8( has->GetName() ) + " already.";
        return;
    }

    const json a = { utf8( from[0].ref ), utf8( from[0].pin->GetNumber() ) }, b = { utf8( to[0].ref ), utf8( to[0].pin->GetNumber() ) };
    list.push_back( { { "name", suggestion( manager, nets, a, b, true ) },
                      { "from", a },
                      { "to", b },
                      { "nets", netNames( nets ) },
                      { "count", nets.size() },
                      { "manual", true } } );
}


/// The one connected item of a selection, a pin, wire, bus, label, or sheet pin (null: another one, or several).
const SCH_ITEM* connectedItem( const SCH_SELECTION& aSelection )
{
    if( aSelection.GetSize() != 1 )
        return nullptr;

    const SCH_ITEM* item = dynamic_cast<const SCH_ITEM*>( aSelection.Front() );
    return item && item->IsConnectable() && item->Type() != SCH_SYMBOL_T && item->Type() != SCH_SHEET_T ? item : nullptr;
}


std::string pinText( const SCH_PIN& aPin, const SCH_SHEET_PATH& aSheet )
{
    const SCH_SYMBOL* symbol = dynamic_cast<const SCH_SYMBOL*>( aPin.GetParentSymbol() );
    return symbol ? utf8( symbol->GetRef( &aSheet ) + wxS( "." ) + aPin.GetNumber() ) : std::string();
}

} // namespace


std::string SHAREDCOPPER::SchNetChains( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    const json in = json::parse( aJson, nullptr, false );

    if( !sch || !in.is_object() )
        return errorReply( "bad schematic handle or request" ).dump();

    NETCHAIN_MANAGER& manager = sch->NetChains();
    json              reply = { { "ok", true }, { "chains", json::array() }, { "potentials", json::array() } };

    for( const std::unique_ptr<SCH_NETCHAIN>& chain : manager.GetCommittedNetChains() )
    {
        if( !chain || !hasEnds( *chain ) )
            continue;

        json j = { { "name", utf8( chain->GetName() ) },
                   { "from", endOf( *chain, 0 ) },
                   { "to", endOf( *chain, 1 ) },
                   { "nets", chain->GetNets().size() } };

        if( chain->GetColor() != KIGFX::COLOR4D::UNSPECIFIED )
            j["color"] = utf8( chain->GetColor().ToCSSString() );

        reply["chains"].push_back( j );
    }

    const std::string from = in.value( "from", "" ), to = in.value( "to", "" );
    json&             list = reply["potentials"];

    if( !from.empty() && !to.empty() )
    {
        between( *sch, from, to, reply );
        return reply.dump();
    }

    // The nets that a listed chain must have one of
    std::optional<std::set<wxString>> with;

    if( const std::string net = in.value( "net", "" ); !net.empty() )
    {
        with.emplace( { wx( net ) } );
    }
    else if( const std::string part = from.empty() ? to : from; !part.empty() )
    {
        with.emplace();

        for( const PIN_AT& p : pinsOf( *sch, part ) )
            with->insert( NETCHAIN_MANAGER::NetKeyForItem( *p.pin, p.sheet ) );

        if( with->empty() )
            reply["problem"] = "The schematic has no " + part + ".";
    }

    for( const std::unique_ptr<SCH_NETCHAIN>& chain : manager.GetPotentialNetChains() )
    {
        if( !chain || !hasEnds( *chain ) || ( !in.value( "all", false ) && ownerOf( manager, chain->GetNets() ) ) )
            continue;

        if( with && std::ranges::none_of( chain->GetNets(), [&]( const wxString& n ) { return with->contains( n ); } ) )
            continue;

        list.push_back( potentialJson( manager, *chain, false ) );
    }

    std::sort( list.begin(), list.end(),
               []( const json& a, const json& b )
               {
                   return std::tie( a["from"], a["to"] ) < std::tie( b["from"], b["to"] );
               } );
    return reply.dump();
}


std::string SHAREDCOPPER::SchNetChainCreate( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );
    const json in = json::parse( aJson, nullptr, false );

    if( !sch || !in.is_object() )
        return errorReply( "bad schematic handle or request" ).dump();

    const json        from = in.value( "from", json() ), to = in.value( "to", json() );
    const std::string name = in.value( "name", "" );
    json              request = json::object();

    if( in.value( "manual", false ) && from.is_array() && from.size() == 2 && to.is_array() && to.size() == 2 )
    {
        request = { { "from", from[0].get<std::string>() + "." + from[1].get<std::string>() },
                    { "to", to[0].get<std::string>() + "." + to[1].get<std::string>() } };
    }

    const json offered = json::parse( SchNetChains( aSch, request.dump() ) );
    json       chosen;

    for( const json& p : offered["potentials"] )
    {
        if( ( p["from"] == from && p["to"] == to ) || ( p["from"] == to && p["to"] == from ) )
            chosen = p;
    }

    if( chosen.is_null() )
        return errorReply( "The schematic changed, and this net chain can't be made anymore." ).dump();

    if( sch->NetChains().GetNetChainByName( wx( name ) ) )
        return errorReply( "There is already a net chain named " + name + "." ).dump();

    json chain = { { "from", chosen["from"] }, { "to", chosen["to"] } };

    if( !chosen["nets"].empty() )
        chain["nets"] = chosen["nets"];

    const std::string pointer = ( json::json_pointer( "/chains" ) / name ).to_string();
    return SchSetupSet( aSch, json{ { "kiid", NET_CHAINS_KIID }, { "changes", { { pointer, chain } } } }.dump() );
}


std::string SHAREDCOPPER::SchNetChainTake( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch || !SchTools( aSch ).sel )
        return errorReply( "The schematic isn't open." ).dump();

    NETCHAIN_MANAGER&   manager = sch->NetChains();
    const SCH_ITEM*     item = connectedItem( SchTools( aSch ).sel->GetSelection() );
    const wxString      net = item ? NETCHAIN_MANAGER::NetKeyForItem( *item, sch->CurrentSheet() ) : wxString();
    const SCH_NETCHAIN* chain = net.IsEmpty() ? nullptr : manager.GetNetChainForNet( net );

    if( !chain )
        return errorReply( "Select an item whose net is in a net chain." ).dump();

    const std::string name = utf8( chain->GetName() );
    const auto        blocked = manager.GetBridgeSymbols( *chain, net );
    const json        changes = withoutNet( *sch, *chain, net, blocked );

    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    int                         count = 0;

    for( const auto& [symbol, screen] : blocked )
    {
        commit->Modify( symbol, screen );
        symbol->SetPassthroughMode( SCH_SYMBOL::PASSTHROUGH_MODE::BLOCK );
        count++;
    }

    if( !count )
        return errorReply( "No part joins this net to the rest of its net chain." ).dump();

    json ops = SchPushCaptured( aSch, *commit, wxS( "Remove from Net Chain" ) );

    // KiCad leaves the chain as it was, with the net that no part joins to it any more
    if( !changes.empty() )
    {
        const json set = json::parse( SchSetupSet( aSch, json{ { "kiid", NET_CHAINS_KIID }, { "changes", changes } }.dump() ) );

        for( const json& op : set.value( "ops", json::array() ) )
            ops.push_back( op );
    }

    return json{ { "ok", true }, { "ops", ops }, { "count", count }, { "left", manager.GetNetChainByName( wx( name ) ) != nullptr } }
            .dump();

}


std::string SHAREDCOPPER::SchNetChainEnd( int aSch, int aEnd )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch || !SchTools( aSch ).sel )
        return errorReply( "The schematic isn't open." ).dump();

    const SCH_SHEET_PATH& sheet = sch->CurrentSheet();
    const SCH_PIN*        pin = dynamic_cast<const SCH_PIN*>( connectedItem( SchTools( aSch ).sel->GetSelection() ) );
    const SCH_SYMBOL*     symbol = pin ? dynamic_cast<const SCH_SYMBOL*>( pin->GetParentSymbol() ) : nullptr;
    const SCH_NETCHAIN*   chain =
            symbol ? sch->NetChains().GetNetChainForNet( NETCHAIN_MANAGER::NetKeyForItem( *pin, sheet ) ) : nullptr;

    if( !chain || chain->IsTerminal( pin->m_Uuid, sheet.Path() ) )
        return errorReply( "Select a pin on a net chain that isn't one of its ends." ).dump();

    const std::string pointer =
            ( json::json_pointer( "/chains" ) / utf8( chain->GetName() ) / ( aEnd ? "to" : "from" ) ).to_string();
    const json end = { utf8( symbol->GetRef( &sheet ) ), utf8( pin->GetNumber() ) };
    return SchSetupSet( aSch, json{ { "kiid", NET_CHAINS_KIID }, { "changes", { { pointer, end } } } }.dump() );
}


json SHAREDCOPPER::SchNetChainOffer( SCHEMATIC& aSch, const SCH_SELECTION& aSelection )
{
    NETCHAIN_MANAGER&     manager = aSch.NetChains();
    const SCH_SHEET_PATH& sheet = aSch.CurrentSheet();
    json                  offer = { { "chain", "" }, { "take", false }, { "end", false } };

    // A net that could be in a chain, or is
    auto joins = [&]( const wxString& aNet )
    {
        return !aNet.IsEmpty()
               && ( manager.GetNetChainForNet( aNet )
                    || std::ranges::any_of( manager.GetPotentialNetChains(),
                                            [&]( const std::unique_ptr<SCH_NETCHAIN>& p )
                                            {
                                                return p && p->GetNets().contains( aNet );
                                            } ) );
    };

    if( const SCH_ITEM* item = connectedItem( aSelection ) )
    {
        const wxString net = NETCHAIN_MANAGER::NetKeyForItem( *item, sheet );

        if( !joins( net ) )
            return json();

        const SCH_PIN* pin = dynamic_cast<const SCH_PIN*>( item );
        offer["net"] = utf8( net );

        if( const SCH_NETCHAIN* chain = manager.GetNetChainForNet( net ) )
        {
            offer["chain"] = utf8( chain->GetName() );
            offer["take"] = !manager.GetBridgeSymbols( *chain, net ).empty();
            offer["end"] = pin && !chain->IsTerminal( pin->m_Uuid, sheet.Path() );
        }

        return offer;
    }

    const bool pins = aSelection.GetSize() == 2 && aSelection.OnlyContains( { SCH_PIN_T } );
    const bool symbols = aSelection.GetSize() <= 2 && aSelection.OnlyContains( { SCH_SYMBOL_T } );

    if( !pins && !symbols )
        return json();

    std::vector<std::string> ends;
    bool                     any = pins;

    for( const EDA_ITEM* item : aSelection )
    {
        if( const SCH_PIN* pin = dynamic_cast<const SCH_PIN*>( item ) )
        {
            ends.push_back( pinText( *pin, sheet ) );
            continue;
        }

        const SCH_SYMBOL* symbol = static_cast<const SCH_SYMBOL*>( item );
        ends.push_back( utf8( symbol->GetRef( &sheet ) ) );

        for( const SCH_PIN* pin : symbol->GetPins( &sheet ) )
            any |= joins( NETCHAIN_MANAGER::NetKeyForItem( *pin, sheet ) );
    }

    if( !any || ends.empty() )
        return json();

    // (The selection's own order isn't the same from run to run)
    std::ranges::sort( ends );

    offer["from"] = ends[0];

    if( ends.size() > 1 )
        offer["to"] = ends[1];

    return offer;
}


const SCH_NETCHAIN* SHAREDCOPPER::SchNetChainOf( SCHEMATIC& aSch, const json& aRequest )
{
    NETCHAIN_MANAGER& manager = aSch.NetChains();

    if( const std::string name = aRequest.value( "chain", "" ); !name.empty() )
        return manager.GetNetChainByName( wx( name ) );

    const json from = aRequest.value( "from", json() ), to = aRequest.value( "to", json() );

    for( const std::unique_ptr<SCH_NETCHAIN>& chain : manager.GetPotentialNetChains() )
    {
        if( chain && hasEnds( *chain ) && endsOf( *chain ) == std::make_pair( from, to ) )
            return chain.get();
    }

    return nullptr;
}
