// SPDX-License-Identifier: AGPL-3.0-or-later
//
// STM32: a table for each die (made by chips/scripts/stm32-table.ts) and the rules here, the same for all of them. For
// chips with alternate function numbers; the F1, which remaps a whole peripheral at once, needs `takes` for that.

import { type Chip, type Fn, instanceOf, matcher, type Pad, type Startup } from '../format.ts';

const KINDS: Chip['kinds'] = {
  GPIO: { IN: 'GPIO', OUT: 'GPIO', IO: 'GPIO', INT: 'EXTI#' },
  SPI: { SCK: 'SPI#_SCK', MOSI: 'SPI#_MOSI', MISO: 'SPI#_MISO', CS: 'SPI#_NSS' },
  UART: {
    TX: 'USART#_TX UART#_TX LPUART#_TX', RX: 'USART#_RX UART#_RX LPUART#_RX',
    CTS: 'USART#_CTS UART#_CTS LPUART#_CTS', RTS: 'USART#_RTS UART#_RTS LPUART#_RTS', DE: 'USART#_DE UART#_DE LPUART#_DE',
  },
  I2C: { SDA: 'I2C#_SDA', SCL: 'I2C#_SCL', SMBA: 'I2C#_SMBA' },
  I2S: { SCK: 'I2S#_CK', WS: 'I2S#_WS', SD: 'I2S#_SD', MCK: 'I2S#_MCK' },
  CAN: { TX: 'FDCAN#_TX CAN_TX CAN#_TX', RX: 'FDCAN#_RX CAN_RX CAN#_RX' },
  PWM: { OUT: 'TIM#_CH#' },
  'Motor PWM': {
    UH: 'TIM#_CH1', UL: 'TIM#_CH1N', VH: 'TIM#_CH2', VL: 'TIM#_CH2N', WH: 'TIM#_CH3', WL: 'TIM#_CH3N',
    BREAK: 'TIM#_BKIN',
  },
  Encoder: { A: 'TIM#_CH1', B: 'TIM#_CH2', INDEX: 'TIM#_ETR' },
  ADC: { IN: 'ADC#_IN#' },
  DAC: { OUT: 'DAC#_OUT#' },
  USB: { DP: 'USB_DP', DM: 'USB_DM' },
  'USB-C': { CC1: 'UCPD#_CC1', CC2: 'UCPD#_CC2' },
  SWD: { SWDIO: 'SYS_JTMS-SWDIO', SWCLK: 'SYS_JTCK-SWCLK', SWO: 'SYS_JTDO-SWO' },
  Crystal: { IN: 'RCC_OSC_IN', OUT: 'RCC_OSC_OUT' },
  '32 kHz crystal': { IN: 'RCC_OSC32_IN', OUT: 'RCC_OSC32_OUT' },
  Clock: { OUT: 'RCC_MCO RCC_MCO_#' },
};

const SHARED: Record<string, string> = {
  'TIM#': 'frequency', 'LPTIM#': 'frequency',
  'ADC#': '', 'DAC#': '', 'SAI#': '', RCC: '', RTC: '', SYS: '',
};

/** After reset the debug port has its pins, with these pulls. */
const PULLS: Record<string, Startup> = {
  PA13: { idle: 'pulled up' },
  PA14: { idle: 'pulled down' },
  PA15: { idle: 'pulled up' },
  PB4: { idle: 'pulled up' },
};

/** SPI and I2S are one block. */
const I2S = matcher('I2S#');

export function stm32(about: {
  name: string;
  sources: Chip['sources'];
  table: { pads: string; packages: { name: string; parts: string; pins: string }[] };
  avoid: Record<string, string>;
  /** What the pads do and are read for at reset, besides the debug pins' pulls. */
  startup: Record<string, Startup>;
  config: Chip['config'];
  /** Pads that are something else until a setting in the option bytes frees them. */
  only: Record<string, string>;
  /** Where ST's data and the datasheet differ: the function, the pad in the table, the pad it is on. */
  corrections?: [name: string, from: string, to: string][];
}): Chip {
  const pads: Record<string, Pad> = {};
  for (const line of about.table.pads.trim().split('\n')) {
    const [pad, ...names] = line.split(' ');
    const functions = names.map((n): Fn => {
      const [name, af] = n.split(':');
      // The debug pins are to avoid for anything but debugging.
      return { name, ...(af && { set: `AF${af}` }), ...(/SWDIO|SWCLK/.test(name) && { avoid: '' }) };
    });
    // An interrupt line has one pin: PA3 or PB3, not both.
    functions.push({ name: 'GPIO' }, { name: `EXTI${/\d+$/.exec(pad)![0]}` });
    const [avoid, startup, only] = [about.avoid[pad], about.startup[pad] ?? PULLS[pad], about.only[pad]];
    if (only) for (const f of functions) f.config = only;
    pads[pad] = { functions, ...(avoid && { avoid }), ...(startup && { startup }) };
  }
  for (const [name, from, to] of about.corrections ?? []) {
    const at = pads[from].functions.findIndex(f => f.name === name);
    if (at < 0) throw new Error(`${about.name}: ${from} has no ${name} to correct`);
    pads[to].functions.push(...pads[from].functions.splice(at, 1));
  }
  const names = [...new Set(Object.values(pads).flatMap(p => p.functions.map(f => f.name)))];
  const instances = [...new Set(names.map(instanceOf))];
  const has = (patterns: string, list: string[]) => patterns.split(' ').filter(p => list.some(matcher(p))).join(' ');
  // Only what this die has.
  const kinds = Object.entries(KINDS)
    .map(([kind, signals]) => [
      kind,
      Object.fromEntries(Object.entries(signals).map(([s, p]) => [s, has(p, names)]).filter(([, p]) => p)),
    ] as const)
    .filter(([, signals]) => Object.keys(signals).length);
  return {
    name: about.name,
    maker: 'STMicroelectronics',
    sources: about.sources,
    packages: about.table.packages.map(p => ({
      name: p.name,
      parts: p.parts.split(' '),
      pins: Object.fromEntries(p.pins.split(' ').map(x => x.split(':'))),
    })),
    pads,
    kinds: Object.fromEntries(kinds),
    shared: Object.fromEntries(Object.entries(SHARED).filter(([p]) => instances.some(matcher(p)))),
    config: about.config,
    same: Object.fromEntries(instances.filter(I2S).map(i => [i, i.replace('I2S', 'SPI')])),
  };
}
