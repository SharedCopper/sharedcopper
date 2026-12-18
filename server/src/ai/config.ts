// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The AI setting (plans/ai-allowance.md): AI is required with a data dir, like QUOTAS. "off" hides the assistant;
// otherwise it names the provider, the model, and the monthly pool every user's allowance comes out of:
//
//   AI=provider=anthropic,model=claude-opus-5-5,pool=$50
//
// With it on, the provider's key is required too (anthropic: ANTHROPIC_API_KEY). Each user's own allowance is the
// ai-spend quota (QUOTAS, quotas.ts).

import { PRICES } from "./pricing.ts";

export interface AiConfig {
  provider: "anthropic";
  model: string;
  /** The most the whole server spends on AI in a calendar month (UTC), in micro-dollars. */
  poolMicros: number;
  apiKey: string;
}

const AI_FORMAT = 'AI must be "off" or like "provider=anthropic,model=claude-opus-5-5,pool=$50"';

/** Dollars as written in a setting ("$50", "$2.50", "50") in micro-dollars, or null if it isn't one. */
export function parseDollars(v: string): number | null {
  const m = /^\$?(\d+(?:\.\d{1,2})?)$/.exec(v.trim());
  return m ? Math.round(Number(m[1]) * 100) * 10_000 : null;
}

/** The AI setting from @a env (AI, and the provider's key). Null when it's "off"; throws for anything else. */
export function aiConfig(env: Record<string, string | undefined>): AiConfig | null {
  const value = env.AI;
  if (value === undefined || !value.trim()) throw new Error(`${AI_FORMAT}; it is not set`);
  if (value.trim() === "off") return null;
  const fields = new Map<string, string>();
  for (const part of value.split(",")) {
    const m = /^\s*([a-z]+)\s*=\s*(\S+)\s*$/.exec(part);
    if (!m) throw new Error(`${AI_FORMAT} (got ${JSON.stringify(part.trim())})`);
    if (fields.has(m[1])) throw new Error(`AI names ${m[1]} twice`);
    fields.set(m[1], m[2]);
  }
  for (const k of fields.keys()) if (!["provider", "model", "pool"].includes(k)) throw new Error(`${AI_FORMAT}: no setting "${k}"`);
  const provider = fields.get("provider");
  if (provider !== "anthropic") throw new Error(`AI provider must be anthropic (the one there is; got ${JSON.stringify(provider ?? null)})`);
  const model = fields.get("model");
  if (!model) throw new Error(`${AI_FORMAT}: model is missing`);
  if (!PRICES[model]) throw new Error(`AI model ${model} has no price in server/src/ai/pricing.ts (known: ${Object.keys(PRICES).join(", ")})`);
  const pool = fields.get("pool");
  const poolMicros = pool === undefined ? null : parseDollars(pool);
  if (poolMicros === null) throw new Error(`${AI_FORMAT}: pool must be dollars, like $50 (got ${JSON.stringify(pool ?? null)})`);
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) throw new Error("AI is on (provider=anthropic): ANTHROPIC_API_KEY must be set");
  return { provider, model, poolMicros, apiKey };
}
