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
import type {
  BoardStats,
  Camera,
  CameraOp,
  Envelope,
  Events,
  FrameStats,
  LayerInfo,
  Renderer,
  RequestOf,
  Requests,
  RequestType,
  ResponseOf,
  ViewerOptions,
} from "./protocol";

declare const self: DedicatedWorkerGlobalScope;

/** The Embind surface of kicad-web-core.mjs we use (core-harness/src/embind.cpp). */
interface KiCadCore {
  FS: {
    mkdirTree(path: string): void;
    writeFile(path: string, data: string | Uint8Array): void;
  };
  init(configJson: string): number;
  version(): string;
  setEnv(name: string, value: string): void;
  loadBoardNamed(pcb: Uint8Array, pro: Uint8Array | null, stem: string): number;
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
  viewerHighlight(viewer: number): string;
  viewerConfigure(viewer: number, json: string): void;
  saveBoard(board: number): Uint8Array;
  collabSave(board: number): Uint8Array;
  listItems(board: number, cls: string, limit: number): string;
  collabApply(board: number, opsJson: string, capture: boolean): string;
  collabStateOf(board: number, kiid: string): string;
  collabFingerprint(board: number, kiid: string): string;
  editDragBegin(board: number, kiidsJson: string): string;
  editDragMove(board: number, dx: number, dy: number): void;
  editDragEnd(board: number): string;
  editDragCancel(board: number): void;
  editDelete(board: number, kiidsJson: string): string;
  editSetProps(board: number, kiid: string, valuesJson: string): string;
  itemInfo(board: number, kiid: string): string;
  listRatsnest(board: number, limit: number): string;
  listLocalRatsnest(board: number): string;
  listDecouplingLinks(board: number): string;
  decouplingCandidates(board: number): string;
  editSetFields(board: number, changesJson: string): string;
  viewerSetGrid(viewer: number, sx: number, sy: number, ox: number, oy: number, snap: boolean, visible: boolean): void;
  viewerSetActiveLayer(viewer: number, layer: number): void;
  routerStart(board: number, x: number, y: number, layer: number, mods: number): string;
  routerMove(board: number, x: number, y: number, mods: number): string;
  routerClick(board: number, x: number, y: number, mods: number): string;
  routerFinish(board: number): string;
  routerCancel(board: number): string;
  routerUndoSegment(board: number): string;
  routerSwitchLayer(board: number, layer: number): string;
  routerPlaceVia(board: number, type: number): string;
  routerFlipPosture(board: number): string;
  routerConfigure(board: number, json: string): string;
  routerInfo(board: number): string;
  routerDragBegin(board: number, x: number, y: number, freeAngle: boolean, mods: number): string;
  routerDragMove(board: number, x: number, y: number, mods: number): string;
  routerDragEnd(board: number, x: number, y: number, mods: number): string;
  routerDragCancel(board: number): string;
  listNets(board: number): string;
  zoneDefaults(board: number, layer: number): string;
  zoneInfo(board: number, kiid: string): string;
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
  footprintPreview(libDir: string, name: string): string;
  editAddFootprint(board: number, libDir: string, name: string, x: number, y: number, optsJson: string): string;
  editExchangeFootprints(board: number, libRoot: string, requestJson: string): string;
  footprintInfo(board: number, kiidOrRef: string): string;
  footprintLibId(board: number, kiid: string): string;
  editRotate(board: number, kiidsJson: string, degrees: number): string;
  editFlip(board: number, kiidsJson: string): string;
  editCopy(board: number, kiidsJson: string): string;
  editPaste(board: number, text: string, x: number, y: number): string;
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
  selectionSet(board: number, kiidsJson: string): string;
  selectionGet(board: number): string;
  selectionForAction(board: number, action: string, x: number, y: number): string;
  selectionEndAction(board: number): string;
  selectionCandidates(board: number, x: number, y: number): string;
}

/** Footprint libraries already written into the virtual FS (/fplib/<lib>.pretty). */
const fplibs = new Map<string, number>();
const FPLIB_ROOT = "/fplib";
const libDir = (lib: string) => `${FPLIB_ROOT}/${lib}.pretty`;

let core: KiCadCore | null = null;
let board = 0;
let viewer = 0;
/** What the viewer draws into; never on screen: each frame leaves as an ImageBitmap. */
let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;
let image: ImageData | null = null;
/** Newest camera op applied (the UI numbers them; only ever grows). */
let lastSeq = 0;
let frameCount = 0;
let frameScheduled = false;
let forceFrame = false;
/** Camera ops that arrived while a viewer was being attached: applied to the new one. */
let heldOps: CameraOp[] = [];

let renderer: Renderer = "cairo";
/** The WebGPU device (made on first use) and, once WebGPU failed, why: it is not tried again. */
let gpu: GpuState | null = null;
let gpuUnavailable: string | null = null;
/** Key of the canvas the GPU viewer draws into, in gpu.canvases. */
let canvasKey = 0;
let nextCanvasKey = 1;
let rendererLostSent = false;

/** What the UI set on the viewer, replayed when it attaches a new canvas for the same board. */
const viewerState = {
  layers: new Map<number, boolean>(),
  preview: -1,
  net: 0,
  options: {} as ViewerOptions,
};

function resetViewerState() {
  viewerState.layers.clear();
  viewerState.preview = -1;
  viewerState.net = 0;
  viewerState.options = {};
}

const raf: (cb: () => void) => void =
  typeof self.requestAnimationFrame === "function"
    ? (cb) => self.requestAnimationFrame(() => cb())
    : (cb) => setTimeout(cb, 0);

function need(): KiCadCore {
  if (!core) throw new Error("core not initialised");
  return core;
}

function needViewer(): number {
  if (!viewer) throw new Error("no viewer attached");
  return viewer;
}

function emit<T extends keyof Events>(type: T, payload: Events[T], transfer: Transferable[] = []) {
  self.postMessage({ id: 0, type, payload } satisfies Envelope, transfer);
}

function needBoard(): number {
  if (!board) throw new Error("no board open");
  return board;
}

/** Run an edit in the core and redraw: edits move items in the view through the commit. */
function edit<T>(fn: (c: KiCadCore, b: number) => string): T {
  const r = JSON.parse(fn(need(), needBoard())) as T;
  scheduleFrame();
  return r;
}

function camera(): Camera {
  return JSON.parse(need().viewerCamera(needViewer())) as Camera;
}

function layers(): LayerInfo[] {
  return JSON.parse(need().viewerLayers(needViewer())) as LayerInfo[];
}

/** The GPU canvas cannot go on: the UI attaches a new canvas, which falls back to Cairo. */
function gpuFailed(reason: string) {
  gpuUnavailable ??= reason;
  if (renderer !== "webgpu" || rendererLostSent) return;
  rendererLostSent = true;
  emit("kicadweb.core.v1.Log", { level: "warn", text: `WebGPU renderer stopped: ${reason}; falling back to Cairo` });
  emit("kicadweb.viewer.v1.RendererLost", { reason });
}

/**
 * Draw if dirty: Cairo blits its pixels into the canvas, WebGPU has rendered into it already.
 * Returns the core stats when a frame was drawn; present() it in the same task.
 */
function drawFrame(force: boolean): { stats: FrameStats; blitMs: number } | null {
  const c = need();
  if (renderer === "webgpu" && (gpu?.lost || rendererLostSent)) return null;
  if (!c.viewerRender(viewer, force)) {
    // The render loop lost its device (a present reported it), which the GPUDevice may not show
    if (renderer === "webgpu" && c.viewerBackend(viewer) === "webgpu-lost") gpuFailed("the GPU canvas lost its device");
    return null;
  }
  const t = performance.now();
  if (renderer === "cairo" && ctx && image) {
    image.data.set(c.viewerPixels(viewer));
    ctx.putImageData(image, 0, 0);
  }
  return { stats: JSON.parse(c.viewerFrameStats(viewer)) as FrameStats, blitMs: performance.now() - t };
}

/**
 * Send the frame just drawn to the UI: the canvas's image as an ImageBitmap, with the camera it was
 * drawn with and the newest camera op it includes. In the task that drew it (a WebGPU canvas's
 * texture is taken here; the next frame gets a fresh one).
 */
function present(f: { stats: FrameStats; blitMs: number }) {
  if (!canvas) return;
  const t = performance.now();
  const bitmap = canvas.transferToImageBitmap();
  const frame = ++frameCount;
  emit(
    "kicadweb.viewer.v1.Frame",
    { seq: lastSeq, frame, stats: f.stats, blitMs: f.blitMs + performance.now() - t, camera: camera(), bitmap },
    [bitmap],
  );
  if (renderer === "webgpu" && gpu) {
    // The GPU's time and errors arrive when it is done; the frame above did not wait for them
    const done = performance.now();
    const errorsBefore = gpu.errors;
    const g = gpu;
    void g.device.queue.onSubmittedWorkDone().then(() => {
      if (g.errors > errorsBefore) gpuFailed(g.lastError ?? "WebGPU error");
      emit("kicadweb.viewer.v1.FrameGpu", { frame, gpuMs: performance.now() - done });
    });
  }
}

function scheduleFrame(force = false) {
  forceFrame ||= force;
  if (frameScheduled) return;
  frameScheduled = true;
  raf(() => {
    frameScheduled = false;
    if (!core || !viewer) return;
    const f = drawFrame(forceFrame);
    forceFrame = false;
    if (f) present(f);
  });
}

function resizeCanvas(width: number, height: number) {
  // The GPU canvas sizes its canvas itself when it renders
  if (!canvas || renderer !== "cairo") return;
  canvas.width = width;
  canvas.height = height;
  ctx = canvas.getContext("2d", { alpha: false });
  image = new ImageData(width, height);
}

/** A GPU viewer drawing into the current canvas, or why there cannot be one. */
async function attachGpu(c: KiCadCore, b: number, width: number, height: number): Promise<number | string> {
  if (gpuUnavailable) return gpuUnavailable;
  if (!canvas) return "no canvas";
  if (!gpu || gpu.lost) {
    const g = await createGpu(
      (level, text) => emit("kicadweb.core.v1.Log", { level, text }),
      (reason) => gpuFailed(`device lost: ${reason}`),
    );
    if (typeof g === "string") {
      gpuUnavailable = g;
      return g;
    }
    gpu = g;
    (c as KiCadCore & { kicadWebGpu?: GpuState }).kicadWebGpu = g;
  }
  const key = nextCanvasKey++;
  gpu.canvases[key] = canvas;
  // The GPU canvas makes its pipelines here, whose errors WebGPU reports only asynchronously
  const { result: v, error } = await withGpuErrors(gpu, () => c.viewerCreateGpu(b, width, height, key));
  if (!v || error) {
    if (v) c.viewerFree(v);
    delete gpu.canvases[key];
    gpuUnavailable = `the GPU canvas failed: ${error ?? c.viewerGpuError()}`;
    return gpuUnavailable;
  }
  canvasKey = key;
  return v;
}

/** Re-apply what the UI set on the previous viewer of the board, and its camera. */
function restoreViewer(c: KiCadCore, previous: Camera | null, width: number, height: number) {
  if (Object.keys(viewerState.options).length) c.viewerConfigure(viewer, JSON.stringify(viewerState.options));
  for (const [layer, visible] of viewerState.layers) c.viewerSetLayerVisible(viewer, layer, visible);
  if (viewerState.preview >= 0) c.viewerPreviewLayer(viewer, viewerState.preview);
  if (viewerState.net > 0) c.viewerHighlightNet(viewer, viewerState.net);
  if (previous) {
    const nmpp = previous.nmPerPixel;
    c.viewerSetViewport(viewer, previous.centerX - (width / 2) * nmpp, previous.centerY - (height / 2) * nmpp, nmpp);
  }
}

async function loadFonts(c: KiCadCore, fontsUrl: string): Promise<number> {
  // Optional: a manifest.json listing font files next to it (scripts/app-assets.sh).
  const res = await fetch(new URL("manifest.json", fontsUrl));
  if (!res.ok) return 0;
  const files = (await res.json()) as string[];
  c.FS.mkdirTree("/fonts");
  await Promise.all(
    files.map(async (f) => {
      const r = await fetch(new URL(f, fontsUrl));
      if (r.ok) c.FS.writeFile(`/fonts/${f}`, new Uint8Array(await r.arrayBuffer()));
    }),
  );
  c.setEnv("KICAD_WEB_FONT_DIRS", "/fonts");
  return files.length;
}

const handlers: { [T in RequestType]: (p: RequestOf<T>) => Promise<ResponseOf<T>> | ResponseOf<T> } = {
  async "kicadweb.core.v1.Init"({ coreUrl, fontsUrl, threads, loseGpuAt }) {
    let t = performance.now();
    const mod = (await import(/* @vite-ignore */ coreUrl)) as { default: () => Promise<KiCadCore> };
    const c = await mod.default();
    const moduleMs = performance.now() - t;

    // Same pinned configuration as the M0 comparisons: no global libraries, a thread cap.
    const cfg = "/home/web_user/.config/kicad";
    for (const dir of [cfg, `${cfg}/10.99`]) {
      c.FS.mkdirTree(dir);
      c.FS.writeFile(`${dir}/kicad_advanced`, `MaximumThreads=${threads ?? 8}\n`);
      c.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
      c.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
    }
    const fonts = fontsUrl ? await loadFonts(c, fontsUrl).catch(() => 0) : 0;

    t = performance.now();
    // KiCad's render loop reads it at its first present
    if (loseGpuAt) c.setEnv("KICAD_RHI_LOSE_DEVICE", String(loseGpuAt));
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

  "kicadweb.board.v1.Open"({ name, pcb, pro }) {
    const c = need();
    const t = performance.now();
    const stem = name.replace(/\.kicad_pcb$/, "").replace(/[^A-Za-z0-9._ -]/g, "_") || "board";
    board = c.loadBoardNamed(new Uint8Array(pcb), pro ? new Uint8Array(pro) : null, stem);
    return { board, loadMs: performance.now() - t, stats: JSON.parse(c.stats(board)) as BoardStats };
  },

  "kicadweb.board.v1.Close"({ board: b }) {
    const c = need();
    c.editDragCancel(b);
    c.routerCancel(b);
    c.routerDragCancel(b);
    c.freeBoard(b); // frees its viewers too
    viewer = 0;
    heldOps = [];
    if (gpu && canvasKey) delete gpu.canvases[canvasKey];
    canvasKey = 0;
    canvas = null;
    resetViewerState();
    if (b === board) board = 0;
    return {};
  },

  "kicadweb.board.v1.Save"() {
    const data = need().collabSave(needBoard());
    return { data: data.slice().buffer };
  },

  "kicadweb.board.v1.List"({ class: cls, limit }) {
    return { items: JSON.parse(need().listItems(needBoard(), cls, limit ?? 0)) };
  },

  "kicadweb.collab.v1.Apply"({ ops, capture }) {
    return edit((c, b) => c.collabApply(b, JSON.stringify(ops), capture));
  },

  "kicadweb.collab.v1.StateOf"({ kiid }) {
    const r = JSON.parse(need().collabStateOf(needBoard(), kiid)) as { state: string } | null;
    return { state: r ? r.state : null };
  },

  "kicadweb.collab.v1.Fingerprint"({ kiid }) {
    return { fp: need().collabFingerprint(needBoard(), kiid) };
  },

  "kicadweb.edit.v1.DragBegin"({ kiids }) {
    return edit((c, b) => c.editDragBegin(b, JSON.stringify(kiids)));
  },

  "kicadweb.edit.v1.DragEnd"() {
    return edit((c, b) => c.editDragEnd(b));
  },

  "kicadweb.edit.v1.DragCancel"() {
    need().editDragCancel(needBoard());
    scheduleFrame();
    return {};
  },

  "kicadweb.edit.v1.Delete"({ kiids }) {
    return edit((c, b) => c.editDelete(b, JSON.stringify(kiids)));
  },

  "kicadweb.edit.v1.SetProps"({ kiid, values }) {
    return edit((c, b) => c.editSetProps(b, kiid, JSON.stringify(values)));
  },

  "kicadweb.edit.v1.SetFields"({ changes }) {
    return edit((c, b) => c.editSetFields(b, JSON.stringify(changes)));
  },

  "kicadweb.edit.v1.Rotate"({ kiids, degrees }) {
    return edit((c, b) => c.editRotate(b, JSON.stringify(kiids), degrees));
  },
  "kicadweb.edit.v1.Flip"({ kiids }) {
    return edit((c, b) => c.editFlip(b, JSON.stringify(kiids)));
  },
  "kicadweb.edit.v1.Copy"({ kiids }) {
    return JSON.parse(need().editCopy(needBoard(), JSON.stringify(kiids)));
  },
  "kicadweb.edit.v1.Paste"({ text, x, y }) {
    return edit((c, b) => c.editPaste(b, text, x, y));
  },
  "kicadweb.edit.v1.Align"({ kiids, mode, x, y }) {
    return edit((c, b) => c.editAlign(b, JSON.stringify(kiids), mode, x, y));
  },
  "kicadweb.edit.v1.Distribute"({ kiids, mode }) {
    return edit((c, b) => c.editDistribute(b, JSON.stringify(kiids), mode));
  },
  "kicadweb.edit.v1.PlacementBoxes"({ kiids }) {
    return { items: JSON.parse(need().placementBoxes(needBoard(), JSON.stringify(kiids))) };
  },
  "kicadweb.edit.v1.MoveExact"({ kiids, ...opts }) {
    return edit((c, b) => c.editMoveExact(b, JSON.stringify(kiids), JSON.stringify(opts)));
  },
  "kicadweb.edit.v1.PositionRelative"({ kiids, ...opts }) {
    return edit((c, b) => c.editPositionRelative(b, JSON.stringify(kiids), JSON.stringify(opts)));
  },
  "kicadweb.edit.v1.PositionRelativeInfo"({ kiids, reference }) {
    return JSON.parse(need().positionRelativeInfo(needBoard(), JSON.stringify(kiids), JSON.stringify(reference)));
  },
  "kicadweb.edit.v1.CreateArray"({ kiids, ...opts }) {
    return edit((c, b) => c.editCreateArray(b, JSON.stringify(kiids), JSON.stringify(opts)));
  },
  "kicadweb.edit.v1.Polar"(req) {
    return JSON.parse(need().polarConvert(JSON.stringify(req)));
  },

  "kicadweb.edit.v1.ItemInfo"({ kiid }) {
    return { info: JSON.parse(need().itemInfo(needBoard(), kiid)) };
  },

  "kicadweb.board.v1.Ratsnest"({ limit }) {
    return { edges: JSON.parse(need().listRatsnest(needBoard(), limit ?? 0)) };
  },

  "kicadweb.board.v1.DecouplingLinks"() {
    return { links: JSON.parse(need().listDecouplingLinks(needBoard())) };
  },

  "kicadweb.board.v1.DecouplingCandidates"() {
    return JSON.parse(need().decouplingCandidates(needBoard()));
  },

  "kicadweb.board.v1.MoveFeedback"() {
    const c = need();
    return {
      lines: JSON.parse(c.listLocalRatsnest(needBoard())),
      highlight: JSON.parse(c.viewerHighlight(needViewer())),
    };
  },

  "kicadweb.viewer.v1.SetGrid"({ size, origin, snap, visible }) {
    need().viewerSetGrid(needViewer(), size[0], size[1], origin[0], origin[1], snap, visible);
    scheduleFrame(true);
    return {};
  },

  "kicadweb.viewer.v1.SetActiveLayer"({ layer }) {
    need().viewerSetActiveLayer(needViewer(), layer);
    scheduleFrame(true);
    return {};
  },

  "kicadweb.router.v1.Start"({ x, y, layer, mods }) {
    return edit((c, b) => c.routerStart(b, x, y, layer, mods ?? 0));
  },
  "kicadweb.router.v1.Move"({ x, y, mods }) {
    return edit((c, b) => c.routerMove(b, x, y, mods ?? 0));
  },
  "kicadweb.router.v1.Click"({ x, y, mods }) {
    return edit((c, b) => c.routerClick(b, x, y, mods ?? 0));
  },
  "kicadweb.router.v1.Finish"() {
    return edit((c, b) => c.routerFinish(b));
  },
  "kicadweb.router.v1.Cancel"() {
    return edit((c, b) => c.routerCancel(b));
  },
  "kicadweb.router.v1.UndoSegment"() {
    return edit((c, b) => c.routerUndoSegment(b));
  },
  "kicadweb.router.v1.SwitchLayer"({ layer }) {
    return edit((c, b) => c.routerSwitchLayer(b, layer));
  },
  "kicadweb.router.v1.PlaceVia"({ type }) {
    return edit((c, b) => c.routerPlaceVia(b, type));
  },
  "kicadweb.router.v1.FlipPosture"() {
    return edit((c, b) => c.routerFlipPosture(b));
  },
  "kicadweb.router.v1.Configure"(cfg) {
    return edit((c, b) => c.routerConfigure(b, JSON.stringify(cfg)));
  },
  "kicadweb.router.v1.Info"() {
    return edit((c, b) => c.routerInfo(b));
  },
  "kicadweb.router.v1.DragBegin"({ x, y, mods, freeAngle }) {
    return edit((c, b) => c.routerDragBegin(b, x, y, !!freeAngle, mods ?? 0));
  },
  "kicadweb.router.v1.DragMove"({ x, y, mods }) {
    return edit((c, b) => c.routerDragMove(b, x, y, mods ?? 0));
  },
  "kicadweb.router.v1.DragEnd"({ x, y, mods }) {
    return edit((c, b) => c.routerDragEnd(b, x, y, mods ?? 0));
  },
  "kicadweb.router.v1.DragCancel"() {
    return edit((c, b) => c.routerDragCancel(b));
  },

  async "kicadweb.fplib.v1.Ensure"({ url, lib }) {
    const c = need();
    const have = fplibs.get(lib);
    if (have !== undefined) return { count: have, cached: true };
    const res = await fetch(url);
    if (!res.ok) throw new Error(`library ${lib}: HTTP ${res.status}`);
    const bundle = (await res.json()) as { footprints: Record<string, string> };
    c.FS.mkdirTree(libDir(lib));
    const names = Object.keys(bundle.footprints);
    for (const name of names) c.FS.writeFile(`${libDir(lib)}/${name}.kicad_mod`, bundle.footprints[name]);
    fplibs.set(lib, names.length);
    return { count: names.length, cached: false };
  },
  "kicadweb.fplib.v1.Preview"({ lib, name }) {
    return { preview: JSON.parse(need().footprintPreview(libDir(lib), name)) };
  },
  "kicadweb.edit.v1.AddFootprint"({ lib, name, x, y, rotation, side }) {
    return edit((c, b) => c.editAddFootprint(b, libDir(lib), name, x, y, JSON.stringify({ lib, rotation: rotation ?? 0, side: side ?? "front" })));
  },
  "kicadweb.edit.v1.UpdateFootprint"({ kiid }) {
    return edit((c, b) => c.editExchangeFootprints(b, FPLIB_ROOT, JSON.stringify({ mode: "update", exchanges: [{ kiid }] })));
  },
  "kicadweb.edit.v1.ExchangeFootprints"(request) {
    return edit((c, b) => c.editExchangeFootprints(b, FPLIB_ROOT, JSON.stringify(request)));
  },
  "kicadweb.edit.v1.FootprintInfo"(who) {
    return { info: JSON.parse(need().footprintInfo(needBoard(), "kiid" in who ? who.kiid : who.ref)) };
  },
  "kicadweb.edit.v1.FootprintLibId"({ kiid }) {
    return { id: JSON.parse(need().footprintLibId(needBoard(), kiid)) };
  },

  "kicadweb.board.v1.Nets"() {
    return { nets: JSON.parse(need().listNets(needBoard())) };
  },
  "kicadweb.zone.v1.Defaults"({ layer }) {
    return { settings: JSON.parse(need().zoneDefaults(needBoard(), layer)) };
  },
  "kicadweb.zone.v1.Info"({ kiid }) {
    return { info: JSON.parse(need().zoneInfo(needBoard(), kiid)) };
  },
  "kicadweb.zone.v1.DrawBegin"({ x, y, settings }) {
    return JSON.parse(need().zoneDrawBegin(needBoard(), x, y, JSON.stringify(settings)));
  },
  "kicadweb.zone.v1.DrawMove"({ x, y, mods }) {
    return JSON.parse(need().zoneDrawMove(needBoard(), x, y, mods ?? 0));
  },
  "kicadweb.zone.v1.DrawClick"({ x, y, mods }) {
    return edit((c, b) => c.zoneDrawClick(b, x, y, mods ?? 0));
  },
  "kicadweb.zone.v1.DrawUndo"() {
    return JSON.parse(need().zoneDrawUndo(needBoard()));
  },
  "kicadweb.zone.v1.DrawFinish"() {
    return edit((c, b) => c.zoneDrawFinish(b));
  },
  "kicadweb.zone.v1.DrawCancel"() {
    return JSON.parse(need().zoneDrawCancel(needBoard()));
  },
  "kicadweb.zone.v1.DrawMode"({ mode }) {
    return JSON.parse(need().zoneDrawMode(needBoard(), mode));
  },
  "kicadweb.zone.v1.SetSettings"({ kiid, settings, refill }) {
    return edit((c, b) => c.zoneSetSettings(b, kiid, JSON.stringify(settings), refill));
  },
  "kicadweb.zone.v1.SetOutline"({ kiid, outline, holes, refill }) {
    return edit((c, b) => c.zoneSetOutline(b, kiid, JSON.stringify({ outline, holes: holes ?? [] }), refill));
  },
  "kicadweb.zone.v1.Fill"({ kiids, unfill }) {
    return edit((c, b) => c.zoneFill(b, JSON.stringify(kiids), !!unfill));
  },

  // KiCad's selection tool in the core (selection.h); the core keeps the selection across canvases
  "kicadweb.select.v1.Configure"(cfg) {
    return edit((c, b) => c.selectionConfigure(b, JSON.stringify(cfg)));
  },
  "kicadweb.select.v1.Click"({ x, y, mods }) {
    return edit((c, b) => c.selectionClick(b, x, y, mods));
  },
  "kicadweb.select.v1.Disambiguate"({ x, y, mods }) {
    return edit((c, b) => c.selectionDisambiguate(b, x, y, mods));
  },
  "kicadweb.select.v1.Choose"(choice) {
    return edit((c, b) => c.selectionChoose(b, JSON.stringify(choice)));
  },
  "kicadweb.select.v1.Brighten"({ kiids }) {
    return edit((c, b) => c.selectionBrighten(b, JSON.stringify(kiids)));
  },
  "kicadweb.select.v1.DoubleClick"({ x, y, mods }) {
    return edit((c, b) => c.selectionDoubleClick(b, x, y, mods));
  },
  "kicadweb.select.v1.DragStart"({ x, y, mods }) {
    return edit((c, b) => c.selectionDragStart(b, x, y, mods));
  },
  "kicadweb.select.v1.AreaMove"({ x, y }) {
    return edit((c, b) => c.selectionAreaMove(b, x, y));
  },
  "kicadweb.select.v1.AreaEnd"({ x, y }) {
    return edit((c, b) => c.selectionAreaEnd(b, x, y));
  },
  "kicadweb.select.v1.Cancel"() {
    return edit((c, b) => c.selectionCancel(b));
  },
  "kicadweb.select.v1.Set"({ kiids }) {
    return edit((c, b) => c.selectionSet(b, JSON.stringify(kiids)));
  },
  "kicadweb.select.v1.Get"() {
    return JSON.parse(need().selectionGet(needBoard()));
  },
  "kicadweb.select.v1.ForAction"({ action, x, y }) {
    return edit((c, b) => c.selectionForAction(b, action, x, y));
  },
  "kicadweb.select.v1.EndAction"() {
    return edit((c, b) => c.selectionEndAction(b));
  },
  "kicadweb.select.v1.Candidates"({ x, y }) {
    return { items: JSON.parse(need().selectionCandidates(needBoard(), x, y)) };
  },

  async "kicadweb.viewer.v1.Attach"({ board: b, width, height, renderer: wanted }) {
    const c = need();
    // A new viewer for the board already shown keeps the view as the UI left it
    const previous = viewer ? camera() : null;
    if (viewer) c.viewerFree(viewer);
    // Camera ops are held from here until the new viewer is up (WebGPU's setup awaits)
    viewer = 0;
    if (gpu && canvasKey) delete gpu.canvases[canvasKey];
    canvasKey = 0;
    canvas = new OffscreenCanvas(width, height);
    ctx = null;
    image = null;
    rendererLostSent = false;

    let fallback: string | undefined;
    renderer = "cairo";
    if (wanted === "webgpu") {
      const v = await attachGpu(c, b, width, height);
      if (typeof v === "number") {
        viewer = v;
        renderer = "webgpu";
      } else {
        fallback = v;
      }
    }
    if (!viewer) {
      resizeCanvas(width, height);
      viewer = c.viewerCreate(b, width, height);
    }
    restoreViewer(c, previous, width, height);
    const held = heldOps;
    heldOps = [];
    for (const op of held) applyCamera(op);
    scheduleFrame(true);
    return {
      viewer,
      layers: layers(),
      camera: camera(),
      renderer,
      gpu: renderer === "webgpu" ? gpu?.name : undefined,
      fallback,
    };
  },

  "kicadweb.viewer.v1.Resize"({ width, height }) {
    resizeCanvas(width, height);
    need().viewerResize(needViewer(), width, height);
    scheduleFrame(true);
    return {};
  },

  "kicadweb.viewer.v1.Layers"() {
    return { layers: layers() };
  },

  "kicadweb.viewer.v1.SetLayerVisible"({ layer, visible }) {
    need().viewerSetLayerVisible(needViewer(), layer, visible);
    viewerState.layers.set(layer, visible);
    if (layer === viewerState.preview) viewerState.preview = -1;
    scheduleFrame();
    return {};
  },

  "kicadweb.viewer.v1.PreviewLayer"({ layer }) {
    need().viewerPreviewLayer(needViewer(), layer);
    viewerState.preview = layer;
    scheduleFrame();
    return {};
  },

  "kicadweb.viewer.v1.HitTest"({ x, y }) {
    const item = JSON.parse(need().viewerHitTest(needViewer(), x, y));
    return { item };
  },

  "kicadweb.viewer.v1.HighlightNet"({ net }) {
    need().viewerHighlightNet(needViewer(), net);
    viewerState.net = net;
    scheduleFrame();
    return {};
  },

  "kicadweb.viewer.v1.Configure"(options) {
    need().viewerConfigure(needViewer(), JSON.stringify(options));
    viewerState.options = { ...viewerState.options, ...options };
    scheduleFrame(true);
    return {};
  },

  "kicadweb.viewer.v1.SetViewport"({ x0, y0, nmPerPixel, width, height }) {
    const c = need();
    resizeCanvas(width, height);
    c.viewerResize(needViewer(), width, height);
    c.viewerSetViewport(viewer, x0, y0, nmPerPixel);
    scheduleFrame(true);
    return { camera: camera() };
  },

  async "kicadweb.viewer.v1.Snapshot"() {
    const c = need();
    const v = needViewer();
    const t = performance.now();
    if (renderer === "webgpu" && gpu && canvas) {
      const f = drawFrame(true);
      if (!f) throw new Error(`the GPU canvas did not draw (${gpuUnavailable ?? "no frame"})`);
      // The readback's copy is submitted before readCanvas first awaits, in the task that drew the
      // frame, and so before present() takes the canvas's texture; the wall time includes the GPU's
      // work and the readback
      const reading = readCanvas(gpu, canvas);
      present(f);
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
    const f = drawFrame(true);
    const wallMs = performance.now() - t;
    const cam = camera();
    if (f) present(f);
    const rgba = c.viewerPixels(v).slice().buffer;
    return { width: cam.width, height: cam.height, rgba, stats: JSON.parse(c.viewerFrameStats(v)), wallMs };
  },
};

function applyCamera(op: CameraOp) {
  const c = need();
  if (!viewer) {
    heldOps.push(op);
    return;
  }
  const v = viewer;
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
  lastSeq = Math.max(lastSeq, op.seq);
  scheduleFrame();
}

self.onmessage = async (event: MessageEvent<Envelope>) => {
  const { id, type, payload } = event.data;
  if (type === "kicadweb.edit.v1.DragMove") {
    const { dx, dy } = payload as { dx: number; dy: number };
    try {
      need().editDragMove(needBoard(), dx, dy);
      scheduleFrame();
    } catch (e) {
      emit("kicadweb.core.v1.Log", { level: "error", text: String(e) });
    }
    return;
  }
  if (type === "kicadweb.viewer.v1.Camera") {
    try {
      applyCamera(payload as CameraOp);
    } catch (e) {
      emit("kicadweb.core.v1.Log", { level: "error", text: String(e) });
    }
    return;
  }
  const handler = handlers[type as RequestType] as ((p: unknown) => unknown) | undefined;
  try {
    if (!handler) throw new Error(`unknown message type ${type}`);
    const result = await handler(payload);
    const transfer =
      type === "kicadweb.viewer.v1.Snapshot"
        ? [(result as { rgba: ArrayBuffer }).rgba]
        : type === "kicadweb.board.v1.Save"
          ? [(result as { data: ArrayBuffer }).data]
          : [];
    self.postMessage({ id, type, payload: result } satisfies Envelope, transfer);
  } catch (e) {
    self.postMessage({ id, type, payload: null, error: String((e as Error)?.stack ?? e) } satisfies Envelope);
  }
};

export type { Requests };
