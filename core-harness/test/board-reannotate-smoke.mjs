// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of Reannotate by Position (core-harness/src/board_reannotate.cpp, pcbnew's Geographical Reannotate)
// under Node: every order from every corner on both sides, rounding, scopes, what is left alone, prefixes and starts, a
// second copy and undo; and KiCad demo projects, where the schematic follows and then agrees with the board.
//
//   [OUT=report.json] node board-reannotate-smoke.mjs <kicad-web-core.mjs> <kicad demos folder>

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, demos] = process.argv.slice(2);
const { default: create } = await import(pathToFileURL(modulePath).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, "MaximumThreads=4\n");
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
core.FS.mkdirTree("/fplib");
core.init("{}");

const J = JSON.parse;
const S = JSON.stringify;
const same = (a, b) => S(a) === S(b);
const out = { checks: [] };
const check = (name, ok, extra) => {
  out.checks.push({ name, detail: ok ? undefined : extra, ok: !!ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + S(extra)?.slice(0, 1500)}`);
};

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// (the reference text is 5 mm below the part, or where `text` says)
const part = (n, ref, x, y, { back = false, locked = false, text = [0, 5] } = {}) => `(footprint "test:P" (layer "${back ? "B.Cu" : "F.Cu"}") (uuid "${id(n)}") (at ${x} ${y})
  ${locked ? "(locked yes)" : ""}
  (property "Reference" "${ref}" (at ${text[0]} ${text[1]} 0) (layer "${back ? "B.SilkS" : "F.SilkS"}") (uuid "${id(n + 500)}") (effects (font (size 1 1) (thickness 0.15))))
  (property "Value" "v" (at 0 0 0) (layer "F.Fab") (uuid "${id(n + 600)}") (effects (font (size 1 1) (thickness 0.15))))
)`;
const boardOf = (...parts) => new TextEncoder().encode(`(kicad_pcb (version 20240108) (generator "test") (general (thickness 1.6)) (paper "A4")
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (36 "B.SilkS" user) (37 "F.SilkS" user) (44 "Edge.Cuts" user) (49 "F.Fab" user))
  (net 0 "")
  ${parts.join("\n  ")}
)`);
const pro = new TextEncoder().encode('{ "meta": { "filename": "test.kicad_pro", "version": 3 } }');
const load = (...parts) => core.loadBoard(boardOf(...parts), pro);
const run = (h, opts = {}, dry = true) => J(core.boardReannotate(h, S(opts), dry));
/** "R7": the number each part (by its own number here) would get. */
const numbers = (r) => Object.fromEntries(r.changes.map((c) => [Number(c.kiid.slice(-3)), c.to]));

// ---- a grid of four on each side: 1 2 / 3 4 as seen from above, all called R9x so that every one changes
const square = [part(1, "R91", 10, 10), part(2, "R92", 30, 10), part(3, "R93", 10, 30), part(4, "R94", 30, 30)];
const under = [part(5, "C91", 10, 10, { back: true }), part(6, "C92", 30, 10, { back: true }), part(7, "C93", 10, 30, { back: true }), part(8, "C94", 30, 30, { back: true })];
{
  const h = load(...square, ...under);
  // The parts in the order they are numbered, from above on the front; the back is seen from below, so left is right
  const want = {
    "rows topLeft": [[1, 2, 3, 4], [6, 5, 8, 7]],
    "rows topRight": [[2, 1, 4, 3], [5, 6, 7, 8]],
    "rows bottomLeft": [[3, 4, 1, 2], [8, 7, 6, 5]],
    "rows bottomRight": [[4, 3, 2, 1], [7, 8, 5, 6]],
    "columns topLeft": [[1, 3, 2, 4], [6, 8, 5, 7]],
    "columns topRight": [[2, 4, 1, 3], [5, 7, 6, 8]],
    "columns bottomLeft": [[3, 1, 4, 2], [8, 6, 7, 5]],
    "columns bottomRight": [[4, 2, 3, 1], [7, 5, 8, 6]],
  };
  const got = {};
  for (const key of Object.keys(want)) {
    const [along, corner] = key.split(" ");
    const r = run(h, { along, corner });
    const order = r.changes.map((c) => Number(c.kiid.slice(-3)));
    got[key] = [order.slice(0, 4), order.slice(4)];
    if (!same(r.changes.map((c) => c.to), ["R1", "R2", "R3", "R4", "C1", "C2", "C3", "C4"])) got[key].push(r.changes);
  }
  check("every order from every corner, the back as seen from the back", same(got, want), got);
  const r = run(h);
  check("a preview changes nothing", r.ok && r.parts === 8 && !r.ops.length && !/"R1"/.test(Buffer.from(core.collabSave(h)).toString()), r);
}

// ---- rounding: slightly out of line is one row; left of and above the origin rounds as the rest does
{
  const h = load(part(1, "R91", 10, 10.4), part(2, "R92", 20, 9.7), part(3, "R93", 30, 10.1));
  check("parts slightly out of line are one row", same(numbers(run(h, { grid: 1e6 })), { 1: "R1", 2: "R2", 3: "R3" }), run(h, { grid: 1e6 }));
  check("and not with a finer grid", same(numbers(run(h, { grid: 1e5 })), { 1: "R3", 2: "R1", 3: "R2" }), run(h, { grid: 1e5 }));
  const n = load(part(1, "R91", 10, -0.7), part(2, "R92", 0, 0), part(3, "R93", 20, -1));
  check("rounding above the origin goes up", same(numbers(run(n, { grid: 1e6 })), { 1: "R1", 2: "R3", 3: "R2" }), run(n, { grid: 1e6 }));
}

// ---- what is numbered, and what is left alone
{
  const h = load(
    part(1, "R1", 40, 10, { locked: true }), part(2, "R7", 10, 10), part(3, "R3", 20, 10), part(4, "TP5", 30, 10), part(5, "J2", 50, 10),
    part(6, "REF**", 60, 10), part(7, "R9", 10, 10, { back: true }), part(8, "R12", 5, 10, { text: [100, 5] }),
  );
  const all = run(h, {});
  check("all: each kind counts on its own, the back goes on from the front, a part without a number is left", all.ok && all.bad === 1 && all.parts === 7
    && same(numbers(all), { 8: "R1", 2: "R2", 1: "R4", 4: "TP1", 5: "J1", 7: "R5" }), all);
  check("locked parts keep theirs, and nobody gets it", same(numbers(run(h, { skipLocked: true, skip: "TP J" })), { 8: "R2", 2: "R3", 3: "R4", 7: "R5" }), run(h, { skipLocked: true, skip: "TP J" }));
  check("a pattern leaves alone what it matches", same(numbers(run(h, { skip: "TP*, J, R1*" })), { 2: "R2", 7: "R4" }), run(h, { skip: "TP*, J, R1*" }));
  check("front and back alone", same(numbers(run(h, { scope: "back" })), { 7: "R2" }) && !(7 in numbers(run(h, { scope: "front" }))), [run(h, { scope: "back" }), run(h, { scope: "front" })]);
  const some = run(h, { scope: "selection", kiids: [id(2), id(3 + 500)] });
  check("the selection: a part, and one whose text is selected", some.parts === 2 && same(numbers(some), { 2: "R2" }), some);
  check("going by the reference text", numbers(run(h, { by: "reference" }))[8] === "R4", run(h, { by: "reference" }));
  check("starts and prefixes", same(numbers(run(h, { frontStart: 10, backStart: 100, frontPrefix: "F_", backPrefix: "B_", skip: "TP J" })), { 8: "F_R10", 2: "F_R11", 3: "F_R12", 1: "F_R13", 7: "B_R100" }), run(h, { frontStart: 10, backStart: 100, frontPrefix: "F_", backPrefix: "B_", skip: "TP J" }));
  const p = load(part(1, "F_R3", 10, 10), part(2, "R4", 20, 10));
  check("a prefix is taken away", same(numbers(run(p, { frontPrefix: "F_", removeFrontPrefix: true })), { 1: "R1", 2: "R2" }), run(p, { frontPrefix: "F_", removeFrontPrefix: true }));
  const twice = load(part(1, "J1", 10, 10), part(2, "J1", 20, 10), part(3, "R5", 30, 10));
  const refused = run(twice, { skip: "J" });
  check("two that are left alone with one reference: refused, and named", !refused.ok && same(refused.duplicates, ["J1"]) && run(twice).ok, refused);
  for (const bad of [{ along: "x" }, { corner: "x" }, { scope: "x" }, { grid: -1 }, { frontStart: -1 }, { grid: "x" }]) if (run(h, bad).ok) check(`refuses ${S(bad)}`, false);
}

// ---- one op group that a second copy takes, and undo
{
  const h = load(...square, ...under);
  const b = core.loadBoard(core.collabSave(h), pro);
  const text = (x) => Buffer.from(core.collabSave(x)).toString("utf8");
  const before = text(h);
  const r = run(h, {}, false);
  core.collabApply(b, S(r.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after }))), false);
  check("one group, the same in a second copy", r.ops.length === 8 && text(h) === text(b) && /"C4"/.test(text(b)), r.ops.length);
  check("again: nothing to change", same(run(h, {}, false).ops, []) && run(h).parts === 8);
  core.collabApply(h, S([...r.ops].reverse().map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.before }))), false);
  check("undo brings the references back", text(h) === before);
}

// ---- projects: the schematic follows, and then neither has anything to tell the other
const only = { relink: false, processFootprints: false, processValues: false, processNetNames: false, processAttributes: false, processOtherFields: false, preferUnitSwaps: false, preferPinSwaps: false, processReferences: true };
for (const name of ["pic_programmer", "complex_hierarchy"]) {
  const dir = join(demos, name);
  const files = {};
  (function walk(d) {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(kicad_sch|kicad_pro|kicad_sym)$/.test(n)) files[relative(dir, p).split("\\").join("/")] = readFileSync(p);
    }
  })(dir);
  const read = (bytes, stem) => core.loadBoardNamed(bytes, files[`${name}.kicad_pro`], stem);
  const h = read(readFileSync(join(dir, `${name}.kicad_pcb`)), name);
  const peer = read(readFileSync(join(dir, `${name}.kicad_pcb`)), `${name}-peer`);
  const sch = core.schLoad(files, `${name}.kicad_sch`);
  const schematic = J(core.schReferences(sch));
  const refs = () => Object.fromEntries(J(core.schReferences(sch)).symbols.map((s) => [s.path, s.ref]));
  const was = refs();
  /** What Update PCB from Schematic would change now. */
  const toBoard = () => J(core.projectUpdatePcb(h, sch, "/fplib", S({ updateFields: false, replaceFootprints: false }), true)).report.filter((l) => l.severity === "action").map((l) => l.text);
  const wanted = toBoard();
  const r = run(h, { schematic }, false);
  const to = r.changes.map((c) => c.to);
  check(`${name}: parts get new references, each once`, r.ok && r.changes.length > 5 && new Set(to).size === to.length && !r.unknownSuffix, { ok: r.ok, error: r.error, n: r.changes?.length, unknown: r.unknownSuffix, parts: r.parts });
  const s = J(core.projectFollowReferences(h, sch, S(only), S(r.ops)));
  const now = refs();
  const moved = Object.keys(now).filter((p) => now[p] !== was[p]);
  check(`${name}: the schematic follows`, s.ok && moved.length >= r.changes.length && moved.every((p) => r.changes.some((c) => c.from === was[p] && c.to === now[p])), { ok: s.ok, error: s.error, moved: moved.length, changes: r.changes.length, notes: s.notes });
  const again = J(core.projectUpdateSchematic(sch, h, S(only), true));
  check(`${name}: nothing is left to update`, !again.report.some((l) => l.severity === "action" || l.severity === "error"), again.report.filter((l) => l.severity !== "info").slice(0, 5));
  const left = toBoard();
  check(`${name}: the nets named after pins have the schematic's new names`, !s.notes.length && left.length <= wanted.length, { notes: s.notes, before: wanted.length, now: left.length, some: left.slice(0, 5) });

  // Another copy takes the change with the refilled zones: the same board, and the same connections
  const unrouted = (x) => J(core.listRatsnest(x)).length;
  const filled = J(core.zoneRefillStale(h, S(s.ops), "[]"));
  core.collabApply(peer, S(filled.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after }))), false);
  const text = (x) => Buffer.from(core.collabSave(x)).toString("utf8");
  const counts = [unrouted(h), unrouted(peer), unrouted(read(core.collabSave(h), `${name}-read`))];
  check(`${name}: another copy has the same board and connections`, text(h) === text(peer) && counts.every((n) => n === counts[0]), { counts, same: text(h) === text(peer), zones: filled.ops.filter((o) => o.type === "ZONE").length });

  // A symbol that has no footprint on the board: its reference is not handed out
  const free = J(core.schReferences(sch));
  const kind = to.find((t) => /^R\d+$/.test(t)) ? "R" : to[0].replace(/\d+$/, "");
  for (const s of free.symbols) if (s.ref === `${kind}2`) s.path = "/00000000-0000-4000-8000-00000000ffff";
  const around = run(h, { schematic: free, corner: "bottomRight" });
  check(`${name}: a reference only the schematic has is left out`, around.ok && around.changes.length > 0 && !around.changes.some((c) => c.to === `${kind}2`), around.changes?.filter((c) => c.to === `${kind}2`));
}

if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(out, null, 1));
const good = out.checks.filter((c) => c.ok).length;
console.error(`${good}/${out.checks.length} checks passed`);
process.exit(good === out.checks.length ? 0 : 1);
