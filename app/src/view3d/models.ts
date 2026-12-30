// SPDX-License-Identifier: AGPL-3.0-or-later
// The 3D view's models: from the name a footprint gives one to the server's copy of it (server/src/model-glb.ts), each
// file fetched and read once.

import type { Mesh } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { embeddedName, modelSource, type Embedded, type ModelPlace } from "./model-source";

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

/** A file embedded in a footprint, as the page has it: @a key names what it holds. */
export interface HeldFile {
  key: string;
  data(): Promise<Blob>;
}

/** Loads models, each file once for as long as the page is open. */
export class Models {
  private readonly loader = new GLTFLoader();
  /** By URL; an embedded one by its content. */
  private readonly files = new Map<string, { meshes: Promise<Mesh[]> }>();
  private busy = 0;
  private readonly waiting: (() => void)[] = [];

  /** @a held: the page's own copy of the file embedded under a name, which goes before the server's. */
  constructor(
    private readonly place: () => ModelPlace,
    private readonly held: (name: string) => HeldFile | null = () => null,
  ) {}

  /** The meshes of the model a footprint names @a file, in the model's millimeters. Rejects with a ModelProblem. */
  get(file: string, embedded?: Embedded): Promise<Mesh[]> {
    const name = embeddedName(file);
    const held = name === null ? null : this.held(name);
    const source = held ? { url: `/api/models3d?name=${encodeURIComponent(name!)}`, library: false } : modelSource(file, this.place(), embedded);
    if ("problem" in source) return Promise.reject(new ModelProblem(source.problem));
    const key = held ? `held ${held.key} ${file}` : embedded ? `${embedded.hash} ${file}` : source.url;
    const kept = this.files.get(key);
    if (kept) return kept.meshes;
    const entry = { meshes: this.load(source.url, source.library, held) };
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

  private async load(url: string, library: boolean, held: HeldFile | null): Promise<Mesh[]> {
    if (this.busy >= AT_ONCE) await new Promise<void>((go) => this.waiting.push(go));
    this.busy++;
    let data: ArrayBuffer;
    try {
      const body = await held?.data();
      const res = await fetch(url, body ? { method: "POST", body } : {}).catch(() => {
        throw new ModelProblem("The server can't be reached; it will be tried again in a minute", true);
      });
      if (!res.ok) {
        const said = ((await res.json().catch(() => ({}))) as { error?: string }).error;
        if (res.status === 404) throw new ModelProblem(library ? `This model isn't in KiCad's ${url.startsWith("/api/models3d/3rd-party/") ? "catalog" : "3D model library"}` : url.startsWith("/api/projects/") ? "The file isn't in the project. Add it with Update Files… in the project's ⋯ menu" : "The board doesn't have this embedded file anymore");
        throw new ModelProblem(said ?? `It couldn't be loaded (HTTP ${res.status}); it will be tried again in a minute`, ![401, 413, 422].includes(res.status));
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
