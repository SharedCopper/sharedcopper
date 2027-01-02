// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Makes the tables of the classic AVRs (chips/modules/avr-classic/). What each pin does is from the datasheets' tables,
// as datasheet-tables.py reads them (chips/test/datasheets/): Microchip's device packs have it for some of these chips
// only, and with gaps. The chips, their packages, and most pinouts are from the packs (see atdf.ts).
//
//   node chips/scripts/avr-classic-table.ts <folder with the unpacked packs, each in <name>_DFP>

import { mkdirSync, readFileSync } from 'node:fs';
import { read } from '../test/tables.ts';
import { elements, microchip, openPack, readPinouts, samePinout } from './atdf.ts';
import { type Device, type Pads, writeIndex, writeTable } from './table.ts';

const [packs] = process.argv.slice(2);
if (!packs) throw new Error('usage: avr-classic-table.ts <folder with the packs>');

interface Made {
  name: string;
  file: string;
  /** Its table in test/datasheets/. */
  table: string;
  pack: string;
  /** Chips with the same pins and functions are one line; and what a line lacks. */
  lines: [name: string, devices: RegExp, lacks?: RegExp][];
  /** Pinouts that the pack doesn't have, from the datasheet's figures, by the packages they are for. */
  pinouts?: [packages: RegExp, pins: string][];
}

// What is on both of the two pads with the crystal, where that has pads of its own.
const XTAL = { XTAL1: ['CLOCK_XTAL1', 'CLOCK_CLKI'], XTAL2: ['CLOCK_XTAL2'] };
const TQFP64_USB =
  '1:PE6 2:PE7 4:DM 5:DP 9:PE3 10:PB0 11:PB1 12:PB2 13:PB3 14:PB4 15:PB5 16:PB6 17:PB7 18:PE4 19:PE5 23:XTAL2 24:XTAL1 25:PD0 ' +
  '26:PD1 27:PD2 28:PD3 29:PD4 30:PD5 31:PD6 32:PD7 33:PE0 34:PE1 35:PC0 36:PC1 37:PC2 38:PC3 39:PC4 40:PC5 41:PC6 42:PC7 ' +
  '43:PE2 44:PA7 45:PA6 46:PA5 47:PA4 48:PA3 49:PA2 50:PA1 51:PA0 54:PF7 55:PF6 56:PF5 57:PF4 58:PF3 59:PF2 60:PF1 61:PF0';
const QFN32_USB =
  '1:XTAL1 2:PC0 5:PC2 6:PD0 7:PD1 8:PD2 9:PD3 10:PD4 11:PD5 12:PD6 13:PD7 14:PB0 15:PB1 16:PB2 17:PB3 18:PB4 19:PB5 ' +
  '20:PB6 21:PB7 22:PC7 23:PC6 24:PC1 25:PC5 26:PC4 29:DP 30:DM';
const TINY_14 = '2:PB0 3:PB1 4:PB3 5:PB2 6:PA7 7:PA6 8:PA5 9:PA4 10:PA3 11:PA2 12:PA1 13:PA0';
const TINY_14_IN_20 = '1:PA4 2:PA3 3:PA2 4:PA1 5:PA0 11:PB0 12:PB1 13:PB3 14:PB2 15:PA7 16:PA6 20:PA5';

const FAMILIES: Made[] = [
  {
    name: 'ATmega48 to ATmega328P', file: 'mega328.ts', table: 'atmega328p', pack: 'ATmega_DFP',
    lines: [['ATmega48/88/168/328', /^ATmega(48|88|168|328)(A|P|PA)?$/]],
  },
  { name: 'ATmega328PB', file: 'mega328pb.ts', table: 'atmega328pb', pack: 'ATmega_DFP', lines: [['ATmega328PB', /^ATmega328PB$/]] },
  { name: 'ATmega48PB to ATmega168PB', file: 'mega168pb.ts', table: 'atmega168pb', pack: 'ATmega_DFP', lines: [['ATmega48PB/88PB/168PB', /^ATmega(48|88|168)PB$/]] },
  { name: 'ATmega8', file: 'mega8.ts', table: 'atmega8', pack: 'ATmega_DFP', lines: [['ATmega8', /^ATmega8A?$/]] },
  { name: 'ATmega16 and ATmega32', file: 'mega32.ts', table: 'atmega32', pack: 'ATmega_DFP', lines: [['ATmega16/32', /^ATmega(16|32)A?$/]] },
  {
    name: 'ATmega164 to ATmega1284P', file: 'mega1284.ts', table: 'atmega1284', pack: 'ATmega_DFP',
    lines: [
      // (the third timer)
      ['ATmega164/324/644', /^ATmega(164|324|644)(A|P|PA)?$/, /^TC3_/],
      ['ATmega1284', /^ATmega1284P?$/],
    ],
  },
  { name: 'ATmega64 and ATmega128', file: 'mega128.ts', table: 'atmega128', pack: 'ATmega_DFP', lines: [['ATmega64/128', /^ATmega(64|128)A?$/]] },
  {
    name: 'ATmega640 to ATmega2561', file: 'mega2560.ts', table: 'atmega2560', pack: 'ATmega_DFP',
    lines: [['ATmega640/1280/2560', /^ATmega(640|1280|2560)$/], ['ATmega1281/2561', /^ATmega(1281|2561)$/]],
  },
  { name: 'ATmega16U4 and ATmega32U4', file: 'mega32u4.ts', table: 'atmega16u4', pack: 'ATmega_DFP', lines: [['ATmega16U4/32U4', /^ATmega(16|32)U4$/]] },
  {
    name: 'ATmega8U2 to ATmega32U2, and AT90USB82 and 162', file: 'mega32u2.ts', table: 'atmega16u2', pack: 'ATmega_DFP',
    lines: [['ATmega8U2/16U2/32U2', /^ATmega(8|16|32)U2$/], ['AT90USB82/162', /^AT90USB(8|16)2$/]],
    pinouts: [[/32$/, QFN32_USB]],
  },
  {
    name: 'AT90USB646 to AT90USB1287', file: 'usb1286.ts', table: 'at90usb1286', pack: 'ATmega_DFP',
    lines: [['AT90USB646/647/1286/1287', /^AT90USB(64|128)[67]$/]],
    pinouts: [[/64$/, TQFP64_USB]],
  },
  { name: 'ATmega169 to ATmega649', file: 'mega169.ts', table: 'atmega169a', pack: 'ATmega_DFP', lines: [['ATmega169/329/649', /^ATmega(169|329|649)(A|P|PA)?$/]] },
  { name: 'ATmega16M1 to ATmega64M1', file: 'mega64m1.ts', table: 'atmega16m1', pack: 'ATmega_DFP', lines: [['ATmega16M1/32M1/64M1', /^ATmega(16|32|64)M1$/]] },
  { name: 'AT90CAN32 to AT90CAN128', file: 'can128.ts', table: 'at90can128', pack: 'ATmega_DFP', lines: [['AT90CAN32/64/128', /^AT90CAN(32|64|128)$/]] },
  {
    name: 'ATtiny4 to ATtiny10', file: 'tiny10.ts', table: 'attiny10', pack: 'ATtiny_DFP',
    lines: [['ATtiny4/9', /^ATtiny[49]$/, /^ADC_/], ['ATtiny5/10', /^ATtiny(5|10)$/]],
  },
  { name: 'ATtiny102 and ATtiny104', file: 'tiny104.ts', table: 'attiny102', pack: 'ATtiny_DFP', lines: [['ATtiny102', /^ATtiny102$/], ['ATtiny104', /^ATtiny104$/]] },
  { name: 'ATtiny13', file: 'tiny13.ts', table: 'attiny13a', pack: 'ATtiny_DFP', lines: [['ATtiny13', /^ATtiny13A?$/]] },
  { name: 'ATtiny20', file: 'tiny20.ts', table: 'attiny20', pack: 'ATtiny_DFP', lines: [['ATtiny20', /^ATtiny20$/]] },
  {
    name: 'ATtiny24 to ATtiny84', file: 'tiny84.ts', table: 'attiny24a', pack: 'ATtiny_DFP',
    lines: [['ATtiny24/44/84', /^ATtiny[248]4A?$/]],
    pinouts: [[/14$/, TINY_14], [/FN20$|MLF20$/, TINY_14_IN_20]],
  },
  {
    name: 'ATtiny2313 and ATtiny4313', file: 'tiny2313.ts', table: 'attiny2313a', pack: 'ATtiny_DFP',
    lines: [['ATtiny2313', /^ATtiny2313$/, /^PCINT([89]|1\d)$/], ['ATtiny2313A/4313', /^ATtiny(2313A|4313)$/]],
    pinouts: [
      [/(DIP|SOIC)20/, '1:PA2 2:PD0 3:PD1 4:PA1 5:PA0 6:PD2 7:PD3 8:PD4 9:PD5 11:PD6 12:PB0 13:PB1 14:PB2 15:PB3 16:PB4 17:PB5 18:PB6 19:PB7'],
      [/(MLF|QFN)20/, '1:PD1 2:PA1 3:PA0 4:PD2 5:PD3 6:PD4 7:PD5 9:PD6 10:PB0 11:PB1 12:PB2 13:PB3 14:PB4 15:PB5 16:PB6 17:PB7 19:PA2 20:PD0'],
    ],
  },
  { name: 'ATtiny25 to ATtiny85', file: 'tiny85.ts', table: 'attiny25', pack: 'ATtiny_DFP', lines: [['ATtiny25/45/85', /^ATtiny[248]5$/]] },
  {
    name: 'ATtiny261 to ATtiny861', file: 'tiny861.ts', table: 'attiny261a', pack: 'ATtiny_DFP',
    lines: [['ATtiny261/461/861', /^ATtiny[248]61A?$/]],
    pinouts: [
      [/20$/, '1:PB0 2:PB1 3:PB2 4:PB3 7:PB4 8:PB5 9:PB6 10:PB7 11:PA7 12:PA6 13:PA5 14:PA4 17:PA3 18:PA2 19:PA1 20:PA0'],
      [/32$/, '2:PB3 7:PB4 8:PB5 10:PB6 11:PB7 13:PA7 14:PA6 15:PA5 17:PA4 22:PA3 23:PA2 25:PA1 26:PA0 30:PB0 31:PB1 32:PB2'],
    ],
  },
  { name: 'ATtiny40', file: 'tiny40.ts', table: 'attiny40', pack: 'ATtiny_DFP', lines: [['ATtiny40', /^ATtiny40$/]] },
  { name: 'ATtiny441 and ATtiny841', file: 'tiny841.ts', table: 'attiny441', pack: 'ATtiny_DFP', lines: [['ATtiny441/841', /^ATtiny[48]41$/]] },
  { name: 'ATtiny48 and ATtiny88', file: 'tiny88.ts', table: 'attiny48', pack: 'ATtiny_DFP', lines: [['ATtiny48/88', /^ATtiny[48]8$/]] },
  {
    name: 'ATtiny87 and ATtiny167', file: 'tiny167.ts', table: 'attiny167', pack: 'ATtiny_DFP',
    lines: [['ATtiny87/167', /^ATtiny(8|16)7$/]],
    pinouts: [
      [/20$/, '1:PA0 2:PA1 3:PA2 4:PA3 7:PA4 8:PA5 9:PA6 10:PA7 11:PB7 12:PB6 13:PB5 14:PB4 17:PB3 18:PB2 19:PB1 20:PB0'],
      [/32$/, '3:PA3 9:PA4 10:PA5 11:PA6 12:PA7 14:PB7 15:PB6 18:PB5 19:PB4 25:PB3 26:PB2 27:PB1 28:PB0 29:PA0 30:PA1 31:PA2'],
    ],
  },
  {
    name: 'ATtiny828', file: 'tiny828.ts', table: 'attiny828', pack: 'ATtiny_DFP',
    lines: [['ATtiny828', /^ATtiny828$/]],
    pinouts: [
      [/32$/, '1:PC2 2:PC3 3:PC4 6:PC5 7:PC6 8:PC7 9:PA0 10:PA1 11:PA2 12:PA3 13:PA4 14:PA5 15:PA6 16:PA7 17:PB0 19:PB1 20:PB2 22:PB3 23:PB4 24:PB5 25:PB6 26:PB7 27:PD0 28:PD1 29:PD2 30:PD3 31:PC0 32:PC1'],
    ],
  },
  {
    name: 'ATtiny1634', file: 'tiny1634.ts', table: 'attiny1634', pack: 'ATtiny_DFP',
    lines: [['ATtiny1634', /^ATtiny1634$/]],
    pinouts: [
      [/SOIC20/, '1:PB0 2:PA7 3:PA6 4:PA5 5:PA4 6:PA3 7:PA2 8:PA1 9:PA0 12:PC5 13:PC4 14:PC3 15:PC2 16:PC1 17:PC0 18:PB3 19:PB2 20:PB1'],
      [/QFN20/, '1:PA6 2:PA5 3:PA4 4:PA3 5:PA2 6:PA1 7:PA0 10:PC5 11:PC4 12:PC3 13:PC2 14:PC1 15:PC0 16:PB3 17:PB2 18:PB1 19:PB0 20:PA7'],
    ],
  },
];

/**
 * Where a table in a datasheet is wrong, or has less than the rest of it (its figure of the pins, or the registers): a
 * pad's functions to take away, and to add.
 */
const CORRECTIONS: [table: string, pad: string, not: string, and: string][] = [
  ['atmega328pb', 'PD0', 'USART1_RXD', 'USART0_RXD'],
  ['atmega328pb', 'PB5', 'USART0_XCK', 'USART1_XCK'],
  ['atmega328pb', 'PB7', '', 'PCINT7'],
  ['atmega328pb', 'PD2', '', 'PCINT18'],
  // (its second SPI is the 328PB's)
  ['atmega168pb', 'PC0', 'SPI1_MISO', ''],
  ['atmega168pb', 'PC1', 'SPI1_SCK', ''],
  ['atmega168pb', 'PB7', '', 'PCINT7'],
  ['atmega168pb', 'PC5', '', 'PCINT13'],
  // The inverted outputs have a line above them, which the text doesn't.
  ['atmega16u4', 'PB5', 'TC4_OC4B', 'TC4_OC4B_N'],
  ['atmega16u4', 'PC6', 'TC4_OC4A', 'TC4_OC4A_N'],
  ['atmega16u4', 'PD6', 'TC4_OC4D', 'TC4_OC4D_N'],
  ['atmega16u2', 'PC2', '', 'AC_AIN2'],
  ['atmega16u2', 'PD4', '', 'AC_AIN3'],
  ['atmega16u2', 'PD5', '', 'AC_AIN4'],
  ['atmega16u2', 'PD6', '', 'AC_AIN5'],
  ['atmega16u2', 'PD7', '', 'AC_AIN6'],
  ['at90usb1286', 'PE4', 'TC2_TOSC2', 'TC2_TOSC1'],
  // (Timer 0 is the one with a crystal of its own)
  ['atmega128', 'PG3', 'TC2_TOSC2', 'TC0_TOSC2'],
  ['atmega128', 'PG4', 'TC2_TOSC1', 'TC0_TOSC1'],
  ['attiny261a', 'PA0', 'USI_DI USI_SDA', 'USI_DI* USI_SDA*'],
  ['attiny261a', 'PA1', 'USI_DO', 'USI_DO*'],
  ['attiny261a', 'PA2', 'USI_USCK USI_SCL', 'USI_USCK* USI_SCL*'],
  ['attiny102', 'PB1', '', 'USART0_XCK'],
  // (of the two crystal pads here, only the figure says this)
  ['atmega169a', 'XTAL1', '', 'TC2_TOSC1'],
  ['atmega169a', 'XTAL2', '', 'TC2_TOSC2'],
];

/** Peripherals that the registers number, and the tables don't; or the other way around. */
const NUMBERS: [table: RegExp, from: string, to: string][] = [
  [/^atmega(328p|168pb|169a)$/, 'USART_', 'USART0_'],
  [/^atmega168pb$/, 'TWI0_', 'TWI_'],
];

/** Pads that the tables leave out, as they have no other function. */
const ONLY_GPIO = ['atmega168pb PE1'];

/** What puts a function in its second place, where there is a bit for it: in the register's words. */
const SECOND: [table: RegExp, fn: RegExp, bit: string][] = [
  [/^attiny441$/, /^SPI_/, 'REMAP.SPIMAP'],
  [/^attiny441$/, /^USART0_[TR]XD$/, 'REMAP.U0MAP'],
  [/^attiny102$/, /^TC0_/, 'GTCCR.REMAP'],
  [/^attiny(167|261a)$/, /^USI_/, 'USIPP.USIPOS'],
  [/^atmega16m1$/, /^SPI_/, 'MCUCR.SPIPS'],
];

/** The pads of a family by its datasheet: function -> what selects it ("REMAP.SPIMAP=1"). */
function padsOf(table: string): Pads {
  const pads: Pads = new Map();
  const rows = new Map(read(table).map(([pad, ...fns]) => [pad, fns]));
  for (const [pad, fns] of [...Object.entries(XTAL), ['ADC6', ['ADC_ADC6']], ['ADC7', ['ADC_ADC7']]] as [string, string[]][]) rows.set(pad, [...fns]);
  rows.set('DP', ['USB_DP']).set('DM', ['USB_DM']);
  for (const [, pad, not, and] of CORRECTIONS.filter(([t]) => t === table)) {
    const fns = rows.get(pad)!;
    for (const f of not.split(' ').filter(Boolean)) {
      if (!fns.includes(f)) throw new Error(`${table} ${pad} has no ${f}`);
      fns.splice(fns.indexOf(f), 1);
    }
    for (const f of and.split(' ').filter(Boolean)) {
      if (fns.includes(f)) throw new Error(`${table} ${pad} has ${f}`);
      fns.push(f);
    }
  }
  for (const [, from, to] of NUMBERS.filter(([t]) => t.test(table)))
    for (const [pad, fns] of rows) rows.set(pad, fns.map(f => (f.startsWith(from) ? to + f.slice(from.length) : f)));
  const moved = new Set([...rows.values()].flat().filter(f => f.endsWith('*')));
  for (const [pad, all] of rows) {
    const how = new Map<string, string>();
    for (const entry of all) {
      const fn = entry.replace('*', '');
      const output = /^TOCC_(TOCC(\d))$/.exec(fn);
      if (output) {
        // Any output of a timer on these, or on a 441 and 841 the A outputs on the odd ones and the B outputs on the others.
        const timers = table === 'attiny828' ? ['0A', '0B', '1A', '1B'] : ['0', '1', '2'].map(t => `${t}${Number(output[2]) % 2 ? 'A' : 'B'}`);
        for (const t of timers) how.set(`TC${t[0]}_OC${t}`, `TOCPMSA.${output[1]}=OC${t}`);
        continue;
      }
      const bit = SECOND.find(([t, f]) => t.test(table) && f.test(fn))?.[2];
      // (Of a timer with this bit, only the functions with a second place.)
      how.set(fn, bit && moved.has(`${fn}*`) ? `${bit}=${entry.endsWith('*') ? 1 : 0}` : '');
    }
    pads.set(pad, how);
  }
  return pads;
}

/** ATmega328P-AU, ATmega8L-8AU, ATtiny45V-10PU: the speed can be any, and the last letters are the temperature and the reel. */
function partsOf(device: string, code: string): string[] {
  const [, kind, speed, letters] = /^(\w*)-(\d*)(MA|MM|MC|CC|TS|SS|[A-Z])/.exec(code.replace(/^ATMEGA8A/, ''))!;
  // (KiCad's symbols leave the speed out, or not.)
  const all = [...new Set(['', speed.replace(/./g, '?')])].map(s => `${device}${kind}-${s}${letters}*`);
  // (The packs have the ATtiny45 and 85 only as "V".)
  return /^ATtiny[48]5$/.test(device) ? all.flatMap(p => [p, p.replace('V', '')]) : all;
}

/** Parts that the packs leave out, and other chips of the family have. */
const ALSO: Record<string, [pkg: string, codes: string[]][]> = {
  ATtiny44: [['PDIP14', ['-20PU', 'V-10PU']]],
  ATtiny84: [['PDIP14', ['-20PU', 'V-10PU']]],
  ATtiny461A: [['PDIP20', ['-PU']]],
};

const PAD = /^(P[A-L]\d|ADC\d+|XTAL[12]|D[PM]|D[+-])$/;
/** (What the head of each table says it is from.) */
const SCRIPT = { name: 'avr-classic-table.ts', functions: "Microchip's datasheets (chips/test/datasheets/)" };
const out = new URL('../modules/avr-classic/', import.meta.url);
mkdirSync(out, { recursive: true });
const index: string[] = [];

for (const family of FAMILIES) {
  const { pack, files } = openPack(packs, family.pack);
  const pinouts = new Map<string, string>();
  const functions = padsOf(family.table);

  const lines = family.lines.map(([name, devices, lacks]) => ({
    name,
    devices: files.filter(f => devices.test(/([^/\\]+)\.atdf$/.exec(f)![1])).map((file): Device => {
      const device = /([^/\\]+)\.atdf$/.exec(file)![1];
      const xml = readFileSync(file, 'utf8').replace(/pad="D([+-])"/g, (_, d) => `pad="D${d === '+' ? 'P' : 'M'}"`);
      // (A pinout of the ATmega32A has XTAL1 and XTAL2 the wrong way around.)
      const own = new Map<string, string>();
      readPinouts(file, device === 'ATmega32A' ? xml.replace(/"XTAL([12])"/g, (_, n) => `"XTAL${3 - n}"`) : xml, PAD, own);
      const packages: Device['packages'] = [];
      const also = (ALSO[device] ?? []).flatMap(([name, codes]) => codes.map(c => ({ package: name, ordercode: device + c, pinout: name })));
      for (const v of [...elements(xml, 'variant'), ...also]) {
        const code = device === 'ATmega8A' ? v.ordercode.slice(8) : v.ordercode.trim().slice(device.length);
        // (and the 8A has its packages mixed up)
        const name = device === 'ATmega8A' ? { A: 'TQFP32', M: 'QFN32', P: 'PDIP28' }[code[1]]! : v.package;
        // (The ATmega2560's ball grid has misprints, and is the ATmega640's and 1280's.)
        const grid = device === 'ATmega2560' && name === 'CBGA100' ? pinouts.get('mega2560 CBGA100') : undefined;
        const pins = grid ?? family.pinouts?.find(([p]) => p.test(name))?.[1] ?? own.get(device === 'ATmega8A' && name === 'PDIP28' ? 'PDIP28' : v.pinout);
        if (!pins) throw new Error(`${device} ${name}: no pinout`);
        const key = `${family.file.slice(0, -3)} ${name}`;
        pinouts.set(pinouts.get(key) === undefined || pinouts.get(key) === pins ? key : `${key} ${device}`, pins);
        const pinout = samePinout(pinouts, pinouts.get(key) === pins ? key : `${key} ${device}`);
        const there = packages.find(p => p.name === name) ?? { name, pinout, parts: [] };
        if (!packages.includes(there)) packages.push(there);
        there.parts.push(...partsOf(device, code).filter(p => !there.parts.includes(p)));
      }
      const used = new Set(packages.flatMap(p => pinouts.get(p.pinout)!.split(' ').map(x => x.split(':')[1])));
      const pads: Pads = new Map();
      for (const pad of used) {
        const fns = functions.get(pad);
        if (!fns && !ONLY_GPIO.includes(`${family.table} ${pad}`)) throw new Error(`${device}: ${pad} is not in ${family.table}`);
        pads.set(pad, new Map([...(fns ?? [])].filter(([f]) => !lacks?.test(f))));
      }
      return { name: device, pads, packages };
    }),
  }));
  index.push(...writeTable(out, microchip(SCRIPT), 'avr-classic.ts', { ...family, pack, pinouts, lines }));
}
writeIndex(out, microchip(SCRIPT), 'avr-classic.ts', index);
console.log(`${FAMILIES.length} families, ${index.length} lines`);
