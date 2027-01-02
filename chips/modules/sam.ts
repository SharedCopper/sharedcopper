// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Microchip's SAM D, E, C, and L chips: a table for each family (sam/, made by chips/scripts/microchip-table.ts) and the
// rules here, the same for all of them. What the device packs don't say is from the datasheets in SOURCES: which pins
// can do I2C, what each pad of a SERCOM can be, and the state after reset.

import { type Chip, type Fn, instanceOf, matcher, type Package, type Pad } from '../format.ts';
import { kindsOf } from './kinds.ts';

/** What the script gives for a family. */
export interface Family {
  name: string;
  pack: string;
  /**
   * A line for each pad: its functions, with the letter that selects each (PMUX), and on a D5x or E5x the sets of pins
   * it belongs to (D2+3); nothing: a crystal.
   */
  pads: string;
  /** Each TCC's channels, and whether it makes pairs with dead time. */
  tcc: Record<string, string>;
  /** Each line: what it lacks (whole peripherals, or a function of a pad), and its packages. */
  lines: Record<string, { lacks: string; packages: { name: string; parts: string; pinout: string }[] }>;
  pinouts: Record<string, string>;
}

const numbered = (pattern: (n: number) => string, count: number) =>
  Object.fromEntries(Array.from({ length: count }, (_, n) => [`D${n}`, pattern(n)]));

const KINDS: Chip['kinds'] = {
  GPIO: { IN: 'GPIO', OUT: 'GPIO', IO: 'GPIO', INT: 'EXTINT#' },
  SPI: { SCK: 'SERCOM#_SCK', MOSI: 'SERCOM#_MOSI', MISO: 'SERCOM#_MISO', CS: 'SERCOM#_SS' },
  UART: { TX: 'SERCOM#_TX', RX: 'SERCOM#_RX', CTS: 'SERCOM#_CTS', RTS: 'SERCOM#_RTS', DE: 'SERCOM#_TE' },
  I2C: { SDA: 'SERCOM#_SDA', SCL: 'SERCOM#_SCL' },
  I2S: { SCK: 'I2S_SCK#', WS: 'I2S_FS#', SD: 'I2S_SD#', SDO: 'I2S_SDO', SDI: 'I2S_SDI', MCK: 'I2S_MCK#' },
  CAN: { TX: 'CAN#_TX', RX: 'CAN#_RX' },
  PWM: { OUT: 'TCC#_WO# TC#_WO#' },
  'Motor PWM': {
    UH: 'TCC#_HS0', UL: 'TCC#_LS0', VH: 'TCC#_HS1', VL: 'TCC#_LS1', WH: 'TCC#_HS2', WL: 'TCC#_LS2',
  },
  Encoder: { A: 'PDEC_QDI0', B: 'PDEC_QDI1', INDEX: 'PDEC_QDI2' },
  ADC: { IN: 'ADC_AIN# ADC#_AIN#' },
  DAC: { OUT: 'DAC_VOUT DAC_VOUT#' },
  Touch: { IN: 'PTC_Y#' },
  USB: { DP: 'USB_DP', DM: 'USB_DM' },
  'SD card': {
    CLK: 'SDHC#_SDCK', CMD: 'SDHC#_SDCMD',
    D0: 'SDHC#_SDDAT0', D1: 'SDHC#_SDDAT1', D2: 'SDHC#_SDDAT2', D3: 'SDHC#_SDDAT3',
  },
  'Quad SPI': {
    CLK: 'QSPI_SCK', CS: 'QSPI_CS', D0: 'QSPI_DATA0', D1: 'QSPI_DATA1', D2: 'QSPI_DATA2', D3: 'QSPI_DATA3',
  },
  'Ethernet RMII': {
    TX_EN: 'GMAC_GTXEN', TXD0: 'GMAC_GTX0', TXD1: 'GMAC_GTX1',
    CRS_DV: 'GMAC_GRXDV', RXD0: 'GMAC_GRX0', RXD1: 'GMAC_GRX1',
    CLK_IN: 'GMAC_GTXCK', MDC: 'GMAC_GMDC', MDIO: 'GMAC_GMDIO',
  },
  Camera: { PCLK: 'PCC_CLK', VSYNC: 'PCC_DEN1', HSYNC: 'PCC_DEN2', ...numbered(n => `PCC_DATA${n}`, 14) },
  SWD: { SWDIO: 'SWD_SWDIO', SWCLK: 'SWD_SWCLK', SWO: 'SWD_SWO' },
  Crystal: { IN: 'XOSC#_XIN XOSC_XIN', OUT: 'XOSC#_XOUT XOSC_XOUT' },
  '32 kHz crystal': { IN: 'XOSC32K_XIN32', OUT: 'XOSC32K_XOUT32' },
  Clock: { OUT: 'GCLK_IO#' },
};

const SHARED: Record<string, string> = {
  'TCC#': 'frequency', 'TC#': 'frequency',
  'ADC#': '', ADC: '', DAC: '', PTC: '', ANAREF: '', 'AC#': '', AC: '', GCLK: '', CCL: '', RTC: '', SUPC: '', OPAMP: '', SLCD: '', EIC: '',
};

const J = 'PA08 PA09 PA12 PA13 PA16 PA17 PA22 PA23 PB12 PB13 PB16 PB17 PB30 PB31';
const D1X = 'PA14 PA15 PA22 PA23';
const L1X = 'PA16 PA17 PA22 PA23';
const D5X = 'PA08 PA09 PA12 PA13 PA16 PA17 PA22 PA23 PD08 PD09';
const C2XN = 'PA08 PA09 PA16 PA17 PB12 PB13 PB16 PB17';
/** The pins that can do I2C: "I2C" in the multiplexing tables' Type column, or a table of their own. */
const I2C: Record<string, string> = {
  SAMD09: D1X, SAMD10: D1X, SAMD11: D1X, SAMD20: J, SAMD21: J, SAMDA1: J,
  SAMD51: D5X, SAME51: D5X, SAME53: D5X, SAME54: D5X,
  SAMC20: J, SAMC21: J, SAMC20N: C2XN, SAMC21N: C2XN, SAML10: L1X, SAML11: L1X, SAML21: J,
  SAML22: 'PA12 PA13 PA22 PA23 PB12 PB13 PB30 PB31',
};
/** SERCOMs without I2C. */
const NO_I2C: Record<string, string[]> = { SAML22: ['SERCOM0'] };

/** The datasheet each table was compared with. */
export const SOURCES: Record<string, [title: string, revision: string, file: string]> = {
  SAMD09: ['Atmel-42414', 'Rev G', 'Atmel-42414-SAM-D09_Datasheet.pdf'],
  SAMD10: ['Atmel-42242', 'Rev H', 'Atmel-42242-SAM-D10_Datasheet.pdf'],
  SAMD11: ['Atmel-42363', 'Rev H', 'Atmel-42363-SAM-D11_Datasheet.pdf'],
  SAMD20: ['DS60001504', 'Rev K', 'SAM-D20-Family-Data-Sheet-DS60001504.pdf'],
  SAMD21: ['DS40001882', 'Rev L', 'SAM-D21-DA1-Family-Data-Sheet-DS40001882.pdf'],
  SAMDA1: ['DS40001882', 'Rev L', 'SAM-D21-DA1-Family-Data-Sheet-DS40001882.pdf'],
  SAMD51: ['DS60001507', 'Rev N', 'SAM-D5x-E5x-Family-Data-Sheet-DS60001507.pdf'],
  SAME51: ['DS60001507', 'Rev N', 'SAM-D5x-E5x-Family-Data-Sheet-DS60001507.pdf'],
  SAME53: ['DS60001507', 'Rev N', 'SAM-D5x-E5x-Family-Data-Sheet-DS60001507.pdf'],
  SAME54: ['DS60001507', 'Rev N', 'SAM-D5x-E5x-Family-Data-Sheet-DS60001507.pdf'],
  SAMC20: ['DS60001479', 'Rev N', 'SAM-C20-C21-Family-Data-Sheet-DS60001479.pdf'],
  SAMC20N: ['DS60001479', 'Rev N', 'SAM-C20-C21-Family-Data-Sheet-DS60001479.pdf'],
  SAMC21: ['DS60001479', 'Rev N', 'SAM-C20-C21-Family-Data-Sheet-DS60001479.pdf'],
  SAMC21N: ['DS60001479', 'Rev N', 'SAM-C20-C21-Family-Data-Sheet-DS60001479.pdf'],
  SAML10: ['DS60001513', 'Rev J', 'SAM-L10-L11-Family-Data-Sheet-DS60001513.pdf'],
  SAML11: ['DS60001513', 'Rev J', 'SAM-L10-L11-Family-Data-Sheet-DS60001513.pdf'],
  SAML21: ['DS60001477', 'Rev E', 'SAM-L21-Family-Data-Sheet-DS60001477.pdf'],
  SAML22: ['DS60001465', 'Rev D', 'SAM-L22-Family-Data-Sheet-DS60001465.pdf'],
};

/**
 * Where the packs and the datasheets differ: what a pad has, and what the chips don't. (The D10's and D11's TCC0_WO5 on
 * PA25 is not in their table, and PB00 and PB01 of a D21L have only their ADC inputs in it; but they are I/O pins.)
 */
const HAS: [line: RegExp, pad: string, entry: string][] = [[/^SAM(D09|D1|D20|D21(?!.*L)|DA1|L1|L21)/, 'PA03', 'ADC_VREFA:B']];
const HAS_NOT: [line: RegExp, fn: RegExp, pad?: string][] = [
  [/^SAMD09/, /^PTC_/],
  [/^SAMC2/, /^RSTC_/],
  [/^SAMD1/, /^TCC0_WO5$/, 'PA25'],
];
/** The packs' names for a reference and the D5x's touch pins; the datasheets' are on the right. */
const NAMES: [RegExp, (pad: string) => string][] = [
  [/^(ADC|SDADC)0?_VREFP$/, pad => (pad === 'PA03' ? 'ADC_VREFA' : '$1_VREFB')],
  [/^DAC_VREFP$/, () => 'DAC_VREFA'],
  [/^ADC0_(VREF[ABC])$/, () => 'ANAREF_$1'],
  [/^ADC0_([XY]\d+)$/, () => 'PTC_$1'],
];

const DEBUG = 'Used to load and debug firmware.';
const HELD = 'the chip assumes that a debugger is connected, and the firmware does not start (SWCLK).';

/** The D5x and E5x: no TXPO or DOPO 1 and 3 as on the others, and pins that go together in sets. */
const SETS = /^SAM(D51|E5)/;

/**
 * What a SERCOM's pads can be: each role, and the values of the field in CTRLA that puts it on this pad. Two roles with a
 * value of the same field need the same value. SPI as the one that drives the clock.
 */
function roles(pad: number, family: string): { role: string; field?: string; values?: number[] }[] {
  const sets = SETS.test(family);
  const dopo = (role: string, values: number[]) => ({ role, field: 'DOPO', values: values.filter(v => !sets || v === 0 || v === 2) });
  const txpo = (role: string, values: number[]) => ({
    role,
    field: 'TXPO',
    // 1 is not on the D5x; 2 (RTS and CTS) not on the D20; 3 (TE) came with the later ones.
    values: values.filter(v => (v === 1 ? !sets : v === 2 ? family !== 'SAMD20' : v === 3 ? sets || /^SAM(C2|L1|L22)/.test(family) : true)),
  });
  return [
    ...[
      [dopo('MOSI', [0, 3]), txpo('TX', [0, 2, 3])],
      [dopo('SCK', [0, 2]), dopo('SS', [1, 3]), txpo('XCK', [0, 3])],
      [dopo('MOSI', [1]), dopo('SS', [0, 2]), txpo('TX', [1]), txpo('RTS', [2]), txpo('TE', [3])],
      [dopo('MOSI', [2]), dopo('SCK', [1, 3]), txpo('XCK', [1]), txpo('CTS', [2])],
    ][pad].filter(r => r.values.length),
    { role: 'MISO', field: 'DIPO' },
    { role: 'RX', field: 'RXPO' },
  ];
}

const both = (ways: NonNullable<Fn['ways']>, more: NonNullable<Fn['ways']>) =>
  ways.flatMap(a => more.map(b => ({ set: [a.set, b.set].filter(Boolean).join(', '), takes: { ...a.takes, ...b.takes } })));

/** A function with the ways to have it: one of them is no choice. */
const withWays = (name: string, ways: NonNullable<Fn['ways']>, takes: Fn['takes'] = {}): Fn => {
  if (ways.length > 1) return { name, ways, ...(Object.keys(takes).length && { takes }) };
  const all = { ...takes, ...ways[0].takes };
  return { name, set: ways[0].set, ...(Object.keys(all).length && { takes: all }) };
};

/** The same function twice on a pad: a SERCOM that comes to it with two of its pads is there in the ways of both. */
function merged(functions: Fn[]): Fn[] {
  const out = new Map<string, Fn>();
  const ways = ({ set = '', takes = {}, ways }: Fn) => (ways ?? [{ set, takes: {} }]).map(w => ({ set: w.set, takes: { ...takes, ...w.takes } }));
  for (const fn of functions) {
    const before = out.get(fn.name);
    out.set(fn.name, before ? { name: fn.name, ways: [...ways(before), ...ways(fn)] } : fn);
  }
  return [...out.values()];
}

/** The functions of a table's entry: SERCOM0_PAD1:C is several. */
function functionsOf(entry: string, pad: string, family: Family): Fn[] {
  const [name, how] = entry.split(':');
  // (A crystal is turned on in the oscillator's own registers, and the D5x's RTC and SUPC pins in theirs.)
  if (!/^[A-N]/.test(how ?? '')) return [{ name }];
  const instance = instanceOf(name);
  const letters = how.split('|').map((h): NonNullable<Fn['ways']>[number][] => {
    const sets = h.slice(1).split('+').filter(Boolean);
    return sets.length
      ? sets.map(set => ({ set: `PMUX ${h[0]}`, takes: { [`${instance} pin set (IOSET)`]: set } }))
      : [{ set: `PMUX ${h[0]}`, takes: {} }];
  }).flat();

  const sercom = /^(SERCOM\d)_PAD(\d)$/.exec(name);
  if (sercom) {
    const [, unit, n] = sercom;
    const i2c = I2C[family.name].split(' ').includes(pad) && !NO_I2C[family.name]?.includes(unit) && Number(n) < 2;
    return [
      ...(i2c ? [withWays(`${unit}_${n === '0' ? 'SDA' : 'SCL'}`, letters)] : []),
      ...roles(Number(n), family.name).map(({ role, field, values }) =>
        // One pad of a SERCOM has one role, wherever it is brought out.
        withWays(
          `${unit}_${role}`,
          both(letters, values ? values.map(v => ({ set: `${field} ${v}`, takes: { [`${unit} ${field}`]: String(v) } })) : [{ set: `${field} ${n}`, takes: {} }]),
          { [`${unit} PAD${n}`]: role },
        ),
      ),
    ];
  }

  const out = /^(TCC\d)_WO(\d)$/.exec(name);
  if (out) {
    // A TCC has more outputs than channels: WO4 repeats channel 0 where there are four. A dead time pair is the two
    // outputs half of them apart, and takes the place of what they would be.
    const [, unit, text] = out;
    const n = Number(text);
    const [, count, dead] = /^(\d+)( dead time)?$/.exec(family.tcc[unit])!;
    const channel = `${unit} channel ${n % Number(count)}`;
    return [
      withWays(name, letters, { [channel]: name, [`${unit} output ${n}`]: 'alone' }),
      ...(dead
        ? [
            withWays(
              `${unit}_${n < 4 ? 'LS' : 'HS'}${n % 4}`,
              letters.map(l => ({ ...l, set: `${l.set}, WO${n} with dead time` })),
              { [`${unit} channel ${n % 4}`]: 'a pair', [`${unit} output ${n}`]: 'a pair' },
            ),
          ]
        : []),
    ];
  }
  // The D5x's SDO goes by clock unit 0; everything else of a unit by its own.
  const i2s = /^I2S_(?:SCK|FS|MCK)(\d)$/.exec(name);
  return [withWays(name, letters, i2s ? { 'I2S clock unit': i2s[1] } : name === 'I2S_SDO' ? { 'I2S clock unit': '0' } : {})];
}

/** A pad's entries in the table, corrected: "PA03", ["ADC_AIN1:B", "DAC_VREFP:B"]. */
function entriesOf(line: string, pad: string, entries: string[]): string[] {
  const named = entries.map(e => {
    const [name, how] = e.split(':');
    const is = NAMES.find(([from]) => from.test(name));
    return [is ? name.replace(is[0], is[1](pad)) : name, how].filter(Boolean).join(':');
  });
  const more = HAS.filter(([l, p, e]) => l.test(line) && p === pad && !named.includes(e)).map(h => h[2]);
  return [...named, ...more].filter(e => !HAS_NOT.some(([l, fn, p = pad]) => l.test(line) && p === pad && fn.test(e.split(':')[0])));
}

/** One line: its part of the family's table, and the rules. */
export function sam(family: Family, line: string): Chip {
  const { lacks, packages: packed } = family.lines[line];
  const packages = packed.map((p): Package => ({
    name: p.name,
    parts: p.parts.split(' '),
    pins: Object.fromEntries(family.pinouts[p.pinout].split(' ').map(x => x.split(':'))),
  }));
  const used = new Set(packages.flatMap(p => Object.values(p.pins)));
  const without = new Set(lacks.split(' '));

  const pads: Record<string, Pad> = {};
  for (const row of family.pads.trim().split(/\r?\n/)) {
    const [pad, ...listed] = row.split(' ');
    if (!used.has(pad)) continue;
    const lacking = (fn: string) => without.has(fn.split('_', 1)[0]) || without.has(`${pad}:${fn}`);
    const entries = entriesOf(line, pad, listed.filter(e => !lacking(e.split(':')[0])));
    pads[pad] = {
      functions: [...merged(entries.flatMap(e => functionsOf(e, pad, family))), { name: 'GPIO' }],
    };
  }

  const debug = (pad: string, name: string, more: Partial<Pad>) => {
    if (!pads[pad]) return;
    Object.assign(pads[pad], { avoid: DEBUG, ...more });
    pads[pad].functions.push({ name, avoid: '' });
  };
  debug('PA30', 'SWD_SWCLK', { startup: { idle: 'pulled up', low: HELD, needs: 'high' } });
  debug('PA31', 'SWD_SWDIO', {});
  if (SETS.test(family.name)) {
    pads.PB30?.functions.push({ name: 'SWD_SWO', set: 'PMUX H' });
    for (const pad of ['PA24', 'PA25']) if (pads[pad]) pads[pad].startup = { idle: 'pulled down' };
  }
  // The small ones have no reset pin of its own.
  if (/^SAMD(09|1)/.test(family.name) && pads.PA28)
    Object.assign(pads.PA28, {
      avoid: 'The reset pin until the firmware turns that off (EXTCTRL).',
      startup: { idle: 'pulled up', low: 'the chip is held in reset.', needs: 'high' },
    });

  const instances = [...new Set(Object.values(pads).flatMap(p => p.functions.map(f => instanceOf(f.name))))];
  const [title, revision, file] = SOURCES[family.name];
  return {
    name: line,
    maker: 'Microchip',
    sources: [
      { title, revision, url: `https://ww1.microchip.com/downloads/${file.startsWith('Atmel') ? 'en/DeviceDoc' : 'aemDocuments/documents/MCU32/ProductDocuments/DataSheets'}/${file}` },
      { title: family.pack.split(' ')[0], revision: family.pack.split(' ')[1], url: 'https://packs.download.microchip.com/' },
    ],
    packages,
    pads,
    kinds: kindsOf(KINDS, pads),
    shared: Object.fromEntries(Object.entries(SHARED).filter(([p]) => instances.some(matcher(p)))),
  };
}
