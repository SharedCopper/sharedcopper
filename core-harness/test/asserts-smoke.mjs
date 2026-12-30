// SPDX-License-Identifier: AGPL-3.0-or-later
// The engine has nothing to complain about: each module starts, and opens and saves projects, without an assertion (a
// path KiCad's code says shouldn't run) or an error. They land in the browser's console, where they hide real ones.
//
//   node asserts-smoke.mjs <folder of the modules> <folder of projects>
//
// Prints one line per module ("ok" or "FAIL", then the messages with where they came from) and exits 1 on a failure.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [modules, projects] = process.argv.slice(2);
if (!projects) {
  console.error("usage: node asserts-smoke.mjs <folder of the modules> <folder of projects>");
  process.exit(2);
}

/** The projects right inside the folder: name, folder, and the text files a schematic needs. */
const found = [];
for (const d of readdirSync(projects, { withFileTypes: true })) {
  if (!d.isDirectory()) continue;
  const dir = join(projects, d.name);
  const files = {};
  for (const f of readdirSync(dir, { recursive: true })) {
    if (/\.(kicad_sch|kicad_pro|kicad_wks)$/.test(f)) files[f.replaceAll("\\", "/")] = readFileSync(join(dir, f));
  }
  for (const f of Object.keys(files)) if (/^[^/]+\.kicad_pro$/.test(f)) found.push({ name: f.replace(/\.kicad_pro$/, ""), dir, files });
}

let failed = 0;
for (const module of ["kicad-web-core", "kicad-web-board", "kicad-web-import", "kicad-web-gerber"]) {
  const messages = new Map();
  let during = "start";
  let schematics = 0;
  let boards = 0;
  const { default: create } = await import(pathToFileURL(resolve(modules, `${module}.mjs`)).href);
  const core = await create({
    printErr: (line) => {
      const text = String(line);
      if (!/\bassert|\bError: /i.test(text)) return;
      const what = text.replace(/^\d\d:\d\d:\d\d[^:]*: /, "").slice(0, 240);
      messages.set(what, (messages.get(what) ?? new Set()).add(during));
    },
  });
  const cfg = "/home/web_user/.config/kicad";
  for (const dir of [cfg, `${cfg}/10.99`]) {
    core.FS.mkdirTree(dir);
    core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
    core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
  }
  core.init("{}");
  for (const { name, dir, files } of found) {
    if (core.schLoad && files[`${name}.kicad_sch`]) {
      during = `${name}.kicad_sch`;
      const h = core.schLoad(files, `${name}.kicad_sch`);
      core.schNets(h);
      core.schCollabSave(h);
      core.schFree(h);
      schematics++;
    }
    const pcb = join(dir, `${name}.kicad_pcb`);
    if (core.loadBoardNamed && existsSync(pcb)) {
      during = `${name}.kicad_pcb`;
      const h = core.loadBoardNamed(readFileSync(pcb), files[`${name}.kicad_pro`], name);
      core.collabSave(h);
      core.freeBoard(h);
      boards++;
    }
  }
  const opens = { "kicad-web-core": [1, 1], "kicad-web-board": [0, 1] }[module] ?? [0, 0];
  const ran = schematics >= opens[0] && boards >= opens[1];
  if (messages.size || !ran) failed++;
  console.log(`${messages.size || !ran ? "FAIL" : "ok  "} ${module}: ${schematics} schematics and ${boards} boards opened, ${messages.size} different messages`);
  for (const [what, where] of messages) console.log(`     ${what} (${[...where].slice(0, 5).join(", ")})`);
}
process.exit(failed ? 1 : 0);
