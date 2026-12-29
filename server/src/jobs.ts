// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Heavy jobs (report §3.4b): each runs on a job worker (a worker thread with its own copy of the
// core) against a snapshot of the document at one seq, so the session keeps sequencing ops while it
// runs. M2 runs the wasm core here; a native compute worker can take the same messages later.

import { Worker } from "node:worker_threads";
import type { CapturedOp, DrcResult, ErcResult } from "../../app/src/collab/protocol.ts";
import type { CoreOptions, ExportReport } from "./core.ts";
import type { McadApplyResult } from "./mcad/board-side.ts";
import type { McadChange, McadExportOptions, McadModel } from "./mcad/model.ts";
import { AutorouteMetrics } from "./metrics.ts";
import {
  autoroute,
  AutorouteCancelled,
  type Autorouted,
  type AutorouteOptions,
  type AutorouteProgress,
  type BoardSide,
  type BoardSnapshot,
  type DsnExport,
  type Router,
  Routers,
  type SesImport,
} from "./router/router.ts";

export interface DrcJob {
  pcb: Uint8Array;
  pro: Uint8Array | null;
  stem: string;
  seq: number;
  /** The project's footprint library table and libraries, by path (fill has no use for them). */
  libraries?: Record<string, Uint8Array>;
  /** The same of the organization it is in. */
  orgLibraries?: Record<string, Uint8Array>;
  /** The project's drawing sheets (.kicad_wks), by path. */
  sheets?: Record<string, Uint8Array>;
}

export interface ExportJob {
  pcb: Uint8Array;
  pro: Uint8Array | null;
  stem: string;
  /** Downgrade target id, e.g. "10.0". */
  target: string;
  /** Export even if the target loses something (`kicad-cli pcb downgrade --force`). */
  force: boolean;
}

/** ERC on a snapshot of a project's schematic: its files (the project's and the document's sheets). */
export interface ErcJob {
  files: Record<string, Uint8Array>;
  root: string;
  seq: number;
}

/** kicad-cli's BOM ("bom"), legacy BOM XML ("bomXml"), plots ("plot": PDF, SVG, DXF, PS, PNG) and netlists ("netlist"). */
export type SchExportKind = "bom" | "bomXml" | "plot" | "netlist";

/** A schematic export on a snapshot, with the command's options. */
export interface SchExportJob {
  files: Record<string, Uint8Array>;
  root: string;
  exportKind: SchExportKind;
  options: Record<string, string | boolean | number>;
}

/** The exported file (a text: "text", "name" for a netlist; a plot's files: "files") and kicad-cli's report
 *  (core-harness/src/sch_fields_table.h SchBomJob, sch_exports.h SchPlotJob / SchNetlistJob). */
export interface SchExportResult {
  ok: boolean;
  exitCode: number;
  text: string;
  name?: string;
  files?: { name: string; data: string }[];
  report: { severity: string; text: string }[];
  error?: string;
}

/** A board export on a snapshot: `kicad-cli pcb export <command>` with its options (core-harness/src/pcb_exports.h). */
export interface PcbExportJob {
  pcb: Uint8Array;
  pro: Uint8Array | null;
  stem: string;
  command: string;
  options: PcbExportOptions;
  /** The project's drawing sheets (.kicad_wks), by path. */
  sheets?: Record<string, Uint8Array>;
}

/** kicad-cli's options by their long names: a switch, a value, a repeated option, define-var's NAME=value pairs. */
export type PcbExportOptions = Record<string, string | boolean | number | string[] | Record<string, string>>;

/** Every file the export wrote (by its path in kicad-cli's output folder) and KiCad's report; "error" is kicad-cli's
 *  refusal of the options. */
export interface PcbExportResult {
  ok: boolean;
  exitCode: number;
  files: { name: string; data: string }[];
  report: { severity: string; text: string }[];
  error?: string;
}

/** A board's snapshot, as the jobs that load one take it. */
export interface BoardFiles {
  pcb: Uint8Array;
  pro: Uint8Array | null;
  stem: string;
}

/** A footprint's 3D model as the board's 3D view finds it (core-harness/src/model_scenes.h PcbModels). */
export interface PcbModel {
  /** The footprint's KIID. */
  footprint: string;
  reference: string;
  /** As the footprint names it. */
  model: string;
  /** Its variables expanded: where the file would be (absolute in the core, or relative to the project). */
  expanded: string;
  /** The file the core found ("": none). */
  path: string;
  /** Its scene's name ("": no file). */
  scene: string;
}

export interface PcbModelsResult {
  /** The board's project folder in the core, with a trailing slash. */
  projectDir: string;
  models: PcbModel[];
}

/** 3D views of a board (kicad-cli's `pcb render`), with the files its models are in and the scenes made so far. */
export interface PcbRenderJob extends BoardFiles {
  /** The project's model files by their path in the project. */
  projectFiles: Record<string, Uint8Array>;
  /** KiCad's library models by their path in the library. */
  libraryFiles: Record<string, Uint8Array>;
  /** Scenes by name. */
  scenes: Record<string, Uint8Array>;
  /** View name -> `pcb render`'s options. */
  views: Record<string, Record<string, string | boolean | number>>;
}

export interface PcbRenderResult {
  /** View name -> its PNG, or why there is none. */
  views: Record<string, { png?: Uint8Array; error?: string }>;
  /** Each model the board shows, and whether the render has it. */
  models: { reference: string; model: string; loaded: boolean; reason?: string }[];
  /** The scenes this job made (from files the job was given), by name, for the host to keep. */
  newScenes: Record<string, Uint8Array>;
  ms: { convert: number; render: number };
}

/** A board's 3D model files (kicad-cli's `pcb export step`, `stl`, `glb`, ...: the job worker's core with OCCT), with
 *  the files its models are in. */
export interface PcbModelJob extends BoardFiles {
  /** The project's model files by their path in the project. */
  projectFiles: Record<string, Uint8Array>;
  /** KiCad's library models by their path in the library. */
  libraryFiles: Record<string, Uint8Array>;
  /** Output name -> the `pcb export` command that writes it, its options, and how to make it fit a size. */
  exports: Record<string, { command: string; options: PcbExportOptions; fit?: ModelFit }>;
}

/** A model file that must fit @a maxBytes: when the export is larger, it is exported again with each of @a smaller
 *  (options over the export's own) in turn, and the first that fits is kept. When none does, the first export is. */
export interface ModelFit {
  maxBytes: number;
  smaller: PcbExportOptions[];
}

export interface PcbModelResult {
  /** Output name -> the file, or why there is none. */
  files: Record<string, { data?: Uint8Array; error?: string }>;
  /** Output name -> what KiCad's exporter reported (a model it couldn't add is a warning). */
  report: Record<string, { severity: string; text: string }[]>;
  /** Output name -> how long its export took (with the smaller ones). */
  ms: Record<string, number>;
  /** Output name -> which of its fit's `smaller` made the file, for a file the first export made too large. */
  smaller?: Record<string, number>;
}

/** A zone fill on a snapshot: the zones' filled states as ops, for the session to apply. */
export interface FillResult {
  seq: number;
  ops: CapturedOp[];
  zones: number;
  /** Fill time in the worker's core, ms. */
  ms: number;
}

export interface ExportResult {
  report: ExportReport;
  data: Uint8Array | null;
}

/** A job's answer; "fatal": the worker's core can't run another job (a wasm abort or trap: job-worker.ts). "ms": how
 *  long the worker ran it (not its wait in the queue). */
type Reply = ({ id: number; ok: true; result: unknown } | { id: number; ok: false; error: string; fatal?: boolean }) & { ms?: number };

/** Who a job's time counts for (quotas.ts): admit() before it runs (rejects when it may not: a QuotaError), then
 *  charge() with the ms it ran. */
export interface JobMeter {
  admit(): Promise<void>;
  charge(ms: number): void;
}

/** The jobs a document (or a request) runs: JobRunner's, or a view of them counted for someone (JobRunner.metered). */
export type Jobs = Pick<
  JobRunner,
  "routers" | "boardSide" | "mcad" | "autoroute" | "drc" | "erc" | "schExport" | "pcbExport" | "pcbModels" | "pcbRender" | "pcbModel" | "fill" | "exportOlder"
>;

/** The global the core runs on (the server's lib has no WebAssembly types). */
declare const WebAssembly: { RuntimeError: new (message?: string) => Error };

/** A worker's answer to job @a id that threw @a e. An Emscripten abort (KiCad's "not available" stubs, a failed
 *  assert) and a wasm trap throw a RuntimeError and leave the core unusable, so they are fatal: the runner replaces
 *  the worker. KiCad's own exceptions are not. */
export function jobFailure(id: number, e: unknown): Reply {
  return { id, ok: false, error: String((e as Error)?.stack ?? e), fatal: e instanceof WebAssembly.RuntimeError };
}

interface Pending {
  message: object;
  worker: Worker;
  done: (r: Reply) => void;
}

/** Run @a f, then charge @a meter with how long it took (wall time: an autoroute's router run). */
async function timed<T>(meter: JobMeter, f: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  try {
    return await f();
  } finally {
    meter.charge(performance.now() - t0);
  }
}

export class JobRunner {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly coreOptions: CoreOptions;
  private readonly workerUrl: URL;
  /** The autorouters (router/) this server has; runs share `routeSlots` at a time. */
  readonly routers: Routers;
  private readonly routeSlots: number;
  private routesRunning = 0;
  private readonly routeQueue: (() => void)[] = [];
  /** Every autoroute run, for Prometheus. */
  readonly metrics: AutorouteMetrics;

  /** @a workerUrl: the job worker's script (tests give a stand-in). */
  constructor(
    coreOptions: CoreOptions,
    routers = new Routers(),
    routeSlots = 1,
    workerUrl = new URL("./job-worker.ts", import.meta.url),
  ) {
    this.coreOptions = coreOptions;
    this.routers = routers;
    this.routeSlots = routeSlots;
    this.metrics = new AutorouteMetrics(
      routers.infos.map((r) => r.id),
      routeSlots,
      () => ({ waiting: this.routeQueue.length, running: this.routesRunning }),
    );
    this.workerUrl = workerUrl;
  }

  /** Route a board (router/router.ts autoroute(), its board side on the job worker's core) once one of the server's
   *  autoroute slots is free: a run takes all the cores it is given for minutes. Rejects with AutorouteCancelled if
   *  @a signal aborts. */
  autoroute(
    router: Router,
    at: () => BoardSnapshot,
    options: AutorouteOptions,
    onProgress: (p: AutorouteProgress) => void,
    signal: AbortSignal,
    importOptions: { save?: boolean } = {},
  ): Promise<Autorouted> {
    return this.route((f) => f(), router, at, options, onProgress, signal, importOptions);
  }

  /** autoroute(), its time in the slot run through @a inSlot. */
  private async route(
    inSlot: (f: () => Promise<Autorouted>) => Promise<Autorouted>,
    router: Router,
    at: () => BoardSnapshot,
    options: AutorouteOptions,
    onProgress: (p: AutorouteProgress) => void,
    signal: AbortSignal,
    importOptions: { save?: boolean },
  ): Promise<Autorouted> {
    const run = this.metrics.run(router.id, router.timeLimit(options));
    try {
      const r = await this.routeSlot(signal, () => {
        run.started();
        return inSlot(() => autoroute(this.boardSide, router, at, options, onProgress, signal, importOptions, run));
      });
      run.finished(r.imported.unconnected);
      return r;
    } catch (e) {
      run.stopped(signal.aborted || e instanceof AutorouteCancelled);
      throw e;
    }
  }

  private async routeSlot<T>(signal: AbortSignal, f: () => Promise<T>): Promise<T> {
    if (signal.aborted) throw new AutorouteCancelled();
    if (this.routesRunning >= this.routeSlots) {
      await new Promise<void>((resolve, reject) => {
        const go = () => {
          signal.removeEventListener("abort", stop);
          resolve();
        };
        const stop = () => {
          this.routeQueue.splice(this.routeQueue.indexOf(go), 1);
          reject(new AutorouteCancelled());
        };
        this.routeQueue.push(go);
        signal.addEventListener("abort", stop, { once: true });
      });
    }
    this.routesRunning++;
    try {
      return await f();
    } finally {
      this.routesRunning--;
      this.routeQueue.shift()?.();
    }
  }

  private ensure(): Worker {
    if (this.worker) return this.worker;
    // The core with OCCT (kicad-web-core-mcad): the browsers' core plus the 3D model exports
    const w = new Worker(this.workerUrl, { workerData: { ...this.coreOptions, build: "kicad-web-core-mcad" } satisfies CoreOptions });
    w.on("message", (r: Reply) => {
      const p = this.pending.get(r.id);
      // A replaced worker may still answer the jobs it had queued (on its broken core): their new worker answers
      if (!p || p.worker !== w) return;
      this.pending.delete(r.id);
      if (!r.ok && r.fatal) this.replace(w);
      p.done(r);
    });
    // The thread itself died (an uncaught error, out of memory): which job did it is unknown, so all of its jobs fail
    const died = (error: string) => {
      if (this.worker === w) this.worker = null;
      for (const [id, p] of this.pending)
        if (p.worker === w) {
          this.pending.delete(id);
          p.done({ id, ok: false, error });
        }
    };
    w.on("error", (e) => died(String((e as Error)?.stack ?? e)));
    w.on("exit", (code) => died(`job worker exited (${code})`));
    this.worker = w;
    return w;
  }

  /** @a w's core answered a job with an abort: end it, and send the jobs waiting on it to a new worker and core. */
  private replace(w: Worker) {
    if (this.worker === w) this.worker = null;
    console.error("job worker: the core aborted; starting a new one");
    for (const p of this.pending.values())
      if (p.worker === w) {
        p.worker = this.ensure();
        p.worker.postMessage(p.message);
      }
    void w.terminate();
  }

  /** Start the worker (and its core) ahead of the first job. */
  warm() {
    this.ensure().postMessage({ id: 0, kind: "warm" });
  }

  drc(job: DrcJob): Promise<DrcResult> {
    return this.run<DrcResult>("drc", job);
  }

  /** eeschema's ERC on a snapshot of a schematic at a seq. */
  erc(job: ErcJob): Promise<ErcResult> {
    return this.run<ErcResult>("erc", job);
  }

  /** A schematic export (BOM, legacy BOM XML) on a snapshot of a schematic. */
  schExport(job: SchExportJob): Promise<SchExportResult> {
    return this.run<SchExportResult>("schExport", job);
  }

  /** A board export (Gerbers, drill files, plots, ...: kicad-cli's `pcb export`) on a snapshot of a board. */
  pcbExport(job: PcbExportJob): Promise<PcbExportResult> {
    return this.run<PcbExportResult>("pcbExport", job);
  }

  /** The models a board's 3D view shows, and where it looks for them. */
  pcbModels(job: BoardFiles): Promise<PcbModelsResult> {
    return this.run<PcbModelsResult>("pcbModels", job);
  }

  /** 3D views of a board (kicad-cli's `pcb render`): its models turned into scenes, then KiCad's raytracer. */
  pcbRender(job: PcbRenderJob): Promise<PcbRenderResult> {
    return this.run<PcbRenderResult>("pcbRender", job);
  }

  /** A board's 3D model files (STEP, STL, ...: KiCad's STEP exporter), with the files its models are in. */
  pcbModel(job: PcbModelJob): Promise<PcbModelResult> {
    return this.run<PcbModelResult>("pcbModel", job);
  }

  /** Fill every zone (KiCad's Fill All Zones) on a snapshot of the document at a seq. */
  fill(job: DrcJob): Promise<FillResult> {
    return this.run<FillResult>("fill", job);
  }

  /** Autorouting's board side (router/router.ts) on the job worker's core. */
  readonly boardSide: BoardSide = {
    exportDsn: (board: BoardSnapshot, options) => this.run<DsnExport>("autorouteExport", { ...board, routeOptions: options }),
    importSes: (board: BoardSnapshot, ses: string, options) => this.run<SesImport>("autorouteImport", { ...board, ses, routeOptions: options }),
  };

  /** The ECAD-MCAD board side (mcad/board-side.ts) on the job worker's core. */
  readonly mcad = {
    export: (board: BoardSnapshot, options: McadExportOptions = {}) => this.run<McadModel>("mcadExport", { ...board, mcadOptions: options }),
    apply: (board: BoardSnapshot, changes: McadChange[]) => this.run<McadApplyResult>("mcadApply", { ...board, changes }),
  };

  /** KiCad's export for an older version, on a snapshot of the document. */
  exportOlder(job: ExportJob): Promise<ExportResult> {
    return this.run<ExportResult>("export", job);
  }

  /**
   * These jobs, each admitted by @a meter first and its time charged to it. Not charged on their own: a download in
   * an older format (exportOlder: getting one's data out is never refused), and the autorouter's board side, which
   * runs inside autoroute (charged for the whole run, not its wait for a slot).
   */
  metered(meter: JobMeter): Jobs {
    const run = <T>(kind: string, job: object) => this.run<T>(kind, job, meter);
    return {
      routers: this.routers,
      boardSide: this.boardSide,
      mcad: {
        export: (board: BoardSnapshot, options: McadExportOptions = {}) => run<McadModel>("mcadExport", { ...board, mcadOptions: options }),
        apply: (board: BoardSnapshot, changes: McadChange[]) => run<McadApplyResult>("mcadApply", { ...board, changes }),
      },
      autoroute: async (router, at, options, onProgress, signal, importOptions = {}) => {
        await meter.admit();
        return this.route((f) => timed(meter, f), router, at, options, onProgress, signal, importOptions);
      },
      drc: (job) => run<DrcResult>("drc", job),
      erc: (job) => run<ErcResult>("erc", job),
      schExport: (job) => run<SchExportResult>("schExport", job),
      pcbExport: (job) => run<PcbExportResult>("pcbExport", job),
      pcbModels: (job) => run<PcbModelsResult>("pcbModels", job),
      pcbRender: (job) => run<PcbRenderResult>("pcbRender", job),
      pcbModel: (job) => run<PcbModelResult>("pcbModel", job),
      fill: (job) => run<FillResult>("fill", job),
      exportOlder: (job) => this.exportOlder(job),
    };
  }

  private async run<T>(kind: string, job: object, meter?: JobMeter): Promise<T> {
    if (meter) await meter.admit();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const message = { id, kind, ...job };
      const worker = this.ensure();
      const done = (r: Reply) => {
        if (meter && r.ms !== undefined) meter.charge(r.ms);
        if (r.ok) resolve(r.result as T);
        else reject(new Error(r.error));
      };
      this.pending.set(id, { message, worker, done });
      worker.postMessage(message);
    });
  }

  async close() {
    await this.worker?.terminate();
    this.worker = null;
  }
}
