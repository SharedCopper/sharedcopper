// SPDX-License-Identifier: AGPL-3.0-or-later
// The importer module (kicad-web-import.mjs) under Node: pcbnew's Import Graphics on one DXF or SVG file, as the
// page's worker runs it (import_graphics.h): what the dialog reads of it, then its items as pcbnew's clipboard.
//
//   node graphics-smoke.mjs <kicad-web-import.mjs> <file> <settings.json text> <out.txt> <info.json>
//   env: KICAD_WEB_FONT_DIRS (the pinned fonts), KICAD_WEB_SEED (UUIDs from this seed)
//
// Writes the items to <out.txt>, GraphicsInfo()'s answer to <info.json>, and prints ImportGraphics()'s answer
// (without the text) as one JSON line. Exit 1 if either failed.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, input, settings, outText, outInfo] = process.argv.slice(2);

const { default: createKiCadImporter } = await import(pathToFileURL(modulePath).href);
const core = await createKiCadImporter({ printErr: () => {} });

const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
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

const data = readFileSync(input);
const info = core.graphicsInfo(basename(input), data, settings);
writeFileSync(outInfo, info);
const reply = JSON.parse(core.importGraphics(basename(input), data, settings));
writeFileSync(outText, reply.text ?? "");
delete reply.text;
console.log(JSON.stringify(reply));
process.exit(JSON.parse(info).ok && reply.ok ? 0 : 1);
