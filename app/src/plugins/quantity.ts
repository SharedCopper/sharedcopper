// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Numbers with units, as a person types and reads them: "0.2", "10 mil", "4k7", "1.6e-8"; 0.0021 V as 2.1 mV.

import type { Unit } from "../../../plugins/api/src/views";

const PREFIX: Record<string, number> = { f: 1e-15, p: 1e-12, n: 1e-9, u: 1e-6, "\u00b5": 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, G: 1e9, T: 1e12 };
const SHOWN: [number, string][] = [
  [1e12, "T"],
  [1e9, "G"],
  [1e6, "M"],
  [1e3, "k"],
  [1, ""],
  [1e-3, "m"],
  [1e-6, "\u00b5"],
  [1e-9, "n"],
  [1e-12, "p"],
  [1e-15, "f"],
];
/** Ways to write a unit that aren't its label (all in lower case). */
const ALSO: Record<string, string> = { ohm: "ω", ohms: "ω", r: "ω", um: "\u00b5m", mils: "mil", '"': "in", inch: "in", deg: "°", degc: "°c", c: "°c" };
/** @a s with one letter for micro (there are two), and one for ohm. */
const letters = (s: string) => s.trim().replaceAll("\u03bc", "\u00b5").replaceAll("\u2126", "\u03a9");
const plain = (unit: string) => ALSO[letters(unit).toLowerCase()] ?? letters(unit).toLowerCase();

/**
 * What @a text is, in the plugin's own unit: in @a unit when it names none. A prefix alone counts from the unit of scale 1
 * ("10k" is 10 kΩ, whichever resistance unit is shown). undefined: it isn't a number.
 */
export function parseQuantity(text: string, units: Unit[] = [], unit?: string): number | undefined {
  const t = letters(text).replaceAll("\u00a0", " ");
  // "4k7", "2M2", "1R5": the letter is the decimal point
  const inside = /^([-+]?\d+)([a-zA-Z\u00b5])(\d+)$/.exec(t);
  if (inside && (Object.hasOwn(PREFIX, inside[2]) || /^r$/i.test(inside[2]))) return Number(`${inside[1]}.${inside[3]}`) * (PREFIX[inside[2]] ?? 1);
  const m = /^([-+]?(?:\d+[.,]?\d*|[.,]\d+)(?:e[-+]?\d+)?)\s*(.*)$/i.exec(t);
  if (!m) return undefined;
  const value = Number(m[1].replace(",", "."));
  if (!Number.isFinite(value)) return undefined;
  const name = m[2];
  if (!name) return value * (units.find((u) => u.label === unit)?.scale ?? units[0]?.scale ?? 1);
  // (Its letters as they are first: mΩ and MΩ differ in nothing else)
  const same = units.find((u) => letters(u.label) === name) ?? units.find((u) => plain(u.label) === plain(name));
  if (same) return value * same.scale;
  if (Object.hasOwn(PREFIX, name)) return value * PREFIX[name];
  const base = units.find((u) => u.scale === 1);
  if (base && Object.hasOwn(PREFIX, name[0]) && plain(name.slice(1)) === plain(base.label)) return value * PREFIX[name[0]];
  return undefined;
}

/** @a v with at most @a digits significant digits, and no more zeros than it needs. */
export function significant(v: number, digits: number): string {
  if (v === 0) return "0";
  const r = Number(v.toPrecision(Math.min(17, Math.max(1, Math.round(digits)))));
  const size = Math.abs(r);
  return size >= 1e-4 && size < 1e10 ? r.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 20 }) : r.toExponential().replace("e+", "e");
}

/** @a v to read: its number and its unit; @a si: with the prefix that suits it. */
export function show(v: number, unit = "", si = false, digits = 4): { number: string; unit: string } {
  if (!si || v === 0) return { number: significant(v, digits), unit };
  // (Rounded first: 999.96 is 1 k)
  const size = Math.abs(Number(significant(v, digits)));
  const [scale, prefix] = SHOWN.find(([s]) => size >= s) ?? SHOWN[SHOWN.length - 1];
  return { number: significant(v / scale, digits), unit: prefix + unit };
}
