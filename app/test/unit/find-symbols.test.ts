// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from "bun:test";
import { FootprintUses, wildcard, type SymbolUses } from "../../src/library/find-symbols";

const symbol = (o: { filters?: string[]; field?: string; maps?: [string, string][] }): SymbolUses => ["S", 8, o.filters ?? [], o.field ?? "", false, o.maps ?? []];

test("a footprint filter is for the whole name, in either case", () => {
  expect(wildcard("SOIC*3.9x4.9mm*").test("soic-8_3.9x4.9mm_P1.27mm")).toBe(true);
  expect(wildcard("SOIC*3.9x4.9mm").test("SOIC-8_3.9x4.9mm_P1.27mm")).toBe(false);
  expect(wildcard("DIP?8").test("DIP-8")).toBe(true);
  expect(wildcard("DIP?8").test("DIP8")).toBe(false);
  // (Nothing else is special: "." is a point)
  expect(wildcard("R_0.5(1)+").test("R_0.5(1)+")).toBe(true);
  expect(wildcard("R_0.5").test("R_0x5")).toBe(false);
});

test("a filter with a colon is for the library's name too", () => {
  const here = new FootprintUses(["Package_SO", "Mine"], "SOIC-8");
  expect(here.of(symbol({ filters: ["Package*:SOIC*"] }))?.filter).toBe("Package*:SOIC*");
  expect(here.of(symbol({ filters: ["Other:SOIC*"] }))).toBeNull();
  expect(new FootprintUses([], "SOIC-8").of(symbol({ filters: ["*:SOIC*"] }))).toBeNull();
});

test("the Footprint field and pin maps name the footprint, by library where both have one", () => {
  const here = new FootprintUses(["Mine"], "SOIC-8");
  expect(here.of(symbol({ field: "mine:soic-8" }))?.field).toBe(true);
  expect(here.of(symbol({ field: "SOIC-8" }))?.field).toBe(true);
  expect(here.of(symbol({ field: "Other:SOIC-8" }))).toBeNull();
  expect(new FootprintUses([], "SOIC-8").of(symbol({ field: "Other:SOIC-8" }))?.field).toBe(true);
  expect(here.of(symbol({ maps: [["Wide", "Mine:SOIC-8"], ["Narrow", "Mine:SOIC-14"]] }))?.maps).toEqual(["Wide"]);
  expect(here.of(symbol({}))).toBeNull();
});
