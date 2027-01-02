// Made by chips/scripts/avr-classic-table.ts from Microchip's device packs (ATtiny_DFP 3.4.278):
// https://packs.download.microchip.com/
// What each pin does is from Microchip's datasheets (chips/test/datasheets/).
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr-classic.ts';

export const family: Family = {
  name: 'ATtiny20',
  pack: 'ATtiny_DFP 3.4.278',
  pads: `
PA0 ADC_ADC0 PCINT0
PA1 AC_AIN0 ADC_ADC1 PCINT1
PA2 AC_AIN1 ADC_ADC2 PCINT2
PA3 ADC_ADC3 PCINT3
PA4 ADC_ADC4 PCINT4
PA5 ADC_ADC5 PCINT5
PA6 ADC_ADC6 PCINT6 SPI_SS
PA7 ADC_ADC7 PCINT7 SPI_SCK TC0_OC0B TC1_ICP1 TC1_T1 TWI_SCL
PB0 CLOCK_CLKI PCINT8 TC0_T0
PB1 PCINT9 SPI_MOSI TC1_OC1A TWI_SDA
PB2 CLOCK_CLKO INT0 PCINT10 SPI_MISO TC0_OC0A TC1_OC1B
PB3 PCINT11
`,
  lines: {
    'ATtiny20': {
      lacks: '',
      packages: [
        { name: 'WLCSP12', parts: 'ATtiny20-U*', pinout: 'tiny20 WLCSP12' },
        { name: 'SOIC14', parts: 'ATtiny20-SS*', pinout: 'tiny20 SOIC14' },
        { name: 'TSSOP14', parts: 'ATtiny20-X*', pinout: 'tiny20 SOIC14' },
        { name: 'UFBGA15', parts: 'ATtiny20-CC*', pinout: 'tiny20 UFBGA15' },
        { name: 'VQFN20', parts: 'ATtiny20-MM*', pinout: 'tiny20 VQFN20' },
      ],
    },
  },
  pinouts: {
    'tiny20 WLCSP12': 'A1:PA4 A3:PA1 A5:PA2 B2:PA6 C1:PA5 C3:PA7 C5:PB1 D2:PB2 D4:PB3 D6:PB0',
    'tiny20 SOIC14': '2:PB0 3:PB1 4:PB3 5:PB2 6:PA7 7:PA6 8:PA5 9:PA4 10:PA3 11:PA2 12:PA1 13:PA0',
    'tiny20 UFBGA15': 'A2:PA5 A3:PA6 A4:PB2 B1:PA4 B2:PA7 B3:PB1 B4:PB3 C1:PA3 C2:PA2 C3:PA1 C4:PB0 D1:PA0',
    'tiny20 VQFN20': '1:PA4 2:PA3 3:PA2 4:PA1 5:PA0 11:PB0 12:PB1 13:PB3 14:PB2 15:PA7 16:PA6 17:PA5',
  },
};
