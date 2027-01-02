// SPDX-License-Identifier: AGPL-3.0-or-later
//
// nRF52840. The datasheet suggests pins for a flash chip on QSPI (P0.18, P0.19, P0.21 to P0.23, and P1.00), but any pin
// works.

import { nrf52, pinsOf } from './nordic.ts';

const PADS = `
D+
D-
P0.00 XL1
P0.01 XL2
P0.02 AIN0
P0.03 AIN1
P0.04 AIN2
P0.05 AIN3
P0.06
P0.07 TRACECLK
P0.08
P0.09 NFC1
P0.10 NFC2
P0.11 TRACEDATA2
P0.12 TRACEDATA1
P0.13
P0.14
P0.15
P0.16
P0.17
P0.18 nRESET
P0.19
P0.20
P0.21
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
P1.00 SWO TRACEDATA0
P1.01
P1.02
P1.03
P1.04
P1.05
P1.06
P1.07
P1.08
P1.09 TRACEDATA3
P1.10
P1.11
P1.12
P1.13
P1.14
P1.15
`;

export default nrf52({
  name: 'nRF52840',
  sources: [
    {
      title: 'nRF52840 Product Specification: sections 7.1 (pins), 4.2.4 (peripherals), and the PSEL registers',
      revision: 'v1.5',
      url: 'https://files.seeedstudio.com/wiki/XIAO-BLE/nRF52840_PS_v1.5.pdf',
    },
  ],
  packages: [
    {
      name: 'aQFN-73',
      parts: ['nRF52840', 'nRF52840-QI*'],
      pins: pinsOf(`
        A8:0.31 A10:0.29 A12:0.02 A14:1.15 A16:1.13 A20:1.10 B9:0.30 B11:0.28 B13:0.03 B15:1.14 B17:1.12 B19:1.11
        D2:0.00 F2:0.01 G1:0.26 H2:0.27 J1:0.04 J24:0.10 K2:0.05 L1:0.06 L24:0.09 M2:0.07 N1:0.08 P2:1.08 P23:1.07
        R1:1.09 R24:1.06 T2:0.11 T23:1.05 U1:0.12 U24:1.04 V23:1.03 W24:1.02 Y23:1.01 AC9:0.14 AC11:0.16 AC13:0.18
        AC15:0.19 AC17:0.21 AC19:0.23 AC21:0.25 AD4:D- AD6:D+ AD8:0.13 AD10:0.15 AD12:0.17 AD16:0.20 AD18:0.22
        AD20:0.24 AD22:1.00
      `),
    },
    {
      name: 'QFN-48',
      parts: ['nRF52840-QF*'],
      pins: pinsOf(`
        2:0.00 3:0.01 4:0.04 5:0.05 6:0.07 7:0.08 8:1.08 9:1.09 10:0.11 11:0.12 13:0.13 14:0.14 15:0.17 16:0.18
        18:0.19 19:0.20 20:0.21 21:0.22 22:0.23 23:0.24 24:1.00 29:0.09 30:0.10 38:1.15 39:0.03 40:0.02 41:0.28
        42:0.29 43:0.30 44:0.31
      `),
    },
    {
      name: 'WLCSP',
      parts: ['nRF52840-CK*'],
      pins: pinsOf(`
        A3:1.11 A4:1.13 A5:0.03 A6:0.28 A7:0.30 B4:1.10 B5:1.14 B6:0.02 B9:0.00 B10:0.01 C5:1.12 C6:1.15 C7:0.29
        C8:0.31 C9:0.26 C10:0.04 D9:0.27 D10:0.05 E2:0.10 E3:1.06 E9:0.06 E10:0.08 F1:0.09 F3:1.03 F9:0.07
        F10:1.09 G1:1.07 G2:1.05 G3:1.02 G9:1.08 G10:0.12 H1:1.04 H4:0.24 H5:0.23 H6:0.16 H7:0.13 H8:0.11 J1:1.01
        J3:1.00 J4:0.21 J5:0.20 J6:0.17 J7:0.14 J8:D- K2:0.25 K3:0.22 K4:0.19 K6:0.18 K7:0.15 K8:D+
      `),
    },
  ],
  pads: PADS,
  low: `
    P0.02 P0.03 P0.09 P0.10 P0.28 P0.29 P0.30 P0.31 P1.01 P1.02 P1.03 P1.04 P1.05 P1.06 P1.07 P1.10 P1.11 P1.12
    P1.13 P1.14 P1.15
  `.trim().split(/\s+/),
  hardware: [
    'UARTE0',
    'UARTE1',
    'SPIM0 SPIS0 TWIM0 TWIS0',
    'SPIM1 SPIS1 TWIM1 TWIS1',
    'SPIM2 SPIS2',
    'SPIM3',
    'PWM0',
    'PWM1',
    'PWM2',
    'PWM3',
    'PDM',
    'I2S',
    'QDEC',
    'QSPI',
  ],
});
