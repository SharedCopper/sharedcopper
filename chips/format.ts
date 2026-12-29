// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a chip module says (chips/README.md): which function each pad can have, and which of those get in each other's
// way. A module knows nothing of any design, so it runs once, and what it gives is plain data (JSON) to keep. Which pins
// a design gets is options.ts and solve.ts, the same for every chip.

/**
 * What a choice takes up: a thing, and who or what has it. Two choices that name the same thing with the same value
 * share it; with different values they can't both be made. {"EXTI3": "button"} and {"EXTI3": "sensor"} clash.
 */
export type Takes = Record<string, string>;

export interface Fn {
  /** The maker's name, instance first: SPI1_SCK. KiCad's name for it where KiCad has one (a pin's `alternate`). */
  name: string;
  /** What the firmware sets for it: "AF5". */
  set?: string;
  /** What it takes up besides its own instance. */
  takes?: Takes;
  /** Why not to use this pad for it unless someone says so; "" if the pad's own reason doesn't count here. */
  avoid?: string;
  /** It is there only with this lasting setting (Chip.config): a reset pin made a GPIO. */
  config?: string;
}

export type Level = 'low' | 'high';

/** A pad from reset until the firmware runs. After that it is as free as any other. */
export interface Startup {
  /** What the pad does by itself then; left out, it floats. "driven": the chip sends something. */
  idle?: 'pulled up' | 'pulled down' | 'driven';
  /** For a pad that is read at reset: what happens when it is low, or high. A level left out is the usual start. */
  low?: string;
  high?: string;
  /** The level it must have then, or the chip doesn't start as it should. Left out: it starts either way. */
  needs?: Level;
  /** The lasting setting (Chip.config) with which the pad isn't read. */
  unless?: string;
}

export interface Pad {
  functions: Fn[];
  /** Why not to use this pad unless someone says so: "Used to load firmware." */
  avoid?: string;
  startup?: Startup;
}

export interface Package {
  name: string;
  /** Part numbers and KiCad symbols that are this package; `*` is anything. The longest match wins. */
  parts: string[];
  /** Pin number -> pad. Several pads (spaces between) where the package joins them. Power pins are left out. */
  pins: Record<string, string>;
  /** Pads that something inside the package uses, and what: { GPIO16: "the module's PSRAM" }. */
  taken?: Record<string, string>;
}

/**
 * A pattern names functions: `#` is any number, a space is "or". "SPI#_SCK" is SPI1_SCK, SPI2_SCK, ...
 * The part of a function's name before its first `_` is its instance: SPI1.
 */
export type Pattern = string;

export interface Chip {
  name: string;
  maker: string;
  /** What the module was checked against. */
  sources: { title: string; revision: string; url: string }[];
  packages: Package[];
  pads: Record<string, Pad>;
  /**
   * What a design can ask for, in words that are the same for every chip, and this chip's functions for each signal:
   * { SPI: { SCK: "SPI#_SCK", CS: "SPI#_NSS" } }. All signals of one use sit on one instance.
   */
  kinds: Record<string, Record<string, Pattern>>;
  /**
   * An instance belongs to one use. The ones here are for several uses at once, a function for each; the value is what
   * must then be the same for all of them ("frequency"), or "" for nothing.
   */
  shared?: Record<Pattern, string>;
  /** Instances that are the same hardware under two names: { I2S2: "SPI2" }. */
  same?: Record<string, string>;
  /** Pads in the order a function counts them, for a use that needs several in a row. */
  rows?: Record<Pattern, string[]>;
  /** Things without a pin that take something up: { "Wi-Fi": { ADC2: "Wi-Fi" } }. */
  features?: Record<string, Takes>;
  /** What can be written into the chip itself and stays there (option bytes, fuses), by name, and how. */
  config?: Record<string, { how: string; /** It can never be undone. */ permanent?: true }>;
}

export function matcher(pattern: Pattern): (name: string) => boolean {
  const alternatives = pattern
    .trim()
    .split(/\s+/)
    .map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/#/g, '\\d+'));
  const re = new RegExp(`^(?:${alternatives.join('|')})$`);
  return name => re.test(name);
}

export const instanceOf = (fn: string): string => fn.split('_', 1)[0];

/** The package a part number or KiCad symbol is, or undefined. */
export function packageOf(chip: Chip, part: string): Package | undefined {
  let best: { pkg: Package; literal: number } | undefined;
  for (const pkg of chip.packages)
    for (const p of pkg.parts) {
      const re = new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');
      const literal = p.replaceAll('*', '').length;
      if (re.test(part) && literal > (best?.literal ?? -1)) best = { pkg, literal };
    }
  return best?.pkg;
}

/** What is wrong with a module, for its author; [] if nothing is. */
export function problems(chip: Chip): string[] {
  const out: string[] = [];
  const names = new Set<string>();
  for (const [pad, { functions, startup }] of Object.entries(chip.pads)) {
    const here = new Set<string>();
    if (startup?.needs) {
      if (startup[startup.needs]) out.push(`${pad}: the level it needs at reset is the usual one, so it has no text`);
      if (!startup[startup.needs === 'low' ? 'high' : 'low']) out.push(`${pad}: say what the wrong level does`);
    }
    for (const c of [startup?.unless, ...functions.map(f => f.config)])
      if (c !== undefined && !chip.config?.[c]) out.push(`${pad}: no config "${c}"`);
    for (const f of functions) {
      if (!/^[A-Za-z0-9]+(_[A-Za-z0-9_+-]+)?$/.test(f.name)) out.push(`${pad}: "${f.name}" is not a function name`);
      if (here.has(f.name)) out.push(`${pad}: ${f.name} is there twice`);
      here.add(f.name);
      names.add(f.name);
    }
  }
  for (const pkg of chip.packages) {
    for (const [pin, pads] of Object.entries(pkg.pins))
      for (const pad of pads.split(' ')) if (!chip.pads[pad]) out.push(`${pkg.name} pin ${pin}: no pad "${pad}"`);
    for (const pad of Object.keys(pkg.taken ?? {})) if (!chip.pads[pad]) out.push(`${pkg.name}: no pad "${pad}"`);
  }
  const all = [...names];
  const instances = [...new Set(all.map(instanceOf))];
  for (const [kind, signals] of Object.entries(chip.kinds))
    for (const [signal, pattern] of Object.entries(signals))
      for (const p of pattern.split(/\s+/)) if (!all.some(matcher(p))) out.push(`${kind} ${signal}: nothing is a "${p}"`);
  for (const p of Object.keys(chip.shared ?? {})) if (!instances.some(matcher(p))) out.push(`shared: nothing is a "${p}"`);
  for (const i of Object.keys(chip.same ?? {})) if (!instances.includes(i)) out.push(`same: nothing is a "${i}"`);
  for (const [p, pads] of Object.entries(chip.rows ?? {})) {
    if (!all.some(matcher(p))) out.push(`rows: nothing is a "${p}"`);
    for (const pad of pads) if (!chip.pads[pad]) out.push(`rows ${p}: no pad "${pad}"`);
  }
  return out;
}
