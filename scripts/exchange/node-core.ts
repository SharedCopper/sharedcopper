// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The web app's core Worker (app/src/core.worker.ts) hosted in Node: the same request handlers and
// the same wasm core a browser runs, behind the app's CoreClient, so Node tools reuse the app's
// collaboration code (app/src/collab/session.ts) as is. The worker module runs in this process
// with a stand-in for its global scope; messages cross asynchronously, as they do to a Worker.
//
// The core fetches a font's file synchronously, in the middle of laying out a text (app/src/fonts.ts). A
// browser worker blocks on XMLHttpRequest; Node has none, so a helper thread fetches while this one
// waits on Atomics.wait (nodeSyncGet).
//
// Node 22.15+ (type stripping and module.registerHooks).

import { registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { MessageChannel, receiveMessageOnPort, Worker } from "node:worker_threads";
import { CoreClient, type CorePort } from "../../app/src/client.ts";
import { setFontSyncGet, type SyncGet } from "../../app/src/fonts.ts";
import type { Envelope } from "../../app/src/protocol.ts";

// The app imports its modules without extensions (Vite resolves them); Node needs the ".ts"
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (e) {
      if (specifier.startsWith(".") && !/\.[cm]?[jt]s$/.test(specifier)) return nextResolve(`${specifier}.ts`, context);
      throw e;
    }
  },
});

// The helper thread: each request's answer goes to its own port, then it wakes the waiting thread
const FETCHER = `
const { parentPort } = require("node:worker_threads");
const { readFile } = require("node:fs/promises");
const { fileURLToPath } = require("node:url");
parentPort.on("message", async ({ url, port, signal }) => {
  let reply;
  try {
    if (url.startsWith("file:")) reply = { status: 200, body: new Uint8Array(await readFile(fileURLToPath(url))) };
    else {
      const res = await fetch(url);
      reply = { status: res.status, body: res.ok ? new Uint8Array(await res.arrayBuffer()) : null };
    }
  } catch (e) {
    reply = { status: 0, body: null, error: String(e && e.cause ? e.cause : e) };
  }
  port.postMessage(reply);
  port.close();
  Atomics.store(signal, 0, 1);
  Atomics.notify(signal, 0);
});
`;

/** A GET that blocks this thread until the answer is in (http(s): and file: URLs); after @a timeoutMs, an error. */
export function nodeSyncGet(timeoutMs = 120_000): SyncGet {
  let worker: Worker | null = null;
  return (url) => {
    if (!worker) {
      worker = new Worker(FETCHER, { eval: true });
      // (It mustn't keep the process alive once the script is done)
      worker.unref();
    }
    const signal = new Int32Array(new SharedArrayBuffer(4));
    const { port1, port2 } = new MessageChannel();
    worker.postMessage({ url: url.href, port: port2, signal }, [port2]);
    const waited = Atomics.wait(signal, 0, 0, timeoutMs);
    const reply = receiveMessageOnPort(port1)?.message as ReturnType<SyncGet> | undefined;
    port1.close();
    if (reply) return reply;
    return { status: 0, body: null, error: waited === "timed-out" ? `no answer in ${timeoutMs / 1000} s` : "no answer" };
  };
}

let hosted: Promise<CoreClient> | null = null;

/** A CoreClient whose core runs in this process. One per process (the worker module keeps state). */
export function nodeCoreClient(): Promise<CoreClient> {
  hosted ??= (async () => {
    const port: CorePort = { postMessage: () => {}, onmessage: null, onerror: null };
    const scope = {
      crossOriginIsolated: true,
      onmessage: null as ((event: MessageEvent<Envelope>) => unknown) | null,
      postMessage(message: Envelope) {
        setImmediate(() => port.onmessage?.({ data: message } as MessageEvent<Envelope>));
      },
    };
    port.postMessage = (message: Envelope) => {
      setImmediate(() => {
        if (!scope.onmessage) throw new Error("the core worker module is not listening");
        void scope.onmessage({ data: message } as MessageEvent<Envelope>);
      });
    };
    (globalThis as { self?: unknown }).self = scope;
    setFontSyncGet(nodeSyncGet());
    await import("../../app/src/core.worker.ts");
    return new CoreClient(port);
  })();
  return hosted;
}

/** The core's module URL in a directory holding kicad-web-core.mjs/.wasm (a build, or the server's /core). */
export const coreModuleUrl = (coreDir: string) => pathToFileURL(join(coreDir, "kicad-web-core.mjs")).href;
