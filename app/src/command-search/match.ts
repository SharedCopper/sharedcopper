// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the command search finds (plans/command-search.md): every word of the query, in any order, in an entry's name, in
// the other words for it, or in where it is. A word may be unfinished. A word that nothing has as it is typed may have a
// typo or two, so a right word never brings near misses.

export interface Searchable {
  name: string;
  /** Other words for it: what else it does, and its names in KiCad and other tools. */
  words?: string;
  /** The editor and the group it is in. */
  where: string;
  /** Its key, as it is shown. */
  key?: string;
}

/** Words that say nothing about what is meant, unless the query has no others. */
const FILLER = new Set(["a", "an", "and", "at", "for", "in", "of", "on", "or", "the", "to", "with"]);

/** One form for singular and plural. */
const stem = (w: string) => (w.length > 4 && w.endsWith("ies") ? `${w.slice(0, -3)}y` : w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w);

/** The words of @a text, without case and accents ("Bézier" is "bezier"). */
export function wordsOf(text: string): string[] {
  const plain = text.normalize("NFD").replace(/\p{M}/gu, "").replace(/(\p{L})['’](\p{L})/gu, "$1$2").toLowerCase();
  return (plain.match(/[\p{L}\p{N}]+/gu) ?? []).map(stem);
}

/** How many typing mistakes (a letter more, less, or another, or two swapped) make @a a into @a b; past @a most: more. */
export function typos(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let before: number[] = [];
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j], before[j - 2] + 1);
    }
    [before, row] = [row, next];
  }
  return row[b.length];
}

/** How well @a word, as it is typed, is @a of: 1 the word itself, 0 not at all. */
function literal(word: string, of: string): number {
  if (word === of) return 1;
  if (of.startsWith(word)) return 0.6 + (0.3 * word.length) / of.length;
  return word.length > 2 && of.includes(word) ? 0.35 : 0;
}

/** The same with typing mistakes, in a whole word or in one that is still being typed. */
function mistyped(word: string, of: string): number {
  const most = word.length < 4 ? 0 : word.length < 8 ? 1 : 2;
  if (!most) return 0;
  let least = typos(word, of, most);
  for (let n = word.length - 1; n <= word.length + 1 && n < of.length; n++) least = Math.min(least, typos(word, of.slice(0, n), most));
  return least <= most ? 0.5 - 0.15 * least : 0;
}

type How = (word: string, of: string) => number;

interface Indexed<T> {
  entry: T;
  /** The words of its name, the other words, and where it is, and what each is worth. */
  parts: [words: string[], weight: number][];
}

/** The best that any of an entry's words does for @a word. */
const best = (e: Indexed<unknown>, word: string, how: How) => Math.max(0, ...e.parts.map(([words, weight]) => weight * Math.max(0, ...words.map((of) => how(word, of)))));

/**
 * The @a entries that @a query finds, the best first; @a bonus is added to an entry's score (which is up to about 3), and
 * ties stay in their order. An empty query finds them all, as they are.
 */
export function search<T extends Searchable>(entries: readonly T[], query: string, bonus: (entry: T) => number = () => 0): T[] {
  const asked = query.trim().toLowerCase();
  if (!asked) return [...entries];
  const all = wordsOf(query);
  const meant = all.filter((w) => !FILLER.has(w));
  const words = meant.length ? meant : all;
  const index = entries.map<Indexed<T>>((entry) => ({
    entry,
    parts: [
      [wordsOf(entry.name), 1],
      [wordsOf(entry.words ?? ""), 0.7],
      [wordsOf(entry.where), 0.3],
    ],
  }));
  const found = (how: How[]) =>
    index.flatMap((e) => {
      // (Its key finds it too: "ctrl+f", "x")
      const byKey = e.entry.key?.toLowerCase() === asked;
      const each = words.map((w, i) => best(e, w, how[i]));
      if (!byKey && (!each.length || each.some((s) => !s))) return [];
      const name = e.parts[0][0].filter((w) => !FILLER.has(w));
      const average = each.length ? each.reduce((a, b) => a + b, 0) / each.length : 0;
      // (Of two names with the words, the one with little else, and the one that starts with them)
      const named = words.filter((w, i) => name.some((of) => how[i](w, of))).length;
      const little = Math.min(1, named / Math.max(1, name.length)) * 0.4;
      const starts = words.length && words.every((w, i) => name[i]?.startsWith(w)) ? 0.3 : 0;
      return [{ entry: e.entry, score: (byKey ? 3 : 0) + average * 2 + little + starts + bonus(e.entry) }];
    });
  let list = found(words.map((w) => (index.some((e) => best(e, w, literal)) ? literal : mistyped)));
  // (Each word is one somewhere, but no entry has them all: one may be a typo that is a word too)
  if (!list.length) list = found(words.map(() => (w, of) => literal(w, of) || mistyped(w, of)));
  return list.sort((a, b) => b.score - a.score).map((f) => f.entry);
}
