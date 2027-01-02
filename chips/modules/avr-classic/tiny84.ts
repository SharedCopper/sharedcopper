// Made by chips/scripts/avr-classic-table.ts from Microchip's device packs (ATtiny_DFP 3.4.278):
// https://packs.download.microchip.com/
// What each pin does is from Microchip's datasheets (chips/test/datasheets/).
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr-classic.ts';

export const family: Family = {
  name: 'ATtiny24 to ATtiny84',
  pack: 'ATtiny_DFP 3.4.278',
  pads: `
PA0 ADC_ADC0 ADC_AREF PCINT0
PA1 AC_AIN0 ADC_ADC1 PCINT1
PA2 AC_AIN1 ADC_ADC2 PCINT2
PA3 ADC_ADC3 PCINT3 TC0_T0
PA4 ADC_ADC4 PCINT4 TC1_T1 USI_SCL USI_USCK
PA5 ADC_ADC5 PCINT5 TC1_OC1B USI_DO
PA6 ADC_ADC6 PCINT6 TC1_OC1A USI_DI USI_SDA
PA7 ADC_ADC7 PCINT7 TC0_OC0B TC1_ICP1
PB0 CLOCK_CLKI CLOCK_XTAL1 PCINT8
PB1 CLOCK_XTAL2 PCINT9
PB2 CLOCK_CLKO INT0 PCINT10 TC0_OC0A
PB3 PCINT11
`,
  lines: {
    'ATtiny24/44/84': {
      lacks: '',
      packages: [
        { name: 'SOIC14', parts: 'ATtiny24-??SS* ATtiny24-SS* ATtiny24A-SS* ATtiny24V-??SS* ATtiny24V-SS* ATtiny44-??SS* ATtiny44-SS* ATtiny44A-SS* ATtiny44V-??SS* ATtiny44V-SS* ATtiny84-??SS* ATtiny84-SS* ATtiny84A-SS* ATtiny84V-??SS* ATtiny84V-SS*', pinout: 'tiny84 SOIC14' },
        { name: 'PDIP14', parts: 'ATtiny24-??P* ATtiny24-P* ATtiny24A-P* ATtiny24V-??P* ATtiny24V-P* ATtiny44-??P* ATtiny44-P* ATtiny44A-P* ATtiny44V-??P* ATtiny44V-P* ATtiny84-??P* ATtiny84-P* ATtiny84A-P* ATtiny84V-??P* ATtiny84V-P*', pinout: 'tiny84 SOIC14' },
        { name: 'QFN20', parts: 'ATtiny24-??M* ATtiny24-M* ATtiny24A-M* ATtiny24V-??M* ATtiny24V-M* ATtiny44-??M* ATtiny44-M* ATtiny44A-M* ATtiny44V-??M* ATtiny44V-M* ATtiny84-??M* ATtiny84-M* ATtiny84A-M* ATtiny84V-??M* ATtiny84V-M*', pinout: 'tiny84 QFN20' },
        { name: 'UFBGA16', parts: 'ATtiny24A-CC* ATtiny44A-CC* ATtiny84A-CC*', pinout: 'tiny84 UFBGA16' },
        { name: 'VQFN20', parts: 'ATtiny24A-MM* ATtiny44A-MM* ATtiny84A-MM*', pinout: 'tiny84 QFN20' },
      ],
    },
  },
  pinouts: {
    'tiny84 SOIC14': '2:PB0 3:PB1 4:PB3 5:PB2 6:PA7 7:PA6 8:PA5 9:PA4 10:PA3 11:PA2 12:PA1 13:PA0',
    'tiny84 QFN20': '1:PA4 2:PA3 3:PA2 4:PA1 5:PA0 11:PB0 12:PB1 13:PB3 14:PB2 15:PA7 16:PA6 20:PA5',
    'tiny84 UFBGA16': 'A2:PA5 A3:PA6 A4:PB2 B1:PA4 B2:PA7 B3:PB1 B4:PB3 C1:PA3 C2:PA2 C3:PA1 C4:PB0 D1:PA0',
  },
};
