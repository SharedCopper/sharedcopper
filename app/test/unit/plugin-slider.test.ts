// SPDX-License-Identifier: AGPL-3.0-or-later
// A plugin's slider (app/src/plugins/slide-scale.ts), and what the simulator turns with it (plugins/simulator/src/tuning.ts).
import { describe, expect, test } from "bun:test";
import { keyed, placeOf, valueAt } from "../../src/plugins/slide-scale";
import { readPanel } from "../../src/plugins/view";
import { around, commands, follow, left, steps, tuned, written } from "../../../plugins/simulator/src/tuning";

const resistor = (value: number) => ({ param: "r", label: "Resistance", unit: "Ω", value, command: "alter @r1=" });
const source = (value: number) => ({ param: "dc", label: "DC value", unit: "V", value, command: "alter @v1=" });

describe("a slider", () => {
  const log = { from: 500, to: 2000, log: true };
  test("its values are where they belong, and back", () => {
    expect(placeOf(log, 1000)).toBeCloseTo(0.5);
    expect(placeOf(log, 1)).toBe(0);
    expect(placeOf(log, -1)).toBe(0);
    expect(placeOf({ from: -1, to: 1 }, 0)).toBe(0.5);
    for (const at of [0, 0.123, 0.5, 0.77, 1]) expect(Math.abs(placeOf(log, valueAt(log, at)) - at)).toBeLessThan(0.005);
  });
  test("values that a person would type", () => {
    expect(valueAt(log, 0.5)).toBe(1000);
    expect(valueAt(log, 0.31)).toBe(768);
    expect(valueAt({ from: 0, to: 10 }, 0.3333)).toBe(3.33);
    expect(valueAt({ from: -1, to: 1 }, 0.5004)).toBe(0);
    expect(valueAt({ from: 5e-10, to: 2e-9, log: true }, 0.5)).toBe(1e-9);
  });
  test("steps", () => {
    const v = { ...log, steps: [470, 510, 1000, 1100, 2000, 2200], value: 1000 };
    expect(valueAt(v, 0)).toBe(510);
    expect(valueAt(v, 0.53)).toBe(1000);
    expect(keyed(v, "ArrowRight")).toBe(1100);
    expect(keyed({ ...v, value: 1050 }, "ArrowLeft")).toBe(1000);
    expect(keyed({ ...v, value: 2000 }, "ArrowUp")).toBe(2000);
    expect(keyed(v, "PageUp")).toBe(2000);
    expect(keyed(v, "Home")).toBe(510);
    expect(keyed(v, "a")).toBeNull();
  });
  test("every key moves it, until the end", () => {
    let value = 0;
    for (let i = 0; i < 300 && value < 10; i++) {
      const next = keyed({ from: 0, to: 10, value }, "ArrowRight")!;
      expect(next).toBeGreaterThan(value);
      value = next;
    }
    expect(value).toBe(10);
    expect(keyed({ from: 0, to: 10, value }, "ArrowRight")).toBe(10);
  });
  test("comes through a panel", () => {
    const slider = { type: "slider", id: "a", label: "R1", value: 1, from: 0, to: 2, steps: [1, 2], unit: "Ω", mark: 1 };
    expect(readPanel({ panel: "p", title: "P", seen: 0, items: [slider] }).items as unknown).toEqual([slider]);
    expect(() => readPanel({ panel: "p", title: "P", seen: 0, items: [{ ...slider, to: "2" }] })).toThrow(/to must be a number/);
  });
});

describe("turned values", () => {
  test("a part's track", () => {
    expect(around(resistor(1000), 1000)).toEqual({ from: 500, to: 2000, log: true });
    expect(around(source(5), 5)).toEqual({ from: 0, to: 10, log: false });
    expect(around(source(-12), -12)).toEqual({ from: -24, to: 0, log: false });
    expect(around(source(0), 0)).toEqual({ from: -1, to: 1, log: false });
    expect(around({ ...resistor(0.5), unit: "", range: [0, 1] }, 0.5)).toEqual({ from: 0, to: 1, log: false });
  });
  test("goes on from its end", () => {
    const t = tuned("R1", resistor(1000));
    left(t, 1500);
    expect([t.from, t.to]).toEqual([500, 2000]);
    left(t, 2000);
    expect([t.from, t.to]).toEqual([1000, 4000]);
    left(t, 1e6);
    expect([t.from, t.to]).toEqual([5e5, 2e6]);
    const v = tuned("V1", source(5));
    left(v, 0);
    expect([v.value, v.from, v.to]).toEqual([0, 0, 10]);
    left(v, -3);
    expect([v.from, v.to]).toEqual([-6, 0]);
    const pot = tuned("RV1", { ...resistor(0.5), range: [0, 1] });
    left(pot, 3);
    expect([pot.value, pot.from, pot.to]).toEqual([1, 0, 1]);
  });
  test("the usual values", () => {
    expect(steps("E12", tuned("R1", resistor(1000)))).toEqual([560, 680, 820, 1000, 1200, 1500, 1800]);
    expect(steps("E24", tuned("C1", { ...resistor(1.0000000000000001e-7), unit: "F" }))).toContain(5.1e-8);
    expect(steps("E96", tuned("R1", resistor(1000)))).toContain(1020);
    expect(steps("E96", tuned("R1", resistor(1000)))).toContain(976);
    expect(steps("any", tuned("R1", resistor(1000)))).toBeUndefined();
    expect(steps("E24", tuned("V1", source(5)))).toBeUndefined();
  });
  test("follows the sheets, but for a value that was turned", () => {
    const t = tuned("R1", resistor(1000));
    follow(t, resistor(4700));
    expect([t.value, t.from]).toEqual([4700, 2350]);
    t.value = 5100;
    expect(commands([t])).toEqual(["alter @r1=5100"]);
    follow(t, resistor(10000));
    expect(t.value).toBe(5100);
    follow(t, resistor(5100));
    expect(commands([t])).toEqual([]);
  });
  test("as KiCad's fields have them", () => {
    expect([4700, 1e-7, 0, 1e6, 0.0047, 2.2e-12, -5, 999999, 1.05e3].map(written)).toEqual(["4.7k", "100n", "0", "1M", "4.7m", "2.2p", "-5", "999.999k", "1.05k"]);
  });
});
