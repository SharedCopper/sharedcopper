// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A router's process, one per run: its output read line by line for progress, stopped when the run is
// cancelled (SIGTERM, then SIGKILL).

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import type { Readable } from "node:stream";
import { AutorouteCancelled, type AutorouteProgress, type RouterUsage } from "./router.ts";

export interface RouterExit {
  code: number | null;
  /** The last lines it wrote (stdout and stderr), for an error's text. */
  tail: string[];
  /** The last progress it reported. */
  last: AutorouteProgress | null;
}

const MEMORY_EVERY_MS = 500;

/** The peak resident memory of process @a pid so far, in bytes; null if the system does not say (it is gone, or this
 *  is not Linux). */
async function peakMemory(pid: number): Promise<number | null> {
  const status = await readFile(`/proc/${pid}/status`, "utf8").catch(() => "");
  const kib = /^VmHWM:\s*(\d+) kB$/m.exec(status)?.[1];
  return kib === undefined ? null : Number(kib) * 1024;
}

/** Run @a command to its end; @a parse reads the progress in a line of its output, if any. Rejects with
 *  AutorouteCancelled once the process is gone after @a signal aborted it. @a onExit is told what it took, however
 *  it ended (not if it never started). */
export function runRouter(
  command: string,
  args: string[],
  cwd: string,
  parse: (line: string) => AutorouteProgress | null,
  onProgress: (p: AutorouteProgress) => void,
  signal: AbortSignal,
  onExit?: (usage: RouterUsage) => void,
): Promise<RouterExit> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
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
    let peakBytes: number | null = null;
    const { pid } = child;
    const memoryTimer = setInterval(() => {
      if (pid !== undefined) void peakMemory(pid).then((b) => void (peakBytes = b ?? peakBytes));
    }, MEMORY_EVERY_MS);
    let killTimer: NodeJS.Timeout | null = null;
    const abort = () => {
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 5000);
    };
    signal.addEventListener("abort", abort, { once: true });
    // (Aborted while the run's files were being written: the event has been and gone)
    if (signal.aborted) abort();
    child.on("error", (e) => {
      clearInterval(memoryTimer);
      signal.removeEventListener("abort", abort);
      if (killTimer) clearTimeout(killTimer);
      reject(new Error(`cannot start ${command}: ${e.message}`));
    });
    child.on("close", (code) => {
      clearInterval(memoryTimer);
      signal.removeEventListener("abort", abort);
      if (killTimer) clearTimeout(killTimer);
      if (pid !== undefined) onExit?.({ ms: performance.now() - t0, peakBytes });
      if (signal.aborted) reject(new AutorouteCancelled());
      else resolve({ code, tail, last });
    });
  });
}
