// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The support routes (server/src/support.ts) and support keys (auth.ts supportKey, createSupportKey), on a fresh
// database, through the same handler main.ts mounts, with a real better-auth (its API keys):
//
//  - a support key is made only for a server admin; it works on /api/support/* and nowhere else (tokenViewer
//    refuses it); an ordinary key, no key, or a key whose owner is no longer an admin is a 401
//  - account search: by email (any case), id, handle, org slug (its owners), part of a name; a passkey-only
//    account's placeholder email is null
//  - an account in full: sign-in methods, orgs and roles, terms, feedback count
//  - the feedback feed: oldest first, after an id, with links to the admin page
//  - only GET; listing and revoking keys (admin.ts)
//
//   node --test server/test/support-test.ts

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { AccountsDb } from "../src/accounts-db.ts";
import { Auth, PASSKEY_EMAIL_DOMAIN } from "../src/auth.ts";
import { DB_FILE, MetaDb } from "../src/db.ts";
import * as t from "../src/db/schema.ts";
import { FeedbackDb, uuidv7 } from "../src/feedback.ts";
import { SupportDb, supportRoute, type SupportAccount, type SupportAccountDetail } from "../src/support.ts";

const dir = mkdtempSync(join(tmpdir(), "sc-support-"));
const meta = new MetaDb(join(dir, DB_FILE));
const accounts = new AccountsDb(meta);
const feedback = new FeedbackDb(meta);
const auth = new Auth(accounts, { secret: "x".repeat(32), publicUrl: null, github: null, google: null, oidc: [], signup: "invite" });
const PUBLIC = "https://app.example.com";

const now = new Date(Date.UTC(2026, 11, 13, 12));
function user(id: string, name: string, email: string, handle: string, admin = false) {
  meta.drizzle.insert(t.user).values({ id, name, email, emailVerified: true, createdAt: now, updatedAt: now, role: admin ? "admin" : null, login: handle }).run();
  meta.drizzle.insert(t.organization).values({ id: `o-${handle}`, name, slug: handle, createdAt: now, personalOf: id }).run();
  meta.drizzle.insert(t.member).values({ id: `m-${handle}`, organizationId: `o-${handle}`, userId: id, role: "owner", createdAt: now }).run();
}
user("u-root", "Root Admin", "root@example.com", "root", true);
user("u-ada", "Ada Lovelace", "ada@example.com", "ada");
user("u-pk", "Passkey Person", `u-pk@${PASSKEY_EMAIL_DOMAIN}`, "pk");
// A shared org Ada owns and the passkey person edits
meta.drizzle.insert(t.organization).values({ id: "o-acme", name: "Acme", slug: "acme", createdAt: now }).run();
meta.drizzle.insert(t.member).values({ id: "m-acme-ada", organizationId: "o-acme", userId: "u-ada", role: "owner", createdAt: now }).run();
meta.drizzle.insert(t.member).values({ id: "m-acme-pk", organizationId: "o-acme", userId: "u-pk", role: "editor", createdAt: now }).run();
meta.drizzle.insert(t.account).values({ id: "a-ada-gh", accountId: "123", providerId: "github", userId: "u-ada", createdAt: now, updatedAt: now }).run();
meta.drizzle.insert(t.termsAcceptances).values({ userId: "u-ada", terms: "2026-12-12", privacy: "2026-12-12", at: now.getTime() } as typeof t.termsAcceptances.$inferInsert).run();

const fb = (userId: string, text: string, at: number) => {
  const id = uuidv7(at);
  meta.drizzle
    .insert(t.feedback)
    .values({ id, userId, kind: "bug", text, page: "/acme/board", picks: [], metadata: {}, screenshots: [], createdAt: at, status: "new", upstream: "none", upstreamReply: false, upstreamAttempts: 0 } as typeof t.feedback.$inferInsert)
    .run();
  return id;
};
const fb1 = fb("u-ada", "first", now.getTime());
const fb2 = fb("u-ada", "second", now.getTime() + 1000);

const http = createServer((req: IncomingMessage, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const parts = url.pathname.split("/").filter(Boolean);
  void (async () => {
    try {
      if (await supportRoute({ auth, accounts, feedback, publicUrl: PUBLIC }, req, res, parts, url.searchParams)) return;
      res.writeHead(404).end();
    } catch (e) {
      const status = (e as { status?: number }).status ?? 500;
      if (!res.headersSent) res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: (e as Error).message }));
      else res.destroy();
    }
  })();
});
let base = "";
let supportKey = "";
let supportKeyId = "";
let ordinaryKey = "";

before(async () => {
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
  ({ key: supportKey, id: supportKeyId } = await auth.createSupportKey("u-root", "crm"));
  ordinaryKey = (await auth.instance.api.createApiKey({ body: { userId: "u-root", name: "git" } })).key;
});
after(() => {
  http.close();
  meta.close();
});

const get = (path: string, key: string | null = supportKey, method = "GET") =>
  fetch(`${base}${path}`, { method, headers: key ? { authorization: `Bearer ${key}` } : {} });
const body = async <T>(r: Response) => (await r.json()) as T;
const tokenOf = (key: string) => auth.tokenViewer({ headers: { authorization: `Bearer ${key}` } } as IncomingMessage);

test("a support key is made only for a server admin", async () => {
  await assert.rejects(auth.createSupportKey("u-ada", "nope"), /isn't a server admin/);
});

test("only a support key reads the support routes, and it reads nothing else", async () => {
  assert.equal((await get("/api/support/accounts?q=ada", null)).status, 401);
  assert.equal((await get("/api/support/accounts?q=ada", ordinaryKey)).status, 401);
  assert.equal((await get("/api/support/accounts?q=ada", "scp_notakey")).status, 401);
  assert.equal((await get("/api/support/accounts?q=ada")).status, 200);
  // Elsewhere, as a token, it is no one
  assert.equal(await tokenOf(supportKey), "invalid");
  assert.equal(((await tokenOf(ordinaryKey)) as { userId: string }).userId, "u-root");
});

test("only GET", async () => {
  assert.equal((await get("/api/support/accounts?q=ada", supportKey, "POST")).status, 405);
  assert.equal((await get("/api/support/nothing")).status, 404);
  assert.equal((await get("/api/support/accounts")).status, 400);
});

test("search by email, id, handle, org slug and name", async () => {
  const ids = async (q: string) => (await body<{ accounts: SupportAccount[] }>(await get(`/api/support/accounts?q=${encodeURIComponent(q)}`))).accounts.map((a) => a.id);
  assert.deepEqual(await ids("ADA@example.com"), ["u-ada"]);
  assert.deepEqual(await ids("nobody@example.com"), []);
  assert.deepEqual(await ids("u-pk"), ["u-pk"]);
  assert.deepEqual(await ids("ada"), ["u-ada"]);
  // An org's slug: its owners
  assert.deepEqual(await ids("acme"), ["u-ada"]);
  assert.deepEqual(await ids("Lovel"), ["u-ada"]);
  // % and _ are literal
  assert.deepEqual(await ids("%"), []);
  const [pk] = (await body<{ accounts: SupportAccount[] }>(await get("/api/support/accounts?q=u-pk"))).accounts;
  assert.equal(pk.email, null);
  assert.equal(pk.handle, "pk");
  assert.equal(pk.url, `${PUBLIC}/pk`);
});

test("an account in full", async () => {
  const a = await body<SupportAccountDetail>(await get("/api/support/accounts/u-ada"));
  assert.equal(a.email, "ada@example.com");
  assert.deepEqual(a.signIn, { passkeys: 0, providers: ["github"] });
  assert.deepEqual(
    a.orgs.map((o) => [o.slug, o.role, o.personal]),
    [
      ["ada", "owner", true],
      ["acme", "owner", false],
    ],
  );
  assert.deepEqual(a.terms, { terms: "2026-12-12", privacy: "2026-12-12", at: now.getTime() });
  assert.equal(a.feedback, 2);
  assert.equal(a.lastActiveAt, null);
  assert.equal((await get("/api/support/accounts/u-none")).status, 404);
});

test("the feedback feed, oldest first", async () => {
  type Page = { items: { id: string; text: string; url: string; user: { email: string } }[]; more: boolean };
  const all = await body<Page>(await get("/api/support/feedback"));
  assert.deepEqual(
    all.items.map((i) => i.id),
    [fb1, fb2],
  );
  assert.equal(all.items[0].url, `${PUBLIC}/admin/feedback?id=${fb1}`);
  assert.equal(all.items[0].user.email, "ada@example.com");
  assert.equal(all.more, false);
  const rest = await body<Page>(await get(`/api/support/feedback?after=${fb1}`));
  assert.deepEqual(
    rest.items.map((i) => i.text),
    ["second"],
  );
  assert.equal((await get("/api/support/feedback?after=nope")).status, 400);
});

test("a key stops working when its owner stops being an admin", async () => {
  meta.drizzle.update(t.user).set({ role: null }).where((await import("drizzle-orm")).eq(t.user.id, "u-root")).run();
  assert.equal((await get("/api/support/accounts?q=ada")).status, 401);
  meta.drizzle.update(t.user).set({ role: "admin" }).where((await import("drizzle-orm")).eq(t.user.id, "u-root")).run();
  assert.equal((await get("/api/support/accounts?q=ada")).status, 200);
});

test("listing and revoking support keys", async () => {
  const db = new SupportDb(accounts, null);
  const keys = await db.keys();
  assert.deepEqual(
    keys.map((k) => [k.id, k.name, k.owner]),
    [[supportKeyId, "crm", "root@example.com"]],
  );
  assert.equal(await db.revokeKey("nope"), false);
  assert.equal(await db.revokeKey(supportKeyId), true);
  assert.equal((await get("/api/support/accounts?q=ada")).status, 401);
});
