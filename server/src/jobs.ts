// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Heavy jobs (report §3.4b): each runs on a job worker (a worker thread with its own copy of the
// core) against a snapshot of the document at one seq, so the session keeps sequencing ops while it
// runs. M2 runs the wasm core here; a native compute worker can take the same messages later.

import { Worker } from "node:worker_threads";
import type { JobKind } from "../../app/src/account-types.ts";
import type { AutorouterId, CapturedOp, DrcResult, ErcResult } from "../../app/src/collab/protocol.ts";
import type { ModuleFile } from "../../chips/check.ts";
import type { ChipMap } from "../../chips/pinmap.ts";
import type { CoreOptions, ExportReport } from "./core.ts";
import type { McadApplyResult } from "./mcad/board-side.ts";
import type { McadChange, McadExportOptions, McadModel } from "./mcad/model.ts";
import { readMemory, type Memory } from "./memory.ts";
import { AutorouteMetrics } from "./metrics.ts";
import { inTurn, RouteQueue, type Standing, type Waiting } from "./route-queue.ts";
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

/** What a job worker gets (its workerData). */
export interface JobWorkerOptions extends CoreOptions {
  /** Its jobs are ones that nobody waits for (checks.ts, fabrication.ts): it gives way to everything else on the machine,
   *  and ends when it has had nothing to do for a while (its core takes a few hundred MB). */
  background?: boolean;
  /** How long that is, ms (default: 10 minutes). */
  idleMs?: number;
}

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
  /** The project's schematic, which the parity tests compare the board with (null or none: no such tests). */
  schematic?: SchematicFiles | null;
}

/** A project's schematic as it is at @a seq: its files (the project's and the document's sheets), by path. */
export interface SchematicFiles {
  files: Record<string, Uint8Array>;
  root: string;
  seq: number;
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

/** ERC on a snapshot of a project's schematic. */
export interface ErcJob extends SchematicFiles {
  /** The library tables and libraries of the organization it is in, by path. */
  orgLibraries?: Record<string, Uint8Array>;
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

/** A job of a KiCad jobset (.kicad_jobset): its type ("pcb_export_gerbers", "sch_erc", ...) and its settings as they are
 *  there. */
export interface JobsetEntry {
  type: string;
  settings: Record<string, unknown>;
}

/** One on a snapshot of the board, or of the schematic when there is no board here. */
export interface JobsetJob {
  job: JobsetEntry;
  board?: BoardFiles & {
    /** The project's drawing sheets (.kicad_wks), by path. */
    sheets?: Record<string, Uint8Array>;
    /** For DRC: the project's footprint library table and libraries, by path. */
    libraries?: Record<string, Uint8Array>;
  } & Partial<Pick<PcbRenderJob, "projectFiles" | "libraryFiles" | "scenes">>;
  /** The schematic: with a board, what its DRC compares it with. */
  schematic?: SchematicFiles | null;
  /** For DRC and ERC: the library tables and libraries of the organization, by path. */
  orgLibraries?: Record<string, Uint8Array>;
}

/** Every file the job wrote, and KiCad's report. A check that failed for what it found (exit code 5) has files too. */
export interface JobsetJobResult extends PcbExportResult {
  /** A rendering's models, and the scenes made for them (PcbRenderResult). */
  models?: PcbRenderResult["models"];
  newScenes?: Record<string, Uint8Array>;
}

/** An export of the board or the schematic with its options (PcbExportJob, SchExportJob), whose entry in a jobset is wanted. */
export interface JobsetEntryJob {
  command: string;
  options: PcbExportOptions;
  board?: BoardFiles;
  schematic?: SchematicFiles;
}

/** The types that read the board's 3D models. */
export const JOBSET_3D: ReadonlySet<string> = new Set(["pcb_render", "pcb_export_3d", "pcb_export_idf"]);

const jobsetKind = (job: JobsetJob) => (JOBSET_3D.has(job.job.type) ? "jobset3d" : "jobset");

/** A board's snapshot, as the jobs that load one take it. */
export interface BoardFiles {
  pcb: Uint8Array;
  pro: Uint8Array | null;
  stem: string;
}

/** The pin map of a project's chips (pin-map.ts), with what its board has on their pads if it has one. */
export interface PinMapJob {
  schematic: SchematicFiles;
  board: BoardFiles | null;
  /** The chip modules that the project has of its own (project-chips.ts). */
  modules: ModuleFile[];
}
/** The chips' maps, or why there are none: one of the project's own modules is wrong. */
export type PinMapResult = { chips: ChipMap[] } | { unusable: string };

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

/** Who a job's time counts for (quotas.ts): standing() when it might run next (null: nobody), then charge() with the ms
 *  it ran. */
export interface JobMeter {
  standing(): Promise<Standing | null>;
  charge(who: Standing, kind: JobKind, ms: number): void;
}

/** What each of the worker's jobs counts as (unmetered ones aren't here). */
const KINDS: Record<string, JobKind> = {
  drc: "drc",
  erc: "erc",
  fill: "fill",
  schExport: "export",
  pcbExport: "export",
  pcbModels: "3d",
  pcbRender: "3d",
  pcbModel: "3d",
  jobset: "export",
  jobset3d: "3d",
  jobsetEntry: "export",
  pinMap: "export",
  mcadExport: "mcad",
  mcadApply: "mcad",
};

/** The jobs a document (or a request) runs: JobRunner's, or a view of them counted for someone (JobRunner.metered). */
export type Jobs = Pick<
  JobRunner,
  "routers" | "boardSide" | "mcad" | "autoroute" | "drc" | "erc" | "schExport" | "pcbExport" | "pcbModels" | "pcbRender" | "pcbModel" | "jobset" | "jobsetEntry" | "pinMap" | "fill" | "exportOlder"
>;

/** The global the core runs on (the server's lib has no WebAssembly types). */
declare const WebAssembly: { RuntimeError: new (message?: string) => Error };

/** A worker's answer to job @a id that threw @a e. An Emscripten abort (KiCad's "not available" stubs, a failed
 *  assert) and a wasm trap throw a RuntimeError and leave the core unusable, so they are fatal: the runner replaces
 *  the worker. KiCad's own exceptions are not. */
export function jobFailure(id: number, e: unknown): Reply {
  return { id, ok: false, error: String((e as Error)?.stack ?? e), fatal: e instanceof WebAssembly.RuntimeError };
}

/** A job waiting for the worker. */
interface QueuedJob extends Waiting {
  message: { id: number; kind: string };
  done: (r: Reply, who: Standing | null) => void;
}

const nobody = () => Promise.resolve(null);

export class JobRunner {
  private worker: Worker | null = null;
  private nextId = 1;
  /** The jobs waiting for the worker, which has one at a time: whose is next is decided when it is free. */
  private readonly queue = new Set<QueuedJob>();
  private choosing = false;
  /** The worker's job now. */
  private current: { id: number; worker: Worker; done: (r: Reply) => void } | null = null;
  private closed = false;
  private idle: NodeJS.Timeout | undefined;
  private readonly coreOptions: JobWorkerOptions;
  private readonly workerUrl: URL;
  /** The autorouters (router/) this server has; runs share `routeSlots` at a time. */
  readonly routers: Routers;
  private readonly routes: RouteQueue;
  /** The most memory a run of each router took so far. */
  private readonly routeMemory = new Map<AutorouterId, number>();
  /** Every autoroute run, for Prometheus. */
  readonly metrics: AutorouteMetrics;

  /** @a workerUrl: the job worker's script, @a memory: the memory there is (tests give stand-ins). */
  constructor(
    coreOptions: JobWorkerOptions,
    routers = new Routers(),
    routeSlots = 1,
    workerUrl = new URL("./job-worker.ts", import.meta.url),
    memory: () => Promise<Memory | null> = readMemory,
  ) {
    this.coreOptions = coreOptions;
    this.routers = routers;
    this.metrics = new AutorouteMetrics(
      routers.infos.map((r) => r.id),
      routeSlots,
      () => this.routes.counts,
    );
    this.routes = new RouteQueue({ slots: routeSlots, memory, watch: this.metrics });
    this.workerUrl = workerUrl;
  }

  /** Route a board (router/router.ts autoroute(), its board side on the job worker's core) when it is its turn for one
   *  of the server's autoroute slots (route-queue.ts): a run takes all the cores it is given for minutes. Rejects with
   *  AutorouteCancelled if @a signal aborts. */
  autoroute(
    router: Router,
    at: () => BoardSnapshot,
    options: AutorouteOptions,
    onProgress: (p: AutorouteProgress) => void,
    signal: AbortSignal,
    importOptions: { save?: boolean } = {},
  ): Promise<Autorouted> {
    return this.route(undefined, router, at, options, onProgress, signal, importOptions);
  }

  /** autoroute(), its turn and its time in the slot @a meter's. */
  private async route(
    meter: JobMeter | undefined,
    router: Router,
    at: () => BoardSnapshot,
    options: AutorouteOptions,
    onProgress: (p: AutorouteProgress) => void,
    signal: AbortSignal,
    importOptions: { save?: boolean },
  ): Promise<Autorouted> {
    const run = this.metrics.run(router.id, router.timeLimit(options));
    try {
      const r = await this.routes.add({
        standing: meter ? () => meter.standing() : nobody,
        signal,
        onProgress,
        limitMs: router.timeLimit(options) * 1000,
        memory: () => Math.max(router.memory, this.routeMemory.get(router.id) ?? 0),
        onStart: (who) => run.gotSlot(who?.background ?? false),
        charge: (who, ms) => {
          this.metrics.jobTime("autoroute", who?.background ?? false, ms);
          if (who) meter?.charge(who, "autoroute", ms);
        },
        run: (a) =>
          autoroute(this.boardSide, router, at, options, a.onProgress, a.signal, importOptions, {
            exported: (nets) => run.exported(nets),
            started: (p) => a.started(p),
            exited: (usage) => {
              a.exited();
              run.exited(usage);
              if (usage.peakBytes !== null) this.routeMemory.set(router.id, Math.max(usage.peakBytes, this.routeMemory.get(router.id) ?? 0));
            },
          }),
      });
      run.finished(r.imported.unconnected);
      return r;
    } catch (e) {
      run.stopped(signal.aborted || e instanceof AutorouteCancelled);
      throw e;
    }
  }

  private ensure(): Worker {
    if (this.worker) return this.worker;
    // The core with OCCT (kicad-web-core-mcad): the browsers' core plus the 3D model exports. The background worker makes
    // none, and takes one core of the machine at most
    const own: Partial<JobWorkerOptions> = this.coreOptions.background ? { build: "kicad-web-core", threads: 1 } : { build: "kicad-web-core-mcad" };
    const w = new Worker(this.workerUrl, { workerData: { ...this.coreOptions, ...own } satisfies JobWorkerOptions });
    w.on("message", (r: Reply) => {
      if (this.current?.worker !== w || this.current.id !== r.id) return;
      if (!r.ok && r.fatal) this.replace(w);
      this.current.done(r);
    });
    // The thread itself died (an uncaught error, out of memory): its job fails, the next one gets a new thread
    const died = (error: string) => {
      if (this.worker === w) this.worker = null;
      if (this.current?.worker === w) this.current.done({ id: this.current.id, ok: false, error });
    };
    w.on("error", (e) => died(String((e as Error)?.stack ?? e)));
    w.on("exit", (code) => died(`job worker exited (${code})`));
    this.worker = w;
    return w;
  }

  /** @a w's core answered a job with an abort: end it. The next job gets a new worker and core. */
  private replace(w: Worker) {
    if (this.worker === w) this.worker = null;
    console.error("job worker: the core aborted; starting a new one");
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

  /** A job of a jobset, on a snapshot of the board or the schematic. */
  jobset(job: JobsetJob): Promise<JobsetJobResult> {
    return this.run<JobsetJobResult>(jobsetKind(job), job);
  }

  /** An export's options as a job of a jobset. Throws KiCad's reason when there is no such job. */
  jobsetEntry(job: JobsetEntryJob): Promise<JobsetEntry> {
    return this.run<JobsetEntry>("jobsetEntry", job);
  }

  /** What the chips' pins are for (pin-map.ts). */
  pinMap(job: PinMapJob): Promise<PinMapResult> {
    return this.run<PinMapResult>("pinMap", job);
  }

  /** Fill every zone (KiCad's Fill All Zones), or only `zones`, on a snapshot of the document at a seq. */
  fill(job: DrcJob & { zones?: string[] }): Promise<FillResult> {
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
   * These jobs, each in the turn of @a meter's org and its time charged to it. Not charged on their own: a download in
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
      autoroute: (router, at, options, onProgress, signal, importOptions = {}) =>
        this.route(meter, router, at, options, onProgress, signal, importOptions),
      drc: (job) => run<DrcResult>("drc", job),
      erc: (job) => run<ErcResult>("erc", job),
      schExport: (job) => run<SchExportResult>("schExport", job),
      pcbExport: (job) => run<PcbExportResult>("pcbExport", job),
      pcbModels: (job) => run<PcbModelsResult>("pcbModels", job),
      pcbRender: (job) => run<PcbRenderResult>("pcbRender", job),
      pcbModel: (job) => run<PcbModelResult>("pcbModel", job),
      jobset: (job) => run<JobsetJobResult>(jobsetKind(job), job),
      jobsetEntry: (job) => run<JobsetEntry>("jobsetEntry", job),
      pinMap: (job) => run<PinMapResult>("pinMap", job),
      fill: (job) => run<FillResult>("fill", job),
      exportOlder: (job) => this.exportOlder(job),
    };
  }

  private run<T>(kind: string, job: object, meter?: JobMeter): Promise<T> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const queued: QueuedJob = {
        seq: id,
        message: { id, kind, ...job },
        standing: meter ? () => meter.standing() : nobody,
        fail: (e) => {
          this.queue.delete(queued);
          reject(e);
        },
        done: (r, who) => {
          if (meter && r.ms !== undefined) {
            this.metrics.jobTime(KINDS[kind], who?.background ?? false, r.ms);
            if (who) meter.charge(who, KINDS[kind], r.ms);
          }
          if (r.ok) resolve(r.result as T);
          else reject(new Error(r.error));
        },
      };
      clearTimeout(this.idle);
      this.queue.add(queued);
      void this.next();
    });
  }

  /** Give the worker, once it is free, the job whose turn it is. */
  private async next() {
    if (this.choosing) return;
    this.choosing = true;
    while (!this.current && this.queue.size && !this.closed) {
      const [first] = await inTurn([...this.queue]);
      if (!first || this.closed) continue;
      const { item, standing } = first;
      this.queue.delete(item);
      const worker = this.ensure();
      const { id } = item.message;
      this.current = {
        id,
        worker,
        done: (r) => {
          this.current = null;
          item.done(r, standing);
          void this.next();
        },
      };
      try {
        worker.postMessage(item.message);
      } catch (e) {
        // (Something in it can't be sent to a thread)
        this.current = null;
        item.fail(e as Error);
      }
    }
    this.choosing = false;
    if (this.coreOptions.background && !this.current && !this.queue.size && !this.closed) {
      clearTimeout(this.idle);
      this.idle = setTimeout(() => {
        const w = this.worker;
        this.worker = null;
        void w?.terminate();
      }, this.coreOptions.idleMs ?? 10 * 60_000);
      this.idle.unref();
    }
  }

  async close() {
    this.closed = true;
    clearTimeout(this.idle);
    for (const q of this.queue) q.fail(new Error("the server is closing"));
    await this.worker?.terminate();
    this.worker = null;
  }
}
