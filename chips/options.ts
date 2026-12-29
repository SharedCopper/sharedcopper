// SPDX-License-Identifier: AGPL-3.0-or-later
//
// From what a design needs of a chip to the choices it has: for each signal, every pin and function that would do, and
// what each takes up. The solver, the panel, and the router all work on this list and know nothing else about chips.

import { type Chip, type Fn, instanceOf, matcher, type Package, type Pattern, type Takes } from './format.ts';

/** Something on the board that needs pins of the chip: a flash chip on SPI, an LED on PWM, a button. */
export interface Use {
  name: string;
  /** One of the chip's kinds: "SPI". Without it every signal gives a pattern. */
  kind?: string;
  signals: Signal[];
  /** Only this instance: "SPI1" (a pattern). */
  on?: Pattern;
  /** For an instance it may share, what has to be the same: "20 kHz". Uses with other settings go elsewhere. */
  setting?: string;
}

export interface Signal {
  /** The kind's signal ("SCK"), or a pattern ("TIM#_CH1"). */
  signal: string;
  /** Tells signals apart where a use has the same one twice; the signal's own name otherwise. */
  name?: string;
  /** The pins it is on now. */
  at?: string[];
  /** The function it has now (the symbol's `alternate`), if known. */
  function?: string;
  /** It stays on the pins it has, with the function it has if that is known. */
  locked?: boolean;
  /** How many pins it needs, in a row (the chip's `rows`). */
  width?: number;
}

export interface Need {
  uses: Use[];
  /** Pins of the chip with a net that is in no use. */
  occupied?: string[];
  /** The chip's features the design has on: "Wi-Fi". */
  features?: string[];
}

export interface Option {
  pins: string[];
  function: string;
  takes: Takes;
  set?: string;
  /** Why not to pick this unless someone says so. */
  avoid?: string;
}

/** One signal and its choices. */
export interface Choice {
  id: string;
  at: string[];
  options: Option[];
  /** What some of the chip's pins or functions are not offered for. */
  notes: string[];
}

export const agrees = (a: Takes, b: Takes): boolean => Object.entries(a).every(([k, v]) => !(k in b) || b[k] === v);

const repeated = (names: string[]) => names.find((n, i) => names.indexOf(n) !== i);

export function choices(chip: Chip, pkg: Package, need: Need): Choice[] {
  const pinOf = new Map<string, string>();
  for (const [pin, pads] of Object.entries(pkg.pins)) for (const pad of pads.split(' ')) pinOf.set(pad, pin);
  const occupied = new Set(need.occupied);
  const always: Takes = {};
  for (const f of need.features ?? []) {
    const takes = chip.features?.[f];
    if (!takes) throw new Error(`${chip.name} has no "${f}"`);
    Object.assign(always, takes);
  }
  const shared = Object.entries(chip.shared ?? {}).map(([p, setting]) => ({ is: matcher(p), setting }));
  const rows = Object.entries(chip.rows ?? {}).map(([p, pads]) => ({ is: matcher(p), pads }));
  const twice = repeated(need.uses.map(u => u.name));
  if (twice !== undefined) throw new Error(`Two uses are called "${twice}"`);

  const takesOf = (use: Use, id: string, fn: Fn): Takes => {
    const own = instanceOf(fn.name);
    const takes: Takes = { ...fn.takes };
    if (own === 'GPIO') return takes; // not a peripheral: any number of pins, each for itself
    const instance = chip.same?.[own] ?? own;
    const share = shared.find(s => s.is(own));
    if (!share) takes[instance] = use.name;
    else {
      takes[fn.name] = id;
      if (share.setting) takes[instance] = use.setting ?? use.kind ?? '';
    }
    if (use.signals.length > 1) takes[`${use.name} is on`] = own;
    return takes;
  };

  const choicesOf = (use: Use): Choice[] => {
    const kind = use.kind === undefined ? undefined : chip.kinds[use.kind];
    if (use.kind !== undefined && !kind) throw new Error(`${use.name}: ${chip.name} has no ${use.kind}`);
    const instanceOk = use.on ? matcher(use.on) : () => true;
    const ids = use.signals.map(s => `${use.name}.${s.name ?? s.signal}`);
    const same = repeated(ids);
    if (same !== undefined) throw new Error(`Two signals are called "${same}"`);

    return use.signals.map((signal, i): Choice => {
      const id = ids[i];
      const isIt = matcher(kind?.[signal.signal] ?? signal.signal);
      const at = signal.at ?? [];
      if (signal.locked && !at.length) throw new Error(`${id} is locked but has no pin`);
      const width = signal.width ?? Math.max(at.length, 1);
      const notes = new Set<string>();
      const options: Option[] = [];

      for (const [pad, { functions }] of Object.entries(chip.pads))
        for (const fn of functions) {
          if (!isIt(fn.name) || !instanceOk(instanceOf(fn.name))) continue;
          let pads = [pad];
          if (width > 1) {
            const row = rows.find(r => r.is(fn.name))?.pads ?? [];
            const first = row.indexOf(pad);
            pads = first < 0 ? [] : row.slice(first, first + width);
          }
          const fns = pads.map(p => chip.pads[p].functions.find(f => f.name === fn.name));
          if (fns.length < width || fns.includes(undefined)) continue;
          const inside = pads.find(p => pkg.taken?.[p]);
          if (inside) {
            notes.add(`${inside} is not free: ${pkg.taken![inside]}`);
            continue;
          }
          if (!pads.every(p => pinOf.has(p))) continue; // not brought out in this package
          const pins = pads.map(p => pinOf.get(p)!);
          if (pins.some(p => occupied.has(p))) continue;
          if (signal.locked && (pins.join() !== at.join() || (signal.function ?? fn.name) !== fn.name)) continue;
          const takes = takesOf(use, id, fn);
          const gone = Object.keys(always).find(k => k in takes && takes[k] !== always[k]);
          if (gone) {
            notes.add(`${gone} is not free: ${always[gone]} uses it`);
            continue;
          }
          const avoid = pads.map((p, n) => fns[n]!.avoid ?? chip.pads[p].avoid).find(Boolean);
          options.push({ pins, function: fn.name, takes, ...(fn.set && { set: fn.set }), ...(avoid && { avoid }) });
        }
      return { id, at, options, notes: [...notes] };
    });
  };
  return need.uses.flatMap(choicesOf);
}

/** Two choices that can't both be made, and why. */
export interface Clash {
  between: [string, string];
  why: string;
}

/** What is wrong with a set of picks: the pins as they are now, or a plan someone made by hand. */
export function clashes(picks: { id: string; option: Option }[]): Clash[] {
  const out: Clash[] = [];
  picks.forEach((a, i) => {
    for (const b of picks.slice(i + 1)) {
      const pin = a.option.pins.find(p => b.option.pins.includes(p));
      if (pin !== undefined) out.push({ between: [a.id, b.id], why: `both are on pin ${pin}` });
      const [one, two] = [a.option.takes, b.option.takes];
      for (const k of Object.keys(one))
        if (k in two && one[k] !== two[k]) out.push({ between: [a.id, b.id], why: `${k}: ${one[k]} or ${two[k]}, not both` });
    }
  });
  return out;
}

/**
 * The router's "pins" constraint for one part. A pin to avoid is offered only where the design already has it, so the
 * router never moves something onto one by itself.
 */
export function routerPins(part: string, list: Choice[]) {
  return {
    part,
    uses: list.map(({ id, at, options }) => {
      if (!at.length) throw new Error(`${id} has no pin yet: the router needs one to start from`);
      return {
        at,
        options: options
          .filter(o => !o.avoid || o.pins.join() === at.join())
          .map(o => ({ pins: o.pins, function: o.function, takes: o.takes })),
      };
    }),
  };
}
