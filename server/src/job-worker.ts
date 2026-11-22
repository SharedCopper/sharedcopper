// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Job worker thread (jobs.ts): its own copy of the core; runs one job at a time on a snapshot of a
// document (the board as KiCad saved it at the job's seq) and replies with the result tagged with
// that seq.

import { parentPort, workerData } from "node:worker_threads";
import type { DrcMarker, DrcResult } from "../../app/src/collab/protocol.ts";
import { loadCore, type CoreOptions, type ExportReport, type KiCadCore } from "./core.ts";

interface DrcReport {
  summary: { violations: number; unconnected: number; timings_ms?: Record<string, number>; error?: string };
  report: {
    coordinate_units?: string;
    violations?: {
      type: string;
      severity: string;
      description: string;
      pos?: { x: number; y: number };
      items?: { uuid: string; pos?: { x: number; y: number } }[];
    }[];
  };
}

let core: Promise<KiCadCore> | null = null;
const getCore = () => (core ??= loadCore(workerData as CoreOptions));

function drc(c: KiCadCore, job: { pcb: Uint8Array; pro: Uint8Array | null; stem: string; seq: number }): DrcResult {
  const t = performance.now();
  const h = c.loadBoardNamed(job.pcb, job.pro, job.stem);
  try {
    const r = JSON.parse(c.runDrc(h, "{}")) as DrcReport;
    if (r.summary.error) throw new Error(r.summary.error);
    // The report is kicad-cli's JSON (`pcb drc --format json --units mm`): positions in mm
    const scale = r.report.coordinate_units === "in" ? 25.4e6 : r.report.coordinate_units === "mils" ? 25.4e3 : 1e6;
    const markers: DrcMarker[] = (r.report.violations ?? []).map((v) => {
      const pos = v.pos ?? v.items?.[0]?.pos ?? { x: 0, y: 0 };
      return {
        type: v.type,
        severity: v.severity,
        description: v.description,
        x: Math.round(pos.x * scale),
        y: Math.round(pos.y * scale),
        items: (v.items ?? []).map((i) => i.uuid),
      };
    });
    return {
      seq: job.seq,
      violations: r.summary.violations,
      unconnected: r.summary.unconnected,
      markers,
      ms: performance.now() - t,
    };
  } finally {
    c.freeBoard(h);
  }
}

function fill(c: KiCadCore, job: { pcb: Uint8Array; pro: Uint8Array | null; stem: string; seq: number }) {
  const h = c.loadBoardNamed(job.pcb, job.pro, job.stem);
  try {
    const r = JSON.parse(c.zoneFill(h, "[]", false)) as { ok: boolean; error?: string; ops: unknown[]; ms: number; zones: number };
    if (!r.ok) throw new Error(r.error ?? "fill failed");
    return { seq: job.seq, ops: r.ops, ms: r.ms, zones: r.zones };
  } finally {
    c.freeBoard(h);
  }
}

function exportOlder(c: KiCadCore, job: { pcb: Uint8Array; pro: Uint8Array | null; stem: string; target: string; force: boolean }) {
  const h = c.loadBoardNamed(job.pcb, job.pro, job.stem);
  try {
    const r = c.exportOlder(h, JSON.stringify({ target: job.target, force: job.force }));
    return { report: JSON.parse(r.report) as ExportReport, data: r.data };
  } finally {
    c.freeBoard(h);
  }
}

type JobMessage = { id: number; kind: string; pcb: Uint8Array; pro: Uint8Array | null; stem: string; seq: number; target: string; force: boolean };

parentPort!.on("message", async (msg: JobMessage) => {
  try {
    const c = await getCore();
    if (msg.kind === "warm") return;
    if (msg.kind === "drc") return parentPort!.postMessage({ id: msg.id, ok: true, result: drc(c, msg) });
    if (msg.kind === "fill") return parentPort!.postMessage({ id: msg.id, ok: true, result: fill(c, msg) });
    if (msg.kind === "export") {
      const result = exportOlder(c, msg);
      return parentPort!.postMessage({ id: msg.id, ok: true, result }, result.data ? [result.data.buffer as ArrayBuffer] : []);
    }
    throw new Error(`unknown job kind ${msg.kind}`);
  } catch (e) {
    parentPort!.postMessage({ id: msg.id, ok: false, error: String((e as Error)?.stack ?? e) });
  }
});
