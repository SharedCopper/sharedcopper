// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Job worker thread (jobs.ts): its own copy of the core; runs one job at a time on a snapshot of a
// document (the board as KiCad saved it at the job's seq) and replies with the result tagged with
// that seq. A job that aborts the core is answered as fatal, and the runner moves on to a new worker.

import { parentPort, workerData } from "node:worker_threads";
import type { DrcMarker, DrcResult, ErcResult } from "../../app/src/collab/protocol.ts";
import { loadCore, type CoreOptions, type ExportReport, type KiCadCore } from "./core.ts";
import { jobFailure } from "./jobs.ts";
import { exportDsnOn, importSesOn } from "./router/board-side.ts";

interface DrcReport {
  summary: { violations: number; unconnected: number; timings_ms?: Record<string, number>; error?: string };
  report: {
    coordinate_units?: string;
    violations?: DrcReportItem[];
    unconnected_items?: DrcReportItem[];
  };
}

interface DrcReportItem {
  type: string;
  severity: string;
  description: string;
  pos?: { x: number; y: number };
  items?: { uuid: string; pos?: { x: number; y: number } }[];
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
    const marker = (v: DrcReportItem): DrcMarker => {
      const pos = v.pos ?? v.items?.[0]?.pos ?? { x: 0, y: 0 };
      return {
        type: v.type,
        severity: v.severity,
        description: v.description,
        x: Math.round(pos.x * scale),
        y: Math.round(pos.y * scale),
        items: (v.items ?? []).map((i) => i.uuid),
      };
    };
    return {
      seq: job.seq,
      violations: r.summary.violations,
      unconnected: r.summary.unconnected,
      markers: (r.report.violations ?? []).map(marker),
      unconnectedItems: (r.report.unconnected_items ?? []).map(marker),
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

/** eeschema's ERC (core-harness/src/sch_erc.h) on the schematic as the snapshot has it. */
function erc(c: KiCadCore, job: { files: Record<string, Uint8Array>; root: string; seq: number }): ErcResult {
  const h = c.schLoad(job.files, job.root);
  try {
    const r = JSON.parse(c.schErcRun(h)) as Omit<ErcResult, "seq"> & { ok: boolean; error?: string };
    if (!r.ok) throw new Error(r.error ?? "ERC failed");
    return { seq: job.seq, errors: r.errors, warnings: r.warnings, excluded: r.excluded, violations: r.violations, ms: r.ms };
  } finally {
    c.schFree(h);
  }
}

/** kicad-cli's BOM exports (core-harness/src/sch_fields_table.h) on the schematic as the snapshot has it. */
function schExport(c: KiCadCore, job: { files: Record<string, Uint8Array>; root: string; kind: string; options: Record<string, unknown> }) {
  const h = c.schLoad(job.files, job.root);
  try {
    if (job.kind === "bom") return JSON.parse(c.schBomJob(h, JSON.stringify(job.options ?? {}))) as unknown;
    if (job.kind === "bomXml") return JSON.parse(c.schBomXml(h)) as unknown;
    // plots and netlists (core-harness/src/sch_exports.h)
    if (job.kind === "plot") return JSON.parse(c.schPlotJob(h, JSON.stringify(job.options ?? {}))) as unknown;
    if (job.kind === "netlist") return JSON.parse(c.schNetlistJob(h, JSON.stringify(job.options ?? {}))) as unknown;
    throw new Error(`unknown export ${job.kind}`);
  } finally {
    c.schFree(h);
  }
}

/** kicad-cli's `pcb export <command>` (core-harness/src/pcb_exports.h) on the board as the snapshot has it. */
function pcbExport(c: KiCadCore, job: { pcb: Uint8Array; pro: Uint8Array | null; stem: string; command: string; options: unknown }) {
  const h = c.loadBoardNamed(job.pcb, job.pro, job.stem);
  try {
    return JSON.parse(c.pcbExportJob(h, job.command, JSON.stringify(job.options ?? {}))) as unknown;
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

type JobMessage = {
  id: number;
  kind: string;
  pcb: Uint8Array;
  pro: Uint8Array | null;
  stem: string;
  seq: number;
  target: string;
  force: boolean;
  files: Record<string, Uint8Array>;
  root: string;
  exportKind: string;
  command: string;
  options: Record<string, unknown>;
  ses: string;
  routeOptions: { keepExisting?: boolean; nets?: string[]; boardMinimums?: boolean; routable: string[]; save?: boolean };
};

parentPort!.on("message", async (msg: JobMessage) => {
  try {
    const c = await getCore();
    if (msg.kind === "warm") return;
    if (msg.kind === "drc") return parentPort!.postMessage({ id: msg.id, ok: true, result: drc(c, msg) });
    if (msg.kind === "fill") return parentPort!.postMessage({ id: msg.id, ok: true, result: fill(c, msg) });
    if (msg.kind === "erc") return parentPort!.postMessage({ id: msg.id, ok: true, result: erc(c, msg) });
    if (msg.kind === "autorouteExport") return parentPort!.postMessage({ id: msg.id, ok: true, result: exportDsnOn(c, msg, msg.routeOptions) });
    if (msg.kind === "autorouteImport") {
      const result = importSesOn(c, msg, msg.ses, msg.routeOptions);
      return parentPort!.postMessage({ id: msg.id, ok: true, result }, result.pcb ? [result.pcb.buffer as ArrayBuffer] : []);
    }
    if (msg.kind === "schExport")
      return parentPort!.postMessage({ id: msg.id, ok: true, result: schExport(c, { ...msg, kind: msg.exportKind }) });
    if (msg.kind === "pcbExport") return parentPort!.postMessage({ id: msg.id, ok: true, result: pcbExport(c, msg) });
    if (msg.kind === "export") {
      const result = exportOlder(c, msg);
      return parentPort!.postMessage({ id: msg.id, ok: true, result }, result.data ? [result.data.buffer as ArrayBuffer] : []);
    }
    throw new Error(`unknown job kind ${msg.kind}`);
  } catch (e) {
    parentPort!.postMessage(jobFailure(msg.id, e));
  }
});
