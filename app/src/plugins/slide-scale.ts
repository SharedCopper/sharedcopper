// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Where a slider's values are on its track, and what its keys do.

import type { SliderView } from "../../../plugins/api/src/views";

type Scale = Pick<SliderView, "from" | "to" | "log" | "steps">;

/** Parts of the track that a key moves it by, where it has no steps; with steps, how many of them. */
const KEYS: Record<string, [part: number, steps: number]> = {
  ArrowRight: [0.01, 1],
  ArrowUp: [0.01, 1],
  ArrowLeft: [-0.01, 1],
  ArrowDown: [-0.01, 1],
  PageUp: [0.1, 5],
  PageDown: [-0.1, 5],
};
/** What is left of rounding, next to a value. */
const EPS = 1e-9;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** Where @a value is on the track, 0 to 1. */
export function placeOf(v: Scale, value: number): number {
  const at = v.log ? Math.log(value / v.from) / Math.log(v.to / v.from) : (value - v.from) / (v.to - v.from);
  return Number.isNaN(at) ? 0 : clamp01(at);
}

/** The value at @a place, of those that it can have there: with as many digits as the track can tell apart. */
export function valueAt(v: Scale, place: number): number {
  const at = clamp01(place);
  const raw = v.log ? v.from * (v.to / v.from) ** at : v.from + at * (v.to - v.from);
  const steps = v.steps?.filter((s) => s >= v.from * (1 - EPS) && s <= v.to * (1 + EPS));
  if (steps?.length) return steps.reduce((best, s) => (Math.abs(placeOf(v, s) - at) < Math.abs(placeOf(v, best) - at) ? s : best));
  const fine = v.log ? raw / 200 : (v.to - v.from) / 500;
  if (Math.abs(raw) < fine / 2) return 0;
  return Number(raw.toPrecision(Math.min(6, Math.max(1, Math.ceil(Math.log10(Math.abs(raw) / fine))))));
}

/** The value that @a key brings @a value to; null: the key does nothing here. */
export function keyed(v: Scale & { value: number }, key: string): number | null {
  if (key === "Home") return valueAt(v, 0);
  if (key === "End") return valueAt(v, 1);
  if (!Object.hasOwn(KEYS, key)) return null;
  const [part, count] = KEYS[key];
  if (v.steps?.length) {
    const on = v.steps.filter((s) => s >= v.from * (1 - EPS) && s <= v.to * (1 + EPS) && (part > 0 ? s > v.value + EPS * Math.abs(v.value) : s < v.value - EPS * Math.abs(v.value))).sort((a, b) => (part > 0 ? a - b : b - a));
    return on[Math.min(on.length, count) - 1] ?? v.value;
  }
  const at = placeOf(v, v.value);
  // (However small a step is, it is one, until the end)
  for (let n = 1; n <= 100; n++) {
    const value = valueAt(v, at + part * n);
    if (value !== v.value) return value;
  }
  return v.value;
}
