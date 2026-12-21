// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Accounts (plans/accounts-phase2.md steps 2 and 2b): better-auth on the server's own database (db.ts), mounted
// at /api/auth/*. No passwords, ever: users sign in with a passkey, GitHub, Google, or an OIDC provider the
// server is configured with (OIDC_PROVIDERS). Each user gets a personal organization at sign-up (its slug is
// their /<handle>); organizations have members with a role (owner, editor, viewer). Server admins (better-auth's
// admin plugin) make sign-up invites. Git clients authenticate with an API key as the password (HTTP basic auth,
// as GitHub's tokens).
//
// Sign-up (SIGNUP): `invite` (the default) lets a new account be made through an HTTP endpoint (an OAuth/OIDC
// callback, a passkey sign-up) only from a browser holding an invite's cookie (GET /join/<code>, main.ts), and
// uses one of the invite's sign-ups; `open` lets anyone. The first account on a server with none needs no
// invite but the server's one-time setup code (SetupCode: printed in its log at start, opened as /setup/<code>,
// kept in a cookie as an invite is), and is its admin. Accounts made on the server itself (admin.ts, tests) aren't
// gated.
//
// The sessions, accounts and organizations are rows in the same database as everything else, so a move of
// the data (to D1, phase 4) keeps everyone signed in. better-auth's queries are asynchronous; the rest of
// the server reaches these rows only through `Auth` below and AccountsDb.

import { apiKey } from "@better-auth/api-key";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp, requireMcpAuth } from "@better-auth/mcp";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { passkey } from "@better-auth/passkey";
import { APIError, betterAuth, generateId, type BetterAuthOptions } from "better-auth";
import { createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import { admin, genericOAuth, jwt, organization } from "better-auth/plugins";
import { createAccessControl } from "better-auth/plugins/access";
import { defaultStatements, ownerAc } from "better-auth/plugins/organization/access";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import * as schema from "./db/schema.ts";
import type { AccessScope, Viewer } from "./access.ts";
import type { AccountsDb } from "./accounts-db.ts";
import { bad } from "./http.ts";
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

/** better-auth's password endpoints (its own and the admin plugin's): never served, so they answer 404. */
export const PASSWORD_PATHS = [
  "/sign-up/email",
  "/sign-in/email",
  "/change-password",
  "/verify-password",
  "/request-password-reset",
  "/reset-password",
  "/reset-password/:token",
  "/admin/set-user-password",
];

/** The error a sign-up without a usable invite gets (a callback's redirect: /login?error=<it>, which the sign-in
 *  page explains; a request's 403 code). */
export const INVITE_REQUIRED = "invite_required";

/** The error removing a user's last passkey or linked account gets: they'd have no way to sign in. */
export const LAST_SIGN_IN_METHOD = "last_sign_in_method";

/** The cookie /join/<code> sets: the invite a sign-up from this browser uses. */
export const INVITE_COOKIE = "sc_invite";

/** The error the first sign-up without the server's setup code gets (as INVITE_REQUIRED). */
export const SETUP_REQUIRED = "setup_required";

/** The cookie /setup/<code> sets: the setup code the first sign-up from this browser uses. */
export const SETUP_COOKIE = "sc_setup";

/**
 * The one-time code a server with no users needs for its first account (a stranger who finds a fresh server first
 * doesn't become its admin): made at start while there are no users, kept in the data dir (`setup-code`) so a
 * restart doesn't change it, deleted once the first account exists. admin.ts `user add` needs none.
 */
export class SetupCode {
  readonly file: string;

  constructor(dataDir: string) {
    this.file = join(dataDir, "setup-code");
  }

  /** The code, made now if there is none. */
  ensure(): string {
    if (!existsSync(this.file)) writeFileSync(this.file, randomBytes(18).toString("base64url") + "\n", { mode: 0o600, flag: "wx" });
    const code = this.current();
    if (!code) throw new Error(`${this.file} is empty: delete it and restart the server`);
    return code;
  }

  /** The code, or null when there is none (used, or never needed). */
  current(): string | null {
    if (!existsSync(this.file)) return null;
    return readFileSync(this.file, "utf8").trim() || null;
  }

  /** Is @a code the setup code (compared in constant time)? */
  matches(code: string | null | undefined): boolean {
    const want = this.current();
    if (!want || !code) return false;
    const h = (x: string) => createHash("sha256").update(x).digest();
    return timingSafeEqual(h(code), h(want));
  }

  /** Used (or no longer needed: the server has users). */
  remove() {
    rmSync(this.file, { force: true });
  }
}

/** The email domain of accounts made with a passkey alone: reserved (RFC 2606), never deliverable, so such an
 *  account can't be confused with, or linked to, anyone's real address. */
export const PASSKEY_EMAIL_DOMAIN = "passkey.invalid";

/** A support key's permissions (support.ts): it reads /api/support/* for a support tool (the SharedCopper CRM) and
 *  is refused everywhere else, so it can't act as its owner. Made by admin.ts `support-key create`. */
export const SUPPORT_PERMISSIONS = { support: ["read"] };

/** A passkey account no passkey was stored for (its sign-up failed after making it) is removed after this long. */
const PASSKEY_ORPHAN_MS = 10 * 60_000;

/** A sign-in provider's OAuth app. */
export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

/** An OIDC provider from OIDC_PROVIDERS. */
export interface OidcProvider extends OAuthClient {
  /** better-auth's provider id: sign-in is POST /api/auth/sign-in/social {provider: <id>}, the callback
   *  /api/auth/callback/<id> (better-auth 1.7 adds generic OAuth providers to the social ones). */
  id: string;
  /** Shown on the sign-in button. */
  name: string;
  /** The provider's /.well-known/openid-configuration. */
  discoveryUrl: string;
}

export type SignupPolicy = "invite" | "open";

/** The MCP endpoint (server/src/mcp.ts) as an OAuth protected resource: what agents' access tokens are for. */
export const mcpResource = (publicUrl: string) => `${publicUrl}/api/mcp`;

/** The page that asks a signed-in person to let an MCP client act for them (app/src/pages/oauth-consent.ts). */
export const OAUTH_CONSENT_PAGE = "/oauth/consent";

export interface AuthSettings {
  /** Signs and encrypts sessions and tokens (BETTER_AUTH_SECRET, or the data dir's generated one). */
  secret: string;
  /** The server's public origin (PUBLIC_URL): OAuth callbacks and passkeys need it; null: neither is on. */
  publicUrl: string | null;
  github: OAuthClient | null;
  google: OAuthClient | null;
  oidc: OidcProvider[];
  signup: SignupPolicy;
  /** How apps' Client ID Metadata Documents are fetched (OAuth for agents): @better-auth/cimd's, which reaches only
   *  public addresses, unless a test serves its own. */
  clientMetadataFetch?: ClientMetadataResourceFetch;
}

/** SIGNUP: invite (unset) or open; anything else is an error. */
export function signupPolicy(value: string | undefined): SignupPolicy {
  if (value === undefined || value === "" || value === "invite") return "invite";
  if (value === "open") return "open";
  throw new Error(`SIGNUP must be "invite" or "open" (got ${JSON.stringify(value)})`);
}

/** OIDC_PROVIDERS=<id>[,<id>...], each with OIDC_<ID>_DISCOVERY_URL, _CLIENT_ID, _CLIENT_SECRET and _NAME. */
export function oidcProviders(env: Record<string, string | undefined>): OidcProvider[] {
  const ids = (env.OIDC_PROVIDERS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  return ids.map((id) => {
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) throw new Error(`OIDC_PROVIDERS: "${id}" must be 1–32 lowercase letters, digits and hyphens`);
    if (["github", "google", "passkey", "credential"].includes(id)) throw new Error(`OIDC_PROVIDERS: "${id}" is taken by a built-in sign-in method`);
    if (seen.has(id)) throw new Error(`OIDC_PROVIDERS: "${id}" is listed twice`);
    seen.add(id);
    const key = `OIDC_${id.toUpperCase().replace(/-/g, "_")}`;
    const get = (k: string) => {
      const v = env[`${key}_${k}`];
      if (!v) throw new Error(`${key}_${k} is required (OIDC_PROVIDERS lists "${id}")`);
      return v;
    };
    const discoveryUrl = get("DISCOVERY_URL");
    if (!/^https?:\/\/[^/]/.test(discoveryUrl)) throw new Error(`${key}_DISCOVERY_URL must be an http(s) URL (got ${JSON.stringify(discoveryUrl)})`);
    return { id, name: get("NAME"), discoveryUrl, clientId: get("CLIENT_ID"), clientSecret: get("CLIENT_SECRET") };
  });
}

/** Which sign-in methods @a s turns on, and why the others are off (main.ts logs both). */
export function signInMethods(s: AuthSettings) {
  const on: string[] = [];
  const off: string[] = [];
  if (!s.publicUrl) off.push("passkeys, GitHub, Google and OIDC (PUBLIC_URL is not set)");
  else {
    on.push("passkeys");
    (s.github ? on : off).push(s.github ? "GitHub" : "GitHub (GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET are not set)");
    (s.google ? on : off).push(s.google ? "Google" : "Google (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not set)");
    for (const p of s.oidc) on.push(`${p.name} (OIDC: ${p.id})`);
  }
  return { on, off };
}

/** What the server does when better-auth changes something it cares about. */
export interface AuthHooks {
  /** An org's settings (who may read its repos signed out) or names (its slug, its aliases) changed: purge its
   *  repos from the edge cache. */
  orgChanged?: (orgId: string) => Promise<void>;
  /** Who may read or edit some repos changed (a role, a membership, a session, a ban, a token): their open
   *  documents' connections are checked again (main.ts accessChanged). */
  accessChanged?: (scope: AccessScope) => Promise<void>;
  /** The first account's setup code (main.ts): a first sign-up through an endpoint without it is refused, and
   *  without this hook every such sign-up is. */
  setup?: SetupCode;
}

/** An org's visibility settings from a create or update: refused when malformed. */
function orgSettingsProblem(o: Record<string, unknown>) {
  if (o.allowPublicRepos !== undefined && typeof o.allowPublicRepos !== "boolean")
    throw new APIError("BAD_REQUEST", { message: "allowPublicRepos must be true or false" });
  if (o.defaultVisibility !== undefined && o.defaultVisibility !== "public" && o.defaultVisibility !== "private")
    throw new APIError("BAD_REQUEST", { message: 'defaultVisibility must be "public" or "private"' });
  if (o.agentReview !== undefined && o.agentReview !== "review" && o.agentReview !== "live")
    throw new APIError("BAD_REQUEST", { message: 'agentReview must be "review" or "live"' });
  if (o.aiAssistant !== undefined && typeof o.aiAssistant !== "boolean")
    throw new APIError("BAD_REQUEST", { message: "aiAssistant must be true or false" });
  if (o.aiTraining !== undefined)
    throw new APIError("FORBIDDEN", { message: "aiTraining: only a server admin changes it (PUT /api/orgs/<slug>/ai-training)" });
}

/** better-auth's options for this server: main.ts's instance, admin.ts's and the tests' (with testUtils);
 *  without @a db, the schema generator's (scripts/auth-schema.ts). */
export function authOptions(db: AccountsDb | null, s: AuthSettings, hooks: AuthHooks = {}) {
  const social: NonNullable<BetterAuthOptions["socialProviders"]> = {};
  if (s.publicUrl && s.github)
    social.github = {
      ...s.github,
      // The GitHub login seeds the personal org's slug
      mapProfileToUser: (p) => ({ login: p.login }),
    };
  if (s.publicUrl && s.google) social.google = { ...s.google, prompt: "select_account" };
  const need = () => {
    if (!db) throw new Error("no database");
    return db;
  };

  return {
    appName: "SharedCopper",
    secret: s.secret,
    baseURL: s.publicUrl ?? undefined,
    trustedOrigins: s.publicUrl ? [s.publicUrl] : [],
    database: db ? drizzleAdapter(db.drizzle, { provider: "sqlite", schema }) : undefined,
    telemetry: { enabled: false },
    // No passwords: better-auth's email and password sign-in stays off, and its endpoints aren't served
    emailAndPassword: { enabled: false },
    // (jwt's /token hands a session's JWT to the page: nothing here uses one, and MCP's access tokens come from
    // /oauth2/token)
    disabledPaths: [...PASSWORD_PATHS, "/token"],
    socialProviders: social,
    account: {
      // A sign-in joins an existing account with the same email only when the provider says the email is
      // verified and the account's own email is verified too (better-auth's default since 1.6, which
      // stops a pre-registered unverified account from capturing the real owner's sign-in). No provider is
      // trusted past that check.
      // Linking from Settings may join a provider account with a different email (a GitHub account's email is often
      // not the one signed up with): the user is signed in and has just signed in to the provider, which proves
      // both. The provider's email must still be verified, and the user's own email doesn't change.
      // A user's last linked account may go when they have a passkey: the hook below keeps one way in, whatever kind
      accountLinking: { enabled: true, allowUnlinkingAll: true, allowDifferentEmails: true },
      // Providers' access and refresh tokens are encrypted at rest with the secret (a GitHub token is read back to
      // check a mirror's repository: Auth.githubToken)
      encryptOAuthTokens: true,
    },
    user: {
      additionalFields: {
        /** The sign-in provider's handle at sign-up (a GitHub login, an OIDC preferred_username), read once:
         *  the personal org's first slug. `input` must be on for a provider's mapProfileToUser to set it
         *  (better-auth drops server-owned fields from provider profiles); a user changing it later changes
         *  nothing, as the org is made at sign-up. */
        login: { type: "string", required: false, input: true },
      },
    },
    hooks: {
      // Removing a passkey or unlinking an account never leaves a user without a way to sign in (better-auth
      // checks only linked accounts, not passkeys)
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/unlink-account" && ctx.path !== "/passkey/delete-passkey") return;
        const s = await getSessionFromCtx(ctx);
        if (!s) return;
        const has = await need().signInMethods(s.user.id);
        const id = (ctx.body as { accountId?: string; id?: string } | undefined)?.[ctx.path === "/unlink-account" ? "accountId" : "id"];
        const left = [...has.passkeys, ...has.accounts].filter((x) => x !== id);
        if (!left.length) throw new APIError("BAD_REQUEST", { code: LAST_SIGN_IN_METHOD, message: "That's your only way to sign in: add a passkey or link another account first" });
      }),
      // The access changes no hook below sees: leaving an org (the plugin's afterRemoveMember is only for a removal),
      // and deleting a token (a script's open connection may be using it)
      after: createAuthMiddleware(async (ctx) => {
        if (!hooks.accessChanged) return;
        const returned = ctx.context.returned;
        if (returned instanceof Error) return;
        if (ctx.path === "/organization/leave") {
          const userId = (returned as { userId?: string } | undefined)?.userId;
          if (!userId) throw new Error("/organization/leave returned no member");
          await hooks.accessChanged({ userId });
        } else if (ctx.path === "/api-key/delete") {
          const s = await getSessionFromCtx(ctx);
          if (s) await hooks.accessChanged({ userId: s.user.id });
        }
      }),
    },
    databaseHooks: {
      user: {
        create: {
          // Sign-up's gate: the first account needs the setup code (and is the server's admin), later ones an
          // invite (SIGNUP=invite). Accounts made on the server itself (no endpoint: admin.ts, tests) aren't gated.
          before: async (user, ctx) => {
            const d = need();
            const first = (await d.userCount()) === 0;
            const admin = { data: { ...user, role: "admin" } };
            if (!ctx) return first ? admin : undefined;
            // A provider's callback is a page load: back to the sign-in page, which says why; a passkey sign-up
            // is a request from the page: a 403 it shows
            const refuse = (code: string, message: string): never => {
              if (ctx.path.startsWith("/callback/")) throw ctx.redirect(`/login?error=${code}`);
              throw new APIError("FORBIDDEN", { code, message });
            };
            const clear = (name: string) => ctx.setCookie(name, "", { path: "/", maxAge: 0, httpOnly: true, sameSite: "lax", secure: s.publicUrl?.startsWith("https:") ?? false });
            if (first) {
              if (!hooks.setup?.matches(ctx.getCookie(SETUP_COOKIE)))
                refuse(SETUP_REQUIRED, "The first account here needs the server's setup code: open the setup link from the server's log, then sign up");
              clear(SETUP_COOKIE);
              return admin;
            }
            if (s.signup === "open") return;
            const code = ctx.getCookie(INVITE_COOKIE);
            if (!code || !(await d.consumeInvite(code))) refuse(INVITE_REQUIRED, "SharedCopper is invite-only here: open your invite link, then sign up");
            clear(INVITE_COOKIE);
          },
          // Every user owns a personal org: /<its slug> is their handle. The first one used the setup code up.
          after: async (user) => {
            await personalOrg(need(), user as { id: string; name: string; email: string; login?: string | null });
            if ((await need().userCount()) === 1) hooks.setup?.remove();
          },
        },
        // A server admin (role), a ban, or the account gone: its open connections are checked again
        update: { after: async (user) => void (await hooks.accessChanged?.({ userId: user.id })) },
        delete: { after: async (user) => void (await hooks.accessChanged?.({ userId: user.id })) },
      },
      session: {
        // Signed out, or a session revoked (by its user, or an admin's ban): its connections close (one per row,
        // even for a bulk delete)
        delete: { after: async (session) => void (await hooks.accessChanged?.({ userId: session.userId })) },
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
              /** Whether this org's repos may be public (readable signed out; the server's PUBLIC_REPOS must
               *  allow it too: access.ts). Owners change it; turning it off hides every public repo at once. */
              allowPublicRepos: { type: "boolean", required: false, defaultValue: true, input: true },
              /** The visibility a new repo in this org gets: "private" or "public". */
              defaultVisibility: { type: "string", required: false, defaultValue: "private", input: true },
              /** "review": agents' edits in this org's repos wait for an editor to accept them (plans/mcp-agents.md
               *  step 5a; strictest wins with its folders', repos' and tokens'); "live" or unset: they don't. */
              agentReview: { type: "string", required: false, input: true },
              /** Whether the AI assistant may be used on this org's designs (ai/, plans/ai-allowance.md): owners turn
               *  it off, and nothing of its designs goes to the model provider. Members' own agents are apart. */
              aiAssistant: { type: "boolean", required: false, defaultValue: true, input: true },
              /** Whether this org's private repos may be used to train the operator's AI features, where the
               *  server's terms (TERMS_DIR: terms.ts) reserve that; a server admin turns it off (accounts-http.ts
               *  PUT /api/orgs/<slug>/ai-training: a paid plan's, or by agreement), never its owners. Public repos may be
               *  either way. */
              aiTraining: { type: "boolean", required: false, defaultValue: true, input: true },
            },
          },
        },
        organizationHooks: {
          // (better-auth checks a slug against other orgs' slugs; their aliases are the same namespace)
          beforeCreateOrganization: async ({ organization: o }) => {
            const p = o.slug === undefined ? "a slug is required" : slugProblem(o.slug);
            if (p) throw new APIError("BAD_REQUEST", { message: `organization slug: ${p}` });
            if (o.slug !== undefined && (await need().mainOrgSlug(o.slug)) !== null) throw new APIError("BAD_REQUEST", { message: `organization slug: "${o.slug}" is taken` });
            orgSettingsProblem(o);
          },
          beforeUpdateOrganization: async ({ organization: o, member }) => {
            const p = o.slug === undefined ? null : slugProblem(o.slug);
            if (p) throw new APIError("BAD_REQUEST", { message: `organization slug: ${p}` });
            if (o.slug !== undefined) {
              const main = await need().mainOrgSlug(o.slug);
              const own = (await need().orgAliases(member.organizationId)).includes(o.slug);
              if (own) throw new APIError("BAD_REQUEST", { message: `organization slug: "${o.slug}" is this organization's alias: make it the main slug instead` });
              if (main !== null && main !== o.slug) throw new APIError("BAD_REQUEST", { message: `organization slug: "${o.slug}" is taken` });
            }
            orgSettingsProblem(o);
          },
          // Who may read the org's repos signed out may have changed: drop them from the edge cache
          afterUpdateOrganization: async ({ organization: o }) => {
            if (o) await hooks.orgChanged?.(o.id);
          },
          // A member's role, or membership: their open documents' connections are checked again
          afterAddMember: async ({ member }) => void (await hooks.accessChanged?.({ userId: member.userId })),
          afterAcceptInvitation: async ({ member }) => void (await hooks.accessChanged?.({ userId: member.userId })),
          afterUpdateMemberRole: async ({ member }) => void (await hooks.accessChanged?.({ userId: member.userId })),
          afterRemoveMember: async ({ member }) => void (await hooks.accessChanged?.({ userId: member.userId })),
          afterDeleteOrganization: async () => void (await hooks.accessChanged?.({ all: true })),
        },
      }),
      // Server admins (user.role "admin"): invites, and later the admin pages
      admin(),
      passkey({
        rpName: "SharedCopper",
        rpID: s.publicUrl ? new URL(s.publicUrl).hostname : undefined,
        registration: {
          // Passkey-first sign-up: no session needed. A signed-in user adding a passkey still gets their own
          // (the plugin uses the session when there is one, and refuses a mismatch).
          requireSession: false,
          // A new account's WebAuthn user handle; the account itself is made only once the passkey verifies
          // (afterVerification), so an abandoned ceremony leaves nothing behind. `context` is the name asked for.
          resolveUser: ({ context }) => {
            const name = (context ?? "").trim().slice(0, 100);
            if (!name) throw new APIError("BAD_REQUEST", { message: "a passkey sign-up needs a name (the `context` parameter)" });
            return { id: generateId(), name, displayName: name };
          },
          afterVerification: async ({ ctx, user }) => {
            const d = need();
            // Adding a passkey to an existing account: nothing to make
            if (await ctx.context.internalAdapter.findUserById(user.id)) return;
            await d.sweepPasskeyOrphans(PASSKEY_ORPHAN_MS);
            // The account (gated by the user create hook above), then the plugin stores the passkey for it
            const made = await ctx.context.internalAdapter.createUser({
              name: user.name,
              email: `${user.id.toLowerCase()}@${PASSKEY_EMAIL_DOMAIN}`,
              emailVerified: false,
              login: user.name,
            }, { method: "passkey" });
            return { userId: made.id };
          },
        },
      }),
      ...(s.publicUrl && s.oidc.length
        ? [
            genericOAuth({
              config: s.oidc.map((p) => ({
                providerId: p.id,
                discoveryUrl: p.discoveryUrl,
                clientId: p.clientId,
                clientSecret: p.clientSecret,
                scopes: ["openid", "email", "profile"],
                pkce: true,
                // The login (preferred_username) seeds the personal org's slug
                mapProfileToUser: (profile) => ({ login: typeof profile.preferred_username === "string" ? profile.preferred_username : null }),
              })),
            }),
          ]
        : []),
      // Tokens for git over HTTPS (and later the API): owned by a user, sent as basic auth's password
      // (better-auth's default limit, 10 requests a day per key, would stop a git client after five fetches)
      apiKey({ defaultPrefix: "scp_", requireName: true, enableMetadata: false, rateLimit: { enabled: true, timeWindow: 3_600_000, maxRequests: 5000 } }),
      // Agents that sign in through the browser (MCP authorization, plans/mcp-agents.md step 8): this server is
      // the OAuth authorization server for its own /api/mcp. A client names itself by the URL of its metadata
      // (Client ID Metadata Documents, as Claude Code and claude.ai do); there's no open registration endpoint.
      // Access tokens are JWTs for the MCP resource only (mcp.ts mcpViewer), signed with the jwt plugin's keys.
      ...(s.publicUrl
        ? [
            jwt({ disableSettingJwtHeader: true }),
            mcp({
              resource: mcpResource(s.publicUrl),
              loginPage: "/login",
              consentPage: OAUTH_CONSENT_PAGE,
              // A refresh token (offline_access) keeps an agent connected past the hour an access token lasts
              scopes: ["offline_access"],
            }),
            cimd({ fetchClientMetadataResource: s.clientMetadataFetch ?? fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
          ]
        : []),
    ],
  } satisfies BetterAuthOptions;
}

/** Create @a user's personal org: its slug from their GitHub login, email or name, made unique with a number. */
export async function personalOrg(db: AccountsDb, user: { id: string; name: string; email: string; login?: string | null }) {
  const local = user.email.endsWith(`@${PASSKEY_EMAIL_DOMAIN}`) ? "" : user.email.split("@")[0];
  const seeds = [user.login ?? "", local, user.name].map(toSlug).filter((x) => x && !slugProblem(x));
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

export function createAuth(db: AccountsDb, s: AuthSettings, hooks: AuthHooks = {}) {
  return betterAuth(authOptions(db, s, hooks));
}

/** The server's accounts: better-auth's handler and who is behind a request. */
export class Auth {
  readonly instance: ReturnType<typeof createAuth>;
  readonly handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  readonly settings: AuthSettings;
  /** What the server is told of changes better-auth doesn't make (an org's aliases: accounts-http.ts) too. */
  readonly hooks: AuthHooks;
  private readonly db: AccountsDb;

  constructor(db: AccountsDb, s: AuthSettings, hooks: AuthHooks = {}) {
    this.settings = s;
    this.hooks = hooks;
    this.db = db;
    this.instance = createAuth(db, s, hooks);
    this.handler = toNodeHandler(this.instance);
    // An MCP request's OAuth access token, checked as better-auth's MCP plugin does (signature, issuer, the MCP
    // resource as audience, expiry, DPoP when bound): its claims, or the plugin's 401 with RFC 9728's challenge
    this.mcpBearer = s.publicUrl
      ? requireMcpAuth(this.instance, (_req, claims) => Response.json(claims), { resource: mcpResource(s.publicUrl) })
      : null;
  }

  private readonly mcpBearer: ((req: Request) => Promise<Response>) | null;

  /**
   * Who sent MCP request @a req: an API token's owner (`scp_...`) or, with OAuth on (PUBLIC_URL), an app's user (an
   * access token for /api/mcp, from an app they still let act for them). Refused or unsigned: the status, why, and
   * the WWW-Authenticate challenge, which points an MCP client at the protected resource metadata to sign in.
   */
  async mcpViewer(req: IncomingMessage): Promise<{ viewer: Viewer } | { status: number; error: string; challenge: string }> {
    const base = this.settings.publicUrl;
    const metadata = base ? `${base}/.well-known/oauth-protected-resource${new URL(mcpResource(base)).pathname}` : null;
    const challenge = (detail = "") => `Bearer realm="SharedCopper"${metadata ? `, resource_metadata="${metadata}"` : ""}${detail}`;
    const h = req.headers.authorization ?? "";
    const bearer = /^(bearer|dpop) /i.test(h) ? h.slice(h.indexOf(" ") + 1).trim() : "";
    if (!h || bearer.startsWith("scp_") || !this.mcpBearer) {
      const t = await this.tokenViewer(req);
      if (t && t !== "invalid") return { viewer: t };
      if (t === "invalid")
        return { status: 401, error: "that token isn't valid (unknown, expired or revoked): make a new one in your account's settings", challenge: challenge(', error="invalid_token"') };
      return { status: 401, error: "sign in: an API token (Authorization: Bearer scp_...) from your account's settings, or OAuth", challenge: challenge() };
    }
    const checked = await this.mcpBearer(new Request(`${base}${req.url ?? "/"}`, { method: req.method, headers: fromNodeHeaders(req.headers) }));
    if (!checked.ok) {
      const body = (await checked.json().catch(() => null)) as { error?: { message?: string } } | null;
      return { status: checked.status, error: body?.error?.message ?? "that access token isn't valid", challenge: checked.headers.get("www-authenticate") ?? challenge(', error="invalid_token"') };
    }
    const claims = (await checked.json()) as { sub?: string; azp?: string };
    const refused = { status: 401, error: "that app isn't connected to this account any more: sign in again", challenge: challenge(', error="invalid_token"') };
    if (!claims.sub || !claims.azp || !(await this.db.appConnected(claims.sub, claims.azp))) return refused;
    const [u, app] = await Promise.all([this.db.userInfo(claims.sub), this.db.appName(claims.azp)]);
    if (!u || !app) return refused;
    return { viewer: { userId: u.id, name: u.name, admin: u.admin, via: "app", tokenName: app, appId: claims.azp } };
  }

  /**
   * The support key @a req carries (Authorization: Bearer scp_..., made by admin.ts `support-key create`): its id
   * and name, while its owner is still a server admin. Null for no Authorization; "invalid" for anything else (an
   * ordinary key, a revoked or unknown one, an owner who is no longer an admin).
   */
  async supportKey(req: IncomingMessage): Promise<{ keyId: string; name: string | null; ownerId: string } | null | "invalid"> {
    const h = req.headers.authorization;
    if (!h) return null;
    if (!/^bearer /i.test(h)) return "invalid";
    const key = h.slice(7).trim();
    if (!key) return "invalid";
    const v = await this.instance.api.verifyApiKey({ body: { key, permissions: SUPPORT_PERMISSIONS } }).catch(() => null);
    if (!v?.valid || !v.key) return "invalid";
    const owner = await this.db.userInfo(v.key.referenceId);
    if (!owner?.admin) return "invalid";
    return { keyId: v.key.id, name: v.key.name ?? null, ownerId: owner.id };
  }

  /** A new support key for server admin @a userId, named @a name: the key (shown only now) and its id. */
  async createSupportKey(userId: string, name: string): Promise<{ key: string; id: string }> {
    const owner = await this.db.userInfo(userId);
    if (!owner?.admin) throw new Error(`user ${userId} isn't a server admin: a support key's owner must be one`);
    const made = await this.instance.api.createApiKey({
      body: { userId, name, permissions: SUPPORT_PERMISSIONS, rateLimitEnabled: true, rateLimitTimeWindow: 3_600_000, rateLimitMax: 5000 },
    });
    return { key: made.key, id: made.id };
  }

  /** The signed-in user and session of @a req (its cookie), or null. */
  async session(req: IncomingMessage) {
    return this.instance.api.getSession({ headers: fromNodeHeaders(req.headers) });
  }

  /** Who sent @a req: its session cookie's user, or null when signed out. */
  async viewer(req: IncomingMessage): Promise<Viewer | null> {
    const s = await this.session(req);
    if (!s) return null;
    return { userId: s.user.id, name: s.user.name, admin: (s.user as { role?: string | null }).role === "admin", via: "session" };
  }

  /** Who sent @a req: a token's owner (Authorization: Bearer, or basic auth as git sends it) or the session's user;
   *  null signed out. A token that isn't valid is a 401 (thrown: http.ts bad). */
  async requestViewer(req: IncomingMessage): Promise<Viewer | null> {
    const t = await this.tokenViewer(req);
    if (t === "invalid") throw bad(401, "that token isn't valid (unknown, expired or revoked): make a new one in your account's settings");
    return t ?? (await this.viewer(req));
  }

  /**
   * A new shared organization @a o made by @a userId, who becomes its owner (better-auth's createOrganization as
   * the server itself: no session needed, so a token's owner and admin.ts make orgs as the pages do). Throws
   * bad(400) for a name or slug it can't have, bad(409) for a slug that's taken.
   */
  async createOrg(userId: string, o: { name?: unknown; slug?: unknown }): Promise<{ id: string; slug: string; name: string }> {
    const name = typeof o.name === "string" ? o.name.trim() : "";
    if (!name) throw bad(400, "name is required: the organization's display name");
    if (name.length > 100) throw bad(400, "name: at most 100 characters");
    if (o.slug !== undefined && typeof o.slug !== "string") throw bad(400, "slug must be a string");
    const slug = o.slug === undefined || o.slug === "" ? toSlug(name) : (o.slug as string);
    const p = slugProblem(slug);
    if (p) throw bad(400, `slug: ${p}`);
    if (await this.db.orgSlugTaken(slug)) throw bad(409, `"${slug}" is taken: pick another slug`);
    try {
      const made = await this.instance.api.createOrganization({ body: { name, slug, userId, keepCurrentActiveOrganization: true } });
      return { id: made.id, slug: made.slug, name: made.name };
    } catch (e) {
      const err = e as { statusCode?: number; body?: { message?: string; code?: string }; message?: string };
      if (err.body?.code === "ORGANIZATION_ALREADY_EXISTS") throw bad(409, `"${slug}" is taken: pick another slug`);
      if (err.statusCode && err.statusCode < 500) throw bad(err.statusCode, err.body?.message ?? err.message ?? "refused");
      throw e;
    }
  }

  /** @a userId's GitHub access token from their GitHub sign-in (refreshed if it has expired), or null when they
   *  have none (no GitHub account linked, or GitHub sign-in isn't set up). */
  async githubToken(userId: string): Promise<string | null> {
    // (Without PUBLIC_URL there's no GitHub sign-in: authOptions)
    if (!this.settings.github || !this.settings.publicUrl) return null;
    const accountId = await this.db.linkedAccount(userId, "github");
    if (!accountId) return null;
    const r = await this.instance.api.getAccessToken({ body: { accountId, userId } });
    return r.accessToken ?? null;
  }

  /**
   * A token's owner: an API key (scp_..., as GitHub's tokens) as git sends it (HTTP basic auth, the key as the
   * password; the user name is anything) or a script does (Authorization: Bearer <key>). Null when @a req has no
   * Authorization; "invalid" for one that isn't a key (unknown, expired, disabled, over its rate limit).
   */
  async tokenViewer(req: IncomingMessage): Promise<Viewer | null | "invalid"> {
    const h = req.headers.authorization;
    if (!h) return null;
    let key: string;
    if (/^bearer /i.test(h)) key = h.slice(7).trim();
    else if (/^basic /i.test(h)) {
      const decoded = Buffer.from(h.slice(6).trim(), "base64").toString("utf8");
      key = decoded.slice(decoded.indexOf(":") + 1);
    } else return "invalid";
    if (!key) return "invalid";
    const v = await this.instance.api.verifyApiKey({ body: { key } }).catch(() => null);
    if (!v?.valid || !v.key) return "invalid";
    // A support key is good for /api/support/* only (supportKey)
    if (v.key.permissions && "support" in v.key.permissions) return "invalid";
    const u = await this.db.userInfo(v.key.referenceId);
    if (!u) return "invalid";
    return { userId: u.id, name: u.name, admin: u.admin, via: "token", tokenName: v.key.name ?? null, tokenId: v.key.id };
  }
}
