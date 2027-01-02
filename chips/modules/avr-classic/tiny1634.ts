// Made by chips/scripts/avr-classic-table.ts from Microchip's device packs (ATtiny_DFP 3.4.278):
// https://packs.download.microchip.com/
// What each pin does is from Microchip's datasheets (chips/test/datasheets/).
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr-classic.ts';

export const family: Family = {
  name: 'ATtiny1634',
  pack: 'ATtiny_DFP 3.4.278',
  pads: `
PA0 ADC_AREF PCINT0
PA1 AC_AIN0 PCINT1
PA2 AC_AIN1 PCINT2
PA3 ADC_ADC0 PCINT3 TC1_T1
PA4 ADC_ADC1 PCINT4 TC0_T0
PA5 ADC_ADC2 PCINT5 TC0_OC0B
PA6 ADC_ADC3 PCINT6 TC1_OC1B
PA7 ADC_ADC4 PCINT7 USART0_RXD
PB0 ADC_ADC5 PCINT8 USART0_TXD
PB1 ADC_ADC6 PCINT9 TWI_SDA USART1_RXD USI_DI USI_SDA
PB2 ADC_ADC7 PCINT10 USART1_TXD USI_DO
PB3 ADC_ADC8 PCINT11 TC1_OC1A
PC0 ADC_ADC9 PCINT12 TC0_OC0A USART0_XCK
PC1 ADC_ADC10 PCINT13 TC1_ICP1 TWI_SCL USART1_XCK USI_SCL USI_USCK
PC2 ADC_ADC11 CLOCK_CLKO INT0 PCINT14
PC3 PCINT15
PC4 CLOCK_XTAL2 PCINT16
PC5 CLOCK_CLKI CLOCK_XTAL1 PCINT17
`,
  lines: {
    'ATtiny1634': {
      lacks: '',
      packages: [
        { name: 'QFN20', parts: 'ATtiny1634-M* ATtiny1634R-M*', pinout: 'tiny1634 QFN20' },
        { name: 'SOIC20', parts: 'ATtiny1634-S* ATtiny1634R-S*', pinout: 'tiny1634 SOIC20' },
      ],
    },
  },
  pinouts: {
    'tiny1634 QFN20': '1:PA6 2:PA5 3:PA4 4:PA3 5:PA2 6:PA1 7:PA0 10:PC5 11:PC4 12:PC3 13:PC2 14:PC1 15:PC0 16:PB3 17:PB2 18:PB1 19:PB0 20:PA7',
    'tiny1634 SOIC20': '1:PB0 2:PA7 3:PA6 4:PA5 5:PA4 6:PA3 7:PA2 8:PA1 9:PA0 12:PC5 13:PC4 14:PC3 15:PC2 16:PC1 17:PC0 18:PB3 19:PB2 20:PB1',
  },
};
