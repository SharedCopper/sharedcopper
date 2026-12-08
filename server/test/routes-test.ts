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
//  - caching headers per class: immutable, shared, shell (sendFile); public and immutable for a repo
//    readable signed out (tagged with the repo and org); private for everything repo-scoped until step 5
//
//   node --test server/test/routes-test.ts

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pageUrls, projectPaths, resolvePage, type RepoInfo } from "../../app/src/repo-urls.ts";
import { AccountsDb } from "../src/accounts-db.ts";
import { DB_FILE, MetaDb } from "../src/db.ts";
import * as t from "../src/db/schema.ts";
import type { GitBridge } from "../src/git.ts";
import { cacheHeaders, repoCacheHeaders, sendFile } from "../src/http.ts";
import { rawType, repoRoute, splitRef, type RepoHttp } from "../src/repo-http.ts";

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
  async file(project, rev, path) {
    return files.get(`${project} ${rev} ${path}`) ?? null;
  },
  async close() {},
};

const SHELL = "<!doctype html><title>SharedCopper</title>";
const appDir = join(dir, "app");
mkdirSync(join(appDir, "assets"), { recursive: true });
writeFileSync(join(appDir, "index.html"), SHELL);
writeFileSync(join(appDir, "assets", "main-abc123.js"), "export {};");
writeFileSync(join(appDir, "boards.html"), SHELL);
const deps: RepoHttp = { accounts, db: meta, git, shell: (req, res) => sendFile(req, res, appDir, "index.html", "shell") };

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
    res.writeHead(500);
    res.end(String(e));
  });
});

/** A request that never follows redirects. */
const get = (path: string, init: RequestInit = {}) => fetch(`${base}${path}`, { redirect: "manual", ...init });

let ids: { head: string; multi: string; alone: string; renamed: string };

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
  ids = { head: head.id, multi: multi.id, alone: alone.id, renamed: renamed.id };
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
    assert.equal(await r.text(), SHELL, path);
    assert.equal(r.headers.get("cache-control"), "no-cache", `${path}: the shell revalidates`);
  }
  for (const path of ["/alice/multi", "/alice/multi/-/board/hardware/sub", "/alice/nope", "/nobody/esp-head", "/alice/esp-head/-/settings"]) {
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

test("GET /api/repos/<org>/<repo>: the repo and its documents' URLs, private until step 5", async () => {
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
  // shell: tested with the pages above; private: everything repo-scoped above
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
