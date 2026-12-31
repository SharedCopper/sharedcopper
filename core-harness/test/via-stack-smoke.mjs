// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of pcbnew's microvia stacks (core-harness/src/via_stack.cpp and pcb_drawing.cpp's "viaStack", KiCad patch
// 0205) under Node, on a board with inner layers:
//   dialog   a board with no presets: the tool asks for the settings first; Cancel ends it, wrong ones are refused
//   stacked  a click places one microvia per layer step on one spot, with the net of the copper there, in one group
//   steps    a staggered stack goes hop by hop, a pitch apart, at 45 degrees (Ctrl: any angle); Backspace takes a hop back,
//            Esc drops it
//   presets  the preset asked for is the one placed; one whose layers this board does not have is refused with the reason
//   refused  not on another net's copper
//   edit     Properties of a placed stack: its style, its pitch, its layers; what the dialog refuses changes nothing
//   rebuild  Rebuild on a placed stack makes the same one again; Update All Tuning Patterns on a board that has some: each
//            is tuned anew in one step, its net as connected as before
//   create   Create Stack from Selection on loose microvias, and what does not make one
// Every edit made on "a" goes to "b", whose save must match, and its undo must give back the board as it was.
//
//   node via-stack-smoke.mjs <kicad-web-core.mjs> <board with inner layers>

import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const [modulePath, boardPath] = process.argv.slice(2);
if (!boardPath) {
  console.error("usage: node via-stack-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb>");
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
const MM = 1e6;
const checks = [];
const check = (name, ok, extra) => {
  checks.push(!!ok);
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(extra ?? {}).slice(0, 700)}`}`);
};
const bytes = (t) => new TextEncoder().encode(t);
const text = (h) => new TextDecoder().decode(core.collabSave(h));
const sha = (h) => createHash("sha256").update(core.collabSave(h)).digest("hex").slice(0, 16);

const pro = boardPath.replace(/\.kicad_pcb$/, ".kicad_pro");
const project = existsSync(pro) ? J(readFileSync(pro, "utf8")) : {};
const settings = ((project.board ??= {}).design_settings ??= {});
const via = { via_size: 0.3, via_drill: 0.1, use_netclass: false, filled: true, capped: false, pitch: 0 };
const PRESETS = [
  { name: "Straight", start_layer: "F.Cu", end_layer: "B.Cu", staggered: false, ...via },
  { name: "Stairs", start_layer: "F.Cu", end_layer: "B.Cu", staggered: true, ...via, pitch: 0.5 },
  { name: "Deep", start_layer: "F.Cu", end_layer: "In20.Cu", staggered: false, ...via },
];
const withPresets = (list) => {
  settings.via_stack_presets = list;
  return bytes(JSON.stringify(project));
};
const saved = text(core.loadBoard(readFileSync(boardPath), withPresets([])));
const load = (t, presets) => core.loadBoard(bytes(t), withPresets(presets));
const copper = [...saved.matchAll(/^\t\t\((\d+) "([^"]*\.Cu)" /gm)].map((m) => ({ id: Number(m[1]), name: m[2] }));
const front = copper.find((l) => l.name === "F.Cu"), back = copper.find((l) => l.name === "B.Cu");
const steps = copper.length - 1;
check("the board has inner layers", steps >= 3 && front && back, copper);

// Tracks to land on, and where no copper is known to be (tried one after another: the tool says when it may not)
const tracks = [...saved.matchAll(/^\t\(segment\n([\s\S]*?)^\t\)/gm)]
  .map((m) => {
    const at = (k) => new RegExp(`\\(${k} ([-\\d.]+) ([-\\d.]+)\\)`).exec(m[1]).slice(1).map((v) => +v * MM);
    return { start: at("start"), end: at("end"), layer: /\(layer "([^"]+)"/.exec(m[1])[1], net: /\(net (?:\d+ )?"?([^")]*)"?\)/.exec(m[1])[1] };
  })
  .map((t) => ({ ...t, len: Math.hypot(t.end[0] - t.start[0], t.end[1] - t.start[1]) }))
  .sort((a, b) => b.len - a.len);
const edge = [...saved.matchAll(/^\t\((?:footprint|via|segment)[^\n]*\n[\s\S]*?\(at ([-\d.]+) ([-\d.]+)/gm)].map((m) => [+m[1] * MM, +m[2] * MM]);
const box = [0, 1].map((i) => [Math.min(...edge.map((p) => p[i])), Math.max(...edge.map((p) => p[i]))]);
const spots = [];
for (let y = box[1][0]; y < box[1][1]; y += 2.5 * MM) for (let x = box[0][0]; x < box[0][1]; x += 2.5 * MM) spots.push([Math.round(x), Math.round(y)]);

let A, B, V, start;
const undoOf = (ops) => ops.toReversed().map((o) => ({ kind: { add: "remove", remove: "add" }[o.kind] ?? "modify", kiid: o.kiid, parent: o.parent, state: o.before }));
function open(t, presets) {
  if (V) (core.viewerFree(V), core.freeBoard(A), core.freeBoard(B)); // (large boards: they don't all fit)
  [A, B] = [load(t, presets), load(t, presets)];
  // (as the page has them: a grid, and lines at multiples of 45 degrees)
  const v = (V = core.viewerCreate(A, 1600, 1000));
  core.viewerZoomFit(v);
  core.viewerSetGrid(v, 50000, 50000, 0, 0, true, true);
  core.viewerConfigure(v, JSON.stringify({ lineAngles: "45" }));
  start = sha(A);
}
const share = (ops) => J(core.collabApply(B, JSON.stringify(ops.map((o) => ({ kind: o.kind, kiid: o.kiid, parent: o.parent, state: o.after })))));
const undo = (ops) => {
  for (const h of [A, B]) core.collabApply(h, JSON.stringify(undoOf(ops)));
};
/** Both copies the same after @a ops, then the board as it was. */
function settle(what, ops, keep = false) {
  const r = share(ops);
  check(`${what}: the other copy is the same`, r.ok !== false && sha(A) === sha(B), r);
  if (keep) return;
  undo(ops);
  check(`${what}: undone`, sha(A) === start && sha(B) === start);
}
const tool = (req) => J(core.pcbDrawTool(A, JSON.stringify(req)));
const send = (req) => J(core.pcbDrawEvent(A, JSON.stringify(req)));
const at = (type, [x, y], mods = 0) => send({ type, x, y, mods });
const act = (action) => send({ type: "action", action });
const answer = (req) => J(core.pcbDrawDialog(A, JSON.stringify(req)));
/** The microvias and tracks of the stack an edit left, from the board's text. */
function stackIn(t, kiid) {
  const gen = [...t.matchAll(/^\t\(generated\n([\s\S]*?)^\t\)/gm)].map((m) => m[1]).find((g) => (kiid ? g.includes(kiid) : g.includes("(type via_stack)")));
  if (!gen) return null;
  const ids = [...gen.slice(gen.indexOf("(members")).matchAll(/"([0-9a-f-]{36})"/g)].map((m) => m[1]);
  const items = [...t.matchAll(/^\t\((via|segment)\b[\s\S]*?^\t\)/gm)].filter((m) => ids.some((id) => m[0].includes(`(uuid "${id}")`)));
  const vias = items.filter((m) => m[1] === "via").map((m) => ({
    micro: /^\t\(via (?:micro|\n\s*\(type micro)/.test(m[0]) || /\(via micro/.test(m[0]),
    at: /\(at ([-\d.]+) ([-\d.]+)/.exec(m[0]).slice(1).map((v) => Math.round(+v * MM)),
    layers: [.../\(layers ([^)]*)\)/.exec(m[0])[1].matchAll(/"([^"]+)"/g)].map((l) => l[1]),
    size: Math.round(+/\(size ([\d.]+)/.exec(m[0])[1] * MM),
    net: /\(net (?:\d+ )?"?([^")]*)"?\)/.exec(m[0])?.[1] ?? "",
  }));
  return { kiid: /\(uuid "([^"]+)"/.exec(gen)[1], vias, tracks: items.length - vias.length };
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
/** Click @a at spots until one takes it: what the last click gave. */
function placeSomewhere(place) {
  for (const s of spots) {
    const r = place(s);
    if (r?.ops?.length) return { ...r, spot: s };
  }
  return null;
}

// ---- No presets: the dialog first
open(saved, []);
{
  let r = tool({ tool: "viaStack" });
  const d = r.dialog;
  check("dialog: asks for the settings", r.ok && r.tool === "viaStack" && d?.kind === "viaStack" && d.controls.startLayer === front.id, r);
  r = answer({ ok: false });
  check("dialog: Cancel ends the tool", r.ok && r.tool === "" && !r.ops?.length && sha(A) === start, r);
  r = tool({ tool: "viaStack" });
  const refused = answer({ ok: true, controls: { startLayer: front.id, endLayer: front.id } });
  check("dialog: the same layer twice is refused", !refused.ok && /must be different/.test(refused.error) && refused.dialog, refused);
  const pitch = answer({ ok: true, controls: { startLayer: front.id, endLayer: back.id, staggered: true, pitch: 0, viaSize: 300000, viaDrill: 100000 } });
  check("dialog: a staggered stack without a pitch is refused", !pitch.ok && /pitch/.test(pitch.error), pitch);
  const hole = answer({ ok: true, controls: { startLayer: front.id, endLayer: back.id, staggered: false, useNetclass: false, viaSize: 100000, viaDrill: 300000 } });
  check("dialog: a hole larger than its via is refused", !hole.ok && hole.error, hole);
  r = answer({ ok: true, controls: { startLayer: front.id, endLayer: copper.find((l) => l.name === "In1.Cu").id, staggered: false, useNetclass: false, viaSize: 300000, viaDrill: 100000 } });
  check("dialog: OK starts the tool", r.ok && r.tool === "viaStack" && !r.dialog, r);
  r = at("motion", spots[40]);
  check("dialog: one step is one via", r.preview?.stack?.length === 1 && r.preview.stack[0].size === 300000, r.preview);
  act("cancel");
}

// ---- Stacked
open(saved, PRESETS);
{
  let r = tool({ tool: "viaStack", preset: 0 });
  check("stacked: the presets are listed", r.ok && r.viaStack.preset === 0 && r.viaStack.presets.map((p) => p.available).join() === "true,true,false", r);
  r = at("motion", spots[40]);
  check(`stacked: ${steps} vias follow the pointer`, r.preview?.stack?.length === steps && new Set(r.preview.stack.map((v) => `${v.x},${v.y}`)).size === 1 && !r.inProgress, r.preview);
  r = placeSomewhere((s) => (at("motion", s), at("click", s)));
  const s = stackIn(text(A));
  check(
    "stacked: a click places it",
    r && s?.vias.length === steps && s.tracks === 0 && s.vias.every((v) => v.micro && v.size === 300000 && dist(v.at, s.vias[0].at) === 0) && s.vias[0].layers[0] === "F.Cu" && r.tool === "viaStack",
    { r: r?.message, s },
  );
  if (r) settle("stacked", r.ops);
  // On a track: its net, and its middle
  let on = null;
  for (const t of tracks.filter((x) => x.layer === "F.Cu" && x.net).slice(0, 40)) {
    const mid = [Math.round((t.start[0] + t.end[0]) / 2), Math.round((t.start[1] + t.end[1]) / 2)];
    at("motion", mid);
    const p = at("click", mid);
    if (p.ops?.length) {
      on = { t, ops: p.ops, s: stackIn(text(A)) };
      break;
    }
  }
  check("stacked: on a track it takes the track's net", on?.s?.vias.every((v) => v.net === on.t.net), on && { net: on.t.net, s: on.s });
  if (on) settle("stacked on a track", on.ops);
  // On another net's copper: two nets' tracks cross under it on different layers
  let refused = null;
  for (const t of tracks.filter((x) => x.layer === "B.Cu" && x.net).slice(0, 60)) {
    for (const f of tracks.filter((x) => x.layer === "F.Cu" && x.net && x.net !== t.net).slice(0, 300)) {
      const [x0, y0, x1, y1] = [...t.start, ...t.end], [x2, y2, x3, y3] = [...f.start, ...f.end];
      const den = (x0 - x1) * (y2 - y3) - (y0 - y1) * (x2 - x3);
      const u = ((x0 - x2) * (y2 - y3) - (y0 - y2) * (x2 - x3)) / den, v = -((x0 - x1) * (y0 - y2) - (y0 - y1) * (x0 - x2)) / den;
      if (!(u > 0.1 && u < 0.9 && v > 0.1 && v < 0.9)) continue;
      const p = [Math.round(x0 + u * (x1 - x0)), Math.round(y0 + u * (y1 - y0))];
      at("motion", p);
      refused = at("click", p);
      break;
    }
    if (refused) break;
  }
  check("refused: not on another net's copper", refused && /violates DRC/.test(refused.message ?? "") && !refused.ops?.length && refused.tool === "viaStack", refused);
  r = act("cancel");
  check("stacked: Esc ends the tool", r.tool === "" && sha(A) === start, r);
}

// ---- Staggered
{
  const off = (s, i, d = 0.5 * MM) => [s[0] + Math.round(i * d), s[1]];
  let r = tool({ tool: "viaStack", preset: 1 });
  check("steps: the other preset", r.ok && r.viaStack.preset === 1, r.viaStack);
  const s0 = spots[60];
  at("motion", s0);
  r = at("click", s0);
  check("steps: the first hop", r.inProgress && r.step === 1 && r.preview.stack.length === 2 && !r.ops?.length, r);
  const first = r.preview.stack[0];
  r = at("motion", [first.x + 5 * MM, first.y + 4.4 * MM]);
  let [a, b] = r.preview.stack;
  check("steps: the next is a pitch away at 45 degrees", Math.abs(dist([a.x, a.y], [b.x, b.y]) - 0.5 * MM) < 3 && Math.abs(b.x - a.x - (b.y - a.y)) < 3, r.preview);
  r = at("motion", [first.x + 5 * MM, first.y + 1.2 * MM], 1);
  [a, b] = r.preview.stack;
  const free = Math.abs((b.y - a.y) / (b.x - a.x) - 0.24) < 0.01;
  r = at("motion", [first.x + 5 * MM, first.y + 1.2 * MM], 2);
  [a, b] = r.preview.stack;
  check("steps: Ctrl takes any angle", free || Math.abs((b.y - a.y) / (b.x - a.x) - 0.24) < 0.01, r.preview);
  r = at("click", [first.x + 5 * MM, first.y]);
  check("steps: two hops", r.step === 2, r);
  r = act("deleteLastPoint");
  check("steps: Backspace takes a hop back", r.step === 1 && r.tool === "viaStack", r);
  r = act("deleteLastPoint");
  check("steps: and the first", !r.inProgress && r.tool === "viaStack", r);
  r = placeSomewhere((s) => {
    let q = act("deleteLastPoint");
    while (q.inProgress) q = act("deleteLastPoint");
    at("motion", s);
    q = at("click", s);
    const v = q.preview?.stack?.[0];
    for (let i = 1; i < steps; i++) {
      at("motion", off([v.x, v.y], i + 0.4));
      q = at("click", off([v.x, v.y], i + 0.4));
    }
    return q;
  });
  const s = stackIn(text(A));
  check(
    `steps: ${steps} hops and their tracks`,
    r && s?.vias.length === steps && s.tracks === steps - 1 && s.vias.every((v) => v.micro) && new Set(s.vias.map((v) => v.at.join())).size === steps,
    { r: r?.message, s },
  );
  if (r) settle("steps", r.ops);
  at("motion", s0);
  at("click", s0);
  r = act("cancel");
  check("steps: Esc drops what isn't finished", r.tool === "" && !r.ops?.length && sha(A) === start, r);
}

// ---- A preset for more layers than the board has
{
  const r = tool({ tool: "viaStack", preset: 2 });
  check("presets: layers this board does not have", !r.ok && /not present/.test(r.error), r);
}

// ---- Properties of a placed stack
{
  tool({ tool: "viaStack", preset: 0 });
  const placed = placeSomewhere((s) => (at("motion", s), at("click", s)));
  act("cancel");
  if (placed) {
    settle("edit: placed", placed.ops, true);
    const s = stackIn(text(A));
    const placedSha = sha(A);
    const kiid = s.kiid;
    const member = J(core.itemInfo(A, kiid));
    check("edit: the item says it is a stack", member?.viaStack?.kiid === kiid && !member.viaStack.member, member);
    const d = J(core.boardViaStackProperties(A, JSON.stringify({ kiid })));
    check("edit: its dialog", d.ok && d.kiid === kiid && d.preset === "Straight" && d.controls.viaSize === 300000 && d.controls.staggered === false && d.controls.endLayer === back.id, d);
    const set = (controls) => J(core.boardSetViaStackProperties(A, JSON.stringify({ kiid, controls })));
    const bad = set({ endLayer: front.id });
    check("edit: a wrong one changes nothing", !bad.ok && bad.error && sha(A) === placedSha, bad);
    const stepped = set({ staggered: true, pitch: 600000 });
    let now = stackIn(text(A), kiid);
    check("edit: staggered now", stepped.ok && now?.vias.length === steps && now.tracks === steps - 1 && Math.abs(dist(now.vias[0].at, now.vias[1].at) - 600000) < 3, { stepped: stepped.error, now });
    share(stepped.ops);
    const wider = set({ pitch: 900000, viaSize: 350000 });
    now = stackIn(text(A), kiid);
    const gaps = now?.vias.map((v) => Math.min(...now.vias.filter((w) => w !== v).map((w) => dist(v.at, w.at))));
    check("edit: a wider pitch and larger vias", wider.ok && gaps.every((g) => Math.abs(g - 900000) < 3) && now.vias.every((v) => v.size === 350000), { wider: wider.error, now });
    settle("edit", wider.ops, true);
    undo(wider.ops);
    undo(stepped.ops);
    check("edit: undone", sha(A) === placedSha && sha(B) === placedSha);
    undo(placed.ops);
    check("edit: and the stack", sha(A) === start && sha(B) === start);
  } else check("edit: a stack to edit", false);
}

// ---- Rebuild
{
  const command = (req) => J(core.boardCommand(A, JSON.stringify(req)));
  open(saved, PRESETS);
  tool({ tool: "viaStack", preset: 0 });
  const placed = placeSomewhere((s) => (at("motion", s), at("click", s)));
  act("cancel");
  const was = stackIn(text(A));
  if (was) {
    share(placed.ops);
    const before = sha(A);
    const r = command({ command: "rebuild", items: [was.kiid] });
    const now = stackIn(text(A), was.kiid);
    const places = (s) => JSON.stringify(s?.vias.map((v) => [v.at, v.size, v.layers, v.net]).sort());
    check("rebuild: the stack comes out the same", r.ok && places(now) === places(was) && now.tracks === was.tracks, { error: r.error, was, now });
    share(r.ops);
    check("rebuild: on the other copy too", sha(A) === sha(B));
    undo(r.ops);
    check("rebuild: undone", sha(A) === before && sha(B) === before);
    const other = command({ command: "rebuild", items: ["00000000-0000-0000-0000-000000000000"] });
    check("rebuild: an item that isn't there is refused", !other.ok && other.error, other);
  } else check("rebuild: a stack to rebuild", false);

  open(saved, PRESETS);
  const patterns = (t) => [...t.matchAll(/^\t\(generated\n([\s\S]*?)^\t\)/gm)].map((m) => m[1]).filter((g) => g.includes("(type tuning_pattern)"));
  const had = patterns(text(A));
  const open0 = J(core.listRatsnest(A, 0)).length;
  const t0 = performance.now();
  const { items } = J(core.boardGenerators(A));
  const steps = items.filter((i) => i.type === "tuning_pattern").map((i) => command({ command: "rebuild", items: [i.kiid] }));
  const apart = Math.round(performance.now() - t0);
  const r = J(core.boardMergeOps(A, JSON.stringify(steps.map((s) => s.ops ?? []))));
  const ms = Math.round(performance.now() - t0);
  const has = patterns(text(A));
  const uuid = (g) => /\(uuid "([^"]+)"/.exec(g)[1];
  const members = (g) => (g.slice(g.indexOf("(members")).match(/"[0-9a-f-]{36}"/g) ?? []).length;
  check("tuning: every pattern is there still, with its tracks", r.ok && steps.length === had.length && steps.every((s) => s.ok) && has.map(uuid).sort().join() === had.map(uuid).sort().join() && has.every((g) => members(g) > 0), { error: r.error ?? steps.find((s) => !s.ok)?.error, had: had.length, has: has.map(members) });
  check("tuning: nothing came apart", J(core.listRatsnest(A, 0)).length === open0, { open0, now: J(core.listRatsnest(A, 0)).length });
  console.error(`     ${had.length} tuning patterns in ${apart} ms, one edit of ${r.ops?.length} ops in ${ms - apart} ms`);
  if (r.ok) settle("tuning", r.ops);
}

// ---- Create Stack from Selection
{
  tool({ tool: "viaStack", preset: 0 });
  const placed = placeSomewhere((s) => (at("motion", s), at("click", s)));
  act("cancel");
  // The same vias, loose: the board's text without the generator around them
  const loose = text(A).replace(/^\t\(generated\n\t\t\(uuid "[^"]+"\)\n\t\t\(type via_stack\)[\s\S]*?^\t\)\n/m, "");
  const { vias } = stackIn(text(A)) ?? { vias: [] };
  const ids = [...text(A).matchAll(/^\t\(via micro\n[\s\S]*?^\t\)/gm)].filter((m) => vias.some((v) => m[0].includes(`(at ${v.at[0] / MM} ${v.at[1] / MM})`))).map((m) => /\(uuid "([^"]+)"/.exec(m[0])[1]);
  open(loose, PRESETS);
  check("create: the vias are loose", placed && ids.length === steps && !stackIn(text(A)), { ids: ids.length });
  const one = J(core.boardCreateViaStack(A, JSON.stringify({ kiids: ids.slice(0, 1) })));
  check("create: one via makes none", !one.ok && /two or more microvias/.test(one.error) && sha(A) === start, one);
  const made = J(core.boardCreateViaStack(A, JSON.stringify({ kiids: ids })));
  const s = stackIn(text(A), made.kiid);
  check("create: a stack of them", made.ok && s?.vias.length === steps, { made: made.error, s });
  if (made.ok) settle("create", made.ops);
}

const failed = checks.filter((c) => !c).length;
console.error(`${checks.length - failed}/${checks.length} checks passed`);
process.exit(failed ? 1 : 0);
