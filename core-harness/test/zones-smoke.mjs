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
  out.checks.push({ name, ok: !!ok, ...(ok ? {} : strip(extra)) });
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

out.ok = out.checks.every((c) => c.ok);
console.log(JSON.stringify(out, null, 1));
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(out, null, 1));
if (process.env.OUT_BOARD) writeFileSync(process.env.OUT_BOARD, core.collabSave(S));
process.exit(out.ok ? 0 : 1);
