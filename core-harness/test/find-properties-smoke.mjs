// SPDX-License-Identifier: AGPL-3.0-or-later
// Find by Properties and Match Properties (core-harness/src/properties_tools.cpp) under Node, on whole boards, for up to
// three items of every kind a board has:
//   find    the items with the same value of each property have the item itself among them, and all have that value; the
//           ones with another value are the rest of its kind; and the expression made of either search finds the same items
//   lists   layers, nets, pad shapes, and fonts have their choices, one of which is the value
//   names   every name offered for an expression is one KiCad's evaluator takes
//   match   what an item has goes to another of its kind: one op group, which another copy takes and an undo takes back;
//           a second time there is nothing to change; an item that is no target is left alone
//
//   node find-properties-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb>...

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, ...boards] = process.argv.slice(2);
if (!boards.length) {
  console.error("usage: node find-properties-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb>...");
  process.exit(2);
}
const { default: start } = await import(pathToFileURL(modulePath).href);
const core = await start();
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, "MaximumThreads=8\n");
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
}
core.init("{}");

const J = JSON.parse;
let failed = 0, passed = 0;
const check = (name, ok, extra) => {
  if (ok) passed++;
  else failed++;
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(extra ?? {}).slice(0, 1500)}`}`);
};
const EACH = 3;
const TOP = "segment|arc|via|zone|footprint|gr_line|gr_rect|gr_arc|gr_circle|gr_poly|gr_curve|gr_text|gr_text_box|dimension|target|image|barcode|table|point";
const INNER = "pad|property|fp_text|fp_line|fp_circle|fp_poly|fp_arc|fp_text_box";

for (const path of boards) {
  const name = basename(path, ".kicad_pcb");
  // (from one save: what the file leaves out gets the same IDs in both)
  const saved = new TextDecoder().decode(core.collabSave(core.loadBoard(readFileSync(path), null)));
  const A = core.loadBoard(new TextEncoder().encode(saved), null);
  const B = core.loadBoard(new TextEncoder().encode(saved), null);
  core.viewerCreate(A, 1200, 900);
  const sha = (h) => createHash("sha256").update(core.collabSave(h)).digest("hex").slice(0, 16);
  const start = sha(A);

  /** Items by kind, as the file calls them. */
  const kinds = new Map();
  for (const [, , kind, block] of saved.matchAll(new RegExp(`^(\\t\\t?)\\((${TOP}|${INNER})\\b([\\s\\S]*?)^\\1\\)`, "gm"))) {
    // (a match takes all of the block, so what is in footprints is looked for inside)
    const add = (k, id) => id && kinds.set(k, [...(kinds.get(k) ?? []), id]);
    if (kind === "footprint") {
      add(kind, /^\t\t\(uuid "([^"]+)"/m.exec(block)?.[1]);
      for (const [, k, b] of block.matchAll(new RegExp(`^\\t\\t\\((${INNER})\\b([\\s\\S]*?)^\\t\\t\\)`, "gm"))) add(k, /^\t\t\t\(uuid "([^"]+)"/m.exec(b)?.[1]);
    } else add(kind, /^\t\t\(uuid "([^"]+)"/m.exec(block)?.[1]);
  }

  const find = (request) => J(core.boardFindByProperties(A, JSON.stringify(request)));
  const found = (request) => {
    const r = find({ ...request, select: true });
    return { ...r, items: [...(r.selection ?? [])].sort().join() };
  };
  const valueOf = (kiid, property) => J(core.boardItemProperties(A, JSON.stringify([kiid]))).properties?.find((p) => p.name === property)?.value;

  const wrong = [], queries = new Set();
  let searches = 0;
  const left = new Set();
  for (const [kind, ids] of kinds) {
    for (const kiid of ids.slice(0, EACH)) {
      const { ok, properties, error } = J(core.boardItemProperties(A, JSON.stringify([kiid])));
      if (!ok) {
        wrong.push({ kind, kiid, error });
        continue;
      }
      const all = find({ like: [kiid] }).count;
      for (const p of properties) {
        const same = found({ like: [kiid], same: [p.name] });
        const other = find({ like: [kiid], different: [p.name] });
        searches += 2;
        if (!same.ok || !same.items.includes(kiid) || same.count + other.count > all) wrong.push({ kind, property: p.name, value: p.value, all, same: same.count, other: other.count, error: same.error ?? other.error });
        else if (same.count < 200 && same.selection.slice(0, 5).some((k) => JSON.stringify(valueOf(k, p.name)) !== JSON.stringify(p.value))) wrong.push({ kind, property: p.name, value: p.value, notSame: true });
        for (const r of [same, other]) {
          if (r.skipped?.length) {
            left.add(p.name);
            continue;
          }
          searches++;
          queries.add(r.query);
          const by = find({ query: r.query });
          // (the language has the net of a hole, which can't have one, and a field that a part doesn't have, as "")
          const without = (p.name === "Net" || p.group === "Fields") && r === other ? all - same.count - other.count : 0;
          if (!by.ok || (by.count !== r.count && by.count !== r.count + without)) wrong.push({ kind, property: p.name, value: p.value, query: r.query, expected: r.count, count: by.count, error: by.error });
        }
      }
    }
  }
  check(`${name}: ${searches} searches of ${[...kinds.keys()].join(", ")}: by property, and as an expression`, !wrong.length && searches > 100, { wrong: wrong.length, first: wrong.slice(0, 8) });
  console.error(`    ${queries.size} expressions, such as ${[...queries].slice(3, 6).join(" | ")}`);
  if (left.size) console.error(`    left out of expressions: ${[...left].join(", ")}`);

  // ---- The names offered
  const names = J(core.boardExpressionNames(A));
  const refused = names.properties.filter((n) => !find({ query: `A.${n} == A.${n}`, check: true }).ok);
  check(`${name}: ${names.properties.length} names and ${names.functions.length} functions to choose from`, names.ok && !refused.length && names.properties.includes("Width") && names.functions.length > 10, { refused });
  check(`${name}: a mistake is told`, [find({ query: "A.Width <" }), find({ query: "A.Nonsense == 1" }), find({ query: "A.Width == " , check: true })].every((r) => r.ok === false && r.error), {
    unfinished: find({ query: "A.Width <" }), unknown: find({ query: "A.Nonsense == 1" }) });

  // ---- Match Properties
  const to = (ops) => JSON.stringify(ops.map((o) => (o.kind === "remove" ? { kind: "remove", kiid: o.kiid } : { kind: o.kind, kiid: o.kiid, state: o.after })));
  const matched = [], idle = [];
  for (const [kind, ids] of kinds) {
    const info = J(core.boardMatchInfo(A, ids[0]));
    if (!info.ok || ids.length < 2) continue;
    const keys = info.properties.map((p) => p.key);
    // The first two that differ in something
    const target = ids.slice(1, 200).find((kiid) => {
      const r = J(core.boardMatchApply(A, JSON.stringify({ source: ids[0], targets: [kiid], keys })));
      if (r.ok && r.changed) matched.push({ kind, r });
      else if (r.ops?.length) idle.push({ kind, kiid, ops: r.ops.map((o) => `${o.kind} ${o.type}`) });
      return r.ok && r.changed;
    });
    if (!target) continue;
    const { r } = matched.at(-1);
    const applied = J(core.collabApply(B, to(r.ops), false));
    const alike = sha(A) === sha(B);
    const again = J(core.boardMatchApply(A, JSON.stringify({ source: ids[0], targets: [target], keys })));
    const itself = J(core.boardMatchApply(A, JSON.stringify({ source: ids[0], targets: [ids[0]], keys })));
    const back = [...r.ops].reverse().map((o) => (o.kind === "add" ? { kind: "remove", kiid: o.kiid } : { kind: o.kind === "remove" ? "add" : "modify", kiid: o.kiid, state: o.before }));
    for (const h of [A, B]) core.collabApply(h, JSON.stringify(back), false);
    check(`${name}: ${info.kind}: ${keys.length} properties from one ${kind} to another; once; the other copy has it; undone`,
      r.changed === 1 && applied.ok && alike && again.ok && !again.changed && !itself.changed && sha(A) === start && sha(B) === start,
      { ops: r.ops.map((o) => `${o.kind} ${o.type}`), applied: applied.ok, alike, again: again.changed, itself, undone: [sha(A) === start, sha(B) === start], message: r.message });
  }
  check(`${name}: where nothing changes, nothing is edited`, !idle.length, idle.slice(0, 5));
  // ---- What can be chosen
  const list = (kind, property) => {
    for (const kiid of kinds.get(kind).slice(0, 50)) {
      const p = J(core.boardItemProperties(A, JSON.stringify([kiid]))).properties.find((p) => p.name === property);
      if (p) return p;
    }
  };
  const [layer, net, shape, font] = kinds.has("pad") ? [list("footprint", "Layer"), list("pad", "Net"), list("pad", "Pad Shape"), list("property", "Font")] : [];
  if (kinds.has("pad")) check(`${name}: layers, nets, pad shapes, and fonts are lists, with the value in them`,
    [layer, net, shape, font].every((p) => p?.type === "enum" && p.choices.length && p.choices.some((c) => c.value === p.value)), { layer, net: net?.type, shape, font });

  // ---- And chosen: by its value, or by its name
  if (kinds.has("segment")) {
    const kiids = [kinds.get("segment")[0]], layer = list("segment", "Layer"), other = layer.choices.find((c) => c.value !== layer.value);
    const set = (value) => J(core.boardSetItemProperties(A, JSON.stringify({ kiids, values: { Layer: value } })));
    const sets = [set(other.value), list("segment", "Layer").value, set(layer.choices.find((c) => c.value === layer.value).label), list("segment", "Layer").value];
    check(`${name}: a track's layer by its value, and by its name; no other`, sets[0].ok && sets[1] === other.value && sets[2].ok && sets[3] === layer.value && !set("Nowhere").ok && sha(A) === start, sets.map((x) => x?.error ?? x?.ok ?? x));
  }

  check(`${name}: something was matched`, matched.length > 0, { kinds: [...kinds].map(([k, i]) => `${k} ${i.length}`) });
  const pad = kinds.get("pad")?.[0], track = kinds.get("segment")?.[0];
  if (pad && track) {
    const { properties } = J(core.boardMatchInfo(A, track));
    const r = J(core.boardMatchApply(A, JSON.stringify({ source: track, targets: [kinds.get("footprint")[0]], keys: properties.map((p) => p.key) })));
    check(`${name}: a footprint takes nothing from a track`, !r.changed && sha(A) === start, r);
  }
}

console.error(`${passed} of ${passed + failed} checks passed`);
process.exit(failed ? 1 : 0);
