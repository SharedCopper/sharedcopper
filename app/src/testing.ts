// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Hooks for the headless browser tests (app/test/run.mjs), on window.kicadweb:
//   compareLayer()  render one layer exactly where kicad-cli's PNG plot puts it and diff the two
//                   coverage masks
//   snapshotPng()   the current view (or a plot-aligned view) as PNG
//   measureFrames() drive camera ops through the real input path and time each frame
//   keepFrame(), diffFrames()  render now, keep the frame by name; count the pixels two kept frames differ in
// They use only the public Worker protocol, the same one the UI uses.

import type { CoreClient } from "./client";
import type { FrameEvent, Renderer, ViewerOptions } from "./protocol";
import type { BoardView } from "./view";

interface Hooks {
  client: CoreClient;
  ready: Promise<unknown>;
  openUrl(url: string): Promise<unknown>;
  getView(): BoardView | null;
}

const NM_PER_INCH = 25.4e6;

async function decodePng(url: string) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const bitmap = await createImageBitmap(await res.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
}

async function toPngBase64(width: number, height: number, rgba: Uint8ClampedArray) {
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Pixels within @a r of a set pixel (square neighbourhood). */
function dilate(mask: Uint8Array, w: number, h: number, r: number) {
  const tmp = new Uint8Array(mask.length);
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      for (let dx = Math.max(0, x - r); dx <= Math.min(w - 1, x + r); dx++) tmp[y * w + dx] = 1;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!tmp[y * w + x]) continue;
      for (let dy = Math.max(0, y - r); dy <= Math.min(h - 1, y + r); dy++) out[dy * w + x] = 1;
    }
  return out;
}

export function installTestHooks(h: Hooks) {
  const { client } = h;

  const nextFrame = (minSeq: number) =>
    new Promise<FrameEvent>((resolve) => {
      const off = client.on("kicadweb.viewer.v1.Frame", (f) => {
        if (f.seq >= minSeq) {
          off();
          resolve(f);
        }
      });
    });

  async function layerId(canonical: string) {
    const { layers } = await client.request("kicadweb.viewer.v1.Layers", {});
    // kicad-cli takes the short aliases too
    const aliases: Record<string, string> = { "F.SilkS": "F.Silkscreen", "B.SilkS": "B.Silkscreen" };
    const want = aliases[canonical] ?? canonical;
    const l = layers.find((x) => x.canonical === want || x.name === canonical);
    if (!l) throw new Error(`no layer ${canonical}`);
    return l.id;
  }

  async function plotAlignedSnapshot(dpi: number, width: number, height: number, options: ViewerOptions) {
    await client.request("kicadweb.viewer.v1.Configure", options);
    await client.request("kicadweb.viewer.v1.SetViewport", { x0: 0, y0: 0, nmPerPixel: NM_PER_INCH / dpi, width, height });
    return client.request("kicadweb.viewer.v1.Snapshot", {});
  }

  /**
   * Coverage masks of a reference and our render compared: pixels set on one side only, with and
   * without a set pixel of the other side within @a tolerancePx. The reference is thresholded on its
   * alpha when its background is transparent, else on its distance from the background colour.
   */
  async function compareMasks(ref: ImageData, ours: Uint8ClampedArray, tolerancePx: number) {
    const { width: w, height: hgt } = ref;
    const bg = [ref.data[0], ref.data[1], ref.data[2], ref.data[3]];
    const refOn = new Uint8Array(w * hgt);
    const ourOn = new Uint8Array(w * hgt);
    for (let i = 0; i < w * hgt; i++) {
      const o = i * 4;
      refOn[i] =
        bg[3] < 128
          ? ref.data[o + 3] >= 128 ? 1 : 0 // (alpha, not premultiplied)
          : Math.abs(ref.data[o] - bg[0]) + Math.abs(ref.data[o + 1] - bg[1]) + Math.abs(ref.data[o + 2] - bg[2]) > 48
            ? 1
            : 0;
      ourOn[i] = ours[o] >= 128 ? 1 : 0;
    }
    const refNear = dilate(refOn, w, hgt, tolerancePx);
    const ourNear = dilate(ourOn, w, hgt, tolerancePx);

    let both = 0, oursOnly = 0, refOnly = 0, oursOnlyFar = 0, refOnlyFar = 0;
    const diff = new Uint8ClampedArray(w * hgt * 4);
    for (let i = 0; i < w * hgt; i++) {
      const o = i * 4;
      let c: [number, number, number] = [0, 0, 0];
      if (refOn[i] && ourOn[i]) {
        both++;
        c = [150, 150, 150];
      } else if (ourOn[i]) {
        oursOnly++;
        if (!refNear[i]) {
          oursOnlyFar++;
          c = [255, 40, 40];
        } else c = [110, 30, 30];
      } else if (refOn[i]) {
        refOnly++;
        if (!ourNear[i]) {
          refOnlyFar++;
          c = [40, 255, 40];
        } else c = [30, 110, 30];
      }
      diff.set([c[0], c[1], c[2], 255], o);
    }
    const union = both + oursOnly + refOnly;
    return {
      refPixels: both + refOnly,
      ourPixels: both + oursOnly,
      iou: union ? both / union : 1,
      /** Pixels set on one side only, with no pixel of the other side within tolerancePx. */
      mismatchBeyondTolerance: union ? (oursOnlyFar + refOnlyFar) / union : 0,
      oursOnlyFar,
      refOnlyFar,
      diffPng: await toPngBase64(w, hgt, diff),
    };
  }

  /**
   * Render @a layer alone at kicad-cli's PNG mapping (scale 1: page origin at pixel 0, dpi pixels
   * per inch) at the reference PNG's size, and compare coverage masks. The reference is a
   * `kicad-cli pcb export png --layers <layer> --drill-shape-opt 0` plot (anti-aliased: without
   * it Cairo drops sub-pixel lines such as board edges). Both are thresholded at 50% coverage:
   * the reference's alpha, ours drawn opaque white on black in print mode (viewer isolation).
   *
   * With @a otherUrl (the same layer as the other renderer drew it, its `oursPng`), the same render
   * is compared with that too: `vsOther`, Cairo against WebGPU.
   */
  async function compareLayer(refUrl: string, layer: string, dpi: number, tolerancePx = 1, otherUrl?: string) {
    const ref = await decodePng(refUrl);
    const { width: w, height: hgt } = ref;
    const snap = await plotAlignedSnapshot(dpi, w, hgt, {
      isolateLayer: await layerId(layer),
      background: "#000000",
      antialias: "fast",
    });
    const ours = new Uint8ClampedArray(snap.rgba);
    const vsRef = await compareMasks(ref, ours, tolerancePx);

    let vsOther: (Awaited<ReturnType<typeof compareMasks>> & { error?: string }) | { error: string } | undefined;
    if (otherUrl) {
      try {
        const other = await decodePng(otherUrl);
        vsOther =
          other.width === w && other.height === hgt
            ? await compareMasks(other, ours, tolerancePx)
            : { error: `size ${other.width}x${other.height}, ours ${w}x${hgt}` };
      } catch (e) {
        vsOther = { error: String(e) };
      }
    }

    await client.request("kicadweb.viewer.v1.Configure", { isolateLayer: -1, antialias: "fast" });
    return {
      layer,
      dpi,
      width: w,
      height: hgt,
      ...vsRef,
      vsOther,
      renderMs: snap.stats.total,
      backend: snap.stats.backend,
      oursPng: await toPngBase64(w, hgt, ours),
    };
  }

  /** The whole board with the default (all-layer) view at kicad-cli's PNG mapping. */
  async function snapshotPng(opts?: { dpi: number; width: number; height: number; background?: string }) {
    const snap = opts
      ? await plotAlignedSnapshot(opts.dpi, opts.width, opts.height, {
          isolateLayer: -1,
          drawingSheet: false,
          ratsnest: false,
          background: opts.background,
        })
      : await client.request("kicadweb.viewer.v1.Snapshot", {});
    return {
      width: snap.width,
      height: snap.height,
      stats: snap.stats,
      png: await toPngBase64(snap.width, snap.height, new Uint8ClampedArray(snap.rgba)),
    };
  }

  /** WebGPU: the GPU's report for a frame (FrameGpu), which follows the frame itself. */
  const gpuDone = (frame: number) =>
    new Promise<{ gpuMs: number; at: number }>((resolve) => {
      const off = client.on("kicadweb.viewer.v1.FrameGpu", (g) => {
        if (g.frame === frame) {
          off();
          resolve({ gpuMs: g.gpuMs, at: performance.now() });
        }
      });
    });

  /**
   * Run camera ops one at a time through the same path as input (BoardView -> Worker frame loop)
   * and time each: wall = op sent -> frame (with its image) received on the UI thread; core = the
   * core's frame total. WebGPU also: gpu = the GPU's work after the core's frame, gpuWall = op sent ->
   * GPU done (the frame is shown without waiting for it). Coordinates in CSS pixels.
   */
  async function measureFrames(
    ops: ({ op: "pan"; dx: number; dy: number } | { op: "zoom"; factor: number; x: number; y: number } | { op: "fit" })[],
  ) {
    const view = h.getView();
    if (!view) throw new Error("no board open");
    const results: {
      op: string;
      wallMs: number;
      coreMs: number;
      drawMs: number;
      blitMs: number;
      gpuMs?: number;
      gpuWallMs?: number;
      submitMs?: number;
      cameraOnly?: boolean;
    }[] = [];
    for (const op of ops) {
      const t = performance.now();
      let wait: Promise<FrameEvent>;
      if (op.op === "pan") wait = nextFrame(view.pan(op.dx, op.dy));
      else if (op.op === "zoom") wait = nextFrame(view.zoomAt(op.factor, op.x, op.y));
      else wait = nextFrame(view.fit());
      const f = await wait;
      const wallMs = performance.now() - t;
      // Subscribed in the task the frame arrived in: its FrameGpu comes later
      const gpu = view.rendererInfo.renderer === "webgpu" ? await gpuDone(f.frame) : null;
      results.push({
        op: op.op,
        wallMs,
        coreMs: f.stats.total,
        drawMs: f.stats.draw,
        blitMs: f.blitMs,
        gpuMs: gpu?.gpuMs,
        gpuWallMs: gpu ? gpu.at - t : undefined,
        submitMs: f.stats.submit,
        cameraOnly: f.stats.cameraOnly,
      });
    }
    return results;
  }

  async function resize(width: number, height: number) {
    await client.request("kicadweb.viewer.v1.Resize", { width, height });
    await client.request("kicadweb.viewer.v1.Snapshot", {});
  }

  /** Draw with another renderer (a new canvas), as the toolbar's renderer switch does. */
  async function setRenderer(renderer: Renderer) {
    const view = h.getView();
    if (!view) throw new Error("no board open");
    return view.setRenderer(renderer);
  }

  const rendererInfo = () => h.getView()?.rendererInfo ?? null;

  const kept = new Map<string, Uint8ClampedArray>();

  /** Render the current view now and keep its pixels as @a name (after the requests already sent). */
  async function keepFrame(name: string) {
    const snap = await client.request("kicadweb.viewer.v1.Snapshot", {});
    kept.set(name, new Uint8ClampedArray(snap.rgba));
  }

  /** How many pixels two kept frames differ in. */
  function diffFrames(a: string, b: string) {
    const x = kept.get(a);
    const y = kept.get(b);
    if (!x || !y) throw new Error(`no kept frame ${x ? b : a}`);
    if (x.length !== y.length) throw new Error(`frames ${a} and ${b} differ in size`);
    let n = 0;
    for (let i = 0; i < x.length; i += 4)
      if (x[i] !== y[i] || x[i + 1] !== y[i + 1] || x[i + 2] !== y[i + 2] || x[i + 3] !== y[i + 3]) n++;
    return n;
  }

  Object.assign(window, {
    kicadweb: {
      ...h,
      compareLayer,
      snapshotPng,
      measureFrames,
      resize,
      layerId,
      setRenderer,
      rendererInfo,
      keepFrame,
      diffFrames,
    },
  });
}
