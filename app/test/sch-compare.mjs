// SPDX-License-Identifier: AGPL-3.0-or-later
// Schematic viewer comparison (runs in the Playwright image on the build host, headless): serves the
// built app with the cross-origin isolation headers, loads each project of the corpus into the
// page's core Worker (the same protocol the project page uses), and draws every sheet with the
// schematic canvas (Cairo, or KiCad's GPU canvas on WebGPU) in print mode at kicad-cli's PNG mapping,
// then compares it with kicad-cli's `sch export png` of the sheet (scripts/compare/sch-plot-refs.sh)
// per colour class of the default theme (app/src/testing.ts compareSheet):
//   nosheet  without the drawing sheet, against `sch export png -e`: the schematic's own items
//   full     with it, against `sch export png`: the page as plotted
//   vs       (with --vs <other run's out dir>) against the other renderer's drawing of the sheet
// Writes results.json, <stem>/<page>-ours.png and <stem>/<page>-diff.png (red: ours only, blue:
// kicad-cli's only, beyond 1 px) to --out.
//
//   node sch-compare.mjs --dist app/dist --core <dir> --fonts <dir> --sch build/viewer/sch --out <dir>
//                        [--dpi 150] [--renderer cairo|webgpu] [--vs <dir>] [stem ...]
import { createServer } from "node:http";
import { readFile, readdir, mkdir, writeFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, posix, relative } from "node:path";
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
const schDir = opt("sch");
const outDir = opt("out");
const dpi = Number(opt("dpi", "150"));
const renderer = opt("renderer", "cairo");
const vsDir = opt("vs");
const stems = args.length ? args : (await readdir(schDir)).filter((d) => existsSync(join(schDir, d, "node", "sheets.json")));

const types = {
  ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm", ".html": "text/html",
  ".json": "application/json", ".css": "text/css", ".png": "image/png", ".ttf": "font/ttf", ".otf": "font/otf",
};
// The fonts' index, as the server serves it (server/scripts/font-index.mjs)
const fontIndex = fontsDir && existsSync(fontsDir) ? fontIndexOf(coreDir, fontsDir) : "";

// /core/*, /fonts/*, /proj/<stem>/<file> the project, /ref|refns/<stem>/<page>.png kicad-cli's plots,
// /vs/<stem>/<page>-ours.png the other renderer's drawings, anything else the app
async function route(path) {
  // posix: URL paths keep their slashes on Windows too
  const parts = posix.normalize(decodeURIComponent(path)).split("/").filter(Boolean);
  const [top, ...rest] = parts;
  if (top === "core") return join(coreDir, rest.join("/"));
  if (top === "fonts") return rest[0] === "index.tsv" ? { tsv: fontIndex } : join(fontsDir, rest.join("/"));
  if (top === "proj") return join(schDir, rest[0], "project", ...rest.slice(1));
  if (top === "ref") return join(schDir, rest[0], "ref", rest[1]);
  if (top === "refns") return join(schDir, rest[0], "ref-nosheet", rest[1]);
  if (top === "vs" && vsDir) return join(vsDir, ...rest);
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

async function projectFiles(dir) {
  const out = [];
  const wanted = /\.(kicad_sch|kicad_pro|kicad_prl|kicad_sym|kicad_mod)$|^(sym|fp)-lib-table$/;
  async function walk(d) {
    for (const name of await readdir(d)) {
      const p = join(d, name);
      if ((await stat(p)).isDirectory()) await walk(p);
      else if (wanted.test(name)) out.push(relative(dir, p).split("\\").join("/"));
    }
  }
  await walk(dir);
  return out;
}

await mkdir(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true, args: [...(renderer === "webgpu" ? WEBGPU_FLAGS : []), ...LOG_FLAGS] });
const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 })).newPage();
const logs = [];
page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
await page.goto(`${base}/?renderer=${renderer}&core=full`);
await page.waitForFunction(() => window.sharedcopper);
const result = { browser: `chromium ${browser.version()}`, renderer, dpi, init: await page.evaluate(() => window.sharedcopper.ready), projects: [] };

let failed = false;
for (const stem of stems) {
  const sheetsJson = JSON.parse(await readFile(join(schDir, stem, "node", "sheets.json"), "utf8"));
  const root = (await readdir(join(schDir, stem, "project"))).find((f) => f === `${stem}.kicad_sch`) ?? `${stem}.kicad_sch`;
  const files = await projectFiles(join(schDir, stem, "project"));
  const p = { stem, sheets: [] };
  try {
    const opened = await page.evaluate(([b, f, r, rend]) => window.sharedcopper.schOpen(b, f, r, rend), [`${base}/proj/${stem}`, files, root, renderer]);
    p.loadMs = opened.loadMs;
    p.renderer = opened.renderer;
    if (opened.renderer !== renderer) throw new Error(`drew with ${opened.renderer}: ${opened.fallback}`);
    if (opened.sheets.length !== sheetsJson.length) throw new Error(`${opened.sheets.length} sheets, Node listed ${sheetsJson.length}`);
    await mkdir(join(outDir, stem), { recursive: true });
    for (const sheet of opened.sheets) {
      const file = `${sheet.page.replace(/\//g, "_")}.png`;
      if (!existsSync(join(schDir, stem, "ref-nosheet", file))) {
        p.sheets.push({ path: sheet.path, page: sheet.page, error: "no kicad-cli plot" });
        failed = true;
        continue;
      }
      const cmp = (url, drawingSheet, keepPng) =>
        page.evaluate(([path, u, d, ds, k]) => window.sharedcopper.compareSheet(path, u, d, { drawingSheet: ds, keepPng: k }), [sheet.path, url, dpi, drawingSheet, keepPng]);
      const nosheet = await cmp(`${base}/refns/${stem}/${file}`, false, true);
      await writeFile(join(outDir, stem, `${sheet.page.replace(/\//g, "_")}-ours.png`), Buffer.from(nosheet.oursPng, "base64"));
      await writeFile(join(outDir, stem, `${sheet.page.replace(/\//g, "_")}-diff.png`), Buffer.from(nosheet.diffPng, "base64"));
      const full = await cmp(`${base}/ref/${stem}/${file}`, true, false);
      let vs;
      if (vsDir && existsSync(join(vsDir, stem, `${sheet.page.replace(/\//g, "_")}-ours.png`))) {
        vs = await cmp(`${base}/vs/${stem}/${sheet.page.replace(/\//g, "_")}-ours.png`, false, false);
        delete vs.diffPng;
      }
      delete nosheet.oursPng;
      delete nosheet.diffPng;
      delete full.diffPng;
      p.sheets.push({ path: sheet.path, page: sheet.page, name: sheet.name, nosheet, full, vs });
      console.error(`  ${stem} page ${sheet.page}: ${(nosheet.mismatchBeyondTolerance * 100).toFixed(2)}% (${full.renderMs.toFixed(0)} ms)`);
    }
    await page.evaluate(() => window.sharedcopper.schClose());
  } catch (e) {
    p.error = String(e?.stack || e);
    failed = true;
    console.error(`  ${stem}: ${p.error}`);
  }
  result.projects.push(p);
}

result.logs = logs.filter((l) => /error|warn/i.test(l)).slice(0, 200);
await writeFile(join(outDir, "results.json"), JSON.stringify(result, null, 2));
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
