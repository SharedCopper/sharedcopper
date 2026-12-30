// SPDX-License-Identifier: AGPL-3.0-or-later
// A converted project in the editors' core (kicad-web-core.mjs): it opens, and its schematic and its board are the same
// design. Update PCB from Schematic, dry run, says how far they are: a board made from this schematic needs nothing.
//
//   node import-check.mjs <kicad-web-core.mjs> <converted project's folder> <its name> [differs]
//
// Prints JSON: "sheets", "symbols", "footprints" (the parts the dry run looked at), "updates" (what it would change, by
// kind, with "examples"), and "error" where it stopped ("annotation": the source's own designators aren't complete, as on
// the desktop). Exit 1 if the schematic has no symbols, the board doesn't open, or anything of a part would be changed.
// With "differs", for a source whose own schematic and board aren't quite the same design, only a part to add or replace
// counts.

import { existsSync, readdirSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, dir, name, differs] = process.argv.slice(2);
const { default: createKiCadCore } = await import(pathToFileURL(modulePath).href);
const core = await createKiCadCore({ printErr: () => {} });
const cfg = "/home/web_user/.config/kicad";
for (const d of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(d);
  core.FS.writeFile(`${d}/kicad_advanced`, "MaximumThreads=4\n");
  core.FS.writeFile(`${d}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${d}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
core.init("{}");
core.FS.mkdirTree("/fplib");

const files = {};
for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })) {
  if (!f.isFile() || f.name.endsWith(".kicad_pcb")) continue;
  const path = join(f.parentPath, f.name);
  files[path.slice(join(dir, "/").length).replaceAll("\\", "/")] = readFileSync(path);
}

const out = {};
const pcb = join(dir, `${name}.kicad_pcb`);
const board = existsSync(pcb) ? core.loadBoardNamed(readFileSync(pcb), files[`${name}.kicad_pro`], name) : 0;
if (files[`${name}.kicad_sch`]) {
  const sch = core.schLoad(files, `${name}.kicad_sch`);
  const sheets = JSON.parse(core.schSheets(sch));
  Object.assign(out, { sheets: sheets.length, symbols: sheets.reduce((n, s) => n + s.symbols, 0) });
  if (board) {
    const r = JSON.parse(core.projectUpdatePcb(board, sch, "/fplib", JSON.stringify({ allowDuplicateSheetNames: true }), true));
    const updates = {};
    for (const line of r.report ?? []) {
      if (line.severity === "info") continue;
      const kind = `${line.severity}: ${line.text.replace(/['‘"].*/s, "").trim()}`;
      (updates[kind] ??= []).push(line.text);
    }
    out.updates = Object.fromEntries(Object.entries(updates).map(([k, v]) => [k, v.length]));
    out.examples = Object.fromEntries(Object.entries(updates).map(([k, v]) => [k, v.slice(0, 3)]));
    out.footprints = (r.report ?? []).filter((l) => /^Processing/.test(l.text)).length;
    if (!r.ok) Object.assign(out, { error: r.error, annotation: r.annotation });
  }
}
// (written whole: exiting drops what a pipe hasn't taken yet)
for (let rest = Buffer.from(JSON.stringify(out, null, 1) + "\n"); rest.length; ) rest = rest.subarray(writeSync(1, rest));
const wrong = differs ? /^error: |^action: (Add(?! net )|Replace)/ : /^action: (Add|Replace|Change|Reconnect|Disconnect)/;
const changed = Object.keys(out.updates ?? {}).filter((k) => wrong.test(k));
const failed = !out.symbols || (existsSync(pcb) && !board) || (out.error && !out.annotation) || changed.length > 0;
process.exit(failed ? 1 : 0);
