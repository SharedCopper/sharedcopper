// SPDX-License-Identifier: AGPL-3.0-or-later
// The history of one item (server/src/item-history.ts), over a journal whose items' states are plain JSON objects.
import { expect, test } from "bun:test";
import type { ApplyOp } from "../../src/collab/protocol";
import { itemText, type ItemChange } from "../../../server/src/history";
import { ItemHistory } from "../../../server/src/item-history";
import type { JournalEntry } from "../../../server/src/journal";

type Item = Record<string, string>;
const state = (o: Item) => Buffer.from(`(symbol ${JSON.stringify(o)}`).toString("base64");
const read = (s: string) => JSON.parse(Buffer.from(s, "base64").toString().slice(8)) as Item;
const modify = (kiid: string, o: Item): ApplyOp => ({ kind: "modify", kiid, state: state(o) });

function history(groups: (ApplyOp[] | { ops: ApplyOp[]; source: JournalEntry["source"] })[], uploaded: Record<string, Item> = {}) {
  const list: JournalEntry[] = groups.map((g, i) => ({ seq: i + 1, gid: `g${i}`, clientId: "a", author: "Ana", baseSeq: i, at: i, ...(Array.isArray(g) ? { ops: g } : g) }));
  return new ItemHistory({
    doc: "sch:p",
    journal: { last: list.length, get: (s) => list[s - 1], range: (a, b) => list.slice(a, b) },
    names: () => [{ seq: 2, name: "Rev A", by: "Ana", at: 0 }],
    changes: (a, b) => {
      const [was, now] = [read(a), read(b)];
      return Object.keys({ ...was, ...now }).flatMap((name): ItemChange[] => (was[name] === now[name] ? [] : [{ name, before: was[name] ?? "", after: now[name] ?? "" }]));
    },
    uploaded: (k) => (uploaded[k] ? state(uploaded[k]) : null),
    label: (k) => k.toUpperCase(),
    exists: () => true,
  });
}
const lines = async (h: ItemHistory, kiids: string[], before?: number, limit = 50) => {
  const p = await h.page(kiids, before, limit);
  return { rows: p.versions.map((v) => `${v.seq} ${v.summary}`), next: p.next, uploaded: p.uploaded };
};

test("one item's versions, each against the one before that touched it", async () => {
  const h = history(
    [
      [modify("r1", { Value: "10k", "Position X": "2 mm" })],
      [modify("r2", { Value: "1u" })],
      [modify("r1", { Value: "22k", "Position X": "3 mm" }), modify("r2", { Value: "2u" })],
      [{ kind: "remove", kiid: "r1" }],
      [{ kind: "add", kiid: "r1", state: state({ Value: "22k" }) }],
      { ops: [modify("r1", { Value: "10k" })], source: { doc: "sch:p", seq: 2, what: "Restore" } },
      { ops: [modify("r1", { Value: "11k" })], source: { doc: "board:p", seq: 2, what: "Update Schematic from PCB" } },
    ],
    { r1: { Value: "10k", "Position X": "1 mm" }, r2: { Value: "0u" } },
  );
  expect(await lines(h, ["r1"])).toEqual({
    rows: [
      "7 Update Schematic from PCB. Value: 10k → 11k",
      "6 Restored version 2 (Rev A). Value: 22k → 10k",
      "5 Placed",
      "4 Deleted",
      "3 Moved; Value: 10k → 22k",
      "1 Moved",
    ],
    next: null,
    uploaded: true,
  });
  expect((await lines(h, ["r1", "r2"], 5)).rows).toEqual(["4 R1 · Deleted", "3 Edited 2 symbols", "2 R2 · Value: 0u → 1u", "1 R1 · Moved"]);
});

test("pages, and an item that came later", async () => {
  const h = history([[{ kind: "add", kiid: "r1", state: state({ Value: "0" }) }], ...[1, 2, 3, 4].map((n) => [modify("r1", { Value: `${n}` })])]);
  const first = await lines(h, ["r1"], undefined, 2);
  expect(first).toEqual({ rows: ["5 Value: 3 → 4", "4 Value: 2 → 3"], next: 4, uploaded: false });
  expect(await lines(h, ["r1"], first.next!, 5)).toEqual({ rows: ["3 Value: 1 → 2", "2 Value: 0 → 1", "1 Placed"], next: null, uploaded: false });
});

test("merged edits: each property from who set it last", async () => {
  // (Bo's copy hadn't Ana's new value yet: only the position in it counts)
  const h = history(
    [
      [modify("r1", { Value: "22k", X: "1" })],
      [{ kind: "props", kiid: "r1", state: state({ Value: "10k", X: "5" }), props: ["X"] }],
      [modify("r1", { Value: "33k", X: "5" })],
    ],
    { r1: { Value: "10k", X: "1" } },
  );
  expect((await lines(h, ["r1"])).rows).toEqual(["3 Value: 22k → 33k", "2 X: 1 → 5", "1 Value: 10k → 22k"]);
});

test("what an edit did to an item, in words", () => {
  const c = (name: string, before = "a", after = "b") => ({ name, before, after });
  expect(itemText("modify", "FootprintInstance", [c("Layer", "F.Cu", "B.Cu"), c("Orientation"), c("Position X")])).toBe("Flipped and moved");
  expect(itemText("modify", "footprint", [c("Orientation", "0°", "90°")])).toBe("Orientation: 0° → 90°");
  expect(itemText("modify", "symbol", [c("A"), c("B"), c("C"), c("D"), c("E")])).toBe("A: a → b; B: a → b; C: a → b; 2 more changes");
  expect(itemText("modify", "symbol", [c("Datasheet", "", `${"x".repeat(60)}`)])).toBe(`Datasheet: (empty) → ${"x".repeat(39)}…`);
  expect(itemText("modify", "symbol", [c("Locked", "true", "false"), c("Do not Populate", "false", "true")])).toBe("Unlocked; Do not Populate: on");
  expect(itemText("modify", "Zone", [])).toBe("Edited");
  expect(itemText("add", "Track", [])).toBe("Routed");
  expect(itemText("add", "Zone", [])).toBe("Drawn");
});
