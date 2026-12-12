// SPDX-License-Identifier: AGPL-3.0-or-later
// The length tuning tools (core-harness/src/pcb_drawing.cpp: pcbnew's PlaceTuningPattern() driven one event per
// call, the board's GENERATOR_TOOL laying the patterns out) under Node, no browser. One core holds three copies
// of a board, "server", "a" (with a viewer: the drawing tools need one) and "b", as router-smoke.mjs does. For
// Tune Length of a Single Track, of a Differential Pair, and Tune Skew of a Differential Pair, on the longest
// segment of a net (of a pair) that is in no group and has room beside its second half for meanders:
//   the track under the pointer (at the segment's middle: pcbnew picks the candidate whose center is nearest) is
//   picked; the first click starts the pattern; the length read at once is the track's; the settings dialog's OK
//   sets a target 2 mm longer (amplitude at most 0.8 mm); the pattern stretched along the segment is
//   tuned to it; the amplitude step changes the settings; the second click commits the pattern (one op group,
//   applied on the server and b: the three saves identical). For the single track, the pattern's Target Length
//   set in the properties regenerates it (the generator tool's listener). Each is then undone (the inverse ops
//   as the server sends them): the board as loaded.
//
//   [OUT=report.json] node tuning-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb>

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const [modulePath, boardPath] = process.argv.slice(2);
if (!modulePath || !boardPath) {
  console.error("usage: node tuning-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb>");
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
const sha = (u8) => createHash("sha256").update(u8).digest("hex").slice(0, 16);
const pro = boardPath.replace(/\.kicad_pcb$/, ".kicad_pro");
const project = existsSync(pro) ? readFileSync(pro) : null;
const original = core.loadBoard(readFileSync(boardPath), project);
// Every copy from one save (a file with duplicate UUIDs gets new ones on each load), with the project: its net
// classes' clearances (without them a pair's 0.2 mm default clearance exceeds its gap and no skew meander fits)
const text0 = core.collabSave(original);
const S = core.loadBoard(text0, project), A = core.loadBoard(text0, project), B = core.loadBoard(text0, project);
const V = core.viewerCreate(A, 1600, 1000);
const handles = [S, A, B];
const textOf = (h) => new TextDecoder().decode(core.collabSave(h));
const same = () => new Set(handles.map((h) => sha(core.collabSave(h)))).size === 1;
// (re-added items are listed at the end of their kind: compared as the set of top-level items)
const blocks = (t) => t.split("\n\t(").slice(1).sort().join("\n\t(");
const loadedText = textOf(S);

const out = { board: boardPath.split("/").pop(), checks: [] };
const strip = (v) => J(JSON.stringify(v ?? {}, (k, x) => (typeof x === "string" && x.length > 200 ? `<${x.length} chars>` : k === "tracks" ? x?.length : x)));
const check = (name, ok, extra) => {
  out.checks.push({ name, ok: !!ok, ...(ok ? {} : strip(extra)) });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + JSON.stringify(strip(extra))}`);
};

/** The server applies a client's ops; the canonical ops go to the others. */
const fromClient = (ops) =>
  ops.map((op) => (op.kind === "remove" ? { kind: "remove", kiid: op.kiid } : { kind: op.kind === "props" ? "modify" : op.kind, kiid: op.kiid, state: op.after }));
function share(ops, to = [B]) {
  const s = J(core.collabApply(S, JSON.stringify(fromClient(ops)), true));
  if (!s.ok) return s;
  const canonical = s.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after }));
  const peers = to.map((h) => J(core.collabApply(h, JSON.stringify(canonical), false)));
  return peers.find((p) => !p.ok) ?? { ok: true };
}
/** The groups and generators of a saved board (an op's state is protobuf: they are known by their KIIDs). */
const groupings = new Set();
const noteGroupings = (t) => {
  for (const m of t.matchAll(/\n\t\((?:group|generated)\b[^\n]*\n\t\t\(uuid "([0-9a-f-]+)"\)/g)) groupings.add(m[1]);
};
/** A group's undo as the server sends it: the ops inverted, last first (groups added before their members). */
function undo(ops) {
  const inv = [];
  for (const op of [...ops].reverse()) {
    if (op.kind === "add") inv.push({ kind: "remove", kiid: op.kiid });
    else if (op.kind === "remove") inv.push({ kind: "add", kiid: op.kiid, state: op.before, after: op.before });
    else inv.push({ kind: "modify", kiid: op.kiid, state: op.before });
  }
  const adds = inv.filter((o) => o.kind === "add");
  const isGroup = (o) => groupings.has(o.kiid);
  adds.sort((a, b) => isGroup(b) - isGroup(a));
  return [...inv.filter((o) => o.kind === "remove"), ...adds, ...inv.filter((o) => o.kind === "modify")];
}
function shareUndo(ops) {
  const s = J(core.collabApply(S, JSON.stringify(undo(ops)), true));
  if (!s.ok) return s;
  const canonical = s.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after }));
  const peers = [A, B].map((h) => J(core.collabApply(h, JSON.stringify(canonical), false)));
  return peers.find((p) => !p.ok) ?? { ok: true };
}

// ---- The board's segments and nets (as saved), the generators' members
const text = loadedText;
const netNames = new Map([...text.matchAll(/\n\t\(net (\d+) "([^"]*)"\)/g)].map((m) => [m[1], m[2]]));
const members = new Set();
for (const m of text.matchAll(/\n\t\((?:group|generated)\b[\s\S]*?\(members\s([\s\S]*?)\)/g))
  for (const k of m[1].matchAll(/"([0-9a-f-]+)"/g)) members.add(k[1]);
const segments = [];
for (const m of text.matchAll(/\n\t\(segment\n([\s\S]*?)\n\t\)/g)) {
  const b = m[1];
  const start = /\(start ([-\d.]+) ([-\d.]+)\)/.exec(b), end = /\(end ([-\d.]+) ([-\d.]+)\)/.exec(b);
  const net = /\(net (?:(\d+)|"([^"]*)")\)/.exec(b), uuid = /\(uuid "([^"]+)"\)/.exec(b);
  const layer = /\(layer "([^"]+)"\)/.exec(b), width = /\(width ([\d.]+)\)/.exec(b);
  if (!start || !end || !net || !uuid || !layer || !width) continue;
  const a = { x: +start[1] * MM, y: +start[2] * MM }, z = { x: +end[1] * MM, y: +end[2] * MM };
  const name = net[2] ?? netNames.get(net[1]) ?? "";
  if (!name) continue;
  segments.push({ kiid: uuid[1], net: name, layer: layer[1], w: +width[1] * MM, a, z, len: Math.hypot(z.x - a.x, z.y - a.y), free: !members.has(uuid[1]) });
}
segments.sort((p, q) => q.len - p.len);
// Vias and pads, as circles (of a pad's larger size) on their copper layers
const dots = [];
for (const m of text.matchAll(/\n\t\(via\n([\s\S]*?)\n\t\)/g)) {
  const p = /\(at ([-\d.]+) ([-\d.]+)\)/.exec(m[1]), size = /\(size ([\d.]+)\)/.exec(m[1]);
  if (p && size) dots.push({ x: +p[1] * MM, y: +p[2] * MM, r: (+size[1] * MM) / 2, on: () => true });
}
for (const m of text.matchAll(/\n\t\(footprint "[^"]*"\n([\s\S]*?)\n\t\)/g)) {
  const fp = /^\t\t\(at ([-\d.]+) ([-\d.]+)(?: ([-\d.]+))?\)/m.exec(m[1]);
  if (!fp) continue;
  const rot = ((+fp[3] || 0) * Math.PI) / 180;
  for (const p of m[1].matchAll(/\n\t\t\(pad [\s\S]*?\(at ([-\d.]+) ([-\d.]+)[^)]*\)[\s\S]*?\(size ([\d.]+) ([\d.]+)\)[\s\S]*?\(layers ([^)]*)\)/g)) {
    // KiCad's angles turn counterclockwise on the screen (y down)
    const dx = +p[1], dy = +p[2], layers = p[5];
    const x = +fp[1] + dx * Math.cos(rot) + dy * Math.sin(rot), y = +fp[2] - dx * Math.sin(rot) + dy * Math.cos(rot);
    dots.push({ x: x * MM, y: y * MM, r: (Math.max(+p[3], +p[4]) * MM) / 2, on: (l) => layers.includes('"*.Cu"') || layers.includes(`"${l}"`) });
  }
}
/** A pair's nets: CK_P / CK_N, D+ / D- (KiCad's diff pair naming). */
const partner = (n) => {
  for (const [p, q] of [["_P", "_N"], ["_N", "_P"], ["P", "N"], ["N", "P"], ["+", "-"], ["-", "+"]])
    if (n.endsWith(p)) return n.slice(0, -p.length) + q;
  return null;
};
const netSet = new Set(segments.map((s) => s.net));
const isPair = (s) => partner(s.net) && netSet.has(partner(s.net));
const along = (seg, t) => ({ x: seg.a.x + (seg.z.x - seg.a.x) * t, y: seg.a.y + (seg.z.y - seg.a.y) * t });
const distPtSeg = (p, a, z) => {
  const dx = z.x - a.x, dy = z.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
};
// (tracks on one layer don't cross: the nearest approach is at an end of one of them)
const segSeg = (a, b, c, d) => Math.min(distPtSeg(a, c, d), distPtSeg(b, c, d), distPtSeg(c, a, b), distPtSeg(d, a, b));
/** Room beside the segment from 45 % to 97 % of its length: other nets' tracks on its layer, vias and pads. */
const room = (seg) => {
  const p = along(seg, 0.45), q = along(seg, 0.97);
  let c = Infinity;
  for (const o of segments)
    if (o.layer === seg.layer && o.net !== seg.net && o.net !== partner(seg.net)) c = Math.min(c, segSeg(p, q, o.a, o.z) - o.w / 2);
  for (const d of dots) if (d.on(seg.layer)) c = Math.min(c, distPtSeg(d, p, q) - d.r);
  return c;
};
const ROOM = 1 * MM;
const roomy = (s) => s.free && s.len > 15 * MM && room(s) >= ROOM;
const single = segments.find((s) => !isPair(s) && roomy(s));
// Both tracks of the pair: the partner's segment running beside it
const pair = segments.find((s) => isPair(s) && roomy(s) &&
  segments.some((o) => o.net === partner(s.net) && o.layer === s.layer && roomy(o) && distPtSeg(along(s, 0.5), o.a, o.z) < 1 * MM));
check("the board has a single-ended track and a diff pair with room to tune", single && pair, { segments: segments.length });

const at = (seg, t, side = 0) => {
  // (a point t of the way along, side to its right)
  const dx = (seg.z.x - seg.a.x) / seg.len, dy = (seg.z.y - seg.a.y) / seg.len;
  return { x: Math.round(seg.a.x + dx * seg.len * t - dy * side), y: Math.round(seg.a.y + dy * seg.len * t + dx * side) };
};
const tool = (req) => J(core.pcbDrawTool(A, JSON.stringify(req)));
const event = (req) => J(core.pcbDrawEvent(A, JSON.stringify(req)));
const motion = (p) => event({ type: "motion", x: p.x, y: p.y, mods: 0 });
const click = (p) => {
  motion(p);
  return event({ type: "click", x: p.x, y: p.y, mods: 0 });
};

function tune(name, mode, seg, measure) {
  if (!seg) return;
  const tag = `${mode} (${seg.net}, ${(seg.len / MM).toFixed(1)} mm)`;
  let r = tool({ tool: name });
  check(`${tag}: the tool starts`, r.ok && r.tool === name && r.tuning?.mode === mode, r);

  r = motion(at(seg, 0.5));
  check(`${tag}: the track under the pointer is picked`, r.tuning?.picked === seg.kiid && r.tuning?.net === seg.net, r.tuning);

  r = click(at(seg, 0.5));
  check(`${tag}: the first click starts a pattern`, r.ok && r.inProgress && r.tuning?.placing, r);

  r = motion(at(seg, 0.51));
  const base = r.tuning?.[measure];
  check(`${tag}: the ${measure} is read at once`, typeof base === "number" && r.tuning?.status, r.tuning);

  // The settings dialog's OK: a target 2 mm longer (or a 2 mm skew), the rules overridden
  const want = (base ?? 0) + 2 * MM;
  const range = { min: Math.round(want - 0.4 * MM), opt: Math.round(want), max: Math.round(want + 0.4 * MM) };
  r = event({ type: "tuning", settings: { [measure === "skew" ? "targetSkew" : "targetLength"]: range, overrideRules: true, maxAmplitude: 0.8 * MM } });
  const set = r.tuning?.settings?.[measure === "skew" ? "targetSkew" : "targetLength"];
  check(`${tag}: the settings dialog's OK sets the target`, r.ok && set?.opt === range.opt && r.tuning.settings.overrideRules, r);

  const endAt = at(seg, 0.95, 0.3 * MM);
  r = motion(endAt);
  const got = r.tuning?.[measure];
  check(`${tag}: stretched along the track, the pattern is tuned to the target`,
    r.tuning?.status === "tuned" && got >= range.min && got <= range.max && r.tuning.tracks?.length > 0 && r.tuning.target?.opt === range.opt,
    { tuning: r.tuning, range });

  const amplitude = r.tuning?.settings?.maxAmplitude;
  r = event({ type: "action", action: "amplIncrease" });
  check(`${tag}: the amplitude step changes the settings`, r.ok && r.tuning?.settings?.maxAmplitude > amplitude, { before: amplitude, after: r.tuning?.settings });

  r = click(endAt);
  const ops = r.ops ?? [];
  noteGroupings(textOf(A));
  const gen = ops.find((o) => o.kind === "add" && groupings.has(o.kiid));
  check(`${tag}: the second click commits the pattern`, r.ok && !r.inProgress && r.tool === name && gen && ops.length > 2,
    { ok: r.ok, error: r.error, message: r.message, inProgress: r.inProgress, tool: r.tool, gen: !!gen, ops: ops.map((o) => o.kind) });
  const shared = share(ops);
  check(`${tag}: the server and b apply it: the three saves identical`, shared.ok && same(), shared);

  r = tool({ tool: "" });
  check(`${tag}: the tool ends`, r.ok && r.tool === "", r);
  return { ops, gen: gen?.kiid, range };
}

const done = [];
const s1 = tune("tuneSingle", "single", single, "length");
if (s1) done.push(s1);
if (s1?.gen) {
  // The pattern's Target Length in the properties, 1 mm shorter: the generator tool's listener regenerates it
  const r = J(core.boardSetItemProperties(A, JSON.stringify({ kiids: [s1.gen], values: { "Target Length": s1.range.opt - 1 * MM } })));
  const ops = r.ops ?? [];
  check("single: the pattern's Target Length set in the properties regenerates it",
    r.ok !== false && ops.some((o) => o.kiid === s1.gen && o.kind === "modify") && ops.some((o) => o.kiid !== s1.gen),
    { error: r.error, ops: ops.map((o) => `${o.kind} ${o.kiid === s1.gen ? "pattern" : "item"}`) });
  const shared = share(ops);
  check("single: the regenerated pattern on the server and b: the three saves identical", shared.ok && same(), shared);
  done.push({ ops });
}
const s2 = tune("tuneDiffPair", "diffPair", pair, "length");
if (s2) done.push(s2);

// Each undone, last first: the board as loaded
for (const s of done.reverse()) {
  const r = shareUndo(s.ops);
  check(`undo of a pattern: applied everywhere`, r.ok, r);
}
check("everything undone: the board as loaded everywhere", same() && blocks(textOf(S)) === blocks(loadedText));

const s3 = tune("tuneSkew", "skew", pair, "skew");
if (s3) {
  const r = shareUndo(s3.ops);
  check("undo of the skew pattern: the board as loaded everywhere", r.ok && same() && blocks(textOf(S)) === blocks(loadedText), r);
}

core.viewerFree?.(V);
const ok = out.checks.every((c) => c.ok);
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(out, null, 2));
console.log(JSON.stringify({ board: out.board, ok, failed: out.checks.filter((c) => !c.ok).map((c) => c.name) }));
process.exit(ok ? 0 : 1);
