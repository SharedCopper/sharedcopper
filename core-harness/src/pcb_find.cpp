/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Find without a frame (pcb_find.h).
 */

#include "pcb_find.h"
#include "harness.h"
#include "selection.h"

#include <base_units.h>
#include <board.h>
#include <eda_search_data.h>
#include <footprint.h>
#include <netinfo.h>
#include <pcb_field.h>
#include <pcb_marker.h>
#include <pcb_text.h>
#include <units_provider.h>
#include <zone.h>

#include <nlohmann/json.hpp>

#include <set>

using json = nlohmann::json;

namespace
{
std::string utf8( const wxString& aStr )
{
    return std::string( aStr.ToUTF8() );
}


UNITS_PROVIDER& unitsProvider()
{
    static UNITS_PROVIDER units( pcbIUScale, EDA_UNITS::MM );
    return units;
}


json err( const std::string& aMessage )
{
    return json{ { "ok", false }, { "error", aMessage } };
}


json box( const BOX2I& aBox )
{
    return json::array( { aBox.GetX(), aBox.GetY(), aBox.GetWidth(), aBox.GetHeight() } );
}


/// DIALOG_FIND::search(): the dialog's options as KiCad's search data (whole words over wildcards)
EDA_SEARCH_DATA searchData( const json& aIn )
{
    EDA_SEARCH_DATA d;
    d.findString = wxString::FromUTF8( aIn.value( "find", "" ) );
    d.matchCase = aIn.value( "matchCase", false );
    d.matchMode = aIn.value( "words", false )       ? EDA_SEARCH_MATCH_MODE::WHOLEWORD
                  : aIn.value( "wildcards", false ) ? EDA_SEARCH_MATCH_MODE::WILDCARD
                                                    : EDA_SEARCH_MATCH_MODE::PLAIN;
    d.searchAllFields = aIn.value( "hiddenFields", false );
    return d;
}


/// The nets board items use, by code (a net with none is not in the board file)
std::set<int> usedNets( BOARD* aBoard )
{
    std::set<int> used;

    for( BOARD_CONNECTED_ITEM* item : aBoard->AllConnectedItems() )
    {
        if( item->GetNetCode() > 0 )
            used.insert( item->GetNetCode() );
    }

    return used;
}


json hit( const char* aKind, BOARD_ITEM* aItem, const VECTOR2I& aFocus )
{
    return json{ { "kind", aKind },
                 { "kiid", utf8( aItem->m_Uuid.AsString() ) },
                 { "text", utf8( aItem->GetItemDescription( &unitsProvider(), true ) ) },
                 { "x", aFocus.x },
                 { "y", aFocus.y },
                 { "bbox", box( aItem->GetBoundingBox() ) } };
}
} // namespace


std::string SHAREDCOPPER::PcbFind( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return err( "No board is open." ).dump();

    json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() )
        return err( "Bad request." ).dump();

    EDA_SEARCH_DATA frd = searchData( in );
    const bool      references = in.value( "references", true );
    const bool      values = in.value( "values", true );
    const bool      texts = in.value( "texts", true );
    json            hits = json::array();

    if( frd.findString.IsEmpty() )
        return json{ { "ok", true }, { "hits", hits } }.dump();

    // FindItem centres the view on GetPosition() (a net: its centre)
    if( texts || values || references )
    {
        for( FOOTPRINT* fp : board->Footprints() )
        {
            bool found = references && fp->Reference().Matches( frd, nullptr );

            if( !found && values )
                found = fp->Value().Matches( frd, nullptr );

            if( !found && texts )
            {
                for( BOARD_ITEM* item : fp->GraphicalItems() )
                {
                    if( item->Type() == PCB_TEXT_T && static_cast<PCB_TEXT*>( item )->Matches( frd, nullptr ) )
                    {
                        found = true;
                        break;
                    }
                }
            }

            if( !found && texts )
            {
                for( PCB_FIELD* field : fp->GetFields() )
                {
                    if( field && field->Matches( frd, nullptr ) )
                    {
                        found = true;
                        break;
                    }
                }
            }

            if( found )
                hits.push_back( hit( "footprint", fp, fp->GetPosition() ) );
        }

        if( texts )
        {
            for( BOARD_ITEM* item : board->Drawings() )
            {
                if( item->Type() == PCB_TEXT_T && static_cast<PCB_TEXT*>( item )->Matches( frd, nullptr ) )
                    hits.push_back( hit( "text", item, item->GetPosition() ) );
            }

            for( ZONE* zone : board->Zones() )
            {
                if( zone->Matches( frd, nullptr ) )
                    hits.push_back( hit( "zone", zone, zone->GetPosition() ) );
            }
        }
    }

    if( in.value( "markers", true ) )
    {
        for( PCB_MARKER* marker : board->Markers() )
        {
            if( marker->Matches( frd, nullptr ) )
                hits.push_back( hit( "marker", marker, marker->GetPosition() ) );
        }
    }

    if( in.value( "nets", true ) )
    {
        std::set<int> used = usedNets( board );

        for( NETINFO_ITEM* net : board->GetNetInfo() )
        {
            if( !net || !used.count( net->GetNetCode() ) || !net->Matches( frd, nullptr ) )
                continue;

            BOX2I bb = net->GetBoundingBox();
            hits.push_back( json{ { "kind", "net" },
                                  { "net", utf8( net->GetNetname() ) },
                                  { "code", net->GetNetCode() },
                                  { "text", utf8( net->GetItemDescription( &unitsProvider(), true ) ) },
                                  { "x", bb.GetCenter().x },
                                  { "y", bb.GetCenter().y },
                                  { "bbox", box( bb ) } } );
        }
    }

    return json{ { "ok", true }, { "hits", hits } }.dump();
}


std::string SHAREDCOPPER::PcbFindShow( int aBoard, const std::string& aJson )
{
    BOARD* board = GetBoard( aBoard );
    json   in = json::parse( aJson, nullptr, false );

    if( !board || !in.is_object() )
        return err( "No board is open." ).dump();

    if( in.contains( "net" ) )
    {
        json names = in["net"].is_array() ? in["net"] : json::array( { in["net"] } );
        BOX2I bb;

        for( const json& name : names )
        {
            NETINFO_ITEM* net = name.is_string() ? board->FindNet( wxString::FromUTF8( name.get<std::string>() ) )
                                                 : nullptr;

            if( !net || net->GetNetCode() <= 0 )
                return err( "This net is no longer on the board." ).dump();

            bb.Merge( net->GetBoundingBox() );
        }

        json j = json::parse( SelectionSelectNets( aBoard, names.dump() ) );
        j["x"] = bb.GetCenter().x;
        j["y"] = bb.GetCenter().y;
        j["bbox"] = box( bb );
        return j.dump();
    }

    BOARD_ITEM* item = board->ResolveItem( KIID( wxString::FromUTF8( in.value( "kiid", "" ) ) ), true );

    if( !item )
        return err( "This item is no longer on the board." ).dump();

    json j = json::parse( SelectionSet( aBoard, json::array( { in["kiid"] } ).dump() ) );
    j["x"] = item->GetPosition().x;
    j["y"] = item->GetPosition().y;
    j["bbox"] = box( item->GetBoundingBox() );
    return j.dump();
}
