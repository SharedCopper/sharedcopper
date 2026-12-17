// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The MCAD exchange over HTTP (plans/mcad-sync.md; exchange.ts), under /api/boards/<id>/mcad.
//
// The board's pages (the MCAD panel, docs/design/mcad-panel.md):
//
//   GET    /mcad                              the board's MCAD peers (McadPeerInfo[])
//   POST   /mcad                              JSON {name, format?: "idx-4.5" | "idx-3.0", link?: "api" | "file", by?}:
//                                             link a peer -> the peer, and for an "api" peer its link code
//                                             (`token`), returned only here
//   GET    /mcad/status                       each peer against the board now (McadPeerStatus[])
//   GET    /mcad/<peer>
//   PATCH  /mcad/<peer>                       JSON {name?, autoApply?}: rename it; whether its changes to what it
//                                             made itself (copper, keepouts) go in at once (exchange.ts)
//   DELETE /mcad/<peer>
//   GET    /mcad/<peer>/messages              every message both ways (rows, summaries)
//   GET    /mcad/<peer>/messages/<n>          one message, as the format writes it
//   GET    /mcad/<peer>/review                its waiting proposals, merged and checked against the board now
//   POST   /mcad/<peer>/review/plan           JSON {accept: [keys], proposals: [n]}: what accepting them does (a
//                                             History plan: its result board is .../history/plans/<id>/board)
//   POST   /mcad/<peer>/review/answer         JSON {accept: [keys], proposals: [n], by, gid?}: apply the accepted
//                                             changes as one group (named gid), answer the rest no -> {seq,
//                                             accepted, rejected, proposals}; 409 when the proposals changed
//   POST   /mcad/<peer>/upload                a file peer's file from the page (the format's message): its answer
//                                             to our proposal, or its proposal
//   POST   /mcad/<peer>/proposals/<n>/answer  JSON {accept: [change ids], by}: one proposal (exchange.answer)
//
// The peer's own calls; a peer linked with a link code ("api") must send it, `Authorization: Bearer <code>`:
//
//   POST   /mcad/<peer>/baseline?by=          the whole board for the peer (it takes it as its model)
//   POST   /mcad/<peer>/pull?by=              the board's changes since the peer's model, as a proposal (204: none)
//   POST   /mcad/<peer>/answer                the peer's answer to our newest proposal (body: the format's message)
//   POST   /mcad/<peer>/proposals             the peer's proposal (body: the format's message) -> {n, summary,
//                                             applied?: {seq, accepted, rejected} when it went in at once}; the
//                                             peer fetches our answer with GET /messages/<n>
//   GET    /mcad/<peer>/messages[/<n>]        as above, with its link code instead of an account
//   GET    /mcad/<peer>/events                live sync: server-sent events `hello` {seq, model, waiting}, `board`
//                                             {seq} (at most one a second), `answer` {n, accepted, rejected},
//                                             `unlinked` {}; a `: ping` comment every 20 s
//   GET    /mcad/<peer>/report                whether this server takes the peer's problem reports: {upstream}
//   POST   /mcad/<peer>/report                a problem report its user chose to send (feedback.ts peerReport)
//
// A file peer ("file", no link code) has no program of its own: people download its baseline and changes and
// upload its files on the board's page, so its calls come from the page.
//
// Access is main.ts's: the board's repo (reading needs read, the rest write), except an "api" peer's own calls,
// which its link code authorizes instead of an account (mcadPeerCall). Signed in, the account is the author
// (`by` is for servers without accounts and for the peers' own calls).

import type { IncomingMessage, ServerResponse } from "node:http";
import { McadError, type McadExchange } from "./exchange.ts";

/** At most this much of a peer's message (a baseline with all copper can be large). */
const MAX_MESSAGE_BYTES = 64 << 20;
/** The longest peer name. */
const MAX_NAME = 100;
/** An event stream's keep-alive comment, this often (ms): Cloudflare and proxies drop streams idle ~100 s. */
const PING_MS = 20_000;

type Json = (res: ServerResponse, status: number, body: unknown) => void;

/** Who a peer's problem report is from, as the server knows it. */
export interface ReportingPeer {
  id: string;
  name: string;
  board: string;
  /** Who linked it, by name. */
  linkedBy: string | null;
}
/** Answers GET and POST /mcad/<peer>/report (feedback.ts peerReport), the link code already checked. */
export type PeerReport = (peer: ReportingPeer, req: IncomingMessage, res: ServerResponse) => Promise<void>;

async function readText(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_MESSAGE_BYTES) throw new McadError(413, `message larger than ${MAX_MESSAGE_BYTES >> 20} MB`);
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readObject(req: IncomingMessage): Promise<Record<string, unknown>> {
  const text = await readText(req);
  try {
    const v = JSON.parse(text || "{}") as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not an object");
    return v as Record<string, unknown>;
  } catch (e) {
    throw new McadError(400, `bad JSON body: ${(e as Error).message ?? e}`);
  }
}

function message(res: ServerResponse, n: number, seq: number | null, mime: string, text: string) {
  res.writeHead(200, {
    "Content-Type": `${mime}; charset=utf-8`,
    "Cache-Control": "no-store",
    "X-SharedCopper-Message": String(n),
    ...(seq === null ? {} : { "X-SharedCopper-Seq": String(seq) }),
  });
  res.end(text);
}

/** A peer's name: trimmed, one line, not empty. */
function nameOf(v: unknown) {
  const name = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  if (!name) throw new McadError(400, "name the peer");
  if (name.length > MAX_NAME) throw new McadError(400, `a peer's name has at most ${MAX_NAME} characters`);
  return name;
}

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : null);
const numbers = (v: unknown) => (Array.isArray(v) && v.every((x) => Number.isInteger(x)) ? (v as number[]) : null);

/** The link code an "api" peer sends (Authorization: Bearer <code>). */
function bearer(req: IncomingMessage) {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? "");
  return m ? m[1] : null;
}

/** Whether @a method on @a rest (the path after `mcad`) is one of the calls an "api" peer makes itself. */
function peerCallPath(method: string | undefined, rest: string[]) {
  if (method === "POST") return rest.length === 2 && ["baseline", "pull", "answer", "proposals", "report"].includes(rest[1]);
  return method === "GET" && ((rest[1] === "messages" && rest.length <= 3) || ((rest[1] === "events" || rest[1] === "report") && rest.length === 2));
}

/** A link code @a req carries for a peer that no longer exists (a Bearer that isn't an account's API key, scp_). */
function goneLink(exchange: McadExchange, req: IncomingMessage, board: string, rest: string[]) {
  const code = bearer(req);
  return !!code && !code.startsWith("scp_") && peerCallPath(req.method, rest) && exchange.isGone(board, rest[0] ?? "");
}

/**
 * Whether @a req, for @a rest (the path after `mcad`) of @a board, is an "api" peer's own call, which its link code
 * authorizes instead of an account: baseline, pull, answer, its proposals and problem reports (POST; the code is
 * checked in mcadApi, so a missing or wrong one is 401 or 403), and reading its messages (GET, which is how it fetches
 * the board's answers), events and what a report may offer, when it sends its code. A GET without the peer's code is the page's, under the board's
 * access. A link code for a peer that was unlinked is the peer's call too, answered 410 (mcadApi).
 */
export function mcadPeerCall(exchange: McadExchange, req: IncomingMessage, board: string, rest: string[]) {
  const peer = rest[0] ?? "";
  if (!peerCallPath(req.method, rest)) return false;
  if (goneLink(exchange, req, board, rest)) return true;
  if (req.method === "POST") return exchange.hasLinkCode(board, peer);
  return exchange.isLinkCode(board, peer, bearer(req));
}

/**
 * GET /mcad/<peer>/events: the peer's live events as server-sent events (`hello` first, then McadPeerEvent's, each
 * named by its `event`), with a comment every PING_MS so proxies keep the stream open. Ends on `unlinked`.
 */
async function events(exchange: McadExchange, req: IncomingMessage, res: ServerResponse, board: string, peer: string) {
  const hello = await exchange.hello(board, peer);
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Accel-Buffering": "no",
    Connection: "keep-alive",
  });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send("hello", hello);
  const ping = setInterval(() => res.write(": ping\n\n"), PING_MS);
  const stop = exchange.listen(board, peer, (e) => {
    const { event, ...data } = e;
    send(event, data);
    if (event === "unlinked") end();
  });
  function end() {
    clearInterval(ping);
    stop();
    res.end();
  }
  req.on("close", end);
  res.on("error", end);
}

/** /api/boards/<board>/mcad/...: @a rest is the path after `mcad`; @a account, the signed-in author (null: none). */
export async function mcadApi(exchange: McadExchange, json: Json, req: IncomingMessage, res: ServerResponse, board: string, rest: string[], query: URLSearchParams, account: string | null = null, report: PeerReport | null = null) {
  try {
    const method = req.method ?? "GET";
    const by = account ?? query.get("by") ?? "MCAD";
    const author = (b: Record<string, unknown>) => account ?? (typeof b.by === "string" && b.by.trim() ? b.by.trim() : by);
    if (rest.length === 0) {
      if (method === "GET") return json(res, 200, exchange.peers(board));
      if (method === "POST") {
        const b = await readObject(req);
        const format = typeof b.format === "string" ? b.format : "idx-4.5";
        const link = b.link === "api" || b.link === "file" ? b.link : undefined;
        if (b.link !== undefined && !link) throw new McadError(400, 'link is "api" or "file"');
        return json(res, 201, exchange.addPeer(board, nameOf(b.name), format, account ?? (typeof b.by === "string" ? b.by : null), link));
      }
      return json(res, 405, { error: "method not allowed" });
    }
    if (rest[0] === "status" && rest.length === 1) {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      return json(res, 200, await exchange.status(board));
    }
    const peer = rest[0];
    const what = rest[1] ?? "";
    if (goneLink(exchange, req, board, rest)) throw new McadError(410, "this link was removed on SharedCopper: link the board again");
    if (what === "") {
      if (method === "GET") return json(res, 200, exchange.peerInfo(board, peer));
      if (method === "PATCH") {
        const b = await readObject(req);
        if (b.autoApply !== undefined && typeof b.autoApply !== "boolean") throw new McadError(400, "autoApply is true or false");
        if (b.name === undefined && b.autoApply === undefined) throw new McadError(400, "expected {name?, autoApply?}");
        return json(res, 200, exchange.setPeer(board, peer, { ...(b.name !== undefined ? { name: nameOf(b.name) } : {}), ...(b.autoApply !== undefined ? { autoApply: b.autoApply as boolean } : {}) }));
      }
      if (method === "DELETE") {
        exchange.removePeer(board, peer);
        return json(res, 200, { ok: true });
      }
      return json(res, 405, { error: "method not allowed" });
    }
    if (what === "events" && rest.length === 2 && method === "GET") return await events(exchange, req, res, board, peer);
    if (what === "messages" && method === "GET") {
      if (rest.length === 2) return json(res, 200, exchange.messages(board, peer));
      const n = Number(rest[2]);
      if (!Number.isInteger(n)) throw new McadError(404, "no such message");
      const m = await exchange.messageText(board, peer, n);
      return message(res, m.row.n, m.row.seq, m.mime, m.text);
    }
    if (what === "review") {
      if (rest.length === 2 && method === "GET") return json(res, 200, await exchange.review(board, peer));
      if (rest.length === 3 && method === "POST" && (rest[2] === "plan" || rest[2] === "answer")) {
        const b = await readObject(req);
        const accept = strings(b.accept);
        const proposals = numbers(b.proposals);
        if (!accept || !proposals) throw new McadError(400, "expected {accept: [change keys], proposals: [message numbers]}");
        if (rest[2] === "plan") return json(res, 200, await exchange.plan(board, peer, accept, proposals));
        const gid = b.gid === undefined ? undefined : typeof b.gid === "string" ? b.gid : null;
        if (gid === null) throw new McadError(400, "gid is a string");
        return json(res, 200, await exchange.answerReview(board, peer, accept, proposals, author(b), gid));
      }
      return json(res, 405, { error: "method not allowed" });
    }
    if (what === "report" && rest.length === 2 && (method === "GET" || method === "POST")) {
      const p = exchange.authorize(board, peer, bearer(req));
      // A file peer has no program to report from: its people use the Feedback button
      if (!p.tokenHash || !report) return json(res, 404, { error: "this server doesn't take problem reports from MCAD tools" });
      return await report({ id: p.id, name: p.name, board, linkedBy: p.createdBy }, req, res);
    }
    if (method !== "POST") return json(res, 405, { error: "method not allowed" });
    if (what === "upload") {
      if (exchange.peer(board, peer).tokenHash) throw new McadError(409, "this MCAD tool sends its own files: upload is for file peers");
      return json(res, 200, await exchange.receive(board, peer, await readText(req)));
    }
    if (what === "proposals" && rest.length === 4 && rest[3] === "answer") {
      const n = Number(rest[2]);
      const b = await readObject(req);
      const accept = strings(b.accept);
      if (!Number.isInteger(n) || !accept) throw new McadError(400, "expected {accept: [change ids], by}");
      const r = await exchange.answer(board, peer, n, accept, author(b));
      return json(res, 200, { n: r.n, seq: r.seq, accepted: r.accepted });
    }
    // The peer's own calls
    exchange.authorize(board, peer, bearer(req));
    if (what === "baseline") {
      const r = await exchange.baseline(board, peer, by);
      return message(res, r.n, r.seq, r.mime, r.text);
    }
    if (what === "pull") {
      const r = await exchange.pull(board, peer, by, query.get("again") === "1");
      if (!r) {
        res.writeHead(204, { "Cache-Control": "no-store" });
        return res.end();
      }
      return message(res, r.n, r.seq, r.mime, r.text);
    }
    if (what === "answer") return json(res, 200, await exchange.peerAnswer(board, peer, await readText(req)));
    if (what === "proposals" && rest.length === 2) return json(res, 201, await exchange.propose(board, peer, await readText(req)));
    return json(res, 404, { error: "unknown endpoint" });
  } catch (e) {
    if (e instanceof McadError) return json(res, e.status, { error: e.message });
    throw e;
  }
}
