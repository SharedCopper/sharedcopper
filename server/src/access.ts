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
// The org role's `repo` statements (auth.ts roles) say which: owner → admin, editor → write, viewer → read. There
// are no per-repo collaborators yet (later: a repo_members table on top of the org's roles).
//
// A repo is public — readable signed out — only when every level allows it: the server (PUBLIC_REPOS=allow), its
// org (allowPublicRepos, owners set it; personal orgs too) and the repo itself (visibility "public"). Its data is
// then the same bytes for every viewer, cached at the edge (http.ts class `public`) and purged by tag
// (CachePurger) whenever any of the three changes.
//
// Someone who can't read a repo gets the same 404 as for a repo that doesn't exist: names don't leak.

import type { AccountsDb, Repo } from "./accounts-db.ts";
import { roles, type OrgRole } from "./auth.ts";

export type Level = "read" | "write" | "admin";
const RANK: Record<Level, number> = { read: 1, write: 2, admin: 3 };

/** The signed-in user behind a request (a session cookie, or a git token), or null when signed out. */
export interface Viewer {
  userId: string;
  name: string;
  /** A server admin (better-auth's admin plugin): reads everything. */
  admin: boolean;
  via: "session" | "token";
  /** The API token's name, signed in with one (what an agent using it is called: mcp.ts). */
  tokenName?: string | null;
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
      const role = await this.accounts.role(viewer.userId, repo.orgId);
      if (role) level = roleLevel(role);
      if (viewer.admin && !level) level = "read";
    }
    if (!level && (await this.isPublic(repo))) level = "read";
    return level;
  }

  async can(viewer: Viewer | null, repo: Repo, need: Level): Promise<boolean> {
    return atLeast(await this.level(viewer, repo), need);
  }

  /** level() of each of @a repos at once (a list: one membership query, one settings query per org). */
  async levels(viewer: Viewer | null, repos: Iterable<Repo>): Promise<Map<string, Level | null>> {
    const roles = viewer ? await this.accounts.memberships(viewer.userId) : new Map<string, OrgRole>();
    const allows = new Map<string, boolean>();
    const out = new Map<string, Level | null>();
    for (const repo of repos) {
      const role = roles.get(repo.orgId);
      let level: Level | null = role ? roleLevel(role) : viewer?.admin ? "read" : null;
      if (!level && this.publicRepos && repo.visibility === "public") {
        if (!allows.has(repo.orgId)) allows.set(repo.orgId, (await this.accounts.orgSettings(repo.orgId))?.allowPublicRepos ?? false);
        if (allows.get(repo.orgId)) level = "read";
      }
      out.set(repo.id, level);
    }
    return out;
  }

  /** Whether @a viewer may make repos in org @a orgId (an editor or owner there). */
  async canCreateIn(viewer: Viewer | null, orgId: string): Promise<boolean> {
    if (!viewer) return false;
    const role = await this.accounts.role(viewer.userId, orgId);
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
