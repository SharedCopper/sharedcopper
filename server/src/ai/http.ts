// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The assistant's routes (plans/ai-allowance.md):
//
//   GET  /api/ai?doc=<id>   whether the assistant is on here and for this viewer and document, and their allowance
//                           (AiStatus)
//   POST /api/ai/chat       { doc, question, conversation? }: the answer as server-sent events (AiEvent's, each named
//                           by its type; an `error` event when it can't be answered, with the quota or pause named)
//
// Signed in only (a session or an API token), and only on a document the viewer can read. A user's AI use is charged
// to their personal org, whichever org's design it's about. A browser page on another site can't ask (Origin).

import type { IncomingMessage, ServerResponse } from "node:http";
import type { AiStatus } from "../../../app/src/collab/protocol.ts";
import type { Viewer } from "../access.ts";
import type { AccountsDb } from "../accounts-db.ts";
import { bad, json, readJson } from "../http.ts";
import { QuotaError } from "../quotas.ts";
import { AiBusyError, DESIGN_REVIEW, type AiEvent, type AiSubject, type Assistant } from "./agent.ts";
import { AiProviderError } from "./backend.ts";
import { AiPausedError, type AiMeter } from "./meter.ts";
import type { AiTools } from "./tools.ts";

export interface AiHttp {
  /** Null: AI is off here. */
  assistant: Assistant | null;
  meter: AiMeter | null;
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
  throw bad(404, "no such AI route (GET /api/ai?doc=<id>, POST /api/ai/chat)");
}

async function status(d: AiHttp, req: IncomingMessage, doc: string): Promise<AiStatus> {
  if (!d.assistant || !d.meter) return { on: false, why: "off" };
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
  };
}

async function chat(d: AiHttp, req: IncomingMessage, res: ServerResponse) {
  if (crossSite(req)) throw bad(403, "cross-site request");
  if (!d.assistant || !d.meter) throw bad(404, "the AI assistant is off on this server");
  const viewer = await d.viewer(req);
  if (!viewer) throw bad(401, "sign in to ask the assistant");
  const body = await readJson(req, 64);
  const doc = typeof body.doc === "string" ? body.doc : "";
  const question = typeof body.question === "string" ? body.question.trim() : "";
  const conversation = typeof body.conversation === "string" ? body.conversation : null;
  if (!question) throw bad(400, "ask a question");
  if (question.length > MAX_QUESTION) throw bad(400, `a question is at most ${MAX_QUESTION} characters`);
  const subject = d.subject(doc);
  if (!subject || !(await d.docLevel(viewer, doc))) throw bad(404, "no such document");
  if (!(await d.orgAllows(doc))) throw bad(403, "the assistant is turned off for this organization's designs");
  const org = await d.accounts.personalOrg(viewer.userId);
  if (!org) throw bad(403, "your account has no personal organization to charge the assistant to");

  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no", Connection: "keep-alive" });
  let open = true;
  req.on("close", () => (open = false));
  res.on("close", () => (open = false));
  const send = (event: string, data: unknown) => {
    if (open) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const ping = setInterval(() => open && res.write(": ping\n\n"), 15_000);
  try {
    await d.assistant.ask({
      userId: viewer.userId,
      orgId: org.id,
      subject,
      feature: DESIGN_REVIEW,
      question,
      conversationId: conversation,
      tools: () => d.tools(req, viewer),
      emit: (e: AiEvent) => {
        const { type, ...data } = e;
        send(type, data);
      },
      listening: () => open,
    });
  } catch (e) {
    send("error", errorEvent(e, org.slug));
  } finally {
    clearInterval(ping);
    if (open) res.end();
  }
}

/** What the page is told when a question can't be answered. */
function errorEvent(e: unknown, slug: string): { kind: string; message: string; resets?: number } {
  if (e instanceof QuotaError) return { kind: "allowance", message: e.message };
  if (e instanceof AiPausedError) {
    return { kind: "paused", message: e.message, resets: e.resets };
  }
  if (e instanceof AiBusyError) return { kind: "busy", message: e.message };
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
