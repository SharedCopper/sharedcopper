// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A test's sign-in, as accounts-test.ts makes one: a session for a user that exists on a data dir, made by
// better-auth's testUtils in a test-only instance on the same database and secret as the server's (its docs:
// keep testUtils out of the production config; the server has no test route), and a git/API token (an API key).
// test-org.ts runs it (a process of its own, as admin.ts is, beside the server on the same data dir).
//
//   node server/test/session.ts --data <dir> --user <id> [--github-token <t>]
//       Prints {"cookie": "<name>=<value>; ...", "token": "scp_..."}. --github-token: the user has signed in with
//       GitHub too (a linked account holding that access token, as better-auth keeps one after the OAuth flow).

import { betterAuth } from "better-auth";
import { testUtils } from "better-auth/plugins";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { AccountsDb } from "../src/accounts-db.ts";
import { authOptions, authSecret } from "../src/auth.ts";
import { DB_FILE, MetaDb } from "../src/db.ts";

const { values } = parseArgs({ options: { data: { type: "string" }, user: { type: "string" }, "github-token": { type: "string" } } });
if (!values.data || !values.user) throw new Error("usage: session.ts --data <dir> --user <id>");
const dataDir = resolve(values.data);
const meta = new MetaDb(join(dataDir, DB_FILE));
try {
  const options = authOptions(new AccountsDb(meta), {
    secret: authSecret(dataDir, process.env.BETTER_AUTH_SECRET),
    publicUrl: null,
    github: null,
    google: null,
    oidc: [],
    signup: "invite",
  });
  const auth = betterAuth({ ...options, plugins: [...options.plugins, testUtils()] });
  const ctx = (await auth.$context) as unknown as {
    test: { login(o: { userId: string }): Promise<{ headers: Headers }> };
    internalAdapter: { findAccounts(userId: string): Promise<{ providerId: string }[]>; createAccount(a: Record<string, unknown>): Promise<unknown> };
  };
  const github = values["github-token"];
  if (github && !(await ctx.internalAdapter.findAccounts(values.user)).some((a) => a.providerId === "github"))
    await ctx.internalAdapter.createAccount({ userId: values.user, providerId: "github", accountId: `gh-${values.user}`, accessToken: github, scope: "" });
  const { headers } = await ctx.test.login({ userId: values.user });
  const cookie = headers.get("cookie");
  if (!cookie) throw new Error(`no session cookie for user ${values.user}`);
  const { key } = await auth.api.createApiKey({ body: { name: "test", userId: values.user } });
  console.log(JSON.stringify({ cookie, token: key }));
} finally {
  meta.close();
}
