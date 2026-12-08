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
 *   schNetChainCreate(sch, json) -> ops;
 *
 * Find / Replace and the net navigator (sch_find.h): schFind(sch, json) -> matches, schReplace(sch, json),
 *   schReplaceAll(sch, json) -> ops, schNetNavigatorNets(sch), schNetNavigatorNet(sch, net),
 *   schSheetRename(sch, json), schSheetSetPage(sch, json) -> ops (the hierarchy navigator's)
 *
 * kicad-cli's plots and netlists (sch_exports.h, the server's export jobs): schPlotJob(sch, optionsJson),
 *   schNetlistJob(sch, optionsJson) -> {"ok", "exitCode", "report", "files": [{"name", "data"}]}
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
 * Decoupling links on the schematic (sch_decoupling.h): schDecouplingLinks(sch) -> JSON,
 *   projectDecouplingAttach(sch, h) (the project's board resolves the schematic's links; h 0 detaches)
 */

#include "embind_util.h"
#include "decoupling.h"
#include "harness.h"
#include "cvpcb.h"
#include "project_sync.h"
#include "sch_clipboard.h"
#include "sch_collab.h"
#include "sch_drawing.h"
#include "sch_erc.h"
#include "sch_exports.h"
#include "sch_fields_table.h"
#include "sch_find.h"
#include "sch_hierarchy.h"
#include "sch_properties.h"
#include "sch_selection.h"
#include "sch_setup.h"
#include "sch_symbol_edits.h"
#include "sch_symbols.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <emscripten/bind.h>
#include <emscripten/val.h>

#include <nlohmann/json.hpp>

#include <map>
#include <stdexcept>
#include <string>

#include <wx/string.h>

using emscripten::val;
using namespace KICADWEB::EMBIND;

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
            throw std::runtime_error( "schLoad: bad file name '" + rel + "'" );

        std::string path = dir + "/" + rel;
        MakeDirs( path.substr( 0, path.rfind( '/' ) ) );
        WriteBytes( path, aFiles[rel] );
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

    val data = ToUint8Array( ReadText( out ) );
    unlink( out.c_str() );
    return data;
}


/// ERC as `kicad-cli sch erc --format json --units mm --severity-all`: {"summary", "report"}.
std::string schErc( int aHandle )
{
    std::string report = g_schDirs[aHandle] + "/erc.json";
    std::string summary = KICADWEB::SchErc( aHandle, wxString::FromUTF8( report ) );
    return "{\"summary\":" + summary + ",\"report\":" + TakeText( report ) + "}";
}


/// The KiCad s-expression netlist (`kicad-cli sch export netlist`).
std::string schNetlist( int aHandle )
{
    std::string out = g_schDirs[aHandle] + "/netlist.net";
    std::string summary = KICADWEB::SchNetlist( aHandle, wxString::FromUTF8( out ) );

    if( !nlohmann::json::parse( summary, nullptr, false ).value( "ok", false ) )
        throw std::runtime_error( "schNetlist: " + summary );

    return TakeText( out );
}


void schFree( int aHandle )
{
    KICADWEB::SchMoveCancel( aHandle );
    KICADWEB::SchFree( aHandle );

    // The project's files, as for a board (freeBoard)
    if( auto it = g_schDirs.find( aHandle ); it != g_schDirs.end() )
        RemoveTree( it->second );

    g_schDirs.erase( aHandle );
    g_schRoots.erase( aHandle );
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


/// The schematic viewer's side of embind.cpp's viewer* calls
const SCH_VIEWER_CALLS g_schViewerCalls = {
    &KICADWEB::SchViewerBackend,     &KICADWEB::SchViewerFree,        &KICADWEB::SchViewerResize,
    &KICADWEB::SchViewerZoomFit,     &KICADWEB::SchViewerPan,         &KICADWEB::SchViewerZoom,
    &KICADWEB::SchViewerSetViewport, &KICADWEB::SchViewerCamera,      &KICADWEB::SchViewerRender,
    &KICADWEB::SchViewerFrameStats,  &KICADWEB::SchViewerHitTest,     &KICADWEB::SchViewerHighlight,
    &KICADWEB::SchViewerConfigure,   &KICADWEB::SchViewerPixels,
};

} // namespace


EMSCRIPTEN_BINDINGS( kicad_web_sch )
{
    // embind.cpp's viewer* calls take this core's schematic viewers too
    SchViewerCalls() = &g_schViewerCalls;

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
    emscripten::function( "schDecouplingLinks", &KICADWEB::SchListDecouplingLinks );
    emscripten::function( "projectDecouplingAttach", &KICADWEB::ProjectDecouplingAttach );
}
