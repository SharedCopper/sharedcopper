// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Deleted boards and projects (DELETE /api/boards/<id>, /api/projects/<id>) are moved, not removed,
// into the data volume's trash, one folder per deletion:
//
//   <data>/trash/<UTC time>-<kind>-<id>/      e.g. 20261125T213045Z-project-0a1b2c3d4e
//     projects/<id>/        the project's directory as it was (files' blobs, sch/, git/)
//     boards/<id>/          a board's directory as it was (upload, journal, snapshot)
//
// The folder mirrors the data directory, so restoring is moving its projects/ and boards/ entries
// back and restarting the server (docs/deploy.md). The record of each deletion (when, what, which
// directories) is in the metadata database (db.ts: trash, and the board's or project's `trash`
// column), so a page still open on a deleted document is told so when it reconnects, instead of
// retrying. At start-up, reconcile() takes in what an admin did by hand: an item whose directory is
// back in place is restored, and a folder removed for good takes its items' records with it. (Before
// hosting phase 1 each folder held a deleted.json; db-legacy.ts reads those once.)
//
// In the hosted design a deletion is the same record (D1) with the document's objects left in place
// (R2) until the trash is emptied: no move.

import { existsSync, mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DeletedDoc } from "../../app/src/collab/protocol.ts";
import type { MetaDb } from "./db.ts";

/** A deleted board or project, as the API's answer and the `deleted` message name it. */
export type DeletedItem = DeletedDoc;

export interface TrashEntry {
  /** The deletion's folder name in <data>/trash. */
  folder: string;
  /** ISO time of the deletion (UTC). */
  at: string;
  /** What was deleted: the item asked for first, then what went with it (a project's board). */
  deleted: DeletedItem[];
}

/** 2026-11-25T21:30:45.123Z -> 20261125T213045Z */
const stamp = (iso: string) => iso.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

export class Trash {
  readonly dir: string;
  private readonly dataDir: string;
  private readonly db: MetaDb;
  private readonly log: (msg: string) => void;

  constructor(dataDir: string, db: MetaDb, log: (msg: string) => void = console.log) {
    this.dataDir = dataDir;
    this.db = db;
    this.log = log;
    this.dir = join(dataDir, "trash");
    mkdirSync(this.dir, { recursive: true });
  }

  /** The deletion that took a board or project, if it is in the trash. */
  find(kind: DeletedItem["kind"], id: string): TrashEntry | undefined {
    const folder = this.db.trashOf(kind, id);
    const r = folder ? this.db.trashRecord(folder) : undefined;
    return r && { folder: r.folder, at: r.at, deleted: r.deleted };
  }

  /**
   * Move directories of the data dir into a new trash folder and record it (all or nothing: a failed
   * move puts the ones already moved back). @a dirs are paths relative to the data dir
   * ("boards/<id>"), one per item of @a deleted; the first item names the folder.
   */
  move(deleted: DeletedItem[], dirs: string[]): TrashEntry {
    if (deleted.length !== dirs.length) throw new Error("one directory per deleted item");
    const at = new Date().toISOString();
    const folder = `${stamp(at)}-${deleted[0].kind}-${deleted[0].id}`;
    const target = join(this.dir, folder);
    if (existsSync(target)) throw new Error(`trash folder ${folder} already exists`);
    mkdirSync(target);
    const moved: string[] = [];
    const undo = () => {
      for (const rel of moved.reverse()) renameSync(join(target, rel), join(this.dataDir, rel));
    };
    try {
      for (const rel of dirs) {
        mkdirSync(dirname(join(target, rel)), { recursive: true });
        renameSync(join(this.dataDir, rel), join(target, rel));
        moved.push(rel);
      }
      this.db.transaction(() => {
        this.db.addTrash({ folder, at, deleted, dirs });
        for (const item of deleted) this.db.setTrash(item.kind, item.id, folder);
      });
    } catch (e) {
      undo();
      throw e;
    }
    return { folder, at, deleted };
  }

  /**
   * Take in what was done to the trash by hand while the server was stopped (docs/deploy.md): an
   * item whose directory is back in the data dir (and no longer in its folder) is restored; the items
   * of a folder that is gone, their directories nowhere, are forgotten.
   */
  reconcile() {
    for (const r of this.db.trashRecords()) {
      const folderThere = existsSync(join(this.dir, r.folder));
      let left = 0;
      for (const [i, item] of r.deleted.entries()) {
        const rel = r.dirs[i];
        const live = existsSync(join(this.dataDir, rel));
        const trashed = existsSync(join(this.dir, r.folder, rel));
        if (this.db.trashOf(item.kind, item.id) !== r.folder) continue;
        if (live && !trashed) {
          this.db.setTrash(item.kind, item.id, null);
          this.log(`trash: ${item.kind} ${item.id} (${item.name}) is back in ${rel}: restored`);
        } else if (!folderThere && !live) {
          this.db.purge(item.kind, item.id);
          this.log(`trash: ${r.folder} was removed: ${item.kind} ${item.id} (${item.name}) is gone for good`);
        } else left++;
      }
      if (!left) this.db.removeTrash(r.folder);
    }
  }
}
