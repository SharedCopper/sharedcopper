// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad projects on disk (the data volume): a project is what KiCad opens, its .kicad_pro with the
// root schematic of the same name, the rest of the sheet hierarchy, the board of the same name and
// the project's own libraries. One directory each:
//
//   <data>/projects/<id>/
//     meta.json          name, title, who uploaded it and when, the files, the sheet hierarchy (as the
//                        core read it at upload), the board's document id
//     files/<path>       the project's files as uploaded (never modified), paths relative to the
//                        .kicad_pro's directory
//
//     sch/               the schematic as a collaborative document (M9), as a board's directory:
//       base.json        every sheet file (and the .kicad_pro, for its ERC exclusions, since M9
//                        increment 6) as KiCad saved it when the document was made (seq 0)
//       journal.jsonl    one line per accepted op group
//       snapshot.json, snapshot-<seq>.json   the newest snapshot (start-up shortcut)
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

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { zipSync, type Zippable } from "fflate";
import type { KiCadCore } from "./core.ts";
import type { JobRunner } from "./jobs.ts";
import { decodeSheets, encodeSheets, SchematicModel } from "./model.ts";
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
function kindOf(path: string): FileKind | null {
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
function isLeftover(path: string) {
  return /(^|\/)[^/]*-backups\//.test(path) || /(^|\/)(_autosave-|_saved_|~)[^/]*$/.test(path) || /(^|\/)\.history\//.test(path);
}

/** An uploaded path as a clean relative POSIX path, or null if it cannot be one. */
function cleanPath(raw: string) {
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
  private timer: NodeJS.Timeout | null = null;

  constructor(opts: {
    dataDir: string;
    core: KiCadCore;
    boards: BoardStore;
    jobs: JobRunner;
    snapshotEvery: number;
    snapshotIntervalMs: number;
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
      throw new Error(`KiCad could not read the schematic: ${String((e as Error).message ?? e).replace(/^schLoad: /, "")}`);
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
    const journalPath = join(d, "journal.jsonl");
    const entries = DocSession.readJournal(journalPath);
    let snapshot: { seq: number; data: Uint8Array } | undefined;
    if (existsSync(join(d, "snapshot.json"))) {
      const { seq, file } = JSON.parse(readFileSync(join(d, "snapshot.json"), "utf8")) as { seq: number; file: string };
      if (existsSync(join(d, file))) snapshot = { seq, data: readFileSync(join(d, file)) };
    }
    const session = new DocSession({
      core: this.core,
      model,
      id: `${SCH_DOC_PREFIX}${id}`,
      name: meta.name,
      pro: null,
      jobs: this.jobs,
      base: readFileSync(join(d, "base.json")),
      entries,
      snapshot,
      journalPath,
    });
    this.open.set(id, session);
    this.snapshotAt.set(id, Date.now());
    this.log(`schematic of project ${id} (${meta.name}) opened at seq ${session.seq} in ${(performance.now() - t0).toFixed(0)} ms`);
    return session;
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
    const snap = s.takeSnapshot();
    if (!snap) return;
    const d = join(this.projectDir(id), "sch");
    const file = `snapshot-${snap.seq}.json`;
    writeAtomic(join(d, file), snap.data);
    writeAtomic(join(d, "snapshot.json"), JSON.stringify({ seq: snap.seq, file, at: Date.now() }));
    for (const f of readdirSync(d)) if (/^snapshot-\d+\.json$/.test(f) && f !== file) unlinkSync(join(d, f));
    this.snapshotAt.set(id, Date.now());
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
