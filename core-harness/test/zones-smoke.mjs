// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of the zone tools (core-harness/src/zones.cpp) under Node: three copies of a
// board ("server", "a" with a viewer, "b"); a zone drawn on a, its settings and outline edited, the
// zones filled locally and as a server job (a fourth copy plays the job worker); every result goes
// through the server copy as the real server applies it, and all saves must match after each step.
//
//   [OUT=report.json] node zones-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb>

import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const [modulePath, boardPath] = process.argv.slice(2);
const { default: create } = await import(pathToFileURL(modulePath).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, `MaximumThreads=8\n`);
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
core.init("{}");

const J = JSON.parse;
const pro = boardPath.replace(/\.kicad_pcb$/, ".kicad_pro");
const load = (pcb = readFileSync(boardPath)) => core.loadBoard(pcb, existsSync(pro) ? readFileSync(pro) : null);
const sha = (u8) => createHash("sha256").update(u8).digest("hex").slice(0, 16);
const out = { board: boardPath.split("/").pop(), checks: [], timings: {} };
const strip = (v) => JSON.parse(JSON.stringify(v ?? {}, (k, x) => (typeof x === "string" && x.length > 160 ? `<${x.length} chars>` : x)));
const check = (name, ok, extra) => {
  out.checks.push({ name, ...(ok ? {} : strip(extra)), ok: !!ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + JSON.stringify(strip(extra))}`);
};

const S = load(), A = load(), B = load();
const V = core.viewerCreate(A, 1200, 900);
core.viewerSetGrid(V, 100000, 100000, 0, 0, true, false);

function serverApply(ops) {
  const sops = ops.map((op) =>
    op.kind === "remove" ? { kind: "remove", kiid: op.kiid }
    : op.kind === "add" ? { kind: "add", kiid: op.kiid, state: op.after }
    : { kind: "modify", kiid: op.kiid, state: op.after });
  const r = J(core.collabApply(S, JSON.stringify(sops), true));
  if (!r.ok) return r;
  const canonical = r.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after }));
  const rb = J(core.collabApply(B, JSON.stringify(canonical), false));
  return { ok: rb.ok, error: rb.error, canonical };
}
const converged = () => {
  const h = [S, A, B].map((x) => sha(core.collabSave(x)));
  return { same: new Set(h).size === 1, hashes: h };
};
const share = (name, ops, extra = {}) => {
  const r = serverApply(ops);
  check(`${name}: server accepts the ops`, r.ok, r);
  check(`${name}: server, a and b converge`, converged().same, { ...converged(), ...extra });
  return r;
};

// Somewhere to draw: around the first footprint
const fp = J(core.listItems(A, "FOOTPRINT", 0))[0];
const [fx, fy, fw, fh] = fp.bbox;
const g = 100000;
const x0 = Math.round((fx - 1e6) / g) * g, y0 = Math.round((fy - 1e6) / g) * g;
const x1 = Math.round((fx + fw + 1e6) / g) * g, y1 = Math.round((fy + fh + 1e6) / g) * g;
const nets = J(core.listNets(A));
const gnd = nets.find((n) => n.name === "GND") ?? nets[1];
check("board has nets", nets.length > 1, { n: nets.length });

// 0. The 90° mode: the leader's sides are level and upright, and closing it squares the outline
{
  core.zoneDrawBegin(A, x0, y0, JSON.stringify({ ...J(core.zoneDefaults(A, 2)), layers: [2], mode: "90" }));
  const square = (points) => points.every(([x, y], i) => !i || x === points[i - 1][0] || y === points[i - 1][1]);
  const lean = J(core.zoneDrawMove(A, x1, y0 + 700000, 0));
  check("draw at 90°: the leader has a corner", lean.mode === "90" && lean.leader.length === 3 && square(lean.leader), lean);
  const free = J(core.zoneDrawMode(A, "free"));
  check("draw: any angle from there", free.mode === "free", free);
  check("draw: 90° again", J(core.zoneDrawMode(A, "90")).mode === "90");
  J(core.zoneDrawClick(A, x1, y0 + 700000, 0));
  J(core.zoneDrawMove(A, x0 + 500000, y1, 0));
  const done = J(core.zoneDrawClick(A, x0 + 500000, y1, 0));
  check("draw at 90°: the corners so far", square(done.points), done.points);
  const closed = J(core.zoneDrawFinish(A));
  const made = closed.kiid && J(core.zoneInfo(A, closed.kiid));
  check("draw at 90°: the outline is all level and upright", !!made && square([...made.outline, made.outline[0]]), made?.outline ?? closed);
  if (closed.kiid) core.editDelete(A, JSON.stringify([closed.kiid]));
}

// 1. Draw a zone (45° mode): 4 corners, then a click on the first closes it
let t = performance.now();
const defaults = J(core.zoneDefaults(A, 2));
let r = J(core.zoneDrawBegin(A, x0, y0, JSON.stringify({ ...defaults, net: gnd.name, layers: [2], mode: "45" })));
check("draw: begins", r.ok && r.drawing, r);
r = J(core.zoneDrawMove(A, x1, y0 + 300000, 0));
check("draw: leader follows the pointer", r.ok && r.leader.length >= 2, r);
for (const [x, y] of [[x1, y0], [x1, y1], [x0, y1]]) r = J(core.zoneDrawClick(A, x, y, 0));
check("draw: 4 corners", r.ok && r.points.length >= 4, r);
r = J(core.zoneDrawClick(A, x0, y0, 0));
out.timings.createAndFillMs = performance.now() - t;
check("draw: closing click creates the zone, filled", r.ok && r.ops?.length === 1 && r.ops[0].kind === "add" && r.ops[0].type === "ZONE", r);
const Z = r.kiid;
let info = J(core.zoneInfo(A, Z));
check("zone: net, layer and fill", info?.settings.net === gnd.name && info.settings.layers[0] === 2 && info.filled && info.outline.length === 4, info);
share("create", r.ops);

// 2. Settings: clearance and priority, refilled in the same commit
r = J(core.zoneSetSettings(A, Z, JSON.stringify({ clearance: 400000, priority: 3, padConnection: "solid" }), true));
check("settings: one modify op", r.ok && r.ops.length === 1 && r.ops[0].kind === "modify", r);
info = J(core.zoneInfo(A, Z));
check("settings: applied", info.settings.clearance === 400000 && info.settings.priority === 3 && info.settings.padConnection === "solid", info.settings);
share("settings", r.ops);

// 3. Outline: move a corner, add one
const outline = info.outline.map((p) => [...p]);
outline[2] = [outline[2][0] + 500000, outline[2][1] + 500000];
outline.splice(1, 0, [(outline[0][0] + outline[1][0]) / 2, outline[0][1] - 300000]);
r = J(core.zoneSetOutline(A, Z, JSON.stringify({ outline }), true));
info = J(core.zoneInfo(A, Z));
check("outline: corner moved and one added", r.ok && info.outline.length === 5, { r, outline: info.outline });
share("outline", r.ops);
r = J(core.zoneSetOutline(A, Z, JSON.stringify({ outline: [[0, 0], [1e6, 1e6], [1e6, 0], [0, 1e6]] }), true));
check("outline: a crossing outline is refused", !r.ok, r);

// 4. Fill all zones locally (B in pcbnew)
t = performance.now();
r = J(core.zoneFill(A, "[]", false));
out.timings.fillAllMs = performance.now() - t;
out.zones = r.zones;
check("fill all: ok", r.ok, r);
share("fill all", r.ops ?? []);

// 5. Unfill, then fill as a server job: a fourth copy (the job worker) loads the server's save, fills,
//    and its ops go through the server copy
r = J(core.zoneFill(A, "[]", true));
check("unfill: ok", r.ok && r.ops.length > 0, r);
share("unfill", r.ops);
const W = load(core.collabSave(S));
t = performance.now();
const job = J(core.zoneFill(W, "[]", false));
out.timings.jobFillMs = performance.now() - t;
check("job: filled on the worker copy", job.ok && job.ops.length > 0, job);
const applied = serverApply(job.ops.filter((o) => o.kind === "modify"));
check("job: server applies the fill", applied.ok, applied);
if (applied.ok) J(core.collabApply(A, JSON.stringify(applied.canonical), false));
check("job: everyone has the same fill", converged().same, converged());

// 6. Automatic refill (pcbnew's "Automatically refill zones"): the zones an edit left stale are
//    filled by the editing copy and merged into the edit's own op group
const box = (pts) => {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};
const zbox = box(J(core.zoneInfo(A, Z)).outline);
// 6a. A second zone over Z on its layer, another net at a higher priority: Z is stale and its fill
//     changes (the new zone, filled already, is excepted); the board's own pours may refill too
const [mx, my] = [Math.round((zbox[0] + zbox[2]) / 2 / g) * g, Math.round((zbox[1] + zbox[3]) / 2 / g) * g];
const [ex, ey] = [Math.round((zbox[2] + 2e6) / g) * g, Math.round((zbox[3] + 2e6) / g) * g];
const other = nets.find((n) => n.code > 0 && n.name !== gnd.name);
r = J(core.zoneDrawBegin(A, mx, my, JSON.stringify({ ...defaults, net: other.name, layers: [2], priority: 9, mode: "45" })));
for (const [x, y] of [[ex, my], [ex, ey], [mx, ey]]) r = J(core.zoneDrawClick(A, x, y, 0));
r = J(core.zoneDrawClick(A, mx, my, 0));
check("refill: second zone drawn", r.ok && r.ops?.length === 1, r);
const Z2 = r.kiid;
t = performance.now();
let rf = J(core.zoneRefillStale(A, JSON.stringify(r.ops), JSON.stringify({ except: [Z2] })));
out.timings.refillMs = performance.now() - t;
check("refill: the overlapped zones, not the new one", rf.ok && rf.refilled >= 1 && !rf.ops.some((o) => o.kiid === Z2 && o.kind === "modify"), rf);
check(
  "refill: one group (the add and Z's new fill)",
  rf.ops?.filter((o) => o.kiid === Z2).length === 1 && rf.ops.some((o) => o.kiid === Z2 && o.kind === "add") && rf.ops.some((o) => o.kiid === Z && o.kind === "modify"),
  rf,
);
share("refill after a new zone", rf.ops ?? []);
// 6c. Deleting the second zone: Z, which it knocked out, refills; the removed one is not filled. The
//     zones refilled are exactly those on its layer that meet it (pcbnew's rule), not every zone
const z2box = box(J(core.zoneInfo(A, Z2)).outline);
const meets = (a, [x, y, w, h]) => a[0] <= x + w && x <= a[2] && a[1] <= y + h && y <= a[3];
const allZones = J(core.listItems(A, "ZONE", 0));
const expected = allZones
  .filter((z) => z.kiid !== Z2 && meets(z2box, z.bbox))
  .filter((z) => {
    const s = J(core.zoneInfo(A, z.kiid)).settings;
    return !s.ruleArea && s.layers.includes(2);
  })
  .map((z) => z.kiid)
  .sort();
const del = J(core.editDelete(A, JSON.stringify([Z2])));
rf = J(core.zoneRefillStale(A, JSON.stringify(del.ops), "{}"));
check(
  "refill: deleting a zone refills the zone under it",
  rf.ok && rf.refilled >= 1 && rf.ops.some((o) => o.kiid === Z2 && o.kind === "remove") && rf.ops.some((o) => o.kiid === Z && o.kind === "modify"),
  rf,
);
check("refill: the zone under it is filled", J(core.zoneInfo(A, Z)).filled);
check("refill: only the zones on its layer that meet it", rf.refilled === expected.length && expected.length < allZones.length - 1, {
  refilled: rf.refilled,
  expected,
  zones: allZones.length,
});
share("refill after a delete", rf.ops ?? []);

/** Draw a closed outline through the zone tool (45° mode, grid points); the closing click's result. */
const drawOutline = (settings, pts) => {
  const s = (v) => Math.round(v / g) * g;
  const p = pts.map(([x, y]) => [s(x), s(y)]);
  let d = J(core.zoneDrawBegin(A, p[0][0], p[0][1], JSON.stringify({ ...settings, mode: "45" })));
  if (!d.ok) return d;
  for (const [x, y] of p.slice(1)) d = J(core.zoneDrawClick(A, x, y, 0));
  return J(core.zoneDrawClick(A, p[0][0], p[0][1], 0));
};

// 7. pcbnew's Add Zone Cutout (Shift+C): a square inside Z becomes a hole in it, Z refilled (one modify);
//    a strip across Z leaves two pieces: Z keeps one (modify), the other is a new zone (add), both filled
{
  const [bx0, by0, bx1, by1] = box(J(core.zoneInfo(A, Z)).outline);
  const cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2, w = (bx1 - bx0) / 8, h = (by1 - by0) / 8;
  let c = drawOutline({ cutout: Z }, [[cx - w, cy - h], [cx + w, cy - h], [cx + w, cy + h], [cx - w, cy + h]]);
  const holed = J(core.zoneInfo(A, Z));
  check("cutout: a hole in the zone, refilled, one modify", c.ok && c.ops?.length === 1 && c.ops[0].kind === "modify" && c.ops[0].kiid === Z &&
    holed.holes.length === 1 && holed.filled && c.kiid === Z, { ok: c.ok, error: c.error, ops: c.ops?.map((o) => `${o.kind} ${o.type}`), holes: holed.holes.length, filled: holed.filled });
  share("cutout (hole)", c.ops ?? []);

  const sx = bx0 + (bx1 - bx0) / 4;
  c = drawOutline({ cutout: Z }, [[sx - w / 2, by0 - 1e6], [sx + w / 2, by0 - 1e6], [sx + w / 2, by1 + 1e6], [sx - w / 2, by1 + 1e6]]);
  const added = (c.ops ?? []).filter((o) => o.kind === "add" && o.type === "ZONE");
  const pieces = (c.filled ?? []).map((k) => J(core.zoneInfo(A, k)));
  check("cutout: a strip across the zone leaves two zones, both filled, Z keeps one", c.ok && c.filled?.length === 2 && c.kiid === Z &&
    added.length === 1 && (c.ops ?? []).some((o) => o.kind === "modify" && o.kiid === Z) && pieces.every((i) => i?.filled && i.settings.net === gnd.name),
    { ok: c.ok, error: c.error, filled: c.filled, ops: c.ops?.map((o) => `${o.kind} ${o.type}`) });
  share("cutout (split)", c.ops ?? []);
  const bad = J(core.zoneDrawBegin(A, cx, cy, JSON.stringify({ cutout: "00000000-0000-0000-0000-000000000000" })));
  check("cutout: needs a zone", !bad.ok, bad);
}

// 8. pcbnew's Draw Rule Area (Ctrl+Shift+K): a keepout over part of Z, keeping out zone fills: no net, not
//    filled; Z, which it meets, is refilled around it (automatic refill)
{
  const [bx0, by0, bx1, by1] = box(J(core.zoneInfo(A, Z)).outline);
  const cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2, w = (bx1 - bx0) / 3, h = (by1 - by0) / 3;
  const keepout = { tracks: true, vias: true, pads: false, zoneFills: true, footprints: false };
  const c = drawOutline({ ...defaults, net: gnd.name, layers: [2], ruleArea: true, keepout }, [[cx, cy], [cx + w, cy], [cx + w, cy + h], [cx, cy + h]]);
  const rule = c.kiid ? J(core.zoneInfo(A, c.kiid)) : null;
  check("rule area: added, no net, not filled, its keepouts", c.ok && c.ops?.length === 1 && c.ops[0].kind === "add" && rule?.settings.ruleArea === true &&
    rule.settings.net === "" && !rule.filled && Object.entries(keepout).every(([k, v]) => rule.settings.keepout[k] === v),
    { ok: c.ok, error: c.error, settings: rule?.settings, filled: rule?.filled });
  const rf2 = J(core.zoneRefillStale(A, JSON.stringify(c.ops ?? []), JSON.stringify({ except: [c.kiid] })));
  check("rule area: the zone it meets is refilled with it", rf2.ok && rf2.ops.some((o) => o.kiid === Z && o.kind === "modify") && rf2.ops.some((o) => o.kiid === c.kiid && o.kind === "add"),
    { ok: rf2.ok, refilled: rf2.refilled, ops: rf2.ops?.map((o) => `${o.kind} ${o.type}`) });
  share("rule area", rf2.ops ?? []);
  const s2 = J(core.zoneSetSettings(A, c.kiid, JSON.stringify({ keepout: { footprints: true } }), true));
  check("rule area: a keepout changed", s2.ok && J(core.zoneInfo(A, c.kiid)).settings.keepout.footprints === true, s2);
  share("rule area keepout", s2.ops ?? []);
}

// 9. A fill that changes a via's flashing (KiCad patches 0117, 0118): a via that keeps only its connected
//    layers, then a zone of its net drawn around it. The fill flashes the via on the zone's layer (and
//    on the layers where the net's pours already cover it), so
//    the fill's group carries the via (else only the filling copy saves its zone_layer_connections),
//    and undoing the group takes the flashing back on every copy.
{
  const text = (h) => {
    const s = core.collabSave(h);
    return typeof s === "string" ? s : new TextDecoder().decode(s);
  };
  /** The via's saved zone_layer_connections layers ("" for none), or null without the token. */
  const flashed = (h, kiid) => {
    const t = text(h);
    const end = t.indexOf(`(uuid "${kiid}")`);
    const m = /\(zone_layer_connections([^)]*)\)/.exec(t.slice(t.lastIndexOf("\t(via", end), end));
    return m ? m[1].trim() : null;
  };
  const via = J(core.listItems(A, "PCB_VIA", 0))
    .map((v) => J(core.itemInfo(A, v.kiid)))
    .find((v) => v.net && !v.locked);
  check("via flashing: the board has a via on a net", via, {});
  if (via) {
    const e = J(core.boardEditTracksAndVias(A, JSON.stringify({
      scope: { tracks: false, throughVias: true, microVias: true, blindVias: true, buriedVias: true },
      filter: { selected: [via.kiid] }, action: "specified", values: { annularRings: 2 },
    })));
    check("via flashing: the via keeps only its connected layers", e.ok && e.count === 1 && e.ops.length === 1, e);
    share("via flashing: annular rings", e.ops ?? []);
    const before = sha(core.collabSave(S));
    const d = drawOutline({ ...defaults, net: via.net, layers: [2], priority: 999 },
      [[via.x - 1.5e6, via.y - 1.5e6], [via.x + 1.5e6, via.y - 1.5e6], [via.x + 1.5e6, via.y + 1.5e6], [via.x - 1.5e6, via.y + 1.5e6]]);
    // (on B.Cu, and on any other layer where a zone of its net already covers it: the fill works out every layer)
    check("via flashing: the zone's fill flashes the via (layer 2 is B.Cu)", d.ok && flashed(A, via.kiid)?.split(" ").includes('"B.Cu"'),
      { d, flashed: flashed(A, via.kiid) });
    check("via flashing: the fill's group carries the via", d.ops?.some((o) => o.kiid === via.kiid && o.kind === "modify"),
      { ops: d.ops?.map((o) => `${o.kind} ${o.type} ${o.kiid}`) });
    share("via flashing: zone drawn", d.ops ?? [], { a: flashed(A, via.kiid), s: flashed(S, via.kiid), b: flashed(B, via.kiid) });
    // Undo as the session does: the group's inverse, last op first
    const inverse = [...(d.ops ?? [])].reverse().map((o) =>
      o.kind === "add" ? { kind: "remove", kiid: o.kiid }
      : o.kind === "remove" ? { kind: "add", kiid: o.kiid, state: o.before }
      : { kind: "modify", kiid: o.kiid, state: o.before });
    const u = J(core.collabApply(A, JSON.stringify(inverse), true));
    check("via flashing: undo applies", u.ok, u);
    share("via flashing: undo", u.ops ?? []);
    check("via flashing: undo restores the board", sha(core.collabSave(S)) === before && flashed(A, via.kiid) === "",
      { flashed: flashed(A, via.kiid) });
  }
}

out.ok = out.checks.every((c) => c.ok);
console.log(JSON.stringify(out, null, 1));
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(out, null, 1));
if (process.env.OUT_BOARD) writeFileSync(process.env.OUT_BOARD, core.collabSave(S));
process.exit(out.ok ? 0 : 1);
