// SPDX-License-Identifier: AGPL-3.0-or-later
//
// For makers whose chips have much the same peripherals: one table of kinds for all, and each chip's own part of it.

import { type Chip, matcher, type Pad } from '../format.ts';

/** The kinds, signals, and patterns that some pad has a function for. */
export function kindsOf(all: Chip['kinds'], pads: Record<string, Pad>): Chip['kinds'] {
  const names = [...new Set(Object.values(pads).flatMap(p => p.functions.map(f => f.name)))];
  const any = (pattern: string) => pattern.split(' ').filter(p => names.some(matcher(p))).join(' ');
  return Object.fromEntries(
    Object.entries(all)
      .map(([kind, signals]) => [kind, Object.fromEntries(Object.entries(signals).map(([s, p]) => [s, any(p)]).filter(([, p]) => p))] as const)
      .filter(([, signals]) => Object.keys(signals).length),
  );
}
