// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of the schematic's menu commands (core-harness/src/sch_commands.cpp) under Node: align, justify, change
// a text's type, lock, numbers, table rows and columns, select a connection, break and slice wires, Paste Special, text
// for the clipboard, repeat, rule areas, sheet pins, unfolding a bus, net patterns, the lasso, and links. Each edit goes through a server copy; the copies must save the same files after every
// step, and an undo must bring back what was there.
//
//   node sch-commands-smoke.mjs <kicad-web-core.mjs> <project dir> <root.kicad_sch>

import { readFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, projectDir, root] = process.argv.slice(2);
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
const files = {};
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(kicad_sch|kicad_pro|kicad_sym)$|^sym-lib-table$/.test(name)) files[relative(projectDir, p).split("\\").join("/")] = readFileSync(p);
  }
})(projectDir);

const checks = [];
const check = (name, ok, extra) => {
  checks.push({ name, ok: !!ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(extra ?? {}).slice(0, 900)}`}`);
};
const S = core.schLoad(files, root), A = core.schLoad(files, root), B = core.schLoad(files, root);
const view = core.schViewerCreate(A, 1200, 900);
core.schViewerShowSheet(view, J(core.schSheets(A))[0].path);

const save = (h) => core.schCollabSave(h);
const sha = (text) => createHash("sha256").update(text).digest("hex").slice(0, 12);
const has = (h, k) => core.schCollabStateOf(h, k) !== "null";
const apply = (h, ops, capture = false) => J(core.schCollabApply(h, JSON.stringify(ops), capture));
const converge = (name) => {
  const saved = [S, A, B].map(save);
  check(`${name}: converge`, new Set(saved).size === 1, saved.map(sha));
};
/** What the server makes of a client's edit (server/src/session.ts plan()). */
const planned = (ops) => ops.map((o) =>
  o.kind === "remove" ? { kind: "remove", kiid: o.kiid }
  : o.kind === "add" ? { kind: "add", kiid: o.kiid, parent: o.parent, state: o.after, ...(o.files ? { files: o.files } : {}) }
  : { kind: "modify", kiid: o.kiid, state: o.after });
/** The server's canonical ops set on a client's copy, whatever it has already. */
const setTo = (h, ops) => apply(h, ops.flatMap((o) => {
  if (o.kind === "remove") return has(h, o.kiid) ? [{ kind: "remove", kiid: o.kiid }] : [];
  return [{ kind: has(h, o.kiid) ? "modify" : "add", kiid: o.kiid, parent: o.parent, state: o.after, ...(o.files ? { files: o.files } : {}) }];
}));
/** An edit made on A, through the server, to everyone. */
function share(name, r) {
  check(`${name}: an edit`, r.ok !== false && r.ops?.length > 0, r);
  if (!r.ops?.length) return r;
  const s = apply(S, planned(r.ops), true);
  check(`${name}: server accepts`, s.ok, s);
  if (!s.ok) return r;
  for (const h of [B, A]) check(`${name}: ${h === A ? "the author" : "the other"} takes it`, setTo(h, s.ops).ok);
  converge(name);
  return r;
}
/** A's undo of @a r (app/src/collab/session.ts inverse()). */
const inverse = (r) => ({
  ok: true,
  ops: J(core.schCollabApply(A, JSON.stringify([...r.ops].reverse().map((o) =>
    o.kind === "add" ? { kind: "remove", kiid: o.kiid }
    : o.kind === "remove" ? { kind: "add", kiid: o.kiid, parent: o.parent, state: o.before }
    : { kind: "modify", kiid: o.kiid, state: o.before })), true)).ops,
});

const MM = 1e6;
const G = 2.54 * MM;
const items = (h = A) => J(core.schListItems(h, root, 0));
const item = (k, h = A) => items(h).find((x) => x.kiid === k);
const pos = (k) => { const i = item(k); return [i.x, i.y]; };
const kinds = (r) => r.ops?.map((o) => `${o.kind} ${o.type}`);
const added = (r, type) => r.ops?.filter((o) => o.kind === "add" && (!type || o.type === type)).map((o) => o.kiid) ?? [];
const select = (...kiids) => J(core.schSelectionSet(A, JSON.stringify(kiids)));
/** The pointer is far from everything unless a step says otherwise. */
const AWAY = [-1e9, -1e9];
const run = (command, [x, y] = AWAY) => J(core.schCommand(A, JSON.stringify({ command, x, y })));
const offers = () => J(core.schSelectionActions(A));
const offered = (...names) => { const { commands } = offers(); return names.every((n) => commands.includes(n)); };
/** The saved text of an item of the root sheet, in B's copy: the list that holds its uuid and is a child of the sheet. */
const saved = (k, h = B) => {
  const text = J(save(h))[root];
  for (let i = 1, depth = 1, start = 0, quoted = false; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "(" && depth++ === 1) start = i;
    else if (c === ")" && --depth === 1) {
      const one = text.slice(start, i + 1);
      if (one.includes(`(uuid "${k}")`)) return one.replace(/\s+/g, " ");
    }
  }
  return "";
};
let row = 0;
/** Where the next thing goes (nm): free paper, on the grid. */
const next = () => [15.24 * MM + 50.8 * MM * (row % 4), 101.6 * MM + 25.4 * MM * Math.floor(row++ / 4)];
/** KiCad's clipboard text placed on free paper. */
function put(name, text, annotations = "") {
  const [x, y] = next();
  J(core.schClipboardPaste(A, text, x, y, annotations));
  core.schMoveTo(A, x, y, true);
  return share(`${name} (made)`, J(core.schMoveEnd(A)));
}
const FONT = "(font (size 1.27 1.27))";
const uuid = () => `(uuid "${crypto.randomUUID()}")`;
const label = (text, x, y, angle = 0) => `(label "${text}" (at ${x} ${y} ${angle}) (effects ${FONT} (justify left bottom)) ${uuid()})`;
const text = (s, x, y) => `(text "${s}" (exclude_from_sim no) (at ${x} ${y} 0) (effects ${FONT} (justify left bottom)) ${uuid()})`;
const wire = (x0, y0, x1, y1) => `(wire (pts (xy ${x0} ${y0}) (xy ${x1} ${y1})) (stroke (width 0) (type default)) ${uuid()})`;

const original = save(A);
/** What A saves loads, and saves the same. */
function loadsAgain(name) {
  const text = Object.fromEntries(Object.entries(J(save(A))).map(([k, v]) => [k, Buffer.from(v)]));
  const h = core.schLoad({ ...files, ...text }, root);
  const all = (of) => items(of).map((i) => `${i.class} ${i.kiid}`).sort().join();
  check(`${name}: loads again with the same items`, all(h) === all(A));
  const [was, now] = [save(A), save(h)];
  const at = [...was].findIndex((c, i) => c !== now[i]);
  check(`${name}: and saves the same`, now === was, { was: was.slice(at - 200, at + 80), now: now.slice(at - 200, at + 80) });
  core.schFree(h);
}

// ---- What is offered
{
  J(core.schSelectionSet(A, "[]"));
  const none = offers();
  check("nothing selected: nothing is offered", none.ok && none.commands.length === 0, none);
}

// ---- Align and justify
{
  const ids = added(put("texts", text("one", 20.32, 20.32) + text("three", 25.4, 25.4) + text("seventeen", 30.48, 33.02)), "SCH_TEXT");
  check("texts: three", ids.length === 3, ids);
  select(ids[0]);
  check("one text: aligned to the grid only", offered("alignToGrid", "toLabel", "lock", "copyAsText") && !offered("alignLeft") && !offered("toText"), offers());
  select(...ids);
  check("three texts: align, justify", offered("alignLeft", "alignBottom", "justifyLeft") && offers().justify === "left", offers());
  const before = ids.map(pos);
  const left = share("align left", run("alignLeft"));
  check("align left: the outermost stays, the others come to it", ids.every((k) => Math.abs(pos(k)[0] - Math.min(...before.map((p) => p[0]))) < 0.3 * MM), ids.map(pos));
  share("undo align", inverse(left));
  check("undo align: where they were", JSON.stringify(ids.map(pos)) === JSON.stringify(before));
  select(...ids);
  share("align top to the one under the pointer", run("alignTop", before[2].map((v, i) => v + (i ? -0.5 : 1) * MM)));
  check("align top to the one under the pointer: it stays", pos(ids[2])[1] === before[2][1] && Math.abs(pos(ids[0])[1] - before[2][1]) < 0.3 * MM, ids.map(pos));
  select(...ids);
  share("justify right", run("justifyRight"));
  check("justify right: saved, and said", ids.every((k) => /justify right/.test(saved(k))) && (select(...ids), offers().justify === "right"), ids.map((k) => saved(k)));
  select(ids[0]);
  share("justify one center", run("justifyCenter"));
  select(...ids);
  check("mixed: no justification is said", offers().justify === "", offers().justify);
}

// ---- Change To
{
  const [k] = added(put("label", label("DATA1", 20.32, 20.32)), "SCH_LABEL");
  let now = k;
  for (const [command, type, token] of [
    ["toGlobalLabel", "SCH_GLOBALLABEL", "global_label"],
    ["toHierLabel", "SCH_HIERLABEL", "hierarchical_label"],
    ["toText", "SCH_TEXT", "text"],
    ["toTextBox", "SCH_TEXTBOX", "text_box"],
    ["toLabel", "SCH_LABEL", "label"],
  ]) {
    select(now);
    const offeredIt = offered(command);
    const r = share(command, run(command));
    now = r.selection?.[0] ?? added(r)[0];
    check(`${command}: offered, one ${type} in its place, selected`, offeredIt && added(r, type).length === 1 && r.ops.some((o) => o.kind === "remove") && now === added(r)[0], { kinds: kinds(r), selection: r.selection });
    check(`${command}: saved with its text`, new RegExp(`\\(${token} "DATA1"`).test(saved(now)), saved(now));
  }
  // The number at its end
  select(now);
  check("a label with a number: offered", offered("increment", "decrement"), offers());
  const up = share("increment", run("increment"));
  check("increment: DATA2", saved(up.ops[0].kiid).includes('"DATA2"'), kinds(up));
  select(up.ops[0].kiid);
  share("decrement", run("decrement"));
  check("decrement: DATA1 again", saved(up.ops[0].kiid).includes('"DATA1"'));
}

// ---- Lock and unlock, autoplaced fields
{
  const symbol = items().find((i) => i.class === "SCH_SYMBOL" && !i.power).kiid;
  select(symbol);
  check("a symbol: lock, fields, connection", offered("lock", "autoplaceFields", "selectConnection") && !offered("unlock"), offers());
  const locked = share("lock", run("lock"));
  check("lock: saved", /\(locked yes\)/.test(saved(symbol)), kinds(locked));
  select(symbol);
  check("locked: unlock is offered", offered("unlock") && !offered("lock"), offers());
  share("unlock", run("unlock"));
  check("unlock: saved", !/\(locked yes\)/.test(saved(symbol)));
  select(symbol);
  share("autoplace fields", run("autoplaceFields"));
  check("autoplace fields: marked so in the file", /fields_autoplaced yes/.test(saved(symbol)));
}

// ---- A table's rows, columns, and cells
{
  J(core.schDrawTool(A, "table"));
  const [x, y] = next();
  core.schDrawBegin(A, x, y, true, "null");
  core.schDrawMotion(A, x + 18 * G, y + 6 * G, true);
  let r = J(core.schDrawClick(A, x + 18 * G, y + 6 * G, true, false));
  if (r.needProps) r = J(core.schDrawProps(A, JSON.stringify({ controls: r.dialog.controls })));
  share("table (made)", r);
  J(core.schDrawTool(A, ""));
  const table = added(r, "SCH_TABLE")[0];
  const size = () => {
    const t = saved(table);
    return [+/\(column_count (\d+)\)/.exec(t)?.[1], (t.match(/\(table_cell /g) ?? []).length];
  };
  const [cols, cells] = size();
  const rows = cells / cols;
  check("table: columns and rows", cols > 1 && rows > 1, { cols, cells });
  const click = (px, py) => J(core.schSelectionClick(A, px, py, 0));
  const inCell = [x + 0.7 * G, y + 0.5 * G];
  click(...inCell);
  check("a cell selected: what a table does", offered("addRowAbove", "addColAfter", "deleteRows", "selectTable", "exportTableCsv") && !offered("mergeCells"), offers());
  share("insert a row", run("addRowAbove"));
  check("insert a row: one more", JSON.stringify(size()) === JSON.stringify([cols, cells + cols]), size());
  click(...inCell);
  share("insert a column", run("addColAfter"));
  check("insert a column: one more", size()[0] === cols + 1 && size()[1] === (cols + 1) * (rows + 1), size());
  click(...inCell);
  let s = run("selectRows");
  check("select rows: the row's cells", s.selection.length === cols + 1, s);
  check("a row: its cells can be merged", offered("mergeCells"), offers());
  share("merge", run("mergeCells"));
  check("merge: one wide cell", new RegExp(`\\(span ${cols + 1} 1\\)`).test(saved(table)), saved(table).slice(0, 400));
  click(...inCell);
  check("a merged cell: unmerge is offered", offered("unmergeCells"), offers());
  share("unmerge", run("unmergeCells"));
  check("unmerge: no wide cell", !new RegExp(`\\(span ${cols + 1} 1\\)`).test(saved(table)));
  click(...inCell);
  const csv = run("exportTableCsv");
  check("CSV: a line for each row", csv.ok && csv.text.trim().split(/\r?\n/).length === rows + 1 && !csv.ops.length, csv);
  click(...inCell);
  share("delete the column", run("deleteColumns"));
  click(...inCell);
  share("delete the row", run("deleteRows"));
  check("delete: the size it had", JSON.stringify(size()) === JSON.stringify([cols, cells]), size());
  click(...inCell);
  s = run("selectTable");
  check("select the table: the table itself", s.selection.length === 1 && s.selection[0] === table, s);
}

// ---- Break and slice a wire, and its connection
{
  const wires = () => items().filter((i) => i.class === "SCH_LINE").length;
  const [k] = added(put("wire", wire(20.32, 20.32, 40.64, 20.32)), "SCH_LINE");
  const { bbox } = item(k);
  const at = [Math.round((bbox[0] + bbox[2] / 2) / G) * G, Math.round((bbox[1] + bbox[3] / 2) / G) * G];
  const n = wires();
  select(k);
  check("a wire: break and slice are offered", offered("break", "slice"), offers());
  const length = J(core.schItemProperties(A, k)).properties.find((p) => p.name === "Length");
  check("a wire: its length is a distance (nm)", length.type === "distance" && Math.abs(length.value - 20.32 * MM) < 200, length);
  const longer = share("a wire's length", J(core.schEditSetProps(A, k, JSON.stringify({ Length: Math.round((length.value + 2 * G) / 100) }))));
  check("a wire: longer", Math.abs(item(k).bbox[2] - bbox[2] - 2 * G) < 200, { was: bbox, now: item(k).bbox });
  share("undo a wire's length", inverse(longer));
  let r = J(core.schMoveBegin(A, "break", ...at));
  check("break: starts a move", r.ok, r);
  core.schMoveTo(A, at[0], at[1] + 2 * G, true);
  r = share("break", J(core.schMoveEnd(A)));
  check("break: two wires that meet at the corner", wires() === n + 1, { n, now: wires(), kinds: kinds(r) });
  const c = run("selectConnection", at);
  select(k);
  const whole = run("selectConnection");
  check("select connection: the other half too", whole.selection.length >= 2 && !whole.ops.length, { c, whole });
  share("undo break", inverse(r));
  check("undo break: one wire", wires() === n);
  select(k);
  r = J(core.schMoveBegin(A, "slice", ...at));
  check("slice: starts a move", r.ok, r);
  core.schMoveTo(A, at[0], at[1] + 2 * G, true);
  r = share("slice", J(core.schMoveEnd(A)));
  check("slice: two wires", wires() === n + 1, { n, now: wires(), kinds: kinds(r) });
  select(k);
  J(core.schMoveBegin(A, "break", ...at.map((v, i) => (i ? v : v - 2 * G))));
  core.schMoveCancel(A);
  converge("Esc while breaking");
  check("Esc while breaking: nothing is split", wires() === n + 1, wires());
  const text = [...items()].find((i) => i.class === "SCH_TEXT").kiid;
  select(text);
  check("break on a text: refused, and nothing is left behind", !J(core.schMoveBegin(A, "break", ...pos(text))).ok);
  converge("a refused break");
}

// ---- Sheet pins
{
  const [top, child] = J(core.schSheets(A)).map((s) => s.path);
  const sheet = items().find((i) => i.class === "SCH_SHEET").kiid;
  const pins = () => (saved(sheet).match(/\(pin "/g) ?? []).length;
  const had = pins();
  select(sheet);
  check("a sheet with all its pins: neither is offered", !offered("placeSheetPins") && !offered("cleanupSheetPins"), offers());
  core.schViewerShowSheet(view, child);
  const [k] = added(put("a hierarchical label in the sheet", `(hierarchical_label "SENSE" (shape input) (at 20.32 20.32 0) (effects ${FONT} (justify left)) ${uuid()})`), "SCH_HIERLABEL");
  core.schViewerShowSheet(view, top);
  select(sheet);
  check("a sheet that lacks a pin: offered", offered("placeSheetPins") && !offered("cleanupSheetPins"), offers());
  share("place the missing pin", run("placeSheetPins"));
  check("place the missing pin: it is there", pins() === had + 1 && /\(pin "SENSE" input/.test(saved(sheet)), saved(sheet));
  core.schViewerShowSheet(view, child);
  select(k);
  share("the label deleted", J(core.schEditDeleteSelection(A, ...AWAY)));
  core.schViewerShowSheet(view, top);
  select(sheet);
  check("a pin without its label: offered", offered("cleanupSheetPins") && !offered("placeSheetPins"), offers());
  share("remove the pin", run("cleanupSheetPins"));
  check("remove the pin: gone", pins() === had, saved(sheet));
}

// ---- Selections and text, for someone who only watches too
{
  const all = run("selectAll");
  check("select all: much, and no edit", all.selection.length > 40 && !all.ops.length, all.selection.length);
  const none = run("unselectAll");
  check("unselect all", none.selection.length === 0 && !none.ops.length, none);
  const texts = items().filter((i) => i.class === "SCH_TEXT").slice(0, 2).map((i) => i.kiid);
  select(...texts);
  const expected = texts.map((k) => /\(text "([^"]*)"/.exec(saved(k))[1]);
  const copied = run("copyAsText");
  check("copy as text: each one's text", copied.ok && expected.every((s) => copied.text.includes(s)) && !copied.ops.length, copied);
}

// ---- Paste Special
{
  const symbol = items().find((i) => i.class === "SCH_SYMBOL" && !i.power);
  const reference = (k) => /\(property "Reference" "([^"]*)"/.exec(saved(k))[1];
  const own = reference(symbol.kiid);
  select(symbol.kiid);
  const text = J(core.schClipboardCopy(A, ...AWAY)).text;
  const pasted = (mode) => reference(added(put(`paste, ${mode}`, text, mode), "SCH_SYMBOL")[0]);
  const [keep, unique, remove] = ["keep", "unique", "remove"].map(pasted);
  check("paste special: kept, new, and none", keep === own && unique !== own && /\d$/.test(unique) && /\?$/.test(remove), { own, keep, unique, remove });
}

// ---- Repeat Last Item
{
  const draw = (tool, [x, y], props) => {
    J(core.schDrawTool(A, tool));
    core.schDrawBegin(A, x, y, true, JSON.stringify(props));
    core.schDrawMotion(A, x, y, true);
    const r = J(core.schDrawClick(A, x, y, true, false));
    core.schDrawCancel(A);
    J(core.schDrawTool(A, ""));
    return share(`${tool} (made)`, r);
  };
  const first = added(draw("label", next(), { text: "ADDR7" }), "SCH_LABEL")[0];
  J(core.schSelectionSet(A, "[]"));
  check("after a label: repeat is offered on empty paper", offered("repeat"), offers());
  const once = share("repeat", run("repeat"));
  const second = added(once, "SCH_LABEL")[0];
  check("repeat: the next number, beside it", /"ADDR8"/.test(saved(second)) && JSON.stringify(pos(second)) !== JSON.stringify(pos(first)), saved(second));
  const twice = share("repeat again", run("repeat"));
  check("repeat again: the one after", /"ADDR9"/.test(saved(added(twice, "SCH_LABEL")[0])), kinds(twice));
  // A symbol follows the pointer, with a designator of its own
  const symbol = items().find((i) => i.class === "SCH_SYMBOL" && !i.power).kiid;
  select(symbol);
  const text = J(core.schClipboardCopy(A, ...AWAY)).text;
  put("a symbol", text);
  J(core.schSelectionSet(A, "[]"));
  const [x, y] = next();
  const asked = run("repeat", [x, y]);
  if (asked.follow) {
    const begun = run("repeatSymbol", [x, y]);
    core.schMoveTo(A, x, y, true);
    const placed = share("repeat a symbol", J(core.schMoveEnd(A)));
    check("repeat a symbol: one more, where the pointer was", begun.ok && added(placed, "SCH_SYMBOL").length === 1, { begun, kinds: kinds(placed) });
  } else check("repeat after a paste: what was drawn last", added(share("repeat after a paste", asked)).length >= 1, asked);
}

// ---- Rule areas
{
  const areas = () => items().filter((i) => i.class === "SCH_RULE_AREA").length;
  const [x, y] = next();
  const click = (dx, dy, double = false) => {
    core.schDrawMotion(A, x + dx * G, y + dy * G, true);
    return J(core.schDrawClick(A, x + dx * G, y + dy * G, true, double));
  };
  J(core.schDrawTool(A, "ruleArea"));
  const one = J(core.schDrawBegin(A, x, y, true, ""));
  check("rule area: the first click begins it", one.tool === "ruleArea" && one.drawing && !one.ops?.length, one);
  click(4, 0);
  click(4, 9);
  const back = J(core.schDrawUndoSegment(A));
  check("rule area: Backspace takes a corner back", back.undone && back.drawing, back);
  click(4, 4);
  const done = share("a rule area, by End", J(core.schDrawFinish(A)));
  const [area] = added(done);
  check("a rule area: one, the tool goes on", /^\(rule_area/.test(saved(area)) && areas() === 1 && done.tool === "ruleArea" && !done.drawing, { kinds: kinds(done), saved: saved(area) });
  // The line that closes it follows the line mode
  const corners = (kiid) => (saved(kiid).match(/\(xy /g) ?? []).length;
  check("a rule area at 90°: three clicks make a rectangle", J(core.schDrawConfigure(A, "{}")).lineMode === "90" && corners(area) === 4, saved(area));
  for (const [lineMode, n] of [["free", 3], ["45", 3]]) {
    J(core.schDrawConfigure(A, JSON.stringify({ lineMode })));
    J(core.schDrawBegin(A, x, y, true, ""));
    click(4, 0);
    click(4, 4);
    const other = share(`a rule area, ${lineMode}`, J(core.schDrawFinish(A)));
    check(`a rule area, ${lineMode}: three corners`, corners(added(other)[0]) === n, saved(added(other)[0]));
    share(`undo a rule area, ${lineMode}`, inverse(other));
  }
  J(core.schDrawConfigure(A, JSON.stringify({ lineMode: "90" })));
  J(core.schDrawBegin(A, x + 6 * G, y, true, ""));
  click(9, 0);
  click(9, 3);
  const closed = share("a rule area closed on its first corner", click(6, 0));
  check("a rule area closed on its first corner: the second one", areas() === 2, kinds(closed));
  J(core.schDrawBegin(A, x, y + 6 * G, true, ""));
  click(3, 6);
  const dropped = J(core.schDrawCancel(A));
  check("Esc drops a rule area, then the tool", dropped.tool === "ruleArea" && !dropped.drawing && J(core.schDrawCancel(A)).tool === "", dropped);
  converge("a dropped rule area");
  check("a dropped rule area: none more", areas() === 2);
  share("undo a rule area", inverse(closed));
  check("undo a rule area: gone", areas() === 1);
}

// ---- Sheet pins, one after another
{
  const [top, child] = J(core.schSheets(A)).map((s) => s.path);
  const sheet = items().find((i) => i.class === "SCH_SHEET").kiid;
  const names = () => [...saved(sheet).matchAll(/\(pin "([^"]*)"/g)].map((m) => m[1]);
  const had = names().length;
  core.schViewerShowSheet(view, child);
  put("two hierarchical labels in the sheet", ["CLK", "RST"].map((s, i) => `(hierarchical_label "${s}" (shape input) (at 20.32 ${20.32 + 5.08 * i} 0) (effects ${FONT} (justify left)) ${uuid()})`).join("\n"));
  core.schViewerShowSheet(view, top);
  select(sheet);
  check("two pins missing: offered", offered("placeSheetPin", "placeSheetPins"), offers());
  const [, sx, sy, , h] = /\(at ([\d.]+) ([\d.]+)\) \(size ([\d.]+) ([\d.]+)\)/.exec(saved(sheet)).map(Number);
  const edge = (f) => [sx * MM, (sy + h * f) * MM];
  J(core.schDrawTool(A, "sheetPin"));
  const begun = J(core.schDrawBegin(A, ...edge(0.3), true, JSON.stringify({ sheet })));
  check("sheet pin: the first follows the pointer", begun.placing && begun.tool === "sheetPin", begun);
  core.schDrawMotion(A, ...edge(0.3), true);
  const first = share("a sheet pin", J(core.schDrawClick(A, ...edge(0.3), true, false)));
  check("a sheet pin: placed, and the next is in hand", names().length === had + 1 && first.placing, { names: names(), first: first.tool });
  core.schDrawMotion(A, ...edge(0.7), true);
  const second = share("the last sheet pin", J(core.schDrawClick(A, ...edge(0.7), true, false)));
  check("the last sheet pin: placed, and the tool ends", ["CLK", "RST"].every((n) => names().includes(n)) && !second.placing && second.tool === "" && !!second.message, { names: names(), second: second.tool, message: second.message });
  J(core.schDrawTool(A, "sheetPin"));
  const none = J(core.schDrawBegin(A, ...edge(0.5), true, JSON.stringify({ sheet })));
  check("a sheet with all its pins: the tool says so and ends", !none.placing && !none.ops?.length && !!none.message, none);
  J(core.schDrawTool(A, ""));
  // A pin in hand, and its sheet goes
  core.schViewerShowSheet(view, child);
  put("one more label", `(hierarchical_label "HOLD" (shape input) (at 20.32 40.64 0) (effects ${FONT} (justify left)) ${uuid()})`);
  core.schViewerShowSheet(view, top);
  J(core.schDrawTool(A, "sheetPin"));
  J(core.schDrawBegin(A, ...edge(0.5), true, JSON.stringify({ sheet })));
  core.schDrawMotion(A, ...edge(0.5), true);
  const esc = J(core.schDrawCancel(A));
  check("Esc drops the pin in hand and ends the tool", esc.tool === "" && !esc.placing, esc);
  converge("a pin that was dropped");
}

// ---- Unfold a bus; the nets' patterns
{
  const [x, y] = next();
  const mm = (v) => v / MM;
  const made = put("a bus", `(bus (pts (xy ${mm(x)} ${mm(y)}) (xy ${mm(x)} ${mm(y) + 25.4})) (stroke (width 0) (type default)) ${uuid()})\n${label("DATA[0..2]", mm(x), mm(y), 90)}`);
  const bus = made.ops.find((o) => o.kind === "add" && o.type === "SCH_LINE").kiid;
  select(bus);
  const { unfold } = offers();
  check("a bus: its members can be unfolded", unfold?.map((m) => m.label).join() === "DATA0,DATA1,DATA2" && unfold.every((m) => m.net), unfold);
  const { patterns } = run("netPatterns");
  check("a bus: one pattern for its nets", patterns?.length === 1 && /DATA\*$/.test(patterns[0]), patterns);
  const [bx, by] = saved(bus).match(/\(xy ([\d.]+) ([\d.]+)\)/).slice(1).map((v) => Number(v) * MM);
  const at = (dx, dy) => [bx + dx * G, by + dy * G];
  const begin = () => {
    J(core.schDrawTool(A, "wire"));
    return J(core.schDrawBegin(A, ...at(0, 4), true, JSON.stringify({ unfold: { bus, net: unfold[1].net } })));
  };
  const begun = begin();
  check("unfold: the member's label is in hand", begun.ok && begun.unfolding && begun.drawing, begun);
  const step = (dx, dy, double = false) => {
    core.schDrawMotion(A, ...at(dx, dy), true);
    return J(core.schDrawClick(A, ...at(dx, dy), true, double));
  };
  const turned = J(core.schDrawTransform(A, true, true));
  check("unfold: R turns the label", turned.ok && turned.unfolding, turned);
  for (let i = 0; i < 3; i++) J(core.schDrawTransform(A, true, true));
  const placed = step(3, 5);
  check("unfold: the first click places the label, and the wire goes on", !placed.unfolding && placed.drawing && !placed.ops?.length, placed);
  step(6, 5);
  const done = share("unfold a bus member", J(core.schDrawFinish(A)));
  const types = done.ops.filter((o) => o.kind === "add").map((o) => o.type);
  check("unfold: an entry, a label, and a wire; the tool ends", types.includes("SCH_LABEL") && types.includes("SCH_LINE") && types.some((t) => /ENTRY/.test(t)) && done.tool === "", { types, tool: done.tool });
  check("unfold: the label is the member's", /\(label "DATA1"/.test(saved(added(done, "SCH_LABEL")[0])), saved(added(done, "SCH_LABEL")[0]));
  select(added(done, "SCH_LINE")[0]);
  check("the member's wire: its net", offered("assignNetClass") && /DATA1$/.test(run("netPatterns").patterns?.join() ?? ""), run("netPatterns"));
  share("undo the unfolded member", inverse(done));
  const n = items().length;
  begin();
  const esc = J(core.schDrawCancel(A));
  check("Esc while unfolding: the tool ends, nothing is left", esc.tool === "" && !esc.unfolding && items().length === n, esc);
  converge("Esc while unfolding");
  const bare = put("a wire without a label", wire(20, 20, 30.16, 20));
  select(added(bare, "SCH_LINE")[0]);
  const refused = run("netPatterns");
  check("a net without a label: says so", !refused.patterns && /label/.test(refused.message ?? ""), refused);
}

// ---- The lasso
{
  const made = put("three texts", [0, 1, 2].map((i) => text(`LASSO${i}`, 20 + 15.24 * i, 20)).join("\n"));
  const texts = added(made, "SCH_TEXT").sort((a, b) => pos(a)[0] - pos(b)[0]);
  const boxes = texts.map((k) => { select(k); return J(core.schSelectionGet(A)).boxes[0]; });
  J(core.schSelectionSet(A, "[]"));
  const [x, y, w, h] = boxes[1];
  const m = 0.4 * G;
  // Around the middle one, with a dent; turned one way it takes what is inside, the other way what it touches
  const around = [x - m, y - m, x + w / 2, y - 2 * m, x + w + m, y - m, x + w + m, y + h + m, x - m, y + h + m];
  const reversed = (p) => p.reduce((out, v, i) => (i % 2 ? out : [[v, p[i + 1]], ...out]), []).flat();
  const lasso = (points) => {
    J(core.schSelectionSet(A, "[]"));
    const start = J(core.schSelectionDragStart(A, points[0], points[1], 0));
    if (start.action !== "area") return start;
    J(core.schSelectionLasso(A, JSON.stringify(points.slice(0, 6)), false));
    return J(core.schSelectionLasso(A, JSON.stringify(points), true));
  };
  const inside = [lasso(around), lasso(reversed(around))].map((r) => r.selection?.join());
  check("lasso: what it goes around, either way", inside.every((s) => s === texts[1]), { inside, texts });
  const through = [x + w / 2, y - m, x + w + m, y - m, x + w + m, y + h + m, x + w / 2, y + h + m];
  const half = [lasso(through), lasso(reversed(through))].map((r) => r.selection?.length);
  check("lasso through an item: clockwise leaves it, counterclockwise takes it", half.join() === "0,1", half);
  check("lasso: a line takes nothing", lasso([x - m, y - m, x + w, y + h]).selection.length === 0);
  check("lasso: nothing to undo", !J(core.schSelectionGet(A)).ops?.length);
}

// ---- Where items lead
{
  const [root0, child] = J(core.schSheets(A));
  const made = put("texts with links", [
    text("See https://example.com/a?b=1, or not", 20, 20),
    `(text "page" (exclude_from_sim no) (at 20 30 0) (effects ${FONT} (justify left bottom) (href "#${child.page}")) ${uuid()})`,
    `(text "gone" (exclude_from_sim no) (at 20 40 0) (effects ${FONT} (justify left bottom) (href "#99")) ${uuid()})`,
    `(text "script" (exclude_from_sim no) (at 20 50 0) (effects ${FONT} (justify left bottom) (href "javascript:alert(1)")) ${uuid()})`,
  ].join("\n"));
  const linksOf = (s) => {
    select(added(made, "SCH_TEXT").find((k) => saved(k).includes(s)));
    return offers().links;
  };
  const [web] = linksOf("example.com");
  check("a web address in a text: a link", web?.url === "https://example.com/a?b=1" && linksOf("example.com").length === 1, web);
  const [page] = linksOf('"page"');
  check("a page: the sheet's path", page?.page === child.path && page.page !== root0.path, page);
  check("a page that isn't there: says so", !linksOf('"gone"')[0]?.page && /99/.test(linksOf('"gone"')[0]?.message ?? ""), linksOf('"gone"'));
  check("anything but a web address isn't opened", !linksOf('"script"')[0]?.url && !!linksOf('"script"')[0]?.message, linksOf('"script"'));
  const symbol = items().find((i) => i.class === "SCH_SYMBOL" && !i.power).kiid;
  const sheetOf = (value) => {
    const r = J(core.schEditSetField(A, symbol, JSON.stringify({ name: "Datasheet", text: value })));
    share(`datasheet ${value || "none"}`, r);
    select(symbol);
    return [offers().datasheet, run("datasheet")];
  };
  const [has1, open] = sheetOf("https://example.com/part.pdf");
  check("a datasheet: offered, and its address", has1 && open.link?.url === "https://example.com/part.pdf" && !open.ops.length, open);
  const [has0, none] = sheetOf("");
  check("no datasheet: not offered, and says so", !has0 && !none.link?.url && !!none.link?.message, none);
  J(core.schSelectionSet(A, "[]"));
  const under = run("datasheet", pos(symbol));
  check("the symbol under the pointer: its datasheet, and nothing selected after", !!under.link && under.selection.length === 0, under);
  check("a file that isn't embedded: none", run("linkFile").file === null, run("linkFile"));
}

// ---- What is refused
{
  check("an unknown command is refused", !run("frobnicate").ok);
  J(core.schSelectionSet(A, "[]"));
  const r = run("justifyLeft");
  check("nothing selected or under the pointer: nothing happens", !r.ops?.length, r);
  converge("nothing happened");
}

// Increment Annotations From: every sheet's references (each instance of a reused sheet has its own), or one sheet's
{
  const refs = (h = B) => Object.entries(J(save(h))).filter(([name]) => name.endsWith(".kicad_sch")).flatMap(([, text]) => [...text.matchAll(/\(reference "([A-Z]+)(\d+)"\)/g)].map((m) => [m[1], +m[2]]));
  const increment = (q) => J(core.schIncrementAnnotations(A, JSON.stringify(q)));
  const before = refs(), same = save(A);
  const all = [...new Set(before.filter(([p]) => p === "R").map(([, n]) => n))].sort((a, b) => a - b);
  const from = all[Math.floor(all.length / 2)], up = all.filter((n) => n >= from);
  const counted = increment({ from: `R${from}`, by: 3, count: true });
  check("increment: counted first, and nothing is changed", counted.ok && !counted.ops.length && counted.changed.length === up.length && counted.changed[0].join() === `R${from},R${from + 3}` && !counted.taken.length && save(A) === same, counted);
  const r = share("increment", increment({ from: `R${from}`, by: 3 }));
  const wanted = before.map(([p, n]) => `${p}${p === "R" && n >= from ? n + 3 : n}`);
  check("increment: the number and those above it, on every sheet", refs().map((x) => x.join("")).join() === wanted.join(), { from });
  const back = increment({ from: `R${from + 3}`, by: -3, count: true });
  check("increment: down again would be as it was", back.ok && back.changed.at(-1)[1] === `R${up.at(-1)}` && !back.taken.length, back);
  const down = increment({ from: `R${from + 3}`, by: -4, count: true });
  check("increment: a number that stays is told", down.taken.join() === (all.includes(from - 1) ? `R${from - 1}` : ""), down.taken);
  share("increment, undone", inverse(r));
  check("increment, undone: the references are as they were", refs().join() === before.join());
  const here = increment({ from: `R${all[0]}`, by: 1, scope: "sheet", count: true });
  check("increment: one sheet's only", here.ok && here.changed.length < all.length, { here: here.changed?.length, all: all.length });
  for (const [what, q, why] of [
    ["no number", { from: "R" }, /such as R5/],
    ["R?", { from: "R?" }, /such as R5/],
    ["nothing", { from: "" }, /such as R5/],
    ["below 1", { from: `R${all[0]}`, by: -all[0] }, /below 1/],
  ]) {
    const no = increment(q);
    check(`increment: ${what} is refused`, !no.ok && why.test(no.error ?? ""), no);
  }
  const none = increment({ from: "R99999", by: 1 });
  check("increment: no such number changes nothing", none.ok && !none.changed.length && !none.ops.length, none);
}

// A sheet deleted after ERC: the markers about it go with it (they hold pointers to it), the others stay
{
  const sheet = J(core.schSheets(A)).filter((s) => s.depth === 1).at(-1)?.path;
  if (sheet) {
    const C = core.schLoad(files, root);
    const about = (r) => r.violations.filter((v) => v.sheet.startsWith(sheet) || v.items.some((i) => i.sheet?.startsWith(sheet))).length;
    const run = J(core.schErcRun(C, "{}"));
    const gone = apply(C, [{ kind: "remove", kiid: sheet.split("/").at(-1) }]);
    const left = J(core.schErcReport(C));
    check(`a sheet deleted after ERC: its ${about(run)} violations go, others stay`, run.ok && gone.ok && about(run) > 0 && !about(left) && left.violations.length > 0, { all: run.violations?.length, left: left.violations?.length });
    for (let i = 0; i < 4; i++) core.schFree(core.schLoad(files, root));
    check("a sheet deleted after ERC: the report is the same later, and ERC runs again", J(core.schErcReport(C)).violations.length === left.violations.length && J(core.schErcRun(C, "{}")).ok);
    core.schFree(C);
  }
}

// A sheet's ERC markers for its other instances aren't drawn: they forget a canvas that goes all the same
{
  const C = core.schLoad(files, root);
  const run = J(core.schErcRun(C, "{}"));
  let ok = run.ok;
  try {
    for (let i = 0; i < 4; i++) {
      const canvas = core.schViewerCreate(C, 1200, 900);
      for (const s of J(core.schSheets(C))) core.schViewerShowSheet(canvas, s.path);
      core.viewerFree(canvas);
      core.schFree(core.schLoad(files, root));
      ok &&= J(core.schErcRun(C, "{}")).violations.length === run.violations.length;
    }
  } catch (e) {
    ok = false;
    console.error(e.stack ?? e);
  }
  check("ERC after its canvas has closed", ok, { violations: run.violations?.length });
  if (ok) core.schFree(C);
}

// Two people draw at the same moment, so nobody's clean-up saw both wires: whoever opens the save has them both too
{
  const id = (n) => `00000000-0000-4000-8000-00000000000${n}`;
  const enc = new TextEncoder();
  const sheet = (...wires) => ({
    "a.kicad_pro": enc.encode("{}"),
    "a.kicad_sch": enc.encode(`(kicad_sch (version 20250114) (generator "eeschema") (generator_version "9.0") (uuid "11111111-0000-4000-8000-000000000000") (paper "A4") (lib_symbols)
      ${wires.map(([n, from, to]) => `(wire (pts (xy ${from} 50.8) (xy ${to} 50.8)) (stroke (width 0) (type default)) (uuid "${id(n)}"))`).join(" ")} (sheet_instances (path "/" (page "1"))))`),
  });
  const load = (texts) => core.schLoad(texts, "a.kicad_sch");
  const text = (h) => J(save(h))["a.kicad_sch"];
  const wires = (h) => [1, 2].filter((n) => has(h, id(n))).join();
  for (const [name, one, other] of [["the same wire", [1, 25.4, 50.8], [2, 25.4, 50.8]], ["overlapping wires", [1, 25.4, 50.8], [2, 38.1, 63.5]], ["wires end to end", [1, 25.4, 50.8], [2, 50.8, 76.2]]]) {
    const drawn = [one, other].map((w) => {
      const h = load(sheet(w)), s = J(core.schCollabStateOf(h, id(w[0])));
      core.schFree(h);
      return { kind: "add", kiid: id(w[0]), parent: s.parent, state: s.state };
    });
    const live = load(sheet());
    for (const op of drawn) apply(live, [op]);
    const later = load(Object.fromEntries(Object.entries(J(save(live))).map(([path, text]) => [path, enc.encode(text)])));
    check(`${name}, drawn by two at once: opened later as it is`, wires(live) === "1,2" && wires(later) === "1,2" && text(later) === text(live), [wires(live), wires(later)]);
    const removed = apply(later, [{ kind: "remove", kiid: id(2) }]);
    check(`${name}: an edit of the second still works there`, removed.ok && wires(later) === "1", removed);
    // (A file from another KiCad is tidied up, as KiCad does)
    const older = load(sheet(one, other));
    check(`${name} in an older file: joined`, wires(older).length === 1, wires(older));
    for (const h of [live, later, older]) core.schFree(h);
  }
}

loadsAgain("everything it made");
check("everything it made: changed the sheet", save(A) !== original);

const failed = checks.filter((c) => !c.ok);
console.error(`${checks.length - failed.length}/${checks.length} checks passed`);
console.log(JSON.stringify({ checks }));
process.exit(failed.length ? 1 : 0);
