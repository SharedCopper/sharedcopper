// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Makes a plugin's package from its folder (plugin.json, src/main.ts, and maybe files/):
//   node pack.mjs example
// The package is the folder dist/ in it. "Choose a folder…" in the Plugins view installs it.

import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";

const [name] = process.argv.slice(2);
if (!name) {
  console.error("Usage: node pack.mjs <the plugin's folder>");
  process.exit(1);
}
const from = resolve(name);
const api = fileURLToPath(new URL("api/src/", import.meta.url));
const manifest = JSON.parse(await readFile(join(from, "plugin.json"), "utf8"));
const main = manifest.sharedcopper?.main;
if (typeof main !== "string") throw new Error('plugin.json has no "main" under "sharedcopper"');

const bundle = await rolldown({
  input: join(from, "src/main.ts"),
  platform: "browser",
  resolve: { alias: { "@sharedcopper/plugin/design": join(api, "design.ts"), "@sharedcopper/plugin": join(api, "index.ts") } },
});
// (A plugin's box starts one classic script)
const { output } = await bundle.generate({ format: "iife", minify: true, codeSplitting: false });
await bundle.close();

const to = join(from, "dist");
await mkdir(to, { recursive: true });
await writeFile(join(to, "plugin.json"), JSON.stringify(manifest, null, 2));
await writeFile(join(to, main), output[0].code);
await cp(join(from, "files"), to, { recursive: true }).catch((e) => {
  if (e.code !== "ENOENT") throw e;
});
console.log(`${manifest.name}: ${to}`);
