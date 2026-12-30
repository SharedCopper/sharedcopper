// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Repo URLs and caching classes (plans/accounts-phase2.md step 4 and "Visibility and caching"), without the
// core: repo-http.ts's routes over a real database, a fake git bridge and a fake app shell.
//  - the URL shapes (app/src/repo-urls.ts): a project's path in its repo, each document's canonical URL,
//    what a page URL opens
//  - pages: a project, a project's board alone, a board uploaded alone; nothing there is a 404
//  - canonical URLs: a renamed repo's old paths answer 301 (GET) or 308 (a push) to the same path under the
//    new name; route-shape aliases answer 302 / 307 (?ref=, a file's path, git's paths without .git)
//  - /-/tree, /-/blob, /-/raw: refs by the longest name (branch names with slashes), commit ids; raw bytes
//    with a safe type, a sandboxing CSP and an ETag (304)
//  - git: /<org>/<repo>.git goes to the repo's project; a board alone has no git remote
//  - the old /p/<id>, /b/<id> and /git/<id> are gone
//  - caching headers per class: immutable, shared, shell (sendPage: og:image made absolute, an ETag); public and immutable for a repo
//    readable signed out (tagged with the repo and org); private for every other repo's responses
//  - access (step 5, access.ts) on these routes: the signed out, a viewer, an editor, an owner, another org's
//    owner and a server admin × pages, files, the API, git fetch and push (401 with WWW-Authenticate for
//    git signed out; 404, never 403, for a repo someone can't read, before any redirect), /access, PATCH
//    (visibility needs the server and the org to allow public repos; a change purges the repo's cache tags,
//    and a failed purge is a 502 that says the change stands); a public repo's data the same for everyone
//  - step 6: GET /api/repos (a server admin: all; the viewer's orgs' repos; or the public ones), PATCH slug / org (a rename and a
//    transfer: the old names redirect, both purge), DELETE (owners: to the trash; an empty repo for good),
//    the repo's settings page
//  - folders (plans/orgs-and-folders.md): /<org>/<folder>/<repo> pages, git remotes and API paths; a folder's page
//    (the account shell, or the 404 of nothing there); a folder's member reaches what's in it, nothing else; PATCH
//    {folder} moves a repo (its old paths redirect, git's too); a renamed folder's paths redirect
//  - the CachePurger seam: Cloudflare's purge by tag against a fake API (chunks of 100, Bearer token, 429
//    retried after Retry-After, a refusal thrown), CACHE_PURGE / PUBLIC_REPOS config
//
// Who a request is comes from a test header here (x-test-user; git: a token "token-<user>" as the basic-auth
// password), through RepoHttp's viewer functions: the real sign-in (session cookies, API keys) is the server's
// (auth.ts), tested in accounts-test.ts and, on the running server, access-test.ts.
//
//   node --test server/test/routes-test.ts

import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { RepoDeleted, RepoList } from "../../app/src/account-types.ts";
import { pageUrls, projectPaths, resolvePage, type RepoInfo } from "../../app/src/repo-urls.ts";
import { Access, CloudflareCachePurger, cachePurgerFromEnv, publicReposPolicy, type AccessScope, type CachePurger, type Viewer } from "../src/access.ts";
import { AccountsDb } from "../src/accounts-db.ts";
import { DB_FILE, MetaDb } from "../src/db.ts";
import * as t from "../src/db/schema.ts";
import type { GitBridge } from "../src/git.ts";
import { cacheHeaders, repoCacheHeaders, sendFile, sendPage } from "../src/http.ts";
import { NO_LIMITS, Quotas } from "../src/quotas.ts";
import { rawType, repoRoute, splitRef, type RepoHttp } from "../src/repo-http.ts";
import { SlugError } from "../src/slugs.ts";

const dir = mkdtempSync(join(tmpdir(), "sc-routes-"));
const meta = new MetaDb(join(dir, DB_FILE));
const accounts = new AccountsDb(meta);

const PRIVATE = "private, no-store";

/** An org with an owner, straight in the database. */
async function org(slug: string) {
  const userId = `u-${slug}`;
  const now = new Date();
  meta.drizzle.insert(t.user).values({ id: userId, name: slug, email: `${slug}@example.com`, emailVerified: false, createdAt: now, updatedAt: now }).run();
  await accounts.createPersonalOrg({ userId, name: slug, slug });
  return (await accounts.orgBySlug(slug))!;
}

function addProject(id: string, repo: string, o: { dirPath?: string; name?: string; board?: string | null } = {}) {
  const name = o.name ?? id;
  meta.addProject(
    { id, repo, dirPath: o.dirPath ?? "", name, createdAt: Date.now(), root: `${name}.kicad_sch`, files: [], skipped: [], sheets: [], fileVersion: null, generatorVersion: null, board: o.board ?? null },
    [],
  );
  if (o.board) addBoard(o.board, repo, id);
}

function addBoard(id: string, repo: string, project?: string) {
  meta.addBoard({ id, name: id, createdAt: Date.now(), fileVersion: null, generatorVersion: null, hasPro: false, bytes: 1, repo, ...(project ? { project } : {}) });
}

// ---- The fake bridge: handle() says which project and path it got; file() serves a few files
const gitCalls: { project: string; rest: string; method: string }[] = [];
const files = new Map<string, { sha: string; bytes: Buffer }>([
  ["p-head refs/heads/master README.md", { sha: "a".repeat(40), bytes: Buffer.from("# Head\n") }],
  ["p-head refs/heads/master docs/board.png", { sha: "b".repeat(40), bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]) }],
  ["p-head refs/heads/master evil.html", { sha: "c".repeat(40), bytes: Buffer.from("<script>alert(1)</script>") }],
  ["p-head refs/heads/feature/x notes.md", { sha: "d".repeat(40), bytes: Buffer.from("feature\n") }],
  [`p-head ${"e".repeat(40)} README.md`, { sha: "f".repeat(40), bytes: Buffer.from("# Old\n") }],
]);
const git: GitBridge = {
  async handle(req, res, project, rest) {
    gitCalls.push({ project, rest, method: req.method ?? "" });
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("git");
  },
  async otherFiles() {
    return [];
  },
  async changeOtherFiles() {
    return [];
  },
  async copyOtherFiles() {},
  async renderFile() {
    return null;
  },
  async file(project, rev, path) {
    return files.get(`${project} ${rev} ${path}`) ?? null;
  },
  async close() {},
};

const SHELL = '<!doctype html><title>SharedCopper</title><meta property="og:image" content="/og.png" />';
const ORIGIN = "https://copper.example";
// (The shell as served: its og:image made absolute with the server's PUBLIC_URL)
const SERVED = SHELL.replace('content="/og.png"', `content="${ORIGIN}/og.png"`);
const appDir = join(dir, "app");
mkdirSync(join(appDir, "assets"), { recursive: true });
writeFileSync(join(appDir, "index.html"), SHELL);
const ACCOUNT_SHELL = "<!doctype html><title>SharedCopper account</title>";
writeFileSync(join(appDir, "account.html"), ACCOUNT_SHELL);
writeFileSync(join(appDir, "assets", "main-abc123.js"), "export {};");
writeFileSync(join(appDir, "boards.html"), SHELL);

// ---- Who: x-test-user names the user (as a session would); git's basic-auth password "token-<user>" (as a token)
const viewerOf = async (userId: string | undefined): Promise<Viewer | null> => {
  const u = userId ? await accounts.userInfo(userId) : null;
  return u ? { userId: u.id, name: u.name, admin: u.admin, via: "session" } : null;
};
/** The purges asked for; `failNext` makes the next one throw (as Cloudflare refusing). */
const purges: string[][] = [];
/** The access changes the routes reported (for the open connections to be checked again: collab-access-test.ts). */
const accessChanges: AccessScope[] = [];
let failNext = false;
const purger: CachePurger = {
  name: "test",
  async purge(tags) {
    if (failNext) {
      failNext = false;
      throw new Error("Cloudflare refused to purge the cache tags: 403 Authentication error");
    }
    purges.push(tags);
  },
};
const access = new Access(accounts, { publicRepos: true });
const deps: RepoHttp = {
  accounts,
  access,
  quotas: null,
  purger,
  db: meta,
  git,
  thumbnailOf: () => null,
  viewer: (req) => viewerOf(req.headers["x-test-user"] as string | undefined),
  async tokenViewer(req) {
    const h = req.headers.authorization;
    if (!h) return null;
    const password = Buffer.from(h.replace(/^basic /i, ""), "base64").toString().split(":")[1] ?? "";
    const m = /^token-(.+)$/.exec(password);
    return (m && (await viewerOf(m[1]))) || "invalid";
  },
  shell: (req, res, cache, page = "index.html") => sendPage(req, res, appDir, page, cache, ORIGIN),
  accessChanged: async (scope) => void accessChanges.push(scope),
  // (As main.ts, without the files: the documents' trash rows, then the repo's)
  async trashRepo(repo) {
    const content = meta.repoContent(repo.id);
    const deleted = [
      ...content.projects.map((p) => ({ kind: "project" as const, id: p.id, name: p.name, title: p.title })),
      ...content.boards.map((b) => ({ kind: "board" as const, id: b.id, name: b.name, title: b.title })),
    ];
    const folder = `test-${repo.id}`;
    for (const d of deleted) meta.setTrash(d.kind, d.id, folder);
    if (deleted.length) await accounts.trashRepo(repo.id, folder);
    else await accounts.deleteRepo(repo.id);
    return { deleted, trash: deleted.length ? [folder] : [] };
  },
};

let base = "";
const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url ?? "/", "http://x");
  const parts = decodeURIComponent(url.pathname).split("/").filter(Boolean);
  void (async () => {
    // As main.ts: the static classes first, then the repo routes, then nothing
    if (parts[0] === "assets" && sendFile(req, res, appDir, parts.join("/"), "immutable")) return;
    if (parts[0] === "shared" && sendFile(req, res, appDir, "boards.html", "shared")) return;
    if (await repoRoute(deps, req, res, parts, url)) return;
    res.writeHead(404);
    res.end();
  })().catch((e) => {
    // (As main.ts: an error's status, or 500)
    res.writeHead((e as { status?: number }).status ?? 500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: String((e as Error).message ?? e) }));
  });
});

/** A request as @a as (a user id; null: signed out) that never follows redirects. */
const get = (path: string, init: RequestInit = {}, as: string | null = "u-alice") =>
  fetch(`${base}${path}`, { redirect: "manual", ...init, headers: { ...(init.headers as Record<string, string>), ...(as ? { "x-test-user": as } : {}) } });
/** git's basic auth with @a user's token. */
const gitAs = (user: string, password = `token-${user}`) => ({ authorization: `Basic ${Buffer.from(`git:${password}`).toString("base64")}` });

let ids: { head: string; multi: string; alone: string; renamed: string; pub: string; bobs: string; aliceOrg: string };

before(async () => {
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const alice = await org("alice");
  const head = await accounts.createRepo({ orgId: alice.id, name: "ESP Head" });
  addProject("p-head", head.id, { name: "esp-head", board: "b-head" });
  const multi = await accounts.createRepo({ orgId: alice.id, name: "multi" });
  addProject("p-root", multi.id, { name: "main", board: "b-root" });
  addProject("p-sub", multi.id, { dirPath: "hardware/sub", name: "sub" });
  addProject("p-rev1", multi.id, { dirPath: "boards", name: "rev1" });
  addProject("p-rev2", multi.id, { dirPath: "boards", name: "rev2" });
  const alone = await accounts.createRepo({ orgId: alice.id, name: "lonely board" });
  addBoard("b-alone", alone.id);
  const renamed = await accounts.createRepo({ orgId: alice.id, name: "old name" });
  addProject("p-renamed", renamed.id, { name: "thing" });
  await accounts.moveRepo(renamed.id, { slug: "new-name" });
  await accounts.setRefs(head.id, [
    { refName: "refs/heads/master", sha: "1".repeat(40), kind: "branch" },
    { refName: "refs/heads/feature/x", sha: "2".repeat(40), kind: "branch" },
    { refName: "refs/tags/Rev-A", sha: "3".repeat(40), kind: "tag" },
  ]);
  // Alice's org's viewer and editor; Bob, another org's owner; Root, a server admin
  await org("vic");
  await org("ed");
  const bob = await org("bob");
  await org("root");
  meta.drizzle.update(t.user).set({ role: "admin" }).where(eq(t.user.id, "u-root")).run();
  await accounts.setMember(alice.id, "u-vic", "viewer");
  await accounts.setMember(alice.id, "u-ed", "editor");
  // A public repo of Alice's, and a private one of Bob's
  const pub = await accounts.createRepo({ orgId: alice.id, name: "open hw", visibility: "public" });
  addProject("p-pub", pub.id, { name: "open" });
  const bobs = await accounts.createRepo({ orgId: bob.id, name: "secret" });
  addProject("p-bob", bobs.id, { name: "secret" });
  ids = { head: head.id, multi: multi.id, alone: alone.id, renamed: renamed.id, pub: pub.id, bobs: bobs.id, aliceOrg: alice.id };
});

after(() => {
  server.close();
  meta.close();
});

test("repo-urls: projects' paths, canonical URLs, and what a page opens", () => {
  const content = meta.repoContent(ids.multi);
  assert.deepEqual(Object.fromEntries(projectPaths(content.projects)), { "p-root": "main", "p-sub": "hardware/sub", "p-rev1": "boards/rev1", "p-rev2": "boards/rev2" });
  const urls = pageUrls("/alice/multi", content);
  assert.deepEqual(urls.projects.get("p-root"), { path: "main", url: "/alice/multi/main", boardUrl: "/alice/multi/-/board/main" });
  assert.deepEqual(urls.projects.get("p-sub"), { path: "hardware/sub", url: "/alice/multi/hardware/sub", boardUrl: null });
  assert.deepEqual(resolvePage(content, "boards/rev2", false), { kind: "project", id: "p-rev2" });
  assert.deepEqual(resolvePage(content, "main", true), { kind: "board", id: "b-root", project: "p-root" });
  assert.equal(resolvePage(content, "", false), null, "several projects: no page of the repo's own yet");
  assert.equal(resolvePage(content, "boards", false), null);
  assert.equal(resolvePage(content, "hardware/sub", true), null, "a project without a board has no board page");
  // One project: the repo's own URL; in a directory, that directory too; at the root, its stem too
  const one = { projects: [{ id: "p", dirPath: "hardware/pcb", name: "pcb", board: "b" }], boards: [] };
  assert.deepEqual(pageUrls("/o/r", one).projects.get("p"), { path: "hardware/pcb", url: "/o/r", boardUrl: "/o/r/-/board" });
  assert.deepEqual(resolvePage(one, "", false), { kind: "project", id: "p" });
  assert.deepEqual(resolvePage(one, "hardware/pcb", false), { kind: "project", id: "p" });
  const root = { projects: [{ id: "p", dirPath: "", name: "esp", board: null }], boards: [] };
  assert.deepEqual(resolvePage(root, "esp", false), { kind: "project", id: "p" });
  // A board alone
  const alone = meta.repoContent(ids.alone);
  assert.deepEqual(pageUrls("/alice/lonely-board", alone).boards.get("b-alone"), "/alice/lonely-board");
  assert.deepEqual(resolvePage(alone, "", false), { kind: "board", id: "b-alone", project: null });
});

test("refs in a path: the longest branch or tag name, the default branch before git has any, commit ids", () => {
  const refs = [
    { refName: "refs/heads/feature", kind: "branch" as const },
    { refName: "refs/heads/feature/x", kind: "branch" as const },
    { refName: "refs/tags/v1", kind: "tag" as const },
    { refName: "refs/tags/feature", kind: "tag" as const },
  ];
  assert.deepEqual(splitRef(refs, "master", ["feature", "x", "a.md"]), { rev: "refs/heads/feature/x", name: "feature/x", path: "a.md", isDefault: false, pinned: false });
  assert.deepEqual(splitRef(refs, "master", ["feature", "a.md"])?.rev, "refs/heads/feature", "a branch wins over a tag of the same name");
  assert.deepEqual(splitRef(refs, "master", ["v1"]), { rev: "refs/tags/v1", name: "v1", path: "", isDefault: false, pinned: false });
  assert.deepEqual(splitRef([], "master", ["master", "docs", "x.md"]), { rev: "refs/heads/master", name: "master", path: "docs/x.md", isDefault: true, pinned: false });
  assert.equal(splitRef(refs, "master", ["abc1234", "x"])?.pinned, false, "a short commit id doesn't pin the bytes");
  assert.equal(splitRef(refs, "master", ["a".repeat(40), "x"])?.pinned, true);
  assert.equal(splitRef(refs, "master", ["nope", "x"]), null);
  assert.equal(splitRef(refs, "master", []), null);
});

test("pages: a project, its board alone, a board uploaded alone, each the app's shell; nothing else", async () => {
  for (const path of ["/alice/esp-head", "/alice/esp-head/-/board", "/alice/multi/main", "/alice/multi/boards/rev1", "/alice/multi/-/board/main", "/alice/lonely-board"]) {
    const r = await get(path);
    assert.equal(r.status, 200, path);
    assert.equal(await r.text(), SERVED, path);
    // (A private repo's page is the shell only for who may read it: no shared cache keeps it)
    assert.equal(r.headers.get("cache-control"), PRIVATE, `${path}: a private repo's page`);
  }
  const r = await get("/alice/open-hw", {}, null);
  assert.deepEqual([r.status, r.headers.get("cache-control")], [200, "no-cache"], "a public repo's page: the shell, revalidated");
  for (const path of ["/alice/multi", "/alice/multi/-/board/hardware/sub", "/alice/nope", "/nobody/esp-head", "/alice/esp-head/-/history"]) {
    const r = await get(path);
    assert.equal(r.status, 404, path);
    assert.equal(r.headers.get("cache-control"), PRIVATE, path);
  }
  assert.equal((await get("/alice/esp-head", { method: "POST" })).status, 405);
});

test("the old /p/<id>, /b/<id> and /git/<id> are gone, with no aliases", async () => {
  for (const path of ["/p/p-head", "/b/b-head", "/git/p-head/info/refs?service=git-upload-pack", "/git/p-head.git/info/refs?service=git-upload-pack"]) {
    const r = await get(path);
    assert.equal(r.status, 404, path);
    assert.equal(r.headers.get("location"), null, path);
  }
});

test("a renamed repo: 301 for GET and HEAD, 308 for anything else, to the same path and query", async () => {
  let r = await get("/alice/old-name");
  assert.deepEqual([r.status, r.headers.get("location")], [301, "/alice/new-name"]);
  r = await get("/alice/old-name/-/board?name=Alice&renderer=cairo");
  assert.deepEqual([r.status, r.headers.get("location")], [301, "/alice/new-name/-/board?name=Alice&renderer=cairo"]);
  r = await get("/alice/old-name", { method: "HEAD" });
  assert.equal(r.status, 301);
  r = await get("/alice/old-name.git/info/refs?service=git-upload-pack");
  assert.deepEqual([r.status, r.headers.get("location")], [301, "/alice/new-name.git/info/refs?service=git-upload-pack"]);
  r = await get("/alice/old-name.git/git-receive-pack", { method: "POST", body: "x" });
  assert.deepEqual([r.status, r.headers.get("location")], [308, "/alice/new-name.git/git-receive-pack"]);
  assert.equal(r.headers.get("cache-control"), PRIVATE);
  // The API follows it: its url is the new name
  const info = (await (await get("/api/repos/alice/old-name")).json()) as RepoInfo;
  assert.deepEqual([info.slug, info.url, info.projects[0].url], ["new-name", "/alice/new-name", "/alice/new-name"]);
});

test("route-shape aliases: 302 (307 keeps a push's method)", async () => {
  const cases: [string, RequestInit, number, string][] = [
    ["/alice/esp-head/info/refs?service=git-upload-pack", {}, 302, "/alice/esp-head.git/info/refs?service=git-upload-pack"],
    ["/alice/esp-head/git-receive-pack", { method: "POST", body: "x" }, 307, "/alice/esp-head.git/git-receive-pack"],
    ["/alice/multi/main?ref=master&name=Bob", {}, 302, "/alice/multi/main?name=Bob"],
    ["/alice/multi/main?ref=feature/x", {}, 302, "/alice/multi/-/tree/feature/x/main"],
    ["/alice/esp-head/docs/board.png", {}, 302, "/alice/esp-head/-/blob/master/docs/board.png"],
    ["/alice/esp-head/-/blob/master/docs/board.png", {}, 302, "/alice/esp-head/-/raw/master/docs/board.png"],
    ["/alice/esp-head/-/tree/master", {}, 302, "/alice/esp-head"],
    ["/alice/multi/-/tree/master/boards/rev1", {}, 302, "/alice/multi/boards/rev1"],
    ["/alice/multi/-/blob/master/hardware/sub", {}, 302, "/alice/multi/hardware/sub"],
  ];
  for (const [path, init, status, location] of cases) {
    const r = await get(path, init);
    assert.deepEqual([r.status, r.headers.get("location")], [status, location], path);
    assert.equal(r.headers.get("cache-control"), PRIVATE, path);
  }
  // No file browser yet: another ref's tree, or a directory that isn't a project
  assert.equal((await get("/alice/esp-head/-/tree/feature/x")).status, 404);
  assert.equal((await get("/alice/esp-head/-/tree/master/docs")).status, 404);
  assert.equal((await get("/alice/esp-head/-/tree/nope")).status, 404);
});

test("raw files: as git has them, a safe type, sandboxed, an ETag; private until the repo can be read signed out", async () => {
  let r = await get("/alice/esp-head/-/raw/master/README.md");
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "# Head\n");
  assert.equal(r.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.match(r.headers.get("content-security-policy") ?? "", /sandbox/);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal(r.headers.get("cache-control"), PRIVATE);
  assert.equal(r.headers.get("cache-tag"), null);
  const etag = r.headers.get("etag")!;
  assert.equal(etag, `"${"a".repeat(40)}"`);
  r = await get("/alice/esp-head/-/raw/master/README.md", { headers: { "If-None-Match": etag } });
  assert.equal(r.status, 304);
  // A page of the repo's is never served as HTML from this origin
  r = await get("/alice/esp-head/-/raw/master/evil.html");
  assert.equal(r.headers.get("content-type"), "text/plain; charset=utf-8");
  // An image by its extension; the viewer's URL gives the bytes to an <img> or with ?raw=1
  r = await get("/alice/esp-head/-/blob/master/docs/board.png", { headers: { "Sec-Fetch-Dest": "image" } });
  assert.deepEqual([r.status, r.headers.get("content-type")], [200, "image/png"]);
  r = await get("/alice/esp-head/-/blob/master/docs/board.png?raw=1");
  assert.deepEqual([r.status, r.headers.get("content-type")], [200, "image/png"]);
  // A branch with a slash in its name, a commit by id (pinned bytes, still private)
  r = await get("/alice/esp-head/-/raw/feature/x/notes.md");
  assert.deepEqual([r.status, await r.text()], [200, "feature\n"]);
  r = await get(`/alice/esp-head/-/raw/${"e".repeat(40)}/README.md`);
  assert.deepEqual([r.status, r.headers.get("cache-control")], [200, PRIVATE]);
  // Nothing there; a board alone has no git repository
  assert.equal((await get("/alice/esp-head/-/raw/master/nope.md")).status, 404);
  assert.equal((await get("/alice/esp-head/-/raw/master")).status, 404);
  assert.equal((await get("/alice/lonely-board/-/raw/master/x.kicad_pcb")).status, 404);
  assert.equal((await get("/alice/esp-head/-/raw/master/README.md", { method: "POST" })).status, 405);
  assert.equal(rawType("a.svg", Buffer.from("<svg/>")), "image/svg+xml");
  assert.equal(rawType("a.bin", Buffer.from([1, 0, 2])), "application/octet-stream");
});

test("git: /<org>/<repo>.git is the repo's project; a board alone has none", async () => {
  gitCalls.length = 0;
  let r = await get("/alice/esp-head.git/info/refs?service=git-upload-pack");
  assert.deepEqual([r.status, await r.text()], [200, "git"]);
  r = await get("/alice/esp-head.git/git-upload-pack", { method: "POST", body: "0000" });
  assert.equal(r.status, 200);
  assert.deepEqual(gitCalls, [
    { project: "p-head", rest: "info/refs", method: "GET" },
    { project: "p-head", rest: "git-upload-pack", method: "POST" },
  ]);
  r = await get("/alice/lonely-board.git/info/refs?service=git-upload-pack");
  assert.equal(r.status, 404);
  assert.match(await r.text(), /board uploaded alone has no git remote/);
  assert.equal((await get("/alice/multi.git/info/refs?service=git-upload-pack")).status, 404, "several projects: not yet");
});

test("GET /api/repos/<org>/<repo>: the repo and its documents' URLs (a private repo's: private)", async () => {
  let r = await get("/api/repos/alice/multi");
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), PRIVATE);
  const info = (await r.json()) as RepoInfo;
  assert.deepEqual([info.org, info.slug, info.url, info.gitUrl, info.defaultBranch, info.visibility], ["alice", "multi", "/alice/multi", "/alice/multi.git", "master", "private"]);
  assert.deepEqual(
    info.projects.map((p) => [p.id, p.path, p.url, p.boardUrl]),
    [
      ["p-root", "main", "/alice/multi/main", "/alice/multi/-/board/main"],
      ["p-sub", "hardware/sub", "/alice/multi/hardware/sub", null],
      ["p-rev1", "boards/rev1", "/alice/multi/boards/rev1", null],
      ["p-rev2", "boards/rev2", "/alice/multi/boards/rev2", null],
    ],
  );
  assert.deepEqual(info.boards, [], "a project's board is the project's");
  r = await get("/api/repos/alice/lonely-board");
  assert.deepEqual(((await r.json()) as RepoInfo).boards.map((b) => b.url), ["/alice/lonely-board"]);
  assert.equal((await get("/api/repos/alice/nope")).status, 404);
  assert.equal((await get("/api/repos/alice")).status, 404);
});

test("caching classes: each response's headers", async () => {
  // immutable: build-hashed app files
  let r = await get("/assets/main-abc123.js");
  assert.equal(r.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.ok(r.headers.get("etag"));
  // shared: the same bytes for everyone, revalidated
  r = await get("/shared");
  assert.equal(r.headers.get("cache-control"), "public, no-cache");
  const etag = r.headers.get("etag")!;
  assert.equal((await get("/shared", { headers: { "If-None-Match": etag } })).status, 304);
  // shell: the pages above, revalidated by ETag; private: everything repo-scoped above
  r = await get("/alice/open-hw", {}, null);
  assert.equal(await r.text(), SERVED);
  assert.equal((await get("/alice/open-hw", { headers: { "If-None-Match": r.headers.get("etag")! } }, null)).status, 304);
  assert.deepEqual(cacheHeaders("shell"), { "Cache-Control": "no-cache" });
  assert.deepEqual(cacheHeaders("private"), { "Cache-Control": PRIVATE });
  // public: only with tags (a visibility change must be able to purge it)
  assert.throws(() => cacheHeaders("public"), /cache tags/);
  // A repo's data: private unless readable signed out; then public (or immutable when the URL pins it), tagged
  assert.deepEqual(repoCacheHeaders({ repoId: "r1", orgId: "o1", readableSignedOut: false }), { "Cache-Control": PRIVATE });
  assert.deepEqual(repoCacheHeaders({ repoId: "r1", orgId: "o1", readableSignedOut: false, immutable: true }), { "Cache-Control": PRIVATE });
  assert.deepEqual(repoCacheHeaders({ repoId: "r1", orgId: "o1", readableSignedOut: true }), {
    "Cache-Control": "public, max-age=0, s-maxage=60, stale-while-revalidate=300",
    "Cache-Tag": "repo-r1,org-o1",
  });
  assert.deepEqual(repoCacheHeaders({ repoId: "r1", orgId: "o1", readableSignedOut: true, immutable: true }), {
    "Cache-Control": "public, max-age=31536000, immutable",
    "Cache-Tag": "repo-r1,org-o1",
  });
});

// ---- Access (step 5)

test("access: a private repo is a 404 to the signed out and to other orgs, even at its old name; its org and admins read it", async () => {
  const paths = ["/alice/esp-head", "/alice/esp-head/-/raw/master/README.md", "/api/repos/alice/esp-head", "/alice/old-name", "/api/repos/alice/old-name", "/alice/esp-head/-/tree/master"];
  for (const as of [null, "u-bob", "u-nobody"])
    for (const path of paths) {
      const r = await get(path, {}, as);
      const who = `${as ?? "signed out"} ${path}`;
      assert.equal(r.status, 404, who);
      assert.equal(r.headers.get("location"), null, `${who}: no redirect says it exists`);
      assert.equal(r.headers.get("cache-control"), PRIVATE, who);
      // (The whole path: where a repo's name ends in it only the server knows, so the answer says no more than was asked)
      assert.equal(await r.text(), path.startsWith("/api") ? JSON.stringify({ error: `no repo ${path.slice("/api/repos/".length)}` }) : `no repo ${path.slice(1)}\n`, `${who}: the same answer as for no repo`);
    }
  assert.equal((await get("/alice/no-such-repo", {}, null)).status, 404);
  for (const as of ["u-vic", "u-ed", "u-alice", "u-root"]) {
    assert.equal((await get("/alice/esp-head/-/raw/master/README.md", {}, as)).status, 200, as);
    assert.equal((await get("/alice/old-name", {}, as)).status, 301, as);
  }
  // Bob's own repo is his, not Alice's
  assert.equal((await get("/bob/secret", {}, "u-alice")).status, 404);
  assert.equal((await get("/bob/secret", {}, "u-bob")).status, 200);
});

test("access: /-/access says what each may do (per user: private)", async () => {
  const expect: [string | null, string, unknown][] = [
    [null, "/api/repos/alice/open-hw/-/access", { signedIn: false, level: "read", read: true, write: false, admin: false, member: null, copiedFrom: null }],
    ["u-bob", "/api/repos/alice/open-hw/-/access", { signedIn: true, level: "read", read: true, write: false, admin: false, member: null, copiedFrom: null }],
    ["u-vic", "/api/repos/alice/esp-head/-/access", { signedIn: true, level: "read", read: true, write: false, admin: false, member: null, copiedFrom: null }],
    ["u-ed", "/api/repos/alice/esp-head/-/access", { signedIn: true, level: "write", read: true, write: true, admin: false, member: null, copiedFrom: null }],
    ["u-alice", "/api/repos/alice/esp-head/-/access", { signedIn: true, level: "admin", read: true, write: true, admin: true, member: null, copiedFrom: null }],
    ["u-root", "/api/repos/alice/esp-head/-/access", { signedIn: true, level: "read", read: true, write: false, admin: false, member: null, copiedFrom: null }],
  ];
  for (const [as, path, body] of expect) {
    const r = await get(path, {}, as);
    assert.equal(r.status, 200, `${as} ${path}`);
    assert.deepEqual(await r.json(), body, `${as} ${path}`);
    assert.equal(r.headers.get("cache-control"), PRIVATE);
  }
  assert.equal((await get("/api/repos/alice/esp-head/-/access", {}, null)).status, 404);
  assert.equal((await get("/api/repos/alice/esp-head/-/access", {}, "u-bob")).status, 404);
});

test("access: git fetch needs read, push needs write; signed out git is asked for credentials", async () => {
  gitCalls.length = 0;
  const refs = "/alice/esp-head.git/info/refs?service=git-upload-pack";
  const pushRefs = "/alice/esp-head.git/info/refs?service=git-receive-pack";
  // Signed out: 401 with the challenge (for a repo that doesn't exist too: it says nothing)
  for (const path of [refs, pushRefs, "/alice/nope.git/info/refs?service=git-upload-pack"]) {
    const r = await get(path, {}, null);
    assert.equal(r.status, 401, path);
    assert.equal(r.headers.get("www-authenticate"), 'Basic realm="SharedCopper"', path);
  }
  // A token that isn't one: 401 again (git asks once more, then gives up)
  let r = await get(refs, { headers: gitAs("u-alice", "token-nobody") }, null);
  assert.deepEqual([r.status, r.headers.get("www-authenticate")], [401, 'Basic realm="SharedCopper"']);
  // Another org's owner: no such repo
  assert.equal((await get(refs, { headers: gitAs("u-bob") }, null)).status, 404);
  // A viewer fetches, but doesn't push
  assert.equal((await get(refs, { headers: gitAs("u-vic") }, null)).status, 200);
  r = await get(pushRefs, { headers: gitAs("u-vic") }, null);
  assert.equal(r.status, 403);
  assert.match(await r.text(), /not push/);
  assert.equal((await get("/alice/esp-head.git/git-receive-pack", { method: "POST", body: "0000", headers: gitAs("u-vic") }, null)).status, 403);
  // An editor and the owner push
  for (const u of ["u-ed", "u-alice"]) {
    assert.equal((await get(pushRefs, { headers: gitAs(u) }, null)).status, 200, u);
    assert.equal((await get("/alice/esp-head.git/git-receive-pack", { method: "POST", body: "0000", headers: gitAs(u) }, null)).status, 200, u);
  }
  // A server admin reads, but pushes only where they're a member
  assert.equal((await get(refs, { headers: gitAs("u-root") }, null)).status, 200);
  assert.equal((await get(pushRefs, { headers: gitAs("u-root") }, null)).status, 403);
  // A public repo: fetched signed out; a push asks for credentials
  assert.equal((await get("/alice/open-hw.git/info/refs?service=git-upload-pack", {}, null)).status, 200);
  r = await get("/alice/open-hw.git/info/refs?service=git-receive-pack", {}, null);
  assert.deepEqual([r.status, r.headers.get("www-authenticate")], [401, 'Basic realm="SharedCopper"']);
  assert.deepEqual(
    gitCalls.map((c) => `${c.project} ${c.rest} ${c.method}`),
    ["p-head info/refs GET", "p-head info/refs GET", "p-head git-receive-pack POST", "p-head info/refs GET", "p-head git-receive-pack POST", "p-head info/refs GET", "p-pub info/refs GET"],
    "only what was allowed reached git",
  );
});

test("a public repo: read signed out, its data the same for everyone (public, tagged)", async () => {
  const tags = `repo-${ids.pub},org-${ids.aliceOrg}`;
  for (const as of [null, "u-bob", "u-alice"]) {
    const r = await get("/api/repos/alice/open-hw", {}, as);
    assert.equal(r.status, 200, String(as));
    assert.equal(r.headers.get("cache-control"), "public, max-age=0, s-maxage=60, stale-while-revalidate=300");
    assert.equal(r.headers.get("cache-tag"), tags);
    assert.equal(r.headers.get("set-cookie"), null);
    assert.equal(((await r.json()) as RepoInfo).visibility, "public");
  }
  // Settings still need its owners
  assert.equal((await get("/api/repos/alice/open-hw", { method: "PATCH", body: "{}" }, null)).status, 403);
});

test("PATCH /api/repos/<org>/<repo>: owners only; visibility needs the server and the org; a change purges its tags", async () => {
  const patch = (body: unknown, as: string | null = "u-alice", path = "/api/repos/alice/multi") =>
    get(path, { method: "PATCH", body: JSON.stringify(body), headers: { "content-type": "application/json" } }, as);
  assert.equal((await patch({ visibility: "public" }, "u-vic")).status, 403);
  assert.equal((await patch({ visibility: "public" }, "u-ed")).status, 403);
  assert.equal((await patch({ visibility: "public" }, "u-bob")).status, 404);
  assert.equal((await patch({ visibility: "public" }, null)).status, 404);
  assert.equal((await patch({ visibility: "open" })).status, 400);
  assert.equal((await patch({ color: "red" })).status, 400);
  assert.equal(purges.length, 0, "nothing refused was purged");

  // Public: readable signed out at once, and its cache tags purged
  let r = await patch({ visibility: "public", description: "A board" });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), PRIVATE, "the answer to a PATCH is the owner's");
  assert.deepEqual(purges.pop(), [`repo-${ids.multi}`, `org-${ids.aliceOrg}`]);
  assert.deepEqual(accessChanges.splice(0), [{ repoId: ids.multi }], "its open connections are checked again");
  assert.equal((await get("/alice/multi/main", {}, null)).status, 200);
  // The same visibility again: nothing to purge, no access changed
  r = await patch({ description: "Still a board" });
  assert.equal(r.status, 200);
  assert.equal(purges.length, 0);
  assert.equal(accessChanges.length, 0);

  // The org stops allowing public repos: private to everyone outside it again (main.ts purges the org's tag)
  await accounts.setOrgSettings(ids.aliceOrg, { allowPublicRepos: false });
  assert.equal((await get("/alice/multi/main", {}, null)).status, 404);
  assert.equal((await get("/alice/multi/main", {}, "u-vic")).status, 200);
  r = await patch({ visibility: "public" }, "u-alice", "/api/repos/alice/esp-head");
  assert.equal(r.status, 400);
  assert.match(((await r.json()) as { error: string }).error, /organization doesn't allow public repos/);
  await accounts.setOrgSettings(ids.aliceOrg, { allowPublicRepos: true });

  // A purge that fails: 502, saying the change stands
  failNext = true;
  r = await patch({ visibility: "private" });
  assert.equal(r.status, 502);
  assert.match(((await r.json()) as { error: string }).error, /^saved, but the edge cache wasn't purged.*Cloudflare refused/);
  assert.equal((await accounts.repo(ids.multi))?.visibility, "private");
  assert.deepEqual(accessChanges.splice(0), [{ repoId: ids.multi }], "open connections are checked again even when the purge fails");
  assert.equal((await get("/alice/multi/main", {}, null)).status, 404);
});

test("GET /api/repos: a server admin, all; signed in, the repos of the viewer's orgs; signed out, the public ones (private either way)", async () => {
  const list = async (as: string | null) => {
    const r = await get("/api/repos", {}, as);
    assert.equal(r.status, 200, String(as));
    assert.equal(r.headers.get("cache-control"), PRIVATE, String(as));
    return (await r.json()) as RepoList;
  };
  const alice = await list("u-alice");
  assert.equal(alice.scope, "mine");
  const slugs = alice.repos.map((r) => `${r.org}/${r.slug}`);
  for (const s of ["alice/esp-head", "alice/multi", "alice/lonely-board", "alice/new-name", "alice/open-hw"]) assert.ok(slugs.includes(s), s);
  assert.ok(!slugs.includes("bob/secret"));
  const pub = alice.repos.find((r) => r.slug === "open-hw")!;
  assert.equal(pub.public, true);
  assert.equal(pub.url, "/alice/open-hw");
  assert.equal(alice.repos.find((r) => r.slug === "esp-head")!.public, false);
  // A member of Alice's org sees them too; Bob, his own
  assert.ok((await list("u-vic")).repos.some((r) => r.slug === "esp-head"));
  assert.deepEqual((await list("u-bob")).repos.map((r) => `${r.org}/${r.slug}`), ["bob/secret"]);
  // A server admin, everyone's (in no org: they read them all)
  const root = await list("u-root");
  assert.equal(root.scope, "all");
  const all = root.repos.map((r) => `${r.org}/${r.slug}`);
  for (const s of [...slugs, "bob/secret"]) assert.ok(all.includes(s), s);
  // Signed out: the public ones only
  const out = await list(null);
  assert.equal(out.scope, "public");
  assert.ok(out.repos.length > 0 && out.repos.every((r) => r.public), "only public repos");
  assert.ok(out.repos.some((r) => r.slug === "open-hw"));
});

test("PATCH slug and org: a rename and a transfer (into an org the owner can make repos in); old names redirect; both purge", async () => {
  const movable = await accounts.createRepo({ orgId: ids.aliceOrg, name: "movable" });
  addProject("p-movable", movable.id, { name: "movable" });
  const patch = (body: unknown, as: string | null = "u-alice", path = "/api/repos/alice/movable") =>
    get(path, { method: "PATCH", body: JSON.stringify(body), headers: { "content-type": "application/json" } }, as);
  assert.equal((await patch({ slug: "moved" }, "u-ed")).status, 403, "an editor can't rename");
  assert.equal((await patch({ slug: "Bad Slug" })).status, 400);
  assert.equal((await patch({ slug: "settings" })).status, 400, "reserved");
  assert.equal((await patch({ slug: "esp-head" })).status, 409, "taken");
  assert.equal(purges.length, 0);

  let r = await patch({ slug: "moved" });
  assert.equal(r.status, 200);
  assert.equal(((await r.json()) as RepoInfo).url, "/alice/moved");
  assert.deepEqual(purges.pop(), [`repo-${movable.id}`, `org-${ids.aliceOrg}`]);
  r = await get("/alice/movable/-/board", {}, "u-alice");
  assert.equal(r.status, 301);
  assert.equal(r.headers.get("location"), "/alice/moved/-/board");

  // Into Bob's org: Alice must be able to make repos there (an editor), and it keeps redirecting
  const bob = (await accounts.orgBySlug("bob"))!;
  r = await patch({ org: "bob" }, "u-alice", "/api/repos/alice/moved");
  assert.equal(r.status, 403);
  assert.equal((await patch({ org: "nobody-here" }, "u-alice", "/api/repos/alice/moved")).status, 403, "an org that doesn't exist: the same");
  await accounts.setMember(bob.id, "u-alice", "editor");
  r = await patch({ org: "bob" }, "u-alice", "/api/repos/alice/moved");
  assert.equal(r.status, 200);
  assert.equal(((await r.json()) as RepoInfo).url, "/bob/moved");
  assert.deepEqual(purges.pop(), [`repo-${movable.id}`, `org-${bob.id}`]);
  assert.deepEqual(accessChanges.splice(0), [{ repoId: movable.id }], "a transfer: its open connections are checked again");
  r = await get("/alice/moved", {}, "u-bob");
  assert.equal(r.status, 301);
  assert.equal(r.headers.get("location"), "/bob/moved");
  assert.equal((await get("/bob/moved", {}, "u-bob")).status, 200, "Bob's org's repo now");
  assert.equal((await get("/bob/moved", {}, "u-vic")).status, 404, "and no longer Alice's org's");
});

test("DELETE /api/repos/<org>/<repo>: owners only; its documents and the repo go to the trash; an empty repo goes for good", async () => {
  const doomed = await accounts.createRepo({ orgId: ids.aliceOrg, name: "doomed" });
  addProject("p-doomed", doomed.id, { name: "doomed", board: "b-doomed" });
  const del = (path: string, as: string | null = "u-alice") => get(path, { method: "DELETE" }, as);
  assert.equal((await del("/api/repos/alice/doomed", "u-ed")).status, 403);
  assert.equal((await del("/api/repos/alice/doomed", null)).status, 404);
  let r = await del("/api/repos/alice/doomed");
  assert.equal(r.status, 200);
  const gone = (await r.json()) as RepoDeleted;
  assert.deepEqual(gone.deleted.map((d) => `${d.kind} ${d.id}`), ["project p-doomed"]);
  assert.equal(gone.trash.length, 1);
  assert.deepEqual(purges.pop(), [`repo-${doomed.id}`, `org-${ids.aliceOrg}`]);
  assert.equal((await accounts.repo(doomed.id))?.trash, gone.trash[0]);
  assert.equal((await get("/api/repos/alice/doomed")).status, 404);
  assert.equal((await get("/alice/doomed")).status, 404);
  assert.equal(await accounts.freeSlug(ids.aliceOrg, null, "doomed"), "doomed-2", "its name stays taken while it's in the trash");

  const empty = await accounts.createRepo({ orgId: ids.aliceOrg, name: "empty" });
  r = await del("/api/repos/alice/empty");
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { deleted: [], trash: [] });
  assert.equal(await accounts.repo(empty.id), null);
  purges.length = 0;
});

test("/<org>/<repo>/-/settings: the account pages' shell, private; a 404 for who can't read the repo", async () => {
  const r = await get("/alice/esp-head/-/settings");
  assert.equal(r.status, 200);
  assert.equal(await r.text(), ACCOUNT_SHELL);
  assert.equal(r.headers.get("cache-control"), PRIVATE);
  assert.equal((await get("/alice/esp-head/-/settings", {}, null)).status, 404);
  assert.equal((await get("/alice/esp-head/-/settings/more")).status, 404);
});

test("a server that denies public repos: no repo is public, whatever its settings; levels() agrees with level()", async () => {
  const deny = new Access(accounts, { publicRepos: false });
  const pub = (await accounts.repo(ids.pub))!;
  assert.equal(await deny.isPublic(pub), false);
  assert.equal(await deny.level(null, pub), null);
  assert.equal(await access.level(null, pub), "read");
  const repos = [...(await accounts.repos([ids.head, ids.pub, ids.bobs])).values()];
  for (const u of [null, "u-vic", "u-ed", "u-alice", "u-bob", "u-root"]) {
    const v = await viewerOf(u ?? undefined);
    const all = await access.levels(v, repos);
    for (const repo of repos) assert.equal(all.get(repo.id), await access.level(v, repo), `${u} ${repo.slug}`);
  }
  assert.equal(publicReposPolicy("allow"), true);
  assert.equal(publicReposPolicy("deny"), false);
  assert.throws(() => publicReposPolicy(undefined), /PUBLIC_REPOS must be/);
});

test("folders: /<org>/<folder>/<repo> pages, git and the API; a folder's page; folder members; moves redirect", async () => {
  const acme = await org("acme-eng");
  await org("cust");
  const customer = await accounts.createFolder({ orgId: acme.id, name: "Customer" });
  const rev = await accounts.createFolder({ orgId: acme.id, parentId: customer.id, name: "Rev B", slug: "rev-b" });
  const mb = await accounts.createRepo({ orgId: acme.id, folderId: rev.id, name: "main board" });
  addProject("p-mb", mb.id, { name: "main-board", board: "b-mb" });
  // Someone outside the org, a viewer of the customer's folder: they reach what's in it, and nothing else
  await accounts.setFolderMember(customer.id, "u-cust", "viewer");
  const page = "/acme-eng/customer/rev-b/main-board";

  for (const as of ["u-acme-eng", "u-cust"]) {
    const r = await get(page, {}, as);
    assert.equal(r.status, 200, as);
    assert.equal(await r.text(), SERVED);
    assert.equal(r.headers.get("cache-control"), PRIVATE);
  }
  for (const as of [null, "u-bob"]) {
    const r = await get(page, {}, as);
    assert.equal(r.status, 404, `${as}`);
    assert.equal(await r.text(), `no repo ${page.slice(1)}\n`);
  }
  assert.equal((await get("/acme-eng/tools", {}, "u-cust")).status, 404, "the org's other repos aren't theirs");

  // A folder's page: the account pages' shell for who may see it; else the same 404 as nothing there
  for (const [as, path, status] of [
    ["u-cust", "/acme-eng/customer", 200],
    ["u-cust", "/acme-eng/customer/rev-b", 200],
    ["u-acme-eng", "/acme-eng/customer", 200],
    ["u-bob", "/acme-eng/customer", 404],
    [null, "/acme-eng/customer", 404],
    ["u-acme-eng", "/acme-eng/nothing-here", 404],
    ["u-acme-eng", "/acme-eng/customer/nothing", 404],
  ] as const) {
    const r = await get(path, {}, as);
    assert.equal(r.status, status, `${as} ${path}`);
    assert.equal(await r.text(), status === 200 ? ACCOUNT_SHELL : `no repo ${path.slice(1)}\n`, `${as} ${path}`);
  }

  // git: the remote is the repo's path + .git; a folder viewer fetches, doesn't push
  const info = `${page}.git/info/refs?service=git-upload-pack`;
  assert.equal((await get(info, { headers: gitAs("u-cust") }, null)).status, 200);
  assert.deepEqual(gitCalls.at(-1), { project: "p-mb", rest: "info/refs", method: "GET" });
  assert.equal((await get(`${page}.git/git-receive-pack`, { method: "POST", headers: gitAs("u-cust") }, null)).status, 403);
  assert.equal((await get(`${page}.git/git-receive-pack`, { method: "POST", headers: gitAs("u-acme-eng") }, null)).status, 200);
  assert.equal((await get(info, {}, null)).status, 401, "signed out: git asks for a token");

  // The API: the repo by its path; a project path after it comes back as `rest`; /-/access
  let r = await get(`/api/repos${page}`, {}, "u-cust");
  assert.equal(r.status, 200);
  const repoInfo = (await r.json()) as RepoInfo;
  assert.deepEqual([repoInfo.org, repoInfo.folder, repoInfo.slug, repoInfo.path, repoInfo.url, repoInfo.gitUrl, repoInfo.rest], ["acme-eng", "customer/rev-b", "main-board", "acme-eng/customer/rev-b/main-board", page, `${page}.git`, ""]);
  assert.equal(((await (await get(`/api/repos${page}/hw/pcb`, {}, "u-cust")).json()) as RepoInfo).rest, "hw/pcb");
  assert.equal(((await (await get(`/api/repos${page}/-/access`, {}, "u-cust")).json()) as { level: string }).level, "read");
  assert.equal((await get(`/api/repos${page}/-/access`, {}, "u-bob")).status, 404);
  const list = (await (await get("/api/repos", {}, "u-cust")).json()) as RepoList;
  assert.deepEqual(list.repos.map((x) => [x.path, x.folder, x.url]), [["acme-eng/customer/rev-b/main-board", "customer/rev-b", page]]);

  // Moving the repo: PATCH {folder} (owners; somewhere they can make repos); its old paths redirect, git's too
  assert.equal((await get(`/api/repos${page}`, { method: "PATCH", body: JSON.stringify({ folder: "" }) }, "u-cust")).status, 403);
  assert.equal((await get(`/api/repos${page}`, { method: "PATCH", body: JSON.stringify({ folder: "no/such" }) }, "u-acme-eng")).status, 403);
  assert.equal((await get(`/api/repos${page}`, { method: "PATCH", body: JSON.stringify({ folder: 7 }) }, "u-acme-eng")).status, 400);
  purges.length = 0;
  accessChanges.length = 0;
  r = await get(`/api/repos${page}`, { method: "PATCH", body: JSON.stringify({ folder: "customer" }) }, "u-acme-eng");
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal(((await r.json()) as RepoInfo).url, "/acme-eng/customer/main-board");
  assert.deepEqual(purges.splice(0), [[`repo-${mb.id}`, `org-${acme.id}`]]);
  assert.deepEqual(accessChanges.splice(0), [{ repoId: mb.id }], "inherited roles may differ there: its open connections are checked again");
  r = await get(`${page}/-/board?x=1`, {}, "u-acme-eng");
  assert.equal(r.status, 301);
  assert.equal(r.headers.get("location"), "/acme-eng/customer/main-board/-/board?x=1");
  r = await get(`${page}.git/git-receive-pack`, { method: "POST", headers: gitAs("u-acme-eng") }, null);
  assert.equal(r.status, 308);
  assert.equal(r.headers.get("location"), "/acme-eng/customer/main-board.git/git-receive-pack");
  // Out of the customer's folder: no longer theirs, at either path
  assert.equal((await get(`/api/repos/acme-eng/customer/main-board`, { method: "PATCH", body: JSON.stringify({ folder: null }) }, "u-acme-eng")).status, 200);
  assert.equal((await get("/acme-eng/main-board", {}, "u-cust")).status, 404);
  assert.equal((await get(page, {}, "u-cust")).status, 404, "an old path is a 404 to who can't read the repo, before any redirect");
  // A folder's editor may move repos into it, not out of the org's top level they can't reach
  await accounts.setFolderMember(rev.id, "u-cust", "editor");
  await accounts.setMember(acme.id, "u-cust", "viewer");
  assert.equal((await get(`/api/repos/acme-eng/main-board`, { method: "PATCH", body: JSON.stringify({ folder: "customer/rev-b" }) }, "u-cust")).status, 403, "moving needs the repo's admin level");
  assert.equal((await get(`/api/repos/acme-eng/main-board`, { method: "PATCH", body: JSON.stringify({ folder: "customer/rev-b" }) }, "u-acme-eng")).status, 200);

  // Renaming a folder: every path under it redirects to the same path under the new name
  await accounts.moveFolder(customer.id, { slug: "cust-a" });
  r = await get(`${page}/-/settings`, {}, "u-acme-eng");
  assert.equal(r.status, 301);
  assert.equal(r.headers.get("location"), "/acme-eng/cust-a/rev-b/main-board/-/settings");
  r = await get("/acme-eng/customer/rev-b?tab=x", {}, "u-cust");
  assert.equal(r.status, 301);
  assert.equal(r.headers.get("location"), "/acme-eng/cust-a/rev-b?tab=x");
  assert.equal((await get("/acme-eng/customer", {}, "u-bob")).status, 404, "an old folder path is a 404 to who can't see it");
  purges.length = 0;
  accessChanges.length = 0;
});

test("CACHE_PURGE: required with public repos; cloudflare needs a zone and a token", () => {
  assert.equal(cachePurgerFromEnv({}, false).name, "none");
  assert.throws(() => cachePurgerFromEnv({ CACHE_PURGE: "cloudflare" }, false), /needs PUBLIC_REPOS=allow/);
  assert.throws(() => cachePurgerFromEnv({}, true), /CACHE_PURGE must be/);
  assert.equal(cachePurgerFromEnv({ CACHE_PURGE: "none" }, true).name, "none");
  assert.throws(() => cachePurgerFromEnv({ CACHE_PURGE: "cloudflare", CLOUDFLARE_ZONE_ID: "nope", CLOUDFLARE_API_TOKEN: "t" }, true), /32-hex-digit/);
  assert.throws(() => cachePurgerFromEnv({ CACHE_PURGE: "cloudflare", CLOUDFLARE_ZONE_ID: "a".repeat(32) }, true), /CLOUDFLARE_API_TOKEN is required/);
  assert.equal(cachePurgerFromEnv({ CACHE_PURGE: "cloudflare", CLOUDFLARE_ZONE_ID: "a".repeat(32), CLOUDFLARE_API_TOKEN: "t" }, true).name, "cloudflare");
});

test("the Cloudflare purger: POST /zones/<zone>/purge_cache {tags}, 100 at a time, 429 retried, a refusal thrown", async () => {
  const zone = "0123456789abcdef0123456789abcdef";
  const seen: { path: string; auth: string; tags: string[] }[] = [];
  let answers: { status: number; body: unknown; headers?: Record<string, string> }[] = [];
  const fake = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen.push({ path: `${req.method} ${req.url}`, auth: String(req.headers.authorization), tags: (JSON.parse(Buffer.concat(chunks).toString()) as { tags: string[] }).tags });
      const a = answers.shift() ?? { status: 200, body: { success: true, errors: [], messages: [], result: { id: zone } } };
      res.writeHead(a.status, { "content-type": "application/json", ...a.headers });
      res.end(JSON.stringify(a.body));
    });
  });
  await new Promise<void>((ok) => fake.listen(0, "127.0.0.1", ok));
  const apiUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/client/v4`;
  try {
    const cf = new CloudflareCachePurger({ zoneId: zone, token: "cf-token", apiUrl });
    // 250 tags (and a duplicate): three requests of at most 100
    const many = Array.from({ length: 250 }, (_, i) => `repo-${i}`);
    await cf.purge([...many, "repo-0"]);
    const purgePath = `POST /client/v4/zones/${zone}/purge_cache`;
    assert.deepEqual(
      seen.map((s) => [s.path, s.auth, s.tags.length]),
      [
        [purgePath, "Bearer cf-token", 100],
        [purgePath, "Bearer cf-token", 100],
        [purgePath, "Bearer cf-token", 50],
      ],
    );
    assert.deepEqual(
      seen.flatMap((s) => s.tags),
      many,
    );
    // Rate limited (the Free plan: 5 a minute): retried after Retry-After
    seen.length = 0;
    answers = [{ status: 429, body: { success: false, errors: [{ code: 971, message: "Please wait and consider throttling your request speed" }] }, headers: { "retry-after": "1" } }];
    const t0 = Date.now();
    await cf.purge(["repo-x", "org-y"]);
    assert.equal(seen.length, 2);
    assert.ok(Date.now() - t0 >= 900, "waited as asked");
    // Refused (a token without Cache Purge): thrown at once, saying what Cloudflare said
    seen.length = 0;
    answers = [{ status: 403, body: { success: false, errors: [{ code: 10000, message: "Authentication error" }] } }];
    await assert.rejects(cf.purge(["repo-x"]), /Cloudflare refused to purge the cache tags repo-x: 403 Authentication error/);
    assert.equal(seen.length, 1, "a refusal isn't retried");
  } finally {
    fake.close();
  }
});

test("an org's alias: 302 / 307 to the main slug after the access check; make main moves the repo redirects", async () => {
  const bob = (await accounts.orgBySlug("bob"))!;
  await accounts.addOrgAlias(bob.id, "robert");
  // One namespace: taken names and reserved ones are refused
  for (const s of ["alice", "robert", "api", "Not A Slug"]) await assert.rejects(accounts.addOrgAlias(bob.id, s), SlugError, s);
  assert.equal((await accounts.orgBySlug("robert"))?.id, bob.id);
  assert.equal(await accounts.orgSlugTaken("robert"), true);

  let r = await get("/robert/secret/-/board?x=1", {}, "u-bob");
  assert.deepEqual([r.status, r.headers.get("location")], [302, "/bob/secret/-/board?x=1"]);
  r = await get("/robert/secret.git/git-receive-pack", { method: "POST", body: "x", headers: gitAs("u-bob") }, null);
  assert.deepEqual([r.status, r.headers.get("location")], [307, "/bob/secret.git/git-receive-pack"]);
  // Someone who can't read the repo learns nothing from the alias
  r = await get("/robert/secret", {}, "u-vic");
  assert.deepEqual([r.status, r.headers.get("location")], [404, null]);
  const info = (await (await get("/api/repos/robert/secret", {}, "u-bob")).json()) as RepoInfo;
  assert.equal(info.url, "/bob/secret");

  // A rename's redirect under the old main slug moves with it
  await accounts.moveRepo(ids.bobs, { slug: "hidden" });
  await accounts.makeOrgAliasMain(bob.id, "robert");
  await assert.rejects(accounts.makeOrgAliasMain(bob.id, "alice"), SlugError);
  assert.deepEqual(await accounts.orgAliases(bob.id), ["bob"]);
  assert.equal((await get("/robert/hidden", {}, "u-bob")).status, 200);
  r = await get("/robert/secret", {}, "u-bob");
  assert.deepEqual([r.status, r.headers.get("location")], [301, "/robert/hidden"]);
  r = await get("/bob/secret", {}, "u-bob");
  assert.deepEqual([r.status, r.headers.get("location")], [302, "/robert/hidden"]);

  // A removed alias names nothing
  assert.equal(await accounts.removeOrgAlias(bob.id, "bob"), true);
  assert.equal(await accounts.removeOrgAlias(bob.id, "bob"), false);
  assert.equal((await get("/bob/hidden", {}, "u-bob")).status, 404);
});

test("quotas: making a repo private, or moving one into an org, needs room there (a 403 naming the quota)", async () => {
  const q = new Quotas({ limits: { ...NO_LIMITS, privateRepos: 1 }, accounts, db: meta, meter: { bytes: async (paths) => (/^(users|orgs)\//.test(paths[0]) ? 0 : 400) }, inUse: () => [], docRepo: () => null });
  deps.quotas = q;
  try {
    const owner = await org("quota-a");
    const other = await org("quota-b");
    await accounts.setMember(other.id, "u-quota-a", "editor");
    await accounts.createRepo({ orgId: owner.id, name: "kept", visibility: "private" });
    const open = await accounts.createRepo({ orgId: owner.id, name: "open", visibility: "public" });
    addProject("p-quota-open", open.id, { name: "open" });
    const patch = (body: unknown, path = "/api/repos/quota-a/open") =>
      get(path, { method: "PATCH", body: JSON.stringify(body), headers: { "content-type": "application/json" } }, "u-quota-a");
    let r = await patch({ visibility: "private" });
    assert.equal(r.status, 403);
    assert.equal(((await r.json()) as { error: string }).error, '"quota-a" has 1 private repo (limit 1): make one public or delete one first (usage: /quota-a#usage)');
    assert.equal((await accounts.repo(open.id))?.visibility, "public", "nothing changed");
    // A server admin's limit for the org lets it
    await q.setOverride(owner.id, { privateRepos: 2 }, null);
    assert.equal((await patch({ visibility: "private" })).status, 200);
    // Into the other org: its storage must hold the repo's 400 bytes
    await q.setOverride(other.id, { privateRepos: 5, storageBytes: 300 }, null);
    r = await patch({ org: "quota-b" });
    assert.equal(r.status, 403);
    assert.match(((await r.json()) as { error: string }).error, /^"quota-b" uses 0 B of 300 B of storage, and this needs 400 B: delete something to make room/);
    assert.equal((await accounts.repo(open.id))?.orgId, owner.id, "it stays");
    await q.setOverride(other.id, { privateRepos: 0, storageBytes: null }, null);
    r = await patch({ org: "quota-b" });
    assert.equal(r.status, 403, "a private repo needs a private repo's room there too");
    assert.match(((await r.json()) as { error: string }).error, /^"quota-b" has 0 private repos \(limit 0\)/);
    await q.setOverride(other.id, null, null);
    assert.equal((await patch({ org: "quota-b" })).status, 200);
  } finally {
    deps.quotas = null;
  }
});
