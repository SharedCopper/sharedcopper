// Made by chips/scripts/avr-classic-table.ts from Microchip's device packs (ATmega_DFP 3.6.299):
// https://packs.download.microchip.com/
// What each pin does is from Microchip's datasheets (chips/test/datasheets/).
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr-classic.ts';

export const family: Family = {
  name: 'ATmega48 to ATmega328P',
  pack: 'ATmega_DFP 3.6.299',
  pads: `
ADC6 ADC_ADC6
ADC7 ADC_ADC7
PB0 CLOCK_CLKO PCINT0 TC1_ICP1
PB1 PCINT1 TC1_OC1A
PB2 PCINT2 SPI_SS TC1_OC1B
PB3 PCINT3 SPI_MOSI TC2_OC2A
PB4 PCINT4 SPI_MISO
PB5 PCINT5 SPI_SCK
PB6 CLOCK_XTAL1 PCINT6 TC2_TOSC1
PB7 CLOCK_XTAL2 PCINT7 TC2_TOSC2
PC0 ADC_ADC0 PCINT8
PC1 ADC_ADC1 PCINT9
PC2 ADC_ADC2 PCINT10
PC3 ADC_ADC3 PCINT11
PC4 ADC_ADC4 PCINT12 TWI_SDA
PC5 ADC_ADC5 PCINT13 TWI_SCL
PC6 PCINT14
PD0 PCINT16 USART0_RXD
PD1 PCINT17 USART0_TXD
PD2 INT0 PCINT18
PD3 INT1 PCINT19 TC2_OC2B
PD4 PCINT20 TC0_T0 USART0_XCK
PD5 PCINT21 TC0_OC0B TC1_T1
PD6 AC_AIN0 PCINT22 TC0_OC0A
PD7 AC_AIN1 PCINT23
`,
  lines: {
    'ATmega48/88/168/328': {
      lacks: '',
      packages: [
        { name: 'TQFP32', parts: 'ATmega48-??A* ATmega48-A* ATmega48A-A* ATmega48P-??A* ATmega48P-A* ATmega48PA-A* ATmega48PV-??A* ATmega48PV-A* ATmega48V-??A* ATmega48V-A* ATmega88-??A* ATmega88-A* ATmega88A-A* ATmega88P-??A* ATmega88P-A* ATmega88PA-A* ATmega88PV-??A* ATmega88PV-A* ATmega88V-??A* ATmega88V-A* ATmega168-??A* ATmega168-A* ATmega168A-A* ATmega168P-??A* ATmega168P-A* ATmega168PA-A* ATmega168PV-??A* ATmega168PV-A* ATmega168V-??A* ATmega168V-A* ATmega328-A* ATmega328P-A*', pinout: 'mega328 TQFP32' },
        { name: 'QFN32', parts: 'ATmega48-??M* ATmega48-M* ATmega48A-M* ATmega48P-??M* ATmega48P-M* ATmega48PA-M* ATmega48PV-??M* ATmega48PV-M* ATmega48V-??M* ATmega48V-M* ATmega88-??M* ATmega88-M* ATmega88A-M* ATmega88P-??M* ATmega88P-M* ATmega88PA-M* ATmega88PV-??M* ATmega88PV-M* ATmega88V-??M* ATmega88V-M* ATmega168-??M* ATmega168-M* ATmega168A-M* ATmega168P-??M* ATmega168P-M* ATmega168PA-M* ATmega168PV-??M* ATmega168PV-M* ATmega168V-??M* ATmega168V-M* ATmega328-M* ATmega328P-M*', pinout: 'mega328 TQFP32' },
        { name: 'QFN28', parts: 'ATmega48-??MM* ATmega48-MM* ATmega48A-MM* ATmega48P-??MM* ATmega48P-MM* ATmega48PA-MM* ATmega48PV-??MM* ATmega48PV-MM* ATmega48V-??MM* ATmega48V-MM* ATmega88A-MM* ATmega88PA-MM* ATmega168A-MM* ATmega168PA-MM* ATmega328-MM* ATmega328P-MM*', pinout: 'mega328 QFN28' },
        { name: 'PDIP28', parts: 'ATmega48-??P* ATmega48-P* ATmega48A-P* ATmega48P-??P* ATmega48P-P* ATmega48PA-P* ATmega48PV-??P* ATmega48PV-P* ATmega48V-??P* ATmega48V-P* ATmega88-??P* ATmega88-P* ATmega88A-P* ATmega88P-??P* ATmega88P-P* ATmega88PA-P* ATmega88PV-??P* ATmega88PV-P* ATmega88V-??P* ATmega88V-P* ATmega168-??P* ATmega168-P* ATmega168A-P* ATmega168P-??P* ATmega168P-P* ATmega168PA-P* ATmega168PV-??P* ATmega168PV-P* ATmega168V-??P* ATmega168V-P* ATmega328-P* ATmega328P-P*', pinout: 'mega328 PDIP28' },
        { name: 'UFBGA32', parts: 'ATmega48A-CC* ATmega48PA-CC* ATmega88A-CC* ATmega88PA-CC* ATmega168A-CC* ATmega168PA-CC*', pinout: 'mega328 UFBGA32' },
      ],
    },
  },
  pinouts: {
    'mega328 TQFP32': '1:PD3 2:PD4 7:PB6 8:PB7 9:PD5 10:PD6 11:PD7 12:PB0 13:PB1 14:PB2 15:PB3 16:PB4 17:PB5 19:ADC6 22:ADC7 23:PC0 24:PC1 25:PC2 26:PC3 27:PC4 28:PC5 29:PC6 30:PD0 31:PD1 32:PD2',
    'mega328 QFN28': '1:PD3 2:PD4 5:PB6 6:PB7 7:PD5 8:PD6 9:PD7 10:PB0 11:PB1 12:PB2 13:PB3 14:PB4 15:PB5 19:PC0 20:PC1 21:PC2 22:PC3 23:PC4 24:PC5 25:PC6 26:PD0 27:PD1 28:PD2',
    'mega328 PDIP28': '1:PC6 2:PD0 3:PD1 4:PD2 5:PD3 6:PD4 9:PB6 10:PB7 11:PD5 12:PD6 13:PD7 14:PB0 15:PB1 16:PB2 17:PB3 18:PB4 19:PB5 23:PC0 24:PC1 25:PC2 26:PC3 27:PC4 28:PC5',
    'mega328 UFBGA32': 'A1:PD2 A2:PD1 A3:PC6 A4:PC4 A5:PC2 A6:PC1 B1:PD3 B2:PD4 B3:PD0 B4:PC5 B5:PC3 B6:PC0 C5:ADC7 D6:ADC6 E1:PB6 E2:PD6 E3:PB0 E4:PB2 E6:PB5 F1:PB7 F2:PD5 F3:PD7 F4:PB1 F5:PB3 F6:PB4',
  },
};
