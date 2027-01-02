// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Accounts (server/src/auth.ts, accounts-db.ts, accounts-http.ts; plans/accounts-phase2.md steps 2 and 2b), on a
// fresh database, without the core, through the same Node handlers main.ts mounts:
//
//  - no passwords: better-auth's email and password endpoints answer 404
//  - the first account (here an OIDC sign-up, no invite) needs the server's one-time setup code (/setup/<code>) and
//    is its admin, the code gone after; later ones need an invite
//  - OIDC sign-in end to end against a mock issuer (oauth2-mock-server: discovery, PKCE, nonce, ID token)
//  - the invite gate: no invite cookie → refused; /join/<code> → allowed once, the use consumed; used up or
//    expired → refused, and /join says so; /api/invites is for admins only
//  - account linking: a sign-in never joins an existing account whose own email isn't verified (pre-hijacking),
//    and does join a verified one when the provider verified the email; linking from Settings joins a provider
//    account at another address, when the provider verified it
//  - passkey-first sign-up from an invite with a software authenticator (WebAuthn "none" attestation, ES256),
//    then a passkey sign-in; without an invite, nothing is made; orphaned passkey accounts are swept
//  - personal orgs (login, email, name; numbered; never reserved), sessions over HTTP, org slugs, API keys
//  - the pages' endpoints (step 6): /api/sign-in-methods, /api/me, /api/orgs/<org> (what each viewer sees),
//    org invitations by handle (owners only), accepted through better-auth
//  - shared orgs (POST /api/orgs, a session or a token) and /api/me with a token; folders (plans/orgs-and-folders.md):
//    made, listed, renamed, moved, deleted, and their own members (someone outside the org too)
//  - access changes (step 7b): roles, membership, leaving, sign-out, bans, tokens and org deletion are reported to
//    the server (AuthHooks.accessChanged), which checks the open documents' connections again (app/test/access-changes.mjs
//    checks what those connections are told)
//
// Sessions for users made on the server come from better-auth's testUtils in a test-only instance on the same
// database (its docs: keep it out of the production config), as the server has no test route.
//
//   node --test server/test/accounts-test.ts

import { betterAuth } from "better-auth";
import { testUtils } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { OAuth2Server } from "oauth2-mock-server";
import type { AliasRequest, FolderEntry, FolderMember, FolderPage, Me, OrgPage, SignInMethods } from "../../app/src/account-types.ts";
import { Access, type AccessScope } from "../src/access.ts";
import { AccountsDb } from "../src/accounts-db.ts";
import { accountsRoute } from "../src/accounts-http.ts";
import { Auth, authOptions, authSecret, INVITE_COOKIE, INVITE_REQUIRED, LAST_SIGN_IN_METHOD, oidcProviders, PASSKEY_EMAIL_DOMAIN, SETUP_REQUIRED, SetupCode, signupPolicy, type AuthSettings } from "../src/auth.ts";
import { DB_FILE, MetaDb } from "../src/db.ts";
import * as t from "../src/db/schema.ts";
import { FsStorageMeter, NO_LIMITS, Quotas } from "../src/quotas.ts";
import { loadLegal, Terms } from "../src/terms.ts";
import { Authenticator } from "./webauthn.ts";

/** The hosted service's own terms (docs/legal/). */
const LEGAL = fileURLToPath(new URL("../../docs/legal", import.meta.url));

const dir = mkdtempSync(join(tmpdir(), "sc-accounts-"));
const meta = new MetaDb(join(dir, DB_FILE));
const accounts = new AccountsDb(meta);
const access = new Access(accounts, { publicRepos: true });
const quotas = new Quotas({ limits: { ...NO_LIMITS }, accounts, db: meta, meter: new FsStorageMeter(dir), inUse: () => [], docRepo: () => null });

// The mock OIDC issuer: each sign-in's claims come from `nextProfile`
const issuer = new OAuth2Server();
let nextProfile: Record<string, unknown> = {};
issuer.service.on("beforeTokenSigning", (token: { payload: Record<string, unknown> }) => Object.assign(token.payload, nextProfile));
issuer.service.on("beforeUserinfo", (r: { body: Record<string, unknown> }) => {
  r.body = { ...nextProfile };
});

// The server's handlers, made once the port (PUBLIC_URL) is known
let server: Auth;
/** What the server was told about access changes (AuthHooks.accessChanged). */
const accessChanges: AccessScope[] = [];
/** The orgs whose folders moved (AccountsHttp.orgChanged: their edge cache purged, their connections checked). */
const orgChanges: string[] = [];
/** The server's terms (TERMS_DIR): none, except in the test that sets them. */
let terms: Terms | null = null;
let settings: AuthSettings;
/** The first account's setup code, as main.ts makes it on a server with no users. */
const setup = new SetupCode(dir);
let ctx: Awaited<ReturnType<typeof betterAuth>["$context"]> & { test: { login(o: { userId: string }): Promise<{ headers: Headers }> } };
const http = createServer((req, res) => {
  const parts = new URL(req.url ?? "/", "http://x").pathname.split("/").filter(Boolean);
  void (async () => {
    if (parts[0] === "api" && parts[1] === "auth") return server.handler(req, res);
    if (await accountsRoute({ auth: server, accounts, access, thumbnailOf: () => null, publicUrl: settings.publicUrl, setup, orgChanged: async (orgId) => void orgChanges.push(orgId), accessChanged: async (scope) => void accessChanges.push(scope), quotas, terms, sample: null }, req, res, parts)) return;
    res.writeHead(404).end();
  })().catch((e) => {
    // (As main.ts: a thrown bad() is its status)
    res.writeHead((e as { status?: number }).status ?? 500, { "content-type": "application/json" }).end(JSON.stringify({ error: (e as Error).message }));
  });
});
let base = "";

before(async () => {
  await issuer.issuer.keys.generate("RS256");
  // Bound to 127.0.0.1, named localhost (the passkey rpID): a container's localhost may resolve to ::1 first,
  // so listening on "localhost" can leave 127.0.0.1 refused (ECONNREFUSED on sentinel's Playwright image)
  await issuer.start(0, "127.0.0.1");
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  base = `http://localhost:${(http.address() as { port: number }).port}`;
  settings = {
    secret: authSecret(dir, undefined),
    publicUrl: base,
    github: null,
    google: null,
    oidc: [{ id: "mock", name: "Mock IdP", discoveryUrl: `${issuer.issuer.url}/.well-known/openid-configuration`, clientId: "sharedcopper", clientSecret: "s3cret" }],
    signup: "invite",
  };
  setup.ensure();
  server = new Auth(accounts, settings, { accessChanged: async (scope) => void accessChanges.push(scope), setup });
  const options = authOptions(accounts, settings);
  ctx = (await betterAuth({ ...options, plugins: [...options.plugins, testUtils()] }).$context) as unknown as typeof ctx;
});
after(async () => {
  http.close();
  await issuer.stop();
  meta.close();
});

/** A user made on the server (no endpoint: not gated by invites), as admin.ts makes them. */
async function signUp(email: string, name: string, login?: string, emailVerified = false) {
  return ctx.internalAdapter.createUser({ email, name, emailVerified, ...(login ? { login } : {}) }, { method: "admin" });
}

/** A browser's cookies. */
class Jar {
  readonly cookies = new Map<string, string>();
  header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  take(r: Response) {
    for (const c of r.headers.getSetCookie()) {
      const [kv, ...attrs] = c.split(";");
      const i = kv.indexOf("=");
      const k = kv.slice(0, i).trim();
      const v = kv.slice(i + 1).trim();
      if (!v || attrs.some((a) => /^\s*max-age=0\s*$/i.test(a))) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
  }
  async fetch(path: string, init: RequestInit = {}) {
    const r = await fetch(path.startsWith("http") ? path : base + path, {
      redirect: "manual",
      ...init,
      headers: { ...(init.headers as Record<string, string>), cookie: this.header(), origin: base },
    });
    this.take(r);
    return r;
  }
}

/** Sign in through the mock issuer as @a profile: where the server sends the browser at the end. */
async function oidcSignIn(jar: Jar, profile: Record<string, unknown>) {
  nextProfile = profile;
  const start = await jar.fetch("/api/auth/sign-in/social", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "mock", callbackURL: "/done", errorCallbackURL: "/failed" }),
  });
  assert.equal(start.status, 200, await start.clone().text());
  const { url } = (await start.json()) as { url: string };
  const authorize = await fetch(url, { redirect: "manual" });
  assert.equal(authorize.status, 302);
  const callback = await jar.fetch(authorize.headers.get("location")!);
  assert.equal(callback.status, 302, await callback.clone().text());
  return callback.headers.get("location")!;
}

async function sessionOf(jar: Jar) {
  return (await (await jar.fetch("/api/auth/get-session")).json()) as { user: { id: string; email: string; role?: string } } | null;
}

const userByEmail = async (email: string) => (await ctx.internalAdapter.findUserByEmail(email))?.user ?? null;

// ---- WebAuthn: a software authenticator (test/webauthn.ts)

/** A passkey sign-up as the page does it: the options, the authenticator, the verification (with a session). */
async function passkeySignUp(jar: Jar, a: Authenticator, name: string) {
  const o = await jar.fetch(`/api/auth/passkey/generate-register-options?context=${encodeURIComponent(name)}`);
  assert.equal(o.status, 200, await o.clone().text());
  const options = (await o.json()) as { challenge: string; rp: { id: string } };
  return jar.fetch("/api/auth/passkey/verify-registration", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ response: a.create(options), createSession: true }),
  });
}

// ---- Tests (in order: the first account is the admin)

test("settings: SIGNUP and OIDC_PROVIDERS are checked", () => {
  assert.equal(signupPolicy(undefined), "invite");
  assert.equal(signupPolicy("open"), "open");
  assert.throws(() => signupPolicy("yes"), /SIGNUP must be/);
  assert.deepEqual(oidcProviders({}), []);
  const env = { OIDC_PROVIDERS: "corp-sso", OIDC_CORP_SSO_NAME: "Corp", OIDC_CORP_SSO_DISCOVERY_URL: "https://id.example/.well-known/openid-configuration", OIDC_CORP_SSO_CLIENT_ID: "a", OIDC_CORP_SSO_CLIENT_SECRET: "b" };
  assert.equal(oidcProviders(env)[0].id, "corp-sso");
  assert.throws(() => oidcProviders({ ...env, OIDC_CORP_SSO_CLIENT_SECRET: "" }), /OIDC_CORP_SSO_CLIENT_SECRET is required/);
  assert.throws(() => oidcProviders({ ...env, OIDC_PROVIDERS: "github" }), /built-in/);
  assert.throws(() => oidcProviders({ ...env, OIDC_PROVIDERS: "Bad_Id" }), /lowercase/);
});

test("the secret is generated once and kept", () => {
  assert.equal(authSecret(dir, undefined), settings.secret);
  assert.ok(settings.secret.length >= 32);
  assert.throws(() => authSecret(dir, "short"), /at least 32/);
});

test("no passwords: email and password sign-up and sign-in are 404", async () => {
  const jar = new Jar();
  for (const path of ["/api/auth/sign-up/email", "/api/auth/sign-in/email", "/api/auth/request-password-reset", "/api/auth/change-password"]) {
    const r = await jar.fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "p@example.com", password: "hunter2hunter2", name: "P" }) });
    assert.equal(r.status, 404, path);
  }
  assert.equal(await userByEmail("p@example.com"), null);
});

let adminJar: Jar;
test("the first account needs the setup code, no invite, and is the server's admin (OIDC end to end)", async () => {
  assert.equal(await accounts.userCount(), 0);
  const code = setup.current()!;
  assert.match(code, /^[A-Za-z0-9_-]{24}$/);
  assert.equal(setup.ensure(), code, "kept: a restart doesn't change it");
  const first = { sub: "first", email: "first@corp.example", email_verified: true, name: "First Admin", preferred_username: "firstadmin" };

  // Without the code (a stranger who found the server first): refused, nothing made
  const stranger = new Jar();
  let to = await oidcSignIn(stranger, { ...first, sub: "stranger", email: "stranger@corp.example" });
  assert.equal(to, `/login?error=${SETUP_REQUIRED}`);
  assert.equal(await accounts.userCount(), 0);
  // A wrong code: the page says so, no cookie
  const wrong = await stranger.fetch("/setup/not-the-code", { headers: { accept: "text/html" } });
  assert.equal(wrong.headers.get("location"), "/login?error=setup_invalid");
  assert.equal((await stranger.fetch("/setup/not-the-code")).status, 404);
  assert.equal(((await (await stranger.fetch("/api/sign-in-methods")).json()) as SignInMethods).setup, false);
  to = await oidcSignIn(stranger, { ...first, sub: "stranger", email: "stranger@corp.example" });
  assert.equal(to, `/login?error=${SETUP_REQUIRED}`);

  // The setup link from the server's log: kept in a cookie for the sign-up, then the admin
  adminJar = new Jar();
  const link = await adminJar.fetch(`/setup/${code}`);
  assert.equal(link.status, 302);
  assert.equal(link.headers.get("location"), "/login");
  const m = (await (await adminJar.fetch("/api/sign-in-methods")).json()) as SignInMethods;
  assert.deepEqual([m.firstAccount, m.setup], [true, true]);
  to = await oidcSignIn(adminJar, first);
  assert.equal(new URL(to, base).pathname, "/done");
  const s = await sessionOf(adminJar);
  assert.equal(s?.user.email, "first@corp.example");
  assert.equal(s?.user.role, "admin");
  assert.equal((await accounts.personalOrg(s!.user.id))?.slug, "firstadmin");
  // Used once: gone, the cookie cleared, the link dead
  assert.equal(setup.current(), null);
  assert.equal(adminJar.cookies.has("sc_setup"), false);
  assert.equal((await adminJar.fetch(`/setup/${code}`)).status, 404);
});

test("sign-up needs an invite: refused without, allowed once with, refused when used up or expired", async () => {
  // No invite
  const noInvite = new Jar();
  const refused = await oidcSignIn(noInvite, { sub: "nobody", email: "nobody@corp.example", email_verified: true, name: "No Body" });
  assert.equal(refused, `/login?error=${INVITE_REQUIRED}`);
  assert.equal(await userByEmail("nobody@corp.example"), null);
  assert.equal(await sessionOf(noInvite), null);

  // An invite for one sign-up, through its link
  const { code } = await accounts.createInvite({ createdBy: null, uses: 1, days: 1 });
  const jar = new Jar();
  const join = await jar.fetch(`/join/${code}`);
  assert.equal(join.status, 302);
  assert.equal(join.headers.get("location"), "/login");
  assert.match(join.headers.get("cache-control") ?? "", /private, no-store/);
  const cookie = join.headers.getSetCookie().find((c) => c.startsWith(`${INVITE_COOKIE}=`))!;
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.doesNotMatch(cookie, /Secure/); // PUBLIC_URL is http here
  const to = await oidcSignIn(jar, { sub: "invited", email: "invited@corp.example", email_verified: true, name: "In Vited" });
  assert.equal(new URL(to, base).pathname, "/done");
  assert.equal((await sessionOf(jar))?.user.email, "invited@corp.example");
  assert.equal(jar.cookies.has(INVITE_COOKIE), false, "the invite cookie is cleared once used");

  // Used up: the link says so, and a browser still holding the code can't sign up with it
  assert.equal((await new Jar().fetch(`/join/${code}`)).status, 404);
  // (A browser is sent to the sign-in page, which says the link isn't valid)
  const browser = await new Jar().fetch(`/join/${code}`, { headers: { accept: "text/html,application/xhtml+xml" } });
  assert.deepEqual([browser.status, browser.headers.get("location")], [302, "/login?error=invite_invalid"]);
  const stale = new Jar();
  stale.cookies.set(INVITE_COOKIE, code);
  assert.equal(await oidcSignIn(stale, { sub: "late", email: "late@corp.example", email_verified: true, name: "Late" }), `/login?error=${INVITE_REQUIRED}`);
  assert.equal(await userByEmail("late@corp.example"), null);

  // Expired
  const exp = await accounts.createInvite({ createdBy: null, uses: 5, days: 1 });
  await meta.drizzle.update(t.signupInvites).set({ expiresAt: Date.now() - 1 }).where(eq(t.signupInvites.id, exp.invite.id)).run();
  assert.equal((await new Jar().fetch(`/join/${exp.code}`)).status, 404);
  const old = new Jar();
  old.cookies.set(INVITE_COOKIE, exp.code);
  assert.equal(await oidcSignIn(old, { sub: "old", email: "old@corp.example", email_verified: true, name: "Old" }), `/login?error=${INVITE_REQUIRED}`);
});

test("invites API: admins only; codes shown once", async () => {
  assert.equal((await new Jar().fetch("/api/invites")).status, 401);
  const user = await signUp("plain@example.com", "Plain", "plain");
  const plain = new Jar();
  for (const c of (await ctx.test.login({ userId: user.id })).headers.get("cookie")!.split("; ")) plain.cookies.set(c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1));
  assert.equal((await plain.fetch("/api/invites")).status, 403);

  const made = await adminJar.fetch("/api/invites", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ uses: 2, days: 3, note: "beta" }) });
  assert.equal(made.status, 201);
  assert.match(made.headers.get("cache-control") ?? "", /private, no-store/);
  const body = (await made.json()) as { invite: { id: string; usesLeft: number }; code: string; url: string };
  assert.equal(body.url, `${base}/join/${body.code}`);
  assert.equal(body.invite.usesLeft, 2);
  const list = (await (await adminJar.fetch("/api/invites")).json()) as Record<string, unknown>[];
  const listed = list.find((i) => i.id === body.invite.id)!;
  assert.equal(listed.note, "beta");
  assert.equal("code" in listed || "codeHash" in listed, false);
  assert.equal((await adminJar.fetch(`/api/invites/${body.invite.id}`, { method: "DELETE" })).status, 200);
  assert.equal((await new Jar().fetch(`/join/${body.code}`)).status, 404);
  assert.equal((await adminJar.fetch("/api/invites", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ uses: 0 }) })).status, 400);
});

test("invites API: an invite's expiry changes; used up and expired ones are deleted together", async () => {
  const send = (jar: Jar, method: string, path: string, body?: unknown) =>
    jar.fetch(`/api/invites${path}`, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  const expire = (id: string) => meta.drizzle.update(t.signupInvites).set({ expiresAt: Date.now() - 1 }).where(eq(t.signupInvites.id, id)).run();
  const make = (uses = 1) => accounts.createInvite({ createdBy: null, uses, days: 1 });
  const ids = async () => (await accounts.invites()).map((i) => i.id).sort();
  await accounts.deleteInvites("all");

  // The expiry: later, then an expired one works again; never in the past, nor over a year away
  const a = await make();
  const later = Date.now() + 30 * 86_400_000;
  const moved = await send(adminJar, "PATCH", `/${a.invite.id}`, { expiresAt: later });
  assert.equal(moved.status, 200);
  const answer = (await moved.json()) as Record<string, unknown>;
  assert.equal(answer.expiresAt, later);
  assert.equal("codeHash" in answer, false);
  await expire(a.invite.id);
  assert.equal(await accounts.validInvite(a.code), null);
  assert.equal((await send(adminJar, "PATCH", `/${a.invite.id}`, { expiresAt: later })).status, 200);
  assert.equal((await accounts.validInvite(a.code))?.expiresAt, later);
  for (const expiresAt of [Date.now() - 1, Date.now() + 366 * 86_400_000, "tomorrow", null, undefined])
    assert.equal((await send(adminJar, "PATCH", `/${a.invite.id}`, { expiresAt })).status, 400, String(expiresAt));
  assert.equal((await send(adminJar, "PATCH", "/nope", { expiresAt: later })).status, 404);
  assert.equal((await accounts.validInvite(a.code))?.expiresAt, later, "a refused change changes nothing");

  // Admins only
  assert.equal((await send(new Jar(), "PATCH", `/${a.invite.id}`, { expiresAt: later })).status, 401);
  assert.equal((await send(new Jar(), "DELETE", "?group=all")).status, 401);

  // Groups: each takes its own; one partly used stays
  const partly = await make(2);
  assert.equal(await accounts.consumeInvite(partly.code), true);
  const used = await make();
  assert.equal(await accounts.consumeInvite(used.code), true);
  const expired = await make();
  await expire(expired.invite.id);
  assert.equal((await send(adminJar, "DELETE", "")).status, 400);
  assert.equal((await send(adminJar, "DELETE", "?group=some")).status, 400);
  assert.equal((await ids()).length, 4, "a refused delete deletes nothing");
  const gone = async (group: string) => ((await (await send(adminJar, "DELETE", `?group=${group}`)).json()) as { deleted: number }).deleted;
  assert.equal(await gone("used"), 1);
  assert.deepEqual(await ids(), [a.invite.id, partly.invite.id, expired.invite.id].sort());
  assert.equal(await gone("expired"), 1);
  assert.deepEqual(await ids(), [a.invite.id, partly.invite.id].sort());
  const used2 = await make();
  await accounts.consumeInvite(used2.code);
  await expire((await make()).invite.id);
  assert.equal(await gone("inactive"), 2);
  assert.deepEqual(await ids(), [a.invite.id, partly.invite.id].sort());
  assert.equal(await gone("all"), 2);
  assert.deepEqual(await ids(), []);
});

test("a sign-in never joins an account whose own email isn't verified; it joins a verified one", async () => {
  // Someone made an account at the victim's address without proving it (here: on the server, unverified)
  const squatter = await signUp("victim@corp.example", "Squatter", "squatter", false);
  const { code } = await accounts.createInvite({ createdBy: null, uses: 5, days: 1 });
  const victim = new Jar();
  await victim.fetch(`/join/${code}`);
  const to = await oidcSignIn(victim, { sub: "victim", email: "victim@corp.example", email_verified: true, name: "Real Victim" });
  assert.notEqual(new URL(to, base).pathname, "/done", to);
  assert.equal(await sessionOf(victim), null);
  const linked = await ctx.internalAdapter.findAccounts(squatter.id);
  assert.equal(linked.some((a) => a.providerId === "mock"), false, "the squatter's account didn't get the victim's sign-in");

  // A verified account at the same address as a verified IdP email: joined
  const owner = await signUp("owner@corp.example", "Owner", "owner", true);
  const ownerJar = new Jar();
  assert.equal(new URL(await oidcSignIn(ownerJar, { sub: "owner", email: "owner@corp.example", email_verified: true, name: "Owner" }), base).pathname, "/done");
  assert.equal((await sessionOf(ownerJar))?.user.id, owner.id);
});

test("linking from Settings joins a provider account with a different email, only when the provider verified it", async () => {
  const u = await signUp("linker@example.com", "Linker", "linker", true);
  const jar = new Jar();
  for (const c of (await ctx.test.login({ userId: u.id })).headers.get("cookie")!.split("; ")) jar.cookies.set(c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1));
  const link = async (profile: Record<string, unknown>) => {
    nextProfile = profile;
    const start = await jar.fetch("/api/auth/link-social", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "mock", callbackURL: "/settings", errorCallbackURL: "/settings" }),
    });
    assert.equal(start.status, 200, await start.clone().text());
    const authorize = await fetch(((await start.json()) as { url: string }).url, { redirect: "manual" });
    const callback = await jar.fetch(authorize.headers.get("location")!);
    assert.equal(callback.status, 302, await callback.clone().text());
    return callback.headers.get("location")!;
  };
  const linked = async () => (await ctx.internalAdapter.findAccounts(u.id)).filter((a) => a.providerId === "mock");

  // An unverified provider email: refused
  assert.match(await link({ sub: "linker-unverified", email: "someone@else.example", email_verified: false, name: "L" }), /error=unable_to_link_account/);
  assert.equal((await linked()).length, 0);

  // A verified one at another address: linked, and the user's own email stays
  assert.doesNotMatch(await link({ sub: "linker-gh", email: "linker@personal.example", email_verified: true, name: "L" }), /error=/);
  assert.deepEqual((await linked()).map((a) => a.accountId), ["linker-gh"]);
  assert.equal((await sessionOf(jar))?.user.email, "linker@example.com");
});

test("an org's aliases: owners ask, a server admin adds; owners remove and promote them; the API answers by any name; one namespace with slugs", async () => {
  const owner = await signUp("names@example.com", "Names", "names", true);
  const other = await signUp("othernames@example.com", "Other", "othernames", true);
  const jarOf = async (userId: string) => {
    const j = new Jar();
    for (const c of (await ctx.test.login({ userId })).headers.get("cookie")!.split("; ")) j.cookies.set(c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1));
    return j;
  };
  const me = await jarOf(owner.id);
  const them = await jarOf(other.id);
  const send = (j: Jar, method: string, path: string, body?: unknown) =>
    j.fetch(path, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });

  // An owner can't add one, only ask for it: the request doesn't hold the name, and a taken or bad one is refused
  let r = await send(me, "POST", "/api/orgs/names/aliases", { slug: "nom" });
  assert.equal(r.status, 403, await r.clone().text());
  r = await send(me, "POST", "/api/orgs/names/alias-requests", { slug: "nom" });
  assert.equal(r.status, 201, await r.clone().text());
  assert.deepEqual(await r.json(), { slug: "names", aliases: [], aliasRequests: ["nom"] });
  assert.equal(await accounts.orgSlugTaken("nom"), false);
  assert.equal((await send(me, "POST", "/api/orgs/names/alias-requests", { slug: "nom" })).status, 409);
  assert.equal((await send(me, "POST", "/api/orgs/names/alias-requests", { slug: "othernames" })).status, 409);
  assert.equal((await send(me, "POST", "/api/orgs/names/alias-requests", { slug: "api" })).status, 400);
  // At most MAX_ALIAS_REQUESTS wait; an owner cancels one
  for (const n of ["nom2", "nom3", "nom4", "nom5"]) assert.equal((await send(me, "POST", "/api/orgs/names/alias-requests", { slug: n })).status, 201);
  r = await send(me, "POST", "/api/orgs/names/alias-requests", { slug: "nom6" });
  assert.equal(r.status, 400, await r.clone().text());
  for (const n of ["nom2", "nom3", "nom4"]) assert.equal((await send(me, "DELETE", `/api/orgs/names/alias-requests/${n}`)).status, 200);
  assert.equal((await send(me, "DELETE", "/api/orgs/names/alias-requests/nom2")).status, 404);
  // Not an owner: refused; not a member of a personal org: not there
  assert.equal((await send(them, "POST", "/api/orgs/names/alias-requests", { slug: "theirs" })).status, 404);
  assert.equal((await send(them, "DELETE", "/api/orgs/names/alias-requests/nom")).status, 404);

  // The owner sees the requests on the org's page; a server admin sees every org's, and is the only one who may
  assert.deepEqual(((await (await me.fetch("/api/orgs/names")).json()) as OrgPage).org.aliasRequests, ["nom", "nom5"]);
  assert.equal((await me.fetch("/api/admin/alias-requests")).status, 404);
  const waiting = (await (await adminJar.fetch("/api/admin/alias-requests")).json()) as AliasRequest[];
  assert.deepEqual(
    waiting.map((w) => [w.org.slug, w.slug, w.requestedBy?.handle, w.taken]),
    [
      ["names", "nom", "names", false],
      ["names", "nom5", "names", false],
    ],
  );
  // The admin approves one (its request goes) and declines the other
  r = await send(adminJar, "POST", "/api/orgs/names/aliases", { slug: "nom" });
  assert.equal(r.status, 201, await r.clone().text());
  assert.deepEqual(await r.json(), { slug: "names", aliases: ["nom"], aliasRequests: ["nom5"] });
  assert.equal((await send(adminJar, "DELETE", "/api/orgs/names/alias-requests/nom5")).status, 200);
  assert.deepEqual(await (await adminJar.fetch("/api/admin/alias-requests")).json(), []);
  assert.equal((await send(adminJar, "POST", "/api/orgs/names/aliases", { slug: "othernames" })).status, 409);

  // Any name finds the org, which answers with its main slug and aliases; a handle's alias finds its user
  const page = (await (await me.fetch("/api/orgs/nom")).json()) as OrgPage;
  assert.deepEqual([page.org.slug, page.org.aliases], ["names", ["nom"]]);
  assert.equal((await accounts.userByHandle("nom"))?.id, owner.id);
  // Nobody else can make an org by that name
  r = await send(them, "POST", "/api/orgs", { name: "Nom", slug: "nom" });
  assert.equal(r.status, 409, await r.clone().text());

  // Promote it: the old main slug is an alias
  r = await send(me, "POST", "/api/orgs/names/aliases/nom/main");
  assert.deepEqual(await r.json(), { slug: "nom", aliases: ["names"], aliasRequests: [] });
  assert.equal((await accounts.personalOrg(owner.id))?.slug, "nom");
  assert.equal((await send(me, "POST", "/api/orgs/nom/aliases/othernames/main")).status, 400);
  // Renaming the org to one of its aliases is a promotion's job; to another org's alias, refused
  r = await send(me, "POST", "/api/auth/organization/update", { organizationId: page.org.id, data: { slug: "names" } });
  assert.equal(r.status, 400, await r.clone().text());

  r = await send(me, "DELETE", "/api/orgs/nom/aliases/names");
  assert.deepEqual(await r.json(), { slug: "nom", aliases: [], aliasRequests: [] });
  assert.equal((await send(me, "DELETE", "/api/orgs/nom/aliases/names")).status, 404);
  assert.equal(await accounts.orgSlugTaken("names"), false);
});

test("the AI assistant on an org's designs: on at first, shown where the server has it; its owners turn it off", async () => {
  const owner = await signUp("asks@example.com", "Asks", "asks", true);
  const j = new Jar();
  for (const c of (await ctx.test.login({ userId: owner.id })).headers.get("cookie")!.split("; ")) j.cookies.set(c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1));
  const org = (await accounts.personalOrg(owner.id))!;
  const shown = async () => ((await (await j.fetch("/api/orgs/asks")).json()) as OrgPage).org.aiAssistant;
  const update = (data: unknown) =>
    j.fetch("/api/auth/organization/update", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ organizationId: org.id, data }) });

  assert.equal(await shown(), null, "a server without the assistant");
  const q = quotas as { hasAi: boolean };
  q.hasAi = true;
  try {
    assert.equal(await shown(), true);
    assert.equal((await update({ aiAssistant: "no" })).status, 400);
    assert.equal((await update({ aiAssistant: false })).status, 200);
    assert.equal(await shown(), false);
    assert.equal((await accounts.orgSettings(org.id))?.aiAssistant, false);
    assert.equal((await update({ aiAssistant: true })).status, 200);
    assert.equal(await shown(), true);
  } finally {
    q.hasAi = false;
  }
});

test("AI training on an org's private repos: shown where the server has terms; only a server admin changes it", async () => {
  const owner = await signUp("trains@example.com", "Trains", "trains", true);
  const j = new Jar();
  for (const c of (await ctx.test.login({ userId: owner.id })).headers.get("cookie")!.split("; ")) j.cookies.set(c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1));
  const send = (jar: Jar, method: string, path: string, body?: unknown) =>
    jar.fetch(path, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  const org = (await accounts.personalOrg(owner.id))!;

  // No terms: no setting
  assert.equal(((await (await j.fetch("/api/orgs/trains")).json()) as OrgPage).org.aiTraining, null);
  assert.equal((await send(adminJar, "PUT", "/api/orgs/trains/ai-training", { aiTraining: false })).status, 404);

  terms = new Terms({ db: meta, accounts, viewer: (req) => server.requestViewer(req), publicUrl: settings.publicUrl }, loadLegal(LEGAL));
  try {
    assert.equal(((await (await j.fetch("/api/orgs/trains")).json()) as OrgPage).org.aiTraining, true);
    // Its owner can't turn it off, here or through better-auth
    let r = await send(j, "PUT", "/api/orgs/trains/ai-training", { aiTraining: false });
    assert.equal(r.status, 403, await r.clone().text());
    r = await send(j, "POST", "/api/auth/organization/update", { organizationId: org.id, data: { aiTraining: false } });
    assert.equal(r.status, 403, await r.clone().text());
    assert.equal((await accounts.orgSettings(org.id))?.aiTraining, true);
    // A server admin can
    assert.equal((await send(adminJar, "PUT", "/api/orgs/trains/ai-training", { aiTraining: "no" })).status, 400);
    assert.equal((await send(adminJar, "PUT", "/api/orgs/trains/ai-training", { aiTraining: false, other: 1 })).status, 400);
    assert.equal((await send(adminJar, "GET", "/api/orgs/trains/ai-training")).status, 405);
    r = await send(adminJar, "PUT", "/api/orgs/trains/ai-training", { aiTraining: false });
    assert.deepEqual(await r.json(), { aiTraining: false });
    assert.equal(((await (await j.fetch("/api/orgs/trains")).json()) as OrgPage).org.aiTraining, false);
  } finally {
    terms = null;
  }
});

test("passkey-first sign-up from an invite, then passkey sign-in; nothing is made without an invite", async () => {
  // Without an invite: the ceremony runs, but no account or passkey is made
  const lone = new Jar();
  const usersBefore = await accounts.userCount();
  const refused = await passkeySignUp(lone, new Authenticator(base), "Lone Wolf");
  assert.equal(refused.status, 403, await refused.clone().text());
  assert.equal(((await refused.json()) as { code: string }).code, INVITE_REQUIRED);
  assert.equal(await accounts.userCount(), usersBefore, "no account made");
  const before = await accounts.userCount();

  // With an invite
  const { code } = await accounts.createInvite({ createdBy: null, uses: 1, days: 1 });
  const jar = new Jar();
  await jar.fetch(`/join/${code}`);
  const key = new Authenticator(base);
  const r = await passkeySignUp(jar, key, "Pat Keys");
  assert.equal(r.status, 200, await r.clone().text());
  const s = await sessionOf(jar);
  assert.ok(s, "signed in after sign-up");
  assert.match(s!.user.email, new RegExp(`^[a-z0-9]+@${PASSKEY_EMAIL_DOMAIN.replace(".", "\\.")}$`));
  assert.equal(await accounts.userCount(), before + 1);
  assert.equal((await accounts.personalOrg(s!.user.id))?.slug, "pat-keys");
  assert.equal(await accounts.validInvite(code), null, "the invite was used");

  // Signed out, then back in with the passkey
  const again = new Jar();
  const o = await again.fetch("/api/auth/passkey/generate-authenticate-options");
  assert.equal(o.status, 200);
  const v = await again.fetch("/api/auth/passkey/verify-authentication", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ response: key.get((await o.json()) as { challenge: string; rpId?: string }, "localhost") }),
  });
  assert.equal(v.status, 200, await v.clone().text());
  assert.equal((await sessionOf(again))?.user.id, s!.user.id);
});

test("a passkey account no passkey was stored for is swept after a while", async () => {
  const orphan = await signUp(`orphan@${PASSKEY_EMAIL_DOMAIN}`, "Orphan", "orphan");
  assert.deepEqual(await accounts.sweepPasskeyOrphans(60_000), [], "too new to sweep");
  await meta.drizzle.update(t.user).set({ createdAt: new Date(Date.now() - 3_600_000) }).where(eq(t.user.id, orphan.id)).run();
  assert.deepEqual(await accounts.sweepPasskeyOrphans(60_000), [orphan.id]);
  assert.equal(await accounts.personalOrg(orphan.id), null);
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

test("shared orgs: POST /api/orgs with a session or a token (its maker the owner); /api/me with a token", async () => {
  const u = await signUp("maker@example.com", "Mara Maker", "mara");
  const cookie = (await ctx.test.login({ userId: u.id })).headers.get("cookie")!;
  const { key } = await server.instance.api.createApiKey({ body: { name: "script", userId: u.id } });
  const post = (body: unknown, headers: Record<string, string>) =>
    fetch(`${base}/api/orgs`, { method: "POST", headers: { ...headers, "content-type": "application/json", origin: base }, body: JSON.stringify(body) });
  const bearer = { authorization: `Bearer ${key}` };

  // Signed out, or a bad token: refused
  assert.equal((await post({ name: "Acme" }, {})).status, 401);
  assert.equal((await post({ name: "Acme" }, { authorization: "Bearer scp_nope" })).status, 401);
  // A session: the slug from the name; the maker its owner; a shared org
  let r = await post({ name: "Acme Engineering" }, { cookie });
  assert.equal(r.status, 201, await r.clone().text());
  const acme = (await r.json()) as { id: string; slug: string; role: string; personal: boolean; url: string };
  assert.deepEqual([acme.slug, acme.role, acme.personal, acme.url], ["acme-engineering", "owner", false, "/acme-engineering"]);
  assert.equal(await accounts.role(u.id, acme.id), "owner");
  assert.equal((await accounts.orgBySlug("acme-engineering"))?.personalOf, null);
  // A token: the same, with its own slug
  r = await post({ name: "Acme Labs", slug: "acme-labs" }, bearer);
  assert.equal(r.status, 201, await r.clone().text());
  // Taken, reserved, malformed, unknown fields, no name
  assert.equal((await post({ name: "Again", slug: "acme-labs" }, bearer)).status, 409);
  assert.equal((await post({ name: "Mara", slug: "mara" }, bearer)).status, 409, "a handle is an org's slug");
  assert.equal((await post({ name: "X", slug: "api" }, bearer)).status, 400);
  assert.equal((await post({ name: "X", slug: "Bad Slug" }, bearer)).status, 400);
  assert.equal((await post({ name: "X", slug: "x-y", personalOf: u.id }, bearer)).status, 400);
  assert.equal((await post({ name: " " }, bearer)).status, 400);
  assert.equal((await fetch(`${base}/api/orgs`, { headers: bearer })).status, 405);

  // /api/me with the token: the same answer as with the session
  const byToken = (await (await fetch(`${base}/api/me`, { headers: bearer })).json()) as Me;
  const bySession = (await (await fetch(`${base}/api/me`, { headers: { cookie } })).json()) as Me;
  assert.deepEqual(byToken, bySession);
  assert.deepEqual(byToken.orgs.map((o) => [o.slug, o.personal, o.role]), [["mara", true, "owner"], ["acme-engineering", false, "owner"], ["acme-labs", false, "owner"]]);
  assert.equal((await fetch(`${base}/api/me`, { headers: { authorization: "Bearer scp_nope" } })).status, 401);
  // An org's page with the token
  const page = (await (await fetch(`${base}/api/orgs/acme-labs`, { headers: bearer })).json()) as OrgPage;
  assert.equal(page.role, "owner");
  // Inviting needs a session (better-auth's invitations)
  const inv = await fetch(`${base}/api/orgs/acme-labs/invitations`, { method: "POST", headers: { ...bearer, "content-type": "application/json" }, body: JSON.stringify({ handle: "olive", role: "viewer" }) });
  assert.equal(inv.status, 403);
});

test("the pages' endpoints: sign-in methods, /api/me, an org's page; invitations by handle, accepted through better-auth", async () => {
  const getJson = async <T>(path: string, cookie = "") => {
    const r = await fetch(`${base}${path}`, { headers: { cookie } });
    assert.equal(r.headers.get("cache-control"), "private, no-store", path);
    return { status: r.status, body: (await r.json()) as T };
  };
  // Sign-in methods: what's configured; whether this browser holds a usable invite
  let m = (await getJson<SignInMethods>("/api/sign-in-methods")).body;
  assert.deepEqual(m, { passkey: true, github: false, google: false, oidc: [{ id: "mock", name: "Mock IdP" }], signup: "invite", invited: false, firstAccount: false, setup: false });
  const { code } = await accounts.createInvite({ createdBy: null, uses: 1, days: 1 });
  const jar = new Jar();
  await jar.fetch(`/join/${code}`);
  m = (await getJson<SignInMethods>("/api/sign-in-methods", jar.header())).body;
  assert.equal(m.invited, true);

  // /api/me: nobody, then an owner with their personal org first
  assert.deepEqual((await getJson<Me>("/api/me")).body, { user: null, orgs: [], folders: [], invitations: [], publicRepos: true, sample: null, terms: false, termsAccepted: null });
  const owner = await signUp("owner@example.com", "Olive Owner", "olive");
  const ownerCookie = (await ctx.test.login({ userId: owner.id })).headers.get("cookie")!;
  const team = await server.instance.api.createOrganization({ headers: new Headers({ cookie: ownerCookie }), body: { name: "HW Team", slug: "hw-team" } });
  let me = (await getJson<Me>("/api/me", ownerCookie)).body;
  assert.deepEqual(me.user, { id: owner.id, name: "Olive Owner", handle: "olive", admin: false });
  assert.deepEqual(me.orgs.map((o) => [o.slug, o.personal, o.role]), [["olive", true, "owner"], ["hw-team", false, "owner"]]);

  // Invitations by handle: owners only, to someone with an account
  const member = await signUp("mel@example.com", "Mel Member", "mel");
  const memberCookie = (await ctx.test.login({ userId: member.id })).headers.get("cookie")!;
  const invite = (body: unknown, cookie = ownerCookie, slug = "hw-team") =>
    fetch(`${base}/api/orgs/${slug}/invitations`, { method: "POST", headers: { cookie, "content-type": "application/json", origin: base }, body: JSON.stringify(body) });
  assert.equal((await invite({ handle: "nobody", role: "editor" })).status, 404);
  assert.equal((await invite({ handle: "mel", role: "admin" })).status, 400);
  assert.equal((await invite({ handle: "mel", role: "editor" }, memberCookie)).status, 404, "a non-member: no such org");
  assert.equal((await invite({ handle: "mel", role: "editor" }, "")).status, 401);
  const made = await invite({ handle: "@Mel", role: "editor" });
  assert.equal(made.status, 201);
  const inv = (await made.json()) as { id: string; handle: string; role: string };
  assert.deepEqual([inv.handle, inv.role], ["mel", "editor"]);
  let page = (await getJson<OrgPage>("/api/orgs/hw-team", ownerCookie)).body;
  assert.deepEqual(page.invitations?.map((i) => [i.handle, i.name, i.role]), [["mel", "Mel Member", "editor"]]);

  // Mel sees it at home and accepts it (better-auth's own endpoint)
  me = (await getJson<Me>("/api/me", memberCookie)).body;
  assert.deepEqual(me.invitations.map((i) => [i.id, i.org.slug, i.role, i.inviter]), [[inv.id, "hw-team", "editor", "Olive Owner"]]);
  const ok = await fetch(`${base}/api/auth/organization/accept-invitation`, {
    method: "POST",
    headers: { cookie: memberCookie, "content-type": "application/json", origin: base },
    body: JSON.stringify({ invitationId: inv.id }),
  });
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.equal(await accounts.role(member.id, team!.id), "editor");
  assert.equal((await invite({ handle: "olive", role: "viewer" }, memberCookie)).status, 403, "an editor can't invite");

  // The org's page: members see its members; only owners its invitations; the signed out nothing, until a repo is public
  page = (await getJson<OrgPage>("/api/orgs/hw-team", ownerCookie)).body;
  assert.equal(page.role, "owner");
  assert.deepEqual(page.members?.map((x) => [x.name, x.handle, x.role]), [["Mel Member", "mel", "editor"], ["Olive Owner", "olive", "owner"]]);
  assert.deepEqual(page.invitations, []);
  page = (await getJson<OrgPage>("/api/orgs/hw-team", memberCookie)).body;
  assert.equal(page.role, "editor");
  assert.equal(page.members?.length, 2);
  assert.equal(page.invitations, null);
  assert.equal((await getJson<OrgPage>("/api/orgs/hw-team")).status, 404);
  assert.equal((await getJson<OrgPage>("/api/orgs/no-such-org", ownerCookie)).status, 404);
  await accounts.createRepo({ orgId: team!.id, name: "secret board" });
  await accounts.createRepo({ orgId: team!.id, name: "open board", visibility: "public" });
  const out = await getJson<OrgPage>("/api/orgs/hw-team");
  assert.equal(out.status, 200);
  assert.deepEqual(out.body.repos.map((r) => [r.url, r.public]), [["/hw-team/open-board", true]]);
  assert.equal(out.body.members, null);
  assert.equal(out.body.role, null);
  page = (await getJson<OrgPage>("/api/orgs/hw-team", memberCookie)).body;
  assert.deepEqual(page.repos.map((r) => r.slug).sort(), ["open-board", "secret-board"]);
});

test("folders: made, listed, renamed, moved, deleted; their own members (someone outside the org too)", async () => {
  const owner = await signUp("fo@example.com", "Fay Owner", "fay");
  const ownerCookie = (await ctx.test.login({ userId: owner.id })).headers.get("cookie")!;
  const outsider = await signUp("cu@example.com", "Cy Customer", "cy");
  const outsiderCookie = (await ctx.test.login({ userId: outsider.id })).headers.get("cookie")!;
  const stranger = await signUp("st@example.com", "Stan Stranger", "stan");
  const strangerCookie = (await ctx.test.login({ userId: stranger.id })).headers.get("cookie")!;
  const { key } = await server.instance.api.createApiKey({ body: { name: "script", userId: owner.id } });
  const org = await server.createOrg(owner.id, { name: "Acme Co", slug: "acme-co" });
  const call = async <T>(method: string, path: string, headers: Record<string, string>, body?: unknown) => {
    const r = await fetch(`${base}${path}`, { method, headers: { ...headers, "content-type": "application/json", origin: base }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as T };
  };
  const as = (cookie: string) => ({ cookie });

  // Made by an editor or owner of where it goes (a session or a token); nested by `parent`
  let r = await call<FolderEntry>("POST", "/api/orgs/acme-co/folders", as(ownerCookie), { name: "Customer" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual([r.body.slug, r.body.path, r.body.url], ["customer", "customer", "/acme-co/customer"]);
  r = await call<FolderEntry>("POST", "/api/orgs/acme-co/folders", { authorization: `Bearer ${key}` }, { name: "Rev B", slug: "rev-b", parent: "customer" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.url, "/acme-co/customer/rev-b");
  assert.equal((await call("POST", "/api/orgs/acme-co/folders", as(ownerCookie), { name: "x", slug: "customer" })).status, 409);
  assert.equal((await call("POST", "/api/orgs/acme-co/folders", as(ownerCookie), { name: "x", parent: "nope" })).status, 403);
  assert.equal((await call("POST", "/api/orgs/acme-co/folders", as(ownerCookie), { name: "x", color: "red" })).status, 400);
  assert.equal((await call("POST", "/api/orgs/acme-co/folders", as(ownerCookie), { name: "" })).status, 400);
  assert.equal((await call("POST", "/api/orgs/acme-co/folders", as(strangerCookie), { name: "x" })).status, 403);
  assert.equal((await call("POST", "/api/orgs/no-such-org/folders", as(strangerCookie), { name: "x" })).status, 403, "the same answer as an org they can't make folders in");
  assert.equal((await call("POST", "/api/orgs/acme-co/folders", {}, { name: "x" })).status, 401);
  const customer = (await accounts.folderTree(org.id)).child(null, "customer")!;
  await accounts.createRepo({ orgId: org.id, folderId: customer.id, name: "main board" });

  // The org's page: its top-level folders; a folder's page: what's in it, the folders above it, its members
  let o = await call<OrgPage>("GET", "/api/orgs/acme-co", as(ownerCookie));
  assert.deepEqual(o.body.folders.map((f) => f.url), ["/acme-co/customer"]);
  assert.deepEqual(o.body.repos, [], "what's in a folder is on its page");
  let f = await call<FolderPage>("GET", "/api/folders/acme-co/customer/rev-b", as(ownerCookie));
  assert.equal(f.status, 200);
  assert.deepEqual([f.body.folder.path, f.body.crumbs.map((c) => c.path), f.body.role, f.body.members], ["customer/rev-b", ["customer"], "owner", []]);
  f = await call<FolderPage>("GET", "/api/folders/acme-co/customer", as(ownerCookie));
  assert.deepEqual([f.body.folders.map((x) => x.slug), f.body.repos.map((x) => x.url)], [["rev-b"], ["/acme-co/customer/main-board"]]);
  // Someone with no part in it: the same 404 as no folder
  for (const path of ["/api/folders/acme-co/customer", "/api/folders/acme-co/nothing", "/api/orgs/acme-co"]) assert.equal((await call("GET", path, as(strangerCookie))).status, 404, path);

  // Members of its own: its owners add them by handle (someone outside the org too); their role reaches inside
  accessChanges.length = 0;
  assert.equal((await call("PUT", "/api/folders/acme-co/customer/-/members/cy", as(strangerCookie), { role: "viewer" })).status, 404, "a folder they can't see");
  assert.equal((await call("PUT", "/api/folders/acme-co/customer/-/members/nobody", as(ownerCookie), { role: "viewer" })).status, 404);
  assert.equal((await call("PUT", "/api/folders/acme-co/customer/-/members/cy", as(ownerCookie), { role: "admin" })).status, 400);
  const added = await call<{ members: FolderMember[] }>("PUT", "/api/folders/acme-co/customer/-/members/@Cy", as(ownerCookie), { role: "viewer" });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.deepEqual(added.body.members.map((m) => [m.handle, m.role]), [["cy", "viewer"]]);
  assert.deepEqual(accessChanges.splice(0), [{ userId: outsider.id }]);
  const me = (await call<Me>("GET", "/api/me", as(outsiderCookie))).body;
  assert.deepEqual(me.folders.map((x) => [x.org, x.path, x.role, x.url]), [["acme-co", "customer", "viewer", "/acme-co/customer"]]);
  o = await call<OrgPage>("GET", "/api/orgs/acme-co", as(outsiderCookie));
  assert.deepEqual([o.status, o.body.role, o.body.members, o.body.folders.map((x) => x.slug)], [200, null, null, ["customer"]]);
  f = await call<FolderPage>("GET", "/api/folders/acme-co/customer/rev-b", as(outsiderCookie));
  assert.deepEqual([f.status, f.body.role], [200, "viewer"]);
  // A viewer changes nothing
  assert.equal((await call("PATCH", "/api/folders/acme-co/customer", as(outsiderCookie), { name: "Mine" })).status, 403);
  assert.equal((await call("PUT", "/api/folders/acme-co/customer/-/members/stan", as(outsiderCookie), { role: "viewer" })).status, 403);
  assert.equal((await call("POST", "/api/orgs/acme-co/folders", as(outsiderCookie), { name: "x", parent: "customer" })).status, 403);

  // Renamed and moved by its owners (its old paths redirect: repos-test.ts, routes-test.ts); settings are checked
  orgChanges.length = 0;
  let p = await call<FolderPage>("PATCH", "/api/folders/acme-co/customer", as(ownerCookie), { slug: "cust", name: "Customer A" });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.deepEqual([p.body.folder.url, p.body.folder.name], ["/acme-co/cust", "Customer A"]);
  assert.deepEqual(orgChanges.splice(0), [org.id], "the org's paths changed: its edge cache purged, its connections checked");
  assert.equal((await call("PATCH", "/api/folders/acme-co/cust", as(ownerCookie), { parent: "cust/rev-b" })).status, 409);
  assert.equal((await call("PATCH", "/api/folders/acme-co/cust", as(ownerCookie), { parent: "nope" })).status, 403);
  assert.equal((await call("PATCH", "/api/folders/acme-co/cust", as(ownerCookie), { settings: { colour: "red" } })).status, 400);
  assert.equal((await call("PATCH", "/api/folders/acme-co/cust", as(ownerCookie), { owner: "x" })).status, 400);
  p = await call<FolderPage>("PATCH", "/api/folders/acme-co/cust/rev-b", as(ownerCookie), { parent: "" });
  assert.equal(p.body.folder.url, "/acme-co/rev-b");
  assert.equal((await call("GET", "/api/folders/acme-co/cust/rev-b", as(ownerCookie))).status, 404, "the API names folders by their current path");

  // Deleted only empty; anyone may leave a folder
  assert.equal((await call("DELETE", "/api/folders/acme-co/cust", as(ownerCookie))).status, 409);
  assert.equal((await call("DELETE", "/api/folders/acme-co/rev-b", as(outsiderCookie))).status, 404, "out of the folder they can see");
  assert.equal((await call("DELETE", "/api/folders/acme-co/rev-b", as(ownerCookie))).status, 200);
  assert.equal((await call("DELETE", "/api/folders/acme-co/cust/-/members/cy", as(outsiderCookie))).status, 200);
  assert.equal((await call("GET", "/api/folders/acme-co/cust", as(outsiderCookie))).status, 404, "gone with the membership");
  assert.deepEqual((await call<Me>("GET", "/api/me", as(outsiderCookie))).body.folders, []);
});

test("access changes are reported: roles, membership, leaving, sign-out, tokens, bans, users and orgs deleted", async () => {
  const owner = await signUp("ac-owner@example.com", "Ace Owner", "ace-owner");
  const ownerCookie = (await ctx.test.login({ userId: owner.id })).headers.get("cookie")!;
  const org = (await server.instance.api.createOrganization({ headers: new Headers({ cookie: ownerCookie }), body: { name: "Access Team", slug: "access-team" } }))!;
  const m = await signUp("ac-member@example.com", "Ace Member", "ace-member");
  const memberCookie = (await ctx.test.login({ userId: m.id })).headers.get("cookie")!;
  const post = async (cookie: string, path: string, body: unknown) => {
    const r = await fetch(`${base}/api/auth${path}`, { method: "POST", headers: { cookie, "content-type": "application/json", origin: base }, body: JSON.stringify(body) });
    assert.equal(r.status, 200, `${path}: ${await r.clone().text()}`);
    return r.json() as Promise<Record<string, unknown>>;
  };
  /** The scopes reported since the last call. */
  const took = () => accessChanges.splice(0);
  const member = () => ({ userId: m.id });
  took();

  const added = (await server.instance.api.addMember({ body: { userId: m.id, role: "editor", organizationId: org.id } }))!;
  assert.deepEqual(took(), [member()], "added");
  await post(ownerCookie, "/organization/update-member-role", { memberId: added.id, role: "viewer", organizationId: org.id });
  assert.deepEqual(took(), [member()], "a role changed");
  await post(memberCookie, "/organization/leave", { organizationId: org.id });
  assert.deepEqual(took(), [member()], "left");
  const again = (await server.instance.api.addMember({ body: { userId: m.id, role: "editor", organizationId: org.id } }))!;
  took();
  await post(ownerCookie, "/organization/remove-member", { memberIdOrEmail: again.id, organizationId: org.id });
  assert.deepEqual(took(), [member()], "removed");

  const key = await server.instance.api.createApiKey({ body: { name: "script", userId: m.id } });
  took();
  await post(memberCookie, "/api-key/delete", { keyId: key.id });
  assert.deepEqual(took(), [member()], "a token deleted");
  await post(memberCookie, "/sign-out", {});
  assert.deepEqual(took(), [member()], "signed out (the session deleted)");

  // A ban (the user updated, their sessions deleted), and the user deleted: as the admin plugin does them
  const internal = (await server.instance.$context).internalAdapter;
  await ctx.test.login({ userId: m.id });
  took();
  await internal.updateUser(m.id, { banned: true });
  await internal.deleteUserSessions(m.id);
  assert.deepEqual(took(), [member(), member()], "banned: the user, then their session");
  await internal.deleteUser(m.id);
  assert.ok(took().some((s) => "userId" in s && s.userId === m.id), "the user deleted");

  // An org deleted (it holds no repos: they must go first): everyone's connections are checked
  await post(ownerCookie, "/organization/delete", { organizationId: org.id });
  assert.deepEqual(took(), [{ all: true }], "an org deleted");
});

test("a user always keeps a way to sign in: the last passkey or linked account can't be removed", async () => {
  const u = await signUp("ways@example.com", "Two Ways", "twoways");
  const cookie = (await ctx.test.login({ userId: u.id })).headers.get("cookie")!;
  const post = (path: string, body: unknown) =>
    fetch(`${base}/api/auth${path}`, { method: "POST", headers: { cookie, "content-type": "application/json", origin: base }, body: JSON.stringify(body) });
  const account = await ctx.internalAdapter.linkAccount({ userId: u.id, providerId: "mock", accountId: "ways-sub" });
  // Only a linked account: it stays
  let r = await post("/unlink-account", { accountId: account.id });
  assert.equal(r.status, 400);
  assert.equal(((await r.json()) as { code: string }).code, LAST_SIGN_IN_METHOD);
  // With a passkey too, the account may go; then the passkey is the last way in
  meta.drizzle.insert(t.passkey).values({ id: "pk-ways", name: "Laptop", publicKey: "x", userId: u.id, credentialID: "cred-ways", counter: 0, deviceType: "singleDevice", backedUp: false, createdAt: new Date() }).run();
  r = await post("/unlink-account", { accountId: account.id });
  assert.equal(r.status, 200, await r.clone().text());
  r = await post("/passkey/delete-passkey", { id: "pk-ways" });
  assert.equal(r.status, 400);
  assert.equal(((await r.json()) as { code: string }).code, LAST_SIGN_IN_METHOD);
  assert.deepEqual(await accounts.signInMethods(u.id), { passkeys: ["pk-ways"], accounts: [] });
});
