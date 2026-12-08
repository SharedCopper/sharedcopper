// SPDX-License-Identifier: AGPL-3.0-or-later
// The pinned fonts' index for the browser tests' own file servers: what the server serves at
// /fonts/index.tsv, made by the core under test (server/scripts/font-index.mjs, in a process of its own).
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../server/scripts/font-index.mjs", import.meta.url));

export const fontIndexOf = (coreDir, fontsDir) =>
  execFileSync(process.execPath, [script, coreDir, fontsDir], { encoding: "utf8", maxBuffer: 1 << 24 });
