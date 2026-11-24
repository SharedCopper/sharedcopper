// SPDX-License-Identifier: AGPL-3.0-or-later
// Smoke test of the schematic viewer (sch_viewer.h through the Embind API) under Node: loads a
// project's hierarchy, then for every sheet draws the whole page with eeschema's SCH_VIEW +
// SCH_PAINTER into the Cairo buffer GAL in print mode, at the same pixels as
// `kicad-cli sch export png --dpi <dpi>` (page origin at the top left, round(mils * dpi / 1000) px),
// writes it as PNG, and checks the viewer's API on it: hit test, net highlight, symbol search.
//
//   node sch-viewer-smoke.mjs <kicad-web-core.mjs> <out-dir> <dpi> <project dir> <root.kicad_sch>
//   env: THREADS, FONT_DIR (sets KICAD_WEB_FONT_DIRS), EDITOR=1 (editor look, not print mode)
//
// Output: <out-dir>/<page>.png per sheet (page number, '/' replaced), sheets.json, and one JSON line
// per sheet on stdout.

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { png } from "./png.mjs";

const [modulePath, outDir, dpiArg, projectDir, root] = process.argv.slice(2);
const dpi = Number(dpiArg);
const threads = Number(process.env.THREADS || 8);
const t = () => performance.now();

const files = {};
const wanted = /\.(kicad_sch|kicad_pro|kicad_prl|kicad_sym|kicad_mod)$|^(sym|fp)-lib-table$/;
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (wanted.test(name)) files[relative(projectDir, p).split("\\").join("/")] = readFileSync(p);
  }
})(projectDir);

const { default: createKiCadCore } = await import(pathToFileURL(modulePath).href);
const core = await createKiCadCore();
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, `MaximumThreads=${threads}\n`);
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
if (process.env.FONT_DIR && existsSync(process.env.FONT_DIR)) {
  core.FS.mkdirTree("/fonts");
  for (const f of readdirSync(process.env.FONT_DIR).filter((n) => /\.(ttf|otf)$/i.test(n)))
    core.FS.writeFile(`/fonts/${f}`, readFileSync(join(process.env.FONT_DIR, f)));
  core.setEnv("KICAD_WEB_FONT_DIRS", "/fonts");
}
core.init("{}");
mkdirSync(outDir, { recursive: true });

let failed = false;
const h = core.schLoad(files, root);
const sheets = JSON.parse(core.schSheets(h));
writeFileSync(join(outDir, "sheets.json"), JSON.stringify(sheets, null, 2));

let t1 = t();
const v = core.schViewerCreate(h, 64, 64);
const createMs = t() - t1;
if (!process.env.EDITOR) core.viewerConfigure(v, JSON.stringify({ print: true }));

for (const sheet of sheets) {
  const r = { project: root, sheet: sheet.path, name: sheet.name, page: sheet.page, file: sheet.file };
  try {
    if (!core.schViewerShowSheet(v, sheet.path)) throw new Error("schViewerShowSheet refused the path");
    // kicad-cli's PNG plot: the page at dpi, origin at the top left (SCH_PLOTTER::plotOneSheetPNG)
    const w = Math.round((sheet.pageMils[0] * dpi) / 1000);
    const hgt = Math.round((sheet.pageMils[1] * dpi) / 1000);
    core.viewerResize(v, w, hgt);
    core.viewerSetViewport(v, 0, 0, 25.4e6 / dpi);
    t1 = t();
    core.viewerRender(v, true);
    r.frameMs = t() - t1;
    r.stats = JSON.parse(core.viewerFrameStats(v));
    const cam = JSON.parse(core.viewerCamera(v));
    r.size = [cam.width, cam.height];
    const shown = JSON.parse(core.schViewerSheet(v));
    if (shown.path !== sheet.path) throw new Error(`showing ${shown.path}, not ${sheet.path}`);
    const file = `${String(sheet.page || sheets.indexOf(sheet) + 1).replace(/[\\/]/g, "_")}.png`;
    writeFileSync(join(outDir, file), png(cam.width, cam.height, core.viewerPixels(v)));
    r.png = file;

    // A symbol of this sheet: find it by reference, hit test its centre, highlight a net there
    const symbols = JSON.parse(core.schFindSymbols(h, JSON.stringify([]))); // nothing asked: nothing found
    if (symbols.length) throw new Error("schFindSymbols([]) found symbols");
    r.hits = 0;
    for (let y = 0.2; y <= 0.8 && !r.symbol; y += 0.05) {
      for (let x = 0.2; x <= 0.8 && !r.symbol; x += 0.05) {
        const hit = JSON.parse(core.viewerHitTest(v, x * cam.width, y * cam.height));
        if (!hit) continue;
        r.hits++;
        if (hit.symbol && !hit.symbol.power) r.symbol = hit.symbol;
        if (hit.net && !r.net) r.net = hit.net;
      }
    }
    if (r.symbol) {
      const found = JSON.parse(core.schFindSymbols(h, JSON.stringify([r.symbol.reference])));
      r.found = found.filter((f) => f.path === sheet.path).length;
      if (!found.some((f) => f.uuid === r.symbol.uuid)) throw new Error(`schFindSymbols did not find ${r.symbol.reference}`);
      core.schSelectionSet(h, JSON.stringify([r.symbol.uuid]));
    }
    if (r.net) {
      core.schViewerHighlightNet(v, r.net);
      if (JSON.parse(core.viewerHighlight(v)).net !== r.net) throw new Error("highlight not kept");
      r.netSheets = JSON.parse(core.schNetSheets(h, r.net)).sheets.length;
      if (!r.netSheets) throw new Error(`net ${r.net} is on no sheet`);
      core.viewerRender(v, false);
      writeFileSync(join(outDir, `${file.replace(/\.png$/, "")}-highlight.png`), png(cam.width, cam.height, core.viewerPixels(v)));
      core.schViewerHighlightNet(v, "");
      core.schSelectionSet(h, "[]");
    }
  } catch (e) {
    r.error = String(e?.stack || e);
    failed = true;
  }
  console.log(JSON.stringify(r));
}
console.log(JSON.stringify({ project: root, sheets: sheets.length, createMs }));
core.schFree(h);
process.exit(failed ? 1 : 0);
