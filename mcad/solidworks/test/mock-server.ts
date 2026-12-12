// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A stand-in for a SharedCopper server's MCAD peer API (server/src/mcad/api.ts), for the add-in's link test where
// the real server can't run (it needs the wasm core, built in Docker). Same paths, auth, headers and bodies, and the
// server's own IDX code (idx.ts, diff.ts); what it doesn't have is the core: the board is the test fixture, a
// peer's accepted changes are answered but not applied, and a person's "Apply" on the board page is automatic.
//
//   POST /api/boards/b1/mcad/p1/baseline?by=     Authorization: Bearer <code> (401 without, 403 wrong)
//   POST .../pull?by=                            the board's changes since the peer's model (204: none)
//   POST .../answer                              the peer's answer to our newest proposal
//   POST .../proposals                           the peer's proposal -> {n, summary}; answered at once (all yes)
//   GET  .../messages[/<n>]                      the messages both ways, or one
//   POST /__test/ecad                            someone edits the board: U3 added, track t1 moved
//   GET  /__test/log                             what the server read (for the test's checks)

import { createServer, type Server } from "node:http";
import { diffObjects, objectsOf, type McadObject, type ObjectChange } from "../../../server/src/mcad/diff.ts";
import { formatOf, type Answer, type ExternalId, type ReadProposal } from "../../../server/src/mcad/format.ts";
import "../../../server/src/mcad/idx.ts";
import type { McadModel } from "../../../server/src/mcad/model.ts";
import { ctxOf, modelA, modelB, n } from "./fixture.ts";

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

export function start(port: number, code: string): Promise<{ server: Server; url: string }> {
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
        const b = modelB();
        model = structuredClone(modelA());
        model.components.push(b.components.find((c) => c.kiid === "c3")!);
        const t1 = model.copper.find((c) => c.kiid === "t1");
        if (t1?.class === "PCB_TRACK") t1.end = [n(40), n(32)];
        return json(200, { ok: true });
      }
      if (url.pathname === "/__test/log") return json(200, log);
      if (!url.pathname.startsWith(`${BASE}/`)) return json(404, { error: "unknown endpoint" });
      const what = url.pathname.slice(BASE.length + 1).split("/");
      if (req.method === "GET" && what[0] === "messages") {
        if (what.length === 1) return json(200, rows.map(({ text: _t, offer: _o, ...r }) => r));
        const row = rows.find((r) => r.n === Number(what[1]));
        return row ? message(row) : json(404, { error: "no such message" });
      }
      const m = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? "");
      if (!m) return json(401, { error: "this MCAD tool needs its link code: Authorization: Bearer <code>" });
      if (m[1] !== code) return json(403, { error: "wrong link code" });
      if (req.method !== "POST") return json(405, { error: "method not allowed" });
      if (what[0] === "baseline") {
        const text = f.writeBaseline(model, ctx());
        acked = objectsOf(model);
        log.push({ call: "baseline", by: url.searchParams.get("by") });
        return message(rows[store({ direction: "out", kind: "baseline", status: "done", answers: null, text }) - 1]);
      }
      if (what[0] === "pull") {
        if (!acked) return json(409, { error: "the peer has no baseline yet: fetch one first" });
        const changes = diffObjects(acked, objectsOf(model)).map((c) => (c.change === "added" && ids.has(keyOf(c.now)) ? { ...c, change: "modified" as const } : c));
        for (const r of rows) if (r.direction === "out" && r.kind === "proposal" && r.status === "pending") r.status = "answered";
        log.push({ call: "pull", changes: changes.map((c) => keyOf(c.now)) });
        if (!changes.length) {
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
          if (answer.accepted.get(key) !== true) continue;
          taken++;
          if (c.change === "removed") acked!.delete(key);
          else acked!.set(key, c.now);
          const id = ours.offer!.ids[key];
          if (id) ids.set(key, id);
        }
        ours.status = "answered";
        log.push({ call: "answer", accepted: [...answer.accepted] });
        const nIn = store({ direction: "in", kind: "response", status: "done", answers: ours.n, text: body });
        return json(200, { n: nIn, accepted: taken, rejected: ours.offer!.changes.length - taken });
      }
      if (what[0] === "proposals") {
        const byExternal = new Map([...ids].map(([k, id]) => [id.external, k]));
        const read: ReadProposal = f.readProposal(body, byExternal, model);
        const nIn = store({ direction: "in", kind: "proposal", status: "pending", answers: null, text: body });
        log.push({ call: "proposals", changes: read.changes.map((c) => c.what), refused: read.refused, comment: read.comment });
        // A person presses Apply on the board page: every change it can take, yes
        const stored = JSON.parse(JSON.stringify(read)) as ReadProposal;
        const answer: Answer = { proposal: stored.id, accepted: new Map(stored.changes.map((c) => [c.change.id, true])), comments: new Map() };
        for (const x of stored.refused) {
          answer.accepted.set(x.id, false);
          answer.comments!.set(x.id, x.why);
        }
        store({ direction: "out", kind: "response", status: "done", answers: nIn, text: f.writeAnswer(answer, stored, ctx(new Map())) });
        rows[nIn - 1].status = "answered";
        return json(201, {
          n: nIn,
          summary: { proposal: read.id, changes: read.changes.map((c) => ({ id: c.change.id, what: c.what, ok: true })), refused: read.refused, ...(read.comment ? { comment: read.comment } : {}) },
        });
      }
      return json(404, { error: "unknown endpoint" });
    } catch (e) {
      return json(500, { error: String((e as Error).message ?? e) });
    }
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${port}${BASE}` })));
}
