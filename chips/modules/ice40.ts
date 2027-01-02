// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Lattice's iCE40: LP and HX, Ultra, UltraLite, and UltraPlus. A table for each die (ice40/, made by
// chips/scripts/fpga-table.ts), and the rules here, the same for all of them.

import type { Chip, Fn, Package, Pad, Takes } from '../format.ts';
import { type Family, kindsFor, LOGIC } from './fpga.ts';

export type { Family };

const KINDS: Chip['kinds'] = {
  ...LOGIC,
  Clock: { IN: 'GBIN#_IN G#_IN', OUT: 'GPIO GPIO_OUT' },
  'PLL clock': { IN: 'PLL#_PACKAGEPIN' },
  'LVDS input': { P: 'IOL#_RXP', N: 'IOL#_RXN' },
  'LVDS output': { P: 'IOL#_TXP IOB#_TXP IOR#_TXP IOT#_TXP', N: 'IOL#_TXN IOB#_TXN IOR#_TXN IOT#_TXN' },
  // Only one global buffer takes a pair.
  'LVDS clock': { P: 'IOL#_GBIN7', N: 'IOL#_RXN' },
  Comparator: { P: 'IOB#_INP IOT#_INP', N: 'IOB#_INN IOT#_INN' },
  I3C: { SDA: 'I3C_IO', SCL: 'I3C_IO' },
  'RGB LED': { R: 'LED_RGB#', G: 'LED_RGB#', B: 'LED_RGB#' },
  'IR LED': { OUT: 'LED_IRLED' },
  'Barcode LED': { OUT: 'LED_BARCODE' },
  // (A quad flash's other two are for the design's own logic: the chip loads itself through one.)
  Flash: { CLK: 'SPI_SCK', CS: 'SPI_SS', D0: 'SPI_SO', D1: 'SPI_SI', D2: 'GPIO', D3: 'GPIO' },
};

const LOADS = 'Used to load the configuration from the flash.';
const view = (id: number) => `https://www.latticesemi.com/view_document?document_id=${id}`;
const SOURCES: [chips: RegExp, title: string, revision: string, id: number][] = [
  [/^ICE40[LH]/, 'iCE40 LP/HX Family Data Sheet, FPGA-DS-02029: sections 3.1.7 (banks) and 5.1 (signals)', '4.3', 49312],
  [/^ICE5LP/, 'iCE40 Ultra Family Data Sheet, FPGA-DS-02028: section 5.1 (signals)', '2.7', 50666],
  [/^ICE40UL/, 'iCE40 UltraLite Family Data Sheet, FPGA-DS-02027: section 5.1 (signals)', '2.1', 50945],
  [/^ICE40UP/, 'iCE40 UltraPlus Family Data Sheet, FPGA-DS-02008: section 5.1 (signals)', '2.4', 51968],
  [/./, 'iCE40 Programming and Configuration, FPGA-TN-02001: table 9.1', '3.5', 46502],
  [/./, 'iCE40 sysCLOCK PLL Design and User Guide, FPGA-TN-02052: section 5.1', '1.4', 47778],
];

/** Banks with one supply pin in a package. */
const JOINED: [parts: RegExp, banks: Record<string, string>][] = [
  [/^ICE40LP\w+-SWG16/, { 'bank 3': 'bank 2', 'bank SPI': 'bank 2' }],
  [/^ICE40LP1K-CM(36\*|49)/, { 'bank 1': 'bank 0', 'bank 3': 'bank 2' }],
  [/^ICE40LP(1K-CM36A|384-CM)/, { 'bank 3': 'bank 2' }],
  [/^ICE40UL\w+-SWG16/, { 'bank 2': 'bank 1' }],
];

/** One pad from the table: "IOB_35 bank:2 GBIN5 pair:IOB34 pll:0A". */
function padOf(row: string, line: string, plls: Set<string>): [string, Pad] {
  const [name, ...words] = row.split(' ');
  const is = (key: string) => words.find(w => w.startsWith(`${key}:`))?.slice(key.length + 1);
  const special = words.filter(w => !w.includes(':'));
  const pair = is('pair');
  const functions: Fn[] = [];
  const pad: Pad = { functions, bank: `bank ${is('bank')}`, startup: { idle: 'pulled up' } };

  if (/^(RGB\d|IRLED|BARCODE)$/.test(name)) {
    functions.push({ name: `LED_${name}` }, { name: 'GPIO', avoid: 'An open-drain pin: it can only pull low, so a high level needs a pull-up.' });
    delete pad.startup;
    return [name, pad];
  }
  functions.push({ name: 'GPIO' });
  for (const s of special) {
    if (/^G(BIN)?\d$/.test(s)) functions.push({ name: `${s}_IN` });
    if (s === 'GBIN7' && pair) functions.push({ name: `${pair}_GBIN7`, voltage: '2.5 V' });
    if (s === 'I3C') functions.push({ name: 'I3C_IO' });
    if (!s.startsWith('SPI_')) continue;
    functions.push({ name: s, avoid: '' });
    pad.avoid = LOADS;
    if (s === 'SPI_SS') pad.startup = { idle: 'pulled up', low: 'the chip waits for another chip to configure it instead of reading its flash.' };
    else if (s !== 'SPI_SI') pad.startup = { idle: 'driven' };
  }
  if (pair && /^ICE40[LH]/.test(line)) {
    // Of a pair on the left side, B is the positive one. An output is two single ones, either way round.
    if (pair.startsWith('IOL')) functions.push({ name: `${pair}_RX${name.endsWith('B') ? 'P' : 'N'}`, voltage: '2.5 V' });
    for (const end of ['P', 'N']) functions.push({ name: `${pair}_TX${end}`, voltage: '2.5 V' });
  } else if (pair) functions.push({ name: `${pair}_IN${name.endsWith('A') ? 'P' : 'N'}` });

  // A PLL's clocks come out through the inputs of two pads, which can then be outputs only. The first is also its own
  // clock input.
  const pll = is('pll');
  if (pll && plls.has(pll[0])) {
    const input = `the input of ${name}`;
    for (const f of functions) f.takes = { ...f.takes, [input]: 'a signal' };
    functions.push({ name: 'GPIO_OUT' });
    if (pll[1] === 'A') functions.push({ name: `PLL${pll[0]}_PACKAGEPIN`, takes: { [input]: 'the PLL' } });
  }
  return [name, pad];
}

/** One line: ICE40HX1K, or "ICE40HX1K without a PLL" for the packages that have no supply pin for it. */
export function ice40(family: Family, line: string): Chip {
  const { packages: packed, lacks } = family.lines[line];
  const packages = packed.map((p): Package => {
    const parts = p.parts.split(' ');
    const banks = JOINED.find(([is]) => is.test(parts[0]))?.[1];
    return {
      name: p.name,
      parts,
      pins: Object.fromEntries(family.pinouts[p.pinout].split(' ').map(x => x.replace('+', ' ').split(/:(.*)/s).slice(0, 2))),
      ...(banks && { banks }),
    };
  });
  const used = new Set(packages.flatMap(p => Object.values(p.pins).flatMap(pin => pin.split(' '))));
  const all = family.pads.trim().split(/\r?\n/);
  const without = new Set(lacks.split(' '));
  /** The PLLs this line has, and the pads of their outputs: { 0A: IOB_35, 0B: IOB_36 }. */
  const outputs: Record<string, string> = {};
  for (const row of all) {
    const [, pad, output] = /^(\S+) .*pll:(\w+)/.exec(row) ?? [];
    if (pad && !without.has('pll') && !without.has(`${pad}:pll`)) outputs[output] = pad;
  }
  const plls = new Set(Object.keys(outputs).map(o => o[0]));
  const rows = all.filter(row => used.has(row.split(' ')[0]));
  // (Of some pairs the packages have one pad only.)
  const single = (row: string) => rows.filter(r => r.includes(/ pair:\w+/.exec(row)?.[0] ?? row)).length < 2;
  const pads = Object.fromEntries(rows.map(row => padOf(single(row) ? row.replace(/ pair:\w+/, '') : row, line, plls)));
  if (used.has('CDONE')) pads.CDONE = { functions: [], avoid: 'The chip holds it low until it is configured (CDONE).', startup: { idle: 'driven' } };

  const features: Record<string, Takes> = {};
  for (const n of [...plls].sort()) {
    const at = (output: string): Takes => ({ [`the input of ${outputs[n + output]}`]: 'the PLL' });
    const name = plls.size > 1 ? `PLL ${n}` : 'PLL';
    features[name] = at('A');
    features[`${name} with both outputs`] = { ...at('A'), ...at('B') };
  }
  return {
    name: line,
    maker: 'Lattice',
    sources: [
      ...SOURCES.filter(([chips]) => chips.test(line)).map(([, title, revision, id]) => ({ title, revision, url: view(id) })),
      ...(family.pack ? [{ title: 'Project IceStorm', revision: family.pack, url: 'https://github.com/YosysHQ/icestorm' }] : []),
    ],
    packages,
    pads,
    kinds: kindsFor(KINDS, pads, packages),
    ...('RGB0' in pads && { shared: { LED: '' } }),
    ...(Object.keys(features).length && { features }),
  };
}
