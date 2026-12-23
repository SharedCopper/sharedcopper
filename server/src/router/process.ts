// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A router's process, one per run: its output read line by line for progress, stopped when the run is
// cancelled (SIGTERM, then SIGKILL).

import { spawn } from "node:child_process";
import type { Readable } from "node:stream";
import { AutorouteCancelled, type AutorouteProgress } from "./router.ts";

export interface RouterExit {
  code: number | null;
  /** The last lines it wrote (stdout and stderr), for an error's text. */
  tail: string[];
  /** The last progress it reported. */
  last: AutorouteProgress | null;
}

/** Run @a command to its end; @a parse reads the progress in a line of its output, if any. Rejects with
 *  AutorouteCancelled once the process is gone after @a signal aborted it. */
export function runRouter(
  command: string,
  args: string[],
  cwd: string,
  parse: (line: string) => AutorouteProgress | null,
  onProgress: (p: AutorouteProgress) => void,
  signal: AbortSignal,
): Promise<RouterExit> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    const tail: string[] = [];
    let last: AutorouteProgress | null = null;
    const onLine = (line: string) => {
      if (!line.trim()) return;
      tail.push(line);
      if (tail.length > 40) tail.shift();
      const p = parse(line);
      if (p) onProgress((last = p));
    };
    const read = (stream: Readable) => {
      let partial = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => {
        const lines = (partial + chunk).split(/\r?\n/);
        partial = lines.pop() ?? "";
        lines.forEach(onLine);
      });
      stream.on("end", () => onLine(partial));
    };
    read(child.stdout);
    read(child.stderr);
    let killTimer: NodeJS.Timeout | null = null;
    const abort = () => {
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 5000);
    };
    signal.addEventListener("abort", abort, { once: true });
    // (Aborted while the run's files were being written: the event has been and gone)
    if (signal.aborted) abort();
    child.on("error", (e) => {
      signal.removeEventListener("abort", abort);
      if (killTimer) clearTimeout(killTimer);
      reject(new Error(`cannot start ${command}: ${e.message}`));
    });
    child.on("close", (code) => {
      signal.removeEventListener("abort", abort);
      if (killTimer) clearTimeout(killTimer);
      if (signal.aborted) reject(new AutorouteCancelled());
      else resolve({ code, tail, last });
    });
  });
}
