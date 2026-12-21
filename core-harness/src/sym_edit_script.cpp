/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: scripted collaborative edits of a symbol library (sym_edit_script.h).
 */

#include "sym_edit_script.h"
#include "sch_collab.h"
#include "sym_library.h"
#include "sym_pin_table.h"
#include "sym_properties.h"
#include "sym_tools.h"
#include "sym_viewer.h"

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


/// A pin of a symbol by its number (KIIDs are new in every run)
std::string pinNumbered( int aLib, const std::string& aSymbol, const std::string& aNumber )
{
    for( const json& item : json::parse( SymLibItems( aLib ) ) )
    {
        if( item["class"] == "SCH_PIN" && item["parent"] == aSymbol && item.value( "ref", "" ) == aNumber )
            return item["kiid"];
    }

    return "";
}


/// What a copy has on its canvas, and on its clipboard
struct CANVAS
{
    int         viewer = 0;
    std::string symbol;
    std::string copied;
};


/// A field of a symbol by its name
std::string fieldNamed( int aLib, const std::string& aSymbol, const std::string& aName )
{
    for( const json& item : json::parse( SymLibItems( aLib ) ) )
    {
        if( item["class"] == "SCH_FIELD" && item["parent"] == aSymbol && item.value( "ref", "" ) == aName )
            return item["kiid"];
    }

    return "";
}


/// {"do": "tool", "events": [...]}: events of the symbol editor's tools (sym_tools.h), one after the other. "pin" (a
/// number) stands for "kiid", "pins" for "kiids", and "at" (a pin's number, with "dx" and "dy") for "x" and "y".
/// "expect" is what the reply must have (a key may be a JSON pointer). "field" (a field's name) also stands for "kiid",
/// and a "text" of "$copied" for the last text copied.
json runTools( int aLib, CANVAS& aCanvas, const json& aStep, json& aRow )
{
    json ops = json::array(), said = json::array();
    json reply;

    for( json event : aStep["events"] )
    {
        if( event.contains( "pin" ) )
            event["kiid"] = pinNumbered( aLib, aCanvas.symbol, event["pin"] );

        if( event.contains( "field" ) )
        {
            event["kiid"] = fieldNamed( aLib, aCanvas.symbol, event["field"] );
            event["kiids"] = json::array( { event["kiid"] } );
        }

        if( event.value( "text", "" ) == "$copied" )
            event["text"] = aCanvas.copied;

        if( event.contains( "pins" ) )
        {
            event["kiids"] = json::array();

            for( const json& number : event["pins"] )
                event["kiids"].push_back( pinNumbered( aLib, aCanvas.symbol, number ) );
        }

        if( event.contains( "at" ) )
        {
            const json pin = json::parse( SymTool( aLib, json( { { "op", "pin" },
                                                                 { "kiid", pinNumbered( aLib, aCanvas.symbol, event["at"] ) } } )
                                                                 .dump() ) );

            if( !pin.contains( "pin" ) )
                return { { "ok", false }, { "error", "no pin " + event["at"].get<std::string>() } };

            event["x"] = pin["pin"]["x"].get<double>() + event.value( "dx", 0.0 );
            event["y"] = pin["pin"]["y"].get<double>() + event.value( "dy", 0.0 );
        }

        reply = json::parse( SymTool( aLib, event.dump() ) );
        aCanvas.copied = reply.value( "text", aCanvas.copied );

        for( const json& op : reply.value( "ops", json::array() ) )
            ops.push_back( op );

        json heard = { { "op", event["op"] }, { "ok", reply["ok"] } };

        for( const char* key : { "error", "message", "question", "action", "description", "properties", "synchronized", "tool",
                                 "drawing", "needsText", "arcMode", "points" } )
        {
            if( reply.contains( key ) )
                heard[key] = reply[key];
        }

        if( reply.contains( "pin" ) )
        {
            heard["pin"] = reply["pin"];
            heard["pin"].erase( "kiid" );
        }

        if( reply.contains( "selection" ) )
            heard["selected"] = reply["selection"].size();

        if( reply.contains( "pending" ) )
        {
            for( const json& c : reply["pending"]["candidates"] )
                heard["pending"].push_back( c["text"] );
        }

        said.push_back( heard );

        const json expected = event.value( "expect", json::object() );

        for( const auto& [key, value] : expected.items() )
        {
            const json::json_pointer at( key[0] == '/' ? key : "/" + key );

            if( !reply.contains( at ) || reply[at] != value )
            {
                aRow["events"] = said;
                return { { "ok", false }, { "ops", ops },
                         { "error", event["op"].get<std::string>() + ": " + key + " isn't " + value.dump() } };
            }
        }
    }

    aRow["events"] = said;
    json result = { { "ok", reply.value( "ok", false ) }, { "ops", ops } };

    if( reply.contains( "error" ) )
        result["error"] = reply["error"];

    return result;
}


/// {"do": "properties", "symbol", "step": {"op": ...}, "expect"?}: Symbol Properties and its relatives (sym_properties.h).
/// Names stand for KIIDs: "field" in what "set" changes, "remove" and "parent". "expect": what "get" has afterwards, or
/// what a question's reply has, by JSON pointer.
json runProperties( int aLib, const json& aStep, json& aRow )
{
    json              in = aStep["step"];
    const std::string symbol = symbolNamed( aLib, aStep["symbol"] );
    in["kiid"] = symbol;

    auto fieldNamed = [&]( const std::string& aName ) -> std::string
    {
        for( const json& item : json::parse( SymLibItems( aLib ) ) )
        {
            if( item["parent"] == symbol && item["class"] == "SCH_FIELD" && item["ref"] == aName )
                return item["kiid"];
        }

        return "";
    };

    if( in.contains( "changes" ) )
    {
        json& changes = in["changes"];

        if( changes.contains( "parent" ) )
            changes["parent"] = symbolNamed( aLib, changes["parent"] );

        if( changes.contains( "fields" ) && changes["fields"].contains( "set" ) )
        {
            for( json& change : changes["fields"]["set"] )
            {
                if( change.contains( "field" ) )
                    change["kiid"] = fieldNamed( change["field"] );
            }
        }

        if( changes.contains( "fields" ) && changes["fields"].contains( "remove" ) )
        {
            for( json& name : changes["fields"]["remove"] )
                name = fieldNamed( name );
        }
    }

    const json reply = json::parse( SymProperties( aLib, in.dump() ) );
    json       result = { { "ok", reply["ok"] }, { "ops", reply.value( "ops", json::array() ) } };

    if( reply.contains( "error" ) )
        result["error"] = reply["error"];

    const bool asked = in["op"] == "check" || in["op"] == "file" || in["op"] == "inherited";
    json       now = asked ? reply : json::parse( SymProperties( aLib, json{ { "op", "get" }, { "kiid", symbol } }.dump() ) );

    // (KIIDs are new in every run)
    if( now.contains( "fields" ) )
    {
        for( json& field : now["fields"] )
            field.erase( "kiid" );
    }

    if( now.contains( "parent" ) && now["parent"].is_object() )
        now["parent"].erase( "kiid" );

    now.erase( "parents" );
    aRow["now"] = now;

    const json expected = aStep.value( "expect", json::object() );

    for( const auto& [key, value] : expected.items() )
    {
        const json::json_pointer at( key );

        if( !now.contains( at ) || now[at] != value )
        {
            result["ok"] = false;
            result["error"] = key + " isn't " + value.dump();
        }
    }

    return result;
}


/// {"do": "pinTable", "steps": [...]}: the pin table (sym_pin_table.h). "of" (what rows have in the Number column, or
/// "last") stands for "pins", in a step and in its cells.
json runPinTable( int aLib, const CANVAS& aCanvas, const json& aStep, json& aRow )
{
    json ops = json::array(), said = json::array();
    json reply, table;

    auto pinsOf = [&]( json& aWhere )
    {
        if( !aWhere.contains( "of" ) )
            return;

        const json of = aWhere["of"].is_array() ? aWhere["of"] : json::array( { aWhere["of"] } );
        aWhere["pins"] = json::array();

        for( size_t i = 0; i < table["rows"].size(); ++i )
        {
            const json& row = table["rows"][i];

            for( const json& number : of )
            {
                if( row["cells"][1] == number || ( number == "last" && i + 1 == table["rows"].size() ) )
                    aWhere["pins"].insert( aWhere["pins"].end(), row["pins"].begin(), row["pins"].end() );
            }
        }
    };

    for( json step : aStep["steps"] )
    {
        if( step["op"] == "open" )
            step["kiid"] = aCanvas.symbol;

        pinsOf( step );

        if( step.contains( "cells" ) )
        {
            for( json& cell : step["cells"] )
                pinsOf( cell );
        }

        reply = json::parse( SymPinTable( aLib, step.dump() ) );

        for( const json& op : reply.value( "ops", json::array() ) )
            ops.push_back( op );

        json heard = { { "op", step["op"] }, { "ok", reply["ok"] } };

        for( const char* key : { "error", "message", "count", "numbers", "duplicates", "columns", "csv" } )
        {
            if( reply.contains( key ) )
                heard[key] = reply[key];
        }

        if( reply.contains( "rows" ) )
        {
            table = reply;
            heard["rows"] = json::array();

            for( const json& row : reply["rows"] )
                heard["rows"].push_back( row["cells"] );
        }

        said.push_back( heard );
    }

    aRow["table"] = said;
    json result = { { "ok", reply.value( "ok", false ) }, { "ops", ops } };

    if( reply.contains( "error" ) )
        result["error"] = reply["error"];

    return result;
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
    std::map<std::string, CANVAS>            canvases;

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
        else if( what == "show" )
        {
            CANVAS& canvas = canvases[by];

            if( !canvas.viewer )
                canvas.viewer = SymViewerCreate( me, 800, 600, 0 );

            canvas.symbol = symbolNamed( me, step["symbol"] );
            result = { { "ok", SymViewerShow( canvas.viewer, canvas.symbol, step.value( "unit", 1 ), step.value( "bodyStyle", 1 ) ) },
                       { "ops", json::array() } };
        }
        else if( what == "tool" )
        {
            result = runTools( me, canvases[by], step, row );
        }
        else if( what == "pinTable" )
        {
            result = runPinTable( me, canvases[by], step, row );
        }
        else if( what == "properties" )
        {
            result = runProperties( me, step, row );
        }
        else
        {
            json edit = step;
            edit["op"] = what;

            if( step.contains( "symbol" ) )
                edit["kiid"] = symbolNamed( me, step["symbol"] );

            if( step.contains( "parent" ) )
                edit["parent"] = symbolNamed( me, step["parent"] );

            if( edit.value( "text", "" ) == "$copied" )
                edit["text"] = canvases[by].copied;

            result = json::parse( SymLibEdit( me, edit.dump() ) );
            canvases[by].copied = result.value( "text", canvases[by].copied );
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
