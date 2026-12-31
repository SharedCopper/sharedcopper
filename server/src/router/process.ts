// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A router's process, one per run: its output read line by line for progress, stopped when the run is
// cancelled (SIGTERM, then SIGKILL).
//
// It never competes with the server for the CPU: it has the lowest priority, so it gets what the editor leaves. And if
// memory runs out, Linux ends it before the server (oom_score_adj). plans/background-jobs.md.

import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { constants, setPriority } from "node:os";
import type { Readable } from "node:stream";
import { AutorouteCancelled, type AutorouteProgress, type RouterProcess, type RouterUsage } from "./router.ts";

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
 *  it ended (not if it never started), and @a onStart is given the process once it runs. */
export function runRouter(
  command: string,
  args: string[],
  cwd: string,
  parse: (line: string) => AutorouteProgress | null,
  onProgress: (p: AutorouteProgress) => void,
  signal: AbortSignal,
  onExit?: (usage: RouterUsage) => void,
  onStart?: (process: RouterProcess) => void,
): Promise<RouterExit> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    // (`nice` becomes the program, in the same process. Setting the priority once it runs would miss its other threads,
    // except on Windows, where a priority is the whole process's)
    const windows = process.platform === "win32";
    const [program, programArgs] = windows ? [command, args] : ["nice", ["-n", "19", command, ...args]];
    const child = spawn(program, programArgs, { cwd, stdio: ["ignore", "pipe", "pipe"] });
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
    const signalled = (s: NodeJS.Signals) => void (windows || child.kill(s));
    // (A paused process would stay behind, paused, when the server exits)
    const leave = () => void child.kill("SIGKILL");
    process.once("exit", leave);
    if (pid !== undefined) {
      if (windows) setPriority(pid, constants.priority.PRIORITY_LOW);
      if (process.platform === "linux")
        writeFile(`/proc/${pid}/oom_score_adj`, "1000").catch((e: NodeJS.ErrnoException) => {
          // (ENOENT: it has ended already)
          if (e.code !== "ENOENT" && e.code !== "ESRCH") console.error("autoroute: the router can't be marked as the first to go when memory runs out:", e.message);
        });
      onStart?.({
        get peakBytes() {
          return peakBytes;
        },
        pause: () => signalled("SIGSTOP"),
        resume: () => signalled("SIGCONT"),
      });
    }
    const abort = () => {
      child.kill("SIGTERM");
      // (A paused process gets the other signal only once it goes on)
      signalled("SIGCONT");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 5000);
    };
    signal.addEventListener("abort", abort, { once: true });
    // (Aborted while the run's files were being written: the event has been and gone)
    if (signal.aborted) abort();
    child.on("error", (e) => {
      clearInterval(memoryTimer);
      process.off("exit", leave);
      signal.removeEventListener("abort", abort);
      if (killTimer) clearTimeout(killTimer);
      reject(new Error(`cannot start ${command}: ${e.message}`));
    });
    child.on("close", (code) => {
      clearInterval(memoryTimer);
      process.off("exit", leave);
      signal.removeEventListener("abort", abort);
      if (killTimer) clearTimeout(killTimer);
      // (nice's own exit codes, for a program that isn't there or can't run)
      if ((code === 126 || code === 127) && tail.at(-1)?.startsWith("nice: ")) return reject(new Error(`cannot start ${command}: ${tail.at(-1)}`));
      if (pid !== undefined) onExit?.({ ms: performance.now() - t0, peakBytes });
      if (signal.aborted) reject(new AutorouteCancelled());
      else resolve({ code, tail, last });
    });
  });
}
