// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The web app's core Worker (app/src/core.worker.ts) hosted in Node: the same request handlers and
// the same wasm core a browser runs, behind the app's CoreClient, so Node tools reuse the app's
// collaboration code (app/src/collab/session.ts) as is. The worker module runs in this process
// with a stand-in for its global scope; messages cross asynchronously, as they do to a Worker.
//
// Node 22.15+ (type stripping and module.registerHooks).

import { registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { CoreClient, type CorePort } from "../../app/src/client.ts";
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
    await import("../../app/src/core.worker.ts");
    return new CoreClient(port);
  })();
  return hosted;
}

/** The core's module URL in a directory holding kicad-web-core.mjs/.wasm (a build, or the server's /core). */
export const coreModuleUrl = (coreDir: string) => pathToFileURL(join(coreDir, "kicad-web-core.mjs")).href;
