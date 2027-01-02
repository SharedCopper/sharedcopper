// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The server's own account routes, beside better-auth's /api/auth/* (auth.ts):
//
//   GET /join/<code>      a share link's page (repo-share.ts), or an invite's link: keeps the code in an HttpOnly cookie that only a sign-up reads
//                         (auth.ts INVITE_COOKIE), then goes to the sign-in page (/login), where the sign-up is.
//                         404 for a code that's used up, expired or unknown; a browser goes to
//                         /login?error=invite_invalid instead, which says so
//   GET /setup/<code>     the first account's setup link (auth.ts SetupCode, printed in the server's log while it has
//                         no users): as /join, the code kept in an HttpOnly cookie (SETUP_COOKIE) for the first
//                         sign-up; a wrong code, or a server with users, is /login?error=setup_invalid (a 404)
//   /api/invites          server admins only: GET (the invites, without codes), POST {uses?, days?, note?}
//                         -> 201 {invite, code, url}, PATCH /api/invites/<id> {expiresAt: ms} -> the invite,
//                         DELETE /api/invites/<id>, DELETE /api/invites?group=used|expired|inactive|all
//                         (inactive: used up or expired) -> {deleted: <how many>}
//   GET /api/sign-in-methods                what the sign-in page offers (SignInMethods)
//   GET /api/me                             who is signed in, their orgs and open invitations (Me): a session or
//                                           a token (Authorization: Bearer scp_...), as every route here but
//                                           /api/invites and invitations (better-auth's need a session)
//   GET /api/me/tokens                      the settings of the viewer's API tokens that have any ({<key id>: Settings})
//   PATCH /api/me/tokens/<key id>           {settings}: one of their tokens' settings (agentReview); a session only
//   GET /api/me/apps                        the apps they let act for them over OAuth (ConnectedApp[]: MCP clients)
//   PATCH /api/me/apps                      {clientId, settings}: one app's settings (agentReview); a session only
//   DELETE /api/me/apps                     {clientId}: disconnect it (its tokens stop working; a session only)
//   POST /api/orgs                          {name, slug?} -> 201 a new shared org (OrgSummary + url), its maker
//                                           its owner (the slug from the name when left out; 409 when taken)
//   GET /api/orgs/<slug>                    an org's page (OrgPage): the repos the viewer can read; for members,
//                                           its members; for owners, its open invitations. 404 for an org the
//                                           viewer isn't in and can read nothing of (as a private repo)
//   POST /api/orgs/<slug>/invitations       owners: {handle, role} invites that user (better-auth's invitation,
//                                           to their account's email; they accept it from their home page)
//   POST /api/orgs/<slug>/folders           {name, slug?, parent?} -> 201 a new folder (FolderEntry), in folder
//                                           `parent` (its path in the org; none: the top level), for who can make
//                                           repos there (plans/orgs-and-folders.md)
//   GET /api/folders/<org>/<folder path>    a folder's page (FolderPage): the folders and repos in it the viewer may
//                                           see, its own members (for who has a role there). 404 as for an org
//   PATCH /api/folders/<org>/<folder path>  its owners: {name?, slug?, parent?, settings?}: a new slug or parent
//                                           moves it (in its org), and its old paths redirect
//   DELETE /api/folders/<org>/<folder path> its owners: an empty folder (its trashed repos go up to its parent)
//   PUT|DELETE /api/folders/<org>/<folder path>/-/members/<handle>   its owners: {role} adds that user to the
//                                           folder's own members, or changes their role; DELETE removes them
//                                           (anyone may remove themselves)
//   POST /api/orgs/<slug>/aliases           server admins: {slug} gives the org another name (an alias: its URLs go
//                                           to the main slug), answering its owners' request for it if they made
//                                           one; 409 when taken. -> 201 {slug, aliases, aliasRequests}
//   DELETE /api/orgs/<slug>/aliases/<alias> owners: the alias goes (its name is free again)
//   POST /api/orgs/<slug>/aliases/<alias>/main  owners: the alias becomes the main slug, the main slug an alias
//   POST /api/orgs/<slug>/alias-requests    owners: {slug} asks the server admins for that name (it isn't held);
//                                           409 when taken or asked for already -> 201
//   DELETE /api/orgs/<slug>/alias-requests/<name>  owners cancel a request, server admins decline it
//                                           (each of these -> {slug, aliases, aliasRequests})
//   GET /api/admin/alias-requests           server admins: every org's waiting requests (AliasRequest[])
//   GET /api/orgs/<slug>/usage              members (and server admins): what the org uses of its quotas (OrgUsage,
//                                           quotas.ts); server admins also see the limits without its own
//                                           (`base`) and its own (`override`)
//   PUT /api/orgs/<slug>/quota              server admins: {limits: {privateRepos?, storageBytes?, jobMinutes?,
//                                           openDocs?}} sets the org's own limits over the server's QUOTAS (a number,
//                                           or null: no limit; a key left out: the server's), {limits: null} removes
//                                           them -> OrgUsage
//   PUT /api/orgs/<slug>/ai-training        server admins, on a server with terms (TERMS_DIR): {aiTraining} whether
//                                           the org's private repos may train the operator's AI (off: a paid plan's,
//                                           or by agreement; its owners can't change it) -> {aiTraining}
//   (<slug> may be any of the org's names; GET /api/orgs/<slug> answers with the main one, and its aliases)
//
// The pages change the rest through better-auth itself (/api/auth/organization/*: roles, removals, settings,
// accepting; /api/auth/passkey/*, /api/auth/api-key/*, linked accounts).
//
// Every response here is class `private` (http.ts): about the session or a secret.

import type { IncomingMessage, ServerResponse } from "node:http";
import { fromNodeHeaders } from "better-auth/node";
import type { AliasRequest, FolderEntry, FolderPage, Me, OrgPage, OrgSummary, OrgUsage, QuotaLimits, SignInMethods } from "../../app/src/account-types.ts";
import { atLeast, type Access, type AccessScope, type Viewer } from "./access.ts";
import { folderSettingChecks, INVITE_GROUPS, type AccountsDb, type Folder, type FolderTree } from "./accounts-db.ts";
import { joinRepo } from "./repo-share.ts";
import { INVITE_COOKIE, SETUP_COOKIE, type Auth, type OrgRole, type SetupCode } from "./auth.ts";
import { bad, cacheHeaders, isolation, json, readJson } from "./http.ts";
import { folderAt, repoSummaries } from "./repo-http.ts";
import { pickLimits, type Quotas } from "./quotas.ts";
import type { Terms } from "./terms.ts";
import { SlugError, slugProblem } from "./slugs.ts";

export interface AccountsHttp {
  auth: Auth;
  accounts: AccountsDb;
  access: Access;
  /** A repo's thumbnail's URL (thumbnails.ts: its project's), or null. */
  thumbnailOf(repo: string): string | null;
  /** PUBLIC_URL: invite links, and whether the cookie is Secure. */
  publicUrl: string | null;
  /** The first account's setup code (auth.ts). */
  setup: SetupCode;
  /** An org's paths or inherited roles changed (a folder moved or renamed): purge its repos from the edge, and check
   *  its open documents' connections again (main.ts; may throw when the purge fails). */
  orgChanged(orgId: string): Promise<void>;
  /** Who may read or edit some repos changed (a folder's members): their open documents' connections are checked
   *  again (main.ts accessChanged). */
  accessChanged(scope: AccessScope): Promise<void>;
  /** The usage quotas (quotas.ts). */
  quotas: Quotas;
  /** The server's terms (terms.ts; TERMS_DIR), or null without them. */
  terms: Terms | null;
  /** The path of the repo that people without a project can look around in (SAMPLE_PROJECT), or null. */
  sample: string | null;
}

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** Answer @a req if it is one of these routes (@a parts: its path's segments); whether it was. */
export async function accountsRoute(d: AccountsHttp, req: IncomingMessage, res: ServerResponse, parts: string[]): Promise<boolean> {
  if (parts[0] === "join" && parts.length === 2) {
    // (A share link's page is the app's: main.ts serves it. It says so too when someone signed in has a dead link)
    if ((await d.accounts.repoLinkOf(parts[1])) !== null) return false;
    if ((await d.accounts.validInvite(parts[1])) === null && (await d.auth.requestViewer(req)) !== null) return false;
    await join(d, req, res, parts[1]);
    return true;
  }
  if (parts[0] === "api" && parts[1] === "join" && parts.length === 3) {
    await joinRepo(d, req, res, parts[2]);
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
  if (parts[0] === "api" && parts[1] === "me" && parts[2] === "tokens" && parts.length <= 4) {
    await tokenSettingsRoute(d, req, res, parts[3] ?? null);
    return true;
  }
  if (parts[0] === "api" && parts[1] === "me" && parts[2] === "apps" && parts.length === 3) {
    await appsRoute(d, req, res);
    return true;
  }
  if (parts[0] === "api" && parts[1] === "orgs" && parts.length === 2) {
    if (req.method !== "POST") json(res, 405, { error: "method not allowed" });
    else await createOrg(d, req, res);
    return true;
  }
  if (parts[0] === "api" && parts[1] === "orgs" && parts.length === 4 && parts[3] === "folders") {
    await createFolder(d, req, res, parts[2]);
    return true;
  }
  if (parts[0] === "api" && parts[1] === "folders" && parts.length >= 4) {
    await folderApi(d, req, res, parts.slice(2));
    return true;
  }
  if (parts[0] === "api" && parts[1] === "orgs" && (parts.length === 3 || (parts.length === 4 && parts[3] === "invitations"))) {
    await org(d, req, res, parts[2], parts[3] ?? null);
    return true;
  }
  if (parts[0] === "api" && parts[1] === "orgs" && (parts[3] === "aliases" || parts[3] === "alias-requests") && parts.length >= 4 && parts.length <= 6) {
    await orgAliases(d, req, res, parts[2], parts[3], parts.slice(4));
    return true;
  }
  if (parts[0] === "api" && parts[1] === "admin" && parts[2] === "alias-requests" && parts.length === 3) {
    await aliasRequestsAdmin(d, req, res);
    return true;
  }
  if (parts[0] === "api" && parts[1] === "orgs" && parts.length === 4 && (parts[3] === "usage" || parts[3] === "quota")) {
    await orgUsage(d, req, res, parts[2], parts[3]);
    return true;
  }
  if (parts[0] === "api" && parts[1] === "orgs" && parts.length === 4 && parts[3] === "ai-training") {
    await orgAiTraining(d, req, res, parts[2]);
    return true;
  }
  return false;
}

/** The value of cookie @a name in @a req, or null. */
export function cookie(req: IncomingMessage, name: string): string | null {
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
  if (!v) return json(res, 200, { user: null, orgs: [], folders: [], invitations: [], publicRepos: d.access.publicRepos, sample: d.sample, terms: d.terms !== null, termsAccepted: null } satisfies Me);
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
    folders: (await d.accounts.userFolders(v.userId)).map((f) => ({ id: f.id, org: f.org, orgName: f.orgName, path: f.path, name: f.name, role: f.role, url: `/${encodePath(`${f.org}/${f.path}`)}` })),
    invitations: await d.accounts.userInvitations(v.userId),
    publicRepos: d.access.publicRepos,
    sample: d.sample,
    terms: d.terms !== null,
    termsAccepted: d.terms ? await d.terms.accepted(v.userId) : null,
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
  // Its top level: the repos and folders there the viewer may see (what's in a folder is on the folder's page)
  const top = await d.accounts.reposInFolder(o.id, null);
  const levels = await d.access.levels(viewer, top);
  const readable = top.filter((r) => levels.get(r.id) !== null);
  const folders = await visibleFolders(d, viewer, o, await d.accounts.folderTree(o.id), null);
  // An org the viewer has no part in and can see nothing of: as a private repo, it isn't there for them
  if (!role && !viewer?.admin && !readable.length && !folders.length) return json(res, 404, { error: `no organization ${slug}` });
  const body: OrgPage = {
    org: {
      id: o.id,
      slug: o.slug,
      aliases: await d.accounts.orgAliases(o.id),
      aliasRequests: role === "owner" || viewer?.admin ? await d.accounts.orgAliasRequests(o.id) : null,
      name: o.name,
      personal: o.personalOf !== null,
      allowPublicRepos: o.allowPublicRepos,
      defaultVisibility: o.defaultVisibility,
      agentReview: o.agentReview,
      aiTraining: d.terms ? o.aiTraining : null,
      aiAssistant: d.quotas.hasAi ? o.aiAssistant : null,
    },
    role,
    folders,
    repos: await repoSummaries(d.access, d.accounts, readable, d.thumbnailOf),
    members: role || viewer?.admin ? await d.accounts.orgMembers(o.id) : null,
    invitations: role === "owner" ? await d.accounts.orgInvitations(o.id) : null,
    publicRepos: d.access.publicRepos,
  };
  json(res, 200, body);
}

/** GET /api/orgs/<slug>/usage (its members, server admins) and PUT /api/orgs/<slug>/quota (server admins): an org's
 *  quotas, what it uses of them, and an admin's limits for it. */
async function orgUsage(d: AccountsHttp, req: IncomingMessage, res: ServerResponse, slug: string, what: "usage" | "quota") {
  const viewer = await d.auth.requestViewer(req);
  if (!viewer) return json(res, 401, { error: "sign in first (or send a token: Authorization: Bearer scp_...)" });
  const o = await d.accounts.orgBySlug(slug);
  const role = o ? await d.accounts.role(viewer.userId, o.id) : null;
  if (!o || (!role && !viewer.admin)) return json(res, 404, { error: `no organization ${slug}` });
  if (what === "usage" && req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "method not allowed" });
  if (what === "quota") {
    if (req.method !== "PUT") return json(res, 405, { error: "method not allowed" });
    if (!viewer.admin) return json(res, 403, { error: "only a server admin can change an organization's limits" });
    const b = await readJson(req);
    for (const k of Object.keys(b)) if (k !== "limits") return json(res, 400, { error: `unknown field ${JSON.stringify(k)} (limits)` });
    let limits: Partial<QuotaLimits> | null;
    try {
      limits = b.limits === null ? null : pickLimits(b.limits);
    } catch (e) {
      return json(res, 400, { error: (e as Error).message });
    }
    await d.quotas.setOverride(o.id, limits, viewer.userId);
  }
  const usage: OrgUsage = await d.quotas.usage(o.id);
  if (viewer.admin) {
    usage.base = await d.quotas.base(o.id);
    usage.override = await d.quotas.override(o.id);
  }
  json(res, 200, usage);
}

/** PUT /api/orgs/<slug>/ai-training (server admins): whether the org's private repos may train the operator's AI, where
 *  the server's terms reserve that (terms.ts). Its owners don't change it: it's off for a paid plan, or by agreement. */
async function orgAiTraining(d: AccountsHttp, req: IncomingMessage, res: ServerResponse, slug: string) {
  if (!d.terms) return json(res, 404, { error: "this server has no terms, so no AI training setting" });
  if (req.method !== "PUT") return json(res, 405, { error: "method not allowed" });
  const viewer = await d.auth.requestViewer(req);
  if (!viewer) return json(res, 401, { error: "sign in first (or send a token: Authorization: Bearer scp_...)" });
  const o = await d.accounts.orgBySlug(slug);
  const role = o ? await d.accounts.role(viewer.userId, o.id) : null;
  if (!o || (!role && !viewer.admin)) return json(res, 404, { error: `no organization ${slug}` });
  if (!viewer.admin) return json(res, 403, { error: "only a server admin can change an organization's AI training setting" });
  const b = await readJson(req);
  for (const k of Object.keys(b)) if (k !== "aiTraining") return json(res, 400, { error: `unknown field ${JSON.stringify(k)} (aiTraining)` });
  if (typeof b.aiTraining !== "boolean") return json(res, 400, { error: "aiTraining must be true or false" });
  await d.accounts.setOrgSettings(o.id, { aiTraining: b.aiTraining });
  json(res, 200, { aiTraining: b.aiTraining });
}

/** /api/orgs/<slug>/aliases[/<alias>[/main]] and /api/orgs/<slug>/alias-requests[/<name>]: an org's other names.
 *  A server admin adds one; its owners ask for one, and remove one or make it the main slug. */
async function orgAliases(d: AccountsHttp, req: IncomingMessage, res: ServerResponse, slug: string, what: "aliases" | "alias-requests", rest: string[]) {
  const viewer = await d.auth.requestViewer(req);
  if (!viewer) return json(res, 401, { error: "sign in first (or send a token: Authorization: Bearer scp_...)" });
  const o = await d.accounts.orgBySlug(slug);
  const role = o ? await d.accounts.role(viewer.userId, o.id) : null;
  if (!o || (!role && !viewer.admin)) return json(res, 404, { error: `no organization ${slug}` });
  if (role !== "owner" && !viewer.admin) return json(res, 403, { error: "only an owner of this organization or a server admin can change its names" });
  const [name, action] = rest;
  const answer = async (status: number, main = o.slug) => {
    await d.auth.hooks.orgChanged?.(o.id);
    json(res, status, { slug: main, aliases: await d.accounts.orgAliases(o.id), aliasRequests: await d.accounts.orgAliasRequests(o.id) });
  };
  try {
    if (rest.length === 0) {
      if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
      if (what === "aliases" && !viewer.admin) return json(res, 403, { error: "only a server admin can add a name directly: request it instead" });
      const b = await readJson(req);
      for (const k of Object.keys(b)) if (k !== "slug") return json(res, 400, { error: `unknown field ${JSON.stringify(k)} (slug)` });
      if (typeof b.slug !== "string") return json(res, 400, { error: `slug is required: the ${what === "aliases" ? "alias" : "name to request"}` });
      const wanted = b.slug.trim().toLowerCase();
      if (what === "aliases") await d.accounts.addOrgAlias(o.id, wanted);
      else await d.accounts.requestOrgAlias(o.id, wanted, viewer.userId);
      return await answer(201);
    }
    if (what === "alias-requests") {
      if (rest.length !== 1) return json(res, 404, { error: "unknown endpoint" });
      if (req.method !== "DELETE") return json(res, 405, { error: "method not allowed" });
      if (!(await d.accounts.dropOrgAliasRequest(o.id, name))) return json(res, 404, { error: `no pending request for "${name}" on ${o.slug}` });
      return await answer(200);
    }
    if (rest.length === 1) {
      if (req.method !== "DELETE") return json(res, 405, { error: "method not allowed" });
      if (!(await d.accounts.removeOrgAlias(o.id, name))) return json(res, 404, { error: `"${name}" isn't an alias for ${o.slug}` });
      return await answer(200);
    }
    if (action !== "main") return json(res, 404, { error: "unknown endpoint" });
    if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
    await d.accounts.makeOrgAliasMain(o.id, name);
    return await answer(200, name);
  } catch (e) {
    if (e instanceof SlugError) return json(res, /taken|already/.test(e.message) ? 409 : 400, { error: e.message });
    throw e;
  }
}

/** GET /api/admin/alias-requests: the names orgs' owners asked for, for the server admins (/admin/names). */
async function aliasRequestsAdmin(d: AccountsHttp, req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "method not allowed" });
  const viewer = await d.auth.requestViewer(req);
  // Anyone else: as if there were nothing here (the feedback admin API answers the same)
  if (!viewer?.admin) return json(res, 404, { error: "not found" });
  const body: AliasRequest[] = await d.accounts.allOrgAliasRequests();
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
  if (parts.length === 2 && req.method === "DELETE") {
    // (Named in the request, never assumed: a DELETE without a group deletes nothing)
    const asked = new URL(req.url ?? "/", "http://localhost").searchParams.get("group");
    const group = INVITE_GROUPS.find((g) => g === asked);
    if (!group) return json(res, 400, { error: `group must be one of ${INVITE_GROUPS.join(", ")}` });
    return json(res, 200, { deleted: await d.accounts.deleteInvites(group) });
  }
  if (parts.length === 3 && req.method === "PATCH") {
    const { expiresAt } = await readJson(req);
    if (typeof expiresAt !== "number") return json(res, 400, { error: "expiresAt must be a time in ms" });
    let changed;
    try {
      changed = await d.accounts.setInviteExpiry(parts[2], expiresAt);
    } catch (e) {
      return json(res, 400, { error: (e as Error).message });
    }
    return changed ? json(res, 200, changed) : json(res, 404, { error: "no such invite" });
  }
  if (parts.length === 3 && req.method === "DELETE")
    return (await d.accounts.deleteInvite(parts[2])) ? json(res, 200, { deleted: parts[2] }) : json(res, 404, { error: "no such invite" });
  return json(res, 405, { error: "method not allowed" });
}

// ---- Folders (plans/orgs-and-folders.md)

/** A folder as the lists show it. */
function folderEntry(org: { slug: string }, tree: FolderTree, f: Folder): FolderEntry {
  const path = tree.path(f.id);
  return { id: f.id, slug: f.slug, name: f.name, path, url: `/${encodePath(`${org.slug}/${path}`)}` };
}

/** The folders directly in @a parentId (null: the org's top level) that @a viewer may see (access.ts canSeeFolder). */
async function visibleFolders(d: AccountsHttp, viewer: Viewer | null, org: { id: string; slug: string }, tree: FolderTree, parentId: string | null) {
  const out: FolderEntry[] = [];
  for (const f of tree.children(parentId)) if (await d.access.canSeeFolder(viewer, org.id, tree, f.id)) out.push(folderEntry(org, tree, f));
  return out;
}

/** A role from a request's body: owner, editor or viewer; throws a 400 for anything else. */
function roleOf(v: unknown): OrgRole {
  if (!ROLES.includes(v as OrgRole)) throw bad(400, 'role must be "owner", "editor" or "viewer"');
  return v as OrgRole;
}

/** A folder's, repo's or token's settings from a PATCH by a viewer signed in @a via: each key checked
 *  (folderSettingChecks); throws a 400 for an unknown key or value. Agent review changes only from a signed-in
 *  session: an agent holding a token must not turn its own review off. */
export function settingsOf(v: unknown, via: Viewer["via"] | undefined, of: "repo" | null = null): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw bad(400, "settings must be an object of the settings to change (null unsets one)");
  const checks = folderSettingChecks as Record<string, (x: unknown) => string | null>;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    const check = checks[k];
    if (!check) throw bad(400, `unknown setting ${JSON.stringify(k)} (${Object.keys(checks).join(", ")})`);
    if (k === "agentReview" && via !== "session") throw bad(403, "agent review is changed from a signed-in session (the settings pages), not with a token");
    if (k === "checks" && of !== "repo") throw bad(400, "checks is a repository's setting");
    const p = x === null ? null : check(x);
    if (p) throw bad(400, `${k}: ${p}`);
    out[k] = x === null ? undefined : x;
  }
  return out;
}

/** GET /api/me/tokens (@a keyId null): the settings of the viewer's tokens that have any; PATCH /api/me/tokens/<key id>
 *  {settings}: one token's, from a signed-in session. */
async function tokenSettingsRoute(d: AccountsHttp, req: IncomingMessage, res: ServerResponse, keyId: string | null) {
  const viewer = await d.auth.requestViewer(req);
  if (!viewer) return json(res, 401, { error: "sign in first" });
  if (keyId === null) {
    if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "method not allowed" });
    return json(res, 200, Object.fromEntries(await d.accounts.userTokenSettings(viewer.userId)), cacheHeaders("private"));
  }
  if (req.method !== "PATCH") return json(res, 405, { error: "method not allowed" });
  const b = await readJson(req);
  for (const k of Object.keys(b)) if (k !== "settings") return json(res, 400, { error: `unknown field ${JSON.stringify(k)} (settings)` });
  const done = await d.accounts.updateTokenSettings(viewer.userId, keyId, settingsOf(b.settings, viewer.via));
  if (done === false) return json(res, 404, { error: `you have no token ${keyId}` });
  json(res, 200, done, cacheHeaders("private"));
}

/** /api/me/apps: the apps the viewer lets act for them over OAuth (GET), one's settings (PATCH {clientId, settings}),
 *  or disconnecting one (DELETE {clientId}). Changes need a signed-in session: an agent can't keep itself
 *  connected or turn its own review off. (The client id is a URL for most apps: it goes in the body.) */
async function appsRoute(d: AccountsHttp, req: IncomingMessage, res: ServerResponse) {
  const viewer = await d.auth.requestViewer(req);
  if (!viewer) return json(res, 401, { error: "sign in first" });
  if (req.method === "GET" || req.method === "HEAD") return json(res, 200, await d.accounts.connectedApps(viewer.userId), cacheHeaders("private"));
  if (req.method !== "PATCH" && req.method !== "DELETE") return json(res, 405, { error: "method not allowed" });
  if (viewer.via !== "session") return json(res, 403, { error: "connected apps are changed from a signed-in session (Settings), not with a token" });
  const b = await readJson(req);
  const allowed = req.method === "PATCH" ? ["clientId", "settings"] : ["clientId"];
  for (const k of Object.keys(b)) if (!allowed.includes(k)) return json(res, 400, { error: `unknown field ${JSON.stringify(k)} (${allowed.join(", ")})` });
  if (typeof b.clientId !== "string" || !b.clientId) return json(res, 400, { error: "clientId is required: the app's client id (GET /api/me/apps)" });
  if (req.method === "DELETE") {
    if (!(await d.accounts.disconnectApp(viewer.userId, b.clientId))) return json(res, 404, { error: "that app isn't connected to your account" });
    return json(res, 200, { disconnected: b.clientId });
  }
  const done = await d.accounts.updateAppSettings(viewer.userId, b.clientId, settingsOf(b.settings, viewer.via));
  if (done === false) return json(res, 404, { error: "that app isn't connected to your account" });
  json(res, 200, done, cacheHeaders("private"));
}

/** The edge and open documents after a folder moved or was renamed (the paths and inherited roles under it changed):
 *  null, or the 502 to answer when the edge purge failed (the change stands). */
async function folderMoved(d: AccountsHttp, orgId: string): Promise<string | null> {
  try {
    await d.orgChanged(orgId);
    return null;
  } catch (e) {
    return `saved, but the edge cache wasn't purged: it may serve the old paths' answers for a while (a minute). ${(e as Error).message}`;
  }
}

/** POST /api/orgs/<org>/folders {name, slug?, parent?}: a new folder (in folder `parent`, a path in the org; none: the
 *  top level), for who can make repos there. */
async function createFolder(d: AccountsHttp, req: IncomingMessage, res: ServerResponse, orgSlug: string) {
  if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
  const viewer = await d.auth.requestViewer(req);
  if (!viewer) return json(res, 401, { error: "sign in first (or send a token: Authorization: Bearer scp_...)" });
  const o = await d.accounts.orgBySlug(orgSlug);
  const b = await readJson(req);
  for (const k of Object.keys(b)) if (!["name", "slug", "parent"].includes(k)) return json(res, 400, { error: `unknown field ${JSON.stringify(k)} (name, slug, parent)` });
  if (b.parent !== undefined && b.parent !== null && typeof b.parent !== "string") return json(res, 400, { error: 'parent must be a folder\'s path in the organization ("a/b"), or "" for its top level' });
  const parentPath = typeof b.parent === "string" ? b.parent : "";
  const where = [orgSlug, parentPath].filter(Boolean).join("/");
  // (An org or folder the viewer can't make anything in, whether it exists or not: the same answer)
  const refused = () => json(res, 403, { error: `you can't make folders in ${where}: you need to be an editor or owner there` });
  if (!o) return refused();
  let parentId: string | null;
  try {
    parentId = await folderAt(d.accounts, o.id, parentPath, where);
  } catch {
    return refused();
  }
  if (!(await d.access.canCreateIn(viewer, o.id, parentId))) return refused();
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (!name) return json(res, 400, { error: "name is required: the folder's display name" });
  if (name.length > 100) return json(res, 400, { error: "name: at most 100 characters" });
  if (b.slug !== undefined && (typeof b.slug !== "string" || slugProblem(b.slug))) return json(res, 400, { error: `slug: ${typeof b.slug === "string" ? slugProblem(b.slug) : "must be a string"}` });
  let f: Folder;
  try {
    f = await d.accounts.createFolder({ orgId: o.id, parentId, name, slug: b.slug as string | undefined, createdBy: viewer.userId });
  } catch (e) {
    if (e instanceof SlugError) return json(res, 409, { error: e.message });
    throw e;
  }
  json(res, 201, folderEntry(o, await d.accounts.folderTree(o.id), f));
}

/** /api/folders/<org>/<folder path>[/-/members/<handle>]: a folder's page, its changes, its own members. */
async function folderApi(d: AccountsHttp, req: IncomingMessage, res: ServerResponse, segs: string[]) {
  const dash = segs.indexOf("-");
  const path = dash < 0 ? segs : segs.slice(0, dash);
  const extra = dash < 0 ? [] : segs.slice(dash + 1);
  const viewer = await d.auth.requestViewer(req);
  const found = await d.accounts.resolve(path);
  const shown = path.join("/");
  if (found?.kind !== "folder" || found.redirect === true || !(await d.access.canSeeFolder(viewer, found.org.id, found.tree, found.folder.id)))
    return json(res, 404, { error: `no folder ${shown}` });
  const { org, tree } = found;
  let folder = found.folder;
  const level = await d.access.folderLevel(viewer, org.id, folder.id, tree);
  const admin = atLeast(level, "admin");

  if (extra[0] === "members" && extra.length === 2) {
    if (req.method !== "PUT" && req.method !== "DELETE") return json(res, 405, { error: "method not allowed" });
    if (!viewer) return json(res, 401, { error: "sign in first" });
    const handle = extra[1].trim().replace(/^@/, "").toLowerCase();
    const who = await d.accounts.userByHandle(handle);
    // Anyone may leave a folder they're a member of; the rest is its owners' (of it, a folder above, or the org)
    const self = who?.id === viewer.userId;
    if (!admin && !(self && req.method === "DELETE")) return json(res, 403, { error: "only an owner of this folder (or a folder above it, or its organization) can change its members" });
    if (!who) return json(res, 404, { error: `nobody has the handle ${handle} here: they need an account first` });
    if (req.method === "DELETE") {
      if (!(await d.accounts.removeFolderMember(folder.id, who.id))) return json(res, 404, { error: `${handle} isn't a member of this folder (an organization's members are managed on its page)` });
    } else {
      const b = await readJson(req);
      await d.accounts.setFolderMember(folder.id, who.id, roleOf(b.role));
    }
    await d.accessChanged({ userId: who.id });
    return json(res, 200, { members: await d.accounts.folderMembers(folder.id) });
  }
  if (extra.length) return json(res, 404, { error: "unknown endpoint" });

  if (req.method === "DELETE") {
    if (!admin) return json(res, 403, { error: "only an owner can delete this folder" });
    try {
      await d.accounts.deleteFolder(folder.id);
    } catch (e) {
      if (e instanceof SlugError) return json(res, 409, { error: e.message });
      throw e;
    }
    await d.accessChanged({ orgId: org.id });
    return json(res, 200, { deleted: shown });
  }
  if (req.method === "PATCH") {
    if (!admin) return json(res, 403, { error: "only an owner can change this folder" });
    const b = await readJson(req);
    const keys = ["name", "slug", "parent", "settings"];
    for (const k of Object.keys(b)) if (!keys.includes(k)) return json(res, 400, { error: `unknown field ${JSON.stringify(k)} (${keys.join(", ")})` });
    if (b.name !== undefined && (typeof b.name !== "string" || !b.name.trim())) return json(res, 400, { error: "name must be a non-empty string" });
    if (b.slug !== undefined && (typeof b.slug !== "string" || slugProblem(b.slug))) return json(res, 400, { error: `slug: ${typeof b.slug === "string" ? slugProblem(b.slug) : "must be a string"}` });
    const settings = b.settings === undefined ? undefined : settingsOf(b.settings, viewer?.via);
    const move: { slug?: string; parentId?: string | null } = {};
    if (b.slug !== undefined) move.slug = b.slug as string;
    if (b.parent !== undefined) {
      if (b.parent !== null && typeof b.parent !== "string") return json(res, 400, { error: 'parent must be a folder\'s path in the organization ("a/b"), or "" or null for its top level' });
      const where = [org.slug, b.parent ?? ""].filter(Boolean).join("/");
      let parentId: string | null;
      try {
        parentId = await folderAt(d.accounts, org.id, (b.parent as string | null) ?? "", where);
      } catch {
        return json(res, 403, { error: `you can't move folders into ${where}: you need to be an editor or owner there` });
      }
      if (parentId !== folder.parentId && !(await d.access.canCreateIn(viewer, org.id, parentId)))
        return json(res, 403, { error: `you can't move folders into ${where}: you need to be an editor or owner there` });
      move.parentId = parentId;
    }
    const was = folder;
    try {
      if (move.slug !== undefined || move.parentId !== undefined) folder = await d.accounts.moveFolder(folder.id, move);
    } catch (e) {
      if (e instanceof SlugError) return json(res, 409, { error: e.message });
      throw e;
    }
    if (b.name !== undefined || settings !== undefined) folder = await d.accounts.updateFolder(folder.id, { name: b.name as string | undefined, settings });
    if (was.slug !== folder.slug || was.parentId !== folder.parentId) {
      const failed = await folderMoved(d, org.id);
      if (failed) return json(res, 502, { error: failed });
    }
  } else if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "method not allowed" });

  const now = await d.accounts.folderTree(org.id);
  const repos = await d.accounts.reposInFolder(org.id, folder.id);
  const levels = await d.access.levels(viewer, repos);
  const role = viewer ? await d.accounts.roleIn(viewer.userId, org.id, folder.id, now) : null;
  const body: FolderPage = {
    org: { id: org.id, slug: org.slug, name: org.name, personal: org.personalOf !== null },
    folder: { ...folderEntry(org, now, folder), settings: folder.settings },
    agentReviewInherited: [
      ...now
        .chain(folder.parentId)
        .filter((f) => f.settings.agentReview === "review")
        .map((f) => ({ level: "folder" as const, name: now.path(f.id) })),
      ...((await d.accounts.orgSettings(org.id))?.agentReview === "review" ? [{ level: "org" as const, name: org.slug }] : []),
    ],
    crumbs: now
      .chain(folder.parentId)
      .reverse()
      .map((f) => folderEntry(org, now, f)),
    role,
    folders: await visibleFolders(d, viewer, org, now, folder.id),
    repos: await repoSummaries(d.access, d.accounts, repos.filter((r) => levels.get(r.id)), d.thumbnailOf),
    members: role || viewer?.admin ? await d.accounts.folderMembers(folder.id) : null,
    publicRepos: d.access.publicRepos,
  };
  json(res, 200, body);
}
