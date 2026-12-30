// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The rows of the History list (app/src/collab/history-panel.ts groupVersions): an edit and the fill it left are one.

import { describe, expect, test } from "bun:test";
import type { VersionInfo } from "../../src/collab/protocol";
import { groupVersions } from "../../src/collab/history-panel";

const at = (seq: number, author: string, more: Partial<VersionInfo> = {}): VersionInfo => ({ seq, at: seq * 1000, author, clientId: author, ops: 1, summary: `edit ${seq}`, ...more });
const rows = (...versions: VersionInfo[]) => groupVersions(versions).map((r) => r.map((v) => v.seq));
const fill = { follows: true } as const;

describe("the rows of History", () => {
  test("one person's quick edits are a row", () => {
    expect(rows(at(4, "Alice"), at(3, "Bob"), at(2, "Alice"), at(1, "Alice"), at(0, "Test"))).toEqual([[4], [3], [2, 1], [0]]);
  });
  test("a fill goes with the edit before it, whoever that says it is by", () => {
    expect(rows(at(5, "Bob", fill), at(4, "Bob"), at(3, "Bob", fill), at(2, "Alice"), at(1, "Alice"))).toEqual([[5, 4], [3, 2, 1]]);
  });
  test("also with a history operation, or a version with a name, which stand alone", () => {
    const restored = at(3, "Alice", { source: { doc: "b", seq: 1, what: "Restore" } as unknown as VersionInfo["source"] });
    expect(rows(at(6, "Alice"), at(5, "Alice", { ...fill, name: "Rev A" }), at(4, "Alice"), restored, at(2, "Alice"))).toEqual([[6], [5, 4], [3], [2]]);
    expect(rows(at(4, "Alice", fill), restored)).toEqual([[4, 3]]);
  });
  test("until its edit is loaded, a fill is a row", () => {
    expect(rows(at(9, "Alice", fill))).toEqual([[9]]);
  });
});
