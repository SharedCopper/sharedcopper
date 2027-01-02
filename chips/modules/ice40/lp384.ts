// Made by chips/scripts/fpga-table.ts from Project IceStorm (3e2956fe3b): https://github.com/YosysHQ/icestorm
//
// SPDX-License-Identifier: ISC
// Copyright (C) 2015 Claire Xenia Wolf. The license is in chips/licenses/icestorm.txt.

import type { Family } from '../ice40.ts';

export const family: Family = {
  name: 'iCE40LP384',
  pack: '3e2956fe3b',
  pads: `
IOB_20 bank:2 pair:IOB20
IOB_21 bank:2 GBIN5 pair:IOB20
IOB_22 bank:2 GBIN4 pair:IOB22
IOB_23 bank:2 pair:IOB22
IOB_24 bank:SPI SPI_SO
IOB_25 bank:SPI SPI_SI
IOB_26 bank:SPI SPI_SCK
IOB_27 bank:SPI SPI_SS
IOL_2A bank:3 pair:IOL2
IOL_2B bank:3 pair:IOL2
IOL_3A bank:3 pair:IOL3
IOL_3B bank:3 pair:IOL3
IOL_4A bank:3 pair:IOL4
IOL_4B bank:3 GBIN7 pair:IOL4
IOL_5A bank:3 GBIN6 pair:IOL5
IOL_5B bank:3 pair:IOL5
IOL_7A bank:3 pair:IOL7
IOL_7B bank:3 pair:IOL7
IOL_8A bank:3 pair:IOL8
IOL_8B bank:3 pair:IOL8
IOR_33 bank:1 pair:IOR32
IOR_34 bank:1 pair:IOR34
IOR_35 bank:1 GBIN3 pair:IOR34
IOR_36 bank:1 GBIN2 pair:IOR36
IOR_37 bank:1 pair:IOR36
IOR_38 bank:1 pair:IOR38
IOR_39 bank:1 pair:IOR38
IOT_44 bank:0 pair:IOT44
IOT_45 bank:0 pair:IOT44
IOT_46 bank:0 pair:IOT46
IOT_47 bank:0 pair:IOT46
IOT_48 bank:0 pair:IOT48
IOT_49 bank:0 GBIN0 pair:IOT48
IOT_50 bank:0 GBIN1 pair:IOT50
IOT_51 bank:0 pair:IOT50
IOT_52 bank:0 pair:IOT52
IOT_53 bank:0 pair:IOT52
`,
  lines: {
    'ICE40LP384': {
      lacks: '',
      packages: [
        { name: 'QFN-32', parts: 'ICE40LP384-SG32*', pinout: '384-qn32' },
        { name: 'ucBGA-36', parts: 'ICE40LP384-CM36*', pinout: '384-cm36' },
        { name: 'ucBGA-49', parts: 'ICE40LP384-CM49*', pinout: '384-cm49' },
      ],
    },
  },
  pinouts: {
    '384-qn32': '1:IOL_2B 2:IOL_2A 5:IOL_4A 6:IOL_4B 7:IOL_5B 8:IOL_5A 12:IOB_24 13:IOB_25 14:IOB_27 15:IOB_26 18:IOR_34 19:IOR_35 20:IOR_36 22:IOR_38 23:IOR_39 26:IOT_45 27:IOT_47 29:IOT_49 30:IOT_50 31:IOT_53 32:IOT_52',
    '384-cm36': 'A1:IOL_2B A2:IOT_52 A3:IOT_50 B1:IOL_2A B3:IOT_49 B4:IOR_36 B5:IOR_37 B6:IOR_38 C1:IOL_4B C2:IOL_4A C3:IOT_53 C5:IOR_35 C6:IOR_39 D1:IOL_5A D5:IOB_27 D6:IOR_34 E1:IOL_5B E2:IOB_21 E3:IOB_22 E4:IOB_24 E5:IOB_26 E6:IOR_33 F2:IOB_20 F3:IOB_23 F5:IOB_25',
    '384-cm49': 'A1:IOL_2A A2:IOT_52 A3:IOT_51 A4:IOT_48 A5:IOT_47 A6:IOT_45 A7:IOT_44 B1:IOL_2B B2:IOL_3B B3:IOT_53 B4:IOT_49 C1:IOL_4A C2:IOL_3A C4:IOT_50 C5:IOR_39 C6:IOR_37 C7:IOR_38 D1:IOL_5B D2:IOL_4B D3:IOL_7B D4:IOT_46 D6:IOR_35 D7:IOR_36 E2:IOL_5A E6:IOB_27 E7:IOR_34 F1:IOL_7A F2:IOL_8B F3:IOB_21 F4:IOB_22 F5:IOB_24 F6:IOB_26 F7:IOR_33 G1:IOL_8A G3:IOB_20 G4:IOB_23 G6:IOB_25',
  },
};
