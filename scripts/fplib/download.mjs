// SPDX-License-Identifier: AGPL-3.0-or-later
// Download a URL to a file with Node's https module, following redirects (scripts/fplib/fetch.sh,
// where there is no curl). Not fetch(): GitLab answers its browser-style request headers with 406.
//   node download.mjs <url> <file>
import { createWriteStream } from "node:fs";
import { get } from "node:https";

const [url, file] = process.argv.slice(2);

function download(u, hops = 0) {
  get(u, (res) => {
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 10) {
      res.resume();
      download(new URL(res.headers.location, u).href, hops + 1);
      return;
    }
    if (res.statusCode !== 200) {
      console.error(`${u}: HTTP ${res.statusCode}`);
      process.exit(1);
    }
    const out = createWriteStream(file);
    res.pipe(out);
    out.on("finish", () => out.close());
  }).on("error", (e) => {
    console.error(`${u}: ${e.message}`);
    process.exit(1);
  });
}

download(url);
