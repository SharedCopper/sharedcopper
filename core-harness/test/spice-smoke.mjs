// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The simulator's engine (core-harness/spice, plugins/simulator/src/engine.ts) in Node: each analysis against what theory
// says, the code models, model files, errors, and that a run cut into slices gives what an uncut one does. With --native
// (an ngspice_con of the same version) each circuit's results are compared with that one's too.
//
//   node spice-smoke.mjs --engine <ngspice.mjs> [--native <ngspice_con>] [--only <regex>] [--out <dir>]

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Engine, Quantity } from "../../plugins/simulator/src/engine.ts";

const { values: args } = parseArgs({ options: { engine: { type: "string" }, native: { type: "string" }, only: { type: "string", default: "." }, out: { type: "string", default: "build/spice-smoke" } } });
const path = resolve(args.engine);
const factory = (await import(pathToFileURL(path).href)).default;
const wasm = await WebAssembly.compile(readFileSync(path.replace(/\.mjs$/, ".wasm")));

let failed = 0;
const said = [];
function check(id, what, ok, detail = "") {
  said.push({ id, what, ok: !!ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${id}  ${what}${detail ? `  (${detail})` : ""}`);
}
const near = (a, b, rel = 1e-3, abs = 1e-12) => Math.abs(a - b) <= Math.max(abs, rel * Math.max(Math.abs(a), Math.abs(b)));

/** Run a circuit in slices of @a slice ms (0: uncut). */
async function simulate(netlist, { files = {}, directory = "/p", compatibility, slice = 0, commands = [] } = {}) {
  const engine = await Engine.start(factory, wasm);
  engine.load({ netlist, directory, files }, compatibility);
  let slices = 1;
  while (engine.run(slice)) slices++;
  for (const c of commands) {
    engine.command(c);
    while (engine.run(slice)) slices++;
  }
  return { engine, slices, at: (name, plot = engine.plot()) => engine.vector(plot, name) };
}
/** The value of @a v over @a x at @a at, between two points. */
function valueAt(x, v, at) {
  let i = x.findIndex((t) => t >= at);
  if (i < 1) i = 1;
  const f = (at - x[i - 1]) / (x[i] - x[i - 1]);
  return v[i - 1] + f * (v[i] - v[i - 1]);
}

const RC = `.title rc
V1 in 0 PULSE(0 5 0 1n 1n 1 2)
R1 in out 1k
C1 out 0 1u
.save all
.probe alli
.tran 10u 5m
.end`;

const tests = {
  async S1() {
    const { at, engine } = await simulate(RC);
    const [t, out, i] = [at("time"), at("out"), at("r1#branch")];
    check("S1", "a transient: an RC charges as it should", near(valueAt(t.real, out.real, 1e-3), 5 * (1 - Math.exp(-1)), 2e-3), `${valueAt(t.real, out.real, 1e-3).toFixed(4)} V after RC`);
    check("S1", "its vectors say what they are", t.quantity === Quantity.time && out.quantity === Quantity.voltage && i?.quantity === Quantity.current, engine.vectors(engine.plot()).join(" "));
    check("S1", "the current through a resistor", i && near(valueAt(t.real, i.real, 1e-3), (5 * Math.exp(-1)) / 1000, 5e-3));
  },
  async S2() {
    const { at } = await simulate(`.title ac
V1 in 0 DC 0 AC 1
R1 in out 1k
C1 out 0 1u
.ac dec 20 1 1meg
.end`);
    const [f, out] = [at("frequency"), at("out")];
    const gain = out.real.map((re, i) => Math.hypot(re, out.imaginary[i]));
    check("S2", "AC: 3 dB down at the corner", near(valueAt(f.real, gain, 1 / (2 * Math.PI * 1e-3)), Math.SQRT1_2, 5e-3), `${f.real.length} points`);
  },
  async S3() {
    const { at } = await simulate(`.title dc
V1 in 0 0
R1 in d 1k
D1 d 0 DMOD
.model DMOD D(IS=1e-14 N=1)
.dc V1 0 5 0.1
.end`);
    const [v, d] = [at("v-sweep"), at("d")];
    check("S3", "a DC sweep over a diode", v.real.length === 51 && d.real[50] > 0.65 && d.real[50] < 0.75, `${d.real[50].toFixed(3)} V at 5 V`);
  },
  async S4() {
    const { at, engine } = await simulate(`.title op
V1 in 0 10
R1 in mid 1k
R2 mid 0 3k
.op
.end`);
    check("S4", "an operating point", near(at("mid").real[0], 7.5, 1e-6) && near(at("v1#branch").real[0], -2.5e-3, 1e-6), engine.plot());
  },
  async S5() {
    const { engine } = await simulate(`.title noise
V1 in 0 DC 0 AC 1
R1 in out 1k
R2 out 0 1k
.noise v(out) V1 dec 10 1 100k
.end`);
    const plot = engine.plots().find((p) => p.startsWith("noise") && engine.vectors(p).includes("onoise_spectrum"));
    const v = plot && engine.vector(plot, "onoise_spectrum");
    // (500 ohm at 27 °C: the square root of 4kTR)
    check("S5", "noise of a divider", v && near(v.real[0], Math.sqrt(4 * 1.380649e-23 * 300.15 * 500), 5e-3), plot);
  },
  async S6() {
    const { at } = await simulate(`.title poly
V1 a 0 2
V2 b 0 3
E1 out 0 POLY(2) (a,0) (b,0) 0 0 0 0 1
R1 out 0 1k
.op
.end`);
    check("S6", "a POLY source (an XSPICE code model): 2 V x 3 V", near(at("out").real[0], 6, 1e-6));
  },
  async S7() {
    const { engine, at } = await simulate(`.title digital
V1 a 0 PULSE(0 5 1u 1n 1n 1u 4u)
V2 b 0 5
abridge1 [a b] [da db] adc1
.model adc1 adc_bridge(in_low=1 in_high=2)
anand [da db] dy nand1
.model nand1 d_nand(rise_delay=10n fall_delay=10n)
abridge2 [dy] [y] dac1
.model dac1 dac_bridge(out_low=0 out_high=5)
R1 y 0 10k
.tran 1n 8u
.end`);
    const [t, y] = [at("time"), at("y")];
    check("S7", "a digital gate between bridges", near(valueAt(t.real, y.real, 0.5e-6), 5) && Math.abs(valueAt(t.real, y.real, 1.5e-6)) < 1e-6 && near(valueAt(t.real, y.real, 3e-6), 5), `${engine.vectors(engine.plot()).length} vectors`);
  },
  async S8() {
    const files = { "/p/models/top.lib": '* top\n.include "sub/half.lib"\n.subckt quarter in out\nX1 in m half\nX2 m out half\n.ends\n', "/p/models/sub/half.lib": ".subckt half in out\nE1 out 0 in 0 0.5\n.ends\n" };
    const { at } = await simulate(`.title include\n.include "/p/models/top.lib"\nV1 in 0 8\nXU1 in out quarter\nR1 out 0 1k\n.op\n.end`, { files });
    check("S8", "a model file that includes another beside it", near(at("out").real[0], 2, 1e-6));
  },
  async S9() {
    const files = { "/p/state.in": "0 0s 0s -> 1\n1 1s 0s -> 0\n".replaceAll("->", "0 ->"), "/p/wave.txt": "0 0\n1e-3 1\n2e-3 3\n" };
    const { at } = await simulate(`.title data file\nA1 %v([out]) src\n.model src filesource (file="wave.txt" amploffset=[0] amplscale=[1])\nR1 out 0 1k\n.tran 10u 2m\n.end`, { files });
    check("S9", "a model that reads a file of the project", near(valueAt(at("time").real, at("out").real, 1.5e-3), 2, 2e-2), `${valueAt(at("time").real, at("out").real, 1.5e-3)} V`);
  },
  async S10() {
    const lt = "V1 in 0 1\nD1 in out MYD\nR1 out 0 1k\n.model MYD D(Ron=1 Roff=1Meg Vfwd=0.4)\n.op\n.end";
    const { at } = await simulate(`.title lt\n${lt}`, { compatibility: "ltspice" });
    check("S10", "a model in LTspice's dialect", near(at("out").real[0], 0.6 / 1.001, 5e-2), `${at("out").real[0].toFixed(4)} V`);
  },
  async S11() {
    // A switching converter: thousands of steps, cut into slices of a millisecond
    const boost = `.title boost
V1 in 0 5
L1 in sw 10u
S1 sw 0 g 0 SMOD
V2 g 0 PULSE(0 5 0 10n 10n 1u 2u)
D1 sw out DMOD
C1 out 0 10u
R1 out 0 50
.model SMOD SW(VT=2.5 RON=0.05 ROFF=1Meg)
.model DMOD D(IS=1e-9 RS=0.05)
.tran 20n 600u
.end`;
    const whole = await simulate(boost);
    const cut = await simulate(boost, { slice: 1 });
    const [a, b] = [whole.at("out").real, cut.at("out").real];
    check("S11", "a run in slices gives exactly what an uncut one does", cut.slices > 3 && a.length === b.length && a.every((v, i) => v === b[i]), `${cut.slices} slices, ${a.length} points, ${a.at(-1).toFixed(3)} V`);
  },
  async S17() {
    const both = `.title both
V1 in 0 DC 1 AC 1 PULSE(0 5 0 1n 1n 1u 2u)
${Array.from({ length: 40 }, (_, i) => `R${i} ${i || "in"} ${i + 1} 1k\nC${i} ${i + 1} 0 10p\nD${i} ${i + 1} 0 DM`).join("\n")}
.model DM D(IS=1e-12 CJO=2p)
.op
.ac dec 200 1 1g
.tran 5n 40u
.end`;
    const whole = await simulate(both);
    const cut = await simulate(both, { slice: 1 });
    const plots = cut.engine.plots();
    const same = plots.every((p) => cut.engine.vectors(p).every((n) => p === "const" || cut.at(n, p).real.every((v, i) => v === whole.at(n, p)?.real[i])));
    check("S17", "several analyses in slices: each once, with the same results", plots.join() === whole.engine.plots().join() && same, `${cut.slices} slices, ${plots.join(" ")}`);
  },
  async S12() {
    const engine = await Engine.start(factory, wasm);
    engine.load({ netlist: RC.replace("5m", "50"), directory: "/p", files: {} });
    const seen = [];
    try {
      while (engine.run(30) && seen.length < 8) seen.push(engine.progress());
    } catch (e) {
      check("S12", e.message, false, engine.log.slice(-6).map((l) => l.text).join(" | "));
    }
    check("S12", "it says how far it is, and can be left there", seen.length === 8 && seen.at(-1) > 0 && seen.every((p, i) => !i || p >= seen[i - 1]), seen.map((p) => p?.toFixed(3)).join(" "));
    const part = engine.vector(engine.plot(), "out");
    const more = engine.vector(engine.plot(), "out", part.real.length - 2);
    check("S12", "and what it has by then can be read, all or the end of it", part.real.length > 100 && more.real.length === 2 && more.real[1] === part.real.at(-1), `${part.real.length} points`);
  },
  async S13() {
    const wrong = async (netlist) => {
      const engine = await Engine.start(factory, wasm);
      try {
        engine.load({ netlist, directory: "/p", files: {} });
        engine.run(0);
        return { why: "", log: engine.log };
      } catch (e) {
        return { why: e.message, log: engine.log.map((l) => l.text).join("\n") };
      }
    };
    const missing = await wrong(".title x\nV1 a 0 1\nQ1 a a 0 NOMODEL\n.op\n.end");
    check("S13", "a model that isn't there", missing.why && /nomodel/i.test(missing.log), missing.why);
    const include = await wrong('.title x\n.include "/p/gone.lib"\nV1 a 0 1\nR1 a 0 1k\n.op\n.end');
    check("S13", "a file that isn't there", include.why && /gone\.lib/.test(include.log), include.why);
    const singular = await wrong(".title x\nV1 a 0 1\nV2 a 0 2\nR1 a 0 1k\n.op\n.end");
    check("S13", "two sources that disagree", singular.why && /singular/i.test(singular.log), singular.why);
    const { at } = await simulate(RC);
    check("S13", "the next circuit is none the worse for it", at("out").real.length > 100);
  },
  async S14() {
    const { at, engine } = await simulate(".title tune\nV1 in 0 10\nR1 in mid 1k\nR2 mid 0 1k\n.op\n.end", { commands: ["alter @r2[resistance]=3k"] });
    check("S14", "a value changed without loading the circuit again", near(at("mid").real[0], 7.5, 1e-6) && near(engine.vector("op1", "mid").real[0], 5, 1e-6), engine.plots().join(" "));
  },
  async S15() {
    const { engine } = await simulate(".title fft\nV1 a 0 SIN(0 1 1k)\nR1 a 0 1k\n.tran 1u 10m\n.end");
    engine.command("linearize a");
    engine.command("fft a");
    const plot = engine.plots().find((p) => p.startsWith("sp"));
    const [f, a] = [engine.vector(plot, "frequency").real, engine.vector(plot, "a")];
    const gain = a.real.map((re, i) => Math.hypot(re, a.imaginary[i]));
    const top = gain.indexOf(Math.max(...gain));
    check("S15", "a spectrum", near(f[top], 1000, 5e-2) && near(gain[top], 1, 5e-2), `${gain[top].toFixed(3)} V at ${f[top].toFixed(0)} Hz`);
  },
  async S16() {
    const { at } = await simulate(".title s\nV1 in 0 DC 0 AC 1 PORTNUM 1 Z0 50\nR1 in out 50\nV2 out 0 DC 0 AC 0 PORTNUM 2 Z0 50\n.sp lin 11 1meg 10meg\n.end");
    const s21 = at("s_2_1");
    check("S16", "S parameters: 50 ohm in a 50 ohm line", s21 && near(Math.hypot(s21.real[0], s21.imaginary[0]), 2 / 3, 1e-3), s21 && Math.hypot(s21.real[0], s21.imaginary[0]).toFixed(4));
  },
};

const only = new RegExp(args.only);
for (const [id, test] of Object.entries(tests)) {
  if (!only.test(id)) continue;
  try {
    await test();
  } catch (e) {
    check(id, "threw", false, `${e.stack?.split("\n").slice(0, 3).join(" ") ?? e}`);
  }
}

// ---- The same circuits in the native ngspice
if (args.native && only.test("N")) {
  mkdirSync(args.out, { recursive: true });
  const circuits = {
    amplifier: `.title amplifier
VCC vcc 0 12
V1 in 0 DC 0 AC 1 SIN(0 10m 1k)
C1 in b 10u
R1 vcc b 47k
R2 b 0 10k
RC vcc c 4.7k
RE e 0 1k
CE e 0 100u
Q1 c b e QN
.model QN NPN(IS=1e-14 BF=200 VAF=100 CJE=10p CJC=4p TF=0.4n)
.tran 5u 5m
.end`,
    inverter: `.title inverter
VDD d 0 3.3
V1 in 0 PULSE(0 3.3 1n 0.1n 0.1n 5n 10n)
M1 out in d d PM W=20u L=1u
M2 out in 0 0 NM W=10u L=1u
C1 out 0 50f
.model NM NMOS(LEVEL=1 VTO=0.7 KP=110u LAMBDA=0.04 TOX=15n CGSO=0.2n CGDO=0.2n)
.model PM PMOS(LEVEL=1 VTO=-0.8 KP=40u LAMBDA=0.05 TOX=15n CGSO=0.2n CGDO=0.2n)
.tran 0.05n 30n 0 5p
.end`,
    ladder: `.title ladder\nV1 n0 0 DC 0 AC 1\n${Array.from({ length: 60 }, (_, i) => `R${i} n${i} n${i + 1} ${100 + i}\nC${i} n${i + 1} 0 ${1 + (i % 7)}n`).join("\n")}\n.ac dec 10 10 10meg\n.end`,
    line: ".title line\nV1 a 0 PULSE(0 1 0 1n 1n 20n 60n)\nR1 a b 50\nT1 b 0 c 0 Z0=50 TD=5n\nR2 c 0 75\n.tran 0.1n 100n\n.end",
  };
  for (const [name, netlist] of Object.entries(circuits)) {
    const { engine } = await simulate(netlist);
    const plot = engine.plot();
    const names = engine.vectors(plot);
    const file = resolve(args.out, `${name}.cir`);
    const raw = resolve(args.out, `${name}.raw`).replaceAll("\\", "/");
    writeFileSync(file, netlist.replace(/\.end$/, `.control\nset filetype=ascii\nset numdgt=15\nrun\nwrite ${raw} all\nquit\n.endc\n.end\n`));
    spawnSync(args.native, ["-b", file], { timeout: 60_000, windowsHide: true });
    const theirs = readRaw(readFileSync(raw, "latin1"));
    let worst = 0;
    const x = names.find((n) => theirs.names[0] === n) ?? "time";
    const ours = engine.vector(plot, x);
    // (The time steps differ in the last digits, so values are compared at the native ones' times)
    // (and the currents of a switching circuit ring from step to step, in both)
    for (const [i, theirName] of theirs.names.entries()) {
      if (name === "inverter" && theirName.startsWith("i(")) continue;
      const v = engine.vector(plot, theirName.replace(/^v\((.*)\)$/, "$1").replace(/^i\((.*)\)$/, "$1#branch"));
      if (!v || !i) continue;
      const most = Math.max(1e-12, ...theirs.rows.map((r) => Math.hypot(...r[i])));
      for (const r of theirs.rows) {
        const at = r[0][0];
        const d = Math.hypot(valueAt(ours.real, v.real, at) - r[i][0], (v.imaginary ? valueAt(ours.real, v.imaginary, at) : 0) - (r[i][1] ?? 0));
        worst = Math.max(worst, d / most);
      }
    }
    check("N", `${name}: as the native ngspice has it`, worst < 5e-3 && theirs.names.length === names.length, `${names.length} vectors, ${ours.real.length} and ${theirs.rows.length} points, at most ${(worst * 100).toExponential(1)}% apart`);
  }
}

/** An ASCII raw file: its vectors' names, and rows of [real, imaginary?]. */
function readRaw(text) {
  const [head, body] = text.split(/^Values:\r?\n/m);
  const names = [...head.matchAll(/^\t\d+\t(\S+)\t/gm)].map((m) => m[1].toLowerCase());
  const numbers = body.trim().split(/\s+/);
  const rows = [];
  for (let i = 0; i < numbers.length; ) {
    i++;
    rows.push(names.map(() => numbers[i++].split(",").map(Number)));
  }
  return { names, rows };
}

mkdirSync(args.out, { recursive: true });
writeFileSync(join(args.out, "results.json"), JSON.stringify(said, null, 2));
console.log(`${said.length - failed} of ${said.length} passed`);
process.exit(failed ? 1 : 0);
