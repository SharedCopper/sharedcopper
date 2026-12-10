// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The board's 3D model files (server/src/models.ts, plans/pcb-3d-export-b3d3.md) on a real board: its footprints'
// models fetched from KiCad's 3D model library (models.lock) and the project's files, read by KiCad's STEP exporter in
// the job worker's core with OCCT (kicad-web-core-mcad). Checks that each file comes out the same bytes every time
// (again in the same core, and in a new core; STEP is only reported, see `note`), and that the hash of the inputs
// follows the board, not the project's other files. Records each file's size and time.
//
//   node server/test/pcb-model-test.ts --core <dir> [--fonts <dir>] --board <x.kicad_pcb> --out <dir>
//     [--library <cache dir>]       exits 1 if a check fails
// Output: <out>/results.json, <out>/<run>-<file>

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { JobRunner } from "../src/jobs.ts";
import { BoardRenderer, Packages3D, readModelsLock, repoFilesOf, SceneCache, type ExportedModel, type ModelExports } from "../src/models.ts";

const { values } = parseArgs({
  options: { core: { type: "string" }, fonts: { type: "string" }, board: { type: "string" }, out: { type: "string" }, library: { type: "string" } },
});
if (!values.core || !values.board || !values.out) throw new Error("--core, --board and --out are required");
const out = resolve(values.out);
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

// The plain bodies (STEP's default) and the board with its copper, silkscreen and mask (the viewing STL's default)
const detail = { "include-tracks": true, "include-pads": true, "include-zones": true, "include-silkscreen": true, "include-soldermask": true };
const exports: ModelExports = JSON.parse(process.env.MODEL_EXPORTS || "null") ?? {
  "pcb.step": { command: "step", options: { "subst-models": true } },
  "pcb.stl": { command: "stl", options: { "subst-models": true, ...detail } },
  "pcb-plain.stl": { command: "stl", options: { "subst-models": true } },
  "pcb-detail.step": { command: "step", options: { "subst-models": true, ...detail } },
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

const results: Record<string, unknown> = { board: boardPath, library: library.name, exports };
const run = async (name: string, jobs: JobRunner) => {
  const t = performance.now();
  const r = await new BoardRenderer(jobs, library, scenes, (l) => console.log(`  ${l}`)).prepareModel({ pcb, pro, stem }, repoFilesOf(tree), exports).then((p) => p.make());
  const ms = performance.now() - t;
  for (const [file, data] of r.files) writeFileSync(join(out, `${name}-${file}`), data);
  console.log(`${name}: ${r.files.size} file(s) in ${ms.toFixed(0)} ms; models ${r.models.total - r.models.missing.length}/${r.models.total}`);
  for (const [file, data] of r.files) console.log(`  ${file}: ${(data.length / 1e6).toFixed(2)} MB in ${r.ms[file]?.toFixed(0)} ms`);
  for (const [file, why] of r.failed) console.log(`  ${file}: ${why}`);
  results[name] = {
    ms,
    files: Object.fromEntries([...r.files].map(([f, d]) => [f, { bytes: d.length, ms: r.ms[f] }])),
    failed: Object.fromEntries(r.failed),
    models: r.models,
    retry: r.retry,
  };
  return r;
};
const differing = (a: ExportedModel, b: ExportedModel) =>
  [...a.files].filter(([f, d]) => !Buffer.from(d).equals(Buffer.from(b.files.get(f) ?? new Uint8Array()))).map(([f]) => f);
// STEP isn't the same bytes yet (plans/pcb-3d-export-b3d3.md Findings: OCCT's writer numbers products and assembly
// usages from counters kept across writes, and its colour styles differ between cores): reported, not checked
const isStep = (f: string) => /\.(step|stp|stpz)$/i.test(f);
const note = (name: string, files: string[]) => {
  console.log(`note ${name}: ${files.length ? `STEP differs: ${files.join(", ")}` : "STEP the same too"}`);
  (results.stepDiffers ??= {} as Record<string, string[]>);
  (results.stepDiffers as Record<string, string[]>)[name] = files;
};

const jobs = new JobRunner(coreOptions);
const cold = await run("cold", jobs);
check("M1 every file exports", cold.files.size === Object.keys(exports).length && !cold.failed.size, Object.fromEntries(cold.failed));
check("M2 the library's models are found", cold.models.missing.every((m) => !m.model.includes("3DMODEL_DIR")), cold.models.missing);
const again = await run("again", jobs);
check("M3 the same files again in the same core (but STEP)", cold.files.size > 0 && !differing(cold, again).filter((f) => !isStep(f)).length, differing(cold, again));
note("again", differing(cold, again).filter(isStep));
await jobs.close();

const jobs2 = new JobRunner(coreOptions);
const fresh = await run("fresh", jobs2);
check("M4 the same files in a new core (but STEP)", cold.files.size > 0 && !differing(cold, fresh).filter((f) => !isStep(f)).length, differing(cold, fresh));
note("fresh", differing(cold, fresh).filter(isStep));
const renderer = new BoardRenderer(jobs2, library, scenes);
const inputs = async (b: Uint8Array, t: Map<string, Uint8Array>) => (await renderer.prepareModel({ pcb: b, pro, stem }, repoFilesOf(t), exports)).inputs;
const base = await inputs(pcb, tree);
const sheet = [...tree.keys()].find((p) => p.endsWith(".kicad_sch"));
const otherTree = new Map(tree);
if (sheet) otherTree.set(sheet, new Uint8Array([...tree.get(sheet)!, 0x0a]));
const inputsResult = { base, again: await inputs(pcb, tree), sheetChanged: await inputs(pcb, otherTree), boardChanged: await inputs(new Uint8Array([...pcb, 0x0a]), tree) };
results.inputs = inputsResult;
check(
  "M5 the model's inputs: the same for the same board, a schematic edit, not for a board edit",
  !!sheet && inputsResult.again === base && inputsResult.sheetChanged === base && inputsResult.boardChanged !== base,
  inputsResult,
);
// M6: a file over its fit's limit comes back from the first smaller export that fits (ModelFit)
const full = cold.files.get("pcb.stl");
if (full) {
  const fit = { maxBytes: full.length - 1, smaller: [{ "mesh-deflection": 0.5, "mesh-angle": 60 }] };
  const fitted = await renderer.prepareModel({ pcb, pro, stem }, repoFilesOf(tree), { "pcb.stl": { ...exports["pcb.stl"], fit } }).then((p) => p.make());
  const bytes = fitted.files.get("pcb.stl")?.length ?? 0;
  results.fit = { full: full.length, fitted: bytes, smaller: Object.fromEntries(fitted.smaller) };
  check("M6 an STL over its limit is exported coarser to fit", bytes > 0 && bytes <= fit.maxBytes && fitted.smaller.get("pcb.stl") === 0, results.fit);
} else check("M6 an STL over its limit is exported coarser to fit (no pcb.stl in these exports)", !!process.env.MODEL_EXPORTS);
await jobs2.close();

results.failed = failed;
writeFileSync(join(out, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
process.exit(failed ? 1 : 0);
