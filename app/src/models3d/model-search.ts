// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The search in the 3D model chooser (model-chooser.ts).

interface Named {
  lib: string;
  name: string;
  scope: string;
}

/** Those of @a models whose library and name have every word of @a query, at most @a most: the project's own first, then
 *  the name itself, names that start with it, names that have it, and the libraries; shorter names before longer. */
export function searchModels<M extends Named>(models: M[], query: string, most: number): M[] {
  const words = query.toLowerCase().split(/[\s:]+/).filter(Boolean);
  const last = words.at(-1) ?? "";
  const found: { m: M; rank: number; i: number }[] = [];
  for (const [i, m] of models.entries()) {
    const name = m.name.toLowerCase();
    const lib = m.lib.toLowerCase();
    if (!words.every((w) => name.includes(w) || lib.includes(w))) continue;
    let rank = m.scope === "project" ? 0 : 10_000;
    if (words.length) rank += (name === last ? 0 : name.startsWith(last) ? 1000 : words.every((w) => name.includes(w)) ? 2000 : 3000) + Math.min(999, name.length);
    found.push({ m, rank, i });
  }
  found.sort((a, b) => a.rank - b.rank || a.i - b.i);
  return found.slice(0, most).map((f) => f.m);
}

/** What to search for first: as much of a footprint's name, from its start, as any model's name starts with. KiCad names
 *  a model after its footprint, or after the first parts of its name. */
export function nameQuery(models: Named[], footprint: string): string {
  const parts = footprint.toLowerCase().split("_");
  for (let n = parts.length; n > 0; n--) {
    const start = parts.slice(0, n).join("_");
    if (start.length < 3) break;
    if (models.some((m) => m.name.toLowerCase().startsWith(start))) return footprint.slice(0, start.length);
  }
  return "";
}
