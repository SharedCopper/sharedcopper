// Made by chips/scripts/avr-classic-table.ts from Microchip's device packs (ATtiny_DFP 3.4.278):
// https://packs.download.microchip.com/
// What each pin does is from Microchip's datasheets (chips/test/datasheets/).
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr-classic.ts';

export const family: Family = {
  name: 'ATtiny102 and ATtiny104',
  pack: 'ATtiny_DFP 3.4.278',
  pads: `
PA0 AC_AIN0 ADC_ADC0 CLOCK_CLKI PCINT0 TC0_T0:GTCCR.REMAP=0
PA1 AC_AIN1 ADC_ADC1 PCINT1 TC0_OC0B:GTCCR.REMAP=0
PA2 PCINT2
PA3 PCINT3 TC0_OC0A:GTCCR.REMAP=1
PA4 PCINT4 TC0_ICP0:GTCCR.REMAP=1
PA5 ADC_ADC2 PCINT5 TC0_OC0B:GTCCR.REMAP=1
PA6 ADC_ADC3 PCINT6
PA7 PCINT7
PB0 ADC_ADC4 PCINT8
PB1 ADC_ADC5 CLOCK_CLKO INT0 PCINT9 TC0_OC0A:GTCCR.REMAP=0 USART0_XCK
PB2 ADC_ADC6 PCINT10 TC0_ICP0:GTCCR.REMAP=0 USART0_TXD
PB3 AC_ACO ADC_ADC7 PCINT11 TC0_T0:GTCCR.REMAP=1 USART0_RXD
`,
  lines: {
    'ATtiny102': {
      lacks: '',
      packages: [
        { name: 'UDFN8', parts: 'ATtiny102-M* ATtiny102F-M*', pinout: 'tiny104 UDFN8' },
        { name: 'SOIC8', parts: 'ATtiny102-SS* ATtiny102F-SS*', pinout: 'tiny104 UDFN8' },
      ],
    },
    'ATtiny104': {
      lacks: '',
      packages: [
        { name: 'SOIC14', parts: 'ATtiny104-SS* ATtiny104F-SS*', pinout: 'tiny104 SOIC14' },
      ],
    },
  },
  pinouts: {
    'tiny104 UDFN8': '2:PA0 3:PA1 4:PA2 5:PB1 6:PB2 7:PB3',
    'tiny104 SOIC14': '2:PA0 3:PA1 4:PA2 5:PA3 6:PA4 7:PA5 8:PA6 9:PA7 10:PB0 11:PB1 12:PB2 13:PB3',
  },
};
