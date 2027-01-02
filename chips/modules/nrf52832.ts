// SPDX-License-Identifier: AGPL-3.0-or-later
//
// nRF52832. Left out: the WLCSP, which this datasheet has no table for.

import { nrf52, pinsOf } from './nordic.ts';

const PADS = `
P0.00 XL1
P0.01 XL2
P0.02 AIN0
P0.03 AIN1
P0.04 AIN2
P0.05 AIN3
P0.06
P0.07
P0.08
P0.09 NFC1
P0.10 NFC2
P0.11
P0.12
P0.13
P0.14 TRACEDATA3
P0.15 TRACEDATA2
P0.16 TRACEDATA1
P0.17
P0.18 SWO TRACEDATA0
P0.19
P0.20 TRACECLK
P0.21 nRESET
P0.22
P0.23
P0.24
P0.25
P0.26
P0.27
P0.28 AIN4
P0.29 AIN5
P0.30 AIN6
P0.31 AIN7
`;

export default nrf52({
  name: 'nRF52832',
  sources: [
    {
      title: 'nRF52832 Product Specification: sections 4 (pins), 8.3 (peripherals), 20.2.1 (pins near the radio), and the PSEL registers',
      revision: 'v1.0',
      url: 'https://cdn.sparkfun.com/datasheets/Wireless/Bluetooth/nRF52832_PS_v1.0.pdf',
    },
  ],
  packages: [
    {
      name: 'QFN-48',
      parts: ['nRF52832-QF*'],
      pins: pinsOf(`
        2:0.00 3:0.01 4:0.02 5:0.03 6:0.04 7:0.05 8:0.06 9:0.07 10:0.08 11:0.09 12:0.10 14:0.11 15:0.12 16:0.13
        17:0.14 18:0.15 19:0.16 20:0.17 21:0.18 22:0.19 23:0.20 24:0.21 27:0.22 28:0.23 29:0.24 37:0.25 38:0.26
        39:0.27 40:0.28 41:0.29 42:0.30 43:0.31
      `),
    },
  ],
  pads: PADS,
  low: 'P0.22 P0.23 P0.24 P0.25 P0.26 P0.27 P0.28 P0.29 P0.30 P0.31'.split(' '),
  hardware: [
    'UARTE0',
    'SPIM0 SPIS0 TWIM0 TWIS0',
    'SPIM1 SPIS1 TWIM1 TWIS1',
    'SPIM2 SPIS2',
    'PWM0',
    'PWM1',
    'PWM2',
    'PDM',
    'I2S',
    'QDEC',
  ],
});
