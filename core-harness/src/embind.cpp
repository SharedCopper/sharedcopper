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
 *   boardReplaceDuplicateKiids(h) -> count (when a document is made)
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
 *   pcbJobsetJob(h, sch, entryJson) -> the same: a job of a KiCad jobset, {"type", "settings"} as the file has them (a DRC
 *                                 compares with sch, or 0)
 *   pcbJobsetSettings(h, command, optsJson) -> JSON {"ok", "type", "settings"}: pcbExportJob()'s options in a jobset
 *   pcbModels(h)                  -> JSON {"ok", "projectDir", "center", "models": [{"footprint", "reference",
 *                                 "model", "expanded", "path", "scene"}]}: the
 *                                 footprints' 3D models as the raytracer resolves them, and the scene file
 *                                 each needs in the folder named by SHAREDCOPPER_3D_SCENES (model_scenes.h)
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
 *                                 canvas the page registered (Module.sharedCopperGpu, see gpu_canvas.h);
 *                                 viewerGpuError() -> why it returned 0; viewerBackend(v) -> "webgpu" | "webgpu-lost" | "cairo"
 *   viewerZoomFit(v), viewerPan(v, dx, dy), viewerZoom(v, factor, sx, sy),
 *   viewerSetViewport(v, x0nm, y0nm, nmPerPixel), viewerCamera(v) -> JSON
 *   viewerRender(v, force) -> bool (drew a frame)
 *   viewerPixels(v) -> Uint8Array view of the RGBA frame in the wasm heap (copy it out before the
 *                      next call into the core: the view is invalidated by heap growth)
 *   viewerFrameStats(v), viewerLayers(v) -> JSON; viewerSetLayerVisible(v, layer, on)
 *   builtinLayerPresets() -> JSON (saved_views.h)
 *   viewerPreviewLayer(v, layer | -1) (a hidden layer drawn faintly)
 *   viewerHitTest(v, sx, sy) -> JSON | "null" (what a click there selects first, selection.h);
 *   viewerHighlightNet(v, json) -> JSON; viewerHighlight(v) -> JSON; viewerConfigure(v, json)
 *   viewerShowDiff(v, beforeBoard, json) -> JSON (the history's visual diff, viewer.h; beforeBoard 0 clears)
 *
 * Plugins (plugin_request.h): boardPluginRequest(h, request, askJson) -> {response: Uint8Array, result: JSON}, and a
 *   schematic's schPluginRequest() (embind_sch.cpp); boardPluginTake(h, client) -> JSON; pluginForget(client)
 *
 * Project files (project_file.h, design_rules.h):
 *   projectFileWithBoard(schematicProject, boardProject) -> the one .kicad_pro of both (project_file.h)
 *   projectFileDowngrade(projectFile, target) -> JSON (report + the .kicad_pro for that KiCad)
 *   projectFileSplitRules(projectFile) -> JSON {"text" (without SharedCopper's key), "rules" | null}
 *   projectFileWithRules(projectFile, rules) -> the project file holding them (design_rules.h)
 *   checkDesignRules(h, rules) -> JSON {"ok", "messages"}: KiCad's "Check rule syntax"
 *
 * Board Setup: the board's share of the project file (project_pieces.h, collab.h):
 *   boardProjectPieces(h) -> {"net-settings", "text-variables"}, boardProjectPieceSet(h, json) -> ops,
 *   boardProjectPiecesSet(h, [json, ...]) -> ops (all of them, or none)
 *   Board Setup's Embedded Files: boardEmbeddedFileAdd(h, json) -> ops, boardEmbeddedFileData(h, name);
 *   Page Settings (board_page.h): boardPageSettings(h), boardPageApply(h, json) -> ops, boardPagePreview(h, json)
 *   -> its SVG; drawingSheetFilesChanged() (.kicad_wks files in the documents' folders changed)
 *   The board's Properties panel (item_properties.h): boardItemProperties(h, kiidsJson),
 *   boardSetItemProperties(h, json) -> ops, boardItemPropertyKey(h, json) -> ops (fields and custom
 *   properties added, removed, renamed); Edit Text and Graphics Properties (global_edit.h):
 *   boardTextAndGraphicsInfo(h), boardEditTextAndGraphics(h, json) -> ops; Pad Properties (pad_properties.h):
 *   boardPadProperties(h, kiid), boardSetPadProperties(h, json) -> ops, boardPadSettings(h, json) -> ops (copy,
 *   paste and push pad properties); the text dialogs (text_properties.h): boardTextProperties(h, json),
 *   boardSetTextProperties(h, json) -> ops; the Dimension Properties dialog (dimension_properties.h):
 *   boardDimensionProperties(h, json), boardSetDimensionProperties(h, json) -> ops; Reference Image Properties
 *   (reference_image_properties.h): boardReferenceImageProperties(h, json), boardSetReferenceImageProperties(h,
 *   json) -> ops; Edit Track & Via Properties and the size keys on selected tracks and vias
 *   (track_edit.h): boardTracksAndViasInfo(h), boardEditTracksAndVias(h, json) -> ops, boardStepTrackViaSize(h,
 *   json) -> ops; Cleanup Tracks & Vias and Edit Teardrops (cleanup_edit.h): boardCleanupTracksAndVias(h, json)
 *   -> the list of changes (and ops), boardTeardropsInfo(h), boardEditTeardrops(h, json) -> ops;
 *   the commands on what is selected (board_commands.h): boardCommandState(h) (which ones fit),
 *   boardCommand(h, json) -> ops;
 *   the DRC panel (pcb_drc.h): drcLibraryNeeds(h, sch, libRoot) (the libraries to fetch first: drc_libraries.h),
 *   pcbDrcRun(h, sch, optsJson), pcbDrcReport(h), pcbDrcShow(h, reportJson), pcbDrcFindings(h, json),
 *   pcbDrcClear(h), pcbDrcExclude(h, json) -> the report and ops, pcbDrcSaveReport(h, json);
 *   microwave shapes (microwave.h): boardMicrowaveShape(h, json) -> its preview, boardAddMicrowaveShape(h, json) -> ops;
 *   microvia stacks (via_stack.h): boardViaStackProperties(h, json), boardSetViaStackProperties(h, json),
 *       boardCreateViaStack(h, json) -> op group; placing one is pcbDrawTool()'s "viaStack";
 *   via stitching (via_stitch.h): boardViaStitchPreview(h, json), boardViaStitchProperties(h, json),
 *   boardSetViaStitchProperties(h, json) -> ops, boardExcludeStitchVias(h, json) -> ops,
 *   boardClearStitchExclusions(h, json) -> ops;
 *   Find (pcb_find.h): pcbFind(h, json) -> the hits, pcbFindShow(h, json) -> the selection;
 *   Find by Properties and Match Properties (properties_tools.h): boardFindByProperties(h, json) -> how many, and
 *   the selection, boardExpressionNames(h), boardMatchInfo(h, kiid), boardMatchTargets(h, json), boardMatchApply(h, json) -> ops;
 *   the net inspector (pcb_net_inspector.h): pcbNetInspector(h), pcbNetRename(h, json) -> ops,
 *   pcbNetDelete(h, json) -> ops;
 *   Board Statistics and the inspection reports (pcb_inspect.h): pcbBoardStatistics(h, json),
 *   pcbSkewAt(h, json), pcbSkew(h, json) (how far a pair's tracks are ahead of each other, pcb_skew.h);
 *   pcbInspectClearance(h, json), pcbInspectConstraints(h, json), pcbInspectDrcItem(h, json) -> the pages,
 *   pcbInspectDrcCodes();
 *   the 3D view's scene (board_scene.h): boardScene(h, json) -> Uint8Array, or what went wrong;
 *   a footprint's 3D models (fp_models.h): boardFootprintModels(h, json) -> json, footprintScene(h, json) -> its scene;
 *   Render Image (board_render.h): boardRenderStart(h, json), boardRenderModel(key, Uint8Array), boardRenderStep()
 *   -> JSON, boardRenderImage(every) -> {width, height, data} | null, boardRenderEnd();
 *   Board Setup's board-file pages: boardSetupRemovals(h, json) -> what fewer layers remove,
 *   boardSetupStackup(h, json) -> the stackup for a copper layer count, and Export to Clipboard's text
 *
 * Collaboration (collab.h; op JSON in collab.cpp):
 *   collabApply(h, opsJson, capture) -> {"ok","ops"|"error"}   collabStateOf(h, kiid) -> JSON|"null"
 *   collabRedo(h, opsJson) -> {"ok","ops","gone","filled"|"error"}   collabFingerprint(h, kiid)
 *   editDragBegin(h, kiidsJson), editDragMove(h, dxNm, dyNm) -> "" or where constraints hold the items
 *     ("[dx, dy]"), editDragEnd(h) -> ops, editDragCancel(h)
 *   editDragAim(h, json {x, y, origin?, pack?}), editDragTo(h, x, y, mods) -> [dx, dy], and the items' new box less that
 *     (x, y, w, h) when they turned with a sub-grid: the same, following a pointer (move_aim.h: the grid, other items'
 *     points),
 *   editPickPoint(h, json) -> {"ok","x","y"}, editPickEnd(h): a point picked on the board (move_aim.h),
 *   editGridPoint(h, json) -> {"ok","x","y","angle","turn","subGrids"}: where a new footprint goes (move_aim.h),
 *   courtyardConflicts(h) -> the KIIDs shown as overlapping during a move or drag (courtyard_conflicts.h)
 *   editDragRotate(h, degrees, xNm, yNm), editDragFlip(h, xNm, yNm) -> {"ok","bbox"} (R / F mid-drag)
 *   editDelete(h, kiidsJson) -> ops; editSetProps(h, kiid, valuesJson) -> ops
 *   editLock(h, kiidsJson, "toggle" | "lock" | "unlock") -> ops
 *   itemInfo(h, kiid) -> JSON|"null"; listItems(h, class, limit) -> JSON
 *   listRatsnest(h, limit), listLocalRatsnest(h) (the lines of what is being dragged) -> JSON
 *   fidelityReport(h, maxExamples) -> JSON
 *
 * Grid and active layer (viewer.h): viewerSetGrid(v, sx, sy, ox, oy, snap, visible), viewerGrid(v),
 * viewerSetActiveLayer(v, layer), viewerSetGridOverrides(json {kind: [x, y]})
 *
 * Interactive router (router.h; every call returns JSON {ok, error?, state, ops?}):
 *   routerStart(h, x, y, layer, mods), routerMove(h, x, y, mods), routerClick(h, x, y, mods),
 *   routerFinish(h), routerCancel(h), routerUndoSegment(h), routerContinueFromEnd(h),
 *   routerAttemptFinish(h), routerRouteSelected(h, kiidsJson, kind), routerRouteSelectedNext(h),
 *   routerRouteSelectedSkip(h), routerOptimizeSelected(h, kiidsJson), routerSpreadTracks(h, kiidsJson),
 *   routerSwitchLayer(h, layer),
 *   routerPlaceVia(h, type), routerPlaceViaStack(h, preset), routerFlipPosture(h), routerConfigure(h, json), routerInfo(h),
 *   routerDragBegin(h, x, y, freeAngle, mods, kiidsJson), routerDragMove(h, x, y, mods),
 *   routerDragEnd(h, x, y, mods), routerDragCancel(h), routerBreakTrack(h, kiid, x, y, mods) -> ops
 *
 * Drawing tools (pcb_drawing.h; every call returns JSON {ok, tool, inProgress, layer, preview?, ops?, ...}):
 *   pcbDrawTool(h, json), pcbDrawEvent(h, json), pcbDrawLayer(h, layer), pcbDrawDialog(h, json), pcbDrawState(h),
 *   pcbImportGraphicsSetup(h) (Import Graphics' origins and layers; the items come from the importer module)
 * Point editing (point_edit.h; {ok, active, hovered, dragging, points, ops?}): pointEditBegin(h),
 *   pointEditEvent(h, json), pointEditEnd(h)
 *
 * The board's own tables, drill maps, and drill symbols (board_tables.h): placeBoardTable(h, json), addDrillMap(h, json),
 *   boardTableProperties(h, json), boardSetTableProperties(h, json), boardDrillSymbols(h)
 * Repeat Layout (layout_channels.h): editRepeatLayout(h, json) -> {ok, channels, ops}, repeatingParts(h, kiidsJson, whole),
 *   linkedLayouts(h, kiidsJson), editUpdateLinked(h, json), editUnlinkLayouts(h, kiidsJson) -> ops
 *
 * Reannotate by position (board_reannotate.h): boardReannotate(h, json, dryRun) -> {ok, changes, parts, bad, ops}
 * Barcode Properties (barcode_properties.h): boardBarcodeProperties(h, json), boardBarcodePreview(h, json),
 *   boardSetBarcodeProperties(h, json) -> ops
 * Zones (zones.h): listNets(h), zoneDefaults(h, layer), zoneInfo(h, kiid),
 *   zoneDrawBegin(h, x, y, settingsJson), zoneDrawMove(h, x, y, mods), zoneDrawClick(h, x, y, mods),
 *   zoneDrawUndo(h), zoneDrawFinish(h), zoneDrawCancel(h), zoneDrawMode(h, "45"|"90"|"free"),
 *   zoneSetSettings(h, kiid, json, refill), zoneSetOutline(h, kiid, json, refill),
 *   zoneFill(h, kiidsJson, unfill) -> ops, zoneFillCost(h, kiidsJson, costsJson),
 *   zoneRefillStale(h, opsJson, optionsJson) -> ops,
 *   zoneList(h), zonePriority(h, kiid, "top"|"raise"|"lower"|"bottom") -> ops,
 *   zoneReorder(h, kiid, "up"|"down"|"top"|"bottom", amongJson) -> ops, zoneAutoPriorities(h) -> ops,
 *   zoneMerge(h, kiidsJson) -> ops, zoneDuplicate(h, kiid, settingsJson) -> ops, zonesFromItems(h, json) -> ops,
 *   zonePlacementSources(h), zonePotentialAreas(h), zoneGenerateAreas(h, json) -> ops
 *
 * Autorouting, the board side (autoroute.h; the router runs outside the core):
 *   autorouteExportDsn(h, optsJson) -> {dsn, ignoreClasses, routable}, autorouteImportSes(h, ses,
 *   optsJson) -> ops (one commit: the routes only, unless "placement" is asked for)
 *
 * A netlist file into the board (board_netlist.h):
 *   boardNetlistInfo(h, sch, text, libRoot) -> its parts, and the footprint libraries it names,
 *   boardImportNetlist(h, sch, text, libRoot, optsJson, dryRun) -> ops and KiCad's report
 *
 * ECAD-MCAD exchange, the board side (mcad.h; the formats live outside the core):
 *   mcadExport(h, optsJson) -> the board's mechanical and copper geometry,
 *   mcadApply(h, changesJson) -> ops (one commit) and each change's result
 *
 * Library tables (lib_tables.h; kind "symbol" | "footprint" | "block", sch 0 without a project, the user's tables in
 * $SHAREDCOPPER_USER_LIBS, $SHAREDCOPPER_ORG_LIBS): libTableRead(kind, text) -> rows, libTableWrite(kind, rowsJson) -> text or the row to
 *   correct, libTableStatus(kind, sch, libRoot, rowsJson), libCheck(kind, path), libTableRowFor(kind, uri), libFind(kind, sch, libRoot,
 *   nickname) -> path; libFootprintCatalog(sch, libRoot), footprintInfoRows(libDir) (fp_catalog.h);
 *   libDesignBlockCatalog(sch) (design_blocks.h)
 *
 * Design blocks (design_blocks.h, pcb_design_blocks.h; a block is {"lib", "name"}): designBlockMeta(json) -> the text of
 *   its .json, boardBlockText(h, kiidsJson) -> a layout's text, boardBlockPreview(sch, json),
 *   editBlockDrag(h, sch, json, x, y) (its layout placed, as editPasteDrag),
 *   boardAppendPreview(h, text), editAppendDrag(h, text, json, x, y) (another board's file, likewise),
 *   editApplyBlockLayout(h, sch, kiidsJson) (its layout given to the groups linked to it)
 *
 * Footprints from libraries (footprints.h; libraries are .pretty directories in the virtual FS):
 *   footprintPreview(libDir, name), compareFootprint(h, sch, kiid, libRoot), boardLibraryParts(h, json),
 *   boardLinkParts(h, json) -> ops, editAddFootprint(h, libDir, name, x, y, optsJson) -> ops,
 *   editExchangeFootprints(h, libRoot, requestJson) -> ops (Change/Update Footprints),
 *   footprintInfo(h, kiidOrRef), footprintLibId(h, kiid), boardOutlineFromCourtyards(h, json) -> ops
 *
 * Groups (groups.h): editGroup(h, action, kiidsJson, name) -> ops ("group", "ungroup", "add", "remove", "block")
 *
 * Basics (basics.h): editRotate(h, kiidsJson, degrees), editFlip(h, kiidsJson) -> ops,
 *   editMirror(h, kiidsJson, vertical) -> ops,
 *   editMirrorLine(h, kiidsJson, x1, y1, x2, y2), editCopyFrom(h, kiidsJson, x, y) (relative to a picked point),
 *   editCopy(h, kiidsJson) -> {text}, editPaste(h, text, x, y, mode), editPasteDrag(h, text, x, y, mode) -> {kiids}
 *     (the copy follows the pointer: editDragMove, then editDragEnd -> paste and move as one group)
 *
 * Placement (placement.h; pcbnew's Align/Distribute, Move Exactly, Position Relative To and Create
 * Array on KiCad's code; items from selectionForAction with the tool's action name):
 *   editAlign(h, kiidsJson, mode, x, y), editDistribute(h, kiidsJson, mode),
 *   editAutoplace(h, kiidsJson | "null"),
 *   editMoveExact(h, kiidsJson, optsJson), editPositionRelative(h, kiidsJson, optsJson),
 *   editCreateArray(h, kiidsJson, optsJson) -> ops; positionRelativeInfo(h, kiidsJson, refJson),
 *   polarConvert(json), placementBoxes(h, kiidsJson) (tests)
 *
 * Decoupling links (decoupling.h; the "Decouples" footprint field): listDecouplingLinks(h),
 *   decouplingCandidates(h) (for the schematic suggester) -> JSON, placementParts(h) (for the "Near" suggester)
 *   -> JSON, editSetFields(h, changesJson) -> ops
 *
 * Selection (selection.h; KiCad's PCB_SELECTION_TOOL, one UI event per call, world nm, mods 1 Shift
 * 2 Ctrl/Cmd 4 Alt; every call returns JSON {ok, selection, pending?, rejected?, ...}):
 *   selectionConfigure(h, json), selectionClick(h, x, y, mods), selectionDisambiguate(h, x, y, mods),
 *   selectionChoose(h, json), selectionBrighten(h, kiidsJson), selectionDoubleClick(h, x, y, mods),
 *   selectionDragStart(h, x, y, mods), selectionAreaMove(h, x, y), selectionAreaEnd(h, x, y),
 *   selectionLasso(h, pointsJson, end),
 *   selectionCancel(h), selectionSet(h, kiidsJson), selectionGet(h), selectionSelectNets(h, namesJson),
 *   selectionExpandConnection(h), selectionEnterGroup(h), selectionLeaveGroup(h),
 *   selectionForAction(h, action, x, y), selectionEndAction(h), selectionCandidates(h, x, y), selectionDeletable(h, json),
 *   selectionCommand(h, command, x, y) (selectConnection, selectNet, unrouteSelected, ...)
 */

#include "autoroute.h"
#include "board_net_chains.h"
#include "board_origins.h"
#include "board_fields_table.h"
#include "board_variants.h"
#include "board_netlist.h"
#include "color_themes.h"
#include "mcad.h"
#include "basics.h"
#include "board_commands.h"
#include "move_aim.h"
#include "placement.h"
#include "collab.h"
#include "courtyard_conflicts.h"
#include "decoupling.h"
#include "footprints.h"
#include "fp_catalog.h"
#include "groups.h"
#include "design_blocks.h"
#include "design_rules.h"
#include "project_file.h"
#include "harness.h"
#include "headless_app.h"
#include "global_edit.h"
#include "track_edit.h"
#include "bulk_edit.h"
#include "cleanup_edit.h"
#include "pcb_drc.h"
#include "drc_libraries.h"
#include "via_stack.h"
#include "microwave.h"
#include "via_stitch.h"
#include "pcb_find.h"
#include "pcb_net_inspector.h"
#include "pcb_inspect.h"
#include "board_page.h"
#include "board_render.h"
#include "board_scene.h"
#include "fp_models.h"
#include "item_properties.h"
#include "properties_tools.h"
#include "pad_properties.h"
#include "pcb_design_blocks.h"
#include "pcb_drawing.h"
#include "pcb_constraints.h"
#include "pcb_measure.h"
#include "pcb_skew.h"
#include "point_edit.h"
#include "router.h"
#include "model_scenes.h"
#include "text_properties.h"
#include "dimension_properties.h"
#include "reference_image_properties.h"
#include "barcode_properties.h"
#include "board_reannotate.h"
#include "layout_channels.h"
#include "board_tables.h"
#include "pcb_exports.h"
#include "saved_views.h"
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

#include <tool/pointer_reach.h>
#include <wx/string.h>

// web/font/fontconfig_web.cpp
std::string SHAREDCOPPER_FontIndex();

using emscripten::val;
using namespace SHAREDCOPPER::EMBIND;

namespace
{
std::map<int, std::string> g_paths;
std::map<int, std::string> g_stems;


int init( std::string aConfigJson )
{
    static char  arg0[] = "/usr/bin/kicad-web-core";
    static char* argv[] = { arg0, nullptr };
    wxString     err;

    if( !SHAREDCOPPER::StartHeadless( 1, argv, &err ) )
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
    int      h = SHAREDCOPPER::LoadBoard( wxString::FromUTF8( pcb ), &err );

    if( !h )
    {
        RemoveTree( dir );
        throw std::runtime_error( "loadBoard: " + LoadErrorText( err, dir ) );
    }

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

    if( !SHAREDCOPPER::UpgradeSave( aHandle, wxString::FromUTF8( out ), &err, aReloadOrder ) )
        throw std::runtime_error( "saveBoard: " + err.ToStdString() );

    return ToUint8Array( TakeText( out ) );
}


val saveBoard( int aHandle ) { return saveBoardWith( aHandle, false ); }

/// The collaboration save: tracks in the order a reload numbers their nets, so the server's and
/// every client's copy (loaded at different times) save byte-identical files.
val collabSave( int aHandle ) { return saveBoardWith( aHandle, true ); }


/// The board's folder in the virtual filesystem, its project's: library tables and libraries go here, before runDrc().
std::string boardProjectDir( int aHandle )
{
    return g_paths[aHandle];
}


/// Drawing sheet files in the documents' folders changed: read again at the next use, and drawn again.
void drawingSheetFilesChanged()
{
    SHAREDCOPPER::ReloadDrawingSheet( nullptr );
    SHAREDCOPPER::ViewerDrawingSheetsChanged();

    if( auto changed = SHAREDCOPPER::HeadlessFaces().schDrawingSheetsChanged )
        changed();
}


std::string runDrc( int aHandle, std::string aOptsJson )
{
    nlohmann::json opts = nlohmann::json::parse( aOptsJson, nullptr, false );
    bool           refill = opts.is_object() && opts.value( "refillZones", false );
    std::string    libRoot = opts.is_object() ? opts.value( "libRoot", std::string() ) : std::string();
    std::string    report = g_paths[aHandle] + "/drc.json";
    std::string    summary = SHAREDCOPPER::RunDrc( aHandle, refill, wxString::FromUTF8( report ), libRoot );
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

    std::string report = SHAREDCOPPER::ExportOlder( aHandle, wxString::FromUTF8( target ), dryRun, force,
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


std::string fillZones( int aHandle ) { return SHAREDCOPPER::FillZones( aHandle ); }
std::string stats( int aHandle ) { return SHAREDCOPPER::Stats( aHandle ); }
std::string selfCheck() { return SHAREDCOPPER::SelfCheck(); }
std::string version() { return SHAREDCOPPER::Version(); }


val boardPluginRequest( int aHandle, const val& aRequest, const std::string& aAskJson )
{
    return PluginVal( SHAREDCOPPER::BoardPluginRequest( aHandle, BytesOf( aRequest ), aAskJson ) );
}


void freeBoard( int aHandle )
{
    SHAREDCOPPER::ViewerFreeAllOf( aHandle );
    SHAREDCOPPER::FreeBoard( aHandle );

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
    return SHAREDCOPPER_FontIndex();
}


/// What a 3D view of the board draws (board_scene.h); a string says why there is none.
val boardScene( int aHandle, std::string aOptsJson )
{
    std::string          err;
    std::vector<uint8_t> scene = SHAREDCOPPER::BoardScene( aHandle, aOptsJson, &err );

    if( scene.empty() )
        return val( err );

    return val::global( "Uint8Array" ).new_( val( emscripten::typed_memory_view( scene.size(), scene.data() ) ) );
}


/// The scene of one footprint alone, with the models given (fp_models.h); a string says why there is none.
val footprintScene( int aHandle, std::string aJson )
{
    std::string          err;
    std::vector<uint8_t> scene = SHAREDCOPPER::FootprintScene( aHandle, aJson, &err );

    if( scene.empty() )
        return val( err );

    return val::global( "Uint8Array" ).new_( val( emscripten::typed_memory_view( scene.size(), scene.data() ) ) );
}


/// One of the models of the render that was started (board_render.h)
std::string boardRenderModel( std::string aKey, std::string aModel )
{
    return SHAREDCOPPER::BoardRenderModel( aKey, std::vector<uint8_t>( aModel.begin(), aModel.end() ) );
}


/// The picture so far, every @a aEvery th pixel: {width, height, data: Uint8Array}, or null
val boardRenderImage( int aEvery )
{
    int                  width = 0, height = 0;
    std::vector<uint8_t> image = SHAREDCOPPER::BoardRenderImage( aEvery, &width, &height );

    if( image.empty() )
        return val::null();

    val out = val::object();
    out.set( "width", width );
    out.set( "height", height );
    out.set( "data", val::global( "Uint8Array" ).new_( val( emscripten::typed_memory_view( image.size(), image.data() ) ) ) );
    return out;
}


int viewerCreate( int aBoard, int aWidth, int aHeight )
{
    int v = SHAREDCOPPER::ViewerCreate( aBoard, aWidth, aHeight );

    if( !v )
        throw std::runtime_error( "viewerCreate: no such board or bad size" );

    return v;
}


/// 0 when the GPU canvas cannot be made: the page falls back to viewerCreate (viewerGpuError says why).
int viewerCreateGpu( int aBoard, int aWidth, int aHeight, int aCanvasKey )
{
    return SHAREDCOPPER::ViewerCreateGpu( aBoard, aWidth, aHeight, aCanvasKey );
}


// The viewer calls the page's frame loop makes take a board viewer's or a schematic viewer's handle
// (sch_viewer.h: SCH_VIEWER_FIRST_HANDLE): one camera and frame path for both canvases. The schematic's
// side is embind_sch.cpp's (SchViewerCalls()), in the cores that have the schematic.
using SHAREDCOPPER::IsSchViewer;

const SCH_VIEWER_CALLS& sch( int v )
{
    if( !SchViewerCalls() )
        throw std::runtime_error( "viewer " + std::to_string( v ) + ": this core has no schematic" );

    return *SchViewerCalls();
}

std::string viewerBackend( int v )
{
    return IsSchViewer( v ) ? sch( v ).backend( v ) : SHAREDCOPPER::ViewerBackend( v );
}

void viewerFree( int v )
{
    IsSchViewer( v ) ? sch( v ).free( v ) : SHAREDCOPPER::ViewerFree( v );
}

void viewerResize( int v, int w, int h )
{
    IsSchViewer( v ) ? sch( v ).resize( v, w, h ) : SHAREDCOPPER::ViewerResize( v, w, h );
}

void viewerZoomFit( int v )
{
    IsSchViewer( v ) ? sch( v ).zoomFit( v ) : SHAREDCOPPER::ViewerZoomFit( v );
}

void viewerPan( int v, double dx, double dy )
{
    IsSchViewer( v ) ? sch( v ).pan( v, dx, dy ) : SHAREDCOPPER::ViewerPan( v, dx, dy );
}

void viewerZoom( int v, double f, double x, double y )
{
    IsSchViewer( v ) ? sch( v ).zoom( v, f, x, y ) : SHAREDCOPPER::ViewerZoom( v, f, x, y );
}

void viewerSetViewport( int v, double x0, double y0, double nmpp )
{
    IsSchViewer( v ) ? sch( v ).setViewport( v, x0, y0, nmpp ) : SHAREDCOPPER::ViewerSetViewport( v, x0, y0, nmpp );
}

std::string viewerCamera( int v )
{
    return IsSchViewer( v ) ? sch( v ).camera( v ) : SHAREDCOPPER::ViewerCamera( v );
}

bool viewerRender( int v, bool force )
{
    return IsSchViewer( v ) ? sch( v ).render( v, force ) : SHAREDCOPPER::ViewerRender( v, force );
}

std::string viewerFrameStats( int v )
{
    return IsSchViewer( v ) ? sch( v ).frameStats( v ) : SHAREDCOPPER::ViewerFrameStats( v );
}

/// A schematic viewer has no layer list (eeschema's canvas shows every layer)
std::string viewerLayers( int v )
{
    return IsSchViewer( v ) ? std::string( "[]" ) : SHAREDCOPPER::ViewerLayers( v );
}

void viewerSetLayerVisible( int v, int layer, bool visible )
{
    if( !IsSchViewer( v ) )
        SHAREDCOPPER::ViewerSetLayerVisible( v, layer, visible );
}

void viewerPreviewLayer( int v, int layer )
{
    if( !IsSchViewer( v ) )
        SHAREDCOPPER::ViewerPreviewLayer( v, layer );
}

std::string viewerHitTest( int v, double x, double y )
{
    return IsSchViewer( v ) ? sch( v ).hitTest( v, x, y ) : SHAREDCOPPER::ViewerHitTest( v, x, y );
}

/// A board viewer's highlight is a net code (viewerHighlightNet); a schematic viewer's a name
/// (schViewerHighlightNet)
std::string viewerHighlight( int v )
{
    return IsSchViewer( v ) ? sch( v ).highlight( v ) : SHAREDCOPPER::ViewerHighlight( v );
}

void viewerConfigure( int v, const std::string& json )
{
    IsSchViewer( v ) ? sch( v ).configure( v, json ) : SHAREDCOPPER::ViewerConfigure( v, json );
}


val viewerPixels( int aViewer )
{
    const uint8_t* px = IsSchViewer( aViewer ) ? sch( aViewer ).pixels( aViewer ) : SHAREDCOPPER::ViewerPixels( aViewer );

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
    emscripten::function( "boardReplaceDuplicateKiids", &SHAREDCOPPER::BoardReplaceDuplicateKiids );
    emscripten::function( "runDrc", &runDrc );
    emscripten::function( "boardProjectDir", &boardProjectDir );
    emscripten::function( "fillZones", &fillZones );
    emscripten::function( "exportOlder", &exportOlder );
    emscripten::function( "pcbExportJob", &SHAREDCOPPER::PcbExportJob );
    emscripten::function( "pcbJobsetJob", &SHAREDCOPPER::PcbJobsetJob );
    emscripten::function( "pcbJobsetSettings", &SHAREDCOPPER::PcbJobsetSettings );
    emscripten::function( "pcbModels", &SHAREDCOPPER::PcbModels );
    emscripten::function( "pcbHideModels", &SHAREDCOPPER::PcbHideModels );
    emscripten::function( "stats", &stats );
    emscripten::function( "selfCheck", &selfCheck );
    emscripten::function( "version", &version );
    emscripten::function( "freeBoard", &freeBoard );
    emscripten::function( "setEnv", &setEnv );
    // Library tables and the footprints of libraries (lib_tables.h, fp_catalog.h)
    emscripten::function( "libTableRead", &SHAREDCOPPER::LibTableRead );
    emscripten::function( "libTableWrite", &SHAREDCOPPER::LibTableWrite );
    emscripten::function( "libTableStatus", &SHAREDCOPPER::LibTableStatus );
    emscripten::function( "libCheck", &SHAREDCOPPER::LibCheck );
    emscripten::function( "libTableRowFor", &SHAREDCOPPER::LibTableRowFor );
    emscripten::function( "libFind", &SHAREDCOPPER::LibFind );
    emscripten::function( "libFootprintCatalog", &SHAREDCOPPER::LibFootprintCatalog );
    emscripten::function( "libDesignBlockCatalog", &SHAREDCOPPER::LibDesignBlockCatalog );
    emscripten::function( "designBlockMeta", &SHAREDCOPPER::DesignBlockMeta );
    emscripten::function( "boardBlockText", &SHAREDCOPPER::BoardBlockText );
    emscripten::function( "boardBlockPreview", &SHAREDCOPPER::BoardBlockPreview );
    emscripten::function( "editBlockDrag", &SHAREDCOPPER::EditBlockDrag );
    emscripten::function( "boardAppendPreview", &SHAREDCOPPER::BoardAppendPreview );
    emscripten::function( "editAppendDrag", &SHAREDCOPPER::EditAppendDrag );
    emscripten::function( "editApplyBlockLayout", &SHAREDCOPPER::EditApplyBlockLayout );
    emscripten::function( "footprintInfoRows", &SHAREDCOPPER::FootprintInfoRows );
    emscripten::function( "fontIndex", &fontIndex );

    emscripten::function( "projectFileWithBoard", &SHAREDCOPPER::ProjectFileWithBoard );
    emscripten::function( "projectFileDowngrade", &SHAREDCOPPER::ProjectFileDowngrade );
    emscripten::function( "projectFileSplitRules", &SHAREDCOPPER::ProjectFileSplitRules );
    emscripten::function( "projectFileWithRules", &SHAREDCOPPER::ProjectFileWithRules );
    emscripten::function( "checkDesignRules", &SHAREDCOPPER::CheckDesignRules );

    emscripten::function( "boardProjectPieces", &SHAREDCOPPER::BoardProjectPieces );
    emscripten::function( "boardProjectPieceSet", &SHAREDCOPPER::BoardProjectPieceSet );
    emscripten::function( "boardProjectPiecesSet", &SHAREDCOPPER::BoardProjectPiecesSet );
    emscripten::function( "boardSetupRemovals", &SHAREDCOPPER::BoardSetupRemovals );
    emscripten::function( "boardSetupStackup", &SHAREDCOPPER::BoardSetupStackup );
    emscripten::function( "boardEmbeddedFileAdd", &SHAREDCOPPER::BoardEmbeddedFileAdd );
    emscripten::function( "boardPageSettings", &SHAREDCOPPER::BoardPageSettings );
    emscripten::function( "boardPageApply", &SHAREDCOPPER::BoardPageApply );
    emscripten::function( "boardPagePreview", &SHAREDCOPPER::BoardPagePreview );
    emscripten::function( "drawingSheetFilesChanged", &drawingSheetFilesChanged );
    emscripten::function( "boardEmbeddedFileData", &SHAREDCOPPER::BoardEmbeddedFileData );
    emscripten::function( "boardEmbeddedModel", &SHAREDCOPPER::BoardEmbeddedModel );
    emscripten::function( "boardItemProperties", &SHAREDCOPPER::BoardItemProperties );
    emscripten::function( "boardSetItemProperties", &SHAREDCOPPER::BoardSetItemProperties );
    emscripten::function( "boardItemPropertyKey", &SHAREDCOPPER::BoardItemPropertyKey );
    emscripten::function( "boardTextAndGraphicsInfo", &SHAREDCOPPER::BoardTextAndGraphicsInfo );
    emscripten::function( "boardEditTextAndGraphics", &SHAREDCOPPER::BoardEditTextAndGraphics );
    emscripten::function( "boardPadProperties", &SHAREDCOPPER::BoardPadProperties );
    emscripten::function( "boardSetPadProperties", &SHAREDCOPPER::BoardSetPadProperties );
    emscripten::function( "boardTextProperties", &SHAREDCOPPER::BoardTextProperties );
    emscripten::function( "boardSetTextProperties", &SHAREDCOPPER::BoardSetTextProperties );
    emscripten::function( "boardDimensionProperties", &SHAREDCOPPER::BoardDimensionProperties );
    emscripten::function( "boardSetDimensionProperties", &SHAREDCOPPER::BoardSetDimensionProperties );
    emscripten::function( "boardBarcodeProperties", &SHAREDCOPPER::BoardBarcodeProperties );
    emscripten::function( "boardBarcodePreview", &SHAREDCOPPER::BoardBarcodePreview );
    emscripten::function( "boardSetBarcodeProperties", &SHAREDCOPPER::BoardSetBarcodeProperties );
    emscripten::function( "boardReferenceImageProperties", &SHAREDCOPPER::BoardReferenceImageProperties );
    emscripten::function( "boardSetReferenceImageProperties", &SHAREDCOPPER::BoardSetReferenceImageProperties );
    emscripten::function( "boardImagePreview",
                          +[]( int aBoard, const std::string& aJson )
                          { return PreviewVal( SHAREDCOPPER::BoardImagePreview( aBoard, aJson ) ); } );
    emscripten::function( "boardImageToOutlines", &SHAREDCOPPER::BoardImageToOutlines );
    emscripten::function( "boardPadSettings", &SHAREDCOPPER::BoardPadSettings );
    emscripten::function( "boardTracksAndViasInfo", &SHAREDCOPPER::BoardTracksAndViasInfo );
    emscripten::function( "boardEditTracksAndVias", &SHAREDCOPPER::BoardEditTracksAndVias );
    emscripten::function( "boardStepTrackViaSize", &SHAREDCOPPER::BoardStepTrackViaSize );
    emscripten::function( "boardCorners", &SHAREDCOPPER::BoardCorners );
    emscripten::function( "boardItemsText", &SHAREDCOPPER::BoardItemsText );
    emscripten::function( "boardCommandState", &SHAREDCOPPER::BoardCommandState );
    emscripten::function( "boardNetChainEnd", &SHAREDCOPPER::BoardNetChainEnd );
    emscripten::function( "boardOrigins", &SHAREDCOPPER::BoardOrigins );
    emscripten::function( "editBoardOrigin", &SHAREDCOPPER::EditBoardOrigin );
    emscripten::function( "boardFieldsTableOpen", &SHAREDCOPPER::BoardFieldsTableOpen );
    emscripten::function( "boardFieldsTableView", &SHAREDCOPPER::BoardFieldsTableView );
    emscripten::function( "boardFieldsTableDo", &SHAREDCOPPER::BoardFieldsTableDo );
    emscripten::function( "boardFieldsTableApply", &SHAREDCOPPER::BoardFieldsTableApply );
    emscripten::function( "boardFieldsTableExport", &SHAREDCOPPER::BoardFieldsTableExport );
    emscripten::function( "boardFieldsTableClose", &SHAREDCOPPER::BoardFieldsTableClose );
    emscripten::function( "boardBomPresets", &SHAREDCOPPER::BoardBomPresets );
    emscripten::function( "boardVariants", &SHAREDCOPPER::BoardVariants );
    emscripten::function( "boardVariantEdit", &SHAREDCOPPER::BoardVariantEdit );
    emscripten::function( "boardSetCurrentVariant", &SHAREDCOPPER::BoardSetCurrentVariant );
    emscripten::function( "boardCommand", &SHAREDCOPPER::BoardCommand );
    emscripten::function( "boardGenerators", &SHAREDCOPPER::BoardGenerators );
    emscripten::function( "boardMergeOps", &SHAREDCOPPER::BoardMergeOps );
    emscripten::function( "zonesFromItems", &SHAREDCOPPER::ZonesFromItems );
    emscripten::function( "routerBreakTrack", &SHAREDCOPPER::RouterBreakTrack );
    emscripten::function( "boardCleanupTracksAndVias", &SHAREDCOPPER::BoardCleanupTracksAndVias );
    emscripten::function( "boardRemoveUnusedPads", &SHAREDCOPPER::BoardRemoveUnusedPads );
    emscripten::function( "boardSwapLayers", &SHAREDCOPPER::BoardSwapLayers );
    emscripten::function( "boardGlobalDeletions", &SHAREDCOPPER::BoardGlobalDeletions );
    emscripten::function( "boardEmbedModels", &SHAREDCOPPER::BoardEmbedModels );
    emscripten::function( "boardTeardropsInfo", &SHAREDCOPPER::BoardTeardropsInfo );
    emscripten::function( "boardEditTeardrops", &SHAREDCOPPER::BoardEditTeardrops );
    emscripten::function( "drcLibraryNeeds", &SHAREDCOPPER::DrcLibraryNeeds );
    emscripten::function( "pcbDrcRun", &SHAREDCOPPER::PcbDrcRun );
    emscripten::function( "pcbDrcReport", &SHAREDCOPPER::PcbDrcReport );
    emscripten::function( "pcbDrcFindings", &SHAREDCOPPER::PcbDrcFindings );
    emscripten::function( "pcbDrcShow", &SHAREDCOPPER::PcbDrcShow );
    emscripten::function( "pcbDrcClear", &SHAREDCOPPER::PcbDrcClear );
    emscripten::function( "pcbDrcExclude", &SHAREDCOPPER::PcbDrcExclude );
    emscripten::function( "pcbDrcSaveReport", &SHAREDCOPPER::PcbDrcSaveReport );
    emscripten::function( "boardViaStitchPreview", &SHAREDCOPPER::ViaStitchPreview );
    emscripten::function( "boardViaStitchProperties", &SHAREDCOPPER::BoardViaStitchProperties );
    emscripten::function( "boardSetViaStitchProperties", &SHAREDCOPPER::BoardSetViaStitchProperties );
    emscripten::function( "boardExcludeStitchVias", &SHAREDCOPPER::BoardExcludeStitchVias );
    emscripten::function( "boardClearStitchExclusions", &SHAREDCOPPER::BoardClearStitchExclusions );
    emscripten::function( "boardViaStackProperties", &SHAREDCOPPER::BoardViaStackProperties );
    emscripten::function( "boardSetViaStackProperties", &SHAREDCOPPER::BoardSetViaStackProperties );
    emscripten::function( "boardCreateViaStack", &SHAREDCOPPER::BoardCreateViaStack );
    emscripten::function( "pcbFind", &SHAREDCOPPER::PcbFind );
    emscripten::function( "pcbFindShow", &SHAREDCOPPER::PcbFindShow );
    emscripten::function( "boardFindByProperties", &SHAREDCOPPER::BoardFindByProperties );
    emscripten::function( "boardExpressionNames", &SHAREDCOPPER::BoardExpressionNames );
    emscripten::function( "boardMatchInfo", &SHAREDCOPPER::BoardMatchInfo );
    emscripten::function( "boardMatchTargets", &SHAREDCOPPER::BoardMatchTargets );
    emscripten::function( "boardMatchApply", &SHAREDCOPPER::BoardMatchApply );
    emscripten::function( "pcbNetInspector", &SHAREDCOPPER::PcbNetInspector );
    emscripten::function( "pcbNetRename", &SHAREDCOPPER::PcbNetRename );
    emscripten::function( "pcbNetDelete", &SHAREDCOPPER::PcbNetDelete );
    emscripten::function( "pcbBoardStatistics", &SHAREDCOPPER::PcbBoardStatistics );
    emscripten::function( "pcbSkewAt", &SHAREDCOPPER::PcbSkewAt );
    emscripten::function( "pcbSkew", &SHAREDCOPPER::PcbSkew );
    emscripten::function( "pcbInspectClearance", &SHAREDCOPPER::PcbInspectClearance );
    emscripten::function( "pcbInspectConstraints", &SHAREDCOPPER::PcbInspectConstraints );
    emscripten::function( "pcbInspectDrcItem", &SHAREDCOPPER::PcbInspectDrcItem );
    emscripten::function( "pcbInspectDrcCodes", &SHAREDCOPPER::PcbInspectDrcCodes );
    emscripten::function( "boardScene", &boardScene );
    emscripten::function( "footprintScene", &footprintScene );
    emscripten::function( "boardFootprintModels", &SHAREDCOPPER::BoardFootprintModels );
    emscripten::function( "boardRenderStart", &SHAREDCOPPER::BoardRenderStart );
    emscripten::function( "boardRenderModel", &boardRenderModel );
    emscripten::function( "boardRenderStep", &SHAREDCOPPER::BoardRenderStep );
    emscripten::function( "boardRenderImage", &boardRenderImage );
    emscripten::function( "boardRenderEnd", &SHAREDCOPPER::BoardRenderEnd );
    emscripten::function( "pcbMeasureStart", &SHAREDCOPPER::PcbMeasureStart );
    emscripten::function( "pcbMeasureEvent", &SHAREDCOPPER::PcbMeasureEvent );
    emscripten::function( "pcbMeasureStop", &SHAREDCOPPER::PcbMeasureStop );

    // pcbnew's geometric constraint tool (pcb_constraints.h)
    emscripten::function( "pcbConstraints", &SHAREDCOPPER::PcbConstraints );

    emscripten::function( "setPointerReach", &SetPointerReach );
    emscripten::function( "viewerCreate", &viewerCreate );
    emscripten::function( "viewerCreateGpu", &viewerCreateGpu );
    emscripten::function( "viewerGpuError", &SHAREDCOPPER::ViewerGpuError );
    emscripten::function( "viewerBackend", &viewerBackend );
    emscripten::function( "viewerFree", &viewerFree );
    emscripten::function( "viewerResize", &viewerResize );
    emscripten::function( "placeBoardTable", &SHAREDCOPPER::PlaceBoardTable );
    emscripten::function( "addDrillMap", &SHAREDCOPPER::AddDrillMap );
    emscripten::function( "boardTableProperties", &SHAREDCOPPER::BoardTableProperties );
    emscripten::function( "boardSetTableProperties", &SHAREDCOPPER::BoardSetTableProperties );
    emscripten::function( "boardDrillSymbols", &SHAREDCOPPER::BoardDrillSymbols );
    emscripten::function( "builtinLayerPresets", &SHAREDCOPPER::BuiltinLayerPresets );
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
    emscripten::function( "viewerHighlightNet", &SHAREDCOPPER::ViewerHighlightNet );
    emscripten::function( "viewerShowDiff", &SHAREDCOPPER::ViewerShowDiff );
    emscripten::function( "viewerHighlight", &viewerHighlight );
    emscripten::function( "viewerConfigure", &viewerConfigure );
    emscripten::function( "addColorTheme", &SHAREDCOPPER::AddColorTheme );

    emscripten::function( "collabApply", &SHAREDCOPPER::CollabApply );
    emscripten::function( "collabRedo", &SHAREDCOPPER::CollabRedo );
    emscripten::function( "collabStateOf", &SHAREDCOPPER::CollabStateOf );
    emscripten::function( "collabFingerprint", &SHAREDCOPPER::CollabFingerprint );
    emscripten::function( "editDragBegin", &SHAREDCOPPER::EditDragBegin );
    emscripten::function( "editDragMove", &SHAREDCOPPER::EditDragMove );
    emscripten::function( "editDragAim", &SHAREDCOPPER::EditDragAim );
    emscripten::function( "editDragTo", &SHAREDCOPPER::EditDragTo );
    emscripten::function( "editPickPoint", &SHAREDCOPPER::EditPickPoint );
    emscripten::function( "editGridPoint", &SHAREDCOPPER::EditGridPoint );
    emscripten::function( "editPickEnd", &SHAREDCOPPER::EditPickEnd );
    emscripten::function( "editDragRotate", &SHAREDCOPPER::EditDragRotate );
    emscripten::function( "editDragFlip", &SHAREDCOPPER::EditDragFlip );
    emscripten::function( "editDragEnd", &SHAREDCOPPER::EditDragEnd );
    emscripten::function( "editDragCancel", &SHAREDCOPPER::EditDragCancel );
    emscripten::function( "courtyardConflicts", &SHAREDCOPPER::CourtyardConflicts );
    emscripten::function( "editPasteDrag", &SHAREDCOPPER::EditPasteDrag );
    emscripten::function( "editDelete", &SHAREDCOPPER::EditDelete );
    emscripten::function( "editSetProps", &SHAREDCOPPER::EditSetProps );
    emscripten::function( "editLock", &SHAREDCOPPER::EditLock );
    emscripten::function( "itemInfo", &SHAREDCOPPER::ItemInfo );
    emscripten::function( "itemChanges", &SHAREDCOPPER::ItemChanges );
    emscripten::function( "fidelityReport", &SHAREDCOPPER::FidelityReport );
    emscripten::function( "listItems", &SHAREDCOPPER::ListItems );
    emscripten::function( "listRatsnest", &SHAREDCOPPER::ListRatsnest );
    emscripten::function( "listLocalRatsnest", &SHAREDCOPPER::ListLocalRatsnest );

    emscripten::function( "viewerSetGrid", &SHAREDCOPPER::ViewerSetGrid );
    emscripten::function( "viewerSetGridOverrides", &SHAREDCOPPER::ViewerSetGridOverrides );
    emscripten::function( "viewerGrid", &SHAREDCOPPER::ViewerGrid );
    emscripten::function( "viewerSetActiveLayer", &SHAREDCOPPER::ViewerSetActiveLayer );

    emscripten::function( "routerStart", &SHAREDCOPPER::RouterStart );
    emscripten::function( "routerMove", &SHAREDCOPPER::RouterMove );
    emscripten::function( "routerClick", &SHAREDCOPPER::RouterClick );
    emscripten::function( "routerFinish", &SHAREDCOPPER::RouterFinish );
    emscripten::function( "routerCancel", &SHAREDCOPPER::RouterCancel );
    emscripten::function( "routerUndoSegment", &SHAREDCOPPER::RouterUndoSegment );
    emscripten::function( "routerContinueFromEnd", &SHAREDCOPPER::RouterContinueFromEnd );
    emscripten::function( "routerAttemptFinish", &SHAREDCOPPER::RouterAttemptFinish );
    emscripten::function( "routerRouteSelected", &SHAREDCOPPER::RouterRouteSelected );
    emscripten::function( "routerRouteSelectedNext", &SHAREDCOPPER::RouterRouteSelectedNext );
    emscripten::function( "routerRouteSelectedSkip", &SHAREDCOPPER::RouterRouteSelectedSkip );
    emscripten::function( "routerOptimizeSelected", &SHAREDCOPPER::RouterOptimizeSelected );
    emscripten::function( "routerSpreadTracks", &SHAREDCOPPER::RouterSpreadTracks );
    emscripten::function( "routerSwitchLayer", &SHAREDCOPPER::RouterSwitchLayer );
    emscripten::function( "routerPlaceVia", &SHAREDCOPPER::RouterPlaceVia );
    emscripten::function( "routerPlaceViaStack", &SHAREDCOPPER::RouterPlaceViaStack );
    emscripten::function( "routerFlipPosture", &SHAREDCOPPER::RouterFlipPosture );
    emscripten::function( "routerConfigure", &SHAREDCOPPER::RouterConfigure );
    emscripten::function( "routerInfo", &SHAREDCOPPER::RouterInfo );
    emscripten::function( "routerDragBegin", &SHAREDCOPPER::RouterDragBegin );
    emscripten::function( "routerDragMove", &SHAREDCOPPER::RouterDragMove );
    emscripten::function( "routerDragEnd", &SHAREDCOPPER::RouterDragEnd );
    emscripten::function( "routerDragCancel", &SHAREDCOPPER::RouterDragCancel );

    emscripten::function( "pcbDrawTool", &SHAREDCOPPER::PcbDrawTool );
    emscripten::function( "pcbDrawEvent", &SHAREDCOPPER::PcbDrawEvent );
    emscripten::function( "pcbDrawLayer", &SHAREDCOPPER::PcbDrawLayer );
    emscripten::function( "pcbDrawDialog", &SHAREDCOPPER::PcbDrawDialog );
    emscripten::function( "pcbDrawState", &SHAREDCOPPER::PcbDrawState );
    emscripten::function( "pcbImportGraphicsSetup", &SHAREDCOPPER::PcbImportGraphicsSetup );
    emscripten::function( "pointEditBegin", &SHAREDCOPPER::PointEditBegin );
    emscripten::function( "pointEditEvent", &SHAREDCOPPER::PointEditEvent );
    emscripten::function( "pointEditEnd", &SHAREDCOPPER::PointEditEnd );

    emscripten::function( "listNets", &SHAREDCOPPER::ListNets );
    emscripten::function( "zoneDefaults", &SHAREDCOPPER::ZoneDefaults );
    emscripten::function( "zoneInfo", &SHAREDCOPPER::ZoneInfo );
    emscripten::function( "zoneDrawBegin", &SHAREDCOPPER::ZoneDrawBegin );
    emscripten::function( "zoneDrawMove", &SHAREDCOPPER::ZoneDrawMove );
    emscripten::function( "zoneDrawClick", &SHAREDCOPPER::ZoneDrawClick );
    emscripten::function( "zoneDrawUndo", &SHAREDCOPPER::ZoneDrawUndo );
    emscripten::function( "zoneDrawFinish", &SHAREDCOPPER::ZoneDrawFinish );
    emscripten::function( "zoneDrawCancel", &SHAREDCOPPER::ZoneDrawCancel );
    emscripten::function( "zoneDrawMode", &SHAREDCOPPER::ZoneDrawMode );
    emscripten::function( "zoneSetSettings", &SHAREDCOPPER::ZoneSetSettings );
    emscripten::function( "zoneSetOutline", &SHAREDCOPPER::ZoneSetOutline );
    emscripten::function( "zoneFill", &SHAREDCOPPER::ZoneFill );
    emscripten::function( "zoneFillCost", &SHAREDCOPPER::ZoneFillCost );
    emscripten::function( "zoneRefillStale", &SHAREDCOPPER::ZoneRefillStale );
    emscripten::function( "zoneList", &SHAREDCOPPER::ZoneList );
    emscripten::function( "zonePriority", &SHAREDCOPPER::ZonePriority );
    emscripten::function( "zoneReorder", &SHAREDCOPPER::ZoneReorder );
    emscripten::function( "zoneAutoPriorities", &SHAREDCOPPER::ZoneAutoPriorities );
    emscripten::function( "zoneMerge", &SHAREDCOPPER::ZoneMerge );
    emscripten::function( "zoneDuplicate", &SHAREDCOPPER::ZoneDuplicate );
    emscripten::function( "zonePlacementSources", &SHAREDCOPPER::ZonePlacementSources );
    emscripten::function( "zonePotentialAreas", &SHAREDCOPPER::ZonePotentialAreas );
    emscripten::function( "zoneGenerateAreas", &SHAREDCOPPER::ZoneGenerateAreas );

    emscripten::function( "autorouteExportDsn", &SHAREDCOPPER::AutorouteExportDsn );
    emscripten::function( "autorouteImportSes", &SHAREDCOPPER::AutorouteImportSes );

    emscripten::function( "boardNetlistInfo", &SHAREDCOPPER::BoardNetlistInfo );
    emscripten::function( "boardImportNetlist", &SHAREDCOPPER::BoardImportNetlist );

    emscripten::function( "mcadExport", &SHAREDCOPPER::McadExport );
    emscripten::function( "mcadApply", &SHAREDCOPPER::McadApply );

    emscripten::function( "footprintPreview", &SHAREDCOPPER::FootprintPreview );
    emscripten::function( "compareFootprint", &SHAREDCOPPER::CompareFootprint );
    emscripten::function( "boardLibraryParts", &SHAREDCOPPER::BoardLibraryParts );
    emscripten::function( "boardLinkParts", &SHAREDCOPPER::BoardLinkParts );
    emscripten::function( "editAddFootprint", &SHAREDCOPPER::EditAddFootprint );
    emscripten::function( "boardMicrowaveShape", &SHAREDCOPPER::BoardMicrowaveShape );
    emscripten::function( "boardAddMicrowaveShape", &SHAREDCOPPER::BoardAddMicrowaveShape );
    emscripten::function( "editExchangeFootprints", &SHAREDCOPPER::EditExchangeFootprints );
    emscripten::function( "footprintInfo", &SHAREDCOPPER::FootprintInfo );
    emscripten::function( "footprintLibId", &SHAREDCOPPER::FootprintLibId );
    emscripten::function( "boardOutlineFromCourtyards", &SHAREDCOPPER::BoardOutlineFromCourtyards );

    emscripten::function( "editRotate", &SHAREDCOPPER::EditRotate );
    emscripten::function( "editMirror", &SHAREDCOPPER::EditMirror );
    emscripten::function( "editFlip", &SHAREDCOPPER::EditFlip );
    emscripten::function( "editGroup", &SHAREDCOPPER::EditGroup );
    emscripten::function( "editCopy", &SHAREDCOPPER::EditCopy );
    emscripten::function( "editCopyFrom", &SHAREDCOPPER::EditCopyFrom );
    emscripten::function( "editMirrorLine", &SHAREDCOPPER::EditMirrorLine );
    emscripten::function( "editPaste", &SHAREDCOPPER::EditPaste );

    emscripten::function( "editAlign", &SHAREDCOPPER::EditAlign );
    emscripten::function( "editAutoplace", &SHAREDCOPPER::EditAutoplace );
    emscripten::function( "editDistribute", &SHAREDCOPPER::EditDistribute );
    emscripten::function( "placementBoxes", &SHAREDCOPPER::PlacementBoxes );
    emscripten::function( "editMoveExact", &SHAREDCOPPER::EditMoveExact );
    emscripten::function( "editPositionRelative", &SHAREDCOPPER::EditPositionRelative );
    emscripten::function( "positionRelativeInfo", &SHAREDCOPPER::PositionRelativeInfo );
    emscripten::function( "editCreateArray", &SHAREDCOPPER::EditCreateArray );
    emscripten::function( "boardReannotate", &SHAREDCOPPER::BoardReannotate );
    emscripten::function( "editRepeatLayout", &SHAREDCOPPER::EditRepeatLayout );
    emscripten::function( "repeatingParts", &SHAREDCOPPER::RepeatingParts );
    emscripten::function( "linkedLayouts", &SHAREDCOPPER::LinkedLayouts );
    emscripten::function( "editUpdateLinked", &SHAREDCOPPER::EditUpdateLinked );
    emscripten::function( "editUnlinkLayouts", &SHAREDCOPPER::EditUnlinkLayouts );
    emscripten::function( "polarConvert", &SHAREDCOPPER::PolarConvert );

    emscripten::function( "listDecouplingLinks", &SHAREDCOPPER::ListDecouplingLinks );
    emscripten::function( "decouplingCandidates", &SHAREDCOPPER::DecouplingCandidates );
    emscripten::function( "placementParts", &SHAREDCOPPER::PlacementParts );
    emscripten::function( "editSetFields", &SHAREDCOPPER::EditSetFields );

    emscripten::function( "selectionConfigure", &SHAREDCOPPER::SelectionConfigure );
    emscripten::function( "selectionClick", &SHAREDCOPPER::SelectionClick );
    emscripten::function( "selectionDisambiguate", &SHAREDCOPPER::SelectionDisambiguate );
    emscripten::function( "selectionChoose", &SHAREDCOPPER::SelectionChoose );
    emscripten::function( "selectionBrighten", &SHAREDCOPPER::SelectionBrighten );
    emscripten::function( "selectionDoubleClick", &SHAREDCOPPER::SelectionDoubleClick );
    emscripten::function( "selectionDragStart", &SHAREDCOPPER::SelectionDragStart );
    emscripten::function( "selectionAreaMove", &SHAREDCOPPER::SelectionAreaMove );
    emscripten::function( "selectionAreaEnd", &SHAREDCOPPER::SelectionAreaEnd );
    emscripten::function( "selectionLasso", &SHAREDCOPPER::SelectionLasso );
    emscripten::function( "selectionCancel", &SHAREDCOPPER::SelectionCancel );
    emscripten::function( "selectionEnterGroup", &SHAREDCOPPER::SelectionEnterGroup );
    emscripten::function( "selectionLeaveGroup", &SHAREDCOPPER::SelectionLeaveGroup );
    emscripten::function( "selectionSet", &SHAREDCOPPER::SelectionSet );
    emscripten::function( "selectionGet", &SHAREDCOPPER::SelectionGet );
    emscripten::function( "selectionExpandConnection", &SHAREDCOPPER::SelectionExpandConnection );
    emscripten::function( "selectionSelectNets", &SHAREDCOPPER::SelectionSelectNets );
    emscripten::function( "selectionForAction", &SHAREDCOPPER::SelectionForAction );
    emscripten::function( "selectionCommand", &SHAREDCOPPER::SelectionCommand );
    emscripten::function( "selectionEndAction", &SHAREDCOPPER::SelectionEndAction );
    emscripten::function( "selectionCandidates", &SHAREDCOPPER::SelectionCandidates );
    emscripten::function( "selectionDeletable", &SHAREDCOPPER::SelectionDeletable );

    emscripten::function( "boardPluginRequest", &boardPluginRequest );
    emscripten::function( "boardPluginTake", &SHAREDCOPPER::BoardPluginTake );
    emscripten::function( "pluginForget", &SHAREDCOPPER::PluginForget );
}
