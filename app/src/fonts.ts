// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The pinned fonts in a worker's core (the page's and the list page's importer): the index up front
// (fonts/index.tsv: the server's own core's fontIndex()), a font's file only when a text first uses it.
// web/font/fontconfig_web.cpp picks faces from the index and asks for a file through the module's
// sharedCopperFetchFont, synchronously, in the middle of laying out a text.

interface FontHost {
  FS: { mkdirTree(path: string): void; writeFile(path: string, data: string | Uint8Array): void };
  setEnv(name: string, value: string): void;
}

/** fonts/index.tsv under @a fontsUrl. */
export async function fetchFontIndex(fontsUrl: string | URL): Promise<string> {
  const res = await fetch(new URL("index.tsv", fontsUrl));
  if (!res.ok) throw new Error(`the font index could not be loaded (HTTP ${res.status})`);
  return res.text();
}

/** Give the core the index, before init(). The number of faces in it. */
export function installFontIndex(core: FontHost, index: string): number {
  core.FS.mkdirTree("/fonts");
  core.FS.writeFile("/fonts/index.tsv", index);
  core.setEnv("KICAD_WEB_FONT_INDEX", "/fonts/index.tsv");
  return index.split("\n").filter(Boolean).length;
}

/** A synchronous GET of @a url: the body on a 200; otherwise null with the status (0: no response) or the error. */
export type SyncGet = (url: URL) => { status: number; body: Uint8Array | null; error?: string };

/** A browser worker's: XMLHttpRequest may block there. */
const xhrGet: SyncGet = (url) => {
  const xhr = new XMLHttpRequest();
  xhr.open("GET", url, false);
  xhr.responseType = "arraybuffer";
  try {
    xhr.send();
  } catch (e) {
    return { status: 0, body: null, error: String(e) };
  }
  return { status: xhr.status, body: xhr.status === 200 ? new Uint8Array(xhr.response as ArrayBuffer) : null };
};

let syncGet: SyncGet = xhrGet;

/** How fonts are fetched where there's no XMLHttpRequest (Node: scripts/exchange/node-core.ts), before the core's init. */
export function setFontSyncGet(get: SyncGet) {
  syncGet = get;
}

/** The module option that lets the core fetch the files under @a fontsUrl. A worker may block on a
 *  synchronous request; the HTTP cache keeps the files between visits. */
export function fontFetcher(fontsUrl: string | URL) {
  return {
    sharedCopperFetchFont(name: string): Uint8Array | null {
      const r = syncGet(new URL(name, fontsUrl));
      if (r.body) return r.body;
      console.error(`the font ${name} could not be loaded${r.error ? `: ${r.error}` : ` (HTTP ${r.status})`}`);
      return null;
    },
  };
}
