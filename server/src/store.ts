// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Boards: each one's metadata (name, title, who uploaded it and when, the uploaded file's format) is
// a row of the metadata database (db.ts: boards), its upload is in the blob store (blobs.ts), and its
// document's storage (journal.ts) is a directory of the data volume:
//
//   <data>/boards/<id>/
//     upload.kicad_pcb          the file as uploaded (never modified; blob boards/<id>/upload.kicad_pcb)
//     upload.kicad_pro          its project, if one was uploaded (blob)
//     base.kicad_pcb            the canonical save at seq 0 (checkpoint 0)
//     journal.jsonl             one line per accepted op group (seq 1..n): the source of truth
//     journal.idx               the journal's line offsets (B1; rebuilt when missing)
//     journal.cost              each group's cost, the ms to apply it (B1c; NaN until measured)
//     checkpoints/<seq>.kicad_pcb.gz   permanent canonical saves (B1; gzip since B1c, plain
//                               .kicad_pcb before): at most CHECKPOINT_EVERY groups apart and once
//                               the groups since the last cost CHECKPOINT_REPLAY_MS to replay (B1c);
//                               any seq is rebuilt from the nearest one at or below it
//     project-files/<seq>.kicad_pro    its project file after each edit that changed it (B3a)
//     snapshot.json             {seq, file}: the newest snapshot
//     snapshot-<seq>.kicad_pcb  the canonical save at that seq (start-up shortcut only)
//
// The document host (doc-host.ts) opens a board's document on first use (openSession()), writes its
// snapshots and closes it when idle; this store makes, lists and deletes boards. A deleted board's
// directory moves to the trash (trash.ts), its open document closed.

import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { BlobStore } from "./blobs.ts";
import type { KiCadCore } from "./core.ts";
import type { MetaDb } from "./db.ts";
import type { DocHost } from "./doc-host.ts";
import type { JobRunner, Jobs, SchematicFiles } from "./jobs.ts";
import { DbNameStore, fileDocStorage, fileJournalChanged, fileJournalLast, writeFileDocBase } from "./journal.ts";
import { splitRules, withRules } from "./rules.ts";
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
  /** Its repo (accounts-db.ts): its project's, or its own when uploaded alone. */
  repo: string;
  /** The project this board belongs to (projects.ts), if it came with one. */
  project?: string;
}

export interface StoreOptions {
  dataDir: string;
  core: KiCadCore;
  jobs: JobRunner;
  db: MetaDb;
  blobs: BlobStore;
  /** Where the documents are open (doc-host.ts). */
  host: DocHost;
  /** A permanent checkpoint at most this many groups apart (history rebuilds start from them)... */
  checkpointEvery: number;
  /** ...and once the groups since the last one cost this long to replay (ms; default
   *  CHECKPOINT_REPLAY_MS in session.ts; 0: by the number of groups only). */
  checkpointReplayMs?: number;
  /** Where deleted boards go. */
  trash: Trash;
  log?: (msg: string) => void;
}

export const ID_RE = /^[a-z0-9]{6,32}$/;
const BASE = "base.kicad_pcb";

/** The header fields of a .kicad_pcb file that say which KiCad wrote it. */
export function fileVersionOf(pcb: Uint8Array) {
  const head = Buffer.from(pcb.subarray(0, 400)).toString("utf8");
  if (!/^\s*\(kicad_pcb\b/.test(head)) return null;
  const version = /\(version\s+(\d+)\)/.exec(head);
  const gen = /\(generator_version\s+"([^"]*)"\)/.exec(head);
  return { fileVersion: version ? Number(version[1]) : null, generatorVersion: gen ? gen[1] : null };
}

export class BoardStore {
  /** The project's .kicad_dru (projects.ts), for a project board made before boards held their rules. */
  projectRules?: (project: string) => Promise<string | null>;
  /** The project's footprint library table and libraries, by path (projects.ts), for its board's DRC. */
  projectFootprints?: (project: string) => Promise<Record<string, Uint8Array>>;
  /** The project's drawing sheets (projects.ts). */
  projectSheets?: (project: string) => Promise<Record<string, Uint8Array>>;
  /** The project's schematic: its seq, and its files (projects.ts). */
  projectSchematic?: { seq(project: string): number | undefined; files(project: string): Promise<SchematicFiles | null> };
  /** The same of the organization that board @a id is in (main.ts). */
  orgFootprints?: (id: string) => Promise<Record<string, Uint8Array>>;
  /** The current seq of another document (a project's schematic), for op groups computed from it
   *  (Update PCB from Schematic); set by main.ts once the project store exists. */
  seqOf: (doc: string) => number | undefined = () => undefined;
  /** The jobs document @a doc runs, counted for its org (quotas.ts; main.ts sets it). Unset: the runner's, uncounted. */
  jobsFor: ((doc: string) => Jobs) | null = null;

  private readonly dir: string;
  private readonly opts: StoreOptions;

  constructor(opts: StoreOptions) {
    this.opts = opts;
    this.dir = join(opts.dataDir, "boards");
  }

  private log(msg: string) {
    (this.opts.log ?? console.log)(msg);
  }

  private boardDir(id: string) {
    if (!ID_RE.test(id)) throw new Error(`bad board id ${JSON.stringify(id)}`);
    return join(this.dir, id);
  }

  has(id: string) {
    return ID_RE.test(id) && !!this.opts.db.board(id);
  }

  meta(id: string): BoardMeta {
    const meta = ID_RE.test(id) ? this.opts.db.board(id) : undefined;
    if (!meta) throw new Error(`no board ${id}`);
    return meta;
  }

  count() {
    return this.opts.db.boardCount();
  }

  /** Every board, newest first, with live state where the document is open. */
  list() {
    return this.opts.db.boards().map((meta) => {
      const s = this.opts.host.peek(meta.id);
      return { ...meta, open: !!s, seq: s?.seq ?? null, clients: s ? s.info().clients : [], lastChange: this.lastChange(meta.id) };
    });
  }

  /** When the board last changed (ms), or null: never edited. The document stays closed. */
  lastChange(id: string): number | null {
    return this.opts.host.peek(id)?.lastChange || fileJournalChanged(this.boardDir(id));
  }

  /** Add a board: check that the core loads it, store it and its seq-0 base. Returns its meta. */
  async create(input: {
    pcb: Uint8Array;
    pro: Uint8Array | null;
    fileName: string;
    title?: string;
    uploadedBy?: string;
    repo: string;
    project?: string;
  }): Promise<BoardMeta> {
    const header = fileVersionOf(input.pcb);
    if (!header) throw new Error("not a KiCad board file (no (kicad_pcb ...) header)");
    let name = input.fileName.replace(/^.*[\\/]/, "").replace(/\.kicad_pcb$/i, "");
    name = name.replace(/[^A-Za-z0-9._ -]+/g, "_").replace(/^[.\s]+/, "").slice(0, 100) || "board";

    // Loads (or throws with KiCad's parse error) and gives the canonical seq-0 save
    const base = DocSession.baseOf(this.opts.core, input.pcb, input.pro, name);

    const id = randomBytes(8).toString("hex").slice(0, 10);
    const { blobs } = this.opts;
    await blobs.put(`boards/${id}/upload.kicad_pcb`, input.pcb);
    if (input.pro) await blobs.put(`boards/${id}/upload.kicad_pro`, input.pro);
    writeFileDocBase(this.boardDir(id), BASE, base);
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
      repo: input.repo,
      project: input.project,
    };
    this.opts.db.addBoard(meta);
    this.log(`board ${id} created: ${name} (${input.pcb.length} bytes, version ${header.fileVersion})`);
    return meta;
  }

  /** The board's document, opened (base or snapshot + journal replay): the host's opener, once per
   *  opening. Null if there is no such board. */
  async openSession(id: string): Promise<DocSession | null> {
    if (!this.has(id)) return null;
    const d = this.boardDir(id);
    const meta = this.meta(id);
    let pro = meta.hasPro ? await this.opts.blobs.get(`boards/${id}/upload.kicad_pro`) : null;
    if (meta.hasPro && !pro) throw new Error(`board ${id}: its upload.kicad_pro is missing`);
    // A project made before boards held their custom rules: its .kicad_dru is the board's
    if (pro && meta.project && this.projectRules) {
      const rules = await this.projectRules(meta.project);
      if (rules !== null && splitRules(this.opts.core, pro).rules === null) pro = withRules(this.opts.core, pro, rules);
    }
    const t0 = performance.now();
    const log = (msg: string) => this.log(`board ${id}: ${msg}`);
    const session = new DocSession({
      core: this.opts.core,
      id,
      name: meta.name,
      pro,
      jobs: this.jobsFor?.(id) ?? this.opts.jobs,
      storage: fileDocStorage(d, { ext: ".kicad_pcb", baseFile: BASE, names: new DbNameStore(this.opts.db, id), log }),
      checkpointEvery: this.opts.checkpointEvery,
      checkpointReplayMs: this.opts.checkpointReplayMs,
      seqOf: (doc) => this.seqOf(doc),
      // (Asked each time: a board uploaded alone may get a schematic, which makes it a project's)
      libraries: async () => {
        const { project } = this.meta(id);
        return { libraries: project ? await this.projectFootprints?.(project) : undefined, orgLibraries: await this.orgFootprints?.(id) };
      },
      sheets: async () => {
        const { project } = this.meta(id);
        return (project && (await this.projectSheets?.(project))) || {};
      },
      schematic: {
        seq: () => {
          const { project } = this.meta(id);
          return project ? this.projectSchematic?.seq(project) : undefined;
        },
        files: async () => {
          const { project } = this.meta(id);
          return (project && (await this.projectSchematic?.files(project))) || null;
        },
      },
      log,
    });
    const from = session.startedFrom ? `save at seq ${session.startedFrom}` : "base";
    this.log(`board ${id} (${meta.name}) opened at seq ${session.seq} from ${from} + journal in ${(performance.now() - t0).toFixed(0)} ms`);
    return session;
  }

  /** A board uploaded without a project file gets @a pro. (An open document has it once it's opened again.) */
  async giveProjectFile(id: string, pro: Uint8Array) {
    await this.opts.blobs.put(`boards/${id}/upload.kicad_pro`, pro);
    this.opts.db.setBoardHasPro(id);
  }

  /** The board as a deleted item names it. */
  item(id: string): DeletedItem {
    const meta = this.meta(id);
    return { kind: "board", id, name: meta.name, title: meta.title ?? null };
  }

  /** The board's seq now, without opening its document. */
  lastSeq(id: string) {
    return this.opts.host.peek(id)?.seq ?? fileJournalLast(this.boardDir(id));
  }

  /** The board's directory relative to the data dir (for the trash). */
  relDir(id: string) {
    this.boardDir(id);
    return `boards/${id}`;
  }

  /** Delete a board (not one of a project's: the caller checks): into the trash, its document closed. */
  remove(id: string): TrashEntry {
    const what = this.item(id);
    this.opts.host.flush(id);
    const entry = this.opts.trash.move([what], [this.relDir(id)]);
    this.opts.host.drop(id, what);
    this.log(`board ${id} (${what.name}) deleted: trash/${entry.folder}`);
    return entry;
  }
}
