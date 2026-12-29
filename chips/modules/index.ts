// SPDX-License-Identifier: AGPL-3.0-or-later

import { type Chip, type Package, packageOf } from '../format.ts';
import esp32 from './esp32.ts';
import rp2040 from './rp2040.ts';
import stm32g431 from './stm32g431.ts';

export const chips: Chip[] = [stm32g431, rp2040, esp32];

/** The chip and package a part number or KiCad symbol is, or undefined. */
export function chipOf(part: string): { chip: Chip; pkg: Package } | undefined {
  for (const chip of chips) {
    const pkg = packageOf(chip, part);
    if (pkg) return { chip, pkg };
  }
  return undefined;
}
