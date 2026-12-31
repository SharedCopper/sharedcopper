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
const viewer = core.viewerCreate(A, 1200, 900);
core.viewerSetGrid(viewer, 0.1 * MM, 0.1 * MM, 0, 0, true, false);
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

// ---- A group that goes while it is selected
{
  const r = J(core.editGroup(A, "group", JSON.stringify([id(300), id(301)]), ""));
  const group = r.ops?.find((o) => o.kind === "add")?.kiid;
  check("a new group is selected", r.ok && group && select(group).selection.length === 1, r);
  undone("group", r);
  check("its members can be selected again once it is undone", select(300, 301).selection.length === 2, select(300, 301));
}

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

// ---- The drawing tools' line angles leave the handles free
{
  core.viewerConfigure(viewer, JSON.stringify({ lineAngles: "45" }));
  core.viewerSetViewport(viewer, 90 * MM, 25 * MM, 0.03 * MM, 1200, 900);
  select(310);
  core.pointEditBegin(A);
  const event = (type, x, y) => J(core.pointEditEvent(A, JSON.stringify({ type, x: x * MM, y: y * MM, mods: 0 })));
  event("motion", 105, 40);
  event("down", 105, 40);
  event("drag", 107, 42);
  event("drag", 108, 43);
  const r = event("up", 108, 43);
  core.pointEditEnd(A);
  const [, , w, h] = info(310).bbox;
  check("handles: a line's end goes to any angle", near(w, 8.2 * MM) && near(h, 3.2 * MM), { w, h, r });
  undone("handles", r);
}

// ---- Edit Corners, Copy as Text, and Increment
{
  const corners = (n) => J(core.boardCorners(A, typeof n === "number" ? id(n) : n));
  const move = (n, corner, x, y) => J(core.boardCommand(A, JSON.stringify({ command: "setCorner", items: [id(n)], corner, x, y })));
  check("menu: a polygon's corners, a text's letters", commands(430).includes("editCorners") && !commands(400).includes("editCorners") && commands(440).includes("copyAsText")
    && !commands(440, 430).includes("copyAsText"), [commands(430), commands(440)]);
  const c = corners(430);
  check("corners: five, in order", c.ok && c.corners.length === 5 && c.corners[1].join() === "175000000,20100000" && c.contours.length === 1 && !c.contours[0].hole && !c.locked, c);
  check("corners: a rectangle has none", !corners(400).ok);
  let r = move(430, 1, 175 * MM, 15 * MM);
  check("set corner: one change, that corner only", r.ok && kinds(r) === "modify" && corners(430).corners.map((p, i) => (p.join() === c.corners[i].join() ? "" : i)).join("") === "1"
    && corners(430).corners[1][1] === 15 * MM, { r, now: corners(430) });
  undone("set corner", r);
  r = move(430, 1, 175 * MM, 20.1 * MM);
  check("set corner: where it is already, nothing", r.ok && r.ops.length === 0, r);
  check("set corner: one that isn't there, or no number, is refused", !move(430, 5, 0, 0).ok && !move(430, 0, null, 0).ok && !move(430, 0, 3e9, 0).ok && sha(A) === start);

  const text = (...n) => J(core.boardItemsText(A, JSON.stringify(n.map(id))));
  check("copy as text: a line for each text, nothing for the rest", text(440, 430, 101).text === "ABC\nR1", text(440, 430, 101));

  const label = (s) => {
    const p = J(core.boardSetItemProperties(A, JSON.stringify({ kiids: [id(440)], values: { Text: s } })));
    if (!p.ok) throw new Error(p.error);
    return p;
  };
  const says = () => text(440).text;
  const back = label("TP9");
  for (const [delta, want] of [[1, "TP10"], [-1, "TP9"], [-1, "TP8"]]) {
    const a = take("increment", 440, 430);
    r = J(core.boardCommand(A, JSON.stringify({ command: "increment", items: a.items, delta })));
    check(`increment by ${delta}: ${want}`, a.items.length === 1 && r.ok && kinds(r) === "modify" && says() === want, { a, r, says: says() });
  }
  check("menu: a text with a number can count", commands(440).includes("increment") && !commands(430).includes("increment"));
  J(core.collabApply(A, JSON.stringify([{ kind: "modify", kiid: id(440), state: back.ops[0].before }]), false));
  check("the text is as it was", sha(A) === start);
}

// ---- Barcodes (core-harness/src/barcode_properties.cpp)
let sticker;
{
  const ask = (r) => J(core.boardBarcodeProperties(A, JSON.stringify(r)));
  const set = (r) => J(core.boardSetBarcodeProperties(A, JSON.stringify(r)));
  const preview = (controls) => J(core.boardBarcodePreview(A, JSON.stringify({ controls })));
  const d = ask({ x: 70 * MM, y: 90 * MM, layer: F_SILK });
  const c = d.controls;
  check("barcode: a new one is a 10 mm QR code there, on the active layer", d.ok && c.kind === "qr" && c.width === 10 * MM && c.height === 10 * MM
    && c.x === 70 * MM && c.y === 90 * MM && c.layer === F_SILK && c.text === "" && d.layers.some((l) => l.id === F_SILK), d);
  check("barcode: nothing to encode is refused, with nothing changed", set({ controls: c }).error === "Enter the text to encode." && sha(A) === start, set({ controls: c }));
  const qr = { ...c, text: "https://example.com/board/1", showText: false };
  const p = preview(qr);
  check("barcode: the preview is what it draws, 10 mm wide around its middle", p.ok && /^M-?\d/.test(p.path) && p.path.endsWith("Z")
    && [p.box[2], p.box[3]].every((v) => near(v, 10 * MM, 20_000)) && near(p.box[0], -5 * MM, 20_000), { box: p.box, error: p.error });
  const long = preview({ ...qr, kind: "microQr" });
  check("barcode: a text that is too long says why", !long.ok && long.error.length > 5, long);
  check("barcode: a size of zero is refused", !preview({ ...qr, width: 0 }).ok);
  let r = set({ controls: qr });
  check("barcode: added", r.ok && r.ops.length === 1 && r.ops[0].kind === "add" && r.kiid && info(r.kiid)?.class === "BARCODE", { ...r, info: info(r.kiid ?? "") });
  undone("add barcode", r);
  sticker = (h = A) => J(core.boardSetBarcodeProperties(h, JSON.stringify({ controls: qr })));

  // Another kind, turned, with its text, on a board that has it
  r = sticker();
  const kiid = r.kiid;
  const had = sha(A);
  const line = { ...ask({ kiid }).controls, text: "SC-0042", kind: "code128", width: 30 * MM, height: 6 * MM, rotation: 90, showText: true, textSize: 1.5 * MM, knockout: true, marginX: 1 * MM, marginY: 2 * MM };
  const m = set({ kiid, controls: line });
  const now = ask({ kiid }).controls;
  check("barcode: every control is kept", m.ok && m.ops.length === 1 && m.ops[0].kind === "modify" && Object.keys(line).every((k) => now[k] === line[k]), { m, now, line });
  const [, , w, h] = info(kiid).bbox;
  check("barcode: turned, it is taller than wide", h >= 30 * MM && w < 20 * MM, { w, h });
  const bad = set({ kiid, controls: { ...line, kind: "code39", text: "\u00e9" } });
  check("barcode: a letter Code 39 doesn't have changes nothing", !bad.ok && ask({ kiid }).controls.kind === "code128", bad);
  J(core.collabApply(A, JSON.stringify([{ kind: "modify", kiid, state: m.ops[0].before }]), false));
  check("barcode: undo gives the first one back", sha(A) === had);
  J(core.collabApply(A, JSON.stringify([{ kind: "remove", kiid }]), false));
  check("barcode: and the board without it", sha(A) === start);
}

// ---- The drill/place file origin and the grid origin
{
  const at = () => { const o = J(core.boardOrigins(A)); return [...o.drill, ...o.grid].map((v) => v / MM).join(); };
  check("origins: both start at the page's corner", at() === "0,0,0,0", at());
  const drill = J(core.editBoardOrigin(A, "drill", 20 * MM, 30 * MM));
  check("origins: the drill/place origin moves alone", drill.ok && drill.ops.length === 1 && at() === "20,30,0,0", { drill, at: at() });
  check("origins: the same place again changes nothing", J(core.editBoardOrigin(A, "drill", 20 * MM, 30 * MM)).ops.length === 0);
  undone("origins: drill/place", drill);
  check("origins: and undo takes it back", at() === "0,0,0,0", at());
  const grid = J(core.editBoardOrigin(A, "grid", 1.27 * MM, -2.54 * MM));
  check("origins: the grid origin moves alone", grid.ok && grid.ops.length === 1 && at() === "0,0,1.27,-2.54", { grid, at: at() });
  check("origins: the file has it", new TextDecoder().decode(core.collabSave(A)).includes("(grid_origin 1.27 -2.54)"));
  undone("origins: grid", grid);
  check("origins: no other origin, and none off the sheet", !J(core.editBoardOrigin(A, "page", 0, 0)).ok && !J(core.editBoardOrigin(A, "grid", 1e12, 0)).ok);
}

// ---- Design variants
{
  const list = (h = A) => { const v = J(core.boardVariants(h)); return `${v.variants.map((x) => x.name + (x.description ? `(${x.description})` : "")).join()}|${v.current}`; };
  const edit = (request) => J(core.boardVariantEdit(A, JSON.stringify(request)));
  const show = (name) => J(core.boardSetCurrentVariant(A, name));
  const part = id(100);
  const props = () => Object.fromEntries(J(core.boardItemProperties(A, JSON.stringify([part]))).properties.map((p) => [p.name, p.value]));
  const put = (values) => J(core.boardSetItemProperties(A, JSON.stringify({ kiids: [part], values })));
  const send = (ops) => J(core.collabApply(B, JSON.stringify(ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after }))), false));
  const text = () => new TextDecoder().decode(core.collabSave(A));
  check("variants: none at first", list() === "|", list());
  const add = edit({ action: "add", name: "Lite", description: "Without the radio" });
  check("variants: one is added", add.ok && add.ops.length === 1 && list() === "Lite(Without the radio)|", { add, list: list() });
  check("variants: no second one of that name, and none without", !edit({ action: "add", name: "LITE" }).ok && !edit({ action: "add", name: "" }).ok);
  send(add.ops);
  check("variants: the other copy has it", list(B) === "Lite(Without the radio)|" && sha(A) === sha(B), list(B));

  const was = props();
  check("variants: it can be shown, here alone", show("Lite").ok && list() === "Lite(Without the radio)|Lite" && list(B).endsWith("|"), list());
  const dnp = put({ "Do not Populate": true, Value: "47k" });
  check("variants: what changes goes into it", dnp.ok && dnp.ops.length === 1 && props()["Do not Populate"] === true && props().Value === "47k", { dnp, props: props() });
  show("");
  check("variants: and not into the default", props()["Do not Populate"] === was["Do not Populate"] && props().Value === was.Value, props());
  send(dnp.ops);
  check("variants: the other copy gets it, whatever it shows", sha(A) === sha(B));

  // As a page sends it: a list of properties, when that says it all. What a list says is the default's
  const sendProps = (ops) => J(core.collabApply(B, JSON.stringify(ops.map((o) => (o.complete && o.props?.length ? { kind: "props", kiid: o.kiid, state: o.after, props: o.props } : { kind: "modify", kiid: o.kiid, state: o.after }))), false));
  const set = (h, values) => J(core.editSetProps(h, part, JSON.stringify(values)));
  const steps = [];
  for (const [a, b, values] of [["Lite", "", { Value: "22k", "Do not Populate": false }], ["", "Lite", { Value: "33k" }], ["", "Lite", { "Do not Populate": true }], ["Lite", "Lite", { Value: "11k", "Exclude From Bill of Materials": true }]]) {
    show(a);
    core.boardSetCurrentVariant(B, b);
    const r = set(A, values);
    steps.push(r);
    sendProps(r.ops);
    check(`variants: ${JSON.stringify(values)} in "${a}" reaches a copy that shows "${b}"`, r.ok && r.ops[0].complete && sha(A) === sha(B), { ok: r.ok, props: r.ops?.[0]?.props, complete: r.ops?.[0]?.complete });
  }
  check("variants: each says its own", props().Value === "11k" && J(core.itemInfo(A, part)).value === "11k" && (show(""), props().Value === "33k" && props()["Do not Populate"] === true), props());
  core.boardSetCurrentVariant(B, "");
  for (const { ops } of steps.reverse()) {
    for (const h of [A, B]) J(core.collabApply(h, JSON.stringify(ops.map((o) => ({ kind: "modify", kiid: o.kiid, state: o.before }))), false));
  }

  show("Lite");
  const copy = edit({ action: "copy", name: "Lite", newName: "Lite EU" });
  const renamed = edit({ action: "rename", name: "Lite", newName: "Basic" });
  check("variants: copied, and the shown one renamed", copy.ok && renamed.ok && copy.ops.length === 2 && renamed.ops.length === 2 && list() === "Basic(Without the radio),Lite EU(Without the radio)|Basic", { list: list(), copy, renamed });
  check("variants: each keeps what it says", props().Value === "47k" && show("Lite EU").ok && props().Value === "47k", props());
  const gone = edit({ action: "delete", name: "Lite EU" });
  check("variants: the shown one deleted, the default is shown", gone.ok && gone.ops.length === 2 && list() === "Basic(Without the radio)|" && !text().includes("Lite EU"), { list: list(), gone });
  const said = edit({ action: "describe", name: "Basic", description: "" });
  check("variants: a description taken away", said.ok && said.ops.length === 1 && list() === "Basic|", list());
  for (const r of [copy, renamed, gone, said]) send(r.ops);
  check("variants: both copies agree", sha(A) === sha(B) && list(B) === "Basic|", list(B));
  check("variants: the file keeps them", J(core.boardVariants(load(text()))).variants.length === 1 && /\(field\s+\(name "Value"\)\s+\(value "47k"\)/.test(text()), text().match(/\(variant\s[^]{0,160}/g));
  for (const { ops } of [said, gone, renamed, copy, dnp, add]) {
    for (const h of [A, B]) J(core.collabApply(h, JSON.stringify(ops.map((o) => ({ kind: "modify", kiid: o.kiid, state: o.before }))), false));
  }
  check("variants: undo gives the board back", sha(A) === start && sha(B) === start);
}

// ---- A board with what the commands make, for KiCad to read
{
  sticker();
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
