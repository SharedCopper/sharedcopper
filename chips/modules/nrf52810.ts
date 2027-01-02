// SPDX-License-Identifier: AGPL-3.0-or-later
//
// nRF52810: fewer peripherals than an nRF52832, and TWI and SPI are on hardware of their own.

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
P0.09
P0.10
P0.11
P0.12
P0.13
P0.14
P0.15
P0.16
P0.17
P0.18
P0.19
P0.20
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
  name: 'nRF52810',
  sources: [
    {
      title: 'nRF52810 Product Specification: sections 7.1 (pins, and those near the radio), 4.2.4 (peripherals), and the PSEL registers',
      revision: 'v1.3',
      url: 'https://datasheet.lcsc.com/datasheet/pdf/c8892f09b11630d633be585d53460280.pdf?productCode=C3606981',
    },
  ],
  packages: [
    {
      name: 'QFN-48',
      parts: ['nRF52810-QF*'],
      pins: pinsOf(`
        2:0.00 3:0.01 4:0.02 5:0.03 6:0.04 7:0.05 8:0.06 9:0.07 10:0.08 11:0.09 12:0.10 14:0.11 15:0.12 16:0.13
        17:0.14 18:0.15 19:0.16 20:0.17 21:0.18 22:0.19 23:0.20 24:0.21 27:0.22 28:0.23 29:0.24 37:0.25 38:0.26
        39:0.27 40:0.28 41:0.29 42:0.30 43:0.31
      `),
    },
    {
      name: 'QFN-32',
      parts: ['nRF52810-QC*'],
      pins: pinsOf(`
        2:0.00 3:0.01 4:0.04 5:0.05 6:0.06 7:0.09 8:0.10 10:0.12 11:0.14 12:0.15 13:0.16 14:0.18 15:0.20 16:0.21
        26:0.25 27:0.28 28:0.30
      `),
    },
    {
      name: 'WLCSP',
      parts: ['nRF52810-CA*'],
      pins: pinsOf(`
        B5:0.00 D5:0.01 D6:0.03 E2:0.18 E5:0.04 E6:0.05 F2:0.21 F3:0.17 F4:0.14 F5:0.11 F6:0.08 G2:0.20 G3:0.16
        G4:0.15 G5:0.12
      `),
    },
  ],
  pads: PADS,
  low: 'P0.25 P0.26 P0.27 P0.28 P0.29'.split(' '),
  hardware: [
    'UARTE0',
    'TWIM0 TWIS0',
    'SPIM0 SPIS0',
    'PWM0',
    'PDM',
    'QDEC',
  ],
});
