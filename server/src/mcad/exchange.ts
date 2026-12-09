// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The ECAD-MCAD exchange (plans/mcad-sync.md): each MCAD peer linked to a board, what it holds, and the messages
// both ways. Format-independent: a peer's format (format.ts) writes and reads the messages.
//
// - A peer holds a model: the objects it last took from a baseline or accepted from a proposal (`acked`, a blob).
// - SharedCopper -> peer: a baseline (the whole board), then proposals of what changed since `acked` (diff.ts).
//   The peer answers per change; accepted changes become part of `acked`, rejected ones stay out (so they are
//   offered again with the next proposal, until the board changes them back).
// - Peer -> SharedCopper: a proposal is read into core changes (model.ts McadChange) and checked on the board now
//   (a dry run: which changes apply). Someone with the board open accepts or rejects each change; the accepted
//   ones go in as one server group (session.applyMcad), journaled and broadcast like an import, and the peer gets
//   the answer. What the board made of an accepted change (a zone's arcs as corners, say) is not put in `acked`:
//   the next proposal to the peer sends the board's version, which the peer takes as the object's new state.

import { randomUUID } from "node:crypto";
import type { ApplyOp, CapturedOp, OpSource } from "../../../app/src/collab/protocol.ts";
import type { BlobStore } from "../blobs.ts";
import type { McadMessageRow, McadPeerRow, MetaDb } from "../db.ts";
import { withDoc, type DocHost } from "../doc-host.ts";
import type { McadApplyResult } from "./board-side.ts";
import { diffObjects, objectsOf, type McadObject, type ObjectChange } from "./diff.ts";
import { formatOf, type Answer, type ExternalId, type ReadProposal, type WriteContext } from "./format.ts";
import type { McadChange, McadExportOptions, McadModel } from "./model.ts";
import type { BoardSnapshot } from "../router/router.ts";

/** The core work the exchange needs, on some core (Jobs.mcad on the server, a core in process in tests). */
export interface McadBoardSide {
  export(board: BoardSnapshot, options?: McadExportOptions): Promise<McadModel>;
  apply(board: BoardSnapshot, changes: McadChange[]): Promise<McadApplyResult>;
}

/** What a stored message holds, for lists and the review panel. */
export interface MessageSummary {
  /** Proposals: one line per change. */
  changes?: { id: string; what: string; ok?: boolean; error?: string; accepted?: boolean }[];
  /** Changes the format read but SharedCopper can't apply (answered "rejected"). */
  refused?: { id: string; what: string; why: string }[];
  /** The proposal's own id in the format (IDX: the message's identifier). */
  proposal?: string;
  objects?: number;
}

export class McadError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const enc = new TextEncoder();
const dec = new TextDecoder();
/** Plans that lose the race with a live edit are made again this many times. */
const APPLY_TRIES = 5;

type Objects = Map<string, McadObject>;

export class McadExchange {
  private readonly db: MetaDb;
  private readonly blobs: BlobStore;
  private readonly docs: DocHost;
  private readonly side: McadBoardSide;

  constructor(db: MetaDb, blobs: BlobStore, docs: DocHost, side: McadBoardSide) {
    this.db = db;
    this.blobs = blobs;
    this.docs = docs;
    this.side = side;
  }

  // ---- Peers

  addPeer(board: string, name: string, format: string, by: string | null): McadPeerRow {
    formatOf(format); // throws for an unknown one
    if (!this.db.board(board)) throw new McadError(404, "no such board");
    const row: McadPeerRow = { id: randomUUID(), board, name, format, createdAt: Date.now(), createdBy: by, lastSeen: null, syncedSeq: null };
    this.db.addMcadPeer(row);
    return row;
  }

  peers(board: string) {
    return this.db.mcadPeers(board);
  }

  peer(board: string, id: string): McadPeerRow {
    const p = this.db.mcadPeer(id);
    if (!p || p.board !== board) throw new McadError(404, "no such MCAD peer on this board");
    return p;
  }

  removePeer(board: string, id: string) {
    this.peer(board, id);
    this.db.removeMcadPeer(id);
  }

  messages(board: string, peer: string): McadMessageRow[] {
    return this.db.mcadMessages(this.peer(board, peer).id);
  }

  async messageText(board: string, peer: string, n: number): Promise<{ row: McadMessageRow; text: string; mime: string }> {
    const p = this.peer(board, peer);
    const row = this.db.mcadMessage(p.id, n);
    if (!row) throw new McadError(404, "no such message");
    const data = await this.blobs.get(row.blob);
    if (!data) throw new Error(`message ${n} of MCAD peer ${p.id}: blob ${row.blob} is missing`);
    return { row, text: dec.decode(data), mime: formatOf(p.format).mime };
  }

  // ---- SharedCopper -> peer

  /** The whole board for the peer, which takes it as its model. */
  async baseline(board: string, peer: string, by: string) {
    const p = this.touch(board, peer);
    const f = formatOf(p.format);
    const { model, seq, name } = await this.exportNow(board);
    const ctx = this.context(p, name, by, model);
    const text = f.writeBaseline(model, ctx);
    const objects = objectsOf(model);
    const n = await this.store(p, { direction: "out", kind: "baseline", status: "done", seq, by, answers: null, summary: { objects: objects.size } satisfies MessageSummary }, f.ext, text);
    await this.setAcked(p, objects);
    this.db.setMcadIds(p.id, ctx.ids);
    this.db.setMcadPeer(p.id, { syncedSeq: seq });
    return { n, seq, text, mime: f.mime };
  }

  /** What changed on the board since the peer's model, as a proposal; null when nothing did. A proposal still
   *  unanswered is answered "not taken" first (the peer asked for a newer one). */
  async pull(board: string, peer: string, by: string) {
    const p = this.touch(board, peer);
    const f = formatOf(p.format);
    const acked = await this.acked(p);
    if (!acked) throw new McadError(409, "the peer has no baseline yet: fetch one first");
    const { model, seq, name } = await this.exportNow(board);
    const now = objectsOf(model);
    const ids = this.db.mcadIds(p.id);
    const changes = diffObjects(acked, now).map((c) => (c.change === "added" && ids.has(objectKey(c.now)) ? { ...c, change: "modified" as const } : c));
    for (const m of this.db.mcadMessages(p.id)) if (m.direction === "out" && m.kind === "proposal" && m.status === "pending") this.db.setMcadMessageStatus(p.id, m.n, "answered");
    if (!changes.length) return null;
    const ctx = this.context(p, name, by, model);
    const { id, text } = f.writeProposal(changes, ctx);
    const summary: MessageSummary = { proposal: id, changes: changes.map((c) => ({ id: objectKey(c.now), what: describe(c) })) };
    const n = await this.store(p, { direction: "out", kind: "proposal", status: "pending", seq, by, answers: null, summary }, f.ext, text);
    // What was offered, object by object, and the identifiers the objects get if accepted: the answer takes exactly
    // the accepted ones into `acked` and the identifier table (a rejected object keeps its old identifier)
    const offered = Object.fromEntries(changes.map((c) => [objectKey(c.now), ctx.ids.get(objectKey(c.now)) ?? null]));
    await this.blobs.put(this.key(p, `${n}.offer.json`), enc.encode(JSON.stringify({ changes, ids: offered })));
    return { n, seq, text, mime: f.mime, changes: changes.length };
  }

  /** The peer's answer to our newest proposal. */
  async peerAnswer(board: string, peer: string, text: string) {
    const p = this.touch(board, peer);
    const f = formatOf(p.format);
    const answer = f.readAnswer(text);
    const proposal = this.db
      .mcadMessages(p.id)
      .filter((m) => m.direction === "out" && m.kind === "proposal")
      .find((m) => (m.summary as MessageSummary).proposal === answer.proposal);
    if (!proposal) throw new McadError(404, `no proposal "${answer.proposal}" was sent to this peer`);
    if (proposal.status !== "pending") throw new McadError(409, `proposal ${proposal.n} was already answered or replaced by a newer one`);
    const offer = JSON.parse(dec.decode((await this.blobs.get(this.key(p, `${proposal.n}.offer.json`)))!)) as { changes: ObjectChange[]; ids: Record<string, ExternalId | null> };
    const offered = offer.changes;
    const acked = (await this.acked(p))!;
    const ids = new Map<string, ExternalId | null>();
    let taken = 0;
    for (const c of offered) {
      const key = objectKey(c.now);
      if (answer.accepted.get(key) !== true) continue;
      taken++;
      if (c.change === "removed") acked.delete(key);
      else acked.set(key, c.now);
      ids.set(key, c.change === "removed" ? null : (offer.ids[key] ?? null));
    }
    await this.setAcked(p, acked);
    this.db.setMcadIds(p.id, ids);
    const summary = { ...(proposal.summary as MessageSummary) };
    summary.changes = summary.changes?.map((c) => ({ ...c, accepted: answer.accepted.get(c.id) === true }));
    const n = await this.store(p, { direction: "in", kind: "response", status: "done", seq: proposal.seq, by: p.name, answers: proposal.n, summary }, f.ext, text);
    this.db.setMcadMessageStatus(p.id, proposal.n, "answered");
    if (taken === offered.length) this.db.setMcadPeer(p.id, { syncedSeq: proposal.seq });
    return { n, accepted: taken, rejected: offered.length - taken };
  }

  // ---- Peer -> SharedCopper

  /** A peer's proposal: read, checked against the board now, and kept for review. */
  async propose(board: string, peer: string, text: string) {
    const p = this.touch(board, peer);
    const f = formatOf(p.format);
    const { model, snapshot } = await this.exportNow(board, true);
    const byExternal = new Map([...this.db.mcadIds(p.id)].map(([object, id]) => [id.external, object]));
    const read = f.readProposal(text, byExternal, model);
    const dry = read.changes.length ? await this.side.apply(snapshot!, read.changes.map((c) => c.change)) : { results: [], ops: [], seq: snapshot!.seq };
    const results = new Map(dry.results.map((r) => [r.id, r]));
    const summary: MessageSummary = {
      proposal: read.id,
      changes: read.changes.map((c) => ({ id: c.change.id, what: c.what, ok: results.get(c.change.id)?.ok ?? false, error: results.get(c.change.id)?.error })),
      refused: read.refused,
    };
    const n = await this.store(p, { direction: "in", kind: "proposal", status: "pending", seq: snapshot!.seq, by: p.name, answers: null, summary }, f.ext, text);
    await this.blobs.put(this.key(p, `${n}.read.json`), enc.encode(JSON.stringify(read)));
    return { n, summary };
  }

  /**
   * Answer a peer's proposal @a n: the changes in @a accept go into the board as one group by @a by (those that
   * still apply), the rest are rejected. The answer is stored for the peer to fetch.
   */
  async answer(board: string, peer: string, n: number, accept: string[], by: string) {
    const p = this.peer(board, peer);
    const f = formatOf(p.format);
    const row = this.db.mcadMessage(p.id, n);
    if (!row || row.direction !== "in" || row.kind !== "proposal") throw new McadError(404, "no such proposal from this peer");
    if (row.status !== "pending") throw new McadError(409, "that proposal was already answered");
    const read = JSON.parse(dec.decode((await this.blobs.get(this.key(p, `${n}.read.json`)))!)) as ReadProposal;
    const wanted = new Set(accept);
    for (const id of wanted) if (!read.changes.some((c) => c.change.id === id)) throw new McadError(400, `the proposal has no change "${id}"`);
    // A transaction is accepted whole or not at all (IDX: EDMDTransaction is atomic)
    for (const c of read.changes)
      if (wanted.has(c.change.id)) {
        const partners = read.changes.filter((o) => o.group === c.group);
        if (partners.some((o) => !wanted.has(o.change.id))) throw new McadError(400, `change "${c.change.id}" comes with ${partners.length - 1} other change(s) the peer sent together: accept all of them or none`);
      }
    const chosen = read.changes.filter((c) => wanted.has(c.change.id));

    let applied: { seq: number; results: McadApplyResult["results"] } | null = null;
    if (chosen.length) {
      const source: OpSource = { doc: `mcad:${p.id}`, seq: n, what: `MCAD changes (${p.name})` };
      for (let i = 0; !applied && i < APPLY_TRIES; i++) {
        const r = await withDoc(this.docs, board, async (doc) => {
          const snap = doc.boardSnapshot();
          // A transaction with a change that does not apply goes out whole before anything is applied
          let todo = chosen;
          let plan = await this.side.apply(snap, todo.map((c) => c.change));
          for (;;) {
            const failed = new Set(todo.filter((c) => !plan.results.find((x) => x.id === c.change.id)?.ok).map((c) => c.group));
            if (!failed.size || todo.every((c) => failed.has(c.group))) break;
            const failedResults = plan.results.filter((x) => failed.has(todo.find((c) => c.change.id === x.id)!.group));
            todo = todo.filter((c) => !failed.has(c.group));
            plan = await this.side.apply(snap, todo.map((c) => c.change));
            plan = { ...plan, results: [...plan.results, ...failedResults.map((x) => (x.ok ? { ...x, ok: false, error: "sent together with a change that does not apply" } : x))] };
          }
          if (todo.length && todo.every((c) => !plan.results.find((x) => x.id === c.change.id)?.ok)) plan = { ...plan, ops: [] };
          const ops = plan.ops.map(applyOpOf);
          if (!ops.length) return { seq: snap.seq, results: plan.results };
          const done = doc.applyMcad(snap.seq, ops, by, source);
          if (!done.ok) {
            if ("moved" in done && done.moved) return null; // a live edit came first: plan again
            throw new McadError(409, done.error);
          }
          return { seq: done.seq, results: plan.results };
        });
        if (r === null && i === APPLY_TRIES - 1) throw new McadError(409, "the board kept changing; try again");
        applied = r;
      }
    }

    const results = new Map((applied?.results ?? []).map((r) => [r.id, r]));
    const answer: Answer = { proposal: read.id, accepted: new Map(), comments: new Map() };
    for (const c of read.changes) {
      const r = results.get(c.change.id);
      const ok = wanted.has(c.change.id) && r?.ok === true;
      answer.accepted.set(c.change.id, ok);
      if (wanted.has(c.change.id) && !ok) answer.comments!.set(c.change.id, r?.error ?? "not applied");
    }
    // A transaction is answered whole
    for (const c of read.changes)
      if (!answer.accepted.get(c.change.id))
        for (const o of read.changes) if (o.group === c.group && answer.accepted.get(o.change.id)) answer.accepted.set(o.change.id, false);
    for (const r of read.refused) {
      answer.accepted.set(r.id, false);
      answer.comments!.set(r.id, r.why);
    }

    // New objects: the peer's identifiers now name the board's new items
    const ids = new Map<string, ExternalId | null>();
    const known = this.db.mcadIds(p.id);
    for (const c of read.changes) {
      const r = results.get(c.change.id);
      if (!answer.accepted.get(c.change.id) || !r?.kiids?.length) continue;
      // A new item is the board's (its KIID), whatever the peer called it
      const made = (c.change.op === "copper" || c.change.op === "keepout") && !c.change.kiid;
      const object = made ? newObjectKey(c.change, r.kiids[0]) : c.object;
      if (object) ids.set(object, { external: c.external, sequence: c.sequence ?? (known.get(object)?.sequence ?? 0) + 1 });
    }
    this.db.setMcadIds(p.id, ids);

    const name = this.db.board(board)?.name ?? board;
    const text = f.writeAnswer(answer, read, this.context(p, name, by));
    const summary = { ...(row.summary as MessageSummary) };
    summary.changes = summary.changes?.map((c) => ({ ...c, accepted: answer.accepted.get(c.id) === true }));
    const out = await this.store(p, { direction: "out", kind: "response", status: "done", seq: applied?.seq ?? row.seq, by, answers: n, summary }, f.ext, text);
    this.db.setMcadMessageStatus(p.id, n, "answered");
    return { n: out, seq: applied?.seq ?? null, accepted: [...answer.accepted].filter(([, v]) => v).map(([k]) => k), text, mime: f.mime };
  }

  // ---- Internals

  private touch(board: string, peer: string) {
    const p = this.peer(board, peer);
    this.db.setMcadPeer(p.id, { lastSeen: Date.now() });
    return p;
  }

  private context(p: McadPeerRow, name: string, by: string, model?: McadModel): WriteContext {
    const created = this.db.board(p.board)?.createdAt ?? p.createdAt;
    return { board: { id: p.board, name }, by, at: Date.now(), created, ids: this.db.mcadIds(p.id), ...(model ? { model } : {}) };
  }

  private async exportNow(board: string, keepSnapshot = false) {
    const r = await withDoc(this.docs, board, (doc) => ({ snapshot: doc.boardSnapshot(), name: doc.name }));
    if (!r) throw new McadError(404, "no such board");
    const model = await this.side.export(r.snapshot);
    return { model, seq: r.snapshot.seq, name: r.name, snapshot: keepSnapshot ? r.snapshot : null };
  }

  private key(p: McadPeerRow, file: string) {
    return `boards/${p.board}/mcad/${p.id}/${file}`;
  }

  private async store(p: McadPeerRow, row: Omit<McadMessageRow, "n" | "peer" | "at" | "blob">, ext: string, text: string) {
    // The blob first, under a name of its own; the row then points at it (a crash leaves an unused blob, never a
    // row without its message)
    const blob = this.key(p, `${randomUUID()}.${ext}`);
    await this.blobs.put(blob, enc.encode(text));
    return this.db.addMcadMessage({ ...row, peer: p.id, at: Date.now(), blob });
  }

  private async acked(p: McadPeerRow): Promise<Objects | null> {
    const data = await this.blobs.get(this.key(p, "acked.json"));
    if (!data) return null;
    return new Map(Object.entries(JSON.parse(dec.decode(data)) as Record<string, McadObject>));
  }

  private async setAcked(p: McadPeerRow, objects: Objects) {
    await this.blobs.put(this.key(p, "acked.json"), enc.encode(JSON.stringify(Object.fromEntries(objects))));
  }
}

/** The key objectsOf gives an object. */
export function objectKey(o: McadObject) {
  return o.kind === "board" ? "board" : `${o.kind}:${o.key}`;
}

/** The object a new item made by @a change is, from its first KIID. */
function newObjectKey(change: McadChange, kiid: string): string | null {
  if (change.op === "copper") return change.layer ? `copper:${kiid}@${change.layer}` : null;
  if (change.op === "keepout") return `keepout:${kiid}`;
  return null;
}

/** A captured op as the session applies it (the state after). */
function applyOpOf(op: CapturedOp): ApplyOp {
  if (op.kind === "remove") return { kind: "remove", kiid: op.kiid };
  return { kind: op.kind, kiid: op.kiid, state: op.after! };
}

function describe(c: ObjectChange): string {
  const verb = c.change === "added" ? "New" : c.change === "removed" ? "Removed" : "Changed";
  const o = c.now;
  switch (o.kind) {
    case "board":
      return `${verb} board shape`;
    case "component":
      return `${verb} ${o.value.ref}`;
    case "hole":
      return `${verb} ${o.value.kind} hole`;
    case "copper":
      return `${verb} ${o.value.class === "ZONE" ? "zone" : o.value.class === "PCB_SHAPE" ? "copper area" : o.value.class.replace(/^PCB_/, "").toLowerCase()} on ${o.value.layer}`;
    case "keepout":
      return `${verb} keepout${o.value.name ? ` ${o.value.name}` : ""}`;
  }
}
