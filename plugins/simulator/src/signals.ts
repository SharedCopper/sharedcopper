// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What can be plotted: the voltage of every net, the current into every pin, and the power of every part, by the names that
// people know them by, and how ngspice calls what they are made of.

import type { Circuit, Picked } from "@sharedcopper/plugin/design";
import type { Engine } from "./engine";

export type Measure = "V" | "I" | "P" | "noise" | "other";

export interface Signal {
  /** The same in every run: "V(/out)", as KiCad writes it. */
  id: string;
  measure: Measure;
  label: string;
  /** ngspice's names for it, the first one that is there counts; for a power the voltages and currents of its pins. */
  names: string[];
  pins?: { node: string; names: string[] }[];
  /** Somebody's own: an expression, which is its id (expression.ts). */
  own?: boolean;
  /** One of an AC sweep that has no phase: a size in decibels, or the like. */
  plain?: boolean;
}

const GROUND = /^(0|gnd)$/i;

/** ngspice's names for the current @a current ("I(R1)", "I(Q1:c)") of a part with @a pins pins. */
function currentNames(current: string, pins: number): string[] {
  const m = /^i\(([^:)]+)(?::([^)]+))?\)$/i.exec(current);
  if (!m) return [current.toLowerCase()];
  const [part, pin] = [m[1].toLowerCase(), m[2]?.toLowerCase()];
  if (!pin) return [`${part}#branch`, `@${part}[i]`];
  // (A subcircuit of two pins has one current)
  return [`${part}:${pin}#branch`, `@${part}[i${pin}]`, ...(pins === 2 ? [`${part}#branch`] : [])];
}

export const byName = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });

export function signalsOf(circuit: Circuit): Signal[] {
  const used = new Set(circuit.items.flatMap((i) => i.pins.map((p) => p.node.toLowerCase())));
  // (A net that somebody named comes before those that KiCad did)
  const own = (name: string) => (/^(net-|unconnected-)/i.test(name) ? 1 : 0);
  const voltages = circuit.nets
    .filter((n) => used.has(n.node.toLowerCase()) && !GROUND.test(n.node) && !/^unconnected-/i.test(n.name))
    .sort((a, b) => own(a.name) - own(b.name) || byName(a.name, b.name))
    .map((n): Signal => ({ id: `V(${n.name})`, measure: "V", label: `V(${n.name.replace(/^\//, "")})`, names: [n.node.toLowerCase()] }));
  const items = [...circuit.items].sort((a, b) => byName(a.reference, b.reference));
  // (Both pins of a part with one current name it, so it comes twice)
  const currents = items.flatMap((i) => i.pins.flatMap((p): Signal[] => (p.current ? [{ id: p.current, measure: "I", label: p.current.replace(i.name, i.reference), names: currentNames(p.current, i.pins.length) }] : [])));
  const powers = items.flatMap((i): Signal[] => {
    if (!i.pins.length || i.pins.some((p) => !p.current)) return [];
    const one = i.pins.every((p) => p.current === i.pins[0].current);
    if (one && i.pins.length !== 2) return [];
    const first = Math.min(...i.pins.map((p) => p.position ?? 0));
    // (One current goes in at the model's first pin and out at the other: "-" turns it round)
    const pins = i.pins.map((p) => ({ node: p.node.toLowerCase(), names: currentNames(p.current!, i.pins.length).map((n) => (one && p.position !== first ? `-${n}` : n)) }));
    return [{ id: `P(${i.name})`, measure: "P", label: `P(${i.reference})`, names: [], pins }];
  });
  // (Two sheets can have nets of the same name, and a part several units)
  const seen = new Set<string>();
  return [...voltages, ...currents, ...powers].filter((s) => !seen.has(s.id) && seen.add(s.id));
}

/** The signal of @a place on the sheets: a wire's voltage, the current into a pin, the power of a part. */
export function signalAt(signals: Signal[], circuit: Circuit, place: Picked): Signal | undefined {
  const { reference, pin, net } = place;
  const voltage = () => signals.find((s) => s.id === `V(${net})`);
  if (!reference) return voltage();
  const item = circuit.items.find((i) => i.reference === reference);
  if (!pin) return item && signals.find((s) => s.id === `P(${item.name})`);
  const current = item?.pins.find((p) => p.number === pin)?.current;
  return signals.find((s) => s.id === current) ?? voltage();
}

const PREFIXES: [number, string][] = [[1e9, "G"], [1e6, "M"], [1e3, "k"], [1, ""], [1e-3, "m"], [1e-6, "\u00b5"], [1e-9, "n"], [1e-12, "p"], [1e-15, "f"]];

/** @a v to read: "3.3 V", "12.5 mA". */
export function amount(v: number, unit: string): string {
  const r = Number(v.toPrecision(3));
  const [scale, prefix] = PREFIXES.find(([s]) => Math.abs(r) >= s) ?? [1, ""];
  return `${Math.abs(r) < 1e-15 ? 0 : Number((r / scale).toPrecision(3))} ${prefix}${unit}`;
}

/** @a id as a workbook may write it: "V(/OUT)" is "v(/out)". */
export const find = (signals: Signal[], id: string) => signals.find((s) => s.id === id) ?? signals.find((s) => s.id.toLowerCase() === id.toLowerCase());

/** Is there everything that @a s needs among @a vectors (lower case)? */
export function present(s: Signal, vectors: ReadonlySet<string>): boolean {
  const any = (names: string[]) => names.some((n) => vectors.has(n.replace(/^-/, "")));
  return s.pins ? s.pins.every((p) => any(p.names) && (GROUND.test(p.node) || vectors.has(p.node))) : any(s.names);
}

/** Its values in @a plot from @a from on. */
export function values(engine: Engine, plot: string, vectors: ReadonlySet<string>, s: Signal, from = 0): { real: Float64Array; imaginary?: Float64Array } | null {
  const get = (names: string[]) => {
    const name = names.find((n) => vectors.has(n.replace(/^-/, "")));
    return name === undefined ? null : { vector: engine.vector(plot, name.replace(/^-/, ""), from), sign: name.startsWith("-") ? -1 : 1 };
  };
  if (!s.pins) return get(s.names)?.vector ?? null;
  let sum: Float64Array | null = null;
  for (const p of s.pins) {
    const current = get(p.names);
    if (!current?.vector) return null;
    const { real } = current.vector;
    sum ??= new Float64Array(real.length);
    if (GROUND.test(p.node)) continue;
    const voltage = engine.vector(plot, p.node, from);
    if (!voltage) return null;
    for (let i = 0; i < sum.length; i++) sum[i] += current.sign * voltage.real[i] * real[i];
  }
  return sum && { real: sum };
}

/** 20 log |v|, and the phase in degrees without its jumps of a turn. */
export function polar({ real, imaginary }: { real: Float64Array; imaginary?: Float64Array }) {
  const size = new Float64Array(real.length);
  const phase = new Float64Array(real.length);
  let turns = 0;
  for (let i = 0; i < real.length; i++) {
    const im = imaginary?.[i] ?? 0;
    size[i] = 20 * Math.log10(Math.hypot(real[i], im));
    const angle = (Math.atan2(im, real[i]) * 180) / Math.PI;
    if (i) turns += Math.round((phase[i - 1] - angle - turns * 360) / 360);
    phase[i] = angle + turns * 360;
  }
  return { size, phase };
}
