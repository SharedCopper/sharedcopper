// SPDX-License-Identifier: AGPL-3.0-or-later
// Does headless Chromium in our Playwright image give a page Worker a WebGPU adapter, and with
// which flags? Prints one JSON line per flag set: adapter info, features, limits that matter to
// the RHI, and whether a Worker sees navigator.gpu.
//   node probe.mjs   (in the playwright image; scripts/webgpu/probe.sh)
import { createRequire } from "node:module";
import { createServer } from "node:http";
const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const flagSets = {
  default: [],
  unsafe: ["--enable-unsafe-webgpu"],
  "unsafe+swiftshader": ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader"],
  "unsafe+vulkan-swiftshader": ["--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-vulkan=swiftshader",
    "--use-angle=swiftshader", "--use-webgpu-adapter=swiftshader"],
};

const probe = async () => {
  const out = { gpu: !!navigator.gpu };
  if (!navigator.gpu) return out;
  const adapter = await navigator.gpu.requestAdapter();
  out.adapter = !!adapter;
  if (!adapter) return out;
  out.info = adapter.info ? { vendor: adapter.info.vendor, architecture: adapter.info.architecture,
    device: adapter.info.device, description: adapter.info.description } : null;
  out.features = [...adapter.features].sort();
  const l = adapter.limits;
  out.limits = { maxTextureDimension2D: l.maxTextureDimension2D, maxBindGroups: l.maxBindGroups,
    maxUniformBufferBindingSize: l.maxUniformBufferBindingSize, maxStorageBufferBindingSize: l.maxStorageBufferBindingSize,
    maxVertexBuffers: l.maxVertexBuffers, maxImmediateSize: l.maxImmediateSize };
  const w = new Worker(URL.createObjectURL(new Blob([
    "postMessage({gpu: !!navigator.gpu, offscreen: typeof OffscreenCanvas !== 'undefined' && !!new OffscreenCanvas(1,1).getContext('webgpu')})"],
    { type: "text/javascript" })));
  out.worker = await new Promise((r) => (w.onmessage = (e) => r(e.data)));
  return out;
};

// WebGPU needs a secure context: a page from 127.0.0.1 (about:blank has no navigator.gpu)
const server = createServer((req, res) => { res.writeHead(200, { "Content-Type": "text/html" }); res.end("<!doctype html>"); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/`;

for (const [name, args] of Object.entries(flagSets)) {
  const browser = await chromium.launch({ headless: true, args });
  const page = await browser.newPage();
  await page.goto(url);
  let r;
  try { r = await page.evaluate(probe); } catch (e) { r = { error: String(e.message || e) }; }
  console.log(JSON.stringify({ flags: name, browser: browser.version(), ...r }));
  await browser.close();
}
server.close();
