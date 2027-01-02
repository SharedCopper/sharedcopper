// Made by chips/scripts/avr-classic-table.ts from Microchip's device packs (ATtiny_DFP 3.4.278):
// https://packs.download.microchip.com/
// What each pin does is from Microchip's datasheets (chips/test/datasheets/).
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr-classic.ts';

export const family: Family = {
  name: 'ATtiny40',
  pack: 'ATtiny_DFP 3.4.278',
  pads: `
PA0 ADC_ADC0 PCINT0
PA1 AC_AIN0 ADC_ADC1 PCINT1
PA2 AC_AIN1 ADC_ADC2 PCINT2
PA3 ADC_ADC3 PCINT3
PA4 ADC_ADC4 PCINT4 TC0_T0
PA5 ADC_ADC5 PCINT5 TC0_OC0B
PA6 ADC_ADC6 PCINT6
PA7 ADC_ADC7 PCINT7
PB0 ADC_ADC8 PCINT8
PB1 ADC_ADC9 PCINT9
PB2 ADC_ADC10 PCINT10
PB3 ADC_ADC11 PCINT11
PC0 PCINT12 SPI_SS TC0_OC0A
PC1 PCINT13 SPI_SCK TC1_ICP1 TC1_T1 TWI_SCL
PC2 CLOCK_CLKO INT0 PCINT14 SPI_MISO
PC3 PCINT15
PC4 PCINT16 SPI_MOSI TWI_SDA
PC5 CLOCK_CLKI PCINT17
`,
  lines: {
    'ATtiny40': {
      lacks: '',
      packages: [
        { name: 'SOIC20', parts: 'ATtiny40-S*', pinout: 'tiny40 SOIC20' },
        { name: 'TSSOP20', parts: 'ATtiny40-X*', pinout: 'tiny40 SOIC20' },
        { name: 'VQFN20', parts: 'ATtiny40-MM*', pinout: 'tiny40 VQFN20' },
      ],
    },
  },
  pinouts: {
    'tiny40 SOIC20': '1:PB0 2:PA7 3:PA6 4:PA5 5:PA4 6:PA3 7:PA2 8:PA1 9:PA0 12:PC5 13:PC4 14:PC3 15:PC2 16:PC1 17:PC0 18:PB3 19:PB2 20:PB1',
    'tiny40 VQFN20': '1:PA6 2:PA5 3:PA4 4:PA3 5:PA2 6:PA1 7:PA0 10:PC5 11:PC4 12:PC3 13:PC2 14:PC1 15:PC0 16:PB3 17:PB2 18:PB1 19:PB0 20:PA7',
  },
};
