// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What standards ask for: spacing by voltage (IPC-2221, IEC 60664-1), holes for leads (IPC-2222), board classes, and which
// metals may touch. The numbers are those of KiCad's PCB Calculator.

import { choice, columns, drawing, group, LENGTH, results, table, text, type Shape } from "@sharedcopper/plugin";
import { row, si, VOLTAGE, type Page } from "../form";

const MM = 1e-3;
const mm = (v: number) => ({ value: Number((v * 1e3).toPrecision(12)) });

// ---- IPC-2221

const CASES: [string, string][] = [
  ["B1", "Inside the board"],
  ["B2", "Outside, uncoated, up to 3050 m"],
  ["B3", "Outside, uncoated, above 3050 m or in a vacuum"],
  ["B4", "Outside, with a permanent polymer coating"],
  ["B5", "Outside, with a conformal coating"],
  ["A6", "Component leads, with a conformal coating"],
  ["A7", "Component leads, uncoated, up to 3050 m"],
  ["A8", "Component leads, uncoated, above 3050 m or in a vacuum"],
];
/** By voltage (up to and with), mm; IPC-2221C, table 6-1 */
const SPACING: [number, number[]][] = [
  [15, [0.05, 0.1, 0.1, 0.075, 0.075, 0.13, 0.13, 0.13]],
  [30, [0.05, 0.1, 0.1, 0.075, 0.075, 0.13, 0.25, 0.25]],
  [50, [0.1, 0.64, 0.64, 0.3, 0.13, 0.13, 0.4, 0.8]],
  [100, [0.1, 0.64, 1.5, 0.3, 0.13, 0.13, 0.5, 1]],
  [150, [0.2, 0.64, 3.2, 0.8, 0.4, 0.4, 0.8, 1.6]],
  [170, [0.2, 1.25, 3.2, 0.8, 0.4, 0.4, 0.8, 1.6]],
  [250, [0.2, 1.25, 6.4, 0.8, 0.4, 0.4, 0.8, 1.6]],
  [300, [0.2, 1.25, 12.5, 0.8, 0.4, 0.4, 0.8, 1.6]],
  [500, [0.25, 2.5, 12.5, 1.6, 0.8, 0.8, 1.5, 3]],
];
/** What each volt above 500 V adds, mm */
const EACH_VOLT = [0.0025, 0.005, 0.025, 0.00305, 0.00305, 0.00305, 0.00305, 0.0061];

export const spacing: Page = {
  id: "spacing",
  label: "Spacing (IPC-2221)",
  start: { v: 50 },
  zero: ["v"],
  view(f) {
    const v = f.num("v");
    const at = v <= 500 ? SPACING.findIndex(([to]) => v <= to) : -1;
    const values = v > 500 ? SPACING.at(-1)![1].map((s, i) => s + EACH_VOLT[i] * (v - 500)) : (SPACING[at]?.[1] ?? []);
    return [
      columns([group(undefined, [f.number("v", "Voltage (DC or peak AC)", { units: VOLTAGE })])]),
      results(CASES.map(([name, what], i) => row(`${name}: ${what}`, values[i] ?? NaN, "mm"))),
      group("All voltages, in mm", [
        table({
          label: "Spacing by voltage, in mm",
          columns: [{ label: "Voltage" }, ...CASES.map(([name]) => ({ label: name, align: "end" as const }))],
          rows: [
            ...SPACING.map(([to, row], i) => ({ head: true, picked: i === at, cells: [i ? `${SPACING[i - 1][0] + 1} to ${to}\u00a0V` : `0 to ${to}\u00a0V`, ...row.map((value) => ({ value }))] })),
            { head: true, picked: v > 500, cells: ["Each volt above 500", ...EACH_VOLT.map((value) => ({ value }))] },
          ],
        }),
      ]),
      text("The minimum distance between conductors that IPC-2221C asks for. Safety from mains voltage needs more: see Spacing (IEC 60664).", "note"),
    ];
  },
};

// ---- IEC 60664-1

const CATEGORIES = [
  ["1", "I: protected"],
  ["2", "II: outlet"],
  ["3", "III: fixed wiring"],
  ["4", "IV: supply entry"],
] as const;
const POLLUTION = [
  ["1", "1: sealed"],
  ["2", "2: indoors"],
  ["3", "3: industrial"],
  ["4", "4: outdoors"],
] as const;
const MATERIALS = [
  ["1", "I: CTI 600+"],
  ["2", "II: CTI 400\u2013599"],
  ["3", "IIIa: CTI 175\u2013399"],
  ["4", "IIIb: CTI 100\u2013174"],
] as const;

export const insulation: Page = {
  id: "insulation",
  label: "Spacing (IEC 60664)",
  start: { rated: 230, category: "2", rms: 230, transient: 2500, peak: 325, insulation: "2", pollution: "2", material: "3", board: true, altitude: 2000 },
  zero: ["altitude", "transient", "peak"],
  view(f) {
    const n = (key: string) => Number(f.s[key]);
    const v = { rated: f.num("rated"), transient: f.num("transient"), peak: f.num("peak"), rms: f.num("rms"), altitude: f.num("altitude") };
    const known = Object.values(v).every(Number.isFinite);
    const r = known ? f.engine.spacing({ ...v, category: n("category"), insulation: n("insulation"), pollution: n("pollution"), material: n("material"), board: f.is("board") }) : { impulse: NaN, clearance: NaN, creepage: NaN, groove: NaN };
    const untold = known && [r.clearance, r.creepage, r.impulse].some(Number.isNaN);
    return [
      columns([
        group("Mains", [
          f.number("rated", "Rated voltage (RMS or DC)", { units: VOLTAGE }),
          f.choice("category", "Overvoltage category", CATEGORIES),
          results([si("Impulse voltage to withstand", r.impulse, "V")]),
        ]),
        group("Voltages across the insulation", [
          f.number("rms", "RMS voltage", { units: VOLTAGE }),
          f.number("transient", "Transient overvoltage", { units: VOLTAGE, unit: "kV", note: "On mains circuits, at least the impulse voltage" }),
          f.number("peak", "Recurring peak voltage", { units: VOLTAGE }),
        ]),
        group("Insulation", [
          f.choice("insulation", "Insulation", [
            ["1", "Functional"],
            ["2", "Basic"],
            ["3", "Reinforced"],
          ]),
          f.choice("pollution", "Pollution degree", POLLUTION),
          f.choice("material", "Material group", MATERIALS),
          text("FR-4 is usually IIIa.", "note"),
          f.toggle("board", "Printed board"),
          f.number("altitude", "Highest altitude", { units: [{ label: "m", scale: 1 }, { label: "ft", scale: 0.3048 }] }),
        ]),
        group("Distances", [
          drawing({
            label: "The clearance goes through the air, over a groove; the creepage distance goes along the surface, through it",
            width: 320,
            height: 104,
            shapes: [
              { path: [[20, 56], [140, 56], [140, 88], [180, 88], [180, 56], [300, 56], [300, 100], [20, 100]], closed: true, fill: "substrate" },
              { rect: [30, 46, 50, 10], fill: "copper" },
              { rect: [240, 46, 50, 10], fill: "copper" },
              { dimension: [80, 40, 240, 40], text: "Clearance" },
              { path: [[80, 60], [136, 60], [136, 92], [184, 92], [184, 60], [240, 60]], stroke: "accent", dashed: true, width: 2 },
              { text: "Creepage", at: [212, 80], size: 11 },
            ],
          }),
          results([
            row("Clearance", r.clearance * 1e3, "mm"),
            row("Creepage distance", r.creepage * 1e3, "mm"),
            row("Minimum groove width", r.groove * 1e3, "mm"),
          ]),
        ]),
      ]),
      untold && text(n("pollution") === 4 ? "IEC 60664-1 has no creepage distances for pollution degree 4." : "The standard has no distance for some of these values.", "warning"),
      text("Up to 30 kHz, and without a coating or potting. Have a safety engineer check any insulation that protects people.", "note"),
    ];
  },
};

// ---- Holes for leads

const LEVELS: Record<string, [string, number, number]> = {
  a: ["A: general", 0.25, 0.7],
  b: ["B: moderate", 0.2, 0.7],
  c: ["C: dense", 0.15, 0.6],
};

export const holes: Page = {
  id: "holes",
  label: "Hole Size for Leads",
  start: { shape: "round", level: "a", xMin: 0.6 * MM, xMax: 0.7 * MM, yMin: 0.25 * MM, yMax: 0.3 * MM, ring: 0.4 * MM, step: 0.05 * MM, rounding: "up" },
  zero: ["ring", "step"],
  view(f) {
    // (In whole nanometers, as boards count: no hole is a step larger because of a rounding error)
    const nm = (key: string) => Math.round(f.num(key) * 1e9);
    const shape = f.text("shape");
    const [xMin, xMax, ring, step] = [nm("xMin"), nm("xMax"), nm("ring"), nm("step")];
    const [yMin, yMax] = shape === "rectangular" ? [nm("yMin"), nm("yMax")] : [xMin, xMax];
    const across = (x: number, y: number) => (shape === "round" ? x : Math.round(Math.hypot(x, y)));
    const fits = xMin <= xMax && yMin <= yMax;
    const [, more, most] = LEVELS[f.text("level")] ?? LEVELS.a;
    const lead = fits ? [across(xMin, yMin), across(xMax, yMax)] : [NaN, NaN];
    const least = lead[1] + Math.round(more * 1e6);
    const largest = lead[0] + Math.round(most * 1e6);
    const middle = Math.trunc((least + largest) / 2);
    let hole = !step ? middle : f.s.rounding === "up" ? Math.ceil(middle / step) * step : Math.floor((middle + Math.trunc(step / 2)) / step) * step;
    if (step && hole < least) hole = Math.ceil(least / step) * step;
    const pad = hole + 2 * ring;
    const show = (label: string, v: number) => row(label, v / 1e6, "mm");
    const order = "This can't be above the largest";
    return [
      columns([
        group(undefined, [
          group("Lead", [
            f.choice("shape", "Shape", [
              ["round", "Round"],
              ["square", "Square"],
              ["rectangular", "Rectangular"],
            ]),
            f.number("xMin", shape === "round" ? "Smallest diameter" : "Smallest width", { units: LENGTH, problem: xMin > xMax ? order : undefined }),
            f.number("xMax", shape === "round" ? "Largest diameter" : "Largest width", { units: LENGTH }),
            shape === "rectangular" && f.number("yMin", "Smallest thickness", { units: LENGTH, problem: yMin > yMax ? order : undefined }),
            shape === "rectangular" && f.number("yMax", "Largest thickness", { units: LENGTH }),
          ]),
          group("Board", [
            f.choice("level", "Density (IPC-2222B)", Object.entries(LEVELS).map(([id, [label]]) => [id, label] as const)),
            f.number("ring", "Annular ring", { units: LENGTH }),
            f.number("step", "Drill size step", { units: LENGTH }),
            f.choice("rounding", "Round", [
              ["up", "Up"],
              ["nearest", "Nearest"],
            ]),
          ]),
        ]),
        group("Hole", [
          drawing({ label: "The lead in its hole and pad", width: 320, height: 150, shapes: pad > 0 ? sketch(shape, xMax, yMax, least, largest, hole, pad) : [] }),
          text("Dashed: the smallest and the largest hole that suit the lead.", "note"),
          results([
            show("Hole", hole),
            show("Pad", pad),
            show("Smallest hole", least),
            show("Largest hole", largest),
            show("Larger than the largest lead by", hole - lead[1]),
          ]),
        ]),
      ]),
      hole > largest && text("This hole is above the largest one: use smaller steps, or a drill in between.", "warning"),
      largest < least && text("The sizes of the lead are too far apart for this density: no hole suits all of them.", "warning"),
    ];
  },
};

function sketch(shape: string, x: number, y: number, least: number, largest: number, hole: number, pad: number): Shape[] {
  const k = 140 / Math.max(pad, largest);
  const at = (d: number, look: object): Shape => ({ circle: [160, 75, (d * k) / 2], ...look }) as Shape;
  const [w, h] = [x * k, y * k];
  return [
    at(pad, { fill: "copper" }),
    at(hole, { fill: "paper" }),
    shape === "round" ? at(x, { fill: "metal" }) : { rect: [160 - w / 2, 75 - h / 2, w, h], fill: "metal" },
    at(least, { stroke: "accent", dashed: true }),
    at(largest, { stroke: "accent", dashed: true }),
  ];
}

// ---- Board classes

const CLASSES: [string, (number | null)[]][] = [
  ["Track width", [0.8, 0.5, 0.31, 0.21, 0.15, 0.12]],
  ["Clearance", [0.68, 0.5, 0.31, 0.21, 0.15, 0.12]],
  ["Via: diameter minus hole", [null, null, 0.45, 0.34, 0.24, 0.2]],
  ["Plated pad: diameter minus hole", [1.19, 0.78, 0.6, 0.49, 0.39, 0.35]],
  ["Unplated pad: diameter minus hole", [1.57, 1.13, 0.9, null, null, null]],
];

export const classes: Page = {
  id: "classes",
  label: "Board Classes",
  start: { unit: "mm" },
  view: (f) => [
    f.choice("unit", "Units", [
      ["mm", "mm"],
      ["mil", "mil"],
    ]),
    table({
      label: `The minimum sizes of each board class, in ${f.text("unit")}`,
      columns: [{ label: `Minimum, ${f.text("unit")}` }, ...[1, 2, 3, 4, 5, 6].map((n) => ({ label: `Class ${n}`, align: "end" as const }))],
      rows: CLASSES.map(([name, sizes]) => ({ head: true, cells: [name, ...sizes.map((v) => (v === null ? { value: null } : f.s.unit === "mil" ? { value: v / 0.0254, digits: 3 } : mm(v * MM)))] })),
    }),
    text("The higher the class, the finer the board. These six classes are for the size of the pattern. They aren't the IPC classes 1 to 3, which are for reliability.", "note"),
  ],
};

// ---- Galvanic corrosion

/** Volts against copper */
const METALS: [string, string, number][] = [
  ["Rhodium", "Rh", -0.6],
  ["Platinum", "Pt", -0.57],
  ["Palladium", "Pd", -0.5],
  ["Gold", "Au", -0.44],
  ["Stainless steel 316L", "X2CrNiMo17-12-2", -0.35],
  ["Inconel", "", -0.35],
  ["Indium", "In", -0.34],
  ["Titanium, passive", "Ti", -0.32],
  ["Stainless steel 18-9", "X8CrNiS18-9", -0.32],
  ["Silver", "Ag", -0.22],
  ["Mercury", "Hg", -0.22],
  ["ENEPIG", "Ni/Pd/Au", -0.18],
  ["ENIG", "Ni/Au", -0.15],
  ["Nickel", "Ni", -0.14],
  ["Carbon, graphite", "C", -0.1],
  ["Copper", "Cu", 0],
  ["Copper-aluminum", "CuAl10", 0.03],
  ["Brass", "CuZn39Pb", 0.08],
  ["Beryllium copper", "CuBe2", 0.15],
  ["Lead-free solder", "SAC305", 0.15],
  ["Phosphor bronze", "CuSnP", 0.15],
  ["Bronze", "CuSn12", 0.2],
  ["Tin-nickel", "SnNi", 0.21],
  ["Solder 63/37", "Sn63Pb37", 0.21],
  ["Solder 60/40", "Sn60Pb40", 0.22],
  ["Tin", "Sn", 0.23],
  ["Lead", "Pb", 0.27],
  ["Aluminum alloy, 2xxx series", "AlCu4Mg", 0.37],
  ["Cast iron", "Fe-C-Si", 0.38],
  ["Carbon steel", "Fe-C", 0.43],
  ["Aluminum, chromated", "Al", 0.5],
  ["Aluminum, pure, passive", "Al", 0.52],
  ["Cadmium", "Cd", 0.53],
  ["Iron", "Fe", 0.535],
  ["Chrome, passive", "Cr", 0.63],
  ["Zinc", "Zn", 0.83],
  ["Steel, zinc-plated", "Fe-Zn", 0.83],
  ["Manganese", "Mn", 0.9],
  ["Magnesium", "Mg", 1.38],
];

export const corrosion: Page = {
  id: "corrosion",
  label: "Galvanic Corrosion",
  start: { metal: "ENIG", limit: 0.3 },
  zero: ["limit"],
  view(f) {
    const one = METALS.find(([name]) => name === f.s.metal) ?? METALS[0];
    const limit = f.num("limit");
    return [
      columns([
        group(undefined, [
          choice({ id: "corrosion.metal", label: "Metal", value: one[0], options: METALS.map(([name]) => ({ value: name, label: name })), onChange: (v) => (f.s.metal = v) }),
          f.number("limit", "Largest difference", { units: VOLTAGE, unit: "mV", note: "EN 50310 suggests 300 mV" }),
        ]),
      ]),
      table({
        id: "corrosion.table",
        label: `Metals that touch ${one[0]}`,
        columns: [{ label: `With ${one[0]}` }, { label: "Symbol" }, { label: "Difference", align: "end" }, { label: "Corrodes" }],
        rows: METALS.map(([name, symbol, volts]) => {
          const difference = Math.round((volts - one[2]) * 1e3);
          const bad = Math.abs(difference) > limit * 1e3 + 1e-6;
          return {
            head: true,
            picked: name === one[0],
            cells: [name, symbol, { value: Math.abs(difference), unit: "mV", tone: bad ? ("error" as const) : undefined }, difference === 0 ? "\u2013" : { value: `${difference > 0 ? name : one[0]}${bad ? ": too far apart" : ""}`, tone: bad ? ("error" as const) : undefined }],
          };
        }),
        onPick: (i) => (f.s.metal = METALS[i][0]),
      }),
      text("Where two metals touch and get damp, the one named here wears away. A finish between them, such as ENIG, makes each step smaller, as long as no moisture gets through it to the metal below.", "note"),
    ];
  },
};
