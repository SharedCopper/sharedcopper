// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Export 3D's worker: the core with OpenCASCADE (/core/kicad-web-core-mcad.mjs), which nothing else in a page loads. It
// keeps the core and the models it fetched for the next file, until the dialog closes (dialog.ts ends it).

import { withSpokenErrors } from "../core-errors";
import { fetchFontIndex, fontFetcher, installFontIndex } from "../fonts";
import type { DownloadProgress } from "../protocol";
import { CORE_MB, moduleMemory } from "../module-memory";
import { fetchModelFile, type FetchedModel } from "../view3d/model-file";
import { fetchWasm } from "../wasm-fetch";
import { export3d, prepareCore, type Core3D, type Export3DJob, type Export3DProgress, type Exported3D } from "./make";

export interface Export3DRequest {
  /** The app's base URL (the core is under core/, the pinned fonts under fonts/). */
  base: string;
  job: Export3DJob;
}

export type Export3DMessage = { progress: Export3DProgress | ({ stage: "loading" } & Partial<DownloadProgress>) } | { done: Exported3D } | { error: string };

const post = (m: Export3DMessage, transfer: Transferable[] = []) => self.postMessage(m, { transfer });

let core: Promise<Core3D> | null = null;

async function load(base: string): Promise<Core3D> {
  post({ progress: { stage: "loading" } });
  const url = (file: string) => new URL(file, base).href;
  const fonts = url("fonts/");
  const wasm = fetchWasm(url("core/kicad-web-core-mcad.wasm"), (p) => post({ progress: { stage: "loading", ...p } }));
  const [mod, index] = await Promise.all([
    import(/* @vite-ignore */ url("core/kicad-web-core-mcad.mjs")) as Promise<{ default: (arg?: object) => Promise<Core3D> }>,
    fetchFontIndex(fonts),
  ]);
  const said = (text: string) => console.debug(`[export 3D] ${text}`);
  const c = await Promise.race([mod.default({ ...fontFetcher(fonts), ...moduleMemory(CORE_MB), ...wasm.options, print: said, printErr: said }), wasm.failed]);
  prepareCore(withSpokenErrors(c), Math.min(8, navigator.hardwareConcurrency || 4), Date.now());
  installFontIndex(c, index);
  c.init("{}");
  return c;
}

const models = new Map<string, Promise<FetchedModel>>();

/** The model file at @a url (the server's own: ?file=1), fetched once; what went wrong is asked again next time. */
function fetchModel(url: string): Promise<FetchedModel> {
  let kept = models.get(url);
  if (!kept) {
    kept = fetchModelFile(url).then((r) => {
      if ("problem" in r) models.delete(url);
      return r;
    });
    models.set(url, kept);
  }
  return kept;
}

self.onmessage = async (e: MessageEvent<Export3DRequest>) => {
  const { base, job } = e.data;
  try {
    const c = await (core ??= load(base));
    const done = await export3d(c, job, fetchModel, (progress) => post({ progress }));
    post({ done }, [done.data.buffer]);
  } catch (err) {
    post({ error: String((err as Error)?.message ?? err) });
  }
};
