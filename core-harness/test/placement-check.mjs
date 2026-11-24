// SPDX-License-Identifier: AGPL-3.0-or-later
// Checks a scripted placement run (scripts/placement/smoke.sh): the native and the wasm harness must
// give the same answer at every step, and every action's result must be what pcbnew's rules give,
// recomputed here from the boxes before the action (ALIGN_DISTRIBUTE_TOOL: the target is a locked
// item, the one under the cursor if several are, else the unlocked item under the cursor, else the
// outermost; Distribute's deltas as libs/kimath/src/geometry/distribute.cpp computes them). Prints one
// line per check; exit 1 on any failure.
//
//   node placement-check.mjs <script.json> <native.json> <wasm.json> [report.json]

import { readFileSync, writeFileSync } from "node:fs";

const [scriptPath, nativePath, wasmPath, reportPath] = process.argv.slice(2);
const script = JSON.parse(readFileSync(scriptPath, "utf8"));
const native = JSON.parse(readFileSync(nativePath, "utf8"));
const wasm = JSON.parse(readFileSync(wasmPath, "utf8"));
const checks = [];
const check = (name, ok, extra) => {
  checks.push({ name, ok: !!ok, ...(ok ? {} : { extra }) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + JSON.stringify(extra).slice(0, 800)}`);
};

check("both runs completed every step", native.ok && wasm.ok && native.steps.length === script.steps.length && wasm.steps.length === script.steps.length,
  { native: native.steps?.length, wasm: wasm.steps?.length, script: script.steps.length });

// Created items get random UUIDs on each side, and so do items the file has none for (KiCad gives
// them one at load, e.g. the same one in every footprint's state here): compare with UUIDs that are
// not in the board file masked, inside the items' protobuf states too
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const known = new Set(readFileSync(script.board, "utf8").match(UUID) ?? []);
const maskUuids = (text) => text.replace(UUID, (u) => (known.has(u) ? u : "<uuid>"));
const mask = (r, created) => {
  const norm = (v) => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x)]));
    if (typeof v === "string" && v.length > 64 && /^[A-Za-z0-9+/]+=*$/.test(v)) return maskUuids(Buffer.from(v, "base64").toString("latin1"));
    // Display numbers from libm (a polar angle) may differ in the last bit between the C libraries
    if (typeof v === "number" && !Number.isInteger(v)) return Number(v.toPrecision(12));
    return typeof v === "string" ? maskUuids(v) : v;
  };
  let s = JSON.stringify(norm(r));
  for (const [i, k] of (created ?? []).entries()) s = s.replaceAll(k, `<new ${i}>`);
  return s;
};
let differ = 0;
const examples = [];
native.steps.forEach((n, i) => {
  const a = mask(n.result, n.result?.kiids), b = mask(wasm.steps[i]?.result, wasm.steps[i]?.result?.kiids);
  if (a !== b) {
    differ++;
    if (examples.length < 5) examples.push({ step: i, label: script.steps[i].label, native: n.result, wasm: wasm.steps[i]?.result });
  }
});
check(`native and wasm agree on all ${native.steps.length} steps`, differ === 0, { differ, examples });

// ---- pcbnew's rules, recomputed

/** KiROUND: round half away from zero. */
const kiround = (v) => (v < 0 ? -Math.round(-v) : Math.round(v));
/** BOX2I::Centre(): position + size / 2, integer division. */
const cx = (b) => b[0] + Math.trunc((b[2] - b[0]) / 2);
const cy = (b) => b[1] + Math.trunc((b[3] - b[1]) / 2);
const EDGE = {
  left: [(b) => b[0], false, "x"],
  centerX: [cx, false, "x"],
  right: [(b) => b[2], true, "x"],
  top: [(b) => b[1], false, "y"],
  centerY: [cy, false, "y"],
  bottom: [(b) => b[3], true, "y"],
};
const contains = (b, p) => p.x >= b[0] && p.x <= b[2] && p.y >= b[1] && p.y <= b[3];
const shift = (b, axis, d) => (axis === "x" ? [b[0] + d, b[1], b[2] + d, b[3]] : [b[0], b[1] + d, b[2], b[3] + d]);

/** GetDeltasForDistributeByGaps / ByPoints. */
function deltasByGaps(spans) {
  const d = spans.map(() => 0);
  if (spans.length < 3) return d;
  let totalGap = spans.at(-1)[0] - spans[0][1];
  for (let i = 1; i < spans.length - 1; i++) totalGap -= spans[i][1] - spans[i][0];
  const per = totalGap / (spans.length - 1);
  let target = spans[0][1];
  for (let i = 1; i < spans.length - 1; i++) {
    d[i] = target - spans[i][0] + kiround(i * per);
    target += spans[i][1] - spans[i][0];
  }
  return d;
}
function deltasByPoints(pos) {
  const d = pos.map(() => 0);
  if (pos.length < 3) return d;
  const gap = (pos.at(-1) - pos[0]) / (pos.length - 1);
  for (let i = 1; i < pos.length - 1; i++) d[i] = pos[0] + kiround(i * gap) - pos[i];
  return d;
}

/** What each selected item's box should be after the action, by pcbnew's rules. */
function expectedAlign(c, before) {
  const [edge, extremeIsMax, axis] = EDGE[c.mode];
  const units = new Map();
  for (const b of before) {
    const unit = c.units?.[b.kiid] ?? b.kiid;
    if (!units.has(unit)) units.set(unit, { unit, box: b.box, locked: b.locked || (c.locked ?? []).includes(unit) });
  }
  const order = (a, b) => (extremeIsMax ? edge(b.box) - edge(a.box) : edge(a.box) - edge(b.box));
  const free = [...units.values()].filter((u) => !u.locked).sort(order);
  const locked = [...units.values()].filter((u) => u.locked).sort(order);
  const pool = locked.length ? locked : free;
  const target = edge((pool.find((u) => contains(u.box, c.cursor)) ?? pool[0]).box);
  const moveOf = new Map(free.map((u) => [u.unit, target - edge(u.box)]));
  return {
    target,
    boxes: before.map((b) => {
      const d = moveOf.get(c.units?.[b.kiid] ?? b.kiid);
      return d === undefined ? b.box : shift(b.box, axis, d);
    }),
    moved: free.length,
  };
}

function expectedDistribute(c, before) {
  const axis = c.mode.startsWith("horizontal") ? "x" : "y";
  const gaps = c.mode.endsWith("Gaps");
  const key = gaps ? (b) => (axis === "x" ? b[0] : b[1]) : axis === "x" ? cx : cy;
  const sorted = [...before].sort((a, b) => key(a.box) - key(b.box));
  const keys = sorted.map((s) => key(s.box));
  const tie = keys.some((k, i) => i > 0 && k === keys[i - 1]);
  const d = gaps
    ? deltasByGaps(sorted.map((s) => (axis === "x" ? [s.box[0], s.box[2]] : [s.box[1], s.box[3]])))
    : deltasByPoints(keys);
  const moveOf = new Map(sorted.map((s, i) => [s.kiid, d[i]]));
  return { tie, boxes: before.map((b) => shift(b.box, axis, moveOf.get(b.kiid) ?? 0)) };
}

const sorted = (xs) => [...xs].sort();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** KiCad's RotatePoint() about a centre (exact for multiples of 90°, as trigo.cpp's shortcuts). */
function rotatePoint([x, y], [cx, cy], deg) {
  const a = (((deg % 360) + 360) % 360);
  const ox = x - cx, oy = y - cy;
  let p;
  if (a === 0) p = [ox, oy];
  else if (a === 90) p = [oy, -ox];
  else if (a === 180) p = [-ox, -oy];
  else if (a === 270) p = [-oy, ox];
  else {
    const s = Math.sin((a * Math.PI) / 180), c = Math.cos((a * Math.PI) / 180);
    p = [kiround(oy * s + ox * c), kiround(oy * c - ox * s)];
  }
  return [p[0] + cx, p[1] + cy];
}
const angleEq = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180) < 1e-6;
/** The dialogs' polar entry (FromPolar, then KiROUND). */
const offsetOf = (o) =>
  o.polar ? [kiround(o.r * Math.cos((o.angle * Math.PI) / 180)), kiround(o.r * Math.sin((o.angle * Math.PI) / 180))] : [o.dx, o.dy];
const multiset = (pts) => pts.map((p) => p.join(",")).sort();

/** ARRAY_GRID_OPTIONS::GetTransform() (no stagger), then where each copy goes. */
function gridPositions(g, p0) {
  const out = [];
  const extX = Math.trunc(((g.nx - 1) * g.dx + (g.ny - 1) * g.offsetX) / 2);
  const extY = Math.trunc(((g.ny - 1) * g.dy + (g.nx - 1) * g.offsetY) / 2);
  for (let n = 0; n < g.nx * g.ny; n++) {
    const cx = n % g.nx, cy = Math.trunc(n / g.nx);
    let x = cx * g.dx + cy * g.offsetX, y = cy * g.dy + cx * g.offsetY;
    if (g.centred) (x -= extX), (y -= extY);
    out.push([p0[0] + x, p0[1] + y]);
  }
  return out;
}

/** The placement dialogs' actions (KiCad patch 0035), recomputed. */
function checkDialog(c, before, after, act, fails) {
  const pos = (b) => b.pos;
  if (c.kind === "moveExact") {
    const t = offsetOf(c.opts);
    const rot = c.opts.rotation ?? 0;
    if (rot === 0) {
      after.forEach((a, i) => {
        const want = [before[i].pos[0] + t[0], before[i].pos[1] + t[1]];
        if (!same(a.pos, want)) fails.push({ item: a.kiid, pos: a.pos, want });
      });
    } else if (c.opts.anchor === "item") {
      after.forEach((a, i) => {
        if (!same(a.pos, before[i].pos) || !angleEq(a.angle, before[i].angle + rot)) fails.push({ item: a.kiid, pos: a.pos, angle: a.angle, before: before[i] });
      });
    } else if (c.opts.anchor === "localOrigin") {
      after.forEach((a, i) => {
        const want = rotatePoint([before[i].pos[0] + t[0], before[i].pos[1] + t[1]], c.opts.localOrigin, rot);
        if (!same(a.pos, want) || !angleEq(a.angle, before[i].angle + rot)) fails.push({ item: a.kiid, pos: a.pos, want });
      });
    } else {
      // About the selection's center: every item turns by the angle, distances between them stay
      after.forEach((a, i) => {
        if (!angleEq(a.angle, before[i].angle + rot)) fails.push({ item: a.kiid, angle: a.angle, want: before[i].angle + rot });
      });
      const d = (xs) => Math.hypot(xs[0].pos[0] - xs[1].pos[0], xs[0].pos[1] - xs[1].pos[1]);
      if (Math.abs(d(after) - d(before)) > 2) fails.push({ distance: d(after), want: d(before) });
    }
    return;
  }
  if (c.kind === "positionRelative") {
    const ib = wasm.steps[c.infoBefore].result, ia = wasm.steps[c.infoAfter].result;
    const want = offsetOf(c.offset);
    if (!same(ia.offset, want)) fails.push({ offsetAfter: ia.offset, want });
    // Everything moved by the same vector: the anchor's
    const v = [ia.anchor[0] - ib.anchor[0], ia.anchor[1] - ib.anchor[1]];
    after.forEach((a, i) => {
      const w = [before[i].pos[0] + v[0], before[i].pos[1] + v[1]];
      if (!same(a.pos, w)) fails.push({ item: a.kiid, pos: a.pos, want: w });
    });
    return;
  }
  if (c.kind === "createArray") {
    if (c.stacked) {
      if (act?.ok !== false || act?.stacked !== c.stacked) fails.push({ act, want: { ok: false, stacked: c.stacked } });
      return;
    }
    if (c.arrange) {
      // The first item stays; the next goes to the first's position plus the next grid step
      const moved = after.filter((a, i) => !same(a.pos, before[i].pos));
      const stayed = after.find((a, i) => same(a.pos, before[i].pos));
      if (moved.length !== 1 || !stayed) fails.push({ moved: moved.length, want: 1 });
      else if (!same(moved[0].pos, [stayed.pos[0] + c.opts.grid.dx, stayed.pos[1] + c.opts.grid.dy])) fails.push({ arranged: moved[0].pos, from: stayed.pos });
      return;
    }
    const p0 = before[0].pos;
    let want;
    if (c.opts.type === "grid") want = gridPositions(c.opts.grid, p0);
    else {
      const k = c.opts.circular;
      want = [];
      for (let n = 0; n < k.count; n++) {
        const deg = (k.angle === 0 || k.fullCircle ? (360 * n) / k.count : k.angle * n) + k.offsetAngle;
        want.push(rotatePoint(p0, [k.centerX, k.centerY], k.clockwise ? -deg : deg));
      }
    }
    const got = after.map(pos);
    if (!same(multiset(got), multiset(want))) fails.push({ positions: got, want });
    if (c.opts.type === "circular" && c.opts.circular.rotateItems) {
      const angles = after.map((a) => a.angle);
      const wantAngles = want.map((_, n) => before[0].angle - (360 * n) / c.opts.circular.count);
      if (!wantAngles.every((w) => angles.some((a) => angleEq(a, w)))) fails.push({ angles, wantAngles });
    }
    // Copies of footprints get unique references (reannotate)
    if (c.opts.reannotate && !c.opts.confirmStacked) {
      const refs = after.map((a) => a.ref);
      if (new Set(refs).size !== refs.length) fails.push({ refs, want: "all different" });
    }
  }
}

for (const c of script.checks ?? []) {
  const result = (i) => (i === null || i === undefined ? null : wasm.steps[i]?.result);
  const before = result(c.before)?.items ?? [];
  const after = result(c.after)?.items ?? [];
  const fa = result(c.forAction) ?? {};
  const act = result(c.act);
  const fails = [];

  if (c.stops) {
    if ((fa.items ?? []).length) fails.push({ items: fa.items, want: [] });
    if (!fa.lockedFiltered) fails.push({ lockedFiltered: fa.lockedFiltered, want: true });
    if (!same(after.map((a) => a.box), before.map((b) => b.box))) fails.push({ moved: "something moved" });
    check(`${c.kind}${c.mode ? ` ${c.mode}` : ""}: ${c.label}`, fails.length === 0, fails);
    continue;
  }

  if (!same(sorted(fa.items ?? []), sorted(c.kiids))) fails.push({ forAction: fa.items, want: c.kiids });
  if (!act?.ok && !c.stacked) fails.push({ act });

  if (["moveExact", "positionRelative", "createArray"].includes(c.kind)) {
    checkDialog(c, before, after, act, fails);
  } else if (c.kind === "align") {
    const e = expectedAlign(c, before);
    after.forEach((a, i) => {
      if (!same(a.box, e.boxes[i])) fails.push({ item: a.kiid, box: a.box, want: e.boxes[i], target: e.target });
    });
    if (act?.moved !== e.moved) fails.push({ moved: act?.moved, want: e.moved });
  } else if (c.kind === "distribute") {
    const e = expectedDistribute(c, before);
    if (e.tie) fails.push({ tie: "two items share the sort key: the order is the sort's, not pcbnew's rule" });
    after.forEach((a, i) => {
      if (!same(a.box, e.boxes[i])) fails.push({ item: a.kiid, box: a.box, want: e.boxes[i] });
    });
  }
  check(`${c.kind}${c.mode ? ` ${c.mode}` : ""}: ${c.label}`, fails.length === 0, fails);
}

// KiCad's polar conversions (ToPolarDeg / FromPolar)
script.steps.forEach((s, i) => {
  if (s.op !== "polar") return;
  const r = wasm.steps[i]?.result ?? {};
  const ok = s.convert.toPolar
    ? Math.abs(r.r - Math.hypot(...s.convert.toPolar)) < 1e-6 && angleEq(r.angle, (Math.atan2(s.convert.toPolar[1], s.convert.toPolar[0]) * 180) / Math.PI)
    : Math.abs(r.x - s.convert.fromPolar[0] * Math.cos((s.convert.fromPolar[1] * Math.PI) / 180)) < 1e-6 &&
      Math.abs(r.y - s.convert.fromPolar[0] * Math.sin((s.convert.fromPolar[1] * Math.PI) / 180)) < 1e-6;
  check(`polar: ${s.label}`, ok, r);
});

if (reportPath) writeFileSync(reportPath, JSON.stringify({ board: script.board, steps: script.steps.length, checks }, null, 1));
process.exit(checks.every((c) => c.ok) ? 0 : 1);
