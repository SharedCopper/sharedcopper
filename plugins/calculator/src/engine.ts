// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's own formulas (core-harness/calc/calc.cpp, built by scripts/wasm/calc.sh) as functions. Everything is in SI
// units. Numbers pass through one array in the module's memory.

interface Exports {
  memory: WebAssembly.Memory;
  _initialize(): void;
  numbers(): number;
  text(): number;
  params(): number;
  line(kind: number, synthesize: number, target: number): number;
  eseries(series: number, first: number, last: number): number;
  resistors(series: number): number;
  dividers(series: number, parallel: number, voltage: number): number;
  spacing(category: number, insulation: number, pollution: number, material: number, board: number): void;
  trackWidth(current: number, thickness: number, rise: number, internal: number): number;
  trackCurrent(width: number, thickness: number, rise: number, internal: number): number;
}

export const LINES = ["microstrip", "coupledMicrostrip", "stripline", "coupledStripline", "coplanar", "waveguide", "coax", "twistedPair"] as const;
export type LineKind = (typeof LINES)[number];
export const SERIES = ["E1", "E3", "E6", "E12", "E24", "E48", "E96", "E192"] as const;
export type Series = (typeof SERIES)[number];

/** What is worked out of a line: a value, and how far to trust it. */
export interface Worked {
  value: number;
  status: "fine" | "warning" | "error";
}

export interface LineResult {
  /** false: no size gives the impedance asked for. */
  found: boolean;
  values: Record<string, Worked>;
  /** The modes that propagate (coax, waveguide). */
  te: string;
  tm: string;
}

/** A leg of a divider: a resistor, or two in parallel or in series. */
export interface Leg {
  a: number;
  /** 0: only the one. */
  b: number;
  parallel: boolean;
}

export interface Divider {
  top: Leg;
  bottom: Leg;
  impedance: number;
  /** Relative. */
  error: number;
  impedanceError: number;
}

export interface Spacing {
  impulse: number;
  clearance: number;
  creepage: number;
  groove: number;
}

export class Engine {
  private readonly e: Exports;
  private readonly at: number;
  private readonly names: string[];

  private constructor(e: Exports) {
    this.e = e;
    this.at = e.numbers();
    e.params();
    this.names = this.lines().slice(0, -1);
  }

  static async load(bytes: BufferSource) {
    const none = () => 0;
    const { instance } = await WebAssembly.instantiate(bytes, {
      // (What the C++ library would ask of a system; nothing here uses it)
      env: { emscripten_notify_memory_growth: none },
      wasi_snapshot_preview1: { fd_close: none, environ_sizes_get: none, environ_get: none },
    });
    const e = instance.exports as unknown as Exports;
    e._initialize();
    return new Engine(e);
  }

  /** (Not kept: the memory moves when it grows) */
  private get numbers() {
    return new Float64Array(this.e.memory.buffer, this.at, 4096);
  }

  private lines() {
    const all = new Uint8Array(this.e.memory.buffer);
    const from = this.e.text();
    // (A copy: a TextDecoder may refuse a part of a memory that can grow)
    return new TextDecoder().decode(all.slice(from, all.indexOf(0, from))).split("\n");
  }

  /** Work out a line from its parameters; with @a target, the size of that name for the impedance in them (of two
   *  coupled lines, the odd one). */
  line(kind: LineKind, params: Record<string, number>, target?: string): LineResult {
    for (const name of Object.keys(params)) if (!this.names.includes(name)) throw new Error(`There is no parameter ${name}`);
    this.numbers.set(this.names.map((n) => params[n] ?? 0));
    const found = this.e.line(LINES.indexOf(kind), target === undefined ? 0 : 1, target === undefined ? -1 : this.names.indexOf(target)) !== 0;
    const out = this.numbers;
    const values: LineResult["values"] = {};
    this.names.forEach((n, i) => {
      if (!Number.isNaN(out[i])) values[n] = { value: out[i], status: (["fine", "warning", "error"] as const)[out[this.names.length + i]] };
    });
    const [te, tm] = this.lines();
    return { found, values, te: te.trim(), tm: (tm ?? "").trim() };
  }

  /** The values of a series from 10^@a first up to under 10^(@a last + 1). */
  eseries(series: Series, first: number, last: number) {
    const n = this.e.eseries(SERIES.indexOf(series), first, last);
    return [...this.numbers.subarray(0, n)];
  }

  /** @a ohms made from two, three, and four resistors of a series up to E24, without those in @a not. */
  resistors(series: Series, ohms: number, not: [number, number] = [0, 0]) {
    this.numbers.set([ohms, ...not]);
    const n = this.e.resistors(SERIES.indexOf(series));
    const names = this.lines();
    return [...this.numbers.subarray(0, n)].map((value, i) => (names[i] ? { value, name: names[i] } : null));
  }

  /** Dividers with @a ratio = R1 / R2 (or, with @a voltage, whose error is that of the voltage) of an impedance, best first. */
  dividers(series: Series, ratio: number, impedance: number, parallel: boolean, voltage: boolean): Divider[] {
    this.numbers.set([ratio, impedance]);
    const n = this.e.dividers(SERIES.indexOf(series), +parallel, +voltage);
    const v = this.numbers;
    const leg = (i: number): Leg => ({ a: v[i], b: v[i + 1], parallel: v[i + 2] !== 0 });
    return Array.from({ length: n }, (_, i) => ({ top: leg(9 * i), bottom: leg(9 * i + 3), impedance: v[9 * i + 6], error: v[9 * i + 7], impedanceError: v[9 * i + 8] }));
  }

  /** IEC 60664-1: volts, meters, and enums from 1 as in the standard; NaN: it can't be told. */
  spacing(o: { rated: number; transient: number; peak: number; rms: number; altitude: number; category: number; insulation: number; pollution: number; material: number; board: boolean }): Spacing {
    this.numbers.set([o.rated, o.transient / 1e3, o.peak / 1e3, o.rms, o.altitude]);
    this.e.spacing(o.category, o.insulation, o.pollution, o.material, +o.board);
    const [impulse, clearance, creepage, groove] = this.numbers;
    const or = (v: number, scale: number) => (v < 0 ? NaN : v * scale);
    return { impulse: or(impulse, 1), clearance: or(clearance, 1e-3), creepage: or(creepage, 1e-3), groove: or(groove, 1e-3) };
  }

  trackWidth(current: number, thickness: number, rise: number, internal: boolean) {
    return this.e.trackWidth(current, thickness, rise, +internal);
  }

  trackCurrent(width: number, thickness: number, rise: number, internal: boolean) {
    return this.e.trackCurrent(width, thickness, rise, +internal);
  }
}
