// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reading what a plugin sent: each check gives the value as it should be, or throws where it is wrong and how. Only what is
// known is taken over.

export type Check<T> = (v: unknown, at: string) => T;
export type Json = Record<string, unknown>;
export type Shape = Record<string, Check<unknown>>;

export const wrong = (at: string, what: string): never => {
  throw new Error(`${at} ${what}`);
};
export const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

export const text =
  (most: number): Check<string> =>
  (v, at) =>
    typeof v !== "string" ? wrong(at, "must be a text") : v.length > most ? wrong(at, `is longer than ${most} characters`) : v;
export const num: Check<number> = (v, at) => (typeof v === "number" && Number.isFinite(v) ? v : wrong(at, "must be a number"));
export const above0: Check<number> = (v, at) => (num(v, at) > 0 ? (v as number) : wrong(at, "must be above 0"));
export const bool: Check<boolean> = (v, at) => (typeof v === "boolean" ? v : wrong(at, "must be true or false"));
export const may =
  <T>(c: Check<T>): Check<T | undefined> =>
  (v, at) =>
    v === undefined || v === null ? undefined : c(v, at);
export const orNull =
  <T>(c: Check<T>): Check<T | null> =>
  (v, at) =>
    v === undefined || v === null ? null : c(v, at);
export const one =
  (...of: string[]): Check<string> =>
  (v, at) =>
    of.includes(v as string) ? (v as string) : wrong(at, `must be one of ${of.join(", ")}`);
export const list =
  <T>(c: Check<T>, most: number): Check<T[]> =>
  (v, at) =>
    !Array.isArray(v) ? wrong(at, "must be a list") : v.length > most ? wrong(at, `has more than ${most}`) : v.map((x, i) => c(x, `${at}[${i}]`));
/** So many numbers. */
export const nums =
  (n: number): Check<number[]> =>
  (v, at) => {
    const l = list(num, n)(v, at);
    return l.length === n ? l : wrong(at, `must have ${n} numbers`);
  };
export const object =
  (shape: Shape): Check<Json> =>
  (v, at) => {
    if (!isObject(v)) return wrong(at, "must be an object");
    const r: Json = {};
    for (const [k, check] of Object.entries(shape)) {
      const got = check(Object.hasOwn(v, k) ? v[k] : undefined, `${at}.${k}`);
      if (got !== undefined) r[k] = got;
    }
    return r;
  };
