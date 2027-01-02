// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What Nordic's chips have in common: a peripheral's signal goes to the pin that its PSEL register names. On an nRF52
// that is any pin, and on an nRF54L any of the peripheral's own port. Left out: the analog comparators, and the pads for
// SWD, which can do nothing else.

import type { Chip, Fn, Package, Pad } from '../format.ts';
import { kindsOf } from './kinds.ts';

/** The signals of each peripheral, in the words of its PSEL registers. */
const SIGNALS: Record<string, string> = {
  SPIM: 'SCK MOSI MISO',
  SPIS: 'SCK MOSI MISO CSN',
  TWIM: 'SCL SDA',
  TWIS: 'SCL SDA',
  UARTE: 'TXD RXD CTS RTS',
  PWM: 'OUT[0] OUT[1] OUT[2] OUT[3]',
  PDM: 'CLK DIN',
  I2S: 'MCK SCK LRCK SDOUT SDIN',
  QDEC: 'A B LED',
  QSPI: 'SCK CSN IO0 IO1 IO2 IO3',
};

const KINDS: Chip['kinds'] = {
  GPIO: { IN: 'GPIO', OUT: 'GPIO', IO: 'GPIO', INT: 'GPIO' },
  // (Most SPIMs have no chip select of their own: the firmware does it)
  SPI: { SCK: 'SPIM#_SCK', MOSI: 'SPIM#_MOSI SPIM#_SDO', MISO: 'SPIM#_MISO SPIM#_SDI', CS: 'SPIM#_CSN GPIO', DC: 'SPIM#_DCX' },
  'SPI slave': { SCK: 'SPIS#_SCK', MOSI: 'SPIS#_MOSI SPIS#_SDI', MISO: 'SPIS#_MISO SPIS#_SDO', CS: 'SPIS#_CSN' },
  'Quad SPI': {
    CLK: 'QSPI_SCK FLPR_QSPI_SCK',
    CS: 'QSPI_CSN FLPR_QSPI_CSN',
    D0: 'QSPI_IO0 FLPR_QSPI_D0',
    D1: 'QSPI_IO1 FLPR_QSPI_D1',
    D2: 'QSPI_IO2 FLPR_QSPI_D2',
    D3: 'QSPI_IO3 FLPR_QSPI_D3',
  },
  UART: { TX: 'UARTE#_TXD', RX: 'UARTE#_RXD', CTS: 'UARTE#_CTS', RTS: 'UARTE#_RTS' },
  I2C: { SDA: 'TWIM#_SDA', SCL: 'TWIM#_SCL' },
  'I2C slave': { SDA: 'TWIS#_SDA', SCL: 'TWIS#_SCL' },
  I2S: { SCK: 'I2S_SCK I2S#_SCK', WS: 'I2S_LRCK I2S#_LRCK', SDO: 'I2S_SDOUT I2S#_SDOUT', SDI: 'I2S_SDIN I2S#_SDIN', MCK: 'I2S_MCK I2S#_MCK' },
  'PDM microphone': { CLK: 'PDM_CLK PDM#_CLK', DIN: 'PDM_DIN PDM#_DIN' },
  PWM: { OUT: 'PWM#_OUT#' },
  'Low-power PWM': { OUT: 'GRTC_PWM' },
  Encoder: { A: 'QDEC_A QDEC#_A', B: 'QDEC_B QDEC#_B', LED: 'QDEC_LED QDEC#_LED' },
  ADC: { IN: 'SAADC_AIN#' },
  USB: { DP: 'USBD_D+', DM: 'USBD_D-' },
  'NFC antenna': { NFC1: 'NFCT_NFC1', NFC2: 'NFCT_NFC2' },
  '32 kHz crystal': { P: 'LFXO_XL1', N: 'LFXO_XL2' },
  Clock: { OUT: 'GRTC_CLKOUTFAST GRTC_CLKOUT32K' },
  Trace: { CLK: 'TRACE_CLK', D0: 'TRACE_D0', D1: 'TRACE_D1', D2: 'TRACE_D2', D3: 'TRACE_D3' },
  SWO: { OUT: 'TRACE_SWO' },
  Reset: { IN: 'RESET_nRESET' },
};

/** What a pad has by itself, by the datasheet's word for it. */
const WIRED: Record<string, (word: string) => string> = {
  AIN: word => `SAADC_${word}`,
  XL: word => `LFXO_${word}`,
  NFC: word => `NFCT_${word}`,
  TRACECLK: () => 'TRACE_CLK',
  TRACEDATA: word => `TRACE_D${word.slice(-1)}`,
  SWO: () => 'TRACE_SWO',
  nRESET: () => 'RESET_nRESET',
};
export const wired = (word: string): string => WIRED[/^(\D+?)\d*$/.exec(word)![1]](word);

/** "SPIM0", "OUT[2]" -> SPIM0_OUT2, and the register that gets the pin. */
export const selected = (instance: string, signal: string): Fn => ({
  name: `${instance}_${signal.replace(/[[\]]/g, '')}`,
  set: signal === 'DCX' && !/\d\d$/.test(instance) ? 'PSELDCX' : `PSEL.${signal}`,
});

export const signalsOf = (instance: string): string[] => SIGNALS[instance.replace(/\d+$/, '')].split(' ');

/** "A8:0.31 AD4:D-": ball A8 is P0.31, and AD4 is D-. */
export const pinsOf = (text: string): Record<string, string> =>
  Object.fromEntries(text.trim().split(/\s+/).map(p => p.split(':')).map(([pin, pad]) => [pin, /^\d/.test(pad) ? `P${pad}` : pad]));

/** A line for each pad: its name, and what it has by itself. */
export const rows = (text: string): [string, string[]][] =>
  text.trim().split('\n').map(line => line.trim().split(/\s+/)).map(([pad, ...words]) => [pad, words]);

/** The rest of a chip, from its pads and the peripherals that are one piece of hardware ("SPIM0 SPIS0 TWIM0 TWIS0"). */
export function nordic(about: Pick<Chip, 'name' | 'sources' | 'packages'>, pads: Record<string, Pad>, hardware: string[], kinds: Chip['kinds'] = {}): Chip {
  return {
    ...about,
    maker: 'Nordic Semiconductor',
    pads,
    kinds: kindsOf({ ...KINDS, ...kinds }, pads),
    shared: { 'PWM#': 'frequency', SAADC: '', ...(pads['P2.00'] && { GRTC: '' }) },
    same: Object.fromEntries(hardware.map(h => h.split(' ')).flatMap(([first, ...others]) => others.map(o => [o, first]))),
  };
}

export interface Nrf52 {
  name: string;
  sources: Chip['sources'];
  packages: Package[];
  pads: string;
  /** Pads near the radio. */
  low: string[];
  /** The peripherals with a PSEL register. */
  hardware: string[];
}

export function nrf52({ pads: text, low, hardware, ...about }: Nrf52): Chip {
  const any = hardware.flatMap(h => h.split(' ')).flatMap(instance =>
    [...signalsOf(instance), ...(instance === 'SPIM3' ? ['CSN', 'DCX'] : [])].map(signal => selected(instance, signal)),
  );
  const pads: Record<string, Pad> = {};
  for (const [pad, words] of rows(text)) {
    if (pad.startsWith('D')) {
      pads[pad] = { functions: [{ name: `USBD_${pad}` }] };
      continue;
    }
    const avoid = words.some(w => w.startsWith('NFC'))
      ? 'An NFC antenna pin until UICR.NFCPINS makes it a GPIO.'
      : words.includes('nRESET') && 'The only pin that can be the reset.';
    const near = low.includes(pad) && ['Near the radio: Nordic says to keep to signals under 10 kHz here.', avoid].filter(Boolean).join(' ');
    pads[pad] = {
      functions: [
        ...words.map((w): Fn => ({ name: wired(w), ...(w === 'nRESET' && { set: 'UICR.PSELRESET' }), ...(avoid && { avoid: '' }) })),
        { name: 'GPIO' },
        ...any.map(f => ({ ...f, ...(near && { avoid: near }) })),
      ],
      ...(avoid && { avoid }),
    };
  }
  return nordic(about, pads, hardware);
}
