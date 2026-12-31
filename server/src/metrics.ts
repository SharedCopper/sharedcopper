// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The server's Prometheus metrics: what its jobs' time went to, and every autoroute run (jobs.ts autoroute(): a board's own runs and POST
// /api/autoroute), so an operator can tell whether routing waits, runs out of time, or needs a faster machine.
// Served at GET /metrics on a listener of their own (METRICS_PORT), never on the public port. No label says whose
// board, or which, a run was for: only the router, a coarse size, and how it ended.
//
// The time limit: neither router's session says why it stopped, but both start their clock after their process does,
// so a run that hit its limit always took at least that long. `time_limit="reached"` is that: the router's process
// ran for the run's limit or longer. (A run that ended by itself while the router was writing its result in the last
// second or so counts as reached, too.)
//
// Every series is there from the start, at 0: Prometheus's increase() does not see a series' first value, and a
// server with a few runs a day would lose most of them.

import { Counter, Gauge, Histogram, Registry } from "@prometheus-io/client";
import { createServer, type Server } from "node:http";
import type { JobKind } from "../../app/src/account-types.ts";
import type { AutorouterId } from "../../app/src/collab/protocol.ts";
import type { PauseReason, RouteQueueWatch } from "./route-queue.ts";
import type { RouterUsage, RunWatch } from "./router/router.ts";

/** How a run ended. "left": the router came back with connections still open. "cancelled": stopped before its end by
 *  whoever ran it, or because their access or the document went away. */
export const OUTCOMES = ["complete", "left", "failed", "cancelled"] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** A run's size: the nets the router was asked to route. "unknown": it ended before that was known. */
export const SIZES = ["1-50", "51-200", "201-500", "501+"] as const;
export type Size = (typeof SIZES)[number] | "unknown";

export function sizeOf(nets: number): Size {
  return nets <= 50 ? "1-50" : nets <= 200 ? "51-200" : nets <= 500 ? "201-500" : "501+";
}

// (Alert thresholds must be bucket bounds: a quantile between two is only interpolated)
const SECONDS = [1, 5, 10, 30, 60, 120, 180, 300, 330, 600, 900, 960, 1800, 3600, 7200];
const CONNECTIONS = [0, 1, 2, 5, 10, 20, 50, 100, 200];
const MIB = 1024 * 1024;
const BYTES = [64, 128, 256, 512, 1024, 2048, 3072, 4096, 6144, 8192, 12288].map((n) => n * MIB);

/** One run, from its request to its end (AutorouteMetrics.run). */
export interface AutorouteRun extends RunWatch {
  /** It got a slot (again, if it started over); @a background: past its org's job minutes. */
  gotSlot(background: boolean): void;
  /** Its routes are on the board, with @a unconnected connections still open. */
  finished(unconnected: number): void;
  /** It ended without a result. */
  stopped(cancelled: boolean): void;
}

const REASONS: PauseReason[] = ["turn", "memory"];
const KINDS: JobKind[] = ["autoroute", "drc", "erc", "fill", "export", "3d", "mcad"];

export class AutorouteMetrics implements RouteQueueWatch {
  readonly registry = new Registry();
  private readonly runs: Counter<"router" | "nets" | "outcome" | "time_limit">;
  private readonly wait: Histogram<"router">;
  private readonly backgroundWait: Histogram<"router">;
  private readonly route: Histogram<"router" | "nets">;
  private readonly unconnected: Histogram<"router" | "nets">;
  private readonly cancelled: Histogram<"router" | "stage">;
  private readonly memory: Histogram<"router">;
  private readonly pauses: Counter<"reason">;
  private readonly pausedTime: Counter;
  private readonly restarts: Counter<"reason">;
  private readonly jobs: Counter<"kind" | "turn">;

  /** @a queue: the runs now (route-queue.ts). */
  constructor(routers: readonly AutorouterId[], slots: number, queue: () => { waiting: number; waitingForMemory: number; running: number; paused: number }) {
    const registers = [this.registry];
    const name = (s: string) => `sharedcopper_autoroute_${s}`;
    new Gauge({ name: name("slots"), help: "Autoroute runs the server does at a time", registers }).set(slots);
    new Gauge({ name: name("waiting"), help: "Autoroute runs waiting for a slot now", registers, collect() { this.set(queue().waiting); } });
    new Gauge({ name: name("running"), help: "Autoroute runs in a slot now", registers, collect() { this.set(queue().running); } });
    new Gauge({ name: name("paused"), help: "Autoroute runs paused now", registers, collect() { this.set(queue().paused); } });
    new Gauge({ name: name("waiting_for_memory"), help: "Autoroute runs waiting for free memory now", registers, collect() { this.set(queue().waitingForMemory); } });
    this.pauses = new Counter({ name: name("pauses_total"), help: "Times a run was paused: for another's turn, or for low memory", labelNames: ["reason"], registers });
    this.pausedTime = new Counter({ name: name("paused_seconds_total"), help: "Time runs were paused", registers });
    this.restarts = new Counter({ name: name("restarts_total"), help: "Times a run was stopped after a pause, to start over", labelNames: ["reason"], registers });
    this.jobs = new Counter({
      name: "sharedcopper_job_seconds_total",
      help: "Time jobs ran for people, by kind, and whether in their normal turn or in the background (past the job minutes)",
      labelNames: ["kind", "turn"],
      registers,
    });
    this.runs = new Counter({
      name: name("runs_total"),
      help: "Autoroute runs ended, by how, and by whether the router ran for its time limit or longer",
      labelNames: ["router", "nets", "outcome", "time_limit"],
      registers,
    });
    this.wait = new Histogram({ name: name("wait_seconds"), help: "Time a run waited for a slot (one cancelled while waiting: until then), background runs apart", labelNames: ["router"], buckets: SECONDS, registers });
    this.backgroundWait = new Histogram({ name: name("background_wait_seconds"), help: "The same for background runs", labelNames: ["router"], buckets: SECONDS, registers });
    this.route = new Histogram({ name: name("route_seconds"), help: "Time the router's process took, for runs with a result", labelNames: ["router", "nets"], buckets: SECONDS, registers });
    this.unconnected = new Histogram({ name: name("unconnected"), help: "Connections still open on the board after a run", labelNames: ["router", "nets"], buckets: CONNECTIONS, registers });
    this.cancelled = new Histogram({
      name: name("cancelled_seconds"),
      help: "Time a cancelled run had spent in the stage it was cancelled in: waiting for a slot, or running",
      labelNames: ["router", "stage"],
      buckets: SECONDS,
      registers,
    });
    this.memory = new Histogram({ name: name("peak_memory_bytes"), help: "Peak resident memory of the router's process (Linux; sampled, so not for the shortest runs)", labelNames: ["router"], buckets: BYTES, registers });

    for (const reason of REASONS) {
      this.pauses.inc({ reason }, 0);
      this.restarts.inc({ reason }, 0);
    }
    for (const kind of KINDS) for (const turn of ["normal", "background"]) this.jobs.inc({ kind, turn }, 0);
    for (const router of routers) {
      this.wait.zero({ router });
      this.backgroundWait.zero({ router });
      this.memory.zero({ router });
      for (const stage of ["waiting", "running"]) this.cancelled.zero({ router, stage });
      for (const nets of SIZES) {
        this.route.zero({ router, nets });
        this.unconnected.zero({ router, nets });
      }
      for (const nets of [...SIZES, "unknown"])
        for (const outcome of OUTCOMES) for (const time_limit of ["reached", "not_reached"]) this.runs.inc({ router, nets, outcome, time_limit }, 0);
    }
  }

  paused(reason: PauseReason) {
    this.pauses.inc({ reason });
  }

  unpaused(ms: number) {
    this.pausedTime.inc(ms / 1000);
  }

  restarted(reason: PauseReason) {
    this.restarts.inc({ reason });
  }

  /** A job of @a kind ran for someone for @a ms. */
  jobTime(kind: JobKind, background: boolean, ms: number) {
    this.jobs.inc({ kind, turn: background ? "background" : "normal" }, ms / 1000);
  }

  /** A run on @a router with @a limitS seconds to route, asked for now. */
  run(router: AutorouterId, limitS: number): AutorouteRun {
    const asked = performance.now();
    let got: number | null = null;
    let nets: Size = "unknown";
    let usage: RouterUsage | null = null;
    const since = (t: number) => (performance.now() - t) / 1000;
    const ended = (outcome: Outcome) =>
      this.runs.inc({ router, nets, outcome, time_limit: usage && usage.ms >= limitS * 1000 ? "reached" : "not_reached" });
    return {
      gotSlot: (background) => {
        // (Started over: it waited once)
        if (got !== null) return;
        (background ? this.backgroundWait : this.wait).observe({ router }, since(asked));
        got = performance.now();
      },
      exported: (n) => void (nets = sizeOf(n)),
      exited: (u) => {
        usage = u;
        if (u.peakBytes !== null) this.memory.observe({ router }, u.peakBytes);
      },
      finished: (unconnected) => {
        if (usage) this.route.observe({ router, nets }, usage.ms / 1000);
        this.unconnected.observe({ router, nets }, unconnected);
        ended(unconnected ? "left" : "complete");
      },
      stopped: (cancelled) => {
        if (got === null) this.wait.observe({ router }, since(asked));
        if (cancelled) this.cancelled.observe({ router, stage: got === null ? "waiting" : "running" }, since(got ?? asked));
        ended(cancelled ? "cancelled" : "failed");
      },
    };
  }
}

/** METRICS_PORT, the metrics' own port (unset: null, they are not served). Throws on a bad value, and on @a publicPort. */
export function metricsPortFromEnv(env: NodeJS.ProcessEnv, publicPort: number): number | null {
  if (!env.METRICS_PORT) return null;
  const port = Number(env.METRICS_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`METRICS_PORT must be a port number (got ${JSON.stringify(env.METRICS_PORT)})`);
  if (port === publicPort) throw new Error("METRICS_PORT must not be PORT: the metrics are not for the public");
  return port;
}

/** A server with GET /metrics of @a registry and nothing else. The caller listens. */
export function metricsServer(registry: Registry): Server {
  return createServer((req, res) => {
    if (req.url !== "/metrics" || req.method !== "GET") return void res.writeHead(404).end();
    registry.metrics().then(
      (text) => res.writeHead(200, { "Content-Type": registry.contentType }).end(text),
      (e) => {
        console.error("metrics:", e);
        res.writeHead(500).end();
      },
    );
  });
}
