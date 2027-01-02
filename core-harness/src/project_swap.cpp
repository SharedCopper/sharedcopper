/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper pin swaps on a project's board and schematic together: see project_swap.h.
 */

#include "project_swap.h"
#include "autoroute_swap.h"
#include "capture.h"
#include "harness.h"
#include "project_nets.h"
#include "sch_swap.h"

#include <board.h>
#include <footprint.h>
#include <netinfo.h>
#include <pad.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <map>
#include <optional>
#include <set>
#include <stdexcept>
#include <vector>

using json = nlohmann::json;
using SHAREDCOPPER::PAD_ID;

namespace
{

const wxString NOT_ANNOTATED = wxS( "Pin swaps need a fully annotated schematic." );


std::string utf8( const wxString& aStr )
{
    return aStr.ToStdString( wxConvUTF8 );
}


json errorReply( const std::string& aWhy )
{
    return { { "ok", false }, { "error", aWhy } };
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


} // namespace


std::string SHAREDCOPPER::ProjectSwaps( int aBoard, int aSch, const std::string& aSwapsJson )
{
    BOARD* board = GetBoard( aBoard );

    if( !board )
        return errorReply( "bad board handle" ).dump();

    json tags;

    if( aSwapsJson.empty() )
    {
        tags = SchSwapTags( aSch );
    }
    else
    {
        tags = { { "swaps", json::parse( aSwapsJson, nullptr, false ) }, { "errors", json::array() }, { "notes", json::array() } };

        if( !tags["swaps"].is_array() )
            return errorReply( "swaps that are not a list" ).dump();
    }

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
        const std::map<PAD_ID, wxString> nets = SchematicPadNets( aSch, NOT_ANNOTATED );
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
        std::map<wxString, SCH_PART>     partsBefore, partsAfter;
        const std::map<PAD_ID, wxString> before = SchematicPadNets( aSch, NOT_ANNOTATED, &partsBefore );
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
        const auto after = SchematicPadNets( aSch, NOT_ANNOTATED, &partsAfter );
        const json names = RenameBoardNets( aBoard, RenamedNets( before, after, cameFrom ), partsBefore, partsAfter,
                                            wxS( "Autoroute" ), notes );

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
            SchTakeBack( aSch, followed );

        return errorReply( why ).dump();
    }
}
