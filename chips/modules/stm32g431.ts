// SPDX-License-Identifier: AGPL-3.0-or-later
//
// STM32G431: a table, one for all its packages.

import { stm32 } from './stm32.ts';
import * as table from './stm32g431-table.ts';

const weak = 'Can sink only 3 mA, at 2 MHz at most.';
const debug = 'Used to load and debug firmware.';
const usbC = (pad: string) => `Has a 5.1 kΩ pull-down after reset while ${pad} is high (USB-C dead battery).`;

export default stm32({
  name: 'STM32G431',
  sources: [
    {
      title: 'DS12589, STM32G431x6 STM32G431x8 STM32G431xB: table 12 (pins) and table 13 (alternate functions)',
      revision: 'Rev 6',
      url: 'https://www.st.com/resource/en/datasheet/stm32g431cb.pdf',
    },
    {
      title: 'stm32g4xx_hal_flash.h: the option bits nSWBOOT0, nBOOT0, and NRST_MODE',
      revision: 'master, 2026-12-28',
      url: 'https://github.com/STMicroelectronics/stm32g4xx-hal-driver/blob/master/Inc/stm32g4xx_hal_flash.h',
    },
  ],
  table,
  // The datasheet's table 12 (and KiCad) have it on PB7.
  corrections: [['SYS_PVD_IN', 'PA10', 'PB7']],
  avoid: {
    PA13: debug,
    PA14: debug,
    PB4: usbC('PA10'),
    PB6: usbC('PA9'),
    PC13: weak,
    PC14: weak,
    PC15: weak,
  },
  startup: {
    PB8: { high: 'the loader starts instead of the firmware (BOOT0).', needs: 'low', unless: 'BOOT0 pin off' },
    PG10: { idle: 'pulled up' },
  },
  config: {
    'BOOT0 pin off': { how: 'Option bits nSWBOOT0 = 0 and nBOOT0 = 1: the pin no longer starts the loader.' },
    'Reset pin off': { how: 'Option bits NRST_MODE = 2: PG10 is a GPIO, and nothing outside can reset the chip.' },
  },
  only: { PG10: 'Reset pin off' },
});
