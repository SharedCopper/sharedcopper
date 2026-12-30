// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Transmission lines: the impedance of a line, or the size that gives an impedance (engine.ts, KiCad's formulas).

import { columns, drawing, FREQUENCY, group, LENGTH, plot, RESISTANCE, results, text, type Items, type Tone } from "@sharedcopper/plugin";
import type { LineResult, Worked } from "../engine";
import { DIELECTRICS, LONG, LOSSES, OUNCES, RESISTIVITIES, RESISTIVITY, row, si, sweep, type Form, type Page } from "../form";
import { COVER, KINDS, OFFSET, PAIR, plane, type Kind, type Size } from "./line-kinds";

const ANGLE = [
  { label: "\u00b0", scale: Math.PI / 180 },
  { label: "rad", scale: 1 },
];
const TONES: Record<Worked["status"], Tone | undefined> = { fine: undefined, warning: "warning", error: "error" };

/** The engine's parameters of the line that the page describes. */
function read(f: Form, k: Kind): Record<string, number> {
  const or = (key: string, none: number) => (f.s[key] === null ? none : f.num(key));
  const p: Record<string, number> = {
    er: f.num("er"),
    tand: f.num("tand"),
    rho: f.num("rho"),
    f: f.num("f"),
    len: f.num("len"),
    murc: f.num("murc"),
    model: +f.is("model"),
    specF: f.is("model") ? f.num("specF") : 1e9,
  };
  for (const size of k.sizes) p[size.param] = size === COVER ? or("hTop", 1e20) : f.num(size.key);
  // (Without one: the engine wants 0 of two lines, and the distance itself of one)
  if (k.sizes.includes(OFFSET)) p.a = or("a", k.kind === "coupledStripline" ? 0 : (p.h - p.t) / 2);
  if (k.has.includes("rough")) p.rough = f.num("rough");
  if (k.has.includes("mur")) p.mur = f.num("mur");
  if (k.has.includes("mask") && f.is("mask")) {
    Object.assign(p, { mask: 1, maskT: f.num("maskT"), maskEr: f.num("maskEr"), maskTand: f.num("maskTand"), maskGaps: +(k.has.includes("gaps") && f.is("maskGaps")) });
  }
  if (k.kind === "coplanar") p.backMetal = +f.is("backMetal");
  if (k.kind === "twistedPair") Object.assign(p, { twists: f.num("twists"), erEnv: f.num("erEnv") });
  return p;
}

const complete = (p: Record<string, number>) => Object.values(p).every(Number.isFinite);
/** (Of two lines, the engine measures the distance to the middle of the copper; of one, to the copper, as the page does.) */
const work = (f: Form, k: Kind, p: Record<string, number>, target?: string) => f.engine.line(k.kind, k.kind === "coupledStripline" && p.a > 0 ? { ...p, a: p.a + p.t / 2 } : p, target);
const impedance = (k: Kind, r: LineResult) => (r.values[k.z.param]?.value ?? NaN) * (k.z === PAIR ? 2 : 1);

function misfit(p: Record<string, number>) {
  if (p.h <= p.t && "a" in p) return "The planes are closer than the copper is thick";
  if (p.a > 0 && p.a + p.t >= p.h) return "The track doesn't fit between the planes";
  if (p.dIn >= p.dOut) return "The inner diameter must be the smaller one";
  return undefined;
}

/** The size that gives the impedance asked for; NaN: there is none. */
function solve(f: Form, k: Kind, p: Record<string, number>, target: Size, wanted: number) {
  const solved = work(f, k, { ...p, [k.z.param]: k.z === PAIR ? wanted / 2 : wanted, angle: 1 }, target.param);
  const size = solved.values[target.param]?.value ?? NaN;
  if (!solved.found || !(size > 0) || misfit({ ...p, [target.param]: size })) return NaN;
  // (Checked: the solver can end at a size that isn't the answer)
  return Math.abs(impedance(k, work(f, k, { ...p, [target.param]: size })) / wanted - 1) < 0.01 ? size : NaN;
}

function view(f: Form): Items {
  const k = KINDS.find((o) => o.kind === f.s.kind) ?? KINDS[0];
  const finds = `find:${k.kind}`;
  const target = k.sizes.find((o) => o.solve && o.key === f.s[finds]);
  const p = read(f, k);
  const angled = f.s.by === "angle";
  if (angled) p.len = 0.01;
  let problem: string | undefined;

  if (target) {
    const wanted = f.num(k.z.key);
    // (A size to start from, which those that are given allow)
    p[target.param] = target.param === "dIn" ? p.dOut / 3 : target.param === "dOut" ? p.dIn * 3 : target.param === "s" || k.kind !== "waveguide" ? 2e-4 : 0.01;
    const known = complete({ ...p, wanted }) && !misfit(p);
    p[target.param] = known ? solve(f, k, p, target, wanted) : NaN;
    // (Kept, so that it stays when the impedance is asked for next)
    if (p[target.param] > 0) f.s[target.key] = p[target.param];
    else if (known) problem = "No size gives this impedance with the values here";
  }
  problem ??= misfit(p);

  let r: LineResult | null = !problem && complete(p) ? work(f, k, p) : null;
  if (r && angled) {
    p.len = (f.num("angle") * p.len) / r.values.angle.value;
    r = Number.isFinite(p.len) ? work(f, k, p) : null;
  }
  const z = r ? impedance(k, r) : NaN;

  const labeled = k.sizes.map((o) =>
    o === target
      ? f.number(o.key, o.label, { units: LENGTH, computed: true, value: p[o.param], problem })
      : f.number(o.key, o.label, { units: LENGTH, note: f.s[o.key] === null ? o.empty : undefined, ...(o.key === "t" ? { unit: "\u00b5m", presets: OUNCES } : {}) }),
  );
  return [
    f.choice("kind", "Line", KINDS.map((o) => [o.kind, o.label] as const)),
    f.choice(finds, "Find", [["z", "Impedance"], ...k.sizes.filter((o) => o.solve).map((o) => [o.key, o.short] as const)]),
    columns([
      group("Dimensions", [
        drawing({ label: k.sketch.what, width: 320, height: k.sketch.height, shapes: k.kind === "coplanar" && f.is("backMetal") ? [...k.sketch.shapes, plane(94)] : k.sketch.shapes }),
        ...labeled,
        k.kind === "coplanar" && f.toggle("backMetal", "Plane under the substrate"),
        k.kind === "twistedPair" && f.number("twists", "Twists per meter"),
        f.number("len", "Length (L)", { units: LONG, value: angled ? (r ? p.len : NaN) : undefined, set: (len) => Object.assign(f.s, { by: "len", len }) }),
      ]),
      group(undefined, [
        group("Electrical", [
          f.number(k.z.key, k.z.label, target ? { units: RESISTANCE } : { units: RESISTANCE, computed: true, value: z, problem }),
          f.number("f", "Frequency", { units: FREQUENCY }),
          f.number("angle", "Electrical length", { units: ANGLE, value: angled ? undefined : (r?.values.angle?.value ?? NaN), set: (angle) => Object.assign(f.s, { by: "angle", angle }) }),
          ...worked(k, p, r, z),
        ]),
        group("Materials", materials(f, k)),
      ]),
    ]),
    r && curve(f, k, target ?? k.sizes[k.kind === "coax" || k.kind === "twistedPair" ? 1 : 0], p, z),
  ];
}

function materials(f: Form, k: Kind): Items {
  const mask = k.has.includes("mask") && f.is("mask");
  return [
    f.number("er", k.kind === "twistedPair" ? "Insulation \u03b5r" : "Dielectric constant (\u03b5r)", { presets: DIELECTRICS }),
    f.number("tand", "Loss tangent (tan\u00a0\u03b4)", { presets: LOSSES }),
    k.kind === "twistedPair" && f.number("erEnv", "\u03b5r around the pair"),
    f.number("rho", "Conductor resistivity", { units: RESISTIVITY, presets: RESISTIVITIES }),
    k.has.includes("rough") && f.number("rough", "Copper roughness", { units: LENGTH, unit: "\u00b5m" }),
    k.has.includes("mur") && f.number("mur", "Dielectric permeability (\u03bcr)"),
    f.number("murc", "Conductor permeability (\u03bcr)"),
    f.toggle("model", "\u03b5r changes with frequency"),
    f.is("model") && f.number("specF", "\u03b5r is given at", { units: FREQUENCY, note: "Djordjevic-Sarkar model" }),
    k.has.includes("mask") && f.toggle("mask", "Solder mask"),
    mask && f.number("maskT", "Mask thickness", { units: LENGTH, unit: "\u00b5m" }),
    mask && f.number("maskEr", "Mask \u03b5r"),
    mask && f.number("maskTand", "Mask loss tangent"),
    mask && k.has.includes("gaps") && f.toggle("maskGaps", "Mask fills the gaps"),
  ];
}

/** What else there is to say about a line. */
function worked(k: Kind, p: Record<string, number>, r: LineResult | null, z: number): Items {
  const v: Partial<Record<string, Worked>> = r?.values ?? {};
  const value = (name: string) => v[name]?.value ?? NaN;
  const plain = (label: string, name: string, unit?: string) => row(label, value(name), unit, { tone: TONES[v[name]?.status ?? "fine"] });
  const modes = [row("TE modes", r ? r.te || "None" : NaN), row("TM modes", r ? r.tm || "None" : NaN)];
  const skin = si("Skin depth", value("skin"), "m");
  const total = value("angle") / (2 * Math.PI * p.f);
  const loss = k.kind === "microstrip" ? ["attenCond", "attenDielectric"] : ["lossConductor", "lossDielectric"];
  const losses = [plain("Conductor loss", loss[0], "dB"), plain("Dielectric loss", loss[1], "dB")];

  const rows =
    k.z === PAIR
      ? [
          plain("Odd mode impedance", "zOdd", "\u03a9"),
          plain("Even mode impedance", "zEven", "\u03a9"),
          row("Common mode impedance", value("zEven") / 2, "\u03a9"),
          row("Coupling", (value("zEven") - value("zOdd")) / (value("zEven") + value("zOdd"))),
          plain("Effective \u03b5r, odd", "erEffOdd"),
          plain("Effective \u03b5r, even", "erEffEven"),
          plain("Delay, odd", "delayOdd", "ps/cm"),
          plain("Delay, even", "delayEven", "ps/cm"),
          plain("Conductor loss, odd", "attenCondOdd", "dB"),
          plain("Conductor loss, even", "attenCondEven", "dB"),
          plain("Dielectric loss, odd", "attenDielectricOdd", "dB"),
          plain("Dielectric loss, even", "attenDielectricEven", "dB"),
          skin,
        ]
      : k.kind === "waveguide"
        ? [si("Cutoff frequency", value("cutoff"), "Hz"), plain("Effective \u03b5r", "erEff"), ...losses, skin, ...modes]
        : [
            k.kind === "coax" ? row("Effective \u03b5r", value("er")) : plain("Effective \u03b5r", "erEff"),
            row("Delay", (total / p.len) * 1e10, "ps/cm"),
            si("Delay over the length", total, "s"),
            ...losses,
            skin,
            ...(k.kind === "coax" ? [si("Next mode from", value("cutoff"), "Hz"), ...modes] : []),
          ];
  return [
    results(rows),
    k.kind === "waveguide" && !!r && !(z > 0) && text("Nothing passes below the cutoff frequency.", "warning"),
    Object.values(v).some((x) => x!.status !== "fine") && text("The highlighted values are outside the range that the formulas were made for.", "warning"),
  ];
}

/** How the impedance goes with one size. */
function curve(f: Form, k: Kind, size: Size, p: Record<string, number>, z: number) {
  const at = p[size.param];
  if (k.kind === "waveguide" || !(at > 0) || !(z > 0)) return false;
  const points = sweep(at / 4, at * 4)
    .filter((x) => !misfit({ ...p, [size.param]: x }))
    .map((x): [number, number] => [x, impedance(k, work(f, k, { ...p, [size.param]: x }))])
    .filter(([, y]) => Number.isFinite(y) && y > 0);
  return (
    points.length > 1 &&
    plot({
      label: `${k.z === PAIR ? "Differential impedance" : "Impedance"} by ${size.short.toLowerCase()}`,
      x: { label: size.short, unit: "m", log: true },
      y: { label: "Impedance", unit: "\u03a9" },
      series: [{ label: "Impedance", points }],
      marks: [{ x: at, y: z, label: "Now" }],
    })
  );
}

export const lines: Page = {
  id: "lines",
  label: "Transmission Lines",
  start: {
    kind: "microstrip",
    ...Object.fromEntries(KINDS.map((k) => [`find:${k.kind}`, "z"])),
    ...{ er: 4.5, tand: 0.02, rho: 1.72e-8, f: 1e9, mur: 1, murc: 1, rough: 0, model: false, specF: 1e9 },
    ...{ w: 2e-4, s: 2e-4, h: 2e-4, hs: 4e-4, t: 3.5e-5, hTop: null, a: null },
    ...{ wgW: 0.01, wgH: 0.005, cIn: 1e-3, cOut: 8e-3, pIn: 5e-4, pOut: 1e-3, twists: 0, erEnv: 1, backMetal: false },
    ...{ by: "len", len: 0.05, angle: Math.PI / 2, z0: 50, zDiff: 100 },
    ...{ mask: false, maskT: 2e-5, maskEr: 3.5, maskTand: 0.025, maskGaps: true },
  },
  zero: ["tand", "rough", "twists", "maskTand"],
  view,
};
