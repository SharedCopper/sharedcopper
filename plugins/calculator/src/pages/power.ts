// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Currents: tracks, vias, cables, what melts a track, and regulators. The formulas are those of KiCad's PCB Calculator.

import { button, choice, columns, drawing, entry, group, LENGTH, plot, RESISTANCE, results, text, type Items } from "@sharedcopper/plugin";
import { CELSIUS, CURRENT, DIELECTRICS, dot, ground, LONG, OUNCES, PERCENT, off, port, resistor, RESISTIVITIES, RESISTIVITY, row, si, TIME, VOLTAGE, wire, type Form, type Page } from "../form";

const MIL = 2.54e-5;
const { PI, sqrt, log } = Math;

// ---- Track width

export const tracks: Page = {
  id: "tracks",
  label: "Track Width",
  start: { by: "current", current: 1, rise: 10, len: 0.02, rho: 1.72e-8, extW: 3e-4, extT: 3.5e-5, intW: 3e-4, intT: 3.5e-5 },
  view(f) {
    const rise = f.num("rise");
    const sides = [
      { key: "ext", label: "Outer layers", internal: false, t: f.num("extT") },
      { key: "int", label: "Inner layers", internal: true, t: f.num("intT") },
    ];
    // One of the three is typed, and the others follow
    const by = sides.find((o) => o.key === f.s.by);
    const current = by ? f.engine.trackCurrent(f.num(`${by.key}W`), by.t, rise, by.internal) : f.num("current");
    const widths = sides.map((o) => (o === by ? f.num(`${o.key}W`) : f.engine.trackWidth(current, o.t, rise, o.internal)));
    const most = Math.max(...widths);
    return [
      columns([
        group(undefined, [
          f.number("current", "Current", { units: CURRENT, value: by && current, set: (v) => Object.assign(f.s, { by: "current", current: v }) }),
          f.number("rise", "Temperature rise", { units: CELSIUS }),
        ]),
        group(undefined, [
          f.number("len", "Length", { units: LONG }),
          f.number("rho", "Resistivity", { units: RESISTIVITY, presets: RESISTIVITIES }),
        ]),
      ]),
      columns(
        sides.map((o, i) => {
          const area = widths[i] * o.t;
          const ohms = (f.num("rho") * f.num("len")) / area;
          return group(o.label, [
            f.number(`${o.key}W`, "Track width", { units: LENGTH, value: o === by ? undefined : widths[i], set: (v) => Object.assign(f.s, { by: o.key, [`${o.key}W`]: v }) }),
            f.number(`${o.key}T`, "Copper thickness", { units: LENGTH, unit: "\u00b5m", presets: OUNCES }),
            results([row("Cross-section", area * 1e6, "mm\u00b2"), si("Resistance", ohms, "\u03a9"), si("Voltage drop", ohms * current, "V"), si("Power loss", ohms * current * current, "W")]),
          ]);
        }),
      ),
      most > 0 &&
        Number.isFinite(most) &&
        plot({
          label: "Current by track width",
          x: { label: "Width", unit: "m" },
          y: { label: "Current", unit: "A" },
          series: sides.map((o) => ({ label: o.label, points: [...Array(41).keys()].map((n) => 2 * most * (n / 40) ** 2).map((w): [number, number] => [w, w && f.engine.trackCurrent(w, o.t, rise, o.internal)]) })),
          marks: sides.map((_, i) => ({ x: widths[i], y: current, label: "", series: i })),
        }),
      text("Brooks and Adam's formulas, which were fitted to the measurements in IPC-2152.", "note"),
    ];
  },
};

// ---- Via size

export const vias: Page = {
  id: "vias",
  label: "Via Size",
  start: { hole: 4e-4, plating: 3.5e-5, len: 1.6e-3, pad: 6e-4, clearance: 1e-3, z: 50, current: 1, rho: 1.72e-8, er: 4.5, rise: 10, edge: 1e-9 },
  view(f) {
    const [hole, plating, len, pad, clearance, current] = ["hole", "plating", "len", "pad", "clearance", "current"].map((k) => f.num(k));
    const area = PI * (hole + plating) * plating;
    const ohms = (f.num("rho") * len) / area;
    const open = clearance > pad;
    // Johnson and Graham, "High-Speed Digital Design", 7.6 to 7.11 (in pF, ps, and nH there)
    const farads = open ? (55.51e-12 * f.num("er") * len * pad) / (clearance - pad) : NaN;
    const henries = 200e-9 * len * (log((4 * len) / hole) + 1);
    return [
      columns([
        group("Via", [
          drawing({
            label: "A via, cut in half",
            width: 320,
            height: 150,
            shapes: [
              { rect: [30, 40, 260, 80], fill: "substrate" },
              ...[34, 116].flatMap((y) => [
                { rect: [30, y, 56, 10] as [number, number, number, number], fill: "copper" as const },
                { rect: [234, y, 56, 10] as [number, number, number, number], fill: "copper" as const },
                { rect: [112, y, 96, 10] as [number, number, number, number], fill: "copper" as const },
              ]),
              { rect: [130, 34, 60, 92], fill: "copper" },
              { rect: [138, 33, 44, 94], fill: "paper" },
              { dimension: [138, 72, 182, 72], text: "Hole" },
              { dimension: [112, 22, 208, 22], text: "Pad" },
              { dimension: [86, 138, 234, 138], text: "" },
              { text: "Clearance hole", at: [160, 147], size: 11 },
              { dimension: [52, 44, 52, 116], text: "Length" },
            ],
          }),
          f.number("hole", "Finished hole", { units: LENGTH }),
          f.number("plating", "Plating thickness", { units: LENGTH, unit: "\u00b5m" }),
          f.number("len", "Via length", { units: LENGTH }),
          f.number("pad", "Pad diameter", { units: LENGTH }),
          f.number("clearance", "Clearance hole diameter", { units: LENGTH, problem: clearance <= pad ? "This must be larger than the pad" : undefined }),
        ]),
        group(undefined, [
          group("Current", [
            f.number("current", "Current", { units: CURRENT }),
            f.number("rise", "Temperature rise", { units: CELSIUS }),
            f.number("rho", "Plating resistivity", { units: RESISTIVITY, presets: RESISTIVITIES }),
            results([
              si("Resistance", ohms, "\u03a9"),
              si("Voltage drop", ohms * current, "V"),
              si("Power loss", ohms * current * current, "W"),
              // (IPC-2221, for a conductor in the open)
              si("Current it can carry", 0.048 * f.num("rise") ** 0.44 * (area / MIL ** 2) ** 0.725, "A"),
              row("Thermal resistance", (2.49e-3 * len) / area, "\u00b0C/W"),
            ]),
          ]),
          group("Signal", [
            f.number("z", "Line impedance", { units: RESISTANCE }),
            f.number("edge", "Rise time", { units: TIME, unit: "ns" }),
            f.number("er", "Dielectric constant (\u03b5r)", { presets: DIELECTRICS }),
            results([
              si("Capacitance", farads, "F"),
              si("Rise time it adds", (2.2 * farads * f.num("z")) / 2, "s"),
              si("Inductance", henries, "H"),
              si("Inductive reactance", (PI * henries) / f.num("edge"), "\u03a9"),
            ]),
          ]),
        ]),
      ]),
    ];
  },
};

// ---- Fusing current

const COPPER = { density: 8940, heat: 385, melting: 205350, rho: 1.72e-8, perDegree: 0.00393 };

export const fusing: Page = {
  id: "fusing",
  label: "Fusing Current",
  start: { find: "time", w: 1e-4, t: 3.5e-5, current: 10, time: 0.01, ambient: 25, melts: 1084 },
  any: ["ambient", "melts"],
  view(f) {
    const [melts, ambient] = [f.num("melts"), f.num("ambient")];
    const cold = ambient <= -273.15;
    const possible = melts > ambient && !cold;
    // The heat that melts it, by volume, against what its resistance makes (the mean of both ends')
    const heat = COPPER.density * ((melts - ambient) * COPPER.heat + COPPER.melting);
    const rho = (at: number) => ((at + 273.15 - 293) * COPPER.perDegree + 1) * COPPER.rho;
    const k = possible ? heat / ((rho(melts) + rho(ambient)) / 2) : NaN;
    const v = { w: f.num("w"), t: f.num("t"), current: f.num("current"), time: f.num("time") };
    const find = f.s.find as keyof typeof v;
    v[find] = {
      w: () => v.current / sqrt(k / v.time) / v.t,
      t: () => v.current / sqrt(k / v.time) / v.w,
      current: () => v.w * v.t * sqrt(k / v.time),
      time: () => k * ((v.w * v.t) / v.current) ** 2,
    }[find]();
    // It loses no heat meanwhile only when it goes quickly: Adam, "adiabatic wire", for a round one of the same area
    const radius = sqrt((v.w * v.t) / PI);
    const radiated = 0.5 * (melts + 273.15 + 293) ** 3;
    const slow = 2 * v.time >= (COPPER.heat * COPPER.density * radius) / (5.67e-8 * 0.5 * radiated * 2);
    const one = (key: keyof typeof v, label: string, o: object) => f.number(key, label, { ...o, ...(key === find ? { computed: true, value: v[key] } : {}) });
    return [
      f.choice("find", "Find", [
        ["time", "Time"],
        ["current", "Current"],
        ["w", "Width"],
        ["t", "Thickness"],
      ]),
      columns([
        group("Track", [one("w", "Track width", { units: LENGTH }), one("t", "Copper thickness", { units: LENGTH, unit: "\u00b5m", presets: OUNCES })]),
        group("Current", [one("current", "Current", { units: CURRENT }), one("time", "Time until it melts", { units: TIME, unit: "ms" })]),
        group("Temperature", [
          f.number("ambient", "Ambient temperature", { units: CELSIUS, problem: cold ? "This must be above absolute zero, \u2212273.15 \u00b0C" : melts <= ambient ? "This must be below the melting point" : undefined }),
          f.number("melts", "Melting point", { units: CELSIUS, note: "Copper: 1084 \u00b0C" }),
        ]),
      ]),
      slow && text("In this time the track also loses heat to the board and the air, so melting it takes more than this.", "warning"),
      text("An estimate: the heat that melts the copper, against the heat that the current makes in it.", "note"),
    ];
  },
};

// ---- Cable size

/** AWG0000 to AWG30, radius in mm */
const RADII = [5.842, 5.20192, 4.63296, 4.12623, 3.67411, 3.27152, 2.91338, 2.59461, 2.31013, 2.0574, 1.83261, 1.63195, 1.45288, 1.29413, 1.15189, 1.02616, 0.9144];
RADII.push(0.81407, 0.72517, 0.64516, 0.57531, 0.51181, 0.45593, 0.4046, 0.36195, 0.32258, 0.28702, 0.25527, 0.22773, 0.20193, 0.18034, 0.16002, 0.14351, 0.127);
const GAUGES = RADII.map((r, i) => ({ label: `AWG ${i < 4 ? "0".repeat(4 - i) : i - 3}: ${Number((2 * r).toPrecision(4))} mm`, value: (2 * r) / 1e3 }));
const CONDUCTORS: { label: string; rho: number; perDegree: number }[] = [
  { label: "Copper", rho: 1.72e-8, perDegree: 3.93e-3 },
  { label: "Aluminum", rho: 2.62e-8, perDegree: 4.29e-3 },
  { label: "Nichrome", rho: 1e-6, perDegree: 0.4e-3 },
  { label: "Iron", rho: 9.71e-8, perDegree: 5e-3 },
  { label: "Tungsten", rho: 5.6e-8, perDegree: 4.5e-3 },
];
const MU0 = 4e-7 * PI;

export const cables: Page = {
  id: "cables",
  label: "Cable Size",
  start: { d: 1e-3, rho: 1.72e-8, perDegree: 3.93e-3, temperature: 20, density: 3e6, len: 1, current: 1 },
  any: ["temperature", "perDegree"],
  view(f) {
    const rho = f.num("rho") * (1 + f.num("perDegree") * (f.num("temperature") - 20));
    const [len, current, density] = [f.num("len"), f.num("current"), f.num("density")];
    const area = (PI * f.num("d") ** 2) / 4;
    // Whatever is typed says how thick it is; the rest follows from that
    const byArea = (a: number) => {
      if (a > 0 && Number.isFinite(a)) f.s.d = sqrt((4 * a) / PI);
    };
    const ohms = (rho * len) / area;
    const material = CONDUCTORS.findIndex((c) => c.rho === f.s.rho && c.perDegree === f.s.perDegree);
    const magnetic = CONDUCTORS[material]?.label === "Iron";
    return [
      columns([
        group(undefined, [
          group("Wire", [
            f.number("d", "Diameter", { units: LENGTH, presets: GAUGES }),
            f.number("area", "Cross-section", { units: AREA, value: area, set: byArea }),
            f.number("perLength", "Resistance per length", { units: PER_LENGTH, value: rho / area, set: (v) => byArea(rho / v) }),
            f.number("ampacity", "Current it can carry", { units: CURRENT, value: area * density, set: (v) => byArea(v / density) }),
            f.number("skin", "Full skin depth up to", { units: SKIN, value: rho / (PI * MU0 * (f.num("d") / 2) ** 2), set: (v) => byArea(rho / (MU0 * v)), note: magnetic ? "Far lower for iron: it is magnetic, which this leaves out" : "Above this frequency, the current leaves the middle of the wire" }),
          ]),
          group("In use", [
            f.number("len", "Total wire length", { units: LONG, unit: "m", note: "With the wire back, if there is one" }),
            f.number("current", "Current", { units: CURRENT }),
            f.number("ohms", "Resistance", { units: SMALL_OHMS, value: ohms, set: (v) => byArea((rho * len) / v) }),
            f.number("drop", "Voltage drop", { units: VOLTAGE, value: ohms * current, set: (v) => byArea((rho * len * current) / v) }),
            f.number("power", "Power loss", { units: POWER, value: ohms * current ** 2, set: (v) => byArea((rho * len * current ** 2) / v) }),
          ]),
        ]),
        group("Conductor", [
          choice({
            id: "cables.material",
            label: "Material",
            value: String(material),
            options: [...CONDUCTORS.map((c, i) => ({ value: String(i), label: c.label })), ...(material < 0 ? [{ value: "-1", label: "Other" }] : [])],
            onChange: (v) => {
              const c = CONDUCTORS[Number(v)];
              if (c) Object.assign(f.s, { rho: c.rho, perDegree: c.perDegree });
            },
          }),
          f.number("rho", "Resistivity at 20 \u00b0C", { units: RESISTIVITY }),
          f.number("perDegree", "Temperature coefficient", { units: [{ label: "1/\u00b0C", scale: 1 }] }),
          f.number("temperature", "Temperature", { units: CELSIUS }),
          f.number("density", "Current density", { units: DENSITY }),
        ]),
      ]),
      text("Type any of the values of the wire, or what it may lose in use, and the others follow.", "note"),
    ];
  },
};
const AREA = [
  { label: "mm\u00b2", scale: 1e-6 },
  { label: "mil\u00b2", scale: MIL ** 2 },
];
const PER_LENGTH = [
  { label: "\u03a9/km", scale: 1e-3 },
  { label: "\u03a9/m", scale: 1 },
  { label: "\u03a9/1000 ft", scale: 1 / 304.8 },
];
const SKIN = [
  { label: "kHz", scale: 1e3 },
  { label: "MHz", scale: 1e6 },
  { label: "Hz", scale: 1 },
];
const DENSITY = [{ label: "A/mm\u00b2", scale: 1e6 }];
const SMALL_OHMS = [
  { label: "m\u03a9", scale: 1e-3 },
  { label: "\u03a9", scale: 1 },
];
const POWER = [
  { label: "W", scale: 1 },
  { label: "mW", scale: 1e-3 },
];

// ---- Regulators

interface Regulator {
  name: string;
  type: string;
  min: number | null;
  typ: number | null;
  max: number | null;
  iTyp: number | null;
  iMax: number | null;
}
const KEPT = ["type", "min", "typ", "max", "iTyp", "iMax"] as const;
const OWN: Regulator[] = [{ name: "LM317", type: "adjustable", min: 1.2, typ: 1.25, max: 1.3, iTyp: 5e-5, iMax: 1e-4 }];

export const regulators: Page = {
  id: "regulators",
  label: "Regulators",
  start: { ...OWN[0], saved: [], find: "r2", r1: 240, r2: 720, vout: 5, tolerance: 1 },
  zero: ["iTyp", "iMax", "tolerance"],
  view(f) {
    const adjustable = f.s.type === "adjustable";
    const [min, typ, max] = [f.num("min"), f.num("typ"), f.num("max")];
    const [iTyp, iMax] = adjustable ? [f.num("iTyp"), f.num("iMax")] : [0, 0];
    const v = { r1: f.num("r1"), r2: f.num("r2"), vout: f.num("vout") };
    const find = f.s.find as keyof typeof v;
    // An adjustable one holds its reference over R1 (at the top); the others compare it with the output's part over R2
    const out = (ref: number, r1: number, r2: number, i: number) => (adjustable ? (ref * (r1 + r2)) / r1 + r2 * i : (ref * (r1 + r2)) / r2);
    const low = find !== "vout" && v.vout <= typ;
    if (low) v[find] = NaN;
    else if (find === "vout") v.vout = out(typ, v.r1, v.r2, iTyp);
    else if (find === "r2") v.r2 = adjustable ? (v.vout - typ) / (iTyp + typ / v.r1) : v.r1 / (v.vout / typ - 1);
    else v.r1 = adjustable ? typ / ((v.vout - typ) / v.r2 - iTyp) : (v.vout / typ - 1) * v.r2;
    const none = !low && v[find] < 0;
    if (none) v[find] = NaN;
    const by = f.num("tolerance") / 100;
    // (The resistor that raises the output goes up while the other goes down)
    const ends = adjustable
      ? [out(min, v.r1 * (1 + by), v.r2 * (1 - by), iTyp), out(max, v.r1 * (1 - by), v.r2 * (1 + by), iMax)]
      : [out(min, v.r1 * (1 - by), v.r2 * (1 + by), 0), out(max, v.r1 * (1 + by), v.r2 * (1 - by), 0)];
    const order = min > typ || typ > max ? "These must go up: min, typical, max" : undefined;
    const one = (key: keyof typeof v, label: string, units: object[], problem?: string) =>
      f.number(key, label, { units: units as never, problem, ...(key === find ? { computed: true, value: v[key] } : {}) });
    return [
      f.choice("find", "Find", [
        ["r1", "R1"],
        ["r2", "R2"],
        ["vout", "Output voltage"],
      ]),
      columns([
        group("Regulator", [
          ...saved(f),
          f.choice("type", "Type", [
            ["adjustable", "3 pins (LM317)"],
            ["feedback", "Feedback pin"],
          ]),
          f.number("min", "Reference, min", { units: VOLTAGE }),
          f.number("typ", "Reference, typical", { units: VOLTAGE, problem: order }),
          f.number("max", "Reference, max", { units: VOLTAGE }),
          adjustable && f.number("iTyp", "Adjust pin current, typical", { units: MICRO, note: "Also taken for the lowest output" }),
          adjustable && f.number("iMax", "Adjust pin current, max", { units: MICRO, problem: iTyp > iMax ? "This can't be below the typical one" : undefined }),
        ]),
        group(undefined, [
          group("Circuit", [
            drawing({
              label: adjustable ? "R1 from the output to the adjust pin, R2 from there to ground" : "R1 from the output to the feedback pin, R2 from there to ground",
              width: 320,
              height: 160,
              shapes: [
                { rect: [90, 16, 90, 44] },
                { text: "Regulator", at: [135, 32] },
                { text: adjustable ? "ADJ" : "FB", at: [135, 50], size: 9, fill: "muted" },
                ...port([48, 32], "In", "left"),
                wire([50.5, 32], [90, 32]),
                wire([180, 32], [257.5, 32]),
                ...port([260, 32], "Out", "right"),
                dot([220, 32]),
                ...resistor([220, 32], [220, 86], "R1"),
                dot([220, 86]),
                wire([220, 86], [135, 86], [135, 60]),
                ...resistor([220, 86], [220, 140], "R2"),
                ...ground([220, 140]),
              ],
            }),
            one("r1", "R1", RESISTANCE, none && find === "r1" ? "The adjust pin's current alone gives more than this voltage" : undefined),
            one("r2", "R2", RESISTANCE),
            one("vout", "Output voltage", VOLTAGE, low ? "This must be above the reference" : undefined),
            f.number("tolerance", "Resistor tolerance", { units: PERCENT }),
          ]),
          group("Output", [
            results([
              row("Lowest", ends[0], "V"),
              row("Typical", v.vout, "V"),
              row("Highest", ends[1], "V"),
              row("Lowest, relative", off(ends[0] / v.vout - 1)),
              row("Highest, relative", off(ends[1] / v.vout - 1)),
            ]),
          ]),
        ]),
      ]),
    ];
  },
};
const MICRO = [
  { label: "\u00b5A", scale: 1e-6 },
  { label: "mA", scale: 1e-3 },
];

/** The regulators that a person kept, to pick one of. */
function saved(f: Form): Items {
  const all = f.s.saved as Regulator[];
  const name = f.text("name").trim();
  const list = [...OWN.filter((o) => !all.some((s) => s.name === o.name)), ...all];
  const at = list.findIndex((r) => r.name === name && KEPT.every((k) => r[k] === f.s[k]));
  const mine = all.findIndex((r) => r.name === name);
  return [
    entry({
      id: "regulators.name",
      label: "Name",
      value: f.text("name"),
      placeholder: "Type one to save it",
      presets: list.map((r) => r.name),
      onChange: (v) => (f.s.name = v.slice(0, 80)),
      onPick: (i) => Object.assign(f.s, list[i]),
    }),
    !!name &&
      at < 0 &&
      button({
        id: "regulators.save",
        label: mine < 0 ? "Save" : "Save changes",
        onPress: () => {
          const now = { name, ...Object.fromEntries(KEPT.map((k) => [k, f.s[k]])) } as Regulator;
          f.s.saved = [...all.filter((r) => r.name !== name), now].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 200);
        },
      }),
    mine >= 0 && at >= 0 && button({ id: "regulators.remove", label: "Remove", onPress: () => (f.s.saved = all.filter((r) => r.name !== name)) }),
  ];
}
