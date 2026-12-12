// SPDX-License-Identifier: AGPL-3.0-or-later
// fetch_input (scripts/inputs/fetch.sh) where there is no curl (the image's Node stages): <dest>, verified against
// <sha256>, from the mirror's blob (ghcr.io/<repo>, by that sha256) first, then from the first URL that serves those
// bytes. Node's https module, following redirects; not fetch(): GitLab answers its browser-style request headers
// with 406.
//   node download.mjs <sha256> <dest> <repo> <url>...
import { createHash } from "node:crypto";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:https";

const [sha, dest, repo, ...urls] = process.argv.slice(2);

/** The body of @a url (following redirects; @a auth only to its own host), or null on any error. */
function fetchBytes(url, auth, hops = 0) {
  return new Promise((resolve) => {
    get(url, { headers: auth ? { authorization: auth } : {} }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 10) {
        res.resume();
        const next = new URL(res.headers.location, url);
        resolve(fetchBytes(next.href, next.host === new URL(url).host ? auth : undefined, hops + 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        console.error(`${url}: HTTP ${res.statusCode}`);
        resolve(null);
        return;
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(Buffer.concat(chunks)));
      res.on("error", (e) => (console.error(`${url}: ${e.message}`), resolve(null)));
    }).on("error", (e) => {
      console.error(`${url}: ${e.message}`);
      resolve(null);
    });
  });
}

const tokenJson = await fetchBytes(`https://ghcr.io/token?scope=repository:${repo}:pull`);
const token = tokenJson ? JSON.parse(tokenJson.toString("utf8")).token : null;
const sources = [...(token ? [[`https://ghcr.io/v2/${repo}/blobs/sha256:${sha}`, `Bearer ${token}`]] : []), ...urls.map((u) => [u])];
for (const [url, auth] of sources) {
  if (!auth) console.error(`downloading ${url}`);
  const body = await fetchBytes(url, auth);
  if (!body) {
    if (auth) console.error(`${dest}: not in the mirror (ghcr.io/${repo}), from upstream`);
    continue;
  }
  if (createHash("sha256").update(body).digest("hex") !== sha) {
    console.error(`${url}: not sha256 ${sha}`);
    continue;
  }
  writeFileSync(`${dest}.part`, body);
  renameSync(`${dest}.part`, dest);
  process.exit(0);
}
rmSync(`${dest}.part`, { force: true });
console.error(`could not get ${dest} (sha256 ${sha}) from the mirror or ${urls.join(" ")}`);
process.exit(1);
