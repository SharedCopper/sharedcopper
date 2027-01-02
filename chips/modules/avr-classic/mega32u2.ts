// Made by chips/scripts/avr-classic-table.ts from Microchip's device packs (ATmega_DFP 3.6.299):
// https://packs.download.microchip.com/
// What each pin does is from Microchip's datasheets (chips/test/datasheets/).
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr-classic.ts';

export const family: Family = {
  name: 'ATmega8U2 to ATmega32U2, and AT90USB82 and 162',
  pack: 'ATmega_DFP 3.6.299',
  pads: `
DM USB_DM
DP USB_DP
PB0 PCINT0 SPI_SS
PB1 PCINT1 SPI_SCK
PB2 PCINT2 SPI_MOSI
PB3 PCINT3 SPI_MISO
PB4 PCINT4 TC1_T1
PB5 PCINT5
PB6 PCINT6
PB7 PCINT7 TC0_OC0A TC1_OC1C
PC0 CLOCK_XTAL2
PC1
PC2 AC_AIN2 PCINT11
PC4 PCINT10
PC5 PCINT9 TC1_OC1B
PC6 PCINT8 TC1_OC1A
PC7 CLOCK_CLKO INT4 TC1_ICP1
PD0 INT0 TC0_OC0B
PD1 AC_AIN0 INT1
PD2 AC_AIN1 INT2 USART1_RXD
PD3 INT3 USART1_TXD
PD4 AC_AIN3 INT5
PD5 AC_AIN4 PCINT12 USART1_XCK
PD6 AC_AIN5 INT6 USART1_RTS
PD7 AC_AIN6 INT7 TC0_T0 USART1_CTS
XTAL1 CLOCK_CLKI CLOCK_XTAL1
`,
  lines: {
    'ATmega8U2/16U2/32U2': {
      lacks: '',
      packages: [
        { name: 'TQFP32', parts: 'ATmega8U2-A* ATmega16U2-A* ATmega32U2-A*', pinout: 'mega32u2 TQFP32' },
        { name: 'QFN32', parts: 'ATmega8U2-M* ATmega16U2-M* ATmega32U2-M*', pinout: 'mega32u2 TQFP32' },
      ],
    },
    'AT90USB82/162': {
      lacks: '',
      packages: [
        { name: 'QFN32', parts: 'AT90USB82-??M* AT90USB82-M* AT90USB162-??M* AT90USB162-M*', pinout: 'mega32u2 TQFP32' },
        { name: 'TQFP32', parts: 'AT90USB162-??A* AT90USB162-A*', pinout: 'mega32u2 TQFP32' },
      ],
    },
  },
  pinouts: {
    'mega32u2 TQFP32': '1:XTAL1 2:PC0 5:PC2 6:PD0 7:PD1 8:PD2 9:PD3 10:PD4 11:PD5 12:PD6 13:PD7 14:PB0 15:PB1 16:PB2 17:PB3 18:PB4 19:PB5 20:PB6 21:PB7 22:PC7 23:PC6 24:PC1 25:PC5 26:PC4 29:DP 30:DM',
  },
};
