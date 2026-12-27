// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The job runner (server/src/jobs.ts) replaces a worker whose core aborted: the aborting job fails, the jobs queued
// behind it run on a new worker, and so do the jobs after; a plain job error keeps the worker; a worker thread that
// dies fails its jobs and the next job gets a new one. A metered view (quotas.ts) admits each job first and charges
// the worker's time, a failed job's too; a refused job never runs; a download (exportOlder) is neither. Runs a
// stand-in worker (jobs-test-worker.ts), no core.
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
check("J6 a worker that exits fails its jobs", !died.ok && died.error.includes("exited (3)") && !queued.ok, { died, queued });
const fresh = await outcome(job("ok"));
check("J7 the next job gets a new worker", fresh.ok && fresh.thread !== t2 && fresh.thread !== t1, { t2, fresh });

// Metered (quotas.ts): admitted first, charged the worker's ms
const charged: number[] = [];
let admitted = 0;
let refuse = false;
const meter: JobMeter = {
  admit: async () => {
    admitted++;
    if (refuse) throw new Error("over quota");
  },
  charge: (ms) => void charged.push(ms),
};
const metered = jobs.metered(meter);
const mjob = (stem: string) => outcome(metered.drc({ pcb: new Uint8Array(), pro: null, stem, seq: 0 }) as Promise<never>);
const m1 = await mjob("ok");
const m2 = await mjob("fail");
check("J8 a metered job is admitted and charged, a failed one too", m1.ok && !m2.ok && admitted === 2 && charged.join() === "5,5", { m1, m2, admitted, charged });
refuse = true;
const m3 = await mjob("ok");
const older = await jobs.metered(meter).exportOlder({ pcb: new Uint8Array(), pro: null, stem: "ok", target: "10.0", force: false }).then(
  () => true,
  () => false,
);
check("J9 a refused job doesn't run; a download is never metered", !m3.ok && m3.error === "over quota" && charged.length === 2 && older && admitted === 3, { m3, charged, older, admitted });
const router: Router = {
  id: "freerouting",
  label: "Stand-in",
  name: "Stand-in 1",
  refusal: () => null,
  timeLimit: () => 60,
  route: async () => {
    await new Promise((r) => setTimeout(r, 30));
    return { ses: "(session)", last: null, ms: 30 };
  },
};
const routed = await jobs
  .metered({ admit: async () => {}, charge: (ms) => void charged.push(ms) })
  .autoroute(router, () => ({ pcb: new Uint8Array(), pro: null, stem: "ok", seq: 7 }), {}, () => undefined, new AbortController().signal);
check("J10 an autoroute is charged its run in the slot", routed.from === 7 && charged.length === 3 && charged[2] >= 25, { charged });

await jobs.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
