// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a plugin wants in its panel (plugins/api/src/views.ts), checked before anything is made of it: only what is known
// is taken over, in the sizes that a page can bear. A panel that isn't right is refused as a whole, with the place and the
// reason, for the person who writes the plugin.

import type { PanelShow, View } from "../../../plugins/api/src/views";

/** A panel's limits. */
const MOST = { views: 2000, depth: 8, rows: 2000, cells: 20_000, points: 20_000, shapes: 2000, options: 1000 };

type Check<T> = (v: unknown, at: string) => T;
type Json = Record<string, unknown>;
type Shape = Record<string, Check<unknown>>;

const wrong = (at: string, what: string): never => {
  throw new Error(`${at} ${what}`);
};
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

const text =
  (most: number): Check<string> =>
  (v, at) =>
    typeof v !== "string" ? wrong(at, "must be a text") : v.length > most ? wrong(at, `is longer than ${most} characters`) : v;
const num: Check<number> = (v, at) => (typeof v === "number" && Number.isFinite(v) ? v : wrong(at, "must be a number"));
const above0: Check<number> = (v, at) => (num(v, at) > 0 ? (v as number) : wrong(at, "must be above 0"));
const bool: Check<boolean> = (v, at) => (typeof v === "boolean" ? v : wrong(at, "must be true or false"));
const may =
  <T>(c: Check<T>): Check<T | undefined> =>
  (v, at) =>
    v === undefined || v === null ? undefined : c(v, at);
const orNull =
  <T>(c: Check<T>): Check<T | null> =>
  (v, at) =>
    v === undefined || v === null ? null : c(v, at);
const one =
  (...of: string[]): Check<string> =>
  (v, at) =>
    of.includes(v as string) ? (v as string) : wrong(at, `must be one of ${of.join(", ")}`);
const list =
  <T>(c: Check<T>, most: number): Check<T[]> =>
  (v, at) =>
    !Array.isArray(v) ? wrong(at, "must be a list") : v.length > most ? wrong(at, `has more than ${most}`) : v.map((x, i) => c(x, `${at}[${i}]`));
/** So many numbers. */
const nums =
  (n: number): Check<number[]> =>
  (v, at) => {
    const l = list(num, n)(v, at);
    return l.length === n ? l : wrong(at, `must have ${n} numbers`);
  };
const object =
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

const LABEL = text(200);
const ID = text(200);
const UNIT = may(text(20));
const HINT = may(text(500));
const TONE = may(one("note", "good", "warning", "error"));
const shown: Shape = {
  value: (v, at) => (typeof v === "string" ? text(1000)(v, at) : orNull(num)(v, at)),
  unit: UNIT,
  si: may(bool),
  digits: may(num),
  tone: TONE,
};
const cell: Check<unknown> = (v, at) => (typeof v === "string" ? text(1000)(v, at) : object(shown)(v, at));
const axis = object({ label: LABEL, unit: UNIT, log: may(bool) });
const INKS = ["ink", "muted", "copper", "copper2", "substrate", "mask", "metal", "paper", "accent"];
const ink: Check<string> = (v, at) => (typeof v === "string" && (INKS.includes(v) || /^#[0-9a-f]{6}$/i.test(v)) ? v : wrong(at, `must be one of ${INKS.join(", ")}, or #rrggbb`));
const look: Shape = { fill: may(ink), stroke: may(ink), width: may(num), dashed: may(bool) };
/** (A dimension has a text too, so it comes before the text) */
const shapes: Record<string, Check<Json>> = {
  rect: object({ ...look, rect: nums(4), r: may(num) }),
  circle: object({ ...look, circle: nums(3) }),
  path: object({ ...look, path: list(nums(2), 2000), closed: may(bool) }),
  dimension: object({ ...look, dimension: nums(4), text: text(100) }),
  text: object({ ...look, text: text(100), at: nums(2), size: may(num), align: may(one("start", "middle", "end")) }),
};
const shape: Check<unknown> = (v, at) => {
  const kind = isObject(v) && Object.keys(shapes).find((k) => Object.hasOwn(v, k));
  return kind ? shapes[kind](v, at) : wrong(at, `must have one of ${Object.keys(shapes).join(", ")}`);
};

/** Reads one panel, and counts what is in it. */
class Reader {
  private views = 0;
  private readonly count = { cells: 0, points: 0 };
  private readonly ids = new Set<string>();

  private readonly id: Check<string> = (v, at) => {
    const id = ID(v, at);
    if (this.ids.has(id)) return wrong(at, `"${id}" is there twice`);
    this.ids.add(id);
    return id;
  };

  /** @a c, whose lists count toward what the whole panel may have. */
  private counted<T>(c: Check<T[]>, what: "cells" | "points"): Check<T[]> {
    return (v, at) => {
      const l = c(v, at);
      this.count[what] += l.length;
      return this.count[what] > MOST[what] ? wrong("panel", `has more than ${MOST[what]} ${what}`) : l;
    };
  }

  private readonly kinds: Record<View["type"], (depth: number) => Shape> = {
    text: () => ({ text: text(4000), tone: TONE }),
    group: (depth) => ({ title: may(LABEL), items: this.items(depth) }),
    columns: (depth) => ({ items: this.items(depth) }),
    pages: (depth) => ({
      id: this.id,
      label: LABEL,
      value: ID,
      groups: list(object({ label: may(LABEL), pages: list(object({ value: ID, label: LABEL }), 100) }), 50),
      items: this.items(depth),
    }),
    number: () => ({
      id: this.id,
      label: LABEL,
      value: orNull(num),
      units: may(list(object({ label: text(20), scale: above0 }), 20)),
      unit: UNIT,
      presets: may(list(object({ label: LABEL, value: num }), 200)),
      computed: may(bool),
      disabled: may(bool),
      digits: may(num),
      note: HINT,
      problem: HINT,
    }),
    entry: () => ({ id: this.id, label: LABEL, value: text(4000), placeholder: may(LABEL), presets: may(list(LABEL, 1000)), problem: HINT }),
    choice: () => ({ id: this.id, label: LABEL, value: ID, options: list(object({ value: ID, label: LABEL }), MOST.options) }),
    switch: () => ({ id: this.id, label: LABEL, value: bool }),
    button: () => ({ id: this.id, label: LABEL, primary: may(bool), disabled: may(bool) }),
    results: () => ({ rows: list(object({ label: LABEL, ...shown }), 200) }),
    table: () => ({
      label: LABEL,
      id: may(this.id),
      columns: list(object({ label: LABEL, align: may(one("start", "center", "end")) }), 100),
      rows: list(object({ cells: this.counted(list(cell, 100), "cells"), head: may(bool), picked: may(bool) }), MOST.rows),
    }),
    plot: () => ({
      label: LABEL,
      x: axis,
      y: axis,
      series: list(object({ label: LABEL, points: this.counted(list(nums(2), 5000), "points") }), 8),
      marks: may(list(object({ x: num, y: num, label: LABEL, series: may(num) }), 50)),
    }),
    drawing: () => ({ label: text(500), width: above0, height: above0, shapes: list(shape, MOST.shapes) }),
  };

  items(depth: number): Check<View[]> {
    return (v, at) => {
      if (depth > MOST.depth) return wrong(at, `is deeper than ${MOST.depth}`);
      const view: Check<View> = (x, where) => {
        if (++this.views > MOST.views) return wrong("panel", `has more than ${MOST.views} views`);
        const type = isObject(x) ? x.type : undefined;
        if (typeof type !== "string" || !Object.hasOwn(this.kinds, type)) return wrong(where, `has no type that there is: ${String(JSON.stringify(type)).slice(0, 50)}`);
        return { type, ...object(this.kinds[type as View["type"]](depth + 1))(x, where) } as unknown as View;
      };
      return list(view, MOST.views)(v, at);
    };
  }
}

/** @a body of a panel.show, as a panel; throws what is wrong with it. */
export function readPanel(body: unknown): PanelShow {
  return object({ panel: ID, title: LABEL, seen: num, items: new Reader().items(0) })(body, "panel") as unknown as PanelShow;
}
