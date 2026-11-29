// SPDX-License-Identifier: AGPL-3.0-or-later
//
// "In this browser": another tool's board converted on this computer with KiCad's importers, in
// the importer module (/core/kicad-web-import.mjs), which nothing else loads. One file per worker:
// the list page ends it afterwards.

import { convertWith, type ImporterModule, type ImportReply } from "./convert-formats";

export interface ConvertRequest {
  name: string;
  data: Uint8Array;
  /** The app's base URL (the module is under core/, the pinned fonts under fonts/). */
  base: string;
}

export type ConvertMessage =
  | { progress: "loading" }
  | { progress: "converting" }
  | { reply: ImportReply }
  | { error: string };

const post = (m: ConvertMessage) => self.postMessage(m);

async function fonts(base: string) {
  const dir = new URL("fonts/", base);
  const res = await fetch(new URL("manifest.json", dir));
  if (!res.ok) throw new Error(`the fonts could not be loaded (HTTP ${res.status})`);
  const names = (await res.json()) as string[];
  return Promise.all(
    names.map(async (name) => {
      const r = await fetch(new URL(name, dir));
      if (!r.ok) throw new Error(`the font ${name} could not be loaded (HTTP ${r.status})`);
      return { name, data: new Uint8Array(await r.arrayBuffer()) };
    }),
  );
}

self.onmessage = async (e: MessageEvent<ConvertRequest>) => {
  const { name, data, base } = e.data;
  try {
    post({ progress: "loading" });
    const url = new URL("core/kicad-web-import.mjs", base).href;
    const [mod, set] = await Promise.all([
      import(/* @vite-ignore */ url) as Promise<{ default: (arg?: object) => Promise<ImporterModule> }>,
      fonts(base),
    ]);
    const importer = await mod.default({ print: () => {}, printErr: (t: string) => console.debug(`[importer] ${t}`) });
    post({ progress: "converting" });
    post({ reply: convertWith(importer, { name, data, fonts: set, threads: Math.min(8, navigator.hardwareConcurrency || 4) }) });
  } catch (err) {
    post({ error: String((err as Error)?.message ?? err) });
  }
};
