// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The assistant's routes (plans/ai-allowance.md):
//
//   GET  /api/ai?doc=<id>   whether the assistant is on here and for this viewer and document, and their allowance
//                           (AiStatus)
//   POST /api/ai/chat       { doc, question, conversation? }: the answer as server-sent events (AiEvent's, each named
//                           by its type; an `error` event when it can't be answered, with the quota or pause named)
//   GET /api/ai/key         the viewer's own API key, if the assistant is on here (AiKeyStatus: never the key itself)
//   PUT /api/ai/key         {key}: check it with the provider and save it (keys.ts) -> AiKeyStatus
//   DELETE /api/ai/key      forget it -> AiKeyStatus
//
// Agents ask through the MCP tool ask_assistant (mcp.ts), which is askForAgent() here: the same checks, the same
// charges, and only the answer back. The key's routes are for a person in the browser: no token or app can change it.
//
// Signed in only (a session or an API token), and only on a document the viewer can read. A user's AI use is charged
// to their personal org, whichever org's design it's about, or made with their own API key if they saved one. A browser page on another site can't ask (Origin).

import type { IncomingMessage, ServerResponse } from "node:http";
import type { AiKeyStatus, AiStatus, AiStreamEvents } from "../../../app/src/collab/protocol.ts";
import type { Viewer } from "../access.ts";
import type { AccountsDb } from "../accounts-db.ts";
import { bad, json, readJson } from "../http.ts";
import { QuotaError } from "../quotas.ts";
import { AiBusyError, type AiEvent, type AiSubject, type Assistant } from "./agent.ts";
import { AiProviderError } from "./backend.ts";
import { AiKeyError, type AiKeys } from "./keys.ts";
import { AiPausedError, type AiMeter } from "./meter.ts";
import type { AiFeatures } from "./prompts.ts";
import type { AiTools } from "./tools.ts";

export interface AiHttp {
  /** Null: AI is off here. */
  assistant: Assistant | null;
  meter: AiMeter | null;
  /** Users' own API keys (null: AI is off here). */
  keys: AiKeys | null;
  features: AiFeatures;
  /** Where the server's terms cover credits (terms.ts creditTerms), or null. */
  creditTerms: string | null;
  accounts: AccountsDb;
  viewer(req: IncomingMessage): Promise<Viewer | null>;
  docLevel(viewer: Viewer | null, docId: string): Promise<"read" | "write" | null>;
  /** Whether the org document @a docId belongs to lets the assistant be used on its designs (its owners' switch). */
  orgAllows(docId: string): Promise<boolean>;
  /** The design document @a docId is part of, or null. */
  subject(docId: string): AiSubject | null;
  /** Design review's tools for @a viewer, answering as @a req's host (tools.ts assistantTools with REVIEW_TOOLS). */
  tools(req: IncomingMessage, viewer: Viewer): Promise<AiTools>;
}

/** The longest question (characters). */
const MAX_QUESTION = 8000;

/** Whether @a req came from a page on another site (an API client sends no Origin). */
function crossSite(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  return !!origin && origin !== "null" && new URL(origin).host.toLowerCase() !== String(req.headers.host).toLowerCase();
}

/** /api/ai and /api/ai/chat: true when it answered. */
export async function aiRoute(d: AiHttp, req: IncomingMessage, res: ServerResponse, parts: string[], query: URLSearchParams): Promise<boolean> {
  if (parts[0] !== "api" || parts[1] !== "ai") return false;
  if (parts.length === 2 && req.method === "GET") {
    json(res, 200, await status(d, req, query.get("doc") ?? ""));
    return true;
  }
  if (parts.length === 3 && parts[2] === "chat" && req.method === "POST") {
    await chat(d, req, res);
    return true;
  }
  if (parts.length === 3 && parts[2] === "key" && ["GET", "PUT", "DELETE"].includes(req.method ?? "")) {
    json(res, 200, await key(d, req));
    return true;
  }
  throw bad(404, "no such AI route (GET /api/ai?doc=<id>, POST /api/ai/chat, GET, PUT or DELETE /api/ai/key)");
}

async function status(d: AiHttp, req: IncomingMessage, doc: string): Promise<AiStatus> {
  if (!d.assistant || !d.meter || !d.keys) return { on: false, why: "off" };
  const viewer = await d.viewer(req);
  if (!viewer) return { on: false, why: "signed-out" };
  if (!doc || !(await d.docLevel(viewer, doc)) || !d.subject(doc)) return { on: false, why: "no-doc" };
  if (!(await d.orgAllows(doc))) return { on: false, why: "org-off" };
  const org = await d.accounts.personalOrg(viewer.userId);
  if (!org) return { on: false, why: "no-org" };
  const s = await d.meter.standing(org.id);
  return {
    on: true,
    model: d.assistant.model,
    org: org.slug,
    usedCredits: s.used,
    limitCredits: s.limit,
    resets: s.resets,
    paused: s.paused,
    creditTerms: d.creditTerms,
    ownKey: (await d.keys.info(viewer.userId)) !== null,
  };
}

async function key(d: AiHttp, req: IncomingMessage): Promise<AiKeyStatus> {
  if (crossSite(req)) throw bad(403, "cross-site request");
  const viewer = await d.viewer(req);
  if (!viewer) throw bad(401, "sign in to see your API key for the assistant");
  if (viewer.via !== "session") throw bad(403, "only a person signed in through the browser can see or change this");
  if (!d.keys) {
    if (req.method === "GET") return { on: false };
    throw bad(404, "the AI assistant is off on this server");
  }
  if (req.method === "PUT") {
    const body = await readJson(req, 4);
    return { on: true, key: await d.keys.set(viewer.userId, typeof body.key === "string" ? body.key : "") };
  }
  if (req.method === "DELETE") await d.keys.remove(viewer.userId);
  return { on: true, key: await d.keys.info(viewer.userId) };
}

/** A question that may be asked: who's charged, and what it's about. */
interface Question {
  viewer: Viewer;
  org: { id: string; slug: string };
  subject: AiSubject;
  question: string;
  conversation: string | null;
}

/** The question @a viewer asks about document @a doc, checked; throws (http.ts bad) when it can't be asked. */
async function admit(d: AiHttp, viewer: Viewer, doc: string, asked: string, conversation: string | null): Promise<Question> {
  if (!d.assistant) throw bad(404, "the AI assistant is off on this server");
  const question = asked.trim();
  if (!question) throw bad(400, "ask a question");
  if (question.length > MAX_QUESTION) throw bad(400, `a question is at most ${MAX_QUESTION} characters`);
  const subject = d.subject(doc);
  if (!subject || !(await d.docLevel(viewer, doc))) throw bad(404, "no such document");
  if (!(await d.orgAllows(doc))) throw bad(403, "the assistant is turned off for this organization's designs");
  const org = await d.accounts.personalOrg(viewer.userId);
  if (!org) throw bad(403, "your account has no personal organization to charge the assistant to");
  return { viewer, org, subject, question, conversation };
}

/** Answer @a q, telling @a emit as it goes: whether it was asked with the user's own API key, and why it couldn't be
 *  answered, or null. */
async function answer(d: AiHttp, req: IncomingMessage, q: Question, emit: (e: AiEvent) => void, listening: () => boolean): Promise<{ own: boolean; error: AiStreamEvents["error"] | null }> {
  let own = false;
  try {
    const backend = await d.keys!.backend(q.viewer.userId);
    own = backend !== null;
    await d.assistant!.ask({
      userId: q.viewer.userId,
      orgId: q.org.id,
      subject: q.subject,
      feature: d.features.designReview,
      question: q.question,
      conversationId: q.conversation,
      own: backend,
      tools: () => d.tools(req, q.viewer),
      emit,
      listening,
    });
    return { own, error: null };
  } catch (e) {
    return { own, error: errorEvent(e, q.org.slug, own) };
  }
}

/** What an agent gets for a question (ask_assistant). */
export type AgentAnswer =
  | { answer: string; stop: AiStreamEvents["done"]["stop"]; conversation: string; credits: number; paidWith: "credits" | "own API key" }
  | { error: string };

/** Ask for an agent of @a viewer's: the answer whole, or why there's none (with what was said before it failed). @a step
 *  hears each tool the assistant runs; @a signal aborted: the agent is gone, so it stops after the call it's in. */
export async function askForAgent(
  d: AiHttp,
  req: IncomingMessage,
  viewer: Viewer,
  o: { doc: string; question: string; conversation: string | null; signal: AbortSignal; step: (tool: string) => void },
): Promise<AgentAnswer> {
  let q: Question;
  try {
    q = await admit(d, viewer, o.doc, o.question, o.conversation);
  } catch (e) {
    if ((e as { status?: number }).status) return { error: (e as Error).message };
    throw e;
  }
  let text = "";
  let conversation = "";
  let credits = 0;
  let stop: AiStreamEvents["done"]["stop"] = "other";
  const hear = (e: AiEvent) => {
    if (e.type === "text") text += e.text;
    else if (e.type === "conversation") conversation = e.id;
    else if (e.type === "used") credits = e.credits;
    else if (e.type === "done") stop = e.stop;
    else if (e.type === "tool") {
      // (a paragraph break between what it said before a tool and after)
      if (text && !text.endsWith("\n\n")) text += "\n\n";
      o.step(e.name);
    }
  };
  const { own, error } = await answer(d, req, q, hear, () => !o.signal.aborted);
  text = text.trim();
  if (error) return { error: text ? `${error.message}\n\nBefore that, the assistant said:\n\n${text}` : error.message };
  return { answer: text, stop, conversation, credits, paidWith: own ? "own API key" : "credits" };
}

async function chat(d: AiHttp, req: IncomingMessage, res: ServerResponse) {
  if (crossSite(req)) throw bad(403, "cross-site request");
  if (!d.assistant) throw bad(404, "the AI assistant is off on this server");
  const viewer = await d.viewer(req);
  if (!viewer) throw bad(401, "sign in to ask the assistant");
  const body = await readJson(req, 64);
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const q = await admit(d, viewer, str(body.doc), str(body.question), str(body.conversation) || null);

  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no", Connection: "keep-alive" });
  let open = true;
  req.on("close", () => (open = false));
  res.on("close", () => (open = false));
  const send = (event: string, data: unknown) => {
    if (open) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const ping = setInterval(() => open && res.write(": ping\n\n"), 15_000);
  try {
    const { error } = await answer(d, req, q, ({ type, ...data }) => send(type, data), () => open);
    if (error) send("error", error);
  } finally {
    clearInterval(ping);
    if (open) res.end();
  }
}

/** What the user is told when a question can't be answered; @a own: it was asked with their own API key. */
function errorEvent(e: unknown, slug: string, own: boolean): AiStreamEvents["error"] {
  if (e instanceof AiKeyError) return { kind: "key", message: e.message };
  if (e instanceof QuotaError) return { kind: "allowance", message: e.message };
  if (e instanceof AiPausedError) {
    return { kind: "paused", message: e.message, resets: e.resets };
  }
  if (e instanceof AiBusyError) return { kind: "busy", message: e.message };
  if (e instanceof AiProviderError && own) {
    console.error(`ai: with a user's own key: ${e.kind}: ${e.message}`);
    if (e.kind === "credit") return { kind: "key", message: "Your Anthropic credit balance is too low. Add funds in the Claude Console, or remove your key to use your monthly credits here." };
    if (e.kind === "busy") return { kind: "busy", message: "Claude is busy, or your Anthropic account reached its rate limit. Try again in a minute." };
    if (e.kind === "config") return { kind: "key", message: "Anthropic rejected a request made with your API key. Check in the Claude Console that the key is still active and can use this model." };
    return { kind: "failed", message: "Claude couldn't answer because Anthropic returned an error. Try again in a minute." };
  }
  if (e instanceof AiProviderError) {
    console.error(`ai: ${e.kind}: ${e.message}`);
    if (e.kind === "credit") {
      console.error("ai: the provider says our credit is used up: AI answers fail until it's topped up or renews (plans/ai-allowance.md, Findings)");
      return { kind: "paused", message: "The assistant is paused for everyone: this server reached its AI provider's limit." };
    }
    if (e.kind === "busy") return { kind: "busy", message: "Claude is busy right now. Try again in a minute." };
    return { kind: "failed", message: "Claude couldn't answer: this server's setup has a problem. Server admins can find details in the server log." };
  }
  console.error(`ai: answering for ${slug} failed:`, e);
  return { kind: "failed", message: `Claude couldn't answer: ${(e as Error).message ?? e}` };
}
