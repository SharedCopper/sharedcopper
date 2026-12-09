// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The MCAD exchange over HTTP (plans/mcad-sync.md; exchange.ts), under /api/boards/<id>/mcad:
//
//   GET    /mcad                              the board's MCAD peers
//   POST   /mcad                              JSON {name, format?: "idx-4.5", by?}: link a peer -> the peer row
//   DELETE /mcad/<peer>
//   GET    /mcad/<peer>/messages              every message both ways (rows, summaries)
//   GET    /mcad/<peer>/messages/<n>          one message, as the format writes it
//   POST   /mcad/<peer>/baseline?by=          the whole board for the peer (it takes it as its model)
//   POST   /mcad/<peer>/pull?by=              the board's changes since the peer's model, as a proposal (204: none)
//   POST   /mcad/<peer>/answer                the peer's answer to our newest proposal (body: the format's message)
//   POST   /mcad/<peer>/proposals             the peer's proposal (body: the format's message) -> {n, summary}
//   POST   /mcad/<peer>/proposals/<n>/answer  JSON {accept: [change ids], by}: apply the accepted changes as one
//                                             group, answer the peer -> {n, seq, accepted}; the peer fetches the
//                                             answer with GET /messages/<n>
//
// Access is main.ts's (the board's repo: reading needs read, the rest write); signed in, the account is the author
// (`by` is for servers without accounts).

import type { IncomingMessage, ServerResponse } from "node:http";
import { McadError, type McadExchange } from "./exchange.ts";

/** At most this much of a peer's message (a baseline with all copper can be large). */
const MAX_MESSAGE_BYTES = 64 << 20;

type Json = (res: ServerResponse, status: number, body: unknown) => void;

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

/** /api/boards/<board>/mcad/...: @a rest is the path after `mcad`. */
export async function mcadApi(exchange: McadExchange, json: Json, req: IncomingMessage, res: ServerResponse, board: string, rest: string[], query: URLSearchParams, account: string | null = null) {
  try {
    const method = req.method ?? "GET";
    const by = account ?? query.get("by") ?? "MCAD";
    if (rest.length === 0) {
      if (method === "GET") return json(res, 200, exchange.peers(board));
      if (method === "POST") {
        const b = await readObject(req);
        if (typeof b.name !== "string" || !b.name.trim()) throw new McadError(400, "name the peer");
        const format = typeof b.format === "string" ? b.format : "idx-4.5";
        return json(res, 201, exchange.addPeer(board, b.name.trim(), format, account ?? (typeof b.by === "string" ? b.by : null)));
      }
      return json(res, 405, { error: "method not allowed" });
    }
    const peer = rest[0];
    const what = rest[1] ?? "";
    if (what === "" && method === "DELETE") {
      exchange.removePeer(board, peer);
      return json(res, 200, { ok: true });
    }
    if (what === "" && method === "GET") return json(res, 200, exchange.peer(board, peer));
    if (what === "messages" && method === "GET") {
      if (rest.length === 2) return json(res, 200, exchange.messages(board, peer));
      const n = Number(rest[2]);
      if (!Number.isInteger(n)) throw new McadError(404, "no such message");
      const m = await exchange.messageText(board, peer, n);
      return message(res, m.row.n, m.row.seq, m.mime, m.text);
    }
    if (method !== "POST") return json(res, 405, { error: "method not allowed" });
    if (what === "baseline") {
      const r = await exchange.baseline(board, peer, by);
      return message(res, r.n, r.seq, r.mime, r.text);
    }
    if (what === "pull") {
      const r = await exchange.pull(board, peer, by);
      if (!r) {
        res.writeHead(204, { "Cache-Control": "no-store" });
        return res.end();
      }
      return message(res, r.n, r.seq, r.mime, r.text);
    }
    if (what === "answer") return json(res, 200, await exchange.peerAnswer(board, peer, await readText(req)));
    if (what === "proposals" && rest.length === 2) return json(res, 201, await exchange.propose(board, peer, await readText(req)));
    if (what === "proposals" && rest.length === 4 && rest[3] === "answer") {
      const n = Number(rest[2]);
      const b = await readObject(req);
      const accept = Array.isArray(b.accept) ? b.accept.filter((x): x is string => typeof x === "string") : null;
      if (!Number.isInteger(n) || !accept) throw new McadError(400, "expected {accept: [change ids], by}");
      const r = await exchange.answer(board, peer, n, accept, account ?? (typeof b.by === "string" ? b.by : by));
      return json(res, 200, { n: r.n, seq: r.seq, accepted: r.accepted });
    }
    return json(res, 404, { error: "unknown endpoint" });
  } catch (e) {
    if (e instanceof McadError) return json(res, e.status, { error: e.message });
    throw e;
  }
}
