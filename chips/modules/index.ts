// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The chips there are modules for. A module loads when a part with its name turns up: all STM32s together are a megabyte.

import { type Chip, literal, type Package, packageOf } from '../format.ts';
import { lines as avrLines } from './avr/index.ts';
import { lines as classicLines } from './avr-classic/index.ts';
import { lines as ch32Lines } from './ch32/index.ts';
import { lines as ecp5Lines } from './ecp5/index.ts';
import { lines as ice40Lines } from './ice40/index.ts';
import { lines as samLines } from './sam/index.ts';
import { lines } from './stm32/index.ts';

export interface Entry {
  /** What the planner says it knows: one name for a family. */
  name: string;
  parts: string[];
  load: () => Promise<Chip>;
}

export const entries: Entry[] = [
  ...lines.map(
    ([line, parts, load]): Entry => ({
      name: 'most STM32 chips',
      parts: parts.split(' '),
      load: async () => {
        const [{ stm32 }, { die }] = await Promise.all([import('./stm32.ts'), load()]);
        return stm32(die, line);
      },
    }),
  ),
  ...samLines.map(
    ([line, parts, load]): Entry => ({
      name: 'the SAM D, E5x, C, and L chips',
      parts: parts.split(' '),
      load: async () => {
        const [{ sam }, { family }] = await Promise.all([import('./sam.ts'), load()]);
        return sam(family, line);
      },
    }),
  ),
  ...avrLines.map(
    ([line, parts, load]): Entry => ({
      name: 'the newer AVRs (megaAVR 0, tinyAVR 0 to 2, AVR D and E)',
      parts: parts.split(' '),
      load: async () => {
        const [{ avr }, { family }] = await Promise.all([import('./avr.ts'), load()]);
        return avr(family, line);
      },
    }),
  ),
  ...classicLines.map(
    ([line, parts, load]): Entry => ({
      name: 'the classic AVRs (most ATmegas and ATtinys)',
      parts: parts.split(' '),
      load: async () => {
        const [{ avrClassic }, { family }] = await Promise.all([import('./avr-classic.ts'), load()]);
        return avrClassic(family, line);
      },
    }),
  ),
  ...ch32Lines.map(
    ([line, parts, load]): Entry => ({
      name: 'the CH32V, CH32X0, and CH32L chips',
      parts: parts.split(' '),
      load: async () => {
        const [{ ch32 }, { family }] = await Promise.all([import('./ch32.ts'), load()]);
        return ch32(family, line);
      },
    }),
  ),
  ...ice40Lines.map(
    ([line, parts, load]): Entry => ({
      name: 'the iCE40 FPGAs',
      parts: parts.split(' '),
      load: async () => {
        const [{ ice40 }, { family }] = await Promise.all([import('./ice40.ts'), load()]);
        return ice40(family, line);
      },
    }),
  ),
  ...ecp5Lines.map(
    ([line, parts, load]): Entry => ({
      name: 'the ECP5 FPGAs',
      parts: parts.split(' '),
      load: async () => {
        const [{ ecp5 }, { family }] = await Promise.all([import('./ecp5.ts'), load()]);
        return ecp5(family, line);
      },
    }),
  ),
  { name: 'the RP2040', parts: ['RP2040*'], load: async () => (await import('./rp2040.ts')).default },
  { name: 'the RP2350', parts: ['RP2350A*', 'RP2354A*'], load: async () => (await import('./rp2350.ts')).rp2350('A') },
  { name: 'the RP2350', parts: ['RP2350B*', 'RP2354B*'], load: async () => (await import('./rp2350.ts')).rp2350('B') },
  { name: 'the ESP32-S3', parts: ['ESP32-S3*'], load: async () => (await import('./esp32s3.ts')).default },
  { name: 'the ESP32-C3', parts: ['ESP32-C3*'], load: async () => (await import('./esp32c3.ts')).default },
  { name: 'the ESP32-C6', parts: ['ESP32-C6*'], load: async () => (await import('./esp32c6.ts')).default },
  { name: 'the ESP32-S2', parts: ['ESP32-S2*'], load: async () => (await import('./esp32s2.ts')).default },
  { name: 'the ESP32-C5', parts: ['ESP32-C5*'], load: async () => (await import('./esp32c5.ts')).default },
  { name: 'the ESP32-H2', parts: ['ESP32-H2*'], load: async () => (await import('./esp32h2.ts')).default },
  { name: 'the ESP32-P4', parts: ['ESP32-P4*'], load: async () => (await import('./esp32p4.ts')).default },
  { name: 'the ESP32', parts: ['ESP32*'], load: async () => (await import('./esp32.ts')).default },
  { name: 'the nRF52810', parts: ['nRF52810*'], load: async () => (await import('./nrf52810.ts')).default },
  { name: 'the nRF52832', parts: ['nRF52832*'], load: async () => (await import('./nrf52832.ts')).default },
  { name: 'the nRF52840', parts: ['nRF52840*'], load: async () => (await import('./nrf52840.ts')).default },
  { name: 'the nRF54L', parts: ['nRF54L15*', 'nRF54L10*', 'nRF54L05*'], load: async () => (await import('./nrf54l15.ts')).default },
];

const loaded = new Map<Entry, Promise<Chip>>();

export function load(entry: Entry): Promise<Chip> {
  let chip = loaded.get(entry);
  if (!chip) {
    loaded.set(entry, (chip = entry.load()));
    // (What didn't arrive is asked for again the next time)
    chip.catch(() => loaded.delete(entry));
  }
  return chip;
}

/** A chip and the package it is in, and the project's own module (check.ts) that says so, if it isn't ours. */
export interface Found {
  chip: Chip;
  pkg: Package;
  module?: string;
}

/** The chip and package a part number or KiCad symbol is, or undefined. */
export async function chipOf(part: string): Promise<Found | undefined> {
  const fits = entries
    .map(entry => ({ entry, n: Math.max(...entry.parts.map(p => literal(p, part))) }))
    .filter(f => f.n >= 0)
    .sort((a, b) => b.n - a.n);
  for (const { entry } of fits) {
    const chip = await load(entry);
    const pkg = packageOf(chip, part);
    if (pkg) return { chip, pkg };
  }
  return undefined;
}

/**
 * What a part of a design is, by its value or else its KiCad symbol. The project's own modules go before ours: somebody
 * added them for this design.
 */
export async function chipFor({ value, symbol }: { value: string; symbol: string }, own: readonly { path: string; chip: Chip }[] = []): Promise<Found | undefined> {
  for (const part of [value, symbol]) {
    const fits = own
      .flatMap(({ path, chip }) => chip.packages.flatMap(pkg => pkg.parts.map(p => ({ chip, pkg, module: path, n: literal(p, part) }))))
      .filter(f => f.n >= 0)
      .sort((a, b) => b.n - a.n);
    if (fits[0]) return { chip: fits[0].chip, pkg: fits[0].pkg, module: fits[0].module };
  }
  return (await chipOf(value)) ?? (await chipOf(symbol));
}
