// SPDX-License-Identifier: AGPL-3.0-or-later
// Browser test driver (runs in the Playwright image on the build host, headless): serves the
// core with the cross-origin isolation headers SharedArrayBuffer needs, opens index.html in each
// browser, and prints the Worker's result as JSON lines.
//
//   node run.mjs --core <dir with kicad-web-core.mjs/.wasm> --runs <build/compare/runs>
//                [--browser chromium,firefox] [--threads 8] board-stem...
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

// Playwright is installed in the image (docker/playwright.Dockerfile), not in this repo.
const { chromium, firefox, webkit } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return dflt;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const coreDir = opt("core");
const runsDir = opt("runs");
const browsers = opt("browser", "chromium,firefox").split(",");
const threads = Number(opt("threads", "8"));
const boards = args;
const testDir = fileURLToPath(new URL(".", import.meta.url));

const types = { ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm",
                ".html": "text/html", ".json": "application/json" };

// /core/* -> the build, /test/* -> this directory, /boards/<b>/* -> the unmodified board copy,
// /expected/<b>/* -> kicad-cli's `pcb upgrade --force` output for the same board.
const route = (path) => {
  const [, top, ...rest] = normalize(path).split("/");
  const tail = rest.join("/");
  if (top === "core") return join(coreDir, tail);
  if (top === "test") return join(testDir, tail);
  if (top === "boards") return join(runsDir, rest[0], "oracle", "drc", rest.slice(1).join("/"));
  if (top === "expected") return join(runsDir, rest[0], "oracle", "upgrade", rest.slice(1).join("/"));
  return null;
};

const server = createServer(async (req, res) => {
  const file = route(new URL(req.url, "http://x").pathname);
  const headers = {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  try {
    const body = await readFile(file);
    res.writeHead(200, { ...headers, "Content-Type": types[extname(file)] || "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404, headers);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const engines = { chromium, firefox, webkit };
for (const name of browsers) {
  const browser = await engines[name].launch({ headless: true });
  const page = await browser.newPage();
  const logs = [];
  page.on("console", (m) => logs.push(m.text()));
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  const query = boards.map((b) => `board=${encodeURIComponent(b)}`).join("&");
  const t0 = Date.now();
  await page.goto(`${base}/test/index.html?threads=${threads}&${query}`);
  let result;
  try {
    await page.waitForFunction(() => window.__result !== null, null, { timeout: 15 * 60 * 1000 });
    result = await page.evaluate(() => window.__result);
  } catch (e) {
    result = { error: `timeout or failure: ${e.message}` };
  }
  result.browser = `${name} ${browser.version()}`;
  result.wallMs = Date.now() - t0;
  if (result.error) result.consoleTail = logs.slice(-20);
  console.log(JSON.stringify(result));
  await browser.close();
}
server.close();
