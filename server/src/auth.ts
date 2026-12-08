// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Accounts (plans/accounts-phase2.md step 2): better-auth on the server's own database (db.ts), mounted at
// /api/auth/*. Users sign in with GitHub, Google or a passkey; each user gets a personal organization at
// sign-up (its slug is their /<handle>); organizations have members with a role (owner, editor, viewer).
// Git clients authenticate with an API key as the password (HTTP basic auth, as GitHub's tokens).
//
// The sessions, accounts and organizations are rows in the same database as everything else, so a move of
// the data (to D1, phase 4) keeps everyone signed in. better-auth's queries are asynchronous; the rest of
// the server reaches these rows only through `Auth` below.

import { apiKey } from "@better-auth/api-key";
import { passkey } from "@better-auth/passkey";
import { APIError, betterAuth, type BetterAuthOptions } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import { organization } from "better-auth/plugins";
import { createAccessControl } from "better-auth/plugins/access";
import { defaultStatements, ownerAc } from "better-auth/plugins/organization/access";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import * as schema from "./db/schema.ts";
import type { AccountsDb } from "./accounts-db.ts";
import { slugProblem, toSlug } from "./slugs.ts";

/** What an org role may do: better-auth's own statements (members, invitations, the org) and repos. */
const statements = { ...defaultStatements, repo: ["create", "read", "write", "admin"] } as const;
export const accessControl = createAccessControl(statements);

/** owner: everything; editor: create repos and edit them; viewer: read. */
export const roles = {
  owner: accessControl.newRole({ ...ownerAc.statements, repo: ["create", "read", "write", "admin"] }),
  editor: accessControl.newRole({ repo: ["create", "read", "write"] }),
  viewer: accessControl.newRole({ repo: ["read"] }),
};
export type OrgRole = keyof typeof roles;

/** A sign-in provider's OAuth app. */
export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

export interface AuthSettings {
  /** Signs and encrypts sessions and tokens (BETTER_AUTH_SECRET, or the data dir's generated one). */
  secret: string;
  /** The server's public origin (PUBLIC_URL): OAuth callbacks and passkeys need it; null: neither is on. */
  publicUrl: string | null;
  github: OAuthClient | null;
  google: OAuthClient | null;
}

/** Which sign-in methods @a s turns on, and why the others are off (main.ts logs both). */
export function signInMethods(s: AuthSettings) {
  const on: string[] = [];
  const off: string[] = [];
  const needUrl = "PUBLIC_URL is not set";
  if (!s.publicUrl) off.push(`GitHub, Google and passkeys (${needUrl})`);
  else {
    (s.github ? on : off).push(s.github ? "GitHub" : "GitHub (GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET are not set)");
    (s.google ? on : off).push(s.google ? "Google" : "Google (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not set)");
    on.push("passkeys");
  }
  return { on, off };
}

/** better-auth's options for this server: main.ts's instance and the tests' (with testUtils); without @a db,
 *  the schema generator's (scripts/auth-schema.ts). */
export function authOptions(db: AccountsDb | null, s: AuthSettings) {
  const social: NonNullable<BetterAuthOptions["socialProviders"]> = {};
  if (s.publicUrl && s.github)
    social.github = {
      ...s.github,
      // The GitHub login seeds the personal org's slug
      mapProfileToUser: (p) => ({ login: p.login }),
    };
  if (s.publicUrl && s.google) social.google = { ...s.google, prompt: "select_account" };

  return {
    appName: "SharedCopper",
    secret: s.secret,
    baseURL: s.publicUrl ?? undefined,
    trustedOrigins: s.publicUrl ? [s.publicUrl] : [],
    database: db ? drizzleAdapter(db.drizzle, { provider: "sqlite", schema }) : undefined,
    telemetry: { enabled: false },
    socialProviders: social,
    account: { accountLinking: { enabled: true, trustedProviders: ["github", "google"] } },
    user: {
      additionalFields: {
        /** The sign-in provider's handle at sign-up (a GitHub login), the personal org's first slug. */
        login: { type: "string", required: false, input: false },
      },
    },
    databaseHooks: {
      user: {
        create: {
          // Every user owns a personal org: /<its slug> is their handle
          after: async (user) => {
            if (!db) throw new Error("no database");
            await personalOrg(db, user as { id: string; name: string; email: string; login?: string | null });
          },
        },
      },
    },
    plugins: [
      organization({
        ac: accessControl,
        roles,
        creatorRole: "owner",
        allowUserToCreateOrganization: true,
        schema: {
          organization: {
            additionalFields: {
              /** The user whose personal org this is (null: a shared org). */
              personalOf: { type: "string", required: false, input: false },
            },
          },
        },
        organizationHooks: {
          beforeCreateOrganization: async ({ organization: o }) => {
            const p = o.slug === undefined ? "a slug is required" : slugProblem(o.slug);
            if (p) throw new APIError("BAD_REQUEST", { message: `organization slug: ${p}` });
          },
          beforeUpdateOrganization: async ({ organization: o }) => {
            const p = o.slug === undefined ? null : slugProblem(o.slug);
            if (p) throw new APIError("BAD_REQUEST", { message: `organization slug: ${p}` });
          },
        },
      }),
      passkey({ rpName: "SharedCopper", rpID: s.publicUrl ? new URL(s.publicUrl).hostname : undefined }),
      // Tokens for git over HTTPS (and later the API): owned by a user, sent as basic auth's password
      apiKey({ defaultPrefix: "scp_", requireName: true, enableMetadata: false }),
    ],
  } satisfies BetterAuthOptions;
}

/** Create @a user's personal org: its slug from their GitHub login, email or name, made unique with a number. */
export async function personalOrg(db: AccountsDb, user: { id: string; name: string; email: string; login?: string | null }) {
  const seeds = [user.login ?? "", user.email.split("@")[0], user.name].map(toSlug).filter((x) => x && !slugProblem(x));
  const base = seeds[0] ?? "user";
  let slug = base;
  for (let n = 2; (await db.orgSlugTaken(slug)) || slugProblem(slug); n++) slug = `${base.slice(0, 39 - String(n).length - 1)}-${n}`;
  await db.createPersonalOrg({ userId: user.id, name: user.name || slug, slug });
}

/** The secret: @a fromEnv (BETTER_AUTH_SECRET) if set, else the one in @a dataDir/auth-secret, made there
 *  the first time (as self-hosted apps generate theirs; the hosted service sets it from its secrets). */
export function authSecret(dataDir: string, fromEnv: string | undefined): string {
  if (fromEnv) {
    if (fromEnv.length < 32) throw new Error("BETTER_AUTH_SECRET must be at least 32 characters (`openssl rand -base64 32`)");
    return fromEnv;
  }
  const file = join(dataDir, "auth-secret");
  if (!existsSync(file)) {
    writeFileSync(file, randomBytes(32).toString("base64url") + "\n", { mode: 0o600, flag: "wx" });
    console.log(`accounts: generated a secret in ${file} (BETTER_AUTH_SECRET overrides it; keep it with the data)`);
  }
  const secret = readFileSync(file, "utf8").trim();
  if (secret.length < 32) throw new Error(`${file} must hold at least 32 characters`);
  return secret;
}

export function createAuth(db: AccountsDb, s: AuthSettings) {
  return betterAuth(authOptions(db, s));
}

/** The server's accounts: better-auth's handler and the session behind a request. */
export class Auth {
  readonly instance: ReturnType<typeof createAuth>;
  readonly handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;

  constructor(db: AccountsDb, s: AuthSettings) {
    this.instance = createAuth(db, s);
    this.handler = toNodeHandler(this.instance);
  }

  /** The signed-in user and session of @a req (its cookie), or null. */
  async session(req: IncomingMessage) {
    return this.instance.api.getSession({ headers: fromNodeHeaders(req.headers) });
  }
}
