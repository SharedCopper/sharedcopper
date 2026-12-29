// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Each user's own libraries (M12 a, plans/library-tables.md): what KiCad keeps in its settings folder, kept with
// the account. A folder of files:
//
//   sym-lib-table, fp-lib-table, design-block-lib-table
//                                 the user's library tables, KiCad's files (none yet: KiCad's default one)
//   overrides.json                the user's switches for single libraries of KiCad's own table
//   libs/...                      the libraries they uploaded (<name>.kicad_sym, <name>.kicad_symdir/<symbol>.kicad_sym,
//                                 <name>.pretty/<footprint>.kicad_mod, <name>.kicad_blocks/<block>.kicad_block/...)
//
// The page puts them in its core's filesystem, which reads them with KiCad's code (core-harness/src/lib_tables.h).
// Here they are bytes: nothing on the server reads a table or follows a path in one. (A symbol library someone opened in
// the editor is a document as well, which writes its file here: user-library-docs.ts.)
//
// Files are content-addressed blobs (users/<id>/blobs/<sha256>), listed in user_library_files, which go with the
// user. They count in the storage quota of their personal org (quotas.ts).

import { eq, sql } from "drizzle-orm";
import type { AccountsDb } from "./accounts-db.ts";
import { putAddressed, sha256, type BlobStore } from "./blobs.ts";
import * as t from "./db/schema.ts";
import { ImportError } from "./import.ts";
import { cleanPath, DESIGN_BLOCK_FILE, isLeftover } from "./projects.ts";

export interface UserLibraryFile {
  path: string;
  bytes: number;
  sha256: string;
}

export interface UserLibrariesChange {
  files: Map<string, Uint8Array>;
  remove?: string[];
  /** Files as the page last saw them (path -> SHA-256, null: not there): when one differs, nothing is saved (409). */
  expect?: Record<string, string | null>;
}

/** The most files one user may keep: KiCad's own footprint libraries are 15,000. */
export const MAX_USER_LIBRARY_FILES = 20_000;

/** Whether @a path is one of a user's library files. */
export function isUserLibraryPath(path: string) {
  if (/^(sym-lib-table|fp-lib-table|design-block-lib-table|overrides\.json)$/.test(path)) return true;
  const library = /^libs\/([^/]+\.pretty\/[^/]+\.kicad_mod|([^/]+\.kicad_symdir\/)?[^/]+\.kicad_sym)$/.test(path) || (/^libs\/[^/]+\/[^/]+\/[^/]+$/.test(path) && DESIGN_BLOCK_FILE.test(path));
  return library && !isLeftover(path);
}

export class UserLibraries {
  private readonly accounts: AccountsDb;
  private readonly blobs: BlobStore;
  /** User -> their last save: one at a time, so each sees the files the last one left. */
  private readonly saving = new Map<string, Promise<unknown>>();
  private readonly saves = new Map<string, number>();

  constructor(o: { accounts: AccountsDb; blobs: BlobStore }) {
    this.accounts = o.accounts;
    this.blobs = o.blobs;
  }

  /** How often @a userId's files were saved since the server started: the same twice, nothing changed in between. */
  saveCount(userId: string) {
    return this.saves.get(userId) ?? 0;
  }

  async files(userId: string): Promise<UserLibraryFile[]> {
    return this.accounts.drizzle
      .select({ path: t.userLibraryFiles.path, bytes: t.userLibraryFiles.bytes, sha256: t.userLibraryFiles.sha256 })
      .from(t.userLibraryFiles)
      .where(eq(t.userLibraryFiles.userId, userId))
      .orderBy(t.userLibraryFiles.path)
      .all();
  }

  /** Every file with its text (KiCad's library files are UTF-8 text), as a page takes them in. */
  async contents(userId: string): Promise<(UserLibraryFile & { text: string })[]> {
    const out: (UserLibraryFile & { text: string })[] = [];
    for (const f of await this.files(userId)) out.push({ ...f, text: new TextDecoder().decode(await this.data(userId, f)) });
    return out;
  }

  /** The bytes of one of @a userId's files. */
  async data(userId: string, f: UserLibraryFile): Promise<Uint8Array> {
    const data = await this.blobs.get(`users/${userId}/blobs/${f.sha256}`);
    if (!data) throw new Error(`user ${userId}'s library file ${f.path} (${f.sha256}) is missing from the store`);
    return data;
  }

  /** Add, replace and remove files; the files after that. */
  save(userId: string, change: UserLibrariesChange): Promise<UserLibraryFile[]> {
    const done = (this.saving.get(userId) ?? Promise.resolve()).catch(() => {}).then(() => this.saveNow(userId, change));
    this.saving.set(userId, done);
    void done.catch(() => {}).finally(() => this.saving.get(userId) === done && this.saving.delete(userId));
    return done;
  }

  private async saveNow(userId: string, change: UserLibrariesChange): Promise<UserLibraryFile[]> {
    const before = new Map((await this.files(userId)).map((f) => [f.path, f]));
    const changed = Object.entries(change.expect ?? {}).filter(([p, sha]) => (before.get(p)?.sha256 ?? null) !== sha);
    if (changed.length) throw new ImportError(409, "your libraries changed in another tab since you opened them", { changed: changed.map(([p]) => p) });

    const after = new Map(before);
    for (const p of change.remove ?? []) after.delete(p);
    const dir = `users/${userId}/blobs`;
    for (const [raw, data] of change.files) {
      const path = cleanPath(raw);
      if (path !== raw || !isUserLibraryPath(path)) throw new ImportError(400, `${JSON.stringify(raw)} isn't a library table or a library file`);
      after.set(path, { path, bytes: data.length, sha256: sha256(data) });
    }
    if (after.size > MAX_USER_LIBRARY_FILES) throw new ImportError(400, `your libraries can hold at most ${MAX_USER_LIBRARY_FILES.toLocaleString("en-US")} files`);

    for (const data of change.files.values()) await putAddressed(this.blobs, dir, data);
    const updatedAt = Date.now();
    const rows = [...after.values()].filter((f) => before.get(f.path)?.sha256 !== f.sha256).map((f) => ({ userId, updatedAt, ...f }));
    const gone = [...before.keys()].filter((p) => !after.has(p));
    this.accounts.drizzle.transaction((tx) => {
      const u = t.userLibraryFiles;
      for (const p of gone) tx.delete(u).where(sql`${u.userId} = ${userId} and ${u.path} = ${p}`).run();
      for (const r of rows)
        tx.insert(u)
          .values(r)
          .onConflictDoUpdate({ target: [u.userId, u.path], set: { sha256: r.sha256, bytes: r.bytes, updatedAt } })
          .run();
    });
    this.saves.set(userId, this.saveCount(userId) + 1);
    // What no file is any more (nothing keeps old versions of these)
    const kept = new Set([...after.values()].map((f) => f.sha256));
    for (const sha of new Set([...before.values()].map((f) => f.sha256))) if (!kept.has(sha)) await this.blobs.delete(`${dir}/${sha}`);
    return [...after.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
  }
}
