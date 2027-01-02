// Made by chips/scripts/ch32-table.ts from the CH32 RISC-V User Group's device data (the one each table names):
// https://github.com/ch32-riscv-ug/ch32-device-data
//
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 CH32 RISC-V User Group. The license is in chips/licenses/ch32-device-data.txt.

import type { Family } from '../ch32.ts';

/** Each line: its name, its part numbers, and its family's table. */
export const lines: [line: string, parts: string, load: () => Promise<{ family: Family }>][] = [
  ['CH32V003', 'CH32V003A4M6* CH32V003AxMx CH32V003F4P6* CH32V003F4U6* CH32V003FxPx CH32V003FxUx CH32V003J4M6* CH32V003JxMx', () => import('./v003.ts')],
  ['CH32V002', 'CH32V002A4M6* CH32V002D4U6* CH32V002F4P6* CH32V002F4U6* CH32V002J4M6*', () => import('./v00x.ts')],
  ['CH32V004', 'CH32V004F6P1* CH32V004F6U1*', () => import('./v00x.ts')],
  ['CH32V005D6/F6', 'CH32V005D6U6* CH32V005F6P6* CH32V005F6U6*', () => import('./v00x.ts')],
  ['CH32V005E6', 'CH32V005E6R6*', () => import('./v00x.ts')],
  ['CH32V006D8/F8', 'CH32V006D8U7* CH32V006F8P7* CH32V006F8U6* CH32V006F8U7*', () => import('./v00x.ts')],
  ['CH32V006E8', 'CH32V006E8R6* CH32V006E8R7*', () => import('./v00x.ts')],
  ['CH32V006F4', 'CH32V006F4U6*', () => import('./v00x.ts')],
  ['CH32V006K8', 'CH32V006K8U6* CH32V006K8U7*', () => import('./v00x.ts')],
  ['CH32V007', 'CH32V007E8R6* CH32V007E8R7* CH32V007K8U6* CH32V007K8U7*', () => import('./v00x.ts')],
  ['CH32V103C6', 'CH32V103C6T6*', () => import('./v103.ts')],
  ['CH32V103C8/R8', 'CH32V103C8T6* CH32V103C8U6* CH32V103R8T6*', () => import('./v103.ts')],
  ['CH32V203C6/F8P/K8U', 'CH32V203C6T6* CH32V203C6U6* CH32V203F8P6* CH32V203K8U7*', () => import('./v20x.ts')],
  ['CH32V203C8', 'CH32V203C8T6* CH32V203C8U6* CH32V203CxTx', () => import('./v20x.ts')],
  ['CH32V203F6', 'CH32V203F6P6*', () => import('./v20x.ts')],
  ['CH32V203F8U', 'CH32V203F8U6*', () => import('./v20x.ts')],
  ['CH32V203G6', 'CH32V203G6U6* CH32V203GxUx', () => import('./v20x.ts')],
  ['CH32V203G8', 'CH32V203G8R6*', () => import('./v20x.ts')],
  ['CH32V203K8T', 'CH32V203K8T6*', () => import('./v20x.ts')],
  ['CH32V203RB', 'CH32V203RBT6*', () => import('./v20x.ts')],
  ['CH32V208CB/RB/WB', 'CH32V208CBU6* CH32V208RBT6* CH32V208WBU6*', () => import('./v20x.ts')],
  ['CH32V208GB', 'CH32V208GBU6*', () => import('./v20x.ts')],
  ['CH32V203CC', 'CH32V203CCT6*', () => import('./v205.ts')],
  ['CH32V205CC/RC', 'CH32V205CCT6* CH32V205RCT6*', () => import('./v205.ts')],
  ['CH32V205VC', 'CH32V205VCT6*', () => import('./v205.ts')],
  ['CH32V303CB/RB', 'CH32V30xCxTx CH32V303CBT6* CH32V303RBT6*', () => import('./v30x.ts')],
  ['CH32V303RC', 'CH32V303RCT6* CH32V303RCT7*', () => import('./v30x.ts')],
  ['CH32V303VC', 'CH32V303VCT6*', () => import('./v30x.ts')],
  ['CH32V305CC', 'CH32V305CCT6*', () => import('./v30x.ts')],
  ['CH32V305FB', 'CH32V30xFxPx CH32V305FBP6*', () => import('./v30x.ts')],
  ['CH32V305GB', 'CH32V305GBU6*', () => import('./v30x.ts')],
  ['CH32V305RB', 'CH32V305RBT6*', () => import('./v30x.ts')],
  ['CH32V307RC/WC', 'CH32V30xRxTx CH32V30xWxUx CH32V307RCT6* CH32V307WCU6*', () => import('./v30x.ts')],
  ['CH32V307VC', 'CH32V30xVxTx CH32V307VCT6*', () => import('./v30x.ts')],
  ['CH32V317VC', 'CH32V317VCT6*', () => import('./v317.ts')],
  ['CH32V317WC', 'CH32V317WCU6*', () => import('./v317.ts')],
  ['CH32V407KE', 'CH32V407KEU6*', () => import('./v4x7.ts')],
  ['CH32V407RE', 'CH32V407RET6*', () => import('./v4x7.ts')],
  ['CH32V407VE', 'CH32V407VET6*', () => import('./v4x7.ts')],
  ['CH32V407WE', 'CH32V407WEU6*', () => import('./v4x7.ts')],
  ['CH32V467RE', 'CH32V467RET6*', () => import('./v4x7.ts')],
  ['CH32V467VE', 'CH32V467VET6*', () => import('./v4x7.ts')],
  ['CH32V467WE', 'CH32V467WEU6*', () => import('./v4x7.ts')],
  ['CH32L103C8/F8/G8', 'CH32L103C8T6* CH32L103F8P6* CH32L103F8U6* CH32L103G8R6*', () => import('./l103.ts')],
  ['CH32L103K8', 'CH32L103K8U6* CH32L103K8U7*', () => import('./l103.ts')],
  ['CH32X033', 'CH32X033F8P6*', () => import('./x035.ts')],
  ['CH32X035C8/D8/F7/F8/G8R', 'CH32X035C8T6* CH32X035D8U6* CH32X035F7P6* CH32X035F8U6* CH32X035G8R6*', () => import('./x035.ts')],
  ['CH32X035G8U/R8', 'CH32X035G8U6* CH32X035R8T6*', () => import('./x035.ts')],
];
