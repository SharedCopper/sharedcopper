// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of the board's commands on the selected items (core-harness/src/board_commands.cpp, the selection
// tool's commands in selection.cpp, Mirror, Break Track, and zones from a selection) under Node, on a board made here so
// every length is known. Two copies: every result on "a" is applied to "b", and both saves must match after each step;
// undoing the ops must give back the board as it was.
//
//   [OUT=report.json] [OUT_BOARD=final.kicad_pcb] node board-commands-smoke.mjs <kicad-web-core.mjs>
// OUT_BOARD: the board after some of the commands, one after another (scripts/board-commands/smoke.sh has KiCad save it).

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
const F_CU = 0, B_CU = 2, F_SILK = 5, EDGE = 25;

// ---- Two copies
const load = (text) => {
  try {
    return core.loadBoard(new TextEncoder().encode(text), null);
  } catch (e) {
    throw new Error(`the test's board: ${core.getExceptionMessage?.(e) ?? e}`);
  }
};
// (from one save: what the text above leaves out gets the same IDs in both)
const saved = new TextDecoder().decode(core.collabSave(load(board)));
const A = load(saved), B = load(saved);
core.viewerSetGrid(core.viewerCreate(A, 1200, 900), 0.1 * MM, 0.1 * MM, 0, 0, true, false);
const sha = (h) => createHash("sha256").update(core.collabSave(h)).digest("hex").slice(0, 16);
const out = { checks: [] };
const strip = (v) => JSON.parse(JSON.stringify(v ?? {}, (k, x) => (typeof x === "string" && x.length > 160 ? `<${x.length} chars>` : x)));
const check = (name, ok, extra) => {
  out.checks.push({ name, detail: ok ? undefined : strip(extra), ok: !!ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + JSON.stringify(strip(extra))}`);
};
const near = (a, b, by = 2000) => Math.abs(a - b) <= by;
const info = (n) => J(core.itemInfo(A, typeof n === "number" ? id(n) : n));
const names = (kiids) => (kiids ?? []).map((k) => Number(k.slice(-12))).sort((a, b) => a - b);
const select = (...n) => J(core.selectionSet(A, JSON.stringify(n.map((x) => (typeof x === "number" ? id(x) : x)))));
const commands = (...n) => (select(...n), J(core.boardCommandState(A)).commands);
const take = (action, ...n) => (select(...n), J(core.selectionForAction(A, action, 0, 0)));
const start = sha(A);
check("both copies start the same", start === sha(B));

/** What was done on a goes to b, then back again on both. */
function undone(name, r) {
  if (!r.ok) return;
  const to = (ops) => JSON.stringify(ops.map((o) => (o.kind === "remove" ? { kind: "remove", kiid: o.kiid } : { kind: o.kind, kiid: o.kiid, state: o.after })));
  const applied = J(core.collabApply(B, to(r.ops), false));
  check(`${name}: the other copy gets the same board`, applied.ok && sha(A) === sha(B), { applied, a: sha(A), b: sha(B) });
  const back = [...r.ops].reverse().map((o) =>
    o.kind === "add" ? { kind: "remove", kiid: o.kiid } : { kind: o.kind === "remove" ? "add" : "modify", kiid: o.kiid, state: o.before });
  for (const h of [A, B]) J(core.collabApply(h, JSON.stringify(back), false));
  check(`${name}: undo gives the board back`, sha(A) === start && sha(B) === start, { a: sha(A), start });
}

/** One command with what its action takes; @a look checks the board while it is changed. */
function run(name, action, picked, request, look) {
  const a = take(action, ...picked);
  const r = J(core.boardCommand(A, JSON.stringify({ items: a.items ?? [], ...request })));
  look(r, a);
  undone(name, r);
  return r;
}
const kinds = (r) => (r.ops ?? []).map((o) => o.kind).sort().join();

// ---- What fits a selection
let c = commands(300, 301);
check("menu: two lines", ["mirror", "swap", "healShapes", "filletLines", "extendLines", "convertToPoly", "convertToZone", "convertToTracks", "outsetItems"].every((x) => c.includes(x)), c);
check("menu: two lines have no track commands", !["breakTrack", "filletTracks", "unrouteSegment", "selectNet", "mergePolygons"].some((x) => c.includes(x)), c);
c = commands(400, 401);
check("menu: two rectangles", ["mergePolygons", "subtractPolygons", "intersectPolygons", "convertToLines"].every((x) => c.includes(x)) && !c.includes("extendLines"), c);
c = commands(200);
check("menu: one track", ["breakTrack", "unrouteSegment", "deleteFull", "trackLayer", "selectConnection", "selectNet", "convertToArc"].every((x) => c.includes(x)) && !c.includes("filletTracks") && !c.includes("swap"), c);
c = commands(100);
check("menu: a footprint", ["selectSameSheet", "selectUnconnected", "routeSelected"].every((x) => c.includes(x)) && !c.includes("breakTrack") && !c.includes("mirror"), c);
c = commands();
check("menu: nothing selected, no commands", c.length === 0, c);

// ---- Shape Modification
run("fillet lines", "lines", [300, 301], { command: "filletLines", radius: 2 * MM }, (r) => {
  check("fillet lines: an arc between two shorter lines", r.ok && kinds(r) === "add,modify,modify" && info(r.ops.find((o) => o.kind === "add").kiid).type.includes("Arc"), r);
  const [, y, , h] = info(301).bbox;
  check("fillet lines: the line starts at the arc", near(y, 22 * MM - 0.1 * MM, 1e4) && near(h, 8.2 * MM, 1e4), info(301).bbox);
});
run("chamfer lines", "lines", [300, 301], { command: "chamferLines", setback: 1 * MM }, (r) =>
  check("chamfer lines: a line between two shorter ones", r.ok && kinds(r) === "add,modify,modify", r));
run("dogbone corners", "lines", [300, 301], { command: "dogboneCorners", radius: 1 * MM, slots: true }, (r) => check("dogbone corners: done", r.ok && r.ops.length > 0, r));
run("extend lines", "lines", [310, 311], { command: "extendLines" }, (r) => {
  check("extend lines: both reach the corner", r.ok && kinds(r) === "modify,modify", r);
  const [x, , w] = info(310).bbox;
  check("extend lines: to 110 mm", near(x + w, 110.1 * MM, 1e4), info(310).bbox);
});
run("heal shapes", "heal", [320, 321], { command: "healShapes", tolerance: 1 * MM }, (r) => check("heal shapes: the gap closes", r.ok && r.ops.length > 0, r));
run("simplify polygons", "simplify", [430], { command: "simplifyPolygons", tolerance: 1 * MM }, (r) => check("simplify polygons: changed", r.ok && kinds(r) === "modify", r));
{
  const locked = take("lines", 411);
  check("a locked shape isn't modified", !locked.items?.length && locked.lockedFiltered, locked);
  const r = J(core.boardCommand(A, JSON.stringify({ command: "filletLines", items: [id(300), id(301)], radius: 0 })));
  check("fillet lines: no radius is refused", !r.ok && /radius/.test(r.error) && sha(A) === start, r);
}
for (const [command, w] of [["mergePolygons", 15.2], ["intersectPolygons", 5.2]]) {
  run(command, "polygons", [400, 401], { command }, (r) => {
    const add = r.ops?.filter((o) => o.kind === "add") ?? [];
    check(`${command}: one polygon in their place`, r.ok && kinds(r) === "add,remove,remove", r);
    check(`${command}: its width`, add.length === 1 && near(info(add[0].kiid).bbox[2], w * MM, 1e5), add.map((o) => info(o.kiid).bbox));
  });
}
// The last one selected is the one the others are taken from
{
  const pick = (first, last) => {
    J(core.selectionSet(A, JSON.stringify([id(first)])));
    J(core.selectionSet(A, JSON.stringify([id(first), id(last)])));
    return J(core.selectionForAction(A, "polygons", 0, 0));
  };
  const a = pick(402, 400);
  check("subtract: starts from the last one selected", names(a.items.slice(0, 1))[0] === 400, a);
  const r = J(core.boardCommand(A, JSON.stringify({ command: "subtractPolygons", items: a.items })));
  check("subtract: a polygon with a hole", r.ok && kinds(r) === "add,remove,remove", r);
  undone("subtract", r);
}

// ---- Trim Shape, and Extend Line or Arc: tools that change the shape under the pointer
{
  const tool = (name) => J(core.pcbDrawTool(A, JSON.stringify({ tool: name })));
  const event = (type, x, y) => J(core.pcbDrawEvent(A, JSON.stringify(type === "cancel" ? { type: "action", action: "cancel" } : { type, x: x * MM, y: y * MM })));
  const box = (n) => info(n).bbox.map((v) => v / MM);

  check("extend: the tool is on", tool("extend").tool === "extend");
  event("motion", 109, 60);
  check("extend: pointing at a line changes nothing", sha(A) === start);
  let r = event("click", 109, 60);
  check("extend: the line reaches the next shape", r.ok && kinds(r) === "modify" && near(box(320)[0] + box(320)[2], 110.6, 0.01), { r, box: box(320) });
  check("extend: the tool stays on", r.tool === "extend");
  undone("extend", r);
  r = event("click", 104, 40);
  check("extend: with nothing to reach, it says so", !r.ops && /nothing to reach/.test(r.message ?? ""), r);
  r = event("click", 60, 60);
  check("extend: a click on nothing does nothing", r.ok && !r.ops && !r.message, r);

  check("trim: takes over", tool("trim").tool === "trim");
  r = event("click", 140, 28);
  check("trim: a rectangle opens where the other crosses it", r.ok && r.ops?.length > 1 && kinds(r).includes("modify"), r);
  const [, y, , h] = box(402);
  check("trim: the shapes that cross it stay", near(y, 26.9, 0.01) && near(h, 2.2, 0.01) && near(box(401)[2], 10.2, 0.01), { r402: box(402), r401: box(401) });
  undone("trim", r);
  r = event("click", 150, 55);
  check("trim: a locked shape says so", !r.ops && /locked/.test(r.message ?? ""), r);
  r = event("cancel");
  check("trim: Esc ends the tool", r.ok && r.tool === "", r);
  check("trim: nothing is left of it", sha(A) === start);
}

// ---- Mirror and Swap
{
  const a = take("mirror", 300, 301);
  const r = J(core.editMirror(A, JSON.stringify(a.items), false));
  check("mirror horizontally: the upright line is on the left", r.ok && near(info(301).bbox[0], 99.9 * MM, 2e5), { r, box: info(301).bbox });
  undone("mirror horizontally", r);
  const v = J(core.editMirror(A, JSON.stringify(a.items), true));
  check("mirror vertically: the level line is at the bottom", v.ok && near(info(300).bbox[1], 29.9 * MM, 2e5), { v, box: info(300).bbox });
  undone("mirror vertically", v);
  const f = J(core.editMirror(A, JSON.stringify([id(100), id(300)]), false));
  check("mirror: a footprint is left, and it says so", f.ok && /Flip/.test(f.message ?? "") && f.ops.every((o) => o.kiid !== id(100)), f);
  undone("mirror with a footprint", f);
}
run("swap", "swap", [100, 110], { command: "swap", layer: F_CU }, (r) => {
  check("swap: two footprints change places", r.ok && near(info(100).x ?? info(100).position?.[0], 40 * MM) && near(info(110).x ?? info(110).position?.[0], 20 * MM), { r, a: info(100), b: info(110) });
});

// ---- Create from Selection
const strategy = { strategy: "centerline", gap: 0, width: 0, deleteOriginals: true };
run("lines to a polygon", "convert", [420, 421, 422, 423], { command: "convertToPoly", layer: F_SILK, ...strategy }, (r) => {
  check("lines to a polygon: one, and the lines go", r.ok && kinds(r) === "add,remove,remove,remove,remove" && r.select?.length === 1, r);
  check("lines to a polygon: it is where they were", near(info(r.select[0]).bbox[0], 130 * MM, 2e5), info(r.select?.[0]));
});
run("an open shape", "convert", [300, 301], { command: "convertToPoly", layer: F_SILK, ...strategy }, (r) =>
  check("an open shape: refused, and why", !r.ok && /closed/.test(r.error) && sha(A) === start, r));
run("a hull", "convert", [300, 301], { command: "convertToPoly", layer: F_CU, strategy: "hull", gap: 1 * MM, width: 0.1 * MM, deleteOriginals: false }, (r) => {
  check("a hull: made, and the lines stay", r.ok && kinds(r) === "add", r);
  check("a hull: on the layer asked for, a gap around", info(r.select?.[0])?.layer === "F.Cu" && info(r.select[0]).bbox[0] < 99 * MM + 1e5, info(r.select?.[0]));
});
run("locked originals", "convert", [411], { command: "convertToPoly", layer: F_SILK, ...strategy }, (r) =>
  check("locked originals: kept, and it says so", r.ok && kinds(r) === "add" && /Locked/.test(r.message ?? ""), r));
run("a rectangle to lines", "toLines", [410], { command: "convertToLines", layer: F_SILK, deleteOriginals: true }, (r) =>
  check("a rectangle to lines: four, and it goes", r.ok && kinds(r) === "add,add,add,add,remove" && r.select?.length === 4, r));
run("a rectangle to tracks", "toLines", [410], { command: "convertToTracks", layer: B_CU, deleteOriginals: false }, (r) =>
  check("a rectangle to tracks: four on B.Cu", r.ok && r.select?.length === 4 && info(r.select[0]).class === "PCB_TRACK" && info(r.select[0]).layer === "B.Cu", r));
{
  const r = J(core.boardCommand(A, JSON.stringify({ command: "convertToTracks", items: [id(410)], layer: F_SILK })));
  check("tracks on a silkscreen are refused", !r.ok && /copper/.test(r.error), r);
}
run("a line to an arc", "toArc", [300], { command: "convertToArc" }, (r) => check("a line to an arc: an arc is made", r.ok && r.select?.length === 1 && info(r.select[0]).type.includes("Arc"), r));
run("outsets", "outset", [410], { command: "outsetItems", distance: 1 * MM, round: false, sourceLayers: false, sourceWidths: false, layer: EDGE, width: 0.1 * MM, deleteOriginals: false }, (r) => {
  const add = r.ops?.find((o) => o.kind === "add");
  check("outsets: one on Edge.Cuts, 1 mm around", r.ok && add && info(add.kiid).layer === "Edge.Cuts" && near(info(add.kiid).bbox[2], 12.1 * MM, 3e5), add ? info(add.kiid) : r);
});
{
  const a = take("convert", 410);
  const zones = (settings) => J(core.zonesFromItems(A, JSON.stringify({ items: a.items, ...strategy, settings })));
  const r = zones({ layers: [F_CU], net: "/A", name: "power" });
  check("a rectangle to a zone: one, filled, with its net", r.ok && r.select?.length === 1 && r.filled?.length === 1 && J(core.zoneInfo(A, r.select[0])).settings.net === "/A", r);
  undone("a rectangle to a zone", r);
  const k = zones({ ruleArea: true, layers: [F_CU, B_CU], keepout: { tracks: true } });
  check("a rectangle to a rule area", k.ok && J(core.zoneInfo(A, k.select[0])).settings.ruleArea === true, k);
  undone("a rectangle to a rule area", k);
}

// ---- Tracks
run("fillet tracks", "tracks", [200, 201], { command: "filletTracks", radius: 2 * MM }, (r) =>
  check("fillet tracks: an arc between two shorter tracks", r.ok && kinds(r) === "add,modify,modify" && info(r.ops.find((o) => o.kind === "add").kiid).class === "PCB_ARC", r));
run("a track's layer", "tracks", [200, 201], { command: "trackLayer", layer: B_CU }, (r) =>
  check("a track's layer: both on B.Cu", r.ok && kinds(r) === "modify,modify" && info(200).layer === "B.Cu", r));
{
  const a = take("breakTrack", 210);
  const r = J(core.routerBreakTrack(A, a.items[0], 30 * MM, 60.3 * MM, 0));
  check("break track: two halves", r.ok && r.ops?.length >= 2 && J(core.listItems(A, "PCB_TRACK", 0)).length === 5, r);
  undone("break track", r);
}

// ---- The selection tool's commands
const command = (name, ...n) => (select(...n), J(core.selectionCommand(A, name, 0, 0)));
let s = command("selectConnection", 200);
check("select connection: the run up to the pads", [200, 201].every((n) => names(s.selection).includes(n)), names(s.selection));
s = command("selectNet", 200);
check("select net: every track and via of it", [200, 201, 202, 203].every((n) => names(s.selection).includes(n)) && !names(s.selection).includes(210), names(s.selection));
s = command("deselectNet", 200, 201, 400);
check("deselect net: what has no net stays", names(s.selection).join() === "400", names(s.selection));
s = command("selectSameSheet", 100);
check("select same sheet: R1 and R2 with their tracks, not R3", [100, 110, 200].every((n) => names(s.selection).includes(n)) && !names(s.selection).includes(120), names(s.selection));
s = command("selectUnconnected", 100);
check("select unconnected: a part it still has to reach", names(s.selection).some((n) => n === 110 || n === 120), names(s.selection));
{
  const r = command("unrouteSelected", 200);
  check("unroute selected: the run between the pads goes", r.ok && r.ops.length >= 2 && r.ops.every((o) => o.kind === "remove"), r);
  undone("unroute selected", r);
  const u = command("unrouteSegment", 200);
  check("unroute segment: one track goes, the next is selected", u.ok && u.ops.length === 1 && u.ops[0].kiid === id(200) && u.selection.length > 0, u);
  undone("unroute segment", u);
  const n = J(core.selectionCommand(A, "nonsense", 0, 0));
  check("an unknown command is refused", !n.ok, n);
}

// ---- A board with what the commands make, for KiCad to read
{
  const done = [];
  const keep = (action, picked, request) => {
    const a = take(action, ...picked);
    const r = J(core.boardCommand(A, JSON.stringify({ items: a.items ?? [], ...request })));
    done.push(r.ok && r.ops.length > 0);
    return r;
  };
  keep("lines", [300, 301], { command: "filletLines", radius: 2 * MM });
  keep("polygons", [400, 401], { command: "mergePolygons" });
  keep("tracks", [200, 201], { command: "filletTracks", radius: 2 * MM });
  keep("convert", [420, 421, 422, 423], { command: "convertToPoly", layer: F_SILK, strategy: "centerline", gap: 0, width: 0.1 * MM, deleteOriginals: true });
  keep("toLines", [410], { command: "convertToTracks", layer: B_CU, deleteOriginals: false });
  keep("outset", [410], { command: "outsetItems", distance: 1 * MM, round: true, sourceLayers: false, sourceWidths: false, layer: EDGE, width: 0.1 * MM, deleteOriginals: false });
  keep("swap", [100, 110], { command: "swap", layer: F_CU });
  const text = core.collabSave(A);
  const again = core.collabSave(load(new TextDecoder().decode(text)));
  check("the board with all of it loads and saves the same", done.every(Boolean) && Buffer.compare(Buffer.from(text), Buffer.from(again)) === 0, done);
  if (process.env.OUT_BOARD) writeFileSync(process.env.OUT_BOARD, text);
}

out.ok = out.checks.every((x) => x.ok);
console.error(`${out.checks.filter((x) => x.ok).length} of ${out.checks.length} checks passed`);
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(out, null, 1));
process.exit(out.ok ? 0 : 1);
