// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad projects: a project is what KiCad opens, its .kicad_pro with the root schematic of the same
// name, the rest of the sheet hierarchy, the board of the same name and the project's own libraries.
//
// Its metadata is in the metadata database (db.ts): the project (name, title, who uploaded it and
// when, the sheet hierarchy as the core read it at upload or after the last import, its board's
// document id), its files (each path and the SHA-256 of its version now), and its imports. The files'
// contents are in the blob store (blobs.ts), content-addressed, and its documents' storage in its
// directory of the data volume:
//
//   <data>/projects/<id>/
//     blobs/<sha256>     every version of the project's files: the upload's, and each one an import
//                        added or replaced (B3a). The file list names the versions now; the import
//                        log (imports and import_files) which import put which version in, and the one
//                        it replaced. A version's libraries are the files of the newest import at or
//                        below it (the upload's before the first).
//     git/               the project as a git remote (B3b, git.ts): repo.git
//     sch/               the schematic as a collaborative document (M9), as a board's directory:
//       base.json        every sheet file (and the .kicad_pro, for its ERC exclusions, since M9
//                        increment 6) as KiCad saved it when the document was made (seq 0)
//       journal.jsonl    one line per accepted op group (journal.idx: its line offsets, journal.cost:
//                        each group's cost, B1c)
//       checkpoints/<seq>.json.gz   permanent saves (B1 history; plain .json before B1c), placed as a
//                        board's are (store.ts)
//       snapshot.json, snapshot-<seq>.json   the newest snapshot (start-up shortcut)
//
// For the sheets, the .kicad_pro and the board the documents are what counts; the file list has their
// last imported copy.
//
// The board is a document of the board store (store.ts: boards/<id>/, its own op journal), so every
// board tool works on it unchanged and a board uploaded alone is the same thing without a project.
// The schematic is one more document, "sch:<id>": the whole hierarchy with one sequence of ops for
// all its sheets, because KiCad's schematic edits span sheets (annotation, a hierarchical label and
// its sheet pin, shared sheets) and the connection graph and ERC are the whole hierarchy's. See
// plans/parity.md, M8 and M9 decisions. The document host (doc-host.ts) opens the schematic on first
// use (openSchematic()) and closes it when idle.
//
// Deleting a project (remove()) moves its directory and its board's into one trash folder (trash.ts)
// and closes both documents.

import { randomBytes } from "node:crypto";
import { join, posix } from "node:path";
import { zipSync, type Zippable } from "fflate";
import { putAddressed, sha256, type BlobStore } from "./blobs.ts";
import type { KiCadCore } from "./core.ts";
import type { MetaDb, StoredFile } from "./db.ts";
import type { DocHost, DocLease } from "./doc-host.ts";
import {
  describePlan,
  diffDocument,
  ImportError,
  type DocConflict,
  type DocPlan,
  type FileChange,
  type ImportInput,
  type ImportRecord,
  type ImportResult,
} from "./import.ts";
import type { JobRunner, Jobs } from "./jobs.ts";
import { DbNameStore, fileDocStorage, fileJournalChanged, fileJournalLast, hasFileDocBase, writeFileDocBase } from "./journal.ts";
import { splitRules, withRules } from "./rules.ts";
import { decodeSheets, encodeSheets, PROJECT_FILE_KIID, PROJECT_PIECE_KIIDS, SchematicModel } from "./model.ts";
import { DocSession } from "./session.ts";
import { ID_RE, type BoardStore } from "./store.ts";
import type { DeletedItem, Trash, TrashEntry } from "./trash.ts";

/** A project's schematic document id: "sch:<project id>". */
export const SCH_DOC_PREFIX = "sch:";

/** A sheet as the core lists it (core-harness/src/sch_viewer.h SchSheets). */
export interface SheetInfo {
  path: string;
  name: string;
  file: string;
  page: string;
  depth: number;
  parent: string;
  symbols: number;
  pageMils: [number, number];
}

export type FileKind = "project" | "schematic" | "board" | "library" | "settings";

export interface ProjectFile {
  path: string;
  bytes: number;
  kind: FileKind;
}

export interface ProjectMeta {
  id: string;
  /** Its repo (accounts-db.ts). */
  repo: string;
  /** Its directory in the repo ("": the root; every upload today). */
  dirPath: string;
  /** The .kicad_pro's stem: the project's name in KiCad and in downloads. */
  name: string;
  title?: string;
  createdAt: number;
  uploadedBy?: string;
  /** The root sheet's file (`<name>.kicad_sch`). */
  root: string;
  files: ProjectFile[];
  /** Files the upload had that are not part of what KiCad opens (backups, outputs, 3D models...). */
  skipped: string[];
  sheets: SheetInfo[];
  /** `(version N)` of the root sheet, and the KiCad release that wrote it. */
  fileVersion: number | null;
  generatorVersion: string | null;
  /** The project's board: a document of the board store, or null. */
  board: string | null;
}

/** What a project upload keeps: KiCad's own project, schematic, board, library and settings files. */
export function kindOf(path: string): FileKind | null {
  const base = posix.basename(path);
  if (/\.kicad_pro$/i.test(base)) return "project";
  if (/\.kicad_sch$/i.test(base)) return "schematic";
  if (/\.kicad_pcb$/i.test(base)) return "board";
  if (/\.(kicad_sym|kicad_mod|kicad_wks|kicad_blocks?|kicad_dbl|kicad_httplib)$/i.test(base)) return "library";
  if (/^(sym-lib-table|fp-lib-table|design-block-lib-table)$/.test(base) || /\.(kicad_prl|kicad_dru|kicad_jobset)$/i.test(base))
    return "settings";
  return null;
}

/** Editor leftovers that look like project files but are not the project. */
export function isLeftover(path: string) {
  return /(^|\/)[^/]*-backups\//.test(path) || /(^|\/)(_autosave-|_saved_|~)[^/]*$/.test(path) || /(^|\/)\.history\//.test(path);
}

/** A path of the KiCad project in its git repository (B3b/B3d): what a push imports through B3a and
 *  SharedCopper's commits write. Every other path (README.md, docs/, firmware/, editor leftovers,
 *  SharedCopper's own .sharedcopper/) is kept in git as it is and never imported. */
export function isProjectPath(path: string) {
  return !!kindOf(path) && !isLeftover(path) && !path.startsWith(".sharedcopper/");
}

/** An uploaded path as a clean relative POSIX path, or null if it cannot be one. */
export function cleanPath(raw: string) {
  const p = raw.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!p || p.includes("\0")) return null;
  const parts = p.split("/").filter((s) => s && s !== ".");
  if (parts.some((s) => s === "..")) return null;
  // macOS archive metadata and hidden files
  if (parts.some((s) => s === "__MACOSX" || s.startsWith("._"))) return null;
  return parts.join("/");
}

const fileVersionOf = (data: Uint8Array) => {
  const head = Buffer.from(data.subarray(0, 400)).toString("utf8");
  const version = /\(version\s+(\d+)\)/.exec(head);
  const gen = /\(generator_version\s+"([^"]*)"\)/.exec(head);
  return { fileVersion: version ? Number(version[1]) : null, generatorVersion: gen ? gen[1] : null };
};

export interface ProjectUpload {
  /** The repo it goes into (made for it: main.ts). */
  repo: string;
  /** Every uploaded file by its path (inside a zip, or relative to a dropped folder). */
  files: Map<string, Uint8Array>;
  title?: string;
  uploadedBy?: string;
}

/**
 * Pick the project out of an upload: the shallowest .kicad_pro (one, or the upload is ambiguous),
 * the files under its directory that KiCad opens, its root sheet and its board.
 */
export function selectProject(input: Map<string, Uint8Array>) {
  const all = new Map<string, Uint8Array>();
  for (const [raw, data] of input) {
    const p = cleanPath(raw);
    if (p) all.set(p, data);
  }
  const pros = [...all.keys()].filter((p) => /\.kicad_pro$/i.test(p) && !isLeftover(p));
  if (!pros.length) throw new Error("no KiCad project file (.kicad_pro) in the upload");
  const depth = (p: string) => p.split("/").length;
  const shallowest = Math.min(...pros.map(depth));
  const top = pros.filter((p) => depth(p) === shallowest);
  if (top.length > 1) throw new Error(`more than one project in the upload: ${top.join(", ")}`);
  const pro = top[0];
  const dir = posix.dirname(pro) === "." ? "" : `${posix.dirname(pro)}/`;
  const name = posix.basename(pro).replace(/\.kicad_pro$/i, "");

  const files = new Map<string, Uint8Array>();
  const kinds = new Map<string, FileKind>();
  const skipped: string[] = [];
  for (const [p, data] of all) {
    if (!p.startsWith(dir)) {
      skipped.push(p);
      continue;
    }
    const rel = p.slice(dir.length);
    const kind = kindOf(rel);
    // Only the project's own board (KiCad opens <name>.kicad_pcb with <name>.kicad_pro)
    if (!kind || isLeftover(rel) || (kind === "board" && rel !== `${name}.kicad_pcb`) || (kind === "project" && rel !== `${name}.kicad_pro`)) {
      skipped.push(p);
      continue;
    }
    files.set(rel, data);
    kinds.set(rel, kind);
  }
  const root = `${name}.kicad_sch`;
  if (!files.has(root)) throw new Error(`the project has no root schematic ${root} next to ${posix.basename(pro)}`);
  return { name, root, files, kinds, skipped: skipped.sort(), board: files.get(`${name}.kicad_pcb`) ?? null };
}

/**
 * A load error from the core, as the end of a sentence. A C++ exception from deeper in KiCad reaches JavaScript without its
 * message (ISSUES.md), so that one says only that the file did not load.
 */
function loadError(e: unknown, prefix: RegExp) {
  if (String(e) === "[object WebAssembly.Exception]") return " (it isn't a file KiCad can load)";
  return `: ${String((e as Error).message ?? e).replace(prefix, "")}`;
}

/** The document kinds whose files the documents hold (not the project's other files). */
const DOC_KINDS = new Set<string>(["schematic", "project", "board"]);

export class ProjectStore {
  private readonly dir: string;
  private readonly core: KiCadCore;
  private readonly boards: BoardStore;
  private readonly jobs: JobRunner;
  /** The jobs document @a doc (its schematic) runs, counted for its org (quotas.ts; main.ts sets it). Unset: the
   *  runner's, uncounted. */
  jobsFor: ((doc: string) => Jobs) | null = null;
  private readonly db: MetaDb;
  private readonly blobs: BlobStore;
  private readonly host: DocHost;
  private readonly trash: Trash;
  private readonly log: (msg: string) => void;
  private readonly checkpointEvery: number;
  private readonly checkpointReplayMs: number | undefined;
  /** Imports one at a time per project (they read the project's files, then change them). */
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(opts: {
    dataDir: string;
    core: KiCadCore;
    boards: BoardStore;
    jobs: JobRunner;
    db: MetaDb;
    blobs: BlobStore;
    host: DocHost;
    /** A permanent checkpoint at most this many groups apart (history rebuilds start from them)... */
    checkpointEvery: number;
    /** ...and once the groups since the last one cost this long to replay (ms; see store.ts). */
    checkpointReplayMs?: number;
    /** Where deleted projects go (with their boards). */
    trash: Trash;
    log?: (msg: string) => void;
  }) {
    this.core = opts.core;
    this.trash = opts.trash;
    this.boards = opts.boards;
    this.jobs = opts.jobs;
    this.db = opts.db;
    this.blobs = opts.blobs;
    this.host = opts.host;
    this.log = opts.log ?? console.log;
    this.checkpointEvery = opts.checkpointEvery;
    this.checkpointReplayMs = opts.checkpointReplayMs;
    this.dir = join(opts.dataDir, "projects");
  }

  private projectDir(id: string) {
    if (!ID_RE.test(id)) throw new Error(`bad project id ${JSON.stringify(id)}`);
    return join(this.dir, id);
  }

  has(id: string) {
    return ID_RE.test(id) && !!this.db.project(id);
  }

  /** The project's directory (its git remote keeps `git/` there: git.ts). */
  dirOf(id: string) {
    return this.projectDir(id);
  }

  meta(id: string): ProjectMeta {
    const meta = ID_RE.test(id) ? this.db.project(id) : undefined;
    if (!meta) throw new Error(`no project ${id}`);
    return meta;
  }

  count() {
    return this.db.projectCount();
  }

  /** Every project, newest first, with its board's live state. */
  list() {
    const boards = new Map(this.boards.list().map((b) => [b.id, b]));
    return this.db.projects().map((meta) => {
      const b = meta.board ? boards.get(meta.board) : undefined;
      return { ...meta, seq: b?.seq ?? null, clients: b?.clients ?? [], lastChange: b?.lastChange ?? null };
    });
  }

  /** A version of one of the project's files by its SHA-256 (its blob), or null. */
  blob(id: string, sha: string): Promise<Uint8Array | null> {
    if (!/^[0-9a-f]{64}$/.test(sha)) return Promise.resolve(null);
    this.projectDir(id);
    return this.blobs.get(`projects/${id}/blobs/${sha}`);
  }

  /** A blob the metadata names, which must be there. */
  private async need(id: string, sha: string, what: string) {
    const data = await this.blob(id, sha);
    if (!data) throw new Error(`project ${id}: ${what} is missing (blobs/${sha})`);
    return data;
  }

  /** One of the project's files as uploaded or last imported, or null. */
  async file(id: string, path: string): Promise<Uint8Array | null> {
    const f = this.db.projectFiles(id).find((x) => x.path === path);
    return f ? this.need(id, f.sha256, path) : null;
  }

  /** The project's .kicad_dru now, or null. */
  async rules(id: string): Promise<string | null> {
    const data = await this.file(id, `${this.meta(id).name}.kicad_dru`);
    return data ? new TextDecoder().decode(data) : null;
  }

  /** The project's files (as uploaded or last imported) whose kind @a want takes, by path. */
  private async readFiles(id: string, want: (kind: FileKind) => boolean) {
    const files = new Map<string, Uint8Array>();
    for (const f of this.db.projectFiles(id)) if (want(f.kind)) files.set(f.path, await this.need(id, f.sha256, f.path));
    return files;
  }

  /**
   * Add a project: check that the core reads its schematic (and board), store its files and make
   * its board a document. Throws with KiCad's error when it cannot.
   */
  async create(upload: ProjectUpload): Promise<ProjectMeta> {
    const p = selectProject(upload.files);

    // The schematic as the browsers will load it: sheets, project, libraries and settings
    const schFiles: Record<string, Uint8Array> = {};
    for (const [path, data] of p.files) if (p.kinds.get(path) !== "board") schFiles[path] = data;
    let sheets: SheetInfo[];
    let h = 0;
    try {
      h = this.core.schLoad(schFiles, p.root);
      sheets = JSON.parse(this.core.schSheets(h)) as SheetInfo[];
    } catch (e) {
      throw new Error(`KiCad couldn't read the schematic${loadError(e, /^schLoad: /)}`);
    } finally {
      if (h) this.core.schFree(h);
    }

    const id = randomBytes(8).toString("hex").slice(0, 10);
    // The board's project file holds the custom rules (rules.ts)
    let boardPro = p.files.get(`${p.name}.kicad_pro`) ?? null;
    const dru = p.files.get(`${p.name}.kicad_dru`);
    if (boardPro && dru) boardPro = withRules(this.core, boardPro, new TextDecoder().decode(dru));
    const board = p.board
      ? (
          await this.boards.create({
            pcb: p.board,
            pro: boardPro,
            fileName: `${p.name}.kicad_pcb`,
            title: upload.title,
            uploadedBy: upload.uploadedBy,
            repo: upload.repo,
            project: id,
          })
        ).id
      : null;

    const files: StoredFile[] = [];
    for (const [path, data] of p.files)
      files.push({ path, bytes: data.length, kind: p.kinds.get(path)!, sha256: await putAddressed(this.blobs, `projects/${id}/blobs`, data) });
    files.sort((a, b) => a.path.localeCompare(b.path));
    const header = fileVersionOf(p.files.get(p.root)!);
    const meta: ProjectMeta = {
      id,
      repo: upload.repo,
      // The upload's files are relative to the .kicad_pro's directory (selectProject)
      dirPath: "",
      name: p.name,
      title: upload.title?.trim().slice(0, 200) || undefined,
      createdAt: Date.now(),
      uploadedBy: upload.uploadedBy?.trim().slice(0, 100) || undefined,
      root: p.root,
      files: files.map(({ sha256: _, ...f }) => f),
      skipped: p.skipped,
      sheets,
      fileVersion: header.fileVersion,
      generatorVersion: header.generatorVersion,
      board,
    };
    this.db.addProject(meta, files);
    this.log(`project ${id} created: ${p.name} (${p.files.size} files, ${sheets.length} sheets, board ${board ?? "none"})`);
    return meta;
  }

  /**
   * The project's schematic files for a download: the sheet files and the .kicad_pro as the schematic
   * document @a doc holds them now ("native"), or exported for KiCad 10 / 9 (the .kicad_pro downgraded).
   * @a boardPro, the board's .kicad_pro, gives the .kicad_pro its board sections (Board Setup's settings),
   * as KiCad's one project file holds what both editors set.
   */
  schematicFiles(doc: DocSession, format: string, force: boolean, boardPro: Uint8Array | null):
    | { ok: true; files: Record<string, string>; format?: string }
    | { ok: false; status: number; body: object } {
    if (format === "native") {
      const files = decodeSheets(doc.save().data);
      const pro = Object.keys(files).find((p) => p.endsWith(".kicad_pro"));
      if (boardPro && pro) {
        const merged = this.core.projectFileWithBoard(files[pro], Buffer.from(boardPro).toString("utf8"));
        if (!merged) throw new Error(`${doc.id}: the schematic's or the board's project file is not a JSON object`);
        files[pro] = merged;
      }
      return { ok: true, files };
    }
    if (format !== "kicad10" && format !== "kicad9") return { ok: false, status: 400, body: { error: `unknown format ${format}` } };
    const r = doc.exportSchematic(format === "kicad10" ? "10.0" : "9.0", false, force, boardPro);
    if (!r.ok) return { ok: false, status: 409, body: { error: r.error ?? "export refused", report: r } };
    return { ok: true, files: r.files, format: `${r.targetName} (${r.schVersion})` };
  }

  /**
   * The project as a zip: `<name>/` with every file as uploaded, the board replaced by @a board (the
   * live document's save) when given, and the schematic files (schematicFiles()) in place of the
   * uploaded ones. @a rules, the board's custom rules (rules.ts), replace `<name>.kicad_dru` ("" leaves
   * it out; null keeps the project's).
   */
  async zip(id: string, board: Uint8Array | null, sch: Record<string, string>, rules: string | null): Promise<Uint8Array> {
    const meta = this.meta(id);
    const druPath = `${meta.name}.kicad_dru`;
    const files = rules === null ? sch : { ...sch, ...(rules ? { [druPath]: rules } : {}) };
    const shas = new Map(this.db.projectFiles(id).map((f) => [f.path, f.sha256]));
    const entries: Zippable = {};
    const enc = new TextEncoder();
    for (const f of meta.files) {
      if (f.kind === "schematic" && !(f.path in files)) continue; // a sheet file no sheet shows any more
      if (f.path === druPath && rules === "") continue;
      const data =
        f.kind === "board" && board ? board
        : f.path in files ? enc.encode(files[f.path])
        : await this.need(id, shas.get(f.path)!, f.path);
      entries[`${meta.name}/${f.path}`] = [data, { mtime: new Date() }];
    }
    for (const [path, text] of Object.entries(files))
      if (!meta.files.some((f) => f.path === path)) entries[`${meta.name}/${path}`] = [enc.encode(text), { mtime: new Date() }];
    return zipSync(entries, { level: 6 });
  }

  /** The seq of the project's schematic now, without opening it. */
  schLastSeq(id: string) {
    if (!this.has(id)) return undefined;
    return this.host.peek(`${SCH_DOC_PREFIX}${id}`)?.seq ?? fileJournalLast(join(this.projectDir(id), "sch"));
  }

  /** When the project's schematic or board last changed (ms), or null: never edited. Neither is opened. */
  lastChange(id: string): number | null {
    const { board } = this.meta(id);
    const sch = this.host.peek(`${SCH_DOC_PREFIX}${id}`)?.lastChange || fileJournalChanged(join(this.projectDir(id), "sch"));
    return Math.max(sch ?? 0, (board && this.boards.lastChange(board)) || 0) || null;
  }

  /**
   * The project's schematic as a collaborative document, opened (base or snapshot + journal replay):
   * the host's opener, once per opening. Projects made before M9 get their seq-0 base (the sheets as
   * uploaded, saved by KiCad) the first time. Null if there is no such project.
   */
  async openSchematic(id: string): Promise<DocSession | null> {
    if (!this.has(id)) return null;
    const t0 = performance.now();
    const meta = this.meta(id);
    const files = Object.fromEntries(await this.readFiles(id, (k) => k !== "board"));
    const model = new SchematicModel(this.core, files, meta.root);
    const d = join(this.projectDir(id), "sch");
    if (!hasFileDocBase(d, "base.json")) {
      // The sheets as uploaded, every item with its own KIID (ops name items by KIID), saved; then
      // that save loaded and saved again, so the base is what loading a save gives (KiCad's save of
      // a file it loaded is not always a fixed point: it can add fields the next load drops)
      const roundTrip = (data: Uint8Array, fix: boolean) => {
        const h = model.load(data);
        try {
          if (fix) {
            const n = this.core.schReplaceDuplicateKiids(h);
            if (n) this.log(`project ${id}: ${n} item(s) had a KIID another item already had; they got new ones`);
          }
          return model.save(h);
        } finally {
          model.free(h);
        }
      };
      const first = roundTrip(encodeSheets({}), true);
      writeFileDocBase(d, "base.json", roundTrip(first, false));
    }
    const doc = `${SCH_DOC_PREFIX}${id}`;
    const log = (msg: string) => this.log(`schematic of project ${id}: ${msg}`);
    const session = new DocSession({
      core: this.core,
      model,
      id: doc,
      name: meta.name,
      pro: null,
      jobs: this.jobsFor?.(doc) ?? this.jobs,
      storage: fileDocStorage(d, { ext: ".json", baseFile: "base.json", names: new DbNameStore(this.db, doc), log }),
      checkpointEvery: this.checkpointEvery,
      checkpointReplayMs: this.checkpointReplayMs,
      log,
    });
    this.log(`schematic of project ${id} (${meta.name}) opened at seq ${session.seq} in ${(performance.now() - t0).toFixed(0)} ms`);
    return session;
  }

  // ---- Imports (B3a)

  /** Every import of the project, oldest first. */
  imports(id: string): ImportRecord[] {
    return this.db.imports(id);
  }

  importCount(id: string) {
    return this.db.importCount(id);
  }

  /**
   * The project's library and settings files (everything but its sheets, .kicad_pro and board, which
   * the documents hold) as they were after its first @a n imports: the files now, with each later
   * import undone from the versions it recorded (its blobs). The git remote's commits (git.ts).
   */
  async filesAt(id: string, n: number): Promise<Map<string, Uint8Array>> {
    const files = await this.readFiles(id, (k) => !DOC_KINDS.has(k));
    const log = this.imports(id);
    if (!Number.isInteger(n) || n < 0 || n > log.length) throw new Error(`project ${id} has no import ${n} (it has ${log.length})`);
    const before = async (sha: string | undefined, path: string) => {
      const data = sha ? await this.blob(id, sha) : null;
      if (!data) throw new Error(`project ${id}: the version of ${path} before an import is missing (blobs/${sha})`);
      return data;
    };
    for (const r of log.slice(n).reverse()) {
      for (const f of r.files) {
        if (DOC_KINDS.has(f.kind)) continue;
        if (f.action === "added") files.delete(f.path);
        else files.set(f.path, await before(f.previous, f.path));
      }
    }
    return files;
  }

  /** Run @a f with the project's lock (one import at a time per project). */
  private async locked<T>(id: string, f: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const next = prev.then(f, f);
    const tail = next.catch(() => undefined);
    this.locks.set(id, tail);
    try {
      return await next;
    } finally {
      if (this.locks.get(id) === tail) this.locks.delete(id);
    }
  }

  /**
   * Import changed files into the project (B3a; the API is POST /api/projects/<id>/files, docs/deploy.md):
   * the sheets (and the .kicad_pro) become one op group on the schematic, a board file (and the
   * .kicad_pro's design rules and net classes) one op group on the board, and everything else
   * (libraries, library tables, settings) replaces the project's files, recorded in the import log. A
   * dry run computes and checks everything and changes nothing. Throws ImportError: 400 for a bad
   * request, 409 when a document changed since @a input.base (unless @a input.force), 422 when the
   * files cannot be imported as ops.
   *
   * The project's files are read, and the new versions stored (content-addressed: an import refused
   * later leaves unused blobs, never a changed file), before the import itself, which then runs
   * without a pause: from its checks to the documents' groups and the new file list and import record
   * (one database transaction), nothing else can change the project.
   */
  importFiles(id: string, input: ImportInput): Promise<ImportResult> {
    return this.locked(id, async () => {
      const sch = await this.host.acquire(`${SCH_DOC_PREFIX}${id}`);
      if (!sch) throw new ImportError(404, `no project ${id}`);
      let board: DocLease | null = null;
      try {
        const meta = this.meta(id);
        if (meta.board) {
          board = await this.host.acquire(meta.board);
          if (!board) throw new Error(`project ${id}: its board ${meta.board} is missing`);
        }
        const current = await this.readFiles(id, (k) => k !== "board");
        if (!input.dryRun)
          for (const [raw, data] of input.files) {
            const p = cleanPath(raw);
            if (p && kindOf(p) && !isLeftover(p)) await putAddressed(this.blobs, `projects/${id}/blobs`, data);
          }
        return this.importNow(id, input, sch.doc, board?.doc ?? null, current);
      } finally {
        board?.release();
        sch.release();
      }
    });
  }

  /** importFiles() once the files are read (@a current: every file but the board) and stored. */
  private importNow(id: string, input: ImportInput, sch: DocSession, board: DocSession | null, current: Map<string, Uint8Array>): ImportResult {
    const meta = this.meta(id);
    const stored = new Map(this.db.projectFiles(id).map((f) => [f.path, f]));
    const warnings: string[] = [];
    const author = input.author?.trim().slice(0, 64) || "someone";
    const source = input.source?.trim().slice(0, 200) || undefined;

    // ---- The files, by their path in the project (a zip or folder of the project's directory has
    // it as its top directory: taken off)
    let files = new Map<string, Uint8Array>();
    for (const [raw, data] of input.files) {
      const p = cleanPath(raw);
      if (p) files.set(p, data);
      else warnings.push(`skipped ${JSON.stringify(raw)}: not a path inside the project`);
    }
    const anchors = [...files.keys()].filter((p) => posix.basename(p) === `${meta.name}.kicad_pro` || posix.basename(p) === meta.root);
    const top = anchors.length ? posix.dirname(anchors.sort((a, b) => a.split("/").length - b.split("/").length)[0]) : ".";
    if (top !== "." && [...files.keys()].every((p) => p.startsWith(`${top}/`)))
      files = new Map([...files].map(([p, d]) => [p.slice(top.length + 1), d]));
    // A file chosen alone comes by its name only: the project's one file of that name, if it has one
    // somewhere else ("ESP-XB2.kicad_sym" is "lib/ESP-XB2.kicad_sym")
    files = new Map(
      [...files].map(([p, d]) => {
        if (p.includes("/") || meta.files.some((f) => f.path === p) || (input.expect && p in input.expect)) return [p, d];
        const same = meta.files.filter((f) => posix.basename(f.path) === p && f.kind !== "board" && f.kind !== "project");
        if (same.length !== 1) return [p, d];
        warnings.push(`${p} will update ${same[0].path} (the only file with that name in the project)`);
        return [same[0].path, d];
      }),
    );

    const sheets = new Map<string, Uint8Array>();
    const others = new Map<string, { data: Uint8Array; kind: FileKind }>();
    let pro: Uint8Array | null = null;
    let pcb: Uint8Array | null = null;
    for (const [p, data] of files) {
      const kind = kindOf(p);
      if (!kind || isLeftover(p)) {
        warnings.push(`skipped ${p}: not a file KiCad opens with the project`);
        continue;
      }
      if (kind === "schematic") sheets.set(p, data);
      else if (kind === "project") {
        if (p !== `${meta.name}.kicad_pro`) warnings.push(`skipped ${p}: the project's file is ${meta.name}.kicad_pro`);
        else pro = data;
      } else if (kind === "board") {
        if (p !== `${meta.name}.kicad_pcb`) warnings.push(`skipped ${p}: the project's board is ${meta.name}.kicad_pcb`);
        else if (!meta.board) warnings.push(`skipped ${p}: this project has no board (an import cannot add one yet)`);
        else pcb = data;
      } else others.set(p, { data, kind });
    }
    const removals = new Set((input.remove ?? []).map((r) => cleanPath(r)).filter((p): p is string => !!p));
    for (const p of removals) {
      const f = meta.files.find((x) => x.path === p);
      if (!f) throw new ImportError(400, `cannot remove ${p}: the project has no such file`);
      if (f.kind === "schematic" || f.kind === "project" || f.kind === "board")
        throw new ImportError(400, `cannot remove ${p}: a ${f.kind} file goes when the documents stop using it`);
      if (others.has(p)) throw new ImportError(400, `${p} is both imported and removed`);
    }
    if (!sheets.size && !pro && !pcb && !others.size && !removals.size) throw new ImportError(400, "nothing to import: no KiCad project files in the request");

    const base = input.base ?? {};
    for (const [doc, s] of [["schematic", sch], ["board", board]] as const) {
      const b = base[doc];
      if (b === undefined) continue;
      if (!Number.isInteger(b) || b < 0 || !s || b > s.seq) throw new ImportError(400, `bad base for the ${doc}: ${b} (it is at ${s?.seq ?? "none"})`);
    }

    const changed = Object.entries(input.expect ?? {}).filter(([p, sha]) => (stored.get(p)?.sha256 ?? null) !== sha).map(([p]) => p);
    if (changed.length)
      throw new ImportError(409, `${changed.join(", ")} changed since you opened ${changed.length > 1 ? "them" : "it"}`, { changed });

    // ---- The other files: added, replaced or unchanged; the new set the documents load with
    const fileChanges: FileChange[] = [];
    const projectFiles: Record<string, Uint8Array> = {};
    for (const [p, data] of current) if (!removals.has(p)) projectFiles[p] = data;
    for (const [p, { data, kind }] of others) {
      const old = stored.get(p);
      const action = !old ? "added" : old.sha256 !== sha256(data) ? "replaced" : "unchanged";
      fileChanges.push({ path: p, kind, action, bytes: data.length, ...(old ? { previousBytes: old.bytes } : {}) });
      projectFiles[p] = data;
    }
    for (const p of removals) fileChanges.push({ path: p, kind: stored.get(p)!.kind, action: "removed", bytes: 0, previousBytes: stored.get(p)!.bytes });

    // ---- The schematic: the live sheets and .kicad_pro with the imported ones in place
    const docs: ImportResult["documents"] = {};
    const plans: { schematic?: DocPlan; board?: DocPlan } = {};
    const conflicts: Record<string, unknown> = {};
    let targetSheets: SheetInfo[] | null = null;
    if (sheets.size || pro) {
      const live = decodeSheets(sch.save().data);
      const raw: Record<string, Uint8Array> = { ...projectFiles };
      const enc = new TextEncoder();
      for (const [p, text] of Object.entries(live)) raw[p] = enc.encode(text);
      for (const [p, data] of sheets) raw[p] = data;
      if (pro) raw[`${meta.name}.kicad_pro`] = pro;
      let first: Uint8Array;
      let h = 0;
      try {
        h = this.core.schLoad(raw, meta.root);
        const n = this.core.schReplaceDuplicateKiids(h);
        if (n) warnings.push(`${n} schematic item(s) had a KIID another item already had; they got new ones (they show as removed and added)`);
        first = sch.model.save(h);
        targetSheets = JSON.parse(this.core.schSheets(h)) as SheetInfo[];
      } catch (e) {
        throw new ImportError(422, `KiCad couldn't read the imported schematic${loadError(e, /^schLoad: /)}`);
      } finally {
        if (h) this.core.schFree(h);
      }
      const loaded = decodeSheets(first);
      for (const p of sheets.keys()) if (!(p in loaded)) warnings.push(`${p} is not a sheet of the hierarchy: not imported`);
      const target = sch.model.load(first, `${meta.name}-import`);
      const liveCopy = sch.copyNow(`${meta.name}-live`);
      try {
        plans.schematic = diffDocument(sch.model, liveCopy, target, () => sch.copyNow(`${meta.name}-check`));
      } finally {
        sch.model.free(target);
        sch.model.free(liveCopy);
      }
      if (base.schematic !== undefined && sch.seq !== base.schematic) conflicts.schematic = { base: base.schematic, seq: sch.seq, versions: sch.changesSince(base.schematic).versions };
    }

    // ---- The board: the imported board file (with the .kicad_pro, imported or current), or only
    // the .kicad_pro's design rules and net classes, and the custom rules (an imported or removed
    // .kicad_dru; else the board's own)
    const druPath = `${meta.name}.kicad_dru`;
    const dru = others.get(druPath);
    const druChanged = (dru !== undefined && fileChanges.some((f) => f.path === druPath && f.action !== "unchanged")) || removals.has(druPath);
    if (board && (pcb || pro || druChanged)) {
      let proText = pro ?? board.pro;
      const rules = dru ? new TextDecoder().decode(dru.data) : removals.has(druPath) ? "" : board.pro ? splitRules(this.core, board.pro).rules : null;
      if (proText && rules !== null) proText = withRules(this.core, proText, rules);
      let target: number;
      if (pcb) {
        let canonical: Uint8Array;
        try {
          canonical = DocSession.baseOf(this.core, pcb, proText, `${board.name}-import`);
        } catch (e) {
          throw new ImportError(422, `KiCad couldn't read the imported board${loadError(e, /^loadBoard: /)}`);
        }
        target = board.model.load(canonical, `${board.name}-import`, proText);
      } else {
        target = board.copyNow(`${board.name}-import`);
        if (!proText) {
          board.model.free(target);
          throw new ImportError(422, `the board has no project file to hold ${druPath}`);
        }
        const r = JSON.parse(
          board.model.apply(target, JSON.stringify([{ kind: "modify", kiid: PROJECT_FILE_KIID, state: Buffer.from(proText).toString("base64") }]), false),
        ) as { ok: boolean; error?: string };
        if (!r.ok) {
          board.model.free(target);
          throw new ImportError(422, `the imported ${meta.name}.kicad_pro does not load: ${r.error}`);
        }
      }
      const liveCopy = board.copyNow(`${board.name}-live`);
      try {
        plans.board = diffDocument(board.model, liveCopy, target, () => board.copyNow(`${board.name}-check`));
      } finally {
        board.model.free(target);
        board.model.free(liveCopy);
      }
      // Only the board file conflicts with any later edit; the project settings with a later change of them
      const b = base.board;
      if (b !== undefined && board.seq !== b) {
        const since = board.changesSince(b);
        if (pcb || [PROJECT_FILE_KIID, ...PROJECT_PIECE_KIIDS].some((k) => since.kiids.has(k)))
          conflicts.board = { base: b, seq: board.seq, versions: since.versions };
      }
    }

    for (const [doc, plan] of Object.entries(plans) as [keyof typeof plans, DocPlan][]) {
      const s = doc === "schematic" ? sch : board!;
      docs[doc] = { doc: s.id, seq: s.seq, base: base[doc] ?? null, version: null, conflict: (conflicts[doc] as DocConflict | undefined) ?? null, ...describePlan(plan) };
      if (!plan.exact) warnings.push(`the ${doc} after the import differs from the imported files in ${plan.differs.join(", ")} (KiCad's save is not a fixed point there)`);
    }
    const changedFiles = fileChanges.filter((f) => f.action !== "unchanged");
    const result: ImportResult = {
      dryRun: !!input.dryRun,
      import: null,
      source: source ?? null,
      author,
      documents: docs,
      files: fileChanges,
      versions: {},
      warnings,
      conflicts: Object.keys(conflicts).length ? (conflicts as ImportResult["conflicts"]) : null,
      ...(targetSheets ? { sheets: [...new Set(targetSheets.map((s) => s.file))].sort() } : {}),
    };
    if (input.dryRun) return result;
    if (result.conflicts && !input.force)
      throw new ImportError(409, "the project changed since the files' base version: pull those changes first, or import with force to replace them", {
        ...result,
      });
    input.accept?.(result);

    // ---- Apply: the document groups (each checked above against the seq it is applied at), then the
    // file list and the record
    const n = this.db.importCount(id) + 1;
    const what = source ? `Update files (${source})` : "Update files";
    const seqsBefore = { schematic: sch.seq, board: board?.seq ?? null };
    for (const [doc, plan] of Object.entries(plans) as [keyof typeof plans, DocPlan][]) {
      if (!plan.ops.length) continue;
      const s = doc === "schematic" ? sch : board!;
      const r = s.applyImport(s.seq, plan.ops, author, { doc: `import:${id}`, seq: n, what });
      if (!r.ok) throw new ImportError(500, `the ${doc}'s group was refused: ${r.error}`, { ...result, versions: result.versions });
      result.versions[doc] = r.seq;
      docs[doc]!.version = r.seq;
    }

    const recorded: ImportRecord["files"] = [];
    const byPath = new Map<string, StoredFile>(stored);
    for (const f of changedFiles) {
      const old = stored.get(f.path);
      const previous = old?.sha256;
      if (f.action === "removed") {
        recorded.push({ path: f.path, kind: f.kind, action: "removed", previous });
        byPath.delete(f.path);
      } else {
        const data = others.get(f.path)!.data;
        const sha = sha256(data);
        recorded.push({ path: f.path, kind: f.kind, action: f.action as "added" | "replaced", sha256: sha, bytes: data.length, previous });
        byPath.set(f.path, { path: f.path, bytes: data.length, kind: f.kind as FileKind, sha256: sha });
      }
    }
    // The documents' imported files too (the file list keeps the last imported copy), for the record
    const docFiles: [string, Uint8Array, FileKind][] = [...sheets].filter(([p]) => targetSheets?.some((s) => s.file === p)).map(([p, d]) => [p, d, "schematic"]);
    if (pro) docFiles.push([`${meta.name}.kicad_pro`, pro, "project"]);
    if (pcb) docFiles.push([`${meta.name}.kicad_pcb`, pcb, "board"]);
    for (const [p, data, kind] of docFiles) {
      const old = stored.get(p);
      const sha = sha256(data);
      if (old && old.sha256 === sha) continue;
      recorded.push({ path: p, kind, action: old ? "replaced" : "added", sha256: sha, bytes: data.length, ...(old ? { previous: old.sha256 } : {}) });
      byPath.set(p, { path: p, bytes: data.length, kind, sha256: sha });
    }

    // The file list and the sheet hierarchy now, and the record, together
    const record: ImportRecord = { n, at: Date.now(), author, source: source ?? null, base, force: !!input.force, files: recorded, versions: result.versions, seqsBefore };
    const newFiles = [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
    this.db.transaction(() => {
      this.db.setProjectFiles(id, newFiles);
      if (targetSheets) this.db.setSheets(id, targetSheets);
      this.db.addImport(id, record);
    });
    result.import = n;

    // The schematic loads (jobs, rebuilds) with the new files; open pages reload them
    if (changedFiles.length) {
      // Every file of the new list but the board: imported now, or as it was
      const imported = new Map<string, Uint8Array>([...[...others].map(([p, o]) => [p, o.data] as const), ...docFiles.map(([p, d]) => [p, d] as const)]);
      const now: Record<string, Uint8Array> = {};
      for (const f of newFiles) {
        if (f.kind === "board") continue;
        const data = imported.get(f.path) ?? current.get(f.path);
        if (!data) throw new Error(`project ${id}: ${f.path} is in the file list but was not read`);
        now[f.path] = data;
      }
      (sch.model as SchematicModel).setProjectFiles(now);
      const change = { import: n, files: changedFiles.map((f) => f.path), by: author };
      sch.filesChanged(change);
      board?.filesChanged(change);
    }
    this.log(
      `project ${id}: import ${n} by ${author}${source ? ` (${source})` : ""}: ` +
        `schematic ${result.versions.schematic ?? "unchanged"}, board ${result.versions.board ?? "unchanged"}, ${changedFiles.length} file(s)`,
    );
    return result;
  }

  /**
   * Delete a project: its directory and its board's into one trash folder, its schematic and board
   * documents closed (their clients told the project was deleted). Unsnapshotted edits are
   * snapshotted first, so a restored project opens without a long replay.
   */
  remove(id: string): TrashEntry {
    const meta = this.meta(id);
    const what: DeletedItem = { kind: "project", id, name: meta.name, title: meta.title ?? null };
    const board = meta.board && this.boards.has(meta.board) ? meta.board : null;
    const doc = `${SCH_DOC_PREFIX}${id}`;
    this.host.flush(doc);
    if (board) this.host.flush(board);
    const entry = this.trash.move(
      [what, ...(board ? [this.boards.item(board)] : [])],
      [`projects/${id}`, ...(board ? [this.boards.relDir(board)] : [])],
    );
    this.host.drop(doc, what);
    if (board) this.host.drop(board, what);
    this.log(`project ${id} (${meta.name}) deleted${board ? ` with board ${board}` : ""}: trash/${entry.folder}`);
    return entry;
  }
}
