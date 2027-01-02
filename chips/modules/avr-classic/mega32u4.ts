// Made by chips/scripts/avr-classic-table.ts from Microchip's device packs (ATmega_DFP 3.6.299):
// https://packs.download.microchip.com/
// What each pin does is from Microchip's datasheets (chips/test/datasheets/).
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr-classic.ts';

export const family: Family = {
  name: 'ATmega16U4 and ATmega32U4',
  pack: 'ATmega_DFP 3.6.299',
  pads: `
DM USB_DM
DP USB_DP
PB0 PCINT0 SPI_SS
PB1 PCINT1 SPI_SCK
PB2 PCINT2 SPI_MOSI
PB3 PCINT3 SPI_MISO
PB4 ADC_ADC11 PCINT4
PB5 ADC_ADC12 PCINT5 TC1_OC1A TC4_OC4B_N
PB6 ADC_ADC13 PCINT6 TC1_OC1B TC4_OC4B
PB7 PCINT7 TC0_OC0A TC1_OC1C USART1_RTS
PC6 TC3_OC3A TC4_OC4A_N
PC7 CLOCK_CLKO TC3_ICP3 TC4_OC4A
PD0 INT0 TC0_OC0B TWI_SCL
PD1 INT1 TWI_SDA
PD2 INT2 USART1_RXD
PD3 INT3 USART1_TXD
PD4 ADC_ADC8 TC1_ICP1
PD5 USART1_CTS USART1_XCK
PD6 ADC_ADC9 TC1_T1 TC4_OC4D_N
PD7 ADC_ADC10 TC0_T0 TC4_OC4D
PE2
PE6 AC_AIN0 INT6
PF0 ADC_ADC0
PF1 ADC_ADC1
PF4 ADC_ADC4 JTAG_TCK
PF5 ADC_ADC5 JTAG_TMS
PF6 ADC_ADC6 JTAG_TDO
PF7 ADC_ADC7 JTAG_TDI
XTAL1 CLOCK_CLKI CLOCK_XTAL1
XTAL2 CLOCK_XTAL2
`,
  lines: {
    'ATmega16U4/32U4': {
      lacks: '',
      packages: [
        { name: 'TQFP44', parts: 'ATmega16U4-A* ATmega16U4RC-A* ATmega32U4-A* ATmega32U4RC-A*', pinout: 'mega32u4 TQFP44' },
        { name: 'QFN44', parts: 'ATmega16U4-M* ATmega16U4RC-M* ATmega32U4-M* ATmega32U4RC-M*', pinout: 'mega32u4 TQFP44' },
      ],
    },
  },
  pinouts: {
    'mega32u4 TQFP44': '1:PE6 3:DM 4:DP 8:PB0 9:PB1 10:PB2 11:PB3 12:PB7 16:XTAL2 17:XTAL1 18:PD0 19:PD1 20:PD2 21:PD3 22:PD5 25:PD4 26:PD6 27:PD7 28:PB4 29:PB5 30:PB6 31:PC6 32:PC7 33:PE2 36:PF7 37:PF6 38:PF5 39:PF4 40:PF1 41:PF0',
  },
};
