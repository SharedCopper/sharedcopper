// SPDX-License-Identifier: AGPL-3.0-or-later
// Write .br and .gz next to every compressible file (>= 1 KiB) under the given directories (or the
// given files), so the server can send them as they are (server/src/main.ts sendFile). Run at image
// build time.
//
//   node precompress.mjs <dir or file>...

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const exts = new Set([".wasm", ".mjs", ".js", ".css", ".html", ".json", ".svg", ".ttf", ".otf"]);
let before = 0;
let after = 0;

function walk(dir) {
  for (const name of readdirSync(dir)) compress(join(dir, name));
}

function compress(path) {
  const st = statSync(path);
  if (st.isDirectory()) walk(path);
  else if (exts.has(extname(path)) && st.size >= 1024) {
    const data = readFileSync(path);
    const br = brotliCompressSync(data, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: data.length },
    });
    const gz = gzipSync(data, { level: 9 });
    writeFileSync(`${path}.br`, br);
    writeFileSync(`${path}.gz`, gz);
    before += data.length;
    after += br.length;
  }
}

for (const path of process.argv.slice(2)) compress(path);
console.log(`precompressed ${(before / 1e6).toFixed(1)} MB -> ${(after / 1e6).toFixed(1)} MB (brotli)`);
