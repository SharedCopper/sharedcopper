// SPDX-License-Identifier: AGPL-3.0-or-later
// Chromium flags for WebGPU in the headless test browser (scripts/webgpu/present-probe.mjs). By default
// SwiftShader as the adapter, and Vulkan on SwiftShader in the GPU process. Without the Vulkan path
// a WebGPU canvas cannot present: the GPU process finds no shared-image backing for the swap chain
// ("Could not find SharedImageBackingFactory ... WebgpuSwapChainTexture"), and the device is lost
// with "A valid external Instance reference no longer exists".
//
// WEBGPU_ADAPTER=hardware: the machine's own GPU instead (D3D12 on Windows), for frame times on real
// hardware. It needs Chromium's new headless mode (channel "chromium", WEBGPU_CHANNEL): the old
// headless shell finds the adapter but cannot make a device on Windows ("DynamicLib.Open:
// dxcompiler.dll Windows Error: 87"). --enable-webgpu-developer-features unmasks adapter.info's
// description, so the run can record which GPU it measured.
export const WEBGPU_HARDWARE = process.env.WEBGPU_ADAPTER === "hardware";
export const WEBGPU_FLAGS = WEBGPU_HARDWARE
  ? ["--enable-unsafe-webgpu", "--enable-webgpu-developer-features"]
  : [
      "--enable-unsafe-webgpu",
      "--enable-features=Vulkan",
      "--use-vulkan=swiftshader",
      "--use-angle=swiftshader",
      "--use-webgpu-adapter=swiftshader",
    ];
export const WEBGPU_CHANNEL = WEBGPU_HARDWARE ? "chromium" : undefined;

/** In the page: the adapter WebGPU would use (what the app's createGpu gets), or why there is none. */
export async function pageAdapter() {
  if (!navigator.gpu) return { error: "no navigator.gpu" };
  const a = await navigator.gpu.requestAdapter();
  if (!a) return { error: "no adapter" };
  const { vendor, architecture, device, description } = a.info;
  return { vendor, architecture, device, description, isFallbackAdapter: a.info.isFallbackAdapter };
}

/** Throws unless @a adapter (from pageAdapter) is a hardware GPU, when WEBGPU_ADAPTER=hardware. */
export function checkAdapter(adapter) {
  if (!WEBGPU_HARDWARE) return;
  if (adapter.error || adapter.isFallbackAdapter || /swiftshader/i.test(`${adapter.architecture} ${adapter.vendor}`))
    throw new Error(`WEBGPU_ADAPTER=hardware, but the adapter is ${JSON.stringify(adapter)}`);
}

/** Extra flags that send Chromium's own log to stderr (CHROME_LOG=1, with DEBUG=pw:browser). */
export const LOG_FLAGS = process.env.CHROME_LOG ? ["--enable-logging=stderr", "--v=0"] : [];
