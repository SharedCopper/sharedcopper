// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Whose job goes next (plans/background-jobs.md). An org within its job minutes (quotas.ts) has normal jobs, first come,
// first served. One past them still gets its jobs run, as background jobs: after everyone's normal ones, the org with
// the least use this month first. inTurn() is that order, for the job worker's queue (jobs.ts) and for autoroutes.
//
// RouteQueue runs the autoroutes, `slots` at a time, each of them a process that takes its cores and up to some GB for
// minutes:
//
//  - An org has one background run at a time. A normal run that finds every slot taken pauses a background one and
//    takes its slot.
//  - A run starts only with room for the memory its router may take, over a reserve. When less than the reserve is left,
//    a run is paused, the background ones first, until there is room again.
//  - Pausing gives no memory back, and a router's own time limit goes on while it is paused. So a run paused for more
//    than a tenth of its limit is stopped, and starts over when it is its turn again. One stopped twice because memory
//    stayed low fails. One that made way MAX_RESTARTS times isn't paused for others any more.

import type { Memory } from "./memory.ts";
import { AutorouteCancelled, type AutorouteProgress, type RouterProcess } from "./router/router.ts";

/** Where an org's jobs stand this month. */
export interface Standing {
  orgId: string;
  /** Past its job minutes. */
  background: boolean;
  usedMs: number;
}

export interface Waiting {
  /** Asked for in this order. */
  seq: number;
  /** Null: nobody's (the server's own work, or a server without accounts), a normal job. */
  standing: () => Promise<Standing | null>;
  /** Its standing couldn't be read. */
  fail: (e: Error) => void;
}

/** @a waiting in the order they are to run, each with its standing now. Those whose standing can't be read fail. */
export async function inTurn<T extends Waiting>(waiting: readonly T[]): Promise<{ item: T; standing: Standing | null }[]> {
  const all = await Promise.all(
    waiting.map((item) =>
      item.standing().then(
        (standing) => ({ item, standing }),
        (e: Error) => {
          item.fail(e);
          return null;
        },
      ),
    ),
  );
  const rank = (s: Standing | null) => (s?.background ? s.usedMs : -1);
  return all.filter((x) => x !== null).sort((a, b) => rank(a.standing) - rank(b.standing) || a.item.seq - b.item.seq);
}

const GIB = 2 ** 30;

/** Why a run is paused, or was stopped to start over: another's turn, or low memory. */
export type PauseReason = "turn" | "memory";

/** A run that made way for others and started over this often isn't paused for them again. */
export const MAX_RESTARTS = 3;

/** What one attempt at a run gets. */
export interface Attempt {
  signal: AbortSignal;
  onProgress: (p: AutorouteProgress) => void;
  /** The router's process started. */
  started: (p: RouterProcess) => void;
  /** It ended: what is left of the run can't be paused. */
  exited: () => void;
}

export interface RouteJob<T> {
  standing: () => Promise<Standing | null>;
  signal: AbortSignal;
  onProgress: (p: AutorouteProgress) => void;
  /** The most memory its router is expected to take, bytes. */
  memory: () => number;
  /** The router's time limit. */
  limitMs: number;
  /** Do it (again, if it had to start over). */
  run: (a: Attempt) => Promise<T>;
  /** It got a slot. */
  onStart?: (standing: Standing | null) => void;
  /** An attempt that came to its own end (a result, a failure, or cancelled) took @a ms, not counting its pauses. */
  charge?: (standing: Standing | null, ms: number) => void;
}

/** What the queue does, for the metrics. */
export interface RouteQueueWatch {
  paused(why: PauseReason): void;
  /** A pause ended after @a ms: the run went on, was stopped, or was cancelled. */
  unpaused(ms: number): void;
  restarted(why: PauseReason): void;
}

interface Run extends Waiting {
  job: RouteJob<unknown>;
  state: "waiting" | "running" | "paused";
  who: Standing | null;
  why: PauseReason;
  /** Before its router's process, while that runs, and after. */
  phase: "before" | "routing" | "after";
  process: RouterProcess | null;
  abort: AbortController;
  /** Why the queue stopped it, to start over. */
  stopped: PauseReason | null;
  pausedAt: number;
  pausedMs: number;
  madeWay: number;
  outOfMemory: number;
  forMemory: boolean;
  last: AutorouteProgress | null;
  said: string;
  resolve: (r: unknown) => void;
}

const WAITING = {
  slot: "Waiting for another autoroute to finish",
  background: "Waiting in the background: monthly job minutes used up",
  own: "Waiting for this organization's other background autoroute",
  memory: "Waiting for free memory on the server",
};

const PAUSED: Record<PauseReason, string> = {
  turn: "Paused: another autoroute has priority",
  memory: "Paused: the server is low on memory",
};

export interface RouteQueueOptions {
  slots: number;
  memory: () => Promise<Memory | null>;
  watch?: RouteQueueWatch;
  /** How often memory and pauses are looked at while there are runs. */
  everyMs?: number;
  /** The least a run may be paused before it starts over (a tenth of its limit, if that is longer). */
  minPauseMs?: number;
}

export class RouteQueue {
  private readonly runs = new Set<Run>();
  private readonly opts: RouteQueueOptions;
  private seq = 0;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private again = false;

  constructor(opts: RouteQueueOptions) {
    this.opts = opts;
  }

  get counts() {
    const waiting = this.in("waiting");
    return {
      waiting: waiting.length,
      waitingForMemory: waiting.filter((r) => r.forMemory).length,
      running: this.in("running").length,
      paused: this.paused().length,
    };
  }

  add<T>(job: RouteJob<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (job.signal.aborted) return reject(new AutorouteCancelled());
      const cancel = () => (run.state === "waiting" ? run.fail(new AutorouteCancelled()) : run.abort.abort());
      const end = () => {
        this.runs.delete(run);
        job.signal.removeEventListener("abort", cancel);
        if (!this.runs.size && this.timer) {
          clearInterval(this.timer);
          this.timer = null;
        }
        this.look();
      };
      const run: Run = {
        seq: this.seq++,
        job: job as RouteJob<unknown>,
        standing: job.standing,
        state: "waiting",
        who: null,
        why: "turn",
        phase: "before",
        process: null,
        abort: new AbortController(),
        stopped: null,
        pausedAt: 0,
        pausedMs: 0,
        madeWay: 0,
        outOfMemory: 0,
        forMemory: false,
        last: null,
        said: "",
        resolve: (r) => {
          end();
          resolve(r as T);
        },
        fail: (e) => {
          end();
          reject(e);
        },
      };
      job.signal.addEventListener("abort", cancel, { once: true });
      this.runs.add(run);
      this.timer ??= setInterval(() => this.look(), this.opts.everyMs ?? 2000);
      this.look();
    });
  }

  private in(state: Run["state"]): Run[] {
    return [...this.runs].filter((r) => r.state === state);
  }

  private paused(why?: PauseReason): Run[] {
    return this.in("paused").filter((r) => !why || r.why === why);
  }

  /** Look at the memory and the runs, and do what is due. One look at a time. */
  private look() {
    this.again = true;
    if (this.busy) return;
    this.busy = true;
    void (async () => {
      while (this.again) {
        this.again = false;
        await this.schedule().catch((e) => console.error("autoroute queue:", e));
      }
      this.busy = false;
    })();
  }

  private async schedule() {
    const [memory, turns] = await Promise.all([this.opts.memory(), inTurn(this.in("waiting"))]);
    const reserve = memory ? Math.min(GIB, memory.total / 8) : 0;
    // (On a small machine no more than half of what there is: a run would never start)
    const expected = (r: Run) => (memory ? Math.min(r.job.memory(), (memory.total - reserve) / 2) : 0);
    /** What a run's router may still take, over what it has. */
    const growth = (r: Run) => (r.phase === "after" ? 0 : Math.max(0, expected(r) - (r.process?.peakBytes ?? 0)));
    let free = memory?.free ?? Infinity;

    // Pauses first: they may make room
    for (const r of this.paused()) if (r.phase !== "after" && this.pausedFor(r) > this.budget(r)) this.stop(r, r.why);
    if (free < reserve) this.relieve();
    else if (free >= reserve * 1.5) {
      const r = this.paused("memory").sort((a, b) => this.weight(a) - this.weight(b))[0];
      if (r) this.resume(r);
    }
    for (const r of this.in("running")) free -= growth(r);

    // (One paused for memory keeps its slot)
    const slotFree = () => this.in("running").length + this.paused("memory").length < this.opts.slots;
    const start = (r: Run, who: Standing | null) => {
      this.start(r, who);
      free -= growth(r);
    };
    // (One may have been cancelled during the reads)
    const waiting = turns.filter((t) => this.runs.has(t.item) && t.item.state === "waiting");
    for (const t of waiting) t.item.who = t.standing;

    let blocked = false;
    for (const { item, standing } of waiting.filter((t) => !t.standing?.background)) {
      const out = slotFree() ? undefined : this.in("running").find((r) => r.who?.background && r.phase !== "after" && !r.stopped && r.madeWay < MAX_RESTARTS);
      if (blocked || (!out && !slotFree())) {
        blocked = true;
        this.wait(item, WAITING.slot);
      } else if (free + (out ? growth(out) : 0) - expected(item) < reserve) {
        blocked = true;
        this.wait(item, WAITING.memory, true);
        // A run that is only paused holds memory this one could use
        this.stopIdle();
      } else {
        if (out) {
          free += growth(out);
          this.pause(out, "turn");
        }
        start(item, standing);
      }
    }

    for (const r of this.paused("turn"))
      if (!blocked && slotFree() && free - growth(r) >= reserve) {
        free -= growth(r);
        this.resume(r);
      }
    const going = new Set([...this.in("running"), ...this.paused()].flatMap((r) => (r.who?.background ? [r.who.orgId] : [])));
    for (const { item, standing } of waiting) {
      if (!standing?.background) continue;
      if (going.has(standing.orgId)) this.wait(item, WAITING.own);
      else if (blocked || !slotFree()) this.wait(item, WAITING.background);
      else if (free - expected(item) < reserve) {
        blocked = true;
        this.wait(item, WAITING.memory, true);
      } else {
        start(item, standing);
        going.add(standing.orgId);
      }
    }
  }

  /** Who goes on first, and is paused last: normal runs, then the earlier ones. */
  private weight(r: Run) {
    return (r.who?.background ? 1e12 : 0) + r.seq;
  }

  /** Memory is low: stop a run that is paused for others anyway, or pause the least of the running ones. */
  private relieve() {
    if (this.stopIdle()) return;
    const least = this.in("running")
      .filter((r) => r.phase === "routing" && !r.stopped)
      .sort((a, b) => this.weight(b) - this.weight(a))[0];
    if (least) this.pause(least, "memory");
  }

  /** Stop a run paused for others, for the memory it holds; whether there is one (stopping counts, until it is gone). */
  private stopIdle(): boolean {
    const idle = this.paused("turn").find((r) => r.phase !== "after");
    if (idle) this.stop(idle, "turn");
    return !!idle;
  }

  private budget(r: Run) {
    return Math.max(this.opts.minPauseMs ?? 15_000, r.job.limitMs / 10);
  }

  private pausedFor(r: Run) {
    return r.pausedMs + (r.state === "paused" ? performance.now() - r.pausedAt : 0);
  }

  private wait(r: Run, message: string, forMemory = false) {
    r.forMemory = forMemory;
    const text = r.madeWay || r.outOfMemory ? `${message}; paused too long, will start over` : message;
    if (r.said === text) return;
    r.said = text;
    r.job.onProgress({ stage: "queued", message: text });
  }

  private pause(r: Run, why: PauseReason) {
    r.state = "paused";
    r.why = why;
    r.pausedAt = performance.now();
    r.process?.pause();
    this.opts.watch?.paused(why);
    r.job.onProgress({ stage: "paused", message: PAUSED[why] });
  }

  private unpaused(r: Run) {
    const ms = performance.now() - r.pausedAt;
    r.pausedMs += ms;
    this.opts.watch?.unpaused(ms);
  }

  private resume(r: Run) {
    if (r.stopped) return;
    this.unpaused(r);
    r.state = "running";
    r.process?.resume();
    r.job.onProgress(r.last ?? { stage: "starting", message: "Continuing" });
  }

  /** End run @a r's attempt: it starts over when it is its turn. */
  private stop(r: Run, why: PauseReason) {
    if (r.stopped) return;
    r.stopped = why;
    r.abort.abort();
  }

  private start(r: Run, who: Standing | null) {
    r.state = "running";
    r.who = who;
    r.phase = "before";
    r.process = null;
    r.abort = new AbortController();
    r.stopped = null;
    r.pausedMs = 0;
    r.forMemory = false;
    r.last = null;
    r.said = "";
    r.job.onStart?.(who);
    const t0 = performance.now();
    const ended = () => {
      if (r.state === "paused") this.unpaused(r);
      if (!r.stopped) r.job.charge?.(who, performance.now() - t0 - r.pausedMs);
    };
    const attempt: Attempt = {
      signal: r.abort.signal,
      onProgress: (p) => {
        r.last = p;
        // (A line that was still on its way when it was paused: it says so already)
        if (r.state === "running") r.job.onProgress(p);
      },
      started: (p) => {
        r.phase = "routing";
        r.process = p;
        if (r.state === "paused") p.pause();
      },
      exited: () => {
        r.phase = "after";
        r.process = null;
      },
    };
    r.job.run(attempt).then(
      (result) => {
        // (Stopped too late to matter: it is done)
        r.stopped = null;
        ended();
        r.resolve(result);
      },
      (e: Error) => {
        // (Whoever asked cancelled it while the queue was stopping it: cancelled)
        if (r.job.signal.aborted) r.stopped = null;
        ended();
        const why = r.stopped;
        if (!why) return r.fail(e);
        if (why === "memory" && ++r.outOfMemory > 1)
          return r.fail(new Error("the server ran low on memory twice. Try again later, or route fewer nets at a time"));
        if (why === "turn") r.madeWay++;
        this.opts.watch?.restarted(why);
        r.state = "waiting";
        this.look();
      },
    );
  }
}
