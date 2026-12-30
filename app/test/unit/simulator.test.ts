// SPDX-License-Identifier: AGPL-3.0-or-later
// The simulator's commands (plugins/simulator/src/analysis.ts), its signals (signals.ts), and the curves that the page
// keeps for a chart (app/src/plugins/curves.ts).
import { describe, expect, test } from "bun:test";
import { guess, parse, parseNumber, problems, start, write, writeNumber } from "../../../plugins/simulator/src/analysis";
import { amount, polar, present, signalAt, signalsOf } from "../../../plugins/simulator/src/signals";
import { Curve, Curves } from "../../src/plugins/curves";
import { LIMITS } from "../../src/plugins/limits";

describe("a command", () => {
  test("has SPICE's numbers", () => {
    for (const [text, value] of [["10u", 1e-5], ["1Meg", 1e6], ["1MEGHz", 1e6], ["5ms", 5e-3], ["1M", 1e-3], ["2.5k", 2500], ["1e-9", 1e-9], ["10V", 10], ["3µs", 3e-6], ["-4", -4], ["100f", 1e-13]] as const) expect(parseNumber(text)).toBe(value);
    for (const text of ["", "k", "{t}", "1..2", "dec"]) expect(parseNumber(text)).toBeNull();
    for (const [value, text] of [[1e-5, "10u"], [1e6, "1Meg"], [2500, "2.5k"], [0, "0"], [-0.05, "-50m"], [1e-18, "0.001f"], [1e-3, "1m"]] as const) expect(parseNumber(writeNumber(value))).toBeCloseTo(value, 20);
    expect(writeNumber(1e-5)).toBe("10u");
    expect(writeNumber(1e6)).toBe("1Meg");
  });

  test("comes back as it was", () => {
    for (const command of [
      ".op",
      ".tran 1u 10m",
      ".tran 1u 18m 0 1u uic",
      ".tran 1u 10m 5m",
      ".ac dec 10 1 1Meg",
      ".ac lin 100 1k 10k",
      ".dc V1 0 5 50m",
      ".dc V1 5 0 -100m I1 0 1m 100u",
      ".dc TEMP -40 125 5",
      ".noise v(/out) V1 dec 10 1 1Meg",
      ".noise v(/out,/ref) V1 oct 10 1 1Meg",
      ".tf v(out) V1",
      ".tran 1u {stop}",
      ".ac dec 10 1",
      ".sp dec 10 1 1G",
      ".tran 200n 120m\n.option chgtol=1e-11 reltol=0.01 method=gear",
    ]) {
      const s = start();
      expect(parse(command, s)).toBe(true);
      expect(problems(s)).toEqual({});
      expect(write(s)).toBe(command);
    }
  });

  test("of a workbook leaves out what is KiCad's", () => {
    const s = start();
    expect(parse(".tran 1u 10m\n.kicad adjustpaths\n.save all\n.probe alli\n.probe allp", s)).toBe(true);
    expect(write(s)).toBe(".tran 1u 10m");
    expect(parse(".save all\n.options reltol=1m", start())).toBe(false);
    expect(parse("", start())).toBe(false);
  });

  test("isn't run with something missing", () => {
    const s = start();
    s.tran.stop = null;
    s.tran.step = 0;
    expect(Object.keys(problems(s)).sort()).toEqual(["step", "stop"]);
    s.kind = "ac";
    s.ac.to = 0.5;
    expect(Object.keys(problems(s))).toEqual(["to"]);
    s.kind = "dc";
    expect(Object.keys(problems(s))).toEqual(["source"]);
    s.kind = "other";
    s.other = "quit";
    expect(Object.keys(problems(s))).toEqual(["other"]);
  });

  test("goes down where the end is below the start", () => {
    const s = start();
    s.kind = "dc";
    s.dc = { ...s.dc, source: "V1", from: 5, to: 0, step: 0.5 };
    expect(write(s)).toBe(".dc V1 5 0 -500m");
  });

  test("is guessed from the sources", () => {
    const of = (netlist: string) => {
      const s = start();
      guess(netlist, s);
      return write(s);
    };
    expect(of("V1 /in GND DC 0 SIN( 0 5 1k ) \nR1 /in GND 1k\n.end")).toBe(".tran 5u 5m");
    expect(of("V1 /in GND PULSE( 0 3 100n 1n 1n 20n 100n ) \n.end")).toBe(".tran 500p 500n");
    expect(of("V1 /in GND DC 5 \n.end")).toBe(".op");
    expect(of("V1 /in GND DC ac=1 AC 1  \n.end")).toMatch(/^\.ac/);
  });
});

const pin = (number: string, node: string, position: number, current: string) => ({ number, node, position, current });
const circuit = {
  netlist: "",
  directory: "/work",
  files: {},
  command: "",
  compatibility: "user" as const,
  workbook: "",
  problems: [],
  places: [],
  nets: [
    { name: "GND", node: "GND" },
    { name: "Net-(D1-K)", node: "Net-_D1-K_" },
    { name: "/OUT", node: "/OUT" },
    { name: "/IN10", node: "/IN10" },
    { name: "/IN2", node: "/IN2" },
    { name: "unconnected-(U1-Pad3)", node: "unconnected-_U1-Pad3_" },
    { name: "/unused", node: "/unused" },
  ],
  items: [
    { reference: "R1", name: "R1", type: "Resistor", pins: [pin("1", "/OUT", 0, "I(R1)"), pin("2", "GND", 1, "I(R1)")] },
    { reference: "D1", name: "D1", type: "Diode", pins: [pin("1", "Net-_D1-K_", 1, "I(D1)"), pin("2", "/OUT", 0, "I(D1)")] },
    { reference: "Q1", name: "Q1", type: "BJT", pins: [pin("1", "/IN2", 1, "I(Q1:b)"), pin("2", "GND", 2, "I(Q1:e)"), pin("3", "/IN10", 0, "I(Q1:c)")] },
    { reference: "U1", name: "XU1", type: "Subcircuit", pins: [pin("1", "/OUT", 0, "I(XU1:a)"), pin("2", "GND", 1, "I(XU1:b)")] },
  ],
};

describe("the signals", () => {
  const all = signalsOf(circuit);
  const by = (id: string) => all.find((s) => s.id === id)!;
  test("are the nets that something is on, the named ones first, and each current once", () => {
    expect(all.filter((s) => s.measure === "V").map((s) => s.label)).toEqual(["V(IN2)", "V(IN10)", "V(OUT)", "V(Net-(D1-K))"]);
    expect(all.filter((s) => s.measure === "I").map((s) => s.id)).toEqual(["I(D1)", "I(Q1:b)", "I(Q1:e)", "I(Q1:c)", "I(R1)", "I(XU1:a)", "I(XU1:b)"]);
    expect(all.filter((s) => s.measure === "P").map((s) => s.label)).toEqual(["P(D1)", "P(Q1)", "P(R1)", "P(U1)"]);
  });
  test("have ngspice's names", () => {
    expect(present(by("V(/OUT)"), new Set(["/out"]))).toBe(true);
    expect(present(by("I(R1)"), new Set(["r1#branch"]))).toBe(true);
    expect(present(by("I(Q1:c)"), new Set(["q1:c#branch"]))).toBe(true);
    expect(present(by("I(XU1:a)"), new Set(["xu1#branch"]))).toBe(true);
    expect(present(by("P(R1)"), new Set(["r1#branch"]))).toBe(false);
    expect(present(by("P(R1)"), new Set(["r1#branch", "/out"]))).toBe(true);
  });
  test("of a diode: the current goes in at the anode, whichever pin that is", () => {
    expect(by("P(D1)").pins!.map((p) => p.names[0])).toEqual(["-d1#branch", "d1#branch"]);
  });
  test("are found from a place on the sheet", () => {
    const at = (place: object) => signalAt(all, circuit, { sheet: "/", ...place })?.id;
    expect(at({ net: "/OUT" })).toBe("V(/OUT)");
    expect(at({ net: "GND" })).toBeUndefined();
    expect(at({ net: "/nowhere" })).toBeUndefined();
    const [item] = circuit.items;
    expect(at({ reference: item.reference })).toBe(`P(${item.name})`);
    expect(at({ reference: item.reference, pin: item.pins[0].number, net: "/OUT" })).toBe(item.pins[0].current!);
    // (A part that isn't simulated: the pin's net)
    expect(at({ reference: "J1", pin: "1", net: "/OUT" })).toBe("V(/OUT)");
    expect(at({ reference: "J1" })).toBeUndefined();
  });

  test("have values to read on the sheet", () => {
    for (const [v, unit, text] of [[3.3, "V", "3.3 V"], [0.0125, "A", "12.5 mA"], [-1.8315e-3, "A", "-1.83 mA"], [0.9999, "V", "1 V"], [2.7e-26, "V", "0 V"], [0, "A", "0 A"], [12_000, "V", "12 kV"], [4.7e-10, "A", "470 pA"]] as const) expect(amount(v, unit)).toBe(text);
  });

  test("a phase has no jumps", () => {
    const at = [0, 90, 170, 190, 350, 370, 550];
    const { size, phase } = polar({ real: Float64Array.from(at, (d) => Math.cos((d * Math.PI) / 180)), imaginary: Float64Array.from(at, (d) => Math.sin((d * Math.PI) / 180)) });
    phase.forEach((p, i) => expect(p).toBeCloseTo(at[i], 6));
    size.forEach((s) => expect(s).toBeCloseTo(0, 9));
  });
});

describe("a curve", () => {
  const n = 10_000;
  const wave = Float64Array.from({ length: n }, (_, i) => Math.sin(i / 37) * i);
  const slow = (c: Curve, a: number, b: number) => {
    const part = c.values.subarray(a, b);
    return [part.reduce((l, v) => Math.min(l, v), Infinity), part.reduce((h, v) => Math.max(h, v), -Infinity)];
  };
  test("knows the least and the largest of any stretch, also when it came in parts", () => {
    const c = new Curve();
    for (let at = 0; at < n; at += 777) c.set(at, wave.slice(at, at + 777));
    expect(c.length).toBe(n);
    let seed = 7;
    const next = () => (seed = (seed * 48271) % 2147483647) % (n + 1);
    for (let i = 0; i < 500; i++) {
      const [a, b] = [next(), next()].sort((p, q) => p - q);
      expect(c.extent(a, b)).toEqual(slow(c, a, b) as [number, number]);
    }
  });
  test("can be written over from the middle", () => {
    const c = new Curve();
    c.set(0, wave.slice());
    c.set(5000, Float64Array.of(1e9, -1e9));
    expect(c.length).toBe(5002);
    expect(c.extent(0, 5002)).toEqual([-1e9, 1e9]);
    c.set(5000, Float64Array.of(1));
    expect(c.extent(0, 5001)).toEqual(slow(c, 0, 5001) as [number, number]);
  });
  test("has no least of what is no number", () => {
    const c = new Curve();
    c.set(0, Float64Array.of(NaN, 3, NaN, 5));
    expect(c.extent(0, 4)).toEqual([3, 5]);
    expect(c.extent(0, 1)).toEqual([Infinity, -Infinity]);
    c.set(0, Float64Array.from({ length: 100 }, (_, i) => [-Infinity, 1, Infinity, 2][i % 4]));
    expect(c.extent(0, 100)).toEqual([1, 2]);
  });
  test("finds its place in each stretch of a sweep that starts again", () => {
    const up = new Curve();
    up.set(0, Float64Array.of(0, 1, 2, 0, 1));
    up.set(5, Float64Array.of(2, 0, 1, 2));
    expect(up.starts).toEqual([0, 3, 6]);
    expect(up.place(1, 3, 6)).toBe(4);
    expect(up.place(5, 0, 3)).toBe(3);
    const down = new Curve();
    down.set(0, Float64Array.of(3, 2, 1, 3, 2, 1));
    expect(down.falls).toBe(true);
    expect(down.starts).toEqual([0, 3]);
    expect(down.place(1.5, 0, 3)).toBe(2);
  });
  test("is one of so many, and no more than fits", () => {
    const all = new Curves();
    let heard = 0;
    all.onChange(() => heard++);
    all.set("a", 0, Float64Array.of(1, 2));
    expect(() => all.set("a", 3, Float64Array.of(1))).toThrow(/from 0 to 2/);
    expect(() => all.set("a", 0.5, Float64Array.of(1))).toThrow(/from 0 to 2/);
    for (let i = 1; i < LIMITS.numbers; i++) all.set(`c${i}`, 0, new Float64Array(1));
    expect(() => all.set("one more", 0, new Float64Array(1))).toThrow(/sets of numbers/);
    all.drop(["c1"]);
    all.set("one more", 0, new Float64Array(1));
    expect(all.get("c1")).toBeUndefined();
    expect(heard).toBeGreaterThan(2);
  });
});
