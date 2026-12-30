// SPDX-License-Identifier: AGPL-3.0-or-later
// Bundle KiCad's official symbol libraries (a kicad-symbols release archive) for the SharedCopper
// server: one JSON file per library (all its .kicad_sym files: KiCad 10 keeps a library as a
// .kicad_symdir, one file per symbol), so a browser fetches a library at a time into the core's
// virtual filesystem, plus a search index of every symbol and KiCad's global symbol library table.
// The archive is read in place (gzip + tar), nothing is unpacked to disk.
//
//   node bundle.mjs <kicad-symbols-<version>.tar.gz> <out dir> <version>
// Output: <out>/<version>/{index.json, sym-lib-table, LICENSE.md, libs/<Library>.json}
//
// The libraries are CC-BY-SA 4.0 with an exception for designs that use them (LICENSE.md in the
// release); the index carries the licence's name and source so the UI can attribute them.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const [archive, outRoot, version] = process.argv.slice(2);
if (!archive || !outRoot || !version) throw new Error("usage: bundle.mjs <archive.tar.gz> <out> <version>");
const out = join(outRoot, version);
mkdirSync(join(out, "libs"), { recursive: true });

/** The archive's regular files: path (without the top directory) -> contents. */
function untar(buf) {
  const files = new Map();
  let longName = null;
  let paxPath = null;
  for (let off = 0; off + 512 <= buf.length; ) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, n) => {
      const s = h.subarray(a, a + n);
      const z = s.indexOf(0);
      return s.subarray(0, z < 0 ? n : z).toString("utf8");
    };
    const size = parseInt(str(124, 12).trim() || "0", 8);
    const type = String.fromCharCode(h[156] || 48);
    const prefix = str(345, 155);
    const data = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === "L") {
      longName = data.toString("utf8").replace(/\0.*$/s, "");
      continue;
    }
    if (type === "x") {
      // pax header: "<len> key=value\n" records
      for (const rec of data.toString("utf8").split("\n")) {
        const m = /^\d+ path=(.*)$/.exec(rec);
        if (m) paxPath = m[1];
      }
      continue;
    }
    if (type === "g") continue;
    const name = paxPath ?? longName ?? (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100));
    paxPath = longName = null;
    if (type === "0" || type === "\0") files.set(name.replace(/^[^/]+\//, ""), Buffer.from(data));
  }
  return files;
}

const unquote = (s) => s.replace(/\\"/g, '"').replace(/\\n/g, "\n").replace(/\\\\/g, "\\");
const property = (text, name) => {
  const m = new RegExp(`\\(property "${name}" "((?:[^"\\\\]|\\\\.)*)"`).exec(text);
  return m ? unquote(m[1]) : "";
};

const files = untar(gunzipSync(readFileSync(archive)));
const byLib = new Map();
for (const [path, data] of files) {
  const m = /^([^/]+)\.kicad_symdir\/([^/]+)\.kicad_sym$/.exec(path);
  if (!m) continue;
  if (!byLib.has(m[1])) byLib.set(m[1], new Map());
  byLib.get(m[1]).set(m[2], data.toString("utf8"));
}

const libs = [];
const symbols = [];
let bytes = 0;
for (const lib of [...byLib.keys()].sort()) {
  const entries = byLib.get(lib);
  const names = [...entries.keys()].sort();
  const bundle = { lib, version, symbols: Object.fromEntries(names.map((n) => [n, entries.get(n)])) };
  // What a derived symbol (extends) leaves to its parent: units, power
  const info = new Map();
  for (const n of names) {
    const text = entries.get(n);
    const top = new RegExp(`\\(symbol "${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`).exec(text);
    const body = top ? text.slice(top.index) : text;
    const units = new Set([...body.matchAll(/\(symbol "[^"]*_(\d+)_\d+"/g)].map((u) => Number(u[1])).filter((u) => u > 0));
    info.set(n, {
      extends: /\(extends "((?:[^"\\]|\\.)*)"\)/.exec(body)?.[1] ?? "",
      power: /\(power(\s+(global|local))?\)/.test(body),
      units: units.size || 1,
    });
  }
  for (const n of names) {
    const text = entries.get(n);
    const i = info.get(n);
    const parent = i.extends ? info.get(unquote(i.extends)) : null;
    symbols.push([
      lib,
      n,
      property(text, "Description"),
      property(text, "ki_keywords"),
      parent ? parent.units : i.units,
      i.power || !!parent?.power,
      property(text, "Value"),
      property(text, "Footprint"),
    ]);
  }
  const json = JSON.stringify(bundle);
  bytes += json.length;
  writeFileSync(join(out, "libs", `${lib}.json`), json);
  libs.push({ name: lib, count: names.length });
}

const index = {
  version,
  source: `https://gitlab.com/kicad/libraries/kicad-symbols/-/tree/${version}`,
  license: "CC-BY-SA-4.0 with the KiCad libraries exception (see LICENSE.md)",
  libs,
  /** [library, symbol, description, keywords, units, power, value, footprint] */
  symbols,
};
writeFileSync(join(out, "index.json"), JSON.stringify(index));
for (const f of ["sym-lib-table", "LICENSE.md"]) if (files.has(f)) writeFileSync(join(out, f), files.get(f));
// What the simulation symbols' models are in
for (const [path, data] of files) if (/^[^/]+\.sp$/.test(path)) writeFileSync(join(out, path), data);
console.log(JSON.stringify({ version, libraries: libs.length, symbols: symbols.length, bundleBytes: bytes }));
