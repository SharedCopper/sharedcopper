// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The drawing sheet editor's canvas: the page as KiCad draws it (sharedcopper.sheetdoc.v1.Draw's paths, mm) in an SVG,
// panned and zoomed as the other editors' canvases are (../view.ts), and the pointer's gestures for the tool in use.
// Selections, handles, and what others do are drawn over it (../collab/overlay.ts), which takes nm.

import { edgePan } from "../auto-pan";
import type { SheetDrawing, SheetDrawnItem } from "../protocol";
import type { Viewport } from "../view";
import { TouchGestures, type TouchDrag } from "../touch";
import { ViewTrail } from "../view-trail";
import { inside, type Box, type Point } from "./geometry";

const SVG = "http://www.w3.org/2000/svg";
const NM = 1e6;
/** CSS pixels per mm. */
const MIN_SCALE = 0.3;
const MAX_SCALE = 600;
/** (view.ts) */
const DRAG_PX = 4;

/** What a left drag does, decided when it passes the threshold. */
export type SheetDrag = "item" | "box" | "none" | "pan";

/** The tool in use. Points are mm on the page. */
export interface SheetInput {
  press(p: Point, e: PointerEvent): void;
  /** A finger's (../touch.ts): "pan" moves the view, and @a held says it was held still first, for a selection box. */
  dragStart(from: Point, e: PointerEvent, held?: boolean): SheetDrag;
  touchDrag(): TouchDrag;
  dragMove(p: Point, e: PointerEvent): void;
  dragEnd(p: Point, e: PointerEvent): void;
  boxMove(from: Point, to: Point, e: PointerEvent): void;
  boxEnd(from: Point, to: Point, e: PointerEvent): void;
  click(p: Point, e: PointerEvent): void;
  /** The gesture ended with nothing to do. */
  cancelled(): void;
  hover(p: Point | null, e: PointerEvent | null): void;
  doubleClick(p: Point): void;
  contextMenu(p: Point, e: PointerEvent): void;
  /** Something is in hand: the view pans near its edge. */
  autoPan(): boolean;
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

const setBox = (el: SVGElement, [x, y, width, height]: Box) => {
  for (const [k, v] of Object.entries({ x, y, width, height })) el.setAttribute(k, String(v));
};

export class SheetView {
  readonly el = svg("svg", { class: "sheet-canvas", "aria-hidden": "true" });
  input: SheetInput | null = null;
  panning = false;
  onPanning: (() => void) | null = null;
  /** The camera changed. */
  onView: (() => void) | null = null;
  drawing: SheetDrawing | null = null;
  /** The images' files, by key. */
  readonly images = new Map<string, string>();

  private k = 3;
  private tx = 0;
  private ty = 0;
  private step = 1;
  private origin: Point = { x: 0, y: 0 };
  private readonly world = svg("g");
  private readonly paper = svg("rect", { class: "sheet-paper" });
  private readonly dots = svg("pattern", { id: "sheet-grid", patternUnits: "userSpaceOnUse" });
  private readonly dot = svg("circle", { class: "sheet-grid-dot" });
  private readonly grid = svg("rect", { fill: "url(#sheet-grid)" });
  private readonly margins = svg("rect", { class: "sheet-margins" });
  private readonly items = svg("g");
  private readonly inHand = svg("g", { class: "sheet-in-hand" });
  private readonly shown = new Map<string, { key: string; el: SVGGElement }>();
  private moved: string[] = [];

  constructor(private readonly host: HTMLElement) {
    this.dots.append(this.dot);
    const defs = svg("defs");
    defs.append(this.dots);
    this.world.append(this.paper, this.grid, this.margins, this.items, this.inHand);
    this.el.append(defs, this.world);
    host.append(this.el);
    this.bind();
    let size = this.size();
    new ResizeObserver(() => {
      // (What is in the middle stays there)
      const now = this.size();
      this.pan((now.w - size.w) / 2, (now.h - size.h) / 2);
      size = now;
    }).observe(host);
  }

  private size() {
    const r = this.host.getBoundingClientRect();
    return { w: r.width, h: r.height };
  }

  // ---- The camera

  /** For the overlay: where a point (nm) is in the host. */
  worldToCss(x: number, y: number): Point {
    return { x: (x / NM) * this.k + this.tx, y: (y / NM) * this.k + this.ty };
  }

  cssPerNm() {
    return this.k / NM;
  }

  get scale() {
    return this.k;
  }

  /** The page point (mm) at a point of the window. */
  at(e: { clientX: number; clientY: number }): Point {
    const r = this.host.getBoundingClientRect();
    return { x: (e.clientX - r.left - this.tx) / this.k, y: (e.clientY - r.top - this.ty) / this.k };
  }

  /** The page point in the middle of the canvas. */
  middle(): Point {
    const { w, h } = this.size();
    return { x: (w / 2 - this.tx) / this.k, y: (h / 2 - this.ty) / this.k };
  }

  /** The views there were. */
  readonly trail = new ViewTrail(
    () => this.viewport(),
    (v) => this.showViewport(v),
  );

  /** The view's middle (nm) and zoom, as the other editors' views have it. */
  viewport(): Viewport {
    const m = this.middle();
    return { cx: Math.round(m.x * NM), cy: Math.round(m.y * NM), nmPerCssPixel: NM / this.k };
  }

  showViewport({ cx, cy, nmPerCssPixel }: Viewport) {
    const { w, h } = this.size();
    this.k = Math.max(MIN_SCALE, Math.min(MAX_SCALE, NM / nmPerCssPixel));
    this.tx = w / 2 - (cx / NM) * this.k;
    this.ty = h / 2 - (cy / NM) * this.k;
    this.apply();
  }

  /** How often this person has fitted the view (Follow counts it). */
  turns = 0;

  /** @a box: mm; the page without it. */
  fit(box?: Box) {
    this.turns++;
    const page = this.drawing?.page;
    if (!page) return;
    const [x, y, w, h] = box ?? [0, 0, page.width, page.height];
    const { w: cw, h: ch } = this.size();
    const pad = Math.min(24, cw * 0.05);
    this.k = Math.max(MIN_SCALE, Math.min(MAX_SCALE, (cw - 2 * pad) / w, (ch - 2 * pad) / h));
    this.tx = cw / 2 - (x + w / 2) * this.k;
    this.ty = ch / 2 - (y + h / 2) * this.k;
    this.apply();
  }

  /** Bring a box (mm) into view, if none of it is. */
  reveal([x, y, w, h]: Box) {
    const { w: cw, h: ch } = this.size();
    const [l, t] = [x * this.k + this.tx, y * this.k + this.ty];
    if (l < cw && t < ch && l + w * this.k > 0 && t + h * this.k > 0) return;
    this.pan(cw / 2 - l - (w * this.k) / 2, ch / 2 - t - (h * this.k) / 2);
  }

  pan(dx: number, dy: number) {
    this.tx += dx;
    this.ty += dy;
    this.apply();
  }

  zoomAt(factor: number, x: number, y: number) {
    const k = Math.max(MIN_SCALE, Math.min(MAX_SCALE, this.k * factor));
    const f = k / this.k;
    this.tx = x - (x - this.tx) * f;
    this.ty = y - (y - this.ty) * f;
    this.k = k;
    this.apply();
  }

  /** @a step mm (0: none), from @a origin on the page. */
  setGrid(step: number, origin: Point) {
    if (step === this.step && origin.x === this.origin.x && origin.y === this.origin.y) return;
    this.step = step;
    this.origin = origin;
    this.applyGrid();
  }

  private apply() {
    this.world.setAttribute("transform", `matrix(${this.k} 0 0 ${this.k} ${this.tx} ${this.ty})`);
    this.el.style.setProperty("--px", `${1 / this.k}px`);
    this.applyGrid();
    this.trail.note();
    this.onView?.();
  }

  private applyGrid() {
    // (Closer than this it would be a gray page: only some of them then)
    let every = this.step;
    for (const f of [5, 2, 5, 2, 5]) if (every * this.k < 9) every *= f;
    this.grid.style.display = every ? "" : "none";
    if (!every) return;
    this.dots.setAttribute("width", String(every));
    this.dots.setAttribute("height", String(every));
    // (A dot in the middle of its tile, not cut by the tile's edge)
    this.dots.setAttribute("patternTransform", `translate(${this.origin.x - every / 2} ${this.origin.y - every / 2})`);
    for (const [name, v] of Object.entries({ cx: every / 2, cy: every / 2, r: 0.8 / this.k })) this.dot.setAttribute(name, String(v));
  }

  // ---- The page

  /** The whole page again: only what changed is drawn anew. */
  paint(d: SheetDrawing) {
    this.drawing = d;
    this.takeImages(d);
    setBox(this.paper, [0, 0, d.page.width, d.page.height]);
    setBox(this.grid, [0, 0, d.page.width, d.page.height]);
    setBox(this.margins, inside(d.page, d.setup));
    const there = new Set(d.items.map((i) => i.kiid));
    for (const [kiid, { el }] of this.shown) {
      if (there.has(kiid)) continue;
      el.remove();
      this.shown.delete(kiid);
    }
    let after: Element | null = null;
    for (const item of d.items) {
      const el = this.item(item);
      const next: Element | null = after ? after.nextElementSibling : this.items.firstElementChild;
      if (next !== el) this.items.insertBefore(el, next);
      after = el;
    }
  }

  /** These items as they would be, until the page is painted again. */
  preview(d: SheetDrawing) {
    this.takeImages(d);
    for (const item of d.items) if (this.shown.has(item.kiid)) this.item(item);
  }

  private takeImages(d: SheetDrawing) {
    for (const [key, { type, data }] of Object.entries(d.images)) {
      if (!this.images.has(key)) this.images.set(key, URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type })));
    }
  }

  private item(item: SheetDrawnItem) {
    const key = JSON.stringify([item.shown, item.image?.key, item.copies]);
    const was = this.shown.get(item.kiid);
    if (was?.key === key) return was.el;
    const el = was?.el ?? svg("g", { "data-kiid": item.kiid });
    el.replaceChildren(...(item.shown ? this.copies(item) : []));
    this.shown.set(item.kiid, { key, el });
    return el;
  }

  private copies({ image, copies }: SheetDrawnItem): SVGElement[] {
    return copies.flatMap(({ box: [x, y, width, height], paths }): SVGElement[] => {
      if (image) return [svg("image", { href: this.images.get(image.key) ?? "", x, y, width, height, preserveAspectRatio: "none" })];
      return paths.map(({ d, width: w, color }) => {
        const p = svg("path", { d, class: w ? "sheet-stroke" : "sheet-fill" });
        if (w) p.style.setProperty("--w", `${w}px`);
        if (color) p.style.setProperty("--ink", color);
        return p;
      });
    });
  }

  /** Draw these items off their place by (@a dx, @a dy) mm. */
  offset(kiids: Iterable<string>, dx: number, dy: number) {
    this.moved = [...kiids];
    for (const k of this.moved) this.shown.get(k)?.el.setAttribute("transform", `translate(${dx} ${dy})`);
  }

  /** Back in place. */
  settle() {
    for (const k of this.moved) this.shown.get(k)?.el.removeAttribute("transform");
    this.moved = [];
  }

  /** New items that follow the pointer. */
  hold(items: SheetDrawnItem[]) {
    this.inHand.replaceChildren(...items.flatMap((i) => this.copies(i)));
  }

  holdAt(dx: number, dy: number) {
    this.inHand.setAttribute("transform", `translate(${dx} ${dy})`);
  }

  // ---- The pointer

  private bindTouch(panning: (on: boolean) => void) {
    /** The tool has a drag: of what is selected, or a box from there. */
    let taken: { box: Point | null } | null = null;
    return new TouchGestures(this.host, this.el, {
      pan: (dx, dy) => this.pan(dx, dy),
      zoomAt: (factor, x, y) => this.zoomAt(factor, x, y),
      panning,
      drag: () => this.input?.touchDrag() ?? "pan",
      aim: (at, e) => this.input?.hover(this.at(at), e),
      tap: (at, e) => {
        const p = this.at(at);
        this.input?.hover(p, e);
        this.input?.press(p, e);
        this.input?.click(p, e);
      },
      doubleTap: (at) => {
        this.input?.doubleClick(this.at(at));
        return true;
      },
      menu: (at, e) => this.input?.contextMenu(this.at(at), e),
      start: async (from, e, held) => {
        const p = this.at(from);
        this.input?.press(p, e);
        const mode = this.input?.dragStart(p, e, held) ?? "pan";
        if (mode !== "item" && mode !== "box") return mode;
        taken = { box: mode === "box" ? p : null };
        return "take";
      },
      move: (at, e) => {
        if (taken?.box) this.input?.boxMove(taken.box, this.at(at), e);
        else if (taken) this.input?.dragMove(this.at(at), e);
      },
      end: (at, e) => {
        const t = taken;
        taken = null;
        if (t?.box) this.input?.boxEnd(t.box, this.at(at), e);
        else if (t) this.input?.dragEnd(this.at(at), e);
      },
      cancel: () => {
        taken = null;
        this.input?.cancelled();
      },
      autoPan: () => !!taken?.box || !!this.input?.autoPan(),
    });
  }

  private bind() {
    const { el } = this;
    interface Drag {
      id: number;
      button: number;
      x: number;
      y: number;
      from: Point;
      start: { x: number; y: number };
      mode: "pressed" | "pan" | SheetDrag;
    }
    let drag: Drag | null = null;
    let pointer: PointerEvent | null = null;
    let frame = 0;
    const setPanning = (on: boolean) => {
      if (on === this.panning) return;
      this.panning = on;
      this.onPanning?.();
    };
    const follow = (e: PointerEvent) => {
      const p = this.at(e);
      if (!drag || drag.mode === "pressed") this.input?.hover(p, e);
      else if (drag.mode === "item") this.input?.dragMove(p, e);
      else if (drag.mode === "box") this.input?.boxMove(drag.from, p, e);
    };
    /** The view pans while something is held near its edge (WX_VIEW_CONTROLS::handleAutoPanning). */
    const autoPan = () => {
      if (frame) return;
      const step = () => {
        frame = 0;
        if (!pointer || drag?.mode === "pan" || !(drag?.mode === "box" || this.input?.autoPan())) return;
        const by = edgePan(this.host, pointer);
        if (!by) return;
        this.pan(by.dx, by.dy);
        follow(pointer);
        frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    };

    const touch = this.bindTouch(setPanning);
    /** Fingers have their own way (../touch.ts). */
    const mouse = (take: (e: PointerEvent) => void) => (e: PointerEvent) => {
      if (e.pointerType !== "touch") take(e);
    };

    el.addEventListener("pointerdown", mouse((e) => {
      if (drag) return;
      el.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, button: e.button, x: e.clientX, y: e.clientY, start: { x: e.clientX, y: e.clientY }, from: this.at(e), mode: "pressed" };
      if (e.button === 0) this.input?.press(drag.from, e);
    }));
    el.addEventListener("pointermove", mouse((e) => {
      pointer = e;
      if (drag && drag.id !== e.pointerId) return;
      if (drag?.mode === "pressed" && Math.hypot(e.clientX - drag.start.x, e.clientY - drag.start.y) > DRAG_PX) {
        drag.mode = drag.button === 0 ? (this.input?.dragStart(drag.from, e) ?? "none") : "pan";
        setPanning(drag.mode === "pan");
      }
      if (drag?.mode === "pan") {
        this.pan(e.clientX - drag.x, e.clientY - drag.y);
        drag.x = e.clientX;
        drag.y = e.clientY;
      } else follow(e);
      autoPan();
    }));
    el.addEventListener("pointerup", mouse((e) => {
      if (drag?.id !== e.pointerId) return;
      const d = drag;
      drag = null;
      setPanning(false);
      const p = this.at(e);
      if (d.mode === "item") this.input?.dragEnd(p, e);
      else if (d.mode === "box") this.input?.boxEnd(d.from, p, e);
      else if (d.mode === "none") this.input?.cancelled();
      else if (d.mode === "pressed" && d.button === 0) this.input?.click(d.from, e);
      else if (d.mode === "pressed" && d.button === 2) this.input?.contextMenu(d.from, e);
    }));
    el.addEventListener("pointercancel", mouse((e) => {
      if (drag?.id !== e.pointerId) return;
      drag = null;
      setPanning(false);
      this.input?.cancelled();
    }));
    el.addEventListener("pointerleave", mouse(() => {
      if (drag) return;
      pointer = null;
      this.input?.hover(null, null);
    }));
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    // The middle button pans: on Linux its release also pastes
    for (const type of ["mouseup", "auxclick"] as const) el.addEventListener(type, (e) => e.button === 1 && e.preventDefault());
    el.addEventListener("dblclick", (e) => e.button === 0 && !touch.recent && this.input?.doubleClick(this.at(e)));
    el.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
        if (e.shiftKey && !e.ctrlKey) return this.pan(-(e.deltaY || e.deltaX) * unit, 0);
        const r = this.host.getBoundingClientRect();
        this.zoomAt(Math.exp(-e.deltaY * unit * 0.0015), e.clientX - r.left, e.clientY - r.top);
      },
      { passive: false },
    );
  }
}
