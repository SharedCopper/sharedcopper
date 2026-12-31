// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Usage quotas (server/src/quotas.ts, plans/usage-quotas.md), on a fresh database, without the core:
//
//  - QUOTAS: "off", limits, and what it refuses (unset, unknown names, twice, bad sizes and numbers)
//  - private repos: counted per org outside the trash, public ones not; the check refuses past the limit
//  - storage: the repos' measured bytes summed per org, kept until a change; the check refuses when full or when
//    what's added won't fit
//  - a user's own libraries: their documents count to their personal org
//  - job minutes: charged per org and calendar month (UTC), refused once used up, counted again the next month;
//    JobRunner.metered admits and charges a job by its worker's time (a stand-in worker)
//  - open documents: a page may open one more until the org's limit, an open one again any time
//  - an admin's limits for one org over the server's, and usage() as the pages get it
//
//   node --test server/test/quotas-test.ts

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { AccountsDb } from "../src/accounts-db.ts";
import { DB_FILE, MetaDb } from "../src/db.ts";
import * as t from "../src/db/schema.ts";
import { formatBytes } from "../../app/src/bytes.ts";
import { FsStorageMeter, monthOf, NO_LIMITS, pickLimits, QuotaError, Quotas, quotasPolicy, type StorageMeter } from "../src/quotas.ts";

const dir = mkdtempSync(join(tmpdir(), "sc-quotas-"));
const meta = new MetaDb(join(dir, DB_FILE));
const accounts = new AccountsDb(meta);

async function org(slug: string) {
  const userId = `user-${slug}`;
  const now = new Date();
  meta.drizzle.insert(t.user).values({ id: userId, name: slug, email: `${slug}@example.com`, emailVerified: false, createdAt: now, updatedAt: now }).run();
  return accounts.createPersonalOrg({ userId, name: slug, slug });
}

/** A meter that says every repo holds `each` bytes, and counts its measurements; and what users' library documents hold. */
class FakeMeter implements StorageMeter {
  each = 0;
  measured = 0;
  libraries: Record<string, number> = {};
  async bytes(paths: readonly string[]) {
    const owner = /^(?:users|orgs)\/([^/]+)\/lib$/.exec(paths[0])?.[1];
    if (owner) return this.libraries[owner] ?? 0;
    this.measured++;
    return this.each;
  }
}

function quotas(o: { limits?: Partial<typeof NO_LIMITS>; meter?: StorageMeter; inUse?: string[]; docs?: Record<string, string>; now?: () => number }) {
  return new Quotas({
    limits: { ...NO_LIMITS, ...o.limits },
    accounts,
    db: meta,
    meter: o.meter ?? new FakeMeter(),
    inUse: () => o.inUse ?? [],
    docRepo: (doc) => o.docs?.[doc] ?? null,
    now: o.now,
  });
}

const refused = (quota: string, message: RegExp) => (e: unknown) => e instanceof QuotaError && e.quota === quota && e.status === 403 && message.test(e.message);

test("QUOTAS: off, limits, and what it refuses", () => {
  assert.deepEqual(quotasPolicy("off"), NO_LIMITS);
  assert.deepEqual(quotasPolicy("private-repos=3,storage=500MB,job-minutes=120,open-docs=10"), { privateRepos: 3, storageBytes: 500e6, jobMinutes: 120, openDocs: 10, aiCredits: null });
  assert.deepEqual(quotasPolicy("ai-credits=500"), { ...NO_LIMITS, aiCredits: 500 });
  assert.deepEqual(quotasPolicy("ai-credits=0"), { ...NO_LIMITS, aiCredits: 0 });
  assert.deepEqual(quotasPolicy(" storage = 1.5GB "), { ...NO_LIMITS, storageBytes: 1.5e9 });
  assert.deepEqual(quotasPolicy("private-repos=0"), { ...NO_LIMITS, privateRepos: 0 });
  assert.throws(() => quotasPolicy(undefined), /QUOTAS must be "off".*not set/);
  assert.throws(() => quotasPolicy(""), /QUOTAS must be/);
  assert.throws(() => quotasPolicy("repos=3"), /QUOTAS must be/);
  assert.throws(() => quotasPolicy("open-docs=1,open-docs=2"), /names open-docs twice/);
  assert.throws(() => quotasPolicy("storage=500"), /storage must be a size/);
  assert.throws(() => quotasPolicy("job-minutes=1.5"), /job-minutes must be a whole number/);
  assert.throws(() => quotasPolicy("job-minutes=-1"), /QUOTAS must be|whole number/);
  assert.throws(() => quotasPolicy("ai-credits=$5"), /ai-credits must be a whole number/);
  assert.throws(() => quotasPolicy("ai-spend=$1"), /QUOTAS must be/);
});

test("sizes and months", () => {
  assert.equal(formatBytes(999), "999 B");
  assert.equal(formatBytes(1500), "1.5 KB");
  assert.equal(formatBytes(500e6), "500 MB");
  assert.equal(formatBytes(1.25e9), "1.3 GB");
  const dec = monthOf(Date.UTC(2026, 11, 31, 23, 59, 59));
  assert.deepEqual(dec, { key: "2026-12", start: Date.UTC(2026, 11, 1), resets: Date.UTC(2027, 0, 1) });
  assert.equal(monthOf(Date.UTC(2027, 0, 1)).key, "2027-01");
  assert.deepEqual(pickLimits({ storageBytes: 5, openDocs: null }), { storageBytes: 5, openDocs: null });
  assert.throws(() => pickLimits({ storage: 5 }), /no quota "storage"/);
  assert.throws(() => pickLimits({ jobMinutes: -1 }), /whole number/);
  assert.throws(() => pickLimits([]), /expected an object/);
});

test("private repos: counted per org outside the trash, refused past the limit", async () => {
  const o = await org("repos");
  const other = await org("repos-other");
  const q = quotas({ limits: { privateRepos: 2 } });
  await accounts.createRepo({ orgId: o, name: "a", visibility: "private" });
  await accounts.createRepo({ orgId: o, name: "pub", visibility: "public" });
  await accounts.createRepo({ orgId: other, name: "theirs", visibility: "private" });
  assert.equal(await q.privateRepos(o), 1);
  await q.checkPrivateRepos(o);
  const b = await accounts.createRepo({ orgId: o, name: "b", visibility: "private" });
  await assert.rejects(q.checkPrivateRepos(o), refused("privateRepos", /^"repos" has 2 private repos \(limit 2\): make one public or delete one first \(usage: \/repos#usage\)$/));
  // (Adding none: making a private repo private again)
  await q.checkPrivateRepos(o, 0);
  await accounts.trashRepo(b.id, "trash-folder");
  await q.checkPrivateRepos(o);
  // An admin's limit for the org replaces the server's; null is none
  await q.setOverride(o, { privateRepos: 1 }, null);
  await assert.rejects(q.checkPrivateRepos(o), refused("privateRepos", /has 1 private repo \(limit 1\):/));
  await q.setOverride(o, { privateRepos: null }, null);
  await q.checkPrivateRepos(o, 50);
  assert.deepEqual(await q.override(o), { privateRepos: null });
  await q.setOverride(o, null, null);
  assert.equal(await q.override(o), null);
  assert.equal((await q.limits(o)).privateRepos, 2);
});

test("a server admin's personal org: none of the server's limits, its own still apply", async () => {
  const o = await org("quota-admin");
  meta.drizzle.update(t.user).set({ role: "admin" }).where(eq(t.user.id, "user-quota-admin")).run();
  const q = quotas({ limits: { privateRepos: 0, storageBytes: 1, jobMinutes: 0, openDocs: 0 } });
  assert.deepEqual(await q.limits(o), NO_LIMITS);
  await q.checkPrivateRepos(o);
  await q.setOverride(o, { privateRepos: 2 }, null);
  assert.deepEqual(await q.limits(o), { ...NO_LIMITS, privateRepos: 2 });
  // Not an admin: the server's
  const other = await org("quota-member");
  assert.deepEqual(await q.limits(other), { privateRepos: 0, storageBytes: 1, jobMinutes: 0, openDocs: 0, aiCredits: null });
});

test("storage: summed per org, measured again after a change, refused when full or too big", async () => {
  const o = await org("storage");
  const meter = new FakeMeter();
  let now = 1_000_000;
  const q = quotas({ limits: { storageBytes: 1000 }, meter, now: () => now });
  const a = await accounts.createRepo({ orgId: o, name: "a" });
  await accounts.createRepo({ orgId: o, name: "b" });
  meter.each = 300;
  assert.equal(await q.storage(o), 600);
  assert.equal(meter.measured, 2);
  // Kept until it changes or grows old
  meter.each = 450;
  assert.equal(await q.storage(o), 600);
  assert.equal(meter.measured, 2);
  q.storageChanged(a.id);
  assert.equal(await q.storage(o), 750);
  await q.checkStorage(o);
  await q.checkStorage(o, 250);
  await assert.rejects(q.checkStorage(o, 251), refused("storageBytes", /^"storage" uses 750 B of 1.0 KB of storage, and this needs 251 B: delete something/));
  now += 11 * 60_000;
  assert.equal(await q.storage(o), 900);
  meter.each = 500;
  q.storageChanged(a.id);
  assert.equal(await q.storage(o), 950);
  meter.each = 550;
  q.storageChanged(a.id);
  // Full: anything more is refused, even of unknown size
  await assert.rejects(q.checkStorage(o), refused("storageBytes", /uses 1.0 KB of 1.0 KB of storage: delete something to make room \(usage: \/storage#usage\)$/));
});

test("a user's own libraries: their documents count to their personal org, as storage and as open documents", async () => {
  const o = await org("librarian");
  const team = await org("bystander");
  const meter = new FakeMeter();
  meter.libraries["user-librarian"] = 700;
  const doc = "ulib:user-librarian/libs/a.kicad_sym";
  const q = quotas({ limits: { storageBytes: 1000, openDocs: 1 }, meter, inUse: [doc] });
  assert.equal(await q.storage(o), 700);
  assert.equal(await q.storage(team), 0);
  await assert.rejects(q.checkStorage(o, 301), refused("storageBytes", /uses 700 B/));
  assert.equal(await q.docOrg(doc), o);
  assert.equal(await q.docOrg("nothing"), null);
  // An organization's count to it
  assert.equal(await q.docOrg(`olib:${team}/libs/a.kicad_sym`), team);
});

test("FsStorageMeter: the bytes under the data dir's paths, missing ones 0", async () => {
  const root = mkdtempSync(join(tmpdir(), "sc-quotas-fs-"));
  mkdirSync(join(root, "projects/p1/git/objects"), { recursive: true });
  writeFileSync(join(root, "projects/p1/a.json"), "x".repeat(100));
  writeFileSync(join(root, "projects/p1/git/objects/b"), "y".repeat(23));
  mkdirSync(join(root, "boards/b1"), { recursive: true });
  writeFileSync(join(root, "boards/b1/upload.kicad_pcb"), "z".repeat(7));
  const m = new FsStorageMeter(root);
  assert.equal(await m.bytes(["projects/p1", "boards/b1", "boards/missing"]), 130);
  assert.equal(await m.bytes([]), 0);
});

test("job minutes: per org and month, in the background once used up", async () => {
  const o = await org("jobs");
  let now = Date.UTC(2026, 11, 31, 23, 0);
  const q = quotas({ limits: { jobMinutes: 2 }, now: () => now });
  await q.charge(o, "autoroute", 60_000);
  await q.charge(o, "drc", 30_000);
  assert.equal(await q.jobMs(o), 90_000);
  assert.deepEqual(await q.standing(o), { orgId: o, background: false, usedMs: 90_000 });
  await q.charge(o, "autoroute", 30_000);
  // Past them its jobs aren't refused: they run in the background
  assert.deepEqual(await q.standing(o), { orgId: o, background: true, usedMs: 120_000 });
  assert.deepEqual((await q.usage(o)).jobKinds, { autoroute: 1.5, drc: 0.5 });
  // The next month starts again
  now = Date.UTC(2027, 0, 1, 0, 1);
  assert.equal(await q.jobMs(o), 0);
  assert.equal((await q.standing(o)).background, false);
  const u = await q.usage(o);
  assert.equal(u.jobMinutes, 0);
  assert.deepEqual(u.jobKinds, {});
  assert.deepEqual(u.month, { start: Date.UTC(2027, 0, 1), resets: Date.UTC(2027, 1, 1) });
});

test("a document's jobs have its repo's org's standing, and are charged to it", async () => {
  const o = await org("docjobs");
  const repo = await accounts.createRepo({ orgId: o, name: "r" });
  const q = quotas({ limits: { jobMinutes: 1 }, docs: { "board-1": repo.id } });
  const meter = q.docMeter("board-1");
  const first = await meter.standing();
  assert.equal(first?.background, false);
  meter.charge(first!, "drc", 45_000);
  // (charge() writes in the background)
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(await q.jobMs(o), 45_000);
  meter.charge((await meter.standing())!, "fill", 15_000);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(await meter.standing(), { orgId: o, background: true, usedMs: 60_000 });
  // A document with no repo (a --doc one) counts for no one
  assert.equal(await q.docMeter("nowhere").standing(), null);
});

test("open documents: one more until the limit, an open one again any time", async () => {
  const o = await org("docs");
  const other = await org("docs-other");
  const r = await accounts.createRepo({ orgId: o, name: "r" });
  const s = await accounts.createRepo({ orgId: other, name: "s" });
  const inUse: string[] = ["d1", "sch:p1", "x1"];
  const q = quotas({ limits: { openDocs: 2 }, inUse, docs: { d1: r.id, "sch:p1": r.id, d3: r.id, x1: s.id, x2: s.id } });
  assert.equal(await q.openDocs(o), 2);
  assert.equal(await q.admitDoc("d1"), null);
  assert.match((await q.admitDoc("d3"))!, /^"docs" has 2 documents open \(limit 2\): one must close, in any tab or a teammate's, before this one opens \(usage: \/docs#usage\)$/);
  assert.equal(await q.admitDoc("x2"), null);
  inUse.splice(0, 1);
  assert.equal(await q.admitDoc("d3"), null);
  assert.equal(await q.admitDoc("unknown"), null);
});

test("usage: what an org uses of each quota, with its limits", async () => {
  const o = await org("usage");
  const meter = new FakeMeter();
  meter.each = 1234;
  const now = Date.UTC(2026, 11, 11, 12);
  const r = await accounts.createRepo({ orgId: o, name: "r", visibility: "private" });
  const q = quotas({ limits: { privateRepos: 3, storageBytes: 500e6 }, meter, now: () => now, inUse: ["d"], docs: { d: r.id } });
  await q.charge(o, "drc", 90_000);
  await q.setOverride(o, { openDocs: 5 }, null);
  assert.deepEqual(await q.usage(o), {
    limits: { privateRepos: 3, storageBytes: 500e6, jobMinutes: null, openDocs: 5, aiCredits: null },
    privateRepos: 1,
    storageBytes: 1234,
    jobMinutes: 1.5,
    jobKinds: { drc: 1.5 },
    month: { start: Date.UTC(2026, 11, 1), resets: Date.UTC(2027, 0, 1) },
    openDocs: 1,
    // (AI is off for this Quotas: ai-test.ts covers its row)
    aiCredits: 0,
    ai: false,
  });
});
