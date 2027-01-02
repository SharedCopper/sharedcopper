// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Page wiring for a collaborative session (`/?doc=<id>&name=<you>`): connect, open the server's
// snapshot of the board, wire the tools (Select, Route, Zone, Place Footprint), the universal
// Properties Inspector, the Right-Click Context Menu, the Change Footprint dialog, presence
// overlay, DRC, the History and MCAD panels, and keyboard shortcuts. Test hooks on window.sharedcopper.collab.

import { ArrowKeys } from "../arrows";
import { gridKindOf, ItemGridsDialog } from "./item-grids-dialog";
import type { CoreClient } from "../client";
import { shownChord } from "../keys/chord";
import type {
  BoardTableKind,
  TableKind,
  DesignBlockRef,
  EditResult,
  FieldChange,
  FootprintComparison,
  FootprintExchangeRequest,
  GridStyle,
  ItemInfo,
  PcbDrawToolName,
  PcbFindShown,
  PointEditCorner,
  RelativeReference,
  Renderer,
  RouterConfig,
  RouterState,
  ZoneSettings,
} from "../protocol";
import type { CursorReadout } from "../coords";
import { customGrids, gridKey, gridLabel, gridOf, rememberGrid, type GridSize } from "../grids";
import type { BoardView, ViewCallbacks } from "../view";
import { badgeClass } from "./auto-check";
import { AutorouteControl } from "./autoroute";
import { BoardSetupPanel } from "./board-setup";
import { DrcPanel } from "./drc-panel";
import { BoardFindPanel } from "./find-panel";
import { NetInspectorPanel } from "./net-inspector";
import { BoardStatsPanel } from "./board-stats";
import { FieldsPanel } from "../fields/panel";
import { boardVariantsPanel } from "./board-variants";
import { boardFields } from "./fields-source";
import { InspectReportPanel } from "./inspect-report";
import { downloadFile, formatName, saveResponse } from "./download-file";
import { askExport, type ExportReport } from "./export-report";
import { FabOutputsDialog } from "./fab-outputs";
import { OrderDialog } from "./order-dialog";
import { TextGraphicsDialog } from "./text-graphics-dialog";
import { TrackSizeDialog } from "./track-size-dialog";
import { TrackViaDialog } from "./track-via-dialog";
import { EmbedModelsDialog } from "../models3d/embed-models";
import { GlobalDeletionsDialog, SwapLayersDialog, UnusedPadsDialog } from "./bulk-edit-dialogs";
import { CleanupDialog } from "./cleanup-dialog";
import { CompareLibraryDialog } from "./compare-library";
import { CustomGridDialog } from "./custom-grid-dialog";
import { ReannotateDialog } from "./reannotate-dialog";
import { AppendBoardDialog } from "./append-board-dialog";
import { ImportSettingsDialog } from "./import-settings-dialog";
import { TeardropsDialog } from "./teardrops-dialog";
import { PageSettingsDialog, type ProjectSheets } from "../page-settings";
import { PadActions, PadDialog } from "./pad-dialog";
import { BoardCommandDialogs } from "./board-command-dialogs";
import { BoardCommands, selectedLayer } from "./board-commands";
import { BoardContextMenu, DIMENSION_CLASSES, REFERENCE_IMAGE_CLASS, TEXT_CLASSES } from "./context-menu";
import { DimensionPropertiesDialog } from "./dimension-dialog";
import { BARCODE_CLASS, BarcodePropertiesDialog } from "./barcode-dialog";
import { BOARD_TABLE_CLASSES, boardTableMenu, BoardTablePropertiesDialog, DrillSymbolsDialog } from "./board-table-dialogs";
import { ReferenceImagePropertiesDialog } from "./image-dialog";
import { ImportGraphicsDialog } from "./import-dialog";
import { OutlinesDialog } from "./outlines-dialog";
import { PlacementLinksDialog } from "./placement-links-dialog";
import { drawableLayers, isShapeEditTool, PcbDrawingTool } from "./drawing";
import { LineAngleSetting } from "./line-angles";
import { ConstraintTool, constraintMenu } from "./constraints";
import { ConstraintsPanel } from "./constraints-panel";
import { DELETE_HINT, DeleteItems } from "./delete-items";
import { MeasureTool } from "./measure";
import { TrackSkew } from "./track-skew";
import { LayerPairs } from "./layer-pairs";
import { SavedViews } from "./saved-views";
import type { LayerPreset } from "../layer-presets";
import { escape as escapePointer, NO_COLOR } from "../setup/panel";
import { TextPropertiesDialog } from "./text-dialog";
import { MicrowaveDialog, microwaveMenu, type MicrowaveKind } from "./microwave-dialog";
import { ViaStackPropertiesDialog } from "./via-stack-dialog";
import { ViaStitchPropertiesDialog } from "./via-stitch-dialog";
import { PointEditor } from "./point-edit";
import type { CommandId } from "../keys/commands";
import { keyed, keyHints, pressControl, showChange, tooltipsOf } from "../keys/controls";
import { keys, type Command } from "../keys/keys";
import { DrawingHint, toolMenuItems } from "./drawing-bar";
import { TuningSettingsDialog } from "./tuning-dialog";
import { ChangeFootprintDialog } from "./exchange-dialog";
import { FootprintChooser } from "./footprint-chooser";
import { FootprintLibrary, PlaceTool, type NewFootprint } from "./footprints";
import { ImportNetlistDialog, ImportSession } from "./board-imports";
import { footprintsPlaced } from "./footprints-placed";
import { DesignBlockChooser, saveDesignBlock, type BlockDialogDeps } from "./design-block-dialogs";
import { DesignBlockLibrary } from "./design-blocks";
import { GroupHint, groupingKey } from "./groups";
import type { HistoryDock } from "./history-dock";
import { HistoryPanel } from "./history-panel";
import { boardSubject } from "./history-subject";
import { McadPanel } from "./mcad-panel";
import { ProposalsPanel } from "./proposals-panel";
import { AssistantPanel } from "./assistant-panel";
import { PropertiesInspector } from "./inspector";
import { ItemProperties } from "./item-properties";
import { PopupMenu } from "./menu";
import { ViewStateController, viewStateStore } from "../viewstate";
import { DisplayPanel } from "./display-panel";
import { Overlay } from "./overlay";
import { CollapsiblePanels } from "./panels";
import { alignMenuItems, PlacementActions, positionMenuItems } from "./placement";
import { CreateArrayDialog, MoveExactDialog, PositionRelativeDialog, SetOffsetDialog } from "./placement-dialogs";
import { Entry } from "./controls";
import { plural } from "./history-report";
import { OriginTool } from "./origins";
import { PointPicker, StepHint } from "./point-picker";
import { RouteTool } from "./route";
import { keepRouterSettings, keptRouterSettings, RouterSettingsDialog } from "./router-settings";
import { mountRotationAngle, rotationAngle } from "./rotation";
import { SelectionPanel } from "./selection-panel";
import { colorFor, resolveName } from "./identity";
import { showConnection } from "./connection";
import { CollabSession } from "./session";
import type { ModelsForm } from "../models3d/models-form";
import { keepEdits } from "./unsent";
import { followViewOnly } from "./view-only";
import { LASSO_HINT, paintSelectionBox, SelectMoveTool } from "./tools";
import { PageLibraries, type LibraryPages } from "../libraries";
import { offerPlaced, openedFrom } from "../placed";
import { ToolPointer } from "../pointers/pointer";
import { boardPointer } from "../pointers/when";
import type { ThemeController } from "../theme";
import { CANCEL, forSelection, inHand, TouchBar, type TouchButton } from "../touch-bar";
import { ZoneDrawTool } from "./zone";
import { ZonePropertiesDialog } from "./zone-dialog";
import { PlacementAreasDialog } from "./placement-areas-dialog";
import { RepeatLayoutCommands } from "./repeat-layout";
import { ZoneManagerPanel } from "./zone-manager";
import { tapText } from "../fingers";
import type { PhonePanes } from "../phone-panes";

/** KiCad's PCB editor grid list (APP_SETTINGS_BASE::DefaultGridSizeList), nm. */
const GRIDS: [string, number][] = [
  ["1000 mil", 25_400_000], ["500 mil", 12_700_000], ["250 mil", 6_350_000], ["200 mil", 5_080_000],
  ["100 mil", 2_540_000], ["50 mil", 1_270_000], ["25 mil", 635_000], ["20 mil", 508_000], ["10 mil", 254_000],
  ["5 mil", 127_000], ["2 mil", 50_800], ["1 mil", 25_400], ["5.0 mm", 5_000_000], ["2.5 mm", 2_500_000],
  ["1.0 mm", 1_000_000], ["0.5 mm", 500_000], ["0.25 mm", 250_000], ["0.2 mm", 200_000], ["0.1 mm", 100_000],
  ["0.05 mm", 50_000], ["0.025 mm", 25_000], ["0.01 mm", 10_000],
];
/** What a board starts with. */
const FIRST_GRID = 100_000;
const mmText = (nm: number) => `${+(nm / 1e6).toFixed(4)} mm`;

const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function sha256(data: ArrayBuffer | Uint8Array) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface CollabPage {
  client: CoreClient;
  ready: Promise<unknown>;
  stage: HTMLElement;
  themes: ThemeController;
  /** Shared with BoardView: the page forwards the view's callbacks here too. */
  viewHooks: ViewCallbacks;
  openBoard(name: string, pcb: ArrayBuffer, pro?: ArrayBuffer): Promise<{ board: number; view: BoardView }>;
  status(text: string): void;
  /** Run the plugins that check boards. */
  checks(): Promise<unknown>;
  /** Which panel is under the canvas on a phone. */
  panes: PhonePanes;
  /** The dock's History section. */
  history: HistoryDock;
  /** The document is gone: show @a text ("This board was deleted") as the page's notice, for good. */
  deleted(text: string): void;
  /** Tint these layers (board layer names) in the layer list: where the selection is. */
  markSelectedLayers(names: Iterable<string>): void;
  /** Highlight the active copper layer in the layer list. */
  markActiveLayer(layerId: number): void;
  /** Register callback when the user clicks a copper layer's activate indicator. */
  setLayerActivator(fn: (layerId: number) => void): void;
  /** Look up a layer's theme color by board layer name. */
  layerColor(layerName: string): string | null;
  /** The layer list again, after the board's layers changed. */
  refreshLayers(): Promise<void>;
  /** The status bar's cursor coordinates (local origin, polar display). */
  coords: CursorReadout;
  /** Where the footprint editor opens the libraries in use here. */
  footprintLibraryPages(): LibraryPages;
  /** The project the board is in. */
  projectId(): string | undefined;
  /** Its name, or that of a board alone. */
  designName(): string;
  /** The schematic sheet shown (its KIID path). */
  sheet(): string | undefined;
  /** Its drawing sheets (null: a board alone). */
  projectSheets(): ProjectSheets | null;
  /** Is there a schematic in the board's project? */
  hasSchematic(): boolean;
  /** Manage Footprint Libraries, or Design Block Libraries (nothing on a board alone). */
  manageLibraries(kind: TableKind): void;
  /** Another design variant of the board is shown. */
  variantShown(): void;
  /** Update PCB from Schematic (nothing on a board alone). */
  updatePcb(): void;
  /** Layer and object visibility by key (canonical layer name, or "object:<name>"). */
  layerVisibility(): Record<string, boolean>;
  applyLayerVisibility(saved: Record<string, boolean>): Promise<void>;
  /** Show a layer, as its box does. */
  showLayer(layerId: number): Promise<void>;
  /** Whether the board is seen from the back (KiCad's Flip Board View). */
  flipped(): boolean;
  setFlipped(on: boolean): Promise<void>;
  /** KiCad's own layer presets. */
  layerPresets(): Promise<LayerPreset[]>;
  /** Show the layers, the objects, and the side a preset has. */
  showPreset(p: LayerPreset): Promise<void>;
  /** What the All, Front, and Back buttons do. */
  setPresetApplier(fn: (p: LayerPreset) => Promise<void>): void;
  /** Called after the user shows or hides layers in the layer list, or flips the view. */
  setLayersListener(fn: () => void): void;
  /** Draw with this renderer (a board's remembered choice). */
  useRenderer(r: Renderer): void;
  /** Called when the user picks a renderer in the settings. */
  setRendererListener(fn: (r: Renderer) => void): void;
  /** The board's selection changed (a project page cross-probes it to the schematic). */
  onBoardSelection?: (items: ItemInfo[]) => void;
}

const AUTOFILL_KEY = "sharedcopper.autoRefillZones";

async function download(doc: string, format: string, status: (text: string) => void) {
  const api = `/api/boards/${encodeURIComponent(doc)}`;
  let force = false;
  if (format === "kicad10") {
    const report = (await (await fetch(`${api}/compat?target=10.0`)).json()) as ExportReport;
    const button = document.getElementById("download")!;
    if (report.blocked) {
      status(`Cannot export for ${report.targetName}`);
      await askExport(button, `This board cannot be saved for ${report.targetName}:`, report);
      return;
    }
    if (report.lossy) {
      if (!(await askExport(button, `Saving for ${report.targetName} changes these features:`, report))) return;
      force = true;
    }
  }
  status("Preparing download…");
  const res = await fetch(`${api}/download?format=${format}&save=1${force ? "&force=1" : ""}`);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    status(`Download failed: ${body.error ?? res.status}`);
    return;
  }
  const fileName = await saveResponse(res, "board.kicad_pcb");
  status(`Downloaded ${fileName} (${formatName(format)})`);
}

const MEASURE_PROMPT = "Measure: click start and end, or drag";

const TOOL_HINTS: Record<"select" | "route" | "zone" | "draw" | "place" | "measure" | "constrain", string> = {
  select: "[{board.rotateCcw} rotate · ][{board.flip} flip · ][{board.properties} properties · ][{board.lock} lock · ]Right-click menu",
  route:
    "[{board.throughVia} via · ][{board.cycleLayerPair} pair · ][{board.posture} posture · ][{board.widthNext} width · ][{board.layerNext}/{board.layerPrevious} layer · ][{board.finishRoute} finish · ]Esc cancel",
  zone: `[{board.zoneAngle} line angles · ]${shownChord("Ctrl")} off grid · [{board.zoneUndo} delete last point · ]Double-click close · Esc cancel`,
  draw: `[{board.lineAngle} line angles · ]${shownChord("Ctrl")} off grid, any angle (45° for rectangles, circles, ellipses) · Shift no snap to items · [{board.drawUndo} delete point · ][{board.lineWidthUp} / {board.lineWidthDown} width · ]Esc cancel`,
  place: "Click to place · [{board.rotateCcw} rotate · ][{board.flip} flip side · ]Esc cancel",
  measure: `Click or drag · Shift 45°, no item snap · ${shownChord("Ctrl")} off grid · [{board.measureCopy} copy · ]Esc clear / exit`,
  constrain: `Click shapes or points · Shift no item snap · ${shownChord("Ctrl")} off grid · Esc exit`,
};

const SPREAD_HINTS = "[{board.spreadMore} / {board.spreadLess} gap · ][{board.finishRoute} finish · ]Esc cancel";

/** Vias and sub-grids are placed, not drawn. */
const VIA_HINTS = `${shownChord("Ctrl")} off grid · Shift no snap to items · Esc cancel`;
/** The draw tools that change the shape under the pointer have none of the drawing keys. */
const SHAPE_EDIT_HINTS = "Click shapes to edit · Esc done";

/** pcbnew's Ctrl+Shift keys of its drawing tools. */
const KEYED_TOOLS = ["line", "arc", "circle", "polygon", "bezier", "text", "via", "orthogonalDimension", "tuneSingle", "tuneDiffPair", "tuneSkew"] as const satisfies PcbDrawToolName[];

/** The commands that go to the next or previous size: which size, and whether to the next. */
const SIZE_STEPS = {
  "board.widthNext": ["trackWidth", true],
  "board.widthPrevious": ["trackWidth", false],
  "board.viaSizeNext": ["viaSize", true],
  "board.viaSizePrevious": ["viaSize", false],
} as const satisfies Partial<Record<CommandId, readonly ["trackWidth" | "viaSize", boolean]>>;
const SIZE_COMMANDS = Object.keys(SIZE_STEPS) as (keyof typeof SIZE_STEPS)[];

/** @a inProject: the page goes on to open the project that the board is in. */
export async function startCollab(page: CollabPage, params: URLSearchParams, inProject: boolean) {
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const doc = params.get("doc")!;
  const name = await resolveName(params);
  const session = new CollabSession(page.client, { doc, name, color: params.get("color") || colorFor(name) });
  session.onNotice = (text) => page.status(text);
  if (inProject) session.holdFiles();
  showConnection(session);
  PageLibraries.of(page.client).follow(session);
  const wsUrl = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/collab`;

  page.status("Connecting…");
  const welcome = await session.connect(wsUrl);
  const boardB64 = welcome.board;
  if (!boardB64) throw new Error("the server's first welcome has no board");
  const pro = welcome.pro ? fromB64(welcome.pro).buffer : undefined;
  // Loaded inside the session's queue (queued before any message after the welcome is handled):
  // edits other users make meanwhile apply once the board is in the core, not before it
  const { view } = await session.exclusive(async () => {
    await page.ready;
    return page.openBoard(`${welcome.name}.kicad_pcb`, fromB64(boardB64).buffer, pro);
  });

  const overlay = new Overlay(page.stage, view, session);

  // This user's view of this board (viewstate.ts): on the server per account (signed in) or in this browser,
  // never sent to the others
  const viewState = await ViewStateController.open(await viewStateStore(), { user: name, board: doc });
  // What was saved, as it was: the page patches the live state while it starts (e.g. the router's
  // first active layer) before this is applied
  const saved = structuredClone(viewState.state);

  // Net name -> net code map (used for click-to-highlight net in Inspector and Context Menu)
  const { nets } = await page.client.request("sharedcopper.board.v1.Nets", {});
  const netCodeByName = new Map<string, number>(nets.map((n) => [n.name, n.code]));
  const highlightNetByName = async (netName: string) => {
    const code = netCodeByName.get(netName);
    if (!code) return;
    const next = view.highlightedNet === code ? 0 : code;
    await view.highlightNet(next);
    page.status(next ? `Highlighted net ${netName}` : "Cleared net highlight");
  };

  // Selection filter + left drag preference (right dock)
  mountRotationAngle($("rotation-angle"));
  keyed($("rotation-angle"), "board.rotationAngle", { at: $("rotation-angle-title") });
  keyed($("drag-action"), "board.leftDrag", { at: $("drag-action-title") });
  keyed($("polar-toggle"), "board.polar");
  const selectionPanel = new SelectionPanel(page.client, $("selection-filter"), $("drag-action"), $("snap-to"), (filter) =>
    viewState.patch({ selectionFilter: filter }),
  );
  await selectionPanel.init(saved.selectionFilter);

  // Forward declarations for cross-wired modules
  let inspector!: PropertiesInspector;
  let pointer: ToolPointer | null = null;
  let contextMenu!: BoardContextMenu;
  let zoneSelectedHook: (kiid: string | null) => Promise<void> = async () => {};
  let zoneManagerSelection = () => {};
  let findSelection = () => {};
  let fieldsPanel: FieldsPanel | null = null;
  let inspectReport: InspectReportPanel | null = null;

  const tool = new SelectMoveTool(page.client, view, session, page.stage, {
    onSelection(kiids, _info, items) {
      page.markSelectedLayers(items.map((i) => i.layer));
      $<HTMLButtonElement>("delete").disabled = !kiids.length && !tool.constraint;
      inspector.update(items);
      page.onBoardSelection?.(items);
      inspectReport?.selected(kiids);
      zoneManagerSelection();
      findSelection();
      void fieldsPanel?.followSelection();
      pointer?.refresh();
    },
    onDescribe: (text) => ($("pick").textContent = text),
    onMessage: (text) => page.status(text),
    onBox: () => {
      overlay.draw();
      pointer?.refresh();
    },
    onHold: () => pointer?.refresh(),
    onRejected: (categories) => selectionPanel.flash(categories),
    onProperties: () => inspector.focusPrimary(),
    onConstraint: (row) => constraints.badgeSelected(row),
    onGroup: (group) => {
      groupHint.sync(group);
      syncHints();
    },
    onConstraintValue: (row) => void constraints.editValue(row).then(() => tool.refresh()),
    onConstraintDelete: () => constraints.removeSelected(),
    onHover: (world) => constraints.pointerAt(world),
    onContextMenu: (world, css) => void contextMenu.openSelect(world, css),
  });
  view.tool = tool;
  const groupHint = new GroupHint(page.stage, () => void tool.leaveGroup());
  // PCB_PICKER_TOOL, for the commands and dialogs that ask for an item or a point
  const stepHint = new StepHint(page.stage, () => {
    syncHints();
    pointer?.refresh();
  });
  const lassoHint = new StepHint(page.stage, () => {});
  /** What the canvas says while the Select tool is on: what the next click is for, the group entered, or the lasso. */
  const syncHints = () => {
    const free = toolName === "select" && !stepHint.shown;
    groupHint.allow(free);
    if (free && tool.lasso && !tool.group) lassoHint.show(LASSO_HINT, { Done: { key: "Esc", run: () => setLasso(false) } });
    else lassoHint.hide();
  };
  const picker = new PointPicker(page.client, view, stepHint);

  // pcbnew's geometric constraints (constraints.ts): the Constraints menus, picking, badges and values
  const constraints = new ConstraintTool(page.client, session, page.stage, {
    onPicking: (picking) => {
      if (picking) setTool("constrain");
      else if (toolName === "constrain") setTool("select");
    },
    onMessage: (text) => page.status(text),
    onSelection: (r) => tool.adopt(r.selection!),
    onSettings: (always, auto) => viewState.patch({ constraints: { always, auto } }),
    openPanel: () => void constraintsPanel.show(),
  });

  // ---- Routing & Grid
  const routeStatus = $("route-status");
  const layerSelect = $<HTMLSelectElement>("route-layer");
  const widthSelect = $<HTMLSelectElement>("route-width");
  const viaSelect = $<HTMLSelectElement>("route-via");
  const modeSelect = $<HTMLSelectElement>("route-mode");
  const routeTypeSwitch = $("route-type");
  const dpSelect = $<HTMLSelectElement>("route-dp");
  const autoWidthButton = $<HTMLButtonElement>("route-auto-width");
  const customSizesButton = $<HTMLButtonElement>("route-custom");
  const gridSelect = $<HTMLSelectElement>("grid");
  const layerPairButton = $<HTMLButtonElement>("route-layer-pair");
  const unroutedLine = $("unrouted");

  const describeRoute = (s: RouterState | null, message?: string) => {
    if (!s) return "";
    if (s.spread) return message ?? "";
    const pair = s.routeType === "diffPair" && s.diffPair;
    const sizes = pair ? `${mmText(s.diffPair!.width)}, gap ${mmText(s.diffPair!.gap)}` : mmText(s.width);
    if (s.routing) {
      const what = pair ? `pair ${(s.nets ?? []).join(" / ")}` : s.net || "track";
      return `Routing ${what} on ${s.layerName} · ${sizes}${s.placingVia ? " · click to place via" : ""}${message ? ` · ${message}` : ""}`;
    }
    if (s.dragging) return `Dragging ${s.net || "track"}${message ? ` · ${message}` : ""}`;
    return `${pair ? "Diff pair · " : ""}${s.layerName} · ${sizes}${message ? ` · ${message}` : ""}`;
  };
  const syncRouteType = (type: RouterState["routeType"]) => {
    for (const b of routeTypeSwitch.querySelectorAll<HTMLButtonElement>("button")) b.setAttribute("aria-checked", String(b.dataset.type === type));
    $("route-dp-row").hidden = type !== "diffPair";
  };

  // Spread Tracks: what to click, and the gap between the tracks
  const spreadGap = new Entry("Gap", "length", 0);
  const spreadHint = new StepHint(page.stage, () => {}, spreadGap.el);
  spreadGap.input.addEventListener("change", () => {
    const gap = spreadGap.value();
    if (gap !== null && gap >= 0) void route.configure({ spreadDistance: Math.round(gap) });
  });
  const syncSpread = (s: RouterState | null, message?: string) => {
    if (!s?.spread) return spreadHint.hide();
    const them = s.spreadCount === 1 ? "this track" : `these ${s.spreadCount} tracks`;
    spreadHint.show(
      message ??
        (!s.routing
          ? `Click the track to move ${them} away from`
          : s.spreadBlocked
            ? "There is no room this far. Go back a little, or make the gap smaller."
            : "Move along the track, and click where the spreading ends"),
      { ...(s.routing ? { Finish: { key: keys.shown("board.finishRoute"), run: () => route.finish() } } : {}), Cancel: { key: "Esc", run: () => route.cancel() } },
    );
  };

  const route = new RouteTool(page.client, session, {
    onState(s, message) {
      routeStatus.textContent = describeRoute(s, message);
      syncSpread(s, message);
      if (s) syncRouteType(s.routeType);
      pointer?.refresh();
      // (no layer: a drag, or tracks being spread)
      if (s && s.layer >= 0) {
        page.markActiveLayer(s.layer);
        if (document.activeElement !== layerSelect) layerSelect.value = String(s.layer);
        const canonical = view.layers.find((l) => l.id === s.layer && l.kind === "copper")?.canonical;
        if (canonical && canonical !== viewState.state.activeLayer) viewState.patch({ activeLayer: canonical });
      }
    },
    onContextMenu: (world, css) => contextMenu.openRoute(world, css),
    // pcbnew goes back to the selection tool when Route Selected is over
    onRouteSelectedEnd: () => {
      if (toolName === "route") setTool("select");
    },
    onSpreadEnd: () => {
      if (toolName === "route") setTool("select");
    },
    grid: () => gridSize[0],
    onCustomSizes: () => void trackSize.open(),
    onMessage: (text) => page.status(text),
    onStack: (at) => {
      setTool("draw");
      void drawing.setTool("viaStack", { handover: at });
    },
    onSizesChanged: () => fillRouterChoices(),
  });
  // pcbnew's Custom Track/Via Size (Q while routing, the card's Custom…, the route menu's Use Custom Values…)
  const trackSize = new TrackSizeDialog(route, page.status);
  const routerSettings = new RouterSettingsDialog(route);

  const updateUnrouted = async () => {
    const { edges } = await page.client.request("sharedcopper.board.v1.Ratsnest", {});
    unroutedLine.textContent = `${edges.length} unrouted`;
  };

  const fillRouterChoices = async () => {
    const info = await route.refreshInfo();
    if (!info.ok) return;
    layerSelect.replaceChildren(
      ...info.copperLayers.map((l) => Object.assign(document.createElement("option"), { value: String(l.id), textContent: l.name })),
    );
    layerSelect.value = String(info.activeLayer);
    page.markActiveLayer(info.activeLayer);
    // (custom sizes, Q, show as a choice of their own while in use, as pcbnew's toolbar shows them)
    const option = (value: string, textContent: string) => Object.assign(document.createElement("option"), { value, textContent });
    const widths = info.trackWidths.length ? info.trackWidths : [0];
    widthSelect.replaceChildren(
      ...widths.map((w, i) => option(String(i), i === 0 ? "Net class width" : mmText(w))),
      ...(info.useCustom ? [option("custom", `Custom: ${mmText(info.custom.track)}`)] : []),
    );
    widthSelect.value = info.useCustom ? "custom" : String(Math.max(0, info.trackWidthIndex));
    const vias = info.viaSizes.length ? info.viaSizes : [{ diameter: 0, drill: 0 }];
    viaSelect.replaceChildren(
      ...vias.map((v, i) => option(String(i), i === 0 ? "Net class via" : `${mmText(v.diameter)} / ${mmText(v.drill)}`)),
      ...(info.useCustom ? [option("custom", `Custom: ${mmText(info.custom.via)} / ${mmText(info.custom.drill)}`)] : []),
    );
    viaSelect.value = info.useCustom ? "custom" : String(Math.max(0, info.viaSizeIndex));
    autoWidthButton.setAttribute("aria-pressed", String(info.useConnectedWidth));
    const pairs = info.diffPairs.length ? info.diffPairs : [{ width: 0, gap: 0, viaGap: 0 }];
    dpSelect.replaceChildren(
      ...pairs.map((d, i) =>
        Object.assign(document.createElement("option"), {
          value: String(i),
          textContent: i === 0 ? "Netclass pair" : `${mmText(d.width)}, gap ${mmText(d.gap)}`,
        }),
      ),
    );
    dpSelect.value = String(Math.max(0, info.diffPairIndex));
    modeSelect.value = info.state?.mode ?? "walkaround";
    if (document.activeElement !== spreadGap.input) spreadGap.setValue(info.spreadDistance);
    keepRouterSettings(info);
    syncRouteType(info.state?.routeType ?? "single");
  };
  /** pcbnew's Route Single Track (X) and Route Differential Pair (6): what the next route is. */
  const setRouteType = async (type: RouterState["routeType"], byKey = false) => {
    const was = routeTypeSwitch.querySelector<HTMLElement>('[aria-checked="true"]')?.dataset.type;
    const r = await route.configure({ routeType: type });
    if (!r.ok) page.status(`Route type unchanged: ${r.error}`);
    const now = route.state?.routeType ?? "single";
    syncRouteType(now);
    if (byKey && now !== was) showChange(now === "single" ? "board.route" : "board.routePair");
  };
  for (const b of routeTypeSwitch.querySelectorAll<HTMLButtonElement>("button")) {
    b.addEventListener("click", () => {
      setTool("route");
      void setRouteType(b.dataset.type as RouterState["routeType"]);
    });
  }
  tooltipsOf($("route-panel"));
  /** The label's text beside @a control shows its key. */
  const beside = (control: HTMLElement) => control.parentElement!.querySelector("span")!;
  keyed(gridSelect, "board.gridNext", { back: "board.gridPrevious", at: beside(gridSelect) });
  keyed($("item-grids-on"), "board.itemGrids");
  keyed(layerSelect, "board.layerNext", { back: "board.layerPrevious", at: beside(layerSelect), run: false });
  keyed(layerPairButton, "board.cycleLayerPair", { run: false, at: $("route-layer-pair-label") });
  keyed(widthSelect, "board.widthNext", { back: "board.widthPrevious", at: beside(widthSelect), run: false });
  keyed(dpSelect, "board.pairSizeNext", { back: "board.pairSizePrevious", at: beside(dpSelect) });
  keyed(viaSelect, "board.viaSizeNext", { back: "board.viaSizePrevious", at: beside(viaSelect), run: false });
  keyed(modeSelect, "board.routerMode", { at: beside(modeSelect) });
  keyed(autoWidthButton, "board.autoWidth");
  keyed(customSizesButton, "board.customSizes", { run: false });
  keyed($("route-settings"), "board.routerSettings");
  for (const [type, command] of [["single", "board.route"], ["diffPair", "board.routePair"]] as const)
    keyed(routeTypeSwitch.querySelector<HTMLElement>(`[data-type="${type}"]`)!, command, { run: false });
  dpSelect.addEventListener("change", () => void route.configure({ diffPairIndex: Number(dpSelect.value) }));

  let gridSize: GridSize = gridOf(String(saved.grid ?? FIRST_GRID)) ?? [FIRST_GRID, FIRST_GRID];
  let gridStyle: GridStyle = saved.gridStyle ?? "off";
  let lastGrid: GridSize | null = null;
  let itemGrids = saved.itemGrids ?? { on: false, grids: {} };
  const sendGrid = () =>
    page.client.request("sharedcopper.viewer.v1.SetGrid", {
      size: gridSize,
      origin: origins.now.grid,
      snap: true,
      visible: gridStyle !== "off",
      overrides: itemGrids.on ? itemGrids.grids : {},
    });
  /** KiCad's sizes, the user's own, and the way to a new one. */
  const listGrids = () => {
    const option = (value: string, text: string) => Object.assign(document.createElement("option"), { value, textContent: text });
    const more = option("custom", "Custom…");
    more.dataset.opens = "dialog";
    gridSelect.replaceChildren(...GRIDS.map(([label, nm]) => option(String(nm), label)), ...customGrids().map((g) => option(gridKey(g), gridLabel(g))), more);
    // (one from another browser, or just taken out of the list, stays while it is in use)
    if (![...gridSelect.options].some((o) => o.value === gridKey(gridSize))) more.before(option(gridKey(gridSize), gridLabel(gridSize)));
    gridSelect.value = gridKey(gridSize);
  };
  const setGrid = (g: GridSize) => {
    if (gridKey(g) !== gridKey(gridSize)) lastGrid = gridSize;
    gridSize = g;
    viewState.patch({ grid: g[0] === g[1] ? g[0] : g });
    void sendGrid();
  };
  const customGrid = new CustomGridDialog((g) => {
    rememberGrid(g, GRIDS.map(([, nm]) => nm));
    setGrid(g);
    listGrids();
  }, listGrids);
  /** pcbnew's Cycle Fast Grid, between the last two used. */
  const swapGrid = () => {
    if (!lastGrid) return;
    setGrid(lastGrid);
    listGrids();
    showChange("board.gridNext");
  };
  const itemGridsBtn = $<HTMLButtonElement>("item-grids-on");
  const setItemGrids = (next: typeof itemGrids) => {
    itemGrids = next;
    itemGridsBtn.setAttribute("aria-pressed", String(next.on));
    viewState.patch({ itemGrids: next });
    void sendGrid();
  };
  itemGridsBtn.setAttribute("aria-pressed", String(itemGrids.on));
  const itemGridsDialog = new ItemGridsDialog(
    () => [...GRIDS.map(([label, nm]): [string, string] => [String(nm), label]), ...customGrids().map((g): [string, string] => [gridKey(g), gridLabel(g)])],
    (grids) => setItemGrids({ on: Object.keys(grids).length > 0, grids }),
  );
  const openItemGrids = () => itemGridsDialog.open(itemGrids.grids, gridSelect.selectedOptions[0].text);
  $("item-grids-edit").addEventListener("click", openItemGrids);
  // (With none set there is nothing to turn on yet)
  itemGridsBtn.addEventListener("click", () => (Object.keys(itemGrids.grids).length ? setItemGrids({ ...itemGrids, on: !itemGrids.on }) : openItemGrids()));
  /** The grid that what is selected keeps to: the coarsest of its items' own (GRID_HELPER::GetSelectionGrid). */
  const selectionGrid = (): GridSize => {
    if (!itemGrids.on) return gridSize;
    const own = tool.selectedItems.map((i) => {
      const kind = gridKindOf(i.class);
      return (kind && itemGrids.grids[kind]) || gridSize;
    });
    return own.reduce((a, b) => (b[0] > a[0] ? b : a), own[0] ?? gridSize);
  };
  const origins = new OriginTool({
    client: page.client,
    session,
    picker,
    status: page.status,
    onChange: () => {
      void sendGrid();
      overlay.draw();
    },
  });
  listGrids();
  await origins.refresh();
  await sendGrid();
  session.onProjectFile(() => void origins.refresh());
  gridSelect.addEventListener("change", () => {
    const g = gridOf(gridSelect.value);
    if (g) return setGrid(g);
    gridSelect.value = gridKey(gridSize);
    customGrid.open(gridSize);
  });
  layerSelect.addEventListener("change", () => void route.switchLayer(Number(layerSelect.value)));
  widthSelect.addEventListener("change", () => {
    if (widthSelect.value !== "custom") void route.configure({ trackWidthIndex: Number(widthSelect.value) });
  });
  viaSelect.addEventListener("change", () => {
    if (viaSelect.value !== "custom") void route.configure({ viaSizeIndex: Number(viaSelect.value) });
  });
  // pcbnew's toolbar toggle Automatically Select Track Width: a route started on a track takes its width
  autoWidthButton.addEventListener("click", () => void route.configure({ autoWidth: autoWidthButton.getAttribute("aria-pressed") !== "true" }));
  customSizesButton.addEventListener("click", () => void trackSize.open());
  $("route-settings").addEventListener("click", () => void routerSettings.open());
  modeSelect.addEventListener("change", () => void route.configure({ mode: modeSelect.value as RouterState["mode"] }));
  await page.client.request("sharedcopper.router.v1.Configure", keptRouterSettings());
  await fillRouterChoices();
  await updateUnrouted();

  // A new project file (a peer's, an undo or redo, a restore) brings new net classes and presets: the
  // same width and via stay chosen where the new lists have them, else the net class's (index 0). Board
  // Setup may also have changed the layers: the layer list and layer choices follow (a removed active
  // layer gives way to F.Cu).
  let routerChoicesQueue = Promise.resolve();
  const refreshRouterChoices = async () => {
    const before = route.info?.ok ? route.info : null;
    await page.refreshLayers();
    let info = await route.refreshInfo();
    if (info.ok && !info.copperLayers.some((l) => l.id === info.activeLayer)) {
      await route.switchLayer(0);
      info = await route.refreshInfo();
      if (info.ok) page.markActiveLayer(info.activeLayer);
    }
    if (before && info.ok) {
      const width = before.trackWidthIndex > 0 ? before.trackWidths[before.trackWidthIndex] : undefined;
      const wantWidth = width === undefined ? 0 : Math.max(0, info.trackWidths.findIndex((w, i) => i > 0 && w === width));
      const via = before.viaSizeIndex > 0 ? before.viaSizes[before.viaSizeIndex] : undefined;
      const wantVia =
        via === undefined
          ? 0
          : Math.max(0, info.viaSizes.findIndex((v, i) => i > 0 && v.diameter === via.diameter && v.drill === via.drill));
      const cfg: RouterConfig = {
        ...(wantWidth !== info.trackWidthIndex ? { trackWidthIndex: wantWidth } : {}),
        ...(wantVia !== info.viaSizeIndex ? { viaSizeIndex: wantVia } : {}),
      };
      if (Object.keys(cfg).length) await route.configure(cfg);
    }
    await fillRouterChoices();
    fillZoneLayers();
  };
  session.onProjectFile(() => {
    routerChoicesQueue = routerChoicesQueue.then(refreshRouterChoices, refreshRouterChoices);
  });

  // ---- Zones
  const zoneFormWrap = $<HTMLDetailsElement>("zone-form-wrap");
  const zoneForm = $<HTMLFormElement>("zone-form");
  const zoneTitle = $("zone-title");
  const zoneStatus = $("zone-status");
  const zf = <T extends HTMLElement>(fieldName: string) => zoneForm.elements.namedItem(fieldName) as T;
  const nm = (mmStr: string) => Math.round(Number(mmStr) * 1e6);
  const mmField = (nmv: number | undefined) => (nmv === undefined ? "" : String(+(nmv / 1e6).toFixed(4)));
  let selectedZone: string | null = null;

  zf<HTMLSelectElement>("net").replaceChildren(
    ...nets.map((n) => Object.assign(document.createElement("option"), { value: n.name, textContent: n.name || "<no net>" })),
  );
  // The zone's copper layers: chips, one or more on (pcbnew's zone dialog's layer list)
  const zoneLayersEl = $("zone-layers");
  let zoneLayers: number[] = [];
  const copperOrder = () => (route.info?.copperLayers ?? []).map((l) => l.id);
  const renderZoneLayers = () => {
    zoneLayersEl.replaceChildren(
      ...(route.info?.copperLayers ?? []).map((l) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "chip";
        b.setAttribute("role", "checkbox");
        b.setAttribute("aria-checked", String(zoneLayers.includes(l.id)));
        b.dataset.layer = String(l.id);
        b.textContent = l.name;
        b.addEventListener("click", () => {
          const on = zoneLayers.includes(l.id);
          // A copper thieving zone has one layer
          if (zoneThieving && !on) zoneLayers = [];
          if (on && zoneLayers.length === 1) {
            page.status("A zone needs at least one layer");
            return;
          }
          const order = copperOrder();
          zoneLayers = (on ? zoneLayers.filter((x) => x !== l.id) : [...zoneLayers, l.id]).sort((p, q) => order.indexOf(p) - order.indexOf(q));
          renderZoneLayers();
          applyZoneSettings();
        });
        return b;
      }),
    );
  };
  // Copper zone or rule area (pcbnew's Add Filled Zone and Draw Rule Area, Ctrl+Shift+K); a rule area has no
  // net or fill settings, but what it keeps out (DIALOG_RULE_AREA_PROPERTIES). An existing zone's kind stays.
  const KEEPOUTS = [
    ["tracks", "Tracks"],
    ["vias", "Vias"],
    ["pads", "Pads"],
    ["zoneFills", "Zone fills"],
    ["footprints", "Footprints"],
  ] as const;
  type Keepout = NonNullable<ZoneSettings["keepout"]>;
  const COPPER_ONLY = ["net", "priority", "clearance", "minWidth", "padConnection", "thermalGap", "thermalSpokeWidth", "fillMode"];
  /** What a copper thieving zone (no net, stamps for even plating) has none of. */
  const NOT_THIEVING = ["net", "priority", "padConnection", "thermalGap", "thermalSpokeWidth", "fillMode"];
  let zoneRuleArea = false;
  let zoneThieving = false;
  /** The next new zone's settings beyond the card's fields (All settings…). */
  let newZoneExtra: ZoneSettings = {};
  let zoneKeepout: Keepout = { tracks: true, vias: true, pads: true, zoneFills: false, footprints: false };
  const zoneKindEl = $("zone-kind");
  type ZoneKind = "copper" | "rule" | "thieving";
  const ZONE_KINDS: [ZoneKind, string][] = [
    ["copper", "Copper zone"],
    ["rule", "Rule area"],
    ["thieving", "Thieving"],
  ];
  const zoneKind = (): ZoneKind => (zoneRuleArea ? "rule" : zoneThieving ? "thieving" : "copper");
  const renderZoneKind = () => {
    zoneKindEl.replaceChildren(
      ...ZONE_KINDS.map(([kind, label], i) => {
        const b = document.createElement("button");
        b.type = "button";
        b.setAttribute("role", "radio");
        b.dataset.kind = kind;
        b.textContent = label;
        b.setAttribute("aria-checked", String(zoneKind() === kind));
        b.tabIndex = zoneKind() === kind ? 0 : -1;
        b.disabled = !!selectedZone;
        b.addEventListener("click", () => setZoneKind(kind));
        b.addEventListener("keydown", (e) => {
          const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
          if (!step) return;
          e.preventDefault();
          setZoneKind(ZONE_KINDS[(i + step + ZONE_KINDS.length) % ZONE_KINDS.length][0]);
          (zoneKindEl.querySelector(`[aria-checked="true"]`) as HTMLElement | null)?.focus();
        });
        return b;
      }),
    );
    for (const n of COPPER_ONLY) (zf<HTMLElement>(n).closest("label") as HTMLElement).hidden = zoneRuleArea || (zoneThieving && NOT_THIEVING.includes(n));
    $("zone-keepout-row").hidden = !zoneRuleArea;
    $("zone-keepout").replaceChildren(
      ...KEEPOUTS.map(([k, label]) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "chip";
        b.setAttribute("role", "checkbox");
        b.dataset.keepout = k;
        b.setAttribute("aria-checked", String(!!zoneKeepout[k]));
        b.textContent = label;
        b.addEventListener("click", () => {
          zoneKeepout = { ...zoneKeepout, [k]: !zoneKeepout[k] };
          renderZoneKind();
          applyZoneSettings();
        });
        return b;
      }),
    );
  };
  /** The next zone's kind (an existing zone's is fixed, as in pcbnew). */
  const setZoneKind = (kind: ZoneKind) => {
    if (selectedZone || zoneKind() === kind) return;
    zoneRuleArea = kind === "rule";
    zoneThieving = kind === "thieving";
    newZoneExtra = {};
    // A copper thieving zone has one layer (pcbnew's Draw Copper Thieving Zone)
    if (zoneThieving && zoneLayers.length > 1) {
      zoneLayers = [zoneLayers.includes(route.activeLayer) ? route.activeLayer : zoneLayers[0]];
      renderZoneLayers();
    }
    renderZoneKind();
  };

  // Board Setup may have removed a layer: the zone keeps the ones still there (or the active layer)
  const fillZoneLayers = () => {
    const order = copperOrder();
    zoneLayers = zoneLayers.filter((id) => order.includes(id));
    if (!zoneLayers.length) zoneLayers = [route.activeLayer];
    renderZoneLayers();
  };
  fillZoneLayers();

  const showZoneSettings = (s: ZoneSettings) => {
    zf<HTMLSelectElement>("net").value = s.net ?? "";
    zoneLayers = s.layers?.length ? [...s.layers] : [route.activeLayer];
    renderZoneLayers();
    zoneRuleArea = !!s.ruleArea;
    zoneThieving = !s.ruleArea && s.fillMode === "thieving";
    if (s.keepout) zoneKeepout = { ...s.keepout };
    renderZoneKind();
    zf<HTMLInputElement>("priority").value = String(s.priority ?? 0);
    zf<HTMLInputElement>("clearance").value = mmField(s.clearance);
    zf<HTMLInputElement>("minWidth").value = mmField(s.minWidth);
    zf<HTMLSelectElement>("padConnection").value = s.padConnection ?? "thermal";
    zf<HTMLInputElement>("thermalGap").value = mmField(s.thermalGap);
    zf<HTMLInputElement>("thermalSpokeWidth").value = mmField(s.thermalSpokeWidth);
    zf<HTMLSelectElement>("fillMode").value = s.fillMode ?? "solid";
    zf<HTMLInputElement>("name").value = s.name ?? "";
  };
  const readZoneSettings = (): ZoneSettings => {
    const common = { layers: [...zoneLayers], name: zf<HTMLInputElement>("name").value };
    if (zoneRuleArea) return { ...common, ruleArea: true, keepout: { ...zoneKeepout } };
    const sizes = { clearance: nm(zf<HTMLInputElement>("clearance").value), minWidth: nm(zf<HTMLInputElement>("minWidth").value) };
    if (zoneThieving) return { ...common, ...sizes, ruleArea: false, fillMode: "thieving" };
    const priority = zf<HTMLInputElement>("priority").value.trim();
    const pads = zf<HTMLSelectElement>("padConnection").value as ZoneSettings["padConnection"];
    return {
      ...common,
      ...sizes,
      net: zf<HTMLSelectElement>("net").value,
      ruleArea: false,
      // (empty: a new zone gets the lowest priority no other has, as pcbnew's)
      ...(priority ? { priority: Number(priority) || 0 } : {}),
      ...(pads === "inherited" ? {} : { padConnection: pads }),
      thermalGap: nm(zf<HTMLInputElement>("thermalGap").value),
      thermalSpokeWidth: nm(zf<HTMLInputElement>("thermalSpokeWidth").value),
      fillMode: zf<HTMLSelectElement>("fillMode").value as ZoneSettings["fillMode"],
    };
  };
  /** The card's fields a new zone doesn't take from the one shown before: its place in the order and its name. */
  const clearNewZone = () => {
    zf<HTMLInputElement>("priority").value = "";
    zf<HTMLInputElement>("name").value = "";
  };
  const zoneDefaults = (await page.client.request("sharedcopper.zone.v1.Defaults", { layer: route.activeLayer })).settings;
  showZoneSettings(zoneDefaults);
  clearNewZone();

  const snapToGrid = (p: { x: number; y: number }) => origins.snap(p, gridSize);
  // pcbnew's point editor on selected graphic shapes and zones: the core draws the handles
  const pointEditor = new PointEditor(page.client, session, () => pointer?.refresh());
  tool.pointEditor = pointEditor;
  const angles = new LineAngleSetting(page.client);
  await angles.init();
  const zoneTool = new ZoneDrawTool(page.client, view, session, angles, {
    newZoneSettings: () => ({ ...newZoneExtra, ...readZoneSettings() }),
    onState(s, message) {
      zoneStatus.textContent = s?.drawing
        ? `Drawing ${zoneTool.cutoutOf ? "cutout" : zoneRuleArea ? "rule area" : "zone"}: ${s.points?.length ?? 0} corners${message ? ` · ${message}` : ""}`
        : message ?? "";
      syncZoneHint();
      overlay.draw();
    },
    onCreated: () =>
      page.status(
        zoneTool.cutoutOf ? "Zone cutout applied" : zoneTool.similarTo ? "Similar zone added" : zoneRuleArea ? "Rule area added" : "Zone added and filled",
      ),
    onContextMenu: (world, css) => contextMenu.openZone(world, css),
  });

  // What the zone tool's next click does, and its keys as buttons
  const zoneHint = new StepHint(page.stage, () => {}, angles.control());
  const syncZoneHint = () => {
    if (toolName !== "zone") return zoneHint.hide();
    const what = zoneTool.cutoutOf ? "Zone Cutout" : zoneTool.similarTo ? "Similar Zone" : zoneRuleArea ? "Draw Rule Area" : "Draw Zone";
    const corners = zoneTool.state?.points?.length ?? 0;
    if (!zoneTool.drawing) zoneHint.show(`${what}: Click the first corner`, { Done: () => setTool("select") });
    else
      zoneHint.show(`${what}: Click the next corner${corners > 2 ? "; to finish, double-click[, press {board.zoneFinish},] or click the first corner" : ""}`, {
        "Delete Last Point": () => zoneTool.undoCorner(),
        ...(corners > 2 && { "Close Outline": () => zoneTool.finish() }),
        Cancel: () => zoneTool.cancel(),
      });
  };

  overlay.painters.push(
    (ctx) => zoneTool.paint(ctx),
    (ctx) => {
      if (tool.box) paintSelectionBox(ctx, view, tool.box, page.stage.dataset.theme === "light");
    },
  );

  // (the card is the selected zone's once its settings are in: a change before that is the next zone's, not
  // one of the selected zone's settings mixed with the next zone's)
  let zoneShown: string | null = null;
  /** Puts the next zone's settings back, while the panel shows a selected zone's. */
  let nextZone: (() => void) | null = null;
  const keepNextZone = () => {
    const [rule, thieving, layers, keepout] = [zoneRuleArea, zoneThieving, zoneLayers, zoneKeepout];
    const values = ["net", "clearance", "minWidth", "padConnection", "thermalGap", "thermalSpokeWidth", "fillMode"].map((n) => [n, zf<HTMLInputElement>(n).value]);
    return () => {
      [zoneRuleArea, zoneThieving, zoneLayers, zoneKeepout] = [rule, thieving, layers, keepout];
      for (const [n, v] of values) zf<HTMLInputElement>(n).value = v;
      fillZoneLayers();
    };
  };
  const zoneSelected = async (kiid: string | null) => {
    zoneShown = kiid;
    if (kiid) {
      const { info } = await page.client.request("sharedcopper.zone.v1.Info", { kiid });
      if (zoneShown !== kiid) return;
      if (!selectedZone) nextZone = keepNextZone();
      selectedZone = kiid;
      zoneTitle.textContent = "Selected zone settings";
      renderZoneKind();
      zoneFormWrap.open = true;
      if (info) showZoneSettings(info.settings);
      return;
    }
    selectedZone = null;
    zoneTitle.textContent = "New zone settings";
    // (It takes after a copper zone, as pcbnew's; a rule area has no net or sizes to take, and Z draws a zone)
    if (zoneKind() !== "copper") nextZone?.();
    nextZone = null;
    renderZoneKind();
    clearNewZone();
  };
  zoneSelectedHook = zoneSelected;
  let zoneManager: ZoneManagerPanel;

  /** @a kiid's settings, with a fill to go with them: the one that follows every edit, if that is on. */
  const setZoneSettings = (kiid: string, settings: ZoneSettings) =>
    session.edit(
      () => page.client.request("sharedcopper.zone.v1.SetSettings", { kiid, settings, refill: !session.autoRefill }),
      session.autoRefill ? {} : { refill: [kiid] },
    );
  // A change to the selected zone's settings applies at once (refilled); with none selected, the next zone's
  function applyZoneSettings() {
    if (!selectedZone) return;
    const kiid = selectedZone;
    void setZoneSettings(kiid, readZoneSettings()).then((r) =>
      page.status(r.ok ? (zoneRuleArea ? "Rule area updated" : "Zone updated") : `Could not update zone: ${r.error}`),
    );
  }

  // pcbnew's Copper Zone Properties and Rule Area Properties (Properties…, E; All settings…)
  const zoneDialog = new ZonePropertiesDialog({ client: page.client, layers: () => route.info?.copperLayers ?? [] });
  const asSentence = (error: string | undefined, otherwise: string) =>
    error ? `${error[0].toUpperCase()}${error.slice(1)}${/[.!?]$/.test(error) ? "" : "."}` : otherwise;
  const openZoneProperties = async (kiid: string) => {
    const { info } = await page.client.request("sharedcopper.zone.v1.Info", { kiid });
    if (!info) return;
    const done = await zoneDialog.ask(info.settings, async (settings) => {
      const r = await setZoneSettings(kiid, settings);
      return r.ok ? "" : asSentence(r.error, "Could not change the zone.");
    });
    if (done && selectedZone === kiid) await zoneSelected(kiid);
  };
  $("zone-all-settings").addEventListener("click", () => {
    if (selectedZone) {
      void openZoneProperties(selectedZone);
      return;
    }
    void zoneDialog.ask(
      { ...zoneDefaults, ...newZoneExtra, ...readZoneSettings() },
      async (settings) => {
        const priority = zf<HTMLInputElement>("priority").value;
        showZoneSettings({ ...zoneDefaults, ...settings });
        zf<HTMLInputElement>("priority").value = priority;
        newZoneExtra = settings;
        return "";
      },
      { copper: "New Copper Zone Properties", rule: "New Rule Area Properties", thieving: "New Copper Thieving Zone Properties" }[zoneKind()],
    );
  });
  /** pcbnew's Duplicate Zone onto Layer…: the zone's settings to change, then the copy. */
  const duplicateZone = async (kiid: string) => {
    const { info } = await page.client.request("sharedcopper.zone.v1.Info", { kiid });
    if (!info) return;
    let copy: string | undefined;
    const done = await zoneDialog.ask(
      info.settings,
      async (settings) => {
        const r = await session.edit(async () => {
          const d = await page.client.request("sharedcopper.zone.v1.Duplicate", { kiid, settings });
          copy = d.kiid;
          return d;
        });
        return r.ok ? "" : asSentence(r.error, "Could not duplicate the zone.");
      },
      info.settings.ruleArea ? "Duplicate Rule Area onto Layer" : "Duplicate Zone onto Layer",
    );
    if (done && copy) await tool.select([copy]);
  };
  /** KiCad's sentences about the zones left out of a merge, one per zone (MergeableZones()), as short reasons. */
  const mergeReasons = (skipped: string[]) => {
    const short: [RegExp, string][] = [
      [/netcodes/, "different nets"],
      [/rule areas/, "rule areas"],
      [/layer sets/, "different layers"],
      [/intersect/, "no overlap"],
    ];
    return [...new Set(skipped.map((s) => short.find(([re]) => re.test(s))?.[1] ?? s))].join(", ");
  };
  /** pcbnew's Merge Zones: into the first one selected. */
  const mergeZones = async (kiids: string[]) => {
    let merged: string | undefined;
    let skipped: string[] = [];
    const r = await session.edit(async () => {
      const m = await page.client.request("sharedcopper.zone.v1.Merge", { kiids });
      merged = m.kiid;
      skipped = m.skipped ?? [];
      return m;
    });
    if (r.ok && merged) {
      await tool.select([merged]);
      page.status(skipped.length ? `Zones merged; skipped others (${mergeReasons(skipped)})` : "Zones merged");
    } else page.status(`Could not merge zones: ${mergeReasons(skipped) || (r.error ?? "unknown error")}`);
    return r;
  };
  /** pcbnew's Zone Priority menu: above or below the zones it overlaps. */
  const moveZonePriority = async (kiid: string, move: "top" | "raise" | "lower" | "bottom") => {
    const r = await session.edit(() => page.client.request("sharedcopper.zone.v1.Priority", { kiid, move }));
    page.status(
      !r.ok
        ? (r.error ?? "Could not change the zone's priority")
        : r.ops?.length
          ? "Zone priority changed"
          : `No overlapping zone has a ${move === "top" || move === "raise" ? "higher" : "lower"} priority`,
    );
    if (r.ok && selectedZone === kiid) await zoneSelected(kiid);
    return r;
  };
  const fillSelected = async (kiids: string[], unfill: boolean) => {
    if (!unfill && (await session.fillIsSlow(kiids))) {
      session.fillLater(kiids);
      page.status(`Filling ${kiids.length} zone${kiids.length === 1 ? "" : "s"} on the server…`);
      return;
    }
    const r = await session.edit(() => page.client.request("sharedcopper.zone.v1.Fill", { kiids, unfill }), { refill: false });
    page.status(r.ok ? `${unfill ? "Unfilled" : "Filled"} ${kiids.length} zone${kiids.length === 1 ? "" : "s"}` : `Fill failed: ${r.error}`);
  };
  /** pcbnew's Create Corner, Remove Corner and Chamfer Corner on the selected zone, polygon or line. */
  const editCorner = async (action: PointEditCorner, at: { x: number; y: number }) => {
    const r = await pointEditor.corner(action, at);
    if (!r.ok) page.status(r.error ?? "Could not change the corner");
    return r;
  };
  zoneForm.addEventListener("change", applyZoneSettings);
  zoneForm.addEventListener("submit", (e) => e.preventDefault());

  /** @a here: on this page, however long it takes. */
  const fillAll = async (unfill = false, here = false): Promise<EditResult> => {
    if (!unfill && !here && (await session.fillIsSlow([]))) {
      session.fillOnServer();
      page.status("Filling zones on the server…");
      return { ok: true, ops: [] };
    }
    page.status(unfill ? "Unfilling zones…" : "Filling zones…");
    const r = await session.edit(() => page.client.request("sharedcopper.zone.v1.Fill", { kiids: [], unfill }), { refill: false });
    page.status(
      r.ok
        ? `${unfill ? "Unfilled" : "Filled"} ${(r as { zones?: number }).zones ?? ""} zones locally (${((r as { ms?: number }).ms ?? 0).toFixed(0)} ms)`
        : `Fill failed: ${r.error}`,
    );
    return r;
  };
  $("zone-fill").addEventListener("click", () => void fillAll());
  $("zone-unfill").addEventListener("click", () => void fillAll(true));
  $("zone-fill-server").addEventListener("click", () => session.fillOnServer());
  tooltipsOf($("zone-panel"));
  keyed($("zone-fill"), "board.fillZones", { run: false });
  keyed($("zone-unfill"), "board.unfillZones", { run: false });
  keyed($("zone-fill-server"), "board.fillOnServer");
  keyed($("zone-manager-open"), "board.zoneManager");

  // pcbnew's "Automatically refill zones" (Preferences > Editing Options), per browser; on unless turned off
  const autofill = $("zone-autofill");
  const syncAutofill = () => autofill.setAttribute("aria-pressed", String(session.autoRefill));
  try {
    session.autoRefill = localStorage.getItem(AUTOFILL_KEY) !== "0";
  } catch {
    session.autoRefill = true; // storage blocked: the default
  }
  syncAutofill();
  keyed(autofill, "board.refillZones");
  autofill.addEventListener("click", () => {
    session.autoRefill = !session.autoRefill;
    try {
      localStorage.setItem(AUTOFILL_KEY, session.autoRefill ? "1" : "0");
    } catch {
      // private window: not remembered
    }
    syncAutofill();
    page.status(session.autoRefill ? "Zones refill after each edit" : keys.label("Zones refill only on Fill all", "board.fillZones"));
  });

  // ---- Footprints: chooser (A), placement, update from library, Change Footprint dialog
  const fplib = new FootprintLibrary(page.client, new URL("/fplib/", location.href).href);
  const placeTool = new PlaceTool(
    page.client,
    view,
    session,
    snapToGrid,
    (kiid, message) => {
      page.status(message);
      setTool("select");
      if (kiid) void tool.select([kiid]);
    },
    () => overlay.draw(),
    (world, css) => contextMenu.openPlace(world, css),
  );
  overlay.painters.push((ctx) => placeTool.paint(ctx));
  overlay.painters.push((ctx) => origins.paint(ctx, (x, y) => view.worldToCss(x, y)));
  // The local coordinates origin once Space has set it (a small target, as pcbnew's origin markers)
  let originSet = false;
  let lastOrigin = { ...page.coords.localOrigin };
  page.coords.onChange = (s) => {
    if (s.localOrigin.x !== lastOrigin.x || s.localOrigin.y !== lastOrigin.y) originSet = true;
    lastOrigin = { ...s.localOrigin };
    if (s.polar !== !!viewState.state.polar) viewState.patch({ polar: s.polar });
    overlay.draw();
  };
  overlay.painters.push((ctx) => {
    if (!originSet) return;
    const o = page.coords.localOrigin;
    const p = view.worldToCss(o.x, o.y);
    if (!p) return;
    ctx.save();
    ctx.strokeStyle = "rgba(255, 196, 60, 0.95)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
    ctx.moveTo(p.x - 9, p.y);
    ctx.lineTo(p.x + 9, p.y);
    ctx.moveTo(p.x, p.y - 9);
    ctx.lineTo(p.x, p.y + 9);
    ctx.stroke();
    ctx.restore();
  });

  const exchangeDialog = new ChangeFootprintDialog({
    client: page.client,
    session,
    fplib,
    pages: page.footprintLibraryPages,
    status: page.status,
  });
  offerPlaced(footprintsPlaced({ client: page.client, session, fplib, project: page.projectId }));
  const placementLinks = new PlacementLinksDialog({ client: page.client, session, status: page.status });

  /** The 3D models of the footprint @a kiid. (Loaded when it's first asked for; three.js after that) */
  let modelsForm: ModelsForm | null = null;
  const openFootprintModels = async (kiid: string) => {
    try {
      const { boardModels } = await import("../models3d/board-models");
      modelsForm = await boardModels({ client: page.client, session, place: { project: page.projectId() ?? null, board: session.doc }, status: page.status }, kiid);
    } catch (e) {
      page.status(`3D models: ${(e as Error).message}`);
    }
  };

  const compareFootprint = new CompareLibraryDialog<FootprintComparison>({
    kind: "footprint",
    compare: async (kiid) => {
      await fplib.libraries.ready();
      return page.client.request("sharedcopper.edit.v1.CompareFootprint", { kiid });
    },
    fetch: (official) => fplib.fetch(official),
    update: (kiid) => session.edit(() => page.client.request("sharedcopper.edit.v1.UpdateFootprint", { kiid })),
    readOnly: () => session.locked,
    status: page.status,
  });
  const updateFootprintById = async (kiid: string) => {
    const { id } = await page.client.request("sharedcopper.edit.v1.FootprintLibId", { kiid });
    if (!id) return page.status("This footprint isn't from a library");
    try {
      await fplib.ensure(id.lib);
    } catch (e) {
      return page.status(`${id.lib}:${id.name}: ${e instanceof Error ? e.message : e}`);
    }
    const r = await session.edit(() => page.client.request("sharedcopper.edit.v1.UpdateFootprint", { kiid }));
    const ref = inspector.shownFootprint?.reference ?? "";
    page.status(r.ok ? `Updated ${ref} from ${id.lib}:${id.name}` : `Update failed: ${r.error}`);
  };

  // pcbnew's Properties panel, under the inspector's quick controls
  const itemProperties = new ItemProperties({ client: page.client, session, status: page.status, redraw: () => overlay.draw() }, $<HTMLDetailsElement>("all-props"), page.stage);
  overlay.painters.push((ctx) => itemProperties.corners.paint(ctx, view));
  // Instantiate Properties Inspector
  inspector = new PropertiesInspector({
    selectProperties: (kiids) => itemProperties.select(kiids),
    client: page.client,
    session,
    tool,
    status: page.status,
    layerColor: page.layerColor,
    highlightNetByName,
    openChangeFootprint: (target) => void exchangeDialog.open(target),
    openFootprintModels: (kiid) => void openFootprintModels(kiid),
    updateFootprint: (kiid) => void updateFootprintById(kiid),
    libraryPage: (id, kiid) => fplib.pageOf(page.footprintLibraryPages(), id.lib, id.name).then((href) => href && openedFrom(href, kiid), () => null),
    onZoneSelected: (kiid) => zoneSelectedHook(kiid),
    focusZoneField: () => {
      zoneFormWrap.open = true;
      zf<HTMLElement>("net").focus();
    },
  });

  /** A new footprint follows the pointer until a click places it. */
  const startPlacing = (footprint: NewFootprint) => {
    placeTool.start(footprint);
    setTool("place");
    page.status(`Placing ${footprint.name}: click to place[ ({board.rotateCcw} rotate, {board.flip} flip, Esc cancel)]`);
  };
  // Add Footprint: the chooser, then the footprint follows the pointer
  const chooser = new FootprintChooser(fplib, page.footprintLibraryPages, "fp-chooser", "fp");
  const openChooser = async () => {
    try {
      const f = await chooser.choose({ title: "Add Footprint", ok: "Place" });
      if (!f) return;
      const { lib, name } = f;
      startPlacing({ name: `${lib}:${name}`, preview: f, add: (at) => page.client.request("sharedcopper.edit.v1.AddFootprint", { lib, name, ...at }) });
    } catch (e) {
      page.status(e instanceof Error ? e.message : String(e));
    }
  };
  $("add-footprint").addEventListener("click", () => void openChooser());

  // Place Design Block, and Save as Design Block: a block's layout
  const blockDialogs: BlockDialogDeps = {
    library: new DesignBlockLibrary({
      core: page.client,
      get project() {
        const id = page.projectId();
        return id === undefined ? null : { id, readOnly: () => session.readOnly };
      },
      user: () => name,
    }),
    half: "layout",
    sources: () => {
      if (session.readOnly) return [];
      const kiids = tool.selectedItems.filter((i) => !i.parent).map((i) => i.kiid);
      const read = (kiids: string[]) => page.client.request("sharedcopper.blocks.v1.Layout", { kiids });
      return [
        ...(kiids.length ? [{ label: "Selection", read: () => read(kiids), link: (b: DesignBlockRef) => tool.linkBlock(kiids, b) }] : []),
        { label: "Whole Board", read: () => read([]) },
      ];
    },
    manage: () => page.manageLibraries("block"),
    locked: () => (session.readOnly ? "You can view this board but not change it." : ""),
    status: page.status,
  };
  let blockChooser: DesignBlockChooser | null = null;
  const placeDesignBlock = async () => {
    const pick = await (blockChooser ??= new DesignBlockChooser(blockDialogs)).choose();
    if (!pick) return;
    setTool("select");
    const { lib, name, group, keep } = pick;
    await tool.placeBlock({ lib, name, group }, keep, page.coords.last ?? tool.pointer);
  };

  // pcbnew's Append Board
  const appendBoard = new AppendBoardDialog({
    client: page.client,
    self: session.doc,
    locked: () => (session.readOnly ? "You can view this board but not change it." : ""),
    place: (board) => {
      setTool("select");
      return tool.placeBoard(board, page.coords.last ?? tool.pointer);
    },
  });

  // pcbnew's File > Import commands that change this board
  const importDeps = { client: page.client, session, fplib, status: page.status, select: (kiids: string[]) => tool.select(kiids) };
  const importNetlist = new ImportNetlistDialog(importDeps);
  const importSession = new ImportSession(importDeps);

  // ---- pcbnew's drawing tools (lines, arcs, rectangles, circles, polygons, curves): the toolbar's
  // Draw menu, their keys, and the hint card over the canvas while one runs
  // pcbnew's Measure tool (Ctrl+Shift+M): the ruler is this page's only
  const trackSkew = new TrackSkew({
    client: page.client,
    view,
    stage: page.stage,
    picker,
    hint: stepHint,
    activeLayer: () => route.activeLayer,
    redraw: () => overlay.draw(),
    select: () => setTool("select"),
  });
  overlay.painters.unshift((ctx) => trackSkew.paint(ctx));
  // (it follows every edit, this page's own before the server has them too)
  let skewOf = "";
  session.onChange(() => {
    const now = `${session.serverSeq}.${session.pendingCount}`;
    if (now !== skewOf) trackSkew.boardChanged();
    skewOf = now;
  });
  // pcbnew's Interactive Delete Tool: it has the pointer until Esc, or until another tool is chosen
  const deleting = new DeleteItems({
    deletable: (at) => page.client.request("sharedcopper.select.v1.Deletable", at ? { x: at.x, y: at.y } : {}),
    remove: async (kiid) => {
      const r = await session.edit(() => page.client.request("sharedcopper.edit.v1.Delete", { kiids: [kiid] }));
      return r.ok ? undefined : `Can't delete: ${r.error}`;
    },
    status: (text) => page.status(text),
  });
  const toggleDeleting = async () => {
    if (view.tool === deleting) return picker.cancel();
    setTool("select");
    if (tool.keyboardDragging) await tool.cancel();
    await tool.select([]);
    const sync = (on: boolean) => {
      $("tool-delete").setAttribute("aria-pressed", String(on));
      syncToolButtons();
      pointer?.refresh();
    };
    picker.hold(deleting, () => {
      stepHint.hide();
      sync(false);
      void deleting.stop();
    });
    sync(true);
    stepHint.show(DELETE_HINT, { Done: { key: "Esc", run: () => picker.cancel() } });
  };
  const measure = new MeasureTool(page.client, "board", {
    onState(s) {
      if (s.strings?.length) page.status(`Measure: ${s.strings.join(" · ")}`);
      else if (s.active) page.status(MEASURE_PROMPT);
    },
    // Esc with nothing shown ends pcbnew's tool: back to selecting
    onEnd: () => {
      if (toolName === "measure") setTool("select");
    },
    onMessage: (text) => page.status(text),
  });
  const drawing = new PcbDrawingTool(page.client, "board", session, document.body, angles, {
    onState(s) {
      drawHint.sync(s);
      pointer?.refresh();
      if (s.tool && toolName === "draw") keyHints(hintsEl, isShapeEditTool(s.tool) ? SHAPE_EDIT_HINTS : s.tool === "via" || s.tool === "subGrid" || (s.tool === "viaStack" && !s.viaStack?.staggered) ? VIA_HINTS : TOOL_HINTS.draw);
      // Esc with nothing in progress ends pcbnew's tool: back to selecting
      if (!s.tool && toolName === "draw") setTool("select");
    },
    onMessage: (text) => page.status(text),
    onSelection: () => void tool.refresh(),
    onTuningSettings: () => tuningDialog.open(drawing.state.tuning),
    onStackPresets: () => editStackPresets(),
    onSubGrid: (kiid) => {
      setTool("select");
      void tool.select([kiid]);
      itemProperties.open();
    },
    onResumeRoute: (at) => {
      setTool("route");
      void route.resumeAt(at);
    },
    flippedView: () => view.mirrored,
    // pcbnew's dialog of the new text, text box or table, before it is placed (a new leader's, after)
    onDialog: (d, submit) =>
      d.kind === "viaStitch"
        ? viaStitchDialog.ask(d, submit)
        : d.kind === "viaStack"
          ? viaStackDialog.ask(d, submit)
        : d.kind === "dimension"
          ? dimensionDialog.ask(d, submit)
          : textDialog.ask(d, submit),
  });
  const tuningDialog = new TuningSettingsDialog(drawing, (text) => page.status(text));
  // pcbnew's Text Properties, Text Box Properties and Table Properties (Properties…, E; the drawing tools)
  const textDialog = new TextPropertiesDialog({ client: page.client, session, status: page.status });
  // pcbnew's Dimension Properties (Properties…, E; a new leader)
  const dimensionDialog = new DimensionPropertiesDialog({ client: page.client, session, status: page.status });
  /** The drawing tools' layer: pcbnew's active layer. */
  const activeLayer = async () => {
    const s = await page.client.request("sharedcopper.pcbdraw.v1.State", {});
    if (s.layer === undefined) throw new Error(s.error ?? "The board has no active layer.");
    return s.layer;
  };
  const imageDialog = new ReferenceImagePropertiesDialog({ client: page.client, session, status: page.status });
  const barcodeDialog = new BarcodePropertiesDialog({
    client: page.client,
    session,
    status: page.status,
    pick: (kind, prompt) => picker.pick(kind, prompt),
    activeLayer,
    select: (kiids) => tool.select(kiids),
  });
  const microwaveDialog = new MicrowaveDialog({
    client: page.client,
    session,
    status: page.status,
    pick: (kind, prompt, line) => picker.pick(kind, prompt, line),
    select: (kiids) => tool.select(kiids),
    place: (name, preview, shape) => startPlacing({ name, preview, add: (at) => page.client.request("sharedcopper.edit.v1.AddMicrowaveShape", { ...shape, ...at }) }),
  });
  const openGrouping = () => void boardSetup.show("board-drill-chart");
  const drillSymbolsDialog = new DrillSymbolsDialog({ client: page.client, session, status: page.status, grouping: openGrouping, select: (kiids) => tool.select(kiids) });
  const boardTableDialog = new BoardTablePropertiesDialog({
    client: page.client,
    session,
    status: page.status,
    grouping: openGrouping,
    drillSymbols: () => void drillSymbolsDialog.open(),
  });
  // pcbnew's Add Board Characteristics, Add Stackup Table, Add Drill Chart, and Add Drill Map. They go on a layer for
  // drawings or comments, which is shown then.
  const placeBoardTable = async (kind: BoardTableKind) => {
    const layer = await activeLayer();
    setTool("select");
    await tool.placeBoardTable(kind, layer, page.showLayer, page.coords.last ?? tool.pointer);
  };
  const addDrillMap = async () => {
    const layer = await activeLayer();
    setTool("select");
    let map: { kiid?: string; layer?: number } = {};
    const r = await session.edit(async () => (map = await page.client.request("sharedcopper.edit.v1.AddDrillMap", { layer })) as Awaited<ReturnType<typeof page.client.request<"sharedcopper.edit.v1.AddDrillMap">>>);
    if (!r.ok || !map.kiid || map.layer === undefined) return page.status(r.error ?? "Could not add the drill map.");
    await page.showLayer(map.layer);
    await tool.select([map.kiid]);
    page.status(`Drill map added on ${view.layers.find((l) => l.id === map.layer)?.name ?? "its layer"}`);
  };
  const outlinesDialog = new OutlinesDialog("board", { client: page.client, session, status: page.status, select: (kiids) => tool.select(kiids) });
  const viaStitchDialog = new ViaStitchPropertiesDialog({ client: page.client, session, status: page.status });
  /** Place Microvia Stack ends: what it places changes. */
  const editStackPresets = () => {
    if (toolName === "draw") setTool("select");
    void boardSetup.show("board-via-stacks");
  };
  const viaStackDialog = new ViaStackPropertiesDialog({ client: page.client, session, status: page.status, layers: () => view.layers, presets: editStackPresets });
  /** pcbnew's Create Stack from Selection: the microvias and tracks become one item. */
  const createViaStack = async (kiids: string[]) => {
    let made = "";
    const r = await session.edit(async () => {
      const x = await page.client.request("sharedcopper.edit.v1.CreateViaStack", { kiids });
      made = (x.ok && x.kiid) || "";
      return x;
    });
    if (!r.ok) page.status(r.error ?? "Could not create the microvia stack.");
    else if (made) await tool.select([made]);
  };
  /** pcbnew's Exclude From Stitching (stitch vias) and Clear Via Stitching Exclusions (stitches): one op group each. */
  const stitchEdit = async (what: "sharedcopper.edit.v1.ExcludeStitchVias" | "sharedcopper.edit.v1.ClearStitchExclusions", kiids: string[]) => {
    if (!kiids.length) return;
    const r = await session.edit(() => page.client.request(what, { kiids }));
    if (!r.ok) page.status(r.error ?? "Could not update the via stitching.");
  };
  const drawHint = new DrawingHint(drawing, page.stage, () => view.layers, () => tuningDialog.open(drawing.state.tuning));
  // pcbnew's layer pairs: the current pair is this person's (view state), the presets the project's
  const layerPairs = new LayerPairs({
    client: page.client,
    session,
    status: page.status,
    layers: () => view.layers,
    saved: () => viewState.state.layerPair,
    save: (pair) => viewState.patch({ layerPair: pair }),
    readOnly: () => watchOnly,
    async apply(ids) {
      drawing.layerPair = ids;
      layerPairButton.querySelector("span")!.textContent = layerPairs.describe(layerPairs.current);
      await route.configure({ layerPair: ids });
    },
  });
  layerPairButton.addEventListener("click", () => void layerPairs.dialog.open());
  const drawBtn = $<HTMLButtonElement>("tool-draw");
  const drawMenu = new PopupMenu(document.body);
  /** Start a drawing tool: from the menu, or from its key with the pointer @a at (its first point). */
  const startDrawing = (name: PcbDrawToolName, at?: { x: number; y: number }) => {
    // (the shape it changes is the one under the pointer, not the one selected)
    if (isShapeEditTool(name)) void tool.select([]);
    // (its object may be hidden)
    const grids = name === "subGrid" && view.layers.find((l) => l.name === "Sub-grids");
    if (grids) void page.showLayer(grids.id);
    setTool("draw");
    void drawing.setTool(name, { at });
    pointer?.refresh();
  };
  // pcbnew's Import Graphics… (Ctrl+Shift+F): its dialog, then the drawing tool places what it read
  const importDialog = new ImportGraphicsDialog({
    target: "board",
    client: page.client,
    activeLayer,
    place: async (imported) => {
      setTool("draw");
      const r = await drawing.setTool("importGraphics", { at: page.coords.last ?? tool.pointer, import: imported });
      return r.ok ? "" : (r.error ?? "Could not place the graphics.");
    },
    status: page.status,
  });
  /** An entry of the Draw menu was chosen, there or by a link. */
  const chooseDraw = (id: string) => {
    if (id.startsWith("origin")) {
      setTool("select");
      origins.choose(id);
    } else if (id.startsWith("constraint")) {
      if (id.startsWith("constraint:") && toolName !== "select") setTool("select");
      constraints.choose(id);
    } else if (id === "importGraphics") void importDialog.open();
    else if (id === "design-block") void placeDesignBlock();
    else if (id === "append-board") void appendBoard.open();
    else if (id === "drill-symbols") void drillSymbolsDialog.open();
    else if (id === "drill-map") void addDrillMap();
    else if (id.startsWith("board-table:")) void placeBoardTable(id.slice(12) as BoardTableKind);
    else if (id.startsWith("microwave:")) {
      setTool("select");
      void microwaveDialog.open(id.slice(10) as MicrowaveKind);
    } else if (id === "barcode") {
      setTool("select");
      void barcodeDialog.add();
    } else startDrawing(id as PcbDrawToolName);
  };
  const openDrawMenu = () => {
    const r = drawBtn.getBoundingClientRect();
    drawBtn.setAttribute("aria-expanded", "true");
    const done = () => drawBtn.setAttribute("aria-expanded", "false");
    drawMenu.open({
      at: { x: r.left, y: r.bottom + 2 },
      label: "Draw",
      returnFocus: drawBtn,
      // (pcbnew's Place menu: the constraints follow the drawing tools)
      items: [
        ...toolMenuItems(toolName === "draw" ? drawing.state.tool : ""),
        "separator",
        { id: "design-block", label: "Design Block…", icon: "designBlock" },
        { id: "append-board", label: "Append Board…", icon: "appendBoard" },
        microwaveMenu(),
        boardTableMenu(),
        constraintMenu(constraints.state, false),
        origins.menu(),
      ],
      onChoose: (id) => {
        done();
        chooseDraw(id);
      },
      onCancel: done,
    });
  };
  drawBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (drawMenu.isOpen) drawMenu.cancel();
    else openDrawMenu();
  });
  page.setLayerActivator((layerId) => void (toolName === "draw" ? drawing.setLayer(layerId) : route.switchLayer(layerId)));

  // ---- Tool switching
  type ToolName = "select" | "route" | "zone" | "draw" | "place" | "measure" | "constrain";
  const TOOLS: ToolName[] = ["select", "route", "zone"];
  let toolName: ToolName = "select";
  const hintsEl = $("tool-hints");
  const syncToolButtons = () => {
    const selecting = (toolName === "select" && view.tool !== deleting) || toolName === "place";
    for (const n of TOOLS) $(`tool-${n}`).setAttribute("aria-pressed", String(n === "select" ? selecting && !tool.lasso : n === toolName));
    $("tool-lasso").setAttribute("aria-pressed", String(selecting && tool.lasso));
  };
  const setTool = (next: ToolName) => {
    if (next === toolName) return;
    contextMenu.close();
    picker.cancel();
    if (toolName === "select" && tool.keyboardDragging) void tool.cancel();
    if (toolName === "route") void route.cancel();
    if (toolName === "zone") void zoneTool.cancel();
    if (toolName === "draw") void drawing.stop();
    if (toolName === "measure") void measure.stop();
    if (toolName === "constrain" && constraints.picking) void constraints.stop();
    const leavingPlacement = toolName === "place" && placeTool.pending;
    toolName = next;
    if (leavingPlacement) placeTool.cancel(false);
    view.tool =
      { select: tool, route, zone: zoneTool, draw: drawing, place: placeTool, measure, constrain: constraints }[next];
    if (next === "measure") void measure.start();
    syncHints();
    pointer?.refresh();
    syncToolButtons();
    drawBtn.setAttribute("aria-pressed", String(next === "draw"));
    keyHints(hintsEl, TOOL_HINTS[next]);
    page.status(
      next === "route"
        ? "Route: click a pad or track to start"
        : next === "zone"
          ? "Draw Zone"
          : next === "draw"
            ? "Draw"
            : next === "measure"
              ? MEASURE_PROMPT
              : next === "constrain"
                ? "Constraints: click shapes or points"
                : "Select",
    );
    if (next === "zone") {
      // (pcbnew's DrawZone clears the selection: the panel is the next zone's, not a selected one's)
      void tool.select([]);
      zoneFormWrap.open = true;
      void zoneSelected(null);
    } else {
      zoneTool.cutoutOf = null;
      zoneTool.similarTo = null;
    }
    syncZoneHint();
  };
  /** pcbnew's Add Zone Cutout (Shift+C): the zone tool draws outlines taken out of the zone. */
  const startZoneCutout = (kiid: string) => {
    setTool("zone");
    zoneTool.similarTo = null;
    zoneTool.cutoutOf = kiid;
    syncZoneHint();
    zoneStatus.textContent = tapText("Zone cutout: click corners, double-click to close");
    page.status("Zone cutout: click corners to cut out, double-click to close (Esc to stop)");
  };
  /** pcbnew's Add a Similar Zone: the zone tool draws zones with that one's settings. */
  const startSimilarZone = (kiid: string) => {
    setTool("zone");
    zoneTool.cutoutOf = null;
    zoneTool.similarTo = kiid;
    syncZoneHint();
    zoneStatus.textContent = tapText("Similar zone: click corners, double-click to close");
    page.status("Similar zone: click corners to outline, double-click to close (Esc to stop)");
  };
  keyHints(hintsEl, TOOL_HINTS.select);
  /** The Select tool drags a lasso, or a box; it stays so when another tool ends. */
  const setLasso = (on: boolean) => {
    tool.lasso = on;
    syncToolButtons();
    syncHints();
  };
  for (const n of TOOLS)
    $(`tool-${n}`).addEventListener("click", () => {
      picker.cancel();
      setTool(n);
      if (n === "select") setLasso(false);
    });
  $("tool-lasso").addEventListener("click", () => {
    picker.cancel();
    setTool("select");
    setLasso(true);
  });
  $("tool-delete").addEventListener("click", () => void toggleDeleting());

  // pcbnew's placement actions (Align/Distribute) and dialogs (Move Exactly, Position Relative To,
  // Create Array), and the toolbar's Arrange menu
  const placement = new PlacementActions({ client: page.client, session, tool, status: page.status });

  const dialogDeps = { client: page.client, session, tool, coords: page.coords, status: page.status, pick: picker.pick.bind(picker) };
  const moveExact = new MoveExactDialog(dialogDeps);
  const positionRelative = new PositionRelativeDialog(dialogDeps);
  const setOffset = new SetOffsetDialog(dialogDeps);
  const createArray = new CreateArrayDialog(dialogDeps);
  placement.dialogs = { moveExact, positionRelative, setOffset, createArray };
  const autorouteControl = new AutorouteControl({
    client: page.client,
    session,
    selection: () => tool.selection,
    status: page.status,
    nameOf: (id) => session.peers.get(id)?.name ?? "someone",
  });
  const arrangeBtn = $<HTMLButtonElement>("arrange-btn");
  const arrangeMenu = new PopupMenu(document.body);
  /** An entry of the Arrange menu was chosen, there or by a link. */
  const chooseArrange = (id: string) => {
    if (id === "placement-links") {
      void placementLinks.open();
      return;
    }
    if (toolName !== "select") setTool("select");
    void placement.run(id);
  };
  const openArrangeMenu = () => {
    const n = tool.selection.length;
    const r = arrangeBtn.getBoundingClientRect();
    arrangeBtn.setAttribute("aria-expanded", "true");
    const done = () => arrangeBtn.setAttribute("aria-expanded", "false");
    arrangeMenu.open({
      at: { x: r.left, y: r.bottom + 2 },
      label: "Arrange",
      returnFocus: arrangeBtn,
      items: [
        {
          id: "align-menu",
          label: "Align/Distribute",
          icon: "alignLeft",
          disabled: n < 2,
          submenu: alignMenuItems(n),
        },
        { id: "position-menu", label: "Position", icon: "moveExact", disabled: n < 1, submenu: positionMenuItems() },
        { id: "create-array", label: "Create Array…", cmd: "board.createArray", icon: "array", disabled: n < 1 },
        "separator",
        { id: "auto-place", label: "Auto-Place Selected Footprints", disabled: !tool.selectedItems.some((i) => i.class === "FOOTPRINT" && !i.locked) },
        { id: "auto-place-off", label: "Auto-Place Off-Board Footprints" },
        "separator",
        { id: "placement-links", label: "Placement Links…" },
      ],
      onChoose: (id) => {
        done();
        chooseArrange(id);
      },
      onCancel: done,
    });
  };
  arrangeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (arrangeMenu.isOpen) arrangeMenu.cancel();
    else openArrangeMenu();
  });
  arrangeBtn.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      openArrangeMenu();
    }
  });

  // pcbnew's commands on the selection: Select, Routing, Modify Shapes, Create from Selection, Mirror, and Swap
  const boardLayers = () => drawableLayers(view.layers);
  // pcbnew's Repeat Layout and its linked layouts (the selection's menu, and the ⋯ menu)
  const repeatLayout = new RepeatLayoutCommands({
    client: page.client,
    session,
    tool,
    stage: page.stage,
    view,
    ring: (box) => {
      overlay.ring = box;
      overlay.draw();
    },
    centreOn: ([x, y, w, h]) => void centreOn({ x: x + w / 2, y: y + h / 2, bbox: [x, y, w, h] }),
    status: page.status,
  });
  const commands = new BoardCommands({
    editor: "board",
    repeat: repeatLayout,
    client: page.client,
    session,
    tool,
    picker,
    hint: stepHint,
    status: page.status,
    copperLayers: () => route.info?.copperLayers ?? [],
    activeLayer: () => drawing.state.layer ?? route.activeLayer,
    routeSelected: (otherEnd) => routeSelection(otherEnd ? "otherEnd" : "route"),
    optimizeTracks: () => optimizeTracks(),
    spreadTracks: () => spreadTracks(),
    trackSkew: () => void trackSkew.pick(tool.pointer),
    startTool: (name) => startDrawing(name),
    findSimilar: () => findPanel.open("properties"),
    highlightNetChain: async () => {
      const code = netCodeByName.get(tool.selectedItems.find((i) => i.net)?.net ?? "");
      if (!code) return;
      await view.highlightNet(code, {});
      page.status(view.highlightedChain ? `Highlighted net chain ${view.highlightedChain}` : "This net is not in a net chain");
    },
    editCorners: () => void itemProperties.editCorners(),
    dialogs: new BoardCommandDialogs({
      zoneDialog,
      layers: boardLayers,
      copperLayers: () => route.info?.copperLayers ?? [],
      activeLayer: () => drawing.state.layer ?? route.activeLayer,
      selectedLayer: () => selectedLayer(tool.selectedItems, boardLayers()),
      newZone: (ruleArea) => {
        if (ruleArea) return { ...zoneDefaults, layers: [route.activeLayer], ruleArea: true, keepout: { ...zoneKeepout } };
        // (the card has the next zone's settings, unless it shows a selected zone's; copper keeps its net)
        const next = selectedZone || zoneKind() !== "copper" ? { ...zoneDefaults, layers: [route.activeLayer] } : { ...zoneDefaults, ...newZoneExtra, ...readZoneSettings() };
        const nets = new Set(tool.selectedItems.map((i) => i.net ?? ""));
        return nets.size === 1 && !nets.has("") ? { ...next, net: [...nets][0] } : next;
      },
    }),
  });
  /** pcbnew's Route Selected (Shift+X), from the other end (Shift+E), and Attempt Finish Selected (Shift+F). */
  const routeSelection = (kind: "route" | "otherEnd" | "autoroute") => {
    const kiids = [...tool.selection];
    if (!kiids.length) {
      page.status("Select pads, footprints, tracks or vias to route");
      return;
    }
    void tool.select([]);
    setTool("route");
    void route.routeSelected(kiids, kind).then((r) => {
      if (r && !r.ok) page.status(`Route Selected: ${r.error}`);
    });
  };

  /** pcbnew's Optimize Selected Track(s): the lines made simpler, and what was left out. */
  const optimizeTracks = async () => {
    const r = await route.optimizeSelected([...tool.selection]);
    if (!r) return;
    if (!r.ok || !r.optimized) return page.status(r.error ?? "The tracks could not be optimized.");
    const { lines, pairs, arcs, locked } = r.optimized;
    const out = [
      ...(pairs ? [`${pairs} in differential pairs`] : []),
      ...(arcs ? [`${arcs} with arcs`] : []),
      ...(locked ? [`${locked} locked`] : []),
    ];
    page.status(`${lines ? `Made ${plural(lines, "track")} simpler` : "Nothing to make simpler"}${out.length ? `. Left out: ${out.join(", ")}` : ""}`);
  };
  /** pcbnew's Spread Tracks: the selected tracks move away from the one that is clicked next. */
  const spreadTracks = () => {
    const kiids = [...tool.selection];
    void tool.select([]);
    setTool("route");
    page.status("Spread Tracks");
    keyHints(hintsEl, SPREAD_HINTS);
    void route.spreadTracks(kiids).then((r) => {
      if (!r || r.ok) return;
      setTool("select");
      page.status(r.error ?? "The tracks could not be spread.");
    });
  };

  // Instantiate Right-Click Context Menu
  contextMenu = new BoardContextMenu({
    client: page.client,
    view,
    stage: page.stage,
    tool,
    route,
    zoneTool,
    placeTool,
    placement,
    commands,
    constraints,
    setTool,
    focusProperties: () => inspector.focusPrimary(),
    setLayerPair: () => void layerPairs.dialog.open(),
    routerSettings: () => void routerSettings.open(),
    openTextProperties: (kiid) => void textDialog.open(kiid),
    openDimensionProperties: (kiid) => void dimensionDialog.open(kiid),
    openImageProperties: (kiid) => void imageDialog.open(kiid),
    openBarcodeProperties: (kiid) => void barcodeDialog.open(kiid),
    openBoardTableProperties: (kiid) => void boardTableDialog.open(kiid),
    openDrillSymbols: () => void drillSymbolsDialog.open(),
    imageToOutlines: (kiid) => void outlinesDialog.open(kiid),
    outlineFromCourtyards: (kiids) =>
      void session.edit(() => page.client.request("sharedcopper.edit.v1.OutlineFromCourtyards", { kiids })).then((r) => {
        if (!r.ok) page.status(r.error ?? "Could not copy the courtyard to Edge.Cuts.");
      }),
    stitch: {
      open: (kiid) => void viaStitchDialog.open(kiid),
      exclude: (vias) => void stitchEdit("sharedcopper.edit.v1.ExcludeStitchVias", vias),
      clear: (stitches) => void stitchEdit("sharedcopper.edit.v1.ClearStitchExclusions", stitches),
    },
    viaStack: {
      open: (kiid) => void viaStackDialog.open(kiid),
      create: (kiids) => void createViaStack(kiids),
    },
    pads: {
      open: (kiid) => void padDialog.open(kiid),
      copy: (kiid) => void padActions.copy(kiid),
      paste: (kiids) => void padActions.paste(kiids),
      canPaste: () => padActions.buffer !== null,
      push: (kiid) => padActions.openPush(kiid),
    },
    openAddFootprint: () => void openChooser(),
    saveDesignBlock: (into) => void saveDesignBlock(blockDialogs, into),
    placeDesignBlock: (block) => {
      setTool("select");
      void tool.placeBlock({ ...block, group: true }, false, page.coords.last ?? tool.pointer);
    },
    openChangeFootprint: (target) => void exchangeDialog.open(target),
    openFootprintModels: (kiid) => void openFootprintModels(kiid),
    updateFootprint: (kiid) => void updateFootprintById(kiid),
    compareFootprint: (kiid) => void compareFootprint.open(kiid),
    libraryPage: () => inspector.libraryPage,
    fillZones: (unfill) => void fillAll(unfill),
    zones: {
      properties: (kiid) => void openZoneProperties(kiid),
      fill: (kiids, unfill) => void fillSelected(kiids, unfill),
      merge: (kiids) => void mergeZones(kiids),
      duplicate: (kiid) => void duplicateZone(kiid),
      cutout: (kiid) => startZoneCutout(kiid),
      similar: (kiid) => startSimilarZone(kiid),
      priority: (kiid, move) => void moveZonePriority(kiid, move),
      manager: () => void zoneManager.show(),
    },
    editCorner: (action, at) => void editCorner(action, at),
    highlightNetByName,
    isNetHidden: (net) => display.isNetHidden(net),
    setNetHidden: async (net, hidden) => {
      await display.setNetHidden(net, hidden);
      page.status(`Net ${net} ${hidden ? "hidden in" : "shown in"} the ratsnest`);
    },
    // (history and panels are made below; the menu calls this later)
    restoreToVersion: (what) => void history.pickVersion(what),
    showHistory: (kiids) => void history.showItems(kiids),
  });

  // ---- Presence & Session rendering
  page.viewHooks.onViewChange = () => overlay.draw();
  page.viewHooks.onFrame = () => overlay.draw();
  page.viewHooks.onCursor = (p) => {
    session.presence({ cursor: p });
    trackSkew.pointer(p);
  };

  let seenSeq = session.serverSeq;
  session.reloadWhenNeeded(page.status, page.deleted);
  const render = () => {
    if (session.serverSeq !== seenSeq) void updateUnrouted();
    autorouteControl.render();
    const pending = session.pendingCount;
    $("collab-status").textContent =
      `${session.connected ? "Connected" : session.deleted ? "Deleted" : session.revoked !== null ? "No access" : `Reconnecting${session.lastError ? ` (${session.lastError})` : ""}`} · ${doc} · rev ${session.serverSeq}` +
      (session.readOnly && !session.ended ? " · view only" : "") +
      (pending ? ` · ${pending} ${session.connected ? "syncing" : "waiting to sync"}` : "");

    const fj = session.fillJob;
    $("zone-job").textContent = !fj
      ? ""
      : fj.status === "running"
        ? "Filling zones on the server…"
        : fj.status === "error"
          ? `Server fill failed: ${fj.error}`
          : fj.fill
            ? `Filled ${fj.fill.zones} zone${fj.fill.zones === 1 ? "" : "s"} (${fj.fill.changed} changed, ${fj.fill.ms.toFixed(0)} ms)`
            : "";

    const drc = session.drc;
    const job = session.job;
    const line = $("drc-summary");
    const badge = $("drc-badge");
    if (job?.status === "running") {
      line.textContent = "Running DRC…";
      line.classList.remove("stale");
      badge.hidden = false;
      badge.textContent = "…";
      badge.className = "drc-badge";
    } else if (drc) {
      const stale = drc.seq < session.serverSeq;
      line.textContent =
        `${drc.violations} violations, ${drc.unconnected} unconnected` +
        (stale ? " · stale" : "");
      line.classList.toggle("stale", stale);
      badge.hidden = false;
      badge.textContent = String(drc.violations);
      badge.className = badgeClass(drc.violations, stale, !!drc.auto);
    } else {
      badge.hidden = true;
    }

    $<HTMLButtonElement>("undo").disabled = !session.canUndo;
    $<HTMLButtonElement>("redo").disabled = !session.canRedo;
    overlay.draw();
    if (session.serverSeq !== seenSeq) {
      seenSeq = session.serverSeq;
      void tool.refresh();
    }
  };
  session.onChange(render);

  // Reveal collaborative UI regions
  $("collab-tools").hidden = false;
  $("route-panel").hidden = false;
  $("collab-panel").hidden = false;
  $("selection-panel").hidden = false;
  $("display-panel").hidden = false;
  for (const el of document.querySelectorAll<HTMLElement>(".collab-only")) el.hidden = false;

  $("undo").addEventListener("click", () => void session.undo());
  $("redo").addEventListener("click", () => void session.redo());
  $("delete").addEventListener("click", () => void tool.deleteSelection());
  $("download").addEventListener("click", () =>
    void download(doc, $<HTMLSelectElement>("download-format").value, page.status).catch((e) => page.status(`Download failed: ${e}`)),
  );
  // pcbnew's Fabrication Outputs and Plot: kicad-cli's jobs on the server (the page's ⋯ menu opens it)
  const fabOutputs = new FabOutputsDialog({ doc, session, themes: page.themes, variants: () => boardVariants, onMessage: page.status });
  const order = new OrderDialog({
    doc,
    session,
    variants: () => boardVariants,
    errors: () => drcPanel.report?.errors ?? session.drc?.report?.errors ?? null,
    showDrc: () => void drcPanel.show(),
  });
  // pcbnew's Edit Text and Graphics Properties (Edit menu; here the ⋯ menu): one op group
  const textGraphics = new TextGraphicsDialog({ client: page.client, session, status: page.status, selection: () => itemProperties.kiids });
  // pcbnew's Edit Track & Via Properties (Edit menu; here the ⋯ menu): one op group
  const trackVia = new TrackViaDialog({
    client: page.client,
    session,
    status: page.status,
    selection: () => itemProperties.kiids,
    activeLayer: () => (route.info?.ok ? route.info.activeLayer : null),
  });
  // pcbnew's Cleanup Tracks & Vias (Tools menu; here the ⋯ menu): a list of changes, then one op group
  const cleanup = new CleanupDialog({
    client: page.client,
    session,
    status: page.status,
    selection: () => itemProperties.kiids,
    activeLayer: () => (route.info?.ok ? route.info.activeLayer : null),
    select: (kiids) => void tool.select(kiids),
    fillAll: () => fillAll(),
  });
  // pcbnew's Remove Unused Pads, Swap Layers, Global Deletions, and Embed 3D Models (Tools and Edit menus; here the ⋯ menu)
  const bulkDeps = { client: page.client, session, status: page.status, selection: () => itemProperties.kiids, layers: () => view.layers };
  const bulkEdits = {
    unusedPads: new UnusedPadsDialog(bulkDeps),
    swapLayers: new SwapLayersDialog(bulkDeps),
    globalDeletions: new GlobalDeletionsDialog(bulkDeps),
    embedModels: new EmbedModelsDialog(bulkDeps, () => ({ project: page.projectId() ?? null, board: session.doc })),
    rebuild: () => void commands.rebuildAll(),
  };
  // pcbnew's Geographical Reannotate (Tools menu; here the ⋯ menu): one step, with the schematic's half
  const reannotate = new ReannotateDialog({
    client: page.client,
    session,
    status: page.status,
    // (a selection without parts is not one of parts)
    selection: () => tool.selectedItems.filter((i) => i.class === "FOOTPRINT" || i.class === "PCB_GROUP").map((i) => i.kiid),
    hasSchematic: page.hasSchematic,
  });
  // pcbnew's Page Settings (File menu; here the ⋯ menu): one op group
  const pageSettings = new PageSettingsDialog("board", { client: page.client, session, status: page.status, project: page.projectSheets });
  // pcbnew's Edit Teardrops (Edit menu; here the ⋯ menu): one op group
  const teardrops = new TeardropsDialog({
    client: page.client,
    session,
    status: page.status,
    selection: () => itemProperties.kiids,
    activeLayer: () => (route.info?.ok ? route.info.activeLayer : null),
    highlightedNet: async () => {
      if (!view.highlightedNet) return null;
      const { nets } = await page.client.request("sharedcopper.board.v1.Nets", {});
      return nets.find((n) => n.code === view.highlightedNet)?.name ?? null;
    },
    boardSetup: () => void boardSetup.show("board-teardrops"),
  });
  /**
   * W / Shift+W and ' / \ in the Select tool, as BOARD_EDITOR_CONTROL's TrackWidthInc / ViaSizeInc: the selection's
   * tracks (or vias) go to the board's next or previous pre-defined size as one commit; with none selected, the
   * router's size steps.
   */
  const stepSize = async (what: "trackWidth" | "viaSize", increase: boolean) => {
    const items = tool.selectedItems.filter((i) => i.class === "PCB_TRACK" || i.class === "PCB_ARC" || i.class === "PCB_VIA");
    if (!items.length) {
      const r = await route.stepSize(what, increase);
      if (!r.ok) page.status(r.error ?? "Could not change the size.");
      else if (route.info?.ok) {
        showChange(what === "trackWidth" ? "board.widthNext" : "board.viaSizeNext");
        const info = route.info;
        const via = info.viaSizes[info.viaSizeIndex];
        page.status(
          what === "trackWidth"
            ? `Track width: ${info.trackWidthIndex > 0 ? mmText(info.trackWidths[info.trackWidthIndex]) : "net class"}`
            : `Via size: ${info.viaSizeIndex > 0 && via ? `${mmText(via.diameter)} / ${mmText(via.drill)}` : "net class"}`,
        );
      }
      return;
    }
    let result: { changed?: number; complexPadstacks?: number } = {};
    const r = await session.edit(async () => {
      const res = await page.client.request("sharedcopper.edit.v1.StepTrackViaSize", { items: items.map((i) => i.kiid), what, increase });
      result = res;
      return res;
    });
    if (!r.ok) page.status(r.error ?? "Could not change the size.");
    else if (!result.changed && result.complexPadstacks) page.status("Vias with per-layer padstacks keep their size.");
    else if (!result.changed) page.status(what === "trackWidth" ? "No selected tracks changed width." : "No selected vias changed size.");
  };
  // pcbnew's Pad Properties dialog (a pad's Properties…, E) and PAD_TOOL's copy, paste and push of pad properties
  const padDialog = new PadDialog({ client: page.client, session, status: page.status });
  const padActions = new PadActions({ client: page.client, session, status: page.status });
  // pcbnew's Board Setup: a card at the top of the left panel, which scrolls (the ⋯ menu opens it), one op group
  // per page's Apply
  const setupHost = document.createElement("section");
  setupHost.id = "board-setup";
  setupHost.className = "panel-card sch-panel board-setup";
  $("collab-panel").prepend(setupHost);
  const boardSetup: BoardSetupPanel = new BoardSetupPanel({ core: page.client, board: session, onMessage: page.status, importSettings: () => void importSettings.open() }, setupHost, document.body);
  const importSettings = new ImportSettingsDialog({
    client: page.client,
    self: session.doc,
    locked: () => (session.readOnly ? "You can view this board but not change it." : ""),
    mine: () => page.client.request("sharedcopper.boardsetup.v1.Get", {}),
    apply: (pages) => boardSetup.setPages(pages),
    done: page.status,
  });
  // pcbnew's Design Rules Checker: a card under Board Setup; the toolbar's DRC button shows and hides it
  const drcHost = document.createElement("section");
  drcHost.id = "drc-panel";
  drcHost.className = "panel-card sch-panel drc-panel";
  setupHost.after(drcHost);
  /** pcbnew's Properties: a pad's opens its Pad Properties dialog, a text's, field's, text box's, or table's its text
   *  dialog, and so on. (Right after a click, once what it selected is known) */
  const openProperties = async () => {
    const items = await tool.targets();
    const only = items.length === 1 ? items[0] : null;
    if (only?.class === "PAD") void padDialog.open(only.kiid);
    else if (only && TEXT_CLASSES.has(only.class)) void textDialog.open(only.kiid);
    else if (only && DIMENSION_CLASSES.has(only.class)) void dimensionDialog.open(only.kiid);
    else if (only?.class === REFERENCE_IMAGE_CLASS) void imageDialog.open(only.kiid);
    else if (only?.class === BARCODE_CLASS) void barcodeDialog.open(only.kiid);
    else if (only && BOARD_TABLE_CLASSES.has(only.class)) void boardTableDialog.open(only.kiid);
    // a via stitch's, or one of its vias': Via Stitching Properties
    else if (only?.stitch) void viaStitchDialog.open(only.stitch.kiid);
    else if (only?.viaStack) void viaStackDialog.open(only.viaStack.kiid);
    else if (only?.class === "ZONE") void openZoneProperties(only.kiid);
    else inspector.focusPrimary();
  };

  const drcPanel = new DrcPanel(page.client, session, drcHost, {
    goTo: async (v) => {
      const r = page.stage.getBoundingClientRect();
      const nmPerCss = 1 / view.cssPerNm();
      await view.setViewport(v.x - (r.width / 2) * nmPerCss, v.y - (r.height / 2) * nmPerCss, nmPerCss);
      await tool.select(v.items.filter((i) => i.description !== undefined).map((i) => i.kiid));
    },
    fillAll: () => fillAll(false, true),
    compare: (kiid) => void compareFootprint.open(kiid),
    libraries: async () => {
      await fplib.libraries.ready();
      const { libs = [] } = await page.client.request("sharedcopper.pcbdrc.v1.Libraries", {});
      // One the server doesn't have stays missing: DRC reports its footprints
      await Promise.all(libs.filter((l) => l.official && !l.available).map((l) => fplib.fetch(l.official!).catch(() => undefined)));
    },
    boardSetup: (p) => void boardSetup.show(p),
    inspect: (v) => void inspectReport?.violation(v.key),
    canFix: (kind) => !session.locked && (kind === "updatePcb" ? page.hasSchematic() : kind !== "libraries" || !!page.projectId()),
    fix: (kind, v) => {
      if (kind === "libraries") return page.manageLibraries("footprint");
      if (kind === "updatePcb") return page.updatePcb();
      if (kind === "cleanup") return void cleanup.open();
      const { kiid } = v.items[0];
      if (kind === "updateFootprint") return void updateFootprintById(kiid);
      void tool.select([kiid]).then(async () => {
        if (kind === "properties") return openProperties();
        const item = (await tool.targets()).find((i) => i.kiid === kiid);
        if (item) await exchangeDialog.open(item);
      });
    },
    checks: page.checks,
    onMessage: page.status,
  });
  $("drc").addEventListener("click", () => void drcPanel.toggle());
  $("drc").setAttribute("aria-controls", "drc-panel");
  session.onProjectFile(() => void drcPanel.refresh());

  // pcbnew's Find and Net Inspector: cards under the DRC panel (the ⋯ menu opens them; Ctrl+F opens Find).
  // A hit is centred as FindItem does: the view zooms out (never in) until it fits half the view.
  const centreOn = async (s: Pick<PcbFindShown, "x" | "y" | "bbox">) => {
    if (s.x === undefined || s.y === undefined) return;
    const r = page.stage.getBoundingClientRect();
    const [, , w, h] = s.bbox ?? [0, 0, 0, 0];
    let nmPerCss = 1 / view.cssPerNm();
    if (w > 0 && h > 0) nmPerCss = Math.max(nmPerCss, (w * 2) / r.width, (h * 2) / r.height);
    await view.setViewport(s.x - (r.width / 2) * nmPerCss, s.y - (r.height / 2) * nmPerCss, nmPerCss);
  };
  const findHost = document.createElement("section");
  findHost.id = "board-find";
  findHost.className = "panel-card sch-panel board-find";
  drcHost.after(findHost);
  const findPanel = new BoardFindPanel(page.client, session, findHost, {
    centre: centreOn,
    selected: (s) => tool.adopt(s),
    selection: () => tool.selection,
    selectionName: () => {
      const [item, more] = tool.selectedItems;
      return more ? `the ${tool.selectedItems.length} selected` : (item?.reference || `this ${item?.type.toLowerCase() ?? "item"}`);
    },
    fit: async ([x, y, w, h]) => {
      const r = page.stage.getBoundingClientRect();
      // (a small item is not shown larger than it takes to see it among its neighbors)
      const nmPerCss = Math.max((w * 1.2) / r.width, (h * 1.2) / r.height, 1e4);
      await view.setViewport(x + w / 2 - (r.width / 2) * nmPerCss, y + h / 2 - (r.height / 2) * nmPerCss, nmPerCss);
    },
    onMessage: page.status,
  });
  findSelection = () => findPanel.selectionChanged();
  const zonesHost = document.createElement("section");
  zonesHost.id = "zone-manager";
  zonesHost.className = "panel-card sch-panel zone-manager";
  findHost.after(zonesHost);
  zoneManager = new ZoneManagerPanel(page.client, session, zonesHost, {
    async select(kiid) {
      await tool.select([kiid]);
      const { info } = await page.client.request("sharedcopper.edit.v1.ItemInfo", { kiid });
      if (!info) return;
      // Into view, if it isn't (pcbnew's manager shows the zone in its preview)
      const [x, y, w, h] = info.bbox;
      const a = view.worldToCss(x, y), b = view.worldToCss(x + w, y + h);
      const r = page.stage.getBoundingClientRect();
      const inView = a && b && Math.max(a.x, b.x) > 0 && Math.min(a.x, b.x) < r.width && Math.max(a.y, b.y) > 0 && Math.min(a.y, b.y) < r.height;
      if (!inView) await centreOn({ x: x + w / 2, y: y + h / 2, bbox: info.bbox });
    },
    selected: () => tool.selectedItems.filter((i) => i.class === "ZONE").map((i) => i.kiid),
    properties: (kiid) => void openZoneProperties(kiid),
    layers: () => route.info?.copperLayers ?? [],
    layerName: (id) => view.layers.find((l) => l.id === id)?.name ?? String(id),
    onMessage: page.status,
    readOnly: () => watchOnly,
  });
  zoneManagerSelection = () => zoneManager.selectionChanged();
  // pcbnew's Generate Placement Rule Areas (Tools > Multi-Channel; here the ⋯ menu): one op group
  const placementAreas = new PlacementAreasDialog({
    client: page.client,
    edit: (run) => session.edit(run),
    onMade: async (kiids, message) => {
      await tool.select(kiids);
      page.status(message);
    },
  });
  $("zone-manager-open").addEventListener("click", () => void zoneManager.show());
  const netsHost = document.createElement("section");
  netsHost.id = "net-inspector";
  netsHost.className = "panel-card sch-panel net-inspector";
  findHost.after(netsHost);
  const netInspector = new NetInspectorPanel(page.client, session, netsHost, {
    highlight: (code) => view.highlightNet(code),
    shown: async (s) => {
      tool.adopt(s);
      await centreOn(s);
    },
    onMessage: page.status,
    ratsnest: {
      isNetHidden: (net) => display.isNetHidden(net),
      isClassHidden: (netclass) => display.isClassHidden(netclass),
      setNetHidden: (net, hidden) => display.setNetHidden(net, hidden),
      setClassHidden: (netclass, hidden) => display.setClassHidden(netclass, hidden),
      hideOthers: (net, all) => display.hideOthers(net, all),
      showAll: () => display.showAll(),
    },
    colors: {
      async load() {
        const r = await page.client.request("sharedcopper.boardsetup.v1.Get", {});
        const ns = (r.ok ? r.pages["net-settings"] : {}) as { net_colors?: Record<string, string>; classes?: Record<string, { pcb_color?: string }> };
        const classes: Record<string, string> = {};
        for (const [name, c] of Object.entries(ns.classes ?? {})) if (c.pcb_color && c.pcb_color !== NO_COLOR) classes[name] = c.pcb_color;
        return { nets: { ...(ns.net_colors ?? {}) }, classes };
      },
      async setNet(net, color) {
        const r = await boardSetup.change("net-settings", { [`/net_colors/${escapePointer(net)}`]: color });
        return r.ok ? null : (r.error ?? (color === null ? "Could not clear net color." : "Could not set net color."));
      },
      // (a class with no color has KiCad's transparent one)
      async setClass(netclass, color) {
        const r = await boardSetup.change("net-settings", { [`/classes/${escapePointer(netclass)}/pcb_color`]: color ?? NO_COLOR });
        return r.ok ? null : (r.error ?? (color === null ? "Could not clear net class color." : "Could not set net class color."));
      },
    },
    readOnly: () => watchOnly,
  });
  const constraintsHost = document.createElement("section");
  constraintsHost.id = "constraints-list";
  constraintsHost.className = "panel-card sch-panel constraints-list";
  netsHost.after(constraintsHost);
  const constraintsPanel = new ConstraintsPanel(constraints, session, constraintsHost, {
    centre: ([x, y, w, h]) => centreOn({ x: x + w / 2, y: y + h / 2, bbox: [x, y, w, h] }),
    readOnly: () => watchOnly,
  });
  const statsHost = document.createElement("section");
  statsHost.id = "board-stats";
  statsHost.className = "panel-card sch-panel board-stats";
  constraintsHost.after(statsHost);
  const boardStats = new BoardStatsPanel(page.client, session, statsHost);
  const variantsHost = document.createElement("section");
  variantsHost.id = "board-variants";
  variantsHost.className = "panel-card sch-panel";
  statsHost.after(variantsHost);
  const boardVariants = boardVariantsPanel(page.client, session, doc, variantsHost, {
    onCurrent: (name) => {
      inspector.variant(name);
      void tool.refresh();
      void fieldsPanel?.refresh();
      page.variantShown();
    },
    update: () => page.updatePcb(),
  });
  await boardVariants.restore();
  const fieldsHost = document.createElement("section");
  fieldsHost.id = "board-fields";
  fieldsHost.className = "panel-card sch-panel";
  fieldsHost.hidden = true;
  variantsHost.after(fieldsHost);
  /** pcbnew's Footprint Fields Table, made when it is first asked for. */
  const fieldsTable = () => {
    if (fieldsPanel) return fieldsPanel;
    fieldsPanel = new FieldsPanel(
      boardFields({
        core: page.client,
        session,
        doc,
        name: page.designName,
        hasSchematic: page.hasSchematic(),
        currentSheet: page.sheet,
        variant: () => boardVariants.state.current,
        selection: () => tool.selection,
        select: (kiids) => void tool.select(kiids),
        onMessage: page.status,
      }),
      fieldsHost,
    );
    // (it follows everyone's edits)
    let seq = session.serverSeq;
    session.onChange(() => {
      if (session.serverSeq === seq) return;
      seq = session.serverSeq;
      void fieldsPanel!.refresh();
    });
    return fieldsPanel;
  };
  const reportHost = document.createElement("section");
  reportHost.id = "inspect-report";
  reportHost.className = "panel-card sch-panel inspect-report";
  fieldsHost.after(reportHost);
  inspectReport = new InspectReportPanel(page.client, reportHost, {
    activeLayer: () => route.activeLayer,
    customRules: () => void boardSetup.show("design-rules"),
    onMessage: page.status,
  });

  // ---- History (B1): a version shown instead of the live board is read-only: the tools, the
  // inspector and the editing keys are off until the page is back on the live board. So are the tools and the
  // editing keys while this page may only watch (view-only.ts)
  let historyReadOnly = false;
  let watchOnly = false;
  const applyReadOnly = () => {
    const on = historyReadOnly || watchOnly;
    if (on && toolName !== "select") setTool("select");
    if (on) void tool.cancel();
    contextMenu.close();
    $("collab-tools").inert = on;
    $("collab-panel").inert = historyReadOnly;
    page.stage.classList.toggle("history-preview", historyReadOnly);
    if (on) picker.cancel();
    view.tool = on ? null : tool;
    pointer?.refresh();
  };
  pointer = new ToolPointer(
    page.stage,
    page.themes,
    "pcb",
    (mods) =>
      boardPointer({
        mods,
        box: tool.box && tool.boxMods,
        holding: tool.holding,
        tool: view.tool === deleting ? "deleteItems" : toolName,
        draw: drawing.tool,
        drawing: !!drawing.state.inProgress,
        handle: pointEditor.hovered || pointEditor.dragging,
        picking: picker.picking,
        readOnly: historyReadOnly || watchOnly,
        panning: view.panning,
      }),
    () => (pointEditor.hovered ? "move" : ""),
  );
  view.onPanning = () => pointer?.refresh();
  const touchBar = new TouchBar(page.stage, () => {
    if (historyReadOnly || watchOnly || picker.picking) return null;
    if (toolName === "place") return [...inHand("board", ["rotateCcw", "flip"]), CANCEL];
    if (toolName === "route") {
      const layer: TouchButton = { icon: "layers", label: "Switch Layer", short: "Layer", does: "board.layerNext" };
      if (!route.routing) return [layer, { icon: "check", label: "Done", short: "Done", does: () => setTool("select") }];
      return [
        { icon: "check", label: "Finish Route", short: "Finish", does: "board.finishRoute" },
        { icon: "undo", label: "Undo Last Segment", short: "Undo", does: "board.undoSegment" },
        { icon: "via", label: "Place Via", short: "Via", does: "board.throughVia" },
        layer,
        { icon: "swap", label: "Flip Track Posture", short: "Bend", does: "board.posture" },
        { ...CANCEL, short: "Cancel" },
      ];
    }
    if (toolName !== "select") return null;
    if (tool.keyboardDragging) return [...inHand("board", ["rotateCcw", "flip"]), CANCEL];
    return tool.selection.length ? forSelection("board", ["rotateCcw", "flip"], () => contextMenu.openSelection()) : null;
  });
  pointer.onRefresh = () => touchBar.refresh();
  const historyBody = page.history.body("board");
  const history = new HistoryPanel({
    subject: boardSubject({
      client: page.client,
      session,
      view,
      stage: page.stage,
      doc,
      name: welcome.name,
      // Its own copy: the one above went to the Worker with the board
      pro: welcome.pro ? fromB64(welcome.pro).buffer : undefined,
      project: () => page.projectId(),
      status: page.status,
      focusMarkers(markers) {
        overlay.focus = markers;
        overlay.draw();
      },
    }),
    session,
    stage: page.stage,
    root: historyBody,
    doc,
    user: name,
    colorFor,
    status: page.status,
    setReadOnly(on) {
      historyReadOnly = on;
      applyReadOnly();
    },
    reveal: () => page.history.reveal("board"),
    copyUrl: (seq) => page.history.copyUrl("board", seq),
  });
  page.history.add("board", historyBody, history);

  // ---- MCAD (plans/mcad-sync.md, docs/design/mcad-panel.md): the linked MCAD tools and their proposals, under
  // History; its preview is History's
  const mcad = new McadPanel({
    session,
    view,
    history,
    stage: page.stage,
    section: $("mcad-panel"),
    root: $("mcad-body"),
    badge: $<HTMLButtonElement>("mcad"),
    doc,
    user: name,
    status: page.status,
    ring(box) {
      overlay.ring = box;
      overlay.draw();
    },
    focusMarkers(markers) {
      overlay.focus = markers;
      overlay.draw();
    },
    reveal() {
      panels.set("mcad-panel", false);
      viewState.patch({ collapsed: { ...viewState.state.collapsed, "mcad-panel": false } });
    },
  });

  // ---- Agents' proposals (plans/mcp-agents.md step 5d): edits an agent sent for review, under MCAD; the preview
  // is History's
  const proposals = new ProposalsPanel({
    session,
    history,
    section: $("proposals-panel"),
    root: $("proposals-body"),
    badge: $<HTMLButtonElement>("proposals"),
    doc,
    status: page.status,
    reveal() {
      panels.set("proposals-panel", false);
      viewState.patch({ collapsed: { ...viewState.state.collapsed, "proposals-panel": false } });
    },
  });

  // ---- The AI assistant (plans/ai-allowance.md): questions about the design, under the proposals; shown where the
  // server has AI on for this user
  const assistant = new AssistantPanel({ section: $("assistant-panel"), root: $("assistant-body"), doc, status: page.status });

  followViewOnly(session, (on) => {
    watchOnly = on;
    applyReadOnly();
  });

  // ---- Keyboard shortcuts
  const arrows = new ArrowKeys({
    view,
    grid: () => (toolName === "select" && !tool.keyboardDragging ? selectionGrid() : gridSize),
    mode: () => {
      if (history.active) return "pan";
      if (toolName !== "select" || picker.picking || tool.keyboardDragging) return "pointer";
      return !watchOnly && tool.selection.length ? "nudge" : "pan";
    },
    selection: tool.nudged,
  });
  // Ctrl+V: the browser's paste event carries the clipboard's text (no permission needed). The schematic's comes first.
  window.addEventListener("paste", (e) => {
    if (e.defaultPrevented || watchOnly || history.active || picker.picking || toolName !== "select") return;
    if ((e.target as HTMLElement | null)?.closest?.("input, textarea, [contenteditable]") || document.querySelector("dialog[open]")) return;
    e.preventDefault();
    void tool.paste(tool.pointer, e.clipboardData?.getData("text/plain") ?? "");
  });
  /** The keys that find and point out, which watchers have too. True: it was one. */
  const lookKey = (e: KeyboardEvent): boolean => {
    // pcbnew's Find (a lone selected footprint's reference or text's text to start from) and Find Next / Find Previous
    if (keys.is(e, "board.find")) {
      const one = tool.selectedItems.length === 1 ? tool.selectedItems[0] : null;
      findPanel.show(one?.class === "FOOTPRINT" ? one.reference : one?.class === "PCB_TEXT" ? one.text : undefined);
    } else if (keys.is(e, "board.findNext") || keys.is(e, "board.findPrevious")) {
      if (!findPanel.shown || !findPanel.find) findPanel.show();
      else void findPanel.next(keys.is(e, "board.findNext"));
    } else if (keys.is(e, "board.nextViolation") || keys.is(e, "board.previousViolation")) void drcPanel.step(keys.is(e, "board.nextViolation") ? 1 : -1);
    else if (keys.is(e, "board.highlightLast")) void view.highlightLast();
    else if (toolName === "select" && keys.is(e, "board.highlightNet")) void tool.highlightNetAtPointer();
    else if (keys.is(e, "board.localOrigin")) {
      // (To the cursor: pcbnew's Reset Local Coordinates)
      page.coords.setLocalOrigin(snapToGrid(page.coords.last ?? tool.pointer));
      page.status(`Local origin set (${(page.coords.localOrigin.x / 1e6).toFixed(4)}, ${(page.coords.localOrigin.y / 1e6).toFixed(4)} mm)`);
    } else return false;
    return true;
  };
  window.addEventListener("keydown", (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return;
    if (document.querySelector("dialog[open]")) return;
    if (history.active) {
      // Viewing a version or a diff: nothing edits; Esc goes back to the live board
      if (e.key === "Escape") {
        e.preventDefault();
        void history.backToLive();
      } else if (arrows.key(e)) e.preventDefault();
      else pressControl(e, "board");
      return;
    }
    // pcbnew's Measure Tool (Alt+Shift+M too, where the browser keeps Ctrl+Shift+M): it changes nothing, so watchers
    // have it too
    if (keys.is(e, "board.measure")) {
      e.preventDefault();
      setTool("measure");
      return;
    }
    if (toolName === "measure" && measure.key(e)) return;
    if (keys.is(e, "board.gridLast")) {
      e.preventDefault();
      swapGrid();
      return;
    }
    // pcbnew's Cycle Layer Pair Presets (Shift+V, any tool): the current pair is this person's, so watchers have it
    if (keys.is(e, "board.cycleLayerPair")) {
      e.preventDefault();
      void layerPairs.cycle().then((changed) => changed && showChange("board.cycleLayerPair"));
      return;
    }
    const menus = tool.menu.isOpen || contextMenu.isOpen || arrangeMenu.isOpen || drawMenu.isOpen || drawing.menu.isOpen;
    if (!menus && arrows.key(e)) {
      e.preventDefault();
      return;
    }
    // Watching only: nothing edits, but what is shown is everyone's own
    if (watchOnly) {
      if (e.key === "Escape" && picker.picking) {
        e.preventDefault();
        picker.cancel();
      } else if (keys.is(e, "board.trackSkew")) {
        e.preventDefault();
        void trackSkew.pick();
      } else if (lookKey(e)) e.preventDefault();
      else pressControl(e, "board");
      return;
    }
    if (menus) return;
    if (picker.picking) {
      const undoes = view.tool === deleting && keys.which(e, ["edit.undo", "edit.redo"]);
      if (e.key === "Escape" || (view.tool === deleting && keys.is(e, "board.deleteItems"))) {
        e.preventDefault();
        picker.cancel();
      } else if (undoes) {
        e.preventDefault();
        void (undoes === "edit.undo" ? session.undo() : session.redo());
      }
      return;
    }
    if (keys.is(e, "board.trackSkew")) {
      e.preventDefault();
      void trackSkew.pick();
      return;
    }
    if (keys.is(e, "board.deleteItems")) {
      e.preventDefault();
      void toggleDeleting();
      return;
    }
    if (lookKey(e)) return e.preventDefault();
    // pcbnew's drawing tools' keys: the pointer is the first point, as a hotkey's position is in pcbnew. (Browsers keep
    // some of them, such as Ctrl+Shift+T, so those have Alt+Shift too.)
    const drawKey = KEYED_TOOLS.find((t) => keys.is(e, `board.${t}`));
    if (drawKey) {
      e.preventDefault();
      startDrawing(drawKey, keys.atPointer(e) ? (page.coords.last ?? tool.pointer) : undefined);
      return;
    }
    if (keys.is(e, "board.importGraphics")) {
      e.preventDefault();
      void importDialog.open();
      return;
    }
    // Place Vias: the via size's steps (BOARD_EDITOR_CONTROL's ViaSizeInc / Dec), and the via takes it
    if (toolName === "draw" && drawing.state.tool === "via" && (keys.is(e, "board.viaSizeNext") || keys.is(e, "board.viaSizePrevious"))) {
      e.preventDefault();
      void stepSize("viaSize", keys.is(e, "board.viaSizeNext")).then(() => drawing.action("trackViaSizeChanged"));
      return;
    }
    if (toolName === "draw" && drawing.key(e)) return;
    if (toolName === "route" && route.key(e)) return;
    if (toolName === "zone" && zoneTool.key(e)) return;
    if (toolName === "place" && placeTool.key(e)) return;
    if (toolName === "constrain" && constraints.key(e)) return;
    if (toolName === "select" && groupingKey(tool, e, "board")) return;
    // pcbnew's Move Exactly, Position Relative To, and Create Array (most browsers keep its Ctrl+T for a new tab: Alt+T too)
    if (toolName === "select" && keys.is(e, "board.moveExactly")) {
      e.preventDefault();
      void moveExact.open();
      return;
    }
    if (toolName === "select" && keys.is(e, "board.positionRelative")) {
      e.preventDefault();
      void positionRelative.open();
      return;
    }
    if (toolName === "select" && keys.is(e, "board.createArray")) {
      e.preventDefault();
      void createArray.open();
      return;
    }
    // A move or drag from the keyboard in progress: it can be turned and flipped, Esc puts it back, a click drops it
    if (toolName === "select" && tool.keyboardDragging) {
      if (e.key === "Escape") {
        e.preventDefault();
        void tool.cancel();
      } else if (keys.is(e, "board.expand") && stepHint.shown) {
        // (Move Individually: pcbnew's Skip)
        e.preventDefault();
        void tool.skip();
      } else if (keys.is(e, "board.rotateCcw") || keys.is(e, "board.rotateCw")) {
        e.preventDefault();
        void tool.rotateSelection((keys.is(e, "board.rotateCw") ? -1 : 1) * rotationAngle());
      } else if (keys.is(e, "board.flip")) {
        e.preventDefault();
        void tool.flipSelection();
      }
      return;
    }
    // pcbnew's Move and Drag: the selection, or the item under the pointer, follows the pointer
    if (toolName === "select" && (keys.is(e, "board.move") || keys.is(e, "board.drag"))) {
      e.preventDefault();
      const verb = keys.is(e, "board.move") ? "move" : "drag";
      void (verb === "move" ? tool.moveFromKeyboard() : tool.dragFromKeyboard()).then((a) => {
        if (!a) page.status(`Nothing to ${verb} here`);
      });
      return;
    }
    // Tab (Altium's): the selection's connected tracks on its own layers, then across vias. Only with the
    // focus on the board (nothing focused), so Tab still moves between the page's controls
    if (keys.is(e, "board.expand") && toolName === "select" && e.target === document.body && tool.selection.length) {
      e.preventDefault();
      void tool.expandConnection().then((grew) => {
        if (!grew) page.status("Nothing more is connected to the selection");
      });
      return;
    }
    if (toolName === "select" && keys.is(e, "board.addFootprint")) {
      e.preventDefault();
      void openChooser();
      return;
    }
    // pcbnew's Edit Library Footprint: the selected footprint in its library, in a new tab
    if (toolName === "select" && keys.is(e, "board.openFootprint")) {
      e.preventDefault();
      if (inspector.libraryPage) inspector.libraryPage.click();
      else page.status(inspector.shownFootprint ? "This footprint's library isn't one of the libraries in use here" : "Select one footprint to open it in the Footprint Editor");
      return;
    }
    // pcbnew's Draw Rule Area: the zone tool, drawing rule areas
    if (keys.is(e, "board.ruleArea")) {
      e.preventDefault();
      setTool("zone");
      setZoneKind("rule");
      return;
    }
    // pcbnew's Create Corner on the selected zone, polygon or line
    if (toolName === "select" && pointEditor.state.active && keys.is(e, "board.addCorner")) {
      e.preventDefault();
      void editCorner("add", tool.pointer);
      return;
    }
    // pcbnew's Add Zone Cutout on the selected zone
    if (toolName === "select" && keys.is(e, "board.cutout")) {
      e.preventDefault();
      // (a zone selected a moment ago: its class is on its way from the core)
      void tool.settledSelection().then(() => {
        if (toolName !== "select") return;
        const only = tool.selectedItems.length === 1 ? tool.selectedItems[0] : null;
        if (only?.class === "ZONE") startZoneCutout(only.kiid);
        else page.status("Select a zone to cut out of");
      });
      return;
    }
    // pcbnew's Route Selected, Route Selected From Other End, and Attempt Finish Selected: the selection's unrouted
    // connections, one after another, in the route tool
    const routeKey = toolName === "select" && keys.which(e, ["board.routeSelected", "board.routeSelectedOtherEnd", "board.finishSelected"]);
    if (routeKey) {
      e.preventDefault();
      routeSelection(routeKey === "board.routeSelected" ? "route" : routeKey === "board.routeSelectedOtherEnd" ? "otherEnd" : "autoroute");
      return;
    }
    const trackKey = toolName === "select" && keys.which(e, ["board.optimizeTracks", "board.spreadTracks"]);
    if (trackKey) {
      e.preventDefault();
      if (!tool.selectedItems.some((i) => i.class === "PCB_TRACK" || i.class === "PCB_ARC")) page.status("Select tracks first");
      else if (trackKey === "board.optimizeTracks") void optimizeTracks();
      else spreadTracks();
      return;
    }
    // pcbnew's Select Connection and Select All Unconnected Footprints
    const selectKey = toolName === "select" && keys.which(e, ["board.selectConnection", "board.selectUnconnected"]);
    if (selectKey) {
      e.preventDefault();
      void commands.select(selectKey === "board.selectConnection" ? "selectConnection" : "selectUnconnected");
      return;
    }
    // pcbnew's Get and Move Footprint, Pack and Move Footprints, and Grab Nearest Unconnected Footprints
    const moveKey = toolName === "select" && keys.which(e, ["board.getFootprint", "board.packAndMove", "board.grabUnconnected"]);
    if (moveKey) {
      e.preventDefault();
      void commands.moves.run(moveKey === "board.getFootprint" ? "getFootprint" : moveKey === "board.packAndMove" ? "packAndMove" : "grabUnconnected");
      return;
    }
    if (toolName === "select" && keys.is(e, "board.swap")) {
      e.preventDefault();
      void commands.command("swap");
      return;
    }
    // pcbnew's Switch Track Width to Next / Previous and Increase / Decrease Via Size: selected tracks or vias change
    // size (one commit); with none selected, the router's next size
    const sizeKey = toolName === "select" && keys.which(e, SIZE_COMMANDS);
    if (sizeKey) {
      e.preventDefault();
      const [size, next] = SIZE_STEPS[sizeKey];
      void stepSize(size, next);
      return;
    }
    if (keys.is(e, "board.properties") && toolName === "select" && tool.constraint) {
      // (EDIT_TOOL::Properties: a selected relation's value)
      e.preventDefault();
      void constraints.editValue(tool.constraint).then(() => tool.refresh());
    } else if (keys.is(e, "board.properties") && toolName === "select") {
      e.preventDefault();
      void openProperties();
    } else if (keys.is(e, "board.lock") && toolName === "select") {
      e.preventDefault();
      void tool.toggleLock();
    } else if (keys.is(e, "board.route")) {
      setTool("route");
      void setRouteType("single", true);
    } else if (keys.is(e, "board.routePair")) {
      setTool("route");
      void setRouteType("diffPair", true);
    } else if (keys.is(e, "board.zone")) {
      setTool("zone");
    } else if (keys.is(e, "board.fillZones") || keys.is(e, "board.unfillZones")) {
      e.preventDefault();
      void fillAll(keys.is(e, "board.unfillZones"));
    } else if (e.key === "Escape" && toolName !== "select") {
      setTool("select");
    } else if (toolName === "select" && route.layerKey(e)) {
      e.preventDefault();
    } else if (toolName === "select" && (keys.is(e, "board.rotateCcw") || keys.is(e, "board.rotateCw"))) {
      e.preventDefault();
      void tool.rotateSelection((keys.is(e, "board.rotateCw") ? -1 : 1) * rotationAngle());
    } else if (toolName === "select" && keys.is(e, "board.flip")) {
      e.preventDefault();
      void tool.flipSelection();
    } else if (keys.is(e, "board.copy")) {
      e.preventDefault();
      void tool.copySelection();
    } else if (keys.is(e, "board.duplicate") && toolName === "select") {
      e.preventDefault();
      void tool.duplicateSelection();
    } else if (keys.is(e, "board.deleteFull")) {
      e.preventDefault();
      void tool.deleteFullTrack();
    } else if (tool.selectedItems.length && tool.selectedItems.every((i) => i.class === "PCB_TRACK" || i.class === "PCB_ARC") && keys.is(e, "board.unrouteSegment")) {
      // pcbnew's Unroute Segment, on tracks: the next one is selected
      e.preventDefault();
      void commands.unroute("unrouteSegment");
    } else if (keys.is(e, "board.delete")) {
      e.preventDefault();
      void (keys.atPointer(e) ? tool.deleteAtPointer() : tool.deleteSelection());
    } else if (keys.is(e, "edit.undo")) {
      e.preventDefault();
      void session.undo();
    } else if (keys.is(e, "edit.redo")) {
      e.preventDefault();
      void session.redo();
    } else if (e.key === "Escape") {
      // (with nothing selected, Esc ends the lasso, as it ends the other tools)
      if (tool.lasso && !tool.selection.length && !tool.group) setLasso(false);
      else void tool.cancel();
    } else pressControl(e, "board");
  });

  // ---- This user's view of the board: the Display panel, collapsible panels, then everything the
  // view state remembers (layers, active layer, renderer, polar display, the viewport)
  const display = new DisplayPanel(page.client, $("display-options"), saved, (s) => {
    viewState.patch(s);
    if (s.gridStyle !== gridStyle) {
      gridStyle = s.gridStyle;
      void sendGrid();
    }
    // (the Net Inspector's ratsnest toggles follow a change from anywhere)
    netInspector.render();
  }, async (netclass) => {
    // (a net in several classes is in each, as NETCLASS::ContainsNetclassWithName has it)
    const r = await page.client.request("sharedcopper.pcbnets.v1.List", {});
    return r.ok ? r.nets.filter((n) => n.netclass.split(",").includes(netclass)).map((n) => n.name) : [];
  });
  await display.init();
  await constraints.init(saved.constraints?.always ?? false, saved.constraints?.auto ?? true);
  /** What a panel needs when it opens. */
  const loads: Record<string, () => unknown> = {
    "history-panel": () => page.history.load(),
    "mcad-panel": () => mcad.load(),
    "proposals-panel": () => proposals.load(),
    "assistant-panel": () => assistant.load(),
  };
  const panels = new CollapsiblePanels(
    ["inspector-card", "route-panel", "zone-panel", "view3d-panel", "layers-panel", "display-panel", "selection-panel", "history-panel", "mcad-panel", "proposals-panel", "assistant-panel"].map((id) => $(id)),
    (id, collapsed) => {
      viewState.patch({ collapsed: { ...viewState.state.collapsed, [id]: collapsed } });
      if (!collapsed) void loads[id]?.();
    },
  );
  // The Display, History and Assistant panels start collapsed (the layer list needs the room) until the user
  // opens them; the history loads when its panel opens
  const collapsed = { "display-panel": true, "history-panel": true, "assistant-panel": true, ...saved.collapsed };
  panels.apply(collapsed);
  page.history.opensWith((keep) => {
    panels.set("history-panel", false);
    if (keep) viewState.patch({ collapsed: { ...viewState.state.collapsed, "history-panel": false } });
  });
  // (its heading's count goes in the disclosure button made just now)
  mcad.render();
  proposals.render();
  if (!collapsed["history-panel"]) page.history.load();
  // (On a phone a panel's button opens it, which says nothing of how the user wants the dock on a larger screen)
  page.panes.onOpen((pane) => {
    panels.set(`${pane}-panel`, false);
    void loads[`${pane}-panel`]?.();
  });
  if (saved.flipped) await page.setFlipped(true);
  if (saved.layers) await page.applyLayerVisibility(saved.layers);
  page.setLayersListener(() => viewState.patch({ layers: page.layerVisibility(), flipped: page.flipped() }));
  const savedViews = new SavedViews({
    client: page.client,
    session,
    view,
    stage: page.stage,
    presetsButton: $<HTMLButtonElement>("layer-presets"),
    viewportsButton: $<HTMLButtonElement>("viewports"),
    builtins: await page.layerPresets(),
    flipped: page.flipped,
    show: page.showPreset,
    activeLayer: () => route.activeLayer,
    activate: async (layer) => void (await route.switchLayer(layer)),
    readOnly: () => watchOnly,
    status: page.status,
  });
  page.setPresetApplier((p) => savedViews.apply(p));
  await layerPairs.restore();
  if (saved.activeLayer) {
    const l = view.layers.find((x) => x.kind === "copper" && x.canonical === saved.activeLayer);
    if (l && l.id !== route.activeLayer) await route.switchLayer(l.id);
  }
  if (saved.renderer) page.useRenderer(saved.renderer);
  page.setRendererListener((r) => viewState.patch({ renderer: r }));
  if (saved.polar) page.coords.setPolar(true);
  if (saved.viewport) {
    await view.showViewport(saved.viewport);
  }
  // The viewport: its centre and zoom, saved as the view settles
  const saveViewport = () => {
    const vp = view.viewport();
    if (!vp) return;
    const old = viewState.state.viewport;
    if (old && old.cx === vp.cx && old.cy === vp.cy && Math.abs(old.nmPerCssPixel - vp.nmPerCssPixel) < 1e-9) return;
    viewState.patch({ viewport: vp });
  };
  const drawOverlay = page.viewHooks.onViewChange;
  page.viewHooks.onViewChange = () => {
    drawOverlay?.();
    saveViewport();
  };

  render();
  page.status(session.peers.size ? `Live with ${session.peers.size} collaborator${session.peers.size === 1 ? "" : "s"}` : "Live session ready");
  document.title = `${welcome.name} · SharedCopper`;
  void keepEdits(session);

  // Hooks for Playwright tests (app/test/*.mjs)
  const api = {
    client: page.client,
    session,
    tool,
    route,
    view,
    setTool,
    /** For the command search: is what is selected nothing for @a id? */
    unfit(id: CommandId) {
      const of = (...classes: string[]) => tool.selectedItems.filter((i) => classes.includes(i.class)).length;
      const tracks = of("PCB_TRACK", "PCB_ARC");
      if (id === "board.unrouteSegment") return !tracks || tracks < tool.selectedItems.length;
      if (id === "board.optimizeTracks" || id === "board.spreadTracks") return !tracks;
      if (id === "board.cutout") return !of("ZONE");
      return id === "board.openFootprint" && !inspector.shownFootprint;
    },
    /** For the command search: leave what would take @a command's key for itself. */
    async readyFor({ id, when }: Command) {
      const deletes = view.tool === deleting && ["board.deleteItems", "edit.undo", "edit.redo"].includes(id);
      if (picker.picking && !deletes) picker.cancel();
      if (tool.keyboardDragging && !when.includes("moving")) await tool.cancel();
      // (What is about the selection is the Select tool's)
      const has = when.includes(toolName) || (toolName === "draw" && when.includes("vias"));
      if (when.includes("select") && !has) setTool("select");
    },
    contextMenu,
    arrangeMenu,
    openArrangeMenu,
    placement,
    moveExact,
    positionRelative,
    createArray,
    coords: page.coords,
    inspector,
    itemProperties,
    exchangeDialog,
    get modelsForm() {
      return modelsForm;
    },
    fabOutputs,
    order,
    textGraphics,
    trackVia,
    cleanup,
    bulkEdits,
    reannotate,
    appendBoard,
    importNetlist,
    compareFootprint,
    importSession,
    importSettings,
    teardrops,
    padDialog,
    textDialog,
    dimensionDialog,
    imageDialog,
    barcodeDialog,
    boardTableDialog,
    drillSymbolsDialog,
    importDialog,
    viaStitchDialog,
    viaStackDialog,
    microwaveDialog,
    padActions,
    boardSetup,
    pageSettings,
    activateLayer: async (layer: number) => void (route.info?.copperLayers.some((l) => l.id === layer) ? await route.switchLayer(layer) : await drawing.setLayer(layer)),
    drcPanel,
    find: findPanel,
    netInspector,
    constraints,
    constraintsPanel,
    boardStats,
    /** The board's design variants, and the one shown. */
    boardVariants,
    /** The Footprint Fields Table. */
    fieldsTable,
    inspectReport,
    selectionKiids: () => tool.selection,
    measure,
    /** How far one track of a pair is ahead of the other, all along. */
    trackSkew,
    /** pcbnew's layer pairs: the current pair, the presets, Set Layer Pair (layer-pairs.ts). */
    layerPairs,
    /** pcbnew's Measure Tool (Ctrl+Shift+M). */
    startMeasure: () => setTool("measure"),
    downloadProjectFile: (anchor: HTMLElement) =>
      downloadFile(`/api/boards/${encodeURIComponent(doc)}/project-file`, { what: "project file", fallback: "board.kicad_pro", status: page.status, anchor }),
    autoroute: autorouteControl,
    ratsnest: () => page.client.request("sharedcopper.board.v1.Ratsnest", {}).then((r) => r.edges),
    moveFeedback: () => page.client.request("sharedcopper.board.v1.MoveFeedback", {}),
    placementLinks,
    decouplingLinks: () => page.client.request("sharedcopper.board.v1.DecouplingLinks", {}).then((r) => r.links),
    decouplingCandidates: () => page.client.request("sharedcopper.board.v1.DecouplingCandidates", {}).then((r) => r.caps),
    setFields: (changes: FieldChange[]) => session.edit(() => page.client.request("sharedcopper.edit.v1.SetFields", { changes })),
    zoneTool,
    zoneDialog,
    zoneManager,
    placementAreas,
    repeatLayout,
    commands,
    drawing,
    drawMenu,
    chooseDraw,
    chooseArrange,
    startDrawing,
    pointEditor,
    toolPointer: pointer,
    fplib,
    placeTool,
    openChooser,
    /** Place Design Block's dialog, once it was opened. */
    blockChooser: () => blockChooser,
    fillAll,
    zoneInfo: (kiid: string) => page.client.request("sharedcopper.zone.v1.Info", { kiid }).then((r) => r.info),
    selectZone: (kiid: string) => tool.select([kiid]),
    select: (kiids: string[]) => tool.select(kiids),
    selectionPanel,
    viewState,
    /** This user had no view of this board yet: it opened zoomed to fit. */
    firstView: !saved.viewport,
    display,
    panels,
    history,
    mcad,
    /** What the MCAD panel rings on the canvas (a box, nm), or null. */
    mcadRing: () => overlay.ring,
    candidates: (x: number, y: number) => page.client.request("sharedcopper.select.v1.Candidates", { x, y }).then((r) => r.items),
    routerInfo: () => page.client.request("sharedcopper.router.v1.Info", {}),
    async boardHash() {
      const { data } = await page.client.request("sharedcopper.board.v1.Save", {});
      return sha256(data);
    },
    /** The board the canvas draws: the live one, or the version the History panel shows. */
    async shownBoardHash() {
      const { data } = await page.client.request("sharedcopper.board.v1.Save", { board: view.shownBoard });
      return sha256(data);
    },
    async serverHash() {
      const { seq, data } = await session.serverSave();
      return { seq, hash: await sha256(data) };
    },
    async boardText() {
      const { data } = await page.client.request("sharedcopper.board.v1.Save", {});
      return new TextDecoder().decode(data);
    },
    list: (cls: string, limit = 0) => page.client.request("sharedcopper.board.v1.List", { class: cls, limit }).then((r) => r.items),
    info: (kiid: string) => page.client.request("sharedcopper.edit.v1.ItemInfo", { kiid }).then((r) => r.info),
    fingerprint: (kiid: string) => page.client.request("sharedcopper.collab.v1.Fingerprint", { kiid }).then((r) => r.fp),
    overlay,
    placementBoxes: (kiids: string[]) => page.client.request("sharedcopper.edit.v1.PlacementBoxes", { kiids }).then((r) => r.items),
    relativeInfo: (kiids: string[], reference: RelativeReference) =>
      page.client.request("sharedcopper.edit.v1.PositionRelativeInfo", { kiids, reference }),
    moveBy: async (kiids: string[], dx: number, dy: number) => {
      const b = await session.beginDrag(() => page.client.request("sharedcopper.edit.v1.DragBegin", { kiids }));
      if (!b.ok) return b;
      return session.endDrag(() => {
        page.client.notify("sharedcopper.edit.v1.DragMove", { dx, dy });
        return page.client.request("sharedcopper.edit.v1.DragEnd", {});
      });
    },
    setProps: (kiid: string, values: Record<string, string | number | boolean>) =>
      session.edit(() => page.client.request("sharedcopper.edit.v1.SetProps", { kiid, values })),
    remove: (kiids: string[]) => session.edit(() => page.client.request("sharedcopper.edit.v1.Delete", { kiids })),
    exchangeFootprints: async (request: FootprintExchangeRequest, libs: string[]) => {
      for (const lib of libs) await fplib.ensure(lib);
      return session.edit(() => page.client.request("sharedcopper.edit.v1.ExchangeFootprints", request));
    },
    updateFootprint: async (kiid: string, lib: string) => {
      await fplib.ensure(lib);
      return session.edit(() => page.client.request("sharedcopper.edit.v1.UpdateFootprint", { kiid }));
    },
    footprintInfo: (ref: string) => page.client.request("sharedcopper.edit.v1.FootprintInfo", { ref }).then((r) => r.info),
    toClient(x: number, y: number) {
      const p = view.worldToCss(x, y);
      const r = page.stage.getBoundingClientRect();
      return p ? { x: r.left + p.x, y: r.top + p.y } : null;
    },
  };
  Object.assign((window as unknown as { sharedcopper: object }).sharedcopper ?? {}, { collab: api });
  return api;
}
