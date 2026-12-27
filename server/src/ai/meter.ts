// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What AI use costs, and who may spend more (plans/ai-allowance.md). Every model call is admitted first and charged
// after:
//
//  - Each user's allowance is their personal org's ai-credits quota (quotas.ts): a call is admitted while the org has
//    some of it left, so the last call of a month may go over by at most one call's cost (a user runs one question
//    at a time: agent.ts).
//  - The pool is the server's: the most all AI use may cost in a calendar month (UTC; AI's pool=). It's real money,
//    so a call is admitted only if its worst case (all its input, its whole max_tokens out) still fits under it, with
//    every call still running counted at its worst case too. A call that only the running ones leave no room for waits
//    for them (they nearly always cost far less than their worst case); one that wouldn't fit without them is refused.
//  - A call's cost is worked out from what the provider reports it used (pricing.ts), in dollars, and charged to the
//    org in credits (AI's credit=, config.ts): one ai_calls row each with both (the dollars for the pool and for
//    reconciling with the provider's bill), and the org's month in ai_credits. Users only ever see credits.
//  - A call made with the user's own API key (keys.ts) is recorded too, but the provider bills them for it: it needs no
//    admitting, takes no credits, and isn't the pool's.

import { and, eq, gte, lt, sql } from "drizzle-orm";
import type { AccountsDb } from "../accounts-db.ts";
import * as t from "../db/schema.ts";
import { monthOf, QuotaError, type Quotas } from "../quotas.ts";
import { costMicros, formatCredits, formatMicros, type AttemptUsage } from "./pricing.ts";

/** AI is paused for everyone until the month resets: the pool is spent (or the provider says our credit is). */
export class AiPausedError extends Error {
  readonly status = 503;
  readonly resets: number;

  constructor(message: string, resets: number) {
    super(message);
    this.name = "AiPausedError";
    this.resets = resets;
  }
}

/** One call, as charged. */
export interface AiCall {
  userId: string;
  /** The org charged: the user's personal org. */
  orgId: string;
  doc: string | null;
  feature: string;
  conversation: string | null;
  /** The model the request named. */
  model: string;
  /** Each attempt's tokens (a refusal's fallback is a second attempt on another model). */
  attempts: AttemptUsage[];
  providerId: string | null;
}

/** An admitted call's hold on the allowance and the pool, until it's charged or released. */
export interface AiReservation {
  /** Charge what the call used (and let go of its hold); the credits charged. */
  charge(call: AiCall): Promise<number>;
  /** Let go of the hold without charging (the call never reached the provider). */
  release(): void;
}

/** A user's AI standing: what they've used of their allowance this month, and whether AI is paused for everyone. */
export interface AiStanding {
  /** Credits (fractional). */
  used: number;
  /** Credits. Null: no limit. */
  limit: number | null;
  /** When the month's use resets (ms since the epoch). */
  resets: number;
  /** AI is paused for everyone until then: the pool is spent. */
  paused: boolean;
}

export interface AiMeterOptions {
  accounts: AccountsDb;
  quotas: Quotas;
  /** The pool: the most the server spends on AI in a calendar month (UTC), micro-dollars. */
  poolMicros: number;
  /** How much of the provider's price one credit covers, micro-dollars. */
  creditMicros: number;
  now?: () => number;
  log?: (msg: string) => void;
}

export class AiMeter {
  private readonly opts: AiMeterOptions;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;
  /** The worst case of every call running now, micro-dollars. */
  private poolHeld = 0;
  /** Calls waiting for a running one to let go of its hold. */
  private waiting: (() => void)[] = [];
  /** The month the pool was last seen spent, so the log says so once. */
  private pausedMonth: string | null = null;

  constructor(opts: AiMeterOptions) {
    this.opts = opts;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? console.error;
  }

  /** What all AI use cost in the month that time @a at is in, micro-dollars. */
  async poolSpent(at = this.now()): Promise<number> {
    const m = monthOf(at);
    const row = await this.opts.accounts.drizzle
      .select({ micros: sql<number>`coalesce(sum(${t.aiCalls.micros}), 0)` })
      .from(t.aiCalls)
      .where(and(gte(t.aiCalls.at, m.start), lt(t.aiCalls.at, m.resets), eq(t.aiCalls.ownKey, false)))
      .get();
    return Number(row?.micros ?? 0);
  }

  /** Org @a orgId's standing now. */
  async standing(orgId: string): Promise<AiStanding> {
    const now = this.now();
    return {
      used: await this.opts.quotas.aiCredits(orgId, now),
      limit: (await this.opts.quotas.limits(orgId)).aiCredits,
      resets: monthOf(now).resets,
      paused: (await this.poolSpent(now)) >= this.opts.poolMicros,
    };
  }

  /** A call made with the user's own API key: nothing to hold, and charged as no credits. */
  ownKey(): AiReservation {
    return { release: () => {}, charge: (call) => this.charge(call, true) };
  }

  /** Admit a call charged to org @a orgId that may cost up to @a boundMicros, once the running calls leave room for it.
   *  Throws QuotaError when the org's allowance is used up, AiPausedError when the pool can't cover the call. */
  async admit(orgId: string, boundMicros: number): Promise<AiReservation> {
    while (!(await this.fits(orgId, boundMicros))) await new Promise<void>((r) => this.waiting.push(r));
    this.poolHeld += boundMicros;
    let held = true;
    const release = () => {
      if (!held) return;
      held = false;
      this.poolHeld -= boundMicros;
      for (const go of this.waiting.splice(0)) go();
    };
    return {
      release,
      charge: async (call) => {
        try {
          return await this.charge(call);
        } finally {
          release();
        }
      },
    };
  }

  /** Whether a call of org @a orgId that may cost up to @a boundMicros fits the pool now (false: not until a running one
   *  ends). Throws as admit() does. Nothing is awaited after the pool's holds are read, so the caller can act on it. */
  private async fits(orgId: string, boundMicros: number): Promise<boolean> {
    const now = this.now();
    const month = monthOf(now);
    const s = await this.standing(orgId);
    if (s.limit !== null && s.used >= s.limit) {
      const org = await this.opts.accounts.orgById(orgId);
      const slug = org?.slug ?? orgId;
      throw new QuotaError(
        "aiCredits",
        s.limit === 0
          ? `Your account doesn't get credits for the AI assistant (usage: /${slug}#usage)`
          : `You've used your ${formatCredits(s.limit)} for the AI assistant this month; they reset ${new Date(month.resets).toISOString().slice(0, 10)} 00:00 UTC (usage: /${slug}#usage)`,
      );
    }
    const spent = await this.poolSpent(now);
    if (spent + boundMicros > this.opts.poolMicros) {
      if (this.pausedMonth !== month.key) {
        this.pausedMonth = month.key;
        this.log(`ai: the pool is spent for ${month.key}: ${formatMicros(spent)} of ${formatMicros(this.opts.poolMicros)}, and a call may cost ${formatMicros(boundMicros)}; AI is paused for everyone until it resets`);
      }
      throw new AiPausedError(
        `The assistant is paused for everyone until ${new Date(month.resets).toISOString().slice(0, 10)} 00:00 UTC: this server reached its shared monthly limit.`,
        month.resets,
      );
    }
    return spent + this.poolHeld + boundMicros <= this.opts.poolMicros;
  }

  /** Record @a call and add its credits to its org's month (none when it was made with the user's @a ownKey); the credits. */
  private async charge(call: AiCall, ownKey = false): Promise<number> {
    const at = this.now();
    const micros = call.attempts.reduce((sum, a) => sum + costMicros(a, this.log), 0);
    // (rounded up to a thousandth of a credit)
    const milliCredits = ownKey ? 0 : Math.ceil((micros * 1000) / this.opts.creditMicros);
    const sumOf = (k: keyof Omit<AttemptUsage, "model">) => call.attempts.reduce((n, a) => n + a[k], 0);
    const d = this.opts.accounts.drizzle;
    await d
      .insert(t.aiCalls)
      .values({
        at,
        userId: call.userId,
        orgId: call.orgId,
        doc: call.doc,
        feature: call.feature,
        conversation: call.conversation,
        model: call.model,
        served: [...new Set(call.attempts.map((a) => a.model))].join(","),
        inputTokens: sumOf("input"),
        outputTokens: sumOf("output"),
        cacheWriteTokens: sumOf("cacheWrite5m") + sumOf("cacheWrite1h"),
        cacheReadTokens: sumOf("cacheRead"),
        micros,
        milliCredits,
        providerId: call.providerId,
        ownKey,
      })
      .run();
    if (milliCredits > 0) {
      const month = monthOf(at).key;
      await d
        .insert(t.aiCredits)
        .values({ orgId: call.orgId, month, milliCredits })
        .onConflictDoUpdate({ target: [t.aiCredits.orgId, t.aiCredits.month], set: { milliCredits: sql`${t.aiCredits.milliCredits} + ${milliCredits}` } })
        .run();
    }
    return milliCredits / 1000;
  }

  /** Org @a orgId's calls this month (for the server's admin and tests). */
  async calls(orgId: string) {
    const m = monthOf(this.now());
    return this.opts.accounts.drizzle
      .select()
      .from(t.aiCalls)
      .where(and(eq(t.aiCalls.orgId, orgId), gte(t.aiCalls.at, m.start), lt(t.aiCalls.at, m.resets)))
      .all();
  }
}
