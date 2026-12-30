// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Values that are turned while the circuit is simulated: what each part can be turned to, and what the simulator is told.
// (No imports that run: the tests load this as it is.)

import type { Circuit } from "@sharedcopper/plugin/design";

type Item = Circuit["items"][number];
type Tuner = NonNullable<Item["tuner"]>;

/** Which values the parts come in. */
export type Series = "any" | "E12" | "E24" | "E96";

export interface Tuned {
  reference: string;
  tuner: Tuner;
  value: number;
  from: number;
  to: number;
  log: boolean;
}

const E24 = [1, 1.1, 1.2, 1.3, 1.5, 1.6, 1.8, 2, 2.2, 2.4, 2.7, 3, 3.3, 3.6, 3.9, 4.3, 4.7, 5.1, 5.6, 6.2, 6.8, 7.5, 8.2, 9.1];
const DECADE: Record<Exclude<Series, "any">, number[]> = {
  E12: E24.filter((_, i) => i % 2 === 0),
  E24,
  E96: Array.from({ length: 96 }, (_, i) => Number((10 ** (i / 96)).toFixed(2))),
};
/** Parts that are sold in those values. */
const SOLD = /^[ΩFH]$/;

/** The values of @a series from @a from to @a to; undefined: there are no steps. */
export function steps(series: Series, t: Pick<Tuned, "from" | "to" | "log" | "tuner">): number[] | undefined {
  if (series === "any" || !t.log || !SOLD.test(t.tuner.unit)) return undefined;
  const all: number[] = [];
  for (let e = Math.floor(Math.log10(t.from)); e <= Math.ceil(Math.log10(t.to)); e++) {
    // (By way of its digits: 4.7 * 1e-7 isn't 4.7e-7)
    for (const v of DECADE[series]) all.push(Number(`${v}e${e}`));
  }
  const inside = all.filter((v) => v >= t.from * (1 - 1e-9) && v <= t.to * (1 + 1e-9));
  return inside.length ? inside : undefined;
}

/** The track around @a value: half of it to twice as much, or from nothing to twice as much where it can be 0. */
export function around(tuner: Tuner, value: number): Pick<Tuned, "from" | "to" | "log"> {
  if (tuner.range) return { from: tuner.range[0], to: tuner.range[1], log: false };
  if (SOLD.test(tuner.unit) && value > 0) return { from: value / 2, to: value * 2, log: true };
  if (!value) return { from: -1, to: 1, log: false };
  return { from: Math.min(0, value * 2), to: Math.max(0, value * 2), log: false };
}

/** (KiCad's 100 nF is 1.0000000000000001e-7) */
const clean = (tuner: Tuner): Tuner => ({ ...tuner, value: Number(tuner.value.toPrecision(12)) });

export function tuned(reference: string, of: Tuner): Tuned {
  const tuner = clean(of);
  return { reference, tuner, value: tuner.value, ...around(tuner, tuner.value) };
}

/** @a t was let go at @a value: where that is an end of its track (or beyond), the track goes on from there. */
export function left(t: Tuned, value: number) {
  const { range } = t.tuner;
  t.value = range ? Math.min(range[1], Math.max(range[0], value)) : value;
  const near = (t.to - t.from) * 0.002;
  if (!range && (t.value <= t.from + (t.from ? near : -near) || t.value >= t.to - near)) Object.assign(t, around(t.tuner, t.value));
}

/** @a t in a circuit that is another now, where the part has @a tuner; one that wasn't turned stays with the sheets. */
export function follow(t: Tuned, now: Tuner) {
  const { value } = t.tuner;
  const tuner = clean(now);
  const turned = t.value !== value;
  t.tuner = tuner;
  if (turned || tuner.value === value) return;
  t.value = tuner.value;
  if (t.value <= t.from || t.value >= t.to) Object.assign(t, around(tuner, t.value));
}

/** What the simulator is told before it runs. */
export const commands = (all: Tuned[]) => all.filter((t) => t.value !== t.tuner.value).map((t) => t.tuner.command + t.value);

const PREFIXES: [number, string][] = [[12, "T"], [9, "G"], [6, "M"], [3, "k"], [0, ""], [-3, "m"], [-6, "u"], [-9, "n"], [-12, "p"], [-15, "f"]];

/** @a v as KiCad's fields have it: "4.7k", "100n". */
export function written(v: number): string {
  if (!v) return "0";
  const r = Number(v.toPrecision(6));
  const [e, prefix] = PREFIXES.find(([p]) => Math.abs(r) >= Number(`1e${p}`)) ?? PREFIXES[PREFIXES.length - 1];
  return `${Number((r / Number(`1e${e}`)).toPrecision(6))}${prefix}`;
}
