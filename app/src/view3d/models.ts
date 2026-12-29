// SPDX-License-Identifier: AGPL-3.0-or-later
// The 3D view's models: from the name a footprint gives one to the server's copy of it (server/src/model-glb.ts), each
// file fetched and read once.

import type { Mesh } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

/** Where a model is fetched from, or why it can't be. */
export type ModelSource = { url: string; library: boolean } | { problem: string };

/** The variables KiCad's library models are named with (server/src/models.ts LIBRARY_MODEL_VARS). */
const LIBRARY_VAR = /^(?:KICAD\d+_3DMODEL_DIR|KISYS3DMOD)$/;
const NAMED = /^\$[{(]([^})]+)[})][/\\]*(.*)$/;

/** "a/./b/../c" as "a/c", or null when it leaves the folder it starts in. */
function within(path: string): string | null {
  const out: string[] = [];
  for (const s of path.split(/[/\\]+/)) {
    if (s === "" || s === ".") continue;
    if (s !== "..") out.push(s);
    else if (out.pop() === undefined) return null;
  }
  return out.join("/");
}

/** Where the model a footprint names @a file is: KiCad's library, or project @a project's files (null: no project). */
export function modelSource(file: string, project: string | null): ModelSource {
  const library = (path: string): ModelSource => ({ url: `/api/models3d/${path.split("/").map(encodeURIComponent).join("/")}`, library: true });
  const own = (path: string | null): ModelSource => {
    if (path === null) return { problem: "It is outside the project's folder" };
    if (!project) return { problem: "This board isn't in a project, so its own model files aren't here" };
    return { url: `/api/projects/${encodeURIComponent(project)}/models3d?path=${encodeURIComponent(path)}`, library: false };
  };
  if (file.startsWith("kicad-embed://")) return { problem: "Models embedded in the board aren't shown yet" };
  const named = NAMED.exec(file);
  if (named) {
    const path = within(named[2]);
    if (named[1] === "KIPRJMOD") return own(path);
    if (!LIBRARY_VAR.test(named[1])) return { problem: `The path variable ${named[1]} isn't set here` };
    if (path === null || path.split("/").length !== 2) return { problem: "KiCad's 3D model library has no such model" };
    return library(path);
  }
  if (/^(?:[A-Za-z]:|[/\\]|~)/.test(file)) return { problem: "It is a file on someone's computer" };
  const path = within(file);
  // (as KiCad's older boards name them: a path in the library, with nothing before it)
  if (path && /^[^/]+\.3dshapes\/[^/]+$/.test(path)) return library(path);
  return own(path);
}

/** A model that isn't there, or can't be read: @a retry when that may pass. */
export class ModelProblem extends Error {
  constructor(
    message: string,
    readonly retry = false,
  ) {
    super(message);
  }
}

/** Files fetched at a time: the first look at a board asks for all its models at once. */
const AT_ONCE = 8;
/** How long after the library couldn't be reached a model is asked for again (pane.ts does). */
export const RETRY_MS = 60_000;

/** Loads models, each file once for as long as the page is open. */
export class Models {
  private readonly loader = new GLTFLoader();
  private readonly files = new Map<string, { meshes: Promise<Mesh[]> }>();
  private busy = 0;
  private readonly waiting: (() => void)[] = [];

  /** @a project: the project the board is in, whose files its own models are. */
  constructor(private readonly project: () => string | null) {}

  /** The meshes of the model a footprint names @a file, in the model's millimeters. Rejects with a ModelProblem. */
  get(file: string): Promise<Mesh[]> {
    const source = modelSource(file, this.project());
    if ("problem" in source) return Promise.reject(new ModelProblem(source.problem));
    const kept = this.files.get(source.url);
    if (kept) return kept.meshes;
    const entry = { meshes: this.load(source.url, source.library) };
    this.files.set(source.url, entry);
    entry.meshes.catch((e: unknown) => {
      if (e instanceof ModelProblem && !e.retry) return;
      if (this.files.get(source.url) === entry) this.files.delete(source.url);
    });
    return entry.meshes;
  }

  /** The project's files changed: its own models are asked for again. */
  forget() {
    for (const url of this.files.keys()) if (url.startsWith("/api/projects/")) this.files.delete(url);
  }

  private async load(url: string, library: boolean): Promise<Mesh[]> {
    if (this.busy >= AT_ONCE) await new Promise<void>((go) => this.waiting.push(go));
    this.busy++;
    let data: ArrayBuffer;
    try {
      const res = await fetch(url).catch(() => {
        throw new ModelProblem("The server can't be reached", true);
      });
      if (!res.ok) {
        const said = ((await res.json().catch(() => ({}))) as { error?: string }).error;
        if (res.status === 404) throw new ModelProblem(library ? "KiCad's 3D model library has no such model" : "The project has no such file");
        throw new ModelProblem(said ?? `The server answered ${res.status}`, res.status !== 422);
      }
      data = await res.arrayBuffer();
    } finally {
      this.busy--;
      this.waiting.shift()?.();
    }
    const { scene } = await this.loader.parseAsync(data, "").catch((e: unknown) => {
      throw new ModelProblem(`It couldn't be read: ${(e as Error).message}`);
    });
    scene.updateMatrixWorld(true);
    const meshes: Mesh[] = [];
    scene.traverse((o) => {
      if ((o as Mesh).isMesh) meshes.push(o as Mesh);
    });
    if (!meshes.length) throw new ModelProblem("There is nothing in the file");
    return meshes;
  }
}
