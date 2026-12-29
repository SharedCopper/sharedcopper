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

/** A file embedded in a footprint or its board: what it holds, as a hash, and a footprint that uses it. */
export interface Embedded {
  hash: string;
  footprint: string;
}

/** Where models are looked for: the project whose files a board's own models are, and the board (null: there is none). */
export interface ModelPlace {
  project: string | null;
  board: string | null;
}

const EMBED = "kicad-embed://";

/** Where the model a footprint names @a file is: KiCad's library, the project's files, or in the board itself. */
export function modelSource(file: string, { project, board }: ModelPlace, embedded?: Embedded): ModelSource {
  const library = (path: string): ModelSource => ({ url: `/api/models3d/${path.split("/").map(encodeURIComponent).join("/")}`, library: true });
  const own = (path: string | null): ModelSource => {
    if (path === null) return { problem: "It is outside the project's folder" };
    if (!project) return { problem: "This board isn't in a project, so its own model files aren't here" };
    return { url: `/api/projects/${encodeURIComponent(project)}/models3d?path=${encodeURIComponent(path)}`, library: false };
  };
  if (file.startsWith(EMBED)) {
    if (!embedded || !board) return { problem: "Neither the footprint nor the board has a file of this name embedded" };
    const query = new URLSearchParams({ footprint: embedded.footprint, name: file.slice(EMBED.length), v: embedded.hash });
    return { url: `/api/boards/${encodeURIComponent(board)}/models3d?${query}`, library: false };
  }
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
  /** By URL; an embedded one by its content. */
  private readonly files = new Map<string, { meshes: Promise<Mesh[]> }>();
  private busy = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly place: () => ModelPlace) {}

  /** The meshes of the model a footprint names @a file, in the model's millimeters. Rejects with a ModelProblem. */
  get(file: string, embedded?: Embedded): Promise<Mesh[]> {
    const source = modelSource(file, this.place(), embedded);
    if ("problem" in source) return Promise.reject(new ModelProblem(source.problem));
    const key = embedded ? `${embedded.hash} ${file}` : source.url;
    const kept = this.files.get(key);
    if (kept) return kept.meshes;
    const entry = { meshes: this.load(source.url, source.library) };
    this.files.set(key, entry);
    entry.meshes.catch((e: unknown) => {
      if (e instanceof ModelProblem && !e.retry) return;
      if (this.files.get(key) === entry) this.files.delete(key);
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
        throw new ModelProblem("The server can't be reached; it will be tried again in a minute", true);
      });
      if (!res.ok) {
        const said = ((await res.json().catch(() => ({}))) as { error?: string }).error;
        if (res.status === 404) throw new ModelProblem(library ? "KiCad's 3D model library has no such model" : url.startsWith("/api/projects/") ? "The project has no such file: add it with Update Files…" : "The board doesn't have this embedded file anymore");
        throw new ModelProblem(said ?? `It couldn't be loaded (HTTP ${res.status}); it will be tried again in a minute`, res.status !== 422);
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
    if (!meshes.length) throw new ModelProblem("The file has no 3D shapes in it");
    return meshes;
  }
}
