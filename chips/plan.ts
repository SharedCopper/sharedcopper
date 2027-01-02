// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A plan for one chip of a design while someone works on it: the uses, where their signals are on the schematic and
// where they go, what is wrong, and what applying it changes. The panel shows this and the core applies it; nothing
// here knows either.

import { type PinField, type PlannedSignal, type PlannedUse, plainText, readField, writeField } from './field.ts';
import { type Chip, CUSTOM, hasKind, instanceOf, matcher, type Package } from './format.ts';
import { type Choice, choices, clashes, type Option, type RouterUse, routerUses } from './options.ts';
import { solve } from './solve.ts';

/** A pin of the chip's symbol. */
export interface SymbolPin {
  number: string;
  /** The function it has by KiCad's alternate, or "". */
  alt: string;
  alternates: string[];
  /** The net on it, or "" if nothing is connected. */
  net: string;
  /** The symbol's unit it is on, where it has several. */
  unit?: number;
}

export interface DraftSignal extends PlannedSignal {
  /** `at` and `function` are where it is on the schematic. This is the pin chosen by hand in the plan. */
  to?: { pins: string[]; function?: string };
  /** `at` was found by the names of nets, and isn't in the symbol's plan yet. */
  found?: true;
}

export interface DraftUse extends PlannedUse {
  signals: DraftSignal[];
}

export interface Draft {
  uses: DraftUse[];
  /** The chip's features and settings that are on, by name. */
  chip: string[];
}

/** A chip as the plan sees it. */
export interface Subject {
  chip: Chip;
  pkg: Package;
  pins: SymbolPin[];
  /** How many of the package's pins are not on the schematic: those of units nobody placed. */
  missing?: number;
}

/** A chip with the pins of its symbol. The package has only those, so nothing is planned on a pin that isn't there. */
export function subjectOf({ chip, pkg }: { chip: Chip; pkg: Package }, pins: SymbolPin[]): Subject {
  const on = new Set(pins.map(p => p.number));
  const there = Object.entries(pkg.pins).filter(([pin]) => on.has(pin));
  const missing = Object.keys(pkg.pins).length - there.length;
  return missing ? { chip, pkg: { ...pkg, pins: Object.fromEntries(there) }, pins, missing } : { chip, pkg, pins };
}

export const idOf = (use: DraftUse, signal: DraftSignal): string => `${use.name}.${signal.signal}`;

/** The signals a new use has; the kind's others can be added. */
const USUAL: Record<string, string[]> = {
  SPI: ['SCK', 'MOSI', 'MISO'],
  UART: ['TX', 'RX'],
  I2C: ['SDA', 'SCL'],
  'Motor PWM': ['UH', 'UL', 'VH', 'VL', 'WH', 'WL'],
  Encoder: ['A', 'B'],
  SWD: ['SWDIO', 'SWCLK'],
  USB: ['DP', 'DM'],
  I2S: ['SCK', 'WS', 'SD', 'SDO'],
  'Low-power UART': ['TX', 'RX'],
  Flash: ['CLK', 'CS', 'D0', 'D1', 'D2', 'D3'],
  Camera: ['XCLK', 'PCLK', 'VSYNC', 'HREF', 'D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7'],
  'Parallel LCD': ['WR', 'DC', 'CS', 'D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7'],
};
/** Kinds whose signals are each a choice, not parts of one thing. */
const ONE_OF = new Set(['GPIO', 'Clock', 'Pulses', 'DAC', 'ADC', 'PWM', 'Counter', 'Touch', 'PIO']);

export function newUse(chip: Chip, draft: Draft, kind: string, signal?: string): DraftUse {
  if (kind === CUSTOM) return { name: freeName(draft, 'custom'), kind, signals: [{ signal: signal ?? FIRST }] };
  const all = Object.keys(chip.kinds[kind]);
  const usual = (USUAL[kind] ?? all).filter(s => all.includes(s));
  const signals = signal ? [signal] : ONE_OF.has(kind) ? all.slice(0, 1) : usual;
  return { name: freeName(draft, kind.toLowerCase()), kind, signals: signals.map(s => ({ signal: s })) };
}

/** What a custom use's signal is called until it has a name. */
const FIRST = 'IO1';

/** A name for a signal of a custom use that no other of its signals has, like @a wanted. (A name has no spaces.) */
export function freeSignal(signals: DraftSignal[], wanted = FIRST): string {
  const base = plainText(wanted).replace(/[ .]/g, '_') || FIRST;
  const taken = new Set(signals.map(s => s.signal));
  if (!taken.has(base)) return base;
  const [, stem, number] = /^(.*?)(\d*)$/.exec(base)!;
  let n = Number(number || 1) + 1;
  while (taken.has(`${stem}${n}`)) n++;
  return `${stem}${n}`;
}

/** A name no other use has, like @a wanted. */
export function freeName(draft: Draft, wanted: string, self?: DraftUse): string {
  const base = plainText(wanted) || 'use';
  const taken = new Set(['chip', ...draft.uses.filter(u => u !== self).map(u => u.name)]);
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}${n}`;
  return name;
}

/** The functions of a pin: its pads' (a package may join several). */
export function functionsOf({ chip, pkg }: Subject, pin: string) {
  return (pkg.pins[pin]?.split(' ') ?? []).filter(p => !pkg.taken?.[p]).flatMap(p => chip.pads[p].functions);
}

const isSignal = (chip: Chip, kind: string, signal: string): ((fn: string) => boolean) =>
  kind === CUSTOM ? () => true : matcher(chip.kinds[kind]?.[signal] ?? signal);

/**
 * A function as KiCad's symbols may spell it: with the pad it is from, where a pin joins several ("I2C2_SCL (PA9)"), and
 * by ST's older names (JTRST, ETH_TXD0, RCC_MCO2).
 */
const spelling = (name: string) =>
  name.replace(/ \(\w+\)$/, '').replace(/_NJTRST$/, '_JTRST').replace(/^ETH_R?MII_/, 'ETH_').replace(/_MCO_(\d)$/, '_MCO$1');

/** The alternate of a symbol's pin that is the function, or undefined. The one it has now, if that is. */
function alternateOf(pin: SymbolPin, fn: string): string | undefined {
  const names = [pin.alt, ...pin.alternates].filter(Boolean);
  return names.find(a => a === fn) ?? names.find(a => spelling(a) === spelling(fn));
}

/** The functions that the alternate a symbol's pin has can be, the one with just that name first. */
function saidBy(subject: Subject, pin: SymbolPin): string[] {
  if (!pin.alt) return [];
  const names = functionsOf(subject, pin.number).map(f => f.name).filter(n => spelling(n) === spelling(pin.alt));
  return names.sort((a, b) => Number(b === pin.alt) - Number(a === pin.alt));
}

/** The plan that is on the symbol: its field, with the functions KiCad's alternates say. */
export function readDraft(subject: Subject, text: string): { draft: Draft; errors: string[] } {
  const { errors, ...field } = readField(text);
  const { chip, pkg } = subject;
  const pinOf = new Map(subject.pins.map(p => [p.number, p]));
  const uses: DraftUse[] = [];
  for (const u of field.uses) {
    if (!hasKind(chip, u.kind)) {
      errors.push(`${chip.name} has no ${u.kind} (${u.name})`);
      continue;
    }
    const signals = u.signals.filter(s => {
      const missing = s.at!.find(p => !Object.hasOwn(pkg.pins, p) || !pinOf.has(p));
      if (u.kind !== CUSTOM && !Object.hasOwn(chip.kinds[u.kind], s.signal)) errors.push(`${u.kind} has no ${s.signal} (${u.name})`);
      else if (missing) errors.push(`there is no pin ${missing} for ${u.name}.${s.signal}`);
      else return true;
      return false;
    });
    for (const s of signals) {
      const said = saidBy(subject, pinOf.get(s.at![0])!).filter(isSignal(chip, u.kind, s.signal));
      if (said.length) s.function = said.find(fn => fn === s.function) ?? said[0];
      else if (!s.function && isSignal(chip, u.kind, s.signal)('GPIO')) s.function = 'GPIO';
    }
    if (signals.length) uses.push({ ...u, signals });
  }
  const on = field.chip.filter(name => {
    const known = Object.hasOwn(chip.features ?? {}, name) || Object.hasOwn(chip.config ?? {}, name);
    if (!known) errors.push(`${chip.name} has no "${name}"`);
    return known;
  });
  return { draft: { uses, chip: on }, errors };
}

/**
 * Give a pin a function: to a use that has the instance and lacks the signal, or to a new one. What the pin was used for
 * is dropped. Where a function serves several kinds (a timer channel), the simplest is taken. A custom use takes any: a
 * new one, or the one named @a into.
 */
export function assign(subject: Subject, draft: Draft, pin: string, fn: string, kind?: string, into?: string): Draft {
  const { chip } = subject;
  const out = release(draft, pin);
  if (kind === CUSTOM) {
    const spot = { at: [pin], function: fn };
    const use = draft.uses.find(u => u.name === into && u.kind === CUSTOM);
    if (!use) {
      const fresh = newUse(chip, out, CUSTOM);
      return { ...out, uses: [...out.uses, { ...fresh, signals: [{ ...fresh.signals[0], ...spot }] }] };
    }
    // (A signal of it that is on the pin stays, with the new function)
    const has = use.signals.find(s => (s.to?.pins ?? s.at ?? []).includes(pin));
    const signals = has
      ? use.signals.map(s => (s === has ? withFunction(s, pin, fn) : s))
      : [...use.signals, { signal: freeSignal(use.signals), ...spot }];
    return { ...out, uses: (has ? draft : out).uses.map(u => (u.name === use.name ? { ...u, signals } : u)) };
  }
  const fits = Object.entries(chip.kinds)
    .filter(([k]) => !kind || k === kind)
    .flatMap(([k, signals]) =>
      Object.keys(signals)
        .filter(s => isSignal(chip, k, s)(fn))
        .map(s => ({ kind: k, signal: s, size: Object.keys(signals).length })),
    )
    .sort((a, b) => a.size - b.size);
  if (!fits.length) return out;
  const spot: DraftSignal = { signal: '', at: [pin], function: fn };
  const instance = instanceOf(fn);
  for (const f of fits) {
    if (ONE_OF.has(f.kind)) continue;
    const use = out.uses.find(
      u =>
        u.kind === f.kind &&
        !u.signals.some(s => s.signal === f.signal && (s.at || s.to)) &&
        u.signals.some(s => instanceOf(s.to?.function ?? s.function ?? '') === instance),
    );
    if (!use) continue;
    const signals = [...use.signals.filter(s => s.signal !== f.signal), { ...spot, signal: f.signal }];
    return { ...out, uses: out.uses.map(u => (u === use ? { ...u, signals } : u)) };
  }
  const use = newUse(chip, out, fits[0].kind, fits[0].signal);
  const name = freeName(out, ONE_OF.has(use.kind) ? use.name : instance.toLowerCase());
  return { ...out, uses: [...out.uses, { ...use, name, signals: [{ ...spot, signal: fits[0].signal }] }] };
}

/** A custom use's signal with another function of the pin it is on, where it then stays. */
export function withFunction(s: DraftSignal, pin: string, fn: string): DraftSignal {
  const { to: _to, found: _found, ...rest } = s;
  const next = { ...rest, function: fn };
  return s.at?.join() === pin ? next : { ...next, to: { pins: [pin], function: fn } };
}

/** The pin is used for nothing. */
export function release(draft: Draft, pin: string): Draft {
  const uses = draft.uses
    .map(u => ({ ...u, signals: u.signals.filter(s => !(s.to?.pins ?? s.at ?? []).includes(pin)) }))
    .filter(u => u.signals.length);
  return { ...draft, uses };
}

/** The uses that KiCad's alternates on the pins already say. */
export function fromAlternates(subject: Subject): Draft {
  let draft: Draft = { uses: [], chip: [] };
  for (const pin of subject.pins) {
    const said = saidBy(subject, pin);
    const serves = (fn: string) => Object.entries(subject.chip.kinds).some(([k, signals]) => Object.keys(signals).some(s => isSignal(subject.chip, k, s)(fn)));
    const fn = said.find(serves);
    if (fn) draft = assign(subject, draft, pin.number, fn);
  }
  return draft;
}

/** Other words for a signal in the names of nets. */
const WORDS: Record<string, string[]> = {
  SCK: ['SCK', 'SCLK', 'CLK', 'BCK', 'BCLK'],
  MOSI: ['MOSI', 'COPI', 'SDI', 'DIN'],
  MISO: ['MISO', 'CIPO', 'SDO', 'DOUT'],
  CS: ['CS', 'NCS', 'CSN', 'NSS', 'SS'],
  TX: ['TX', 'TXD'],
  RX: ['RX', 'RXD'],
  WS: ['WS', 'LRCK', 'LRCLK'],
  DP: ['DP', 'D+'],
  DM: ['DM', 'DN', 'D-'],
};
const wordsOf = (net: string): string[] => {
  const words = net.split('/').at(-1)!.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean); // without its sheets
  const sign = /[+-]$/.exec(net)?.[0]; // USB_D+
  return sign && words.length ? [...words, words.at(-1)! + sign] : words;
};

/**
 * Where a use's signals already are on the schematic, by the names of the nets: FLASH_SCK for the SCK of "flash", or the
 * only SCK there is. Together on one peripheral, or none. Signals without such a net stay without a place, as long as the
 * others are enough to go by: two of them, or the name of the use.
 */
export function findOnSheet(subject: Subject, draft: Draft, use: DraftUse): DraftUse {
  const used = new Set(draft.uses.flatMap(u => u.signals.flatMap(s => s.to?.pins ?? s.at ?? [])));
  const free = subject.pins.filter(p => p.net && !used.has(p.number));
  const name = wordsOf(use.name);
  if (use.kind === CUSTOM) return findCustom(subject, free, name, use);
  const open = use.signals.filter(s => !s.at && !s.to);
  if (!open.length) return use;
  const candidates = open.map(s => {
    const words = WORDS[s.signal] ?? [s.signal.toUpperCase()];
    const named = free.filter(p => name.every(w => wordsOf(p.net).includes(w)));
    if (ONE_OF.has(use.kind)) return named;
    const right = free.filter(p => words.some(w => wordsOf(p.net).includes(w)));
    const both = named.filter(p => right.includes(p));
    return both.length ? both : right.length === 1 ? right : [];
  });
  const sure = candidates.some(c => c.length && (ONE_OF.has(use.kind) || open.length === 1 || c.some(p => name.every(w => wordsOf(p.net).includes(w)))));
  if (!sure && candidates.filter(c => c.length).length < 2) return use;
  const { chip, pkg } = subject;
  // (a signal with no net of its own can't be on one that is something else's)
  const list = choices(chip, pkg, { uses: [{ ...use, signals: use.signals.map(toSignal) }], ...switches(chip, draft) });
  const nets = new Set(subject.pins.filter(p => p.net).map(p => p.number));
  open.forEach((s, i) => {
    const c = list[use.signals.indexOf(s)];
    if (!candidates[i].length) {
      c.options = c.options.filter(o => !o.pins.some(p => nets.has(p)));
      return;
    }
    c.options = c.options.filter(o => o.pins.length === 1 && candidates[i].some(p => p.number === o.pins[0]));
  });
  const found = solve(list);
  if (!found.ok) return use;
  const signals = use.signals.map((s, i) =>
    candidates[open.indexOf(s)]?.length
      ? { ...s, at: found.picks[i].option.pins, function: found.picks[i].option.function, found: true as const }
      : s,
  );
  return { ...use, signals };
}

/**
 * A custom use's signals by the names of the nets: KEYPAD_ROW1 is ROW1 of "keypad". One that has no signals of its own
 * yet gets all there are.
 */
function findCustom(subject: Subject, free: SymbolPin[], name: string[], use: DraftUse): DraftUse {
  const nets = new Map<string, DraftSignal>();
  for (const p of free) {
    const words = wordsOf(p.net.replace(/[+-]$/, ''));
    if (!name.length || words.length <= name.length || !name.every((w, i) => words[i] === w)) continue;
    const signal = words.slice(name.length).join('_') + (/[+-]$/.exec(p.net)?.[0] ?? '');
    const fns = functionsOf(subject, p.number).map(f => f.name);
    const fn = saidBy(subject, p)[0] ?? fns.find(f => f === 'GPIO') ?? fns[0];
    if (fn && !nets.has(signal)) nets.set(signal, { signal, at: [p.number], function: fn, found: true });
  }
  const blank = use.signals.length === 1 && use.signals[0].signal === FIRST && !use.signals[0].at && !use.signals[0].to;
  if (blank && nets.size) return { ...use, signals: [...nets.values()] };
  const has = new Set(use.signals.flatMap(s => s.to?.pins ?? s.at ?? []));
  const signals = use.signals.map(s => {
    const net = nets.get(s.signal.toUpperCase());
    return net && !s.at && !s.to && !has.has(net.at![0]) ? { ...s, ...net, signal: s.signal } : s;
  });
  return { ...use, signals };
}

/** A signal as the solver takes it: fixed where it was put by hand, or where it is and may not move. */
function toSignal({ to, moves, found: _found, ...s }: DraftSignal): PlannedSignal {
  if (to) return { ...s, at: to.pins, function: to.function, locked: true };
  return s.at ? { ...s, locked: !moves } : s;
}

const switches = (chip: Chip, draft: Draft) => ({
  features: draft.chip.filter(n => n in (chip.features ?? {})),
  config: draft.chip.filter(n => n in (chip.config ?? {})),
});

/**
 * A net that is on the schematic can only go to another pin of its unit of the symbol, because that is where its wires are.
 * Takes the other pins from the choices, and returns the signals that had some.
 */
function keepUnits({ pins }: Subject, draft: Draft, list: Choice[]): Set<string> {
  const pinOf = new Map(pins.map(p => [p.number, p]));
  const signals = draft.uses.flatMap(u => u.signals);
  const kept = new Set<string>();
  list.forEach((c, i) => {
    const from = signals[i].at?.map(p => pinOf.get(p));
    const options = c.options.filter(o => o.pins.every((p, n) => !from?.[n]?.net || from[n].unit === pinOf.get(p)?.unit));
    if (options.length === c.options.length) return;
    c.options = options;
    kept.add(c.id);
  });
  return kept;
}

export interface Live {
  /** For each signal, where it goes; nothing where the plan doesn't fit. */
  picks: Map<string, Option>;
  choices: Map<string, Choice>;
  /** The signals that can't all be placed. */
  clash: string[];
  /** Why, in sentences. */
  reasons: string[];
}

/** Work the plan out. @a last: the plan before, to keep what has no place on the schematic yet where it was. */
export function work(subject: Subject, draft: Draft, last?: Live): Live {
  const { chip, pkg, pins } = subject;
  const mine = new Set(draft.uses.flatMap(u => u.signals.flatMap(s => s.at ?? [])));
  const uses = draft.uses.map(u => ({
    ...u,
    signals: u.signals.map(s => {
      const out = toSignal(s);
      const before = out.at ? undefined : last?.picks.get(idOf(u, s))?.pins;
      return before?.length === (s.width ?? 1) ? { ...out, at: before } : out;
    }),
  }));
  const list = choices(chip, pkg, {
    uses,
    occupied: pins.filter(p => p.net && !mine.has(p.number)).map(p => p.number),
    ...switches(chip, draft),
  });
  const kept = keepUnits(subject, draft, list);
  const byId = new Map(list.map(c => [c.id, c]));
  const s = solve(list);
  if (s.ok) return { picks: new Map(s.picks.map(p => [p.id, p.option])), choices: byId, clash: [], reasons: [] };
  if ('gaveUp' in s)
    return { picks: new Map(), choices: byId, clash: [], reasons: ['There are too many combinations to search. Choose pins for some of the signals first.'] };

  const signals = uses.flatMap(u => u.signals.map(signal => ({ id: idOf(u, signal), signal })));
  const reasons: string[] = [];
  const said = new Set<string>();
  for (const { id, signal } of signals) {
    const c = byId.get(id)!;
    if (!s.clash.includes(id) || c.options.length) continue;
    c.notes.forEach(n => said.add(n));
    const at = signal.locked && signal.at![0];
    if (at) reasons.push(`Pin ${at} (${pkg.pins[at]}) can't be used for ${id}. ${c.notes.join(' ')}`.trim());
    else reasons.push(`No free pin can be used for ${id}. ${c.notes.join(' ')}`.trim());
  }
  const fixed = s.clash.map(id => byId.get(id)!).filter(c => c.options.length === 1);
  for (const { between, why } of clashes(fixed.map(c => ({ id: c.id, option: c.options[0] }))))
    if (!why.includes(' is on ')) reasons.push(`${between.join(' and ')}: ${why}.`);
  if (!reasons.length) reasons.push(`There is no way to place all of these: ${s.clash.join(', ')}.`);
  reasons.push(...s.notes.filter(n => !said.has(n)));
  const held = s.clash.filter(id => kept.has(id));
  if (held.length) reasons.push(`A net can't move to another unit of the symbol: ${held.join(', ')}.`);
  if (subject.missing) reasons.push("Some units of the symbol aren't on the schematic. Place them to use their pins.");
  return { picks: new Map(), choices: byId, clash: s.clash, reasons };
}

/** A pin and function a signal could have, in words for a menu. */
export interface Offer extends Option {
  /** The net on the pin that is in no use: the signal is that net, if it has no pin yet. */
  net?: string;
  /** The signals that would have to go elsewhere, or can't (they stay where they are). */
  not?: string[];
}

/** Everywhere a signal could go, those that fit with what stays first. */
export function offers(subject: Subject, draft: Draft, live: Live, id: string): Offer[] {
  const { chip, pkg, pins } = subject;
  let target: DraftSignal | undefined;
  const uses = draft.uses.map(u => ({
    ...u,
    signals: u.signals.map((s): PlannedSignal => {
      if (idOf(u, s) !== id) return toSignal(s);
      target = s;
      const { to: _to, function: fn, ...rest } = s;
      return { ...rest, ...(u.kind === CUSTOM && fn && { function: fn }), width: s.width ?? s.at?.length ?? 1 };
    }),
  }));
  const mine = new Set(draft.uses.flatMap(u => u.signals.flatMap(s => s.at ?? [])));
  const other = new Map(pins.filter(p => p.net && !mine.has(p.number)).map(p => [p.number, p.net]));
  // A signal with a net can't go where another net is; one without is that net
  const list = choices(chip, pkg, { uses, occupied: target?.at ? [...other.keys()] : [], ...switches(chip, draft) });
  keepUnits(subject, draft, list);
  // (an option is the same place as another that only sets it another way)
  const place = (o: Option) => `${o.pins.join('+')} ${o.function}`;
  const stay = list.filter(c => c.id !== id && new Set(c.options.map(place)).size === 1);
  const all = list
    .find(c => c.id === id)!
    .options.map((o): Offer => {
      const net = o.pins.map(p => other.get(p)).find(Boolean);
      const not = stay.filter(c => c.options.every(s => clashes([{ id, option: o }, { id: c.id, option: s }]).length)).map(c => c.id);
      return { ...o, ...(net && { net }), ...(not.length && { not }) };
    });
  const best = new Map<string, Offer>();
  for (const o of all) if (!best.has(place(o)) || (best.get(place(o))!.not && !o.not)) best.set(place(o), o);
  const out = [...best.values()];
  const now = live.picks.get(id);
  const rank = (o: Offer) =>
    (o.not ? 4 : 0) + (o.avoid ? 2 : 0) + (o.pins.join() === now?.pins.join() && o.function === now.function ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b));
}

/**
 * The plan again after the sheet changed under it: its signals are where the symbol's own plan has them now, or where
 * their nets went. @a was, @a pins: the symbol's pins then and now.
 */
export function rebase(draft: Draft, before: Draft, was: SymbolPin[], pins: SymbolPin[]): Draft {
  const net = new Map(was.map(p => [p.number, p.net]));
  const follow = (pin: string): string => {
    const on = pins.filter(p => p.net && p.net === net.get(pin)).map(p => p.number);
    return on.length && !on.includes(pin) ? on[0] : pin;
  };
  const now = new Map(before.uses.flatMap(u => u.signals.map(s => [idOf(u, s), s])));
  const uses = draft.uses.map(u => ({
    ...u,
    signals: u.signals.map((s): DraftSignal => {
      const there = now.get(idOf(u, s));
      if (there) return { ...s, at: there.at, function: there.function };
      const at = s.at?.map(follow);
      // (On another pin its function is another too, unless it is the one the signal needs)
      return at && at.join() !== s.at!.join() ? { ...s, at, function: u.kind === CUSTOM ? s.function : undefined } : s;
    }),
  }));
  return { ...draft, uses };
}

export interface Change {
  id: string;
  /** The pins it leaves. */
  from?: string[];
  to: string[];
  function: string;
  set?: string;
}

export interface Applied {
  /** Nets that go from one pin to another, all at once; closed: as many pins get a net as give one. */
  moves: { from: string; to: string }[];
  /** Pins whose alternate changes; "" is the pin's own name. */
  alts: Record<string, string>;
  field: string;
  /** What is different for the firmware: a signal on another pin, or with another function. */
  changes: Change[];
}

/** What a plan that fits changes on the schematic. @a before: the plan that is on the symbol. */
export function apply(subject: Subject, draft: Draft, live: Live, before: Draft): Applied {
  const pinOf = new Map(subject.pins.map(p => [p.number, p]));
  const moves: { from: string; to: string }[] = [];
  const functions = new Map<string, string>();
  const changes: Change[] = [];
  const there = new Set(before.uses.flatMap(u => u.signals.map(s => `${s.at} ${s.function}`)));
  const uses = draft.uses.map((u): PlannedUse => {
    const signals = u.signals.map((signal): PlannedSignal => {
      const { to: _to, at, function: _function, width: _width, found: _found, ...s } = signal;
      const id = idOf(u, signal);
      const { pins, function: fn, set } = live.picks.get(id)!;
      pins.forEach(p => functions.set(p, fn));
      at?.forEach((from, i) => from !== pins[i] && pinOf.get(from)?.net && moves.push({ from, to: pins[i] }));
      const moved = at && at.join() !== pins.join();
      if (moved || !there.has(`${pins} ${fn}`))
        changes.push({ id, ...(moved && { from: at }), to: pins, function: fn, ...(set && { set }) });
      const said = pins.every(p => alternateOf(pinOf.get(p)!, fn));
      return { ...s, at: pins, ...(!said && fn !== 'GPIO' && { function: fn }) };
    });
    return { name: u.name, kind: u.kind, ...(u.setting && { setting: u.setting }), signals };
  });
  // The pins that get a net and give none: what they have (nothing) goes to the ones left empty.
  const gives = new Set(moves.map(m => m.from));
  const gets = new Set(moves.map(m => m.to));
  const left = [...gives].filter(p => !gets.has(p));
  const unit = (pin: string) => pinOf.get(pin)!.unit;
  for (const from of gets)
    if (!gives.has(from)) moves.push({ from, to: left.splice(left.findIndex(p => unit(p) === unit(from)), 1)[0] });

  const alts: Record<string, string> = {};
  const dropped = before.uses.flatMap(u => u.signals.flatMap(s => s.at ?? []));
  for (const pin of new Set([...functions.keys(), ...gives, ...dropped])) {
    const p = pinOf.get(pin)!;
    const fn = functions.get(pin);
    const alt = (fn && alternateOf(p, fn)) || '';
    if (alt !== p.alt) alts[pin] = alt;
  }
  return { moves, alts, field: writeField({ uses, chip: draft.chip } satisfies PinField), changes };
}

/** All of the plan stays where it is. */
const still = ({ uses, chip }: Draft): Draft => ({
  uses: uses.map(u => ({ ...u, signals: u.signals.map(({ moves: _moves, ...s }) => s) })),
  chip,
});

/** What a router may do with a chip's pins. */
export interface Movable {
  uses: RouterUse[];
  /** The pins whose nets may change, those that are free now too. */
  pins: string[];
}

/**
 * Where the router may put the nets on a chip: signals that may move to any pin that can do their job, and nets on the
 * pins of a group in the symbol's Swap field (@a groups) to the others of it, but a planned signal only where the chip
 * can do it. Everything else of the plan goes along as what it takes up. Null: nothing may move.
 */
export function forRouter(subject: Subject, draft: Draft, groups: string[][]): Movable | { reasons: string[] } | null {
  const { chip, pkg, pins } = subject;
  const net = new Map(pins.map(p => [p.number, p.net]));
  const groupOf = (pin: string) => groups.find(g => g.includes(pin));
  const mine = new Set(draft.uses.flatMap(u => u.signals.flatMap(s => s.at ?? [])));
  // (the session has no words for a signal without a net)
  const movable = draft.uses.flatMap(u =>
    u.signals.map(s => s.at!.every(p => net.get(p)) && (!!s.moves || (s.at!.length === 1 && !!groupOf(s.at![0])))),
  );
  const others = groups.flatMap(g => g.filter(p => net.get(p) && !mine.has(p)).map(p => ({ at: p, group: g })));
  if (!movable.includes(true) && !others.length) return null;
  const now = work(subject, still(draft));
  if (now.reasons.length) return { reasons: now.reasons };

  let n = 0;
  const uses = draft.uses.map(u => ({ ...u, signals: u.signals.map(s => toSignal({ ...s, moves: movable[n++] || undefined })) }));
  const occupied = pins.filter(p => p.net && !mine.has(p.number) && !groupOf(p.number)).map(p => p.number);
  const list = choices(chip, pkg, { uses, occupied, ...switches(chip, draft) });
  keepUnits(subject, draft, list);
  const signals = draft.uses.flatMap(u => u.signals);
  list.forEach((c, i) => {
    const group = movable[i] && !signals[i].moves && groupOf(c.at[0])!;
    // (who lists a pin there has chosen it, one to avoid too)
    if (group) c.options = c.options.filter(o => group.includes(o.pins[0])).map(({ avoid: _avoid, ...o }) => o);
  });
  const stays = new Set(list.filter((_, i) => !movable[i]).flatMap(c => c.at));
  const open = [
    ...routerUses(list),
    ...others.map(({ at, group }) => ({ at: [at], options: group.filter(p => !stays.has(p)).map(p => ({ pins: [p], takes: {} })) })),
  ];
  const reach = open.filter((_, i) => movable[i] ?? true).flatMap(u => [...u.at, ...u.options.flatMap(o => o.pins)]);
  const free = [...new Set(reach)].filter(p => !stays.has(p));
  return free.length > 1 ? { uses: open, pins: free } : null;
}

/**
 * The plan after nets traded places without it (the router swapped pins): each signal is where its net is now, with the
 * function the new pin has for it. @a was, @a draft: the chip and its plan before; @a pins: its pins now; @a moves: what
 * was on a pin is on the other now.
 */
export function follow(
  was: Subject,
  draft: Draft,
  pins: SymbolPin[],
  moves: Map<string, string>,
): Pick<Applied, 'alts' | 'field'> & { reasons: string[] } {
  const now = subjectOf(was, pins);
  // Where a use went to another peripheral, its signals that kept their pins have other functions too
  const after = (again: boolean): Draft => ({
    uses: draft.uses.map(u => ({
      ...u,
      signals: u.signals.map(({ function: fn, ...s }) => {
        const at = s.at!.map(p => moves.get(p) ?? p);
        if (u.kind === CUSTOM) return { ...s, at, ...(fn && { function: fn }) };
        return at.join() === s.at!.join() ? { ...s, ...(fn && !(again && s.moves) && { function: fn }) } : { ...s, at };
      }),
    })),
    chip: draft.chip,
  });
  // (The board is routed: nothing may move now)
  let moved = after(false);
  let live = work(now, still(moved));
  if (live.reasons.length) {
    const other = after(true);
    const fits = work(now, still(other));
    if (!fits.reasons.length) [moved, live] = [other, fits];
  }
  if (!live.reasons.length) {
    const { alts, field } = apply(now, moved, live, draft);
    return { alts, field, reasons: [] };
  }
  // The new pins can't do it. The plan says where things are, so that the planner shows what is wrong, and no pin says it
  // has the function that went elsewhere.
  const traded = new Set([...moves].flat());
  const alts = Object.fromEntries(pins.filter(p => p.alt && traded.has(p.number)).map(p => [p.number, '']));
  return { alts, field: writeField(moved), reasons: live.reasons };
}
