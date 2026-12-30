// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Edits the server doesn't have yet, kept in this browser (B8 b), so a tab that is closed or crashes while it's offline
// loses none of them: the next page on the document sends them (CollabSession.keepUnsent).
//
//  - A row is one op group with the seq it was made at, so the server merges it with what others did meanwhile, as
//    it does after a reconnect.
//  - A page holds a Web Lock for as long as it lives, and its rows name it. Rows whose lock is free are of a page that
//    is gone, and whoever takes that lock first takes them.
//  - Rows are an account's: somebody else who signs in on this browser never sends them.
//
// Browsers offer Web Locks to secure pages only (https, or localhost). Without them nothing is kept, and leaving the
// page with edits that wait asks first (keepEdits()).

import { currentAccount } from "../account";
import { showLoss } from "./loss-card";
import type { CollabSession, PendingGroup, UnsentStore } from "./session";

const DB = "sharedcopper-unsent";
const STORE = "groups";
const LOCK = "sharedcopper-unsent:";
/** Edits nobody came back for in this long are dropped. */
const KEEP_MS = 90 * 24 * 3600e3;

interface Row {
  gid: string;
  /** "<account's user id, or empty>|<document>" */
  key: string;
  user: string;
  doc: string;
  /** The page that made it (its session's client id). */
  owner: string;
  /** Its place among the page's groups. */
  n: number;
  group: PendingGroup;
  /** Where to open the document, and what the page was called. */
  url: string;
  title: string;
}

const done = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

const finished = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error);
  });

const available = () => typeof indexedDB !== "undefined" && !!navigator.locks;

let database: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  return (database ??= (async () => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "gid" }).createIndex("key", "key");
    const db = await done(r);
    // Another page wants to change or delete it: let it
    db.onversionchange = () => {
      db.close();
      database = null;
    };
    return db;
  })().catch((e) => {
    database = null;
    throw e;
  }));
}

/** Pages alive now, by owner. */
async function alive(): Promise<Set<string>> {
  const { held = [] } = await navigator.locks.query();
  return new Set(held.flatMap((l) => (l.name?.startsWith(LOCK) ? [l.name.slice(LOCK.length)] : [])));
}

class BrowserUnsent implements UnsentStore {
  private n = 0;

  constructor(
    private readonly user: string,
    private readonly doc: string,
    private readonly owner: string,
  ) {}

  private get key() {
    return `${this.user}|${this.doc}`;
  }

  /** Say this page lives, until it doesn't. */
  live() {
    return new Promise<void>((resolve, reject) => {
      navigator.locks
        .request(LOCK + this.owner, () => {
          resolve();
          return new Promise<never>(() => {});
        })
        .catch(reject);
    });
  }

  async keep(groups: PendingGroup[]) {
    const tx = (await open()).transaction(STORE, "readwrite");
    const url = location.pathname + location.search;
    for (const group of groups)
      tx.objectStore(STORE).put({ gid: group.gid, key: this.key, user: this.user, doc: this.doc, owner: this.owner, n: this.n++, group, url, title: document.title.replace(/ · SharedCopper$/, "") } satisfies Row);
    await finished(tx);
  }

  async drop(gids: string[]) {
    const tx = (await open()).transaction(STORE, "readwrite");
    for (const gid of gids) tx.objectStore(STORE).delete(gid);
    await finished(tx);
  }

  private async rows(): Promise<Row[]> {
    const rows = await done((await open()).transaction(STORE).objectStore(STORE).index("key").getAll(this.key) as IDBRequest<Row[]>);
    return rows.filter((r) => r.owner !== this.owner);
  }

  async waiting() {
    const here = await alive();
    return (await this.rows()).filter((r) => !here.has(r.owner)).length;
  }

  async adopt() {
    const mine: Row[] = [];
    for (const owner of new Set((await this.rows()).map((r) => r.owner)))
      await navigator.locks.request(LOCK + owner, { ifAvailable: true }, async (lock) => {
        if (!lock) return;
        // (Again, now that nobody else can take them)
        const rows = (await this.rows()).filter((r) => r.owner === owner).sort((a, b) => a.n - b.n);
        const tx = (await open()).transaction(STORE, "readwrite");
        for (const r of rows) tx.objectStore(STORE).put({ ...r, owner: this.owner, n: this.n++ });
        await finished(tx);
        mine.push(...rows);
      });
    // (Pages one after another, by when each began)
    const began = new Map<string, number>();
    for (const r of mine) began.set(r.owner, Math.min(began.get(r.owner) ?? Infinity, r.group.sentAt));
    return mine.sort((a, b) => began.get(a.owner)! - began.get(b.owner)! || a.n - b.n).map((r) => r.group);
  }
}

/**
 * Keep what @a session can't send yet in this browser, and send what an earlier page on its document left. Once the
 * document is in the core: what was left goes on top of it.
 */
export async function keepEdits(session: CollabSession) {
  session.onLost = showLoss;
  addEventListener("beforeunload", (e) => {
    if (session.losable) e.preventDefault();
  });
  if (!available()) return;
  try {
    const store = new BrowserUnsent((await currentAccount())?.id ?? "", session.doc, session.clientId);
    await store.live();
    await session.keepUnsent(store);
  } catch (e) {
    // (A private window without storage, or a full disk: leaving the page asks first instead)
    console.warn("Edits made offline can't be kept in this browser:", e);
  }
}

/** A document with edits that wait in this browser, and no page open on it. */
export interface WaitingEdits {
  url: string;
  title: string;
  edits: number;
  gids: string[];
}

export async function discardEdits({ gids }: WaitingEdits) {
  const tx = (await open()).transaction(STORE, "readwrite");
  for (const gid of gids) tx.objectStore(STORE).delete(gid);
  await finished(tx);
}

/** What @a user (empty: signed out) left in this browser, newest first. What nobody came back for in a long time goes. */
export async function waitingEdits(user: string): Promise<WaitingEdits[]> {
  if (!available()) return [];
  const db = await open();
  const rows = await done(db.transaction(STORE).objectStore(STORE).getAll() as IDBRequest<Row[]>);
  const here = await alive();
  const old = rows.filter((r) => r.group.sentAt < Date.now() - KEEP_MS && !here.has(r.owner));
  if (old.length) {
    const tx = db.transaction(STORE, "readwrite");
    for (const r of old) tx.objectStore(STORE).delete(r.gid);
    await finished(tx);
  }
  const by = new Map<string, WaitingEdits & { at: number }>();
  for (const r of rows) {
    if (r.user !== user || here.has(r.owner) || old.includes(r)) continue;
    // (A project's board and schematic are one page)
    const e = by.get(r.url) ?? { url: r.url, title: r.title, edits: 0, gids: [], at: 0 };
    e.edits++;
    e.gids.push(r.gid);
    if (r.group.sentAt >= e.at) Object.assign(e, { at: r.group.sentAt, title: r.title });
    by.set(r.url, e);
  }
  return [...by.values()].sort((a, b) => b.at - a.at).map(({ at: _at, ...e }) => e);
}
