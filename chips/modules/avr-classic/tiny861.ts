// Made by chips/scripts/avr-classic-table.ts from Microchip's device packs (ATtiny_DFP 3.4.278):
// https://packs.download.microchip.com/
// What each pin does is from Microchip's datasheets (chips/test/datasheets/).
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr-classic.ts';

export const family: Family = {
  name: 'ATtiny261 to ATtiny861',
  pack: 'ATtiny_DFP 3.4.278',
  pads: `
PA0 ADC_ADC0 PCINT0 USI_DI:USIPP.USIPOS=1 USI_SDA:USIPP.USIPOS=1
PA1 ADC_ADC1 PCINT1 USI_DO:USIPP.USIPOS=1
PA2 ADC_ADC2 INT1 PCINT2 USI_SCL:USIPP.USIPOS=1 USI_USCK:USIPP.USIPOS=1
PA3 ADC_AREF PCINT3
PA4 ADC_ADC3 PCINT4 TC0_ICP0
PA5 AC_AIN2 ADC_ADC4 PCINT5
PA6 AC_AIN1 ADC_ADC5 PCINT6
PA7 AC_AIN0 ADC_ADC6 PCINT7
PB0 PCINT8 TC1_OC1A_N USI_DI:USIPP.USIPOS=0 USI_SDA:USIPP.USIPOS=0
PB1 PCINT9 TC1_OC1A USI_DO:USIPP.USIPOS=0
PB2 PCINT10 TC1_OC1B_N USI_SCL:USIPP.USIPOS=0 USI_USCK:USIPP.USIPOS=0
PB3 PCINT11 TC1_OC1B
PB4 ADC_ADC7 CLOCK_CLKI CLOCK_XTAL1 PCINT12 TC1_OC1D_N
PB5 ADC_ADC8 CLOCK_CLKO CLOCK_XTAL2 PCINT13 TC1_OC1D
PB6 ADC_ADC9 INT0 PCINT14 TC0_T0
PB7 ADC_ADC10 PCINT15
`,
  lines: {
    'ATtiny261/461/861': {
      lacks: '',
      packages: [
        { name: 'MLF32', parts: 'ATtiny261-??M* ATtiny261-M* ATtiny261A-M* ATtiny261V-??M* ATtiny261V-M* ATtiny461-??M* ATtiny461-M* ATtiny461V-??M* ATtiny461V-M* ATtiny861-??M* ATtiny861-M* ATtiny861V-??M* ATtiny861V-M*', pinout: 'tiny861 MLF32' },
        { name: 'PDIP20', parts: 'ATtiny261-??P* ATtiny261-P* ATtiny261A-P* ATtiny261V-??P* ATtiny261V-P* ATtiny461-??P* ATtiny461-P* ATtiny461A-P* ATtiny461V-??P* ATtiny461V-P* ATtiny861-??P* ATtiny861-P* ATtiny861A-P* ATtiny861V-??P* ATtiny861V-P*', pinout: 'tiny861 PDIP20' },
        { name: 'SOIC20', parts: 'ATtiny261-??S* ATtiny261-S* ATtiny261A-S* ATtiny261V-??S* ATtiny261V-S* ATtiny461-??S* ATtiny461-S* ATtiny461A-S* ATtiny461V-??S* ATtiny461V-S* ATtiny861-??S* ATtiny861-S* ATtiny861A-S* ATtiny861V-??S* ATtiny861V-S*', pinout: 'tiny861 PDIP20' },
        { name: 'TSSOP20', parts: 'ATtiny261A-X* ATtiny461A-X* ATtiny861A-X*', pinout: 'tiny861 PDIP20' },
        { name: 'VQFN32', parts: 'ATtiny461A-M* ATtiny861A-M*', pinout: 'tiny861 MLF32' },
      ],
    },
  },
  pinouts: {
    'tiny861 MLF32': '2:PB3 7:PB4 8:PB5 10:PB6 11:PB7 13:PA7 14:PA6 15:PA5 17:PA4 22:PA3 23:PA2 25:PA1 26:PA0 30:PB0 31:PB1 32:PB2',
    'tiny861 PDIP20': '1:PB0 2:PB1 3:PB2 4:PB3 7:PB4 8:PB5 9:PB6 10:PB7 11:PA7 12:PA6 13:PA5 14:PA4 17:PA3 18:PA2 19:PA1 20:PA0',
  },
};
