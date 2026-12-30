// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Gerber viewer's Worker: KiCad's gerbview (kicad-web-gerber, core-harness/src/gerber_embind.cpp), apart from the
// core. It has one set of open files and one canvas, drawn by the same loop as the core's (frames.ts). The files stay in
// this Worker: nothing here sends them anywhere.

/// <reference lib="webworker" />

import { themeName } from "../canvas-colors";
import { withSpokenErrors } from "../core-errors";
import { fetchFontIndex, fontFetcher, installFontIndex } from "../fonts";
import { Frames, newCanvas, type CanvasCore } from "../frames";
import type { CameraOp, Envelope, Events, Notifications, RequestOf, RequestType, ResponseOf } from "../protocol";
import { moduleMemory, SMALL_MB } from "../module-memory";
import { fetchWasm } from "../wasm-fetch";
import type { GerberOptions, GerberRequests } from "./types";

declare const self: DedicatedWorkerGlobalScope;

type FileOut = { data: Uint8Array } | { error: string };

/** The Embind surface of kicad-web-gerber.mjs. */
interface GerberCore extends CanvasCore {
  FS: { mkdirTree(path: string): void; writeFile(path: string, data: string | Uint8Array): void };
  setEnv(name: string, value: string): void;
  init(): number;
  version(): string;

  gerberOpen(name: string, data: Uint8Array, options: string): string;
  gerberReread(layer: number, options: string): string;
  gerberLayers(theme: string): string;
  addColorTheme(id: string, json: string): string;
  gerberJob(): string;
  gerberLists(): string;
  gerberInfo(layer: number): string;
  gerberSetLayer(layer: number, json: string): void;
  gerberMoveLayer(layer: number, to: number): void;
  gerberSortLayers(): void;
  gerberCloseLayer(layer: number): void;
  gerberCloseAll(): void;
  gerberPng(layer: number, json: string): FileOut;
  gerberToBoard(json: string): FileOut;

  viewerCreate(doc: 0, width: number, height: number): number;
  viewerCreateGpu(doc: 0, width: number, height: number, canvasKey: number): number;
  viewerGpuError(): string;
  viewerConfigure(viewer: number, json: string): void;
  gerberPick(viewer: number, x: number, y: number, most: number): string;
  gerberSelect(viewer: number, layer: number, index: number): void;
  gerberSnap(viewer: number, x: number, y: number): string;
  gerberMeasure(viewer: number, json: string): string;
  gerberCompare(viewer: number, json: string): string;
}

let core: GerberCore | null = null;
const canvas = newCanvas("board");
/** What the page set on the viewer, for the next one (another renderer). */
let options: Omit<GerberOptions, "theme"> & { theme?: string } = {};
let selected: { layer: number; index: number } | null = null;
let ruler = "null";
let comparing = "null";

function need(): GerberCore {
  if (!core) throw new Error("the Gerber viewer hasn't started");
  return core;
}

function needViewer(): number {
  if (!canvas.viewer) throw new Error("no viewer attached");
  return canvas.viewer;
}

function emit<T extends keyof Events>(type: T, payload: Events[T], transfer: Transferable[] = []) {
  self.postMessage({ id: 0, type, payload } satisfies Envelope, transfer);
}

const frames = new Frames(() => core, () => [canvas], emit);

/** The layers changed: draw them, if there is a canvas. */
function changed(): Record<string, never> {
  if (canvas.viewer) frames.schedule(canvas, true);
  return {};
}

function fileOf(out: FileOut): { data: ArrayBuffer } {
  if ("error" in out) throw new Error(out.error);
  return { data: out.data.buffer as ArrayBuffer };
}

/** The messages this Worker answers: its own, and the canvas's. */
type Handled =
  | keyof GerberRequests
  | `sharedcopper.viewer.v1.${"Attach" | "Resize" | "SetViewport" | "WhenDrawn" | "Snapshot"}`
  | "sharedcopper.core.v1.Init";

const handlers: { [T in Handled]: (p: RequestOf<T>) => Promise<ResponseOf<T>> | ResponseOf<T> } = {
  async "sharedcopper.core.v1.Init"({ coreUrl, wasmUrl, fontsUrl, threads, loseGpuAt }) {
    let t = performance.now();
    const wasm = wasmUrl ? fetchWasm(wasmUrl, (p) => emit("sharedcopper.core.v1.LoadProgress", p)) : null;
    const mod = (await import(/* @vite-ignore */ coreUrl)) as { default: (arg?: object) => Promise<GerberCore> };
    const [c, fontIndex] = await Promise.all([
      Promise.race([mod.default({ ...(fontsUrl ? fontFetcher(fontsUrl) : {}), ...moduleMemory(SMALL_MB), ...wasm?.options }), ...(wasm ? [wasm.failed] : [])]),
      fontsUrl ? fetchFontIndex(fontsUrl) : null,
    ]);
    withSpokenErrors(c);
    const moduleMs = performance.now() - t;
    const cfg = "/home/web_user/.config/kicad/10.99";
    c.FS.mkdirTree(cfg);
    c.FS.writeFile(`${cfg}/kicad_advanced`, `MaximumThreads=${threads ?? 4}\n`);
    const fonts = fontIndex === null ? 0 : installFontIndex(c, fontIndex);
    t = performance.now();
    if (loseGpuAt) c.setEnv("KICAD_RHI_LOSE_DEVICE", String(loseGpuAt));
    c.init();
    core = c;
    return { version: c.version(), moduleMs, initMs: performance.now() - t, fonts, crossOriginIsolated: self.crossOriginIsolated };
  },

  async "sharedcopper.viewer.v1.Attach"({ width, height, renderer = "cairo", theme }) {
    const c = need();
    const { previous, fallback } = await frames.attach(
      canvas,
      { width, height, renderer },
      (key) => (key ? c.viewerCreateGpu(0, width, height, key) : c.viewerCreate(0, width, height)),
      () => c.viewerGpuError(),
    );
    if (theme) options.theme = themeName(c, theme);
    c.viewerConfigure(canvas.viewer, JSON.stringify(options));
    if (previous) {
      const { centerX, centerY, nmPerPixel: n } = previous;
      c.viewerSetViewport(canvas.viewer, centerX - (width / 2) * n, centerY - (height / 2) * n, n);
    }
    if (selected) c.gerberSelect(canvas.viewer, selected.layer, selected.index);
    if (comparing !== "null") c.gerberCompare(canvas.viewer, comparing);
    if (ruler !== "null") c.gerberMeasure(canvas.viewer, ruler);
    return { layers: [], fallback, ...frames.attached(canvas) };
  },
  "sharedcopper.viewer.v1.Resize"({ width, height }) {
    needViewer();
    frames.resize(canvas, width, height);
    return {};
  },
  "sharedcopper.viewer.v1.SetViewport"(p) {
    needViewer();
    return { camera: frames.setViewport(canvas, p) };
  },
  "sharedcopper.viewer.v1.WhenDrawn"() {
    return frames.whenDrawn(canvas);
  },
  "sharedcopper.viewer.v1.Snapshot"() {
    needViewer();
    return frames.snapshot(canvas);
  },

  "sharedcopper.gerber.v1.Open"({ name, data, drill }) {
    const r = JSON.parse(need().gerberOpen(name, new Uint8Array(data), JSON.stringify(drill ? { drill } : {})));
    changed();
    return r;
  },
  "sharedcopper.gerber.v1.State"() {
    const c = need();
    return { layers: JSON.parse(c.gerberLayers(options.theme ?? "dark")), job: JSON.parse(c.gerberJob()) };
  },
  "sharedcopper.gerber.v1.Reread"({ layer, drill }) {
    const r = JSON.parse(need().gerberReread(layer, JSON.stringify({ drill })));
    changed();
    return r;
  },
  "sharedcopper.gerber.v1.SetLayer"({ layer, ...change }) {
    need().gerberSetLayer(layer, JSON.stringify(change));
    return changed();
  },
  "sharedcopper.gerber.v1.Order"(p) {
    if (p === "board") need().gerberSortLayers();
    else need().gerberMoveLayer(p.layer, p.to);
    return changed();
  },
  "sharedcopper.gerber.v1.Close"(p) {
    if (p === "all") need().gerberCloseAll();
    else need().gerberCloseLayer(p.layer);
    if (p === "all" || selected?.layer === p.layer) selected = null;
    return changed();
  },
  "sharedcopper.gerber.v1.Lists"() {
    return JSON.parse(need().gerberLists());
  },
  "sharedcopper.gerber.v1.Info"({ layer }) {
    return JSON.parse(need().gerberInfo(layer));
  },
  "sharedcopper.gerber.v1.Configure"(p) {
    const { theme, ...rest } = p;
    const change = theme ? { ...rest, theme: themeName(need(), theme) } : rest;
    options = { ...options, ...change };
    if (canvas.viewer) need().viewerConfigure(canvas.viewer, JSON.stringify(change));
    return changed();
  },
  "sharedcopper.gerber.v1.Pick"({ x, y, most }) {
    return { items: JSON.parse(need().gerberPick(needViewer(), x, y, most)) };
  },
  "sharedcopper.gerber.v1.Select"(p) {
    selected = p;
    need().gerberSelect(needViewer(), p?.layer ?? 0, p?.index ?? 0);
    return changed();
  },
  "sharedcopper.gerber.v1.Snap"({ x, y }) {
    return JSON.parse(need().gerberSnap(needViewer(), x, y));
  },
  "sharedcopper.gerber.v1.Measure"(p) {
    ruler = JSON.stringify(p);
    const measured = JSON.parse(need().gerberMeasure(needViewer(), ruler));
    changed();
    return { measured };
  },
  "sharedcopper.gerber.v1.Compare"(p) {
    comparing = JSON.stringify(p);
    const compared = JSON.parse(need().gerberCompare(needViewer(), comparing));
    changed();
    return { compared };
  },
  "sharedcopper.gerber.v1.Png"({ layer, ...how }) {
    return fileOf(need().gerberPng(layer, JSON.stringify(how)));
  },
  "sharedcopper.gerber.v1.ToBoard"(p) {
    return fileOf(need().gerberToBoard(JSON.stringify(p)));
  },
};

/** What an answer carries that is moved, not copied. */
const TRANSFERRED: Partial<Record<RequestType, string>> = {
  "sharedcopper.viewer.v1.Snapshot": "rgba",
  "sharedcopper.gerber.v1.Png": "data",
  "sharedcopper.gerber.v1.ToBoard": "data",
};

self.onmessage = async (event: MessageEvent<Envelope>) => {
  const { id, type, payload } = event.data;
  if (type === "sharedcopper.viewer.v1.Camera" || type === "sharedcopper.viewer.v1.PointerReach") {
    try {
      if (type === "sharedcopper.viewer.v1.Camera") frames.applyCamera(canvas, payload as CameraOp);
      else frames.applyReach(payload as Notifications["sharedcopper.viewer.v1.PointerReach"]);
    } catch (e) {
      emit("sharedcopper.core.v1.Log", { level: "error", text: String(e) });
    }
    return;
  }
  const handler = handlers[type as Handled] as ((p: unknown) => unknown) | undefined;
  try {
    if (!handler) throw new Error(`unknown message type ${type}`);
    const result = await handler(payload);
    const moved = TRANSFERRED[type as RequestType];
    self.postMessage({ id, type, payload: result } satisfies Envelope, moved ? [(result as Record<string, ArrayBuffer>)[moved]] : []);
  } catch (e) {
    self.postMessage({ id, type, payload: null, error: String((e as Error)?.stack ?? e) } satisfies Envelope);
  }
};
