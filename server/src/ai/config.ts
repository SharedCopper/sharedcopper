// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The AI setting (plans/ai-allowance.md): the assistant is on when the server has an API key (ANTHROPIC_API_KEY) and
// AI, which names the provider, the model, the monthly pool every user's allowance comes out of, and what a credit is:
//
//   AI=provider=anthropic,model=claude-opus-5-5,pool=$50,credit=$0.02
//
// The pool is real money (what the provider bills us). Users never see money: their allowance and their use are in
// credits, and credit= is how much of the provider's price one credit covers. Changing it changes what later answers
// use; credits already used stay as they were counted.
//
// With neither there is no assistant. One without the other is a mistake, and the server doesn't start: a key with no
// pool has no limit on what it spends, and a pool with no key can't answer. Each user's own allowance is the ai-credits
// quota (QUOTAS, quotas.ts).

import { PRICES } from "./pricing.ts";

export interface AiConfig {
  provider: "anthropic";
  model: string;
  /** The most the whole server spends on AI in a calendar month (UTC), in micro-dollars. */
  poolMicros: number;
  /** How much of the provider's price one credit covers, in micro-dollars. */
  creditMicros: number;
  apiKey: string;
}

const AI_FORMAT = 'AI must be like "provider=anthropic,model=claude-opus-5-5,pool=$50,credit=$0.02"';

/** A credit when AI doesn't say: 1 cent, the unit usage was counted in before credits. TEMPORARY, with quotas.ts's
 *  ai-spend: both go once app.sharedcopper.com's settings name credits (plans/ai-allowance.md step 8). */
const OLD_CREDIT_MICROS = 10_000;

/** Dollars as written in a setting ("$50", "$2.50", "50") in micro-dollars, or null if it isn't one. */
export function parseDollars(v: string): number | null {
  const m = /^\$?(\d+(?:\.\d{1,2})?)$/.exec(v.trim());
  return m ? Math.round(Number(m[1]) * 100) * 10_000 : null;
}

/** The AI setting from @a env (AI and ANTHROPIC_API_KEY). Null when neither is set; throws for one alone, or a bad AI. */
export function aiConfig(env: Record<string, string | undefined>): AiConfig | null {
  const value = env.AI?.trim();
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (!value && !apiKey) return null;
  if (!value) throw new Error(`ANTHROPIC_API_KEY is set, so AI must be too: ${AI_FORMAT}`);
  if (!apiKey) throw new Error("AI is set, so ANTHROPIC_API_KEY must be too");
  const fields = new Map<string, string>();
  for (const part of value.split(",")) {
    const m = /^\s*([a-z]+)\s*=\s*(\S+)\s*$/.exec(part);
    if (!m) throw new Error(`${AI_FORMAT} (got ${JSON.stringify(part.trim())})`);
    if (fields.has(m[1])) throw new Error(`AI names ${m[1]} twice`);
    fields.set(m[1], m[2]);
  }
  for (const k of fields.keys()) if (!["provider", "model", "pool", "credit"].includes(k)) throw new Error(`${AI_FORMAT}: no setting "${k}"`);
  const provider = fields.get("provider");
  if (provider !== "anthropic") throw new Error(`AI provider must be anthropic (the one there is; got ${JSON.stringify(provider ?? null)})`);
  const model = fields.get("model");
  if (!model) throw new Error(`${AI_FORMAT}: model is missing`);
  if (!PRICES[model]) throw new Error(`AI model ${model} has no price in server/src/ai/pricing.ts (known: ${Object.keys(PRICES).join(", ")})`);
  const pool = fields.get("pool");
  const poolMicros = pool === undefined ? null : parseDollars(pool);
  if (poolMicros === null) throw new Error(`${AI_FORMAT}: pool must be dollars, like $50 (got ${JSON.stringify(pool ?? null)})`);
  const credit = fields.get("credit");
  const creditMicros = credit === undefined ? OLD_CREDIT_MICROS : parseDollars(credit);
  if (!creditMicros) throw new Error(`${AI_FORMAT}: credit must be dollars, at least $0.01 (got ${JSON.stringify(credit)})`);
  return { provider, model, poolMicros, creditMicros, apiKey };
}
