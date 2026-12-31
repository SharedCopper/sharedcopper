/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: scripted collaborative schematic edits (sch_edit_script.h).
 */

#include "sch_edit_script.h"
#include "base64.h"
#include "sch_clipboard.h"
#include "sch_collab.h"
#include "sch_drawing.h"
#include "sch_erc.h"
#include "sch_hierarchy.h"
#include "sch_properties.h"
#include "sch_selection.h"
#include "sch_find.h"
#include "sch_net_chains.h"
#include "sch_setup.h"
#include "sch_symbol_edits.h"
#include "sch_symbols.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <kiid.h>
#include <sch_pin.h>
#include <sch_screen.h>
#include <sch_sheet_path.h>
#include <sch_symbol.h>
#include <schematic.h>
#include <string_utils.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <fstream>
#include <map>
#include <sstream>
#include <tuple>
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
        {
            json a = { { "kind", "add" }, { "kiid", op["kiid"] }, { "parent", op["parent"] }, { "state", op["after"] } };

            if( op.contains( "files" ) )
                a["files"] = op["files"];

            out.push_back( a );
        }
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
        const bool        exists = SHAREDCOPPER::SchCollabStateOf( aCopy, kiid ) != "null";

        if( kind == "add" && exists )
            out.push_back( { { "kind", "remove" }, { "kiid", kiid } } );
        else if( kind == "remove" && !exists && op.contains( "before" ) )
        {
            json a = { { "kind", "add" }, { "kiid", kiid }, { "parent", op["parent"] }, { "state", op["before"] } };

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


/// Show the sheet that holds the item (the first sheet showing its file), zoomed in on it; the item
/// ({"kiid", "x", "y", "bbox", ...}) or null.
json showItem( int aCopy, int aViewer, const std::string& kiid )
{
    json        items = json::parse( SHAREDCOPPER::SchListItems( aCopy, "", 0 ) );
    json        item;

    for( const json& i : items )
    {
        if( i.value( "kiid", "" ) == kiid )
            item = i;
    }

    if( item.is_null() )
        return json();

    for( const json& sheet : json::parse( SHAREDCOPPER::SchSheets( aCopy ) ) )
    {
        if( sheet.value( "file", "" ) == item.value( "parent", "" ) )
        {
            SHAREDCOPPER::SchViewerShowSheet( aViewer, sheet.value( "path", "" ) );
            break;
        }
    }

    // Zoomed in on the item (1 mil a pixel), as a user editing it would be: the tools snap to
    // nearby connection points within a range in pixels, which at a whole-sheet zoom covers
    // the script's 100 mil steps
    const double nmPerPixel = 25400;
    SHAREDCOPPER::SchViewerSetViewport( aViewer, item["x"].get<double>() - 800 * nmPerPixel,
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

    json sel = json::parse( SHAREDCOPPER::SchSelectionSet( aCopy, aKiids.dump() ) );

    if( !sel.value( "ok", false ) || sel["selection"].empty() )
        return json();

    return { { "x", item["x"] }, { "y", item["y"] }, { "selection", sel["selection"] } };
}


std::string pick( int aCopy, const json& aPick )
{
    json items = json::parse( SHAREDCOPPER::SchListItems( aCopy, aPick.value( "file", "" ), 0 ) );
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
    std::string path = SHAREDCOPPER::SchWriteSymbolLibrary( root, aLib, text.str() );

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

    json state = json::parse( SHAREDCOPPER::SchDrawTool( aCopy, tool ) );

    if( !state.value( "ok", false ) )
        return state;

    json r = json::parse( SHAREDCOPPER::SchDrawBegin( aCopy, pts[0].first, pts[0].second, true,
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
        SHAREDCOPPER::SchDrawTool( aCopy, "" );
        return { { "ok", false }, { "error", "could not start: " + r.dump() } };
    }

    for( const json& tr : aStep.value( "transform", json::array() ) )
    {
        bool rotate = tr[0].get<std::string>() == "rotate";
        log.push_back( json::parse( SHAREDCOPPER::SchDrawTransform( aCopy, rotate, tr[1].get<bool>() ) ) );
    }

    bool twoClick = r.value( "placing", false );
    bool lines = r.value( "drawing", false );

    for( size_t i = 1; i < pts.size() || ( twoClick && i == 1 ); ++i )
    {
        auto [px, py] = i < pts.size() ? pts[i] : pts[0];
        bool last = i + 1 >= pts.size();

        // Halfway there, then there, as a pointer moves
        auto [qx, qy] = pts[i - 1];
        SHAREDCOPPER::SchDrawMotion( aCopy, ( px + qx ) / 2, ( py + qy ) / 2, true );
        SHAREDCOPPER::SchDrawMotion( aCopy, px, py, true );

        if( lines && last && end == "finish" )
            break;

        r = json::parse( SHAREDCOPPER::SchDrawClick( aCopy, px, py, true, false ) );
        log.push_back( r );
        collect( r );

        if( lines && last && end == "double" && r.value( "drawing", false ) )
        {
            r = json::parse( SHAREDCOPPER::SchDrawClick( aCopy, px, py, true, true ) );
            log.push_back( r );
            collect( r );
        }
    }

    if( lines && end == "finish" )
    {
        r = json::parse( SHAREDCOPPER::SchDrawFinish( aCopy ) );
        log.push_back( r );
        collect( r );
    }

    bool stillDrawing = r.value( "drawing", false ) || r.value( "placing", false );
    SHAREDCOPPER::SchDrawTool( aCopy, "" );

    json out = { { "ok", !stillDrawing && r.value( "ok", false ) }, { "ops", allOps }, { "draw", log } };

    if( stillDrawing )
        out["error"] = "the drawing did not end";

    return out;
}

/// Show sheet @a aIndex (SchSheets() order; -1: the sheet shown) zoomed in at a free point (the
/// page's centre, on the 50 mil grid): where a paste or a new sheet goes.
std::pair<double, double> showPoint( int aCopy, int aViewer, int aIndex, double aFx = 0.5, double aFy = 0.5 )
{
    json sheets = json::parse( SHAREDCOPPER::SchSheets( aCopy ) );
    json sheet;

    if( aIndex >= 0 && aIndex < (int) sheets.size() )
    {
        sheet = sheets[aIndex];
        SHAREDCOPPER::SchViewerShowSheet( aViewer, sheet.value( "path", "" ) );
    }
    else
    {
        json shown = json::parse( SHAREDCOPPER::SchViewerSheet( aViewer ) );

        for( const json& s : sheets )
        {
            if( shown.is_object() && s.value( "path", "" ) == shown.value( "path", "" ) )
                sheet = s;
        }

        if( sheet.is_null() )
            sheet = sheets[0];
    }

    const double grid = 1270000;   // 50 mil
    json         pm = sheet["pageMils"];
    double       x = std::round( pm[0].get<double>() * 25400 * aFx / grid ) * grid;
    double       y = std::round( pm[1].get<double>() * 25400 * aFy / grid ) * grid;
    const double nmPerPixel = 25400;
    SHAREDCOPPER::SchViewerSetViewport( aViewer, x - 800 * nmPerPixel, y - 500 * nmPerPixel, nmPerPixel );
    return { x, y };
}


/// A paste or duplicate that began a move (sch_clipboard.h): to (x, y) + (dx, dy) in two pointer
/// steps, then the drop.
json finishPaste( int aCopy, const json& aBegun, double aX, double aY, double aDx, double aDy )
{
    if( !aBegun.value( "ok", false ) )
        return aBegun;

    SHAREDCOPPER::SchMoveTo( aCopy, aX + aDx / 2, aY + aDy / 2, true );
    SHAREDCOPPER::SchMoveTo( aCopy, aX + aDx, aY + aDy, true );
    json r = json::parse( SHAREDCOPPER::SchMoveEnd( aCopy ) );
    r["pasted"] = aBegun["items"];
    return r;
}


/// M10 g's steps pick symbols and pins by reference and pin number: {"refs": [references]} (symbols on
/// the sheet that shows the first), {"sameLib": true} (the first sheet's first two symbols, by
/// reference, that use the same library symbol), {"pinsOf": reference | "auto", "numbers"?: [pin
/// numbers], "count"?: n (the first n pins by number), "withAlternates"?: bool}. The KIIDs and the sheet
/// path, or null when the project has none.
json findTargets( int aCopy, const json& aSel )
{
    SCHEMATIC* sch = SHAREDCOPPER::GetSchematic( aCopy );

    if( !sch || !aSel.is_object() )
        return json();

    struct ENTRY
    {
        SCH_SYMBOL*    symbol;
        SCH_SHEET_PATH path;
        std::string    ref;
        size_t         sheet;
    };

    std::vector<ENTRY> all;

    size_t sheetIndex = 0;

    for( const SCH_SHEET_PATH& path : sch->Hierarchy() )
    {
        for( SCH_ITEM* item : path.LastScreen()->Items().OfType( SCH_SYMBOL_T ) )
        {
            SCH_SYMBOL* sym = static_cast<SCH_SYMBOL*>( item );
            all.push_back( { sym, path, std::string( sym->GetRef( &path ).utf8_str() ), sheetIndex } );
        }

        sheetIndex++;
    }

    // Sheets in hierarchy order, symbols by reference within a sheet (no R-tree order)
    std::sort( all.begin(), all.end(),
               []( const ENTRY& a, const ENTRY& b )
               {
                   return std::tie( a.sheet, a.ref ) < std::tie( b.sheet, b.ref );
               } );

    auto kiidOf = []( const EDA_ITEM* aItem )
    {
        return std::string( aItem->m_Uuid.AsString().utf8_str() );
    };

    json kiids = json::array();
    std::string sheetPath;

    if( aSel.contains( "refs" ) )
    {
        for( const json& r : aSel["refs"] )
        {
            for( const ENTRY& e : all )
            {
                std::string p( e.path.Path().AsString().utf8_str() );

                if( e.ref == r.get<std::string>() && ( sheetPath.empty() || p == sheetPath ) )
                {
                    sheetPath = p;
                    kiids.push_back( kiidOf( e.symbol ) );
                    break;
                }
            }
        }
    }
    else if( aSel.value( "sameLib", false ) )
    {
        for( size_t i = 0; i < all.size() && kiids.empty(); ++i )
        {
            for( size_t j = i + 1; j < all.size(); ++j )
            {
                if( all[j].path == all[i].path && all[j].symbol->GetLibId() == all[i].symbol->GetLibId()
                    && all[j].ref != all[i].ref && !all[i].symbol->IsPower() )
                {
                    sheetPath = all[i].path.Path().AsString().utf8_str();
                    kiids = json::array( { kiidOf( all[i].symbol ), kiidOf( all[j].symbol ) } );
                    break;
                }
            }
        }
    }
    else if( aSel.contains( "pinsOf" ) )
    {
        std::string ref = aSel.value( "pinsOf", "auto" );
        bool        withAlts = aSel.value( "withAlternates", false );

        for( const ENTRY& e : all )
        {
            if( ( ref != "auto" && e.ref != ref ) || e.symbol->IsPower() )
                continue;

            std::vector<SCH_PIN*> pins = e.symbol->GetPins( &e.path );
            std::sort( pins.begin(), pins.end(),
                       []( SCH_PIN* a, SCH_PIN* b )
                       {
                           return StrNumCmp( a->GetNumber(), b->GetNumber() ) < 0;
                       } );

            json found = json::array();

            for( SCH_PIN* pin : pins )
            {
                if( withAlts && pin->GetAlternates().empty() )
                    continue;

                if( aSel.contains( "numbers" ) )
                {
                    for( const json& n : aSel["numbers"] )
                    {
                        if( n.get<std::string>() == std::string( pin->GetNumber().utf8_str() ) )
                            found.push_back( kiidOf( pin ) );
                    }
                }
                else if( (int) found.size() < aSel.value( "count", 2 ) )
                {
                    found.push_back( kiidOf( pin ) );
                }
            }

            if( found.size() >= ( aSel.contains( "numbers" ) ? aSel["numbers"].size() : (size_t) aSel.value( "count", 2 ) ) )
            {
                kiids = found;
                sheetPath = e.path.Path().AsString().utf8_str();
                break;
            }
        }
    }

    if( kiids.empty() )
        return json();

    return { { "kiids", kiids }, { "sheet", sheetPath } };
}


/// Show the targets' sheet, select them (in order: Swap cycles them in selection order) and return
/// the point of the first ({"x", "y", "selection"}), or null.
json selectTargets( int aCopy, int aViewer, const json& aTargets )
{
    SHAREDCOPPER::SchViewerShowSheet( aViewer, aTargets.value( "sheet", "" ) );
    json sel = json::parse( SHAREDCOPPER::SchSelectionSet( aCopy, aTargets["kiids"].dump() ) );

    if( !sel.value( "ok", false ) || sel["selection"].empty() )
        return json();

    json boxes = sel.value( "boxes", json::array() );
    double x = 0, y = 0;

    if( !boxes.empty() )
    {
        x = boxes[0][0].get<double>() + boxes[0][2].get<double>() / 2;
        y = boxes[0][1].get<double>() + boxes[0][3].get<double>() / 2;
    }

    return { { "x", x }, { "y", y }, { "selection", sel["selection"] } };
}

} // namespace


void SHAREDCOPPER::SeedKiids( unsigned aSeed )
{
    KIID::SeedGenerator( aSeed );
}


std::string SHAREDCOPPER::RunSchEditScript( int aA, int aS, int aB, const std::string& aScriptJson )
{
    json script = json::parse( aScriptJson, nullptr, false );

    if( !script.is_object() || !script.contains( "steps" ) )
        return R"({"ok":false,"error":"bad script"})";

    // Each client's canvas (eeschema's tools draw into its view and act on the sheet it shows)
    std::map<std::string, int> viewers = { { "a", SchViewerCreate( aA, 1600, 1000, 0 ) },
                                           { "b", SchViewerCreate( aB, 1600, 1000, 0 ) } };

    std::map<std::string, int>                     copies = { { "a", aA }, { "b", aB } };
    std::map<std::string, std::vector<json>>       undo, redo;
    std::map<std::string, std::string>             clips;   // each client's clipboard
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

        if( what == "drag" || what == "move" || what == "delete" || what == "rotate" || what == "mirror"
            || what == "copyPaste" || what == "duplicate" || what == "cut" )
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
            result = json::parse( SchMoveBegin( me, what, x, y ) );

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
        else if( what == "moveChoose" )
        {
            // M (or G) with nothing selected where the item under the pointer is ambiguous: the first
            // item position (in the list's order) where the move tool asks eeschema's clarification
            // menu, then the move of the candidate the step names
            stage = "moveChoose";
            const std::string kind = step.value( "drag", false ) ? "drag" : "move";
            json              found;
            int               tried = 0;

            for( const json& item : json::parse( SchListItems( me, "", 0 ) ) )
            {
                if( ++tried > step.value( "limit", 400 ) )
                    break;

                if( showItem( me, viewers[by], item.value( "kiid", "" ) ).is_null() )
                    continue;

                double px = item["x"].get<double>(), py = item["y"].get<double>();
                SchSelectionCancel( me );
                json r = json::parse( SchMoveBegin( me, kind, px, py ) );

                if( r.value( "ok", false ) )
                {
                    SchMoveCancel( me );
                    continue;
                }

                if( r.contains( "pending" ) && r["pending"]["candidates"].size() >= 2 )
                {
                    found = { { "x", px }, { "y", py }, { "candidates", r["pending"]["candidates"] } };
                    break;
                }
            }

            SchSelectionCancel( me );

            if( found.is_null() )
            {
                out["skipped"] = true;
                out["tried"] = tried;
                steps.push_back( out );
                return;
            }

            out["at"] = found;
            const json& cands = found["candidates"];
            size_t      index = std::min<size_t>( step.value( "choose", 0 ), cands.size() - 1 );
            double      x = found["x"].get<double>(), y = found["y"].get<double>();
            result = json::parse( SchMoveChoose( me, kind, x, y, cands[index].value( "kiid", "" ), false ) );
            out["chosen"] = result["selection"];

            if( result.value( "ok", false ) )
            {
                double dx = step.value( "dx", 0.0 ), dy = step.value( "dy", 0.0 );
                SchMoveTo( me, x + dx / 2, y + dy / 2, true );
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
        else if( what == "copyPaste" || what == "pasteClip" )
        {
            // Ctrl+C on the item (or the clipboard a cut left), then Ctrl+V on the sheet asked for
            // (or this one, beside the item), the pasted items following the pointer to the drop
            stage = "copy";
            std::string text = clips[by];

            if( what == "copyPaste" )
            {
                json c = json::parse( SchClipboardCopy( me, x, y ) );
                text = c.value( "text", "" );
                clips[by] = text;
            }

            double px = x, py = y;

            if( step.contains( "toSheet" ) || what == "pasteClip" )
                std::tie( px, py ) = showPoint( me, viewers[by], step.value( "toSheet", -1 ) );

            stage = "paste";
            json begun = json::parse( SchClipboardPaste( me, text, px, py, "" ) );
            result = finishPaste( me, begun, px, py, step.value( "dx", 0.0 ), step.value( "dy", 0.0 ) );

            if( begun.contains( "messages" ) )
                out["messages"] = begun["messages"];
        }
        else if( what == "duplicate" )
        {
            stage = "duplicate";
            json begun = json::parse( SchClipboardDuplicate( me, x, y ) );
            result = finishPaste( me, begun, x, y, step.value( "dx", 0.0 ), step.value( "dy", 0.0 ) );
        }
        else if( what == "cut" )
        {
            stage = "cut";
            result = json::parse( SchClipboardCut( me, x, y ) );
            clips[by] = result.value( "text", "" );
        }
        else if( what == "annotate" || what == "clearAnnotation" )
        {
            stage = what;
            json options = step.value( "options", json::object() );
            result = json::parse( what == "annotate" ? SchAnnotate( me, options.dump() )
                                                     : SchClearAnnotation( me, options.dump() ) );
            // (sorted: eeschema lists them in the order it walks a sheet's R-tree, which differs between
            // builds; what they say does not)
            json messages = result.value( "messages", json::array() );

            // (KiCad names sheet files by their full path: the copy's own directory, which differs per
            // copy and run, is the project's)
            if( SCHEMATIC* sch = GetSchematic( me ) )
            {
                std::string dir( sch->Project().GetProjectPath().utf8_str() );

                for( json& m : messages )
                {
                    std::string text = m.value( "text", "" );

                    for( size_t at = text.find( dir ); !dir.empty() && at != std::string::npos; at = text.find( dir ) )
                        text.replace( at, dir.size(), "${KIPRJMOD}/" );

                    m["text"] = text;
                }
            }

            std::sort( messages.begin(), messages.end(),
                       []( const json& a, const json& b ) { return a.dump() < b.dump(); } );
            out["messages"] = messages;
        }
        else if( what == "sheet" )
        {
            // eeschema's Draw Sheet on the sheet asked for: two clicks, then the sheet dialog
            stage = "sheet";
            auto [px, py] = showPoint( me, viewers[by], step.value( "onSheet", 0 ), step.value( "fx", 0.5 ),
                                       step.value( "fy", 0.5 ) );
            double w = step.value( "w", 2000 * 25400.0 ), h = step.value( "h", 1500 * 25400.0 );

            SchDrawTool( me, "sheet" );
            SchDrawBegin( me, px, py, true, "" );
            SchDrawMotion( me, px + w / 2, py + h / 2, true );
            SchDrawMotion( me, px + w, py + h, true );
            json click = json::parse( SchDrawClick( me, px + w, py + h, true, false ) );
            json props = step.value( "props", json::object() );
            out["defaults"] = click.value( "defaults", json() );

            // Another instance of a sheet file the hierarchy has (the first one that is not the
            // root's, which would be recursive)
            if( props.value( "linkTo", "" ) == "first" )
            {
                std::string root = json::parse( SchSheets( me ) )[0].value( "file", "" );

                for( const json& f : out["defaults"].value( "files", json::array() ) )
                {
                    if( f.get<std::string>() != root )
                    {
                        props["file"] = f;
                        break;
                    }
                }

                props.erase( "linkTo" );

                if( !props.contains( "file" ) )
                {
                    SchDrawTool( me, "" );
                    out["skipped"] = true;
                    out["ok"] = true;
                    out["converged"] = true;
                    steps.push_back( out );
                    return;
                }
            }

            result = json::parse( SchDrawSheetPlace( me, props.dump() ) );
            SchDrawTool( me, "" );
        }
        else if( what == "erc" || what == "ercShow" )
        {
            // ERC on this copy (eeschema's ERC_TESTER), or another copy's report shown here as a
            // server job's is: the markers on the sheets; nothing for the server
            stage = what;
            json r = json::parse( what == "erc" ? SchErcRun( me, "{}" ) : SchErcShow( me, SchErcReport( other ) ) );
            json keys = json::array();

            for( const json& v : r.value( "violations", json::array() ) )
                keys.push_back( v["code"].get<std::string>() + ( v["excluded"].get<bool>() ? " (excluded)" : "" ) + " " + v["key"].get<std::string>() );

            out["ok"] = r.value( "ok", false );
            out["erc"] = { { "errors", r["errors"] }, { "warnings", r["warnings"] }, { "excluded", r["excluded"] } };
            out["violations"] = keys;

            if( what == "ercShow" )
            {
                // The markers shown here are the other copy's, as it reports them
                // (each copy's marker has a KIID of its own: compared without the markers' protobuf)
                json theirs = json::parse( SchErcReport( other ) );

                for( json* rep : { &theirs, &r } )
                {
                    rep->erase( "ms" );

                    for( json& v : ( *rep )["violations"] )
                        v.erase( "marker" );
                }

                out["ok"] = r == theirs;

                if( r != theirs )
                {
                    for( size_t i = 0; i < r["violations"].size() && i < theirs["violations"].size(); ++i )
                    {
                        if( r["violations"][i] != theirs["violations"][i] )
                        {
                            out["firstDifference"] = { r["violations"][i], theirs["violations"][i] };
                            break;
                        }
                    }
                }
            }

            out["converged"] = true;
            ok &= out["ok"].get<bool>();
            steps.push_back( out );
            return;
        }
        else if( what == "ercExclude" )
        {
            // Exclude (or include again) the violation at @a index of this copy's last ERC run
            stage = "ercExclude";
            json r = json::parse( SchErcReport( me ) );
            json v = r["violations"].size() > (size_t) step.value( "index", 0 ) ? r["violations"][step.value( "index", 0 )] : json();

            if( v.is_null() )
            {
                out["skipped"] = true;
                out["ok"] = true;
                out["converged"] = true;
                steps.push_back( out );
                return;
            }

            out["violation"] = v["code"];
            result = json::parse( SchErcExclude( me, json{ { "key", v["key"] },
                                                           { "exclude", step.value( "exclude", true ) },
                                                           { "comment", step.value( "comment", "" ) } }.dump() ) );
        }
        else if( what == "label" )
        {
            // A label placed on the sheet that shows the file named (eeschema's label tool, the
            // dialog's text and shape given)
            stage = "label";
            int  index = -1;
            json sheets = json::parse( SchSheets( me ) );

            for( size_t i = 0; i < sheets.size(); ++i )
            {
                if( sheets[i].value( "file", "" ) == step.value( "file", "" ) && index < 0 )
                    index = (int) i;
            }

            if( index < 0 )
            {
                out["skipped"] = true;
                out["ok"] = true;
                out["converged"] = true;
                steps.push_back( out );
                return;
            }

            auto [px, py] = showPoint( me, viewers[by], index, step.value( "fx", 0.5 ), step.value( "fy", 0.5 ) );
            SchDrawTool( me, step.value( "tool", "hierLabel" ) );
            SchDrawBegin( me, px, py, true, step.value( "props", json::object() ).dump() );
            SchDrawMotion( me, px, py, true );
            result = json::parse( SchDrawClick( me, px, py, true, false ) );
            SchDrawTool( me, "" );
        }
        else if( what == "syncPins" )
        {
            // Sync Sheet Pins on the first sheet whose lists the action applies to
            stage = "syncPins";
            std::string action = step.value( "action", "" );
            json        sheets = json::parse( SchSheetPins( me, "" ) );
            json        request;

            for( const json& s : sheets )
            {
                bool labels = !s["labels"].empty(), pins = !s["pins"].empty();

                if( ( action == "addPins" || action == "removeLabel" ) && labels )
                    request = { { "path", s["path"] }, { "label", s["labels"][0]["kiid"] } };
                else if( action == "removePin" && pins )
                    request = { { "path", s["path"] }, { "pin", s["pins"][0]["kiid"] } };
                else if( ( action == "useLabel" || action == "usePin" ) && labels && pins )
                    request = { { "path", s["path"] }, { "label", s["labels"][0]["kiid"] }, { "pin", s["pins"][0]["kiid"] } };

                if( !request.is_null() )
                    break;
            }

            if( request.is_null() )
            {
                out["skipped"] = true;
                out["ok"] = true;
                out["converged"] = true;
                steps.push_back( out );
                return;
            }

            request["action"] = action;

            if( action == "addPins" )
                request["labels"] = json::array( { request["label"] } );

            out["request"] = request;
            result = json::parse( SchSheetPinsSync( me, request.dump() ) );
            out["lists"] = json::parse( SchSheetPins( me, request.value( "path", "" ) ) );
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
        else if( what == "swap" || what == "attribute" || what == "pinAlt" )
        {
            // M10 g: a selection by reference or pin (findTargets()), then eeschema's Swap / Swap Pins /
            // Swap Pin Labels / Swap Unit Labels, an Attributes toggle, or a pin's alternate function
            stage = what;
            json targets = findTargets( me, step.value( "select", json::object() ) );

            if( targets.is_null() )
            {
                out["skipped"] = true;
                out["ok"] = true;
                out["converged"] = true;
                steps.push_back( out );
                return;
            }

            json at = selectTargets( me, viewers[by], targets );

            if( at.is_null() )
            {
                out["ok"] = false;
                out["error"] = "could not select " + targets.dump();
                ok = false;
                steps.push_back( out );
                return;
            }

            out["selection"] = at["selection"];
            out["actions"] = json::parse( SchSelectionActions( me ) );
            double ax = at["x"].get<double>(), ay = at["y"].get<double>();

            if( what == "swap" )
            {
                result = json::parse( SchEditSwap( me, step.value( "kind", "swap" ), ax, ay ) );
            }
            else if( what == "attribute" )
            {
                result = json::parse( SchEditToggleAttribute( me, step.value( "name", "dnp" ), ax, ay ) );
            }
            else
            {
                // The pin's functions as the Properties panel lists them; "next" is the first alternate
                std::string pinKiid = targets["kiids"][0].get<std::string>();
                json        props = json::parse( SchItemProperties( me, pinKiid ) );
                std::string alt = step.value( "alt", "next" );
                out["pin"] = props.value( "pin", json() );

                if( alt == "next" )
                {
                    json fns = out["pin"].is_object() ? out["pin"].value( "functions", json::array() ) : json::array();
                    alt = fns.size() > 1 ? fns[1].get<std::string>() : "";
                }

                result = json::parse( SchEditSetPinAlt( me, pinKiid, alt ) );
                out["after"] = json::parse( SchItemProperties( me, pinKiid ) ).value( "pin", json() );
            }

            if( result.contains( "message" ) )
                out["message"] = result["message"];

            SchSelectionCancel( me );
        }
        else if( what == "changeSymbols" )
        {
            // Change Symbols / Update Symbols from Library: the dialog's state, the official libraries
            // it needs written as the page fetches them, then the change (one group)
            stage = "changeSymbols";
            const char* root = std::getenv( "KICAD_WEB_SYMLIB_ROOT" );
            json        request = step.value( "request", json::object() );
            request["libRoot"] = root ? root : "/symlib";

            if( step.contains( "select" ) )
            {
                json targets = findTargets( me, step["select"] );

                if( targets.is_null() || selectTargets( me, viewers[by], targets ).is_null() )
                {
                    out["skipped"] = true;
                    out["ok"] = true;
                    out["converged"] = true;
                    steps.push_back( out );
                    return;
                }

                request["kiid"] = targets["kiids"][0];
            }

            json info = json::parse( SchChangeSymbolsInfo( me, request.dump() ) );

            for( const json& lib : info.value( "libraries", json::array() ) )
            {
                if( !lib.value( "available", false ) && lib.contains( "official" ) )
                {
                    std::string error;
                    symlibPath( lib["official"], &error );
                }
            }

            info = json::parse( SchChangeSymbolsInfo( me, request.dump() ) );
            out["info"] = info;

            if( step.contains( "fields" ) )
                request["fields"] = step["fields"];

            if( step.contains( "options" ) )
                request["options"] = step["options"];

            result = json::parse( SchChangeSymbols( me, request.dump() ) );
            out["processed"] = result.value( "processed", 0 );
            out["messages"] = result.value( "messages", json::array() );
            SchSelectionCancel( me );
        }
        else if( what == "variant" )
        {
            stage = "variant";
            json request = step.value( "request", json::object() );
            result = json::parse( SchVariantEdit( me, request.dump() ) );

            if( step.value( "expectFail", false ) )
            {
                out["ok"] = !result.value( "ok", false );
                out["error"] = result.value( "error", "" );
                out["converged"] = true;
                ok &= out["ok"].get<bool>();
                steps.push_back( out );
                return;
            }
        }
        else if( what == "setVariant" )
        {
            // The variant this person views and edits: this copy only, nothing for the server
            stage = "setVariant";
            json r = json::parse( SchSetCurrentVariant( me, step.value( "name", "" ) ) );
            out["ok"] = r.value( "ok", false );
            out["variants"] = r;
            out["converged"] = true;
            ok &= out["ok"].get<bool>();
            steps.push_back( out );
            return;
        }
        else if( what == "variants" )
        {
            // Every copy lists the same variants (each its own current one)
            stage = "variants";
            json va = json::parse( SchVariants( aA ) ), vs = json::parse( SchVariants( aS ) ),
                 vb = json::parse( SchVariants( aB ) );
            out["variants"] = va["variants"];
            out["current"] = { { "a", va["current"] }, { "b", vb["current"] } };
            out["ok"] = va["variants"] == vs["variants"] && vs["variants"] == vb["variants"];
            out["converged"] = out["ok"];
            ok &= out["ok"].get<bool>();
            steps.push_back( out );
            return;
        }
        else if( what == "setup" )
        {
            // M10 d: a Schematic Setup page's changes (one op on the page's project item)
            stage = "setup";
            json changes = step.value( "changes", json::object() );

            // (M10 d2: a step on a net chain the project may not have: "ifChain"; "renameChain" names
            // [from, to], the changes are the chain under its new name)
            json chains = json::parse( SchSetup( me ) )["pages"][NET_CHAINS_KIID]["chains"];
            std::string needs = step.contains( "renameChain" ) ? step["renameChain"][0].get<std::string>()
                                                              : step.value( "ifChain", "" );

            if( !needs.empty() && !chains.contains( needs ) )
            {
                out["ok"] = true;
                out["skipped"] = "no net chain " + needs;
                out["converged"] = true;
                steps.push_back( out );
                return;
            }

            if( step.contains( "renameChain" ) )
            {
                std::string to = step["renameChain"][1];
                changes[( json::json_pointer( "/chains" ) / needs ).to_string()] = nullptr;
                changes[( json::json_pointer( "/chains" ) / to ).to_string()] = chains[needs];
            }

            result = json::parse( SchSetupSet( me, json{ { "kiid", step.value( "kiid", "" ) }, { "changes", changes } }.dump() ) );

            if( step.value( "expectFail", false ) )
            {
                out["ok"] = !result.value( "ok", false );
                out["error"] = result.value( "error", "" );
                out["converged"] = true;
                ok &= out["ok"].get<bool>();
                steps.push_back( out );
                return;
            }

            out["state"] = result.value( "state", json() );
        }
        else if( what == "find" || what == "netNav" )
        {
            // M10 e: Find's matches (or the net navigator's nets and a net's items) are the same on every copy
            stage = what;
            json req = { { "find", step.value( "find", "" ) }, { "options", step.value( "options", json::object() ) } };

            if( step.contains( "sheetIndex" ) )
            {
                SCH_SHEET_LIST sheets = GetSchematic( me )->BuildSheetListSortedByPageNumbers();
                size_t         i = step["sheetIndex"].get<size_t>();
                req["sheet"] = i < sheets.size() ? std::string( sheets[i].Path().AsString().utf8_str() ) : "";
            }

            json r[3];
            int  copies[3] = { aA, aS, aB };

            for( int i = 0; i < 3; i++ )
            {
                if( what == "find" )
                    r[i] = json::parse( SchFind( copies[i], req.dump() ) );
                else if( step.contains( "net" ) )
                    r[i] = json::parse( SchNetNavigatorNet( copies[i], step.value( "net", "" ) ) );
                else
                    r[i] = json::parse( SchNetNavigatorNets( copies[i] ) );
            }

            out["result"] = r[1];
            out["same"] = r[0] == r[1] && r[1] == r[2];

            if( !out["same"].get<bool>() )
            {
                out["a"] = r[0];
                out["b"] = r[2];
            }

            out["count"] = what == "find" ? r[1].value( "matches", json::array() ).size()
                           : step.contains( "net" ) ? r[1].value( "sheets", json::array() ).size()
                                                    : r[1].value( "nets", json::array() ).size();
            out["ok"] = r[1].value( "ok", false ) && out["same"].get<bool>()
                        && ( !step.contains( "expect" ) || out["count"] == step["expect"] )
                        && ( !step.contains( "atLeast" ) || out["count"].get<size_t>() >= step["atLeast"].get<size_t>() );
            out["converged"] = true;
            ok &= out["ok"].get<bool>();
            steps.push_back( out );
            return;
        }
        else if( what == "sheetRename" || what == "sheetPage" )
        {
            // M10 e: the hierarchy navigator's Rename / Edit Page Number on the n-th sheet in page order
            stage = what;
            SCH_SHEET_LIST sheets = GetSchematic( me )->BuildSheetListSortedByPageNumbers();
            size_t         i = step.value( "sheetIndex", 1 );
            json           req = { { "path", i < sheets.size() ? std::string( sheets[i].Path().AsString().utf8_str() ) : "" } };

            if( what == "sheetRename" )
            {
                req["name"] = step.value( "name", "" );
                result = json::parse( SchSheetRename( me, req.dump() ) );
            }
            else
            {
                req["page"] = step.value( "page", "" );
                result = json::parse( SchSheetSetPage( me, req.dump() ) );
            }

            if( step.value( "expectFail", false ) )
            {
                out["ok"] = !result.value( "ok", false );
                out["error"] = result.value( "error", "" );
                out["converged"] = true;
                ok &= out["ok"].get<bool>();
                steps.push_back( out );
                return;
            }
        }
        else if( what == "replace" || what == "replaceAll" )
        {
            // M10 e: Replace on the n-th match of this copy's Find, or Replace All: one op group
            stage = what;
            json req = { { "find", step.value( "find", "" ) },
                         { "replace", step.value( "replace", "" ) },
                         { "options", step.value( "options", json::object() ) } };

            if( what == "replace" )
            {
                json   found = json::parse( SchFind( me, req.dump() ) )["matches"];
                size_t n = step.value( "index", 0 );
                req["match"] = n < found.size() ? found[n] : json();
                result = json::parse( SchReplace( me, req.dump() ) );
            }
            else
            {
                result = json::parse( SchReplaceAll( me, req.dump() ) );
                out["count"] = result.value( "count", 0 );

                if( step.contains( "expect" ) && out["count"] != step["expect"] )
                    result = { { "ok", false }, { "error", "replaced " + out["count"].dump() + ", expected " + step["expect"].dump() } };
            }

            if( result.value( "ok", false ) && what == "replace" && !result.value( "replaced", false ) && !step.value( "expectNoChange", false ) )
                result = { { "ok", false }, { "error", "nothing replaced" } };
        }
        else if( what == "embedFile" )
        {
            // M10 d2: Embedded Files' Add, a file of the step's text
            stage = "embedFile";
            result = json::parse( SchEmbeddedFileAdd( me, json{ { "name", step.value( "name", "" ) },
                                                                { "data", SHAREDCOPPER::Base64Encode( step.value( "text", "" ) ) } }
                                                                  .dump() ) );
            out["state"] = result.value( "state", json() );

            // Every copy holds the file's bytes
            json data = json::parse( SchEmbeddedFileData( me, step.value( "name", "" ) ) );
            out["roundTrip"] = SHAREDCOPPER::Base64Decode( data.value( "data", "" ) ) == step.value( "text", "" );

            if( !out["roundTrip"].get<bool>() )
                result = { { "ok", false }, { "error", "the embedded file's bytes differ from the file's" } };
        }
        else if( what == "netChain" )
        {
            // M10 d2: commit a potential net chain (the n-th, in terminal order) under a name
            stage = "netChain";
            json potentials = json::parse( SchNetChains( me, R"({"all":true})" ) )["potentials"];
            size_t n = step.value( "potential", 0 );
            out["potentials"] = potentials.size();

            if( n >= potentials.size() && step.value( "ifAny", false ) )
            {
                out["ok"] = true;
                out["skipped"] = "no potential net chain";
                out["converged"] = true;
                steps.push_back( out );
                return;
            }

            if( n >= potentials.size() )
            {
                result = { { "ok", false }, { "error", "no potential net chain #" + std::to_string( n ) } };
            }
            else
            {
                result = json::parse( SchNetChainCreate( me, json{ { "name", step.value( "name", "" ) },
                                                                   { "from", potentials[n]["from"] },
                                                                   { "to", potentials[n]["to"] } }
                                                                     .dump() ) );
            }

            out["state"] = result.value( "state", json() );
        }
        else if( what == "setupState" )
        {
            // Every copy holds the same Schematic Setup (each page's state)
            stage = "setupState";
            json sa = json::parse( SchSetup( aA ) ), ss = json::parse( SchSetup( aS ) ), sb = json::parse( SchSetup( aB ) );
            out["pages"] = ss["pages"];
            out["ok"] = sa["pages"] == ss["pages"] && ss["pages"] == sb["pages"];
            out["converged"] = out["ok"];
            ok &= out["ok"].get<bool>();
            steps.push_back( out );
            return;
        }
        else if( what == "setupConcurrent" )
        {
            // a and b change one page from the same state; the server takes a's group, then b's merged
            // value by value (server/src/session.ts plan(): b's item was changed by another client after
            // its base); both clients then take the server's canonical results in order
            stage = "setupConcurrent";
            json ra = json::parse( SchSetupSet( aA, step.value( "a", json::object() ).dump() ) );
            json rb = json::parse( SchSetupSet( aB, step.value( "b", json::object() ).dump() ) );
            out["a"] = ra;
            out["b"] = rb;
            out["ok"] = ra.value( "ok", false ) && rb.value( "ok", false );

            if( !out["ok"] )
            {
                ok = false;
                steps.push_back( out );
                return;
            }

            json merged = json::array();

            for( const json& op : rb["ops"] )
            {
                if( op.value( "complete", false ) && op.contains( "props" ) )
                    merged.push_back( { { "kind", "props" }, { "kiid", op["kiid"] }, { "state", op["after"] }, { "props", op["props"] } } );
                else
                    merged.push_back( { { "kind", "modify" }, { "kiid", op["kiid"] }, { "state", op["after"] } } );
            }

            stage = "server";
            json ca = json::parse( SchCollabApply( aS, planned( ra["ops"] ).dump(), true ) );
            json cb = json::parse( SchCollabApply( aS, merged.dump(), true ) );
            out["serverOk"] = ca.value( "ok", false ) && cb.value( "ok", false );

            stage = "peers";
            bool peers = true;

            for( int copy : { aA, aB } )
            {
                for( const json* c : { &ca, &cb } )
                    peers &= json::parse( SchCollabApply( copy, planned( ( *c )["ops"] ).dump(), false ) ).value( "ok", false );
            }

            out["peerOk"] = peers;
            undo["a"].push_back( ra["ops"] );
            undo["b"].push_back( rb["ops"] );
            redo["a"].clear();
            redo["b"].clear();

            // Both changes are in every copy's page
            json page = json::parse( SchSetup( aS ) )["pages"][step.at( "a" ).value( "kiid", "" )];
            bool both = true;

            for( const json* side : { &step.at( "a" ), &step.at( "b" ) } )
            {
                for( const auto& [pointer, value] : side->at( "changes" ).items() )
                    both &= page.contains( json::json_pointer( pointer ) ) && page[json::json_pointer( pointer )] == value;
            }

            out["state"] = page;
            out["bothKept"] = both;

            json fa = json::parse( SchCollabFingerprints( aA ) );
            json fs = json::parse( SchCollabFingerprints( aS ) );
            json fb = json::parse( SchCollabFingerprints( aB ) );
            out["fingerprints"] = { { "a", fa }, { "s", fs }, { "b", fb } };
            out["converged"] = fa == fs && fs == fb;
            out["ok"] = out["serverOk"].get<bool>() && peers && both;
            ok &= out["ok"].get<bool>() && out["converged"].get<bool>();
            steps.push_back( out );
            return;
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
