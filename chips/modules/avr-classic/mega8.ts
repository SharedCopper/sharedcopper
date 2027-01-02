// Made by chips/scripts/avr-classic-table.ts from Microchip's device packs (ATmega_DFP 3.6.299):
// https://packs.download.microchip.com/
// What each pin does is from Microchip's datasheets (chips/test/datasheets/).
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr-classic.ts';

export const family: Family = {
  name: 'ATmega8',
  pack: 'ATmega_DFP 3.6.299',
  pads: `
ADC6 ADC_ADC6
ADC7 ADC_ADC7
PB0 TC1_ICP1
PB1 TC1_OC1A
PB2 SPI_SS TC1_OC1B
PB3 SPI_MOSI TC2_OC2
PB4 SPI_MISO
PB5 SPI_SCK
PB6 CLOCK_XTAL1 TC2_TOSC1
PB7 CLOCK_XTAL2 TC2_TOSC2
PC0 ADC_ADC0
PC1 ADC_ADC1
PC2 ADC_ADC2
PC3 ADC_ADC3
PC4 ADC_ADC4 TWI_SDA
PC5 ADC_ADC5 TWI_SCL
PC6
PD0 USART_RXD
PD1 USART_TXD
PD2 INT0
PD3 INT1
PD4 TC0_T0 USART_XCK
PD5 TC1_T1
PD6 AC_AIN0
PD7 AC_AIN1
`,
  lines: {
    'ATmega8': {
      lacks: '',
      packages: [
        { name: 'TQFP32', parts: 'ATmega8-??A* ATmega8-A* ATmega8A-A* ATmega8L-?A* ATmega8L-A*', pinout: 'mega8 TQFP32' },
        { name: 'PDIP28', parts: 'ATmega8-??P* ATmega8-P* ATmega8A-P* ATmega8L-?P* ATmega8L-P*', pinout: 'mega8 PDIP28' },
        { name: 'QFN32', parts: 'ATmega8-??M* ATmega8-M* ATmega8A-M* ATmega8L-?M* ATmega8L-M*', pinout: 'mega8 TQFP32' },
      ],
    },
  },
  pinouts: {
    'mega8 TQFP32': '1:PD3 2:PD4 7:PB6 8:PB7 9:PD5 10:PD6 11:PD7 12:PB0 13:PB1 14:PB2 15:PB3 16:PB4 17:PB5 19:ADC6 22:ADC7 23:PC0 24:PC1 25:PC2 26:PC3 27:PC4 28:PC5 29:PC6 30:PD0 31:PD1 32:PD2',
    'mega8 PDIP28': '1:PC6 2:PD0 3:PD1 4:PD2 5:PD3 6:PD4 9:PB6 10:PB7 11:PD5 12:PD6 13:PD7 14:PB0 15:PB1 16:PB2 17:PB3 18:PB4 19:PB5 23:PC0 24:PC1 25:PC2 26:PC3 27:PC4 28:PC5',
  },
};
