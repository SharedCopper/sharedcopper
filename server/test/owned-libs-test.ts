// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Each user's own libraries and each organization's (server/src/owned-libs.ts, plans/library-tables.md), on a fresh
// database, without the core:
//
//  - files added, replaced and removed, read back, one user's never another's; a blob no file is any more goes
//  - `expect`: a save made from files that changed since is a 409 and saves nothing; two saves at once run in turn
//  - only library tables, the switches and library files, by clean paths
//  - their bytes count in the user's personal org, and go with the account
//  - an organization's are nobody's own, count in it, and are read by everyone with a role in it or in a folder of it,
//    changed by its editors and owners, and nothing to anyone else
//  - a project's design block libraries: their sheets and layouts are library files, not the project's sheets and board
//
//   node --test server/test/owned-libs-test.ts

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Access, type Viewer } from "../src/access.ts";
import { AccountsDb } from "../src/accounts-db.ts";
import { FsBlobStore, sha256 } from "../src/blobs.ts";
import { DB_FILE, MetaDb } from "../src/db.ts";
import * as t from "../src/db/schema.ts";
import { ImportError } from "../src/import.ts";
import { kindOf, selectProject } from "../src/projects.ts";
import { NO_LIMITS, QuotaError, Quotas } from "../src/quotas.ts";
import { isOwnedLibraryPath, OwnedLibraries } from "../src/owned-libs.ts";

const dir = mkdtempSync(join(tmpdir(), "sc-owned-libs-"));
const meta = new MetaDb(join(dir, DB_FILE));
const accounts = new AccountsDb(meta);
const blobs = new FsBlobStore(dir);
const libs = new OwnedLibraries({ kind: "user", accounts, blobs });
const orgLibs = new OwnedLibraries({ kind: "org", accounts, blobs });

async function user(slug: string) {
  const userId = `user-${slug}`;
  const now = new Date();
  meta.drizzle.insert(t.user).values({ id: userId, name: slug, email: `${slug}@example.com`, emailVerified: false, createdAt: now, updatedAt: now }).run();
  return { userId, org: await accounts.createPersonalOrg({ userId, name: slug, slug }) };
}
const bytes = (s: string) => new TextEncoder().encode(s);
const files = (o: Record<string, string>) => new Map(Object.entries(o).map(([p, s]) => [p, bytes(s)]));
const refused = (status: number, message: RegExp) => (e: unknown) => e instanceof ImportError && e.status === status && message.test(e.message);
const text = async (userId: string, path: string) => (await libs.contents(userId)).find((f) => f.path === path)?.text ?? null;

test("files: added, replaced, removed, each user's own", async () => {
  const a = await user("files-a");
  const b = await user("files-b");
  assert.deepEqual(await libs.files(a.userId), []);
  const saved = await libs.save(a.userId, { files: files({ "sym-lib-table": "one", "libs/Mine.kicad_sym": "lib", "libs/F P.pretty/X.kicad_mod": "lib" }) });
  assert.deepEqual(saved.map((f) => f.path), ["libs/F P.pretty/X.kicad_mod", "libs/Mine.kicad_sym", "sym-lib-table"]);
  assert.deepEqual(await libs.files(a.userId), saved);
  assert.equal(saved[2].sha256, sha256(bytes("one")));
  assert.equal(await text(a.userId, "sym-lib-table"), "one");
  assert.equal(await text(a.userId, "fp-lib-table"), null);
  assert.deepEqual(await libs.files(b.userId), []);
  assert.equal(await text(b.userId, "sym-lib-table"), null);

  // Replaced: the old table's blob goes; one of two files with the same content leaves the blob
  await libs.save(a.userId, { files: files({ "sym-lib-table": "two" }), remove: ["libs/Mine.kicad_sym", "libs/Not there.kicad_sym"] });
  assert.equal(await text(a.userId, "sym-lib-table"), "two");
  assert.equal(await text(a.userId, "libs/F P.pretty/X.kicad_mod"), "lib");
  assert.equal(await text(a.userId, "libs/Mine.kicad_sym"), null);
  assert.deepEqual((await blobs.list(`users/${a.userId}/blobs/`)).map((k) => k.split("/").at(-1)).sort(), [sha256(bytes("two")), sha256(bytes("lib"))].sort());
});

test("expect: what changed since is a 409, and saves nothing", async () => {
  const { userId } = await user("expect");
  const none = { "sym-lib-table": null };
  const [first, second] = await Promise.allSettled([
    libs.save(userId, { files: files({ "sym-lib-table": "first" }), expect: none }),
    libs.save(userId, { files: files({ "sym-lib-table": "second", "libs/B.kicad_sym": "b" }), expect: none }),
  ]);
  assert.equal(first.status, "fulfilled");
  assert.ok(second.status === "rejected" && refused(409, /changed in another tab/)(second.reason));
  assert.deepEqual((second as PromiseRejectedResult).reason.body.changed, ["sym-lib-table"]);
  assert.deepEqual((await libs.files(userId)).map((f) => f.path), ["sym-lib-table"]);
  await libs.save(userId, { files: files({ "sym-lib-table": "second" }), expect: { "sym-lib-table": sha256(bytes("first")) } });
  assert.equal(await text(userId, "sym-lib-table"), "second");
});

test("paths: library tables, switches and library files only", async () => {
  for (const p of ["sym-lib-table", "fp-lib-table", "design-block-lib-table", "overrides.json", "pinned.json", "libs/A.kicad_sym", "libs/R&D µ.pretty/R 0402.kicad_mod", "libs/B µ.kicad_blocks/Buck 5V.kicad_block/Buck 5V.kicad_sch", "libs/B.kicad_blocks/Buck.kicad_block/Buck.json"]) assert.ok(isOwnedLibraryPath("user", p), p);
  for (const p of ["overrides.json", "pinned.json"]) assert.ok(!isOwnedLibraryPath("org", p), p);
  const { userId } = await user("paths");
  for (const p of ["../x.kicad_sym", "libs/../sym-lib-table", "/sym-lib-table", "libs\\A.kicad_sym", "libs/a/A.kicad_sym", "libs/A.txt", "libs/.pretty/../A.kicad_sym", "x/sym-lib-table", "A.kicad_sym", "libs/A.pretty/B/C.kicad_mod", "libs/~A.kicad_sym", "libs/B.kicad_blocks/Buck.kicad_block/Other.kicad_sch", "libs/B.kicad_blocks/Buck.kicad_block/Buck.kicad_pro", "libs/x/B.kicad_blocks/Buck.kicad_block/Buck.json", "libs/Buck.kicad_block/Buck.json"])
    await assert.rejects(libs.save(userId, { files: files({ "libs/Good.kicad_sym": "x", [p]: "x" }) }), refused(400, /isn't a library table or a library file/), p);
  assert.deepEqual(await libs.files(userId), []);
});

test("design blocks in a project: library files, not its sheets or its board", () => {
  const block = "libs/Power.kicad_blocks/Buck.kicad_block/Buck";
  for (const ext of ["kicad_sch", "kicad_pcb", "json"]) assert.equal(kindOf(`${block}.${ext}`), "library", ext);
  assert.equal(kindOf("design-block-lib-table"), "settings");
  // (KiCad reads nothing else in a block's folder, and a .json anywhere else isn't its file)
  for (const p of [`${block}.kicad_pro`, "libs/Power.kicad_blocks/Buck.kicad_block/Other.kicad_sch", "Buck.kicad_block/Buck.kicad_sch", "libs/Buck.json"]) assert.equal(kindOf(p), null, p);
  const p = selectProject(files({ "p/p.kicad_pro": "{}", "p/p.kicad_sch": "s", "p/p.kicad_pcb": "b", [`p/${block}.kicad_sch`]: "bs", [`p/${block}.kicad_pcb`]: "bb", [`p/${block}.json`]: "{}" }));
  assert.deepEqual([...p.kinds].filter(([, k]) => k === "library").map(([f]) => f), [`${block}.kicad_sch`, `${block}.kicad_pcb`, `${block}.json`]);
  assert.deepEqual(p.skipped, []);
});

test("simulation models in a project: SPICE's and IBIS's files, and what sheets and models name", () => {
  for (const p of ["a.lib", "sub/OPA1641.LIB", "a.sub", "a.cir", "IRF-Power-VDMOS.mod", "2n2222.model", "a.lib.spice", "a.sp", "a.inc", "ibis_v1_1.ibs"]) assert.equal(kindOf(p), "simulation", p);
  for (const p of ["a.net", "a.raw", "notes.txt", "state.in", "p.kicad_blocks/B.kicad_block/a.lib"]) assert.equal(kindOf(p), null, p);
  assert.equal(kindOf("a.wbk"), "settings");
  const p = selectProject(
    files({
      "p/p.kicad_pro": "{}",
      "p/p.kicad_sch": '(property "Sim.Library" "models/odd.txt" (at 0 0)) (property "Sim.Params" "state_file=1 file=\\"C:\\\\x\\\\wave.csv\\"")',
      "p/count.lib": '.model c d_state(state_file = "state-3bit.in")',
      "p/state-3bit.in": "0 0s",
      "p/other.in": "x",
      "p/models/odd.txt": ".subckt a 1 2",
      "p/notes.txt": "x",
      "p/p-cache.lib": "EESchema-LIBRARY Version 2.4\n#encoding utf-8",
      "p/p-backups/old.lib": "x",
    }),
  );
  assert.deepEqual([...p.kinds].filter(([, k]) => k === "simulation").map(([f]) => f).sort(), ["count.lib", "models/odd.txt", "state-3bit.in"]);
  assert.deepEqual(p.skipped, ["p/notes.txt", "p/other.in", "p/p-backups/old.lib", "p/p-cache.lib"]);
});

test("storage: in the personal org, gone with the account", async () => {
  const { userId, org } = await user("storage");
  const other = await user("storage-other");
  const meter = { bytes: async () => 0 };
  const q = new Quotas({ limits: { ...NO_LIMITS, storageBytes: 10 }, accounts, db: meta, meter, inUse: () => [], docRepo: () => null });
  await libs.save(userId, { files: files({ "libs/A.kicad_sym": "1234567", "sym-lib-table": "12" }) });
  assert.equal(await q.storage(org), 9);
  assert.equal(await q.storage(other.org), 0);
  await q.checkStorage(org, 1);
  await assert.rejects(q.checkStorage(org, 2), (e) => e instanceof QuotaError && e.quota === "storageBytes");
  await accounts.deleteUser(userId);
  assert.deepEqual(await libs.files(userId), []);
});

test("an organization's: its own, and who may read and change them", async () => {
  const org = "org-shared";
  meta.drizzle.insert(t.organization).values({ id: org, name: "Shared", slug: "shared", createdAt: new Date() }).run();
  const people = Object.fromEntries(await Promise.all(["owner", "editor", "viewer", "guest", "outsider"].map(async (n) => [n, await user(`shared-${n}`)] as const)));
  for (const role of ["owner", "editor", "viewer"] as const) await accounts.setMember(org, people[role].userId, role);
  const folder = await accounts.createFolder({ orgId: org, name: "Customer" });
  await accounts.setFolderMember(folder.id, people.guest.userId, "editor");

  await orgLibs.save(org, { files: files({ "sym-lib-table": "team", "libs/Team.kicad_sym": "1234567" }) });
  await libs.save(people.owner.userId, { files: files({ "sym-lib-table": "mine" }) });
  assert.deepEqual((await orgLibs.files(org)).map((f) => f.path), ["libs/Team.kicad_sym", "sym-lib-table"]);
  assert.deepEqual((await orgLibs.contents(org, (p) => p === "sym-lib-table")).map((f) => f.text ?? null), [null, "team"]);
  assert.equal(await text(people.owner.userId, "sym-lib-table"), "mine");
  assert.equal((await blobs.list(`orgs/${org}/blobs/`)).length, 2);
  await assert.rejects(orgLibs.save(org, { files: files({ "overrides.json": "{}" }) }), refused(400, /isn't a library table or a library file/));
  await assert.rejects(orgLibs.save(org, { files: files({ "sym-lib-table": "x" }), expect: { "sym-lib-table": null } }), refused(409, /organization's libraries changed/));

  const q = new Quotas({ limits: { ...NO_LIMITS, storageBytes: 20 }, accounts, db: meta, meter: { bytes: async () => 0 }, inUse: () => [], docRepo: () => null });
  assert.equal(await q.storage(org), 11);
  assert.equal(await q.storage(people.owner.org), 4);

  const access = new Access(accounts, { publicRepos: true });
  const level = (who: string, admin = false) => access.librariesLevel({ userId: people[who].userId, name: who, admin, via: "session" } satisfies Viewer, org);
  assert.deepEqual(await Promise.all(["owner", "editor", "viewer", "guest", "outsider"].map((w) => level(w))), ["admin", "write", "read", "read", null]);
  assert.equal(await level("outsider", true), "read");
  assert.equal(await access.librariesLevel(null, org), null);
});
