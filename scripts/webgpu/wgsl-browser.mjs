// SPDX-License-Identifier: AGPL-3.0-or-later
// WebGPU RHI spike, step 3: do naga's WGSL translations of KiCad's RHI shaders compile in
// Chromium's WebGPU (Tint), with immediates (push constants) enabled? Headless, SwiftShader.
//   node wgsl-browser.mjs <dir with *.wgsl>   (in the playwright image; prints JSON)
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const dir = process.argv[2];
const files = (await readdir(dir)).filter((f) => f.endsWith(".wgsl")).sort();
const sources = Object.fromEntries(await Promise.all(files.map(async (f) => [f, await readFile(join(dir, f), "utf8")])));

const server = createServer((req, res) => { res.writeHead(200, { "Content-Type": "text/html" }); res.end("<!doctype html>"); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({ headless: true, args: ["--enable-unsafe-webgpu"] });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${server.address().port}/`);
const result = await page.evaluate(async (sources) => {
  const adapter = await navigator.gpu.requestAdapter();
  const limit = adapter.limits.maxImmediateSize ?? 0;
  const device = await adapter.requestDevice(limit ? { requiredLimits: { maxImmediateSize: limit } } : {});
  const langFeatures = navigator.gpu.wgslLanguageFeatures ? [...navigator.gpu.wgslLanguageFeatures].sort() : [];
  const out = { maxImmediateSize: limit, wgslLanguageFeatures: langFeatures, shaders: {} };
  for (const [name, code] of Object.entries(sources)) {
    device.pushErrorScope("validation");
    const module = device.createShaderModule({ code });
    const info = await module.getCompilationInfo();
    const err = await device.popErrorScope();
    const msgs = info.messages.filter((m) => m.type === "error").map((m) => `${m.lineNum}:${m.linePos} ${m.message}`);
    out.shaders[name] = msgs.length || err ? { ok: false, errors: msgs.slice(0, 3), scope: err?.message?.slice(0, 300) } : { ok: true };
  }
  return out;
}, sources);
console.log(JSON.stringify(result, null, 1));
await browser.close();
server.close();
