// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The board canvas on the UI thread: turns pointer and wheel input into camera ops for the core
// Worker, and keeps the last drawn frame moving with the input until the Worker's next frame
// arrives (the ops not yet drawn are applied to the canvas as a CSS transform), so slow frames on
// big boards still pan and zoom smoothly.

import type { CoreClient } from "./client";
import type { Camera, CameraOp, FrameEvent, HitItem, LayerInfo } from "./protocol";

/** Uniform scale + translation in CSS pixels: p' = s*p + t. */
interface Affine {
  s: number;
  tx: number;
  ty: number;
}

const compose = (a: Affine, b: Affine): Affine => ({ s: b.s * a.s, tx: b.s * a.tx + b.tx, ty: b.s * a.ty + b.ty });
const IDENTITY: Affine = { s: 1, tx: 0, ty: 0 };

export interface ViewCallbacks {
  onFrame?(frame: FrameEvent): void;
  onPick?(item: HitItem | null, highlightedNet: number): void;
  onCursor?(worldNm: { x: number; y: number } | null): void;
}

export class BoardView {
  readonly canvas: HTMLCanvasElement;
  layers: LayerInfo[] = [];
  camera: Camera | null = null;
  highlightedNet = 0;

  private seq = 0;
  private pending: { seq: number; t: Affine }[] = [];
  private dpr = Math.max(1, window.devicePixelRatio || 1);
  private size = { w: 0, h: 0 };
  private resizeQueued = false;
  private readonly observer: ResizeObserver;
  private readonly unsubscribe: () => void;

  private constructor(
    private readonly client: CoreClient,
    private readonly host: HTMLElement,
    private readonly callbacks: ViewCallbacks,
  ) {
    this.canvas = document.createElement("canvas");
    this.canvas.className = "board-canvas";
    host.replaceChildren(this.canvas);
    this.unsubscribe = client.on("kicadweb.viewer.v1.Frame", (f) => this.frameDrawn(f));
    this.observer = new ResizeObserver(() => this.queueResize());
    this.bindInput();
  }

  /** Show a loaded board in @a host (replacing whatever canvas was there). */
  static async attach(client: CoreClient, host: HTMLElement, board: number, callbacks: ViewCallbacks = {}) {
    const view = new BoardView(client, host, callbacks);
    const { w, h } = view.pixelSize();
    view.size = { w, h };
    const offscreen = view.canvas.transferControlToOffscreen();
    const res = await client.request("kicadweb.viewer.v1.Attach", { board, canvas: offscreen, width: w, height: h }, [
      offscreen,
    ]);
    view.layers = res.layers;
    view.camera = res.camera;
    view.observer.observe(host);
    return view;
  }

  dispose() {
    this.observer.disconnect();
    this.unsubscribe();
    this.canvas.remove();
  }

  fit(): number {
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

  async setLayerVisible(layer: number, visible: boolean) {
    const l = this.layers.find((x) => x.id === layer);
    if (l) l.visible = visible;
    await this.client.request("kicadweb.viewer.v1.SetLayerVisible", { layer, visible });
  }

  async highlightNet(net: number) {
    this.highlightedNet = net;
    await this.client.request("kicadweb.viewer.v1.HighlightNet", { net });
  }

  /** Hit test at a CSS-pixel point; highlights the item's net (or clears the highlight). */
  async pick(cssX: number, cssY: number) {
    const { x, y } = this.toCanvasPixels(cssX, cssY);
    const { item } = await this.client.request("kicadweb.viewer.v1.HitTest", { x, y });
    const net = item && item.net > 0 && item.net !== this.highlightedNet ? item.net : 0;
    await this.highlightNet(net);
    this.callbacks.onPick?.(item, net);
    return item;
  }

  private cameraOp(op: CameraOp, t: Affine): number {
    op.seq = ++this.seq;
    this.client.notify("kicadweb.viewer.v1.Camera", op);
    if (op.op !== "fit") {
      this.pending.push({ seq: op.seq, t });
      this.applyPending();
    }
    return op.seq;
  }

  private frameDrawn(frame: FrameEvent) {
    this.camera = frame.camera;
    this.pending = this.pending.filter((p) => p.seq > frame.seq);
    this.applyPending();
    this.callbacks.onFrame?.(frame);
  }

  private applyPending() {
    const t = this.pending.reduce((acc, p) => compose(acc, p.t), IDENTITY);
    this.canvas.style.transform =
      t.s === 1 && t.tx === 0 && t.ty === 0 ? "" : `matrix(${t.s}, 0, 0, ${t.s}, ${t.tx}, ${t.ty})`;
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
    return { x: c.centerX + (x - c.width / 2) * c.nmPerPixel, y: c.centerY + (y - c.height / 2) * c.nmPerPixel };
  }

  private pixelSize() {
    const r = this.host.getBoundingClientRect();
    this.dpr = Math.max(1, window.devicePixelRatio || 1);
    return { w: Math.max(1, Math.round(r.width * this.dpr)), h: Math.max(1, Math.round(r.height * this.dpr)) };
  }

  private queueResize() {
    if (this.resizeQueued) return;
    this.resizeQueued = true;
    requestAnimationFrame(async () => {
      this.resizeQueued = false;
      const { w, h } = this.pixelSize();
      if (w === this.size.w && h === this.size.h) return;
      this.size = { w, h };
      await this.client.request("kicadweb.viewer.v1.Resize", { width: w, height: h });
    });
  }

  private bindInput() {
    const c = this.canvas;
    let drag: { id: number; x: number; y: number; sx: number; sy: number; button: number; moved: boolean } | null = null;
    const local = (e: { clientX: number; clientY: number }) => {
      const r = this.host.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    c.addEventListener("pointerdown", (e) => {
      c.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, button: e.button, moved: false };
    });
    c.addEventListener("pointermove", (e) => {
      const p = local(e);
      this.callbacks.onCursor?.(this.worldAt(p.x, p.y));
      if (!drag || drag.id !== e.pointerId) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 4) drag.moved = true;
      if (drag.moved) {
        this.pan(e.clientX - drag.x, e.clientY - drag.y);
        drag.x = e.clientX;
        drag.y = e.clientY;
      }
    });
    const end = (e: PointerEvent) => {
      if (!drag || drag.id !== e.pointerId) return;
      const d = drag;
      drag = null;
      if (!d.moved && d.button === 0) {
        const p = local(e);
        void this.pick(p.x, p.y);
      }
    };
    c.addEventListener("pointerup", end);
    c.addEventListener("pointercancel", (e) => {
      if (drag?.id === e.pointerId) drag = null;
    });
    c.addEventListener("pointerleave", () => this.callbacks.onCursor?.(null));
    c.addEventListener("contextmenu", (e) => e.preventDefault());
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
