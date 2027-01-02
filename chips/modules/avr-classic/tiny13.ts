// Made by chips/scripts/avr-classic-table.ts from Microchip's device packs (ATtiny_DFP 3.4.278):
// https://packs.download.microchip.com/
// What each pin does is from Microchip's datasheets (chips/test/datasheets/).
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr-classic.ts';

export const family: Family = {
  name: 'ATtiny13',
  pack: 'ATtiny_DFP 3.4.278',
  pads: `
PB0 AC_AIN0 PCINT0 TC0_OC0A
PB1 AC_AIN1 INT0 PCINT1 TC0_OC0B
PB2 ADC_ADC1 PCINT2 TC0_T0
PB3 ADC_ADC3 CLOCK_CLKI PCINT3
PB4 ADC_ADC2 PCINT4
PB5 ADC_ADC0 PCINT5
`,
  lines: {
    'ATtiny13': {
      lacks: '',
      packages: [
        { name: 'PDIP8', parts: 'ATtiny13-??P* ATtiny13-P* ATtiny13A-P* ATtiny13V-??P* ATtiny13V-P*', pinout: 'tiny13 PDIP8' },
        { name: 'SOIC8', parts: 'ATtiny13-??S* ATtiny13-??SS* ATtiny13-S* ATtiny13-SS* ATtiny13A-S* ATtiny13A-SS* ATtiny13V-??S* ATtiny13V-??SS* ATtiny13V-S* ATtiny13V-SS*', pinout: 'tiny13 PDIP8' },
        { name: 'MLF20', parts: 'ATtiny13-??M* ATtiny13-M* ATtiny13A-M* ATtiny13V-??M* ATtiny13V-M*', pinout: 'tiny13 MLF20' },
        { name: 'MLF10', parts: 'ATtiny13-??MM* ATtiny13-MM* ATtiny13A-MM* ATtiny13V-??MM* ATtiny13V-MM*', pinout: 'tiny13 MLF10' },
      ],
    },
  },
  pinouts: {
    'tiny13 PDIP8': '1:PB5 2:PB3 3:PB4 5:PB0 6:PB1 7:PB2',
    'tiny13 MLF20': '1:PB5 2:PB3 5:PB4 11:PB0 12:PB1 14:PB2',
    'tiny13 MLF10': '1:PB5 2:PB3 4:PB4 6:PB0 7:PB1 9:PB2',
  },
};
