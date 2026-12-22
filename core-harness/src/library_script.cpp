/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: scripted collaborative edits of a library (library_script.h).
 */

#include "library_script.h"

#include <algorithm>
#include <map>
#include <vector>

using json = nlohmann::json;
using namespace SHAREDCOPPER;

namespace
{

/// The server's plan for a client's captured ops (server/src/session.ts plan(), no concurrency).
json planned( const json& aOps )
{
    json out = json::array();

    for( const json& op : aOps )
    {
        const std::string kind = op.value( "kind", "" );
        json              p = { { "kind", kind }, { "kiid", op["kiid"] } };

        if( kind == "add" )
        {
            p["parent"] = op["parent"];
            p["state"] = op["after"];

            if( op.contains( "files" ) )
                p["files"] = op["files"];
        }
        else if( kind == "modify" )
        {
            p["state"] = op["after"];

            if( op.value( "complete", false ) )
            {
                p["kind"] = "props";
                p["props"] = op["props"];
            }
        }

        out.push_back( p );
    }

    return out;
}


/// The inverse of a group against the copy as it is now (app/src/collab/session.ts inverse()).
json inverse( const LIBRARY_CALLS& aCalls, int aCopy, const json& aOps )
{
    json out = json::array();

    for( auto it = aOps.rbegin(); it != aOps.rend(); ++it )
    {
        const json&       op = *it;
        const std::string kind = op.value( "kind", "" );
        const std::string kiid = op.value( "kiid", "" );
        const bool        exists = aCalls.stateOf( aCopy, kiid ) != "null";

        if( kind == "add" && exists )
        {
            out.push_back( { { "kind", "remove" }, { "kiid", kiid } } );
        }
        else if( kind == "remove" && !exists )
        {
            json a = { { "kind", "add" }, { "kiid", kiid }, { "parent", op["parent"] }, { "state", op["before"] } };

            if( op.contains( "files" ) )
                a["files"] = op["files"];

            out.push_back( a );
        }
        else if( kind == "modify" && exists )
        {
            if( op.value( "complete", false ) )
                out.push_back( { { "kind", "props" }, { "kiid", kiid }, { "state", op["before"] }, { "props", op["props"] } } );
            else
                out.push_back( { { "kind", "modify" }, { "kiid", kiid }, { "state", op["before"] } } );
        }
    }

    return out;
}

/// Where two saves part, as [here, there]
json difference( const std::string& aHere, const std::string& aThere )
{
    const size_t at = std::mismatch( aHere.begin(), aHere.end(), aThere.begin(), aThere.end() ).first - aHere.begin();
    const size_t from = at < 200 ? 0 : at - 200;
    json         out = json::array();

    for( const std::string* text : { &aHere, &aThere } )
        out.push_back( from < text->size() ? text->substr( from, 400 ) : "" );

    return out;
}

} // namespace


std::string SHAREDCOPPER::RunLibraryScript( const LIBRARY_CALLS& aCalls, const std::string& aLibraryJson,
                                            const std::string& aScriptJson, const LIBRARY_STEP& aStep,
                                            const std::function<void( int, json& )>& aFinish )
{
    json script = json::parse( aScriptJson, nullptr, false );
    json out = { { "ok", false }, { "steps", json::array() } };

    if( !script.is_object() || !script.contains( "steps" ) )
    {
        out["error"] = "bad script";
        return out.dump();
    }

    // The document is made from the files once; everyone opens its save
    int made = aCalls.load( aLibraryJson );

    if( !made )
    {
        out["error"] = aCalls.error();
        return out.dump();
    }

    const std::string base = aCalls.save( made );
    out["fidelity"] = json::parse( aCalls.fidelity( made ) );
    bool ok = out["fidelity"]["ok"];

    std::map<std::string, int> copies = { { "a", aCalls.load( base ) }, { "s", aCalls.load( base ) }, { "b", aCalls.load( base ) } };

    for( const auto& [name, lib] : copies )
    {
        if( !lib || aCalls.save( lib ) != base || aCalls.fingerprints( lib ) != aCalls.fingerprints( made ) )
        {
            out["error"] = "copy " + name + " of the save isn't the document: " + aCalls.error();
            return out.dump();
        }
    }

    aCalls.free( made );

    std::map<std::string, std::vector<json>> undo, redo;

    for( const json& step : script["steps"] )
    {
        const std::string by = step.value( "by", "a" ), what = step.value( "do", "" );
        const int         me = copies[by];
        json              row = { { "by", by }, { "do", what } };
        json              result;

        if( what == "undo" || what == "redo" )
        {
            auto& stack = what == "undo" ? undo[by] : redo[by];

            if( stack.empty() )
            {
                result = { { "ok", false }, { "error", "nothing to " + what } };
            }
            else
            {
                json group = stack.back();
                stack.pop_back();
                result = json::parse( aCalls.apply( me, inverse( aCalls, me, group ).dump(), true ) );
            }
        }
        else
        {
            result = aStep( me, by, step, row );
        }

        // A step can be one that KiCad's editor refuses
        const bool want = step.value( "ok", true );
        bool       good = result.value( "ok", false ) == want;

        if( result.contains( "error" ) )
            row["error"] = result["error"];

        if( good && want )
        {
            const json& ops = result["ops"];

            // (an edit that changed nothing is no undo step: CollabSession.commitLocal())
            if( what == "undo" )
                redo[by].push_back( ops );
            else if( !ops.empty() )
                undo[by].push_back( ops );

            if( what != "undo" && what != "redo" && !ops.empty() )
                redo[by].clear();

            json kinds = json::array();

            for( const json& op : ops )
            {
                kinds.push_back( { { "kind", op["kind"] },
                                   { "type", op["type"] },
                                   { "props", op.value( "props", json::array() ) },
                                   { "complete", op.value( "complete", false ) } } );
            }

            row["ops"] = kinds;

            for( const auto& [name, lib] : copies )
            {
                if( name == by )
                    continue;

                json applied = json::parse( aCalls.apply( lib, planned( ops ).dump(), false ) );

                if( !applied.value( "ok", false ) )
                {
                    row["error"] = name + ": " + applied.value( "error", "" );
                    good = false;
                }
            }
        }

        // Every copy, and a copy opened from the save now, is the same document
        const std::string save = aCalls.save( me ), prints = aCalls.fingerprints( me );

        for( const auto& [name, lib] : copies )
        {
            if( aCalls.save( lib ) != save || aCalls.fingerprints( lib ) != prints )
            {
                row["differs"] = name;
                row["difference"] = difference( save, aCalls.save( lib ) );
                good = false;
            }
        }

        if( int again = aCalls.load( save ) )
        {
            if( aCalls.save( again ) != save || aCalls.fingerprints( again ) != prints )
            {
                row["differs"] = "a copy opened from the save";
                row["difference"] = difference( save, aCalls.save( again ) );
                good = false;
            }

            aCalls.free( again );
        }
        else
        {
            row["error"] = "the save doesn't open: " + aCalls.error();
            good = false;
        }

        row["ok"] = good;
        ok = ok && good;
        out["steps"].push_back( row );
    }

    aFinish( copies["s"], out );
    out["files"] = json::parse( aCalls.save( copies["s"] ) )["files"];
    out["ok"] = ok;

    for( const auto& [name, lib] : copies )
        aCalls.free( lib );

    return out.dump();
}
