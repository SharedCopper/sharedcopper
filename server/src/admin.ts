// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The server's admin commands, run beside it on the same data dir (its database is safe to share: WAL):
//
//   node server/src/admin.ts --data <dir> user add --email <email> --name <name> [--login <handle>] [--admin]
//       A user (as sign-up makes one: their personal org from the login, email or name), or the one with
//       that email already; --admin makes them a server admin (invites). Prints {"user": <id>, "org": <slug>}.
//
//   node server/src/admin.ts --data <dir> invite create [--uses <n>] [--days <d>] [--note <text>]
//       A sign-up invite (SIGNUP=invite) for n sign-ups (1) within d days (14). Prints its /join URL when
//       PUBLIC_URL is set, else its code (open /join/<code> on the server). The code is shown only now.
//
// For a self-hosted server's first account and invites before the pages exist, and for the tests' uploads
// (an upload names the org it goes into).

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
    admin: { type: "boolean", default: false },
    uses: { type: "string" },
    days: { type: "string" },
    note: { type: "string" },
  },
});
const usage = [
  "usage: admin.ts --data <dir> user add --email <email> --name <name> [--login <handle>] [--admin]",
  "       admin.ts --data <dir> invite create [--uses <n>] [--days <d>] [--note <text>]",
].join("\n");
const dataDir = values.data ?? process.env.DATA_DIR;
if (!dataDir) throw new Error(`--data <dir> (or DATA_DIR) is required\n${usage}`);
const command = positionals.join(" ");
if (command !== "user add" && command !== "invite create") throw new Error(usage);

mkdirSync(resolve(dataDir), { recursive: true });
const meta = new MetaDb(join(resolve(dataDir), DB_FILE));
try {
  const accounts = new AccountsDb(meta);
  if (command === "user add") {
    if (!values.email || !values.name) throw new Error(`--email and --name are required\n${usage}`);
    const auth = betterAuth(
      authOptions(accounts, {
        secret: authSecret(resolve(dataDir), process.env.BETTER_AUTH_SECRET),
        publicUrl: null,
        github: null,
        google: null,
        oidc: [],
        signup: "invite",
      }),
    );
    const ctx = await auth.$context;
    let user =
      (await ctx.internalAdapter.findUserByEmail(values.email))?.user ??
      (await ctx.internalAdapter.createUser({ email: values.email, name: values.name, ...(values.login ? { login: values.login } : {}) }, { method: "admin" }));
    if (values.admin && (user as { role?: string | null }).role !== "admin") user = await ctx.internalAdapter.updateUser(user.id, { role: "admin" });
    const org = await accounts.personalOrg(user.id);
    if (!org) throw new Error(`user ${user.id} (${values.email}) has no personal org`);
    console.log(JSON.stringify({ user: user.id, org: org.slug, admin: (user as { role?: string | null }).role === "admin" }));
  } else {
    const uses = values.uses === undefined ? 1 : Number(values.uses);
    const days = values.days === undefined ? 14 : Number(values.days);
    const { invite, code } = await accounts.createInvite({ createdBy: null, uses, days, note: values.note ?? null });
    const publicUrl = process.env.PUBLIC_URL?.replace(/\/+$/, "");
    console.log(JSON.stringify({ invite: invite.id, code, url: publicUrl ? `${publicUrl}/join/${code}` : null, expires: new Date(invite.expiresAt).toISOString(), uses }));
  }
} finally {
  meta.close();
}
