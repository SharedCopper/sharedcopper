// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One open document: the canonical board, or a project's schematic (model.ts), in the server's own
// copy of the core, the sequence number, the op journal, connected clients and their presence. Rules (docs/design/collab-protocol.md):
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
//  - a client that reconnects says where it was (hello.resume): if that point is in this history,
//    it gets the current state of what changed since and which of its unacknowledged groups were
//    already sequenced, instead of the whole board; a group's gid is sequenced at most once
//  - a deleted document tells its clients (`deleted`) and closes their sockets with CLOSE_DELETED

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import type { WebSocket } from "ws";
import type {
  ApplyOp,
  CanonicalOp,
  CapturedOp,
  ClientMessage,
  DrcResult,
  ErcResult,
  OpSource,
  Peer,
  PresenceState,
  ResumeFrom,
  ServerMessage,
} from "../../app/src/collab/protocol.ts";
import type { ExportReport, KiCadCore } from "./core.ts";
import type { JobRunner } from "./jobs.ts";
import { BoardModel, SchematicModel, type DocModel } from "./model.ts";
import type { DeletedItem } from "./trash.ts";

/** The WebSocket close code for a deleted document (the client stops reconnecting). The client's
 *  copy is in app/src/collab/session.ts (the protocol module is shared as types only). */
export const CLOSE_DELETED = 4410;

interface Client {
  ws: WebSocket;
  peer: Peer;
  presence: PresenceState;
}

export interface JournalEntry {
  seq: number;
  gid: string;
  clientId: string;
  baseSeq: number;
  at: number;
  ops: ApplyOp[];
  /** Another document's state the group was computed from (Update PCB from Schematic: the
   *  project's schematic and its seq), as the client named it. */
  source?: OpSource;
}

const b64 = (u8: Uint8Array) => Buffer.from(u8).toString("base64");

/** What the server broadcasts of a group it applied: each item as it holds it now. */
const canonicalOps = (ops: CapturedOp[]): CanonicalOp[] =>
  ops.map((o) => ({
    kind: o.kind,
    kiid: o.kiid,
    state: o.after,
    ...(o.parent ? { parent: o.parent } : {}),
    ...(o.kind === "add" && o.files ? { files: o.files } : {}),
  }));

export class DocSession {
  readonly id: string;
  readonly name: string;
  seq = 0;
  private readonly core: KiCadCore;
  /** How the core loads, saves and edits this kind of document. */
  readonly model: DocModel;
  /** The document's handle in the core. */
  private readonly h: number;
  readonly pro: Uint8Array | null;
  private readonly clients = new Set<Client>();
  /** Per KIID: which client changed it at which seq (for the concurrency test). */
  private readonly history = new Map<string, { seq: number; clientId: string }[]>();
  private readonly journalPath: string | null;
  private readonly seqOf: (doc: string) => number | undefined;
  /** The board as saved right after loading (seq 0) and every accepted group since: any past seq
   *  can be rebuilt from them (save(seq)). Loading a save is deterministic (every item has a KIID);
   *  loading the original file may not be (items without UUIDs get random ones). */
  private readonly base: Uint8Array;
  private readonly entries: JournalEntry[] = [];
  /** The gid of every sequenced group: a group resent after a reconnect is applied once. */
  private readonly gids = new Set<string>();
  private readonly jobs: JobRunner;
  lastDrc: DrcResult | undefined;
  /** A schematic: the last ERC job's report. */
  lastErc: ErcResult | undefined;
  readonly stats = { groups: 0, rejected: 0, merged: 0, applyMs: [] as number[] };
  /** The seq of the last snapshot written (or started from). */
  private snapshotSeq = 0;
  /** When the last group was accepted (ms since the epoch), or 0. */
  lastChange = 0;
  /** Closed or deleted: the document is freed; late messages and job results are dropped. */
  private closed = false;

  constructor(opts: {
    core: KiCadCore;
    /** A board (the default) or a project's schematic. */
    model?: DocModel;
    id: string;
    /** File stem: the board's name in the core and in downloads. */
    name: string;
    pro: Uint8Array | null;
    jobs: JobRunner;
    /** The canonical save at seq 0; every rebuild starts from it. */
    base: Uint8Array;
    /** The accepted groups so far (seq 1..n, in order), replayed onto the board at start. */
    entries?: JournalEntry[];
    /** A canonical save at a later seq to start from instead of replaying everything from base. */
    snapshot?: { seq: number; data: Uint8Array };
    /** Where accepted groups are appended (one JSON line each), if anywhere. */
    journalPath?: string | null;
    /** The current seq of another open document, for groups that name their source (undefined if
     *  that document is unknown or not open). */
    seqOf?: (doc: string) => number | undefined;
  }) {
    this.seqOf = opts.seqOf ?? (() => undefined);
    this.core = opts.core;
    this.model = opts.model ?? new BoardModel(opts.core, opts.pro);
    this.id = opts.id;
    this.name = opts.name;
    this.jobs = opts.jobs;
    this.pro = opts.pro;
    this.base = opts.base;
    this.journalPath = opts.journalPath ?? null;

    const entries = opts.entries ?? [];
    const snap = opts.snapshot && entries.some((e) => e.seq === opts.snapshot!.seq) ? opts.snapshot : undefined;
    this.h = this.model.load(snap ? snap.data : this.base, this.name);
    for (const e of entries) {
      if (!snap || e.seq > snap.seq) {
        const r = JSON.parse(this.model.apply(this.h, JSON.stringify(e.ops), false)) as { ok: boolean; error?: string };
        if (!r.ok) throw new Error(`${this.id}: journal replay failed at seq ${e.seq}: ${r.error}`);
      }
      this.seq = e.seq;
      this.entries.push(e);
      this.gids.add(e.gid);
      for (const op of e.ops) this.noteHistory(op.kiid, e.seq, e.clientId);
    }
    this.snapshotSeq = snap ? snap.seq : 0;
  }

  /** The canonical save of a board file as first loaded: the seq-0 base of a new document. */
  static baseOf(core: KiCadCore, pcb: Uint8Array, pro: Uint8Array | null, name: string): Uint8Array {
    const h = core.loadBoardNamed(pcb, pro, name);
    try {
      return core.collabSave(h);
    } finally {
      core.freeBoard(h);
    }
  }

  /** The accepted groups in a journal file. A restart marker (a run without resume) begins a new
   *  history; a torn last line (a crash mid-append) is dropped. */
  static readJournal(path: string): JournalEntry[] {
    if (!existsSync(path)) return [];
    const entries: JournalEntry[] = [];
    const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
    lines.forEach((line, i) => {
      let e: JournalEntry | { restart: number };
      try {
        e = JSON.parse(line);
      } catch (err) {
        if (i === lines.length - 1) return; // torn write at a crash
        throw new Error(`${path}: line ${i + 1}: ${err}`);
      }
      if (!("seq" in e)) entries.length = 0;
      else entries.push(e);
    });
    return entries;
  }

  /** The board as KiCad's formatter writes it now, if it changed since the last snapshot. */
  takeSnapshot(): { seq: number; data: Uint8Array } | null {
    if (this.seq === this.snapshotSeq) return null;
    const snap = { seq: this.seq, data: this.model.save(this.h) };
    this.snapshotSeq = snap.seq;
    return snap;
  }

  get groupsSinceSnapshot() {
    return this.seq - this.snapshotSeq;
  }

  get clientCount() {
    return this.clients.size;
  }

  /** "KiCad 10.0" compatibility of the board now (dry run of the export; does not modify it). */
  compatibility(target: string) {
    if (this.model.kind !== "board") throw new Error("only a board has a compatibility report");
    const r = this.core.exportOlder(this.h, JSON.stringify({ target, dryRun: true }));
    return JSON.parse(r.report) as ExportReport;
  }

  /**
   * A schematic document for an older KiCad (core sch_collab.h SchExportOlder: kicad-cli's `sch
   * downgrade` on the sheets as they are now): the report, and the sheet files and project file.
   */
  exportSchematic(target: string, dryRun: boolean, force: boolean) {
    if (this.model.kind !== "schematic") throw new Error("not a schematic");
    return JSON.parse(this.core.schExportOlder(this.h, target, dryRun, force)) as {
      ok: boolean;
      target: string;
      targetName: string;
      schVersion: number;
      lossy: boolean;
      blocked: boolean;
      entries: { bucket: string; feature: string; detail: string; count: number }[];
      error?: string;
      files: Record<string, string>;
    };
  }

  /** Close: free the board (the session must not be used afterwards). */
  close() {
    this.end(1001, "document closed");
  }

  /**
   * The document was deleted (its files are in the trash): every client is told so (@a what: the
   * board, or the project that took it), its socket closed with CLOSE_DELETED so the page stops
   * reconnecting, and the document freed.
   */
  deleted(what: DeletedItem) {
    for (const c of this.clients) this.send(c, { t: "deleted", doc: this.id, what });
    this.end(CLOSE_DELETED, "document deleted");
  }

  private end(code: number, reason: string) {
    if (this.closed) return;
    this.closed = true;
    for (const c of this.clients) c.ws.close(code, reason);
    this.clients.clear();
    this.model.free(this.h);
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

  /**
   * A client says hello. @a resume: where a reconnecting client was; if that point is in this
   * history the welcome brings it up to date instead of carrying the whole board. A connection of
   * the same clientId still open (a socket that died without closing) is replaced.
   */
  join(ws: WebSocket, peer: Peer, opts: { resume?: ResumeFrom; revision: string | null }): Client {
    if (this.closed) throw new Error(`${this.id} is closed`);
    for (const old of this.clients) {
      if (old.peer.clientId !== peer.clientId) continue;
      this.clients.delete(old);
      old.ws.close(4000, "replaced by a new connection");
    }
    const c: Client = { ws, peer, presence: {} };
    const presence: Record<string, PresenceState> = {};
    for (const o of this.clients) presence[o.peer.clientId] = o.presence;
    const resume = opts.resume && this.resumable(opts.resume) ? this.catchUp(opts.resume) : undefined;
    this.send(c, {
      t: "welcome",
      doc: this.id,
      seq: this.seq,
      kind: this.model.kind,
      gid: this.entryAt(this.seq)?.gid ?? null,
      revision: opts.revision,
      board: resume ? undefined : b64(this.model.save(this.h)),
      resume,
      pro: this.pro ? b64(this.pro) : undefined,
      name: this.name,
      you: peer,
      peers: [...this.clients].map((o) => o.peer),
      presence,
      lastDrc: this.lastDrc,
      lastErc: this.lastErc,
    });
    this.clients.add(c);
    this.broadcast({ t: "peer", event: "join", peer }, c);
    return c;
  }

  private entryAt(seq: number): JournalEntry | undefined {
    const e = this.entries[seq - 1];
    return e?.seq === seq ? e : this.entries.find((x) => x.seq === seq);
  }

  /** Is @a r a point in this document's history (the same group at the same seq)? */
  private resumable(r: ResumeFrom) {
    if (!Number.isInteger(r.seq) || r.seq < 0 || r.seq > this.seq || !Array.isArray(r.pending)) return false;
    return r.seq === 0 ? r.gid === null : this.entryAt(r.seq)?.gid === r.gid;
  }

  /** What a client at @a r needs to be at the current seq. */
  private catchUp(r: ResumeFrom) {
    const items: CanonicalOp[] = [];
    for (const [kiid, h] of this.history) {
      if (!h.length || h[h.length - 1].seq <= r.seq) continue;
      const now = this.model.stateOf(this.h, kiid);
      items.push(
        now
          ? { kind: "modify", kiid, state: now.state, ...(now.parent ? { parent: now.parent } : {}), ...(now.files ? { files: now.files } : {}) }
          : { kind: "remove", kiid },
      );
    }
    return { accepted: r.pending.filter((g) => this.gids.has(g)), items };
  }

  leave(c: Client) {
    if (!this.clients.delete(c)) return;
    this.broadcast({ t: "peer", event: "leave", peer: c.peer });
  }

  handle(c: Client, msg: ClientMessage) {
    // A message that crossed the deletion on the wire: its socket is closing
    if (this.closed) return;
    switch (msg.t) {
      case "ops":
        return this.applyGroup(c, msg);
      case "presence": {
        const { t: _t, ...state } = msg;
        Object.assign(c.presence, state);
        return this.broadcast({ t: "presence", clientId: c.peer.clientId, ...state }, c);
      }
      case "job":
        if (msg.kind === "erc" && this.model instanceof SchematicModel) return void this.runErcJob(c, msg.jid, this.model);
        if (this.model.kind !== "board" || msg.kind === "erc")
          return this.send(c, { t: "error", error: `no ${msg.kind} job for a ${this.model.kind}` });
        return void (msg.kind === "fill" ? this.runFillJob(c, msg.jid) : this.runJob(c, msg.jid));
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
      if (op.kind === "add")
        return { kind: "add", kiid: op.kiid, state: op.after, ...(op.parent ? { parent: op.parent } : {}), ...(op.files ? { files: op.files } : {}) };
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
    // Resent after a reconnect, but already sequenced (the resume told the client so)
    if (this.gids.has(msg.gid)) return;
    const t0 = performance.now();
    // A group computed from another document's state can only name a state that document has had
    if (msg.source) {
      const now = this.seqOf(msg.source.doc);
      if (now !== undefined && msg.source.seq > now) {
        this.stats.rejected++;
        return this.send(c, { t: "reject", gid: msg.gid, seq: this.seq, error: `${msg.source.doc} has no seq ${msg.source.seq} yet` });
      }
    }
    let planned: ReturnType<DocSession["plan"]>;
    try {
      planned = this.plan(c.peer.clientId, msg.baseSeq, msg.ops);
    } catch (e) {
      this.stats.rejected++;
      return this.send(c, { t: "reject", gid: msg.gid, seq: this.seq, error: String(e) });
    }
    const r = JSON.parse(this.model.apply(this.h, JSON.stringify(planned.apply), true)) as {
      ok: boolean;
      error?: string;
      ops?: CapturedOp[];
    };
    if (!r.ok) {
      this.stats.rejected++;
      return this.send(c, { t: "reject", gid: msg.gid, seq: this.seq, error: r.error ?? "rejected" });
    }
    const seq = ++this.seq;
    const canonical = canonicalOps(r.ops ?? []);
    for (const o of canonical) this.noteHistory(o.kiid, seq, c.peer.clientId);
    const entry: JournalEntry = { seq, gid: msg.gid, clientId: c.peer.clientId, baseSeq: msg.baseSeq, at: Date.now(), ops: planned.apply };
    if (msg.source) entry.source = msg.source;
    this.entries.push(entry);
    this.gids.add(entry.gid);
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
      source: msg.source,
    });
  }

  /** Full DRC as a job pinned to the current seq, on a job worker; the result goes to everyone. */
  private async runJob(c: Client, jid: string) {
    const seq = this.seq;
    const by = c.peer.clientId;
    this.broadcast({ t: "job", jid, kind: "drc", status: "running", by, seq });
    try {
      const result = await this.jobs.drc({ pcb: this.model.save(this.h), pro: this.pro, stem: this.name, seq });
      if (!this.lastDrc || result.seq >= this.lastDrc.seq) this.lastDrc = result;
      this.broadcast({ t: "job", jid, kind: "drc", status: "done", by, seq, result });
    } catch (e) {
      this.broadcast({ t: "job", jid, kind: "drc", status: "error", by, seq, error: String(e) });
    }
  }

  /** eeschema's ERC as a job pinned to the current seq, on a job worker; the report goes to everyone. */
  private async runErcJob(c: Client, jid: string, model: SchematicModel) {
    const seq = this.seq;
    const by = c.peer.clientId;
    this.broadcast({ t: "job", jid, kind: "erc", status: "running", by, seq });
    try {
      const erc = await this.jobs.erc({ ...model.jobFiles(this.h), seq });
      if (!this.lastErc || erc.seq >= this.lastErc.seq) this.lastErc = erc;
      this.broadcast({ t: "job", jid, kind: "erc", status: "done", by, seq, erc });
    } catch (e) {
      this.broadcast({ t: "job", jid, kind: "erc", status: "error", by, seq, error: String(e) });
    }
  }

  /**
   * Zone fill as a job (report §3.4b; fills are derived data): KiCad's filler runs on a job worker
   * against a snapshot at the current seq and returns the zones' filled states. If nothing changed
   * meanwhile they are applied as one op group from the server, journaled and broadcast like any
   * edit, so every copy of the board gets the same fill; if the board moved on, the job runs again on
   * the newer snapshot (a few times, then gives up as stale).
   */
  private async runFillJob(c: Client, jid: string) {
    const by = c.peer.clientId;
    for (let attempt = 0; attempt < 3; attempt++) {
      const seq = this.seq;
      this.broadcast({ t: "job", jid, kind: "fill", status: "running", by, seq });
      try {
        const r = await this.jobs.fill({ pcb: this.model.save(this.h), pro: this.pro, stem: this.name, seq });
        if (this.closed) return; // deleted meanwhile
        if (this.seq !== seq) continue; // someone edited the board meanwhile: fill the newer one
        const ops: ApplyOp[] = r.ops.flatMap((o) => (o.kind === "modify" && o.after ? [{ kind: "modify" as const, kiid: o.kiid, state: o.after }] : []));
        const applied = ops.length ? this.applyServerGroup(`fill-${jid}`, ops) : { ok: true as const, seq };
        if (!applied.ok) throw new Error(applied.error);
        this.broadcast({ t: "job", jid, kind: "fill", status: "done", by, seq: applied.seq, fill: { seq, zones: r.zones, changed: ops.length, ms: r.ms } });
        return;
      } catch (e) {
        this.broadcast({ t: "job", jid, kind: "fill", status: "error", by, seq, error: String(e) });
        return;
      }
    }
    this.broadcast({ t: "job", jid, kind: "fill", status: "error", by, seq: this.seq, error: "the board kept changing during the fill; run it again" });
  }

  /** Apply ops the server itself makes (job results) as one sequenced, journaled, broadcast group. */
  private applyServerGroup(gid: string, ops: ApplyOp[]): { ok: true; seq: number } | { ok: false; error: string } {
    const t0 = performance.now();
    const r = JSON.parse(this.model.apply(this.h, JSON.stringify(ops), true)) as { ok: boolean; error?: string; ops?: CapturedOp[] };
    if (!r.ok) return { ok: false, error: r.error ?? "rejected" };
    const seq = ++this.seq;
    const canonical = canonicalOps(r.ops ?? []);
    for (const o of canonical) this.noteHistory(o.kiid, seq, "server");
    const entry: JournalEntry = { seq, gid, clientId: "server", baseSeq: seq - 1, at: Date.now(), ops };
    this.entries.push(entry);
    this.gids.add(entry.gid);
    if (this.journalPath) appendFileSync(this.journalPath, JSON.stringify(entry) + "\n");
    this.stats.groups++;
    this.broadcast({ t: "ops", seq, gid, clientId: "server", baseSeq: seq - 1, ops: canonical, sentAt: Date.now(), applyMs: performance.now() - t0 });
    return { ok: true, seq };
  }

  /** The board as KiCad's formatter writes it now, or as it was at an earlier @a seq. */
  save(seq = this.seq): { seq: number; data: Uint8Array } {
    if (this.closed) throw new Error(`${this.id} is closed`);
    if (seq === this.seq) return { seq, data: this.model.save(this.h) };
    if (!Number.isInteger(seq) || seq < 0 || seq > this.seq) throw new Error(`no seq ${seq} (document at ${this.seq})`);
    // Rebuild: the seq-0 save plus the groups up to seq, on a scratch copy
    const h = this.model.load(this.base, `${this.name}-at-${seq}`);
    try {
      for (const e of this.entries) {
        if (e.seq > seq) break;
        const r = JSON.parse(this.model.apply(h, JSON.stringify(e.ops), false)) as { ok: boolean; error?: string };
        if (!r.ok) throw new Error(`replay failed at seq ${e.seq}: ${r.error}`);
      }
      return { seq, data: this.model.save(h) };
    } finally {
      this.model.free(h);
    }
  }

  info() {
    const ms = [...this.stats.applyMs].sort((a, b) => a - b);
    return {
      id: this.id,
      name: this.name,
      seq: this.seq,
      lastChange: this.lastChange || null,
      clients: [...this.clients].map((c) => c.peer),
      groups: this.stats.groups,
      rejected: this.stats.rejected,
      merged: this.stats.merged,
      applyMsMedian: ms.length ? ms[Math.floor(ms.length / 2)] : null,
      applyMsMax: ms.length ? ms[ms.length - 1] : null,
    };
  }
}
