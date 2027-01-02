// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The pin map of a board: for the firmware, which signal is on which pad of each chip, with which function. Published for
// each version of a board (server/src/pin-map.ts) as JSON and as a C header; and what is different between two of them is
// what has to change in the firmware.

import { PINS_FIELD } from './field.ts';
import type { Chip, Package } from './format.ts';
import { type Draft, fromAlternates, functionsOf, idOf, readDraft, subjectOf, type SymbolPin, work } from './plan.ts';

/** A pin with a net or a use. Names are as in the design and in the chip's datasheet. */
export interface MapPin {
  pin: string;
  /** The pad that has the function; all of them ("PA9/PA11") where the package joins several and none is chosen. */
  pad: string;
  net?: string;
  /** From the pin planner: the use ("flash"), what it is ("SPI"), and its signal ("SCK"). */
  use?: string;
  kind?: string;
  signal?: string;
  /** Its place in a signal of several pins in a row, from 0. */
  index?: number;
  function?: string;
  /** What the firmware sets for the function: "AF5". */
  set?: string;
}

export interface ChipMap {
  ref: string;
  /** The symbol's value: the part number. */
  part: string;
  chip: string;
  package: string;
  /** The project's own chip module that says what the pins are ("chips/ex100.json"). Left out: SharedCopper's. */
  module?: string;
  pins: MapPin[];
  /** What the plan relies on besides pins: "Wi-Fi", "BOOT0 pin off". */
  settings: string[];
  /** Why not to trust this map as it is. */
  problems: string[];
}

export interface PinMap {
  format: 'sharedcopper-pin-map';
  version: 1;
  project: string;
  revision: {
    /** The version's name in the history; left out: the design as it was at `at`. */
    name?: string;
    /** Left out where the same design must give the same file (the renders branch of a mirror). */
    at?: string;
    schematic: number | null;
    board: number | null;
  };
  chips: ChipMap[];
}

/** A chip of a schematic, as the core gives it, and what the board has on its pads. */
export interface MapPart {
  ref: string;
  value: string;
  field: string;
  pins: SymbolPin[];
  /** Pad number -> net. Left out: there is no board. Null: the chip is not on it. */
  board?: Record<string, string> | null;
}

/** KiCad's own names for nets nobody named. */
const isAuto = (net: string): boolean => /(^|\/)(Net|unconnected)-\(/.test(net);
const byNumber = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
const netName = (net: string) => net.replace(/^\//, '');

export function chipMap({ chip, pkg, module }: { chip: Chip; pkg: Package; module?: string }, part: MapPart): ChipMap {
  const subject = subjectOf({ chip, pkg }, part.pins);
  const planned = readDraft(subject, part.field);
  const draft: Draft = part.field ? planned.draft : fromAlternates(subject);
  // Where everything is, not where it could go
  const uses = draft.uses.map(u => ({
    ...u,
    signals: u.signals.map(({ moves: _moves, ...s }) => ({ ...s, to: { pins: s.at!, function: s.function } })),
  }));
  const live = work(subject, { ...draft, uses });
  const problems = [...planned.errors.map(e => `Can't read part of the field "${PINS_FIELD}": ${e}.`), ...live.reasons];

  const used = new Map<string, Omit<MapPin, 'pin' | 'pad' | 'net'>>();
  for (const u of draft.uses)
    for (const s of u.signals) {
      const pick = live.picks.get(idOf(u, s));
      const fn = pick?.function ?? s.function;
      const set = pick?.set ?? functionsOf(subject, s.at![0]).find(f => f.name === fn)?.set;
      s.at!.forEach((pin, index) =>
        used.set(pin, {
          use: u.name,
          kind: u.kind,
          signal: s.signal,
          ...(s.at!.length > 1 && { index }),
          ...(fn && { function: fn }),
          ...(set && { set }),
        }),
      );
    }

  const pins: MapPin[] = [];
  for (const { number: pin, net } of [...part.pins].sort((a, b) => byNumber(a.number, b.number))) {
    const pads = pkg.pins[pin]?.split(' ');
    const use = used.get(pin);
    if (!pads || (!net && !use)) continue;
    const has = pads.filter(p => use?.function && chip.pads[p].functions.some(f => f.name === use.function));
    pins.push({ pin, pad: (has.length === 1 ? has : pads).join('/'), ...(net && { net }), ...use });
  }

  if (part.board === null) problems.push('Not on the board.');
  else if (part.board) {
    // (A pin that is connected to nothing has a net of its own on the board)
    const on = (net: string) => (/(^|\/)unconnected-\(/.test(net) ? '' : net);
    for (const { number, net } of part.pins) {
      if (!pkg.pins[number] || !(number in part.board)) continue;
      const here = on(net);
      const there = on(part.board[number]);
      if (there !== here)
        problems.push(`Pin ${number} is ${netName(here) || 'not connected'} on the schematic and ${netName(there) || 'not connected'} on the board.`);
    }
  }
  return {
    ref: part.ref,
    part: part.value,
    chip: chip.name,
    package: pkg.name,
    ...(module && { module }),
    pins,
    settings: [...new Set([...(pkg.config ?? []), ...draft.chip])],
    problems,
  };
}

// ---- What is different for the firmware

/** A signal's pads and function. */
interface Spot {
  net?: string;
  pads: string;
  function?: string;
  text: string;
}

export interface PinChange {
  /** "flash.SCK", or the net's name for a pin in no use. */
  id: string;
  /** "PB3 · SPI1_SCK (AF5)". Left out: it is new. */
  from?: string;
  /** Left out: it is gone. */
  to?: string;
}

function spots(map: ChipMap): Map<string, Spot> {
  const out = new Map<string, Spot>();
  for (const p of map.pins) {
    const net = p.net && !isAuto(p.net) ? netName(p.net) : undefined;
    if (!p.use && !net) continue;
    const id = p.use ? `${p.use}.${p.signal}` : net!;
    const before = out.get(id);
    const pads = before ? `${before.pads}+${p.pad}` : p.pad;
    const fn = p.function && p.function !== 'GPIO' ? `${p.function}${p.set ? ` (${p.set})` : ''}` : undefined;
    out.set(id, { ...(net && { net }), pads, ...(fn && { function: fn }), text: [pads, fn].filter(Boolean).join(' · ') });
  }
  return out;
}

/** What the firmware for @a before has to change for @a after, the same chip in another version of the design. */
export function changes(before: ChipMap, after: ChipMap): PinChange[] {
  const was = spots(before);
  const is = spots(after);
  const pairs: [string, Spot | undefined, Spot | undefined][] = [];
  for (const [id, to] of is) {
    // The same signal, or the same net where the use has another name by now
    const from = was.has(id) ? id : to.net && [...was].find(([i, s]) => s.net === to.net && !is.has(i))?.[0];
    pairs.push([id, from ? was.get(from) : undefined, to]);
    if (from) was.delete(from);
  }
  for (const [id, from] of was) pairs.push([id, from, undefined]);
  return pairs
    .filter(([, from, to]) => !from || !to || from.pads !== to.pads || (from.function && to.function && from.function !== to.function))
    .map(([id, from, to]) => ({ id, ...(from && { from: from.text }), ...(to && { to: to.text }) }));
}

// ---- The C header

/** Text that stays on its comment line, whatever a net is called. */
const comment = (text: string) => text.replace(/[\u0000-\u001f\u007f\u2028\u2029\\]/g, ' ');
const macro = (text: string) =>
  text.toUpperCase().replace(/\+$/, '_P').replace(/-$/, '_N').replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/** What the firmware needs of a pad: a port and pin where the chip has ports, and a GPIO number otherwise. */
function padMacros(name: string, { pad, set }: MapPin, chip: string): [string, string][] {
  const port = /^P([A-Z])(\d+)$/.exec(pad);
  if (port && chip.startsWith('SAM')) {
    // PORT->Group[0], and PMUX as a number: A is 0
    const mux = /^PMUX ([A-Z])/.exec(set ?? '');
    const number = (letter: string) => `${letter.charCodeAt(0) - 65}`;
    const out: [string, string][] = [[`${name}_PORT`, number(port[1])], [`${name}_PIN`, `${Number(port[2])}`]];
    return mux ? [...out, [`${name}_PMUX`, number(mux[1])]] : out;
  }
  if (port && /^(ATmega|ATtiny|AT90|AVR)/.test(chip)) return [[`${name}_PORT`, `PORT${port[1]}`], [`${name}_PIN`, port[2]]];
  const af = /^AF(\d+)$/.exec(set ?? '');
  if (port) {
    const out: [string, string][] = [[`${name}_PORT`, `GPIO${port[1]}`], [`${name}_PIN`, port[2]]];
    return af ? [...out, [`${name}_AF`, af[1]]] : out;
  }
  const nrf = /^P(\d)\.(\d+)$/.exec(pad);
  if (nrf) return [[`${name}_PORT`, nrf[1]], [`${name}_PIN`, `${Number(nrf[2])}`]];
  const gpio = /^GPIO(\d+)$/.exec(pad);
  return gpio ? [[`${name}_GPIO`, gpio[1]]] : [];
}

/** The map as a C header: U1_FLASH_SCK_PORT, _PIN, and _AF on an STM32 and a CH32; _PORT and _PIN on an nRF and an AVR; _PORT, _PIN, and _PMUX on a SAM; U1_FLASH_SCK_GPIO on a chip that numbers its GPIOs. */
export function header(map: PinMap): string {
  const { name, at, schematic, board } = map.revision;
  const numbers = [schematic !== null && `schematic version ${schematic}`, board !== null && `board version ${board}`].filter(Boolean).join(', ');
  const lines = [
    `// Pin map for ${comment(map.project)}, ${name ? `version "${comment(name)}"` : at ? `the design as of ${at}` : numbers}.`,
    '// SharedCopper generates this file from the design. Change the pins in SharedCopper, not here.',
    '',
    '#pragma once',
  ];
  for (const c of map.chips) {
    lines.push('', `// ${comment(c.ref)}: ${comment(c.part)}${c.module ? `, by this project's chip module ${comment(c.module)}` : ''}`);
    for (const p of c.problems) lines.push(`#warning "${comment(`${c.ref}: ${p}`).replaceAll('"', "'")}"`);
    // (A net's own name without its sheets, unless two nets would have it)
    const nets = c.pins.filter(p => !p.use && p.net && !isAuto(p.net));
    const short = (net: string) => net.split('/').at(-1)!;
    const alone = (net: string) => new Set(nets.map(p => p.net!).filter(n => macro(short(n)) === macro(short(net)))).size === 1;
    const named = [
      ...c.pins.filter(p => p.use).map(p => ({ p, text: `${p.use} ${p.signal}${p.index ?? ''}` })),
      ...nets.map(p => ({ p, text: alone(p.net!) ? short(p.net!) : netName(p.net!) })),
    ];
    const taken = new Set<string>();
    for (const { p, text } of named) {
      let id = `${macro(c.ref)}_${macro(text)}`;
      if (taken.has(id)) id += `_PIN${macro(p.pin)}`;
      taken.add(id);
      const about = [`pin ${p.pin} (${p.pad})`, p.net && `net ${netName(p.net)}`, p.function !== 'GPIO' && p.function, p.set];
      lines.push(`// ${comment(`${text}: ${about.filter(Boolean).join(', ')}`)}`);
      for (const [key, value] of padMacros(id, p, c.chip)) lines.push(`#define ${key} ${value}`);
    }
  }
  return `${lines.join('\n')}\n`;
}
