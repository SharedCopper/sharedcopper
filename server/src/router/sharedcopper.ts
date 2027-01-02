// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Router backend: SharedCopper Router, a native program run as a separate process per job, like
// Freerouting: the design goes into a fresh temporary directory, the session comes back from it, and
// progress is a line of JSON on stdout per round (`--progress`). Cancel stops the process. The rules that
// a design leaves out go beside it: the smallest track and via as arguments, the rest in a file
// (`--constraints`). The router refuses a name the design does not have, and a key it does not know.
//
// It keeps the design's copper whatever the run asks, and has no passes and no switch for its
// optimizer: a run that asks for one of those is refused, not routed another way.

import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRouter } from "./process.ts";
import {
  AutorouteCancelled,
  autorouteThreads,
  timeLimitOf,
  type AutorouteOptions,
  type AutorouteProgress,
  type BoardPiece,
  type BoardPoint,
  type BoardRules,
  type BoardSwap,
  type RouteInput,
  type RouteResult,
  type RouterProcess,
  type RouterUsage,
  type Router,
} from "./router.ts";

export interface SharedCopperRouterConfig {
  /** The program (sharedcopper-router). */
  bin: string;
  /** Its version, for users and logs. */
  version: string;
  /** Threads it routes on (--threads). */
  threads: number;
}

/** The router's own default. */
export const DEFAULT_TIME_LIMIT_S = 5 * 60;

/** How far the hole of a via beside a pad of its own net stays from it, so that solder mask fits between them. KiCad has
 *  no rule for it; without one the router keeps the via's copper off the pad. */
const HOLE_TO_OWN_PAD_MM = 0.1;

/** What may be at the pins of chips with a plan, as the board allows it: a use that is at a pin left out (its net is not to
 *  be routed) stays, and no other goes there. */
function pinsOf(swaps: BoardSwap[]) {
  return swaps.flatMap(({ part, units, uses }) => {
    if (!uses) return [];
    const open = new Set(units.flat());
    const may = ({ at, options }: (typeof uses)[number]) => {
      const here = (o: { pins: string[] }) => o.pins.join() === at.join();
      const moves = at.every((p) => open.has(p));
      return { at, options: options.filter((o) => here(o) || (moves && o.pins.every((p) => open.has(p)))) };
    };
    return [{ part, uses: uses.map(may) }];
  });
}

/** The rules and the pins it may swap as the router's --constraints file: mm, in the design's axes (y up). */
export function constraintsOf(rules: BoardRules, swaps: BoardSwap[] = []): object {
  const up = ([x, y]: BoardPoint): BoardPoint => [x, 0 - y];
  const points = (ps: BoardPoint[]) => ps.map(up);
  const piece = ({ points: ps, width }: BoardPiece) => ({ points: points(ps), width });
  const pins = pinsOf(swaps);
  return {
    diff_pairs: rules.diffPairs,
    lengths: rules.lengths.map(({ net, min, max }) => ({ nets: [net], min, max })),
    swaps: swaps.filter((s) => !s.uses).map(({ name, part, units }) => ({ name, part, units })),
    ...(pins.length && { pins }),
    skew_groups: rules.skewGroups.map(({ name, nets, maxSkew }) => ({ name, nets, max_skew: maxSkew })),
    zones: rules.zones.map(({ net, layers, clearance, minWidth, priority, pads, thermalGap, thermalWidth, bounds: [x0, y0, x1, y1] }) => ({
      net,
      layers,
      clearance,
      min_width: minWidth,
      priority,
      pads,
      thermal_gap: thermalGap,
      thermal_width: thermalWidth,
      bounds: [...up([x0, y1]), ...up([x1, y0])],
    })),
    no_pour: rules.noPour.map(({ layers, outline, holes }) => ({ layers, outline: points(outline), holes: holes.map(points) })),
    least_clearance: rules.leastClearance,
    edge_clearance: rules.edgeClearance,
    edges: rules.edges,
    hole_clearance: rules.holeClearance,
    hole_to_hole: rules.holeToHole,
    hole_to_own_pad: HOLE_TO_OWN_PAD_MM,
    least_spokes: rules.leastSpokes,
    least_via: rules.leastVia,
    gaps: rules.gaps.map(({ nets, from, clearance, layers, area, both, tracksOnly, trackToVia }) => ({ nets, from, clearance, layers, area: area && points(area), both, tracks_only: tracksOnly, track_to_via: trackToVia })),
    widths: rules.widths,
    no_tracks: rules.noTracks,
    no_vias: rules.noVias,
    rule_areas: rules.ruleAreas.map(({ layers, outline, tracks, vias }) => ({ layers, outline: points(outline), tracks, vias })),
    keepouts: rules.keepouts.map(({ layers, net, clearance, ownHoles, edge, ...its }) => ({ layers, ...piece(its), net, clearance, own_holes: ownHoles, edge })),
    copper: rules.copper.map(({ layers, net, ...its }) => ({ layers, ...piece(its), net })),
    pads: rules.pads.map(({ part, pin, clearance, trackClearance, holeClearance, zones, spokes }) => ({
      part,
      pin,
      clearance,
      track_clearance: trackClearance,
      hole_clearance: holeClearance,
      zones,
      spokes,
    })),
    pad_shapes: rules.padShapes.map(({ part, at, middle, pieces }) => ({ part, at: up(at), middle: up(middle), pieces: pieces.map(piece) })),
    layer_depths: rules.layerDepths,
  };
}

/** The router's arguments for a run. */
export function sharedCopperArgs(
  cfg: SharedCopperRouterConfig,
  options: AutorouteOptions,
  input: Pick<RouteInput, "ignoreClasses" | "minTrackWidth" | "rules">,
  files: { dsn: string; ses: string; constraints: string },
): string[] {
  const args = [files.dsn, files.ses, `--constraints=${files.constraints}`, "--progress", `--threads=${cfg.threads}`, `--time-limit=${timeLimitOf(options, DEFAULT_TIME_LIMIT_S)}`];
  // How far it may narrow a track beside a pad's close neighbours. A board without a minimum (0) leaves that to it
  if (input.minTrackWidth > 0) args.push(`--min-width=${input.minTrackWidth}`);
  // Where a net's own via does not fit it may take a smaller one of the design's, down to this
  if (input.rules.minViaDiameter > 0) args.push(`--min-via=${input.rules.minViaDiameter}`);
  if (input.ignoreClasses.length) args.push(`--ignore-net-classes=${input.ignoreClasses.join(",")}`);
  return args;
}

/** Progress from one line of the router's stdout ({"stage","round","unrouted"}; other keys may come), or null. */
export function parseSharedCopperLine(line: string): AutorouteProgress | null {
  if (!line.startsWith("{")) return null;
  let p: { stage?: unknown; round?: unknown; unrouted?: unknown };
  try {
    p = JSON.parse(line) as typeof p;
  } catch {
    return null;
  }
  if ((p.stage !== "route" && p.stage !== "optimize") || typeof p.round !== "number" || typeof p.unrouted !== "number") return null;
  const doing = p.stage === "route" ? "Routing" : "Optimizing";
  return { stage: p.stage, pass: p.round, unrouted: p.unrouted, message: `${doing}: round ${p.round}, ${p.unrouted} unrouted` };
}

export class SharedCopperRouter implements Router {
  readonly id = "sharedcopper";
  readonly label = "SharedCopper Router";
  readonly name: string;
  private readonly cfg: SharedCopperRouterConfig;

  constructor(cfg: SharedCopperRouterConfig) {
    this.cfg = cfg;
    this.name = `${this.label} ${cfg.version}`;
  }

  refusal(options: AutorouteOptions): string | null {
    if (options.keepExisting === false) return "SharedCopper Router always keeps the existing tracks: it cannot reroute them";
    if (options.passes !== undefined) return "SharedCopper Router does not support a pass limit: use a time limit instead";
    if (options.optimize === false) return "SharedCopper Router always optimizes: optimization cannot be turned off";
    return null;
  }

  /** An estimate: it has no limit of its own. (jobs.ts goes by the most a run took, once one took more) */
  readonly memory = 2 * 2 ** 30;

  timeLimit(options: AutorouteOptions): number {
    return timeLimitOf(options, DEFAULT_TIME_LIMIT_S);
  }

  warnings(rules: BoardRules): string[] {
    return [...rules.notSent, ...rules.notKept];
  }

  async route(input: RouteInput, options: AutorouteOptions, onProgress: (p: AutorouteProgress) => void, signal: AbortSignal, onExit?: (usage: RouterUsage) => void, onStart?: (process: RouterProcess) => void): Promise<RouteResult> {
    if (signal.aborted) throw new AutorouteCancelled();
    const { rules } = input;
    const t0 = performance.now();
    const dir = await mkdtemp(join(tmpdir(), "sharedcopper-route-"));
    try {
      const dsn = join(dir, "board.dsn");
      const ses = join(dir, "board.ses");
      const constraints = join(dir, "constraints.json");
      await writeFile(dsn, input.dsn);
      await writeFile(constraints, JSON.stringify(constraintsOf(rules, input.swaps)));
      onProgress({ stage: "starting", message: `Starting ${this.name}` });
      const args = sharedCopperArgs(this.cfg, options, input, { dsn, ses, constraints });
      const { code, tail, last } = await runRouter(this.cfg.bin, args, dir, parseSharedCopperLine, onProgress, signal, onExit, onStart);
      const text = await readFile(ses, "utf8").catch(() => null);
      if (code !== 0 || !text)
        throw new Error(`${this.name} ${code !== 0 ? `exited with ${code}` : "wrote no session"}: ${tail.slice(-8).join("\n")}`);
      return { ses: text, last, ms: performance.now() - t0 };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

/** SharedCopper Router at @a bin, once `--version` ("sharedcopper-router 0.1.0") shows it runs here. Throws if not. */
export function sharedCopperRouterAt(bin: string, threads: number): SharedCopperRouter {
  const out = execFileSync(bin, ["--version"], { encoding: "utf8", timeout: 10_000 }).trim();
  const version = /^sharedcopper-router (\S+)$/.exec(out)?.[1];
  if (!version) throw new Error(`${bin} is not SharedCopper Router (--version printed ${JSON.stringify(out)})`);
  return new SharedCopperRouter({ bin, version, threads });
}

/**
 * The router from the environment: SHAREDCOPPER_ROUTER (the program; unset: this server does not have
 * it), AUTOROUTE_THREADS (autorouteThreads). Throws on a bad value, or a program that does not run.
 */
export function sharedCopperRouterFromEnv(env: NodeJS.ProcessEnv, cpus: number): SharedCopperRouter | null {
  const bin = env.SHAREDCOPPER_ROUTER;
  if (!bin) return null;
  const threads = autorouteThreads(env, cpus);
  try {
    return sharedCopperRouterAt(bin, threads);
  } catch (e) {
    throw new Error(`SHAREDCOPPER_ROUTER: ${(e as Error).message}`);
  }
}
