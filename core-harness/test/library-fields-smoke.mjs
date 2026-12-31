// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of the fields tables of a symbol library and a footprint library (core-harness/src/lib_fields_table.h, on
// fields_table.cpp, which a schematic's and a board's tables share) under Node. Two copies of each library: every edit on
// "a" is applied to "b", and both saves must match after each; undoing an edit must give the library back as it was.
//
//   [OUT=report.json] node library-fields-smoke.mjs <kicad-web-core.mjs> <library.kicad_sym> <library.pretty>
// The symbol library is KiCad's pic_programmer demo's (R, C, D, LED, GND, ...), the footprint library any of a few footprints.

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const [modulePath, symFile, prettyDir] = process.argv.slice(2);
if (!prettyDir) {
  console.error("usage: node library-fields-smoke.mjs <kicad-web-core.mjs> <library.kicad_sym> <library.pretty>");
  process.exit(2);
}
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
const checks = [];
const check = (what, ok, extra) => {
  checks.push({ name: what, ok: !!ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : " " + JSON.stringify(extra ?? {}).slice(0, 700)}`);
};
const to = (ops) => JSON.stringify(ops.map((o) => (o.kind === "remove" ? { kind: "remove", kiid: o.kiid } : { kind: o.kind, kiid: o.kiid, parent: o.parent, state: o.after, files: o.files, props: o.props, complete: o.complete })));
const back = (ops) =>
  JSON.stringify([...ops].reverse().map((o) => (o.kind === "add" ? { kind: "remove", kiid: o.kiid } : { kind: o.kind === "remove" ? "add" : "modify", kiid: o.kiid, parent: o.parent, state: o.before, files: o.files })));

/** One kind of library: two copies of it, and the table of the first. */
function library(kind, files) {
  const sym = kind === "symbol";
  const p = sym ? "symLib" : "fpLib";
  const first = core[`${p}Load`](JSON.stringify({ files }));
  if (!first) throw new Error(core[`${p}Error`]());
  const save = core[`${p}Save`](first);
  const A = core[`${p}Load`](save), B = core[`${p}Load`](save);
  const sha = (h) => createHash("sha256").update(core[`${p}Save`](h)).digest("hex").slice(0, 16);
  const list = (h) => J(core[sym ? "symLibSymbols" : "fpLibFootprints"](h));
  const NAME = sym ? "${SYMBOL_NAME}" : "${FOOTPRINT_NAME}";
  const table = {
    open: (request = {}) => J(core.libFieldsTableOpen(kind, A, JSON.stringify(request))),
    view: () => J(core.libFieldsTableView(kind, A)),
    act: (...actions) => J(core.libFieldsTableDo(kind, A, JSON.stringify({ do: actions }))),
  };
  const col = (t, field) => t.columns.findIndex((c) => c.name === field);
  const cell = (t, row, field) => row.cells[col(t, field)];
  const rowOf = (t, name) => t.rows.find((r) => cell(t, r, NAME) === name);
  return {
    A, B, sha, list, NAME, ...table, col, cell, rowOf,
    kiid: (name) => list(A).find((s) => s.name === name)?.kiid,
    set: (name, field, value) => {
      const t = table.view();
      return table.act({ set: { keys: rowOf(t, name).keys, field, value } });
    },
    /** Apply the table's edits: the other copy gets them too. */
    apply(what) {
      const r = J(core.libFieldsTableApply(kind, A));
      const there = r.ok && r.ops.length ? J(core[`${p}Apply`](B, to(r.ops), false)) : { ok: r.ok };
      check(`${what}: the other copy gets the same library`, there.ok && sha(A) === sha(B), { r: { ...r, ops: r.ops?.length }, there });
      return r;
    },
    undo(what, r, start) {
      const did = [A, B].map((h) => J(core[`${p}Apply`](h, back(r.ops), false)));
      check(`${what}: undo gives the library back`, sha(A) === start && sha(B) === start, did);
    },
    /** A person's edit of whole parts in one copy, and the other gets it. */
    edit(h, request) {
      const r = J(core[`${p}Edit`](h, JSON.stringify(request)));
      if (r.ok) J(core[`${p}Apply`](h === A ? B : A, to(r.ops), false));
      return r;
    },
    /** What someone else did to a part's fields, by a table of their own. */
    other(name, field, value) {
      const t = J(core.libFieldsTableOpen(kind, B, "{}"));
      J(core.libFieldsTableDo(kind, B, JSON.stringify({ do: [{ set: { keys: rowOf(t, name).keys, field, value } }] })));
      const r = J(core.libFieldsTableApply(kind, B));
      core.libFieldsTableClose(kind, B);
      J(core[`${p}Apply`](A, to(r.ops), false));
      return r;
    },
  };
}

// ---- A symbol library
{
  const L = library("symbol", { "demo.kicad_sym": readFileSync(symFile, "utf8").replaceAll("\r\n", "\n") });
  const { A, B, NAME, sha, rowOf, cell, col } = L;
  const names = L.list(A).map((s) => s.name);
  const start = sha(A);

  let t = L.open();
  check("symbols: every symbol has a row, by name", t.ok && t.rows.length === names.length && t.rows.every((r) => r.state === "single") && JSON.stringify(t.rows.map((r) => cell(t, r, NAME)).sort()) === JSON.stringify([...names].sort()), t.error ?? t.rows?.length);
  const shown = t.columns.filter((c) => c.show).map((c) => c.label);
  check("symbols: KiCad's columns", ["Symbol Name", "Value", "Footprint", "Datasheet", "Keywords", "Exclude From BOM", "Power Symbol"].every((l) => shown.includes(l)) && !shown.includes("Reference") && t.columns[col(t, NAME)].readOnly, shown);
  check("symbols: nothing waits", !t.edited && L.apply("symbols, no edits").ops.length === 0);

  L.set("R", "Footprint", "Resistor_SMD:R_0603_1608Metric");
  L.set("C", "${SYMBOL_KEYWORDS}", "cap ceramic");
  t = L.set("D", "${EXCLUDE_FROM_BOM}", "1");
  check("symbols: edits wait in the table", t.edited && sha(A) === start && rowOf(t, "R").edited.includes(col(t, "Footprint")) && !rowOf(t, "LED").edited);
  let r = L.apply("symbols, three edits");
  t = L.view();
  const of = (name) => L.list(A).find((s) => s.name === name);
  check("symbols: they are in the library as one edit", r.changed && !t.edited && cell(t, rowOf(t, "R"), "Footprint") === "Resistor_SMD:R_0603_1608Metric" && of("C").keywords === "cap ceramic" && cell(t, rowOf(t, "D"), "${EXCLUDE_FROM_BOM}") === "1", r);
  check("symbols: only what was edited changes", new Set(r.ops.map((o) => o.parent || o.kiid)).size === 3, r.ops.map((o) => [o.kind, o.class, o.parent]));
  L.undo("symbols, three edits", r, start);

  // A derived symbol's empty cells have its parent's value
  L.edit(A, { op: "new", name: "LED_RED", parent: L.kiid("LED") });
  t = L.view();
  check("symbols: one made while the table is open has a row", !!rowOf(t, "LED_RED") && t.symbols === names.length + 1);
  L.set("LED", "Datasheet", "https://example.com/led.pdf");
  t = L.view();
  const red = rowOf(t, "LED_RED");
  check("symbols: a derived symbol shows what its parent will have", cell(t, red, "Datasheet") === "" && red.resolved?.[col(t, "Datasheet")] === "https://example.com/led.pdf", [cell(t, red, "Datasheet"), red.resolved]);
  L.set("LED_RED", "Datasheet", "https://example.com/red.pdf");
  r = L.apply("symbols, a derived one's own value");
  t = L.view();
  check("symbols: and can have its own", cell(t, rowOf(t, "LED_RED"), "Datasheet") === "https://example.com/red.pdf");
  L.set("LED_RED", "Datasheet", "");
  L.apply("symbols, the parent's value again");
  t = L.view();
  check("symbols: cleared, it is the parent's again", rowOf(t, "LED_RED").resolved?.[col(t, "Datasheet")] === "https://example.com/led.pdf", rowOf(t, "LED_RED"));
  // (KiCad's files have those flags with the root alone)
  L.set("LED", "${EXCLUDE_FROM_BOM}", "1");
  L.apply("symbols, a flag of a root");
  t = L.view();
  check("symbols: a derived symbol's flags are its root's", cell(t, rowOf(t, "LED_RED"), "${EXCLUDE_FROM_BOM}") === "1" && rowOf(t, "LED_RED").readOnly.includes(col(t, "${EXCLUDE_FROM_BOM}")) && !L.set("LED_RED", "${EXCLUDE_FROM_BOM}", "0").ok);
  t = L.act({ scope: { scope: "related", items: [L.kiid("LED_RED")] } });
  check("symbols: related symbols only", t.ok && t.rows.length === 2 && !!rowOf(t, "LED") && !!rowOf(t, "LED_RED"), t.rows?.length ?? t);
  L.edit(A, { op: "rename", kiid: L.kiid("LED"), name: "LED_ANY" });
  t = L.view();
  check("symbols: and still after the root is renamed", t.rows.length === 2 && !!rowOf(t, "LED_ANY"), t.rows.length);
  L.edit(A, { op: "delete", kiid: L.kiid("LED_ANY") });
  t = L.act({ scope: { scope: "all" } });
  check("symbols: deleted ones leave", t.symbols === names.length - 1 && !rowOf(t, "LED_RED"), t.symbols);

  // A new field
  const before = sha(A);
  L.act({ addField: "MPN" });
  L.set("R", "MPN", "RC0603FR-0710KL");
  r = L.apply("symbols, a new field");
  t = L.view();
  check("symbols: a new field is every symbol's, as in KiCad", t.rows.every((row) => !row.edited) && cell(t, rowOf(t, "R"), "MPN") === "RC0603FR-0710KL" && r.ops.filter((o) => o.kind === "add").length === t.symbols, r.ops.length);
  const field = J(core.symLibItems(A)).find((i) => i.ref === "MPN" && i.parent === L.kiid("R"));
  check("symbols: and hidden", Buffer.from(J(core.symLibStateOf(A, field.kiid)).state, "base64").toString().includes("(hide yes)"));
  L.other("C", "MPN", "GRM188");
  t = L.view();
  check("symbols: someone else's value comes to the table", cell(t, rowOf(t, "C"), "MPN") === "GRM188" && !t.edited);
  L.set("C", "Value", "100n");
  L.other("C", "MPN", "GRM155");
  t = L.view();
  check("symbols: an edit that waits stays beside it", t.edited && cell(t, rowOf(t, "C"), "Value") === "100n" && cell(t, rowOf(t, "C"), "MPN") === "GRM155", rowOf(t, "C"));
  L.apply("symbols, beside someone else's");
  t = L.act({ removeField: "MPN" });
  check("symbols: a field that is taken away waits too", t.edited && col(t, "MPN") === -1 && L.view().columns.every((c) => c.name !== "MPN"));
  L.apply("symbols, a field taken away");
  check("symbols: gone from every symbol", J(core.symLibItems(A)).every((i) => i.ref !== "MPN"));
  L.set("C", "Value", "C");
  L.apply("symbols, the value again");
  check("symbols: and the library is as it was", sha(A) === before);

  // What KiCad refuses, and a power symbol
  const was = sha(A);
  L.set("R", "Reference", "12");
  let bad = J(core.libFieldsTableApply("symbol", A));
  check("symbols: a reference that can't be one is refused, by name", !bad.ok && /'R'/.test(bad.error) && sha(A) === was, bad);
  t = L.view();
  L.act({ revert: { keys: rowOf(t, "R").keys } });
  t = L.set("JUMPER", "${SYMBOL_IS_POWER}", "1");
  check("symbols: a power symbol's value is its name", rowOf(t, "JUMPER").readOnly?.includes(col(t, "Value")), rowOf(t, "JUMPER"));
  r = L.apply("symbols, a power symbol");
  check("symbols: it is one", of("JUMPER").power, of("JUMPER"));
  L.undo("symbols, a power symbol", r, was);

  // Presets and the export
  let presets = J(core.libFieldsPresets("symbol", "{}"));
  check("symbols: KiCad's presets, by symbol name", presets.ok && presets.bom.every((p) => p.builtIn) && presets.bom.find((p) => p.name === "Default Editing").fields_ordered[0].name === NAME, presets.bom?.[0]);
  const mine = { ...t.settings, name: "Mine" };
  const kept = J(core.libFieldsPresetSave("{}", JSON.stringify({ bom: mine })));
  presets = J(core.libFieldsPresets("symbol", JSON.stringify(kept.own)));
  check("symbols: one of the user's own", kept.ok && presets.bom.at(-1).name === "Mine" && !presets.bom.at(-1).builtIn);
  bad = J(core.libFieldsPresetSave("{}", JSON.stringify({ bom: { ...mine, name: "Default Editing" } })));
  check("symbols: not under one of KiCad's names", !bad.ok && /built-in/.test(bad.error), bad);
  const csv = J(core.libFieldsTableExport("symbol", A, JSON.stringify(presets.formats.find((f) => f.name === "CSV"))));
  check("symbols: the table as CSV", csv.ok && csv.text.split("\n")[0].includes('"Symbol Name"') && csv.text.split("\n").length >= t.symbols, csv);

  core.libFieldsTableClose("symbol", A);
  check("symbols: closed", !L.view().ok);
  L.open();
  core.symLibFree(A);
  check("symbols: a library that is closed takes its table along", !J(core.libFieldsTableView("symbol", A)).ok);
  void B;
}

// ---- A footprint library
{
  const files = Object.fromEntries(readdirSync(prettyDir).filter((f) => f.endsWith(".kicad_mod")).map((f) => [f, readFileSync(join(prettyDir, f), "utf8").replaceAll("\r\n", "\n")]));
  const L = library("footprint", files);
  const { A, NAME, sha, rowOf, cell, col } = L;
  const names = L.list(A).map((s) => s.name);
  const [one, two] = names;
  // (the first is on the canvas: its items are the board's too)
  const board = core.fpLibBoard(A);
  core.fpLibShow(A, L.kiid(one));
  const start = sha(A);

  let t = L.open();
  check("footprints: every footprint has a row, by name", t.ok && t.rows.length === names.length && t.rows.every((r) => names.includes(cell(t, r, NAME))), t.error ?? t.rows?.length);
  check("footprints: KiCad's columns", ["Footprint Name", "Value", "Keywords", "Exclude From BOM"].every((l) => t.columns.some((c) => c.show && c.label === l)) && t.columns[col(t, NAME)].readOnly);
  check("footprints: nothing waits", !t.edited && L.apply("footprints, no edits").ops.length === 0);

  L.set(one, "${FOOTPRINT_KEYWORDS}", "shown one");
  L.set(one, "Datasheet", "https://example.com/one.pdf");
  L.set(two, "${EXCLUDE_FROM_BOM}", "1");
  let r = L.apply("footprints, three edits");
  t = L.view();
  check("footprints: they are in the library as one edit", r.changed && !t.edited && L.list(A).find((f) => f.name === one).keywords === "shown one" && cell(t, rowOf(t, one), "Datasheet") === "https://example.com/one.pdf" && cell(t, rowOf(t, two), "${EXCLUDE_FROM_BOM}") === "1", r);
  check("footprints: only what was edited changes", new Set(r.ops.map((o) => o.parent || o.kiid)).size === 2, r.ops.map((o) => [o.kind, o.class, o.parent]));
  L.undo("footprints, three edits", r, start);

  L.act({ addField: "MPN" });
  L.set(one, "MPN", "ABC-1");
  r = L.apply("footprints, a new field");
  t = L.view();
  check("footprints: a new field is every footprint's, as in KiCad", !t.edited && cell(t, rowOf(t, one), "MPN") === "ABC-1" && r.ops.filter((o) => o.kind === "add").length === names.length, r.ops.length);
  check("footprints: the canvas has it", J(core.listItems(board, "PCB_FIELD", 0)).some((i) => i.ref === "MPN" || i.text === "ABC-1") || J(core.fpLibItems(A)).some((i) => i.ref === "MPN"));
  L.other(one, "MPN", "ABC-2");
  t = L.view();
  check("footprints: someone else's value comes to the table", cell(t, rowOf(t, one), "MPN") === "ABC-2" && !t.edited);
  L.act({ removeField: "MPN" });
  L.apply("footprints, a field taken away");
  check("footprints: and the library is as it was", sha(A) === start && J(core.fpLibItems(A)).every((i) => i.ref !== "MPN"));

  const copy = L.edit(A, { op: "duplicate", kiid: L.kiid(two) });
  t = L.view();
  check("footprints: one made while the table is open has a row", copy.ok && t.symbols === names.length + 1);
  const bad = L.act({ scope: { scope: "related" } });
  check("footprints: no other scope", !bad.ok, bad);
  core.fpLibShow(A, L.kiid(two));
  core.fpLibShow(A, L.kiid(one));
  check("footprints: the canvas goes on", core.fpLibShown(A) === L.kiid(one));
  core.fpLibFree(A);
  check("footprints: a library that is closed takes its table along", !J(core.libFieldsTableView("footprint", A)).ok);
}

const failed = checks.filter((c) => !c.ok);
console.error(`${checks.length - failed.length}/${checks.length} checks passed`);
const report = JSON.stringify({ ok: !failed.length, checks }, null, 1);
if (process.env.OUT) writeFileSync(process.env.OUT, report);
console.log(report);
process.exit(failed.length ? 1 : 0);
