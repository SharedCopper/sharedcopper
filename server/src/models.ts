// SPDX-License-Identifier: AGPL-3.0-or-later
//
// 3D models for the core's renders (plans/pcb-iso-renders.md, M13's foundation). The core draws a board with KiCad's
// raytracer (`kicad-cli pcb render`) but has no model loaders: each model file becomes KiCad's own scene (`.3dc`) in
// the models module (kicad-web-models: KiCad's loaders and OCCT, core-harness/src/models_embind.cpp), and the core
// reads the scenes (core-harness/src/model_scenes.h). This file finds the files a board names: the project's own
// from its git tree, KiCad's library models from a ModelLibrary (kicad-packages3D at models.lock's commit, fetched one
// file at a time and kept), and keeps each scene by its file's SHA-256 so a model is converted once.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import type { ModelsSummary } from "./git-readme.ts";
import type { JobRunner, PcbModel } from "./jobs.ts";

/** Where KiCad's library models are in the core's filesystem: every KICAD<n>_3DMODEL_DIR points here. */
export const LIBRARY_MODELS_DIR = "/models3d";
/** The variables a board names KiCad's library models with (the versioned ones, KiCad 6 on, and the legacy one). */
export const LIBRARY_MODEL_VARS = [...[6, 7, 8, 9, 10, 11].map((v) => `KICAD${v}_3DMODEL_DIR`), "KISYS3DMOD"];
/** Where the core reads the models' scenes (its KICADWEB_3D_SCENES). */
export const MODEL_SCENES_DIR = "/scenes";

/** KiCad's library of 3D models: a file by its path in the library ("Package_SO.3dshapes/SOIC-8.step"). */
export interface ModelLibrary {
  /** What it is, for logs and the render index ("kicad-packages3D 10.0.8"). */
  readonly name: string;
  /** Which files it holds: the same id, the same files ("kicad-packages3D@<commit>"). */
  readonly id: string;
  /** The file, or null when the library has none there; throws when the library can't be reached. */
  get(path: string): Promise<Uint8Array | null>;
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

type BoardFiles = { pcb: Uint8Array; pro: Uint8Array | null; stem: string };
type Missing = Map<string, { reference: string; model: string; reason: string }>;

/**
 * The board's 3D views: its models found and turned into scenes (here and in the job worker), then KiCad's raytracer.
 * @a tree is the project's files by their path in the repository (the project folder is its root).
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

  async render(board: BoardFiles, tree: Map<string, Uint8Array>, views: RenderViews): Promise<RenderedViews> {
    return (await this.prepare(board, tree, views)).draw();
  }

  /** The files the board's models are in, found (the library's by path only: fetched when drawn). */
  async prepare(board: BoardFiles, tree: Map<string, Uint8Array>, views: RenderViews): Promise<PreparedViews> {
    const listed = await this.jobs.pcbModels(board);
    const projectFiles: Record<string, Uint8Array> = {};
    /** Library path -> the models that name it. */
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
        const p = libraryPath(expanded.slice(libraryDir.length));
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
      if (rel === null || rel.startsWith("../") || !tree.has(rel)) miss("not in the repository");
      else projectFiles[rel] = tree.get(rel)!;
    }

    const h = createHash("sha256");
    const part = (s: string | Uint8Array) => h.update(`${s.length}:`).update(s);
    part(JSON.stringify(views));
    part(board.stem);
    part(board.pcb);
    part(board.pro ?? "");
    part(this.library?.id ?? "");
    for (const [rel, data] of Object.entries(projectFiles).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      part(rel);
      part(createHash("sha256").update(data).digest("hex"));
    }
    return { inputs: h.digest("hex"), draw: () => this.draw(board, views, listed.models, projectFiles, libraryWanted, missing) };
  }

  private async draw(board: BoardFiles, views: RenderViews, listed: PcbModel[], projectFiles: Record<string, Uint8Array>, libraryWanted: Map<string, PcbModel[]>, missingFound: Missing): Promise<RenderedViews> {
    const missing: Missing = new Map(missingFound);
    const libraryFiles: Record<string, Uint8Array> = {};
    let unreachable = false;
    await Promise.all(
      [...libraryWanted].map(async ([p, uses]) => {
        try {
          const data = await this.library!.get(p);
          if (data) libraryFiles[p] = data;
          else for (const u of uses) missing.set(`${u.reference}\0${u.model}`, { reference: u.reference, model: u.model, reason: `not in ${this.library!.name}` });
        } catch (e) {
          unreachable = true;
          this.log(`3D models: ${p}: ${(e as Error).message}`);
        }
      }),
    );

    // Views without models that are only out of reach now would stay in the repository until the board changes
    if (unreachable) {
      const why = `${this.library!.name} was unreachable; will retry on the next sync`;
      return { images: new Map(), failed: new Map(Object.keys(views).map((v) => [v, why])), models: { total: listed.length, missing: [] }, retry: true };
    }

    // The scenes kept for the files the core finds now, and the files it will find with these
    const scenes: Record<string, Uint8Array> = {};
    const want = new Set<string>(listed.map((m) => m.scene).filter(Boolean));
    for (const data of [...Object.values(projectFiles), ...Object.values(libraryFiles)]) want.add(`${createHash("sha256").update(data).digest("hex")}.3dc`);
    for (const name of want) {
      const s = this.scenes.get(name);
      if (s) scenes[name] = s;
    }

    const r = await this.jobs.pcbRender({ ...board, projectFiles, libraryFiles, scenes, views });
    for (const [name, data] of Object.entries(r.newScenes)) this.scenes.put(name, data);
    for (const m of r.models) if (!m.loaded) missing.set(`${m.reference}\0${m.model}`, { reference: m.reference, model: m.model, reason: missing.get(`${m.reference}\0${m.model}`)?.reason ?? m.reason ?? "couldn't be read" });
    const images = new Map<string, Uint8Array>();
    const failed = new Map<string, string>();
    for (const [view, v] of Object.entries(r.views)) {
      if (v.png) images.set(view, v.png);
      else failed.set(view, v.error ?? "no image");
    }
    const report: ModelsSummary = {
      total: r.models.length,
      missing: [...missing.values()].sort((a, b) => a.reference.localeCompare(b.reference, "en", { numeric: true }) || a.model.localeCompare(b.model)),
    };
    return { images, failed, models: report, retry: false };
  }
}
