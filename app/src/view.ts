// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The board canvas on the UI thread: turns pointer and wheel input into camera ops for the core
// Worker, and keeps the last drawn frame moving with the input until the Worker's next frame
// arrives (the ops not yet drawn are applied to the canvas as a CSS transform), so slow frames on
// big boards still pan and zoom smoothly.
//
// The Worker draws into a canvas of its own and sends each frame as an ImageBitmap with the camera
// it was drawn with and the newest op it includes. This canvas shows it (ImageBitmapRenderingContext)
// in the same task that drops the CSS transform for the ops it includes, so the image and the
// transform always change in the same rendering update: what is on screen is the drawn camera with
// the ops not drawn yet, never one of them twice or neither.

import { edgePan } from "./auto-pan";
import type { CoreClient } from "./client";
import type { Camera, CameraOp, CanvasColors, CanvasTheme, FrameEvent, HitItem, LayerInfo, Renderer, Surface } from "./protocol";
import { TouchGestures, type Spot, type TouchDrag } from "./touch";
import { ViewTrail } from "./view-trail";

/** What a left drag does once it passes the drag threshold (ToolHandler.dragStart). */
export type DragMode = "item" | "box" | "none" | "pan";

/** Uniform scale + translation in CSS pixels: p' = s*p + t. */
interface Affine {
  s: number;
  tx: number;
  ty: number;
}

const compose = (a: Affine, b: Affine): Affine => ({ s: b.s * a.s, tx: b.s * a.tx + b.tx, ty: b.s * a.ty + b.ty });
const IDENTITY: Affine = { s: 1, tx: 0, ty: 0 };

/**
 * Camera op numbers, shared by every view of the page: the Worker's frames carry the newest op they
 * include, and that only grows across boards and renderers.
 */
let cameraSeq = 0;

/** What a canvas shows: its middle, and its zoom. */
export interface Viewport {
  cx: number;
  cy: number;
  nmPerCssPixel: number;
}

export interface ViewCallbacks {
  onFrame?(frame: FrameEvent): void;
  onPick?(item: HitItem | null, highlightedNet: number): void;
  onCursor?(worldNm: { x: number; y: number } | null): void;
  /** The canvas moved on screen (a frame landed or the pending CSS transform changed). */
  onViewChange?(): void;
  /** The renderer changed: attached, switched, or fell back to Cairo (`fallback` says why). */
  onRenderer?(info: RendererInfo): void;
  /** Right click (without dragging) on the canvas when no editing tool is active. */
  onContextMenu?(world: { x: number; y: number }, css: { x: number; y: number }, e: PointerEvent): void;
  /** The net highlight changed (a net code; 0: none), whoever asked for it. */
  onHighlight?(net: number, chain: string): void;
}

export interface RendererInfo {
  /** What draws the board now. */
  renderer: Renderer;
  /** The GPU's name when WebGPU draws. */
  gpu?: string;
  /** Why WebGPU was asked for but Cairo draws. */
  fallback?: string;
}

type Point = { x: number; y: number };

/**
 * An editing tool on the canvas (select / move). Left-button presses go to the tool first: if it
 * claims the press (an item under the pointer), a drag moves items instead of panning.
 */
export interface ToolHandler {
  /** Left press at a world point; resolve true to take the drag that may follow. */
  press(world: Point, css: Point, e: PointerEvent): Promise<boolean>;
  /**
   * The left drag passed the drag threshold: what it does. KiCad's selection tool decides only
   * here (from the press point and the modifiers held now), so a tool with this method decides
   * instead of press(): "item" moves (dragMove/dragEnd follow), "box" draws a selection area
   * (boxMove/boxEnd), "none" ignores the rest of the gesture. For a finger: "pan" moves the view, and @a held says
   * it was held still first, for a selection box (touch.ts).
   */
  dragStart?(world: Point, e: PointerEvent, held?: boolean): Promise<DragMode>;
  /** What a finger's drag does (touch.ts). Without it: dragStart(), or it aims where there's none. */
  touchDrag?(): TouchDrag;
  /** The "item" drag dragStart() took is taken back: what it moved goes back. */
  dragCancel?(): void | Promise<unknown>;
  /** @a e: the pointer event, when there is one (an auto-pan step replays the last). */
  dragMove(world: Point, e?: PointerEvent): void;
  /**
   * The ends of a gesture (dragEnd, click, boxEnd) may return the promise of the tool's work on it,
   * which BoardView.inputSettled() waits for.
   */
  dragEnd(world: Point, e?: PointerEvent): void | Promise<unknown>;
  /** Left click without a drag, at the press point (as KiCad's tool dispatcher reports it). */
  click(world: Point, css: Point, e: PointerEvent): void | Promise<unknown>;
  /** The press ended without a click or a drag (cancelled, or moved before the tool decided). */
  pressEnded?(): void;
  /** The pointer moved with no button down (or a button down but not dragging yet). */
  hover?(world: Point, e: PointerEvent): void;
  doubleClick?(world: Point, e: MouseEvent): void;
  /** A left drag on empty space draws a selection box instead of panning (KiCad's selection tool). */
  boxMove?(from: Point, to: Point): void;
  boxEnd?(from: Point, to: Point, e: PointerEvent): void | Promise<unknown>;
  /** Right click without a drag (a right drag pans the view). */
  contextMenu?(world: Point, css: Point, e: PointerEvent): void;
  /**
   * An interactive edit is in progress (a route, a drag, a shape or zone being drawn, a footprint
   * being placed, a selection box): the view pans while the pointer is near the canvas's edge,
   * as KiCad's tools turn on auto-pan (VIEW_CONTROLS::SetAutoPan).
   */
  autoPan?(): boolean;
}

/** How far from an item the pointer finds it, in CSS pixels: KiCad's 5 for a mouse, and more for a finger. */
const MOUSE_REACH = 5;
const TOUCH_REACH = 16;
/** What each Worker was told last (its canvases share it). */
const reaches = new WeakMap<CoreClient, string>();

export class BoardView {
  readonly canvas: HTMLCanvasElement;
  layers: LayerInfo[] = [];
  /** The camera the frame on screen was drawn with (before the pending ops). */
  camera: Camera | null = null;
  highlightedNet = 0;
  /** The net chain that is highlighted with it (""): only the net. */
  highlightedChain = "";
  /** The nets highlighted last, the latest first (highlightLast()). */
  private lit: { net: number; chain?: { nets?: number[]; color?: string } }[] = [];
  tool: ToolHandler | null = null;
  /** A drag moves the view; onPanning is told when that begins and ends. */
  panning = false;
  onPanning: (() => void) | null = null;
  rendererInfo: RendererInfo = { renderer: "cairo" };

  /** Camera ops sent but not in the frame on screen yet, applied to it as a CSS transform. */
  private pending: { seq: number; t: Affine }[] = [];
  /** Newest op included in the frame on screen. */
  private shownSeq = -1;
  private readonly bitmaps: ImageBitmapRenderingContext;
  private dpr = Math.max(1, window.devicePixelRatio || 1);
  private size = { w: 0, h: 0 };
  private resizeQueued = false;
  /** How often this person has zoomed, panned, or fitted the view (Follow counts it). */
  turns = 0;
  private board = 0;
  private switching: Promise<RendererInfo> | null = null;
  /** The tool's work on the last pointer gesture that ended (a click's, a drag's or a box's end). */
  private gesture: Promise<unknown> = Promise.resolve();
  private readonly observer: ResizeObserver;
  private readonly unsubscribe: () => void;

  private constructor(
    private readonly client: CoreClient,
    private readonly host: HTMLElement,
    private readonly callbacks: ViewCallbacks,
    /** Which of the Worker's canvases this shows: the board's or the schematic's. */
    readonly surface: Surface,
  ) {
    this.canvas = document.createElement("canvas");
    this.canvas.className = "board-canvas";
    const bitmaps = this.canvas.getContext("bitmaprenderer");
    if (!bitmaps) throw new Error("this browser cannot show ImageBitmaps in a canvas (no bitmaprenderer context)");
    this.bitmaps = bitmaps;
    host.replaceChildren(this.canvas);
    this.bindInput(this.canvas);
    const offFrame = client.on("sharedcopper.viewer.v1.Frame", (f) => f.surface === this.surface && this.frameDrawn(f));
    // The GPU canvas stopped: the software renderer takes over
    const offLost = client.on("sharedcopper.viewer.v1.RendererLost", ({ reason, surface: lost }) => {
      if (lost !== this.surface) return;
      void this.setRenderer("cairo").then((info) => {
        this.rendererInfo = { ...info, fallback: reason };
        this.callbacks.onRenderer?.(this.rendererInfo);
      });
    });
    this.unsubscribe = () => {
      offFrame();
      offLost();
    };
    this.observer = new ResizeObserver(() => this.queueResize());
  }

  /**
   * Show a loaded board in @a host (replacing whatever canvas was there), drawn by @a renderer
   * (WebGPU falls back to Cairo where it cannot draw; see rendererInfo). With @a surface "sch", the
   * Worker's open schematic instead (the same camera and frame path; @a board is ignored).
   */
  static async attach(
    client: CoreClient,
    host: HTMLElement,
    board: number,
    callbacks: ViewCallbacks = {},
    renderer: Renderer = "cairo",
    surface: Surface = "board",
    theme?: CanvasTheme | CanvasColors,
  ) {
    const view = new BoardView(client, host, callbacks, surface);
    view.board = board;
    await view.attachViewer(renderer, theme);
    view.observer.observe(host);
    return view;
  }

  /**
   * Draw with another renderer. The core keeps the camera, layer toggles, highlight and selection; the
   * frame on screen and the pending ops stay until the new renderer's first frame replaces them.
   */
  setRenderer(renderer: Renderer): Promise<RendererInfo> {
    const run = async () => {
      if (this.switching) await this.switching.catch(() => undefined);
      await this.attachViewer(renderer);
      return this.rendererInfo;
    };
    const p = run();
    this.switching = p;
    return p;
  }

  /** The board this view draws: the live document, or a version shown from its history. */
  get shownBoard() {
    return this.board;
  }

  /**
   * Draw another board the core has loaded (a version from the board's history, then the live board
   * again) in this view, with the same renderer, camera, layer toggles and highlight. The board drawn
   * before stays loaded: the caller owns it. The symbol canvas: the library that was opened now.
   */
  showBoard(board: number): Promise<RendererInfo> {
    const run = async () => {
      if (this.switching) await this.switching.catch(() => undefined);
      this.trail.forget();
      this.board = board;
      await this.attachViewer(this.rendererInfo.renderer);
      return this.rendererInfo;
    };
    const p = run();
    this.switching = p;
    return p;
  }

  private async attachViewer(renderer: Renderer, theme?: CanvasTheme | CanvasColors) {
    const { w, h } = this.pixelSize();
    this.size = { w, h };
    const res = await this.client.request("sharedcopper.viewer.v1.Attach", {
      board: this.board,
      width: w,
      height: h,
      renderer,
      surface: this.surface,
      ...(theme ? { theme } : {}),
    });
    this.layers = res.layers;
    // Until the first frame lands, input maps through the viewer's camera
    if (this.shownSeq < 0) this.camera = res.camera;
    this.rendererInfo = { renderer: res.renderer, gpu: res.gpu, fallback: res.fallback };
    this.callbacks.onRenderer?.(this.rendererInfo);
  }

  dispose() {
    this.observer.disconnect();
    this.unsubscribe();
    this.canvas.remove();
  }

  fit(): number {
    // (To the canvas's size now, also when a panel beside it has just come or gone)
    void this.takeSize();
    return this.cameraOp({ op: "fit", seq: 0 }, IDENTITY);
  }

  zoomAt(factor: number, cssX: number, cssY: number): number {
    return this.cameraOp(
      { op: "zoom", seq: 0, factor, x: cssX * this.dpr, y: cssY * this.dpr },
      { s: factor, tx: (1 - factor) * cssX, ty: (1 - factor) * cssY },
    );
  }

  pan(cssDx: number, cssDy: number): number {
    return this.cameraOp({ op: "pan", seq: 0, dx: cssDx * this.dpr, dy: cssDy * this.dpr }, { s: 1, tx: cssDx, ty: cssDy });
  }

  /**
   * Show the board from world point (x0, y0) nm at the canvas's top-left, at nmPerCssPixel. Resolves
   * once the frame drawn with that camera is on the canvas.
   */
  async setViewport(x0: number, y0: number, nmPerCssPixel: number) {
    // The host's size now: a resize the ResizeObserver has not passed on yet goes with this camera
    // (queueResize() then finds nothing to do), else the camera would be set for the old size
    const { w, h } = this.pixelSize();
    this.size = { w, h };
    // The Worker draws the new camera in its next frame (forced), which follows the response
    let answered = false;
    let off = () => {};
    const drawn = new Promise<void>((resolve) => {
      off = this.client.on("sharedcopper.viewer.v1.Frame", (f) => answered && f.surface === this.surface && resolve());
    });
    try {
      await this.client.request("sharedcopper.viewer.v1.SetViewport", {
        x0,
        y0,
        nmPerPixel: nmPerCssPixel / this.dpr,
        width: w,
        height: h,
        surface: this.surface,
      });
      answered = true;
      await drawn;
    } finally {
      off();
    }
  }

  /** The view's middle (nm) and zoom, as the view state keeps it. */
  viewport(): Viewport | null {
    const r = this.host.getBoundingClientRect();
    const c = this.worldAt(r.width / 2, r.height / 2);
    const k = this.cssPerNm();
    if (!c || !k) return null;
    return { cx: Math.round(c.x), cy: Math.round(c.y), nmPerCssPixel: 1 / k };
  }

  async showViewport({ cx, cy, nmPerCssPixel }: Viewport) {
    const r = this.host.getBoundingClientRect();
    if (!r.width || !r.height) return;
    await this.setViewport(cx - (r.width / 2) * nmPerCssPixel, cy - (r.height / 2) * nmPerCssPixel, nmPerCssPixel);
  }

  /**
   * Resolves once the frame for everything the Worker has answered so far is on this canvas (what a
   * selection, an edit or a layer toggle changed is on screen).
   */
  async drawn() {
    await this.client.request("sharedcopper.viewer.v1.WhenDrawn", { surface: this.surface });
  }

  /**
   * Resolves once the tool has finished with every pointer gesture that ended so far: what a click,
   * a box or a drag did has its answer from the Worker (a selection, a committed move).
   */
  async inputSettled() {
    for (let g = this.gesture; ; g = this.gesture) {
      await g.catch(() => undefined);
      if (g === this.gesture) return;
    }
  }

  /** The board's layers again (Board Setup changed them). */
  async refreshLayers() {
    const r = await this.client.request("sharedcopper.viewer.v1.Layers", { surface: this.surface });
    this.layers = r.layers;
    return r.layers;
  }

  async setLayerVisible(layer: number, visible: boolean) {
    const l = this.layers.find((x) => x.id === layer);
    if (l) l.visible = visible;
    await this.client.request("sharedcopper.viewer.v1.SetLayerVisible", { layer, visible, surface: this.surface });
  }

  /** Draw a hidden layer faintly, or none (-1): the layer list's hover. */
  async previewLayer(layer: number) {
    await this.client.request("sharedcopper.viewer.v1.PreviewLayer", { layer, surface: this.surface });
  }

  /** @a chain: with all the nets of its net chain, as many as the board has of it, in `color`; `nets`: these too. */
  async highlightNet(net: number, chain?: { nets?: number[]; color?: string }) {
    const { highlightedNet, highlightedChain } = this;
    if (net) this.lit = [{ net, chain }, ...this.lit.filter((l) => l.net !== net)].slice(0, 2);
    this.highlightedNet = net;
    this.highlightedChain = "";
    const nets = [...new Set([net, ...(chain?.nets ?? [])])].filter((n) => n > 0);
    const r = await this.client.request("sharedcopper.viewer.v1.HighlightNet", { nets, ...(chain ? { chain: true, color: chain.color } : {}) });
    if (this.highlightedNet !== net) return;
    if (chain) this.highlightedChain = r.chain;
    if (net !== highlightedNet || this.highlightedChain !== highlightedChain) this.callbacks.onHighlight?.(net, this.highlightedChain);
  }

  /** pcbnew's Toggle Last Net Highlight: the last net again, or the one before while it is highlighted. */
  async highlightLast() {
    const last = this.lit.find((l) => l.net !== this.highlightedNet);
    if (last) await this.highlightNet(last.net, last.chain);
  }

  /** Hit test at a CSS-pixel point; highlights the item's net (or clears the highlight). */
  async pick(cssX: number, cssY: number) {
    const { x, y } = this.toCorePixels(cssX, cssY);
    const { item } = await this.client.request("sharedcopper.viewer.v1.HitTest", { x, y });
    const net = item && item.net > 0 && item.net !== this.highlightedNet ? item.net : 0;
    await this.highlightNet(net);
    this.callbacks.onPick?.(item, net);
    return item;
  }

  private cameraOp(op: CameraOp, t: Affine): number {
    this.turns++;
    op.seq = ++cameraSeq;
    op.surface = this.surface;
    this.client.notify("sharedcopper.viewer.v1.Camera", op);
    if (op.op !== "fit") {
      this.pending.push({ seq: op.seq, t });
      this.applyPending();
    }
    return op.seq;
  }

  /**
   * A frame from the Worker: its image, its camera and the end of the CSS transform for the ops it
   * includes, all in this task, so they reach the screen in the same rendering update.
   */
  private frameDrawn(frame: FrameEvent) {
    // Frames come in drawing order, whose seq never goes down; an older one would show the past
    if (frame.seq < this.shownSeq) {
      frame.bitmap.close();
      return;
    }
    this.shownSeq = frame.seq;
    const { bitmap } = frame;
    if (this.canvas.width !== bitmap.width || this.canvas.height !== bitmap.height) {
      this.canvas.width = bitmap.width;
      this.canvas.height = bitmap.height;
    }
    // One image pixel per device pixel, as worldToCss() and toCanvasPixels() assume (also while a
    // resize is on its way)
    this.canvas.style.width = `${bitmap.width / this.dpr}px`;
    this.canvas.style.height = `${bitmap.height / this.dpr}px`;
    this.bitmaps.transferFromImageBitmap(bitmap);
    this.camera = frame.camera;
    this.pending = this.pending.filter((p) => p.seq > frame.seq);
    this.applyPending();
    this.callbacks.onFrame?.(frame);
  }

  private applyPending() {
    const t = this.pending.reduce((acc, p) => compose(acc, p.t), IDENTITY);
    this.canvas.style.transform =
      t.s === 1 && t.tx === 0 && t.ty === 0 ? "" : `matrix(${t.s}, 0, 0, ${t.s}, ${t.tx}, ${t.ty})`;
    this.placeMark();
    this.trail.note();
    this.callbacks.onViewChange?.();
  }

  /** CSS pixel (relative to the host) where a world point is drawn right now. */
  worldToCss(x: number, y: number): Point | null {
    if (!this.camera) return null;
    const c = this.camera;
    const px = ((c.mirrored ? -1 : 1) * (x - c.centerX)) / c.nmPerPixel + c.width / 2;
    const py = (y - c.centerY) / c.nmPerPixel + c.height / 2;
    const t = this.pending.reduce((acc, p) => compose(acc, p.t), IDENTITY);
    return { x: (px / this.dpr) * t.s + t.tx, y: (py / this.dpr) * t.s + t.ty };
  }

  /** The views there were. */
  readonly trail = new ViewTrail(
    () => this.viewport(),
    (v) => this.showViewport(v),
  );

  /** Where the arrow keys have the pointer (nm), until the mouse moves. */
  private keyPointer: { at: Point; mark: HTMLElement } | null = null;
  /** Where the mouse was last seen, in CSS pixels. */
  private lastPointer: Point | null = null;
  /** The events that stand for the arrow keys' pointer, and where exactly each is. */
  private readonly standIns = new WeakMap<Event, Point>();

  /** The pointer steps by (dx, dy) nm from where it is, for whatever tool is in use; the view follows it. */
  stepPointer(dx: number, dy: number) {
    const from = this.pointerNow();
    if (!from) return;
    const at = { x: from.x + dx, y: from.y + dy };
    const { width, height } = this.host.getBoundingClientRect();
    const margin = Math.min(80, width / 4, height / 4);
    const css = this.worldToCss(at.x, at.y)!;
    const into = (v: number, size: number) => Math.min(Math.max(v, margin), size - margin) - v;
    // (Under a mouse near the edge nothing moves until the pointer leaves the view)
    const outside = css.x < 0 || css.y < 0 || css.x > width || css.y > height;
    if (outside) this.pan(into(css.x, width), into(css.y, height));
    const mark = this.keyPointer?.mark ?? document.createElement("div");
    mark.className = "key-pointer";
    mark.setAttribute("aria-hidden", "true");
    if (!mark.firstChild) mark.append(document.createElement("i"));
    this.keyPointer = { at, mark };
    if (mark.parentElement !== this.host) this.host.append(mark);
    this.placeMark();
    this.standIn("pointermove", at);
  }

  /** A click where the arrow keys (or the mouse) have the pointer. */
  clickPointer() {
    const at = this.pointerNow();
    if (!at) return;
    this.standIn("pointerdown", at);
    this.standIn("pointerup", at);
  }

  /** The arrow keys have the pointer. */
  get hasKeyPointer() {
    return !!this.keyPointer;
  }

  /** The arrow keys' pointer goes: the mouse has it again. */
  leaveKeyPointer() {
    this.keyPointer?.mark.remove();
    this.keyPointer = null;
  }

  private pointerNow(): Point | null {
    if (this.keyPointer) return this.keyPointer.at;
    const { width, height } = this.host.getBoundingClientRect();
    const css = this.lastPointer ?? { x: width / 2, y: height / 2 };
    return this.worldAt(css.x, css.y);
  }

  private placeMark() {
    if (!this.keyPointer) return;
    const { at, mark } = this.keyPointer;
    const css = this.worldToCss(at.x, at.y);
    if (css) mark.style.translate = `${css.x}px ${css.y}px`;
  }

  private standIn(type: "pointermove" | "pointerdown" | "pointerup", at: Point) {
    const css = this.worldToCss(at.x, at.y)!;
    const { left, top } = this.host.getBoundingClientRect();
    const down = type === "pointerdown";
    const e = new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      clientX: left + css.x,
      clientY: top + css.y,
      button: type === "pointermove" ? -1 : 0,
      buttons: down ? 1 : 0,
      detail: down ? 1 : 0,
    });
    this.standIns.set(e, at);
    this.canvas.dispatchEvent(e);
  }

  /** Seen from the back: x grows to the left. */
  get mirrored() {
    return this.camera?.mirrored ?? false;
  }

  /** @a degrees counterclockwise as seen, as counterclockwise on the front. */
  asSeen(degrees: number) {
    return this.mirrored ? -degrees : degrees;
  }

  /** CSS pixels per nm at the current (pending) zoom. */
  cssPerNm(): number {
    if (!this.camera) return 0;
    const t = this.pending.reduce((acc, p) => compose(acc, p.t), IDENTITY);
    return t.s / this.camera.nmPerPixel / this.dpr;
  }

  /** Hit test at a CSS-pixel point without highlighting anything. */
  async hitTest(cssX: number, cssY: number) {
    const { x, y } = this.toCorePixels(cssX, cssY);
    const { item } = await this.client.request("sharedcopper.viewer.v1.HitTest", { x, y });
    return item;
  }

  /**
   * A CSS point in the core's screen pixels, for requests that the core maps through its camera: the
   * core has applied every op sent before the request, pending ones included, so its camera is the
   * one on screen (drawn camera + CSS transform).
   */
  toCorePixels(cssX: number, cssY: number) {
    return { x: cssX * this.dpr, y: cssY * this.dpr };
  }

  /** Undo the not-yet-drawn ops so a CSS point maps onto the last drawn frame's pixels. */
  private toCanvasPixels(cssX: number, cssY: number) {
    const t = this.pending.reduce((acc, p) => compose(acc, p.t), IDENTITY);
    return { x: ((cssX - t.tx) / t.s) * this.dpr, y: ((cssY - t.ty) / t.s) * this.dpr };
  }

  worldAt(cssX: number, cssY: number) {
    if (!this.camera) return null;
    const { x, y } = this.toCanvasPixels(cssX, cssY);
    const c = this.camera;
    return { x: c.centerX + (c.mirrored ? -1 : 1) * (x - c.width / 2) * c.nmPerPixel, y: c.centerY + (y - c.height / 2) * c.nmPerPixel };
  }

  private pixelSize() {
    const r = this.host.getBoundingClientRect();
    this.dpr = Math.max(1, window.devicePixelRatio || 1);
    return { w: Math.max(1, Math.round(r.width * this.dpr)), h: Math.max(1, Math.round(r.height * this.dpr)) };
  }

  private queueResize() {
    if (this.resizeQueued) return;
    this.resizeQueued = true;
    requestAnimationFrame(() => {
      this.resizeQueued = false;
      void this.takeSize();
    });
  }

  /** Tell the Worker the canvas's size, if it isn't what it was. (What is in the middle stays there) */
  private async takeSize() {
    const { w, h } = this.pixelSize();
    if (w === this.size.w && h === this.size.h) return;
    this.size = { w, h };
    await this.client.request("sharedcopper.viewer.v1.Resize", { width: w, height: h, surface: this.surface });
  }

  /** Where a menu goes that belongs to the bar at the bottom of the canvas (CSS pixels in the host). */
  lowerMiddle(): Point {
    return { x: this.host.clientWidth / 2, y: this.host.clientHeight - 60 };
  }

  /** How far the pointer in use reaches, for the Worker's hit tests. */
  private setReach(reach: number) {
    const density = Math.max(1, window.devicePixelRatio || 1);
    const now = `${density} ${reach}`;
    if (now === (reaches.get(this.client) ?? `1 ${MOUSE_REACH}`)) return;
    reaches.set(this.client, now);
    this.client.notify("sharedcopper.viewer.v1.PointerReach", { density, reach });
  }

  /** What fingers do goes to the tool as a mouse's clicks and drags do. */
  private bindTouch(c: HTMLCanvasElement, local: (at: Spot) => Point, worldOf: (at: Spot) => Point, panning: (on: boolean) => void) {
    /** The tool has a drag: of what is selected, or a box from there. */
    let taken: { box: Point | null; tool: ToolHandler } | null = null;
    const gestures: TouchGestures = new TouchGestures(this.host, c, {
      pan: (dx, dy) => this.pan(dx, dy),
      zoomAt: (factor, x, y) => this.zoomAt(factor, x, y),
      panning,
      drag: () => {
        this.setReach(TOUCH_REACH);
        const { tool } = this;
        return !tool ? "pan" : (tool.touchDrag?.() ?? (tool.dragStart ? "start" : "aim"));
      },
      aim: (at, e) => {
        const world = worldOf(at);
        this.callbacks.onCursor?.(world);
        this.tool?.hover?.(world, e);
      },
      tap: (at, e) => {
        this.setReach(TOUCH_REACH);
        const { tool } = this;
        const world = worldOf(at);
        const css = local(at);
        this.callbacks.onCursor?.(world);
        if (!tool) {
          this.gesture = this.pick(css.x, css.y);
          return;
        }
        tool.hover?.(world, e);
        void tool.press(world, css, e);
        this.gesture = Promise.resolve(tool.click(world, css, e));
      },
      doubleTap: (at, e) => {
        if (this.tool && !this.tool.doubleClick) return false;
        if (this.tool) this.tool.doubleClick!(worldOf(at), e);
        else gestures.zoomIn(at);
        return true;
      },
      menu: (at, e) => {
        this.setReach(TOUCH_REACH);
        if (this.tool?.contextMenu) this.tool.contextMenu(worldOf(at), local(at), e);
        else this.callbacks.onContextMenu?.(worldOf(at), local(at), e);
      },
      start: async (from, e, held) => {
        const { tool } = this;
        if (!tool?.dragStart) return "pan";
        const world = worldOf(from);
        tool.hover?.(world, e);
        void tool.press(world, local(from), e);
        const starts = tool.dragStart(world, e, held);
        this.gesture = starts;
        const mode = await starts;
        if (mode !== "item" && mode !== "box") return mode;
        taken = { box: mode === "box" ? world : null, tool };
        return "take";
      },
      move: (at, e) => {
        const world = worldOf(at);
        this.callbacks.onCursor?.(world);
        if (taken?.box) taken.tool.boxMove?.(taken.box, world);
        else taken?.tool.dragMove(world, e);
      },
      end: (at, e) => {
        const world = worldOf(at);
        const t = taken;
        taken = null;
        if (t) this.gesture = Promise.resolve(t.box ? t.tool.boxEnd?.(t.box, world, e) : t.tool.dragEnd(world, e));
      },
      cancel: (e) => {
        const t = taken;
        taken = null;
        // (A box of no size selects nothing)
        if (t) this.gesture = Promise.resolve(t.box ? t.tool.boxEnd?.(t.box, t.box, e) : t.tool.dragCancel?.());
      },
      autoPan: () => !!taken?.box || !!this.tool?.autoPan?.(),
    });
    return gestures;
  }

  private bindInput(c: HTMLCanvasElement) {
    // A press becomes a pan, an item drag (the tool took it) or a click. The tool's decision may
    // still be on its way (a hit test in the Worker) when the pointer starts moving: moves wait.
    type Drag = {
      id: number;
      x: number;
      y: number;
      sx: number;
      sy: number;
      button: number;
      moved: boolean;
      mode: "undecided" | "pan" | "item" | "box" | "none";
      toolTakes?: boolean;
      /** dragStart() was asked and has not answered yet. */
      starting?: boolean;
      /** dragStart()'s answer, then the drag's end if it was released before that. */
      decided?: Promise<unknown>;
      startWorld: Point;
      startCss: Point;
      last?: { clientX: number; clientY: number };
      /** Released while the tool was still deciding: finish the drag once it has. */
      released?: PointerEvent;
    };
    let drag: Drag | null = null;
    const setPanning = (on: boolean) => {
      if (on === this.panning) return;
      this.panning = on;
      this.onPanning?.();
    };
    // Auto-pan: the last pointer position over (or, captured, beyond) the canvas, and the frame loop
    let pointer: PointerEvent | null = null;
    let panFrame = 0;
    const local = (e: { clientX: number; clientY: number }) => {
      const r = this.host.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const worldOf = (e: { clientX: number; clientY: number }) => {
      const p = local(e);
      return (e instanceof Event && this.standIns.get(e)) || (this.worldAt(p.x, p.y) ?? { x: 0, y: 0 });
    };
    const finish = (d: Drag, e: PointerEvent) => {
      if (d.mode === "item") {
        return this.tool?.dragEnd(worldOf(e), e);
      } else if (d.mode === "box") {
        return this.tool?.boxEnd?.(d.startWorld, worldOf(e), e);
      } else if (d.mode === "none" || d.mode === "undecided") {
        this.tool?.pressEnded?.();
      }
    };
    const decide = (d: Drag, e?: PointerEvent) => {
      if (d.mode !== "undecided" || !d.moved) return;
      const tool = this.tool;
      if (d.button === 0 && tool?.dragStart) {
        if (d.starting || !e) return;
        d.starting = true;
        d.decided = tool.dragStart(d.startWorld, e).then((mode) => {
          d.starting = false;
          d.mode = mode;
          if (mode === "item" && d.last) tool.dragMove(worldOf(d.last));
          else if (mode === "box" && d.last) tool.boxMove?.(d.startWorld, worldOf(d.last));
          if (d.released) return finish(d, d.released);
        });
        return;
      }
      if (d.toolTakes === undefined) return;
      d.mode = d.toolTakes ? "item" : d.button === 0 && this.tool?.boxEnd ? "box" : "pan";
      if (d.mode === "pan" && drag === d) setPanning(true);
      if (d.mode === "pan" && d.last) {
        this.pan(d.last.clientX - d.x, d.last.clientY - d.y);
        d.x = d.last.clientX;
        d.y = d.last.clientY;
      } else if (d.mode === "item" && d.last) {
        this.tool?.dragMove(worldOf(d.last));
      } else if (d.mode === "box" && d.last) {
        this.tool?.boxMove?.(d.startWorld, worldOf(d.last));
      }
    };

    /** The tool sees the pointer again where it is, the board having moved under it. */
    const replay = (e: PointerEvent) => {
      const world = worldOf(e);
      this.callbacks.onCursor?.(world);
      if (drag?.mode === "item") this.tool?.dragMove(world, e);
      else if (drag?.mode === "box") this.tool?.boxMove?.(drag.startWorld, world);
      else if (!drag || drag.mode === "undecided") this.tool?.hover?.(world, e);
    };
    const autoPan = () => {
      if (panFrame || !pointer || !this.tool?.autoPan?.()) return;
      const step = () => {
        panFrame = 0;
        if (!pointer || drag?.mode === "pan" || !this.tool?.autoPan?.()) return;
        const by = edgePan(this.host, pointer);
        if (!by) return;
        this.pan(by.dx, by.dy);
        replay(pointer);
        panFrame = requestAnimationFrame(step);
      };
      panFrame = requestAnimationFrame(step);
    };

    const touch = this.bindTouch(c, local, worldOf, setPanning);
    /** Fingers have their own way (touch.ts). */
    const mouse = (take: (e: PointerEvent) => void) => (e: PointerEvent) => {
      if (e.pointerType !== "touch") take(e);
    };

    c.addEventListener("pointerdown", mouse((e) => {
      if (e.isTrusted) {
        c.setPointerCapture(e.pointerId);
        this.leaveKeyPointer();
      }
      this.setReach(MOUSE_REACH);
      const d: Drag = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        sx: e.clientX,
        sy: e.clientY,
        button: e.button,
        moved: false,
        mode: "undecided",
        startWorld: worldOf(e),
        startCss: local(e),
      };
      drag = d;
      if (e.button === 0 && this.tool) {
        const p = local(e);
        void this.tool.press(worldOf(e), p, e).then((takes) => {
          d.toolTakes = takes;
          decide(d);
        });
      } else {
        d.toolTakes = false;
      }
    }));
    c.addEventListener("pointermove", mouse((e) => {
      this.setReach(MOUSE_REACH);
      const p = local(e);
      if (e.isTrusted) {
        this.lastPointer = p;
        this.leaveKeyPointer();
      }
      this.callbacks.onCursor?.(e.isTrusted ? this.worldAt(p.x, p.y) : worldOf(e));
      if (!drag || drag.mode === "undecided") this.tool?.hover?.(worldOf(e), e);
      if (!drag || drag.id !== e.pointerId) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 4) drag.moved = true;
      if (!drag.moved) return;
      drag.last = { clientX: e.clientX, clientY: e.clientY };
      decide(drag, e);
      if (drag.mode === "pan") {
        this.pan(e.clientX - drag.x, e.clientY - drag.y);
        drag.x = e.clientX;
        drag.y = e.clientY;
      } else if (drag.mode === "item") {
        this.tool?.dragMove(worldOf(e), e);
      } else if (drag.mode === "box") {
        this.tool?.boxMove?.(drag.startWorld, worldOf(e));
      }
    }));
    const end = (e: PointerEvent) => {
      if (!drag || drag.id !== e.pointerId) return;
      if (!this.host.matches(":hover")) pointer = null;
      const d = drag;
      drag = null;
      setPanning(false);
      if (d.starting) {
        // The tool is still deciding what this drag does: it finishes once it has
        d.released = e;
        this.gesture = d.decided ?? this.gesture;
      } else if (d.mode === "item" || d.mode === "box" || d.mode === "none") {
        this.gesture = Promise.resolve(finish(d, e));
      } else if (!d.moved && d.button === 0) {
        this.gesture = this.tool ? Promise.resolve(this.tool.click(d.startWorld, d.startCss, e)) : this.pick(d.startCss.x, d.startCss.y);
      } else if (!d.moved && d.button === 2) {
        if (this.tool?.contextMenu) this.tool.contextMenu(d.startWorld, d.startCss, e);
        else this.callbacks.onContextMenu?.(d.startWorld, d.startCss, e);
      } else if (d.mode === "undecided") {
        // Released moved but before the tool answered: drop it (decide() ignores a decided drag)
        d.mode = "pan";
        if (d.button === 0) this.tool?.pressEnded?.();
      }
    };
    c.addEventListener("pointerup", mouse(end));
    c.addEventListener("pointercancel", mouse((e) => {
      if (drag?.id !== e.pointerId) return;
      if (drag.mode === "item") void this.tool?.dragCancel?.();
      else if (drag.mode === "box") void this.tool?.boxEnd?.(drag.startWorld, drag.startWorld, e);
      else if (drag.button === 0) this.tool?.pressEnded?.();
      drag = null;
      setPanning(false);
    }));
    c.addEventListener("pointerleave", mouse(() => this.callbacks.onCursor?.(null)));
    // Auto-pan follows the pointer over the host, not the canvas: a pan's CSS transform moves the canvas
    // until its frame lands, which would take it from under a pointer at the edge. A captured drag keeps
    // panning beyond the host's edge; a hover stops at it.
    this.host.addEventListener("pointermove", mouse((e) => {
      pointer = e;
      autoPan();
    }));
    this.host.addEventListener("pointerleave", mouse(() => {
      if (!drag) pointer = null;
    }));
    c.addEventListener("contextmenu", (e) => e.preventDefault());
    // The middle button pans: on Linux its release also pastes
    for (const type of ["mouseup", "auxclick"] as const) c.addEventListener(type, (e) => e.button === 1 && e.preventDefault());
    c.addEventListener("dblclick", (e) => {
      if (e.button === 0 && !touch.recent) this.tool?.doubleClick?.(worldOf(e), e);
    });
    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
        const p = local(e);
        if (e.shiftKey && !e.ctrlKey) {
          this.pan(-(e.deltaY || e.deltaX) * unit, 0);
        } else {
          this.zoomAt(Math.exp(-e.deltaY * unit * 0.0015), p.x, p.y);
        }
      },
      { passive: false },
    );
  }
}
