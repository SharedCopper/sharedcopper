// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad projects on disk (the data volume): a project is what KiCad opens, its .kicad_pro with the
// root schematic of the same name, the rest of the sheet hierarchy, the board of the same name and
// the project's own libraries. One directory each:
//
//   <data>/projects/<id>/
//     meta.json          name, title, who uploaded it and when, the files, the sheet hierarchy (as the
//                        core read it at upload, or after the last import), the board's document id
//     files/<path>       the project's files as uploaded or last imported (B3a), paths relative to
//                        the .kicad_pro's directory. For the sheets, the .kicad_pro and the board
//                        the documents below are what counts; files/ has their last imported copy.
//     imports.jsonl      one line per import (B3a, importFiles()): who, when, from what (`source`),
//                        each file it added, replaced or removed (by SHA-256), and the document
//                        versions it made. A version's libraries are the files of the newest import
//                        at or below it (the upload's before the first).
//     blobs/<sha256>     every version of a file an import added or replaced, and the version it
//                        replaced (content-addressed: what imports.jsonl names)
//     git/               the project as a git remote (B3b, git.ts): repo.git, commits.jsonl
//
//     sch/               the schematic as a collaborative document (M9), as a board's directory:
//       base.json        every sheet file (and the .kicad_pro, for its ERC exclusions, since M9
//                        increment 6) as KiCad saved it when the document was made (seq 0)
//       journal.jsonl    one line per accepted op group (journal.idx: its line offsets, journal.cost:
//                        each group's cost, B1c)
//       checkpoints/<seq>.json.gz   permanent saves (B1 history; plain .json before B1c), placed as a
//                        board's are (store.ts)
//       snapshot.json, snapshot-<seq>.json   the newest snapshot (start-up shortcut)
//       names.json       named versions (B1)
//
// The board is a document of the board store (store.ts: boards/<id>/, its own op journal), so every
// board tool works on it unchanged and a board uploaded alone is the same thing without a project.
// The schematic is one more document, "sch:<id>": the whole hierarchy with one sequence of ops for
// all its sheets, because KiCad's schematic edits span sheets (annotation, a hierarchical label and
// its sheet pin, shared sheets) and the connection graph and ERC are the whole hierarchy's. See
// plans/parity.md, M8 and M9 decisions.
//
// Deleting a project (remove()) moves its directory and its board's into one trash folder (trash.ts)
// and closes both documents.

import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { zipSync, type Zippable } from "fflate";
import type { KiCadCore } from "./core.ts";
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
import type { JobRunner } from "./jobs.ts";
import { fileDocStorage } from "./journal.ts";
import { decodeSheets, encodeSheets, PROJECT_FILE_KIID, SchematicModel } from "./model.ts";
import { DocSession } from "./session.ts";
import type { BoardStore } from "./store.ts";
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

const ID_RE = /^[a-z0-9]{6,32}$/;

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

const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

function writeAtomic(path: string, data: string | Uint8Array) {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

export class ProjectStore {
  private readonly dir: string;
  private readonly core: KiCadCore;
  private readonly boards: BoardStore;
  private readonly jobs: JobRunner;
  private readonly trash: Trash;
  private readonly log: (msg: string) => void;
  /** Open schematic documents by project id, and when each was last snapshotted. */
  private readonly open = new Map<string, DocSession>();
  private readonly snapshotAt = new Map<string, number>();
  private readonly snapshotEvery: number;
  private readonly snapshotIntervalMs: number;
  private readonly checkpointEvery: number;
  private readonly checkpointReplayMs: number | undefined;
  private timer: NodeJS.Timeout | null = null;

  constructor(opts: {
    dataDir: string;
    core: KiCadCore;
    boards: BoardStore;
    jobs: JobRunner;
    snapshotEvery: number;
    snapshotIntervalMs: number;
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
    this.log = opts.log ?? console.log;
    this.snapshotEvery = opts.snapshotEvery;
    this.snapshotIntervalMs = opts.snapshotIntervalMs;
    this.checkpointEvery = opts.checkpointEvery;
    this.checkpointReplayMs = opts.checkpointReplayMs;
    this.dir = join(opts.dataDir, "projects");
    mkdirSync(this.dir, { recursive: true });
    this.timer = setInterval(() => this.snapshotDue(false), Math.min(opts.snapshotIntervalMs, 10_000));
    this.timer.unref();
  }

  private projectDir(id: string) {
    if (!ID_RE.test(id)) throw new Error(`bad project id ${JSON.stringify(id)}`);
    return join(this.dir, id);
  }

  has(id: string) {
    return ID_RE.test(id) && existsSync(join(this.dir, id, "meta.json"));
  }

  /** The project's directory (its git remote keeps `git/` there: git.ts). */
  dirOf(id: string) {
    return this.projectDir(id);
  }

  meta(id: string): ProjectMeta {
    return JSON.parse(readFileSync(join(this.projectDir(id), "meta.json"), "utf8")) as ProjectMeta;
  }

  /** Every project, newest first, with its board's live state. */
  list() {
    const boards = new Map(this.boards.list().map((b) => [b.id, b]));
    const out = [];
    for (const id of readdirSync(this.dir)) {
      if (!this.has(id)) continue;
      const meta = this.meta(id);
      const b = meta.board ? boards.get(meta.board) : undefined;
      out.push({
        ...meta,
        seq: b?.seq ?? null,
        clients: b?.clients ?? [],
        lastChange: b?.lastChange ?? null,
      });
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  /** One of the project's files as uploaded, or null. */
  file(id: string, path: string): Uint8Array | null {
    const meta = this.meta(id);
    if (!meta.files.some((f) => f.path === path)) return null;
    return readFileSync(join(this.projectDir(id), "files", ...path.split("/")));
  }

  /**
   * Add a project: check that the core reads its schematic (and board), store its files and make
   * its board a document. Throws with KiCad's error when it cannot.
   */
  create(upload: ProjectUpload): ProjectMeta {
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
    const board = p.board
      ? this.boards.create({
          pcb: p.board,
          pro: p.files.get(`${p.name}.kicad_pro`) ?? null,
          fileName: `${p.name}.kicad_pcb`,
          title: upload.title,
          uploadedBy: upload.uploadedBy,
          project: id,
        }).id
      : null;

    const d = this.projectDir(id);
    try {
      for (const [path, data] of p.files) {
        const target = join(d, "files", ...path.split("/"));
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, data);
      }
      const header = fileVersionOf(p.files.get(p.root)!);
      const meta: ProjectMeta = {
        id,
        name: p.name,
        title: upload.title?.trim().slice(0, 200) || undefined,
        createdAt: Date.now(),
        uploadedBy: upload.uploadedBy?.trim().slice(0, 100) || undefined,
        root: p.root,
        files: [...p.files].map(([path, data]) => ({ path, bytes: data.length, kind: p.kinds.get(path)! })).sort((a, b) => a.path.localeCompare(b.path)),
        skipped: p.skipped,
        sheets,
        fileVersion: header.fileVersion,
        generatorVersion: header.generatorVersion,
        board,
      };
      writeAtomic(join(d, "meta.json"), JSON.stringify(meta, null, 2));
      this.log(`project ${id} created: ${p.name} (${p.files.size} files, ${sheets.length} sheets, board ${board ?? "none"})`);
      return meta;
    } catch (e) {
      rmSync(d, { recursive: true, force: true });
      throw e;
    }
  }

  /**
   * The project's schematic files for a download: the sheet files and the .kicad_pro as the schematic
   * document holds them now ("native"), or exported for KiCad 10 / 9 (the .kicad_pro downgraded).
   */
  schematicFiles(id: string, format: string, force: boolean):
    | { ok: true; files: Record<string, string>; format?: string }
    | { ok: false; status: number; body: object } {
    const doc = this.schSession(id)!;
    if (format === "native") return { ok: true, files: decodeSheets(doc.save().data) };
    if (format !== "kicad10" && format !== "kicad9") return { ok: false, status: 400, body: { error: `unknown format ${format}` } };
    const r = doc.exportSchematic(format === "kicad10" ? "10.0" : "9.0", false, force);
    if (!r.ok) return { ok: false, status: 409, body: { error: r.error ?? "export refused", report: r } };
    return { ok: true, files: r.files, format: `${r.targetName} (${r.schVersion})` };
  }

  /**
   * The project as a zip: `<name>/` with every file as uploaded, the board replaced by @a board (the
   * live document's save) when given, and the schematic files (schematicFiles()) in place of the
   * uploaded ones.
   */
  zip(id: string, board: Uint8Array | null, sch: Record<string, string>): Uint8Array {
    const meta = this.meta(id);
    const entries: Zippable = {};
    const enc = new TextEncoder();
    for (const f of meta.files) {
      if (f.kind === "schematic" && !(f.path in sch)) continue; // a sheet file no sheet shows any more
      const data =
        f.kind === "board" && board ? board
        : f.path in sch ? enc.encode(sch[f.path])
        : readFileSync(join(this.projectDir(id), "files", ...f.path.split("/")));
      entries[`${meta.name}/${f.path}`] = [data, { mtime: new Date() }];
    }
    for (const [path, text] of Object.entries(sch))
      if (!meta.files.some((f) => f.path === path)) entries[`${meta.name}/${path}`] = [enc.encode(text), { mtime: new Date() }];
    return zipSync(entries, { level: 6 });
  }

  /** The project's files KiCad reads for its schematic (everything but the board), as uploaded. */
  private schematicInputs(id: string) {
    const meta = this.meta(id);
    const files: Record<string, Uint8Array> = {};
    for (const f of meta.files)
      if (f.kind !== "board") files[f.path] = readFileSync(join(this.projectDir(id), "files", ...f.path.split("/")));
    return { meta, files };
  }

  /**
   * The project's schematic as a collaborative document, opening it (base or snapshot + journal
   * replay) on first use. Projects made before M9 get their seq-0 base (the sheets as uploaded,
   * saved by KiCad) the first time.
   */
  schSession(id: string): DocSession | null {
    const open = this.open.get(id);
    if (open) return open;
    if (!this.has(id)) return null;
    const t0 = performance.now();
    const { meta, files } = this.schematicInputs(id);
    const model = new SchematicModel(this.core, files, meta.root);
    const d = join(this.projectDir(id), "sch");
    mkdirSync(d, { recursive: true });
    if (!existsSync(join(d, "base.json"))) {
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
      writeAtomic(join(d, "base.json"), roundTrip(first, false));
    }
    const log = (msg: string) => this.log(`schematic of project ${id}: ${msg}`);
    const session = new DocSession({
      core: this.core,
      model,
      id: `${SCH_DOC_PREFIX}${id}`,
      name: meta.name,
      pro: null,
      jobs: this.jobs,
      storage: fileDocStorage(d, { ext: ".json", baseFile: "base.json", log }),
      checkpointEvery: this.checkpointEvery,
      checkpointReplayMs: this.checkpointReplayMs,
      log,
    });
    this.open.set(id, session);
    this.snapshotAt.set(id, Date.now());
    this.log(`schematic of project ${id} (${meta.name}) opened at seq ${session.seq} in ${(performance.now() - t0).toFixed(0)} ms`);
    return session;
  }

  // ---- Imports (B3a)

  /** Every import of the project, oldest first (imports.jsonl). */
  imports(id: string): ImportRecord[] {
    const path = join(this.projectDir(id), "imports.jsonl");
    if (!existsSync(path)) return [];
    return readFileSync(path, "utf8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as ImportRecord);
  }

  /** A version of one of the project's files an import recorded, by its SHA-256, or null. */
  blob(id: string, sha256: string): Uint8Array | null {
    if (!/^[0-9a-f]{64}$/.test(sha256)) return null;
    const path = join(this.projectDir(id), "blobs", sha256);
    return existsSync(path) ? readFileSync(path) : null;
  }

  /**
   * The project's library and settings files (everything but its sheets, .kicad_pro and board, which
   * the documents hold) as they were after its first @a n imports: the files now, with each later
   * import undone from the versions it recorded (blobs/). The git remote's commits (git.ts).
   */
  filesAt(id: string, n: number): Map<string, Uint8Array> {
    const meta = this.meta(id);
    const docKinds = new Set<string>(["schematic", "project", "board"]);
    const files = new Map<string, Uint8Array>();
    for (const f of meta.files) if (!docKinds.has(f.kind)) files.set(f.path, this.file(id, f.path)!);
    const log = this.imports(id);
    if (!Number.isInteger(n) || n < 0 || n > log.length) throw new Error(`project ${id} has no import ${n} (it has ${log.length})`);
    const blob = (sha: string | undefined, path: string) => {
      const data = sha ? this.blob(id, sha) : null;
      if (!data) throw new Error(`project ${id}: the version of ${path} before an import is missing (blobs/${sha})`);
      return data;
    };
    for (const r of log.slice(n).reverse()) {
      for (const f of r.files) {
        if (docKinds.has(f.kind)) continue;
        if (f.action === "added") files.delete(f.path);
        else files.set(f.path, blob(f.previous, f.path));
      }
    }
    return files;
  }

  private keepBlob(id: string, data: Uint8Array) {
    const sha = sha256(data);
    const d = join(this.projectDir(id), "blobs");
    mkdirSync(d, { recursive: true });
    if (!existsSync(join(d, sha))) writeAtomic(join(d, sha), data);
    return sha;
  }

  /**
   * Import changed files into the project (B3a; the API is POST /api/projects/<id>/files, docs/deploy.md):
   * the sheets (and the .kicad_pro) become one op group on the schematic, a board file (and the
   * .kicad_pro's design rules and net classes) one op group on the board, and everything else
   * (libraries, library tables, settings) replaces the project's files, recorded in imports.jsonl. A
   * dry run computes and checks everything and changes nothing. Throws ImportError: 400 for a bad
   * request, 409 when a document changed since @a input.base (unless @a input.force), 422 when the
   * files cannot be imported as ops.
   */
  importFiles(id: string, input: ImportInput): ImportResult {
    const meta = this.meta(id);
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
        if (p.includes("/") || meta.files.some((f) => f.path === p)) return [p, d];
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

    const sch = this.schSession(id)!;
    const board = meta.board ? this.boards.session(meta.board) : null;
    const base = input.base ?? {};
    for (const [doc, s] of [["schematic", sch], ["board", board]] as const) {
      const b = base[doc];
      if (b === undefined) continue;
      if (!Number.isInteger(b) || b < 0 || !s || b > s.seq) throw new ImportError(400, `bad base for the ${doc}: ${b} (it is at ${s?.seq ?? "none"})`);
    }

    // ---- The other files: added, replaced or unchanged; the new set the documents load with
    const fileChanges: FileChange[] = [];
    const current = new Map(meta.files.map((f) => [f.path, f]));
    const projectFiles: Record<string, Uint8Array> = {};
    for (const f of meta.files) if (f.kind !== "board" && !removals.has(f.path)) projectFiles[f.path] = this.file(id, f.path)!;
    for (const [p, { data, kind }] of others) {
      const old = current.get(p) ? this.file(id, p) : null;
      const action = !old ? "added" : Buffer.compare(Buffer.from(old), Buffer.from(data)) ? "replaced" : "unchanged";
      fileChanges.push({ path: p, kind, action, bytes: data.length, ...(old ? { previousBytes: old.length } : {}) });
      projectFiles[p] = data;
    }
    for (const p of removals) fileChanges.push({ path: p, kind: current.get(p)!.kind, action: "removed", bytes: 0, previousBytes: current.get(p)!.bytes });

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
    // the .kicad_pro's design rules and net classes
    if (board && (pcb || pro)) {
      const proText = pro ?? board.pro;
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
        const r = JSON.parse(
          board.model.apply(target, JSON.stringify([{ kind: "modify", kiid: PROJECT_FILE_KIID, state: Buffer.from(pro!).toString("base64") }]), false),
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
        if (pcb || since.kiids.has(PROJECT_FILE_KIID)) conflicts.board = { base: b, seq: board.seq, versions: since.versions };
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
    // files and the record
    const n = this.imports(id).length + 1;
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
    const filesDir = join(this.projectDir(id), "files");
    const write = (p: string, data: Uint8Array) => {
      const target = join(filesDir, ...p.split("/"));
      mkdirSync(dirname(target), { recursive: true });
      writeAtomic(target, data);
    };
    for (const f of changedFiles) {
      const old = current.get(f.path) ? this.file(id, f.path) : null;
      const previous = old ? this.keepBlob(id, old) : undefined;
      if (f.action === "removed") {
        rmSync(join(filesDir, ...f.path.split("/")));
        recorded.push({ path: f.path, kind: f.kind, action: "removed", previous });
      } else {
        const data = others.get(f.path)!.data;
        recorded.push({ path: f.path, kind: f.kind, action: f.action as "added" | "replaced", sha256: this.keepBlob(id, data), bytes: data.length, previous });
        write(f.path, data);
      }
    }
    // The documents' imported files too (files/ keeps the last imported copy), for the record
    const docFiles: [string, Uint8Array, FileKind][] = [...sheets].filter(([p]) => targetSheets?.some((s) => s.file === p)).map(([p, d]) => [p, d, "schematic"]);
    if (pro) docFiles.push([`${meta.name}.kicad_pro`, pro, "project"]);
    if (pcb) docFiles.push([`${meta.name}.kicad_pcb`, pcb, "board"]);
    for (const [p, data, kind] of docFiles) {
      const old = current.get(p) ? this.file(id, p) : null;
      if (old && !Buffer.compare(Buffer.from(old), Buffer.from(data))) continue;
      recorded.push({ path: p, kind, action: old ? "replaced" : "added", sha256: this.keepBlob(id, data), bytes: data.length, ...(old ? { previous: this.keepBlob(id, old) } : {}) });
      write(p, data);
    }

    // meta.json: the file list and the sheet hierarchy now
    const byPath = new Map(meta.files.map((f) => [f.path, f]));
    for (const r of recorded) {
      if (r.action === "removed") byPath.delete(r.path);
      else byPath.set(r.path, { path: r.path, bytes: r.bytes!, kind: r.kind as FileKind });
    }
    if (targetSheets) meta.sheets = targetSheets;
    meta.files = [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
    writeAtomic(join(this.projectDir(id), "meta.json"), JSON.stringify(meta, null, 2));

    const record: ImportRecord = { n, at: Date.now(), author, source: source ?? null, base, force: !!input.force, files: recorded, versions: result.versions, seqsBefore };
    appendFileSync(join(this.projectDir(id), "imports.jsonl"), JSON.stringify(record) + "\n");
    result.import = n;

    // The schematic loads (jobs, rebuilds) with the new files; open pages reload them
    if (changedFiles.length) {
      const now: Record<string, Uint8Array> = {};
      for (const f of meta.files) if (f.kind !== "board") now[f.path] = this.file(id, f.path)!;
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
    const sch = this.open.get(id);
    if (sch?.groupsSinceSnapshot) {
      try {
        this.writeSnapshot(id, sch);
      } catch (e) {
        this.log(`schematic of project ${id}: snapshot failed: ${e}`);
      }
    }
    if (board) this.boards.flush(board);
    const entry = this.trash.move(
      [what, ...(board ? [this.boards.item(board)] : [])],
      [join("projects", id), ...(board ? [this.boards.relDir(board)] : [])],
    );
    this.open.delete(id);
    this.snapshotAt.delete(id);
    sch?.deleted(what);
    if (board) this.boards.unload(board, what);
    this.log(`project ${id} (${meta.name}) deleted${board ? ` with board ${board}` : ""}: trash/${entry.folder}`);
    return entry;
  }

  private writeSnapshot(id: string, s: DocSession) {
    if (s.writeSnapshot()) this.snapshotAt.set(id, Date.now());
  }

  /** Snapshot the schematic documents that are due (or, with @a all, every changed one). */
  snapshotDue(all: boolean) {
    const now = Date.now();
    for (const [id, s] of this.open) {
      const n = s.groupsSinceSnapshot;
      if (!n) continue;
      if (all || n >= this.snapshotEvery || now - (this.snapshotAt.get(id) ?? 0) >= this.snapshotIntervalMs) {
        try {
          this.writeSnapshot(id, s);
        } catch (e) {
          this.log(`schematic of project ${id}: snapshot failed: ${e}`);
        }
      }
    }
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.snapshotDue(true);
  }
}
