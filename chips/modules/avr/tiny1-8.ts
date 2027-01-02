// Made by chips/scripts/avr-table.ts from Microchip's device packs (ATtiny_DFP 3.4.278):
// https://packs.download.microchip.com/
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.

import type { Family } from '../avr.ts';

export const family: Family = {
  name: 'tinyAVR 1, 8 pins',
  pack: 'ATtiny_DFP 3.4.278',
  pads: `
PA0 ADC0_AIN0 CCL_LUT0_IN0 RESET SPI0_SS UPDI USART0_XDIR
PA1 ADC0_AIN1 CCL_LUT0_IN1 SPI0_MOSI:DEFAULT TCA0_WO1 TWI0_SDA USART0_TXD:ALTERNATE
PA2 ADC0_AIN2 CCL_LUT0_IN2 EVSYS_EVOUT0:DEFAULT SPI0_MISO:DEFAULT TCA0_WO2 TWI0_SCL USART0_RXD:ALTERNATE
PA3 AC0_OUT ADC0_AIN3 CLKCTRL_EXTCLK SPI0_SCK TCA0_WO0:DEFAULT TCA0_WO3 USART0_XCK
PA6 AC0_AINN0 ADC0_AIN6 CCL_LUT0_OUT DAC0_OUT SPI0_MOSI:ALTERNATE TCB0_WO TCD0_WOA USART0_TXD:DEFAULT
PA7 AC0_AINP0 ADC0_AIN7 CCL_LUT1_OUT SPI0_MISO:ALTERNATE TCA0_WO0:ALTERNATE TCD0_WOB USART0_RXD:DEFAULT
`,
  lines: {
    'ATtiny212/412': {
      lacks: '',
      packages: [
        { name: 'SOIC8', parts: 'ATtiny212-SS* ATtiny412-SS*', pinout: 'SOIC8' },
      ],
    },
  },
  pinouts: {
    'SOIC8': '2:PA6 3:PA7 4:PA1 5:PA2 6:PA0 7:PA3',
  },
};
