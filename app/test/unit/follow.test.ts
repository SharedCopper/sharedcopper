// SPDX-License-Identifier: AGPL-3.0-or-later
// Whose view follow mode shows, and the way there (app/src/collab/follow.ts).
import { describe, expect, test } from "bun:test";
import { between, leaderOf, same, viewportFor } from "../../src/collab/follow";

describe("follow", () => {
  const who = (f: Record<string, string>) => (tab: string) => f[tab] ?? null;

  test("the one followed, or the one at the end of the row", () => {
    expect(leaderOf("bob", "me", who({}))).toBe("bob");
    expect(leaderOf("bob", "me", who({ bob: "cara", cara: "dan" }))).toBe("dan");
  });

  test("nobody, when it comes back to this page or goes around", () => {
    expect(leaderOf("bob", "me", who({ bob: "me", me: "bob" }))).toBeNull();
    expect(leaderOf("bob", "me", who({ bob: "cara", cara: "me" }))).toBeNull();
    expect(leaderOf("bob", "me", who({ bob: "cara", cara: "bob" }))).toBeNull();
  });

  test("all of a view is in the canvas, whichever is wider", () => {
    const view = { x: 5, y: 6, w: 1000, h: 500 };
    expect(viewportFor(view, 100, 100)).toEqual({ cx: 5, cy: 6, nmPerCssPixel: 10 });
    expect(viewportFor(view, 1000, 100)).toEqual({ cx: 5, cy: 6, nmPerCssPixel: 5 });
  });

  test("on the way the zoom changes by equal factors", () => {
    const a = { cx: 0, cy: 0, nmPerCssPixel: 1 };
    const b = { cx: 100, cy: -100, nmPerCssPixel: 16 };
    expect(between(a, b, 0.5)).toEqual({ cx: 50, cy: -50, nmPerCssPixel: 4 });
    expect(same(between(a, b, 1), b)).toBe(true);
    expect(same(a, b)).toBe(false);
  });
});
