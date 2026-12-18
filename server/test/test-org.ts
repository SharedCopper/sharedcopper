// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The tests' accounts, organization and repos (accounts phase 2: every route checks access, access.ts). A test
// signs in as the server's real users would be: users made by the server's admin command (src/admin.ts), each
// with a session cookie and a token made by session.ts (better-auth's testUtils beside the server, on its data
// dir and secret: the server has no test route and no no-auth mode).
//
//  - withTestAccount(args): a server's arguments (`--data <dir> --port <n>`), with `--public-repos deny`,
//    `--quotas off` and `--ai off` added unless they say otherwise (all are required with a data dir), after making the user "Test" (test@example.com), owner of its
//    personal org "test" (TEST_ORG), signed in. From then on this process's fetch() to that port carries Test's
//    session cookie unless the request sends its own cookie or Authorization (a signed-out request: send
//    `cookie: ""`).
//  - testSession(name?): Test's sign-in ({userId, cookie, token}), or another user's, made on first use as an
//    editor of "test": `name` is the account's name (so the peer name pages show).
//  - signedIn(contextOptions?, name?): Playwright newContext() options with that sign-in's cookies.
//  - testAccount(dataDir, o): a user and its sign-in on a data dir, for tests that run the server themselves.
//  - testRepo(db): a repo in "test", straight in the database, for store-level tests (ProjectStore and
//    BoardStore's create take a repo id).

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { AccountsDb } from "../src/accounts-db.ts";
import type { OrgRole } from "../src/auth.ts";
import type { MetaDb } from "../src/db.ts";
import * as t from "../src/db/schema.ts";

export const TEST_ORG = "test";
const ADMIN = fileURLToPath(new URL("../src/admin.ts", import.meta.url));
const SESSION = fileURLToPath(new URL("./session.ts", import.meta.url));

export interface TestAccount {
  userId: string;
  name: string;
  email: string;
  /** Its personal org's slug. */
  org: string;
  /** The session cookie, as a Cookie header ("<name>=<value>[; ...]"). */
  cookie: string;
  /** An API key (scp_...): git's password, or Authorization: Bearer. */
  token: string;
}

function run(script: string, args: string[]): Record<string, unknown> {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${script.replace(/^.*[\\/]/, "")} ${args.join(" ")} failed (${r.status}): ${r.stderr}`);
  return JSON.parse(r.stdout.trim().split("\n").pop()!) as Record<string, unknown>;
}

/** User @a o.login (made the first time; again is the same user) on @a dataDir, signed in; with @a o.role in org
 *  @a o.in (default "test"), and a server admin with @a o.admin. Run it before or while the server runs there. */
export function testAccount(dataDir: string, o: { login: string; name: string; role?: OrgRole; in?: string; admin?: boolean; githubToken?: string }): TestAccount {
  const email = `${o.login}@example.com`;
  const made = run(ADMIN, ["--data", dataDir, "user", "add", "--email", email, "--name", o.name, "--login", o.login, ...(o.admin ? ["--admin"] : [])]);
  if (o.role) run(ADMIN, ["--data", dataDir, "member", "add", "--org", o.in ?? TEST_ORG, "--email", email, "--role", o.role]);
  const s = run(SESSION, ["--data", dataDir, "--user", String(made.user), ...(o.githubToken ? ["--github-token", o.githubToken] : [])]);
  return { userId: String(made.user), name: o.name, email, org: String(made.org), cookie: String(s.cookie), token: String(s.token) };
}

// ---- One server per test process (withTestAccount)
let current: { dataDir: string; port: string; accounts: Map<string, TestAccount> } | null = null;

const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** A server's arguments @a args with `--public-repos deny`, `--quotas off` and `--ai off` (unless they set them), after Test signs
 *  in on the data dir they name. */
export function withTestAccount<T extends string[]>(args: T): T {
  const arg = (k: string) => {
    const i = args.indexOf(k);
    if (i < 0 || !args[i + 1]) throw new Error(`withTestAccount: the arguments have no ${k}`);
    return args[i + 1];
  };
  const dataDir = arg("--data");
  const port = arg("--port");
  const test = testAccount(dataDir, { login: TEST_ORG, name: "Test" });
  if (test.org !== TEST_ORG) throw new Error(`the test user's org is ${test.org}, not ${TEST_ORG} (a data dir used by something else?)`);
  current = { dataDir, port, accounts: new Map([["Test", test]]) };
  installFetch(port, test);
  return [...args, ...(args.includes("--public-repos") ? [] : ["--public-repos", "deny"]), ...(args.includes("--quotas") ? [] : ["--quotas", "off"]), ...(args.includes("--ai") ? [] : ["--ai", "off"])] as unknown as T;
}

/** Test's sign-in (withTestAccount), or the account named @a name: an editor of "test", made on first use. */
export function testSession(name = "Test"): TestAccount {
  if (!current) throw new Error("testSession: call withTestAccount first");
  let a = current.accounts.get(name);
  if (!a) {
    const login = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    if (!login || login === TEST_ORG) throw new Error(`testSession: no account can be named ${JSON.stringify(name)}`);
    a = testAccount(current.dataDir, { login, name, role: "editor" });
    current.accounts.set(name, a);
  }
  return a;
}

/** Playwright newContext() options @a options, signed in as @a name (testSession). */
export function signedIn<T extends object>(options?: T, name?: string): T & { storageState: { cookies: object[]; origins: [] } } {
  const { cookie } = testSession(name);
  const cookies = cookie.split(/;\s*/).flatMap((c) => {
    const eq = c.indexOf("=");
    return ["127.0.0.1", "localhost"].map((domain) => ({ name: c.slice(0, eq), value: c.slice(eq + 1), domain, path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }));
  });
  return { ...(options ?? ({} as T)), storageState: { cookies, origins: [] } };
}

/** This process's fetch() to the test server (@a port on a loopback name) as @a who, unless it says otherwise. */
function installFetch(port: string, who: TestAccount) {
  const original = (globalThis as { __unsignedFetch?: typeof fetch }).__unsignedFetch ?? globalThis.fetch;
  (globalThis as { __unsignedFetch?: typeof fetch }).__unsignedFetch = original;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!loopback.has(url.hostname) || url.port !== port || input instanceof Request) return original(input, init);
    const headers = new Headers(init?.headers);
    if (headers.has("cookie") || headers.has("authorization")) {
      // (An empty cookie: signed out on purpose)
      if (headers.get("cookie") === "") headers.delete("cookie");
      return original(input, { ...init, headers });
    }
    headers.set("cookie", who.cookie);
    return original(input, { ...init, headers });
  }) as typeof fetch;
}

/** A repo named @a name in the org "test" (made with its user the first time), in @a db directly. */
export async function testRepo(db: MetaDb, name = "test-repo"): Promise<string> {
  const accounts = new AccountsDb(db);
  let org = await accounts.orgBySlug(TEST_ORG);
  if (!org) {
    const userId = `test-user-${Date.now()}`;
    const now = new Date();
    db.drizzle.insert(t.user).values({ id: userId, name: "Test", email: `${userId}@example.com`, emailVerified: false, createdAt: now, updatedAt: now }).run();
    await accounts.createPersonalOrg({ userId, name: "Test", slug: TEST_ORG });
    org = (await accounts.orgBySlug(TEST_ORG))!;
  }
  return (await accounts.createRepo({ orgId: org.id, name })).id;
}
