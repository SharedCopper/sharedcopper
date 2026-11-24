// SPDX-License-Identifier: AGPL-3.0-or-later
// Smoke test of the schematic Embind API (kicad-web-core.mjs) under Node, through the virtual
// filesystem as in a browser Worker: load a hierarchy from bytes, save the root sheet, run ERC,
// export the netlist, and compare each with kicad-cli's output for the same project.
//
//   node sch-embind-smoke.mjs <kicad-web-core.mjs> <project dir> <root.kicad_sch>
//        <oracle upgraded root.kicad_sch> <oracle erc.json> <oracle out.net> [<native harness out.net>]
//
// Prints one JSON line: whether save / ERC / netlist match the oracle (ERC without date, version
// and source; netlist without the design header's source path, date and tool version), stats
// and timings.

import { readFileSync, readdirSync, statSync, existsSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, projectDir, root, oracleRoot, oracleErc, oracleNet, nativeNet] = process.argv.slice(2);
const threads = Number(process.env.THREADS || 8);
const t = () => performance.now();

export function ercNorm(text) {
  const d = JSON.parse(text);
  for (const k of ["date", "kicad_version", "source"]) delete d[k];
  return JSON.stringify(d);
}

export function netNorm(text) {
  // The design header names the absolute source path, the export time and the program version.
  const head = text.indexOf("(sheet");
  const top = text.slice(0, head)
    .replace(/\(source "[^"]*"\)/, '(source "-")')
    .replace(/\(date "[^"]*"\)/, '(date "-")')
    .replace(/\(tool "[^"]*"\)/, '(tool "-")');
  // A root sheet loaded without a project names its file by the path it was loaded from; its
  // symbols' Sheetfile then carries that directory: keep only the file name.
  return top + text.slice(head).replace(/(\(name "Sheetfile"\)\s*\(value ")(?:[^"]*\/)?([^"\/]*")/g, "$1$2");
}

const files = {};
// The project as kicad-cli sees it: sheets, project file, library tables and the project's own symbol
// and footprint libraries (ERC checks footprint links against them). Not the board or 3D models.
const wanted = /\.(kicad_sch|kicad_pro|kicad_prl|kicad_sym|kicad_mod)$|^(sym|fp)-lib-table$/;
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (wanted.test(name)) files[relative(projectDir, p).split("\\").join("/")] = readFileSync(p);
  }
})(projectDir);

const t0 = t();
const { default: createKiCadCore } = await import(pathToFileURL(modulePath).href);
const core = await createKiCadCore();
const tModule = t() - t0;

// Same pinned configuration as the CLI comparisons (scripts/compare/sch-suite.sh).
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

t1 = t();
const h = core.schLoad(files, root);
const tLoad = t() - t1;

t1 = t();
const saved = core.schSave(h);
const tSave = t() - t1;

t1 = t();
const erc = JSON.parse(core.schErc(h));
const tErc = t() - t1;

t1 = t();
const net = core.schNetlist(h);
// SCH_EMBIND_OUT=<dir>: keep what the module wrote, for diffing.
if (process.env.SCH_EMBIND_OUT) {
  writeFileSync(join(process.env.SCH_EMBIND_OUT, "embind.net"), net);
  writeFileSync(join(process.env.SCH_EMBIND_OUT, "embind.kicad_sch"), saved);
}
const tNet = t() - t1;

const nets = JSON.parse(core.schNets(h));
const stats = JSON.parse(core.schStats(h));
core.schFree(h);

const ercReport = JSON.stringify(erc.report);
const out = {
  project: root,
  files: Object.keys(files).length,
  saveMatchesOracle: existsSync(oracleRoot) ? Buffer.from(saved).equals(readFileSync(oracleRoot)) : null,
  ercMatchesOracle: existsSync(oracleErc) ? ercNorm(ercReport) === ercNorm(readFileSync(oracleErc, "utf8")) : null,
  netlistMatchesOracle: existsSync(oracleNet) ? netNorm(net) === netNorm(readFileSync(oracleNet, "utf8")) : null,
  // The native harness's netlist (same patched code): where our determinism patches make the core
  // differ from stock kicad-cli, this is the check that wasm == native.
  netlistMatchesNative: nativeNet && existsSync(nativeNet) ? netNorm(net) === netNorm(readFileSync(nativeNet, "utf8")) : null,
  ercViolations: erc.summary.violations,
  netsFromGraph: nets.length,
  stats,
  ms: { moduleInstantiate: tModule, init: tInit, load: tLoad, save: tSave, erc: tErc, netlist: tNet },
};
console.log(JSON.stringify(out));
process.exit(out.saveMatchesOracle && out.ercMatchesOracle && (out.netlistMatchesNative ?? out.netlistMatchesOracle) ? 0 : 1);
