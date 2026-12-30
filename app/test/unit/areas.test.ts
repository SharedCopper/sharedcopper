// SPDX-License-Identifier: AGPL-3.0-or-later
// Whose area, or whose move, a change gets in the way of (app/src/collab/areas.ts).
import { describe, expect, test } from "bun:test";
import { boxOf, keeperOf, type Target } from "../../src/collab/areas";
import type { CapturedOp, PresenceState } from "../../src/collab/protocol";

const bob = (presence: PresenceState, userId?: string) => ({ clientId: "b", name: "Bob", userId, presence });
const at = (id: string, x: number, y: number, ...of: string[]): Target => ({ ids: [id, ...of], box: [x - 5, y - 5, 10, 10] });
const op = (kind: CapturedOp["kind"], kiid: string): CapturedOp => ({ kind, kiid, type: "FOOTPRINT" });
const asked = { allows: () => false, mine: () => false };
const area = bob({ area: { box: [0, 0, 100, 100] } });

describe("areas", () => {
  test("a box from any two corners", () => {
    expect(boxOf({ x: 10, y: 2 }, { x: 4, y: 8.4 })).toEqual([4, 2, 6, 6]);
  });

  test("a drag of what's in it, by its middle", () => {
    expect(keeperOf([area], [at("a", 50, 50)], null, asked)?.what).toBe("area");
    expect(keeperOf([area], [at("a", 99, 99)], null, asked)?.what).toBe("area");
    expect(keeperOf([area], [at("a", 104, 50)], null, asked)).toBeNull();
    expect(keeperOf([area], [at("a", 200, 50), at("b", 50, 50)], null, asked)?.name).toBe("Bob");
  });

  test("a change counts when it changes or removes one of them", () => {
    const targets = [at("pad", 50, 50, "part")];
    expect(keeperOf([area], targets, [op("modify", "part")], asked)).not.toBeNull();
    expect(keeperOf([area], targets, [op("remove", "pad")], asked)).not.toBeNull();
    expect(keeperOf([area], targets, [op("add", "new")], asked)).toBeNull();
    expect(keeperOf([area], targets, [op("modify", "zone")], asked)).toBeNull();
    expect(keeperOf([area], targets, [op("modify", "symbol")], { ...asked, loose: true })).not.toBeNull();
  });

  test("not on another sheet, nor in this user's own, nor once they were let in", () => {
    const sheet = bob({ area: { sheet: "/1", box: [0, 0, 100, 100] } });
    expect(keeperOf([sheet], [at("a", 50, 50)], null, { ...asked, sheet: "/2" })).toBeNull();
    const key = keeperOf([sheet], [at("a", 50, 50)], null, { ...asked, sheet: "/1" })!.key;
    expect(keeperOf([sheet], [at("a", 50, 50)], null, { ...asked, sheet: "/1", allows: (k) => k === key })).toBeNull();
    const moved = bob({ area: { sheet: "/1", box: [0, 0, 90, 90] } });
    expect(keeperOf([moved], [at("a", 50, 50)], null, { ...asked, sheet: "/1", allows: (k) => k === key })).not.toBeNull();
    expect(keeperOf([bob(area.presence, "me")], [at("a", 50, 50)], null, { ...asked, mine: (p) => p.userId === "me" })).toBeNull();
  });

  test("what somebody is moving, wherever it is", () => {
    const moving = bob({ drag: { kiids: ["part"], bbox: [0, 0, 1, 1], dx: 0, dy: 0 } });
    expect(keeperOf([moving], [at("pad", 500, 500, "part")], null, asked)?.what).toBe("drag");
    expect(keeperOf([moving], [at("other", 500, 500)], null, asked)).toBeNull();
  });
});
