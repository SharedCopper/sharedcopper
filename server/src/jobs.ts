// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Heavy jobs (report §3.4b): each runs on a job worker (a worker thread with its own copy of the
// core) against a snapshot of the document at one seq, so the session keeps sequencing ops while it
// runs. M2 runs the wasm core here; a native compute worker can take the same messages later.

import { Worker } from "node:worker_threads";
import type { CapturedOp, DrcResult } from "../../app/src/collab/protocol.ts";
import type { CoreOptions, ExportReport } from "./core.ts";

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

  constructor(coreOptions: CoreOptions) {
    this.coreOptions = coreOptions;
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

  /** Fill every zone (KiCad's Fill All Zones) on a snapshot of the document at a seq. */
  fill(job: DrcJob): Promise<FillResult> {
    return this.run<FillResult>("fill", job);
  }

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
