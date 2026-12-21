// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A user's own symbol libraries as documents (plans/symbol-editor.md, increment 5): "ulib:<user id>/<path>", which only
// that user opens (main.ts docLevel), in several tabs or on several machines at once. As a project's (projects.ts), the
// library's file (user-libs.ts) follows the document, and the document takes in a file changed any other way:
//
//  - written WRITE_AFTER_MS after the last edit, and before the user's files are listed or saved
//  - Manage Symbol Libraries replaces the file: its differences come in as a group, by the user
//  - it removes the file: the document closes (its directory stays, so the same library added again has its history)
//
// There is no import log: a user's files have no versions but the document's own.

import { existsSync, readdirSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import type { KiCadCore } from "./core.ts";
import type { MetaDb } from "./db.ts";
import type { DocHost, DocLease } from "./doc-host.ts";
import type { Jobs } from "./jobs.ts";
import { fileJournalLast } from "./journal.ts";
import {
  filesHash,
  libraryDir,
  libraryFiles,
  libraryOf,
  libraryRecords,
  LibraryWriter,
  parseUserLibraryDoc,
  pathInProject,
  readRecord,
  userLibraryDocId,
  writeRecord,
  type LibraryRecord,
} from "./library-docs.ts";
import { openLibrarySession, planLibrary, type OpenLibrary } from "./library-session.ts";
import type { SymbolLibraryModel } from "./model.ts";
import type { DocSession } from "./session.ts";
import type { UserLibraries, UserLibrariesChange, UserLibraryFile } from "./user-libs.ts";

export interface UserLibraryDocsOptions {
  libraries: UserLibraries;
  dataDir: string;
  core: KiCadCore;
  db: MetaDb;
  host: DocHost;
  jobsFor: (docId: string) => Jobs;
  /** What the user is called, for the changes made to a document without them in it. */
  nameOf: (userId: string) => Promise<string>;
  checkpointEvery: number;
  checkpointReplayMs?: number;
  log: (msg: string) => void;
}

export class UserLibraryDocs {
  private readonly o: UserLibraryDocsOptions;
  private readonly writer: LibraryWriter;
  /** User -> what runs on their libraries now: one write-out or save at a time. */
  private readonly running = new Map<string, Promise<unknown>>();

  constructor(o: UserLibraryDocsOptions) {
    this.o = o;
    this.writer = new LibraryWriter((doc) => this.write(doc), o.log);
    o.host.onChange((doc) => parseUserLibraryDoc(doc) && this.writer.changed(doc));
  }

  private dir(userId: string) {
    return join(this.o.dataDir, "users", userId);
  }

  private locked<T>(userId: string, f: () => Promise<T>): Promise<T> {
    const done = (this.running.get(userId) ?? Promise.resolve()).catch(() => {}).then(f);
    this.running.set(userId, done);
    void done.catch(() => {}).finally(() => this.running.get(userId) === done && this.running.delete(userId));
    return done;
  }

  /** The files of library @a path among @a list, by their names in it. */
  private async read(userId: string, path: string, list: UserLibraryFile[]) {
    const files = new Map<string, Uint8Array>();
    for (const [name, f] of libraryFiles(path, list.map((f) => [f.path, f] as const))) files.set(name, await this.o.libraries.data(userId, f));
    return files;
  }

  /** The document of a user's library (the host's opener), or null: they have no such library. Throws KiCad's message
   *  for one it can't read completely. */
  async open(docId: string): Promise<DocSession | null> {
    const at = parseUserLibraryDoc(docId);
    if (!at) return null;
    const { user, path } = at;
    const { libraries } = this.o;
    const name = await this.o.nameOf(user);
    // (A save that finishes while the files are read would leave the document with the ones it replaced: again)
    let files: Map<string, Uint8Array>;
    for (;;) {
      const n = libraries.saveCount(user);
      try {
        files = await this.read(user, path, await libraries.files(user));
      } catch (e) {
        if (libraries.saveCount(user) === n) throw e;
        continue; // (the replaced file's blob is gone)
      }
      if (libraries.saveCount(user) === n) break;
    }
    if (!files.size) return null;
    const { session, unwritten } = openLibrarySession({
      core: this.o.core,
      db: this.o.db,
      jobs: this.o.jobsFor(docId),
      docId,
      path,
      dir: libraryDir(this.dir(user), path),
      files,
      changed: () => ({ author: name, source: this.source(user) }),
      checkpointEvery: this.o.checkpointEvery,
      checkpointReplayMs: this.o.checkpointReplayMs,
      log: (msg) => this.o.log(`library ${path} of user ${user}: ${msg}`),
    });
    if (unwritten) this.writer.changed(docId);
    this.o.log(`library ${path} of user ${user} opened at seq ${session.seq}`);
    return session;
  }

  /** When the document was made: its first version, which stays as it is (ms). */
  madeAt(docId: string) {
    const { user, path } = parseUserLibraryDoc(docId)!;
    return statSync(join(libraryDir(this.dir(user), path), "base.json")).mtimeMs;
  }

  /** Where a changed file came from (there is no import log to number it by). */
  private source(userId: string) {
    return { doc: `libraries:${userId}`, seq: Date.now(), what: "Update files" };
  }

  /** The user's libraries that have a document, open or not. */
  private records(userId: string, list: UserLibraryFile[]): { dir: string; record: LibraryRecord }[] {
    const paths = new Set(list.map((f) => libraryOf(f.path)?.path));
    return libraryRecords(this.dir(userId)).filter((l) => paths.has(l.record.path));
  }

  private unwritten(docId: string, dir: string, record: LibraryRecord) {
    return (this.o.host.peek(docId)?.seq ?? fileJournalLast(dir)) !== record.written.seq;
  }

  /** Write a document into its library's file, if it has edits the file doesn't. */
  private async write(docId: string): Promise<void> {
    const at = parseUserLibraryDoc(docId);
    if (at) await this.locked(at.user, () => this.writeLocked(at.user, at.path));
  }

  private async writeLocked(user: string, path: string): Promise<void> {
    const docId = userLibraryDocId(user, path);
    const lease = await this.o.host.acquire(docId);
    if (!lease) return this.writer.settled(docId);
    try {
      const { doc } = lease;
      const dir = libraryDir(this.dir(user), path);
      const record = readRecord(dir);
      if (!record) throw new Error(`${dir} has no record of what it wrote`);
      if (doc.seq === record.written.seq) return this.writer.settled(docId);
      const list = await this.o.libraries.files(user);
      const now = await this.read(user, path, list);
      if (!now.size) return this.writer.settled(docId);

      const seq = doc.seq;
      const { files, newer } = doc.exportLibrary();
      if (newer.length) this.o.log(`library ${path} of user ${user}: written in this KiCad's format, for ${newer.join(", ")}`);
      const pending = { seq, files: filesHash(files) };
      if (filesHash(now) !== pending.files) {
        const { folder } = libraryOf(path)!;
        // (Before the file list changes: library-docs.ts)
        writeRecord(dir, { ...record, pending });
        await this.o.libraries.save(user, {
          files: new Map([...files].map(([name, data]) => [pathInProject(path, folder, name), data])),
          remove: [...now.keys()].filter((name) => !files.has(name)).map((name) => pathInProject(path, folder, name)),
        });
      }
      writeRecord(dir, { path, written: pending });
      // (Edits made meanwhile are written next time)
      this.writer.settled(docId);
      if (doc.seq !== seq) this.writer.changed(docId);
    } finally {
      lease.release();
    }
  }

  /** Write every library of the user's that has edits its file doesn't, before their files are read. One that fails is
   *  read as last written (its edits are in its journal, and the writer tries again): it must not keep the user from
   *  their other libraries, which every project page asks for. */
  async settle(userId: string): Promise<void> {
    for (const { dir, record } of this.records(userId, await this.o.libraries.files(userId))) {
      const docId = userLibraryDocId(userId, record.path);
      if (!this.unwritten(docId, dir, record)) continue;
      await this.write(docId).catch((e) => {
        this.o.log(`library ${record.path} of user ${userId}: writing its file failed: ${(e as Error).stack ?? e}`);
        this.writer.changed(docId);
      });
    }
  }

  /** Save the user's files as they changed them (Manage Symbol Libraries), and take the changed libraries into their
   *  documents. */
  save(userId: string, change: UserLibrariesChange): Promise<UserLibraryFile[]> {
    return this.locked(userId, async () => {
      const { libraries, host } = this.o;
      const touched = new Set([...change.files.keys(), ...(change.remove ?? [])].map((p) => libraryOf(p)?.path));
      const open: { lease: DocLease; library: OpenLibrary; files: Map<string, Uint8Array> }[] = [];
      try {
        for (const { dir, record } of this.records(userId, await libraries.files(userId))) {
          const { path } = record;
          if (!touched.has(path)) continue;
          // (Its own edits first, so its history has them)
          await this.writeLocked(userId, path);
          const files = await this.read(userId, path, await libraries.files(userId));
          for (const p of change.remove ?? []) if (libraryOf(p)?.path === path) files.delete(posix.basename(p));
          for (const [p, data] of change.files) if (libraryOf(p)?.path === path) files.set(posix.basename(p), data);
          const lease = await host.acquire(userLibraryDocId(userId, path));
          if (!lease) continue;
          const library = { path, dir, doc: lease.doc, model: lease.doc.model as SymbolLibraryModel };
          open.push({ lease, library, files });
          // (A file KiCad can't read is refused before anything is saved)
          if (files.size) planLibrary(library, files);
        }
        const name = open.length ? await this.o.nameOf(userId) : "";
        const after = await libraries.save(userId, change);
        for (const { library, files } of open) {
          const { doc, dir, path } = library;
          if (files.size) {
            const { ops } = planLibrary(library, files);
            const r = ops.length ? doc.applyImport(doc.seq, ops, name, this.source(userId)) : null;
            if (r && !r.ok) throw new Error(`${path} was saved, and its open document couldn't take the change: ${r.error}`);
            writeRecord(dir, { path, written: { seq: doc.seq, files: filesHash(files) } });
          } else host.drop(doc.id, { kind: "library", id: doc.id, name: posix.basename(path), title: null });
          this.writer.settled(doc.id);
        }
        return after;
      } finally {
        for (const { lease } of open) lease.release();
      }
    });
  }

  /** Pick up the libraries the last run stopped (or crashed) before writing. */
  async resume() {
    const root = join(this.o.dataDir, "users");
    if (!existsSync(root)) return;
    for (const user of readdirSync(root)) {
      if (!existsSync(join(root, user, "lib"))) continue;
      for (const { dir, record } of this.records(user, await this.o.libraries.files(user))) {
        const docId = userLibraryDocId(user, record.path);
        if (this.unwritten(docId, dir, record)) this.writer.changed(docId);
      }
    }
  }

  /** Write no more (the server is stopping). */
  close() {
    this.writer.close();
  }
}
