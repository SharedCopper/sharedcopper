/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: scripted collaborative edits of a footprint library (fp_edit_script.h).
 */

#include "fp_edit_script.h"
#include "base64.h"
#include "basics.h"
#include "collab.h"
#include "fp_library.h"
#include "fp_pads.h"
#include "fp_properties.h"
#include "item_properties.h"
#include "library_script.h"
#include "pcb_drawing.h"
#include "point_edit.h"
#include "sch_collab.h"
#include "selection.h"
#include "viewer.h"
#include "zones.h"

#include <kiid.h>

#include <wx/string.h>

#include <algorithm>
#include <map>
#include <set>

using json = nlohmann::json;
using namespace SHAREDCOPPER;

namespace
{

/// What a client has on its canvas, and on its clipboard
struct CANVAS
{
    int         viewer = 0;
    std::string copied;
};


std::string footprintNamed( int aLib, const std::string& aName )
{
    for( const json& f : json::parse( FpLibFootprints( aLib ) ) )
    {
        if( f["name"] == aName )
            return f["kiid"];
    }

    return "";
}


/// The items a step names: {"footprint", "class", "ref"?}
std::vector<std::string> itemsNamed( int aLib, const json& aStep )
{
    const std::string        footprint = footprintNamed( aLib, aStep.value( "footprint", "" ) );
    const std::string        cls = aStep.value( "class", "" ), ref = aStep.value( "ref", "" );
    std::vector<std::string> found;

    for( const json& item : json::parse( FpLibItems( aLib ) ) )
    {
        if( item["class"] == cls && ( cls == "FOOTPRINT" ? item["kiid"] == footprint : item["parent"] == footprint )
            && ( ref.empty() || item.value( "ref", "" ) == ref ) )
        {
            found.push_back( item["kiid"] );
        }
    }

    return found;
}


/// What a "has" of @a aIs is compared with: of the fields, only the ones it names, and what it says of them
json fieldsLike( const json& aIs, const json& aHas )
{
    json some = json::object();

    for( const auto& [name, props] : aHas.items() )
    {
        some[name] = nullptr;

        for( const json& field : aIs )
        {
            if( field["name"] != name )
                continue;

            some[name] = json::object();

            for( const auto& [prop, unused] : props.items() )
                some[name][prop] = field[prop];
        }
    }

    return some;
}


/// Footprint Properties, the Footprint Checker and Cleanup Graphics on the footprint shown (fp_properties.h): "op" and
/// "with" (its other keys, a field by its name). "has": the properties it has then; "finds": the codes among what the
/// checker or the cleanup lists ([]: it lists nothing).
json properties( int aLib, const json& aStep )
{
    auto ask = [&]( const std::string& aOp, json aRequest )
    {
        aRequest["op"] = aOp;
        aRequest["kiid"] = FpLibShown( aLib );
        return json::parse( FpProperties( aLib, aRequest.dump() ) );
    };

    const json before = ask( "get", json::object() );
    json       request = aStep.value( "with", json::object() );

    auto kiidOf = [&]( const json& aName ) -> json
    {
        for( const json& field : before.value( "fields", json::array() ) )
        {
            if( field["name"] == aName )
                return field["kiid"];
        }

        return "no such field";
    };

    if( request.contains( "changes" ) )
    {
        for( const char* key : { "fields", "removedFields" } )
        {
            if( !request["changes"].contains( key ) )
                continue;

            for( json& field : request["changes"][key] )
            {
                if( field.is_string() )
                    field = kiidOf( field );
                else if( field.contains( "of" ) )
                    field["kiid"] = kiidOf( field["of"] );
            }
        }
    }

    json result = ask( aStep.value( "op", "" ), request );

    if( !result.contains( "ops" ) )
        result["ops"] = json::array();

    if( result["ok"] && aStep.contains( "finds" ) )
    {
        std::set<std::string> codes;

        for( const char* key : { "violations", "items" } )
        {
            for( const json& found : result.value( key, json::array() ) )
                codes.insert( found["code"].get<std::string>() );
        }

        bool as = codes.empty() == aStep["finds"].empty();

        for( const json& code : aStep["finds"] )
            as &= codes.contains( code );

        if( !as )
            return { { "ok", false }, { "error", "it finds " + json( codes ).dump() } };
    }

    if( result["ok"] && aStep.contains( "has" ) )
    {
        const json after = ask( "get", json::object() );

        for( const auto& [key, value] : aStep["has"].items() )
        {
            const json is = key == "fields" ? fieldsLike( after[key], value ) : after[key];

            if( is != value )
                return { { "ok", false }, { "error", key + " is " + is.dump() } };
        }
    }

    return result;
}


/// What the last "place" step placed
std::string g_placed;

/// The copper layer of the pad "padShapes" was last about
int g_padLayer = 0;


/// The items a step is about, on the footprint shown: "items": [[class, ref ("" for all)], ...], or "placed", as KIIDs
json shownItems( int aLib, const json& aStep )
{
    if( aStep["items"] == "placed" )
        return json::array( { g_placed } );

    const std::string shown = FpLibShown( aLib );
    json              found = json::array();

    for( const json& named : aStep["items"] )
    {
        const std::string cls = named[0], ref = named[1];

        for( const json& item : json::parse( FpLibItems( aLib ) ) )
        {
            if( item["parent"] == shown && item["class"] == cls
                && ( ref.empty() || item.value( "ref", "" ) == ref ) )
            {
                found.push_back( item["kiid"] );
            }
        }
    }

    return found;
}


/// EditDragBegin() to EditDragEnd() (or to a cancel, "cancel"), turned and flipped on the way
json moved( int aLib, const json& aStep )
{
    const int    board = FpLibBoard( aLib );
    const double dx = aStep.value( "dx", 0 ), dy = aStep.value( "dy", 0 );
    json         result = json::parse( EditDragBegin( board, shownItems( aLib, aStep ).dump() ) );

    if( !result["ok"] )
        return result;

    EditDragMove( board, dx / 2, dy / 2 );

    if( aStep.contains( "turn" ) )
        EditDragRotate( board, aStep["turn"], dx / 2, dy / 2 );

    if( aStep.value( "flip", false ) )
        EditDragFlip( board, dx / 2, dy / 2 );

    EditDragMove( board, dx, dy );

    if( aStep.value( "cancel", false ) )
    {
        EditDragCancel( board );
        return { { "ok", true }, { "ops", json::array() } };
    }

    return json::parse( EditDragEnd( board ) );
}


/// The first handle of the selected "items", dragged by "dx", "dy"
json handleDragged( int aLib, const json& aStep, json& aRow )
{
    const int board = FpLibBoard( aLib );
    SelectionSet( board, shownItems( aLib, aStep ).dump() );
    json state = json::parse( PointEditBegin( board ) );
    aRow["handles"] = state["points"].size();

    if( state["points"].empty() )
        return { { "ok", false }, { "error", "no handles" } };

    const double x = state["points"][0][0], y = state["points"][0][1];
    const double dx = aStep["dx"], dy = aStep["dy"];
    json         ops = json::array();

    for( const auto& [type, part] : std::vector<std::pair<std::string, double>>{
                 { "motion", 0 }, { "down", 0 }, { "drag", 0.5 }, { "drag", 1 }, { "up", 1 } } )
    {
        state = json::parse( PointEditEvent(
                board, json{ { "type", type }, { "x", x + dx * part }, { "y", y + dy * part } }.dump() ) );

        if( !state["ok"] )
            return state;

        for( const json& op : state.value( "ops", json::array() ) )
            ops.push_back( op );
    }

    SelectionSet( board, "[]" );
    PointEditBegin( board );
    return { { "ok", true }, { "ops", ops } };
}


/// Add Pad with a click at "at": what the click committed
json placed( int aLib, const json& aStep, json& aRow )
{
    const int board = FpLibBoard( aLib );
    json      reply = json::parse( PcbDrawTool( board, json{ { "tool", aStep["tool"] } }.dump() ) );
    json      pointer = { { "x", aStep["at"][0] }, { "y", aStep["at"][1] }, { "mods", aStep.value( "mods", 0 ) } };

    if( !reply["ok"] )
        return reply;

    pointer["type"] = "motion";
    PcbDrawEvent( board, pointer.dump() );

    for( const json& action : aStep.value( "actions", json::array() ) )
        PcbDrawEvent( board, json{ { "type", "action" }, { "action", action } }.dump() );

    aRow["preview"] = json::parse( PcbDrawState( board ) )["preview"]["pad"];
    pointer["type"] = "click";
    reply = json::parse( PcbDrawEvent( board, pointer.dump() ) );
    PcbDrawEvent( board, R"({"type": "action", "action": "cancel"})" );

    for( const json& op : reply.value( "ops", json::array() ) )
        g_placed = op["kiid"];

    return { { "ok", reply["ok"] }, { "ops", reply.value( "ops", json::array() ) } };
}


/**
 * A drawing tool from start to end: "tool", on "layer" (its id, or "pad": the pad's that is edited as shapes), "events": [["click" | "double", x, y] (after a motion
 * there) | ["action", name] | ["dialog", controls to change] | ["image", base64]]. All it committed is one edit here.
 */
json drawn( int aLib, const json& aStep, json& aRow )
{
    const int board = FpLibBoard( aLib );
    json      ops = json::array(), dialog, reply;

    if( aStep.contains( "layer" ) )
        PcbDrawLayer( board, aStep["layer"] == "pad" ? g_padLayer : aStep["layer"].get<int>() );

    auto take = [&]( const std::string& aReply )
    {
        reply = json::parse( aReply );
        dialog = reply.value( "dialog", json() );

        for( const json& op : reply.value( "ops", json::array() ) )
            ops.push_back( op );

        return reply.value( "ok", false );
    };

    if( !take( PcbDrawTool( board, json{ { "tool", aStep["tool"] } }.dump() ) ) )
        return reply;

    for( const json& event : aStep["events"] )
    {
        const std::string type = event[0];
        bool              ok = true;

        if( type == "action" )
        {
            ok = take( PcbDrawEvent( board, json{ { "type", type }, { "action", event[1] } }.dump() ) );
        }
        else if( type == "image" )
        {
            ok = take( PcbDrawEvent( board, json{ { "type", type }, { "data", event[1] }, { "name", "a.png" } }.dump() ) );
        }
        else if( type == "dialog" )
        {
            json controls = dialog.value( "controls", json::object() );
            controls.update( event[1] );
            ok = take( PcbDrawDialog( board, json{ { "ok", true }, { "controls", controls } }.dump() ) );
        }
        else
        {
            json pointer = { { "type", "motion" }, { "x", event[1] }, { "y", event[2] }, { "mods", 1 } };
            ok = take( PcbDrawEvent( board, pointer.dump() ) );
            pointer["type"] = type;
            ok = ok && take( PcbDrawEvent( board, pointer.dump() ) );
        }

        if( !ok )
            return { { "ok", false }, { "error", type + ": " + reply.value( "error", "" ) } };
    }

    if( aStep.value( "ends", false ) != ( reply.value( "tool", "" ) == "" ) )
        return { { "ok", false }, { "error", "the tool in use is '" + reply.value( "tool", "" ) + "'" } };

    take( PcbDrawTool( board, R"({"tool": ""})" ) );

    // (an item a later part of the tool changed again is one op)
    std::set<std::string> kiids;
    aRow["classes"] = json::array();

    for( const json& op : ops )
        kiids.insert( op["kiid"] );

    for( const json& item : json::parse( FpLibItems( aLib ) ) )
    {
        if( kiids.count( item["kiid"] ) )
            aRow["classes"].push_back( item["class"] );
    }

    return { { "ok", true }, { "ops", ops } };
}


/// A rule area: "outline" drawn click by click, with "settings"; or "ref"'s zone gets "settings"
json ruleArea( int aLib, const json& aStep )
{
    const int   board = FpLibBoard( aLib );
    const json& settings = aStep["settings"];

    if( aStep.contains( "ref" ) )
    {
        const json zones = json::array( { json::array( { "ZONE", aStep["ref"] } ) } );
        const json kiid = shownItems( aLib, json{ { "items", zones } } ).at( 0 );
        return json::parse( ZoneSetSettings( board, kiid.get<std::string>(), settings.dump(), false ) );
    }

    json reply;

    for( const json& p : aStep["outline"] )
    {
        reply = json::parse( &p == &aStep["outline"].front() ? ZoneDrawBegin( board, p[0], p[1], settings.dump() )
                                                              : ZoneDrawClick( board, p[0], p[1], 0 ) );

        if( !reply.value( "ok", false ) )
            return reply;
    }

    return json::parse( ZoneDrawFinish( board ) );
}


/// Edit Pad as Graphic Shapes: "ref"'s pad begins it, no "ref" ends it
json padShapes( int aLib, const json& aStep, json& aRow )
{
    json request = json::object();

    if( aStep.contains( "ref" ) )
    {
        const json pads = json::array( { json::array( { "PAD", aStep["ref"] } ) } );
        request["kiid"] = shownItems( aLib, json{ { "items", pads } } ).at( 0 );
    }

    json result = json::parse( FpEditPadShapes( aLib, request.dump() ) );
    aRow["editing"] = !FpEditedPad( aLib ).empty();
    g_padLayer = result.value( "layer", g_padLayer );
    return result;
}


/// Copy (or duplicate, "mode") "items", and paste them at "at", dropped at "to" (or taken away again, "cancel")
json pasted( int aLib, const json& aStep, json& aRow )
{
    const int    board = FpLibBoard( aLib );
    const double x = aStep["at"][0], y = aStep["at"][1];
    const json   copied = json::parse( EditCopy( board, shownItems( aLib, aStep ).dump() ) );

    if( !copied["ok"] )
        return copied;

    json begun = json::parse( EditPasteDrag( board, copied["text"], x, y, aStep.value( "mode", "" ) ) );

    if( !begun["ok"] )
        return begun;

    aRow["pasted"] = begun["kiids"].size();
    EditDragMove( board, aStep["to"][0].get<double>() - x, aStep["to"][1].get<double>() - y );

    if( aStep.value( "cancel", false ) )
    {
        EditDragCancel( board );
        return { { "ok", true }, { "ops", json::array() } };
    }

    json result = json::parse( EditDragEnd( board ) );
    aRow["numbers"] = json::array();

    for( const json& item : json::parse( FpLibItems( aLib ) ) )
    {
        for( const json& op : result["ops"] )
        {
            if( item["class"] == "PAD" && item["kiid"] == op["kiid"] )
                aRow["numbers"].push_back( item.value( "ref", "" ) );
        }
    }

    const std::set<std::string> distinct = aRow["numbers"];

    if( aStep.value( "mode", "" ) == "increment" && distinct.size() != aRow["numbers"].size() )
        return { { "ok", false }, { "error", "two pads with one new number" } };

    return result;
}


json padTable( int aLib, const json& aStep, json& aRow )
{
    json ops = json::array(), said = json::array();
    json reply, table;

    auto padsOf = [&]( json& aWhere )
    {
        if( !aWhere.contains( "of" ) )
            return;

        const json of = aWhere["of"].is_array() ? aWhere["of"] : json::array( { aWhere["of"] } );
        aWhere["pads"] = json::array();

        for( size_t i = 0; i < table["rows"].size(); ++i )
        {
            const json& row = table["rows"][i];

            for( const json& number : of )
            {
                if( row["cells"][0] == number || ( number == "last" && i + 1 == table["rows"].size() ) )
                    aWhere["pads"].insert( aWhere["pads"].end(), row["pads"].begin(), row["pads"].end() );
            }
        }
    };

    for( json step : aStep["steps"] )
    {
        if( step["op"] == "open" )
            step["kiid"] = FpLibShown( aLib );

        padsOf( step );

        if( step.contains( "cells" ) )
        {
            for( json& cell : step["cells"] )
                padsOf( cell );
        }

        if( step.value( "text", "" ) == "$csv" )
            step["text"] = said.back()["csv"];

        reply = json::parse( FpPadTable( aLib, step.dump() ) );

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


json renumbered( int aLib, const json& aStep, json& aRow )
{
    const json along = json::parse( FpPadsAlong( aLib, aStep.dump() ) );
    json       numbers = json::array();
    int        next = aStep.value( "start", 1 );

    if( !along["ok"] )
        return along;

    for( const json& pad : along["pads"] )
    {
        numbers.push_back( { pad["kiid"], aStep.value( "prefix", "" ) + std::to_string( next ) } );
        next += aStep.value( "step", 1 );
    }

    aRow["along"] = numbers.size();
    return json::parse( FpRenumberPads( aLib, numbers.dump() ) );
}


json stateOf( int aLib, const std::string& aKiid )
{
    return json::parse( FpLibStateOf( aLib, aKiid ) );
}


json applied( int aLib, const json& aOps )
{
    return json::parse( FpLibApply( aLib, aOps.dump(), true ) );
}


json replaceIn( int aLib, const json& aStep )
{
    const std::string from = aStep.value( "from", "" ), to = aStep.value( "to", "" );

    for( const std::string& kiid : itemsNamed( aLib, aStep ) )
    {
        std::string text = SHAREDCOPPER::Base64Decode( stateOf( aLib, kiid )["state"] );
        size_t      at = text.find( from );

        if( at == std::string::npos )
            continue;

        text.replace( at, from.size(), to );
        return applied( aLib, { { { "kind", "modify" }, { "kiid", kiid }, { "state", SHAREDCOPPER::Base64Encode( text ) } } } );
    }

    return { { "ok", false }, { "error", "no such item with \"" + from + "\"" } };
}


/// A new group of the footprint's pads, as an op of the page's would add it
json groupPads( int aLib, const json& aStep )
{
    json        step = aStep;
    std::string stands, members;
    step["class"] = "PAD";

    for( const std::string& kiid : itemsNamed( aLib, step ) )
    {
        stands += " (point (at 0 0) (size 1) (layer \"F.Fab\") (uuid \"" + kiid + "\"))";
        members += " \"" + kiid + "\"";
    }

    const std::string id( KIID().AsString().utf8_str() );
    const std::string text = "(footprint \"S\" (version 20261031) (generator \"pcbnew\") (layer \"F.Cu\")" + stands
                             + " (group \"" + aStep.value( "name", "" ) + "\" (uuid \"" + id + "\") (members" + members + ")))";
    return applied( aLib, { { { "kind", "add" },
                              { "kiid", id },
                              { "parent", footprintNamed( aLib, aStep["footprint"] ) },
                              { "state", SHAREDCOPPER::Base64Encode( text ) } } } );
}


/// The ops that make the live document the other one (server/src/library-session.ts planLibrary())
json opsTo( int aLive, int aTarget )
{
    std::map<std::string, json> live, target;
    json                        ops = json::array();

    for( const auto& [lib, rows] : { std::pair( aLive, &live ), std::pair( aTarget, &target ) } )
    {
        for( const json& item : json::parse( FpLibItems( lib ) ) )
            ( *rows )[item["kiid"]] = stateOf( lib, item["kiid"] );
    }

    for( const auto& [kiid, state] : live )
    {
        // (an item goes with its footprint)
        if( !target.count( kiid ) && ( state["parent"] == "" || target.count( state["parent"] ) ) )
            ops.push_back( { { "kind", "remove" }, { "kiid", kiid } } );
    }

    for( const auto& [kiid, state] : target )
    {
        if( !live.count( kiid ) )
        {
            if( state["parent"] != "" && !live.count( state["parent"] ) )
                continue;

            json op = { { "kind", "add" }, { "kiid", kiid }, { "parent", state["parent"] }, { "state", state["state"] } };

            if( state.contains( "files" ) )
                op["files"] = state["files"];

            ops.push_back( op );
        }
        else if( live[kiid]["fp"] != state["fp"] )
        {
            ops.push_back( { { "kind", "modify" }, { "kiid", kiid }, { "state", state["state"] } } );
        }
    }

    return ops;
}


json reload( int aLib, const json& aStep, json& aRow )
{
    json files = json::parse( FpLibExport( aLib, "", "" ) )["files"];
    json changes = aStep.value( "files", json::object() );

    for( const auto& [file, change] : changes.items() )
    {
        if( change.is_null() )
        {
            files.erase( file );
            continue;
        }

        std::string text = files.value( file, "" );

        for( const json& pair : change )
        {
            const std::string from = pair[0], to = pair[1];
            const size_t      at = text.find( from );

            if( at == std::string::npos )
                return { { "ok", false }, { "error", file + " has no \"" + from + "\"" } };

            text.replace( at, from.size(), to );
        }

        files[file] = text;
    }

    // A file with another name
    json renames = aStep.value( "rename", json::object() );

    for( const auto& [file, to] : renames.items() )
    {
        files[to.get<std::string>()] = files[file];
        files.erase( file );
    }

    const int target = FpLibLoadLike( aLib, json{ { "files", files } }.dump() );

    if( !target )
        return { { "ok", false }, { "error", FpLibError() } };

    const json ops = opsTo( aLib, target );
    json       result = ops.empty() ? json{ { "ok", true }, { "ops", json::array() } } : applied( aLib, ops );
    aRow["planned"] = ops.size();

    if( result["ok"] && FpLibFingerprints( target ) != FpLibFingerprints( aLib ) )
        result = { { "ok", false }, { "error", "the document isn't the files" } };
    else if( aStep.contains( "ops" ) && aStep["ops"] != ops.size() )
        result = { { "ok", false }, { "error", std::to_string( ops.size() ) + " ops" } };

    FpLibFree( target );
    return result;
}

} // namespace


std::string SHAREDCOPPER::RunFpEditScript( const std::string& aLibraryJson, const std::string& aScriptJson )
{
    const LIBRARY_CALLS calls = { FpLibLoad, FpLibError, FpLibFree, FpLibSave, FpLibFingerprints, FpLibFidelity,
                                  FpLibApply, FpLibStateOf };
    std::map<std::string, CANVAS> canvases;

    auto run = [&]( int me, const std::string& by, const json& step, json& row ) -> json
    {
        const std::string what = step.value( "do", "" );
        CANVAS&           canvas = canvases[by];
        json              result;

        if( what == "replace" )
        {
            result = replaceIn( me, step );
        }
        else if( what == "remove" )
        {
            const std::vector<std::string> items = itemsNamed( me, step );
            result = items.empty() ? json{ { "ok", false }, { "error", "no such item" } }
                                   : applied( me, { { { "kind", "remove" }, { "kiid", items.front() } } } );
        }
        else if( what == "group" )
        {
            result = groupPads( me, step );
        }
        else if( what == "move" )
        {
            result = moved( me, step );
        }
        else if( what == "turn" )
        {
            result = json::parse( EditRotate( FpLibBoard( me ), shownItems( me, step ).dump(), step["angle"] ) );
        }
        else if( what == "flip" )
        {
            result = json::parse( EditFlip( FpLibBoard( me ), shownItems( me, step ).dump() ) );
        }
        else if( what == "set" )
        {
            result = json::parse( BoardSetItemProperties(
                    FpLibBoard( me ), json{ { "kiids", shownItems( me, step ) }, { "values", step["values"] } }.dump() ) );
        }
        else if( what == "handle" )
        {
            result = handleDragged( me, step, row );
        }
        else if( what == "erase" )
        {
            result = json::parse( EditDelete( FpLibBoard( me ), shownItems( me, step ).dump() ) );
        }
        else if( what == "pasteItems" )
        {
            result = pasted( me, step, row );
        }
        else if( what == "place" )
        {
            result = placed( me, step, row );
        }
        else if( what == "draw" )
        {
            result = drawn( me, step, row );
        }
        else if( what == "ruleArea" )
        {
            result = ruleArea( me, step );
        }
        else if( what == "padShapes" )
        {
            result = padShapes( me, step, row );
        }
        else if( what == "properties" )
        {
            result = properties( me, step );
        }
        else if( what == "padTable" )
        {
            result = padTable( me, step, row );
        }
        else if( what == "renumber" )
        {
            result = renumbered( me, step, row );
        }
        else if( what == "reload" )
        {
            result = reload( me, step, row );
        }
        else if( what == "show" )
        {
            const int board = FpLibBoard( me );

            if( !canvas.viewer )
            {
                canvas.viewer = ViewerCreate( board, 400, 300 );
                ViewerSetGrid( canvas.viewer, 635000, 635000, 0, 0, true, true );
            }

            result = { { "ok", FpLibShow( me, footprintNamed( me, step.value( "footprint", "" ) ) ) },
                       { "ops", json::array() } };
        }
        else
        {
            json edit = step;
            edit["op"] = what;

            if( step.contains( "footprint" ) )
                edit["kiid"] = footprintNamed( me, step["footprint"] );

            if( edit.value( "text", "" ) == "$copied" )
                edit["text"] = canvas.copied;

            result = json::parse( FpLibEdit( me, edit.dump() ) );
            canvas.copied = result.value( "text", canvas.copied );
        }

        // Whether a pad is (still) being edited as shapes
        if( step.contains( "editing" ) && step["editing"] != !FpEditedPad( me ).empty() )
            result = { { "ok", false }, { "error", "a pad is edited, or none is" } };

        // An edit that says how many items it changes
        if( result["ok"]
            && ( ( step.contains( "changes" ) && step["changes"] != result["ops"].size() )
                 || step.value( "atLeast", size_t( 0 ) ) > result["ops"].size() ) )
            result = { { "ok", false }, { "error", std::to_string( result["ops"].size() ) + " ops" } };

        // Whoever shows a footprint keeps drawing it as others change it
        for( const auto& [client, shown] : canvases )
        {
            if( shown.viewer )
            {
                ViewerZoomFit( shown.viewer );
                ViewerRender( shown.viewer, true );
            }
        }

        return result;
    };

    auto finish = []( int aLib, json& aOut )
    {
        aOut["footprints"] = json::parse( FpLibFootprints( aLib ) );
        aOut["files"] = json::parse( FpLibExport( aLib, "", "" ) )["files"];
    };

    return RunLibraryScript( calls, aLibraryJson, aScriptJson, run, finish );
}
