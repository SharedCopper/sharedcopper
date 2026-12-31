// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The autoroute runs' metrics (server/src/metrics.ts) through the job runner, with a stand-in worker
// (jobs-test-worker.ts) and router: each way a run ends, the queue, the time limit, that a metered view counts too
// and a refused run doesn't, that no label names a board, and the listener.
//
//   node server/test/metrics-test.ts        exits 1 if any check fails

import type { AddressInfo } from "node:net";
import { JobRunner, type Jobs } from "../src/jobs.ts";
import { metricsPortFromEnv, metricsServer, sizeOf } from "../src/metrics.ts";
import { AutorouteCancelled, Routers, type Router } from "../src/router/router.ts";

let failed = 0;
const check = (name: string, pass: boolean, detail?: unknown) => {
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass ? "" : `: ${JSON.stringify(detail)}`}`);
  if (!pass) failed++;
};
const errorOf = (f: () => unknown): string => {
  try {
    f();
    return "";
  } catch (e) {
    return (e as Error).message;
  }
};

// What the next run's router does: the open connections it leaves, its process's time, or an error; "hang" until cancelled
let next: { open?: number; ms?: number; error?: string; hang?: boolean } = {};
const standIn = (id: "freerouting" | "sharedcopper"): Router => ({
  id,
  label: id,
  name: id,
  refusal: () => null,
  timeLimit: (o) => o.timeLimit ?? 300,
  memory: 0,
  warnings: () => [],
  route: async (_input, _options, _progress, signal, onExit) => {
    const { open = 0, ms = 1000, error, hang } = next;
    if (hang) await new Promise<void>((r) => signal.addEventListener("abort", () => r(), { once: true }));
    onExit?.({ ms, peakBytes: 100 << 20 });
    if (signal.aborted) throw new AutorouteCancelled();
    if (error) throw new Error(error);
    return { ses: String(open), last: null, ms };
  },
});
const ours = standIn("sharedcopper");
const jobs = new JobRunner({ coreDir: "" }, new Routers([standIn("freerouting"), ours]), 1, new URL("./jobs-test-worker.ts", import.meta.url));
const run = (what: typeof next, options: { timeLimit?: number } = {}, signal = new AbortController().signal, on: Jobs = jobs, stem = "secret-board") => {
  next = what;
  return on
    .autoroute(ours, () => ({ pcb: new Uint8Array(), pro: null, stem, seq: 0 }), options, () => undefined, signal)
    .then(
      () => "done",
      (e: Error) => e.message,
    );
};
const text = () => jobs.metrics.registry.metrics();
/** A sample's value; its labels in any order. */
const value = async (name: string, labels: Record<string, string> = {}): Promise<number | undefined> => {
  const want = Object.entries(labels)
    .map(([k, v]) => `${k}="${v}"`)
    .sort()
    .join();
  for (const line of (await text()).split("\n")) {
    const m = /^(\w+)(?:\{(.*)\})? (\S+)$/.exec(line);
    if (m && m[1] === `sharedcopper_autoroute_${name}` && (m[2]?.match(/\w+="[^"]*"/g) ?? []).sort().join() === want) return Number(m[3]);
  }
  return undefined;
};
const router = "sharedcopper";
const nets = "51-200"; // (the stand-in worker's 60)
const ended = (outcome: string, time_limit = "not_reached", size = nets) => value("runs_total", { router, nets: size, outcome, time_limit });

check("M1 every series is there at 0 before the first run", (await ended("left", "reached")) === 0 && (await value("route_seconds_count", { router: "freerouting", nets: "501+" })) === 0);
check("M2 sizes", [1, 50, 51, 200, 201, 500, 501].map(sizeOf).join() === "1-50,1-50,51-200,51-200,201-500,201-500,501+");

await run({});
check("M3 a complete run", (await ended("complete")) === 1 && (await value("unconnected_bucket", { router, nets, le: "0" })) === 1);
await run({ open: 3, ms: 300_400 });
check("M4 connections left at its time limit", (await ended("left", "reached")) === 1 && (await value("unconnected_sum", { router, nets })) === 3);
await run({ open: 3, ms: 41_000 }, { timeLimit: 42 });
check("M5 connections left before the limit it asked for", (await ended("left")) === 1);
const routed = await value("route_seconds_sum", { router, nets });
check("M6 the routing time is the process's", Math.abs((routed ?? 0) - 342.4) < 0.001, routed);
const error = await run({ error: "no session" });
check(
  "M7 a failed run: no routing time, but its memory",
  error === "no session" && (await ended("failed")) === 1 && (await value("route_seconds_count", { router, nets })) === 3 && (await value("peak_memory_bytes_count", { router })) === 4,
);
await run({}, {}, undefined, jobs, "empty");
check("M8 a board with nothing to route fails", (await ended("failed", "not_reached", "1-50")) === 1);

// One running, one waiting; the waiting one is cancelled first
const first = new AbortController();
const second = new AbortController();
const running = run({ hang: true }, {}, first.signal);
const waiting = run({ hang: true }, {}, second.signal);
await new Promise((r) => setTimeout(r, 120));
check("M9 one runs, one waits", (await value("running")) === 1 && (await value("waiting")) === 1 && (await value("slots")) === 1);
second.abort();
check(
  "M10 cancelled while waiting",
  (await waiting) === "autoroute cancelled" && (await ended("cancelled", "not_reached", "unknown")) === 1 && ((await value("cancelled_seconds_sum", { router, stage: "waiting" })) ?? 0) >= 0.1,
);
first.abort();
check("M11 cancelled while running", (await running) === "autoroute cancelled" && (await ended("cancelled")) === 1 && (await value("cancelled_seconds_count", { router, stage: "running" })) === 1);
check("M12 the slot is free again", (await value("running")) === 0 && (await value("waiting")) === 0 && (await run({})) === "done");
const gone = new AbortController();
gone.abort();
check("M13 cancelled before it could wait", (await run({}, {}, gone.signal)) === "autoroute cancelled" && (await value("running")) === 0);
check("M14 every run's wait is counted", (await value("wait_seconds_count", { router })) === 9, await value("wait_seconds_count", { router }));

const total = async () =>
  (await text())
    .split("\n")
    .filter((l) => l.startsWith("sharedcopper_autoroute_runs_total{"))
    .reduce((n, l) => n + Number(l.split(" ").at(-1)), 0);
const before = await total();
const of = (background: boolean) => jobs.metered({ standing: async () => ({ orgId: "o", background, usedMs: 0 }), charge: () => undefined });
const waits = await value("wait_seconds_count", { router });
await run({}, {}, undefined, of(false));
check("M15 a metered run is counted once", (await total()) === before + 1);
await run({}, {}, undefined, of(true));
check(
  "M16 a background run is counted, its wait apart",
  (await total()) === before + 2 && (await value("wait_seconds_count", { router })) === waits! + 1 && (await value("background_wait_seconds_count", { router })) === 1,
);
const all = (await text()).split("\n");
check("M18 the time by kind and turn", ["normal", "background"].every((turn) => all.some((l) => l.startsWith("sharedcopper_job_seconds_total{") && l.includes('kind="autoroute"') && l.includes(`turn="${turn}"`) && Number(l.split(" ").at(-1)) > 0)));
check("M19 pauses are there at 0", (await value("pauses_total", { reason: "memory" })) === 0 && (await value("restarts_total", { reason: "turn" })) === 0 && (await value("paused")) === 0);
check("M17 nothing names the board", !(await text()).includes("secret"));

// ---- the listener
const http = metricsServer(jobs.metrics.registry);
await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
const ok = await fetch(`${base}/metrics`);
check("H1 GET /metrics", ok.status === 200 && /^text\/plain/.test(ok.headers.get("content-type") ?? "") && (await ok.text()).includes("sharedcopper_autoroute_runs_total{"));
check("H2 nothing else", (await fetch(base)).status === 404 && (await fetch(`${base}/metrics`, { method: "POST" })).status === 404);
http.close();
const portOf = (METRICS_PORT?: string) => metricsPortFromEnv({ METRICS_PORT }, 8080);
check("H3 off unless configured", portOf() === null && portOf("9464") === 9464);
check("H4 never the public port, or no port", /must not be PORT/.test(errorOf(() => portOf("8080"))) && ["x", "0", "70000", "1.5"].every((p) => /port number/.test(errorOf(() => portOf(p)))));

await jobs.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
