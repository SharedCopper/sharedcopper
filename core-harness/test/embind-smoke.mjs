// SPDX-License-Identifier: AGPL-3.0-or-later
// Smoke test of the Embind API (kicad-web-core.mjs) under Node: everything goes through the
// virtual filesystem, exactly as in a browser Worker.
//
//   node embind-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb> [expected-upgrade.kicad_pcb]
//
// Prints one JSON line: selfCheck, stats, timings, saved size, and whether saveBoard() matches
// the expected bytes (the kicad-cli upgrade output for the same board), byte for byte.

import { readFileSync, existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { pathToFileURL } from "node:url";

const [modulePath, boardPath, expectedPath] = process.argv.slice(2);
const threads = Number(process.env.THREADS || 8);
const t = () => performance.now();

const t0 = t();
const { default: createKiCadCore } = await import(pathToFileURL(modulePath).href);
const core = await createKiCadCore();
const tModule = t() - t0;

// Same pinned configuration as the CLI comparisons (scripts/compare/run.sh).
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, `MaximumThreads=${threads}\n`);
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}

let t1 = t();
core.init("{}");
const tInit = t() - t1;

const selfCheck = JSON.parse(core.selfCheck());
const pcb = readFileSync(boardPath);
const proPath = boardPath.replace(/\.kicad_pcb$/, ".kicad_pro");
const pro = existsSync(proPath) ? readFileSync(proPath) : null;

t1 = t();
const h = core.loadBoard(pcb, pro);
const tLoad = t() - t1;

t1 = t();
const saved = core.saveBoard(h);
const tSave = t() - t1;

let matches = null;
if (expectedPath && existsSync(expectedPath)) {
  matches = Buffer.from(saved).equals(readFileSync(expectedPath));
}

t1 = t();
const drc = JSON.parse(core.runDrc(h, JSON.stringify({ refillZones: true })));
const tDrc = t() - t1;
const stats = JSON.parse(core.stats(h));
core.freeBoard(h);

console.log(JSON.stringify({
  board: boardPath.split("/").pop(),
  hardwareConcurrency: availableParallelism(),
  selfCheckOk: selfCheck.ok,
  drcProviders: selfCheck.drc_providers,
  savedBytes: saved.length,
  saveMatchesExpected: matches,
  drcSummary: drc.summary,
  stats,
  ms: { moduleInstantiate: tModule, init: tInit, load: tLoad, save: tSave, drcWithFill: tDrc },
}));
process.exit(0);
