// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The router seam (plans/autoroute.md): a board snapshot goes in, tracks and vias come out as one op
// group. Two halves:
//
//  - the board side, in KiCad's core (core-harness/src/autoroute.h): the board as a Specctra DSN
//    design, and a router's Specctra session back onto a board as one capturing commit. KiCad's own
//    conversion, the same for every router that speaks Specctra.
//  - a Router: design in, session out, with progress and cancel. Backend #1 is Freerouting, run as a
//    separate process (freerouting.ts). A router that does not speak Specctra would bring its own
//    board side behind the same autoroute() call.
//
// autoroute() runs the two halves: export at one snapshot, route, import onto the newest snapshot
// (a routing run takes minutes; collaborators keep editing meanwhile).

import type { AutorouteOptions, AutorouteProgress, CapturedOp } from "../../../app/src/collab/protocol.ts";

export type { AutorouteOptions, AutorouteProgress };

/** A board as a job sees it: the file as KiCad saves it at a seq, its project file, its stem. */
export interface BoardSnapshot {
  pcb: Uint8Array;
  pro: Uint8Array | null;
  stem: string;
  seq: number;
}

/** The board side's export (AutorouteExportDsn). */
export interface DsnExport {
  dsn: string;
  /** Net classes the router must leave alone (the nets not selected). */
  ignoreClasses: string[];
  /** Tracks and vias the router may replace (KIIDs); the rest went out fixed. */
  routable: string[];
  /** How many nets the router is asked to route. */
  nets: number;
  report: { severity: string; text: string }[];
}

/** The board side's import (AutorouteImportSes) onto a snapshot. */
export interface SesImport {
  seq: number;
  ops: CapturedOp[];
  added: number;
  removed: number;
  kept: number;
  skipped: number;
  unconnected: number;
  report: { severity: string; text: string }[];
  /** The board file after the import (when asked: `save`). */
  pcb?: Uint8Array;
}

/** KiCad's Specctra conversion, wherever the core runs (a job worker, or in process for the CLI). */
export interface BoardSide {
  exportDsn(board: BoardSnapshot, options: { keepExisting?: boolean; nets?: string[]; boardMinimums?: boolean }): Promise<DsnExport>;
  importSes(board: BoardSnapshot, ses: string, options: { routable: string[]; save?: boolean }): Promise<SesImport>;
}

/** What a router gets: the design, the nets it must not route, and the files it may read rules from. */
export interface RouteInput {
  stem: string;
  dsn: string;
  ignoreClasses: string[];
  /** The board's .kicad_pro and .kicad_pcb at the export's seq (Freerouting reads KiCad's
   *  minimum widths, clearances and zones from them). */
  pro: Uint8Array | null;
  pcb: Uint8Array | null;
}

export interface RouteResult {
  /** The Specctra session text. */
  ses: string;
  /** The last progress the router reported. */
  last: AutorouteProgress | null;
  ms: number;
}

export interface Router {
  /** Shown to users ("Freerouting 2.6.0"). */
  readonly name: string;
  /** Route a design. Rejects with AbortError when @a signal aborts (the router process is stopped). */
  route(input: RouteInput, options: AutorouteOptions, onProgress: (p: AutorouteProgress) => void, signal: AbortSignal): Promise<RouteResult>;
}

export class AutorouteCancelled extends Error {
  constructor() {
    super("autoroute cancelled");
    this.name = "AbortError";
  }
}

/**
 * Route a board: export at the snapshot @a at() gives now, route, then import the session onto the
 * snapshot @a at() gives after routing. Removes are limited to what the export let the router
 * replace, so a track drawn meanwhile stays. Returns the import (ops against its seq) and the route.
 */
export async function autoroute(
  side: BoardSide,
  router: Router,
  at: () => BoardSnapshot,
  options: AutorouteOptions,
  onProgress: (p: AutorouteProgress) => void,
  signal: AbortSignal,
  importOptions: { save?: boolean } = {},
): Promise<{ exported: DsnExport; route: RouteResult; imported: SesImport; from: number }> {
  const start = at();
  onProgress({ stage: "export", message: "Exporting the board for the router" });
  // The board's minimum clearance and width go to the router as KiCad's DRC applies them
  const exported = await side.exportDsn(start, { keepExisting: options.keepExisting, nets: options.nets, boardMinimums: true });
  if (signal.aborted) throw new AutorouteCancelled();
  if (exported.nets === 0) throw new Error(options.nets?.length ? "none of the selected nets is on the board" : "the board has no nets to route");
  const route = await router.route(
    { stem: start.stem, dsn: exported.dsn, ignoreClasses: exported.ignoreClasses, pro: start.pro, pcb: start.pcb },
    options,
    onProgress,
    signal,
  );
  if (signal.aborted) throw new AutorouteCancelled();
  onProgress({ stage: "import", message: "Applying the routes to the board" });
  const imported = await side.importSes(at(), route.ses, { routable: exported.routable, ...importOptions });
  return { exported, route, imported, from: start.seq };
}
