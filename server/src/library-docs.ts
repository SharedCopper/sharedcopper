// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Libraries as documents (plans/symbol-editor.md): which files are one library, a library document's id and directory,
// and how it and the file it was made from stay the same. For a project's libraries projects.ts opens the documents,
// writes them out (as imports, so filesAt(), git and the library caches in open pages see an ordinary file change) and
// takes imported files into them; for a user's own and an organization's owned-library-docs.ts does. "The project's
// file" below is any of theirs.
//
//   <data>/projects/<id>/lib/<hash of its path>/    a document's directory, as sch/ is (projects.ts), and
//   <data>/users/<id>/lib/<hash of its path>/       a user's, beside their libraries' blobs (owned-libs.ts), and
//   <data>/orgs/<id>/lib/<hash of its path>/        an organization's
//     library.json    its path, and which version of the document the project's file holds
//
// The file follows the document (writeAt()), and the document follows a file changed any other way:
//  - `written` is the document's seq in the project's file, and that file's hash
//  - `pending` is what a write-out is about to put there. A crash after the project's file list changed and
//    before `written` did would otherwise look like someone else's change, and undo the edits made since.
//
// A kind of library is an entry in LIBRARY_KINDS and a model (model.ts libraryModel()).

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { sha256 } from "./blobs.ts";
import { writeAtomic } from "./journal.ts";

/** A library document's id: "lib:<project id>/<path of its file or folder in the project>". */
export const LIB_DOC_PREFIX = "lib:";

/** Who has libraries outside any project: a user (theirs alone), or an organization (for every project in it). */
export type OwnerKind = "user" | "org";

/** Such a library's: "ulib:<user id>/<path of its file or folder among their libraries>", or "olib:<org id>/<path>". */
const OWNED_DOC_PREFIX: Record<OwnerKind, string> = { user: "ulib:", org: "olib:" };

/** The import source of a library's write-outs: git joins them to the edits around them (git-plan.ts). */
export const LIBRARY_EDITS = "Library edits";

/** A library is written to the project's file this long after its last edit... */
export const WRITE_AFTER_MS = 20_000;
/** ...and at least this often while it is being edited. */
export const WRITE_EVERY_MS = 5 * 60_000;

/** The kinds of library that hold parts a design places. */
export type PartLibraryKind = "symbols" | "footprints";
/** (A drawing sheet is a file of the project's that opens as a document of its own, as a library does) */
export type LibraryKind = PartLibraryKind | "sheets";

/** The kinds of library that open as documents: a folder of files (@a folder), or (@a alone) one file. A footprint's
 *  file outside a .pretty folder is no library to KiCad. */
const LIBRARY_KINDS: { kind: LibraryKind; file: RegExp; folder?: RegExp; alone: boolean }[] = [
  { kind: "symbols", file: /\.kicad_sym$/i, folder: /\.kicad_symdir$/i, alone: true },
  { kind: "footprints", file: /\.kicad_mod$/i, folder: /\.pretty$/i, alone: false },
  { kind: "sheets", file: /\.kicad_wks$/i, alone: true },
];

/** A library's path in its project (or among its owner's), and what it is. */
export interface LibraryPath {
  path: string;
  folder: boolean;
  kind: LibraryKind;
}

export const libraryDocId = (project: string, path: string) => `${LIB_DOC_PREFIX}${project}/${path}`;

export const ownedLibraryDocId = (kind: OwnerKind, owner: string, path: string) => `${OWNED_DOC_PREFIX[kind]}${owner}/${path}`;

/** The project and path a project's library document's id names, or null if it isn't one. */
export function parseLibraryDoc(id: string): { project: string; path: string } | null {
  const at = parseDoc(LIB_DOC_PREFIX, id);
  return at && { project: at.owner, path: at.path };
}

/** The owner and path that a user's or an organization's library document's id names, or null if it isn't one. */
export function parseOwnedLibraryDoc(id: string): { kind: OwnerKind; owner: string; path: string } | null {
  for (const kind of ["user", "org"] as const) {
    const at = parseDoc(OWNED_DOC_PREFIX[kind], id);
    if (at) return { kind, ...at };
  }
  return null;
}

function parseDoc(prefix: string, id: string) {
  if (!id.startsWith(prefix)) return null;
  const rest = id.slice(prefix.length);
  const slash = rest.indexOf("/");
  const path = rest.slice(slash + 1);
  return slash > 0 && path && libraryOf(path)?.path === path ? { owner: rest.slice(0, slash), path } : null;
}

/** The library a project's file (or a library's own path) belongs to, or null: not in one that opens as a document. */
export function libraryOf(path: string): LibraryPath | null {
  for (const { kind, file, folder, alone } of LIBRARY_KINDS) {
    if (folder?.test(path)) return { path, folder: true, kind };
    if (folder?.test(posix.dirname(path)) && file.test(path)) return { path: posix.dirname(path), folder: true, kind };
    if (alone && file.test(path)) return { path, folder: false, kind };
  }
  return null;
}

/** A library's files among @a files (a project's, by path), by their names in the library. */
export function libraryFiles<T>(library: string, files: Iterable<readonly [string, T]>): Map<string, T> {
  const out = new Map<string, T>();
  for (const [p, data] of files) if (libraryOf(p)?.path === library) out.set(posix.basename(p), data);
  return out;
}

/** The path in the project (or among its owner's libraries) of a library's file @a name. */
export const pathInProject = (library: string, folder: boolean, name: string) => (folder ? `${library}/${name}` : library);

/** The files of a library as one hash, by their names and contents. */
export function filesHash(files: Iterable<readonly [string, Uint8Array]>): string {
  const h = createHash("sha256");
  for (const [name, data] of [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) h.update(`${name}\0${sha256(data)}\n`);
  return h.digest("hex");
}

/** A version of the document that the project's file holds (or is about to). */
export interface WrittenVersion {
  seq: number;
  files: string;
}

export interface LibraryRecord {
  path: string;
  written: WrittenVersion;
  pending?: WrittenVersion;
}

/** The directory of a library document of the project (or other owner) kept in @a ownerDir. */
export const libraryDir = (ownerDir: string, path: string) =>
  join(ownerDir, "lib", createHash("sha256").update(path).digest("hex").slice(0, 16));

const RECORD = "library.json";

export function readRecord(dir: string): LibraryRecord | null {
  const file = join(dir, RECORD);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as LibraryRecord) : null;
}

export const writeRecord = (dir: string, record: LibraryRecord) => writeAtomic(join(dir, RECORD), JSON.stringify(record));

/** Every library of a project (or other owner) that has ever been a document, with its directory. */
export function libraryRecords(ownerDir: string): { dir: string; record: LibraryRecord }[] {
  const root = join(ownerDir, "lib");
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((name) => {
    const dir = join(root, name);
    const record = readRecord(dir);
    return record ? [{ dir, record }] : [];
  });
}

/**
 * What a document finds when it opens at @a seq, with the project's files hashing to @a files:
 *  - "same": the project's file is the version in the record's `written` (which says if edits are still to write)
 *  - "changed": the file isn't one this document wrote: its differences come in as a group
 * The record comes back with a write-out that a crash cut short settled.
 */
export function reconcile(record: LibraryRecord, files: string): { record: LibraryRecord; state: "same" | "changed" } {
  const { pending, ...rest } = record;
  if (files === record.written.files) return { record: rest, state: "same" };
  if (pending && files === pending.files) return { record: { ...rest, written: pending }, state: "same" };
  return { record: rest, state: "changed" };
}

/** When a library whose last edit was at @a lastEdit, and whose oldest unwritten one at @a firstEdit, is written. */
export const writeAt = (firstEdit: number, lastEdit: number) => Math.min(lastEdit + WRITE_AFTER_MS, firstEdit + WRITE_EVERY_MS);

/** The library documents with edits to write, and the timers that write them. */
export class LibraryWriter {
  private readonly dirty = new Map<string, { first: number; timer: NodeJS.Timeout }>();
  private readonly write: (doc: string) => Promise<void>;
  private readonly log: (msg: string) => void;

  /** @a write puts the document's version now into the project's file. */
  constructor(write: (doc: string) => Promise<void>, log: (msg: string) => void) {
    this.write = write;
    this.log = log;
  }

  /** The document changed. */
  changed(doc: string, now = Date.now()) {
    const was = this.dirty.get(doc);
    if (was) clearTimeout(was.timer);
    const first = was?.first ?? now;
    this.arm(doc, first, writeAt(first, now) - now);
  }

  private arm(doc: string, first: number, ms: number) {
    const timer = setTimeout(() => {
      this.write(doc).catch((e) => {
        // The edits are safe in the document's journal: try again, and again when it is next opened
        this.log(`${doc}: writing the project's file failed: ${(e as Error).stack ?? e}`);
        if (this.dirty.get(doc)?.timer === timer) this.arm(doc, first, WRITE_EVERY_MS);
      });
    }, Math.max(0, ms));
    timer.unref();
    this.dirty.set(doc, { first, timer });
  }

  /** The project's file holds the document's version now (or the document is gone). */
  settled(doc: string) {
    const was = this.dirty.get(doc);
    if (was) clearTimeout(was.timer);
    this.dirty.delete(doc);
  }

  close() {
    for (const { timer } of this.dirty.values()) clearTimeout(timer);
    this.dirty.clear();
  }
}
