// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of the schematic's menu commands (core-harness/src/sch_commands.cpp) under Node: align, justify, change
// a text's type, lock, numbers, table rows and columns, select a connection, break and slice wires, Paste Special, text
// for the clipboard, and repeat. Each edit goes through a server copy; the copies must save the same files after every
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

// ---- What is refused
{
  check("an unknown command is refused", !run("frobnicate").ok);
  J(core.schSelectionSet(A, "[]"));
  const r = run("justifyLeft");
  check("nothing selected or under the pointer: nothing happens", !r.ops?.length, r);
  converge("nothing happened");
}

loadsAgain("everything it made");
check("everything it made: changed the sheet", save(A) !== original);

const failed = checks.filter((c) => !c.ok);
console.error(`${checks.length - failed.length}/${checks.length} checks passed`);
console.log(JSON.stringify({ checks }));
process.exit(failed.length ? 1 : 0);
