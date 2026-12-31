// SPDX-License-Identifier: AGPL-3.0-or-later
// What the footprint wizard makes (app/src/library/wizard/packages.ts), without KiCad: numbering, sizes, and what it refuses.
// That KiCad reads all of it is app/test/footprint-wizard.mjs's to show.
import { describe, expect, test } from "bun:test";
import { defaults, PACKAGES, rowName, type Values, wrong } from "../../src/library/wizard/packages";

const kind = (id: string) => PACKAGES.find((p) => p.id === id)!;
const make = (id: string, more: Values = {}) => kind(id).make({ ...defaults(kind(id)), ...more });
/** Number, x, and y of each pad with a number, in the file's order. */
const pads = (text: string) => [...text.matchAll(/\(pad "([^"]+)" \S+ \S+ \(at (\S+) ([^\s)]+)/g)].map((m): [string, number, number] => [m[1], +m[2], +m[3]]);

describe("footprint wizard", () => {
  test("every kind's own sizes make a footprint, with its brackets closed and every size it shows known", () => {
    for (const p of PACKAGES) {
      const m = make(p.id);
      expect(m.pads).toBeGreaterThan(0);
      let depth = 0;
      for (const c of m.text.replace(/"(?:[^"\\]|\\.)*"/g, "")) depth += c === "(" ? 1 : c === ")" ? -1 : 0;
      expect(depth).toBe(0);
      expect(m.text).not.toContain("NaN");
      for (const key of Object.keys(m.dims)) expect(p.params.some((x) => x.key === key)).toBe(true);
      for (const x of p.params) expect(wrong(x, x.value)).toBe("");
    }
  });

  test("SOIC-8 is KiCad's: its pads, counted down the left side and up the right", () => {
    const m = make("dual");
    expect(m.name).toBe("SO-8_3.9x4.9mm_P1.27mm");
    expect(pads(m.text)).toEqual([["1", -2.475, -1.905], ["2", -2.475, -0.635], ["3", -2.475, 0.635], ["4", -2.475, 1.905], ["5", 2.475, 1.905], ["6", 2.475, 0.635], ["7", 2.475, -0.635], ["8", 2.475, -1.905]]);
  });

  test("QFP counts around its four sides", () => {
    const p = pads(make("qfp").text);
    expect(p.length).toBe(64);
    expect(p[0]).toEqual(["1", -5.675, -3.75]);
    expect(p[16]).toEqual(["17", -3.75, 5.675]);
    expect(p[32]).toEqual(["33", 5.675, 3.75]);
    expect(p[48]).toEqual(["49", 3.75, -5.675]);
  });

  test("no pins at the top and bottom makes a DFN, and the exposed pad is the last one", () => {
    const m = make("qfn", { pinsX: 0, pinsY: 4, pitch: 0.65, vias: true });
    expect(m.name).toBe("DFN-8-1EP_5x5mm_P0.65mm_EP3.1x3.1mm_ThermalVias");
    expect(m.pads).toBe(9);
    // (the pad and its nine vias)
    expect(pads(m.text).filter(([n]) => n === "9").length).toBe(10);
    expect(m.text).toContain("(attr smd)");
  });

  test("BGA rows skip the letters that are easy to misread", () => {
    expect([0, 7, 8, 13, 14, 19, 20, 21].map(rowName)).toEqual(["A", "H", "J", "P", "R", "Y", "AA", "AB"]);
    const m = make("bga", { emptyX: 4, emptyY: 4 });
    expect(m.name).toBe("BGA-84_9x9mm_Layout10x10_P0.8mm");
    expect(make("bga", { stagger: true }).pads).toBe(50);
    // one of the two: whole columns
    expect(make("bga", { emptyX: 2 }).pads).toBe(80);
    expect(() => make("bga", { emptyX: 1 })).toThrow('With 10 columns, enter an even number of empty columns');
  });

  test("a circle of pads: pin 1 is marked, its pads all turn, and its outline keeps off them", () => {
    const m = make("circle", { through: false, start: 45 });
    expect(m.text).toContain('(fill yes) (layer "F.SilkS")');
    expect([...m.text.matchAll(/\(pad "\d+" smd roundrect \(at [-\d.]+ [-\d.]+( \d+)?\)/g)].map((x) => x[1]?.trim())).toEqual(["45", undefined, "315", "270", "225", "180", "135", "90"]);
    expect(m.text).not.toContain("fp_arc");
    expect(make("circle", { circle: 14 }).text.match(/fp_arc/g)?.length).toBeGreaterThanOrEqual(8);
  });

  test("copper of the board is no part to buy or to place, and an edge connector takes room on both sides", () => {
    for (const id of ["edge", "slider"]) expect(make(id).text).toContain("(attr exclude_from_pos_files exclude_from_bom)");
    expect(make("edge").text).toContain('"B.CrtYd"');
    expect(make("edge", { back: false }).text).not.toContain('"B.CrtYd"');
  });

  test("through holes have their origin at pin 1", () => {
    expect(pads(make("dip").text)[0]).toEqual(["1", 0, 0]);
    expect(pads(make("dip").text)[7]).toEqual(["8", 7.62, 0]);
    expect(make("dip").text).toContain("(attr through_hole)");
    // where a size is drawn goes with it
    expect(make("dip").dims.span).toEqual([0, 0, 7.62, 0]);
  });

  test("a header's pins, across its rows, along them, or around", () => {
    const at = (order: string) => pads(make("rows", { pins: 3, rows: 2, order }).text).map(([n, x, y]) => `${n}:${x},${y}`);
    expect(at("across").slice(0, 3)).toEqual(["1:0,0", "2:2.54,0", "3:0,2.54"]);
    expect(at("along").slice(0, 4)).toEqual(["1:0,0", "2:0,2.54", "3:0,5.08", "4:2.54,0"]);
    expect(at("around").slice(2, 4)).toEqual(["3:0,5.08", "4:2.54,5.08"]);
  });

  test("what can't be made says why", () => {
    expect(() => make("dual", { padWidth: 1.3 })).toThrow("Pads 1 and 2 touch");
    expect(() => make("dual", { pins: 7 })).toThrow("even");
    expect(() => make("dip", { hole: 1.6 })).toThrow("smaller than the pad");
    expect(() => make("rows", { rows: 3, order: "around" })).toThrow("two rows");
    expect(() => make("bga", { columns: 60, rows: 60 })).toThrow("3600 pads");
    expect(() => make("slider", { gap: 6 })).toThrow("too narrow");
  });

  test("a value that isn't one says so", () => {
    const [pins, , width] = kind("dual").params;
    expect(wrong(pins, null)).toBe('Enter a number for "Pins".');
    expect(wrong(pins, 0)).toBe('Enter 2 or more for "Pins".');
    expect(wrong(width, 0)).toBe('Enter more than 0 for "Body length".');
  });
});
