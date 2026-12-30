# Background jobs: more usage without overloading the server

## Goal

Cameron, 2026-12-30: "a system that allows more usage, but either limits the max cpu usage or, sets very low priority so it doesn't overload CPU. also pause low priority jobs and/or don't start new ones if we're out of RAM."

Status: **proposed, not started.** Waiting for Cameron's go.

## What happens today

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
4. **Pause under memory pressure.** While a router runs, free memory is checked every 2 seconds. Below the reserve, the router is paused (SIGSTOP), and resumed (SIGCONT) once there is room again. A pause stops growth but gives no memory back, so if it stays tight for a minute, the run is stopped and goes back in the queue once. A second time, it ends with a message.
5. **Last resort.** Routers get the highest `oom_score_adj`, so if memory runs out anyway, the kernel ends the router, not the server and everyone's open boards.
6. **Time charged.** Paused time isn't charged. The minutes are checked when a run gets its slot, not when it joins the queue.

The seam is a scheduler in front of `JobRunner` that decides what runs next, pauses, and resumes. One backend: this machine. The parked idea of a bigger machine would plug in there.

## Steps

1. [ ] Priority, `oom_score_adj`, and the memory check and pause, for every autoroute.
2. [ ] The queue with normal and background jobs, and the soft limit, for autoroutes and the worker's jobs.
3. [ ] The page: "in the background", "waiting for memory", and "paused", the Usage card's text, and `docs/deploy.md`. Gemini review.
4. [ ] Metrics: runs paused, time paused, runs waiting for memory, and which kind of job used the time (today only a monthly total is kept).
5. [ ] Tests: the queue's order, pause and resume, and the memory check with a stand-in router; then a real run on the build host in a small container.

## Findings / gotchas

- The routers' own time limits go by the clock, so a paused run loses routing time. Short pauses only, or the server has to keep the limit.
- `os.setPriority(pid)` after the start reaches only the main thread on Linux; `nice` at the start reaches them all.
- The worker's jobs run inside the server process, so they can be ordered but not paused.
- Freerouting's Java heap may grow to 4 GB (`AUTOROUTE_HEAP`), plus what Java needs outside it.

## Open questions (recommendation first)

- A hard ceiling on background use? Recommended: none while sign-up is invite-only. Low priority, one at a time per account, and least use first already share it fairly.

## Things not to do

- Don't remove the per-account limits: they decide who goes first.
- Don't raise the thread cap to use idle cores until the machine's other services are protected some other way.
