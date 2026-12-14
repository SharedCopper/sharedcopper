// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of the interactive router (core-harness/src/router.cpp) under Node, no browser:
// one core holds three copies of a board, "server", "a" (with a viewer: the router needs one) and
// "b". Routes and drags are made on a, their captured ops go through the server copy as the real
// server applies them, the canonical result is applied on b, and all three saves must match.
// Then a project-file op from the server (a net class, presets), on a and b as on a live client,
// and a route on the new class's net (issue #1).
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
/**
 * A board's text with every fp_rect's corners in one order: a moved footprint that is rotated or flipped
 * comes back with them swapped on the other copies (ISSUES.md "Protobuf round trip"; app/test/cvpcb.mjs).
 */
function normalizeRects(u8) {
  const lines = new TextDecoder().decode(u8).split("\n");
  for (let i = 0; i + 2 < lines.length; i++) {
    if (!lines[i].includes("(fp_rect")) continue;
    const s = /^(\s*)\(start (\S+) (\S+)\)/.exec(lines[i + 1]);
    const e = /^(\s*)\(end (\S+) (\S+)\)/.exec(lines[i + 2]);
    if (!s || !e) continue;
    const [x0, y0, x1, y1] = [s[2], s[3], e[2], e[3]].map(Number);
    lines[i + 1] = `${s[1]}(start ${Math.min(x0, x1)} ${Math.min(y0, y1)})`;
    lines[i + 2] = `${e[1]}(end ${Math.max(x0, x1)} ${Math.max(y0, y1)})`;
  }
  return lines.join("\n");
}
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
  const h = [S, A, B].map((x) => sha(normalizeRects(core.collabSave(x))));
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

// 9. pcbnew's Attempt Finish (F) and Route From Other End (Ctrl+E), on nets with one unrouted connection
//    left, so the nearest unrouted end is the far pad
{
  const now = ratsnest();
  const perNet = new Map();
  for (const e of now) perNet.set(e.net, (perNet.get(e.net) ?? 0) + 1);
  const pair = (x) => [x.aItem, x.bItem].sort().join();
  const lone = now
    .filter((e) => e.aType === "PAD" && e.bType === "PAD" && e.length > 2_000_000 && e.length < 15_000_000 && perNet.get(e.net) === 1)
    .sort((x, y) => x.length - y.length);
  check("found lone pad-to-pad connections", lone.length >= 2, { n: lone.length });
  const gone = (e) => !ratsnest().some((x) => pair(x) === pair(e));

  // F: from a third of the way, the router finishes on the far pad by itself
  {
    const e = lone[0];
    J(core.routerConfigure(A, JSON.stringify({ mode: "walkaround" })));
    const s = J(core.routerStart(A, e.a[0], e.a[1], e.aLayer ?? 0, 0));
    J(core.routerMove(A, e.a[0] + (e.b[0] - e.a[0]) / 3, e.a[1] + (e.b[1] - e.a[1]) / 3, 0));
    const f = timed("attemptFinish", () => J(core.routerAttemptFinish(A)));
    const ops = f.ops ?? [];
    check("attempt finish: the route ends on the far pad, one op group", s.ok && f.ok && !f.state.routing && ops.length > 0 && gone(e),
      { start: s.ok ? "ok" : s.error, ok: f.ok, error: f.error, failure: f.state?.failure, routing: f.state?.routing, ops: ops.length, commits: f.commits });
    if (ops.length) share("attempt finish", ops);
    else if (f.state?.routing) J(core.routerCancel(A));
  }

  // Ctrl+E: half way, a click fixes the first half; Ctrl+E commits it and routes from the far pad back to
  // it; a click there finishes. Both halves come as one op group (one undo)
  {
    const e = lone[1];
    const mid = [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2];
    const s = J(core.routerStart(A, e.a[0], e.a[1], e.aLayer ?? 0, 0));
    for (let i = 1; i <= 6; i++) J(core.routerMove(A, e.a[0] + ((mid[0] - e.a[0]) * i) / 6, e.a[1] + ((mid[1] - e.a[1]) * i) / 6, 0));
    const fix = J(core.routerClick(A, mid[0], mid[1], 0));
    const c = timed("continueFromEnd", () => J(core.routerContinueFromEnd(A)));
    const preview = c.state?.preview?.tracks?.length ?? 0;
    check("route from other end: still routing, from the far end, with a preview", fix.ok && c.ok && c.state.routing && preview > 0 && !c.ops,
      { start: s.ok ? "ok" : s.error, fix: fix.ok ? "ok" : fix.error, ok: c.ok, error: c.error, failure: c.state?.failure, routing: c.state?.routing, preview });
    let r = J(core.routerClick(A, mid[0], mid[1], 0));
    if (r.ok && !r.ops) r = J(core.routerFinish(A));
    const ops = r.ops ?? [];
    check("route from other end: the click finishes; both halves in one op group, the connection routed",
      r.ok && ops.length > 0 && (r.commits ?? 0) >= 2 && gone(e),
      { ok: r.ok, error: r.error, ops: ops.length, commits: r.commits, routed: gone(e) });
    if (ops.length) share("route from other end", ops);
  }

  // Not routing: both refuse
  const idle = [J(core.routerAttemptFinish(A)), J(core.routerContinueFromEnd(A))];
  check("attempt finish / other end refuse when not routing", idle.every((x) => !x.ok), idle.map((x) => x.error));
}

// 10. pcbnew's Route Selected (Shift+X: each anchor by hand, Esc ends it) and Attempt Finish Selected
//     (Shift+F: each anchor finished by the router, the ones it can't left to the user, here skipped)
{
  const now = ratsnest();
  const perNet = new Map();
  for (const e of now) perNet.set(e.net, (perNet.get(e.net) ?? 0) + 1);
  const pair = (x) => [x.aItem, x.bItem].sort().join();
  const gone = (e) => !ratsnest().some((x) => pair(x) === pair(e));
  const lone = now
    .filter((e) => e.aType === "PAD" && e.bType === "PAD" && e.length > 2_000_000 && e.length < 15_000_000 && perNet.get(e.net) === 1)
    .sort((x, y) => x.length - y.length);
  check("route selected: lone pad-to-pad connections", lone.length >= 2, { n: lone.length });

  // Shift+X on a pad: routing starts on its anchor; a click on the far pad finishes; Next: nothing left
  {
    const e = lone[0];
    const s = J(core.routerRouteSelected(A, JSON.stringify([e.aItem]), 0));
    const startOk = s.ok && s.state.routing && s.state.routeSelected && Math.hypot(s.state.start[0] - e.a[0], s.state.start[1] - e.a[1]) < 1000;
    for (let i = 1; i <= 8; i++) J(core.routerMove(A, e.a[0] + ((e.b[0] - e.a[0]) * i) / 8, e.a[1] + ((e.b[1] - e.a[1]) * i) / 8, 0));
    let r = J(core.routerClick(A, e.b[0], e.b[1], 0));
    if (r.ok && !r.ops) r = J(core.routerFinish(A));
    const ops = r.ops ?? [];
    check("route selected (Shift+X): starts on the pad's anchor; the click finishes, the sequence still on",
      startOk && r.ok && ops.length > 0 && r.state.routeSelected === true && gone(e),
      { start: s.ok ? s.state.start : s.error, routing: s.state?.routing, ops: ops.length, routeSelected: r.state?.routeSelected });
    if (ops.length) share("route selected", ops);
    const n = J(core.routerRouteSelectedNext(A));
    check("route selected: nothing left, the sequence ends", n.ok && !n.state.routing && !n.state.routeSelected && !(n.ops ?? []).length,
      { ok: n.ok, error: n.error, routing: n.state?.routing, routeSelected: n.state?.routeSelected, ops: (n.ops ?? []).length });
  }

  // Shift+X, then Esc: the sequence ends, nothing changes
  {
    const e = lone[1];
    const s = J(core.routerRouteSelected(A, JSON.stringify([e.aItem]), 0));
    const c = J(core.routerCancel(A));
    check("route selected: Esc ends the sequence, no change", s.ok && s.state.routing && c.ok && !c.state.routing && !c.state.routeSelected && !(c.ops ?? []).length && converged().same,
      { start: s.ok, routeSelected: c.state?.routeSelected, ops: (c.ops ?? []).length });
  }

  // Shift+F on a footprint: what the router finishes comes as ops in a row; one it can't is the user's (skipped)
  {
    const fps = J(core.listItems(A, "FOOTPRINT", 0));
    const unroutedOn = (fp) => ratsnest().filter((e) => e.aTop === fp.kiid || e.bTop === fp.kiid).length;
    const fp = fps.filter((f) => !f.locked && f.bbox[2] < 8e6 && f.bbox[3] < 8e6).map((f) => ({ f, n: unroutedOn(f) })).filter((x) => x.n >= 2).sort((a, b) => b.n - a.n)[0];
    if (!fp) {
      check("attempt finish selected: a footprint with unrouted pads", false);
    } else {
      const before = unroutedOn(fp.f);
      let r = J(core.routerRouteSelected(A, JSON.stringify([fp.f.kiid]), 2));
      const groups = [];
      let skipped = 0, guard = 0;
      while (r.ok && guard++ < 40) {
        if ((r.ops ?? []).length) groups.push(r.ops);
        if (r.state.routing) {
          skipped++;
          r = J(core.routerRouteSelectedSkip(A));
          if ((r.ops ?? []).length) groups.push(r.ops);
        }
        if (!r.state.routeSelected) break;
        r = J(core.routerRouteSelectedNext(A));
      }
      // (a's copy has them all already: the others converge once they have the last)
      for (const [i, g] of groups.entries()) {
        const s = serverApply(g);
        check(`attempt finish selected group ${i + 1}: server accepts the ops`, s.ok, s);
      }
      const c = converged();
      check("attempt finish selected: server, a and b converge", c.same, c);
      const after = unroutedOn(fp.f);
      check("attempt finish selected (Shift+F): routes finished on the footprint's pads, the sequence ends",
        r.ok && !r.state.routeSelected && !r.state.routing && groups.length > 0 && after < before,
        { footprint: fp.f.ref, before, after, groups: groups.map((g) => g.length), skipped, error: r.error });
    }
  }
}

// 5. Drag a track with the router (drag 45)
{
  const tracks = J(core.listItems(A, "PCB_TRACK", 0)).filter((t) => !t.locked);
  let done = false;
  for (const t of tracks.slice(0, 40)) {
    const [x, y, w, h] = t.bbox;
    if (Math.max(w, h) < 2_000_000) continue;
    const cx = x + w / 2, cy = y + h / 2;
    const b = J(core.routerDragBegin(A, cx, cy, false, 0, ""));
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

// 5b. Drag a footprint with the router (pcbnew's D on a footprint, the component drag): Esc puts it
//     back; a drop moves it and its tracks follow, in one op group
{
  // Footprints with a track ending on them (a corner of the track's box inside the footprint's)
  const trackBoxes = J(core.listItems(A, "PCB_TRACK", 0)).map((t) => t.bbox);
  const inside = (b, x, y) => x >= b[0] && y >= b[1] && x <= b[0] + b[2] && y <= b[1] + b[3];
  const fps = J(core.listItems(A, "FOOTPRINT", 0)).filter((f) => !f.locked
    && trackBoxes.some(([x, y, w, h]) => [[x, y], [x + w, y + h], [x + w, y], [x, y + h]].some(([px, py]) => inside(f.bbox, px, py))));
  let done = false;
  for (const f of fps.slice(0, 40)) {
    const [x, y, w, h] = f.bbox;
    const cx = x + w / 2, cy = y + h / 2;
    const ids = JSON.stringify([f.kiid]);
    const b = J(core.routerDragBegin(A, cx, cy, false, 0, ids));
    if (!b.ok) continue;
    const m = J(core.routerDragMove(A, cx + 500_000, cy, 0));
    const c = J(core.routerDragCancel(A));
    const cancelled = c.ok && (c.ops ?? []).length === 0 && converged().same;
    const b2 = J(core.routerDragBegin(A, cx, cy, false, 0, ids));
    let m2;
    for (let i = 1; i <= 8; i++) m2 = timed("fp-drag-move", () => J(core.routerDragMove(A, cx + i * 100_000, cy, 0)));
    const r = J(core.routerDragEnd(A, cx + 800_000, cy, 2));
    const ops = r.ops ?? [];
    const moved = ops.some((o) => o.kiid === f.kiid && o.kind === "modify");
    const tracks = ops.filter((o) => /PCB_TRACK|PCB_ARC|PCB_VIA/.test(o.type)).length;
    if (!moved || !tracks) {
      // A footprint with no tracks on it: keep the move (shared to all three copies), try another
      if (ops.length) share("footprint drag (no tracks)", ops);
      continue;
    }
    const after = J(core.listItems(A, "FOOTPRINT", 0)).find((x) => x.kiid === f.kiid);
    out.footprintDrag = { kiid: f.kiid, state: b.state?.dragging, offset: m.state?.footprint, last: m2.state?.footprint,
      ops: ops.length, tracks, dx: after.bbox[0] - x, dy: after.bbox[1] - y };
    check("footprint drag: the router's component drag, its offset reported", b.ok && b.state.dragging && b2.ok
      && m.state?.footprint?.kiid === f.kiid && m.state.footprint.dx > 0, out.footprintDrag);
    check("footprint drag: Esc puts it back, no ops", cancelled, { c: c.ops?.length });
    check("footprint drag: the footprint moved and its tracks followed, one group", moved && tracks > 0
      && Math.abs(out.footprintDrag.dx - 800_000) <= 100_000 && Math.abs(out.footprintDrag.dy) <= 100_000, out.footprintDrag);
    share("footprint drag", ops);
    done = true;
    break;
  }
  check("footprint drag: found a footprint with tracks to drag", done, { candidates: fps.length });
  // Tracks and vias by kiid (D on a selection): the drag starts on the one nearest the pointer
  const t = J(core.listItems(A, "PCB_TRACK", 0)).find((x) => !x.locked && Math.max(x.bbox[2], x.bbox[3]) > 2_000_000);
  const [tx, ty, tw, th] = t.bbox;
  const b = J(core.routerDragBegin(A, tx + tw / 2 + 3_000_000, ty + th / 2, false, 0, JSON.stringify([t.kiid])));
  const c = J(core.routerDragCancel(A));
  check("track drag by kiid: starts away from the track, Esc changes nothing", b.ok && b.state.dragging && c.ok
    && (c.ops ?? []).length === 0 && converged().same, { b: b.error, c: c.ops?.length });
}

// 8. Differential pair (pcbnew's Route Differential Pair, 6): a pair's nets by KiCad's suffixes
//    (+/-, P/N, _P/_N); the route starts on one pad of the pair and lays both tracks
{
  const partner = (n) => {
    const m = /^(.*?)(\+|-|P|N)$/.exec(n);
    return m ? m[1] + { "+": "-", "-": "+", P: "N", N: "P" }[m[2]] : null;
  };
  const edges = ratsnest().filter((x) => x.aType === "PAD" && x.bType === "PAD" && x.netName);
  const names = new Set(edges.map((x) => x.netName));
  const e = edges.filter((x) => names.has(partner(x.netName))).sort((x, y) => x.length - y.length)[0];
  check("diff pair: the board has an unrouted pair", !!e, { nets: [...names].filter((n) => partner(n)) });
  if (e) {
    let c = J(core.routerConfigure(A, JSON.stringify({ mode: "walkaround", routeType: "diffPair" })));
    check("diff pair: router in pair mode", c.ok && c.state?.routeType === "diffPair", c);
    const s = J(core.routerStart(A, e.a[0], e.a[1], e.aLayer ?? 0, 0));
    out.diffPair = { net: e.netName, partner: partner(e.netName), start: s.ok ? "ok" : s.error, nets: s.state?.nets, sizes: s.state?.diffPair };
    check("diff pair: started on both nets of the pair", s.ok && s.state.routing && s.state.nets?.length === 2
      && s.state.nets.includes(e.netName) && s.state.nets.includes(partner(e.netName)), out.diffPair);
    check("diff pair: width and gap from the rules", s.ok && s.state.diffPair?.width > 0 && s.state.diffPair?.gap > 0, out.diffPair);
    let last = s;
    for (let i = 1; i <= 12; i++) {
      last = timed("dp-move", () => J(core.routerMove(A, e.a[0] + ((e.b[0] - e.a[0]) * i) / 12, e.a[1] + ((e.b[1] - e.a[1]) * i) / 12, 0)));
    }
    out.diffPair.previewTracks = last.state?.preview?.tracks?.length ?? 0;
    let r = J(core.routerClick(A, e.b[0], e.b[1], 0));
    if (r.ok && !r.ops) r = J(core.routerFinish(A));
    const added = (r.ops ?? []).filter((o) => o.kind === "add" && /PCB_TRACK|PCB_ARC/.test(o.type));
    const nets = [...new Set(added.map((o) => J(core.itemInfo(A, o.kiid))?.net))];
    out.diffPair.committed = { tracks: added.length, nets, error: r.error };
    check("diff pair: tracks committed on both nets, one group", r.ok && nets.length === 2
      && nets.includes(e.netName) && nets.includes(partner(e.netName)), out.diffPair);
    share("diff pair", r.ops ?? []);

    // A net that is not part of a pair: refused, with KiCad's reason
    const single = edges.find((x) => !partner(x.netName) || !names.has(partner(x.netName)));
    const sr = single ? J(core.routerStart(A, single.a[0], single.a[1], single.aLayer ?? 0, 0)) : null;
    if (sr?.ok) J(core.routerCancel(A));
    check("diff pair: a net without a partner is refused", !!single && !sr.ok && /pair|complement|coupled/i.test(sr.error ?? ""),
      { net: single?.netName, sr });
    c = J(core.routerConfigure(A, JSON.stringify({ routeType: "single" })));
    check("diff pair: back to single tracks", c.ok && c.state?.routeType === "single", c);
  }
}

// 11. pcbnew's Select Track/Via Width menu and size keys while routing (M11 a1; nothing here is an op):
//     Use Starting Track Width takes the width of the track a route starts on until W overrides it (issue
//     #24644: the first W already steps); W / Shift+W and ' / \ step through the lists as
//     BOARD_EDITOR_CONTROL does (index 0, the net class's, left out); Use Custom Values; Use Net Class Values.
{
  const nextIndex = (i, fwd, n) => {
    if (n <= 1) return 0;
    let x = i + (fwd ? 1 : -1);
    if (x >= n) x = 1;
    else if (x < 1) x = n - 1;
    return x;
  };
  const mm = (v) => Math.round(v * 1e6);
  const cfg = (c) => J(core.routerConfigure(A, JSON.stringify(c)));
  const inf = () => J(core.routerInfo(A));
  J(core.routerCancel(A));
  cfg({ mode: "walkaround", sizes: "netclass" });
  let i0 = inf();
  check("sizes: net class values", i0.trackWidthIndex === 0 && i0.viaSizeIndex === 0 && !i0.useConnectedWidth && !i0.useCustom,
    { trackWidthIndex: i0.trackWidthIndex, viaSizeIndex: i0.viaSizeIndex, useConnectedWidth: i0.useConnectedWidth });
  // Steps with nothing routing, as pcbnew's keys on an empty selection
  const nw = i0.trackWidths.length, nv = i0.viaSizes.length;
  const w1 = cfg({ step: { what: "trackWidth", increase: true } });
  const v1 = cfg({ step: { what: "viaSize", increase: false } });
  const i1 = inf();
  out.sizes = { trackWidths: i0.trackWidths, viaSizes: i0.viaSizes, afterSteps: [i1.trackWidthIndex, i1.viaSizeIndex] };
  check("sizes: W and \\ step the lists, the net class's entry left out",
    w1.ok && v1.ok && i1.trackWidthIndex === nextIndex(0, true, nw) && i1.viaSizeIndex === (nv > 0 ? nextIndex(0, false, nv) : 0),
    out.sizes);
  const w2 = cfg({ step: { what: "trackWidth", increase: false } });
  check("sizes: Shift+W steps back", w2.ok && inf().trackWidthIndex === nextIndex(i1.trackWidthIndex, false, nw), inf().trackWidthIndex);
  check("sizes: a bad step is refused", !cfg({ step: { what: "nothing" } }).ok);

  // Use Starting Track Width: a route starting on a track takes its width
  const tracks = J(core.listItems(A, "PCB_TRACK", 0));
  let started = null;
  cfg({ sizes: "connected" });
  check("sizes: Use Starting Track Width is checked", inf().useConnectedWidth === true);
  for (const t of tracks.slice(0, 40)) {
    const s = J(core.routerStart(A, t.x, t.y, -1, 0));
    if (s.ok && s.state?.widthSource === "existing track") {
      started = { track: t.kiid, width: s.state.width };
      break;
    }
    J(core.routerCancel(A));
  }
  check("sizes: a route started on a track takes the track's width", !!started, { tried: Math.min(40, tracks.length) });
  if (started) {
    J(core.routerMove(A, tracks[0].x + 1_000_000, tracks[0].y, 0));
    const before = inf();
    const w = cfg({ step: { what: "trackWidth", increase: true } });
    const listed = before.trackWidths;
    const want = listed.length > 1 ? listed[nextIndex(before.trackWidthIndex, true, listed.length)] : null;
    out.sizes.connected = { started, afterW: w.state?.width, widthSource: w.state?.widthSource, want };
    check("sizes: the first W overrides the starting width (#24644)",
      w.ok && (listed.length <= 1 || (w.state?.widthSource !== "existing track" && w.state?.width === want)), out.sizes.connected);
    J(core.routerCancel(A));
  }

  // Use Custom Values (Q): checked as DIALOG_TRACK_VIA_SIZE does, then the route takes them. (As in pcbnew, Use
  // Custom Values leaves Use Starting Track Width on, and each route's start clears the override: a route started on
  // a track would still take its width. Net class values first, so the pad's route below shows the custom ones.)
  cfg({ sizes: "netclass" });
  check("sizes: a custom via hole as wide as the via is refused",
    !cfg({ custom: { track: mm(0.3), via: mm(0.6), drill: mm(0.6) } }).ok);
  check("sizes: a custom width under 0.01 mm is refused", !cfg({ custom: { track: 5000, via: mm(0.6), drill: mm(0.3) } }).ok);
  const cu = cfg({ custom: { track: mm(0.27), via: mm(0.71), drill: mm(0.33) } });
  const ic = inf();
  check("sizes: custom values are used", cu.ok && ic.useCustom && ic.custom.track === mm(0.27) && ic.custom.via === mm(0.71)
    && ic.custom.drill === mm(0.33) && !ic.useConnectedWidth, { ok: cu.ok, custom: ic.custom, useCustom: ic.useCustom });
  if (pads[0]) {
    const s = J(core.routerStart(A, pads[0].a[0], pads[0].a[1], pads[0].aLayer ?? 0, 0));
    check("sizes: a route takes the custom width and via", s.ok && s.state.width === mm(0.27)
      && s.state.via.diameter === mm(0.71) && s.state.via.drill === mm(0.33), s.state);
    J(core.routerCancel(A));
  }
  cfg({ sizes: "netclass" });
  const ib = inf();
  check("sizes: back to net class values", !ib.useCustom && !ib.useConnectedWidth && ib.trackWidthIndex === 0 && ib.viaSizeIndex === 0);
  check("sizes: none of this changed the board", converged().same);
}

// 7. A peer changes the project file (issue #1): a new net class for one net, track width and via
//    presets. a receives it as a live client does (the server's canonical op) and routes that net at
//    once: the new class's width, clearance and via, and the new presets, with no reload. Then the
//    op's undo (its "before"): the old widths, and the preset chosen meanwhile falls back to the
//    net class's.
{
  const mm = (v) => Math.round(v * 1e6);
  const free = ratsnest().filter((x) => x.aType === "PAD" && x.bType === "PAD" && x.aLayer === x.bLayer && x.length > 1_000_000 && x.netName && !/[*?[\]]/.test(x.netName));
  const e = free.sort((x, y) => x.length - y.length)[0];
  check("project file: found an unrouted net", !!e, { n: free.length });
  const startOn = () => {
    const s = J(core.routerStart(A, e.a[0], e.a[1], e.aLayer ?? 0, 0));
    // Along the way to the far pad, short of it: the preview is the route so far
    for (let i = 1; i <= 9; i++) s.last = J(core.routerMove(A, e.a[0] + ((e.b[0] - e.a[0]) * i) / 10, e.a[1] + ((e.b[1] - e.a[1]) * i) / 10, 0));
    return s;
  };
  J(core.routerConfigure(A, JSON.stringify({ mode: "walkaround", trackWidthIndex: 0, viaSizeIndex: 0 })));
  const old = startOn();
  J(core.routerCancel(A));
  const pf = J(core.collabStateOf(A, "project-file"));
  const text = Buffer.from(pf.state, "base64").toString("utf8");
  const pro = JSON.parse(text);
  const base = pro.net_settings.classes.find((c) => c.name === "Default");
  const cls = { ...base, name: "Power_Test", priority: 0, track_width: 0.5, clearance: 0.3, via_diameter: 0.9, via_drill: 0.45 };
  check("project file: the new class differs from the old width", old.ok && old.state.width !== mm(cls.track_width), old);
  pro.net_settings.classes.push(cls);
  pro.net_settings.netclass_patterns = [...(pro.net_settings.netclass_patterns ?? []), { netclass: cls.name, pattern: e.netName }];
  pro.board.design_settings.track_widths = [0.0, 0.35, 0.6];
  pro.board.design_settings.via_dimensions = [{ diameter: 0.0, drill: 0.0 }, { diameter: 1.0, drill: 0.5 }];
  const op = { kind: "modify", kiid: "project-file", state: Buffer.from(JSON.stringify(pro, null, 2)).toString("base64") };
  const rs = J(core.collabApply(S, JSON.stringify([op]), true));
  check("project file: server applies the op", rs.ok && rs.ops.length === 1 && rs.ops[0].kiid === "project-file", rs);
  const canonical = rs.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after }));
  for (const [h, n] of [[A, "a"], [B, "b"]]) {
    const r = J(core.collabApply(h, JSON.stringify(canonical), false));
    check(`project file: ${n} applies the server's op`, r.ok, r);
  }

  const info2 = J(core.routerInfo(A));
  check("project file: the router's presets are the new ones, no reload",
    JSON.stringify(info2.trackWidths) === JSON.stringify([0, mm(0.35), mm(0.6)])
      && info2.viaSizes.length === 2 && info2.viaSizes[1].diameter === mm(1.0) && info2.viaSizes[1].drill === mm(0.5),
    { trackWidths: info2.trackWidths, viaSizes: info2.viaSizes });

  const s = startOn();
  const preview = s.last ?? s;
  const widths = [...new Set((preview.state?.preview?.tracks ?? []).map((t) => t.width))];
  out.projectFile = { net: e.netName, oldWidth: old.state?.width, width: s.state?.width, widthSource: s.state?.widthSource,
    clearance: s.state?.clearance, via: s.state?.via, previewWidths: widths };
  check("project file: routing the net uses the new class's width", s.ok && s.state.width === mm(cls.track_width) && s.state.net === e.netName, out.projectFile);
  check("project file: ...its clearance and via", s.ok && s.state.clearance === mm(cls.clearance)
    && s.state.via.diameter === mm(cls.via_diameter) && s.state.via.drill === mm(cls.via_drill), out.projectFile);
  check("project file: the preview is drawn at that width", widths.length === 1 && widths[0] === mm(cls.track_width), out.projectFile);

  // A preset chosen while routing: the new list's
  const c = J(core.routerConfigure(A, JSON.stringify({ trackWidthIndex: 2 })));
  check("project file: a new preset applies to the route", c.ok && c.state?.width === mm(0.6), c.state);
  J(core.routerCancel(A));
  J(core.routerConfigure(A, JSON.stringify({ trackWidthIndex: 0 })));
  const { rec, ops } = route(e);
  check("project file: the route commits", ops.some((o) => o.type === "PCB_TRACK"), rec);
  share("project file route", ops);

  // The op's undo, on the live client: the class and presets are gone, a chosen preset with them
  J(core.routerConfigure(A, JSON.stringify({ trackWidthIndex: 2, viaSizeIndex: 1 })));
  const undo = [{ kind: "modify", kiid: "project-file", state: rs.ops[0].before }];
  const ru = J(core.collabApply(S, JSON.stringify(undo), true));
  for (const h of [A, B]) J(core.collabApply(h, JSON.stringify(ru.ops.map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after }))), false));
  const info3 = J(core.routerInfo(A));
  check("project file undone: presets back, the chosen ones fall back to the net class's",
    ru.ok && info3.trackWidths.length <= 1 && info3.trackWidthIndex === 0 && info3.viaSizeIndex === 0,
    { trackWidths: info3.trackWidths, trackWidthIndex: info3.trackWidthIndex, viaSizeIndex: info3.viaSizeIndex });
  const back = startOn();
  J(core.routerCancel(A));
  check("project file undone: the net routes at its old width again", back.ok && back.state.width === old.state.width,
    { old: old.state?.width, now: back.state?.width });
  check("project file: server, a and b converge", converged().same, converged());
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
