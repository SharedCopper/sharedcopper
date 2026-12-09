// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The ECAD-MCAD board side on a core (core-harness/src/mcad.h): the board's geometry out as the neutral
// model, an MCAD tool's changes in as one capturing commit. Runs wherever a core is (a job worker, or in
// process for the command line and tests), on a snapshot of the board, as autoroute's board side does.

import type { CapturedOp } from "../../../app/src/collab/protocol.ts";
import type { KiCadCore } from "../core.ts";
import type { BoardSnapshot } from "../router/router.ts";
import type { McadChange, McadChangeResult, McadExportOptions, McadModel } from "./model.ts";

export type { BoardSnapshot };

/** McadApply onto a snapshot: the ops (one group) and each change's result. */
export interface McadApplyResult {
  seq: number;
  ops: CapturedOp[];
  results: McadChangeResult[];
  /** The board file after (when asked: `save`). */
  pcb?: Uint8Array;
}

export function mcadExportOn(c: KiCadCore, board: BoardSnapshot, options: McadExportOptions = {}): McadModel {
  const h = c.loadBoardNamed(board.pcb, board.pro, board.stem);
  try {
    const r = JSON.parse(c.mcadExport(h, JSON.stringify(options))) as McadModel & { ok: boolean; error?: string };
    if (!r.ok) throw new Error(`MCAD export: ${r.error ?? "failed"}`);
    return { board: r.board, stackup: r.stackup, components: r.components, holes: r.holes, copper: r.copper, keepouts: r.keepouts };
  } finally {
    c.freeBoard(h);
  }
}

export function mcadApplyOn(c: KiCadCore, board: BoardSnapshot, changes: McadChange[], options: { save?: boolean } = {}): McadApplyResult {
  const h = c.loadBoardNamed(board.pcb, board.pro, board.stem);
  try {
    const r = JSON.parse(c.mcadApply(h, JSON.stringify({ changes }))) as { ok: boolean; error?: string; ops: CapturedOp[]; results: McadChangeResult[] };
    if (!r.ok) throw new Error(`MCAD apply: ${r.error ?? "failed"}`);
    const out: McadApplyResult = { seq: board.seq, ops: r.ops, results: r.results };
    if (options.save) out.pcb = c.saveBoard(h);
    return out;
  } finally {
    c.freeBoard(h);
  }
}
