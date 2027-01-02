// Made by chips/scripts/avr-classic-table.ts from Microchip's device packs (ATmega_DFP 3.6.299):
// https://packs.download.microchip.com/
// What each pin does is from Microchip's datasheets (chips/test/datasheets/).
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr-classic.ts';

export const family: Family = {
  name: 'ATmega328PB',
  pack: 'ATmega_DFP 3.6.299',
  pads: `
PB0 CLOCK_CLKO PCINT0 TC1_ICP1
PB1 PCINT1 TC1_OC1A
PB2 PCINT2 SPI0_SS TC1_OC1B
PB3 PCINT3 SPI0_MOSI TC2_OC2A USART1_TXD
PB4 PCINT4 SPI0_MISO USART1_RXD
PB5 PCINT5 SPI0_SCK USART1_XCK
PB6 CLOCK_XTAL1 PCINT6 TC2_TOSC1
PB7 CLOCK_XTAL2 PCINT7 TC2_TOSC2
PC0 ADC_ADC0 PCINT8 SPI1_MISO
PC1 ADC_ADC1 PCINT9 SPI1_SCK
PC2 ADC_ADC2 PCINT10
PC3 ADC_ADC3 PCINT11
PC4 ADC_ADC4 PCINT12 TWI0_SDA
PC5 ADC_ADC5 PCINT13 TWI0_SCL
PC6 PCINT14
PD0 PCINT16 TC3_OC3A USART0_RXD
PD1 PCINT17 TC4_OC4A USART0_TXD
PD2 INT0 PCINT18 TC3_OC3B TC4_OC4B
PD3 INT1 PCINT19 TC2_OC2B
PD4 PCINT20 TC0_T0 USART0_XCK
PD5 PCINT21 TC0_OC0B TC1_T1
PD6 AC_AIN0 PCINT22 TC0_OC0A
PD7 AC_AIN1 PCINT23
PE0 AC_ACO PCINT24 TC4_ICP4 TWI1_SDA
PE1 PCINT25 TC4_T4 TWI1_SCL
PE2 ADC_ADC6 PCINT26 SPI1_SS TC3_ICP3
PE3 ADC_ADC7 PCINT27 SPI1_MOSI TC3_T3
`,
  lines: {
    'ATmega328PB': {
      lacks: '',
      packages: [
        { name: 'TQFP32', parts: 'ATmega328PB-A*', pinout: 'mega328pb TQFP32' },
        { name: 'VQFN32', parts: 'ATmega328PB-M*', pinout: 'mega328pb TQFP32' },
      ],
    },
  },
  pinouts: {
    'mega328pb TQFP32': '1:PD3 2:PD4 3:PE0 6:PE1 7:PB6 8:PB7 9:PD5 10:PD6 11:PD7 12:PB0 13:PB1 14:PB2 15:PB3 16:PB4 17:PB5 19:PE2 22:PE3 23:PC0 24:PC1 25:PC2 26:PC3 27:PC4 28:PC5 29:PC6 30:PD0 31:PD1 32:PD2',
  },
};
