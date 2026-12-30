// SPDX-License-Identifier: AGPL-3.0-or-later
//
// "In this browser": another tool's design converted on this computer with KiCad's importers, in
// the importer module (/core/kicad-web-import.mjs), which nothing else loads. One conversion per
// worker: the page ends it afterwards (convert.ts).

import { convertWith, type ImporterModule, type ImportReply, type SourceFile } from "./convert-formats";
import { withSpokenErrors } from "./core-errors";
import { fetchFontIndex, fontFetcher } from "./fonts";
import { moduleMemory, SMALL_MB } from "./module-memory";

export interface ConvertRequest {
  files: SourceFile[];
  /** Which of several designs (ImportReply.choices). */
  choice?: string;
  /** The app's base URL (the module is under core/, the pinned fonts under fonts/: fonts.ts). */
  base: string;
}

export type ConvertMessage =
  | { progress: "loading" }
  | { progress: "converting" }
  | { reply: ImportReply }
  | { error: string };

const post = (m: ConvertMessage) => self.postMessage(m);

self.onmessage = async (e: MessageEvent<ConvertRequest>) => {
  const { files, choice, base } = e.data;
  try {
    post({ progress: "loading" });
    const url = new URL("core/kicad-web-import.mjs", base).href;
    const fontsUrl = new URL("fonts/", base);
    const [mod, index] = await Promise.all([
      import(/* @vite-ignore */ url) as Promise<{ default: (arg?: object) => Promise<ImporterModule> }>,
      fetchFontIndex(fontsUrl),
    ]);
    const importer = await mod.default({
      ...fontFetcher(fontsUrl),
      ...moduleMemory(SMALL_MB),
      print: () => {},
      printErr: (t: string) => console.debug(`[importer] ${t}`),
    });
    post({ progress: "converting" });
    post({ reply: convertWith(withSpokenErrors(importer), { files, choice, fonts: { index }, threads: Math.min(8, navigator.hardwareConcurrency || 4) }) });
  } catch (err) {
    post({ error: String((err as Error)?.message ?? err) });
  }
};
