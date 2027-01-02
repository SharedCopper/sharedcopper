// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Lattice's ECP5 and ECP5-5G. A table for each size of die (ecp5/, made by chips/scripts/fpga-table.ts), and the rules
// here, the same for all of them. The dedicated pins are here too: a package has them in the same place for every die.

import { type Chip, type Fn, instanceOf, matcher, type Package, type Pad } from '../format.ts';
import { type Family, kindsFor, LOGIC } from './fpga.ts';

export type { Family };

/** A pair's two functions, in every bank: on the left and right sides each four pads have two pairs, AB and CD. */
const pairs = (sides: string, fn: string) => sides.split(' ').map(s => `P${s[0]}#${s.slice(1)}_${fn}`).join(' ');
const numbered = (pattern: string, count: number) => Object.fromEntries(Array.from({ length: count }, (_, n) => [`DQ${n}`, pattern]));

const KINDS: Chip['kinds'] = {
  ...LOGIC,
  Clock: { IN: 'PCLKT#_# GR_PCLK#_#', OUT: 'GPIO' },
  'PLL clock': { IN: 'ULC_GPLL#T_IN URC_GPLL#T_IN LLC_GPLL#T_IN LRC_GPLL#T_IN' },
  'LVDS input': { P: pairs('LAB LCD RAB RCD', 'RXP'), N: pairs('LAB LCD RAB RCD', 'RXN') },
  'LVDS output': { P: pairs('LAB LCD RAB RCD TAB BAB', 'TXP'), N: pairs('LAB LCD RAB RCD TAB BAB', 'TXN') },
  'LVDS clock': { P: pairs('LAB LCD RAB RCD', 'PCLKT#_#'), N: pairs('LAB LCD RAB RCD', 'PCLKC#_#') },
  // Eight bits of a memory's data, with their strobe.
  'DDR3 byte': { DQS_P: 'LDQ#_DQS RDQ#_DQS', DQS_N: 'LDQ#_DQSN RDQ#_DQSN', ...numbered('LDQ#_DQ RDQ#_DQ', 8), DM: 'LDQ#_DQ RDQ#_DQ' },
  'DDR3 reference': { VREF: 'VREF1_#' },
  Flash: { CLK: 'MSPI_MCLK', CS: 'MSPI_CSSPIN', D0: 'MSPI_MOSI', D1: 'MSPI_MISO', D2: 'MSPI_IO2', D3: 'MSPI_IO3' },
  JTAG: { TCK: 'JTAG_TCK', TMS: 'JTAG_TMS', TDI: 'JTAG_TDI', TDO: 'JTAG_TDO' },
  SerDes: { TXP: 'D#CH#_HDTXP', TXN: 'D#CH#_HDTXN', RXP: 'D#CH#_HDRXP', RXN: 'D#CH#_HDRXN' },
  'SerDes clock': { P: 'D#_REFCLKP', N: 'D#_REFCLKN' },
};
/** Instances that are several pins, each for a use of its own. */
const SHARED = { 'PCLKT#': '', GR: '', ULC: '', URC: '', LLC: '', LRC: '', VREF1: '' };

/** The clock for the flash and the JTAG port, in the order of DEDICATED. */
const CONFIGURATION: Record<string, Fn> = {
  CCLK: { name: 'MSPI_MCLK', set: 'USRMCLK' },
  TCK: { name: 'JTAG_TCK' },
  TMS: { name: 'JTAG_TMS' },
  TDI: { name: 'JTAG_TDI' },
  TDO: { name: 'JTAG_TDO' },
};
/** A SerDes dual's pads in the order of DEDICATED: two channels, and the reference clock. */
const SERDES = ['HDTXP0_D#CH0', 'HDTXN0_D#CH0', 'HDRXP0_D#CH0', 'HDRXN0_D#CH0', 'HDTXP0_D#CH1', 'HDTXN0_D#CH1', 'HDRXP0_D#CH1', 'HDRXN0_D#CH1', 'REFCLKP_D#', 'REFCLKN_D#'];
/** Those pads' pins, from Lattice's pinout files: the configuration's, dual 0's, and dual 1's, which the smallest die lacks. */
const DEDICATED: Record<string, [string, string?, string?]> = {
  'TQFP-144': ['54 63 64 61 60'],
  'caBGA-256': ['N9 T10 T11 R11 M10'],
  'csfBGA-285': ['U16 U13 V13 T13 V14', 'V12 V11 V9 V8 V3 V2 V6 V5 U1 T1'],
  'caBGA-381': ['U3 T5 U5 R5 V4', 'W4 W5 Y5 Y6 W8 W9 Y7 Y8 Y11 Y12', 'W13 W14 Y14 Y15 W17 W18 Y16 Y17 Y19 W20'],
  'caBGA-554': ['AE3 AD5 AE5 AC5 AB5', 'AD7 AD8 AF6 AF7 AD10 AD11 AF9 AF10 AF12 AF13', 'AD16 AD17 AF15 AF16 AD19 AD20 AF18 AF19 AF21 AF22'],
  'caBGA-756': ['AM3 AK5 AM5 AJ5 AG5', 'AK9 AK10 AM8 AM9 AK12 AK13 AM11 AM12 AM14 AM15', 'AK18 AK19 AM17 AM18 AK21 AK22 AM20 AM21 AM23 AM24'],
};

/** The pins that read the configuration from the flash, by Lattice's name for them. */
const MASTER: Record<string, string> = { CSSPIN: 'MSPI_CSSPIN', MOSI: 'MSPI_MOSI', MISO: 'MSPI_MISO', IO2: 'MSPI_IO2', IO3: 'MSPI_IO3' };
const LOADS = 'Used to load the configuration from the flash.';
const EMULATED = 'Not a true LVDS output: it needs three resistors (LVDS25E).';

/** One pad from the table: "PL26C bank:6 dqs:LDQ32 PCLKT6_0". */
function padOf(row: string): [string, Pad] {
  const [name, ...words] = row.split(' ');
  const is = (key: string) => words.find(w => w.startsWith(`${key}:`))?.slice(key.length + 1);
  const special = words.filter(w => !w.includes(':'));
  const bank = `bank ${is('bank')}`;
  const [, side, , letter] = /^P([LRTB])(\d+)([A-D])$/.exec(name)!;
  const true_ = letter === 'A' || letter === 'C';
  const pair = name.slice(0, -1) + (letter <= 'B' ? 'AB' : 'CD');
  const wide = side === 'L' || side === 'R';
  const functions: Fn[] = [{ name: 'GPIO' }];

  for (const s of special) {
    if (MASTER[s]) functions.push({ name: MASTER[s], avoid: '' });
    else if (/^(PCLKT|VREF1|[UL][LR]C_GPLL\dT)/.test(s)) functions.push({ name: s });
    else if (s.startsWith('GR_PCLK')) functions.push({ name: s, avoid: 'Gets to the clock network by general routing, which is slower.' });
    if (/^PCLK[TC]/.test(s) && wide) functions.push({ name: `${pair}_${s}` });
  }
  if (wide) functions.push({ name: `${pair}_RX${true_ ? 'P' : 'N'}` });
  functions.push({ name: `${pair}_TX${true_ ? 'P' : 'N'}`, voltage: '2.5 V', ...(!(wide && letter <= 'B') && { avoid: EMULATED }) });
  const [, edge, strobe, group] = /^([LR])DQ(SN?)?(\d+)$/.exec(is('dqs') ?? '') ?? [];
  // A memory's data is compared with the bank's reference, which comes in on one of its pins.
  const reference = `the VREF1 pin of ${bank}`;
  if (group) functions.push({ name: `${edge}DQ${group}_DQ${strobe ?? ''}`, voltage: '1.5 V', takes: { [reference]: 'DDR3' } });
  if (special.some(s => s.startsWith('VREF1')))
    for (const f of functions) f.takes = { ...f.takes, [reference]: f.name.startsWith('VREF1') ? 'DDR3' : f.takes?.[reference] ? 'a data pin' : 'other signals' };

  const pad: Pad = { functions, bank, startup: { idle: 'pulled down' } };
  if (special.some(s => MASTER[s])) pad.avoid = LOADS;
  if (bank === 'bank 8') {
    // The data pins float while the configuration loads, or the chip drives them, and the others have a pull-up.
    if (special.includes('CSSPIN') || special.includes('MOSI')) pad.startup = { idle: 'driven' };
    else if (special.includes('D0') || special.some(s => /^D\d$/.test(s))) delete pad.startup;
    else pad.startup = { idle: 'pulled up' };
  }
  return [name, pad];
}

/** One line: LFE5U-25F, or LFE5UM-25F with the SerDes. */
export function ecp5(family: Family, line: string): Chip {
  const serdes = line.startsWith('LFE5UM');
  const pads: Record<string, Pad> = Object.fromEntries(family.pads.trim().split(/\r?\n/).map(padOf));
  for (const [name, fn] of Object.entries(CONFIGURATION)) pads[name] = { functions: [fn], bank: 'bank 8' };
  const duals = !serdes ? [] : line.endsWith('-25F') ? [0] : [0, 1];
  for (const dual of duals)
    for (const name of SERDES) {
      const [what, where] = name.replace('#', `${dual}`).split('_');
      pads[`${what}_${where}`] = { functions: [{ name: `${where}_${what.replace('0', '')}` }] };
    }
  const packages = family.lines[line].packages.map((p): Package => {
    const [configuration, ...channels] = DEDICATED[p.name];
    const own = (pins: string, names: string[]) => pins.split(' ').map((pin, i) => [pin, names[i]]);
    return {
      name: p.name,
      parts: p.parts.split(' '),
      pins: Object.fromEntries([
        ...family.pinouts[p.pinout].split(' ').map(x => x.split(':')),
        ...own(configuration, Object.keys(CONFIGURATION)),
        ...duals.flatMap(dual => (channels[dual] ? own(channels[dual], SERDES.map(n => n.replace('#', `${dual}`))) : [])),
      ]),
    };
  });
  const instances = Object.values(pads).flatMap(p => p.functions.map(f => instanceOf(f.name)));
  const view = (id: number) => `https://www.latticesemi.com/view_document?document_id=${id}`;
  return {
    name: line,
    maker: 'Lattice',
    sources: [
      { title: 'ECP5 and ECP5-5G Family Data Sheet, FPGA-DS-02012: section 4.1 (signals) and 2.14 (banks)', revision: '3.4', url: view(50461) },
      { title: 'ECP5 and ECP5-5G sysI/O Usage Guide, FPGA-TN-02032', revision: '1.4', url: view(50464) },
      { title: 'ECP5 and ECP5-5G sysCONFIG User Guide, FPGA-TN-02039: table 4.5', revision: '2.6', url: view(50462) },
      { title: 'Project Trellis database', revision: family.pack, url: 'https://github.com/YosysHQ/prjtrellis-db' },
    ],
    packages,
    pads,
    kinds: kindsFor(KINDS, pads, packages),
    shared: Object.fromEntries(Object.entries(SHARED).filter(([p]) => instances.some(matcher(p)))),
  };
}
