// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The core Worker: runs KiCad's core (kicad-web-core, Embind) and draws the board viewer into an
// OffscreenCanvas of its own. Core calls are synchronous and block on KiCad's thread pool, which is
// legal here and never on the page's main thread.
//
// Camera ops arrive as notifications and only mark the frame dirty; one frame per animation tick
// draws everything that accumulated, so a slow frame never queues up a backlog of frames.
//
// Each frame leaves as an ImageBitmap (transferToImageBitmap, in the task that drew it) inside the
// Frame event, with the camera it was drawn with and the newest camera op it includes. The UI shows
// the image and drops the CSS transform for those ops in one task, so image and transform always
// change in the same rendering update. (The canvas used to be the page's, transferred here: the
// Worker then presented on its own schedule and the UI moved the transform when the separate Frame
// message landed, so for a frame or two a zoom showed twice or not at all.)
//
// Two renderers (protocol.ts Renderer): KiCad's Cairo GAL renders into a pixel buffer that is
// blitted into a 2D canvas, or KiCad's GPU canvas (GAL_MODERN) draws on WebGPU straight into the
// canvas, its render loop running one step per frame on this thread (placement A, gpu.ts). Any
// WebGPU failure tells the UI (RendererLost), which attaches again with Cairo.

/// <reference lib="webworker" />

import { createGpu, readCanvas, withGpuErrors, type GpuState } from "./gpu";
import { fetchFontIndex, fontFetcher, installFontIndex } from "./fonts";
import { fetchWasm } from "./wasm-fetch";
import type {
  BoardRenderImage,
  BoardStats,
  Camera,
  CameraOp,
  EditResult,
  Envelope,
  FootprintModels,
  Events,
  FootprintPreview,
  FrameStats,
  LayerInfo,
  OnSurface,
  Renderer,
  RequestOf,
  Requests,
  RequestType,
  ResponseOf,
  SchAnnotateOptions,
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
  TextDialog,
  DimensionDialog,
  ReferenceImageDialog,
  ViaStitchDialog,
  ViaStitchPreview,
  BoardRemovals,
  BoardSetup,
  FieldsTable,
  PcbFindHit,
  PcbBoardStats,
  InspectionReport,
  PcbNetRow,
  UpdatePcbOptions,
  UpdatePcbResult,
  UpdateSchematicOptions,
  UpdateSchematicResult,
  ViewerOptions,
} from "./protocol";
import type { PcbDrcReport } from "./collab/protocol";

declare const self: DedicatedWorkerGlobalScope;

/** The Embind surface of kicad-web-core.mjs we use (core-harness/src/embind.cpp). */
interface KiCadCore {
  FS: {
    mkdirTree(path: string): void;
    writeFile(path: string, data: string | Uint8Array): void;
    unlink(path: string): void;
    rmdir(path: string): void;
    readdir(path: string): string[];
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
  viewerBackend(viewer: number): string;
  viewerFree(viewer: number): void;
  viewerResize(viewer: number, width: number, height: number): void;
  viewerZoomFit(viewer: number): void;
  viewerPan(viewer: number, dx: number, dy: number): void;
  viewerZoom(viewer: number, factor: number, x: number, y: number): void;
  viewerSetViewport(viewer: number, x0: number, y0: number, nmPerPixel: number): void;
  viewerCamera(viewer: number): string;
  viewerRender(viewer: number, force: boolean): boolean;
  viewerPixels(viewer: number): Uint8Array;
  viewerFrameStats(viewer: number): string;
  viewerLayers(viewer: number): string;
  viewerSetLayerVisible(viewer: number, layer: number, visible: boolean): void;
  viewerPreviewLayer(viewer: number, layer: number): void;
  viewerHitTest(viewer: number, x: number, y: number): string;
  viewerHighlightNet(viewer: number, net: number): void;
  viewerShowDiff(viewer: number, before: number, json: string): string;
  viewerHighlight(viewer: number): string;
  viewerConfigure(viewer: number, json: string): void;
  saveBoard(board: number): Uint8Array;
  collabSave(board: number): Uint8Array;
  listItems(board: number, cls: string, limit: number): string;
  collabApply(board: number, opsJson: string, capture: boolean): string;
  collabStateOf(board: number, kiid: string): string;
  collabFingerprint(board: number, kiid: string): string;
  editDragBegin(board: number, kiidsJson: string): string;
  editDragMove(board: number, dx: number, dy: number): string;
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
  boardTeardropsInfo(board: number): string;
  boardEditTeardrops(board: number, json: string): string;
  drcLibraryNeeds(board: number, sch: number, libRoot: string): string;
  pcbDrcRun(board: number, sch: number, optsJson: string): string;
  pcbDrcReport(board: number): string;
  pcbDrcShow(board: number, json: string): string;
  pcbDrcClear(board: number): void;
  pcbDrcExclude(board: number, json: string): string;
  pcbDrcSaveReport(board: number, json: string): string;
  boardViaStitchPreview(board: number, json: string): string;
  boardViaStitchProperties(board: number, json: string): string;
  boardSetViaStitchProperties(board: number, json: string): string;
  boardExcludeStitchVias(board: number, json: string): string;
  boardClearStitchExclusions(board: number, json: string): string;
  pcbFind(board: number, json: string): string;
  pcbFindShow(board: number, json: string): string;
  pcbNetInspector(board: number): string;
  pcbNetRename(board: number, json: string): string;
  pcbNetDelete(board: number, json: string): string;
  pcbBoardStatistics(board: number, json: string): string;
  pcbConstraints(board: number, json: string): string;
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
  boardReferenceImageProperties(board: number, json: string): string;
  boardSetReferenceImageProperties(board: number, json: string): string;
  boardPadSettings(board: number, json: string): string;
  itemInfo(board: number, kiid: string): string;
  listRatsnest(board: number, limit: number): string;
  listLocalRatsnest(board: number): string;
  listDecouplingLinks(board: number): string;
  decouplingCandidates(board: number): string;
  editSetFields(board: number, changesJson: string): string;
  schDecouplingLinks(sch: number): string;
  projectDecouplingAttach(sch: number, board: number): void;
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
  routerSwitchLayer(board: number, layer: number): string;
  routerPlaceVia(board: number, type: number): string;
  routerFlipPosture(board: number): string;
  routerConfigure(board: number, json: string): string;
  routerInfo(board: number): string;
  routerDragBegin(board: number, x: number, y: number, freeAngle: boolean, mods: number, kiidsJson: string): string;
  routerDragMove(board: number, x: number, y: number, mods: number): string;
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
  zoneRefillStale(board: number, opsJson: string, exceptJson: string): string;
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
  editAddFootprint(board: number, libDir: string, name: string, x: number, y: number, optsJson: string): string;
  editExchangeFootprints(board: number, libRoot: string, requestJson: string): string;
  projectUpdatePcbDefaults(): string;
  projectFootprintLibs(sch: number, libRoot: string): string;
  projectUpdatePcb(board: number, sch: number, libRoot: string, optsJson: string, dryRun: boolean): string;
  projectSwaps(board: number, sch: number): string;
  projectFollowSwaps(board: number, sch: number, requestJson: string): string;
  projectUpdateSchematicDefaults(): string;
  projectUpdateSchematic(sch: number, board: number, optsJson: string, dryRun: boolean): string;
  projectRelinkFootprints(board: number, sch: number, libRoot: string): string;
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
  editApplyBlockLayout(board: number, sch: number, kiidsJson: string): string;
  libSymbolCatalog(sch: number, libRoot: string): string;
  /** Not in kicad-web-board, which has no schematic half: only that keeps what it read of a library. */
  libFilesChanged?(): void;
  schProjectDir(sch: number): string;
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
  editLock(board: number, kiidsJson: string, mode: string): string;
  editGroup(board: number, action: string, kiidsJson: string, name: string): string;
  editCopy(board: number, kiidsJson: string): string;
  editPaste(board: number, text: string, x: number, y: number, mode: string): string;
  editPasteDrag(board: number, text: string, x: number, y: number, mode: string): string;
  editAlign(board: number, kiidsJson: string, mode: string, x: number, y: number): string;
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
  selectionCancel(board: number): string;
  selectionEnterGroup(board: number): string;
  selectionLeaveGroup(board: number): string;
  selectionSet(board: number, kiidsJson: string): string;
  selectionGet(board: number): string;
  selectionExpandConnection(board: number): string;
  selectionForAction(board: number, action: string, x: number, y: number): string;
  selectionEndAction(board: number): string;
  selectionCandidates(board: number, x: number, y: number): string;
  schLoad(files: Record<string, Uint8Array>, root: string): number;
  schFree(sch: number): void;
  schSheets(sch: number): string;
  schFindSymbols(sch: number, refsJson: string): string;
  schNetSheets(sch: number, net: string): string;
  schViewerCreate(sch: number, width: number, height: number): number;
  schViewerCreateGpu(sch: number, width: number, height: number, canvasKey: number): number;
  schViewerGpuError(): string;
  schViewerShowSheet(viewer: number, path: string): boolean;
  schViewerSheet(viewer: number): string;
  schViewerHighlightNet(viewer: number, net: string): void;
  schCollabApply(sch: number, opsJson: string, capture: boolean): string;
  schCollabStateOf(sch: number, kiid: string): string;
  schCollabSave(sch: number): string;
  schListItems(sch: number, file: string, limit: number): string;
  fpLibLoad(json: string): number;
  fpLibError(): string;
  fpLibFree(lib: number): void;
  fpLibSave(lib: number): string;
  fpLibApply(lib: number, opsJson: string, capture: boolean): string;
  fpLibStateOf(lib: number, kiid: string): string;
  fpLibFootprints(lib: number): string;
  fpLibEdit(lib: number, json: string): string;
  fpLibBoard(lib: number): number;
  fpLibShow(lib: number, kiid: string): boolean;
  fpPadTable(lib: number, json: string): string;
  fpPadsAlong(lib: number, json: string): string;
  fpRenumberPads(lib: number, json: string): string;
  fpEditPadShapes(lib: number, json: string): string;
  fpEditedPad(lib: number): string;
  fpProperties(lib: number, json: string): string;
  symLibLoad(json: string): number;
  symLibError(): string;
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
  schSelectionAreaEnd(sch: number, x: number, y: number): string;
  schSelectionCancel(sch: number): string;
  schSelectionSet(sch: number, kiidsJson: string): string;
  schSelectionGet(sch: number): string;
  schSelectionEnterGroup(sch: number): string;
  schSelectionLeaveGroup(sch: number): string;
  schMoveBegin(sch: number, drag: boolean, x: number, y: number): string;
  schMoveChoose(sch: number, drag: boolean, x: number, y: number, choice: string, more: boolean): string;
  schMoveTo(sch: number, x: number, y: number, snap: boolean): void;
  schMoveEnd(sch: number): string;
  schMoveCancel(sch: number): void;
  schEditRotate(sch: number, clockwise: boolean, x: number, y: number): string;
  schEditMirror(sch: number, vertical: boolean, x: number, y: number): string;
  schEditDeleteSelection(sch: number, x: number, y: number): string;
  schEditGroup(sch: number, action: string, kiidsJson: string, name: string): string;
  schEditSwap(sch: number, kind: string, x: number, y: number): string;
  schEditToggleAttribute(sch: number, name: string, x: number, y: number): string;
  schSelectionActions(sch: number): string;
  schEditSetPinAlt(sch: number, pinKiid: string, alt: string): string;
  schChangeSymbolsInfo(sch: number, json: string): string;
  schChangeSymbols(sch: number, json: string): string;
  schVariants(sch: number): string;
  schVariantEdit(sch: number, json: string): string;
  schSetCurrentVariant(sch: number, name: string): string;
  schSetup(sch: number): string;
  schSetupSet(sch: number, json: string): string;
  schEmbeddedFileAdd(sch: number, json: string): string;
  schEmbeddedFileData(sch: number, name: string): string;
  schNetChainPotentials(sch: number): string;
  schFind(sch: number, json: string): string;
  schReplace(sch: number, json: string): string;
  schReplaceAll(sch: number, json: string): string;
  schNetNavigatorNets(sch: number): string;
  schNetNavigatorNet(sch: number, net: string): string;
  schSheetRename(sch: number, json: string): string;
  schSheetSetPage(sch: number, json: string): string;
  schNetChainCreate(sch: number, json: string): string;
  boardProjectPieces(board: number): string;
  boardProjectPieceSet(board: number, json: string): string;
  boardSetupRemovals(board: number, json: string): string;
  boardSetupStackup(board: number, json: string): string;
  boardEmbeddedFileAdd(board: number, json: string): string;
  boardEmbeddedFileData(board: number, name: string): string;
  schDrawTool(sch: number, tool: string): string;
  schDrawConfigure(sch: number, json: string): string;
  schDrawState(sch: number): string;
  schDrawBegin(sch: number, x: number, y: number, snap: boolean, props: string): string;
  schDrawMotion(sch: number, x: number, y: number, snap: boolean): void;
  schDrawClick(sch: number, x: number, y: number, snap: boolean, double: boolean): string;
  schDrawFinish(sch: number): string;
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
  schClipboardPaste(sch: number, text: string, x: number, y: number): string;
  schBlockText(sch: number, kiidsJson: string): string;
  schBlockPreview(sch: number, json: string): string;
  schBlockPlace(sch: number, json: string, x: number, y: number): string;
  schClipboardDuplicate(sch: number, x: number, y: number): string;
  schAnnotateDefaults(sch: number): string;
  schAnnotate(sch: number, json: string): string;
  schClearAnnotation(sch: number, json: string): string;
  schSheetPins(sch: number, path: string): string;
  schSheetPinsSync(sch: number, json: string): string;
  schErcRun(sch: number): string;
  schErcReport(sch: number): string;
  schErcShow(sch: number, json: string): string;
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

let core: KiCadCore | null = null;
let board = 0;
/** The point editor shows handles on the board (point_edit.h). */
let pointEditShown = false;
/** The board the board surface draws: the live one, or a version from its history (B1). */
let boardShown = 0;
/** The open schematic (a project's sheet hierarchy), drawn on the "sch" surface. */
let sch = 0;
/** The open symbol library, one symbol of which the "symbol" surface draws. */
let symLib = 0;
/** The open footprint library; `board` is then its board, with the footprint shown. */
let fpLib = 0;
let frameCount = 0;
let frameScheduled = false;

/** The WebGPU device (made on first use) and, once WebGPU failed, why: it is not tried again. */
let gpu: GpuState | null = null;
let gpuUnavailable: string | null = null;
let nextCanvasKey = 1;

/**
 * One canvas: the board's or the schematic's (protocol.ts Surface). Each has its own viewer in the
 * core, its own canvas, camera ops and frames; one animation tick draws every surface that changed.
 */
interface SurfaceState {
  id: Surface;
  viewer: number;
  /** What the viewer draws into; never on screen: each frame leaves as an ImageBitmap. */
  canvas: OffscreenCanvas | null;
  ctx: OffscreenCanvasRenderingContext2D | null;
  image: ImageData | null;
  /** Newest camera op applied (the UI numbers them page-wide; only ever grows). */
  lastSeq: number;
  /** A frame is due at the next tick (forced: even if the core thinks nothing changed). */
  due: boolean;
  force: boolean;
  /** WhenDrawn answers waiting for the due frame. */
  whenDrawn: (() => void)[];
  /** Camera ops that arrived while a viewer was being attached: applied to the new one. */
  heldOps: CameraOp[];
  renderer: Renderer;
  /** Key of the canvas the GPU viewer draws into, in gpu.canvases. */
  canvasKey: number;
  rendererLostSent: boolean;
  /** What the UI set on the viewer, replayed when it attaches a new canvas for the same document. */
  state: {
    layers: Map<number, boolean>;
    preview: number;
    net: number;
    options: ViewerOptions;
    /** Schematic: the sheet shown, the highlighted net and the selected symbols. */
    sheet?: string;
    schNet?: string;
    selected?: string[];
    /** The history's visual diff on the board shown (ShowDiff), for a new viewer of the same board. */
    diff?: { board: number; before: number; json: string };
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
    id,
    viewer: 0,
    canvas: null,
    ctx: null,
    image: null,
    lastSeq: 0,
    due: false,
    force: false,
    whenDrawn: [],
    heldOps: [],
    renderer: "cairo",
    canvasKey: 0,
    rendererLostSent: false,
    state: { layers: new Map(), preview: -1, net: 0, options: {} },
  };
}

const surfaces: Record<Surface, SurfaceState> = { board: newSurface("board"), sch: newSurface("sch"), symbol: newSurface("symbol") };
const surfaceOf = (p: OnSurface | undefined) => surfaces[p?.surface ?? "board"];
const SURFACE_NAME: Record<Surface, string> = { board: "board", sch: "schematic", symbol: "symbol" };

/** The surface's viewer is gone (its document closed): forget its canvas and what was set on it. */
function resetSurface(s: SurfaceState) {
  if (gpu && s.canvasKey) delete gpu.canvases[s.canvasKey];
  // Nothing more is drawn for this viewer
  for (const answer of s.whenDrawn.splice(0)) answer();
  surfaces[s.id] = newSurface(s.id);
}

const raf: (cb: () => void) => void =
  typeof self.requestAnimationFrame === "function"
    ? (cb) => self.requestAnimationFrame(() => cb())
    : (cb) => setTimeout(cb, 0);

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

function needBoard(): number {
  if (!board) throw new Error("no board open");
  return board;
}

function needSch(): number {
  if (!sch) throw new Error("no schematic open");
  return sch;
}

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

function closeSymLib() {
  if (!symLib) return;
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

function closeFpLib() {
  if (!fpLib) return;
  need().fpLibFree(fpLib); // frees its board and viewer too
  closeLibrarySurface(surfaces.board);
  fpLib = board = 0;
}

const setGrid = (c: KiCadCore, viewer: number, { size, origin, snap, visible }: GridSettings) => c.viewerSetGrid(viewer, size[0], size[1], origin[0], origin[1], snap, visible);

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
  return JSON.parse(need().viewerCamera(needViewer(s))) as Camera;
}

function layers(s: SurfaceState = surfaces.board): LayerInfo[] {
  return JSON.parse(need().viewerLayers(needViewer(s))) as LayerInfo[];
}

/** The GPU canvas cannot go on: the UI attaches a new canvas, which falls back to Cairo. */
function gpuFailed(reason: string) {
  gpuUnavailable ??= reason;
  for (const s of Object.values(surfaces)) {
    if (s.renderer !== "webgpu" || s.rendererLostSent || !s.viewer) continue;
    s.rendererLostSent = true;
    emit("sharedcopper.core.v1.Log", { level: "warn", text: `WebGPU renderer stopped (${s.id}): ${reason}; falling back to Cairo` });
    emit("sharedcopper.viewer.v1.RendererLost", { reason, surface: s.id });
  }
}

/**
 * Draw if dirty: Cairo blits its pixels into the canvas, WebGPU has rendered into it already.
 * Returns the core stats when a frame was drawn; present() it in the same task.
 */
function drawFrame(s: SurfaceState, force: boolean): { stats: FrameStats; blitMs: number } | null {
  const c = need();
  if (s.renderer === "webgpu" && (gpu?.lost || s.rendererLostSent)) return null;
  if (!c.viewerRender(s.viewer, force)) {
    // The render loop lost its device (a present reported it), which the GPUDevice may not show
    if (s.renderer === "webgpu" && c.viewerBackend(s.viewer) === "webgpu-lost") gpuFailed("the GPU canvas lost its device");
    return null;
  }
  const t = performance.now();
  if (s.renderer === "cairo" && s.ctx && s.image) {
    s.image.data.set(c.viewerPixels(s.viewer));
    s.ctx.putImageData(s.image, 0, 0);
  }
  return { stats: JSON.parse(c.viewerFrameStats(s.viewer)) as FrameStats, blitMs: performance.now() - t };
}

/**
 * Send the frame just drawn to the UI: the canvas's image as an ImageBitmap, with the camera it was
 * drawn with and the newest camera op it includes. In the task that drew it (a WebGPU canvas's
 * texture is taken here; the next frame gets a fresh one).
 */
function present(s: SurfaceState, f: { stats: FrameStats; blitMs: number }) {
  if (!s.canvas) return;
  const t = performance.now();
  const bitmap = s.canvas.transferToImageBitmap();
  const frame = ++frameCount;
  emit(
    "sharedcopper.viewer.v1.Frame",
    { surface: s.id, seq: s.lastSeq, frame, stats: f.stats, blitMs: f.blitMs + performance.now() - t, camera: camera(s), bitmap },
    [bitmap],
  );
  if (s.renderer === "webgpu" && gpu) {
    // The GPU's time and errors arrive when it is done; the frame above did not wait for them
    const done = performance.now();
    const errorsBefore = gpu.errors;
    const g = gpu;
    void g.device.queue.onSubmittedWorkDone().then(() => {
      if (g.errors > errorsBefore) gpuFailed(g.lastError ?? "WebGPU error");
      emit("sharedcopper.viewer.v1.FrameGpu", { frame, gpuMs: performance.now() - done });
    });
  }
}

function scheduleFrame(s: SurfaceState, force = false) {
  s.due = true;
  s.force ||= force;
  if (frameScheduled) return;
  frameScheduled = true;
  raf(() => {
    frameScheduled = false;
    if (!core) return;
    for (const surface of Object.values(surfaces)) {
      if (!surface.due) continue;
      const f = surface.viewer ? drawFrame(surface, surface.force) : null;
      surface.due = false;
      surface.force = false;
      if (f) present(surface, f);
      // After the Frame event (or with none: the core had nothing new to draw)
      for (const answer of surface.whenDrawn.splice(0)) answer();
    }
  });
}

function resizeCanvas(s: SurfaceState, width: number, height: number) {
  // The GPU canvas sizes its canvas itself when it renders
  if (!s.canvas || s.renderer !== "cairo") return;
  s.canvas.width = width;
  s.canvas.height = height;
  s.ctx = s.canvas.getContext("2d", { alpha: false });
  s.image = new ImageData(width, height);
}

/**
 * A GPU viewer drawing into the surface's canvas (made by @a create with the canvas's key), or why
 * there cannot be one.
 */
async function attachGpu(c: KiCadCore, s: SurfaceState, create: (key: number) => number, error: () => string): Promise<number | string> {
  if (gpuUnavailable) return gpuUnavailable;
  if (!s.canvas) return "no canvas";
  if (!gpu || gpu.lost) {
    const g = await createGpu(
      (level, text) => emit("sharedcopper.core.v1.Log", { level, text }),
      (reason) => gpuFailed(`device lost: ${reason}`),
    );
    if (typeof g === "string") {
      gpuUnavailable = g;
      return g;
    }
    gpu = g;
    (c as KiCadCore & { sharedCopperGpu?: GpuState }).sharedCopperGpu = g;
  }
  const key = nextCanvasKey++;
  gpu.canvases[key] = s.canvas;
  // The GPU canvas makes its pipelines here, whose errors WebGPU reports only asynchronously
  const { result: v, error: gpuError } = await withGpuErrors(gpu, () => create(key));
  if (!v || gpuError) {
    if (v) c.viewerFree(v);
    delete gpu.canvases[key];
    gpuUnavailable = `the GPU canvas failed: ${gpuError ?? error()}`;
    return gpuUnavailable;
  }
  s.canvasKey = key;
  return v;
}

/** Re-apply what the UI set on the surface's previous viewer, and its camera. */
function restoreViewer(c: KiCadCore, s: SurfaceState, previous: Camera | null, width: number, height: number) {
  const st = s.state;
  if (Object.keys(st.options).length) c.viewerConfigure(s.viewer, JSON.stringify(st.options));
  for (const [layer, visible] of st.layers) c.viewerSetLayerVisible(s.viewer, layer, visible);
  if (st.preview >= 0) c.viewerPreviewLayer(s.viewer, st.preview);
  if (s.id === "board" && st.net > 0) c.viewerHighlightNet(s.viewer, st.net);
  if (s.id === "board" && st.diff) {
    if (st.diff.board === boardShown) c.viewerShowDiff(s.viewer, st.diff.before, st.diff.json);
    else delete st.diff;
  }
  if (previous) {
    const nmpp = previous.nmPerPixel;
    c.viewerSetViewport(s.viewer, previous.centerX - (width / 2) * nmpp, previous.centerY - (height / 2) * nmpp, nmpp);
  }
}

const handlers: { [T in RequestType]: (p: RequestOf<T>) => Promise<ResponseOf<T>> | ResponseOf<T> } = {
  async "sharedcopper.core.v1.Init"({ coreUrl, wasmUrl, fontsUrl, threads, loseGpuAt }) {
    let t = performance.now();
    const wasm = wasmUrl ? fetchWasm(wasmUrl, (p) => emit("sharedcopper.core.v1.LoadProgress", p)) : null;
    const mod = (await import(/* @vite-ignore */ coreUrl)) as { default: (arg?: object) => Promise<KiCadCore> };
    // The pinned fonts' files come only when a text first uses one (fonts.ts)
    const [c, fontIndex] = await Promise.all([
      // (A failed download never settles the module's own promise)
      Promise.race([mod.default({ ...(fontsUrl ? fontFetcher(fontsUrl) : {}), ...wasm?.options }), ...(wasm ? [wasm.failed] : [])]),
      fontsUrl ? fetchFontIndex(fontsUrl) : null,
    ]);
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
    attachDecoupling();
    return { board, loadMs: performance.now() - t, stats: JSON.parse(c.stats(board)) as BoardStats };
  },

  "sharedcopper.board.v1.Close"({ board: b }) {
    const c = need();
    c.editDragCancel(b);
    c.routerCancel(b);
    c.routerDragCancel(b);
    c.freeBoard(b); // frees its viewers too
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
    return { board: b, loadMs: performance.now() - t };
  },

  "sharedcopper.board.v1.CloseVersion"({ board: b }) {
    // Never the live board, nor the one the canvas draws: the page shows the live board again first
    if (b === board) throw new Error("CloseVersion: that is the live board");
    if (surfaces.board.viewer && b === boardShown) throw new Error("CloseVersion: the canvas still shows that board");
    // A diff drawn from it goes with it
    if (surfaces.board.state.diff?.before === b) {
      delete surfaces.board.state.diff;
      if (surfaces.board.viewer) need().viewerShowDiff(surfaces.board.viewer, 0, "");
      scheduleFrame(surfaces.board, true);
    }
    need().freeBoard(b);
    return {};
  },

  "sharedcopper.board.v1.Save"({ board: b }) {
    const data = need().collabSave(b || needBoard());
    return { data: data.slice().buffer };
  },

  "sharedcopper.board.v1.List"({ class: cls, limit }) {
    return { items: JSON.parse(need().listItems(needBoard(), cls, limit ?? 0)) };
  },

  "sharedcopper.collab.v1.Apply"({ ops, capture }) {
    return edit((c, b) => c.collabApply(b, JSON.stringify(ops), capture));
  },

  "sharedcopper.collab.v1.StateOf"({ kiid }) {
    const r = JSON.parse(need().collabStateOf(needBoard(), kiid)) as { state: string } | null;
    return { state: r ? r.state : null };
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
  "sharedcopper.schedit.v1.MoveBegin"({ drag, x, y, choice, more }) {
    return schEdit((c, s) =>
      choice === undefined ? c.schMoveBegin(s, drag, x, y) : c.schMoveChoose(s, drag, x, y, choice, !!more),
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
  "sharedcopper.schedit.v1.Swap"({ kind, x, y }) {
    return schEdit((c, s) => c.schEditSwap(s, kind, x, y));
  },
  "sharedcopper.schedit.v1.ToggleAttribute"({ name, x, y }) {
    return schEdit((c, s) => c.schEditToggleAttribute(s, name, x, y));
  },
  "sharedcopper.schselect.v1.Actions"() {
    return JSON.parse(need().schSelectionActions(needSch()));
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
  "sharedcopper.schvariant.v1.List"() {
    return JSON.parse(need().schVariants(needSch()));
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
  "sharedcopper.schsetup.v1.NetChainPotentials"() {
    return JSON.parse(need().schNetChainPotentials(needSch()));
  },
  "sharedcopper.schsetup.v1.NetChainCreate"(request) {
    return schEdit((c, s) => c.schNetChainCreate(s, JSON.stringify(request)));
  },
  "sharedcopper.boardsetup.v1.Get"() {
    // (the core's board pieces: core-harness/src/collab.h BoardProjectPieces)
    const none = {} as BoardSetup["pages"];
    if (!board) return { ok: false, error: "no board open", pages: none, defaults: {} };
    const r = JSON.parse(need().boardProjectPieces(board)) as Omit<BoardSetup, "pages"> & { pieces?: BoardSetup["pages"] };
    return { ok: r.ok, error: r.error, pages: r.pieces ?? none, defaults: r.defaults ?? {}, severities: r.severities, choices: r.choices };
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
  "sharedcopper.schclip.v1.Paste"({ text, x, y }) {
    return schEdit((c, s) => c.schClipboardPaste(s, text, x, y));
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
  "sharedcopper.schannotate.v1.Clear"(options) {
    return schEdit((c, s) => c.schClearAnnotation(s, JSON.stringify(options)));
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
  "sharedcopper.project.v1.Swaps"() {
    return JSON.parse(need().projectSwaps(needBoard(), needSch()));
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
  "sharedcopper.scherc.v1.Run"() {
    return schEdit((c, s) => c.schErcRun(s));
  },
  "sharedcopper.scherc.v1.Report"() {
    return JSON.parse(need().schErcReport(needSch())) as SchErcReport;
  },
  "sharedcopper.scherc.v1.Show"({ report }) {
    return schEdit((c, s) => c.schErcShow(s, JSON.stringify(report)));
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

  "sharedcopper.edit.v1.DragBegin"({ kiids }) {
    return edit((c, b) => c.editDragBegin(b, JSON.stringify(kiids)));
  },

  "sharedcopper.edit.v1.DragRotate"({ degrees, x, y }) {
    return edit((c, b) => c.editDragRotate(b, degrees, x, y));
  },

  "sharedcopper.edit.v1.DragFlip"({ x, y }) {
    return edit((c, b) => c.editDragFlip(b, x, y));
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
  "sharedcopper.edit.v1.Lock"({ kiids, mode }) {
    return edit((c, b) => c.editLock(b, JSON.stringify(kiids), mode));
  },
  "sharedcopper.edit.v1.Group"({ action, kiids, name }) {
    return edit((c, b) => c.editGroup(b, action, JSON.stringify(kiids), name ?? ""));
  },
  "sharedcopper.edit.v1.Copy"({ kiids }) {
    return JSON.parse(need().editCopy(needBoard(), JSON.stringify(kiids)));
  },
  "sharedcopper.edit.v1.Paste"({ text, x, y, mode = "" }) {
    return edit((c, b) => c.editPaste(b, text, x, y, mode));
  },
  "sharedcopper.edit.v1.PasteDrag"({ text, x, y, mode = "" }) {
    return edit((c, b) => c.editPasteDrag(b, text, x, y, mode));
  },
  "sharedcopper.edit.v1.ApplyBlockLayout"({ kiids }) {
    return edit((c, b) => c.editApplyBlockLayout(b, sch, JSON.stringify(kiids)));
  },
  "sharedcopper.edit.v1.BlockDrag"({ x, y, ...block }) {
    return edit((c, b) => c.editBlockDrag(b, sch, JSON.stringify(block), x, y));
  },
  "sharedcopper.edit.v1.Align"({ kiids, mode, x, y }) {
    return edit((c, b) => c.editAlign(b, JSON.stringify(kiids), mode, x, y));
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
  "sharedcopper.edit.v1.ReferenceImageProperties"(request) {
    return JSON.parse(need().boardReferenceImageProperties(needBoard(), JSON.stringify(request))) as ReferenceImageDialog;
  },
  "sharedcopper.edit.v1.SetReferenceImageProperties"(request) {
    return edit((c, b) => c.boardSetReferenceImageProperties(b, JSON.stringify(request)));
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

  "sharedcopper.board.v1.DecouplingCandidates"() {
    return JSON.parse(need().decouplingCandidates(needBoard()));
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
  "sharedcopper.router.v1.SwitchLayer"({ layer }) {
    return edit((c, b) => c.routerSwitchLayer(b, layer));
  },
  "sharedcopper.router.v1.PlaceVia"({ type }) {
    return edit((c, b) => c.routerPlaceVia(b, type));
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
  "sharedcopper.zone.v1.RefillStale"({ ops, except }) {
    return edit((c, b) => c.zoneRefillStale(b, JSON.stringify(ops), JSON.stringify(except ?? [])));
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
  "sharedcopper.select.v1.EndAction"() {
    return edit((c, b) => c.selectionEndAction(b));
  },
  "sharedcopper.select.v1.Candidates"({ x, y }) {
    return { items: JSON.parse(need().selectionCandidates(needBoard(), x, y)) };
  },

  async "sharedcopper.viewer.v1.Attach"(p) {
    const { board: b, width, height, renderer: wanted } = p;
    const c = need();
    const s = surfaceOf(p);
    const doc = s.id === "sch" ? needSch() : s.id === "symbol" ? needSymLib() : b;
    if (s.id === "board") boardShown = b;
    // A new viewer for the document already shown keeps the view as the UI left it
    const previous = s.viewer ? camera(s) : null;
    if (s.viewer) c.viewerFree(s.viewer);
    // Camera ops are held from here until the new viewer is up (WebGPU's setup awaits)
    s.viewer = 0;
    if (gpu && s.canvasKey) delete gpu.canvases[s.canvasKey];
    s.canvasKey = 0;
    s.canvas = new OffscreenCanvas(width, height);
    s.ctx = null;
    s.image = null;
    s.rendererLostSent = false;

    let fallback: string | undefined;
    s.renderer = "cairo";
    if (wanted === "webgpu") {
      const v = await attachGpu(c, s, (key) => createViewer(c, s, doc, width, height, key), () => (s.id === "board" ? c.viewerGpuError() : c.schViewerGpuError()));
      if (typeof v === "number") {
        s.viewer = v;
        s.renderer = "webgpu";
      } else {
        fallback = v;
      }
    }
    if (!s.viewer) {
      resizeCanvas(s, width, height);
      s.viewer = createViewer(c, s, doc, width, height);
    }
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
      if (st.sheet) c.schViewerShowSheet(s.viewer, st.sheet);
      if (st.schNet) c.schViewerHighlightNet(s.viewer, st.schNet);
      if (st.selected?.length) c.schSelectionSet(doc, JSON.stringify(st.selected));
    }
    if (p.theme) s.state.options = { ...s.state.options, theme: p.theme };
    restoreViewer(c, s, previous, width, height);
    // The constraint tool's badges belong to the viewer: a call brings them up in the new one
    if (s.state.constraints && b === board) c.pcbConstraints(b, JSON.stringify({ do: "stop" }));
    const held = s.heldOps;
    s.heldOps = [];
    for (const op of held) applyCamera(op);
    scheduleFrame(s, true);
    return {
      viewer: s.viewer,
      layers: layers(s),
      camera: camera(s),
      renderer: s.renderer,
      gpu: s.renderer === "webgpu" ? gpu?.name : undefined,
      fallback,
    };
  },

  "sharedcopper.viewer.v1.Resize"(p) {
    const s = surfaceOf(p);
    resizeCanvas(s, p.width, p.height);
    need().viewerResize(needViewer(s), p.width, p.height);
    scheduleFrame(s, true);
    return {};
  },

  "sharedcopper.viewer.v1.Layers"(p) {
    return { layers: layers(surfaceOf(p)) };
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

  "sharedcopper.viewer.v1.HighlightNet"({ net }) {
    need().viewerHighlightNet(needViewer(), net);
    surfaces.board.state.net = net;
    scheduleFrame(surfaces.board);
    return {};
  },

  "sharedcopper.viewer.v1.ShowDiff"({ before, added, removed, changed, conflict }) {
    const t = performance.now();
    const json = JSON.stringify({ added, removed, changed, conflict });
    if (before) surfaces.board.state.diff = { board: boardShown, before, json };
    else delete surfaces.board.state.diff;
    const r = JSON.parse(need().viewerShowDiff(needViewer(), before, json)) as {
      ok: boolean;
      error?: string;
      shapes?: number;
      bbox?: [number, number, number, number];
    };
    if (!r.ok) throw new Error(`ShowDiff: ${r.error}`);
    scheduleFrame(surfaces.board, true);
    return { shapes: r.shapes ?? 0, bbox: r.bbox ?? null, ms: performance.now() - t };
  },

  "sharedcopper.viewer.v1.Configure"(p) {
    const s = surfaceOf(p);
    const { surface: _surface, ...options } = p;
    need().viewerConfigure(needViewer(s), JSON.stringify(options));
    s.state.options = { ...s.state.options, ...options };
    scheduleFrame(s, true);
    return {};
  },

  "sharedcopper.viewer.v1.SetViewport"(p) {
    const c = need();
    const s = surfaceOf(p);
    resizeCanvas(s, p.width, p.height);
    c.viewerResize(needViewer(s), p.width, p.height);
    c.viewerSetViewport(s.viewer, p.x0, p.y0, p.nmPerPixel);
    scheduleFrame(s, true);
    return { camera: camera(s) };
  },

  "sharedcopper.viewer.v1.WhenDrawn"(p) {
    const s = surfaceOf(p);
    // No frame due: the frames for what was answered before went out before this answer
    if (!s.due) return {};
    return new Promise<Record<string, never>>((resolve) => s.whenDrawn.push(() => resolve({})));
  },

  async "sharedcopper.viewer.v1.Snapshot"(p) {
    const c = need();
    const s = surfaceOf(p);
    const v = needViewer(s);
    const t = performance.now();
    if (s.renderer === "webgpu" && gpu && s.canvas) {
      const f = drawFrame(s, true);
      if (!f) throw new Error(`the GPU canvas did not draw (${gpuUnavailable ?? "no frame"})`);
      // The readback's copy is submitted before readCanvas first awaits, in the task that drew the
      // frame, and so before present() takes the canvas's texture; the wall time includes the GPU's
      // work and the readback
      const reading = readCanvas(gpu, s.canvas);
      present(s, f);
      const frame = await reading;
      const wallMs = performance.now() - t;
      return {
        width: frame.width,
        height: frame.height,
        rgba: frame.rgba.buffer as ArrayBuffer,
        stats: JSON.parse(c.viewerFrameStats(v)),
        wallMs,
      };
    }
    const f = drawFrame(s, true);
    const wallMs = performance.now() - t;
    const cam = camera(s);
    if (f) present(s, f);
    const rgba = c.viewerPixels(v).slice().buffer;
    return { width: cam.width, height: cam.height, rgba, stats: JSON.parse(c.viewerFrameStats(v)), wallMs };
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

  "sharedcopper.sch.v1.HitTest"({ x, y }) {
    return { item: JSON.parse(need().viewerHitTest(needViewer(surfaces.sch), x, y)) as SchHit | null };
  },

  "sharedcopper.sch.v1.HighlightNet"({ net }) {
    const s = surfaces.sch;
    need().schViewerHighlightNet(needViewer(s), net);
    s.state.schNet = net;
    scheduleFrame(s);
    return {};
  },

  "sharedcopper.sch.v1.Select"({ uuids }) {
    // The cross-probe target is eeschema's selection (its selection tool), as eeschema selects it
    const s = surfaces.sch;
    needViewer(s);
    need().schSelectionSet(needSch(), JSON.stringify(uuids));
    s.state.selected = uuids;
    scheduleFrame(s);
    return {};
  },

  "sharedcopper.sch.v1.FindSymbols"({ refs }) {
    return { symbols: JSON.parse(need().schFindSymbols(needSch(), JSON.stringify(refs))) as SymbolPlace[] };
  },

  "sharedcopper.sch.v1.NetSheets"({ net }) {
    return { sheets: (JSON.parse(need().schNetSheets(needSch(), net)) as { sheets: string[] }).sheets };
  },
};

function applyCamera(op: CameraOp) {
  const c = need();
  const s = surfaceOf(op);
  if (!s.viewer) {
    s.heldOps.push(op);
    return;
  }
  const v = s.viewer;
  switch (op.op) {
    case "pan":
      c.viewerPan(v, op.dx, op.dy);
      break;
    case "zoom":
      c.viewerZoom(v, op.factor, op.x, op.y);
      break;
    case "fit":
      c.viewerZoomFit(v);
      break;
  }
  s.lastSeq = Math.max(s.lastSeq, op.seq);
  scheduleFrame(s);
}

self.onmessage = async (event: MessageEvent<Envelope>) => {
  const { id, type, payload } = event.data;
  if (type === "sharedcopper.edit.v1.DragMove") {
    const { dx, dy } = payload as { dx: number; dy: number };
    try {
      const at = need().editDragMove(needBoard(), dx, dy);
      if (at) {
        const [x, y] = JSON.parse(at) as [number, number];
        emit("sharedcopper.edit.v1.DragAt", { dx: x, dy: y });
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
  if (type === "sharedcopper.viewer.v1.Camera") {
    try {
      applyCamera(payload as CameraOp);
    } catch (e) {
      emit("sharedcopper.core.v1.Log", { level: "error", text: String(e) });
    }
    return;
  }
  const handler = handlers[type as RequestType] as ((p: unknown) => unknown) | undefined;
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
    self.postMessage({ id, type, payload: null, error: String((e as Error)?.stack ?? e) } satisfies Envelope);
  }
};

export type { Requests };
