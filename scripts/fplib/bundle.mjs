// SPDX-License-Identifier: AGPL-3.0-or-later
// Bundle KiCad's official footprint libraries (a kicad-footprints release) for the SharedCopper
// server: one JSON file per library (all its .kicad_mod files), so a browser fetches a library at a
// time into the core's virtual filesystem, plus a search index of every footprint (name,
// description, keywords, pad count) and KiCad's global footprint library table.
//
//   node bundle.mjs <kicad-footprints source dir> <out dir> <version>
// Output: <out>/<version>/{index.json, fp-lib-table, LICENSE.md, libs/<Library>.json}
//
// The libraries are CC-BY-SA 4.0 with an exception for designs that use them (LICENSE.md in the
// release); the index carries the licence text's name and source so the UI can attribute them.
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync } from "node:fs";
import { join } from "node:path";

const [src, outRoot, version] = process.argv.slice(2);
if (!src || !outRoot || !version) throw new Error("usage: bundle.mjs <src> <out> <version>");
const out = join(outRoot, version);
mkdirSync(join(out, "libs"), { recursive: true });

const unquote = (s) => s.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
const field = (text, name) => {
  const m = new RegExp(`\\(${name} "((?:[^"\\\\]|\\\\.)*)"\\)`).exec(text);
  return m ? unquote(m[1]) : "";
};

const libs = [];
const footprints = [];
let bytes = 0;
for (const dir of readdirSync(src).filter((d) => d.endsWith(".pretty")).sort()) {
  const lib = dir.replace(/\.pretty$/, "");
  const files = readdirSync(join(src, dir)).filter((f) => f.endsWith(".kicad_mod")).sort();
  const bundle = { lib, version, footprints: {} };
  for (const f of files) {
    const text = readFileSync(join(src, dir, f), "utf8");
    const name = f.replace(/\.kicad_mod$/, "");
    bundle.footprints[name] = text;
    const pads = new Set([...text.matchAll(/\(pad "([^"]*)"/g)].map((m) => m[1]).filter(Boolean)).size;
    const smd = /\(pad "[^"]*" smd /.test(text);
    const tht = /\(pad "[^"]*" thru_hole /.test(text);
    footprints.push([lib, name, field(text, "descr"), field(text, "tags"), pads, smd ? (tht ? "mixed" : "smd") : tht ? "tht" : ""]);
  }
  const json = JSON.stringify(bundle);
  bytes += json.length;
  writeFileSync(join(out, "libs", `${lib}.json`), json);
  libs.push({ name: lib, count: files.length });
}

const index = {
  version,
  source: `https://gitlab.com/kicad/libraries/kicad-footprints/-/tree/${version}`,
  license: "CC-BY-SA-4.0 with the KiCad libraries exception (see LICENSE.md)",
  libs,
  /** [library, footprint, description, keywords, pad count, "smd" | "tht" | "mixed" | ""] */
  footprints,
};
writeFileSync(join(out, "index.json"), JSON.stringify(index));
for (const f of ["fp-lib-table", "LICENSE.md"]) if (existsSync(join(src, f))) copyFileSync(join(src, f), join(out, f));
console.log(JSON.stringify({ version, libraries: libs.length, footprints: footprints.length, bundleBytes: bytes }));
