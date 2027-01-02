// SPDX-License-Identifier: AGPL-3.0-or-later
//
// nRF54L15, nRF54L10, and nRF54L05, which differ only in memory. Unlike on an nRF52, a peripheral reaches one port: those
// numbered 20 to 22 have P1, those numbered 30 have P0, and those numbered 00 have some pins of P2. Clock signals go only
// to clock pins. Left out besides what nordic.ts says: the tamper shield, antenna switching, and what the FLPR core can
// imitate, except QSPI.

import type { Fn, Pad } from '../format.ts';
import { nordic, pinsOf, rows, selected, signalsOf, wired } from './nordic.ts';

/** In the datasheet's words. CLOCK: a clock pin. "SPIM20.SCK": what P2 has of a peripheral. */
const PADS = `
P0.00
P0.01
P0.02
P0.03 CLOCK GRTC.PWM
P0.04 CLOCK GRTC.CLKOUT32K
P0.05
P0.06
P1.00 XL1
P1.01 XL2
P1.02 NFC1
P1.03 CLOCK NFC2
P1.04 CLOCK AIN0
P1.05 AIN1
P1.06 AIN2
P1.07 AIN3
P1.08 CLOCK GRTC.CLKOUTFAST
P1.09
P1.10
P1.11 CLOCK AIN4
P1.12 CLOCK AIN5
P1.13 AIN6
P1.14 AIN7
P1.15
P1.16
P2.00 QSPI.D3 SPIM00.DCX SPIM20.DCX UARTE00.RXD UARTE20.RXD
P2.01 CLOCK QSPI.SCK SPIM00.SCK SPIM20.SCK SPIS00.SCK SPIS20.SCK
P2.02 QSPI.D0 SPIM00.SDO SPIM20.SDO SPIS00.SDO SPIS20.SDO UARTE00.TXD UARTE20.TXD
P2.03 QSPI.D2
P2.04 QSPI.D1 SPIM00.SDI SPIM20.SDI SPIS00.SDI SPIS20.SDI UARTE00.CTS UARTE20.CTS
P2.05 QSPI.CSN SPIM00.CSN SPIM20.CSN SPIS00.CSN SPIS20.CSN UARTE00.RTS UARTE20.RTS
P2.06 CLOCK TRACECLK SPIM00.SCK SPIM21.SCK SPIS00.SCK SPIS21.SCK
P2.07 SWO TRACEDATA0 SPIM00.DCX SPIM21.DCX UARTE00.RXD UARTE21.RXD
P2.08 TRACEDATA1 SPIM00.SDO SPIM21.SDO SPIS00.SDO SPIS21.SDO UARTE00.TXD UARTE21.TXD
P2.09 TRACEDATA2 SPIM00.SDI SPIM21.SDI SPIS00.SDI SPIS21.SDI UARTE00.CTS UARTE21.CTS
P2.10 TRACEDATA3 SPIM00.CSN SPIM21.CSN SPIS00.CSN SPIS21.CSN UARTE00.RTS UARTE21.RTS
`;

/** The peripherals of each port, those on the same hardware together. */
const PORTS: Record<string, string[]> = {
  P0: ['SPIM30 SPIS30 TWIM30 TWIS30 UARTE30'],
  P1: [
    'SPIM20 SPIS20 TWIM20 TWIS20 UARTE20',
    'SPIM21 SPIS21 TWIM21 TWIS21 UARTE21',
    'SPIM22 SPIS22 TWIM22 TWIS22 UARTE22',
    'PWM20',
    'PWM21',
    'PWM22',
    'PDM20',
    'PDM21',
    'I2S20',
    'QDEC20',
    'QDEC21',
  ],
  P2: ['SPIM00 SPIS00 UARTE00'],
};

/** Signals that only a clock pin can have. */
const CLOCK = /^((SPI[MS]|I2S)\d+_(SCK|MCK)|TWI[MS]\d+_SCL|PDM\d+_CLK)$/;
/** The signals with other names than on an nRF52. */
const SIGNALS: Record<string, string[]> = { SPIM: ['SCK', 'SDO', 'SDI', 'CSN', 'DCX'], SPIS: ['SCK', 'SDO', 'SDI', 'CSN'] };
const signals = (instance: string) => SIGNALS[instance.slice(0, 4)] ?? signalsOf(instance);

const pads: Record<string, Pad> = {};
for (const [pad, words] of rows(PADS)) {
  const port = pad.slice(0, 2);
  const avoid = words.some(w => w.startsWith('NFC')) && 'An NFC antenna pin until the firmware turns that off (NFCT.PADCONFIG).';
  const functions: Fn[] = [];
  for (const word of words.filter(w => w !== 'CLOCK')) {
    const [instance, signal] = word.split('.');
    if (!signal) functions.push({ name: wired(word), ...(/^(TRACE|SWO)/.test(word) && { set: 'CTRLSEL=TND' }), ...(avoid && { avoid: '' }) });
    else if (instance === 'GRTC') functions.push({ name: `GRTC_${signal}`, set: 'CTRLSEL=GRTC' });
    else if (instance === 'QSPI') functions.push({ name: `FLPR_QSPI_${signal}`, set: 'CTRLSEL=VPR' });
    else
      functions.push({
        ...selected(instance, signal),
        // (All of a peripheral's pins are on one port)
        ...(!instance.endsWith('00') && {
          takes: { [`the port ${instance} is on`]: 'P2' },
          avoid: 'Here it works only while the chip stays in Constant Latency mode, which takes more power.',
        }),
      });
  }
  functions.push({ name: 'GPIO' });
  if (port !== 'P2') {
    functions.push({ name: 'GPIO_INT' });
    for (const instance of PORTS[port].flatMap(h => h.split(' ')))
      for (const signal of signals(instance)) {
        const fn = selected(instance, signal);
        if (CLOCK.test(fn.name) && !words.includes('CLOCK')) continue;
        const two = /^(SPI[MS]|UARTE)2[01]$/.test(instance); // (these have pins on P2 as well)
        functions.push({ ...fn, ...(two && { takes: { [`the port ${instance} is on`]: port } }) });
      }
  }
  pads[pad] = { functions, ...(avoid && { avoid }) };
}

export default nordic(
  {
    name: 'nRF54L15',
    sources: [
      {
        title: 'nRF54L15, nRF54L10, and nRF54L05 Datasheet: sections 10.1 (pins), 4 (peripherals), 8.8 (ports), and the PSEL registers',
        revision: 'v1.0',
        url: 'https://files.seeedstudio.com/wiki/XIAO_nRF54L15/Getting_Start/Nordic_nRF54L15_Datasheet_v1.0.pdf',
      },
    ],
    packages: [
      {
        name: 'QFN-40',
        parts: ['nRF54L15-QD*', 'nRF54L10-QD*', 'nRF54L05-QD*'],
        pins: pinsOf(`
          1:1.00 2:1.01 3:1.02 4:1.03 5:1.04 6:1.05 7:1.06 8:1.08 10:2.00 11:2.01 12:2.02 13:2.03 14:2.04 15:2.05
          16:2.06 17:2.07 18:2.08 20:0.00 21:0.01 24:0.04 32:1.11 33:1.12 34:1.13 35:1.14
        `),
      },
      {
        name: 'QFN-48',
        parts: ['nRF54L15-QF*', 'nRF54L10-QF*', 'nRF54L05-QF*'],
        pins: pinsOf(`
          1:1.00 2:1.01 3:1.02 4:1.03 5:1.04 6:1.05 7:1.06 8:1.07 9:1.08 11:2.00 12:2.01 13:2.02 14:2.03 15:2.04
          16:2.05 17:2.06 18:2.07 19:2.08 20:2.09 21:2.10 23:0.00 24:0.01 27:0.02 28:0.03 29:0.04 37:1.09 38:1.10
          39:1.11 40:1.12 41:1.13 42:1.14
        `),
      },
      {
        name: 'QFN-52',
        parts: ['nRF54L15-QG*', 'nRF54L10-QG*', 'nRF54L05-QG*'],
        pins: pinsOf(`
          1:1.00 2:1.01 3:1.02 4:1.03 5:1.04 6:1.16 7:1.05 8:1.06 9:1.07 10:1.08 12:2.00 13:2.01 14:2.02 15:2.03
          16:2.04 17:2.05 18:2.06 19:2.07 20:2.08 21:2.09 22:2.10 24:0.06 25:0.00 26:0.01 29:0.02 30:0.03 31:0.04
          32:0.05 40:1.09 41:1.10 42:1.11 43:1.12 44:1.13 45:1.14 46:1.15
        `),
      },
      {
        name: 'CSP-47',
        parts: ['nRF54L15-CA*'],
        pins: pinsOf(`
          A3:1.12 B3:1.09 B4:1.13 B5:1.14 B6:1.15 C3:1.10 C4:1.11 C5:1.00 C6:1.01 C7:1.02 D3:0.04 D4:2.08 D5:1.03
          D6:1.04 D7:1.06 E1:0.03 E2:0.02 E4:2.07 E5:2.03 E6:1.05 E7:1.07 F1:0.01 F3:2.09 F4:2.06 F5:2.04 F6:2.02
          F7:1.08 G1:0.00 G2:2.10 G5:2.05 G6:2.00 G7:2.01
        `),
      },
    ],
  },
  pads,
  Object.values(PORTS).flat(),
  // (P2 has no interrupts, and can't wake the chip)
  { GPIO: { IN: 'GPIO', OUT: 'GPIO', IO: 'GPIO', INT: 'GPIO_INT' } },
);
