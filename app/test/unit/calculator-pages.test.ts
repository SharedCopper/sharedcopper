// SPDX-License-Identifier: AGPL-3.0-or-later
// The PCB Calculator's pages (plugins/calculator/src/pages) whose formulas are in TypeScript, against values from KiCad's
// tests and from the tables that such values are looked up in. (Those of KiCad's engine: calculator-engine.mjs.)
import { describe, expect, test } from "bun:test";
import type { Built, Items } from "../../../plugins/api/src/index";
import type { Engine } from "../../../plugins/calculator/src/engine";
import { Form, type Page, type State } from "../../../plugins/calculator/src/form";
import { attenuators, colors, wavelength } from "../../../plugins/calculator/src/pages/passives";
import { cables, fusing, regulators, vias } from "../../../plugins/calculator/src/pages/power";
import { corrosion, holes, spacing } from "../../../plugins/calculator/src/pages/rules";

const all = (items: Items): Built[] => items.filter((v): v is Built => !!v).flatMap((v) => [v, ...(Array.isArray(v.items) ? all(v.items as Items) : [])]);
type Field = Built & { value: number; problem?: string; note?: string };

/** A page with these values, and what it shows. */
function open(page: Page, values: State = {}) {
  const s = { ...page.start, ...values };
  const views = () => all(page.view(new Form(null as unknown as Engine, page, s)));
  const rows = () => views().flatMap((v) => (v.type === "results" ? (v.rows as { label: string; value: unknown }[]) : []));
  const field = (label: string) => views().find((v) => v.label === label) as Field;
  return {
    s,
    views,
    field,
    row: (label: string) => rows().find((r) => r.label === label)!.value as number,
    type: (label: string, value: unknown) => field(label).on!.change!(value as never),
    press: (label: string) => field(label).on!.press!(undefined as never),
    texts: () => views().filter((v) => v.type === "text").map((v) => String(v.text)),
  };
}
const near = (got: number, want: number, relative = 1e-3) => {
  if (!(Math.abs(got / want - 1) <= relative)) throw new Error(`${got} isn't ${want}`);
};

describe("current", () => {
  test("via: KiCad's own example", () => {
    const p = open(vias);
    near(p.row("Resistance"), (1.72e-8 * 1.6e-3) / (Math.PI * 0.435e-3 * 0.035e-3), 1e-9);
    near(p.row("Capacitance"), (55.51e-12 * 4.5 * 1.6e-3 * 0.6e-3) / 0.4e-3, 1e-9);
    near(p.row("Inductance"), 1.207e-9);
    expect(open(vias, { clearance: 5e-4 }).field("Clearance hole diameter").problem).toMatch(/larger than the pad/);
  });
  test("fusing: each of the four from the other three", () => {
    const s = { w: 1e-4, t: 3.5e-5, current: 10, time: open(fusing).field("Time until it melts").value };
    const label = { w: "Track width", t: "Copper thickness", current: "Current" };
    for (const find of ["w", "t", "current"] as const) {
      const fields = open(fusing, { ...s, find, [find]: 1 }).views();
      near((fields.find((v) => v.label === label[find] && v.type === "number") as Field).value, s[find], 1e-9);
    }
    expect(open(fusing, { find: "current", time: 100 }).texts()[0]).toMatch(/loses heat/);
    expect(open(fusing, { melts: 20 }).field("Time until it melts").value).toBeNull();
  });
  test("cable: AWG 24, and what is typed drives the rest", () => {
    const p = open(cables, { d: 0.51054e-3 });
    near(p.field("Resistance per length").value, 0.0842, 5e-3);
    near(p.field("Full skin depth up to").value, 68e3, 0.02);
    for (const label of ["Cross-section", "Resistance per length", "Current it can carry", "Full skin depth up to", "Resistance", "Voltage drop", "Power loss"]) {
      p.s.d = 0.51054e-3;
      const value = p.field(label).value;
      p.s.d = 1;
      p.type(label, value);
      near(p.s.d as number, 0.51054e-3, 1e-9);
    }
    p.type("Cross-section", 0);
    p.type("Cross-section", null);
    near(p.s.d as number, 0.51054e-3, 1e-9);
    near(open(cables, { temperature: 100 }).field("Resistance").value / open(cables).field("Resistance").value, 1.3144, 1e-6);
  });
  test("fusing: a temperature that can't be", () => {
    expect(open(fusing, { ambient: -300 }).field("Ambient temperature").problem).toMatch(/absolute zero/);
    expect(open(fusing, { ambient: 1200 }).field("Ambient temperature").problem).toMatch(/below the melting point/);
  });
  test("regulators: an LM317, and one with a feedback pin", () => {
    near(open(regulators, { find: "vout" }).views().find((v) => v.label === "Output voltage" && v.type === "number")!.value as number, 1.25 * 4 + 720 * 5e-5, 1e-9);
    for (const type of ["adjustable", "feedback"]) {
      const q = open(regulators, { type, find: "vout" });
      const vout = q.row("Typical");
      near(open(regulators, { type, vout, find: "r1", r1: 1 }).field("R1").value, 240, 1e-9);
      near(open(regulators, { type, vout, find: "r2", r2: 1 }).field("R2").value, 720, 1e-9);
      expect(q.row("Lowest") < vout && vout < q.row("Highest")).toBeTrue();
    }
    const low = open(regulators, { vout: 1 });
    expect(low.field("Output voltage").problem).toMatch(/above the reference/);
    expect(low.field("R2").value).toBeNull();
  });
  test("regulators: saved, picked, and removed", () => {
    const p = open(regulators);
    p.type("Name", "Mine");
    p.type("Reference, typical", 1.21);
    p.press("Save");
    expect(p.field("Save")).toBeUndefined();
    const pick = (i: number) => p.field("Name").on!.pick!(i as never);
    pick(0);
    expect([p.s.name, p.s.typ]).toEqual(["LM317", 1.25]);
    pick(1);
    expect([p.s.name, p.s.typ]).toEqual(["Mine", 1.21]);
    p.press("Remove");
    expect(p.s.saved).toEqual([]);
  });
});

describe("signals", () => {
  test("attenuators, as the tables have them", () => {
    const values = (s: State, ...names: string[]) => names.map((n) => Number(open(attenuators, s).row(n).toFixed(1)));
    expect(values({ type: "pi" }, "R1", "R2", "R3")).toEqual([150.5, 37.4, 150.5]);
    expect(values({ type: "tee" }, "R1", "R2", "R3")).toEqual([16.6, 66.9, 16.6]);
    expect(values({ type: "bridged" }, "R1", "R2")).toEqual([49.8, 50.2]);
    expect(values({ type: "splitter" }, "R1", "R2", "R3")).toEqual([16.7, 16.7, 16.7]);
  });
  test("two impedances need some loss: 75 to 50 \u03a9, 5.72 dB", () => {
    expect(open(attenuators, { zin: 75, db: 5.7 }).field("Attenuation").problem).toBe("At least 5.72 dB for these impedances");
    const least = 10 * Math.log10(2 + 2 * Math.sqrt(0.75));
    expect(open(attenuators, { zin: 75, db: least, type: "tee" }).row("R3") as unknown).toBe("Short (a wire)");
    expect(open(attenuators, { zin: 75, db: least, type: "pi" }).row("R1") as unknown).toBe("Open (leave it out)");
    near(open(attenuators, { zin: 75, db: 5.72, type: "tee" }).row("R1"), 43.3, 0.01);
  });
  test("wavelength: any of them drives", () => {
    const p = open(wavelength, { er: 4 });
    near(p.field("Wavelength in the material").value, 0.149896229, 1e-9);
    p.type("Wavelength in the material", 0.149896229 / 2);
    near(p.s.f as number, 2e9, 1e-9);
    p.type("Period", 1e-8);
    near(p.s.f as number, 1e8, 1e-9);
  });
});

describe("color code", () => {
  const bands = (s: State) => String(open(colors, s).views().find((v) => v.type === "drawing")!.label).replace("A resistor with the bands ", "");
  test("a value's bands", () => {
    expect(bands({ ohms: 4700, tolerance: 5 })).toBe("yellow, violet, red, gold");
    expect(bands({ ohms: 4700, tolerance: 1 })).toBe("yellow, violet, black, brown, brown");
    expect(bands({ ohms: 0.47, tolerance: 5 })).toBe("yellow, violet, silver, gold");
    expect(bands({ ohms: 9.99e6, tolerance: 5 })).toBe("brown, black, blue, gold");
    expect(bands({ ohms: 0.001, tolerance: 5 })).toBe("A resistor");
    expect(open(colors, { ohms: 4750 }).field("Resistance").note).toBe("The colors say 4.8\u00a0k\u03a9");
  });
  test("a band's value", () => {
    const p = open(colors, { ohms: 4700, tolerance: 5 });
    p.type("Band 1", "1");
    p.type("Band 2", "0");
    p.type("Multiplier", "3");
    expect(p.s.ohms).toBe(10000);
    p.type("Multiplier", "-2");
    expect(p.s.ohms).toBe(0.1);
  });
});

describe("rules", () => {
  test("IPC-2221: a class's edges, and more than 500 V", () => {
    const b1 = (v: number) => open(spacing, { v }).row("B1: Inside the board");
    expect([b1(0), b1(30), b1(31), b1(500)]).toEqual([0.05, 0.05, 0.1, 0.25]);
    near(b1(600), 0.5, 1e-9);
  });
  test("holes: KiCad's tests", () => {
    const mm = 1e-3;
    const flat = open(holes, { shape: "rectangular", level: "b", rounding: "nearest", xMin: 0.46 * mm, xMax: 0.61 * mm, yMin: 0.2 * mm, yMax: 0.3 * mm, step: 0.1 * mm });
    near(flat.row("Smallest hole"), 0.8798);
    near(flat.row("Largest hole"), 1.2016);
    near(flat.row("Hole"), 1, 1e-9);
    const pin = open(holes, { shape: "square", level: "b", rounding: "nearest", xMin: 0.6 * mm, xMax: 0.65 * mm });
    near(pin.row("Hole"), 1.35, 1e-9);
    near(pin.row("Pad"), 2.15, 1e-9);
  });
  test("corrosion: the less noble one goes, and a row is picked", () => {
    const p = open(corrosion);
    const table = () => p.views().find((v) => v.type === "table")!;
    const cells = (name: string) => (table().rows as { cells: { value: unknown; tone?: string }[] }[]).find((r) => (r.cells[0] as unknown) === name)!.cells;
    expect(cells("Zinc")[2]).toEqual({ value: 980, unit: "mV", tone: "error" } as never);
    expect(cells("Nickel")[2].tone).toBeUndefined();
    expect(cells("Copper")[3].value).toBe("Copper");
    expect(cells("Gold")[3].value).toBe("ENIG");
    table().on!.pick!(3 as never);
    expect(p.s.metal).toBe("Gold");
  });
});
