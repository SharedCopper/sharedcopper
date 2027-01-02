// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Compares the chip modules with KiCad's own symbols, both ways: every pin's pad, and every function KiCad lists for it
// (its alternates). Nothing of the symbols is kept: they are CC-BY-SA.
//
//   node chips/scripts/kicad-symbols.ts <symbol libraries>/libs [MCU_ST_STM32G4 ...]
//
// The libraries are what scripts/symlib/fetch.sh makes. Prints what differs, each difference once with how many symbols
// have it, and which chips have a symbol but no module. Not a difference: KiCad leaves a function out of the packages
// that don't bring out the rest of its peripheral, and lists PA9's functions on PA11's pin also where PA9 has its own.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Chip } from '../format.ts';
import { chipOf } from '../modules/index.ts';

const [dir, ...only] = process.argv.slice(2);
if (!dir) throw new Error('usage: kicad-symbols.ts <symbol libraries>/libs [library ...]');

interface Pin {
  number: string;
  name: string;
  alternates: string[];
}

/** The pins of a symbol's text. */
function pinsOf(text: string): Pin[] {
  return text
    .split(/\(pin (?=\w+ \w+\s)/)
    .slice(1)
    .map(pin => ({
      number: /\(number "([^"]*)"/.exec(pin)![1],
      name: /\(name "([^"]*)"/.exec(pin)![1],
      alternates: [...pin.matchAll(/\(alternate "([^"]*)"/g)].map(m => m[1]),
    }));
}
/** What KiCad's names for the pins of an ESP32 or an RP2 are in the datasheets, where that is something else. */
const aliases: Record<string, string> = {
  RXD0: 'U0RXD', TXD0: 'U0TXD', SPICLK_N: 'GPIO48', SPICLK_P: 'GPIO47', QSPI_SS: 'QSPI_CSn', SENSOR_VP: 'GPIO36', SENSOR_VN: 'GPIO39',
  MTD0: 'MTDO', MDTI: 'MTDI', // (misprints, on the ESP32-S2)
  'D+': 'DP', 'D-': 'DM', // (on the AVRs)
  SWDIO: 'SDI_SWDIO', SWCLK: 'SDI_SWCLK', // (on the CH32s)
  SPI_SDO: 'SPI_SO', SPI_SDI: 'SPI_SI', // (on the iCE40s)
};
/** The pad a pin's name says: "PA9/PA11" (PA11, and PA9 by a setting), "IO4", "MTMS", "USB_D-/IO19". */
function padOf(chip: Chip, pin: string): string | undefined {
  const lattice = chip.maker === 'Lattice' && /^(IO[BLRT]_\d+[AB]?|P[LRTB]\d+[A-D])(?![A-Z0-9])/i.exec(pin)?.[1].toUpperCase();
  if (lattice) return lattice;
  const st = /^(?:PA(?:9|10)\/)?(P[A-Z]\d+(_C)?)/.exec(pin)?.[1];
  if (st) return st;
  const parts = pin.replace(/~\{(.*?)\}/, '$1').split('/');
  const own = parts.find(p => chip.pads[p]); // "RESET/PA0"
  if (own) return own;
  for (const part of parts) {
    const name = aliases[part] ?? part.replace(/^IO0?(?=\d+$)/, 'GPIO');
    if (/^GPIO\d+$/.test(name) || chip.pads[name]) return name;
    const is = Object.keys(chip.pads).find(p =>
      name === 'VDD_SPI'
        ? chip.pads[p].config?.startsWith(name)
        : chip.pads[p].functions.some(f => f.name === name || (f.set?.startsWith('IO MUX') && f.set.endsWith(`(${name})`))),
    );
    if (is) return is;
  }
  return undefined;
}
/** WCH's are as its datasheets have them, short on the CH32V003, with the position they are in: "T1CH2N_1", "USART1_TX_2". */
const wch: [RegExp, string][] = [
  [/_\d?$/, ''],
  [/^ADC_(.*)/, 'ADC1_$1'], [/^(SPI|I2C)_(.*)/, '$11_$2'], [/^OTG_FS_(.*)/, 'USBFS_$1'], [/^USBD([MP])$/, 'USB_D$1'],
  [/^(XI|OSCI)$/, 'OSC_IN'], [/^(XO|OSCO)$/, 'OSC_OUT'], [/^N?RST$/, 'SYS_NRST'], [/^MCO$/, 'RCC_MCO'], [/^WKUP$/, 'PWR_WKUP'], [/^TAMPER-RTC$/, 'RTC_TAMPER'],
  [/^(SWDIO|SWIO)$/, 'SDI_SWDIO'], [/^T[I1](?=CH|ETR|BKIN)/, 'TIM1_'], [/^T2(?=CH|ETR|BKIN)/, 'TIM2_'], [/^(TIM\d_CH1)ETR$/, '$1_ETR'],
  [/^U(TX|RX|CK|CTS|RTS)$/, 'USART1_$1'], [/^A(\d)$/, 'ADC1_IN$1'], [/^AETR2$/, 'ADC1_IETR'], [/^AETR$/, 'ADC1_RETR'], [/^(SDA|SCL)$/, 'I2C1_$1'],
  [/^(SCK|MISO|MOSI|NSS)$/, 'SPI1_$1'], [/^OP([PN]\d)$/, 'OPA1_$1'], [/^OPO$/, 'OPA1_OUT'],
];
/** Functions KiCad has from the same data that choose no pin's function: an ADC's or DAC's EXTI trigger. */
const trigger = /^(SD)?(ADC|DAC)\d?_EXTI/;

const found = new Map<string, string[]>();
const differs = (what: string, where: string) => found.set(what, [...(found.get(what) ?? []), where]);
/** Each line's functions by pad, here and in all of KiCad's symbols for it. */
const ourFns = new Map<string, string>();
const theirFns = new Set<string>();
const unknown: string[] = [];
let symbols = 0;
let pins = 0;
let functions = 0;

const libs = only.length ? only.map(l => `${l}.json`) : readdirSync(dir).filter(f => /^(MCU_(ST_STM32|RaspberryPi|Espressif|Nordic|Microchip_(SAM[DELC]|ATmega|ATtiny|AVR)|WCH_RiscV)|RF_Module\.|FPGA_Lattice)/.test(f));
for (const file of libs) {
  const lib: { symbols: Record<string, string> } = JSON.parse(readFileSync(join(dir, file), 'utf8'));
  for (const [symbol, text] of Object.entries(lib.symbols)) {
    if (/_\d+-|_[A-Z]-[A-Z]/.test(symbol)) continue; // STM32G431C_6-8-B_Ux: what the parts are made from
    if (file === 'RF_Module.json' && !symbol.startsWith('ESP32')) continue;
    const is = await chipOf(symbol);
    if (!is) {
      unknown.push(symbol);
      continue;
    }
    symbols++;
    const base = /\(extends "([^"]*)"\)/.exec(text)?.[1];
    const theirs = pinsOf(base ? lib.symbols[base] : text);
    const die = is.chip.sources.find(s => s.title === 'STM32_open_pin_data')?.revision ?? is.chip.name;
    const numbers = new Set(theirs.map(p => p.number));
    const instances = new Set(Object.values(is.chip.pads).flatMap(p => p.functions.map(f => f.name.split('_')[0])));
    for (const [pin, pads] of Object.entries(is.pkg.pins)) if (!numbers.has(pin)) differs(`${die} ${is.pkg.name}: KiCad has no pin ${pin} (${pads})`, symbol);
    for (const { number, name, alternates } of theirs) {
      const pads = is.pkg.pins[number]?.split(' ');
      const pad = padOf(is.chip, name);
      if (!pads) {
        if (pad) differs(`${die} ${is.pkg.name}: no pin ${number}, KiCad's ${name}`, symbol);
        continue;
      }
      pins++;
      if (!pad && !pads.some(p => is.pkg.taken?.[p])) differs(`${die} ${is.pkg.name} pin ${number}: ${pads}, and KiCad's name for it (${name}) says nothing`, symbol);
      // (KiCad names a pin after one of its pads)
      const own = pads.map(p => p.replace(/(?<=\d)-.*/, ''));
      if (pad && !own.includes(pad)) differs(`${die} ${is.pkg.name} pin ${number}: ${pads}, in KiCad ${name}`, symbol);
      const here = new Map(own.map((p, i) => [p, new Set(is.chip.pads[pads[i]].functions.map(f => f.name))]));
      for (const a of alternates) {
        functions++;
        // "I2C2_SCL (PA9)" where the pin has several pads, and "PA9" for that pad as a GPIO
        const [, called, of = pad ?? own[0]] = /^(\S+)(?: \((P[A-Z]\d+)\))?$/.exec(a) ?? [];
        const fn = is.chip.maker === 'WCH' ? wch.reduce((name, [from, to]) => name?.replace(from, to), called) : called?.replace(/^GBIN\d$/, '$&_IN');
        // (A symbol of WCH's is for several chips, and has what any of them has.)
        if (is.chip.maker === 'WCH' && fn && !instances.has(fn.split('_')[0])) continue;
        if (!fn || fn === 'NC' || trigger.test(fn) || fn.replace(/^IO(?=\d+$)/, 'GPIO') === of || here.has(fn)) continue;
        theirFns.add(`${is.chip.name} ${die} ${of} ${fn}`);
        if (here.get(of)?.has(fn)) continue;
        const elsewhere = Object.values(is.pkg.pins).some(at => at.split(' ').includes(of) || at.split(' ').some(x => x.startsWith(`${of}-`)));
        if (!here.has(of) && elsewhere) continue;
        differs(`${die} ${of}: no ${fn}, KiCad has it`, symbol);
      }
      if (alternates.length && is.chip.maker === 'STMicroelectronics') // (the others' symbols have next to none)
        for (const [p, fns] of here) for (const f of fns) ourFns.set(`${is.chip.name} ${die} ${p} ${f}`, symbol);
    }
  }
}
for (const [key, symbol] of ourFns) {
  const [, die, pad, fn] = key.split(' ');
  if (!theirFns.has(key) && !/^(GPIO|GPIO_IN|EXTI\d+)$/.test(fn)) differs(`${die} ${pad}: ${fn}, not in KiCad`, symbol);
}
for (const [what, where] of [...found].sort()) console.log(`${what} (${where.length}: ${where[0]})`);
console.log(`${symbols} symbols, ${pins} pins, ${functions} alternates compared: ${found.size} differences`);
console.log(`no module: ${unknown.length} symbols: ${[...new Set(unknown.map(s => s.replace(/-.*/, '')))].join(' ')}`);
