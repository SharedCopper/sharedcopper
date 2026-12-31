// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A stand-in job worker for jobs-test.ts: answers as job-worker.ts does (jobFailure for a throw), with the job's
// stem saying what to do: "ok" answers its thread id, "abort" throws the RuntimeError an Emscripten abort throws,
// "fail" a plain error, "exit" ends the thread. Each answer says the job ran 5 ms (job-worker.ts's `ms`).
// Autoroute's board side answers with 60 nets (stem "empty": none) and, after, the open connections the session is.

import { parentPort, threadId } from "node:worker_threads";
import { jobFailure } from "../src/jobs.ts";

declare const WebAssembly: { RuntimeError: new (message?: string) => Error };

parentPort!.on("message", (msg: { id: number; kind: string; stem: string; ses?: string }) => {
  try {
    if (msg.kind === "warm") return;
    if (msg.stem === "abort") throw new WebAssembly.RuntimeError("Aborted(test)");
    if (msg.stem === "fail") throw new Error("KiCad refused");
    if (msg.stem === "exit") process.exit(3);
    const result =
      msg.kind === "autorouteExport" ? { nets: msg.stem === "empty" ? 0 : 60, rules: {} } : msg.kind === "autorouteImport" ? { unconnected: Number(msg.ses) || 0 } : { threadId };
    parentPort!.postMessage({ id: msg.id, ok: true, result, ms: 5 });
  } catch (e) {
    parentPort!.postMessage({ ...jobFailure(msg.id, e), ms: 5 });
  }
});
