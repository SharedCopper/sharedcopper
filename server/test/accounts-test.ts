// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Accounts (server/src/auth.ts, accounts-db.ts; plans/accounts-phase2.md step 2), on a fresh database, without
// the core: a new user gets a personal org named from their GitHub login (else their email, else their name),
// made unique with a number and never a reserved name; a session made for them is the server's session
// (Auth, and GET /api/auth/get-session through the Node handler main.ts mounts); organization slugs are
// checked (reserved and malformed ones refused); the creator of an org is its owner; API keys (git tokens)
// carry the scp_ prefix and verify.
//
// Sessions come from better-auth's testUtils in a test-only instance on the same database (its docs: keep
// it out of the production config), as the server has no test route.
//
//   node --test server/test/accounts-test.ts

import { betterAuth } from "better-auth";
import { testUtils } from "better-auth/plugins";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { AccountsDb } from "../src/accounts-db.ts";
import { Auth, authOptions, authSecret, type AuthSettings } from "../src/auth.ts";
import { DB_FILE, MetaDb } from "../src/db.ts";

const dir = mkdtempSync(join(tmpdir(), "sc-accounts-"));
const meta = new MetaDb(join(dir, DB_FILE));
const accounts = new AccountsDb(meta);
const settings: AuthSettings = { secret: authSecret(dir, undefined), publicUrl: "http://localhost:8080", github: null, google: null };
const options = authOptions(accounts, settings);
const testAuth = betterAuth({ ...options, plugins: [...options.plugins, testUtils()] });
const server = new Auth(accounts, settings);
const ctx = await testAuth.$context;

/** A user as sign-up makes one (better-auth's internal adapter, so the create hooks run). */
async function signUp(email: string, name: string, login?: string) {
  return ctx.internalAdapter.createUser({ email, name, ...(login ? { login } : {}) }, { method: "admin" });
}

let http: ReturnType<typeof createServer>;
let base = "";
before(async () => {
  http = createServer((req, res) => void server.handler(req, res));
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
});
after(() => {
  http.close();
  meta.close();
});

test("the secret is generated once and kept", () => {
  assert.equal(authSecret(dir, undefined), settings.secret);
  assert.ok(settings.secret.length >= 32);
  assert.throws(() => authSecret(dir, "short"), /at least 32/);
});

test("a new user gets a personal org from their login, email or name", async () => {
  const a = await signUp("ada@example.com", "Ada Lovelace", "AdaL");
  const orgA = await accounts.personalOrg(a.id);
  assert.deepEqual(orgA && { slug: orgA.slug, personalOf: orgA.personalOf }, { slug: "adal", personalOf: a.id });
  assert.equal(await accounts.role(a.id, orgA!.id), "owner");

  // The same login again: numbered
  const b = await signUp("other@example.com", "Someone", "adal");
  assert.equal((await accounts.personalOrg(b.id))?.slug, "adal-2");

  // A reserved login falls back to the email's local part
  const c = await signUp("grace.hopper@example.com", "Grace Hopper", "admin");
  assert.equal((await accounts.personalOrg(c.id))?.slug, "grace-hopper");

  // No login (Google): the email's local part
  const d = await signUp("x__y@example.com", "Ünïcode Näme");
  assert.equal((await accounts.personalOrg(d.id))?.slug, "x-y");
});

test("a session made for a user is the server's session, in-process and over HTTP", async () => {
  const u = await signUp("sess@example.com", "Session User", "sess");
  const { headers } = await ctx.test.login({ userId: u.id });
  const s = await server.instance.api.getSession({ headers });
  assert.equal(s?.user.id, u.id);

  const r = await fetch(`${base}/api/auth/get-session`, { headers: { cookie: headers.get("cookie")! } });
  assert.equal(r.status, 200);
  assert.equal(((await r.json()) as { user: { id: string } }).user.id, u.id);

  const anon = await fetch(`${base}/api/auth/get-session`);
  assert.equal(await anon.json(), null);
});

test("organization slugs are checked; the creator is the owner", async () => {
  const u = await signUp("org@example.com", "Org Maker", "orgmaker");
  const { headers } = await ctx.test.login({ userId: u.id });
  for (const slug of ["api", "Bad Slug", "-x", "a".repeat(40)])
    await assert.rejects(server.instance.api.createOrganization({ headers, body: { name: "X", slug } }), /organization slug/, slug);
  const org = await server.instance.api.createOrganization({ headers, body: { name: "Tom Sawyer Labs", slug: "tomsawyerlabs" } });
  assert.equal(org?.slug, "tomsawyerlabs");
  assert.equal(await accounts.role(u.id, org!.id), "owner");
  assert.equal((await accounts.orgBySlug("tomsawyerlabs"))?.personalOf, null);
});

test("API keys (git tokens) are prefixed and verify", async () => {
  const u = await signUp("git@example.com", "Git User", "gituser");
  const k = await server.instance.api.createApiKey({ body: { name: "laptop git", userId: u.id } });
  assert.match(k.key, /^scp_/);
  const v = await server.instance.api.verifyApiKey({ body: { key: k.key } });
  assert.equal(v.valid, true);
  assert.equal(v.key?.referenceId, u.id);
  const bad = await server.instance.api.verifyApiKey({ body: { key: "scp_nope" } });
  assert.equal(bad.valid, false);
});
