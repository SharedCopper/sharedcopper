// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The makers' tables in datasheets/, for the tests.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/** The rows of a file, each a list of words. */
export const read = (name: string): string[][] =>
  readFileSync(new URL(`datasheets/${name}.txt`, import.meta.url), 'utf8')
    .split(/\r?\n/)
    .filter(l => l && !l.startsWith('#'))
    .map(l => l.split(' '));

/** Both have the same things, in any order. */
export const same = (what: string, ours: Iterable<string>, theirs: Iterable<string>) =>
  assert.deepEqual([...new Set(ours)].sort(), [...new Set(theirs)].sort(), what);
