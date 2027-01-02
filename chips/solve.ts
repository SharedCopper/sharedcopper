// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Picks one option for every signal so that no pin is used twice and what the options take up agrees. It keeps what is
// where it is, stays off pins to avoid, and says which signals clash when nothing fits. The search is exact, up to a
// limit it reports.

import { agrees, type Choice, type Option } from './options.ts';

export interface Pick {
  id: string;
  option: Option;
  moved: boolean;
}

export type Solution =
  | { ok: true; picks: Pick[]; /** No plan is better (false: the search stopped at its limit). */ best: boolean }
  | { ok: false; /** Signals that can't all be placed; without any one of them the rest can. */ clash: string[]; notes: string[] }
  | { ok: false; gaveUp: true };

const MOVE = 1;
const AVOID = 100; // rather move anything than use a pin to avoid
const DEFAULT_LIMIT = 20_000; // steps
/** Options looked at in all searches of one solve: a chip with far more of them than any real one must not hang a page. */
const MOST_LOOKS = 5_000_000;

/** Can each set have a member of its own? (Kuhn's matching.) */
function matches(sets: Set<string>[]): boolean {
  const owner = new Map<string, number>();
  const place = (i: number, seen: Set<string>): boolean => {
    for (const member of sets[i]) {
      if (seen.has(member)) continue;
      seen.add(member);
      const other = owner.get(member);
      if (other === undefined || place(other, seen)) {
        owner.set(member, i);
        return true;
      }
    }
    return false;
  };
  return sets.every((_, i) => place(i, new Set()));
}

/**
 * Are there enough pins, and enough things for everyone who needs one (five uses can't have an SPI each of three)?
 * It ends searches that would otherwise try every arrangement of things that are all alike.
 */
function enough(live: Option[][]): boolean {
  if (!matches(live.map(options => new Set(options.flatMap(o => o.pins))))) return false;
  // Who takes something whichever option it gets, and what that can be. Two who's never have the same thing.
  const needs = new Map<string, Set<string>>();
  for (const options of live)
    for (const who of new Set(Object.values(options[0].takes))) {
      const things = new Set<string>();
      const always = options.every(o => {
        const own = Object.keys(o.takes).filter(k => o.takes[k] === who);
        for (const k of own) things.add(k);
        return own.length > 0;
      });
      if (always && things.size < (needs.get(who)?.size ?? Infinity)) needs.set(who, things);
    }
  return matches([...needs.values()]);
}

const isAt = (c: Choice, o: Option) => c.at.length > 0 && o.pins.join() === c.at.join();

function search(list: Choice[], limit: number, looks: { left: number }, any = false): { picks?: Option[]; done: boolean } {
  const costs = new Map<Option, number>();
  const start = list.map(c => {
    for (const o of c.options) costs.set(o, isAt(c, o) ? 0 : (o.avoid ? AVOID : 0) + (c.at.length ? MOVE : 0));
    return [...c.options].sort((a, b) => costs.get(a)! - costs.get(b)!);
  });
  let steps = 0;
  let best: Option[] | undefined;
  let bestCost = Infinity;
  let done = true;
  const picked: Option[] = [];

  const go = (live: (Option[] | null)[], spent: number): void => {
    for (const options of live) looks.left -= options?.length ?? 0;
    if (++steps > limit || looks.left < 0) {
      done = false;
      return;
    }
    // Each list is sorted, so its first option is the least it can still cost.
    let least = spent;
    let next = -1;
    for (const [i, options] of live.entries()) {
      if (!options) continue;
      if (!options.length) return;
      least += costs.get(options[0])!;
      if (next < 0 || options.length < live[next]!.length) next = i;
    }
    if (least >= bestCost) return;
    if (next < 0) {
      best = [...picked];
      bestCost = spent;
      return;
    }
    if (!enough(live.filter(o => o !== null))) return;
    for (const option of live[next]!) {
      picked[next] = option;
      const rest = live.map((options, i) =>
        i === next || !options
          ? null
          : options.filter(o => !o.pins.some(p => option.pins.includes(p)) && agrees(o.takes, option.takes)),
      );
      go(rest, spent + costs.get(option)!);
      if (!done || (best && any) || bestCost <= least) return;
    }
  };
  go(start, 0);
  return { picks: best, done };
}

export function solve(list: Choice[], limit = DEFAULT_LIMIT): Solution {
  const looks = { left: MOST_LOOKS };
  const { picks, done } = search(list, limit, looks);
  if (picks)
    return {
      ok: true,
      best: done,
      picks: list.map((c, i) => ({ id: c.id, option: picks[i], moved: c.at.length > 0 && !isAt(c, picks[i]) })),
    };
  if (!done) return { ok: false, gaveUp: true };
  // Leave out each signal the clash doesn't need.
  let clash = list;
  for (const c of list) {
    const without = clash.filter(x => x !== c);
    const r = search(without, limit, looks, true);
    if (!r.picks && r.done) clash = without;
  }
  return { ok: false, clash: clash.map(c => c.id), notes: [...new Set(clash.flatMap(c => c.notes))] };
}
