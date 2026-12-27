// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Anthropic backend (backend.ts): Claude through the Messages API (@anthropic-ai/sdk), streamed. Each turn:
//
//  - adaptive thinking at the feature's effort (Claude Opus 5.5 always thinks; effort sets how much);
//  - the prompt cached (automatic caching: the growing prefix of a tool loop is read back at a tenth of the price
//    or less);
//  - refusals fall back server-side to the model Anthropic recommends for the refusal's category (fallbacks:
//    "default"), each attempt reported with its own model in usage.iterations, so the meter prices each right;
//  - errors sorted by type (never by message): billing_error means the credit is gone (AI pauses), rate limits and
//    overload are "busy", a bad key or request is the server's own fault ("config").

import Anthropic from "@anthropic-ai/sdk";
import type { AttemptUsage } from "./pricing.ts";
import { AiKeyError } from "./keys.ts";
import { AiProviderError, type AiBackend, type AiStop, type AiToolCall, type AiToolResult, type AiTurn, type AiTurnRequest } from "./backend.ts";

type Message = Anthropic.Beta.BetaMessage;
type MessageParam = Anthropic.Beta.BetaMessageParam;

/** Tokens an image in a tool's answer can count for (a 1600-pixel render is about 1,600; this is the worst case). */
const IMAGE_TOKENS = 6000;

/** What a usage report says each attempt used, by the model that ran it. */
export function attemptsOf(m: Message, requested: string): AttemptUsage[] {
  const toAttempt = (u: {
    model?: string | null;
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens?: number | null;
    cache_creation_input_tokens?: number | null;
    cache_creation?: { ephemeral_5m_input_tokens?: number | null; ephemeral_1h_input_tokens?: number | null } | null;
  }, model: string): AttemptUsage => {
    const write = u.cache_creation_input_tokens ?? 0;
    const hour = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    return { model: u.model ?? model, input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite1h: hour, cacheWrite5m: Math.max(0, write - hour) };
  };
  const iterations = (m.usage.iterations ?? []).filter((i) => i.type === "message" || i.type === "fallback_message");
  if (!iterations.length) return [toAttempt(m.usage, m.model)];
  // (an attempt's model is null when it's the one requested)
  return iterations.map((i) => toAttempt(i as Parameters<typeof toAttempt>[0], i.type === "fallback_message" ? m.model : requested));
}

/** How a message stopped, as the loop cares. */
function stopOf(m: Message): AiStop {
  switch (m.stop_reason) {
    case "end_turn":
    case "stop_sequence":
      return "end";
    case "tool_use":
      return "tool_use";
    case "max_tokens":
    case "model_context_window_exceeded":
      return "max_tokens";
    case "refusal":
      return "refusal";
    default:
      return "other";
  }
}

export interface AnthropicBackendOptions {
  apiKey: string;
  model: string;
  /** For tests: another client (a stand-in server). */
  client?: Anthropic;
}

export class AnthropicBackend implements AiBackend {
  readonly model: string;
  private readonly client: Anthropic;

  constructor(o: AnthropicBackendOptions) {
    this.model = o.model;
    this.client = o.client ?? new Anthropic({ apiKey: o.apiKey });
  }

  /** Ask the provider whether the key works for the model (a free call). Throws AiKeyError, for the key's user. */
  async check(): Promise<void> {
    try {
      await this.client.models.retrieve(this.model);
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) throw new AiKeyError("Anthropic didn't accept that key. Check that you copied all of it and that it's still active.");
      if (e instanceof Anthropic.PermissionDeniedError || e instanceof Anthropic.NotFoundError)
        throw new AiKeyError(`That key can't use the assistant's model (${this.model}). Check its workspace's model access in the Claude Console.`);
      console.error(`ai: couldn't check a user's API key: ${(e as Error).message}`);
      throw new AiKeyError("Couldn't check that key with Anthropic. Try again in a minute.");
    }
  }

  userText(text: string): MessageParam {
    return { role: "user", content: [{ type: "text", text }] };
  }

  toolResults(results: AiToolResult[]): MessageParam {
    return {
      role: "user",
      content: results.map((r) => ({
        type: "tool_result" as const,
        tool_use_id: r.id,
        is_error: r.isError,
        content: r.content.map((c) =>
          c.type === "text"
            ? { type: "text" as const, text: c.text }
            : { type: "image" as const, source: { type: "base64" as const, media_type: c.mimeType as "image/png", data: c.data } },
        ),
      })),
    };
  }

  boundInputTokens(r: Pick<AiTurnRequest, "system" | "tools" | "transcript">): number {
    // Two characters a token is far more than text or JSON ever takes; images count at their worst case
    let chars = r.system.length + JSON.stringify(r.tools).length;
    let images = 0;
    for (const e of r.transcript as MessageParam[]) {
      chars += JSON.stringify(e, (_key, v) => {
        if (v && typeof v === "object" && v.type === "image") {
          images++;
          return undefined;
        }
        return v;
      }).length;
    }
    return Math.ceil(chars / 2) + images * IMAGE_TOKENS;
  }

  async turn(r: AiTurnRequest): Promise<AiTurn> {
    let message: Message;
    try {
      const stream = this.client.beta.messages.stream(
        {
          model: this.model,
          max_tokens: r.maxTokens,
          system: r.system,
          tools: r.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema, eager_input_streaming: true })),
          messages: r.transcript as MessageParam[],
          thinking: { type: "adaptive" },
          output_config: { effort: r.effort },
          cache_control: { type: "ephemeral" },
          metadata: { user_id: r.user },
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
        },
        { signal: r.signal },
      );
      if (r.onText) stream.on("text", r.onText);
      message = await stream.finalMessage();
    } catch (e) {
      throw this.providerError(e);
    }
    const toolCalls: AiToolCall[] = message.content.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, name: b.name, input: b.input }));
    return {
      entry: { role: "assistant", content: message.content } satisfies MessageParam,
      text: message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""),
      toolCalls,
      stop: stopOf(message),
      attempts: attemptsOf(message, this.model),
      model: message.model,
      providerId: message.id,
    };
  }

  /** @a e as the loop sorts it (by the API's error type, never its message). */
  private providerError(e: unknown): unknown {
    if (e instanceof Anthropic.APIUserAbortError) return e;
    if (e instanceof Anthropic.APIError) {
      const type = (e as { type?: string }).type;
      if (e.status === 402 || type === "billing_error") return new AiProviderError("credit", `the provider's billing refused the call: ${e.message}`, { cause: e });
      if (e instanceof Anthropic.RateLimitError || e.status === 529 || type === "overloaded_error") return new AiProviderError("busy", `the provider is busy: ${e.message}`, { cause: e });
      if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError || e instanceof Anthropic.BadRequestError || e instanceof Anthropic.NotFoundError)
        return new AiProviderError("config", `the provider refused the request: ${e.message}`, { cause: e });
      return new AiProviderError("other", `the provider failed: ${e.message}`, { cause: e });
    }
    if (e instanceof Anthropic.APIConnectionError) return new AiProviderError("busy", `couldn't reach the provider: ${e.message}`, { cause: e });
    return e;
  }
}
