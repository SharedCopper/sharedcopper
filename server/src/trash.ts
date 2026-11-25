// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Deleted boards and projects (DELETE /api/boards/<id>, /api/projects/<id>) are moved, not removed,
// into the data volume's trash, one folder per deletion:
//
//   <data>/trash/<UTC time>-<kind>-<id>/      e.g. 20261125T213045Z-project-0a1b2c3d4e
//     deleted.json          when, and what: [{kind, id, name, title}] (the project first, then its board)
//     projects/<id>/        the project's directory as it was (meta.json, files/, sch/)
//     boards/<id>/          a board's directory as it was (meta.json, upload, journal, snapshot)
//
// The folder mirrors the data directory, so restoring is moving its projects/ and boards/ entries
// back and restarting the server (docs/deploy.md). The server keeps an index of what is in the trash
// so that a page still open on a deleted document is told so when it reconnects, instead of retrying.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DeletedDoc } from "../../app/src/collab/protocol.ts";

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

const key = (kind: DeletedItem["kind"], id: string) => `${kind}:${id}`;

/** 2026-11-25T21:30:45.123Z -> 20261125T213045Z */
const stamp = (iso: string) => iso.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

export class Trash {
  readonly dir: string;
  private readonly dataDir: string;
  /** Every item in the trash ("board:<id>", "project:<id>") -> the deletion that took it. */
  private readonly index = new Map<string, TrashEntry>();

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.dir = join(dataDir, "trash");
    mkdirSync(this.dir, { recursive: true });
    for (const folder of readdirSync(this.dir).sort()) {
      const file = join(this.dir, folder, "deleted.json");
      if (!existsSync(file)) continue;
      const entry = JSON.parse(readFileSync(file, "utf8")) as TrashEntry;
      this.remember({ ...entry, folder });
    }
  }

  private remember(entry: TrashEntry) {
    for (const item of entry.deleted) this.index.set(key(item.kind, item.id), entry);
  }

  /** The deletion that took a board or project, if it is in the trash. */
  find(kind: DeletedItem["kind"], id: string): TrashEntry | undefined {
    return this.index.get(key(kind, id));
  }

  /**
   * Move directories of the data dir into a new trash folder (all or nothing: a failed move puts the
   * ones already moved back). @a dirs are paths relative to the data dir ("boards/<id>"); the
   * first item of @a deleted names the folder. Returns the trash entry.
   */
  move(deleted: DeletedItem[], dirs: string[]): TrashEntry {
    const at = new Date().toISOString();
    const folder = `${stamp(at)}-${deleted[0].kind}-${deleted[0].id}`;
    const target = join(this.dir, folder);
    if (existsSync(target)) throw new Error(`trash folder ${folder} already exists`);
    mkdirSync(target);
    const moved: string[] = [];
    try {
      for (const rel of dirs) {
        mkdirSync(dirname(join(target, rel)), { recursive: true });
        renameSync(join(this.dataDir, rel), join(target, rel));
        moved.push(rel);
      }
    } catch (e) {
      for (const rel of moved.reverse()) renameSync(join(target, rel), join(this.dataDir, rel));
      throw e;
    }
    // Last: a folder without it (a failed move) is not a deletion
    const entry: TrashEntry = { folder, at, deleted };
    writeFileSync(join(target, "deleted.json"), JSON.stringify({ at, deleted }, null, 2));
    this.remember(entry);
    return entry;
  }
}
