// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The symbol field "SharedCopper Pins": what a chip's pins are used for, in words, so it reads in KiCad and in a diff.
//
//   flash: SPI | SCK 13, MISO 14, MOSI 15 may move; motor: Motor PWM, 20 kHz | UH 30, UL 15 needs low;
//   leds: PIO | IO 15+16+17+18 (PIO0SM0_IO); chip: Wi-Fi, BOOT0 pin off
//
// After a pin comes its function, in parentheses, where KiCad's symbol has no alternate to say it. "may move": the pin
// may be traded for another without asking. "held high" is what the board does while the chip starts, "needs low" what it
// needs then. "chip" is the chip itself: its features and lasting settings the design relies on.

import type { Level } from './format.ts';
import type { Signal, Use } from './options.ts';

export const PINS_FIELD = 'SharedCopper Pins';

export interface PlannedSignal extends Signal {
  /** It may go to another pin without asking. */
  moves?: true | undefined;
}

export interface PlannedUse extends Use {
  kind: string;
  signals: PlannedSignal[];
}

export interface PinField {
  uses: PlannedUse[];
  /** The chip's features and settings that are on, by name. */
  chip: string[];
}

/** A name or setting without what has a meaning in the field. */
export const plainText = (text: string): string => text.replace(/[:;|,()"\\${}~]/g, ' ').replace(/\s+/g, ' ').trim();

const HELD = { high: 'held high', low: 'held low', nothing: 'held by nothing' } as const;

export function writeField({ uses, chip }: PinField): string {
  const signal = (s: PlannedSignal): string =>
    [
      s.signal,
      (s.at ?? []).join('+'),
      s.function && `(${s.function})`,
      s.moves && 'may move',
      s.holds && HELD[s.holds],
      s.needs && `needs ${s.needs}`,
    ]
      .filter(Boolean)
      .join(' ');
  return [
    ...uses.map(u => `${u.name}: ${u.kind}${u.setting ? `, ${u.setting}` : ''} | ${u.signals.map(signal).join(', ')}`),
    ...(chip.length ? [`chip: ${chip.join(', ')}`] : []),
  ].join('; ');
}

export function readField(text: string): PinField & { errors: string[] } {
  const out: PinField & { errors: string[] } = { uses: [], chip: [], errors: [] };
  for (const part of text.split(';').map(p => p.trim())) {
    if (!part) continue;
    const [, name, rest] = /^([^:]+):(.*)$/s.exec(part) ?? [];
    if (!name) {
      out.errors.push(`"${part}" has no name`);
      continue;
    }
    if (name.trim() === 'chip') {
      out.chip.push(...rest.split(',').map(s => s.trim()).filter(Boolean));
      continue;
    }
    const [what, list, ...more] = rest.split('|');
    const [kind, setting] = what.split(',').map(s => s.trim());
    if (list === undefined || more.length || !kind) {
      out.errors.push(`"${part}" is not "name: kind | signals"`);
      continue;
    }
    const signals: PlannedSignal[] = [];
    for (const item of list.split(',').map(s => s.trim()).filter(Boolean)) {
      const m =
        /^(\S+) ([^\s()]+)(?: \(([^()]+)\))?( may move)?(?: held (high|low|by nothing))?(?: needs (high|low))?$/.exec(item);
      if (!m) {
        out.errors.push(`"${item}" of ${name.trim()} is not "signal pin"`);
        continue;
      }
      signals.push({
        signal: m[1],
        at: m[2].split('+'),
        ...(m[3] && { function: m[3] }),
        ...(m[4] && { moves: true as const }),
        ...(m[5] && { holds: m[5] === 'by nothing' ? ('nothing' as const) : (m[5] as Level) }),
        ...(m[6] && { needs: m[6] as Level }),
      });
    }
    if (out.uses.some(u => u.name === name.trim())) out.errors.push(`"${name.trim()}" is there twice`);
    else out.uses.push({ name: name.trim(), kind, ...(setting && { setting }), signals });
  }
  return out;
}
