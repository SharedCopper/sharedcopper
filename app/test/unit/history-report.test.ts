// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the History panel says about a plan and the DRC after it (app/src/collab/history-report.ts,
// B1b): the history's wording of each operation, the diff's colour lists, and which DRC markers are the
// operation's (by KIID, or inside a box it changed). Run: `bun test` in app/.

import { expect, test } from "bun:test";
import { conflictText, diffLists, netChangeText, opDrcReport, opErcReport, reportSummary, sourceText } from "../../src/collab/history-report";
import type { DrcMarker, ErcResult, HistoryPlan } from "../../src/collab/protocol";

const doc = "b1";
const names = (s: number) => (s === 12 ? "Rev A" : undefined);

test("sourceText names each history operation and the versions' names", () => {
  expect(sourceText({ doc, seq: 12, what: "Restore" }, names)).toBe("Restored version 12 (Rev A)");
  expect(sourceText({ doc, seq: 12, what: "Restore area" }, names)).toBe("Restored an area to version 12 (Rev A)");
  expect(sourceText({ doc, seq: 9, what: "Restore selection" })).toBe("Restored a selection to version 9");
  expect(sourceText({ doc, seq: 14, what: "Revert" })).toBe("Reverted changes from version 14");
  expect(sourceText({ doc, seq: 18, what: "Replay", seqs: [12, 15, 18] }, names)).toBe("Replayed changes from versions 12 (Rev A), 15, and 18");
  expect(sourceText({ doc, seq: 15, what: "Replay", seqs: [15] })).toBe("Replayed changes from version 15");
  expect(sourceText({ doc: "sch:p", seq: 3, what: "Merge from Amp (rev B)" })).toBe("Merged changes from Amp (rev B)");
  expect(sourceText({ doc: "sch:p", seq: 3, what: "Update PCB from Schematic" })).toBeUndefined();
});

const plan = (p: Partial<HistoryPlan>): HistoryPlan => ({
  id: "p",
  mode: "restore",
  doc,
  seq: 30,
  target: 12,
  ops: [],
  diff: [],
  counts: { added: 0, removed: 0, changed: 0 },
  conflicts: [],
  netChanges: [],
  bbox: null,
  ms: 1,
  ...p,
});

test("diffLists: each change in its colour; skipped conflicts magenta, taken ones not", () => {
  const p = plan({
    diff: [
      { kiid: "a", change: "added", type: "PCB_TRACK", label: "Track" },
      { kiid: "r", change: "removed", type: "PCB_VIA", label: "Via" },
      { kiid: "c", change: "changed", type: "FOOTPRINT", label: "R1" },
    ],
    conflicts: [
      { kiid: "k", type: "FOOTPRINT", label: "R2", reason: "changed", by: null, taken: false },
      { kiid: "c", type: "FOOTPRINT", label: "R1", reason: "between", by: null, taken: true },
    ],
  });
  expect(diffLists(p)).toEqual({ added: ["a"], removed: ["r"], changed: ["c"], conflict: ["k"] });
});

test("conflictText says who changed it and when", () => {
  const c = { kiid: "k", type: "FOOTPRINT", label: "R2", reason: "changed" as const, by: { seq: 21, at: 0, author: "Alice", summary: "Moved 1 footprint" }, taken: false };
  expect(conflictText(c, () => "2:41 PM PST")).toBe("Changed later in version 21 by Alice, 2:41 PM PST");
  expect(conflictText({ ...c, reason: "between" }, () => "2:41 PM PST")).toBe("Also changed in unselected version 21 by Alice, 2:41 PM PST");
  expect(conflictText({ ...c, reason: "deleted", by: null }, () => "")).toBe("Deleted later");
  expect(conflictText(c, () => "2:41 PM PST", true)).toBe("Also changed here in version 21 by Alice, 2:41 PM PST");
  expect(conflictText({ ...c, reason: "deleted" }, () => "2:41 PM PST", true)).toBe("Deleted here in version 21 by Alice, 2:41 PM PST");
  expect(netChangeText({ kiid: "t", label: "Track · GND", expected: "GND", got: "VCC", from: 12 })).toBe("Track · GND: GND in version 12 → VCC");
  expect(netChangeText({ kiid: "t", label: "Track · GND", expected: "GND", got: "VCC" })).toBe("Track · GND: GND on live → VCC");
});

test("opDrcReport keeps the markers of items the plan changed or inside what it changed", () => {
  const mm = 1_000_000;
  const p = plan({
    diff: [
      // a restored track from (10, 10) to (20, 10) mm
      { kiid: "t1", change: "added", type: "PCB_TRACK", label: "Track · GND", after: [10 * mm, 10 * mm, 10 * mm, 0.25 * mm] },
      // a deleted track, where it was
      { kiid: "t2", change: "removed", type: "PCB_TRACK", label: "Track · VCC", before: [50 * mm, 50 * mm, 5 * mm, 5 * mm] },
    ],
    netChanges: [{ kiid: "t1", label: "Track · GND", expected: "GND", got: "VCC" }],
  });
  const m = (type: string, x: number, y: number, items: string[] = []): DrcMarker => ({ type, severity: "error", description: type, x: x * mm, y: y * mm, items });
  const r = opDrcReport(
    {
      seq: 31,
      violations: 3,
      unconnected: 2,
      markers: [m("track_dangling", 20, 10.1, ["t1"]), m("clearance", 15, 10.05), m("clearance", 100, 100), m("lib_footprint_issues", 15, 10.1)],
      unconnectedItems: [m("unconnected_items", 50, 50, ["pad1", "pad2"]), m("unconnected_items", 200, 200, ["pad3", "pad4"])],
      ms: 1,
    },
    p,
  );
  expect(r.dangling.map((x) => x.type)).toEqual(["track_dangling"]);
  expect(r.other.map((x) => x.x)).toEqual([15 * mm]);
  expect(r.unconnected.map((x) => x.items)).toEqual([["pad1", "pad2"]]);
  expect(reportSummary(r)).toBe("1 dangling track, 1 unconnected item, and 1 other violation in changed items (version 31).");
  expect(reportSummary({ ...r, dangling: [], unconnected: [], other: [] })).toBe("No DRC violations in changed items (version 31).");
  expect(r.netChanges.length).toBe(1);
});

test("opErcReport keeps what involves a changed item, or is where one is on the same sheet", () => {
  const mm = 1_000_000;
  const p = plan({
    diff: [
      { kiid: "u1", change: "changed", type: "SCH_SYMBOL", label: "U1", sheet: "root.kicad_sch", before: [0, 0, 10 * mm, 10 * mm], after: [100 * mm, 0, 10 * mm, 10 * mm] },
      { kiid: "w1", change: "removed", type: "SCH_LINE", label: "Wire", sheet: "amp.kicad_sch", before: [200 * mm, 0, 50 * mm, 1 * mm] },
    ],
  });
  const v = (code: string, sheet: string, x: number, items: string[] = [], excluded = false) =>
    ({ code, severity: "error", description: code, x: x * mm, y: 0, sheet, excluded, items: items.map((kiid) => ({ kiid })) }) as unknown as ErcResult["violations"][number];
  const files: Record<string, string> = { "/r": "root.kicad_sch", "/r/a": "amp.kicad_sch", "/r/b": "amp.kicad_sch" };
  const erc = {
    seq: 31,
    errors: 6,
    warnings: 0,
    excluded: 1,
    ms: 1,
    violations: [
      v("pin_not_connected", "/r", 5000, ["u1"]),
      v("wire_dangling", "/r/b", 220),
      v("label_dangling", "/r", 220),
      v("endpoint_off_grid", "/r", 105, [], true),
      v("lib_symbol_mismatch", "/r", 105, ["u1"]),
    ],
  } as ErcResult;
  const r = opErcReport(erc, p, (path) => files[path]);
  expect(r.other.map((m) => [m.type, m.sheet])).toEqual([
    ["pin_not_connected", "/r"],
    ["wire_dangling", "/r/b"],
  ]);
  expect(reportSummary(r)).toBe("2 violations in changed items (version 31).");
  expect(reportSummary({ ...r, other: [] })).toBe("No ERC violations in changed items (version 31).");
});
