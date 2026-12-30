// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Access on the running server (plans/accounts-phase2.md step 5, access.ts): a server of this checkout with a
// data dir, PUBLIC_REPOS=allow and CACHE_PURGE=cloudflare against a fake Cloudflare API (in this process), a
// KiCad project uploaded into the org "test", and its people signed in as test-org.ts signs tests in (admin.ts
// and a session cookie or a token; the server has no test route):
//
//   the signed out · a viewer · an editor · the owner · another org's owner · a server admin
//     × read (the project's info, a file, its page, the repo API, the project list)
//     × write (naming a version) × admin (the repo's settings, a mirror, deleting)
//     × git fetch and push (a token as the basic-auth password; 401 + WWW-Authenticate signed out)
//     × the WebSocket (the hello: a document they can't read is "no document"; a viewer's welcome is
//       read-only and their ops are rejected; the peer is the account: its name and user id)
//   uploads (into an org they can add repos to), copies (of what they can read; a private repo's is private), view state
//   per user (/api/viewstate)
//   public: an owner makes the repo public: the edge purged (repo and org tags), its data class `public`
//     with Cache-Tag and no cookie, read signed out (a guest watcher on the WebSocket); the org's owner
//     turns public repos off through better-auth's organization update: the org's tag purged, private again
//
//   node server/test/access-test.ts --core <dir> [--fonts <dir>] --fixture <dir> --out <dir> [--port 8795]
// --fixture: .cache/testboards/esp-xb2-import (live/: the project). Writes <out>/results.json; exits 1 if any
// check fails.

import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { WebSocket } from "ws";
import { testAccount, testSession, TEST_ORG, withTestAccount, type TestAccount } from "./test-org.ts";

const { values: opt } = parseArgs({
  options: {
    core: { type: "string" },
    fonts: { type: "string" },
    fixture: { type: "string" },
    out: { type: "string" },
    port: { type: "string", default: "8795" },
  },
});
for (const k of ["core", "fixture", "out"] as const) if (!opt[k]) throw new Error(`--${k} is required`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { zipSync } = createRequire(join(root, "server/src/main.ts"))("fflate") as typeof import("fflate");
const out = resolve(opt.out!);
mkdirSync(out, { recursive: true });
if (readdirSync(out).length) throw new Error(`${out} is not empty`);
const port = Number(opt.port);
const base = `http://127.0.0.1:${port}`;

const checks: { name: string; ok: boolean; detail?: unknown }[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks.push({ name, ok, ...(detail !== undefined ? { detail } : {}) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail !== undefined ? ` ${JSON.stringify(detail).slice(0, 900)}` : ""}`);
};

function readTree(dir: string) {
  const files: Record<string, Uint8Array> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else files[relative(dir, p).split("\\").join("/")] = new Uint8Array(readFileSync(p));
    }
  };
  walk(dir);
  return files;
}

// ---- The fake Cloudflare API: each purge's tags
const ZONE = "0123456789abcdef0123456789abcdef";
const purges: { path: string; auth: string; tags: string[] }[] = [];
const cloudflare = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    purges.push({ path: `${req.method} ${req.url}`, auth: String(req.headers.authorization), tags: (JSON.parse(Buffer.concat(chunks).toString() || "{}") as { tags?: string[] }).tags ?? [] });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ success: true, errors: [], messages: [], result: { id: ZONE } }));
  });
});
await new Promise<void>((ok) => cloudflare.listen(0, "127.0.0.1", ok));
const cloudflareUrl = `http://127.0.0.1:${(cloudflare.address() as AddressInfo).port}/client/v4`;

// ---- The server
const data = join(out, "data");
// The app's shell: a stand-in page (the pages' access is the server's, not the app's)
const app = join(out, "app");
mkdirSync(app);
writeFileSync(join(app, "index.html"), "<!doctype html><title>SharedCopper</title>");
const serverLog: string[] = [];
let server: ChildProcess | null = null;
async function startServer() {
  const args = withTestAccount([join(root, "server/src/main.ts"), "--core", opt.core!, "--port", String(port), "--data", data, "--app", app, "--public-repos", "allow", ...(opt.fonts ? ["--fonts", opt.fonts] : [])]);
  const s = spawn(process.execPath, args, {
    stdio: ["ignore", "pipe", "pipe"],
    // (PUBLIC_URL: better-auth trusts the page's origin for the organization update)
    env: { ...process.env, SHAREDCOPPER_REVISION: "access-test", PUBLIC_URL: base, CACHE_PURGE: "cloudflare", CLOUDFLARE_ZONE_ID: ZONE, CLOUDFLARE_API_TOKEN: "cf-test-token", CLOUDFLARE_API_URL: cloudflareUrl },
  });
  s.stdout!.on("data", (d) => serverLog.push(String(d)));
  s.stderr!.on("data", (d) => serverLog.push(String(d)));
  await new Promise<void>((ok, fail) => {
    const t = setInterval(() => {
      if (serverLog.join("").includes("listening on")) {
        clearInterval(t);
        ok();
      }
    }, 50);
    s.on("exit", (code) => {
      clearInterval(t);
      fail(new Error(`server exited ${code}: ${serverLog.join("").slice(-2000)}`));
    });
    setTimeout(() => fail(new Error("the server did not start")), 120000);
  });
  return s;
}

/** A request as @a who (null: signed out). */
const as = (who: TestAccount | null, path: string, init: RequestInit = {}) =>
  fetch(`${base}${path}`, { redirect: "manual", ...init, headers: { ...(init.headers as Record<string, string>), cookie: who?.cookie ?? "" } });
/** git's smart HTTP ref advertisement with @a who's token (basic auth; null: none). */
const gitRefs = (who: TestAccount | null, gitUrl: string, service: "git-upload-pack" | "git-receive-pack") =>
  fetch(`${base}${gitUrl}/info/refs?service=${service}`, { headers: who ? { authorization: `Basic ${Buffer.from(`git:${who.token}`).toString("base64")}` } : { cookie: "" } });

/** The WebSocket's hello for @a doc as @a who: the welcome (and what a group and an ERC job get), or the error. */
async function hello(who: TestAccount | null, doc: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/collab`, who ? { headers: { cookie: who.cookie } } : {});
  const msgs: Record<string, unknown>[] = [];
  ws.on("message", (d) => msgs.push(JSON.parse(String(d)) as Record<string, unknown>));
  await new Promise<void>((ok, fail) => {
    ws.once("open", () => ok());
    ws.once("error", fail);
  });
  ws.send(JSON.stringify({ t: "hello", doc, clientId: `c-${Math.random()}`, name: "Typed Name", color: "#123456" }));
  const until = async (f: () => boolean, ms = 60000) => {
    for (const t0 = Date.now(); !f() && Date.now() - t0 < ms; ) await new Promise((r) => setTimeout(r, 25));
    return f();
  };
  await until(() => msgs.some((m) => m.t === "welcome" || m.t === "error"));
  const welcome = msgs.find((m) => m.t === "welcome") as { you: { name: string; userId?: string }; readOnly?: boolean; seq: number } | undefined;
  let reject: unknown = null;
  let job: unknown = null;
  if (welcome?.readOnly) {
    // A read-only watcher's group and ERC job: refused before the session sees them
    ws.send(JSON.stringify({ t: "ops", gid: "g-test", baseSeq: welcome.seq, ops: [], sentAt: Date.now() }));
    ws.send(JSON.stringify({ t: "job", jid: "j-test", kind: "erc" }));
    await until(() => msgs.some((m) => m.t === "reject" && m.gid === "g-test"), 10000);
    await until(() => msgs.some((m) => m.t === "error"), 3000);
    reject = msgs.find((m) => m.t === "reject" && m.gid === "g-test") ?? null;
    job = msgs.find((m) => m.t === "error") ?? null;
  }
  ws.close();
  return { welcome, error: (msgs.find((m) => m.t === "error" && !welcome) as { error?: string } | undefined)?.error ?? null, reject, jobError: job };
}

let status = 0;
try {
  server = await startServer();
  const owner = testSession();
  const people = {
    "signed out": null,
    viewer: testAccount(data, { login: "vic", name: "Vic", role: "viewer" }),
    editor: testSession("Ed"),
    owner,
    "other org": testAccount(data, { login: "bob", name: "Bob" }),
    admin: testAccount(data, { login: "root", name: "Root", admin: true }),
  } satisfies Record<string, TestAccount | null>;

  // ---- The project, uploaded by its org's owner (private: the org's default)
  const live = readTree(join(opt.fixture!, "live"));
  const up = new FormData();
  up.set("zip", new Blob([zipSync(Object.fromEntries(Object.entries(live).map(([p, d]) => [`esp-xb2-head/${p}`, d])))]), "esp-xb2-head.zip");
  up.set("org", TEST_ORG);
  const res = await as(owner, "/api/projects", { method: "POST", body: up });
  const created = (await res.json()) as { id: string; board: string; url: string; gitUrl: string; uploadedBy?: string };
  check("upload: the owner's, into their org", res.status === 201 && created.uploadedBy === "Test", { status: res.status, created });
  const { id } = created;
  const slug = created.url.split("/")[2];
  const info = (await (await as(owner, `/api/projects/${id}`)).json()) as { files: { path: string }[] };
  const file = info.files[0].path;

  // ---- The matrix, on the private repo
  const expected: Record<string, { read: number; write: number; admin: number; fetch: number; push: number; ws: "none" | "read" | "write" }> = {
    "signed out": { read: 404, write: 404, admin: 404, fetch: 401, push: 401, ws: "none" },
    viewer: { read: 200, write: 403, admin: 403, fetch: 200, push: 403, ws: "read" },
    editor: { read: 200, write: 200, admin: 403, fetch: 200, push: 200, ws: "write" },
    owner: { read: 200, write: 200, admin: 200, fetch: 200, push: 200, ws: "write" },
    "other org": { read: 404, write: 404, admin: 404, fetch: 404, push: 404, ws: "none" },
    admin: { read: 200, write: 403, admin: 403, fetch: 200, push: 403, ws: "read" },
  };
  const privatePage = await as(people.viewer, created.url);
  check("private: its page is never kept by a shared cache (private, no-store)", privatePage.status === 200 && privatePage.headers.get("cache-control") === "private, no-store", privatePage.headers.get("cache-control"));
  for (const [who, account] of Object.entries(people)) {
    const e = expected[who];
    const reads = await Promise.all([`/api/projects/${id}`, `/api/projects/${id}/files/${file}`, created.url, `/api/repos/${TEST_ORG}/${slug}`].map(async (p) => (await as(account, p)).status));
    const listed = ((await (await as(account, "/api/projects")).json()) as { id: string }[]).some((p) => p.id === id);
    const write = (await as(account, `/api/projects/${id}/schematic/history/names/0`, { method: "PUT", body: JSON.stringify({ name: `Named by ${who}` }) })).status;
    const admin = (await as(account, `/api/repos/${TEST_ORG}/${slug}`, { method: "PATCH", body: JSON.stringify({ description: `set by ${who}` }) })).status;
    const fetchStatus = (await gitRefs(account, created.gitUrl, "git-upload-pack")).status;
    const push = await gitRefs(account, created.gitUrl, "git-receive-pack");
    const ws = await hello(account, `sch:${id}`);
    const wsLevel = !ws.welcome ? "none" : ws.welcome.readOnly ? "read" : "write";
    const got = { read: reads.every((s) => s === reads[0]) ? reads[0] : reads, write, admin, fetch: fetchStatus, push: push.status, ws: wsLevel };
    check(`${who}: read ${e.read}, write ${e.write}, admin ${e.admin}, git fetch ${e.fetch} / push ${e.push}, WebSocket ${e.ws}`, JSON.stringify(got) === JSON.stringify(e), got);
    check(`${who}: the project list ${e.read === 200 ? "has" : "hasn't"} it`, listed === (e.read === 200));
    if (e.fetch === 401 || e.push === 401) check(`${who}: git is asked for credentials`, push.headers.get("www-authenticate") === 'Basic realm="SharedCopper"');
    if (ws.welcome)
      check(
        `${who}: the WebSocket's peer is the account (not the typed name)${ws.welcome.readOnly ? "; its group rejected and its job refused, read only" : ""}`,
        ws.welcome.you.name === account!.name &&
          ws.welcome.you.userId === account!.userId &&
          (!ws.welcome.readOnly || (/read only/.test(String((ws.reject as { error?: string } | null)?.error)) && /read only/.test(String((ws.jobError as { error?: string } | null)?.error)))),
        ws,
      );
    else check(`${who}: the WebSocket says there's no such document`, ws.error === `no document sch:${id}`, ws.error);
  }

  // ---- A script's token (Authorization: Bearer) on the API and the repo routes
  const bearer = (who: TestAccount, path: string) => fetch(`${base}${path}`, { headers: { authorization: `Bearer ${who.token}` } });
  const byToken = await Promise.all([`/api/repos/${TEST_ORG}/${slug}`, `/api/projects/${id}`].map(async (p) => (await bearer(people.viewer, p)).status));
  const badToken = await fetch(`${base}/api/repos/${TEST_ORG}/${slug}`, { headers: { authorization: "Bearer scp_not-a-token" } });
  check("a token as a Bearer header reads the repo and its project; a bad one is a 401", byToken.every((s) => s === 200) && badToken.status === 401, { byToken, bad: badToken.status });

  // ---- Uploads, mirrors, deleting
  const viewerUp = new FormData();
  viewerUp.set("zip", new Blob([zipSync(Object.fromEntries(Object.entries(live).map(([p, d]) => [`x/${p}`, d])))]), "x.zip");
  viewerUp.set("org", TEST_ORG);
  check("upload: a viewer can't add repos to the org (403)", (await as(people.viewer, "/api/projects", { method: "POST", body: viewerUp })).status === 403);
  check("upload: another org's owner can't see it (404)", (await as(people["other org"], "/api/projects", { method: "POST", body: viewerUp })).status === 404);
  check("upload: signed out (401)", (await as(null, "/api/projects", { method: "POST", body: viewerUp })).status === 401);
  check("mirror: an editor can't set one (403)", (await as(people.editor, `/api/projects/${id}/mirror`, { method: "PUT", body: JSON.stringify({ kind: "token", url: "https://example.com/a/b.git", token: "x" }) })).status === 403);
  check("delete: an editor can't (403)", (await as(people.editor, `/api/projects/${id}`, { method: "DELETE" })).status === 403);

  // ---- Copies (POST /api/projects with `copy`): of any repo one can read, into an org they can add repos to; a private
  // one's copy is private, whatever that org's new repos are
  const copy = async (who: TestAccount | null, org?: string) => {
    const r = await as(who, "/api/projects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ copy: `${TEST_ORG}/${slug}`, name: "Copied", org }) });
    return { status: r.status, body: (await r.json()) as { url: string; error?: string } };
  };
  /** @a who's own org makes new repos public. */
  const publicByDefault = async (who: TestAccount) => {
    const orgs = (await (await as(who, "/api/auth/organization/list", { headers: { origin: base } })).json()) as { id: string; slug: string }[];
    const organizationId = orgs.find((o) => o.slug !== TEST_ORG)!.id;
    return (await as(who, "/api/auth/organization/update", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ organizationId, data: { defaultVisibility: "public" } }) })).status;
  };
  const refusedCopies = { "other org": (await copy(people["other org"])).status, "signed out": (await copy(null)).status, "viewer, into the org": (await copy(people.viewer, TEST_ORG)).status };
  check("copy: not of a repo one can't see (404), signed out (401), or into an org one can't add repos to (403)", Object.values(refusedCopies).join() === "404,401,403", refusedCopies);
  const defaults = [await publicByDefault(people.viewer), await publicByDefault(people["other org"])];
  const vics = await copy(people.viewer);
  check("copy: a viewer's, into their own org: private as the original is, though new repos there are public", defaults.join() === "200,200" && vics.status === 201 && (await as(people.viewer, `/api/repos${vics.body.url}`)).status === 200 && (await as(null, `/api/repos${vics.body.url}`)).status === 404, { defaults, vics });

  // ---- View state: each user's own
  const vs = `/api/viewstate/${created.board}`;
  const put = await as(people.editor, vs, { method: "PUT", body: JSON.stringify({ state: { grid: 254000, polar: true } }) });
  const mine = (await (await as(people.editor, vs)).json()) as { state: unknown };
  const theirs = (await (await as(people.viewer, vs)).json()) as { state: unknown };
  check(
    "view state: kept per user on the server; another org's owner can't see the board (404), signed out is a 401",
    put.status === 204 && JSON.stringify(mine.state) === JSON.stringify({ grid: 254000, polar: true }) && theirs.state === null && (await as(people["other org"], vs)).status === 404 && (await as(null, vs)).status === 401,
    { put: put.status, mine, theirs },
  );

  // ---- Public: the owner makes it public
  purges.length = 0;
  const pub = await as(owner, `/api/repos/${TEST_ORG}/${slug}`, { method: "PATCH", body: JSON.stringify({ visibility: "public" }) });
  const repoInfo = await as(null, `/api/repos/${TEST_ORG}/${slug}`);
  const tags = repoInfo.headers.get("cache-tag") ?? "";
  const [repoTag, orgTag] = tags.split(",");
  check(
    "public: the edge purged (the repo's and its org's tags, Cloudflare's API with the token)",
    pub.status === 200 && purges.length === 1 && purges[0].path === `POST /client/v4/zones/${ZONE}/purge_cache` && purges[0].auth === "Bearer cf-test-token" && purges[0].tags.join(",") === tags && /^repo-/.test(repoTag) && /^org-/.test(orgTag),
    { status: pub.status, purges, tags },
  );
  const pageRes = await as(null, created.url);
  check("public: its page signed out (the shell, revalidated: class shell)", pageRes.status === 200 && pageRes.headers.get("cache-control") === "no-cache", { status: pageRes.status, cache: pageRes.headers.get("cache-control") });
  const fileRes = await as(null, `/api/projects/${id}/files/${file}`);
  check(
    "public: its data read signed out, class public, tagged, no cookie",
    repoInfo.status === 200 &&
      fileRes.status === 200 &&
      fileRes.headers.get("cache-control") === "public, max-age=0, s-maxage=60, stale-while-revalidate=300" &&
      fileRes.headers.get("cache-tag") === tags &&
      fileRes.headers.get("set-cookie") === null,
    { status: fileRes.status, cache: fileRes.headers.get("cache-control"), tag: fileRes.headers.get("cache-tag") },
  );
  const anon = await hello(null, `sch:${id}`);
  check("public: signed out, a guest watcher on the WebSocket (read only)", anon.welcome?.readOnly === true && anon.welcome.you.name === "Guest" && anon.welcome.you.userId === undefined, anon.welcome?.you);
  check("public: a write signed out asks for a sign-in (401)", (await as(null, `/api/projects/${id}/schematic/history/names/0`, { method: "PUT", body: JSON.stringify({ name: "x" }) })).status === 401);
  check("public: git fetch signed out works; push asks for credentials", (await gitRefs(null, created.gitUrl, "git-upload-pack")).status === 200 && (await gitRefs(null, created.gitUrl, "git-receive-pack")).status === 401);
  const access = (await (await as(null, `/api/repos/${TEST_ORG}/${slug}/-/access`)).json()) as { level: string; write: boolean };
  check("public: /-/access for the signed out says read only", access.level === "read" && access.write === false, access);

  const bobs = await copy(people["other org"]);
  check("copy: a public repo's, by another org's owner: as their org's new repos are (public)", bobs.status === 201 && (await as(null, `/api/repos${bobs.body.url}`)).status === 200, bobs);

  // ---- The org's owner turns public repos off (better-auth's organization update: the org's tag purged)
  purges.length = 0;
  const orgId = orgTag.slice("org-".length);
  const upd = await as(owner, "/api/auth/organization/update", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ organizationId: orgId, data: { allowPublicRepos: false } }) });
  check(
    "org settings: public repos off; the org's tag purged; the repo is private again",
    upd.status === 200 && purges.length === 1 && purges[0].tags.join() === orgTag && (await as(null, `/api/repos/${TEST_ORG}/${slug}`)).status === 404 && (await as(people.viewer, `/api/repos/${TEST_ORG}/${slug}`)).status === 200,
    { status: upd.status, body: upd.status === 200 ? undefined : await upd.text(), purges },
  );
  const bad = await as(owner, "/api/auth/organization/update", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ organizationId: orgId, data: { defaultVisibility: "everyone" } }) });
  check("org settings: a bad default visibility is refused (400)", bad.status === 400, bad.status);
  const byEditor = await as(people.editor, "/api/auth/organization/update", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ organizationId: orgId, data: { allowPublicRepos: true } }) });
  check("org settings: an editor can't change them", byEditor.status === 403 || byEditor.status === 401, byEditor.status);

  // ---- The owner deletes it
  check("delete: the owner can", (await as(owner, `/api/projects/${id}`, { method: "DELETE" })).status === 200);
} catch (e) {
  check("the test ran to the end", false, String((e as Error).stack ?? e));
} finally {
  if (server && server.exitCode === null) {
    const exited = new Promise((r) => server!.once("exit", r));
    server.kill("SIGTERM");
    await exited;
  }
  cloudflare.close();
  writeFileSync(join(out, "server.log"), serverLog.join(""));
  writeFileSync(join(out, "results.json"), JSON.stringify({ checks }, null, 2));
  const failed = checks.filter((c) => !c.ok);
  console.log(`\n${checks.length - failed.length}/${checks.length} passed`);
  status = failed.length ? 1 : 0;
}
process.exit(status);
