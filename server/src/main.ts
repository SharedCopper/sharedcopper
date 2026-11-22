// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCadWeb document server: one session per open document (session.ts), the wasm core in-process,
// clients over a WebSocket at /collab, heavy jobs on a job worker (jobs.ts). It also serves the web
// app, the core and the fonts with the cross-origin isolation headers the core's threads need, so a
// single origin is enough for a demo or a LAN install.
//
//   node server/src/main.ts --core <dir> [--fonts <dir>] [--app <dist dir>] [--port 8080]
//        [--journal <dir>] [--resume] --doc <id>=<board.kicad_pcb> [--doc ...]
//
// HTTP: GET /api/docs, GET /api/doc/<id>/save[?seq=N] (the board now, or rebuilt at an earlier seq;
// X-KiCadWeb-Seq header),
// GET /api/doc/<id>/info. Runs on Node 22+ (type stripping); see docs/design/collab-protocol.md for
// why not Bun.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { parseArgs } from "node:util";
import { WebSocketServer, type WebSocket } from "ws";
import type { ClientMessage, Peer } from "../../app/src/collab/protocol.ts";
import { loadCore } from "./core.ts";
import { JobRunner } from "./jobs.ts";
import { DocSession } from "./session.ts";

const { values } = parseArgs({
  options: {
    core: { type: "string" },
    fonts: { type: "string" },
    app: { type: "string" },
    port: { type: "string", default: "8080" },
    host: { type: "string", default: "127.0.0.1" },
    journal: { type: "string" },
    resume: { type: "boolean", default: false },
    doc: { type: "string", multiple: true, default: [] },
  },
});

if (!values.core) throw new Error("--core <dir with kicad-web-core.mjs> is required");
const coreOptions = { coreDir: resolve(values.core), fontsDir: values.fonts ? resolve(values.fonts) : undefined };

const t0 = performance.now();
const core = await loadCore(coreOptions);
const jobs = new JobRunner(coreOptions);
jobs.warm();

const docs = new Map<string, DocSession>();
for (const spec of values.doc) {
  const eq = spec.indexOf("=");
  const id = eq > 0 ? spec.slice(0, eq) : spec.replace(/^.*\//, "").replace(/\.kicad_pcb$/, "");
  const path = eq > 0 ? spec.slice(eq + 1) : spec;
  docs.set(id, new DocSession({ core, id, pcbPath: resolve(path), journalDir: values.journal, jobs, resume: values.resume }));
}
console.log(`core ${core.version()} ready in ${(performance.now() - t0).toFixed(0)} ms; docs: ${[...docs.keys()].join(", ")}`);

const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};
const types: Record<string, string> = {
  ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm", ".html": "text/html",
  ".json": "application/json", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml",
  ".ttf": "font/ttf", ".otf": "font/otf", ".kicad_pcb": "application/octet-stream",
};

function sendFile(res: ServerResponse, root: string, rel: string) {
  const file = normalize(join(root, rel));
  if (!file.startsWith(normalize(root)) || !existsSync(file) || !statSync(file).isFile()) return false;
  res.writeHead(200, { ...isolation, "Content-Type": types[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-cache" });
  res.end(readFileSync(file));
  return true;
}

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { ...isolation, "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function route(req: IncomingMessage, res: ServerResponse) {
  const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  const parts = path.split("/").filter(Boolean);

  if (parts[0] === "api") {
    if (parts[1] === "docs") return json(res, 200, [...docs.values()].map((d) => d.info()));
    const doc = parts[1] === "doc" ? docs.get(parts[2] ?? "") : undefined;
    if (!doc) return json(res, 404, { error: "no such document" });
    if (parts[3] === "info") return json(res, 200, doc.info());
    if (parts[3] === "save") {
      const at = new URL(req.url ?? "/", "http://x").searchParams.get("seq");
      let saved: { seq: number; data: Uint8Array };
      try {
        saved = doc.save(at === null ? undefined : Number(at));
      } catch (e) {
        return json(res, 400, { error: String(e) });
      }
      const { seq, data } = saved;
      res.writeHead(200, { ...isolation, "Content-Type": "application/octet-stream", "X-KiCadWeb-Seq": String(seq) });
      return res.end(data);
    }
    return json(res, 404, { error: "unknown endpoint" });
  }

  if (parts[0] === "core" && sendFile(res, coreOptions.coreDir, parts.slice(1).join("/"))) return;
  if (parts[0] === "fonts" && coreOptions.fontsDir) {
    if (parts[1] === "manifest.json")
      return json(res, 200, readdirSync(coreOptions.fontsDir).filter((f) => /\.(ttf|otf)$/i.test(f)));
    if (sendFile(res, coreOptions.fontsDir, parts.slice(1).join("/"))) return;
  }
  if (values.app) {
    if (sendFile(res, values.app, parts.join("/") || "index.html")) return;
    if (!extname(path) && sendFile(res, values.app, "index.html")) return;
  }
  res.writeHead(404, isolation);
  res.end();
}

const http = createServer(route);
const wss = new WebSocketServer({ server: http, path: "/collab", maxPayload: 256 * 1024 * 1024 });

wss.on("connection", (ws: WebSocket) => {
  let session: DocSession | null = null;
  let client: ReturnType<DocSession["join"]> | null = null;

  ws.on("message", (data) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(String(data)) as ClientMessage;
    } catch {
      return ws.send(JSON.stringify({ t: "error", error: "bad JSON" }));
    }
    if (msg.t === "hello") {
      session = docs.get(msg.doc) ?? null;
      if (!session) return ws.send(JSON.stringify({ t: "error", error: `no document ${msg.doc}` }));
      const peer: Peer = { clientId: msg.clientId, name: msg.name, color: msg.color };
      client = session.join(ws, peer);
      return;
    }
    if (!session || !client) return ws.send(JSON.stringify({ t: "error", error: "say hello first" }));
    try {
      session.handle(client, msg);
    } catch (e) {
      ws.send(JSON.stringify({ t: "error", error: String(e) }));
    }
  });
  ws.on("close", () => {
    if (session && client) session.leave(client);
  });
});

http.listen(Number(values.port), values.host, () => console.log(`listening on http://${values.host}:${values.port}`));

const stop = async () => {
  wss.close();
  http.close();
  await jobs.close();
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
