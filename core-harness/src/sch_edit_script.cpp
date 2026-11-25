/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb: scripted collaborative schematic edits (sch_edit_script.h).
 */

#include "sch_edit_script.h"
#include "sch_collab.h"
#include "sch_drawing.h"
#include "sch_properties.h"
#include "sch_selection.h"
#include "sch_symbols.h"
#include "sch_viewer.h"

#include <kiid.h>

#include <nlohmann/json.hpp>

#include <cmath>
#include <cstdlib>
#include <fstream>
#include <map>
#include <sstream>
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


/// Show the sheet that holds the item (the first sheet showing its file), zoomed in on it; the item
/// ({"kiid", "x", "y", "bbox", ...}) or null.
json showItem( int aCopy, int aViewer, const std::string& kiid )
{
    json        items = json::parse( KICADWEB::SchListItems( aCopy, "", 0 ) );
    json        item;

    for( const json& i : items )
    {
        if( i.value( "kiid", "" ) == kiid )
            item = i;
    }

    if( item.is_null() )
        return json();

    for( const json& sheet : json::parse( KICADWEB::SchSheets( aCopy ) ) )
    {
        if( sheet.value( "file", "" ) == item.value( "parent", "" ) )
        {
            KICADWEB::SchViewerShowSheet( aViewer, sheet.value( "path", "" ) );
            break;
        }
    }

    // Zoomed in on the item (1 mil a pixel), as a user editing it would be: the tools snap to
    // nearby connection points within a range in pixels, which at a whole-sheet zoom covers
    // the script's 100 mil steps
    const double nmPerPixel = 25400;
    KICADWEB::SchViewerSetViewport( aViewer, item["x"].get<double>() - 800 * nmPerPixel,
                                    item["y"].get<double>() - 500 * nmPerPixel, nmPerPixel );
    return item;
}


/// Show the item's sheet, select the item with the selection tool and return the point to act at
/// (the item's position) and the selection, or null.
json showAndSelect( int aCopy, int aViewer, const json& aKiids )
{
    if( !aKiids.is_array() || aKiids.empty() )
        return json();

    json item = showItem( aCopy, aViewer, aKiids[0].get<std::string>() );

    if( item.is_null() )
        return json();

    json sel = json::parse( KICADWEB::SchSelectionSet( aCopy, aKiids.dump() ) );

    if( !sel.value( "ok", false ) || sel["selection"].empty() )
        return json();

    return { { "x", item["x"] }, { "y", item["y"] }, { "selection", sel["selection"] } };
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

/// A library of the pinned set (KICAD_WEB_SYMLIB: scripts/symlib/'s bundle) written once as a
/// .kicad_symdir under KICAD_WEB_SYMLIB_ROOT, as the browser's Worker writes it into its filesystem.
std::string symlibPath( const std::string& aLib, std::string* aError )
{
    static std::map<std::string, std::string> written;

    if( written.count( aLib ) )
        return written[aLib];

    const char* bundles = std::getenv( "KICAD_WEB_SYMLIB" );
    const char* root = std::getenv( "KICAD_WEB_SYMLIB_ROOT" );

    if( !bundles || !root )
    {
        *aError = "KICAD_WEB_SYMLIB and KICAD_WEB_SYMLIB_ROOT name the symbol libraries";
        return "";
    }

    std::ifstream     in( std::string( bundles ) + "/libs/" + aLib + ".json", std::ios::binary );
    std::stringstream text;
    text << in.rdbuf();
    std::string path = KICADWEB::SchWriteSymbolLibrary( root, aLib, text.str() );

    if( path.empty() )
        *aError = "could not write library " + aLib;
    else
        written[aLib] = path;

    return path;
}


/// The "draw" step: a drawing tool on the picked item's sheet (see sch_edit_script.h).
json draw( int aCopy, int aViewer, const std::string& aKiid, const json& aStep )
{
    json item = showItem( aCopy, aViewer, aKiid );

    if( item.is_null() )
        return { { "ok", false }, { "error", "no item " + aKiid } };

    const double grid = 1270000;   // 50 mil
    double       x = item["x"].get<double>(), y = item["y"].get<double>();

    if( aStep.value( "at", "pos" ) == "mid" )
    {
        json b = item["bbox"];
        x = b[0].get<double>() + b[2].get<double>() / 2;
        y = b[1].get<double>() + b[3].get<double>() / 2;
    }

    x = std::round( x / grid ) * grid;
    y = std::round( y / grid ) * grid;

    std::vector<std::pair<double, double>> pts;

    for( const json& c : aStep.value( "clicks", json::array( { json::array( { 0, 0 } ) } ) ) )
        pts.emplace_back( x + c[0].get<double>(), y + c[1].get<double>() );

    std::string tool = aStep.value( "tool", "" );
    std::string end = aStep.value( "end", "click" );
    json        props = aStep.value( "props", json() );

    if( tool == "symbol" || tool == "power" )
    {
        // The chooser's pick: a symbol of the pinned libraries
        std::string error;
        std::string path = symlibPath( props.value( "lib", "" ), &error );

        if( path.empty() )
            return { { "ok", false }, { "error", error } };

        props["libPath"] = path;
    }

    json state = json::parse( KICADWEB::SchDrawTool( aCopy, tool ) );

    if( !state.value( "ok", false ) )
        return state;

    json r = json::parse( KICADWEB::SchDrawBegin( aCopy, pts[0].first, pts[0].second, true,
                                                  props.is_null() ? "" : props.dump() ) );
    json log = json::array( { r } );

    // Every commit the step pushed (a placement of several units is a group per click): one group
    // for the server, as the edits arrive there one after another
    json allOps = json::array();
    auto collect = [&]( const json& aResult )
    {
        for( const json& op : aResult.value( "ops", json::array() ) )
            allOps.push_back( op );
    };
    collect( r );

    if( r.value( "needProps", false ) || !r.value( "ok", false ) )
    {
        KICADWEB::SchDrawTool( aCopy, "" );
        return { { "ok", false }, { "error", "could not start: " + r.dump() } };
    }

    for( const json& tr : aStep.value( "transform", json::array() ) )
    {
        bool rotate = tr[0].get<std::string>() == "rotate";
        log.push_back( json::parse( KICADWEB::SchDrawTransform( aCopy, rotate, tr[1].get<bool>() ) ) );
    }

    bool twoClick = r.value( "placing", false );
    bool lines = r.value( "drawing", false );

    for( size_t i = 1; i < pts.size() || ( twoClick && i == 1 ); ++i )
    {
        auto [px, py] = i < pts.size() ? pts[i] : pts[0];
        bool last = i + 1 >= pts.size();

        // Halfway there, then there, as a pointer moves
        auto [qx, qy] = pts[i - 1];
        KICADWEB::SchDrawMotion( aCopy, ( px + qx ) / 2, ( py + qy ) / 2, true );
        KICADWEB::SchDrawMotion( aCopy, px, py, true );

        if( lines && last && end == "finish" )
            break;

        r = json::parse( KICADWEB::SchDrawClick( aCopy, px, py, true, false ) );
        log.push_back( r );
        collect( r );

        if( lines && last && end == "double" && r.value( "drawing", false ) )
        {
            r = json::parse( KICADWEB::SchDrawClick( aCopy, px, py, true, true ) );
            log.push_back( r );
            collect( r );
        }
    }

    if( lines && end == "finish" )
    {
        r = json::parse( KICADWEB::SchDrawFinish( aCopy ) );
        log.push_back( r );
        collect( r );
    }

    bool stillDrawing = r.value( "drawing", false ) || r.value( "placing", false );
    KICADWEB::SchDrawTool( aCopy, "" );

    json out = { { "ok", !stillDrawing && r.value( "ok", false ) }, { "ops", allOps }, { "draw", log } };

    if( stillDrawing )
        out["error"] = "the drawing did not end";

    return out;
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

    // Each client's canvas (eeschema's tools draw into its view and act on the sheet it shows)
    std::map<std::string, int> viewers = { { "a", SchViewerCreate( aA, 1600, 1000, 0 ) },
                                           { "b", SchViewerCreate( aB, 1600, 1000, 0 ) } };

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

        // eeschema's tools act on the sheet shown and the selection: show the item's sheet, select it
        // and put the pointer on it, as a user would
        json at;

        if( what == "drag" || what == "move" || what == "delete" || what == "rotate" || what == "mirror" )
        {
            stage = "select";
            at = showAndSelect( me, viewers[by], ids );

            if( at.is_null() )
            {
                out["ok"] = false;
                out["error"] = "could not select " + ids.dump();
                ok = false;
                steps.push_back( out );
                return;
            }

            out["selection"] = at["selection"];
        }

        double x = at.is_object() ? at["x"].get<double>() : 0.0;
        double y = at.is_object() ? at["y"].get<double>() : 0.0;

        if( what == "drag" || what == "move" )
        {
            stage = "moveBegin";
            result = json::parse( SchMoveBegin( me, what == "drag", x, y ) );

            if( result.value( "ok", false ) )
            {
                // Two intermediate steps, as a pointer would, then the drop; R pressed halfway
                double dx = step.value( "dx", 0.0 ), dy = step.value( "dy", 0.0 );
                SchMoveTo( me, x + dx / 2, y + dy / 2, true );

                for( int i = 0; i < step.value( "rotate", 0 ); ++i )
                {
                    json r = json::parse( SchEditRotate( me, false, x + dx / 2, y + dy / 2 ) );

                    if( !r.value( "moving", false ) )
                        out["rotateError"] = "rotate during the move did not keep moving";
                }

                SchMoveTo( me, x + dx, y + dy, true );
                stage = "moveEnd";
                result = json::parse( SchMoveEnd( me ) );
            }
        }
        else if( what == "delete" )
        {
            stage = "delete";
            result = json::parse( SchEditDeleteSelection( me, x, y ) );
        }
        else if( what == "rotate" )
        {
            stage = "rotate";
            result = json::parse( SchEditRotate( me, step.value( "clockwise", false ), x, y ) );
        }
        else if( what == "mirror" )
        {
            stage = "mirror";
            result = json::parse( SchEditMirror( me, step.value( "vertical", false ), x, y ) );
        }
        else if( what == "draw" )
        {
            stage = "draw";
            result = draw( me, viewers[by], kiid, step );
        }
        else if( what == "clicks" )
        {
            // eeschema's selection tool on a grid of clicks over every sheet (native and wasm must
            // take the same items): no edit, nothing for the server
            stage = "clicks";
            json clicks = json::array();
            int  n = step.value( "grid", 12 );

            for( const json& sheet : json::parse( SchSheets( me ) ) )
            {
                SchViewerShowSheet( viewers[by], sheet.value( "path", "" ) );
                json   pm = sheet["pageMils"];
                double w = pm[0].get<double>() * 25400, h = pm[1].get<double>() * 25400;

                for( int iy = 0; iy < n; ++iy )
                {
                    for( int ix = 0; ix < n; ++ix )
                    {
                        double cx = w * ( ix + 0.5 ) / n, cy = h * ( iy + 0.5 ) / n;
                        json   r = json::parse( SchSelectionClick( me, cx, cy, 0 ) );
                        clicks.push_back( { r["selection"], r.contains( "pending" ) ? r["pending"]["candidates"].size() : 0 } );
                    }
                }
            }

            SchSelectionCancel( me );
            out["ok"] = true;
            out["clicks"] = clicks;
            out["converged"] = true;
            steps.push_back( out );
            return;
        }
        else if( what == "set" )
        {
            stage = "set";
            result = json::parse( SchEditSetProps( me, kiid, step.value( "values", json::object() ).dump() ) );
        }
        else if( what == "field" )
        {
            stage = "field";
            result = json::parse( SchEditSetField( me, kiid, step.value( "values", json::object() ).dump() ) );

            // The inspector's list for the item, compared native vs wasm
            out["properties"] = json::parse( SchItemProperties( me, kiid ) );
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

    for( const auto& [name, v] : viewers )
        SchViewerFree( v );

    return json{ { "ok", ok }, { "steps", steps } }.dump();
}
