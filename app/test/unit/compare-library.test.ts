// SPDX-License-Identifier: AGPL-3.0-or-later
// Compare with Library's lines (src/collab/compare-library.ts): KiCad's, with both sides named.
import { expect, test } from "bun:test";
import { readable } from "../../src/collab/compare-library";

test("both sides of a difference are named", () => {
  expect(readable("Field 'Value' differs: 15nF; C.")).toBe("Value: 15nF (library: C)");
  expect(readable("Field 'Footprint' differs: Resistor_SMD:R_0603; .")).toBe("Footprint: Resistor_SMD:R_0603 (library: empty)");
  expect(readable("Graphic item differs: Polyline, 2 points; Polyline, 2 points.")).toBe("Graphic item differs: Polyline, 2 points");
  expect(readable("Pin 3 differs: Input pin 3; Output pin 3")).toBe("Pin 3 differs: Input pin 3 (library: Output pin 3)");
});

test("the others stay as they are", () => {
  for (const text of ["Pin maps differ.", "Pad 1 position differs.", "Field 'Value' positions differ."]) expect(readable(text)).toBe(text);
});
