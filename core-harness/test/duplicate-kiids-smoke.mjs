// SPDX-License-Identifier: AGPL-3.0-or-later
// A board file in which items have the KIID of another (core-harness/src/collab.cpp BoardReplaceDuplicateKiids()), under
// Node. Ops name items by KIID, so a document starts with one for each:
//   1  after it every item of the board and of its footprints has its own, and nothing else about them changed
//   2  the first of each keeps the file's KIID, and the same file gives the same new ones every time
//   3  deleting one of two that were alike leaves the other
//   4  a second call finds nothing
//
//   node duplicate-kiids-smoke.mjs <kicad-web-core.mjs>
// Exits 1 if any check failed.

import { pathToFileURL } from "node:url";

const [modulePath] = process.argv.slice(2);
if (!modulePath) {
  console.error("usage: node duplicate-kiids-smoke.mjs <kicad-web-core.mjs>");
  process.exit(2);
}
const { default: create } = await import(pathToFileURL(modulePath).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, "MaximumThreads=8\n");
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
core.init("{}");

const id = (n) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const uuid = (n) => `(uuid "${id(n)}")`;
const text = (x, y, layer) => `(at ${x} ${y} 0) (layer "${layer}")`;
const footprint = (own, ref, x, shared) => `(footprint "R" (layer "F.Cu") ${uuid(own)} (at ${x} 10)
  (property "Reference" "${ref}" ${text(0, -2, "F.SilkS")} ${uuid(shared)})
  (property "Value" "1k" ${text(0, 2, "F.Fab")} ${uuid(shared)})
  (property "Datasheet" "" ${text(0, 0, "F.Fab")} (hide yes) ${uuid(shared)})
  (property "Tolerance" "1%" ${text(0, 0, "F.Fab")} (hide yes) ${uuid(shared)})
  (attr smd)
  (fp_line (start -1 -1) (end 1 -1) (stroke (width 0.1) (type solid)) (layer "F.SilkS") ${uuid(shared + 1)})
  (fp_line (start -1 1) (end 1 1) (stroke (width 0.1) (type solid)) (layer "F.SilkS") ${uuid(shared + 1)})
  (pad "1" smd rect (at -1 0) (size 1 1) (layers "F.Cu") (net 1 "A") ${uuid(shared + 2)})
  (pad "2" smd rect (at 1 0) (size 1 1) (layers "F.Cu") ${uuid(shared + 2)}))`;
const BOARD = `(kicad_pcb (version 20241229) (generator "test") (general (thickness 1.6)) (paper "A4")
 (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (1 "F.Mask" user) (3 "B.Mask" user) (5 "F.SilkS" user) (25 "Edge.Cuts" user) (35 "F.Fab" user))
 (net 0 "") (net 1 "A")
 ${footprint(1, "R1", 10, 50)}
 ${footprint(1, "R2", 20, 50)}
 ${footprint(2, "R3", 30, 60)}
 (gr_line (start 0 0) (end 40 0) (stroke (width 0.1) (type solid)) (layer "Edge.Cuts") ${uuid(3)})
 (gr_line (start 0 20) (end 40 20) (stroke (width 0.1) (type solid)) (layer "Edge.Cuts") ${uuid(3)})
 (segment (start 1 1) (end 5 1) (width 0.2) (layer "F.Cu") (net 1) ${uuid(4)})
 (segment (start 1 2) (end 5 2) (width 0.2) (layer "F.Cu") (net 1) ${uuid(4)})
 (segment (start 1 3) (end 5 3) (width 0.2) (layer "F.Cu") (net 1) ${uuid(2)})
)
`;

const J = JSON.parse;
const enc = new TextEncoder(), dec = new TextDecoder();
const load = (replace = true) => {
  const h = core.loadBoardNamed(enc.encode(BOARD), null, "duplicates");
  return { h, n: replace ? core.boardReplaceDuplicateKiids(h) : 0 };
};
const save = (h) => dec.decode(core.collabSave(h));
const ids = (t) => [...t.matchAll(/\(uuid "([0-9a-f-]+)"\)/g)].map((m) => m[1]);
const without = (t) => t.replace(/\(uuid "[0-9a-f-]+"\)/g, "").split("\n").sort().join("\n");

let failed = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: ${detail}`}`);
};

const plain = save(load(false).h);
const one = load(), other = load();
const a = save(one.h), b = save(other.h);
const twice = (t) => ids(t).filter((x, i, all) => all.indexOf(x) !== i);
console.log(`(as loaded: ${twice(plain).length} KIIDs again; ${one.n} replaced)`);
check("every item has its own KIID", !twice(a).length, twice(a).join(" "));
check("nothing else changed", without(a) === without(plain));
check("the first keeps the file's", [1, 2, 3, 4, 50, 51, 52, 60].every((n) => ids(a).includes(id(n))), ids(a).join(" "));
// (Derived ones are of version 5. Fields that the file doesn't have get random ones, in KiCad too)
const derived = (t) => ids(t).filter((x) => x[14] === "5").sort();
check("the same file gives the same new KIIDs", derived(a).length === one.n && derived(a).join() === derived(b).join(), `${derived(a).length} of ${one.n}`);

const tracks = J(core.listItems(one.h, "PCB_TRACK", 0));
const r = J(core.collabApply(one.h, JSON.stringify([{ kind: "remove", kiid: id(4) }]), false));
const left = J(core.listItems(one.h, "PCB_TRACK", 0));
check("deleting one of two alike leaves the other", r.ok !== false && tracks.length === 3 && left.length === 2, JSON.stringify({ r, tracks: tracks.length, left: left.length }));
check("then there are none to replace", core.boardReplaceDuplicateKiids(one.h) === 0);

console.log(failed ? `RESULT: FAIL (${failed})` : "RESULT: PASS");
process.exit(failed ? 1 : 0);
