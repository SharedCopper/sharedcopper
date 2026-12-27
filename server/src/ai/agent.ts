// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The assistant (plans/ai-allowance.md): a question about a design, answered by a model that reads the design,
// checks it and looks at it with the user's own tools (tools.ts), in a loop of model turns. Every turn is admitted
// by the meter first (the user's allowance, the server's pool) and charged after from what the provider reports.
//
//  - A user asks one question at a time; a conversation is kept on the server for a while (by id) so they can ask a
//    follow-up, and is theirs alone.
//  - A model call is never cut off once it starts (it's billed whether or not anyone reads it): when the page goes
//    away the loop stops after the call, and charges it.
//  - The transcript stays valid for the next question: a stopped tool call gets an answer saying it was stopped, and a
//    refused question is taken back out.

import { randomUUID } from "node:crypto";
import type { AiBackend, AiEffort, AiStop, AiToolResult, TranscriptEntry } from "./backend.ts";
import type { AiMeter } from "./meter.ts";
import { boundMicros } from "./pricing.ts";
import type { AiTools } from "./tools.ts";

/** What the page hears while a question is answered. */
export type AiEvent =
  | { type: "conversation"; id: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; input: unknown }
  | { type: "tool_done"; name: string; ok: boolean }
  /** The credits the question has used so far. */
  | { type: "used"; credits: number }
  /** turns: it took the most turns a question may; spend: the allowance or the pool ran out mid-answer; gone: the
   *  page went away. */
  | { type: "done"; stop: AiStop | "turns" | "spend" | "gone" };

/** A feature the assistant offers: its instructions, how hard it thinks, and its tools. */
export interface AiFeature {
  id: string;
  system: string;
  effort: AiEffort;
  maxTokens: number;
  /** The most model turns one question may take. */
  maxTurns: number;
}

/** Design review (the first feature): read-only. */
export const DESIGN_REVIEW: AiFeature = {
  id: "design-review",
  effort: "high",
  maxTokens: 32_000,
  maxTurns: 16,
  system: [
    "You are the design-review assistant in SharedCopper, a live, collaborative KiCad editor in the browser. An engineer asks you about the design they have open.",
    "",
    "You can read the design and check it with KiCad's own engine through your tools: board_summary and find_items list a board's footprints and items; get_item describes one; schematic_summary lists a project's symbols and their fields; run_drc and run_erc run KiCad's design rules and electrical rules checks; render_board shows you a side of the board.",
    "Ground what you say in what the tools return: run the checks rather than guessing, name parts by their references (R7, U3), and give positions in millimetres. When something can't be told from the design, say so.",
    "Look for what a careful reviewer would: DRC and ERC results and what they mean; missing or misplaced decoupling capacitors; floating inputs and missing pull-ups or pull-downs; footprints that don't match their parts; power and ground connections; unconnected items.",
    "You can't change the design. Suggest changes for the engineer to make, most important first.",
    "Write for an electronics engineer: plain, specific, brief. Use short paragraphs or lists; no preamble.",
  ].join("\n"),
};

/** The design a question is about: a project (its schematic, and its board if it has one) or a board alone. */
export interface AiSubject {
  /** The document the question was asked from (a board's id, or sch:<project>): its calls are filed under it. */
  doc: string;
  project: { id: string; name: string } | null;
  board: { id: string; name: string } | null;
}

interface Conversation {
  id: string;
  userId: string;
  doc: string;
  feature: string;
  transcript: TranscriptEntry[];
  at: number;
}

export interface AssistantOptions {
  backend: AiBackend;
  meter: AiMeter;
  /** How long a conversation is kept after its last question (ms). */
  keepMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

/** Why a question can't be asked now. */
export class AiBusyError extends Error {
  readonly status = 409;
}

export class Assistant {
  private readonly opts: AssistantOptions;
  private readonly conversations = new Map<string, Conversation>();
  /** Users with a question being answered. */
  private readonly asking = new Set<string>();
  private readonly now: () => number;
  private readonly log: (msg: string) => void;

  constructor(opts: AssistantOptions) {
    this.opts = opts;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? console.error;
  }

  get model() {
    return this.opts.backend.model;
  }

  /**
   * Answer @a question from user @a userId (charged to org @a orgId) about @a subject with @a feature, telling @a emit
   * as it goes. Continues conversation @a conversationId if it's theirs and still kept (a new one otherwise).
   * Throws QuotaError or AiPausedError before the first turn when the user can't spend (later turns end the answer
   * with done "spend" instead, after the text so far), AiBusyError while they have another question going.
   */
  async ask(o: {
    userId: string;
    orgId: string;
    subject: AiSubject;
    feature: AiFeature;
    question: string;
    conversationId?: string | null;
    /** The provider with the user's own API key (keys.ts): its calls take no credits. Null: ours. */
    own?: AiBackend | null;
    tools: () => Promise<AiTools>;
    emit: (e: AiEvent) => void;
    /** Whether the page asking is still there (checked between turns). */
    listening: () => boolean;
  }): Promise<void> {
    if (this.asking.has(o.userId)) throw new AiBusyError("Claude is still answering another question of yours. Wait for it to finish.");
    this.asking.add(o.userId);
    try {
      await this.run(o);
    } finally {
      this.asking.delete(o.userId);
    }
  }

  private async run(o: Parameters<Assistant["ask"]>[0]) {
    this.sweep();
    const backend = o.own ?? this.opts.backend;
    const kept = o.conversationId ? this.conversations.get(o.conversationId) : undefined;
    const fresh = !kept || kept.userId !== o.userId || kept.doc !== o.subject.doc || kept.feature !== o.feature.id;
    const c: Conversation = fresh ? { id: randomUUID(), userId: o.userId, doc: o.subject.doc, feature: o.feature.id, transcript: [], at: this.now() } : kept;
    if (fresh) this.conversations.set(c.id, c);
    c.at = this.now();
    o.emit({ type: "conversation", id: c.id });

    const asked = c.transcript.length;
    // (the first question names the design: also when an earlier first question was taken back)
    c.transcript.push(backend.userText(asked === 0 ? `${describe(o.subject)}\n\n${o.question}` : o.question));
    const tools = await o.tools();
    try {
      let credits = 0;
      for (let turn = 0; ; turn++) {
        if (turn >= o.feature.maxTurns) return o.emit({ type: "done", stop: "turns" });
        if (!o.listening()) return o.emit({ type: "done", stop: "gone" });
        const request = { system: o.feature.system, tools: tools.specs, transcript: c.transcript };
        const bound = boundMicros(backend.model, backend.boundInputTokens(request), o.feature.maxTokens, this.log);
        let hold;
        try {
          hold = o.own ? this.opts.meter.ownKey() : await this.opts.meter.admit(o.orgId, bound);
        } catch (e) {
          // The first turn: nothing was said, so the question is taken back and the refusal is the answer
          if (turn === 0) {
            c.transcript.length = asked;
            throw e;
          }
          this.log(`ai: stopped ${o.userId}'s answer after ${turn} turns: ${(e as Error).message}`);
          return o.emit({ type: "done", stop: "spend" });
        }
        // (it may have waited for other people's calls)
        if (!o.listening()) {
          hold.release();
          return o.emit({ type: "done", stop: "gone" });
        }
        let t;
        try {
          t = await backend.turn({ ...request, maxTokens: o.feature.maxTokens, effort: o.feature.effort, user: o.userId, onText: (text) => o.emit({ type: "text", text }) });
        } catch (e) {
          hold.release();
          if (turn === 0) c.transcript.length = asked;
          throw e;
        }
        credits += await hold.charge({
          userId: o.userId,
          orgId: o.orgId,
          doc: o.subject.doc,
          feature: o.feature.id,
          conversation: c.id,
          model: backend.model,
          attempts: t.attempts,
          providerId: t.providerId,
        });
        o.emit({ type: "used", credits });
        if (t.stop === "refusal") {
          // A refusal's turn isn't kept (nor the question, if nothing else was said): the next question goes on from
          // the last good answer
          if (turn === 0) c.transcript.length = asked;
          return o.emit({ type: "done", stop: "refusal" });
        }
        c.transcript.push(t.entry);
        if (t.stop !== "tool_use" || !t.toolCalls.length) {
          // A turn cut off with tool calls in it never runs them (their input may be cut off too)
          if (t.toolCalls.length) c.transcript.push(backend.toolResults(t.toolCalls.map((call) => stopped(call.id, "the answer ran out of room before this ran"))));
          return o.emit({ type: "done", stop: t.stop });
        }
        const results: AiToolResult[] = [];
        for (const call of t.toolCalls) {
          o.emit({ type: "tool", name: call.name, input: call.input });
          let r: AiToolResult;
          try {
            r = await tools.call(call.id, call.name, call.input);
          } catch (e) {
            this.log(`ai: tool ${call.name} failed: ${(e as Error).stack ?? e}`);
            r = stopped(call.id, `the tool failed: ${(e as Error).message}`);
          }
          results.push(r);
          o.emit({ type: "tool_done", name: call.name, ok: !r.isError });
        }
        c.transcript.push(backend.toolResults(results));
      }
    } finally {
      await tools.close();
    }
  }

  /** Forget conversations not asked in for a while. */
  private sweep() {
    const keep = this.opts.keepMs ?? 2 * 60 * 60_000;
    const now = this.now();
    for (const [id, c] of this.conversations) if (now - c.at > keep) this.conversations.delete(id);
  }
}

/** A tool call's answer when it didn't run. */
const stopped = (id: string, why: string): AiToolResult => ({ id, isError: true, content: [{ type: "text", text: why }] });

/** What the design is, as the first message says it (the tools' ids for it). */
function describe(s: AiSubject): string {
  const lines = ["The design I have open:"];
  if (s.project) lines.push(`- project "${s.project.name}" (project id ${s.project.id}: its schematic)`);
  if (s.board) lines.push(`- board "${s.board.name}" (board id ${s.board.id})`);
  return lines.join("\n");
}
