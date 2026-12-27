// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Router backend: SharedCopper Router, a native program run as a separate process per job, like
// Freerouting: the design goes into a fresh temporary directory, the session comes back from it, and
// progress is a line of JSON on stdout per round (`--progress`). Cancel stops the process.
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
  type RouteInput,
  type RouteResult,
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

/** The router's arguments for a run. */
export function sharedCopperArgs(cfg: SharedCopperRouterConfig, options: AutorouteOptions, input: Pick<RouteInput, "ignoreClasses" | "minTrackWidth">, dsn: string, ses: string): string[] {
  const args = [dsn, ses, "--progress", `--threads=${cfg.threads}`, `--time-limit=${timeLimitOf(options, DEFAULT_TIME_LIMIT_S)}`];
  // How far it may narrow a track beside a pad's close neighbours. A board without a minimum (0) leaves that to it
  if (input.minTrackWidth > 0) args.push(`--min-width=${input.minTrackWidth}`);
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

  timeLimit(options: AutorouteOptions): number {
    return timeLimitOf(options, DEFAULT_TIME_LIMIT_S);
  }

  async route(input: RouteInput, options: AutorouteOptions, onProgress: (p: AutorouteProgress) => void, signal: AbortSignal, onExit?: (usage: RouterUsage) => void): Promise<RouteResult> {
    if (signal.aborted) throw new AutorouteCancelled();
    const t0 = performance.now();
    const dir = await mkdtemp(join(tmpdir(), "sharedcopper-route-"));
    try {
      const dsn = join(dir, "board.dsn");
      const ses = join(dir, "board.ses");
      await writeFile(dsn, input.dsn);
      onProgress({ stage: "starting", message: `Starting ${this.name}` });
      const args = sharedCopperArgs(this.cfg, options, input, dsn, ses);
      const { code, tail, last } = await runRouter(this.cfg.bin, args, dir, parseSharedCopperLine, onProgress, signal, onExit);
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
