// SPDX-License-Identifier: AGPL-3.0-or-later
// Can a Worker present WebGPU frames to an OffscreenCanvas in the headless test browser, and read
// them back? For each browser build / flag set / canvas usage: configure the canvas, clear it, let
// the task end (present), then copy the current texture back. Prints one JSON line per case.
//   node present-probe.mjs   (in the playwright image; scripts/webgpu/present-probe.sh)
import { createRequire } from "node:module";
import { createServer } from "node:http";
const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const cases = [
  { name: "shell", launch: { args: ["--enable-unsafe-webgpu"] } },
  { name: "shell+vulkan", launch: { args: ["--enable-unsafe-webgpu", "--enable-features=Vulkan",
    "--use-vulkan=swiftshader", "--use-angle=swiftshader", "--use-webgpu-adapter=swiftshader"] } },
  { name: "new-headless", launch: { channel: "chromium", args: ["--enable-unsafe-webgpu"] } },
  { name: "new-headless+vulkan", launch: { channel: "chromium", args: ["--enable-unsafe-webgpu",
    "--enable-features=Vulkan", "--use-vulkan=swiftshader", "--use-angle=swiftshader"] } },
];

const worker = `
onmessage = async (e) => {
  const { canvas, copySrc } = e.data;
  const out = { preferred: navigator.gpu.getPreferredCanvasFormat() };
  try {
    const adapter = await navigator.gpu.requestAdapter();
    const device = await adapter.requestDevice();
    let lost = null;
    device.lost.then((l) => (lost = l.reason + ": " + l.message));
    const ctx = canvas.getContext("webgpu");
    const format = out.preferred;
    ctx.configure({ device, format, alphaMode: "opaque",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | (copySrc ? GPUTextureUsage.COPY_SRC : 0) });
    const frame = () => {
      const enc = device.createCommandEncoder();
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(),
        loadOp: "clear", storeOp: "store", clearValue: { r: 1, g: 0.5, b: 0, a: 1 } }] });
      pass.end();
      device.queue.submit([enc.finish()]);
    };
    for (let i = 0; i < 3; i++) {
      frame();
      await new Promise((r) => setTimeout(r, 50));
    }
    if (copySrc) {
      frame();
      const tex = ctx.getCurrentTexture();
      const buf = device.createBuffer({ size: 256 * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const enc = device.createCommandEncoder();
      enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: 256 }, { width: 4, height: 4 });
      device.queue.submit([enc.finish()]);
      await buf.mapAsync(GPUMapMode.READ);
      out.pixel = [...new Uint8Array(buf.getMappedRange()).slice(0, 4)];
    }
    await device.queue.onSubmittedWorkDone();
    await new Promise((r) => setTimeout(r, 200));
    out.lost = lost;
  } catch (err) {
    out.error = String(err);
  }
  postMessage(out);
};`;

const server = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html", "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp" });
  res.end("<!doctype html><canvas></canvas>");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/`;

for (const c of cases) {
  for (const copySrc of [false, true]) {
    let browser;
    try {
      browser = await chromium.launch({ headless: true, ...c.launch });
      const page = await browser.newPage();
      await page.goto(url);
      const r = await page.evaluate(async ({ src, copySrc }) => {
        const canvas = document.createElement("canvas");
        canvas.width = 64;
        canvas.height = 64;
        document.body.append(canvas);
        const off = canvas.transferControlToOffscreen();
        const w = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
        w.postMessage({ canvas: off, copySrc }, [off]);
        return new Promise((r) => (w.onmessage = (e) => r(e.data)));
      }, { src: worker, copySrc });
      console.log(JSON.stringify({ case: c.name, copySrc, browser: browser.version(), ...r }));
    } catch (e) {
      console.log(JSON.stringify({ case: c.name, copySrc, error: String(e.message || e).split("\n")[0] }));
    }
    await browser?.close();
  }
}
server.close();
