// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The simulator's engine: ngspice, compiled to WebAssembly (core-harness/spice/spice.c has what is called here). One
// circuit an engine: a new one costs a few milliseconds and starts clean, whatever became of the last.

/** What scripts/wasm/spice.sh makes. */
export interface NgspiceModule {
  FS: { mkdirTree(path: string): void; writeFile(path: string, data: string | Uint8Array): void; chdir(path: string): void };
  HEAP32: Int32Array;
  HEAPU32: Uint32Array;
  HEAPF64: Float64Array;
  UTF8ToString(at: number): string;
  stringToNewUTF8(text: string): number;
  _free(at: number): void;
  _spice_init(): number;
  _spice_ended(): number;
  _spice_command(command: number): number;
  _spice_circuit(netlist: number): number;
  _spice_run(ms: number): number;
  _spice_progress(): number;
  _spice_plots(): number;
  _spice_plot(): number;
  _spice_vectors(plot: number): number;
  _spice_vector(name: number): number;
}
export type NgspiceFactory = (options: {
  said(line: string): void;
  instantiateWasm(imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance) => void): object;
}) => Promise<NgspiceModule>;

/** What a vector is a measure of (ngspice's own numbers: include/ngspice/sim.h). */
export const Quantity = { none: 0, time: 1, frequency: 2, voltage: 3, current: 4 } as const;

export interface Vector {
  name: string;
  /** One of Quantity, or another of ngspice's. */
  quantity: number;
  /** Its values, or the real parts of them. */
  real: Float64Array;
  imaginary?: Float64Array;
}

export interface CircuitFiles {
  netlist: string;
  /** The working directory. */
  directory: string;
  files: Record<string, string>;
}

/** The dialects that models are written in: ngspice's "ngbehavior". */
const BEHAVIOR: Record<string, string> = { pspice: "psa", ltspice: "lta", ltpspice: "ltpsa", hspice: "hsa" };

/** What it says at the end of each slice of a run, and at the start of the next. */
const PAUSED = /pause requested|simulation interrupted|^Doing analysis at TEMP|nce value :|^\s*$/;

/** It can't go on with this circuit; `log` says why. */
export class SpiceError extends Error {}

export class Engine {
  /** Everything that ngspice said. */
  readonly log: { text: string; error: boolean }[] = [];
  private spice!: NgspiceModule;
  /** The run goes on where a slice of it ended. */
  private sliced = false;

  static async start(factory: NgspiceFactory, wasm: WebAssembly.Module): Promise<Engine> {
    const engine = new Engine();
    engine.spice = await factory({
      said: (line) => {
        const text = line.slice(7);
        if (engine.sliced && PAUSED.test(text)) return;
        engine.log.push({ text, error: line.startsWith("stderr ") });
      },
      instantiateWasm: (imports, done) => {
        void WebAssembly.instantiate(wasm, imports).then(done);
        return {};
      },
    });
    if (!engine.spice._spice_init()) throw new SpiceError("The simulator didn't start");
    return engine;
  }

  /** Call @a f with @a text in ngspice's memory. */
  private text<T>(text: string, f: (at: number) => T): T {
    const at = this.spice.stringToNewUTF8(text);
    try {
      return f(at);
    } finally {
      this.spice._free(at);
    }
  }

  /** One of ngspice's own commands. */
  command(command: string) {
    if (!this.text(command, (at) => this.guarded(() => this.spice._spice_command(at)))) throw new SpiceError(`The simulator didn't take "${command}"`);
  }

  /** Take in a circuit. */
  load({ netlist, directory, files }: CircuitFiles, compatibility = "user") {
    const { FS } = this.spice;
    for (const [path, text] of Object.entries(files)) {
      FS.mkdirTree(path.slice(0, path.lastIndexOf("/")) || "/");
      FS.writeFile(path, text);
    }
    FS.mkdirTree(directory);
    FS.chdir(directory);
    if (BEHAVIOR[compatibility]) this.command(`set ngbehavior=${BEHAVIOR[compatibility]}`);
    if (!this.text(netlist, (at) => this.guarded(() => this.spice._spice_circuit(at)))) throw new SpiceError("The simulator couldn't read the circuit");
  }

  /** (What ends ngspice for good throws in here) */
  private guarded(call: () => number) {
    let result;
    try {
      result = call();
    } catch (e) {
      throw new SpiceError(`The simulator stopped: ${e instanceof Error ? e.message : "it met an error it can't go on after"}`);
    }
    if (this.spice._spice_ended()) throw new SpiceError("The simulator gave up");
    return result;
  }

  /** Run the circuit's analyses, or go on with them, for about @a ms (0: to the end). Is there more to do? */
  run(ms: number): boolean {
    if (ms) this.sliced = true;
    const state = this.guarded(() => this.spice._spice_run(ms));
    this.sliced = state > 0;
    if (state < 0) throw new SpiceError("The simulation failed");
    return state > 0;
  }

  /** How far the analysis is, 0 to 1, where ngspice says so. */
  progress(): number | null {
    const m = /([\d.]+)%/.exec(this.spice.UTF8ToString(this.spice._spice_progress()));
    return m ? Math.min(1, Number(m[1]) / 100) : null;
  }

  private list(at: number): string[] {
    const names: string[] = [];
    for (let i = at >> 2; at && this.spice.HEAPU32[i]; i++) names.push(this.spice.UTF8ToString(this.spice.HEAPU32[i]));
    return names;
  }

  /** The results there are, the last one first: "tran1", "op1", and "const" for ngspice's constants. */
  plots() {
    return this.list(this.spice._spice_plots());
  }

  /** The result that ngspice is on. */
  plot() {
    return this.spice.UTF8ToString(this.spice._spice_plot());
  }

  /** The names of a plot's vectors. */
  vectors(plot: string) {
    return this.text(plot, (at) => this.list(this.spice._spice_vectors(at)));
  }

  /** A copy of the vector @a name of @a plot (from @a from on). */
  vector(plot: string, name: string, from = 0): Vector | null {
    const { spice } = this;
    const at = this.text(`${plot}.${name}`, (n) => spice._spice_vector(n)) >> 2;
    if (!at) return null;
    const [length, complex, quantity, data] = [spice.HEAP32[at], spice.HEAP32[at + 1], spice.HEAP32[at + 2], spice.HEAPU32[at + 3] >> 3];
    if (!complex) return { name, quantity, real: spice.HEAPF64.slice(data + from, data + length) };
    const real = new Float64Array(Math.max(0, length - from));
    const imaginary = new Float64Array(real.length);
    for (let i = 0; i < real.length; i++) {
      real[i] = spice.HEAPF64[data + 2 * (i + from)];
      imaginary[i] = spice.HEAPF64[data + 2 * (i + from) + 1];
    }
    return { name, quantity, real, imaginary };
  }
}
