// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WebGPU for KiCad's GPU canvas, on the core Worker (placement A of docs/design/webgpu-rhi.md).
//
// WebGPU hands out devices only through promises, which the core's C++ cannot wait on, so this
// module creates the GPUDevice and leaves it, with the Worker's own canvases the viewer draws into
// (each frame leaves them as an ImageBitmap, core.worker.ts present()), where the
// core's WebGPU device looks for it: Module.sharedCopperGpu (KiCad patch 0027, common/rhi/rhi_webgpu.js).
// It also reads frames back (WebGPU reads back only asynchronously) and catches GPU errors.

/// <reference lib="webworker" />

/** What the core's WebGPU device reads (rhi_webgpu.js). */
export interface SharedCopperGpu {
  device: GPUDevice;
  name: string;
  canvases: Record<number, OffscreenCanvas>;
  lost: boolean;
}

export interface GpuState extends SharedCopperGpu {
  /** Uncaptured WebGPU errors since the device was created. */
  errors: number;
  lastError?: string;
  /** Kept with the device it made. */
  adapter: GPUAdapter;
}

/** The state rhi_webgpu.js keeps on a canvas it draws into. */
type RhiCanvas = OffscreenCanvas & { __kicadRhi?: { context?: GPUCanvasContext } };

// GPUBufferUsage and GPUMapMode values (WebGPU spec), which TypeScript's library declares only as types
const COPY_DST = 0x0008;
const MAP_READ = 0x0001;
const MAP_MODE_READ = 0x0001;

type Log = (level: "info" | "warn" | "error", text: string) => void;

/**
 * The page's WebGPU device, made once and shared by every GPU viewer of the Worker.
 * @returns the device, or why there is none (no WebGPU in this browser, no adapter, ...).
 */
export async function createGpu(log: Log, onLost: (reason: string) => void): Promise<GpuState | string> {
  const gpu = "gpu" in self.navigator ? self.navigator.gpu : undefined;
  if (!gpu) return "this browser has no WebGPU (navigator.gpu is missing)";
  let adapter: GPUAdapter | null;
  try {
    adapter = await gpu.requestAdapter();
  } catch (e) {
    return `requestAdapter failed: ${e}`;
  }
  if (!adapter) return "no WebGPU adapter";
  let device: GPUDevice;
  try {
    device = await adapter.requestDevice();
  } catch (e) {
    return `requestDevice failed: ${e}`;
  }
  const info = adapter.info;
  const name = [info?.vendor, info?.architecture, info?.device, info?.description].filter(Boolean).join(" ") || "GPU";
  const state: GpuState = { device, name, canvases: {}, lost: false, errors: 0, adapter };
  log("info", `WebGPU device on ${name}`);
  device.addEventListener("uncapturederror", (e) => {
    const message = (e as GPUUncapturedErrorEvent).error.message;
    state.errors++;
    state.lastError = message;
    if (state.errors <= 10) log("error", `WebGPU: ${message}`);
  });
  void device.lost.then((l) => {
    state.lost = true;
    log("warn", `WebGPU device lost (${l.reason}): ${l.message}`);
    onLost(l.message || l.reason);
  });
  return state;
}

/**
 * Run @a fn and report the first WebGPU error it caused (validation, out of memory, internal), or
 * null. For creating the GPU canvas: its pipelines are made then and fail only asynchronously.
 */
export async function withGpuErrors<T>(state: GpuState, fn: () => T): Promise<{ result: T; error: string | null }> {
  const d = state.device;
  d.pushErrorScope("validation");
  d.pushErrorScope("out-of-memory");
  d.pushErrorScope("internal");
  let result: T | undefined;
  let thrown: unknown;
  try {
    result = fn();
  } catch (e) {
    thrown = e ?? new Error("unknown error");
  }
  // Every scope pushed is popped, whatever fn did
  const errors = [await d.popErrorScope(), await d.popErrorScope(), await d.popErrorScope()];
  if (thrown !== undefined) throw thrown;
  const first = errors.find((e) => e);
  return { result: result as T, error: first ? first.message : null };
}

/**
 * The frame the canvas holds now, as RGBA rows top to bottom. Call it in the same task as the
 * render that drew it and before the frame is taken from the canvas (transferToImageBitmap): its
 * copy is submitted before the first await.
 */
export async function readCanvas(
  state: GpuState,
  canvas: OffscreenCanvas,
): Promise<{ width: number; height: number; rgba: Uint8Array }> {
  const context = (canvas as RhiCanvas).__kicadRhi?.context;
  if (!context) throw new Error("the canvas has no WebGPU frame yet");
  const texture = context.getCurrentTexture();
  const { width, height } = texture;
  const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
  const buffer = state.device.createBuffer({
    size: bytesPerRow * height,
    usage: COPY_DST | MAP_READ,
  });
  const encoder = state.device.createCommandEncoder();
  encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow, rowsPerImage: height }, { width, height });
  state.device.queue.submit([encoder.finish()]);
  // Everything above ran before the first await, in the task that drew the frame
  await buffer.mapAsync(MAP_MODE_READ);
  const src = new Uint8Array(buffer.getMappedRange());
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) rgba.set(src.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4);
  buffer.unmap();
  buffer.destroy();
  // Canvases take the browser's preferred format, often BGRA. The canvas is opaque: alpha is
  // whatever the compositor left, never shown.
  const bgra = texture.format === "bgra8unorm";
  for (let i = 0; i < rgba.length; i += 4) {
    if (bgra) {
      const b = rgba[i];
      rgba[i] = rgba[i + 2];
      rgba[i + 2] = b;
    }
    rgba[i + 3] = 255;
  }
  return { width, height, rgba };
}
