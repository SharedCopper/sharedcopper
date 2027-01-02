// Made by chips/scripts/fpga-table.ts from Project IceStorm (the one each table names): https://github.com/YosysHQ/icestorm
//
// SPDX-License-Identifier: ISC
// Copyright (C) 2015 Claire Xenia Wolf. The license is in chips/licenses/icestorm.txt.

import type { Family } from '../ice40.ts';

/** Each line: its name, its part numbers, and its family's table. */
export const lines: [line: string, parts: string, load: () => Promise<{ family: Family }>][] = [
  ['ICE40LP384', 'ICE40LP384-CM36* ICE40LP384-CM49* ICE40LP384-SG32*', () => import('./lp384.ts')],
  ['ICE40LP640', 'ICE40LP640-SWG16*', () => import('./1k.ts')],
  ['ICE40LP1K without a PLL', 'ICE40LP1K-CB81* ICE40LP1K-CM36* ICE40LP1K-CM36A* ICE40LP1K-QN84* ICE40LP1K-SWG16*', () => import('./1k.ts')],
  ['ICE40LP1K', 'ICE40LP1K-CB121* ICE40LP1K-CM49* ICE40LP1K-CM81* ICE40LP1K-CM121*', () => import('./1k.ts')],
  ['ICE40HX1K without a PLL', 'ICE40HX1K-VQ100*', () => import('./1k.ts')],
  ['ICE40HX1K', 'ICE40HX1K-CB132* ICE40HX1K-TQ144*', () => import('./1k.ts')],
  ['ICE40LP4K with one PLL', 'ICE40LP4K-CM81*', () => import('./8k.ts')],
  ['ICE40LP4K', 'ICE40LP4K-CM121* ICE40LP4K-CM225*', () => import('./8k.ts')],
  ['ICE40LP8K with one PLL', 'ICE40LP8K-CM81*', () => import('./8k.ts')],
  ['ICE40LP8K', 'ICE40LP8K-CM121* ICE40LP8K-CM225*', () => import('./8k.ts')],
  ['ICE40HX4K', 'ICE40HX4K-BG121* ICE40HX4K-CB132* ICE40HX4K-TQ144*', () => import('./8k.ts')],
  ['ICE40HX8K', 'ICE40HX8K-BG121* ICE40HX8K-CB132* ICE40HX8K-CM225* ICE40HX8K-CT256*', () => import('./8k.ts')],
  ['ICE5LP1K', 'ICE5LP1K-CM36* ICE5LP1K-SG48* ICE5LP1K-SWG36*', () => import('./ultra.ts')],
  ['ICE5LP2K', 'ICE5LP2K-CM36* ICE5LP2K-SG48* ICE5LP2K-SWG36*', () => import('./ultra.ts')],
  ['ICE5LP4K', 'ICE5LP4K-CM36* ICE5LP4K-SG48* ICE5LP4K-SWG36*', () => import('./ultra.ts')],
  ['ICE40UP3K', 'ICE40UP3K-UWG30*', () => import('./ultraplus.ts')],
  ['ICE40UP5K', 'ICE40UP5K-SG48* ICE40UP5K-UWG30*', () => import('./ultraplus.ts')],
  ['ICE40UL640', 'ICE40UL640-CM36A* ICE40UL640-SWG16*', () => import('./ultralite.ts')],
  ['ICE40UL1K', 'ICE40UL1K-CM36A* ICE40UL1K-SWG16*', () => import('./ultralite.ts')],
];
