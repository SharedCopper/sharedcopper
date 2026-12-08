// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The repo model (plans/accounts-phase2.md step 3; plans/repo-model.md), without the core:
//  - repos (accounts-db.ts, asynchronous): a slug from the name, numbered when taken; an explicit slug
//    checked (malformed, reserved, taken); found by /<org>/<repo>; a rename or a transfer leaves the old
//    path redirecting, and a repo may take its own old name back; refs replaced as a whole; a refused
//    upload's repo deleted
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
import { AccountsDb } from "../src/accounts-db.ts";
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

test("renames and transfers leave the old path redirecting", async () => {
  const o = await org("carol");
  const other = await org("dave");
  const r = await accounts.createRepo({ orgId: o.id, name: "power board" });
  assert.deepEqual(await accounts.repoByPath("carol", "power-board"), { repo: r, redirect: false });

  const renamed = await accounts.moveRepo(r.id, { slug: "psu" });
  assert.equal((await accounts.repoByPath("carol", "psu"))?.redirect, false);
  const old = await accounts.repoByPath("carol", "power-board");
  assert.deepEqual([old?.repo.id, old?.repo.slug, old?.redirect], [r.id, "psu", true]);
  // The old name is kept for the redirect: a new repo doesn't get it
  assert.equal((await accounts.createRepo({ orgId: o.id, name: "power board" })).slug, "power-board-2");
  assert.equal(renamed.slug, "psu");

  // Its own old name back: allowed, and that redirect goes
  await accounts.moveRepo(r.id, { slug: "power-board" });
  assert.equal((await accounts.repoByPath("carol", "power-board"))?.redirect, false);
  assert.equal((await accounts.repoByPath("carol", "psu"))?.redirect, true);

  // To another org
  await accounts.moveRepo(r.id, { orgId: other.id });
  assert.equal((await accounts.repoByPath("dave", "power-board"))?.redirect, false);
  assert.deepEqual([(await accounts.repoByPath("carol", "power-board"))?.redirect, (await accounts.repoByPath("carol", "power-board"))?.repo.orgId], [true, other.id]);
  assert.equal(await accounts.repoByPath("carol", "nothing"), null);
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
