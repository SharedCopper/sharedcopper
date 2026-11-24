// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The client end of live collaboration (docs/design/collab-protocol.md):
//
//  - local edits run in the core first (optimistic, 0 ms) and are sent as one op group per commit,
//    tagged with the last server seq applied here (baseSeq)
//  - server op groups are applied through the core (no local undo entry); items this client has
//    pending edits on are rebased: set to the server's state, then the pending edits re-applied
//    on top (per property when the edit's property list is complete)
//  - a rejected group is rolled back to the last server-confirmed state of its items
//  - undo/redo cover this client's own groups only, as inverse ops against the current state
//  - presence (cursor, selection, drag preview) and job results are relayed by the server
//
// Every core interaction goes through one queue, so server messages, local edits and undo never
// interleave inside the core.
//
// One session per document: a board (the core's board, kicadweb.collab.v1.*) or a project's
// schematic (the core's schematic, kicadweb.schcollab.v1.*: every sheet of the project in one
// document, each op naming its sheet file as "parent"). The rules are the same.

import type { CoreClient } from "../client";
import type { EditResult } from "../protocol";
import type {
  ApplyOp,
  CanonicalOp,
  CapturedOp,
  ClientMessage,
  DrcResult,
  Peer,
  PresenceState,
  ServerMessage,
} from "./protocol";

interface PendingGroup {
  gid: string;
  baseSeq: number;
  ops: CapturedOp[];
  sentAt: number;
  /** Where the group came from, so a rejection can drop it from the right stack. */
  origin: "edit" | "undo" | "redo";
}

export interface RemotePeer extends Peer {
  presence: PresenceState;
}

export interface LatencySample {
  seq: number;
  kind: "peer" | "ack";
  /** commit on the sender -> applied in this client's core (peer) / server echo received (ack), ms */
  ms: number;
  /** server validate + apply time, ms */
  serverMs: number;
  /** time to apply in this client's core, ms */
  applyMs: number;
  ops: number;
}

export interface JobState {
  jid: string;
  status: "running" | "done" | "error";
  by: string;
  seq: number;
  error?: string;
}

type Listener = () => void;

const uid = () => crypto.randomUUID();

/** An op's sheet file, for an add (schematic documents; boards have none). */
const parentOf = (op: { parent?: string }) => (op.parent ? { parent: op.parent } : {});

/** The core requests of a document kind. */
const API = {
  board: { apply: "kicadweb.collab.v1.Apply", stateOf: "kicadweb.collab.v1.StateOf" },
  schematic: { apply: "kicadweb.schcollab.v1.Apply", stateOf: "kicadweb.schcollab.v1.StateOf" },
} as const;

/** Inverse of an op, against whatever the item is now (see "Undo" in the design doc). */
function inverse(op: CapturedOp, exists: boolean): ApplyOp | null {
  switch (op.kind) {
    case "add":
      return exists ? { kind: "remove", kiid: op.kiid } : null;
    case "remove":
      return !exists && op.before ? { kind: "add", kiid: op.kiid, state: op.before, ...parentOf(op) } : null;
    case "modify":
      if (!exists || !op.before) return null;
      // Only the properties this op changed go back, so other users' later edits of other
      // properties of the same item survive; without a complete property list, the whole item.
      return op.complete && op.props?.length
        ? { kind: "props", kiid: op.kiid, state: op.before, props: op.props }
        : { kind: "modify", kiid: op.kiid, state: op.before };
  }
}

export class CollabSession {
  readonly clientId = uid();
  readonly doc: string;
  /** Which of the core's documents this session edits. */
  readonly kind: "board" | "schematic";
  private readonly api: (typeof API)["board" | "schematic"];
  readonly name: string;
  readonly color: string;
  serverSeq = 0;
  connected = false;
  peers = new Map<string, RemotePeer>();
  drc: DrcResult | null = null;
  job: JobState | null = null;
  fillJob: (JobState & { fill?: { seq: number; zones: number; changed: number; ms: number } }) | null = null;
  /** Everything measured, for the status bar and the tests. */
  readonly latencies: LatencySample[] = [];
  readonly log: string[] = [];
  readonly rejected: { gid: string; error: string }[] = [];
  /** The ops of this client's last local commit (tests). */
  lastOps: CapturedOp[] = [];

  private ws: WebSocket | null = null;
  private readonly core: CoreClient;
  private queue: Promise<unknown> = Promise.resolve();
  private pending: PendingGroup[] = [];
  /** Server-confirmed state of each item a pending group touches (null: absent), and its sheet file. */
  private readonly confirmed = new Map<string, string | null>();
  private readonly parents = new Map<string, string>();
  private readonly undoStack: CapturedOp[][] = [];
  private readonly redoStack: CapturedOp[][] = [];
  private readonly listeners = new Set<Listener>();
  private dragging = false;
  private deferred: ServerMessage[] = [];
  /** Test hook: hold outgoing op groups (to make two clients' edits concurrent on purpose). */
  private holding = false;
  private held: ClientMessage[] = [];
  private welcomeResolve: ((w: Extract<ServerMessage, { t: "welcome" }>) => void) | null = null;
  private readonly waiters = new Map<string, (m: ServerMessage) => void>();

  constructor(core: CoreClient, opts: { doc: string; name: string; color: string; kind?: "board" | "schematic" }) {
    this.core = core;
    this.doc = opts.doc;
    this.kind = opts.kind ?? "board";
    this.api = API[this.kind];
    this.name = opts.name;
    this.color = opts.color;
  }

  /** Connect and wait for the server's snapshot of the document. */
  connect(url: string): Promise<Extract<ServerMessage, { t: "welcome" }>> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      this.welcomeResolve = resolve;
      ws.onopen = () => {
        this.connected = true;
        this.sendNow({ t: "hello", doc: this.doc, clientId: this.clientId, name: this.name, color: this.color });
      };
      ws.onerror = () => reject(new Error(`cannot connect to ${url}`));
      ws.onclose = () => {
        this.connected = false;
        this.changed();
      };
      ws.onmessage = (e) => this.receive(JSON.parse(String(e.data)) as ServerMessage);
    });
  }

  onChange(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private changed() {
    for (const l of this.listeners) l();
  }

  private note(text: string) {
    this.log.push(`${new Date().toISOString()} ${text}`);
    if (this.log.length > 200) this.log.shift();
  }

  private sendNow(msg: ClientMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private send(msg: ClientMessage) {
    if (this.holding && msg.t === "ops") this.held.push(msg);
    else this.sendNow(msg);
  }

  /** Serialize all core work. */
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch((e) => this.note(`error: ${e}`));
    return p;
  }

  /** Run core work in this session's queue: nothing the server sends is applied before it is done
   *  (e.g. loading the document the welcome carried). */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    return this.run(fn);
  }

  get pendingCount() {
    return this.pending.length;
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  // ---------------------------------------------------------------------------------------------
  // Local edits

  /**
   * Record a local commit (ops the core captured) and send it. @a origin "edit" clears the redo
   * stack, as any editor does.
   */
  private commitLocal(ops: CapturedOp[], origin: PendingGroup["origin"]) {
    if (!ops.length) return;
    this.lastOps = ops;
    for (const op of ops) {
      if (!this.confirmed.has(op.kiid)) this.confirmed.set(op.kiid, op.kind === "add" ? null : (op.before ?? null));
      if (op.parent) this.parents.set(op.kiid, op.parent);
    }
    const group: PendingGroup = { gid: uid(), baseSeq: this.serverSeq, ops, sentAt: Date.now(), origin };
    this.pending.push(group);
    if (origin === "redo" || origin === "edit") this.undoStack.push(ops);
    if (origin === "edit") this.redoStack.length = 0;
    if (origin === "undo") this.redoStack.push(ops);
    this.send({ t: "ops", gid: group.gid, baseSeq: group.baseSeq, ops, sentAt: group.sentAt });
    this.note(`${origin}: sent ${ops.map((o) => `${o.kind} ${o.type} ${o.kiid.slice(-8)}${o.props ? ` [${o.props.join(", ")}]` : ""}`).join("; ")} at base ${group.baseSeq}`);
    this.changed();
  }

  /** Run a core edit that returns captured ops, and commit them. */
  edit(fn: () => Promise<EditResult>): Promise<EditResult> {
    return this.run(async () => {
      const r = await fn();
      if (r.ok) this.commitLocal(r.ops, "edit");
      else this.note(`edit refused: ${r.error}`);
      return r;
    });
  }

  /** A drag holds back server ops (applied when it ends) so the dragged items stay put. */
  beginDrag(fn: () => Promise<{ ok: boolean; error?: string }>) {
    return this.run(async () => {
      const r = await fn();
      if (r.ok) this.dragging = true;
      else this.note(`drag refused: ${r.error}`);
      return r;
    });
  }

  endDrag(fn: () => Promise<EditResult | Record<string, never>>) {
    return this.run(async () => {
      const r = await fn();
      this.dragging = false;
      if ("ops" in r && r.ok) this.commitLocal(r.ops, "edit");
      if ("ops" in r && (!r.ok || !r.ops.length)) this.note(`drag ended without a change${r.error ? `: ${r.error}` : ""}`);
      const deferred = this.deferred;
      this.deferred = [];
      for (const m of deferred) await this.handle(m);
      return r;
    });
  }

  undo() {
    return this.run(() => this.invert(this.undoStack, "undo"));
  }

  redo() {
    return this.run(() => this.invert(this.redoStack, "redo"));
  }

  private async invert(stack: CapturedOp[][], origin: "undo" | "redo") {
    const ops = stack.pop();
    if (!ops) return false;
    const apply: ApplyOp[] = [];
    for (const op of [...ops].reverse()) {
      const { state } = await this.core.request(this.api.stateOf, { kiid: op.kiid });
      const inv = inverse(op, state !== null);
      if (inv) apply.push(inv);
      else this.note(`${origin}: nothing to do for ${op.kind} ${op.kiid} (changed by someone else)`);
    }
    if (!apply.length) return false;
    const r = await this.core.request(this.api.apply, { ops: apply, capture: true });
    if (!r.ok) {
      this.note(`${origin} failed: ${r.error}`);
      return false;
    }
    this.commitLocal(r.ops, origin);
    return true;
  }

  // ---------------------------------------------------------------------------------------------
  // Presence, jobs, saves

  presence(state: PresenceState) {
    this.sendNow({ t: "presence", ...state });
  }

  runDrc() {
    this.sendNow({ t: "job", jid: uid(), kind: "drc" });
  }

  /** Fill every zone as a job on the server; the fills arrive as an op group from the server. */
  fillOnServer() {
    this.sendNow({ t: "job", jid: uid(), kind: "fill" });
  }

  /** The board as the server holds it now (KiCad's formatter), with its seq. */
  serverSave(): Promise<{ seq: number; data: Uint8Array }> {
    const rid = uid();
    return new Promise((resolve) => {
      this.waiters.set(rid, (m) => {
        if (m.t === "saved") resolve({ seq: m.seq, data: Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0)) });
      });
      this.sendNow({ t: "save", rid });
    });
  }

  /** Resolves when everything queued so far has been applied and nothing of ours is pending. */
  async settled(timeoutMs = 10000) {
    const t = performance.now();
    while (performance.now() - t < timeoutMs) {
      await this.queue;
      if (!this.pending.length && !this.held.length && !this.dragging) return true;
      await new Promise((r) => setTimeout(r, 10));
    }
    return false;
  }

  hold(on: boolean) {
    this.holding = on;
    if (!on) {
      const held = this.held;
      this.held = [];
      for (const m of held) this.sendNow(m);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Server messages

  private receive(msg: ServerMessage) {
    switch (msg.t) {
      case "welcome":
        this.serverSeq = msg.seq;
        this.drc = msg.lastDrc ?? null;
        for (const p of msg.peers) this.peers.set(p.clientId, { ...p, presence: msg.presence[p.clientId] ?? {} });
        this.welcomeResolve?.(msg);
        this.welcomeResolve = null;
        this.changed();
        return;
      case "presence": {
        const p = this.peers.get(msg.clientId);
        if (p) {
          const { t: _t, clientId: _c, ...state } = msg;
          Object.assign(p.presence, state);
          this.changed();
        }
        return;
      }
      case "peer":
        if (msg.event === "join") this.peers.set(msg.peer.clientId, { ...msg.peer, presence: {} });
        else this.peers.delete(msg.peer.clientId);
        this.changed();
        return;
      case "job":
        if (msg.kind === "fill") {
          this.fillJob = { jid: msg.jid, status: msg.status, by: msg.by, seq: msg.seq, error: msg.error, fill: msg.fill };
          this.changed();
          return;
        }
        this.job = { jid: msg.jid, status: msg.status, by: msg.by, seq: msg.seq, error: msg.error };
        if (msg.status === "done" && msg.result) this.drc = msg.result;
        this.changed();
        return;
      case "saved":
      case "pong":
        this.waiters.get(msg.rid)?.(msg);
        this.waiters.delete(msg.rid);
        return;
      case "error":
        this.note(`server error: ${msg.error}`);
        return;
      case "ops":
      case "reject":
        void this.run(() => (this.dragging ? (this.deferred.push(msg), Promise.resolve()) : this.handle(msg)));
        return;
    }
  }

  private async handle(msg: ServerMessage) {
    if (msg.t === "ops") await this.applyServerOps(msg);
    else if (msg.t === "reject") await this.rejectGroup(msg.gid, msg.error);
    this.changed();
  }

  /** Pending ops (in order) that touch @a kiid. */
  private pendingOn(kiid: string): CapturedOp[] {
    return this.pending.flatMap((g) => g.ops.filter((o) => o.kiid === kiid));
  }

  /** Set an item to a given state (null: absent), whatever it is locally now. */
  private async setTo(kiid: string, state: string | null, parent?: string) {
    const { state: local } = await this.core.request(this.api.stateOf, { kiid });
    if (local === state) return;
    const op: ApplyOp | null =
      state === null
        ? local === null ? null : { kind: "remove", kiid }
        : local === null ? { kind: "add", kiid, state, ...parentOf({ parent }) } : { kind: "modify", kiid, state };
    if (!op) return;
    const r = await this.core.request(this.api.apply, { ops: [op], capture: false });
    if (!r.ok) this.note(`setTo ${kiid} failed: ${r.error}`);
  }

  /** Re-apply this client's pending edits of @a kiid on top of what the item is now. */
  private async reapplyPending(kiid: string) {
    for (const op of this.pendingOn(kiid)) {
      const { state: local } = await this.core.request(this.api.stateOf, { kiid });
      let apply: ApplyOp | null = null;
      if (op.kind === "remove") apply = local !== null ? { kind: "remove", kiid } : null;
      else if (op.kind === "add") apply = local === null && op.after ? { kind: "add", kiid, state: op.after, ...parentOf(op) } : null;
      else if (local !== null && op.after)
        apply = op.complete && op.props?.length
          ? { kind: "props", kiid, state: op.after, props: op.props }
          : { kind: "modify", kiid, state: op.after };
      if (apply) {
        const r = await this.core.request(this.api.apply, { ops: [apply], capture: false });
        if (!r.ok) this.note(`rebase of ${op.kind} ${kiid} failed: ${r.error}`);
      }
    }
  }

  private async applyServerOps(msg: Extract<ServerMessage, { t: "ops" }>) {
    const t = performance.now();
    const own = msg.clientId === this.clientId;
    if (own) {
      const i = this.pending.findIndex((g) => g.gid === msg.gid);
      if (i >= 0) this.pending.splice(i, 1);
    }
    this.serverSeq = msg.seq;

    const direct: ApplyOp[] = [];
    const rebase: CanonicalOp[] = [];
    for (const op of msg.ops) {
      const state = op.kind === "remove" ? null : (op.state ?? null);
      if (this.confirmed.has(op.kiid)) this.confirmed.set(op.kiid, state);
      if (this.pendingOn(op.kiid).length || own) rebase.push(op);
      else if (op.kind === "remove") direct.push({ kind: "remove", kiid: op.kiid });
      else if (op.state && op.kind === "add") direct.push({ kind: "add", kiid: op.kiid, state: op.state, ...parentOf(op) });
      else if (op.state) direct.push({ kind: "modify", kiid: op.kiid, state: op.state });
    }

    // Untouched items: apply the server's result as is, in one commit
    if (direct.length) {
      const r = await this.core.request(this.api.apply, { ops: direct, capture: false });
      if (!r.ok) {
        this.note(`server ops did not apply (${r.error}); applying one by one`);
        for (const op of msg.ops)
          if (!this.pendingOn(op.kiid).length) await this.setTo(op.kiid, op.kind === "remove" ? null : (op.state ?? null), op.parent);
      }
    }

    // Our own echo, or items we have pending edits on: server state, then our pending edits
    for (const op of rebase) {
      await this.setTo(op.kiid, op.kind === "remove" ? null : (op.state ?? null), op.parent);
      await this.reapplyPending(op.kiid);
    }

    this.forgetSettled();
    const applyMs = performance.now() - t;
    this.latencies.push({
      seq: msg.seq,
      kind: own ? "ack" : "peer",
      ms: Date.now() - msg.sentAt,
      serverMs: msg.applyMs,
      applyMs,
      ops: msg.ops.length,
    });
    if (msg.merged?.length) this.note(`seq ${msg.seq}: server merged ${msg.merged.length} op(s) per property`);
  }

  private async rejectGroup(gid: string, error: string) {
    const i = this.pending.findIndex((g) => g.gid === gid);
    if (i < 0) return;
    const [group] = this.pending.splice(i, 1);
    this.rejected.push({ gid, error });
    this.note(`rejected: ${error}`);

    // It never happened: off the undo/redo stack, items back to the server's state + our other edits
    const stack = group.origin === "undo" ? this.redoStack : this.undoStack;
    const at = stack.lastIndexOf(group.ops);
    if (at >= 0) stack.splice(at, 1);
    for (const kiid of new Set(group.ops.map((o) => o.kiid))) {
      if (this.confirmed.has(kiid)) await this.setTo(kiid, this.confirmed.get(kiid) ?? null, this.parents.get(kiid));
      await this.reapplyPending(kiid);
    }
    this.forgetSettled();
  }

  /** Drop confirmed states nothing pending refers to any more. */
  private forgetSettled() {
    for (const kiid of [...this.confirmed.keys()])
      if (!this.pendingOn(kiid).length) {
        this.confirmed.delete(kiid);
        this.parents.delete(kiid);
      }
  }
}
