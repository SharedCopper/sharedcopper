// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The libraries of a user or an organization as documents (plans/symbol-editor.md, increment 5): "ulib:<user id>/<path>",
// which only that user opens, in several tabs or on several machines at once, and "olib:<org id>/<path>", which its
// members do (main.ts docLevel). As a project's (projects.ts), the library's file (owned-libs.ts) follows the document,
// and the document takes in a file changed any other way:
//
//  - written WRITE_AFTER_MS after the last edit, and before the owner's files are listed or saved
//  - Manage Symbol Libraries replaces the file: its differences come in as a group, by whoever saved it
//  - it removes the file: the document closes (its directory stays, so the same library added again has its history)
//
// There is no import log: these files have no versions but the document's own.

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
  ownedLibraryDocId,
  parseOwnedLibraryDoc,
  pathInProject,
  readRecord,
  writeRecord,
  type LibraryRecord,
} from "./library-docs.ts";
import { openLibrarySession, planLibrary, type OpenLibrary } from "./library-session.ts";
import type { LibraryModel } from "./model.ts";
import type { DocSession } from "./session.ts";
import { OWNERS, type LibrariesChange, type OwnedFile, type OwnedLibraries } from "./owned-libs.ts";

export interface OwnedLibraryDocsOptions {
  /** Their kind of owner is this one's. */
  libraries: OwnedLibraries;
  dataDir: string;
  core: KiCadCore;
  db: MetaDb;
  host: DocHost;
  jobsFor: (docId: string) => Jobs;
  /** What the owner is called, for changes no one is known to have made. */
  nameOf: (owner: string) => Promise<string>;
  /** The owner's files changed: saved, or an edited library was written. */
  onSaved?: (owner: string) => void;
  checkpointEvery: number;
  checkpointReplayMs?: number;
  log: (msg: string) => void;
}

export class OwnedLibraryDocs {
  private readonly o: OwnedLibraryDocsOptions;
  private readonly writer: LibraryWriter;
  /** Owner -> what runs on its libraries now: one write-out or save at a time. */
  private readonly running = new Map<string, Promise<unknown>>();

  constructor(o: OwnedLibraryDocsOptions) {
    this.o = o;
    this.writer = new LibraryWriter((doc) => this.write(doc), o.log);
    o.host.onChange((doc) => this.at(doc) && this.writer.changed(doc));
  }

  /** The owner and path of @a docId, or null: it isn't a library of this kind of owner's. */
  private at(docId: string) {
    const at = parseOwnedLibraryDoc(docId);
    return at?.kind === this.o.libraries.kind ? at : null;
  }

  private docId(owner: string, path: string) {
    return ownedLibraryDocId(this.o.libraries.kind, owner, path);
  }

  private label(owner: string, path: string) {
    return `library ${path} of ${this.o.libraries.kind} ${owner}`;
  }

  private dir(owner: string) {
    return join(this.o.dataDir, OWNERS[this.o.libraries.kind].dir, owner);
  }

  private locked<T>(owner: string, f: () => Promise<T>): Promise<T> {
    const done = (this.running.get(owner) ?? Promise.resolve()).catch(() => {}).then(f);
    this.running.set(owner, done);
    void done.catch(() => {}).finally(() => this.running.get(owner) === done && this.running.delete(owner));
    return done;
  }

  /** The files of library @a path among @a list, by their names in it. */
  private async read(owner: string, path: string, list: OwnedFile[]) {
    const files = new Map<string, Uint8Array>();
    for (const [name, f] of libraryFiles(path, list.map((f) => [f.path, f] as const))) files.set(name, await this.o.libraries.data(owner, f));
    return files;
  }

  /** The document of an owner's library (the host's opener), or null: there is no such library. Throws KiCad's message
   *  for one it can't read completely. */
  async open(docId: string): Promise<DocSession | null> {
    const at = this.at(docId);
    if (!at) return null;
    const { owner, path } = at;
    const { libraries } = this.o;
    const name = await this.o.nameOf(owner);
    // (A save that finishes while the files are read would leave the document with the ones it replaced: again)
    let files: Map<string, Uint8Array>;
    for (;;) {
      const n = libraries.saveCount(owner);
      try {
        files = await this.read(owner, path, await libraries.files(owner));
      } catch (e) {
        if (libraries.saveCount(owner) === n) throw e;
        continue; // (the replaced file's blob is gone)
      }
      if (libraries.saveCount(owner) === n) break;
    }
    if (!files.size) return null;
    const { session, unwritten } = openLibrarySession({
      core: this.o.core,
      db: this.o.db,
      jobs: this.o.jobsFor(docId),
      docId,
      path,
      dir: libraryDir(this.dir(owner), path),
      files,
      changed: () => ({ author: name, source: this.source(owner) }),
      checkpointEvery: this.o.checkpointEvery,
      checkpointReplayMs: this.o.checkpointReplayMs,
      log: (msg) => this.o.log(`${this.label(owner, path)}: ${msg}`),
    });
    if (unwritten) this.writer.changed(docId);
    this.o.log(`${this.label(owner, path)} opened at seq ${session.seq}`);
    return session;
  }

  /** When the document was made: its first version, which stays as it is (ms). */
  madeAt(docId: string) {
    const { owner, path } = this.at(docId)!;
    return statSync(join(libraryDir(this.dir(owner), path), "base.json")).mtimeMs;
  }

  /** Where a changed file came from (there is no import log to number it by). */
  private source(owner: string) {
    return { doc: `libraries:${owner}`, seq: Date.now(), what: "Update files" };
  }

  /** The owner's libraries that have a document, open or not. */
  private records(owner: string, list: OwnedFile[]): { dir: string; record: LibraryRecord }[] {
    const paths = new Set(list.map((f) => libraryOf(f.path)?.path));
    return libraryRecords(this.dir(owner)).filter((l) => paths.has(l.record.path));
  }

  private unwritten(docId: string, dir: string, record: LibraryRecord) {
    return (this.o.host.peek(docId)?.seq ?? fileJournalLast(dir)) !== record.written.seq;
  }

  /** Write a document into its library's file, if it has edits the file doesn't. */
  private async write(docId: string): Promise<void> {
    const at = this.at(docId);
    if (at) await this.locked(at.owner, () => this.writeLocked(at.owner, at.path));
  }

  private async writeLocked(owner: string, path: string): Promise<void> {
    const docId = this.docId(owner, path);
    const lease = await this.o.host.acquire(docId);
    if (!lease) return this.writer.settled(docId);
    try {
      const { doc } = lease;
      const dir = libraryDir(this.dir(owner), path);
      const record = readRecord(dir);
      if (!record) throw new Error(`${dir} has no record of what it wrote`);
      if (doc.seq === record.written.seq) return this.writer.settled(docId);
      const list = await this.o.libraries.files(owner);
      const now = await this.read(owner, path, list);
      if (!now.size) return this.writer.settled(docId);

      const seq = doc.seq;
      const { files, newer } = doc.exportLibrary(now);
      if (newer.length) this.o.log(`${this.label(owner, path)}: written in this KiCad's format, for ${newer.join(", ")}`);
      const pending = { seq, files: filesHash(files) };
      if (filesHash(now) !== pending.files) {
        const { folder } = libraryOf(path)!;
        // (Before the file list changes: library-docs.ts)
        writeRecord(dir, { ...record, pending });
        await this.o.libraries.save(owner, {
          files: new Map([...files].map(([name, data]) => [pathInProject(path, folder, name), data])),
          remove: [...now.keys()].filter((name) => !files.has(name)).map((name) => pathInProject(path, folder, name)),
        });
        this.o.onSaved?.(owner);
      }
      writeRecord(dir, { path, written: pending });
      // (Edits made meanwhile are written next time)
      this.writer.settled(docId);
      if (doc.seq !== seq) this.writer.changed(docId);
    } finally {
      lease.release();
    }
  }

  /** Write every library of the owner's that has edits its file doesn't, before their files are read. One that fails is
   *  read as last written (its edits are in its journal, and the writer tries again): it must not keep anyone from the
   *  owner's other libraries, which every project page asks for. */
  async settle(owner: string): Promise<void> {
    for (const { dir, record } of this.records(owner, await this.o.libraries.files(owner))) {
      const docId = this.docId(owner, record.path);
      if (!this.unwritten(docId, dir, record)) continue;
      await this.write(docId).catch((e) => {
        this.o.log(`${this.label(owner, record.path)}: writing its file failed: ${(e as Error).stack ?? e}`);
        this.writer.changed(docId);
      });
    }
  }

  /** Save the owner's files as the user named @a by changed them (Manage Symbol Libraries), and take the changed
   *  libraries into their documents. */
  save(owner: string, change: LibrariesChange, by: string): Promise<OwnedFile[]> {
    return this.locked(owner, async () => {
      const { libraries, host } = this.o;
      const touched = new Set([...change.files.keys(), ...(change.remove ?? [])].map((p) => libraryOf(p)?.path));
      const open: { lease: DocLease; library: OpenLibrary; files: Map<string, Uint8Array> }[] = [];
      try {
        for (const { dir, record } of this.records(owner, await libraries.files(owner))) {
          const { path } = record;
          if (!touched.has(path)) continue;
          // (Its own edits first, so its history has them)
          await this.writeLocked(owner, path);
          const files = await this.read(owner, path, await libraries.files(owner));
          for (const p of change.remove ?? []) if (libraryOf(p)?.path === path) files.delete(posix.basename(p));
          for (const [p, data] of change.files) if (libraryOf(p)?.path === path) files.set(posix.basename(p), data);
          const lease = await host.acquire(this.docId(owner, path));
          if (!lease) continue;
          const library = { path, dir, doc: lease.doc, model: lease.doc.model as LibraryModel };
          open.push({ lease, library, files });
          // (A file KiCad can't read is refused before anything is saved)
          if (files.size) planLibrary(library, files);
        }
        const after = await libraries.save(owner, change);
        this.o.onSaved?.(owner);
        for (const { library, files } of open) {
          const { doc, dir, path } = library;
          if (files.size) {
            const { ops } = planLibrary(library, files);
            const r = ops.length ? doc.applyImport(doc.seq, ops, by, this.source(owner)) : null;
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
    const root = join(this.o.dataDir, OWNERS[this.o.libraries.kind].dir);
    if (!existsSync(root)) return;
    for (const owner of readdirSync(root)) {
      if (!existsSync(join(root, owner, "lib"))) continue;
      for (const { dir, record } of this.records(owner, await this.o.libraries.files(owner))) {
        const docId = this.docId(owner, record.path);
        if (this.unwritten(docId, dir, record)) this.writer.changed(docId);
      }
    }
  }

  /** Write no more (the server is stopping). */
  close() {
    this.writer.close();
  }
}
