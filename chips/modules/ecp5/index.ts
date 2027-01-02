// Made by chips/scripts/fpga-table.ts from Project Trellis's database (the one each table names):
// https://github.com/YosysHQ/prjtrellis-db
//
// SPDX-License-Identifier: CC0-1.0

import type { Family } from '../ecp5.ts';

/** Each line: its name, its part numbers, and its family's table. */
export const lines: [line: string, parts: string, load: () => Promise<{ family: Family }>][] = [
  ['LFE5U-12F', 'LFE5U-12F-?BG256* LFE5U-12F-?BG381* LFE5U-12F-?MG285* LFE5U-12F-?TG144*', () => import('./25.ts')],
  ['LFE5U-25F', 'LFE5U-25F-?BG256* LFE5U-25F-?BG381* LFE5U-25F-?MG285* LFE5U-25F-?TG144*', () => import('./25.ts')],
  ['LFE5UM-25F', 'LFE5UM-25F-?BG381* LFE5UM-25F-?MG285*', () => import('./25.ts')],
  ['LFE5UM5G-25F', 'LFE5UM5G-25F-?BG381* LFE5UM5G-25F-?MG285*', () => import('./25.ts')],
  ['LFE5U-45F', 'LFE5U-45F-?BG256* LFE5U-45F-?BG381* LFE5U-45F-?BG554* LFE5U-45F-?MG285* LFE5U-45F-?TG144*', () => import('./45.ts')],
  ['LFE5UM-45F', 'LFE5UM-45F-?BG381* LFE5UM-45F-?BG554* LFE5UM-45F-?MG285*', () => import('./45.ts')],
  ['LFE5UM5G-45F', 'LFE5UM5G-45F-?BG381* LFE5UM5G-45F-?BG554* LFE5UM5G-45F-?MG285*', () => import('./45.ts')],
  ['LFE5U-85F', 'LFE5U-85F-?BG381* LFE5U-85F-?BG554* LFE5U-85F-?BG756* LFE5U-85F-?MG285*', () => import('./85.ts')],
  ['LFE5UM-85F', 'LFE5UM-85F-?BG381* LFE5UM-85F-?BG554* LFE5UM-85F-?BG756* LFE5UM-85F-?MG285*', () => import('./85.ts')],
  ['LFE5UM5G-85F', 'LFE5UM5G-85F-?BG381* LFE5UM5G-85F-?BG554* LFE5UM5G-85F-?BG756* LFE5UM5G-85F-?MG285*', () => import('./85.ts')],
];
