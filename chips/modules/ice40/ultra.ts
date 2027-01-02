// Made by chips/scripts/fpga-table.ts from Project IceStorm (3e2956fe3b): https://github.com/YosysHQ/icestorm
//
// SPDX-License-Identifier: ISC
// Copyright (C) 2015 Claire Xenia Wolf. The license is in chips/licenses/icestorm.txt.

import type { Family } from '../ice40.ts';

export const family: Family = {
  name: 'iCE40 Ultra',
  pack: '3e2956fe3b',
  pads: `
IOB_0A bank:2 pair:IOB0
IOB_1B bank:2 pair:IOB0
IOB_2A bank:2 pair:IOB2
IOB_3B bank:2 G6 pair:IOB2
IOB_4A bank:2 pair:IOB4
IOB_5B bank:2 pair:IOB4
IOB_6A bank:2 pair:IOB6
IOB_7B bank:2 pair:IOB6
IOB_8A bank:2 pair:IOB8
IOB_9B bank:2 pair:IOB8
IOB_10A bank:1 pair:IOB10
IOB_11B bank:1 G5 pair:IOB10
IOB_12A bank:1 G4
IOB_13B bank:1
IOB_16A bank:1
IOB_18A bank:1
IOB_20A bank:1
IOB_22A bank:1 pair:IOB22
IOB_23B bank:1 pair:IOB22
IOB_24A bank:1
IOB_25B bank:1 G3
IOB_26A bank:1 pair:IOB26
IOB_27B bank:1 pair:IOB26
IOB_29B bank:1
IOB_30A bank:1 pair:IOB30
IOB_31B bank:1 pair:IOB30
IOB_32A bank:1 SPI_SO
IOB_33B bank:1 SPI_SI
IOB_34A bank:1 SPI_SCK
IOB_35B bank:1 SPI_SS
IOT_36B bank:0 pair:IOT36
IOT_37A bank:0 pair:IOT36
IOT_38B bank:0 pair:IOT38
IOT_39A bank:0 pair:IOT38
IOT_41A bank:0
IOT_42B bank:0 pair:IOT42
IOT_43A bank:0 pair:IOT42
IOT_44B bank:0 pair:IOT44
IOT_45A bank:0 G1 pair:IOT44 pll:0B
IOT_46B bank:0 G0 pll:0A
IOT_48B bank:0 pair:IOT48
IOT_49A bank:0 pair:IOT48
IOT_50B bank:0 pair:IOT50
IOT_51A bank:0 pair:IOT50
IRLED bank:0
RGB0 bank:0
RGB1 bank:0
RGB2 bank:0
`,
  lines: {
    'ICE5LP1K': {
      lacks: '',
      packages: [
        { name: 'WLCSP-36', parts: 'ICE5LP1K-SWG36*', pinout: 'u4k-swg36' },
        { name: 'ucBGA-36', parts: 'ICE5LP1K-CM36*', pinout: 'u4k-cm36' },
        { name: 'QFN-48', parts: 'ICE5LP1K-SG48*', pinout: 'u4k-sg48' },
      ],
    },
    'ICE5LP2K': {
      lacks: '',
      packages: [
        { name: 'WLCSP-36', parts: 'ICE5LP2K-SWG36*', pinout: 'u4k-swg36' },
        { name: 'ucBGA-36', parts: 'ICE5LP2K-CM36*', pinout: 'u4k-cm36' },
        { name: 'QFN-48', parts: 'ICE5LP2K-SG48*', pinout: 'u4k-sg48' },
      ],
    },
    'ICE5LP4K': {
      lacks: '',
      packages: [
        { name: 'WLCSP-36', parts: 'ICE5LP4K-SWG36*', pinout: 'u4k-swg36' },
        { name: 'ucBGA-36', parts: 'ICE5LP4K-CM36*', pinout: 'u4k-cm36' },
        { name: 'QFN-48', parts: 'ICE5LP4K-SG48*', pinout: 'u4k-sg48' },
      ],
    },
  },
  pinouts: {
    'u4k-swg36': 'A2:IRLED A6:RGB2 B1:IOB_26A B2:IOB_31B B4:IOB_10A B5:IOT_46B B6:RGB1 C1:IOB_30A C2:IOB_25B C6:RGB0 D1:IOB_33B D2:IOB_27B D5:IOB_5B D6:IOB_4A E1:IOB_34A E2:IOB_29B E3:IOB_20A E4:IOB_12A+CDONE E5:IOB_7B E6:IOB_3B F1:IOB_35B F2:IOB_32A F3:IOB_16A F4:IOB_11B F5:IOB_6A F6:IOB_2A',
    'u4k-cm36': 'A1:RGB2 A2:RGB0 A3:IOT_38B A4:IOT_42B A5:IOT_48B A6:IRLED B1:RGB1 B2:IOT_36B B5:IOT_50B B6:IOT_46B C1:IOB_2A C2:IOT_37A C6:IOT_45A D1:IOB_1B D2:IOB_3B D5:IOB_9B+CDONE D6:IOB_0A E1:IOB_5B E2:IOB_7B E5:IOB_33B E6:IOB_34A F1:IOB_4A F2:IOB_8A F3:IOB_6A F5:IOB_35B F6:IOB_32A',
    'u4k-sg48': '2:IOB_6A 3:IOB_9B 4:IOB_8A 6:IOB_13B 9:IOB_16A 10:IOB_18A 11:IOB_20A 12:IOB_22A 13:IOB_24A 14:IOB_32A 15:IOB_34A 16:IOB_35B 17:IOB_33B 18:IOB_31B 19:IOB_29B 20:IOB_25B 21:IOB_23B 23:IOT_37A 25:IOT_36B 26:IOT_39A 27:IOT_38B 28:IOT_41A 31:IOT_42B 32:IOT_43A 34:IOT_44B 35:IOT_46B 36:IOT_48B 37:IOT_45A 38:IOT_50B 39:RGB2 40:RGB1 41:RGB0 42:IOT_51A 43:IOT_49A 44:IOB_3B 45:IOB_5B 46:IOB_0A 47:IOB_2A 48:IOB_4A',
  },
};
