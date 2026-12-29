// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Other tools' designs converted on the server (POST /api/convert): KiCad's importers in the importer
// module (kicad-web-import.mjs, the same one the page runs for "In this browser"), one fresh instance
// in its own worker thread per design, so a bad file can end only its own conversion. The module's
// filesystem is in memory: the files never reach the server's disk, only what they are converted to.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { ImportReply, SourceFile } from "../../app/src/convert-formats.ts";
import type { CoreOptions } from "./core.ts";

/** The importer module next to the core, if this server has it. */
export function importerModule(coreDir: string): string | null {
  const path = join(coreDir, "kicad-web-import.mjs");
  return existsSync(path) ? path : null;
}

export class ConversionFailed extends Error {
  readonly status: number;
  constructor(message: string, status = 422) {
    super(message);
    this.status = status;
  }
}

export class Converter {
  private running = 0;
  private readonly queue: (() => void)[] = [];
  private readonly options: CoreOptions & { module: string };
  /** Conversions at once (each instance holds a few hundred MB), and how long one may take. */
  private readonly slots: number;
  private readonly timeoutMs: number;

  constructor(options: CoreOptions & { module: string }, slots = 2, timeoutMs = 10 * 60_000) {
    this.options = options;
    this.slots = slots;
    this.timeoutMs = timeoutMs;
  }

  /** Convert @a files (@a choice: which design, when they hold several). Rejects with ConversionFailed if the module can't run it
   *  (a crash, a timeout); KiCad's own refusals come back in the reply. */
  async convert(files: SourceFile[], choice?: string): Promise<ImportReply> {
    if (this.running >= this.slots) await new Promise<void>((resolve) => this.queue.push(resolve));
    else this.running++;
    try {
      return await this.run(files, choice);
    } finally {
      // the slot passes to the next in line
      const next = this.queue.shift();
      if (next) next();
      else this.running--;
    }
  }

  private run(files: SourceFile[], choice?: string): Promise<ImportReply> {
    const worker = new Worker(new URL("./convert-worker.ts", import.meta.url), {
      workerData: { ...this.options, files, choice },
    });
    let timer: NodeJS.Timeout | undefined;
    return new Promise<ImportReply>((resolve, reject) => {
      timer = setTimeout(
        () => reject(new ConversionFailed(`timed out after ${Math.round(this.timeoutMs / 60_000)} minutes`, 504)),
        this.timeoutMs,
      );
      worker.once("message", (m: { reply?: ImportReply; error?: string }) =>
        m.reply ? resolve(m.reply) : reject(new ConversionFailed(m.error ?? "the converter gave no answer")),
      );
      worker.once("error", (e) => reject(new ConversionFailed(`the converter stopped: ${String((e as Error)?.message ?? e)}`)));
      worker.once("exit", (code) => reject(new ConversionFailed(`the converter stopped (exit ${code})`)));
    }).finally(() => {
      clearTimeout(timer);
      void worker.terminate();
    });
  }
}
