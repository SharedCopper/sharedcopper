// SPDX-License-Identifier: AGPL-3.0-or-later
// The importer module (kicad-web-import.mjs) under Node, through its virtual filesystem as in a
// browser Worker: convert the design in a folder of another tool's files and write what came out.
//
//   node import-smoke.mjs <kicad-web-import.mjs> <file or folder> <out dir> [<options.json text>]
//   env: KICAD_WEB_FONT_DIRS (the pinned fonts), KICAD_WEB_SEED (UUIDs from this seed), THREADS
//
// Prints the module's reply (without the files' bytes) and timings as one JSON line; the files go
// into <out dir>. Exit 1 if the import failed or there are several designs to choose from.

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, input, outDir, options = "{}"] = process.argv.slice(2);
const threads = Number(process.env.THREADS || 8);

const t0 = performance.now();
const { default: createKiCadImporter } = await import(pathToFileURL(modulePath).href);
const core = await createKiCadImporter({ printErr: process.env.VERBOSE ? undefined : () => {} });
const tModule = performance.now() - t0;

const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, `MaximumThreads=${threads}\n`);
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
const fonts = process.env.KICAD_WEB_FONT_DIRS;
if (fonts && existsSync(fonts)) {
  core.FS.mkdirTree("/fonts");
  for (const f of readdirSync(fonts).filter((n) => /\.(ttf|otf)$/i.test(n))) core.FS.writeFile(`/fonts/${f}`, readFileSync(join(fonts, f)));
  core.setEnv("KICAD_WEB_FONT_DIRS", "/fonts");
}
if (process.env.KICAD_WEB_SEED) core.setEnv("KICAD_WEB_SEED", process.env.KICAD_WEB_SEED);
core.init();

const t1 = performance.now();
if (statSync(input).isDirectory()) {
  for (const f of readdirSync(input, { recursive: true, withFileTypes: true }))
    if (f.isFile()) {
      const path = join(f.parentPath, f.name);
      core.addFile(path.slice(input.length).replaceAll("\\", "/"), readFileSync(path));
    }
} else core.addFile(basename(input), readFileSync(input));
const reply = JSON.parse(core.importProject(options));
const tImport = performance.now() - t1;

mkdirSync(outDir, { recursive: true });
for (const file of reply.files) {
  const path = join(outDir, file.name);
  mkdirSync(dirname(path), { recursive: true });
  const data = Buffer.from(file.data, "base64");
  writeFileSync(path, data);
  file.bytes = data.length;
  delete file.data;
}
console.log(JSON.stringify({ ...reply, timings_ms: { module: Math.round(tModule), import: Math.round(tImport) } }));
process.exit(reply.ok ? 0 : 1);
