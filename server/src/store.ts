// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Boards on disk (the data volume), one directory each:
//
//   <data>/boards/<id>/
//     meta.json                 name, title, who uploaded it and when, the uploaded file's format
//     upload.kicad_pcb          the file as uploaded (never modified)
//     upload.kicad_pro          its project, if one was uploaded
//     base.kicad_pcb            the canonical save at seq 0 (checkpoint 0)
//     journal.jsonl             one line per accepted op group (seq 1..n): the source of truth
//     journal.idx               the journal's line offsets (B1; rebuilt when missing)
//     journal.cost              each group's cost, the ms to apply it (B1c; NaN until measured)
//     checkpoints/<seq>.kicad_pcb.gz   permanent canonical saves (B1; gzip since B1c, plain
//                               .kicad_pcb before): at most CHECKPOINT_EVERY groups apart and once
//                               the groups since the last cost CHECKPOINT_REPLAY_MS to replay (B1c);
//                               any seq is rebuilt from the nearest one at or below it
//     snapshot.json             {seq, file}: the newest snapshot
//     snapshot-<seq>.kicad_pcb  the canonical save at that seq (start-up shortcut only)
//     names.json                named versions (B1)
//
// (journal.ts has the storage seam these files are one backend of.) A document opens (into the
// server's core) on first use and stays open. A snapshot is written when a document has changed and
// either enough groups or enough time have passed, and for every changed document at shutdown, so a
// restart replays at most a short journal tail. Every write that replaces a file goes through a
// temporary file and a rename. A deleted board's directory moves to the trash (trash.ts), its open
// document closed.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { KiCadCore } from "./core.ts";
import type { JobRunner } from "./jobs.ts";
import { fileDocStorage } from "./journal.ts";
import { DocSession } from "./session.ts";
import type { DeletedItem, Trash, TrashEntry } from "./trash.ts";

export interface BoardMeta {
  id: string;
  /** File stem, e.g. "esp-xb2-head": the board's name in KiCad and in downloads. */
  name: string;
  /** Optional title shown in the list. */
  title?: string;
  createdAt: number;
  uploadedBy?: string;
  /** `(version N)` of the uploaded file, and the KiCad release that wrote it. */
  fileVersion: number | null;
  generatorVersion: string | null;
  hasPro: boolean;
  bytes: number;
  /** The project this board belongs to (projects.ts), if it came with one. */
  project?: string;
}

export interface StoreOptions {
  dataDir: string;
  core: KiCadCore;
  jobs: JobRunner;
  /** Snapshot after this many groups since the last one... */
  snapshotEvery: number;
  /** ...or when a changed document has had no snapshot for this long (ms). */
  snapshotIntervalMs: number;
  /** A permanent checkpoint at most this many groups apart (history rebuilds start from them)... */
  checkpointEvery: number;
  /** ...and once the groups since the last one cost this long to replay (ms; default
   *  CHECKPOINT_REPLAY_MS in session.ts; 0: by the number of groups only). */
  checkpointReplayMs?: number;
  /** Where deleted boards go. */
  trash: Trash;
  log?: (msg: string) => void;
}

const ID_RE = /^[a-z0-9]{6,32}$/;

function writeAtomic(path: string, data: string | Uint8Array) {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

/** The header fields of a .kicad_pcb file that say which KiCad wrote it. */
export function fileVersionOf(pcb: Uint8Array) {
  const head = Buffer.from(pcb.subarray(0, 400)).toString("utf8");
  if (!/^\s*\(kicad_pcb\b/.test(head)) return null;
  const version = /\(version\s+(\d+)\)/.exec(head);
  const gen = /\(generator_version\s+"([^"]*)"\)/.exec(head);
  return { fileVersion: version ? Number(version[1]) : null, generatorVersion: gen ? gen[1] : null };
}

export class BoardStore {
  /** The current seq of another document (a project's schematic), for op groups computed from it
   *  (Update PCB from Schematic); set by main.ts once the project store exists. */
  seqOf: (doc: string) => number | undefined = () => undefined;

  private readonly dir: string;
  private readonly opts: StoreOptions;
  private readonly open = new Map<string, DocSession>();
  private readonly snapshotAt = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;

  constructor(opts: StoreOptions) {
    this.opts = opts;
    this.dir = join(opts.dataDir, "boards");
    mkdirSync(this.dir, { recursive: true });
    this.timer = setInterval(() => this.snapshotDue(false), Math.min(opts.snapshotIntervalMs, 10_000));
    this.timer.unref();
  }

  private log(msg: string) {
    (this.opts.log ?? console.log)(msg);
  }

  private boardDir(id: string) {
    if (!ID_RE.test(id)) throw new Error(`bad board id ${JSON.stringify(id)}`);
    return join(this.dir, id);
  }

  has(id: string) {
    return ID_RE.test(id) && existsSync(join(this.dir, id, "meta.json"));
  }

  meta(id: string): BoardMeta {
    return JSON.parse(readFileSync(join(this.boardDir(id), "meta.json"), "utf8")) as BoardMeta;
  }

  /** Every board, newest first, with live state where the document is open. */
  list() {
    const out = [];
    for (const id of readdirSync(this.dir)) {
      if (!this.has(id)) continue;
      const meta = this.meta(id);
      const s = this.open.get(id);
      const journal = join(this.boardDir(id), "journal.jsonl");
      const lastChange = s?.lastChange || (existsSync(journal) && statSync(journal).size ? statSync(journal).mtimeMs : null);
      out.push({ ...meta, open: !!s, seq: s?.seq ?? null, clients: s ? s.info().clients : [], lastChange });
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  /** Add a board: check that the core loads it, store it and its seq-0 base. Returns its meta. */
  create(input: {
    pcb: Uint8Array;
    pro: Uint8Array | null;
    fileName: string;
    title?: string;
    uploadedBy?: string;
    project?: string;
  }): BoardMeta {
    const header = fileVersionOf(input.pcb);
    if (!header) throw new Error("not a KiCad board file (no (kicad_pcb ...) header)");
    let name = input.fileName.replace(/^.*[\\/]/, "").replace(/\.kicad_pcb$/i, "");
    name = name.replace(/[^A-Za-z0-9._ -]+/g, "_").replace(/^[.\s]+/, "").slice(0, 100) || "board";

    // Loads (or throws with KiCad's parse error) and gives the canonical seq-0 save
    const base = DocSession.baseOf(this.opts.core, input.pcb, input.pro, name);

    const id = randomBytes(8).toString("hex").slice(0, 10);
    const d = this.boardDir(id);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "upload.kicad_pcb"), input.pcb);
    if (input.pro) writeFileSync(join(d, "upload.kicad_pro"), input.pro);
    writeAtomic(join(d, "base.kicad_pcb"), base);
    const meta: BoardMeta = {
      id,
      name,
      title: input.title?.trim().slice(0, 200) || undefined,
      createdAt: Date.now(),
      uploadedBy: input.uploadedBy?.trim().slice(0, 100) || undefined,
      fileVersion: header.fileVersion,
      generatorVersion: header.generatorVersion,
      hasPro: !!input.pro,
      bytes: input.pcb.length,
      project: input.project,
    };
    writeAtomic(join(d, "meta.json"), JSON.stringify(meta, null, 2));
    this.log(`board ${id} created: ${name} (${input.pcb.length} bytes, version ${header.fileVersion})`);
    return meta;
  }

  /** The open document, opening it (base or snapshot + journal replay) on first use. */
  session(id: string): DocSession | null {
    const s = this.open.get(id);
    if (s) return s;
    if (!this.has(id)) return null;
    const d = this.boardDir(id);
    const meta = this.meta(id);
    const t0 = performance.now();
    const pro = existsSync(join(d, "upload.kicad_pro")) ? readFileSync(join(d, "upload.kicad_pro")) : null;
    const log = (msg: string) => this.log(`board ${id}: ${msg}`);
    const session = new DocSession({
      core: this.opts.core,
      id,
      name: meta.name,
      pro,
      jobs: this.opts.jobs,
      storage: fileDocStorage(d, { ext: ".kicad_pcb", baseFile: "base.kicad_pcb", log }),
      checkpointEvery: this.opts.checkpointEvery,
      checkpointReplayMs: this.opts.checkpointReplayMs,
      seqOf: (doc) => this.seqOf(doc),
      log,
    });
    this.open.set(id, session);
    this.snapshotAt.set(id, Date.now());
    const from = session.startedFrom ? `save at seq ${session.startedFrom}` : "base";
    this.log(`board ${id} (${meta.name}) opened at seq ${session.seq} from ${from} + journal in ${(performance.now() - t0).toFixed(0)} ms`);
    return session;
  }

  /** The board as a deleted item names it. */
  item(id: string): DeletedItem {
    const meta = this.meta(id);
    return { kind: "board", id, name: meta.name, title: meta.title ?? null };
  }

  /** The board's directory relative to the data dir (for the trash). */
  relDir(id: string) {
    this.boardDir(id);
    return join("boards", id);
  }

  /** Before the board's directory moves: a snapshot of its open document's unsnapshotted edits. */
  flush(id: string) {
    const s = this.open.get(id);
    if (!s?.groupsSinceSnapshot) return;
    try {
      this.writeSnapshot(id, s);
    } catch (e) {
      this.log(`board ${id}: snapshot failed: ${e}`);
    }
  }

  /** After the board's directory moved: close its open document, telling its clients @a what was deleted. */
  unload(id: string, what: DeletedItem) {
    const s = this.open.get(id);
    this.open.delete(id);
    this.snapshotAt.delete(id);
    s?.deleted(what);
  }

  /** Delete a board (not one of a project's: the caller checks): into the trash, its document closed. */
  remove(id: string): TrashEntry {
    const what = this.item(id);
    this.flush(id);
    const entry = this.opts.trash.move([what], [this.relDir(id)]);
    this.unload(id, what);
    this.log(`board ${id} (${what.name}) deleted: trash/${entry.folder}`);
    return entry;
  }

  private writeSnapshot(id: string, s: DocSession) {
    if (s.writeSnapshot()) this.snapshotAt.set(id, Date.now());
  }

  /** Snapshot the documents that are due (or, with @a all, every changed one). */
  snapshotDue(all: boolean) {
    const now = Date.now();
    for (const [id, s] of this.open) {
      const n = s.groupsSinceSnapshot;
      if (!n) continue;
      if (all || n >= this.opts.snapshotEvery || now - (this.snapshotAt.get(id) ?? 0) >= this.opts.snapshotIntervalMs) {
        try {
          this.writeSnapshot(id, s);
        } catch (e) {
          this.log(`board ${id}: snapshot failed: ${e}`);
        }
      }
    }
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.snapshotDue(true);
  }
}
