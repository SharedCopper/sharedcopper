// SPDX-License-Identifier: AGPL-3.0-or-later
// A converted project's nets, in the editors' core (kicad-web-core.mjs), against those of the file it came from: the
// pins of each net there are one net here, with no other part's pin on it. Names may differ.
//
//   node import-nets.mjs <kicad-web-core.mjs> <converted project's folder> <its name> <nets.json: {net: ["REF-PIN"]}>
//
// Prints what differs. Exit 1 on any difference.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, dir, name, netsPath] = process.argv.slice(2);
const { default: createKiCadCore } = await import(pathToFileURL(modulePath).href);
const core = await createKiCadCore({ printErr: () => {} });
const cfg = "/home/web_user/.config/kicad";
for (const d of [cfg, `${cfg}/10.99`]) {
  core.FS.mkdirTree(d);
  core.FS.writeFile(`${d}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
  core.FS.writeFile(`${d}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
}
core.init("{}");

const files = {};
for (const f of readdirSync(dir)) if (/\.(kicad_sch|kicad_pro)$/.test(f)) files[f] = readFileSync(join(dir, f));
const handle = core.schLoad(files, `${name}.kicad_sch`);
const pinsOf = new Map();
const netOf = new Map();
for (const { name: net, nodes } of JSON.parse(core.schNets(handle))) {
  const pins = nodes.filter((n) => !n.startsWith("#"));
  pinsOf.set(net, pins);
  for (const pin of pins) netOf.set(pin, net);
}

const wanted = Object.entries(JSON.parse(readFileSync(netsPath, "utf8")));
let same = 0;
for (const [net, pins] of wanted) {
  const at = [...new Set(pins.map((pin) => netOf.get(pin) ?? `(no net: ${pin})`))];
  const more = at.length === 1 ? (pinsOf.get(at[0]) ?? []).filter((pin) => !pins.includes(pin)) : [];
  if (at.length > 1) console.log(`${net} is in pieces: ${at.join(", ")}`);
  else if (more.length) console.log(`${net} has pins of other nets: ${more.join(", ")}`);
  else same++;
}
console.log(`${same} of ${wanted.length} nets as in the file`);
process.exit(wanted.length && same === wanted.length ? 0 : 1);
