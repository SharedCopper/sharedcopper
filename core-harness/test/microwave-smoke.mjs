// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of pcbnew's microwave shapes (core-harness/src/microwave.cpp, KiCad patches 0206 and 0207) under Node:
//   gap, stub, arc stub  the copper has the sizes asked for, on the board's track width or another
//   polygon              a description file: its size and points, another size, symmetrical and mirrored
//   inductor             a coil between two points as long as asked; the lengths it can't have say why
//   placed               each as one op group, turned and on the back, out of the position files and the BOM
// Every edit made on "a" goes to "b", whose save must match, and its undo must give back the board as it was.
//
//   node microwave-smoke.mjs <kicad-web-core.mjs> <board>

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const [modulePath, boardPath] = process.argv.slice(2);
if (!boardPath) {
  console.error("usage: node microwave-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb>");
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

const J = JSON.parse;
const MM = 1e6;
const checks = [];
const check = (name, ok, extra) => {
  checks.push(!!ok);
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(extra ?? {}).slice(0, 700)}`}`);
};
const bytes = (t) => new TextEncoder().encode(t);
const text = (h) => new TextDecoder().decode(core.collabSave(h));
const sha = (h) => createHash("sha256").update(core.collabSave(h)).digest("hex").slice(0, 16);

const saved = text(core.loadBoard(readFileSync(boardPath), bytes("{}")));
const [A, B] = [0, 1].map(() => core.loadBoard(bytes(saved), bytes("{}")));
const start = sha(A);
const shape = (q) => J(core.boardMicrowaveShape(A, JSON.stringify(q)));
/** The size of the copper @a p shows, and how much of it there is, mm. */
function copper(p) {
  const polys = p.layers.copper;
  const at = (i) => polys.flatMap((q) => q.filter((_, k) => k % 2 === i));
  const span = (l) => (Math.max(...l) - Math.min(...l)) / MM;
  const area = (q) => {
    let a = 0;
    for (let i = 0; i < q.length; i += 2) a += q[i] * q[(i + 3) % q.length] - q[(i + 2) % q.length] * q[i + 1];
    return Math.abs(a) / 2 / MM / MM;
  };
  return { w: span(at(0)), h: span(at(1)), n: polys.length, area: polys.reduce((s, q) => s + area(q), 0) };
}
const near = (a, b, by = 0.003) => Math.abs(a - b) <= by;

// ---- What they look like
const width = shape({ shape: "gap", size: MM }).width / MM;
check("the track's width is the board's", width > 0, { width });
let c = copper(shape({ shape: "gap", size: 1.5 * MM }).preview);
check("gap: two pads, the gap between them", c.n === 2 && near(c.w, 1.5 + 2 * width) && near(c.h, width), c);
c = copper(shape({ shape: "stub", size: 4 * MM, width: 0.8 * MM }).preview);
check("stub: a pad, and the stub on it", near(c.w, 0.8) && near(c.h, 4.8), c);
for (const angle of [22, 60, 180]) {
  const r = 5, a = (angle * Math.PI) / 180;
  c = copper(shape({ shape: "arcStub", size: r * MM, angle, width: 0.2 * MM }).preview);
  check(`arc stub: ${angle}° of a circle`, near(c.w, 2 * r * Math.sin(a / 2), 0.01) && Math.abs(c.area / ((a / 2) * r * r) - 1) < 0.02, c);
}
const FILE = "# a taper\nUnit=MM\nXScale=20\nYScale=2\n\n$COORD\n0 0.25\n0.5 1\n1 0.25\n$ENDCOORD\n";
let r = shape({ shape: "polygon", file: FILE });
c = copper(r.preview);
check("polygon: the file's size and points", r.scale.join() === `${20 * MM},${2 * MM}` && near(c.w, 20 + width) && near(c.h, 2 + width / 2), { scale: r.scale, c });
c = copper(shape({ shape: "polygon", file: FILE, scale: [30 * MM, 5 * MM], type: "symmetrical" }).preview);
check("polygon: another size, symmetrical", near(c.w, 30 + width) && near(c.h, 10), c);
const [up, down] = ["normal", "mirrored"].map((type) => shape({ shape: "polygon", file: FILE, type }).preview.bbox);
check("polygon: mirrored is below the axis", up[1] < down[1], { up, down });
r = shape({ shape: "polygon", file: FILE.replace(/^/gm, "").replaceAll("\n", "\r\n").replace("MM", "inch") });
check("polygon: in inches, with the lines of a Windows file", r.ok && r.scale.join() === `${508 * MM},${50.8 * MM}`, r.scale ?? r);

const coil = { shape: "inductor", start: [10 * MM, 10 * MM], end: [22 * MM, 15 * MM], width: 0.3 * MM };
r = shape({ ...coil, length: 40 * MM });
c = r.ok && copper(r.preview);
check("inductor: as long as asked", c && Math.abs(c.area / 0.3 / 40 - 1) < 0.03, c || r);

for (const [what, q, why] of [
  ["a gap of nothing", { shape: "gap", size: 0 }, /gap must be more than 0/],
  ["a stub of nothing", { shape: "stub", size: -1 }, /length must be more than 0/],
  ["an angle of nothing", { shape: "arcStub", size: MM, angle: 0 }, /angle must be more than 0/],
  ["more than half a circle", { shape: "arcStub", size: MM, angle: 200 }, /at most 180/],
  ["a track of nothing", { shape: "gap", size: MM, width: 0 }, /track width/],
  ["a file of something else", { shape: "polygon", file: "Unit\nhello\n\n$COORD\n1\n" }, /no points/],
  ["no file", { shape: "polygon" }, /no points/],
  ["a polygon of no size", { shape: "polygon", file: FILE, scale: [0, MM] }, /size must be more than 0/],
  ["a coil shorter than its ends are apart", { ...coil, length: 12 * MM }, /< minimum length/],
  ["a coil too long for its place", { ...coil, length: 1900 * MM }, /too large/],
  ["a coil between one point", { ...coil, end: coil.start, length: MM }, /same place/],
  ["another shape", { shape: "star" }, /isn't a microwave shape/],
]) {
  r = shape(q);
  const add = J(core.boardAddMicrowaveShape(A, JSON.stringify(q)));
  check(`refused: ${what}`, !r.ok && why.test(r.error) && !add.ok && add.error === r.error && !add.ops, { r, add });
}
check("nothing of that changed the board", sha(A) === start);

// ---- Placed
const undoOf = (ops) => ops.toReversed().map((o) => ({ kind: { add: "remove", remove: "add" }[o.kind] ?? "modify", kiid: o.kiid, parent: o.parent, state: o.before }));
for (const [name, q, wants] of [
  ["gap", { shape: "gap", size: MM, rotation: 90 }, { pads: 2, at: /\(translate 50 60\)\s+\(rotate 90\)/ }],
  ["stub", { shape: "stub", size: 2 * MM, side: "back" }, { pads: 2, at: /\(layer "B.Cu"\)/ }],
  ["arcStub", { shape: "arcStub", size: 3 * MM, angle: 45 }, { pads: 1, at: /\(translate 50 60\)\s+\(rotate 0\)/ }],
  ["polygon", { shape: "polygon", file: FILE, type: "symmetrical" }, { pads: 2, tie: true, at: /\(fp_poly/ }],
  ["inductor", { ...coil, length: 40 * MM, value: "3n3" }, { pads: 2, tie: true, at: /\(property "Value" "3n3"/ }],
]) {
  const e = J(core.boardAddMicrowaveShape(A, JSON.stringify({ x: 50 * MM, y: 60 * MM, ...q })));
  const fp = e.ok && [...text(A).matchAll(/^\t\(footprint [\s\S]*?^\t\)/gm)].map((m) => m[0]).find((t) => t.includes(`(uuid "${e.kiid}")`));
  check(
    `placed: ${name}`,
    fp && [...fp.matchAll(/^\t\t\(pad /gm)].length === wants.pads && wants.at.test(fp) && /\(attr exclude_from_pos_files exclude_from_bom\)/.test(fp) && /net_tie_pad_groups "1, ?2"/.test(fp) === !!wants.tie,
    { e: e.error, fp: fp && fp.slice(0, 600) },
  );
  if (!e.ok) continue;
  const other = J(core.collabApply(B, JSON.stringify(e.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, parent: o.parent, state: o.after })))));
  check(`placed: ${name}: the other copy is the same`, other.ok !== false && sha(A) === sha(B), other);
  for (const h of [A, B]) core.collabApply(h, JSON.stringify(undoOf(e.ops)));
  check(`placed: ${name}: undone`, sha(A) === start && sha(B) === start);
}

console.error(`${checks.filter(Boolean).length}/${checks.length} checks passed`);
process.exit(checks.every(Boolean) ? 0 : 1);
