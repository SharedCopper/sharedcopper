// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What plugins keep for a person in this browser (IndexedDB): JSON texts by person, plugin, and key. A plugin reads its
// own only.

import { LIMITS } from "./limits";

const DB = "sharedcopper-plugins";
const STORE = "kept";

interface Row {
  /** The person ("" when nobody is signed in), the plugin, and its key. */
  id: [string, string, string];
  text: string;
}

const done = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

let database: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  return (database ??= (async () => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "id" });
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

const size = (key: string, text: string) => (key.length + text.length) * 2;

/** What @a plugin keeps for @a user. */
export class Kept {
  constructor(
    private readonly user: string,
    private readonly plugin: string,
  ) {}

  /** The JSON text under @a key; null: nothing. */
  async get(key: string): Promise<string | null> {
    const row = await done<Row | undefined>((await open()).transaction(STORE).objectStore(STORE).get([this.user, this.plugin, key]));
    return row?.text ?? null;
  }

  /** Keep @a text under @a key (null: nothing). Throws when it's more than a plugin may keep. */
  async set(key: string, text: string | null) {
    const tx = (await open()).transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const finished = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
    finished.catch(() => undefined);
    const id: Row["id"] = [this.user, this.plugin, key];
    if (text === null) store.delete(id);
    else {
      // (An array sorts after every text, so this is all of the plugin's)
      const all = await done<Row[]>(store.getAll(IDBKeyRange.bound([this.user, this.plugin], [this.user, this.plugin, []])));
      const others = all.filter((r) => r.id[2] !== key);
      if (others.reduce((n, r) => n + size(r.id[2], r.text), size(key, text)) > LIMITS.keptBytes) {
        tx.abort();
        throw new Error(`A plugin can keep ${LIMITS.keptBytes / 1024 / 1024} MB at most`);
      }
      store.put({ id, text } satisfies Row);
    }
    await finished;
  }
}
