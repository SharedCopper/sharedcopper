// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the calculator's pages are made with: a page's values, and fields that change them. All of it is in SI units.

import { choice, number, toggle, type Items, type Shape, type Shown, type Unit } from "@sharedcopper/plugin";
import type { Engine } from "./engine";

/** A page's values, by the names it gives them. JSON can hold them. */
export type State = Record<string, unknown>;

export interface Page {
  id: string;
  label: string;
  /** Its values at first. A number that may be missing is null here. */
  start: State;
  /** Numbers that may be 0, or may be anything (the others must be above 0). */
  zero?: string[];
  any?: string[];
  view(f: Form): Items;
}

interface NumberOptions {
  units?: Unit[];
  unit?: string;
  presets?: { label: string; value: number }[];
  note?: string;
  problem?: string;
  computed?: boolean;
  /** What it holds, where that isn't its own value (NaN: nothing). */
  value?: number;
  /** What a new number does, where it isn't kept as it is. Only for one that can be. */
  set?(value: number): void;
}

const orNull = (v: number) => (Number.isFinite(v) ? v : null);

export class Form {
  readonly engine: Engine;
  readonly page: Page;
  readonly s: State;

  constructor(engine: Engine, page: Page, s: State) {
    this.engine = engine;
    this.page = page;
    this.s = s;
  }

  private wrong(key: string, v: unknown) {
    if (typeof v !== "number" || this.page.any?.includes(key)) return undefined;
    if (this.page.zero?.includes(key)) return v < 0 ? "This can't be below 0" : undefined;
    return v <= 0 ? "This must be above 0" : undefined;
  }

  /** A number; NaN when there is none, or it can't be. */
  num(key: string): number {
    const v = this.s[key];
    return typeof v !== "number" || this.wrong(key, v) ? NaN : v;
  }
  is(key: string) {
    return this.s[key] === true;
  }
  text(key: string) {
    return this.s[key] as string;
  }

  number(key: string, label: string, o: NumberOptions = {}) {
    const { value, set, problem, ...rest } = o;
    const now = this.s[key];
    return number({
      ...rest,
      id: `${this.page.id}.${key}`,
      label,
      digits: value === undefined ? undefined : 5,
      value: value === undefined ? (typeof now === "number" ? now : null) : orNull(value),
      problem: (value === undefined ? this.wrong(key, now) : undefined) ?? problem,
      onChange: (v) => {
        if (!set) this.s[key] = v;
        else if (v !== null && !this.wrong(key, v)) set(v);
      },
    });
  }

  choice<T extends string>(key: string, label: string, options: readonly (readonly [T, string])[], set?: (v: T) => void) {
    return choice<T>({
      id: `${this.page.id}.${key}`,
      label,
      value: this.s[key] as T,
      options: options.map(([value, label]) => ({ value, label })),
      onChange: set ?? ((v) => (this.s[key] = v)),
    });
  }

  toggle(key: string, label: string) {
    return toggle({ id: `${this.page.id}.${key}`, label, value: this.is(key), onChange: (v) => (this.s[key] = v) });
  }
}

/** A line of results; NaN shows as nothing. */
export const row = (label: string, value: number | string, unit?: string, more: Partial<Shown> = {}) => ({ label, value: typeof value === "string" ? value : orNull(value), unit, ...more });
/** The same with an SI prefix. */
export const si = (label: string, value: number, unit: string, more: Partial<Shown> = {}) => row(label, value, unit, { si: true, ...more });

/** How far off it is; @a error is relative. */
export function off(error: number) {
  const percent = error * 100;
  if (!Number.isFinite(percent)) return "\u2013";
  if (Math.abs(percent) < 1e-9) return "Exact";
  if (Math.abs(percent) < 0.01) return "<\u00a00.01\u00a0%";
  return `${percent > 0 ? "+" : "\u2212"}${Math.abs(percent).toFixed(2)}\u00a0%`;
}

export const CURRENT: Unit[] = [
  { label: "A", scale: 1 },
  { label: "mA", scale: 1e-3 },
];
export const VOLTAGE: Unit[] = [
  { label: "V", scale: 1 },
  { label: "mV", scale: 1e-3 },
  { label: "kV", scale: 1e3 },
];
export const LONG: Unit[] = [
  { label: "mm", scale: 1e-3 },
  { label: "cm", scale: 1e-2 },
  { label: "m", scale: 1 },
  { label: "in", scale: 0.0254 },
  { label: "ft", scale: 0.3048 },
];
export const TIME: Unit[] = [
  { label: "s", scale: 1 },
  { label: "ms", scale: 1e-3 },
  { label: "\u00b5s", scale: 1e-6 },
  { label: "ns", scale: 1e-9 },
  { label: "ps", scale: 1e-12 },
];
export const RESISTIVITY: Unit[] = [
  { label: "\u03a9\u00b7m", scale: 1 },
  { label: "\u00b5\u03a9\u00b7cm", scale: 1e-8 },
];
export const CELSIUS: Unit[] = [{ label: "\u00b0C", scale: 1 }];
export const PERCENT: Unit[] = [{ label: "%", scale: 1 }];
export const DECIBEL: Unit[] = [{ label: "dB", scale: 1 }];

export const OUNCES = [
  { label: "0.5 oz: 17.5 \u00b5m", value: 1.75e-5 },
  { label: "1 oz: 35 \u00b5m", value: 3.5e-5 },
  { label: "2 oz: 70 \u00b5m", value: 7e-5 },
  { label: "3 oz: 105 \u00b5m", value: 1.05e-4 },
];

const usual = (all: [string, number][]) => all.map(([label, value]) => ({ label: `${label}: ${value}`, value }));

export const RESISTIVITIES = usual([
  ["Copper", 1.72e-8],
  ["Silver", 1.62e-8],
  ["Gold", 2.4e-8],
  ["Aluminum", 2.62e-8],
  ["Brass (66Cu 34Zn)", 3.9e-8],
  ["Zinc", 6e-8],
  ["Nickel", 6.9e-8],
  ["Iron", 9.71e-8],
  ["Platinum", 1.05e-7],
  ["Tin", 1.24e-7],
]);
export const DIELECTRICS = usual([
  ["FR-4", 4.5],
  ["Isola FR408", 3.67],
  ["Isola 370HR", 4.04],
  ["Rogers RO4003C", 3.55],
  ["Rogers RO4350B", 3.66],
  ["Rogers RO4003", 3.38],
  ["RT/duroid 5880", 2.2],
  ["RT/duroid 6010LM", 10.2],
  ["Alumina", 9.8],
  ["Aluminum nitride", 8.7],
  ["Beryllia", 6.6],
  ["Fused quartz", 3.78],
  ["PTFE", 2.1],
  ["PE", 2.3],
  ["PVC", 4],
  ["Silicon", 11.9],
  ["GaAs", 12.9],
]);
export const LOSSES = usual([
  ["FR-4, 1 GHz", 0.02],
  ["Isola FR408, 2 GHz", 0.012],
  ["Isola 370HR, 2 GHz", 0.021],
  ["Rogers RO4003C, 2.5 GHz", 0.0021],
  ["Rogers RO4003C, 10 GHz", 0.0027],
  ["Rogers RO4350B, 2.5 GHz", 0.0031],
  ["Rogers RO4350B, 10 GHz", 0.0037],
  ["Rogers RO4003, 10 GHz", 0.002],
  ["RT/duroid 5880, 10 GHz", 9e-4],
  ["Alumina, 10 GHz", 2e-4],
  ["Aluminum nitride, 10 GHz", 0.001],
  ["Beryllia, 10 GHz", 3e-4],
  ["Fused quartz, 10 GHz", 1e-4],
  ["PTFE, 1 MHz", 2e-4],
  ["PE, 1 MHz", 2e-4],
  ["PVC, 1 MHz", 0.05],
  ["Silicon, 10 GHz", 0.015],
  ["GaAs, 10 GHz", 0.002],
]);

/** @a n values from @a from to @a to, by equal factors. */
export const sweep = (from: number, to: number, n = 60) => Array.from({ length: n }, (_, i) => from * (to / from) ** (i / (n - 1)));

// Circuits, drawn in units of about a pixel.

type Point = [number, number];
export const wire = (...path: Point[]): Shape => ({ path });
export const dot = ([x, y]: Point): Shape => ({ circle: [x, y, 2], fill: "ink" });
export const ground = ([x, y]: Point): Shape[] => [wire([x - 8, y], [x + 8, y]), wire([x - 5, y + 3.5], [x + 5, y + 3.5]), wire([x - 2, y + 7], [x + 2, y + 7])];
/** The end of a wire, with its name away from the circuit. */
export const port = ([x, y]: Point, name: string, side: "left" | "right"): Shape[] => [
  { circle: [x, y, 2.5], fill: "paper", stroke: "ink" },
  { text: name, at: [x + (side === "left" ? -7 : 7), y], align: side === "left" ? "end" : "start" },
];
/** A resistor between two points of a row or a column, with its name beside it. */
export function resistor([x1, y1]: Point, [x2, y2]: Point, name: string): Shape[] {
  const [cx, cy] = [(x1 + x2) / 2, (y1 + y2) / 2];
  return y1 === y2
    ? [wire([x1, y1], [cx - 15, cy]), wire([cx + 15, cy], [x2, y2]), { rect: [cx - 15, cy - 5.5, 30, 11] }, { text: name, at: [cx, cy - 14] }]
    : [wire([x1, y1], [cx, cy - 15]), wire([cx, cy + 15], [x2, y2]), { rect: [cx - 5.5, cy - 15, 11, 30] }, { text: name, at: [cx + 12, cy], align: "start" }];
}
