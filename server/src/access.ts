// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Who may do what with a repo (plans/accounts-phase2.md step 5, "Visibility and caching"):
//
//   level     what it allows                                       who has it
//   read      pages, files, downloads, exports, history, git fetch  the org's viewers, editors and owners; server
//                                                                    admins; anyone, signed in or not, when the repo
//                                                                    is public (below)
//   write     edits (the WebSocket's ops and jobs), imports, version  editors and owners
//             names, git push, new repos in the org
//   admin     settings (visibility, mirror), deleting                 owners
//
// The role's `repo` statements (auth.ts roles) say which: owner → admin, editor → write, viewer → read. The role is
// the highest of the viewer's role in the repo's org and their own roles in its folder and the folders above it
// (plans/orgs-and-folders.md, GitLab's subgroups): a folder's members reach everything in it, and a folder role only
// ever raises an org role. Someone outside the org may be a folder's member, or a repo's: a repo's own members
// (added by its owners, or by a share link: repo-share.ts) are its editors and viewers, and reach that repo alone.
//
// A repo is public — readable signed out — only when every level allows it: the server (PUBLIC_REPOS=allow), its
// org (allowPublicRepos, owners set it; personal orgs too) and the repo itself (visibility "public"). Its data is
// then the same bytes for every viewer, cached at the edge (http.ts class `public`) and purged by tag
// (CachePurger) whenever any of the three changes.
//
// An organization's libraries (owned-libs.ts) are read by everyone with a role in it or in a folder of it, and by the
// editors of a repo of its, since every project there may use them, and changed by its editors and owners. A public repo doesn't make them public.
//
// Someone who can't read a repo gets the same 404 as for a repo that doesn't exist: names don't leak.

import { maxRole, type AccountsDb, type FolderTree, type Repo } from "./accounts-db.ts";
import { roles, type OrgRole } from "./auth.ts";

export type Level = "read" | "write" | "admin";
const RANK: Record<Level, number> = { read: 1, write: 2, admin: 3 };

/** The signed-in user behind a request (a session cookie, or a git token), or null when signed out. */
export interface Viewer {
  userId: string;
  name: string;
  /** A server admin (better-auth's admin plugin): reads everything. */
  admin: boolean;
  /** How they signed in: a session (the pages), an API token, or an app's OAuth access token (MCP only: mcp.ts). */
  via: "session" | "token" | "app";
  /** The API token's name, or the app's (via "app"): what an agent using it is called (mcp.ts). */
  tokenName?: string | null;
  /** The API token's id (via "token"): its settings (AccountsDb.tokenSettings). */
  tokenId?: string;
  /** The app's OAuth client id (via "app"): its settings (AccountsDb.appSettings). */
  appId?: string;
}

/**
 * Whose access may just have changed, for the open connections to be checked again (DocHost.recheck): a user's (a
 * role, a membership, a session, a ban), an org's members' and viewers' (its settings), a repo's (its visibility,
 * its org, the trash), or everyone's (an org deleted).
 */
export type AccessScope = { userId: string } | { orgId: string } | { repoId: string } | { all: true };

/** The level an org role gives (its `repo` statements). */
export function roleLevel(role: OrgRole): Level {
  const r = roles[role].statements.repo as readonly string[] | undefined;
  if (r?.includes("admin")) return "admin";
  if (r?.includes("write")) return "write";
  if (r?.includes("read")) return "read";
  throw new Error(`org role ${role} gives no access to repos`);
}

export const atLeast = (have: Level | null, need: Level) => have !== null && RANK[have] >= RANK[need];

/** PUBLIC_REPOS: allow or deny (required with a data dir: main.ts). */
export function publicReposPolicy(value: string | undefined): boolean {
  if (value === "allow") return true;
  if (value === "deny") return false;
  throw new Error(`PUBLIC_REPOS must be "allow" (repos may be public: readable signed out, cached at the edge) or "deny" (got ${JSON.stringify(value)})`);
}

export class Access {
  readonly accounts: AccountsDb;
  /** PUBLIC_REPOS=allow */
  readonly publicRepos: boolean;

  constructor(accounts: AccountsDb, opts: { publicRepos: boolean }) {
    this.accounts = accounts;
    this.publicRepos = opts.publicRepos;
  }

  /** Whether @a repo can be read signed out: the server, its org and the repo all allow it. */
  async isPublic(repo: Repo): Promise<boolean> {
    if (!this.publicRepos || repo.visibility !== "public") return false;
    return (await this.accounts.orgSettings(repo.orgId))?.allowPublicRepos ?? false;
  }

  /** What @a viewer may do with @a repo (null: nothing, not even know it exists). */
  async level(viewer: Viewer | null, repo: Repo): Promise<Level | null> {
    let level: Level | null = null;
    if (viewer) {
      const role = maxRole(await this.accounts.roleIn(viewer.userId, repo.orgId, repo.folderId), await this.accounts.repoRole(viewer.userId, repo.id));
      if (role) level = roleLevel(role);
      if (viewer.admin && !level) level = "read";
    }
    if (!level && (await this.isPublic(repo))) level = "read";
    return level;
  }

  async can(viewer: Viewer | null, repo: Repo, need: Level): Promise<boolean> {
    return atLeast(await this.level(viewer, repo), need);
  }

  /** What @a viewer may do in folder @a folderId of org @a orgId (null: its top level), by their role there (org and
   *  folders above it; server admins read): null, no role. Public repos inside don't count: see what's readable. */
  async folderLevel(viewer: Viewer | null, orgId: string, folderId: string | null, tree?: FolderTree): Promise<Level | null> {
    if (!viewer) return null;
    const role = await this.accounts.roleIn(viewer.userId, orgId, folderId, tree);
    return role ? roleLevel(role) : viewer.admin ? "read" : null;
  }

  /** What @a viewer may do with the libraries of org @a orgId. */
  async librariesLevel(viewer: Viewer | null, orgId: string): Promise<Level | null> {
    const level = await this.folderLevel(viewer, orgId, null);
    if (!viewer || level) return level;
    const { byId } = await this.accounts.folderTree(orgId);
    if ([...(await this.accounts.folderMemberships(viewer.userId)).keys()].some((f) => byId.has(f))) return "read";
    const edits = [...(await this.accounts.repoMemberships(viewer.userId))].filter(([, role]) => role === "editor").map(([id]) => id);
    return [...(await this.accounts.repos(edits)).values()].some((r) => r.orgId === orgId) ? "read" : null;
  }

  /**
   * Whether @a viewer may see folder @a folderId of org @a orgId (its page, its name in a list): they have a role there
   * (in the org, or in it or a folder above it), they're a member of a folder inside it (they pass through it to get
   * there), they're a server admin, or a repo inside it is one they can read (a public one, or one of their own). Otherwise it isn't there
   * for them: the same 404 as no folder.
   */
  async canSeeFolder(viewer: Viewer | null, orgId: string, tree: FolderTree, folderId: string): Promise<boolean> {
    if (await this.folderLevel(viewer, orgId, folderId, tree)) return true;
    const inside = [folderId, ...tree.descendants(folderId).map((f) => f.id)];
    if (viewer) {
      const mine = await this.accounts.folderMemberships(viewer.userId);
      if (inside.some((id) => mine.has(id))) return true;
    }
    if (!this.publicRepos && !(viewer && (await this.accounts.repoMemberships(viewer.userId)).size)) return false;
    const repos = await this.accounts.reposInFolders(orgId, inside);
    const levels = await this.levels(viewer, repos);
    return repos.some((r) => levels.get(r.id));
  }

  /** level() of each of @a repos at once (a list: three membership queries, then one folders and one settings query
   *  per org). */
  async levels(viewer: Viewer | null, repos: Iterable<Repo>): Promise<Map<string, Level | null>> {
    const roles = viewer ? await this.accounts.memberships(viewer.userId) : new Map<string, OrgRole>();
    const folderRoles = viewer ? await this.accounts.folderMemberships(viewer.userId) : new Map<string, OrgRole>();
    const repoRoles = viewer ? await this.accounts.repoMemberships(viewer.userId) : new Map<string, OrgRole>();
    const trees = new Map<string, FolderTree>();
    const allows = new Map<string, boolean>();
    const out = new Map<string, Level | null>();
    for (const repo of repos) {
      let role = maxRole(roles.get(repo.orgId) ?? null, repoRoles.get(repo.id) ?? null);
      if (folderRoles.size && repo.folderId && role !== "owner") {
        if (!trees.has(repo.orgId)) trees.set(repo.orgId, await this.accounts.folderTree(repo.orgId));
        for (const f of trees.get(repo.orgId)!.chain(repo.folderId)) role = maxRole(role, folderRoles.get(f.id) ?? null);
      }
      let level: Level | null = role ? roleLevel(role) : viewer?.admin ? "read" : null;
      if (!level && this.publicRepos && repo.visibility === "public") {
        if (!allows.has(repo.orgId)) allows.set(repo.orgId, (await this.accounts.orgSettings(repo.orgId))?.allowPublicRepos ?? false);
        if (allows.get(repo.orgId)) level = "read";
      }
      out.set(repo.id, level);
    }
    return out;
  }

  /** Whether @a viewer may make repos and folders in folder @a folderId of org @a orgId (null: its top level): an
   *  editor or owner there (of the org, or of that folder or one above it). */
  async canCreateIn(viewer: Viewer | null, orgId: string, folderId: string | null = null): Promise<boolean> {
    if (!viewer) return false;
    const role = await this.accounts.roleIn(viewer.userId, orgId, folderId);
    return role !== null && atLeast(roleLevel(role), "write");
  }
}

// ---- The edge cache

/** Drops cached responses by their Cache-Tag (repo-<id>, org-<id>: http.ts) when who may read them changes. */
export interface CachePurger {
  readonly name: string;
  purge(tags: string[]): Promise<void>;
}

/** No edge cache in front of this server (CACHE_PURGE=none): nothing to purge. */
export class NoCachePurger implements CachePurger {
  readonly name = "none";
  async purge(): Promise<void> {}
}

/**
 * Cloudflare (CACHE_PURGE=cloudflare): POST /zones/<zone>/purge_cache {tags}, with an API token scoped to
 * Zone › Cache Purge on the app's zone. Purge by tag is on every plan since 2025-04-01
 * (https://developers.cloudflare.com/changelog/post/2025-04-01-purge-for-all/), at most 100 tags a request; the
 * Free plan allows 5 such requests a minute (https://developers.cloudflare.com/cache/how-to/purge-cache/), so a
 * refused request (429) is retried after the time Cloudflare asks for. A purge that still fails throws: the
 * change stands, and the caller says the edge may serve the old answer until it expires (s-maxage 60 s, or a
 * year for a pinned file).
 */
export class CloudflareCachePurger implements CachePurger {
  readonly name = "cloudflare";
  private readonly url: string;
  private readonly token: string;
  private readonly tries: number;

  constructor(opts: { zoneId: string; token: string; apiUrl?: string; tries?: number }) {
    if (!/^[0-9a-f]{32}$/.test(opts.zoneId)) throw new Error(`CLOUDFLARE_ZONE_ID must be the zone's 32-hex-digit id (got ${JSON.stringify(opts.zoneId)})`);
    if (!opts.token) throw new Error("CLOUDFLARE_API_TOKEN is required with CACHE_PURGE=cloudflare");
    this.url = `${(opts.apiUrl ?? "https://api.cloudflare.com/client/v4").replace(/\/+$/, "")}/zones/${opts.zoneId}/purge_cache`;
    this.token = opts.token;
    this.tries = opts.tries ?? 4;
  }

  async purge(tags: string[]): Promise<void> {
    const unique = [...new Set(tags)];
    for (let i = 0; i < unique.length; i += 100) await this.purgeSome(unique.slice(i, i + 100));
  }

  private async purgeSome(tags: string[]) {
    let last = "";
    for (let attempt = 1; attempt <= this.tries; attempt++) {
      const r = await fetch(this.url, {
        method: "POST",
        headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
        body: JSON.stringify({ tags }),
      });
      const body = (await r.json().catch(() => null)) as { success?: boolean; errors?: { message?: string }[] } | null;
      if (r.ok && body?.success) return;
      last = `${r.status} ${body?.errors?.map((e) => e.message).join("; ") || r.statusText}`;
      if (r.status !== 429 && r.status < 500) break;
      const wait = Math.min(60, Number(r.headers.get("retry-after")) || 2 ** attempt);
      await new Promise((ok) => setTimeout(ok, wait * 1000));
    }
    throw new Error(`Cloudflare refused to purge the cache tags ${tags.join(", ")}: ${last}`);
  }
}

/** CACHE_PURGE and its settings (required when PUBLIC_REPOS=allow; without public repos nothing is cached per repo). */
export function cachePurgerFromEnv(env: Record<string, string | undefined>, publicRepos: boolean): CachePurger {
  const kind = env.CACHE_PURGE;
  if (!publicRepos) {
    if (kind && kind !== "none") throw new Error(`CACHE_PURGE=${kind} needs PUBLIC_REPOS=allow: with no public repos, nothing is cached at the edge per repo`);
    return new NoCachePurger();
  }
  if (kind === "none") return new NoCachePurger();
  if (kind === "cloudflare")
    return new CloudflareCachePurger({ zoneId: env.CLOUDFLARE_ZONE_ID ?? "", token: env.CLOUDFLARE_API_TOKEN ?? "", apiUrl: env.CLOUDFLARE_API_URL || undefined });
  throw new Error(`CACHE_PURGE must be "cloudflare" (an edge cache in front: purge it when a repo's visibility changes) or "none" with PUBLIC_REPOS=allow (got ${JSON.stringify(kind)})`);
}
