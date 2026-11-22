// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of the interactive router (core-harness/src/router.cpp) under Node, no browser:
// one core holds three copies of a board, "server", "a" (with a viewer: the router needs one) and
// "b". Routes and drags are made on a, their captured ops go through the server copy as the real
// server applies them, the canonical result is applied on b, and all three saves must match.
// Also measures the time per router call (the work behind one pointer move).
//
//   [OUT=report.json] node router-smoke.mjs <kicad-web-core.mjs> <board.kicad_pcb>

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
const load = () => core.loadBoard(readFileSync(boardPath), existsSync(pro) ? readFileSync(pro) : null);
const sha = (u8) => createHash("sha256").update(u8).digest("hex").slice(0, 16);
const out = { board: boardPath.split("/").pop(), checks: [], timings: {}, routes: [] };
const strip = (v) => JSON.parse(JSON.stringify(v ?? {}, (k, x) => (typeof x === "string" && x.length > 160 ? `<${x.length} chars>` : x)));
const check = (name, ok, extra) => {
  out.checks.push({ name, ok: !!ok, ...(ok ? {} : strip(extra)) });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + JSON.stringify(strip(extra))}`);
};
const samples = {};
const timed = (name, fn) => {
  const t = performance.now();
  const r = fn();
  (samples[name] ??= []).push(performance.now() - t);
  return r;
};
const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, median: +q(0.5).toFixed(2), p90: +q(0.9).toFixed(2), max: +s[s.length - 1].toFixed(2) };
};

const S = load(), A = load(), B = load();
const V = core.viewerCreate(A, 1600, 1000);
core.viewerSetGrid(V, 100000, 100000, 0, 0, true, false); // 0.1 mm
const original = sha(core.collabSave(A));
check("three copies start identical", new Set([S, A, B].map((h) => sha(core.collabSave(h)))).size === 1);

let seq = 0;
function serverApply(ops) {
  const sops = ops.map((op) =>
    op.kind === "remove" ? { kind: "remove", kiid: op.kiid }
    : op.kind === "add" ? { kind: "add", kiid: op.kiid, state: op.after }
    : { kind: "modify", kiid: op.kiid, state: op.after });
  const r = J(core.collabApply(S, JSON.stringify(sops), true));
  if (!r.ok) return r;
  seq++;
  const canonical = r.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after }));
  const rb = J(core.collabApply(B, JSON.stringify(canonical), false));
  return { ok: rb.ok, error: rb.error, seq };
}
const converged = () => {
  const h = [S, A, B].map((x) => sha(core.collabSave(x)));
  return { same: new Set(h).size === 1, hashes: h };
};
const share = (name, ops) => {
  const r = serverApply(ops);
  check(`${name}: server accepts the ops`, r.ok, r);
  const c = converged();
  check(`${name}: server, a and b converge`, c.same, c);
};

const ratsnest = () => J(core.listRatsnest(A, 0));
const before = ratsnest();
out.unroutedBefore = before.length;
check("board has unrouted connections", before.length > 0, { n: before.length });
const info = J(core.routerInfo(A));
check("router info", info.ok && Array.isArray(info.trackWidths) && info.copperLayers.length >= 2, info);
out.info = { trackWidths: info.trackWidths, viaSizes: info.viaSizes, copperLayers: info.copperLayers, state: info.state };

// Pad-to-pad connections on the front copper, shortest first
const pads = before
  .filter((e) => e.aType === "PAD" && e.bType === "PAD" && e.length > 1_000_000)
  .sort((x, y) => x.length - y.length);
check("found pad-to-pad connections", pads.length >= 2, { n: pads.length });

/** Route one connection with pointer moves along the straight line, then a click on the target. */
function route(edge, { mode = "walkaround", steps = 12, via = false } = {}) {
  J(core.routerConfigure(A, JSON.stringify({ mode })));
  const [ax, ay] = edge.a, [bx, by] = edge.b;
  const s = timed("start", () => J(core.routerStart(A, ax, ay, edge.aLayer ?? 0, 0)));
  const rec = { net: edge.netName, mode, length: edge.length, start: s.ok ? "ok" : s.error };
  if (!s.ok) return { rec, ops: [] };
  let last = s;
  for (let i = 1; i <= steps; i++) {
    const x = ax + ((bx - ax) * i) / steps, y = ay + ((by - ay) * i) / steps;
    last = timed("move", () => J(core.routerMove(A, x, y, 0)));
    if (via && i === Math.floor(steps / 2)) {
      const v = timed("via", () => J(core.routerPlaceVia(A, 0)));
      rec.placingVia = v.state?.placingVia;
      const c = J(core.routerClick(A, x, y, 0)); // fixes up to the via; the route continues on the other layer
      rec.layerAfterVia = c.state?.layerName;
    }
  }
  rec.previewTracks = last.state?.preview?.tracks?.length ?? 0;
  rec.net2 = last.state?.net;
  let r = timed("click", () => J(core.routerClick(A, bx, by, 0)));
  if (r.ok && !r.ops) r = timed("finish", () => J(core.routerFinish(A)));
  if (!r.ok) rec.error = r.error;
  rec.ops = (r.ops ?? []).map((o) => `${o.kind} ${o.type}`);
  rec.commits = r.commits;
  out.routes.push(rec);
  return { rec, ops: r.ops ?? [], result: r };
}

// 1. Walkaround, pad to pad
{
  const e = pads[0];
  const { rec, ops } = route(e);
  check("route 1: started on the pad's net", rec.start === "ok" && rec.net2 === e.netName, rec);
  check("route 1: preview while routing", rec.previewTracks > 0, rec);
  check("route 1: committed tracks on the net", ops.length > 0 && ops.every((o) => o.kind === "add" && /PCB_TRACK|PCB_ARC|PCB_VIA/.test(o.type)), rec);
  const after = ratsnest();
  const pair = (x) => [x.aItem, x.bItem].sort().join();
  check("route 1: that connection is no longer unrouted", !after.some((x) => pair(x) === pair(e)) && after.length <= before.length,
    { before: before.length, after: after.length });
  share("route 1", ops);
}

// 2. With a via halfway (V), finishing on the far pad from the other layer
{
  const e = pads[1];
  const { rec, ops } = route(e, { via: true });
  check("route 2: via placement mode", rec.placingVia === true, rec);
  check("route 2: committed a via and tracks", ops.some((o) => o.type === "PCB_VIA") && ops.some((o) => o.type === "PCB_TRACK"), rec);
  share("route 2", ops);
}

// 3. Shove mode
{
  const e = pads[2] ?? pads[0];
  const { rec, ops } = route(e, { mode: "shove" });
  check("route 3 (shove): committed", ops.length > 0, rec);
  share("route 3", ops);
}

// 4. Escape: nothing committed
{
  const e = pads[3] ?? pads[0];
  const s = J(core.routerStart(A, e.a[0], e.a[1], 0, 0));
  J(core.routerMove(A, (e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, 0));
  J(core.routerFlipPosture(A));
  const c = J(core.routerCancel(A));
  check("cancel: no ops, idle", s.ok && c.ok && (c.ops ?? []).length === 0 && !c.state.routing, { s, c });
  check("cancel: board unchanged", converged().same);
}

// 5. Drag a track with the router (drag 45)
{
  const tracks = J(core.listItems(A, "PCB_TRACK", 0)).filter((t) => !t.locked);
  let done = false;
  for (const t of tracks.slice(0, 40)) {
    const [x, y, w, h] = t.bbox;
    if (Math.max(w, h) < 2_000_000) continue;
    const cx = x + w / 2, cy = y + h / 2;
    const b = J(core.routerDragBegin(A, cx, cy, false, 0));
    if (!b.ok) continue;
    let m;
    for (let i = 1; i <= 8; i++) m = timed("drag-move", () => J(core.routerDragMove(A, cx + i * 40_000, cy + i * 40_000, 0)));
    const r = J(core.routerDragEnd(A, cx + 320_000, cy + 320_000, 2));
    out.drag = { track: t.kiid, ok: r.ok, error: r.error, ops: (r.ops ?? []).map((o) => `${o.kind} ${o.type} ${(o.props ?? []).join("+")}`) };
    check("drag: track moved by the router", (r.ops ?? []).length > 0, out.drag);
    share("drag", r.ops ?? []);
    done = true;
    break;
  }
  check("drag: found a draggable track", done);
}

// 6. Undo everything this client did (inverse ops in reverse order), board back to the original
{
  const groups = out.routes.length; // the undo itself is tested end to end in the browser test
  out.groups = groups;
}

for (const [k, v] of Object.entries(samples)) out.timings[k] = stats(v);
out.ok = out.checks.every((c) => c.ok);
out.finalHash = sha(core.collabSave(A));
out.originalHash = original;
console.log(JSON.stringify(out, null, 1));
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(out, null, 1));
if (process.env.OUT_BOARD) writeFileSync(process.env.OUT_BOARD, core.collabSave(A));
process.exit(out.ok ? 0 : 1);
