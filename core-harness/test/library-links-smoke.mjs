// SPDX-License-Identifier: AGPL-3.0-or-later
// Edit Library Links and Compare with Library (core-harness/src/sch_symbol_edits.cpp, footprints.cpp) under Node, on a demo
// with a second symbol library beside its own (the same symbols, some of them changed):
//   links    every symbol of every sheet is counted once, under the library symbol it names, and all are found
//   edit     symbols point to the other library's: their drawing comes from there, their own fields stay (or are updated,
//            when asked), a value that repeats the name follows it; one group, which others take and an undo takes back
//   refused  a symbol the library doesn't have, and one with too few units, change nothing and say so
//   compare  a symbol and a footprint are the same as their libraries', or not, with what differs; one turned and flipped
//            is still the same; what a library no longer has is said
//   variant  a symbol has another library symbol in a design variant: refused with other pins; in the file with its drawing,
//            which leaves it again when nothing uses it
//   edits    what is changed while a variant is shown is the variant's for everyone, whichever they show
//   parts    a design's symbols and footprints, each once, as a library's: without what the placed ones say, and then linked
//            to that library
//
//   node library-links-smoke.mjs <kicad-web-core.mjs> <project folder> <root sheet>

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, projectDir, root] = process.argv.slice(2);
if (!root) {
  console.error("usage: node library-links-smoke.mjs <kicad-web-core.mjs> <project folder> <root sheet>");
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
const checks = [];
const check = (name, ok, extra) => {
  checks.push({ name, ok: !!ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(extra ?? {}).slice(0, 900)}`}`);
};

const files = {};
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(kicad_sch|kicad_pro|kicad_sym|kicad_mod)$|^(sym|fp)-lib-table$/.test(name)) files[relative(projectDir, p).split("\\").join("/")] = readFileSync(p);
  }
})(projectDir);
const name = root.replace(/\.kicad_sch$/, "");
const lib = files[`${name}.kicad_sym`].toString().replaceAll("\r\n", "\n");
const symbolText = (id) => {
  const at = lib.search(new RegExp(`^\\t\\(symbol "${id}"`, "m"));
  return lib.slice(at, lib.indexOf("\n\t)", at) + 3);
};
// The other library: R is wider, 7805 has another name, and D is gone
const changed = symbolText("R").replace(/\(start -?[\d.]+ (-?[\d.]+)\)/, "(start -2.54 $1)");
check("the fixture changes R", changed !== symbolText("R") && symbolText("D").length > 50, { R: symbolText("R").slice(0, 300) });
files["other.kicad_sym"] = Buffer.from(lib.replace(symbolText("R"), changed).replaceAll('"7805', '"LM7805').replace(symbolText("D"), ""));
files["sym-lib-table"] = Buffer.from(files["sym-lib-table"].toString().replace(/\)\s*$/, '  (lib (name "other")(type "KiCad")(uri "${KIPRJMOD}/other.kicad_sym")(options "")(descr ""))\n)\n'));

const S = core.schLoad(files, root), A = core.schLoad(files, root), B = core.schLoad(files, root);
core.schViewerCreate(A, 1200, 900);
const ROOT = "/symlib", FP = "/fplib";
const save = (h) => core.schCollabSave(h);
const has = (h, k) => core.schCollabStateOf(h, k) !== "null";
const apply = (h, ops, capture = false) => J(core.schCollabApply(h, JSON.stringify(ops), capture));
/** An edit made on A, through the server (server/src/session.ts plan()), to everyone. */
function share(what, r) {
  const s = apply(S, r.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, parent: o.parent, state: o.after })), true);
  check(`${what}: the server takes it`, s.ok, s);
  if (!s.ok) return;
  for (const h of [B, A]) {
    const ops = s.ops.map((o) => ({ kind: has(h, o.kiid) ? "modify" : "add", kiid: o.kiid, parent: o.parent, state: o.after }));
    check(`${what}: ${h === A ? "the author" : "the other"} takes it`, apply(h, ops).ok);
  }
  check(`${what}: converge`, new Set([S, A, B].map(save)).size === 1);
}
const back = (r) => [...r.ops].reverse().map((o) => ({ kind: "modify", kiid: o.kiid, state: o.before }));
const undo = (r) => share("undo", { ops: apply(A, back(r), true).ops });
/** The placed symbols of all sheets: {uuid, libId, ref, value, unit}. */
const placed = (h) =>
  Object.values(J(save(h))).flatMap((text) =>
    [...text.matchAll(/\(symbol(?:\(lib_name "[^"]*"\))? ?\(lib_id "([^"]+)"\)/g)].map((m) => {
      const first = (re) => re.exec(text.slice(m.index, m.index + 20000))[1];
      return {
        uuid: first(/\(uuid "([^"]+)"/),
        libId: m[1],
        ref: first(/\(property +"Reference" "([^"]*)"/),
        value: first(/\(property +"Value" "([^"]*)"/),
        unit: Number(first(/\(unit (\d+)\)/)),
      };
    }),
  );
const links = (h) => J(core.schSymbolLinks(h, ROOT));
const edit = (l, updateFields = false) => J(core.schEditSymbolLinks(A, JSON.stringify({ links: l, updateFields, libRoot: ROOT })));

// ---- links
{
  const all = placed(A), start = save(A), r = links(A);
  const by = new Map();
  for (const s of all) by.set(s.libId, (by.get(s.libId) ?? 0) + 1);
  check("links: each library symbol once, with how many symbols name it", r.ok && r.links.length === by.size && r.links.every((l) => l.symbols === by.get(l.libId)), { links: r.links?.slice(0, 5), by: [...by].slice(0, 5) });
  check("links: all found", r.links.every((l) => l.found === true), r.links.filter((l) => !l.found));
  const R = r.links.find((l) => l.libId === `${name}:R`);
  check("links: references in order", R.references.join() === [...R.references].sort((a, b) => a.localeCompare(b, "en", { numeric: true })).join() && R.references.length >= R.symbols, R);
  check("links: the libraries they need", r.libraries.length === 1 && r.libraries[0].nickname === name && r.libraries[0].available, r.libraries);
  check("links: nothing changed", save(A) === start);
}

// ---- edit
{
  const start = save(A), before = placed(A);
  const r = edit([{ from: `${name}:R`, to: "other:R" }, { from: `${name}:7805`, to: "other:LM7805" }]);
  const n = before.filter((s) => [`${name}:R`, `${name}:7805`].includes(s.libId)).length;
  check("edit: the symbols with those links", r.ok && r.processed === n && r.ops.length === n && r.ops.every((o) => o.kind === "modify") && !r.messages.length, { n, processed: r.processed, ops: r.ops?.length, messages: r.messages });
  share("edit", r);
  const after = new Map(placed(A).map((s) => [s.uuid, s]));
  const moved = before.map((s) => [s, after.get(s.uuid)]).filter(([a, b]) => a.libId !== b.libId);
  check("edit: linked", moved.length === n && moved.every(([a, b]) => b.libId === (a.libId.endsWith(":R") ? "other:R" : "other:LM7805")), moved.slice(0, 3));
  check("edit: references, units, and values stay", moved.every(([a, b]) => a.ref === b.ref && a.unit === b.unit && (b.value === a.value || (a.value === "7805" && b.value === "LM7805"))), moved.filter(([a, b]) => a.value !== b.value));
  check("edit: a value that repeats the name follows it", moved.every(([a, b]) => a.value !== "7805" || b.value === "LM7805"));
  const text = Object.values(J(save(A))).join("");
  check("edit: the sheet has the other library's drawing", text.includes('(symbol "other:R"') && text.includes("(start -2.54 "));
  check("edit: links list them", links(A).links.some((l) => l.libId === "other:R" && l.found));
  undo(r);
  check("edit: undone", save(A) === start);

  const f = edit([{ from: `${name}:R`, to: "other:R" }], true);
  check("edit with fields: done", f.ok && f.processed === before.filter((s) => s.libId === `${name}:R`).length, f.messages);
  share("edit with fields", f);
  undo(f);
  check("edit with fields: undone", save(A) === start);
}

// ---- Update Symbols from Library where only the drawing changed, and Change Symbols, are edits like any other
{
  const load = () => core.schLoad({ ...files, [`${name}.kicad_sym`]: files["other.kicad_sym"] }, root);
  const [C, D] = [load(), load()];
  core.schViewerCreate(C, 1200, 900);
  const start = save(C), R = `${name}:R`, n = placed(C).filter((s) => s.libId === R).length;
  const change = (o) => J(core.schChangeSymbols(C, JSON.stringify({ match: "libId", matchId: R, libRoot: ROOT, ...o })));
  const wide = (h) => save(h).split("(start -2.54 ").length - 1;
  const send = (h, ops) => apply(h, ops.map((o) => ({ kind: o.kind, kiid: o.kiid, parent: o.parent, state: o.after })), true);
  for (const [what, o] of [["update", { mode: "update" }], ["change", { mode: "change", newId: "other:R" }]]) {
    const r = change(o);
    check(`${what}: every R is an op, and has the new drawing`, r.ok && r.ops.length === n && wide(C) > wide(D), { n, ops: r.ops?.length, wide: [wide(C), wide(D)], error: r.error });
    check(`${what}: another copy gets it`, send(D, r.ops).ok && save(D) === save(C), { wide: [wide(C), wide(D)] });
    check(`${what}: no name of its own for it`, !save(C).includes("lib_name"));
    const u = apply(C, back(r), true);
    check(`${what}: undone`, u.ok && save(C) === start, u);
    check(`${what}: undone in the other copy`, send(D, u.ops).ok && save(D) === start);
  }
  // One of them edited as it was before the update keeps the drawing the others have
  const [one] = placed(C).filter((s) => s.libId === R), state = core.schCollabStateOf(C, one.uuid);
  change({ mode: "update" });
  const updated = save(C);
  const stale = apply(C, [{ kind: "modify", kiid: one.uuid, state: JSON.parse(state).state ?? state }]);
  check("an older state of one symbol doesn't bring the old drawing back", stale.ok && save(C) === updated && !save(C).includes("lib_name"), stale);
}

// ---- refused
{
  const start = save(A), units = placed(A).filter((s) => s.libId === `${name}:74LS125`);
  const none = edit([{ from: `${name}:D`, to: "other:D" }]);
  check("refused: a symbol the library doesn't have", none.ok && !none.processed && !none.ops.length && none.messages.length === 1 && none.messages[0].severity === "error" && none.messages[0].text.includes("other:D"), none);
  const few = edit([{ from: `${name}:74LS125`, to: "other:R" }]);
  check("refused: too few units", few.ok && units.length > 1 && few.processed === units.filter((s) => s.unit === 1).length && few.messages.length === units.filter((s) => s.unit > 1).length, { units, few: { ...few, ops: few.ops?.length } });
  if (few.ops.length) apply(A, back(few));
  check("refused: a name that isn't one", !edit([{ from: `${name}:R`, to: "" }]).ok);
  check("refused: a link to itself is nothing", edit([{ from: `${name}:R`, to: `${name}:R` }]).ops.length === 0);
  check("refused: nothing changed", save(A) === start);
}

// ---- compare a symbol
{
  const all = placed(A), start = save(A);
  const one = (id) => all.find((s) => s.libId === `${name}:${id}`).uuid;
  const first = all.filter((s, i) => all.findIndex((t) => t.libId === s.libId) === i).map((s) => [s, J(core.schCompareSymbol(A, s.uuid, ROOT))]);
  const box = (svg) => /viewBox="[^"]+"/.exec(svg)?.[0];
  check("compare symbols: each has both drawings, of one size", first.every(([, r]) => r.ok && r.placed?.includes("<svg") && r.saved?.includes("<svg") && box(r.placed) && box(r.placed) === box(r.saved)), first.filter(([, r]) => !r.saved || box(r.placed) !== box(r.saved)).map(([s, r]) => [s.libId, r.missing, r.placed?.slice(0, 200)]));
  check("compare symbols: the same, or with what differs", first.every(([, r]) => r.same === !r.differences.length), first.filter(([, r]) => r.same !== !r.differences.length).map(([s, r]) => [s.libId, r.same, r.differences]));
  console.error(`     ${first.length} library symbols in use, ${first.filter(([, r]) => r.same).length} the same`);
  const R = first.find(([s]) => s.libId === `${name}:R`)[1];
  check("compare symbols: a resistor differs in its fields only", R.same || (R.fieldsOnly && R.differences.every((d) => /^Field|field/.test(d.text))), R.differences);
  // The project in another copy, where the library was changed after its symbols were placed
  const other = core.schLoad({ ...files, [`${name}.kicad_sym`]: files["other.kicad_sym"] }, root);
  const differs = J(core.schCompareSymbol(other, one("R"), ROOT));
  check("compare symbols: R differs from a changed library", differs.ok && differs.same === false && !differs.fieldsOnly && differs.differences.length > 0 && differs.placed !== differs.saved, { ...differs, placed: "", saved: "" });
  const gone = J(core.schCompareSymbol(other, one("7805"), ROOT));
  check("compare symbols: one the library no longer has", gone.ok && /no longer has 7805/.test(gone.missing) && !!gone.placed && !gone.saved, { ...gone, placed: "" });
  check("compare symbols: not a symbol", !J(core.schCompareSymbol(A, "00000000-0000-0000-0000-000000000000", ROOT)).ok);
  check("compare symbols: nothing changed", save(A) === start);
}

// ---- a design variant's own symbol
{
  const start = save(A);
  const variants = (h, r) => J(core.schVariantEdit(h, JSON.stringify(r)));
  const made = variants(A, { action: "add", name: "Lite" });
  share("variant added", made);
  const sym = placed(A).find((s) => s.libId === `${name}:R` && J(core.schSelectionSet(A, JSON.stringify([s.uuid]))).selection?.length !== 0 && J(core.schSelectionActions(A)).symbols === 1);
  const offered = () => (core.schSelectionSet(A, JSON.stringify([sym.uuid])), J(core.schSelectionActions(A)).variantSymbol);
  const set = (libId) => J(core.schSetVariantSymbol(A, JSON.stringify({ kiid: sym.uuid, libId, libRoot: ROOT })));
  check("variant symbol: not offered while no variant is shown", sym && offered() === undefined && !set("other:R").ok, offered());
  core.schSetCurrentVariant(A, "Lite");
  check("variant symbol: offered in a variant", offered()?.variant === "Lite" && offered().libId === "", offered());
  const bad = set(`${name}:LED`), none = set("other:Nope");
  check("variant symbol: other pins are refused, and it says which", !bad.ok && bad.issues?.length > 0 && bad.issues.every((s) => /^(Pin \S+ |It has )/.test(s)), bad);
  check("variant symbol: one that the library doesn't have", !none.ok && !none.issues && /other:Nope/.test(none.error), none);
  const before = save(A);
  const r = set("other:R");
  check("variant symbol: set, one op", r.ok && r.ops.length === 1 && r.ops[0].kind === "modify", { ok: r.ok, error: r.error, ops: r.ops?.length });
  share("variant symbol", r);
  const sheets = (h) => Object.values(J(save(h))).join("");
  check("variant symbol: in the file, with its drawing", /\(symbol_override "other:R"\)/.test(sheets(B)) && sheets(B).includes('(symbol "other:R"') && sheets(B).includes("(start -2.54 "), /symbol_override[^)]*\)/.exec(sheets(B)));
  check("variant symbol: the symbol names its own as before", placed(B).find((s) => s.uuid === sym.uuid).libId === `${name}:R`);
  check("variant symbol: said of the selection", offered()?.libId === "other:R", offered());
  const again = core.schLoad({ ...files, ...Object.fromEntries(Object.entries(J(save(B))).map(([k, v]) => [k, Buffer.from(v)])) }, root);
  check("variant symbol: read back, the files are the same", save(again) === save(B));
  const cleared = set("");
  check("variant symbol: cleared, one op", cleared.ok && cleared.ops.length === 1);
  share("variant symbol cleared", cleared);
  check("variant symbol: its drawing leaves the file too", !sheets(A).includes('(symbol "other:R"') && !sheets(B).includes("symbol_override"));
  undo(cleared);
  check("variant symbol: undone, it is back with its drawing", /\(symbol_override "other:R"\)/.test(sheets(B)) && sheets(B).includes('(symbol "other:R"'));
  undo(r);
  check("variant symbol: undone", save(A) === before);
  core.schSetCurrentVariant(A, "");
  undo(made);
  check("variant symbol: and the variant too", save(A) === start);
}

// ---- edits while a design variant is shown, sent as a page does: a list of properties, when that says it all
{
  const start = save(A);
  const both = (r) => {
    const ops = r.ops.map((o) => (o.complete && o.props?.length ? { kind: "props", kiid: o.kiid, parent: o.parent, state: o.after, props: o.props } : { kind: "modify", kiid: o.kiid, parent: o.parent, state: o.after }));
    return apply(B, ops).ok && save(A) === save(B);
  };
  const back = [J(core.schVariantEdit(A, JSON.stringify({ action: "add", name: "Lite" })))];
  check("variant edits: the variant", both(back[0]));
  const { uuid } = placed(A).find((s) => s.libId === `${name}:R`);
  for (const [a, b, values] of [["Lite", "", { Value: "22k" }], ["Lite", "", { "Do not Populate": true }], ["", "Lite", { Value: "33k" }], ["", "Lite", { "Exclude From Bill of Materials": true }], ["Lite", "Lite", { Value: "11k" }]]) {
    core.schSetCurrentVariant(A, a);
    core.schSetCurrentVariant(B, b);
    const r = J(core.schEditSetProps(A, uuid, JSON.stringify(values)));
    back.push(r);
    check(`variant edits: ${JSON.stringify(values)} in "${a}" reaches a copy that shows "${b}"`, r.ok && r.ops[0].complete && both(r), { ok: r.ok, props: r.ops?.[0]?.props, complete: r.ops?.[0]?.complete });
  }
  core.schSetCurrentVariant(A, "");
  core.schSetCurrentVariant(B, "");
  for (const r of back.reverse()) for (const h of [A, B]) apply(h, r.ops.map((o) => ({ kind: "modify", kiid: o.kiid, parent: o.parent, state: o.before })));
  check("variant edits: taken back", save(A) === start && save(B) === start);
}

// ---- a new field, and a symbol moved and turned at the same moment by somebody else
{
  const start = save(A);
  const sheets = (h) => Object.values(J(save(h))).join("");
  const act = (...actions) => J(core.schFieldsTableDo(A, JSON.stringify({ do: actions })));
  const only = (r, state) => r.ops.map((o) => ({ kind: o.complete ? "props" : "modify", kiid: o.kiid, parent: o.parent, state: o[state], props: o.props }));
  const all = (r, state) => r.ops.map((o) => ({ kind: "modify", kiid: o.kiid, parent: o.parent, state: o[state] }));
  const { uuid } = placed(A).find((s) => s.libId === `${name}:R`);
  const t = J(core.schFieldsTableOpen(A, "{}"));
  act({ addField: "MPN" });
  const added = J(core.schFieldsTableApply(A));
  const moved = J(core.schEditSetProps(B, uuid, JSON.stringify({ "Position X": 1016000, Orientation: 2 })));
  check("new field: the change says it is the field alone", t.ok && added.ok && added.ops.length > 1 && added.ops.every((o) => o.complete && o.props.join() === "MPN"), added.ops?.find((o) => !o.complete)?.props);
  check("new field: a symbol moved and turned", moved.ok && moved.ops.length === 1, moved.error);
  // (the server has the move first)
  apply(A, all(moved, "after"));
  apply(A, only(added, "after"));
  apply(B, only(added, "after"));
  const text = sheets(B);
  const at = text.lastIndexOf("(lib_id ", text.indexOf(`(uuid "${uuid}")`));
  const symbol = text.slice(at, text.indexOf("(instances", at));
  check("new field: it is on the symbol where that is now", save(A) === save(B) && /"MPN"/.test(symbol) && /\(at 101\.6 [\d.]+ (90|180|270)\)/.test(symbol), { same: save(A) === save(B), symbol: symbol.slice(0, 200) });
  for (const h of [A, B]) apply(h, only(added, "before"));
  check("new field: taken back, and the move stays", save(A) === save(B) && !sheets(B).includes('"MPN"') && /\(at 101\.6 /.test(sheets(B)));
  for (const h of [A, B]) apply(h, all(moved, "before"));
  check("new field: all taken back", save(A) === start && save(B) === start);

  const group = act({ preset: "Grouped By Value" }).rows.find((r) => r.state === "group");
  const children = (rows) => rows.filter((r) => r.state === "child").length;
  check("fields table: a group opens, and closes", children(act({ expand: { keys: group.keys } }).rows) === group.keys.length && children(act({ expand: { keys: group.keys } }).rows) === 0);
  core.schFieldsTableClose(A);
}

// ---- compare a footprint
{
  const P = core.loadBoard(readFileSync(join(projectDir, `${name}.kicad_pcb`)), files[`${name}.kicad_pro`]);
  const text = new TextDecoder().decode(core.collabSave(P));
  const own = [...text.matchAll(/^\t\(footprint "([^":]+):([^"]+)"[\s\S]*?^\t\)/gm)].map(([b, l, n]) => ({ lib: l, name: n, uuid: /^\t\t\(uuid "([^"]+)"/m.exec(b)[1], ref: /\(property "Reference" "([^"]*)"/.exec(b)[1] }));
  const local = [...files["fp-lib-table"].toString().matchAll(/\(name "([^"]+)"\)\s*\(type "KiCad"\)\s*\(uri "\$\{KIPRJMOD\}/g)].map((m) => m[1]);
  const mine = own.filter((f) => local.includes(f.lib));
  const compare = (f) => J(core.compareFootprint(P, A, f.uuid, FP));
  const all = mine.map((f) => [f, compare(f)]);
  check("compare footprints: each has both drawings", all.length > 0 && all.every(([f, r]) => r.ok && r.reference === f.ref && r.placed && r.saved), all.filter(([, r]) => !r.saved).map(([f, r]) => [f, r.missing, r.library]));
  check("compare footprints: the same, or with what differs", all.every(([, r]) => r.same === !r.differences.length), all.filter(([, r]) => r.same !== !r.differences.length).map(([f, r]) => [f.ref, r.same, r.differences]));
  console.error(`     ${all.length} footprints of the project's libraries, ${all.filter(([, r]) => r.same).length} the same`);
  // Turned and flipped, it is drawn as before, and is no more different
  const [f, at0] = all.find(([, r]) => r.same) ?? all[0];
  core.editRotate(P, JSON.stringify([f.uuid]), 90);
  core.editFlip(P, JSON.stringify([f.uuid]));
  const at1 = compare(f);
  check("compare footprints: turned and flipped, the comparison is the same", at1.same === at0.same && JSON.stringify(at1.differences) === JSON.stringify(at0.differences), { at0: at0.differences, at1: at1.differences });
  check("compare footprints: and so is the drawing", at1.placed.pads === at0.placed.pads && JSON.stringify(at1.placed) === JSON.stringify(at0.placed), { at0: at0.placed, at1: at1.placed });
  const stock = own.find((x) => !mine.includes(x));
  if (stock) {
    const r = compare(stock);
    check("compare footprints: a library that isn't here is asked for, or missing", r.ok && !!r.placed && !r.saved && (!!r.missing || r.library?.available === false), { ...r, placed: undefined });
  }
}

// ---- a design's parts as a library's (Save Symbols to Library, Save Footprints to Library)
/** Put parts into an empty library: what @a edit ("paste") says of each. */
const pasted = (parts, edit) => parts.map((p) => [p.name, J(edit(JSON.stringify({ op: "paste", text: p.text })))]);
{
  const before = save(A);
  const all = J(core.schLibraryParts(A, "{}"));
  const withPower = J(core.schLibraryParts(A, JSON.stringify({ power: true })));
  const links = J(core.schSymbolLinks(A, ROOT)).links;
  const uses = (list) => list.reduce((n, p) => n + p.count, 0);
  check("symbols as parts: each library symbol once, with what uses it", withPower.ok && uses(withPower.parts) === links.reduce((n, l) => n + l.symbols, 0) && withPower.parts.flatMap((p) => p.from).sort().join() === links.map((l) => l.libId).sort().join(), { parts: withPower.parts?.map((p) => [p.name, p.from, p.count]), links });
  check("symbols as parts: power symbols are left out, and counted", all.power > 0 && uses(all.parts) + all.power === uses(withPower.parts), { power: all.power, all: uses(all.parts) });
  const L = core.symLibLoad(JSON.stringify({ files: { "parts.kicad_sym": '(kicad_symbol_lib (version 20241209) (generator "test") (generator_version "9.0"))\n' } }));
  const into = pasted(withPower.parts, (j) => core.symLibEdit(L, j));
  check("symbols as parts: a library takes each under its name", into.every(([, r]) => r.ok) && J(core.symLibItems(L)).filter((i) => !i.parent).map((i) => i.ref).sort().join() === withPower.parts.map((p) => p.name).sort().join(), into.filter(([, r]) => !r.ok));
  const r = J(core.schLinkParts(A, JSON.stringify({ links: all.parts.flatMap((p) => p.from.map((from) => ({ from, to: `mine:${p.name}` }))) })));
  const now = J(core.schSymbolLinks(A, ROOT)).links;
  check("symbols linked: to the new library, power symbols not", r.ok && r.count === uses(all.parts) && now.filter((l) => l.libId.startsWith("mine:")).reduce((n, l) => n + l.symbols, 0) === r.count && now.some((l) => !l.libId.startsWith("mine:")), { r: { ...r, ops: r.ops?.length }, now: now.map((l) => l.libId) });
  const same = J(core.schLibraryParts(A, "{}"));
  check("symbols linked: they are the same symbols", JSON.stringify(same.parts.map((p) => [p.name, p.text])) === JSON.stringify(all.parts.map((p) => [p.name, p.text])), same.parts.map((p) => p.name));
  share("symbols linked", r);
  undo(r);
  check("symbols linked: undone", save(A) === before);
}
{
  const P = core.loadBoard(readFileSync(join(projectDir, `${name}.kicad_pcb`)), files[`${name}.kicad_pro`]);
  const board = () => new TextDecoder().decode(core.collabSave(P));
  const before = board();
  const ids = () => [...board().matchAll(/^\t\(footprint "([^"]+)"/gm)].map((m) => m[1]);
  const read = (request = {}) => J(core.boardLibraryParts(P, JSON.stringify(request)));
  const all = read();
  check("footprints as parts: each library footprint once, with what uses it", all.ok && all.parts.reduce((n, p) => n + p.count, 0) === ids().length && all.parts.flatMap((p) => p.from).sort().join() === [...new Set(ids())].sort().join(), { parts: all.parts?.map((p) => [p.name, p.from, p.count]), ids: ids().length });
  check("footprints as parts: without what the part on the board says", all.parts.every((p) => p.text.includes('"REF**"') && !/\(path |\(net |\(sheetname /.test(p.text)), all.parts[0]?.text.slice(0, 900));
  const L = core.fpLibLoad(JSON.stringify({ files: { "x.kicad_mod": '(footprint "x" (version 20241229) (generator "test") (generator_version "9.0") (layer "F.Cu"))' } }));
  const into = pasted(all.parts, (j) => core.fpLibEdit(L, j));
  check("footprints as parts: a library takes each under its name", into.every(([, r]) => r.ok) && all.parts.every((p) => J(core.fpLibItems(L)).some((i) => !i.parent && i.ref === p.name)), into.filter(([, r]) => !r.ok));
  // One of several is changed: the others are the library's
  const many = all.parts.find((p) => p.count > 2 && !p.changed.length);
  const uuid = new RegExp(`^\\t\\(footprint "${many.from[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[\\s\\S]*?^\\t\\t\\(uuid "([^"]+)"`, "m").exec(before)[1];
  core.editRotate(P, JSON.stringify([uuid]), 90);
  core.editFlip(P, JSON.stringify([uuid]));
  const turned = read().parts.find((p) => p.name === many.name);
  check("footprints as parts: turned and flipped, it's the same one", !turned.changed.length && turned.count === many.count, turned.changed);
  const one = read({ selected: [uuid] });
  const firstDifference = (a, b) => {
    const [x, y] = [a.split("\n"), b.split("\n")];
    const at = x.findIndex((line, i) => line !== y[i]);
    return { at, a: x.slice(at, at + 4), b: y.slice(at, at + 4), lines: [x.length, y.length] };
  };
  const flat = (t) => t.replace(/\(uuid "[^"]*"\)/g, "");
  check("footprints as parts: only a selected one, turned back", one.parts.length === 1 && one.parts[0].count === 1 && flat(one.parts[0].text).length === flat(many.text).length, firstDifference(flat(one.parts[0].text), flat(many.text)));
  const r = J(core.boardLinkParts(P, JSON.stringify({ links: all.parts.flatMap((p) => p.from.map((from) => ({ from, to: `mine:${p.name}` }))) })));
  check("footprints linked: to the new library", r.ok && r.count === ids().length && ids().every((id) => id.startsWith("mine:")), { ...r, ops: r.ops?.length });
}

const failed = checks.filter((c) => !c.ok);
console.error(`${checks.length - failed.length}/${checks.length} passed`);
process.exit(failed.length ? 1 : 0);
