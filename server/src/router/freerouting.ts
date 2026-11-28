// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Router backend #1: Freerouting (https://github.com/freerouting/freerouting, GPL-3.0), the stock
// release jar, run headless as a separate process per job (its command line interface,
// docs/command_line_arguments.md of the release): the design and the board's KiCad files go into a
// fresh temporary directory, the session comes back from it, progress is read from its log on stdout.
// Cancel stops the process. Nothing is sent anywhere: analytics off, no API server.

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutorouteCancelled, type AutorouteOptions, type AutorouteProgress, type RouteInput, type RouteResult, type Router } from "./router.ts";

export interface FreeroutingConfig {
  /** The java launcher (a current LTS JRE). */
  java: string;
  /** freerouting-<version>.jar */
  jar: string;
  /** The version, for users and logs. */
  version: string;
  /** Java heap limit, e.g. "4g" (-Xmx). */
  maxHeap: string;
  /** Freerouting's thread ceiling (--router.max_threads). */
  threads: number;
}

/** Defaults the options leave open; a run never goes past MAX_TIME_LIMIT_S. */
export const DEFAULT_PASSES = 100;
export const DEFAULT_TIME_LIMIT_S = 15 * 60;
export const MAX_TIME_LIMIT_S = 2 * 60 * 60;

const hhmmss = (s: number) =>
  [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, "0")).join(":");

/** Freerouting's arguments for a run (everything but the launcher and the files). */
export function freeroutingArgs(cfg: FreeroutingConfig, options: AutorouteOptions, ignoreClasses: string[], userDir: string): string[] {
  const passes = Math.max(1, Math.min(10000, Math.round(options.passes ?? DEFAULT_PASSES)));
  const limit = Math.max(10, Math.min(MAX_TIME_LIMIT_S, Math.round(options.timeLimit ?? DEFAULT_TIME_LIMIT_S)));
  const args = [
    "--gui.enabled=false",
    "--usage_and_diagnostic_data.disable_analytics=true",
    "--api_server.enabled=false",
    "--logging.file.enabled=false",
    "--logging.console.level=INFO",
    `--user_data_path=${userDir}`,
    `--router.max_threads=${cfg.threads}`,
    `--router.autorouter.max_passes=${passes}`,
    `--router.job_timeout=${hhmmss(limit)}`,
    `--router.optimizer.enabled=${options.optimize === false ? "false" : "true"}`,
  ];
  if (ignoreClasses.length) args.push(`--router.autorouter.ignore_net_classes=${ignoreClasses.join(",")}`);
  return args;
}

/**
 * Progress from one line of Freerouting's console log (INFO level), or null. The lines it writes per
 * stage (v2.6.0):
 *   "Fanout stage started on board '...' with 203 of 214 SMD pins needing fanout ..."
 *   "Fanout pass #7 on board '...' completed in 2.65 seconds with 63 SMD pins fanouted, 2 not routed, ..."
 *   "Auto-routing stage started on board '...' with baseline score 461.99 for 69 unrouted items."
 *   "Auto-routing pass #5 on board '...' was completed in 27.06 seconds with score 805.07 (25 unrouted and 12 violations), ..."
 *   "Routing fallback: ... trying 5 alternative strategies."
 *   "Optimization pass #2 ..." / "Optimizer ..." (wording varies: any line naming the optimizer)
 */
export function parseFreeroutingLine(line: string): AutorouteProgress | null {
  let m = /Auto-routing pass #(\d+).*?score ([\d.]+) \((\d+) unrouted(?: and (\d+) violations?)?\)/.exec(line);
  if (m)
    return {
      stage: "route",
      pass: Number(m[1]),
      score: Number(m[2]),
      unrouted: Number(m[3]),
      violations: m[4] === undefined ? undefined : Number(m[4]),
      message: `Routing: pass ${m[1]}, ${m[3]} unrouted`,
    };
  m = /Auto-routing stage started.*? for (\d+) unrouted items/.exec(line);
  if (m) return { stage: "route", pass: 0, unrouted: Number(m[1]), message: `Routing ${m[1]} connections` };
  m = /Fanout pass #(\d+)/.exec(line);
  if (m) return { stage: "fanout", pass: Number(m[1]), message: `Fanout: pass ${m[1]}` };
  if (/Fanout stage started/.test(line)) return { stage: "fanout", message: "Fanout" };
  m = /Routing fallback: .*?trying (\d+) alternative strateg/.exec(line);
  if (m) return { stage: "route", message: `Trying ${m[1]} other strategies` };
  m = /Optimi[sz](?:ation|er|ing) pass #(\d+)/i.exec(line);
  if (m) return { stage: "optimize", pass: Number(m[1]), message: `Optimizing: pass ${m[1]}` };
  if (/optimi[sz](?:ation|er) (?:stage )?started/i.test(line)) return { stage: "optimize", message: "Optimizing" };
  return null;
}

export class FreeroutingRouter implements Router {
  readonly name: string;
  private readonly cfg: FreeroutingConfig;

  constructor(cfg: FreeroutingConfig) {
    this.cfg = cfg;
    this.name = `Freerouting ${cfg.version}`;
  }

  async route(input: RouteInput, options: AutorouteOptions, onProgress: (p: AutorouteProgress) => void, signal: AbortSignal): Promise<RouteResult> {
    if (signal.aborted) throw new AutorouteCancelled();
    const t0 = performance.now();
    const dir = await mkdtemp(join(tmpdir(), "sharedcopper-route-"));
    try {
      // The stem names the files Freerouting reads: keep it a plain file name
      const stem = input.stem.replace(/[^\w.-]+/g, "_") || "board";
      const dsn = join(dir, `${stem}.dsn`);
      const ses = join(dir, `${stem}.ses`);
      const inputs = [dsn];
      await writeFile(dsn, input.dsn);
      if (input.pro) {
        await writeFile(join(dir, `${stem}.kicad_pro`), input.pro);
        inputs.push(join(dir, `${stem}.kicad_pro`));
      }
      if (input.pcb) {
        await writeFile(join(dir, `${stem}.kicad_pcb`), input.pcb);
        inputs.push(join(dir, `${stem}.kicad_pcb`));
      }
      const args = [
        `-Xmx${this.cfg.maxHeap}`,
        "-jar",
        this.cfg.jar,
        "-de",
        inputs.join("+"),
        "-do",
        ses,
        ...freeroutingArgs(this.cfg, options, input.ignoreClasses, join(dir, "freerouting")),
      ];
      onProgress({ stage: "starting", message: `Starting ${this.name}` });
      const { code, tail, last } = await this.run(args, dir, onProgress, signal);
      if (signal.aborted) throw new AutorouteCancelled();
      const text = await readFile(ses, "utf8").catch(() => null);
      if (code !== 0 || !text)
        throw new Error(`${this.name} ${code !== 0 ? `exited with ${code}` : "wrote no session"}: ${tail.slice(-8).join("\n")}`);
      return { ses: text, last, ms: performance.now() - t0 };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private run(args: string[], cwd: string, onProgress: (p: AutorouteProgress) => void, signal: AbortSignal) {
    return new Promise<{ code: number | null; tail: string[]; last: AutorouteProgress | null }>((resolve, reject) => {
      const child = spawn(this.cfg.java, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
      const tail: string[] = [];
      let last: AutorouteProgress | null = null;
      let partial = "";
      const onData = (chunk: Buffer) => {
        const lines = (partial + chunk.toString("utf8")).split(/\r?\n/);
        partial = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          tail.push(line);
          if (tail.length > 40) tail.shift();
          const p = parseFreeroutingLine(line);
          if (p) onProgress((last = p));
        }
      };
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);
      let killTimer: NodeJS.Timeout | null = null;
      const abort = () => {
        child.kill("SIGTERM");
        killTimer = setTimeout(() => child.kill("SIGKILL"), 5000);
      };
      signal.addEventListener("abort", abort, { once: true });
      child.on("error", (e) => {
        signal.removeEventListener("abort", abort);
        reject(new Error(`cannot start ${this.cfg.java}: ${e.message}`));
      });
      child.on("close", (code) => {
        signal.removeEventListener("abort", abort);
        if (killTimer) clearTimeout(killTimer);
        if (signal.aborted) reject(new AutorouteCancelled());
        else resolve({ code, tail, last });
      });
    });
  }
}

/**
 * The router from the environment: FREEROUTING_JAR (the release jar; unset: autorouting is off),
 * JAVA (the launcher, required with it), AUTOROUTE_HEAP (-Xmx, default 4g), AUTOROUTE_THREADS
 * (default: one less than the cores). Throws on a bad value.
 */
export function freeroutingFromEnv(env: NodeJS.ProcessEnv, cpus: number, exists: (path: string) => boolean): FreeroutingRouter | null {
  const jar = env.FREEROUTING_JAR;
  if (!jar) return null;
  if (!exists(jar)) throw new Error(`FREEROUTING_JAR: no file ${JSON.stringify(jar)}`);
  const java = env.JAVA;
  if (!java) throw new Error("JAVA (the java launcher of a current LTS JRE) is required with FREEROUTING_JAR");
  const version = /freerouting-(\d+\.\d+\.\d+)\.jar$/.exec(jar)?.[1];
  if (!version) throw new Error(`FREEROUTING_JAR must name the release jar, freerouting-<version>.jar (got ${JSON.stringify(jar)})`);
  const maxHeap = env.AUTOROUTE_HEAP ?? "4g";
  if (!/^\d+[mg]$/.test(maxHeap)) throw new Error(`AUTOROUTE_HEAP must be like 4g or 2048m (got ${JSON.stringify(maxHeap)})`);
  const threads = Number(env.AUTOROUTE_THREADS ?? Math.max(1, cpus - 1));
  if (!Number.isInteger(threads) || threads < 1) throw new Error(`AUTOROUTE_THREADS must be a whole number, at least 1 (got ${JSON.stringify(env.AUTOROUTE_THREADS)})`);
  return new FreeroutingRouter({ java, jar, version, maxHeap, threads });
}
