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
// A project's libraries are documents too, once someone opens one in an editor: "lib:<id>/<path>", in lib/ beside
// sch/ (library-docs.ts). For those the project's file follows the document (writeLibrary()).
//
// Deleting a project (remove()) moves its directory and its board's into one trash folder (trash.ts)
// and closes both documents.

import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { putAddressed, sha256, type BlobStore } from "./blobs.ts";
import type { KiCadCore } from "./core.ts";
import type { MetaDb, StoredFile } from "./db.ts";
import { withDoc, type DocHost, type DocLease } from "./doc-host.ts";
import {
  describePlan,
  diffDocument,
  ImportError,
  matchByPlace,
  type DocPlan,
  type FileChange,
  type FileConflict,
  type ImportInput,
  type ImportRecord,
  type ImportResult,
} from "./import.ts";
import type { JobRunner, Jobs } from "./jobs.ts";
import { DbNameStore, fileDocStorage, fileJournalChanged, fileJournalLast, hasFileDocBase, writeFileDocBase } from "./journal.ts";
import {
  filesHash,
  LIB_DOC_PREFIX,
  LIBRARY_EDITS,
  libraryDir,
  libraryDocId,
  libraryFiles,
  libraryOf,
  libraryRecords,
  LibraryWriter,
  parseLibraryDoc,
  pathInProject,
  readRecord,
  writeRecord,
  type LibraryRecord,
} from "./library-docs.ts";
import { mergeImport } from "./merge.ts";
import { emptyBoardFile, emptyProjectFiles, projectName } from "./new-project.ts";
import { mainAuthor, openLibrarySession, planLibrary, type OpenLibrary } from "./library-session.ts";
import { splitRules, withRules } from "./rules.ts";
import { decodeSheets, encodeSheets, PROJECT_FILE_KIID, SchematicModel, type LibraryModel } from "./model.ts";
import { DocSession, type SavedDoc } from "./session.ts";
import { ID_RE, type BoardStore } from "./store.ts";
import type { DeletedItem, Trash, TrashEntry } from "./trash.ts";

/** A project's first board, from an import: its file, the .kicad_pro it goes with, and what to tell open pages. */
interface AddedBoard {
  pcb: Uint8Array;
  pro: Uint8Array;
  change: { import: number; files: string[]; by: string };
}

/** What an import's conflicts are, for its refusal: "R5, R6, and lib/Parts.kicad_sym". */
function conflictNames({ schematic = [], board = [], files = [] }: NonNullable<ImportResult["conflicts"]>) {
  const names = [...new Set([...[...schematic, ...board].map((c) => c.label), ...files.map((f) => f.path)])];
  const shown = names.length > 6 ? [...names.slice(0, 5), `${names.length - 5} more items`] : names;
  return shown.length < 3 ? shown.join(" and ") : `${shown.slice(0, -1).join(", ")}, and ${shown.at(-1)}`;
}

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

export type FileKind = "project" | "schematic" | "board" | "library" | "settings" | "model" | "simulation";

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
  /** Files the upload had that are not part of what KiCad opens (backups, outputs...). */
  skipped: string[];
  sheets: SheetInfo[];
  /** `(version N)` of the root sheet, and the KiCad release that wrote it. */
  fileVersion: number | null;
  generatorVersion: string | null;
  /** The project's board: a document of the board store, or null. */
  board: string | null;
}

/** A file of a design block in its library: <library>.kicad_blocks/<block>.kicad_block/<block>.<ext> (KiCad's DESIGN_BLOCK_IO). */
export const DESIGN_BLOCK_FILE = /(?:^|\/)[^/]+\.kicad_blocks\/([^/]+)\.kicad_block\/\1\.(?:kicad_sch|kicad_pcb|json)$/;

/** A 3D model, as KiCad's 3D view reads one (kicad-web-models convert()). */
export const isModelFile = (path: string) => /\.(stp|step|stpz|stepz|igs|iges|wrl|wrz|x3d)$|\.(stp|step)\.gz$/i.test(path);

/** A file of models for the simulator: SPICE's, by the names that manufacturers give them, and IBIS's. */
export const isSimulationFile = (path: string) => /\.(lib|sub|subckt|cir|ckt|mod|model|mdl|inc|sp|spi|spice|ibs)$/i.test(path);

/** The largest model (3D, or the simulator's) a project keeps: git hosts take no file over 100 MB, and warn at half of that. */
export const MAX_MODEL_BYTES = 50 * 1000 * 1000;

/** Kinds of file that are the project's when it has them, but not by their path alone: one that only the repository has is
 *  a file like any other there. */
const isModelKind = (kind: FileKind | null) => kind === "model" || kind === "simulation";

/** KiCad 5's symbol libraries end in .lib too, and nothing reads them here. */
const isOldLibrary = (path: string, data: Uint8Array) => /\.lib$/i.test(path) && Buffer.from(data.subarray(0, 16)).toString("latin1") === "EESchema-LIBRARY";

/** The files that sheets and simulation models name for the simulator, whatever they are called: a symbol's Sim.Library, and
 *  the data of a model (file="state.in"). By their names alone, as they are often named from elsewhere. */
function namedForSimulation(files: Iterable<[string, Uint8Array]>): Set<string> {
  const names = new Set<string>();
  for (const [path, data] of files) {
    if (!isSimulationFile(path) && !/\.kicad_sch$/i.test(path)) continue;
    const text = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("latin1");
    for (const re of [/file\s*=\s*\\?"([^"\\\n]+)/gi, /\(property\s+"Sim\.Library"\s+"([^"\n]+)"/g])
      for (const m of text.matchAll(re)) names.add(posix.basename(m[1].replace(/\\/g, "/")));
  }
  return names;
}

/** What a project upload keeps: KiCad's own project, schematic, board, library and settings files, 3D models, and the
 *  simulator's. */
export function kindOf(path: string): FileKind | null {
  // (a block's sheet and layout are none of the project's own; KiCad reads nothing else in its folder)
  if (/\.kicad_block\//i.test(path)) return DESIGN_BLOCK_FILE.test(path) ? "library" : null;
  const base = posix.basename(path);
  if (/\.kicad_pro$/i.test(base)) return "project";
  if (/\.kicad_sch$/i.test(base)) return "schematic";
  if (/\.kicad_pcb$/i.test(base)) return "board";
  if (/\.(kicad_sym|kicad_mod|kicad_wks|kicad_dbl|kicad_httplib)$/i.test(base)) return "library";
  if (/^(sym-lib-table|fp-lib-table|design-block-lib-table)$/.test(base) || /\.(kicad_prl|kicad_dru|kicad_jobset|wbk)$/i.test(base))
    return "settings";
  return isModelFile(base) ? "model" : isSimulationFile(base) ? "simulation" : null;
}

/** Editor leftovers that look like project files but are not the project. */
export function isLeftover(path: string) {
  return /(^|\/)[^/]*-backups\//.test(path) || /(^|\/)(_autosave-|_saved_|~)[^/]*$/.test(path) || /(^|\/)\.history\//.test(path);
}

/** A path of the KiCad project in its git repository (B3b/B3d): what a push imports through B3a and
 *  SharedCopper's commits write. Every other path (README.md, docs/, firmware/, editor leftovers,
 *  SharedCopper's own .sharedcopper/) is kept in git as it is and never imported. A 3D model or a simulation
 *  model is of the project when the project has it (an upload or an import brought it: modelsAt()); one that
 *  only the repository has is a file like any other there. */
export function isProjectPath(path: string) {
  const kind = kindOf(path);
  return !!kind && !isModelKind(kind) && !isLeftover(path) && !path.startsWith(".sharedcopper/");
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
  const named = namedForSimulation([...all].filter(([p]) => p.startsWith(dir)));
  for (const [p, data] of all) {
    if (!p.startsWith(dir)) {
      skipped.push(p);
      continue;
    }
    const rel = p.slice(dir.length);
    const kind = kindOf(rel) ?? (named.has(posix.basename(rel)) ? "simulation" : null);
    // Only the project's own board (KiCad opens <name>.kicad_pcb with <name>.kicad_pro)
    if (!kind || isLeftover(rel) || (isModelKind(kind) && (data.length > MAX_MODEL_BYTES || isOldLibrary(rel, data))) || (kind === "board" && rel !== `${name}.kicad_pcb`) || (kind === "project" && rel !== `${name}.kicad_pro`)) {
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

/** A load error from the core, as the end of a sentence. */
function loadError(e: unknown, prefix: RegExp) {
  return `: ${String((e as Error).message ?? e).replace(prefix, "")}`;
}

/** The document kinds whose files the documents hold (not the project's other files). */
const DOC_KINDS = new Set<string>(["schematic", "project", "board"]);
/** The files the core reads for the schematic (its simulation models are for the ERC and the SPICE netlist): not the board
 *  (its own document), nor the 3D models. */
const forSchematic = (kind: FileKind) => kind !== "board" && kind !== "model";

export class ProjectStore {
  private readonly dir: string;
  private readonly core: KiCadCore;
  private readonly boards: BoardStore;
  private readonly jobs: JobRunner;
  /** The jobs document @a doc (its schematic) runs, counted for its org (quotas.ts; main.ts sets it). Unset: the
   *  runner's, uncounted. */
  jobsFor: ((doc: string) => Jobs) | null = null;
  /** The symbol and footprint library tables and libraries of the organization that document @a doc (a schematic) is in, by
   *  path (main.ts). */
  orgLibraries?: (doc: string) => Promise<Record<string, Uint8Array>>;
  private readonly db: MetaDb;
  private readonly blobs: BlobStore;
  private readonly host: DocHost;
  private readonly trash: Trash;
  private readonly log: (msg: string) => void;
  private readonly checkpointEvery: number;
  private readonly checkpointReplayMs: number | undefined;
  /** Imports one at a time per project (they read the project's files, then change them). */
  private readonly locks = new Map<string, Promise<unknown>>();
  /** Writes the libraries being edited into their projects. */
  private readonly libraries: LibraryWriter;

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
    this.libraries = new LibraryWriter((doc) => this.writeLibrary(doc), this.log);
    this.host.onChange((doc) => {
      if (doc.startsWith(LIB_DOC_PREFIX)) this.libraries.changed(doc);
    });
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

  /** The project's footprint library table and the footprints in its folder, by path. */
  footprintLibraries(id: string) {
    return this.filesWhere(id, (path) => path === "fp-lib-table" || path.endsWith(".kicad_mod"));
  }

  /** The project's drawing sheets, by path. */
  async drawingSheets(id: string) {
    // (With the last edits made in the drawing sheet editor)
    await this.settleLibraries(id);
    return this.filesWhere(id, (path) => /\.kicad_wks$/i.test(path));
  }

  private async filesWhere(id: string, want: (path: string) => boolean): Promise<Record<string, Uint8Array>> {
    const files = this.db.projectFiles(id).filter((f) => want(f.path));
    return Object.fromEntries(await Promise.all(files.map(async (f) => [f.path, await this.need(id, f.sha256, f.path)] as const)));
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
    for (const [path, data] of p.files) if (forSchematic(p.kinds.get(path)!)) schFiles[path] = data;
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
    if (format === "native") return { ok: true, files: this.sheetFiles(doc, boardPro) };
    if (format !== "kicad10" && format !== "kicad9") return { ok: false, status: 400, body: { error: `unknown format ${format}` } };
    const r = doc.exportSchematic(format === "kicad10" ? "10.0" : "9.0", false, force, boardPro);
    if (!r.ok) return { ok: false, status: 409, body: { error: r.error ?? "export refused", report: r } };
    return { ok: true, files: r.files, format: `${r.targetName} (${r.schVersion})` };
  }

  /** The schematic @a doc's sheet files and project file at version @a seq, in this KiCad's own format; the board's
   *  sections of the project file come from @a boardPro. */
  sheetFiles(doc: DocSession, boardPro: Uint8Array | null, seq = doc.seq): Record<string, string> {
    const files = decodeSheets(doc.save(seq).data);
    const pro = Object.keys(files).find((p) => p.endsWith(".kicad_pro"));
    if (boardPro && pro) {
      const merged = this.core.projectFileWithBoard(files[pro], Buffer.from(boardPro).toString("utf8"));
      if (!merged) throw new Error(`${doc.id}: the schematic's or the board's project file is not a JSON object`);
      files[pro] = merged;
    }
    return files;
  }

  /** Is @a pro the project file that a download of version @a seq gives (schematicFiles()), in any of its formats? */
  private isDownloadedPro(sch: DocSession, seq: number, boardPro: Uint8Array | null, pro: Uint8Array) {
    const text = (s: string) => s.replace(/\r\n/g, "\n").trim();
    const sent = text(Buffer.from(pro).toString("utf8"));
    const older = (target: string) => {
      const r = seq === sch.seq ? sch.exportSchematic(target, false, true, boardPro) : sch.exportSchematicAt(seq, target, boardPro);
      return r.ok ? r.files : {};
    };
    return [() => older("10.0"), () => this.sheetFiles(sch, boardPro, seq), () => older("9.0")].some((files) => {
      const was = Object.entries(files()).find(([p]) => p.endsWith(".kicad_pro"))?.[1];
      return !!was && text(was) === sent;
    });
  }

  /**
   * The project's files as they are now, by path: each as uploaded, the board replaced by @a board (the
   * live document's save) when given, and the schematic files (schematicFiles()) in place of the
   * uploaded ones. @a rules, the board's custom rules (rules.ts), replace `<name>.kicad_dru` ("" leaves
   * it out; null keeps the project's).
   */
  async filesNow(id: string, board: Uint8Array | null, sch: Record<string, string>, rules: string | null): Promise<Map<string, Uint8Array>> {
    const meta = this.meta(id);
    const druPath = `${meta.name}.kicad_dru`;
    const files = rules === null ? sch : { ...sch, ...(rules ? { [druPath]: rules } : {}) };
    const shas = new Map(this.db.projectFiles(id).map((f) => [f.path, f.sha256]));
    const now = new Map<string, Uint8Array>();
    const enc = new TextEncoder();
    for (const f of meta.files) {
      if (f.kind === "schematic" && !(f.path in files)) continue; // a sheet file no sheet shows any more
      if (f.path === druPath && rules === "") continue;
      const data =
        f.kind === "board" && board ? board
        : f.path in files ? enc.encode(files[f.path])
        : await this.need(id, shas.get(f.path)!, f.path);
      now.set(f.path, data);
    }
    for (const [path, text] of Object.entries(files))
      if (!meta.files.some((f) => f.path === path)) now.set(path, enc.encode(text));
    return now;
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
    const files = Object.fromEntries(await this.readFiles(id, forSchematic));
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
      // (The project's own are among the model's files)
      libraries: async () => ({ orgLibraries: await this.orgLibraries?.(doc) }),
      log,
    });
    this.log(`schematic of project ${id} (${meta.name}) opened at seq ${session.seq} in ${(performance.now() - t0).toFixed(0)} ms`);
    return session;
  }

  // ---- Libraries (plans/symbol-editor.md; library-docs.ts)

  /**
   * A library of a project as a collaborative document (the host's opener): made from the project's files the first
   * time. A file that changed while the document was closed, and that the document didn't write itself, comes in as a
   * group. Null: no such library. Throws KiCad's message for one it can't read completely.
   */
  async openLibrary(docId: string): Promise<DocSession | null> {
    const at = parseLibraryDoc(docId);
    if (!at || !this.has(at.project)) return null;
    const { project: id, path } = at;
    // (An import that finishes while the files are read would leave this document with the ones it replaced: again)
    let files: Map<string, Uint8Array>;
    for (let n = -1; ; ) {
      n = this.importCount(id);
      files = libraryFiles(path, await this.readFiles(id, (k) => k === "library"));
      if (!this.has(id)) return null;
      if (this.importCount(id) === n) break;
    }
    if (!files.size) return null;
    const t0 = performance.now();
    const { session, unwritten } = openLibrarySession({
      core: this.core,
      db: this.db,
      jobs: this.jobsFor?.(docId) ?? this.jobs,
      docId,
      path,
      dir: libraryDir(this.projectDir(id), path),
      files,
      changed: () => ({ author: this.imports(id).at(-1)?.author ?? "someone", source: { doc: `import:${id}`, seq: this.importCount(id), what: "Update files" } }),
      checkpointEvery: this.checkpointEvery,
      checkpointReplayMs: this.checkpointReplayMs,
      log: (msg) => this.log(`library ${path} of project ${id}: ${msg}`),
    });
    if (unwritten) this.libraries.changed(docId);
    this.log(`library ${path} of project ${id} opened at seq ${session.seq} in ${(performance.now() - t0).toFixed(0)} ms`);
    return session;
  }

  /** Write a library's document into its project, if it has edits the project's file doesn't. */
  private async writeLibrary(docId: string): Promise<void> {
    const at = parseLibraryDoc(docId);
    if (at) await this.locked(at.project, () => this.writeLibraryLocked(at.project, at.path));
  }

  private async writeLibraryLocked(id: string, path: string): Promise<void> {
    const docId = libraryDocId(id, path);
    const lease = this.has(id) ? await this.host.acquire(docId) : null;
    if (!lease) return this.libraries.settled(docId);
    const others: DocLease[] = [];
    try {
      const { doc } = lease;
      const dir = libraryDir(this.projectDir(id), path);
      const record = readRecord(dir);
      if (!record) throw new Error(`${dir} has no record of what it wrote`);
      if (doc.seq === record.written.seq) return this.libraries.settled(docId);

      const sch = await this.host.acquire(`${SCH_DOC_PREFIX}${id}`);
      if (!sch) return this.libraries.settled(docId);
      others.push(sch);
      const { board: boardId } = this.meta(id);
      const board = boardId ? await this.host.acquire(boardId) : null;
      if (board) others.push(board);
      const current = await this.readFiles(id, forSchematic);

      const seq = doc.seq;
      const now = libraryFiles(path, current);
      const { files, newer } = doc.exportLibrary(now);
      if (newer.length) this.log(`library ${path} of project ${id}: written in this KiCad's format, for ${newer.join(", ")}`);
      const pending = { seq, files: filesHash(files) };
      const { folder } = libraryOf(path)!;
      if (filesHash(now) !== pending.files) {
        for (const data of files.values()) await putAddressed(this.blobs, `projects/${id}/blobs`, data);
        // (Before the project's file list changes: library-docs.ts)
        writeRecord(dir, { ...record, pending });
        this.importNow(
          id,
          {
            files: new Map([...files].map(([name, data]) => [pathInProject(path, folder, name), data])),
            remove: [...now.keys()].filter((name) => !files.has(name)).map((name) => pathInProject(path, folder, name)),
            source: LIBRARY_EDITS,
            author: mainAuthor(doc, record.written.seq, seq),
          },
          sch.doc,
          board?.doc ?? null,
          current,
          [],
        );
      }
      writeRecord(dir, { path, written: pending });
      // (Edits made meanwhile are written next time)
      this.libraries.settled(docId);
      if (doc.seq !== seq) this.libraries.changed(docId);
    } finally {
      for (const l of others) l.release();
      lease.release();
    }
  }

  /** Write every library of the project that has edits its file doesn't, before the project's files are read. */
  async settleLibraries(id: string): Promise<void> {
    if (!this.has(id)) return;
    for (const { dir, record } of this.libraryDocs(id)) {
      const docId = libraryDocId(id, record.path);
      if ((this.host.peek(docId)?.seq ?? fileJournalLast(dir)) !== record.written.seq) await this.writeLibrary(docId);
    }
  }

  /** Pick up the libraries the last run stopped (or crashed) before writing: their edits are in their journals. */
  resumeLibraries() {
    if (!existsSync(this.dir)) return;
    for (const id of readdirSync(this.dir)) {
      if (!this.has(id)) continue;
      for (const { dir, record } of this.libraryDocs(id))
        if (fileJournalLast(dir) !== record.written.seq) this.libraries.changed(libraryDocId(id, record.path));
    }
  }

  /** Write no more libraries (the server is stopping). */
  close() {
    this.libraries.close();
  }

  /** The project's libraries that have a document (open or not). */
  private libraryDocs(id: string): { dir: string; record: LibraryRecord }[] {
    const paths = new Set(this.db.projectFiles(id).map((f) => libraryOf(f.path)?.path));
    return libraryRecords(this.projectDir(id)).filter((l) => paths.has(l.record.path));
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

  /** The paths of the 3D models and simulation models the project had after its first @a n imports. */
  modelsAt(id: string, n: number): Set<string> {
    const models = new Set(this.db.projectFiles(id).filter((f) => isModelKind(f.kind)).map((f) => f.path));
    for (const r of this.imports(id).slice(n).reverse()) {
      for (const f of r.files) {
        if (!isModelKind(f.kind as FileKind)) continue;
        if (f.action === "added") models.delete(f.path);
        else models.add(f.path);
      }
    }
    return models;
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
   * request, 409 when both the files and the project changed the same since @a input.base (unless
   * @a input.take or @a input.force), 422 when the files cannot be imported as ops.
   *
   * The project's files are read, and the new versions stored (content-addressed: an import refused
   * later leaves unused blobs, never a changed file), before the import itself, which then runs
   * without a pause: from its checks to the documents' groups and the new file list and import record
   * (one database transaction), nothing else can change the project.
   *
   * A library that has a document is written out first, then its imported file becomes one group on the document,
   * as the sheets do.
   */
  importFiles(id: string, input: ImportInput): Promise<ImportResult> {
    return this.locked(id, async () => {
      const sch = await this.host.acquire(`${SCH_DOC_PREFIX}${id}`);
      if (!sch) throw new ImportError(404, `no project ${id}`);
      let board: DocLease | null = null;
      const libraries: { lease: DocLease; open: OpenLibrary }[] = [];
      try {
        const meta = this.meta(id);
        // (Which of them it changes is known once its paths are worked out: importNow())
        const touchesLibraries = [...input.files.keys(), ...(input.remove ?? [])].some((p) => libraryOf(p));
        const taken = new Set<string>();
        const notTaken = () => (touchesLibraries ? this.libraryDocs(id).filter((l) => !taken.has(l.record.path)) : []);
        if (meta.board) {
          board = await this.host.acquire(meta.board);
          if (!board) throw new Error(`project ${id}: its board ${meta.board} is missing`);
        }
        const named = namedForSimulation(input.files);
        if (!input.dryRun)
          for (const [raw, data] of input.files) {
            const p = cleanPath(raw);
            const wanted = p && (kindOf(p) || named.has(posix.basename(p)) || meta.files.some((f) => f.path === p));
            if (wanted && !isLeftover(p)) await putAddressed(this.blobs, `projects/${id}/blobs`, data);
          }
        let current: Map<string, Uint8Array>;
        do {
          for (const { dir, record } of notTaken()) {
            taken.add(record.path);
            if (!input.dryRun) await this.writeLibraryLocked(id, record.path);
            const lease = await this.host.acquire(libraryDocId(id, record.path));
            if (lease) libraries.push({ lease, open: { path: record.path, dir, doc: lease.doc, model: lease.doc.model as LibraryModel } });
          }
          current = await this.readFiles(id, forSchematic);
          // (Someone may open another library meanwhile)
        } while (notTaken().length);
        const added: { board?: AddedBoard } = {};
        const result = this.importNow(id, input, sch.doc, board?.doc ?? null, current, libraries.map((l) => l.open), added);
        if (added.board) await this.addBoard(id, sch.doc, added.board, result.author);
        return result;
      } finally {
        for (const l of libraries) l.lease.release();
        board?.release();
        sch.release();
      }
    });
  }

  /** importFiles() once the files are read (@a current: the schematic's, forSchematic()) and stored. @a libraries: the
   *  library documents that take their files' changes (none for a library's own write-out). @a added: takes the
   *  project's first board, if the files have it, for the caller to make a document of (addBoard()). */
  private importNow(
    id: string,
    input: ImportInput,
    sch: DocSession,
    board: DocSession | null,
    current: Map<string, Uint8Array>,
    libraries: OpenLibrary[],
    added: { board?: AddedBoard } = {},
  ): ImportResult {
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
    const anchors = input.exact ? [] : [...files.keys()].filter((p) => posix.basename(p) === `${meta.name}.kicad_pro` || posix.basename(p) === meta.root);
    const top = anchors.length ? posix.dirname(anchors.sort((a, b) => a.split("/").length - b.split("/").length)[0]) : ".";
    if (top !== "." && [...files.keys()].every((p) => p.startsWith(`${top}/`)))
      files = new Map([...files].map(([p, d]) => [p.slice(top.length + 1), d]));
    // A file chosen alone comes by its name only: the project's one file of that name, if it has one
    // somewhere else ("ESP-XB2.kicad_sym" is "lib/ESP-XB2.kicad_sym")
    files = new Map(
      [...files].map(([p, d]) => {
        if (input.exact || p.includes("/") || meta.files.some((f) => f.path === p) || (input.expect && p in input.expect)) return [p, d];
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
    const named = namedForSimulation(files);
    for (const [p, data] of files) {
      const kind = kindOf(p) ?? (named.has(posix.basename(p)) || stored.get(p)?.kind === "simulation" ? "simulation" : null);
      if (!kind || isLeftover(p) || isOldLibrary(p, data)) {
        warnings.push(`skipped ${p}: not a file KiCad opens with the project`);
        continue;
      }
      if (isModelKind(kind) && data.length > MAX_MODEL_BYTES) {
        warnings.push(`skipped ${p}: a ${kind === "model" ? "3D" : "simulation"} model can be at most ${MAX_MODEL_BYTES / 1e6} MB`);
        continue;
      }
      if (kind === "schematic") sheets.set(p, data);
      else if (kind === "project") {
        if (p !== `${meta.name}.kicad_pro`) warnings.push(`skipped ${p}: the project's file is ${meta.name}.kicad_pro`);
        else pro = data;
      } else if (kind === "board") {
        if (p !== `${meta.name}.kicad_pcb`) warnings.push(`skipped ${p}: the project's board is ${meta.name}.kicad_pcb`);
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
    const importCount = this.db.importCount(id);
    if (base.imports !== undefined && (!Number.isInteger(base.imports) || base.imports < 0 || base.imports > importCount))
      throw new ImportError(400, `bad base for the files: import ${base.imports} (the last one is ${importCount})`);
    /** The version of a document that the files are compared with: their base, or the live one. */
    const from = (doc: "schematic" | "board", s: DocSession) => (input.force ? s.seq : (base[doc] ?? s.seq));
    const schAt = from("schematic", sch);
    const boardAt = board ? from("board", board) : 0;
    const boardPro = board ? board.projectFileAt(boardAt) : null;

    const changed = Object.entries(input.expect ?? {}).filter(([p, sha]) => (stored.get(p)?.sha256 ?? null) !== sha).map(([p]) => p);
    if (changed.length)
      throw new ImportError(409, `${changed.join(", ")} changed since you opened ${changed.length > 1 ? "them" : "it"}`, { changed });

    // ---- The other files: added, replaced or unchanged; the new set the documents load with. One that the project
    // changed since the base too is a conflict: as it is, unless it's taken
    const take = input.take ?? [];
    const fileConflicts: FileConflict[] = [];
    if (base.imports !== undefined && base.imports < importCount && !input.force) {
      const last = new Map(this.db.imports(id).filter((r) => r.n > base.imports!).flatMap((r) => r.files.map((f) => [f.path, r] as const)));
      for (const p of [...others.keys(), ...removals]) {
        const r = last.get(p);
        const file = others.get(p);
        if (!r || (file ? sha256(file.data) : undefined) === stored.get(p)?.sha256) continue;
        const taken = take.includes(p);
        fileConflicts.push({ path: p, by: { import: r.n, author: r.author, at: r.at }, taken });
        if (taken) continue;
        others.delete(p);
        removals.delete(p);
      }
    }
    const fileChanges: FileChange[] = [];
    const projectFiles: Record<string, Uint8Array> = {};
    for (const [p, data] of current) if (!removals.has(p)) projectFiles[p] = data;
    for (const [p, { data, kind }] of others) {
      const old = stored.get(p);
      const action = !old ? "added" : old.sha256 !== sha256(data) ? "replaced" : "unchanged";
      fileChanges.push({ path: p, kind, action, bytes: data.length, ...(old ? { previousBytes: old.bytes } : {}) });
      if (forSchematic(kind)) projectFiles[p] = data;
    }
    for (const p of removals) fileChanges.push({ path: p, kind: stored.get(p)!.kind, action: "removed", bytes: 0, previousBytes: stored.get(p)!.bytes });
    // A project file just as a download gives it is no change (KiCad fills in what the live one leaves out)
    if (pro && this.isDownloadedPro(sch, schAt, boardPro, pro)) {
      fileChanges.push({ path: `${meta.name}.kicad_pro`, kind: "project", action: "unchanged", bytes: pro.length });
      pro = null;
    }

    // ---- The project's first board: checked here, and a document of its own once the rest is in (addBoard)
    const firstBoard = pcb && !board ? { pcb, pro: pro ?? this.liveProject(meta, sch) } : null;
    if (firstBoard) {
      try {
        DocSession.baseOf(this.core, firstBoard.pcb, firstBoard.pro, meta.name);
      } catch (e) {
        throw new ImportError(422, `KiCad couldn't read the imported board${loadError(e, /^loadBoard: /)}`);
      }
      fileChanges.push({ path: `${meta.name}.kicad_pcb`, kind: "board", action: "added", bytes: firstBoard.pcb.length });
    }

    // ---- The schematic: the sheets and .kicad_pro of the version the files were made from (or the live one), with the
    // imported ones in place
    const docs: ImportResult["documents"] = {};
    const plans: { schematic?: DocPlan; board?: DocPlan } = {};
    const conflicts: NonNullable<ImportResult["conflicts"]> = fileConflicts.length ? { files: fileConflicts } : {};
    let targetSheets: SheetInfo[] | null = null;
    /** A document's plan, made against its version @a at, as it goes into the live one. */
    const merged = (doc: "schematic" | "board", s: DocSession, at: number, was: SavedDoc, now: SavedDoc) => {
      const r = mergeImport(s, plans[doc]!, at, was, now, take);
      plans[doc] = r.plan;
      if (r.conflicts.length) conflicts[doc] = r.conflicts;
    };
    if (sheets.size || pro) {
      const was = sch.save(schAt).data;
      const live = decodeSheets(was);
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
      const copy = (name: string) => (schAt === sch.seq ? sch.copyNow(name) : sch.model.load(was, name));
      const liveCopy = copy(`${meta.name}-live`);
      let matched = 0;
      try {
        if (schAt !== sch.seq) {
          // An item drawn since that version that the files have too, under another id (KiCad gives new ones to those a
          // file has none for): the same item, not one more
          matched = matchByPlace(sch.model, liveCopy, target);
          const before = new Set(sch.model.items(liveCopy).map((r) => r.kiid));
          const now = sch.copyNow(`${meta.name}-now`);
          try {
            matched += matchByPlace(sch.model, now, target, before);
          } finally {
            sch.model.free(now);
          }
        }
        plans.schematic = diffDocument(sch.model, liveCopy, target, () => copy(`${meta.name}-check`));
        plans.schematic.matched += matched;
        if (schAt !== sch.seq) merged("schematic", sch, schAt, { data: was, pro: null }, { data: sch.model.save(target), pro: null });
      } finally {
        sch.model.free(target);
        sch.model.free(liveCopy);
      }
    }

    // ---- The board: the imported board file (with the .kicad_pro, imported or current), or only
    // the .kicad_pro's design rules and net classes, and the custom rules (an imported or removed
    // .kicad_dru; else the board's own)
    const druPath = `${meta.name}.kicad_dru`;
    const dru = others.get(druPath);
    const druChanged = (dru !== undefined && fileChanges.some((f) => f.path === druPath && f.action !== "unchanged")) || removals.has(druPath);
    if (board && (pcb || pro || druChanged)) {
      let proText = pro ?? boardPro;
      const rules = dru ? new TextDecoder().decode(dru.data) : removals.has(druPath) ? "" : boardPro ? splitRules(this.core, boardPro).rules : null;
      const was = boardAt === board.seq ? null : { data: board.save(boardAt).data, pro: boardPro };
      const copy = () => (was ? board.model.load(was.data, board.name, was.pro) : board.copyNow(board.name));
      if (proText && rules !== null) proText = withRules(this.core, proText, rules);
      let target: number;
      if (pcb) {
        let canonical: Uint8Array;
        try {
          canonical = DocSession.baseOf(this.core, pcb, proText, board.name);
        } catch (e) {
          throw new ImportError(422, `KiCad couldn't read the imported board${loadError(e, /^loadBoard: /)}`);
        }
        target = board.model.load(canonical, board.name, proText);
      } else {
        target = copy();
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
      const liveCopy = copy();
      try {
        plans.board = diffDocument(board.model, liveCopy, target, copy);
        if (was) {
          const project = board.model.stateOf(target, PROJECT_FILE_KIID);
          merged("board", board, boardAt, was, { data: board.model.save(target), pro: project ? new Uint8Array(Buffer.from(project.state, "base64")) : proText });
        }
      } finally {
        board.model.free(target);
        board.model.free(liveCopy);
      }
    }

    for (const [doc, plan] of Object.entries(plans) as [keyof typeof plans, DocPlan][]) {
      const s = doc === "schematic" ? sch : board!;
      docs[doc] = { doc: s.id, seq: s.seq, base: base[doc] ?? null, version: null, newer: s.changesSince(doc === "schematic" ? schAt : boardAt).versions, ...describePlan(plan) };
      if (!plan.exact) warnings.push(`the ${doc} after the import differs from the imported files in ${plan.differs.join(", ")} (KiCad's save is not a fixed point there)`);
    }
    const changedFiles = fileChanges.filter((f) => f.action !== "unchanged");

    // ---- The libraries people have open or had: their documents take the new files. One with no files left is gone.
    const libraryPlans: { library: OpenLibrary; ops: DocPlan["ops"]; files: Map<string, Uint8Array> }[] = [];
    for (const library of libraries) {
      if (!changedFiles.some((f) => libraryOf(f.path)?.path === library.path)) continue;
      const now = libraryFiles(library.path, Object.entries(projectFiles));
      libraryPlans.push({ library, files: now, ops: now.size ? planLibrary(library, now).ops : [] });
    }

    const result: ImportResult = {
      dryRun: !!input.dryRun,
      import: null,
      source: source ?? null,
      author,
      documents: docs,
      files: fileChanges,
      versions: {},
      warnings,
      conflicts: Object.keys(conflicts).length ? conflicts : null,
      ...(targetSheets ? { sheets: [...new Set(targetSheets.map((s) => s.file))].sort() } : {}),
    };
    if (input.dryRun) return result;
    if (result.conflicts && !input.take) throw new ImportError(409, `The files and the live project both changed ${conflictNames(result.conflicts)} since the version they were based on.`, { ...result });
    input.accept?.(result);

    // ---- Apply: the document groups (each checked above against the seq it is applied at), then the
    // file list and the record
    const n = importCount + 1;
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

    for (const { library, ops } of libraryPlans) {
      if (!ops.length) continue;
      const r = library.doc.applyImport(library.doc.seq, ops, author, { doc: `import:${id}`, seq: n, what });
      if (!r.ok) throw new ImportError(500, `the group on ${library.path} was refused: ${r.error}`, { ...result, versions: result.versions });
    }

    const recorded: ImportRecord["files"] = [];
    const byPath = new Map<string, StoredFile>(stored);
    for (const f of changedFiles) {
      // (The project's first board is one of the documents' files, below)
      if (f.kind === "board") continue;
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
    let sheetsNow: SheetInfo[] | null = targetSheets;
    if (targetSheets && schAt !== seqsBefore.schematic) {
      const h = sch.copyNow();
      sheetsNow = JSON.parse(this.core.schSheets(h)) as SheetInfo[];
      sch.model.free(h);
    }
    const record: ImportRecord = { n, at: Date.now(), author, source: source ?? null, base, force: !!input.force, files: recorded, versions: result.versions, seqsBefore };
    const newFiles = [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
    this.db.transaction(() => {
      this.db.setProjectFiles(id, newFiles);
      if (sheetsNow) this.db.setSheets(id, sheetsNow);
      this.db.addImport(id, record);
    });
    result.import = n;

    for (const { library, files: now } of libraryPlans) {
      const docId = library.doc.id;
      if (now.size) writeRecord(library.dir, { path: library.path, written: { seq: library.doc.seq, files: filesHash(now) } });
      else this.host.drop(docId, { kind: "library", id: docId, name: posix.basename(library.path), title: null });
      this.libraries.settled(docId);
    }

    // The schematic loads (jobs, rebuilds) with the new files; open pages reload them
    if (changedFiles.length) {
      // Every file of the new list that the schematic loads with: imported now, or as it was
      const imported = new Map<string, Uint8Array>([...[...others].map(([p, o]) => [p, o.data] as const), ...docFiles.map(([p, d]) => [p, d] as const)]);
      const now: Record<string, Uint8Array> = {};
      for (const f of newFiles) {
        if (!forSchematic(f.kind)) continue;
        const data = imported.get(f.path) ?? current.get(f.path);
        if (!data) throw new Error(`project ${id}: ${f.path} is in the file list but was not read`);
        now[f.path] = data;
      }
      (sch.model as SchematicModel).setProjectFiles(now);
      const change = { import: n, files: changedFiles.map((f) => f.path), by: author };
      // (Open pages reload for a new board: once it's there)
      if (firstBoard) added.board = { ...firstBoard, change };
      else {
        sch.filesChanged(change);
        board?.filesChanged(change);
      }
    }
    this.log(
      `project ${id}: import ${n} by ${author}${source ? ` (${source})` : ""}: ` +
        `schematic ${result.versions.schematic ?? "unchanged"}, board ${result.versions.board ?? "unchanged"}, ${changedFiles.length} file(s)`,
    );
    return result;
  }

  /** The project's .kicad_pro as its schematic @a sch holds it now. */
  private liveProject(meta: ProjectMeta, sch: DocSession): Uint8Array {
    const text = decodeSheets(sch.save().data)[`${meta.name}.kicad_pro`];
    if (text === undefined) throw new Error(`project ${meta.id} has no project file`);
    return new TextEncoder().encode(text);
  }

  /** The project's first board (importNow()), as a document with the project's custom rules. Then open pages reload. */
  private async addBoard(id: string, sch: DocSession, { pcb, pro, change }: AddedBoard, author: string) {
    const meta = this.meta(id);
    const rules = await this.rules(id);
    const board = await this.boards.create({
      pcb,
      pro: rules === null ? pro : withRules(this.core, pro, rules),
      fileName: `${meta.name}.kicad_pcb`,
      title: meta.title,
      uploadedBy: author,
      repo: meta.repo,
      project: id,
    });
    this.db.setProjectBoard(id, board.id);
    this.log(`project ${id}: board ${board.id} added by ${author}`);
    sch.filesChanged(change);
  }

  /** Give a project that has none an empty board. ImportError 409 when it has one. */
  async newBoard(id: string, author: string): Promise<ImportResult> {
    const has = () => {
      if (this.meta(id).board) throw new ImportError(409, "This project already has a board.");
    };
    has();
    const meta = this.meta(id);
    const pro = await withDoc(this.host, `${SCH_DOC_PREFIX}${id}`, (doc) => this.liveProject(meta, doc));
    if (!pro) throw new ImportError(404, `no project ${id}`);
    const files = new Map([[`${meta.name}.kicad_pcb`, emptyBoardFile(this.core, pro, meta.name)]]);
    // (Someone else's may have come first: never an empty board over theirs)
    return this.importFiles(id, { files, author, source: "New board", accept: has });
  }

  /**
   * Make a project of board @a boardId, uploaded alone: an empty schematic of the board's name beside it, and its
   * project settings as the project's. The board stays the document it is, with its history. Open pages reload.
   * ImportError 409 when it has a schematic.
   */
  async addSchematic(boardId: string, author: string): Promise<ProjectMeta> {
    const alone = () => {
      const b = this.boards.meta(boardId);
      if (b.project) throw new ImportError(409, "This board already has a schematic.");
      return b;
    };
    const board = alone();
    const name = projectName(board.name);
    if (name instanceof Error) throw new ImportError(400, name.message);
    const now = await withDoc(this.host, boardId, (doc) => ({ pcb: doc.save().data, pro: doc.pro }));
    if (!now) throw new ImportError(404, `no board ${boardId}`);

    const empty = emptyProjectFiles(this.core, name);
    const root = `${name}.kicad_sch`;
    const own = now.pro ? splitRules(this.core, now.pro) : null;
    const pro = own ? own.pro : empty.get(`${name}.kicad_pro`)!;
    const contents: [string, FileKind, Uint8Array][] = [
      [`${name}.kicad_pcb`, "board", now.pcb],
      [`${name}.kicad_pro`, "project", pro],
      [root, "schematic", empty.get(root)!],
    ];
    if (own?.rules) contents.push([`${name}.kicad_dru`, "settings", new TextEncoder().encode(own.rules)]);
    const h = this.core.schLoad({ [`${name}.kicad_pro`]: pro, [root]: empty.get(root)! }, root);
    let sheets: SheetInfo[];
    try {
      sheets = JSON.parse(this.core.schSheets(h)) as SheetInfo[];
    } finally {
      this.core.schFree(h);
    }

    const id = randomBytes(8).toString("hex").slice(0, 10);
    const files: StoredFile[] = [];
    for (const [path, kind, data] of contents) files.push({ path, bytes: data.length, kind, sha256: await putAddressed(this.blobs, `projects/${id}/blobs`, data) });
    files.sort((a, b) => a.path.localeCompare(b.path));
    const meta: ProjectMeta = {
      id,
      repo: board.repo,
      dirPath: "",
      name,
      title: board.title,
      // The project is the board, grown: its history starts where the board's does
      createdAt: board.createdAt,
      uploadedBy: board.uploadedBy,
      root,
      files: files.map(({ sha256: _, ...f }) => f),
      skipped: [],
      sheets,
      ...fileVersionOf(empty.get(root)!),
      board: boardId,
    };
    alone();
    if (!own) await this.boards.giveProjectFile(boardId, pro);
    this.db.transaction(() => {
      alone();
      this.db.addProject(meta, files);
      this.db.setBoardProject(boardId, id);
    });
    this.log(`project ${id} made of board ${boardId} by ${author}: ${name}`);
    this.host.peek(boardId)?.filesChanged({ import: 0, files: [root], by: author });
    // (An open document has the project file it was opened with)
    if (!own) this.host.reopen(boardId);
    return meta;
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
    const libraries = this.libraryDocs(id).map((l) => libraryDocId(id, l.record.path));
    for (const l of libraries) this.host.flush(l);
    this.host.flush(doc);
    if (board) this.host.flush(board);
    const entry = this.trash.move(
      [what, ...(board ? [this.boards.item(board)] : [])],
      [`projects/${id}`, ...(board ? [this.boards.relDir(board)] : [])],
    );
    this.host.drop(doc, what);
    if (board) this.host.drop(board, what);
    for (const l of libraries) {
      this.host.drop(l, what);
      this.libraries.settled(l);
    }
    this.log(`project ${id} (${meta.name}) deleted${board ? ` with board ${board}` : ""}: trash/${entry.folder}`);
    return entry;
  }
}
