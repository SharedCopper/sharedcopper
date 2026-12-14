// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The server's admin commands, run beside it on the same data dir (its database is safe to share: WAL):
//
//   node server/src/admin.ts --data <dir> user add --email <email> --name <name> [--login <handle>] [--admin]
//       A user (as sign-up makes one: their personal org from the login, email or name), or the one with
//       that email already; --admin makes them a server admin (invites). Prints {"user": <id>, "org": <slug>}.
//       Needs no setup code (the first account's, through the pages: auth.ts SetupCode), and makes it unneeded.
//
//   node server/src/admin.ts --data <dir> org create --slug <slug> --name <name> --owner <email>
//       A shared organization (as the pages' New organization makes one), owned by the user with that email.
//       Prints {"org": <slug>, "id": <id>, "owner": <user id>}.
//
//   node server/src/admin.ts --data <dir> member add --org <slug> --email <email> --role owner|editor|viewer
//       Make the user with that email a member of the org with that role (or change their role there). Prints
//       {"org": <slug>, "user": <id>, "role": <role>}.
//
//   node server/src/admin.ts --data <dir> org alias add|remove|main --org <slug> --alias <slug>
//       The org's other names (accounts-db.ts orgAliases): add one, remove one, or make one the main slug (the
//       main slug becomes an alias). --org may be any of its names. Prints {"org": <main slug>, "aliases": [...]}.
//       (The edge cache isn't purged from here: the org's page and API do that.)
//
//   node server/src/admin.ts --data <dir> invite create [--uses <n>] [--days <d>] [--note <text>]
//       A sign-up invite (SIGNUP=invite) for n sign-ups (1) within d days (14). Prints its /join URL when
//       PUBLIC_URL is set, else its code (open /join/<code> on the server). The code is shown only now.
//
//   node server/src/admin.ts --data <dir> support-key create --owner <admin email> --name <name>
//       A support key (support.ts: /api/support/*, read only, and nothing else) owned by that server admin, for a
//       support tool such as the SharedCopper CRM. Prints {"id": <key id>, "key": <the key>}: the key is shown only
//       now. It stops working if its owner stops being an admin.
//   node server/src/admin.ts --data <dir> support-key list
//       This server's support keys (no keys, just their ids, names, owners, and when made and last used).
//   node server/src/admin.ts --data <dir> support-key revoke --id <key id>
//       Delete that support key.
//
// For a self-hosted server's first account and invites before the pages exist, and for the tests' uploads
// (an upload names the org it goes into).

import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { AccountsDb } from "./accounts-db.ts";
import { Auth, authSecret, roles, SetupCode, type OrgRole } from "./auth.ts";
import { DB_FILE, MetaDb } from "./db.ts";
import { SupportDb } from "./support.ts";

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
    org: { type: "string" },
    role: { type: "string" },
    slug: { type: "string" },
    owner: { type: "string" },
    alias: { type: "string" },
    id: { type: "string" },
  },
});
const usage = [
  "usage: admin.ts --data <dir> user add --email <email> --name <name> [--login <handle>] [--admin]",
  "       admin.ts --data <dir> org create --slug <slug> --name <name> --owner <email>",
  "       admin.ts --data <dir> member add --org <slug> --email <email> --role owner|editor|viewer",
  "       admin.ts --data <dir> org alias add|remove|main --org <slug> --alias <slug>",
  "       admin.ts --data <dir> invite create [--uses <n>] [--days <d>] [--note <text>]",
  "       admin.ts --data <dir> support-key create --owner <admin email> --name <name>",
  "       admin.ts --data <dir> support-key list",
  "       admin.ts --data <dir> support-key revoke --id <key id>",
].join("\n");
const dataDir = values.data ?? process.env.DATA_DIR;
if (!dataDir) throw new Error(`--data <dir> (or DATA_DIR) is required\n${usage}`);
const command = positionals.join(" ");
if (!["user add", "org create", "member add", "org alias add", "org alias remove", "org alias main", "invite create", "support-key create", "support-key list", "support-key revoke"].includes(command)) throw new Error(usage);

mkdirSync(resolve(dataDir), { recursive: true });
const meta = new MetaDb(join(resolve(dataDir), DB_FILE));
try {
  const accounts = new AccountsDb(meta);
  // better-auth on the server's database, as the server itself (no sign-in methods: nothing here signs in)
  const auth = () =>
    new Auth(accounts, { secret: authSecret(resolve(dataDir), process.env.BETTER_AUTH_SECRET), publicUrl: null, github: null, google: null, oidc: [], signup: "invite" });
  if (command === "user add") {
    if (!values.email || !values.name) throw new Error(`--email and --name are required\n${usage}`);
    const ctx = await auth().instance.$context;
    let user =
      (await ctx.internalAdapter.findUserByEmail(values.email))?.user ??
      (await ctx.internalAdapter.createUser({ email: values.email, name: values.name, ...(values.login ? { login: values.login } : {}) }, { method: "admin" }));
    if (values.admin && (user as { role?: string | null }).role !== "admin") user = await ctx.internalAdapter.updateUser(user.id, { role: "admin" });
    const org = await accounts.personalOrg(user.id);
    if (!org) throw new Error(`user ${user.id} (${values.email}) has no personal org`);
    // The server has a user now: its first account's setup code is no longer needed
    new SetupCode(resolve(dataDir)).remove();
    console.log(JSON.stringify({ user: user.id, org: org.slug, admin: (user as { role?: string | null }).role === "admin" }));
  } else if (command === "org create") {
    if (!values.slug || !values.name || !values.owner) throw new Error(`--slug, --name and --owner are required\n${usage}`);
    const owner = await accounts.userByEmail(values.owner);
    if (!owner) throw new Error(`no user with the email ${values.owner} (admin.ts user add first)`);
    const org = await auth().createOrg(owner, { name: values.name, slug: values.slug });
    console.log(JSON.stringify({ org: org.slug, id: org.id, owner }));
  } else if (command === "member add") {
    if (!values.org || !values.email || !values.role) throw new Error(`--org, --email and --role are required
${usage}`);
    if (!(values.role in roles)) throw new Error(`--role must be one of ${Object.keys(roles).join(", ")} (got ${values.role})`);
    const org = await accounts.orgBySlug(values.org);
    if (!org) throw new Error(`no organization ${values.org}`);
    const user = await accounts.userByEmail(values.email);
    if (!user) throw new Error(`no user with the email ${values.email} (admin.ts user add first)`);
    await accounts.setMember(org.id, user, values.role as OrgRole);
    console.log(JSON.stringify({ org: org.slug, user, role: values.role }));
  } else if (command.startsWith("org alias ")) {
    if (!values.org || !values.alias) throw new Error(`--org and --alias are required\n${usage}`);
    const org = await accounts.orgBySlug(values.org);
    if (!org) throw new Error(`no organization ${values.org}`);
    let main = org.slug;
    if (command === "org alias add") await accounts.addOrgAlias(org.id, values.alias);
    else if (command === "org alias remove") {
      if (!(await accounts.removeOrgAlias(org.id, values.alias))) throw new Error(`${values.alias} isn't an alias of ${org.slug}`);
    } else {
      await accounts.makeOrgAliasMain(org.id, values.alias);
      main = values.alias;
    }
    console.log(JSON.stringify({ org: main, aliases: await accounts.orgAliases(org.id) }));
  } else if (command === "support-key create") {
    if (!values.owner || !values.name) throw new Error(`--owner and --name are required\n${usage}`);
    const owner = await accounts.userByEmail(values.owner);
    if (!owner) throw new Error(`no user with the email ${values.owner}`);
    console.log(JSON.stringify(await auth().createSupportKey(owner, values.name)));
  } else if (command === "support-key list") {
    console.log(JSON.stringify(await new SupportDb(accounts, null).keys()));
  } else if (command === "support-key revoke") {
    if (!values.id) throw new Error(`--id is required\n${usage}`);
    if (!(await new SupportDb(accounts, null).revokeKey(values.id))) throw new Error(`no support key ${values.id}`);
    console.log(JSON.stringify({ revoked: values.id }));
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
