// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The AI assistant's server side (server/src/ai/, plans/ai-allowance.md), on a fresh database, without the core and
// without paid calls (a scripted backend, and a stand-in for the Anthropic API):
//
//  - AI: no key and no setting is off; a provider, model, pool and credit, and what it refuses; the key and AI go together
//  - prices: a call's cost from its tokens (cache writes and reads included), the worst case, unknown models
//  - the meter: a call charged to its org's month and recorded; the allowance refuses once used up (one call may go
//    over); the pool refuses a call whose worst case doesn't fit, and one that only running calls leave no room for waits; usage() shows the credits;
//    a credit's worth changing counts for later calls only
//  - the loop: tools run between turns and each turn is charged; a refusal takes the question back; the allowance
//    running out mid-answer ends it; a page gone stops it after the call; one question at a time per user; a
//    follow-up continues the conversation (only its owner's, on the same document); a turn cut off with tool calls
//    gets them answered as stopped
//  - the Anthropic backend: the request it sends (model, effort, adaptive thinking, caching, fallbacks, tools), what
//    it makes of a streamed answer, each attempt's usage priced by its own model, and errors sorted by type
//  - the routes: the status a page gets; who may ask (signed in, the document readable, the same site) and what; an
//    answer as server-sent events; the allowance (none at all too), a spent pool and the provider's credit as error
//    events; AI off, and off for the design's org, whose documents the assistant's tools can't reach from another's
//
//   node --test server/test/ai-test.ts

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import type { Viewer } from "../src/access.ts";
import { AccountsDb } from "../src/accounts-db.ts";
import { DB_FILE, MetaDb } from "../src/db.ts";
import * as t from "../src/db/schema.ts";
import { AiBusyError, Assistant, DESIGN_REVIEW, type AiEvent, type AiFeature, type AiSubject } from "../src/ai/agent.ts";
import { AnthropicBackend, attemptsOf } from "../src/ai/anthropic.ts";
import { AiProviderError, type AiBackend, type AiToolResult, type AiTurn, type AiTurnRequest } from "../src/ai/backend.ts";
import { aiConfig, parseDollars } from "../src/ai/config.ts";
import { aiRoute, type AiHttp } from "../src/ai/http.ts";
import { AiMeter, AiPausedError } from "../src/ai/meter.ts";
import { boundMicros, costMicros, formatMicros, priceOf } from "../src/ai/pricing.ts";
import { assistantHost, type AiTools } from "../src/ai/tools.ts";
import type { McpHost } from "../src/mcp.ts";
import { NO_LIMITS, QuotaError, Quotas } from "../src/quotas.ts";

const dir = mkdtempSync(join(tmpdir(), "sc-ai-"));
const meta = new MetaDb(join(dir, DB_FILE));
const accounts = new AccountsDb(meta);

async function org(slug: string) {
  const userId = `user-${slug}`;
  const now = new Date();
  meta.drizzle.insert(t.user).values({ id: userId, name: slug, email: `${slug}@example.com`, emailVerified: false, createdAt: now, updatedAt: now }).run();
  return { userId, orgId: await accounts.createPersonalOrg({ userId, name: slug, slug }) };
}

/** The meter over a Quotas with @a aiCredits for every org, a credit covering @a creditMicros (1 cent), at time @a now(). */
function meter(o: { aiCredits?: number | null; poolMicros: number; creditMicros?: number; now: () => number }) {
  const quotas = new Quotas({ limits: { ...NO_LIMITS, aiCredits: o.aiCredits ?? null }, accounts, db: meta, meter: { bytes: async () => 0 }, inUse: () => [], docRepo: () => null, now: o.now, ai: true });
  return { quotas, meter: new AiMeter({ accounts, quotas, poolMicros: o.poolMicros, creditMicros: o.creditMicros ?? 10_000, now: o.now, log: () => {} }) };
}

const DEC = Date.UTC(2026, 11, 18, 12);

test("AI: off with no key, a provider, model, pool and credit, and what it refuses", () => {
  assert.equal(aiConfig({}), null);
  assert.equal(aiConfig({ AI: " ", ANTHROPIC_API_KEY: "" }), null);
  assert.deepEqual(aiConfig({ AI: "provider=anthropic,model=claude-opus-5-5,pool=$50,credit=$0.02", ANTHROPIC_API_KEY: "sk-test" }), {
    provider: "anthropic",
    model: "claude-opus-5-5",
    poolMicros: 50_000_000,
    creditMicros: 20_000,
    apiKey: "sk-test",
  });
  assert.equal(aiConfig({ AI: " pool=$2.50 , credit=$0.02, model=claude-opus-5-5, provider=anthropic", ANTHROPIC_API_KEY: "k" })?.poolMicros, 2_500_000);
  assert.throws(() => aiConfig({ ANTHROPIC_API_KEY: "k" }), /ANTHROPIC_API_KEY is set, so AI must be too: AI must be like/);
  assert.throws(() => aiConfig({ AI: "off", ANTHROPIC_API_KEY: "k" }), /AI must be like/);
  assert.throws(() => aiConfig({ AI: "provider=anthropic,model=claude-opus-5-5,pool=$1", ANTHROPIC_API_KEY: "k" }), /credit must be dollars/);
  for (const credit of ["$0", "2 cents", "0.001"]) assert.throws(() => aiConfig({ AI: `provider=anthropic,model=claude-opus-5-5,pool=$1,credit=${credit}`, ANTHROPIC_API_KEY: "k" }), /AI must be/);
  assert.throws(() => aiConfig({ AI: "provider=openai,model=x,pool=$1", ANTHROPIC_API_KEY: "k" }), /provider must be anthropic/);
  assert.throws(() => aiConfig({ AI: "provider=anthropic,model=claude-unknown,pool=$1", ANTHROPIC_API_KEY: "k" }), /has no price/);
  assert.throws(() => aiConfig({ AI: "provider=anthropic,model=claude-opus-5-5", ANTHROPIC_API_KEY: "k" }), /pool must be dollars/);
  assert.throws(() => aiConfig({ AI: "provider=anthropic,model=claude-opus-5-5,pool=200 dollars", ANTHROPIC_API_KEY: "k" }), /AI must be/);
  assert.throws(() => aiConfig({ AI: "provider=anthropic,model=claude-opus-5-5,pool=$1,pool=$2", ANTHROPIC_API_KEY: "k" }), /names pool twice/);
  assert.throws(() => aiConfig({ AI: "provider=anthropic,model=claude-opus-5-5,pool=$1,speed=fast", ANTHROPIC_API_KEY: "k" }), /no setting "speed"/);
  assert.throws(() => aiConfig({ AI: "provider=anthropic,model=claude-opus-5-5,pool=$1" }), /ANTHROPIC_API_KEY must be too/);
  assert.throws(() => aiConfig({ AI: "provider=anthropic,model=claude-opus-5-5,pool=$1", ANTHROPIC_API_KEY: " " }), /ANTHROPIC_API_KEY must be too/);
  assert.equal(parseDollars("$0.01"), 10_000);
  assert.equal(parseDollars("12"), 12_000_000);
  assert.equal(parseDollars("$1.234"), null);
});

test("prices: a call's cost from its tokens, the worst case, and unknown models", () => {
  // Claude Opus 5.5: $4 in, $20 out, $5 and $8 to write the cache for 5 minutes and an hour, $0.20 to read it
  const one = { model: "claude-opus-5-5", input: 1000, output: 500, cacheWrite5m: 2000, cacheWrite1h: 100, cacheRead: 10_000 };
  assert.equal(costMicros(one), 1000 * 4 + 500 * 20 + 2000 * 5 + 100 * 8 + 10_000 * 0.2);
  // (a fraction of a micro-dollar is charged as one)
  assert.equal(costMicros({ model: "claude-opus-5-5", input: 0, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 1 }), 1);
  assert.equal(costMicros({ model: "claude-opus-4-8", input: 1_000_000, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 }), 5_000_000);
  // The worst case: the input written to the cache for an hour, and all of max_tokens out
  assert.equal(boundMicros("claude-opus-5-5", 10_000, 32_000), 10_000 * 8 + 32_000 * 20);
  const warned: string[] = [];
  assert.deepEqual(priceOf("claude-new", (m) => warned.push(m)), priceOf("claude-opus-5"));
  assert.match(warned[0], /no price for model "claude-new"/);
  assert.equal(formatMicros(1_234_567), "$1.23");
  assert.equal(formatMicros(5), "<$0.01");
  assert.equal(formatMicros(0), "$0.00");
});

const attempt = (output: number, model = "claude-opus-5-5") => ({ model, input: 0, output, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 });
const call = (who: { userId: string; orgId: string }, output: number) => ({ ...who, doc: "b1", feature: "design-review", conversation: "c1", model: "claude-opus-5-5", attempts: [attempt(output)], providerId: "msg_1" });

test("the meter: charged per org and month, the allowance and the pool", async () => {
  const who = await org("ai-meter");
  let now = DEC;
  // 100 credits of 1 cent, $5 pool
  const { meter: m, quotas } = meter({ aiCredits: 100, poolMicros: 5_000_000, now: () => now });
  const hold = await m.admit(who.orgId, 1_000_000);
  // 40,000 tokens out at $20/MTok: $0.80
  assert.equal(await hold.charge(call(who, 40_000)), 80);
  assert.equal(await quotas.aiCredits(who.orgId), 80);
  const rows = await m.calls(who.orgId);
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0], id: 0 }, {
    id: 0,
    at: DEC,
    userId: who.userId,
    orgId: who.orgId,
    doc: "b1",
    feature: "design-review",
    conversation: "c1",
    model: "claude-opus-5-5",
    served: "claude-opus-5-5",
    inputTokens: 0,
    outputTokens: 40_000,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    micros: 800_000,
    milliCredits: 80_000,
    providerId: "msg_1",
  });
  // Some allowance left: admitted, and that one call may take it over
  await (await m.admit(who.orgId, 1_000_000)).charge(call(who, 20_000));
  assert.equal(await quotas.aiCredits(who.orgId), 120);
  // Used up: refused, naming the allowance, its reset and where usage is shown
  await assert.rejects(
    m.admit(who.orgId, 1),
    (e) => e instanceof QuotaError && e.quota === "aiCredits" && /used your 100 credits for the AI assistant this month; they reset 2027-01-01 00:00 UTC \(usage: \/ai-meter#usage\)/.test(e.message),
  );
  const usage = await quotas.usage(who.orgId);
  assert.equal(usage.aiCredits, 120);
  assert.equal(usage.limits.aiCredits, 100);
  assert.equal(usage.ai, true);
  assert.deepEqual(await m.standing(who.orgId), { used: 120, limit: 100, resets: Date.UTC(2027, 0, 1), paused: false });
  // The next month starts again
  now = Date.UTC(2027, 0, 1);
  assert.equal(await quotas.aiCredits(who.orgId), 0);
  await (await m.admit(who.orgId, 1)).charge(call(who, 0));
  // A released hold charges nothing
  (await m.admit(who.orgId, 1)).release();
  assert.equal(await quotas.aiCredits(who.orgId), 0);
});

test("a credit's worth: what a call is charged follows it, and changing it leaves what's been used alone", async () => {
  const who = await org("ai-credit-worth");
  const now = Date.UTC(2026, 11, 18);
  // $0.80 of tokens, with a credit covering 1 cent, then 5 cents, then 3 (rounded up to a thousandth)
  for (const [creditMicros, charged, used] of [[10_000, 80, 80], [50_000, 16, 96], [30_000, 26.667, 122.667]]) {
    const { meter: m, quotas } = meter({ poolMicros: 5_000_000, creditMicros, now: () => now });
    assert.equal(await (await m.admit(who.orgId, 1000)).charge(call(who, 40_000)), charged);
    assert.equal(await quotas.aiCredits(who.orgId), used);
  }
  // The pool counts the provider's price, whatever a credit is worth
  const { meter: m } = meter({ poolMicros: 5_000_000, now: () => now });
  assert.deepEqual((await m.calls(who.orgId)).map((c) => c.micros), [800_000, 800_000, 800_000]);
});

test("the pool: a call waits for running ones to leave room, and is refused when it wouldn't fit without them", async () => {
  const a = await org("ai-pool-a");
  const b = await org("ai-pool-b");
  const now = Date.UTC(2026, 10, 5);
  const { meter: m } = meter({ aiCredits: null, poolMicros: 2_000_000, now: () => now });
  // Running: $1.50 held of the $2 pool
  const held = await m.admit(a.orgId, 1_500_000);
  assert.equal((await m.standing(b.orgId)).paused, false);
  await m.admit(b.orgId, 400_000).then((h) => h.release());
  // $1.50 more would only fit without the running call: it waits (another call coming and going isn't enough)
  let admitted = false;
  const waits = m.admit(b.orgId, 1_500_000).then((h) => ((admitted = true), h));
  await m.admit(b.orgId, 100_000).then((h) => h.release());
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(admitted, false);
  // More than the pool has left whatever runs: refused at once
  await assert.rejects(m.admit(b.orgId, 2_100_000), (e) => e instanceof AiPausedError && e.status === 503 && /paused for everyone until 2026-12-01 00:00 UTC/.test(e.message));
  // It cost $0.50: the rest is free again, and the waiting call runs
  await held.charge(call(a, 25_000));
  assert.equal(await m.poolSpent(), 500_000);
  const h = await waits;
  await h.charge(call(b, 75_000));
  // Spent: paused for everyone, whoever's allowance
  assert.equal(await m.poolSpent(), 2_000_000);
  await assert.rejects(m.admit(a.orgId, 1), AiPausedError);
  assert.equal((await m.standing(a.orgId)).paused, true);
});

// ---- The loop, with a scripted backend

/** A backend that answers each turn from @a script (in order), and remembers what it was sent. */
class ScriptedBackend implements AiBackend {
  readonly model = "claude-opus-5-5";
  readonly sent: AiTurnRequest[] = [];
  private readonly script: ((r: AiTurnRequest) => Partial<AiTurn>)[];
  constructor(script: ((r: AiTurnRequest) => Partial<AiTurn>)[]) {
    this.script = script;
  }
  userText(text: string) {
    return { user: text };
  }
  toolResults(results: AiToolResult[]) {
    return { results: results.map((r) => ({ id: r.id, error: r.isError, text: r.content.map((c) => (c.type === "text" ? c.text : `[${c.mimeType}]`)).join("") })) };
  }
  boundInputTokens() {
    return 1000;
  }
  async turn(r: AiTurnRequest): Promise<AiTurn> {
    this.sent.push({ ...r, transcript: structuredClone(r.transcript) });
    const next = this.script.shift();
    if (!next) throw new Error("the script ran out");
    const t = next(r);
    if (t.text) r.onText?.(t.text);
    return { entry: { assistant: t.text ?? "", calls: t.toolCalls ?? [] }, text: "", toolCalls: [], stop: "end", attempts: [attempt(1000)], model: this.model, providerId: null, ...t };
  }
}

/** Tools that answer every call with its name, and remember the calls. */
function scriptedTools(calls: string[] = []) {
  let closed = 0;
  const tools: AiTools = {
    specs: [{ name: "run_drc", description: "DRC", inputSchema: { type: "object" } }],
    async call(id, name) {
      calls.push(name);
      if (name === "explode") throw new Error("boom");
      return { id, isError: false, content: [{ type: "text", text: `${name} ok` }] };
    },
    async close() {
      closed++;
    },
  };
  return { factory: async () => tools, calls, closed: () => closed };
}

const SUBJECT: AiSubject = { doc: "b1", project: { id: "p1", name: "Widget" }, board: { id: "b1", name: "widget" } };

async function ask(a: Assistant, who: { userId: string; orgId: string }, question: string, o: { conversation?: string; tools?: ReturnType<typeof scriptedTools>; subject?: AiSubject; feature?: AiFeature; listening?: () => boolean } = {}) {
  const events: AiEvent[] = [];
  const tools = o.tools ?? scriptedTools();
  await a.ask({
    userId: who.userId,
    orgId: who.orgId,
    subject: o.subject ?? SUBJECT,
    feature: o.feature ?? DESIGN_REVIEW,
    question,
    conversationId: o.conversation,
    tools: tools.factory,
    emit: (e) => events.push(e),
    listening: o.listening ?? (() => true),
  });
  return { events, id: (events.find((e) => e.type === "conversation") as { id: string }).id, tools };
}

test("the loop: tools between turns, each turn charged, a follow-up continues", async () => {
  const who = await org("ai-loop");
  const { meter: m, quotas } = meter({ aiCredits: 1000, poolMicros: 100_000_000, now: () => DEC });
  const backend = new ScriptedBackend([
    () => ({ text: "Running DRC.", stop: "tool_use", toolCalls: [{ id: "t1", name: "run_drc", input: { board: "b1" } }, { id: "t2", name: "explode", input: {} }] }),
    () => ({ text: "Two clearance errors near U3.", stop: "end" }),
    () => ({ text: "C4 is 9 mm from U3's VDD pin.", stop: "end" }),
  ]);
  const a = new Assistant({ backend, meter: m, log: () => {} });
  const first = await ask(a, who, "Review the board");
  assert.deepEqual(
    first.events.map((e) => e.type),
    ["conversation", "text", "used", "tool", "tool_done", "tool", "tool_done", "text", "used", "done"],
  );
  assert.deepEqual(first.events.filter((e) => e.type === "tool_done"), [{ type: "tool_done", name: "run_drc", ok: true }, { type: "tool_done", name: "explode", ok: false }]);
  assert.deepEqual(first.events.at(-1), { type: "done", stop: "end" });
  // Two turns of 1,000 tokens out at $20/MTok
  assert.deepEqual(first.events.filter((e) => e.type === "used"), [{ type: "used", credits: 2 }, { type: "used", credits: 4 }]);
  assert.equal(await quotas.aiCredits(who.orgId), 4);
  assert.equal(first.tools.closed(), 1);
  // The first message names the design; the tools' answers (a failure said as one) follow the turn that asked
  assert.deepEqual(backend.sent[1].transcript, [
    { user: 'The design I have open:\n- project "Widget" (project id p1: its schematic)\n- board "widget" (board id b1)\n\nReview the board' },
    { assistant: "Running DRC.", calls: [{ id: "t1", name: "run_drc", input: { board: "b1" } }, { id: "t2", name: "explode", input: {} }] },
    { results: [{ id: "t1", error: false, text: "run_drc ok" }, { id: "t2", error: true, text: "the tool failed: boom" }] },
  ]);
  assert.equal(backend.sent[0].effort, "high");
  assert.equal(backend.sent[0].user, who.userId);
  // A follow-up goes on from there
  const second = await ask(a, who, "Which capacitor?", { conversation: first.id });
  assert.equal(second.id, first.id);
  assert.equal(backend.sent[2].transcript.length, 5);
  assert.deepEqual(backend.sent[2].transcript[4], { user: "Which capacitor?" });
});

test("the loop: a refusal, the allowance running out, a page gone, one question at a time", async () => {
  const who = await org("ai-limits");
  const other = await org("ai-limits-other");
  // 2 credits: one turn of 1,000 tokens out ($0.02) uses them up
  const { meter: m } = meter({ aiCredits: 2, poolMicros: 100_000_000, now: () => DEC });
  const script: ((r: AiTurnRequest) => Partial<AiTurn>)[] = [];
  const backend = new ScriptedBackend(script);
  const a = new Assistant({ backend, meter: m, log: () => {} });

  // A refusal: the question is taken back, so a follow-up starts from nothing
  script.push(() => ({ stop: "refusal", attempts: [attempt(0)] }));
  const refused = await ask(a, other, "something it declines");
  assert.deepEqual(refused.events.at(-1), { type: "done", stop: "refusal" });
  script.push(() => ({ text: "Sure.", stop: "end", attempts: [attempt(0)] }));
  await ask(a, other, "again", { conversation: refused.id });
  assert.deepEqual(backend.sent.at(-1)!.transcript, [{ user: 'The design I have open:\n- project "Widget" (project id p1: its schematic)\n- board "widget" (board id b1)\n\nagain' }]);

  // Another user's conversation, or another document's, isn't continued
  script.push(() => ({ stop: "end", attempts: [attempt(0)] }));
  const mine = await ask(a, who, "hello", { conversation: refused.id });
  assert.notEqual(mine.id, refused.id);
  script.push(() => ({ stop: "end", attempts: [attempt(0)] }));
  const elsewhere = await ask(a, who, "hello", { conversation: mine.id, subject: { ...SUBJECT, doc: "b2" } });
  assert.notEqual(elsewhere.id, mine.id);

  // The allowance runs out after the first turn: the answer ends there, its tool calls answered
  script.push(() => ({ text: "Checking.", stop: "tool_use", toolCalls: [{ id: "t1", name: "run_drc", input: {} }] }));
  const ran = await ask(a, who, "review");
  assert.deepEqual(ran.events.at(-1), { type: "done", stop: "spend" });
  // ...and the next question is refused before any call
  const before = backend.sent.length;
  await assert.rejects(ask(a, who, "more", { conversation: ran.id }), (e) => e instanceof QuotaError && e.quota === "aiCredits");
  assert.equal(backend.sent.length, before);

  // A page gone: stopped after the call it was in (charged), before the next
  const third = await org("ai-limits-third");
  const { meter: m3 } = meter({ aiCredits: null, poolMicros: 100_000_000, now: () => DEC });
  const b3 = new ScriptedBackend([() => ({ stop: "tool_use", toolCalls: [{ id: "t1", name: "run_drc", input: {} }] })]);
  const a3 = new Assistant({ backend: b3, meter: m3, log: () => {} });
  let listening = true;
  const leaving = scriptedTools();
  const tools = await leaving.factory();
  const run = tools.call;
  tools.call = (id, name, input) => {
    listening = false;
    return run(id, name, input);
  };
  const gone = await ask(a3, third, "review", { listening: () => listening, tools: leaving });
  assert.deepEqual(gone.events.at(-1), { type: "done", stop: "gone" });
  assert.equal(b3.sent.length, 1);

  // One question at a time per user
  let release!: () => void;
  let started!: () => void;
  const turnStarted = new Promise<void>((r) => (started = r));
  const slow = new ScriptedBackend([]);
  slow.turn = async () => {
    started();
    await new Promise<void>((r) => (release = r));
    return { entry: {}, text: "", toolCalls: [], stop: "end", attempts: [attempt(0)], model: "claude-opus-5-5", providerId: null };
  };
  const a4 = new Assistant({ backend: slow, meter: m3, log: () => {} });
  const running = ask(a4, third, "one");
  await turnStarted;
  await assert.rejects(ask(a4, third, "two"), AiBusyError);
  release();
  await running;
});

test("the loop: a turn cut off with tool calls gets them answered as stopped; turns are capped", async () => {
  const who = await org("ai-cutoff");
  const { meter: m } = meter({ aiCredits: null, poolMicros: 100_000_000, now: () => DEC });
  const backend = new ScriptedBackend([
    () => ({ stop: "max_tokens", toolCalls: [{ id: "t9", name: "run_drc", input: {} }] }),
    () => ({ stop: "tool_use", toolCalls: [{ id: "t1", name: "run_drc", input: {} }] }),
    () => ({ stop: "tool_use", toolCalls: [{ id: "t2", name: "run_drc", input: {} }] }),
  ]);
  const a = new Assistant({ backend, meter: m, log: () => {} });
  const cut = await ask(a, who, "review");
  assert.deepEqual(cut.events.at(-1), { type: "done", stop: "max_tokens" });
  assert.equal(cut.tools.calls.length, 0);
  // The next question goes on from a transcript whose calls are all answered
  const capped = await ask(a, who, "go on", { conversation: cut.id, feature: { ...DESIGN_REVIEW, maxTurns: 2 } });
  assert.deepEqual(backend.sent[1].transcript.slice(1, 3), [{ assistant: "", calls: [{ id: "t9", name: "run_drc", input: {} }] }, { results: [{ id: "t9", error: true, text: "the answer ran out of room before this ran" }] }]);
  assert.deepEqual(capped.events.at(-1), { type: "done", stop: "turns" });
});

// ---- The Anthropic backend, against a stand-in for the API

/** A streamed Messages API answer: the events of @a message, text then tool calls. */
function sse(message: { id: string; model: string; text: string; tools?: { id: string; name: string; input: unknown }[]; stop: string; usage: Record<string, unknown> }) {
  const events: unknown[] = [
    { type: "message_start", message: { id: message.id, type: "message", role: "assistant", model: message.model, content: [], stop_reason: null, stop_sequence: null, usage: { ...message.usage, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: message.text } },
    { type: "content_block_stop", index: 0 },
    ...(message.tools ?? []).flatMap((t, n) => [
      { type: "content_block_start", index: n + 1, content_block: { type: "tool_use", id: t.id, name: t.name, input: {} } },
      { type: "content_block_delta", index: n + 1, delta: { type: "input_json_delta", partial_json: JSON.stringify(t.input) } },
      { type: "content_block_stop", index: n + 1 },
    ]),
    { type: "message_delta", delta: { stop_reason: message.stop, stop_sequence: null }, usage: message.usage },
    { type: "message_stop" },
  ];
  return events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
}

function standIn(answer: (body: Record<string, unknown>, headers: Headers) => Response) {
  const seen: { body: Record<string, unknown>; headers: Headers; url: string }[] = [];
  const client = new Anthropic({
    apiKey: "sk-test",
    maxRetries: 0,
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const headers = new Headers(init?.headers);
      seen.push({ body, headers, url: String(url) });
      return answer(body, headers);
    },
  });
  return { client, seen };
}

test("the Anthropic backend: the request, a streamed answer, and errors", async () => {
  const { client, seen } = standIn(() =>
    new Response(
      sse({
        id: "msg_1",
        model: "claude-opus-5-5",
        text: "Running DRC.",
        tools: [{ id: "toolu_1", name: "run_drc", input: { board: "b1" } }],
        stop: "tool_use",
        usage: { input_tokens: 120, output_tokens: 60, cache_creation_input_tokens: 3000, cache_read_input_tokens: 0 },
      }),
      { headers: { "content-type": "text/event-stream" } },
    ),
  );
  const backend = new AnthropicBackend({ apiKey: "sk-test", model: "claude-opus-5-5", client });
  const texts: string[] = [];
  const transcript = [backend.userText("Review it")];
  const turn = await backend.turn({
    system: "You review designs.",
    tools: [{ name: "run_drc", description: "DRC", inputSchema: { type: "object", properties: { board: { type: "string" } } } }],
    transcript,
    maxTokens: 32_000,
    effort: "high",
    user: "user-1",
    onText: (t) => texts.push(t),
  });
  const sent = seen[0];
  assert.equal(sent.url, "https://api.anthropic.com/v1/messages");
  assert.equal(sent.headers.get("anthropic-beta"), "server-side-fallback-2026-07-01");
  assert.deepEqual(
    { ...sent.body, messages: undefined },
    {
      model: "claude-opus-5-5",
      max_tokens: 32_000,
      system: "You review designs.",
      tools: [{ name: "run_drc", description: "DRC", input_schema: { type: "object", properties: { board: { type: "string" } } }, eager_input_streaming: true }],
      messages: undefined,
      thinking: { type: "adaptive" },
      output_config: { effort: "high" },
      cache_control: { type: "ephemeral" },
      metadata: { user_id: "user-1" },
      fallbacks: "default",
      stream: true,
    },
  );
  assert.deepEqual(sent.body.messages, [{ role: "user", content: [{ type: "text", text: "Review it" }] }]);
  assert.deepEqual(texts, ["Running DRC."]);
  assert.equal(turn.text, "Running DRC.");
  assert.equal(turn.stop, "tool_use");
  assert.deepEqual(turn.toolCalls, [{ id: "toolu_1", name: "run_drc", input: { board: "b1" } }]);
  assert.deepEqual(turn.attempts, [{ model: "claude-opus-5-5", input: 120, output: 60, cacheRead: 0, cacheWrite5m: 3000, cacheWrite1h: 0 }]);
  assert.equal(turn.providerId, "msg_1");
  // Tool results, images included, as the API takes them
  assert.deepEqual(
    backend.toolResults([{ id: "toolu_1", isError: false, content: [{ type: "text", text: "ok" }, { type: "image", mimeType: "image/png", data: "iVBOR" }] }]),
    {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "toolu_1", is_error: false, content: [{ type: "text", text: "ok" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBOR" } }] },
      ],
    },
  );
  // The worst case counts an image at its most, not its base64's length
  const withImage = [...transcript, backend.toolResults([{ id: "x", isError: false, content: [{ type: "image", mimeType: "image/png", data: "A".repeat(400_000) }] }])];
  assert.ok(backend.boundInputTokens({ system: "", tools: [], transcript: withImage }) < 10_000);

  // Errors, by the API's type
  const failing = (status: number, type: string) =>
    new AnthropicBackend({ apiKey: "k", model: "claude-opus-5-5", client: standIn(() => new Response(JSON.stringify({ type: "error", error: { type, message: "nope" } }), { status, headers: { "content-type": "application/json" } })).client });
  const kind = async (status: number, type: string) => {
    try {
      await failing(status, type).turn({ system: "", tools: [], transcript, maxTokens: 10, effort: "low", user: "u" });
    } catch (e) {
      return e instanceof AiProviderError ? e.kind : `not a provider error: ${e}`;
    }
    return "no error";
  };
  assert.equal(await kind(402, "billing_error"), "credit");
  assert.equal(await kind(429, "rate_limit_error"), "busy");
  assert.equal(await kind(529, "overloaded_error"), "busy");
  assert.equal(await kind(401, "authentication_error"), "config");
  assert.equal(await kind(400, "invalid_request_error"), "config");
  assert.equal(await kind(500, "api_error"), "other");
});

test("the Anthropic backend: each attempt priced by the model that ran it (a refusal's fallback)", () => {
  const usage = {
    input_tokens: 50,
    output_tokens: 400,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    iterations: [
      { type: "message", model: null, input_tokens: 2000, output_tokens: 30, cache_creation_input_tokens: 1000, cache_read_input_tokens: 0, cache_creation: { ephemeral_5m_input_tokens: 400, ephemeral_1h_input_tokens: 600 } },
      { type: "fallback_message", model: "claude-opus-4-8", input_tokens: 2000, output_tokens: 400, cache_creation_input_tokens: 0, cache_read_input_tokens: 500, cache_creation: null },
    ],
  };
  const message = { id: "msg_2", model: "claude-opus-4-8", usage } as unknown as Anthropic.Beta.BetaMessage;
  assert.deepEqual(attemptsOf(message, "claude-opus-5-5"), [
    { model: "claude-opus-5-5", input: 2000, output: 30, cacheRead: 0, cacheWrite5m: 400, cacheWrite1h: 600 },
    { model: "claude-opus-4-8", input: 2000, output: 400, cacheRead: 500, cacheWrite5m: 0, cacheWrite1h: 0 },
  ]);
});

// ---- The routes, over HTTP

/** A server of aiRoute alone, as main.ts mounts it; who a request is comes from x-test-user. */
async function aiServer(d: AiHttp) {
  const http = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    void (async () => {
      try {
        if (await aiRoute(d, req, res, url.pathname.split("/").filter(Boolean), url.searchParams)) return;
        res.writeHead(404).end();
      } catch (e) {
        const status = (e as { status?: number }).status ?? 500;
        if (!res.headersSent) res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: (e as Error).message }));
        else res.destroy();
      }
    })();
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${(http.address() as { port: number }).port}`, close: () => http.close() };
}

/** A stream's events, by name. */
async function events(r: Response) {
  const out: { event: string; data: Record<string, unknown> }[] = [];
  for (const block of (await r.text()).split("\n\n")) {
    const event = /^event: (.*)$/m.exec(block)?.[1];
    const data = /^data: (.*)$/m.exec(block)?.[1];
    if (event && data) out.push({ event, data: JSON.parse(data) as Record<string, unknown> });
  }
  return out;
}

test("the routes: status, who may ask, an answer streamed, and why one can't be", async (t) => {
  const ada = await org("ai-http-ada");
  const viewers: Record<string, Viewer> = {
    ada: { userId: ada.userId, name: "Ada", admin: false, via: "session" },
    stranger: { userId: "user-stranger", name: "Stranger", admin: false, via: "session" },
  };
  // 1 cent: the first answer (a turn of 1,000 tokens out: 2 cents) uses it up
  const { meter: m } = meter({ aiCredits: 1, poolMicros: 100_000_000, now: () => DEC });
  const backend = new ScriptedBackend([() => ({ text: "Looks fine.", stop: "end" })]);
  let orgAllows = true;
  const d: AiHttp = {
    assistant: new Assistant({ backend, meter: m, log: () => {} }),
    meter: m,
    creditTerms: "/terms#ai-credits",
    accounts,
    viewer: async (req) => viewers[String(req.headers["x-test-user"] ?? "")] ?? null,
    docLevel: async (v, doc) => (v?.userId === ada.userId && doc === "b1" ? "write" : null),
    orgAllows: async () => orgAllows,
    subject: (doc) => (doc === "b1" ? SUBJECT : null),
    tools: async () => scriptedTools().factory(),
  };
  const server = await aiServer(d);
  t.after(server.close);
  const as = (who: string | null, extra: Record<string, string> = {}) => ({ ...(who ? { "x-test-user": who } : {}), ...extra });
  const status = async (who: string | null, doc: string) => (await fetch(`${server.base}/api/ai?doc=${doc}`, { headers: as(who) })).json() as Promise<Record<string, unknown>>;
  const ask = (who: string | null, body: unknown, extra: Record<string, string> = {}) =>
    fetch(`${server.base}/api/ai/chat`, { method: "POST", headers: { "content-type": "application/json", ...as(who, extra) }, body: JSON.stringify(body) });

  assert.deepEqual(await status(null, "b1"), { on: false, why: "signed-out" });
  assert.deepEqual(await status("ada", "b2"), { on: false, why: "no-doc" });
  assert.deepEqual(await status("stranger", "b1"), { on: false, why: "no-doc" });
  assert.deepEqual(await status("ada", "b1"), { on: true, model: "claude-opus-5-5", org: "ai-http-ada", usedCredits: 0, limitCredits: 1, resets: Date.UTC(2027, 0, 1), paused: false, creditTerms: "/terms#ai-credits" });

  // Who may ask, and what
  const refused = async (r: Response, code: number, message: RegExp) => {
    assert.equal(r.status, code);
    assert.match(((await r.json()) as { error: string }).error, message);
  };
  await refused(await ask(null, { doc: "b1", question: "hi" }), 401, /sign in/);
  await refused(await ask("ada", { doc: "b1", question: "hi" }, { origin: "https://evil.example" }), 403, /cross-site/);
  await refused(await ask("ada", { doc: "b1", question: "  " }), 400, /ask a question/);
  await refused(await ask("ada", { doc: "b1", question: "x".repeat(8001) }), 400, /at most 8000 characters/);
  await refused(await ask("ada", { doc: "b2", question: "hi" }), 404, /no such document/);
  await refused(await ask("stranger", { doc: "b1", question: "hi" }), 404, /no such document/);
  await refused(await fetch(`${server.base}/api/ai/nope`), 404, /no such AI route/);

  // Turned off for the design's org: nobody asks, and those who can't read it still aren't told it's there
  orgAllows = false;
  assert.deepEqual(await status("ada", "b1"), { on: false, why: "org-off" });
  assert.deepEqual(await status("stranger", "b1"), { on: false, why: "no-doc" });
  await refused(await ask("ada", { doc: "b1", question: "hi" }), 403, /turned off for this organization's designs/);
  await refused(await ask("stranger", { doc: "b1", question: "hi" }), 404, /no such document/);
  orgAllows = true;

  // An answer, streamed; the same site's page may ask
  const r = await ask("ada", { doc: "b1", question: "Review it" }, { origin: new URL(server.base).origin });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") ?? "", /^text\/event-stream/);
  const answer = await events(r);
  assert.deepEqual(answer.map((e) => e.event), ["conversation", "text", "used", "done"]);
  assert.deepEqual(answer.slice(1), [{ event: "text", data: { text: "Looks fine." } }, { event: "used", data: { credits: 2 } }, { event: "done", data: { stop: "end" } }]);
  assert.equal((await status("ada", "b1")).usedCredits, 2);

  // The allowance used up: an error event naming it
  assert.deepEqual(await events(await ask("ada", { doc: "b1", question: "More?", conversation: answer[0].data.id })), [
    { event: "conversation", data: { id: answer[0].data.id } },
    { event: "error", data: { kind: "allowance", message: "You've used your 1 credit for the AI assistant this month; they reset 2027-01-01 00:00 UTC (usage: /ai-http-ada#usage)" } },
  ]);

  // No credits at all: said so, with no reset to wait for
  d.meter = meter({ aiCredits: 0, poolMicros: 100_000_000, now: () => DEC }).meter;
  d.assistant = new Assistant({ backend, meter: d.meter, log: () => {} });
  const [, none] = await events(await ask("ada", { doc: "b1", question: "hi" }));
  assert.deepEqual(none, { event: "error", data: { kind: "allowance", message: "Your account doesn't get credits for the AI assistant (usage: /ai-http-ada#usage)" } });

  // The provider says the credit is gone: paused
  d.meter = meter({ aiCredits: null, poolMicros: 100_000_000, now: () => DEC }).meter;
  backend.turn = async () => {
    throw new AiProviderError("credit", "the provider's billing refused the call: no credit");
  };
  d.assistant = new Assistant({ backend, meter: d.meter, log: () => {} });
  const [, credit] = await events(await ask("ada", { doc: "b1", question: "hi" }));
  assert.deepEqual(credit, { event: "error", data: { kind: "paused", message: "The assistant is paused for everyone: this server reached its AI provider's limit." } });

  // The pool spent: paused, until the month resets
  d.meter = meter({ aiCredits: null, poolMicros: 1, now: () => DEC }).meter;
  d.assistant = new Assistant({ backend, meter: d.meter, log: () => {} });
  const [, paused] = await events(await ask("ada", { doc: "b1", question: "hi" }));
  assert.equal(paused.data.kind, "paused");
  assert.equal(paused.data.resets, Date.UTC(2027, 0, 1));
  assert.equal((await status("ada", "b1")).paused, true);

  // AI off
  d.assistant = null;
  d.meter = null;
  assert.deepEqual(await status("ada", "b1"), { on: false, why: "off" });
  await refused(await ask("ada", { doc: "b1", question: "hi" }), 404, /off on this server/);
});

test("the assistant's tools can't reach a design whose org turned it off; the user's own access is as it was", async () => {
  const viewer: Viewer = { userId: "u", name: "U", admin: false, via: "session" };
  const host = { docLevel: async (_: Viewer, doc: string) => (doc === "hidden" ? null : "write") } as unknown as McpHost;
  const h = assistantHost(host, async (doc) => doc !== "off");
  assert.equal(await h.docLevel(viewer, "on"), "write");
  assert.equal(await h.docLevel(viewer, "off"), null);
  assert.equal(await h.docLevel(viewer, "hidden"), null);
  assert.equal(await host.docLevel(viewer, "off"), "write");
});
