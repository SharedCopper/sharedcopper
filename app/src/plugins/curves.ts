// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The numbers that a plugin gave the page to draw charts of (plugins/api/src/index.ts, "numbers"), by the names it gave
// them. A curve can have millions of values, and can grow while it is shown. What is kept beside them makes any stretch of
// it quick to draw: the least and the largest value of each 16 values, of each 16 of those, and so on.

import { LIMITS } from "./limits";

const EACH = 16;
type Numbers = Float64Array<ArrayBuffer>;

export class Curve {
  length = 0;
  /** Changes with the values. */
  version = 0;
  values = new Float64Array(0);
  /** Where a stretch starts in which the values only go up, or only down (as the x of a sweep that starts again). */
  readonly starts: number[] = [0];
  private down = false;
  private readonly low: Numbers[] = [];
  private readonly high: Numbers[] = [];

  /** The values from @a from on are these, and there are none after them. */
  set(from: number, values: Numbers) {
    const length = from + values.length;
    if (length > this.values.length) {
      const more = new Float64Array(Math.max(length, from ? this.values.length * 2 : 0));
      more.set(this.values.subarray(0, from));
      this.values = more;
    }
    this.values.set(values, from);
    this.length = length;
    this.version++;
    this.sum(from);
    this.split(from);
  }

  /** Memory it takes, bytes. */
  get bytes() {
    return this.values.byteLength * (1 + 2 / (EACH - 1));
  }

  private sum(from: number) {
    let [below, above, n] = [this.values, this.values, this.length];
    for (let level = 0; n > EACH; level++) {
      const count = Math.ceil(n / EACH);
      from = Math.floor(from / EACH);
      for (const of of [this.low, this.high]) {
        if ((of[level]?.length ?? 0) >= count) continue;
        const more = new Float64Array(Math.ceil(this.values.length / EACH ** (level + 1)));
        if (of[level]) more.set(of[level]);
        of[level] = more;
      }
      const [low, high] = [this.low[level], this.high[level]];
      for (let i = from; i < count; i++) {
        let [l, h] = [Infinity, -Infinity];
        for (let j = i * EACH; j < Math.min(n, (i + 1) * EACH); j++) {
          // (What is no number is in neither, and nothing without end)
          if (below[j] < l && below[j] !== -Infinity) l = below[j];
          if (above[j] > h && above[j] !== Infinity) h = above[j];
        }
        low[i] = l;
        high[i] = h;
      }
      [below, above, n] = [low, high, count];
    }
  }

  private split(from: number) {
    if (from <= 1) this.down = this.length > 1 && this.values[1] < this.values[0];
    while (this.starts.length > 1 && this.starts[this.starts.length - 1] >= from) this.starts.pop();
    const { values, down } = this;
    for (let i = Math.max(1, from); i < this.length; i++) if (down ? values[i] > values[i - 1] : values[i] < values[i - 1]) this.starts.push(i);
  }

  /** The least and the largest value from @a a up to @a b. */
  extent(a: number, b: number): [number, number] {
    let [l, h] = [Infinity, -Infinity];
    let [below, above] = [this.values, this.values];
    const take = (i: number) => {
      if (below[i] < l && below[i] !== -Infinity) l = below[i];
      if (above[i] > h && above[i] !== Infinity) h = above[i];
    };
    for (let level = 0; a < b; level++) {
      if (!this.low[level] || b - a <= 2 * EACH) {
        for (; a < b; a++) take(a);
        break;
      }
      while (a % EACH) take(a++);
      while (b % EACH) take(--b);
      a /= EACH;
      b /= EACH;
      [below, above] = [this.low[level], this.high[level]];
    }
    return [l, h];
  }

  /** In the stretch from @a a up to @a b, as an x: the first place whose value isn't before @a x (@a b: none). */
  place(x: number, a: number, b: number): number {
    const { values, down } = this;
    while (a < b) {
      const mid = (a + b) >>> 1;
      if (down ? values[mid] > x : values[mid] < x) a = mid + 1;
      else b = mid;
    }
    return a;
  }

  /** Does it go down, as an x? */
  get falls() {
    return this.down;
  }
}

/** All that one plugin gave. */
export class Curves {
  private readonly all = new Map<string, Curve>();
  private readonly heard = new Set<() => void>();

  get(name: string): Curve | undefined {
    return this.all.get(name);
  }

  /** Throws when it can't be. */
  set(name: string, from: number, values: Numbers) {
    const curve = this.all.get(name) ?? new Curve();
    if (!Number.isInteger(from) || from < 0 || from > curve.length) throw new Error(`"from" must be from 0 to ${curve.length}, where "${name}" ends`);
    let bytes = values.byteLength;
    for (const c of this.all.values()) bytes += c.bytes;
    if (bytes > LIMITS.numbersBytes) throw new Error(`A plugin can have ${LIMITS.numbersBytes / 1024 ** 2} MB of numbers`);
    if (this.all.size >= LIMITS.numbers && !this.all.has(name)) throw new Error(`A plugin can have ${LIMITS.numbers} sets of numbers`);
    curve.set(from, values);
    this.all.set(name, curve);
    this.heard.forEach((f) => f());
  }

  drop(names: string[]) {
    names.forEach((n) => this.all.delete(n));
    this.heard.forEach((f) => f());
  }

  /** @a f hears of every change; gives what ends that. */
  onChange(f: () => void) {
    this.heard.add(f);
    return () => void this.heard.delete(f);
  }
}
