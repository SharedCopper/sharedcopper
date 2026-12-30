// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The job runner (server/src/jobs.ts) replaces a worker whose core aborted: the aborting job fails, the jobs queued
// behind it run on a new worker, and so do the jobs after; a plain job error keeps the worker; a worker thread that
// dies fails its job and the next job gets a new one. A metered view (quotas.ts) charges the worker's time, a failed
// job's too; a job whose org can't be read never runs; a download (exportOlder) is nobody's. Jobs of an org past its
// minutes run after the others. Runs a stand-in worker (jobs-test-worker.ts), no core.
//
//   node server/test/jobs-test.ts        exits 1 if any check fails

import { JobRunner, type DrcJob, type JobMeter } from "../src/jobs.ts";
import type { Router } from "../src/router/router.ts";

const jobs = new JobRunner({ coreDir: "" }, undefined, 1, new URL("./jobs-test-worker.ts", import.meta.url));
const job = (stem: string): Promise<{ threadId: number }> =>
  jobs.drc({ pcb: new Uint8Array(), pro: null, stem, seq: 0 } satisfies DrcJob) as Promise<never>;
const outcome = (p: Promise<{ threadId: number }>) =>
  p.then(
    (r) => ({ ok: true as const, thread: r.threadId }),
    (e: Error) => ({ ok: false as const, error: e.message }),
  );

let failed = 0;
const check = (name: string, pass: boolean, detail: unknown) => {
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass ? "" : `: ${JSON.stringify(detail)}`}`);
  if (!pass) failed++;
};

const first = await outcome(job("ok"));
check("J1 a job runs", first.ok, first);
const t1 = first.ok ? first.thread : -1;

// An abort with two jobs queued behind it on the same worker
const [aborted, behind1, behind2] = await Promise.all([outcome(job("abort")), outcome(job("ok")), outcome(job("ok"))]);
check("J2 the aborting job fails with the abort", !aborted.ok && aborted.error.includes("Aborted(test)"), aborted);
const t2 = behind1.ok ? behind1.thread : -1;
check("J3 the jobs queued behind it run on a new worker", behind1.ok && behind2.ok && t2 !== t1 && behind2.thread === t2, {
  t1,
  behind1,
  behind2,
});
const after = await outcome(job("ok"));
check("J4 the next job runs on the new worker", after.ok && after.thread === t2, { t2, after });

const refused = await outcome(job("fail"));
const kept = await outcome(job("ok"));
check("J5 a job's own error keeps the worker", !refused.ok && refused.error.includes("KiCad refused") && kept.ok && kept.thread === t2, {
  refused,
  kept,
});

const [died, queued] = await Promise.all([outcome(job("exit")), outcome(job("ok"))]);
check("J6 a worker that exits fails its job, not the one behind it", !died.ok && died.error.includes("exited (3)") && queued.ok, { died, queued });
const fresh = await outcome(job("ok"));
check("J7 that and the next job get a new worker", fresh.ok && queued.ok && fresh.thread === queued.thread && fresh.thread !== t2 && fresh.thread !== t1, { t2, queued, fresh });

// Metered (quotas.ts): its org's standing first, charged the worker's ms
const charged: number[] = [];
const kinds: string[] = [];
let asked = 0;
let unreadable = false;
const meter: JobMeter = {
  standing: async () => {
    asked++;
    if (unreadable) throw new Error("no database");
    return { orgId: "o", background: false, usedMs: 0 };
  },
  charge: (who, kind, ms) => {
    charged.push(ms);
    kinds.push(`${who.orgId} ${kind}`);
  },
};
const metered = jobs.metered(meter);
const mjob = (stem: string) => outcome(metered.drc({ pcb: new Uint8Array(), pro: null, stem, seq: 0 }) as Promise<never>);
const m1 = await mjob("ok");
const m2 = await mjob("fail");
check("J8 a metered job is charged to its org, a failed one too", m1.ok && !m2.ok && asked === 2 && charged.join() === "5,5" && kinds.join() === "o drc,o drc", { m1, m2, asked, charged, kinds });
unreadable = true;
const m3 = await mjob("ok");
const older = await jobs.metered(meter).exportOlder({ pcb: new Uint8Array(), pro: null, stem: "ok", target: "10.0", force: false }).then(
  () => true,
  () => false,
);
check("J9 a job whose org can't be read doesn't run; a download is never metered", !m3.ok && m3.error === "no database" && charged.length === 2 && older && asked === 3, { m3, charged, older, asked });
const router: Router = {
  id: "freerouting",
  label: "Stand-in",
  name: "Stand-in 1",
  refusal: () => null,
  timeLimit: () => 60,
  memory: 0,
  warnings: () => [],
  route: async () => {
    await new Promise((r) => setTimeout(r, 30));
    return { ses: "(session)", last: null, ms: 30 };
  },
};
const routed = await jobs
  .metered({ ...meter, standing: async () => ({ orgId: "o", background: false, usedMs: 0 }) })
  .autoroute(router, () => ({ pcb: new Uint8Array(), pro: null, stem: "ok", seq: 7 }), {}, () => undefined, new AbortController().signal);
check("J10 an autoroute is charged its run in the slot", routed.from === 7 && charged.length === 3 && charged[2] >= 25 && kinds[2] === "o autoroute", { charged, kinds });

// Whose is next: the normal ones in order, then the others', the least use first
const order: string[] = [];
const ask = (orgId: string, background: boolean, usedMs: number) =>
  jobs
    .metered({ standing: async () => ({ orgId, background, usedMs }), charge: (who) => void order.push(who.orgId) })
    .drc({ pcb: new Uint8Array(), pro: null, stem: "ok", seq: 0 });
await Promise.all([ask("first", false, 0), ask("heavy", true, 9000), ask("light", true, 8000), ask("a", false, 5000), ask("b", false, 1)]);
check("J11 jobs past the minutes go last, the least use first", order.join() === "first,a,b,light,heavy", order);

// The background runner (checks.ts, fabrication.ts) lets its worker go once it has had nothing to do for a while
const quiet = new JobRunner({ coreDir: "", background: true, idleMs: 60 }, undefined, 1, new URL("./jobs-test-worker.ts", import.meta.url));
const qjob = () => outcome(quiet.drc({ pcb: new Uint8Array(), pro: null, stem: "ok", seq: 0 }) as Promise<never>);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q1 = await qjob();
await wait(20);
const q2 = await qjob();
await wait(150);
const q3 = await qjob();
check("J11 an idle background worker ends, and the next job gets a new one", q1.ok && q2.ok && q3.ok && q1.thread === q2.thread && q2.thread !== q3.thread, { q1, q2, q3 });
await quiet.close();

await jobs.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
