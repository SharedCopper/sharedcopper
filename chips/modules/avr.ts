// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Microchip's AVRs with a PORTMUX: the megaAVR 0-series, the tinyAVR 0-, 1-, and 2-series, and the AVR DA, DB, DD, DU,
// EA, and EB. A table for each family (avr/, made by chips/scripts/avr-table.ts) and the rules here, the same for all of
// them. What the device packs don't say is from the datasheets in SOURCES: the fuses for the reset pin and UPDI, and
// what a timer's outputs are.

import { type Chip, type Fn, instanceOf, matcher, type Package, type Pad } from '../format.ts';
import { kindsOf } from './kinds.ts';

/** What the script gives for a family. */
export interface Family {
  name: string;
  pack: string;
  /** A line for each pad: its functions, each with the positions in PORTMUX that put it there; none: it is only there. */
  pads: string;
  /** Each line: what it lacks (whole peripherals, or a function of a pad), and its packages. */
  lines: Record<string, { lacks: string; packages: { name: string; parts: string; pinout: string }[] }>;
  pinouts: Record<string, string>;
}

const KINDS: Chip['kinds'] = {
  GPIO: { IN: 'GPIO GPIO_IN', OUT: 'GPIO', IO: 'GPIO', INT: 'GPIO GPIO_IN' },
  SPI: { SCK: 'SPI#_SCK', MOSI: 'SPI#_MOSI', MISO: 'SPI#_MISO', CS: 'SPI#_SS' },
  UART: { TX: 'USART#_TXD', RX: 'USART#_RXD', DE: 'USART#_XDIR' },
  I2C: { SDA: 'TWI#_SDA', SCL: 'TWI#_SCL' },
  PWM: { OUT: 'TCA#_WO# TCB#_WO TCD#_WOA TCD#_WOB TCE#_WO0 TCE#_WO1 TCE#_WO2 TCE#_WO3 TCF#_WO#' },
  'Motor PWM': {
    UH: 'TCE#_HS0', UL: 'TCE#_LS0', VH: 'TCE#_HS1', VL: 'TCE#_LS1', WH: 'TCE#_HS2', WL: 'TCE#_LS2',
  },
  ADC: { IN: 'ADC#_AIN#' },
  DAC: { OUT: 'DAC#_OUT' },
  Touch: { IN: 'PTC_Y#' },
  USB: { DP: 'USB_DP', DM: 'USB_DM' },
  Crystal: { IN: 'CLKCTRL_XTALHF1', OUT: 'CLKCTRL_XTALHF2' },
  '32 kHz crystal': { IN: 'CLKCTRL_XTAL32K1', OUT: 'CLKCTRL_XTAL32K2' },
  Clock: { OUT: 'CLKCTRL_CLKOUT' },
};

const SHARED: Record<string, string> = {
  'TCA#': 'frequency', 'TCD#': 'frequency', 'TCE#': 'frequency', 'TCF#': 'frequency',
  'ADC#': '', 'AC#': '', 'ZCD#': '', CCL: '', CLKCTRL: '', EVSYS: '', OPAMP: '', PTC: '',
};

const AT = 'https://ww1.microchip.com/downloads/en/DeviceDoc/';
const DOCS = 'https://ww1.microchip.com/downloads/aemDocuments/documents/MCU08/ProductDocuments/DataSheets/';
/** The datasheets: the chips each is for, its name in test/datasheets/, and what it is. (Not all are at Microchip's in the open.) */
export const SOURCES: [chips: RegExp, table: string, title: string, revision: string, url: string][] = [
  [/^ATmega(8|16|32|48)0[89]/, 'atmega4809', 'DS40002173', 'Rev C', `${DOCS}ATmega4808-09-DataSheet-DS40002173C.pdf`],
  [/^ATtiny(2|4)0/, 'attiny406', 'DS40002318', 'Rev A', `${AT}ATtiny202-204-402-404-406-DataSheet-DS40002318A.pdf`],
  [/^ATtiny(8|16)04/, 'attiny1604', 'DS40002028', 'Rev A', `${AT}ATtiny804_1604-Data-Sheet-40002028A.pdf`],
  [/^ATtiny(8|16)06/, 'attiny1606', 'DS40002029', 'Rev A', `${AT}ATtiny806_1606_Data_Sheet_40002029A.pdf`],
  [/^ATtiny(8|16)07/, 'attiny1607', 'DS40002030', 'Rev A', `${AT}ATtiny807_1607-Data-Sheet-40002030A.pdf`],
  [/^ATtiny(21[24]|41[246])/, 'attiny416', 'DS40002287', 'Rev A', `${AT}ATtiny212-214-412-414-416-DataSheet-DS40002287A.pdf`],
  [/^ATtiny(417|81[467])/, 'attiny817', 'DS40002288', 'Rev A', `${AT}ATtiny417-814-816-817-DataSheet-DS40002288A.pdf`],
  [/^ATtiny161[467]/, 'attiny1617', 'DS40002204', 'Rev A', `${AT}ATtiny1614-16-17-DataSheet-DS40002204A.pdf`],
  [/^ATtiny321[67]/, 'attiny3217', 'DS40002205', 'Rev A', `${AT}ATtiny3216-17-DataSheet-DS40002205A.pdf`],
  [/^ATtiny[48]2[467]/, 'attiny827', 'DS40002311', 'Rev A', `${AT}ATtiny424-426-427-824-826-827-DataSheet-DS40002311A.pdf`],
  [/^ATtiny162[467]/, 'attiny1627', 'DS40002234', 'Rev A', `${AT}ATtiny1624-26-27-DataSheet-DS40002234A.pdf`],
  [/^ATtiny322[467]/, 'attiny3227', 'DS40002345', 'Rev A', `${AT}ATtiny3224-3226-3227-Data-Sheet-DS40002345A.pdf`],
  [/^AVR128DA/, 'avr128da', 'DS40002183', 'Rev B', `${AT}AVR128DA28-32-48-64-DataSheet-DS40002183B.pdf`],
  [/^AVR64DA/, 'avr64da', 'DS40002233', 'Rev B', `${AT}AVR64DA28-32-48-64-Data-Sheet-40002233B.pdf`],
  [/^AVR32DA/, 'avr32da', 'DS40002228', 'Rev B', `${AT}AVR32DA28-32-48-Data-Sheet-40002228B.pdf`],
  [/^AVR128DB/, 'avr128db', 'DS40002247', 'Rev A', `${AT}AVR128DB28-32-48-64-DataSheet-DS40002247A.pdf`],
  [/^AVR64DB/, 'avr64db', 'DS40002300', 'Rev A', `${AT}AVR64DB28-32-48-64-DataSheet-DS40002300A.pdf`],
  [/^AVR32DB/, 'avr32db', 'DS40002301', 'Rev A', `${AT}AVR32DB28-32-48-DataSheet-DS40002301A.pdf`],
  [/^AVR\d+DD(14|20)/, 'avr32dd20', 'DS40002413', 'Rev B', `${DOCS}AVR32-16DD20-14-Complete-DataSheet-DS40002413.pdf`],
  [/^AVR\d+DD(28|32)/, 'avr64dd32', 'DS40002315', 'Rev C', `${DOCS}AVR64DD32-28-Complete-DataSheet-DS40002315.pdf`],
  [/^AVR\d+DU/, 'avr64du', 'DS40002576', 'Rev B', 'https://docs.rs-online.com/49b4/A700000014021894.pdf'],
  [/^AVR64EA/, 'avr64ea', 'DS40002443', 'Rev A', 'https://docs.rs-online.com/35e4/A700000014022030.pdf'],
  [/^AVR(16|32)EA/, 'avr32ea', 'DS40002497', 'Rev A', 'https://docs.rs-online.com/8f5f/A700000014021936.pdf'],
  [/^AVR\d+EB/, 'avr32eb', 'DS40002522', 'Rev A', 'https://docs.rs-online.com/3570/A700000014021806.pdf'],
];

/** The field of PORTMUX that a function's position is in. */
export function fieldOf(fn: string, family: string): string {
  if (/^tinyAVR [012]/.test(family) && fn.startsWith('TCA0_')) return `TCA0${fn.slice(-1)}`; // each output for itself
  return /^CCL_(LUT\d)/.exec(fn)?.[1] ?? /^EVSYS_(EVOUT\w)/.exec(fn)?.[1] ?? instanceOf(fn);
}

/** What else a function takes up, and what has to be set for it besides its position. */
function rules(name: string): { set?: string; takes?: Fn['takes'] } {
  // Three outputs of a TCA are its usual ones, and the next three the upper halves of its registers.
  if (/^TCA\d_WO[345]$/.test(name)) return { set: 'split mode' };
  const e = /^TCE0_WO(\d)$/.exec(name);
  if (!e) return {};
  // The TCE's four channels are on outputs 0 to 3, or each is a pair with dead time: channel 1 on outputs 2 and 3.
  const n = Number(e[1]);
  return { takes: { [`TCE0 output ${n}`]: 'alone', ...(n < 4 && { [`TCE0 channel ${n}`]: 'alone' }) } };
}

/** The functions of a table's entry: TCE0_WO2:PORTA|PORTC is there by either, and is a pair's output too. */
function functionsOf(entry: string, family: Family): Fn[] {
  const [name, how] = entry.split(':');
  const field = fieldOf(name, family.name);
  const make = (name: string, { set, takes = {} }: ReturnType<typeof rules>): Fn => {
    const ways = (how?.split('|') ?? []).map(route => ({
      set: [`PORTMUX ${field} = ${route}`, set].filter(Boolean).join(', '),
      takes: { [`PORTMUX ${field}`]: route },
    }));
    if (ways.length > 1) return { name, ways, ...(Object.keys(takes).length && { takes }) };
    const all = { ...takes, ...ways[0]?.takes };
    const one = ways[0]?.set ?? set;
    return { name, ...(one && { set: one }), ...(Object.keys(all).length && { takes: all }) };
  };
  const out = [make(name, rules(name))];
  const pair = /^TCE0_WO(\d)$/.exec(name);
  if (pair) {
    const n = Number(pair[1]);
    const channel = n >> 1;
    const takes = { [`TCE0 output ${n}`]: 'a pair', [`TCE0 channel ${channel}`]: 'a pair' };
    out.push(make(`TCE0_${n % 2 ? 'HS' : 'LS'}${channel}`, { set: `WEX0 WO${n} with dead time`, takes }));
  }
  return out;
}

const UPDI_OFF = 'UPDI pin off';

/** One line: its part of the family's table, and the rules. */
export function avr(family: Family, line: string): Chip {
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
    const [pad, ...entries] = row.split(' ');
    if (!used.has(pad)) continue;
    const lacking = (fn: string) => without.has(fn.split('_', 1)[0]) || without.has(`${pad}:${fn}`);
    pads[pad] = {
      functions: [
        ...entries.filter(e => !lacking(e.split(':')[0]) && !/^(RESET|UPDI)/.test(e)).flatMap(e => functionsOf(e, family)),
        ...(/^D[PM]$/.test(pad) ? [] : [{ name: 'GPIO' }]),
      ],
    };
  }

  const config: NonNullable<Chip['config']> = {};
  const tiny = family.name.startsWith('tinyAVR');
  // The tinies have UPDI on PA0, which the same fuse can make the reset pin; the DD, DU, EA, and EB have it on PF7.
  const updi = tiny ? 'PA0' : /^AVR (D[DU]|E)/.test(family.name) ? 'PF7' : undefined;
  if (updi) {
    pads[updi].config = UPDI_OFF;
    config[UPDI_OFF] = {
      how: tiny
        ? 'Fuse SYSCFG0.RSTPINCFG = GPIO: PA0 is a GPIO. After that, programming the chip again takes a high-voltage pulse on PA0.'
        : 'Fuse SYSCFG0.UPDIPINCFG = GPIO: PF7 is a GPIO. After that, programming the chip again takes a high-voltage pulse on PF6.',
    };
  }
  if (family.name === 'tinyAVR 2') pads.PB4?.functions.push({ name: 'RESET', set: 'Fuse SYSCFG0.RSTPINCFG = 3' });
  if (pads.PF6) {
    pads.PF6.functions = pads.PF6.functions.map(f => (f.name === 'GPIO' && !line.startsWith('ATmega') ? { name: 'GPIO_IN' } : f));
    pads.PF6.functions.push({ name: 'RESET', set: 'Fuse SYSCFG0.RSTPINCFG = RESET', avoid: '' });
    pads.PF6.avoid = 'It is the reset pin if the fuse SYSCFG0.RSTPINCFG is RESET.';
  }
  // Port C of a DD has its own supply, and is analog only without that.
  if (family.name === 'AVR DD')
    for (const [pad, { functions }] of Object.entries(pads))
      if (pad.startsWith('PC'))
        for (const f of functions) if (/^(ADC|AC)\d_AIN/.test(f.name)) f.avoid = 'Only works with one supply for the whole chip: fuse SYSCFG1.MVSYSCFG = SINGLE, and VDDIO2 connected to VDD.';

  const instances = [...new Set(Object.values(pads).flatMap(p => p.functions.map(f => instanceOf(f.name))))];
  const parts = packages.flatMap(p => p.parts);
  return {
    name: line,
    maker: 'Microchip',
    sources: [
      ...SOURCES.filter(([chips]) => parts.some(p => chips.test(p))).map(([, , title, revision, url]) => ({ title, revision, url })),
      { title: family.pack.split(' ')[0], revision: family.pack.split(' ')[1], url: 'https://packs.download.microchip.com/' },
    ],
    packages,
    pads,
    kinds: kindsOf(KINDS, pads),
    shared: Object.fromEntries(Object.entries(SHARED).filter(([p]) => instances.some(matcher(p)))),
    ...(updi && { config }),
  };
}
