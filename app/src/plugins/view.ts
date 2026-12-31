// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a plugin wants in its panel (plugins/api/src/views.ts), checked before anything is made of it: only what is known
// is taken over, in the sizes that a page can bear. A panel that isn't right is refused as a whole, with the place and the
// reason, for the person who writes the plugin.

import { LIMITS } from "./limits";
import type { PanelShow, View } from "../../../plugins/api/src/views";
import { above0, bool, isObject, list, may, num, nums, object, one, orNull, text, wrong, type Check, type Json, type Shape } from "./check";

/** A panel's limits. */
const MOST = { views: 2000, depth: 8, rows: 2000, cells: 20_000, points: 20_000, listed: 10_000, shapes: 2000, options: 1000, pictures: 8e6 };

const LABEL = text(200);
const ID = text(1000);
const UNIT = may(text(20));
const HINT = may(text(500));
const TIP = may(text(1000));
export const TONES = ["note", "good", "warning", "error"];
const TONE = may(one(...TONES));
const shown: Shape = {
  value: (v, at) => (typeof v === "string" ? text(1000)(v, at) : orNull(num)(v, at)),
  unit: UNIT,
  si: may(bool),
  digits: may(num),
  tone: TONE,
};
const CONTROLS: View["type"][] = ["number", "entry", "choice", "switch", "button"];
const axes: Shape = { label: LABEL, unit: UNIT, log: may(bool), si: may(bool) };
const axis = object(axes);
const color: Check<number> = (v, at) => (Number.isInteger(num(v, at)) && (v as number) >= 0 && (v as number) < 8 ? (v as number) : wrong(at, "must be from 0 to 7"));
const INKS = ["ink", "muted", "copper", "copper2", "substrate", "mask", "metal", "paper", "accent"];
const ink: Check<string> = (v, at) => (typeof v === "string" && (INKS.includes(v) || /^#[0-9a-f]{6}$/i.test(v)) ? v : wrong(at, `must be one of ${INKS.join(", ")}, or #rrggbb`));
const look: Shape = { fill: may(ink), stroke: may(ink), width: may(num), dashed: may(bool) };
const image: Check<string> = (v, at) => (typeof v === "string" && /^data:image\/(png|jpeg|gif);base64,[A-Za-z0-9+/]+=*$/.test(v) ? v : wrong(at, "must be a PNG, JPEG, or GIF as a data: URL"));
/** (A picture has a rect and a dimension has a text, so they come before those) */
const shapes: Record<string, Check<Json>> = {
  image: object({ image, rect: nums(4) }),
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
  private readonly count = { cells: 0, points: 0, listed: 0, pictures: 0 };
  private readonly ids = new Set<string>();

  private readonly id: Check<string> = (v, at) => {
    const id = ID(v, at);
    if (this.ids.has(id)) return wrong(at, `"${id}" is there twice`);
    this.ids.add(id);
    return id;
  };

  /** @a c, whose lists count toward what the whole panel may have. */
  private counted<T>(c: Check<T[]>, what: "cells" | "points" | "listed"): Check<T[]> {
    return (v, at) => {
      const l = c(v, at);
      this.count[what] += l.length;
      return this.count[what] > MOST[what] ? wrong("panel", `has more than ${MOST[what]} ${what}`) : l;
    };
  }

  private readonly shapes: Check<unknown[]> = (v, at) => {
    const l = list(shape, MOST.shapes)(v, at);
    for (const s of l) this.pictured((s as { image?: string }).image ?? "");
    return l;
  };

  private pictured(url: string) {
    this.count.pictures += url.length;
    return this.count.pictures > MOST.pictures ? wrong("panel", `has more than ${MOST.pictures / 1e6} MB of pictures`) : url;
  }

  private readonly cell: Check<unknown> = (v, at) => {
    if (typeof v === "string") return text(1000)(v, at);
    if (!isObject(v) || !Object.hasOwn(v, "view")) return object(shown)(v, at);
    const view = this.view(0)(v.view, `${at}.view`);
    return CONTROLS.includes(view.type) ? { view } : wrong(at, `can hold one of ${CONTROLS.join(", ")}`);
  };

  private readonly kinds: Record<View["type"], (depth: number) => Shape> = {
    text: () => ({ text: text(LIMITS.textLength), tone: TONE, code: may(bool) }),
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
      tip: TIP,
      quiet: may(bool),
    }),
    slider: () => ({ id: this.id, label: LABEL, value: num, from: num, to: num, log: may(bool), steps: may(list(num, 2000)), unit: UNIT, mark: may(num), disabled: may(bool), tip: TIP, quiet: may(bool) }),
    entry: () => ({ id: this.id, label: LABEL, value: text(4000), placeholder: may(LABEL), presets: may(list(LABEL, 1000)), unit: UNIT, lines: may(above0), focus: may(bool), disabled: may(bool), quiet: may(bool), leaves: may(bool), note: HINT, problem: HINT, tip: TIP }),
    choice: () => ({ id: this.id, label: LABEL, value: ID, options: list(object({ value: ID, label: LABEL }), MOST.options), quiet: may(bool), menu: may(bool), disabled: may(bool), tip: TIP }),
    switch: () => ({ id: this.id, label: LABEL, value: bool, disabled: may(bool), quiet: may(bool), tip: TIP }),
    button: () => ({ id: this.id, label: LABEL, primary: may(bool), disabled: may(bool), icon: may(one("play", "stop", "probe", "tune", "symbol", "measure", "plus", "close")), picture: may((v, at) => this.pictured(image(v, at))), small: may(bool), pressed: may(bool), tip: TIP }),
    results: () => ({ id: may(this.id), rows: list(object({ label: LABEL, ...shown, removes: may(ID) }), 200) }),
    table: () => ({
      label: LABEL,
      id: may(this.id),
      disabled: may(bool),
      columns: list(object({ label: LABEL, align: may(one("start", "center", "end")) }), 100),
      rows: list(object({ cells: this.counted(list(this.cell, 100), "cells"), head: may(bool), picked: may(bool) }), MOST.rows),
    }),
    plot: () => ({
      label: LABEL,
      x: axis,
      y: axis,
      series: list(object({ label: LABEL, points: this.counted(list(nums(2), 5000), "points") }), 8),
      marks: may(list(object({ x: num, y: num, label: LABEL, series: may(num) }), 50)),
    }),
    chart: () => ({
      id: this.id,
      label: LABEL,
      x: object({ ...axes, from: may(num), to: may(num) }),
      charts: list(object({ y: axis, lines: list(object({ id: ID, label: LABEL, x: ID, y: ID, color: may(color), dashed: may(bool), faint: may(bool) }), 50) }), 8),
      removable: may(bool),
      empty: HINT,
    }),
    list: () => ({
      id: this.id,
      label: LABEL,
      one: may(bool),
      groups: list(object({ label: may(LABEL), items: this.counted(list(object({ value: ID, label: LABEL, note: may(LABEL), picked: may(bool), color: may(color), removable: may(bool) }), MOST.listed), "listed") }), 50),
      empty: HINT,
      disabled: may(bool),
    }),
    split: (depth) => ({ side: this.items(depth), items: this.items(depth) }),
    bar: (depth) => ({ items: this.items(depth) }),
    progress: () => ({ label: LABEL, value: orNull(num) }),
    drawing: () => ({ id: may(this.id), label: text(500), width: above0, height: above0, natural: may(bool), disabled: may(bool), tip: TIP, shapes: this.shapes }),
  };

  private view(depth: number): Check<View> {
    return (x, where) => {
      if (++this.views > MOST.views) return wrong("panel", `has more than ${MOST.views} views`);
      const type = isObject(x) ? x.type : undefined;
      if (typeof type !== "string" || !Object.hasOwn(this.kinds, type)) return wrong(where, `has no type that there is: ${String(JSON.stringify(type)).slice(0, 50)}`);
      return { type, ...object(this.kinds[type as View["type"]](depth + 1))(x, where) } as unknown as View;
    };
  }

  items(depth: number): Check<View[]> {
    return (v, at) => (depth > MOST.depth ? wrong(at, `is deeper than ${MOST.depth}`) : list(this.view(depth), MOST.views)(v, at));
  }
}

/** @a body of a panel.show, as a panel; throws what is wrong with it. */
export function readPanel(body: unknown): PanelShow {
  return object({ panel: ID, title: LABEL, seen: num, items: new Reader().items(0), size: may(object({ width: above0, height: may(above0) })), below: may(bool), waits: may(bool) })(body, "panel") as unknown as PanelShow;
}
