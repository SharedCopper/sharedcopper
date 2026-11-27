// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Where the server keeps whole files it stores once and reads back whole (hosting phase 1; the seams
// are in docs/design/seams.md): a board's upload, and every version of a project's files (the
// upload's and each import's, content-addressed by SHA-256). An object store's interface (get, put,
// has, delete, list by prefix), asynchronous as object stores are, with one backend today, files
// under the data directory, and R2 planned for the hosted service.
//
// Keys are relative POSIX paths ("boards/<id>/upload.kicad_pcb", "projects/<id>/blobs/<sha256>"); the
// file backend stores each at that path under its root, which is the data directory, so a document's
// blobs sit in the document's directory next to its journal and move with it into the trash.
//
// What is not here: a document's journal, checkpoints and start-up snapshot (journal.ts: the session
// reads them synchronously, and in the hosted design they live with the document), the git
// repositories (git.ts GitBridge), and the metadata (db.ts).

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface BlobStore {
  /** The blob at @a key, or null if there is none. */
  get(key: string): Promise<Uint8Array | null>;
  /** Store @a data at @a key, replacing what was there; atomic (a reader sees the old or the new). */
  put(key: string, data: Uint8Array): Promise<void>;
  has(key: string): Promise<boolean>;
  /** Remove the blob at @a key (none there: nothing happens). */
  delete(key: string): Promise<void>;
  /** The keys under @a prefix (a directory-like prefix ending in "/"), in no particular order. */
  list(prefix: string): Promise<string[]>;
}

export const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

/** A blob key: a relative POSIX path without empty, "." or ".." parts. */
export function checkKey(key: string) {
  if (!key || key.startsWith("/") || key.includes("\\") || key.includes("\0") || key.split("/").some((p) => !p || p === "." || p === ".."))
    throw new Error(`bad blob key ${JSON.stringify(key)}`);
  return key;
}

/** Store @a data content-addressed under @a dir ("projects/<id>/blobs"): its SHA-256, written once. */
export async function putAddressed(blobs: BlobStore, dir: string, data: Uint8Array) {
  const sha = sha256(data);
  const key = `${dir}/${sha}`;
  if (!(await blobs.has(key))) await blobs.put(key, data);
  return sha;
}

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

/** Files under a root directory (the data directory), one per key at the key's path. */
export class FsBlobStore implements BlobStore {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  private path(key: string) {
    return join(this.root, ...checkKey(key).split("/"));
  }

  async get(key: string) {
    try {
      return new Uint8Array(await readFile(this.path(key)));
    } catch (e) {
      if (missing(e)) return null;
      throw e;
    }
  }

  async put(key: string, data: Uint8Array) {
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    await writeFile(tmp, data);
    await rename(tmp, path);
  }

  async has(key: string) {
    try {
      return (await stat(this.path(key))).isFile();
    } catch (e) {
      if (missing(e)) return false;
      throw e;
    }
  }

  async delete(key: string) {
    await rm(this.path(key), { force: true });
  }

  async list(prefix: string) {
    if (!prefix.endsWith("/")) throw new Error(`list a directory-like prefix ending in "/" (got ${JSON.stringify(prefix)})`);
    const dir = this.path(prefix.slice(0, -1));
    let names: string[];
    try {
      names = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((d) => d.isFile()).map((d) => join(d.parentPath, d.name));
    } catch (e) {
      if (missing(e)) return [];
      throw e;
    }
    return names.filter((p) => !/\.tmp-\d+-[a-z0-9]+$/.test(p)).map((p) => prefix + p.slice(dir.length + 1).split("\\").join("/"));
  }
}
