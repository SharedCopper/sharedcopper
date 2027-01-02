// Made by chips/scripts/avr-classic-table.ts from Microchip's device packs (ATtiny_DFP 3.4.278):
// https://packs.download.microchip.com/
// What each pin does is from Microchip's datasheets (chips/test/datasheets/).
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr-classic.ts';

export const family: Family = {
  name: 'ATtiny2313 and ATtiny4313',
  pack: 'ATtiny_DFP 3.4.278',
  pads: `
PA0 CLOCK_CLKI CLOCK_XTAL1 PCINT8
PA1 CLOCK_XTAL2 PCINT9
PA2 PCINT10
PB0 AC_AIN0 PCINT0
PB1 AC_AIN1 PCINT1
PB2 PCINT2 TC0_OC0A
PB3 PCINT3 TC1_OC1A
PB4 PCINT4 TC1_OC1B
PB5 PCINT5 USI_DI USI_SDA
PB6 PCINT6 USI_DO
PB7 PCINT7 USI_SCL USI_USCK
PD0 PCINT11 USART_RXD
PD1 PCINT12 USART_TXD
PD2 CLOCK_CLKO INT0 PCINT13 USART_XCK
PD3 INT1 PCINT14
PD4 PCINT15 TC0_T0
PD5 PCINT16 TC0_OC0B TC1_T1
PD6 PCINT17 TC1_ICP1
`,
  lines: {
    'ATtiny2313': {
      lacks: 'PCINT8 PCINT9 PCINT10 PCINT11 PCINT12 PCINT13 PCINT14 PCINT15 PCINT16 PCINT17',
      packages: [
        { name: 'PDIP20', parts: 'ATtiny2313-??P* ATtiny2313-P* ATtiny2313V-??P* ATtiny2313V-P*', pinout: 'tiny2313 PDIP20' },
        { name: 'SOIC20', parts: 'ATtiny2313-??S* ATtiny2313-S* ATtiny2313V-??S* ATtiny2313V-S*', pinout: 'tiny2313 PDIP20' },
        { name: 'MLF20', parts: 'ATtiny2313-??M* ATtiny2313-M* ATtiny2313V-??M* ATtiny2313V-M*', pinout: 'tiny2313 MLF20' },
      ],
    },
    'ATtiny2313A/4313': {
      lacks: '',
      packages: [
        { name: 'PDIP20', parts: 'ATtiny2313A-P* ATtiny4313-P*', pinout: 'tiny2313 PDIP20' },
        { name: 'SOIC20', parts: 'ATtiny2313A-S* ATtiny4313-S*', pinout: 'tiny2313 PDIP20' },
        { name: 'MLF20', parts: 'ATtiny2313A-M* ATtiny4313-M*', pinout: 'tiny2313 MLF20' },
        { name: 'VQFN20', parts: 'ATtiny2313A-MM* ATtiny4313-MM*', pinout: 'tiny2313 MLF20' },
      ],
    },
  },
  pinouts: {
    'tiny2313 PDIP20': '1:PA2 2:PD0 3:PD1 4:PA1 5:PA0 6:PD2 7:PD3 8:PD4 9:PD5 11:PD6 12:PB0 13:PB1 14:PB2 15:PB3 16:PB4 17:PB5 18:PB6 19:PB7',
    'tiny2313 MLF20': '1:PD1 2:PA1 3:PA0 4:PD2 5:PD3 6:PD4 7:PD5 9:PD6 10:PB0 11:PB1 12:PB2 13:PB3 14:PB4 15:PB5 16:PB6 17:PB7 19:PA2 20:PD0',
  },
};
