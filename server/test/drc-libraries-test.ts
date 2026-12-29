// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A DRC job compares a board's footprints with the libraries of its project and KiCad's official ones
// (server/src/job-worker.ts, core-harness/src/drc_libraries.h), on KiCad's pic_programmer demo, which has a library of
// its own and names official ones by its table and without. Without them, every footprint is of a library that isn't
// configured. An organization's library is one more of a job's, under the project's.
//
//   node server/test/drc-libraries-test.ts <core dir> <fplib dir> <pic_programmer dir>        exits 1 if any check fails

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { JobRunner } from "../src/jobs.ts";

const [coreDir, fplibDir, demo] = process.argv.slice(2);
if (!coreDir || !fplibDir || !demo) throw new Error("usage: drc-libraries-test.ts <core dir> <fplib dir> <pic_programmer dir>");
let failed = 0;
const check = (name: string, pass: boolean, detail: unknown) => {
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass ? "" : `: ${JSON.stringify(detail).slice(0, 1500)}`}`);
  if (!pass) failed++;
};

const libraries: Record<string, Uint8Array> = {};
(function walk(dir: string) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name === "fp-lib-table" || name.endsWith(".kicad_mod")) libraries[relative(demo, p).split("\\").join("/")] = readFileSync(p);
  }
})(demo);
const board = { pcb: readFileSync(join(demo, "pic_programmer.kicad_pcb")), pro: readFileSync(join(demo, "pic_programmer.kicad_pro")), stem: "pic_programmer" };

const without = new JobRunner({ coreDir });
const jobs = new JobRunner({ coreDir, fplibDir });
const issues = (r: Awaited<ReturnType<JobRunner["drc"]>>) => r.markers.filter((m) => m.type.startsWith("lib_")).map((m) => `${m.type}: ${m.description}`);
const [bare, r] = await Promise.all([without.drc({ ...board, seq: 1 }), jobs.drc({ ...board, seq: 2, libraries })]);
const unknown = (list: string[]) => list.filter((d) => /does not include|not enabled|was not found/.test(d));

check("without libraries, every one is unknown", unknown(issues(bare)).length > 50, issues(bare));
check("with them, none is", unknown(issues(r)).length === 0, issues(r));
check("the project's own library is one of them", Object.keys(libraries).some((p) => p.endsWith(".kicad_mod")) && !issues(r).some((d) => d.includes("'footprints'") && /not found in library/.test(d)), issues(r));
check("nothing else changes", r.markers.filter((m) => !m.type.startsWith("lib_")).length === bare.markers.filter((m) => !m.type.startsWith("lib_")).length, r.markers.length);
// A second run on the same core, without the project's table: only its own library is unknown now
const again = await jobs.drc({ ...board, seq: 3 });
check("the next job's libraries are its own", unknown(issues(again)).length > 0 && unknown(issues(again)).every((d) => d.includes("'footprints'")), issues(again));

// The same library as the organization's instead, then under the project's own of the same nickname, turned off
const table = (uri: string, more = "") => Buffer.from(`(fp_lib_table\n  (version 7)\n  (lib (name "footprints")(type "KiCad")(uri "${uri}")(options "")(descr "")${more})\n)\n`);
const orgLibraries: Record<string, Uint8Array> = { "fp-lib-table": table("${SHAREDCOPPER_ORG_LIBS}/libs/footprints.pretty") };
for (const [path, data] of Object.entries(libraries)) if (path.endsWith(".kicad_mod")) orgLibraries[`libs/footprints.pretty/${path.split("/").at(-1)}`] = data;
const org = issues(await jobs.drc({ ...board, seq: 4, orgLibraries }));
check("the organization's library is found as the project's is", unknown(org).length === 0 && org.length === issues(r).length, org);
const off = issues(await jobs.drc({ ...board, seq: 5, orgLibraries, libraries: { "fp-lib-table": table("${KIPRJMOD}/footprints.pretty", "(disabled)") } }));
check("a library turned off in the project's table hides the organization's", unknown(off).length > 0 && unknown(off).every((d) => d.includes("'footprints'")), off);
const after = issues(await jobs.drc({ ...board, seq: 6 }));
check("nothing of the organization's is left for the next job", JSON.stringify(after) === JSON.stringify(issues(again)), after);

process.exit(failed ? 1 : 0);
