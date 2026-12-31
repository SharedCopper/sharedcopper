// SPDX-License-Identifier: AGPL-3.0-or-later
//
// 3D models for the core's renders and the board's 3D model files (plans/pcb-iso-renders.md, M13's foundation;
// plans/pcb-3d-export-b3d3.md). The core draws a board with KiCad's raytracer (`kicad-cli pcb render`) but has no
// model loaders: each model file becomes KiCad's own scene (`.3dc`) in the models module (kicad-web-models: KiCad's
// loaders and OCCT, core-harness/src/models_embind.cpp), and the core reads the scenes (core-harness/src/
// model_scenes.h). The job worker's core has OCCT too (kicad-web-core-mcad), and its 3D model exports (STEP, STL,
// ...) read the model files themselves. This file finds the files a board names: the project's own from its git
// repository (its KiCad files and the others beside them, B3d: lib/3d/*.step), KiCad's library models from a
// ModelLibrary (kicad-packages3D at models.lock's commit, fetched one file at a time and kept), and keeps each scene by
// its file's SHA-256 so a model is converted once.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { baseEnv, run } from "./git.ts";
import type { ModelsSummary } from "./git-readme.ts";
import type { JobRunner, ModelFit, PcbExportOptions, PcbModel } from "./jobs.ts";

/** Where KiCad's library models are in the core's filesystem: every KICAD<n>_3DMODEL_DIR points here. */
export const LIBRARY_MODELS_DIR = "/models3d";
/** The variables a board names KiCad's library models with (the versioned ones, KiCad 6 on, and the legacy one). */
export const LIBRARY_MODEL_VARS = [...[6, 7, 8, 9, 10, 11].map((v) => `KICAD${v}_3DMODEL_DIR`), "KISYS3DMOD"];
/** Where KiCad's Plugin and Content Manager would have put the packages of its catalog, in there: every KICAD<n>_3RD_PARTY
 *  points at it. A footprint of a package names its models 3dmodels/<package>/... from there. */
export const THIRD_PARTY = "3rd-party";
export const THIRD_PARTY_VARS = [6, 7, 8, 9, 10, 11].map((v) => `KICAD${v}_3RD_PARTY`);
/** Where the core reads the models' scenes (its SHAREDCOPPER_3D_SCENES). */
export const MODEL_SCENES_DIR = "/scenes";

/** KiCad's library of 3D models: a file by its path in the library ("Package_SO.3dshapes/SOIC-8.step"). With the
 *  packages of KiCad's catalog, thirdPartyPath()'s too (catalog.ts). */
export interface ModelLibrary {
  /** What it is, for logs and the render index ("kicad-packages3D 10.0.8"). */
  readonly name: string;
  /** Which files it holds: the same id, the same files ("kicad-packages3D@<commit>"). */
  readonly id: string;
  /** The file, or null when the library has none there; throws when the library can't be reached. */
  get(path: string): Promise<Uint8Array | null>;
  /** The path of every file in it; throws when the library can't be reached. */
  list(): Promise<string[]>;
}

/** models.lock (in the repository root; /app/models.lock in the image). */
export interface ModelsLock {
  version: string;
  commit: string;
  url: string;
}

export function readModelsLock(path: string): ModelsLock {
  const text = readFileSync(path, "utf8");
  const v = (k: string) => {
    const m = new RegExp(`^${k}=(.+)$`, "m").exec(text);
    if (!m) throw new Error(`${path}: no ${k}`);
    return m[1].trim();
  };
  return { version: v("MODELS3D_VERSION"), commit: v("MODELS3D_COMMIT"), url: v("MODELS3D_URL").replace(/\/+$/, "") };
}

/** A library path as kicad-packages3D lays files out (one level of "<library>.3dshapes" folders), or null. */
export function libraryPath(path: string): string | null {
  const p = posix.normalize(path);
  return /^[^/\\]+\.3dshapes\/[^/\\]+$/.test(p) && !p.split("/").some((s) => s === ".." || s.startsWith(".")) ? p : null;
}

/** A path of a model in a package of KiCad's catalog, "3rd-party/3dmodels/<package>/<file>", or null. */
export function thirdPartyPath(path: string): { path: string; folder: string; file: string } | null {
  const p = posix.normalize(path);
  const m = new RegExp(`^${THIRD_PARTY}/3dmodels/([^/\\\\]+)/([^\\\\]+)$`).exec(p);
  return m && !p.endsWith("/") && !p.split("/").some((s) => s.startsWith(".")) ? { path: p, folder: m[1], file: m[2] } : null;
}

/** A path that a ModelLibrary may have a model at, or null. */
export const modelPath = (path: string) => libraryPath(path) ?? thirdPartyPath(path)?.path ?? null;

/**
 * kicad-packages3D at a pinned commit, over HTTPS from its forge (a file at a commit never changes), each file kept
 * under @a cacheDir once fetched. A 404 is null; any other failure throws, and so does every fetch for the next
 * RETRY_AFTER_MS (a render waiting on a forge that is down would hold up the git fetch it runs in).
 */
export class Packages3D implements ModelLibrary {
  readonly name: string;
  readonly id: string;
  private readonly dir: string;
  private readonly inflight = new Map<string, Promise<Uint8Array | null>>();
  private readonly lock: ModelsLock;
  private readonly fetchImpl: typeof fetch;
  /** No fetches until then (ms since the epoch): the last one failed. */
  private downUntil = 0;
  static readonly RETRY_AFTER_MS = 5 * 60_000;
  static readonly TIMEOUT_MS = 20_000;
  static readonly LIST_TIMEOUT_MS = 60_000;

  constructor(lock: ModelsLock, cacheDir: string, fetchImpl: typeof fetch = fetch) {
    this.lock = lock;
    this.fetchImpl = fetchImpl;
    this.name = `kicad-packages3D ${lock.version}`;
    this.id = `kicad-packages3D@${lock.commit}`;
    this.dir = join(cacheDir, lock.commit);
  }

  get(path: string): Promise<Uint8Array | null> {
    const p = libraryPath(path);
    if (!p) return Promise.resolve(null);
    const file = join(this.dir, ...p.split("/"));
    if (existsSync(file)) return Promise.resolve(new Uint8Array(readFileSync(file)));
    if (Date.now() < this.downUntil) return Promise.reject(new Error(`${this.name}: the last fetch failed; not trying again yet`));
    let pending = this.inflight.get(p);
    if (!pending) {
      pending = this.download(p, file)
        .catch((e: unknown) => {
          this.downUntil = Date.now() + Packages3D.RETRY_AFTER_MS;
          throw e;
        })
        .finally(() => this.inflight.delete(p));
      this.inflight.set(p, pending);
    }
    return pending;
  }

  private listing: Promise<string[]> | null = null;

  /** From the commit's trees alone, which git fetches in a second or so (the forge's own API has 100 names a page). */
  list(): Promise<string[]> {
    const file = `${this.dir}.files.json`;
    this.listing ??= (async () => {
      if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as string[];
      mkdirSync(dirname(file), { recursive: true });
      const repo = mkdtempSync(`${this.dir}.git-`);
      try {
        const git = async (...args: string[]) => {
          const r = await run("git", ["--git-dir", repo, ...args], { env: { ...baseEnv(), GIT_TERMINAL_PROMPT: "0" }, timeoutMs: Packages3D.LIST_TIMEOUT_MS });
          if (r.code) throw new Error(`${this.name}: git ${args[0]}: ${r.stderr.trim()}`);
          return r.stdout.toString("utf8");
        };
        await git("init", "--quiet", "--bare");
        const url = this.lock.url.replace(/\/-\/raw$/, ".git");
        await git("fetch", "--quiet", "--depth=1", "--filter=blob:none", "--no-tags", url, this.lock.commit);
        const files = (await git("ls-tree", "-r", "-z", "--name-only", this.lock.commit)).split("\0").filter((p) => libraryPath(p) === p);
        const tmp = `${file}.${process.pid}.part`;
        writeFileSync(tmp, JSON.stringify(files));
        renameSync(tmp, file);
        return files;
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    })().catch((e: unknown) => {
      this.listing = null;
      throw e;
    });
    return this.listing;
  }

  private async download(p: string, file: string): Promise<Uint8Array | null> {
    const url = `${this.lock.url}/${this.lock.commit}/${p.split("/").map(encodeURIComponent).join("/")}`;
    const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(Packages3D.TIMEOUT_MS) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    const data = new Uint8Array(await res.arrayBuffer());
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.part`;
    writeFileSync(tmp, data);
    renameSync(tmp, file);
    return data;
  }
}

/** Scenes (`.3dc`) by name (the model file's SHA-256), kept on disk per models module build. */
export class SceneCache {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  get(name: string): Uint8Array | null {
    const f = join(this.dir, name);
    return existsSync(f) ? new Uint8Array(readFileSync(f)) : null;
  }

  put(name: string, data: Uint8Array) {
    if (!/^[0-9a-f]{64}\.3dc$/.test(name)) throw new Error(`not a scene name: ${name}`);
    mkdirSync(this.dir, { recursive: true });
    const tmp = join(this.dir, `${name}.${process.pid}.part`);
    writeFileSync(tmp, data);
    renameSync(tmp, join(this.dir, name));
  }
}

/** A short id of the models module build (its .wasm), so scenes from another build are never read. */
export function modelsBuildId(coreDir: string) {
  return createHash("sha256").update(readFileSync(join(coreDir, "kicad-web-models.wasm"))).digest("hex").slice(0, 16);
}

/** The views a 3D render draws, as kicad-cli's `pcb render` options (core-harness/src/pcb_exports.h). */
export type RenderViews = Record<string, Record<string, string | boolean | number>>;

export interface RenderedViews {
  /** View name -> PNG, for the views that rendered. */
  images: Map<string, Uint8Array>;
  /** View name -> why it didn't. */
  failed: Map<string, string>;
  models: ModelsSummary;
  /** Not drawn for a reason that may pass (the model library couldn't be reached): try again later. */
  retry: boolean;
}

/** A board's 3D views, ready to draw. */
export interface PreparedViews {
  /** A hash of what the views are drawn from: the board, its project file, the project's model files it names, the
   *  model library and the views. The same inputs draw the same views (the renderer itself is RENDER_VERSION's). */
  inputs: string;
  draw(): Promise<RenderedViews>;
}

/** The board's 3D model files to write: output name ("pcb.step") -> kicad-cli's `pcb export` command (step, stl,
 *  glb, ...), its options, and how to make it fit a size (ModelFit). */
export type ModelExports = Record<string, { command: string; options: PcbExportOptions; fit?: ModelFit }>;

export interface ExportedModel {
  /** Output name -> the file, for the exports that wrote one. */
  files: Map<string, Uint8Array>;
  /** Output name -> why it didn't. */
  failed: Map<string, string>;
  models: ModelsSummary;
  /** Not made for a reason that may pass (the model library couldn't be reached): try again later. */
  retry: boolean;
  /** Output name -> its export's time, ms. */
  ms: Record<string, number>;
  /** Output name -> which of its fit's `smaller` made the file (ModelFit). */
  smaller: Map<string, number>;
}

/** A board's 3D model files, ready to export. */
export interface PreparedModel {
  /** A hash of what the files are made from, as PreparedViews.inputs, with the exports in place of the views. */
  inputs: string;
  make(): Promise<ExportedModel>;
}

type BoardFiles = { pcb: Uint8Array; pro: Uint8Array | null; stem: string };

/**
 * A file of the repository at the commit drawn, by its path (the project folder is the repository's root): the
 * project's KiCad files and the others beside them (B3d: its own 3D models, lib/3d/*.step); null when the commit has
 * none there. Throws when it can't be read (too large), which the board's model gives as the reason it's missing.
 */
export type RepoFiles = (path: string) => Promise<Uint8Array | null>;

/** A RepoFiles of just @a tree's files. */
export const repoFilesOf =
  (tree: Map<string, Uint8Array>): RepoFiles =>
  async (path) =>
    tree.get(path) ?? null;
type Missing = Map<string, { reference: string; model: string; reason: string }>;

/** The files a board's models are in, as found before anything is fetched. */
interface FoundModels {
  listed: PcbModel[];
  /** The project's model files by their path in the project. */
  projectFiles: Record<string, Uint8Array>;
  /** Library path -> the models that name it. */
  libraryWanted: Map<string, PcbModel[]>;
  missing: Missing;
}

const byReference = (a: { reference: string; model: string }, b: { reference: string; model: string }) =>
  a.reference.localeCompare(b.reference, "en", { numeric: true }) || a.model.localeCompare(b.model);

/**
 * The board's 3D views and model files: its models found (here) and given to the job worker, which turns them into
 * scenes for KiCad's raytracer, or reads them itself in KiCad's STEP exporter.
 * @a files reads the repository's files at the commit drawn (RepoFiles).
 */
export class BoardRenderer {
  private readonly jobs: JobRunner;
  private readonly library: ModelLibrary | null;
  private readonly scenes: SceneCache;
  private readonly log: (line: string) => void;

  constructor(jobs: JobRunner, library: ModelLibrary | null, scenes: SceneCache, log: (line: string) => void = console.log) {
    this.jobs = jobs;
    this.library = library;
    this.scenes = scenes;
    this.log = log;
  }

  async render(board: BoardFiles, files: RepoFiles, views: RenderViews): Promise<RenderedViews> {
    return (await this.prepare(board, files, views)).draw();
  }

  /** The board's models found once (the library's by path only: fetched when drawn or exported), for its views and
   *  its model files. */
  async prepareBoard(board: BoardFiles, files: RepoFiles): Promise<{ views(views: RenderViews): PreparedViews; model(exports: ModelExports): PreparedModel }> {
    const found = await this.find(board, files);
    return {
      views: (views) => ({ inputs: this.inputs(found, board, views), draw: () => this.draw(board, views, found) }),
      model: (exports) => ({ inputs: this.inputs(found, board, exports), make: () => this.make(board, exports, found) }),
    };
  }

  async prepare(board: BoardFiles, files: RepoFiles, views: RenderViews): Promise<PreparedViews> {
    return (await this.prepareBoard(board, files)).views(views);
  }

  async prepareModel(board: BoardFiles, files: RepoFiles, exports: ModelExports): Promise<PreparedModel> {
    return (await this.prepareBoard(board, files)).model(exports);
  }

  /** What a job of a jobset needs to see @a board's models: their files, and for a rendering (@a drawn) the scenes there
   *  are of them (keepScenes() takes the ones it makes). A model that isn't found is missing there, as in KiCad; throws when
   *  the library can't be reached. */
  async forJob(board: BoardFiles, files: RepoFiles, drawn: boolean) {
    const found = await this.find(board, files);
    const { libraryFiles, unreachable } = await this.fetchLibrary(found, new Map());
    if (unreachable) throw Object.assign(new Error(`${this.library!.name} can't be reached now; try again in a few minutes`), { status: 503 });
    return { projectFiles: found.projectFiles, libraryFiles, ...(drawn ? { scenes: this.keptScenes(found, libraryFiles) } : {}) };
  }

  keepScenes(scenes: Record<string, Uint8Array>) {
    for (const [name, data] of Object.entries(scenes)) this.scenes.put(name, data);
  }

  /** The scenes kept for the files the core finds now, and the files it will find with these. */
  private keptScenes(found: FoundModels, libraryFiles: Record<string, Uint8Array>): Record<string, Uint8Array> {
    const scenes: Record<string, Uint8Array> = {};
    const want = new Set<string>(found.listed.map((m) => m.scene).filter(Boolean));
    for (const data of [...Object.values(found.projectFiles), ...Object.values(libraryFiles)]) want.add(`${createHash("sha256").update(data).digest("hex")}.3dc`);
    for (const name of want) {
      const s = this.scenes.get(name);
      if (s) scenes[name] = s;
    }
    return scenes;
  }

  private async find(board: BoardFiles, files: RepoFiles): Promise<FoundModels> {
    const listed = await this.jobs.pcbModels(board);
    const projectFiles: Record<string, Uint8Array> = {};
    const libraryWanted = new Map<string, PcbModel[]>();
    const missing: Missing = new Map();
    const libraryDir = `${LIBRARY_MODELS_DIR}/`;
    const wanted = new Map<string, PcbModel[]>();
    for (const m of listed.models) if (!m.path) wanted.set(m.expanded, [...(wanted.get(m.expanded) ?? []), m]);
    for (const [expanded, uses] of wanted) {
      const miss = (reason: string) => {
        for (const u of uses) missing.set(`${u.reference}\0${u.model}`, { reference: u.reference, model: u.model, reason });
      };
      if (expanded.startsWith(libraryDir)) {
        const p = modelPath(expanded.slice(libraryDir.length));
        if (!p || !this.library) miss(this.library ? "not in KiCad's 3D model library" : "no 3D model library on this server");
        else libraryWanted.set(p, [...(libraryWanted.get(p) ?? []), ...uses]);
        continue;
      }
      // The project's own: a path in its folder (or relative to it), which is the repository's root
      const rel = expanded.startsWith("/")
        ? expanded.startsWith(listed.projectDir)
          ? expanded.slice(listed.projectDir.length)
          : null
        : posix.normalize(expanded);
      if (rel === null || rel === ".." || rel.startsWith("../") || rel.startsWith("/")) {
        miss("not in the repository");
        continue;
      }
      let data: Uint8Array | null;
      try {
        data = await files(rel);
      } catch (e) {
        miss((e as Error).message);
        continue;
      }
      if (data) projectFiles[rel] = data;
      else miss("not in the repository");
    }
    return { listed: listed.models, projectFiles, libraryWanted, missing };
  }

  /** The hash of @a what (the views, or the exports) made from @a board and its models' files. */
  private inputs(found: FoundModels, board: BoardFiles, what: RenderViews | ModelExports): string {
    const h = createHash("sha256");
    const part = (s: string | Uint8Array) => h.update(`${s.length}:`).update(s);
    part(JSON.stringify(what));
    part(board.stem);
    part(board.pcb);
    part(board.pro ?? "");
    part(this.library?.id ?? "");
    for (const [rel, data] of Object.entries(found.projectFiles).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      part(rel);
      part(createHash("sha256").update(data).digest("hex"));
    }
    return h.digest("hex");
  }

  /** The library's files the board names; @a missing gets those it doesn't have. "unreachable": it couldn't be asked. */
  private async fetchLibrary(found: FoundModels, missing: Missing): Promise<{ libraryFiles: Record<string, Uint8Array>; unreachable: boolean }> {
    const libraryFiles: Record<string, Uint8Array> = {};
    let unreachable = false;
    await Promise.all(
      [...found.libraryWanted].map(async ([p, uses]) => {
        const miss = (reason: string) => {
          for (const u of uses) missing.set(`${u.reference}\0${u.model}`, { reference: u.reference, model: u.model, reason });
        };
        const packaged = !!thirdPartyPath(p);
        try {
          const data = await this.library!.get(p);
          if (data) libraryFiles[p] = data;
          else miss(`not in ${packaged ? "KiCad's catalog" : this.library!.name}`);
        } catch (e) {
          // (Packages are on their authors' hosts: the board isn't kept waiting for one)
          if (packaged) miss("its package in KiCad's catalog couldn't be downloaded");
          else unreachable = true;
          this.log(`3D models: ${p}: ${(e as Error).message}`);
        }
      }),
    );
    return { libraryFiles, unreachable };
  }

  private async draw(board: BoardFiles, views: RenderViews, found: FoundModels): Promise<RenderedViews> {
    const missing: Missing = new Map(found.missing);
    const { libraryFiles, unreachable } = await this.fetchLibrary(found, missing);

    // Views without models that are only out of reach now would stay in the repository until the board changes
    if (unreachable) {
      const why = `${this.library!.name} was unreachable; will retry on the next sync`;
      return { images: new Map(), failed: new Map(Object.keys(views).map((v) => [v, why])), models: { total: found.listed.length, missing: [] }, retry: true };
    }

    const scenes = this.keptScenes(found, libraryFiles);
    const r = await this.jobs.pcbRender({ ...board, projectFiles: found.projectFiles, libraryFiles, scenes, views });
    this.keepScenes(r.newScenes);
    for (const m of r.models) if (!m.loaded) missing.set(`${m.reference}\0${m.model}`, { reference: m.reference, model: m.model, reason: missing.get(`${m.reference}\0${m.model}`)?.reason ?? m.reason ?? "couldn't be read" });
    const images = new Map<string, Uint8Array>();
    const failed = new Map<string, string>();
    for (const [view, v] of Object.entries(r.views)) {
      if (v.png) images.set(view, v.png);
      else failed.set(view, v.error ?? "no image");
    }
    return { images, failed, models: { total: r.models.length, missing: [...missing.values()].sort(byReference) }, retry: false };
  }

  private async make(board: BoardFiles, exports: ModelExports, found: FoundModels): Promise<ExportedModel> {
    const missing: Missing = new Map(found.missing);
    const { libraryFiles, unreachable } = await this.fetchLibrary(found, missing);

    // A model without the parts that are only out of reach now would stay until the board changes
    if (unreachable) {
      const why = `${this.library!.name} was unreachable; will retry on the next sync`;
      return { files: new Map(), failed: new Map(Object.keys(exports).map((n) => [n, why])), models: { total: found.listed.length, missing: [] }, retry: true, ms: {}, smaller: new Map() };
    }

    const r = await this.jobs.pcbModel({ ...board, projectFiles: found.projectFiles, libraryFiles, exports });
    const files = new Map<string, Uint8Array>();
    const failed = new Map<string, string>();
    for (const [name, f] of Object.entries(r.files)) {
      if (f.data) files.set(name, f.data);
      else failed.set(name, f.error ?? "no file");
    }
    return { files, failed, models: { total: found.listed.length, missing: [...missing.values()].sort(byReference) }, retry: false, ms: r.ms, smaller: new Map(Object.entries(r.smaller ?? {})) };
  }
}
