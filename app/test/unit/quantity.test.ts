// SPDX-License-Identifier: AGPL-3.0-or-later
// Numbers with units, as a person types and reads them in a plugin's panel (app/src/plugins/quantity.ts).
import { describe, expect, test } from "bun:test";
import { parseQuantity, show, significant } from "../../src/plugins/quantity";

const LENGTH = [
  { label: "mm", scale: 1e-3 },
  { label: "\u00b5m", scale: 1e-6 },
  { label: "mil", scale: 2.54e-5 },
  { label: "in", scale: 0.0254 },
];
const OHMS = [
  { label: "\u03a9", scale: 1 },
  { label: "k\u03a9", scale: 1e3 },
  { label: "M\u03a9", scale: 1e6 },
  { label: "m\u03a9", scale: 1e-3 },
];
const near = (text: string, units: typeof LENGTH, unit: string | undefined, want: number) => expect(parseQuantity(text, units, unit)! / want).toBeCloseTo(1, 12);

describe("typed", () => {
  test("in the unit that is shown, or in the one that is typed", () => {
    near("0.2", LENGTH, "mm", 2e-4);
    near("0.2", LENGTH, undefined, 2e-4);
    near("10", LENGTH, "mil", 2.54e-4);
    near("10 mil", LENGTH, "mm", 2.54e-4);
    near("10mils", LENGTH, "mm", 2.54e-4);
    near('0.5"', LENGTH, "mm", 0.0127);
    near("35um", LENGTH, "mm", 3.5e-5);
    near("35 \u03bcm", LENGTH, "mm", 3.5e-5);
  });
  test("resistors as they are written", () => {
    near("4k7", OHMS, "k\u03a9", 4700);
    near("2M2", OHMS, "\u03a9", 2.2e6);
    near("1R5", OHMS, "k\u03a9", 1.5);
    near("10k", OHMS, "k\u03a9", 10000);
    near("10 kohm", OHMS, "\u03a9", 10000);
    near("3 M\u03a9", OHMS, "\u03a9", 3e6);
    near("3 m\u03a9", OHMS, "\u03a9", 3e-3);
    near("10 \u2126", OHMS, "k\u03a9", 10);
  });
  test("a decimal comma, signs, and powers of ten", () => {
    near("0,25", LENGTH, "mm", 2.5e-4);
    near(".5", LENGTH, "mm", 5e-4);
    near("1.72e-8", [], undefined, 1.72e-8);
    near("-40", [{ label: "\u00b0C", scale: 1 }], "\u00b0C", -40);
    expect(parseQuantity("0", LENGTH)).toBe(0);
  });
  test("what isn't a number", () => {
    for (const t of ["", "mm", "abc", "1 2", "1.2.3", "5 V", "1e999", "constructor", "3 constructor", "0x10"]) expect(parseQuantity(t, LENGTH, "mm")).toBeUndefined();
  });
});

describe("read", () => {
  test("no more digits than are asked for, and no zeros at the end", () => {
    expect(significant(0.277286745, 5)).toBe("0.27729");
    expect(significant(0.1 + 0.2, 10)).toBe("0.3");
    expect(significant(1500, 2)).toBe("1500");
    expect(significant(0, 4)).toBe("0");
    expect(significant(1.72e-8, 10)).toBe("1.72e-8");
    expect(significant(5e20, 10)).toBe("5e20");
  });
  test("with the prefix that suits it", () => {
    expect(show(0.0021, "V", true)).toEqual({ number: "2.1", unit: "mV" });
    expect(show(999.96, "\u03a9", true)).toEqual({ number: "1", unit: "k\u03a9" });
    expect(show(-4.7e-12, "F", true)).toEqual({ number: "-4.7", unit: "pF" });
    expect(show(0, "V", true)).toEqual({ number: "0", unit: "V" });
    expect(show(0.0021, "V")).toEqual({ number: "0.0021", unit: "V" });
  });
});
