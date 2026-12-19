// SPDX-License-Identifier: AGPL-3.0-or-later
// A project's own footprint libraries in a core that holds several projects, as a page's does: each project's
// board is loaded as the page loads it (loadBoardNamed, its own /work folder), then its schematic (schLoad,
// another folder, with the project's library tables and .pretty folders). KiCad expands ${KIPRJMOD} from the
// process environment, which names the first board's folder; every project library its fp-lib-table names
// through ${KIPRJMOD} (or $(KIPRJMOD)) and its schematic uses must still be found in the schematic's own folder
// (projectFootprintLibs: Update PCB's and Assign Footprints' libraries, core-harness/src/lib_tables.h), and
// libFootprintCatalog must list each with its footprints (the board's footprint chooser and Change Footprint).
//
//   node project-libs-smoke.mjs <kicad-web-core.mjs> <project dir>[:<stem>]...
// (<stem>: the project's file name when it isn't its folder's: <stem>.kicad_pcb, .kicad_pro, .kicad_sch)
//
// Prints one JSON line per project and exits 1 if any project library is missing.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, ...projects] = process.argv.slice(2);
if (!modulePath || projects.length === 0) {
  console.error("usage: node project-libs-smoke.mjs <kicad-web-core.mjs> <project dir>[:<stem>]...");
  process.exit(2);
}

const { default: createKiCadCore } = await import(pathToFileURL(modulePath).href);
const core = await createKiCadCore();
const cfg = "/home/web_user/.config/kicad";
for (const dir of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(dir);
  core.FS.writeFile(`${dir}/kicad_advanced`, "MaximumThreads=4\n");
  core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
core.init("{}");
// The official libraries' root: empty here, only the projects' own libraries are looked at
core.FS.mkdirTree("/fplib");

let ok = true;
for (const arg of projects) {
  const at = arg.lastIndexOf(":");
  const [dir, stem] = at > 1 ? [arg.slice(0, at), arg.slice(at + 1)] : [arg, basename(arg)];
  const files = {};
  (function walk(d) {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(kicad_sch|kicad_pro|kicad_sym|kicad_mod)$|^(sym|fp)-lib-table$/.test(name))
        files[relative(dir, p).split("\\").join("/")] = readFileSync(p);
    }
  })(dir);

  // The project libraries its table names through ${KIPRJMOD}
  const table = readFileSync(join(dir, "fp-lib-table"), "utf8");
  const own = [...table.matchAll(/\(name\s+"([^"]+)"\)\s*\(type\s+"?KiCad"?\)\s*\(uri\s+"\$[{(]KIPRJMOD[})]\//g)].map((m) => m[1]);

  core.loadBoardNamed(readFileSync(join(dir, `${stem}.kicad_pcb`)), readFileSync(join(dir, `${stem}.kicad_pro`)), stem);
  const sch = core.schLoad(files, `${stem}.kicad_sch`);
  const r = JSON.parse(core.projectFootprintLibs(sch, "/fplib"));
  const checked = (r.libs ?? []).filter((l) => own.includes(l.nickname));
  const missing = checked.filter((l) => l.official || l.error || !l.available).map((l) => l.nickname);
  // The board's footprint chooser and Change Footprint: every own library listed with its footprints, and the
  // first footprint of each previews from the project's folder
  const cat = JSON.parse(core.libFootprintCatalog(sch, "/fplib"));
  const catalog = own.map((nick) => {
    const lib = (cat.libs ?? []).find((l) => l.nickname === nick);
    const first = lib?.footprints[0];
    const found = JSON.parse(core.libFind("footprint", sch, "/fplib", nick));
    const preview = first && found.scope === "project" ? JSON.parse(core.footprintPreview(found.path, first[0])) : null;
    return { nick, footprints: lib?.footprints.length ?? 0, error: lib?.error, kinds: [...new Set(lib?.footprints.map((f) => f[4]))], preview: !!preview?.ok };
  });
  const catalogOk = cat.ok === true && catalog.every((c) => c.footprints > 0 && !c.error && c.preview && c.kinds.some(Boolean));
  const pass = r.ok === true && checked.length > 0 && missing.length === 0 && catalogOk;
  ok &&= pass;
  console.log(JSON.stringify({ project: stem, ok: pass, own, checked: checked.map((l) => l.nickname), missing, catalog, error: r.error ?? cat.error }));
}
process.exit(ok ? 0 : 1);
