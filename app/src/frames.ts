// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A Worker's canvases: the frame loop between KiCad's viewers (the core's, core.worker.ts; the Gerber viewer's,
// gerber/gerber.worker.ts) and the page's BoardView (view.ts).
//
// Camera ops arrive as notifications and only mark the frame dirty; one frame per animation tick draws everything that
// accumulated, so a slow frame never queues up a backlog of frames.
//
// Each frame leaves as an ImageBitmap (transferToImageBitmap, in the task that drew it) inside the Frame event, with the
// camera it was drawn with and the newest camera op it includes. The UI shows the image and drops the CSS transform for
// those ops in one task, so image and transform always change in the same rendering update. (The canvas used to be the
// page's, transferred here: the Worker then presented on its own schedule and the UI moved the transform when the
// separate Frame message landed, so for a frame or two a zoom showed twice or not at all.)
//
// Two renderers (protocol.ts Renderer): KiCad's Cairo GAL renders into a pixel buffer that is blitted into a 2D canvas,
// or KiCad's GPU canvas (GAL_MODERN) draws on WebGPU straight into the canvas, its render loop running one step per frame
// on this thread (placement A, gpu.ts). Any WebGPU failure tells the UI (RendererLost), which attaches again with Cairo.

/// <reference lib="webworker" />

import { createGpu, readCanvas, withGpuErrors, type GpuState } from "./gpu";
import type { Camera, CameraOp, Events, FrameStats, Notifications, Renderer, Surface } from "./protocol";

declare const self: DedicatedWorkerGlobalScope;

/** The viewer calls both modules have (core-harness/src/embind.cpp, gerber_embind.cpp). */
export interface CanvasCore {
  setPointerReach(density: number, reach: number): void;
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
}

/**
 * One canvas: the board's or the schematic's (protocol.ts Surface). Each has its own viewer in the module, its own
 * canvas, camera ops and frames; one animation tick draws every canvas that changed.
 */
export interface CanvasState {
  id: Surface;
  viewer: number;
  /** What the viewer draws into; never on screen: each frame leaves as an ImageBitmap. */
  canvas: OffscreenCanvas | null;
  ctx: OffscreenCanvasRenderingContext2D | null;
  image: ImageData | null;
  /** Newest camera op applied (the UI numbers them page-wide; only ever grows). */
  lastSeq: number;
  /** A frame is due at the next tick (forced: even if the module thinks nothing changed). */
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
}

export const newCanvas = (id: Surface): CanvasState => ({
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
});

type Emit = <T extends keyof Events>(type: T, payload: Events[T], transfer?: Transferable[]) => void;

/** A frame the module just drew: present() it in the same task. */
interface Drawn {
  stats: FrameStats;
  blitMs: number;
}

const raf: (cb: () => void) => void =
  typeof self.requestAnimationFrame === "function"
    ? (cb) => self.requestAnimationFrame(() => cb())
    : (cb) => setTimeout(cb, 0);

export class Frames<S extends CanvasState> {
  private frameCount = 0;
  private scheduled = false;
  /** The WebGPU device (made on first use) and, once WebGPU failed, why: it is not tried again. */
  private gpu: GpuState | null = null;
  private gpuUnavailable: string | null = null;
  private nextCanvasKey = 1;
  // (Fields, not parameter properties: scripts/ runs the worker's code in plain Node, which only strips types)
  /** The module, once it has started. */
  private readonly core: () => CanvasCore | null;
  /** Every canvas there is now. */
  private readonly canvases: () => S[];
  private readonly emit: Emit;

  constructor(core: () => CanvasCore | null, canvases: () => S[], emit: Emit) {
    this.core = core;
    this.canvases = canvases;
    this.emit = emit;
  }

  private need(): CanvasCore {
    const c = this.core();
    if (!c) throw new Error("core not initialised");
    return c;
  }

  camera(s: S): Camera {
    if (!s.viewer) throw new Error(`no viewer attached (${s.id})`);
    return JSON.parse(this.need().viewerCamera(s.viewer)) as Camera;
  }

  schedule(s: S, force = false) {
    s.due = true;
    s.force ||= force;
    if (this.scheduled) return;
    this.scheduled = true;
    raf(() => {
      this.scheduled = false;
      if (!this.core()) return;
      for (const canvas of this.canvases()) {
        if (!canvas.due) continue;
        const f = canvas.viewer ? this.draw(canvas, canvas.force) : null;
        canvas.due = false;
        canvas.force = false;
        if (f) this.present(canvas, f);
        // After the Frame event (or with none: the module had nothing new to draw)
        for (const answer of canvas.whenDrawn.splice(0)) answer();
      }
    });
  }

  /**
   * A new viewer in place of the canvas's old one, made by @a create (with a canvas's key: WebGPU's; 0 when it can't be
   * made, and @a gpuError says why). attached() follows once what the page had set is set again.
   * @returns the old viewer's camera, and why WebGPU was asked for but Cairo draws.
   */
  async attach(s: S, p: { width: number; height: number; renderer: Renderer }, create: (key?: number) => number, gpuError: () => string) {
    const c = this.need();
    const previous = s.viewer ? this.camera(s) : null;
    if (s.viewer) c.viewerFree(s.viewer);
    // Camera ops are held from here until the new viewer is up (WebGPU's setup awaits)
    s.viewer = 0;
    this.dropCanvas(s);
    s.canvas = new OffscreenCanvas(p.width, p.height);
    s.ctx = null;
    s.image = null;
    s.rendererLostSent = false;

    let fallback: string | undefined;
    s.renderer = "cairo";
    if (p.renderer === "webgpu") {
      const v = await this.attachGpu(c, s, create, gpuError);
      if (typeof v === "number") {
        s.viewer = v;
        s.renderer = "webgpu";
      } else {
        fallback = v;
      }
    }
    if (!s.viewer) {
      this.resizeCanvas(s, p.width, p.height);
      s.viewer = create();
    }
    return { previous, fallback };
  }

  /** The viewer attach() made has all the page set: the camera ops that waited, and its first frame. */
  attached(s: S) {
    const held = s.heldOps;
    s.heldOps = [];
    for (const op of held) this.applyCamera(s, op);
    this.schedule(s, true);
    return { viewer: s.viewer, camera: this.camera(s), renderer: s.renderer, gpu: s.renderer === "webgpu" ? this.gpu?.name : undefined };
  }

  /** The canvas's viewer is gone (its document closed): nothing more is drawn for it. */
  forget(s: S) {
    this.dropCanvas(s);
    for (const answer of s.whenDrawn.splice(0)) answer();
  }

  applyReach({ density, reach }: Notifications["sharedcopper.viewer.v1.PointerReach"]) {
    this.need().setPointerReach(density, reach);
  }

  applyCamera(s: S, op: CameraOp) {
    const c = this.need();
    const v = s.viewer;
    if (!v) {
      s.heldOps.push(op);
      return;
    }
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
    this.schedule(s);
  }

  resize(s: S, width: number, height: number) {
    this.resizeCanvas(s, width, height);
    this.need().viewerResize(s.viewer, width, height);
    this.schedule(s, true);
  }

  setViewport(s: S, p: { x0: number; y0: number; nmPerPixel: number; width: number; height: number }): Camera {
    const c = this.need();
    this.resizeCanvas(s, p.width, p.height);
    c.viewerResize(s.viewer, p.width, p.height);
    c.viewerSetViewport(s.viewer, p.x0, p.y0, p.nmPerPixel);
    this.schedule(s, true);
    return this.camera(s);
  }

  /** Once the frame for everything answered so far has left (at once when none is due). */
  whenDrawn(s: S): Promise<Record<string, never>> | Record<string, never> {
    if (!s.due) return {};
    return new Promise((resolve) => s.whenDrawn.push(() => resolve({})));
  }

  /** What the canvas shows, drawn now: its pixels, and what that took. */
  async snapshot(s: S): Promise<{ width: number; height: number; rgba: ArrayBuffer; stats: FrameStats; wallMs: number }> {
    const c = this.need();
    const v = s.viewer;
    const t = performance.now();
    const f = this.draw(s, true);
    if (s.renderer === "webgpu" && this.gpu && s.canvas) {
      if (!f) throw new Error(`the GPU canvas did not draw (${this.gpuUnavailable ?? "no frame"})`);
      // The readback's copy is submitted before readCanvas first awaits, in the task that drew the frame, and so before
      // present() takes the canvas's texture; the wall time includes the GPU's work and the readback
      const reading = readCanvas(this.gpu, s.canvas);
      this.present(s, f);
      const frame = await reading;
      const wallMs = performance.now() - t;
      return { width: frame.width, height: frame.height, rgba: frame.rgba.buffer as ArrayBuffer, stats: JSON.parse(c.viewerFrameStats(v)) as FrameStats, wallMs };
    }
    const wallMs = performance.now() - t;
    const { width, height } = this.camera(s);
    if (f) this.present(s, f);
    return { width, height, rgba: c.viewerPixels(v).slice().buffer as ArrayBuffer, stats: JSON.parse(c.viewerFrameStats(v)) as FrameStats, wallMs };
  }

  private dropCanvas(s: S) {
    if (this.gpu && s.canvasKey) delete this.gpu.canvases[s.canvasKey];
    s.canvasKey = 0;
  }

  private resizeCanvas(s: S, width: number, height: number) {
    // The GPU canvas sizes its canvas itself when it renders
    if (!s.canvas || s.renderer !== "cairo") return;
    s.canvas.width = width;
    s.canvas.height = height;
    s.ctx = s.canvas.getContext("2d", { alpha: false });
    s.image = new ImageData(width, height);
  }

  /** The GPU canvas cannot go on: the UI attaches a new canvas, which falls back to Cairo. */
  private gpuFailed(reason: string) {
    this.gpuUnavailable ??= reason;
    for (const s of this.canvases()) {
      if (s.renderer !== "webgpu" || s.rendererLostSent || !s.viewer) continue;
      s.rendererLostSent = true;
      this.emit("sharedcopper.core.v1.Log", { level: "warn", text: `WebGPU renderer stopped (${s.id}): ${reason}; falling back to Cairo` });
      this.emit("sharedcopper.viewer.v1.RendererLost", { reason, surface: s.id });
    }
  }

  /**
   * Draw if dirty: Cairo blits its pixels into the canvas, WebGPU has rendered into it already.
   * Returns the module's stats when a frame was drawn; present() it in the same task.
   */
  private draw(s: S, force: boolean): Drawn | null {
    const c = this.need();
    if (s.renderer === "webgpu" && (this.gpu?.lost || s.rendererLostSent)) return null;
    if (!c.viewerRender(s.viewer, force)) {
      // The render loop lost its device (a present reported it), which the GPUDevice may not show
      if (s.renderer === "webgpu" && c.viewerBackend(s.viewer) === "webgpu-lost") this.gpuFailed("the GPU canvas lost its device");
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
   * Send the frame just drawn to the UI: the canvas's image as an ImageBitmap, with the camera it was drawn with and the
   * newest camera op it includes. In the task that drew it (a WebGPU canvas's texture is taken here; the next frame gets
   * a fresh one).
   */
  private present(s: S, f: Drawn) {
    if (!s.canvas) return;
    const t = performance.now();
    const bitmap = s.canvas.transferToImageBitmap();
    const frame = ++this.frameCount;
    this.emit(
      "sharedcopper.viewer.v1.Frame",
      { surface: s.id, seq: s.lastSeq, frame, stats: f.stats, blitMs: f.blitMs + performance.now() - t, camera: this.camera(s), bitmap },
      [bitmap],
    );
    if (s.renderer === "webgpu" && this.gpu) {
      // The GPU's time and errors arrive when it is done; the frame above did not wait for them
      const done = performance.now();
      const g = this.gpu;
      const errorsBefore = g.errors;
      void g.device.queue.onSubmittedWorkDone().then(() => {
        if (g.errors > errorsBefore) this.gpuFailed(g.lastError ?? "WebGPU error");
        this.emit("sharedcopper.viewer.v1.FrameGpu", { frame, gpuMs: performance.now() - done });
      });
    }
  }

  /** A GPU viewer drawing into the canvas (made by @a create with the canvas's key), or why there cannot be one. */
  private async attachGpu(c: CanvasCore, s: S, create: (key: number) => number, error: () => string): Promise<number | string> {
    if (this.gpuUnavailable) return this.gpuUnavailable;
    if (!s.canvas) return "no canvas";
    if (!this.gpu || this.gpu.lost) {
      const g = await createGpu(
        (level, text) => this.emit("sharedcopper.core.v1.Log", { level, text }),
        (reason) => this.gpuFailed(`device lost: ${reason}`),
      );
      if (typeof g === "string") {
        this.gpuUnavailable = g;
        return g;
      }
      this.gpu = g;
      (c as CanvasCore & { sharedCopperGpu?: GpuState }).sharedCopperGpu = g;
    }
    const gpu = this.gpu;
    const key = this.nextCanvasKey++;
    gpu.canvases[key] = s.canvas;
    // The GPU canvas makes its pipelines here, whose errors WebGPU reports only asynchronously
    const { result: v, error: failed } = await withGpuErrors(gpu, () => create(key));
    if (!v || failed) {
      if (v) c.viewerFree(v);
      delete gpu.canvases[key];
      this.gpuUnavailable = `the GPU canvas failed: ${failed ?? error()}`;
      return this.gpuUnavailable;
    }
    s.canvasKey = key;
    return v;
  }
}
