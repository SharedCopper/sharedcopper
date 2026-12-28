// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Autorouting's board side on a core (core-harness/src/autoroute.h): the job worker runs these on its
// core (job-worker.ts), the command line on one in its own process (scripts/autoroute/route.ts).

import type { KiCadCore } from "../core.ts";
import type { BoardSide, BoardSnapshot, DsnExport, ExportOptions, ImportOptions, SesImport } from "./router.ts";

export function exportDsnOn(c: KiCadCore, board: BoardSnapshot, options: ExportOptions): DsnExport {
  const h = c.loadBoardNamed(board.pcb, board.pro, board.stem);
  try {
    const r = JSON.parse(c.autorouteExportDsn(h, JSON.stringify({ ...options, swaps: options.swaps ?? [], rules: true }))) as DsnExport & { ok: boolean; error?: string };
    if (!r.ok) throw new Error(`DSN export: ${r.error ?? "failed"}`);
    return {
      dsn: r.dsn,
      ignoreClasses: r.ignoreClasses,
      routable: r.routable,
      nets: r.nets,
      minTrackWidth: r.minTrackWidth,
      rules: r.rules,
      swaps: r.swaps,
      report: r.report,
    };
  } finally {
    c.freeBoard(h);
  }
}

/** The session onto @a board; with `save`, also the board file after (KiCad's formatter). */
export function importSesOn(c: KiCadCore, board: BoardSnapshot, ses: string, options: ImportOptions): SesImport {
  const h = c.loadBoardNamed(board.pcb, board.pro, board.stem);
  try {
    const r = JSON.parse(c.autorouteImportSes(h, ses, JSON.stringify({ routable: options.routable, swaps: options.swaps }))) as SesImport & { ok: boolean; error?: string };
    if (!r.ok) throw new Error(`session import: ${r.error ?? "failed"}`);
    const out: SesImport = {
      seq: board.seq,
      ops: r.ops,
      added: r.added,
      removed: r.removed,
      kept: r.kept,
      skipped: r.skipped,
      unconnected: r.unconnected,
      swapped: r.swapped,
      report: r.report,
    };
    if (options.save) out.pcb = c.saveBoard(h);
    return out;
  } finally {
    c.freeBoard(h);
  }
}

/** The board side on a core in this thread. */
export function coreBoardSide(c: KiCadCore): BoardSide {
  return {
    exportDsn: async (board, options) => exportDsnOn(c, board, options),
    importSes: async (board, ses, options) => importSesOn(c, board, ses, options),
  };
}
