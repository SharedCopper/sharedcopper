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
// A connection's access is decided at its hello and decided again whenever it may have changed (recheck: a role,
// a membership, a session, the repo's visibility): one that may now only watch is told so and its edits refused,
// one that may no longer read is told why and closed.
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
  /** The documents open in a page now (a client connected), for the open-documents quota (quotas.ts). */
  inUse(): string[];
  /** A client's WebSocket: its hello opens (or finds) the document, if @a gate lets it read it; its messages
   *  go to it. */
  accept(ws: WebSocket, gate: DocGate): void;
  /** Write the snapshot of a document's unsnapshotted edits (before its files move). */
  flush(id: string): void;
  /** The document was deleted: its clients are told @a what and it is closed. */
  drop(id: string, what: DeletedItem): void;
  /** What the document opens with changed: it's closed, and its clients open it again as they reconnect. */
  reopen(id: string): void;
  /**
   * Access may have changed for the connections @a match picks (by document and who): each is checked again
   * (DocGate.recheck) and made watch-only, allowed to edit again, or closed. Resolves once every check is done.
   */
  recheck(match: (docId: string, user: DocGate["user"]) => boolean | Promise<boolean>): Promise<void>;
  /** Call @a f with a document's id when it is closed for idleness or deleted. */
  onClose(f: (id: string) => void): void;
  /** Call @a f with a document's id and new seq after each change accepted on it (an edit, an import's group). */
  onChange(f: (id: string, seq: number) => void): void;
  /** Call @a f with a document's id when somebody has opened it. */
  onJoin(f: (id: string) => void): void;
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
  /** The same, asked again while connected (who the peer is may have changed too: signed out, a session revoked).
   *  No level: @a reason says why, for the page to show. */
  recheck(id: string): Promise<{ level: "read" | "write" | null; reason?: string }>;
  /** Whether this page may open document @a id now (quotas.ts open documents): null if so, otherwise why not, for the
   *  page to show. Asked once the peer may read it. */
  admit?(id: string): Promise<string | null>;
}

/** What a page is told when it may no longer read a document, if the gate gives no reason. */
const NO_ACCESS = "You no longer have access to this document.";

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

/** An open connection, joined to a document. */
interface Conn {
  docId: string;
  gate: DocGate;
  doc: DocSession;
  client: ReturnType<DocSession["join"]>;
  /** Its latest access check: an older one that finishes later is ignored. */
  check: number;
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
  private readonly changeListeners: ((id: string, seq: number) => void)[] = [];
  private readonly joinListeners: ((id: string) => void)[] = [];
  private readonly conns = new Set<Conn>();
  /** Counts recheck() calls: a hello that one crossed checks its connection again once joined. */
  private accessGen = 0;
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
    this.watch(id, doc);
  }

  private watch(id: string, doc: DocSession) {
    doc.onChange((seq) => {
      for (const f of this.changeListeners) f(id, seq);
    });
  }

  /** The open documents' ids. */
  openIds() {
    return [...this.docs.keys()];
  }

  peek(id: string) {
    return this.docs.get(id)?.doc;
  }

  inUse() {
    return [...this.docs].filter(([, e]) => !e.pinned && e.doc.clientCount > 0).map(([id]) => id);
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
    this.watch(id, doc);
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
    let conn: Conn | null = null;
    let closed = false;
    // Messages in order, the ones after the hello waiting for the document to open
    let queue: Promise<void> = Promise.resolve();
    const send = (msg: ServerMessage | { t: "error"; error: string }) => ws.send(JSON.stringify(msg));

    const hello = async (msg: Extract<ClientMessage, { t: "hello" }>) => {
      if (lease) return send({ t: "error", error: "already joined: one hello per connection" });
      const docId = String(msg.doc);
      const gen = this.accessGen;
      // (Before opening it: a document they can't read is the same as none, and isn't opened for them)
      const level = await gate.level(docId);
      if (!level) return send({ t: "error", error: `no document ${msg.doc}` });
      const refused = (await gate.admit?.(docId)) ?? null;
      if (refused) return send({ t: "error", error: refused });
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
      client = l.doc.join(ws, peer, {
        resume: msg.resume,
        revision: this.opts.revision,
        readOnly: level !== "write",
        mayWrite: async () => (await gate.recheck(docId)).level === "write",
      });
      conn = { docId, gate, doc: l.doc, client, check: 0 };
      this.conns.add(conn);
      for (const f of this.joinListeners) f(docId);
      // Access changed while this hello was being checked: check it again
      if (this.accessGen !== gen) await this.recheckConn(conn);
    };

    const handle = async (msg: ClientMessage) => {
      if (msg.t === "hello") return hello(msg);
      if (!lease || !client) return send({ t: "error", error: "say hello first" });
      // Revoked, or replaced by a newer connection: its socket is closing
      if (!lease.doc.has(client)) return;
      if (client.readOnly && WRITES.has(msg.t)) {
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
      if (conn) this.conns.delete(conn);
      void queue.then(() => {
        if (conn) this.conns.delete(conn);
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

  reopen(id: string) {
    const e = this.docs.get(id);
    if (!e) return;
    this.flush(id);
    this.docs.delete(id);
    e.doc.close();
    for (const f of this.closeListeners) f(id);
  }

  async recheck(match: (docId: string, user: DocGate["user"]) => boolean | Promise<boolean>) {
    this.accessGen++;
    await Promise.all(
      [...this.conns].map(async (k) => {
        if (await match(k.docId, k.gate.user)) await this.recheckConn(k);
      }),
    );
  }

  /** Check @a k's access again and act on it: watch-only, editing again, or closed. */
  private async recheckConn(k: Conn) {
    const check = ++k.check;
    let r: { level: "read" | "write" | null; reason?: string };
    try {
      r = await k.gate.recheck(k.docId);
    } catch (e) {
      // (Failing closed: a check that can't be made doesn't keep the access)
      this.log(`${k.docId}: access check failed, so the connection is closed: ${(e as Error)?.stack ?? e}`);
      r = { level: null, reason: "Your access to this document couldn't be checked. Reload the page to try again." };
    }
    if (check !== k.check || !this.conns.has(k)) return;
    if (r.level) return k.doc.setReadOnly(k.client, r.level !== "write");
    this.conns.delete(k);
    k.doc.revoke(k.client, r.reason ?? NO_ACCESS);
  }

  onClose(f: (id: string) => void) {
    this.closeListeners.push(f);
  }

  onChange(f: (id: string, seq: number) => void) {
    this.changeListeners.push(f);
  }

  onJoin(f: (id: string) => void) {
    this.joinListeners.push(f);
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
