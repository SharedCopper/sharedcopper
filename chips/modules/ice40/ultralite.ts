// Made by chips/scripts/fpga-table.ts from the lists in it, which are from Lattice's pinout files.
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Family } from '../ice40.ts';

export const family: Family = {
  name: 'iCE40 UltraLite',
  pack: '',
  pads: `
BARCODE bank:0
IOB_0A bank:2 pair:IOB0
IOB_1B bank:2 pair:IOB0
IOB_3B bank:2 G6
IOB_4A bank:2 pair:IOB4
IOB_5B bank:2 pair:IOB4
IOB_6A bank:2 pair:IOB6
IOB_7B bank:2 G5 pair:IOB6
IOB_8A bank:2 G4
IOB_10A bank:2 pair:IOB10
IOB_11B bank:2 pair:IOB10
IOB_14A bank:1 SPI_SO
IOB_15B bank:1 SPI_SI
IOB_16A bank:1 SPI_SCK
IOB_17B bank:1 SPI_SS
IOT_18B bank:0 pair:IOT18
IOT_19A bank:0 pair:IOT18
IOT_21A bank:0 G1
IOT_22B bank:0 G0
IOT_24B bank:0 pair:IOT24
IOT_25A bank:0 pair:IOT24
IOT_27A bank:0
IRLED bank:0
RGB0 bank:0
RGB1 bank:0
RGB2 bank:0
`,
  lines: {
    'ICE40UL640': {
      lacks: '',
      packages: [
        { name: 'WLCSP-16', parts: 'ICE40UL640-SWG16*', pinout: 'SWG16' },
        { name: 'ucBGA-36A', parts: 'ICE40UL640-CM36A*', pinout: 'CM36A' },
      ],
    },
    'ICE40UL1K': {
      lacks: '',
      packages: [
        { name: 'WLCSP-16', parts: 'ICE40UL1K-SWG16*', pinout: 'SWG16' },
        { name: 'ucBGA-36A', parts: 'ICE40UL1K-CM36A*', pinout: 'CM36A' },
      ],
    },
  },
  pinouts: {
    'SWG16': 'A1:IRLED A2:BARCODE A4:RGB1 B4:RGB0 C1:IOB_16A C2:IOB_14A C3:IOB_8A+CDONE C4:RGB2 D1:IOB_17B D2:IOB_15B',
    'CM36A': 'A1:RGB2 A2:RGB0 A3:IOT_25A A4:IOT_19A A5:BARCODE A6:IRLED B1:RGB1 B2:IOT_24B B5:IOT_18B B6:IOT_21A C1:IOB_5B C2:IOT_27A C6:IOT_22B D1:IOB_4A D2:IOB_8A D5:IOB_11B+CDONE D6:IOB_10A E1:IOB_1B E2:IOB_6A E5:IOB_15B E6:IOB_16A F1:IOB_0A F2:IOB_3B F3:IOB_7B F5:IOB_17B F6:IOB_14A',
  },
};
