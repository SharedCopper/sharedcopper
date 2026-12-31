// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of pcbnew's bulk edits (core-harness/src/bulk_edit.cpp) under Node, on a board with inner layers:
//   counts   a dry run changes nothing and says how many items the edit takes
//   pads     Remove Unused Pads: the pads and vias it says, once (a second run finds none), and Restore All Pads
//   swap     Swap Layers: two layers trade what is on them, footprints and through vias stay, and swapping again brings
//            the board back; both layers' items on one
//   delete   Global Deletions: each kind, one layer, locked items stay unless asked for, and everything, with no empty
//            groups left
//   models   Embed 3D Models: the files given go into the board once each, two that differ get two names
// Every edit made on "a" goes to "b", whose save must match, and its undo must give back the board as it was.
//
//   node bulk-edit-smoke.mjs <kicad-web-core.mjs> <board with inner layers>

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const [modulePath, boardPath] = process.argv.slice(2);
if (!boardPath) {
  console.error("usage: node bulk-edit-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb>");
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
  checks.push(!!ok);
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(extra ?? {}).slice(0, 700)}`}`);
};
const text = (h) => new TextDecoder().decode(core.collabSave(h));
const saved = text(core.loadBoard(readFileSync(boardPath), null));
const load = () => core.loadBoard(new TextEncoder().encode(saved), null);
const A = load(), B = load();
const sha = (h) => createHash("sha256").update(core.collabSave(h)).digest("hex").slice(0, 16);
const start = sha(A);
check("both copies start the same", start === sha(B));

const copper = [...saved.matchAll(/^\t\t\((\d+) "([^"]*\.Cu)" /gm)].map((m) => ({ id: Number(m[1]), name: m[2] }));
const front = copper.find((l) => l.name === "F.Cu");
const back = copper.find((l) => l.name === "B.Cu");
check("the board has inner layers", copper.length > 2 && front && back, copper);

const call = (fn, request) => J(core[fn](A, JSON.stringify(request)));
/** The board's items as text, by kind. */
const parts = (t, kind) => [...t.matchAll(new RegExp(`^\\t\\(${kind}\\b[\\s\\S]*?^\\t\\)`, "gm"))].map((m) => m[0]);
const on = (item, layer) => new RegExp(`^\\t\\t\\((?:layer|layers)[^)]*"${layer.replace(".", "\\.")}"`, "m").test(item);
const undoOf = (ops) => ops.toReversed().map((o) => ({ kind: { add: "remove", remove: "add" }[o.kind] ?? "modify", kiid: o.kiid, parent: o.parent, state: o.before }));

/** Do it, share it, look at it, and take it back. */
function edit(what, fn, request, look) {
  const dry = call(fn, { ...request, dryRun: true });
  check(`${what}: a dry run changes nothing`, dry.ok && dry.count > 0 && !dry.ops.length && sha(A) === start, { ok: dry.ok, error: dry.error, count: dry.count });
  const r = call(fn, request);
  check(`${what}: takes what it said (${r.count})`, r.ok && r.count === dry.count && r.ops.length > 0, { ok: r.ok, error: r.error, count: r.count, dry: dry.count });
  if (!r.ok) return;
  const applied = J(core.collabApply(B, JSON.stringify(r.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, parent: o.parent, state: o.after })))));
  check(`${what}: the other copy is the same`, applied.ok !== false && sha(A) === sha(B), applied);
  look?.(text(A), r);
  for (const h of [A, B]) core.collabApply(h, JSON.stringify(undoOf(r.ops)));
  check(`${what}: undone`, sha(A) === start && sha(B) === start);
}

// ---- Remove Unused Pads
const all = { pads: true, vias: true, keepOutside: true };
edit("unused pads", "boardRemoveUnusedPads", all, (t, r) => {
  check("unused pads: said in the file", (t.match(/\(remove_unused_layers yes\)/g) ?? []).length >= r.count && (t.match(/\(keep_end_layers yes\)/g) ?? []).length >= r.count);
  check("unused pads: a second time there are none", call("boardRemoveUnusedPads", { ...all, dryRun: true }).count === 0);
  check("unused pads: all can be restored", call("boardRemoveUnusedPads", { ...all, restore: true, dryRun: true }).count >= r.count);
});
edit("unused pads, outside too", "boardRemoveUnusedPads", { ...all, vias: false, keepOutside: false });
const one = parts(saved, "footprint").find((f) => /\(pad "[^"]*" thru_hole/.test(f));
edit("unused pads of one part", "boardRemoveUnusedPads", { ...all, selected: [/\(uuid "([^"]+)"/.exec(one)[1]] }, (t, r) =>
  check("unused pads of one part: only its own", r.count === (one.match(/\(pad "[^"]*" thru_hole/g) ?? []).length, r.count),
);

// ---- Swap Layers
const segments = (t, layer) => parts(t, "segment").filter((s) => on(s, layer)).length;
const was = { front: segments(saved, "F.Cu"), back: segments(saved, "B.Cu") };
const swap = { layers: [[front.id, back.id], [back.id, front.id]] };
edit("swap layers", "boardSwapLayers", swap, (t) => {
  check("swap layers: the tracks trade layers", was.front !== was.back && segments(t, "F.Cu") === was.back && segments(t, "B.Cu") === was.front, was);
  check("swap layers: footprints stay", JSON.stringify(parts(t, "footprint")) === JSON.stringify(parts(saved, "footprint")));
  const again = call("boardSwapLayers", swap);
  check("swap layers: again brings the tracks back", again.ok && segments(text(A), "F.Cu") === was.front);
  core.collabApply(A, JSON.stringify(undoOf(again.ops)));
});
edit("two layers on one", "boardSwapLayers", { layers: [[front.id, back.id]] }, (t) =>
  check("two layers on one: all there", segments(t, "F.Cu") === 0 && segments(t, "B.Cu") === was.front + was.back),
);
check("swap layers: nothing to move", call("boardSwapLayers", { layers: [] }).count === 0 && sha(A) === start);
check("swap layers: a layer that isn't copper is refused", !call("boardSwapLayers", { layers: [[front.id, 25]] }).ok);

// ---- Global Deletions
const teardrop = /\(teardrop\s/;
const kinds = {
  tracks: (t) => parts(t, "segment").length + parts(t, "arc").length,
  vias: (t) => parts(t, "via").length,
  zones: (t) => parts(t, "zone").filter((z) => !teardrop.test(z)).length,
  footprints: (t) => parts(t, "footprint").length,
  teardrops: (t) => parts(t, "zone").filter((z) => teardrop.test(z)).length,
};
for (const [kind, count] of Object.entries(kinds)) {
  if (!count(saved)) continue;
  edit(`delete ${kind}`, "boardGlobalDeletions", { what: [kind], locked: true }, (t) => {
    check(`delete ${kind}: none left`, count(t) === 0, count(t));
    // (Teardrops go with what they are on)
    const others = Object.entries(kinds).filter(([k]) => k !== kind && k !== "teardrops");
    check(`delete ${kind}: nothing else`, others.every(([, n]) => n(t) === n(saved)), Object.fromEntries(others.map(([k, n]) => [k, [n(saved), n(t)]])));
  });
}
edit("delete graphics and text", "boardGlobalDeletions", { what: ["graphics", "text"], locked: true }, (t) =>
  check(
    "delete graphics and text: both, not the outline",
    !parts(t, "gr_text").length && parts(t, "gr_(?:line|arc|circle|rect|poly)").every((s) => /^\t\t\(layers? [^)]*(Edge\.Cuts|\.Cu)"/m.test(s)),
  ),
);
edit("delete tracks on a layer", "boardGlobalDeletions", { what: ["tracks"], locked: true, layer: back.id }, (t) =>
  check("delete tracks on a layer: only there", segments(t, "B.Cu") === 0 && segments(t, "F.Cu") === was.front),
);
{
  const footprints = parts(saved, "footprint");
  const locked = footprints.filter((f) => /^\t\t\(locked yes\)/m.test(f)).length;
  const r = call("boardGlobalDeletions", { what: ["footprints"], locked: false, dryRun: true });
  check(`locked parts stay (${locked})`, r.left === locked && r.count === footprints.length - locked, { count: r.count, left: r.left, locked });
}
const ALL = ["segment", "arc", "via", "zone", "footprint", "group", "generated", "gr_\\w+", "dimension"];
edit("delete everything", "boardGlobalDeletions", { everything: true, locked: true }, (t) =>
  check("delete everything: nothing left", !ALL.some((k) => parts(t, k).length), ALL.map((k) => parts(t, k).length)),
);
check("nothing chosen, nothing deleted", call("boardGlobalDeletions", { what: [], locked: true }).count === 0 && sha(A) === start);

// ---- Embed 3D Models: the files come with the request
{
  const list = call("boardEmbedModels", { dryRun: true });
  const named = (t) => [...t.matchAll(/^\t\t\(model "([^"]+)"/gm)].map((m) => m[1]);
  const outside = named(saved).filter((n) => !n.startsWith("kicad-embed://"));
  check("models: listed, changing nothing", list.ok && !list.ops.length && sha(A) === start && list.models.length === new Set(outside).size, { listed: list.models?.length, named: new Set(outside).size });
  if (list.models.length >= 4) {
    const file = (name, holds) => ({ name, data: Buffer.from(`ISO-10303-21; ${holds}`).toString("base64") });
    const [m1, m2, m3, m4, ...rest] = list.models.map((m) => m.file);
    const parts = [[m1, [file("same.step", "one")]], [m2, [file("same.step", "two")]], [m3, [file("same.step", "one")]], [m4, [file("pair.wrl", "a"), file("pair.step", "b")]]];
    const r = call("boardEmbedModels", { models: parts.map(([file, parts]) => ({ file, parts })) });
    check(`models: embedded (${r.count})`, r.ok && r.count > 0 && r.ops.length > 0, { ok: r.ok, error: r.error, count: r.count });
    const t = text(A);
    const want = new Map([[m1, "same.step"], [m2, "same_2.step"], [m3, "same.step"], [m4, "pair.wrl"]].map(([m, f]) => [m, `kicad-embed://${f}`]));
    check("models: the footprints use them, two files of one name apart, the others as they were", JSON.stringify(named(t)) === JSON.stringify(named(saved).map((n) => want.get(n) ?? n)), { rest: rest.length });
    const files = [...t.matchAll(/^\t\t\t\(name "([^"]+)"\)/gm)].map((m) => m[1]);
    check("models: each file once", ["same.step", "same_2.step", "pair.wrl", "pair.step"].every((f) => files.filter((g) => g === f).length === 1), files);
    const applied = J(core.collabApply(B, JSON.stringify(r.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, parent: o.parent, state: o.after })))));
    check("models: the other copy is the same", applied.ok !== false && sha(A) === sha(B), applied);
    for (const h of [A, B]) core.collabApply(h, JSON.stringify(undoOf(r.ops)));
    check("models: undone", sha(A) === start && sha(B) === start);
  }
  check("models: a file with no name is refused", !call("boardEmbedModels", { models: [{ file: list.models[0]?.file, parts: [{ name: "", data: "" }] }] }).ok || !list.models.length);
}

const failed = checks.filter((ok) => !ok).length;
console.error(`${checks.length - failed}/${checks.length} passed`);
process.exit(failed ? 1 : 0);
