// SPDX-License-Identifier: AGPL-3.0-or-later
// The drawing sheet editor's points and hits (src/sheet/geometry.ts): what is measured from a corner stays there.

import { expect, test } from "bun:test";
import type { SheetCorner, SheetDrawnItem, SheetItemState } from "../../src/protocol";
import { boxed, cornersFor, describe as says, ends, hit, inside, movedBy, placeOf, pointAt, snapped, type Box } from "../../src/sheet/geometry";

const setup = { left: 10, right: 20, top: 5, bottom: 15, lineWidth: 0.15, textWidth: 1.5, textHeight: 1.5, textThickness: 0.15 };
const frame = inside({ width: 300, height: 200 }, setup);
const corners: SheetCorner[] = ["lt", "rt", "lb", "rb"];

/** An item as the core draws it, with a copy at each of @a at. */
const item = (state: Partial<SheetItemState>, at: { x: number; y: number }[], w: number, h: number, width = 0.2) =>
  ({
    kiid: "a",
    shown: true,
    state: { name: "", ...state },
    copies: at.map(({ x, y }, n) => ({ n, x, y, box: [x, y, w, h], paths: [{ d: "", width }] })),
  }) as unknown as SheetDrawnItem;

test("a point is measured inwards from its corner", () => {
  expect(frame).toEqual([10, 5, 270, 180]);
  expect(placeOf({ x: 0, y: 0, corner: "rb" }, frame)).toEqual({ x: 280, y: 185 });
  expect(placeOf({ x: 100, y: 10, corner: "rt" }, frame)).toEqual({ x: 180, y: 15 });
  for (const corner of corners) expect(placeOf(pointAt({ x: 33.5, y: 44.25 }, corner, frame), frame)).toEqual({ x: 33.5, y: 44.25 });
});

test("the grid starts at the corner", () => {
  // (269.9 wide: the right corners' grid isn't the left ones')
  const odd: Box = [10, 5, 269.9, 180];
  expect(snapped({ x: 33.3, y: 44.4 }, "lt", odd, 1)).toEqual({ x: 33, y: 44 });
  const right = snapped({ x: 33.3, y: 44.4 }, "rt", odd, 1);
  expect(right.x).toBeCloseTo(32.9, 6);
  expect(pointAt(right, "rt", odd)).toEqual({ x: 247, y: 39, corner: "rt" });
  expect(snapped({ x: 33.3, y: 44.4 }, "lt", odd, 0)).toEqual({ x: 33.3, y: 44.4 });
});

test("a move goes the same way whichever corner it's measured from", () => {
  const state = { type: "line", start: { x: 1, y: 2, corner: "lt" }, end: { x: 3, y: 4, corner: "rb" } } as SheetItemState;
  expect(movedBy(state, 5, -1)).toEqual({ start: { x: 6, y: 1 }, end: { x: -2, y: 5 } });
  expect(movedBy({ ...state, end: undefined }, 5, -1)).toEqual({ start: { x: 6, y: 1 } });
});

test("something drawn keeps to the corner it's near, or to both sides it reaches", () => {
  expect(cornersFor({ x: 20, y: 10 }, { x: 40, y: 20 }, frame)).toEqual(["lt", "lt"]);
  expect(cornersFor({ x: 250, y: 170 }, { x: 270, y: 180 }, frame)).toEqual(["rb", "rb"]);
  // The border, drawn from either end
  expect(cornersFor({ x: 10, y: 5 }, { x: 280, y: 185 }, frame)).toEqual(["lt", "rb"]);
  expect(cornersFor({ x: 280, y: 185 }, { x: 10, y: 5 }, frame)).toEqual(["rb", "lt"]);
  // A line across the bottom
  expect(cornersFor({ x: 10, y: 180 }, { x: 280, y: 180 }, frame)).toEqual(["lb", "rb"]);
});

test("the pointer is on a rectangle's border, on any of its copies, and not inside it", () => {
  const rect = item({ type: "rect", start: { x: 10, y: 10, corner: "lt" }, end: { x: 30, y: 20, corner: "lt" } }, [{ x: 20, y: 15 }, { x: 60, y: 15 }], 20, 10);
  expect(ends(rect.state, { x: 60, y: 15 }, frame)).toEqual([{ x: 60, y: 15 }, { x: 80, y: 25 }]);
  expect(hit(rect, { x: 20.2, y: 20 }, frame, 0.5)).toBe(0);
  expect(hit(rect, { x: 80, y: 20 }, frame, 0.5)).toBe(1);
  expect(hit(rect, { x: 30, y: 20 }, frame, 0.5)).toBeNull();
  const line = item({ type: "line", start: { x: 0, y: 0, corner: "lt" }, end: { x: 20, y: 20, corner: "lt" } }, [{ x: 10, y: 5 }], 20, 20);
  expect(hit(line, { x: 20, y: 15 }, frame, 0.5)).toBe(0);
  expect(hit(line, { x: 28, y: 7 }, frame, 0.5)).toBeNull();
  // A text is all of its box
  expect(hit(item({ type: "text", text: "Rev", start: { x: 0, y: 0, corner: "lt" } }, [{ x: 10, y: 5 }], 20, 4), { x: 20, y: 7 }, frame, 0)).toBe(0);
});

test("a selection box takes what is in it, or what it touches", () => {
  const line = item({ type: "line", start: { x: 0, y: 0, corner: "lt" }, end: { x: 20, y: 20, corner: "lt" } }, [{ x: 10, y: 5 }], 20, 20);
  expect(boxed(line, [0, 0, 40, 40], false, frame)).toBe(true);
  expect(boxed(line, [0, 0, 20, 40], false, frame)).toBe(false);
  expect(boxed(line, [0, 0, 20, 40], true, frame)).toBe(true);
  // (In its box, but beside the line)
  expect(boxed(line, [25, 6, 4, 4], true, frame)).toBe(false);
  const rect = item({ type: "rect", start: { x: 0, y: 0, corner: "lt" }, end: { x: 20, y: 20, corner: "lt" } }, [{ x: 10, y: 5 }], 20, 20);
  expect(boxed(rect, [15, 10, 5, 5], true, frame)).toBe(false);
  expect(boxed(rect, [15, 10, 30, 5], true, frame)).toBe(true);
});

test("the list says what an item is", () => {
  const start = { x: 1, y: 2.345, corner: "lt" as const };
  expect(says({ type: "text", text: "Rev\n${REVISION}", name: "rev", start } as SheetItemState)).toEqual({ what: "Rev ${REVISION}", detail: "rev" });
  expect(says({ type: "text", text: " ", name: "", start } as SheetItemState).what).toBe("Empty text");
  expect(says({ type: "line", name: "", start, end: { x: 3, y: 4, corner: "lt" } } as SheetItemState)).toEqual({ what: "Line", detail: "1, 2.35 to 3, 4" });
});
