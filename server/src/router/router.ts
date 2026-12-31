// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The router seam (plans/autoroute.md): a board snapshot goes in, tracks and vias come out as one op
// group. Two halves:
//
//  - the board side, in KiCad's core (core-harness/src/autoroute.h): the board as a Specctra DSN
//    design, and a router's Specctra session back onto a board as one capturing commit. KiCad's own
//    conversion, the same for every router that speaks Specctra.
//  - a Router: design in, session out, with progress and cancel. The backends are Freerouting
//    (freerouting.ts) and SharedCopper Router (sharedcopper.ts), each run as a separate process
//    (process.ts). A router that does not speak Specctra would bring its own board side behind the
//    same autoroute() call. Routers holds the ones a server has.
//
// autoroute() runs the two halves: export at one snapshot, route, import onto the newest snapshot
// (a routing run takes minutes; collaborators keep editing meanwhile).

import type { AutorouteOptions, AutorouteProgress, AutorouterId, AutorouterInfo, AutorouteSwap, AutorouteSwapped, CapturedOp } from "../../../app/src/collab/protocol.ts";

export type { AutorouteOptions, AutorouteProgress };

/** A board as a job sees it: the file as KiCad saves it at a seq, its project file, its stem. */
export interface BoardSnapshot {
  pcb: Uint8Array;
  pro: Uint8Array | null;
  stem: string;
  seq: number;
}

/** What a design leaves out of the board's rules (core-harness/src/autoroute_rules.h): lengths in mm, points on the
 *  board (y down), and only nets, copper layers, and zones the design has. */
export interface BoardRules {
  /** The smallest via diameter every routed net may have (0: no minimum). */
  minViaDiameter: number;
  diffPairs: { positive: string; negative: string; width?: number; gap?: number }[];
  lengths: { net: string; min?: number; max?: number }[];
  skewGroups: { name: string; nets: string[]; maxSkew: number }[];
  zones: { net: string; layers: string[]; clearance: number; minWidth: number }[];
  /** Areas that no zone fills. */
  noPour: { layers: string[]; outline: [number, number][]; holes: [number, number][][] }[];
  /** Length and skew rules with no form here, and why. */
  notSent: string[];
}

/** A swap the router is offered, and the nets its units' pads have at the export. */
export type BoardSwap = AutorouteSwap & { nets: string[][] };

/** The board side's export (AutorouteExportDsn). */
export interface DsnExport {
  dsn: string;
  /** Net classes the router must leave alone (the nets not selected). */
  ignoreClasses: string[];
  /** Tracks and vias the router may replace (KIIDs); the rest went out fixed. */
  routable: string[];
  /** How many nets the router is asked to route. */
  nets: number;
  /** The board's minimum track width (mm). */
  minTrackWidth: number;
  /** The rules the design leaves out; an error if the board's custom rules do not parse. */
  rules: BoardRules | { error: string };
  /** The options' swaps as the board allows them (without units that have a net not to route), with their nets. */
  swaps: BoardSwap[];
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
  /** The nets the session moved between pads, within the export's swaps. */
  swapped: AutorouteSwapped[];
  report: { severity: string; text: string }[];
  /** The board file after the import (when asked: `save`). */
  pcb?: Uint8Array;
}

export interface ExportOptions {
  keepExisting?: boolean;
  nets?: string[];
  boardMinimums?: boolean;
  swaps?: AutorouteSwap[];
}

export interface ImportOptions {
  /** The export's. */
  routable: string[];
  swaps: BoardSwap[];
  save?: boolean;
}

/** KiCad's Specctra conversion, wherever the core runs (a job worker, or in process for the CLI). */
export interface BoardSide {
  exportDsn(board: BoardSnapshot, options: ExportOptions): Promise<DsnExport>;
  importSes(board: BoardSnapshot, ses: string, options: ImportOptions): Promise<SesImport>;
}

/** What a router gets: the design, the nets it must not route, and the files it may read rules from. */
export interface RouteInput {
  stem: string;
  dsn: string;
  ignoreClasses: string[];
  /** The board's minimum track width (mm): a design has only its net classes' widths. */
  minTrackWidth: number;
  /** The other rules a design leaves out. */
  rules: DsnExport["rules"];
  /** Pins whose nets it may trade. */
  swaps: BoardSwap[];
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

/** What a router's process took, however it ended. */
export interface RouterUsage {
  ms: number;
  /** Its peak resident memory, where the system says (Linux) and it ran long enough to be asked. */
  peakBytes: number | null;
}

/** A router's process while it runs (process.ts). */
export interface RouterProcess {
  /** Its peak resident memory so far (RouterUsage.peakBytes). */
  readonly peakBytes: number | null;
  /** Stop its threads where they are, and let them go on. (Not on Windows: it just goes on.) */
  pause(): void;
  resume(): void;
}

/** Told how a run goes (metrics.ts, route-queue.ts). */
export interface RunWatch {
  /** The design is out, with @a nets for the router to route. */
  exported(nets: number): void;
  /** The router's process started. */
  started?(process: RouterProcess): void;
  /** The router's process ended: by itself, failed, or stopped. */
  exited(usage: RouterUsage): void;
}

export interface Router extends Readonly<AutorouterInfo> {
  /** Why this router cannot do what @a options ask, or null if it can. */
  refusal(options: AutorouteOptions): string | null;
  /** The seconds a run with @a options may route for. */
  timeLimit(options: AutorouteOptions): number;
  /** The most memory a run is expected to take, bytes. */
  readonly memory: number;
  /** Route a design. Rejects with AbortError when @a signal aborts (the router process is stopped). */
  route(
    input: RouteInput,
    options: AutorouteOptions,
    onProgress: (p: AutorouteProgress) => void,
    signal: AbortSignal,
    onExit?: (usage: RouterUsage) => void,
    onStart?: (process: RouterProcess) => void,
  ): Promise<RouteResult>;
}

const ROUTER_IDS: readonly AutorouterId[] = ["freerouting", "sharedcopper"];

export function isRouterId(id: unknown): id is AutorouterId {
  return (ROUTER_IDS as readonly unknown[]).includes(id);
}

/** The most pins a run's swaps may name in all. */
const MAX_SWAP_PINS = 20_000;

/** What is wrong with a run's swaps, or null. (Whether the board has these pins, the export says.) */
export function badSwaps(swaps: unknown): string | null {
  if (swaps === undefined) return null;
  if (!Array.isArray(swaps)) return "swaps: expected a list";
  let pins = 0;
  for (const s of swaps as Partial<AutorouteSwap>[]) {
    if (!s || typeof s.name !== "string" || typeof s.part !== "string" || (s.kind !== "pins" && s.kind !== "units") || !Array.isArray(s.units))
      return "swaps: expected {name, part, kind, units} in each";
    const size = Array.isArray(s.units[0]) ? s.units[0].length : 0;
    if (s.units.length < 2 || !size || !s.units.every((u) => Array.isArray(u) && u.length === size && u.every((p) => typeof p === "string" && p)))
      return `swaps: the units of ${s.part} are not lists of as many pins`;
    pins += s.units.length * size;
  }
  return pins > MAX_SWAP_PINS ? `swaps: more than ${MAX_SWAP_PINS} pins` : null;
}

/** The routers a server has, the default first. */
export class Routers {
  private readonly list: readonly Router[];

  constructor(routers: readonly (Router | null)[] = []) {
    this.list = routers.filter((r) => r !== null);
  }

  get infos(): AutorouterInfo[] {
    return this.list.map(({ id, label, name }) => ({ id, label, name }));
  }

  /** The router @a options ask for, or the default if they name none. Throws, saying why, if that router is
   *  unknown, not here, or cannot do what they ask: another one never stands in for it. */
  pick(options: AutorouteOptions): Router {
    const id: unknown = options.router;
    if (!this.list.length) throw new Error("autorouting is not set up on this server");
    if (id !== undefined && !isRouterId(id)) throw new Error(`unknown router ${JSON.stringify(id)}: expected ${ROUTER_IDS.join(" or ")}`);
    const router = id === undefined ? this.list[0] : this.list.find((r) => r.id === id);
    if (!router) throw new Error(`router "${id}" is not set up on this server (available: ${this.list.map((r) => r.id).join(", ")})`);
    const refusal = badSwaps(options.swaps) ?? router.refusal(options);
    if (refusal) throw new Error(refusal);
    return router;
  }
}

/** AUTOROUTE_THREADS, a router's threads per run (default: one less than the cores). Throws on a bad value. */
export function autorouteThreads(env: NodeJS.ProcessEnv, cpus: number): number {
  const threads = Number(env.AUTOROUTE_THREADS ?? Math.max(1, cpus - 1));
  if (!Number.isInteger(threads) || threads < 1) throw new Error(`AUTOROUTE_THREADS must be a whole number, at least 1 (got ${JSON.stringify(env.AUTOROUTE_THREADS)})`);
  return threads;
}

/** A run never goes past this, whatever its options ask for. */
export const MAX_TIME_LIMIT_S = 2 * 60 * 60;

/** A run's wall-clock budget in whole seconds: what its options ask for, else @a byDefault. */
export function timeLimitOf(options: AutorouteOptions, byDefault: number): number {
  return Math.max(10, Math.min(MAX_TIME_LIMIT_S, Math.round(options.timeLimit ?? byDefault)));
}

export class AutorouteCancelled extends Error {
  constructor() {
    super("autoroute cancelled");
    this.name = "AbortError";
  }
}

/** What autoroute() gives: the import (ops against its seq), and the route it came from. */
export interface Autorouted {
  exported: DsnExport;
  route: RouteResult;
  imported: SesImport;
  /** The seq the board was exported at. */
  from: number;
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
  watch?: RunWatch,
): Promise<Autorouted> {
  const start = at();
  onProgress({ stage: "export", message: "Exporting the board for the router" });
  // The board's minimum clearance and width go to the router as KiCad's DRC applies them
  const exported = await side.exportDsn(start, { keepExisting: options.keepExisting, nets: options.nets, boardMinimums: true, swaps: options.swaps });
  if (signal.aborted) throw new AutorouteCancelled();
  watch?.exported(exported.nets);
  if (exported.nets === 0) throw new Error(options.nets?.length ? "none of the selected nets is on the board" : "the board has no nets to route");
  const route = await router.route(
    {
      stem: start.stem,
      dsn: exported.dsn,
      ignoreClasses: exported.ignoreClasses,
      minTrackWidth: exported.minTrackWidth,
      rules: exported.rules,
      swaps: exported.swaps,
      pro: start.pro,
      pcb: start.pcb,
    },
    options,
    onProgress,
    signal,
    watch && ((usage) => watch.exited(usage)),
    watch && ((process) => watch.started?.(process)),
  );
  if (signal.aborted) throw new AutorouteCancelled();
  onProgress({ stage: "import", message: "Applying the routes to the board" });
  const imported = await side.importSes(at(), route.ses, { routable: exported.routable, swaps: exported.swaps, ...importOptions });
  return { exported, route, imported, from: start.seq };
}
