// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Microchip's AVRs from before the PORTMUX: the ATmegas, ATtinys, AT90USBs, and AT90CANs. Each function is on one pad,
// or on two with a bit that chooses. A table for each family (avr-classic/, made by chips/scripts/avr-classic-table.ts)
// and the rules here. What is different from one datasheet to the next is in CHIPS.

import { type Chip, type Fn, instanceOf, matcher, type Package, type Pad } from '../format.ts';
import type { Family } from './avr.ts';
import { kindsOf } from './kinds.ts';

export type { Family };

const KINDS: Chip['kinds'] = {
  GPIO: { IN: 'GPIO GPIO_IN', OUT: 'GPIO', IO: 'GPIO', INT: 'INT# PCINT#' },
  // (As the controller: the USI's DO is then MOSI.)
  SPI: {
    SCK: 'SPI_SCK SPI#_SCK USI_USCK', MOSI: 'SPI_MOSI SPI#_MOSI USI_DO', MISO: 'SPI_MISO SPI#_MISO USI_DI', CS: 'SPI_SS SPI#_SS',
  },
  UART: {
    TX: 'USART_TXD USART#_TXD LINUART_TXLIN', RX: 'USART_RXD USART#_RXD LINUART_RXLIN', RTS: 'USART#_RTS', CTS: 'USART#_CTS',
  },
  I2C: { SDA: 'TWI_SDA TWI#_SDA USI_SDA', SCL: 'TWI_SCL TWI#_SCL USI_SCL' },
  CAN: { TX: 'CAN_TXCAN', RX: 'CAN_RXCAN' },
  PWM: {
    OUT:
      'TC#_OC#A TC#_OC#B TC#_OC#C TC#_OC#D TC#_OC# TC1_OC1AU TC1_OC1AV TC1_OC1AW TC1_OC1AX TC1_OC1BU TC1_OC1BV TC1_OC1BW TC1_OC1BX ' +
      'PSC_PSCOUT#A PSC_PSCOUT#B',
  },
  'Motor PWM': {
    UH: 'PSC_PSCOUT0A TC4_OC4A TC1_OC1A', UL: 'PSC_PSCOUT0B TC4_OC4A_N TC1_OC1A_N',
    VH: 'PSC_PSCOUT1A TC4_OC4B TC1_OC1B', VL: 'PSC_PSCOUT1B TC4_OC4B_N TC1_OC1B_N',
    WH: 'PSC_PSCOUT2A TC4_OC4D TC1_OC1D', WL: 'PSC_PSCOUT2B TC4_OC4D_N TC1_OC1D_N',
  },
  ADC: { IN: 'ADC_ADC#' },
  DAC: { OUT: 'DAC_D2A' },
  USB: { DP: 'USB_DP', DM: 'USB_DM' },
  Crystal: { IN: 'CLOCK_XTAL1', OUT: 'CLOCK_XTAL2' },
  '32 kHz crystal': { IN: 'TC#_TOSC1 CLOCK_XTAL1', OUT: 'TC#_TOSC2 CLOCK_XTAL2' },
  Clock: { OUT: 'CLOCK_CLKO' },
};

const SHARED: Record<string, string> = {
  'TC#': 'frequency', PSC: 'frequency', ADC: '', AC: '', AMP: '', CLOCK: '', LCD: '', XMEM: '',
};

interface Source {
  /** Its name in test/datasheets/. */
  table: string;
  title: string;
  revision: string;
  /** At Microchip's (DOCS). */
  file: string;
  /** The reset pin that a fuse makes a GPIO. Left out: reset has a pin of its own. */
  reset?: string;
  /** JTAG, which is on as the chip is delivered. */
  jtag?: string;
  /** The pin that starts the bootloader when it is low at reset. */
  hwb?: string;
  /** The main oscillator does 32 kHz too. */
  slow?: true;
  /** The TWI can't be the controller of its bus. */
  client?: true;
}

const DOCS = 'https://ww1.microchip.com/downloads/en/DeviceDoc/';
const PF = 'PF4 PF5 PF6 PF7';
const PC = 'PC2 PC3 PC4 PC5';
/** The chips of each datasheet, and what it has of its own. */
export const CHIPS: [chips: RegExp, source: Source][] = [
  [/^ATmega(48|88|168|328)(A|P|PA)?$/, {
    table: 'atmega328p', title: 'DS40002061', revision: 'Rev B', reset: 'PC6', slow: true,
    file: 'ATmega48A-PA-88A-PA-168A-PA-328-P-DS-DS40002061B.pdf',
  }],
  [/^ATmega328PB$/, { table: 'atmega328pb', title: 'DS40001906', revision: 'Rev C', reset: 'PC6', slow: true, file: '40001906C.pdf' }],
  [/^ATmega(48|88|168)PB$/, { table: 'atmega168pb', title: 'DS40001909', revision: 'Rev A', reset: 'PC6', slow: true, file: '40001909A.pdf' }],
  [/^ATmega8A?$/, {
    table: 'atmega8', title: 'Atmel-2486', revision: 'Rev AA', reset: 'PC6', slow: true,
    file: 'atmel-2486-8-bit-avr-microcontroller-atmega8_l_datasheet.pdf',
  }],
  [/^ATmega(16|32)A?$/, { table: 'atmega32', title: 'Atmel-2503', revision: 'Rev P', jtag: PC, slow: true, file: 'doc2503.pdf' }],
  [/^ATmega(164|324|644|1284)(A|P|PA)?$/, {
    table: 'atmega1284', title: 'Atmel-8272', revision: 'Rev G', jtag: PC, slow: true,
    file: 'Atmel-8272-8-bit-AVR-microcontroller-ATmega164A_PA-324A_PA-644A_PA-1284_P_datasheet.pdf',
  }],
  [/^ATmega(64|128)A?$/, { table: 'atmega128', title: 'Atmel-2467', revision: 'Rev X', jtag: PF, slow: true, file: 'doc2467.pdf' }],
  [/^ATmega(640|128[01]|256[01])$/, {
    table: 'atmega2560', title: 'Atmel-2549', revision: 'Rev Q', jtag: PF, slow: true,
    file: 'Atmel-2549-8-bit-AVR-Microcontroller-ATmega640-1280-1281-2560-2561_datasheet.pdf',
  }],
  [/^ATmega(16|32)U4$/, {
    table: 'atmega16u4', title: 'Atmel-7766', revision: 'Rev J', jtag: PF, hwb: 'PE2', slow: true,
    file: 'Atmel-7766-8-bit-AVR-ATmega16U4-32U4_Datasheet.pdf',
  }],
  [/^(ATmega(8|16|32)U2|AT90USB(8|16)2)$/, {
    table: 'atmega16u2', title: 'Atmel-7799', revision: 'Rev E', reset: 'PC1', hwb: 'PD7', file: 'doc7799.pdf',
  }],
  [/^AT90USB(64|128)[67]$/, {
    table: 'at90usb1286', title: 'Atmel-7593', revision: 'Rev L', jtag: PF, hwb: 'PE2', slow: true, file: 'doc7593.pdf',
  }],
  [/^ATmega(169|329|649)(A|P|PA)?$/, {
    table: 'atmega169a', title: 'Atmel-8284', revision: 'Rev F', reset: 'PG5', jtag: PF,
    file: 'atmel-8284-8-bit-avr-microcontroller-atmega169a_pa_329a_pa_3290a_pa_649a_p_6490a_p_datasheet.pdf',
  }],
  [/^ATmega(16|32|64)M1$/, {
    table: 'atmega16m1', title: 'Atmel-8209', revision: 'Rev F', reset: 'PE0',
    file: 'Atmel-8209-8-bit%20AVR%20ATmega16M1-32M1-64M1_Datasheet.pdf',
  }],
  [/^AT90CAN(32|64|128)$/, { table: 'at90can128', title: 'Atmel-7679', revision: 'Rev H', jtag: PF, slow: true, file: 'doc7679.pdf' }],
  [/^ATtiny(4|5|9|10)$/, {
    table: 'attiny10', title: 'Atmel-8127', revision: 'Rev H', reset: 'PB3',
    file: 'Atmel-8127-AVR-8-bit-Microcontroller-ATtiny4-ATtiny5-ATtiny9-ATtiny10_Datasheet.pdf',
  }],
  [/^ATtiny10[24]$/, {
    table: 'attiny102', title: 'Atmel-42505', revision: 'Rev D', reset: 'PA2',
    file: 'Atmel-42505-8-bit-AVR-Microcontrollers-ATtiny102-ATtiny104_Datasheet.pdf',
  }],
  [/^ATtiny13A?$/, {
    table: 'attiny13a', title: 'DS40002307', revision: 'Rev A', reset: 'PB5',
    file: 'https://ww1.microchip.com/downloads/aemDocuments/documents/MCU08/ProductDocuments/DataSheets/ATtiny13A-Data-Sheet-DS40002307A.pdf',
  }],
  [/^ATtiny20$/, {
    table: 'attiny20', title: 'Atmel-8235', revision: 'Rev F', reset: 'PB3', client: true,
    file: 'atmel-8235-8-bit-avr-microcontroller-attiny20_datasheet.pdf',
  }],
  [/^ATtiny[248]4A?$/, { table: 'attiny24a', title: 'Atmel-8183', revision: 'Rev F', reset: 'PB3', slow: true, file: 'doc8183.pdf' }],
  [/^ATtiny(2313A?|4313)$/, { table: 'attiny2313a', title: 'Atmel-8246', revision: 'Rev B', reset: 'PA2', file: 'doc8246.pdf' }],
  [/^ATtiny[248]5$/, {
    table: 'attiny25', title: 'Atmel-2586', revision: 'Rev Q', reset: 'PB5', slow: true,
    file: 'atmel-2586-avr-8-bit-microcontroller-attiny25-attiny45-attiny85_datasheet.pdf',
  }],
  [/^ATtiny[248]61A?$/, { table: 'attiny261a', title: 'Atmel-8197', revision: 'Rev C', reset: 'PB7', slow: true, file: 'doc8197.pdf' }],
  [/^ATtiny40$/, {
    table: 'attiny40', title: 'Atmel-8263', revision: 'Rev B', reset: 'PC3', client: true,
    file: 'atmel-8263-8-bit-avr-microcontroller-tinyavr-attiny40_datasheet.pdf',
  }],
  [/^ATtiny[48]41$/, {
    table: 'attiny441', title: 'Atmel-8495', revision: 'Rev H', reset: 'PB3', slow: true, client: true,
    file: 'Atmel-8495-8-bit-AVR-Microcontrollers-ATtiny441-ATtiny841_Datasheet.pdf',
  }],
  [/^ATtiny[48]8$/, { table: 'attiny48', title: 'Atmel-8008', revision: 'Rev H', reset: 'PC6', file: 'doc8008.pdf' }],
  [/^ATtiny(8|16)7$/, {
    table: 'attiny167', title: 'Atmel-8265', revision: 'Rev D', reset: 'PB7', slow: true,
    file: 'Atmel-8265-8-bit-AVR-Microcontroller-tinyAVR-ATtiny87-ATtiny167_datasheet.pdf',
  }],
  [/^ATtiny828$/, { table: 'attiny828', title: 'Atmel-8371', revision: 'Rev A', reset: 'PD2', client: true, file: 'doc8371.pdf' }],
  [/^ATtiny1634$/, {
    table: 'attiny1634', title: 'Atmel-8303', revision: 'Rev H', reset: 'PC3', client: true,
    file: 'Atmel-8303-8-bit-AVR-Microcontroller-tinyAVR-ATtiny1634_Datasheet.pdf',
  }],
];

/** What a table's entry means for the firmware, and for the other pads. USI_DI:USIPP.USIPOS=1 is there by that bit. */
function functionOf(entry: string, pad: string, chip: Source): Fn {
  const [name, how] = entry.split(':');
  // An output of a timer that can be on several pads, by a register with a field for each.
  const routed = /^(TOCPMSA\.TOCC\d)=(OC\d\w)$/.exec(how ?? '');
  if (routed) return { name, set: `${routed[1]} = ${routed[2]}`, takes: { [`output ${routed[2]}`]: pad } };
  const avoid = chip.client && /^TWI_/.test(name) ? { avoid: "The TWI here is a client only: it can't run the bus." } : {};
  if (how) {
    const [bit, value] = how.split('=');
    return { name, set: `${bit} = ${value}`, takes: { [bit]: value }, ...avoid };
  }
  // The ATtiny167's two outputs are on four pads each, all at once if the firmware says so.
  const copy = /^TC1_(OC1[AB])[U-X]$/.exec(name);
  if (copy) return { name, set: `TCCR1D.${name.slice(4)} = 1`, takes: { [`output ${copy[1]}`]: pad } };
  if (name.endsWith('_N')) return { name, set: 'inverted, with dead time' };
  if (name === 'CLOCK_CLKO') return { name, set: 'Fuse CKOUT' };
  return { name, ...avoid };
}

const RESET_OFF = 'Reset pin off';
const HWB_OFF = 'HWB off';

/** One line: its part of the family's table, and the rules. */
export function avrClassic(family: Family, line: string): Chip {
  const { lacks, packages: packed } = family.lines[line];
  const packages = packed.map((p): Package => ({
    name: p.name,
    parts: p.parts.split(' '),
    pins: Object.fromEntries(family.pinouts[p.pinout].split(' ').map(x => x.split(':'))),
  }));
  const used = new Set(packages.flatMap(p => Object.values(p.pins)));
  const without = new Set(lacks.split(' '));
  // ATmega328P-??A* is an ATmega328P, and ATtiny85V-??P* an ATtiny85.
  const device = packages[0].parts[0].split('-')[0].replace(/[LV]$/, '');
  const source = CHIPS.find(([chips]) => chips.test(device))![1];
  const { reset, jtag, hwb } = source;

  const pads: Record<string, Pad> = {};
  for (const row of family.pads.trim().split(/\r?\n/)) {
    const [pad, ...entries] = row.split(' ');
    if (!used.has(pad)) continue;
    const lacking = (fn: string) => without.has(fn.split('_', 1)[0]) || without.has(`${pad}:${fn}`);
    pads[pad] = { functions: entries.filter(e => !lacking(e.split(':')[0])).map(e => functionOf(e, pad, source)) };
    // (XTAL1, ADC6, and DP are for that alone. The ATmega169's reset pin is an input once it is free.)
    if (/^P[A-L]\d$/.test(pad)) pads[pad].functions.push({ name: pad === reset && pad === 'PG5' ? 'GPIO_IN' : 'GPIO' });
  }

  const config: NonNullable<Chip['config']> = {};
  if (reset) {
    pads[reset].config = RESET_OFF;
    config[RESET_OFF] = {
      how: `Program the fuse RSTDISBL: ${reset} is then a GPIO, often with a weaker output than the others. Programming the chip again needs a high-voltage programmer.`,
    };
  }
  for (const pad of jtag?.split(' ') ?? []) {
    pads[pad].avoid = 'JTAG, until the fuse JTAGEN is off or the firmware sets JTD.';
    for (const f of pads[pad].functions) if (f.name.startsWith('JTAG_')) f.avoid = '';
  }
  if (hwb) {
    pads[hwb].startup = { needs: 'high', low: 'the bootloader starts instead of your firmware (HWB).', unless: HWB_OFF };
    config[HWB_OFF] = { how: `Fuse HWBE off: ${hwb} isn't read at reset. It is on in a new chip.` };
  }

  const kinds = kindsOf(KINDS, pads);
  // A motor takes three pairs, and the ATtiny25 to 85 have two.
  if (kinds['Motor PWM'] && Object.keys(kinds['Motor PWM']).length < 6) delete kinds['Motor PWM'];
  const slow = kinds['32 kHz crystal'];
  if (slow && !source.slow)
    for (const signal of Object.keys(slow)) {
      slow[signal] = slow[signal].split(' ').filter(p => !p.startsWith('CLOCK')).join(' ');
      if (!slow[signal]) delete slow[signal];
    }
  // (Some have an input for a clock, and no crystal.)
  for (const kind of ['Crystal', '32 kHz crystal']) if (kinds[kind] && !(kinds[kind].IN && kinds[kind].OUT)) delete kinds[kind];

  const instances = [...new Set(Object.values(pads).flatMap(p => p.functions.map(f => instanceOf(f.name))))];
  const [pack, revision] = family.pack.split(' ');
  return {
    name: line,
    maker: 'Microchip',
    sources: [
      { title: source.title, revision: source.revision, url: new URL(source.file, DOCS).href },
      { title: pack, revision, url: 'https://packs.download.microchip.com/' },
    ],
    packages,
    pads,
    kinds,
    shared: Object.fromEntries(Object.entries(SHARED).filter(([p]) => instances.some(matcher(p)))),
    ...(Object.keys(config).length && { config }),
  };
}
