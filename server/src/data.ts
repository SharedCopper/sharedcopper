// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The server's documents and data, put together (main.ts, and the store-level tests): the document
// host (doc-host.ts) and, with a data directory, the metadata database (db.ts), the blobs (blobs.ts), the
// trash (trash.ts, with what was done to it by hand taken in), and the boards and projects on them.
//
// The repo model started over (accounts phase 2, plans/repo-model.md "clean slate"): a data dir with
// documents but no database (from before hosting phase 1) stops the server, as one with the old database
// does (db.ts), instead of starting empty beside them.

import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { FsBlobStore } from "./blobs.ts";
import type { KiCadCore } from "./core.ts";
import { DB_FILE, MetaDb } from "./db.ts";
import { LocalDocHost, withDoc } from "./doc-host.ts";
import type { JobRunner } from "./jobs.ts";
import { LIB_DOC_PREFIX, parseLibraryDoc, parseOwnedLibraryDoc, type OwnerKind } from "./library-docs.ts";
import { ProjectStore, SCH_DOC_PREFIX } from "./projects.ts";
import { BoardStore } from "./store.ts";
import { Trash } from "./trash.ts";
import type { OwnedLibraryDocs } from "./owned-library-docs.ts";

export interface DataOptions {
  /** The data directory (null: none, only documents from the command line, in memory). */
  dataDir: string | null;
  core: KiCadCore;
  jobs: JobRunner;
  /** The server's source commit, sent to clients. */
  revision: string | null;
  snapshotEvery: number;
  snapshotIntervalMs: number;
  checkpointEvery: number;
  checkpointReplayMs?: number;
  /** Close a document idle this long (ms); 0: never. */
  idleMs: number;
  log?: (msg: string) => void;
}

export async function openData(opts: DataOptions) {
  const log = opts.log ?? console.log;
  let boards: BoardStore | null = null;
  let projects: ProjectStore | null = null;
  let trash: Trash | null = null;
  let ownedLibraries: Record<OwnerKind, OwnedLibraryDocs> | null = null;
  const host = new LocalDocHost({
    open: async (id) => {
      if (id.startsWith(SCH_DOC_PREFIX)) return (await projects?.openSchematic(id.slice(SCH_DOC_PREFIX.length))) ?? null;
      if (id.startsWith(LIB_DOC_PREFIX)) return (await projects?.openLibrary(id)) ?? null;
      const owned = parseOwnedLibraryDoc(id);
      if (owned) return (await ownedLibraries?.[owned.kind].open(id)) ?? null;
      return (await boards?.openSession(id)) ?? null;
    },
    // What took a document that is in the trash (the board, or its project), if it is
    deleted: (id) => {
      const project = id.startsWith(SCH_DOC_PREFIX) ? id.slice(SCH_DOC_PREFIX.length) : parseLibraryDoc(id)?.project;
      return (project ? trash?.find("project", project) : trash?.find("board", id))?.deleted[0] ?? null;
    },
    revision: opts.revision,
    snapshotEvery: opts.snapshotEvery,
    snapshotIntervalMs: opts.snapshotIntervalMs,
    idleMs: opts.idleMs,
    log,
  });
  /** Users' own libraries and organizations' open as documents too, once there are accounts (main.ts). */
  const openOwnedLibraries = (docs: Record<OwnerKind, OwnedLibraryDocs>) => void (ownedLibraries = docs);
  if (!opts.dataDir) return { host, db: null, blobs: null, trash: null, boards: null, projects: null, openOwnedLibraries };

  const dataDir = resolve(opts.dataDir);
  mkdirSync(dataDir, { recursive: true });
  if (!existsSync(join(dataDir, DB_FILE)))
    for (const dir of ["boards", "projects"])
      if (existsSync(join(dataDir, dir)) && readdirSync(join(dataDir, dir)).length)
        throw new Error(
          `${dataDir} has ${dir}/ but no ${DB_FILE}: it is from before hosting phase 1, and the repo model ` +
            "(accounts phase 2) started over without a migration (plans/repo-model.md, \"clean slate\"): back it up, then start with an empty data dir",
        );
  const db = new MetaDb(join(dataDir, DB_FILE));
  const blobs = new FsBlobStore(dataDir);
  trash = new Trash(dataDir, db, log);
  trash.reconcile();
  const common = { dataDir, core: opts.core, jobs: opts.jobs, db, blobs, host, trash, checkpointEvery: opts.checkpointEvery, checkpointReplayMs: opts.checkpointReplayMs, log };
  const b = new BoardStore(common);
  const p = new ProjectStore({ ...common, boards: b });
  // Update PCB from Schematic's group on a board names the schematic's seq it was computed from
  b.seqOf = (doc) => (doc.startsWith(SCH_DOC_PREFIX) ? p.schLastSeq(doc.slice(SCH_DOC_PREFIX.length)) : undefined);
  b.projectRules = (id) => p.rules(id);
  b.projectFootprints = (id) => p.footprintLibraries(id);
  b.projectSheets = (id) => p.drawingSheets(id);
  b.projectSchematic = { seq: (id) => p.schLastSeq(id), files: (id) => withDoc(host, `${SCH_DOC_PREFIX}${id}`, (doc) => doc.schematicNow()) };
  boards = b;
  projects = p;
  return { host, db, blobs, trash, boards: b, projects: p, openOwnedLibraries };
}

export type Data = Awaited<ReturnType<typeof openData>>;
