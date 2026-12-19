// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The server's terms (server/src/terms.ts, plans/terms-of-service.md), on a fresh database, without the core:
//
//  - the documents: front matter (title, effective date) required and checked; headings get GitHub's anchors; the
//    hosted service's own documents (docs/legal/) load, and every link between them lands on a heading
//  - the gate: a signed-in user who hasn't accepted gets a 403 terms_required (an API call, git) or is sent to
//    /terms?next=<path> (a page load); signed-out requests, and the terms, sign-in and shared files, pass
//  - accepting: GET /api/legal says whether they have; POST /api/legal/accept takes the dates they read (an old pair is
//    a 409), from a session only, and records it once with the client's IP and User-Agent; new effective dates ask
//    again
//  - signing: a user with a passkey signs their acceptance (POST /api/legal/challenge, then the authenticator's
//    response): the row keeps the statement and the response, which the passkey's public key verifies; a bad or
//    replayed one is refused; without a passkey, accepting unsigned
//
//   node --test server/test/terms-test.ts

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import type { Legal } from "../../app/src/account-types.ts";
import type { Viewer } from "../src/access.ts";
import { AccountsDb } from "../src/accounts-db.ts";
import { DB_FILE, MetaDb } from "../src/db.ts";
import * as t from "../src/db/schema.ts";
import { loadLegal, openWithoutTerms, renderLegalDoc, Terms, TERMS_REQUIRED } from "../src/terms.ts";
import { Authenticator, b64u, sha256 } from "./webauthn.ts";

const LEGAL = fileURLToPath(new URL("../../docs/legal", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "sc-terms-"));
const meta = new MetaDb(join(dir, DB_FILE));
const accounts = new AccountsDb(meta);

const doc = (title: string, effective: string, body = "## Section\n\nText.\n") => `---\ntitle: ${title}\neffective: ${effective}\n---\n\n${body}`;

/** Who a request is, as main.ts viewerOf: here its x-user header (a session's, or a token's with x-via: token). */
async function viewer(req: IncomingMessage): Promise<Viewer | null> {
  const id = req.headers["x-user"];
  if (typeof id !== "string") return null;
  return { userId: id, name: id, admin: false, via: req.headers["x-via"] === "token" ? "token" : "session" };
}

let terms: Terms;
const http = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const parts = url.pathname.split("/").filter(Boolean);
  void (async () => {
    if (await terms.gate(req, res, parts, url)) return;
    if (await terms.route(req, res, parts)) return;
    res.writeHead(200).end("routed");
  })().catch((e) => {
    res.writeHead((e as { status?: number }).status ?? 500, { "content-type": "application/json" }).end(JSON.stringify({ error: (e as Error).message }));
  });
});
let base = "";

/** A request as user @a user (signed in: a session cookie; @a token: an API key) or signed out. */
function call(path: string, o: { user?: string; token?: boolean; method?: string; body?: unknown; page?: boolean; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { accept: o.page ? "text/html,application/xhtml+xml" : "application/json", ...o.headers };
  if (o.user) {
    headers["x-user"] = o.user;
    if (o.token) {
      headers["x-via"] = "token";
      headers.authorization = "Bearer scp_test";
    } else headers.cookie = "better-auth.session_token=test";
  }
  if (o.body !== undefined) headers["content-type"] = "application/json";
  return fetch(`${base}${path}`, { method: o.method ?? (o.body === undefined ? "GET" : "POST"), headers, body: o.body === undefined ? undefined : JSON.stringify(o.body), redirect: "manual" });
}

async function user(login: string) {
  const now = new Date();
  meta.drizzle.insert(t.user).values({ id: login, name: login, email: `${login}@example.com`, emailVerified: false, createdAt: now, updatedAt: now }).run();
  return accounts.createPersonalOrg({ userId: login, name: login, slug: login });
}

before(async () => {
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
  terms = new Terms({ db: meta, accounts, viewer, publicUrl: "https://app.example.com" }, { terms: renderLegalDoc(doc("Terms", "2026-12-11"), "terms.md"), privacy: renderLegalDoc(doc("Privacy", "2026-12-10"), "privacy.md") });
  await user("ada");
  await user("bob");
});
after(() => new Promise<void>((r) => http.close(() => r())));

test("a document needs its front matter, and its headings get GitHub's anchors", () => {
  const d = renderLegalDoc(doc("Terms of Service", "2026-12-11", "## We don't share your content\n\n## Fees and limits\n\n## Fees and limits\n"), "t.md");
  assert.equal(d.title, "Terms of Service");
  assert.equal(d.effective, "2026-12-11");
  assert.match(d.html, /<h2 id="we-dont-share-your-content">We don&#39;t share your content<\/h2>/);
  assert.match(d.html, /<h2 id="fees-and-limits-1">/);
  // (Windows line endings read the same)
  assert.equal(renderLegalDoc(doc("T", "2026-01-02").replace(/\n/g, "\r\n"), "t.md").effective, "2026-01-02");
  assert.throws(() => renderLegalDoc("# Terms\n", "t.md"), /front matter/);
  assert.throws(() => renderLegalDoc(doc("T", "December 11"), "t.md"), /effective: YYYY-MM-DD/);
  assert.throws(() => renderLegalDoc(doc("T", "2026-13-45"), "t.md"), /effective: YYYY-MM-DD/);
  assert.throws(() => renderLegalDoc("---\neffective: 2026-12-11\n---\n", "t.md"), /needs a title/);
  assert.throws(() => loadLegal(dir), /terms\.md is missing/);
});

test("the hosted service's documents load, and their links between them land on headings", () => {
  const docs = loadLegal(LEGAL);
  assert.equal(docs.terms.title, "Terms of Service");
  assert.equal(docs.privacy.title, "Privacy Policy");
  const pages = { terms: docs.terms.html, privacy: docs.privacy.html };
  let checked = 0;
  for (const [name, html] of Object.entries(pages))
    // (/terms#<anchor>, /privacy#<anchor>, or #<anchor> on the same page)
    for (const [, other, frag] of html.matchAll(/href="(?:\/(terms|privacy))?#([^"]+)"/g)) {
      const page = (other ?? name) as keyof typeof pages;
      assert.match(pages[page], new RegExp(`id="${frag}"`), `${name}: /${page}#${frag} has no heading`);
      checked++;
    }
  assert.ok(checked >= 3, `only ${checked} links to sections`);
  // (The Assistant panel links to the section on credits, where the terms have one)
  assert.equal(new Terms({ db: meta, accounts, viewer, publicUrl: null }, docs).creditTerms, "/terms#ai-credits");
  assert.equal(terms.creditTerms, null);
});

test("what a user who hasn't accepted may still reach", () => {
  for (const open of [["terms"], ["privacy"], ["docs", "git"], ["login"], ["assets", "x.js"], ["favicon.ico"], ["api", "auth", "sign-out"], ["api", "me"], ["api", "legal"], ["api", "legal", "accept"], ["health"]])
    assert.ok(openWithoutTerms(open), open.join("/"));
  for (const closed of [[], ["ada"], ["ada", "board"], ["ada", "board.git", "info", "refs"], ["api", "me", "tokens"], ["api", "orgs"], ["api", "mcp"], ["settings"]])
    assert.ok(!openWithoutTerms(closed), closed.join("/"));
});

test("the gate: refused until accepted; signed out and open paths pass", async () => {
  // Signed out: as before
  assert.equal(await (await call("/api/projects")).text(), "routed");
  // An API call, and git with a token: a 403 that says where to accept
  for (const r of [await call("/api/projects", { user: "ada" }), await call("/ada/board.git/info/refs?service=git-upload-pack", { user: "ada", token: true })]) {
    assert.equal(r.status, 403);
    const b = (await r.json()) as { error: string; code: string; url: string };
    assert.equal(b.code, TERMS_REQUIRED);
    assert.equal(b.url, "https://app.example.com/terms");
    assert.match(b.error, /accept the Terms of Service and Privacy Policy first: https:\/\/app\.example\.com\/terms/);
  }
  // A page load: to the terms, then back
  const page = await call("/ada/board?x=1", { user: "ada", page: true });
  assert.equal(page.status, 303);
  assert.equal(page.headers.get("location"), `/terms?next=${encodeURIComponent("/ada/board?x=1")}`);
  // The terms, sign-in and who they are stay open
  for (const path of ["/terms", "/api/me", "/api/auth/get-session"]) assert.equal(await (await call(path, { user: "ada", page: path === "/terms" })).text(), "routed", path);
});

test("accepting: the dates read, from a session, once", async () => {
  const legal = (await (await call("/api/legal", { user: "ada" })).json()) as Legal;
  assert.equal(legal.terms.title, "Terms");
  assert.equal(legal.accepted, false);
  assert.equal(((await (await call("/api/legal")).json()) as Legal).accepted, null);

  const dates = { terms: "2026-12-11", privacy: "2026-12-10" };
  assert.equal((await call("/api/legal/accept", { body: dates })).status, 401);
  assert.equal((await call("/api/legal/accept", { user: "ada", token: true, body: dates })).status, 403);
  // A page loaded before the documents changed accepts nothing
  assert.equal((await call("/api/legal/accept", { user: "ada", body: { ...dates, terms: "2026-01-01" } })).status, 409);
  assert.equal((await call("/api/legal/accept", { user: "ada", body: { ...dates, other: 1 } })).status, 400);
  // (The AI training setting isn't the user's to choose here: a server admin's, accounts-test)
  assert.equal((await call("/api/legal/accept", { user: "ada", body: { ...dates, aiTraining: false } })).status, 400);
  assert.equal(await terms.accepted("ada"), false);

  assert.equal((await call("/api/legal/accept", { user: "ada", body: dates })).status, 204);
  assert.equal((await call("/api/legal/accept", { user: "ada", body: dates })).status, 204);
  assert.equal(await terms.accepted("ada"), true);
  const rows = meta.drizzle.select().from(t.termsAcceptances).all();
  assert.deepEqual(rows.map((r) => [r.userId, r.terms, r.privacy]), [["ada", "2026-12-11", "2026-12-10"]]);
  // Bob's still asked
  assert.equal((await call("/api/projects", { user: "bob" })).status, 403);

  // Accepted: through the gate, and /api/legal says so
  assert.equal(await (await call("/api/projects", { user: "ada" })).text(), "routed");
  assert.equal(((await (await call("/api/legal", { user: "ada" })).json()) as Legal).accepted, true);

  // A new effective date (here the privacy policy's) asks everyone again; the old acceptance stays on record
  terms = new Terms({ db: meta, accounts, viewer, publicUrl: null }, { terms: terms.terms, privacy: renderLegalDoc(doc("Privacy", "2027-01-15"), "privacy.md") });
  const again = await call("/api/projects", { user: "ada" });
  assert.equal(again.status, 403);
  assert.equal(((await again.json()) as { url: string }).url, "/terms");
  assert.equal((await call("/api/legal/accept", { user: "ada", body: { terms: "2026-12-11", privacy: "2027-01-15" } })).status, 204);
  assert.equal(meta.drizzle.select().from(t.termsAcceptances).all().length, 2);
});

test("signing: a passkey signs the acceptance; a bad or replayed signature is refused; no passkey, unsigned", async () => {
  const site = "https://app.example.com";
  terms = new Terms({ db: meta, accounts, viewer, publicUrl: site }, { terms: terms.terms, privacy: terms.privacy });
  const dates = { terms: terms.terms.effective, privacy: terms.privacy.effective };
  await user("cy");
  await user("dee");
  const key = new Authenticator(site);
  meta.drizzle
    .insert(t.passkey)
    .values({ id: "pk-cy", name: "Cy's", publicKey: key.coseKey().toString("base64"), userId: "cy", credentialID: b64u(key.credentialId), counter: 0, deviceType: "singleDevice", backedUp: false, transports: "internal", createdAt: new Date() })
    .run();
  const legalOf = async (u: string) => (await (await call("/api/legal", { user: u })).json()) as Legal;
  assert.equal((await legalOf("cy")).passkey, true);
  assert.equal((await legalOf("dee")).passkey, false);
  assert.equal(((await (await call("/api/legal")).json()) as Legal).passkey, null);

  // No passkey: no challenge, and accepting unsigned keeps where it came from
  assert.equal((await call("/api/legal/challenge", { user: "dee", body: dates })).status, 400);
  const from = { "x-forwarded-for": "203.0.113.9, 10.0.0.1", "user-agent": "TestBrowser/1.0" };
  assert.equal((await call("/api/legal/accept", { user: "dee", body: dates, headers: from })).status, 204);
  const row = (u: string) => meta.drizzle.select().from(t.termsAcceptances).all().find((r) => r.userId === u && r.terms === dates.terms && r.privacy === dates.privacy);
  assert.deepEqual(
    (({ ip, userAgent, passkey, statement, assertion }) => ({ ip, userAgent, passkey, statement, assertion }))(row("dee")!),
    { ip: "203.0.113.9", userAgent: "TestBrowser/1.0", passkey: null, statement: null, assertion: null },
  );

  // The challenge: old dates or a token get none
  assert.equal((await call("/api/legal/challenge", { user: "cy", body: { ...dates, terms: "2026-01-01" } })).status, 409);
  assert.equal((await call("/api/legal/challenge", { user: "cy", token: true, body: dates })).status, 403);
  const r = await call("/api/legal/challenge", { user: "cy", body: dates });
  assert.equal(r.status, 200, await r.clone().text());
  const { options } = (await r.json()) as { options: { challenge: string; rpId: string; allowCredentials: { id: string }[]; userVerification: string } };
  assert.equal(options.rpId, "app.example.com");
  assert.deepEqual(options.allowCredentials.map((c) => c.id), [b64u(key.credentialId)]);
  assert.equal(options.userVerification, "required");

  // A signature that doesn't verify, or another authenticator's, accepts nothing
  const good = key.get(options, "app.example.com");
  const forged = { ...good, response: { ...good.response, signature: b64u(Buffer.alloc(70, 1)) } };
  assert.equal((await call("/api/legal/accept", { user: "cy", body: { ...dates, passkey: forged } })).status, 400);
  const other = new Authenticator(site).get(options, "app.example.com");
  assert.equal((await call("/api/legal/accept", { user: "cy", body: { ...dates, passkey: other } })).status, 400);
  assert.equal((await call("/api/legal/accept", { user: "cy", body: { ...dates, passkey: "yes" } })).status, 400);
  assert.equal(await terms.accepted("cy"), false);

  // Signed: the row's statement is what the challenge hashed, and its response is the passkey's
  const ok = await call("/api/legal/accept", { user: "cy", body: { ...dates, passkey: good }, headers: from });
  assert.equal(ok.status, 204, await ok.clone().text());
  assert.equal(await terms.accepted("cy"), true);
  const signed = row("cy")!;
  assert.equal(signed.passkey, b64u(key.credentialId));
  assert.equal(signed.ip, "203.0.113.9");
  assert.equal(b64u(sha256(signed.statement!)), options.challenge);
  const statement = JSON.parse(signed.statement!) as { accept: typeof dates; user: string };
  assert.deepEqual([statement.accept, statement.user], [dates, "cy"]);
  assert.deepEqual(JSON.parse(signed.assertion!), good);
  assert.equal(meta.drizzle.select().from(t.passkey).all().find((p) => p.id === "pk-cy")?.counter, 1);
  // The challenge is used up: the same response again is refused
  assert.equal((await call("/api/legal/accept", { user: "cy", body: { ...dates, passkey: good } })).status, 400);
});
