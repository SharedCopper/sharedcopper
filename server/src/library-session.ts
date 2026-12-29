// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A library as an open document (plans/symbol-editor.md), whoever's it is: a project's (projects.ts), or a user's own or
// an organization's (owned-library-docs.ts). Those two know where its files are and what a new version of them brings with it; this opens
// the document over them, plans the ops that take a changed file in, and says whose edits a write-out holds.
// library-docs.ts has the bookkeeping they share.

import { posix } from "node:path";
import type { KiCadCore } from "./core.ts";
import type { MetaDb } from "./db.ts";
import { diffDocument, ImportError, type DocPlan } from "./import.ts";
import type { Jobs } from "./jobs.ts";
import { DbNameStore, fileDocStorage, hasFileDocBase, writeFileDocBase } from "./journal.ts";
import { filesHash, libraryOf, readRecord, reconcile, writeRecord } from "./library-docs.ts";
import { libraryModel, type LibraryModel } from "./model.ts";
import { DocSession } from "./session.ts";

/** A library's open document, with where it is kept. */
export interface OpenLibrary {
  path: string;
  dir: string;
  doc: DocSession;
  model: LibraryModel;
}

export interface LibrarySessionOptions {
  core: KiCadCore;
  db: MetaDb;
  jobs: Jobs;
  docId: string;
  /** The library's path among its owner's files, and the document's directory. */
  path: string;
  dir: string;
  /** Its files now, by their names in the library. */
  files: Map<string, Uint8Array>;
  /** Whose the change is when the files changed while the document was closed, and what to call it. */
  changed: () => { author: string; source: { doc: string; seq: number; what: string } };
  checkpointEvery: number;
  checkpointReplayMs?: number;
  log: (msg: string) => void;
}

/**
 * The document of a library: made from its files the first time. Files that changed while it was closed, and that it
 * didn't write itself, come in as a group. `unwritten`: it has edits its files don't. Throws KiCad's message for a
 * library it can't read completely.
 */
export function openLibrarySession(o: LibrarySessionOptions): { session: DocSession; unwritten: boolean } {
  const { path, dir, files, log } = o;
  const model = libraryModel(o.core, libraryOf(path)!);
  const hash = filesHash(files);
  if (!hasFileDocBase(dir, "base.json")) {
    const h = model.fromFiles(files);
    let first: Uint8Array;
    try {
      first = model.save(h);
    } finally {
      model.free(h);
    }
    // (As a schematic's: the base is what loading a save gives)
    const again = model.load(first);
    try {
      writeFileDocBase(dir, "base.json", model.save(again));
    } finally {
      model.free(again);
    }
  }
  const session = new DocSession({
    core: o.core,
    model,
    id: o.docId,
    name: posix.basename(path),
    pro: null,
    jobs: o.jobs,
    storage: fileDocStorage(dir, { ext: ".json", baseFile: "base.json", names: new DbNameStore(o.db, o.docId), log }),
    checkpointEvery: o.checkpointEvery,
    checkpointReplayMs: o.checkpointReplayMs,
    log,
  });
  const found = reconcile(readRecord(dir) ?? { path, written: { seq: 0, files: hash } }, hash);
  let record = found.record;
  if (found.state === "changed") {
    const plan = planLibrary({ path, dir, doc: session, model }, files);
    if (plan.ops.length) {
      const { author, source } = o.changed();
      const r = session.applyImport(session.seq, plan.ops, author, source);
      if (!r.ok) throw new Error(`${path} changed, and the change doesn't apply: ${r.error}`);
    }
    log(`its file changed outside the document: ${plan.ops.length} op(s)`);
    record = { path, written: { seq: session.seq, files: hash } };
  }
  writeRecord(dir, record);
  return { session, unwritten: session.seq !== record.written.seq };
}

/** The ops that make a library's document into its files @a files. */
export function planLibrary({ path, doc, model }: OpenLibrary, files: Map<string, Uint8Array>): DocPlan {
  const live = doc.copyNow();
  try {
    let target: number;
    try {
      target = model.fromFilesLike(live, files);
    } catch (e) {
      throw new ImportError(422, `KiCad couldn't read all of ${path}: ${(e as Error).message}`);
    }
    try {
      return diffDocument(model, live, target, () => doc.copyNow());
    } finally {
      model.free(target);
    }
  } finally {
    model.free(live);
  }
}

/** Who made most of a document's versions after @a from up to @a to (the latest, on a tie). */
export function mainAuthor(doc: DocSession, from: number, to: number) {
  const count = new Map<string, number>();
  for (const v of doc.versions(from, to)) {
    const a = v.author ?? "someone";
    const n = (count.get(a) ?? 0) + 1;
    count.delete(a);
    count.set(a, n);
  }
  let best = "someone";
  for (const [a, n] of count) if (n >= (count.get(best) ?? 0)) best = a;
  return best;
}
