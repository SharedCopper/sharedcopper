// SPDX-License-Identifier: AGPL-3.0-or-later
// The simulator's signals of one's own, its measurements, and KiCad's workbooks (plugins/simulator/src/expression.ts,
// workbook.ts)
import { describe, expect, test } from "bun:test";
import { fault, functions, labelled, measureLabel, measureOf, measuring, parts, stored, toSpice, withNodes } from "../../../plugins/simulator/src/expression";
import type { Signal } from "../../../plugins/simulator/src/signals";
import { readWorkbook, writeWorkbook, type Saved } from "../../../plugins/simulator/src/workbook";

const volts = (name: string, node = name): Signal => ({ id: `V(${name})`, measure: "V", label: `V(${name.replace(/^\//, "")})`, names: [node.toLowerCase()] });
const signals: Signal[] = [
  volts("/in"),
  volts("/out"),
  volts("/out(2)"),
  volts("Net-(R1-Pad2)", "Net-_R1-Pad2_"),
  { id: "I(R1)", measure: "I", label: "I(R1)", names: ["r1#branch", "@r1[i]"] },
  { id: "P(R1)", measure: "P", label: "P(R1)", names: [], pins: [{ node: "/in", names: ["r1#branch"] }, { node: "/out", names: ["-r1#branch"] }] },
];
const vectors = new Set(["time", "/in", "/out", "/out(2)", "net-_r1-pad2_", "r1#branch"]);
const spice = (text: string) => toSpice(parts(text, signals), vectors);

describe("signals of one's own", () => {
  test("in ngspice's names, from KiCad's or the window's", () => {
    expect(spice("V(/in)+6")).toBe('v("/in")+6');
    expect(spice("v(OUT)-V(in)")).toBe('v("/out")-v("/in")');
    expect(spice("V(Net-(R1-Pad2))*2")).toBe('v("net-_r1-pad2_")*2');
    expect(spice("V(out(2))")).toBe('v("/out(2)")');
    expect(spice("V(in,out)")).toBe('(v("/in")-v("/out"))');
    expect(spice("I(r1)*V(/in)")).toBe('"r1#branch"*v("/in")');
    expect(spice("VDB(/out)")).toBe('db(v("/out"))');
    expect(spice("abs(r1:power)")).toBe('abs((v("/in")*"r1#branch"+v("/out")*(-"r1#branch")))');
  });
  test("in a command, by the netlist's nodes", () => {
    expect(withNodes(".tf V(out) V1", signals)).toBe(".tf V(/out) V1");
    expect(withNodes(".ic V(/in)=1 V(Net-(R1-Pad2))=2\n.sens V(nothere)", signals)).toBe(".ic V(/in)=1 V(net-_r1-pad2_)=2\n.sens V(nothere)");
  });
  test("as KiCad has them, and to read", () => {
    const all = parts("vdb(OUT) - v(in)", signals);
    expect(stored(all)).toBe("VDB(/out) - V(/in)");
    expect(labelled(all)).toBe("VDB(out) - V(in)");
    // (As it is written, it means the same again)
    expect(stored(parts(stored(all), signals))).toBe(stored(all));
  });
  test("what is wrong with one", () => {
    expect(fault(parts("V(nothere)*2", signals))).toContain("V(nothere)");
    expect(fault(parts("1+2", signals))).toContain("Name a signal");
    expect(fault(parts("deriv(V(in))", signals))).toBe("");
    expect(() => toSpice(parts("V(in)", signals), new Set(["time"]))).toThrow("V(in) isn't in these results");
  });
  test("its measure", () => {
    const of = (text: string) => measureOf(parts(text, signals));
    expect([of("V(in)+6"), of("V(in)+2*V(out)"), of("-I(R1)"), of("V(in)*I(R1)"), of("V(in)*V(out)"), of("V(out)/V(in)"), of("db(V(in))"), of("V(in)+I(R1)")]).toEqual(["V", "V", "I", "P", "other", "other", "other", "other"]);
  });
});

describe("measurements", () => {
  const of = (expr: string, kind: "tran" | "ac" | "dc" = "tran", scale = "time") => {
    let n = 0;
    return measuring(expr, signals, vectors, kind, scale, () => `m${++n}`);
  };
  test("a function of a signal", () => {
    expect(of("RMS P(R1)")).toEqual({ lets: [["m1", '(v("/in")*"r1#branch"+v("/out")*(-"r1#branch"))']], command: "RMS m1", unit: "W" });
    expect(of("AVG V(/out) from=1m to=2m")).toEqual({ lets: [["m1", 'v("/out")']], command: "AVG m1 from=1m to=2m", unit: "V" });
    expect(of("MAX_AT V(/out)").unit).toBe("s");
    expect(of("INTEG I(R1)").unit).toBe("A·s");
    expect(of("INTEG P(R1)").unit).toBe("J");
    expect(of("MAX V(/in)-V(/out)").lets[0][1]).toBe('v("/in")-v("/out")');
  });
  test("an AC sweep's are sizes", () => {
    expect(of("MAX VDB(/out)", "ac", "frequency")).toEqual({ lets: [["m1", 'db(v("/out"))']], command: "MAX m1", unit: "dB" });
    expect(of("MIN_AT V(/out)", "ac", "frequency")).toEqual({ lets: [["m1", 'mag(v("/out"))']], command: "MIN_AT m1", unit: "Hz" });
  });
  test("SPICE's own", () => {
    expect(of("WHEN V(out)=2.5 RISE=1")).toEqual({ lets: [["m1", 'v("/out")']], command: "WHEN m1=2.5 RISE=1", unit: "s" });
    expect(of("FIND V(out) AT=1m").unit).toBe("V");
    expect(() => of("MAX V(nothere)")).toThrow("V(nothere)");
  });
  test("to read", () => {
    expect(measureLabel("RMS P(R1)", signals, "Time")).toBe("RMS of P(R1)");
    expect(measureLabel("MAX_AT VDB(/out)", signals, "Frequency")).toBe("Frequency of maximum of V(out)");
    expect(measureLabel("AVG V(/out) from=1m to=2m", signals, "Time")).toBe("Average of V(out), from 1m to 2m");
    expect(measureLabel("WHEN V(/out)=2.5", signals, "Time")).toBe("WHEN V(out)=2.5");
    expect(functions("Time").length).toBe(8);
  });
});

describe("KiCad's workbooks", () => {
  const book = {
    last_sch_text_sim_command: ".tran 1u 10m",
    tabs: [
      { analysis: "FFT", commands: ["fft V(/out)"] },
      {
        analysis: "TRAN",
        commands: [".tran 10u 10m\n.options method=gear", ".kicad adjustpaths", ".save all"],
        legend: { x: 1, y: 2 },
        measurements: [{ expr: "RMS P(R1)", format: "4~W" }],
        traces: [{ color: "rgb(1, 2, 3)", cursor1: { position: 5 }, signal: "V(/out)", trace_type: 257 }],
      },
      { analysis: "AC", commands: [".ac dec 10 1 100Meg"], traces: [{ signal: "V(/out) (gain)", trace_type: 1033 }, { signal: "V(/out) (phase)", trace_type: 1029 }] },
    ],
    user_defined_signals: ["V(/in)+6"],
    version: 8,
    more: "kept",
  };
  const text = JSON.stringify(book);
  test("read", () => {
    expect(readWorkbook(text)).toEqual({
      analyses: [
        { command: ".tran 10u 10m\n.options method=gear", shown: ["V(/out)"], measures: [{ expr: "RMS P(R1)", format: "4~W" }], tab: 1 },
        { command: ".ac dec 10 1 100Meg", shown: ["V(/out)"], measures: [], tab: 2 },
      ],
      own: ["V(/in)+6"],
    });
    expect(readWorkbook("")).toBeNull();
    expect(readWorkbook('{"tabs": 3}')).toBeNull();
  });
  test("written: what KiCad has beyond this stays", () => {
    const { analyses, own } = readWorkbook(text)!;
    const saved = analyses.map((a): Saved => ({ ...a, currents: true, signals: a.shown.map((id) => ({ id, measure: "V", color: "#257de0" })) }));
    saved[0].signals.push({ id: "P(R1)", measure: "P", color: "#f47230" });
    const written = JSON.parse(writeWorkbook(text, saved, own));
    const [tran, ac, fft] = written.tabs;
    expect(tran.traces).toEqual([book.tabs[1].traces![0], { color: "rgb(244, 114, 48)", signal: "P(R1)", trace_type: 272 }]);
    expect([tran.legend, tran.measurements, tran.commands]).toEqual([book.tabs[1].legend!, book.tabs[1].measurements!, book.tabs[1].commands]);
    expect(ac.traces).toEqual(book.tabs[2].traces!);
    expect(fft).toEqual(book.tabs[0]);
    expect([written.version, written.more, written.user_defined_signals]).toEqual([8, "kept", own]);
  });
  test("a new one", () => {
    const written = JSON.parse(writeWorkbook("", [{ command: ".ac dec 10 1 1Meg", shown: ["V(/out)"], measures: [{ expr: "MAX VDB(/out)" }], currents: false, signals: [{ id: "V(/out)", measure: "V", color: "#257de0" }] }], []));
    expect(written.version).toBe(6);
    expect(written.tabs[0]).toMatchObject({ analysis: "AC", commands: [".ac dec 10 1 1Meg", ".kicad adjustpaths", ".save all"], measurements: [{ expr: "MAX VDB(/out)", format: "3~" }] });
    expect(written.tabs[0].traces.map((t: { signal: string; trace_type: number }) => [t.signal, t.trace_type])).toEqual([["V(/out) (gain)", 0x409], ["V(/out) (phase)", 0x405]]);
  });
});
