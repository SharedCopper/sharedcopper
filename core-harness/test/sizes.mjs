// SPDX-License-Identifier: AGPL-3.0-or-later
// Raw / gzip -9 / brotli q11 sizes of build outputs:  node sizes.mjs <file>...
import { readFileSync } from "node:fs";
import { gzipSync, brotliCompressSync, constants } from "node:zlib";

const mb = (n) => (n / 1048576).toFixed(2) + " MB";
for (const f of process.argv.slice(2)) {
  const data = readFileSync(f);
  const gz = gzipSync(data, { level: 9 }).length;
  const br = brotliCompressSync(data, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: 11,
      [constants.BROTLI_PARAM_SIZE_HINT]: data.length,
    },
  }).length;
  console.log(`${f.split("/").pop()}\traw ${mb(data.length)}\tgzip ${mb(gz)}\tbrotli ${mb(br)}`);
}
