// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Writes the tables of Lattice's FPGAs: modules/ice40/ from Project IceStorm, and modules/ecp5/ from Project Trellis's
// database.
//
//   node chips/scripts/fpga-table.ts <icestorm> <its commit> <prjtrellis-db> <its commit>
//
// Both know a pad by its place on the die. Lattice's names follow from that: they count the pads around the edge, and
// test/lattice.test.ts compares them with Lattice's own pinout files. The pins of the UltraLite, which IceStorm
// doesn't have, are from those files.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Device, type Head, order, type Pads, writeIndex, writeTable } from './table.ts';

const [icestorm, iceCommit, trellis, trellisCommit] = process.argv.slice(2);
if (!trellisCommit) throw new Error('usage: fpga-table.ts <icestorm> <its commit> <prjtrellis-db> <its commit>');

/** What a pad is, as the table writer has it: "bank:2 GBIN5". */
const words = (text: string): Map<string, string> =>
  new Map(text.split(' ').filter(Boolean).map(w => [w.split(':')[0], w.split(':')[1] ?? '']));
const range = (from: number, to: number) => Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => from + Math.sign(to - from) * i);
const byPin = (a: string, b: string) => order(a.split(':')[0], b.split(':')[0]);

// ---- iCE40

const ICE_HEAD: Head = pack => `// Made by chips/scripts/fpga-table.ts from Project IceStorm (${pack}): https://github.com/YosysHQ/icestorm
//
// SPDX-License-Identifier: ISC
// Copyright (C) 2015 Claire Xenia Wolf. The license is in chips/licenses/icestorm.txt.
`;

const icebox = readFileSync(join(icestorm, 'icebox/icebox.py'), 'utf8').replaceAll('\r', '');
/** One of icebox's tables, a Python dictionary with a list of tuples for each die or package. */
function rowsOf(table: string, key: string): (string | number)[][] {
  const from = icebox.indexOf(`\n${table} = {`);
  const at = icebox.indexOf(`\n    "${key}": [`, from);
  if (from < 0 || at < 0) throw new Error(`no ${table} for ${key}`);
  return icebox
    .slice(at, icebox.indexOf('\n    ]', at))
    .split('\n')
    .slice(2)
    .map(row => [...row.replace(/#.*/, '').matchAll(/"([^"]*)"|(\d+)|None/g)].map(m => m[1] ?? Number(m[2])))
    .filter(row => row.length);
}
/** The pad a PLL's output goes through. The first one's is also its clock input. */
function pllOutput(pll: string, output: 'A' | 'B'): string {
  const at = icebox.indexOf(`\n    "${pll}": {`, icebox.indexOf('\npllinfo_db = {'));
  return new RegExp(`"PLLOUT_${output}": *\\( *(\\d+), *(\\d+), *(\\d+)\\)`).exec(icebox.slice(at))!.slice(1).join();
}
/** Which of a die's PLLs a package can't supply. */
function lacking(key: string, plls: string[]): number[] {
  const list = icebox.slice(icebox.indexOf('\nnoplls_db = {'), icebox.indexOf('\npllinfo_db = {'));
  const without = new RegExp(`"${key}": *\\[([^\\]]*)`).exec(list)?.[1] ?? '';
  return plls.flatMap((pll, n) => (without.includes(`"${pll}"`) ? [n] : []));
}

/** A cell's pad ("7,0,1" is column, row, and which of its two): its name, and what it is. */
type PadAt = (cell: string) => [name: string, is: string];
interface Die {
  name: string;
  file: string;
  key: string;
  plls: string[];
  pad: PadAt;
  /** Part number, and packages: Lattice's code and IceStorm's name. */
  devices: [part: string, ...packages: [code: string, key: string][]][];
}
const PACKAGES: Record<string, string> = {
  TQ144: 'TQFP-144', VQ100: 'VQFP-100', CB132: 'csBGA-132', CB121: 'csBGA-121', CB81: 'csBGA-81', BG121: 'caBGA-121', CT256: 'caBGA-256',
  CM225: 'ucBGA-225', CM121: 'ucBGA-121', CM81: 'ucBGA-81', CM49: 'ucBGA-49', CM36: 'ucBGA-36', CM36A: 'ucBGA-36A', QN84: 'QFN-84',
  SG48: 'QFN-48', SG32: 'QFN-32', SWG16: 'WLCSP-16', UWG30: 'WLCSP-30', SWG36: 'WLCSP-36',
};
const CONFIGURATION = ['SPI_SO', 'SPI_SI', 'SPI_SCK', 'SPI_SS'];

/**
 * LP and HX count their pads from the top left corner down and around: pairs on the left (IOL_1A, IOL_1B), and then one
 * by one. @sides are the rows and columns with pads, in that order; @none are single pads the die lacks; @spi is the
 * first of the four for the configuration.
 */
function around(right: number, top: number, sides: number[][], none: string[], spi: number): PadAt {
  const pads = new Map<string, [string, string]>();
  sides[0].forEach((y, i) => [1, 0].forEach(z => pads.set(`0,${y},${z}`, [`IOL_${i + 1}${z ? 'A' : 'B'}`, `bank:3 pair:IOL${i + 1}`])));
  let n = sides[0].length * 2;
  const side = (letter: string, bank: number, cells: string[], order: number[]) => {
    for (const cell of cells) {
      const there = order.map(z => `${cell},${z}`).filter(c => !none.includes(c));
      const first = n;
      for (const c of there) {
        const config = letter === 'B' ? CONFIGURATION[n - spi] : undefined;
        const pair = there.length > 1 ? ` pair:IO${letter}${first}` : '';
        pads.set(c, [`IO${letter}_${n}`, config ? `bank:SPI ${config}` : `bank:${bank}${pair}`]);
        n++;
      }
    }
  };
  side('B', 2, sides[1].map(x => `${x},0`), [0, 1]);
  side('R', 1, sides[2].map(y => `${right},${y}`), [0, 1]);
  side('T', 0, sides[3].map(x => `${x},${top}`), [1, 0]);
  return cell => pads.get(cell)!;
}

/** Ultra and UltraPlus have pads at the bottom and the top, each column's numbered. @pairs can be comparators. */
function twoSides(top: number, pairs: number[], leds: Record<string, string>, more: Record<string, string> = {}): PadAt {
  const pads = new Map<string, [string, string]>();
  for (const [x, name] of Object.entries(leds)) pads.set(`${x},${top},0`, [name, 'bank:0']);
  const column = (x: number, y: number, n: number, letters: string, bank: number) =>
    [...letters].forEach((letter, i) => {
      const side = y ? 'T' : 'B';
      const name = `IO${side}_${n + i}${letter}`;
      const is = [`bank:${bank}`, pairs.includes(n) && `pair:IO${side}${n}`, !y && CONFIGURATION[n + i - 32], more[name]];
      pads.set(`${x},${y},${letter === 'A' ? 0 : 1}`, [name, is.filter(Boolean).join(' ')]);
    });
  const below = [[5, 0], [6, 2], [7, 4], [8, 6], [9, 8], [12, 10], [13, 12], [15, 16], [16, 18], [17, 20], [18, 22], [19, 24], [20, 26], [21, 28], [22, 30], [23, 32], [24, 34]];
  for (const [x, n] of below) column(x, 0, n, 'AB', n < 10 ? 2 : 1);
  [19, 18, 17, 16, 13, 12, 9, 8].forEach((x, i) => column(x, top, 36 + 2 * i, 'BA', 0));
  return cell => pads.get(cell)!;
}

const each = (die: string, codes: string, suffix = '') => codes.split(' ').map((c): [string, string] => [c, `${die}-${c.toLowerCase()}${suffix}`]);
const RGB = { 4: 'RGB0', 5: 'RGB1', 6: 'RGB2' };
const ULTRA: [string, string][] = [['SWG36', 'u4k-swg36'], ['CM36', 'u4k-cm36'], ['SG48', 'u4k-sg48']];
const DIES: Die[] = [
  {
    name: 'iCE40LP384', file: 'lp384.ts', key: '384', plls: [],
    pad: around(7, 9, [range(8, 1), range(1, 6), range(1, 8), range(6, 1)], [], 24),
    devices: [['ICE40LP384', ['SG32', '384-qn32'], ...each('384', 'CM36 CM49')]],
  },
  {
    name: 'iCE40LP1K and HX1K', file: '1k.ts', key: '1k', plls: ['1k'],
    pad: around(13, 17, [[...range(14, 8), ...range(6, 2)], range(1, 12), [...range(1, 4), ...range(6, 9), ...range(11, 15)], range(12, 1)], ['13,3,0'], 44),
    devices: [
      ['ICE40LP640', ['SWG16', '1k-swg16tr']],
      ['ICE40LP1K', ['SWG16', '1k-swg16tr'], ...each('1k', 'CM36 CM36A CM49 CB81 CM81 QN84 CB121 CM121')],
      ['ICE40HX1K', ...each('1k', 'VQ100 CB132 TQ144')],
    ],
  },
  {
    name: 'iCE40LP4K to HX8K', file: '8k.ts', key: '8k', plls: ['8k_0', '8k_1'],
    pad: around(
      33,
      33,
      [
        [31, 30, 28, 27, ...range(25, 16), ...range(14, 3)],
        [...range(2, 17), ...range(19, 31)],
        [...range(1, 17), ...range(19, 31)],
        [...range(31, 16), ...range(14, 1)],
      ],
      ['28,0,1', '33,31,1'],
      105,
    ),
    devices: [
      ['ICE40LP4K', ...each('8k', 'CM81 CM121 CM225', ':4k')],
      ['ICE40LP8K', ...each('8k', 'CM81 CM121 CM225')],
      // (A caBGA-121 has the pins of the ucBGA-121.)
      ['ICE40HX4K', ['BG121', '8k-cm121:4k'], ...each('8k', 'CB132 TQ144', ':4k')],
      ['ICE40HX8K', ['BG121', '8k-cm121'], ...each('8k', 'CB132 CM225 CT256')],
    ],
  },
  {
    name: 'iCE40 Ultra', file: 'ultra.ts', key: 'u4k', plls: ['u4k'],
    pad: twoSides(21, [0, 2, 4, 6, 8, 10, 22, 26, 30, 36, 38, 42, 44, 48, 50], { ...RGB, 21: 'IRLED' }),
    devices: [['ICE5LP1K', ...ULTRA], ['ICE5LP2K', ...ULTRA], ['ICE5LP4K', ...ULTRA]],
  },
  {
    name: 'iCE40 UltraPlus', file: 'ultraplus.ts', key: '5k', plls: ['5k'],
    pad: twoSides(31, [2, 4, 8, 10, 12, 22, 24, 36, 38, 42, 44, 48, 50], RGB, { IOT_36B: 'I3C', IOT_37A: 'I3C' }),
    devices: [['ICE40UP3K', ...each('5k', 'UWG30')], ['ICE40UP5K', ...each('5k', 'UWG30 SG48')]],
  },
];
/** Pins that are CDONE too. In the other packages that has one of its own. */
const CDONE: Record<string, string> = { '1k-swg16tr': 'D3', 'u4k-swg36': 'E4', 'u4k-cm36': 'D5', '5k-uwg30': 'D3' };

const iceOut = new URL('../modules/ice40/', import.meta.url);
const iceIndex: string[] = [];
for (const die of DIES) {
  const special = new Map<string, string>();
  const add = (cell: string, is: string) => special.set(cell, [special.get(cell), is].filter(Boolean).join(' '));
  // IceStorm counts the clock networks, and Lattice the buffers that drive them: GBIN0 to GBIN7, or G0 to G7 on the
  // Ultras, where two have no pad.
  const global = /^(u4k|5k)$/.test(die.key) ? 'G' : 'GBIN';
  const buffers = die.key === '384' ? [3, 6, 0, 4, 7, 2, 5, 1] : [3, 6, 1, 4, 7, 2, 5, 0];
  rowsOf('padin_pio_db', die.key).forEach((cell, n) => cell.length === 3 && add(cell.join(), `${global}${buffers[n]}`));
  die.plls.forEach((pll, n) => (['A', 'B'] as const).forEach(o => add(pllOutput(pll, o), `pll:${n}${o}`)));

  const pinouts = new Map<string, string>();
  const lines = new Map<string, Device[]>();
  for (const [part, ...packages] of die.devices) {
    const some = packages.some(([, key]) => lacking(key, die.plls).length < die.plls.length);
    for (const [code, key] of packages) {
      const lacks = lacking(key, die.plls);
      const pads: Pads = new Map();
      const pins = rowsOf('pinloc_db', key).map(([pin, ...at]) => {
        const [name, is] = die.pad(at.join());
        const pad = words([is, special.get(at.join())].join(' '));
        if (lacks.includes(Number(pad.get('pll')?.[0]))) pad.delete('pll');
        pads.set(name, pad);
        return `${pin}:${name}${CDONE[key] === pin ? '+CDONE' : ''}`;
      });
      pinouts.set(key, pins.sort(byPin).join(' '));
      const line = part + (!some || !lacks.length ? '' : lacks.length === die.plls.length ? ' without a PLL' : ' with one PLL');
      const packed = { name: PACKAGES[code], pinout: key, parts: [`${part}-${code}*`] };
      lines.set(line, [...(lines.get(line) ?? []), { name: line, pads, packages: [packed] }]);
    }
  }
  const table = { name: die.name, file: die.file, pack: iceCommit, pinouts, lines: [...lines].map(([name, devices]) => ({ name, devices })) };
  iceIndex.push(...writeTable(iceOut, ICE_HEAD, 'ice40.ts', table));
}

// The UltraLite, from Lattice's pinout file.
const LITE: Record<string, string> = {
  IOB_0A: 'bank:2 pair:IOB0', IOB_1B: 'bank:2 pair:IOB0', IOB_3B: 'bank:2 G6', IOB_4A: 'bank:2 pair:IOB4', IOB_5B: 'bank:2 pair:IOB4',
  IOB_6A: 'bank:2 pair:IOB6', IOB_7B: 'bank:2 pair:IOB6 G5', IOB_8A: 'bank:2 G4', IOB_10A: 'bank:2 pair:IOB10', IOB_11B: 'bank:2 pair:IOB10',
  IOB_14A: 'bank:1 SPI_SO', IOB_15B: 'bank:1 SPI_SI', IOB_16A: 'bank:1 SPI_SCK', IOB_17B: 'bank:1 SPI_SS',
  IOT_18B: 'bank:0 pair:IOT18', IOT_19A: 'bank:0 pair:IOT18', IOT_21A: 'bank:0 G1', IOT_22B: 'bank:0 G0', IOT_24B: 'bank:0 pair:IOT24',
  IOT_25A: 'bank:0 pair:IOT24', IOT_27A: 'bank:0', RGB0: 'bank:0', RGB1: 'bank:0', RGB2: 'bank:0', IRLED: 'bank:0', BARCODE: 'bank:0',
};
const LITE_PINS: Record<string, string> = {
  SWG16: 'A1:IRLED A2:BARCODE A4:RGB1 B4:RGB0 C1:IOB_16A C2:IOB_14A C3:IOB_8A+CDONE C4:RGB2 D1:IOB_17B D2:IOB_15B',
  CM36A:
    'A1:RGB2 A2:RGB0 A3:IOT_25A A4:IOT_19A A5:BARCODE A6:IRLED B1:RGB1 B2:IOT_24B B5:IOT_18B B6:IOT_21A C1:IOB_5B C2:IOT_27A C6:IOT_22B ' +
    'D1:IOB_4A D2:IOB_8A D5:IOB_11B+CDONE D6:IOB_10A E1:IOB_1B E2:IOB_6A E5:IOB_15B E6:IOB_16A F1:IOB_0A F2:IOB_3B F3:IOB_7B F5:IOB_17B F6:IOB_14A',
};
const LITE_HEAD: Head = () => `// Made by chips/scripts/fpga-table.ts from the lists in it, which are from Lattice's pinout files.
//
// SPDX-License-Identifier: AGPL-3.0-or-later
`;
const lite = ['ICE40UL640', 'ICE40UL1K'].map(name => ({
  name,
  devices: [
    {
      name,
      pads: new Map(Object.entries(LITE).map(([pad, is]) => [pad, words(is)])),
      packages: Object.keys(LITE_PINS).map(code => ({ name: PACKAGES[code], pinout: code, parts: [`${name}-${code}*`] })),
    },
  ],
}));
const liteTable = { name: 'iCE40 UltraLite', file: 'ultralite.ts', pack: '', pinouts: new Map(Object.entries(LITE_PINS)), lines: lite };
iceIndex.push(...writeTable(iceOut, LITE_HEAD, 'ice40.ts', liteTable));
writeIndex(iceOut, ICE_HEAD, 'ice40.ts', iceIndex);

// ---- ECP5

const ECP_HEAD: Head = pack => `// Made by chips/scripts/fpga-table.ts from Project Trellis's database (${pack}):
// https://github.com/YosysHQ/prjtrellis-db
//
// SPDX-License-Identifier: CC0-1.0
`;
interface Trellis {
  packages: Record<string, Record<string, { col: number; row: number; pio: string }>>;
  pio_metadata: { bank: number; col: number; row: number; pio: string; dqs?: string; function?: string }[];
}
/** Each package, its code in a part number, and whether the chips with a SerDes come in it. */
const ECP_PACKAGES: Record<string, [name: string, code: string, serdes: boolean]> = {
  TQFP144: ['TQFP-144', 'TG144', false], CABGA256: ['caBGA-256', 'BG256', false], CSFBGA285: ['csfBGA-285', 'MG285', true],
  CABGA381: ['caBGA-381', 'BG381', true], CABGA554: ['caBGA-554', 'BG554', true], CABGA756: ['caBGA-756', 'BG756', true],
};
/** The lines with each size of die. An LFE5U-12F is an LFE5U-25F with less of it in use. */
const ECP_LINES: Record<string, string[]> = {
  25: ['LFE5U-12F', 'LFE5U-25F', 'LFE5UM-25F', 'LFE5UM5G-25F'],
  45: ['LFE5U-45F', 'LFE5UM-45F', 'LFE5UM5G-45F'],
  85: ['LFE5U-85F', 'LFE5UM-85F', 'LFE5UM5G-85F'],
};
const ecpOut = new URL('../modules/ecp5/', import.meta.url);
const ecpIndex: string[] = [];
for (const [die, names] of Object.entries(ECP_LINES)) {
  const { packages, pio_metadata }: Trellis = JSON.parse(readFileSync(join(trellis, `ECP5/LFE5U-${die}F/iodb.json`), 'utf8'));
  const right = Math.max(...pio_metadata.map(p => p.col));
  const nameOf = ({ col, row, pio }: { col: number; row: number; pio: string }) =>
    (col === 0 ? `PL${row}` : col === right ? `PR${row}` : row === 0 ? `PT${col}` : `PB${col}`) + pio;
  const pads: Pads = new Map(
    pio_metadata.map(p => [nameOf(p), words([`bank:${p.bank}`, p.dqs && `dqs:${p.dqs}`, ...(p.function?.split('/') ?? [])].filter(Boolean).join(' '))]),
  );
  const pinouts = new Map(
    Object.entries(packages).map(([pkg, pins]) => [pkg, Object.entries(pins).map(([pin, cell]) => `${pin}:${nameOf(cell)}`).sort(byPin).join(' ')]),
  );
  const lines = names.map(name => {
    const packed = Object.keys(packages)
      .filter(pkg => !name.startsWith('LFE5UM') || ECP_PACKAGES[pkg][2])
      .map(pkg => ({ name: ECP_PACKAGES[pkg][0], pinout: pkg, parts: [`${name}-?${ECP_PACKAGES[pkg][1]}*`] }));
    return { name, devices: [{ name, pads, packages: packed }] };
  });
  ecpIndex.push(...writeTable(ecpOut, ECP_HEAD, 'ecp5.ts', { name: `ECP5-${die}`, file: `${die}.ts`, pack: trellisCommit, pinouts, lines }));
}
writeIndex(ecpOut, ECP_HEAD, 'ecp5.ts', ecpIndex);
