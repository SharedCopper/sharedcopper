/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Embind API of the KiCad web core, the schematic's half (embind.cpp has the board's and the common
 * calls). Only kicad-web-core links it: kicad-web-board, for a page that shows a board alone, leaves
 * eeschema out.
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
 *   schPluginRequest(h, request, askJson) -> {response: Uint8Array, result: JSON} (plugin_request.h)
 *   schSimulationCircuit(h, optionsJson) -> JSON: its circuit for a simulator (sch_simulation.h)
 *
 * Schematic viewer (sch_viewer.h), eeschema's SCH_VIEW + SCH_PAINTER on the same two canvases. Its
 * handles are in the same space as the board viewer's: the viewer* calls above that move the camera
 * and draw (Free, Resize, ZoomFit, Pan, Zoom, SetViewport, Camera, Render, Pixels, FrameStats,
 * Backend, HitTest, Highlight, Configure) take either; world units are nm for both.
 *   schViewerCreate(sch, w, h) -> v, schViewerCreateGpu(sch, w, h, canvasKey) -> v | 0,
 *   schViewerGpuError(); schSheets(sch) -> JSON (the hierarchy); schViewerSetGrid(v, nm);
 *   schViewerShowSheet(v, path) -> bool;
 *   schViewerSheet(v) -> JSON; schViewerHighlightNet(v, name);
 *   schFindSymbols(sch, refsJson) -> JSON; schNetSheets(sch, net) -> JSON
 *
 * Schematic collaboration (sch_collab.h; one document = the whole sheet hierarchy):
 *   schCollabApply(sch, opsJson, capture) -> {"ok","ops"|"error"}; schCollabStateOf(sch, kiid) -> JSON|"null"
 *   schCollabSave(sch) -> {"<sheet file>": text}; schCollabFingerprints(sch) -> {"<sheet file>": hash}
 *   schFidelity(sch, maxExamples) -> JSON; schListItems(sch, file, limit) -> JSON
 *   schExportOlder(sch, target, dryRun, force, boardProject) -> JSON (report + the sheet files for that
 *       KiCad; boardProject, the board's .kicad_pro or "", gives the board's sections)
 *   schReplaceDuplicateKiids(sch) -> count (when a document is made)
 *   schEditSetProps(sch, kiid, json) -> ops
 *
 * Schematic tools (sch_selection.h; eeschema's selection, move, edit and wire tools, one UI event per
 * call, on the sheet the schematic's viewer shows; points in nm, mods 1 Shift 2 Ctrl 4 Alt):
 *   schSelectionConfigure(sch, json), schSelectionClick/Disambiguate/DoubleClick/DragStart(sch, x, y,
 *   mods), schSelectionChoose(sch, json), schSelectionAreaMove/AreaEnd(sch, x, y), schSelectionLasso(sch, points, end),
 *   schSelectionCancel(sch), schSelectionSet(sch, kiidsJson), schSelectionGet(sch),
 *   schSelectionEnterGroup(sch), schSelectionLeaveGroup(sch) -> JSON;
 *   schMoveBegin(sch, kind, x, y), schMoveChoose(sch, kind, x, y, choice, more) (after a "pending"),
 *   schMoveTo(sch, x, y, snap), schMoveEnd(sch) -> ops,
 *   schMoveCancel(sch); schEditRotate(sch, clockwise, x, y), schEditMirror(sch, vertical, x, y),
 *   schEditDeleteSelection(sch, x, y) -> ops; schEditSwap(sch, kind, x, y), schEditToggleAttribute(sch,
 *   name, x, y) -> ops; schSelectionActions(sch) -> what the context menus offer; schSelectionDeletable(sch, json); schCommand(sch, json) -> ops
 *   (align, justify, table rows, ...: sch_commands.h)
 *   schEditGroup(sch, action, kiidsJson, name) -> ops ("group", "ungroup", "add", "remove", "block"; sch_groups.h)
 *
 * Design blocks (sch_design_blocks.h): schBlockText(sch, kiidsJson) -> a block's schematic from a selection or the
 *   sheet, schBlockPreview(sch, json) -> its SVG, schBlockPlace(sch, json, x, y) (its items placed, as
 *   schClipboardPaste)
 *
 * Symbol edits (sch_symbol_edits.h): schChangeSymbolsInfo(sch, json), schChangeSymbols(sch, json) -> ops,
 *   schSymbolLinks(sch, libRoot), schEditSymbolLinks(sch, json) -> ops, schLibraryParts(sch, json), schLinkParts(sch, json) -> ops,
 *   schCompareSymbol(sch, kiid, libRoot)
 *   (Change Symbols / Update Symbols from Library), schEditSetPinAlt(sch, pinKiid, alt) -> ops,
 *   schVariants(sch), schVariantEdit(sch, json) -> ops, schSetCurrentVariant(sch, name) (this copy only)
 *
 * Symbol libraries (sym_library.h; one document = one .kicad_sym file or .kicad_symdir folder):
 *   symLibLoad(json) -> lib | 0 (symLibError() says why), symLibLoadLike(lib, json) (changed files under the
 *   document's KIIDs), symLibFree(lib), symLibSave(lib) -> the canonical save;
 *   symLibExport(lib, target, force) -> JSON (the files, for an older KiCad); symLibApply(lib, opsJson, capture),
 *   symLibStateOf(lib, kiid), symLibFingerprints(lib), symLibItems(lib), symLibSymbols(lib) -> JSON;
 *   symLibEdit(lib, json) -> ops (new, duplicate, rename, delete a symbol)
 * and the symbol editor's canvas (sym_viewer.h), a schematic viewer that shows a symbol of the library:
 *   symViewerCreate(lib, w, h) -> v, symViewerCreateGpu(lib, w, h, canvasKey) -> v | 0 (schViewerGpuError());
 *   symViewerShow(v, kiid, unit, bodyStyle) -> bool, symViewerShown(v) -> JSON, symViewerSetDisplay(v, json)
 *
 * Drawing sheets (wks_document.h; one document = one .kicad_wks file): wksLoad(json) -> sheet | 0 (wksError()),
 *   wksLoadLike(sheet, json), wksFree(sheet), wksSave(sheet) -> the canonical save, wksExport(sheet) -> KiCad's file;
 *   wksApply(sheet, opsJson, capture), wksStateOf(sheet, kiid), wksItems(sheet), wksEdit(sheet, json) -> ops;
 *   wksDraw(sheet, json) -> what the drawing sheet editor draws, wksChoices()
 *
 * Schematic Setup (sch_setup.h): schSetup(sch) -> every page's settings, schSetupSet(sch, json) -> ops,
 *   schPageSettings(sch, sheetPath), schPageApply(sch, json) -> ops, schPagePreview(sch, json) (sch_page.h),
 *   schEmbeddedFileAdd(sch, json) -> ops, schEmbeddedFileData(sch, name), schNetChains(sch, json),
 *   schNetChainCreate(sch, json), schNetChainTake(sch), schNetChainEnd(sch, end) -> ops;
 *
 * Find / Replace and the net navigator (sch_find.h): schFind(sch, json) -> matches, schReplace(sch, json),
 *   schReplaceAll(sch, json) -> ops, schNetNavigatorNets(sch), schNetNavigatorNet(sch, net),
 *   schSheetRename(sch, json), schSheetSetPage(sch, json) -> ops (the hierarchy navigator's)
 *
 * kicad-cli's plots and netlists (sch_exports.h, the server's export jobs): schPlotJob(sch, optionsJson),
 *   schNetlistJob(sch, optionsJson) -> {"ok", "exitCode", "report", "files": [{"name", "data"}]}
 * A jobset's (`.kicad_jobset`): schJobsetJob(sch, entryJson) -> the same, schJobsetSettings(sch, kind, optionsJson)
 *
 * Schematic <-> board (project_sync.h; pcbnew's Update PCB from Schematic and eeschema's Update
 * Schematic from PCB on a project's board and schematic): projectUpdatePcbDefaults(),
 *   projectFootprintLibs(sch, libRoot), projectUpdatePcb(h, sch, libRoot, optsJson, dryRun) -> ops on
 *   the board, projectUpdateSchematicDefaults(), projectUpdateSchematic(sch, h, optsJson, dryRun) ->
 *   ops on the schematic, projectRelinkFootprints(h, sch, libRoot) -> ops on the board,
 *   projectFollowReferences(h, sch, optsJson, opsJson) -> ops on both
 *
 * Pin swaps by the autorouter (project_swap.h): projectSwaps(h, sch, swapsJson) -> what the schematic's Swap fields
 *   allow (or of the swaps given, those the board and the schematic agree on), projectFollowSwaps(h, sch, json) -> ops on the board and on the schematic
 *
 * Assign Footprints (cvpcb.h; CvPcb's model): cvpcbSetFootprintInfo(json),
 *   cvpcbSymbols(sch, libRoot, allowDuplicateSheetNames), cvpcbFootprints(sch, requestJson),
 *   cvpcbAssign(sch, requestJson) -> ops on the schematic
 *
 * Symbol libraries (sch_symbols.h; the tables and footprint libraries are in embind.cpp):
 *   libSymbolCatalog(sch, libRoot), libSymbolUses(sch, libRoot), libFilesChanged() (their files changed),
 *   schProjectDir(sch) (the project's folder, for the files of its libraries)
 *
 * Symbol Fields Table and BOM (sch_fields_table.h; the dialog's model, kicad-cli's BOM jobs):
 *   schFieldsTableOpen(sch, requestJson), schFieldsTableView(sch), schFieldsTableDo(sch, actionsJson)
 *   -> the table, schFieldsTableApply(sch) -> ops, schFieldsTableExport(sch, formatJson),
 *   schFieldsTableClose(sch), schBomJob(sch, optionsJson), schBomXml(sch), schBomPresets(sch),
 *   schBomPresetSave(sch, json) -> ops on the presets item
 *
 * Decoupling links on the schematic (sch_decoupling.h): schDecouplingLinks(sch) -> JSON,
 *   projectDecouplingAttach(sch, h) (the project's board resolves the schematic's links; h 0 detaches)
 *
 * The pin planner (sch_pins.h): schParts(sch), schPartPins(sch, ref, field) -> JSON, schPlanPins(sch, json) -> ops
 */

#include "embind_util.h"
#include "decoupling.h"
#include "harness.h"
#include "cvpcb.h"
#include "project_swap.h"
#include "project_sync.h"
#include "sch_clipboard.h"
#include "sch_collab.h"
#include "sch_commands.h"
#include "sch_design_blocks.h"
#include "sch_drawing.h"
#include "sch_erc.h"
#include "sch_exports.h"
#include "sch_fields_table.h"
#include "sch_find.h"
#include "sch_groups.h"
#include "sch_images.h"
#include "sch_netlist.h"
#include "sch_hierarchy.h"
#include "sch_page.h"
#include "sch_points.h"
#include "sch_pins.h"
#include "sch_properties.h"
#include "sch_selection.h"
#include "sch_net_chains.h"
#include "sch_setup.h"
#include "sch_simulation.h"
#include "sch_symbol_edits.h"
#include "sch_symbols.h"
#include "sch_table_properties.h"
#include "sch_viewer.h"
#include "sym_library.h"
#include "fp_library.h"
#include "lib_compare.h"
#include "lib_fields_table.h"
#include "fp_pads.h"
#include "fp_properties.h"
#include "sym_pin_table.h"
#include "sym_properties.h"
#include "sym_tools.h"
#include "sym_viewer.h"
#include "schematic.h"
#include "wks_document.h"

#include <emscripten/bind.h>
#include <emscripten/val.h>

#include <nlohmann/json.hpp>

#include <map>
#include <stdexcept>
#include <string>

#include <wx/string.h>

using emscripten::val;
using namespace SHAREDCOPPER::EMBIND;

namespace
{
std::map<int, std::string> g_schDirs;
std::map<int, std::string> g_schRoots;


/// Load a schematic project: aFiles maps relative paths to bytes (the .kicad_sch hierarchy, the
/// .kicad_pro, ...), aRoot names the root sheet among them.
int schLoad( val aFiles, std::string aRoot )
{
    std::string dir = "/work/sch" + std::to_string( NextWorkDir() );
    MakeDirs( dir );

    val keys = val::global( "Object" ).call<val>( "keys", aFiles );
    int n = keys["length"].as<int>();

    for( int i = 0; i < n; ++i )
    {
        std::string rel = keys[i].as<std::string>();

        if( rel.empty() || rel[0] == '/' || rel.find( ".." ) != std::string::npos )
        {
            RemoveTree( dir );
            throw std::runtime_error( "schLoad: bad file name '" + rel + "'" );
        }

        std::string path = dir + "/" + rel;
        MakeDirs( path.substr( 0, path.rfind( '/' ) ) );
        WriteBytes( path, aFiles[rel] );
    }

    wxString err;
    int      h = SHAREDCOPPER::SchLoad( wxString::FromUTF8( dir + "/" + aRoot ), true, &err );

    if( !h )
    {
        RemoveTree( dir );
        throw std::runtime_error( "schLoad: " + LoadErrorText( err, dir ) );
    }

    g_schDirs[h] = dir;
    g_schRoots[h] = aRoot;
    return h;
}


/// The root sheet saved as `kicad-cli sch upgrade --force` saves it.
val schSave( int aHandle )
{
    std::string out = g_schDirs[aHandle] + "/saved.kicad_sch";
    wxString    err;

    if( !SHAREDCOPPER::SchUpgradeSave( aHandle, wxString::FromUTF8( out ), &err ) )
        throw std::runtime_error( "schSave: " + err.ToStdString() );

    val data = ToUint8Array( ReadText( out ) );
    unlink( out.c_str() );
    return data;
}


/// ERC as `kicad-cli sch erc --format json --units mm --severity-all`: {"summary", "report"}.
std::string schErc( int aHandle )
{
    std::string report = g_schDirs[aHandle] + "/erc.json";
    std::string summary = SHAREDCOPPER::SchErc( aHandle, wxString::FromUTF8( report ) );
    return "{\"summary\":" + summary + ",\"report\":" + TakeText( report ) + "}";
}


/// The KiCad s-expression netlist (`kicad-cli sch export netlist`).
std::string schNetlist( int aHandle )
{
    std::string out = g_schDirs[aHandle] + "/netlist.net";
    std::string summary = SHAREDCOPPER::SchNetlist( aHandle, wxString::FromUTF8( out ) );

    if( !nlohmann::json::parse( summary, nullptr, false ).value( "ok", false ) )
        throw std::runtime_error( "schNetlist: " + summary );

    return TakeText( out );
}


val schPluginRequest( int aHandle, const val& aRequest, const std::string& aAskJson )
{
    return PluginVal( SHAREDCOPPER::SchPluginRequest( aHandle, BytesOf( aRequest ), aAskJson ) );
}


void schFree( int aHandle )
{
    SHAREDCOPPER::SchMoveCancel( aHandle );
    SHAREDCOPPER::SchFree( aHandle );

    // The project's files, as for a board (freeBoard)
    if( auto it = g_schDirs.find( aHandle ); it != g_schDirs.end() )
        RemoveTree( it->second );

    g_schDirs.erase( aHandle );
    g_schRoots.erase( aHandle );
}


/// The project's folder in the virtual filesystem (the files schLoad() wrote)
std::string schProjectDir( int aHandle )
{
    auto it = g_schDirs.find( aHandle );
    return it != g_schDirs.end() ? it->second : std::string();
}


int schViewerCreate( int aSch, int aWidth, int aHeight )
{
    int v = SHAREDCOPPER::SchViewerCreate( aSch, aWidth, aHeight, 0 );

    if( !v )
        throw std::runtime_error( "schViewerCreate: no such schematic or bad size" );

    return v;
}


/// 0 when the GPU canvas cannot be made (schViewerGpuError says why).
int schViewerCreateGpu( int aSch, int aWidth, int aHeight, int aCanvasKey )
{
    return aCanvasKey > 0 ? SHAREDCOPPER::SchViewerCreate( aSch, aWidth, aHeight, aCanvasKey ) : 0;
}


int symViewerCreate( int aLib, int aWidth, int aHeight )
{
    int v = SHAREDCOPPER::SymViewerCreate( aLib, aWidth, aHeight, 0 );

    if( !v )
        throw std::runtime_error( "symViewerCreate: no such library or bad size" );

    return v;
}


/// 0 when the GPU canvas cannot be made (schViewerGpuError says why).
int symViewerCreateGpu( int aLib, int aWidth, int aHeight, int aCanvasKey )
{
    return aCanvasKey > 0 ? SHAREDCOPPER::SymViewerCreate( aLib, aWidth, aHeight, aCanvasKey ) : 0;
}


/// The schematic viewer's side of embind.cpp's viewer* calls
const SCH_VIEWER_CALLS g_schViewerCalls = {
    &SHAREDCOPPER::SchViewerBackend,     &SHAREDCOPPER::SchViewerFree,        &SHAREDCOPPER::SchViewerResize,
    &SHAREDCOPPER::SchViewerZoomFit,     &SHAREDCOPPER::SchViewerPan,         &SHAREDCOPPER::SchViewerZoom,
    &SHAREDCOPPER::SchViewerSetViewport, &SHAREDCOPPER::SchViewerCamera,      &SHAREDCOPPER::SchViewerRender,
    &SHAREDCOPPER::SchViewerFrameStats,  &SHAREDCOPPER::SchViewerHitTest,     &SHAREDCOPPER::SchViewerHighlight,
    &SHAREDCOPPER::SchViewerConfigure,   &SHAREDCOPPER::SchViewerPixels,
};

} // namespace


EMSCRIPTEN_BINDINGS( kicad_web_sch )
{
    // embind.cpp's viewer* calls take this core's schematic viewers too
    SchViewerCalls() = &g_schViewerCalls;

    emscripten::function( "schLoad", &schLoad );
    emscripten::function( "wksLoad", &SHAREDCOPPER::WksLoad );
    emscripten::function( "wksLoadLike", &SHAREDCOPPER::WksLoadLike );
    emscripten::function( "wksError", &SHAREDCOPPER::WksError );
    emscripten::function( "wksFree", &SHAREDCOPPER::WksFree );
    emscripten::function( "wksSave", &SHAREDCOPPER::WksSave );
    emscripten::function( "wksExport", &SHAREDCOPPER::WksExport );
    emscripten::function( "wksApply", &SHAREDCOPPER::WksApply );
    emscripten::function( "wksStateOf", &SHAREDCOPPER::WksStateOf );
    emscripten::function( "wksItems", &SHAREDCOPPER::WksItems );
    emscripten::function( "wksEdit", &SHAREDCOPPER::WksEdit );
    emscripten::function( "wksDraw", &SHAREDCOPPER::WksDraw );
    emscripten::function( "wksChoices", &SHAREDCOPPER::WksChoices );
    emscripten::function( "schSave", &schSave );
    emscripten::function( "schErc", &schErc );
    emscripten::function( "schNetlist", &schNetlist );
    emscripten::function( "schNets", &SHAREDCOPPER::SchNets );
    emscripten::function( "schStats", &SHAREDCOPPER::SchStats );
    emscripten::function( "schFree", &schFree );
    emscripten::function( "schPluginRequest", &schPluginRequest );
    emscripten::function( "schSimulationCircuit", &SHAREDCOPPER::SchSimulationCircuit );
    emscripten::function( "schSimulationModel", &SHAREDCOPPER::SchSimulationModel );
    emscripten::function( "schSheets", &SHAREDCOPPER::SchSheets );
    emscripten::function( "schFindSymbols", &SHAREDCOPPER::SchFindSymbols );
    emscripten::function( "schNetSheets", &SHAREDCOPPER::SchNetSheets );
    emscripten::function( "schCollabApply", &SHAREDCOPPER::SchCollabApply );
    emscripten::function( "schCollabStateOf", &SHAREDCOPPER::SchCollabStateOf );
    emscripten::function( "schCollabSave", &SHAREDCOPPER::SchCollabSave );
    emscripten::function( "schCollabFingerprints", &SHAREDCOPPER::SchCollabFingerprints );
    emscripten::function( "schFidelity", &SHAREDCOPPER::SchFidelityReport );
    emscripten::function( "schListItems", &SHAREDCOPPER::SchListItems );
    emscripten::function( "schItemInfo", &SHAREDCOPPER::SchItemInfo );
    emscripten::function( "schItemChanges", &SHAREDCOPPER::SchItemChanges );
    emscripten::function( "schViewerShowDiff", &SHAREDCOPPER::SchViewerShowDiff );
    emscripten::function( "schExportOlder", &SHAREDCOPPER::SchExportOlder );
    emscripten::function( "schReplaceDuplicateKiids", &SHAREDCOPPER::SchReplaceDuplicateKiids );
    emscripten::function( "schEditSetProps", &SHAREDCOPPER::SchEditSetProps );
    emscripten::function( "schSelectionConfigure", &SHAREDCOPPER::SchSelectionConfigure );
    emscripten::function( "schSelectionClick", &SHAREDCOPPER::SchSelectionClick );
    emscripten::function( "schSelectionDisambiguate", &SHAREDCOPPER::SchSelectionDisambiguate );
    emscripten::function( "schSelectionChoose", &SHAREDCOPPER::SchSelectionChoose );
    emscripten::function( "schSelectionDoubleClick", &SHAREDCOPPER::SchSelectionDoubleClick );
    emscripten::function( "schSelectionDragStart", &SHAREDCOPPER::SchSelectionDragStart );
    emscripten::function( "schSelectionAreaMove", &SHAREDCOPPER::SchSelectionAreaMove );
    emscripten::function( "schSelectionAreaEnd", &SHAREDCOPPER::SchSelectionAreaEnd );
    emscripten::function( "schSelectionLasso", &SHAREDCOPPER::SchSelectionLasso );
    emscripten::function( "schSelectionCancel", &SHAREDCOPPER::SchSelectionCancel );
    emscripten::function( "schSelectionEnterGroup", &SHAREDCOPPER::SchSelectionEnterGroup );
    emscripten::function( "schSelectionLeaveGroup", &SHAREDCOPPER::SchSelectionLeaveGroup );
    emscripten::function( "schSelectionSet", &SHAREDCOPPER::SchSelectionSet );
    emscripten::function( "schSelectionGet", &SHAREDCOPPER::SchSelectionGet );
    emscripten::function( "schMoveBegin", &SHAREDCOPPER::SchMoveBegin );
    emscripten::function( "schMoveChoose", &SHAREDCOPPER::SchMoveChoose );
    emscripten::function( "schMoveTo", &SHAREDCOPPER::SchMoveTo );
    emscripten::function( "schMoveEnd", &SHAREDCOPPER::SchMoveEnd );
    emscripten::function( "schMoveCancel", &SHAREDCOPPER::SchMoveCancel );
    emscripten::function( "schEditRotate", &SHAREDCOPPER::SchEditRotate );
    emscripten::function( "schEditMirror", &SHAREDCOPPER::SchEditMirror );
    emscripten::function( "schEditDeleteSelection", &SHAREDCOPPER::SchEditDeleteSelection );
    emscripten::function( "schEditGroup", &SHAREDCOPPER::SchEditGroup );
    emscripten::function( "schImagePreview",
                          +[]( int aSch, const std::string& aJson )
                          { return PreviewVal( SHAREDCOPPER::SchImagePreview( aSch, aJson ) ); } );
    emscripten::function( "schImageToOutlines", &SHAREDCOPPER::SchImageToOutlines );
    emscripten::function( "schEditSwap", &SHAREDCOPPER::SchEditSwap );
    emscripten::function( "schEditToggleAttribute", &SHAREDCOPPER::SchEditToggleAttribute );
    emscripten::function( "schSelectionActions", &SHAREDCOPPER::SchSelectionActions );
    emscripten::function( "schSelectionDeletable", &SHAREDCOPPER::SchSelectionDeletable );
    emscripten::function( "schCommand", &SHAREDCOPPER::SchCommand );
    emscripten::function( "schChangeSymbolsInfo", &SHAREDCOPPER::SchChangeSymbolsInfo );
    emscripten::function( "schChangeSymbols", &SHAREDCOPPER::SchChangeSymbols );
    emscripten::function( "schSetVariantSymbol", &SHAREDCOPPER::SchSetVariantSymbol );
    emscripten::function( "schSymbolLinks", &SHAREDCOPPER::SchSymbolLinks );
    emscripten::function( "schEditSymbolLinks", &SHAREDCOPPER::SchEditSymbolLinks );
    emscripten::function( "schLibraryParts", &SHAREDCOPPER::SchLibraryParts );
    emscripten::function( "schLinkParts", &SHAREDCOPPER::SchLinkParts );
    emscripten::function( "schCompareSymbol", &SHAREDCOPPER::SchCompareSymbol );
    emscripten::function( "schEditSetPinAlt", &SHAREDCOPPER::SchEditSetPinAlt );
    emscripten::function( "schVariants", &SHAREDCOPPER::SchVariants );
    emscripten::function( "schVariantEdit", &SHAREDCOPPER::SchVariantEdit );
    emscripten::function( "schSetCurrentVariant", &SHAREDCOPPER::SchSetCurrentVariant );
    emscripten::function( "schSetup", &SHAREDCOPPER::SchSetup );
    emscripten::function( "schSetupSet", &SHAREDCOPPER::SchSetupSet );
    emscripten::function( "schFind", &SHAREDCOPPER::SchFind );
    emscripten::function( "schReplace", &SHAREDCOPPER::SchReplace );
    emscripten::function( "schReplaceAll", &SHAREDCOPPER::SchReplaceAll );
    emscripten::function( "schNetNavigatorNets", &SHAREDCOPPER::SchNetNavigatorNets );
    emscripten::function( "schNetNavigatorNet", &SHAREDCOPPER::SchNetNavigatorNet );
    emscripten::function( "schPlotJob", &SHAREDCOPPER::SchPlotJob );
    emscripten::function( "schJobsetJob", &SHAREDCOPPER::SchJobsetJob );
    emscripten::function( "schJobsetSettings", &SHAREDCOPPER::SchJobsetSettings );
    emscripten::function( "schNetlistJob", &SHAREDCOPPER::SchNetlistJob );
    emscripten::function( "schSheetRename", &SHAREDCOPPER::SchSheetRename );
    emscripten::function( "schSheetSetPage", &SHAREDCOPPER::SchSheetSetPage );
    emscripten::function( "schEmbeddedFileAdd", &SHAREDCOPPER::SchEmbeddedFileAdd );
    emscripten::function( "schPageSettings", &SHAREDCOPPER::SchPageSettings );
    emscripten::function( "schPageApply", &SHAREDCOPPER::SchPageApply );
    emscripten::function( "schPagePreview", &SHAREDCOPPER::SchPagePreview );
    emscripten::function( "schEmbeddedFileData", &SHAREDCOPPER::SchEmbeddedFileData );
    emscripten::function( "schNetChains", &SHAREDCOPPER::SchNetChains );
    emscripten::function( "schNetChainCreate", &SHAREDCOPPER::SchNetChainCreate );
    emscripten::function( "schNetChainTake", &SHAREDCOPPER::SchNetChainTake );
    emscripten::function( "schNetChainEnd", &SHAREDCOPPER::SchNetChainEnd );
    emscripten::function( "schDrawTool", &SHAREDCOPPER::SchDrawTool );
    emscripten::function( "schDrawConfigure", &SHAREDCOPPER::SchDrawConfigure );
    emscripten::function( "schDrawState", &SHAREDCOPPER::SchDrawState );
    emscripten::function( "schDrawBegin", &SHAREDCOPPER::SchDrawBegin );
    emscripten::function( "schDrawMotion", &SHAREDCOPPER::SchDrawMotion );
    emscripten::function( "schDrawClick", &SHAREDCOPPER::SchDrawClick );
    emscripten::function( "schDrawFinish", &SHAREDCOPPER::SchDrawFinish );
    emscripten::function( "schDrawUndoSegment", &SHAREDCOPPER::SchDrawUndoSegment );
    emscripten::function( "schDrawPosture", &SHAREDCOPPER::SchDrawPosture );
    emscripten::function( "schDrawCancel", &SHAREDCOPPER::SchDrawCancel );
    emscripten::function( "schDrawTransform", &SHAREDCOPPER::SchDrawTransform );
    emscripten::function( "schDrawProps", &SHAREDCOPPER::SchDrawProps );
    emscripten::function( "schPointEvent", &SHAREDCOPPER::SchPointEvent );
    emscripten::function( "schTableProperties", &SHAREDCOPPER::SchTableProperties );
    emscripten::function( "schSetTableProperties", &SHAREDCOPPER::SchSetTableProperties );
    emscripten::function( "schLibSymbolPreview", &SHAREDCOPPER::SchLibSymbolPreview );
    emscripten::function( "schItemProperties", &SHAREDCOPPER::SchItemProperties );
    emscripten::function( "schEditSetField", &SHAREDCOPPER::SchEditSetField );
    emscripten::function( "schDrawSheetPlace", &SHAREDCOPPER::SchDrawSheetPlace );
    emscripten::function( "schClipboardCopy", &SHAREDCOPPER::SchClipboardCopy );
    emscripten::function( "schClipboardCut", &SHAREDCOPPER::SchClipboardCut );
    emscripten::function( "schClipboardPaste", &SHAREDCOPPER::SchClipboardPaste );
    emscripten::function( "schGraphicsPlace", &SHAREDCOPPER::SchGraphicsPlace );
    emscripten::function( "schClipboardDuplicate", &SHAREDCOPPER::SchClipboardDuplicate );
    emscripten::function( "schBlockText", &SHAREDCOPPER::SchBlockText );
    emscripten::function( "schBlockPreview", &SHAREDCOPPER::SchBlockPreview );
    emscripten::function( "schBlockPlace", &SHAREDCOPPER::SchBlockPlace );
    emscripten::function( "schAnnotateDefaults", &SHAREDCOPPER::SchAnnotateDefaults );
    emscripten::function( "schAnnotate", &SHAREDCOPPER::SchAnnotate );
    emscripten::function( "schClearAnnotation", &SHAREDCOPPER::SchClearAnnotation );
    emscripten::function( "schIncrementAnnotations", &SHAREDCOPPER::SchIncrementAnnotations );
    emscripten::function( "schSheetPins", &SHAREDCOPPER::SchSheetPins );
    emscripten::function( "schSheetPinsSync", &SHAREDCOPPER::SchSheetPinsSync );
    emscripten::function( "schErcLibraryNeeds", &SHAREDCOPPER::SchErcLibraryNeeds );
    emscripten::function( "schErcRun", &SHAREDCOPPER::SchErcRun );
    emscripten::function( "schErcReport", &SHAREDCOPPER::SchErcReport );
    emscripten::function( "schErcFindings", &SHAREDCOPPER::SchErcFindings );
    emscripten::function( "schErcShow", &SHAREDCOPPER::SchErcShow );
    emscripten::function( "schErcClear", &SHAREDCOPPER::SchErcClear );
    emscripten::function( "schErcExclude", &SHAREDCOPPER::SchErcExclude );
    emscripten::function( "schViewerCreate", &schViewerCreate );
    emscripten::function( "schViewerCreateGpu", &schViewerCreateGpu );
    emscripten::function( "schViewerGpuError", &SHAREDCOPPER::SchViewerGpuError );
    emscripten::function( "schViewerSetGrid", &SHAREDCOPPER::SchViewerSetGrid );
    emscripten::function( "schViewerShowSheet", &SHAREDCOPPER::SchViewerShowSheet );
    emscripten::function( "schViewerSheet", &SHAREDCOPPER::SchViewerSheet );
    emscripten::function( "schViewerHighlightNet", &SHAREDCOPPER::SchViewerHighlightNet );
    emscripten::function( "schViewerHighlightChain", &SHAREDCOPPER::SchViewerHighlightChain );
    // Update PCB from Schematic / Update Schematic from PCB (project_sync.h)
    emscripten::function( "projectUpdatePcbDefaults", &SHAREDCOPPER::ProjectUpdatePcbDefaults );
    emscripten::function( "projectFootprintLibs", &SHAREDCOPPER::ProjectFootprintLibs );
    emscripten::function( "projectUpdatePcb", &SHAREDCOPPER::ProjectUpdatePcb );
    emscripten::function( "projectUpdateSchematicDefaults", &SHAREDCOPPER::ProjectUpdateSchematicDefaults );
    emscripten::function( "projectUpdateSchematic", &SHAREDCOPPER::ProjectUpdateSchematic );
    emscripten::function( "projectFollowReferences", &SHAREDCOPPER::ProjectFollowReferences );
    emscripten::function( "schReferences", &SHAREDCOPPER::SchReferences );
    emscripten::function( "projectRelinkFootprints", &SHAREDCOPPER::ProjectRelinkFootprints );
    // Pin swaps by the autorouter (project_swap.h)
    emscripten::function( "projectSwaps", &SHAREDCOPPER::ProjectSwaps );
    emscripten::function( "projectFollowSwaps", &SHAREDCOPPER::ProjectFollowSwaps );
    // Assign Footprints (cvpcb.h)
    emscripten::function( "cvpcbSetFootprintInfo", &SHAREDCOPPER::CvpcbSetFootprintInfo );
    emscripten::function( "cvpcbSymbols", &SHAREDCOPPER::CvpcbSymbols );
    emscripten::function( "cvpcbFootprints", &SHAREDCOPPER::CvpcbFootprints );
    emscripten::function( "cvpcbAssign", &SHAREDCOPPER::CvpcbAssign );
    // Library tables, the symbol half (lib_tables.h, sch_symbols.h)
    emscripten::function( "libSymbolCatalog", &SHAREDCOPPER::LibSymbolCatalog );
    emscripten::function( "libSymbolUses", &SHAREDCOPPER::LibSymbolUses );
    emscripten::function( "libFilesChanged", &SHAREDCOPPER::LibFilesChanged );
    emscripten::function( "schProjectDir", &schProjectDir );
    // A footprint library as a document (fp_library.h): here rather than in embind.cpp: a board alone never has one
    emscripten::function( "fpLibLoad", &SHAREDCOPPER::FpLibLoad );
    emscripten::function( "fpLibLoadLike", &SHAREDCOPPER::FpLibLoadLike );
    emscripten::function( "fpLibError", &SHAREDCOPPER::FpLibError );
    emscripten::function( "fpLibFree", &SHAREDCOPPER::FpLibFree );
    emscripten::function( "fpLibSave", &SHAREDCOPPER::FpLibSave );
    emscripten::function( "fpLibExport", &SHAREDCOPPER::FpLibExport );
    emscripten::function( "fpLibApply", &SHAREDCOPPER::FpLibApply );
    emscripten::function( "fpLibStateOf", &SHAREDCOPPER::FpLibStateOf );
    emscripten::function( "fpLibFingerprints", &SHAREDCOPPER::FpLibFingerprints );
    emscripten::function( "fpLibItems", &SHAREDCOPPER::FpLibItems );
    emscripten::function( "fpLibFootprints", &SHAREDCOPPER::FpLibFootprints );
    emscripten::function( "fpLibEdit", &SHAREDCOPPER::FpLibEdit );
    emscripten::function( "fpLibCompare", &SHAREDCOPPER::FpLibCompare );
    emscripten::function( "fpLibComparePart", &SHAREDCOPPER::FpLibComparePart );
    emscripten::function( "fpTextPreview", &SHAREDCOPPER::FpTextPreview );
    emscripten::function( "fpLibBoard", &SHAREDCOPPER::FpLibBoard );
    emscripten::function( "fpLibShow", &SHAREDCOPPER::FpLibShow );
    emscripten::function( "fpLibShown", &SHAREDCOPPER::FpLibShown );
    emscripten::function( "fpPadTable", &SHAREDCOPPER::FpPadTable );
    emscripten::function( "fpPadsAlong", &SHAREDCOPPER::FpPadsAlong );
    emscripten::function( "fpRenumberPads", &SHAREDCOPPER::FpRenumberPads );
    emscripten::function( "fpEditPadShapes", &SHAREDCOPPER::FpEditPadShapes );
    emscripten::function( "fpEditedPad", &SHAREDCOPPER::FpEditedPad );
    emscripten::function( "fpProperties", &SHAREDCOPPER::FpProperties );
    // Symbol libraries as documents (sym_library.h) and the symbol editor's canvas (sym_viewer.h)
    emscripten::function( "symLibLoad", &SHAREDCOPPER::SymLibLoad );
    emscripten::function( "symLibLoadLike", &SHAREDCOPPER::SymLibLoadLike );
    emscripten::function( "symLibError", &SHAREDCOPPER::SymLibError );
    emscripten::function( "symLibFree", &SHAREDCOPPER::SymLibFree );
    emscripten::function( "symLibSave", &SHAREDCOPPER::SymLibSave );
    emscripten::function( "symLibExport", &SHAREDCOPPER::SymLibExport );
    emscripten::function( "symLibApply", &SHAREDCOPPER::SymLibApply );
    emscripten::function( "symLibStateOf", &SHAREDCOPPER::SymLibStateOf );
    emscripten::function( "symLibFingerprints", &SHAREDCOPPER::SymLibFingerprints );
    emscripten::function( "symLibItems", &SHAREDCOPPER::SymLibItems );
    emscripten::function( "symLibSymbols", &SHAREDCOPPER::SymLibSymbols );
    emscripten::function( "symLibEdit", &SHAREDCOPPER::SymLibEdit );
    emscripten::function( "symLibCompare", &SHAREDCOPPER::SymLibCompare );
    emscripten::function( "symLibComparePart", &SHAREDCOPPER::SymLibComparePart );
    emscripten::function( "symTool", &SHAREDCOPPER::SymTool );
    emscripten::function( "symPinTable", &SHAREDCOPPER::SymPinTable );
    emscripten::function( "symProperties", &SHAREDCOPPER::SymProperties );
    emscripten::function( "symViewerCreate", &symViewerCreate );
    emscripten::function( "symViewerCreateGpu", &symViewerCreateGpu );
    emscripten::function( "symViewerShow", &SHAREDCOPPER::SymViewerShow );
    emscripten::function( "symViewerShown", &SHAREDCOPPER::SymViewerShown );
    emscripten::function( "symViewerSetDisplay", &SHAREDCOPPER::SymViewerSetDisplay );
    // The fields tables of libraries (lib_fields_table.h)
    emscripten::function( "libFieldsTableOpen", &SHAREDCOPPER::LibFieldsTableOpen );
    emscripten::function( "libFieldsTableView", &SHAREDCOPPER::LibFieldsTableView );
    emscripten::function( "libFieldsTableDo", &SHAREDCOPPER::LibFieldsTableDo );
    emscripten::function( "libFieldsTableApply", &SHAREDCOPPER::LibFieldsTableApply );
    emscripten::function( "libFieldsTableExport", &SHAREDCOPPER::LibFieldsTableExport );
    emscripten::function( "libFieldsTableClose", &SHAREDCOPPER::LibFieldsTableClose );
    emscripten::function( "libFieldsPresets", &SHAREDCOPPER::LibFieldsPresets );
    emscripten::function( "libFieldsPresetSave", &SHAREDCOPPER::LibFieldsPresetSave );
    // Symbol Fields Table and BOM (sch_fields_table.h)
    emscripten::function( "schFieldsTableOpen", &SHAREDCOPPER::SchFieldsTableOpen );
    emscripten::function( "schFieldsTableView", &SHAREDCOPPER::SchFieldsTableView );
    emscripten::function( "schFieldsTableDo", &SHAREDCOPPER::SchFieldsTableDo );
    emscripten::function( "schFieldsTableApply", &SHAREDCOPPER::SchFieldsTableApply );
    emscripten::function( "schFieldsTableExport", &SHAREDCOPPER::SchFieldsTableExport );
    emscripten::function( "schFieldsTableClose", &SHAREDCOPPER::SchFieldsTableClose );
    emscripten::function( "schBomJob", &SHAREDCOPPER::SchBomJob );
    emscripten::function( "schBomXml", &SHAREDCOPPER::SchBomXml );
    emscripten::function( "schBomPresets", &SHAREDCOPPER::SchBomPresets );
    emscripten::function( "schBomPresetSave", &SHAREDCOPPER::SchBomPresetSave );
    emscripten::function( "schDecouplingLinks", &SHAREDCOPPER::SchListDecouplingLinks );
    emscripten::function( "projectDecouplingAttach", &SHAREDCOPPER::ProjectDecouplingAttach );
    // The pin planner (sch_pins.h)
    emscripten::function( "schParts", &SHAREDCOPPER::SchParts );
    emscripten::function( "schPartPins", &SHAREDCOPPER::SchPartPins );
    emscripten::function( "schPlanPins", &SHAREDCOPPER::SchPlanPins );
}
