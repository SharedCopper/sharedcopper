/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Embind API of the KiCad web core (docs/build/m0-recipe.md §5.2). Every call is synchronous
 * and blocks on KiCad's thread pool, so the module must run on Node's main thread or in a Web
 * Worker, never on a browser's main thread.
 *
 * The board and what every page uses. The schematic's calls are in embind_sch.cpp, which only
 * kicad-web-core links: kicad-web-board, for a page that shows a board alone, leaves eeschema out.
 *
 *   init(configJson)              -> 0 on success (idempotent)
 *   loadBoard(pcb, pro?)          -> handle > 0 (throws on error); pro may be null/undefined
 *   loadBoardNamed(pcb, pro, stem) the same, saved in the virtual filesystem as <stem>.kicad_pcb
 *   saveBoard(h)                  -> Uint8Array, kicad-cli `pcb upgrade --force` semantics
 *   collabSave(h)                 the same, tracks in reload order (KiCad patch 0023)
 *   runDrc(h, optsJson)           -> JSON report (kicad-cli --format json), plus "summary"
 *   fillZones(h)                  -> JSON summary
 *   exportOlder(h, optsJson)      -> {report: JSON string, data: Uint8Array | null}: KiCad's "Export
 *                                 for Older KiCad Version" (`kicad-cli pcb downgrade`); opts
 *                                 {"target": "10.0", "dryRun": bool, "force": bool}; data is the
 *                                 file in the target's format (null for a dry run or a refusal)
 *   pcbExportJob(h, command, optsJson) -> JSON {"ok", "exitCode", "report", "error"?, "files": [{"name",
 *                                 "data" (base64)}]}: `kicad-cli pcb export <command>` with its options
 *                                 (pcb_exports.h; the job may change the board: run it on a copy); "render"
 *                                 is `kicad-cli pcb render`
 *   pcbModels(h)                  -> JSON {"ok", "projectDir", "models": [{"reference", "model", "expanded",
 *                                 "path", "scene"}]}: the
 *                                 footprints' 3D models as the raytracer resolves them, and the scene file
 *                                 each needs in the folder named by KICADWEB_3D_SCENES (model_scenes.h)
 *   stats(h), selfCheck(), version()
 *   freeBoard(h)                  also frees the board's viewers, and removes its files from the
 *                                 virtual filesystem (the upload and saves under /work/<n>)
 *   setEnv(name, value)           process environment for the core (e.g. KICAD_WEB_FONT_DIRS),
 *                                 before init()
 *   fontIndex() -> string         the fonts in KICAD_WEB_FONT_DIRS, one face per line, as
 *                                 KICAD_WEB_FONT_INDEX reads them (web/font/fontconfig_web.cpp)
 *
 * Board viewer (viewer.h), drawing with KiCad's VIEW + PCB_PAINTER into a pixel buffer:
 *   viewerCreate(h, w, h) -> v    viewerFree(v), viewerResize(v, w, h)
 *   viewerCreateGpu(h, w, h, canvasKey) -> v | 0   KiCad's GPU canvas on WebGPU, presenting into the
 *                                 canvas the page registered (Module.kicadWebGpu, see gpu_canvas.h);
 *                                 viewerGpuError() -> why it returned 0; viewerBackend(v) -> "webgpu" | "webgpu-lost" | "cairo"
 *   viewerZoomFit(v), viewerPan(v, dx, dy), viewerZoom(v, factor, sx, sy),
 *   viewerSetViewport(v, x0nm, y0nm, nmPerPixel), viewerCamera(v) -> JSON
 *   viewerRender(v, force) -> bool (drew a frame)
 *   viewerPixels(v) -> Uint8Array view of the RGBA frame in the wasm heap (copy it out before the
 *                      next call into the core: the view is invalidated by heap growth)
 *   viewerFrameStats(v), viewerLayers(v) -> JSON; viewerSetLayerVisible(v, layer, on)
 *   viewerPreviewLayer(v, layer | -1) (a hidden layer drawn faintly)
 *   viewerHitTest(v, sx, sy) -> JSON | "null" (what a click there selects first, selection.h);
 *   viewerHighlightNet(v, net); viewerHighlight(v) -> JSON; viewerConfigure(v, json)
 *   viewerShowDiff(v, beforeBoard, json) -> JSON (the history's visual diff, viewer.h; beforeBoard 0 clears)
 *
 * Project files (project_file.h, design_rules.h):
 *   projectFileWithBoard(schematicProject, boardProject) -> the one .kicad_pro of both (project_file.h)
 *   projectFileDowngrade(projectFile, target) -> JSON (report + the .kicad_pro for that KiCad)
 *   projectFileSplitRules(projectFile) -> JSON {"text" (without SharedCopper's key), "rules" | null}
 *   projectFileWithRules(projectFile, rules) -> the project file holding them (design_rules.h)
 *   checkDesignRules(h, rules) -> JSON {"ok", "messages"}: KiCad's "Check rule syntax"
 *
 * Board Setup: the board's share of the project file (project_pieces.h, collab.h):
 *   boardProjectPieces(h) -> {"net-settings", "text-variables"}, boardProjectPieceSet(h, json) -> ops
 *   Board Setup's Embedded Files: boardEmbeddedFileAdd(h, json) -> ops, boardEmbeddedFileData(h, name);
 *   The board's Properties panel (item_properties.h): boardItemProperties(h, kiidsJson),
 *   boardSetItemProperties(h, json) -> ops, boardItemPropertyKey(h, json) -> ops (fields and custom
 *   properties added, removed, renamed); Edit Text and Graphics Properties (global_edit.h):
 *   boardTextAndGraphicsInfo(h), boardEditTextAndGraphics(h, json) -> ops; Pad Properties (pad_properties.h):
 *   boardPadProperties(h, kiid), boardSetPadProperties(h, json) -> ops, boardPadSettings(h, json) -> ops (copy,
 *   paste and push pad properties);
 *   Board Setup's board-file pages: boardSetupRemovals(h, json) -> what fewer layers remove,
 *   boardSetupStackup(h, json) -> the stackup for a copper layer count, and Export to Clipboard's text
 *
 * Collaboration (collab.h; op JSON in collab.cpp):
 *   collabApply(h, opsJson, capture) -> {"ok","ops"|"error"}   collabStateOf(h, kiid) -> JSON|"null"
 *   collabFingerprint(h, kiid)
 *   editDragBegin(h, kiidsJson), editDragMove(h, dxNm, dyNm), editDragEnd(h) -> ops, editDragCancel(h)
 *   editDragRotate(h, degrees, xNm, yNm), editDragFlip(h, xNm, yNm) -> {"ok","bbox"} (R / F mid-drag)
 *   editDelete(h, kiidsJson) -> ops; editSetProps(h, kiid, valuesJson) -> ops
 *   itemInfo(h, kiid) -> JSON|"null"; listItems(h, class, limit) -> JSON
 *   listRatsnest(h, limit), listLocalRatsnest(h) (the lines of what is being dragged) -> JSON
 *   fidelityReport(h, maxExamples) -> JSON
 *
 * Grid and active layer (viewer.h): viewerSetGrid(v, sx, sy, ox, oy, snap, visible), viewerGrid(v),
 * viewerSetActiveLayer(v, layer)
 *
 * Interactive router (router.h; every call returns JSON {ok, error?, state, ops?}):
 *   routerStart(h, x, y, layer, mods), routerMove(h, x, y, mods), routerClick(h, x, y, mods),
 *   routerFinish(h), routerCancel(h), routerUndoSegment(h), routerSwitchLayer(h, layer),
 *   routerPlaceVia(h, type), routerFlipPosture(h), routerConfigure(h, json), routerInfo(h),
 *   routerDragBegin(h, x, y, freeAngle, mods), routerDragMove(h, x, y, mods),
 *   routerDragEnd(h, x, y, mods), routerDragCancel(h)
 *
 * Drawing tools (pcb_drawing.h; every call returns JSON {ok, tool, inProgress, layer, preview?, ops?, ...}):
 *   pcbDrawTool(h, json), pcbDrawEvent(h, json), pcbDrawLayer(h, layer), pcbDrawState(h)
 * Point editing (point_edit.h; {ok, active, hovered, dragging, points, ops?}): pointEditBegin(h),
 *   pointEditEvent(h, json), pointEditEnd(h)
 *
 * Zones (zones.h): listNets(h), zoneDefaults(h, layer), zoneInfo(h, kiid),
 *   zoneDrawBegin(h, x, y, settingsJson), zoneDrawMove(h, x, y, mods), zoneDrawClick(h, x, y, mods),
 *   zoneDrawUndo(h), zoneDrawFinish(h), zoneDrawCancel(h), zoneDrawMode(h, "45"|"free"),
 *   zoneSetSettings(h, kiid, json, refill), zoneSetOutline(h, kiid, json, refill),
 *   zoneFill(h, kiidsJson, unfill) -> ops
 *
 * Autorouting, the board side (autoroute.h; the router runs outside the core):
 *   autorouteExportDsn(h, optsJson) -> {dsn, ignoreClasses, routable}, autorouteImportSes(h, ses,
 *   optsJson) -> ops (one commit: the routes only)
 *
 * ECAD-MCAD exchange, the board side (mcad.h; the formats live outside the core):
 *   mcadExport(h, optsJson) -> the board's mechanical and copper geometry,
 *   mcadApply(h, changesJson) -> ops (one commit) and each change's result
 *
 * Footprints from libraries (footprints.h; libraries are .pretty directories in the virtual FS):
 *   footprintPreview(libDir, name), editAddFootprint(h, libDir, name, x, y, optsJson) -> ops,
 *   editExchangeFootprints(h, libRoot, requestJson) -> ops (Change/Update Footprints),
 *   footprintInfo(h, kiidOrRef), footprintLibId(h, kiid)
 *
 * Basics (basics.h): editRotate(h, kiidsJson, degrees), editFlip(h, kiidsJson) -> ops,
 *   editCopy(h, kiidsJson) -> {text}, editPaste(h, text, x, y)
 *
 * Placement (placement.h; pcbnew's Align/Distribute, Move Exactly, Position Relative To and Create
 * Array on KiCad's code; items from selectionForAction with the tool's action name):
 *   editAlign(h, kiidsJson, mode, x, y), editDistribute(h, kiidsJson, mode),
 *   editMoveExact(h, kiidsJson, optsJson), editPositionRelative(h, kiidsJson, optsJson),
 *   editCreateArray(h, kiidsJson, optsJson) -> ops; positionRelativeInfo(h, kiidsJson, refJson),
 *   polarConvert(json), placementBoxes(h, kiidsJson) (tests)
 *
 * Decoupling links (decoupling.h; the "Decouples" footprint field): listDecouplingLinks(h),
 *   decouplingCandidates(h) (for the schematic suggester) -> JSON, editSetFields(h, changesJson) -> ops
 *
 * Selection (selection.h; KiCad's PCB_SELECTION_TOOL, one UI event per call, world nm, mods 1 Shift
 * 2 Ctrl/Cmd 4 Alt; every call returns JSON {ok, selection, pending?, rejected?, ...}):
 *   selectionConfigure(h, json), selectionClick(h, x, y, mods), selectionDisambiguate(h, x, y, mods),
 *   selectionChoose(h, json), selectionBrighten(h, kiidsJson), selectionDoubleClick(h, x, y, mods),
 *   selectionDragStart(h, x, y, mods), selectionAreaMove(h, x, y), selectionAreaEnd(h, x, y),
 *   selectionCancel(h), selectionSet(h, kiidsJson), selectionGet(h),
 *   selectionForAction(h, action, x, y), selectionEndAction(h), selectionCandidates(h, x, y)
 */

#include "autoroute.h"
#include "mcad.h"
#include "basics.h"
#include "placement.h"
#include "collab.h"
#include "decoupling.h"
#include "footprints.h"
#include "design_rules.h"
#include "project_file.h"
#include "harness.h"
#include "headless_app.h"
#include "global_edit.h"
#include "item_properties.h"
#include "pad_properties.h"
#include "pcb_drawing.h"
#include "point_edit.h"
#include "router.h"
#include "model_scenes.h"
#include "pcb_exports.h"
#include "selection.h"
#include "viewer.h"
#include "zones.h"

#include "embind_util.h"
#include "sch_viewer.h"

#include <emscripten/bind.h>
#include <emscripten/val.h>

#include <nlohmann/json.hpp>

#include <filesystem>
#include <fstream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <sys/stat.h>
#include <unistd.h>

#include <wx/string.h>

// web/font/fontconfig_web.cpp
std::string KICADWEB_FontIndex();

using emscripten::val;
using namespace KICADWEB::EMBIND;

namespace
{
std::map<int, std::string> g_paths;
std::map<int, std::string> g_stems;


int init( std::string aConfigJson )
{
    static char  arg0[] = "kicad-web-core";
    static char* argv[] = { arg0, nullptr };
    wxString     err;

    if( !KICADWEB::StartHeadless( 1, argv, &err ) )
        throw std::runtime_error( "init failed: " + err.ToStdString() );

    return 0;
}


int loadBoardNamed( val aPcb, val aPro, std::string aStem )
{
    std::string dir = "/work/" + std::to_string( NextWorkDir() );
    mkdir( "/work", 0755 );
    mkdir( dir.c_str(), 0755 );

    // The file name shows in the drawing sheet ("File:") and names the project
    if( aStem.empty() || aStem.find( '/' ) != std::string::npos )
        aStem = "board";

    std::string pcb = dir + "/" + aStem + ".kicad_pcb";
    WriteBytes( pcb, aPcb );

    if( !aPro.isNull() && !aPro.isUndefined() )
        WriteBytes( dir + "/" + aStem + ".kicad_pro", aPro );

    wxString err;
    int      h = KICADWEB::LoadBoard( wxString::FromUTF8( pcb ), &err );

    if( !h )
        throw std::runtime_error( "loadBoard: " + err.ToStdString() );

    g_paths[h] = dir;
    g_stems[h] = aStem;
    return h;
}


int loadBoard( val aPcb, val aPro )
{
    return loadBoardNamed( aPcb, aPro, "board" );
}


val saveBoardWith( int aHandle, bool aReloadOrder )
{
    std::string out = g_paths[aHandle] + "/saved.kicad_pcb";
    wxString    err;

    if( !KICADWEB::UpgradeSave( aHandle, wxString::FromUTF8( out ), &err, aReloadOrder ) )
        throw std::runtime_error( "saveBoard: " + err.ToStdString() );

    return ToUint8Array( TakeText( out ) );
}


val saveBoard( int aHandle ) { return saveBoardWith( aHandle, false ); }

/// The collaboration save: tracks in the order a reload numbers their nets, so the server's and
/// every client's copy (loaded at different times) save byte-identical files.
val collabSave( int aHandle ) { return saveBoardWith( aHandle, true ); }


std::string runDrc( int aHandle, std::string aOptsJson )
{
    bool        refill = aOptsJson.find( "\"refillZones\":true" ) != std::string::npos;
    std::string report = g_paths[aHandle] + "/drc.json";
    std::string summary = KICADWEB::RunDrc( aHandle, refill, wxString::FromUTF8( report ) );
    return "{\"summary\":" + summary + ",\"report\":" + TakeText( report ) + "}";
}


val exportOlder( int aHandle, std::string aOptsJson )
{
    nlohmann::json opts = nlohmann::json::parse( aOptsJson, nullptr, false );

    if( opts.is_discarded() || !opts.is_object() )
        throw std::runtime_error( "exportOlder: options must be a JSON object" );

    std::string target = opts.value( "target", std::string() );
    bool        dryRun = opts.value( "dryRun", false );
    bool        force = opts.value( "force", false );

    // The source is saved under the board's own name in a folder of its own, with the project
    // file next to it, so the export resolves the same project variables the board uses.
    const std::string& dir = g_paths[aHandle];
    const std::string& stem = g_stems[aHandle];
    std::string        src = dir + "/export";

    if( !dryRun )
    {
        mkdir( src.c_str(), 0755 );
        struct stat pro;
        std::string proPath = dir + "/" + stem + ".kicad_pro";

        if( stat( proPath.c_str(), &pro ) == 0 )
            WriteText( src + "/" + stem + ".kicad_pro", ReadText( proPath ) );
    }

    std::string out = dir + "/export-out.kicad_pcb";
    unlink( out.c_str() );

    std::string report = KICADWEB::ExportOlder( aHandle, wxString::FromUTF8( target ), dryRun, force,
                                                wxString::FromUTF8( src + "/" + stem + ".kicad_pcb" ),
                                                wxString::FromUTF8( out ) );

    val result = val::object();
    result.set( "report", report );

    struct stat st;

    if( !dryRun && stat( out.c_str(), &st ) == 0
        && nlohmann::json::parse( report, nullptr, false ).value( "ok", false ) )
        result.set( "data", ToUint8Array( ReadText( out ) ) );
    else
        result.set( "data", val::null() );

    unlink( out.c_str() );
    return result;
}


std::string fillZones( int aHandle ) { return KICADWEB::FillZones( aHandle ); }
std::string stats( int aHandle ) { return KICADWEB::Stats( aHandle ); }
std::string selfCheck() { return KICADWEB::SelfCheck(); }
std::string version() { return KICADWEB::Version(); }


void freeBoard( int aHandle )
{
    KICADWEB::ViewerFreeAllOf( aHandle );
    KICADWEB::FreeBoard( aHandle );

    // The board's files (upload, project file, exports) are JS memory in the virtual filesystem:
    // without this every board ever loaded stays there (a server reopening documents, rebuilding old
    // versions or checking imports would grow by each board's size every time)
    if( auto it = g_paths.find( aHandle ); it != g_paths.end() )
        RemoveTree( it->second );

    g_paths.erase( aHandle );
    g_stems.erase( aHandle );
}

void setEnv( std::string aName, std::string aValue )
{
    setenv( aName.c_str(), aValue.c_str(), 1 );
}


std::string fontIndex()
{
    return KICADWEB_FontIndex();
}


int viewerCreate( int aBoard, int aWidth, int aHeight )
{
    int v = KICADWEB::ViewerCreate( aBoard, aWidth, aHeight );

    if( !v )
        throw std::runtime_error( "viewerCreate: no such board or bad size" );

    return v;
}


/// 0 when the GPU canvas cannot be made: the page falls back to viewerCreate (viewerGpuError says why).
int viewerCreateGpu( int aBoard, int aWidth, int aHeight, int aCanvasKey )
{
    return KICADWEB::ViewerCreateGpu( aBoard, aWidth, aHeight, aCanvasKey );
}


// The viewer calls the page's frame loop makes take a board viewer's or a schematic viewer's handle
// (sch_viewer.h: SCH_VIEWER_FIRST_HANDLE): one camera and frame path for both canvases. The schematic's
// side is embind_sch.cpp's (SchViewerCalls()), in the cores that have the schematic.
using KICADWEB::IsSchViewer;

const SCH_VIEWER_CALLS& sch( int v )
{
    if( !SchViewerCalls() )
        throw std::runtime_error( "viewer " + std::to_string( v ) + ": this core has no schematic" );

    return *SchViewerCalls();
}

std::string viewerBackend( int v )
{
    return IsSchViewer( v ) ? sch( v ).backend( v ) : KICADWEB::ViewerBackend( v );
}

void viewerFree( int v )
{
    IsSchViewer( v ) ? sch( v ).free( v ) : KICADWEB::ViewerFree( v );
}

void viewerResize( int v, int w, int h )
{
    IsSchViewer( v ) ? sch( v ).resize( v, w, h ) : KICADWEB::ViewerResize( v, w, h );
}

void viewerZoomFit( int v )
{
    IsSchViewer( v ) ? sch( v ).zoomFit( v ) : KICADWEB::ViewerZoomFit( v );
}

void viewerPan( int v, double dx, double dy )
{
    IsSchViewer( v ) ? sch( v ).pan( v, dx, dy ) : KICADWEB::ViewerPan( v, dx, dy );
}

void viewerZoom( int v, double f, double x, double y )
{
    IsSchViewer( v ) ? sch( v ).zoom( v, f, x, y ) : KICADWEB::ViewerZoom( v, f, x, y );
}

void viewerSetViewport( int v, double x0, double y0, double nmpp )
{
    IsSchViewer( v ) ? sch( v ).setViewport( v, x0, y0, nmpp ) : KICADWEB::ViewerSetViewport( v, x0, y0, nmpp );
}

std::string viewerCamera( int v )
{
    return IsSchViewer( v ) ? sch( v ).camera( v ) : KICADWEB::ViewerCamera( v );
}

bool viewerRender( int v, bool force )
{
    return IsSchViewer( v ) ? sch( v ).render( v, force ) : KICADWEB::ViewerRender( v, force );
}

std::string viewerFrameStats( int v )
{
    return IsSchViewer( v ) ? sch( v ).frameStats( v ) : KICADWEB::ViewerFrameStats( v );
}

/// A schematic viewer has no layer list (eeschema's canvas shows every layer)
std::string viewerLayers( int v )
{
    return IsSchViewer( v ) ? std::string( "[]" ) : KICADWEB::ViewerLayers( v );
}

void viewerSetLayerVisible( int v, int layer, bool visible )
{
    if( !IsSchViewer( v ) )
        KICADWEB::ViewerSetLayerVisible( v, layer, visible );
}

void viewerPreviewLayer( int v, int layer )
{
    if( !IsSchViewer( v ) )
        KICADWEB::ViewerPreviewLayer( v, layer );
}

std::string viewerHitTest( int v, double x, double y )
{
    return IsSchViewer( v ) ? sch( v ).hitTest( v, x, y ) : KICADWEB::ViewerHitTest( v, x, y );
}

/// A board viewer's highlight is a net code (viewerHighlightNet); a schematic viewer's a name
/// (schViewerHighlightNet)
std::string viewerHighlight( int v )
{
    return IsSchViewer( v ) ? sch( v ).highlight( v ) : KICADWEB::ViewerHighlight( v );
}

void viewerConfigure( int v, const std::string& json )
{
    IsSchViewer( v ) ? sch( v ).configure( v, json ) : KICADWEB::ViewerConfigure( v, json );
}


val viewerPixels( int aViewer )
{
    const uint8_t* px = IsSchViewer( aViewer ) ? sch( aViewer ).pixels( aViewer ) : KICADWEB::ViewerPixels( aViewer );

    if( !px )
        return val::null();

    nlohmann::json camera = nlohmann::json::parse( viewerCamera( aViewer ) );
    size_t         n = camera["width"].get<size_t>() * camera["height"].get<size_t>() * 4;
    return val( emscripten::typed_memory_view( n, px ) );
}

} // namespace


EMSCRIPTEN_BINDINGS( kicad_web_core )
{
    emscripten::function( "init", &init );
    emscripten::function( "loadBoard", &loadBoard );
    emscripten::function( "loadBoardNamed", &loadBoardNamed );
    emscripten::function( "saveBoard", &saveBoard );
    emscripten::function( "collabSave", &collabSave );
    emscripten::function( "runDrc", &runDrc );
    emscripten::function( "fillZones", &fillZones );
    emscripten::function( "exportOlder", &exportOlder );
    emscripten::function( "pcbExportJob", &KICADWEB::PcbExportJob );
    emscripten::function( "pcbModels", &KICADWEB::PcbModels );
    emscripten::function( "stats", &stats );
    emscripten::function( "selfCheck", &selfCheck );
    emscripten::function( "version", &version );
    emscripten::function( "freeBoard", &freeBoard );
    emscripten::function( "setEnv", &setEnv );
    emscripten::function( "fontIndex", &fontIndex );

    emscripten::function( "projectFileWithBoard", &KICADWEB::ProjectFileWithBoard );
    emscripten::function( "projectFileDowngrade", &KICADWEB::ProjectFileDowngrade );
    emscripten::function( "projectFileSplitRules", &KICADWEB::ProjectFileSplitRules );
    emscripten::function( "projectFileWithRules", &KICADWEB::ProjectFileWithRules );
    emscripten::function( "checkDesignRules", &KICADWEB::CheckDesignRules );

    emscripten::function( "boardProjectPieces", &KICADWEB::BoardProjectPieces );
    emscripten::function( "boardProjectPieceSet", &KICADWEB::BoardProjectPieceSet );
    emscripten::function( "boardSetupRemovals", &KICADWEB::BoardSetupRemovals );
    emscripten::function( "boardSetupStackup", &KICADWEB::BoardSetupStackup );
    emscripten::function( "boardEmbeddedFileAdd", &KICADWEB::BoardEmbeddedFileAdd );
    emscripten::function( "boardEmbeddedFileData", &KICADWEB::BoardEmbeddedFileData );
    emscripten::function( "boardItemProperties", &KICADWEB::BoardItemProperties );
    emscripten::function( "boardSetItemProperties", &KICADWEB::BoardSetItemProperties );
    emscripten::function( "boardItemPropertyKey", &KICADWEB::BoardItemPropertyKey );
    emscripten::function( "boardTextAndGraphicsInfo", &KICADWEB::BoardTextAndGraphicsInfo );
    emscripten::function( "boardEditTextAndGraphics", &KICADWEB::BoardEditTextAndGraphics );
    emscripten::function( "boardPadProperties", &KICADWEB::BoardPadProperties );
    emscripten::function( "boardSetPadProperties", &KICADWEB::BoardSetPadProperties );
    emscripten::function( "boardPadSettings", &KICADWEB::BoardPadSettings );

    emscripten::function( "viewerCreate", &viewerCreate );
    emscripten::function( "viewerCreateGpu", &viewerCreateGpu );
    emscripten::function( "viewerGpuError", &KICADWEB::ViewerGpuError );
    emscripten::function( "viewerBackend", &viewerBackend );
    emscripten::function( "viewerFree", &viewerFree );
    emscripten::function( "viewerResize", &viewerResize );
    emscripten::function( "viewerZoomFit", &viewerZoomFit );
    emscripten::function( "viewerPan", &viewerPan );
    emscripten::function( "viewerZoom", &viewerZoom );
    emscripten::function( "viewerSetViewport", &viewerSetViewport );
    emscripten::function( "viewerCamera", &viewerCamera );
    emscripten::function( "viewerRender", &viewerRender );
    emscripten::function( "viewerPixels", &viewerPixels );
    emscripten::function( "viewerFrameStats", &viewerFrameStats );
    emscripten::function( "viewerLayers", &viewerLayers );
    emscripten::function( "viewerSetLayerVisible", &viewerSetLayerVisible );
    emscripten::function( "viewerPreviewLayer", &viewerPreviewLayer );
    emscripten::function( "viewerHitTest", &viewerHitTest );
    emscripten::function( "viewerHighlightNet", &KICADWEB::ViewerHighlightNet );
    emscripten::function( "viewerShowDiff", &KICADWEB::ViewerShowDiff );
    emscripten::function( "viewerHighlight", &viewerHighlight );
    emscripten::function( "viewerConfigure", &viewerConfigure );

    emscripten::function( "collabApply", &KICADWEB::CollabApply );
    emscripten::function( "collabStateOf", &KICADWEB::CollabStateOf );
    emscripten::function( "collabFingerprint", &KICADWEB::CollabFingerprint );
    emscripten::function( "editDragBegin", &KICADWEB::EditDragBegin );
    emscripten::function( "editDragMove", &KICADWEB::EditDragMove );
    emscripten::function( "editDragRotate", &KICADWEB::EditDragRotate );
    emscripten::function( "editDragFlip", &KICADWEB::EditDragFlip );
    emscripten::function( "editDragEnd", &KICADWEB::EditDragEnd );
    emscripten::function( "editDragCancel", &KICADWEB::EditDragCancel );
    emscripten::function( "editDelete", &KICADWEB::EditDelete );
    emscripten::function( "editSetProps", &KICADWEB::EditSetProps );
    emscripten::function( "itemInfo", &KICADWEB::ItemInfo );
    emscripten::function( "fidelityReport", &KICADWEB::FidelityReport );
    emscripten::function( "listItems", &KICADWEB::ListItems );
    emscripten::function( "listRatsnest", &KICADWEB::ListRatsnest );
    emscripten::function( "listLocalRatsnest", &KICADWEB::ListLocalRatsnest );

    emscripten::function( "viewerSetGrid", &KICADWEB::ViewerSetGrid );
    emscripten::function( "viewerGrid", &KICADWEB::ViewerGrid );
    emscripten::function( "viewerSetActiveLayer", &KICADWEB::ViewerSetActiveLayer );

    emscripten::function( "routerStart", &KICADWEB::RouterStart );
    emscripten::function( "routerMove", &KICADWEB::RouterMove );
    emscripten::function( "routerClick", &KICADWEB::RouterClick );
    emscripten::function( "routerFinish", &KICADWEB::RouterFinish );
    emscripten::function( "routerCancel", &KICADWEB::RouterCancel );
    emscripten::function( "routerUndoSegment", &KICADWEB::RouterUndoSegment );
    emscripten::function( "routerSwitchLayer", &KICADWEB::RouterSwitchLayer );
    emscripten::function( "routerPlaceVia", &KICADWEB::RouterPlaceVia );
    emscripten::function( "routerFlipPosture", &KICADWEB::RouterFlipPosture );
    emscripten::function( "routerConfigure", &KICADWEB::RouterConfigure );
    emscripten::function( "routerInfo", &KICADWEB::RouterInfo );
    emscripten::function( "routerDragBegin", &KICADWEB::RouterDragBegin );
    emscripten::function( "routerDragMove", &KICADWEB::RouterDragMove );
    emscripten::function( "routerDragEnd", &KICADWEB::RouterDragEnd );
    emscripten::function( "routerDragCancel", &KICADWEB::RouterDragCancel );

    emscripten::function( "pcbDrawTool", &KICADWEB::PcbDrawTool );
    emscripten::function( "pcbDrawEvent", &KICADWEB::PcbDrawEvent );
    emscripten::function( "pcbDrawLayer", &KICADWEB::PcbDrawLayer );
    emscripten::function( "pcbDrawState", &KICADWEB::PcbDrawState );
    emscripten::function( "pointEditBegin", &KICADWEB::PointEditBegin );
    emscripten::function( "pointEditEvent", &KICADWEB::PointEditEvent );
    emscripten::function( "pointEditEnd", &KICADWEB::PointEditEnd );

    emscripten::function( "listNets", &KICADWEB::ListNets );
    emscripten::function( "zoneDefaults", &KICADWEB::ZoneDefaults );
    emscripten::function( "zoneInfo", &KICADWEB::ZoneInfo );
    emscripten::function( "zoneDrawBegin", &KICADWEB::ZoneDrawBegin );
    emscripten::function( "zoneDrawMove", &KICADWEB::ZoneDrawMove );
    emscripten::function( "zoneDrawClick", &KICADWEB::ZoneDrawClick );
    emscripten::function( "zoneDrawUndo", &KICADWEB::ZoneDrawUndo );
    emscripten::function( "zoneDrawFinish", &KICADWEB::ZoneDrawFinish );
    emscripten::function( "zoneDrawCancel", &KICADWEB::ZoneDrawCancel );
    emscripten::function( "zoneDrawMode", &KICADWEB::ZoneDrawMode );
    emscripten::function( "zoneSetSettings", &KICADWEB::ZoneSetSettings );
    emscripten::function( "zoneSetOutline", &KICADWEB::ZoneSetOutline );
    emscripten::function( "zoneFill", &KICADWEB::ZoneFill );

    emscripten::function( "autorouteExportDsn", &KICADWEB::AutorouteExportDsn );
    emscripten::function( "autorouteImportSes", &KICADWEB::AutorouteImportSes );

    emscripten::function( "mcadExport", &KICADWEB::McadExport );
    emscripten::function( "mcadApply", &KICADWEB::McadApply );

    emscripten::function( "footprintPreview", &KICADWEB::FootprintPreview );
    emscripten::function( "editAddFootprint", &KICADWEB::EditAddFootprint );
    emscripten::function( "editExchangeFootprints", &KICADWEB::EditExchangeFootprints );
    emscripten::function( "footprintInfo", &KICADWEB::FootprintInfo );
    emscripten::function( "footprintLibId", &KICADWEB::FootprintLibId );

    emscripten::function( "editRotate", &KICADWEB::EditRotate );
    emscripten::function( "editFlip", &KICADWEB::EditFlip );
    emscripten::function( "editCopy", &KICADWEB::EditCopy );
    emscripten::function( "editPaste", &KICADWEB::EditPaste );

    emscripten::function( "editAlign", &KICADWEB::EditAlign );
    emscripten::function( "editDistribute", &KICADWEB::EditDistribute );
    emscripten::function( "placementBoxes", &KICADWEB::PlacementBoxes );
    emscripten::function( "editMoveExact", &KICADWEB::EditMoveExact );
    emscripten::function( "editPositionRelative", &KICADWEB::EditPositionRelative );
    emscripten::function( "positionRelativeInfo", &KICADWEB::PositionRelativeInfo );
    emscripten::function( "editCreateArray", &KICADWEB::EditCreateArray );
    emscripten::function( "polarConvert", &KICADWEB::PolarConvert );

    emscripten::function( "listDecouplingLinks", &KICADWEB::ListDecouplingLinks );
    emscripten::function( "decouplingCandidates", &KICADWEB::DecouplingCandidates );
    emscripten::function( "editSetFields", &KICADWEB::EditSetFields );

    emscripten::function( "selectionConfigure", &KICADWEB::SelectionConfigure );
    emscripten::function( "selectionClick", &KICADWEB::SelectionClick );
    emscripten::function( "selectionDisambiguate", &KICADWEB::SelectionDisambiguate );
    emscripten::function( "selectionChoose", &KICADWEB::SelectionChoose );
    emscripten::function( "selectionBrighten", &KICADWEB::SelectionBrighten );
    emscripten::function( "selectionDoubleClick", &KICADWEB::SelectionDoubleClick );
    emscripten::function( "selectionDragStart", &KICADWEB::SelectionDragStart );
    emscripten::function( "selectionAreaMove", &KICADWEB::SelectionAreaMove );
    emscripten::function( "selectionAreaEnd", &KICADWEB::SelectionAreaEnd );
    emscripten::function( "selectionCancel", &KICADWEB::SelectionCancel );
    emscripten::function( "selectionSet", &KICADWEB::SelectionSet );
    emscripten::function( "selectionGet", &KICADWEB::SelectionGet );
    emscripten::function( "selectionForAction", &KICADWEB::SelectionForAction );
    emscripten::function( "selectionEndAction", &KICADWEB::SelectionEndAction );
    emscripten::function( "selectionCandidates", &KICADWEB::SelectionCandidates );
}
