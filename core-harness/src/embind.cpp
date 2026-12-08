/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Embind API of the KiCad web core (docs/build/m0-recipe.md §5.2). Every call is synchronous
 * and blocks on KiCad's thread pool, so the module must run on Node's main thread or in a Web
 * Worker, never on a browser's main thread.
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
 * Schematics (schematic.h; eeschema's engine, kicad-cli's code paths):
 *   schLoad(files, root) -> handle   files: {"relative/path": Uint8Array} (the .kicad_sch hierarchy,
 *                                 the .kicad_pro); root: the root sheet's path among them
 *   schSave(h) -> Uint8Array      the root sheet, `kicad-cli sch upgrade --force` semantics
 *   schErc(h) -> JSON             {"summary", "report"}: `kicad-cli sch erc --format json --units mm
 *                                 --severity-all`
 *   schNetlist(h) -> string       `kicad-cli sch export netlist` (KiCad s-expression)
 *   schNets(h) -> JSON            the nets and their pins: [{"name", "nodes": ["REF-PIN"]}]
 *   schStats(h) -> JSON           sheets, screens, symbols, nets, timings
 *   schFree(h)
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
 * Schematic viewer (sch_viewer.h), eeschema's SCH_VIEW + SCH_PAINTER on the same two canvases. Its
 * handles are in the same space as the board viewer's: the viewer* calls above that move the camera
 * and draw (Free, Resize, ZoomFit, Pan, Zoom, SetViewport, Camera, Render, Pixels, FrameStats,
 * Backend, HitTest, Highlight, Configure) take either; world units are nm for both.
 *   schViewerCreate(sch, w, h) -> v, schViewerCreateGpu(sch, w, h, canvasKey) -> v | 0,
 *   schViewerGpuError(); schSheets(sch) -> JSON (the hierarchy); schViewerShowSheet(v, path) -> bool;
 *   schViewerSheet(v) -> JSON; schViewerHighlightNet(v, name);
 *   schFindSymbols(sch, refsJson) -> JSON; schNetSheets(sch, net) -> JSON
 *
 * Schematic collaboration (sch_collab.h; one document = the whole sheet hierarchy):
 *   schCollabApply(sch, opsJson, capture) -> {"ok","ops"|"error"}; schCollabStateOf(sch, kiid) -> JSON|"null"
 *   schCollabSave(sch) -> {"<sheet file>": text}; schCollabFingerprints(sch) -> {"<sheet file>": hash}
 *   schFidelity(sch, maxExamples) -> JSON; schListItems(sch, file, limit) -> JSON
 *   schExportOlder(sch, target, dryRun, force, boardProject) -> JSON (report + the sheet files for that
 *       KiCad; boardProject, the board's .kicad_pro or "", gives the board's sections)
 *   projectFileWithBoard(schematicProject, boardProject) -> the one .kicad_pro of both (project_file.h)
 *   projectFileDowngrade(projectFile, target) -> JSON (report + the .kicad_pro for that KiCad)
 *   projectFileSplitRules(projectFile) -> JSON {"text" (without SharedCopper's key), "rules" | null}
 *   projectFileWithRules(projectFile, rules) -> the project file holding them (design_rules.h)
 *   checkDesignRules(h, rules) -> JSON {"ok", "messages"}: KiCad's "Check rule syntax"
 *   schReplaceDuplicateKiids(sch) -> count (when a document is made)
 *   schEditSetProps(sch, kiid, json) -> ops
 *
 * Schematic tools (sch_selection.h; eeschema's selection, move, edit and wire tools, one UI event per
 * call, on the sheet the schematic's viewer shows; points in nm, mods 1 Shift 2 Ctrl 4 Alt):
 *   schSelectionConfigure(sch, json), schSelectionClick/Disambiguate/DoubleClick/DragStart(sch, x, y,
 *   mods), schSelectionChoose(sch, json), schSelectionAreaMove/AreaEnd(sch, x, y),
 *   schSelectionCancel(sch), schSelectionSet(sch, kiidsJson), schSelectionGet(sch) -> JSON;
 *   schMoveBegin(sch, drag, x, y), schMoveChoose(sch, drag, x, y, choice, more) (after a "pending"),
 *   schMoveTo(sch, x, y, snap), schMoveEnd(sch) -> ops,
 *   schMoveCancel(sch); schEditRotate(sch, clockwise, x, y), schEditMirror(sch, vertical, x, y),
 *   schEditDeleteSelection(sch, x, y) -> ops; schEditSwap(sch, kind, x, y), schEditToggleAttribute(sch,
 *   name, x, y) -> ops; schSelectionActions(sch) -> what the context menus offer
 *
 * Symbol edits (sch_symbol_edits.h): schChangeSymbolsInfo(sch, json), schChangeSymbols(sch, json) -> ops
 *   (Change Symbols / Update Symbols from Library), schEditSetPinAlt(sch, pinKiid, alt) -> ops,
 *   schVariants(sch), schVariantEdit(sch, json) -> ops, schSetCurrentVariant(sch, name) (this copy only)
 *
 * Schematic Setup (sch_setup.h): schSetup(sch) -> every page's settings, schSetupSet(sch, json) -> ops,
 *   schEmbeddedFileAdd(sch, json) -> ops, schEmbeddedFileData(sch, name), schNetChainPotentials(sch),
 *   schNetChainCreate(sch, json) -> ops; the board's share of the project file (project_pieces.h, collab.h):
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
 * Find / Replace and the net navigator (sch_find.h): schFind(sch, json) -> matches, schReplace(sch, json),
 *   schReplaceAll(sch, json) -> ops, schNetNavigatorNets(sch), schNetNavigatorNet(sch, net),
 *   schSheetRename(sch, json), schSheetSetPage(sch, json) -> ops (the hierarchy navigator's)
 *
 * kicad-cli's plots and netlists (sch_exports.h, the server's export jobs): schPlotJob(sch, optionsJson),
 *   schNetlistJob(sch, optionsJson) -> {"ok", "exitCode", "report", "files": [{"name", "data"}]}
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
 * Footprints from libraries (footprints.h; libraries are .pretty directories in the virtual FS):
 *   footprintPreview(libDir, name), editAddFootprint(h, libDir, name, x, y, optsJson) -> ops,
 *   editExchangeFootprints(h, libRoot, requestJson) -> ops (Change/Update Footprints),
 *   footprintInfo(h, kiidOrRef), footprintLibId(h, kiid)
 *
 * Schematic <-> board (project_sync.h; pcbnew's Update PCB from Schematic and eeschema's Update
 * Schematic from PCB on a project's board and schematic): projectUpdatePcbDefaults(),
 *   projectFootprintLibs(sch, libRoot), projectUpdatePcb(h, sch, libRoot, optsJson, dryRun) -> ops on
 *   the board, projectUpdateSchematicDefaults(), projectUpdateSchematic(sch, h, optsJson, dryRun) ->
 *   ops on the schematic, projectRelinkFootprints(h, sch, libRoot) -> ops on the board
 *
 * Assign Footprints (cvpcb.h; CvPcb's model): footprintInfoRows(libDir), cvpcbSetFootprintInfo(json),
 *   cvpcbSymbols(sch, libRoot, allowDuplicateSheetNames), cvpcbFootprints(sch, requestJson),
 *   cvpcbAssign(sch, requestJson) -> ops on the schematic, cvpcbLibraryDir(sch, libRoot, nickname)
 *
 * Symbol Fields Table and BOM (sch_fields_table.h; the dialog's model, kicad-cli's BOM jobs):
 *   schFieldsTableOpen(sch, requestJson), schFieldsTableView(sch), schFieldsTableDo(sch, actionsJson)
 *   -> the table, schFieldsTableApply(sch) -> ops, schFieldsTableExport(sch, formatJson),
 *   schFieldsTableClose(sch), schBomJob(sch, optionsJson), schBomXml(sch), schBomPresets(sch),
 *   schBomPresetSave(sch, json) -> ops on the presets item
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
 *   decouplingCandidates(h) (for the schematic suggester) -> JSON, editSetFields(h, changesJson) -> ops;
 *   on the schematic (sch_decoupling.h): schDecouplingLinks(sch) -> JSON, projectDecouplingAttach(sch, h)
 *   (the project's board resolves the schematic's links; h 0 detaches)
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
#include "basics.h"
#include "placement.h"
#include "collab.h"
#include "cvpcb.h"
#include "sch_fields_table.h"
#include "decoupling.h"
#include "footprints.h"
#include "project_sync.h"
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
#include "sch_clipboard.h"
#include "sch_collab.h"
#include "sch_drawing.h"
#include "sch_erc.h"
#include "sch_hierarchy.h"
#include "sch_properties.h"
#include "sch_symbols.h"
#include "sch_exports.h"
#include "model_scenes.h"
#include "pcb_exports.h"
#include "sch_find.h"
#include "sch_setup.h"
#include "sch_symbol_edits.h"
#include "sch_selection.h"
#include "sch_viewer.h"
#include "schematic.h"
#include "selection.h"
#include "viewer.h"
#include "zones.h"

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

namespace
{
int g_nextDir = 1;


void writeBytes( const std::string& aPath, const val& aBytes )
{
    std::vector<uint8_t> data = emscripten::convertJSArrayToNumberVector<uint8_t>( aBytes );
    std::ofstream        out( aPath, std::ios::binary );
    out.write( reinterpret_cast<const char*>( data.data() ), data.size() );
}


void writeText( const std::string& aPath, const std::string& aData )
{
    std::ofstream out( aPath, std::ios::binary );
    out.write( aData.data(), aData.size() );
}


std::string readText( const std::string& aPath )
{
    std::ifstream      in( aPath, std::ios::binary );
    std::ostringstream ss;
    ss << in.rdbuf();
    return ss.str();
}


/// A file's contents, the file removed: a save read back is not kept in the virtual filesystem (its
/// files are JS memory, and a big board's save is tens of MB).
std::string takeText( const std::string& aPath )
{
    std::string data = readText( aPath );
    unlink( aPath.c_str() );
    return data;
}


/// Remove a handle's directory of the virtual filesystem and everything in it.
void removeTree( const std::string& aDir )
{
    std::error_code ec;
    std::filesystem::remove_all( aDir, ec );
}


val toUint8Array( const std::string& aData )
{
    val view = val( emscripten::typed_memory_view( aData.size(),
                                                   reinterpret_cast<const uint8_t*>( aData.data() ) ) );
    // Copy out of the wasm heap: the view dies with aData.
    return val::global( "Uint8Array" ).new_( view );
}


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
    std::string dir = "/work/" + std::to_string( g_nextDir++ );
    mkdir( "/work", 0755 );
    mkdir( dir.c_str(), 0755 );

    // The file name shows in the drawing sheet ("File:") and names the project
    if( aStem.empty() || aStem.find( '/' ) != std::string::npos )
        aStem = "board";

    std::string pcb = dir + "/" + aStem + ".kicad_pcb";
    writeBytes( pcb, aPcb );

    if( !aPro.isNull() && !aPro.isUndefined() )
        writeBytes( dir + "/" + aStem + ".kicad_pro", aPro );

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

    return toUint8Array( takeText( out ) );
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
    return "{\"summary\":" + summary + ",\"report\":" + takeText( report ) + "}";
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
            writeText( src + "/" + stem + ".kicad_pro", readText( proPath ) );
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
        result.set( "data", toUint8Array( readText( out ) ) );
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
        removeTree( it->second );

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


std::map<int, std::string> g_schDirs;
std::map<int, std::string> g_schRoots;


/// mkdir -p for the virtual filesystem.
void makeDirs( const std::string& aDir )
{
    for( size_t i = 1; i <= aDir.size(); ++i )
    {
        if( i == aDir.size() || aDir[i] == '/' )
            mkdir( aDir.substr( 0, i ).c_str(), 0755 );
    }
}


/// Load a schematic project: aFiles maps relative paths to bytes (the .kicad_sch hierarchy, the
/// .kicad_pro, ...), aRoot names the root sheet among them.
int schLoad( val aFiles, std::string aRoot )
{
    std::string dir = "/work/sch" + std::to_string( g_nextDir++ );
    makeDirs( dir );

    val keys = val::global( "Object" ).call<val>( "keys", aFiles );
    int n = keys["length"].as<int>();

    for( int i = 0; i < n; ++i )
    {
        std::string rel = keys[i].as<std::string>();

        if( rel.empty() || rel[0] == '/' || rel.find( ".." ) != std::string::npos )
            throw std::runtime_error( "schLoad: bad file name '" + rel + "'" );

        std::string path = dir + "/" + rel;
        makeDirs( path.substr( 0, path.rfind( '/' ) ) );
        writeBytes( path, aFiles[rel] );
    }

    wxString err;
    int      h = KICADWEB::SchLoad( wxString::FromUTF8( dir + "/" + aRoot ), true, &err );

    if( !h )
        throw std::runtime_error( "schLoad: " + err.ToStdString() );

    g_schDirs[h] = dir;
    g_schRoots[h] = aRoot;
    return h;
}


/// The root sheet saved as `kicad-cli sch upgrade --force` saves it.
val schSave( int aHandle )
{
    std::string out = g_schDirs[aHandle] + "/saved.kicad_sch";
    wxString    err;

    if( !KICADWEB::SchUpgradeSave( aHandle, wxString::FromUTF8( out ), &err ) )
        throw std::runtime_error( "schSave: " + err.ToStdString() );

    val data = toUint8Array( readText( out ) );
    unlink( out.c_str() );
    return data;
}


/// ERC as `kicad-cli sch erc --format json --units mm --severity-all`: {"summary", "report"}.
std::string schErc( int aHandle )
{
    std::string report = g_schDirs[aHandle] + "/erc.json";
    std::string summary = KICADWEB::SchErc( aHandle, wxString::FromUTF8( report ) );
    return "{\"summary\":" + summary + ",\"report\":" + takeText( report ) + "}";
}


/// The KiCad s-expression netlist (`kicad-cli sch export netlist`).
std::string schNetlist( int aHandle )
{
    std::string out = g_schDirs[aHandle] + "/netlist.net";
    std::string summary = KICADWEB::SchNetlist( aHandle, wxString::FromUTF8( out ) );

    if( !nlohmann::json::parse( summary, nullptr, false ).value( "ok", false ) )
        throw std::runtime_error( "schNetlist: " + summary );

    return takeText( out );
}


void schFree( int aHandle )
{
    KICADWEB::SchMoveCancel( aHandle );
    KICADWEB::SchFree( aHandle );

    // The project's files, as for a board (freeBoard)
    if( auto it = g_schDirs.find( aHandle ); it != g_schDirs.end() )
        removeTree( it->second );

    g_schDirs.erase( aHandle );
    g_schRoots.erase( aHandle );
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


int schViewerCreate( int aSch, int aWidth, int aHeight )
{
    int v = KICADWEB::SchViewerCreate( aSch, aWidth, aHeight, 0 );

    if( !v )
        throw std::runtime_error( "schViewerCreate: no such schematic or bad size" );

    return v;
}


/// 0 when the GPU canvas cannot be made (schViewerGpuError says why).
int schViewerCreateGpu( int aSch, int aWidth, int aHeight, int aCanvasKey )
{
    return aCanvasKey > 0 ? KICADWEB::SchViewerCreate( aSch, aWidth, aHeight, aCanvasKey ) : 0;
}


// The viewer calls the page's frame loop makes take a board viewer's or a schematic viewer's handle
// (sch_viewer.h: SCH_VIEWER_FIRST_HANDLE): one camera and frame path for both canvases.
using KICADWEB::IsSchViewer;

std::string viewerBackend( int v )
{
    return IsSchViewer( v ) ? KICADWEB::SchViewerBackend( v ) : KICADWEB::ViewerBackend( v );
}

void viewerFree( int v )
{
    IsSchViewer( v ) ? KICADWEB::SchViewerFree( v ) : KICADWEB::ViewerFree( v );
}

void viewerResize( int v, int w, int h )
{
    IsSchViewer( v ) ? KICADWEB::SchViewerResize( v, w, h ) : KICADWEB::ViewerResize( v, w, h );
}

void viewerZoomFit( int v )
{
    IsSchViewer( v ) ? KICADWEB::SchViewerZoomFit( v ) : KICADWEB::ViewerZoomFit( v );
}

void viewerPan( int v, double dx, double dy )
{
    IsSchViewer( v ) ? KICADWEB::SchViewerPan( v, dx, dy ) : KICADWEB::ViewerPan( v, dx, dy );
}

void viewerZoom( int v, double f, double x, double y )
{
    IsSchViewer( v ) ? KICADWEB::SchViewerZoom( v, f, x, y ) : KICADWEB::ViewerZoom( v, f, x, y );
}

void viewerSetViewport( int v, double x0, double y0, double nmpp )
{
    IsSchViewer( v ) ? KICADWEB::SchViewerSetViewport( v, x0, y0, nmpp ) : KICADWEB::ViewerSetViewport( v, x0, y0, nmpp );
}

std::string viewerCamera( int v )
{
    return IsSchViewer( v ) ? KICADWEB::SchViewerCamera( v ) : KICADWEB::ViewerCamera( v );
}

bool viewerRender( int v, bool force )
{
    return IsSchViewer( v ) ? KICADWEB::SchViewerRender( v, force ) : KICADWEB::ViewerRender( v, force );
}

std::string viewerFrameStats( int v )
{
    return IsSchViewer( v ) ? KICADWEB::SchViewerFrameStats( v ) : KICADWEB::ViewerFrameStats( v );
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
    return IsSchViewer( v ) ? KICADWEB::SchViewerHitTest( v, x, y ) : KICADWEB::ViewerHitTest( v, x, y );
}

/// A board viewer's highlight is a net code (viewerHighlightNet); a schematic viewer's a name
/// (schViewerHighlightNet)
std::string viewerHighlight( int v )
{
    return IsSchViewer( v ) ? KICADWEB::SchViewerHighlight( v ) : KICADWEB::ViewerHighlight( v );
}

void viewerConfigure( int v, const std::string& json )
{
    IsSchViewer( v ) ? KICADWEB::SchViewerConfigure( v, json ) : KICADWEB::ViewerConfigure( v, json );
}


val viewerPixels( int aViewer )
{
    const uint8_t* px = IsSchViewer( aViewer ) ? KICADWEB::SchViewerPixels( aViewer ) : KICADWEB::ViewerPixels( aViewer );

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

    emscripten::function( "schLoad", &schLoad );
    emscripten::function( "schSave", &schSave );
    emscripten::function( "schErc", &schErc );
    emscripten::function( "schNetlist", &schNetlist );
    emscripten::function( "schNets", &KICADWEB::SchNets );
    emscripten::function( "schStats", &KICADWEB::SchStats );
    emscripten::function( "schFree", &schFree );
    emscripten::function( "schSheets", &KICADWEB::SchSheets );
    emscripten::function( "schFindSymbols", &KICADWEB::SchFindSymbols );
    emscripten::function( "schNetSheets", &KICADWEB::SchNetSheets );

    emscripten::function( "schCollabApply", &KICADWEB::SchCollabApply );
    emscripten::function( "schCollabStateOf", &KICADWEB::SchCollabStateOf );
    emscripten::function( "schCollabSave", &KICADWEB::SchCollabSave );
    emscripten::function( "schCollabFingerprints", &KICADWEB::SchCollabFingerprints );
    emscripten::function( "schFidelity", &KICADWEB::SchFidelityReport );
    emscripten::function( "schListItems", &KICADWEB::SchListItems );
    emscripten::function( "schExportOlder", &KICADWEB::SchExportOlder );
    emscripten::function( "projectFileWithBoard", &KICADWEB::ProjectFileWithBoard );
    emscripten::function( "projectFileDowngrade", &KICADWEB::ProjectFileDowngrade );
    emscripten::function( "projectFileSplitRules", &KICADWEB::ProjectFileSplitRules );
    emscripten::function( "projectFileWithRules", &KICADWEB::ProjectFileWithRules );
    emscripten::function( "checkDesignRules", &KICADWEB::CheckDesignRules );
    emscripten::function( "schReplaceDuplicateKiids", &KICADWEB::SchReplaceDuplicateKiids );
    emscripten::function( "schEditSetProps", &KICADWEB::SchEditSetProps );

    emscripten::function( "schSelectionConfigure", &KICADWEB::SchSelectionConfigure );
    emscripten::function( "schSelectionClick", &KICADWEB::SchSelectionClick );
    emscripten::function( "schSelectionDisambiguate", &KICADWEB::SchSelectionDisambiguate );
    emscripten::function( "schSelectionChoose", &KICADWEB::SchSelectionChoose );
    emscripten::function( "schSelectionDoubleClick", &KICADWEB::SchSelectionDoubleClick );
    emscripten::function( "schSelectionDragStart", &KICADWEB::SchSelectionDragStart );
    emscripten::function( "schSelectionAreaMove", &KICADWEB::SchSelectionAreaMove );
    emscripten::function( "schSelectionAreaEnd", &KICADWEB::SchSelectionAreaEnd );
    emscripten::function( "schSelectionCancel", &KICADWEB::SchSelectionCancel );
    emscripten::function( "schSelectionSet", &KICADWEB::SchSelectionSet );
    emscripten::function( "schSelectionGet", &KICADWEB::SchSelectionGet );
    emscripten::function( "schMoveBegin", &KICADWEB::SchMoveBegin );
    emscripten::function( "schMoveChoose", &KICADWEB::SchMoveChoose );
    emscripten::function( "schMoveTo", &KICADWEB::SchMoveTo );
    emscripten::function( "schMoveEnd", &KICADWEB::SchMoveEnd );
    emscripten::function( "schMoveCancel", &KICADWEB::SchMoveCancel );
    emscripten::function( "schEditRotate", &KICADWEB::SchEditRotate );
    emscripten::function( "schEditMirror", &KICADWEB::SchEditMirror );
    emscripten::function( "schEditDeleteSelection", &KICADWEB::SchEditDeleteSelection );
    emscripten::function( "schEditSwap", &KICADWEB::SchEditSwap );
    emscripten::function( "schEditToggleAttribute", &KICADWEB::SchEditToggleAttribute );
    emscripten::function( "schSelectionActions", &KICADWEB::SchSelectionActions );
    emscripten::function( "schChangeSymbolsInfo", &KICADWEB::SchChangeSymbolsInfo );
    emscripten::function( "schChangeSymbols", &KICADWEB::SchChangeSymbols );
    emscripten::function( "schEditSetPinAlt", &KICADWEB::SchEditSetPinAlt );
    emscripten::function( "schVariants", &KICADWEB::SchVariants );
    emscripten::function( "schVariantEdit", &KICADWEB::SchVariantEdit );
    emscripten::function( "schSetCurrentVariant", &KICADWEB::SchSetCurrentVariant );
    emscripten::function( "schSetup", &KICADWEB::SchSetup );
    emscripten::function( "schSetupSet", &KICADWEB::SchSetupSet );
    emscripten::function( "schFind", &KICADWEB::SchFind );
    emscripten::function( "schReplace", &KICADWEB::SchReplace );
    emscripten::function( "schReplaceAll", &KICADWEB::SchReplaceAll );
    emscripten::function( "schNetNavigatorNets", &KICADWEB::SchNetNavigatorNets );
    emscripten::function( "schNetNavigatorNet", &KICADWEB::SchNetNavigatorNet );
    emscripten::function( "schPlotJob", &KICADWEB::SchPlotJob );
    emscripten::function( "schNetlistJob", &KICADWEB::SchNetlistJob );
    emscripten::function( "schSheetRename", &KICADWEB::SchSheetRename );
    emscripten::function( "schSheetSetPage", &KICADWEB::SchSheetSetPage );
    emscripten::function( "schEmbeddedFileAdd", &KICADWEB::SchEmbeddedFileAdd );
    emscripten::function( "schEmbeddedFileData", &KICADWEB::SchEmbeddedFileData );
    emscripten::function( "schNetChainPotentials", &KICADWEB::SchNetChainPotentials );
    emscripten::function( "schNetChainCreate", &KICADWEB::SchNetChainCreate );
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
    emscripten::function( "schDrawTool", &KICADWEB::SchDrawTool );
    emscripten::function( "schDrawConfigure", &KICADWEB::SchDrawConfigure );
    emscripten::function( "schDrawState", &KICADWEB::SchDrawState );
    emscripten::function( "schDrawBegin", &KICADWEB::SchDrawBegin );
    emscripten::function( "schDrawMotion", &KICADWEB::SchDrawMotion );
    emscripten::function( "schDrawClick", &KICADWEB::SchDrawClick );
    emscripten::function( "schDrawFinish", &KICADWEB::SchDrawFinish );
    emscripten::function( "schDrawUndoSegment", &KICADWEB::SchDrawUndoSegment );
    emscripten::function( "schDrawPosture", &KICADWEB::SchDrawPosture );
    emscripten::function( "schDrawCancel", &KICADWEB::SchDrawCancel );
    emscripten::function( "schDrawTransform", &KICADWEB::SchDrawTransform );
    emscripten::function( "schLibSymbolPreview", &KICADWEB::SchLibSymbolPreview );
    emscripten::function( "schItemProperties", &KICADWEB::SchItemProperties );
    emscripten::function( "schEditSetField", &KICADWEB::SchEditSetField );
    emscripten::function( "schDrawSheetPlace", &KICADWEB::SchDrawSheetPlace );
    emscripten::function( "schClipboardCopy", &KICADWEB::SchClipboardCopy );
    emscripten::function( "schClipboardCut", &KICADWEB::SchClipboardCut );
    emscripten::function( "schClipboardPaste", &KICADWEB::SchClipboardPaste );
    emscripten::function( "schClipboardDuplicate", &KICADWEB::SchClipboardDuplicate );
    emscripten::function( "schAnnotateDefaults", &KICADWEB::SchAnnotateDefaults );
    emscripten::function( "schAnnotate", &KICADWEB::SchAnnotate );
    emscripten::function( "schClearAnnotation", &KICADWEB::SchClearAnnotation );
    emscripten::function( "schSheetPins", &KICADWEB::SchSheetPins );
    emscripten::function( "schSheetPinsSync", &KICADWEB::SchSheetPinsSync );
    emscripten::function( "schErcRun", &KICADWEB::SchErcRun );
    emscripten::function( "schErcReport", &KICADWEB::SchErcReport );
    emscripten::function( "schErcShow", &KICADWEB::SchErcShow );
    emscripten::function( "schErcClear", &KICADWEB::SchErcClear );
    emscripten::function( "schErcExclude", &KICADWEB::SchErcExclude );

    emscripten::function( "schViewerCreate", &schViewerCreate );
    emscripten::function( "schViewerCreateGpu", &schViewerCreateGpu );
    emscripten::function( "schViewerGpuError", &KICADWEB::SchViewerGpuError );
    emscripten::function( "schViewerShowSheet", &KICADWEB::SchViewerShowSheet );
    emscripten::function( "schViewerSheet", &KICADWEB::SchViewerSheet );
    emscripten::function( "schViewerHighlightNet", &KICADWEB::SchViewerHighlightNet );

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

    emscripten::function( "footprintPreview", &KICADWEB::FootprintPreview );
    emscripten::function( "editAddFootprint", &KICADWEB::EditAddFootprint );
    emscripten::function( "editExchangeFootprints", &KICADWEB::EditExchangeFootprints );
    // Update PCB from Schematic / Update Schematic from PCB (project_sync.h)
    emscripten::function( "projectUpdatePcbDefaults", &KICADWEB::ProjectUpdatePcbDefaults );
    emscripten::function( "projectFootprintLibs", &KICADWEB::ProjectFootprintLibs );
    emscripten::function( "projectUpdatePcb", &KICADWEB::ProjectUpdatePcb );
    emscripten::function( "projectUpdateSchematicDefaults", &KICADWEB::ProjectUpdateSchematicDefaults );
    emscripten::function( "projectUpdateSchematic", &KICADWEB::ProjectUpdateSchematic );
    emscripten::function( "projectRelinkFootprints", &KICADWEB::ProjectRelinkFootprints );
    // Assign Footprints (cvpcb.h)
    emscripten::function( "footprintInfoRows", &KICADWEB::FootprintInfoRows );
    emscripten::function( "cvpcbSetFootprintInfo", &KICADWEB::CvpcbSetFootprintInfo );
    emscripten::function( "cvpcbSymbols", &KICADWEB::CvpcbSymbols );
    emscripten::function( "cvpcbFootprints", &KICADWEB::CvpcbFootprints );
    emscripten::function( "cvpcbAssign", &KICADWEB::CvpcbAssign );
    emscripten::function( "cvpcbLibraryDir", &KICADWEB::CvpcbLibraryDir );
    // Symbol Fields Table and BOM (sch_fields_table.h)
    emscripten::function( "schFieldsTableOpen", &KICADWEB::SchFieldsTableOpen );
    emscripten::function( "schFieldsTableView", &KICADWEB::SchFieldsTableView );
    emscripten::function( "schFieldsTableDo", &KICADWEB::SchFieldsTableDo );
    emscripten::function( "schFieldsTableApply", &KICADWEB::SchFieldsTableApply );
    emscripten::function( "schFieldsTableExport", &KICADWEB::SchFieldsTableExport );
    emscripten::function( "schFieldsTableClose", &KICADWEB::SchFieldsTableClose );
    emscripten::function( "schBomJob", &KICADWEB::SchBomJob );
    emscripten::function( "schBomXml", &KICADWEB::SchBomXml );
    emscripten::function( "schBomPresets", &KICADWEB::SchBomPresets );
    emscripten::function( "schBomPresetSave", &KICADWEB::SchBomPresetSave );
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
    emscripten::function( "schDecouplingLinks", &KICADWEB::SchListDecouplingLinks );
    emscripten::function( "projectDecouplingAttach", &KICADWEB::ProjectDecouplingAttach );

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
