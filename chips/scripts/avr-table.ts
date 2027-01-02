// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Makes the tables of the AVRs with a PORTMUX (chips/modules/avr/) from Microchip's device packs (see atdf.ts): the
// megaAVR 0-series, the tinyAVR 0-, 1-, and 2-series, and the AVR DA, DB, DD, DU, EA, and EB.
//
//   node chips/scripts/avr-table.ts <folder with the unpacked packs, each in <name>_DFP>
//
// Chips with the same pins and functions are one line (AVR32/64/128DB48).

import { mkdirSync, readFileSync } from 'node:fs';
import { fieldOf } from '../modules/avr.ts';
import { elements, microchip, openPack, readPinouts, samePinout } from './atdf.ts';
import { alike, type Device, writeIndex, writeTable } from './table.ts';

const [packs] = process.argv.slice(2);
if (!packs) throw new Error('usage: avr-table.ts <folder with the packs>');

/** Not the AVR LA and SD: their datasheets were not to be had for the check. */
const FAMILIES: [name: string, file: string, pack: string, devices: RegExp][] = [
  ['megaAVR 0', 'mega0.ts', 'ATmega_DFP', /^ATmega(8|16|32|48)0[89]$/],
  // (The ones with 8 pins have other pins for the same function.)
  ['tinyAVR 0, 8 pins', 'tiny0-8.ts', 'ATtiny_DFP', /^ATtiny(2|4)02$/],
  ['tinyAVR 0', 'tiny0.ts', 'ATtiny_DFP', /^ATtiny(2|4|8|16)0[467]$/],
  ['tinyAVR 1, 8 pins', 'tiny1-8.ts', 'ATtiny_DFP', /^ATtiny(2|4)12$/],
  ['tinyAVR 1', 'tiny1.ts', 'ATtiny_DFP', /^ATtiny(2|4|8|16|32)1[467]$/],
  ['tinyAVR 2', 'tiny2.ts', 'ATtiny_DFP', /^ATtiny(4|8|16|32)2[467]$/],
  ...['DA', 'DB', 'DD', 'DU'].map((f): [string, string, string, RegExp] => [`AVR ${f}`, `${f.toLowerCase()}.ts`, 'AVR-Dx_DFP', RegExp(`^AVR\\d+${f}\\d+S?$`)]),
  ...['EA', 'EB'].map((f): [string, string, string, RegExp] => [`AVR ${f}`, `${f.toLowerCase()}.ts`, 'AVR-Ex_DFP', RegExp(`^AVR\\d+${f}\\d+$`)]),
];

/** One name for what the packs call differently from one family to the next, or undefined: not a pin's function. */
function nameOf(instance: string, signal: Record<string, string>): string | undefined {
  const { group, function: how } = signal;
  // (The number of an analog input is only in its function on the newer ones: AINP by AINP3.)
  const index = signal.index ?? (/^AIN/.test(group) ? /\d*$/.exec(how)![0] : '');
  // (Every pin is an event's source: EVAPA0. BREAK is for the maker's debugger.)
  if (/^(PORT|VPORT|CPU$)/.test(instance) || /^EV[AS]P/.test(group)) return undefined;
  const g = `${group}${index}`;
  if (instance === 'RSTCTRL') return g === 'RESET' ? 'RESET' : 'RESET_ALT';
  if (instance === 'SYSCFG') return 'UPDI';
  if (instance === 'VREF' || g === 'VREFA') return 'VREF_VREFA';
  if (instance === 'USB0') return `USB_${g}`;
  if (instance === 'CLKCTRL') return `CLKCTRL_${({ CLKI: 'EXTCLK', CLKO: 'CLKOUT', TOSC1: 'XTAL32K1', TOSC2: 'XTAL32K2' } as Record<string, string>)[g] ?? g}`;
  // (The tinyAVR 0 and 1 count them, in CTRLA; the mega's are letters in the datasheet.)
  const letter = /EVSYSROUTEA/.test(signal.field ?? '') && /^EVOUT(\d)$/.exec(g);
  if (instance === 'EVSYS') return `EVSYS_${letter ? `EVOUT${'ABCDEF'[Number(letter[1])]}` : g}`;
  if (instance === 'CCL') return `CCL_${g.replace(/_OUT\d$/, '_OUT')}`;
  if (/^TCB/.test(instance)) return `${instance}_WO`;
  if (/^DAC/.test(instance)) return `${instance}_OUT`;
  if (/^AC\d/.test(instance)) return `${instance}_${g.replace(/^([PN])(?=\d)/, 'AIN$1').replace(/^OUT\d$/, 'OUT')}`;
  if (/^TCD/.test(instance)) return `${instance}_${g.replace(/\d$/, '')}`;
  if (/^ADC/.test(instance)) return `${instance}_AIN${index}`;
  return `${instance}_${g}`;
}

const TWI0_MEGA0 = [['2', 'SDA'], ['3', 'SCL']].flatMap(([n, line]): [string, string, string][] => [
  [`PA${n}`, `TWI0_${line}`, 'DEFAULT|ALT1'],
  [`PC${n}`, `TWI0_${line}`, 'ALT2'],
  [`PC${n}`, `TWI0_${line}_DUAL`, 'DEFAULT'],
  [`PF${n}`, `TWI0_${line}`, ''],
  [`PF${n}`, `TWI0_${line}_DUAL`, 'ALT1|ALT2'],
]);
/**
 * What the packs have wrong, by the datasheets (the multiplexing tables and the registers): a function of a pad, and its
 * positions, or '' where it isn't there.
 */
const CORRECTIONS: [chips: RegExp, pad: string, fn: string, how: string | undefined][] = [
  // The mega's signals say TWI0's ALT1 is on PC2 and ALT2 on PF2. The registers have ALT1 on PA2 with the second port on
  // PF2, and ALT2 on PC2 with the second port there too.
  ...TWI0_MEGA0.map(([pad, fn, how]): [RegExp, string, string, string] => [/^ATmega/, pad, fn, how]),
  // No reference pin in these packs.
  [/^ATmega/, 'PD7', 'VREF_VREFA', undefined],
  [/^ATtiny(161|321|\d+2[467]$)/, 'PA5', 'VREF_VREFA', undefined],
  // The tinyAVR 0 has no oscillator for a 32 kHz crystal.
  [/^ATtiny\d+0\d$/, 'PB2', 'CLKCTRL_XTAL32K2', ''],
  [/^ATtiny\d+0\d$/, 'PB3', 'CLKCTRL_XTAL32K1', ''],
  // The pack has EVOUTF's second pin as its first.
  [/DD\d+$/, 'PF7', 'EVSYS_EVOUTF', 'ALT1'],
  // With 14 and 20 pins SPI0 has no ALT3: its clock would be on PC0.
  [/DD(14|20)$/, 'PA0', 'SPI0_MOSI', ''],
  [/DD(14|20)$/, 'PA1', 'SPI0_MISO', ''],
  [/DD(14|20)$/, 'PC1', 'SPI0_SS', ''],
  // Two ZCDs with 48 pins, and three only with 64.
  [/DB48$/, 'PA7', 'ZCD2_OUT', ''],
  [/DB48$/, 'PC7', 'ZCD2_OUT', ''],
  // ALT6 is MOSI on PC1 and MISO on PC2. The pack has them the other way around.
  [/EA\d+$/, 'PC1', 'SPI0_MOSI', 'ALT6'],
  [/EA\d+$/, 'PC1', 'SPI0_MISO', 'ALT5'],
  [/EA\d+$/, 'PC2', 'SPI0_MOSI', ''],
  [/EA\d+$/, 'PC2', 'SPI0_MISO', 'ALT6'],
  [/EA\d+$/, 'PC2', 'AC1_AINN3', undefined],
];
/** The 4809 in a DIP is not in the pack. */
const DIP40 =
  '1:PC0 2:PC1 3:PC2 4:PC3 7:PC4 8:PC5 9:PD0 10:PD1 11:PD2 12:PD3 13:PD4 14:PD5 15:PD6 16:PD7 19:PE0 20:PE1 21:PE2 22:PE3 ' +
  '23:PF0 24:PF1 25:PF2 26:PF3 27:PF4 28:PF5 29:PF6 33:PA0 34:PA1 35:PA2 36:PA3 37:PA4 38:PA5 39:PA6 40:PA7';

/** The package codes at the end of a part number. */
const CODES: Record<string, string> = {
  SPDIP28: 'SP', SSOP20: 'SS', SSOP28: 'SS', SOIC14: 'SL', SOIC20: 'SO', SOIC28: 'SO', TSSOP14: 'ST',
  TQFP32: 'PT', TQFP48: 'PT', TQFP64: 'PT', VQFN20: 'REB', VQFN28: 'STX', VQFN32: 'RXB', VQFN48: '6LX', VQFN64: 'MR',
};

/** A variant of a device: one pinout, for several packages on the newer ones ("AVR128DB48-VQFN/TQFP"). */
function packagesOf(device: string, v: Record<string, string>): { name: string; parts: string[] } {
  const code = v.ordercode.slice(device.length + 1);
  const pins = /\d+$/.exec(v.package)![0];
  if (!/^(SPDIP|SSOP|SOIC|TSSOP|V(QF|FQ)N|TQFP)/.test(code)) {
    // ATtiny1616-MNR: the package (M), then the temperature, and the reel.
    const [, letters] = /^(SS|S|M|A|X)[A-Z]*$/.exec(code)!;
    return { name: v.package, parts: [`${device}-${letters}*`] };
  }
  const names = code.split('/').map(n => `${n.replace('VFQN', 'VQFN')}${pins}`);
  const parts = names.map(n => {
    if (!device.startsWith('ATtiny')) return `${device}*${CODES[n]}*`;
    return `${device}-${n === 'SOIC14' ? 'SS' : n.startsWith('SOIC') ? 'S' : n.startsWith('VQFN') ? 'M' : 'X'}*`;
  });
  return { name: names.join('/'), parts };
}

/** What selects a function is the value of its field in PORTMUX. */
function read(file: string, family: string, pinouts: Map<string, string>): Device {
  const xml = readFileSync(file, 'utf8');
  const pads = readPinouts(file, xml, /^(P[A-G]\d|DP|DM)$/, pinouts);
  const values = new Map(elements(xml, 'value-group').map(g => [g.name, elements(g.body, 'value')]));
  const named = (field: string, fn: string) => values.get(`PORTMUX_${field}`) ?? values.get(`PORTMUX_${fieldOf(fn, family)}`) ?? [];
  const device = elements(xml, 'device')[0];
  for (const instance of elements(device.body, 'instance'))
    for (const signal of elements(instance.body, 'signal')) {
      const name = nameOf(instance.name, signal);
      const fns = pads.get(signal.pad);
      if (!name || !fns) continue;
      let how = '';
      const field = /^PORTMUX\.(\w+)\.(\w+)$/.exec(signal.field ?? '');
      // (A LUT's inputs are where they are: its route is that of its output.)
      if (field && !/_IN\d$/.test(name)) {
        // A timer's outputs on a port (PORTB), the value's own name, "USART0_ALT1", or "SPI_ALT" (ALTERNATE).
        const all = named(field[2], name).map(v => v.name);
        const port = `PORT${signal.pad[1]}`;
        const alt = /(?:^|_)ALT(\d?)$/.exec(signal.function);
        if (all.includes(signal.function)) how = signal.function;
        else if (all.includes(port)) how = port;
        else how = !alt ? 'DEFAULT' : all.includes('ALTERNATE') ? 'ALTERNATE' : `ALT${alt[1] || 1}`;
        if (all.length && !all.includes(how)) console.log(`${device.name} ${signal.pad} ${name}: ${how} is not one of ${field[2]}'s values (${all.join(' ')})`);
        // The text of a value has its pins in the newer packs: "SDA: PA2, SCL: PA3. Dual mode: …"
        const caption = named(field[2], name).find(v => v.name === how)?.caption ?? '';
        if (/: P[A-G]\d/.test(caption) && !caption.includes(signal.pad)) console.log(`${device.name} ${name} ${signal.pad}: ${how} is not in "${caption}"`);
        // (The tinyAVR 2's outputs of TCA0 have TCA00 to TCA05 in the register, and TCA0 in the signals.)
        const is = field[1] === 'EVSYSROUTEA' ? field[2].replace(/\d$/, n => 'ABCDEF'[Number(n)]) : field[2];
        if (!fieldOf(name, family).startsWith(is)) throw new Error(`${file}: ${name} by ${is}`);
      }
      // (Each touch line can be an X or a Y.)
      for (const one of name.startsWith('PTC_XY') ? [name.replace('Y', ''), name.replace('X', '')] : [name]) {
        const before = fns.get(one);
        fns.set(one, before === undefined || before === how ? how : `${before}|${how}`);
      }
    }
  for (const [, pad, fn, how] of CORRECTIONS.filter(([chips]) => chips.test(device.name)))
    if (how === '') pads.get(pad)?.delete(fn);
    else pads.get(pad)?.set(fn, how ?? '');
  const packages = elements(xml, 'variant').map(v => ({ ...packagesOf(device.name, v), pinout: samePinout(pinouts, v.pinout) }));
  if (device.name === 'ATmega4809') {
    pinouts.set('DIP40', DIP40);
    packages.push({ name: 'PDIP40', parts: ['ATmega4809-P*'], pinout: 'DIP40' });
  }
  return { name: device.name, pads, packages };
}

/** What is the same is said once: ATtiny1616/3216, AVR32/64/128DB48. (And what ends in S has the same pins.) */
function lineName(names: string[]): string {
  const [, family] = /^(ATmega|ATtiny|AVR)/.exec(names[0])!;
  const rest = names.filter(n => !/S$/.test(n)).map(n => n.slice(family.length));
  const end = family === 'AVR' ? /\D+\d+$/.exec(rest[0])![0] : '';
  return family + rest.map(r => r.slice(0, r.length - end.length)).join('/') + end;
}

const out = new URL('../modules/avr/', import.meta.url);
mkdirSync(out, { recursive: true });
const index: string[] = [];

for (const [name, file, packName, devices] of FAMILIES) {
  const { pack, files } = openPack(packs, packName);
  const pinouts = new Map<string, string>();
  const lines: Device[][] = [];
  const chips = files.filter(f => devices.test(/([^/\\]+)\.atdf$/.exec(f)![1])).map(f => read(f, name, pinouts));
  // Some leave out the route of a function that has only its first pins on that chip.
  for (const { pads } of chips)
    for (const [pad, fns] of pads)
      for (const [fn, how] of fns)
        if (!how) fns.set(fn, chips.map(c => c.pads.get(pad)?.get(fn)).find(h => h === 'DEFAULT') ?? '');
  for (const device of chips) {
    const same = (d: Device) => d.pads.size === device.pads.size && [...d.pads.keys()].every(p => device.pads.has(p)) && alike(d.pads, device.pads);
    const line = lines.find(l => l.every(same));
    if (line) line.push(device);
    else lines.push([device]);
  }
  // A package that one chip of a line has in the packs, the others have too: the packs forget some (the 3216's VQFN).
  for (const line of lines)
    for (const device of line)
      for (const p of line.flatMap(d => d.packages.map(p => ({ ...p, parts: p.parts.map(x => x.replace(d.name, device.name)) }))))
        if (!device.packages.some(q => q.name === p.name) && !/S$/.test(device.name) && p.name !== 'PDIP40') device.packages.push(p);
  index.push(...writeTable(out, microchip('avr-table.ts'), 'avr.ts', { name, file, pack, pinouts, lines: lines.map(l => ({ name: lineName(l.map(d => d.name)), devices: l })) }));
}
writeIndex(out, microchip('avr-table.ts'), 'avr.ts', index);
console.log(`${FAMILIES.length} families, ${index.length} lines`);
