// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The schematic canvas of a project page: eeschema's SCH_VIEW + SCH_PAINTER drawing one sheet at a
// time in the core Worker (the "sch" surface, core-harness/src/sch_viewer.h), with eeschema's sheet
// navigation around it: the hierarchy tree (the Sheets panel), breadcrumbs, Enter Sheet (double
// click a sheet symbol), Leave Sheet (Alt+Backspace), Previous/Next Sheet (Page Up/Down), Back and
// Forward (Alt+Left/Right). With editing on (enableEditing(), the schematic's collaboration session),
// eeschema's selection, move, edit and drawing tools take the pointer and keys (tools.ts); a click also shows
// what is there (a net item highlights its net), and the page wires that to the board for
// cross-probing (project.ts).

import { ArrowKeys } from "../arrows";
import type { CoreClient } from "../client";
import type { CollabSession } from "../collab/session";
import { pressControl } from "../keys/controls";
import { keys } from "../keys/keys";
import type { CanvasColors, CanvasTheme, Renderer, SchDrawResult, SchDrawToolName, SchHit, SchNetChainRef, SchSelectionResult, SheetInfo, SymbolPlace } from "../protocol";
import { BoardView, type RendererInfo, type ToolHandler, type Viewport } from "../view";
import { ToolPointer } from "../pointers/pointer";
import { schematicPointer } from "../pointers/when";
import type { ThemeController } from "../theme";
import { forSelection, inHand, TouchBar } from "../touch-bar";
import { SchematicTools } from "./tools";
import { tapText } from "../fingers";

type Point = { x: number; y: number };

/** The net chain that is highlighted: one of the schematic's, or ("" for a name) one that could be made. */
export interface LitNetChain {
  name: string;
  ref: SchNetChainRef;
  nets: string[];
  color?: string;
}

export interface SchematicPaneEvents {
  /** The user picked a symbol (by its reference, unit letter left out), or nothing ([]). */
  onSymbols?(refs: string[]): void;
  /** The net highlight changed on the schematic ("" cleared), or a net chain's did: all of its nets. */
  onNet?(net: string, chain: LitNetChain | null): void;
  /** Another sheet is shown. `quiet`: for an item on it, which the status bar is about. */
  onSheet?(sheet: SheetInfo, quiet?: boolean): void;
  /** The view moved (a frame landed): the page saves the sheet's viewport. */
  onViewChange?(): void;
  /** eeschema's selection changed (editing on). */
  onSelection?(r: SchSelectionResult): void;
  /** The pointer moved over the canvas (world nm). */
  onPointer?(world: { x: number; y: number }): void;
  /** A move or drag in progress (to null: over). */
  onMoving?(from: { x: number; y: number }, to: { x: number; y: number } | null): void;
  /** The drawing tools' state (the active tool, a line or label in progress). */
  onDrawState?(s: SchDrawResult): void;
  /** Properties… was asked for (E, a double click). */
  onProperties?(): void;
  /** What follows the pointer, or no longer does. */
  onHold?(): void;
  /** D: the datasheet. */
  onDatasheet?(): void;
  /** U, V, F: a field of the selected symbol. */
  onField?(name: string): void;
  /** A right click, on what is selected now. */
  onMenu?(world: Point, css: Point): void;
  onRenderer?(info: RendererInfo): void;
  status?(text: string): void;
  /** What is under the pointer, for the status bar ("" when nothing). */
  describe?(text: string): void;
  /** Go to the next (1) or previous (-1) item on the highlighted net. */
  onNetStep?(by: 1 | -1): void;
  /** The hierarchy navigator's Rename and Edit Page Number on a sub-sheet (one edit each). */
  onSheetEdit?(path: string, change: { name?: string; page?: string }): Promise<{ ok: boolean; error?: string }>;
}

/** One line about a hit, for the status bar. */
export function describeHit(hit: SchHit | null) {
  if (!hit) return "";
  const parts: string[] = [];
  if (hit.symbol && !hit.symbol.power) parts.push(`${hit.symbol.ref} ${hit.symbol.value}`.trim());
  if (hit.pin) parts.push(`pin ${hit.pin.number}${hit.pin.name && hit.pin.name !== "~" ? ` (${hit.pin.name})` : ""}`);
  else if (hit.sheet) parts.push(`sheet ${hit.sheet.name}`);
  else if (hit.text && !hit.symbol) parts.push(`${hit.type} ${hit.text}`);
  else if (!hit.symbol && hit.type) parts.push(hit.type);
  if (hit.net) parts.push(`net ${hit.net}`);
  return parts.join(" · ");
}

/** eeschema's grids, in mils. */
export const SCH_GRIDS = [100, 50, 25, 10] as const;
const MIL = 25400;
/** The tools that draw on the grid that was chosen; what the others make connects, so it keeps to 50 mil. */
const ON_CHOSEN_GRID: readonly SchDrawToolName[] = ["lines", "rectangle", "circle", "arc", "bezier", "ellipse", "ellipseArc", "textBox", "text", "table", "image"];

export class SchematicPane {
  view!: BoardView;
  sheets: SheetInfo[] = [];
  current: SheetInfo | null = null;
  /** The highlighted net ("" none). */
  net = "";
  /** The net chain it is in (""), and the one that is highlighted instead of a net. */
  netChain = "";
  chain: LitNetChain | null = null;
  /** What was highlighted last, the latest first. */
  private lit: ({ net: string } | { chain: SchNetChainRef })[] = [];
  /** The symbols drawn selected (UUIDs on the sheet shown) and the last thing clicked. */
  selected: string[] = [];
  picked: SchHit | null = null;
  /** A version from the history (or changes it would make) is on the canvas: nothing edits, a click only looks. */
  private looking = false;
  /** The live sheets, while a version's are shown. */
  private live: SheetInfo[] | null = null;
  /** How many changes each sheet has (by file), while the history shows some. */
  private marks: Map<string, number> | null = null;
  private editTool: ToolHandler | null = null;
  private history: string[] = [];
  private future: string[] = [];
  /** eeschema's tools (set by enableEditing()). */
  tools: SchematicTools | null = null;
  private arrows: ArrowKeys | null = null;
  /** The grid for shapes and images, nm. */
  private grid = 50 * MIL;
  pointer: ToolPointer | null = null;
  private hoverTimer: ReturnType<typeof setTimeout> | null = null;
  private hoverAt: Point | null = null;
  private readonly crumbs: HTMLElement;
  private readonly tree: HTMLElement;
  private readonly info: HTMLElement;
  private readonly upButton: HTMLButtonElement;

  constructor(
    private readonly client: CoreClient,
    private readonly canvasHost: HTMLElement,
    els: { crumbs: HTMLElement; tree: HTMLElement; info: HTMLElement; up: HTMLButtonElement },
    private readonly events: SchematicPaneEvents,
    /** Whether the board can take a cross-probe ("Show on board" in the item card). */
    private readonly hasBoard: boolean,
  ) {
    this.crumbs = els.crumbs;
    this.tree = els.tree;
    this.info = els.info;
    this.upButton = els.up;
    this.upButton.addEventListener("click", () => void this.leaveSheet());
    this.tree.addEventListener("keydown", (e) => this.treeKey(e));
  }

  /** Draw the Worker's open schematic (sharedcopper.sch.v1.Open) on this pane's canvas. */
  async attach(sheets: SheetInfo[], renderer: Renderer, theme?: CanvasTheme | CanvasColors) {
    this.sheets = sheets;
    this.view = await BoardView.attach(
      this.client,
      this.canvasHost,
      0,
      {
        onViewChange: () => this.events.onViewChange?.(),
        onRenderer: (info) => this.events.onRenderer?.(info),
        onCursor: (p) => {
          if (!p) this.events.describe?.("");
        },
      },
      renderer,
      "sch",
      theme,
    );
    this.view.tool = this.tool();
    this.arrows = new ArrowKeys({
      view: this.view,
      grid: () => {
        const { tools } = this;
        const tool = tools?.drawing.state.tool ?? "";
        const g = tool ? (ON_CHOSEN_GRID.includes(tool) ? this.grid : 50 * MIL) : (tools?.selectionGrid ?? this.grid);
        return [g, g];
      },
      mode: () => {
        const { tools } = this;
        if (!tools || this.live || tools.session.locked) return "pan";
        if (tools.picker || tools.drawing.active || tools.moving) return "pointer";
        return tools.selection.length ? "nudge" : "pan";
      },
      selection: {
        take: async (at) => !!(await this.tools?.nudged.take(at)),
        to: (at) => this.tools?.nudged.to(at),
        drop: async () => this.tools?.nudged.drop(),
        cancel: async () => this.tools?.nudged.cancel(),
      },
    });
    this.current = sheets[0] ?? null;
    this.renderTree();
    this.renderCrumbs();
    this.renderInfo();
  }

  setRenderer(r: Renderer) {
    return this.view.setRenderer(r);
  }

  /** Edit through @a session: eeschema's tools take the pointer and the keys. */
  enableEditing(session: CollabSession, host: HTMLElement, themes: ThemeController) {
    const tools = new SchematicTools(this.client, this.view, session, host, {
      onSelection: (r) => {
        // What was clicked before isn't what is selected now (a shape just drawn, say). A click comes after this.
        const changed = r.selection.join() !== this.selected.join();
        this.selected = r.selection;
        if (changed) {
          this.picked = null;
          this.renderInfo();
        }
        this.events.onSelection?.(r);
        this.pointer?.refresh();
      },
      onClick: (_world, css) => void this.click(css, false),
      onEnterSheet: (path) => void (this.sheet(path) && this.showSheet(path)),
      onMessage: (text) => this.events.status?.(text),
      onPointer: (w) => this.events.onPointer?.(w),
      onMoving: (from, to) => this.events.onMoving?.(from, to),
      onDrawState: (s) => {
        this.pointer?.refresh();
        this.events.onDrawState?.(s);
      },
      onHold: () => {
        this.pointer?.refresh();
        this.events.onHold?.();
      },
      onProperties: () => this.events.onProperties?.(),
      onDatasheet: () => this.events.onDatasheet?.(),
      onField: (name) => this.events.onField?.(name),
      onMenu: (world, css) => this.events.onMenu?.(world, css),
    });
    this.tools = tools;
    this.pointer = new ToolPointer(this.canvasHost, themes, "schematic", (mods) =>
      schematicPointer({
        mods,
        box: tools.box,
        holding: tools.holding,
        draw: tools.drawing.state.tool,
        placing: tools.drawing.state.placing,
        handle: tools.handle,
        picking: !!tools.picker,
        deleting: tools.deleting,
        panning: this.view.panning,
      }),
    );
    this.view.onPanning = () => this.pointer?.refresh();
    const touchBar = new TouchBar(this.canvasHost, () => {
      if (session.locked || tools.picker || tools.drawing.active) return null;
      // (The drawing tools' card has Cancel)
      if (tools.moving?.kind === "key") return inHand("sch", ["rotateCcw", "mirrorH", "mirrorV"]);
      if (!tools.selection.length) return null;
      return forSelection("sch", ["rotateCcw", "mirrorH", "mirrorV"], () => this.events.onMenu?.(tools.pointer, this.view.lowerMiddle()));
    });
    this.pointer.onRefresh = () => touchBar.refresh();
    const viewer = this.tool();
    this.view.tool = this.editTool = {
      press: (w, c, e) => tools.press(w, c, e),
      dragStart: (w, e, held) => tools.dragStart(w, e, held),
      touchDrag: () => tools.touchDrag(),
      dragCancel: () => tools.dragCancel(),
      dragMove: (w) => tools.dragMove(w),
      dragEnd: (w) => tools.dragEnd(w),
      boxMove: (f, t) => tools.boxMove(f, t),
      boxEnd: (f, t) => tools.boxEnd(f, t),
      click: (w, c, e) => tools.click(w, c, e),
      pressEnded: () => tools.pressEnded(),
      doubleClick: (w, e) => tools.doubleClick(w, e),
      contextMenu: (w, c) => tools.contextMenu(w, c),
      hover: (w, e) => {
        tools.hover(w, e);
        viewer.hover?.(w, e);
      },
    };
    return tools;
  }

  sheet(path: string) {
    return this.sheets.find((s) => s.path === path) ?? null;
  }

  /** The live sheet that is shown; null in a version when it's gone since. */
  get liveSheet() {
    const { current } = this;
    return !current || !this.live ? current : (this.live.find((s) => s.path === current.path) ?? null);
  }

  /** The history has the canvas (@a on), or the live schematic's tools have it again. */
  async look(on: boolean) {
    this.looking = on;
    this.picked = null;
    if (on) {
      // (What was being drawn or moved, then the selection)
      for (let i = 0; i < 3 && this.tools && !(await this.tools.cancel()); i++) await this.tools.cancelMove();
      await this.tools?.select([]);
    }
    if (this.looking !== on) return;
    this.view.tool = on ? this.tool() : this.editTool;
    if (!on) await this.tools?.refresh();
    this.renderInfo();
    this.pointer?.refresh();
  }

  /**
   * Show a version of the schematic (@a which: its handle in the core, @a sheets: its sheets), or the live one again
   * (0, null): on the same sheet, or on the nearest one above it that is there.
   */
  async showVersion(which: number, sheets: SheetInfo[] | null) {
    const live = this.live ?? this.sheets;
    const at = this.current ? this.lineage(this.current.path).map((s) => s.path) : [];
    await this.view.showBoard(which);
    this.live = sheets ? live : null;
    this.sheets = sheets ?? live;
    this.selected = [];
    this.picked = null;
    const path = at.findLast((p) => this.sheet(p)) ?? this.sheets[0]?.path;
    if (path && path !== this.current?.path) {
      this.current = null;
      await this.showSheet(path, { remember: false });
      return;
    }
    this.current = path ? this.sheet(path) : null;
    this.renderTree();
    this.renderCrumbs();
    this.renderInfo();
  }

  /** Say in the Sheets panel how many changes each sheet has (by file); null: no longer. */
  setMarks(marks: Map<string, number> | null) {
    if (!marks && !this.marks) return;
    this.marks = marks;
    this.renderTree();
  }

  /**
   * The hierarchy changed (a sheet added, pasted or removed, by anyone): the tree and the crumbs
   * again; a sheet shown that went leaves for its parent, or the root.
   */
  async updateSheets(sheets: SheetInfo[]) {
    const same = sheets.length === this.sheets.length && sheets.every((s, i) => JSON.stringify(s) === JSON.stringify(this.sheets[i]));
    if (this.live) {
      this.live = sheets;
      return;
    }
    if (same) return;
    this.sheets = sheets;
    const now = this.current ? this.sheet(this.current.path) : null;
    if (this.current && !now) {
      const parent = this.current.parent && this.sheet(this.current.parent) ? this.current.parent : sheets[0]?.path;
      this.current = null;
      if (parent) await this.showSheet(parent, { remember: false });
      return;
    }
    if (now) this.current = now;
    this.renderTree();
    this.renderCrumbs();
  }

  /** The sheet's path from the root: the root first. */
  lineage(path: string) {
    const out: SheetInfo[] = [];
    for (let s = this.sheet(path); s; s = s.parent ? this.sheet(s.parent) : null) out.unshift(s);
    return out;
  }

  sheetLabel(s: SheetInfo) {
    return s.depth === 0 ? "Root" : s.name || s.file;
  }

  /**
   * Show a sheet (zoomed to fit, or at @a viewport): eeschema's Enter/Leave Sheet and the hierarchy
   * navigator. @a remember: Back (Alt+Left) returns to the sheet shown before.
   */
  async showSheet(path: string, opts: { viewport?: Viewport; remember?: boolean; quiet?: boolean } = {}) {
    if (!this.sheet(path)) throw new Error(`no sheet ${path}`);
    const from = this.current?.path;
    if (path !== from) {
      if (!this.looking) await this.tools?.cancelMove();
      this.view.trail.forget();
      const { sheet } = await this.client.request("sharedcopper.sch.v1.ShowSheet", { path });
      if (from && opts.remember !== false) {
        this.history.push(from);
        this.future = [];
      }
      this.current = sheet;
      this.selected = [];
      this.picked = null;
      this.renderTree();
      this.renderCrumbs();
      this.renderInfo();
      this.events.onSheet?.(sheet, opts.quiet);
      // eeschema clears the selection on another sheet
      if (!this.looking) await this.tools?.refresh();
    }
    if (opts.viewport) await this.setViewport(opts.viewport);
  }

  async setViewport(vp: Viewport) {
    await this.view.showViewport(vp);
  }

  async setGrid(mils: number) {
    this.grid = mils * MIL;
    await this.client.request("sharedcopper.sch.v1.SetGrid", { size: this.grid });
  }

  /** The view's centre (nm) and zoom, as the view state keeps it. */
  viewport(): Viewport | null {
    return this.view?.viewport() ?? null;
  }

  async leaveSheet() {
    const parent = this.current?.parent;
    if (parent) await this.showSheet(parent);
  }

  /** Page Up / Page Down: the previous or next sheet in page order (eeschema's navigate actions). */
  async stepSheet(delta: number) {
    const i = this.sheets.findIndex((s) => s.path === this.current?.path);
    const next = this.sheets[i + delta];
    if (next) await this.showSheet(next.path);
  }

  async back() {
    const path = this.history.pop();
    if (!path || !this.current) return;
    this.future.push(this.current.path);
    await this.showSheet(path, { remember: false });
  }

  async forward() {
    const path = this.future.pop();
    if (!path || !this.current) return;
    this.history.push(this.current.path);
    await this.showSheet(path, { remember: false });
  }

  private remember(it: (typeof this.lit)[number]) {
    const same = JSON.stringify(it);
    this.lit = [it, ...this.lit.filter((l) => JSON.stringify(l) !== same)].slice(0, 2);
  }

  /** The net or chain highlighted last again, or the one before while it is highlighted (as the board's). */
  async highlightLast() {
    const [last, before] = this.lit;
    const it = this.net || this.chain ? before : last;
    if (!it) return;
    if ("net" in it) await this.highlightNet(it.net);
    else await this.highlightChain(it.chain);
  }

  /** Highlight a net by name ("" clears), as eeschema's highlight; @a quiet: no onNet (a cross-probe). */
  async highlightNet(net: string, quiet = false) {
    if (net) this.remember({ net });
    this.net = net;
    this.chain = null;
    const { chain } = await this.client.request("sharedcopper.sch.v1.HighlightNet", { net });
    if (this.net === net) this.netChain = chain;
    this.renderInfo();
    if (!quiet) this.events.onNet?.(net, null);
  }

  /** Highlight a net chain, or one that could be made, instead of a net; `go`: show an end if none is in sight. */
  async highlightChain(ref: SchNetChainRef, { quiet = false, go = false } = {}): Promise<boolean> {
    const r = await this.client.request("sharedcopper.sch.v1.HighlightChain", ref);
    if (!r.ok) return false;
    this.remember({ chain: ref });
    this.net = this.netChain = "";
    this.chain = { name: "chain" in ref ? ref.chain : "", ref, nets: r.nets, color: r.color };
    this.renderInfo();
    if (!quiet) this.events.onNet?.("", this.chain);
    if (go && r.ends.length && !r.ends.some((e) => e.sheet === this.current?.path)) await this.showSheet(r.ends[0].sheet);
    return true;
  }

  /** Light up @a net while the pointer is on it ("": what is highlighted, again). */
  async lightNet(net: string) {
    if (!net && this.chain) await this.client.request("sharedcopper.sch.v1.HighlightChain", this.chain.ref);
    else await this.client.request("sharedcopper.sch.v1.HighlightNet", { net: net || this.net });
  }

  /** Select these items (UUIDs on the sheet shown) with eeschema's selection tool. */
  async select(uuids: string[]) {
    this.selected = uuids;
    await this.client.request("sharedcopper.sch.v1.Select", { uuids });
    if (!this.looking) await this.tools?.refresh();
  }

  /**
   * Cross-probe from the board: show the symbols with these references, as eeschema does for a
   * footprint selected in pcbnew (the first sheet that has one, its units there selected, centred and
   * zoomed to them). Returns what was found.
   */
  async probe(refs: string[], focus: boolean): Promise<SymbolPlace[]> {
    if (!refs.length) {
      await this.select([]);
      return [];
    }
    const { symbols } = await this.client.request("sharedcopper.sch.v1.FindSymbols", { refs });
    if (!symbols.length) return symbols;
    const onCurrent = symbols.filter((s) => s.path === this.current?.path);
    const here = onCurrent.length ? onCurrent : symbols.filter((s) => s.path === symbols[0].path);
    await this.showSheet(here[0].path, { quiet: true });
    await this.select(here.map((s) => s.uuid));
    this.picked = null;
    this.renderInfo(here);
    if (focus) await this.focus(here.map((s) => s.bbox));
    return symbols;
  }

  /** A marker's place: its sheet, with the marker in the middle, at the zoom there was if that is close enough to read. */
  async goToPoint({ sheet, x, y }: { sheet?: string; x: number; y: number }) {
    const zoom = this.viewport()?.nmPerCssPixel;
    if (sheet && this.sheet(sheet) && this.current?.path !== sheet) await this.showSheet(sheet, { quiet: true });
    await this.focus([[x, y, 0, 0]], zoom);
  }

  /** Centre and zoom on boxes (nm), as eeschema's cross-probe zoom: they fill about a third of the view, but for small
   *  ones, which keep something around them. @a zoom (nm per CSS pixel): stay at it if they can be read there (going from one item to the next). */
  async focus(boxes: [number, number, number, number][], zoom = 0) {
    if (!boxes.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y, w, h] of boxes) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + w);
      y1 = Math.max(y1, y + h);
    }
    const r = this.canvasHost.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const page = this.current?.pageMils ?? [11000, 8500];
    const fit = Math.max((page[0] * 25400) / r.width, (page[1] * 25400) / r.height);
    const want = Math.max((x1 - x0) / r.width, (y1 - y0) / r.height) * 3;
    const nmPerCssPixel = zoom && zoom >= want / 2.5 && zoom <= 60000 ? zoom : Math.min(fit, Math.max(want, 20000));
    await this.setViewport({ cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, nmPerCssPixel });
  }

  fit() {
    this.view.fit();
  }

  private tool(): ToolHandler {
    return {
      // A left drag pans, as the board's viewer does without a tool
      press: async () => false,
      touchDrag: () => "pan",
      dragMove: () => {},
      dragEnd: () => {},
      click: (_world, css) => void this.click(css),
      doubleClick: (_world, e) => {
        const r = this.canvasHost.getBoundingClientRect();
        void this.doubleClick({ x: e.clientX - r.left, y: e.clientY - r.top });
      },
      hover: (_world, e) => {
        const r = this.canvasHost.getBoundingClientRect();
        this.hoverAt = { x: e.clientX - r.left, y: e.clientY - r.top };
        if (this.hoverTimer) return;
        this.hoverTimer = setTimeout(() => {
          this.hoverTimer = null;
          const at = this.hoverAt;
          if (at) void this.hitTest(at).then((hit) => this.events.describe?.(describeHit(hit)));
        }, 120);
      },
    };
  }

  async hitTest(css: Point) {
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const { item } = await this.client.request("sharedcopper.sch.v1.HitTest", { x: css.x * dpr, y: css.y * dpr });
    return item && (item.type || item.net) ? item : null;
  }

  /**
   * A click: what is there is shown (a symbol, its pin or field: the symbol); an item on a net
   * highlights the net, a click on nothing clears it (eeschema's highlight, with cross-probing on).
   * Without editing, the symbol is also selected; with it, eeschema's selection tool has selected.
   */
  async click(css: Point, select = true) {
    this.hoverAt = css;
    const hit = await this.hitTest(css);
    this.picked = hit;
    const symbol = hit?.symbol && !hit.symbol.power ? hit.symbol : null;
    if (select) await this.select(symbol ? [symbol.uuid] : []);
    const net = hit?.net ?? "";
    if (net !== this.net || this.chain) await this.highlightNet(net);
    this.renderInfo();
    this.events.describe?.(describeHit(hit));
    // (A version's R5 may be another part than the board's)
    if (!this.live) this.events.onSymbols?.(symbol ? [symbol.reference] : []);
  }

  private async doubleClick(css: Point) {
    const hit = await this.hitTest(css);
    if (hit?.sheet && this.sheet(hit.sheet.path)) await this.showSheet(hit.sheet.path);
  }

  /** Keys while the schematic is the active canvas; true if taken. */
  key(e: KeyboardEvent): boolean {
    if (this.tools?.key(e)) return true;
    if (e.key === "Escape" && (this.tools?.selection.length || this.tools?.group)) {
      void this.tools.cancel();
      this.picked = null;
      this.renderInfo();
      this.events.onSymbols?.([]);
      return true;
    }
    return this.lookKey(e);
  }

  /** The keys that change nothing: from sheet to sheet, the whole sheet, and Escape for what is highlighted. */
  lookKey(e: KeyboardEvent): boolean {
    if (keys.is(e, "sch.leaveSheet")) void this.leaveSheet();
    else if (keys.is(e, "sch.previousSheet")) void this.stepSheet(-1);
    else if (keys.is(e, "sch.nextSheet")) void this.stepSheet(1);
    else if (keys.is(e, "sch.back")) void this.back();
    else if (keys.is(e, "sch.forward")) void this.forward();
    else if (keys.is(e, "view.fit")) this.fit();
    else if (this.view.trail.key(e)) return true;
    // (with the focus on a button, Tab goes on through the page)
    else if (this.net && e.target === document.body && (keys.is(e, "sch.nextNetItem") || keys.is(e, "sch.previousNetItem"))) this.events.onNetStep?.(e.shiftKey ? -1 : 1);
    else if (e.key === "Escape" && (this.net || this.chain || this.selected.length)) {
      void this.select([]);
      void this.highlightNet("");
      this.picked = null;
      this.renderInfo();
      this.events.onSymbols?.([]);
    } else return !!this.arrows?.key(e) || pressControl(e, "sch");
    return true;
  }

  // ---- The Sheets panel (eeschema's hierarchy navigator), breadcrumbs, the item card

  private renderTree() {
    const items = this.sheets.map((s) => {
      const row = document.createElement("div");
      row.className = "sheet-item";
      row.setAttribute("role", "treeitem");
      row.setAttribute("aria-level", String(s.depth + 1));
      row.setAttribute("aria-selected", String(s.path === this.current?.path));
      row.dataset.path = s.path;
      row.tabIndex = s.path === this.current?.path ? 0 : -1;
      row.style.paddingLeft = `${6 + s.depth * 14}px`;
      const name = Object.assign(document.createElement("span"), { className: "sheet-name", textContent: this.sheetLabel(s) });
      const page = Object.assign(document.createElement("span"), { className: "sheet-page", textContent: s.page });
      page.setAttribute("aria-label", `page ${s.page}`);
      row.append(page, name);
      const changes = this.marks?.get(s.file);
      if (changes) {
        const mark = Object.assign(document.createElement("span"), { className: "sheet-marks", textContent: String(changes) });
        mark.setAttribute("aria-label", changes === 1 ? "1 change" : `${changes} changes`);
        row.append(mark);
      }
      row.addEventListener("click", () => void this.showSheet(s.path));
      return row;
    });
    this.tree.replaceChildren(...items);
  }

  private treeKey(e: KeyboardEvent) {
    const rows = [...this.tree.querySelectorAll<HTMLElement>("[role=treeitem]")];
    const i = rows.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (e.key === "ArrowDown") next = Math.min(rows.length - 1, i + 1);
    else if (e.key === "ArrowUp") next = Math.max(0, i - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = rows.length - 1;
    else if ((e.key === "Enter" || e.key === " ") && i >= 0) {
      e.preventDefault();
      void this.showSheet(rows[i].dataset.path!);
      return;
    } else if (e.key === "ArrowLeft" && i >= 0) {
      // To the parent, as a tree's left arrow does
      const parent = this.sheet(rows[i].dataset.path!)?.parent;
      next = parent ? rows.findIndex((r) => r.dataset.path === parent) : -1;
    } else return;
    e.preventDefault();
    e.stopPropagation();
    if (next < 0) return;
    for (const r of rows) r.tabIndex = -1;
    rows[next].tabIndex = 0;
    rows[next].focus();
  }

  private renderCrumbs() {
    const path = this.current ? this.lineage(this.current.path) : [];
    const parts: HTMLElement[] = [];
    path.forEach((s, i) => {
      if (i) parts.push(Object.assign(document.createElement("span"), { className: "crumb-sep", textContent: "›", ariaHidden: "true" }));
      if (i === path.length - 1) {
        const cur = Object.assign(document.createElement("span"), { className: "crumb current", textContent: this.sheetLabel(s) });
        cur.setAttribute("aria-current", "page");
        parts.push(cur);
      } else {
        const b = Object.assign(document.createElement("button"), { type: "button", className: "crumb", textContent: this.sheetLabel(s) });
        b.addEventListener("click", () => void this.showSheet(s.path));
        parts.push(b);
      }
    });
    this.crumbs.replaceChildren(...parts);
    this.upButton.disabled = !this.current?.parent;
  }

  /** Rename or Edit Page Number, inline in the item card (KiCad asks in a small dialog). */
  private editSheet(path: string, key: "name" | "page", label: string, value: string) {
    const box = Object.assign(document.createElement("div"), { className: "sch-info-edit" });
    const id = `sheet-edit-${key}`;
    const l = Object.assign(document.createElement("label"), { htmlFor: id, textContent: label });
    const input = Object.assign(document.createElement("input"), { id, type: "text", autocomplete: "off", spellcheck: false, value });
    const note = Object.assign(document.createElement("div"), { className: "dlg-note" });
    note.setAttribute("role", "status");
    const done = () => this.renderInfo();
    const apply = async () => {
      const r = await this.events.onSheetEdit!(path, { [key]: input.value });
      if (r.ok) done();
      else note.textContent = r.error ?? "Could not update sheet.";
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") void apply();
      if (e.key === "Escape") done();
    });
    const ok = Object.assign(document.createElement("button"), { type: "button", className: "sch-info-action primary-btn", textContent: "Apply" });
    ok.addEventListener("click", () => void apply());
    const cancel = Object.assign(document.createElement("button"), { type: "button", className: "sch-info-action", textContent: "Cancel" });
    cancel.addEventListener("click", done);
    const acts = Object.assign(document.createElement("div"), { className: "sch-info-actions" });
    acts.append(cancel, ok);
    box.append(l, input, acts, note);
    this.info.querySelector(".sch-info-actions")?.replaceWith(box);
    input.focus();
    input.select();
  }

  /** The item card under the Sheets panel: what was picked or probed, with its actions. */
  renderInfo(probed?: SymbolPlace[]) {
    const card: HTMLElement[] = [];
    const row = (label: string, value: string, mono = false) => {
      const r = Object.assign(document.createElement("div"), { className: "sch-info-row" });
      r.append(
        Object.assign(document.createElement("span"), { className: "sch-info-label", textContent: label }),
        Object.assign(document.createElement("span"), { className: `sch-info-value${mono ? " mono" : ""}`, textContent: value || "—" }),
      );
      card.push(r);
    };
    const action = (label: string, fn: () => void) => {
      const b = Object.assign(document.createElement("button"), { type: "button", className: "sch-info-action", textContent: label });
      b.addEventListener("click", fn);
      return b;
    };
    const hit = this.picked;
    if (hit?.symbol && !hit.symbol.power) {
      const s = hit.symbol;
      card.push(Object.assign(document.createElement("div"), { className: "sch-info-title", textContent: `${s.ref} · ${hit.pin ? "Pin" : "Symbol"}` }));
      row("Value", s.value);
      row("Symbol", s.libId, true);
      row("Footprint", s.footprint, true);
      if (hit.pin) row("Pin", `${hit.pin.number}${hit.pin.name && hit.pin.name !== "~" ? ` ${hit.pin.name}` : ""} (${hit.pin.type})`);
    } else if (hit?.sheet) {
      card.push(Object.assign(document.createElement("div"), { className: "sch-info-title", textContent: `${hit.sheet.name} · Sheet` }));
      row("File", hit.sheet.file, true);
    } else if (hit?.type) {
      card.push(Object.assign(document.createElement("div"), { className: "sch-info-title", textContent: hit.type }));
      if (hit.text) row("Text", hit.text);
    } else if (probed?.length) {
      card.push(Object.assign(document.createElement("div"), { className: "sch-info-title", textContent: [...new Set(probed.map((p) => p.ref))].join(", ") }));
      row("Board selection", `${probed.length} unit${probed.length === 1 ? "" : "s"} on this sheet`);
    }
    if (this.net) row("Net", this.net, true);
    if (this.net && this.netChain) row("Net chain", this.netChain);
    if (this.chain?.name) {
      row("Net chain", this.chain.name);
      row("Nets", this.chain.nets.join(", "), true);
    }
    const actions = Object.assign(document.createElement("div"), { className: "sch-info-actions" });
    if (hit?.sheet && this.sheet(hit.sheet.path)) actions.append(action("Enter Sheet", () => void this.showSheet(hit.sheet!.path)));
    if (hit?.sheet && this.sheet(hit.sheet.path) && this.events.onSheetEdit && !this.looking) {
      const path = hit.sheet.path;
      const s = this.sheet(path)!;
      actions.append(
        action("Rename…", () => this.editSheet(path, "name", "Sheet name", s.name)),
        action("Edit Page Number…", () => this.editSheet(path, "page", "Page number", s.page ?? "")),
      );
    }
    if (this.hasBoard && !this.live && hit?.symbol && !hit.symbol.power)
      actions.append(action("Show on Board", () => this.events.onSymbols?.([hit.symbol!.reference])));
    if (this.net) {
      if (this.events.onNetStep) actions.append(action("Previous Item", () => this.events.onNetStep!(-1)), action("Next Item", () => this.events.onNetStep!(1)));
      if (this.netChain) actions.append(action("Highlight Net Chain", () => void this.highlightChain({ chain: this.netChain })));
    }
    if (this.net || this.chain) actions.append(action("Clear Highlight", () => void this.highlightNet("")));
    if (actions.childElementCount) card.push(actions);
    // (The Properties panel says what is selected)
    if (!card.length && !(this.tools && this.selected.length))
      card.push(
        Object.assign(document.createElement("p"), {
          className: "empty-note",
          textContent: tapText("Click an item to inspect it. Double-click a sheet to enter it."),
        }),
      );
    this.info.replaceChildren(...card);
  }
}
