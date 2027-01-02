// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WCH's RISC-V chips: the CH32V, CH32X, and CH32L. A table for each family (ch32/, made by chips/scripts/ch32-table.ts)
// and the rules here, the same for all of them. What the tables don't say is from the datasheets in SOURCES and the
// reference manuals: how a chip starts, the reset pin's option byte, and what shares a pin with a crystal.

import { type Chip, type Fn, instanceOf, matcher, type Package, type Pad } from '../format.ts';
import type { Family } from './avr.ts';
import { kindsOf } from './kinds.ts';

/**
 * What the script gives for a family. After a function's colon is what selects it: AF7, or the positions its peripheral
 * can have for it (TIM1_CH1:0|1), or another's (I2S3_WS:SPI3=1); after an & what has to be on or off for it besides.
 */
export type { Family } from './avr.ts';

const KINDS: Chip['kinds'] = {
  GPIO: { IN: 'GPIO', OUT: 'GPIO', IO: 'GPIO', INT: 'EXTI#' },
  SPI: { SCK: 'SPI#_SCK', MOSI: 'SPI#_MOSI', MISO: 'SPI#_MISO', CS: 'SPI#_NSS' },
  UART: { TX: 'USART#_TX UART#_TX', RX: 'USART#_RX UART#_RX', CTS: 'USART#_CTS', RTS: 'USART#_RTS' },
  I2C: { SDA: 'I2C#_SDA', SCL: 'I2C#_SCL', SMBA: 'I2C#_SMBA' },
  I2S: { SCK: 'I2S#_CK', WS: 'I2S#_WS', SD: 'I2S#_SD', MCK: 'I2S#_MCK' },
  CAN: { TX: 'CAN#_TX', RX: 'CAN#_RX' },
  PWM: { OUT: 'TIM#_CH# TIM#_CH1_ETR' },
  'Motor PWM': {
    UH: 'TIM#_CH1', UL: 'TIM#_CH1N', VH: 'TIM#_CH2', VL: 'TIM#_CH2N', WH: 'TIM#_CH3', WL: 'TIM#_CH3N',
    BREAK: 'TIM#_BKIN TIM#_BK',
  },
  Encoder: { A: 'TIM#_CH1 TIM#_CH1_ETR', B: 'TIM#_CH2', INDEX: 'TIM#_ETR' },
  ADC: { IN: 'ADC#_IN#' },
  DAC: { OUT: 'DAC#_OUT' },
  USB: {
    DP: 'USB_DP USBFS_DP USBHS_DP USBHS#_DP', DM: 'USB_DM USBFS_DM USBHS_DM USBHS#_DM', VBUS: 'USBFS_VBUS', ID: 'USBFS_ID',
  },
  'USB-C': { CC1: 'USBPD_CC1', CC2: 'USBPD_CC2' },
  'SD card': { CLK: 'SDIO_CK', CMD: 'SDIO_CMD', D0: 'SDIO_D0', D1: 'SDIO_D1', D2: 'SDIO_D2', D3: 'SDIO_D3' },
  'Quad SPI': { CLK: 'QSPI_SCK', CS: 'QSPI_SCSN', D0: 'QSPI_SIO0', D1: 'QSPI_SIO1', D2: 'QSPI_SIO2', D3: 'QSPI_SIO3' },
  Ethernet: {
    TXP: 'ETH_TXP ETH_MDITP', TXN: 'ETH_TXN ETH_MDITN', RXP: 'ETH_RXP ETH_MDIRP', RXN: 'ETH_RXN ETH_MDIRN',
    LED0: 'ETH_LED0', LED1: 'ETH_LED1',
  },
  'Ethernet RMII': {
    TX_EN: 'ETH_RMII_TX_EN', TXD0: 'ETH_RMII_TXD0', TXD1: 'ETH_RMII_TXD1',
    CRS_DV: 'ETH_RMII_CRS_DV', RXD0: 'ETH_RMII_RXD0', RXD1: 'ETH_RMII_RXD1',
    CLK_IN: 'ETH_RMII_REF_CLK', MDC: 'ETH_RMII_MDC', MDIO: 'ETH_RMII_MDIO',
  },
  SWD: { SWDIO: 'SDI_SWDIO', SWCLK: 'SDI_SWCLK' },
  Crystal: { IN: 'OSC_IN', OUT: 'OSC_OUT' },
  '32 kHz crystal': { IN: 'OSC32_IN', OUT: 'OSC32_OUT' },
  Clock: { OUT: 'RCC_MCO' },
};

const SHARED: Record<string, string> = {
  'TIM#': 'frequency', LPTIM: 'frequency',
  'ADC#': '', 'DAC#': '', 'CMP#': '', OPA: '', 'OPA#': '', OSC: '', OSC32: '', RCC: '', RTC: '', PWR: '', SDI: '', SYS: '',
};

const WEAK = 'Can sink only 3 mA, at 2 MHz at most.';
const DEBUG = 'Used to load and debug firmware.';
const RESET_OFF = 'Reset pin off';

const page = (title: string) => `https://www.wch-ic.com/downloads/${title}_PDF.html`;
/** The datasheets: the chips each is for, its name in test/datasheets/, and its name and revision. */
export const SOURCES: [chips: RegExp, table: string, title: string, revision: string][] = [
  [/^CH32V002/, 'ch32v002', 'CH32V002DS0', 'V1.7'],
  [/^CH32V003/, 'ch32v003', 'CH32V003DS0', 'V1.8'],
  [/^CH32V004/, 'ch32v004', 'CH32V004DS0', 'V1.9'],
  [/^CH32V00[56]/, 'ch32v006', 'CH32V006DS0', 'V2.0'],
  [/^CH32V007/, 'ch32v007', 'CH32V007DS0', 'V1.8'],
  [/^CH32V103/, 'ch32v103', 'CH32V103DS0', 'V1.2'],
  [/^CH32V203(?!CC)/, 'ch32v203', 'CH32V203DS0', 'V3.0'],
  [/^CH32V20(5|3CC)/, 'ch32v205', 'CH32V205DS0', 'V1.3'],
  [/^CH32V208/, 'ch32v208', 'CH32V208DS0', 'V2.7'],
  [/^CH32V3/, 'ch32v307', 'CH32V20x_30xDS0', 'V3.9'],
  [/^CH32V4/, 'ch32v407', 'CH32V407DS0', 'V1.4'],
  [/^CH32L103/, 'ch32l103', 'CH32L103DS0', 'V2.1'],
  [/^CH32X03/, 'ch32x035', 'CH32X035DS0', 'V2.3'],
];

/** What the tables' conditions are about, and how to say it. */
const CONDITIONS: Record<string, string> = {
  ETH: 'Ethernet MAC', PHY: '10 Mbit/s Ethernet PHY', USBHS: 'USBHS', USBHS1: 'USBHS1', USBHS2: 'USBHS2',
};

/** A function from the table: its name, and after the colon what selects it. */
function functionOf(entry: string): Fn {
  const [, name, how] = /^([^:]*):?(.*)$/.exec(entry)!;
  // The Ethernet and USB peripherals are the ones that move others.
  const takes: Fn['takes'] = {};
  if (name.startsWith('ETH_')) takes[CONDITIONS.ETH] = 'on';
  if (/^ETH_[TR]X[PN]$/.test(name)) return { name, set: 'EXTEN_CTR ETH10M = 1', takes: { ...takes, [CONDITIONS.PHY]: 'on' } };
  const usb = /^USBHS\d?(?=_)/.exec(name)?.[0];
  if (usb) takes[CONDITIONS[usb]] = 'on';
  if (name.startsWith('OSC_')) takes.crystal = 'on';
  const interface_ = /^ETH_(R?MII)_/.exec(name)?.[1];

  const ways = how ? how.split('|').map(way => {
    const [position, ...conditions] = way.split('&');
    const set: string[] = [];
    const takes: Record<string, string> = {};
    let other: string | undefined;
    if (position.startsWith('AF')) set.push(position);
    else if (position) {
      const [value, of = instanceOf(name)] = position.split('=').reverse();
      const block = of.replace('_', ' ');
      set.push(value === '0' ? `no ${block} remap` : `${block} remap ${value}`);
      takes[`${block} remap`] = value;
    }
    if (interface_) set.push(`MII_RMII_SEL = ${interface_ === 'RMII' ? 1 : 0}`);
    for (const c of conditions) {
      const [key, state] = c.split('=');
      takes[CONDITIONS[key]] = state;
      if (state !== 'on') continue;
      set.push(`with the ${CONDITIONS[key]} on`);
      other = CONDITIONS[key];
    }
    return { set: set.join(', '), takes, ...(other && { with: other }) };
  }) : [];
  const all = { ...takes, ...(ways.length === 1 && ways[0].takes) };
  return {
    name,
    ...(ways.length > 1 ? { ways } : ways[0]?.set && { set: ways[0].set }),
    ...(ways.length === 1 && ways[0].with && { with: ways[0].with }),
    ...(Object.keys(all).length && { takes: all }),
  };
}

/** A setting and something taken, for a function that has others or several ways. */
function also(fn: Fn, set: string | undefined, takes: Record<string, string>) {
  const join = (own?: string) => [own, set].filter(Boolean).join(', ');
  if (fn.ways) for (const way of fn.ways) way.set = join(way.set);
  else if (join(fn.set)) fn.set = join(fn.set);
  fn.takes = { ...fn.takes, ...takes };
}

/** One line: its part of the family's table, and the rules. */
export function ch32(family: Family, line: string): Chip {
  const { lacks, packages: packed } = family.lines[line];
  const packages = packed.map((p): Package => ({
    name: p.name,
    parts: p.parts.split(' '),
    pins: Object.fromEntries(family.pinouts[p.pinout].split(' ').map(x => x.replaceAll('+', ' ').split(/:(.*)/s).slice(0, 2))),
  }));
  const used = new Set(packages.flatMap(p => Object.values(p.pins).flatMap(pin => pin.split(' '))));
  const without = new Set(lacks.split(' '));

  const pads: Record<string, Pad> = {};
  for (const row of family.pads.trim().split(/\r?\n/)) {
    const [pad, ...entries] = row.split(' ');
    if (!used.has(pad)) continue;
    const functions = entries.map(functionOf).filter(f => !without.has(f.name.split('_', 1)[0]) && !without.has(`${pad}:${f.name}`));
    // An interrupt line has one pin: PA3 or PB3, not both.
    const n = /^P[A-Z](\d+)$/.exec(pad)?.[1];
    if (n) functions.push({ name: 'GPIO' }, { name: `EXTI${n}` });
    pads[pad] = { functions };
  }
  const having = (pattern: RegExp) => Object.values(pads).filter(p => p.functions.some(f => pattern.test(f.name)));
  const small = /^CH32V00/.test(line);

  for (const pad of having(/^SDI_/)) {
    pad.avoid = DEBUG;
    for (const f of pad.functions) if (f.name.startsWith('SDI_')) f.avoid = '';
  }
  // Where a pad is a crystal's too, one bit gives both of them to the crystal or to everything else.
  const bit = small ? 'PA1PA2_RM' : 'PD0PD1_RM';
  for (const pad of having(/^OSC_/)) {
    if (pad.functions.length === 1) continue;
    for (const f of pad.functions) {
      const crystal = f.name.startsWith('OSC_');
      // (A small one's pins are GPIOs after reset, and the others' the crystal's.)
      also(f, crystal === small ? `${bit} = 1` : undefined, { crystal: crystal ? 'on' : 'off' });
    }
  }
  // These three are on the backup supply's switch.
  if (!small && !line.startsWith('CH32X')) for (const pad of ['PC13', 'PC14', 'PC15']) if (pads[pad]) pads[pad].avoid = WEAK;

  // BOOT0 has a pin of its own, or is joined with another, or is PE12.
  const loader: Pad['startup'] = { high: 'the loader starts instead of the firmware (BOOT0).', needs: 'low' };
  if (pads.BOOT0) pads.BOOT0.startup = loader;
  if (line.startsWith('CH32V4') && pads.PE12) pads.PE12.startup = loader;
  if (line.startsWith('CH32X') && pads.PC17) pads.PC17.startup = { high: 'the loader starts instead of the firmware.', needs: 'low' };

  // The reset pin is one as the chip comes, and an option byte can make it a GPIO; on the V007 and the CH32X it is the other way round.
  const config: NonNullable<Chip['config']> = {};
  for (const [name, pad] of Object.entries(pads)) {
    const reset = pad.functions.find(f => f.name === 'SYS_NRST');
    if (!reset) continue;
    if (/^CH32(V007|X)/.test(line)) reset.set = 'User option RST_MODE = 10';
    else {
      pad.functions = pad.functions.filter(f => f !== reset);
      Object.assign(pad, { startup: { idle: 'pulled up' }, config: RESET_OFF });
      config[RESET_OFF] = { how: `User option RST_MODE = 11: ${name} is a GPIO, and nothing outside can reset the chip.` };
    }
  }
  if (line.startsWith('CH32X'))
    for (const { functions } of Object.values(pads))
      for (const f of functions) if (/^ADC1_IN(3|7|11|15)$/.test(f.name)) f.avoid = 'Not on early chips: the fifth digit from the end of their lot number is 0.';

  const kinds = kindsOf(KINDS, pads);
  // No timer of these has three pairs in any one position.
  if (/^CH32(V203[FG]6|V208GB|V305[FG]B|V407KE|X033)/.test(line)) delete kinds['Motor PWM'];

  const instances = [...new Set(Object.values(pads).flatMap(p => p.functions.map(f => instanceOf(f.name))))];
  const parts = packages.flatMap(p => p.parts);
  const same = Object.fromEntries(instances.filter(matcher('I2S#')).map(i => [i, i.replace('I2S', 'SPI')]));
  return {
    name: line,
    maker: 'WCH',
    sources: [
      ...SOURCES.filter(([chips]) => parts.some(p => chips.test(p))).map(([, , title, revision]) => ({ title, revision, url: page(title) })),
      { title: 'ch32-device-data', revision: family.pack, url: 'https://github.com/ch32-riscv-ug/ch32-device-data' },
    ],
    packages,
    pads,
    kinds,
    shared: Object.fromEntries(Object.entries(SHARED).filter(([p]) => instances.some(matcher(p)))),
    ...(Object.keys(same).length && { same }),
    ...(Object.keys(config).length && { config }),
  };
}
