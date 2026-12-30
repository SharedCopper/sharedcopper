// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One analysis of the circuit: what is recorded of it, which signals are shown and measured, and their numbers on the way
// to the page while a run goes on. main.ts has the window, with one of these for each analysis.

import ngspice from "@sharedcopper/ngspice";
import type { App } from "@sharedcopper/plugin";
import type { Circuit, Schematic } from "@sharedcopper/plugin/design";
import { guess, parse, problems, start, write, type Kind, type Setup } from "./analysis";
import { Engine, SpiceError } from "./engine";
import { fault, labelled, measureOf, measuring, parts, toSpice, withNodes } from "./expression";
import { find, polar, present, signalsOf, values, type Signal } from "./signals";
import { commands, follow, left, tuned, written, type Tuned } from "./tuning";
import { readWorkbook, type Measurement } from "./workbook";

/** A run is worked on for so long before the messages of the person are read, and its curves grow, ms. */
const SLICE_MS = 80;
/** A run that took less is done again by itself when the schematic changes, ms. */
const QUICK_MS = 2000;
/** A run that took less is done again and again while a value is turned, ms. */
const LIVE_MS = 700;
/** Another one waits until the value has been still for so long, ms. */
const STILL_MS = 400;
/** A run that nobody asked for is shown to be one after this, ms. */
const QUIET_MS = 500;
/** The page draws what is new before what is old goes, ms. */
const LET_GO_MS = 300;

const pause = () => new Promise((resolve) => setTimeout(resolve));

/** @a setup for ngspice: what is typed as a command there may have the nets' names. */
export const command = (setup: Setup, signals: Signal[]) => write({ ...setup, other: withNodes(setup.other, signals), more: withNodes(setup.more, signals) });

/** What ngspice's plot of an analysis is called: "tran1". */
const PLOT: Record<Kind, RegExp> = { tran: /^tran/, ac: /^ac/, dc: /^dc/, op: /^op/, noise: /^noise/, other: /^(?!const)/ };

/** A measurement's value, or why it has none. */
export type Measured = { value: number; unit?: string } | { problem: string };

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
  /** What can be shown of it, but for somebody's own. */
  signals: Signal[];
  /** Those, by their texts, or why there is none; and the measurements. Both once the run has ended. */
  readonly own: Map<string, Signal | string>;
  readonly measured: Map<string, Measured>;
  /** So many vectors were made for those. */
  made: number;
  /** How much of each curve the page has, by its name there. */
  readonly sent: Map<string, number>;
  took: number;
  readonly began: number;
  /** Nobody asked for it: a value was turned, or the schematic changed. */
  readonly quiet: boolean;
  /** What the simulator was told of the values that are turned; "": it has the sheets' values. */
  readonly turned: string;
  /** It is only there to be seen behind the one with the turned values. */
  readonly behind: boolean;
}

/** What a run is started with, other than what the person has chosen. */
interface How {
  quiet?: boolean;
  setup?: Setup;
  /** It has been read already. */
  circuit?: Circuit;
  behind?: boolean;
}

export interface Shown {
  id: string;
  /** Its place among the colors. */
  slot: number;
}

/** An analysis as a project or a browser keeps it. */
export interface Kept {
  setup: Setup;
  /** The signals, by their ids. */
  shown: string[];
  measures: Measurement[];
  /** Which of the workbook's tabs it is. */
  tab?: number;
}

/** What the analyses of a window share. */
export class Common {
  /** Signals of somebody's own: expressions with the names that KiCad gives the circuit's signals. */
  own: string[] = [];
  private count = 0;
  private wasm: Promise<WebAssembly.Module> | null = null;

  constructor(
    readonly app: App,
    readonly schematic: Schematic,
    /** Something that the window shows is another. */
    readonly update: () => void,
    /** The person chose something else to show or to measure. */
    readonly chosen: () => void,
  ) {}

  /** (The page knows the curves of all runs by their numbers) */
  next = () => ++this.count;

  engine() {
    this.wasm ??= this.app.file("ngspice.wasm").then((b) => WebAssembly.compile(b));
    this.wasm.catch(() => (this.wasm = null));
    return this.wasm;
  }
}

/** The analyses that the project has: those of its workbook, or else the one on its sheets, or a first guess. */
export function analysesOf(circuit: Circuit): { tabs: Kept[]; own: string[] } {
  const signals = signalsOf(circuit);
  const book = readWorkbook(circuit.workbook);
  const tabs = (book?.analyses ?? []).flatMap(({ command, shown, measures, tab }): Kept[] => {
    const setup = start();
    return parse(command, setup) ? [{ setup, shown: shown.map((id) => find(signals, id)?.id ?? id), measures, tab }] : [];
  });
  if (!tabs.length) {
    const setup = start();
    if (!parse(circuit.command, setup)) guess(circuit.netlist, setup);
    tabs.push({ setup, shown: [], measures: [] });
  }
  for (const t of tabs) if (!t.shown.length) t.shown = suggested(signals);
  // (One that is longer than a panel's names can be isn't one that somebody typed)
  return { tabs, own: [...new Set(book?.own)].filter((text) => text.trim() && text.length <= 900) };
}

/** The first signals to show, where nobody picked any: what goes in and what comes out, if their names say so. */
export function suggested(signals: Signal[]): string[] {
  const all = signals.filter((s) => s.measure === "V" && !/^V\(net-/i.test(s.label));
  const varied = all.filter((s) => !/^V\((v(cc|dd|ee|ss|bat|bus)\d*|[-+].*|\d+v\d*)\)$/i.test(s.label));
  const named = varied.length ? varied : all;
  const told = named.filter((s) => /\b_?(in|out|input|output|vin|vout)\d*\b/i.test(s.label));
  return (told.length ? told : named).slice(0, 3).map((s) => s.id);
}

export class Simulator {
  readonly setup: Setup;
  shown: Shown[] = [];
  measures: Measurement[];
  tab?: number;
  circuit: Circuit | null = null;
  /** The project's, as it was when the sheets were last read. */
  workbook = "";
  signals: Signal[] = [];
  /** The run whose curves are shown; while another begins, still the last one. */
  run: Run | null = null;
  running: Run | null = null;
  /** The last run with the sheets' values. */
  private base: Run | null = null;
  /** The parts whose values can be turned; what they are turned to counts while `tuning`. */
  tuned: Tuned[] = [];
  tuning = false;
  private still: ReturnType<typeof setTimeout> | undefined;
  /** Why it can't run or didn't, for the person. */
  errors: string[] = [];
  notes: string[] = [];
  /** The schematic is another one than the results are of. */
  stale = false;
  log: string[] = [];
  private readonly app: App;
  private readonly schematic: Schematic;
  /** The last one that was asked for: an older one ends when it sees that. */
  private wanted = 0;
  private sending = Promise.resolve();
  private checking = false;
  /** The schematic changed while there was no time to look. */
  private missed = false;

  constructor(
    private readonly common: Common,
    circuit: Circuit,
    kept: Kept,
  ) {
    ({ app: this.app, schematic: this.schematic } = common);
    void common.engine().catch(() => undefined);
    this.setup = merge(start(), kept.setup);
    this.measures = [...kept.measures];
    this.tab = kept.tab;
    this.adopt(circuit);
    this.workbook = circuit.workbook;
    // (The colors are for those that are there; one that isn't may come back)
    const there = (id: string) => common.own.includes(id) || this.signals.some((s) => s.id === id);
    for (const id of [...kept.shown.filter(there), ...kept.shown.filter((s) => !there(s))]) if (!this.shown.some((o) => o.id === id)) this.shown.push({ id, slot: this.free() });
  }

  private update = () => this.common.update();

  /** What it shows and measures is @a kept's. */
  take({ shown, measures, tab }: Kept) {
    this.shown = this.shown.filter((s) => shown.includes(s.id));
    for (const id of shown) if (!this.shown.some((s) => s.id === id)) this.shown.push({ id, slot: this.free() });
    this.measures = [...measures];
    this.tab = tab;
    this.derived();
  }

  /** It isn't wanted any more. */
  close() {
    clearTimeout(this.still);
    this.end();
    for (const run of [this.run, this.base]) {
      if (!run) continue;
      run.engine = null;
      if (run.sent.size) void this.app.forget([...run.sent.keys()]);
    }
    this.run = this.base = null;
  }

  kept = (): Kept => ({ setup: this.setup, shown: this.shown.map((s) => s.id), measures: this.measures, tab: this.tab });

  /** @a circuit is what is on the sheets now. */
  private adopt(circuit: Circuit) {
    if (circuit !== this.circuit) {
      this.circuit = circuit;
      this.signals = signalsOf(circuit);
      this.tuned = this.tuned.filter((t) => {
        const tuner = circuit.items.find((i) => i.reference === t.reference)?.tuner;
        if (tuner) follow(t, tuner);
        return !!tuner;
      });
    }
    this.look(circuit);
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
    if (this.run && at < 0) {
      if (this.before) void this.send(this.before);
      void this.send(this.run).then(this.update);
    }
    this.common.chosen();
    this.update();
  }

  /** Measure @a expr, too, or don't any more. */
  measure(expr: string) {
    if (this.measures.some((m) => m.expr === expr)) this.measures = this.measures.filter((m) => m.expr !== expr);
    else this.measures = [...this.measures, { expr }];
    this.common.chosen();
    this.derived();
  }

  /** Work out what the results lack: signals of somebody's own, and measurements. */
  derived() {
    const runs = [this.before, this.run].filter((r) => r && r !== this.running) as Run[];
    for (const run of runs) {
      this.derive(run);
      void this.send(run).then(this.update);
    }
    this.update();
  }

  /** (What it has already stays) */
  private derive(run: Run) {
    const { engine, setup } = run;
    if (!engine || !run.points || setup.kind === "noise") return;
    if (engine.plot() !== run.plot) engine.command(`setplot ${run.plot}`);
    for (const text of this.common.own) if (!run.own.has(text)) run.own.set(text, this.ownOf(run, text));
    if (setup.kind !== "op") for (const { expr } of this.measures) if (!run.measured.has(expr)) run.measured.set(expr, this.measured(run, expr));
  }

  /** @a expression as a vector of ngspice's among the results of @a run. */
  private compute(run: Run, name: string, expression: string) {
    const engine = run.engine!;
    const { length } = engine.log;
    engine.command(`let ${name} = ${expression}`);
    const v = engine.vector(run.plot, name);
    if (!v) throw new Error(unread(engine, length) ? "The simulator can't read this expression" : "Couldn't work out this expression");
    return v;
  }

  private ownOf(run: Run, text: string): Signal | string {
    const { kind } = run.setup;
    const all = parts(text, run.signals);
    const name = `sharedcopper_${++run.made}`;
    try {
      if (fault(all)) return fault(all);
      const v = this.compute(run, name, toSpice(all, run.vectors));
      if (v.real.length < run.points) return "This gives one value, not a curve. Use Measure for it";
      run.vectors.add(name);
      const measure = measureOf(all);
      // (An AC sweep has no power)
      return { id: text, label: labelled(all), names: [name], own: true, measure: kind === "ac" && measure === "P" ? "other" : measure, plain: kind === "ac" && !v.imaginary };
    } catch (e) {
      return (e as Error).message;
    }
  }

  private measured(run: Run, expr: string): Measured {
    const engine = run.engine!;
    const { setup, vectors, scale, signals } = run;
    try {
      const { lets, command: how, unit } = measuring(expr, signals, vectors, setup.kind, scale, () => `sharedcopper_${++run.made}`);
      for (const [name, expression] of lets) this.compute(run, name, expression);
      const name = `sharedcopper_${++run.made}`;
      const analysis = setup.kind === "other" ? /^\s*\.(\w+)/.exec(setup.other)![1].toLowerCase() : setup.kind;
      const { length } = engine.log;
      engine.command(`meas ${analysis} ${name} ${how}`);
      const value = engine.vector(run.plot, name)?.real[0];
      if (value === undefined) return { problem: unread(engine, length) ? "The simulator can't read this expression" : "Not in these results" };
      return { value, unit };
    } catch (e) {
      return { problem: (e as Error).message };
    }
  }

  /** Why the signal @a text of somebody's own isn't in the results; "": it is, or nobody knows yet. */
  lacks(text: string) {
    const s = this.run?.own.get(text);
    return typeof s === "string" ? s : "";
  }

  stop() {
    const run = this.end();
    if (!run) return;
    // (One that was stopped has results, too, up to there)
    if (run.points > 1 && this.run === run) {
      this.notes.push("Stopped early.");
      this.derived();
    }
    this.update();
    this.after(run);
  }

  /** Whatever runs doesn't any more. */
  private end() {
    this.wanted = this.common.next();
    const { running } = this;
    if (running) running.state = "stopped";
    this.running = null;
    return running;
  }

  /** What the simulator is to be told of the values that are turned. */
  private get turned() {
    return this.tuning ? commands(this.tuned).join("\n") : "";
  }

  /** What is worth showing as running. */
  get busy() {
    const { running } = this;
    return running && (!running.quiet || performance.now() - running.began > QUIET_MS) ? running : null;
  }

  /** The curves with the sheets' values, where those that are shown have others. */
  get before() {
    return this.base && this.run?.turned && this.base !== this.run ? this.base : null;
  }

  /** Turn the value of the part @a reference, too, or don't any more. */
  tune(reference: string) {
    const tuner = this.circuit?.items.find((i) => i.reference === reference)?.tuner;
    if (this.tuned.some((t) => t.reference === reference)) this.tuned = this.tuned.filter((t) => t.reference !== reference);
    else if (tuner) this.tuned.push(tuned(reference, tuner));
    this.again();
    this.update();
  }

  /** @a t is @a value now; @a done: and stays there. */
  turn(t: Tuned, value: number, done: boolean) {
    if (done) left(t, value);
    else t.value = value;
    this.again();
    this.update();
  }

  /** Begin to turn values, or go back to the sheets'. */
  setTuning(on: boolean) {
    this.tuning = on;
    if (!on) for (const t of this.tuned) Object.assign(t, tuned(t.reference, t.tuner));
    this.again();
    this.update();
  }

  /** Run it again if it has been run with other values than are wanted now. */
  private again() {
    clearTimeout(this.still);
    const { run, running, turned } = this;
    if (!run || this.stale) return;
    if (run.turned === turned && !running) return;
    if (!turned && this.base && fits(this.base, run)) {
      this.end();
      return this.show(this.base);
    }
    const live = () => void this.start({ quiet: true, setup: run.setup, circuit: run.circuit });
    if (run.took >= LIVE_MS) this.still = setTimeout(live, STILL_MS);
    // (One that is on its way comes to its end first, and then goes on with what is wanted by then)
    else if (!running) live();
  }

  /** @a run has come to its end: what else there is to do. */
  private after(run: Run) {
    if (this.missed) return void this.changed();
    // (One that failed, too: the value may be a better one by now)
    if (!run.behind && run.engine && run.state !== "stopped" && run.turned !== this.turned) return this.again();
    if (run.state === "done" && !run.behind && run.turned && !(this.base && fits(this.base, run)) && run.took < QUICK_MS) void this.start({ quiet: true, setup: run.setup, circuit: run.circuit, behind: true });
  }

  /** Run the circuit as it is now. */
  async start({ quiet = false, setup: other, circuit: known, behind = false }: How = {}) {
    this.end();
    const id = this.wanted;
    const over = () => id !== this.wanted;
    const setup = structuredClone(other ?? this.setup);
    this.stale = false;
    const starting: Run = { id, setup, circuit: this.circuit!, engine: null, state: "running", progress: null, plot: "", vectors: new Set(), scale: "", points: 0, signals: this.signals, own: new Map(), measured: new Map(), made: 0, sent: new Map(), took: 0, began: performance.now(), quiet, turned: "", behind };
    this.running = starting;
    if (!quiet) this.errors = [];
    if (!quiet) this.update();
    try {
      const wasm = await this.common.engine();
      for (const currents of [true, false]) {
        const read = known ?? (await this.schematic.circuit({ command: command(setup, this.signals), currents }));
        if (over()) return;
        // (The same one as before is the one from before: its curves can be compared)
        const circuit = this.run && sameCircuit(read, this.run.circuit) ? this.run.circuit : read;
        this.adopt(circuit);
        if (!known) this.workbook = read.workbook;
        const run: Run = { ...starting, circuit, own: new Map(), measured: new Map(), sent: new Map(), turned: behind ? "" : this.turned };
        this.running = run;
        if (this.errors.length) return this.fail(run);
        run.engine = await Engine.start(ngspice, wasm);
        try {
          await this.go(run, over);
          return;
        } catch (e) {
          if (over()) return;
          if (!(e instanceof SpiceError)) throw e;
          // ngspice can't measure currents where digital models are
          if (currents && !known && run.engine.log.some((l) => /probe alli.*digital|digital.*probe alli/i.test(l.text))) continue;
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
    this.after(run);
  }

  private keepLog(run: Run) {
    this.log = run.engine!.log.map((l) => l.text).filter((l) => l.trim());
  }

  private async go(run: Run, over: () => boolean) {
    const engine = run.engine!;
    const began = performance.now();
    engine.load(run.circuit, run.circuit.compatibility);
    for (const command of run.turned.split("\n").filter(Boolean)) engine.command(command);
    if (/\.probe alli/i.test(run.circuit.netlist) === false && !run.circuit.items.every((i) => !i.pins.length)) this.notes.push("Currents aren't recorded: the simulator can't measure them in a circuit with digital models.");
    for (let more = true; more; ) {
      more = engine.run(SLICE_MS);
      run.took = performance.now() - began;
      run.progress = engine.progress();
      this.gather(run);
      // (A plot begins to be one with its second point. One that nobody asked for takes the other's place when it is whole)
      if (more && run.points > 1 && !run.behind && (!run.quiet || run.took > QUIET_MS)) {
        await this.send(run);
        if (over()) return;
        this.show(run);
      } else if (more && run.quiet && this.busy) this.update();
      await pause();
      if (over()) return;
    }
    if (!run.points) throw new SpiceError("The simulation gave no results.");
    run.state = "done";
    this.keepLog(run);
    this.derive(run);
    await this.send(run);
    if (over()) return;
    this.finish(run);
    this.show(run);
    this.after(run);
  }

  /** What there is of the results by now. */
  private gather(run: Run) {
    const engine = run.engine!;
    const plots = engine.plots().filter((p) => PLOT[run.setup.kind].test(p) && p !== "const");
    // (The noise has two: its spectra, and their sums)
    const plot = run.setup.kind === "noise" ? plots.find((p) => engine.vectors(p).some((v) => /onoise_spectrum/i.test(v))) : plots.includes(engine.plot()) ? engine.plot() : plots[0];
    if (!plot) return;
    const written = engine.vectors(plot);
    const names = written.map((n) => n.toLowerCase());
    if (plot !== run.plot || names.length !== run.vectors.size) {
      run.plot = plot;
      run.vectors = new Set(names);
      const scale = names.find((n) => /^(time|frequency|\S+-sweep)$/.test(n));
      run.scale = scale ?? names[0] ?? "";
      const { kind } = run.setup;
      const known = this.signals.filter((s) => present(s, run.vectors) && !(s.measure === "P" && kind === "ac"));
      if (kind === "noise") {
        run.signals = [
          { id: "onoise", measure: "noise", label: "Output noise", names: ["onoise_spectrum"] },
          { id: "inoise", measure: "noise", label: "Input noise", names: ["inoise_spectrum"] },
        ];
      } else if (known.length) run.signals = known;
      else run.signals = names.flatMap((n, i) => (n === scale ? [] : [{ id: n, measure: "other", label: written[i].replaceAll("_", " "), names: [n] }]));
    }
    run.points = run.scale ? (engine.vector(plot, run.scale)?.real.length ?? 0) : 0;
  }

  /** The signals of @a run that are shown. */
  visible(run: Run): { signal: Signal; slot: number }[] {
    if (run.setup.kind === "noise") return run.signals.map((signal, slot) => ({ signal, slot }));
    return this.shown.flatMap(({ id, slot }) => {
      const signal = run.own.get(id) ?? run.signals.find((s) => s.id === id);
      return signal && typeof signal !== "string" ? [{ signal, slot }] : [];
    });
  }

  /** The page's names for the curves of @a signal in @a run. */
  curve = (run: Run, signal: Signal | null, part = "") => `${run.id} ${part} ${(signal?.own ? signal.names[0] : signal?.id) ?? "x"}`;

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
            const { size, phase } = signal.plain ? { size: v.real, phase: null } : polar(v);
            await give(this.curve(run, signal, "dB"), size, 0);
            if (phase) await give(this.curve(run, signal, "deg"), phase, 0);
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

  /** @a run is the one that is shown now, or the one behind it. */
  private show(run: Run) {
    const had = new Set([this.run, this.base]);
    if (!run.behind) this.run = run;
    if (!run.turned) this.base = run;
    else if (this.base && !fits(this.base, run)) this.base = null;
    for (const old of had) {
      if (!old || old === this.run || old === this.base) continue;
      old.engine = null;
      const names = [...old.sent.keys()];
      if (names.length) setTimeout(() => void this.app.forget(names), LET_GO_MS);
    }
    this.update();
  }

  private finish(run: Run) {
    if (this.running?.id === run.id) this.running = null;
  }

  /** Give the part of @a t the value that it is turned to, on the sheets. */
  async keep(t: Tuned) {
    const { reference, tuner, value } = t;
    await this.schematic.setModel(await this.schematic.model({ reference }, { params: { [tuner.param]: written(value) } }));
    // (A plugin isn't told of what it changed itself)
    await this.changed();
  }

  /** The schematic has changed. */
  async changed() {
    this.missed = this.checking || !!this.running;
    if (this.missed) return;
    this.checking = true;
    try {
      const last = this.run;
      const circuit = await this.schematic.circuit(last ? { command: command(last.setup, this.signals), currents: /\.probe alli/i.test(last.circuit.netlist) } : {});
      if (this.running) return void (this.missed = true);
      this.workbook = circuit.workbook;
      if (last && sameCircuit(circuit, last.circuit)) {
        this.stale = false;
        // (Values may have been turned since it ran)
        this.again();
        return this.update();
      }
      this.adopt(circuit);
      if (last?.state === "done" && last.took < QUICK_MS && !this.errors.length) return void this.start({ quiet: true, setup: last.setup });
      this.stale = !!last;
      this.update();
    } finally {
      this.checking = false;
      if (this.missed && !this.running) void this.changed();
    }
  }
}

const sameCircuit = (a: Circuit, b: Circuit) => a === b || (a.netlist === b.netlist && JSON.stringify(a.files) === JSON.stringify(b.files));

/** Are @a a and @a b the same but for the values that are turned? */
const fits = (a: Run, b: Run) => a.state === "done" && a.circuit === b.circuit && JSON.stringify(a.setup) === JSON.stringify(b.setup);

/** @a kept over @a fresh, for what has the same type there (it may be from an older version). */
function merge<T extends object>(fresh: T, kept: object): T {
  for (const [k, v] of Object.entries(fresh)) {
    const was = (kept as Record<string, unknown>)[k];
    if (v !== null && typeof v === "object") Object.assign(fresh, { [k]: merge(v, typeof was === "object" && was ? was : {}) });
    else if (typeof was === typeof v || (typeof was === "number" && v === null) || (was === null && typeof v === "number")) Object.assign(fresh, { [k]: was });
  }
  return fresh;
}

/** Did ngspice say since its line @a from that it can't read what it was told? */
const unread = (engine: Engine, from: number) => engine.log.slice(from).some((l) => /syntax|pperror|no such function|bad (syntax|function)/i.test(l.text));

/** Why it failed, from what ngspice said: the lines that say something, in the names of the sheets where they have one. */
function explain(log: { text: string; error: boolean }[], circuit: Circuit, otherwise: string): string[] {
  const names = new Map(circuit.nets.map((n) => [n.node.toLowerCase(), n.name.replace(/^\//, "")]));
  const net = (node: string) => names.get(node.toLowerCase()) ?? node;
  const said: string[] = [];
  for (const { text } of log) {
    const singular = /singular matrix:\s*check node\s+(\S+)/i.exec(text);
    if (singular) said.push(`${net(singular[1])} has no DC path to ground, or is in a loop of voltage sources. A large resistor to ground often helps the first, and a small resistor in the loop the second.`);
    else if (/timestep too small/i.test(text)) {
      const at = /trouble with (?:node|instance)?\s*"?([^"\s]+)"?/i.exec(text);
      said.push(`The simulator couldn't follow the circuit any further${at ? `, near ${net(at[1])}` : ""}, often because something changes too abruptly. A smaller Maximum step, or slower edges at the sources, often helps.`);
    } else if (/\berror\b|\bunknown\b|can't|cannot|could not|no such|not found|undefined|unable/i.test(text) && !/^\s*(warning|note)/i.test(text)) said.push(text.trim());
  }
  return said.length ? [...new Set(said)].slice(0, 5) : [otherwise];
}
