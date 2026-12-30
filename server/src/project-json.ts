// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A project file (.kicad_pro) that two sides changed, merged by its settings (merge.ts, session.ts planHistory).

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const isObject = (x: Json | undefined): x is { [key: string]: Json } => typeof x === "object" && x !== null && !Array.isArray(x);

/** The same value, whatever order its keys are in. */
function same(a: Json | undefined, b: Json | undefined): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => k in b && same(a[k], b[k]));
  }
  return a === b;
}

/** One value (undefined: not there) from @a was to @a theirs, in @a here. Throws CONFLICT. */
function merge(was: Json | undefined, theirs: Json | undefined, here: Json | undefined): Json | undefined {
  if (same(was, theirs) || same(theirs, here)) return here;
  if (same(was, here)) return theirs;
  if (!isObject(theirs) || !isObject(here) || !(was === undefined || isObject(was))) throw CONFLICT;
  const out: { [key: string]: Json } = {};
  for (const k of new Set([...Object.keys(here), ...Object.keys(theirs)])) {
    const v = merge(was?.[k], theirs[k], here[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

const CONFLICT = new Error("both sides changed the same setting");

/** The project file @a here with what @a theirs changed from @a was: each setting on its own, a list as a whole. Null:
 *  both changed the same setting, each in another way. */
export function mergeProjectFile(was: string, theirs: string, here: string): string | null {
  try {
    return `${JSON.stringify(merge(JSON.parse(was) as Json, JSON.parse(theirs) as Json, JSON.parse(here) as Json), null, 2)}\n`;
  } catch (e) {
    if (e === CONFLICT) return null;
    throw e;
  }
}
