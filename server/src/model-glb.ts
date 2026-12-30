// SPDX-License-Identifier: AGPL-3.0-or-later
//
// 3D models for the browser's 3D view (M13, plans/roadmap-push.md): a model file (STEP, IGES, VRML, X3D) as binary
// glTF, made once by KiCad's own loaders in a thread of their own (model-worker.ts), and kept by the file's SHA-256.
// The files are KiCad's library's (models.ts ModelLibrary: fetched one at a time from kicad-packages3D at the commit in
// models.lock) or a project's own. A scene the renders made of the same file (SceneCache) saves the loading.
//
//   GET /api/models3d/<library>.3dshapes/<file>            KiCad's library's (anyone)
//   GET /api/models3d/3rd-party/3dmodels/<package>/<file>  one of a library in KiCad's catalog (catalog.ts; anyone)
//   GET /api/projects/<id>/models3d?path=<path>            a file of the project, or of its repository (who can read it)
//   GET /api/boards/<id>/models3d?footprint=<uuid>&name=<name>&v=<hash>   one embedded in a footprint or the board
//   POST /api/models3d?name=<name>                        a file in the request's body, kept nowhere (a user): one that
//                                                         a dialog has, or a library's footprint has embedded
// All answer model/gltf-binary, gzipped; with &file=1, the model's file itself, which Export 3D needs (its name in
// Content-Disposition: a library's STEP file stands for the VRML one a footprint names).
//
//   GET /api/models3d      KiCad's library's files: {version, models: {<library>: [<file>]}}

import { createHash } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { gzipSync } from "node:zlib";
import { modelPath, type ModelLibrary, type SceneCache } from "./models.ts";
import type { ModelJob, ModelReply } from "./model-worker.ts";
import { isModelFile } from "./projects.ts";

/** A model as it is sent: gzipped GLB, and the tag that names these bytes. */
export interface ModelGlb {
  gz: Buffer;
  tag: string;
}

/** A model's file as it is, and its name. */
export interface ModelFile {
  name: string;
  data: Uint8Array;
}

/** A model that can't be shown, for a reason that stays until its file changes. */
export class ModelError extends Error {}

interface Waiting {
  job: ModelJob;
  done(r: ModelReply): void;
}

export class ModelGlbs {
  /** One file longer than this is given up on. */
  static readonly TIMEOUT_MS = 120_000;
  /** The thread (its module takes some 200 MB) goes when nothing was asked of it for so long. */
  static readonly IDLE_MS = 5 * 60_000;
  /** How long "not in the library" is remembered: nobody can make this server ask again and again. */
  static readonly MISSING_MS = 60 * 60_000;
  /** Files asked of the library at a time (a board's first look asks for all of its models at once). */
  static readonly FETCHES = 6;

  private readonly opts: { coreDir: string; dir: string; library: ModelLibrary; scenes: SceneCache; workerUrl?: URL };
  private readonly making = new Map<string, Promise<ModelGlb>>();
  /** Files no loader reads, by their hash: why. */
  private readonly bad = new Map<string, string>();
  private readonly missing = new Map<string, number>();
  private readonly queue: Waiting[] = [];
  private fetching = 0;
  private readonly fetchQueue: (() => void)[] = [];
  private worker: Worker | null = null;
  private running: Waiting | null = null;
  private timer: NodeJS.Timeout | undefined;
  private nextId = 1;

  /** @a opts.dir: where the GLBs are kept, one folder a build of the models module (modelsBuildId). */
  constructor(opts: { coreDir: string; dir: string; library: ModelLibrary; scenes: SceneCache; workerUrl?: URL }) {
    this.opts = opts;
    mkdirSync(opts.dir, { recursive: true });
  }

  /** A library's model by its path ("Package_SO.3dshapes/SOIC-8.step"), or null when the library has none there. A
   *  name from before the library was STEP only (".wrl") finds the STEP file. Throws when the library can't be reached. */
  async library(path: string): Promise<ModelGlb | null> {
    const file = await this.libraryFile(path);
    return file && this.glb(file.name, file.data);
  }

  /** The file itself. With @a solid, a STEP file before the VRML one asked for: the exact shape, not a mesh of it. */
  async libraryFile(path: string, solid = false): Promise<ModelFile | null> {
    const p = modelPath(path);
    if (!p || !isModelFile(p)) return null;
    const until = this.missing.get(p);
    if (until && until > Date.now()) return null;
    const names = /\.wrl$/i.test(p) ? [p, p.replace(/\.wrl$/i, ".step")] : [p];
    for (const name of solid ? names.reverse() : names) {
      const data = await this.fetch(name);
      if (data) return { name, data };
    }
    if (this.missing.size > 20_000) this.missing.clear();
    this.missing.set(p, Date.now() + ModelGlbs.MISSING_MS);
    return null;
  }

  private names: Promise<{ gz: Buffer; tag: string }> | null = null;

  /** What the library has, as it is sent: gzipped JSON. Throws when the library can't be reached. */
  list() {
    this.names ??= this.opts.library.list().then(
      (paths) => {
        const models: Record<string, string[]> = {};
        for (const p of paths) {
          const [folder, name] = p.split("/");
          if (isModelFile(name)) (models[folder.replace(/\.3dshapes$/, "")] ??= []).push(name);
        }
        const text = JSON.stringify({ library: this.opts.library.name, models });
        return { gz: gzipSync(text, { level: 9 }), tag: createHash("sha256").update(text).digest("hex") };
      },
      (e: unknown) => {
        this.names = null;
        throw e;
      },
    );
    return this.names;
  }

  /** The GLB of a model file. Throws a ModelError when no loader reads it. */
  glb(name: string, data: Uint8Array): Promise<ModelGlb> {
    // (the extension picks the loader, so it is part of what makes the file what it is)
    const tag = createHash("sha256").update(data).digest("hex");
    let made = this.making.get(tag);
    if (!made) {
      made = this.make(tag, name, data).finally(() => this.making.delete(tag));
      this.making.set(tag, made);
    }
    return made;
  }

  async close() {
    clearTimeout(this.timer);
    const w = this.worker;
    this.worker = null;
    await w?.terminate();
  }

  private async make(tag: string, name: string, data: Uint8Array): Promise<ModelGlb> {
    const file = join(this.opts.dir, `${tag}.glb.gz`);
    const kept = await readFile(file).catch(() => null);
    if (kept) return { gz: kept, tag };
    const why = this.bad.get(tag);
    if (why) throw new ModelError(why);
    const sceneName = `${tag}.3dc`;
    const r = await new Promise<ModelReply>((done) => {
      this.queue.push({ job: { id: this.nextId++, name, data, scene: this.opts.scenes.get(sceneName) }, done });
      this.next();
    });
    if (!r.ok) {
      this.bad.set(tag, r.error);
      throw new ModelError(r.error);
    }
    if (r.scene) this.opts.scenes.put(sceneName, r.scene);
    const gz = gzipSync(r.glb, { level: 9 });
    const tmp = `${file}.${process.pid}.part`;
    writeFileSync(tmp, gz);
    renameSync(tmp, file);
    return { gz, tag };
  }

  private async fetch(name: string) {
    if (this.fetching >= ModelGlbs.FETCHES) await new Promise<void>((go) => this.fetchQueue.push(go));
    this.fetching++;
    try {
      return await this.opts.library.get(name);
    } finally {
      this.fetching--;
      this.fetchQueue.shift()?.();
    }
  }

  /** One file at a time, on the thread. */
  private next() {
    if (this.running) return;
    clearTimeout(this.timer);
    this.running = this.queue.shift() ?? null;
    if (!this.running) {
      this.timer = setTimeout(() => void this.close(), ModelGlbs.IDLE_MS).unref();
      return;
    }
    const waiting = this.running;
    this.timer = setTimeout(() => this.drop(this.worker, `took longer than ${ModelGlbs.TIMEOUT_MS / 1000} s`), ModelGlbs.TIMEOUT_MS).unref();
    this.thread().postMessage(waiting.job);
  }

  private thread(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(this.opts.workerUrl ?? new URL("./model-worker.ts", import.meta.url), { workerData: { coreDir: this.opts.coreDir } });
    w.unref();
    w.on("message", (r: ModelReply) => {
      if (this.running?.job.id !== r.id) return;
      this.answer(r);
    });
    w.on("error", (e) => this.drop(w, String(e.message ?? e)));
    w.on("exit", () => this.drop(w, "the model's loader stopped"));
    return (this.worker = w);
  }

  private answer(r: ModelReply) {
    const waiting = this.running;
    this.running = null;
    waiting?.done(r);
    this.next();
  }

  /** Thread @a w is gone, or goes: the file it had doesn't load, the next one gets a new thread. */
  private drop(w: Worker | null, error: string) {
    if (!w || this.worker !== w) return;
    this.worker = null;
    void w.terminate();
    if (this.running) this.answer({ id: this.running.job.id, ok: false, error });
  }
}
