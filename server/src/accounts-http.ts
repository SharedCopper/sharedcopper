// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The server's own account routes, beside better-auth's /api/auth/* (auth.ts):
//
//   GET /join/<code>      an invite's link: keeps the code in an HttpOnly cookie that only a sign-up reads
//                         (auth.ts INVITE_COOKIE), then goes to the sign-in page (/login), where the sign-up is.
//                         404 for a code that's used up, expired or unknown; a browser goes to
//                         /login?error=invite_invalid instead, which says so
//   GET /setup/<code>     the first account's setup link (auth.ts SetupCode, printed in the server's log while it has
//                         no users): as /join, the code kept in an HttpOnly cookie (SETUP_COOKIE) for the first
//                         sign-up; a wrong code, or a server with users, is /login?error=setup_invalid (a 404)
//   /api/invites          server admins only: GET (the invites, without codes), POST {uses?, days?, note?}
//                         -> 201 {invite, code, url}, DELETE /api/invites/<id>
//   GET /api/sign-in-methods                what the sign-in page offers (SignInMethods)
//   GET /api/me                             who is signed in, their orgs and open invitations (Me): a session or
//                                           a token (Authorization: Bearer scp_...), as every route here but
//                                           /api/invites and invitations (better-auth's need a session)
//   POST /api/orgs                          {name, slug?} -> 201 a new shared org (OrgSummary + url), its maker
//                                           its owner (the slug from the name when left out; 409 when taken)
//   GET /api/orgs/<slug>                    an org's page (OrgPage): the repos the viewer can read; for members,
//                                           its members; for owners, its open invitations. 404 for an org the
//                                           viewer isn't in and can read nothing of (as a private repo)
//   POST /api/orgs/<slug>/invitations       owners: {handle, role} invites that user (better-auth's invitation,
//                                           to their account's email; they accept it from their home page)
//
// The pages change the rest through better-auth itself (/api/auth/organization/*: roles, removals, settings,
// accepting; /api/auth/passkey/*, /api/auth/api-key/*, linked accounts).
//
// Every response here is class `private` (http.ts): about the session or a secret.

import type { IncomingMessage, ServerResponse } from "node:http";
import { fromNodeHeaders } from "better-auth/node";
import type { Me, OrgPage, OrgSummary, SignInMethods } from "../../app/src/account-types.ts";
import type { Access } from "./access.ts";
import type { AccountsDb } from "./accounts-db.ts";
import { INVITE_COOKIE, SETUP_COOKIE, type Auth, type OrgRole, type SetupCode } from "./auth.ts";
import { cacheHeaders, isolation, json, readJson } from "./http.ts";
import { repoSummaries } from "./repo-http.ts";

export interface AccountsHttp {
  auth: Auth;
  accounts: AccountsDb;
  access: Access;
  /** PUBLIC_URL: invite links, and whether the cookie is Secure. */
  publicUrl: string | null;
  /** The first account's setup code (auth.ts). */
  setup: SetupCode;
}

/** Answer @a req if it is one of these routes (@a parts: its path's segments); whether it was. */
export async function accountsRoute(d: AccountsHttp, req: IncomingMessage, res: ServerResponse, parts: string[]): Promise<boolean> {
  if (parts[0] === "join" && parts.length === 2) {
    await join(d, req, res, parts[1]);
    return true;
  }
  if (parts[0] === "setup" && parts.length === 2) {
    await setupLink(d, req, res, parts[1]);
    return true;
  }
  if (parts[0] === "api" && parts[1] === "invites" && parts.length <= 3) {
    await invites(d, req, res, parts);
    return true;
  }
  const reading = req.method === "GET" || req.method === "HEAD";
  if (parts[0] === "api" && parts[1] === "sign-in-methods" && parts.length === 2) {
    if (!reading) json(res, 405, { error: "method not allowed" });
    else await signInMethods(d, req, res);
    return true;
  }
  if (parts[0] === "api" && parts[1] === "me" && parts.length === 2) {
    if (!reading) json(res, 405, { error: "method not allowed" });
    else await me(d, req, res);
    return true;
  }
  if (parts[0] === "api" && parts[1] === "orgs" && parts.length === 2) {
    if (req.method !== "POST") json(res, 405, { error: "method not allowed" });
    else await createOrg(d, req, res);
    return true;
  }
  if (parts[0] === "api" && parts[1] === "orgs" && (parts.length === 3 || (parts.length === 4 && parts[3] === "invitations"))) {
    await org(d, req, res, parts[2], parts[3] ?? null);
    return true;
  }
  return false;
}

/** The value of cookie @a name in @a req, or null. */
function cookie(req: IncomingMessage, name: string): string | null {
  for (const c of (req.headers.cookie ?? "").split(";")) {
    const eq = c.indexOf("=");
    if (eq > 0 && c.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(c.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

async function signInMethods(d: AccountsHttp, req: IncomingMessage, res: ServerResponse) {
  const s = d.auth.settings;
  const on = !!s.publicUrl;
  const code = cookie(req, INVITE_COOKIE);
  const firstAccount = (await d.accounts.userCount()) === 0;
  const body: SignInMethods = {
    passkey: on,
    github: on && !!s.github,
    google: on && !!s.google,
    oidc: on ? s.oidc.map((p) => ({ id: p.id, name: p.name })) : [],
    signup: s.signup,
    invited: !!code && (await d.accounts.validInvite(code)) !== null,
    firstAccount,
    setup: firstAccount && d.setup.matches(cookie(req, SETUP_COOKIE)),
  };
  json(res, 200, body);
}

/** Who is signed in (a session, or a token: Authorization: Bearer scp_...), their orgs and open invitations. */
async function me(d: AccountsHttp, req: IncomingMessage, res: ServerResponse) {
  const v = await d.auth.requestViewer(req);
  if (!v) return json(res, 200, { user: null, orgs: [], invitations: [], publicRepos: d.access.publicRepos } satisfies Me);
  const orgs = await d.accounts.userOrgs(v.userId);
  const body: Me = {
    user: { id: v.userId, name: v.name, handle: orgs.find((o) => o.personalOf === v.userId)?.slug ?? null, admin: v.admin },
    orgs: orgs.map((o) => ({
      id: o.id,
      slug: o.slug,
      name: o.name,
      personal: o.personalOf === v.userId,
      role: o.role,
      allowPublicRepos: o.allowPublicRepos,
      defaultVisibility: o.defaultVisibility,
    })),
    invitations: await d.accounts.userInvitations(v.userId),
    publicRepos: d.access.publicRepos,
  };
  json(res, 200, body);
}

/** POST /api/orgs {name, slug?}: a new shared org, its maker (a session's user or a token's owner) its owner. */
async function createOrg(d: AccountsHttp, req: IncomingMessage, res: ServerResponse) {
  const v = await d.auth.requestViewer(req);
  if (!v) return json(res, 401, { error: "sign in first (or send a token: Authorization: Bearer scp_...)" });
  const b = await readJson(req);
  for (const k of Object.keys(b)) if (k !== "name" && k !== "slug") return json(res, 400, { error: `unknown field ${JSON.stringify(k)} (name, slug)` });
  const o = await d.auth.createOrg(v.userId, b);
  const s = (await d.accounts.orgWithSettings(o.slug))!;
  const body: OrgSummary & { url: string } = {
    id: o.id,
    slug: o.slug,
    name: o.name,
    personal: false,
    role: "owner",
    allowPublicRepos: s.allowPublicRepos,
    defaultVisibility: s.defaultVisibility,
    url: `/${o.slug}`,
  };
  json(res, 201, body);
}

const ROLES: readonly OrgRole[] = ["owner", "editor", "viewer"];

async function org(d: AccountsHttp, req: IncomingMessage, res: ServerResponse, slug: string, what: string | null) {
  const o = await d.accounts.orgWithSettings(slug);
  const viewer = await d.auth.requestViewer(req);
  const role = o && viewer ? await d.accounts.role(viewer.userId, o.id) : null;
  if (what === "invitations") {
    if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
    if (!viewer) return json(res, 401, { error: "sign in first" });
    // (better-auth's invitations need a session: no token)
    if (viewer.via !== "session") return json(res, 403, { error: "inviting people needs a signed-in session (the organization's page), not a token" });
    if (!o || !role) return json(res, 404, { error: `no organization ${slug}` });
    if (role !== "owner") return json(res, 403, { error: "only an owner of this organization can invite people" });
    const b = await readJson(req);
    const handle = typeof b.handle === "string" ? b.handle.trim().replace(/^@/, "").toLowerCase() : "";
    const as = b.role as OrgRole;
    if (!handle) return json(res, 400, { error: "handle is required: the person's SharedCopper handle (their own page's name)" });
    if (!ROLES.includes(as)) return json(res, 400, { error: 'role must be "owner", "editor" or "viewer"' });
    const who = await d.accounts.userByHandle(handle);
    if (!who) return json(res, 404, { error: `nobody has the handle ${handle} here: they need an account first (a server admin's invite link)` });
    try {
      const made = await d.auth.instance.api.createInvitation({ headers: fromNodeHeaders(req.headers), body: { email: who.email, role: as, organizationId: o.id } });
      return json(res, 201, { id: made.id, name: who.name, handle, role: as, expiresAt: new Date(made.expiresAt).getTime() });
    } catch (e) {
      const err = e as { statusCode?: number; body?: { message?: string }; message?: string };
      if (err.statusCode && err.statusCode < 500) return json(res, err.statusCode, { error: err.body?.message ?? err.message ?? "refused" });
      throw e;
    }
  }
  if (what !== null) return json(res, 404, { error: "unknown endpoint" });
  if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "method not allowed" });
  if (!o) return json(res, 404, { error: `no organization ${slug}` });
  const all = await d.accounts.reposIn([o.id]);
  const levels = await d.access.levels(viewer, all);
  const readable = all.filter((r) => levels.get(r.id) !== null);
  // An org the viewer has no part in and can read nothing of: as a private repo, it isn't there for them
  if (!role && !viewer?.admin && !readable.length) return json(res, 404, { error: `no organization ${slug}` });
  const body: OrgPage = {
    org: { id: o.id, slug: o.slug, name: o.name, personal: o.personalOf !== null, allowPublicRepos: o.allowPublicRepos, defaultVisibility: o.defaultVisibility },
    role,
    repos: await repoSummaries(d.access, d.accounts, readable),
    members: role || viewer?.admin ? await d.accounts.orgMembers(o.id) : null,
    invitations: role === "owner" ? await d.accounts.orgInvitations(o.id) : null,
    publicRepos: d.access.publicRepos,
  };
  json(res, 200, body);
}

async function join(d: AccountsHttp, req: IncomingMessage, res: ServerResponse, code: string) {
  if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "method not allowed" });
  const invite = await d.accounts.validInvite(code);
  if (!invite) {
    if (/\btext\/html\b/.test(req.headers.accept ?? "")) {
      res.writeHead(302, { ...isolation, ...cacheHeaders("private"), Location: "/login?error=invite_invalid" });
      return res.end();
    }
    return json(res, 404, { error: "this invite isn't valid: it was used up, it expired, or it never existed" });
  }
  const maxAge = Math.max(1, Math.min(7 * 86_400, Math.floor((invite.expiresAt - Date.now()) / 1000)));
  const secure = d.publicUrl?.startsWith("https:") ? "; Secure" : "";
  res.writeHead(302, {
    ...isolation,
    ...cacheHeaders("private"),
    "Set-Cookie": `${INVITE_COOKIE}=${encodeURIComponent(code)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`,
    Location: "/login",
  });
  res.end();
}

/** The first account's setup link: as join(), for the setup code. */
async function setupLink(d: AccountsHttp, req: IncomingMessage, res: ServerResponse, code: string) {
  if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "method not allowed" });
  if ((await d.accounts.userCount()) !== 0 || !d.setup.matches(code)) {
    if (/\btext\/html\b/.test(req.headers.accept ?? "")) {
      res.writeHead(302, { ...isolation, ...cacheHeaders("private"), Location: "/login?error=setup_invalid" });
      return res.end();
    }
    return json(res, 404, { error: "this setup link isn't valid: the server's first account exists already, or the code is wrong" });
  }
  const secure = d.publicUrl?.startsWith("https:") ? "; Secure" : "";
  res.writeHead(302, {
    ...isolation,
    ...cacheHeaders("private"),
    "Set-Cookie": `${SETUP_COOKIE}=${encodeURIComponent(code)}; Path=/; Max-Age=86400; HttpOnly; SameSite=Lax${secure}`,
    Location: "/login",
  });
  res.end();
}

async function invites(d: AccountsHttp, req: IncomingMessage, res: ServerResponse, parts: string[]) {
  const s = await d.auth.session(req);
  if (!s) return json(res, 401, { error: "sign in first" });
  if ((s.user as { role?: string | null }).role !== "admin") return json(res, 403, { error: "only a server admin can manage invites" });
  if (parts.length === 2 && req.method === "GET") return json(res, 200, await d.accounts.invites());
  if (parts.length === 2 && req.method === "POST") {
    const b = await readJson(req);
    const uses = b.uses === undefined ? 1 : Number(b.uses);
    const days = b.days === undefined ? 14 : Number(b.days);
    const note = typeof b.note === "string" ? b.note.slice(0, 200) : null;
    let made;
    try {
      made = await d.accounts.createInvite({ createdBy: s.user.id, uses, days, note });
    } catch (e) {
      return json(res, 400, { error: (e as Error).message });
    }
    return json(res, 201, { invite: made.invite, code: made.code, url: d.publicUrl ? `${d.publicUrl}/join/${made.code}` : null });
  }
  if (parts.length === 3 && req.method === "DELETE")
    return (await d.accounts.deleteInvite(parts[2])) ? json(res, 200, { deleted: parts[2] }) : json(res, 404, { error: "no such invite" });
  return json(res, 405, { error: "method not allowed" });
}
