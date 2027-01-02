// Made by chips/scripts/avr-classic-table.ts from Microchip's device packs (ATmega_DFP 3.6.299):
// https://packs.download.microchip.com/
// What each pin does is from Microchip's datasheets (chips/test/datasheets/).
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr-classic.ts';

export const family: Family = {
  name: 'ATmega16 and ATmega32',
  pack: 'ATmega_DFP 3.6.299',
  pads: `
PA0 ADC_ADC0
PA1 ADC_ADC1
PA2 ADC_ADC2
PA3 ADC_ADC3
PA4 ADC_ADC4
PA5 ADC_ADC5
PA6 ADC_ADC6
PA7 ADC_ADC7
PB0 TC0_T0 USART_XCK
PB1 TC1_T1
PB2 AC_AIN0 INT2
PB3 AC_AIN1 TC0_OC0
PB4 SPI_SS
PB5 SPI_MOSI
PB6 SPI_MISO
PB7 SPI_SCK
PC0 TWI_SCL
PC1 TWI_SDA
PC2 JTAG_TCK
PC3 JTAG_TMS
PC4 JTAG_TDO
PC5 JTAG_TDI
PC6 TC2_TOSC1
PC7 TC2_TOSC2
PD0 USART_RXD
PD1 USART_TXD
PD2 INT0
PD3 INT1
PD4 TC1_OC1B
PD5 TC1_OC1A
PD6 TC1_ICP1
PD7 TC2_OC2
XTAL1 CLOCK_CLKI CLOCK_XTAL1
XTAL2 CLOCK_XTAL2
`,
  lines: {
    'ATmega16/32': {
      lacks: '',
      packages: [
        { name: 'TQFP44', parts: 'ATmega16-??A* ATmega16-A* ATmega16A-A* ATmega16L-?A* ATmega16L-A* ATmega32-??A* ATmega32-A* ATmega32A-A* ATmega32L-?A* ATmega32L-A*', pinout: 'mega32 TQFP44' },
        { name: 'PDIP40', parts: 'ATmega16-??P* ATmega16-P* ATmega16A-P* ATmega16L-?P* ATmega16L-P* ATmega32-??P* ATmega32-P* ATmega32A-P* ATmega32L-?P* ATmega32L-P*', pinout: 'mega32 PDIP40' },
        { name: 'QFN44', parts: 'ATmega16-??M* ATmega16-M* ATmega16A-M* ATmega16L-?M* ATmega16L-M* ATmega32-??M* ATmega32-M* ATmega32A-M* ATmega32L-?M* ATmega32L-M*', pinout: 'mega32 TQFP44' },
      ],
    },
  },
  pinouts: {
    'mega32 TQFP44': '1:PB5 2:PB6 3:PB7 7:XTAL2 8:XTAL1 9:PD0 10:PD1 11:PD2 12:PD3 13:PD4 14:PD5 15:PD6 16:PD7 19:PC0 20:PC1 21:PC2 22:PC3 23:PC4 24:PC5 25:PC6 26:PC7 30:PA7 31:PA6 32:PA5 33:PA4 34:PA3 35:PA2 36:PA1 37:PA0 40:PB0 41:PB1 42:PB2 43:PB3 44:PB4',
    'mega32 PDIP40': '1:PB0 2:PB1 3:PB2 4:PB3 5:PB4 6:PB5 7:PB6 8:PB7 12:XTAL2 13:XTAL1 14:PD0 15:PD1 16:PD2 17:PD3 18:PD4 19:PD5 20:PD6 21:PD7 22:PC0 23:PC1 24:PC2 25:PC3 26:PC4 27:PC5 28:PC6 29:PC7 33:PA7 34:PA6 35:PA5 36:PA4 37:PA3 38:PA2 39:PA1 40:PA0',
  },
};
