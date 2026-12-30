// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Continuous checks (plans/b6-continuous-checks.md): while people work on a board or a schematic, the server keeps its
// DRC or ERC up to date, and everyone on its page gets each result. A check starts once the document has been quiet for a
// moment, or a while after the first change that no check has seen, so one covers all the edits before it. They run one at
// a time on the background job worker (jobs.ts), on a thread that gives way to everything else, so nothing that a person
// asks for waits behind them; and a document whose check takes long is checked less often.

import { Gauge, type Registry } from "@prometheus-io/client";
import type { JobRunner } from "./jobs.ts";
import type { DocSession } from "./session.ts";

/** Check once nothing has changed for this long... */
const QUIET_MS = 1500;
/** ...or this long after the first change that isn't checked, whichever comes first. */
const MAX_WAIT_MS = 15_000;
/** After a check, the same document rests this many times as long as the check took. */
const REST = 4;
/** A check that takes longer is ended, and its document isn't checked by itself again until it's opened anew. */
const LIMIT_MS = 5 * 60_000;

export interface ChecksOptions {
  /** The open document @a id, if it is. */
  peek(id: string): DocSession | undefined;
  /** The background job worker. */
  jobs: Pick<JobRunner, "drc" | "erc" | "close">;
  /** May document @a id be checked by itself (its repo's setting)? */
  enabled(id: string): Promise<boolean>;
  quietMs?: number;
  maxWaitMs?: number;
  rest?: number;
  limitMs?: number;
  log?: (line: string) => void;
}

interface Waiting {
  /** The first change that isn't checked, and the last one, ms. */
  first: number;
  last: number;
}

export class ContinuousChecks {
  private readonly opts: Required<ChecksOptions>;
  private readonly waiting = new Map<string, Waiting>();
  /** When a document may be checked again, ms. */
  private readonly rests = new Map<string, number>();
  /** Those whose check took too long. */
  private readonly tooSlow = new Set<string>();
  private running = false;
  private timer: NodeJS.Timeout | undefined;
  private closed = false;
  private count = 0;
  readonly stats = { checks: 0, failed: 0, ms: 0 };

  constructor(opts: ChecksOptions) {
    this.opts = { quietMs: QUIET_MS, maxWaitMs: MAX_WAIT_MS, rest: REST, limitMs: LIMIT_MS, log: console.log, ...opts };
  }

  /** Document @a id has changed, or somebody has opened it. */
  changed(id: string) {
    if (this.closed || this.tooSlow.has(id)) return;
    const now = Date.now();
    const w = this.waiting.get(id);
    if (w) w.last = now;
    else this.waiting.set(id, { first: now, last: now });
    this.plan();
  }

  /** Document @a id is closed. */
  forget(id: string) {
    this.waiting.delete(id);
    this.rests.delete(id);
    this.tooSlow.delete(id);
  }

  /** Say in @a registry's metrics (metrics.ts) how much there is to do, and how long it takes. */
  measure(registry: Registry) {
    const gauge = (name: string, help: string, value: () => number) =>
      new Gauge({
        name: `sharedcopper_checks_${name}`,
        help,
        registers: [registry],
        collect() {
          this.set(value());
        },
      });
    gauge("done", "Automatic DRC and ERC runs since the start", () => this.stats.checks);
    gauge("failed", "Automatic DRC and ERC runs that failed since the start", () => this.stats.failed);
    gauge("seconds", "How long automatic DRC and ERC ran since the start", () => this.stats.ms / 1000);
    gauge("waiting", "Documents that wait for an automatic check", () => this.waiting.size);
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.waiting.clear();
  }

  /** When @a id is to be checked, ms. */
  private due(id: string, w: Waiting) {
    return Math.max(Math.min(w.last + this.opts.quietMs, w.first + this.opts.maxWaitMs), this.rests.get(id) ?? 0);
  }

  private plan() {
    if (this.running || this.closed) return;
    clearTimeout(this.timer);
    const next = [...this.waiting].map(([id, w]) => ({ id, at: this.due(id, w) })).sort((a, b) => a.at - b.at)[0];
    if (!next) return;
    this.timer = setTimeout(() => void this.next(next.id), Math.max(0, next.at - Date.now()));
    this.timer.unref();
  }

  private async next(id: string) {
    this.running = true;
    this.waiting.delete(id);
    try {
      await this.check(id);
    } catch (e) {
      if (this.closed) return;
      this.stats.failed++;
      this.opts.log(`checks: ${id}: ${(e as Error).message}`);
    } finally {
      this.running = false;
      this.plan();
    }
  }

  private async check(id: string) {
    const doc = this.opts.peek(id);
    // (With nobody working on it, it waits until somebody opens it: visitors alone don't make the server work)
    // (Zones still to be filled would only be violations until they are)
    if (doc?.filling) return this.changed(id);
    if (!doc?.hasEditors || !doc.unchecked || !(await this.opts.enabled(id))) return;
    const began = performance.now();
    const limit = setTimeout(() => {
      this.tooSlow.add(id);
      this.opts.log(`checks: ${id} takes longer than ${this.opts.limitMs / 1000} s: it isn't checked by itself while it's open`);
      void this.opts.jobs.close();
    }, this.opts.limitMs);
    try {
      await doc.check(`check-${++this.count}`, this.opts.jobs);
      this.stats.checks++;
    } finally {
      clearTimeout(limit);
      const took = performance.now() - began;
      this.stats.ms += took;
      this.rests.set(id, Date.now() + this.opts.rest * took);
    }
  }
}
