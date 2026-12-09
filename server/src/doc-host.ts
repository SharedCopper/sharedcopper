// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Where documents run (hosting phase 1; docs/design/seams.md "DocHost"): the host opens a document
// (a board, or a project's schematic) on first use, routes its clients' messages to it, writes its
// snapshots, and closes it: when it is deleted, at shutdown, and once it has been idle (no clients,
// no requests, no running jobs) for a while, so memory follows the documents in use rather than every
// document opened since the start. A closed document reopens on its next use from its snapshot and
// journal, as at start-up: clients reconnect and resume as after a restart.
//
// Everything that uses a document holds a lease on it (acquire() ... release()): an HTTP request, a
// git sync, a WebSocket client for as long as it is connected. A document with a lease is never
// closed for idleness.
//
// LocalDocHost runs every document in this process (a DocSession each, in this process's core). In
// the hosted design (plans/accounts-hosting-parts.md) a Durable Object per document takes its
// WebSocket and requests and drives a container running the core; the container is this server
// with a LocalDocHost, sleeping when its document is idle.

import type { WebSocket } from "ws";
import type { ClientMessage, Peer, ServerMessage } from "../../app/src/collab/protocol.ts";
import { CLOSE_DELETED, type DocSession } from "./session.ts";
import type { DeletedItem } from "./trash.ts";

/** A document in use: release() when done (once). */
export interface DocLease {
  readonly doc: DocSession;
  release(): void;
}

export interface DocHost {
  /** The document, opened if needed and kept open until the lease is released; null if there is no
   *  such document. */
  acquire(id: string): Promise<DocLease | null>;
  /** The document if it is open now (never opens it). */
  peek(id: string): DocSession | undefined;
  /** A client's WebSocket: its hello opens (or finds) the document, if @a gate lets it read it; its messages
   *  go to it. */
  accept(ws: WebSocket, gate: DocGate): void;
  /** Write the snapshot of a document's unsnapshotted edits (before its files move). */
  flush(id: string): void;
  /** The document was deleted: its clients are told @a what and it is closed. */
  drop(id: string, what: DeletedItem): void;
  /** Call @a f with a document's id when it is closed for idleness or deleted. */
  onClose(f: (id: string) => void): void;
  /** Snapshot every changed document and stop. */
  close(): void;
}

/** Who a WebSocket is (its upgrade's session cookie) and what it may do with a document (main.ts, access.ts). */
export interface DocGate {
  /** Who the peer is: the account's name and user id signed in, a name without a user id signed out ("Guest").
   *  Null: the hello's name (a server with no accounts, whose --doc documents anyone may edit). */
  user: { userId?: string; name: string } | null;
  /** What it may do with document @a id: edit ("write"), watch ("read": ops are rejected, no jobs), or nothing
   *  (null: the same answer as for no such document). */
  level(id: string): Promise<"read" | "write" | null>;
}

/** The messages that change a document or run work on it (a watcher's are refused). */
const WRITES = new Set<ClientMessage["t"]>(["ops", "job", "autoroute", "autorouteCancel", "autoroutePlan"]);

/** Holding a lease for the duration of @a f. Null: no such document. */
export async function withDoc<T>(host: DocHost, id: string, f: (doc: DocSession) => T | Promise<T>): Promise<T | null> {
  const lease = await host.acquire(id);
  if (!lease) return null;
  try {
    return await f(lease.doc);
  } finally {
    lease.release();
  }
}

export interface LocalDocHostOptions {
  /** Open a document (null: no such document); called once per opening. */
  open: (id: string) => Promise<DocSession | null>;
  /** What took a document that is in the trash, if it is (a page still open on it is told so). */
  deleted: (id: string) => DeletedItem | null;
  /** The server's source commit, sent to clients in the welcome. */
  revision: string | null;
  /** Snapshot a document after this many groups since the last one... */
  snapshotEvery: number;
  /** ...or when a changed document has had no snapshot for this long (ms). */
  snapshotIntervalMs: number;
  /** Close a document idle this long (ms); 0: never. */
  idleMs: number;
  log?: (msg: string) => void;
}

interface Entry {
  doc: DocSession;
  leases: number;
  /** When the last lease was released (or the document opened), ms. */
  lastUsed: number;
  /** When its last snapshot was written (or it opened), ms. */
  snapshotAt: number;
  /** A document from the command line (--doc): in memory, never closed for idleness. */
  pinned: boolean;
}

export class LocalDocHost implements DocHost {
  private readonly opts: LocalDocHostOptions;
  private readonly log: (msg: string) => void;
  private readonly docs = new Map<string, Entry>();
  private readonly opening = new Map<string, Promise<Entry | null>>();
  private readonly closeListeners: ((id: string) => void)[] = [];
  private readonly timer: NodeJS.Timeout;
  readonly stats = { opened: 0, closedIdle: 0 };

  constructor(opts: LocalDocHostOptions) {
    if (!(opts.idleMs >= 0)) throw new Error(`idleMs must be 0 or more (got ${opts.idleMs})`);
    this.opts = opts;
    this.log = opts.log ?? console.log;
    const every = Math.min(opts.snapshotIntervalMs, opts.idleMs || Infinity, 10_000);
    this.timer = setInterval(() => this.tick(), Math.max(250, every));
    this.timer.unref();
  }

  /** A document that lives in memory for the whole run (the command line's --doc). */
  pin(id: string, doc: DocSession) {
    this.docs.set(id, { doc, leases: 0, lastUsed: Date.now(), snapshotAt: Date.now(), pinned: true });
  }

  /** The open documents' ids. */
  openIds() {
    return [...this.docs.keys()];
  }

  peek(id: string) {
    return this.docs.get(id)?.doc;
  }

  async acquire(id: string): Promise<DocLease | null> {
    for (;;) {
      const open = this.docs.get(id);
      if (open) return this.lease(open);
      let p = this.opening.get(id);
      if (!p) {
        p = this.openEntry(id);
        this.opening.set(id, p);
        void p.finally(() => this.opening.delete(id)).catch(() => undefined);
      }
      const e = await p;
      if (!e) return null;
      // Closed again before this continuation ran (deleted meanwhile): open it again, or find it gone
      if (this.docs.get(id) === e) return this.lease(e);
    }
  }

  private async openEntry(id: string): Promise<Entry | null> {
    const doc = await this.opts.open(id);
    if (!doc) return null;
    const now = Date.now();
    const e: Entry = { doc, leases: 0, lastUsed: now, snapshotAt: now, pinned: false };
    this.docs.set(id, e);
    this.stats.opened++;
    return e;
  }

  private lease(e: Entry): DocLease {
    e.leases++;
    let held = true;
    return {
      doc: e.doc,
      release: () => {
        if (!held) return;
        held = false;
        e.leases--;
        e.lastUsed = Date.now();
      },
    };
  }

  accept(ws: WebSocket, gate: DocGate) {
    let lease: DocLease | null = null;
    let client: ReturnType<DocSession["join"]> | null = null;
    let closed = false;
    let readOnly = true;
    // Messages in order, the ones after the hello waiting for the document to open
    let queue: Promise<void> = Promise.resolve();
    const send = (msg: ServerMessage | { t: "error"; error: string }) => ws.send(JSON.stringify(msg));

    const hello = async (msg: Extract<ClientMessage, { t: "hello" }>) => {
      if (lease) return send({ t: "error", error: "already joined: one hello per connection" });
      // (Before opening it: a document they can't read is the same as none, and isn't opened for them)
      const level = await gate.level(String(msg.doc));
      if (!level) return send({ t: "error", error: `no document ${msg.doc}` });
      readOnly = level !== "write";
      let l: DocLease | null;
      try {
        l = await this.acquire(String(msg.doc));
      } catch (e) {
        return send({ t: "error", error: `cannot open ${msg.doc}: ${e}` });
      }
      if (!l) {
        // A page still open on a deleted document (it missed the notice): tell it, so it stops
        const what = this.opts.deleted(String(msg.doc));
        if (!what) return send({ t: "error", error: `no document ${msg.doc}` });
        send({ t: "deleted", doc: msg.doc, what });
        return ws.close(CLOSE_DELETED, "document deleted");
      }
      if (closed) return l.release();
      lease = l;
      const peer: Peer = {
        clientId: String(msg.clientId).slice(0, 64),
        // Signed in: who the account is, not what the page typed
        name: (gate.user?.name ?? String(msg.name)).slice(0, 64),
        color: /^#[0-9a-f]{3,8}$/i.test(msg.color) ? msg.color : "#888888",
        ...(gate.user?.userId ? { userId: gate.user.userId } : {}),
      };
      client = l.doc.join(ws, peer, { resume: msg.resume, revision: this.opts.revision, readOnly });
    };

    const handle = async (msg: ClientMessage) => {
      if (msg.t === "hello") return hello(msg);
      if (!lease || !client) return send({ t: "error", error: "say hello first" });
      if (readOnly && WRITES.has(msg.t)) {
        const error = "read only: you can view this document but not change it";
        // (A group gets its reject, which the page rolls back as any other)
        if (msg.t === "ops") return send({ t: "reject", gid: msg.gid, seq: lease.doc.seq, error });
        return send({ t: "error", error });
      }
      try {
        lease.doc.handle(client, msg);
      } catch (e) {
        send({ t: "error", error: String(e) });
      }
    };

    ws.on("message", (data) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(String(data)) as ClientMessage;
      } catch {
        return send({ t: "error", error: "bad JSON" });
      }
      queue = queue.then(() => handle(msg)).catch((e) => this.log(`collab: ${(e as Error).stack ?? e}`));
    });
    ws.on("close", () => {
      closed = true;
      void queue.then(() => {
        if (lease && client) lease.doc.leave(client);
        lease?.release();
      });
    });
  }

  flush(id: string) {
    const e = this.docs.get(id);
    if (!e?.doc.groupsSinceSnapshot) return;
    try {
      this.writeSnapshot(e);
    } catch (err) {
      this.log(`${id}: snapshot failed: ${err}`);
    }
  }

  drop(id: string, what: DeletedItem) {
    const e = this.docs.get(id);
    if (!e) return;
    this.docs.delete(id);
    e.doc.deleted(what);
    for (const f of this.closeListeners) f(id);
  }

  onClose(f: (id: string) => void) {
    this.closeListeners.push(f);
  }

  private writeSnapshot(e: Entry) {
    if (e.doc.writeSnapshot()) e.snapshotAt = Date.now();
  }

  /** Every few seconds: the snapshots that are due, then the documents idle long enough to close. */
  private tick() {
    this.snapshotDue(false);
    if (this.opts.idleMs) this.closeIdle(Date.now());
  }

  /** Snapshot the documents that are due (or, with @a all, every changed one). */
  snapshotDue(all: boolean) {
    const now = Date.now();
    for (const [id, e] of this.docs) {
      const n = e.doc.groupsSinceSnapshot;
      if (!n) continue;
      if (all || n >= this.opts.snapshotEvery || now - e.snapshotAt >= this.opts.snapshotIntervalMs) {
        try {
          this.writeSnapshot(e);
        } catch (err) {
          this.log(`${id}: snapshot failed: ${err}`);
        }
      }
    }
  }

  /** How long a document has been idle (ms), or null while it is in use. */
  private idleFor(e: Entry, now: number) {
    if (e.pinned || e.leases || e.doc.clientCount || e.doc.jobsRunning) return null;
    return now - Math.max(e.lastUsed, e.doc.lastJobEnd);
  }

  /** Close the documents idle at least idleMs at @a now: each one's snapshot first (a document whose
   *  snapshot fails stays open, and is tried again next time). Returns the ids closed. */
  closeIdle(now = Date.now(), idleMs = this.opts.idleMs) {
    const closed: string[] = [];
    for (const [id, e] of [...this.docs]) {
      const idle = this.idleFor(e, now);
      if (idle === null || idle < idleMs) continue;
      try {
        if (e.doc.groupsSinceSnapshot) this.writeSnapshot(e);
      } catch (err) {
        this.log(`${id}: idle for ${Math.round(idle / 1000)} s, but its snapshot failed, so it stays open: ${err}`);
        continue;
      }
      this.docs.delete(id);
      e.doc.close();
      this.stats.closedIdle++;
      for (const f of this.closeListeners) f(id);
      closed.push(id);
      this.log(`${id}: closed after ${Math.round(idle / 1000)} s idle, at seq ${e.doc.seq} (${this.docs.size} document(s) open)`);
    }
    return closed;
  }

  close() {
    clearInterval(this.timer);
    this.snapshotDue(true);
  }
}
