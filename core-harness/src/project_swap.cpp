/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper pin swaps on a project's board and schematic together: see project_swap.h.
 */

#include "project_swap.h"
#include "autoroute_swap.h"
#include "capture.h"
#include "harness.h"
#include "project_libs.h"
#include "sch_collab.h"
#include "sch_swap.h"

#include <board.h>
#include <board_commit.h>
#include <board_connected_item.h>
#include <board_design_settings.h>
#include <footprint.h>
#include <netclass.h>
#include <netinfo.h>
#include <netlist_reader/pcb_netlist.h>
#include <pad.h>
#include <project/net_settings.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <map>
#include <optional>
#include <set>
#include <stdexcept>
#include <vector>

using json = nlohmann::json;

namespace
{

/// A pad: its part's reference and its number.
using PAD_ID = std::pair<wxString, wxString>;


std::string utf8( const wxString& aStr )
{
    return aStr.ToStdString( wxConvUTF8 );
}


json errorReply( const std::string& aWhy )
{
    return { { "ok", false }, { "error", aWhy } };
}


/// What the schematic says of a part that a swap changes: the symbol its footprint belongs to (its first unit's), and
/// the pins of its units.
struct PART
{
    KIID_PATH                            path;
    std::vector<FOOTPRINT::FP_UNIT_INFO> units;
};


bool sameUnits( const std::vector<FOOTPRINT::FP_UNIT_INFO>& a, const std::vector<FOOTPRINT::FP_UNIT_INFO>& b )
{
    return std::equal( a.begin(), a.end(), b.begin(), b.end(), []( const auto& x, const auto& y )
                       { return x.m_unitName == y.m_unitName && x.m_pins == y.m_pins; } );
}


/// The schematic's net at every pad, as Update PCB from Schematic would set it. Throws std::runtime_error if the
/// schematic has no netlist (symbols not annotated). @a aParts: its parts by reference, likewise.
std::map<PAD_ID, wxString> netsOf( int aSch, std::map<wxString, PART>* aParts = nullptr )
{
    NETLIST netlist;

    if( std::optional<json> err = SHAREDCOPPER::ReadSchematicNetlist(
                aSch, true, netlist, wxS( "Pin swaps need a fully annotated schematic." ) ) )
    {
        throw std::runtime_error( err->value( "error", "the schematic has no netlist" ) );
    }

    std::map<PAD_ID, wxString> nets;

    for( unsigned i = 0; i < netlist.GetCount(); i++ )
    {
        const COMPONENT* component = netlist.GetComponent( i );

        if( aParts )
        {
            PART& part = ( *aParts )[component->GetReference()];
            part.path = component->GetPath();

            if( !component->GetKIIDs().empty() )
                part.path.push_back( component->GetKIIDs().front() );

            for( const COMPONENT::UNIT_INFO& unit : component->GetUnitInfo() )
                part.units.push_back( { unit.m_unitName, unit.m_pins } );
        }

        for( unsigned n = 0; n < component->GetNetCount(); n++ )
        {
            const COMPONENT_NET& net = component->GetNet( n );
            nets[{ component->GetReference(), net.GetPinName() }] = net.GetNetName();
        }
    }

    return nets;
}


/// Is the board's net at a pad the schematic's? A pin joined to nothing has a net of its own on the schematic, which
/// the board may lack.
bool sameNet( const std::map<PAD_ID, wxString>& aNets, const PAD_ID& aPad, const wxString& aBoardNet )
{
    const auto it = aNets.find( aPad );

    if( it == aNets.end() )
        return aBoardNet.IsEmpty();

    return it->second == aBoardNet || ( aBoardNet.IsEmpty() && it->second.StartsWith( wxS( "unconnected-(" ) ) );
}


/// Take back an op group of the schematic (all of its ops are modifies: nothing is added or removed by a swap).
void takeBack( int aSch, const json& aOps )
{
    json back = json::array();

    for( auto op = aOps.rbegin(); op != aOps.rend(); ++op )
    {
        const std::string kind = op->value( "kind", "" );
        json              b = { { "kiid", op->at( "kiid" ) } };

        if( op->contains( "parent" ) )
            b["parent"] = op->at( "parent" );

        if( kind == "add" )
        {
            b["kind"] = "remove";
        }
        else
        {
            b["kind"] = kind == "remove" ? "add" : "modify";
            b["state"] = op->at( "before" );
        }

        back.push_back( b );
    }

    const json r = json::parse( SHAREDCOPPER::SchCollabApply( aSch, back.dump(), false ) );

    if( !r.value( "ok", false ) )
        throw std::logic_error( "the schematic's swap could not be taken back: " + r.value( "error", "" ) );
}


/// How each net's name changed: a net is what its pads are joined to, so the two sides must pair up one to one.
/// @a aCameFrom: the pad each swapped pad has its net from. Throws std::runtime_error if any connection differs.
std::map<wxString, wxString> renamed( const std::map<PAD_ID, wxString>& aBefore, const std::map<PAD_ID, wxString>& aAfter,
                                      const std::map<PAD_ID, PAD_ID>& aCameFrom )
{
    std::map<wxString, wxString> names;
    std::map<wxString, wxString> back;

    if( aBefore.size() != aAfter.size() )
        throw std::runtime_error( "the schematic's pins changed with the swap" );

    for( const auto& [pad, now] : aAfter )
    {
        const auto moved = aCameFrom.find( pad );
        const auto was = aBefore.find( moved == aCameFrom.end() ? pad : moved->second );

        if( was == aBefore.end() || names.try_emplace( was->second, now ).first->second != now
            || back.try_emplace( now, was->second ).first->second != was->second )
        {
            throw std::runtime_error( "the schematic's connections at " + utf8( pad.first ) + " pin " + utf8( pad.second )
                                      + " would change" );
        }
    }

    return names;
}


/// Give the board's nets their new names, and the footprints that agreed with the schematic about their part (@a aWas)
/// what it says now (@a aIs): one op group. @a aNotes: a net whose class changes with its name.
json updateBoard( int aBoard, const std::map<wxString, wxString>& aNames, const std::map<wxString, PART>& aWas,
                  const std::map<wxString, PART>& aIs, json& aNotes )
{
    BOARD*                                                 board = SHAREDCOPPER::GetBoard( aBoard );
    std::map<wxString, std::vector<BOARD_CONNECTED_ITEM*>> items;
    std::set<wxString>                                     leaving;

    for( BOARD_CONNECTED_ITEM* item : board->AllConnectedItems() )
    {
        if( item->GetNetCode() > 0 )
            items[item->GetNetname()].push_back( item );
    }

    for( const auto& [was, now] : aNames )
    {
        if( was != now && items.count( was ) )
            leaving.insert( was );
    }

    std::map<FOOTPRINT*, PART> parts;

    for( FOOTPRINT* fp : board->Footprints() )
    {
        const auto was = aWas.find( fp->GetReference() );
        const auto is = aIs.find( fp->GetReference() );

        if( was == aWas.end() || is == aIs.end() )
            continue;

        PART part{ fp->GetPath(), fp->GetUnitInfo() };

        if( part.path == was->second.path )
            part.path = is->second.path;

        if( sameUnits( part.units, was->second.units ) )
            part.units = is->second.units;

        if( part.path != fp->GetPath() || !sameUnits( part.units, fp->GetUnitInfo() ) )
            parts[fp] = part;
    }

    if( leaving.empty() && parts.empty() )
        return json::array();

    std::map<wxString, NETINFO_ITEM*> nets;
    NET_SETTINGS*                     settings = board->GetDesignSettings().m_NetSettings.get();

    auto classOf = [&]( const wxString& aNet )
    {
        std::shared_ptr<NETCLASS> nc = settings ? settings->GetEffectiveNetClass( aNet ) : nullptr;
        return nc ? nc->GetHumanReadableName() : wxString();
    };

    for( const wxString& was : leaving )
    {
        const wxString& now = aNames.at( was );

        if( items.count( now ) && !leaving.count( now ) )
            throw std::runtime_error( "the board already has another net " + utf8( now ) );
    }

    for( const wxString& was : leaving )
    {
        const wxString& now = aNames.at( was );
        NETINFO_ITEM*   net = board->FindNet( now );

        if( !net )
        {
            net = new NETINFO_ITEM( board, now );
            board->Add( net );
        }

        nets[was] = net;

        if( const wxString before = classOf( was ), after = classOf( now ); before != after )
        {
            aNotes.push_back( "Net " + utf8( was ) + " is now " + utf8( now ) + ", and its class " + utf8( after ) + " instead of "
                              + utf8( before ) );
        }
    }

    json r = SHAREDCOPPER::PushEdit(
            aBoard,
            [&]( BOARD_COMMIT& aCommit )
            {
                std::set<BOARD_ITEM*> staged;

                for( const auto& [fp, part] : parts )
                {
                    staged.insert( fp );
                    aCommit.Modify( fp );
                }

                for( const wxString& was : leaving )
                {
                    for( BOARD_CONNECTED_ITEM* item : items.at( was ) )
                    {
                        if( BOARD_ITEM* edited = SHAREDCOPPER::EditedItem( item ); staged.insert( edited ).second )
                            aCommit.Modify( edited );
                    }
                }

                for( const wxString& was : leaving )
                {
                    for( BOARD_CONNECTED_ITEM* item : items.at( was ) )
                        item->SetNet( nets.at( was ) );
                }

                for( const auto& [fp, part] : parts )
                {
                    fp->SetPath( part.path );
                    fp->SetUnitInfo( part.units );
                }
            },
            wxS( "Autoroute" ) );

    board->SynchronizeNetsAndNetClasses( false );
    board->BuildConnectivity();
    return r.at( "ops" );
}

} // namespace


std::string SHAREDCOPPER::ProjectSwaps( int aBoard, int aSch )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorReply( "bad board handle" ).dump();

    const json tags = SchSwapTags( aSch );
    json       errors = tags["errors"];
    json       notes = tags["notes"];
    json       swaps = json::array();

    auto failed = [&]()
    {
        std::string all;

        for( const json& e : errors )
            all += ( all.empty() ? "" : "; " ) + e.get<std::string>();

        return json( { { "ok", false }, { "error", all }, { "errors", errors } } ).dump();
    };

    if( !errors.empty() )
        return failed();

    if( tags["swaps"].empty() )
        return json( { { "ok", true }, { "swaps", swaps }, { "notes", notes } } ).dump();

    try
    {
        const std::map<PAD_ID, wxString> nets = netsOf( aSch );
        std::map<std::string, std::string> left; // parts, and why

        for( const json& swap : tags["swaps"] )
        {
            const std::string part = swap["part"].get<std::string>();

            if( left.count( part ) )
                continue;

            try
            {
                const std::vector<PAD*> pads = PadsOfPart( board, part );

                for( const json& unit : swap["units"] )
                {
                    for( const json& number : unit )
                    {
                        const PAD* pad = OnlyPad( pads, part, number.get<std::string>() );

                        if( !sameNet( nets, { wxString::FromUTF8( part ), pad->GetNumber() }, pad->GetNetname() ) )
                            throw std::runtime_error( "the board and the schematic have different nets at pin "
                                                      + number.get<std::string>() + " (run Update PCB from Schematic or Update Schematic from PCB first)" );
                    }
                }
            }
            catch( const std::runtime_error& e )
            {
                left[part] = e.what();
            }
        }

        for( const json& swap : tags["swaps"] )
        {
            if( !left.count( swap["part"].get<std::string>() ) )
                swaps.push_back( swap );
        }

        for( const auto& [part, why] : left )
            notes.push_back( "Skipped swaps on " + part + ": " + why );
    }
    catch( const std::exception& e )
    {
        errors.push_back( e.what() );
        return failed();
    }

    return json( { { "ok", true }, { "swaps", swaps }, { "notes", notes } } ).dump();
}


std::string SHAREDCOPPER::ProjectFollowSwaps( int aBoard, int aSch, const std::string& aRequestJson )
{
    if( !GetBoard( aBoard ) || !GetToolManager( aBoard ) )
        return errorReply( "bad board handle" ).dump();

    const json request = json::parse( aRequestJson, nullptr, false );

    if( !request.is_object() || !request.contains( "swapped" ) || !request.contains( "ops" ) )
        return errorReply( "a request without what was swapped" ).dump();

    json followed = json::array();

    try
    {
        std::map<wxString, PART>         partsBefore, partsAfter;
        const std::map<PAD_ID, wxString> before = netsOf( aSch, &partsBefore );
        std::map<PAD_ID, PAD_ID>         cameFrom;

        for( const json& swap : request["swapped"] )
        {
            const std::string part = swap.at( "part" ).get<std::string>();
            const wxString    ref = wxString::FromUTF8( part );

            for( const json& move : swap.at( "moves" ) )
            {
                for( size_t k = 0; k < move.at( "to" ).size(); k++ )
                {
                    const std::string number = move.at( "from" ).at( k ).get<std::string>();
                    const PAD_ID      from( ref, wxString::FromUTF8( number ) );

                    if( !sameNet( before, from, wxString::FromUTF8( move.at( "nets" ).at( k ).get<std::string>() ) ) )
                        throw std::runtime_error( "the schematic's net at " + part + " pin " + number + " changed during the run" );

                    cameFrom[{ ref, wxString::FromUTF8( move["to"][k].get<std::string>() ) }] = from;
                }
            }
        }

        const json sch = SchFollowSwaps( aSch, request["swapped"] );

        if( !sch.value( "ok", false ) )
            return sch.dump();

        followed = sch["ops"];

        json       notes = json::array();
        const auto after = netsOf( aSch, &partsAfter );
        const json names = updateBoard( aBoard, renamed( before, after, cameFrom ), partsBefore, partsAfter, notes );

        return json( { { "ok", true },
                       { "ops", MergeOpGroups( aBoard, { request["ops"], names } ) },
                       { "schOps", followed },
                       { "notes", notes } } )
                .dump();
    }
    catch( const std::logic_error& )
    {
        throw;
    }
    catch( const std::exception& e )
    {
        const std::string why = e.what();

        if( !followed.empty() )
            takeBack( aSch, followed );

        return errorReply( why ).dump();
    }
}
