// Made by chips/scripts/avr-classic-table.ts from Microchip's device packs (ATtiny_DFP 3.4.278):
// https://packs.download.microchip.com/
// What each pin does is from Microchip's datasheets (chips/test/datasheets/).
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr-classic.ts';

export const family: Family = {
  name: 'ATtiny48 and ATtiny88',
  pack: 'ATtiny_DFP 3.4.278',
  pads: `
PA0 ADC_ADC6 PCINT24
PA1 ADC_ADC7 PCINT25
PA2 PCINT26
PA3 PCINT27
PB0 CLOCK_CLKO PCINT0 TC1_ICP1
PB1 PCINT1 TC1_OC1A
PB2 PCINT2 SPI_SS TC1_OC1B
PB3 PCINT3 SPI_MOSI
PB4 PCINT4 SPI_MISO
PB5 PCINT5 SPI_SCK
PB6 CLOCK_CLKI PCINT6
PB7 PCINT7
PC0 ADC_ADC0 PCINT8
PC1 ADC_ADC1 PCINT9
PC2 ADC_ADC2 PCINT10
PC3 ADC_ADC3 PCINT11
PC4 ADC_ADC4 PCINT12 TWI_SDA
PC5 ADC_ADC5 PCINT13 TWI_SCL
PC6 PCINT14
PC7 PCINT15
PD0 PCINT16
PD1 PCINT17
PD2 INT0 PCINT18
PD3 INT1 PCINT19
PD4 PCINT20 TC0_T0
PD5 PCINT21 TC1_T1
PD6 AC_AIN0 PCINT22
PD7 AC_AIN1 PCINT23
`,
  lines: {
    'ATtiny48/88': {
      lacks: '',
      packages: [
        { name: 'QFN28', parts: 'ATtiny48-MM* ATtiny88-MM*', pinout: 'tiny88 QFN28' },
        { name: 'PDIP28', parts: 'ATtiny48-P* ATtiny88-P*', pinout: 'tiny88 PDIP28' },
        { name: 'TQFP32', parts: 'ATtiny48-A* ATtiny88-A*', pinout: 'tiny88 TQFP32' },
        { name: 'UFBGA32', parts: 'ATtiny48-CC* ATtiny88-CC*', pinout: 'tiny88 UFBGA32' },
        { name: 'QFN32', parts: 'ATtiny48-M* ATtiny88-M*', pinout: 'tiny88 TQFP32' },
      ],
    },
  },
  pinouts: {
    'tiny88 QFN28': '1:PD3 2:PD4 5:PB6 6:PB7 7:PD5 8:PD6 9:PD7 10:PB0 11:PB1 12:PB2 13:PB3 14:PB4 15:PB5 17:PC7 19:PC0 20:PC1 21:PC2 22:PC3 23:PC4 24:PC5 25:PC6 26:PD0 27:PD1 28:PD2',
    'tiny88 PDIP28': '1:PC6 2:PD0 3:PD1 4:PD2 5:PD3 6:PD4 9:PB6 10:PB7 11:PD5 12:PD6 13:PD7 14:PB0 15:PB1 16:PB2 17:PB3 18:PB4 19:PB5 21:PC7 23:PC0 24:PC1 25:PC2 26:PC3 27:PC4 28:PC5',
    'tiny88 TQFP32': '1:PD3 2:PD4 3:PA2 6:PA3 7:PB6 8:PB7 9:PD5 10:PD6 11:PD7 12:PB0 13:PB1 14:PB2 15:PB3 16:PB4 17:PB5 19:PA0 20:PC7 22:PA1 23:PC0 24:PC1 25:PC2 26:PC3 27:PC4 28:PC5 29:PC6 30:PD0 31:PD1 32:PD2',
    'tiny88 UFBGA32': 'A1:PD2 A2:PD1 A3:PC6 A4:PC4 A5:PC2 A6:PC1 B1:PD3 B2:PD4 B3:PD0 B4:PC5 B5:PC3 B6:PC0 C2:PA2 C5:PA1 D2:PA3 D5:PC7 D6:PA0 E1:PB6 E2:PD6 E3:PB0 E4:PB2 E6:PB5 F1:PB7 F2:PD5 F3:PD7 F4:PB1 F5:PB3 F6:PB4',
  },
};
