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
//  - history (B1): the journal, checkpoints and version names live behind DocStorage (journal.ts)
//    and are read on demand; the session keeps only a window of recent groups in memory. Any seq is
//    rebuilt from the nearest checkpoint at or below it. A restore is the target seq's state applied
//    as one new group by the client that asked, so it is sequenced, broadcast and undone like any edit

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
import { FILL_AUTHOR, summaryOf, versionOf, type VersionInfo } from "./history.ts";
import type { JobRunner } from "./jobs.ts";
import { checkpointAtOrBelow, MemoryProjectFileStore, type DocStorage, type JournalEntry, type ProjectFileStore, type VersionName } from "./journal.ts";
import { BoardModel, PROJECT_FILE_KIID, SchematicModel, type DocModel } from "./model.ts";
import type { DeletedItem } from "./trash.ts";

export type { JournalEntry } from "./journal.ts";

/** The WebSocket close code for a deleted document (the client stops reconnecting). The client's
 *  copy is in app/src/collab/session.ts (the protocol module is shared as types only). */
export const CLOSE_DELETED = 4410;

/** Groups kept in memory for the concurrency rule, resent-gid checks and resumes; older ones are
 *  read from the journal when needed. */
const RECENT_GROUPS = 2048;

/** The longest version name. */
export const MAX_NAME = 100;

interface Client {
  ws: WebSocket;
  peer: Peer;
  presence: PresenceState;
}

/** A group in the recent window: who changed which items. */
interface RecentGroup {
  seq: number;
  gid: string;
  clientId: string;
  kiids: string[];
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
  /** A board's project file as uploaded (null: none), and as it is now: the "project-file" item
   *  (B3a) changes it, and DRC, fills, exports and joiners use the current one. */
  private readonly uploadPro: Uint8Array | null;
  private proNow: Uint8Array | null;
  /** A board's project file after each group that changed it (journal.ts ProjectFileStore). */
  private readonly projectFiles: ProjectFileStore;
  private readonly clients = new Set<Client>();
  private readonly seqOf: (doc: string) => number | undefined;
  /** The journal (every accepted group since seq 0), the checkpoints any past seq is rebuilt from
   *  (save(seq)) and the version names. Loading a save is deterministic (every item has a KIID);
   *  loading the original file may not be (items without UUIDs get random ones). */
  private readonly storage: DocStorage;
  /** A permanent checkpoint every this many groups. */
  readonly checkpointEvery: number;
  /** The newest groups (seq > recentFrom), oldest first; older ones are read from the journal. */
  private readonly recent: RecentGroup[] = [];
  private recentFrom = 0;
  /** The gid of the group at seq (null at 0). */
  private lastGid: string | null = null;
  private readonly log: (msg: string) => void;
  private readonly jobs: JobRunner;
  lastDrc: DrcResult | undefined;
  /** A schematic: the last ERC job's report. */
  lastErc: ErcResult | undefined;
  readonly stats = { groups: 0, rejected: 0, merged: 0, applyMs: [] as number[] };
  /** The seq of the last snapshot written (or started from). */
  private snapshotSeq = 0;
  /** The seq the document was opened from (its newest snapshot or checkpoint). */
  readonly startedFrom: number;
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
    /** The journal, checkpoints (seq 0: the canonical save every rebuild can start from) and names. */
    storage: DocStorage;
    /** A permanent checkpoint every this many groups (default 200). */
    checkpointEvery?: number;
    /** The current seq of another open document, for groups that name their source (undefined if
     *  that document is unknown or not open). */
    seqOf?: (doc: string) => number | undefined;
    log?: (msg: string) => void;
  }) {
    this.seqOf = opts.seqOf ?? (() => undefined);
    this.core = opts.core;
    this.model = opts.model ?? new BoardModel(opts.core, opts.pro);
    this.id = opts.id;
    this.name = opts.name;
    this.jobs = opts.jobs;
    this.uploadPro = this.proNow = opts.pro;
    this.storage = opts.storage;
    this.projectFiles = opts.storage.projectFiles ?? new MemoryProjectFileStore();
    this.checkpointEvery = Math.max(1, Math.floor(opts.checkpointEvery ?? 200));
    this.log = opts.log ?? console.log;

    // Start from the newest save the journal reaches (the start-up snapshot, else the newest
    // checkpoint), then replay the groups after it
    const { journal, checkpoints } = this.storage;
    const last = journal.last;
    // A project file recorded for a group the journal does not have (a crash between the two writes)
    for (const s of [...this.projectFiles.seqs()]) if (s > last) this.projectFiles.remove(s);
    const snap = checkpoints.latest();
    const cp = checkpointAtOrBelow(checkpoints.seqs(), last);
    const start = snap && snap.seq <= last && snap.seq >= cp ? { seq: snap.seq, data: snap.data() } : { seq: cp, data: checkpoints.read(cp) };
    this.proNow = this.proAt(start.seq);
    this.h = this.model.load(start.data, this.name, this.proNow);
    this.seq = start.seq;
    try {
      this.replay(this.h, start.seq, last, (e) => {
        this.seq = e.seq;
        this.lastGid = e.gid;
        if (this.changesProject(e.ops)) this.proNow = this.keepProjectFile(e.seq, this.h);
      });
    } catch (e) {
      this.model.free(this.h);
      throw e;
    }
    if (start.seq === last && last > 0) this.lastGid = journal.get(last)?.gid ?? null;
    // Opened from a snapshot that falls on a checkpoint's seq: it is that checkpoint
    if (start.seq > 0 && start.seq % this.checkpointEvery === 0 && !checkpoints.seqs().includes(start.seq))
      this.keepCheckpoint(start.seq, () => start.data);
    this.recentFrom = this.seq;
    this.snapshotSeq = start.seq;
    this.startedFrom = start.seq;
  }

  /** A board's project file now (the upload's until a group changes it); null for a schematic, whose
   *  save holds its own. */
  get pro(): Uint8Array | null {
    return this.proNow;
  }

  /** Does a group of these ops set a board's project file? */
  private changesProject(ops: { kiid: string }[]) {
    return this.model.kind === "board" && ops.some((o) => o.kiid === PROJECT_FILE_KIID);
  }

  /** A board's project file at @a seq: the newest one recorded at or below it, else the upload's. */
  private proAt(seq: number): Uint8Array | null {
    if (this.model.kind !== "board") return null;
    const at = checkpointAtOrBelow([0, ...this.projectFiles.seqs()], seq);
    return at > 0 ? this.projectFiles.read(at) : this.uploadPro;
  }

  /** Record the project file of the board in @a h as the one from @a seq on; returns it. */
  private keepProjectFile(seq: number, h: number) {
    const state = this.model.stateOf(h, PROJECT_FILE_KIID);
    if (!state) throw new Error(`${this.id}: no project file after seq ${seq}`);
    const data = Uint8Array.from(Buffer.from(state.state, "base64"));
    this.projectFiles.write(seq, data);
    return data;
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

  /**
   * Apply the journal's groups after @a from up to @a to onto @a h, calling @a each after each one.
   * A checkpoint is kept at every multiple of checkpointEvery that has none yet, so documents from
   * before checkpoints get theirs the first time a rebuild passes there.
   */
  private replay(h: number, from: number, to: number, each?: (e: JournalEntry) => void) {
    const have = new Set(this.storage.checkpoints.seqs());
    for (const e of this.storage.journal.range(from, to)) {
      const r = JSON.parse(this.model.apply(h, JSON.stringify(e.ops), false)) as { ok: boolean; error?: string };
      if (!r.ok) throw new Error(`${this.id}: journal replay failed at seq ${e.seq}: ${r.error}`);
      each?.(e);
      if (e.seq % this.checkpointEvery === 0 && !have.has(e.seq)) this.keepCheckpoint(e.seq, () => this.model.save(h));
    }
  }

  private keepCheckpoint(seq: number, save: () => Uint8Array) {
    try {
      this.storage.checkpoints.write(seq, save());
    } catch (e) {
      this.log(`${this.id}: checkpoint at seq ${seq} failed: ${e}`);
    }
  }

  /** The document at @a seq in a new handle (the caller frees it): the nearest save at or below it,
   *  then the journal from there. */
  private rebuild(seq: number) {
    const cps = this.storage.checkpoints;
    const snap = cps.latest();
    let from = checkpointAtOrBelow(cps.seqs(), seq);
    let data: Uint8Array;
    if (snap && snap.seq <= seq && snap.seq > from) {
      from = snap.seq;
      data = snap.data();
    } else data = cps.read(from);
    const h = this.model.load(data, `${this.name}-at-${seq}`, this.proAt(from));
    try {
      this.replay(h, from, seq);
    } catch (e) {
      this.model.free(h);
      throw e;
    }
    return h;
  }

  /** The board as KiCad's formatter writes it now, if it changed since the last snapshot. */
  takeSnapshot(): { seq: number; data: Uint8Array } | null {
    if (this.seq === this.snapshotSeq) return null;
    const snap = { seq: this.seq, data: this.model.save(this.h) };
    this.snapshotSeq = snap.seq;
    return snap;
  }

  /** Write the start-up snapshot if the document changed since the last one (false: it had not). */
  writeSnapshot() {
    const snap = this.takeSnapshot();
    if (!snap) return false;
    this.storage.checkpoints.writeLatest(snap.seq, snap.data);
    return true;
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

  /** The groups after @a after (up to the current seq), from the recent window and the journal. */
  private *groupsAfter(after: number): Iterable<RecentGroup> {
    if (after < this.recentFrom)
      for (const e of this.storage.journal.range(after, this.recentFrom))
        yield { seq: e.seq, gid: e.gid, clientId: e.clientId, kiids: e.ops.map((o) => o.kiid) };
    for (const g of this.recent) if (g.seq > after) yield g;
  }

  /** The gid of the group at @a seq (null at 0). */
  private gidAt(seq: number): string | null | undefined {
    if (seq === 0) return null;
    if (seq === this.seq) return this.lastGid;
    if (seq > this.recentFrom) return this.recent[seq - this.recentFrom - 1]?.gid;
    return this.storage.journal.get(seq)?.gid;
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
      gid: this.lastGid,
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

  /** Is @a r a point in this document's history (the same group at the same seq)? */
  private resumable(r: ResumeFrom) {
    if (!Number.isInteger(r.seq) || r.seq < 0 || r.seq > this.seq || !Array.isArray(r.pending)) return false;
    return this.gidAt(r.seq) === r.gid;
  }

  /** What a client at @a r needs to be at the current seq. */
  private catchUp(r: ResumeFrom) {
    const changed = new Set<string>();
    const sequenced = new Set<string>();
    for (const g of this.groupsAfter(r.seq)) {
      sequenced.add(g.gid);
      for (const k of g.kiids) changed.add(k);
    }
    const items: CanonicalOp[] = [];
    for (const kiid of changed) {
      const now = this.model.stateOf(this.h, kiid);
      items.push(
        now
          ? { kind: "modify", kiid, state: now.state, ...(now.parent ? { parent: now.parent } : {}), ...(now.files ? { files: now.files } : {}) }
          : { kind: "remove", kiid },
      );
    }
    return { accepted: r.pending.filter((g) => sequenced.has(g)), items };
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

  /** Translate a client's captured ops into what the server applies (see the rules at the top).
   *  @a others: the items another client changed after the group's baseSeq. */
  private plan(ops: CapturedOp[], others: Set<string>) {
    const merged: string[] = [];
    const apply: ApplyOp[] = ops.map((op): ApplyOp => {
      if (op.kind === "remove") return { kind: "remove", kiid: op.kiid };
      if (!op.after) throw new Error(`${op.kind} ${op.kiid} without an after-state`);
      if (op.kind === "add")
        return { kind: "add", kiid: op.kiid, state: op.after, ...(op.parent ? { parent: op.parent } : {}), ...(op.files ? { files: op.files } : {}) };
      if (others.has(op.kiid) && op.complete && op.props?.length) {
        merged.push(op.kiid);
        return { kind: "props", kiid: op.kiid, state: op.after, props: op.props };
      }
      return { kind: "modify", kiid: op.kiid, state: op.after };
    });
    return { apply, merged };
  }

  private applyGroup(c: Client, msg: Extract<ClientMessage, { t: "ops" }>) {
    const t0 = performance.now();
    const baseSeq = Number.isInteger(msg.baseSeq) ? Math.max(0, Math.min(msg.baseSeq, this.seq)) : this.seq;
    // What others changed since the group's base (the concurrency rule), and whether it was already
    // sequenced (resent after a reconnect: the resume told the client so)
    const others = new Set<string>();
    for (const g of this.groupsAfter(baseSeq)) {
      if (g.gid === msg.gid) return;
      if (g.clientId !== c.peer.clientId) for (const k of g.kiids) others.add(k);
    }
    const reject = (error: string) => {
      this.stats.rejected++;
      this.send(c, { t: "reject", gid: msg.gid, seq: this.seq, error });
    };
    // A group computed from another document's state can only name a state that document has had;
    // a restore names one of this document's own seqs
    if (msg.source) {
      const now = msg.source.doc === this.id ? this.seq : this.seqOf(msg.source.doc);
      if (!Number.isInteger(msg.source.seq) || msg.source.seq < 0) return reject(`bad source seq ${msg.source.seq}`);
      if (now !== undefined && msg.source.seq > now) return reject(`${msg.source.doc} has no seq ${msg.source.seq} yet`);
    }
    let planned: ReturnType<DocSession["plan"]>;
    try {
      planned = this.plan(msg.ops, others);
    } catch (e) {
      return reject(String(e));
    }
    const r = JSON.parse(this.model.apply(this.h, JSON.stringify(planned.apply), true)) as {
      ok: boolean;
      error?: string;
      ops?: CapturedOp[];
    };
    if (!r.ok) return reject(r.error ?? "rejected");
    const seq = this.seq + 1;
    const canonical = canonicalOps(r.ops ?? []);
    const entry: JournalEntry = {
      seq,
      gid: msg.gid,
      clientId: c.peer.clientId,
      author: c.peer.name,
      baseSeq: msg.baseSeq,
      at: Date.now(),
      ops: planned.apply,
      summary: summaryOf(this.id, msg.ops, { source: msg.source }),
    };
    if (msg.source) entry.source = msg.source;
    this.record(entry, canonical);
    const applyMs = performance.now() - t0;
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
      author: entry.author,
      at: entry.at,
      summary: entry.summary,
    });
    this.checkpointDue();
  }

  /** An accepted group: journaled, in the recent window, the document at its seq. */
  private record(entry: JournalEntry, canonical: CanonicalOp[]) {
    this.storage.journal.append(entry);
    if (this.changesProject(canonical)) this.proNow = this.keepProjectFile(entry.seq, this.h);
    this.seq = entry.seq;
    this.lastGid = entry.gid;
    this.lastChange = entry.at;
    this.recent.push({ seq: entry.seq, gid: entry.gid, clientId: entry.clientId, kiids: canonical.map((o) => o.kiid) });
    if (this.recent.length > RECENT_GROUPS) this.recentFrom = this.recent.shift()!.seq;
    this.stats.groups++;
  }

  /** A permanent checkpoint at every multiple of checkpointEvery (after the group is broadcast). */
  private checkpointDue() {
    if (this.seq % this.checkpointEvery === 0) this.keepCheckpoint(this.seq, () => this.model.save(this.h));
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
        const applied = ops.length ? this.applyServerGroup(`fill-${jid}`, ops, FILL_AUTHOR) : { ok: true as const, seq };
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

  /** Apply ops the server itself makes (job results, imported files) as one sequenced, journaled,
   *  broadcast group, labelled @a author in the history; @a source: what it was computed from. */
  private applyServerGroup(
    gid: string,
    ops: ApplyOp[],
    author: string,
    source?: OpSource,
  ): { ok: true; seq: number; summary: string } | { ok: false; error: string } {
    if (this.closed) return { ok: false, error: `${this.id} is closed` };
    const t0 = performance.now();
    const r = JSON.parse(this.model.apply(this.h, JSON.stringify(ops), true)) as { ok: boolean; error?: string; ops?: CapturedOp[] };
    if (!r.ok) return { ok: false, error: r.error ?? "rejected" };
    const seq = this.seq + 1;
    const canonical = canonicalOps(r.ops ?? []);
    const entry: JournalEntry = {
      seq,
      gid,
      clientId: "server",
      author,
      baseSeq: seq - 1,
      at: Date.now(),
      ops,
      summary: summaryOf(this.id, r.ops ?? [], { fill: gid.startsWith("fill-"), source }),
    };
    if (source) entry.source = source;
    this.record(entry, canonical);
    this.broadcast({
      t: "ops",
      seq,
      gid,
      clientId: "server",
      baseSeq: seq - 1,
      ops: canonical,
      sentAt: Date.now(),
      applyMs: performance.now() - t0,
      source,
      author,
      at: entry.at,
      summary: entry.summary,
    });
    this.checkpointDue();
    return { ok: true, seq, summary: entry.summary ?? "" };
  }

  // ---- Imports (B3a: projects.ts importFiles)

  /**
   * Apply an import's ops (computed against this document at @a at) as one server group by
   * @a author, naming what it came from (@a source, e.g. {doc: "import:<project>", seq: 3, what:
   * "Update files (ESP-XB2@9e93807)"}). Refused, nothing changed, when the document moved on since
   * @a at or the ops do not apply.
   */
  applyImport(at: number, ops: ApplyOp[], author: string, source: OpSource) {
    if (this.seq !== at) return { ok: false as const, error: `the document changed meanwhile (seq ${at} -> ${this.seq})` };
    return this.applyServerGroup(`import-${source.doc}-${source.seq}`, ops, author, source);
  }

  /** The document now in a new handle of the core (the caller frees it with model.free). */
  copyNow(name = `${this.name}-copy`) {
    if (this.closed) throw new Error(`${this.id} is closed`);
    return this.model.load(this.model.save(this.h), name, this.proNow);
  }

  /** What changed after @a base: each version (seq, who, when, what) and every item it touched. */
  changesSince(base: number) {
    const kiids = new Set<string>();
    const versions: { seq: number; author: string | null; at: number; summary: string }[] = [];
    for (const e of this.storage.journal.range(base, this.seq)) {
      for (const o of e.ops) kiids.add(o.kiid);
      versions.push({ seq: e.seq, author: e.author ?? null, at: e.at, summary: e.summary ?? summaryOf(this.id, e.ops, { source: e.source }) });
    }
    return { versions, kiids };
  }

  /** The project's files changed outside this document (an import): open pages reload them. */
  filesChanged(change: { import: number; files: string[]; by: string }) {
    if (!this.closed) this.broadcast({ t: "files", ...change });
  }

  /** The board as KiCad's formatter writes it now, or as it was at an earlier @a seq. */
  save(seq = this.seq): { seq: number; data: Uint8Array } {
    if (this.closed) throw new Error(`${this.id} is closed`);
    if (seq === this.seq) return { seq, data: this.model.save(this.h) };
    if (!Number.isInteger(seq) || seq < 0 || seq > this.seq) throw new Error(`no seq ${seq} (document at ${this.seq})`);
    const h = this.rebuild(seq);
    try {
      return { seq, data: this.model.save(h) };
    } finally {
      this.model.free(h);
    }
  }

  // ---- History (B1)

  /**
   * A page of the history, newest first: the versions before @a before (default: all, from the
   * current seq), at most @a limit; `next` is the `before` of the following page (null: this page
   * reaches seq 1). Every named version comes with each page.
   */
  history(before?: number, limit = 50) {
    const top = before === undefined || !Number.isFinite(before) ? this.seq : Math.max(0, Math.min(this.seq, Math.floor(before) - 1));
    const n = Math.max(1, Math.min(500, Math.floor(limit) || 50));
    const from = Math.max(0, top - n);
    const named = this.storage.names.list();
    const byName = new Map(named.map((v) => [v.seq, v]));
    const versions: VersionInfo[] = [];
    for (const e of this.storage.journal.range(from, top)) versions.push(versionOf(this.id, e, byName));
    versions.reverse();
    return { doc: this.id, seq: this.seq, versions, next: from > 0 ? from + 1 : null, names: named, checkpointEvery: this.checkpointEvery };
  }

  names(): VersionName[] {
    return this.storage.names.list();
  }

  /** Name (or rename) version @a seq; everyone with the document open gets the new list. */
  nameVersion(seq: number, name: string, by: string) {
    if (!Number.isInteger(seq) || seq < 0 || seq > this.seq) throw Object.assign(new Error(`no seq ${seq} (document at ${this.seq})`), { status: 400 });
    const clean = name.replace(/\s+/g, " ").trim();
    if (!clean) throw Object.assign(new Error("a version name cannot be empty"), { status: 400 });
    if (clean.length > MAX_NAME) throw Object.assign(new Error(`a version name has at most ${MAX_NAME} characters`), { status: 400 });
    const v: VersionName = { seq, name: clean, by: by.trim().slice(0, 64) || "someone", at: Date.now() };
    this.storage.names.set(v);
    this.broadcast({ t: "names", names: this.names() });
    return v;
  }

  /** Remove version @a seq's name; false if it had none. */
  unnameVersion(seq: number) {
    const removed = this.storage.names.remove(seq);
    if (removed) this.broadcast({ t: "names", names: this.names() });
    return removed;
  }

  /**
   * What restoring version @a target takes: the ops that set every item changed since then back to
   * its state at @a target, against the document now (@a seq in the answer). Only items the journal
   * says changed after @a target can differ. The client applies them as one group of its own
   * (source: {doc, seq: target, what: "Restore"}), in one commit: KiCad's commit gives tracks the net
   * of the pads they end up on, so applying them one at a time could leave a track on a net it never
   * had at @a target.
   */
  restoreOps(target: number): { seq: number; target: number; ops: ApplyOp[] } {
    if (this.closed) throw new Error(`${this.id} is closed`);
    if (!Number.isInteger(target) || target < 0 || target > this.seq)
      throw Object.assign(new Error(`no seq ${target} (document at ${this.seq})`), { status: 400 });
    if (target === this.seq) return { seq: this.seq, target, ops: [] };
    const changed = new Set<string>();
    for (const g of this.groupsAfter(target)) for (const k of g.kiids) changed.add(k);
    const then = this.rebuild(target);
    let scratch = 0;
    try {
      const opFor = (kiid: string, now: ReturnType<DocModel["stateOf"]>): ApplyOp | null => {
        const state = this.model.stateOf(then, kiid);
        if ((now?.state ?? null) === (state?.state ?? null)) return null;
        if (!state) return { kind: "remove", kiid };
        if (!now) return { kind: "add", kiid, state: state.state, ...(state.parent ? { parent: state.parent } : {}), ...(state.files ? { files: state.files } : {}) };
        return { kind: "modify", kiid, state: state.state };
      };
      let ops = [...changed].flatMap((kiid) => opFor(kiid, this.model.stateOf(this.h, kiid)) ?? []);
      // A schematic sheet's add or remove carries its files, and with them the items in them: the
      // sheets go first, and an item a sheet already brings back (or takes away) is left out
      if (ops.some((o) => "files" in o || this.model.stateOf(this.h, o.kiid)?.files)) {
        const sheets = ops.filter((o) => "files" in o || this.model.stateOf(this.h, o.kiid)?.files);
        scratch = this.model.load(this.model.save(this.h), `${this.name}-restore`);
        const r = JSON.parse(this.model.apply(scratch, JSON.stringify(sheets), false)) as { ok: boolean; error?: string };
        if (!r.ok) throw new Error(`restoring version ${target}: ${r.error}`);
        const kept = new Set(sheets.map((o) => o.kiid));
        ops = [...sheets, ...ops.filter((o) => !kept.has(o.kiid) && opFor(o.kiid, this.model.stateOf(scratch, o.kiid)))];
        this.model.free(scratch);
        scratch = 0;
      }
      // The ops must apply as one commit to the document as it is
      scratch = this.model.load(this.model.save(this.h), `${this.name}-restore`);
      const r = JSON.parse(this.model.apply(scratch, JSON.stringify(ops), false)) as { ok: boolean; error?: string };
      if (!r.ok) throw new Error(`restoring version ${target}: ${r.error}`);
      return { seq: this.seq, target, ops };
    } finally {
      this.model.free(then);
      if (scratch) this.model.free(scratch);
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
