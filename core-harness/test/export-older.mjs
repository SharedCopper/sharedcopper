// SPDX-License-Identifier: AGPL-3.0-or-later
// "Export for older KiCad" through the Embind API (exportOlder), under Node.
//
//   node export-older.mjs <core dir> <board.kicad_pcb> <out dir> [--move <ref>] [--target 10.0]
//
// Loads the board (and its .kicad_pro), optionally moves one footprint by (+1.27 mm, +0.635 mm)
// with the same drag calls the web editor uses, then writes to <out dir>:
//   native.kicad_pcb      the board in the core's own (master) format
//   older.kicad_pcb       the board exported for the target (default 10.0)
//   report.json           the dry-run report, the export report, the move, timings
// Exits non-zero if the export fails or the file is not stamped with the target's version.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [coreDir, boardPath, outDir, ...rest] = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = rest.indexOf(`--${name}`);
  return i < 0 ? dflt : rest[i + 1];
};
const target = opt("target", "10.0");
const moveRef = opt("move");
mkdirSync(outDir, { recursive: true });

const { default: createKiCadCore } = await import(pathToFileURL(join(coreDir, "kicad-web-core.mjs")).href);
const core = await createKiCadCore({ printErr: () => {} });
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, "MaximumThreads=8\n");
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
core.init("{}");

const stem = boardPath.replace(/^.*\//, "").replace(/\.kicad_pcb$/, "");
const proPath = boardPath.replace(/\.kicad_pcb$/, ".kicad_pro");
const h = core.loadBoardNamed(readFileSync(boardPath), existsSync(proPath) ? readFileSync(proPath) : null, stem);
const result = { board: stem, target, version: core.version(), stats: JSON.parse(core.stats(h)) };

if (moveRef) {
  const fps = JSON.parse(core.listItems(h, "FOOTPRINT", 0));
  const fp = fps.find((f) => f.ref === moveRef);
  if (!fp) throw new Error(`no footprint ${moveRef}`);
  const begin = JSON.parse(core.editDragBegin(h, JSON.stringify([fp.kiid])));
  if (!begin.ok) throw new Error(`drag: ${begin.error}`);
  core.editDragMove(h, 1_270_000, 635_000);
  const ops = JSON.parse(core.editDragEnd(h));
  const after = JSON.parse(core.listItems(h, "FOOTPRINT", 0)).find((f) => f.kiid === fp.kiid);
  result.move = { ref: moveRef, kiid: fp.kiid, from: [fp.x, fp.y], to: [after.x, after.y], ops: ops.ops?.length ?? ops };
}

let t = performance.now();
const dry = core.exportOlder(h, JSON.stringify({ target, dryRun: true }));
result.dryRun = { ...JSON.parse(dry.report), wallMs: performance.now() - t };

t = performance.now();
const exp = core.exportOlder(h, JSON.stringify({ target, force: true }));
result.export = { ...JSON.parse(exp.report), wallMs: performance.now() - t, bytes: exp.data?.length ?? 0 };

writeFileSync(join(outDir, "native.kicad_pcb"), core.collabSave(h));
let ok = result.export.ok && exp.data;
if (exp.data) {
  writeFileSync(join(outDir, "older.kicad_pcb"), exp.data);
  const head = Buffer.from(exp.data.subarray(0, 200)).toString();
  result.export.version = Number(/\(version (\d+)\)/.exec(head)?.[1]);
  ok &&= result.export.version === result.export.boardVersion;
}
core.freeBoard(h);
writeFileSync(join(outDir, "report.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
process.exit(ok ? 0 : 1);
