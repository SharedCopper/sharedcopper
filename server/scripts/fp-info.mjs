// SPDX-License-Identifier: AGPL-3.0-or-later
// The official footprint libraries' footprint info for Assign Footprints (core-harness/src/cvpcb.h):
// each footprint's description, keywords and numbered pad count as KiCad's FOOTPRINT_INFO has them,
// read with KiCad's own reader in the wasm core the server runs (what KiCad caches in fp-info-cache;
// a browser cannot build it without fetching every library). Run when the image is built (after the
// core) and by the tests; writes <fplib dir>/fp-info.json.
//
//   node fp-info.mjs <core dir> <fplib dir (scripts/fplib/ bundles)>

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadCore } from "../src/core.ts";

const [coreDir, fplibDir] = process.argv.slice(2);
if (!coreDir || !fplibDir) throw new Error("usage: fp-info.mjs <core dir> <fplib dir>");

const out = join(fplibDir, "fp-info.json");
const wasm = join(coreDir, "kicad-web-core.wasm");
if (existsSync(out) && statSync(out).mtimeMs > Math.max(statSync(wasm).mtimeMs, statSync(join(fplibDir, "index.json")).mtimeMs)) {
  console.log(JSON.stringify({ upToDate: out }));
  process.exit(0);
}

const index = JSON.parse(readFileSync(join(fplibDir, "index.json"), "utf8"));
const core = await loadCore({ coreDir });
const t0 = Date.now();
const footprints = [];
for (const { name: lib } of index.libs) {
  const bundle = JSON.parse(readFileSync(join(fplibDir, "libs", `${lib}.json`), "utf8"));
  const dir = `/fp-info/${lib}.pretty`;
  core.FS.mkdirTree(dir);
  const names = Object.keys(bundle.footprints);
  for (const name of names) core.FS.writeFile(`${dir}/${name}.kicad_mod`, bundle.footprints[name]);
  const r = JSON.parse(core.footprintInfoRows(dir));
  if (!r.ok) throw new Error(`${lib}: ${r.error}`);
  if (r.footprints.length !== names.length) throw new Error(`${lib}: ${names.length} files, ${r.footprints.length} footprints read`);
  for (const [name, descr, keywords, pads] of r.footprints) footprints.push([lib, name, descr, keywords, pads]);
  for (const name of names) core.FS.unlink(`${dir}/${name}.kicad_mod`);
}
writeFileSync(out, JSON.stringify({ version: index.version, footprints }));
console.log(JSON.stringify({ libraries: index.libs.length, footprints: footprints.length, ms: Date.now() - t0, out }));
