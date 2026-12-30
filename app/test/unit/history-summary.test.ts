// SPDX-License-Identifier: AGPL-3.0-or-later
// How the history names an edit (server/src/history.ts), and what only follows from one (server/src/derived.ts).
import { describe, expect, test } from "bun:test";
import { followsFrom } from "../../../server/src/derived";
import { summarize } from "../../../server/src/history";

const varint = (n: number): number[] => (n < 128 ? [n] : [(n & 0x7f) | 0x80, ...varint(n >>> 7)]);
const bytes = (no: number, b: number[]) => [...varint(no * 8 + 2), ...varint(b.length), ...b];
const text = (s: string) => [...new TextEncoder().encode(s)];
const any = (type: string, body: number[]) => Buffer.from([...bytes(1, text(`type.googleapis.com/kiapi.board.types.${type}`)), ...bytes(2, body)]).toString("base64");
/** A zone: its outline and name, its fill (a long one, whose length takes two bytes), and whether it's a teardrop. */
const zone = (o: { outline?: number; fill?: number; teardrop?: boolean }) =>
  any("Zone", [...bytes(1, text("k")), 16, o.teardrop ? 4 : 1, ...bytes(4, [o.outline ?? 1]), ...(o.fill ? [72, 1, ...bytes(10, Array(300).fill(o.fill))] : [])]);

describe("what follows from an edit", () => {
  test("a zone's fill, not its outline", () => {
    expect(followsFrom(zone({ fill: 1 }), zone({ fill: 2 }))).toBe("fill");
    expect(followsFrom(zone({}), zone({ fill: 2 }))).toBe("fill");
    expect(followsFrom(zone({ outline: 1, fill: 1 }), zone({ outline: 2, fill: 2 }))).toBeUndefined();
    expect(followsFrom(undefined, zone({ fill: 1 }))).toBeUndefined();
  });

  test("teardrops, made or taken away", () => {
    expect(followsFrom(undefined, zone({ teardrop: true }))).toBe("teardrop");
    expect(followsFrom(zone({ teardrop: true }), undefined)).toBe("teardrop");
  });

  test("nothing else", () => {
    expect(followsFrom(any("Track", [16, 4]), any("Track", [16, 4]))).toBeUndefined();
    expect(followsFrom(Buffer.from("(symbol)").toString("base64"), undefined)).toBeUndefined();
    expect(followsFrom(undefined, undefined)).toBeUndefined();
  });
});

describe("an edit's name", () => {
  const part = { kind: "modify", type: "FOOTPRINT", props: ["Value"], before: any("FootprintInstance", [1]), after: any("FootprintInstance", [2]) };
  const refill = { kind: "modify", type: "ZONE", props: [], before: zone({ fill: 1 }), after: zone({ fill: 2 }) };
  const drop = { kind: "add", type: "ZONE", after: zone({ teardrop: true }) };

  test("is what the person did", () => {
    expect(summarize([part, refill, refill, drop, drop])).toBe("Edited 1 footprint");
    expect(summarize([{ ...part, props: ["Position X"] }, refill])).toBe("Moved 1 footprint");
    expect(summarize([{ kind: "modify", type: "ZONE", before: zone({ outline: 1 }), after: zone({ outline: 2 }) }, refill])).toBe("Edited 1 zone");
  });

  test("is the fill when that's all of it", () => {
    expect(summarize([refill, refill])).toBe("Filled 2 zones");
  });
});
