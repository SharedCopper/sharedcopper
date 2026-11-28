// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Heavy jobs (report §3.4b): each runs on a job worker (a worker thread with its own copy of the
// core) against a snapshot of the document at one seq, so the session keeps sequencing ops while it
// runs. M2 runs the wasm core here; a native compute worker can take the same messages later.

import { Worker } from "node:worker_threads";
import type { CapturedOp, DrcResult, ErcResult } from "../../app/src/collab/protocol.ts";
import type { CoreOptions, ExportReport } from "./core.ts";
import { AutorouteCancelled, type BoardSide, type BoardSnapshot, type DsnExport, type Router, type SesImport } from "./router/router.ts";

export interface DrcJob {
  pcb: Uint8Array;
  pro: Uint8Array | null;
  stem: string;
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

type Reply = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

export class JobRunner {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, (r: Reply) => void>();
  private readonly coreOptions: CoreOptions;
  /** The autorouter (router/), if this server has one; runs share `routeSlots` at a time. */
  readonly router: Router | null;
  private readonly routeSlots: number;
  private routesRunning = 0;
  private readonly routeQueue: (() => void)[] = [];

  constructor(coreOptions: CoreOptions, router: Router | null = null, routeSlots = 1) {
    this.coreOptions = coreOptions;
    this.router = router;
    this.routeSlots = routeSlots;
  }

  /** Run @a f once one of the server's autoroute slots is free (a run takes all the cores it is
   *  given for minutes). Rejects with AutorouteCancelled if @a signal aborts while waiting. */
  async routeSlot<T>(signal: AbortSignal, f: () => Promise<T>): Promise<T> {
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
    const w = new Worker(new URL("./job-worker.ts", import.meta.url), { workerData: this.coreOptions });
    w.on("message", (r: Reply) => {
      this.pending.get(r.id)?.(r);
      this.pending.delete(r.id);
    });
    w.on("error", (e) => {
      for (const p of this.pending.values()) p({ id: 0, ok: false, error: String(e) });
      this.pending.clear();
      this.worker = null;
    });
    this.worker = w;
    return w;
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

  /** Fill every zone (KiCad's Fill All Zones) on a snapshot of the document at a seq. */
  fill(job: DrcJob): Promise<FillResult> {
    return this.run<FillResult>("fill", job);
  }

  /** Autorouting's board side (router/router.ts) on the job worker's core. */
  readonly boardSide: BoardSide = {
    exportDsn: (board: BoardSnapshot, options) => this.run<DsnExport>("autorouteExport", { ...board, routeOptions: options }),
    importSes: (board: BoardSnapshot, ses: string, options) => this.run<SesImport>("autorouteImport", { ...board, ses, routeOptions: options }),
  };

  /** KiCad's export for an older version, on a snapshot of the document. */
  exportOlder(job: ExportJob): Promise<ExportResult> {
    return this.run<ExportResult>("export", job);
  }

  private run<T>(kind: string, job: object): Promise<T> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, (r) => (r.ok ? resolve(r.result as T) : reject(new Error(r.error))));
      this.ensure().postMessage({ id, kind, ...job });
    });
  }

  async close() {
    await this.worker?.terminate();
    this.worker = null;
  }
}
