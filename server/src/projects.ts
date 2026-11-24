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
// The board is a document of the board store (store.ts: boards/<id>/, its own op journal), so every
// board tool works on it unchanged and a board uploaded alone is the same thing without a project.
// Schematics are read-only here (M8). Schematic editing (M9) makes the whole hierarchy one more
// collaborative document of the project (projects/<id>/ gets base files, a journal and snapshots
// like a board): one sequence of ops for all sheets, because KiCad's schematic edits span sheets
// (annotation, a hierarchical label and its sheet pin, shared sheets) and the connection graph and
// ERC are the whole hierarchy's. See plans/parity.md, M8 decisions.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { zipSync, type Zippable } from "fflate";
import type { KiCadCore } from "./core.ts";
import type { BoardStore } from "./store.ts";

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
  private readonly log: (msg: string) => void;

  constructor(dataDir: string, core: KiCadCore, boards: BoardStore, log: (msg: string) => void = console.log) {
    this.core = core;
    this.boards = boards;
    this.log = log;
    this.dir = join(dataDir, "projects");
    mkdirSync(this.dir, { recursive: true });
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
   * The project as a zip: `<name>/` with every file as uploaded, the board replaced by @a board (the
   * live document's save) when given.
   */
  zip(id: string, board: Uint8Array | null): Uint8Array {
    const meta = this.meta(id);
    const entries: Zippable = {};
    for (const f of meta.files) {
      const data = f.kind === "board" && board ? board : readFileSync(join(this.projectDir(id), "files", ...f.path.split("/")));
      entries[`${meta.name}/${f.path}`] = [data, { mtime: new Date() }];
    }
    return zipSync(entries, { level: 6 });
  }
}
