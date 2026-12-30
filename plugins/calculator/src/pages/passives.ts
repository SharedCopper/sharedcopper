// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Resistors: made from others, as dividers and attenuators, their series, and their colors. And wavelengths. The formulas
// are those of KiCad's PCB Calculator.

import { choice, columns, drawing, FREQUENCY, group, RESISTANCE, results, table, text, type Items, type Shape } from "@sharedcopper/plugin";
import { SERIES, type Leg, type Series } from "../engine";
import { DECIBEL, dot, ground, LONG, port, resistor, row, si, TIME, VOLTAGE, wire, type Page } from "../form";

const { sqrt, log10 } = Math;

/** A resistance as it is written: 4.7 kΩ. */
function ohms(v: number) {
  const [scale, unit] = v >= 1e9 ? [1e9, "G\u03a9"] : v >= 1e6 ? [1e6, "M\u03a9"] : v >= 1e3 ? [1e3, "k\u03a9"] : v >= 1 ? [1, "\u03a9"] : [1e-3, "m\u03a9"];
  return `${Number((v / scale).toPrecision(6))}\u00a0${unit}`;
}
/** How far off it is; @a error is relative. */
function off(error: number) {
  const percent = error * 100;
  if (!Number.isFinite(percent)) return "\u2013";
  if (Math.abs(percent) < 1e-9) return "Exact";
  if (Math.abs(percent) < 0.01) return "<\u00a00.01\u00a0%";
  return `${percent > 0 ? "+" : "\u2212"}${Math.abs(percent).toFixed(2)}\u00a0%`;
}
const series = (from: number, to: number) => SERIES.slice(from, to).map((s) => [s, s] as const);

// ---- A resistance from several resistors

/** "( 10K | 2K2 ) + 47R" as KiCad's search writes it: spaced, and with units */
const spelled = (name: string) =>
  name
    .replace(/(\d+)([RKM])(\d*)/g, (_, a: string, unit: string, b: string) => ohms(Number(b ? `${a}.${b}` : a) * { R: 1, K: 1e3, M: 1e6 }[unit]!))
    .replace(/\(\s*/g, "(")
    .replace(/\s*\)/g, ")")
    .replace(/\s*([+|])\s*/g, " $1 ");

export const resistors: Page = {
  id: "resistors",
  label: "Resistor Calculator",
  start: { series: "E24", ohms: 3300 * 0.95, not1: null, not2: null },
  view(f) {
    const [wanted, a, b] = [f.num("ohms"), f.num("not1"), f.num("not2")];
    const possible = wanted >= 2.5 && wanted <= 4e6;
    const found = possible ? f.engine.resistors(f.text("series") as Series, wanted, [a || 0, b || 0]) : [];
    return [
      columns([
        group(undefined, [
          f.number("ohms", "Resistance", { units: RESISTANCE, unit: "k\u03a9", problem: wanted && !possible ? "From 2.5 \u03a9 to 4 M\u03a9" : undefined }),
          f.choice("series", "Series", series(0, 5)),
        ]),
        group(undefined, [f.number("not1", "Without this value", { units: RESISTANCE, unit: "k\u03a9" }), f.number("not2", "And without this one", { units: RESISTANCE, unit: "k\u03a9" })]),
      ]),
      table({
        label: "Ways to make the resistance",
        columns: [{ label: "Resistors" }, { label: "Made of" }, { label: "Resistance", align: "end" }, { label: "Error", align: "end" }],
        rows: ["Two", "Three", "Four"].map((n, i) => {
          const r = found[i];
          return { head: true, cells: r ? [n, spelled(r.name), ohms(r.value), off(r.value / wanted - 1)] : [n, possible ? "No better than with fewer" : "\u2013", "\u2013", "\u2013"] };
        }),
      }),
      text("+ is in series, | is in parallel. The resistance itself is never one of the resistors.", "note"),
    ];
  },
};

// ---- Dividers

const leg = (l: Leg) => (l.b ? `${ohms(l.a)}\u00a0${l.parallel ? "|" : "+"} ${ohms(l.b)}` : ohms(l.a));

export const dividers: Page = {
  id: "dividers",
  label: "Resistor Divider",
  start: { by: "voltage", vin: 5, vout: 3.3, ratio: 1, z: 1e4, parallel: "series", series: "E24" },
  view(f) {
    const volts = f.s.by === "voltage";
    const [vin, vout] = [f.num("vin"), f.num("vout")];
    const ratio = volts ? (vout < vin ? vin / vout - 1 : NaN) : f.num("ratio");
    const z = f.num("z");
    const far = ratio < 1e-6 || ratio > 1e6;
    const found = ratio > 0 && z > 0 && !far ? f.engine.dividers(f.text("series") as Series, ratio, z, f.s.parallel === "parallel", volts) : [];
    return [
      columns([
        group(undefined, [
          f.choice("by", "Given", [
            ["voltage", "Voltages"],
            ["ratio", "R1 / R2"],
          ]),
          ...(volts
            ? [f.number("vin", "Input voltage", { units: VOLTAGE }), f.number("vout", "Output voltage", { units: VOLTAGE, problem: vout >= vin ? "This must be below the input voltage" : undefined })]
            : [f.number("ratio", "R1 / R2", { problem: far ? "From 0.000001 to 1000000" : undefined })]),
          f.choice("parallel", "Resistance of", [
            ["series", "R1 + R2"],
            ["parallel", "R1 | R2 (output)"],
          ]),
          f.number("z", "Resistance", { units: RESISTANCE, unit: "k\u03a9" }),
          f.choice("series", "Series", series(1, 8)),
        ]),
        group(undefined, [
          drawing({
            label: "R1 from the input to the output, R2 from there to ground",
            width: 320,
            height: 170,
            shapes: [...port([130, 18], "Vin", "left"), wire([132.5, 18], [160, 18]), ...resistor([160, 18], [160, 82], "R1"), dot([160, 82]), wire([160, 82], [207.5, 82]), ...port([210, 82], "Vout", "right"), ...resistor([160, 82], [160, 146], "R2"), ...ground([160, 146])],
          }),
        ]),
      ]),
      table({
        label: "Dividers",
        columns: [{ label: "R1" }, { label: "R2" }, { label: volts ? "Vout" : "R1 / R2", align: "end" }, { label: "Error", align: "end" }, { label: "Resistance", align: "end" }, { label: "Error", align: "end" }],
        rows: found.map((d) => {
          const [r1, r2] = [d.top, d.bottom].map((l) => (l.b ? (l.parallel ? (l.a * l.b) / (l.a + l.b) : l.a + l.b) : l.a));
          return { cells: [leg(d.top), leg(d.bottom), volts ? { value: (vin * r2) / (r1 + r2), unit: "V" } : { value: r1 / r2 }, off(d.error), ohms(d.impedance), off(d.impedanceError)] };
        }),
      }),
      text("+ is in series, | is in parallel. Those with two resistors come first, then those with three that are closer.", "note"),
    ];
  },
};

// ---- E series

const TOLERANCE: Record<Series, string> = { E1: "", E3: "", E6: "20", E12: "10", E24: "5", E48: "2", E96: "1", E192: "0.5 and closer" };

export const eseries: Page = {
  id: "eseries",
  label: "E-Series",
  start: { series: "E24", near: null },
  view(f) {
    const name = f.text("series") as Series;
    const all = f.engine.eseries(name, 0, 0);
    const near = f.num("near");
    const wide = 8;
    // The two values around the one that is asked for
    const decade = Math.floor(log10(near));
    const around = near > 0 && decade >= -3 && decade <= 11 ? f.engine.eseries(name, decade, decade + 1) : [];
    const above = around.find((v) => v >= near * (1 - 1e-9));
    const below = around.findLast((v) => v <= near * (1 + 1e-9));
    const one = (label: string, v: number | undefined) => row(label, v === undefined ? NaN : `${ohms(v)} (${off(v / near - 1)})`);
    return [
      f.choice("series", "Series", series(0, 8)),
      TOLERANCE[name] !== "" && text(`Usual for resistors of ${TOLERANCE[name]} %.`),
      columns([group("Closest to a value", [f.number("near", "Value", { units: RESISTANCE, unit: "k\u03a9" }), results([one("The one below", below), one("The one above", above)])])]),
      group("All of its values", [
        table({
          label: `The values of ${name}`,
          columns: Array.from({ length: Math.min(wide, all.length) }, () => ({ label: "", align: "end" as const })),
          rows: Array.from({ length: Math.ceil(all.length / wide) }, (_, i) => ({ cells: all.slice(i * wide, (i + 1) * wide).map((v) => v.toFixed(SERIES.indexOf(name) > 4 ? 2 : 1)) })),
        }),
      ]),
    ];
  },
};

// ---- Color code

const COLORS: [string, `#${string}`][] = [
  ["Black", "#1d1d1d"],
  ["Brown", "#7a4419"],
  ["Red", "#d4261f"],
  ["Orange", "#f08a1c"],
  ["Yellow", "#f2d21f"],
  ["Green", "#2f9a48"],
  ["Blue", "#2b62c9"],
  ["Violet", "#8a45b5"],
  ["Gray", "#8d8d8d"],
  ["White", "#f7f7f7"],
];
const GOLD: [string, `#${string}`] = ["Gold", "#c9a227"];
const SILVER: [string, `#${string}`] = ["Silver", "#c4c8cc"];
/** IEC 60062: the color of each tolerance, %. */
const TOLERANCES: [number, [string, `#${string}`]][] = [
  [10, SILVER],
  [5, GOLD],
  [2, COLORS[2]],
  [1, COLORS[1]],
  [0.5, COLORS[5]],
  [0.25, COLORS[6]],
  [0.1, COLORS[7]],
  [0.05, COLORS[3]],
  [0.02, COLORS[4]],
  [0.01, COLORS[8]],
];

export const colors: Page = {
  id: "colors",
  label: "Color Code",
  start: { ohms: 4700, tolerance: 5 },
  view(f) {
    const tolerance = f.s.tolerance as number;
    const count = tolerance >= 5 ? 2 : 3;
    const value = f.num("ohms");
    // The digits and the power of ten that they are times
    let power = Math.floor(log10(value)) - count + 1;
    let digits = Math.round(value / 10 ** power);
    if (digits === 10 ** count) [digits, power] = [digits / 10, power + 1];
    const possible = power >= -2 && power <= 9;
    const set = (d: number, p: number) => (f.s.ohms = Number(`${d}e${p}`));
    const bands = [...String(digits)].map(Number);
    const multiplier = power === -1 ? GOLD : power === -2 ? SILVER : COLORS[power];
    const ring = TOLERANCES.find(([t]) => t === tolerance)![1];
    const shown = possible ? [...bands.map((d) => COLORS[d]), multiplier, ring] : [];
    const digit = (i: number): ReturnType<typeof choice> =>
      choice({
        id: `colors.band${i}`,
        label: `Band ${i + 1}`,
        value: possible ? String(bands[i]) : "",
        // (The first is never black)
        options: COLORS.map(([name], d) => ({ value: String(d), label: `${name}: ${d}` })).slice(i ? 0 : 1),
        onChange: (v) => possible && set(digits + (Number(v) - bands[i]) * 10 ** (count - 1 - i), power),
      });
    return [
      drawing({ label: possible ? `A resistor with the bands ${shown.map(([name]) => name.toLowerCase()).join(", ")}` : "A resistor", width: 320, height: 84, shapes: body(shown.map(([, color]) => color)) }),
      columns([
        group("Value", [
          f.number("ohms", "Resistance", {
            units: RESISTANCE,
            unit: "k\u03a9",
            problem: value > 0 && !possible ? "There are no colors for this" : undefined,
            note: possible && Math.abs((digits * 10 ** power) / value - 1) > 1e-9 ? `The colors say ${ohms(digits * 10 ** power)}` : undefined,
          }),
          choice({
            id: "colors.tolerance",
            label: "Tolerance",
            value: String(tolerance),
            options: TOLERANCES.map(([t, [name]]) => ({ value: String(t), label: `\u00b1${t} %: ${name}` })),
            onChange: (v) => (f.s.tolerance = Number(v)),
          }),
        ]),
        group("Colors", [
          ...bands.slice(0, possible ? count : 0).map((_, i) => digit(i)),
          possible &&
            choice({
              id: "colors.times",
              label: "Multiplier",
              value: String(power),
              options: [[-2, SILVER] as const, [-1, GOLD] as const, ...COLORS.map((c, i) => [i, c] as const)].map(([p, [name]]) => ({ value: String(p), label: `${name}: \u00d7 ${ohms(10 ** p)}` })),
              onChange: (v) => set(digits, Number(v)),
            }),
          possible && results([row("Lowest", ohms(digits * 10 ** power * (1 - tolerance / 100))), row("Highest", ohms(digits * 10 ** power * (1 + tolerance / 100)))]),
        ]),
      ]),
    ];
  },
};

/** A resistor with rings of these colors, the last one apart. */
function body(rings: `#${string}`[]): Shape[] {
  const at = (i: number) => (i === rings.length - 1 ? 220 : 92 + i * 27);
  return [
    { path: [[16, 42], [304, 42]], stroke: "metal", width: 5 },
    { rect: [70, 14, 180, 56], r: 16, fill: "#d9c5a0", stroke: "ink", width: 1 },
    ...rings.map((fill, i): Shape => ({ rect: [at(i), 14.5, 12, 55], fill })),
  ];
}

// ---- Attenuators

const CIRCUITS: Record<string, { label: string; what: string; names: string[]; shapes: Shape[] }> = {
  pi: {
    label: "Pi",
    what: "R2 from the input to the output, R1 and R3 from its ends to ground",
    names: ["R1", "R2", "R3"],
    shapes: [...port([60, 28], "Zin", "left"), wire([62.5, 28], [110, 28]), ...resistor([110, 28], [210, 28], "R2"), wire([210, 28], [257.5, 28]), ...port([260, 28], "Zout", "right"), dot([110, 28]), dot([210, 28]), ...resistor([110, 28], [110, 96], "R1"), ...resistor([210, 28], [210, 96], "R3"), ...ground([110, 96]), ...ground([210, 96])],
  },
  tee: {
    label: "Tee",
    what: "R1 and R3 in a row from the input to the output, R2 from between them to ground",
    names: ["R1", "R2", "R3"],
    shapes: [...port([60, 28], "Zin", "left"), ...resistor([62.5, 28], [160, 28], "R1"), ...resistor([160, 28], [257.5, 28], "R3"), ...port([260, 28], "Zout", "right"), dot([160, 28]), ...resistor([160, 28], [160, 96], "R2"), ...ground([160, 96])],
  },
  bridged: {
    label: "Bridged tee",
    what: "Two resistors of the impedance in a row from the input to the output, R1 over both, R2 from between them to ground",
    names: ["R1", "R2"],
    shapes: [...port([50, 56], "Z\u2080", "left"), wire([52.5, 56], [85, 56]), wire([85, 56], [85, 20]), ...resistor([85, 20], [235, 20], "R1"), wire([235, 20], [235, 56]), dot([85, 56]), dot([235, 56]), ...resistor([85, 56], [160, 56], "Z\u2080"), ...resistor([160, 56], [235, 56], "Z\u2080"), wire([235, 56], [267.5, 56]), ...port([270, 56], "Z\u2080", "right"), dot([160, 56]), ...resistor([160, 56], [160, 112], "R2"), ...ground([160, 112])],
  },
  splitter: {
    label: "Splitter",
    what: "Three equal resistors from one point to the input and the two outputs",
    names: ["R1", "R2", "R3"],
    shapes: [...port([60, 62], "Z\u2080", "left"), ...resistor([62.5, 62], [160, 62], "R1"), dot([160, 62]), wire([160, 28], [160, 96]), ...resistor([160, 28], [257.5, 28], "R2"), ...resistor([160, 96], [257.5, 96], "R3"), ...port([260, 28], "Z\u2080", "right"), ...port([260, 96], "Z\u2080", "right")],
  },
};

export const attenuators: Page = {
  id: "attenuators",
  label: "RF Attenuators",
  start: { type: "pi", db: 6, zin: 50, zout: 50 },
  view(f) {
    const type = f.text("type");
    const circuit = CIRCUITS[type] ?? CIRCUITS.pi;
    const two = type === "pi" || type === "tee";
    const zin = f.num("zin");
    const zout = two ? f.num("zout") : zin;
    const db = type === "splitter" ? 10 * log10(4) : f.num("db");
    // Two impedances can't be matched without some loss
    const k = Math.max(zin / zout, zout / zin);
    const least = two ? 10 * log10(2 * k - 1 + 2 * sqrt(k * (k - 1))) : 0;
    const possible = db >= least - 1e-9;
    let r: number[] = [];
    if (type === "splitter") r = [zin / 3, zin / 3, zin / 3];
    else if (possible) {
      const l = 10 ** (db / 10);
      const a = (l + 1) / (l - 1);
      if (type === "pi") {
        const r2 = ((l - 1) / 2) * sqrt((zin * zout) / l);
        r = [1 / (a / zin - 1 / r2), r2, 1 / (a / zout - 1 / r2)];
      } else if (type === "tee") {
        const r2 = (2 * sqrt(l * zin * zout)) / (l - 1);
        r = [zin * a - r2, r2, zout * a - r2];
      } else {
        const v = 10 ** (db / 20);
        r = [zin * (v - 1), zin / (v - 1)];
      }
    }
    // (At the least loss one of them is no resistor at all: nothing, or a wire)
    const shown = (v: number | undefined) => (v === undefined ? NaN : Math.abs(v) > 1e7 * zin || (type === "pi" && v < 0) ? "None (open)" : Math.abs(v) < 1e-6 * zin ? "None (a wire)" : v);
    return [
      f.choice("type", "Circuit", Object.entries(CIRCUITS).map(([id, c]) => [id, c.label] as const)),
      columns([
        group(undefined, [
          type === "splitter"
            ? f.number("db", "Attenuation", { units: DECIBEL, computed: true, value: db, note: "Always, between any two ports" })
            : f.number("db", "Attenuation", { units: DECIBEL, problem: possible || !Number.isFinite(db + least) ? undefined : `At least ${least.toFixed(2)} dB for these impedances` }),
          f.number("zin", two ? "Input impedance" : "Impedance", { units: RESISTANCE }),
          two && f.number("zout", "Output impedance", { units: RESISTANCE }),
          results(circuit.names.map((name, i) => row(name, shown(r[i]), typeof shown(r[i]) === "number" ? "\u03a9" : undefined))),
        ]),
        group(undefined, [drawing({ label: circuit.what, width: 320, height: 126, shapes: circuit.shapes })]),
      ]),
    ];
  },
};

// ---- Wavelength

const LIGHT = 299792458;

export const wavelength: Page = {
  id: "wavelength",
  label: "Wavelength",
  start: { f: 1e9, er: 4.5, mur: 1 },
  view(f): Items {
    const frequency = f.num("f");
    const speed = LIGHT / sqrt(f.num("er") * f.num("mur"));
    const set = (v: number) => (f.s.f = v);
    return [
      columns([
        group("Wave", [
          f.number("f", "Frequency", { units: FREQUENCY }),
          f.number("period", "Period", { units: TIME, unit: "ns", value: 1 / frequency, set: (v) => set(1 / v) }),
          f.number("vacuum", "Wavelength in a vacuum", { units: LONG, value: LIGHT / frequency, set: (v) => set(LIGHT / v) }),
          f.number("medium", "Wavelength in the material", { units: LONG, value: speed / frequency, set: (v) => set(speed / v) }),
        ]),
        group("Material", [
          f.number("er", "Dielectric constant (\u03b5r)"),
          f.number("mur", "Permeability (\u03bcr)"),
          results([
            si("Speed", speed, "m/s"),
            row("Of the speed of light", (speed / LIGHT) * 100, "%"),
            row("Delay", 1e10 / speed, "ps/cm"),
            si("Quarter wave in it", speed / frequency / 4, "m"),
          ]),
        ]),
      ]),
      text("Type any of the values of the wave, and the others follow.", "note"),
    ];
  },
};
