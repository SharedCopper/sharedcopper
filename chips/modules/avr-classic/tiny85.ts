// Made by chips/scripts/avr-classic-table.ts from Microchip's device packs (ATtiny_DFP 3.4.278):
// https://packs.download.microchip.com/
// What each pin does is from Microchip's datasheets (chips/test/datasheets/).
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr-classic.ts';

export const family: Family = {
  name: 'ATtiny25 to ATtiny85',
  pack: 'ATtiny_DFP 3.4.278',
  pads: `
PB0 AC_AIN0 ADC_AREF PCINT0 TC0_OC0A TC1_OC1A_N USI_DI USI_SDA
PB1 AC_AIN1 PCINT1 TC0_OC0B TC1_OC1A USI_DO
PB2 ADC_ADC1 INT0 PCINT2 TC0_T0 USI_SCL USI_USCK
PB3 ADC_ADC3 CLOCK_CLKI CLOCK_XTAL1 PCINT3 TC1_OC1B_N
PB4 ADC_ADC2 CLOCK_CLKO CLOCK_XTAL2 PCINT4 TC1_OC1B
PB5 ADC_ADC0 PCINT5
`,
  lines: {
    'ATtiny25/45/85': {
      lacks: '',
      packages: [
        { name: 'PDIP8', parts: 'ATtiny25-??P* ATtiny25-P* ATtiny25V-??P* ATtiny25V-P* ATtiny45-??P* ATtiny45-P* ATtiny45V-??P* ATtiny45V-P* ATtiny85-??P* ATtiny85-P* ATtiny85V-??P* ATtiny85V-P*', pinout: 'tiny85 PDIP8' },
        { name: 'SOIC8', parts: 'ATtiny25-??S* ATtiny25-??SS* ATtiny25-S* ATtiny25-SS* ATtiny25V-??S* ATtiny25V-??SS* ATtiny25V-S* ATtiny25V-SS* ATtiny45-??S* ATtiny45-S* ATtiny45V-??S* ATtiny45V-S* ATtiny85-??S* ATtiny85-S* ATtiny85V-??S* ATtiny85V-S*', pinout: 'tiny85 PDIP8' },
        { name: 'MLF20', parts: 'ATtiny25-??M* ATtiny25-M* ATtiny25V-??M* ATtiny25V-M* ATtiny45-??M* ATtiny45-M* ATtiny45V-??M* ATtiny45V-M* ATtiny85-??M* ATtiny85-M* ATtiny85V-??M* ATtiny85V-M*', pinout: 'tiny85 MLF20' },
        { name: 'TSSOP8', parts: 'ATtiny45-??X* ATtiny45-X* ATtiny45V-??X* ATtiny45V-X*', pinout: 'tiny85 PDIP8' },
      ],
    },
  },
  pinouts: {
    'tiny85 PDIP8': '1:PB5 2:PB3 3:PB4 5:PB0 6:PB1 7:PB2',
    'tiny85 MLF20': '1:PB5 2:PB3 5:PB4 11:PB0 12:PB1 14:PB2',
  },
};
