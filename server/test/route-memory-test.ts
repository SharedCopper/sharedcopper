// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The autoroutes' queue against real memory (route-queue.ts, memory.ts, router/process.ts), in a container with 2 GiB
// (scripts/route-memory-test.sh; it takes all of it): a stand-in router that keeps taking more is paused before the
// container is full and goes on once there is room, and one that takes everything at once is ended by Linux, not this
// process.
//
//   scripts/route-memory-test.sh        exits 1 if any check fails

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readMemory } from "../src/memory.ts";
import { RouteQueue } from "../src/route-queue.ts";
import { runRouter } from "../src/router/process.ts";
import type { RouterProcess } from "../src/router/router.ts";

const GIB = 2 ** 30;
let failed = 0;
const check = (name: string, pass: boolean, detail?: unknown) => {
  console.log(`${pass ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(detail)}`);
  if (!pass) failed++;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const events = () => readFileSync("/sys/fs/cgroup/memory.events", "utf8");

const start = (await readMemory())!;
if (start.total !== 2 * GIB) {
  console.error(`this must run in a container with 2 GiB (it has ${start.total} bytes): scripts/route-memory-test.sh`);
  process.exit(1);
}
check("C1 the container's memory, not the machine's", start.free > 1.5 * GIB && start.free < 2 * GIB, start);

const dir = mkdtempSync(join(tmpdir(), "route-memory-"));
/** A program that takes @a mib MiB, @a step at a time every @a ms, then ends. */
const taking = (mib: number, step: number, ms: number) => {
  const path = join(dir, `take-${mib}-${step}.cjs`);
  writeFileSync(path, `const kept = []; const go = () => { if (kept.length * ${step} >= ${mib}) process.exit(0); kept.push(Buffer.alloc(${step} << 20, 1)); setTimeout(go, ${ms}); }; go();`);
  return path;
};

// Something else that has 1 GiB of it
const other = spawn(process.execPath, ["-e", "globalThis.kept = Buffer.alloc(1024 << 20, 1); console.log('full'); setInterval(() => {}, 1000);"], { stdio: ["ignore", "pipe", "inherit"] });
await new Promise((r) => other.stdout.once("data", r));

const said: string[] = [];
const queue = new RouteQueue({ slots: 1, memory: readMemory, everyMs: 100, minPauseMs: 60_000 });
let live: RouterProcess | null = null;
let done = false;
const run = queue
  .add({
    standing: async () => null,
    signal: new AbortController().signal,
    onProgress: (p) => void said.push(p.message),
    memory: () => 0.1 * GIB,
    limitMs: 60_000,
    run: (a) =>
      runRouter(process.execPath, [taking(1100, 20, 50)], dir, () => null, a.onProgress, a.signal, a.exited, (p) => {
        live = p;
        a.started(p);
      }),
  })
  .finally(() => (done = true));
while (!done && !said.some((s) => s.startsWith("Paused"))) await sleep(20);
const low = (await readMemory())!;
await sleep(500);
const later = (await readMemory())!;
check("C2 paused before the container is full", !done && low.free > 0 && low.free < 0.25 * GIB, { said, free: low.free });
check("C3 it takes no more while paused", !done && Math.abs(later.free - low.free) < 40 << 20, { then: low.free, now: later.free });
other.kill("SIGKILL");
const exit = await run;
check("C4 it goes on once there is room, to its end", exit.code === 0 && live!.peakBytes! > 0.9 * GIB && said.at(-1) === "Continuing", { exit, said, peak: live!.peakBytes });
check("C5 nothing was killed for memory", /^oom_kill 0$/m.test(events()), events());

// All of it, faster than the queue could look: Linux ends the router, and this goes on
const kept = Buffer.alloc(600 << 20, 1);
const greedy = await runRouter(process.execPath, [taking(4000, 400, 0)], dir, () => null, () => undefined, new AbortController().signal);
check("C6 out of memory, Linux ends the router, not the server", greedy.code === null && /^oom_kill 1$/m.test(events()) && kept.length > 0, { greedy, events: events() });

console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
