// SPDX-License-Identifier: AGPL-3.0-or-later
//
// pcbnew's Import Graphics, the file half, in this browser: the importer module (/core/kicad-web-import.mjs) reads
// the DXF, SVG, or image file the person chose with KiCad's plugins (core-harness/src/import_graphics.h). The file never
// leaves the page, as it never leaves the desktop: pcbnew keeps only the items it makes. One worker per open
// Import Graphics dialog (app/src/collab/import-dialog.ts), which ends it when the dialog closes.

import { startImporter, type GraphicsPreview, type ImporterModule } from "./convert-formats";
import { withSpokenErrors } from "./core-errors";
import { fetchFontIndex, fontFetcher } from "./fonts";
import { moduleMemory, SMALL_MB } from "./module-memory";

export type GraphicsRequest =
  | { id: number; op: "info" | "import"; name: string; data: Uint8Array; settings: string; base: string }
  | { id: number; op: "preview"; settings: string; base: string };

export type GraphicsMessage = { id: number; reply: string } | { id: number; preview: GraphicsPreview } | { id: number; error: string };

let importer: Promise<ImporterModule> | null = null;

/** The module, loaded and started on the first request. */
function load(base: string) {
  importer ??= (async () => {
    const url = new URL("core/kicad-web-import.mjs", base).href;
    const fontsUrl = new URL("fonts/", base);
    const [mod, index] = await Promise.all([
      import(/* @vite-ignore */ url) as Promise<{ default: (arg?: object) => Promise<ImporterModule> }>,
      fetchFontIndex(fontsUrl),
    ]);
    const m = await mod.default({
      ...fontFetcher(fontsUrl),
      ...moduleMemory(SMALL_MB),
      print: () => {},
      printErr: (t: string) => console.debug(`[importer] ${t}`),
    });
    startImporter(withSpokenErrors(m), { index }, Math.min(8, navigator.hardwareConcurrency || 4));
    return m;
  })();
  return importer;
}

self.onmessage = async (e: MessageEvent<GraphicsRequest>) => {
  const q = e.data;
  const { id, settings } = q;
  try {
    const m = await load(q.base);
    if (q.op === "preview") {
      const preview = m.graphicsPreview(settings);
      self.postMessage({ id, preview } satisfies GraphicsMessage, { transfer: [preview.level.buffer] });
      return;
    }
    const reply = q.op === "info" ? m.graphicsInfo(q.name, q.data, settings) : m.importGraphics(q.name, q.data, settings);
    self.postMessage({ id, reply } satisfies GraphicsMessage);
  } catch (err) {
    self.postMessage({ id, error: String((err as Error)?.message ?? err) } satisfies GraphicsMessage);
  }
};
