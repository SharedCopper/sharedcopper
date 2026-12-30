// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Running the circuit: what is recorded of it, which signals are shown, and their numbers on the way to the page while the
// run goes on. main.ts draws the window of it.

import ngspice from "@sharedcopper/ngspice";
import type { App } from "@sharedcopper/plugin";
import type { Circuit, Schematic } from "@sharedcopper/plugin/design";
import { guess, parse, problems, start, write, type Kind, type Setup } from "./analysis";
import { Engine, SpiceError } from "./engine";
import { find, polar, present, signalsOf, values, type Signal } from "./signals";

/** A run is worked on for so long before the messages of the person are read, and its curves grow, ms. */
const SLICE_MS = 80;
/** A run that took less is done again by itself when the schematic changes, ms. */
const QUICK_MS = 2000;
/** The page draws what is new before what is old goes, ms. */
const LET_GO_MS = 300;

const pause = () => new Promise((resolve) => setTimeout(resolve));

/** What ngspice's plot of an analysis is called: "tran1". */
const PLOT: Record<Kind, RegExp> = { tran: /^tran/, ac: /^ac/, dc: /^dc/, op: /^op/, noise: /^noise/, other: /^(?!const)/ };

/** One run, and its results. */
export interface Run {
  readonly id: number;
  readonly setup: Setup;
  readonly circuit: Circuit;
  engine: Engine | null;
  state: "running" | "done" | "stopped" | "failed";
  /** 0 to 1; null: ngspice doesn't say. */
  progress: number | null;
  /** The name of its results in ngspice, and of what is in them (lower case). */
  plot: string;
  vectors: Set<string>;
  /** What the x axis has. */
  scale: string;
  points: number;
  /** What can be shown of it. */
  signals: Signal[];
  /** How much of each curve the page has, by its name there. */
  readonly sent: Map<string, number>;
  took: number;
}

export interface Shown {
  id: string;
  /** Its place among the colors. */
  slot: number;
}

export class Simulator {
  setup = start();
  /** The person has chosen what to run, so it isn't the project's any more. */
  own = false;
  shown: Shown[] = [];
  circuit: Circuit | null = null;
  signals: Signal[] = [];
  /** The run whose curves are shown; while another begins, still the last one. */
  run: Run | null = null;
  running: Run | null = null;
  /** Why it can't run or didn't, for the person. */
  errors: string[] = [];
  notes: string[] = [];
  /** The schematic is another one than the results are of. */
  stale = false;
  log: string[] = [];
  private wasm: Promise<WebAssembly.Module> | null = null;
  /** The last one that was asked for: an older one ends when it sees that. */
  private wanted = 0;
  private sending = Promise.resolve();
  private checking = false;

  constructor(
    private readonly app: App,
    private readonly schematic: Schematic,
    private readonly update: () => void,
  ) {}

  /** Take in the circuit, and what the project says about simulating it. */
  async open(kept: { setup?: Setup; shown?: string[] } | null) {
    void this.engine().catch(() => undefined);
    this.circuit = await this.schematic.circuit();
    this.signals = signalsOf(this.circuit);
    let shown = kept?.shown ?? [];
    if (kept?.setup) {
      this.setup = merge(start(), kept.setup);
      this.own = true;
    } else {
      const tab = readWorkbook(this.circuit.workbook);
      if (!(tab && parse(tab.command, this.setup)) && !parse(this.circuit.command, this.setup)) guess(this.circuit.netlist, this.setup);
      if (!kept?.shown && tab) shown = tab.signals;
    }
    for (const id of shown) {
      const s = find(this.signals, id);
      if (s && !this.shown.some((o) => o.id === s.id)) this.shown.push({ id: s.id, slot: this.free() });
    }
    if (!shown.length) this.suggest();
    this.look(this.circuit);
    this.update();
  }

  /** The first signals to show, where nobody picked any: what goes in and what comes out, if their names say so. */
  private suggest() {
    const all = this.signals.filter((s) => s.measure === "V" && !/^V\(net-/i.test(s.label));
    const varied = all.filter((s) => !/^V\((v(cc|dd|ee|ss|bat|bus)\d*|[-+].*|\d+v\d*)\)$/i.test(s.label));
    const named = varied.length ? varied : all;
    const told = named.filter((s) => /\b_?(in|out|input|output|vin|vout)\d*\b/i.test(s.label));
    for (const s of (told.length ? told : named).slice(0, 3)) this.shown.push({ id: s.id, slot: this.free() });
  }

  private engine() {
    this.wasm ??= this.app.file("ngspice.wasm").then((b) => WebAssembly.compile(b));
    this.wasm.catch(() => (this.wasm = null));
    return this.wasm;
  }

  /** What KiCad says about the circuit. */
  private look(circuit: Circuit) {
    this.errors = circuit.problems.filter((p) => p.severity === "error").map((p) => p.text);
    this.notes = circuit.problems.filter((p) => p.severity === "warning").map((p) => p.text);
    if (!circuit.items.length) this.errors.push("Nothing on the sheets has a simulation model yet.");
    else if (!circuit.items.some((i) => i.pins.some((p) => /^(0|gnd)$/i.test(p.node)))) this.errors.push("The circuit has no ground. Connect a GND symbol to it: every voltage is measured from there.");
  }

  get ready() {
    return !Object.keys(problems(this.setup)).length;
  }

  /** The lowest color that no shown signal has. */
  private free() {
    let slot = 0;
    while (this.shown.some((s) => s.slot === slot)) slot++;
    return slot;
  }

  /** Show @a id, or don't any more. */
  toggle(id: string) {
    const at = this.shown.findIndex((s) => s.id === id);
    if (at >= 0) this.shown.splice(at, 1);
    else this.shown.push({ id, slot: this.free() });
    if (this.run && at < 0) void this.send(this.run).then(this.update);
    this.update();
  }

  stop() {
    this.wanted++;
    if (!this.running) return;
    this.running.state = "stopped";
    this.finish(this.running);
    this.update();
  }

  /** Run the circuit as it is now. */
  async start(quietly = false) {
    this.stop();
    const id = ++this.wanted;
    const over = () => id !== this.wanted;
    const setup = structuredClone(this.setup);
    this.stale = false;
    const starting: Run = { id, setup, circuit: this.circuit!, engine: null, state: "running", progress: null, plot: "", vectors: new Set(), scale: "", points: 0, signals: this.signals, sent: new Map(), took: 0 };
    this.running = starting;
    if (!quietly) this.errors = [];
    this.update();
    try {
      const wasm = await this.engine();
      for (const currents of [true, false]) {
        const circuit = await this.schematic.circuit({ command: write(setup), currents });
        if (over()) return;
        const run: Run = { ...starting, circuit, sent: new Map() };
        this.running = run;
        this.circuit = circuit;
        this.signals = signalsOf(circuit);
        this.look(circuit);
        if (this.errors.length) return this.fail(run);
        run.engine = await Engine.start(ngspice, wasm);
        try {
          await this.go(run, over);
          return;
        } catch (e) {
          if (over()) return;
          if (!(e instanceof SpiceError)) throw e;
          // ngspice can't measure currents where digital parts are
          if (currents && run.engine.log.some((l) => /probe alli.*digital|digital.*probe alli/i.test(l.text))) continue;
          this.keepLog(run);
          this.errors = explain(run.engine.log, run.circuit, e.message);
          return this.fail(run);
        }
      }
    } catch (e) {
      if (over()) return;
      this.errors = [(e as Error).message];
      this.fail(this.running!);
    }
  }

  private fail(run: Run) {
    run.state = "failed";
    this.finish(run);
    this.update();
  }

  private keepLog(run: Run) {
    this.log = run.engine!.log.map((l) => l.text).filter((l) => l.trim());
  }

  private async go(run: Run, over: () => boolean) {
    const engine = run.engine!;
    const began = performance.now();
    engine.load(run.circuit, run.circuit.compatibility);
    if (/\.probe alli/i.test(run.circuit.netlist) === false && !run.circuit.items.every((i) => !i.pins.length)) this.notes.push("Currents aren't recorded: the simulator can't measure them in a circuit with digital parts.");
    for (let more = true; more; ) {
      more = engine.run(SLICE_MS);
      run.took = performance.now() - began;
      run.progress = engine.progress();
      this.take(run);
      // (A plot begins to be one with its second point)
      if (more && run.points > 1) {
        await this.send(run);
        if (over()) return;
        this.show(run);
      }
      await pause();
      if (over()) return;
    }
    if (!run.points) throw new SpiceError("The simulation gave no results");
    run.state = "done";
    this.keepLog(run);
    await this.send(run);
    if (over()) return;
    this.finish(run);
    this.show(run);
  }

  /** What there is of the results by now. */
  private take(run: Run) {
    const engine = run.engine!;
    const plots = engine.plots().filter((p) => PLOT[run.setup.kind].test(p) && p !== "const");
    // (The noise has two: its spectra, and their sums)
    const plot = run.setup.kind === "noise" ? plots.find((p) => engine.vectors(p).some((v) => /onoise_spectrum/i.test(v))) : plots.includes(engine.plot()) ? engine.plot() : plots[0];
    if (!plot) return;
    const names = engine.vectors(plot).map((n) => n.toLowerCase());
    if (plot !== run.plot || names.length !== run.vectors.size) {
      run.plot = plot;
      run.vectors = new Set(names);
      run.scale = names.find((n) => /^(time|frequency|\S+-sweep)$/.test(n)) ?? names[0] ?? "";
      const { kind } = run.setup;
      const known = this.signals.filter((s) => present(s, run.vectors) && !(s.measure === "P" && kind === "ac"));
      if (kind === "noise") {
        run.signals = [
          { id: "onoise", measure: "noise", label: "Output noise", names: ["onoise_spectrum"] },
          { id: "inoise", measure: "noise", label: "Input noise", names: ["inoise_spectrum"] },
        ];
      } else if (known.length) run.signals = known;
      else run.signals = names.filter((n) => n !== run.scale).map((n) => ({ id: n, measure: "other", label: n, names: [n] }));
    }
    run.points = run.scale ? (engine.vector(plot, run.scale)?.real.length ?? 0) : 0;
  }

  /** The signals of @a run that are shown. */
  visible(run: Run): { signal: Signal; slot: number }[] {
    if (run.setup.kind === "noise") return run.signals.map((signal, slot) => ({ signal, slot }));
    return this.shown.flatMap(({ id, slot }) => {
      const signal = run.signals.find((s) => s.id === id);
      return signal ? [{ signal, slot }] : [];
    });
  }

  /** The page's names for the curves of @a signal in @a run. */
  curve = (run: Run, signal: Signal | null, part = "") => `${run.id} ${part} ${signal?.id ?? "x"}`;

  /** Give the page what it hasn't of the curves that are shown. */
  private send(run: Run): Promise<void> {
    this.sending = this.sending
      .then(async () => {
        const { engine } = run;
        if (!engine || !run.points || run.setup.kind === "op") return;
        const give = async (name: string, numbers: Float64Array, from: number) => {
          if (!numbers.length && run.sent.has(name)) return;
          await this.app.numbers(name, numbers, from);
          run.sent.set(name, from + numbers.length);
        };
        const from = (name: string) => run.sent.get(name) ?? 0;
        const x = this.curve(run, null);
        for (const { signal } of this.visible(run)) {
          if (run.setup.kind === "ac") {
            // (A phase goes on from the one before it, and there are few points: all of them, each time)
            const v = values(engine, run.plot, run.vectors, signal);
            if (!v || from(this.curve(run, signal, "dB")) === v.real.length) continue;
            const { size, phase } = polar(v);
            await give(this.curve(run, signal, "dB"), size, 0);
            await give(this.curve(run, signal, "deg"), phase, 0);
          } else {
            const name = this.curve(run, signal);
            const v = values(engine, run.plot, run.vectors, signal, from(name));
            if (v) await give(name, v.real, from(name));
          }
        }
        const scale = engine.vector(run.plot, run.scale, from(x));
        if (scale) await give(x, scale.real, from(x));
      })
      .catch((e) => {
        this.notes = [(e as Error).message];
      });
    return this.sending;
  }

  /** @a run is the one that is shown now. */
  private show(run: Run) {
    const before = this.run;
    if (before !== run) {
      this.run = run;
      if (before) {
        before.engine = null;
        const names = [...before.sent.keys()];
        if (names.length) setTimeout(() => void this.app.forget(names), LET_GO_MS);
      }
    }
    this.update();
  }

  /** (One that was stopped has results, too, up to there) */
  private finish(run: Run) {
    if (this.running === run || this.running?.id === run.id) this.running = null;
    if (run.state === "stopped" && run.points > 1 && this.run === run) this.notes.push("Stopped before its end.");
  }

  /** The schematic has changed. */
  async changed() {
    if (this.checking) return;
    this.checking = true;
    try {
      const last = this.run;
      const circuit = await this.schematic.circuit(last ? { command: write(last.setup), currents: /\.probe alli/i.test(last.circuit.netlist) } : {});
      if (this.running) return;
      if (last && circuit.netlist === last.circuit.netlist && JSON.stringify(circuit.files) === JSON.stringify(last.circuit.files)) {
        this.stale = false;
        return this.update();
      }
      this.circuit = circuit;
      this.signals = signalsOf(circuit);
      this.look(circuit);
      if (last?.state === "done" && last.took < QUICK_MS && !this.errors.length) {
        const setup = this.setup;
        this.setup = last.setup;
        const again = this.start(true);
        this.setup = setup;
        return await again;
      }
      this.stale = !!last;
      this.update();
    } finally {
      this.checking = false;
    }
  }
}

/** @a kept over @a fresh, for what has the same type there (it may be from an older version). */
function merge<T extends object>(fresh: T, kept: object): T {
  for (const [k, v] of Object.entries(fresh)) {
    const was = (kept as Record<string, unknown>)[k];
    if (v !== null && typeof v === "object") Object.assign(fresh, { [k]: merge(v, typeof was === "object" && was ? was : {}) });
    else if (typeof was === typeof v || (typeof was === "number" && v === null) || (was === null && typeof v === "number")) Object.assign(fresh, { [k]: was });
  }
  return fresh;
}

/** The first tab of a KiCad workbook: what it runs, and what it shows. */
function readWorkbook(text: string): { command: string; signals: string[] } | null {
  try {
    const { tabs } = JSON.parse(text) as { tabs?: { commands?: string[]; traces?: { signal?: string }[] }[] };
    const tab = tabs?.find((t) => t.commands?.length);
    return tab ? { command: tab.commands!.join("\n"), signals: [...new Set((tab.traces ?? []).flatMap((t) => (t.signal ? [t.signal] : [])))] } : null;
  } catch {
    // (No workbook)
    return null;
  }
}

/** Why it failed, from what ngspice said: the lines that say something, in the names of the sheets where they have one. */
function explain(log: { text: string; error: boolean }[], circuit: Circuit, otherwise: string): string[] {
  const names = new Map(circuit.nets.map((n) => [n.node.toLowerCase(), n.name.replace(/^\//, "")]));
  const net = (node: string) => names.get(node.toLowerCase()) ?? node;
  const said: string[] = [];
  for (const { text } of log) {
    const singular = /singular matrix:\s*check node\s+(\S+)/i.exec(text);
    if (singular) said.push(`${net(singular[1])} has no path for direct current to ground, or is in a loop of voltage sources. A large resistor from it to ground often helps.`);
    else if (/timestep too small/i.test(text)) {
      const at = /trouble with (?:node|instance)?\s*"?([^"\s]+)"?/i.exec(text);
      said.push(`The simulator couldn't follow the circuit any further${at ? `, near ${net(at[1])}` : ""}: something in it switches too abruptly. Shorter time steps, or slower edges at its sources, often help.`);
    } else if (/\berror\b|\bunknown\b|can't|cannot|could not|no such|not found|undefined|unable/i.test(text) && !/^\s*(warning|note)/i.test(text)) said.push(text.trim());
  }
  return said.length ? [...new Set(said)].slice(0, 5) : [otherwise];
}
