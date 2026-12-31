// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The mirror test's git host (B3c, server/test/mirror-test.ts): git's own http-backend over bare
// repositories, behind HTTP Basic auth, and a fake GitHub API for SharedCopper's GitHub App. A process
// of its own: the test runs git synchronously, which would block a server in its own event loop.
//
//   /gl/<owner>/<repo>.git/...   a plain host (GitLab, Gitea): username anything, password --token
//   /gh/<owner>/<repo>.git/...   "GitHub": username x-access-token, password a token minted below for
//                                that repository
//   /pub/<owner>/<repo>.git/...  a public repository: no auth, and only to read
//   (either) username "admin", password --admin: the test itself, as the repository's owner
//   GET  /api/v3/repos/<owner>/<repo>/installation          (the App's JWT) -> {id} if installed there
//   POST /api/v3/app/installations/<id>/access_tokens       (the App's JWT) -> {token, expires_at, ...}
//   GET  /api/v3/repos/<owner>/<repo>                        (a user's token, from signing in with the App) ->
//        {full_name, permissions} where the App is installed: --user-push's token may push, --user-read's
//        may only read; 404 elsewhere, 401 for any other token
//
//   node server/test/mirror-host.ts --port <p> --root <dir> --token <t> --admin <t> --app-id <id>
//        --public-key <pem file> --installed <owner/repo,...> --user-push <t> --user-read <t> --log <file.jsonl>
// Every request is a line of --log (no secrets: whether auth passed, and as whom).

import { spawn } from "node:child_process";
import { createPublicKey, randomBytes, verify } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { parseArgs } from "node:util";

const { values: o } = parseArgs({
  options: {
    port: { type: "string" },
    root: { type: "string" },
    token: { type: "string" },
    admin: { type: "string" },
    "app-id": { type: "string" },
    "public-key": { type: "string" },
    installed: { type: "string", default: "" },
    "user-push": { type: "string" },
    "user-read": { type: "string" },
    log: { type: "string" },
  },
});
for (const k of ["port", "root", "token", "admin", "app-id", "public-key", "log"] as const) if (!o[k]) throw new Error(`--${k} is required`);
const publicKey = createPublicKey(readFileSync(o["public-key"]!, "utf8"));
const installed = new Set(o.installed!.split(",").filter(Boolean));
const INSTALLATION = 77;
/** Minted installation tokens: token -> the repository it is for. */
const minted = new Map<string, string>();
const record = (e: Record<string, unknown>) => appendFileSync(o.log!, `${JSON.stringify({ at: Date.now(), ...e })}\n`);

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};

/** The App's JWT (RS256, iss = the App id), or why not. */
function appJwt(req: IncomingMessage): string | null {
  const m = /^bearer (.+)$/i.exec(String(req.headers.authorization ?? ""));
  if (!m) return "no bearer token";
  const [h, p, sig] = m[1].split(".");
  if (!sig) return "not a JWT";
  const header = JSON.parse(Buffer.from(h, "base64url").toString()) as { alg?: string };
  const payload = JSON.parse(Buffer.from(p, "base64url").toString()) as { iss?: string | number; exp?: number; iat?: number };
  if (header.alg !== "RS256") return `alg ${header.alg}`;
  if (!verify("RSA-SHA256", Buffer.from(`${h}.${p}`), publicKey, Buffer.from(sig, "base64url"))) return "bad signature";
  if (String(payload.iss) !== o["app-id"]) return `iss ${payload.iss}`;
  if (!payload.exp || payload.exp * 1000 < Date.now()) return "expired";
  return null;
}

async function api(req: IncomingMessage, res: ServerResponse, path: string) {
  const bad = appJwt(req);
  let m = /^\/repos\/([^/]+)\/([^/]+)\/installation$/.exec(path);
  if (m && req.method === "GET") {
    record({ api: "installation", repo: `${m[1]}/${m[2]}`, jwt: bad ?? "ok" });
    if (bad) return json(res, 401, { message: `Bad credentials (${bad})` });
    if (!installed.has(`${m[1]}/${m[2]}`)) return json(res, 404, { message: "Not Found" });
    return json(res, 200, { id: INSTALLATION, account: { login: m[1] }, app_id: Number(o["app-id"]) });
  }
  m = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path);
  if (m && req.method === "POST") {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}") as { repositories?: string[]; permissions?: Record<string, string> };
    record({ api: "access_tokens", installation: Number(m[1]), jwt: bad ?? "ok", repositories: body.repositories ?? null, permissions: body.permissions ?? null });
    if (bad) return json(res, 401, { message: `Bad credentials (${bad})` });
    if (Number(m[1]) !== INSTALLATION || body.repositories?.length !== 1) return json(res, 422, { message: "one repository, please" });
    const owner = [...installed].find((r) => r.endsWith(`/${body.repositories![0]}`));
    if (!owner) return json(res, 422, { message: "not installed there" });
    const token = `ghs_${randomBytes(18).toString("hex")}`;
    minted.set(token, owner);
    return json(res, 201, {
      token,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      permissions: body.permissions ?? { contents: "write", metadata: "read" },
      repository_selection: "selected",
      repositories: [{ id: 1, name: body.repositories![0], full_name: owner }],
    });
  }
  m = /^\/repos\/([^/]+)\/([^/]+)$/.exec(path);
  if (m && req.method === "GET") {
    // A user's token: what they may do there, seen through the App's installation
    const token = /^bearer (.+)$/i.exec(String(req.headers.authorization ?? ""))?.[1];
    const as = token && token === o["user-push"] ? "push" : token && token === o["user-read"] ? "read" : null;
    record({ api: "repo", repo: `${m[1]}/${m[2]}`, user: as ?? "unknown" });
    if (!as) return json(res, 401, { message: "Bad credentials" });
    if (!installed.has(`${m[1]}/${m[2]}`)) return json(res, 404, { message: "Not Found" });
    return json(res, 200, { full_name: `${m[1]}/${m[2]}`, permissions: { admin: false, push: as === "push", pull: true } });
  }
  return json(res, 404, { message: "Not Found" });
}

type Kind = "gl" | "gh" | "pub";

/** Who the request's Basic auth is, for the repository @a repo of host @a kind (null: refused). */
function who(req: IncomingMessage, kind: Kind, repo: string): string | null {
  if (kind === "pub") return "anyone";
  const m = /^Basic (.+)$/i.exec(String(req.headers.authorization ?? ""));
  if (!m) return null;
  const text = Buffer.from(m[1], "base64").toString();
  const user = text.slice(0, text.indexOf(":"));
  const pass = text.slice(text.indexOf(":") + 1);
  if (user === "admin" && pass === o.admin) return "admin";
  if (kind === "gl" && pass === o.token) return user || null;
  if (kind === "gh" && user === "x-access-token" && minted.get(pass) === repo) return "app";
  return null;
}

function git(req: IncomingMessage, res: ServerResponse, kind: Kind, owner: string, repo: string, rest: string, query: string) {
  const user = who(req, kind, `${owner}/${repo}`);
  record({ git: `${kind}/${owner}/${repo}`, rest, method: req.method, user: user ?? "refused", auth: req.headers.authorization ? "basic" : "none" });
  if (!user) {
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="test host"', "Content-Type": "text/plain" });
    return void res.end("authentication required\n");
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_PROJECT_ROOT: `${o.root}/${kind}`,
    GIT_HTTP_EXPORT_ALL: "1",
    PATH_INFO: `/${owner}/${repo}.git/${rest}`,
    REQUEST_METHOD: req.method ?? "GET",
    QUERY_STRING: query,
    CONTENT_TYPE: String(req.headers["content-type"] ?? ""),
    REMOTE_USER: user,
    REMOTE_ADDR: "127.0.0.1",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.receivepack",
    GIT_CONFIG_VALUE_0: String(kind !== "pub"),
    ...(req.headers["content-encoding"] ? { HTTP_CONTENT_ENCODING: String(req.headers["content-encoding"]) } : {}),
    ...(req.headers["git-protocol"] ? { HTTP_GIT_PROTOCOL: String(req.headers["git-protocol"]) } : {}),
    ...(req.headers["content-length"] !== undefined ? { CONTENT_LENGTH: String(req.headers["content-length"]) } : {}),
  };
  const cgi = spawn("git", ["http-backend"], { env, stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  let head = Buffer.alloc(0);
  let started = false;
  cgi.stdout.on("data", (d: Buffer) => {
    if (started) return void res.write(d);
    head = Buffer.concat([head, d]);
    const crlf = head.indexOf("\r\n\r\n");
    const lf = head.indexOf("\n\n");
    const end = crlf >= 0 && (lf < 0 || crlf < lf) ? crlf + 4 : lf >= 0 ? lf + 2 : -1;
    if (end < 0) return;
    let status = 200;
    const headers: Record<string, string> = {};
    for (const line of head.subarray(0, end).toString("latin1").split(/\r?\n/)) {
      const i = line.indexOf(":");
      if (i <= 0) continue;
      const k = line.slice(0, i).trim();
      const v = line.slice(i + 1).trim();
      if (k.toLowerCase() === "status") status = Number.parseInt(v, 10) || 500;
      else headers[k] = v;
    }
    started = true;
    res.writeHead(status, headers);
    if (end < head.length) res.write(head.subarray(end));
  });
  cgi.on("close", () => (started ? res.end() : (res.writeHead(500), res.end("http-backend failed\n"))));
  cgi.stdin.on("error", () => undefined);
  req.pipe(cgi.stdin);
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname.startsWith("/api/v3/")) return void api(req, res, url.pathname.slice(7)).catch((e) => json(res, 500, { message: String(e) }));
  const m = /^\/(gl|gh|pub)\/([^/]+)\/([^/]+?)(?:\.git)?\/(.*)$/.exec(url.pathname);
  if (m) return git(req, res, m[1] as Kind, m[2], m[3], m[4], url.searchParams.toString());
  res.writeHead(404);
  res.end();
});
server.listen(Number(o.port), "127.0.0.1", () => console.log(`mirror host listening on ${o.port}`));
process.on("SIGTERM", () => process.exit(0));
