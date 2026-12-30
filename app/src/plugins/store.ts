// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the browser keeps of plugins (IndexedDB), each person's apart ("" when nobody is signed in): the packages that they
// installed, which plugins they turned on, and what plugins keep for them (keep.ts).

import type { CatalogPackage } from "../catalog-types";
import type { Permission } from "./manifest";
import type { Bytes } from "./package";

/** A package that the person installed: its plugin.json's text. Its files are rows of their own. */
export interface PackageRow {
  /** The person, and the plugin's identifier. */
  id: [string, string];
  manifest: string;
  version: string;
  /** The package of KiCad's catalog that it came in. */
  catalog?: CatalogOrigin;
}
/** Which package of KiCad's catalog, and what was in it. */
export type CatalogOrigin = Pick<CatalogPackage, "identifier" | "sha256">;
export interface FileRow {
  /** The person, the plugin's identifier, and the file's path in the package. */
  id: [string, string, string];
  data: Bytes;
}
/** What the person said about a plugin. */
export interface ChoiceRow {
  /** The person, and the plugin's key (list.ts). */
  id: [string, string];
  on: boolean;
  /** What they turned on, and what it may do. */
  version: string;
  allowed: Permission[];
  /** The page ended while it ran, and it was turned off. */
  stopped?: boolean;
}
export interface KeptRow {
  /** The person, the plugin's key, and its own key. */
  id: [string, string, string];
  text: string;
}
interface Rows {
  kept: KeptRow;
  packages: PackageRow;
  files: FileRow;
  choices: ChoiceRow;
}
type Store = keyof Rows;

export const done = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

let database: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  return (database ??= (async () => {
    const r = indexedDB.open("sharedcopper-plugins", 1);
    r.onupgradeneeded = () => {
      for (const name of ["kept", "packages", "files", "choices"] satisfies Store[]) r.result.createObjectStore(name, { keyPath: "id" });
    };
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

/** All ids that start with @a start. (An array sorts after every text) */
export const within = (...start: string[]) => IDBKeyRange.bound(start, [...start, []]);

export async function get<S extends Store>(store: S, id: Rows[S]["id"]): Promise<Rows[S] | undefined> {
  return done((await open()).transaction(store).objectStore(store).get(id));
}
export async function getAll<S extends Store>(store: S, range: IDBKeyRange): Promise<Rows[S][]> {
  return done((await open()).transaction(store).objectStore(store).getAll(range));
}

/** Change @a stores in one go: all of what @a change does is kept, or nothing when it throws. */
export async function write(stores: Store[], change: (at: (store: Store) => IDBObjectStore) => Promise<void> | void) {
  const tx = (await open()).transaction(stores, "readwrite");
  const finished = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("It couldn't be saved"));
  });
  finished.catch(() => undefined);
  try {
    await change((store) => tx.objectStore(store));
  } catch (e) {
    tx.abort();
    throw e;
  }
  await finished;
}
