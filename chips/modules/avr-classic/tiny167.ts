// Made by chips/scripts/avr-classic-table.ts from Microchip's device packs (ATtiny_DFP 3.4.278):
// https://packs.download.microchip.com/
// What each pin does is from Microchip's datasheets (chips/test/datasheets/).
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr-classic.ts';

export const family: Family = {
  name: 'ATtiny87 and ATtiny167',
  pack: 'ATtiny_DFP 3.4.278',
  pads: `
PA0 ADC_ADC0 LINUART_RXLIN PCINT0
PA1 ADC_ADC1 LINUART_TXLIN PCINT1
PA2 ADC_ADC2 PCINT2 SPI_MISO TC0_OC0A USI_DO:USIPP.USIPOS=1
PA3 ADC_ADC3 INT1 PCINT3
PA4 ADC_ADC4 PCINT4 SPI_MOSI TC1_ICP1 USI_DI:USIPP.USIPOS=1 USI_SDA:USIPP.USIPOS=1
PA5 ADC_ADC5 PCINT5 SPI_SCK TC1_T1 USI_SCL:USIPP.USIPOS=1 USI_USCK:USIPP.USIPOS=1
PA6 AC_AIN0 ADC_ADC6 PCINT6 SPI_SS
PA7 AC_AIN1 ADC_ADC7 ADC_AREF PCINT7
PB0 PCINT8 TC1_OC1AU USI_DI:USIPP.USIPOS=0 USI_SDA:USIPP.USIPOS=0
PB1 PCINT9 TC1_OC1BU USI_DO:USIPP.USIPOS=0
PB2 PCINT10 TC1_OC1AV USI_SCL:USIPP.USIPOS=0 USI_USCK:USIPP.USIPOS=0
PB3 PCINT11 TC1_OC1BV
PB4 CLOCK_CLKI CLOCK_XTAL1 PCINT12 TC1_OC1AW
PB5 ADC_ADC8 CLOCK_CLKO CLOCK_XTAL2 PCINT13 TC1_OC1BW
PB6 ADC_ADC9 INT0 PCINT14 TC1_OC1AX
PB7 ADC_ADC10 PCINT15 TC1_OC1BX
`,
  lines: {
    'ATtiny87/167': {
      lacks: '',
      packages: [
        { name: 'SOIC20', parts: 'ATtiny87-A* ATtiny87-S* ATtiny167-S*', pinout: 'tiny167 SOIC20' },
        { name: 'TSSOP20', parts: 'ATtiny87-A* ATtiny87-X* ATtiny167-X*', pinout: 'tiny167 SOIC20' },
        { name: 'VQFN32', parts: 'ATtiny87-A* ATtiny87-M* ATtiny167-M*', pinout: 'tiny167 VQFN32' },
      ],
    },
  },
  pinouts: {
    'tiny167 SOIC20': '1:PA0 2:PA1 3:PA2 4:PA3 7:PA4 8:PA5 9:PA6 10:PA7 11:PB7 12:PB6 13:PB5 14:PB4 17:PB3 18:PB2 19:PB1 20:PB0',
    'tiny167 VQFN32': '3:PA3 9:PA4 10:PA5 11:PA6 12:PA7 14:PB7 15:PB6 18:PB5 19:PB4 25:PB3 26:PB2 27:PB1 28:PB0 29:PA0 30:PA1 31:PA2',
  },
};
