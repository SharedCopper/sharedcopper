// SPDX-License-Identifier: AGPL-3.0-or-later
// Viewer browser test (runs in the Playwright image on the build host, headless; nothing opens on
// any screen). Serves the built app with the cross-origin isolation headers, opens each board in
// the real UI and:
//   - saves a screenshot of the page and the board rendered at kicad-cli's PNG mapping
//   - compares single layers against kicad-cli `pcb export png` plots (coverage masks)
//   - clicks a pad through the real input path and checks the net highlight
//   - hovers hidden layers in the layer list (F.Cu, Tracks): each draws faintly while the pointer is
//     over its row and stays hidden for selection; leaving the row, or showing the layer, ends it
//   - with --timing, measures frame times for pan/zoom at fit and zoomed views
//   - with --renderer webgpu, draws with KiCad's GPU canvas on WebGPU (Chromium's software adapter,
//     SwiftShader, headless; WEBGPU_ADAPTER=hardware: the machine's GPU) instead of the Cairo canvas;
//     it fails a board that fell back to Cairo
//   - with --vs <dir of another run>, also compares each layer with that run's render of it
//     (Cairo against WebGPU)
// Writes PNGs and results.json to --out.
//
//   node run.mjs --dist app/dist --core <dir> --fonts <dir> --boards <compare/runs> --refs <dir>
//                --out <dir> [--browser chromium] [--dpi 200] [--layers F.Cu,B.Cu,F.SilkS,Edge.Cuts]
//                [--timing board,...] [--renderer cairo|webgpu] [--vs <dir>] board-stem...
import { createServer } from "node:http";
import { readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, posix } from "node:path";
import { createRequire } from "node:module";
import { fontIndexOf } from "./font-index.mjs";
import { WEBGPU_FLAGS, WEBGPU_CHANNEL, LOG_FLAGS, pageAdapter, checkAdapter } from "./webgpu-flags.mjs";

const { chromium, firefox } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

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
const boardsDir = opt("boards");
const refsDir = opt("refs");
const outDir = opt("out");
const browserName = opt("browser", "chromium");
const dpi = Number(opt("dpi", "200"));
const layers = opt("layers", "F.Cu,B.Cu,F.SilkS,Edge.Cuts").split(",");
const timing = new Set(opt("timing", "").split(",").filter(Boolean));
const renderer = opt("renderer", "cairo");
const vsDir = opt("vs");
// Fallback check: WebGPU asked for where the browser has none (Firefox, Chromium without its flags);
// the board must still draw, with Cairo, and the runner records why instead of failing.
const allowFallback = args.includes("--allow-fallback");
if (allowFallback) args.splice(args.indexOf("--allow-fallback"), 1);
const gpuFlags = process.env.WEBGPU_FLAGS !== "0";
// Device-loss check: LOSE_GPU_AT=<n> makes KiCad's render loop report the device lost at its n-th
// present (KICAD_RHI_LOSE_DEVICE); each board must then switch to Cairo by itself and go on.
const loseGpuAt = Number(process.env.LOSE_GPU_AT || 0);
const boards = args;

const types = {
  ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm", ".html": "text/html",
  ".json": "application/json", ".css": "text/css", ".png": "image/png", ".ttf": "font/ttf", ".otf": "font/otf",
};

// The fonts' index, as the server serves it (server/scripts/font-index.mjs)
const fontIndex = fontsDir && existsSync(fontsDir) ? fontIndexOf(coreDir, fontsDir) : "";

async function refFile(stem, layer) {
  const dir = join(refsDir, stem, layer.replace(/\./g, "_"));
  if (!existsSync(dir)) return null;
  const png = (await readdir(dir)).find((f) => f.endsWith(".png"));
  return png ? join(dir, png) : null;
}

// /core/* the wasm build, /fonts/* the pinned fonts (+ index.tsv), /boards/<b>/* the board as
// given to kicad-cli, /ref/<b>/<layer>.png kicad-cli's plot of that layer, anything else the app.
async function route(path) {
  // URL paths are POSIX on every OS (path.normalize would turn them into \ on Windows)
  const parts = posix.normalize(decodeURIComponent(path)).split("/").filter(Boolean);
  const [top, ...rest] = parts;
  if (top === "core") return join(coreDir, rest.join("/"));
  if (top === "fonts") return rest[0] === "index.tsv" ? { tsv: fontIndex } : join(fontsDir, rest.join("/"));
  if (top === "boards") return join(boardsDir, rest[0], "oracle", "drc", rest.slice(1).join("/"));
  if (top === "ref") return refFile(rest[0], rest[1].replace(/\.png$/, ""));
  if (top === "vs" && vsDir) return join(vsDir, rest.join("/"));
  return join(dist, parts.length ? parts.join("/") : "index.html");
}

// Font files the page fetched, in order: the core fetches one only when a text uses it (app/src/fonts.ts)
const fontRequests = [];
// The core modules the page fetched: a board alone loads the board module (app/src/main.ts coreModule)
const coreRequests = [];
const server = createServer(async (req, res) => {
  const font = /^\/fonts\/(.+\.(?:ttf|otf))$/i.exec(new URL(req.url, "http://x").pathname);
  if (font) fontRequests.push(font[1]);
  const core = /^\/core\/(.+)\.wasm$/.exec(new URL(req.url, "http://x").pathname);
  if (core) coreRequests.push(core[1]);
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
const save = (name, b64) => writeFile(join(outDir, name), Buffer.from(b64, "base64"));

const engine = { chromium, firefox }[browserName];
// WebGPU in headless Chromium: SwiftShader, or the machine's GPU with WEBGPU_ADAPTER=hardware
// (webgpu-flags.mjs; Cairo runs in the same browser build then, for comparable numbers)
const launchArgs = [...(renderer === "webgpu" && browserName === "chromium" && gpuFlags ? WEBGPU_FLAGS : []), ...LOG_FLAGS];
const channel = browserName === "chromium" ? WEBGPU_CHANNEL : undefined;
const browser = await engine.launch({ headless: true, args: launchArgs, ...(channel ? { channel } : {}) });
const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const logs = [];
page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));

const result = { browser: `${browserName} ${browser.version()}`, renderer, dpi, boards: [] };
const t0 = Date.now();
await page.goto(`${base}/?renderer=${renderer}${loseGpuAt ? `&loseGpuAt=${loseGpuAt}` : ""}`);
await page.waitForFunction(() => window.sharedcopper);
result.init = await page.evaluate(() => window.sharedcopper.ready);
if (renderer === "webgpu") {
  result.adapter = await page.evaluate(pageAdapter);
  checkAdapter(result.adapter);
}
result.initWallMs = Date.now() - t0;
// Starting the core fetches the fonts' index, no font file
result.initFontFiles = fontRequests.splice(0);
if (result.initFontFiles.length) {
  console.error(`ERROR starting the core fetched font files: ${result.initFontFiles.join(", ")}`);
  process.exitCode = 1;
}
result.coreModules = coreRequests.splice(0);
if (result.coreModules.join() !== "kicad-web-board") {
  console.error(`ERROR a board alone should load the board module only, loaded: ${result.coreModules.join(", ")}`);
  process.exitCode = 1;
}

/**
 * Layer list hover on one layer (canonical name, or an object toggle's name): hide it with its
 * checkbox, hover its row, leave it, then show it again from a hover. Throws when the preview does not
 * behave; returns the pixel counts.
 */
async function hoverPreview(layer, probe) {
  const id = await page.evaluate((l) => window.sharedcopper.layerId(l), layer);
  const row = page.locator(`#layers label.layer:has(input[data-layer="${id}"])`);
  const box = row.locator("input");
  const away = () => page.mouse.move(0, 0);
  const keep = (name) => page.evaluate((n) => window.sharedcopper.keepFrame(n), name);
  const diff = (a, b) => page.evaluate(([x, y]) => window.sharedcopper.diffFrames(x, y), [a, b]);
  const hit = () =>
    probe ? page.evaluate((p) => window.sharedcopper.client.request("sharedcopper.viewer.v1.HitTest", p), probe) : null;
  const visible = () =>
    page.evaluate((i) => window.sharedcopper.client.request("sharedcopper.viewer.v1.Layers", {})
      .then((r) => r.layers.find((l) => l.id === i).visible), id);

  await away();
  await keep("shown");
  // Control: hide and show it without the layer list (no preview). On WebGPU a few pixels then differ from before by one
  // level of 255 in a channel: the items are drawn in another order, so their blended edges round the other way
  const setVisible = (v) =>
    page.evaluate(([i, on]) => window.sharedcopper.client.request("sharedcopper.viewer.v1.SetLayerVisible", { layer: i, visible: on }), [id, v]);
  await setVisible(false);
  await setVisible(true);
  await keep("toggled");
  const plainToggle = await diff("toggled", "shown");
  await box.click(); // hides it; the pointer entered the row while it was shown: no preview
  await away();
  await keep("hidden");
  const hitHidden = await hit();
  const out = { layer, plainToggle, hidden: await diff("shown", "hidden") };
  if (!out.hidden) {
    await box.click();
    return { ...out, skipped: "nothing drawn on it" };
  }

  await row.hover();
  await keep("preview");
  const hitPreview = await hit();
  out.previewVsHidden = await diff("preview", "hidden");
  out.previewVsShown = await diff("preview", "shown");
  out.reportedVisible = await visible();
  await page.screenshot({ path: join(outDir, `${currentStem}-preview-${layer.replace(/\W/g, "_")}.png`) });
  await away();
  await keep("left");
  out.leftVsHidden = await diff("left", "hidden");

  await box.click(); // the pointer enters (a preview), then the click shows the layer for real
  await away();
  await keep("restored");
  // The GPU canvas does not redraw some object toggles identically after a hide and show (ISSUES.md):
  // compare with the frame after a plain toggle
  out.restoredVsToggled = await diff("restored", "toggled");

  const fail = [];
  if (!out.previewVsHidden) fail.push("the hover drew nothing");
  if (!out.previewVsShown) fail.push("the hover drew the layer at full strength");
  if (out.reportedVisible) fail.push("the layer list reports the previewed layer as shown");
  if (out.leftVsHidden) fail.push(`leaving the row left ${out.leftVsHidden} px changed`);
  if (out.restoredVsToggled) fail.push(`showing it from a hover differs from a plain toggle by ${out.restoredVsToggled} px`);
  if (JSON.stringify(hitPreview) !== JSON.stringify(hitHidden)) fail.push("the preview changed what a click takes");
  if (fail.length) throw new Error(`${layer} preview: ${fail.join("; ")} ${JSON.stringify(out)}`);
  return out;
}
let currentStem = "";

// The stage's pixel size, to restore the interactive view after plot-aligned renders.
const stageBox = async () => page.evaluate(() => {
  const r = document.getElementById("stage").getBoundingClientRect();
  return { x: r.left, y: r.top, w: Math.round(r.width), h: Math.round(r.height) };
});

for (const stem of boards) {
  const r = { board: stem };
  result.boards.push(r);
  try {
    let t = Date.now();
    await page.evaluate((u) => window.sharedcopper.openUrl(u).then(() => true), `/boards/${stem}/${stem}.kicad_pcb`);
    r.openWallMs = Date.now() - t;
    // A board with no outline-font text fetches no font file (one with some: only what it uses, and
    // only the first time; its layers are compared with kicad-cli's below)
    const boardText = await readFile(join(boardsDir, stem, "oracle", "drc", `${stem}.kicad_pcb`), "utf8");
    r.fontFaces = [...new Set([...boardText.matchAll(/\(face "((?:[^"\\]|\\.)*)"\)/g)].map((m) => m[1]))];
    r.fontFiles = fontRequests.splice(0);
    if (!r.fontFaces.length && r.fontFiles.length) {
      process.exitCode = 1;
      throw new Error(`no outline-font text, yet the page fetched ${r.fontFiles.join(", ")}`);
    }
    r.renderer = await page.evaluate(() => window.sharedcopper.rendererInfo());
    if (r.renderer?.renderer !== renderer && !allowFallback) throw new Error(`asked for ${renderer}, drawn with ${JSON.stringify(r.renderer)}`);
    if (loseGpuAt && r.renderer?.renderer === "webgpu") {
      // Pan until enough frames were presented for the simulated loss, then expect Cairo
      r.afterLoss = await page.evaluate(async () => {
        for (let i = 0; i < 50 && window.sharedcopper.rendererInfo()?.renderer !== "cairo"; i++) {
          window.sharedcopper.getView().pan(i % 2 ? 3 : -3, 0);
          await new Promise((res) => setTimeout(res, 200));
        }
        return window.sharedcopper.rendererInfo();
      });
      if (r.afterLoss?.renderer !== "cairo") throw new Error(`no fallback after the device loss: ${JSON.stringify(r.afterLoss)}`);
    }
    const first = await page.evaluate(() =>
      window.sharedcopper.client.request("sharedcopper.viewer.v1.Snapshot", {}).then((s) => ({ stats: s.stats, w: s.width, h: s.height })));
    r.fitFrame = first;
    await page.screenshot({ path: join(outDir, `${stem}-ui.png`) });

    // Click the first pad/track found on a grid, through the real pointer path
    const box = await stageBox();
    const target = await page.evaluate(async ({ w, h }) => {
      for (let gy = 1; gy < 12; gy++)
        for (let gx = 1; gx < 16; gx++) {
          const x = Math.round((gx * w) / 16), y = Math.round((gy * h) / 12);
          const { item } = await window.sharedcopper.client.request("sharedcopper.viewer.v1.HitTest", { x, y });
          if (item && item.net > 0) return { x, y, item };
        }
      return null;
    }, box);
    if (target) {
      await page.mouse.click(box.x + target.x, box.y + target.y);
      await page.waitForFunction(() => document.getElementById("pick").textContent.includes("highlighted"), null,
        { timeout: 30000 });
      await page.waitForTimeout(300);
      r.pick = { ...target, statusbar: await page.evaluate(() => document.getElementById("pick").textContent) };
      await page.screenshot({ path: join(outDir, `${stem}-highlight.png`) });
      await page.keyboard.press("Escape");
    }

    currentStem = stem;
    r.preview = [];
    for (const layer of ["F.Cu", "Tracks"])
      r.preview.push(await hoverPreview(layer, target ? { x: target.x, y: target.y } : null));

    if (timing.has(stem)) {
      const cx = box.w / 2, cy = box.h / 2;
      const pans = (n, d) => Array.from({ length: n }, (_, i) => ({ op: "pan", dx: i % 2 ? -d : d, dy: 0 }));
      r.timing = {};
      r.timing.fitPan = await page.evaluate((ops) => window.sharedcopper.measureFrames(ops), pans(12, 20));
      r.timing.zoomIn = await page.evaluate((ops) => window.sharedcopper.measureFrames(ops),
        Array.from({ length: 5 }, () => ({ op: "zoom", factor: 2, x: cx, y: cy })));
      r.timing.zoomedPan = await page.evaluate((ops) => window.sharedcopper.measureFrames(ops), pans(12, 20));
      r.timing.fit = await page.evaluate(() => window.sharedcopper.measureFrames([{ op: "fit" }]));
    }

    // Single layers vs kicad-cli
    r.layers = [];
    for (const layer of layers) {
      const ref = await refFile(stem, layer);
      if (!ref) {
        r.layers.push({ layer, skipped: "no reference plot" });
        continue;
      }
      try {
        const tag = `${stem}-${layer.replace(/\./g, "_")}`;
        const other = vsDir && existsSync(join(vsDir, `${tag}-ours.png`)) ? `/vs/${tag}-ours.png` : undefined;
        const c = await page.evaluate(({ u, l, d, o }) => window.sharedcopper.compareLayer(u, l, d, 1, o),
          { u: `/ref/${stem}/${layer.replace(/\./g, "_")}.png`, l: layer, d: dpi, o: other });
        await save(`${tag}-ours.png`, c.oursPng);
        await save(`${tag}-diff.png`, c.diffPng);
        if (c.vsOther?.diffPng) await save(`${tag}-vs-diff.png`, c.vsOther.diffPng);
        delete c.oursPng;
        delete c.diffPng;
        if (c.vsOther) delete c.vsOther.diffPng;
        r.layers.push(c);
      } catch (e) {
        r.layers.push({ layer, error: String(e.message || e) });
      }
    }

    // Whole board, all layers, at the same mapping (artefact for side-by-side viewing)
    const refAny = await refFile(stem, layers[0]);
    if (refAny) {
      const size = await page.evaluate(async (u) => {
        const b = await createImageBitmap(await (await fetch(u)).blob());
        return { width: b.width, height: b.height };
      }, `/ref/${stem}/${layers[0].replace(/\./g, "_")}.png`);
      const s = await page.evaluate((o) => window.sharedcopper.snapshotPng(o), { dpi, ...size });
      await save(`${stem}-all-layers.png`, s.png);
      r.allLayersMs = s.stats.total;
    }

    // Back to the interactive view
    await page.evaluate(({ w, h }) => window.sharedcopper.resize(w, h), box);
    t = Date.now();
  } catch (e) {
    r.error = String(e.stack || e);
    r.consoleTail = logs.slice(-15);
  }
  console.error(`${stem}: ${r.error ? "ERROR " + r.error.split("\n")[0] : "ok"}`);
}

result.wallMs = Date.now() - t0;
result.consoleErrors = logs.filter((l) => l.startsWith("error") || l.startsWith("pageerror")).slice(-30);
await writeFile(join(outDir, "results.json"), JSON.stringify(result, null, 2));
await writeFile(join(outDir, "console.log"), logs.join("\n") + "\n");
console.log(JSON.stringify(result));
await browser.close();
server.close();
