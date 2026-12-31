// SPDX-License-Identifier: AGPL-3.0-or-later
// Core-level test of the relative skew of two tracks (core-harness/src/pcb_skew.h, KiCad's DIFF_PHASE_SKEW_TOOL), under
// Node, on a board made for it: a pair from J1 to U1, whose N track has a detour of a known length (skew-board.mjs).
//
//   node pcb-skew-smoke.mjs <kicad-web-core.mjs>

import { pathToFileURL } from "node:url";
import { DETOUR, skewBoard } from "./skew-board.mjs";

const { default: create } = await import(pathToFileURL(process.argv[2]).href);
const core = await create();
const cfg = "/home/web_user/.config/kicad";
for (const d of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(d);
  core.FS.writeFile(`${d}/kicad_advanced`, `MaximumThreads=8\n`);
  core.FS.writeFile(`${d}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
}
core.init("{}");

const J = JSON.parse;
const checks = [];
const check = (what, ok, extra) => {
  checks.push(!!ok);
  console.error(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : " " + JSON.stringify(extra ?? {}).slice(0, 900)}`);
};

const load = (options) => core.loadBoard(new TextEncoder().encode(skewBoard(options)), new TextEncoder().encode("{}"));
const at = (net, x, y) => ({ net, x: x * 1e6, y: y * 1e6 });
const skew = (h, request) => J(core.pcbSkew(h, JSON.stringify(request)));
/** A track's value at an x (mm), or undefined off it. */
const valueAt = (t, x) => {
  for (let i = 0; i < t.segments.length; i += 6) {
    const [x0, , x1, , , v] = t.segments.slice(i, i + 6);
    if (Math.min(x0, x1) <= x * 1e6 && x * 1e6 <= Math.max(x0, x1)) return v;
  }
  return undefined;
};
const near = (a, b, by = 60) => typeof a === "number" && Math.abs(a - b) <= by;

const h = load();

// What is under the pointer
{
  const under = (x, y, more = {}) => J(core.pcbSkewAt(h, JSON.stringify({ x: x * 1e6, y: y * 1e6, reach: 50000, layer: 0, ...more }))).hit;
  const p = under(15, 10), none = under(15, 12), a = under(15, 15), sameNet = under(15, 15, { after: "/A" }), b = under(15, 16, { after: "/A" });
  const pairAfter = under(15, 10, { after: "/A" });
  check("a track of a pair is found with its pair's nets", p?.net === "/D_P" && p.pair?.join() === "/D_P,/D_N" && p.nets.length === 2, p);
  check("one that isn't in a pair, alone", a?.net === "/A" && !a.pair && a.nets.length === 1, a);
  check("a second track: another net's, and none of a pair", b?.net === "/B" && sameNet === null && pairAfter === null && none === null, { b, sameNet, pairAfter, none });
}

// The pair, from J1
{
  const r = skew(h, { a: at("/D_N", 15, 10.35) });
  const [neg, pos] = r.tracks ?? [];
  check("the pair of a clicked track: itself first, and from the part that comes first",
    r.ok && neg.net === "/D_N" && pos.net === "/D_P" && neg.from.ref === "J1" && neg.to.ref === "U1" && pos.from.pad === "1", r);
  check("no skew before the detour", near(valueAt(neg, 12), 0) && near(valueAt(pos, 12), 0), [valueAt(neg, 12), valueAt(pos, 12)]);
  check("after it, the longer track has its length more behind it", near(valueAt(neg, 30), DETOUR) && near(valueAt(pos, 30), -DETOUR), [valueAt(neg, 30), valueAt(pos, 30), DETOUR]);
  check("on the detour, in between", valueAt(neg, 21.2) > 0 && valueAt(neg, 21.2) < DETOUR, valueAt(neg, 21.2));
  check("the largest skew, and each track's length", near(r.max, DETOUR) && !r.delay && near(neg.total - pos.total, DETOUR) && near(pos.total, 30e6), { max: r.max, totals: [neg.total, pos.total] });
  const same = skew(h, { a: at("/D_N", 35, 10.3) });
  check("the same from anywhere on the track", JSON.stringify(same) === JSON.stringify(r));

  // The signal from the other end
  const t = skew(h, { a: at("/D_N", 15, 10.35), turned: true });
  const far = t.tracks?.[0] ?? { segments: [] };
  check("turned around, the skew is at J1's end", t.ok && far.from.ref === "U1" && near(valueAt(far, 12), DETOUR) && near(valueAt(far, 30), 0), [far.from, valueAt(far, 12), valueAt(far, 30)]);
}

// Two tracks that aren't a pair
{
  const r = skew(h, { a: at("/A", 15, 15), b: at("/B", 15, 16) });
  const [a, b] = r.tracks ?? [];
  check("two tracks picked one by one", r.ok && a.net === "/A" && b.net === "/B" && near(valueAt(a, 12), 0) && near(valueAt(b, 35), DETOUR) && near(valueAt(a, 35), -DETOUR), r.error ?? [valueAt(a, 12), valueAt(b, 35)]);
}

// Why not
{
  const alone = skew(h, { a: at("/A", 15, 15) }), loose = skew(h, { a: at("/A", 15, 15), b: at("/LOOSE", 15, 19) }), gone = skew(h, { a: at("/NONE", 0, 0) });
  check("a track of no pair needs a second", !alone.ok && /^A isn't part of a differential pair/.test(alone.error), alone);
  check("a track that ends nowhere says so", !loose.ok && loose.error.startsWith("LOOSE has no complete track"), loose);
  check("a net without tracks says so", !gone.ok && /^NONE has no tracks/.test(gone.error), gone);
}
core.freeBoard(h);

// A pad that is its net's source says where the signal starts
{
  const s = load({ source: "(sim_electrical_type source)" });
  const r = s ? skew(s, { a: at("/D_N", 15, 10.3) }) : { ok: false };
  check("a source pad is where the signal starts, on both tracks", r.ok && r.tracks.every((t) => t.from.ref === "U1"), r.ok ? r.tracks.map((t) => t.from) : r);
  if (s) core.freeBoard(s);
}

// A via in each pad, with a stub from the pad's middle to it: the net still ends at the pad, wherever it's picked
{
  const s = load({ back: true });
  for (const [where, x] of [["along the track", 15], ["at the via", 10.02], ["at the stub", 10]]) {
    const r = skew(s, { a: at("/D_N", x, 10.3) });
    const [neg, pos] = r.tracks ?? [];
    check(`with a via in each pad, picked ${where}`,
      r.ok && neg.from.ref === "J1" && neg.to.ref === "U1" && pos.to.ref === "U1" && near(valueAt(neg, 30), DETOUR) && near(valueAt(pos, 30), -DETOUR),
      r.ok ? r.tracks.map((t) => [t.from.ref, t.to.ref, valueAt(t, 30)]) : r);
  }
  core.freeBoard(s);
}

const failed = checks.filter((ok) => !ok).length;
console.error(`${checks.length - failed}/${checks.length} checks passed`);
process.exit(failed ? 1 : 0);
