// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of the Footprint Fields Table (core-harness/src/board_fields_table.cpp, on fields_table.cpp, which the
// schematic's table shares) under Node, on a project's board. Two copies: every edit on "a" is applied to "b", and both
// saves must match after each; undoing an edit must give the board back as it was.
//
//   [OUT=report.json] node board-fields-smoke.mjs <kicad-web-core.mjs> <project dir> <board.kicad_pcb>
// The board's project has two instances of one sheet (KiCad's complex_hierarchy demo).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const [modulePath, dir, name] = process.argv.slice(2);
const { default: create } = await import(pathToFileURL(modulePath).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad";
for (const d of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(d);
  core.FS.writeFile(`${d}/kicad_advanced`, `MaximumThreads=8\n`);
  core.FS.writeFile(`${d}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${d}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
core.init("{}");

const J = JSON.parse;
const bytes = (file) => new Uint8Array(readFileSync(join(dir, file)));
const pro = bytes(name.replace(/pcb$/, "pro"));
// (without teardrops, which KiCad makes anew after every edit: the edits here are of parts alone)
const plain = readFileSync(join(dir, name), "utf8").replaceAll("\r\n", "\n")
  .replace(/\n\t\(zone\n[^]*?\n\t\)(?=\n)/g, (zone) => (zone.includes("(teardrop") ? "" : zone))
  .replace(/(\(teardrops[^]*?\(enabled )yes\)/g, "$1no)");
const first = core.loadBoard(new TextEncoder().encode(plain), pro);
// (from one save: what the file leaves out gets the same IDs in both)
const saved = new Uint8Array(core.collabSave(first));
const A = core.loadBoard(saved, pro), B = core.loadBoard(saved, pro);
const sha = (h) => createHash("sha256").update(core.collabSave(h)).digest("hex").slice(0, 16);

const checks = [];
const check = (what, ok, extra) => {
  checks.push({ name: what, ok: !!ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : " " + JSON.stringify(extra ?? {}).slice(0, 700)}`);
};

const start = sha(A);
check("both copies start the same", start === sha(B));

const open = (request = {}) => J(core.boardFieldsTableOpen(A, JSON.stringify(request)));
const view = () => J(core.boardFieldsTableView(A));
const act = (...actions) => J(core.boardFieldsTableDo(A, JSON.stringify({ do: actions })));
const col = (t, field) => t.columns.findIndex((c) => c.name === field);
const cell = (t, row, field) => row.cells[col(t, field)];
/** The row of the parts @a ref names, or that has them among others. */
const rowOf = (t, ref) => t.rows.find((r) => cell(t, r, "Reference").split(/,\s*/).includes(ref));
const to = (ops) => JSON.stringify(ops.map((o) => (o.kind === "remove" ? { kind: "remove", kiid: o.kiid } : { kind: o.kind, kiid: o.kiid, state: o.after, props: o.props, complete: o.complete })));
const back = (ops) =>
  JSON.stringify([...ops].reverse().map((o) => (o.kind === "add" ? { kind: "remove", kiid: o.kiid } : { kind: o.kind === "remove" ? "add" : "modify", kiid: o.kiid, state: o.before })));
/** Apply the table's edits: the other copy gets them too. */
function apply(what) {
  const r = J(core.boardFieldsTableApply(A));
  const there = r.ok && r.ops.length ? J(core.collabApply(B, to(r.ops), false)) : { ok: r.ok };
  check(`${what}: the other copy gets the same board`, there.ok && sha(A) === sha(B), { r: { ...r, ops: r.ops?.length }, there });
  return r;
}
function undo(what, r) {
  for (const h of [A, B]) J(core.collabApply(h, back(r.ops), false));
  check(`${what}: undo gives the board back`, sha(A) === start && sha(B) === start);
}
const items = J(core.listItems(A, "FOOTPRINT", 0));
const kiid = (ref) => items.find((i) => i.ref === ref).kiid;
const propsOf = (h, part) => Object.fromEntries(J(core.boardItemProperties(h, JSON.stringify([part]))).properties.map((p) => [p.name, p.value]));


// ---- What is in it
{
  const t = open();
  check("every footprint is in it", t.ok && t.symbols === items.length, { ok: t.ok, error: t.error, symbols: t.symbols, items: items.length });
  check("KiCad's view for editing: parts that are the same are one row", t.rows.some((r) => r.state === "group") && t.rows.length < items.length, { settings: t.settings, rows: t.rows.length });
  const labels = t.columns.map((c) => c.kind);
  check("the mandatory fields come first", ["reference", "value", "footprint", "datasheet", "description"].every((k) => labels.includes(k)), labels);
  const fp = t.columns.find((c) => c.kind === "footprint");
  check("a footprint can't be changed here", fp.readOnly === true, fp);
  const flat = act({ groupSymbols: false });
  check("ungrouped: a row for each", flat.ok && flat.rows.length === items.length, flat.rows?.length);
  const filtered = act({ filter: "C1" }, { filterScope: "reference" });
  check("filtered by reference", filtered.rows.length > 0 && filtered.rows.every((r) => /c1/i.test(cell(filtered, r, "Reference"))), filtered.rows.length);
  act({ filter: "" });
}

// ---- Edits
{
  const before = propsOf(A, kiid("C101"));
  let t = act({ set: { keys: rowOf(view(), "C101").keys, field: "Value", value: "99uF" } });
  t = act({ set: { keys: rowOf(t, "C102").keys, field: "${DNP}", value: "1" } });
  check("the edits wait in the table", t.ok && t.edited && sha(A) === start && cell(t, rowOf(t, "C101"), "Value") === "99uF", { ok: t.ok, error: t.error });

  // (somebody else moves on meanwhile: another part gets another value, and one goes)
  const others = J(core.editSetProps(B, kiid("C104"), JSON.stringify({ Value: "1nF" })));
  const went = J(core.editDelete(B, JSON.stringify([kiid("R305")])));
  for (const r of [others, went]) J(core.collabApply(A, to(r.ops), false));
  t = view();
  check("it follows other people's edits, and keeps its own", t.edited && cell(t, rowOf(t, "C104"), "Value") === "1nF" && !rowOf(t, "R305") && t.symbols === items.length - 1 && cell(t, rowOf(t, "C101"), "Value") === "99uF", {
    c104: rowOf(t, "C104")?.cells, gone: !rowOf(t, "R305"), symbols: t.symbols,
  });
  for (const h of [A, B]) for (const r of [went, others]) J(core.collabApply(h, back(r.ops), false));
  // (a part that is replaced by what somebody else made of it)
  const whole = J(core.editSetProps(B, kiid("C101"), JSON.stringify({ Orientation: 90 })));
  J(core.collabApply(A, to(whole.ops), false));
  t = view();
  check("what waits for a part stays when somebody turns the part", cell(t, rowOf(t, "C101"), "Value") === "99uF" && t.symbols === items.length, { row: rowOf(t, "C101")?.cells, symbols: t.symbols });
  for (const h of [A, B]) J(core.collabApply(h, back(whole.ops), false));
  t = view();
  check("undone by them, it has them back", sha(A) === start && t.symbols === items.length && !!rowOf(t, "R305"), { symbols: t.symbols });

  const r = apply("an edit of two parts");
  const after = propsOf(A, kiid("C101"));
  check("one edit, of the parts that changed", r.changed && r.ops.length === 2 && after.Value === "99uF" && propsOf(A, kiid("C102"))["Do not Populate"] === true, { ops: r.ops.map((o) => [o.kiid, o.props]), after });
  check("nothing waits any more", view().edited === false);
  const none = apply("applied again");
  check("nothing more to apply", none.changed === false && none.ops.length === 0);
  undo("an edit of two parts", r);
  check("the part is as it was", JSON.stringify(propsOf(A, kiid("C101"))) === JSON.stringify(before));
}

// ---- A field of one's own: every part has it, and it travels by itself
{
  let t = act({ addField: "MPN" });
  t = act({ set: { keys: rowOf(t, "C101").keys, field: "MPN", value: "ABC-123" } });
  // (C101 is moved, turned and flipped by somebody else at the same moment)
  const c101 = kiid("C101");
  const at = propsOf(B, c101);
  const moved = J(core.editSetProps(B, c101, JSON.stringify({ "Position X": at["Position X"] + 5000000, Orientation: 45, Layer: 2 })));
  const r = J(core.boardFieldsTableApply(A));
  check("a new field: every part has it", r.ok && r.ops.length === items.length && propsOf(A, c101).MPN === "ABC-123" && propsOf(A, kiid("R305")).MPN === "", { ok: r.ok, error: r.error, n: r.ops?.length });
  check("the change says it is the field alone", r.ops.every((o) => o.complete && o.props.join() === "MPN"), r.ops.find((o) => !o.complete || o.props.join() !== "MPN")?.props);
  const only = (ops) => JSON.stringify(ops.map((o) => ({ kind: o.complete ? "props" : "modify", kiid: o.kiid, state: o.after, props: o.props })));
  const undone = (ops) => JSON.stringify(ops.map((o) => ({ kind: o.complete ? "props" : "modify", kiid: o.kiid, state: o.before, props: o.props })));
  check("a move, a turn and a flip say what they are, too", moved.ok && moved.ops.length === 1, moved);
  J(core.collabApply(A, to(moved.ops), false));
  // (what "a" has is replaced by the state before the field: the server's order has the move first, so the field again)
  J(core.collabApply(A, only(r.ops), false));
  J(core.collabApply(B, only(r.ops), false));
  const there = propsOf(B, c101);
  check("a part moved meanwhile stays where it was put, and has the field", there.MPN === "ABC-123" && there["Position X"] === at["Position X"] + 5000000 && there.Layer === 2, there);
  check("both copies are the same", sha(A) === sha(B));
  for (const h of [A, B]) J(core.collabApply(h, undone(r.ops), false));
  check("the field taken back: gone, and the move stays", !("MPN" in propsOf(B, c101)) && propsOf(B, c101).Layer === 2 && sha(A) === sha(B));
  for (const h of [A, B]) J(core.collabApply(h, back(moved.ops), false));
  check("and the move taken back", sha(A) === start && sha(B) === start);
}

// ---- A whole group at once, and refusals
{
  let t = act({ groupSymbols: true });
  const group = t.rows.find((r) => r.state === "group");
  const n = group.keys.length;
  t = act({ expand: { keys: group.keys } });
  check("a group opens", t.rows.some((r) => r.state === "groupExpanded") && t.rows.filter((r) => r.state === "child").length === n, { n });
  t = act({ expand: { keys: group.keys } });
  check("and closes", !t.rows.some((r) => r.state === "child"));
  act({ set: { keys: group.keys, field: "Value", value: "group" } });
  const r = apply("a group's value");
  check("each of the group has it", r.ops.length === n, r.ops.map((o) => [o.kiid, o.props]));
  undo("a group's value", r);
  const ref = act({ removeField: "Value" });
  check("KiCad's fields can't be removed", !ref.ok && /mandatory/.test(ref.error), ref);
  const fp = act({ set: { keys: view().rows[0].keys, field: "Footprint", value: "x:y" } });
  check("nor a footprint exchanged", !fp.ok && /read-only/.test(fp.error), fp);
}

// ---- Scopes
{
  const all = open({ scope: "all" }).rows.length;
  act({ groupSymbols: false });
  const two = act({ scope: { scope: "selection", items: [kiid("C101"), kiid("R305")] } });
  check("the selection alone", two.rows.map((r) => cell(two, r, "Reference")).sort().join() === "C101,R305", two.rows.length);
  // (a footprint's path: its sheet's, without the root, and its symbol's)
  const text = new TextDecoder().decode(saved);
  const paths = [...text.matchAll(/\(footprint "[^]*?\n\t\t\(path "([^"]+)"\)/g)].map((m) => m[1].split("/").slice(1, -1).join("/"));
  const sheets = [...new Set(paths)].filter(Boolean);
  const count = (p) => paths.filter((x) => x === p).length;
  const root = "00000000-0000-0000-0000-000000000001";
  const one = act({ scope: { scope: "sheet", path: `/${root}/${sheets[0]}` } });
  const main = act({ scope: { scope: "sheet", path: `/${root}` } });
  const down = act({ scope: { scope: "sheetRecursive", path: `/${root}` } });
  check("a sheet's own parts", sheets.length === 2 && one.rows.length === count(sheets[0]) && main.rows.length === count(""), { sheets, one: one.rows.length, main: main.rows.length, all, counts: [count(sheets[0]), count("")] });
  check("and those of the sheets in it", down.rows.length === items.length, { down: down.rows.length, items: items.length });
  act({ scope: { scope: "all" } });
}

// ---- Design variants
{
  const variant = (r) => J(core.boardVariantEdit(A, JSON.stringify(r)));
  const add = variant({ action: "add", name: "Lite" });
  J(core.collabApply(B, to(add.ops), false));
  core.boardSetCurrentVariant(A, "Lite");
  let t = view();
  t = act({ set: { keys: rowOf(t, "C101").keys, field: "Value", value: "1uF" } }, { set: { keys: rowOf(t, "C101").keys, field: "${DNP}", value: "1" } });
  const r = apply("an edit in a variant");
  check("it goes into the variant", r.ops.length === 1 && r.ops[0].props.join() === "Variant: Lite" && propsOf(A, kiid("C101")).Value === "1uF", r.ops[0]?.props);
  core.boardSetCurrentVariant(A, "");
  t = view();
  check("the default keeps its own, and the table shows it", cell(t, rowOf(t, "C101"), "Value") !== "1uF" && cell(t, rowOf(t, "C101"), "${DNP}") === "0", rowOf(t, "C101")?.cells);
  for (const h of [A, B]) for (const ops of [r.ops, add.ops]) J(core.collabApply(h, back(ops), false));
  check("variants undone", sha(A) === start && sha(B) === start);
}

// ---- The bill of materials, and the presets
{
  const presets = J(core.boardBomPresets(A));
  check("KiCad's presets are offered", presets.ok && presets.bom.filter((p) => p.builtIn).length >= 4 && presets.formats.some((f) => f.name === "CSV" && f.builtIn), presets.bom?.map((p) => p.name));
  const t = act({ preset: "Grouped By Value" });
  const text = J(core.boardFieldsTableExport(A, JSON.stringify(presets.formats.find((f) => f.name === "CSV")))).text;
  check("the BOM is the table", t.ok && text.trim().split("\n").length === t.rows.length + 1 && text.startsWith('"Reference"'), { ok: t.ok, error: t.error, text: text.slice(0, 200), rows: t.rows?.length });

  const save = (h, changes) => J(core.boardProjectPieceSet(h, JSON.stringify({ kiid: "board-bom-presets", changes })));
  const mine = { ...t.settings, name: "Buying" };
  const r = save(A, { "/bom/Buying": mine });
  const there = r.ok && J(core.collabApply(B, to(r.ops), false));
  const names = (h) => J(core.boardBomPresets(h)).bom.filter((p) => !p.builtIn).map((p) => p.name).join();
  check("a preset of the board, for everyone", r.ok && r.ops.length === 1 && there.ok && names(A) === "Buying" && names(B) === "Buying", { r, there, a: names(A), b: names(B) });
  const taken = save(A, { "/bom/Grouped By Value": mine });
  check("KiCad's names are taken", !taken.ok && /built-in/.test(taken.error), taken);
  check("the project file keeps it", Buffer.from(J(core.collabStateOf(A, "project-file")).state, "base64").toString().includes('"name": "Buying"'));
  const also = save(B, { "/formats/Tabs": { ...presets.formats.find((f) => f.name === "TSV"), name: "Tabs" } });
  J(core.collabApply(A, to(also.ops), false));
  const gone = save(A, { "/bom/Buying": null });
  J(core.collabApply(B, to(gone.ops), false));
  const formats = (h) => J(core.boardBomPresets(h)).formats.filter((p) => !p.builtIn).map((p) => p.name).join();
  check("one deleted, the other stays", names(A) === "" && names(B) === "" && formats(A) === "Tabs" && formats(B) === "Tabs", { a: names(A), formats: formats(A), also, gone: gone.ops?.map((o) => o.props) });
}

// ---- The board goes, and the table with it
{
  open();
  core.boardFieldsTableClose(A);
  check("closed", !view().ok);
  open();
  core.freeBoard(A);
  check("the board is closed with its table open", !view().ok);
}

const ok = checks.every((x) => x.ok);
console.error(`${checks.filter((x) => x.ok).length} of ${checks.length} checks passed`);
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify({ ok, checks }, null, 1));
process.exit(ok ? 0 : 1);
