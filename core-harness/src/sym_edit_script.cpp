/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: scripted collaborative edits of a symbol library (sym_edit_script.h).
 */

#include "sym_edit_script.h"
#include "sch_collab.h"
#include "sym_library.h"

#include <nlohmann/json.hpp>

#include <map>
#include <string>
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
json inverse( int aCopy, const json& aOps )
{
    json out = json::array();

    for( auto it = aOps.rbegin(); it != aOps.rend(); ++it )
    {
        const json&       op = *it;
        const std::string kind = op.value( "kind", "" );
        const std::string kiid = op.value( "kiid", "" );
        const bool        exists = SymLibStateOf( aCopy, kiid ) != "null";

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


std::string symbolNamed( int aLib, const std::string& aName )
{
    for( const json& s : json::parse( SymLibSymbols( aLib ) ) )
    {
        if( s["name"] == aName )
            return s["kiid"];
    }

    return "";
}


/// One item's s-expression with a text in it replaced: an edit of the item, before the tools that make them
json replaceIn( int aLib, const json& aStep )
{
    const std::string symbol = symbolNamed( aLib, aStep.value( "symbol", "" ) );
    const std::string cls = aStep.value( "class", "" ), ref = aStep.value( "ref", "" );
    const std::string from = aStep.value( "from", "" ), to = aStep.value( "to", "" );

    for( const json& item : json::parse( SymLibItems( aLib ) ) )
    {
        if( item["class"] != cls || ( cls == "LIB_SYMBOL" ? item["kiid"] != symbol : item["parent"] != symbol )
            || ( !ref.empty() && item.value( "ref", "" ) != ref ) )
        {
            continue;
        }

        std::string text = SchBase64Decode( json::parse( SymLibStateOf( aLib, item["kiid"] ) )["state"] );
        size_t      at = text.find( from );

        if( at == std::string::npos )
            continue;

        text.replace( at, from.size(), to );
        json op = { { "kind", "modify" }, { "kiid", item["kiid"] }, { "state", SchBase64Encode( text ) } };
        return json::parse( SymLibApply( aLib, json::array( { op } ).dump(), true ) );
    }

    return { { "ok", false }, { "error", "no " + cls + " with \"" + from + "\" in " + aStep.value( "symbol", "" ) } };
}

} // namespace


std::string SHAREDCOPPER::RunSymEditScript( const std::string& aLibraryJson, const std::string& aScriptJson )
{
    json script = json::parse( aScriptJson, nullptr, false );
    json out = { { "ok", false }, { "steps", json::array() } };

    if( !script.is_object() || !script.contains( "steps" ) )
    {
        out["error"] = "bad script";
        return out.dump();
    }

    // The document is made from the files once; everyone opens its save
    int made = SymLibLoad( aLibraryJson );

    if( !made )
    {
        out["error"] = SymLibError();
        return out.dump();
    }

    const std::string base = SymLibSave( made );
    out["fidelity"] = json::parse( SymLibFidelity( made ) );
    bool ok = out["fidelity"]["ok"];

    std::map<std::string, int> copies = { { "a", SymLibLoad( base ) }, { "s", SymLibLoad( base ) }, { "b", SymLibLoad( base ) } };

    for( const auto& [name, lib] : copies )
    {
        if( !lib || SymLibSave( lib ) != base || SymLibFingerprints( lib ) != SymLibFingerprints( made ) )
        {
            out["error"] = "copy " + name + " of the save isn't the document: " + SymLibError();
            return out.dump();
        }
    }

    SymLibFree( made );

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
                result = json::parse( SymLibApply( me, inverse( me, group ).dump(), true ) );
            }
        }
        else if( what == "replace" )
        {
            result = replaceIn( me, step );
        }
        else
        {
            json edit = step;
            edit["op"] = what;

            if( step.contains( "symbol" ) )
                edit["kiid"] = symbolNamed( me, step["symbol"] );

            if( step.contains( "parent" ) )
                edit["parent"] = symbolNamed( me, step["parent"] );

            result = json::parse( SymLibEdit( me, edit.dump() ) );
        }

        // A step can be one that KiCad's editor refuses
        const bool want = step.value( "ok", true );
        bool       good = result.value( "ok", false ) == want;

        if( result.contains( "error" ) )
            row["error"] = result["error"];

        if( good && want )
        {
            const json& ops = result["ops"];

            if( what == "undo" )
                redo[by].push_back( ops );
            else
                undo[by].push_back( ops );

            if( what != "undo" && what != "redo" )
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

                json applied = json::parse( SymLibApply( lib, planned( ops ).dump(), false ) );

                if( !applied.value( "ok", false ) )
                {
                    row["error"] = name + ": " + applied.value( "error", "" );
                    good = false;
                }
            }
        }

        // Every copy, and a copy opened from the save now, is the same document
        const std::string save = SymLibSave( me ), prints = SymLibFingerprints( me );

        for( const auto& [name, lib] : copies )
        {
            if( SymLibSave( lib ) != save || SymLibFingerprints( lib ) != prints )
            {
                row["differs"] = name;
                good = false;
            }
        }

        if( int again = SymLibLoad( save ) )
        {
            if( SymLibSave( again ) != save || SymLibFingerprints( again ) != prints )
            {
                row["differs"] = "a copy opened from the save";
                good = false;
            }

            SymLibFree( again );
        }
        else
        {
            row["error"] = "the save doesn't open: " + SymLibError();
            good = false;
        }

        row["ok"] = good;
        ok = ok && good;
        out["steps"].push_back( row );
    }

    out["symbols"] = json::parse( SymLibSymbols( copies["s"] ) );
    out["files"] = json::parse( SymLibSave( copies["s"] ) )["files"];
    out["ok"] = ok;

    for( const auto& [name, lib] : copies )
        SymLibFree( lib );

    return out.dump();
}
