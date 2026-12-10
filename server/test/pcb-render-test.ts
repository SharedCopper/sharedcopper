// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The git renders' 3D views (server/src/models.ts, plans/pcb-iso-renders.md) on a real board: its footprints'
// models fetched from KiCad's 3D model library (models.lock) and the project's files, turned into scenes by the
// models module, and drawn by KiCad's raytracer in the job worker's core. Checks that the views come out the same
// bytes every time: again in the same core, and in a new core with the scenes kept from the first run; and that the
// hash of their inputs (what lets a commit keep them) follows the board, not the project's other files.
//
//   node server/test/pcb-render-test.ts --core <dir> [--fonts <dir>] --board <x.kicad_pcb> --out <dir>
//     [--library <cache dir>]       exits 1 if a check fails
// Output: <out>/results.json, <out>/<run>-<view>.png, <out>/scenes/ (the scene cache)

import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { JobRunner } from "../src/jobs.ts";
import { BoardRenderer, Packages3D, readModelsLock, repoFilesOf, SceneCache, type RenderedViews, type RenderViews } from "../src/models.ts";

const { values } = parseArgs({
  options: { core: { type: "string" }, fonts: { type: "string" }, board: { type: "string" }, out: { type: "string" }, library: { type: "string" } },
});
if (!values.core || !values.board || !values.out) throw new Error("--core, --board and --out are required");
const out = resolve(values.out);
rmSync(join(out, "scenes"), { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const boardPath = resolve(values.board);
const stem = basename(boardPath).replace(/\.kicad_pcb$/, "");
const projectDir = dirname(boardPath);
const pcb = new Uint8Array(readFileSync(boardPath));
let pro: Uint8Array | null = null;
try {
  pro = new Uint8Array(readFileSync(join(projectDir, `${stem}.kicad_pro`)));
} catch {}
// The project's files, as a commit's tree has them
const tree = new Map<string, Uint8Array>();
const walk = (dir: string) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else tree.set(relative(projectDir, p).split("\\").join("/"), new Uint8Array(readFileSync(p)));
  }
};
walk(projectDir);

const views: RenderViews = JSON.parse(process.env.RENDER_VIEWS || "null") ?? {
  front: { side: "top", rotate: "315,0,45", width: 1200, height: 900, quality: "basic", background: "transparent" },
  back: { side: "bottom", rotate: "315,0,315", width: 1200, height: 900, quality: "basic", background: "transparent" },
};

const lock = readModelsLock(fileURLToPath(new URL("../../models.lock", import.meta.url)));
const library = new Packages3D(lock, resolve(values.library ?? join(out, "packages3D")));
const scenes = new SceneCache(join(out, "scenes"));
const coreOptions = { coreDir: resolve(values.core), fontsDir: values.fonts ? resolve(values.fonts) : undefined, threads: 8 };

let failed = 0;
const check = (name: string, pass: boolean, detail?: unknown) => {
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
  if (!pass) failed++;
};

const results: Record<string, unknown> = { board: boardPath, library: library.name, views };
const run = async (name: string, jobs: JobRunner) => {
  const t = performance.now();
  const r = await new BoardRenderer(jobs, library, scenes, (l) => console.log(`  ${l}`)).render({ pcb, pro, stem }, repoFilesOf(tree), views);
  const ms = performance.now() - t;
  for (const [view, png] of r.images) writeFileSync(join(out, `${name}-${view}.png`), png);
  console.log(`${name}: ${r.images.size} view(s) in ${ms.toFixed(0)} ms; models ${r.models.total - r.models.missing.length}/${r.models.total}`);
  for (const [view, why] of r.failed) console.log(`  ${view}: ${why}`);
  results[name] = { ms, images: [...r.images.keys()], failed: Object.fromEntries(r.failed), models: r.models, retry: r.retry };
  return r;
};
const same = (a: RenderedViews, b: RenderedViews) =>
  a.images.size > 0 && a.images.size === b.images.size && [...a.images].every(([v, png]) => Buffer.from(png).equals(Buffer.from(b.images.get(v) ?? new Uint8Array())));

const jobs = new JobRunner(coreOptions);
const cold = await run("cold", jobs);
check("R1 every view renders", cold.images.size === Object.keys(views).length && !cold.failed.size, Object.fromEntries(cold.failed));
check("R2 the library's models load", cold.models.missing.every((m) => !m.model.includes("3DMODEL_DIR")), cold.models.missing);
const again = await run("again", jobs);
check("R3 the same views again in the same core", same(cold, again));
await jobs.close();

const jobs2 = new JobRunner(coreOptions);
const warm = await run("warm", jobs2);
check("R4 the same views in a new core, from the kept scenes", same(cold, warm));
const renderer = new BoardRenderer(jobs2, library, scenes);
const inputs = async (b: Uint8Array, t: Map<string, Uint8Array>) => (await renderer.prepare({ pcb: b, pro, stem }, repoFilesOf(t), views)).inputs;
const base = await inputs(pcb, tree);
const sheet = [...tree.keys()].find((p) => p.endsWith(".kicad_sch"));
const otherTree = new Map(tree);
if (sheet) otherTree.set(sheet, new Uint8Array([...tree.get(sheet)!, 0x0a]));
const inputsResult = { base, again: await inputs(pcb, tree), sheetChanged: await inputs(pcb, otherTree), boardChanged: await inputs(new Uint8Array([...pcb, 0x0a]), tree) };
results.inputs = inputsResult;
check(
  "R5 the views' inputs: the same for the same board, a schematic edit, not for a board edit",
  !!sheet && inputsResult.again === base && inputsResult.sheetChanged === base && inputsResult.boardChanged !== base,
  inputsResult,
);
await jobs2.close();

results.failed = failed;
writeFileSync(join(out, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
process.exit(failed ? 1 : 0);
