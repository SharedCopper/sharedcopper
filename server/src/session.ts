// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One open document: the canonical board in the server's own copy of the core, the sequence
// number, the op journal, connected clients and their presence. Rules (docs/design/collab-protocol.md):
//
//  - every accepted op group gets the next seq; groups are all-or-nothing
//  - validation (in the core, CollabApply): an add needs an unused KIID (children included), a
//    modify/remove needs a live top-level item: an edit of something deleted meanwhile is rejected
//  - a modify whose item another client changed after the group's baseSeq is merged per property
//    (only the properties the op changed are applied, from its after-state) when the op's property
//    list is complete; otherwise the whole item is replaced (last writer wins per item)
//  - the broadcast carries the canonical result (the item as the server holds it after applying),
//    so every client converges on the server's state
//  - presence is relayed, never journaled

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { WebSocket } from "ws";
import type {
  ApplyOp,
  CanonicalOp,
  CapturedOp,
  ClientMessage,
  DrcResult,
  Peer,
  PresenceState,
  ServerMessage,
} from "../../app/src/collab/protocol.ts";
import type { KiCadCore } from "./core.ts";
import type { JobRunner } from "./jobs.ts";

interface Client {
  ws: WebSocket;
  peer: Peer;
  presence: PresenceState;
}

interface JournalEntry {
  seq: number;
  gid: string;
  clientId: string;
  baseSeq: number;
  at: number;
  ops: ApplyOp[];
}

const b64 = (u8: Uint8Array) => Buffer.from(u8).toString("base64");

export class DocSession {
  readonly id: string;
  readonly name: string;
  seq = 0;
  private readonly core: KiCadCore;
  private readonly board: number;
  private readonly pro: Uint8Array | null;
  private readonly clients = new Set<Client>();
  /** Per KIID: which client changed it at which seq (for the concurrency test). */
  private readonly history = new Map<string, { seq: number; clientId: string }[]>();
  private readonly journalPath: string | null;
  /** The board as saved right after loading (seq 0) and every accepted group since: any past seq
   *  can be rebuilt from them (save(seq)). Loading a save is deterministic (every item has a KIID);
   *  loading the original file may not be (items without UUIDs get random ones). */
  private readonly base: Uint8Array;
  private readonly entries: JournalEntry[] = [];
  private readonly jobs: JobRunner;
  lastDrc: DrcResult | undefined;
  readonly stats = { groups: 0, rejected: 0, merged: 0, applyMs: [] as number[] };

  constructor(opts: { core: KiCadCore; id: string; pcbPath: string; journalDir?: string; jobs: JobRunner; resume?: boolean }) {
    this.core = opts.core;
    this.id = opts.id;
    this.jobs = opts.jobs;
    const proPath = opts.pcbPath.replace(/\.kicad_pcb$/, ".kicad_pro");
    this.pro = existsSync(proPath) ? readFileSync(proPath) : null;
    this.name = basename(opts.pcbPath).replace(/\.kicad_pcb$/, "");
    this.board = this.core.loadBoardNamed(readFileSync(opts.pcbPath), this.pro, this.name);
    this.base = this.core.collabSave(this.board);

    this.journalPath = opts.journalDir ? join(opts.journalDir, `${this.id}.jsonl`) : null;
    if (this.journalPath) {
      mkdirSync(dirname(this.journalPath), { recursive: true });
      if (existsSync(this.journalPath)) {
        if (opts.resume) this.replay(this.journalPath);
        else appendFileSync(this.journalPath, JSON.stringify({ restart: Date.now(), from: opts.pcbPath }) + "\n");
      }
    }
  }

  /** Re-apply a journal onto the freshly loaded board (deterministic: same core, same ops). */
  private replay(path: string) {
    const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
    for (const line of lines) {
      const e = JSON.parse(line) as JournalEntry | { restart: number };
      if (!("seq" in e)) {
        this.seq = 0; // a restart without --resume began a new history
        this.entries.length = 0;
        continue;
      }
      const r = JSON.parse(this.core.collabApply(this.board, JSON.stringify(e.ops), false)) as { ok: boolean; error?: string };
      if (!r.ok) throw new Error(`journal replay failed at seq ${e.seq}: ${r.error}`);
      this.seq = e.seq;
      this.entries.push(e);
      for (const op of e.ops) this.noteHistory(op.kiid, e.seq, e.clientId);
    }
  }

  private noteHistory(kiid: string, seq: number, clientId: string) {
    let h = this.history.get(kiid);
    if (!h) this.history.set(kiid, (h = []));
    h.push({ seq, clientId });
  }

  private send(c: Client, msg: ServerMessage) {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(msg));
  }

  private broadcast(msg: ServerMessage, except?: Client) {
    const text = JSON.stringify(msg);
    for (const c of this.clients) if (c !== except && c.ws.readyState === c.ws.OPEN) c.ws.send(text);
  }

  join(ws: WebSocket, peer: Peer): Client {
    const c: Client = { ws, peer, presence: {} };
    const presence: Record<string, PresenceState> = {};
    for (const o of this.clients) presence[o.peer.clientId] = o.presence;
    this.send(c, {
      t: "welcome",
      doc: this.id,
      seq: this.seq,
      board: b64(this.core.collabSave(this.board)),
      pro: this.pro ? b64(this.pro) : undefined,
      name: this.name,
      you: peer,
      peers: [...this.clients].map((o) => o.peer),
      presence,
      lastDrc: this.lastDrc,
    });
    this.clients.add(c);
    this.broadcast({ t: "peer", event: "join", peer }, c);
    return c;
  }

  leave(c: Client) {
    if (!this.clients.delete(c)) return;
    this.broadcast({ t: "peer", event: "leave", peer: c.peer });
  }

  handle(c: Client, msg: ClientMessage) {
    switch (msg.t) {
      case "ops":
        return this.applyGroup(c, msg);
      case "presence": {
        const { t: _t, ...state } = msg;
        Object.assign(c.presence, state);
        return this.broadcast({ t: "presence", clientId: c.peer.clientId, ...state }, c);
      }
      case "job":
        return void this.runJob(c, msg.jid);
      case "save": {
        const { seq, data } = this.save(msg.seq ?? this.seq);
        return this.send(c, { t: "saved", rid: msg.rid, seq, data: b64(data) });
      }
      case "ping":
        return this.send(c, { t: "pong", rid: msg.rid, sentAt: msg.sentAt, seq: this.seq });
      default:
        return this.send(c, { t: "error", error: `unexpected message ${(msg as { t: string }).t}` });
    }
  }

  /** Translate a client's captured ops into what the server applies (see the rules at the top). */
  private plan(clientId: string, baseSeq: number, ops: CapturedOp[]) {
    const merged: string[] = [];
    const apply: ApplyOp[] = ops.map((op): ApplyOp => {
      if (op.kind === "remove") return { kind: "remove", kiid: op.kiid };
      if (!op.after) throw new Error(`${op.kind} ${op.kiid} without an after-state`);
      if (op.kind === "add") return { kind: "add", kiid: op.kiid, state: op.after };
      const concurrent = (this.history.get(op.kiid) ?? []).some((h) => h.seq > baseSeq && h.clientId !== clientId);
      if (concurrent && op.complete && op.props?.length) {
        merged.push(op.kiid);
        return { kind: "props", kiid: op.kiid, state: op.after, props: op.props };
      }
      return { kind: "modify", kiid: op.kiid, state: op.after };
    });
    return { apply, merged };
  }

  private applyGroup(c: Client, msg: Extract<ClientMessage, { t: "ops" }>) {
    const t0 = performance.now();
    let planned: ReturnType<DocSession["plan"]>;
    try {
      planned = this.plan(c.peer.clientId, msg.baseSeq, msg.ops);
    } catch (e) {
      this.stats.rejected++;
      return this.send(c, { t: "reject", gid: msg.gid, seq: this.seq, error: String(e) });
    }
    const r = JSON.parse(this.core.collabApply(this.board, JSON.stringify(planned.apply), true)) as {
      ok: boolean;
      error?: string;
      ops?: CapturedOp[];
    };
    if (!r.ok) {
      this.stats.rejected++;
      return this.send(c, { t: "reject", gid: msg.gid, seq: this.seq, error: r.error ?? "rejected" });
    }
    const seq = ++this.seq;
    const canonical: CanonicalOp[] = (r.ops ?? []).map((o) => ({ kind: o.kind, kiid: o.kiid, state: o.after }));
    for (const o of canonical) this.noteHistory(o.kiid, seq, c.peer.clientId);
    const entry: JournalEntry = { seq, gid: msg.gid, clientId: c.peer.clientId, baseSeq: msg.baseSeq, at: Date.now(), ops: planned.apply };
    this.entries.push(entry);
    if (this.journalPath) appendFileSync(this.journalPath, JSON.stringify(entry) + "\n");
    const applyMs = performance.now() - t0;
    this.stats.groups++;
    this.stats.merged += planned.merged.length;
    this.stats.applyMs.push(applyMs);
    this.broadcast({
      t: "ops",
      seq,
      gid: msg.gid,
      clientId: c.peer.clientId,
      baseSeq: msg.baseSeq,
      ops: canonical,
      sentAt: msg.sentAt,
      applyMs,
      merged: planned.merged.length ? planned.merged : undefined,
    });
  }

  /** Full DRC as a job pinned to the current seq, on a job worker; the result goes to everyone. */
  private async runJob(c: Client, jid: string) {
    const seq = this.seq;
    const by = c.peer.clientId;
    this.broadcast({ t: "job", jid, kind: "drc", status: "running", by, seq });
    try {
      const result = await this.jobs.drc({ pcb: this.core.collabSave(this.board), pro: this.pro, stem: this.name, seq });
      if (!this.lastDrc || result.seq >= this.lastDrc.seq) this.lastDrc = result;
      this.broadcast({ t: "job", jid, kind: "drc", status: "done", by, seq, result });
    } catch (e) {
      this.broadcast({ t: "job", jid, kind: "drc", status: "error", by, seq, error: String(e) });
    }
  }

  /** The board as KiCad's formatter writes it now, or as it was at an earlier @a seq. */
  save(seq = this.seq): { seq: number; data: Uint8Array } {
    if (seq === this.seq) return { seq, data: this.core.collabSave(this.board) };
    if (!Number.isInteger(seq) || seq < 0 || seq > this.seq) throw new Error(`no seq ${seq} (document at ${this.seq})`);
    // Rebuild: the seq-0 save plus the groups up to seq, on a scratch copy
    const h = this.core.loadBoardNamed(this.base, this.pro, `${this.name}-at-${seq}`);
    try {
      for (const e of this.entries) {
        if (e.seq > seq) break;
        const r = JSON.parse(this.core.collabApply(h, JSON.stringify(e.ops), false)) as { ok: boolean; error?: string };
        if (!r.ok) throw new Error(`replay failed at seq ${e.seq}: ${r.error}`);
      }
      return { seq, data: this.core.collabSave(h) };
    } finally {
      this.core.freeBoard(h);
    }
  }

  info() {
    const ms = [...this.stats.applyMs].sort((a, b) => a - b);
    return {
      id: this.id,
      name: this.name,
      seq: this.seq,
      clients: [...this.clients].map((c) => c.peer),
      groups: this.stats.groups,
      rejected: this.stats.rejected,
      merged: this.stats.merged,
      applyMsMedian: ms.length ? ms[Math.floor(ms.length / 2)] : null,
      applyMsMax: ms.length ? ms[ms.length - 1] : null,
    };
  }
}
