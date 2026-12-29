// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A drawing sheet's points: mm from one of the corners of the page inside its margins, inwards (KiCad's POINT_COORD,
// DS_DATA_ITEM::GetStartPos()), so that a border and a title block stay where they belong on every paper. No imports but
// types: the unit tests load this file as it is.

import type { SheetCorner, SheetDrawnItem, SheetItemPatch, SheetItemState, SheetPoint, SheetSetup } from "../protocol";

export interface Point {
  x: number;
  y: number;
}

export type Box = [x: number, y: number, w: number, h: number];

export interface PageSize {
  width: number;
  height: number;
}

export const CORNERS: [SheetCorner, string][] = [
  ["lt", "Top left"],
  ["rt", "Top right"],
  ["lb", "Bottom left"],
  ["rb", "Bottom right"],
];

/** Lengths go into the file with this many decimals. */
export const round = (mm: number) => +mm.toFixed(4) || 0;

/** The page inside its margins. */
export function inside(page: PageSize, setup: SheetSetup): Box {
  return [setup.left, setup.top, page.width - setup.left - setup.right, page.height - setup.top - setup.bottom];
}

/** Where on the page a corner's point is. */
export function placeOf({ x, y, corner }: SheetPoint, [left, top, w, h]: Box): Point {
  return { x: corner[0] === "l" ? left + x : left + w - x, y: corner[1] === "t" ? top + y : top + h - y };
}

/** The point at a place on the page, measured from @a corner. */
export function pointAt({ x, y }: Point, corner: SheetCorner, [left, top, w, h]: Box): SheetPoint {
  return { x: round(corner[0] === "l" ? x - left : left + w - x), y: round(corner[1] === "t" ? y - top : top + h - y), corner };
}

/** @a at on the grid of @a corner: its distances from there are whole steps. */
export function snapped(at: Point, corner: SheetCorner, frame: Box, step: number): Point {
  if (!step) return at;
  const p = pointAt(at, corner, frame);
  return placeOf({ x: Math.round(p.x / step) * step, y: Math.round(p.y / step) * step, corner }, frame);
}

/** What changes when an item moves by (@a dx, @a dy) on the page. */
export function movedBy(state: SheetItemState, dx: number, dy: number): SheetItemPatch {
  const by = ({ x, y, corner }: SheetPoint) => ({ x: round(corner[0] === "l" ? x + dx : x - dx), y: round(corner[1] === "t" ? y + dy : y - dy) });
  return { start: by(state.start), ...(state.end ? { end: by(state.end) } : {}) };
}

/**
 * The corners something drawn from @a a to @a b keeps to: the one it's nearest to; or when it reaches from side to side,
 * one on each side, so that it stretches with the paper.
 */
export function cornersFor(a: Point, b: Point, [left, top, w, h]: Box): [SheetCorner, SheetCorner] {
  const axis = (from: number, to: number, start: number, size: number): [boolean, boolean] => {
    const [lo, hi] = [Math.min(from, to) - start, start + size - Math.max(from, to)];
    const near = size * 0.15;
    if (Math.abs(to - from) > size / 2 && lo < near && hi < near) return [from > to, to > from];
    return [hi < lo, hi < lo];
  };
  const [ax, bx] = axis(a.x, b.x, left, w);
  const [ay, by] = axis(a.y, b.y, top, h);
  const corner = (right: boolean, bottom: boolean) => `${right ? "r" : "l"}${bottom ? "b" : "t"}` as SheetCorner;
  return [corner(ax, ay), corner(bx, by)];
}

export const boxAround = (boxes: Box[]): Box | null => {
  if (!boxes.length) return null;
  const x = Math.min(...boxes.map((b) => b[0]));
  const y = Math.min(...boxes.map((b) => b[1]));
  return [x, y, Math.max(...boxes.map((b) => b[0] + b[2])) - x, Math.max(...boxes.map((b) => b[1] + b[3])) - y];
};

/** The box between two points. */
export const boxOf = (a: Point, b: Point): Box => [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y)];

function toSegment(p: Point, a: Point, b: Point) {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** The line's or rectangle's two points on the page, in its copy at (@a at). */
export function ends(state: SheetItemState, at: Point, frame: Box): [Point, Point] {
  const a = placeOf(state.start, frame);
  const b = placeOf(state.end!, frame);
  return [at, { x: at.x + b.x - a.x, y: at.y + b.y - a.y }];
}

/** Which of an item's repeats @a p is on (within @a slack mm), or null. A rectangle is its border, as in KiCad. */
export function hit(item: SheetDrawnItem, p: Point, frame: Box, slack: number): number | null {
  for (const { n, x, y, box: [bx, by, w, h] } of item.copies) {
    if (p.x < bx - slack || p.y < by - slack || p.x > bx + w + slack || p.y > by + h + slack) continue;
    const { type } = item.state;
    if (type !== "line" && type !== "rect") return n;
    const [a, b] = ends(item.state, { x, y }, frame);
    const reach = slack + (item.copies[0].paths[0]?.width ?? 0) / 2;
    if (type === "line" ? toSegment(p, a, b) <= reach : [[a, { x: b.x, y: a.y }], [{ x: b.x, y: a.y }, b], [b, { x: a.x, y: b.y }], [{ x: a.x, y: b.y }, a]].some(([q, r]) => toSegment(p, q, r) <= reach)) return n;
  }
  return null;
}

/** Whether a selection box takes the item: all of it, or (@a touching) any of it. */
export function boxed(item: SheetDrawnItem, box: Box, touching: boolean, frame: Box): boolean {
  const [x, y, w, h] = box;
  return item.copies.some(({ x: cx, y: cy, box: [bx, by, bw, bh] }) => {
    const whole = bx >= x && by >= y && bx + bw <= x + w && by + bh <= y + h;
    if (whole || !touching) return whole;
    if (bx > x + w || by > y + h || bx + bw < x || by + bh < y) return false;
    // (Inside a rectangle isn't on it, and beside a slanted line)
    if (item.state.type === "rect") return !(bx < x && by < y && bx + bw > x + w && by + bh > y + h);
    if (item.state.type !== "line") return true;
    const [a, b] = ends(item.state, { x: cx, y: cy }, frame);
    return crosses(a, b, box);
  });
}

/** Whether the line from @a a to @a b goes through the box (Liang and Barsky). */
function crosses(a: Point, b: Point, [x, y, w, h]: Box) {
  let [from, to] = [0, 1];
  for (const [d, near, far] of [
    [b.x - a.x, x - a.x, x + w - a.x],
    [b.y - a.y, y - a.y, y + h - a.y],
  ]) {
    if (!d) {
      if (near > 0 || far < 0) return false;
      continue;
    }
    const [t0, t1] = d > 0 ? [near / d, far / d] : [far / d, near / d];
    from = Math.max(from, t0);
    to = Math.min(to, t1);
  }
  return from <= to;
}

const short = (text: string) => (text.length > 60 ? `${text.slice(0, 59)}…` : text);
const mm = (v: number) => String(+v.toFixed(2));

/** An item in the list: what it is, and what tells it apart. */
export function describe({ type, text, name, start, end }: SheetItemState): { what: string; detail: string } {
  if (type === "text") return { what: short(text!.replace(/\s+/g, " ").trim()) || "Empty text", detail: name };
  const at = `${mm(start.x)}, ${mm(start.y)}`;
  const what = { line: "Line", rect: "Rectangle", polygon: "Shape", bitmap: "Image" }[type];
  return { what, detail: name || (end ? `${at} to ${mm(end.x)}, ${mm(end.y)}` : at) };
}
