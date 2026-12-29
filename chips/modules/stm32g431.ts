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
  ],
  table,
  // The datasheet's table 12 (and KiCad) have it on PB7.
  corrections: [['SYS_PVD_IN', 'PA10', 'PB7']],
  avoid: {
    PA13: debug,
    PA14: debug,
    PB4: usbC('PA10'),
    PB6: usbC('PA9'),
    PB8: 'BOOT0: read at reset, unless the option bytes say otherwise.',
    PC13: weak,
    PC14: weak,
    PC15: weak,
    PG10: 'The reset pin, unless the option bytes say otherwise.',
  },
});
