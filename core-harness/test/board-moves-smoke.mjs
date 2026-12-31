// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of moving items as KiCad's tools do (core-harness/src/move_aim.cpp, the drags in collab.cpp, and Mirror
// about a line and Copy with Reference in basics.cpp) under Node, on the board of the commands' tests: what a pointer
// picks up and where it puts it (the grid, other items' points, Shift, and Ctrl), Pack and Move, Grab Nearest Unconnected
// Footprints, and a picked point. Every move is applied to a second copy too, and undoing it gives the board back.
//
//   [OUT=report.json] node board-moves-smoke.mjs <kicad-web-core.mjs>

import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { board, id } from "./board-commands-board.mjs";

const [modulePath] = process.argv.slice(2);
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
const MM = 1e6;
const SHIFT = 1, CTRL = 2;

const load = (text) => core.loadBoard(new TextEncoder().encode(text), null);
const saved = new TextDecoder().decode(core.collabSave(load(board)));
const A = load(saved), B = load(saved);
const viewer = core.viewerCreate(A, 1200, 900);
core.viewerSetViewport(viewer, 0, 0, 0.1 * MM, 1200, 900);
const grid = (mm) => core.viewerSetGrid(viewer, mm * MM, mm * MM, 0, 0, true, false);
const snap = (o) => core.viewerConfigure(viewer, JSON.stringify({ snap: { pads: false, tracks: false, graphics: false, allLayers: false, guides: false, ...o } }));
grid(0.5);
snap({});

const out = { checks: [] };
const strip = (v) => JSON.parse(JSON.stringify(v ?? {}, (k, x) => (typeof x === "string" && x.length > 160 ? `<${x.length} chars>` : x)));
const check = (name, ok, extra) => {
  out.checks.push({ name, detail: ok ? undefined : strip(extra), ok: !!ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + JSON.stringify(strip(extra))}`);
};
const sha = (h) => createHash("sha256").update(core.collabSave(h)).digest("hex").slice(0, 16);
const start = sha(A);
check("both copies start the same", start === sha(B));

/** What was done on a goes to b, then back again on both. */
function undone(name, r) {
  if (!r.ok) return check(`${name}: done`, false, r);
  const to = r.ops.map((o) => (o.kind === "remove" ? { kind: "remove", kiid: o.kiid } : { kind: o.kind, kiid: o.kiid, state: o.after }));
  const applied = J(core.collabApply(B, JSON.stringify(to), false));
  check(`${name}: the other copy gets the same board`, applied.ok && sha(A) === sha(B), { applied });
  const back = [...r.ops].reverse().map((o) =>
    o.kind === "add" ? { kind: "remove", kiid: o.kiid } : { kind: o.kind === "remove" ? "add" : "modify", kiid: o.kiid, state: o.before });
  for (const h of [A, B]) J(core.collabApply(h, JSON.stringify(back), false));
  check(`${name}: undo gives the board back`, sha(A) === start && sha(B) === start, { a: sha(A), start });
}
const info = (n, h = A) => J(core.itemInfo(h, id(n)));
const place = (n) => [info(n).x / MM, info(n).y / MM];
const same = (a, b, by = 1e-6) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= by);
const begin = (...n) => J(core.editDragBegin(A, JSON.stringify(n.map(id))));
const aim = (x, y, how = {}) => J(core.editDragAim(A, JSON.stringify({ x: x * MM, y: y * MM, ...how })));
const to = (x, y, mods = 0) => (J(core.editDragTo(A, x * MM, y * MM, mods) || "[]")).map((v) => v / MM);
const select = (...n) => J(core.selectionSet(A, JSON.stringify(n.map(id))));

// ---- What a pointer picks up, and where it puts it
{
  // (R1 is off this grid by nothing, and its nearest point to the pointer is its middle)
  check("a drag begins and has an aim", begin(100).ok && aim(20.13, 20.08).ok);
  check("nothing moves until the pointer does", same(to(20.13, 20.08), [0, 0]));
  const near = to(25.3, 22.9);
  check("the part keeps its distance from the pointer, on the grid", same(near, [5, 3]) || same(near, [5, 2.5]), near);
  const free = to(25.3, 22.9, CTRL);
  check("with Ctrl it is off the grid", same(free, [5.17, 2.82], 0.001), free);
  to(25.3, 22.9);
  const r = J(core.editDragEnd(A));
  check("the drop is one change, where the pointer had it", r.ok && r.ops.length === 1 && same(place(100), [20 + near[0], 20 + near[1]]), { r, at: place(100) });
  undone("move", r);
}
{
  begin(100);
  aim(33.2, 41.1, { origin: "item" });
  const jumped = to(33.2, 41.1);
  check("held by its position, a part jumps to the pointer", same(jumped, [13, 21]), jumped);
  to(20.6, 25.1);
  const r = J(core.editDragEnd(A));
  check("and lands there on the grid", r.ok && same(place(100), [20.5, 25]), place(100));
  undone("move by the position", r);
}
{
  begin(100);
  aim(19, 20, { origin: [19 * MM, 20 * MM] });
  grid(3);
  const pad = to(31, 31);
  check("held by a pad, the pad is what lands on the grid", same(pad, [30 - 19, 30 - 20]), pad);
  const turned = J(core.editDragRotate(A, 90, 0, 0));
  check("R turns the part about the point it is held by", turned.ok && same(place(100), [30, 29]), { turned, at: place(100) });
  core.editDragCancel(A);
  check("Esc puts everything back", sha(A) === start && same(place(100), [20, 20]), place(100));
  grid(0.5);
}

// ---- Courtyards that overlap on the way
{
  // (A board of its own: two parts with courtyards of 4 x 3 mm, one without, and an area that keeps parts out)
  const yard = (n, ref, x, y, courtyard = true) => `(footprint "test:Y" (layer "F.Cu") (uuid "${id(n)}") (at ${x} ${y})
    (property "Reference" "${ref}" (at 0 -2 0) (layer "F.SilkS") (uuid "${id(n + 1)}") (effects (font (size 1 1) (thickness 0.15))))
    ${courtyard ? `(fp_rect (start -2 -1.5) (end 2 1.5) (stroke (width 0.05) (type solid)) (fill no) (layer "F.CrtYd") (uuid "${id(n + 2)}"))` : ""}
    (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu" "F.Mask") (uuid "${id(n + 3)}")))`;
  const Y = load(`(kicad_pcb (version 20240108) (generator "test") (general (thickness 1.6)) (paper "A4")
    (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (37 "F.SilkS" user) (39 "F.Mask" user) (44 "Edge.Cuts" user) (46 "B.CrtYd" user) (47 "F.CrtYd" user))
    (setup (pad_to_mask_clearance 0)) (net 0 "")
    ${yard(500, "U1", 20, 20)} ${yard(510, "U2", 30, 20)} ${yard(520, "U3", 40, 20, false)}
    (zone (net 0) (net_name "") (layer "F.Cu") (uuid "${id(530)}") (hatch edge 0.5) (connect_pads (clearance 0)) (min_thickness 0.25)
      (keepout (tracks allowed) (vias allowed) (pads allowed) (copperpour allowed) (footprints not_allowed)) (fill (thermal_gap 0.5) (thermal_bridge_width 0.5))
      (polygon (pts (xy 15 30) (xy 25 30) (xy 25 40) (xy 15 40)))))`);
  core.viewerCreate(Y, 1200, 900);
  const marked = () => J(core.courtyardConflicts(Y)).sort();
  const is = (...n) => JSON.stringify(marked()) === JSON.stringify(n.map(id).sort());
  const before = sha(Y);
  J(core.editDragBegin(Y, JSON.stringify([id(500)])));
  check("nothing is marked when a move begins", is(), marked());
  core.editDragMove(Y, 7 * MM, 0);
  check("a part moved over another marks both", is(500, 510), marked());
  core.editDragMove(Y, 2 * MM, 0);
  check("and no longer once it is past", is(), marked());
  core.editDragMove(Y, 20 * MM, 0);
  check("a part without a courtyard overlaps nothing", is(), marked());
  core.editDragMove(Y, 0, 14 * MM);
  check("an area that keeps parts out is marked", is(500, 530), marked());
  core.editDragMove(Y, 7 * MM, 0);
  core.editDragCancel(Y);
  check("Esc clears the marks and changes nothing", is() && sha(Y) === before, marked());
  J(core.editDragBegin(Y, JSON.stringify([id(500)])));
  core.editDragMove(Y, 7 * MM, 0);
  const r = J(core.editDragEnd(Y));
  check("so does the drop, and they aren't in the change", r.ok && r.ops.length === 1 && is(), { r: strip(r), marked: marked() });
  core.freeBoard(Y);
}

// ---- Other items' points
{
  grid(3);
  begin(210); // a track's end, near pad 1 of R2 at (39, 20)
  aim(40, 60);
  const off = to(39.2, 20.2);
  check("a move doesn't take other items' points unless it is asked to", !same([40 + off[0], 60 + off[1]], [39, 20], 0.01), off);
  core.editDragCancel(A);
  snap({ pads: true });
  begin(210);
  aim(40, 60);
  const on = to(39.2, 20.2);
  check("with Pads on, a track's end lands on a pad", same([40 + on[0], 60 + on[1]], [39, 20], 0.001), on);
  const shift = to(39.2, 20.2, SHIFT);
  check("with Shift it doesn't", !same([40 + shift[0], 60 + shift[1]], [39, 20], 0.01), shift);
  core.editDragCancel(A);
  snap({});
  grid(0.5);
  check("nothing is left of those moves", sha(A) === start);
}

// ---- Alignment guides
{
  grid(3);
  // R1's column is x = 20: a pointer 0.3 mm off R2's row or R1's column
  const at = (guides, x, y, mods = 0) => {
    snap({ guides });
    begin(120);
    aim(60, 20, { origin: "item" });
    to(x - 1, y - 1);
    const d = to(x, y, mods);
    core.editDragCancel(A);
    return [60 + d[0], 20 + d[1]];
  };
  const on = at(true, 20.3, 50.4), off = at(false, 20.3, 50.4), shift = at(true, 20.3, 50.4, SHIFT);
  check("with guides on, a part lines up with the one above it", Math.abs(on[0] - 20) < 0.001 && Math.abs(on[1] - 51) < 0.001, on);
  check("without them it is on the grid", same(off, [21, 51], 0.001), off);
  check("and with Shift too", same(shift, [21, 51], 0.001), shift);
  snap({});
  grid(0.5);
  check("nothing is left of the guides", sha(A) === start);
}

// ---- Pack and Move, Grab Nearest Unconnected
{
  select(100, 110, 120);
  const packed = J(core.selectionForAction(A, "pack", 0, 0));
  check("Pack takes the footprints", packed.items?.length === 3, packed);
  select(300, 301);
  check("and nothing else", !J(core.selectionForAction(A, "pack", 0, 0)).items?.length);
  begin(100, 110, 120);
  const r = aim(80, 80, { pack: true });
  const middle = to(80, 80);
  const parts = [100, 110, 120].map((n) => info(n).bbox.map((v) => v / MM));
  // (as in pcbnew, their texts may: a part here is 3 by 1 mm without them)
  const at = [100, 110, 120].map(place);
  const apart = at.every(([x, y], i) => at.every(([p, q], j) => i >= j || Math.abs(x - p) >= 3 || Math.abs(y - q) >= 1));
  const [x0, y0, x1, y1] = [Math.min(...parts.map((b) => b[0])), Math.min(...parts.map((b) => b[1])), Math.max(...parts.map((b) => b[0] + b[2])), Math.max(...parts.map((b) => b[1] + b[3]))];
  check("three parts are side by side at the pointer", r.ok && r.bbox?.length === 4 && x1 - x0 < 20 && y1 - y0 < 20 && x0 < 80 && x1 > 80 && y0 < 80 && y1 > 80, { r, middle, parts });
  check("and don't overlap", apart, at);
  const done = J(core.editDragEnd(A));
  check("one change has all of them", done.ok && done.ops.length === 3, done);
  undone("pack and move", done);
}
{
  select(100);
  const r = J(core.selectionCommand(A, "grabUnconnected", 20 * MM, 20 * MM));
  const got = r.selection.map((k) => Number(k.slice(-12)));
  check("the nearest part to route to is selected in its place", got.length > 0 && !got.includes(100) && got.every((n) => n === 110 || n === 120), r);
}

// ---- Mirror about a line, Copy with Reference
{
  const kiids = JSON.stringify([300, 301].map(id));
  const r = J(core.editMirrorLine(A, kiids, 115 * MM, 0, 115 * MM, 50 * MM));
  const box = (n) => info(n).bbox.map((v) => Math.round(v / 1e4) / 100);
  check("two lines are mirrored about an upright line", r.ok && Math.abs(box(300)[0] + box(300)[2] - 130.1) < 0.02 && Math.abs(box(301)[0] - 119.9) < 0.02, { r, a: box(300), b: box(301) });
  undone("mirror about a line", r);
  const slant = J(core.editMirrorLine(A, JSON.stringify([id(300)]), 100 * MM, 20 * MM, 110 * MM, 30 * MM));
  check("and about a slanted one", slant.ok && Math.abs(box(300)[2] - 0.2) < 0.02 && Math.abs(box(300)[3] - 10.2) < 0.02, box(300));
  undone("mirror about a slanted line", slant);
  const point = J(core.editMirrorLine(A, kiids, 5, 5, 5, 5));
  check("a line needs two points", !point.ok, point);
}
{
  const kiids = JSON.stringify([id(100)]);
  const copy = J(core.editCopyFrom(A, kiids, 19 * MM, 20 * MM));
  const r = J(core.editPaste(A, copy.text, 60 * MM, 60 * MM, ""));
  const [made] = r.ops.filter((o) => o.kind === "add");
  const at = J(core.itemInfo(A, made.kiid));
  check("a copy with its pad as the reference is pasted by that pad", copy.ok && same([at.x / MM, at.y / MM], [61, 60]), { at, copy: { ...copy, text: undefined } });
  undone("copy with reference", r);
}

// ---- A picked point
{
  const pick = (x, y, mods = 0, more = {}) => {
    const r = J(core.editPickPoint(A, JSON.stringify({ x: x * MM, y: y * MM, mods, ...more })));
    return [r.x / MM, r.y / MM];
  };
  grid(3);
  check("a point is on the grid", same(pick(82, 82), [81, 81]), pick(82, 82));
  check("or on a pad", same(pick(39.2, 20.2), [39, 20]), pick(39.2, 20.2));
  check("or at a line's end", same(pick(100.1, 40.2), [100, 40]), pick(100.1, 40.2));
  check("with Shift only on the grid", same(pick(39.2, 20.2, SHIFT), [39, 21]), pick(39.2, 20.2, SHIFT));
  const free = pick(82.3, 82.4, CTRL);
  check("with Ctrl anywhere", same(free, [82.3, 82.4], 0.001), free);
  const [x, y] = pick(92, 81.6, CTRL, { from: [80 * MM, 80 * MM], angle45: true });
  check("with Ctrl a line from another point is at a multiple of 45°", Math.abs(y - 80) < 1e-6 || Math.abs(Math.abs(x - 80) - Math.abs(y - 80)) < 1e-6, [x, y]);
  core.editPickEnd(A);
  check("picking changes nothing", sha(A) === start);
}
// ---- Grids of their own for kinds of items, and automatic placement
{
  const drag = (n) => {
    const from = place(n);
    begin(n);
    aim(from[0] + 0.1, from[1] + 0.1);
    const by = to(from[0] + 5.4, from[1] + 2.9, SHIFT);
    core.editDragCancel(A);
    return from.map((v, i) => v + by[i]);
  };
  const on = (v, g) => v.every((x) => Math.abs(x / g - Math.round(x / g)) < 1e-6);
  const plain = drag(100);
  core.viewerSetGridOverrides(JSON.stringify({ connected: [2 * MM, 2 * MM], vias: [3 * MM, 3 * MM] }));
  const own = drag(100);
  check("a footprint keeps to the grid for footprints", on(plain, 0.5) && on(own, 2) && !same(plain, own), { plain, own });
  core.viewerSetGridOverrides(JSON.stringify({ vias: [3 * MM, 3 * MM] }));
  check("and to the board's when only vias have their own", same(drag(100), plain), drag(100));
  core.viewerSetGridOverrides("{}");
  check("and once there are none", same(drag(100), plain));

  const none = J(core.editAutoplace(A, JSON.stringify([id(100)])));
  check("automatic placement needs an outline", !none.ok && /outline/.test(none.error), none);
  const ring = (h) => core.collabSave(h);
  const text = new TextDecoder().decode(ring(A)).replace(/\)\s*$/, `\t(gr_rect (start 10 10) (end 90 90) (stroke (width 0.1) (type default)) (fill no) (layer "Edge.Cuts") (uuid "00000000-0000-0000-0000-0000000ed9e5"))\n)\n`);
  const C = load(text);
  core.viewerCreate(C, 1200, 900);
  J(core.editDragBegin(C, JSON.stringify([id(100)])));
  core.editDragMove(C, 200 * MM, 0);
  J(core.editDragEnd(C));
  const off = info(100, C).x / MM;
  const placed = J(core.editAutoplace(C, "null"));
  const { x, y } = info(100, C);
  check("a footprint off the board is placed on it", placed.ok && placed.placed === 1 && off > 200 && x > 10 * MM && x < 90 * MM && y > 10 * MM && y < 90 * MM, { off, x, y, placed: placed.placed, error: placed.error });
  check("and the next time there is nothing to place", J(core.editAutoplace(C, "null")).placed === 0);
}
check("a drag needs a view for its aim, and a pointer needs a drag", core.editDragTo(A, 0, 0, 0) === "" && !J(core.editDragAim(A, "{}")).ok);

out.ok = out.checks.every((x) => x.ok);
console.error(`${out.checks.filter((x) => x.ok).length} of ${out.checks.length} checks passed`);
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(out, null, 1));
process.exit(out.ok ? 0 : 1);
