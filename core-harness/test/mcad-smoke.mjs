// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of the ECAD-MCAD board side (core-harness/src/mcad.h) under Node, no browser:
// one core holds three copies of a board, "server", "a" and "b". MCAD changes are applied on a
// (mcadApply), their captured ops go through the server copy as the real server applies them, the
// canonical result is applied on b, and all three saves must match after every step.
//
//   [OUT=report.json] [EXPORT=export.json] node mcad-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb>
// EXPORT: the board's first export, without its timing, to compare with the native harness's
// (`core-harness mcad export`; scripts/mcad/test.sh).

import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const [modulePath, boardPath] = process.argv.slice(2);
const { default: create } = await import(pathToFileURL(modulePath).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, `MaximumThreads=8\n`);
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
core.init("{}");

const J = JSON.parse;
const pro = boardPath.replace(/\.kicad_pcb$/, ".kicad_pro");
const load = () => core.loadBoard(readFileSync(boardPath), existsSync(pro) ? readFileSync(pro) : null);
const sha = (u8) => createHash("sha256").update(u8).digest("hex").slice(0, 16);
const out = { board: boardPath.split("/").pop(), checks: [] };
const strip = (v) => JSON.parse(JSON.stringify(v ?? {}, (k, x) => (typeof x === "string" && x.length > 160 ? `<${x.length} chars>` : x)));
const check = (name, ok, extra) => {
  out.checks.push({ name, ok: !!ok, ...(ok ? {} : strip(extra)) });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + JSON.stringify(strip(extra))}`);
};

const S = load(), A = load(), B = load();
check("three copies start identical", new Set([S, A, B].map((h) => sha(core.collabSave(h)))).size === 1);

function serverApply(ops) {
  const sops = ops.map((op) =>
    op.kind === "remove" ? { kind: "remove", kiid: op.kiid }
    : op.kind === "add" ? { kind: "add", kiid: op.kiid, state: op.after }
    : { kind: "modify", kiid: op.kiid, state: op.after });
  const r = J(core.collabApply(S, JSON.stringify(sops), true));
  if (!r.ok) return r;
  const canonical = r.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after }));
  const rb = J(core.collabApply(B, JSON.stringify(canonical), false));
  return { ok: rb.ok, error: rb.error };
}
/** A rectangle's corners in one order (as app/test/project-sync.mjs): a rotated footprint's fp_rect comes back from
 *  an op with its corners swapped, same geometry (ISSUES.md "Protobuf round trip"). */
const lines = (u8) => (typeof u8 === "string" ? u8 : new TextDecoder().decode(u8)).split(/\r?\n/);
function normalizeRects(l) {
  l = [...l];
  for (let i = 0; i + 2 < l.length; i++) {
    if (!l[i].includes("(fp_rect")) continue;
    const s = /^(\s*)\(start (\S+) (\S+)\)/.exec(l[i + 1]);
    const e = /^(\s*)\(end (\S+) (\S+)\)/.exec(l[i + 2]);
    if (!s || !e) continue;
    const [x0, y0, x1, y1] = [s[2], s[3], e[2], e[3]].map(Number);
    l[i + 1] = `${s[1]}(start ${Math.min(x0, x1)} ${Math.min(y0, y1)})`;
    l[i + 2] = `${e[1]}(end ${Math.max(x0, x1)} ${Math.max(y0, y1)})`;
  }
  return l;
}
const converged = () => {
  const saves = [S, A, B].map((x) => core.collabSave(x));
  const h = saves.map(sha);
  if (new Set(h).size === 1) return { same: true };
  const [sl, al, bl] = saves.map((x) => normalizeRects(lines(x)));
  const [s, a, b] = [sl, al, bl].map((l) => l.join("\n"));
  if (s === a && a === b) return { same: true, rectOrderOnly: true };
  // Where a and the server first differ, with a little context
  const i = sl.findIndex((l, k) => l !== al[k]);
  return { same: false, hashes: h, line: i, server: sl.slice(Math.max(0, i - 3), i + 3), a: al.slice(Math.max(0, i - 3), i + 3) };
};
/** Apply MCAD changes on a, share the ops, check convergence. Returns the apply's result. */
function apply(name, changes) {
  const r = J(core.mcadApply(A, JSON.stringify({ changes })));
  check(`${name}: applies`, r.ok, r);
  if (!r.ok) return r;
  if (r.ops.length) {
    const s = serverApply(r.ops);
    check(`${name}: server accepts the ops`, s.ok, s);
  }
  const c = converged();
  check(`${name}: server, a and b converge`, c.same, c);
  return r;
}
const exportA = (opts = {}) => J(core.mcadExport(A, JSON.stringify(opts)));

// ---- Export
let m = exportA();
check("export ok", m.ok, m);
out.ms = m.ms;
if (process.env.EXPORT) writeFileSync(process.env.EXPORT, JSON.stringify({ ...m, ms: undefined }));
out.counts = { components: m.components.length, copper: m.copper.length, holes: m.holes.length, keepouts: m.keepouts.length, outline: m.board.outline.length };
const footprints = J(core.listItems(A, "FOOTPRINT", 0));
check("every footprint is a component", m.components.length === footprints.length, { components: m.components.length, footprints: footprints.length });
check("board outline is valid and closed", m.board.valid && m.board.outline.length >= 1 && m.board.outline[0].outer.length >= 1, m.board);
check("stackup has copper layers", m.stackup.some((l) => l.type === "copper"), m.stackup);
check("every component has an outline", m.components.every((c) => c.outline.length > 0), m.components.filter((c) => !c.outline.length).map((c) => c.ref));
check("every copper item names a layer", m.copper.every((c) => typeof c.layer === "string"));
const editableOnly = exportA({ copper: "editable" });
check("copper: editable lists only zones and regions", editableOnly.copper.every((c) => c.editable), editableOnly.copper.filter((c) => !c.editable).map((c) => c.class));
check("copper: none still lists holes", exportA({ copper: "none" }).copper.length === 0 && exportA({ copper: "none" }).holes.length === m.holes.length);

// ---- The outline sent back unchanged changes nothing
{
  const r = J(core.mcadApply(A, JSON.stringify({ changes: [{ id: "same", op: "outline", outline: m.board.outline }] })));
  check("outline unchanged: no ops", r.ok && r.ops.length === 0 && r.results[0].ok, { ops: r.ops?.map((o) => `${o.kind} ${o.type}`), results: r.results });
}

// ---- Placement: move, rotate, flip an unlocked footprint
const fp = m.components.find((c) => !c.locked);
check("an unlocked footprint", !!fp);
if (fp) {
  let r = apply("move and rotate", [{ id: "p1", op: "place", kiid: fp.kiid, x: fp.x + 1_000_000, y: fp.y - 500_000, rot: (fp.rot + 90) % 360 }]);
  let after = exportA({ copper: "none" }).components.find((c) => c.kiid === fp.kiid);
  check("placement as asked", after && after.x === fp.x + 1_000_000 && after.y === fp.y - 500_000 && Math.abs(((after.rot - fp.rot - 90 + 540) % 360) - 180) < 1e-6, { before: fp, after });
  r = apply("flip", [{ id: "p2", op: "place", kiid: fp.kiid, side: fp.side === "top" ? "bottom" : "top" }]);
  after = exportA({ copper: "none" }).components.find((c) => c.kiid === fp.kiid);
  check("flipped", after && after.side !== fp.side, { after });
}
const locked = m.components.find((c) => c.locked);
if (locked) {
  const r = J(core.mcadApply(A, JSON.stringify({ changes: [{ id: "l", op: "place", kiid: locked.kiid, x: 0 }] })));
  check("a locked footprint is refused", r.ok && r.results[0].ok === false && r.ops.length === 0, r);
}

// ---- Copper: a region with an arc and a hole, then modified, then removed
const bbox = (() => {
  const pts = m.board.outline[0].outer;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
})();
const cx = Math.round((bbox.x0 + bbox.x1) / 2), cy = Math.round((bbox.y0 + bbox.y1) / 2);
const mm = 1_000_000;
const net = J(core.listNets(A)).find?.((n) => n.name && n.code > 0)?.name ?? null;
const region = {
  // The right side bulges out (an arc); the bottom edge's "mid" is on the line: a straight edge written as an arc
  outer: [[cx - 5 * mm, cy - 3 * mm], [cx + 5 * mm, cy - 3 * mm], [cx + 5 * mm, cy + 3 * mm, cx + 7 * mm, cy], [cx - 5 * mm, cy + 3 * mm, cx, cy + 3 * mm]],
  holes: [[[cx - mm, cy, cx + mm, cy]]],
};
let r = apply("copper region added", [{ id: "c1", op: "copper", layer: "F.Cu", ...(net ? { net } : {}), outline: region }]);
const regionKiid = r.results?.[0]?.kiids?.[0];
check("new region has a kiid", !!regionKiid, r.results);
m = exportA({ copper: "editable" });
const exported = m.copper.find((c) => c.kiid === regionKiid);
check("region exported as editable copper on F.Cu", exported && exported.editable && exported.layer === "F.Cu" && (net ? exported.net === net : true), exported);
// KiCad fractures a copper polygon with holes (EDA_SHAPE::SetPolyShape); Fracture() and Unfracture() keep arcs
// (KiCad patch 0102): the outer keeps its arc, the hole stays a circle (every vertex an arc's end and mid)
const arcsKept = (reg) =>
  reg?.length === 1 && reg[0].holes.length === 1 && reg[0].outer.some((v) => v.length === 4) && reg[0].holes[0].every((v) => v.length === 4);
check("region keeps its hole", exported && exported.region.length === 1 && exported.region[0].holes.length === 1, exported?.region);
check("region with a hole keeps its arcs", arcsKept(exported?.region), exported?.region);
/** The board saved and loaded again: a copper item's export there. */
function reloaded(kiid) {
  const h = core.loadBoard(core.collabSave(A), existsSync(pro) ? readFileSync(pro) : null);
  try {
    return J(core.mcadExport(h, JSON.stringify({ copper: "editable" }))).copper.find((c) => c.kiid === kiid);
  } finally {
    core.freeBoard(h);
  }
}
const regionReloaded = reloaded(regionKiid);
check("region with a hole keeps its arcs through save and load", arcsKept(regionReloaded?.region), regionReloaded?.region);
{
  // A circle with a hole off its centre, both drawn from the top: the hole's leftmost vertex is inside one of its
  // arcs and the bridge to it lands on a chord of the outer circle, so fracturing cuts both arcs in two; exporting
  // joins them again: two half circles each
  const hx = cx + 300_000, hy = cy + 700_000;
  const ring = { outer: [[cx, cy - 4 * mm, cx, cy + 4 * mm]], holes: [[[hx, hy - mm, hx, hy + mm]]] };
  const r2 = apply("ring added", [{ id: "c1r", op: "copper", layer: "F.Cu", ...(net ? { net } : {}), outline: ring }]);
  const ringKiid = r2.results?.[0]?.kiids?.[0];
  const halves = (reg) => reg?.length === 1 && reg[0].holes.length === 1 && [reg[0].outer, reg[0].holes[0]].every((p) => p.length === 2 && p.every((v) => v.length === 4));
  const ringOut = exportA({ copper: "editable" }).copper.find((c) => c.kiid === ringKiid);
  check("ring cut by its bridge comes back as two half circles", halves(ringOut?.region), ringOut?.region);
  const ringReloaded = reloaded(ringKiid);
  check("…and through save and load", halves(ringReloaded?.region), ringReloaded?.region);
  if (ringKiid) apply("ring removed", [{ id: "c1s", op: "remove", kiid: ringKiid }]);
}
r = apply("copper region without holes added", [{ id: "c1b", op: "copper", layer: "F.Cu", ...(net ? { net } : {}), outline: { outer: region.outer, holes: [] } }]);
const solidKiid = r.results?.[0]?.kiids?.[0];
const solid = exportA({ copper: "editable" }).copper.find((c) => c.kiid === solidKiid);
check("a region without holes keeps its arc", solid && solid.region[0].outer.some((v) => v.length === 4), solid?.region);
if (solidKiid) apply("region without holes removed", [{ id: "c1c", op: "remove", kiid: solidKiid }]);
apply("copper region moved to B.Cu", [{ id: "c2", op: "copper", kiid: regionKiid, layer: "B.Cu", outline: region }]);
check("region on B.Cu", exportA({ copper: "editable" }).copper.find((c) => c.kiid === regionKiid)?.layer === "B.Cu");
{
  const bad = J(core.mcadApply(A, JSON.stringify({ changes: [{ id: "n", op: "copper", layer: "F.Cu", net: "NO_SUCH_NET_42", outline: region }, { id: "l", op: "copper", layer: "Nope.Cu", outline: region }] })));
  check("unknown net and layer refused, nothing applied", bad.ok && bad.results.every((x) => !x.ok) && bad.ops.length === 0, bad);
}
apply("copper region removed", [{ id: "c3", op: "remove", kiid: regionKiid }]);
check("region gone", !exportA({ copper: "editable" }).copper.some((c) => c.kiid === regionKiid));

// ---- A zone
r = apply("zone added", [{ id: "z1", op: "copper", kind: "zone", layer: "F.Cu", ...(net ? { net } : {}), outline: { outer: [[cx - 4 * mm, cy - 4 * mm], [cx + 4 * mm, cy - 4 * mm], [cx + 4 * mm, cy + 4 * mm], [cx - 4 * mm, cy + 4 * mm]] } }]);
const zoneKiid = r.results?.[0]?.kiids?.[0];
check("zone exported", exportA({ copper: "editable" }).copper.some((c) => c.kiid === zoneKiid && c.class === "ZONE"));

// ---- A keepout, then edited
r = apply("keepout added", [{ id: "k1", op: "keepout", name: "MCAD", layers: ["F.Cu", "B.Cu"], outline: { outer: [[cx - 2 * mm, cy - 2 * mm], [cx + 2 * mm, cy - 2 * mm], [cx + 2 * mm, cy + 2 * mm]] } }]);
const koKiid = r.results?.[0]?.kiids?.[0];
let ko = exportA({ copper: "none" }).keepouts.find((k) => k.kiid === koKiid);
check("keepout exported with its layers and flags", ko && ko.layers.length === 2 && ko.noTracks && ko.noVias && ko.name === "MCAD", ko);
apply("keepout allows tracks", [{ id: "k2", op: "keepout", kiid: koKiid, layers: ["F.Cu"], noTracks: false, outline: ko.outline }]);
ko = exportA({ copper: "none" }).keepouts.find((k) => k.kiid === koKiid);
check("keepout edited", ko && ko.layers.length === 1 && !ko.noTracks && ko.noVias, ko);

// ---- The outline: one vertex moved, then a round hole added
m = exportA({ copper: "none" });
const outer = m.board.outline[0].outer;
const straight = outer.findIndex((v, i) => v.length === 2 && outer[(i + 1) % outer.length].length === 2);
if (straight >= 0) {
  const moved = outer.map((v, i) => (i === straight ? [v[0] - mm, v[1] - mm] : v));
  const holes = m.board.outline[0].holes;
  const newOutline = [{ outer: moved, holes: [...holes, [[cx + 10 * mm, cy, cx + 12 * mm, cy]]] }, ...m.board.outline.slice(1)];
  r = apply("outline changed", [{ id: "o1", op: "outline", outline: newOutline }]);
  const removed = r.ops?.filter((o) => o.kind === "remove").length ?? 0, added = r.ops?.filter((o) => o.kind === "add").length ?? 0;
  check("outline: only the edges at the moved corner change", removed >= 1 && removed <= 2 && added === removed + 1, { removed, added, edgeItems: m.board.edgeItems.length });
  const now = exportA({ copper: "none" });
  check("outline valid after", now.board.valid, now.board);
  check("outline has the new hole", now.board.outline[0].holes.length === m.board.outline[0].holes.length + 1, now.board.outline.map((o) => o.holes.length));
  const again = J(core.mcadApply(A, JSON.stringify({ changes: [{ id: "o2", op: "outline", outline: now.board.outline }] })));
  check("the new outline sent back changes nothing", again.ok && again.ops.length === 0, { ops: again.ops?.length });
} else {
  check("outline has a straight corner to move", false, { outer });
}

// ---- Two changes of one item in one apply
if (fp) {
  const two = J(core.mcadApply(A, JSON.stringify({ changes: [{ id: "a", op: "place", kiid: fp.kiid, x: fp.x }, { id: "b", op: "place", kiid: fp.kiid, y: fp.y }] })));
  check("a second change of the same item is refused", two.ok && two.results[0].ok && !two.results[1].ok, two.results);
  const s = serverApply(two.ops);
  check("…and the first still shares", s.ok && converged().same, s);
}

const fails = out.checks.filter((c) => !c.ok).length;
out.ok = fails === 0;
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(out, null, 1));
console.error(fails ? `${fails} FAILED` : "all passed");
console.log(`RESULT ${JSON.stringify({ ok: out.ok, fails, counts: out.counts, ms: out.ms })}`);
process.exit(fails ? 1 : 0);
