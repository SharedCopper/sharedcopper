# Background jobs: more usage without overloading the server

## Goal

Cameron, 2026-12-30: "a system that allows more usage, but either limits the max cpu usage or, sets very low priority so it doesn't overload CPU. also pause low priority jobs and/or don't start new ones if we're out of RAM."

Status: **done** (Cameron, 2026-12-30: "yes, build it").

## What happened before

- Past `job-minutes`, every new job is refused until the month resets (`Quotas.checkJobs`), even on an idle server.
- Autoroutes run as separate processes: one at a time (`AUTOROUTE_SLOTS=1`) with 3 threads on 5 cores, at normal priority, so they compete equally with the editor's own server.
- The other jobs (DRC, ERC, exports, renders, fills, MCAD) share one worker thread inside the server, first come, first served.
- Nothing looks at memory. The container's 12 GB cap is the only guard: at it, the kernel kills a process of its choosing, which can be the server itself.
- The limit is checked before the wait for a slot, so runs queued together are all let in, and use can end well past the limit.

Read from the live server on 2026-12-30 at 3:42 PM PST (23:42Z): load 0.1, the app at 1.0 of 12 GB, 28 GB free on the machine, no swap, no out-of-memory kills, and no autoroutes since it started about 18 hours before.

## Design

1. **Low CPU priority.** Routers start through `nice -n 19`, so every thread they make has it. The editor's server gets the CPU first, and a router uses what is left. The 3-thread cap stays: `nice` only ranks processes inside one container, so the cap is what leaves cores for the machine's other services.
2. **`job-minutes` becomes the priority limit, not a wall.** Within it, jobs run as now. Past it they still run, as background jobs: after everyone's normal jobs, one at a time per account, the account with the least use this month first. A normal autoroute pauses a running background one, if there is memory for both; otherwise it waits for it.
3. **Memory check before a start.** A run starts only when the container and the machine both have room for the router's expected peak and a reserve. Otherwise it waits in the queue, and the page says that it is waiting for memory.
4. **Pause under memory pressure.** While a router runs, free memory is checked every 2 seconds. Below the reserve, the router is paused (SIGSTOP), and resumed (SIGCONT) once there is room again. A pause stops growth but gives no memory back, and the router's own time limit goes on during it. So a run paused for more than a tenth of its limit, whatever for, is stopped and starts over at its next turn. After two such stops for memory it ends with a message; after three for others' turns it isn't paused for them again.
5. **Last resort.** Routers get the highest `oom_score_adj`, so if memory runs out anyway, the kernel ends the router, not the server and everyone's open boards.
6. **Time charged.** Paused time isn't charged. The minutes are checked when a run gets its slot, not when it joins the queue.

The seam is `server/src/route-queue.ts`: whose turn it is (also for the job worker's queue in `jobs.ts`), and when autoroutes start, pause, and start over. One backend: this machine. The parked idea of a bigger machine would plug in there.

## Steps

1. [x] Priority, `oom_score_adj`, and the memory check and pause (`router/process.ts`, `memory.ts`, `route-queue.ts`).
2. [x] Normal and background jobs, and the soft limit (`quotas.ts` `standing()`, `jobs.ts`).
3. [x] The page: what a run waits for, "Waiting…" and "Paused" on the button, the Usage card, the guide, and `docs/deploy.md`.
4. [x] What the time went to: `job_time_kinds` per organization and month, shown in the Usage card, and metrics.
5. [x] Tests on the build host (types, server and app tests, `scripts/route-memory-test.sh`, the accounts and autoroute browser tests), the Gemini review, and the push (2026-12-30).

## Findings / gotchas

- `os.setPriority(pid)` after the start reaches only the main thread on Linux; `nice` at the start reaches them all.
- The worker's jobs run inside the server process, so they can be ordered but not paused.
- `docker` and the build host: `scripts/route-memory-test.sh` runs the queue in a container with 2 GiB and fills it.
- The worker used to be sent every job at once; now it has one at a time, so a worker that dies fails only its own job.
- An autoroute alert in the ops repo reads `wait_seconds`: background waits are in `background_wait_seconds`, or it would call for a bigger machine for nothing.
- Freerouting's Java heap may grow to 4 GB (`AUTOROUTE_HEAP`), plus what Java needs outside it.

## Open questions (recommendation first)

- A hard ceiling on background use? Recommended: none while sign-up is invite-only. Low priority, one at a time per account, and least use first already share it fairly.

## Things not to do

- Don't remove the per-account limits: they decide who goes first.
- Don't raise the thread cap to use idle cores until the machine's other services are protected some other way.
