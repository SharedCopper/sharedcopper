// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The core's .wasm for its Emscripten module, with the download's progress. The browser compiles the response itself as
// it arrives (instantiateStreaming, which also keeps the compiled code for the next visit); the bytes are counted on a
// clone of it.

import type { DownloadProgress } from "./protocol";

/** At most one report per this long (and one at the end). */
const REPORT_EVERY_MS = 100;

/** What an Emscripten module takes to be given its instance (its `instantiateWasm` option). */
interface WasmOptions {
  instantiateWasm(imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void): object;
}

/** Start fetching @a url: the options for the module, and a promise that only ever rejects, when the fetch or the
 *  compilation fails (the module itself never hears of it). */
export function fetchWasm(url: string, onProgress: (p: DownloadProgress) => void): { options: WasmOptions; failed: Promise<never> } {
  const response = (async () => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    void count(res.clone(), onProgress);
    return res;
  })();
  let fail: (e: unknown) => void;
  const failed = new Promise<never>((_, reject) => (fail = reject));
  // (Raced once the module has loaded: a failure before that is no unhandled one)
  failed.catch(() => {});
  response.catch((e) => fail(e));
  return {
    options: {
      instantiateWasm(imports, done) {
        WebAssembly.instantiateStreaming(response, imports).then(
          (r) => done(r.instance, r.module),
          (e) => fail(e),
        );
        return {};
      },
    },
    failed,
  };
}

/** A response's size as sent, and unpacked, in bytes (null: its headers don't say). */
export function sizes(headers: Headers): { sent: number | null; unpacked: number | null } {
  const sent = Number(headers.get("Content-Length")) || null;
  // (server/src/http.ts sendFile; the browser unpacks a compressed body before a page sees it)
  return { sent, unpacked: headers.has("Content-Encoding") ? Number(headers.get("X-Decoded-Length")) || null : sent };
}

/** Read @a res to its end, reporting how far it is. */
async function count(res: Response, onProgress: (p: DownloadProgress) => void) {
  const { sent, unpacked } = sizes(res.headers);
  const report = (bytes: number) =>
    onProgress(sent && unpacked ? { received: Math.round(Math.min(1, bytes / unpacked) * sent), total: sent } : { received: bytes, total: null });
  const reader = res.body!.getReader();
  let bytes = 0;
  let last = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      const now = performance.now();
      if (now - last < REPORT_EVERY_MS) continue;
      last = now;
      report(bytes);
    }
    report(bytes);
  } catch {
    // (The download broke off: compiling the response it was cloned from fails too, and says why)
  }
}
