// SPDX-License-Identifier: AGPL-3.0-or-later
//
// An ERC job compares a schematic's symbols with the libraries of its project and KiCad's official ones, and looks for
// its footprints in them (server/src/job-worker.ts, core-harness/src/sch_erc.h), on KiCad's complex_hierarchy demo with
// some of its symbols from official libraries instead: one of a library, a derived one, one that isn't in its library,
// and one of a library that nobody has. An organization's libraries count under the project's.
//
//   node server/test/erc-libraries-test.ts <core dir> <symlib dir> <fplib dir> <complex_hierarchy dir>
//                                                                                          exits 1 if any check fails

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { JobRunner } from "../src/jobs.ts";

const [coreDir, symlibDir, fplibDir, demo] = process.argv.slice(2);
if (!coreDir || !symlibDir || !fplibDir || !demo) throw new Error("usage: erc-libraries-test.ts <core dir> <symlib dir> <fplib dir> <complex_hierarchy dir>");
let failed = 0;
const check = (name: string, pass: boolean, detail: unknown) => {
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass ? "" : `: ${JSON.stringify(detail).slice(0, 1500)}`}`);
  if (!pass) failed++;
};

/** The demo's symbols that are of another library here. */
const MOVED: Record<string, string> = {
  R: "Device:R",
  LM358N: "Amplifier_Operational:AD8001AN",
  C: "Device:NoSuchSymbol",
  PWR_FLAG: "NoSuchLibrary:PWR_FLAG",
};
/** The sheet @a text with them (a symbol's units are named after it). */
const moved = (text: string) =>
  text
    .replace(/"complex_hierarchy:([^"]+)"/g, (all, symbol: string) => (MOVED[symbol] ? `"${MOVED[symbol]}"` : all))
    .replace(/\(symbol "([^":]+)(_\d+_\d+)"/g, (all, symbol: string, unit: string) => (MOVED[symbol] ? `(symbol "${MOVED[symbol].split(":")[1]}${unit}"` : all));
const files: Record<string, Uint8Array> = {};
(function walk(dir: string) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.kicad_sch$/.test(name)) files[relative(demo, p)] = Buffer.from(moved(readFileSync(p, "utf8")));
    else if (/\.kicad_(pro|sym|mod)$|-lib-table$/.test(name)) files[relative(demo, p).split("\\").join("/")] = readFileSync(p);
  }
})(demo);
const job = { files, root: "complex_hierarchy.kicad_sch" };

// (The checks' own runner: the page's core, without the 3D exports)
const without = new JobRunner({ coreDir, background: true });
const jobs = new JobRunner({ coreDir, symlibDir, fplibDir, background: true });
const issues = (r: Awaited<ReturnType<JobRunner["erc"]>>) => r.violations.filter((v) => /^(lib_symbol|footprint_link)_/.test(v.code)).map((v) => `${v.code}: ${v.description}`);
const about = (list: string[], what: string) => list.filter((d) => d.includes(`'${what}'`));
/** Of official libraries that there is data for. */
const served = (list: string[]) => list.filter((d) => {
  const lib = /does not include the (symbol|footprint) library '([^']+)'/.exec(d);
  return lib && existsSync(join(lib[1] === "symbol" ? symlibDir : fplibDir, "libs", `${lib[2]}.json`));
});
const [bareRun, run] = await Promise.all([without.erc({ ...job, seq: 1 }), jobs.erc({ ...job, seq: 2 })]);
const [bare, found] = [issues(bareRun), issues(run)];

check("without the official libraries, theirs are unknown", served(bare).length > 80 && about(served(bare), "Device").length === 34, bare);
check("with them, none is", served(found).length === 0, found);
check("a derived symbol is found", !found.some((d) => d.includes("AD8001AN") && /not found/.test(d)), found);
check("a symbol that isn't in its library is named", about(found, "NoSuchSymbol").length === 8 && about(found, "NoSuchSymbol").every((d) => /not found in symbol library 'Device'/.test(d)), found);
check("so is a library that nobody has", about(found, "NoSuchLibrary").length === 3 && about(found, "NoSuchLibrary").every((d) => /does not include/.test(d)), found);
check("the project's own library is known both times", ![...bare, ...found].some((d) => /does not include.*'complex_hierarchy'/.test(d)), found);
const rest = (r: typeof run) => r.violations.length - issues(r).length;
check("nothing else changes", rest(run) === rest(bareRun), [rest(run), rest(bareRun)]);

// The library that nobody has is the organization's: the project's own file under another nickname
const orgLibraries: Record<string, Uint8Array> = {
  "sym-lib-table": Buffer.from(`(sym_lib_table\n  (version 7)\n  (lib (name "NoSuchLibrary")(type "KiCad")(uri "\${SHAREDCOPPER_ORG_LIBS}/libs/shared.kicad_sym")(options "")(descr ""))\n)\n`),
  "libs/shared.kicad_sym": files["complex_hierarchy.kicad_sym"],
};
const org = issues(await jobs.erc({ ...job, orgLibraries, seq: 3 }));
check("the organization's library is found", about(org, "NoSuchLibrary").length === 0 && org.length === found.length - 3, org);
const after = issues(await jobs.erc({ ...job, seq: 4 }));
check("nothing of the organization's is left for the next job", JSON.stringify(after) === JSON.stringify(found), after);

process.exit(failed ? 1 : 0);
