// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a plugin wants to draw over the design, and what it found wrong with it (plugins/api/src/layers.ts), checked before
// anything is made of it.

import type { FindingsShow, LayerShape, LayerShow } from "../../../plugins/api/src/layers";
import { above0, bool, isObject, list, may, num, nums, object, one, orNull, text, wrong, type Check, type Json } from "./check";
import { LIMITS } from "./limits";
import { TONES } from "./view";

const ID = text(200);
const LABEL = text(200);
const DOCUMENT = one("board", "schematic");
const SHEET = may(text(2000));
/** (KiCad's own numbers end at 2.1 m) */
const nm: Check<number> = (v, at) => (Math.abs(num(v, at)) <= 1e10 ? (v as number) : wrong(at, "is too far away"));
const at: Check<number[]> = (v, where) => nums(2)(v, where).map((n, i) => nm(n, `${where}[${i}]`));

const hex: Check<string> = (v, where) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : wrong(where, "must be #rrggbb"));
const ink = { tone: may(one(...TONES, "accent")), color: may(hex), value: may(num) };
const line = { width: may(above0), fill: may(bool), dashed: may(bool) };
const field: Check<Json> = (v, where) => {
  const f = object({ at, step: at, columns: above0, values: list(orNull(num), LIMITS.layerPoints) })(v, where);
  const { columns, values, step } = f as { columns: number; values: unknown[]; step: number[] };
  if (!values.length || !Number.isInteger(columns) || values.length % columns) return wrong(where, "must have whole rows of values");
  // (A canvas has an end)
  if (columns > 8192 || values.length / columns > 8192) return wrong(where, "has more than 8192 columns or rows");
  return step.every((s) => s !== 0) ? f : wrong(`${where}.step`, "must not be 0");
};
const shapes: Record<string, Check<Json>> = {
  path: object({ ...ink, ...line, path: list(at, LIMITS.layerPoints), closed: may(bool) }),
  circle: object({ ...ink, ...line, circle: (v, where) => nums(3)(v, where).map((n, i) => (i === 2 ? above0(n, `${where}[2]`) : nm(n, `${where}[${i}]`))) }),
  text: object({ ...ink, text: text(200), at }),
  field: object({ field }),
};
const shape: Check<unknown> = (v, where) => {
  const kind = isObject(v) && Object.keys(shapes).find((k) => Object.hasOwn(v, k));
  return kind ? shapes[kind](v, where) : wrong(where, `must have one of ${Object.keys(shapes).join(", ")}`);
};

/** How much there is to draw. */
export const pointsOf = (all: LayerShape[]) => all.reduce((n, s) => n + ("path" in s ? Math.max(1, s.path.length) : "field" in s ? s.field.values.length : 1), 0);

/** @a body of a layer.show; throws what is wrong with it. */
export function readLayer(body: unknown): LayerShow {
  const layer = object({
    layer: ID,
    name: LABEL,
    document: DOCUMENT,
    sheet: SHEET,
    side: may(one("front", "back")),
    scale: may(object({ from: num, to: num, unit: may(text(20)) })),
    shapes: list(shape, LIMITS.layerPoints),
  })(body, "layer") as unknown as LayerShow;
  if (pointsOf(layer.shapes) > LIMITS.layerPoints) wrong("layer", `has more than ${LIMITS.layerPoints} points`);
  if (!layer.scale && layer.shapes.some((s) => "field" in s || s.value !== undefined)) wrong("layer.scale", "is missing: shapes have values");
  return layer;
}

/** @a body of a findings.show, likewise. */
export const readFindings = (body: unknown) =>
  object({
    document: DOCUMENT,
    findings: list(
      object({
        severity: one("error", "warning"),
        title: (v, where) => text(200)(v, where).trim() || wrong(where, "is empty"),
        detail: may(text(500)),
        at: may(at),
        items: may(list(text(100), 4)),
        sheet: SHEET,
      }),
      LIMITS.findings,
    ),
  })(body, "findings") as unknown as FindingsShow;
