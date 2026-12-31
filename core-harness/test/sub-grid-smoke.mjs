// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of pcbnew's sub-grids (core-harness/src/pcb_drawing.cpp's "subGrid" and viewer.cpp's prepareGrid(), KiCad
// patch 0209) under Node, on any board:
//   place    a click for the center and one for a corner make one grid item, as big and as turned as the pointer says; Esc
//            drops it; a double click doesn't make one without a size
//   draw     the canvas shows it while it is sized and after, and not when the Sub-grids object is hidden
//   snap     drawing snaps to its points, and to the board's own grid when it is hidden or its cursor snap is off
//   edit     its properties: the spacing, and a polar grid
//   turn     a footprint moved onto it turns with it, and back when it leaves; a new one is placed the same way
//   export   a KiCad 10 file leaves it out and says so
// Every edit made on "a" goes to "b", whose save must match, and its undo must give back the board as it was.
//
//   node sub-grid-smoke.mjs <kicad-web-core.mjs> <board>

import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const [modulePath, boardPath] = process.argv.slice(2);
if (!boardPath) {
  console.error("usage: node sub-grid-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb>");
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
const text = (h) => new TextDecoder().decode(core.collabSave(h));
const sha = (h) => createHash("sha256").update(core.collabSave(h)).digest("hex").slice(0, 16);

const pro = boardPath.replace(/\.kicad_pcb$/, ".kicad_pro");
const project = existsSync(pro) ? readFileSync(pro) : new Uint8Array();
// The board, with a dimension and a component class in one of its footprints
const bytes = new TextEncoder();
const file = (() => {
  const raw = core.loadBoard(readFileSync(boardPath), project);
  const lines = text(raw).split("\n");
  core.freeBoard(raw);
  const path = lines.findIndex((l) => l.startsWith('\t\t(path "'));
  if (path < 0) return lines.join("\n");
  const end = lines.findIndex((l, i) => i > path && l === "\t)");
  const [x, y] = lines.slice(0, path).findLast((l) => l.startsWith("\t\t\t(translate ")).match(/-?[\d.]+/g).map(Number);
  const pt = (dx, dy) => `${(x + dx).toFixed(3)} ${(y + dy).toFixed(3)}`;
  lines.splice(end, 0, `\t\t(dimension (type leader) (layer "Cmts.User") (uuid "0a5b1f3e-6f0e-4a57-9d6e-3b1f5d0c7a11") (pts (xy ${pt(1, 1)}) (xy ${pt(3, 3)}))
(format (prefix "") (suffix "") (units 0) (units_format 0) (precision 4) (override_value "Note")) (style (thickness 0.1) (arrow_length 1.27) (text_position_mode 0) (text_frame 0) (extension_offset 0.5))
(gr_text "Note" (at ${pt(5, 3)} 0) (layer "Cmts.User") (uuid "0a5b1f3e-6f0e-4a57-9d6e-3b1f5d0c7a11") (effects (font (size 1 1) (thickness 0.15)))))`);
  if (!lines.slice(0, path).some((l) => l === "\t\t(component_classes")) lines.splice(path, 0, '\t\t(component_classes (class "Test class"))');
  return lines.join("\n");
})();
const A = core.loadBoard(bytes.encode(file), project);
// (a file whose items have no IDs gives each load its own, so the copy is of what A holds)
const B = core.loadBoard(core.collabSave(A), project);
const W = 900, H = 600;
const V = core.viewerCreate(A, W, H);
core.viewerZoomFit(V);
// An empty place beside the board, 40 mm wide
const cam0 = J(core.viewerCamera(V));
const O = [Math.round((cam0.centerX + (cam0.width * cam0.nmPerPixel) / 2 + 60 * MM) / MM) * MM, Math.round(cam0.centerY / MM) * MM];
core.viewerSetViewport(V, O[0] - 30 * MM, O[1] - 20 * MM, (60 * MM) / W);
core.viewerSetGrid(V, MM, MM, 0, 0, true, false);
core.viewerConfigure(V, JSON.stringify({ lineAngles: "off" }));
const start = sha(A);
check("load: the copy made from the saved file is the same", sha(B) === start);
check("load: the footprint's dimension and component class are there", !file.includes("Test class") || (text(A).includes('(class "Test class")') && text(A).includes('(gr_text "Note"')));
const undoOf = (ops) => ops.toReversed().map((o) => ({ kind: { add: "remove", remove: "add" }[o.kind] ?? "modify", kiid: o.kiid, state: o.before }));
const share = (ops) => J(core.collabApply(B, JSON.stringify(ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after })))));
const undo = (ops) => {
  for (const h of [A, B]) core.collabApply(h, JSON.stringify(undoOf(ops)));
};
const tool = (req) => J(core.pcbDrawTool(A, JSON.stringify(req)));
const send = (req) => J(core.pcbDrawEvent(A, JSON.stringify(req)));
const at = (type, x, y, mods = 0) => send({ type, x: O[0] + x * MM, y: O[1] + y * MM, mods });
const esc = () => send({ type: "action", action: "cancel" });
/** The pixels that differ from the empty canvas. */
const shot = () => {
  core.viewerRender(V, true);
  return Uint8Array.from(core.viewerPixels(V));
};
const blank = shot();
const inked = () => {
  const now = shot();
  let n = 0;
  for (let i = 0; i < now.length; i += 4) if (now[i] !== blank[i] || now[i + 1] !== blank[i + 1] || now[i + 2] !== blank[i + 2]) n++;
  return n;
};
/** The board's sub-grids, from its text: mm and degrees. */
const grids = (h) =>
  [...text(h).matchAll(/^\t\((?:grid_item|griditem|grid)[ \n][\s\S]*?uuid "([^"]+)"/gm)].map((m) => {
    const nums = (k) => (new RegExp(`\\(${k} ([^)]*)\\)`).exec(m[0])?.[1] ?? "").split(" ").map(Number);
    return { kiid: m[1], text: m[0], at: nums("at"), extent: nums("extent"), spacing: nums("spacing"), angle: nums("angle")[0] };
  });

// ---- Place
tool({ tool: "subGrid" });
let r = at("click", 0, 0);
check("place: the first click is the center", r.ok && r.inProgress && !r.ops?.length && r.tool === "subGrid", r);
r = at("motion", 8, 6);
check("draw: the canvas shows the grid while it is sized", r.inProgress && inked() > 200, { r, n: inked() });
r = esc();
check("place: Esc drops it", r.ok && !r.inProgress && !r.ops?.length && inked() === 0 && sha(A) === start, { r, n: inked() });
at("click", 0, 0);
r = at("double", 0, 0);
check("place: a double click doesn't make one without a size", r.inProgress && !r.ops?.length, r);
r = at("motion", 8, 6);
r = at("click", 8, 6);
const placed = r.ops;
const g = grids(A)[0];
check("place: the second click makes one grid item", placed?.length === 1 && placed[0].kind === "add" && placed[0].type === "PCB_GRIDITEM" && grids(A).length === 1, { r, text: g?.text });
check("place: as big and as turned as the pointer says", g && Math.abs(g.extent[0] - 10) < 0.001 && Math.abs((((g.angle + 36.8699) % 90) + 90) % 90) % 90 < 0.01, g);
let s = share(placed ?? []);
check("place: the other copy is the same", s.ok !== false && sha(A) === sha(B), s);
esc();
r = J(core.pcbDrawState(A));
check("place: Esc ends the tool", r.tool === "", r);

// ---- Draw
const shown = inked();
check("draw: the canvas shows it on the board", shown > 200, shown);
const layer = J(core.viewerLayers(V)).find((l) => l.name === "Sub-grids");
core.viewerSetLayerVisible(V, layer?.id, false);
check("draw: the Sub-grids object hides it", layer?.visible === true && inked() === 0, { layer, n: inked() });

// ---- Snap: the grid's own points, 5 mm out along its turned axis, are off the board's grid
/** Where a line starts when the click is near (x, y): mm from the center. */
const lineFrom = (x, y) => {
  tool({ tool: "line" });
  at("motion", x, y);
  at("click", x, y);
  const p = at("motion", x + 3.3, y + 1.7).preview?.lines?.[0]?.[0];
  (esc(), esc());
  return p && [(p[0] - O[0]) / MM, (p[1] - O[1]) / MM];
};
const step = g.spacing[0];
const along = (n) => [n * step * 0.8, n * step * 0.6];
const target = along(3);
const near = (p, q) => p && Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.001;
const whole = target.map(Math.round);
let p = lineFrom(target[0] + 0.05, target[1] + 0.05);
check("snap: hidden, the board's own grid is used", !near(p, target) && p.every((v) => Math.abs(v - Math.round(v)) < 0.001), { p, target, whole });
core.viewerSetLayerVisible(V, layer?.id, true);
core.viewerRender(V, true);
p = lineFrom(target[0] + 0.05, target[1] + 0.05);
check("snap: drawing snaps to the sub-grid's points", near(p, target), { p, target, step });

// ---- Properties
const props = J(core.boardItemProperties(A, JSON.stringify([g.kiid])));
const named = (n) => props.properties?.find((q) => q.name === n);
check("edit: the properties are KiCad's", props.ok && ["Grid Type", "Orientation", "Priority", "Affects Cursor Snap"].every(named), props.properties?.map((q) => q.name));
const set = (values) => J(core.boardSetItemProperties(A, JSON.stringify({ kiids: [g.kiid], values })));
const edited = [];
const change = (what, values, ok) => {
  const c = set(values);
  edited.push(...(c.ops ?? []));
  const q = share(c.ops ?? []);
  check(`edit: ${what}`, c.ok && c.ops?.length === 1 && q.ok !== false && sha(A) === sha(B) && ok(grids(A)[0]), { c, g: grids(A)[0]?.text });
};
const sizes = props.properties?.filter((q) => /Spacing/.test(q.name) && q.writeable !== false).map((q) => q.name) ?? [];
change("the spacing", Object.fromEntries(sizes.map((n) => [n, 2.5 * MM])), (x) => x.spacing.every((v) => v === 2.5));
change("the cursor doesn't snap to it", { "Affects Cursor Snap": false }, () => !near(lineFrom(6.05, 4.55), [6, 4.5]));
change("a polar grid", { "Grid Type": named("Grid Type")?.choices?.find((c) => c.label === "Polar")?.value }, (x) => /polar/.test(x.text) && inked() > 200);
for (const o of edited.toReversed()) undo([o]);
undo(placed);
check("edit: undone", sha(A) === start && sha(B) === start && inked() === 0);

// ---- Turn: footprints lie along the points of the grid they are on
if (/^\t\(footprint /m.test(text(A))) {
  tool({ tool: "subGrid" });
  at("click", 0, 0);
  const made = at("click", 8, 6).ops;
  esc();
  share(made);
  const angle = grids(A)[0].angle;
  /** A footprint's position (mm) and orientation, from its text. */
  const placeOf = (kiid) => {
    const block = text(A).split(/^\t(?=\(footprint )/m).find((b) => b.includes(`\n\t\t(uuid "${kiid}")`));
    const [x, y, a] = /\(translate ([-\d.]+) ([-\d.]+)\)\s+\(rotate ([-\d.]+)\)/.exec(block).slice(1).map(Number);
    return { x, y, a };
  };
  const turned = (from, to, by) => Math.abs((((to - from - by) % 90) + 135) % 90 - 45) < 0.01;
  const parts = text(A).split(/^\t(?=\(footprint )/m).slice(1).filter((f) => !/^\t\t\(locked yes\)/m.test(f)).map((f) => /\n\t\t\(uuid "([^"]+)"\)/.exec(f)[1]).slice(0, 2);
  const before = parts.map(placeOf);
  const from = { x: before[0].x * MM, y: before[0].y * MM };
  const to = { x: O[0] + 0.3 * MM, y: O[1] + 0.2 * MM };
  const drag = (kiids) => (core.editDragBegin(A, JSON.stringify(kiids)), J(core.editDragAim(A, JSON.stringify(from))));
  const move = (p) => J(core.editDragTo(A, p.x, p.y, 1));
  drag([parts[0]]);
  const near = move({ x: from.x + MM, y: from.y });
  const on = move(to);
  const again = move({ x: to.x + MM, y: to.y });
  check("turn: the move says the new box when it turns", near.length === 2 && on.length === 6 && again.length === 2, { near, on, again });
  let ops = J(core.editDragEnd(A)).ops;
  const landed = placeOf(parts[0]);
  s = share(ops);
  check("turn: a footprint moved onto it turns with it", ops.filter((o) => o.type === "FOOTPRINT").length === 1 && turned(before[0].a, landed.a, angle) && !turned(before[0].a, landed.a, 0) && s.ok !== false && sha(A) === sha(B), { n: ops.map((o) => o.type), s, same: sha(A) === sha(B), before, landed, angle });
  undo(ops);
  drag([parts[0]]);
  move(to);
  move({ x: from.x + 2 * MM, y: from.y });
  ops = J(core.editDragEnd(A)).ops;
  check("turn: and back when it leaves", Math.abs(((placeOf(parts[0]).a - before[0].a) % 360)) < 0.001, { before, now: placeOf(parts[0]) });
  undo(ops);
  drag(parts);
  move(to);
  ops = J(core.editDragEnd(A)).ops;
  const both = parts.map(placeOf);
  const apart = (q) => Math.hypot(q[0].x - q[1].x, q[0].y - q[1].y);
  s = share(ops);
  check("turn: two turn together", both.every((q, i) => turned(before[i].a, q.a, angle)) && Math.abs(apart(both) - apart(before)) < 0.00001 && s.ok !== false && sha(A) === sha(B), { before, both });
  undo(ops);
  const point = (p, a = 0, mods = 0) => J(core.editGridPoint(A, JSON.stringify({ ...p, angle: a, mods })));
  const [off, over] = [point(from), point(to)];
  check("turn: a new footprint goes on its points, turned the same", off.turn === 0 && off.subGrids && turned(0, over.turn, angle) && over.x === O[0] && over.y === O[1], { off, over });
  check("turn: once, and with Ctrl off the points", point(to, over.angle).turn === 0 && point(to, 0, 2).x === to.x, point(to, 0, 2));
  // Every footprint of the board at an odd angle: its shapes are the footprint's own in the other copy too, not rounded
  // on the board, nor a polygon for a rectangle, and it keeps its component classes (KiCad patches 0210, 0212 to 0215)
  const every = [...text(A).matchAll(/^\t\(footprint [\s\S]*?\n\t\t\(uuid "([^"]+)"\)/gm)].map((m) => m[1]);
  ops = J(core.editMoveExact(A, JSON.stringify(every), JSON.stringify({ dx: 0, dy: 0, rotation: 33.3, anchor: "item" }))).ops;
  s = share(ops);
  check("turn: every footprint at 33.3 degrees is the same in the other copy", ops.length >= every.length && s.ok !== false && sha(A) === sha(B), { n: ops.length, of: every.length, s: s.ok });
  undo(ops);
  undo(made);
  check("turn: undone", sha(A) === start && sha(B) === start && !point(to).subGrids);
}

// ---- KiCad 10
{
  tool({ tool: "subGrid" });
  at("click", 0, 0);
  const q = at("click", 8, 6);
  esc();
  const old = core.exportOlder(A, JSON.stringify({ target: "10.0", dryRun: false, force: true }));
  const out = old.data ? new TextDecoder().decode(old.data) : "";
  check("export: a KiCad 10 file leaves it out and says so", out.length > 1000 && !out.includes(q.ops[0].kiid) && /grid/i.test(old.report), old.report);
  console.error(`     ${JSON.stringify(J(old.report).entries?.filter((e) => /grid/i.test(e.feature + e.detail)))}`);
  undo(q.ops);
}

core.viewerFree(V);
console.error(`${checks.filter(Boolean).length}/${checks.length} checks passed`);
process.exit(checks.every(Boolean) ? 0 : 1);
