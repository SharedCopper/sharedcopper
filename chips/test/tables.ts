// SPDX-License-Identifier: AGPL-3.0-or-later
//
// For the tests: the makers' tables in datasheets/, and plans in short.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chipOf } from '../modules/index.ts';
import { choices, type Use } from '../options.ts';
import { solve } from '../solve.ts';

/** The rows of a file, each a list of words. */
export const read = (name: string): string[][] =>
  readFileSync(new URL(`datasheets/${name}.txt`, import.meta.url), 'utf8')
    .split(/\r?\n/)
    .filter(l => l && !l.startsWith('#'))
    .map(l => l.split(' '));

/** Both have the same things, in any order. */
export const same = (what: string, ours: Iterable<string>, theirs: Iterable<string>) =>
  assert.deepEqual([...new Set(ours)].sort(), [...new Set(theirs)].sort(), what);

/** A use, its signals in a row. */
export const use = (name: string, kind: string, signals: string): Use => ({
  name,
  kind,
  // "TX@42": it has to be on pin 42.
  signals: signals.split(' ').map(s => ({ signal: s.split('@')[0], ...(s.includes('@') && { at: [s.split('@')[1]], locked: true }) })),
});
/** The plan as { "a.TX": "42 SERCOM0_TX, PMUX C, TXPO 0" }, or the signals that clash. */
export const plan = async (part: string, ...uses: Use[]) => {
  const { chip, pkg } = (await chipOf(part))!;
  const s = solve(choices(chip, pkg, { uses }));
  if (!s.ok) return 'clash' in s ? s.clash : s;
  return Object.fromEntries(s.picks.map(p => [p.id, [`${p.option.pins} ${p.option.function}`, p.option.set].filter(Boolean).join(', ')]));
};
