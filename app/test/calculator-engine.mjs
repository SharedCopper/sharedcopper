// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The PCB Calculator's engine (KiCad's formulas as WebAssembly, core-harness/calc) against the values that KiCad's own
// tests expect (qa/tests/common/transline_calculations, test_r_divider_solver.cpp, test_track_width_calculations.cpp),
// and what goes in and out of its memory.
//
//   node app/test/calculator-engine.mjs --wasm <kicad-web-calc.wasm>

import { readFileSync } from "node:fs";
import { Engine } from "../../plugins/calculator/src/engine.ts";

const path = process.argv[process.argv.indexOf("--wasm") + 1];
const engine = await Engine.load(readFileSync(path));
let failed = 0;

function step(name, run) {
  try {
    run();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
}
const near = (what, got, want, relative) => {
  if (!(Math.abs(got - want) <= Math.abs(want) * relative)) throw new Error(`${what} is ${got}, expected ${want}`);
};
const check = (what, ok) => {
  if (!ok) throw new Error(what);
};

const mm = 1e-3;
const COPPER = { rho: 1 / 5.8e7, mur: 1, murc: 1, rough: 0, len: 100 * mm, f: 1e9, hTop: 1e20, model: 0, specF: 1e9 };
const FR4 = { ...COPPER, er: 4.3, tand: 0.02 };
/** Work out @a p, solve for @a size with the impedance it had, and expect the size again. */
function back(kind, p, size, impedances = ["z0"], tolerance = 0.01) {
  const first = engine.line(kind, p);
  const want = Object.fromEntries(impedances.map((z) => [z, first.values[z].value]));
  const solved = engine.line(kind, { ...p, [size]: p[size] * 1.5, ...want, angle: first.values.angle?.value ?? Math.PI / 2 }, size);
  check("no size was found", solved.found);
  near(size, solved.values[size].value, p[size], tolerance);
  return first.values;
}

step("C1 coax: 50 Ω, its first other mode, and the size back", () => {
  const p = { ...COPPER, er: 1, tand: 0, dIn: 1.63 * mm, dOut: 3.75 * mm };
  const v = back("coax", p, "dIn");
  near("Z0", v.z0.value, 50, 0.01);
  near("the cutoff", v.cutoff.value, 35.4e9, 1 / 35.4);
  check("a mode below the cutoff", engine.line("coax", { ...p, f: 10e9 }).te === "");
  check("no mode above it", engine.line("coax", { ...p, f: 50e9 }).te.startsWith("H(1,1)"));
  back("coax", p, "dOut");
});
step("C2 coax: the loss of the dielectric", () => {
  const v = engine.line("coax", { ...FR4, dIn: 1 * mm, dOut: 3 * mm }).values;
  near("the loss", v.lossDielectric.value, ((Math.PI * 1e9 * Math.sqrt(4.3) * 0.02) / 299792458) * 0.1 * (20 / Math.LN10), 0.01);
});
step("C3 rectangular waveguide: WR-90", () => {
  const p = { ...COPPER, er: 1, tand: 0, w: 22.86 * mm, s: 10.16 * mm, f: 10e9 };
  const { values: v, te, tm } = engine.line("waveguide", p);
  near("the cutoff", v.cutoff.value, 6.557e9, 0.005);
  near("Z0", v.z0.value, 500, 0.04);
  near("the loss", v.lossConductor.value, 0.011, 0.3);
  check(`modes: ${te} / ${tm}`, te.startsWith("H(1,0)") && tm === "");
  back("waveguide", p, "w");
});
step("C4 twisted pair: Cat 5e", () => {
  const p = { ...COPPER, er: 2.3, tand: 0, dIn: 0.511 * mm, dOut: 1 * mm, len: 1, f: 100e6, twists: 49, erEnv: 1 };
  const v = back("twistedPair", p, "dOut");
  near("Z0", v.z0.value, 131.16, 0.01);
  near("εeff", v.erEff.value, 1.3947, 0.01);
});
step("C5 microstrip: under a cover, and the size back", () => {
  const p = { ...FR4, h: 0.2 * mm, w: 0.4 * mm, t: 35e-6 };
  back("microstrip", p, "w");
  const open = engine.line("microstrip", p).values.z0.value;
  const covered = engine.line("microstrip", { ...p, hTop: 0.2 * mm }).values.z0.value;
  check(`Z0 under a cover ${covered}, without ${open}`, covered < open);
});
step("C6 stripline: the size back", () => back("stripline", { ...FR4, h: 1.6 * mm, t: 35e-6, a: (1.6 * mm - 35e-6) / 2, w: 0.4 * mm }, "w"));
step("C7 coupled lines: the difference is twice the odd impedance", () => {
  for (const [kind, p] of [
    ["coupledMicrostrip", { ...FR4, h: 0.2 * mm, w: 0.3 * mm, s: 0.2 * mm, t: 35e-6 }],
    ["coupledStripline", { ...FR4, h: 1 * mm, w: 0.3 * mm, s: 0.2 * mm, t: 35e-6 }],
  ]) {
    const v = engine.line(kind, p).values;
    near(`Zdiff (${kind})`, v.zDiff.value, 2 * v.zOdd.value, 1e-6);
    if (v.zCommon) near(`Zcommon (${kind})`, v.zCommon.value, v.zEven.value / 2, 1e-6);
    check(`${kind}: even is above odd`, v.zEven.value > v.zOdd.value);
    // The width with the gap as it is, and the other way round
    back(kind, p, "w", ["zOdd"], 0.02);
    back(kind, p, "s", ["zOdd"], 0.02);
  }
});
step("C8 coplanar: metal under it lowers the impedance", () => {
  const p = { ...FR4, er: 4.4, h: 0.25 * mm, w: 0.5 * mm, s: 0.3 * mm, t: 35e-6 };
  near("Z0", engine.line("coplanar", { ...p, tand: 0, h: 0.8 * mm }).values.z0.value, 72.3, 0.02);
  const without = engine.line("coplanar", p).values.z0.value;
  const grounded = engine.line("coplanar", { ...p, backMetal: 1 }).values.z0.value;
  check(`${grounded} isn't under ${without}`, grounded < without);
  back("coplanar", p, "w");
  back("coplanar", p, "s");
});
step("C9 what a size can't reach is said", () => {
  const r = engine.line("microstrip", { ...FR4, h: 0.2 * mm, w: 0.4 * mm, t: 35e-6, z0: 5000, angle: 1 }, "w");
  check("a size for 5 kΩ", !r.found || r.values.w.status !== "fine" || !(r.values.w.value > 0));
});
step("C10 tracks: Brooks and Adam's fit, there and back", () => {
  const mil = 2.54e-5;
  for (const [thickness, internal, want] of [
    [1.378, false, 1.4164291025677085],
    [1.378, true, 1.513124408404138],
    [2.756, true, 2.208736063285966],
  ]) {
    const i = engine.trackCurrent(20 * mil, thickness * mil, 10, internal);
    near("the current", i, want, 1e-8);
    near("the width", engine.trackWidth(i, thickness * mil, 10, internal), 20 * mil, 1e-8);
  }
});
step("C11 dividers: three resistors where two can't", () => {
  const found = engine.dividers("E24", 19 / 6, 1e4, false, false);
  check("the first has two resistors", !found[0].top.b && !found[0].bottom.b && Math.abs(found[0].error) > 1e-3);
  const last = found.at(-1);
  check("the last is exact", Math.abs(last.error) < 1e-12 && Math.abs(last.impedanceError) < 1e-12 && Math.abs(last.impedance - 1e4) < 1e-6);
  const half = engine.dividers("E24", 1, 5e3, true, true);
  check("two of 10 kΩ halve", half.length === 1 && Math.abs(half[0].top.a - 1e4) < 1e-6 && Math.abs(half[0].impedance - 5e3) < 1e-6);
  check("a ratio of 0", engine.dividers("E24", 0, 1e4, false, false).length === 0);
});
step("C12 E series, and resistors from them", () => {
  check("E24", engine.eseries("E24", 0, 0).length === 24 && engine.eseries("E3", 3, 4).map((v) => Math.round(v)).join() === "1000,2200,4700,10000,22000,47000");
  const [two, three, four] = engine.resistors("E12", 3140);
  for (const r of [two, three, four]) if (r) near("the resistance", r.value, 3140, 0.02);
  check("a name", /R|K/.test(two.name));
  check("more resistors come closer", Math.abs((four ?? three).value - 3140) <= Math.abs(two.value - 3140));
  const without = engine.resistors("E12", 3140, [2700, 0])[0];
  check(`2K7 was used: ${without.name}`, !without.name.includes("2K7"));
});
step("C13 IEC 60664: mains, reinforced, and out of its range", () => {
  const mains = { rated: 230, transient: 2500, peak: 325, rms: 230, altitude: 2000, category: 2, insulation: 2, pollution: 2, material: 3, board: false };
  const basic = engine.spacing(mains);
  near("the impulse voltage", basic.impulse, 2500, 1e-9);
  near("the clearance", basic.clearance, 1.5 * mm, 1e-9);
  near("the creepage distance", basic.creepage, 2.5 * mm, 0.1);
  const reinforced = engine.spacing({ ...mains, insulation: 3 });
  check(`reinforced ${JSON.stringify(reinforced)}`, reinforced.clearance > basic.clearance && reinforced.creepage > basic.creepage);
  check("higher up needs more", engine.spacing({ ...mains, altitude: 4000 }).clearance > basic.clearance);
  check("20 km is the end", Number.isNaN(engine.spacing({ ...mains, altitude: 30000 }).clearance));
});
step("C14 a name that isn't there", () => {
  try {
    engine.line("coax", { nope: 1 });
  } catch (e) {
    return check(e.message, /nope/.test(e.message));
  }
  throw new Error("it was taken");
});

console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
