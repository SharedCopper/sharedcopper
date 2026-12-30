// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sharing one repo (plans/parity.md P2): its own members, and the links that make people members.
//
//   GET /api/repos/<repo path>/-/members            its owners: {members, links} (RepoShare)
//   PUT /api/repos/<repo path>/-/members/<handle>   its owners: {role: "viewer" | "editor"}: adds that user, or changes
//                                                   their role -> RepoShare
//   DELETE /api/repos/<repo path>/-/members/<handle>   its owners, or that member leaving -> RepoShare, or {left: true}
//   POST /api/repos/<repo path>/-/links             its owners, signed in (no token): {role, days: 1-365 | null,
//                                                   maxUses: 1-1000 | null} -> 201 {link, path, ...RepoShare}. The path is
//                                                   shown once: only its code's hash is kept
//   DELETE /api/repos/<repo path>/-/links/<id>      its owners: nobody else joins with it; who did stays -> RepoShare
//   GET /api/join/<code>    what the link opens, for whoever has it (JoinInfo): its page is /join/<code>. Nothing changes,
//                           so a chat's link preview uses nothing up
//   POST /api/join/<code>   signed in: join -> {url}. Someone who has that access already uses nothing up
//
// Someone new needs an account first, by the server's own sign-up rules (SIGNUP).

import type { IncomingMessage, ServerResponse } from "node:http";
import type { JoinInfo, RepoShare } from "../../app/src/account-types.ts";
import { repoBase } from "../../app/src/repo-urls.ts";
import { atLeast, type Level, type Viewer } from "./access.ts";
import type { AccountsHttp } from "./accounts-http.ts";
import { linkOpen, REPO_ROLES, type AccountsDb, type Repo, type RepoRole } from "./accounts-db.ts";
import { bad, cacheHeaders, json, readJson } from "./http.ts";
import type { RepoHttp } from "./repo-http.ts";

const NEEDS: Record<RepoRole, Level> = { viewer: "read", editor: "write" };

function roleOf(raw: unknown): RepoRole {
  if (!REPO_ROLES.includes(raw as RepoRole)) throw bad(400, 'role must be "viewer" or "editor" (its owners are its organization\'s and folders\')');
  return raw as RepoRole;
}

/** A whole number from 1 to @a max, or null for no limit. */
function limitOf(raw: unknown, name: string, max: number): number | null {
  if (raw === null) return null;
  if (!Number.isInteger(raw) || (raw as number) < 1 || (raw as number) > max) throw bad(400, `${name} must be a whole number from 1 to ${max}, or null for no limit`);
  return raw as number;
}

const shareOf = async (accounts: AccountsDb, repo: Repo): Promise<RepoShare> => ({
  members: await accounts.repoMembers(repo.id),
  links: (await accounts.repoLinks(repo.id)).map((l) => ({ id: l.id, role: l.role, createdAt: l.createdAt, expiresAt: l.expiresAt, maxUses: l.maxUses, uses: l.uses, open: linkOpen(l) })),
});

/** /api/repos/<repo path>/-/<path> for @a path "members[/<handle>]" and "links[/<id>]"; false: not one of these. */
export async function repoShare(
  d: RepoHttp,
  req: IncomingMessage,
  res: ServerResponse,
  { repo, level, viewer }: { repo: Repo; level: Level; viewer: Viewer | null },
  path: string[],
): Promise<boolean> {
  const [what, id] = path;
  if ((what !== "members" && what !== "links") || path.length > 2) return false;
  const answer = async (extra: object = {}, status = 200) => json(res, status, { ...extra, ...(await shareOf(d.accounts, repo)) }, cacheHeaders("private"));
  if (!viewer) throw bad(401, "Sign in first.");
  const admin = atLeast(level, "admin");

  if (what === "members" && id !== undefined) {
    if (req.method !== "PUT" && req.method !== "DELETE") throw bad(405, "method not allowed");
    const handle = id.trim().replace(/^@/, "").toLowerCase();
    const who = await d.accounts.userByHandle(handle);
    const leaving = req.method === "DELETE" && who?.id === viewer.userId;
    if (!admin && !leaving) throw bad(403, "Only an owner can change who this project is shared with.");
    if (!who) throw bad(404, `Nobody has the handle @${handle} here. They need an account first.`);
    if (req.method === "DELETE") {
      if (!(await d.accounts.removeRepoMember(repo.id, who.id))) throw bad(404, `@${handle} isn't one of this project's own members.`);
    } else await d.accounts.setRepoMember(repo.id, who.id, roleOf((await readJson(req)).role));
    await d.accessChanged({ userId: who.id });
    if (admin) await answer();
    else json(res, 200, { left: true }, cacheHeaders("private"));
    return true;
  }

  if (!admin) throw bad(403, "Only an owner can see who this project is shared with.");
  if (what === "members") {
    if (req.method !== "GET" && req.method !== "HEAD") throw bad(405, "method not allowed");
    await answer();
    return true;
  }
  if (id !== undefined) {
    if (req.method !== "DELETE") throw bad(405, "method not allowed");
    if (!(await d.accounts.deleteRepoLink(repo.id, id))) throw bad(404, "That link is gone already.");
    await answer();
    return true;
  }
  if (req.method !== "POST") throw bad(405, "method not allowed");
  // (As an organization's invitations: a person's own act, not an agent's)
  if (viewer.via !== "session") throw bad(403, "making a share link needs a signed-in session (the project's page), not a token");
  const b = await readJson(req);
  const made = await d.accounts.createRepoLink(repo.id, { role: roleOf(b.role), createdBy: viewer.userId, days: limitOf(b.days, "days", 365), maxUses: limitOf(b.maxUses, "maxUses", 1000) });
  await answer({ link: made.link.id, path: `/join/${made.code}` }, 201);
  return true;
}

/** /api/join/<code>: what a share link opens, and joining. */
export async function joinRepo(d: AccountsHttp, req: IncomingMessage, res: ServerResponse, code: string) {
  const reading = req.method === "GET" || req.method === "HEAD";
  if (!reading && req.method !== "POST") throw bad(405, "method not allowed");
  const found = await d.accounts.repoLinkOf(code);
  if (!found) throw bad(404, "It was revoked, or it was never a link here. Ask whoever sent it for a new one.");
  const { link, repo, by } = found;
  const viewer = await d.auth.requestViewer(req);
  const path = (await d.accounts.repoNames([repo.id])).get(repo.id);
  if (!path) throw new Error(`repo ${repo.id} has no organization`);
  const url = repoBase(path.path);
  // (Whoever has this access already goes straight in, whatever became of the link)
  const has = atLeast(await d.access.level(viewer, repo), NEEDS[link.role]) && viewer !== null;
  const open = linkOpen(link);
  if (!has && !open) throw bad(410, link.maxUses !== null && link.uses >= link.maxUses ? "This link has been used up. Ask whoever sent it for a new one." : "This link has expired. Ask whoever sent it for a new one.");
  if (reading) {
    const org = await d.accounts.orgById(repo.orgId);
    const body: JoinInfo = { name: repo.name, org: org?.name ?? path.org, by, role: link.role, url: has ? url : null, signedIn: viewer !== null };
    return json(res, 200, body, cacheHeaders("private"));
  }
  if (!viewer) throw bad(401, "Sign in first.");
  if (viewer.via !== "session") throw bad(403, "joining with a link needs a signed-in session, not a token");
  if (!has) {
    if (!(await d.accounts.useRepoLink(link.id))) throw bad(410, "This link has just been used up. Ask whoever sent it for a new one.");
    await d.accounts.setRepoMember(repo.id, viewer.userId, link.role);
    await d.accessChanged({ userId: viewer.userId });
  }
  json(res, 200, { url }, cacheHeaders("private"));
}
