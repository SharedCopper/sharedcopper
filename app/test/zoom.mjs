// SPDX-License-Identifier: AGPL-3.0-or-later
// Zoom stutter regression test (M5 item 7): rapid alternating wheel zooms on big boards, in headless
// Chromium (nothing opens on any screen), with Cairo and with WebGPU (SwiftShader).
//
// What the user saw: "when I zoom in and out quickly ... it jumps large and small for a few frames".
// The view shows the last drawn frame under a CSS transform for the zoom steps not drawn yet; the
// frame's image and that transform must change in the same rendering update, or for a frame the new
// image shows under the old transform (zoomed twice) or the old image without it (zoom undone).
//
// How it checks what was on screen: it records the page's composited frames (CDP screencast: the
// display compositor's output, worker canvas and page together). A wheel listener puts the zoom the
// user asked for (the view's requested scale, in quarter steps) into a 6-bit marker in the corner of
// the page, outside the board; the marker is page DOM, so it changes in the same update as the view's
// CSS transform. For each recorded frame the board's apparent size and centre (bounding box of the
// non-background pixels in the stage; drawing sheet off, zoomed out so everything stays inside) must
// match the marker's zoom: the effective world -> screen mapping (shown image's camera then the CSS
// transform) equals the latest requested camera. A calibration pass (one step at a time, settled)
// first proves the measurement itself.
//
//   node zoom.mjs --dist app/dist --core <dir> --fonts <dir> --out <dir> [--renderers cairo,webgpu]
//                 [--seconds 6] board.kicad_pcb...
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
const renderers = opt("renderers", "cairo,webgpu").split(",");
const seconds = Number(opt("seconds", "6"));
const boards = args;

/** One wheel step zooms by this factor (view.ts: exp(-deltaY * 0.0015)). */
const STEP = 1.2;
const DELTA = Math.log(STEP) / 0.0015;
/** Levels 0..LEVELS above the start zoom. */
const LEVELS = 3;
/** Start zoom relative to fit: small enough that the board stays inside the stage at the top level. */
const START = 0.45;
/** A frame fails when its size or centre is off the requested zoom by more than this (a step is 20%). */
const TOLERANCE = 0.04;
/** Fewest recorded frames a run must check (SwiftShader composites only a frame or two a second on vme-wren). */
const MIN_FRAMES = 10;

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};

// In the page: the marker, frame bookkeeping, and waiting for a frame that includes a camera op.
function installProbe() {
  const k = window.sharedcopper;
  const view = k.getView();
  const marker = document.createElement("div");
  marker.style.cssText = "position:fixed;left:0;top:0;z-index:99999;display:flex;background:#808080;padding:2px";
  const cells = Array.from({ length: 6 }, () => {
    const c = document.createElement("div");
    c.style.cssText = "width:10px;height:10px;margin-right:2px";
    marker.append(c);
    return c;
  });
  document.body.append(marker);
  const probe = {
    base: view.cssPerNm(),
    frames: [],
    /** Requested zoom in quarter steps above the start, offset by 32 (what the marker shows). */
    code() {
      const q = Math.round((Math.log(view.cssPerNm() / probe.base) / Math.log(1.2)) * 4) + 32;
      return Math.max(0, Math.min(63, q));
    },
    show() {
      const q = probe.code();
      cells.forEach((c, i) => (c.style.background = (q >> (5 - i)) & 1 ? "#fff" : "#000"));
    },
  };
  k.client.on("sharedcopper.viewer.v1.Frame", (f) => {
    probe.frames.push({ seq: f.seq, total: f.stats.total, blitMs: f.blitMs, t: performance.now() });
  });
  // Bubbles up after the canvas's own wheel handler, in the same task
  window.addEventListener("wheel", () => probe.show(), { passive: true });
  probe.show();
  window.__zoomProbe = probe;
}

// In the page: a recorded frame's marker code and the board's bounding box in the stage.
async function analyseFrame({ data, stage, bg }) {
  {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const c = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    const px = (x, y) => ctx.getImageData(x, y, 1, 1).data;
    let code = 0;
    for (let i = 0; i < 6; i++) code = (code << 1) | (px(2 + i * 12 + 5, 7)[0] > 128 ? 1 : 0);
    const { data: d, width } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    const background = bg ?? Array.from(d.subarray(((stage.y + 3) * width + stage.x + 3) * 4, ((stage.y + 3) * width + stage.x + 3) * 4 + 3));
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let y = stage.y + 1; y < stage.y + stage.h - 1; y++)
      for (let x = stage.x + 1; x < stage.x + stage.w - 1; x++) {
        const o = (y * width + x) * 4;
        if (Math.abs(d[o] - background[0]) + Math.abs(d[o + 1] - background[1]) + Math.abs(d[o + 2] - background[2]) > 60) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    return { code, background, box: x1 >= x0 ? { x0, y0, x1, y1 } : null };
  }
}

const result = { tolerance: TOLERANCE, step: STEP, seconds, runs: [] };
let failed = false;

for (const renderer of renderers) {
  const browser = await chromium.launch({
    headless: true,
    args: [...(renderer === "webgpu" ? WEBGPU_FLAGS : []), ...LOG_FLAGS],
  });
  for (const [bi, boardPath] of boards.entries()) {
    const stem = basename(boardPath, ".kicad_pcb");
    const run = { board: stem, renderer, browser: `chromium ${browser.version()}` };
    result.runs.push(run);
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const logs = [];
    page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
    page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
    try {
      await page.goto(`${base}/?renderer=${renderer}`);
      await page.waitForFunction(() => window.sharedcopper);
      await page.evaluate(() => window.sharedcopper.ready);
      await page.evaluate((u) => window.sharedcopper.openUrl(u).then(() => true), `/boards/${bi}/${stem}.kicad_pcb`);
      run.rendererInfo = await page.evaluate(() => window.sharedcopper.rendererInfo());
      if (run.rendererInfo?.renderer !== renderer) throw new Error(`asked for ${renderer}, drawn with ${JSON.stringify(run.rendererInfo)}`);

      const stage = await page.evaluate(() => {
        const r = document.getElementById("stage").getBoundingClientRect();
        return { x: Math.ceil(r.left), y: Math.ceil(r.top), w: Math.floor(r.width), h: Math.floor(r.height) };
      });
      if (stage.y < 16 && stage.x < 80) throw new Error(`the marker would cover the stage (${JSON.stringify(stage)})`);
      const center = { x: stage.w / 2, y: stage.h / 2 };
      // Drawing sheet off (it reaches past the stage); fit, then zoom out to the start level
      await page.evaluate(async ({ c, start }) => {
        const k = window.sharedcopper;
        await k.client.request("sharedcopper.viewer.v1.Configure", { drawingSheet: false });
        const view = k.getView();
        const wait = (seq) =>
          new Promise((resolve) => {
            const off = k.client.on("sharedcopper.viewer.v1.Frame", (f) => f.seq >= seq && (off(), resolve()));
          });
        await wait(view.fit());
        await wait(view.zoomAt(start, c.x, c.y));
      }, { c: center, start: START });
      await page.evaluate(installProbe);
      await page.mouse.move(stage.x + center.x, stage.y + center.y);

      const cdp = await context.newCDPSession(page);
      let recording = [];
      let lastRecorded = Date.now();
      cdp.on("Page.screencastFrame", ({ data, sessionId, metadata }) => {
        recording.push({ data, t: metadata.timestamp });
        lastRecorded = Date.now();
        void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
      });
      await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1 });
      await sleep(500);

      // Calibration: one step at a time, each settled; the last recorded frame of each level.
      // Settled: every camera op drawn (no pending CSS transform left), then no new composited frame for
      // a while (on SwiftShader the GPU's work, which the compositor waits for, takes seconds)
      const settle = async () => {
        await page.waitForFunction(() => window.sharedcopper.getView().pending.length === 0, null, { timeout: 60000 });
        const quiet = renderer === "webgpu" ? 4000 : 800;
        const until = Date.now() + 60000;
        await sleep(quiet);
        while (Date.now() - lastRecorded < quiet && Date.now() < until) await sleep(200);
      };
      const calibration = [];
      for (const dir of [0, -1, -1, -1, 1, 1, 1]) {
        if (dir) await page.mouse.wheel(0, dir * DELTA);
        await settle();
        calibration.push(recording.at(-1).data);
      }
      // The rapid part: bursts of steps up to the top level and back, with short random gaps
      recording = [];
      const t0 = Date.now();
      let wheels = 0;
      // On SwiftShader input waits for the GPU-bound frames (a wheel can take a second): longer there
      while (Date.now() - t0 < seconds * 1000 * (renderer === "webgpu" ? 2 : 1)) {
        for (const dir of [-1, 1]) {
          const gap = Math.random() * 25;
          for (let i = 0; i < LEVELS; i++) {
            await page.mouse.wheel(0, dir * DELTA);
            wheels++;
            if (gap > 1) await sleep(gap);
          }
          await sleep(Math.random() * 80);
        }
      }
      // Let the last frame land
      await settle();
      await cdp.send("Page.stopScreencast");
      run.wheels = wheels;
      run.recordedFrames = recording.length;

      // One frame per call: the DevTools pipe takes at most 100 MB per message
      const analyse = async (frames, bg) => {
        const out = [];
        for (const data of frames) out.push(await page.evaluate(analyseFrame, { data, stage, bg }));
        return out;
      };
      const cal = await analyse(calibration, null);
      const bg = cal[0].background;
      const rapid = await analyse(recording.map((f) => f.data), bg);
      const probe = await page.evaluate(() => {
        const p = window.__zoomProbe;
        return { frames: p.frames, finalCode: p.code() };
      });

      // Expected box at a code, from the level-0 box: scaled about the zoom point (the stage centre)
      const b0 = cal[0].box;
      if (!b0) throw new Error("calibration: nothing drawn at the start level");
      const P = { x: stage.x + center.x, y: stage.y + center.y };
      const W0 = b0.x1 - b0.x0, H0 = b0.y1 - b0.y0;
      const C0 = { x: (b0.x0 + b0.x1) / 2, y: (b0.y0 + b0.y1) / 2 };
      const check = (f) => {
        if (!f.box) return { code: f.code, error: Infinity, why: "nothing drawn" };
        const s = STEP ** ((f.code - 32) / 4);
        const w = f.box.x1 - f.box.x0, h = f.box.y1 - f.box.y0;
        const cx = (f.box.x0 + f.box.x1) / 2, cy = (f.box.y0 + f.box.y1) / 2;
        const ex = P.x + (C0.x - P.x) * s, ey = P.y + (C0.y - P.y) * s;
        const errW = w / (W0 * s) - 1, errH = h / (H0 * s) - 1;
        const errC = Math.hypot(cx - ex, cy - ey) / (Math.max(W0, H0) * s);
        // The scale the frame shows, in steps relative to the requested one (+1: zoomed in a step too far)
        const shownSteps = Math.log(w / W0) / Math.log(STEP) - (f.code - 32) / 4;
        return {
          code: f.code,
          errW: +errW.toFixed(4),
          errH: +errH.toFixed(4),
          errC: +errC.toFixed(4),
          shownSteps: +shownSteps.toFixed(2),
          error: Math.max(Math.abs(errW), Math.abs(errH), errC),
        };
      };
      run.calibration = cal.map(check);
      const calOk = run.calibration.every((c) => c.error < 0.015) &&
        run.calibration.map((c) => c.code).join(",") === "32,36,40,44,40,36,32";
      const checks = rapid.map(check);
      const bad = checks.filter((c) => !(c.error <= TOLERANCE));
      const seqs = probe.frames.map((f) => f.seq);
      const backwards = seqs.filter((s, i) => i > 0 && s < seqs[i - 1]).length;
      run.result = {
        calibrationOk: calOk,
        frames: checks.length,
        badFrames: bad.length,
        maxError: +Math.max(0, ...checks.map((c) => c.error)).toFixed(4),
        maxStepsOff: Math.max(0, ...checks.map((c) => Math.abs(c.shownSteps ?? 0))),
        levelsSeen: [...new Set(checks.map((c) => c.code))].sort((a, b) => a - b),
        workerFrames: probe.frames.length,
        seqBackwards: backwards,
        finalCode: probe.finalCode,
        medianCoreMs: median(probe.frames.map((f) => f.total)),
        medianBlitMs: median(probe.frames.map((f) => f.blitMs)),
      };
      run.badExamples = bad.slice(0, 12);
      const ok = calOk && bad.length === 0 && backwards === 0 && checks.length >= MIN_FRAMES && probe.finalCode === 32;
      run.ok = ok;
      if (!ok) failed = true;
      // The worst frame, for looking at
      const worst = checks.reduce((w, c, i) => (c.error > (checks[w]?.error ?? -1) ? i : w), 0);
      if (recording[worst]) await writeFile(join(outDir, `${stem}-${renderer}-worst.png`), Buffer.from(recording[worst].data, "base64"));
      await writeFile(join(outDir, `${stem}-${renderer}-start.png`), Buffer.from(calibration[0], "base64"));
    } catch (e) {
      run.error = String(e.stack || e);
      run.consoleTail = logs.slice(-15);
      failed = true;
    }
    run.consoleErrors = logs.filter((l) => l.startsWith("error") || l.startsWith("pageerror")).slice(-10);
    console.error(`${stem} (${renderer}): ${run.error ? "ERROR " + run.error.split("\n")[0] : run.ok ? "ok" : "FAIL"} ` +
      JSON.stringify(run.result ?? {}));
    await context.close();
  }
  await browser.close();
}

await writeFile(join(outDir, "results.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result.runs.map((r) => ({ board: r.board, renderer: r.renderer, ok: r.ok, ...r.result, error: r.error }))));
server.close();
process.exit(failed ? 1 : 0);
