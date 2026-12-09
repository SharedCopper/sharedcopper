// SPDX-License-Identifier: AGPL-3.0-or-later
// WebGPU renderer checks (user report 2026-11-22), in headless Chromium with WebGPU on SwiftShader:
//
//   switch   WebGPU -> Cairo -> WebGPU on one page: the last switch must draw with WebGPU again (it
//            fell back to Cairo: freeing the last GPU canvas destroyed the page's GPUDevice), and its
//            frame must match the first WebGPU frame.
//   layers   each layer alone, drawn by WebGPU and by Cairo at the same plot-like mapping (white on
//            black, print mode), coverage masks compared: pixels set on one side only with no pixel
//            of the other within 1 px, as a share of all set pixels (pads drawn turned show here).
//   closeup  the default view zoomed in at a few places, both renderers, for looking at (text).
//
//   node gpu.mjs --dist app/dist --core <dir> --fonts <dir> --out <dir> [--layers F.Cu,B.Cu,F.Silkscreen]
//                [--max-mismatch 0.02] board.kicad_pcb...
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, extname, join, posix } from "node:path";
import { createRequire } from "node:module";
import { fontIndexOf } from "./font-index.mjs";
import { WEBGPU_FLAGS, LOG_FLAGS } from "./webgpu-flags.mjs";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return dflt;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const dist = opt("dist");
const coreDir = opt("core");
const fontsDir = opt("fonts");
const outDir = opt("out");
const layerNames = opt("layers", "F.Cu,B.Cu,F.Silkscreen").split(",");
const maxMismatch = Number(opt("max-mismatch", "0.02"));
const boards = args;

const types = {
  ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm", ".html": "text/html",
  ".json": "application/json", ".css": "text/css", ".png": "image/png", ".ttf": "font/ttf", ".otf": "font/otf",
};
// The fonts' index, as the server serves it (server/scripts/font-index.mjs)
const fontIndex = fontsDir && existsSync(fontsDir) ? fontIndexOf(coreDir, fontsDir) : "";

// /core/* the wasm build, /fonts/* the pinned fonts, /boards/<i>/<file> next to the i-th board, else the app
async function route(path) {
  // URL paths are POSIX on every OS (path.normalize would turn them into \ on Windows)
  const parts = posix.normalize(decodeURIComponent(path)).split("/").filter(Boolean);
  const [top, ...rest] = parts;
  if (top === "core") return join(coreDir, rest.join("/"));
  if (top === "fonts") return rest[0] === "index.tsv" ? { tsv: fontIndex } : join(fontsDir, rest.join("/"));
  if (top === "boards") return join(dirname(boards[Number(rest[0])]), rest.slice(1).join("/"));
  return join(dist, parts.length ? parts.join("/") : "index.html");
}
const server = createServer(async (req, res) => {
  const headers = {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  try {
    const file = await route(new URL(req.url, "http://x").pathname);
    if (file && typeof file.tsv === "string") {
      res.writeHead(200, { ...headers, "Content-Type": "text/tab-separated-values; charset=utf-8" });
      return res.end(file.tsv);
    }
    const body = await readFile(file);
    res.writeHead(200, { ...headers, "Content-Type": types[extname(file)] || "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404, headers);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
await mkdir(outDir, { recursive: true });

// In the page: render the current viewer state now, as a PNG (base64) and a 0/1 coverage mask (red >= 128)
async function snap() {
  const s = await window.sharedcopper.client.request("sharedcopper.viewer.v1.Snapshot", {});
  const rgba = new Uint8ClampedArray(s.rgba);
  const c = new OffscreenCanvas(s.width, s.height);
  c.getContext("2d").putImageData(new ImageData(rgba, s.width, s.height), 0, 0);
  const bytes = new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer());
  let str = "";
  for (let i = 0; i < bytes.length; i += 0x8000) str += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  window.__snaps ??= {};
  const key = `s${Object.keys(window.__snaps).length}`;
  window.__snaps[key] = { w: s.width, h: s.height, rgba };
  return { key, png: btoa(str), width: s.width, height: s.height, backend: s.stats.backend };
}

// In the page: two kept snapshots' coverage masks compared (1 px tolerance), with a diff image
// (grey both, red only in a, green only in b)
async function compare({ a, b }) {
  const A = window.__snaps[a], B = window.__snaps[b];
  if (A.w !== B.w || A.h !== B.h) return { error: `sizes ${A.w}x${A.h} vs ${B.w}x${B.h}` };
  const { w, h } = A;
  const on = (img) => {
    const m = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) m[i] = img.rgba[i * 4] >= 128 ? 1 : 0;
    return m;
  };
  const near = (m) => {
    const out = new Uint8Array(m.length);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        if (!m[y * w + x]) continue;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const yy = y + dy, xx = x + dx;
            if (yy >= 0 && yy < h && xx >= 0 && xx < w) out[yy * w + xx] = 1;
          }
      }
    return out;
  };
  const ma = on(A), mb = on(B), na = near(ma), nb = near(mb);
  let both = 0, aOnly = 0, bOnly = 0, aFar = 0, bFar = 0;
  const diff = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    let c = [0, 0, 0];
    if (ma[i] && mb[i]) (both++, (c = [120, 120, 120]));
    else if (ma[i]) (aOnly++, !nb[i] ? (aFar++, (c = [255, 40, 40])) : (c = [110, 30, 30]));
    else if (mb[i]) (bOnly++, !na[i] ? (bFar++, (c = [40, 255, 40])) : (c = [30, 110, 30]));
    diff.set([c[0], c[1], c[2], 255], i * 4);
  }
  const cv = new OffscreenCanvas(w, h);
  cv.getContext("2d").putImageData(new ImageData(diff, w, h), 0, 0);
  const bytes = new Uint8Array(await (await cv.convertToBlob({ type: "image/png" })).arrayBuffer());
  let str = "";
  for (let i = 0; i < bytes.length; i += 0x8000) str += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const union = both + aOnly + bOnly;
  return { both, aOnly, bOnly, aFar, bFar, mismatch: union ? (aFar + bFar) / union : 0, diffPng: btoa(str) };
}

const result = { boards: [] };
let failed = false;
const browser = await chromium.launch({ headless: true, args: [...WEBGPU_FLAGS, ...LOG_FLAGS] });

for (const [bi, boardPath] of boards.entries()) {
  const stem = basename(boardPath, ".kicad_pcb");
  const run = { board: stem, browser: `chromium ${browser.version()}`, checks: {} };
  result.boards.push(run);
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const logs = [];
  page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  const save = (name, png) => writeFile(join(outDir, `${stem}-${name}.png`), Buffer.from(png, "base64"));
  const setRenderer = (r) => page.evaluate((r) => window.sharedcopper.setRenderer(r), r);
  try {
    await page.goto(`${base}/?renderer=webgpu`);
    await page.waitForFunction(() => window.sharedcopper);
    await page.evaluate(() => window.sharedcopper.ready);
    await page.evaluate((u) => window.sharedcopper.openUrl(u).then(() => true), `/boards/${bi}/${stem}.kicad_pcb`);
    const first = await page.evaluate(() => window.sharedcopper.rendererInfo());
    if (first?.renderer !== "webgpu") throw new Error(`asked for webgpu, drawn with ${JSON.stringify(first)}`);
    // The fitted view (drawing sheet off) is the frame of reference for everything below
    const fit = await page.evaluate(async () => {
      const k = window.sharedcopper;
      await k.client.request("sharedcopper.viewer.v1.Configure", { drawingSheet: false });
      const view = k.getView();
      await new Promise((resolve) => {
        const seq = view.fit();
        const off = k.client.on("sharedcopper.viewer.v1.Frame", (f) => f.seq >= seq && (off(), resolve()));
      });
      return view.camera;
    });
    run.fit = fit;

    // 1. Switch WebGPU -> Cairo -> WebGPU
    {
      const check = { steps: [] };
      run.checks.switch = check;
      const a = await page.evaluate(snap);
      await save("switch-1-webgpu", a.png);
      check.steps.push({ renderer: first.renderer, backend: a.backend });
      const toCairo = await setRenderer("cairo");
      const b = await page.evaluate(snap);
      await save("switch-2-cairo", b.png);
      check.steps.push({ ...toCairo, backend: b.backend });
      const back = await setRenderer("webgpu");
      const c = await page.evaluate(snap);
      await save("switch-3-webgpu", c.png);
      check.steps.push({ ...back, backend: c.backend });
      const cmp = await page.evaluate(compare, { a: a.key, b: c.key });
      delete cmp.diffPng;
      check.firstVsLast = cmp;
      check.ok = back.renderer === "webgpu" && !back.fallback && c.backend === a.backend && !(cmp.mismatch > 0.001);
      if (!check.ok) failed = true;
    }

    // 2. Each layer alone, WebGPU vs Cairo, at three times the fitted zoom (the whole board)
    {
      const scale = 3;
      const vp = {
        x0: fit.centerX - (fit.width / 2) * fit.nmPerPixel,
        y0: fit.centerY - (fit.height / 2) * fit.nmPerPixel,
        nmPerPixel: fit.nmPerPixel / scale,
        width: Math.round(fit.width * scale),
        height: Math.round(fit.height * scale),
      };
      run.checks.layers = { viewport: vp, layers: {} };
      const shots = {};
      for (const renderer of ["webgpu", "cairo"]) {
        await setRenderer(renderer);
        for (const name of layerNames) {
          await page.evaluate(async ({ name, vp }) => {
            const k = window.sharedcopper;
            const layer = await k.layerId(name);
            await k.client.request("sharedcopper.viewer.v1.Configure", {
              isolateLayer: layer, background: "#000000", antialias: "fast", drawingSheet: false, ratsnest: false,
            });
            await k.client.request("sharedcopper.viewer.v1.SetViewport", vp);
          }, { name, vp });
          const shot = await page.evaluate(snap);
          await save(`layer-${name}-${renderer}`, shot.png);
          (shots[name] ??= {})[renderer] = shot.key;
        }
      }
      let worst = 0;
      for (const name of layerNames) {
        const cmp = await page.evaluate(compare, { a: shots[name].webgpu, b: shots[name].cairo });
        if (cmp.diffPng) await save(`layer-${name}-diff`, cmp.diffPng);
        delete cmp.diffPng;
        run.checks.layers.layers[name] = cmp;
        worst = Math.max(worst, cmp.mismatch ?? 1);
      }
      run.checks.layers.ok = worst <= maxMismatch;
      if (!run.checks.layers.ok) failed = true;
      await page.evaluate(() =>
        window.sharedcopper.client.request("sharedcopper.viewer.v1.Configure", { isolateLayer: -1, ratsnest: true }),
      );
    }

    // 3. Close-ups of the normal view (for looking at text), both renderers
    {
      const spots = [
        [0.5, 0.5],
        [0.3, 0.35],
        [0.7, 0.65],
      ];
      for (const [i, [fx, fy]] of spots.entries()) {
        const scale = 8;
        const w = 1000, h = 700;
        const cx = fit.centerX + (fx - 0.5) * fit.width * fit.nmPerPixel;
        const cy = fit.centerY + (fy - 0.5) * fit.height * fit.nmPerPixel;
        const nmpp = fit.nmPerPixel / scale;
        for (const renderer of ["webgpu", "cairo"]) {
          await setRenderer(renderer);
          await page.evaluate(
            (vp) => window.sharedcopper.client.request("sharedcopper.viewer.v1.SetViewport", vp),
            { x0: cx - (w / 2) * nmpp, y0: cy - (h / 2) * nmpp, nmPerPixel: nmpp, width: w, height: h },
          );
          const shot = await page.evaluate(snap);
          await save(`closeup-${i}-${renderer}`, shot.png);
        }
      }
    }
  } catch (e) {
    run.error = String(e.stack || e);
    failed = true;
  }
  run.consoleTail = logs.filter((l) => !l.startsWith("debug")).slice(-25);
  console.error(`${stem}: ${run.error ? "ERROR " + run.error.split("\n")[0] : JSON.stringify(run.checks, null, 1)}`);
  await context.close();
}
await browser.close();
await writeFile(join(outDir, "results.json"), JSON.stringify(result, null, 2));
server.close();
process.exit(failed ? 1 : 0);
