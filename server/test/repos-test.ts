// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The repo model (plans/accounts-phase2.md step 3; plans/repo-model.md), without the core:
//  - repos (accounts-db.ts, asynchronous): a slug from the name, numbered when taken; an explicit slug
//    checked (malformed, reserved, taken); found by /<org>/<repo>; a rename or a transfer leaves the old
//    path redirecting, and a repo may take its own old name back; refs replaced as a whole; a refused
//    upload's repo deleted
//  - folders (plans/orgs-and-folders.md): nested, in the path; a folder and a repo share their parent's names;
//    paths resolve by walking from the org (a repo ends the walk); moving or renaming a folder keeps every path
//    under it redirecting; depth and cycles refused; only an empty folder goes; inherited roles (roleIn);
//    the repos a user reaches through their folders
//  - the git mapping (db.ts, synchronous) per repo and branch: each branch numbers its own commits
//  - the clean slate: a database with the old `projects` table, and a data dir with documents but no
//    database, stop the server with what to do
//
//   node --test server/test/repos-test.ts

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { AccountsDb, MAX_FOLDER_DEPTH, type Resolved } from "../src/accounts-db.ts";
import type { KiCadCore } from "../src/core.ts";
import { openData } from "../src/data.ts";
import { DB_FILE, MetaDb } from "../src/db.ts";
import * as t from "../src/db/schema.ts";
import type { JobRunner } from "../src/jobs.ts";
import { SlugError } from "../src/slugs.ts";

const dir = mkdtempSync(join(tmpdir(), "sc-repos-"));
const meta = new MetaDb(join(dir, DB_FILE));
const accounts = new AccountsDb(meta);
after(() => meta.close());

/** An org with an owner, straight in the database. */
async function org(slug: string) {
  const userId = `u-${slug}`;
  const now = new Date();
  meta.drizzle.insert(t.user).values({ id: userId, name: slug, email: `${slug}@example.com`, emailVerified: false, createdAt: now, updatedAt: now }).run();
  await accounts.createPersonalOrg({ userId, name: slug, slug });
  return (await accounts.orgBySlug(slug))!;
}

test("a repo's slug comes from its name, numbered when taken; an explicit one is checked", async () => {
  const o = await org("alice");
  const a = await accounts.createRepo({ orgId: o.id, name: "ESP-XB2 Head" });
  assert.equal(a.slug, "esp-xb2-head");
  assert.deepEqual([a.visibility, a.defaultBranch, a.mirrorMergePolicy, a.createdBy], ["private", "master", "auto-disjoint", null]);
  assert.equal((await accounts.createRepo({ orgId: o.id, name: "esp-xb2-head" })).slug, "esp-xb2-head-2");
  // Nothing usable in the name, or a reserved one: still a slug
  assert.equal((await accounts.createRepo({ orgId: o.id, name: "+++" })).slug, "repo");
  assert.equal((await accounts.createRepo({ orgId: o.id, name: "API" })).slug, "api-2");
  await assert.rejects(accounts.createRepo({ orgId: o.id, name: "x", slug: "Not A Slug" }), SlugError);
  await assert.rejects(accounts.createRepo({ orgId: o.id, name: "x", slug: "settings" }), SlugError);
  await assert.rejects(accounts.createRepo({ orgId: o.id, name: "x", slug: "esp-xb2-head" }), /taken/);
  // Another org may use the same slug
  const b = await org("bob");
  assert.equal((await accounts.createRepo({ orgId: b.id, name: "ESP-XB2 Head" })).slug, "esp-xb2-head");
  assert.deepEqual((await accounts.orgRepos(o.id)).map((r) => r.slug), ["api-2", "esp-xb2-head", "esp-xb2-head-2", "repo"]);
});

/** What /<path> names, in short: "repo <slug> rest=<rest>", "folder <slug>", "org <slug>" (+ " (redirect)"), or null. */
async function at(path: string) {
  const r: Resolved | null = await accounts.resolve(path.split("/"));
  if (!r) return null;
  const what = r.kind === "repo" ? `repo ${r.repo.slug}${r.rest.length ? ` rest=${r.rest.join("/")}` : ""}` : r.kind === "folder" ? `folder ${r.folder.slug}` : `org ${r.org.slug}`;
  return r.redirect ? `${what} (redirect)` : what;
}
const repoByPath = async (org: string, repo: string) => {
  const r = await accounts.resolve([org, repo]);
  return r?.kind === "repo" && !r.rest.length ? { repo: r.repo, redirect: r.redirect } : null;
};

test("renames and transfers leave the old path redirecting", async () => {
  const o = await org("carol");
  const other = await org("dave");
  const r = await accounts.createRepo({ orgId: o.id, name: "power board" });
  assert.deepEqual(await repoByPath("carol", "power-board"), { repo: r, redirect: false });

  const renamed = await accounts.moveRepo(r.id, { slug: "psu" });
  assert.equal((await repoByPath("carol", "psu"))?.redirect, false);
  const old = await repoByPath("carol", "power-board");
  assert.deepEqual([old?.repo.id, old?.repo.slug, old?.redirect], [r.id, "psu", true]);
  // The old name is kept for the redirect: a new repo doesn't get it
  assert.equal((await accounts.createRepo({ orgId: o.id, name: "power board" })).slug, "power-board-2");
  assert.equal(renamed.slug, "psu");

  // Its own old name back: allowed, and that redirect goes
  await accounts.moveRepo(r.id, { slug: "power-board" });
  assert.equal((await repoByPath("carol", "power-board"))?.redirect, false);
  assert.equal((await repoByPath("carol", "psu"))?.redirect, true);

  // To another org
  await accounts.moveRepo(r.id, { orgId: other.id });
  assert.equal((await repoByPath("dave", "power-board"))?.redirect, false);
  assert.deepEqual([(await repoByPath("carol", "power-board"))?.redirect, (await repoByPath("carol", "power-board"))?.repo.orgId], [true, other.id]);
  assert.equal(await repoByPath("carol", "nothing"), null);
});

test("folders: nested, in the path, sharing names with repos; resolved by walking; moves keep paths redirecting", async () => {
  const o = await org("acme");
  const customer = await accounts.createFolder({ orgId: o.id, name: "Customer A" });
  assert.equal(customer.slug, "customer-a");
  const rev = await accounts.createFolder({ orgId: o.id, parentId: customer.id, name: "Rev B", slug: "rev-b" });
  const board = await accounts.createRepo({ orgId: o.id, folderId: rev.id, name: "main board" });
  const top = await accounts.createRepo({ orgId: o.id, name: "tools" });
  // A folder and a repo share their parent's names (both ways); another parent may reuse them
  await assert.rejects(accounts.createRepo({ orgId: o.id, name: "x", slug: "customer-a" }), /taken/);
  await assert.rejects(accounts.createFolder({ orgId: o.id, name: "x", slug: "tools" }), /taken/);
  assert.equal((await accounts.createRepo({ orgId: o.id, name: "customer a" })).slug, "customer-a-2");
  assert.equal((await accounts.createRepo({ orgId: o.id, folderId: customer.id, name: "tools" })).slug, "tools");
  await assert.rejects(accounts.createFolder({ orgId: o.id, name: "x", slug: "Not A Slug" }), /lowercase/);

  // The walk: folders down, a repo ends it (the rest is the repo's), .git names the repo
  assert.equal(await at("acme"), "org acme");
  assert.equal(await at("acme/customer-a"), "folder customer-a");
  assert.equal(await at("acme/customer-a/rev-b"), "folder rev-b");
  assert.equal(await at("acme/customer-a/rev-b/main-board"), "repo main-board");
  assert.equal(await at("acme/customer-a/rev-b/main-board/hw/pcb"), "repo main-board rest=hw/pcb");
  assert.equal(await at("acme/customer-a/rev-b/main-board.git/info/refs"), "repo main-board rest=.git/info/refs");
  assert.equal(await at("acme/tools/-/settings"), "repo tools rest=-/settings");
  assert.equal(await at("acme/customer-a/nothing"), null);
  assert.equal(await at("nobody/x"), null);
  const names = (await accounts.repoNames([board.id, top.id]));
  assert.deepEqual(names.get(board.id), { org: "acme", orgId: o.id, folder: "customer-a/rev-b", repo: "main-board", path: "acme/customer-a/rev-b/main-board" });
  assert.equal(names.get(top.id)?.path, "acme/tools");

  // Renaming a folder: it and every path under it redirect, .git too
  await accounts.moveFolder(customer.id, { slug: "cust-a" });
  assert.equal(await at("acme/cust-a/rev-b/main-board"), "repo main-board");
  assert.equal(await at("acme/customer-a"), "folder cust-a (redirect)");
  assert.equal(await at("acme/customer-a/rev-b"), "folder rev-b (redirect)");
  assert.equal(await at("acme/customer-a/rev-b/main-board/hw"), "repo main-board rest=hw (redirect)");
  assert.equal(await at("acme/customer-a/rev-b/main-board.git/info/refs"), "repo main-board rest=.git/info/refs (redirect)");
  assert.equal(await at("acme/customer-a/rev-b/nothing"), null);
  // The old name stays taken for the redirect; the folder may take it back
  await assert.rejects(accounts.createFolder({ orgId: o.id, name: "x", slug: "customer-a" }), /taken/);
  // Moving a repo between folders: its old path redirects
  await accounts.moveRepo(board.id, { folderId: customer.id });
  assert.equal(await at("acme/cust-a/main-board"), "repo main-board");
  assert.equal(await at("acme/cust-a/rev-b/main-board"), "repo main-board (redirect)");
  assert.equal(await at("acme/customer-a/rev-b/main-board"), "repo main-board (redirect)", "an old path of an old path");
  await accounts.moveRepo(board.id, { folderId: null });
  assert.equal(await at("acme/main-board"), "repo main-board");
  // Moving a folder under another, and refusing cycles
  const other = await accounts.createFolder({ orgId: o.id, name: "other" });
  await accounts.moveFolder(rev.id, { parentId: other.id });
  assert.equal(await at("acme/other/rev-b"), "folder rev-b");
  assert.equal(await at("acme/cust-a/rev-b"), "folder rev-b (redirect)");
  await assert.rejects(accounts.moveFolder(other.id, { parentId: rev.id }), /into itself/);
  await assert.rejects(accounts.moveFolder(other.id, { parentId: other.id }), /into itself/);

  // Depth: at most MAX_FOLDER_DEPTH, creating or moving
  let parent: string | null = null;
  const chain: string[] = [];
  for (let i = 0; i < MAX_FOLDER_DEPTH; i++) chain.push((parent = (await accounts.createFolder({ orgId: o.id, parentId: parent, name: `d${i}` })).id));
  await assert.rejects(accounts.createFolder({ orgId: o.id, parentId: parent, name: "too deep" }), /nest at most/);
  await assert.rejects(accounts.moveFolder(other.id, { parentId: chain[MAX_FOLDER_DEPTH - 2] }), /nest at most/);

  // Only an empty folder goes; its trashed repos move up
  await assert.rejects(accounts.deleteFolder(other.id), /empty/);
  const leaf = await accounts.createFolder({ orgId: o.id, name: "leaf" });
  const trashed = await accounts.createRepo({ orgId: o.id, folderId: leaf.id, name: "old" });
  await accounts.trashRepo(trashed.id, "trash-1");
  await accounts.deleteFolder(leaf.id);
  assert.equal((await accounts.repo(trashed.id))?.folderId, null);
  assert.equal(await at("acme/leaf"), null);

  // Settings: a typed record per folder, merged; null-ish (undefined) unsets
  const set = await accounts.updateFolder(other.id, { settings: { a: 1 } as Record<string, unknown> });
  assert.deepEqual(set.settings, { a: 1 });
  assert.deepEqual((await accounts.updateFolder(other.id, { settings: { a: undefined } })).settings, {});
});

test("folder members: roles inherited down, only raising an org role; the repos a user reaches", async () => {
  const o = await org("widgets");
  const now = new Date();
  for (const id of ["u-cust", "u-view"]) meta.drizzle.insert(t.user).values({ id, name: id, email: `${id}@example.com`, emailVerified: false, createdAt: now, updatedAt: now }).run();
  await accounts.setMember(o.id, "u-view", "viewer");
  const a = await accounts.createFolder({ orgId: o.id, name: "a" });
  const b = await accounts.createFolder({ orgId: o.id, parentId: a.id, name: "b" });
  const inB = await accounts.createRepo({ orgId: o.id, folderId: b.id, name: "in b" });
  const outside = await accounts.createRepo({ orgId: o.id, name: "outside" });
  // Someone outside the org: a folder's member reaches it and what's in it, nothing else
  await accounts.setFolderMember(a.id, "u-cust", "viewer");
  assert.equal(await accounts.roleIn("u-cust", o.id, null), null);
  assert.equal(await accounts.roleIn("u-cust", o.id, a.id), "viewer");
  assert.equal(await accounts.roleIn("u-cust", o.id, b.id), "viewer");
  assert.deepEqual((await accounts.reposOf("u-cust")).map((r) => r.id), [inB.id]);
  // A deeper role raises; a folder role never lowers an org role
  await accounts.setFolderMember(b.id, "u-cust", "editor");
  assert.equal(await accounts.roleIn("u-cust", o.id, b.id), "editor");
  assert.equal(await accounts.roleIn("u-cust", o.id, a.id), "viewer");
  await accounts.setFolderMember(b.id, "u-view", "editor");
  assert.equal(await accounts.roleIn("u-view", o.id, b.id), "editor");
  assert.equal(await accounts.roleIn("u-view", o.id, a.id), "viewer");
  assert.equal(await accounts.roleIn("u-alice-none", o.id, b.id), null);
  assert.deepEqual((await accounts.reposOf("u-view")).map((r) => r.id).sort(), [inB.id, outside.id].sort());
  assert.deepEqual((await accounts.userFolders("u-cust")).map((f) => [f.org, f.path, f.role]), [["widgets", "a", "viewer"], ["widgets", "a/b", "editor"]]);
  assert.deepEqual((await accounts.folderMembers(b.id)).map((m) => [m.userId, m.role]), [["u-cust", "editor"], ["u-view", "editor"]]);
  assert.equal(await accounts.removeFolderMember(b.id, "u-cust"), true);
  assert.equal(await accounts.removeFolderMember(b.id, "u-cust"), false);
});

test("refs are replaced as a whole; a refused upload's repo is deleted", async () => {
  const o = await org("erin");
  const r = await accounts.createRepo({ orgId: o.id, name: "refs" });
  await accounts.setRefs(r.id, [
    { refName: "refs/heads/master", sha: "a".repeat(40), kind: "branch" },
    { refName: "refs/tags/v1", sha: "b".repeat(40), kind: "tag" },
  ]);
  assert.equal((await accounts.refs(r.id)).length, 2);
  await accounts.setRefs(r.id, [{ refName: "refs/heads/feat/usb-c", sha: "c".repeat(40), kind: "branch" }]);
  assert.deepEqual((await accounts.refs(r.id)).map((x) => x.refName), ["refs/heads/feat/usb-c"]);
  await accounts.deleteRepo(r.id);
  assert.equal(await accounts.repo(r.id), null);
  assert.deepEqual(await accounts.refs(r.id), []);
});

test("the git mapping is per repo and branch", async () => {
  const o = await org("frank");
  const r = await accounts.createRepo({ orgId: o.id, name: "git" });
  const c = (sha: string) => ({ sha, state: { schematic: 1, board: 2, imports: 0 }, kind: "edits" as const, at: 1 });
  meta.appendCommit(r.id, "master", c("1".repeat(40)));
  meta.appendCommit(r.id, "master", c("2".repeat(40)));
  meta.appendCommit(r.id, "feat/x", c("3".repeat(40)));
  assert.deepEqual(meta.commits(r.id, "master").map((x) => x.sha[0]), ["1", "2"]);
  assert.equal(meta.lastCommit(r.id, "feat/x")?.sha[0], "3");
  meta.setPendingPush(r.id, "feat/x", c("4".repeat(40)));
  assert.equal(meta.pendingPush(r.id, "master"), null);
  meta.clearCommits(r.id, "feat/x");
  assert.deepEqual([meta.commits(r.id, "feat/x").length, meta.pendingPush(r.id, "feat/x"), meta.commits(r.id, "master").length], [0, null, 2]);
});

test("a data dir from before the repo model stops the server", async () => {
  const oldDb = join(mkdtempSync(join(tmpdir(), "sc-old-db-")), DB_FILE);
  const c = new DatabaseSync(oldDb);
  c.exec("CREATE TABLE projects (id text PRIMARY KEY)");
  c.close();
  assert.throws(() => new MetaDb(oldDb), /from before the repo model/);

  const oldDir = mkdtempSync(join(tmpdir(), "sc-old-dir-"));
  mkdirSync(join(oldDir, "boards", "abc"), { recursive: true });
  writeFileSync(join(oldDir, "boards", "abc", "meta.json"), "{}");
  const opts = { core: null as unknown as KiCadCore, jobs: null as unknown as JobRunner, revision: null, snapshotEvery: 1, snapshotIntervalMs: 1, checkpointEvery: 1, idleMs: 0, log: () => {} };
  await assert.rejects(openData({ ...opts, dataDir: oldDir }), /has boards\/ but no sharedcopper\.db/);
});
