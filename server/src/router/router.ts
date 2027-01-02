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

import type { RouterUse } from "../../../chips/options.ts";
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
  /** The gap is for all copper of the two; `on`: layers with other sizes. */
  diffPairs: { positive: string; negative: string; width?: number; gap?: number; on?: { layers: string[]; width?: number; gap?: number }[] }[];
  lengths: { net: string; min?: number; max?: number }[];
  skewGroups: { name: string; nets: string[]; maxSkew: number }[];
  zones: {
    net: string;
    layers: string[];
    clearance: number;
    minWidth: number;
    priority: number;
    /** How it joins pads. */
    pads?: PadJoint | "thermal_holes";
    thermalGap: number;
    thermalWidth: number;
    /** Around its outline: least x and y, and most. */
    bounds: [number, number, number, number];
  }[];
  /** Areas that no zone fills. */
  noPour: { layers: string[]; outline: BoardPoint[]; holes: BoardPoint[][] }[];
  /** Which no net class goes below. */
  leastClearance: number;
  edgeClearance: number;
  /** Nets with another distance from the board's edge, and their vias, if not the same. */
  edges: { nets: string[]; clearance: number; vias?: number }[];
  holeClearance: number;
  holeToHole: number;
  /** How many spokes a pad that they join to a zone has; not there if the project ignores pads with fewer. */
  leastSpokes?: number;
  leastVia: { diameter: number; drill: number; ring: number };
  /** Clearances from custom rules, where they are not the net classes': of those that hold in a place, the last counts. */
  gaps: { nets?: string[]; from?: string[]; clearance: number; layers?: string[]; area?: BoardPoint[]; both?: boolean; tracksOnly?: boolean; trackToVia?: boolean }[];
  /** Track widths from custom rules. */
  widths: { nets: string[]; layers: string[]; width: number; least?: number }[];
  noTracks: { nets: string[]; layers: string[] }[];
  noVias: string[];
  /** Areas, and whether tracks and vias may be in them. */
  ruleAreas: { layers: string[]; outline: BoardPoint[]; tracks: boolean; vias: boolean }[];
  /** Where only `net`, if any, may be: holes, cutouts, openings in the solder mask, copper over pads. `edge`: how far at
   *  most the nets of `edges` stay from this piece of the board's edge. */
  keepouts: (BoardPiece & { layers: string[]; net?: string; clearance?: number; ownHoles?: number; edge?: number })[];
  /** Copper that is drawn. */
  copper: (BoardPiece & { layers: string[]; net?: string })[];
  /** Pads that do otherwise than their nets, zones, and shapes say (angles in degrees). */
  pads: {
    part: string;
    pin: string;
    clearance?: number;
    trackClearance?: number;
    holeClearance?: number;
    zones?: PadJoint;
    spokes?: { angle?: number; gap?: number; width?: number; widest?: number; hole?: number };
  }[];
  /** Pads with shapes of their own. */
  padShapes: { part: string; at: BoardPoint; middle: BoardPoint; pieces: BoardPiece[] }[];
  /** How deep each copper layer lies, front to back; none if vias add no length. */
  layerDepths: number[];
  /** How many custom rules are checked. */
  customRules: number;
  /** Length and skew rules with no form here, and why. */
  notSent: string[];
  /** Custom rules a router that gets all this does not keep to, or not everywhere, and why. */
  notKept: string[];
  /** Why the custom rules were left out (`skipBrokenRules`). */
  brokenRules?: string;
}

export type BoardPoint = [number, number];

/** A filled outline, or with a width a line, or a disc at the only point. */
export interface BoardPiece {
  points: BoardPoint[];
  width?: number;
}

type PadJoint = "none" | "thermal" | "solid";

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
  /** The rules the design leaves out; an error (which rule, and why) if the board's custom rules do not parse. */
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
  /** Custom rules that do not parse are left out, not an error. */
  skipBrokenRules?: boolean;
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
  rules: BoardRules;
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
  /** The board's rules this router does not keep to, for the user. */
  warnings(rules: BoardRules): string[];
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

const isPins = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every((p) => typeof p === "string" && p);

/** Are these the uses of a chip's pins (AutorouteSwap.uses)? No more options than any chip has. */
function goodUses(uses: unknown): boolean {
  if (!Array.isArray(uses) || uses.length > 1000) return false;
  let count = 0;
  return (uses as Partial<RouterUse>[]).every((u) => {
    if (!u || !isPins(u.at) || !Array.isArray(u.options)) return false;
    const size = u.at.length;
    count += u.options.length;
    return (
      count <= 100_000 &&
      u.options.every(
        (o) =>
          !!o && isPins(o.pins) && o.pins.length === size && (o.function === undefined || typeof o.function === "string") &&
          typeof o.takes === "object" && o.takes !== null && Object.values(o.takes).every((v) => typeof v === "string"),
      )
    );
  });
}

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
    if (s.uses !== undefined && (s.kind !== "pins" || size !== 1 || !goodUses(s.uses))) return `swaps: the uses of ${s.part} are not pins with the options of each`;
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
    const bad = badSwaps(options.swaps);
    if (bad) throw new Error(bad);
    const refusal = router.refusal(options);
    if (!refusal) return router;
    // (a run that named none may not know which it got)
    const other = id === undefined && this.list.find((r) => !r.refusal(options));
    throw new Error(other ? `${refusal}. Specify "${other.id}" as the router to use this option` : refusal);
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
  /** The board's rules the routes may break, and why. */
  warnings: string[];
}

/**
 * Route a board: export at the snapshot @a at() gives now, route, then import the session onto the
 * snapshot @a at() gives after routing. Removes are limited to what the export let the router
 * replace, so a track drawn meanwhile stays. Returns the import (ops against its seq) and the route.
 *
 * Custom rules that do not parse stop the run, whichever router it is for, unless its options say to go on
 * without them: the board would not be what its designer thinks the rules make of it.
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
  const exported = await side.exportDsn(start, { keepExisting: options.keepExisting, nets: options.nets, boardMinimums: true, swaps: options.swaps, skipBrokenRules: options.skipBrokenRules === true });
  if (signal.aborted) throw new AutorouteCancelled();
  watch?.exported(exported.nets);
  const { rules } = exported;
  if ("error" in rules) throw new Error(`error in custom rules (${rules.error}). Fix them in Board Setup, or skip custom rules`);
  if (exported.nets === 0) throw new Error(options.nets?.length ? "none of the selected nets is on the board" : "the board has no nets to route");
  const warnings = [...(rules.brokenRules ? [`Skipped custom rules due to error (${rules.brokenRules})`] : []), ...router.warnings(rules)];
  for (const warning of warnings) onProgress({ stage: "starting", message: `Warning: ${warning}` });
  const route = await router.route(
    {
      stem: start.stem,
      dsn: exported.dsn,
      ignoreClasses: exported.ignoreClasses,
      minTrackWidth: exported.minTrackWidth,
      rules,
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
  return { exported, route, imported, from: start.seq, warnings };
}
