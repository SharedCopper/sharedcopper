// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a model call costs (plans/ai-allowance.md): the provider's list prices per model, in US dollars per million
// tokens, turned into integer micro-dollars (1 USD = 1,000,000) so sums never drift. A model missing from the table is
// priced at the dearest one here and logged: an allowance may run out early, but it never runs over. Users are charged
// in credits (meter.ts), never shown these.

/** One model's list prices, USD per million tokens. */
export interface ModelPrice {
  input: number;
  output: number;
  /** Writing the prompt cache for 5 minutes (1.25 × input) and for an hour (2 × input). */
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
}

/** Anthropic's list prices (https://platform.claude.com/docs/en/about-claude/pricing, read 2026-12-18; standard
 *  speed, no data-residency multiplier). The model AI may name, and those its refusals fall back to (claude-opus-5,
 *  claude-opus-4-8). Add a model here, from that page, before AI names it. */
export const PRICES: Readonly<Record<string, ModelPrice>> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 },
};

/** The tokens of one attempt at a call (a refusal's fallback is a second attempt, on its own model). */
export interface AttemptUsage {
  /** The model that ran it. */
  model: string;
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
}

/** The dearest model in the table, by output price (what an unknown model is charged as). */
function dearest(): ModelPrice {
  return Object.values(PRICES).reduce((a, b) => (b.output > a.output ? b : a));
}

/** Model @a model's prices; @a warn is told when it isn't in the table (the dearest's are used). */
export function priceOf(model: string, warn: (msg: string) => void = console.error): ModelPrice {
  const p = PRICES[model];
  if (p) return p;
  warn(`ai pricing: no price for model ${JSON.stringify(model)}: charging the dearest known model's prices (add it to server/src/ai/pricing.ts)`);
  return dearest();
}

/** What @a u cost, in micro-dollars (rounded up: a fraction of a micro-dollar is charged as one). */
export function costMicros(u: AttemptUsage, warn?: (msg: string) => void): number {
  const p = priceOf(u.model, warn);
  // USD per million tokens = micro-dollars per token
  const micros = u.input * p.input + u.output * p.output + u.cacheWrite5m * p.cacheWrite5m + u.cacheWrite1h * p.cacheWrite1h + u.cacheRead * p.cacheRead;
  return Math.ceil(micros - 1e-9);
}

/** The most a call to @a model can cost: @a inputTokens in (none of it cached) and @a maxOutput out. */
export function boundMicros(model: string, inputTokens: number, maxOutput: number, warn?: (msg: string) => void): number {
  const p = priceOf(model, warn);
  // (Writing the cache for an hour is the dearest way the input can be billed)
  return Math.ceil(inputTokens * Math.max(p.input, p.cacheWrite5m, p.cacheWrite1h) + maxOutput * p.output);
}

/** An allowance in words ("1 credit", "1,500 credits"). */
export const formatCredits = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "credit" : "credits"}`;

/** Micro-dollars as dollars and cents ("$1.23"; under a cent: "<$0.01"), for the server's log. */
export function formatMicros(micros: number): string {
  if (micros > 0 && micros < 10_000) return "<$0.01";
  return `$${(micros / 1e6).toFixed(2)}`;
}
