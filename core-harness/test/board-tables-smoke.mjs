// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of what KiCad makes of a board for its fabrication drawing (core-harness/src/board_tables.cpp) under
// Node, drawn with Cairo: a characteristics table, a stackup table, a drill chart, and a drill map, each placed, shared
// with a second copy, and undone; the two that follow the board, and the marks of the map, after edits here and there
// (the same cells with the same ids in both copies); their properties; and the drill symbols.
//
//   [OUT=report.json] node board-tables-smoke.mjs <kicad-web-core.mjs>

import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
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
const S = JSON.stringify;
const MM = 1e6;
const W = 1200, H = 900;
const same = (a, b) => S(a) === S(b);

const out = { checks: [] };
const check = (name, ok, extra) => {
  out.checks.push({ name, detail: ok ? undefined : extra, ok: !!ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + S(extra)?.slice(0, 1500)}`);
};

// (a second kind of hole)
const other = (n, x, y, drill) => `(via (at ${x} ${y}) (size ${drill + 0.4}) (drill ${drill}) (layers "F.Cu" "B.Cu") (net 1) (uuid "${id(n)}"))`;
const text = new TextEncoder().encode(board.replace(/\)\s*$/, `${other(600, 90, 90, 0.6)}\n)`));
const pro = new TextEncoder().encode('{ "meta": { "filename": "test.kicad_pro", "version": 3 } }');
const A = core.loadBoard(text, pro);
// (what the board's text leaves without an id gets one when it's read: both start from the same file)
const B = core.loadBoard(core.collabSave(A), pro);
const viewer = core.viewerCreate(A, W, H);
const shot = () => {
  core.viewerRender(viewer, true);
  return Buffer.from(core.viewerPixels(viewer));
};

const wire = (ops) => S(ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after })));
const share = (ops) => J(core.collabApply(B, wire(ops), false));
const back = (ops) => S([...ops].reverse().map((o) =>
  o.kind === "add" ? { kind: "remove", kiid: o.kiid } : { kind: o.kind === "remove" ? "add" : "modify", kiid: o.kiid, state: o.before }));
const undo = (ops) => {
  for (const h of [A, B]) J(core.collabApply(h, back(ops), false));
};
const saved = (h) => Buffer.from(core.collabSave(h)).toString("utf8");
/** Every cell of a table in the file: its id and its text. */
function cells(h, kiid) {
  const file = saved(h);
  const at = file.indexOf(`(uuid "${kiid}")`);
  if (at < 0) return null;
  const from = Math.max(file.lastIndexOf("\n\t(stackup_table", at), file.lastIndexOf("\n\t(drill_chart", at), file.lastIndexOf("\n\t(table", at));
  const to = file.indexOf("\n\t)", at);
  const part = file.slice(from, to);
  return [...part.matchAll(/\(table_cell "((?:[^"\\]|\\.)*)"[\s\S]*?\(uuid "([^"]+)"\)/g)].map((m) => [m[2], m[1]]);
}
const dropAt = (dx, dy) => {
  core.editDragMove(A, dx, dy);
  return J(core.editDragEnd(A));
};
const DWGS = J(core.viewerLayers(viewer)).find((l) => l.name === "User.Drawings").id;
const CU = 0;

// ---- Placed as a paste is
const placed = {};
for (const kind of ["characteristics", "stackup", "drillChart"]) {
  const before = saved(A);
  const r = J(core.placeBoardTable(A, S({ kind, layer: CU, units: "mm", x: 10 * MM, y: 120 * MM })));
  check(`${kind}: follows the pointer`, r.ok && r.kiids?.length === 1 && !r.ops?.length, r);
  check(`${kind}: on a layer for drawings, not copper`, r.layer === DWGS, [r.layer, DWGS]);
  const d = dropAt(5 * MM, 2 * MM);
  check(`${kind}: one new item once it's placed`, d.ok && d.ops?.[0].kiid === r.kiids[0] && !d.ops[0].before && d.ops.length === (kind === "drillChart" ? 2 : 1), d);
  if (kind === "drillChart") check("and the holes keep their symbols from then on", d.ops[1]?.kiid === "board-drill-chart", d.ops[1]);
  share(d.ops);
  const [a, b] = [cells(A, r.kiids[0]), cells(B, r.kiids[0])];
  check(`${kind}: the other copy has the same cells`, a?.length > 3 && same(a, b), { a, b });
  placed[kind] = { kiid: r.kiids[0], ops: d.ops };
  undo(d.ops);
  check(`${kind}: undone`, saved(A) === before, kind);
  for (const h of [A, B]) J(core.collabApply(h, wire(d.ops), false));
}
{
  const r = J(core.placeBoardTable(A, S({ kind: "stackup", layer: DWGS, units: "mm", x: 0, y: 0 })));
  core.editDragCancel(A);
  check("canceled: nothing stays", r.ok && !saved(A).includes(r.kiids[0]), r);
}

// ---- The drill chart follows the board
const chart = placed.drillChart.kiid;
const texts = (h, kiid) => cells(h, kiid).map((c) => c[1]);
{
  const vias = J(core.listItems(A, "PCB_VIA", 0)).map((o) => o.kiid);
  const before = cells(A, chart);
  check("there are vias to take away", vias.length > 0, vias.length);
  const r = J(core.editDelete(A, S(vias.slice(1))));
  check("deleting the vias changes only them", r.ok && r.ops.every((o) => vias.includes(o.kiid)), r.ops?.map((o) => o.kiid));
  const after = cells(A, chart);
  check("the chart has counted again", !same(before, after), after);
  share(r.ops);
  check("so has the other copy's, with the same ids", same(after, cells(B, chart)), { a: after, b: cells(B, chart) });
  undo(r.ops);
  check("undone: what it said before", same(before.map((c) => c[1]), texts(A, chart)) && same(cells(A, chart), cells(B, chart)), { before, now: cells(A, chart) });

  // Smaller holes sort first, and yet the others keep their symbols
  const symbols = (h) => Object.fromEntries(J(core.boardDrillSymbols(h)).groups.map((g) => [g.diameter, `${g.mark} ${g.shape} ${g.letter}`]));
  const was = symbols(A);
  const p = J(core.itemInfo(A, vias[0]));
  const s = J(core.editPaste(A, `(kicad_pcb (version 20240108) (generator "pcbnew") (net 0 "") ${other(700, 0, 0, 0.2)})`, p.x + 8 * MM, p.y + 8 * MM, ""));
  check("a new kind of hole comes with its symbol", s.ok && s.ops.some((o) => o.kiid === "board-drill-chart"), s);
  share(s.ops);
  const is = symbols(A);
  check("the others keep theirs", is[200000] && Object.entries(was).every(([k, v]) => is[k] === v) && new Set(Object.values(is)).size === Object.keys(is).length && same(is, symbols(B)), { was, is });
  undo(s.ops);
  check("undone: as before", same(symbols(A), was) && same(symbols(B), was), symbols(A));
}

// ---- Properties
const props = (kiid) => J(core.boardTableProperties(A, S({ kiid })));
const setProps = (kiid, controls) => J(core.boardSetTableProperties(A, S({ kiid, controls })));
{
  const p = props(chart);
  check("a drill chart's properties", p.ok && p.type === "drillChart" && p.controls.columns.length === p.defaults.length && p.controls.filter?.vias === true && p.lineWidth > 0, p);
  check("only the board's layers for drawings", p.layers.some((l) => l.id === DWGS) && !p.layers.some((l) => l.id === CU), p.layers);
  const c = structuredClone(p.controls);
  c.units = "mils";
  c.precision = 1;
  const last = c.columns.filter((x) => x.shown).at(-1);
  last.heading = "My heading";
  c.columns = [last, ...c.columns.filter((x) => x !== last)];
  const r = setProps(chart, c);
  check("one edit of the table", r.ok && r.ops.length === 1 && r.ops[0].kiid === chart, r);
  share(r.ops);
  const now = props(chart).controls;
  check("they are what was entered", now.units === "mils" && now.precision === 1 && now.columns[0].id === last.id, now);
  check("the first cell is the heading", texts(A, chart)[0] === "My heading" && same(cells(A, chart), cells(B, chart)), [cells(A, chart), cells(B, chart)]);
  undo(r.ops);
  check("undone", same(props(chart).controls, p.controls), props(chart).controls);
  const none = structuredClone(p.controls);
  none.columns.forEach((x) => (x.shown = false));
  check("a table keeps a column", /at least one column/.test(setProps(chart, none).error ?? ""));
  check("and stays off copper", /documentation/.test(setProps(chart, { ...p.controls, layer: CU }).error ?? ""));
  const s = props(placed.stackup.kiid);
  check("a stackup table's properties", s.ok && s.type === "stackup" && !s.controls.filter, s);
  check("a plain table has none of these", !props(placed.characteristics.kiid).ok);
}

// ---- A drill map, and the symbols
{
  const before = shot();
  const r = J(core.addDrillMap(A, S({ layer: CU })));
  check("a drill map, on a layer for drawings", r.ok && r.ops.length === 1 && r.layer === DWGS, r);
  share(r.ops);
  const marked = shot();
  check("marks the holes", !before.equals(marked));
  const again = J(core.addDrillMap(A, S({ layer: DWGS })));
  check("another goes on another layer", again.ok && again.layer !== DWGS, again);
  J(core.collabApply(A, back(again.ops), false));

  const d = J(core.boardDrillSymbols(A));
  check("the holes in groups", d.ok && d.frozen && d.groups.length > 1 && d.groups.every((g) => g.items.length && g.diameter > 0), d.groups);
  check("each shape is a path", d.shapes.length > 5 && d.shapes.every((p) => /^M/.test(p)), d.shapes);
  const assignments = Object.fromEntries(d.groups.map(({ key, mark, shape, letter, description }) => [key, { mark, shape, letter, description }]));
  const g = d.groups[0];
  assignments[g.key] = { mark: "letter", shape: g.shape, letter: "Q", description: "the big ones" };
  const set = J(core.boardProjectPieceSet(A, S({ kiid: "board-drill-chart", changes: { "/freeze_assignments": true, "/assignments": assignments } })));
  check("the symbols are one edit of the board's settings", set.ok && set.ops?.length === 1, set);
  if (set.ok) {
    share(set.ops);
    const now = J(core.boardDrillSymbols(A));
    check("a letter of one's own is kept", now.frozen && now.groups.find((x) => x.key === g.key)?.letter === "Q", now.groups);
    check("in the other copy too", J(core.boardDrillSymbols(B)).groups.find((x) => x.key === g.key)?.letter === "Q");
    check("the chart says so", texts(A, chart).includes("Q") && same(cells(A, chart), cells(B, chart)), texts(A, chart));
    check("and the map", !marked.equals(shot()));
    undo(set.ops);
    // the chart alone, drawn again without anyone saving
    J(core.collabApply(A, back(r.ops), false));
    core.viewerZoomFit(viewer);
    const plain = shot();
    J(core.boardProjectPieceSet(A, S({ kiid: "board-drill-chart", changes: { "/assignments": assignments } })));
    check("the chart shows it at once", !plain.equals(shot()));
    J(core.collabApply(A, back(set.ops), false));
    check("and the undo", plain.equals(shot()));
    J(core.collabApply(A, wire(r.ops), false));
    check("undone", same(J(core.boardDrillSymbols(A)), d) && !texts(A, chart).includes("Q"), texts(A, chart));
  }
}

// ---- Saved, and read again
{
  const again = core.loadBoard(new TextEncoder().encode(saved(A)), pro);
  check("read again, the same", saved(again) === saved(A));
  core.freeBoard(again);
  const [a, b] = [saved(A).split("\n"), saved(B).split("\n")];
  check("both copies are the same file", same(a, b), a.map((l, i) => [i, l, b[i]]).filter(([, x, y]) => x !== y).slice(0, 6));
}

const failed = out.checks.filter((c) => !c.ok).length;
console.error(failed ? `${failed} of ${out.checks.length} FAILED` : `all ${out.checks.length} ok`);
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(out, null, 1));
process.exit(failed ? 1 : 0);
