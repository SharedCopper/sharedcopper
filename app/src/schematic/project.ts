// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A KiCad project on the page (its repo's page, or its board's alone at /<org>/<repo>/-/board: repo-urls.ts): its
// schematic in the core Worker next to the board, the schematic canvas (pane.ts), the Board /
// Schematic / Split switch, cross-probing as eeschema and pcbnew do it (with KiCad's defaults: on
// selection, centre and zoom on the items, highlight nets), and this user's view of the schematic
// (viewstate.ts: the view shown, the sheet, each sheet's viewport).
//
// The schematic is a collaborative document of the project (M9, "sch:<project id>" on the server):
// the page loads the sheets as the server holds them and applies everyone's edits as they come.

import { ChipModules } from "../chip-modules";
import type { CoreClient } from "../client";
import type { HistoryDock } from "../collab/history-dock";
import { HistoryPanel } from "../collab/history-panel";
import type { OpMarker } from "../collab/history-report";
import { Overlay } from "../collab/overlay";
import { CollapsiblePanels } from "../collab/panels";
import type { PresenceState } from "../collab/protocol";
import { CollabSession } from "../collab/session";
import { keepEdits } from "../collab/unsent";
import { followViewOnly } from "../collab/view-only";
import { colorFor } from "../collab/identity";
import { keys } from "../keys/keys";
import type { SymbolComparison, CanvasColors, CanvasTheme, DesignBlockRef, ItemInfo, LibraryKind, LibraryNeed, Renderer, SchAnnotateOptions, SchLink, SheetInfo, TableKind } from "../protocol";
import type { BoardView, RendererInfo } from "../view";
import type { ThemeController } from "../theme";
import type { ViewMode, Views } from "../views";
import { ViewStateController, viewStateStore, type SchematicView } from "../viewstate";
import { AnnotatePanel } from "./annotate-panel";
import { ChangeSymbolsPanel } from "./change-symbols-panel";
import { CompareLibraryDialog } from "../collab/compare-library";
import { VariantsPanel } from "./variants-panel";
import { SchematicNetlistPanel, SchematicPlotPanel, sheetPng } from "./export-panel";
import { NetNavigatorPanel, SchematicFindPanel } from "./find-panel";
import { NetChainsPanel } from "./net-chains-panel";
import { schematicSubject } from "./history";
import { SchematicSetupPanel, type SetupDeps } from "./setup-panel";
import { NetClassDialog } from "./net-class-dialog";
import { copyPng } from "../clipboard";
import { downloadFile } from "../collab/download-file";
import { PopupMenu } from "../collab/menu";
import { saveBlob } from "../save-blob";
import { PageSettingsDialog, type ProjectSheets } from "../page-settings";
import type { PlacementLinksDialog } from "../collab/placement-links-dialog";
import { PlacementLinksPanel } from "./placement-links-panel";
import { PinPlannerPanel } from "./pin-planner-panel";
import { ErcPanel } from "./erc-panel";
import { DrawingBar, EditBar, type EditActions } from "./drawing-bar";
import { SheetPinsPanel } from "./sheet-pins-panel";
import { FootprintsPanel } from "./footprints-panel";
import { FieldsPanel } from "../fields/panel";
import { schematicFields } from "./fields-source";
import { UpdatePcbPanel, UpdateSchematicPanel } from "./update-panel";
import { SchematicFilterPanel } from "./filter-panel";
import { DEFAULT_VIEW, SheetContextMenu, viewItems, type SheetView } from "./context-menu";
import { SchematicInspector, type InspectorActions } from "./inspector";
import { DesignBlockChooser, saveDesignBlock, type BlockDialogDeps } from "../collab/design-block-dialogs";
import { DesignBlockLibrary } from "../collab/design-blocks";
import { footprintFieldChooser } from "../collab/footprint-chooser";
import { FootprintLibrary } from "../collab/footprints";
import { GroupHint } from "../collab/groups";
import { imageIn } from "../collab/image-file";
import { ImportGraphicsDialog } from "../collab/import-dialog";
import { OutlinesDialog } from "../collab/outlines-dialog";
import { LibraryTablesDialog } from "../collab/library-tables-dialog";
import { PageLibraries, type LibraryPages } from "../libraries";
import type { ProjectFiles } from "../account-types";
import { isDrawingSheet, isJobset, isLibraryFile, isModelFile, isSimulationFile, isWorkbook } from "../project-files";
import { offerPlaced, openedFrom } from "../placed";
import { SymbolChooser, SymbolLibrary } from "./symbol-chooser";
import { symbolsPlaced } from "./symbols-placed";
import { SCH_GRIDS, describeHit, SchematicPane, type LitNetChain } from "./pane";
import { Segmented } from "../collab/controls";
import { keyed, showChange } from "../keys/controls";
import type { Viewport } from "../view";

/** A project as the server lists it (server/src/projects.ts ProjectMeta). */
export interface ProjectInfo {
  id: string;
  name: string;
  title?: string;
  root: string;
  files: { path: string; bytes: number; kind: string }[];
  sheets: SheetInfo[];
  board: string | null;
  createdAt: number;
  uploadedBy?: string;
  /** The KiCad release that wrote its root sheet. */
  generatorVersion: string | null;
  /** When its schematic or board last changed (ms), or null: never edited. */
  lastChange: number | null;
  /** Who has its board open. */
  clients: { name: string; color: string }[];
}

/** What the board side of the page offers the schematic for cross-probing (collab/ui.ts). */
export interface BoardSide {
  view: BoardView;
  /** The board is as it opened for someone new to it: zoomed to fit, and not moved since. */
  stillFitted(): boolean;
  select(kiids: string[]): Promise<void>;
  info(kiid: string): Promise<ItemInfo | null>;
  footprintKiid(ref: string): Promise<string | null>;
  /** Nets by name, for highlighting a schematic net on the board. */
  nets(): Promise<Map<string, number>>;
  /** Called with the board's selection (its items) and net highlight (a net code) as they change. */
  listen(onSelection: (items: ItemInfo[]) => void, onHighlight: (net: number, chain: string) => void): void;
  /** The board's collaboration session (Update PCB from Schematic is one of its edits). */
  session: CollabSession;
  /** What belongs next to what on the board: its suggestions come from the schematic. */
  placementLinks: PlacementLinksDialog;
}

const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");
/** eeschema's "allow unconstrained pin swaps" preference, per browser (KiCad keeps it in its settings). */
const PIN_SWAPS_KEY = "sharedcopper.sch.allowPinSwaps";
/** What this browser shows on every schematic (SheetView). */
const VIEW_KEY = "sharedcopper.sch.view";

/** The board's references in a selection: footprints, and the footprints of pads and fields. */
function refsOf(items: ItemInfo[]) {
  const refs = new Set<string>();
  for (const i of items) {
    if (i.class === "FOOTPRINT" && i.reference) refs.add(i.reference);
    else if (i.parentRef) refs.add(i.parentRef);
  }
  return [...refs];
}

export async function openProject(opts: {
  client: CoreClient;
  project: ProjectInfo;
  /** The view state's user (the name the page goes by). */
  user: string;
  /** The user's colour for presence (default: from the name, as the board's). */
  color?: string;
  board: BoardSide | null;
  renderer: Renderer;
  theme?: CanvasTheme | CanvasColors;
  themes: ThemeController;
  /** What the page shows: this adds the schematic to it. */
  views: Views;
  /** The dock's History section. */
  history: HistoryDock;
  status(text: string): void;
  /** Run the plugins that check schematics. */
  checks(): Promise<unknown>;
  /** What the plugins do with one selected symbol. */
  symbolActions: InspectorActions["plugins"];
  /** The project is gone: the page's notice ("This project was deleted"). */
  deleted(text: string): void;
  describe(text: string): void;
  onRenderer(info: RendererInfo): void;
  /** An import changed the project's own 3D models. */
  onModelFiles?(): void;
  /** Another design variant of the schematic is shown. */
  variantShown(): void;
  /** Simulation models or simulations of the project's have changed. */
  onSimulationFiles?(): void;
  /** One of the project's jobsets changed. */
  onJobsetFiles?(): void;
  /** The canvas moved, or another sheet is shown. */
  onViewChange?(): void;
  /** The project's drawing sheets (null: this page is outside a repo). */
  projectSheets(): ProjectSheets | null;
  /** The sheet the page's link names (its path or its file), or null. */
  openSheet: string | null;
  /** What a link to a tool shows first, in place of what this user saw last; null: no such link. */
  openMode: ViewMode | null;
  /** The library editor's pages. */
  libraryEditor: Record<LibraryKind, LibraryPages>;
  /** The schematic arrived from the server, then the core opened it. */
  onStep?(step: "receive" | "open"): void;
}) {
  const { client, project, board, views } = opts;
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

  // ---- The schematic into the core: every file KiCad reads for it (not the board; the simulation models wait until
  // something needs them), the sheets as
  // the schematic document holds them now (the welcome), the rest as uploaded
  opts.status(`Loading schematic for ${project.name}…`);
  const wanted = project.files.filter((f) => f.kind !== "board" && f.kind !== "schematic" && f.kind !== "model" && f.kind !== "simulation" && !isWorkbook(f.path) && !isJobset(f.path));
  const files: Record<string, ArrayBuffer> = {};
  await Promise.all(
    wanted.map(async (f) => {
      const res = await fetch(`/api/projects/${encodeURIComponent(project.id)}/files/${encodePath(f.path)}`);
      if (!res.ok) throw new Error(`${f.path}: HTTP ${res.status}`);
      files[f.path] = await res.arrayBuffer();
    }),
  );
  const session = new CollabSession(client, {
    doc: `sch:${project.id}`,
    name: opts.user,
    color: opts.color ?? colorFor(opts.user),
    kind: "schematic",
  });
  const chips = (session.chips = new ChipModules(project.id));
  const welcome = await session.connect(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/collab`);
  if (!welcome.board) throw new Error("the server's first welcome has no schematic");
  opts.onStep?.("receive");
  const sheetsB64 = welcome.board;
  session.reloadWhenNeeded(opts.status, opts.deleted);
  session.onNotice = opts.status;
  // An import that changed only libraries, models and jobsets: into this page, once though both documents tell of it
  const libraries = PageLibraries.of(client);
  let modelImport = 0;
  const libraryFiles = (change: { import: number; files: string[]; by: string }) => {
    const simulation = (f: string) => isSimulationFile(f) || isWorkbook(f) || project.files.some((p) => p.path === f && p.kind === "simulation");
    const parts = change.files.filter((f) => !isModelFile(f) && !simulation(f) && !isJobset(f));
    if (!parts.every(isLibraryFile)) return null;
    const who = change.by || "Someone";
    if (parts.length < change.files.length && change.import > modelImport) {
      modelImport = change.import;
      const what = change.files.every(isJobset) ? "jobsets" : !change.files.some(simulation) ? "3D models" : change.files.every(isWorkbook) ? "simulations" : change.files.every(simulation) ? "simulation models" : "3D and simulation models";
      if (change.files.some(isModelFile)) opts.onModelFiles?.();
      if (change.files.some(simulation)) opts.onSimulationFiles?.();
      if (change.files.some(isJobset)) opts.onJobsetFiles?.();
      // (The Jobsets dialog says what it saves)
      if (!parts.length && !(change.files.every(isJobset) && change.by === session.name)) opts.status(`${who} updated the project's ${what}`);
    }
    if (!parts.length) return Promise.resolve();
    // (Of this user's own changes nothing is said: what made them has)
    const known = libraries.hasImport(project.id, change.import) || change.by === session.name;
    return libraries.projectFilesChanged(project.id, { ...change, files: parts }).then(() => {
      if (!known) opts.status(`${who} updated the project's ${parts.every(isDrawingSheet) ? "drawing sheets" : "libraries"}`);
    });
  };
  session.libraryFiles = libraryFiles;
  libraries.follow(session);
  if (board) board.session.libraryFiles = libraryFiles;
  // Loaded inside the session's queue: the edits that follow the welcome apply after it
  const opened = await session.exclusive(async () => {
    const enc = new TextEncoder();
    const sheets = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(sheetsB64), (c) => c.charCodeAt(0)))) as Record<string, string>;
    for (const [path, text] of Object.entries(sheets)) files[path] = enc.encode(text).buffer as ArrayBuffer;
    return client.request("sharedcopper.sch.v1.Open", { files, root: project.root }, Object.values(files));
  });
  opts.onStep?.("open");

  // ---- The page around it
  document.body.classList.add("project");
  if (!board) document.body.classList.add("sch-only");
  views.offer("sch");
  $("sheets-panel").hidden = false;
  $("project-name").textContent = project.title || project.name;

  const viewState = await ViewStateController.open(await viewStateStore(), { user: opts.user, board: `project:${project.id}` });
  const saved: SchematicView = structuredClone(viewState.state.schematic ?? {});
  const patch = (change: Partial<SchematicView>) =>
    viewState.patch({ schematic: { ...(viewState.state.schematic ?? {}), ...change } });

  /**
   * Changes this page is making to the board for the schematic: the board's selection and highlight
   * events they cause are not cross-probed back. (The schematic side needs no such guard: a probe from
   * the board selects and highlights quietly.)
   */
  let toBoardDepth = 0;
  let overlay: Overlay | null = null;
  /** What ERC found after a history operation, ringed on the sheets it's on. */
  let ringed: OpMarker[] = [];
  const drawOverlay = () => {
    if (!overlay) return;
    overlay.focus = ringed.filter((m) => m.sheet === pane.current?.path);
    overlay.draw();
  };
  /** This user's presence on the schematic, always with the sheet it is on. */
  const presence = (state: PresenceState) => session.presence({ ...state, sheet: pane.liveSheet?.path });

  // ---- This user's view of the schematic: the sheet shown and its viewport, each sheet's viewport
  // (before the pane: its view reports changes while it attaches, which are not the user's and must
  // not overwrite what was saved before it is restored)
  const viewports: Record<string, Viewport> = { ...(saved.viewports ?? {}) };
  let restored = false;
  const saveViewport = () => {
    if (!restored) return;
    const vp = pane.viewport();
    const sheet = pane.liveSheet?.path;
    if (!vp || !sheet) return;
    const old = viewports[sheet];
    if (old && old.cx === vp.cx && old.cy === vp.cy && Math.abs(old.nmPerCssPixel - vp.nmPerCssPixel) < 1e-9) return;
    viewports[sheet] = vp;
    patch({ viewports: { ...viewports } });
  };
  let drawingBar: DrawingBar | null = null;
  let groupHint: GroupHint | null = null;
  let inspector: SchematicInspector | null = null;
  let netChains: NetChainsPanel;
  const pane = new SchematicPane(
    client,
    $("sch-canvas"),
    { crumbs: $("sch-crumbs"), tree: $("sheet-tree"), info: $("sch-info"), up: $<HTMLButtonElement>("sch-up") },
    {
      onSymbols: (refs) => void toBoard(refs),
      onNet: (net, chain) => {
        void netToBoard(net, chain);
        netChains?.render();
      },
      onNetStep: (by) => void netNav.step(by),
      onSheet: (sheet, quiet) => {
        if (pane.liveSheet) patch({ sheet: sheet.path });
        presence({ selection: [], boxes: [], drag: null, cursor: null });
        drawOverlay();
        opts.onViewChange?.();
        // (not over what the status says of the item it was shown for)
        if (!quiet) opts.status(`Sheet ${pane.sheetLabel(sheet)} (page ${sheet.page})`);
      },
      onViewChange: () => {
        saveViewport();
        overlay?.draw();
        opts.onViewChange?.();
      },
      onSelection: (r) => {
        presence({ selection: r.selection, boxes: r.boxes ?? [] });
        // The Properties panel shows one selected item (eeschema's shows the selection's common ones),
        // and what the selection's context menus offer
        void inspector?.select(r.selection);
        groupHint?.sync(r.group ?? null);
      },
      onPointer: (w) => presence({ cursor: { x: Math.round(w.x), y: Math.round(w.y) } }),
      onMoving: (from, to) => {
        const boxes = pane.tools?.boxes ?? [];
        if (!to || !boxes.length) return presence({ drag: null });
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const [x, y, w, h] of boxes) {
          x0 = Math.min(x0, x);
          y0 = Math.min(y0, y);
          x1 = Math.max(x1, x + w);
          y1 = Math.max(y1, y + h);
        }
        presence({ drag: { kiids: pane.tools?.selection ?? [], bbox: [x0, y0, x1 - x0, y1 - y0], dx: to.x - from.x, dy: to.y - from.y } });
      },
      onDrawState: (s) => {
        drawingBar?.sync(s);
        groupHint?.allow(!s.tool);
      },
      onHold: () => {
        drawingBar?.sync();
        const { tools } = pane;
        groupHint?.allow(!tools?.drawing.active && !(tools?.holding && tools.moving?.kind === "key"));
      },
      onDatasheet: () => void selectionRuns.openDatasheet(),
      onField: (name) => void inspector?.editField(name, pane.tools?.selection ?? []),
      onProperties: async () => {
        // (A double click selects as well: the panel hasn't read the new selection yet)
        const a = session.locked ? null : await client.request("sharedcopper.schselect.v1.Actions", {});
        if (a?.table) selectionRuns.tableProperties(a.table);
      },
      onMenu: (world, css) => void contextMenu.open(world, css).catch((e) => opts.status(String(e))),
      onRenderer: opts.onRenderer,
      status: opts.status,
      describe: opts.describe,
      // The hierarchy navigator's Rename / Edit Page Number: one edit each
      onSheetEdit: (path, change) =>
        session.edit(() =>
          change.name !== undefined
            ? client.request("sharedcopper.schfind.v1.SheetRename", { path, name: change.name })
            : client.request("sharedcopper.schfind.v1.SheetPage", { path, page: change.page ?? "" }),
        ),
    },
    !!board,
  );
  await pane.attach(opened.sheets, opts.renderer, opts.theme);
  const tools = pane.enableEditing(session, $("sch-canvas"), opts.themes);
  // eeschema's drawing tools: wires, buses, labels, flags, junctions, text
  drawingBar = new DrawingBar(tools, $("sch-draw"), $("sch-draw-hint"), $("sch-stage"));
  groupHint = new GroupHint($("sch-stage"), () => void tools.leaveGroup());
  // eeschema's symbol chooser over the pinned symbol libraries the server serves (/symlib/)
  const symbols = new SymbolLibrary(client, new URL("/symlib/", location.href).href);
  const chooser = new SymbolChooser(symbols, opts.libraryEditor.symbol);
  tools.drawing.chooseSymbol = (power) => chooser.choose(power);
  const footprintLibrary = new FootprintLibrary(client, new URL("/fplib/", location.href).href);
  // The Properties panel (eeschema's, in place of its properties dialogs), read again after every op
  let changeSymbols: ChangeSymbolsPanel | null = null;
  let pinPlanner: PinPlannerPanel | null = null;
  const outlinesDialog = new OutlinesDialog("schematic", { client, session, status: opts.status, select: (kiids) => tools.select(kiids) });
  /** Where an item leads: a web page in a new tab, a sheet here, an embedded file as a download. */
  const openLink = async ({ url, page, file, message }: SchLink) => {
    if (url) window.open(url, "_blank", "noopener,noreferrer");
    else if (page) await pane.showSheet(page);
    else if (file) {
      const f = await tools.linkFile(file);
      if (f) saveBlob(new Blob([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))]), f.name);
      else opts.status(`Couldn't open ${file}: it isn't embedded in the schematic or symbol.`);
    } else if (message) opts.status(message);
  };
  const setupDeps: SetupDeps = { core: client, schematic: session, board: board?.session ?? null, onMessage: opts.status, createNetChain: () => void netChains.show() };
  const netClassDialog = new NetClassDialog(setupDeps, () => void setup.show("net-settings"));
  // eeschema's Show Hidden Pins and the other choices of its View menu, as this browser left them
  const shown: SheetView = { ...DEFAULT_VIEW };
  try {
    Object.assign(shown, JSON.parse(localStorage.getItem(VIEW_KEY) ?? "{}"));
  } catch {
    // (KiCad's defaults)
  }
  const view = {
    shown,
    toggle: (what: keyof SheetView) => {
      shown[what] = !shown[what];
      try {
        localStorage.setItem(VIEW_KEY, JSON.stringify(shown));
      } catch {
        // (not remembered)
      }
      void client.request("sharedcopper.viewer.v1.Configure", { surface: "sch", [what]: shown[what] });
      pressView();
    },
  };
  /** Something is shown or left out that KiCad's defaults don't. */
  const changedView = () => (Object.keys(DEFAULT_VIEW) as (keyof SheetView)[]).some((k) => shown[k] !== DEFAULT_VIEW[k]);
  const pressView = () => editBar.press("view", changedView());
  if (changedView()) void client.request("sharedcopper.viewer.v1.Configure", { surface: "sch", ...shown });
  const viewMenu = new PopupMenu(document.body);
  /** The design variant shown ("" the default). */
  let shownVariant = "";
  /** One edit: the library symbol of a symbol in the variant that is shown. */
  const variantSymbol = async (kiid: string, libId: string) => {
    let issues: string[] | undefined;
    const r = await session.edit(async () => {
      const res = await client.request("sharedcopper.schvariant.v1.SetSymbol", { kiid, libId });
      ({ issues } = res);
      return res;
    });
    return { ...r, issues };
  };
  const selectionRuns: InspectorActions = {
    plugins: opts.symbolActions,
    swap: (kind) => tools.swap(kind),
    toggleAttribute: (name) => tools.toggleAttribute(name),
    align: (command) => tools.command(command, null),
    grouping: tools,
    imageToOutlines: (kiid) => void outlinesDialog.open(kiid),
    tableProperties: (kiid) => void tools.drawing.tableDialog.open(kiid),
    changeSymbols: (mode) => void changeSymbols?.show(mode),
    compareSymbol: (kiid) => void compareSymbol.open(kiid),
    variant: () => shownVariant,
    setVariantSymbol: (kiid, variant) =>
      void chooser.choose(false, {
        title: `Symbol in “${variant}”`,
        ok: "Use Symbol",
        take: async (lib, name) => {
          const { ok, error, issues } = await variantSymbol(kiid, `${lib}:${name}`);
          if (ok) return "";
          if (!issues?.length) return `Couldn't set the symbol: ${error}`;
          return `${name} doesn't fit this symbol. ${issues.slice(0, 3).join(" ")}${issues.length > 3 ? ` (${issues.length - 3} more)` : ""}`;
        },
      }),
    clearVariantSymbol: async (kiid) => {
      const { ok, error } = await variantSymbol(kiid, "");
      if (!ok) opts.status(`Couldn't clear the variant's symbol: ${error}`);
    },
    openLink: (link) => openLink(link),
    openDatasheet: async () => {
      const link = await tools.datasheet();
      if (link) await openLink(link);
    },
    assignNetClass: async () => {
      const patterns = await tools.netPatterns();
      if (patterns?.length) await netClassDialog.open(patterns);
    },
    saveDesignBlock: (into) => void saveDesignBlock(blockDialogs, into),
    placeDesignBlock: (block) => void tools.placeBlock({ ...block, group: true }, false),
    chooseFootprint: footprintFieldChooser(footprintLibrary, () => opts.libraryEditor.footprint),
    symbolPage: async ({ lib, name }, kiid) => {
      const href = await symbols.pageOf(opts.libraryEditor.symbol, lib, name);
      return href && openedFrom(href, kiid);
    },
    chipOf: (kiid) => pinPlanner?.chipWith(kiid) ?? Promise.resolve(null),
    planPins: (ref) => void pinPlanner?.open(ref),
    allowPinSwaps: async (on) => {
      try {
        localStorage.setItem(PIN_SWAPS_KEY, on ? "1" : "0");
      } catch {
        // (not remembered)
      }
      await client.request("sharedcopper.schselect.v1.Configure", { allowPinSwaps: on });
      await inspector?.refresh();
    },
  };
  inspector = new SchematicInspector(client, session, $("sch-props"), document.body, opts.status, selectionRuns);
  const exportDeps = { api: `/api/projects/${encodeURIComponent(project.id)}`, schematic: session, themes: opts.themes, currentPage: () => pane.current?.page, onMessage: opts.status };
  /** The sheet shown as a file, with this page's own edits in it. */
  const downloadSheet = async () => {
    const file = pane.current?.file;
    if (!file) return;
    await session.settled(10000);
    const url = `/api/projects/${encodeURIComponent(project.id)}/download?path=${encodeURIComponent(file)}&save=1`;
    await downloadFile(url, { what: "sheet", fallback: file.split("/").at(-1)!, status: opts.status, anchor: document.getElementById("download")! });
  };
  /** The sheet shown as KiCad plots it, on the clipboard. */
  const copyImage = async () => {
    opts.status("Copying the sheet as an image…");
    const png = sheetPng(exportDeps);
    try {
      await copyPng(png);
      opts.status("Copied the sheet as an image");
    } catch (e) {
      const why = await png.then(() => null, (failed) => (failed as Error).message);
      if (why !== null) return opts.status(`Couldn't copy the sheet as an image: ${why}`);
      // (It was made, but the page wasn't in front when it was ready, or may not use the clipboard)
      console.warn("Copy as Image:", e);
      opts.status("The browser blocked copying the image. Try again, and keep this tab in front until it is copied.");
    }
  };
  const contextMenu = new SheetContextMenu($("sch-canvas"), { core: client, tools, readOnly: () => session.locked, selection: selectionRuns, view, downloadSheet: () => void downloadSheet(), copyImage: () => void copyImage(), netChains: { highlight: (chain) => void pane.highlightChain({ chain }), create: (query) => void netChains.show(query), edit: () => void setup.show("net-chains") }, restoreToVersion: (kiids) => void history.pickVersion({ kiids }), showHistory: (kiids) => void history.showItems(kiids) });
  // eeschema's pin swap preference as this browser left it
  try {
    if (localStorage.getItem(PIN_SWAPS_KEY) === "1") await client.request("sharedcopper.schselect.v1.Configure", { allowPinSwaps: true });
  } catch {
    // (KiCad's default: off)
  }
  let inspectedSeq = session.serverSeq;
  session.onChange(() => {
    if (session.serverSeq === inspectedSeq) return;
    inspectedSeq = session.serverSeq;
    void inspector?.refresh();
  });

  /** Do keys (and pastes) go to the schematic now? (set once the view switch exists) */
  let schematicKeys = () => false;
  let swapGrid = () => {};

  // ---- eeschema's clipboard, annotation and sheet pins: the edit actions beside the drawing tools,
  // the Annotate and Sync Sheet Pins panels in the dock
  const panelHost = (id: string) => {
    const s = document.createElement("section");
    s.id = id;
    s.className = "sch-props sch-panel";
    $("sch-props").after(s);
    return s;
  };
  const annotatePanel = new AnnotatePanel(client, session, panelHost("sch-annotate"), opts.status, () => pane.picked?.symbol?.reference ?? "");
  const sheetPins = new SheetPinsPanel(client, session, panelHost("sch-sync"), {
    placeLabel: async (sheetPath, text, shape) => {
      await pane.showSheet(sheetPath);
      await tools.drawing.startAt("hierLabel", tools.pointer, { text, shape });
    },
    onMessage: opts.status,
  });
  // eeschema's ERC: on this page's copy or as a server job; its markers on the sheets
  const ercPanel = new ErcPanel(client, session, panelHost("sch-erc"), {
    goTo: (v) => pane.goToPoint(v),
    checks: opts.checks,
    compare: (kiid) => void compareSymbol.open(kiid),
    readOnly: () => session.locked,
    fix: async (kind, v) => {
      if (kind === "annotate") return annotatePanel.show();
      if (kind === "libraries") return void manageLibraries("symbol");
      if (kind === "netClasses") return setup.show("net-settings");
      // (The symbol or label itself, on its own sheet)
      await pane.goToPoint(v);
      const { kiid } = v.items[0];
      await tools.select([kiid]);
      if (kind === "remove") return void (await tools.remove());
      if (kind !== "updateSymbol") return inspector?.editField(kind === "footprint" ? "Footprint" : "Value", [kiid]);
      await inspector?.select([kiid]);
      await changeSymbols?.show("update");
    },
    libraries: async () => {
      await libraries.ready();
      const { symbols: parts = [], footprints = [] } = await client.request("sharedcopper.scherc.v1.Libraries", {});
      // One the server doesn't have stays missing: ERC reports its parts
      const fetched = (list: LibraryNeed[], from: SymbolLibrary | FootprintLibrary) =>
        list.filter((l) => l.official && !l.available).map((l) => from.fetch(l.official!).catch(() => undefined));
      await Promise.all([...fetched(parts, symbols), ...fetched(footprints, footprintLibrary)]);
    },
    simulationModels: async () => {
      const api = `/api/projects/${encodeURIComponent(project.id)}/files`;
      const list = await fetch(api);
      if (!list.ok) throw new Error(`the project's files: HTTP ${list.status}`);
      const all = await Promise.all(
        ((await list.json()) as ProjectFiles).files
          .filter((f) => f.kind === "simulation")
          .map(async (f): Promise<[string, ArrayBuffer]> => {
            const res = await fetch(`${api}/${encodePath(f.path)}`, { cache: "no-cache" });
            if (!res.ok) throw new Error(`${f.path}: HTTP ${res.status}`);
            return [f.path, await res.arrayBuffer()];
          }),
      );
      return Object.fromEntries(all);
    },
    onMessage: opts.status,
  });
  // pcbnew's Update PCB from Schematic and eeschema's Update Schematic from PCB
  const updateDeps = {
    core: client,
    schematic: session,
    board: board?.session ?? null,
    annotate: () => void annotatePanel.show(),
    selectOnBoard: async (kiids: string[]) => {
      if (!board) return;
      toBoardDepth++;
      try {
        await board.select(kiids);
        // (Beside the board, or on a new empty one: anywhere)
        const infos = (await Promise.all(kiids.map((k) => board.info(k)))).filter((i): i is ItemInfo => !!i);
        await focusBoard(infos.map((i) => i.bbox), 1.2, true);
      } finally {
        toBoardDepth--;
      }
    },
    onMessage: opts.status,
  };
  const updatePcb = new UpdatePcbPanel(updateDeps, panelHost("sch-update-pcb"));
  const updateSch = new UpdateSchematicPanel(updateDeps, panelHost("sch-update-sch"));
  // eeschema's Assign Footprints (CvPcb)
  const footprints = new FootprintsPanel(
    { core: client, schematic: session, annotate: () => void annotatePanel.show(), onMessage: opts.status },
    panelHost("sch-cvpcb"),
  );
  // The board's placement links on the schematic, and the pick tool that sets them
  const decoupling = new PlacementLinksPanel(
    {
      core: client,
      schematic: session,
      board: board?.session ?? null,
      tools,
      hitTest: (css) => pane.hitTest(css),
      goTo: async (l) => {
        if (pane.sheet(l.capSheet) && pane.current?.path !== l.capSheet) await pane.showSheet(l.capSheet);
        // Both ends in view when they are on this sheet, else the part that has the link
        const both = l.partSheet === l.capSheet;
        const [x0, y0] = l.from;
        const [x1, y1] = both ? l.to : l.from;
        const r = $("sch-canvas").getBoundingClientRect();
        const span = Math.max(Math.abs(x1 - x0) / Math.max(r.width, 1), Math.abs(y1 - y0) / Math.max(r.height, 1)) * 1.6;
        await pane.setViewport({ cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, nmPerCssPixel: Math.max(span, 12700) });
        await tools.select([l.cap]);
      },
      onMessage: opts.status,
    },
    panelHost("sch-decoupling"),
  );
  // What each pin of a chip does (chips/)
  pinPlanner = new PinPlannerPanel(
    {
      core: client,
      schematic: session,
      board: board?.session ?? null,
      project: project.id,
      chips,
      selectedSymbol: () => (inspector?.actions?.symbols === 1 ? (tools.selection[0] ?? null) : null),
      onMessage: opts.status,
    },
    panelHost("sch-pin-planner"),
    document.body,
  );
  // eeschema's Symbol Fields Table and its BOM export
  const fieldsTable = new FieldsPanel(
    schematicFields({
      core: client,
      session,
      project: project.name,
      api: `/api/projects/${encodeURIComponent(project.id)}`,
      currentSheet: () => pane.current?.path,
      variant: () => shownVariant,
      onMessage: opts.status,
    }),
    panelHost("sch-fields"),
  );
  // eeschema's Update Symbols from Library / Change Symbols
  changeSymbols = new ChangeSymbolsPanel(
    {
      core: client,
      schematic: session,
      library: symbols,
      chooseSymbol: () => chooser.choose(false, { title: "Choose Symbol", ok: "Choose" }),
      selectedSymbol: () => (inspector?.actions?.symbols ? (tools.selection[0] ?? null) : null),
      onMessage: opts.status,
    },
    panelHost("sch-change-symbols"),
  );
  const placedSymbols = symbolsPlaced({ core: client, session, symbols, project: project.id });
  offerPlaced(placedSymbols);
  const compareSymbol = new CompareLibraryDialog<SymbolComparison>({
    kind: "symbol",
    compare: async (kiid) => {
      await symbols.libraries.ready();
      return client.request("sharedcopper.schchange.v1.Compare", { kiid });
    },
    fetch: (official) => symbols.fetch(official),
    update: async (kiid) => {
      const part = (await placedSymbols.placed()).find((p) => p.kiids.includes(kiid));
      if (!part) return { ok: false, error: "the symbol is gone" };
      return placedSymbols.update([part]).then(
        () => ({ ok: true }),
        (e: Error) => ({ ok: false, error: e.message }),
      );
    },
    readOnly: () => session.locked,
    status: opts.status,
  });
  // KiCad's Manage Symbol Libraries, Manage Footprint Libraries, and Manage Design Block Libraries
  const manage = new Map<TableKind, LibraryTablesDialog>();
  const manageLibraries = (kind: TableKind) => {
    let d = manage.get(kind);
    if (!d) {
      const official = kind === "symbol" ? symbols : kind === "footprint" ? footprintLibrary : null;
      const editor = kind === "block" ? null : opts.libraryEditor[kind];
      d = new LibraryTablesDialog({ core: client, project: { id: project.id, readOnly: () => session.readOnly }, editor, official, user: () => opts.user, status: opts.status }, kind);
      manage.set(kind, d);
    }
    void d.open();
    return d;
  };
  // Place Design Block, and Save as Design Block: a block's sheet
  const blockDialogs: BlockDialogDeps = {
    library: new DesignBlockLibrary({ core: client, project: { id: project.id, readOnly: () => session.readOnly }, user: () => opts.user }),
    half: "sheet",
    sources: () => {
      if (session.locked) return [];
      const kiids = [...tools.selection];
      const read = (kiids: string[]) => client.request("sharedcopper.blocks.v1.Sheet", { kiids });
      return [
        ...(kiids.length ? [{ label: "Selection", read: () => read(kiids), link: (b: DesignBlockRef) => tools.linkBlock(kiids, b) }] : []),
        { label: "This Sheet", read: () => read([]) },
      ];
    },
    manage: () => void manageLibraries("block"),
    locked: () => (session.readOnly ? "You can view this project but not change it." : ""),
    status: opts.status,
  };
  const blockChooser = new DesignBlockChooser(blockDialogs);
  const placeDesignBlock = async () => {
    const pick = await blockChooser.choose();
    if (!pick) return;
    const { as, keep, ...block } = pick;
    if (as === "sheet") await tools.drawing.placeBlockSheet(block, keep);
    else await tools.placeBlock(block, keep);
  };
  // KiCad 10's design variants: the project's, and the one this browser shows
  const variants = new VariantsPanel(
    {
      id: "sch-variants",
      help: "variants",
      session,
      list: () => client.request("sharedcopper.schvariant.v1.List", {}),
      show: (name) => client.request("sharedcopper.schvariant.v1.SetCurrent", { name }),
      change: (request) => client.request("sharedcopper.schvariant.v1.Edit", request),
      cmd: "sch.variant",
      design: project.id,
      onCurrent: (name) => {
        shownVariant = name;
        opts.variantShown();
        void fieldsTable.refresh();
        void inspector?.refresh();
      },
    },
    panelHost("sch-variants"),
  );
  await variants.restore();
  // eeschema's Schematic Setup: the project's settings, one op group per page's Apply
  const setup = new SchematicSetupPanel(
    setupDeps,
    panelHost("sch-setup"),
    document.body,
  );
  // eeschema's Page Settings, of the sheet on the canvas
  const pageSettings = new PageSettingsDialog("schematic", { client, session, status: opts.status, sheet: () => pane.current?.path ?? "", project: opts.projectSheets });
  // eeschema's Find and Replace and the net navigator
  const findDeps = { core: client, schematic: session, pane, tools, onMessage: opts.status };
  const findPanel = new SchematicFindPanel(findDeps, panelHost("sch-find"));
  const netNav = new NetNavigatorPanel(findDeps, panelHost("sch-netnav"));
  netChains = new NetChainsPanel({ ...findDeps, setup: () => void setup.show("net-chains") }, panelHost("sch-netchains"));
  // eeschema's Plot and Export Netlist: kicad-cli's jobs on the server
  const plotPanel = new SchematicPlotPanel(exportDeps, panelHost("sch-plot"));
  const netlistPanel = new SchematicNetlistPanel(exportDeps, panelHost("sch-netlist"));
  const importDialog = new ImportGraphicsDialog({
    target: "schematic",
    status: opts.status,
    place: (text, at) => tools.placeGraphics(text, at),
  });
  const editActions: EditActions = {
    cut: () => void tools.copy(true),
    copy: () => void tools.copy(false),
    paste: () => void tools.paste(),
    duplicate: () => void tools.duplicate(),
    designBlock: () => void placeDesignBlock(),
    importGraphics: () => void importDialog.open(),
    annotate: () => void annotatePanel.toggle(),
    syncPins: () => void sheetPins.toggle(),
    erc: () => void ercPanel.toggle(),
    updatePcb: () => void updatePcb.toggle(),
    updateSch: () => void updateSch.toggle(),
    assignFootprints: () => void footprints.toggle(),
    fieldsTable: () => void fieldsTable.toggle(),
    decoupling: () => void decoupling.toggle(),
    pinPlanner: () => void pinPlanner?.toggle(),
    changeSymbols: () => void changeSymbols?.toggle(),
    variants: () => void variants.toggle(),
    setup: () => void setup.toggle(),
    pageSettings: () => void pageSettings.open(),
    find: () => void findPanel.toggle(),
    netNav: () => void netNav.toggle(),
    view: (button) => {
      const r = button.getBoundingClientRect();
      viewMenu.open({
        at: { x: r.left, y: r.bottom + 4 },
        label: "View",
        returnFocus: button,
        items: viewItems(shown),
        onChoose: (id) => view.toggle(id as keyof SheetView),
      });
    },
    plot: () => plotPanel.toggle(),
    netlist: () => netlistPanel.toggle(),
  };
  const editBar = new EditBar($("sch-draw"), $("sch-stage"), editActions);
  /** What a button of the bar opens, for a link: it opens, and one that is open stays. */
  const openFromBar = (id: string) => {
    const isOpen: Partial<Record<string, boolean>> = {
      annotate: annotatePanel.shown, syncPins: sheetPins.shown, erc: ercPanel.visible, updatePcb: updatePcb.shown, updateSch: updateSch.shown, assignFootprints: footprints.shown,
      fieldsTable: fieldsTable.shown, decoupling: decoupling.visible, pinPlanner: pinPlanner?.visible, changeSymbols: changeSymbols?.shown, variants: variants.shown, setup: setup.shown,
      find: findPanel.shown, netNav: netNav.shown, plot: plotPanel.shown, netlist: netlistPanel.shown,
    };
    if (!isOpen[id]) editActions[id as keyof EditActions](editBar.el.querySelector<HTMLButtonElement>(`[data-action="${id}"]`)!);
  };
  pressView();
  // Watching only (view-only.ts), or a version from the history on the canvas: the drawing and edit bars are off, and so
  // are the editing keys and pastes
  let watchOnly = false;
  let looking = false;
  const applyLocked = () => {
    $("sch-draw").inert = watchOnly || looking;
    void client.request("sharedcopper.schselect.v1.Configure", { editPoints: !watchOnly });
  };
  followViewOnly(session, (on) => {
    watchOnly = on;
    applyLocked();
  });
  const historyBody = opts.history.body("sch");
  const history = new HistoryPanel({
    subject: schematicSubject({
      client,
      session,
      pane,
      project: project.id,
      live: opened.sch,
      status: opts.status,
      focusMarkers(markers) {
        ringed = markers;
        drawOverlay();
      },
    }),
    session,
    stage: $("sch-canvas"),
    root: historyBody,
    doc: `sch:${project.id}`,
    user: opts.user,
    colorFor,
    status: opts.status,
    setReadOnly(on) {
      looking = on;
      applyLocked();
      contextMenu.menu.close();
      $("sch-canvas").classList.toggle("history-preview", on);
      for (const el of [$("sch-props"), $("sch-filters"), ...document.querySelectorAll<HTMLElement>(".sch-panel.sch-props")]) el.inert = on;
      void pane.look(on);
    },
    reveal: () => opts.history.reveal("sch"),
    copyUrl: (seq) => opts.history.copyUrl("sch", seq),
  });
  opts.history.add("sch", historyBody, history);
  if (!board) {
    // (With a board, its page folds the dock's sections and remembers which: collab/ui.ts)
    const id = "history-panel";
    const keep = (collapsed: boolean) => viewState.patch({ collapsed: { ...viewState.state.collapsed, [id]: collapsed } });
    const panels = new CollapsiblePanels([$(id)], (_id, collapsed) => {
      keep(collapsed);
      if (!collapsed) opts.history.load();
    });
    opts.history.opensWith((remember) => {
      panels.set(id, false);
      if (remember) keep(false);
    });
    const folded = viewState.state.collapsed?.[id] ?? true;
    panels.set(id, folded);
    if (!folded) opts.history.load();
  }
  // Ctrl+V: the browser's paste event carries the clipboard's text, or an image (no permission needed)
  document.addEventListener("paste", (e) => {
    if (!schematicKeys()) return;
    const t = e.target as HTMLElement | null;
    if (t && t.closest("input, textarea, [contenteditable], dialog")) return;
    e.preventDefault();
    if (session.locked) return;
    const image = imageIn(e.clipboardData?.files);
    const text = e.clipboardData?.getData("text/plain") ?? "";
    // (Shift held: Ctrl+Shift+V)
    if (!image && text && tools.shift) tools.pasteSpecial(text);
    else if (!image) void tools.paste(text);
    else if (!tools.moving) void tools.drawing.placeImage(image, tools.pointer, false);
  });
  // An image file dropped on the sheet goes where it's dropped
  const canvas = $("sch-canvas");
  canvas.addEventListener("dragover", (e) => {
    if (session.locked || !e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });
  canvas.addEventListener("drop", (e) => {
    if (session.locked || !e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    const image = imageIn(e.dataTransfer.files);
    const r = canvas.getBoundingClientRect();
    const at = pane.view.worldAt(e.clientX - r.left, e.clientY - r.top);
    if (!image) opts.status("Drop a PNG, JPEG, or BMP image on the sheet.");
    else if (at && !tools.moving) void tools.drawing.placeImage(image, at, true);
  });

  // The sheets change as sheets are added, pasted or removed (anyone's edits): the tree, the crumbs
  // and the sheet pins panel follow
  let sheetsSeq = session.serverSeq;
  session.onChange(() => {
    if (session.serverSeq === sheetsSeq) return;
    sheetsSeq = session.serverSeq;
    void client.request("sharedcopper.sch.v1.Sheets", {}).then(({ sheets }) => pane.updateSheets(sheets));
    void sheetPins.refresh();
    // (someone's edit may change a symbol's footprint, reference or value: CvPcb's list follows)
    void footprints.refresh();
    // (the Symbol Fields Table follows everyone's edits, as KiCad's dialog follows the schematic)
    void fieldsTable.refresh();
    // (an exclusion someone changed: the markers' state follows the document's exclusion set)
    void ercPanel.refresh();
    // (someone's variant change: the list follows, and a variant removed while shown falls back)
    void variants.refresh();
    // (someone's Schematic Setup change: the open page follows, unapplied changes kept on top)
    void setup.refresh();
    // (anyone's edit may add, rename or remove a net: the navigator follows)
    void netNav.refresh();
    void netChains.refresh();
  });

  // ERC's count on its button
  const countErc = () => {
    const { erc } = session;
    editBar.violations(erc ? erc.violations.filter((v) => !v.excluded).length : null, !!erc && erc.seq < session.serverSeq, !!erc?.auto);
  };
  session.onChange(countErc);
  countErc();

  // eeschema's selection filter (a click whose items it took flashes their boxes)
  const filterPanel = new SchematicFilterPanel(client, $("sch-filter"));
  await filterPanel.init();

  // eeschema's grid (what connects keeps to 50 mil, as KiCad's settings have it)
  const grid = saved.grid && SCH_GRIDS.some((g) => g === saved.grid) ? saved.grid : 50;
  let lastGrid: string | null = null;
  let gridNow = String(grid);
  const setGrid = (v: string) => {
    if (v !== gridNow) lastGrid = gridNow;
    gridNow = v;
    patch({ grid: Number(v) });
    void pane.setGrid(Number(v));
  };
  const gridChoice = new Segmented("Graphics grid for shapes, text boxes, tables, and images, in mils", SCH_GRIDS.map((g): [string, string] => [String(g), String(g)]), gridNow, setGrid);
  $("sch-grid").append(gridChoice.el);
  keyed(gridChoice.el, "sch.gridNext", { back: "sch.gridPrevious", at: $("sch-grid-title") });
  swapGrid = () => {
    if (!lastGrid) return;
    const to = lastGrid;
    gridChoice.set(to);
    setGrid(to);
    showChange("sch.gridNext");
  };
  await pane.setGrid(grid);
  tools.onRejected = (c) => filterPanel.flash(c);

  // Collaborators on the sheet shown: their cursors, selections and moves in progress
  // (on the canvas, not the stage: the stage also holds the sheet bar and the drawing tools above it)
  overlay = new Overlay($("sch-canvas"), pane.view, session, (p) => p.sheet === pane.current?.path);
  session.onChange(() => overlay?.draw());

  // ---- What the page shows (views.ts)
  /** Do keys (and pastes) go to the schematic now? */
  schematicKeys = () => views.active === "sch";
  views.onChange((byUser) => {
    // The schematic's viewer (and with it eeschema's selection filter) exists once it is shown
    if (views.shows("sch")) void filterPanel.refresh();
    // (Not a look at where the board would be)
    if (byUser && !views.boardless) patch({ mode: views.mode, beside: views.beside });
  });

  /** The keys that find and point out, which whoever can only view has too. True: it was one. */
  const lookKey = (e: KeyboardEvent): boolean => {
    if (keys.is(e, "sch.find")) findPanel.show();
    else if (keys.is(e, "sch.findNext")) {
      if (findPanel.find) void findPanel.next();
      else findPanel.show();
    } else if (keys.is(e, "sch.nextViolation") || keys.is(e, "sch.previousViolation")) void ercPanel.step(keys.is(e, "sch.nextViolation") ? 1 : -1);
    else if (keys.is(e, "sch.highlightLast")) void pane.highlightLast();
    else if (keys.is(e, "sch.gridLast")) swapGrid();
    else return false;
    return true;
  };

  // Keys for the schematic when it is the active canvas, before the board's own handlers
  window.addEventListener(
    "keydown",
    (e) => {
      if (!schematicKeys()) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest("input, textarea, select, [contenteditable], dialog, [role=tree], [role=radiogroup], .popup-menu, .plugin-panel"))) return;
      if (session.locked) {
        // (Nothing edits; the board's keys stay out too)
        e.stopImmediatePropagation();
        if (history.active && e.key === "Escape") void history.backToLive();
        else if (!(!history.active && lookKey(e)) && !pane.lookKey(e)) return;
        e.preventDefault();
        return;
      }
      // Ctrl+V: the browser's paste event follows (with the clipboard's text); the board's keys stay out
      if (keys.is(e, "sch.paste") || keys.is(e, "sch.pasteSpecial")) {
        e.stopImmediatePropagation();
        return;
      }
      if (lookKey(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (keys.is(e, "sch.importGraphics")) {
        e.preventDefault();
        e.stopImmediatePropagation();
        void importDialog.open();
        return;
      }
      // (eeschema's Edit Library Symbol)
      if (keys.is(e, "sch.openSymbol")) {
        e.preventDefault();
        e.stopImmediatePropagation();
        inspector?.openInLibrary();
        return;
      }
      if (keys.is(e, "sch.updatePcb")) {
        e.preventDefault();
        e.stopImmediatePropagation();
        void updatePcb.show();
        return;
      }
      if ((e.key === "Escape" && drawingBar?.leaveLasso()) || pane.key(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true,
  );

  // (Asked while the canvas still has the size its camera is for)
  const boardFitted = !!board?.stillFitted();
  views.set(opts.openMode ?? saved.mode ?? (board ? (matchMedia("(max-width: 900px)").matches ? "board" : "split") : "sch"), false, saved.beside);
  // (It was zoomed to fit the whole page: beside the schematic it has half of it)
  if (boardFitted && views.mode === "split") board!.view.fit();
  // A link to a sheet (?sheet=: its path, or its file for the first sheet that shows it) goes to it, else where this user was
  const linked = opts.openSheet && (pane.sheet(opts.openSheet) ?? pane.sheets.find((s) => s.file === opts.openSheet));
  if (linked) {
    if (!views.shows("sch")) views.set("sch");
    await pane.showSheet(linked.path);
  } else if (saved.sheet && pane.sheet(saved.sheet)) await pane.showSheet(saved.sheet, { remember: false });
  const vp = pane.current ? viewports[pane.current.path] : undefined;
  if (vp) await pane.setViewport(vp);
  else if (views.mode === "split" && views.shows("sch")) pane.fit(); // (the sheet too)
  restored = true;

  // Each sheet comes back at the viewport this user left it at
  const show = pane.showSheet.bind(pane);
  pane.showSheet = async (path, o = {}) => show(path, { ...o, viewport: o.viewport ?? viewports[path] });

  // ---- Cross-probing (eeschema <-> pcbnew, KiCad's defaults: on selection, centre and zoom, nets)
  let boardNets: Map<string, number> | null = null;
  let boardNetNames: Map<number, string> | null = null;
  const nets = async () => {
    if (!boardNets && board) {
      boardNets = await board.nets();
      boardNetNames = new Map([...boardNets].map(([n, c]) => [c, n]));
    }
    return boardNets ?? new Map<string, number>();
  };

  /** Bring @a boxes into view on the board, with @a room times their size around them. @a unlessShown: not when they all
   *  are already. */
  const focusBoard = async (boxes: [number, number, number, number][], room = 3, unlessShown = false) => {
    if (!board || !views.shows("board") || !boxes.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y, w, h] of boxes) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + w);
      y1 = Math.max(y1, y + h);
    }
    const r = $("stage").getBoundingClientRect();
    if (!r.width || !r.height) return;
    if (unlessShown) {
      const a = board.view.worldToCss(x0, y0);
      const b = board.view.worldToCss(x1, y1);
      // (Seen flipped, the corners swap sides)
      const inside = (p: { x: number; y: number } | null) => !!p && p.x >= 0 && p.y >= 0 && p.x <= r.width && p.y <= r.height;
      if (inside(a) && inside(b)) return;
    }
    const k = Math.max(Math.max((x1 - x0) / r.width, (y1 - y0) / r.height) * room, 2000);
    await board.view.setViewport((x0 + x1) / 2 - (r.width / 2) * k, (y0 + y1) / 2 - (r.height / 2) * k, k);
  };

  /** Schematic symbols picked: their footprints selected on the board (pcbnew's cross-probe). */
  const toBoard = async (refs: string[]) => {
    if (!board) return;
    toBoardDepth++;
    try {
      const kiids = (await Promise.all(refs.map((r) => board.footprintKiid(r)))).filter((k): k is string => !!k);
      if (!refs.length) {
        await board.select([]);
        return;
      }
      if (!kiids.length) {
        opts.status(`${refs.join(", ")}: no footprint on the board`);
        return;
      }
      await board.select(kiids);
      const infos = (await Promise.all(kiids.map((k) => board.info(k)))).filter((i): i is ItemInfo => !!i);
      await focusBoard(infos.map((i) => i.bbox));
    } finally {
      toBoardDepth--;
    }
  };

  const netToBoard = async (net: string, chain: LitNetChain | null) => {
    if (!board) return;
    toBoardDepth++;
    try {
      const codes = await nets();
      const lit = (chain ? chain.nets : [net]).map((n) => codes.get(n) ?? 0).filter((n) => n > 0);
      if (chain) await board.view.highlightNet(lit[0] ?? 0, { nets: lit, color: chain.color });
      else if (board.view.highlightedNet !== (lit[0] ?? 0) || board.view.highlightedChain) await board.view.highlightNet(lit[0] ?? 0);
    } finally {
      toBoardDepth--;
    }
  };

  board?.listen(
    (items) => {
      if (toBoardDepth) return;
      const refs = refsOf(items);
      if (!refs.length) return;
      void pane.probe(refs, views.shows("sch")).then((found) => {
        if (!found.length) opts.status(`${refs.join(", ")}: not on the schematic`);
      });
    },
    (code, chain) => {
      if (toBoardDepth) return;
      // (the board's chains are from its last update: the schematic may not have this one any more)
      void nets().then(async () => {
        if (chain && (await pane.highlightChain({ chain }, { quiet: true }))) return;
        await pane.highlightNet(code ? (boardNetNames?.get(code) ?? "") : "", true);
      }).then(() => netChains.render());
    },
  );

  void keepEdits(session);
  opts.status(`${project.title || project.name}: ${opened.sheets.length} sheet${opened.sheets.length === 1 ? "" : "s"} loaded in ${opened.loadMs.toFixed(0)} ms`);

  /** Show the sheet the first item is on and select the items there; the first item's position. */
  const showAndSelect = async (kiids: string[]) => {
    const { items } = await client.request("sharedcopper.schcollab.v1.List", {});
    const item = items.find((i) => i.kiid === kiids[0]);
    if (!item) throw new Error(`no item ${kiids[0]}`);
    const sheet = pane.sheets.find((s) => s.file === item.parent);
    if (sheet) await pane.showSheet(sheet.path);
    // Zoomed in on the item (1 mil a pixel), as a user editing it would be: eeschema's moves snap
    // to connection points within a range in pixels, which at a whole-sheet zoom covers 100 mil
    await pane.setViewport({ cx: item.x, cy: item.y, nmPerCssPixel: 25400 });
    await tools.select(kiids);
    return { x: item.x, y: item.y };
  };

  // Hooks for the headless tests (app/test/project.mjs, sch-collab.mjs)
  const api = {
    pane,
    project,
    overlay,
    /** The schematic's collaboration session (sch:<project id>). */
    session,
    /** Every sheet file as this page's core saves it now. */
    save: () => client.request("sharedcopper.schcollab.v1.Save", {}).then((r) => r.files),
    /** An item's state and sheet file in this page's core ({state: null} when absent). */
    stateOf: (kiid: string) => client.request("sharedcopper.schcollab.v1.StateOf", { kiid }),
    /** The schematic's items, sorted by sheet file and KIID. */
    items: (file?: string) => client.request("sharedcopper.schcollab.v1.List", { file }).then((r) => r.items),
    /** eeschema's tools (selection, M/G moves, R, X/Y, Delete, the drawing tools) on this page, and its selection filter. */
    tools,
    /** eeschema's drawing tools on this page (drawing.ts): setTool, click, key, and the label dialog. */
    drawing: tools.drawing,
    contextMenu,
    /** eeschema's symbol chooser and the symbol libraries' index. */
    chooser,
    symbols,
    /** The page's libraries (the project's, the user's): `version` moves when they change. */
    libraries,
    /** The Properties panel of the selected item. */
    inspector,
    /** eeschema's Annotate dialog and Sync Sheet Pins dialog, as the dock's panels. */
    annotatePanel,
    sheetPins,
    /** eeschema's ERC panel. */
    ercPanel,
    /** pcbnew's Update PCB from Schematic and eeschema's Update Schematic from PCB. */
    updatePcb,
    manageLibraries,
    /** Place Design Block's dialog. */
    blockChooser,
    updateSch,
    /** eeschema's Assign Footprints (CvPcb). */
    footprints,
    /** eeschema's Symbol Fields Table and BOM export. */
    fieldsTable,
    /** The placement links on the schematic and their pick tool. */
    decoupling,
    /** The pin planner. */
    pinPlanner,
    /** eeschema's Update Symbols from Library / Change Symbols, and the design variants. */
    changeSymbols,
    compareSymbol,
    variants,
    /** eeschema's Schematic Setup. */
    setup,
    /** The sheets as the core lists them now. */
    coreSheets: () => client.request("sharedcopper.sch.v1.Sheets", {}).then((r) => r.sheets),
    /** Select by KIID (the item's sheet shown, zoomed in on it); its position. */
    showAndSelect,
    drawState: () => client.request("sharedcopper.schdraw.v1.Configure", {}),
    filterPanel,
    /**
     * Edits by KIID as a user makes them: the item's sheet shown, the item selected with eeschema's
     * selection tool, then eeschema's Move (or Drag, wires following) by (dx, dy) nm, or Delete.
     */
    move: async (kiids: string[], dx: number, dy: number, drag = false) => {
      const at = await showAndSelect(kiids);
      tools.beginMove(drag ? "drag" : "move", at, "drag");
      tools.dragMove({ x: at.x + dx / 2, y: at.y + dy / 2 });
      tools.dragMove({ x: at.x + dx, y: at.y + dy });
      await tools.dragEnd({ x: at.x + dx, y: at.y + dy });
      return { ok: true, ops: session.lastOps };
    },
    remove: async (kiids: string[]) => {
      const at = await showAndSelect(kiids);
      return tools.edit(() => client.request("sharedcopper.schedit.v1.Delete", { x: at.x, y: at.y }));
    },
    /** What a long press at (x, y) nm would offer (eeschema's clarification candidates). */
    probeDisambiguate: (x: number, y: number) => client.request("sharedcopper.schselect.v1.Disambiguate", { x, y, mods: 0 }),
    /** What M at (x, y) nm with nothing selected would do: move (cancelled at once) or ask (`pending`). */
    probeMove: async (x: number, y: number) => {
      await client.request("sharedcopper.schselect.v1.Cancel", {});
      const r = await client.request("sharedcopper.schedit.v1.MoveBegin", { kind: "move", x, y });
      if (r.ok) await client.request("sharedcopper.schedit.v1.MoveCancel", {});
      return r;
    },
    rotate: async (kiids: string[], clockwise = false) => {
      const at = await showAndSelect(kiids);
      return tools.edit(() => client.request("sharedcopper.schedit.v1.Rotate", { clockwise, x: at.x, y: at.y }));
    },
    setProps: (kiid: string, values: Record<string, string | number | boolean>) =>
      session.edit(() => client.request("sharedcopper.schedit.v1.SetProps", { kiid, values })),
    /** A symbol's or sheet's field (as the Properties panel sets it). */
    setField: (kiid: string, field: { name: string; text?: string; visible?: boolean }) =>
      session.edit(() => client.request("sharedcopper.schedit.v1.SetField", { kiid, field })),
    /** eeschema's Annotate with the dialog's options (one edit). */
    annotate: (options: Partial<SchAnnotateOptions>) => session.edit(() => client.request("sharedcopper.schannotate.v1.Annotate", options)),
    undo: () => session.undo(),
    redo: () => session.redo(),
    /** Make the first net chain that can be made, under a name. */
    createNetChain: async (name: string) => {
      const p = (await client.request("sharedcopper.schchains.v1.List", {})).potentials[0];
      if (!p) return { ok: false, ops: [], error: "no potential net chain" };
      return session.edit(() => client.request("sharedcopper.schchains.v1.Create", { name, from: p.from, to: p.to }));
    },
    /** eeschema's Find and Replace and net navigator. */
    findPanel,
    netNav,
    netChains,
    /** eeschema's Plot and Export Netlist (the server's kicad-cli jobs). */
    plotPanel,
    netlistPanel,
    pageSettings,
    history,
    /** The board's copy of the project file's shared pieces (net classes, text variables). */
    boardPieces: () => client.request("sharedcopper.boardsetup.v1.Get", {}).then((r) => ({ ...r, pieces: r.pages })),
    viewState,
    openFromBar,
    setMode: (mode: ViewMode, byUser = true) => views.set(mode, byUser),
    mode: () => views.mode,
    sheets: () => pane.sheets,
    current: () => pane.current,
    showSheet: (path: string) => pane.showSheet(path),
    hitTest: (x: number, y: number) => pane.hitTest({ x, y }),
    describe: describeHit,
    probe: (refs: string[]) => pane.probe(refs, true),
    findSymbols: (refs: string[]) => client.request("sharedcopper.sch.v1.FindSymbols", { refs }).then((r) => r.symbols),
    netSheets: (net: string) => client.request("sharedcopper.sch.v1.NetSheets", { net }).then((r) => r.sheets),
    /** CSS point (page coordinates) where a schematic point (nm) is drawn now. */
    toClient(x: number, y: number) {
      const p = pane.view.worldToCss(x, y);
      const r = $("sch-canvas").getBoundingClientRect();
      return p ? { x: r.left + p.x, y: r.top + p.y } : null;
    },
    snapshot: () => client.request("sharedcopper.viewer.v1.Snapshot", { surface: "sch" }),
  };
  Object.assign((window as unknown as { sharedcopper: object }).sharedcopper ?? {}, { project: api });
  return api;
}
