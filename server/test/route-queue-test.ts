// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The autoroutes' queue (server/src/route-queue.ts) and the memory it goes by (memory.ts), with stand-in runs and
// memory: whose turn it is, a background run paused for a normal one, runs held, paused, and stopped for memory, and
// what is charged. (That a real process pauses: router-test.ts.)
//
//   node server/test/route-queue-test.ts

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readMemory, type Memory } from "../src/memory.ts";
import { MAX_RESTARTS, RouteQueue, type Attempt, type Standing } from "../src/route-queue.ts";
import { AutorouteCancelled, type RouterProcess } from "../src/router/router.ts";

const GIB = 2 ** 30;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A queue whose memory is what the test says, looking every 5 ms, that restarts a run paused for over 200 ms. */
function setUp(slots = 1, memory: Memory | null = null) {
  const log: string[] = [];
  const state = { memory };
  const queue = new RouteQueue({
    slots,
    memory: async () => state.memory,
    everyMs: 5,
    minPauseMs: 200,
    watch: { paused: (why) => log.push(`watch paused ${why}`), unpaused: () => undefined, restarted: (why) => log.push(`watch restarted ${why}`) },
  });
  /** A run of @a org that goes on until finish(). */
  const run = (org: string, who: Partial<Standing> | null = {}, memoryNeeded = 0) => {
    const abort = new AbortController();
    let attempt: { finish: () => void; exited: () => void } | null = null;
    const standing = who && { orgId: org, background: false, usedMs: 0, ...who };
    const charged: number[] = [];
    const says: string[] = [];
    let starts = 0;
    const done = queue
      .add({
        standing: async () => standing,
        signal: abort.signal,
        onProgress: (p) => void says.push(p.stage === "queued" || p.stage === "paused" ? p.message : p.stage),
        memory: () => memoryNeeded,
        limitMs: 100,
        charge: (_who, ms) => void charged.push(ms),
        run: (a: Attempt) =>
          new Promise<string>((resolve, reject) => {
            log.push(`${org} starts`);
            starts++;
            const process: RouterProcess = { peakBytes: null, pause: () => void log.push(`${org} pauses`), resume: () => void log.push(`${org} resumes`) };
            a.started(process);
            a.onProgress({ stage: "route", message: "Routing" });
            a.signal.addEventListener("abort", () => {
              a.exited();
              reject(new AutorouteCancelled());
            });
            attempt = {
              exited: a.exited,
              finish: () => {
                a.exited();
                log.push(`${org} ends`);
                resolve(org);
              },
            };
          }),
      })
      .then(
        () => "done",
        (e: Error) => (e instanceof AutorouteCancelled ? "cancelled" : e.message),
      );
    return { done, charged, says, cancel: () => abort.abort(), finish: () => attempt!.finish(), exited: () => attempt!.exited(), starts: () => starts };
  };
  return { queue, log, state, run };
}

const past = (usedMs: number) => ({ background: true, usedMs });

test("normal runs in order, then the background ones, the least use first", async () => {
  const { queue, log, run } = setUp();
  const runs = [run("a"), run("heavy", past(9)), run("light", past(5)), run("b"), run("server", null)];
  await sleep(20);
  assert.deepEqual(queue.counts, { waiting: 4, waitingForMemory: 0, running: 1, paused: 0 });
  assert.match(runs[1].says[0], /^Waiting in the background/);
  for (const i of [0, 3, 4, 2, 1]) {
    runs[i].finish();
    assert.equal(await runs[i].done, "done");
    await sleep(10);
  }
  assert.deepEqual(log.filter((l) => l.endsWith("starts")), ["a starts", "b starts", "server starts", "light starts", "heavy starts"]);
});

test("a normal run pauses a background one, which goes on after it; its pause isn't charged", async () => {
  const { log, run } = setUp();
  const t0 = performance.now();
  const back = run("back", past(1));
  await sleep(10);
  const normal = run("normal");
  await sleep(100);
  assert.equal(back.says.at(-1), "Paused: another autoroute has priority");
  normal.finish();
  await sleep(15);
  assert.equal(back.says.at(-1), "route");
  back.finish();
  assert.equal(await back.done, "done");
  assert.deepEqual(log, ["back starts", "back pauses", "watch paused turn", "normal starts", "normal ends", "back resumes", "back ends"]);
  const took = performance.now() - t0;
  assert.ok(back.charged[0] < took - 80, `${back.charged} of ${took}`);
});

test("a normal run waits for a normal one", async () => {
  const { log, run } = setUp();
  const a = run("a");
  await sleep(10);
  const b = run("b");
  await sleep(20);
  assert.deepEqual(log, ["a starts"]);
  assert.equal(b.says.at(-1), "Waiting for another autoroute to finish");
  a.finish();
  await a.done;
  await sleep(10);
  b.finish();
  assert.equal(await b.done, "done");
});

test("a background run paused for too long starts over, and is left alone after a few times", async () => {
  const { log, run } = setUp();
  const back = run("back", past(1));
  await sleep(10);
  for (let i = 1; i <= MAX_RESTARTS; i++) {
    const normal = run("normal");
    await sleep(260);
    assert.match(back.says.at(-1)!, /start over$/);
    normal.finish();
    await normal.done;
    await sleep(15);
    assert.equal(back.starts(), i + 1);
  }
  const last = run("last");
  await sleep(20);
  assert.equal(last.says.at(-1), "Waiting for another autoroute to finish");
  back.finish();
  assert.equal(await back.done, "done");
  assert.equal(back.charged.length, 1);
  await sleep(10);
  last.finish();
  await last.done;
  assert.equal(log.filter((l) => l === "watch restarted turn").length, MAX_RESTARTS);
});

test("an org has one background run at a time", async () => {
  const { log, run } = setUp(2);
  const one = run("o", past(1));
  const two = run("o", past(1));
  const other = run("p", past(2));
  await sleep(20);
  assert.deepEqual(log, ["o starts", "p starts"]);
  assert.equal(two.says.at(-1), "Waiting for this organization's other background autoroute");
  one.finish();
  await sleep(10);
  assert.equal(log.at(-1), "o starts");
  two.finish();
  other.finish();
  await Promise.all([one.done, two.done, other.done]);
});

test("a run waits for the memory it may take", async () => {
  const { queue, log, state, run } = setUp(1, { total: 12 * GIB, free: 4 * GIB });
  const r = run("a", {}, 4 * GIB);
  await sleep(20);
  assert.deepEqual(log, []);
  assert.equal(queue.counts.waitingForMemory, 1);
  assert.equal(r.says.at(-1), "Waiting for free memory on the server");
  state.memory = { total: 12 * GIB, free: 6 * GIB };
  await sleep(20);
  assert.deepEqual(log, ["a starts"]);
  r.finish();
  await r.done;
});

test("two runs aren't started on the same free memory", async () => {
  const { log, run } = setUp(2, { total: 12 * GIB, free: 8 * GIB });
  const a = run("a", {}, 4 * GIB);
  const b = run("b", {}, 4 * GIB);
  await sleep(20);
  assert.deepEqual(log, ["a starts"]);
  a.finish();
  await sleep(10);
  assert.equal(log.at(-1), "b starts");
  b.finish();
  await b.done;
});

test("a small machine still runs one", async () => {
  const { log, run } = setUp(1, { total: 4 * GIB, free: 3 * GIB });
  const a = run("a", {}, 4.5 * GIB);
  await sleep(20);
  assert.deepEqual(log, ["a starts"]);
  a.finish();
  await a.done;
});

test("low memory pauses the background run first, and it goes on once there is room", async () => {
  const roomy = { total: 12 * GIB, free: 10 * GIB };
  const { log, state, run } = setUp(2, roomy);
  const normal = run("normal");
  const back = run("back", past(1));
  await sleep(15);
  state.memory = { total: 12 * GIB, free: 1.2 * GIB };
  await sleep(15);
  assert.equal(log.filter((l) => l.endsWith("pauses")).length, 0);
  state.memory = { total: 12 * GIB, free: 0.9 * GIB };
  await sleep(4);
  while (!log.includes("back pauses")) await sleep(1);
  // Between the reserve and half over it: neither more pauses nor back again
  state.memory = { total: 12 * GIB, free: 1.2 * GIB };
  await sleep(15);
  assert.equal(back.says.at(-1), "Paused: the server is low on memory");
  state.memory = roomy;
  await sleep(15);
  assert.equal(log.at(-1), "back resumes");
  normal.finish();
  back.finish();
  assert.deepEqual(await Promise.all([normal.done, back.done]), ["done", "done"]);
});

test("a run stopped twice because memory stayed low fails", async () => {
  const roomy = { total: 12 * GIB, free: 10 * GIB };
  const { log, state, run } = setUp(1, roomy);
  const r = run("a");
  await sleep(15);
  for (let i = 0; i < 2; i++) {
    state.memory = { total: 12 * GIB, free: 0.5 * GIB };
    await sleep(260);
    state.memory = roomy;
    await sleep(15);
  }
  assert.match(await r.done, /low on memory twice/);
  assert.equal(r.starts(), 2);
  assert.equal(log.filter((l) => l === "watch restarted memory").length, 1);
  assert.deepEqual(r.charged, []);
});

test("memory for a normal run comes from a run that is only paused", async () => {
  const { log, state, run } = setUp(1, { total: 12 * GIB, free: 10 * GIB });
  const back = run("back", past(1), 2 * GIB);
  await sleep(10);
  const normal = run("normal", {}, 2 * GIB);
  await sleep(15);
  state.memory = { total: 12 * GIB, free: 0.5 * GIB };
  await sleep(4);
  while (back.starts() && !log.includes("watch restarted turn")) await sleep(1);
  state.memory = { total: 12 * GIB, free: 10 * GIB };
  assert.ok(!log.includes("normal pauses") || log.indexOf("normal pauses") > log.indexOf("watch restarted turn"));
  await sleep(15);
  normal.finish();
  await normal.done;
  await sleep(15);
  back.finish();
  assert.equal(await back.done, "done");
});

test("cancelled while waiting, running, and paused", async () => {
  const { queue, run } = setUp();
  const back = run("back", past(1));
  await sleep(10);
  const normal = run("normal");
  const waits = run("waits");
  await sleep(10);
  for (const r of [waits, back, normal]) {
    r.cancel();
    assert.equal(await r.done, "cancelled");
  }
  assert.equal(back.charged.length, 1);
  assert.deepEqual(queue.counts, { waiting: 0, waitingForMemory: 0, running: 0, paused: 0 });
});

test("a run whose router has ended isn't paused or stopped", async () => {
  const { log, run } = setUp();
  const back = run("back", past(1));
  await sleep(10);
  back.exited();
  const normal = run("normal");
  await sleep(20);
  assert.deepEqual(log, ["back starts"]);
  back.finish();
  assert.equal(await back.done, "done");
  await sleep(10);
  normal.finish();
  assert.equal(await normal.done, "done");
});

test("the memory: the least of the container's and the machine's", async () => {
  const root = mkdtempSync(join(tmpdir(), "memory-test-"));
  const put = (path: string, text: string) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  try {
    assert.equal(await readMemory(root), null);
    put("proc/meminfo", "MemTotal:       1000 kB\nMemFree:          10 kB\nMemAvailable:    800 kB\n");
    assert.deepEqual(await readMemory(root), { total: 1000 * 1024, free: 800 * 1024 });
    put("proc/self/cgroup", "0::/\n");
    assert.deepEqual(await readMemory(root), { total: 1000 * 1024, free: 800 * 1024 });
    put("sys/fs/cgroup/memory.max", "max\n");
    put("sys/fs/cgroup/memory.current", "102400\n");
    put("sys/fs/cgroup/memory.stat", "anon 5\ninactive_file 1024\n");
    assert.deepEqual(await readMemory(root), { total: 1000 * 1024, free: 800 * 1024 });
    put("sys/fs/cgroup/memory.max", "204800\n");
    assert.deepEqual(await readMemory(root), { total: 204800, free: 204800 - 102400 + 1024 });
    put("proc/meminfo", "MemTotal:       1000 kB\nMemAvailable:    1 kB\n");
    assert.deepEqual(await readMemory(root), { total: 204800, free: 1024 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
