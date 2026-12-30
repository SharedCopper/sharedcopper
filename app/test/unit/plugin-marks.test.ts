// SPDX-License-Identifier: AGPL-3.0-or-later
// What a plugin may draw over the design and report about it (app/src/plugins/marks.ts), and where it is drawn (paint.ts).
import { describe, expect, test } from "bun:test";
import { pointsOf, readFindings, readLayer } from "../../src/plugins/marks";
import { onRamp, placing, RAMP } from "../../src/plugins/paint";

const layer = (...shapes: unknown[]) => ({ layer: "l", name: "Layer", document: "board", scale: { from: 0, to: 10 }, shapes });
const refused = (body: unknown, why: RegExp) => expect(() => readLayer(body)).toThrow(why);
const field = (o: object = {}) => ({ field: { at: [0, 0], step: [1e6, 1e6], columns: 2, values: [1, 2, 3, null], ...o } });

describe("a layer", () => {
  test("comes through as it is, without what it doesn't have", () => {
    const shapes = [{ path: [[0, 0], [1, 1]], width: 2, tone: "accent" }, { circle: [0, 0, 5], fill: true, color: "#a0b1c2" }, { text: "Hot", at: [1, 2], value: 3 }, field()];
    expect(readLayer(layer(...shapes)).shapes as unknown).toEqual(shapes);
    expect(Object.keys(readLayer({ ...layer(), onclick: "x" })).sort()).toEqual(["document", "layer", "name", "scale", "shapes"]);
    expect(Object.keys(readLayer(layer({ path: [], src: "x" })).shapes[0])).toEqual(["path"]);
  });
  test("a shape is one there is", () => {
    refused(layer({ image: "x" }), /shapes\[0\] must have one of path, circle, text, field/);
    refused(layer({ __proto__: null, constructor: 1 }), /must have one of/);
    refused(layer({ path: [[0, NaN]] }), /must be a number/);
    refused(layer({ path: [[0, 1e11]] }), /is too far away/);
    refused(layer({ circle: [0, 0, 0] }), /circle\[2\] must be above 0/);
    refused(layer({ path: [], color: "url(x)" }), /must be #rrggbb/);
    refused({ ...layer(), document: "footprint" }, /must be one of board, schematic/);
  });
  test("a field has whole rows, and steps", () => {
    refused(layer(field({ columns: 3 })), /whole rows/);
    refused(layer(field({ columns: 1.5 })), /whole rows/);
    refused(layer(field({ values: [] })), /whole rows/);
    refused(layer(field({ step: [0, 1] })), /step must not be 0/);
    refused(layer(field({ columns: 9000, values: Array(9000).fill(0) })), /8192/);
  });
  test("values need a scale", () => {
    refused({ ...layer(field()), scale: undefined }, /scale is missing/);
    refused({ ...layer({ path: [], value: 1 }), scale: undefined }, /scale is missing/);
  });
  test("has an end", () => {
    const line = (n: number) => ({ path: Array.from({ length: n }, () => [0, 0]) });
    expect(pointsOf(readLayer(layer(line(60_000), line(40_000))).shapes)).toBe(100_000);
    refused(layer(line(60_000), line(40_001)), /more than 100000 points/);
    // (An empty one counts too)
    expect(pointsOf(readLayer(layer(line(0), { text: "", at: [0, 0] })).shapes)).toBe(2);
  });
});

describe("findings", () => {
  const found = (o: object = {}) => ({ document: "board", findings: [{ severity: "error", title: "Too hot", ...o }] });
  test("come through as they are", () => {
    const f = found({ detail: "91 °C", at: [1, 2], items: ["a"] });
    expect(readFindings(f) as unknown).toEqual(f);
    expect(readFindings({ document: "schematic", findings: [] }).findings).toEqual([]);
  });
  test("say what is wrong", () => {
    expect(() => readFindings(found({ title: " " }))).toThrow(/title is empty/);
    expect(() => readFindings(found({ severity: "ignore" }))).toThrow(/must be one of error, warning/);
    expect(() => readFindings(found({ items: ["a", "b", "c", "d", "e"] }))).toThrow(/has more than 4/);
    expect(() => readFindings({ document: "board", findings: Array(2001).fill(found().findings[0]) })).toThrow(/has more than 2000/);
  });
});

describe("where and how it is drawn", () => {
  test("the ends of a scale are the ends of the ramp, and so is what is beyond them", () => {
    const hex = (v: number, scale = { from: 20, to: 100 }) => `#${onRamp(v, scale).map((n) => n.toString(16).padStart(2, "0")).join("")}`;
    expect([hex(20), hex(-5), hex(100), hex(500)]).toEqual([RAMP[0], RAMP[0], RAMP.at(-1)!, RAMP.at(-1)!]);
    // Downwards, and one without a length
    expect(hex(100, { from: 100, to: 20 })).toBe(RAMP[0]);
    expect(hex(5, { from: 5, to: 5 })).toMatch(/^#[0-9a-f]{6}$/);
  });
  test("lighter all the way up", () => {
    const light = Array.from({ length: 11 }, (_, i) => onRamp(i, { from: 0, to: 10 })).map(([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b);
    expect(light.toSorted((a, b) => a - b)).toEqual(light);
  });
  test("mm are placed as the view has them, a flipped one too", () => {
    const flipped = (x: number, y: number) => ({ x: 100 - x / 1e5, y: 7 + y / 1e5 });
    expect(placing(flipped, [2e6, 1e6])!.map((v) => Math.round(v * 1e6) / 1e6 + 0)).toEqual([-10, 0, 0, 10, 80, 17]);
    expect(placing(() => null, [0, 0])).toBeNull();
  });
});
