// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A stand-in for a SharedCopper server's MCAD peer API (server/src/mcad/api.ts), for the add-in's link test where
// the real server can't run (it needs the wasm core, built in Docker). Same paths, auth, headers and bodies, and the
// server's own IDX code (idx.ts, diff.ts); what it doesn't have is the core: the board is the test fixture, a
// peer's accepted changes are answered but not applied, and a person's "Apply" on the board page is automatic.
//
//   POST /api/boards/b1/mcad/p1/baseline?by=     Authorization: Bearer <code> (401 without, 403 wrong)
//   POST .../pull?by=[&again=1]                  the board's changes since the peer's model (204: none), without
//                                                what the peer refused while it stays as refused (again=1: with)
//   POST .../answer                              the peer's answer to our newest proposal
//   POST .../proposals                           the peer's proposal -> {n, summary, applied?}; only new copper and
//                                                keepouts (or ones the peer made): answered at once, all yes, with
//                                                `applied`; anything else: answered at once too, or, with
//                                                {review: "manual"}, when POST /__test/review says so
//   GET  .../messages[/<n>]                      the messages both ways, or one
//   GET  .../events                              live sync, as server/src/mcad/api.ts: `hello` {seq, model, waiting},
//                                                `board` {seq}, `answer` {n, accepted, rejected}, `unlinked` {};
//                                                `: ping` every `ping` ms (default 20 s)
//   POST /__test/ecad                            someone edits the board: U3 added, track t1 moved; with
//                                                {"step"}, one of ecadStep's edits (mates-test.ts)
//   POST /__test/review                          a person applies the peer's waiting proposals (review "manual")
//   POST /__test/drop                            the event streams' connections break (no unlinked)
//   POST /__test/unlink                          the peer is unlinked: `unlinked`, then its link code gets 410; with
//                                                {quiet: true} the streams just break (it wasn't listening)
//   GET  /__test/events                          {connects, open}: event stream connections so far, and now
//   GET  /__test/log                             what the server read (for the test's checks)

import { createServer, type Server, type ServerResponse } from "node:http";
import { diffObjects, objectsOf, type McadObject, type ObjectChange } from "../../../server/src/mcad/diff.ts";
import { formatOf, type Answer, type ExternalId, type ReadProposal } from "../../../server/src/mcad/format.ts";
import "../../../server/src/mcad/idx.ts";
import type { McadModel, Vertex } from "../../../server/src/mcad/model.ts";
import { ctxOf, modelA, modelB, n, v } from "./fixture.ts";

const BASE = "/api/boards/b1/mcad/p1";

interface Row {
  n: number;
  direction: "in" | "out";
  kind: string;
  status: string;
  answers: number | null;
  text: string;
  offer?: { changes: ObjectChange[]; ids: Record<string, ExternalId | null>; id: string };
}

/**
 * Someone edits the board (POST /__test/ecad {"step"}), for mates-test.ts; each step changes what an ME mates to:
 *   outline: the corner (100, 100) to (100, 98), the arc corner's radius 10 to 8, the square cutout 2 mm right
 *   move:    U1 to (32.5, 47.25) at 45°; U2 to (72, 55.5) at 120° on the bottom, with its hole h2
 *   hole:    hole h1 from (25, 45) to (26.5, 44)
 *   copper:  zone z1's corner (45, 95) to (48, 95), its hole 1 mm down
 */
export function ecadStep(model: McadModel, step: string) {
  const s = 8 * Math.SQRT1_2;
  if (step === "outline") {
    const o = model.board.outline[0];
    o.outer = [v(0, 100), v(100, 98), v(100, 28), v(92, 20, 92 + s, 28 - s), v(0, 20)];
    o.holes[0] = o.holes[0].map(([x, y, ...r]) => [x + n(2), y, ...r] as Vertex);
  } else if (step === "move") {
    const b = modelB();
    model.components[0] = b.components[0];
    model.components[1] = b.components[1];
    const h2 = model.holes.find((h) => h.kiid === "h2")!;
    h2.x = n(82);
    h2.y = n(75.5);
  } else if (step === "hole") {
    const h1 = model.holes.find((h) => h.kiid === "h1")!;
    h1.x = n(26.5);
    h1.y = n(44);
  } else if (step === "copper") {
    const z = model.copper.find((c) => c.kiid === "z1");
    if (z?.class !== "ZONE") throw new Error("no zone z1");
    z.outline.outer[1] = v(48, 95);
    z.outline.holes[0] = z.outline.holes[0].map(([x, y]) => [x, y + n(1)] as Vertex);
  } else throw new Error(`unknown step ${step}`);
}

export interface MockOptions {
  /** "auto" (default): a peer's proposal is answered at once, all yes; "manual": its changes to anything the peer
   *  didn't make wait for POST /__test/review. */
  review?: "auto" | "manual";
  /** The event stream's ping comment, this often (ms). */
  ping?: number;
}

export function start(port: number, code: string, options: MockOptions = {}): Promise<{ server: Server; url: string }> {
  const f = formatOf("idx-4.5");
  let model: McadModel = modelA();
  let acked: Map<string, McadObject> | null = null;
  const ids = new Map<string, ExternalId>();
  const rows: Row[] = [];
  const log: Record<string, unknown>[] = [];
  const keyOf = (o: McadObject) => (o.kind === "board" ? "board" : `${o.kind}:${o.key}`);
  const store = (r: Omit<Row, "n">) => {
    const row = { ...r, n: rows.length + 1 };
    rows.push(row);
    return row.n;
  };
  const ctx = (idsIn = ids) => ({ ...ctxOf(idsIn, model), at: Date.now() });

  // Live sync: the board's seq (each change), the peer's model's seq, the open event streams
  let seq = 1;
  let modelSeq: number | null = null;
  let pulledSeq = 0;
  let unlinked = false;
  // What the peer refused, as it was then (exchange.ts: left out of pulls while the board's object stays so)
  const refused = new Map<string, string>();
  let connects = 0;
  const streams = new Set<ServerResponse>();
  const emit = (event: string, data: unknown) => {
    for (const s of streams) s.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const boardChanged = () => emit("board", { seq: ++seq });
  // The peer's waiting proposals (review "manual")
  const waiting: { n: number; read: ReadProposal }[] = [];
  // What goes in at once (exchange.ts ownsAll): here only new copper and keepouts, since the mock doesn't apply
  // changes, so it never knows the board's items the peer made
  const ownsAll = (read: ReadProposal) => read.changes.length > 0 && read.changes.every(({ change }) => (change.op === "copper" || change.op === "keepout") && !change.kiid);
  /** A person applies proposal @a nIn (every change the format could read, yes): its answer and the event. */
  const settle = (nIn: number, read: ReadProposal) => {
    const stored = JSON.parse(JSON.stringify(read)) as ReadProposal;
    const answer: Answer = { proposal: stored.id, accepted: new Map(stored.changes.map((c) => [c.change.id, true])), comments: new Map() };
    for (const x of stored.refused) {
      answer.accepted.set(x.id, false);
      answer.comments!.set(x.id, x.why);
    }
    store({ direction: "out", kind: "response", status: "done", answers: nIn, text: f.writeAnswer(answer, stored, ctx(new Map())) });
    rows[nIn - 1].status = "answered";
    const accepted = read.changes.length;
    const rejected = read.refused.length;
    // The board changed (the peer's changes went in), then the peer hears its answer, as the server does
    boardChanged();
    emit("answer", { n: nIn, accepted, rejected });
    return { seq, accepted, rejected };
  };

  const server = createServer(async (req, res) => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const message = (row: Row) => {
      res.writeHead(200, { "Content-Type": "application/xml; charset=utf-8", "X-SharedCopper-Message": String(row.n) });
      res.end(row.text);
    };
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (url.pathname === "/__test/ecad" && req.method === "POST") {
        const step = body ? (JSON.parse(body) as { step?: string }).step : undefined;
        if (step) {
          // A new model, as the server's: acked holds the old one's objects
          model = structuredClone(model);
          ecadStep(model, step);
          boardChanged();
          return json(200, { ok: true, step, seq });
        }
        const b = modelB();
        model = structuredClone(modelA());
        model.components.push(b.components.find((c) => c.kiid === "c3")!);
        const t1 = model.copper.find((c) => c.kiid === "t1");
        if (t1?.class === "PCB_TRACK") t1.end = [n(40), n(32)];
        boardChanged();
        return json(200, { ok: true, seq });
      }
      if (url.pathname === "/__test/review" && req.method === "POST") {
        const done = waiting.splice(0).map((w) => ({ n: w.n, ...settle(w.n, w.read) }));
        log.push({ call: "review", proposals: done.map((d) => d.n) });
        return json(200, done);
      }
      if (url.pathname === "/__test/drop" && req.method === "POST") {
        const dropped = streams.size;
        for (const s of streams) s.socket?.destroy();
        streams.clear();
        return json(200, { dropped });
      }
      if (url.pathname === "/__test/unlink" && req.method === "POST") {
        unlinked = true;
        const quiet = body ? (JSON.parse(body) as { quiet?: boolean }).quiet === true : false;
        if (quiet) for (const s of streams) s.socket?.destroy();
        else {
          emit("unlinked", {});
          for (const s of streams) s.end();
        }
        streams.clear();
        return json(200, { ok: true });
      }
      if (url.pathname === "/__test/events") return json(200, { connects, open: streams.size });
      if (url.pathname === "/__test/log") return json(200, log);
      if (!url.pathname.startsWith(`${BASE}/`)) return json(404, { error: "unknown endpoint" });
      const what = url.pathname.slice(BASE.length + 1).split("/");
      if (req.method === "GET" && what[0] === "messages") {
        if (what.length === 1) return json(200, rows.map(({ text: _t, offer: _o, ...r }) => r));
        const row = rows.find((r) => r.n === Number(what[1]));
        return row ? message(row) : json(404, { error: "no such message" });
      }
      const m = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? "");
      // The code of a link that was removed: 410, as api.ts's goneLink
      if (m && unlinked && m[1] === code) return json(410, { error: "this link was removed on SharedCopper: link the board again" });
      if (!m || unlinked) return json(401, { error: "this MCAD tool needs its link code: Authorization: Bearer <code>" });
      if (m[1] !== code) return json(403, { error: "wrong link code" });
      if (req.method === "GET" && what[0] === "events" && what.length === 1) {
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no", Connection: "keep-alive" });
        connects++;
        const waitingN = waiting.length;
        res.write(`event: hello\ndata: ${JSON.stringify({ seq, model: modelSeq, waiting: waitingN })}\n\n`);
        streams.add(res);
        log.push({ call: "events", seq, model: modelSeq, waiting: waitingN });
        const ping = setInterval(() => res.write(": ping\n\n"), options.ping ?? 20_000);
        const end = () => {
          clearInterval(ping);
          streams.delete(res);
        };
        req.on("close", end);
        res.on("error", end);
        return;
      }
      if (req.method !== "POST") return json(405, { error: "method not allowed" });
      if (what[0] === "baseline") {
        const text = f.writeBaseline(model, ctx());
        acked = objectsOf(model);
        modelSeq = seq;
        log.push({ call: "baseline", by: url.searchParams.get("by") });
        return message(rows[store({ direction: "out", kind: "baseline", status: "done", answers: null, text }) - 1]);
      }
      if (what[0] === "pull") {
        if (!acked) return json(409, { error: "the peer has no baseline yet: fetch one first" });
        const again = url.searchParams.get("again") === "1";
        const changes = diffObjects(acked, objectsOf(model))
          .map((c) => (c.change === "added" && ids.has(keyOf(c.now)) ? { ...c, change: "modified" as const } : c))
          .filter((c) => again || refused.get(keyOf(c.now)) !== JSON.stringify(c.now));
        for (const r of rows) if (r.direction === "out" && r.kind === "proposal" && r.status === "pending") r.status = "answered";
        log.push({ call: "pull", again, changes: changes.map((c) => keyOf(c.now)) });
        pulledSeq = seq;
        if (!changes.length) {
          modelSeq = seq;
          res.writeHead(204);
          return res.end();
        }
        const proposalIds = new Map(ids);
        const { id, text } = f.writeProposal(changes, ctx(proposalIds));
        const offer = { id, changes, ids: Object.fromEntries(changes.map((c) => [keyOf(c.now), proposalIds.get(keyOf(c.now)) ?? null])) };
        return message(rows[store({ direction: "out", kind: "proposal", status: "pending", answers: null, text, offer }) - 1]);
      }
      if (what[0] === "answer") {
        const answer = f.readAnswer(body);
        const ours = rows.find((r) => r.offer?.id === answer.proposal);
        if (!ours) return json(404, { error: `no proposal "${answer.proposal}" was sent to this peer` });
        if (ours.status !== "pending") return json(409, { error: `proposal ${ours.n} was already answered or replaced by a newer one` });
        let taken = 0;
        for (const c of ours.offer!.changes) {
          const key = keyOf(c.now);
          if (answer.accepted.get(key) !== true) {
            refused.set(key, JSON.stringify(c.now));
            continue;
          }
          refused.delete(key);
          taken++;
          if (c.change === "removed") acked!.delete(key);
          else acked!.set(key, c.now);
          const id = ours.offer!.ids[key];
          if (id) ids.set(key, id);
        }
        ours.status = "answered";
        if (taken === ours.offer!.changes.length) modelSeq = pulledSeq;
        log.push({ call: "answer", accepted: [...answer.accepted], comments: [...(answer.comments ?? new Map())] });
        const nIn = store({ direction: "in", kind: "response", status: "done", answers: ours.n, text: body });
        return json(200, { n: nIn, accepted: taken, rejected: ours.offer!.changes.length - taken });
      }
      if (what[0] === "proposals") {
        const byExternal = new Map([...ids].map(([k, id]) => [id.external, k]));
        const read: ReadProposal = f.readProposal(body, byExternal, model);
        const nIn = store({ direction: "in", kind: "proposal", status: "pending", answers: null, text: body });
        const own = ownsAll(read);
        log.push({ call: "proposals", n: nIn, changes: read.changes.map((c) => c.what), refused: read.refused, comment: read.comment, owned: own });
        const summary = { proposal: read.id, changes: read.changes.map((c) => ({ id: c.change.id, what: c.what, ok: true })), refused: read.refused, ...(read.comment ? { comment: read.comment } : {}) };
        // What the peer made itself goes in at once; anything else when a person applies it (at once, with "auto")
        if (own) return json(201, { n: nIn, summary, applied: settle(nIn, read) });
        if ((options.review ?? "auto") === "manual") waiting.push({ n: nIn, read });
        else setImmediate(() => settle(nIn, read));
        return json(201, { n: nIn, summary });
      }
      return json(404, { error: "unknown endpoint" });
    } catch (e) {
      return json(500, { error: String((e as Error).message ?? e) });
    }
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${port}${BASE}` })));
}
