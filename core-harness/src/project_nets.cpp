/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the board's net names following the schematic's (project_nets.h).
 */

#include "project_nets.h"
#include "capture.h"
#include "harness.h"
#include "project_libs.h"
#include "sch_collab.h"

#include <board.h>
#include <board_commit.h>
#include <board_connected_item.h>
#include <board_design_settings.h>
#include <footprint.h>
#include <netclass.h>
#include <netinfo.h>
#include <netlist_reader/pcb_netlist.h>
#include <project/net_settings.h>

#include <algorithm>
#include <memory>
#include <optional>
#include <set>
#include <stdexcept>

using json = nlohmann::json;
using namespace SHAREDCOPPER;

namespace
{
std::string utf8( const wxString& aStr )
{
    return aStr.ToStdString( wxConvUTF8 );
}


bool sameUnits( const std::vector<FOOTPRINT::FP_UNIT_INFO>& a, const std::vector<FOOTPRINT::FP_UNIT_INFO>& b )
{
    return std::equal( a.begin(), a.end(), b.begin(), b.end(), []( const auto& x, const auto& y )
                       { return x.m_unitName == y.m_unitName && x.m_pins == y.m_pins; } );
}
} // namespace


std::map<PAD_ID, wxString> SHAREDCOPPER::SchematicPadNets( int aSch, const wxString& aNotAnnotated,
                                                          std::map<wxString, SCH_PART>* aParts )
{
    NETLIST netlist;

    if( std::optional<json> err = ReadSchematicNetlist( aSch, true, netlist, aNotAnnotated ) )
    {
        throw std::runtime_error( err->value( "error", "the schematic has no netlist" ) );
    }

    std::map<PAD_ID, wxString> nets;

    for( unsigned i = 0; i < netlist.GetCount(); i++ )
    {
        const COMPONENT* component = netlist.GetComponent( i );

        if( aParts )
        {
            SCH_PART& part = ( *aParts )[component->GetReference()];
            part.path = component->GetPath();
            part.sheet = part.path;
            part.symbols = component->GetKIIDs();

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


void SHAREDCOPPER::SchTakeBack( int aSch, const json& aOps )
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

    const json r = json::parse( SchCollabApply( aSch, back.dump(), false ) );

    if( !r.value( "ok", false ) )
        throw std::logic_error( "the schematic's change could not be taken back: " + r.value( "error", "" ) );
}


std::map<wxString, wxString> SHAREDCOPPER::RenamedNets( const std::map<PAD_ID, wxString>& aBefore,
                                                        const std::map<PAD_ID, wxString>& aAfter,
                                                        const std::map<PAD_ID, PAD_ID>&   aCameFrom )
{
    std::map<wxString, wxString> names;
    std::map<wxString, wxString> back;

    if( aBefore.size() != aAfter.size() )
        throw std::runtime_error( "the schematic's pins changed" );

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


json SHAREDCOPPER::RenameBoardNets( int aBoard, const std::map<wxString, wxString>& aNames,
                                    const std::map<wxString, SCH_PART>& aWas, const std::map<wxString, SCH_PART>& aIs,
                                    const wxString& aMessage, json& aNotes )
{
    BOARD*                                                 board = GetBoard( aBoard );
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

    struct LINK
    {
        KIID_PATH                            path;
        std::vector<FOOTPRINT::FP_UNIT_INFO> units;
    };

    std::map<FOOTPRINT*, LINK> parts;

    for( FOOTPRINT* fp : board->Footprints() )
    {
        const auto was = aWas.find( fp->GetReference() );
        const auto is = aIs.find( fp->GetReference() );

        if( was == aWas.end() || is == aIs.end() )
            continue;

        LINK part{ fp->GetPath(), fp->GetUnitInfo() };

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

    json r = PushEdit(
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
                        if( BOARD_ITEM* edited = EditedItem( item ); staged.insert( edited ).second )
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
            aMessage );

    board->SynchronizeNetsAndNetClasses( false );
    board->BuildConnectivity();
    return r.at( "ops" );
}
