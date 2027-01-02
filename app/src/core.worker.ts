// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The core Worker: runs KiCad's core (kicad-web-core, Embind) and draws its viewers into canvases of the Worker's own
// (frames.ts: the frame loop and the two renderers). Core calls are synchronous and block on KiCad's thread pool, which is
// legal here and never on the page's main thread.

/// <reference lib="webworker" />

import { themeName } from "./canvas-colors";
import { withSpokenErrors } from "./core-errors";
import { fetchFontIndex, fontFetcher, installFontIndex } from "./fonts";
import { failure } from "./protocol";
import type { GerberRequests } from "./gerber/types";
import { Frames, newCanvas, type CanvasCore, type CanvasState } from "./frames";
import { isDrawingSheet } from "./project-files";
import { CORE_MB, moduleMemory } from "./module-memory";
import { fetchWasm } from "./wasm-fetch";
import type { LayerPreset } from "./layer-presets";
import type {
  BoardRenderImage,
  BoardStats,
  Camera,
  CameraOp,
  DragAim,
  EditResult,
  Envelope,
  Notifications,
  FootprintModels,
  Events,
  FootprintPreview,
  TextPreview,
  MicrowaveShapeInfo,
  LayerInfo,
  OnSurface,
  RequestOf,
  Requests,
  RequestType,
  ResponseOf,
  SchAnnotateOptions,
  SchSelectionResult,
  SchErcReport,
  SchHit,
  SchSheetPinLists,
  SchDecouplingLink,
  SheetInfo,
  Surface,
  SymbolPlace,
  CvpcbFootprintList,
  CvpcbSymbols,
  BomPresets,
  RuleCheck,
  BoardProperties,
  TextAndGraphicsInfo,
  TracksAndViasInfo,
  TeardropsInfo,
  PadProperties,
  PointEditResult,
  LibraryKind,
  LibraryNeed,
  TableKind,
  LibSymbolDisplay,
  GridSettings,
  LibFootprintRow,
  LibSymbolRow,
  SymToolReply,
  LibSymbolShown,
  LibraryComparison,
  LibraryPartPictures,
  TextDialog,
  DimensionDialog,
  ReferenceImageDialog,
  ViaStackDialog,
  ViaStitchDialog,
  ViaStitchPreview,
  BoardPagesResult,
  BoardRemovals,
  BoardSetup,
  FieldsTable,
  LibraryPartKind,
  PcbFindHit,
  PcbBoardStats,
  InspectionReport,
  PcbNetRow,
  UpdatePcbOptions,
  SessionImport,
  UpdatePcbResult,
  UpdateSchematicOptions,
  UpdateSchematicResult,
  ReannotateResult,
  ViewerOptions,
  PluginAnswer,
} from "./protocol";
import type { PcbDrcReport } from "./collab/protocol";
import type { GraphicsPreview } from "./convert-formats";

declare const self: DedicatedWorkerGlobalScope;

/** The Embind surface of kicad-web-core.mjs we use (core-harness/src/embind.cpp). */
interface KiCadCore extends CanvasCore {
  FS: {
    mkdirTree(path: string): void;
    writeFile(path: string, data: string | Uint8Array): void;
    unlink(path: string): void;
    rmdir(path: string): void;
    readdir(path: string): string[];
    readFile(path: string): Uint8Array;
    stat(path: string): { mode: number };
    isDir(mode: number): boolean;
    analyzePath(path: string): { exists: boolean };
  };
  init(configJson: string): number;
  version(): string;
  setEnv(name: string, value: string): void;
  loadBoardNamed(pcb: Uint8Array, pro: Uint8Array | null, stem: string): number;
  checkDesignRules(board: number, rules: string): string;
  freeBoard(board: number): void;
  stats(board: number): string;
  viewerCreate(board: number, width: number, height: number): number;
  viewerCreateGpu(board: number, width: number, height: number, canvasKey: number): number;
  viewerGpuError(): string;
  viewerLayers(viewer: number): string;
  builtinLayerPresets(): string;
  viewerSetLayerVisible(viewer: number, layer: number, visible: boolean): void;
  viewerPreviewLayer(viewer: number, layer: number): void;
  viewerHitTest(viewer: number, x: number, y: number): string;
  viewerHighlightNet(viewer: number, json: string): string;
  viewerShowDiff(viewer: number, before: number, json: string): string;
  viewerHighlight(viewer: number): string;
  viewerConfigure(viewer: number, json: string): void;
  addColorTheme(id: string, json: string): string;
  saveBoard(board: number): Uint8Array;
  collabSave(board: number): Uint8Array;
  listItems(board: number, cls: string, limit: number): string;
  collabApply(board: number, opsJson: string, capture: boolean): string;
  collabRedo(board: number, opsJson: string): string;
  collabStateOf(board: number, kiid: string): string;
  /** A plugin's ApiRequest on the board or the schematic (core-harness/src/plugin_request.h). @a ask: a PluginAsk. */
  boardPluginRequest(board: number, request: Uint8Array, ask: string): { response: Uint8Array; result: string };
  schPluginRequest(sch: number, request: Uint8Array, ask: string): { response: Uint8Array; result: string };
  boardPluginTake(board: number, client: string): string;
  pluginForget(client: string): void;
  collabFingerprint(board: number, kiid: string): string;
  editDragBegin(board: number, kiidsJson: string): string;
  editDragMove(board: number, dx: number, dy: number): string;
  editDragAim(board: number, json: string): string;
  editDragTo(board: number, x: number, y: number, mods: number): string;
  editPickPoint(board: number, json: string): string;
  editGridPoint(board: number, json: string): string;
  editPickEnd(board: number): void;
  editDragRotate(board: number, degrees: number, x: number, y: number): string;
  editDragFlip(board: number, x: number, y: number): string;
  editDragEnd(board: number): string;
  editDragCancel(board: number): void;
  editDelete(board: number, kiidsJson: string): string;
  editSetProps(board: number, kiid: string, valuesJson: string): string;
  boardItemProperties(board: number, kiidsJson: string): string;
  boardSetItemProperties(board: number, json: string): string;
  boardItemPropertyKey(board: number, json: string): string;
  boardTextAndGraphicsInfo(board: number): string;
  boardEditTextAndGraphics(board: number, json: string): string;
  boardTracksAndViasInfo(board: number): string;
  boardEditTracksAndVias(board: number, json: string): string;
  boardStepTrackViaSize(board: number, json: string): string;
  boardCleanupTracksAndVias(board: number, json: string): string;
  boardRemoveUnusedPads(board: number, json: string): string;
  boardSwapLayers(board: number, json: string): string;
  boardGlobalDeletions(board: number, json: string): string;
  boardEmbedModels(board: number, json: string): string;
  boardLibraryParts(board: number, json: string): string;
  boardLinkParts(board: number, json: string): string;
  boardTeardropsInfo(board: number): string;
  boardEditTeardrops(board: number, json: string): string;
  drcLibraryNeeds(board: number, sch: number, libRoot: string): string;
  pcbDrcRun(board: number, sch: number, optsJson: string): string;
  pcbDrcReport(board: number): string;
  pcbDrcShow(board: number, json: string): string;
  pcbDrcFindings(board: number, json: string): string;
  pcbDrcClear(board: number): void;
  pcbDrcExclude(board: number, json: string): string;
  pcbDrcSaveReport(board: number, json: string): string;
  boardViaStitchPreview(board: number, json: string): string;
  boardViaStitchProperties(board: number, json: string): string;
  boardSetViaStitchProperties(board: number, json: string): string;
  boardViaStackProperties(board: number, json: string): string;
  boardSetViaStackProperties(board: number, json: string): string;
  boardCreateViaStack(board: number, json: string): string;
  boardExcludeStitchVias(board: number, json: string): string;
  boardClearStitchExclusions(board: number, json: string): string;
  pcbFind(board: number, json: string): string;
  pcbFindShow(board: number, json: string): string;
  boardFindByProperties(board: number, json: string): string;
  boardExpressionNames(board: number): string;
  boardMatchInfo(board: number, kiid: string): string;
  boardMatchTargets(board: number, json: string): string;
  boardMatchApply(board: number, json: string): string;
  pcbNetInspector(board: number): string;
  pcbNetRename(board: number, json: string): string;
  pcbNetDelete(board: number, json: string): string;
  pcbBoardStatistics(board: number, json: string): string;
  pcbConstraints(board: number, json: string): string;
  pcbSkewAt(board: number, json: string): string;
  pcbSkew(board: number, json: string): string;
  pcbMeasureStart(board: number, json: string): string;
  pcbMeasureEvent(board: number, json: string): string;
  pcbMeasureStop(board: number): string;
  pcbInspectClearance(board: number, json: string): string;
  pcbInspectConstraints(board: number, json: string): string;
  pcbInspectDrcItem(board: number, json: string): string;
  pcbInspectDrcCodes(): string;
  boardScene(board: number, json: string): Uint8Array<ArrayBuffer> | string;
  footprintScene(board: number, json: string): Uint8Array<ArrayBuffer> | string;
  boardFootprintModels(board: number, json: string): string;
  boardRenderStart(board: number, json: string): string;
  boardRenderModel(key: string, model: Uint8Array): string;
  boardRenderStep(): string;
  boardRenderImage(every: number): BoardRenderImage | null;
  boardRenderEnd(): void;
  boardPadProperties(board: number, kiid: string): string;
  boardSetPadProperties(board: number, json: string): string;
  boardTextProperties(board: number, json: string): string;
  boardSetTextProperties(board: number, json: string): string;
  boardDimensionProperties(board: number, json: string): string;
  boardSetDimensionProperties(board: number, json: string): string;
  boardBarcodeProperties(board: number, json: string): string;
  boardBarcodePreview(board: number, json: string): string;
  boardSetBarcodeProperties(board: number, json: string): string;
  placeBoardTable(board: number, json: string): string;
  addDrillMap(board: number, json: string): string;
  boardTableProperties(board: number, json: string): string;
  boardSetTableProperties(board: number, json: string): string;
  boardDrillSymbols(board: number): string;
  boardReferenceImageProperties(board: number, json: string): string;
  boardSetReferenceImageProperties(board: number, json: string): string;
  boardImagePreview(board: number, json: string): GraphicsPreview;
  boardImageToOutlines(board: number, json: string): string;
  boardPadSettings(board: number, json: string): string;
  itemInfo(board: number, kiid: string): string;
  listRatsnest(board: number, limit: number): string;
  listLocalRatsnest(board: number): string;
  listDecouplingLinks(board: number): string;
  decouplingCandidates(board: number): string;
  placementParts(board: number): string;
  editSetFields(board: number, changesJson: string): string;
  schDecouplingLinks(sch: number): string;
  projectDecouplingAttach(sch: number, board: number): void;
  schParts(sch: number): string;
  schPartPins(sch: number, ref: string, field: string): string;
  schPlanPins(sch: number, planJson: string): string;
  viewerSetGridOverrides(json: string): void;
  viewerSetGrid(viewer: number, sx: number, sy: number, ox: number, oy: number, snap: boolean, visible: boolean): void;
  viewerSetActiveLayer(viewer: number, layer: number): void;
  routerStart(board: number, x: number, y: number, layer: number, mods: number): string;
  routerMove(board: number, x: number, y: number, mods: number): string;
  routerClick(board: number, x: number, y: number, mods: number): string;
  routerFinish(board: number): string;
  routerCancel(board: number): string;
  routerUndoSegment(board: number): string;
  routerContinueFromEnd(board: number): string;
  routerAttemptFinish(board: number): string;
  routerRouteSelected(board: number, kiidsJson: string, kind: number): string;
  routerRouteSelectedNext(board: number): string;
  routerRouteSelectedSkip(board: number): string;
  routerOptimizeSelected(board: number, kiidsJson: string): string;
  routerSpreadTracks(board: number, kiidsJson: string): string;
  routerSwitchLayer(board: number, layer: number): string;
  routerPlaceVia(board: number, type: number): string;
  routerPlaceViaStack(board: number, preset: number): string;
  routerFlipPosture(board: number): string;
  routerConfigure(board: number, json: string): string;
  routerInfo(board: number): string;
  routerDragBegin(board: number, x: number, y: number, freeAngle: boolean, mods: number, kiidsJson: string): string;
  routerDragMove(board: number, x: number, y: number, mods: number): string;
  routerBreakTrack(board: number, kiid: string, x: number, y: number, mods: number): string;
  routerDragEnd(board: number, x: number, y: number, mods: number): string;
  routerDragCancel(board: number): string;
  listNets(board: number): string;
  zoneDefaults(board: number, layer: number): string;
  zoneInfo(board: number, kiid: string): string;
  pcbDrawTool(board: number, json: string): string;
  pcbDrawEvent(board: number, json: string): string;
  pcbDrawLayer(board: number, layer: number): string;
  pcbDrawState(board: number): string;
  pcbImportGraphicsSetup(board: number): string;
  pcbDrawDialog(board: number, json: string): string;
  pointEditBegin(board: number): string;
  pointEditEvent(board: number, json: string): string;
  pointEditEnd(board: number): void;
  zoneDrawBegin(board: number, x: number, y: number, settingsJson: string): string;
  zoneDrawMove(board: number, x: number, y: number, mods: number): string;
  zoneDrawClick(board: number, x: number, y: number, mods: number): string;
  zoneDrawUndo(board: number): string;
  zoneDrawFinish(board: number): string;
  zoneDrawCancel(board: number): string;
  zoneDrawMode(board: number, mode: string): string;
  zoneSetSettings(board: number, kiid: string, settingsJson: string, refill: boolean): string;
  zoneSetOutline(board: number, kiid: string, outlineJson: string, refill: boolean): string;
  zoneFill(board: number, kiidsJson: string, unfill: boolean): string;
  zoneFillCost(board: number, kiidsJson: string, costsJson: string): string;
  zonesFromItems(board: number, json: string): string;
  zoneRefillStale(board: number, opsJson: string, optionsJson: string): string;
  zoneList(board: number): string;
  zonePriority(board: number, kiid: string, move: string): string;
  zoneReorder(board: number, kiid: string, move: string, amongJson: string): string;
  zoneAutoPriorities(board: number): string;
  zoneMerge(board: number, kiidsJson: string): string;
  zoneDuplicate(board: number, kiid: string, settingsJson: string): string;
  zonePlacementSources(board: number): string;
  zonePotentialAreas(board: number): string;
  zoneGenerateAreas(board: number, json: string): string;
  footprintPreview(libDir: string, name: string): string;
  compareFootprint(board: number, sch: number, kiid: string, libRoot: string): string;
  boardMicrowaveShape(board: number, json: string): string;
  boardAddMicrowaveShape(board: number, json: string): string;
  editAddFootprint(board: number, libDir: string, name: string, x: number, y: number, optsJson: string): string;
  editExchangeFootprints(board: number, libRoot: string, requestJson: string): string;
  projectUpdatePcbDefaults(): string;
  boardNetlistInfo(board: number, sch: number, text: string, libRoot: string): string;
  boardImportNetlist(board: number, sch: number, text: string, libRoot: string, optsJson: string, dryRun: boolean): string;
  autorouteImportSes(board: number, ses: string, optsJson: string): string;
  projectFootprintLibs(sch: number, libRoot: string): string;
  projectUpdatePcb(board: number, sch: number, libRoot: string, optsJson: string, dryRun: boolean): string;
  projectSwaps(board: number, sch: number, swapsJson: string): string;
  projectFollowSwaps(board: number, sch: number, requestJson: string): string;
  projectUpdateSchematicDefaults(): string;
  projectUpdateSchematic(sch: number, board: number, optsJson: string, dryRun: boolean): string;
  projectRelinkFootprints(board: number, sch: number, libRoot: string): string;
  boardReannotate(board: number, optsJson: string, dryRun: boolean): string;
  schReferences(sch: number): string;
  projectFollowReferences(board: number, sch: number, optsJson: string, opsJson: string): string;
  cvpcbSetFootprintInfo(json: string): string;
  cvpcbSymbols(sch: number, libRoot: string, allowDuplicateSheetNames: boolean): string;
  cvpcbFootprints(sch: number, requestJson: string): string;
  cvpcbAssign(sch: number, requestJson: string): string;
  libTableRead(kind: string, text: string): string;
  libTableWrite(kind: string, rowsJson: string): string;
  libTableStatus(kind: string, sch: number, libRoot: string, rowsJson: string): string;
  libTableRowFor(kind: string, uri: string): string;
  libCheck(kind: string, path: string): string;
  libFind(kind: string, sch: number, libRoot: string, nickname: string): string;
  libFootprintCatalog(sch: number, libRoot: string): string;
  libDesignBlockCatalog(sch: number): string;
  designBlockMeta(json: string): string;
  boardBlockText(board: number, kiidsJson: string): string;
  boardBlockPreview(sch: number, json: string): string;
  editBlockDrag(board: number, sch: number, json: string, x: number, y: number): string;
  boardAppendPreview(board: number, text: string): string;
  editAppendDrag(board: number, text: string, json: string, x: number, y: number): string;
  editApplyBlockLayout(board: number, sch: number, kiidsJson: string): string;
  libSymbolCatalog(sch: number, libRoot: string): string;
  libSymbolUses(sch: number, libRoot: string): string;
  /** Not in kicad-web-board, which has no schematic half: only that keeps what it read of a library. */
  libFilesChanged?(): void;
  schProjectDir(sch: number): string;
  schSimulationCircuit(sch: number, optionsJson: string): string;
  schSimulationModel(sch: number, requestJson: string): string;
  schFieldsTableOpen(sch: number, requestJson: string): string;
  schFieldsTableView(sch: number): string;
  schFieldsTableDo(sch: number, actionsJson: string): string;
  schFieldsTableApply(sch: number): string;
  schFieldsTableExport(sch: number, formatJson: string): string;
  schFieldsTableClose(sch: number): void;
  schBomPresets(sch: number): string;
  schBomPresetSave(sch: number, json: string): string;
  footprintInfo(board: number, kiidOrRef: string): string;
  footprintLibId(board: number, kiid: string): string;
  boardOutlineFromCourtyards(board: number, json: string): string;
  editRotate(board: number, kiidsJson: string, degrees: number): string;
  editFlip(board: number, kiidsJson: string): string;
  editMirrorLine(board: number, kiidsJson: string, x1: number, y1: number, x2: number, y2: number): string;
  editMirror(board: number, kiidsJson: string, vertical: boolean): string;
  boardCorners(board: number, kiid: string): string;
  boardItemsText(board: number, kiidsJson: string): string;
  boardGenerators(board: number): string;
  boardMergeOps(board: number, groupsJson: string): string;
  boardNetChainEnd(board: number, kiid: string, end: number): string;
  boardOrigins(board: number): string;
  editBoardOrigin(board: number, which: string, x: number, y: number): string;
  boardCommandState(board: number): string;
  boardCommand(board: number, json: string): string;
  editLock(board: number, kiidsJson: string, mode: string): string;
  editGroup(board: number, action: string, kiidsJson: string, name: string): string;
  editRepeatLayout(board: number, json: string): string;
  repeatingParts(board: number, json: string): string;
  linkedLayouts(board: number, kiidsJson: string): string;
  editUpdateLinked(board: number, kiidsJson: string): string;
  editUnlinkLayouts(board: number, kiidsJson: string): string;
  editCopyFrom(board: number, kiidsJson: string, x: number, y: number): string;
  editCopy(board: number, kiidsJson: string): string;
  editPaste(board: number, text: string, x: number, y: number, mode: string): string;
  editPasteDrag(board: number, text: string, x: number, y: number, mode: string): string;
  editAlign(board: number, kiidsJson: string, mode: string, x: number, y: number): string;
  editAutoplace(board: number, kiidsJson: string): string;
  editDistribute(board: number, kiidsJson: string, mode: string): string;
  placementBoxes(board: number, kiidsJson: string): string;
  editMoveExact(board: number, kiidsJson: string, optsJson: string): string;
  editPositionRelative(board: number, kiidsJson: string, optsJson: string): string;
  positionRelativeInfo(board: number, kiidsJson: string, refJson: string): string;
  editCreateArray(board: number, kiidsJson: string, optsJson: string): string;
  polarConvert(json: string): string;
  selectionConfigure(board: number, json: string): string;
  selectionClick(board: number, x: number, y: number, mods: number): string;
  selectionDisambiguate(board: number, x: number, y: number, mods: number): string;
  selectionChoose(board: number, json: string): string;
  selectionBrighten(board: number, kiidsJson: string): string;
  selectionDoubleClick(board: number, x: number, y: number, mods: number): string;
  selectionDragStart(board: number, x: number, y: number, mods: number): string;
  selectionAreaMove(board: number, x: number, y: number): string;
  selectionAreaEnd(board: number, x: number, y: number): string;
  selectionLasso(board: number, points: string, end: boolean): string;
  selectionCancel(board: number): string;
  selectionEnterGroup(board: number): string;
  selectionLeaveGroup(board: number): string;
  selectionSet(board: number, kiidsJson: string): string;
  selectionGet(board: number): string;
  selectionExpandConnection(board: number): string;
  selectionForAction(board: number, action: string, x: number, y: number): string;
  selectionCommand(board: number, command: string, x: number, y: number): string;
  selectionEndAction(board: number): string;
  selectionCandidates(board: number, x: number, y: number): string;
  selectionDeletable(board: number, json: string): string;
  schLoad(files: Record<string, Uint8Array>, root: string): number;
  schFree(sch: number): void;
  schSheets(sch: number): string;
  schFindSymbols(sch: number, refsJson: string): string;
  schNetSheets(sch: number, net: string): string;
  schViewerCreate(sch: number, width: number, height: number): number;
  schViewerCreateGpu(sch: number, width: number, height: number, canvasKey: number): number;
  schViewerGpuError(): string;
  schViewerSetGrid(viewer: number, nm: number): void;
  schViewerShowSheet(viewer: number, path: string): boolean;
  schViewerSheet(viewer: number): string;
  schViewerHighlightNet(viewer: number, net: string): string;
  schViewerHighlightChain(viewer: number, json: string): string;
  schCollabApply(sch: number, opsJson: string, capture: boolean): string;
  schCollabStateOf(sch: number, kiid: string): string;
  schCollabSave(sch: number): string;
  schListItems(sch: number, file: string, limit: number): string;
  schViewerShowDiff(viewer: number, before: number, json: string): string;
  fpLibLoad(json: string): number;
  fpLibError(): string;
  fpLibCompare(lib: number, other: number): string;
  fpLibComparePart(lib: number, other: number, name: string): string;
  fpLibFree(lib: number): void;
  fpLibSave(lib: number): string;
  fpLibApply(lib: number, opsJson: string, capture: boolean): string;
  fpLibStateOf(lib: number, kiid: string): string;
  fpLibFootprints(lib: number): string;
  fpLibEdit(lib: number, json: string): string;
  fpTextPreview(text: string): string;
  fpLibBoard(lib: number): number;
  fpLibShow(lib: number, kiid: string): boolean;
  fpPadTable(lib: number, json: string): string;
  fpPadsAlong(lib: number, json: string): string;
  fpRenumberPads(lib: number, json: string): string;
  fpEditPadShapes(lib: number, json: string): string;
  fpEditedPad(lib: number): string;
  fpProperties(lib: number, json: string): string;
  wksLoad(json: string): number;
  wksError(): string;
  wksFree(sheet: number): void;
  wksSave(sheet: number): string;
  wksApply(sheet: number, opsJson: string, capture: boolean): string;
  wksStateOf(sheet: number, kiid: string): string;
  wksEdit(sheet: number, json: string): string;
  wksDraw(sheet: number, json: string): string;
  wksChoices(): string;
  symLibLoad(json: string): number;
  symLibError(): string;
  symLibCompare(lib: number, other: number): string;
  symLibComparePart(lib: number, other: number, name: string, unit: number, bodyStyle: number): string;
  symLibFree(lib: number): void;
  symLibSave(lib: number): string;
  symLibApply(lib: number, opsJson: string, capture: boolean): string;
  symLibStateOf(lib: number, kiid: string): string;
  symLibSymbols(lib: number): string;
  symLibEdit(lib: number, json: string): string;
  symTool(lib: number, json: string): string;
  symPinTable(lib: number, json: string): string;
  symProperties(lib: number, json: string): string;
  symViewerCreate(lib: number, width: number, height: number): number;
  symViewerCreateGpu(lib: number, width: number, height: number, canvasKey: number): number;
  symViewerShow(viewer: number, kiid: string, unit: number, bodyStyle: number): boolean;
  symViewerShown(viewer: number): string;
  symViewerSetDisplay(viewer: number, json: string): void;
  schEditSetProps(sch: number, kiid: string, valuesJson: string): string;
  schSelectionConfigure(sch: number, json: string): string;
  schSelectionClick(sch: number, x: number, y: number, mods: number): string;
  schSelectionDisambiguate(sch: number, x: number, y: number, mods: number): string;
  schSelectionChoose(sch: number, json: string): string;
  schSelectionDoubleClick(sch: number, x: number, y: number, mods: number): string;
  schSelectionDragStart(sch: number, x: number, y: number, mods: number): string;
  schSelectionAreaMove(sch: number, x: number, y: number): string;
  schSelectionLasso(sch: number, points: string, end: boolean): string;
  schSelectionAreaEnd(sch: number, x: number, y: number): string;
  schSelectionCancel(sch: number): string;
  schSelectionSet(sch: number, kiidsJson: string): string;
  schSelectionGet(sch: number): string;
  schSelectionEnterGroup(sch: number): string;
  schSelectionLeaveGroup(sch: number): string;
  schMoveBegin(sch: number, kind: string, x: number, y: number): string;
  schMoveChoose(sch: number, kind: string, x: number, y: number, choice: string, more: boolean): string;
  schMoveTo(sch: number, x: number, y: number, snap: boolean): void;
  schMoveEnd(sch: number): string;
  schMoveCancel(sch: number): void;
  schEditRotate(sch: number, clockwise: boolean, x: number, y: number): string;
  schEditMirror(sch: number, vertical: boolean, x: number, y: number): string;
  schEditDeleteSelection(sch: number, x: number, y: number): string;
  schEditGroup(sch: number, action: string, kiidsJson: string, name: string): string;
  schImagePreview(sch: number, json: string): GraphicsPreview;
  schImageToOutlines(sch: number, json: string): string;
  schEditSwap(sch: number, kind: string, x: number, y: number): string;
  schEditToggleAttribute(sch: number, name: string, x: number, y: number): string;
  schCommand(sch: number, json: string): string;
  schSelectionActions(sch: number): string;
  schSelectionDeletable(sch: number, json: string): string;
  schEditSetPinAlt(sch: number, pinKiid: string, alt: string): string;
  schChangeSymbolsInfo(sch: number, json: string): string;
  schChangeSymbols(sch: number, json: string): string;
  schSetVariantSymbol(sch: number, json: string): string;
  schSymbolLinks(sch: number, libRoot: string): string;
  schEditSymbolLinks(sch: number, json: string): string;
  schLibraryParts(sch: number, json: string): string;
  schLinkParts(sch: number, json: string): string;
  schCompareSymbol(sch: number, kiid: string, libRoot: string): string;
  boardVariants(board: number): string;
  libFieldsTableOpen(kind: string, lib: number, requestJson: string): string;
  libFieldsTableView(kind: string, lib: number): string;
  libFieldsTableDo(kind: string, lib: number, actionsJson: string): string;
  libFieldsTableApply(kind: string, lib: number): string;
  libFieldsTableExport(kind: string, lib: number, formatJson: string): string;
  libFieldsTableClose(kind: string, lib: number): void;
  libFieldsPresets(kind: string, ownJson: string): string;
  libFieldsPresetSave(ownJson: string, changeJson: string): string;
  boardFieldsTableOpen(board: number, requestJson: string): string;
  boardFieldsTableView(board: number): string;
  boardFieldsTableDo(board: number, actionsJson: string): string;
  boardFieldsTableApply(board: number): string;
  boardFieldsTableExport(board: number, formatJson: string): string;
  boardFieldsTableClose(board: number): void;
  boardBomPresets(board: number): string;
  boardVariantEdit(board: number, json: string): string;
  boardSetCurrentVariant(board: number, name: string): string;
  schVariants(sch: number): string;
  schVariantEdit(sch: number, json: string): string;
  schSetCurrentVariant(sch: number, name: string): string;
  schSetup(sch: number): string;
  schSetupSet(sch: number, json: string): string;
  schEmbeddedFileAdd(sch: number, json: string): string;
  schEmbeddedFileData(sch: number, name: string): string;
  schNetChains(sch: number, json: string): string;
  schFind(sch: number, json: string): string;
  schReplace(sch: number, json: string): string;
  schReplaceAll(sch: number, json: string): string;
  schNetNavigatorNets(sch: number): string;
  schNetNavigatorNet(sch: number, net: string): string;
  schSheetRename(sch: number, json: string): string;
  schSheetSetPage(sch: number, json: string): string;
  schNetChainCreate(sch: number, json: string): string;
  schNetChainTake(sch: number): string;
  schNetChainEnd(sch: number, end: number): string;
  boardProjectPieces(board: number): string;
  boardProjectPieceSet(board: number, json: string): string;
  boardProjectPiecesSet(board: number, json: string): string;
  boardSetupRemovals(board: number, json: string): string;
  boardSetupStackup(board: number, json: string): string;
  boardEmbeddedFileAdd(board: number, json: string): string;
  boardEmbeddedFileData(board: number, name: string): string;
  boardProjectDir(board: number): string;
  boardPageSettings(board: number): string;
  boardPageApply(board: number, json: string): string;
  boardPagePreview(board: number, json: string): string;
  schPageSettings(sch: number, sheetPath: string): string;
  schPageApply(sch: number, json: string): string;
  schPagePreview(sch: number, json: string): string;
  drawingSheetFilesChanged(): void;
  schDrawTool(sch: number, tool: string): string;
  schDrawConfigure(sch: number, json: string): string;
  schDrawState(sch: number): string;
  schDrawBegin(sch: number, x: number, y: number, snap: boolean, props: string): string;
  schDrawMotion(sch: number, x: number, y: number, snap: boolean): void;
  schDrawClick(sch: number, x: number, y: number, snap: boolean, double: boolean): string;
  schDrawProps(sch: number, json: string): string;
  schDrawFinish(sch: number): string;
  schPointEvent(sch: number, json: string): string;
  schTableProperties(sch: number, json: string): string;
  schSetTableProperties(sch: number, json: string): string;
  schDrawUndoSegment(sch: number): string;
  schDrawPosture(sch: number): string;
  schDrawCancel(sch: number): string;
  schDrawTransform(sch: number, rotate: boolean, ccwOrVertical: boolean): string;
  schLibSymbolPreview(libPath: string, lib: string, name: string, unit: number, bodyStyle: number): string;
  schItemProperties(sch: number, kiid: string): string;
  schEditSetField(sch: number, kiid: string, json: string): string;
  schDrawSheetPlace(sch: number, json: string): string;
  schClipboardCopy(sch: number, x: number, y: number): string;
  schClipboardCut(sch: number, x: number, y: number): string;
  schClipboardPaste(sch: number, text: string, x: number, y: number, annotations: string): string;
  schGraphicsPlace(sch: number, text: string, x: number, y: number, byOrigin: boolean): string;
  schBlockText(sch: number, kiidsJson: string): string;
  schBlockPreview(sch: number, json: string): string;
  schBlockPlace(sch: number, json: string, x: number, y: number): string;
  schClipboardDuplicate(sch: number, x: number, y: number): string;
  schAnnotateDefaults(sch: number): string;
  schAnnotate(sch: number, json: string): string;
  schClearAnnotation(sch: number, json: string): string;
  schIncrementAnnotations(sch: number, json: string): string;
  schSheetPins(sch: number, path: string): string;
  schSheetPinsSync(sch: number, json: string): string;
  schErcLibraryNeeds(sch: number, symbolRoot: string, footprintRoot: string): string;
  schErcRun(sch: number, optsJson: string): string;
  schErcReport(sch: number): string;
  schErcShow(sch: number, json: string): string;
  schErcFindings(sch: number, json: string): string;
  schErcClear(sch: number): void;
  schErcExclude(sch: number, json: string): string;
}

/** The official libraries' folders in the virtual FS: /symlib/<lib>.kicad_symdir (KiCad 10's form) and
 *  /fplib/<lib>.pretty, each written when it's first used. */
const LIB_ROOT: Record<LibraryKind, string> = { symbol: "/symlib", footprint: "/fplib" };
/** Where a kind's official libraries are ("": it has none). */
const libRoot = (kind: TableKind) => (kind === "block" ? "" : LIB_ROOT[kind]);
const symlibs = new Map<string, number>();
const fplibs = new Map<string, number>();
/** The user's own library tables and libraries (libraries.ts), as core-harness/src/lib_tables.h looks for them. */
const USER_LIBS = "/userlibs";
/** The organization's of what is open here (lib_tables.h); the core looks for it once it has any. */
const ORG_LIBS = "/orglibs";
/** The same for a project whose schematic isn't open here (the library editor's page). */
const PROJECT_LIBS = "/projectlibs";
/** Footprints of the official libraries' info the core has (Assign Footprints), once loaded. */
let fpInfoCount: number | null = null;

/** The library a nickname means: the project's, the user's, or an official one. */
function findLib(kind: TableKind, nickname: string) {
  return JSON.parse(need().libFind(kind, sch, libRoot(kind), nickname)) as ResponseOf<"sharedcopper.libs.v1.Find">;
}

/** Its path in the core, for a command that reads it. */
function libPath(kind: TableKind, nickname: string) {
  const r = findLib(kind, nickname);
  if (!r.ok) throw new Error(r.error);
  return r.path!;
}

/** Library files into a folder of the virtual FS; a folder the removed ones leave empty goes too (an empty one would
 *  still be a library). */
function putFiles(root: string, files: Record<string, ArrayBuffer>, remove: string[]) {
  const { FS } = need();
  const dirOf = (p: string) => p.slice(0, p.lastIndexOf("/"));
  for (const [path, data] of Object.entries(files)) {
    FS.mkdirTree(dirOf(`${root}/${path}`));
    FS.writeFile(`${root}/${path}`, new Uint8Array(data));
  }
  for (const path of remove) {
    const full = `${root}/${path}`;
    if (!FS.analyzePath(full).exists) continue;
    FS.unlink(full);
    for (let d = dirOf(full); d.length > root.length && FS.readdir(d).length === 2; d = dirOf(d)) FS.rmdir(d);
  }
}

/** The files of schematic @a s's project as it has them now, by path, without its sheets. */
function projectFilesOf(s: number) {
  const { FS, schProjectDir } = need();
  const files: Record<string, Uint8Array> = {};
  const root = schProjectDir(s);
  const read = (dir: string) => {
    for (const name of FS.readdir(dir)) {
      if (name === "." || name === "..") continue;
      const path = `${dir}/${name}`;
      if (FS.isDir(FS.stat(path).mode)) read(path);
      else if (!name.endsWith(".kicad_sch")) files[path.slice(root.length + 1)] = FS.readFile(path);
    }
  };
  read(root);
  return files;
}

let core: KiCadCore | null = null;
let board = 0;
/** The point editor shows handles on the board (point_edit.h). */
let pointEditShown = false;
/** The board the board surface draws: the live one, or a version from its history (B1). */
let boardShown = 0;
/** The open schematic (a project's sheet hierarchy), drawn on the "sch" surface. */
let sch = 0;
let schRoot = "";
/** What that surface draws: the live one, or a version from its history (0: nothing yet). */
let schShown = 0;
/** The open symbol library, one symbol of which the "symbol" surface draws. */
let symLib = 0;
/** The open drawing sheet's document (the drawing sheet editor). */
let sheetDoc = 0;
/** The open footprint library; `board` is then its board, with the footprint shown. */
let fpLib = 0;

interface SurfaceState extends CanvasState {
  /** What the UI set on the viewer, replayed when it attaches a new canvas for the same document. */
  state: {
    layers: Map<number, boolean>;
    preview: number;
    /** Board: the nets highlighted (viewerHighlightNet()'s request). */
    lit?: string;
    /** The theme by the name that the core has for it. */
    options: Omit<ViewerOptions, "theme"> & { theme?: string };
    /** Schematic: the sheet shown, the highlighted net or net chain (schViewerHighlightChain()'s request), and the selected symbols. */
    sheet?: string;
    /** The schematic's grid, nm. */
    schGrid?: number;
    schNet?: string;
    schChain?: string;
    selected?: string[];
    /** The history's visual diff on the document shown (ShowDiff), for a new viewer of the same one. */
    diff?: { shown: number; before: number; json: string };
    /** The board's geometric constraint tool is up. */
    constraints?: boolean;
    /** The board's grid (SetGrid). */
    grid?: GridSettings;
    /** Symbol editor: the symbol shown, and its View menu. */
    symbol?: LibSymbolShown;
    display?: LibSymbolDisplay;
    /** Symbol editor: its tools' settings. */
    tools?: { op: "configure" };
  };
}

function newSurface(id: Surface): SurfaceState {
  return {
    ...newCanvas(id),
    state: { layers: new Map(), preview: -1, options: {} },
  };
}

const surfaces: Record<Surface, SurfaceState> = { board: newSurface("board"), sch: newSurface("sch"), symbol: newSurface("symbol") };
const surfaceOf = (p: OnSurface | undefined) => surfaces[p?.surface ?? "board"];
const SURFACE_NAME: Record<Surface, string> = { board: "board", sch: "schematic", symbol: "symbol" };

/** The surface's viewer is gone (its document closed): forget its canvas and what was set on it. */
function resetSurface(s: SurfaceState) {
  frames.forget(s);
  surfaces[s.id] = newSurface(s.id);
}

function need(): KiCadCore {
  if (!core) throw new Error("core not initialised");
  return core;
}

function needViewer(s: SurfaceState = surfaces.board): number {
  if (!s.viewer) throw new Error(`no ${SURFACE_NAME[s.id]} viewer attached`);
  return s.viewer;
}

function emit<T extends keyof Events>(type: T, payload: Events[T], transfer: Transferable[] = []) {
  self.postMessage({ id: 0, type, payload } satisfies Envelope, transfer);
}

const frames = new Frames<SurfaceState>(() => core, () => Object.values(surfaces), emit);
const scheduleFrame = (s: SurfaceState, force = false) => frames.schedule(s, force);

function needBoard(): number {
  if (!board) throw new Error("no board open");
  return board;
}

/** Model files, where the core looks for them. */
function writeModels(files: Record<string, ArrayBuffer>) {
  const { FS } = need();
  for (const [path, data] of Object.entries(files)) {
    FS.mkdirTree(path.slice(0, path.lastIndexOf("/")));
    FS.writeFile(path, new Uint8Array(data));
  }
}

function needSch(): number {
  if (!sch) throw new Error("no schematic open");
  return sch;
}

/** The schematic on the canvas: the live one, or a version of it. */
const shownSch = () => schShown || needSch();

function needSymLib(): number {
  if (!symLib) throw new Error("no symbol library open");
  return symLib;
}

/** Run an edit in the core and redraw: edits move items in the view through the commit. */
function edit<T>(fn: (c: KiCadCore, b: number) => string): T {
  const r = JSON.parse(fn(need(), needBoard())) as T;
  scheduleFrame(surfaces.board);
  // The schematic draws the decoupling links the board resolves (the core marks it after a commit)
  if (surfaces.sch.viewer) scheduleFrame(surfaces.sch);
  return r;
}

/** The drag just begun follows a pointer; one that can't is given up. */
function aimDrag(aim: DragAim) {
  const r = edit<ResponseOf<"sharedcopper.edit.v1.DragBegin">>((c, b) => c.editDragAim(b, JSON.stringify(aim)));
  if (!r.ok) need().editDragCancel(needBoard());
  return r;
}

/** What was just placed at (x, y) follows the pointer by that point. */
function placedDrag<T extends { ok: boolean }>(placed: T, x: number, y: number): T {
  return placed.ok ? { ...placed, ...aimDrag({ x, y, origin: [x, y] }) } : placed;
}

/** A step of the 3D models dialog that changes nothing. */
function footprintModels<T>(step: { op: "get" | "file"; kiid: string; name?: string }): T {
  const r = JSON.parse(need().boardFootprintModels(needBoard(), JSON.stringify(step))) as T & { ok: boolean; error?: string };
  if (!r.ok) throw new Error(r.error);
  return r;
}

/** A project's schematic and board are both open: the schematic's decoupling links use the board's. */
function attachDecoupling() {
  if (sch) need().projectDecouplingAttach(sch, board);
}

/** A schematic edit: the core shows the sheet again after a commit, the canvas draws it. */
function schEdit<T>(fn: (c: KiCadCore, s: number) => string): T {
  const r = JSON.parse(fn(need(), needSch())) as T;
  if (surfaces.sch.viewer) scheduleFrame(surfaces.sch, true);
  return r;
}

/** A symbol library edit: the core shows the symbol again after it (or nothing, if it's gone), the canvas draws it. */
function symEdit<T>(fn: (c: KiCadCore, lib: number) => string): T {
  const r = JSON.parse(fn(need(), needSymLib())) as T;
  if (surfaces.symbol.viewer) {
    surfaces.symbol.state.symbol = JSON.parse(need().symViewerShown(surfaces.symbol.viewer)) as LibSymbolShown;
    scheduleFrame(surfaces.symbol, true);
  }
  return r;
}

/** A library's canvas is gone with it. What the page set on it stays for the next one (the library browser goes from one
 *  to another), and camera ops go on counting from where they were. */
function closeLibrarySurface(s: SurfaceState) {
  const { layers, options, grid, display, tools } = s.state;
  resetSurface(s);
  const now = surfaces[s.id];
  now.lastSeq = s.lastSeq;
  now.state = { ...now.state, layers, options, grid, display, tools };
}

function needSheetDoc(): number {
  if (!sheetDoc) throw new Error("no drawing sheet open");
  return sheetDoc;
}

/** The copy the open library is compared with (libcompare.v1): of the same kind, closed with it. */
let compared = 0;

function closeCompared() {
  if (!compared) return;
  if (symLib) need().symLibFree(compared);
  else need().fpLibFree(compared);
  compared = 0;
}

function compareLibrary(): LibraryComparison {
  if (!compared) throw new Error("nothing to compare with");
  const c = need();
  return JSON.parse(symLib ? c.symLibCompare(symLib, compared) : c.fpLibCompare(needFpLib(), compared)) as LibraryComparison;
}

function closeSymLib() {
  if (!symLib) return;
  closeCompared();
  need().symLibFree(symLib); // frees its viewer too
  closeLibrarySurface(surfaces.symbol);
  symLib = 0;
}

function needFpLib(): number {
  if (!fpLib) throw new Error("no footprint library open");
  return fpLib;
}

/** A footprint library edit: the core puts the footprint shown on its board again after it, the canvas draws it. */
function fpEdit<T>(fn: (c: KiCadCore, lib: number) => string): T {
  const r = JSON.parse(fn(need(), needFpLib())) as T;
  if (surfaces.board.viewer) scheduleFrame(surfaces.board, true);
  return r;
}

const libOf = (kind: LibraryPartKind) => (kind === "symbol" ? needSymLib() : needFpLib());

function closeFpLib() {
  if (!fpLib) return;
  closeCompared();
  need().fpLibFree(fpLib); // frees its board and viewer too
  closeLibrarySurface(surfaces.board);
  fpLib = board = 0;
}

function setGrid(c: KiCadCore, viewer: number, { size, origin, snap, visible, overrides = {} }: GridSettings) {
  c.viewerSetGrid(viewer, size[0], size[1], origin[0], origin[1], snap, visible);
  c.viewerSetGridOverrides(JSON.stringify(overrides));
}

/** The core's viewer of what a surface draws; with a canvas's key (WebGPU's), 0 when it can't. */
function createViewer(c: KiCadCore, s: SurfaceState, doc: number, width: number, height: number, key?: number) {
  switch (s.id) {
    case "board":
      return key ? c.viewerCreateGpu(doc, width, height, key) : c.viewerCreate(doc, width, height);
    case "sch":
      return key ? c.schViewerCreateGpu(doc, width, height, key) : c.schViewerCreate(doc, width, height);
    case "symbol":
      return key ? c.symViewerCreateGpu(doc, width, height, key) : c.symViewerCreate(doc, width, height);
  }
}

function camera(s: SurfaceState = surfaces.board): Camera {
  needViewer(s);
  return frames.camera(s);
}

function layers(s: SurfaceState = surfaces.board): LayerInfo[] {
  return JSON.parse(need().viewerLayers(needViewer(s))) as LayerInfo[];
}

/** Re-apply what the UI set on the surface's previous viewer, and its camera. */
function restoreViewer(c: KiCadCore, s: SurfaceState, previous: Camera | null, width: number, height: number) {
  const st = s.state;
  if (Object.keys(st.options).length) c.viewerConfigure(s.viewer, JSON.stringify(st.options));
  for (const [layer, visible] of st.layers) c.viewerSetLayerVisible(s.viewer, layer, visible);
  if (st.preview >= 0) c.viewerPreviewLayer(s.viewer, st.preview);
  if (s.id === "board" && st.lit) c.viewerHighlightNet(s.viewer, st.lit);
  if (st.diff) {
    if (st.diff.shown === (s.id === "sch" ? shownSch() : boardShown)) drawDiff(s, st.diff.before, st.diff.json);
    else delete st.diff;
  }
  if (previous) {
    const nmpp = previous.nmPerPixel;
    c.viewerSetViewport(s.viewer, previous.centerX - (width / 2) * nmpp, previous.centerY - (height / 2) * nmpp, nmpp);
  }
}

/** The changes from @a before to what @a s shows, drawn on it (before 0: none). */
function drawDiff(s: SurfaceState, before: number, json: string) {
  const c = need();
  const r = JSON.parse(s.id === "sch" ? c.schViewerShowDiff(needViewer(s), before, json) : c.viewerShowDiff(needViewer(s), before, json)) as {
    ok: boolean;
    error?: string;
    shapes?: number;
    bbox?: [number, number, number, number];
  };
  if (!r.ok) throw new Error(`ShowDiff: ${r.error}`);
  return r;
}

/** Document @a handle is about to close: a diff drawn from it goes with it. */
function dropDiffFrom(s: SurfaceState, handle: number) {
  if (s.state.diff?.before !== handle) return;
  delete s.state.diff;
  if (!s.viewer) return;
  drawDiff(s, 0, "");
  scheduleFrame(s, true);
}

/** The project's drawing sheets (.kicad_wks) by path. Each open board has them in its folder too, as in KiCad, where the
 *  board and the schematic have one folder. */
const drawingSheets = new Map<string, ArrayBuffer>();
/** The open board, and older versions of it (History). */
const openBoards = new Set<number>();

/** The project's files changed: its drawing sheets into the boards' folders, and drawn. */
function takeDrawingSheets(files: Record<string, ArrayBuffer>, remove: string[]) {
  const changed = Object.fromEntries(Object.entries(files).filter(([path]) => isDrawingSheet(path)));
  const gone = remove.filter((path) => drawingSheets.delete(path));
  if (!Object.keys(changed).length && !gone.length) return;
  for (const [path, data] of Object.entries(changed)) drawingSheets.set(path, data);
  for (const b of openBoards) putFiles(need().boardProjectDir(b), changed, gone);
  need().drawingSheetFilesChanged();
  for (const s of [surfaces.board, surfaces.sch]) if (s.viewer) scheduleFrame(s, true);
}

/** A board's Board Setup (the core's board pieces: core-harness/src/collab.h BoardProjectPieces). */
function boardSetupOf(b: number): BoardSetup {
  const r = JSON.parse(need().boardProjectPieces(b)) as Omit<BoardSetup, "pages"> & { pieces?: BoardSetup["pages"] };
  return { ok: r.ok, error: r.error, pages: r.pieces ?? ({} as BoardSetup["pages"]), defaults: r.defaults ?? {}, severities: r.severities, choices: r.choices };
}

/** A board was loaded: the project's drawing sheets beside it, before anything draws it. */
function boardOpened(b: number) {
  openBoards.add(b);
  if (!drawingSheets.size) return;
  putFiles(need().boardProjectDir(b), Object.fromEntries(drawingSheets), []);
  need().drawingSheetFilesChanged();
}

/** (The Gerber viewer's are its own Worker's) */
const handlers: { [T in Exclude<RequestType, keyof GerberRequests>]: (p: RequestOf<T>) => Promise<ResponseOf<T>> | ResponseOf<T> } = {
  async "sharedcopper.core.v1.Init"({ coreUrl, wasmUrl, fontsUrl, threads, loseGpuAt }) {
    let t = performance.now();
    const wasm = wasmUrl ? fetchWasm(wasmUrl, (p) => emit("sharedcopper.core.v1.LoadProgress", p)) : null;
    const mod = (await import(/* @vite-ignore */ coreUrl)) as { default: (arg?: object) => Promise<KiCadCore> };
    // The pinned fonts' files come only when a text first uses one (fonts.ts)
    const [c, fontIndex] = await Promise.all([
      // (A failed download never settles the module's own promise)
      Promise.race([mod.default({ ...(fontsUrl ? fontFetcher(fontsUrl) : {}), ...moduleMemory(CORE_MB), ...wasm?.options }), ...(wasm ? [wasm.failed] : [])]),
      fontsUrl ? fetchFontIndex(fontsUrl) : null,
    ]);
    withSpokenErrors(c);
    const moduleMs = performance.now() - t;

    // Same pinned configuration as the M0 comparisons: no global libraries, a thread cap.
    const cfg = "/home/web_user/.config/kicad";
    for (const dir of [cfg, `${cfg}/10.99`]) {
      c.FS.mkdirTree(dir);
      c.FS.writeFile(`${dir}/kicad_advanced`, `MaximumThreads=${threads ?? 8}\n`);
      c.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
      c.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
    }
    const fonts = fontIndex === null ? 0 : installFontIndex(c, fontIndex);

    t = performance.now();
    // KiCad's render loop reads it at its first present
    if (loseGpuAt) c.setEnv("KICAD_RHI_LOSE_DEVICE", String(loseGpuAt));
    c.FS.mkdirTree(USER_LIBS);
    c.setEnv("SHAREDCOPPER_USER_LIBS", USER_LIBS);
    c.setEnv("SHAREDCOPPER_PROJECT_LIBS", PROJECT_LIBS);
    c.init("{}");
    core = c;
    return {
      version: c.version(),
      moduleMs,
      initMs: performance.now() - t,
      fonts,
      crossOriginIsolated: self.crossOriginIsolated,
    };
  },

  "sharedcopper.board.v1.Open"({ name, pcb, pro }) {
    const c = need();
    const t = performance.now();
    const stem = name.replace(/\.kicad_pcb$/, "").replace(/[^A-Za-z0-9._ -]/g, "_") || "board";
    board = c.loadBoardNamed(new Uint8Array(pcb), pro ? new Uint8Array(pro) : null, stem);
    boardOpened(board);
    attachDecoupling();
    return { board, loadMs: performance.now() - t, stats: JSON.parse(c.stats(board)) as BoardStats };
  },

  "sharedcopper.board.v1.Close"({ board: b }) {
    const c = need();
    c.editDragCancel(b);
    c.routerCancel(b);
    c.routerDragCancel(b);
    c.freeBoard(b); // frees its viewers too
    openBoards.delete(b);
    resetSurface(surfaces.board);
    if (b === board) board = 0;
    attachDecoupling();
    return {};
  },

  "sharedcopper.board.v1.OpenVersion"({ name, pcb, pro }) {
    const c = need();
    const t = performance.now();
    const stem = name.replace(/\.kicad_pcb$/, "").replace(/[^A-Za-z0-9._ -]/g, "_") || "board";
    const b = c.loadBoardNamed(new Uint8Array(pcb), pro ? new Uint8Array(pro) : null, stem);
    boardOpened(b);
    return { board: b, loadMs: performance.now() - t };
  },

  "sharedcopper.board.v1.CloseVersion"({ board: b }) {
    // Never the live board, nor the one the canvas draws: the page shows the live board again first
    if (b === board) throw new Error("CloseVersion: that is the live board");
    if (surfaces.board.viewer && b === boardShown) throw new Error("CloseVersion: the canvas still shows that board");
    dropDiffFrom(surfaces.board, b);
    need().freeBoard(b);
    openBoards.delete(b);
    return {};
  },

  "sharedcopper.board.v1.Save"({ board: b }) {
    const data = need().collabSave(b || needBoard());
    return { data: data.slice().buffer };
  },

  "sharedcopper.board.v1.Origins"() {
    return JSON.parse(need().boardOrigins(needBoard()));
  },
  "sharedcopper.board.v1.List"({ class: cls, limit }) {
    return { items: JSON.parse(need().listItems(needBoard(), cls, limit ?? 0)) };
  },

  "sharedcopper.collab.v1.Apply"({ ops, capture }) {
    return edit((c, b) => c.collabApply(b, JSON.stringify(ops), capture));
  },

  "sharedcopper.collab.v1.Redo"({ ops }) {
    return edit((c, b) => c.collabRedo(b, JSON.stringify(ops)));
  },

  "sharedcopper.plugin.v1.Request"({ document, request, ask }) {
    const board = document === "board";
    const { response, result } = board ? need().boardPluginRequest(needBoard(), request, JSON.stringify(ask)) : need().schPluginRequest(needSch(), request, JSON.stringify(ask));
    const r = JSON.parse(result) as Omit<PluginAnswer, "ok" | "response">;
    if (r.error) throw new Error(r.error);
    // (Within a commit, a read makes what it holds, and takes it back)
    if (r.ops.length || r.open || r.held !== undefined) {
      if (board) scheduleFrame(surfaces.board);
      if (surfaces.sch.viewer) scheduleFrame(surfaces.sch, !board);
    }
    return { ...r, ok: true, response };
  },
  "sharedcopper.sim.v1.Model"({ options, files }) {
    writeModels(files);
    const r = JSON.parse(need().schSimulationModel(needSch(), JSON.stringify(options))) as ResponseOf<"sharedcopper.sim.v1.Model"> & { error?: string };
    if (r.error) throw new Error(r.error);
    return r;
  },
  "sharedcopper.sim.v1.Circuit"({ options, files }) {
    writeModels(files);
    return JSON.parse(need().schSimulationCircuit(needSch(), JSON.stringify(options))) as ResponseOf<"sharedcopper.sim.v1.Circuit">;
  },
  "sharedcopper.plugin.v1.Take"({ client }) {
    const r = JSON.parse(need().boardPluginTake(needBoard(), client)) as ResponseOf<"sharedcopper.plugin.v1.Take"> & { error?: string };
    if (r.error) throw new Error(r.error);
    return r;
  },
  "sharedcopper.plugin.v1.Forget"({ client }) {
    need().pluginForget(client);
    return {};
  },
  async "sharedcopper.collab.v1.StatesOf"({ of, kiids }) {
    const states = [];
    for (const kiid of kiids) states.push(await handlers[of]({ kiid }));
    return { states };
  },
  "sharedcopper.collab.v1.StateOf"({ kiid }) {
    const r = JSON.parse(need().collabStateOf(needBoard(), kiid)) as { state: string; rounded?: true } | null;
    return { state: r ? r.state : null, rounded: r?.rounded };
  },

  "sharedcopper.schcollab.v1.Apply"({ ops, capture }) {
    return schEdit((c, s) => c.schCollabApply(s, JSON.stringify(ops), capture));
  },

  "sharedcopper.schcollab.v1.StateOf"({ kiid }) {
    const r = JSON.parse(need().schCollabStateOf(needSch(), kiid)) as { state: string; parent: string } | null;
    return r ? { state: r.state, parent: r.parent } : { state: null };
  },

  "sharedcopper.schcollab.v1.Save"() {
    return { files: JSON.parse(need().schCollabSave(needSch())) as Record<string, string> };
  },

  "sharedcopper.schcollab.v1.List"({ file, limit }) {
    return { items: JSON.parse(need().schListItems(needSch(), file ?? "", limit ?? 0)) };
  },

  "sharedcopper.symlibdoc.v1.Open"(p) {
    const c = need();
    closeSymLib();
    const t = performance.now();
    symLib = c.symLibLoad("save" in p ? p.save : JSON.stringify(p));
    if (!symLib) throw new Error(c.symLibError());
    return { symbols: JSON.parse(c.symLibSymbols(symLib)) as LibSymbolRow[], loadMs: performance.now() - t };
  },
  "sharedcopper.libcompare.v1.Open"(p) {
    const c = need();
    closeCompared();
    const lib = symLib || needFpLib();
    compared = lib === symLib ? c.symLibLoad(JSON.stringify(p)) : c.fpLibLoad(JSON.stringify(p));
    if (!compared) throw new Error(symLib ? c.symLibError() : c.fpLibError());
    return compareLibrary();
  },
  "sharedcopper.libcompare.v1.Again"() {
    return compareLibrary();
  },
  "sharedcopper.libcompare.v1.Part"({ name, unit, bodyStyle }) {
    if (!compared) throw new Error("nothing to compare with");
    const c = need();
    return JSON.parse(symLib ? c.symLibComparePart(symLib, compared, name, unit, bodyStyle) : c.fpLibComparePart(needFpLib(), compared, name)) as LibraryPartPictures;
  },
  "sharedcopper.libcompare.v1.Close"() {
    closeCompared();
    return {};
  },
  "sharedcopper.libdoc.v1.Picture"({ name, unit, bodyStyle }) {
    // (Beside itself: the same drawing as Compare with File's)
    const c = need(), lib = symLib || needFpLib();
    const sides = JSON.parse(lib === symLib ? c.symLibComparePart(lib, lib, name, unit, bodyStyle) : c.fpLibComparePart(lib, lib, name)) as LibraryPartPictures;
    return { picture: sides.here };
  },
  "sharedcopper.symlibdoc.v1.Close"() {
    closeSymLib();
    return {};
  },
  "sharedcopper.symlibdoc.v1.Apply"({ ops, capture }) {
    return symEdit((c, l) => c.symLibApply(l, JSON.stringify(ops), capture));
  },
  "sharedcopper.symlibdoc.v1.StateOf"({ kiid }) {
    const r = JSON.parse(need().symLibStateOf(needSymLib(), kiid)) as { state: string; parent: string } | null;
    return r ? { state: r.state, parent: r.parent } : { state: null };
  },
  "sharedcopper.symlibdoc.v1.Save"() {
    return { save: need().symLibSave(needSymLib()) };
  },
  "sharedcopper.symlibdoc.v1.Symbols"() {
    return { symbols: JSON.parse(need().symLibSymbols(needSymLib())) as LibSymbolRow[] };
  },
  "sharedcopper.symlibdoc.v1.Edit"(request) {
    return symEdit((c, l) => c.symLibEdit(l, JSON.stringify(request)));
  },
  "sharedcopper.symlibdoc.v1.Show"({ kiid, unit, bodyStyle }) {
    const c = need();
    const s = surfaces.symbol;
    if (!c.symViewerShow(needViewer(s), kiid, unit, bodyStyle)) throw new Error(`no symbol ${kiid}`);
    const shown = JSON.parse(c.symViewerShown(s.viewer)) as LibSymbolShown;
    s.state.symbol = shown;
    scheduleFrame(s, true);
    return { shown };
  },
  "sharedcopper.symlibdoc.v1.SetDisplay"(display) {
    const s = surfaces.symbol;
    s.state.display = { ...s.state.display, ...display };
    need().symViewerSetDisplay(needViewer(s), JSON.stringify(display));
    scheduleFrame(s, true);
    return {};
  },

  "sharedcopper.sheetdoc.v1.Open"(p) {
    const c = need();
    if (sheetDoc) c.wksFree(sheetDoc);
    sheetDoc = c.wksLoad("save" in p ? p.save : JSON.stringify(p));
    if (!sheetDoc) throw new Error(c.wksError());
    return {};
  },
  "sharedcopper.sheetdoc.v1.Apply"({ ops, capture }) {
    return JSON.parse(need().wksApply(needSheetDoc(), JSON.stringify(ops), capture));
  },
  "sharedcopper.sheetdoc.v1.StateOf"({ kiid }) {
    const r = JSON.parse(need().wksStateOf(needSheetDoc(), kiid)) as { state: string; parent: string } | null;
    return r ? { state: r.state, parent: r.parent } : { state: null };
  },
  "sharedcopper.sheetdoc.v1.Save"() {
    return { save: need().wksSave(needSheetDoc()) };
  },
  "sharedcopper.sheetdoc.v1.Edit"(edit) {
    return JSON.parse(need().wksEdit(needSheetDoc(), JSON.stringify(edit)));
  },
  "sharedcopper.sheetdoc.v1.Copy"({ kiids }) {
    const r = JSON.parse(need().wksEdit(needSheetDoc(), JSON.stringify({ op: "copy", kiids }))) as { ok: boolean; error?: string; text?: string };
    if (!r.ok || !r.text) throw new Error(r.error ?? "nothing to copy");
    return { text: r.text };
  },
  "sharedcopper.sheetdoc.v1.Read"({ text }) {
    return JSON.parse(need().wksEdit(needSheetDoc(), JSON.stringify({ op: "read", text })));
  },
  "sharedcopper.sheetdoc.v1.Draw"(request) {
    return JSON.parse(need().wksDraw(needSheetDoc(), JSON.stringify(request)));
  },
  "sharedcopper.sheetdoc.v1.Choices"() {
    return JSON.parse(need().wksChoices());
  },

  "sharedcopper.fplibdoc.v1.Open"(p) {
    const c = need();
    closeFpLib();
    if (board) throw new Error("a board is open");
    const t = performance.now();
    fpLib = c.fpLibLoad("save" in p ? p.save : JSON.stringify(p));
    if (!fpLib) throw new Error(c.fpLibError());
    board = c.fpLibBoard(fpLib);
    return { footprints: JSON.parse(c.fpLibFootprints(fpLib)) as LibFootprintRow[], board, loadMs: performance.now() - t };
  },
  "sharedcopper.fplibdoc.v1.Close"() {
    closeFpLib();
    return {};
  },
  "sharedcopper.fplibdoc.v1.Apply"({ ops, capture }) {
    return fpEdit((c, l) => c.fpLibApply(l, JSON.stringify(ops), capture));
  },
  "sharedcopper.fplibdoc.v1.StateOf"({ kiid }) {
    const r = JSON.parse(need().fpLibStateOf(needFpLib(), kiid)) as { state: string; parent: string; files?: Record<string, string> } | null;
    return r ? { state: r.state, parent: r.parent, ...(r.files ? { files: r.files } : {}) } : { state: null };
  },
  "sharedcopper.fplibdoc.v1.Save"() {
    return { save: need().fpLibSave(needFpLib()) };
  },
  "sharedcopper.fplibdoc.v1.Footprints"() {
    return { footprints: JSON.parse(need().fpLibFootprints(needFpLib())) as LibFootprintRow[] };
  },
  "sharedcopper.fplibdoc.v1.Edit"(request) {
    return fpEdit((c, l) => c.fpLibEdit(l, JSON.stringify(request)));
  },
  "sharedcopper.fplibdoc.v1.TextPreview"({ text }) {
    return { preview: JSON.parse(need().fpTextPreview(text)) as TextPreview };
  },
  "sharedcopper.fplibdoc.v1.Show"({ kiid }) {
    const c = need();
    const s = surfaces.board;
    if (!c.fpLibShow(needFpLib(), kiid)) throw new Error(`no footprint ${kiid}`);
    if (kiid) c.viewerZoomFit(needViewer(s));
    scheduleFrame(s, true);
    return {};
  },
  "sharedcopper.fplibdoc.v1.PadTable"(step) {
    return fpEdit((c, l) => c.fpPadTable(l, JSON.stringify(step)));
  },
  "sharedcopper.fplibdoc.v1.PadsAlong"(line) {
    return JSON.parse(need().fpPadsAlong(needFpLib(), JSON.stringify(line)));
  },
  "sharedcopper.fplibdoc.v1.RenumberPads"({ numbers }) {
    return fpEdit((c, l) => c.fpRenumberPads(l, JSON.stringify(numbers)));
  },
  "sharedcopper.fplibdoc.v1.EditPad"(req) {
    return fpEdit((c, l) => c.fpEditPadShapes(l, JSON.stringify(req)));
  },
  "sharedcopper.fplibdoc.v1.EditedPad"() {
    return { pad: need().fpEditedPad(needFpLib()) };
  },
  "sharedcopper.fplibdoc.v1.Properties"(step) {
    return fpEdit((c, l) => c.fpProperties(l, JSON.stringify(step)));
  },

  "sharedcopper.symtool.v1.Event"(event) {
    const s = surfaces.symbol;
    if (event.op === "configure") s.state.tools = { ...s.state.tools, ...event };
    const r = JSON.parse(need().symTool(needSymLib(), JSON.stringify(event))) as SymToolReply;
    scheduleFrame(s, true);
    return r;
  },
  "sharedcopper.symtool.v1.Edit"(event) {
    const r = symEdit<SymToolReply & EditResult>((c, l) => c.symTool(l, JSON.stringify(event)));
    return { ...r, ops: r.ops ?? [] };
  },
  "sharedcopper.symtool.v1.PinTable"(step) {
    return symEdit((c, l) => c.symPinTable(l, JSON.stringify(step)));
  },
  "sharedcopper.symlibdoc.v1.Properties"(step) {
    return symEdit((c, l) => c.symProperties(l, JSON.stringify(step)));
  },

  "sharedcopper.schedit.v1.SetProps"({ kiid, values }) {
    return schEdit((c, s) => c.schEditSetProps(s, kiid, JSON.stringify(values)));
  },

  "sharedcopper.schselect.v1.Configure"(settings) {
    return schEdit((c, s) => c.schSelectionConfigure(s, JSON.stringify(settings)));
  },
  "sharedcopper.schselect.v1.Click"({ x, y, mods }) {
    return schEdit((c, s) => c.schSelectionClick(s, x, y, mods));
  },
  "sharedcopper.schselect.v1.Disambiguate"({ x, y, mods }) {
    return schEdit((c, s) => c.schSelectionDisambiguate(s, x, y, mods));
  },
  "sharedcopper.schselect.v1.Choose"(choice) {
    return schEdit((c, s) => c.schSelectionChoose(s, JSON.stringify(choice)));
  },
  "sharedcopper.schselect.v1.DoubleClick"({ x, y, mods }) {
    return schEdit((c, s) => c.schSelectionDoubleClick(s, x, y, mods));
  },
  "sharedcopper.schselect.v1.DragStart"({ x, y, mods }) {
    return schEdit((c, s) => c.schSelectionDragStart(s, x, y, mods));
  },
  "sharedcopper.schselect.v1.AreaMove"({ x, y }) {
    return schEdit((c, s) => c.schSelectionAreaMove(s, x, y));
  },
  "sharedcopper.schselect.v1.AreaEnd"({ x, y }) {
    return schEdit((c, s) => c.schSelectionAreaEnd(s, x, y));
  },
  "sharedcopper.schselect.v1.Lasso"({ points, end }) {
    return schEdit((c, s) => c.schSelectionLasso(s, JSON.stringify(points), end));
  },
  "sharedcopper.schselect.v1.Cancel"() {
    return schEdit((c, s) => c.schSelectionCancel(s));
  },
  "sharedcopper.schselect.v1.Set"({ kiids }) {
    return schEdit((c, s) => c.schSelectionSet(s, JSON.stringify(kiids)));
  },
  "sharedcopper.schselect.v1.Get"() {
    return schEdit((c, s) => c.schSelectionGet(s));
  },
  "sharedcopper.schselect.v1.EnterGroup"() {
    return schEdit((c, s) => c.schSelectionEnterGroup(s));
  },
  "sharedcopper.schselect.v1.LeaveGroup"() {
    return schEdit((c, s) => c.schSelectionLeaveGroup(s));
  },
  "sharedcopper.schedit.v1.MoveBegin"({ kind, x, y, choice, more }) {
    return schEdit((c, s) =>
      choice === undefined ? c.schMoveBegin(s, kind, x, y) : c.schMoveChoose(s, kind, x, y, choice, !!more),
    );
  },
  "sharedcopper.schedit.v1.MoveEnd"() {
    return schEdit((c, s) => c.schMoveEnd(s));
  },
  "sharedcopper.schedit.v1.MoveCancel"() {
    need().schMoveCancel(needSch());
    if (surfaces.sch.viewer) scheduleFrame(surfaces.sch, true);
    return {};
  },
  "sharedcopper.schedit.v1.Rotate"({ clockwise, x, y }) {
    return schEdit((c, s) => c.schEditRotate(s, clockwise, x, y));
  },
  "sharedcopper.schedit.v1.Mirror"({ vertical, x, y }) {
    return schEdit((c, s) => c.schEditMirror(s, vertical, x, y));
  },
  "sharedcopper.schedit.v1.Delete"({ x, y }) {
    return schEdit((c, s) => c.schEditDeleteSelection(s, x, y));
  },
  "sharedcopper.schedit.v1.Group"({ action, kiids, name }) {
    return schEdit((c, s) => c.schEditGroup(s, action, JSON.stringify(kiids), name ?? ""));
  },
  "sharedcopper.schedit.v1.ImagePreview"(request) {
    return need().schImagePreview(needSch(), JSON.stringify(request));
  },
  "sharedcopper.schedit.v1.ImageToOutlines"(request) {
    return schEdit((c, s) => c.schImageToOutlines(s, JSON.stringify(request)));
  },
  "sharedcopper.schedit.v1.Swap"({ kind, x, y }) {
    return schEdit((c, s) => c.schEditSwap(s, kind, x, y));
  },
  "sharedcopper.schedit.v1.ToggleAttribute"({ name, x, y }) {
    return schEdit((c, s) => c.schEditToggleAttribute(s, name, x, y));
  },
  "sharedcopper.schedit.v1.Command"(request) {
    return schEdit((c, s) => c.schCommand(s, JSON.stringify(request)));
  },
  "sharedcopper.schselect.v1.Deletable"(at) {
    return schEdit((c, s) => c.schSelectionDeletable(s, JSON.stringify(at)));
  },
  "sharedcopper.schselect.v1.Actions"() {
    return JSON.parse(need().schSelectionActions(needSch()));
  },
  "sharedcopper.schselect.v1.Points"(event) {
    const r = schEdit<SchSelectionResult & EditResult>((c, s) => c.schPointEvent(s, JSON.stringify(event)));
    return { ...r, ops: r.ops ?? [] };
  },
  "sharedcopper.schedit.v1.TableProperties"(request) {
    return JSON.parse(need().schTableProperties(needSch(), JSON.stringify(request)));
  },
  "sharedcopper.schedit.v1.SetTableProperties"(request) {
    return schEdit((c, s) => c.schSetTableProperties(s, JSON.stringify(request)));
  },
  "sharedcopper.schedit.v1.SetPinAlt"({ kiid, alt }) {
    return schEdit((c, s) => c.schEditSetPinAlt(s, kiid, alt));
  },
  "sharedcopper.schchange.v1.Info"(request) {
    return JSON.parse(need().schChangeSymbolsInfo(needSch(), JSON.stringify({ ...request, libRoot: LIB_ROOT.symbol })));
  },
  "sharedcopper.schchange.v1.Apply"(request) {
    return schEdit((c, s) => c.schChangeSymbols(s, JSON.stringify({ ...request, libRoot: LIB_ROOT.symbol })));
  },
  "sharedcopper.schchange.v1.Links"() {
    return JSON.parse(need().schSymbolLinks(needSch(), LIB_ROOT.symbol));
  },
  "sharedcopper.schchange.v1.Parts"(request) {
    return JSON.parse(need().schLibraryParts(needSch(), JSON.stringify(request)));
  },
  "sharedcopper.schchange.v1.LinkParts"(request) {
    return schEdit((c, s) => c.schLinkParts(s, JSON.stringify(request)));
  },
  "sharedcopper.schchange.v1.EditLinks"(request) {
    return schEdit((c, s) => c.schEditSymbolLinks(s, JSON.stringify({ ...request, libRoot: LIB_ROOT.symbol })));
  },
  "sharedcopper.schchange.v1.Compare"({ kiid }) {
    return JSON.parse(need().schCompareSymbol(needSch(), kiid, LIB_ROOT.symbol));
  },
  "sharedcopper.libfields.v1.Open"({ kind, ...request }) {
    return JSON.parse(need().libFieldsTableOpen(kind, libOf(kind), JSON.stringify(request))) as FieldsTable;
  },
  "sharedcopper.libfields.v1.View"({ kind }) {
    return JSON.parse(need().libFieldsTableView(kind, libOf(kind))) as FieldsTable;
  },
  "sharedcopper.libfields.v1.Do"({ kind, ...request }) {
    return JSON.parse(need().libFieldsTableDo(kind, libOf(kind), JSON.stringify(request))) as FieldsTable;
  },
  "sharedcopper.libfields.v1.Apply"({ kind }) {
    return (kind === "symbol" ? symEdit : fpEdit)<EditResult & { changed?: boolean }>((c, l) => c.libFieldsTableApply(kind, l));
  },
  "sharedcopper.libfields.v1.Export"({ kind, format }) {
    return JSON.parse(need().libFieldsTableExport(kind, libOf(kind), JSON.stringify(format))) as { ok: boolean; error?: string; text: string };
  },
  "sharedcopper.libfields.v1.Close"({ kind }) {
    need().libFieldsTableClose(kind, libOf(kind));
    return {};
  },
  "sharedcopper.libfields.v1.Presets"({ kind, own }) {
    return JSON.parse(need().libFieldsPresets(kind, JSON.stringify(own ?? {}))) as BomPresets;
  },
  "sharedcopper.libfields.v1.SavePreset"({ own, change }) {
    return JSON.parse(need().libFieldsPresetSave(JSON.stringify(own ?? {}), JSON.stringify(change))) as { ok: boolean; error?: string; own?: unknown };
  },
  "sharedcopper.boardfields.v1.Open"(request) {
    return JSON.parse(need().boardFieldsTableOpen(needBoard(), JSON.stringify(request))) as FieldsTable;
  },
  "sharedcopper.boardfields.v1.View"() {
    return JSON.parse(need().boardFieldsTableView(needBoard())) as FieldsTable;
  },
  "sharedcopper.boardfields.v1.Do"(request) {
    return JSON.parse(need().boardFieldsTableDo(needBoard(), JSON.stringify(request))) as FieldsTable;
  },
  "sharedcopper.boardfields.v1.Apply"() {
    return edit<EditResult & { changed?: boolean }>((c, b) => c.boardFieldsTableApply(b));
  },
  "sharedcopper.boardfields.v1.Export"({ format }) {
    return JSON.parse(need().boardFieldsTableExport(needBoard(), JSON.stringify(format))) as { ok: boolean; error?: string; text: string };
  },
  "sharedcopper.boardfields.v1.Close"() {
    need().boardFieldsTableClose(needBoard());
    return {};
  },
  "sharedcopper.boardfields.v1.Presets"() {
    return JSON.parse(need().boardBomPresets(needBoard())) as BomPresets;
  },
  "sharedcopper.boardvariant.v1.List"() {
    return JSON.parse(need().boardVariants(needBoard()));
  },
  "sharedcopper.boardvariant.v1.Edit"(request) {
    return edit((c, b) => c.boardVariantEdit(b, JSON.stringify(request)));
  },
  "sharedcopper.boardvariant.v1.SetCurrent"({ name }) {
    return edit((c, b) => c.boardSetCurrentVariant(b, name));
  },
  "sharedcopper.schvariant.v1.List"() {
    return JSON.parse(need().schVariants(needSch()));
  },
  "sharedcopper.schvariant.v1.SetSymbol"(request) {
    return schEdit((c, s) => c.schSetVariantSymbol(s, JSON.stringify({ ...request, libRoot: LIB_ROOT.symbol })));
  },
  "sharedcopper.schvariant.v1.Edit"(request) {
    return schEdit((c, s) => c.schVariantEdit(s, JSON.stringify(request)));
  },
  "sharedcopper.schvariant.v1.SetCurrent"({ name }) {
    return schEdit((c, s) => c.schSetCurrentVariant(s, name));
  },
  "sharedcopper.schsetup.v1.Get"() {
    return JSON.parse(need().schSetup(needSch()));
  },
  "sharedcopper.schsetup.v1.Set"(request) {
    return schEdit((c, s) => c.schSetupSet(s, JSON.stringify(request)));
  },
  "sharedcopper.schsetup.v1.EmbedFile"(request) {
    return schEdit((c, s) => c.schEmbeddedFileAdd(s, JSON.stringify(request)));
  },
  "sharedcopper.schsetup.v1.EmbeddedFile"({ name }) {
    return JSON.parse(need().schEmbeddedFileData(needSch(), name));
  },
  "sharedcopper.page.v1.Get"() {
    return JSON.parse(need().boardPageSettings(needBoard()));
  },
  "sharedcopper.page.v1.Apply"(request) {
    return edit((c, b) => c.boardPageApply(b, JSON.stringify(request)));
  },
  "sharedcopper.page.v1.Preview"(request) {
    return JSON.parse(need().boardPagePreview(needBoard(), JSON.stringify(request)));
  },
  "sharedcopper.schpage.v1.Get"({ sheet }) {
    return JSON.parse(need().schPageSettings(needSch(), sheet));
  },
  "sharedcopper.schpage.v1.Apply"(request) {
    return schEdit((c, s) => c.schPageApply(s, JSON.stringify(request)));
  },
  "sharedcopper.schpage.v1.Preview"(request) {
    return JSON.parse(need().schPagePreview(needSch(), JSON.stringify(request)));
  },
  "sharedcopper.schfind.v1.Find"(request) {
    return JSON.parse(need().schFind(needSch(), JSON.stringify(request)));
  },
  "sharedcopper.schfind.v1.Replace"(request) {
    return schEdit((c, s) => c.schReplace(s, JSON.stringify(request)));
  },
  "sharedcopper.schfind.v1.ReplaceAll"(request) {
    return schEdit((c, s) => c.schReplaceAll(s, JSON.stringify(request)));
  },
  "sharedcopper.schfind.v1.SheetRename"(request) {
    return schEdit((c, s) => c.schSheetRename(s, JSON.stringify(request)));
  },
  "sharedcopper.schfind.v1.SheetPage"(request) {
    return schEdit((c, s) => c.schSheetSetPage(s, JSON.stringify(request)));
  },
  "sharedcopper.schfind.v1.Nets"() {
    return JSON.parse(need().schNetNavigatorNets(needSch()));
  },
  "sharedcopper.schfind.v1.Net"({ net }) {
    return JSON.parse(need().schNetNavigatorNet(needSch(), net));
  },
  "sharedcopper.schchains.v1.List"(request) {
    return JSON.parse(need().schNetChains(needSch(), JSON.stringify(request)));
  },
  "sharedcopper.schchains.v1.Create"(request) {
    return schEdit((c, s) => c.schNetChainCreate(s, JSON.stringify(request)));
  },
  "sharedcopper.schchains.v1.Take"() {
    return schEdit((c, s) => c.schNetChainTake(s));
  },
  "sharedcopper.schchains.v1.SetEnd"({ end }) {
    return schEdit((c, s) => c.schNetChainEnd(s, end));
  },
  "sharedcopper.boardsetup.v1.Get"() {
    return board ? boardSetupOf(board) : { ok: false, error: "no board open", pages: {} as BoardSetup["pages"], defaults: {} };
  },
  "sharedcopper.boardsetup.v1.Of"({ pcb, pro }) {
    // (read as a file of its own, and let go again: only its settings are wanted)
    const bytes = (text: string) => new TextEncoder().encode(text);
    const other = need().loadBoardNamed(bytes(pcb), pro === null ? null : bytes(pro), "settings");
    try {
      return boardSetupOf(other);
    } finally {
      need().freeBoard(other);
    }
  },
  "sharedcopper.boardsetup.v1.SetPages"({ pages, follow }) {
    const r: BoardPagesResult = edit<BoardPagesResult>((c, b) => c.boardProjectPiecesSet(b, JSON.stringify(pages)));
    const shared = pages.filter((p) => follow.includes(p.kiid));
    if (!r.ok || !sch || !shared.length) return r;
    // The schematic's copy of the project takes the same change to what both editors set
    const schOps: EditResult["ops"] = [];
    for (const page of shared) {
      const s = schEdit<EditResult>((c, h) => c.schSetupSet(h, JSON.stringify(page)));
      if (!s.ok) return { ...r, schOps: [], schError: s.error ?? "refused" };
      schOps.push(...s.ops);
    }
    return { ...r, schOps };
  },
  "sharedcopper.boardsetup.v1.Set"(request) {
    return edit((c, b) => c.boardProjectPieceSet(b, JSON.stringify(request)));
  },
  "sharedcopper.boardsetup.v1.EmbedFile"(request) {
    return edit((c, b) => c.boardEmbeddedFileAdd(b, JSON.stringify(request)));
  },
  "sharedcopper.boardsetup.v1.EmbeddedFile"({ name }) {
    if (!board) return { ok: false, error: "no board open" };
    return JSON.parse(need().boardEmbeddedFileData(board, name)) as { ok: boolean; error?: string; data?: string };
  },
  "sharedcopper.boardsetup.v1.Removals"(request) {
    if (!board) return { ok: false, error: "no board open", layers: [], items: 0, footprintLayers: [] };
    return JSON.parse(need().boardSetupRemovals(board, JSON.stringify(request))) as BoardRemovals;
  },
  "sharedcopper.boardsetup.v1.Stackup"(request) {
    if (!board) return { ok: false, error: "no board open" };
    return JSON.parse(need().boardSetupStackup(board, JSON.stringify(request))) as { ok: boolean; error?: string };
  },
  "sharedcopper.boardsetup.v1.CheckRules"({ rules }) {
    if (!board) return { ok: false, messages: [{ severity: "error", text: "no board open" }] };
    return JSON.parse(need().checkDesignRules(board, rules)) as RuleCheck;
  },
  "sharedcopper.schdraw.v1.Tool"({ tool }) {
    return schEdit((c, s) => c.schDrawTool(s, tool));
  },
  "sharedcopper.schdraw.v1.Configure"(settings) {
    return schEdit((c, s) => c.schDrawConfigure(s, JSON.stringify(settings)));
  },
  "sharedcopper.schdraw.v1.Begin"({ x, y, snap, props }) {
    return schEdit((c, s) => c.schDrawBegin(s, x, y, snap, props ? JSON.stringify(props) : ""));
  },
  "sharedcopper.schdraw.v1.Click"({ x, y, snap, double }) {
    return schEdit((c, s) => c.schDrawClick(s, x, y, snap, double));
  },
  "sharedcopper.schdraw.v1.Props"(props) {
    return schEdit((c, s) => c.schDrawProps(s, JSON.stringify(props)));
  },
  "sharedcopper.schdraw.v1.Finish"() {
    return schEdit((c, s) => c.schDrawFinish(s));
  },
  "sharedcopper.schdraw.v1.UndoSegment"() {
    return schEdit((c, s) => c.schDrawUndoSegment(s));
  },
  "sharedcopper.schdraw.v1.Posture"() {
    return schEdit((c, s) => c.schDrawPosture(s));
  },
  "sharedcopper.schdraw.v1.Cancel"() {
    return schEdit((c, s) => c.schDrawCancel(s));
  },
  "sharedcopper.schdraw.v1.Transform"({ rotate, ccwOrVertical }) {
    return schEdit((c, s) => c.schDrawTransform(s, rotate, ccwOrVertical));
  },
  "sharedcopper.schdraw.v1.SheetPlace"(props) {
    return schEdit((c, s) => c.schDrawSheetPlace(s, JSON.stringify(props)));
  },
  "sharedcopper.schclip.v1.Copy"({ x, y }) {
    return schEdit((c, s) => c.schClipboardCopy(s, x, y));
  },
  "sharedcopper.schclip.v1.Cut"({ x, y }) {
    return schEdit((c, s) => c.schClipboardCut(s, x, y));
  },
  "sharedcopper.schclip.v1.Paste"({ text, x, y, annotations }) {
    return schEdit((c, s) => c.schClipboardPaste(s, text, x, y, annotations ?? ""));
  },
  "sharedcopper.schclip.v1.Graphics"({ text, x, y, byOrigin }) {
    return schEdit((c, s) => c.schGraphicsPlace(s, text, x, y, byOrigin));
  },
  "sharedcopper.schclip.v1.Block"({ x, y, ...block }) {
    return schEdit((c, s) => c.schBlockPlace(s, JSON.stringify(block), x, y));
  },
  "sharedcopper.schclip.v1.Duplicate"({ x, y }) {
    return schEdit((c, s) => c.schClipboardDuplicate(s, x, y));
  },
  "sharedcopper.schannotate.v1.Defaults"() {
    return JSON.parse(need().schAnnotateDefaults(needSch())) as SchAnnotateOptions;
  },
  "sharedcopper.schannotate.v1.Annotate"(options) {
    return schEdit((c, s) => c.schAnnotate(s, JSON.stringify(options)));
  },
  "sharedcopper.schannotate.v1.Increment"(request) {
    return schEdit((c, s) => c.schIncrementAnnotations(s, JSON.stringify(request)));
  },
  "sharedcopper.schannotate.v1.CountIncrement"(request) {
    return JSON.parse(need().schIncrementAnnotations(needSch(), JSON.stringify({ ...request, count: true })));
  },
  "sharedcopper.schannotate.v1.Clear"(options) {
    return schEdit((c, s) => c.schClearAnnotation(s, JSON.stringify(options)));
  },
  // Import Netlist and Import Specctra Session (board-imports.ts)
  "sharedcopper.board.v1.NetlistInfo"({ text }) {
    return JSON.parse(need().boardNetlistInfo(needBoard(), sch, text, LIB_ROOT.footprint));
  },
  "sharedcopper.board.v1.ImportNetlist"({ text, options, dryRun }) {
    const r = edit<UpdatePcbResult>((c, b) => c.boardImportNetlist(b, sch, text, LIB_ROOT.footprint, JSON.stringify(options), dryRun));
    return { ...r, ops: r.ops ?? [] };
  },
  "sharedcopper.board.v1.ImportSession"({ text }) {
    const r = edit<SessionImport>((c, b) => c.autorouteImportSes(b, text, JSON.stringify({ placement: true })));
    return { ...r, ops: r.ops ?? [] };
  },
  "sharedcopper.project.v1.UpdatePcbDefaults"() {
    return JSON.parse(need().projectUpdatePcbDefaults()) as UpdatePcbOptions;
  },
  "sharedcopper.project.v1.FootprintLibs"() {
    return JSON.parse(need().projectFootprintLibs(needSch(), LIB_ROOT.footprint));
  },
  "sharedcopper.project.v1.UpdatePcb"({ options, dryRun }) {
    const r = edit<UpdatePcbResult>((c, b) => c.projectUpdatePcb(b, needSch(), LIB_ROOT.footprint, JSON.stringify(options), dryRun));
    return { ...r, ops: r.ops ?? [] };
  },
  "sharedcopper.project.v1.UpdateSchematicDefaults"() {
    return JSON.parse(need().projectUpdateSchematicDefaults()) as UpdateSchematicOptions;
  },
  "sharedcopper.project.v1.UpdateSchematic"({ options, dryRun }) {
    const r = schEdit<UpdateSchematicResult>((c, s) => c.projectUpdateSchematic(s, needBoard(), JSON.stringify(options), dryRun));
    return { ...r, ops: r.ops ?? [] };
  },
  "sharedcopper.project.v1.Reannotate"({ options, dryRun, follow }) {
    const schematic = sch ? JSON.parse(need().schReferences(sch)) : undefined;
    const opts = JSON.stringify({ ...options, schematic });
    const none = { changes: [], parts: 0, bad: 0, unknownSuffix: 0, ops: [] };
    const r: ReannotateResult = { ...none, ...edit<ReannotateResult>((c, b) => c.boardReannotate(b, opts, dryRun)) };
    if (!follow || dryRun || !r.ok || !r.ops.length) return r;
    // The board's references into the schematic, and nothing else
    const only: UpdateSchematicOptions = {
      relink: false,
      processReferences: true,
      processFootprints: false,
      processValues: false,
      processNetNames: false,
      processAttributes: false,
      processOtherFields: false,
      preferUnitSwaps: false,
      preferPinSwaps: false,
    };
    const s = edit<ReannotateResult>((c, b) => JSON.stringify(schEdit((_, h) => c.projectFollowReferences(b, h, JSON.stringify(only), JSON.stringify(r.ops)))));
    if (!s.ok) return { ...r, schOps: [], schError: s.error ?? "refused" };
    return { ...r, ops: s.ops, schOps: s.schOps, notes: s.notes };
  },
  "sharedcopper.project.v1.Swaps"({ swaps }) {
    return JSON.parse(need().projectSwaps(needBoard(), needSch(), swaps ? JSON.stringify(swaps) : ""));
  },
  "sharedcopper.project.v1.FollowSwaps"(request) {
    // (both documents change: each side's viewers and tools are told, as edit() and schEdit() do)
    return edit((c, b) => JSON.stringify(schEdit((_, s) => c.projectFollowSwaps(b, s, JSON.stringify(request)))));
  },
  "sharedcopper.project.v1.RelinkFootprints"() {
    const r = edit<EditResult>((c, b) => c.projectRelinkFootprints(b, needSch(), LIB_ROOT.footprint));
    return { ...r, ops: r.ops ?? [] };
  },
  async "sharedcopper.cvpcb.v1.Load"({ url }) {
    if (fpInfoCount !== null) return { count: fpInfoCount, cached: true };
    const res = await fetch(url);
    if (!res.ok) throw new Error(`footprint info: HTTP ${res.status}`);
    const r = JSON.parse(need().cvpcbSetFootprintInfo(await res.text())) as { ok: boolean; error?: string; count?: number };
    if (!r.ok) throw new Error(`footprint info: ${r.error}`);
    fpInfoCount = r.count ?? 0;
    return { count: fpInfoCount, cached: false };
  },
  "sharedcopper.cvpcb.v1.Symbols"({ allowDuplicateSheetNames }) {
    return JSON.parse(need().cvpcbSymbols(needSch(), LIB_ROOT.footprint, !!allowDuplicateSheetNames)) as CvpcbSymbols;
  },
  "sharedcopper.cvpcb.v1.Footprints"(req) {
    return JSON.parse(need().cvpcbFootprints(needSch(), JSON.stringify(req))) as CvpcbFootprintList;
  },
  "sharedcopper.cvpcb.v1.Assign"({ assignments }) {
    const r = schEdit<EditResult & { changed?: boolean }>((c, s) => c.cvpcbAssign(s, JSON.stringify({ assignments })));
    return { ...r, ops: r.ops ?? [] };
  },
  "sharedcopper.fields.v1.Open"(req) {
    return JSON.parse(need().schFieldsTableOpen(needSch(), JSON.stringify(req))) as FieldsTable;
  },
  "sharedcopper.fields.v1.View"() {
    return JSON.parse(need().schFieldsTableView(needSch())) as FieldsTable;
  },
  "sharedcopper.fields.v1.Do"(req) {
    return JSON.parse(need().schFieldsTableDo(needSch(), JSON.stringify(req))) as FieldsTable;
  },
  "sharedcopper.fields.v1.Apply"() {
    const r = schEdit<EditResult & { changed?: boolean }>((c, s) => c.schFieldsTableApply(s));
    return { ...r, ops: r.ops ?? [] };
  },
  "sharedcopper.fields.v1.Export"({ format }) {
    return JSON.parse(need().schFieldsTableExport(needSch(), JSON.stringify(format))) as { ok: boolean; error?: string; text: string };
  },
  "sharedcopper.fields.v1.Close"() {
    need().schFieldsTableClose(needSch());
    return {};
  },
  "sharedcopper.fields.v1.Presets"() {
    return JSON.parse(need().schBomPresets(needSch())) as BomPresets;
  },
  "sharedcopper.fields.v1.SavePreset"(req) {
    const r = JSON.parse(need().schBomPresetSave(needSch(), JSON.stringify(req))) as EditResult;
    return { ...r, ops: r.ops ?? [] };
  },
  "sharedcopper.schsheet.v1.Pins"({ path }) {
    return { sheets: JSON.parse(need().schSheetPins(needSch(), path ?? "")) as SchSheetPinLists[] };
  },
  "sharedcopper.schsheet.v1.Sync"(request) {
    return schEdit((c, s) => c.schSheetPinsSync(s, JSON.stringify(request)));
  },
  "sharedcopper.sch.v1.Sheets"() {
    return { sheets: JSON.parse(need().schSheets(needSch())) as SheetInfo[] };
  },
  "sharedcopper.scherc.v1.Libraries"() {
    return JSON.parse(need().schErcLibraryNeeds(needSch(), LIB_ROOT.symbol, LIB_ROOT.footprint));
  },
  "sharedcopper.scherc.v1.Run"({ models = {} }) {
    return schEdit((c, s) => {
      const dir = c.schProjectDir(s);
      const paths = Object.entries(models).map(([name, data]) => {
        const path = `${dir}/${name}`;
        c.FS.mkdirTree(path.slice(0, path.lastIndexOf("/")));
        c.FS.writeFile(path, new Uint8Array(data));
        return path;
      });
      try {
        return c.schErcRun(s, JSON.stringify({ symbolRoot: LIB_ROOT.symbol, footprintRoot: LIB_ROOT.footprint }));
      } finally {
        // (They can be others by the next time)
        for (const path of paths) c.FS.unlink(path);
      }
    });
  },
  "sharedcopper.scherc.v1.Report"() {
    return JSON.parse(need().schErcReport(needSch())) as SchErcReport;
  },
  "sharedcopper.scherc.v1.Show"({ report }) {
    return schEdit((c, s) => c.schErcShow(s, JSON.stringify(report)));
  },
  "sharedcopper.scherc.v1.Findings"(found) {
    return schEdit((c, s) => c.schErcFindings(s, JSON.stringify(found)));
  },
  "sharedcopper.scherc.v1.Clear"() {
    need().schErcClear(needSch());
    if (surfaces.sch.viewer) scheduleFrame(surfaces.sch, true);
    return {};
  },
  "sharedcopper.scherc.v1.Exclude"(request) {
    return schEdit((c, s) => c.schErcExclude(s, JSON.stringify(request)));
  },

  "sharedcopper.collab.v1.Fingerprint"({ kiid }) {
    return { fp: need().collabFingerprint(needBoard(), kiid) };
  },

  "sharedcopper.edit.v1.DragBegin"({ kiids, aim }) {
    const begun = edit<ResponseOf<"sharedcopper.edit.v1.DragBegin">>((c, b) => c.editDragBegin(b, JSON.stringify(kiids)));
    return begun.ok && aim ? { ...begun, ...aimDrag(aim) } : begun;
  },

  // (about the aim's own point: the cursor is for drags without one)
  "sharedcopper.edit.v1.DragRotate"({ degrees }) {
    return edit((c, b) => c.editDragRotate(b, degrees, 0, 0));
  },

  "sharedcopper.edit.v1.DragFlip"() {
    return edit((c, b) => c.editDragFlip(b, 0, 0));
  },

  "sharedcopper.edit.v1.DragEnd"() {
    return edit((c, b) => c.editDragEnd(b));
  },

  "sharedcopper.edit.v1.DragCancel"() {
    need().editDragCancel(needBoard());
    scheduleFrame(surfaces.board);
    return {};
  },

  "sharedcopper.edit.v1.Delete"({ kiids }) {
    return edit((c, b) => c.editDelete(b, JSON.stringify(kiids)));
  },

  "sharedcopper.edit.v1.SetProps"({ kiid, values }) {
    return edit((c, b) => c.editSetProps(b, kiid, JSON.stringify(values)));
  },

  "sharedcopper.edit.v1.SetFields"({ changes }) {
    return edit((c, b) => c.editSetFields(b, JSON.stringify(changes)));
  },

  "sharedcopper.edit.v1.Rotate"({ kiids, degrees }) {
    return edit((c, b) => c.editRotate(b, JSON.stringify(kiids), degrees));
  },
  "sharedcopper.edit.v1.Flip"({ kiids }) {
    return edit((c, b) => c.editFlip(b, JSON.stringify(kiids)));
  },
  "sharedcopper.edit.v1.Mirror"({ kiids, vertical }) {
    return edit((c, b) => c.editMirror(b, JSON.stringify(kiids), vertical));
  },
  "sharedcopper.edit.v1.MirrorLine"({ kiids, from, to }) {
    return edit((c, b) => c.editMirrorLine(b, JSON.stringify(kiids), ...from, ...to));
  },
  "sharedcopper.edit.v1.PickPoint"(at) {
    return edit((c, b) => c.editPickPoint(b, JSON.stringify(at)));
  },
  "sharedcopper.edit.v1.GridPoint"(at) {
    return edit((c, b) => c.editGridPoint(b, JSON.stringify(at)));
  },
  "sharedcopper.edit.v1.PickEnd"() {
    need().editPickEnd(needBoard());
    scheduleFrame(surfaces.board);
    return {};
  },
  "sharedcopper.edit.v1.Corners"({ kiid }) {
    return JSON.parse(need().boardCorners(needBoard(), kiid));
  },
  "sharedcopper.edit.v1.ItemsText"({ kiids }) {
    return JSON.parse(need().boardItemsText(needBoard(), JSON.stringify(kiids)));
  },
  "sharedcopper.edit.v1.MatchInfo"({ kiid }) {
    return JSON.parse(need().boardMatchInfo(needBoard(), kiid));
  },
  "sharedcopper.edit.v1.MatchTargets"(request) {
    return JSON.parse(need().boardMatchTargets(needBoard(), JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.MatchApply"(request) {
    return edit((c, b) => c.boardMatchApply(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.CommandState"() {
    return JSON.parse(need().boardCommandState(needBoard()));
  },
  "sharedcopper.edit.v1.Origin"({ which, x, y }) {
    return edit((c, b) => c.editBoardOrigin(b, which, x, y));
  },
  "sharedcopper.edit.v1.NetChainEnd"({ kiid, end }) {
    return edit((c, b) => c.boardNetChainEnd(b, kiid, end));
  },
  "sharedcopper.edit.v1.Generators"() {
    return JSON.parse(need().boardGenerators(needBoard()));
  },

  "sharedcopper.edit.v1.MergeOps"({ groups }) {
    return edit((c, b) => c.boardMergeOps(b, JSON.stringify(groups)));
  },

  "sharedcopper.edit.v1.Command"(request) {
    return edit((c, b) => c.boardCommand(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.Lock"({ kiids, mode }) {
    return edit((c, b) => c.editLock(b, JSON.stringify(kiids), mode));
  },
  "sharedcopper.edit.v1.RepeatLayout"(ask) {
    return edit((c, b) => c.editRepeatLayout(b, JSON.stringify(ask)));
  },
  "sharedcopper.edit.v1.LinkedLayouts"({ kiids }) {
    return JSON.parse(need().linkedLayouts(needBoard(), JSON.stringify(kiids)));
  },
  "sharedcopper.edit.v1.UpdateLinkedLayouts"({ kiids }) {
    return edit((c, b) => c.editUpdateLinked(b, JSON.stringify(kiids)));
  },
  "sharedcopper.edit.v1.UnlinkLayouts"({ kiids }) {
    return edit((c, b) => c.editUnlinkLayouts(b, JSON.stringify(kiids)));
  },
  "sharedcopper.select.v1.Repeating"(ask) {
    return JSON.parse(need().repeatingParts(needBoard(), JSON.stringify(ask)));
  },
  "sharedcopper.edit.v1.Group"({ action, kiids, name }) {
    return edit((c, b) => c.editGroup(b, action, JSON.stringify(kiids), name ?? ""));
  },
  "sharedcopper.edit.v1.Copy"({ kiids, from }) {
    const c = need();
    return JSON.parse(from ? c.editCopyFrom(needBoard(), JSON.stringify(kiids), ...from) : c.editCopy(needBoard(), JSON.stringify(kiids)));
  },
  "sharedcopper.edit.v1.Paste"({ text, x, y, mode = "" }) {
    return edit((c, b) => c.editPaste(b, text, x, y, mode));
  },
  "sharedcopper.edit.v1.PasteDrag"({ text, x, y, mode = "" }) {
    return placedDrag(edit((c, b) => c.editPasteDrag(b, text, x, y, mode)), x, y);
  },
  "sharedcopper.edit.v1.ApplyBlockLayout"({ kiids }) {
    return edit((c, b) => c.editApplyBlockLayout(b, sch, JSON.stringify(kiids)));
  },
  "sharedcopper.board.v1.AppendPreview"({ text }) {
    return JSON.parse(need().boardAppendPreview(needBoard(), text));
  },
  "sharedcopper.edit.v1.AppendDrag"({ text, x, y, ...options }) {
    return placedDrag(edit((c, b) => c.editAppendDrag(b, text, JSON.stringify(options), x, y)), x, y);
  },
  "sharedcopper.edit.v1.BlockDrag"({ x, y, ...block }) {
    return placedDrag(edit((c, b) => c.editBlockDrag(b, sch, JSON.stringify(block), x, y)), x, y);
  },
  "sharedcopper.edit.v1.Align"({ kiids, mode, x, y }) {
    return edit((c, b) => c.editAlign(b, JSON.stringify(kiids), mode, x, y));
  },
  "sharedcopper.edit.v1.Autoplace"({ kiids }) {
    return edit((c, b) => c.editAutoplace(b, JSON.stringify(kiids ?? null)));
  },

  "sharedcopper.edit.v1.Distribute"({ kiids, mode }) {
    return edit((c, b) => c.editDistribute(b, JSON.stringify(kiids), mode));
  },
  "sharedcopper.edit.v1.PlacementBoxes"({ kiids }) {
    return { items: JSON.parse(need().placementBoxes(needBoard(), JSON.stringify(kiids))) };
  },
  "sharedcopper.edit.v1.MoveExact"({ kiids, ...opts }) {
    return edit((c, b) => c.editMoveExact(b, JSON.stringify(kiids), JSON.stringify(opts)));
  },
  "sharedcopper.edit.v1.PositionRelative"({ kiids, ...opts }) {
    return edit((c, b) => c.editPositionRelative(b, JSON.stringify(kiids), JSON.stringify(opts)));
  },
  "sharedcopper.edit.v1.PositionRelativeInfo"({ kiids, reference }) {
    return JSON.parse(need().positionRelativeInfo(needBoard(), JSON.stringify(kiids), JSON.stringify(reference)));
  },
  "sharedcopper.edit.v1.CreateArray"({ kiids, ...opts }) {
    return edit((c, b) => c.editCreateArray(b, JSON.stringify(kiids), JSON.stringify(opts)));
  },
  "sharedcopper.edit.v1.Polar"(req) {
    return JSON.parse(need().polarConvert(JSON.stringify(req)));
  },

  "sharedcopper.edit.v1.Properties"({ kiids }) {
    if (!board) return { ok: false, error: "no board open", description: "", count: 0, properties: [] };
    return JSON.parse(need().boardItemProperties(board, JSON.stringify(kiids))) as BoardProperties;
  },
  "sharedcopper.edit.v1.SetProperties"(request) {
    return edit((c, b) => c.boardSetItemProperties(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.PropertyKey"(request) {
    return edit((c, b) => c.boardItemPropertyKey(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.TextAndGraphicsInfo"() {
    if (!board) return { ok: false, error: "no board open", layers: [], fonts: [], defaults: [] };
    return JSON.parse(need().boardTextAndGraphicsInfo(board)) as TextAndGraphicsInfo;
  },
  "sharedcopper.edit.v1.EditTextAndGraphics"(request) {
    return edit((c, b) => c.boardEditTextAndGraphics(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.TracksAndViasInfo"() {
    if (!board)
      return { ok: false, error: "no board open", layers: [], netclasses: [], netclass: "", nets: [], trackWidths: [], viaSizes: [], annularRings: [], protections: [] };
    return JSON.parse(need().boardTracksAndViasInfo(board)) as TracksAndViasInfo;
  },
  "sharedcopper.edit.v1.EditTracksAndVias"(request) {
    return edit((c, b) => c.boardEditTracksAndVias(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.StepTrackViaSize"(request) {
    return edit((c, b) => c.boardStepTrackViaSize(b, JSON.stringify(request)));
  },
  // The DRC panel (core-harness/src/pcb_drc.h): the parity tests take the project's schematic when it is open
  "sharedcopper.pcbdrc.v1.Libraries"() {
    return JSON.parse(need().drcLibraryNeeds(needBoard(), sch, LIB_ROOT.footprint)) as { ok: boolean; libs?: LibraryNeed[] };
  },
  "sharedcopper.pcbdrc.v1.Run"(opts) {
    return edit((c, b) => c.pcbDrcRun(b, sch, JSON.stringify({ ...opts, libRoot: LIB_ROOT.footprint })));
  },
  "sharedcopper.pcbdrc.v1.Report"() {
    return JSON.parse(need().pcbDrcReport(needBoard())) as PcbDrcReport;
  },
  "sharedcopper.pcbdrc.v1.Show"({ report }) {
    return edit((c, b) => c.pcbDrcShow(b, JSON.stringify(report)));
  },
  "sharedcopper.pcbdrc.v1.Findings"(found) {
    return edit((c, b) => c.pcbDrcFindings(b, JSON.stringify(found)));
  },
  "sharedcopper.pcbdrc.v1.Clear"() {
    need().pcbDrcClear(needBoard());
    scheduleFrame(surfaces.board);
    return {};
  },
  "sharedcopper.pcbdrc.v1.Exclude"(request) {
    return edit((c, b) => c.pcbDrcExclude(b, JSON.stringify(request)));
  },
  "sharedcopper.pcbdrc.v1.SaveReport"(request) {
    return JSON.parse(need().pcbDrcSaveReport(needBoard(), JSON.stringify(request))) as { ok: boolean; text?: string; error?: string };
  },
  // Find and the net inspector (core-harness/src/pcb_find.h, pcb_net_inspector.h)
  "sharedcopper.pcbfind.v1.Find"(options) {
    return JSON.parse(need().pcbFind(needBoard(), JSON.stringify(options))) as { ok: boolean; error?: string; hits: PcbFindHit[] };
  },
  "sharedcopper.pcbfind.v1.Show"(request) {
    return edit((c, b) => c.pcbFindShow(b, JSON.stringify(request)));
  },
  "sharedcopper.pcbfind.v1.ByProperties"(request) {
    if (request.select) return edit((c, b) => c.boardFindByProperties(b, JSON.stringify(request)));
    return JSON.parse(need().boardFindByProperties(needBoard(), JSON.stringify(request)));
  },
  "sharedcopper.pcbfind.v1.Names"() {
    return JSON.parse(need().boardExpressionNames(needBoard()));
  },
  "sharedcopper.pcbnets.v1.List"() {
    return JSON.parse(need().pcbNetInspector(needBoard())) as { ok: boolean; error?: string; copperLayers: number; nets: PcbNetRow[] };
  },
  "sharedcopper.pcbnets.v1.Rename"(request) {
    return edit((c, b) => c.pcbNetRename(b, JSON.stringify(request)));
  },
  "sharedcopper.pcbnets.v1.Delete"(request) {
    return edit((c, b) => c.pcbNetDelete(b, JSON.stringify(request)));
  },
  // Board Statistics and the inspection reports (core-harness/src/pcb_inspect.h)
  "sharedcopper.pcbinspect.v1.Statistics"(options) {
    return JSON.parse(need().pcbBoardStatistics(needBoard(), JSON.stringify(options))) as PcbBoardStats;
  },
  "sharedcopper.pcbskew.v1.At"(request) {
    return JSON.parse(need().pcbSkewAt(needBoard(), JSON.stringify(request)));
  },
  "sharedcopper.pcbskew.v1.Get"(request) {
    return JSON.parse(need().pcbSkew(needBoard(), JSON.stringify(request)));
  },
  "sharedcopper.pcbinspect.v1.Clearance"(request) {
    return JSON.parse(need().pcbInspectClearance(needBoard(), JSON.stringify(request))) as InspectionReport;
  },
  "sharedcopper.pcbinspect.v1.Constraints"(request) {
    return JSON.parse(need().pcbInspectConstraints(needBoard(), JSON.stringify(request))) as InspectionReport;
  },
  "sharedcopper.pcbinspect.v1.DrcItem"(request) {
    return JSON.parse(need().pcbInspectDrcItem(needBoard(), JSON.stringify(request))) as InspectionReport;
  },
  "sharedcopper.pcbinspect.v1.DrcCodes"() {
    return JSON.parse(need().pcbInspectDrcCodes()) as Record<string, "clearance" | "constraints">;
  },
  "sharedcopper.board3d.v1.Scene"(options) {
    const scene = need().boardScene(needBoard(), JSON.stringify(options));
    if (typeof scene === "string") throw new Error(scene);
    return { data: scene.buffer };
  },
  "sharedcopper.board3d.v1.FootprintScene"(of) {
    const scene = need().footprintScene(needBoard(), JSON.stringify(of));
    if (typeof scene === "string") throw new Error(scene);
    return { data: scene.buffer };
  },
  "sharedcopper.board3d.v1.FootprintModels"({ kiid }) {
    return footprintModels<FootprintModels>({ op: "get", kiid });
  },
  "sharedcopper.board3d.v1.FootprintFile"(of) {
    return footprintModels<{ data: string }>({ op: "file", ...of });
  },
  "sharedcopper.edit.v1.FootprintModels"(of) {
    return edit((c, b) => c.boardFootprintModels(b, JSON.stringify({ op: "set", ...of })));
  },
  "sharedcopper.board3d.v1.RenderStart"({ options, models }) {
    const c = need();
    const check = (json: string) => {
      const r = JSON.parse(json) as { ok: boolean; error?: string };
      if (!r.ok) throw new Error(r.error);
    };
    check(c.boardRenderStart(needBoard(), JSON.stringify(options)));
    for (const m of models) check(c.boardRenderModel(m.key, new Uint8Array(m.data)));
    return {};
  },
  "sharedcopper.board3d.v1.RenderStep"({ every }) {
    const c = need();
    const r = JSON.parse(c.boardRenderStep()) as { ok: boolean; error?: string; progress: number; done: boolean };
    if (!r.ok) throw new Error(r.error);
    return { progress: r.progress, done: r.done, image: r.done ? c.boardRenderImage(1) : every ? c.boardRenderImage(every) : null };
  },
  "sharedcopper.board3d.v1.RenderEnd"() {
    need().boardRenderEnd();
    return {};
  },
  "sharedcopper.edit.v1.CleanupTracksAndVias"(request) {
    return edit((c, b) => c.boardCleanupTracksAndVias(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.RemoveUnusedPads"(request) {
    return edit((c, b) => c.boardRemoveUnusedPads(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.SwapLayers"(request) {
    return edit((c, b) => c.boardSwapLayers(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.GlobalDeletions"(request) {
    return edit((c, b) => c.boardGlobalDeletions(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.EmbedModels"(request) {
    return edit((c, b) => c.boardEmbedModels(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.TeardropsInfo"() {
    if (!board)
      return {
        ok: false,
        error: "no board open",
        targets: { vias: false, pthPads: false, smdPads: false, trackToTrack: false, roundShapesOnly: false },
        legacy: false,
      };
    return JSON.parse(need().boardTeardropsInfo(board)) as TeardropsInfo;
  },
  "sharedcopper.edit.v1.EditTeardrops"(request) {
    return edit((c, b) => c.boardEditTeardrops(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.ViaStitchPreview"(request) {
    return JSON.parse(need().boardViaStitchPreview(needBoard(), JSON.stringify(request))) as ViaStitchPreview;
  },
  "sharedcopper.edit.v1.ViaStitchProperties"(request) {
    return JSON.parse(need().boardViaStitchProperties(needBoard(), JSON.stringify(request))) as ViaStitchDialog;
  },
  "sharedcopper.edit.v1.SetViaStitchProperties"(request) {
    return edit((c, b) => c.boardSetViaStitchProperties(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.ViaStackProperties"(request) {
    return JSON.parse(need().boardViaStackProperties(needBoard(), JSON.stringify(request))) as ViaStackDialog;
  },
  "sharedcopper.edit.v1.SetViaStackProperties"(request) {
    return edit((c, b) => c.boardSetViaStackProperties(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.CreateViaStack"(request) {
    return edit((c, b) => c.boardCreateViaStack(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.ExcludeStitchVias"(request) {
    return edit((c, b) => c.boardExcludeStitchVias(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.ClearStitchExclusions"(request) {
    return edit((c, b) => c.boardClearStitchExclusions(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.OutlineFromCourtyards"(request) {
    return edit((c, b) => c.boardOutlineFromCourtyards(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.PadProperties"({ kiid }) {
    return JSON.parse(need().boardPadProperties(needBoard(), kiid)) as PadProperties;
  },
  "sharedcopper.edit.v1.SetPadProperties"(request) {
    return edit((c, b) => c.boardSetPadProperties(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.TextProperties"(request) {
    return JSON.parse(need().boardTextProperties(needBoard(), JSON.stringify(request))) as TextDialog;
  },
  "sharedcopper.edit.v1.SetTextProperties"(request) {
    return edit((c, b) => c.boardSetTextProperties(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.DimensionProperties"(request) {
    return JSON.parse(need().boardDimensionProperties(needBoard(), JSON.stringify(request))) as DimensionDialog;
  },
  "sharedcopper.edit.v1.SetDimensionProperties"(request) {
    if (request.preview) return JSON.parse(need().boardSetDimensionProperties(needBoard(), JSON.stringify(request))) as EditResult & { preview?: string };
    return edit((c, b) => c.boardSetDimensionProperties(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.BarcodeProperties"(request) {
    return JSON.parse(need().boardBarcodeProperties(needBoard(), JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.BarcodePreview"(request) {
    return JSON.parse(need().boardBarcodePreview(needBoard(), JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.SetBarcodeProperties"(request) {
    return edit((c, b) => c.boardSetBarcodeProperties(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.PlaceBoardTable"(request) {
    return placedDrag(edit((c, b) => c.placeBoardTable(b, JSON.stringify(request))), request.x, request.y);
  },
  "sharedcopper.edit.v1.AddDrillMap"(request) {
    return edit((c, b) => c.addDrillMap(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.BoardTableProperties"(request) {
    return JSON.parse(need().boardTableProperties(needBoard(), JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.SetBoardTableProperties"(request) {
    return edit((c, b) => c.boardSetTableProperties(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.DrillSymbols"() {
    return JSON.parse(need().boardDrillSymbols(needBoard()));
  },
  "sharedcopper.edit.v1.ReferenceImageProperties"(request) {
    return JSON.parse(need().boardReferenceImageProperties(needBoard(), JSON.stringify(request))) as ReferenceImageDialog;
  },
  "sharedcopper.edit.v1.SetReferenceImageProperties"(request) {
    return edit((c, b) => c.boardSetReferenceImageProperties(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.ImagePreview"(request) {
    return need().boardImagePreview(needBoard(), JSON.stringify(request));
  },
  "sharedcopper.edit.v1.ImageToOutlines"(request) {
    return edit((c, b) => c.boardImageToOutlines(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.PadSettings"(request) {
    return edit((c, b) => c.boardPadSettings(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.ItemInfo"({ kiid }) {
    return { info: JSON.parse(need().itemInfo(needBoard(), kiid)) };
  },

  "sharedcopper.board.v1.Ratsnest"({ limit }) {
    return { edges: JSON.parse(need().listRatsnest(needBoard(), limit ?? 0)) };
  },

  "sharedcopper.board.v1.DecouplingLinks"() {
    return { links: JSON.parse(need().listDecouplingLinks(needBoard())) };
  },

  "sharedcopper.sch.v1.DecouplingLinks"() {
    return { links: JSON.parse(need().schDecouplingLinks(needSch())) as SchDecouplingLink[] };
  },

  "sharedcopper.sch.v1.Parts"() {
    return JSON.parse(need().schParts(needSch()));
  },

  "sharedcopper.sch.v1.PartPins"({ ref, field }) {
    return JSON.parse(need().schPartPins(needSch(), ref, field));
  },

  "sharedcopper.schedit.v1.PlanPins"(plan) {
    return schEdit((c, s) => c.schPlanPins(s, JSON.stringify(plan)));
  },

  "sharedcopper.board.v1.DecouplingCandidates"() {
    return JSON.parse(need().decouplingCandidates(needBoard()));
  },
  "sharedcopper.board.v1.PlacementParts"() {
    return JSON.parse(need().placementParts(needBoard()));
  },

  "sharedcopper.board.v1.MoveFeedback"() {
    const c = need();
    return {
      lines: JSON.parse(c.listLocalRatsnest(needBoard())),
      highlight: JSON.parse(c.viewerHighlight(needViewer())),
    };
  },

  "sharedcopper.viewer.v1.SetGrid"(grid) {
    setGrid(need(), needViewer(), grid);
    surfaces.board.state.grid = grid;
    scheduleFrame(surfaces.board, true);
    return {};
  },

  "sharedcopper.viewer.v1.SetActiveLayer"({ layer }) {
    need().viewerSetActiveLayer(needViewer(), layer);
    scheduleFrame(surfaces.board, true);
    return {};
  },

  "sharedcopper.router.v1.Start"({ x, y, layer, mods }) {
    return edit((c, b) => c.routerStart(b, x, y, layer, mods ?? 0));
  },
  "sharedcopper.router.v1.Move"({ x, y, mods }) {
    return edit((c, b) => c.routerMove(b, x, y, mods ?? 0));
  },
  "sharedcopper.router.v1.Click"({ x, y, mods }) {
    return edit((c, b) => c.routerClick(b, x, y, mods ?? 0));
  },
  "sharedcopper.router.v1.Finish"() {
    return edit((c, b) => c.routerFinish(b));
  },
  "sharedcopper.router.v1.Cancel"() {
    return edit((c, b) => c.routerCancel(b));
  },
  "sharedcopper.router.v1.UndoSegment"() {
    return edit((c, b) => c.routerUndoSegment(b));
  },
  "sharedcopper.router.v1.ContinueFromEnd"() {
    return edit((c, b) => c.routerContinueFromEnd(b));
  },
  "sharedcopper.router.v1.AttemptFinish"() {
    return edit((c, b) => c.routerAttemptFinish(b));
  },
  "sharedcopper.router.v1.RouteSelected"({ kiids, kind }) {
    const k = { route: 0, otherEnd: 1, autoroute: 2 }[kind];
    return edit((c, b) => c.routerRouteSelected(b, JSON.stringify(kiids), k));
  },
  "sharedcopper.router.v1.RouteSelectedNext"() {
    return edit((c, b) => c.routerRouteSelectedNext(b));
  },
  "sharedcopper.router.v1.RouteSelectedSkip"() {
    return edit((c, b) => c.routerRouteSelectedSkip(b));
  },
  "sharedcopper.router.v1.OptimizeSelected"({ kiids }) {
    return edit((c, b) => c.routerOptimizeSelected(b, JSON.stringify(kiids)));
  },
  "sharedcopper.router.v1.SpreadTracks"({ kiids }) {
    return edit((c, b) => c.routerSpreadTracks(b, JSON.stringify(kiids)));
  },
  "sharedcopper.router.v1.SwitchLayer"({ layer }) {
    return edit((c, b) => c.routerSwitchLayer(b, layer));
  },
  "sharedcopper.router.v1.PlaceVia"({ type }) {
    return edit((c, b) => c.routerPlaceVia(b, type));
  },
  "sharedcopper.router.v1.PlaceViaStack"({ preset }) {
    return edit((c, b) => c.routerPlaceViaStack(b, preset ?? -1));
  },
  "sharedcopper.router.v1.FlipPosture"() {
    return edit((c, b) => c.routerFlipPosture(b));
  },
  "sharedcopper.router.v1.Configure"(cfg) {
    return edit((c, b) => c.routerConfigure(b, JSON.stringify(cfg)));
  },
  "sharedcopper.router.v1.Info"() {
    return edit((c, b) => c.routerInfo(b));
  },
  "sharedcopper.router.v1.DragBegin"({ x, y, mods, freeAngle, kiids }) {
    return edit((c, b) => c.routerDragBegin(b, x, y, !!freeAngle, mods ?? 0, kiids?.length ? JSON.stringify(kiids) : ""));
  },
  "sharedcopper.router.v1.DragMove"({ x, y, mods }) {
    return edit((c, b) => c.routerDragMove(b, x, y, mods ?? 0));
  },
  "sharedcopper.router.v1.BreakTrack"({ kiid, x, y, mods }) {
    return edit((c, b) => c.routerBreakTrack(b, kiid, x, y, mods ?? 0));
  },
  "sharedcopper.router.v1.DragEnd"({ x, y, mods }) {
    return edit((c, b) => c.routerDragEnd(b, x, y, mods ?? 0));
  },
  "sharedcopper.router.v1.DragCancel"() {
    return edit((c, b) => c.routerDragCancel(b));
  },

  async "sharedcopper.fplib.v1.Ensure"({ url, lib }) {
    const c = need();
    const have = fplibs.get(lib);
    if (have !== undefined) return { count: have, cached: true };
    const res = await fetch(url);
    if (!res.ok) throw new Error(`library ${lib}: HTTP ${res.status}`);
    const bundle = (await res.json()) as { footprints: Record<string, string> };
    const dir = `${LIB_ROOT.footprint}/${lib}.pretty`;
    c.FS.mkdirTree(dir);
    const names = Object.keys(bundle.footprints);
    for (const name of names) c.FS.writeFile(`${dir}/${name}.kicad_mod`, bundle.footprints[name]);
    fplibs.set(lib, names.length);
    return { count: names.length, cached: false };
  },
  async "sharedcopper.symlib.v1.Ensure"({ url, lib }) {
    const c = need();
    const have = symlibs.get(lib);
    if (have !== undefined) return { count: have, cached: true };
    const res = await fetch(url);
    if (!res.ok) throw new Error(`library ${lib}: HTTP ${res.status}`);
    const bundle = (await res.json()) as { symbols: Record<string, string> };
    const dir = `${LIB_ROOT.symbol}/${lib}.kicad_symdir`;
    c.FS.mkdirTree(dir);
    const names = Object.keys(bundle.symbols);
    for (const name of names) c.FS.writeFile(`${dir}/${name}.kicad_sym`, bundle.symbols[name]);
    symlibs.set(lib, names.length);
    return { count: names.length, cached: false };
  },
  "sharedcopper.symlib.v1.Preview"({ lib, name, unit, bodyStyle }) {
    return { preview: JSON.parse(need().schLibSymbolPreview(libPath("symbol", lib), lib, name, unit ?? 1, bodyStyle ?? 1)) };
  },
  "sharedcopper.schprops.v1.Get"({ kiid }) {
    return JSON.parse(need().schItemProperties(needSch(), kiid));
  },
  "sharedcopper.schedit.v1.SetField"({ kiid, field }) {
    return schEdit((c, s) => c.schEditSetField(s, kiid, JSON.stringify(field)));
  },
  "sharedcopper.libs.v1.Files"({ scope, files, remove }) {
    const c = need();
    const root = scope === "user" ? USER_LIBS : scope === "org" ? ORG_LIBS : scope === "project" ? (sch ? c.schProjectDir(sch) : PROJECT_LIBS) : LIB_ROOT[scope];
    putFiles(root, files, remove);
    if (scope === "project") takeDrawingSheets(files, remove);
    if (scope === "org") c.setEnv("SHAREDCOPPER_ORG_LIBS", ORG_LIBS);
    c.libFilesChanged?.();
    return {};
  },
  "sharedcopper.libs.v1.Read"({ kind, text }) {
    return JSON.parse(need().libTableRead(kind, text));
  },
  "sharedcopper.libs.v1.Write"({ kind, rows }) {
    return JSON.parse(need().libTableWrite(kind, JSON.stringify(rows)));
  },
  "sharedcopper.libs.v1.Status"({ kind, rows }) {
    return JSON.parse(need().libTableStatus(kind, sch, libRoot(kind), JSON.stringify(rows)));
  },
  "sharedcopper.libs.v1.Check"({ kind, files, library }) {
    const root = "/libcheck";
    putFiles(root, files, []);
    try {
      return JSON.parse(need().libCheck(kind, `${root}/${library}`));
    } finally {
      putFiles(root, {}, Object.keys(files));
    }
  },
  "sharedcopper.libs.v1.RowFor"({ kind, uri }) {
    return JSON.parse(need().libTableRowFor(kind, uri));
  },
  "sharedcopper.libs.v1.Find"({ kind, nickname }) {
    return findLib(kind, nickname);
  },
  // (without a schematic open there is no project: the user's own libraries)
  "sharedcopper.libs.v1.Footprints"() {
    return JSON.parse(need().libFootprintCatalog(sch, LIB_ROOT.footprint));
  },
  "sharedcopper.libs.v1.Symbols"() {
    return JSON.parse(need().libSymbolCatalog(sch, LIB_ROOT.symbol));
  },
  "sharedcopper.libs.v1.SymbolUses"() {
    return JSON.parse(need().libSymbolUses(sch, LIB_ROOT.symbol));
  },
  "sharedcopper.libs.v1.DesignBlocks"() {
    return JSON.parse(need().libDesignBlockCatalog(sch));
  },
  "sharedcopper.blocks.v1.Meta"(meta) {
    return JSON.parse(need().designBlockMeta(JSON.stringify(meta)));
  },
  "sharedcopper.blocks.v1.Layout"({ kiids }) {
    return JSON.parse(need().boardBlockText(needBoard(), JSON.stringify(kiids)));
  },
  "sharedcopper.blocks.v1.Sheet"({ kiids }) {
    return JSON.parse(need().schBlockText(needSch(), JSON.stringify(kiids)));
  },
  "sharedcopper.blocks.v1.LayoutPreview"(block) {
    return JSON.parse(need().boardBlockPreview(sch, JSON.stringify(block)));
  },
  "sharedcopper.blocks.v1.SheetPreview"(block) {
    return JSON.parse(need().schBlockPreview(needSch(), JSON.stringify(block)));
  },
  "sharedcopper.fplib.v1.Preview"({ lib, name }) {
    const preview = JSON.parse(need().footprintPreview(libPath("footprint", lib), name)) as FootprintPreview;
    // (the core names the library by its folder; its nickname can differ)
    return { preview: preview.ok ? { ...preview, lib } : preview };
  },
  "sharedcopper.board.v1.MicrowaveShape"(shape) {
    return JSON.parse(need().boardMicrowaveShape(needBoard(), JSON.stringify(shape))) as MicrowaveShapeInfo;
  },
  "sharedcopper.edit.v1.AddMicrowaveShape"(shape) {
    return edit((c, b) => c.boardAddMicrowaveShape(b, JSON.stringify(shape)));
  },
  "sharedcopper.edit.v1.AddFootprint"({ lib, name, x, y, rotation, side }) {
    return edit((c, b) => c.editAddFootprint(b, libPath("footprint", lib), name, x, y, JSON.stringify({ lib, rotation: rotation ?? 0, side: side ?? "front" })));
  },
  // (with the project's schematic open, its libraries too: lib_tables.h)
  "sharedcopper.edit.v1.UpdateFootprint"({ kiid }) {
    return edit((c, b) => c.editExchangeFootprints(b, LIB_ROOT.footprint, JSON.stringify({ mode: "update", exchanges: [{ kiid }], ...(sch ? { sch } : {}) })));
  },
  "sharedcopper.edit.v1.ExchangeFootprints"(request) {
    return edit((c, b) => c.editExchangeFootprints(b, LIB_ROOT.footprint, JSON.stringify({ ...request, ...(sch ? { sch } : {}) })));
  },
  "sharedcopper.edit.v1.FootprintInfo"(who) {
    return { info: JSON.parse(need().footprintInfo(needBoard(), "kiid" in who ? who.kiid : who.ref)) };
  },
  "sharedcopper.edit.v1.CompareFootprint"({ kiid }) {
    return JSON.parse(need().compareFootprint(needBoard(), sch, kiid, LIB_ROOT.footprint));
  },
  "sharedcopper.edit.v1.FootprintParts"(request) {
    return JSON.parse(need().boardLibraryParts(needBoard(), JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.LinkFootprints"(request) {
    return edit((c, b) => c.boardLinkParts(b, JSON.stringify(request)));
  },
  "sharedcopper.edit.v1.FootprintLibId"({ kiid }) {
    return { id: JSON.parse(need().footprintLibId(needBoard(), kiid)) };
  },

  "sharedcopper.board.v1.Nets"() {
    return { nets: JSON.parse(need().listNets(needBoard())) };
  },
  "sharedcopper.zone.v1.Defaults"({ layer }) {
    return { settings: JSON.parse(need().zoneDefaults(needBoard(), layer)) };
  },
  "sharedcopper.zone.v1.Info"({ kiid }) {
    return { info: JSON.parse(need().zoneInfo(needBoard(), kiid)) };
  },
  "sharedcopper.pcbdraw.v1.Tool"(req) {
    return edit((c, b) => c.pcbDrawTool(b, JSON.stringify(req)));
  },
  "sharedcopper.pcbdraw.v1.Event"(req) {
    return edit((c, b) => c.pcbDrawEvent(b, JSON.stringify(req)));
  },
  "sharedcopper.pcbdraw.v1.Layer"({ layer }) {
    return edit((c, b) => c.pcbDrawLayer(b, layer));
  },
  "sharedcopper.pcbdraw.v1.Dialog"(req) {
    return edit((c, b) => c.pcbDrawDialog(b, JSON.stringify(req)));
  },
  // (the ruler is in the board's view: a frame after each call)
  "sharedcopper.constraints.v1.Do"(req) {
    surfaces.board.state.constraints = true;
    return edit((c, b) => c.pcbConstraints(b, JSON.stringify(req)));
  },
  "sharedcopper.pcbmeasure.v1.Start"(req) {
    return edit((c, b) => c.pcbMeasureStart(b, JSON.stringify(req)));
  },
  "sharedcopper.pcbmeasure.v1.Event"(req) {
    return edit((c, b) => c.pcbMeasureEvent(b, JSON.stringify(req)));
  },
  "sharedcopper.pcbmeasure.v1.Stop"() {
    return edit((c, b) => c.pcbMeasureStop(b));
  },
  "sharedcopper.pcbdraw.v1.State"() {
    return JSON.parse(need().pcbDrawState(needBoard()));
  },
  "sharedcopper.pcbdraw.v1.ImportGraphicsSetup"() {
    return JSON.parse(need().pcbImportGraphicsSetup(needBoard()));
  },
  "sharedcopper.pointedit.v1.Begin"() {
    // A frame only when handles show or go (a selection change of other items draws nothing new)
    const r = JSON.parse(need().pointEditBegin(needBoard())) as PointEditResult;
    if (r.active || pointEditShown) scheduleFrame(surfaces.board);
    pointEditShown = r.active;
    return r;
  },
  "sharedcopper.pointedit.v1.Event"(req) {
    const r = edit<PointEditResult>((c, b) => c.pointEditEvent(b, JSON.stringify(req)));
    pointEditShown = r.active;
    return r;
  },
  "sharedcopper.pointedit.v1.End"() {
    need().pointEditEnd(needBoard());
    if (pointEditShown) scheduleFrame(surfaces.board);
    pointEditShown = false;
    return {};
  },
  "sharedcopper.zone.v1.DrawBegin"({ x, y, settings }) {
    return JSON.parse(need().zoneDrawBegin(needBoard(), x, y, JSON.stringify(settings)));
  },
  "sharedcopper.zone.v1.DrawMove"({ x, y, mods }) {
    return JSON.parse(need().zoneDrawMove(needBoard(), x, y, mods ?? 0));
  },
  "sharedcopper.zone.v1.DrawClick"({ x, y, mods }) {
    return edit((c, b) => c.zoneDrawClick(b, x, y, mods ?? 0));
  },
  "sharedcopper.zone.v1.DrawUndo"() {
    return JSON.parse(need().zoneDrawUndo(needBoard()));
  },
  "sharedcopper.zone.v1.DrawFinish"() {
    return edit((c, b) => c.zoneDrawFinish(b));
  },
  "sharedcopper.zone.v1.DrawCancel"() {
    return JSON.parse(need().zoneDrawCancel(needBoard()));
  },
  "sharedcopper.zone.v1.DrawMode"({ mode }) {
    return JSON.parse(need().zoneDrawMode(needBoard(), mode));
  },
  "sharedcopper.zone.v1.SetSettings"({ kiid, settings, refill }) {
    return edit((c, b) => c.zoneSetSettings(b, kiid, JSON.stringify(settings), refill));
  },
  "sharedcopper.zone.v1.SetOutline"({ kiid, outline, holes, refill }) {
    return edit((c, b) => c.zoneSetOutline(b, kiid, JSON.stringify({ outline, holes: holes ?? [] }), refill));
  },
  "sharedcopper.zone.v1.Fill"({ kiids, unfill }) {
    return edit((c, b) => c.zoneFill(b, JSON.stringify(kiids), !!unfill));
  },
  "sharedcopper.zone.v1.FillCost"({ kiids, costs }) {
    return JSON.parse(need().zoneFillCost(needBoard(), JSON.stringify(kiids), JSON.stringify(costs)));
  },
  "sharedcopper.zone.v1.FromItems"(request) {
    return edit((c, b) => c.zonesFromItems(b, JSON.stringify(request)));
  },
  "sharedcopper.zone.v1.RefillStale"({ ops, ...options }) {
    return edit((c, b) => c.zoneRefillStale(b, JSON.stringify(ops), JSON.stringify(options)));
  },
  "sharedcopper.zone.v1.List"() {
    return JSON.parse(need().zoneList(needBoard()));
  },
  "sharedcopper.zone.v1.Priority"({ kiid, move }) {
    return edit((c, b) => c.zonePriority(b, kiid, move));
  },
  "sharedcopper.zone.v1.Reorder"({ kiid, move, among }) {
    return edit((c, b) => c.zoneReorder(b, kiid, move, JSON.stringify(among)));
  },
  "sharedcopper.zone.v1.AutoPriorities"() {
    return edit((c, b) => c.zoneAutoPriorities(b));
  },
  "sharedcopper.zone.v1.Merge"({ kiids }) {
    return edit((c, b) => c.zoneMerge(b, JSON.stringify(kiids)));
  },
  "sharedcopper.zone.v1.Duplicate"({ kiid, settings }) {
    return edit((c, b) => c.zoneDuplicate(b, kiid, JSON.stringify(settings)));
  },
  "sharedcopper.zone.v1.PlacementSources"() {
    return JSON.parse(need().zonePlacementSources(needBoard()));
  },
  "sharedcopper.zone.v1.PotentialAreas"() {
    return JSON.parse(need().zonePotentialAreas(needBoard()));
  },
  "sharedcopper.zone.v1.GenerateAreas"(req) {
    return edit((c, b) => c.zoneGenerateAreas(b, JSON.stringify(req)));
  },

  // KiCad's selection tool in the core (selection.h); the core keeps the selection across canvases
  "sharedcopper.select.v1.Configure"(cfg) {
    return edit((c, b) => c.selectionConfigure(b, JSON.stringify(cfg)));
  },
  "sharedcopper.select.v1.Click"({ x, y, mods }) {
    return edit((c, b) => c.selectionClick(b, x, y, mods));
  },
  "sharedcopper.select.v1.Disambiguate"({ x, y, mods }) {
    return edit((c, b) => c.selectionDisambiguate(b, x, y, mods));
  },
  "sharedcopper.select.v1.Choose"(choice) {
    return edit((c, b) => c.selectionChoose(b, JSON.stringify(choice)));
  },
  "sharedcopper.select.v1.Brighten"({ kiids }) {
    return edit((c, b) => c.selectionBrighten(b, JSON.stringify(kiids)));
  },
  "sharedcopper.select.v1.Deletable"(at) {
    return edit((c, b) => c.selectionDeletable(b, JSON.stringify(at)));
  },
  "sharedcopper.select.v1.DoubleClick"({ x, y, mods }) {
    return edit((c, b) => c.selectionDoubleClick(b, x, y, mods));
  },
  "sharedcopper.select.v1.DragStart"({ x, y, mods }) {
    return edit((c, b) => c.selectionDragStart(b, x, y, mods));
  },
  "sharedcopper.select.v1.AreaMove"({ x, y }) {
    return edit((c, b) => c.selectionAreaMove(b, x, y));
  },
  "sharedcopper.select.v1.AreaEnd"({ x, y }) {
    return edit((c, b) => c.selectionAreaEnd(b, x, y));
  },
  "sharedcopper.select.v1.Lasso"({ points, end }) {
    return edit((c, b) => c.selectionLasso(b, JSON.stringify(points), end));
  },
  "sharedcopper.select.v1.Cancel"() {
    return edit((c, b) => c.selectionCancel(b));
  },
  "sharedcopper.select.v1.EnterGroup"() {
    return edit((c, b) => c.selectionEnterGroup(b));
  },
  "sharedcopper.select.v1.LeaveGroup"() {
    return edit((c, b) => c.selectionLeaveGroup(b));
  },
  "sharedcopper.select.v1.Set"({ kiids }) {
    return edit((c, b) => c.selectionSet(b, JSON.stringify(kiids)));
  },
  "sharedcopper.select.v1.Get"() {
    return JSON.parse(need().selectionGet(needBoard()));
  },
  "sharedcopper.select.v1.ExpandConnection"() {
    return edit((c, b) => c.selectionExpandConnection(b));
  },
  "sharedcopper.select.v1.ForAction"({ action, x, y }) {
    return edit((c, b) => c.selectionForAction(b, action, x, y));
  },
  "sharedcopper.select.v1.Command"({ command, x, y }) {
    return edit((c, b) => c.selectionCommand(b, command, x, y));
  },
  "sharedcopper.select.v1.EndAction"() {
    return edit((c, b) => c.selectionEndAction(b));
  },
  "sharedcopper.select.v1.Candidates"({ x, y }) {
    return { items: JSON.parse(need().selectionCandidates(needBoard(), x, y)) };
  },

  async "sharedcopper.viewer.v1.Attach"(p) {
    const { board: b, width, height, renderer = "cairo" } = p;
    const c = need();
    const s = surfaceOf(p);
    const doc = s.id === "sch" ? b || needSch() : s.id === "symbol" ? needSymLib() : b;
    if (s.id === "board") boardShown = b;
    if (s.id === "sch") schShown = doc;
    // A new viewer for the document already shown keeps the view as the UI left it
    const { previous, fallback } = await frames.attach(
      s,
      { width, height, renderer },
      (key) => createViewer(c, s, doc, width, height, key),
      () => (s.id === "board" ? c.viewerGpuError() : c.schViewerGpuError()),
    );
    if (s.id === "symbol") {
      const { symbol, display } = s.state;
      if (display) c.symViewerSetDisplay(s.viewer, JSON.stringify(display));
      if (symbol) c.symViewerShow(s.viewer, symbol.kiid, symbol.unit, symbol.bodyStyle);
      if (s.state.tools) c.symTool(doc, JSON.stringify(s.state.tools));
    }
    if (s.id === "board" && s.state.grid) setGrid(c, s.viewer, s.state.grid);
    if (s.id === "sch") {
      // The schematic viewer starts on the root sheet: back to the sheet, highlight and selection shown
      const st = s.state;
      if (st.schGrid) c.schViewerSetGrid(s.viewer, st.schGrid);
      if (st.sheet) c.schViewerShowSheet(s.viewer, st.sheet);
      if (st.schNet) c.schViewerHighlightNet(s.viewer, st.schNet);
      if (st.schChain) c.schViewerHighlightChain(s.viewer, st.schChain);
      if (st.selected?.length) c.schSelectionSet(doc, JSON.stringify(st.selected));
    }
    if (p.theme) s.state.options = { ...s.state.options, theme: themeName(c, p.theme) };
    restoreViewer(c, s, previous, width, height);
    // The constraint tool's badges belong to the viewer: a call brings them up in the new one
    if (s.state.constraints && b === board) c.pcbConstraints(b, JSON.stringify({ do: "stop" }));
    return { layers: layers(s), fallback, ...frames.attached(s) };
  },

  "sharedcopper.viewer.v1.Resize"(p) {
    const s = surfaceOf(p);
    needViewer(s);
    frames.resize(s, p.width, p.height);
    return {};
  },

  "sharedcopper.viewer.v1.Layers"(p) {
    return { layers: layers(surfaceOf(p)) };
  },

  "sharedcopper.viewer.v1.LayerPresets"() {
    return { presets: JSON.parse(need().builtinLayerPresets()) as LayerPreset[] };
  },

  "sharedcopper.viewer.v1.SetLayerVisible"(p) {
    const s = surfaceOf(p);
    need().viewerSetLayerVisible(needViewer(s), p.layer, p.visible);
    s.state.layers.set(p.layer, p.visible);
    if (p.layer === s.state.preview) s.state.preview = -1;
    scheduleFrame(s);
    return {};
  },

  "sharedcopper.viewer.v1.PreviewLayer"(p) {
    const s = surfaceOf(p);
    need().viewerPreviewLayer(needViewer(s), p.layer);
    s.state.preview = p.layer;
    scheduleFrame(s);
    return {};
  },

  "sharedcopper.viewer.v1.HitTest"({ x, y }) {
    const item = JSON.parse(need().viewerHitTest(needViewer(), x, y));
    return { item };
  },

  "sharedcopper.viewer.v1.HighlightNet"(request) {
    const s = surfaces.board, json = JSON.stringify(request);
    const r = JSON.parse(need().viewerHighlightNet(needViewer(), json));
    s.state.lit = request.nets.length ? json : undefined;
    scheduleFrame(s);
    return r;
  },

  "sharedcopper.viewer.v1.ShowDiff"(p) {
    const t = performance.now();
    const s = surfaceOf(p);
    const { before, added, removed, changed, conflict } = p;
    const json = JSON.stringify({ added, removed, changed, conflict });
    if (before) s.state.diff = { shown: s.id === "sch" ? shownSch() : boardShown, before, json };
    else delete s.state.diff;
    const r = drawDiff(s, before, json);
    scheduleFrame(s, true);
    return { shapes: r.shapes ?? 0, bbox: r.bbox ?? null, ms: performance.now() - t };
  },

  "sharedcopper.viewer.v1.Configure"(p) {
    const s = surfaceOf(p);
    const { surface: _surface, theme, ...rest } = p;
    const options = theme ? { ...rest, theme: themeName(need(), theme) } : rest;
    need().viewerConfigure(needViewer(s), JSON.stringify(options));
    s.state.options = { ...s.state.options, ...options };
    scheduleFrame(s, true);
    return {};
  },

  "sharedcopper.viewer.v1.SetViewport"(p) {
    const s = surfaceOf(p);
    needViewer(s);
    return { camera: frames.setViewport(s, p) };
  },

  "sharedcopper.viewer.v1.WhenDrawn"(p) {
    return frames.whenDrawn(surfaceOf(p));
  },

  "sharedcopper.viewer.v1.Snapshot"(p) {
    const s = surfaceOf(p);
    needViewer(s);
    return frames.snapshot(s);
  },

  // ---- Schematics (a project's sheets, eeschema's engine; drawn on the "sch" surface)
  "sharedcopper.sch.v1.Open"({ files, root }) {
    const c = need();
    if (sch) {
      c.schFree(sch); // frees its viewers too
      resetSurface(surfaces.sch);
      sch = 0;
    }
    const t = performance.now();
    const bytes: Record<string, Uint8Array> = {};
    for (const [path, data] of Object.entries(files)) bytes[path] = new Uint8Array(data);
    sch = c.schLoad(bytes, root);
    schRoot = root;
    schShown = 0;
    takeDrawingSheets(files, [...drawingSheets.keys()].filter((path) => !(path in files)));
    attachDecoupling();
    return { sch, sheets: JSON.parse(c.schSheets(sch)) as SheetInfo[], loadMs: performance.now() - t };
  },

  "sharedcopper.sch.v1.Close"() {
    if (sch) {
      need().schFree(sch);
      resetSurface(surfaces.sch);
      sch = 0;
    }
    return {};
  },

  "sharedcopper.sch.v1.OpenVersion"({ sheets }) {
    const c = need();
    const t = performance.now();
    const files = projectFilesOf(needSch());
    const enc = new TextEncoder();
    for (const [path, text] of Object.entries(JSON.parse(new TextDecoder().decode(sheets)) as Record<string, string>)) files[path] = enc.encode(text);
    const version = c.schLoad(files, schRoot);
    return { sch: version, sheets: JSON.parse(c.schSheets(version)) as SheetInfo[], loadMs: performance.now() - t };
  },

  "sharedcopper.sch.v1.CloseVersion"({ sch: version }) {
    if (version === sch) throw new Error("CloseVersion: that is the live schematic");
    if (surfaces.sch.viewer && version === schShown) throw new Error("CloseVersion: the canvas still shows that version");
    dropDiffFrom(surfaces.sch, version);
    need().schFree(version);
    return {};
  },

  "sharedcopper.sch.v1.ShowSheet"({ path }) {
    const c = need();
    const s = surfaces.sch;
    if (!c.schViewerShowSheet(needViewer(s), path)) throw new Error(`no sheet ${path}`);
    s.state.sheet = path;
    s.state.selected = [];
    // The highlight carries over to the new sheet (the core reapplies it), as in eeschema
    scheduleFrame(s, true);
    return { sheet: JSON.parse(c.schViewerSheet(s.viewer)) as SheetInfo, camera: camera(s) };
  },

  "sharedcopper.sch.v1.SetGrid"({ size }) {
    surfaces.sch.state.schGrid = size;
    need().schViewerSetGrid(needViewer(surfaces.sch), size);
    return {};
  },

  "sharedcopper.sch.v1.HitTest"({ x, y }) {
    return { item: JSON.parse(need().viewerHitTest(needViewer(surfaces.sch), x, y)) as SchHit | null };
  },

  "sharedcopper.sch.v1.HighlightNet"({ net }) {
    const s = surfaces.sch;
    const r = JSON.parse(need().schViewerHighlightNet(needViewer(s), net));
    s.state.schNet = net;
    s.state.schChain = undefined;
    scheduleFrame(s);
    return r;
  },

  "sharedcopper.sch.v1.HighlightChain"(chain) {
    const s = surfaces.sch, json = JSON.stringify(chain);
    const r = JSON.parse(need().schViewerHighlightChain(needViewer(s), json));
    if (r.ok) {
      s.state.schNet = "";
      s.state.schChain = json;
      scheduleFrame(s);
    }
    return r;
  },

  "sharedcopper.sch.v1.Select"({ uuids }) {
    // The cross-probe target is eeschema's selection (its selection tool), as eeschema selects it
    const s = surfaces.sch;
    needViewer(s);
    need().schSelectionSet(shownSch(), JSON.stringify(uuids));
    s.state.selected = uuids;
    scheduleFrame(s);
    return {};
  },

  "sharedcopper.sch.v1.FindSymbols"({ refs }) {
    return { symbols: JSON.parse(need().schFindSymbols(shownSch(), JSON.stringify(refs))) as SymbolPlace[] };
  },

  "sharedcopper.sch.v1.NetSheets"({ net }) {
    return { sheets: (JSON.parse(need().schNetSheets(shownSch(), net)) as { sheets: string[] }).sheets };
  },
};

self.onmessage = async (event: MessageEvent<Envelope>) => {
  const { id, type, payload } = event.data;
  if (type === "sharedcopper.edit.v1.DragMove" || type === "sharedcopper.edit.v1.DragTo") {
    try {
      const c = need(), b = needBoard();
      const to = payload as { dx: number; dy: number } | { x: number; y: number; mods: number };
      const at = "dx" in to ? c.editDragMove(b, to.dx, to.dy) : c.editDragTo(b, to.x, to.y, to.mods);
      if (at) {
        const [dx, dy, ...box] = JSON.parse(at) as number[];
        emit("sharedcopper.edit.v1.DragAt", { dx, dy, ...(box.length === 4 ? { bbox: box as [number, number, number, number] } : {}) });
      }
      scheduleFrame(surfaces.board);
    } catch (e) {
      emit("sharedcopper.core.v1.Log", { level: "error", text: String(e) });
    }
    return;
  }
  if (type === "sharedcopper.schedit.v1.MoveTo") {
    const { x, y, snap } = payload as { x: number; y: number; snap: boolean };
    try {
      need().schMoveTo(needSch(), x, y, snap);
      scheduleFrame(surfaces.sch);
    } catch (e) {
      emit("sharedcopper.core.v1.Log", { level: "error", text: String(e) });
    }
    return;
  }
  if (type === "sharedcopper.symtool.v1.Follow") {
    try {
      need().symTool(needSymLib(), JSON.stringify(payload));
      scheduleFrame(surfaces.symbol);
    } catch (e) {
      emit("sharedcopper.core.v1.Log", { level: "error", text: String(e) });
    }
    return;
  }
  if (type === "sharedcopper.schdraw.v1.Motion") {
    const { x, y, snap } = payload as { x: number; y: number; snap: boolean };
    try {
      need().schDrawMotion(needSch(), x, y, snap);
      scheduleFrame(surfaces.sch);
    } catch (e) {
      emit("sharedcopper.core.v1.Log", { level: "error", text: String(e) });
    }
    return;
  }
  if (type === "sharedcopper.viewer.v1.Camera" || type === "sharedcopper.viewer.v1.PointerReach") {
    try {
      if (type === "sharedcopper.viewer.v1.Camera") {
        const op = payload as CameraOp;
        frames.applyCamera(surfaceOf(op), op);
      } else frames.applyReach(payload as Notifications["sharedcopper.viewer.v1.PointerReach"]);
    } catch (e) {
      emit("sharedcopper.core.v1.Log", { level: "error", text: String(e) });
    }
    return;
  }
  const handler = handlers[type as keyof typeof handlers] as ((p: unknown) => unknown) | undefined;
  try {
    if (!handler) throw new Error(`unknown message type ${type}`);
    const result = await handler(payload);
    const transfer =
      type === "sharedcopper.viewer.v1.Snapshot"
        ? [(result as { rgba: ArrayBuffer }).rgba]
        : type === "sharedcopper.board.v1.Save" || type === "sharedcopper.board3d.v1.Scene" || type === "sharedcopper.board3d.v1.FootprintScene"
          ? [(result as { data: ArrayBuffer }).data]
          : type === "sharedcopper.board3d.v1.RenderStep" && (result as { image: BoardRenderImage | null }).image
            ? [(result as { image: BoardRenderImage }).image.data.buffer]
            : [];
    self.postMessage({ id, type, payload: result } satisfies Envelope, transfer);
  } catch (e) {
    self.postMessage(failure(id, type, e));
  }
};

export type { Requests };
