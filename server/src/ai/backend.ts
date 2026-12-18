// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The seam between SharedCopper's assistant and a model provider (plans/ai-allowance.md). The agent loop (agent.ts)
// asks a backend for one model turn at a time and runs the tools itself; a backend owns the transcript's shape, so
// the loop never sees a provider's types. One real backend: anthropic.ts. Tests use a scripted one.

import type { AttemptUsage } from "./pricing.ts";

/** A tool the model may call: its name, what it does, and its input's JSON Schema. */
export interface AiToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** A tool call the model made. */
export interface AiToolCall {
  id: string;
  name: string;
  input: unknown;
}

/** Part of a tool's answer. */
export type AiToolOutput = { type: "text"; text: string } | { type: "image"; mimeType: string; data: string };

/** A tool's answer to one call. */
export interface AiToolResult {
  id: string;
  content: AiToolOutput[];
  isError: boolean;
}

/** One entry of a conversation, in the backend's own shape. */
export type TranscriptEntry = unknown;

export type AiEffort = "low" | "medium" | "high";

/** How a turn ended: done, wants tools run, out of room, declined, or something else. */
export type AiStop = "end" | "tool_use" | "max_tokens" | "refusal" | "other";

export interface AiTurn {
  /** The turn as the transcript keeps it (append it before the tools' results). */
  entry: TranscriptEntry;
  /** Its text, as the user reads it. */
  text: string;
  toolCalls: AiToolCall[];
  stop: AiStop;
  /** What it used: one entry per attempt (a refusal's fallback is another). */
  attempts: AttemptUsage[];
  /** The model that produced it. */
  model: string;
  /** The provider's id for it. */
  providerId: string | null;
}

export interface AiTurnRequest {
  system: string;
  tools: AiToolSpec[];
  transcript: TranscriptEntry[];
  maxTokens: number;
  effort: AiEffort;
  /** An opaque id for the user it's for (the provider's abuse reports name it). */
  user: string;
  signal?: AbortSignal;
  /** Each piece of visible text as it comes. */
  onText?: (delta: string) => void;
}

/** The provider failed a call: why, as far as the loop cares. "credit": our account can't pay (AI pauses for
 *  everyone); "busy": rate-limited or overloaded (try again later); "config": a key or request the server got wrong. */
export class AiProviderError extends Error {
  readonly kind: "credit" | "busy" | "config" | "other";

  constructor(kind: AiProviderError["kind"], message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AiProviderError";
    this.kind = kind;
  }
}

export interface AiBackend {
  /** The model requests name. */
  readonly model: string;
  /** A user's message. */
  userText(text: string): TranscriptEntry;
  /** The tools' answers to a turn's calls. */
  toolResults(results: AiToolResult[]): TranscriptEntry;
  /** The most input tokens a request with these could be (for the pool's worst case; over, never under). */
  boundInputTokens(r: Pick<AiTurnRequest, "system" | "tools" | "transcript">): number;
  /** One model turn. Throws AiProviderError when the provider refuses the call itself. */
  turn(r: AiTurnRequest): Promise<AiTurn>;
}
