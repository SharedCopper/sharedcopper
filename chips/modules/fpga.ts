// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What an FPGA's own logic can be: anything digital, on any of its general pins. So these kinds need nothing but GPIOs.

import type { Chip, Package } from '../format.ts';
import { kindsOf } from './kinds.ts';

/** What the script gives for a die (chips/scripts/fpga-table.ts): each pad with its bank and its special functions. */
export type { Family } from './avr.ts';

const IO = 'GPIO';
/** A pin whose input something else has can still be an output. */
const OUT = 'GPIO GPIO_OUT';

const all = (pattern: string, signals: string) => Object.fromEntries(signals.split(' ').map(s => [s, pattern]));
const bus = (count: number) => Array.from({ length: count }, (_, n) => `D${n}`).join(' ');

export const LOGIC: Chip['kinds'] = {
  GPIO: { IN: IO, OUT, IO },
  SPI: { ...all(OUT, 'SCK MOSI'), MISO: IO, CS: OUT },
  'SPI slave': { ...all(IO, 'SCK MOSI'), MISO: OUT, CS: IO },
  'Quad SPI': { ...all(OUT, 'CLK CS'), ...all(IO, bus(4)) },
  UART: { TX: OUT, RX: IO, CTS: IO, RTS: OUT },
  I2C: all(IO, 'SDA SCL'),
  'I2C slave': all(IO, 'SDA SCL'),
  I2S: { ...all(OUT, 'SCK WS SDO'), SDI: IO, MCK: OUT },
  'PDM microphone': { CLK: OUT, DIN: IO },
  PWM: { OUT },
  'Motor PWM': all(OUT, 'UH UL VH VL WH WL'),
  Encoder: all(IO, 'A B INDEX'),
  CAN: { TX: OUT, RX: IO },
  USB: all(IO, 'DP DM'),
  'SD card': { CLK: OUT, ...all(IO, `CMD ${bus(4)}`) },
  'Ethernet RMII': { ...all(OUT, 'TX_EN TXD0 TXD1'), ...all(IO, 'CRS_DV RXD0 RXD1 CLK_IN'), MDC: OUT, MDIO: IO },
  Camera: { ...all(IO, `PCLK VSYNC HREF ${bus(8)}`), XCLK: OUT },
  'RGB LCD': all(OUT, `PCLK HSYNC VSYNC DE ${bus(24)}`),
  'Parallel LCD': { ...all(OUT, 'WR DC CS'), ...all(IO, bus(16)) },
};

/** The kinds a chip can do: each with all of its signals, and no more of them than a package has pins for. */
export function kindsFor(kinds: Chip['kinds'], pads: Chip['pads'], packages: Package[]): Chip['kinds'] {
  const general = (pin: string) => pin.split(' ').some(pad => pads[pad].functions.some(f => f.name === 'GPIO'));
  const pins = Math.max(...packages.map(p => Object.values(p.pins).filter(general).length));
  const whole = ([kind, signals]: [string, object]) => Object.keys(signals).length === Object.keys(kinds[kind]).length;
  return Object.fromEntries(Object.entries(kindsOf(kinds, pads)).filter(k => whole(k) && Object.keys(k[1]).length <= pins));
}
