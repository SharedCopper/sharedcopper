// Made by chips/scripts/avr-classic-table.ts from Microchip's device packs (ATtiny_DFP 3.4.278):
// https://packs.download.microchip.com/
// What each pin does is from Microchip's datasheets (chips/test/datasheets/).
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr-classic.ts';

export const family: Family = {
  name: 'ATtiny4 to ATtiny10',
  pack: 'ATtiny_DFP 3.4.278',
  pads: `
PB0 AC_AIN0 ADC_ADC0 PCINT0 TC0_OC0A
PB1 AC_AIN1 ADC_ADC1 CLOCK_CLKI PCINT1 TC0_ICP0 TC0_OC0B
PB2 ADC_ADC2 CLOCK_CLKO INT0 PCINT2 TC0_T0
PB3 ADC_ADC3 PCINT3
`,
  lines: {
    'ATtiny4/9': {
      lacks: 'ADC',
      packages: [
        { name: 'SOT23-6', parts: 'ATtiny4-TS* ATtiny9-TS*', pinout: 'tiny10 SOT23-6' },
        { name: 'UDFN8', parts: 'ATtiny4-MA* ATtiny9-MA*', pinout: 'tiny10 UDFN8' },
      ],
    },
    'ATtiny5/10': {
      lacks: '',
      packages: [
        { name: 'SOT23-6', parts: 'ATtiny5-TS* ATtiny10-TS*', pinout: 'tiny10 SOT23-6' },
        { name: 'UDFN8', parts: 'ATtiny5-MA* ATtiny10-MA*', pinout: 'tiny10 UDFN8' },
      ],
    },
  },
  pinouts: {
    'tiny10 SOT23-6': '1:PB0 3:PB1 4:PB2 6:PB3',
    'tiny10 UDFN8': '1:PB1 5:PB0 6:PB3 8:PB2',
  },
};
