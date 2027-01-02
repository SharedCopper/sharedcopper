// SPDX-License-Identifier: AGPL-3.0-or-later
//
// OAuth for agents (plans/mcp-agents.md step 8: server/src/auth.ts's jwt, mcp and cimd plugins, Auth.mcpViewer,
// /api/me/apps), on a fresh database, without the core, through the handlers main.ts mounts:
//
//  - discovery: /api/mcp's protected resource metadata (RFC 9728) and the authorization server's (RFC 8414), with
//    Client ID Metadata Documents on and no open registration endpoint
//  - /api/mcp unsigned: 401 whose WWW-Authenticate names the resource metadata (where an MCP client starts)
//  - an app named by its Client ID Metadata Document (served here by the test's fetcher, as Claude's clients publish
//    theirs): authorize signed out goes to /login, signed in to the consent page; Allow gives a code, PKCE trades
//    it for an access token (a JWT for /api/mcp) and a refresh token; Deny gives access_denied; a redirect the
//    document doesn't list is refused
//  - the access token is the app's user at /api/mcp (via "app", named by the app); a forged one isn't
//  - Connected apps: listed, the review switch set (a session only), disconnecting stops its tokens (access and
//    refresh), the switch kept for a reconnect
//
//   node --test server/test/oauth-test.ts

import { betterAuth } from "better-auth";
import { testUtils } from "better-auth/plugins";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer, get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Access } from "../src/access.ts";
import { AccountsDb } from "../src/accounts-db.ts";
import { accountsRoute } from "../src/accounts-http.ts";
import { Auth, authOptions, authSecret, OAUTH_CONSENT_PAGE, SetupCode, type AuthSettings } from "../src/auth.ts";
import { DB_FILE, MetaDb } from "../src/db.ts";
import { json } from "../src/http.ts";
import { FsStorageMeter, NO_LIMITS, Quotas } from "../src/quotas.ts";

const dir = mkdtempSync(join(tmpdir(), "sc-oauth-"));
const meta = new MetaDb(join(dir, DB_FILE));
const accounts = new AccountsDb(meta);
const quotas = new Quotas({ limits: { ...NO_LIMITS }, accounts, db: meta, meter: new FsStorageMeter(dir), inUse: () => [], docRepo: () => null });
const access = new Access(accounts, { publicRepos: true });
const setup = new SetupCode(dir);

let server: Auth;
let settings: AuthSettings;
let ctx: Awaited<ReturnType<typeof betterAuth>["$context"]> & { test: { login(o: { userId: string }): Promise<{ headers: Headers }> } };
// As main.ts routes them; /api/mcp answers who the request is (Auth.mcpViewer) instead of running the tools
const http = createServer((req, res) => {
  const parts = new URL(req.url ?? "/", "http://x").pathname.split("/").filter(Boolean);
  void (async () => {
    if (parts[0] === ".well-known" && (parts[1] === "oauth-protected-resource" || parts[1] === "oauth-authorization-server")) return server.handler(req, res);
    if (parts[0] === "api" && parts[1] === "auth") return server.handler(req, res);
    if (parts[0] === "api" && parts[1] === "mcp" && parts.length === 2) {
      const who = await server.mcpViewer(req);
      if (!("viewer" in who)) return json(res, who.status, { error: who.error }, { "WWW-Authenticate": who.challenge });
      return json(res, 200, who.viewer);
    }
    if (await accountsRoute({ auth: server, accounts, access, thumbnailOf: () => null, publicUrl: settings.publicUrl, setup, orgChanged: async () => {}, accessChanged: async () => {}, quotas, terms: null, sample: null }, req, res, parts)) return;
    res.writeHead(404).end();
  })().catch((e) => {
    res.writeHead((e as { status?: number }).status ?? 500, { "content-type": "application/json" }).end(JSON.stringify({ error: (e as Error).message }));
  });
});
let base = "";
let resource = "";

// The app's Client ID Metadata Document, at its client id (an https URL), as the server fetches it: shaped as
// Claude Code's (https://claude.ai/oauth/claude-code-client-metadata, 2026-12-11), loopback redirects on any port
// and no application_type (so a native app, inferred)
const CLIENT_ID = "https://agent.example/oauth/client.json";
const REDIRECT = "http://localhost:43123/callback";
const clientDocument = {
  client_id: CLIENT_ID,
  client_name: "Test agent",
  client_uri: "https://agent.example",
  redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};
const metadataFetches: string[] = [];
const clientMetadataFetch = async (input: Request | string | URL) => {
  const url = String(input instanceof Request ? input.url : input);
  metadataFetches.push(url);
  if (url !== CLIENT_ID) return new Response("not found", { status: 404 });
  return Response.json(clientDocument, { headers: { "cache-control": "max-age=300" } });
};

before(async () => {
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  base = `http://localhost:${(http.address() as { port: number }).port}`;
  resource = `${base}/api/mcp`;
  settings = { secret: authSecret(dir, undefined), publicUrl: base, github: null, google: null, oidc: [], signup: "invite", clientMetadataFetch };
  server = new Auth(accounts, settings);
  const options = authOptions(accounts, settings);
  ctx = (await betterAuth({ ...options, plugins: [...options.plugins, testUtils()] }).$context) as unknown as typeof ctx;
});
after(() => {
  http.close();
  meta.close();
});

/** A signed-in browser's cookie header for a new user. */
async function signedIn(email: string, name: string) {
  const user = await ctx.internalAdapter.createUser({ email, name, emailVerified: true }, { method: "admin" });
  return { user, cookie: (await ctx.test.login({ userId: user.id })).headers.get("cookie")! };
}

/** A browser opening @a url (authorize answers a script with JSON instead of a redirect, and fetch says it's
 *  one: Sec-Fetch-Mode: cors): its status and where it's sent. */
function navigate(url: string, cookie?: string) {
  return new Promise<{ status: number; location: string | null }>((done, fail) => {
    get(url, { headers: { accept: "text/html", "sec-fetch-mode": "navigate", ...(cookie ? { cookie } : {}) } }, (r) => {
      r.resume();
      done({ status: r.statusCode ?? 0, location: r.headers.location ?? null });
    }).on("error", fail);
  });
}

/** One authorization code flow's request (PKCE S256), and its verifier. */
function authorizeUrl(clientId: string, redirect = REDIRECT) {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirect, state: "st4te", code_challenge: challenge, code_challenge_method: "S256", resource });
  return { url: `${base}/api/auth/oauth2/authorize?${q}`, verifier };
}

/** Authorize as @a cookie's user and answer the consent page (@a accept): where the app is sent back to. */
async function consent(clientId: string, cookie: string, accept: boolean) {
  const { url, verifier } = authorizeUrl(clientId);
  const r = await navigate(url, cookie);
  assert.equal(r.status, 302);
  const to = new URL(r.location!, base);
  assert.equal(to.pathname, OAUTH_CONSENT_PAGE, r.location!);
  const answer = await fetch(`${base}/api/auth/oauth2/consent`, {
    method: "POST",
    headers: { cookie, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ accept, oauth_query: to.search.slice(1) }),
  });
  assert.equal(answer.status, 200, await answer.clone().text());
  const back = new URL(((await answer.json()) as { url: string }).url);
  return { back, verifier };
}

async function token(body: Record<string, string>) {
  const r = await fetch(`${base}/api/auth/oauth2/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
  return { status: r.status, body: (await r.json()) as { access_token?: string; refresh_token?: string; token_type?: string; error?: string } };
}

const mcp = (authorization?: string) => fetch(`${base}/api/mcp`, { method: "POST", headers: authorization ? { authorization } : {} });

test("discovery: the MCP resource's metadata and the authorization server's, CIMD on, no open registration", async () => {
  const prm = await fetch(`${base}/.well-known/oauth-protected-resource/api/mcp`);
  assert.equal(prm.status, 200);
  const p = (await prm.json()) as { resource: string; authorization_servers: string[] };
  assert.equal(p.resource, resource);
  assert.deepEqual(p.authorization_servers, [`${base}/api/auth`]);
  const asm = await fetch(`${base}/.well-known/oauth-authorization-server/api/auth`);
  assert.equal(asm.status, 200);
  const a = (await asm.json()) as Record<string, unknown>;
  assert.equal(a.issuer, `${base}/api/auth`);
  assert.equal(a.authorization_endpoint, `${base}/api/auth/oauth2/authorize`);
  assert.equal(a.token_endpoint, `${base}/api/auth/oauth2/token`);
  assert.equal(a.client_id_metadata_document_supported, true);
  // (Claude's clients use a metadata document only when public clients are allowed too)
  assert.ok((a.token_endpoint_auth_methods_supported as string[]).includes("none"));
  assert.equal(a.registration_endpoint, undefined);
  assert.ok((a.code_challenge_methods_supported as string[]).includes("S256"));
});

test("/api/mcp unsigned: 401 pointing at the resource metadata", async () => {
  const r = await mcp();
  assert.equal(r.status, 401);
  assert.match(r.headers.get("www-authenticate") ?? "", new RegExp(`resource_metadata="${base}/.well-known/oauth-protected-resource/api/mcp"`));
  const forged = await mcp("Bearer eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJ4In0.c2ln");
  assert.equal(forged.status, 401);
  assert.match(forged.headers.get("www-authenticate") ?? "", /resource_metadata=/);
});

test("an app: sign in, Allow, tokens, the agent at /api/mcp, refresh, review switch, disconnect", async () => {
  const clientId = CLIENT_ID;
  const ada = await signedIn("ada@example.com", "Ada");

  // Signed out, authorize sends the person to sign in (the request signed, for the page to resume)
  const out = await navigate(authorizeUrl(clientId).url);
  assert.equal(out.status, 302);
  const login = new URL(out.location!, base);
  assert.equal(login.pathname, "/login");
  assert.ok(login.searchParams.get("sig"), "the sign-in page gets the signed request");
  assert.ok(metadataFetches.includes(CLIENT_ID), "the app's metadata document was fetched");

  // A redirect its document doesn't list: refused, never sent there
  const elsewhere = await navigate(authorizeUrl(clientId, "https://evil.example/cb").url, ada.cookie);
  assert.ok(!(elsewhere.location ?? "").startsWith("https://evil.example"), `refused: ${elsewhere.status} ${elsewhere.location}`);

  // Deny: the app hears access_denied, and nothing is connected
  const denied = await consent(clientId, ada.cookie, false);
  assert.equal(denied.back.searchParams.get("error"), "access_denied");
  assert.deepEqual(await accounts.connectedApps(ada.user.id), []);

  // Allow: a code for the app's redirect, traded with PKCE for tokens bound to /api/mcp
  const { back } = await consent(clientId, ada.cookie, true);
  assert.equal(`${back.origin}${back.pathname}`, REDIRECT);
  assert.equal(back.searchParams.get("state"), "st4te");
  const code = back.searchParams.get("code")!;
  assert.ok(code);
  const wrongVerifier = await token({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: "x".repeat(43), resource });
  assert.equal(wrongVerifier.status, 400);
  // (A failed exchange spends the code.) Authorizing again once allowed: straight back with a code, no page
  const second = authorizeUrl(clientId);
  const allowed = await navigate(second.url, ada.cookie);
  const again = new URL(allowed.location!);
  assert.equal(`${again.origin}${again.pathname}`, REDIRECT);
  const t = await token({ grant_type: "authorization_code", code: again.searchParams.get("code")!, redirect_uri: REDIRECT, client_id: clientId, code_verifier: second.verifier, resource });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.equal(t.body.access_token!.split(".").length, 3, "a JWT");
  assert.ok(t.body.refresh_token);

  // The agent at /api/mcp: Ada, through the app, named by it
  const me = await mcp(`Bearer ${t.body.access_token}`);
  assert.equal(me.status, 200, await me.clone().text());
  // (Ada is the server's first account, so its admin)
  assert.deepEqual(await me.json(), { userId: ada.user.id, name: "Ada", admin: true, via: "app", tokenName: "Test agent", appId: clientId });
  // An access token isn't an API token: the REST API refuses it
  assert.equal((await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${t.body.access_token}` } })).status, 401);

  // Connected apps: listed; the review switch (a session only)
  const listed = (await (await fetch(`${base}/api/me/apps`, { headers: { cookie: ada.cookie } })).json()) as { clientId: string; name: string; settings: object }[];
  assert.deepEqual(
    listed.map((a) => [a.clientId, a.name, a.settings]),
    [[clientId, "Test agent", {}]],
  );
  const patch = (body: unknown, cookie = ada.cookie, method = "PATCH") =>
    fetch(`${base}/api/me/apps`, { method, headers: { cookie, origin: base, "content-type": "application/json" }, body: JSON.stringify(body) });
  const org = (await accounts.personalOrg(ada.user.id))!;
  const repo = await accounts.createRepo({ orgId: org.id, name: "Board" });
  const agent = { via: "app" as const, userId: ada.user.id, appId: clientId, name: "Test agent" };
  assert.deepEqual(await accounts.agentReview(repo.id, agent), []);
  assert.equal((await patch({ clientId, settings: { agentReview: "review" } })).status, 200);
  assert.deepEqual(await accounts.appSettings(ada.user.id, clientId), { agentReview: "review" });
  assert.deepEqual(await accounts.agentReview(repo.id, agent), [{ level: "app", name: "Test agent" }], "its agent's edits wait for review");
  assert.equal((await patch({ clientId: "https://nope.example/app", settings: { agentReview: "review" } })).status, 404);
  const bob = await signedIn("bob@example.com", "Bob");
  assert.equal((await patch({ clientId, settings: { agentReview: null } }, bob.cookie)).status, 404, "someone else's app");

  // Refresh: a new access token that works
  const refreshed = await token({ grant_type: "refresh_token", refresh_token: t.body.refresh_token!, client_id: clientId, resource });
  assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
  assert.equal((await mcp(`Bearer ${refreshed.body.access_token}`)).status, 200);

  // Disconnect: its access tokens stop at once, its refresh token is gone, its review switch stays
  assert.equal((await patch({ clientId }, ada.cookie, "DELETE")).status, 200);
  assert.deepEqual(await accounts.connectedApps(ada.user.id), []);
  const after = await mcp(`Bearer ${refreshed.body.access_token}`);
  assert.equal(after.status, 401);
  assert.match(after.headers.get("www-authenticate") ?? "", /invalid_token/);
  const reused = await token({ grant_type: "refresh_token", refresh_token: refreshed.body.refresh_token!, client_id: clientId, resource });
  assert.equal(reused.status, 400, JSON.stringify(reused.body));
  assert.deepEqual(await accounts.appSettings(ada.user.id, clientId), { agentReview: "review" }, "kept for a reconnect");
  assert.equal((await patch({ clientId }, ada.cookie, "DELETE")).status, 404);
});
