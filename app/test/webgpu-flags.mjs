// SPDX-License-Identifier: AGPL-3.0-or-later
// Chromium flags for WebGPU in the headless test browser (scripts/webgpu/present-probe.mjs):
// SwiftShader as the adapter, and Vulkan on SwiftShader in the GPU process. Without the Vulkan path
// a WebGPU canvas cannot present: the GPU process finds no shared-image backing for the swap chain
// ("Could not find SharedImageBackingFactory ... WebgpuSwapChainTexture"), and the device is lost
// with "A valid external Instance reference no longer exists".
export const WEBGPU_FLAGS = [
  "--enable-unsafe-webgpu",
  "--enable-features=Vulkan",
  "--use-vulkan=swiftshader",
  "--use-angle=swiftshader",
  "--use-webgpu-adapter=swiftshader",
];

/** Extra flags that send Chromium's own log to stderr (CHROME_LOG=1, with DEBUG=pw:browser). */
export const LOG_FLAGS = process.env.CHROME_LOG ? ["--enable-logging=stderr", "--v=0"] : [];
