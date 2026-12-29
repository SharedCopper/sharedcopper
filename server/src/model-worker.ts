// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The thread that turns 3D model files into what the browser's 3D view draws (model-glb.ts): KiCad's loaders and OCCT
// (kicad-web-models, core-harness/src/models_embind.cpp), and nothing else. Apart from the job worker, so a board's
// first look in 3D, with dozens of models to convert, doesn't hold up anyone's DRC, and a file that breaks a loader
// takes only this thread with it.

import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import { coreModuleArgs } from "./core-log.ts";

export interface ModelJob {
  id: number;
  /** The file's name: its extension says what it is. */
  name: string;
  data: Uint8Array;
  /** Its scene, where one was made before. */
  scene: Uint8Array | null;
}
export type ModelReply = { id: number; ok: true; glb: Uint8Array; scene: Uint8Array | null } | { id: number; ok: false; error: string };

interface KiCadModels {
  FS: { mkdirTree(path: string): void; writeFile(path: string, data: Uint8Array): void; readFile(path: string): Uint8Array; unlink(path: string): void };
  /** JSON {ok, scene (the file name written in outDir), error?}. */
  convert(modelPath: string, outDir: string): string;
  sceneGlb(scenePath: string): Uint8Array;
}

const loading = (async () => {
  const mod = (await import(pathToFileURL(join((workerData as { coreDir: string }).coreDir, "kicad-web-models.mjs")).href)) as {
    default: (arg?: object) => Promise<KiCadModels>;
  };
  const m = await mod.default(coreModuleArgs("kicad-web-models"));
  m.FS.mkdirTree("/in");
  m.FS.mkdirTree("/out");
  return m;
})();

function convert(m: KiCadModels, job: ModelJob) {
  let made: Uint8Array | null = null;
  let scene = "/out/scene.3dc";
  if (job.scene) m.FS.writeFile(scene, job.scene);
  else {
    const src = `/in/${posix.basename(job.name)}`;
    m.FS.writeFile(src, job.data);
    try {
      const r = JSON.parse(m.convert(src, "/out")) as { ok: boolean; scene?: string; error?: string };
      if (!r.ok || !r.scene) throw new Error(r.error ?? "couldn't be read");
      scene = `/out/${r.scene}`;
      made = m.FS.readFile(scene);
    } finally {
      m.FS.unlink(src);
    }
  }
  try {
    return { glb: m.sceneGlb(scene), scene: made };
  } finally {
    m.FS.unlink(scene);
  }
}

parentPort!.on("message", async (job: ModelJob) => {
  const post = (r: ModelReply) => parentPort!.postMessage(r);
  try {
    post({ id: job.id, ok: true, ...convert(await loading, job) });
  } catch (e) {
    post({ id: job.id, ok: false, error: (e as Error)?.message ?? String(e) });
    // (a wasm trap or abort leaves the module unusable: the next job gets a new thread)
    if (e instanceof (globalThis as unknown as { WebAssembly: { RuntimeError: new () => Error } }).WebAssembly.RuntimeError) process.exit(1);
  }
});
