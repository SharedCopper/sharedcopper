/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb: scripted collaborative schematic edits (sch_edit_script.h).
 */

#include "sch_edit_script.h"
#include "sch_collab.h"

#include <kiid.h>

#include <nlohmann/json.hpp>

#include <map>
#include <vector>

using json = nlohmann::json;

namespace
{

/// The server's plan for a client's captured ops (server/src/session.ts plan(), no concurrency).
json planned( const json& aOps )
{
    json out = json::array();

    for( const json& op : aOps )
    {
        const std::string kind = op.value( "kind", "" );

        if( kind == "remove" )
            out.push_back( { { "kind", "remove" }, { "kiid", op["kiid"] } } );
        else if( kind == "add" )
            out.push_back( { { "kind", "add" }, { "kiid", op["kiid"] }, { "parent", op["parent"] }, { "state", op["after"] } } );
        else
            out.push_back( { { "kind", "modify" }, { "kiid", op["kiid"] }, { "state", op["after"] } } );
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
        const bool        exists = KICADWEB::SchCollabStateOf( aCopy, kiid ) != "null";

        if( kind == "add" && exists )
            out.push_back( { { "kind", "remove" }, { "kiid", kiid } } );
        else if( kind == "remove" && !exists && op.contains( "before" ) )
            out.push_back( { { "kind", "add" }, { "kiid", kiid }, { "parent", op["parent"] }, { "state", op["before"] } } );
        else if( kind == "modify" && exists && op.contains( "before" ) )
        {
            if( op.value( "complete", false ) && op.contains( "props" ) && !op["props"].empty() )
                out.push_back( { { "kind", "props" }, { "kiid", kiid }, { "state", op["before"] }, { "props", op["props"] } } );
            else
                out.push_back( { { "kind", "modify" }, { "kiid", kiid }, { "state", op["before"] } } );
        }
    }

    return out;
}


std::string pick( int aCopy, const json& aPick )
{
    json items = json::parse( KICADWEB::SchListItems( aCopy, aPick.value( "file", "" ), 0 ) );
    std::string cls = aPick.value( "class", "" );
    int         want = aPick.value( "index", 0 );
    int         n = 0;

    for( const json& item : items )
    {
        if( item.value( "class", "" ) != cls )
            continue;

        if( n++ == want )
            return item.value( "kiid", "" );
    }

    return "";
}

} // namespace


void KICADWEB::SeedKiids( unsigned aSeed )
{
    KIID::SeedGenerator( aSeed );
}


std::string KICADWEB::RunSchEditScript( int aA, int aS, int aB, const std::string& aScriptJson )
{
    json script = json::parse( aScriptJson, nullptr, false );

    if( !script.is_object() || !script.contains( "steps" ) )
        return R"({"ok":false,"error":"bad script"})";

    std::map<std::string, int>                     copies = { { "a", aA }, { "b", aB } };
    std::map<std::string, std::vector<json>>       undo, redo;
    json                                           steps = json::array();
    bool                                           ok = true;

    std::string stage;

    auto runStep = [&]( const json& step )
    {
        stage = "start";
        const std::string by = step.value( "by", "a" );
        const std::string what = step.value( "do", "" );
        const int         me = copies[by];
        const int         other = by == "a" ? aB : aA;
        json              out = { { "by", by }, { "do", what } };
        json              ids = step.value( "kiids", json::array() );

        if( step.contains( "pick" ) )
        {
            stage = "pick";
            std::string kiid = pick( me, step["pick"] );

            if( kiid.empty() )
            {
                // The project has no such item: nothing to do (not a failure)
                out["skipped"] = true;
                steps.push_back( out );
                return;
            }

            ids = json::array( { kiid } );
            out["picked"] = kiid;
        }

        stage = "kiid";
        std::string kiid = step.contains( "kiid" ) ? step.value( "kiid", "" ) : ( ids.empty() ? "" : ids[0].get<std::string>() );
        json        result;

        if( what == "drag" )
        {
            stage = "dragBegin";
            result = json::parse( SchEditDragBegin( me, ids.dump() ) );

            if( result.value( "ok", false ) )
            {
                // Two intermediate steps, as a pointer would, then the end
                double dx = step.value( "dx", 0.0 ), dy = step.value( "dy", 0.0 );
                SchEditDragMove( me, dx / 2, dy / 2 );
                SchEditDragMove( me, dx, dy );
                stage = "dragEnd";
                result = json::parse( SchEditDragEnd( me ) );
            }
        }
        else if( what == "delete" )
        {
            stage = "delete";
            result = json::parse( SchEditDelete( me, ids.dump() ) );
        }
        else if( what == "set" )
        {
            stage = "set";
            result = json::parse( SchEditSetProps( me, kiid, step.value( "values", json::object() ).dump() ) );
        }
        else if( what == "undo" || what == "redo" )
        {
            std::vector<json>& from = what == "undo" ? undo[by] : redo[by];

            if( from.empty() )
            {
                result = { { "ok", false }, { "error", "nothing to " + what } };
            }
            else
            {
                json group = from.back();
                from.pop_back();
                result = json::parse( SchCollabApply( me, inverse( me, group ).dump(), true ) );
            }
        }
        else
        {
            result = { { "ok", false }, { "error", "unknown step " + what } };
        }

        out["ok"] = result.value( "ok", false );

        if( !out["ok"] )
        {
            out["error"] = result.value( "error", "" );
            ok = false;
            steps.push_back( out );
            return;
        }

        json ops = result["ops"];
        out["ops"] = ops;

        if( what == "undo" )
            redo[by].push_back( ops );
        else if( !ops.empty() )
        {
            undo[by].push_back( ops );

            if( what != "redo" )
                redo[by].clear();
        }

        // The server applies the group; the other client takes the server's canonical result
        stage = "server";
        json server = json::parse( SchCollabApply( aS, planned( ops ).dump(), true ) );
        out["serverOk"] = server.value( "ok", false );

        if( !out["serverOk"] )
        {
            out["serverError"] = server.value( "error", "" );
            ok = false;
        }
        else
        {
            out["canonical"] = server["ops"];
            stage = "peer";
            json peer = json::parse( SchCollabApply( other, planned( server["ops"] ).dump(), false ) );
            out["peerOk"] = peer.value( "ok", false );

            if( !out["peerOk"] )
            {
                out["peerError"] = peer.value( "error", "" );
                ok = false;
            }
        }

        stage = "fingerprints";
        json fa = json::parse( SchCollabFingerprints( aA ) );
        json fs = json::parse( SchCollabFingerprints( aS ) );
        json fb = json::parse( SchCollabFingerprints( aB ) );
        out["fingerprints"] = { { "a", fa }, { "s", fs }, { "b", fb } };
        out["converged"] = fa == fs && fs == fb;
        ok &= out["converged"].get<bool>();
        steps.push_back( out );
    };

    for( const json& step : script["steps"] )
    {
        try
        {
            runStep( step );
        }
        catch( const std::exception& e )
        {
            // A bug in this harness or in the core's JSON: recorded, and the run fails
            steps.push_back( { { "by", step.value( "by", "" ) }, { "do", step.value( "do", "" ) }, { "ok", false },
                               { "exception", stage + ": " + e.what() } } );
            ok = false;
        }
    }

    return json{ { "ok", ok }, { "steps", steps } }.dump();
}
