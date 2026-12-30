// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Libraries that aren't a project's (M12 a and f, plans/library-tables.md): each user's own, which are what KiCad keeps
// in its settings folder, and each organization's, for every project in it. A folder of files:
//
//   sym-lib-table, fp-lib-table, design-block-lib-table
//                                 their library tables, KiCad's files (none yet: for a user, KiCad's default one)
//   overrides.json                a user's switches for single libraries of KiCad's own table
//   pinned.json                   the libraries a user pinned: {"symbol": [nickname], "footprint": [nickname]}
//   libs/...                      the libraries uploaded (<name>.kicad_sym, <name>.kicad_symdir/<symbol>.kicad_sym,
//                                 <name>.pretty/<footprint>.kicad_mod, <name>.kicad_blocks/<block>.kicad_block/...)
//
// The page puts them in its core's filesystem, which reads them with KiCad's code (core-harness/src/lib_tables.h).
// Here they are bytes: nothing on the server reads a table or follows a path in one. (A symbol library someone opened in
// the editor is a document as well, which writes its file here: owned-library-docs.ts.)
//
// Files are content-addressed blobs (users/<id>/blobs/<sha256>, orgs/<id>/blobs/<sha256>), listed in
// user_library_files and org_library_files, which go with their owner. They count in the storage quota of the
// organization, or of the user's personal one (quotas.ts).

import { eq, sql } from "drizzle-orm";
import type { AccountsDb } from "./accounts-db.ts";
import { putAddressed, sha256, type BlobStore } from "./blobs.ts";
import * as t from "./db/schema.ts";
import { ImportError } from "./import.ts";
import type { OwnerKind } from "./library-docs.ts";
import { cleanPath, DESIGN_BLOCK_FILE, isLeftover } from "./projects.ts";

/** Each kind of owner's list of files, its folder in the store and the data dir, and what a refusal says. */
export const OWNERS: Record<OwnerKind, { files: typeof t.userLibraryFiles; dir: string; changed: string; full: (n: string) => string }> = {
  user: {
    files: t.userLibraryFiles,
    dir: "users",
    changed: "your libraries changed in another tab since you opened them",
    full: (n) => `your libraries can hold at most ${n} files`,
  },
  org: {
    // (the same columns, by the same names)
    files: t.orgLibraryFiles as unknown as typeof t.userLibraryFiles,
    dir: "orgs",
    changed: "the organization's libraries changed since you opened them",
    full: (n) => `an organization's libraries can hold at most ${n} files`,
  },
};

export interface OwnedFile {
  path: string;
  bytes: number;
  sha256: string;
}

export interface LibrariesChange {
  files: Map<string, Uint8Array>;
  remove?: string[];
  /** Files as the page last saw them (path -> SHA-256, null: not there): when one differs, nothing is saved (409). */
  expect?: Record<string, string | null>;
}

/** The most files one owner may keep: KiCad's own footprint libraries are 15,000. */
export const MAX_LIBRARY_FILES = 20_000;

/** Whether @a path is one of a user's or an organization's library files. */
export function isOwnedLibraryPath(kind: OwnerKind, path: string) {
  if (/^(sym-lib-table|fp-lib-table|design-block-lib-table)$/.test(path)) return true;
  if (kind === "user" && /^(overrides|pinned)\.json$/.test(path)) return true;
  const library = /^libs\/([^/]+\.pretty\/[^/]+\.kicad_mod|([^/]+\.kicad_symdir\/)?[^/]+\.kicad_sym)$/.test(path) || (/^libs\/[^/]+\/[^/]+\/[^/]+$/.test(path) && DESIGN_BLOCK_FILE.test(path));
  return library && !isLeftover(path);
}

/** The libraries of every owner of one kind. */
export class OwnedLibraries {
  readonly kind: OwnerKind;
  private readonly accounts: AccountsDb;
  private readonly blobs: BlobStore;
  /** Owner -> its last save: one at a time, so each sees the files the last one left. */
  private readonly saving = new Map<string, Promise<unknown>>();
  private readonly saves = new Map<string, number>();

  constructor(o: { kind: OwnerKind; accounts: AccountsDb; blobs: BlobStore }) {
    this.kind = o.kind;
    this.accounts = o.accounts;
    this.blobs = o.blobs;
  }

  /** Where @a owner's blobs are in the store. */
  private blobDir(owner: string) {
    return `${OWNERS[this.kind].dir}/${owner}/blobs`;
  }

  /** How often @a owner's files were saved since the server started: the same twice, nothing changed in between. */
  saveCount(owner: string) {
    return this.saves.get(owner) ?? 0;
  }

  async files(owner: string): Promise<OwnedFile[]> {
    const { files } = OWNERS[this.kind];
    return this.accounts.drizzle
      .select({ path: files.path, bytes: files.bytes, sha256: files.sha256 })
      .from(files)
      .where(eq(files.ownerId, owner))
      .orderBy(files.path)
      .all();
  }

  /** Every file, with the text (KiCad's library files are UTF-8 text) of those @a want takes, as a page takes them in. */
  async contents(owner: string, want: (path: string) => boolean = () => true): Promise<(OwnedFile & { text?: string })[]> {
    const out: (OwnedFile & { text?: string })[] = [];
    for (const f of await this.files(owner)) out.push(want(f.path) ? { ...f, text: new TextDecoder().decode(await this.data(owner, f)) } : f);
    return out;
  }

  /** The bytes of one of @a owner's files. */
  async data(owner: string, f: OwnedFile): Promise<Uint8Array> {
    const data = await this.blobs.get(`${this.blobDir(owner)}/${f.sha256}`);
    if (!data) throw new Error(`${this.kind} ${owner}'s library file ${f.path} (${f.sha256}) is missing from the store`);
    return data;
  }

  /** Add, replace and remove files; the files after that. */
  save(owner: string, change: LibrariesChange): Promise<OwnedFile[]> {
    const done = (this.saving.get(owner) ?? Promise.resolve()).catch(() => {}).then(() => this.saveNow(owner, change));
    this.saving.set(owner, done);
    void done.catch(() => {}).finally(() => this.saving.get(owner) === done && this.saving.delete(owner));
    return done;
  }

  private async saveNow(owner: string, change: LibrariesChange): Promise<OwnedFile[]> {
    const before = new Map((await this.files(owner)).map((f) => [f.path, f]));
    const changed = Object.entries(change.expect ?? {}).filter(([p, sha]) => (before.get(p)?.sha256 ?? null) !== sha);
    if (changed.length) throw new ImportError(409, OWNERS[this.kind].changed, { changed: changed.map(([p]) => p) });

    const after = new Map(before);
    for (const p of change.remove ?? []) after.delete(p);
    const dir = this.blobDir(owner);
    for (const [raw, data] of change.files) {
      const path = cleanPath(raw);
      if (path !== raw || !isOwnedLibraryPath(this.kind, path)) throw new ImportError(400, `${JSON.stringify(raw)} isn't a library table or a library file`);
      after.set(path, { path, bytes: data.length, sha256: sha256(data) });
    }
    if (after.size > MAX_LIBRARY_FILES) throw new ImportError(400, OWNERS[this.kind].full(MAX_LIBRARY_FILES.toLocaleString("en-US")));

    for (const data of change.files.values()) await putAddressed(this.blobs, dir, data);
    const updatedAt = Date.now();
    const rows = [...after.values()].filter((f) => before.get(f.path)?.sha256 !== f.sha256).map((f) => ({ ownerId: owner, updatedAt, ...f }));
    const gone = [...before.keys()].filter((p) => !after.has(p));
    this.accounts.drizzle.transaction((tx) => {
      const u = OWNERS[this.kind].files;
      for (const p of gone) tx.delete(u).where(sql`${u.ownerId} = ${owner} and ${u.path} = ${p}`).run();
      for (const r of rows)
        tx.insert(u)
          .values(r)
          .onConflictDoUpdate({ target: [u.ownerId, u.path], set: { sha256: r.sha256, bytes: r.bytes, updatedAt } })
          .run();
    });
    this.saves.set(owner, this.saveCount(owner) + 1);
    // What no file is any more (nothing keeps old versions of these)
    const kept = new Set([...after.values()].map((f) => f.sha256));
    for (const sha of new Set([...before.values()].map((f) => f.sha256))) if (!kept.has(sha)) await this.blobs.delete(`${dir}/${sha}`);
    return [...after.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
  }
}
