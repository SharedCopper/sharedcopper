// SPDX-License-Identifier: AGPL-3.0-or-later
//
// From what a design needs of a chip to the choices it has: for each signal, every pin and function that would do, and
// what each takes up. The solver, the panel, and the router all work on this list and know nothing else about chips.

import { type Chip, CUSTOM, type Fn, hasKind, instanceOf, type Level, matcher, type Package, type Pattern, type Takes } from './format.ts';

/** Something on the board that needs pins of the chip: a flash chip on SPI, an LED on PWM, a button. */
export interface Use {
  name: string;
  /** One of the chip's kinds: "SPI". Without it every signal gives a pattern. */
  kind?: string;
  signals: Signal[];
  /** Only this instance: "SPI1" (a pattern). */
  on?: Pattern;
  /**
   * For an instance it may share, what has to be the same: "20 kHz". Uses with other settings go elsewhere. On a chip
   * with banks, the voltage of its signals: "1.8 V".
   */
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
  /** What the board does to the pin while the chip starts: drives or pulls it to a level, or "nothing". */
  holds?: Level | 'nothing';
  /** The level the board needs there until the firmware runs: "low" for a transistor that must stay off. */
  needs?: Level;
}

/** `holds` where a design doesn't say: lines that idle high on nearly every board, by kind and signal. */
const HOLDS: Record<string, Record<string, Signal['holds']>> = {
  I2C: { SDA: 'high', SCL: 'high' },
  UART: { RX: 'high' },
  CAN: { RX: 'high' },
  'SD card': { CMD: 'high', D0: 'high', D1: 'high', D2: 'high', D3: 'high' },
  Flash: { CS: 'nothing' },
};

export interface Need {
  uses: Use[];
  /** Pins of the chip with a net that is in no use. */
  occupied?: string[];
  /** The chip's features the design has on: "Wi-Fi". */
  features?: string[];
  /** The chip's lasting settings (its `config`) the design relies on. */
  config?: string[];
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

/** A voltage as people write it, in one way: 3V3, 3.3, and 3.30V are "3.3 V". */
export function volts(text: string): string {
  const [, whole, part = ''] = /^(\d+)(?:[.,](\d+))?\s*V?$/i.exec(text.trim()) ?? /^(\d+)V(\d+)$/i.exec(text.trim()) ?? [];
  return whole ? `${Number(`${whole}.${part || 0}`)} V` : text.trim();
}

/** What the uses on a pad may have to agree on, for a use with these choices: "frequency", "voltage", or "". */
export function settingOf(chip: Chip, pkg: Package, options: Option[]): string {
  const instances = new Set(options.map(o => instanceOf(o.function)));
  const shared = Object.entries(chip.shared ?? {}).find(([p, setting]) => setting && [...instances].some(matcher(p)))?.[1];
  if (shared) return shared;
  return options.some(o => o.pins.some(pin => pkg.pins[pin].split(' ').some(pad => chip.pads[pad].bank))) ? 'voltage' : '';
}

const repeated = (names: string[]) => names.find((n, i) => names.indexOf(n) !== i);

/** What is wrong with a signal on a pad while the chip starts: it can't be there, or better not. */
function atStartup(
  chip: Chip,
  pad: string,
  { holds, needs }: Pick<Signal, 'holds' | 'needs'>,
  config: Set<string>,
): { wrong?: string; avoid?: string } {
  const s = chip.pads[pad].startup;
  if (!s) return {};
  const idle = s.idle === 'pulled up' ? 'high' : s.idle === 'pulled down' ? 'low' : undefined;
  if (needs && s.idle === 'driven') return { wrong: `The chip drives ${pad} while it starts, so it can't stay ${needs}.` };
  if ((s.low || s.high) && !(s.unless && config.has(s.unless))) {
    const unless = s.unless ? ` The setting "${s.unless}" changes that.` : '';
    const level = holds === 'nothing' ? idle : (holds ?? needs);
    if (level && s[level]) {
      const why = `${pad} is read at reset. If it is ${level} then, ${s[level]}${unless}`;
      return s.needs ? { wrong: why } : { avoid: why };
    }
    if (!level) {
      const what = (['low', 'high'] as const).filter(l => s[l]).map(l => ` If ${l}, ${s[l]}`);
      return { avoid: `${pad} is read at reset.${what.join('')}${unless}` };
    }
  }
  if (needs && (!holds || holds === 'nothing') && idle && idle !== needs)
    return { avoid: `${pad} is ${s.idle} until the firmware runs, and must be ${needs}: it needs a strong external pull-${needs === 'high' ? 'up' : 'down'}.` };
  const glitch = needs === 'high' ? 'low' : 'high';
  if (needs && (s.glitch === glitch || s.glitch === 'both'))
    return { avoid: `${pad} goes ${glitch} for a moment at power-up, but this signal must stay ${needs}.` };
  return {};
}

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
  const config = new Set([...(need.config ?? []), ...(pkg.config ?? [])]);
  for (const c of config) if (!chip.config?.[c]) throw new Error(`${chip.name} has no setting "${c}"`);
  const shared = Object.entries(chip.shared ?? {}).map(([p, setting]) => ({ is: matcher(p), setting }));
  const rows = Object.entries(chip.rows ?? {}).map(([p, pads]) => ({ is: matcher(p), pads }));
  const twice = repeated(need.uses.map(u => u.name));
  if (twice !== undefined) throw new Error(`Two uses are called "${twice}"`);

  const needsOther = new Map<Option, string>();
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
    if (use.signals.length > 1 && use.kind !== CUSTOM) takes[`${use.name} is on`] = own;
    return takes;
  };

  const choicesOf = (use: Use): Choice[] => {
    const kind = use.kind === undefined ? undefined : chip.kinds[use.kind];
    if (use.kind !== undefined && !hasKind(chip, use.kind)) throw new Error(`${use.name}: ${chip.name} has no ${use.kind}`);
    const instanceOk = use.on ? matcher(use.on) : () => true;
    const ids = use.signals.map(s => `${use.name}.${s.name ?? s.signal}`);
    const same = repeated(ids);
    if (same !== undefined) throw new Error(`Two signals are called "${same}"`);

    return use.signals.map((signal, i): Choice => {
      const id = ids[i];
      const isIt = matcher(use.kind === CUSTOM ? (signal.function ?? 'GPIO') : (kind?.[signal.signal] ?? signal.signal));
      const at = signal.at ?? [];
      if (signal.locked && !at.length) throw new Error(`${id} is locked but has no pin`);
      const width = signal.width ?? Math.max(at.length, 1);
      const board = { holds: signal.holds ?? HOLDS[use.kind ?? '']?.[signal.signal], needs: signal.needs };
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
            notes.add(`Can't use ${inside}: ${pkg.taken![inside]}.`);
            continue;
          }
          if (!pads.every(p => pinOf.has(p))) continue; // not brought out in this package
          const pins = pads.map(p => pinOf.get(p)!);
          if (pins.some(p => occupied.has(p))) continue;
          if (signal.locked && (pins.join() !== at.join() || (signal.function ?? fn.name) !== fn.name)) continue;
          // Each pad of a row may take something up (on an RP2350B, where a PIO reaches), and they must agree.
          const extra = fns.map(f => f!.takes ?? {});
          if (!extra.every((t, i) => extra.slice(i + 1).every(o => agrees(t, o)))) continue;
          const takes = takesOf(use, id, { ...fn, takes: Object.assign({}, ...extra) });
          const voltage = use.setting ? volts(use.setting) : fn.voltage;
          for (const { bank } of pads.map(p => chip.pads[p])) if (bank && voltage) takes[pkg.banks?.[bank] ?? bank] = voltage;
          const gone = Object.keys(always).find(k => k in takes && takes[k] !== always[k]);
          if (gone) {
            notes.add(`Can't use ${gone}: ${always[gone]} uses it.`);
            continue;
          }
          // Pads that the package joins share what they are and do at reset.
          const whole = pins.flatMap(p => pkg.pins[p].split(' '));
          const off = whole.map(p => chip.pads[p].config).find(c => c !== undefined && !config.has(c));
          if (off) {
            notes.add(`The setting "${off}" would free ${pads.join(', ')}.`);
            continue;
          }
          const startup = whole.map(p => atStartup(chip, p, board, config));
          const wrong = startup.find(s => s.wrong)?.wrong;
          if (wrong) {
            notes.add(wrong);
            continue;
          }
          const reasons = whole.map(p => fns[pads.indexOf(p)]?.avoid ?? chip.pads[p].avoid);
          const here = whole.map(p => pkg.avoid?.[p]);
          const avoid = [...new Set([...reasons, ...here, ...startup.map(s => s.avoid)].filter(Boolean))].join(' ');
          for (const way of fn.ways ?? [fn]) {
            const option = {
              pins,
              function: fn.name,
              takes: { ...takes, ...way.takes },
              ...(way.set && { set: way.set }),
              ...(avoid && { avoid }),
            };
            if (way.with) needsOther.set(option, way.with);
            options.push(option);
          }
        }
      return { id, at, options, notes: [...notes] };
    });
  };
  const list = need.uses.flatMap(choicesOf);
  // What another use should bring, and none does.
  const state = (o: Option, thing: string) => `${thing} ${o.takes[thing]}`;
  const brought = new Set(list.flatMap(c => c.options.filter(o => !needsOther.has(o)).flatMap(o => Object.keys(o.takes).map(t => state(o, t)))));
  for (const [o, thing] of needsOther) {
    if (brought.has(state(o, thing))) continue;
    o.avoid = [o.avoid, `Only available when ${thing} is ${o.takes[thing]}, and no other use turns it on.`].filter(Boolean).join(' ');
  }
  return list;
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
        if (k in two && one[k] !== two[k]) {
          // (Their own names say nothing new; "20 kHz" and "30 kHz" do)
          const names = `${a.id}.`.startsWith(`${one[k]}.`) && `${b.id}.`.startsWith(`${two[k]}.`);
          const why = k.endsWith(' is on')
            ? `${k} ${one[k]} or ${two[k]}, not both`
            : `both need ${k}${names ? '' : `, one for ${one[k]} and one for ${two[k]}`}`;
          out.push({ between: [a.id, b.id], why });
        }
    }
  });
  return out;
}

/** What is at some pins of a part, and everywhere the router may put it: an entry of its "pins" constraint. */
export interface RouterUse {
  at: string[];
  options: { pins: string[]; function?: string; takes: Takes }[];
}

/**
 * The choices as the router takes them. A pin to avoid is offered only where the design already has it, so the router
 * never moves something onto one by itself.
 */
export function routerUses(list: Choice[]): RouterUse[] {
  return list.map(({ id, at, options }) => {
    if (!at.length) throw new Error(`${id} has no pin yet: the router needs one to start from`);
    return {
      at,
      options: options
        .filter(o => !o.avoid || o.pins.join() === at.join())
        .map(o => ({ pins: o.pins, function: o.function, takes: o.takes })),
    };
  });
}
