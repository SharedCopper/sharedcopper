// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A catalog in the shape of KiCad's (server/src/catalog.ts), for a test's server: `--catalog <url>`.

import { createHash } from "node:crypto";
import { createServer } from "node:http";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/**
 * Serve @a packages, each {identifier, type: "colortheme" | "library" | "plugin", name, zip: Uint8Array, ...}.
 * @returns {Promise<{url: string, asked: string[], down: boolean, close: () => void}>} `down`: set it, and every request fails
 */
export async function fakeCatalog(packages) {
  const catalog = { url: "", asked: [], down: false, close: () => server.close() };
  const zips = new Map(packages.map((p) => [`/${p.identifier}.zip`, p.zip]));
  const server = createServer((req, res) => {
    const path = req.url.split("?")[0];
    catalog.asked.push(path);
    if (catalog.down) return res.writeHead(503).end();
    const origin = new URL(catalog.url).origin;
    const list = JSON.stringify({
      packages: packages.map(({ zip, version = "1.0", ...p }) => ({
        description: "",
        author: { name: "Ada Example" },
        license: "MIT",
        resources: { homepage: `https://${p.identifier}.example` },
        ...p,
        versions: [
          { version, status: "stable", kicad_version: "7.0", download_url: `${origin}/${p.identifier}.zip`, download_sha256: sha256(zip), download_size: zip.length },
        ],
      })),
    });
    if (path === "/repository.json") return res.end(JSON.stringify({ packages: { url: `${origin}/packages.json`, sha256: sha256(list) } }));
    if (path === "/packages.json") return res.end(list);
    return zips.has(path) ? res.end(zips.get(path)) : res.writeHead(404).end();
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  catalog.url = `http://127.0.0.1:${server.address().port}/repository.json`;
  return catalog;
}
