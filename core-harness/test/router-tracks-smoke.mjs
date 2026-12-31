// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of what the router does to tracks that are there (core-harness/src/router.cpp) under Node, on a board
// of its own:
//   settings  each of pcbnew's Interactive Router Settings goes on and off, and the gap for spreading is kept
//   optimize  pcbnew's Optimize Selected Track(s): fewer segments between the same ends; pairs, arcs, and locked tracks
//             are left out and counted
//   spread    pcbnew's Spread Tracks: the tracks move away by the gap, without a DRC error; a track with no room, a
//             click where the start was, and Esc change nothing
// Every edit made on "a" goes to "b", whose save must match, and its undo must give back the board as it was.
//
//   node router-tracks-smoke.mjs <kicad-web-core.mjs>

import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const [modulePath] = process.argv.slice(2);
if (!modulePath) {
  console.error("usage: node router-tracks-smoke.mjs <kicad-web-core.mjs>");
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

// ---- The board: a staircase on STEPS, a pair, an arc, a locked track, and five tracks side by side, BUS1 to BUS5
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const items = [];
const ids = {};
const track = (name, net, x1, y1, x2, y2, locked = false) => {
  const id = uuid();
  (ids[name] ??= []).push(id);
  items.push(`(segment (start ${x1} ${y1}) (end ${x2} ${y2}) (width 0.2)${locked ? " (locked yes)" : ""} (layer "F.Cu") (net "${net}") (uuid "${id}"))`);
};
for (let i = 0; i < 6; i++) {
  track("steps", "STEPS", 10 + i, 10 + i, 11 + i, 10 + i);
  track("steps", "STEPS", 11 + i, 10 + i, 11 + i, 11 + i);
}
track("pair", "USB_P", 10, 30, 20, 30);
track("pair", "USB_N", 10, 30.5, 20, 30.5);
track("arc", "ARC", 30, 10, 30, 14);
ids.arc.push(uuid());
items.push(`(arc (start 30 14) (mid 30.585786 15.414214) (end 32 16) (width 0.2) (layer "F.Cu") (net "ARC") (uuid "${ids.arc[1]}"))`);
track("locked", "LOCKED", 40, 10, 41, 10, true);
track("locked", "LOCKED", 41, 10, 41, 11, true);
for (let i = 1; i <= 5; i++) track(`bus${i}`, `BUS${i}`, 10, 40 + i * 0.5, 50, 40 + i * 0.5);
// (tracks with no room: a wall around them)
track("tight1", "TIGHT1", 10, 60, 50, 60);
track("tight2", "TIGHT2", 10, 60.5, 50, 60.5);
for (const w of [[9.5, 59.5, 50.5, 59.5], [50.5, 59.5, 50.5, 61], [50.5, 61, 9.5, 61], [9.5, 61, 9.5, 59.5]]) track("wall", "WALL", ...w, true);
const board = `(kicad_pcb (version 20241229) (generator "pcbnew") (generator_version "9.0") (general (thickness 1.6)) (paper "A4")
(layers (0 "F.Cu" signal) (2 "B.Cu" signal) (9 "F.Adhes" user) (13 "F.Paste" user) (5 "F.SilkS" user) (1 "F.Mask" user) (25 "Edge.Cuts" user) (31 "F.CrtYd" user) (35 "F.Fab" user))
(setup (pad_to_mask_clearance 0))
(gr_rect (start 5 5) (end 55 62) (stroke (width 0.1) (type default)) (fill no) (layer "Edge.Cuts") (uuid "${uuid()}"))
${items.join("\n")}
)`;

const bytes = new TextEncoder().encode(board);
const A = core.loadBoard(bytes, new Uint8Array());
const B = core.loadBoard(core.collabSave(A), new Uint8Array());
core.viewerCreate(A, 900, 600);
const text = (h) => new TextDecoder().decode(core.collabSave(h));
const sha = (h) => createHash("sha256").update(core.collabSave(h)).digest("hex").slice(0, 16);
const segments = (h, net) =>
  [...text(h).matchAll(/\(segment\s+\(start (\S+) (\S+)\)\s+\(end (\S+) (\S+)\)[\s\S]*?\(net "([^"]*)"\)/g)].filter((m) => m[5] === net).map((m) => m.slice(1, 5).map(Number));
const share = (ops) => J(core.collabApply(B, JSON.stringify(ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after })))));
const undoOf = (ops) => ops.toReversed().map((o) => ({ kind: { add: "remove", remove: "add" }[o.kind] ?? "modify", kiid: o.kiid, state: o.before }));
const undo = (ops) => {
  for (const h of [A, B]) core.collabApply(h, JSON.stringify(undoOf(ops)));
};
const start = sha(A);
check("load: both copies are the same", start === sha(B));
const info = () => J(core.routerInfo(A));
const configure = (c) => J(core.routerConfigure(A, JSON.stringify(c)));

// ---- Settings
{
  const before = info();
  const names = Object.keys(before.settings);
  check("settings: the twelve of pcbnew's dialog", names.length === 12, names);
  const flipped = Object.fromEntries(names.map((k) => [k, !before.settings[k]]));
  configure({ settings: flipped });
  const after = info().settings;
  const wrong = names.filter((k) => after[k] !== flipped[k]);
  check("settings: each goes the other way", !wrong.length, { wrong, after });
  configure({ mode: "highlight", settings: { freeAngle: true, allowViolations: true } });
  check("settings: free angle in Highlight collisions", info().settings.freeAngle && info().settings.allowViolations, info().settings);
  configure({ mode: before.state.mode, settings: before.settings, spreadDistance: 600000 });
  check("settings: and back, with the gap for spreading", JSON.stringify(info().settings) === JSON.stringify(before.settings) && info().spreadDistance === 600000, info());
  configure({ spreadDistance: -5 });
  check("settings: no gap below nothing", info().spreadDistance === 0, info().spreadDistance);
}

// ---- Optimize
{
  let r = J(core.routerOptimizeSelected(A, JSON.stringify([ids.steps[0]])));
  const now = segments(A, "STEPS");
  const ends = now.flatMap(([a, b, c, d]) => [`${a},${b}`, `${c},${d}`]);
  check("optimize: one track of the staircase makes the whole line simpler", r.ok && r.optimized.lines === 1 && now.length < 12 && ends.includes("10,10") && ends.includes("16,16"), { r: r.optimized, error: r.error, now });
  const s = share(r.ops ?? []);
  check("optimize: the other copy is the same", s.ok !== false && sha(A) === sha(B), s);
  undo(r.ops ?? []);
  check("optimize: undone", sha(A) === start && sha(B) === start);
  r = J(core.routerOptimizeSelected(A, JSON.stringify([...ids.pair, ids.arc[0], ...ids.locked, ...ids.bus1])));
  check("optimize: a pair, a line with an arc, and locked tracks are left out", r.ok && !r.ops?.length && r.optimized.lines === 0 && r.optimized.pairs === 2 && r.optimized.arcs === 1 && r.optimized.locked === 2, r.optimized);
  check("optimize: with nothing to do, nothing changes", sha(A) === start);
}

// ---- Spread
{
  const at = (fn, x, y) => J(core[fn](A, x * MM, y * MM, ...(fn === "routerStart" ? [-1, 0] : [0])));
  let r = J(core.routerSpreadTracks(A, JSON.stringify(ids.steps.map(() => "no such"))));
  check("spread: no tracks is an error", !r.ok && r.error, r);
  r = J(core.routerSpreadTracks(A, JSON.stringify(ids.locked)));
  check("spread: neither are locked ones", !r.ok && /locked/.test(r.error), r);

  configure({ spreadDistance: 600000 });
  r = J(core.routerSpreadTracks(A, JSON.stringify([...ids.bus4, ...ids.bus5])));
  check("spread: it waits for the track to move away from", r.ok && r.state.spread && r.state.spreadCount === 2 && !r.state.routing, r.state);
  r = at("routerStart", 25, 35);
  check("spread: a click beside every track is an error, and it still waits", !r.ok && info().state.spread, r);
  r = at("routerStart", 20, 41.5);
  check("spread: it starts on the track", r.ok && r.state.routing && r.state.spread && !r.state.spreadBlocked, r.state);
  r = at("routerClick", 20, 41.5);
  check("spread: a second click there isn't the end", r.ok && r.state.routing && !r.ops, r.state);
  r = at("routerMove", 40, 41.5);
  check("spread: the tracks are shown where they go", r.ok && r.state.preview.tracks.length >= 3 && !r.state.spreadBlocked, { n: r.state.preview?.tracks.length, blocked: r.state.spreadBlocked });
  const moved = at("routerClick", 40, 41.5);
  // (halfway along: the tracks there, from the top)
  const at30 = (net) => segments(A, net).filter(([x1, y1, x2, y2]) => y1 === y2 && Math.min(x1, x2) < 30 && Math.max(x1, x2) > 30).map((s) => s[1]);
  const ys = ["BUS1", "BUS2", "BUS3", "BUS4", "BUS5"].map((net) => at30(net)[0]);
  const gaps = ys.slice(1).map((y, i) => y - ys[i] - 0.2);
  check("spread: they are the gap apart, and the others stay", moved.ok && gaps.slice(2).every((g) => Math.abs(g - 0.6) < 0.01) && gaps.slice(0, 2).every((g) => Math.abs(g - 0.3) < 0.001), { error: moved.error, ys, gaps });
  check("spread: it is over", !moved.state.spread && !moved.state.routing, moved.state);
  const s = share(moved.ops ?? []);
  check("spread: the other copy is the same", moved.ops?.length > 0 && s.ok !== false && sha(A) === sha(B), s);
  check("spread: each track is still one line", ["BUS4", "BUS5"].every((net) => {
    const count = new Map();
    for (const [a, b, c, d] of segments(A, net)) for (const k of [`${a},${b}`, `${c},${d}`]) count.set(k, (count.get(k) ?? 0) + 1);
    return [...count.values()].filter((v) => v === 1).length === 2;
  }));
  undo(moved.ops ?? []);
  check("spread: undone", sha(A) === start && sha(B) === start);

  J(core.routerSpreadTracks(A, JSON.stringify(ids.tight2)));
  configure({ spreadDistance: 5000000 });
  at("routerStart", 20, 60);
  r = at("routerMove", 40, 60);
  check("spread: with no room it says so", r.ok && r.state.spreadBlocked, r.state);
  r = at("routerClick", 40, 60);
  check("spread: and a click there isn't the end", r.ok && r.state.routing && !r.ops, r.state);
  r = J(core.routerCancel(A));
  check("spread: Esc changes nothing", r.ok && !r.state.spread && !r.ops?.length && sha(A) === start, r.state);
  J(core.routerSpreadTracks(A, JSON.stringify(ids.bus2)));
  r = J(core.routerCancel(A));
  check("spread: nor before the first click", r.ok && !r.state.spread && sha(A) === start, r.state);
  r = at("routerStart", 45, 20);
  check("spread: and the next route is a route", r.ok && r.state.routing && !r.state.spread, r);
  J(core.routerCancel(A));
}

console.error(`${checks.filter(Boolean).length}/${checks.length} checks passed`);
process.exit(checks.every(Boolean) ? 0 : 1);
