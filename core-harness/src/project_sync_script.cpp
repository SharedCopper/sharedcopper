/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: scripted Update PCB / Update Schematic from PCB on three copies (project_sync_script.h).
 */

#include "project_sync_script.h"
#include "autoroute.h"
#include "collab.h"
#include "constraint_steps.h"
#include "global_edit.h"
#include "item_properties.h"
#include "pad_properties.h"
#include "pcb_drawing.h"
#include "point_edit.h"
#include "selection.h"
#include "text_properties.h"
#include "dimension_properties.h"
#include "reference_image_properties.h"
#include "track_edit.h"
#include "cleanup_edit.h"
#include "pcb_drc.h"
#include "via_stitch.h"
#include "pcb_find.h"
#include "pcb_net_inspector.h"
#include "pcb_inspect.h"
#include "pcb_measure.h"
#include "viewer.h"
#include "zones.h"
#include "cvpcb.h"
#include "decoupling.h"
#include "footprints.h"
#include "harness.h"
#include "project_file.h"
#include "project_pieces.h"
#include "project_swap.h"
#include "project_sync.h"
#include "sch_collab.h"
#include "sch_setup.h"
#include "sch_edit_script.h"
#include "sch_fields_table.h"
#include "sch_properties.h"
#include "sch_viewer.h"
#include "swap_tags.h"

#include <board.h>
#include <board_design_settings.h>
#include <connectivity/connectivity_data.h>
#include <footprint.h>
#include <generators/pcb_via_stitch.h>
#include <netinfo.h>
#include <pad.h>
#include <pcb_track.h>
#include <pcbnew_settings.h>
#include <ratsnest/ratsnest_data.h>
#include <settings/settings_manager.h>
#include <zone.h>

#include <nlohmann/json.hpp>

#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <algorithm>
#include <cmath>
#include <map>
#include <set>
#include <sstream>
#include <stdexcept>
#include <vector>

using json = nlohmann::json;

namespace
{

std::string utf8Of( const wxString& aStr )
{
    return std::string( aStr.utf8_str() );
}


std::string fnv( const std::string& aText )
{
    uint64_t h = 1469598103934665603ULL;

    for( unsigned char c : aText )
    {
        h ^= c;
        h *= 1099511628211ULL;
    }

    char buf[17];
    std::snprintf( buf, sizeof( buf ), "%016llx", (unsigned long long) h );
    return buf;
}


/// The board as every copy saves it (tracks in reload order, KiCad patch 0023), hashed.
std::string boardFingerprint( int aBoard, std::string* aText = nullptr )
{
    BOARD*      board = SHAREDCOPPER::GetBoard( aBoard );
    std::string path = board->GetFileName().ToStdString( wxConvUTF8 ) + ".sync-save";
    wxString    err;

    if( !SHAREDCOPPER::UpgradeSave( aBoard, wxString::FromUTF8( path ), &err, true ) )
        return "save failed: " + err.ToStdString( wxConvUTF8 );

    std::ifstream      in( path, std::ios::binary );
    std::ostringstream ss;
    ss << in.rdbuf();
    in.close();
    std::remove( path.c_str() );

    if( aText )
        *aText = ss.str();

    return fnv( ss.str() );
}


/// Where two saves differ: the lines between their common head and tail (a few of each).
json lineDiff( const std::string& aA, const std::string& aB )
{
    auto split = []( const std::string& aText )
    {
        std::vector<std::string> v;
        std::istringstream       in( aText );

        for( std::string line; std::getline( in, line ); )
            v.push_back( line );

        return v;
    };

    std::vector<std::string> a = split( aA ), b = split( aB );
    size_t                   head = 0;

    while( head < a.size() && head < b.size() && a[head] == b[head] )
        head++;

    size_t tail = 0;

    while( tail < a.size() - head && tail < b.size() - head && a[a.size() - 1 - tail] == b[b.size() - 1 - tail] )
        tail++;

    json ja = json::array(), jb = json::array();

    for( size_t i = head; i < a.size() - tail && ja.size() < 12; i++ )
        ja.push_back( a[i] );

    for( size_t i = head; i < b.size() - tail && jb.size() < 12; i++ )
        jb.push_back( b[i] );

    json context = json::array();

    for( size_t i = head > 25 ? head - 25 : 0; i < head; i++ )
        context.push_back( a[i] );

    return { { "line", head + 1 }, { "context", context }, { "a", ja }, { "b", jb } };
}


/// The server's plan for a client's board ops (server/src/session.ts plan(), no concurrency).
json boardPlanned( const json& aOps )
{
    json out = json::array();

    for( const json& op : aOps )
    {
        const std::string kind = op.value( "kind", "" );

        if( kind == "remove" )
            out.push_back( { { "kind", "remove" }, { "kiid", op["kiid"] } } );
        else
            out.push_back( { { "kind", kind == "add" ? "add" : "modify" }, { "kiid", op["kiid"] }, { "state", op["after"] } } );
    }

    return out;
}


/// The same for schematic ops (they name their sheet file; sheets carry files).
json schPlanned( const json& aOps )
{
    json out = json::array();

    for( const json& op : aOps )
    {
        const std::string kind = op.value( "kind", "" );

        if( kind == "remove" )
        {
            out.push_back( { { "kind", "remove" }, { "kiid", op["kiid"] } } );
        }
        else if( kind == "add" )
        {
            json a = { { "kind", "add" }, { "kiid", op["kiid"] }, { "parent", op["parent"] }, { "state", op["after"] } };

            if( op.contains( "files" ) )
                a["files"] = op["files"];

            out.push_back( a );
        }
        else
        {
            out.push_back( { { "kind", "modify" }, { "kiid", op["kiid"] }, { "state", op["after"] } } );
        }
    }

    return out;
}


/// The server's plan for ops computed before @a aOthers, another client's group it has already applied
/// (server/src/session.ts plan()): an item both changed takes the op's own properties only
json boardMerged( const json& aOps, const json& aOthers )
{
    json planned = boardPlanned( aOps );

    for( size_t i = 0; i < aOps.size(); i++ )
    {
        const json& op = aOps[i];
        const bool  both = std::any_of( aOthers.begin(), aOthers.end(),
                                        [&]( const json& o ) { return o["kiid"] == op["kiid"]; } );

        if( both && op.value( "kind", "" ) == "modify" && op.value( "complete", false ) && !op["props"].empty() )
        {
            planned[i]["kind"] = "props";
            planned[i]["props"] = op["props"];
        }
    }

    return planned;
}


/// The inverse of a group against the copy as it is now (app/src/collab/session.ts inverse()).
json inverse( bool aSch, int aCopy, const json& aOps )
{
    json out = json::array();

    for( auto it = aOps.rbegin(); it != aOps.rend(); ++it )
    {
        const json&       op = *it;
        const std::string kind = op.value( "kind", "" );
        const std::string kiid = op.value( "kiid", "" );
        const bool        exists = ( aSch ? SHAREDCOPPER::SchCollabStateOf( aCopy, kiid )
                                          : SHAREDCOPPER::CollabStateOf( aCopy, kiid ) ) != "null";

        if( kind == "add" && exists )
        {
            out.push_back( { { "kind", "remove" }, { "kiid", kiid } } );
        }
        else if( kind == "remove" && !exists && op.contains( "before" ) )
        {
            json a = { { "kind", "add" }, { "kiid", kiid }, { "state", op["before"] } };

            if( aSch )
                a["parent"] = op["parent"];

            if( op.contains( "files" ) )
                a["files"] = op["files"];

            out.push_back( a );
        }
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


/// A footprint by reference, or the @a aIndex-th by reference (references starting with # left out).
std::string footprintKiid( int aBoard, const std::string& aRef, int aIndex, std::string* aChosen )
{
    std::vector<std::pair<std::string, std::string>> refs;

    for( FOOTPRINT* fp : SHAREDCOPPER::GetBoard( aBoard )->Footprints() )
    {
        std::string ref = fp->GetReference().ToStdString( wxConvUTF8 );

        if( !aRef.empty() ? ref == aRef : !ref.empty() && ref[0] != '#' )
            refs.push_back( { ref, fp->m_Uuid.AsString().ToStdString() } );
    }

    std::sort( refs.begin(), refs.end() );

    size_t i = aRef.empty() ? (size_t) std::max( aIndex, 0 ) : 0;

    if( i >= refs.size() )
        return "";

    *aChosen = refs[i].first;
    return refs[i].second;
}


/// The ids a properties step names, alike on every copy: {"footprints": [indices]}, {"pads": index of a
/// footprint (by reference order)}, {"tracks": n}, {"vias": n}, {"texts": n} (board texts and shapes),
/// {"zones": n}, each sorted by id
json propertyItems( int aBoard, const json& aItems )
{
    json   kiids = json::array();
    BOARD* board = SHAREDCOPPER::GetBoard( aBoard );

    auto first = [&]( std::vector<std::string> aAll, int aCount )
    {
        std::sort( aAll.begin(), aAll.end() );

        for( int i = 0; i < aCount && i < (int) aAll.size(); i++ )
            kiids.push_back( aAll[i] );
    };

    for( int index : aItems.value( "footprints", std::vector<int>() ) )
    {
        std::string chosen, kiid = footprintKiid( aBoard, "", index, &chosen );

        if( !kiid.empty() )
            kiids.push_back( kiid );
    }

    if( aItems.contains( "pads" ) )
    {
        std::string chosen, kiid = footprintKiid( aBoard, "", aItems["pads"].get<int>(), &chosen );

        for( FOOTPRINT* fp : board->Footprints() )
        {
            if( fp->m_Uuid.AsString().ToStdString() == kiid )
            {
                for( PAD* pad : fp->Pads() )
                    kiids.push_back( pad->m_Uuid.AsString().ToStdString() );
            }
        }
    }

    std::vector<std::string> tracks, vias, drawings, zones;

    for( PCB_TRACK* t : board->Tracks() )
        ( t->Type() == PCB_VIA_T ? vias : tracks ).push_back( t->m_Uuid.AsString().ToStdString() );

    for( BOARD_ITEM* d : board->Drawings() )
    {
        if( d->Type() == PCB_TEXT_T )
            drawings.push_back( d->m_Uuid.AsString().ToStdString() );
    }

    for( ZONE* z : board->Zones() )
        zones.push_back( z->m_Uuid.AsString().ToStdString() );

    first( tracks, aItems.value( "tracks", 0 ) );
    first( vias, aItems.value( "vias", 0 ) );
    first( drawings, aItems.value( "texts", 0 ) );
    first( zones, aItems.value( "zones", 0 ) );
    return kiids;
}


/// The pads a pad step names, alike on every copy: the board's pads in footprint reference order (pads in their
/// footprint's order), of a "kind" ("pth", "smd", "npth" or "any"), on flipped footprints only if "flipped"; from the
/// "n"th, "count" of them (default 1)
json padKiids( int aBoard, const json& aSel )
{
    std::vector<std::pair<std::string, FOOTPRINT*>> fps;

    for( FOOTPRINT* fp : SHAREDCOPPER::GetBoard( aBoard )->Footprints() )
    {
        std::string ref = fp->GetReference().ToStdString( wxConvUTF8 );

        if( !ref.empty() && ref[0] != '#' )
            fps.push_back( { ref, fp } );
    }

    std::stable_sort( fps.begin(), fps.end(),
                      []( const auto& a, const auto& b )
                      {
                          return a.first < b.first;
                      } );

    const std::string kind = aSel.value( "kind", "any" );
    const bool        flippedOnly = aSel.value( "flipped", false );
    std::vector<std::string> pads;

    for( const auto& [ref, fp] : fps )
    {
        if( flippedOnly && !fp->IsFlipped() )
            continue;

        for( PAD* pad : fp->Pads() )
        {
            PAD_ATTRIB a = pad->GetAttribute();

            if( ( kind == "pth" && a != PAD_ATTRIB::PTH ) || ( kind == "smd" && a != PAD_ATTRIB::SMD )
                || ( kind == "npth" && a != PAD_ATTRIB::NPTH ) )
            {
                continue;
            }

            pads.push_back( pad->m_Uuid.AsString().ToStdString() );
        }
    }

    json kiids = json::array();
    int  n = aSel.value( "n", 0 ), count = aSel.value( "count", 1 );

    for( int i = n; i < n + count && i < (int) pads.size(); i++ )
        kiids.push_back( pads[i] );

    return kiids;
}


/// M11 c1: a "draw" step, {"tool", "arcMode"?, "at"?: [x, y] (the tool's hotkey with the pointer there),
/// "layer"?: name, "grid"?: mm (0.1), "events": [["motion"|"click"|"double", x, y, mods?] |
/// ["action", name, arcMode?] | ["layer", name] | ["dialog", controls] (M11 c3: the new text's, text
/// box's or table's dialog the tool waits with, OK with the controls given changed; "x", "y" in mm as
/// the points) | ["dialog", false] (its Cancel) | ["choose", net name | null] (M11 a3: Place Vias'
/// "Select Net:" menu the tool waits with: that net, or its cancel; a step whose tool offers no such
/// choice fails) | ["message", text] (the last answer's info bar message is that) | ["image", base64 | null]
/// (M11 c5: Place Reference Images' file the tool waits for, as a PNG's bytes, or its cancel)]} (M11 a4: a via
/// stitch's dialog too, "net" and "guardedNet" by name) | ["tuning", settings] (M11 a5: the tuning
/// tool's settings dialog's OK; "targetLongerBy": mm sets the target that much over the length the
/// tool shows) | ["via", {"top", "bottom", "type"?}] (M11 f5: the via the last group added spans those
/// layers, of that type: "through"|"blind"|"buried"|"micro")}, points in mm from the board outline's top
/// left corner, through a viewer of the drawing copy's own (as the page's: the view's scale sets pcbnew's
/// snap and pick distances, so it is fixed here). M11 f5: "layerPair"?: [top, bottom] by name (the tool's
/// start's: Place Vias' pair), "viaType"?: "blind"|"buried"|"micro" (the board's current via type for the
/// step, which Place Vias gives its vias: no control of pcbnew's sets it, so it is always "through" there).
/// M11 c5: "import"?: Import Graphics' items and choices (the tool's start's, pcb_drawing.h), the items
/// as pcbnew's clipboard text.
/// The tool ends with the step. {"ok", "calls": the answers without their ops, "groups": each push's ops}.
json drawStep( int aBoard, const json& aStep )
{
    using namespace SHAREDCOPPER;

    BOARD* board = GetBoard( aBoard );
    int    v = ViewerOfBoard( aBoard );

    if( !v )
        v = ViewerCreate( aBoard, 1200, 900 );

    BOX2I bb = board->GetBoardEdgesBoundingBox();

    if( bb.GetWidth() == 0 )
        bb = board->GetBoundingBox();

    const VECTOR2I origin = bb.GetOrigin();
    const double   grid = aStep.value( "grid", 0.1 ) * 1e6;

    ViewerSetViewport( v, origin.x - 5e6, origin.y - 5e6, 20000 );
    ViewerSetGrid( v, grid, grid, 0, 0, true, true );

    json out = { { "ok", true }, { "calls", json::array() }, { "groups", json::array() } };
    json dialog;   // the dialog the tool waits with
    json choices;  // the net choice the tool waits with (Place Vias)
    json message;  // the last answer's message

    auto mm = [&]( const json& aX, const json& aY ) -> std::pair<double, double>
    {
        return { origin.x + aX.get<double>() * 1e6, origin.y + aY.get<double>() * 1e6 };
    };

    auto layerOf = [&]( const std::string& aName ) { return (int) board->GetLayerID( wxString::FromUTF8( aName ) ); };

    auto take = [&]( const std::string& aAnswer )
    {
        json r = json::parse( aAnswer );
        dialog = r.contains( "dialog" ) ? r["dialog"] : json();
        choices = r.contains( "choices" ) ? r["choices"] : json();
        message = r.contains( "message" ) ? r["message"] : json();

        if( r.contains( "ops" ) )
        {
            out["groups"].push_back( r["ops"] );
            r.erase( "ops" );
        }

        if( !r.value( "ok", false ) )
            out["ok"] = false;

        out["calls"].push_back( r );
    };

    if( aStep.contains( "layer" ) )
        take( PcbDrawLayer( aBoard, layerOf( aStep.value( "layer", "" ) ) ) );

    json tool = { { "tool", aStep.value( "tool", "" ) } };

    if( aStep.contains( "arcMode" ) )
        tool["arcMode"] = aStep["arcMode"];

    if( aStep.contains( "at" ) )
    {
        auto [x, y] = mm( aStep["at"][0], aStep["at"][1] );
        tool["at"] = { x, y };
    }

    if( aStep.contains( "import" ) )
        tool["import"] = aStep["import"];

    if( aStep.contains( "layerPair" ) )
        tool["layerPair"] = { layerOf( aStep["layerPair"][0] ), layerOf( aStep["layerPair"][1] ) };

    const std::map<std::string, VIATYPE> viaTypes = { { "through", VIATYPE::THROUGH },
                                                      { "blind", VIATYPE::BLIND },
                                                      { "buried", VIATYPE::BURIED },
                                                      { "micro", VIATYPE::MICROVIA } };
    BOARD_DESIGN_SETTINGS& bds = board->GetDesignSettings();

    if( aStep.contains( "viaType" ) )
        bds.m_CurrentViaType = viaTypes.at( aStep.value( "viaType", "" ) );

    take( PcbDrawTool( aBoard, tool.dump() ) );

    for( const json& e : aStep.value( "events", json::array() ) )
    {
        const std::string type = e[0];

        if( type == "action" )
        {
            json req = { { "type", "action" }, { "action", e[1] } };

            if( e.size() > 2 )
                req["arcMode"] = e[2];

            take( PcbDrawEvent( aBoard, req.dump() ) );
        }
        else if( type == "layer" )
        {
            take( PcbDrawLayer( aBoard, layerOf( e[1] ) ) );
        }
        else if( type == "tuning" )
        {
            // The tuning tool's settings dialog's OK; "targetLongerBy" (mm) sets the target that
            // much longer than the length the tool shows now (its card's), within 0.1 mm
            json settings = e.size() > 1 ? e[1] : json::object();

            if( settings.contains( "targetLongerBy" ) )
            {
                const json& last = out["calls"].empty() ? json() : out["calls"].back();
                const json  shown = last.is_object() && last.contains( "tuning" ) ? last["tuning"] : json();

                if( !shown.is_object() || !shown.value( "length", json() ).is_number() )
                {
                    out["ok"] = false;
                    out["error"] = "no tuning length shown before " + e.dump();
                }
                else
                {
                    const long long opt = (long long) ( shown["length"].get<double>()
                                                        + settings["targetLongerBy"].get<double>() * 1e6 );
                    settings["targetLength"] = { { "min", opt - 100000 }, { "opt", opt }, { "max", opt + 100000 } };
                }

                settings.erase( "targetLongerBy" );
            }

            take( PcbDrawEvent( aBoard, json{ { "type", "tuning" }, { "settings", settings } }.dump() ) );
        }
        else if( type == "choose" )
        {
            json req = { { "type", "choose" }, { "net", nullptr } };
            bool offered = choices.is_array() && !choices.empty();

            if( offered && e[1].is_string() )
            {
                offered = false;

                for( const json& c : choices )
                {
                    if( c.value( "name", "" ) == e[1].get<std::string>() )
                    {
                        req["net"] = c["code"];
                        offered = true;
                    }
                }
            }

            if( !offered )
            {
                out["ok"] = false;
                out["error"] = "no net choice offered for " + e.dump();
            }

            take( PcbDrawEvent( aBoard, req.dump() ) );
        }
        else if( type == "via" )
        {
            // The via the last group added
            const PCB_VIA* via = nullptr;

            if( !out["groups"].empty() )
            {
                for( const json& op : out["groups"].back() )
                {
                    if( op.value( "kind", "" ) != "add" )
                        continue;

                    if( auto v = dynamic_cast<const PCB_VIA*>( board->ResolveItem( KIID( op.value( "kiid", "" ) ), true ) ) )
                        via = v;
                }
            }

            const std::string want = e[1].dump();

            if( !via )
            {
                out["ok"] = false;
                out["error"] = "no via added for " + want;
            }
            else
            {
                std::string type;

                for( const auto& [name, t] : viaTypes )
                {
                    if( t == via->GetViaType() )
                        type = name;
                }

                json got = { { "top", std::string( LSET::Name( via->TopLayer() ).utf8_str() ) },
                             { "bottom", std::string( LSET::Name( via->BottomLayer() ).utf8_str() ) },
                             { "type", type } };
                out["via"] = got;

                if( got["top"] != e[1].value( "top", json() ) || got["bottom"] != e[1].value( "bottom", json() )
                    || ( e[1].contains( "type" ) && got["type"] != e[1]["type"] ) )
                {
                    out["ok"] = false;
                    out["error"] = "expected the via " + want + ", got " + got.dump();
                }
            }
        }
        else if( type == "message" )
        {
            if( message != e[1] )
            {
                out["ok"] = false;
                out["error"] = "expected the message " + e[1].dump() + ", got " + message.dump();
            }
        }
        else if( type == "image" )
        {
            json req = { { "type", "image" }, { "data", e.size() > 1 ? e[1] : json() }, { "name", "smoke.png" } };
            take( PcbDrawEvent( aBoard, req.dump() ) );
        }
        else if( type == "dialog" )
        {
            json req = { { "ok", false } };

            if( e.size() > 1 && e[1].is_object() )
            {
                json controls = dialog.is_object() ? dialog.value( "controls", json::object() ) : json::object();

                for( auto& [k, val] : e[1].items() )
                {
                    if( k == "layer" && val.is_string() )
                        controls[k] = layerOf( val.get<std::string>() );
                    else if( ( k == "net" || k == "guardedNet" ) && val.is_string() )
                    {
                        NETINFO_ITEM* net = GetBoard( aBoard )->FindNet( wxString::FromUTF8( val.get<std::string>() ) );
                        controls[k] = net ? net->GetNetCode() : -1;
                    }
                    else if( k == "setCells" )   // [[row, col, text], ...] of a table's cells
                    {
                        for( const json& cell : val )
                            controls["cells"][cell[0].get<int>()][cell[1].get<int>()] = cell[2];
                    }
                    else
                        controls[k] = val;
                }

                if( e[1].contains( "x" ) )
                    controls["x"] = origin.x + e[1]["x"].get<double>() * 1e6;

                if( e[1].contains( "y" ) )
                    controls["y"] = origin.y + e[1]["y"].get<double>() * 1e6;

                req = { { "ok", true }, { "controls", controls } };
            }

            take( PcbDrawDialog( aBoard, req.dump() ) );
        }
        else
        {
            auto [x, y] = mm( e[1], e[2] );
            json req = { { "type", type }, { "x", x }, { "y", y }, { "mods", e.size() > 3 ? e[3].get<int>() : 0 } };

            // The pointer gets there first, as the page sends a motion before a click
            if( type != "motion" )
            {
                json motion = req;
                motion["type"] = "motion";
                take( PcbDrawEvent( aBoard, motion.dump() ) );
            }

            take( PcbDrawEvent( aBoard, req.dump() ) );
        }
    }

    // The tool ends with the step (another tool, as the page's toolbar)
    take( PcbDrawTool( aBoard, R"({"tool":""})" ) );
    bds.m_CurrentViaType = VIATYPE::THROUGH;
    return out;
}


/// M11 c3: a "textProps" step, {"select": [x, y] (a click there selects the item), "controls": {...}
/// (changed from what the dialog shows; "layer" by name)}: pcbnew's Properties dialog of the text,
/// text box or table (text_properties.h), OK'd. {"ok", "selection", "dialog", "groups"}. M11 c4: a "dimProps"
/// step, the same with pcbnew's Dimension Properties dialog (dimension_properties.h); M11 c5: an "imageProps"
/// step, with Reference Image Properties (reference_image_properties.h). A dimension's text position and an
/// image's position ("x", "y") are mm from the board outline's top left corner.
json textPropsStep( int aBoard, const json& aStep, const std::string& aKind )
{
    using namespace SHAREDCOPPER;

    BOARD* board = GetBoard( aBoard );
    int    v = ViewerOfBoard( aBoard );

    if( !v )
        v = ViewerCreate( aBoard, 1200, 900 );

    BOX2I bb = board->GetBoardEdgesBoundingBox();

    if( bb.GetWidth() == 0 )
        bb = board->GetBoundingBox();

    const VECTOR2I origin = bb.GetOrigin();
    ViewerSetViewport( v, origin.x - 5e6, origin.y - 5e6, 20000 );

    json out = { { "ok", true }, { "groups", json::array() } };

    SelectionSet( aBoard, "[]" );
    json selected = json::parse( SelectionClick( aBoard, origin.x + aStep["select"][0].get<double>() * 1e6,
                                                 origin.y + aStep["select"][1].get<double>() * 1e6, 0 ) );
    json sel = selected.value( "selection", json::array() );
    out["selection"] = sel;
    SelectionSet( aBoard, "[]" );

    if( sel.size() != 1 )
    {
        out["ok"] = false;
        return out;
    }

    const std::string get = json{ { "kiid", sel[0] } }.dump();
    json dialog = json::parse( aKind == "dimProps"     ? BoardDimensionProperties( aBoard, get )
                               : aKind == "imageProps" ? BoardReferenceImageProperties( aBoard, get )
                                                       : BoardTextProperties( aBoard, get ) );
    out["dialog"] = dialog;

    if( !dialog.value( "ok", false ) )
    {
        out["ok"] = false;
        return out;
    }

    json controls = dialog["controls"];

    const json changes = aStep.value( "controls", json::object() );

    for( auto& [k, val] : changes.items() )
    {
        if( k == "layer" && val.is_string() )
            controls[k] = (int) board->GetLayerID( wxString::FromUTF8( val.get<std::string>() ) );
        else if( aKind != "textProps" && ( k == "x" || k == "y" ) )   // a dimension's text, an image: mm
            controls[k] = ( k == "x" ? origin.x : origin.y ) + val.get<double>() * 1e6;
        else
            controls[k] = val;
    }

    const std::string set = json{ { "kiid", sel[0] }, { "controls", controls } }.dump();
    json r = json::parse( aKind == "dimProps"     ? BoardSetDimensionProperties( aBoard, set )
                          : aKind == "imageProps" ? BoardSetReferenceImageProperties( aBoard, set )
                                                  : BoardSetTextProperties( aBoard, set ) );

    if( !r.value( "ok", false ) )
    {
        out["ok"] = false;
        out["error"] = r.value( "error", "" );
    }
    else if( !r["ops"].empty() )
    {
        out["groups"].push_back( r["ops"] );
    }

    return out;
}


/// M11 a4: a "viaStitch" step, {"select": [x, y] (a click there selects a stitch's via, or the stitch) or
/// "stitch": n (the board's nth via stitch, by its first corner: y, then x), "via"?: n (then the stitch's nth via,
/// by position: y, then x), "action": "properties" (its dialog, OK'd with "controls" changed; nets by name) | "exclude" (Exclude
/// From Stitching on the via) | "clear" (Clear Via Stitching Exclusions on its stitch)}, points in mm from
/// the board outline's top left corner. {"ok", "selection", "dialog"?, "error"?, "groups"}.
json viaStitchStep( int aBoard, const json& aStep )
{
    using namespace SHAREDCOPPER;

    BOARD* board = GetBoard( aBoard );
    int    v = ViewerOfBoard( aBoard );

    if( !v )
        v = ViewerCreate( aBoard, 1200, 900 );

    BOX2I bb = board->GetBoardEdgesBoundingBox();

    if( bb.GetWidth() == 0 )
        bb = board->GetBoundingBox();

    const VECTOR2I origin = bb.GetOrigin();
    ViewerSetViewport( v, origin.x - 5e6, origin.y - 5e6, 20000 );

    json out = { { "ok", true }, { "groups", json::array() } };

    json sel = json::array();
    auto byPosition = []( const VECTOR2I& a, const VECTOR2I& b )
    {
        return a.y != b.y ? a.y < b.y : a.x < b.x;
    };

    if( aStep.contains( "select" ) )
    {
        SelectionSet( aBoard, "[]" );
        json selected = json::parse( SelectionClick( aBoard, origin.x + aStep["select"][0].get<double>() * 1e6,
                                                     origin.y + aStep["select"][1].get<double>() * 1e6, 0 ) );
        sel = selected.value( "selection", json::array() );
        SelectionSet( aBoard, "[]" );
    }
    else
    {
        std::vector<PCB_VIA_STITCH*> stitches;

        for( PCB_GENERATOR* generator : board->Generators() )
        {
            if( PCB_VIA_STITCH* stitch = dynamic_cast<PCB_VIA_STITCH*>( generator ) )
                stitches.push_back( stitch );
        }

        std::sort( stitches.begin(), stitches.end(),
                   [&]( PCB_VIA_STITCH* a, PCB_VIA_STITCH* b )
                   {
                       return byPosition( a->GetPosition(), b->GetPosition() );
                   } );

        size_t n = aStep.value( "stitch", 0 );

        if( n < stitches.size() )
            sel.push_back( std::string( stitches[n]->m_Uuid.AsString().utf8_str() ) );
    }

    if( sel.size() == 1 && aStep.contains( "via" ) )
    {
        PCB_VIA_STITCH* stitch = dynamic_cast<PCB_VIA_STITCH*>(
                board->ResolveItem( KIID( sel[0].get<std::string>() ), true ) );
        std::vector<PCB_VIA*> vias;

        if( stitch )
        {
            for( EDA_ITEM* item : stitch->GetItems() )
            {
                if( item->Type() == PCB_VIA_T )
                    vias.push_back( static_cast<PCB_VIA*>( item ) );
            }
        }

        std::sort( vias.begin(), vias.end(),
                   [&]( PCB_VIA* a, PCB_VIA* b )
                   {
                       return byPosition( a->GetPosition(), b->GetPosition() );
                   } );

        size_t n = aStep.value( "via", 0 );
        sel = json::array();

        if( n < vias.size() )
            sel.push_back( std::string( vias[n]->m_Uuid.AsString().utf8_str() ) );
    }

    out["selection"] = sel;

    if( sel.size() != 1 )
    {
        out["ok"] = false;
        out["error"] = "selected " + std::to_string( sel.size() ) + " items";
        return out;
    }

    json dialog = json::parse( BoardViaStitchProperties( aBoard, json{ { "kiid", sel[0] } }.dump() ) );
    out["dialog"] = dialog;

    if( !dialog.value( "ok", false ) )
    {
        out["ok"] = false;
        out["error"] = dialog.value( "error", "" );
        return out;
    }

    const std::string action = aStep.value( "action", "" );
    json              r;

    if( action == "properties" )
    {
        json       controls = dialog["controls"];
        const json changes = aStep.value( "controls", json::object() );

        for( auto& [k, val] : changes.items() )
        {
            if( ( k == "net" || k == "guardedNet" ) && val.is_string() )
            {
                NETINFO_ITEM* net = board->FindNet( wxString::FromUTF8( val.get<std::string>() ) );
                controls[k] = net ? net->GetNetCode() : -1;
            }
            else
            {
                controls[k] = val;
            }
        }

        r = json::parse( BoardSetViaStitchProperties( aBoard, json{ { "kiid", dialog["kiid"] }, { "controls", controls } }.dump() ) );
    }
    else if( action == "exclude" )
    {
        r = json::parse( BoardExcludeStitchVias( aBoard, json{ { "kiids", sel } }.dump() ) );
    }
    else if( action == "clear" )
    {
        r = json::parse( BoardClearStitchExclusions( aBoard, json{ { "kiids", { dialog["kiid"] } } }.dump() ) );
    }
    else
    {
        out["ok"] = false;
        out["error"] = "unknown action " + action;
        return out;
    }

    if( !r.value( "ok", false ) )
    {
        out["ok"] = false;
        out["error"] = r.value( "error", "" );
    }
    else if( !r["ops"].empty() )
    {
        out["groups"].push_back( r["ops"] );
    }

    return out;
}


/// The zone (or rule area) of that name; the first by its position when several have it.
std::string zoneKiid( int aBoard, const std::string& aName )
{
    ZONE* found = nullptr;

    for( ZONE* zone : SHAREDCOPPER::GetBoard( aBoard )->Zones() )
    {
        const VECTOR2I p = zone->GetPosition();

        if( utf8Of( zone->GetZoneName() ) == aName
            && ( !found || p.x < found->GetPosition().x
                 || ( p.x == found->GetPosition().x && p.y < found->GetPosition().y ) ) )
        {
            found = zone;
        }
    }

    return found ? utf8Of( found->m_Uuid.AsString() ) : "";
}


/// M11 b: a "zone" step (zones.h), zones by name, layers by name, points in mm from the board outline's top left
/// corner. "call":
///   "name": the "index"th zone of the manager's list gets the name "to" (to set up)
///   "draw": {"points", "settings", "cutout"? | "similar"?: zone}: the zone tool, free angle, closed by its finish
///   "settings": {"zone", "settings"}; "duplicate": {"zone", "settings"}
///   "priority": {"zone", "move"}; "reorder": {"zone", "move", "among"?: [zones]}; "auto"
///   "merge" | "fill" | "unfill": {"zones": [names]} (fill, unfill: none = all)
///   "sources" | "areas": what placement areas can hold; "generate": {"request"} (ZoneGenerateAreas())
///   "list": nothing but the checks
/// "refill": true fills what the edit left stale in the same group, as the page's automatic refill.
/// "expect": {zone: null (gone) | {"settings"?: {some of them}, "corners"?: n, "holes"?: [corners of each],
/// "filled"?: bool}}; "expectOrder": [zones] (the manager's order of those named there); "expectError": text.
/// {"ok", "error", "answer" (without its ops), "groups", "list": the manager's rows, "failed"?: [what]}.
json zoneStep( int aBoard, const json& aStep )
{
    using namespace SHAREDCOPPER;

    BOARD* board = GetBoard( aBoard );
    int    v = ViewerOfBoard( aBoard );

    if( !v )
        v = ViewerCreate( aBoard, 1200, 900 );

    BOX2I bb = board->GetBoardEdgesBoundingBox();

    if( bb.GetWidth() == 0 )
        bb = board->GetBoundingBox();

    const VECTOR2I origin = bb.GetOrigin();
    ViewerSetViewport( v, origin.x - 5e6, origin.y - 5e6, 20000 );
    ViewerSetGrid( v, 100000, 100000, 0, 0, false, false );

    json out = { { "ok", true }, { "groups", json::array() } };
    json failed = json::array();

    auto layerId = [&]( const json& aLayer ) -> json
    {
        if( aLayer.is_string() )
            return (int) board->GetLayerID( wxString::FromUTF8( aLayer.get<std::string>() ) );

        return aLayer;
    };

    // Settings with their layers by number
    auto settings = [&]( json aSettings ) -> json
    {
        if( aSettings.contains( "layers" ) )
        {
            for( json& layer : aSettings["layers"] )
                layer = layerId( layer );
        }

        if( aSettings.contains( "hatchOffsets" ) )
        {
            for( json& offset : aSettings["hatchOffsets"] )
                offset["layer"] = layerId( offset["layer"] );
        }

        return aSettings;
    };

    auto kiids = [&]( const char* aKey )
    {
        json ids = json::array();

        for( const json& name : aStep.value( aKey, json::array() ) )
            ids.push_back( zoneKiid( aBoard, name.get<std::string>() ) );

        return ids.dump();
    };

    const std::string call = aStep.value( "call", "" );
    const std::string zone = aStep.contains( "zone" ) ? zoneKiid( aBoard, aStep["zone"].get<std::string>() ) : "";
    json              r;
    json              filled = json::array();   // (those the call filled itself)

    if( call == "list" )
    {
        r = { { "ok", true } };
    }
    else if( call == "name" )
    {
        const json   rows = json::parse( ZoneList( aBoard ) )["zones"];
        const size_t i = aStep.value( "index", 0 );

        if( i >= rows.size() )
            r = { { "ok", false }, { "error", "no such zone" } };
        else
            r = json::parse( ZoneSetSettings( aBoard, rows[i]["kiid"], json{ { "name", aStep["to"] } }.dump(), false ) );
    }
    else if( call == "draw" )
    {
        json cfg = settings( aStep.value( "settings", json::object() ) );
        cfg["mode"] = "free";

        for( const char* key : { "cutout", "similar" } )
        {
            if( aStep.contains( key ) )
                cfg[key] = zoneKiid( aBoard, aStep[key].get<std::string>() );
        }

        const json points = aStep.at( "points" );

        for( size_t i = 0; i < points.size(); i++ )
        {
            const double x = origin.x + points[i][0].get<double>() * 1e6;
            const double y = origin.y + points[i][1].get<double>() * 1e6;
            r = json::parse( i == 0 ? ZoneDrawBegin( aBoard, x, y, cfg.dump() ) : ZoneDrawClick( aBoard, x, y, 0 ) );

            if( !r.value( "ok", false ) )
                break;
        }

        if( r.value( "ok", false ) )
            r = json::parse( ZoneDrawFinish( aBoard ) );
        else
            ZoneDrawCancel( aBoard );

        if( r.contains( "filled" ) )
            filled = r["filled"];
        else if( r.contains( "kiid" ) )
            filled.push_back( r["kiid"] );
    }
    else if( call == "settings" )
    {
        r = json::parse( ZoneSetSettings( aBoard, zone, settings( aStep.at( "settings" ) ).dump(), true ) );
        filled.push_back( zone );
    }
    else if( call == "duplicate" )
    {
        r = json::parse( ZoneDuplicate( aBoard, zone, settings( aStep.value( "settings", json::object() ) ).dump() ) );
    }
    else if( call == "priority" )
    {
        r = json::parse( ZonePriority( aBoard, zone, aStep.value( "move", "" ) ) );
    }
    else if( call == "reorder" )
    {
        r = json::parse( ZoneReorder( aBoard, zone, aStep.value( "move", "" ), kiids( "among" ) ) );
    }
    else if( call == "auto" )
    {
        r = json::parse( ZoneAutoPriorities( aBoard ) );
    }
    else if( call == "merge" )
    {
        r = json::parse( ZoneMerge( aBoard, kiids( "zones" ) ) );
    }
    else if( call == "fill" || call == "unfill" )
    {
        r = json::parse( ZoneFill( aBoard, kiids( "zones" ), call == "unfill" ) );
        r.erase( "ms" );
    }
    else if( call == "sources" )
    {
        r = json::parse( ZonePlacementSources( aBoard ) );
    }
    else if( call == "areas" )
    {
        r = json::parse( ZonePotentialAreas( aBoard ) );
    }
    else if( call == "generate" )
    {
        r = json::parse( ZoneGenerateAreas( aBoard, aStep.at( "request" ).dump() ) );
    }
    else
    {
        r = { { "ok", false }, { "error", "unknown call " + call } };
    }

    if( r.value( "ok", false ) && r.contains( "ops" ) )
    {
        json ops = r["ops"];

        if( aStep.value( "refill", false ) && !ops.empty() )
        {
            json refill = json::parse( ZoneRefillStale( aBoard, ops.dump(), json{ { "except", filled } }.dump() ) );
            out["refilled"] = refill.value( "refilled", 0 );

            if( refill.value( "ok", false ) )
                ops = refill["ops"];
            else
                failed.push_back( "refill: " + refill.value( "error", "" ) );
        }

        if( !ops.empty() )
            out["groups"].push_back( ops );

        r.erase( "ops" );
    }

    out["answer"] = r;
    out["ok"] = r.value( "ok", false );
    out["error"] = r.value( "error", "" );

    // What is there now
    const json list = json::parse( ZoneList( aBoard ) )["zones"];
    out["list"] = list;

    const json expect = aStep.value( "expect", json::object() );

    for( auto& [name, want] : expect.items() )
    {
        const json info = json::parse( ZoneInfo( aBoard, zoneKiid( aBoard, name ) ) );

        if( info.is_null() != want.is_null() )
        {
            failed.push_back( name + ( want.is_null() ? " is still there" : " is gone" ) );
            continue;
        }

        if( want.is_null() )
            continue;

        const json wanted = settings( want.value( "settings", json::object() ) );

        for( auto& [k, val] : wanted.items() )
        {
            const json is = info["settings"].value( k, json() );

            // (an object: the keys given)
            if( val.is_object() && is.is_object() )
            {
                json some = is;
                some.merge_patch( val );

                if( some == is )
                    continue;
            }

            if( is != val )
                failed.push_back( name + "." + k + " is " + is.dump() + ", not " + val.dump() );
        }

        json holes = json::array();

        for( const json& hole : info.value( "holes", json::array() ) )
            holes.push_back( hole.size() );

        const size_t corners = info.value( "outline", json::array() ).size();

        if( want.contains( "corners" ) && corners != want["corners"].get<size_t>() )
            failed.push_back( name + " has " + std::to_string( corners ) + " corners" );

        if( want.contains( "holes" ) && holes != want["holes"] )
            failed.push_back( name + " has holes " + holes.dump() );

        if( want.contains( "filled" ) && info["filled"] != want["filled"] )
            failed.push_back( name + ".filled is " + info["filled"].dump() );
    }

    if( aStep.contains( "expectOrder" ) )
    {
        const json order = aStep["expectOrder"];
        json       is = json::array();

        for( const json& row : list )
        {
            if( std::find( order.begin(), order.end(), row["name"] ) != order.end() )
                is.push_back( row["name"] );
        }

        if( is != order )
            failed.push_back( "the order is " + is.dump() );
    }

    if( aStep.contains( "expectError" )
        && out["error"].get<std::string>().find( aStep["expectError"].get<std::string>() ) == std::string::npos )
    {
        failed.push_back( "the error is " + out["error"].dump() );
    }

    // "expectAnswer": {key: value} of the call's answer (the sources, the areas)
    const json answer = aStep.value( "expectAnswer", json::object() );

    for( auto& [k, val] : answer.items() )
    {
        if( r.value( k, json() ) != val )
            failed.push_back( k + " is " + r.value( k, json() ).dump() );
    }

    if( !failed.empty() )
        out["failed"] = failed;

    return out;
}


/// M11 c2: a "pointEdit" step, {"select": [x, y] (a click there selects the shape), "grid"?: mm,
/// "events": [["motion"|"down"|"drag"|"up", x, y, mods?] | ["cancel"]]}: the shape edited with
/// pcbnew's point editor, points in mm from the board outline's top left corner, through the
/// drawing copy's viewer (as drawStep()). {"ok", "selection", "calls", "groups"}. M11 a5: an
/// event's point may be {"handle": n, "dx"?, "dy"?} instead of x, y: handle n as the editor showed
/// it when the step began, moved by dx, dy mm (a generator's handles are not on the grid); and
/// "generator": type instead of "select" selects the board's first generator of that type. M11 b: "zone":
/// name selects that zone, and ["corner", "add"|"remove"|"chamfer", x, y] is the context menu's action there.
json pointEditStep( int aBoard, const json& aStep )
{
    using namespace SHAREDCOPPER;

    BOARD* board = GetBoard( aBoard );
    int    v = ViewerOfBoard( aBoard );

    if( !v )
        v = ViewerCreate( aBoard, 1200, 900 );

    BOX2I bb = board->GetBoardEdgesBoundingBox();

    if( bb.GetWidth() == 0 )
        bb = board->GetBoundingBox();

    const VECTOR2I origin = bb.GetOrigin();
    const double   grid = aStep.value( "grid", 0.1 ) * 1e6;

    ViewerSetViewport( v, origin.x - 5e6, origin.y - 5e6, 20000 );
    ViewerSetGrid( v, grid, grid, 0, 0, true, true );

    json out = { { "ok", true }, { "calls", json::array() }, { "groups", json::array() } };

    auto take = [&]( const std::string& aAnswer )
    {
        json r = json::parse( aAnswer );

        if( r.contains( "ops" ) )
        {
            out["groups"].push_back( r["ops"] );
            r.erase( "ops" );
        }

        if( !r.value( "ok", false ) )
            out["ok"] = false;

        out["calls"].push_back( r );
    };

    SelectionSet( aBoard, "[]" );

    if( aStep.contains( "generator" ) )
    {
        // M11 a5: the board's first generator of that type ("tuning_pattern", "via_stitch"), by position
        std::vector<PCB_GENERATOR*> found;

        for( PCB_GENERATOR* generator : board->Generators() )
        {
            if( generator->GetGeneratorType() == wxString::FromUTF8( aStep["generator"].get<std::string>() ) )
                found.push_back( generator );
        }

        std::sort( found.begin(), found.end(),
                   []( PCB_GENERATOR* a, PCB_GENERATOR* b )
                   {
                       VECTOR2I pa = a->GetPosition(), pb = b->GetPosition();
                       return pa.y != pb.y ? pa.y < pb.y : pa.x < pb.x;
                   } );

        json kiids = json::array();

        if( !found.empty() )
            kiids.push_back( std::string( found.front()->m_Uuid.AsString().utf8_str() ) );

        SelectionSet( aBoard, kiids.dump() );
        out["selection"] = kiids;

        if( kiids.empty() )
            out["ok"] = false;
    }
    else if( aStep.contains( "zone" ) )
    {
        // M11 b: a zone by its name
        json kiids = json::array();
        kiids.push_back( zoneKiid( aBoard, aStep["zone"].get<std::string>() ) );
        SelectionSet( aBoard, kiids.dump() );
        out["selection"] = kiids;
    }
    else
    {
        // The shape is selected as a click there selects it (pcbnew's selection tool)
        json selected = json::parse( SelectionClick( aBoard, origin.x + aStep["select"][0].get<double>() * 1e6,
                                                     origin.y + aStep["select"][1].get<double>() * 1e6, 0 ) );
        out["selection"] = selected.value( "selection", json::array() );

        if( selected.contains( "pending" ) )
            out["ok"] = false;
    }

    take( PointEditBegin( aBoard ) );

    const json handles = out["calls"].back().value( "points", json::array() );

    for( const json& e : aStep.value( "events", json::array() ) )
    {
        const std::string type = e[0];
        json              req = { { "type", type } };

        if( type == "corner" )
        {
            req["action"] = e[1];
            req["x"] = origin.x + e[2].get<double>() * 1e6;
            req["y"] = origin.y + e[3].get<double>() * 1e6;
        }
        else if( e.size() > 1 && e[1].is_object() )
        {
            const size_t n = e[1].value( "handle", 0 );

            if( n >= handles.size() )
            {
                out["ok"] = false;
                out["error"] = "no handle " + std::to_string( n );
                break;
            }

            req["x"] = handles[n][0].get<double>() + e[1].value( "dx", 0.0 ) * 1e6;
            req["y"] = handles[n][1].get<double>() + e[1].value( "dy", 0.0 ) * 1e6;
            req["mods"] = e.size() > 2 ? e[2].get<int>() : 0;
        }
        else if( e.size() > 2 )
        {
            req["x"] = origin.x + e[1].get<double>() * 1e6;
            req["y"] = origin.y + e[2].get<double>() * 1e6;
            req["mods"] = e.size() > 3 ? e[3].get<int>() : 0;
        }

        take( PointEditEvent( aBoard, req.dump() ) );
    }

    // The selection goes with the step (as the page's next click elsewhere)
    PointEditEnd( aBoard );
    SelectionSet( aBoard, "[]" );
    return out;
}


/// M11 f6: the copy's viewer drawing the nets' and net classes' colors per net color mode (viewer.h "netColorMode").
/// The net is @a aNet, or with "pick" the first by name with a ratsnest line, no zone and a plain name
/// (no "/", "*", "?", "{"), then kept for the steps that follow ("{net}"). The view frames the net's pads; the
/// viewer draws without antialiasing and with a 3 px ratsnest (pcbnew's Ratsnest thickness, restored after), so
/// the color's pixels are exact. For each mode in "expect" ({"all" | "ratsnest" | "off": {"copper": bool,
/// "ratsnest": bool}}), the pixels of "color" are counted with the ratsnest hidden ("copper": some) and shown
/// ("ratsnest": more than without). {"ok", "net", "modes": {mode: {"copper": n, "withRatsnest": n}}, "differs"?}.
json netColorViewStep( int aBoard, const json& aStep, std::string& aNet )
{
    using namespace SHAREDCOPPER;

    BOARD* board = GetBoard( aBoard );
    json   out = { { "ok", true }, { "modes", json::object() } };

    if( aStep.value( "pick", false ) )
    {
        aNet.clear();
        std::vector<std::string> names;

        for( NETINFO_ITEM* net : board->GetNetInfo() )
        {
            std::string name = net->GetNetname().ToStdString( wxConvUTF8 );
            RN_NET*     rn = net->GetNetCode() > 0 ? board->GetConnectivity()->GetRatsnestForNet( net->GetNetCode() )
                                                   : nullptr;
            bool        zoned = false;

            for( ZONE* zone : board->Zones() )
                zoned |= zone->GetNetCode() == net->GetNetCode();

            if( rn && !rn->GetEdges().empty() && !zoned && name.find_first_of( "/*?{" ) == std::string::npos )
                names.push_back( name );
        }

        std::sort( names.begin(), names.end() );

        if( !names.empty() )
            aNet = names.front();
    }

    out["net"] = aNet;
    NETINFO_ITEM* net = aNet.empty() ? nullptr : board->FindNet( wxString::FromUTF8( aNet ) );

    if( !net )
        return { { "ok", false }, { "error", "no net with a ratsnest line" } };

    BOX2I bb;

    for( FOOTPRINT* fp : board->Footprints() )
    {
        for( PAD* pad : fp->Pads() )
        {
            if( pad->GetNetCode() == net->GetNetCode() )
                bb.Merge( pad->GetBoundingBox() );
        }
    }

    bb.Inflate( 1000000 );

    int v = ViewerOfBoard( aBoard );

    if( !v )
        v = ViewerCreate( aBoard, 1200, 900 );

    const double nmpp = std::max( bb.GetWidth() / 1200.0, bb.GetHeight() / 900.0 );
    ViewerSetViewport( v, bb.Centre().x - 600 * nmpp, bb.Centre().y - 450 * nmpp, nmpp );
    ViewerHighlightNet( v, "{}" );

    PCBNEW_SETTINGS* cfg = GetAppSettings<PCBNEW_SETTINGS>( "pcbnew" );
    const double     thickness = cfg ? cfg->m_Display.m_RatsnestThickness : 0.5;

    if( cfg )
        cfg->m_Display.m_RatsnestThickness = 3.0;

    ViewerConfigure( v, json{ { "antialias", "none" }, { "hiddenNets", json::array() } }.dump() );

    unsigned r = 0, g = 0, b = 0;
    std::sscanf( aStep.value( "color", "" ).c_str(), "rgb(%u, %u, %u)", &r, &g, &b );

    auto count = [&]( bool aRatsnest ) -> long
    {
        ViewerConfigure( v, json{ { "ratsnest", aRatsnest } }.dump() );
        ViewerRender( v, true );
        const uint8_t* px = ViewerPixels( v );
        long           n = 0;

        for( size_t i = 0; px && i < (size_t) ViewerWidth( v ) * ViewerHeight( v ) * 4; i += 4 )
            n += px[i] == r && px[i + 1] == g && px[i + 2] == b && px[i + 3] == 255;

        return n;
    };

    // (a named copy: items() of a temporary dangles in a range-for)
    const json expect = aStep.value( "expect", json::object() );

    for( const auto& [mode, want] : expect.items() )
    {
        ViewerConfigure( v, json{ { "netColorMode", mode } }.dump() );
        const long copper = count( false );
        const long with = count( true );

        out["modes"][mode] = { { "copper", copper }, { "withRatsnest", with } };

        if( ( copper > 0 ) != want.value( "copper", false ) || ( with > copper ) != want.value( "ratsnest", false ) )
        {
            out["ok"] = false;
            out["differs"].push_back( mode );
        }
    }

    // (the page's own settings again: pcbnew's defaults)
    ViewerConfigure( v, json{ { "antialias", "fast" }, { "netColorMode", "ratsnest" }, { "ratsnest", true } }.dump() );

    if( cfg )
        cfg->m_Display.m_RatsnestThickness = thickness;

    return out;
}


/// A step's "{net}" (the net a step picked) in its JSON pointers (as a pointer token) and its text values
json withNet( const json& aJson, const std::string& aNet )
{
    auto put = []( std::string aText, const std::string& aWith )
    {
        for( size_t at = aText.find( "{net}" ); at != std::string::npos; at = aText.find( "{net}", at + aWith.size() ) )
            aText.replace( at, 5, aWith );

        return aText;
    };

    if( aJson.is_string() )
        return put( aJson.get<std::string>(), aNet );

    if( aJson.is_array() )
    {
        json out = json::array();

        for( const json& e : aJson )
            out.push_back( withNet( e, aNet ) );

        return out;
    }

    if( !aJson.is_object() )
        return aJson;

    // (a pointer token: "~" as "~0", "/" as "~1")
    std::string token;

    for( char c : aNet )
        token += c == '~' ? std::string( "~0" ) : c == '/' ? std::string( "~1" ) : std::string( 1, c );

    json out = json::object();

    for( const auto& [k, e] : aJson.items() )
        out[put( k, token )] = withNet( e, aNet );

    return out;
}


/// M11 f4: a "pcbMeasure" step, {"at": "outside" | "pad", "units"?: "mm"|"in"|"mils", "grid"?: mm (0.1),
/// "events": [["motion"|"click"|"down"|"up", x, y, mods?] | ["cancel"] | ["units", name] | ["expect", {...}]]}:
/// pcbnew's Measure tool (pcb_measure.h) on the copy, points in mm from the step's base: "outside" is 8 mm
/// up and left of the board outline's top left corner (rounded to the mm: nothing there to snap to), "pad"
/// the first footprint whose origin is one of its pads' centre (a snap target with pcbnew's magnetic
/// settings, which snap to pads only in the router) with no other anchor near it: pcbnew snaps to the nearest
/// anchor, and a teardrop's zone has a corner 1 µm off its pad's centre (complex_hierarchy's C104), as may a
/// track's end or a zone's corner. The tool starts with the step and ends with it, through
/// the copy's viewer (its viewport centred on the base, as the page's: the view's scale sets pcbnew's snap
/// distance). An "expect" checks the last answer: "active", "originSet", "visible" (as given), "origin" and
/// "end" ([x, y] mm from the base), "text" (each a part of one of the ruler's strings), "changed" (the
/// viewer's render differs from the one before it in the step: the ruler drawn, redrawn or gone).
/// {"ok", "base", "pad"?, "calls", "checks"}.
json measureStep( int aBoard, const json& aStep )
{
    using namespace SHAREDCOPPER;

    BOARD*    board = GetBoard( aBoard );
    VECTOR2I  base;
    json      out = { { "ok", true }, { "calls", json::array() }, { "checks", json::array() } };
    const std::string at = aStep.value( "at", "outside" );

    if( at == "pad" )
    {
        bool found = false;

        // The anchors of the board's tracks, vias and zones (teardrops' too) that are not a point itself
        // but within 0.2 mm of it (the click is 36 µm off the target)
        auto crowded = [&]( const VECTOR2I& aPt ) -> bool
        {
            auto near = [&]( const VECTOR2I& aOther )
            {
                return aOther != aPt && ( aOther - aPt ).EuclideanNorm() < 200000;
            };

            for( PCB_TRACK* t : board->Tracks() )
            {
                if( near( t->GetStart() ) || near( t->GetEnd() ) )
                    return true;
            }

            for( ZONE* z : board->Zones() )
            {
                for( auto it = z->Outline()->CIterate(); it; ++it )
                {
                    if( near( *it ) )
                        return true;
                }
            }

            return false;
        };

        for( FOOTPRINT* fp : board->Footprints() )
        {
            for( PAD* pad : fp->Pads() )
            {
                if( pad->GetPosition() == fp->GetPosition() && !crowded( pad->GetPosition() ) )
                {
                    base = pad->GetPosition();
                    out["pad"] = { { "ref", fp->GetReference().ToStdString() },
                                   { "number", pad->GetNumber().ToStdString() } };
                    found = true;
                    break;
                }
            }

            if( found )
                break;
        }

        if( !found )
            return { { "ok", false }, { "error", "no footprint has its origin on a pad" } };
    }
    else
    {
        BOX2I bb = board->GetBoardEdgesBoundingBox();

        if( bb.GetWidth() == 0 )
            bb = board->GetBoundingBox();

        auto mmFloor = []( int aV ) { return (int) std::floor( aV / 1e6 ) * 1000000; };
        base = VECTOR2I( mmFloor( bb.GetX() ) - 8000000, mmFloor( bb.GetY() ) - 8000000 );
    }

    out["base"] = { base.x, base.y };

    int v = ViewerOfBoard( aBoard );

    if( !v )
        v = ViewerCreate( aBoard, 1200, 900 );

    const double grid = aStep.value( "grid", 0.1 ) * 1e6;

    ViewerSetViewport( v, base.x - 12e6, base.y - 9e6, 20000 );
    ViewerSetGrid( v, grid, grid, 0, 0, true, true );

    std::vector<uint8_t> image;

    auto render = [&]() -> std::vector<uint8_t>
    {
        ViewerRender( v, true );
        const uint8_t* px = ViewerPixels( v );

        if( !px )
            return {};

        return std::vector<uint8_t>( px, px + (size_t) ViewerWidth( v ) * ViewerHeight( v ) * 4 );
    };

    image = render();

    json last;

    auto take = [&]( const std::string& aAnswer )
    {
        last = json::parse( aAnswer );

        if( !last.value( "ok", false ) )
            out["ok"] = false;

        out["calls"].push_back( last );
    };

    auto mm = [&]( const json& aPt ) -> json
    {
        return { base.x + (int) std::lround( aPt[0].get<double>() * 1e6 ), base.y + (int) std::lround( aPt[1].get<double>() * 1e6 ) };
    };

    take( PcbMeasureStart( aBoard, json{ { "units", aStep.value( "units", "mm" ) } }.dump() ) );

    for( size_t i = 0; i < aStep.value( "events", json::array() ).size(); i++ )
    {
        const json&       e = aStep["events"][i];
        const std::string type = e[0];

        if( type == "expect" )
        {
            const json& want = e[1];
            json        check = { { "event", i }, { "ok", true } };
            json        why = json::array();

            for( const char* k : { "active", "originSet", "visible" } )
            {
                if( want.contains( k ) && last.value( k, !want[k].get<bool>() ) != want[k].get<bool>() )
                    why.push_back( k );
            }

            for( const char* k : { "origin", "end" } )
            {
                if( want.contains( k ) && last.value( k, json() ) != mm( want[k] ) )
                    why.push_back( k );
            }

            for( const json& t : want.value( "text", json::array() ) )
            {
                bool found = false;

                for( const json& s : last.value( "strings", json::array() ) )
                    found = found || s.get<std::string>().find( t.get<std::string>() ) != std::string::npos;

                if( !found )
                    why.push_back( "text " + t.get<std::string>() );
            }

            if( want.contains( "changed" ) )
            {
                std::vector<uint8_t> now = render();
                const bool           changed = !now.empty() && now != image;

                check["changed"] = changed;

                if( changed != want["changed"].get<bool>() )
                    why.push_back( "changed" );

                image = std::move( now );
            }

            if( !why.empty() )
            {
                check["ok"] = false;
                check["failed"] = why;
                check["got"] = last;
                out["ok"] = false;
            }

            out["checks"].push_back( check );
            continue;
        }

        if( type == "units" )
        {
            take( PcbMeasureStart( aBoard, json{ { "units", e[1] } }.dump() ) );
            continue;
        }

        json req = { { "type", type } };

        if( e.size() > 2 )
        {
            json p = mm( json::array( { e[1], e[2] } ) );
            req["x"] = p[0];
            req["y"] = p[1];
            req["mods"] = e.size() > 3 ? e[3].get<int>() : 0;
        }

        take( PcbMeasureEvent( aBoard, req.dump() ) );
    }

    PcbMeasureStop( aBoard );
    return out;
}


/// A DRC panel report (pcb_drc.h) as a step compares it: per list and check [shown, excluded] (which ones of
/// a check DRC kept once at its limit differs between runs: the counts don't), the comments, the ignored
/// checks.
json drcSummary( const json& aReport )
{
    json s = { { "ok", aReport.value( "ok", false ) },
               { "errors", aReport.value( "errors", 0 ) },
               { "warnings", aReport.value( "warnings", 0 ) },
               { "excluded", aReport.value( "excluded", 0 ) },
               { "counts", json::object() },
               { "comments", json::array() },
               { "ignored", json::array() } };

    for( const char* list : { "violations", "unconnected", "footprints" } )
    {
        for( const json& v : aReport.value( list, json::array() ) )
        {
            json& c = s["counts"][list][v.value( "code", "" )];

            if( c.is_null() )
                c = { 0, 0 };

            c[0] = c[0].get<int>() + 1;

            if( v.value( "excluded", false ) )
            {
                c[1] = c[1].get<int>() + 1;
                s["comments"].push_back( v.value( "comment", "" ) );
            }
        }
    }

    std::sort( s["comments"].begin(), s["comments"].end() );

    for( const json& i : aReport.value( "ignored", json::array() ) )
        s["ignored"].push_back( i.value( "code", "" ) );

    for( const char* k : { "rulesError", "parity", "parityError", "error" } )
    {
        if( aReport.contains( k ) )
            s[k] = aReport[k];
    }

    return s;
}

} // namespace


std::string SHAREDCOPPER::RunProjectSyncScript( const int aBoards[3], const int aSchs[3], const std::string& aLibRoot,
                                                const std::string& aScriptJson )
{
    json script = json::parse( aScriptJson, nullptr, false );

    if( !script.is_object() || !script.contains( "steps" ) )
        return R"({"ok":false,"error":"bad script"})";

    // Copies: a = 0, s = 1, b = 2
    auto idx = []( const std::string& aWho ) { return aWho == "b" ? 2 : 0; };

    struct GROUP
    {
        bool sch;
        json ops;
    };

    std::map<std::string, std::vector<std::vector<GROUP>>> undo;   // per client: per step, its groups
    json steps = json::array();
    bool ok = true;

    // A group made by one client: the server applies it, the other client takes the canonical result
    auto distribute = [&]( json& out, int me, bool sch, const json& ops ) -> bool
    {
        const int other = me == 0 ? 2 : 0;
        json      server = json::parse( sch ? SchCollabApply( aSchs[1], schPlanned( ops ).dump(), true )
                                            : CollabApply( aBoards[1], boardPlanned( ops ).dump(), true ) );

        json r = { { "sch", sch }, { "ops", ops }, { "serverOk", server.value( "ok", false ) } };

        if( !server.value( "ok", false ) )
        {
            r["serverError"] = server.value( "error", "" );
            out["groups"].push_back( r );
            return false;
        }

        r["canonical"] = server["ops"];
        json peer = json::parse( sch ? SchCollabApply( aSchs[other], schPlanned( server["ops"] ).dump(), false )
                                     : CollabApply( aBoards[other], boardPlanned( server["ops"] ).dump(), false ) );
        r["peerOk"] = peer.value( "ok", false );

        if( !peer.value( "ok", false ) )
            r["peerError"] = peer.value( "error", "" );

        out["groups"].push_back( r );
        return peer.value( "ok", false );
    };

    std::string stage;

    std::map<std::string, std::pair<json, std::string>> marks; // ("mark" steps: the board's fingerprint and text)

    // The DRC panel's last report on each copy (pcbDrc steps)
    std::map<int, json> drcReports;
    std::string         pickedNet; // (pcbInspect: the net the last pick or rename named)

    // Each copy's schematic draws the links its own board resolves, as the page attaches them
    for( int i = 0; i < 3; i++ )
        ProjectDecouplingAttach( aSchs[i], aBoards[i] );

    auto runStep = [&]( const json& step )
    {
        const std::string by = step.value( "by", "a" );
        const std::string what = step.value( "do", "" );
        const int         me = idx( by );
        json              out = { { "by", by }, { "do", what }, { "groups", json::array() } };
        std::vector<GROUP> made;
        bool               stepOk = true;
        bool               previewDiffers = false;

        stage = what;

        if( what == "sch" )
        {
            json r = json::parse( RunSchEditScript( aSchs[0], aSchs[1], aSchs[2], step["script"].dump() ) );
            out["ok"] = r.value( "ok", false );
            out["sch"] = r;
            stepOk = out["ok"];
        }
        else if( what == "updatePcb" || what == "updateSch" )
        {
            const bool dry = step.value( "dryRun", false );
            const json opts = step.value( "options", json::object() );
            auto       update = [&]( bool aDry )
            {
                return json::parse( what == "updatePcb"
                                            ? ProjectUpdatePcb( aBoards[me], aSchs[me], aLibRoot, opts.dump(), aDry )
                                            : ProjectUpdateSchematic( aSchs[me], aBoards[me], opts.dump(), aDry ) );
            };

            // The dialog's actions, sorted, each without its first two words: the verb (the preview's
            // "Add", "Change" are the update's "Added", "Changed") and the item, which the preview may
            // name by the reference the update is about to change (a pin's net, after a re-annotation)
            auto actions = []( const json& aResult )
            {
                std::vector<std::string> list;

                for( const json& line : aResult.value( "report", json::array() ) )
                {
                    if( line.value( "severity", "" ) != "action" )
                        continue;

                    std::string text = line.value( "text", "" );
                    size_t      first = text.find( ' ' );
                    size_t      second = first == std::string::npos ? first : text.find( ' ', first + 1 );
                    list.push_back( second == std::string::npos ? text : text.substr( second + 1 ) );
                }

                std::sort( list.begin(), list.end() );
                return list;
            };

            // "matchPreview": the same update's dry run first, which must list no action the update
            // doesn't report (the update may report more: a new footprint's nets and pads, say, which
            // the preview counts in "Add <ref> (footprint ...)")
            json preview;

            if( step.value( "matchPreview", false ) && !dry )
                preview = update( true );

            json r = update( dry );
            out["result"] = r;
            out["ok"] = r.value( "ok", false ) || step.value( "expectFail", false );

            if( !preview.is_null() )
            {
                std::vector<std::string> previewed = actions( preview ), applied = actions( r ), previewOnly;
                std::set_difference( previewed.begin(), previewed.end(), applied.begin(), applied.end(),
                                     std::back_inserter( previewOnly ) );
                out["previewMatches"] = preview.value( "ok", false ) && previewOnly.empty();

                // The step fails once its ops are shared, so the copies stay comparable
                if( !out["previewMatches"].get<bool>() )
                {
                    previewDiffers = true;
                    out["error"] = "the preview lists actions the update doesn't do";
                    out["previewOnly"] = previewOnly;
                }
            }

            stepOk = out["ok"];

            if( r.value( "ok", false ) && !dry )
            {
                bool sch = what == "updateSch";

                if( r.contains( "ops" ) && !r["ops"].empty() )
                    made.push_back( { sch, r["ops"] } );

                // The dialog's re-linking ends with the board's footprints linked again
                if( sch && opts.value( "relink", false ) )
                {
                    json relink = json::parse( ProjectRelinkFootprints( aBoards[me], aSchs[me], aLibRoot ) );
                    out["relink"] = relink;

                    if( relink.value( "ok", false ) && !relink["ops"].empty() )
                        made.push_back( { false, relink["ops"] } );
                }
            }
        }
        else if( what == "cvpcbSymbols" || what == "cvpcbFootprints" )
        {
            // CvPcb's lists (nothing changes): what native and wasm must agree on
            json r = json::parse( CvpcbSymbols( aSchs[me], aLibRoot, true ) );

            if( r.value( "ok", false ) && what == "cvpcbFootprints" )
            {
                json req = step.value( "request", json::object() );

                if( step.contains( "index" ) && step["index"].get<size_t>() < r["symbols"].size() )
                    req["ref"] = r["symbols"][step["index"].get<size_t>()]["ref"];

                r = json::parse( CvpcbFootprints( aSchs[me], req.dump() ) );
                r["request"] = req;
            }

            out["result"] = r;
            out["ok"] = r.value( "ok", false );
            stepOk = out["ok"];
        }
        else if( what == "assign" )
        {
            // Assign Footprints' Apply: each assignment names a symbol by reference or by its place in
            // CvPcb's list, and its footprint by id or as the first of the symbol's filtered list
            json syms = json::parse( CvpcbSymbols( aSchs[me], aLibRoot, true ) );
            json assignments = json::array();
            std::string why;

            for( const json& a : step.value( "assignments", json::array() ) )
            {
                std::string ref = a.value( "ref", std::string() );

                if( a.contains( "index" ) && syms.value( "ok", false ) && a["index"].get<size_t>() < syms["symbols"].size() )
                    ref = syms["symbols"][a["index"].get<size_t>()]["ref"];

                std::string fpid = a.value( "fpid", std::string() );

                if( a.contains( "first" ) )
                {
                    // the first footprint of the first of these filtered lists that has one
                    json tries = a["first"].is_array() ? a["first"] : json::array( { a["first"] } );

                    for( json req : tries )
                    {
                        req["ref"] = ref;
                        json list = json::parse( CvpcbFootprints( aSchs[me], req.dump() ) );

                        if( list.value( "ok", false ) && !list["footprints"].empty() )
                        {
                            fpid = list["footprints"][0][0].get<std::string>() + ":"
                                   + list["footprints"][0][1].get<std::string>();
                            break;
                        }
                    }

                    if( fpid.empty() )
                    {
                        why = "no footprint for " + ref;
                        break;
                    }
                }

                assignments.push_back( { { "ref", ref }, { "fpid", fpid } } );
            }

            json r = why.empty() ? json::parse( CvpcbAssign( aSchs[me], json{ { "assignments", assignments } }.dump() ) )
                                 : json{ { "ok", false }, { "error", why } };
            r["assignments"] = assignments;
            out["result"] = r;
            out["ok"] = r.value( "ok", false );
            stepOk = out["ok"];

            if( stepOk && r.contains( "ops" ) && !r["ops"].empty() )
                made.push_back( { true, r["ops"] } );
        }
        else if( what == "boardSet" || what == "boardDelete" )
        {
            std::string chosen;
            std::string kiid = footprintKiid( aBoards[me], step.value( "ref", "" ), step.value( "index", 0 ), &chosen );
            out["ref"] = chosen;
            json        r = kiid.empty() ? json{ { "ok", false }, { "error", "no footprint " + step.value( "ref", "" ) } }
                                         : json::parse( what == "boardSet"
                                                                ? EditSetProps( aBoards[me], kiid,
                                                                                step.value( "values", json::object() ).dump() )
                                                                : EditDelete( aBoards[me], json::array( { kiid } ).dump() ) );
            out["result"] = r;
            out["ok"] = r.value( "ok", false );
            stepOk = out["ok"];

            if( stepOk && !r["ops"].empty() )
                made.push_back( { false, r["ops"] } );
        }
        else if( ( what == "itemProperties" || what == "setItemProperties" || what == "propertyKey" )
                 && propertyItems( aBoards[me], step.value( "items", json::object() ) ).empty() )
        {
            // (a board without items of the kind: vias on a two-layer demo)
            out["skipped"] = true;
            out["ok"] = true;
            stepOk = true;
        }
        else if( what == "itemProperties" )
        {
            // M11 d: the Properties panel's list over the items named, the same on every copy
            json lists[3];

            for( int i = 0; i < 3; i++ )
                lists[i] = json::parse( BoardItemProperties( aBoards[i], propertyItems( aBoards[i], step.value( "items", json::object() ) ).dump() ) );

            out["result"] = lists[me];
            out["same"] = lists[0] == lists[1] && lists[1] == lists[2];
            out["ok"] = out["same"].get<bool>() && lists[me].value( "ok", false );
            stepOk = out["ok"];
        }
        else if( what == "setItemProperties" )
        {
            json req = { { "kiids", propertyItems( aBoards[me], step.value( "items", json::object() ) ) },
                         { "values", step.value( "values", json::object() ) } };
            json r = json::parse( BoardSetItemProperties( aBoards[me], req.dump() ) );
            out["result"] = r;
            out["ok"] = r.value( "ok", false ) != step.value( "expectFail", false );
            stepOk = out["ok"];

            if( stepOk && !r["ops"].empty() )
                made.push_back( { false, r["ops"] } );
        }
        else if( what == "propertyKey" )
        {
            // M11 d2: a field or custom property added, removed or renamed on the items named
            json req = { { "kiids", propertyItems( aBoards[me], step.value( "items", json::object() ) ) },
                         { "action", step.value( "action", "" ) },
                         { "name", step.value( "name", "" ) },
                         { "newName", step.value( "newName", "" ) } };
            json r = json::parse( BoardItemPropertyKey( aBoards[me], req.dump() ) );
            out["result"] = r;
            out["ok"] = r.value( "ok", false ) != step.value( "expectFail", false );
            stepOk = out["ok"];

            if( stepOk && !r["ops"].empty() )
                made.push_back( { false, r["ops"] } );
        }
        else if( what == "editTextAndGraphics" )
        {
            // M11 d2: Edit Text and Graphics Properties; "selected" names items as the properties steps do,
            // "layerFilterName" and "layerName" layers by name
            json   req = step.value( "request", json::object() );
            BOARD* board = GetBoard( aBoards[me] );

            if( step.contains( "selected" ) )
                req["filter"]["selected"] = propertyItems( aBoards[me], step["selected"] );

            if( step.contains( "layerFilterName" ) )
                req["filter"]["layer"] = (int) board->GetLayerID( wxString::FromUTF8( step["layerFilterName"].get<std::string>() ) );

            if( step.contains( "layerName" ) )
                req["values"]["layer"] = (int) board->GetLayerID( wxString::FromUTF8( step["layerName"].get<std::string>() ) );

            json r = json::parse( BoardEditTextAndGraphics( aBoards[me], req.dump() ) );
            out["result"] = { { "ok", r.value( "ok", false ) }, { "count", r.value( "count", -1 ) },
                              { "error", r.value( "error", "" ) }, { "ops", r.value( "ops", json::array() ).size() } };
            out["ok"] = r.value( "ok", false ) != step.value( "expectFail", false );
            stepOk = out["ok"];

            if( stepOk && r.value( "ok", false ) && !r["ops"].empty() )
                made.push_back( { false, r["ops"] } );
        }
        else if( what == "textAndGraphicsInfo" )
        {
            // What the dialog shows, the same on every copy
            json infos[3];

            for( int i = 0; i < 3; i++ )
                infos[i] = json::parse( BoardTextAndGraphicsInfo( aBoards[i] ) );

            out["result"] = infos[me];
            out["same"] = infos[0] == infos[1] && infos[1] == infos[2];
            out["ok"] = out["same"].get<bool>() && infos[me].value( "ok", false );
            stepOk = out["ok"];
        }
        else if( what == "stepTrackViaSize"
                 && propertyItems( aBoards[me], step.value( "items", json::object() ) ).empty() )
        {
            // (a board without items of the kind: vias on a two-layer demo)
            out["skipped"] = true;
            out["ok"] = true;
            stepOk = true;
        }
        else if( what == "stepTrackViaSize" )
        {
            // M11 a1: W / Shift+W, ' / \ on the tracks and vias named
            json req = { { "items", propertyItems( aBoards[me], step.value( "items", json::object() ) ) },
                         { "what", step.value( "what", "" ) },
                         { "increase", step.value( "increase", true ) } };
            json r = json::parse( BoardStepTrackViaSize( aBoards[me], req.dump() ) );
            out["result"] = { { "ok", r.value( "ok", false ) }, { "changed", r.value( "changed", -1 ) },
                              { "error", r.value( "error", "" ) }, { "ops", r.value( "ops", json::array() ).size() } };
            out["ok"] = r.value( "ok", false ) != step.value( "expectFail", false );
            stepOk = out["ok"];

            if( stepOk && r.value( "ok", false ) && !r["ops"].empty() )
                made.push_back( { false, r["ops"] } );
        }
        else if( what == "editTracksAndVias" )
        {
            // M11 a1: Edit Track & Via Properties; "selected" names items as the properties steps do,
            // "netOf" a net by an item that has it, "layerFilterName" and "layerName" layers by name
            json   req = step.value( "request", json::object() );
            BOARD* board = GetBoard( aBoards[me] );

            if( step.contains( "selected" ) )
                req["filter"]["selected"] = propertyItems( aBoards[me], step["selected"] );

            if( step.contains( "netOf" ) )
            {
                json named = propertyItems( aBoards[me], step["netOf"] );
                BOARD_ITEM* item = named.empty() ? nullptr
                                                 : board->ResolveItem( KIID( wxString::FromUTF8( named[0].get<std::string>() ) ), true );

                if( auto* connected = dynamic_cast<BOARD_CONNECTED_ITEM*>( item ) )
                    req["filter"]["net"] = std::string( connected->GetNetname().utf8_str() );
            }

            if( step.contains( "layerFilterName" ) )
                req["filter"]["layer"] = (int) board->GetLayerID( wxString::FromUTF8( step["layerFilterName"].get<std::string>() ) );

            if( step.contains( "layerName" ) )
                req["values"]["layer"] = (int) board->GetLayerID( wxString::FromUTF8( step["layerName"].get<std::string>() ) );

            json r = json::parse( BoardEditTracksAndVias( aBoards[me], req.dump() ) );
            out["result"] = { { "ok", r.value( "ok", false ) }, { "count", r.value( "count", -1 ) },
                              { "error", r.value( "error", "" ) }, { "ops", r.value( "ops", json::array() ).size() } };
            out["ok"] = r.value( "ok", false ) != step.value( "expectFail", false )
                        && ( !step.contains( "expectCount" ) || ( r.value( "count", -1 ) > 0 ) == step["expectCount"].get<bool>() );
            stepOk = out["ok"];

            if( stepOk && r.value( "ok", false ) && !r["ops"].empty() )
                made.push_back( { false, r["ops"] } );
        }
        else if( what == "cleanupTracksAndVias" || what == "editTeardrops" )
        {
            // M11 a2: Cleanup Tracks & Vias (a dry run lists the changes, the same on every copy) and Edit
            // Teardrops; "selected", "netOf" and "layerFilterName" as editTracksAndVias' steps
            json   req = step.value( "request", json::object() );
            BOARD* board = GetBoard( aBoards[me] );

            if( step.contains( "selected" ) )
                req["filter"]["selected"] = propertyItems( aBoards[me], step["selected"] );

            if( step.contains( "netOf" ) )
            {
                json named = propertyItems( aBoards[me], step["netOf"] );
                BOARD_ITEM* item = named.empty() ? nullptr
                                                 : board->ResolveItem( KIID( wxString::FromUTF8( named[0].get<std::string>() ) ), true );

                if( auto* connected = dynamic_cast<BOARD_CONNECTED_ITEM*>( item ) )
                    req["filter"]["net"] = std::string( connected->GetNetname().utf8_str() );
            }

            if( step.contains( "layerFilterName" ) )
                req["filter"]["layer"] = (int) board->GetLayerID( wxString::FromUTF8( step["layerFilterName"].get<std::string>() ) );

            const bool cleanup = what == "cleanupTracksAndVias";
            const bool dry = cleanup && req.value( "dryRun", true );
            json       r = json::parse( cleanup ? BoardCleanupTracksAndVias( aBoards[me], req.dump() )
                                                : BoardEditTeardrops( aBoards[me], req.dump() ) );

            out["result"] = { { "ok", r.value( "ok", false ) }, { "count", r.value( "count", -1 ) },
                              { "items", r.value( "items", json::array() ).size() },
                              { "error", r.value( "error", "" ) }, { "ops", r.value( "ops", json::array() ).size() } };
            out["ok"] = r.value( "ok", false ) != step.value( "expectFail", false )
                        && ( !step.contains( "expectCount" ) || ( r.value( "count", -1 ) > 0 ) == step["expectCount"].get<bool>() );

            if( dry && r.value( "ok", false ) )
            {
                // (the other copies' lists of the same request: the same changes)
                bool same = true;

                for( int i = 0; i < 3; i++ )
                {
                    if( i != me )
                        same &= json::parse( BoardCleanupTracksAndVias( aBoards[i], req.dump() ) ).value( "items", json() ) == r["items"];
                }

                out["same"] = same;
                out["ok"] = out["ok"].get<bool>() && same;
            }

            stepOk = out["ok"];

            if( stepOk && r.value( "ok", false ) && !r["ops"].empty() )
                made.push_back( { false, r["ops"] } );
        }
        else if( what == "teardropsInfo" )
        {
            json infos[3];

            for( int i = 0; i < 3; i++ )
                infos[i] = json::parse( BoardTeardropsInfo( aBoards[i] ) );

            out["result"] = infos[me];
            out["same"] = infos[0] == infos[1] && infos[1] == infos[2];
            out["ok"] = out["same"].get<bool>() && infos[me].value( "ok", false );
            stepOk = out["ok"];
        }
        else if( what == "tracksAndViasInfo" )
        {
            // What the dialog shows, the same on every copy
            json infos[3];

            for( int i = 0; i < 3; i++ )
                infos[i] = json::parse( BoardTracksAndViasInfo( aBoards[i] ) );

            out["result"] = infos[me];
            out["same"] = infos[0] == infos[1] && infos[1] == infos[2];
            out["ok"] = out["same"].get<bool>() && infos[me].value( "ok", false );
            stepOk = out["ok"];
        }
        else if( ( what == "padProperties" || what == "setPadProperties" || what == "padSettings" )
                 && padKiids( aBoards[me], step.value( "pad", json::object() ) ).empty() )
        {
            // (a board without pads of the kind: no flipped footprint)
            out["skipped"] = true;
            out["ok"] = true;
            stepOk = true;
        }
        else if( what == "padProperties" )
        {
            // M11 d3: what the Pad Properties dialog shows, the same on every copy
            json infos[3];

            for( int i = 0; i < 3; i++ )
            {
                std::string kiid = padKiids( aBoards[i], step["pad"] ).front().get<std::string>();
                infos[i] = json::parse( BoardPadProperties( aBoards[i], kiid ) );
            }

            out["result"] = infos[me];
            out["same"] = infos[0] == infos[1] && infos[1] == infos[2];
            out["ok"] = out["same"].get<bool>() && infos[me].value( "ok", false );
            stepOk = out["ok"];
        }
        else if( what == "setPadProperties" )
        {
            // M11 d3: the dialog's controls as the page sends them: what it showed, "controls" merged in, the F.Cu
            // layer and the edit layers "layers" names (by layer id) with their changes merged in
            std::string kiid = padKiids( aBoards[me], step["pad"] ).front().get<std::string>();
            json        shown = json::parse( BoardPadProperties( aBoards[me], kiid ) );
            json        controls = shown["controls"];

            controls.merge_patch( step.value( "controls", json::object() ) );

            json layers = json::array();
            json edits = step.value( "layers", json::object() );
            json front;

            for( const json& l : shown["controls"]["layers"] )
            {
                if( l["layer"] == 0 )
                    front = l;
            }

            auto layerWith = [&]( int aLayer )
            {
                for( const json& l : shown["controls"]["layers"] )
                {
                    if( l["layer"] == aLayer )
                        return l;
                }

                json l = front;
                l["layer"] = aLayer;
                return l;
            };

            json f = layerWith( 0 );

            if( edits.contains( "0" ) )
                f.merge_patch( edits["0"] );

            layers.push_back( f );

            for( const auto& [id, change] : edits.items() )
            {
                if( id == "0" )
                    continue;

                json l = layerWith( std::stoi( id ) );
                l.merge_patch( change );
                layers.push_back( l );
            }

            controls["layers"] = layers;

            json req = { { "kiid", kiid }, { "controls", controls }, { "check", step.value( "check", false ) } };
            json r = json::parse( BoardSetPadProperties( aBoards[me], req.dump() ) );

            out["result"] = { { "ok", r.value( "ok", false ) },
                              { "error", r.value( "error", "" ) },
                              { "errors", r.value( "errors", json::array() ) },
                              { "warnings", r.value( "warnings", json::array() ) },
                              { "ops", r.value( "ops", json::array() ).size() } };
            out["ok"] = r.value( "ok", false ) != step.value( "expectFail", false )
                        && ( !step.value( "check", false ) || r.value( "ops", json::array() ).empty() );
            stepOk = out["ok"];

            if( stepOk && r.value( "ok", false ) && !r["ops"].empty() )
                made.push_back( { false, r["ops"] } );
        }
        else if( what == "padSettings" )
        {
            // M11 d3: Push Pad Properties ("push": "sameFootprints", "filters"), or Copy Pad Properties to Default
            // and Paste Default Pad Properties to Selected ("paste": onto the pads "to" names) in one step
            std::string kiid = padKiids( aBoards[me], step["pad"] ).front().get<std::string>();
            json        r;

            if( step.value( "action", "" ) == "push" )
            {
                json req = { { "action", "push" },
                             { "kiid", kiid },
                             { "sameFootprints", step.value( "sameFootprints", false ) },
                             { "filters", step.value( "filters", json::object() ) } };
                r = json::parse( BoardPadSettings( aBoards[me], req.dump() ) );
            }
            else
            {
                json copy = json::parse( BoardPadSettings( aBoards[me], json{ { "action", "copy" }, { "kiid", kiid } }.dump() ) );
                json req = { { "action", "paste" },
                             { "kiids", padKiids( aBoards[me], step.value( "to", json::object() ) ) },
                             { "buffer", copy.value( "buffer", json::object() ) } };
                r = json::parse( BoardPadSettings( aBoards[me], req.dump() ) );
            }

            out["result"] = { { "ok", r.value( "ok", false ) },
                              { "error", r.value( "error", "" ) },
                              { "count", r.value( "count", -1 ) },
                              { "ops", r.value( "ops", json::array() ).size() } };
            out["ok"] = r.value( "ok", false ) != step.value( "expectFail", false );
            stepOk = out["ok"];

            if( stepOk && r.value( "ok", false ) && !r["ops"].empty() )
                made.push_back( { false, r["ops"] } );
        }
        else if( what == "decouplingLinks" )
        {
            // The schematic's decoupling links (nothing changes): every copy must list the same
            json lists[3];

            for( int i = 0; i < 3; i++ )
                lists[i] = json::parse( SchListDecouplingLinks( aSchs[i] ) );

            out["result"] = { { "links", lists[me] } };
            out["linksSame"] = lists[0] == lists[1] && lists[1] == lists[2];
            out["ok"] = out["linksSame"];
            stepOk = out["ok"];
        }
        else if( what == "decouplingSet" )
        {
            // A capacitor symbol's "Decouples" field, as the page's pick tool sets it: one op group. The
            // capacitor and its claim by reference, or as the n-th of the board's decoupling candidates
            // (DecouplingCandidates, wrapping round) with its first part and, for "pin", its first pad
            // on the supply net ("bad": a pin the part does not have)
            std::string ref = step.value( "ref", "" );
            std::string claim = step.value( "claim", "" );

            if( step.contains( "candidate" ) )
            {
                json caps = json::parse( DecouplingCandidates( aBoards[me] ) )["caps"];

                if( caps.empty() )
                    throw std::runtime_error( "the board has no decoupling candidates" );

                const json& cap = caps[step["candidate"].get<size_t>() % caps.size()];
                const json& part = cap["candidates"][0];
                ref = cap["ref"].get<std::string>();
                claim = part["ref"].get<std::string>();

                if( step.value( "pin", json( false ) ) == json( "bad" ) )
                    claim += ":999";
                else if( step.value( "pin", json( false ) ) == json( true ) )
                    claim += ":" + part["pads"][0].get<std::string>();

                if( step.value( "clear", false ) )
                    claim.clear();
            }

            out["ref"] = ref;
            out["claim"] = claim;
            json              found = json::parse( SchFindSymbols( aSchs[me], json::array( { ref } ).dump() ) );
            json              r = found.empty()
                                          ? json{ { "ok", false }, { "error", "no symbol " + ref } }
                                          : json::parse( SchEditSetField(
                                                    aSchs[me], found[0]["uuid"].get<std::string>(),
                                                    json{ { "name", DECOUPLES_FIELD }, { "text", claim } }.dump() ) );
            out["result"] = r;
            out["ok"] = r.value( "ok", false );
            stepOk = out["ok"];

            if( stepOk && !r["ops"].empty() )
                made.push_back( { true, r["ops"] } );
        }
        else if( what == "boardFields" )
        {
            // A footprint's fields (the board's "Decouples"), as the board's suggester sets them; the
            // footprint by reference or as the n-th decoupling candidate (its first part, "Decouples")
            std::string chosen;
            std::string ref = step.value( "ref", "" );
            json        fields = step.value( "fields", json::object() );

            if( step.contains( "candidate" ) )
            {
                json caps = json::parse( DecouplingCandidates( aBoards[me] ) )["caps"];

                if( caps.empty() )
                    throw std::runtime_error( "the board has no decoupling candidates" );

                const json& cap = caps[step["candidate"].get<size_t>() % caps.size()];
                ref = cap["ref"].get<std::string>();
                fields[DECOUPLES_FIELD] = cap["candidates"][0]["ref"];
            }

            std::string kiid = footprintKiid( aBoards[me], ref, 0, &chosen );
            json        r = kiid.empty() ? json{ { "ok", false }, { "error", "no footprint " + step.value( "ref", "" ) } }
                                         : json::parse( EditSetFields(
                                                   aBoards[me],
                                                   json::array( { { { "kiid", kiid }, { "fields", fields } } } )
                                                           .dump() ) );
            out["ref"] = chosen;
            out["claim"] = fields.value( DECOUPLES_FIELD, json() );
            out["result"] = r;
            out["ok"] = r.value( "ok", false );
            stepOk = out["ok"];

            if( stepOk && !r["ops"].empty() )
                made.push_back( { false, r["ops"] } );
        }
        else if( what == "fieldsTable" )
        {
            // The Symbol Fields Table: opened (or as it is), its actions; a "row" in an action names
            // the n-th row of the table as it is before the actions (its items' keys); with "apply",
            // the edits applied (one op group). Nothing changes otherwise.
            json r = step.contains( "open" ) ? json::parse( SchFieldsTableOpen( aSchs[me], step["open"].dump() ) )
                                             : json::parse( SchFieldsTableView( aSchs[me] ) );

            if( r.value( "ok", false ) && step.contains( "actions" ) )
            {
                json actions = step["actions"];

                for( json& a : actions )
                {
                    for( auto& [key, arg] : a.items() )
                    {
                        if( arg.is_object() && arg.contains( "row" ) )
                        {
                            size_t row = arg["row"].get<size_t>();
                            arg["keys"] = row < r["rows"].size() ? r["rows"][row]["keys"] : json::array();
                            arg.erase( "row" );
                        }
                    }
                }

                r = json::parse( SchFieldsTableDo( aSchs[me], json{ { "do", actions } }.dump() ) );
                out["actions"] = actions;
            }

            if( r.value( "ok", false ) && step.value( "apply", false ) )
            {
                json a = json::parse( SchFieldsTableApply( aSchs[me] ) );
                out["apply"] = a;

                if( !a.value( "ok", false ) )
                    r = a;
                else if( !a["ops"].empty() )
                    made.push_back( { true, a["ops"] } );

                if( a.value( "ok", false ) )
                    r = json::parse( SchFieldsTableView( aSchs[me] ) );
            }

            if( r.value( "ok", false ) && step.contains( "export" ) )
                out["export"] = json::parse( SchFieldsTableExport( aSchs[me], step["export"].dump() ) );

            out["result"] = r;
            out["ok"] = r.value( "ok", false ) || step.value( "expectFail", false );
            stepOk = out["ok"];
        }
        else if( what == "bom" || what == "bomXml" )
        {
            // kicad-cli's BOM exports on every copy: they must agree
            json texts[3];

            for( int i = 0; i < 3; i++ )
            {
                texts[i] = json::parse( what == "bom" ? SchBomJob( aSchs[i], step.value( "options", json::object() ).dump() )
                                                     : SchBomXml( aSchs[i] ) );

                // The XML's header names the copy's file and the time: left out
                if( what == "bomXml" && texts[i].contains( "text" ) )
                {
                    std::string t = texts[i]["text"];

                    for( const char* tag : { "date", "source" } )
                    {
                        std::string open = std::string( "<" ) + tag + ">", close = std::string( "</" ) + tag + ">";
                        size_t      a = t.find( open ), b = t.find( close );

                        if( a != std::string::npos && b != std::string::npos && b > a )
                            t.erase( a + open.size(), b - a - open.size() );
                    }

                    texts[i]["text"] = t;
                }
            }

            out["result"] = texts[me];
            out["bomSame"] = texts[0]["text"] == texts[1]["text"] && texts[1]["text"] == texts[2]["text"];
            out["ok"] = texts[me].value( "ok", false ) && out["bomSame"].get<bool>();
            stepOk = out["ok"];
        }
        else if( what == "bomPreset" )
        {
            json r = json::parse( SchBomPresetSave( aSchs[me], step.value( "preset", json::object() ).dump() ) );
            out["result"] = r;
            out["presets"] = json::parse( SchBomPresets( aSchs[me] ) );
            out["ok"] = r.value( "ok", false ) || step.value( "expectFail", false );
            stepOk = out["ok"];

            if( stepOk && !r["ops"].empty() )
                made.push_back( { true, r["ops"] } );
        }
        else if( what == "projectSetup" )
        {
            // M10 d2: a Schematic Setup change of a piece the board shares (project_pieces.h): the
            // schematic's group, then the same change to the board, as the page sends both
            json req = { { "kiid", step.value( "kiid", "" ) },
                         { "changes", withNet( step.value( "changes", json::object() ), pickedNet ) } };
            json rs = json::parse( SchSetupSet( aSchs[me], req.dump() ) );
            json rb = json::parse( BoardProjectPieceSet( aBoards[me], req.dump() ) );
            out["sch"] = rs;
            out["board"] = rb;

            if( step.value( "expectFail", false ) )
            {
                out["ok"] = !rs.value( "ok", false ) && !rb.value( "ok", false );
                stepOk = out["ok"];
            }
            else
            {
                out["ok"] = rs.value( "ok", false ) && rb.value( "ok", false );
                stepOk = out["ok"];

                if( stepOk && !rs["ops"].empty() )
                    made.push_back( { true, rs["ops"] } );

                if( stepOk && !rb["ops"].empty() )
                    made.push_back( { false, rb["ops"] } );
            }
        }
        else if( what == "boardOnly" )
        {
            // M11 e2: a Board Setup page the schematic has no part in (board_setup.h): the board's group alone
            json req = { { "kiid", step.value( "kiid", "" ) }, { "changes", step.value( "changes", json::object() ) } };
            json rb = json::parse( BoardProjectPieceSet( aBoards[me], req.dump() ) );
            out["board"] = rb;
            out["ok"] = rb.value( "ok", false ) != step.value( "expectFail", false );

            // M11 f5: the refusal's message
            if( step.contains( "expectError" ) && rb.value( "error", json( "" ) ) != step["expectError"] )
            {
                out["ok"] = false;
                out["expected"] = step["expectError"];
            }

            stepOk = out["ok"];

            if( stepOk && !rb["ops"].empty() )
                made.push_back( { false, rb["ops"] } );
        }
        else if( what == "boardEmbed" )
        {
            // M11 e3b: Board Setup's Embedded Files' Add File: the board's group alone
            json req = { { "name", step.value( "name", "" ) }, { "data", step.value( "data", "" ) } };
            json rb = json::parse( BoardEmbeddedFileAdd( aBoards[me], req.dump() ) );
            out["board"] = rb;
            out["ok"] = rb.value( "ok", false ) != step.value( "expectFail", false );
            stepOk = out["ok"];

            if( stepOk && !rb["ops"].empty() )
                made.push_back( { false, rb["ops"] } );
        }
        else if( what == "boardSetup" )
        {
            // M11 e1: a Board Setup change of a shared piece: the board's group, then the same change to the
            // schematic, as Board Setup sends both (the reverse of projectSetup)
            json req = { { "kiid", step.value( "kiid", "" ) },
                         { "changes", withNet( step.value( "changes", json::object() ), pickedNet ) } };
            json rb = json::parse( BoardProjectPieceSet( aBoards[me], req.dump() ) );
            json rs = json::parse( SchSetupSet( aSchs[me], req.dump() ) );
            out["board"] = rb;
            out["sch"] = rs;

            if( step.value( "expectFail", false ) )
            {
                // (and the board's refusal is the schematic's: KiCad's one check)
                out["ok"] = !rb.value( "ok", false ) && !rs.value( "ok", false )
                            && rb.value( "error", "" ) == rs.value( "error", "" );
                stepOk = out["ok"];
            }
            else
            {
                out["ok"] = rb.value( "ok", false ) && rs.value( "ok", false );
                stepOk = out["ok"];

                if( stepOk && !rb["ops"].empty() )
                    made.push_back( { false, rb["ops"] } );

                if( stepOk && !rs["ops"].empty() )
                    made.push_back( { true, rs["ops"] } );
            }
        }
        else if( what == "pcbDrc" )
        {
            // M11 f1: the DRC panel (pcb_drc.h) on copy `me`. "action": "run" (opts "parity", "allTrackErrors";
            // "compareJob": the server's job on the copy as it saves must find the same per check), "report",
            // "exclude" (the first "pick" {"list", "code", "count"} violation(s), or every one of "rule";
            // "exclude", "comment"), "show" (copy "from"'s last report shown here), "clear", "save" ("format")
            namespace fs = std::filesystem;
            const std::string action = step.value( "action", "report" );
            json              r;

            out["action"] = action;

            if( action == "run" )
            {
                r = json::parse( PcbDrcRun( aBoards[me], step.value( "parity", false ) ? aSchs[me] : 0,
                                            step.value( "opts", json::object() ).dump() ) );
            }
            else if( action == "report" )
            {
                r = json::parse( PcbDrcReport( aBoards[me] ) );
            }
            else if( action == "show" )
            {
                const json& from = drcReports[idx( step.value( "from", "a" ) )];
                r = json::parse( PcbDrcShow( aBoards[me], from.dump() ) );
                out["sameAsFrom"] = drcSummary( r ) == drcSummary( from );
                stepOk = out["sameAsFrom"].get<bool>();
            }
            else if( action == "clear" )
            {
                PcbDrcClear( aBoards[me] );
                r = json::parse( PcbDrcReport( aBoards[me] ) );
            }
            else if( action == "save" )
            {
                json saved = json::parse(
                        PcbDrcSaveReport( aBoards[me], json{ { "format", step.value( "format", "text" ) } }.dump() ) );
                std::string text = saved.value( "text", "" );
                out["saved"] = { { "ok", saved.value( "ok", false ) },
                                 { "kicad", text.find( "** Drc report for " ) != std::string::npos
                                                    || text.find( "\"$schema\"" ) != std::string::npos } };
                r = json::parse( PcbDrcReport( aBoards[me] ) );
            }
            else if( action == "exclude" )
            {
                json        keys = json::array();
                const json& mine = drcReports[me];

                if( step.contains( "rule" ) )
                {
                    for( const json& v : mine.value( "violations", json::array() ) )
                    {
                        // (as the panel's Exclude all violations of rule: those not excluded yet; Remove all
                        // exclusions for violations of rule with "exclude": false)
                        if( v.value( "rule", "" ) == step["rule"].get<std::string>()
                            && v.value( "excluded", false ) != step.value( "exclude", true ) )
                        {
                            keys.push_back( v["key"] );
                        }
                    }
                }
                else
                {
                    json        pick = step.value( "pick", json::object() );
                    std::string list = pick.value( "list", "violations" );
                    int         n = pick.value( "count", 1 );
                    bool        excluded = !step.value( "exclude", true ) || pick.value( "excluded", false );

                    for( const json& v : mine.value( list, json::array() ) )
                    {
                        if( (int) keys.size() < n && v.value( "code", "" ) == pick.value( "code", "" )
                            && v.value( "excluded", false ) == excluded )
                        {
                            keys.push_back( v["key"] );
                        }
                    }
                }

                if( step.value( "staleKey", false ) )
                    keys = json::array( { "AAAA" } );

                r = json::parse( PcbDrcExclude( aBoards[me], json{ { "keys", keys },
                                                                   { "exclude", step.value( "exclude", true ) },
                                                                   { "comment", step.value( "comment", "" ) } }.dump() ) );
                out["keys"] = keys.size();

                // (a pick that finds nothing tests nothing)
                if( keys.empty() )
                    stepOk = false;

                if( r.value( "ok", false ) && !r["ops"].empty() )
                    made.push_back( { false, r["ops"] } );
            }

            if( r.value( "ok", false ) )
                drcReports[me] = r;

            out["drc"] = drcSummary( r );
            stepOk = stepOk && r.value( "ok", false ) != step.value( "expectFail", false );

            if( step.contains( "expectExcluded" ) )
                stepOk = stepOk && r.value( "excluded", -1 ) == step["expectExcluded"].get<int>();

            if( step.value( "expectViolations", false ) )
                stepOk = stepOk && r.value( "errors", 0 ) + r.value( "warnings", 0 ) > 0;

            if( step.contains( "expectIgnored" ) )
            {
                bool listed = false, shown = false;

                for( const json& i : r.value( "ignored", json::array() ) )
                    listed |= i.value( "code", "" ) == step["expectIgnored"].get<std::string>();

                for( const json& v : r.value( "violations", json::array() ) )
                    shown |= v.value( "code", "" ) == step["expectIgnored"].get<std::string>();

                stepOk = stepOk && listed && !shown;
            }

            if( step.value( "expectSaved", false ) )
                stepOk = stepOk && out["saved"].value( "ok", false ) && out["saved"].value( "kicad", false );

            // The server's DRC job (job-worker.ts) on the copy as it saves: the same checks found, the same
            // exclusions
            if( step.value( "compareJob", false ) )
            {
                BOARD*      live = GetBoard( aBoards[me] );
                std::string stem = fs::path( live->GetFileName().ToStdString() ).stem().string();
                fs::path    dir = fs::temp_directory_path()
                               / ( "sharedcopper-sync-pcbdrc-" + std::to_string( steps.size() ) + "-"
                                   + std::to_string( me ) );
                std::string projectFile;

                for( int i = 0; i < 3; i++ )
                {
                    std::string text = BoardProjectFileText( aBoards[i] );

                    if( i == me )
                        projectFile = text;
                }

                wxString err;
                fs::remove_all( dir );
                fs::create_directories( dir );
                std::ofstream( dir / ( stem + ".kicad_pro" ), std::ios::binary ) << projectFile;
                json job;

                if( !UpgradeSave( aBoards[me], wxString::FromUTF8( ( dir / ( stem + ".kicad_pcb" ) ).string() ), &err,
                                  true ) )
                {
                    job = { { "error", "save: " + err.ToStdString() } };
                }
                else if( int h = LoadBoard( wxString::FromUTF8( ( dir / ( stem + ".kicad_pcb" ) ).string() ), &err ) )
                {
                    RunDrc( h, false, wxString() );
                    job = json::parse( PcbDrcReport( h ) );
                    FreeBoard( h );
                }
                else
                {
                    job = { { "error", "load: " + err.ToStdString() } };
                }

                json mineSummary = drcSummary( r ), jobSummary = drcSummary( job );
                mineSummary.erase( "parity" );
                jobSummary.erase( "parity" );
                out["jobSame"] = mineSummary == jobSummary;

                // (a mismatch keeps the project file the job read)
                if( !out["jobSame"].get<bool>() )
                {
                    out["job"] = jobSummary;
                    out["jobProject"] = projectFile;
                }

                fs::remove_all( dir );

                stepOk = stepOk && out["jobSame"].get<bool>();
            }

            out["ok"] = stepOk;
        }
        else if( what == "pcbInspect" )
        {
            // M11 f2: Find and the net inspector (pcb_find.h, pcb_net_inspector.h) on copy `me`. "action":
            // "find" ("options"; "net": true searches for the picked net's name), "nets", "rename" ("name"),
            // "delete", "stats" (M11 f3: Board Statistics with "options"; KiCad's JSON report kept for the
            // oracle), "clearance" ("items": "pads" (two pads of one footprint on different nets) or "tracks"
            // (two tracks on one layer, different nets)), "constraints" ("item": "track" | "via" | "pad"),
            // "drcItem" (the first violation of the last DRC run that has an Inspect entry), each with
            // "expectText" (a line of a page has it); "pick": {"minPads"} picks the first net of the inspector's list with at least that many
            // pads (no hierarchical path, not unconnected-(...), not GND: the steps rename to it) for what follows. "compareFresh": the board as
            // the copy saves it, loaded again, gives the same hits or nets.
            namespace fs = std::filesystem;
            const std::string action = step.value( "action", "nets" );
            json              r;
            std::string       itemA;
            std::string       itemB;

            out["action"] = action;

            // (the reports' items, picked on this copy; the same KIIDs on every copy and a fresh load)
            if( action == "clearance" || action == "constraints" )
            {
                BOARD*            board = GetBoard( aBoards[me] );
                const std::string what = step.value( action == "clearance" ? "items" : "item", "" );

                if( what == "pads" )
                {
                    for( FOOTPRINT* fp : board->Footprints() )
                    {
                        PAD* first = nullptr;

                        for( PAD* pad : fp->Pads() )
                        {
                            if( pad->GetNetCode() <= 0 )
                                continue;

                            if( !first )
                                first = pad;
                            else if( pad->GetNetCode() != first->GetNetCode() )
                            {
                                itemA = first->m_Uuid.AsStdString();
                                itemB = pad->m_Uuid.AsStdString();
                                break;
                            }
                        }

                        if( !itemB.empty() )
                            break;
                    }
                }
                else if( what == "tracks" )
                {
                    PCB_TRACK* first = nullptr;

                    for( PCB_TRACK* t : board->Tracks() )
                    {
                        if( t->Type() != PCB_TRACE_T || t->GetNetCode() <= 0 )
                            continue;

                        if( !first )
                            first = t;
                        else if( first->GetLayer() == t->GetLayer() && first->GetNetCode() != t->GetNetCode() )
                        {
                            itemA = first->m_Uuid.AsStdString();
                            itemB = t->m_Uuid.AsStdString();
                            break;
                        }
                    }
                }
                else if( what == "pad" )
                {
                    for( FOOTPRINT* fp : board->Footprints() )
                    {
                        if( !fp->Pads().empty() )
                        {
                            itemA = fp->Pads().front()->m_Uuid.AsStdString();
                            break;
                        }
                    }
                }
                else
                {
                    for( PCB_TRACK* t : board->Tracks() )
                    {
                        if( ( what == "track" && t->Type() == PCB_TRACE_T ) || ( what == "via" && t->Type() == PCB_VIA_T ) )
                        {
                            itemA = t->m_Uuid.AsStdString();
                            break;
                        }
                    }
                }

                out["items"] = json::array( { itemA, itemB } );
                stepOk = !itemA.empty() && ( action == "constraints" || !itemB.empty() );
            }

            if( step.contains( "pick" ) )
            {
                json nets = json::parse( PcbNetInspector( aBoards[me] ) );
                pickedNet.clear();

                for( const json& n : nets.value( "nets", json::array() ) )
                {
                    std::string name = n.value( "name", "" );

                    if( n.value( "pads", 0 ) >= step["pick"].value( "minPads", 2 ) && name.find( '/' ) == std::string::npos
                        && name.rfind( "unconnected-", 0 ) != 0 && name != "GND" )
                    {
                        pickedNet = name;
                        break;
                    }
                }

                out["picked"] = pickedNet;
                stepOk = !pickedNet.empty();
            }

            auto run = [&]( int aHandle ) -> json
            {
                if( action == "find" )
                {
                    json opts = step.value( "options", json::object() );

                    if( step.value( "net", false ) )
                        opts["find"] = pickedNet;

                    return json::parse( PcbFind( aHandle, opts.dump() ) );
                }

                if( action == "stats" )
                    return json::parse( PcbBoardStatistics( aHandle, step.value( "options", json::object() ).dump() ) );

                if( action == "clearance" )
                    return json::parse( PcbInspectClearance( aHandle, json{ { "a", itemA }, { "b", itemB } }.dump() ) );

                if( action == "constraints" )
                    return json::parse( PcbInspectConstraints( aHandle, json{ { "item", itemA } }.dump() ) );

                return json::parse( PcbNetInspector( aHandle ) );
            };

            // (what a run compares: hits by kind and item, markers left out as a saved board has none; nets
            // with their figures)
            auto summary = [&]( const json& aR ) -> json
            {
                if( action == "find" )
                {
                    json s = json::array();

                    for( const json& h : aR.value( "hits", json::array() ) )
                    {
                        if( h.value( "kind", "" ) != "marker" )
                            s.push_back( { h.value( "kind", "" ), h.value( "kiid", h.value( "net", "" ) ) } );
                    }

                    return s;
                }

                if( action == "clearance" || action == "constraints" || action == "drcItem" )
                    return aR.value( "pages", json::array() );

                if( action == "stats" )
                {
                    // KiCad's JSON report without its metadata (the date, the file names)
                    json s = aR.value( "json", json::object() );
                    s.erase( "metadata" );
                    return s;
                }

                json s = aR.value( "nets", json::array() );

                // (net codes are each copy's own)
                for( json& n : s )
                {
                    n.erase( "layers" );
                    n.erase( "code" );
                }

                return s;
            };

            if( action == "stats" )
            {
                r = run( aBoards[me] );
                out["stats"] = summary( r );
                out["options"] = step.value( "options", json::object() );
            }
            else if( action == "clearance" || action == "constraints" || action == "drcItem" )
            {
                if( action == "drcItem" )
                {
                    json        codes = json::parse( PcbInspectDrcCodes() );
                    json        report = json::parse( PcbDrcReport( aBoards[me] ) );
                    std::string key;

                    for( const json& v : report.value( "violations", json::array() ) )
                    {
                        if( codes.contains( v.value( "code", "" ) ) )
                        {
                            key = v.value( "key", "" );
                            out["code"] = v.value( "code", "" );
                            break;
                        }
                    }

                    stepOk = !key.empty();
                    r = json::parse( PcbInspectDrcItem( aBoards[me], json{ { "key", key } }.dump() ) );
                }
                else
                {
                    r = run( aBoards[me] );
                }

                out["result"] = r;

                if( step.contains( "expectText" ) )
                {
                    const std::string want = step["expectText"].get<std::string>();
                    bool              found = false;
                    auto              scan = [&]( const json& aLines )
                    {
                        for( const json& line : aLines )
                            found = found || line.get<std::string>().find( want ) != std::string::npos;
                    };

                    for( const json& page : r.value( "pages", json::array() ) )
                    {
                        scan( page.value( "lines", json::array() ) );

                        for( const json& layer : page.value( "layers", json::array() ) )
                            scan( layer.value( "lines", json::array() ) );
                    }

                    out["found"] = found;
                    stepOk = stepOk && found;
                }
            }
            else if( action == "find" || action == "nets" )
            {
                r = run( aBoards[me] );

                if( action == "find" )
                {
                    out["hits"] = r.value( "hits", json::array() ).size();
                    out["kinds"] = json::object();

                    for( const json& h : r.value( "hits", json::array() ) )
                        out["kinds"][h.value( "kind", "" )] = out["kinds"].value( h.value( "kind", "" ), 0 ) + 1;

                    if( step.contains( "expectHits" ) )
                        stepOk = stepOk && out["hits"].get<int>() == step["expectHits"].get<int>();

                    if( step.value( "expectSome", false ) )
                        stepOk = stepOk && out["hits"].get<int>() > 0;
                }
                else
                {
                    out["inspector"] = r;
                    out["nets"] = r.value( "nets", json::array() ).size();
                }
            }
            else if( action == "rename" || action == "delete" )
            {
                json req = { { "net", pickedNet } };

                if( action == "rename" )
                    req["name"] = step.value( "name", "" );

                r = json::parse( action == "rename" ? PcbNetRename( aBoards[me], req.dump() )
                                                    : PcbNetDelete( aBoards[me], req.dump() ) );
                out["result"] = r;

                if( r.value( "ok", false ) && !r["ops"].empty() )
                    made.push_back( { false, r["ops"] } );

                if( action == "rename" && r.value( "ok", false ) )
                    pickedNet = r.value( "name", pickedNet );
            }

            stepOk = stepOk && r.value( "ok", false ) != step.value( "expectFail", false );

            if( step.value( "compareFresh", false ) )
            {
                BOARD*      live = GetBoard( aBoards[me] );
                std::string stem = fs::path( live->GetFileName().ToStdString() ).stem().string();
                fs::path    dir = fs::temp_directory_path()
                               / ( "sharedcopper-sync-inspect-" + std::to_string( steps.size() ) + "-"
                                   + std::to_string( me ) );
                wxString    err;
                json        fresh;

                fs::remove_all( dir );
                fs::create_directories( dir );
                std::ofstream( dir / ( stem + ".kicad_pro" ), std::ios::binary ) << BoardProjectFileText( aBoards[me] );

                if( !UpgradeSave( aBoards[me], wxString::FromUTF8( ( dir / ( stem + ".kicad_pcb" ) ).string() ), &err,
                                  true ) )
                {
                    fresh = { { "error", "save: " + err.ToStdString() } };
                }
                else if( int h = LoadBoard( wxString::FromUTF8( ( dir / ( stem + ".kicad_pcb" ) ).string() ), &err ) )
                {
                    fresh = run( h );
                    FreeBoard( h );
                }
                else
                {
                    fresh = { { "error", "load: " + err.ToStdString() } };
                }

                fs::remove_all( dir );
                out["freshSame"] = summary( r ) == summary( fresh );

                if( !out["freshSame"].get<bool>() )
                {
                    out["mine"] = summary( r );
                    out["fresh"] = summary( fresh );
                }

                stepOk = stepOk && out["freshSame"].get<bool>();
            }

            out["ok"] = stepOk;
        }
        else if( what == "drc" )
        {
            // M11 e1: DRC as the server's job runs it (job-worker.ts): the board as the copy saves it, loaded
            // fresh with the board's project file next to it (its net classes as the steps left them); the
            // oracle runs kicad-cli's DRC on the same two files
            namespace fs = std::filesystem;
            BOARD*      live = GetBoard( aBoards[me] );
            std::string stem = fs::path( live->GetFileName().ToStdString() ).stem().string();
            fs::path    dir = fs::temp_directory_path()
                           / ( "sharedcopper-sync-drc-" + std::to_string( steps.size() ) + "-" + std::to_string( me ) );
            // (the harness' board and schematic share one PROJECT: the board writes its settings into it on every
            // copy, as each copy's schematic fingerprint holds them)
            std::string projectFile;

            for( int i = 0; i < 3; i++ )
            {
                std::string text = BoardProjectFileText( aBoards[i] );

                if( i == me )
                    projectFile = text;
            }

            wxString    err;
            fs::remove_all( dir );
            fs::create_directories( dir );
            std::ofstream( dir / ( stem + ".kicad_pro" ), std::ios::binary ) << projectFile;
            json summary;

            if( !UpgradeSave( aBoards[me], wxString::FromUTF8( ( dir / ( stem + ".kicad_pcb" ) ).string() ), &err, true ) )
            {
                summary = { { "error", "save: " + err.ToStdString() } };
            }
            else if( int h = LoadBoard( wxString::FromUTF8( ( dir / ( stem + ".kicad_pcb" ) ).string() ), &err ) )
            {
                // M11 e3: the board file's pages read the same from the saved file as from the copy
                json now = json::parse( BoardProjectPieces( aBoards[me] ) )["pieces"];
                json loaded = json::parse( BoardProjectPieces( h ) )["pieces"];
                json differ = json::array();

                for( const char* kiid : { "board-stackup", "board-layers", "board-finish", "board-mask-paste",
                                          "board-drill-chart", "board-formatting", "board-zones", "board-via-stacks",
                                          "board-tuning-profiles", "board-component-classes", "board-embedded-files",
                                          "board-layer-pairs", "board-layer-presets", "board-viewports" } )
                {
                    if( now[kiid] != loaded[kiid] )
                        differ.push_back( { { "kiid", kiid }, { "copy", now[kiid] }, { "file", loaded[kiid] } } );
                }

                // M11 f6: "reloadPointers": {"<kiid>": [JSON pointers]} of the project file's pieces read the same
                // from the saved project file
                const json reloadPointers = withNet( step.value( "reloadPointers", json::object() ), pickedNet );

                for( const auto& [kiid, pointers] : reloadPointers.items() )
                {
                    for( const json& pointer : pointers )
                    {
                        json::json_pointer ptr( pointer.get<std::string>() );
                        json copy = now[kiid].contains( ptr ) ? now[kiid][ptr] : json();
                        json file = loaded[kiid].contains( ptr ) ? loaded[kiid][ptr] : json();

                        if( copy != file )
                            differ.push_back( { { "kiid", kiid }, { "pointer", pointer }, { "copy", copy }, { "file", file } } );
                    }
                }

                out["reloadDiffers"] = differ;
                summary = json::parse( RunDrc( h, false, wxString::FromUTF8( ( dir / "drc.json" ).string() ) ), nullptr, false );
                FreeBoard( h );
            }
            else
            {
                summary = { { "error", "load: " + err.ToStdString() } };
            }

            std::ifstream      in( dir / "drc.json", std::ios::binary );
            std::ostringstream text;
            text << in.rdbuf();
            in.close();
            fs::remove_all( dir );
            json report = json::parse( text.str(), nullptr, false );

            // (what differs between runs and sides: the time, the file's path, the timings, the order the DRC's
            // threads found things in, and which ones of a type it kept once it reached the type's limit:
            // DRC_ENGINE reports at most ERROR_LIMIT (199) or EXTENDED_ERROR_LIMIT (499) of one type, the
            // first ones found. A type at its limit is kept as its count.)
            if( report.is_object() )
            {
                report.erase( "date" );
                report.erase( "source" );
                json capped = json::object();

                for( const char* key : { "violations", "unconnected_items", "schematic_parity" } )
                {
                    if( !report.contains( key ) || !report[key].is_array() )
                        continue;

                    std::map<std::string, int> counts;

                    for( const json& v : report[key] )
                        counts[v.value( "type", "" )]++;

                    json kept = json::array();

                    for( const json& v : report[key] )
                    {
                        int n = counts[v.value( "type", "" )];

                        if( n == 199 || n == 499 )
                            capped[v.value( "type", "" )] = n;
                        else
                            kept.push_back( v );
                    }

                    std::sort( kept.begin(), kept.end(),
                               []( const json& a, const json& b ) { return a.dump() < b.dump(); } );
                    report[key] = kept;
                }

                report["at_limit"] = capped;
            }

            if( summary.is_object() )
                summary.erase( "timings_ms" );

            out["summary"] = summary;
            out["report"] = report;
            out["projectFile"] = projectFile;
            // M11 e2: the one .kicad_pro a project download writes (the schematic's copy with the board's
            // sections from the board's). Every copy saves, so they stay alike (a save writes into the
            // project's settings)
            json saved;

            for( int i = 0; i < 3; i++ )
            {
                json copy = json::parse( SchCollabSave( aSchs[i] ) );

                if( i == me )
                    saved = copy;
            }

            for( const auto& [path, text2] : saved.items() )
            {
                if( path.size() > 10 && path.compare( path.size() - 10, 10, ".kicad_pro" ) == 0 )
                    out["downloadProjectFile"] = ProjectFileWithBoard( text2.get<std::string>(), projectFile );
            }

            // The harness' board and schematic share one PROJECT; the server's two documents don't. So the
            // merge on a copy without the board's changes too: the project's file as it was opened
            std::ifstream      opened( fs::path( live->GetFileName().ToStdString() ).replace_extension( ".kicad_pro" ),
                                       std::ios::binary );
            std::ostringstream original;
            original << opened.rdbuf();
            out["mergedWithOpened"] = ProjectFileWithBoard( original.str(), projectFile );
            out["ok"] = out["report"].is_object() && summary.is_object() && !summary.contains( "error" )
                        && out.value( "reloadDiffers", json::array() ).empty();
            stepOk = out["ok"];
        }
        else if( what == "piecesState" )
        {
            // Every copy's board holds the shared pieces as every copy's schematic does, and the same
            // board-only pages (M11 e2)
            json first;
            bool same = true;

            for( int i = 0; i < 3; i++ )
            {
                json pages = json::parse( SchSetup( aSchs[i] ) )["pages"];
                json pieces = json::parse( BoardProjectPieces( aBoards[i] ) )["pieces"];
                json sch = { { NET_SETTINGS_KIID, pages[NET_SETTINGS_KIID] }, { TEXT_VARIABLES_KIID, pages[TEXT_VARIABLES_KIID] } };
                json shared = { { NET_SETTINGS_KIID, pieces[NET_SETTINGS_KIID] },
                                { TEXT_VARIABLES_KIID, pieces[TEXT_VARIABLES_KIID] } };
                same &= sch == shared && ( i == 0 || pieces == first );

                if( i == 0 )
                    first = pieces;
            }

            out["pieces"] = first;
            out["ok"] = same;

            // M11 f5: "expect": {"<kiid>": {"<JSON pointer>": value (null: absent)}} of the pieces
            const json expect = withNet( step.value( "expect", json::object() ), pickedNet );

            for( const auto& [kiid, checks] : expect.items() )
            {
                for( const auto& [pointer, value] : checks.items() )
                {
                    json::json_pointer ptr( pointer );
                    const json&        piece = first[kiid];
                    bool               held = value.is_null() ? !piece.contains( ptr )
                                                              : piece.contains( ptr ) && piece[ptr] == value;

                    if( !held )
                    {
                        out["ok"] = false;
                        out["differs"].push_back( { { "kiid", kiid }, { "pointer", pointer }, { "want", value },
                                                    { "got", piece.contains( ptr ) ? piece[ptr] : json() } } );
                    }
                }
            }

            stepOk = out["ok"];
        }
        else if( what == "textProps" || what == "dimProps" || what == "imageProps" )
        {
            // M11 c3: a text's, text box's or table's Properties dialog on the copy that edits (c4: a dimension's,
            // c5: a reference image's)
            json r = textPropsStep( aBoards[me], step, what );
            out["result"] = r;
            out["ok"] = r.value( "ok", false ) != step.value( "expectFail", false );
            stepOk = out["ok"];

            for( const json& g : r["groups"] )
                made.push_back( { false, g } );

            if( step.contains( "expectGroups" ) && (int) r["groups"].size() != step.value( "expectGroups", 0 ) )
            {
                out["ok"] = false;
                out["error"] = "expected " + std::to_string( step.value( "expectGroups", 0 ) ) + " groups";
                stepOk = false;
            }
        }
        else if( what == "viaStitch" )
        {
            // M11 a4: a placed via stitch's dialog, Exclude From Stitching, Clear Via Stitching Exclusions
            json r = viaStitchStep( aBoards[me], step );
            out["result"] = r;
            out["ok"] = r.value( "ok", false ) != step.value( "expectFail", false );
            stepOk = out["ok"];

            for( const json& g : r["groups"] )
                made.push_back( { false, g } );

            if( step.contains( "expectGroups" ) && (int) r["groups"].size() != step.value( "expectGroups", 0 ) )
            {
                out["ok"] = false;
                out["error"] = "expected " + std::to_string( step.value( "expectGroups", 0 ) ) + " groups";
                stepOk = false;
            }
        }
        else if( what == "pointEdit" )
        {
            // M11 c2: pcbnew's point editor on shapes of the copy that edits (pointEditStep())
            json r = pointEditStep( aBoards[me], step );
            out["result"] = r;
            out["ok"] = r.value( "ok", false ) != step.value( "expectFail", false );
            stepOk = out["ok"];

            for( const json& g : r["groups"] )
                made.push_back( { false, g } );

            if( step.contains( "expectGroups" ) && (int) r["groups"].size() != step.value( "expectGroups", 0 ) )
            {
                out["ok"] = false;
                out["error"] = "expected " + std::to_string( step.value( "expectGroups", 0 ) ) + " groups";
                stepOk = false;
            }
        }
        else if( what == "zone" )
        {
            // M11 b: zones, their priorities and placement areas on the copy that edits (zoneStep())
            json r = zoneStep( aBoards[me], step );
            out["result"] = r;
            out["ok"] = r.value( "ok", false ) != step.value( "expectFail", false ) && !r.contains( "failed" );

            for( const json& g : r["groups"] )
                made.push_back( { false, g } );

            if( step.contains( "expectGroups" ) && (int) r["groups"].size() != step.value( "expectGroups", 0 ) )
            {
                out["ok"] = false;
                out["error"] = "expected " + std::to_string( step.value( "expectGroups", 0 ) ) + " groups";
            }
            else if( r.contains( "failed" ) )
            {
                out["error"] = r["failed"].dump();
            }
            else if( !out["ok"].get<bool>() )
            {
                out["error"] = r.value( "error", "" );
            }

            stepOk = out["ok"];
        }
        else if( what == "netColorView" )
        {
            // M11 f6: the nets' and net classes' colors on copy `me`'s viewer per net color mode (netColorViewStep())
            json r = netColorViewStep( aBoards[me], step, pickedNet );
            out["result"] = r;
            out["ok"] = r.value( "ok", false ) != step.value( "expectFail", false );
            stepOk = out["ok"];
        }
        else if( what == "pcbMeasure" )
        {
            // M11 f4: pcbnew's Measure tool on copy `me` (measureStep()): nothing is an op
            json r = measureStep( aBoards[me], step );
            out["result"] = r;
            out["ok"] = r.value( "ok", false ) != step.value( "expectFail", false );
            stepOk = out["ok"];
        }
        else if( what == "courtyardOutline" )
        {
            // M11 c5c: Copy Courtyard to Edge.Cuts on the copy that edits: the "index"th footprint (by
            // reference) with a courtyard shape, or none ("none": true); "expectCount" shapes made
            BOARD*                                           board = GetBoard( aBoards[me] );
            std::vector<std::pair<std::string, std::string>> refs;

            for( FOOTPRINT* fp : board->Footprints() )
            {
                for( BOARD_ITEM* item : fp->GraphicalItems() )
                {
                    if( item->Type() == PCB_SHAPE_T && ( item->GetLayer() == F_CrtYd || item->GetLayer() == B_CrtYd ) )
                    {
                        refs.push_back( { fp->GetReference().ToStdString( wxConvUTF8 ), fp->m_Uuid.AsString().ToStdString() } );
                        break;
                    }
                }
            }

            std::sort( refs.begin(), refs.end() );
            json   kiids = json::array();
            size_t i = step.value( "index", 0 );

            if( !step.value( "none", false ) && i < refs.size() )
            {
                kiids.push_back( refs[i].second );
                out["ref"] = refs[i].first;
            }

            json r = json::parse( BoardOutlineFromCourtyards( aBoards[me], json{ { "kiids", kiids } }.dump() ) );
            out["result"] = { { "ok", r.value( "ok", false ) }, { "count", r.value( "count", 0 ) },
                              { "error", r.value( "error", "" ) }, { "ops", r.value( "ops", json::array() ).size() } };
            out["ok"] = r.value( "ok", false ) != step.value( "expectFail", false );

            if( out["ok"].get<bool>() && step.contains( "expectCount" ) && r.value( "count", 0 ) != step.value( "expectCount", 0 ) )
            {
                out["ok"] = false;
                out["error"] = "expected " + std::to_string( step.value( "expectCount", 0 ) ) + " shapes";
            }

            stepOk = out["ok"];

            if( stepOk && r.value( "ok", false ) && !r["ops"].empty() )
                made.push_back( { false, r["ops"] } );
        }
        else if( what == "constraintEdit" || what == "constraintTool" )
        {
            // M11 h: an edit of constrained items, or of locks, on the copy that edits; or calls of the
            // constraint tool (constraint_steps.h)
            json r = what == "constraintEdit" ? ConstraintStep( aBoards[me], step )
                                              : ConstraintToolStep( aBoards[me], step );
            out["result"] = r["result"];
            out["constraints"] = r["constraints"];
            out["ok"] = stepOk = r.value( "ok", false );

            if( r.contains( "error" ) )
                out["error"] = r["error"];

            for( const json& g : r["groups"] )
                made.push_back( { false, g } );
        }
        else if( what == "concurrent" )
        {
            // M11 h1: a and b edit before either has the other's group. The server takes a's first; each
            // client rebases as the page's session does (app/src/collab/session.ts)
            json ra = ConstraintStep( aBoards[0], step["a"] ), rb = ConstraintStep( aBoards[2], step["b"] );
            out["result"] = { { "a", ra["result"] }, { "b", rb["result"] } };
            out["constraints"] = ra["constraints"];
            stepOk = ra.value( "ok", false ) && rb.value( "ok", false ) && ra["groups"].size() == 1 && rb["groups"].size() == 1;

            if( !stepOk )
            {
                out["error"] = "a: " + ra.value( "error", "" ) + ", b: " + rb.value( "error", "" );
            }
            else
            {
                const json opsA = ra["groups"][0], opsB = rb["groups"][0];

                auto apply = [&]( int aCopy, const json& aOps )
                {
                    json r = json::parse( CollabApply( aBoards[aCopy], aOps.dump(), true ) );

                    if( !r.value( "ok", false ) )
                    {
                        stepOk = false;
                        out["error"] = "copy " + std::to_string( aCopy ) + ": " + r.value( "error", "" );
                        return json( json::array() );
                    }

                    return r["ops"];
                };

                const json serverA = apply( 1, boardPlanned( opsA ) );
                const json serverB = apply( 1, boardMerged( opsB, serverA ) );

                // b has its own group on the way: a's result, then its own properties again; then the echo
                json pending = json::array();

                for( const json& op : boardMerged( opsB, serverA ) )
                {
                    if( op["kind"] == "props" )
                        pending.push_back( op );
                }

                apply( 2, boardPlanned( serverA ) );

                if( !pending.empty() )
                    apply( 2, pending );

                apply( 2, boardPlanned( serverB ) );
                apply( 0, boardPlanned( serverB ) );

                out["groups"] = json::array( { { { "ops", opsA }, { "canonical", serverA } },
                                               { { "ops", opsB }, { "canonical", serverB } } } );
                out["both"] = pending.size();

                if( step.contains( "expectBoth" ) && pending.size() != step["expectBoth"].get<size_t>() )
                {
                    stepOk = false;
                    out["error"] = std::to_string( pending.size() ) + " items changed by both";
                }

                undo["a"].push_back( { { false, opsA } } );
                undo["b"].push_back( { { false, opsB } } );
            }

            out["ok"] = stepOk;
        }
        else if( what == "draw" )
        {
            // M11 c1: pcbnew's drawing tools, one event at a time on the copy that draws (drawStep())
            json r = drawStep( aBoards[me], step );
            out["result"] = r;
            out["ok"] = r.value( "ok", false ) != step.value( "expectFail", false );
            stepOk = out["ok"];

            for( const json& g : r["groups"] )
                made.push_back( { false, g } );

            if( step.contains( "expectGroups" ) && (int) r["groups"].size() != step.value( "expectGroups", 0 ) )
            {
                out["ok"] = false;
                out["error"] = "expected " + std::to_string( step.value( "expectGroups", 0 ) ) + " groups";
                stepOk = false;
            }
        }
        else if( what == "swap" )
        {
            // Pin swaps (project_swap.h): "tags" sets Swap fields by reference, then a stand-in for the router moves
            // every net of each swap the tags allow "shift" units on (a ring), and the schematic follows
            const json fields = step.value( "tags", json::object() );

            for( const auto& [ref, text] : fields.items() )
            {
                for( const json& unit : json::parse( SchFindSymbols( aSchs[me], json::array( { ref } ).dump() ) ) )
                {
                    json r = json::parse( SchEditSetField( aSchs[me], unit["uuid"].get<std::string>(),
                                                           json{ { "name", SWAP_FIELD }, { "text", text } }.dump() ) );

                    if( !r.value( "ok", false ) )
                        throw std::runtime_error( "tagging " + ref + ": " + r.value( "error", "" ) );

                    if( !r["ops"].empty() )
                        made.push_back( { true, r["ops"] } );
                }
            }

            auto updates = [&]()
            {
                std::multiset<std::string> lines;

                const json                 r = json::parse( ProjectUpdatePcb( aBoards[me], aSchs[me], aLibRoot, "{}", true ) );

                for( const json& line : r.at( "report" ) )
                    lines.insert( line.value( "text", "" ) );

                return lines;
            };

            const json tags = json::parse( ProjectSwaps( aBoards[me], aSchs[me], {} ) );
            const int  shift = step.value( "shift", 0 );
            out["tags"] = tags;
            stepOk = tags.value( "errors", json::array() ) == step.value( "expectErrors", json::array() )
                     && tags.value( "notes", json::array() ) == step.value( "expectNotes", json::array() )
                     && tags.value( "swaps", json::array() ).size() == step.value( "expectSwaps", (size_t) 0 );

            if( stepOk && shift )
            {
                const std::multiset<std::string> before = updates();
                const int                        board = aBoards[me];

                json r = json::parse( AutorouteExportDsn( board, json{ { "swaps", tags["swaps"] } }.dump() ) );

                if( !r.value( "ok", false ) )
                    throw std::runtime_error( "export: " + r.value( "error", "" ) );

                const json  swaps = r["swaps"];
                std::string ses = "(session \"b (was_is\"\n  (base_design b)\n  (was_is";

                for( const json& swap : swaps )
                {
                    const std::string part = swap["part"].get<std::string>();
                    const size_t      count = swap["units"].size();

                    for( size_t u = 0; u < count; u++ )
                    {
                        const size_t to = ( u + shift ) % count;

                        for( size_t k = 0; k < swap["units"][u].size(); k++ )
                        {
                            const std::string net = swap["nets"][u][k].get<std::string>();

                            if( !net.empty() && net != swap["nets"][to][k].get<std::string>() )
                            {
                                ses += "\n    (pins \"" + part + "-" + swap["units"][u][k].get<std::string>() + "\" " + part + "-"
                                       + swap["units"][to][k].get<std::string>() + ")";
                            }
                        }
                    }
                }

                ses += "\n  )\n  (routes (resolution um 10) (parser (host_cad \"test\") (host_version \"1\")) (library_out) "
                       "(network_out))\n)\n";

                r = json::parse( AutorouteImportSes( board, ses, json{ { "swaps", swaps }, { "routable", json::array() } }.dump() ) );

                if( !r.value( "ok", false ) )
                    throw std::runtime_error( "import: " + r.value( "error", "" ) );

                json request = { { "swapped", r["swapped"] }, { "ops", r["ops"] } };
                out["swapped"] = r["swapped"];

                // "spoil": the nets are not what they were, so the schematic must refuse and stay as it is
                if( step.value( "spoil", false ) )
                    request["swapped"][0]["moves"][0]["nets"][0] = "another net";

                json f = json::parse( ProjectFollowSwaps( board, aSchs[me], request.dump() ) );
                out["result"] = { { "ok", f.value( "ok", false ) }, { "error", f.value( "error", "" ) }, { "notes", f.value( "notes", json::array() ) } };
                stepOk = f.value( "ok", false ) != step.value( "spoil", false );

                if( f.value( "ok", false ) )
                {
                    made.push_back( { true, f["schOps"] } );
                    made.push_back( { false, f["ops"] } );

                    // The two agree as they did: Update PCB would do nothing it would not have done before
                    json added = json::array();

                    for( const std::string& line : updates() )
                    {
                        if( !before.count( line ) )
                            added.push_back( line );
                    }

                    out["updateWould"] = added;
                    stepOk = stepOk && added.empty();
                }
                else
                {
                    // (the page takes the board's ops back)
                    json back = json::parse( CollabApply( board, inverse( false, board, r["ops"] ).dump(), true ) );
                    stepOk = stepOk && back.value( "ok", false );
                }
            }

            if( !stepOk )
                out["error"] = "not as expected";

            // (the tags stand whatever came of them)
            if( !stepOk || !shift )
            {
                for( const GROUP& g : made )
                    distribute( out, me, g.sch, g.ops );

                if( !made.empty() )
                    undo[by].push_back( made );

                made.clear();
            }
        }
        else if( what == "undo" )
        {
            std::vector<std::vector<GROUP>>& stack = undo[by];

            if( stack.empty() )
            {
                out["ok"] = false;
                out["error"] = "nothing to undo";
                stepOk = false;
            }
            else
            {
                std::vector<GROUP> last = stack.back();
                stack.pop_back();
                out["ok"] = true;

                for( auto it = last.rbegin(); it != last.rend(); ++it )
                {
                    int  copy = it->sch ? aSchs[me] : aBoards[me];
                    json r = json::parse( it->sch ? SchCollabApply( copy, inverse( true, copy, it->ops ).dump(), true )
                                                  : CollabApply( copy, inverse( false, copy, it->ops ).dump(), true ) );

                    if( !r.value( "ok", false ) )
                    {
                        out["ok"] = false;
                        out["error"] = r.value( "error", "" );
                        stepOk = false;
                        break;
                    }

                    if( !r["ops"].empty() )
                        stepOk &= distribute( out, me, it->sch, r["ops"] );
                }
            }
        }
        else
        {
            out["ok"] = false;
            out["error"] = "unknown step " + what;
            stepOk = false;
        }

        // (a zone step whose checks fail still made its groups: the copies stay equal for the next step)
        if( ( stepOk || what == "zone" ) && what != "undo" )
        {
            for( const GROUP& g : made )
                stepOk &= distribute( out, me, g.sch, g.ops );

            if( !made.empty() )
                undo[by].push_back( made );
        }

        stage = "fingerprints";
        json        boards = json::array(), schs = json::array();
        std::string texts[3];

        for( int i = 0; i < 3; i++ )
        {
            boards.push_back( boardFingerprint( aBoards[i], &texts[i] ) );
            schs.push_back( json::parse( SchCollabFingerprints( aSchs[i] ) ) );
        }

        out["boards"] = boards;
        bool boardsSame = boards[0] == boards[1] && boards[1] == boards[2];
        bool schsSame = schs[0] == schs[1] && schs[1] == schs[2];

        if( !boardsSame )
        {
            bool sb = boards[0] == boards[1];
            out["boardDiff"] = lineDiff( sb ? texts[1] : texts[0], sb ? texts[2] : texts[1] );
            out["boardDiff"]["copies"] = sb ? "s vs b" : "a vs s";
        }

        out["converged"] = boardsSame && schsSame;

        if( !out["converged"].get<bool>() )
        {
            out["schFingerprints"] = schs;
            stepOk = false;
        }

        if( previewDiffers )
            stepOk = false;

        // "mark": names the board as this step leaves it; "restores": the board is as that step left it
        if( step.contains( "mark" ) )
            marks[step["mark"].get<std::string>()] = { boards[0], texts[0] };

        if( step.contains( "restores" ) )
        {
            const auto& [print, text] = marks.at( step["restores"].get<std::string>() );

            if( boards[0] != print )
            {
                out["error"] = "the board is not as \"" + step["restores"].get<std::string>() + "\" left it";
                out["restoreDiff"] = lineDiff( text, texts[0] );
                stepOk = false;
            }
        }

        out["ok"] = stepOk;
        ok &= stepOk;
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
            steps.push_back( { { "by", step.value( "by", "" ) }, { "do", step.value( "do", "" ) }, { "ok", false },
                               { "exception", stage + ": " + e.what() } } );
            ok = false;
        }
    }

    return json{ { "ok", ok }, { "steps", steps } }.dump();
}
