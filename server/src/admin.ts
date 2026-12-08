// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The server's admin commands, run beside it on the same data dir (its database is safe to share: WAL):
//
//   node server/src/admin.ts --data <dir> user add --email <email> --name <name> [--login <handle>]
//       A user (as sign-up makes one: their personal org from the login, email or name), or the one with
//       that email already. Prints {"user": <id>, "org": <personal org's slug>}.
//
// For a self-hosted server's first account before sign-in is set up, and for the tests' uploads (an upload
// names the org it goes into).

import { betterAuth } from "better-auth";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { AccountsDb } from "./accounts-db.ts";
import { authOptions, authSecret } from "./auth.ts";
import { DB_FILE, MetaDb } from "./db.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    data: { type: "string" },
    email: { type: "string" },
    name: { type: "string" },
    login: { type: "string" },
  },
});
const usage = "usage: admin.ts --data <dir> user add --email <email> --name <name> [--login <handle>]";
const dataDir = values.data ?? process.env.DATA_DIR;
if (!dataDir) throw new Error(`--data <dir> (or DATA_DIR) is required\n${usage}`);
if (positionals.join(" ") !== "user add") throw new Error(usage);
if (!values.email || !values.name) throw new Error(`--email and --name are required\n${usage}`);

mkdirSync(resolve(dataDir), { recursive: true });
const meta = new MetaDb(join(resolve(dataDir), DB_FILE));
try {
  const accounts = new AccountsDb(meta);
  const auth = betterAuth(
    authOptions(accounts, { secret: authSecret(resolve(dataDir), process.env.BETTER_AUTH_SECRET), publicUrl: null, github: null, google: null }),
  );
  const ctx = await auth.$context;
  const user =
    (await ctx.internalAdapter.findUserByEmail(values.email))?.user ??
    (await ctx.internalAdapter.createUser({ email: values.email, name: values.name, ...(values.login ? { login: values.login } : {}) }, { method: "admin" }));
  const org = await accounts.personalOrg(user.id);
  if (!org) throw new Error(`user ${user.id} (${values.email}) has no personal org`);
  console.log(JSON.stringify({ user: user.id, org: org.slug }));
} finally {
  meta.close();
}
