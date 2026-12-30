// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One conversion (convert.ts): a fresh importer module, the pinned fonts, the files; posts its reply.

import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import { coreModuleArgs } from "./core-log.ts";
import { withSpokenErrors } from "../../app/src/core-errors.ts";
import { convertWith, type ImporterModule, type SourceFile } from "../../app/src/convert-formats.ts";

const { module, fontsDir, threads, files, choice } = workerData as {
  module: string;
  fontsDir?: string;
  threads?: number;
  files: SourceFile[];
  choice?: string;
};

try {
  const create = ((await import(pathToFileURL(module).href)) as { default: (arg?: object) => Promise<ImporterModule> }).default;
  // KiCad's asserts and log lines stay out of the server's log unless asked (core-log.ts)
  const importer = withSpokenErrors(await create(coreModuleArgs("kicad-web-import")));
  const fonts =
    fontsDir && existsSync(fontsDir)
      ? readdirSync(fontsDir)
          .filter((n) => /\.(ttf|otf)$/i.test(n))
          .map((n) => ({ name: n, data: readFileSync(join(fontsDir, n)) }))
      : [];
  parentPort!.postMessage({ reply: convertWith(importer, { files, choice, fonts, threads: threads ?? 8 }) });
} catch (e) {
  parentPort!.postMessage({ error: String((e as Error)?.message ?? e) });
}
