// SPDX-License-Identifier: AGPL-3.0-or-later
//
// nodeSyncGet (node-core.ts), the synchronous GET a Node-hosted core fetches fonts with: a file over HTTP, a 404, a
// server that isn't there, a file: URL, and a server slower than the timeout. The HTTP server runs in its own thread:
// this one blocks while it waits.
//
//   node --test scripts/exchange/node-core-test.ts

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { nodeSyncGet } from "./node-core.ts";

const SERVER = `
const { parentPort } = require("node:worker_threads");
const http = require("node:http");
const server = http.createServer((req, res) => {
  if (req.url === "/fonts/Face.ttf") return res.end(Buffer.from([0, 1, 0, 0, 42]));
  if (req.url === "/slow") return setTimeout(() => res.end("late"), 3000);
  res.statusCode = 404;
  res.end("no");
});
server.listen(0, "127.0.0.1", () => parentPort.postMessage(server.address().port));
`;

let server: Worker;
let base = "";
before(async () => {
  server = new Worker(SERVER, { eval: true });
  base = `http://127.0.0.1:${await new Promise<number>((ok) => server.once("message", ok))}`;
});
after(() => server.terminate());

test("a file over HTTP: its bytes", () => {
  const r = nodeSyncGet()(new URL("/fonts/Face.ttf", base));
  assert.equal(r.status, 200);
  assert.deepEqual([...r.body!], [0, 1, 0, 0, 42]);
});

test("a 404: no body, the status", () => {
  assert.deepEqual(nodeSyncGet()(new URL("/fonts/None.ttf", base)), { status: 404, body: null });
});

test("no server there: no body, why", async () => {
  // (A port just freed: nothing listens there)
  const free = createServer();
  const port = await new Promise<number>((ok) => free.listen(0, "127.0.0.1", () => ok((free.address() as AddressInfo).port)));
  await new Promise((ok) => free.close(ok));
  const r = nodeSyncGet()(new URL(`http://127.0.0.1:${port}/fonts/Face.ttf`));
  assert.equal(r.body, null);
  assert.equal(r.status, 0);
  assert.match(r.error ?? "", /ECONNREFUSED/);
});

test("a file: URL: its bytes", () => {
  const dir = mkdtempSync(join(tmpdir(), "node-core-test-"));
  writeFileSync(join(dir, "Face.ttf"), Buffer.from([7, 8, 9]));
  const r = nodeSyncGet()(pathToFileURL(join(dir, "Face.ttf")));
  assert.deepEqual([r.status, [...r.body!]], [200, [7, 8, 9]]);
});

test("slower than the timeout: an error, and the next request still works", () => {
  const get = nodeSyncGet(500);
  const r = get(new URL("/slow", base));
  assert.deepEqual([r.status, r.body, r.error], [0, null, "no answer in 0.5 s"]);
  assert.equal(get(new URL("/fonts/Face.ttf", base)).status, 200);
});
