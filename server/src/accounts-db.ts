// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The repository of global rows (plans/accounts-phase2.md "Decisions"): users, organizations and their
// members, repos, their old names (redirects) and their refs. Asynchronous, as Cloudflare D1 is (phase 4),
// though today's backend is the server's SQLite file through MetaDb's Drizzle database: every method awaits
// its statements, so a D1 backend changes this file and nothing that calls it. Per-document rows (KiCad
// projects, boards, the git mapping) stay with MetaDb, synchronous.
//
// better-auth reads and writes the same tables through its own adapter (auth.ts); this file holds what the
// server asks of them itself.

import { generateId } from "better-auth";
import { and, asc, count, desc, eq, gt, inArray, isNull, like, lt, lte, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { createHash, randomBytes } from "node:crypto";
import type { MetaDb } from "./db.ts";
import * as t from "./db/schema.ts";
import type { OrgRole } from "./auth.ts";
import type { CopiedFrom, FolderSettings } from "./db/schema.ts";
import { checkSlug, SlugError, slugProblem, toSlug } from "./slugs.ts";
import type { AliasRequest } from "../../app/src/account-types.ts";

export interface Org {
  id: string;
  slug: string;
  name: string;
  /** The user whose personal org this is, or null for a shared org. */
  personalOf: string | null;
}

/** An org's visibility settings (access.ts): whether its repos may be public, and a new repo's visibility. */
export interface OrgSettings {
  allowPublicRepos: boolean;
  defaultVisibility: RepoVisibility;
  /** "review": agents' edits in its repos wait for an editor (plans/mcp-agents.md step 5a). */
  agentReview: "review" | "live";
  /** Whether its private repos may be used to train the operator's AI features (terms.ts; plans/terms-of-service.md). */
  aiTraining: boolean;
  /** Whether the AI assistant may be used on its designs (ai/http.ts). */
  aiAssistant: boolean;
}

/** Where an agent's edit must wait for review (AccountsDb.agentReview): the levels that say so, nearest first. */
export interface AgentReviewRule {
  level: "token" | "app" | "repo" | "folder" | "org";
  /** The token's, app's, repo's, folder's (its path) or org's name, as the agent is told. */
  name: string;
}

/** An app someone let act for them over OAuth (an MCP client), as Settings -> Connected apps lists it. */
export interface ConnectedApp {
  /** Its OAuth client id (for a Client ID Metadata Document client, the document's URL). */
  clientId: string;
  name: string;
  /** Its home page and icon, as its metadata gives them. */
  uri: string | null;
  icon: string | null;
  /** When they first allowed it (ms). */
  since: number;
  settings: FolderSettings;
}

/** Who an agent is, for its review settings (AccountsDb.agentReview): the API token or the app it signed in with. */
export type AgentIdentity = { via: "token"; tokenId: string; name: string } | { via: "app"; userId: string; appId: string; name: string };

/** @a v's agent identity (its token or app), or null for a session. */
export function agentIdentity(v: { userId: string; via: string; tokenId?: string; appId?: string; tokenName?: string | null }): AgentIdentity | null {
  if (v.via === "token" && v.tokenId) return { via: "token", tokenId: v.tokenId, name: v.tokenName ?? "this token" };
  if (v.via === "app" && v.appId) return { via: "app", userId: v.userId, appId: v.appId, name: v.tokenName ?? v.appId };
  return null;
}

/** A sign-up invite, without its code. */
export interface Invite {
  id: string;
  createdBy: string | null;
  createdAt: number;
  expiresAt: number;
  usesLeft: number;
  note: string | null;
}

/** What a repo's own member may be: its owners are its organization's and folders'. */
export type RepoRole = "editor" | "viewer";
export const REPO_ROLES: readonly RepoRole[] = ["viewer", "editor"];

/** A repo's own member (repo_members), with their handle: their personal org's slug. */
export interface RepoMember {
  userId: string;
  name: string;
  handle: string | null;
  role: RepoRole;
  since: number;
}

/** A share link, without its code. */
export interface RepoLink {
  id: string;
  role: RepoRole;
  createdBy: string | null;
  createdAt: number;
  expiresAt: number | null;
  maxUses: number | null;
  uses: number;
}

/** Whether share link @a l still lets someone new in. */
export const linkOpen = (l: RepoLink) => (l.expiresAt === null || l.expiresAt > Date.now()) && (l.maxUses === null || l.uses < l.maxUses);

/** Which sign-up invites to delete together: no sign-ups left, past their expiry, either of those, or every one. */
export const INVITE_GROUPS = ["used", "expired", "inactive", "all"] as const;
export type InviteGroup = (typeof INVITE_GROUPS)[number];

const codeHash = (code: string) => createHash("sha256").update(code).digest("hex");

export type RepoVisibility = "public" | "private";
export type MirrorMergePolicy = "auto-disjoint" | "ff-only";

export interface Repo {
  id: string;
  orgId: string;
  /** The folder it's in, or null: the org's top level. */
  folderId: string | null;
  slug: string;
  name: string;
  description: string | null;
  visibility: RepoVisibility;
  defaultBranch: string;
  mirrorMergePolicy: MirrorMergePolicy;
  createdAt: number;
  createdBy: string | null;
  /** The trash folder holding it, or null. */
  trash: string | null;
  copiedFrom: CopiedFrom | null;
}

/** A repo's current names (repoNames). */
export interface RepoName {
  org: string;
  orgId: string;
  /** Its folder's path in the org ("": the top level). */
  folder: string;
  repo: string;
  /** "<org>[/<folder>]/<repo>": /<path> is its page. */
  path: string;
}

export interface RepoRef {
  /** e.g. refs/heads/master */
  refName: string;
  sha: string;
  kind: "branch" | "tag";
}

const repoColumns = {
  id: t.repos.id,
  orgId: t.repos.orgId,
  folderId: t.repos.folderId,
  slug: t.repos.slug,
  name: t.repos.name,
  description: t.repos.description,
  visibility: t.repos.visibility,
  defaultBranch: t.repos.defaultBranch,
  mirrorMergePolicy: t.repos.mirrorMergePolicy,
  createdAt: t.repos.createdAt,
  createdBy: t.repos.createdBy,
  trash: t.repos.trash,
  copiedFrom: t.repos.copiedFrom,
};

const orgColumns = {
  id: t.organization.id,
  slug: t.organization.slug,
  name: t.organization.name,
  personalOf: t.organization.personalOf,
  allowPublicRepos: t.organization.allowPublicRepos,
  defaultVisibility: t.organization.defaultVisibility,
  agentReview: t.organization.agentReview,
  aiTraining: t.organization.aiTraining,
  aiAssistant: t.organization.aiAssistant,
};

/** An org row with its settings (rows made before the columns had defaults: public repos allowed, new ones private). */
const orgRow = (r: { id: string; slug: string; name: string; personalOf: string | null; allowPublicRepos: boolean | null; defaultVisibility: string | null; agentReview: string | null; aiTraining: boolean | null; aiAssistant: boolean | null }): Org & OrgSettings => ({
  id: r.id,
  slug: r.slug,
  name: r.name,
  personalOf: r.personalOf,
  allowPublicRepos: r.allowPublicRepos ?? true,
  defaultVisibility: r.defaultVisibility === "public" ? "public" : "private",
  agentReview: r.agentReview === "review" ? "review" : "live",
  aiTraining: r.aiTraining ?? true,
  aiAssistant: r.aiAssistant ?? true,
});

/** The branch a new repo starts on: master, as SharedCopper's git remote serves (git.ts GIT_BRANCH). */
export const DEFAULT_BRANCH = "master";

/** How many names an org's owners may have waiting for a server admin at once. */
export const MAX_ALIAS_REQUESTS = 5;

// ---- Folders (plans/orgs-and-folders.md)

/** An org's folder: /<org>/<its path>; its repos and folders are under it. */
export interface Folder {
  id: string;
  orgId: string;
  /** The folder it's in, or null: the org's top level. */
  parentId: string | null;
  slug: string;
  name: string;
  settings: FolderSettings;
  createdAt: number;
  createdBy: string | null;
}

/**
 * How each folder setting (FolderSettings) is checked when it's set: why a value can't be it, or null. A feature that
 * adds a setting adds its check here (the type makes it). PATCH /api/folders/... {settings: {key: value}} sets them
 * (null unsets one: the folder above it, or the org, decides); a folder's chain (FolderTree.chain) gives the values
 * a repo inherits, nearest first.
 */
export const folderSettingChecks: { [K in keyof FolderSettings]-?: (value: unknown) => string | null } = {
  // (strictest wins: "live" would decide nothing, so a level either asks for review or is unset)
  agentReview: (v) => (v === "review" ? null : 'only "review" (null unsets it)'),
  checks: (v) => (v === "off" ? null : 'only "off" (null turns them on)'),
};

/** @a current with @a patch's keys set (a key set to undefined unset), or null when nothing is left. */
function patched(current: FolderSettings | null, patch: Record<string, unknown>): FolderSettings | null {
  const next: Record<string, unknown> = { ...current };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete next[k];
    else next[k] = v;
  }
  return Object.keys(next).length ? (next as FolderSettings) : null;
}

/** How deep folders nest: a folder has at most this many folders above it and itself. */
export const MAX_FOLDER_DEPTH = 10;

const folderColumns = {
  id: t.folders.id,
  orgId: t.folders.orgId,
  parentId: t.folders.parentId,
  slug: t.folders.slug,
  name: t.folders.name,
  settings: t.folders.settings,
  createdAt: t.folders.createdAt,
  createdBy: t.folders.createdBy,
};
const folderRow = (r: Omit<Folder, "settings"> & { settings: FolderSettings | null }): Folder => ({ ...r, settings: r.settings ?? {} });

const ROLE_RANK: Record<OrgRole, number> = { viewer: 1, editor: 2, owner: 3 };
/** The higher of two roles (null: none). */
export const maxRole = (a: OrgRole | null, b: OrgRole | null): OrgRole | null => (!a ? b : !b ? a : ROLE_RANK[a] >= ROLE_RANK[b] ? a : b);

/** An org's folders, for paths and what's inherited down them. */
export class FolderTree {
  readonly byId: Map<string, Folder>;
  private readonly kids = new Map<string, Folder[]>();

  constructor(folders: readonly Folder[]) {
    this.byId = new Map(folders.map((f) => [f.id, f]));
    for (const f of folders) {
      const k = f.parentId ?? "";
      if (!this.kids.has(k)) this.kids.set(k, []);
      this.kids.get(k)!.push(f);
    }
    for (const list of this.kids.values()) list.sort((a, b) => a.slug.localeCompare(b.slug));
  }

  /** Folder @a id and the folders above it, nearest first (none for null: the top level). */
  chain(id: string | null): Folder[] {
    const out: Folder[] = [];
    for (let f = id ? this.byId.get(id) : undefined; f; f = f.parentId ? this.byId.get(f.parentId) : undefined) {
      out.push(f);
      if (out.length > MAX_FOLDER_DEPTH + 1) throw new Error(`folder ${id} is in a cycle`);
    }
    return out;
  }

  /** Folder @a id's path in its org ("" for null: the top level), e.g. "customer/rev-b". */
  path(id: string | null): string {
    return this.chain(id)
      .reverse()
      .map((f) => f.slug)
      .join("/");
  }

  /** The folders directly in @a parentId (null: the top level), by slug. */
  children(parentId: string | null): Folder[] {
    return this.kids.get(parentId ?? "") ?? [];
  }

  child(parentId: string | null, slug: string): Folder | undefined {
    return this.children(parentId).find((f) => f.slug === slug);
  }

  /** The folders under @a id, at any depth (not itself). */
  descendants(id: string): Folder[] {
    const out: Folder[] = [];
    const walk = (p: string) => {
      for (const f of this.children(p)) {
        out.push(f);
        walk(f.id);
      }
    };
    walk(id);
    return out;
  }

  /** How many folder levels @a id's subtree has (1: no folders under it). */
  height(id: string): number {
    return 1 + Math.max(0, ...this.children(id).map((f) => this.height(f.id)));
  }
}

/** What a path (/<org>/<segments...>) names. `redirect`: an old path (a rename or move), which now names that. */
export type Resolved =
  | { kind: "org"; org: Org; redirect: false | "alias" }
  | { kind: "folder"; org: Org; folder: Folder; tree: FolderTree; redirect: boolean | "alias" }
  | { kind: "repo"; org: Org; repo: Repo; tree: FolderTree; rest: string[]; redirect: boolean | "alias" };

export class AccountsDb {
  private readonly db: MetaDb;

  constructor(db: MetaDb) {
    this.db = db;
  }

  /** For better-auth's adapter. */
  get drizzle() {
    return this.db.drizzle;
  }

  /** Whether an org has @a slug, as its main slug or an alias (one namespace). */
  async orgSlugTaken(slug: string): Promise<boolean> {
    return (await this.mainOrgSlug(slug)) !== null;
  }

  /** The main slug of the org @a slug names (itself, or an alias's org's), or null: no org. */
  async mainOrgSlug(slug: string): Promise<string | null> {
    const r = await this.db.drizzle.select({ slug: t.organization.slug }).from(t.organization).where(eq(t.organization.slug, slug)).get();
    if (r) return r.slug;
    const a = await this.db.drizzle
      .select({ slug: t.organization.slug })
      .from(t.orgSlugAliases)
      .innerJoin(t.organization, eq(t.organization.id, t.orgSlugAliases.orgId))
      .where(eq(t.orgSlugAliases.slug, slug))
      .get();
    return a?.slug ?? null;
  }

  /** The org @a slug names (its main slug or an alias), or null. */
  async orgBySlug(slug: string): Promise<Org | null> {
    const main = await this.mainOrgSlug(slug);
    if (main === null) return null;
    const r = await this.db.drizzle
      .select({ id: t.organization.id, slug: t.organization.slug, name: t.organization.name, personalOf: t.organization.personalOf })
      .from(t.organization)
      .where(eq(t.organization.slug, main))
      .get();
    return r ?? null;
  }

  // ---- Org aliases: an org's other slugs, sending their URLs to its main one

  /** Org @a orgId's aliases, by name. */
  async orgAliases(orgId: string): Promise<string[]> {
    const rows = await this.db.drizzle.select({ slug: t.orgSlugAliases.slug }).from(t.orgSlugAliases).where(eq(t.orgSlugAliases.orgId, orgId)).orderBy(asc(t.orgSlugAliases.slug)).all();
    return rows.map((r) => r.slug);
  }

  /** Give org @a orgId the alias @a slug (a server admin's call; it answers the org's request for it, if any). Throws
   *  SlugError when it can't name an org or is taken. */
  async addOrgAlias(orgId: string, slug: string): Promise<void> {
    checkSlug(slug);
    if (await this.orgSlugTaken(slug)) throw new SlugError(`"${slug}" is taken`);
    this.db.drizzle.transaction((tx) => {
      tx.insert(t.orgSlugAliases).values({ slug, orgId, createdAt: Date.now() }).run();
      tx.delete(t.orgAliasRequests).where(and(eq(t.orgAliasRequests.orgId, orgId), eq(t.orgAliasRequests.slug, slug))).run();
    });
  }

  // ---- Alias requests: an owner asks for another name, a server admin approves it (addOrgAlias) or declines it

  /** The names org @a orgId's owners asked for, waiting. */
  async orgAliasRequests(orgId: string): Promise<string[]> {
    const rows = await this.db.drizzle.select({ slug: t.orgAliasRequests.slug }).from(t.orgAliasRequests).where(eq(t.orgAliasRequests.orgId, orgId)).orderBy(asc(t.orgAliasRequests.slug)).all();
    return rows.map((r) => r.slug);
  }

  /** User @a userId asks for the name @a slug for org @a orgId. Throws SlugError when it can't name an org, is taken,
   *  was asked for already, or the org has MAX_ALIAS_REQUESTS waiting. */
  async requestOrgAlias(orgId: string, slug: string, userId: string): Promise<void> {
    checkSlug(slug);
    if (await this.orgSlugTaken(slug)) throw new SlugError(`"${slug}" is taken`);
    const waiting = await this.orgAliasRequests(orgId);
    if (waiting.includes(slug)) throw new SlugError(`"${slug}" has already been requested`);
    if (waiting.length >= MAX_ALIAS_REQUESTS) throw new SlugError(`at most ${MAX_ALIAS_REQUESTS} name requests can be pending at once: withdraw one first`);
    await this.db.drizzle.insert(t.orgAliasRequests).values({ orgId, slug, requestedBy: userId, createdAt: Date.now() }).run();
  }

  /** Drop org @a orgId's request for @a slug (its owner cancels it, or a server admin declines it); whether it had one. */
  async dropOrgAliasRequest(orgId: string, slug: string): Promise<boolean> {
    const r = await this.db.drizzle
      .delete(t.orgAliasRequests)
      .where(and(eq(t.orgAliasRequests.orgId, orgId), eq(t.orgAliasRequests.slug, slug)))
      .returning({ slug: t.orgAliasRequests.slug })
      .get();
    return r !== undefined;
  }

  /** Every org's waiting requests, oldest first (the server admins' /admin/names). */
  async allOrgAliasRequests(): Promise<AliasRequest[]> {
    const personal = alias(t.organization, "personal");
    const rows = await this.db.drizzle
      .select({ orgSlug: t.organization.slug, orgName: t.organization.name, slug: t.orgAliasRequests.slug, userName: t.user.name, handle: personal.slug, createdAt: t.orgAliasRequests.createdAt })
      .from(t.orgAliasRequests)
      .innerJoin(t.organization, eq(t.organization.id, t.orgAliasRequests.orgId))
      .leftJoin(t.user, eq(t.user.id, t.orgAliasRequests.requestedBy))
      .leftJoin(personal, eq(personal.personalOf, t.user.id))
      .orderBy(asc(t.orgAliasRequests.createdAt))
      .all();
    const out: AliasRequest[] = [];
    for (const r of rows)
      out.push({
        org: { slug: r.orgSlug, name: r.orgName },
        slug: r.slug,
        requestedBy: r.userName === null ? null : { name: r.userName, handle: r.handle },
        createdAt: r.createdAt,
        taken: await this.orgSlugTaken(r.slug),
      });
    return out;
  }

  /** Remove org @a orgId's alias @a slug (its name is free again); whether it had it. */
  async removeOrgAlias(orgId: string, slug: string): Promise<boolean> {
    const r = await this.db.drizzle
      .delete(t.orgSlugAliases)
      .where(and(eq(t.orgSlugAliases.orgId, orgId), eq(t.orgSlugAliases.slug, slug)))
      .returning({ slug: t.orgSlugAliases.slug })
      .get();
    return r !== undefined;
  }

  /** Make org @a orgId's alias @a slug its main slug; the old main slug becomes an alias, and the old paths under it
   *  (route_redirects) move to the new one. Throws SlugError when it isn't an alias. */
  async makeOrgAliasMain(orgId: string, slug: string): Promise<void> {
    const org = await this.db.drizzle.select({ slug: t.organization.slug }).from(t.organization).where(eq(t.organization.id, orgId)).get();
    if (!org) throw new Error(`no organization ${orgId}`);
    const own = await this.db.drizzle
      .select({ slug: t.orgSlugAliases.slug })
      .from(t.orgSlugAliases)
      .where(and(eq(t.orgSlugAliases.orgId, orgId), eq(t.orgSlugAliases.slug, slug)))
      .get();
    if (!own) throw new SlugError(`"${slug}" isn't an alias for this organization`);
    const old = org.slug;
    const now = Date.now();
    this.db.drizzle.transaction((tx) => {
      tx.delete(t.orgSlugAliases).where(eq(t.orgSlugAliases.slug, slug)).run();
      tx.update(t.organization).set({ slug }).where(eq(t.organization.id, orgId)).run();
      tx.insert(t.orgSlugAliases).values({ slug: old, orgId, createdAt: now }).run();
      // The old paths under the old main slug (route_redirects: renamed and moved repos and folders) move to the new
      // one; one left there from an earlier owner of that name gives way to this org's own
      const under = (p: string) => sql`substr(${t.routeRedirects.path}, 1, ${p.length + 1}) = ${`${p}/`}`;
      tx.delete(t.routeRedirects)
        .where(and(under(slug), sql`${`${old}/`} || substr(${t.routeRedirects.path}, ${slug.length + 2}) in (select path from route_redirects)`))
        .run();
      tx.update(t.routeRedirects)
        .set({ path: sql`${slug} || substr(${t.routeRedirects.path}, ${old.length + 1})` })
        .where(under(old))
        .run();
    });
  }

  /** @a userId's personal org, or null (a user created outside sign-up, before its hook ran). */
  async personalOrg(userId: string): Promise<Org | null> {
    const r = await this.db.drizzle
      .select({ id: t.organization.id, slug: t.organization.slug, name: t.organization.name, personalOf: t.organization.personalOf })
      .from(t.organization)
      .where(eq(t.organization.personalOf, userId))
      .get();
    return r ?? null;
  }

  /** How @a userId can sign in: their passkeys, and their linked accounts (GitHub, Google, OIDC) by id. */
  async signInMethods(userId: string): Promise<{ passkeys: string[]; accounts: string[] }> {
    const passkeys = await this.db.drizzle.select({ id: t.passkey.id }).from(t.passkey).where(eq(t.passkey.userId, userId)).all();
    const accounts = await this.db.drizzle.select({ id: t.account.id }).from(t.account).where(eq(t.account.userId, userId)).all();
    return { passkeys: passkeys.map((p) => p.id), accounts: accounts.map((a) => a.id) };
  }

  /** @a userId's role in org @a orgId, or null when they aren't a member. */
  async role(userId: string, orgId: string): Promise<OrgRole | null> {
    const r = await this.db.drizzle
      .select({ role: t.member.role })
      .from(t.member)
      .where(and(eq(t.member.userId, userId), eq(t.member.organizationId, orgId)))
      .get();
    return (r?.role as OrgRole | undefined) ?? null;
  }

  /** Org @a orgId's visibility settings, or null when there's no such org. */
  async orgSettings(orgId: string): Promise<OrgSettings | null> {
    const r = await this.db.drizzle
      .select({ allowPublicRepos: t.organization.allowPublicRepos, defaultVisibility: t.organization.defaultVisibility, agentReview: t.organization.agentReview, aiTraining: t.organization.aiTraining, aiAssistant: t.organization.aiAssistant })
      .from(t.organization)
      .where(eq(t.organization.id, orgId))
      .get();
    if (!r) return null;
    // (Rows made before the columns had their defaults: an org allows public repos; new repos are private)
    return { allowPublicRepos: r.allowPublicRepos ?? true, defaultVisibility: r.defaultVisibility === "public" ? "public" : "private", agentReview: r.agentReview === "review" ? "review" : "live", aiTraining: r.aiTraining ?? true, aiAssistant: r.aiAssistant ?? true };
  }

  /** Change org @a orgId's visibility settings (the server's own path; owners also change them through
   *  better-auth's organization update, whose hook purges the same way). */
  async setOrgSettings(orgId: string, s: Partial<OrgSettings>): Promise<void> {
    const set: Partial<typeof t.organization.$inferInsert> = {};
    if (s.allowPublicRepos !== undefined) set.allowPublicRepos = s.allowPublicRepos;
    if (s.defaultVisibility !== undefined) set.defaultVisibility = s.defaultVisibility;
    if (s.agentReview !== undefined) set.agentReview = s.agentReview;
    if (s.aiTraining !== undefined) set.aiTraining = s.aiTraining;
    if (s.aiAssistant !== undefined) set.aiAssistant = s.aiAssistant;
    if (Object.keys(set).length) await this.db.drizzle.update(t.organization).set(set).where(eq(t.organization.id, orgId)).run();
  }

  /** The orgs @a userId is a member of, with their role. */
  async memberships(userId: string): Promise<Map<string, OrgRole>> {
    const rows = await this.db.drizzle.select({ orgId: t.member.organizationId, role: t.member.role }).from(t.member).where(eq(t.member.userId, userId)).all();
    return new Map(rows.map((r) => [r.orgId, r.role as OrgRole]));
  }

  /** The id of @a userId's account with sign-in provider @a providerId ("github"), or null when they have none. */
  async linkedAccount(userId: string, providerId: string): Promise<string | null> {
    const r = await this.db.drizzle
      .select({ id: t.account.id })
      .from(t.account)
      .where(and(eq(t.account.userId, userId), eq(t.account.providerId, providerId)))
      .get();
    return r?.id ?? null;
  }

  /** A user's name and server role (a git token's owner: access.ts Viewer), or null. */
  async userInfo(userId: string): Promise<{ id: string; name: string; admin: boolean } | null> {
    const r = await this.db.drizzle.select({ id: t.user.id, name: t.user.name, role: t.user.role }).from(t.user).where(eq(t.user.id, userId)).get();
    return r ? { id: r.id, name: r.name, admin: r.role === "admin" } : null;
  }

  /** Create the personal org of @a userId, with them as its owner; its id. */
  async createPersonalOrg(o: { userId: string; name: string; slug: string }): Promise<string> {
    const id = generateId();
    const now = new Date();
    // One transaction (on D1: one batch)
    this.db.drizzle.transaction((tx) => {
      tx.insert(t.organization).values({ id, name: o.name, slug: o.slug, createdAt: now, personalOf: o.userId }).run();
      tx.insert(t.member).values({ id: generateId(), organizationId: id, userId: o.userId, role: "owner", createdAt: now }).run();
    });
    return id;
  }

  /** Make @a userId a member of org @a orgId with @a role, or change their role there (admin.ts; the pages go
   *  through better-auth's invitations). */
  async setMember(orgId: string, userId: string, role: OrgRole): Promise<void> {
    const had = await this.role(userId, orgId);
    if (had === role) return;
    if (had) await this.db.drizzle.update(t.member).set({ role }).where(and(eq(t.member.userId, userId), eq(t.member.organizationId, orgId))).run();
    else await this.db.drizzle.insert(t.member).values({ id: generateId(), organizationId: orgId, userId, role, createdAt: new Date() }).run();
  }

  // ---- Users

  /** The id of the user with @a email, or null. */
  async userByEmail(email: string): Promise<string | null> {
    const r = await this.db.drizzle.select({ id: t.user.id }).from(t.user).where(eq(t.user.email, email.toLowerCase())).get();
    return r?.id ?? null;
  }

  async userCount(): Promise<number> {
    return (await this.db.drizzle.select({ n: count() }).from(t.user).get())!.n;
  }

  /** Remove user @a userId and their personal org (a sign-up that failed after making them). Their sessions,
   *  accounts, passkeys and memberships go with them (foreign keys). */
  async deleteUser(userId: string): Promise<void> {
    // One transaction (on D1: one batch)
    this.db.drizzle.transaction((tx) => {
      tx.delete(t.organization).where(eq(t.organization.personalOf, userId)).run();
      tx.delete(t.user).where(eq(t.user.id, userId)).run();
    });
  }

  /** Remove passkey-only accounts (email @passkey.invalid, auth.ts) made over @a olderThanMs ago that have no
   *  passkey: their sign-up failed after making them, so nobody can ever sign in to them. Their ids. */
  async sweepPasskeyOrphans(olderThanMs: number): Promise<string[]> {
    const orphans = await this.db.drizzle
      .select({ id: t.user.id })
      .from(t.user)
      .leftJoin(t.passkey, eq(t.passkey.userId, t.user.id))
      .where(and(like(t.user.email, "%@passkey.invalid"), isNull(t.passkey.id), lt(t.user.createdAt, new Date(Date.now() - olderThanMs))))
      .all();
    for (const o of orphans) await this.deleteUser(o.id);
    return orphans.map((o) => o.id);
  }

  // ---- Sign-up invites (SIGNUP=invite)

  /** A new invite for @a o.uses sign-ups within @a o.days days; its code (shown once: only its hash is kept). */
  async createInvite(o: { createdBy: string | null; uses: number; days: number; note?: string | null }): Promise<{ invite: Invite; code: string }> {
    if (!Number.isInteger(o.uses) || o.uses < 1 || o.uses > 1000) throw new Error("uses must be a whole number from 1 to 1000");
    if (!Number.isFinite(o.days) || o.days <= 0 || o.days > 365) throw new Error("days must be more than 0 and at most 365");
    const code = randomBytes(24).toString("base64url");
    const now = Date.now();
    const invite: Invite = { id: generateId(), createdBy: o.createdBy, createdAt: now, expiresAt: now + o.days * 86_400_000, usesLeft: o.uses, note: o.note ?? null };
    await this.db.drizzle.insert(t.signupInvites).values({ ...invite, codeHash: codeHash(code) }).run();
    return { invite, code };
  }

  async invites(): Promise<Invite[]> {
    return this.db.drizzle
      .select({ id: t.signupInvites.id, createdBy: t.signupInvites.createdBy, createdAt: t.signupInvites.createdAt, expiresAt: t.signupInvites.expiresAt, usesLeft: t.signupInvites.usesLeft, note: t.signupInvites.note })
      .from(t.signupInvites)
      .orderBy(asc(t.signupInvites.createdAt))
      .all();
  }

  /** Invite @a id expires at @a expiresAt (ms) instead: an expired one with sign-ups left works again. Null: no such invite. */
  async setInviteExpiry(id: string, expiresAt: number): Promise<Invite | null> {
    const now = Date.now();
    if (!Number.isFinite(expiresAt) || expiresAt <= now) throw new Error("the expiry must be in the future");
    if (expiresAt > now + 365 * 86_400_000) throw new Error("the expiry must be at most 365 days from now");
    const r = await this.db.drizzle
      .update(t.signupInvites)
      .set({ expiresAt })
      .where(eq(t.signupInvites.id, id))
      .returning({ id: t.signupInvites.id, createdBy: t.signupInvites.createdBy, createdAt: t.signupInvites.createdAt, expiresAt: t.signupInvites.expiresAt, usesLeft: t.signupInvites.usesLeft, note: t.signupInvites.note })
      .get();
    return r ?? null;
  }

  /** Delete the invites in @a group, as they are now; how many there were. */
  async deleteInvites(group: InviteGroup): Promise<number> {
    const used = lte(t.signupInvites.usesLeft, 0);
    const expired = lte(t.signupInvites.expiresAt, Date.now());
    const which = { used, expired, inactive: or(used, expired), all: undefined }[group];
    return (await this.db.drizzle.delete(t.signupInvites).where(which).returning({ id: t.signupInvites.id }).all()).length;
  }

  /** Delete invite @a id; whether there was one. */
  async deleteInvite(id: string): Promise<boolean> {
    return (await this.db.drizzle.delete(t.signupInvites).where(eq(t.signupInvites.id, id)).returning({ id: t.signupInvites.id }).all()).length > 0;
  }

  /** The invite @a code opens if it has uses left and hasn't expired, else null. */
  async validInvite(code: string): Promise<Invite | null> {
    const r = await this.db.drizzle
      .select({ id: t.signupInvites.id, createdBy: t.signupInvites.createdBy, createdAt: t.signupInvites.createdAt, expiresAt: t.signupInvites.expiresAt, usesLeft: t.signupInvites.usesLeft, note: t.signupInvites.note })
      .from(t.signupInvites)
      .where(and(eq(t.signupInvites.codeHash, codeHash(code)), gt(t.signupInvites.usesLeft, 0), gt(t.signupInvites.expiresAt, Date.now())))
      .get();
    return r ?? null;
  }

  /** Use one sign-up of the invite @a code opens, in one statement (two sign-ups never share the last use);
   *  whether it had one. */
  async consumeInvite(code: string): Promise<boolean> {
    const r = await this.db.drizzle
      .update(t.signupInvites)
      .set({ usesLeft: sql`${t.signupInvites.usesLeft} - 1` })
      .where(and(eq(t.signupInvites.codeHash, codeHash(code)), gt(t.signupInvites.usesLeft, 0), gt(t.signupInvites.expiresAt, Date.now())))
      .returning({ id: t.signupInvites.id })
      .get();
    return r !== undefined;
  }

  // ---- Repos

  /** The path of @a slug under folder @a folderId of org @a orgId ("<org>[/<folders>]/<slug>"). */
  private async childPath(orgId: string, folderId: string | null, slug: string, tree?: FolderTree): Promise<string> {
    const org = await this.orgById(orgId);
    if (!org) throw new Error(`no organization ${orgId}`);
    const folder = (tree ?? (await this.folderTree(orgId))).path(folderId);
    return [org.slug, folder, slug].filter(Boolean).join("/");
  }

  /**
   * Whether @a slug is taken under folder @a folderId (null: the top level) of org @a orgId: by a folder or a repo
   * there (in the trash too: a restore gets its name back), or by an old path that redirects somewhere (unless to
   * @a except: a repo or folder taking its own old name back).
   */
  async slugTaken(orgId: string, folderId: string | null, slug: string, except?: { repoId?: string; folderId?: string }): Promise<boolean> {
    const repo = await this.db.drizzle
      .select({ id: t.repos.id })
      .from(t.repos)
      .where(and(eq(t.repos.orgId, orgId), folderId === null ? isNull(t.repos.folderId) : eq(t.repos.folderId, folderId), eq(t.repos.slug, slug)))
      .get();
    if (repo && repo.id !== except?.repoId) return true;
    const folder = await this.db.drizzle
      .select({ id: t.folders.id })
      .from(t.folders)
      .where(and(eq(t.folders.orgId, orgId), folderId === null ? isNull(t.folders.parentId) : eq(t.folders.parentId, folderId), eq(t.folders.slug, slug)))
      .get();
    if (folder && folder.id !== except?.folderId) return true;
    const old = await this.db.drizzle
      .select({ repoId: t.routeRedirects.repoId, folderId: t.routeRedirects.folderId })
      .from(t.routeRedirects)
      .where(eq(t.routeRedirects.path, await this.childPath(orgId, folderId, slug)))
      .get();
    return !!old && !((old.repoId && old.repoId === except?.repoId) || (old.folderId && old.folderId === except?.folderId));
  }

  /** @a slug if it's free under folder @a folderId of org @a orgId (slugTaken), else the first of slug-2, slug-3... free. */
  async freeSlug(orgId: string, folderId: string | null, slug: string): Promise<string> {
    let s = slug;
    for (let n = 2; slugProblem(s) || (await this.slugTaken(orgId, folderId, s)); n++) s = `${slug.slice(0, 39 - String(n).length - 1).replace(/-+$/, "")}-${n}`;
    return s;
  }

  /**
   * A new repo in org @a o.orgId, in folder @a o.folderId (none: the top level). Its slug is @a o.slug, or one made
   * from its name, numbered when taken. Throws SlugError for an explicit slug that can't name a repo, and when it's
   * taken (by a repo or a folder there).
   */
  async createRepo(o: {
    orgId: string;
    folderId?: string | null;
    name: string;
    slug?: string;
    description?: string | null;
    visibility?: RepoVisibility;
    createdBy?: string | null;
    copiedFrom?: CopiedFrom;
  }): Promise<Repo> {
    const folderId = o.folderId ?? null;
    if (folderId && (await this.folder(folderId))?.orgId !== o.orgId) throw new Error(`folder ${folderId} isn't in organization ${o.orgId}`);
    let slug: string;
    if (o.slug !== undefined) {
      slug = checkSlug(o.slug);
      if (await this.slugTaken(o.orgId, folderId, slug)) throw new SlugError(`"${slug}" is taken here`);
    } else slug = await this.freeSlug(o.orgId, folderId, toSlug(o.name) || "repo");
    const repo: Repo = {
      id: generateId(),
      orgId: o.orgId,
      folderId,
      slug,
      name: o.name.trim().slice(0, 200) || slug,
      description: o.description ?? null,
      visibility: o.visibility ?? (await this.orgSettings(o.orgId))?.defaultVisibility ?? "private",
      defaultBranch: DEFAULT_BRANCH,
      mirrorMergePolicy: "auto-disjoint",
      createdAt: Date.now(),
      createdBy: o.createdBy ?? null,
      trash: null,
      copiedFrom: o.copiedFrom ?? null,
    };
    await this.db.drizzle.insert(t.repos).values({ ...repo, manifest: null }).run();
    return repo;
  }

  async repo(id: string): Promise<Repo | null> {
    return (await this.db.drizzle.select(repoColumns).from(t.repos).where(eq(t.repos.id, id)).get()) ?? null;
  }

  /** Repos @a ids, by id (a repo that's gone is left out). */
  async repos(ids: readonly string[]): Promise<Map<string, Repo>> {
    if (!ids.length) return new Map();
    const rows = await this.db.drizzle.select(repoColumns).from(t.repos).where(inArray(t.repos.id, [...new Set(ids)])).all();
    return new Map(rows.map((r) => [r.id, r]));
  }

  /**
   * What /<segs...> names (decoded path segments, the org's slug first): the org, a folder in it, or a repo, with the
   * segments after it in `rest` (a project's path, /-/..., git's paths; a segment `<repo>.git` names the repo, and
   * `rest` then starts with ".git"). Folders are walked from the org down; a repo ends the walk. A path that isn't
   * there now may be an old one (route_redirects, the longest it starts with): it names where that went
   * (`redirect`: answer with a 301/308 to the current path; "alias": the path starts with one of the org's aliases,
   * a 302/307). Null: nothing. Repos in the trash aren't found.
   */
  async resolve(segs: readonly string[], hops = 0): Promise<Resolved | null> {
    if (!segs.length) return null;
    // An org's alias: what the path names under its main slug (`redirect` "alias": a 302/307 there, as an alias can
    // go and its name be taken)
    const main = await this.mainOrgSlug(segs[0]);
    if (main !== null && main !== segs[0]) {
      const via = await this.resolve([main, ...segs.slice(1)], hops);
      return via ? ({ ...via, redirect: "alias" } as Resolved) : null;
    }
    const live = await this.walk(segs);
    if (live && (live.found.kind === "repo" || live.matched === segs.length)) return live.found;
    for (let k = segs.length; k >= 1; k--) {
      // (git's /<old repo path>.git/...: the old path is the repo's, without .git)
      const last = segs[k - 1];
      const tries = /^.+\.git$/.test(last) ? [{ path: [...segs.slice(0, k - 1), last.slice(0, -4)], git: true }] : [];
      tries.push({ path: segs.slice(0, k), git: false });
      for (const tryIt of tries) {
        const old = await this.db.drizzle
          .select({ repoId: t.routeRedirects.repoId, folderId: t.routeRedirects.folderId })
          .from(t.routeRedirects)
          .where(eq(t.routeRedirects.path, tryIt.path.join("/")))
          .get();
        if (!old) continue;
        const rest = [...(tryIt.git ? [".git"] : []), ...segs.slice(k)];
        if (old.repoId) {
          const repo = await this.repo(old.repoId);
          const org = repo && !repo.trash ? await this.orgById(repo.orgId) : null;
          return repo && org ? { kind: "repo", org, repo, tree: await this.folderTree(repo.orgId), rest, redirect: true } : null;
        }
        if (tryIt.git) continue;
        const folder = old.folderId ? await this.folder(old.folderId) : null;
        const org = folder ? await this.orgById(folder.orgId) : null;
        if (!folder || !org) return null;
        // The same path under the folder's current one (which may itself have moved since: resolved again, a few hops)
        const tree = await this.folderTree(folder.orgId);
        const there = hops < 4 ? await this.resolve([org.slug, ...tree.path(folder.id).split("/"), ...rest], hops + 1) : null;
        return there ? ({ ...there, redirect: true } as Resolved) : null;
      }
    }
    return null;
  }

  /** resolve()'s walk of the current paths: what @a segs reach, and how many of them it took. */
  private async walk(segs: readonly string[]): Promise<{ matched: number; found: Resolved } | null> {
    const org = await this.orgBySlug(segs[0]);
    if (!org) return null;
    const tree = await this.folderTree(org.id);
    let at: Folder | null = null;
    let i = 1;
    for (; i < segs.length; i++) {
      const sub = tree.child(at?.id ?? null, segs[i]);
      if (sub) {
        at = sub;
        continue;
      }
      // A repo here ends the walk
      const dotGit = /^(.+)\.git$/.exec(segs[i]);
      const slug = dotGit ? dotGit[1] : segs[i];
      const repo = await this.db.drizzle
        .select(repoColumns)
        .from(t.repos)
        .where(and(eq(t.repos.orgId, org.id), at ? eq(t.repos.folderId, at.id) : isNull(t.repos.folderId), eq(t.repos.slug, slug), isNull(t.repos.trash)))
        .get();
      if (repo) return { matched: i + 1, found: { kind: "repo", org, repo, tree, rest: [...(dotGit ? [".git"] : []), ...segs.slice(i + 1)], redirect: false } };
      break;
    }
    return { matched: i, found: at ? { kind: "folder", org, folder: at, tree, redirect: false } : { kind: "org", org, redirect: false } };
  }

  /**
   * The current names of repos @a ids (a repo that's gone is left out): its org's slug, its folder's path in the org
   * ("" at the top level), its own slug, and the whole path ("<org>[/<folder>]/<repo>": /<path> is its page).
   */
  async repoNames(ids: readonly string[]): Promise<Map<string, RepoName>> {
    const out = new Map<string, RepoName>();
    if (!ids.length) return out;
    const rows = await this.db.drizzle
      .select({ id: t.repos.id, repo: t.repos.slug, folderId: t.repos.folderId, org: t.organization.slug, orgId: t.organization.id })
      .from(t.repos)
      .innerJoin(t.organization, eq(t.organization.id, t.repos.orgId))
      .where(inArray(t.repos.id, [...new Set(ids)]))
      .all();
    const trees = await this.folderTrees(rows.filter((r) => r.folderId).map((r) => r.orgId));
    for (const r of rows) {
      const folder = r.folderId ? trees.get(r.orgId)!.path(r.folderId) : "";
      out.set(r.id, { org: r.org, orgId: r.orgId, folder, repo: r.repo, path: [r.org, folder, r.repo].filter(Boolean).join("/") });
    }
    return out;
  }

  /** Org @a orgId's repos not in the trash, by slug. */
  async orgRepos(orgId: string): Promise<Repo[]> {
    return this.db.drizzle.select(repoColumns).from(t.repos).where(and(eq(t.repos.orgId, orgId), isNull(t.repos.trash))).orderBy(asc(t.repos.slug)).all();
  }

  /**
   * Rename repo @a id to @a slug, or move it to folder @a folderId (null: the top level) or to org @a orgId (its top
   * level, unless @a folderId names a folder there): its old path keeps redirecting to it.
   */
  async moveRepo(id: string, to: { slug?: string; orgId?: string; folderId?: string | null }): Promise<Repo> {
    const r = await this.repo(id);
    if (!r) throw new Error(`no repo ${id}`);
    const orgId = to.orgId ?? r.orgId;
    const folderId = to.folderId !== undefined ? to.folderId : orgId === r.orgId ? r.folderId : null;
    const slug = to.slug === undefined ? r.slug : checkSlug(to.slug);
    if (orgId === r.orgId && folderId === r.folderId && slug === r.slug) return r;
    if (folderId && (await this.folder(folderId))?.orgId !== orgId) throw new Error(`folder ${folderId} isn't in organization ${orgId}`);
    // The new path may be one this repo had before (its own redirect, dropped); anything else must be free
    if (await this.slugTaken(orgId, folderId, slug, { repoId: id })) throw new SlugError(`"${slug}" is taken there`);
    const oldPath = await this.childPath(r.orgId, r.folderId, r.slug);
    const newPath = await this.childPath(orgId, folderId, slug);
    const now = Date.now();
    // One transaction (on D1: one batch)
    this.db.drizzle.transaction((tx) => {
      tx.delete(t.routeRedirects).where(eq(t.routeRedirects.path, newPath)).run();
      tx.insert(t.routeRedirects)
        .values({ path: oldPath, repoId: id, folderId: null, createdAt: now })
        .onConflictDoUpdate({ target: t.routeRedirects.path, set: { repoId: id, folderId: null, createdAt: now } })
        .run();
      tx.update(t.repos).set({ orgId, folderId, slug }).where(eq(t.repos.id, id)).run();
    });
    return { ...r, orgId, folderId, slug };
  }

  // ---- Folders

  async folder(id: string): Promise<Folder | null> {
    const r = await this.db.drizzle.select(folderColumns).from(t.folders).where(eq(t.folders.id, id)).get();
    return r ? folderRow(r) : null;
  }

  /** Org @a orgId's folders. */
  async folderTree(orgId: string): Promise<FolderTree> {
    return new FolderTree((await this.db.drizzle.select(folderColumns).from(t.folders).where(eq(t.folders.orgId, orgId)).all()).map(folderRow));
  }

  /** The folders of orgs @a orgIds, by org. */
  async folderTrees(orgIds: readonly string[]): Promise<Map<string, FolderTree>> {
    const ids = [...new Set(orgIds)];
    const out = new Map(ids.map((id) => [id, new FolderTree([])]));
    if (!ids.length) return out;
    const rows = (await this.db.drizzle.select(folderColumns).from(t.folders).where(inArray(t.folders.orgId, ids)).all()).map(folderRow);
    for (const id of ids) out.set(id, new FolderTree(rows.filter((f) => f.orgId === id)));
    return out;
  }

  /**
   * A new folder in org @a o.orgId, in folder @a o.parentId (none: the top level). Its slug is @a o.slug, or one made
   * from its name, numbered when taken. Throws SlugError for an explicit slug that can't be one or is taken (by a
   * folder or a repo there), and for a folder deeper than MAX_FOLDER_DEPTH.
   */
  async createFolder(o: { orgId: string; parentId?: string | null; name: string; slug?: string; createdBy?: string | null }): Promise<Folder> {
    const parentId = o.parentId ?? null;
    const tree = await this.folderTree(o.orgId);
    if (parentId && !tree.byId.has(parentId)) throw new Error(`folder ${parentId} isn't in organization ${o.orgId}`);
    if (tree.chain(parentId).length + 1 > MAX_FOLDER_DEPTH) throw new SlugError(`folders nest at most ${MAX_FOLDER_DEPTH} deep`);
    let slug: string;
    if (o.slug !== undefined) {
      slug = checkSlug(o.slug);
      if (await this.slugTaken(o.orgId, parentId, slug)) throw new SlugError(`"${slug}" is taken here`);
    } else slug = await this.freeSlug(o.orgId, parentId, toSlug(o.name) || "folder");
    const f: Folder = { id: generateId(), orgId: o.orgId, parentId, slug, name: o.name.trim().slice(0, 100) || slug, settings: {}, createdAt: Date.now(), createdBy: o.createdBy ?? null };
    await this.db.drizzle.insert(t.folders).values({ ...f, settings: null }).run();
    return f;
  }

  /**
   * Rename folder @a id to @a slug, or move it into folder @a parentId (null: the top level) of the same org. Its old
   * path keeps redirecting, and so does every path under it (resolve). Throws SlugError for a slug that's taken
   * there, a move into itself or a folder inside it, and one that would nest too deep.
   */
  async moveFolder(id: string, to: { slug?: string; parentId?: string | null }): Promise<Folder> {
    const f = await this.folder(id);
    if (!f) throw new Error(`no folder ${id}`);
    const tree = await this.folderTree(f.orgId);
    const parentId = to.parentId === undefined ? f.parentId : to.parentId;
    const slug = to.slug === undefined ? f.slug : checkSlug(to.slug);
    if (parentId === f.parentId && slug === f.slug) return f;
    if (parentId && !tree.byId.has(parentId)) throw new Error(`folder ${parentId} isn't in this folder's organization`);
    if (parentId && tree.chain(parentId).some((x) => x.id === id)) throw new SlugError("a folder can't move into itself or a folder inside it");
    if (tree.chain(parentId).length + tree.height(id) > MAX_FOLDER_DEPTH) throw new SlugError(`folders nest at most ${MAX_FOLDER_DEPTH} deep`);
    if (await this.slugTaken(f.orgId, parentId, slug, { folderId: id })) throw new SlugError(`"${slug}" is taken there`);
    const oldPath = await this.childPath(f.orgId, f.parentId, f.slug, tree);
    const newPath = await this.childPath(f.orgId, parentId, slug, tree);
    const now = Date.now();
    // One transaction (on D1: one batch)
    this.db.drizzle.transaction((tx) => {
      tx.delete(t.routeRedirects).where(eq(t.routeRedirects.path, newPath)).run();
      tx.insert(t.routeRedirects)
        .values({ path: oldPath, repoId: null, folderId: id, createdAt: now })
        .onConflictDoUpdate({ target: t.routeRedirects.path, set: { folderId: id, repoId: null, createdAt: now } })
        .run();
      tx.update(t.folders).set({ parentId, slug }).where(eq(t.folders.id, id)).run();
    });
    return { ...f, parentId, slug };
  }

  /** Change folder @a id's name, or its settings (@a settings: the keys to set; a key set to undefined is unset). */
  async updateFolder(id: string, to: { name?: string; settings?: Record<string, unknown> }): Promise<Folder> {
    const f = await this.folder(id);
    if (!f) throw new Error(`no folder ${id}`);
    const set: Partial<typeof t.folders.$inferInsert> = {};
    if (to.name !== undefined) set.name = to.name.trim().slice(0, 100) || f.slug;
    if (to.settings !== undefined) {
      const next: Record<string, unknown> = { ...f.settings };
      for (const [k, v] of Object.entries(to.settings)) {
        if (v === undefined) delete next[k];
        else next[k] = v;
      }
      set.settings = Object.keys(next).length ? (next as FolderSettings) : null;
    }
    if (Object.keys(set).length) await this.db.drizzle.update(t.folders).set(set).where(eq(t.folders.id, id)).run();
    return (await this.folder(id))!;
  }

  /**
   * Delete folder @a id, which must be empty: no folders in it, and no repos but in the trash (those move up to its
   * parent, where a restore puts them). Throws SlugError (a 409's message) when it isn't.
   */
  async deleteFolder(id: string): Promise<void> {
    const f = await this.folder(id);
    if (!f) throw new Error(`no folder ${id}`);
    const sub = await this.db.drizzle.select({ id: t.folders.id }).from(t.folders).where(eq(t.folders.parentId, id)).get();
    const live = await this.db.drizzle.select({ id: t.repos.id }).from(t.repos).where(and(eq(t.repos.folderId, id), isNull(t.repos.trash))).get();
    if (sub || live) throw new SlugError("only an empty folder can be deleted: move or delete what's in it first");
    // One transaction (on D1: one batch)
    this.db.drizzle.transaction((tx) => {
      tx.update(t.repos).set({ folderId: f.parentId }).where(eq(t.repos.folderId, id)).run();
      tx.delete(t.folders).where(eq(t.folders.id, id)).run();
    });
  }

  /** The repos directly in folder @a folderId (null: org @a orgId's top level), not in the trash, by slug. */
  async reposInFolder(orgId: string, folderId: string | null): Promise<Repo[]> {
    return this.db.drizzle
      .select(repoColumns)
      .from(t.repos)
      .where(and(eq(t.repos.orgId, orgId), folderId ? eq(t.repos.folderId, folderId) : isNull(t.repos.folderId), isNull(t.repos.trash)))
      .orderBy(asc(t.repos.slug))
      .all();
  }

  /** The repos in folders @a folderIds of org @a orgId (each folder's own, not what's below it), not in the trash. */
  async reposInFolders(orgId: string, folderIds: readonly string[]): Promise<Repo[]> {
    if (!folderIds.length) return [];
    return this.db.drizzle
      .select(repoColumns)
      .from(t.repos)
      .where(and(eq(t.repos.orgId, orgId), inArray(t.repos.folderId, [...new Set(folderIds)]), isNull(t.repos.trash)))
      .all();
  }

  // ---- Folder members (their roles reach the folder and everything in it: access.ts)

  /** @a userId's own roles in folders (not what they inherit), by folder. */
  async folderMemberships(userId: string): Promise<Map<string, OrgRole>> {
    const rows = await this.db.drizzle.select({ folderId: t.folderMembers.folderId, role: t.folderMembers.role }).from(t.folderMembers).where(eq(t.folderMembers.userId, userId)).all();
    return new Map(rows.map((r) => [r.folderId, r.role]));
  }

  /** @a userId's role at folder @a folderId of org @a orgId (null: its top level): the highest of their org role and
   *  their roles in that folder and the folders above it (null: none). */
  async roleIn(userId: string, orgId: string, folderId: string | null, tree?: FolderTree): Promise<OrgRole | null> {
    let role = await this.role(userId, orgId);
    if (role === "owner" || !folderId) return role;
    const chain = (tree ?? (await this.folderTree(orgId))).chain(folderId).map((f) => f.id);
    const rows = await this.db.drizzle
      .select({ role: t.folderMembers.role })
      .from(t.folderMembers)
      .where(and(eq(t.folderMembers.userId, userId), inArray(t.folderMembers.folderId, chain)))
      .all();
    for (const r of rows) role = maxRole(role, r.role);
    return role;
  }

  // ---- Repo members (their roles reach that repo alone: access.ts) and the share links that make them

  /** @a userId's own roles in repos (not what they have by an org or a folder), by repo. */
  async repoMemberships(userId: string): Promise<Map<string, RepoRole>> {
    const rows = await this.db.drizzle.select({ repoId: t.repoMembers.repoId, role: t.repoMembers.role }).from(t.repoMembers).where(eq(t.repoMembers.userId, userId)).all();
    return new Map(rows.map((r) => [r.repoId, r.role]));
  }

  /** @a userId's own role in repo @a repoId (null: none). */
  async repoRole(userId: string, repoId: string): Promise<RepoRole | null> {
    const r = await this.db.drizzle
      .select({ role: t.repoMembers.role })
      .from(t.repoMembers)
      .where(and(eq(t.repoMembers.repoId, repoId), eq(t.repoMembers.userId, userId)))
      .get();
    return r?.role ?? null;
  }

  /** Repo @a repoId's own members, by name. */
  async repoMembers(repoId: string): Promise<RepoMember[]> {
    const personal = alias(t.organization, "personal");
    return this.db.drizzle
      .select({ userId: t.user.id, name: t.user.name, handle: personal.slug, role: t.repoMembers.role, since: t.repoMembers.createdAt })
      .from(t.repoMembers)
      .innerJoin(t.user, eq(t.user.id, t.repoMembers.userId))
      .leftJoin(personal, eq(personal.personalOf, t.user.id))
      .where(eq(t.repoMembers.repoId, repoId))
      .orderBy(asc(t.user.name))
      .all();
  }

  /** Make @a userId a member of repo @a repoId with @a role, or change their role there. */
  async setRepoMember(repoId: string, userId: string, role: RepoRole): Promise<void> {
    await this.db.drizzle
      .insert(t.repoMembers)
      .values({ repoId, userId, role, createdAt: Date.now() })
      .onConflictDoUpdate({ target: [t.repoMembers.repoId, t.repoMembers.userId], set: { role } })
      .run();
  }

  /** Remove @a userId from repo @a repoId's own members; whether they were one. */
  async removeRepoMember(repoId: string, userId: string): Promise<boolean> {
    const gone = await this.db.drizzle
      .delete(t.repoMembers)
      .where(and(eq(t.repoMembers.repoId, repoId), eq(t.repoMembers.userId, userId)))
      .returning({ userId: t.repoMembers.userId })
      .all();
    return gone.length > 0;
  }

  private readonly linkColumns = {
    id: t.repoLinks.id,
    role: t.repoLinks.role,
    createdBy: t.repoLinks.createdBy,
    createdAt: t.repoLinks.createdAt,
    expiresAt: t.repoLinks.expiresAt,
    maxUses: t.repoLinks.maxUses,
    uses: t.repoLinks.uses,
  };

  /** A new share link to repo @a repoId; its code (shown once: only its hash is kept). */
  async createRepoLink(repoId: string, o: { role: RepoRole; createdBy: string; days: number | null; maxUses: number | null }): Promise<{ link: RepoLink; code: string }> {
    const code = randomBytes(24).toString("base64url");
    const now = Date.now();
    const link: RepoLink = { id: generateId(), role: o.role, createdBy: o.createdBy, createdAt: now, expiresAt: o.days === null ? null : now + o.days * 86_400_000, maxUses: o.maxUses, uses: 0 };
    await this.db.drizzle.insert(t.repoLinks).values({ ...link, repoId, codeHash: codeHash(code) }).run();
    return { link, code };
  }

  /** Repo @a repoId's share links, the used up and expired ones too, newest first. */
  async repoLinks(repoId: string): Promise<RepoLink[]> {
    return this.db.drizzle.select(this.linkColumns).from(t.repoLinks).where(eq(t.repoLinks.repoId, repoId)).orderBy(desc(t.repoLinks.createdAt)).all();
  }

  /** Delete share link @a id of repo @a repoId; whether there was one. */
  async deleteRepoLink(repoId: string, id: string): Promise<boolean> {
    return (await this.db.drizzle.delete(t.repoLinks).where(and(eq(t.repoLinks.repoId, repoId), eq(t.repoLinks.id, id))).returning({ id: t.repoLinks.id }).all()).length > 0;
  }

  /** The share link @a code is of, open or not, with its repo and who made it; null: none (or its repo is in the
   *  trash). */
  async repoLinkOf(code: string): Promise<{ link: RepoLink; repo: Repo; by: string | null } | null> {
    const r = await this.db.drizzle
      .select({ ...this.linkColumns, repoId: t.repoLinks.repoId, by: t.user.name })
      .from(t.repoLinks)
      .leftJoin(t.user, eq(t.user.id, t.repoLinks.createdBy))
      .where(eq(t.repoLinks.codeHash, codeHash(code)))
      .get();
    const repo = r && (await this.repo(r.repoId));
    if (!r || !repo || repo.trash) return null;
    const { repoId: _, by, ...link } = r;
    return { link, repo, by };
  }

  /** Count someone in with share link @a id, in one statement (two people never share the last use); whether it was
   *  still open. */
  async useRepoLink(id: string): Promise<boolean> {
    const l = t.repoLinks;
    const r = await this.db.drizzle
      .update(l)
      .set({ uses: sql`${l.uses} + 1` })
      .where(and(eq(l.id, id), or(isNull(l.maxUses), gt(l.maxUses, l.uses)), or(isNull(l.expiresAt), gt(l.expiresAt, Date.now()))))
      .returning({ id: l.id })
      .get();
    return r !== undefined;
  }

  /** Folder @a folderId's own members, by name (each one's handle: their personal org's slug). */
  async folderMembers(folderId: string): Promise<{ userId: string; name: string; handle: string | null; role: OrgRole; since: number }[]> {
    const personal = alias(t.organization, "personal");
    return this.db.drizzle
      .select({ userId: t.user.id, name: t.user.name, handle: personal.slug, role: t.folderMembers.role, since: t.folderMembers.createdAt })
      .from(t.folderMembers)
      .innerJoin(t.user, eq(t.user.id, t.folderMembers.userId))
      .leftJoin(personal, eq(personal.personalOf, t.user.id))
      .where(eq(t.folderMembers.folderId, folderId))
      .orderBy(asc(t.user.name))
      .all();
  }

  /** Make @a userId a member of folder @a folderId with @a role, or change their role there. */
  async setFolderMember(folderId: string, userId: string, role: OrgRole): Promise<void> {
    await this.db.drizzle
      .insert(t.folderMembers)
      .values({ folderId, userId, role, createdAt: Date.now() })
      .onConflictDoUpdate({ target: [t.folderMembers.folderId, t.folderMembers.userId], set: { role } })
      .run();
  }

  /** Remove @a userId from folder @a folderId's own members; whether they were one. */
  async removeFolderMember(folderId: string, userId: string): Promise<boolean> {
    const gone = await this.db.drizzle
      .delete(t.folderMembers)
      .where(and(eq(t.folderMembers.folderId, folderId), eq(t.folderMembers.userId, userId)))
      .returning({ userId: t.folderMembers.userId })
      .all();
    return gone.length > 0;
  }

  /** The folders @a userId is a member of themselves, with their org and path, by path. */
  async userFolders(userId: string): Promise<{ id: string; orgId: string; org: string; orgName: string; path: string; name: string; role: OrgRole }[]> {
    const rows = await this.db.drizzle
      .select({ id: t.folders.id, orgId: t.folders.orgId, org: t.organization.slug, orgName: t.organization.name, name: t.folders.name, role: t.folderMembers.role })
      .from(t.folderMembers)
      .innerJoin(t.folders, eq(t.folders.id, t.folderMembers.folderId))
      .innerJoin(t.organization, eq(t.organization.id, t.folders.orgId))
      .where(eq(t.folderMembers.userId, userId))
      .all();
    const trees = await this.folderTrees(rows.map((r) => r.orgId));
    return rows.map((r) => ({ ...r, path: trees.get(r.orgId)!.path(r.id) })).sort((a, b) => `${a.org}/${a.path}`.localeCompare(`${b.org}/${b.path}`));
  }

  /** The repos @a userId reaches: through their orgs, their folders (at any depth under them), and their own roles in
   *  repos. Not in the trash, newest first. */
  async reposOf(userId: string): Promise<Repo[]> {
    const orgs = new Set((await this.memberships(userId)).keys());
    const mine = (await this.userFolders(userId)).filter((f) => !orgs.has(f.orgId));
    const trees = await this.folderTrees(mine.map((f) => f.orgId));
    const folderIds = new Set<string>();
    for (const f of mine) for (const x of [{ id: f.id }, ...trees.get(f.orgId)!.descendants(f.id)]) folderIds.add(x.id);
    const byOrg = await this.reposIn([...orgs]);
    const own = [...(await this.repoMemberships(userId)).keys()];
    if (!folderIds.size && !own.length) return byOrg;
    const others = await this.db.drizzle
      .select(repoColumns)
      .from(t.repos)
      .where(and(or(inArray(t.repos.folderId, [...folderIds]), inArray(t.repos.id, own)), isNull(t.repos.trash)))
      .all();
    return [...byOrg, ...others.filter((r) => !orgs.has(r.orgId))].sort((a, b) => b.createdAt - a.createdAt);
  }

  /** Change repo @a id's name, description or visibility (not its slug: moveRepo). */
  async updateRepo(id: string, to: { name?: string; description?: string | null; visibility?: RepoVisibility }): Promise<Repo> {
    const set: Partial<typeof t.repos.$inferInsert> = {};
    if (to.name !== undefined) set.name = to.name.trim().slice(0, 200) || (await this.repo(id))?.slug;
    if (to.description !== undefined) set.description = to.description === null ? null : to.description.slice(0, 2000);
    if (to.visibility !== undefined) set.visibility = to.visibility;
    if (Object.keys(set).length) await this.db.drizzle.update(t.repos).set(set).where(eq(t.repos.id, id)).run();
    const r = await this.repo(id);
    if (!r) throw new Error(`no repo ${id}`);
    return r;
  }

  // ---- Settings records (FolderSettings) on repos and API tokens; agent review (plans/mcp-agents.md step 5a)

  /** Repo @a id's own settings ({}: none set). */
  async repoSettings(id: string): Promise<FolderSettings> {
    const r = await this.db.drizzle.select({ settings: t.repos.settings }).from(t.repos).where(eq(t.repos.id, id)).get();
    return r?.settings ?? {};
  }

  /** Set repo @a id's settings (@a patch: checked keys; undefined unsets one). */
  async updateRepoSettings(id: string, patch: Record<string, unknown>): Promise<FolderSettings> {
    const next = patched(await this.repoSettings(id), patch);
    await this.db.drizzle.update(t.repos).set({ settings: next }).where(eq(t.repos.id, id)).run();
    return next ?? {};
  }

  /** API token @a keyId's settings ({}: none set). */
  async tokenSettings(keyId: string): Promise<FolderSettings> {
    const r = await this.db.drizzle.select({ settings: t.tokenSettings.settings }).from(t.tokenSettings).where(eq(t.tokenSettings.keyId, keyId)).get();
    return r?.settings ?? {};
  }

  /** The settings of @a userId's tokens that have any, by key id. */
  async userTokenSettings(userId: string): Promise<Map<string, FolderSettings>> {
    const rows = await this.db.drizzle
      .select({ keyId: t.tokenSettings.keyId, settings: t.tokenSettings.settings })
      .from(t.tokenSettings)
      .innerJoin(t.apikey, eq(t.apikey.id, t.tokenSettings.keyId))
      .where(eq(t.apikey.referenceId, userId))
      .all();
    return new Map(rows.map((r) => [r.keyId, r.settings]));
  }

  /** Set @a userId's token @a keyId's settings (@a patch: checked keys; undefined unsets one); false: not their token. */
  async updateTokenSettings(userId: string, keyId: string, patch: Record<string, unknown>): Promise<FolderSettings | false> {
    const key = await this.db.drizzle.select({ owner: t.apikey.referenceId }).from(t.apikey).where(eq(t.apikey.id, keyId)).get();
    if (!key || key.owner !== userId) return false;
    const next = patched(await this.tokenSettings(keyId), patch);
    if (next) await this.db.drizzle.insert(t.tokenSettings).values({ keyId, settings: next }).onConflictDoUpdate({ target: t.tokenSettings.keyId, set: { settings: next } }).run();
    else await this.db.drizzle.delete(t.tokenSettings).where(eq(t.tokenSettings.keyId, keyId)).run();
    return next ?? {};
  }

  /** @a userId's settings for app @a clientId ({}: none set). */
  async appSettings(userId: string, clientId: string): Promise<FolderSettings> {
    const r = await this.db.drizzle
      .select({ settings: t.appSettings.settings })
      .from(t.appSettings)
      .where(and(eq(t.appSettings.userId, userId), eq(t.appSettings.clientId, clientId)))
      .get();
    return r?.settings ?? {};
  }

  /** The apps @a userId lets act for them (an OAuth consent each), oldest first, with their settings. */
  async connectedApps(userId: string): Promise<ConnectedApp[]> {
    const rows = await this.db.drizzle
      .select({ clientId: t.oauthClient.clientId, name: t.oauthClient.name, uri: t.oauthClient.uri, icon: t.oauthClient.icon, since: t.oauthConsent.createdAt, settings: t.appSettings.settings })
      .from(t.oauthConsent)
      .innerJoin(t.oauthClient, eq(t.oauthClient.clientId, t.oauthConsent.clientId))
      .leftJoin(t.appSettings, and(eq(t.appSettings.userId, t.oauthConsent.userId), eq(t.appSettings.clientId, t.oauthConsent.clientId)))
      .where(eq(t.oauthConsent.userId, userId))
      .orderBy(asc(t.oauthConsent.createdAt))
      .all();
    return rows.map((r) => ({ clientId: r.clientId, name: r.name ?? r.clientId, uri: r.uri, icon: r.icon, since: r.since.getTime(), settings: r.settings ?? {} }));
  }

  /** App @a clientId's name, as its metadata gives it (its client id without one); null: no such app. */
  async appName(clientId: string): Promise<string | null> {
    const r = await this.db.drizzle.select({ name: t.oauthClient.name }).from(t.oauthClient).where(eq(t.oauthClient.clientId, clientId)).get();
    return r ? (r.name ?? clientId) : null;
  }

  /** Whether @a userId lets app @a clientId act for them now (an access token outlives a disconnect otherwise). */
  async appConnected(userId: string, clientId: string): Promise<boolean> {
    const r = await this.db.drizzle
      .select({ id: t.oauthConsent.id })
      .from(t.oauthConsent)
      .where(and(eq(t.oauthConsent.userId, userId), eq(t.oauthConsent.clientId, clientId)))
      .get();
    return r !== undefined;
  }

  /** Set @a userId's settings for app @a clientId (@a patch: checked keys); false: they haven't connected it. */
  async updateAppSettings(userId: string, clientId: string, patch: Record<string, unknown>): Promise<FolderSettings | false> {
    if (!(await this.appConnected(userId, clientId))) return false;
    const next = patched(await this.appSettings(userId, clientId), patch);
    const where = and(eq(t.appSettings.userId, userId), eq(t.appSettings.clientId, clientId));
    if (next) await this.db.drizzle.insert(t.appSettings).values({ userId, clientId, settings: next }).onConflictDoUpdate({ target: [t.appSettings.userId, t.appSettings.clientId], set: { settings: next } }).run();
    else await this.db.drizzle.delete(t.appSettings).where(where).run();
    return next ?? {};
  }

  /** Disconnect app @a clientId from @a userId: their consent and its tokens go (its settings stay, for a
   *  reconnect). False: it wasn't connected. */
  async disconnectApp(userId: string, clientId: string): Promise<boolean> {
    if (!(await this.appConnected(userId, clientId))) return false;
    const mine = <T extends typeof t.oauthConsent | typeof t.oauthAccessToken | typeof t.oauthRefreshToken>(x: T) => and(eq(x.userId, userId), eq(x.clientId, clientId));
    await this.db.drizzle.delete(t.oauthAccessToken).where(mine(t.oauthAccessToken)).run();
    await this.db.drizzle.delete(t.oauthRefreshToken).where(mine(t.oauthRefreshToken)).run();
    await this.db.drizzle.delete(t.oauthConsent).where(mine(t.oauthConsent)).run();
    return true;
  }

  /**
   * Whether an agent's edit to repo @a repoId (as @a agent, if one) must wait for review: the levels that say so
   * (its API token or app, the repo, the folders it's in, nearest first, then its org), empty when none do. The
   * strictest wins: any one is enough.
   */
  async agentReview(repoId: string, agent: AgentIdentity | null): Promise<AgentReviewRule[]> {
    const repo = await this.repo(repoId);
    if (!repo) throw new Error(`no repo ${repoId}`);
    const out: AgentReviewRule[] = [];
    if (agent?.via === "token" && (await this.tokenSettings(agent.tokenId)).agentReview === "review") out.push({ level: "token", name: agent.name });
    if (agent?.via === "app" && (await this.appSettings(agent.userId, agent.appId)).agentReview === "review") out.push({ level: "app", name: agent.name });
    if ((await this.repoSettings(repoId)).agentReview === "review") out.push({ level: "repo", name: repo.name });
    const tree = await this.folderTree(repo.orgId);
    for (const f of tree.chain(repo.folderId)) if (f.settings.agentReview === "review") out.push({ level: "folder", name: tree.path(f.id) });
    const org = await this.orgSettings(repo.orgId);
    if (org?.agentReview === "review") out.push({ level: "org", name: (await this.orgById(repo.orgId))?.slug ?? repo.orgId });
    return out;
  }

  /** Remove repo @a id for good (an upload KiCad refused, or an empty repo deleted: nothing refers to it). */
  async deleteRepo(id: string): Promise<void> {
    await this.db.drizzle.delete(t.repos).where(eq(t.repos.id, id)).run();
  }

  /** Put repo @a id in trash folder @a folder (its documents' deletion: trash.ts), or take it out (null). Its
   *  name stays taken meanwhile (freeSlug), so a restore gets it back. */
  async trashRepo(id: string, folder: string | null): Promise<void> {
    await this.db.drizzle.update(t.repos).set({ trash: folder }).where(eq(t.repos.id, id)).run();
  }

  /** The repos of orgs @a orgIds not in the trash, newest first. */
  async reposIn(orgIds: readonly string[]): Promise<Repo[]> {
    if (!orgIds.length) return [];
    return this.db.drizzle
      .select(repoColumns)
      .from(t.repos)
      .where(and(inArray(t.repos.orgId, [...new Set(orgIds)]), isNull(t.repos.trash)))
      .orderBy(desc(t.repos.createdAt))
      .all();
  }

  /** Every repo not in the trash, newest first (a server admin's list: repo-http.ts). */
  async allRepos(): Promise<Repo[]> {
    return this.db.drizzle.select(repoColumns).from(t.repos).where(isNull(t.repos.trash)).orderBy(desc(t.repos.createdAt)).all();
  }

  /** Up to @a limit public repos (visibility public, in an org that allows public repos) not in the trash,
   *  newest first. (Whether the server allows them is the caller's: access.ts.) */
  async publicRepos(limit: number): Promise<Repo[]> {
    return this.db.drizzle
      .select(repoColumns)
      .from(t.repos)
      .innerJoin(t.organization, eq(t.organization.id, t.repos.orgId))
      .where(and(eq(t.repos.visibility, "public"), isNull(t.repos.trash), sql`coalesce(${t.organization.allowPublicRepos}, 1) = 1`))
      .orderBy(desc(t.repos.createdAt))
      .limit(limit)
      .all();
  }

  // ---- Orgs for the pages (accounts-http.ts)

  /** The orgs @a userId is a member of, with their role and settings: their personal org first, then by slug. */
  async userOrgs(userId: string): Promise<(Org & OrgSettings & { role: OrgRole })[]> {
    const rows = await this.db.drizzle
      .select({ ...orgColumns, role: t.member.role })
      .from(t.member)
      .innerJoin(t.organization, eq(t.organization.id, t.member.organizationId))
      .where(eq(t.member.userId, userId))
      .orderBy(asc(t.organization.slug))
      .all();
    const orgs = rows.map((r) => ({ ...orgRow(r), role: r.role as OrgRole }));
    return [...orgs.filter((o) => o.personalOf === userId), ...orgs.filter((o) => o.personalOf !== userId)];
  }

  async orgById(id: string): Promise<Org | null> {
    const r = await this.db.drizzle
      .select({ id: t.organization.id, slug: t.organization.slug, name: t.organization.name, personalOf: t.organization.personalOf })
      .from(t.organization)
      .where(eq(t.organization.id, id))
      .get();
    return r ?? null;
  }

  /** Org @a slug with its settings, or null. */
  async orgWithSettings(slug: string): Promise<(Org & OrgSettings) | null> {
    const main = await this.mainOrgSlug(slug);
    if (main === null) return null;
    const r = await this.db.drizzle.select(orgColumns).from(t.organization).where(eq(t.organization.slug, main)).get();
    return r ? orgRow(r) : null;
  }

  /** Org @a orgId's members, by name: each one's handle is their personal org's slug (null: none yet). */
  async orgMembers(orgId: string): Promise<{ memberId: string; userId: string; name: string; handle: string | null; role: OrgRole; since: number }[]> {
    const personal = alias(t.organization, "personal");
    const rows = await this.db.drizzle
      .select({ memberId: t.member.id, userId: t.user.id, name: t.user.name, handle: personal.slug, role: t.member.role, since: t.member.createdAt })
      .from(t.member)
      .innerJoin(t.user, eq(t.user.id, t.member.userId))
      .leftJoin(personal, eq(personal.personalOf, t.user.id))
      .where(eq(t.member.organizationId, orgId))
      .orderBy(asc(t.user.name))
      .all();
    return rows.map((r) => ({ ...r, role: r.role as OrgRole, since: r.since.getTime() }));
  }

  /** The user whose handle (their personal org's slug) is @a handle, or null. */
  async userByHandle(handle: string): Promise<{ id: string; name: string; email: string } | null> {
    const main = await this.mainOrgSlug(handle);
    if (main === null) return null;
    const r = await this.db.drizzle
      .select({ id: t.user.id, name: t.user.name, email: t.user.email })
      .from(t.organization)
      .innerJoin(t.user, eq(t.user.id, t.organization.personalOf))
      .where(eq(t.organization.slug, main))
      .get();
    return r ?? null;
  }

  /** Org @a orgId's invitations still open (better-auth's, by email), with who each one is for. */
  async orgInvitations(orgId: string): Promise<{ id: string; userId: string | null; name: string | null; handle: string | null; role: OrgRole; expiresAt: number }[]> {
    const personal = alias(t.organization, "personal");
    const rows = await this.db.drizzle
      .select({ id: t.invitation.id, userId: t.user.id, name: t.user.name, handle: personal.slug, role: t.invitation.role, expiresAt: t.invitation.expiresAt })
      .from(t.invitation)
      .leftJoin(t.user, eq(t.user.email, t.invitation.email))
      .leftJoin(personal, eq(personal.personalOf, t.user.id))
      .where(and(eq(t.invitation.organizationId, orgId), eq(t.invitation.status, "pending"), gt(t.invitation.expiresAt, new Date())))
      .orderBy(asc(t.invitation.createdAt))
      .all();
    return rows.map((r) => ({ ...r, role: (r.role ?? "viewer") as OrgRole, expiresAt: r.expiresAt.getTime() }));
  }

  /** The invitations open for user @a userId (by their email), with the org and who sent each. */
  async userInvitations(userId: string): Promise<{ id: string; org: { slug: string; name: string }; role: OrgRole; inviter: string; expiresAt: number }[]> {
    const me = await this.db.drizzle.select({ email: t.user.email }).from(t.user).where(eq(t.user.id, userId)).get();
    if (!me) return [];
    const inviter = alias(t.user, "inviter");
    const rows = await this.db.drizzle
      .select({ id: t.invitation.id, slug: t.organization.slug, orgName: t.organization.name, role: t.invitation.role, inviter: inviter.name, expiresAt: t.invitation.expiresAt })
      .from(t.invitation)
      .innerJoin(t.organization, eq(t.organization.id, t.invitation.organizationId))
      .innerJoin(inviter, eq(inviter.id, t.invitation.inviterId))
      .where(and(eq(t.invitation.email, me.email), eq(t.invitation.status, "pending"), gt(t.invitation.expiresAt, new Date())))
      .orderBy(asc(t.invitation.createdAt))
      .all();
    return rows.map((r) => ({ id: r.id, org: { slug: r.slug, name: r.orgName }, role: (r.role ?? "viewer") as OrgRole, inviter: r.inviter, expiresAt: r.expiresAt.getTime() }));
  }

  // ---- View state (app/src/viewstate.ts): each user's own view of a board or project

  async viewState(userId: string, key: string): Promise<unknown> {
    const r = await this.db.drizzle.select({ state: t.viewStates.state }).from(t.viewStates).where(and(eq(t.viewStates.userId, userId), eq(t.viewStates.key, key))).get();
    return r?.state ?? null;
  }

  async setViewState(userId: string, key: string, state: unknown): Promise<void> {
    const updatedAt = Date.now();
    await this.db.drizzle
      .insert(t.viewStates)
      .values({ userId, key, state, updatedAt })
      .onConflictDoUpdate({ target: [t.viewStates.userId, t.viewStates.key], set: { state, updatedAt } })
      .run();
  }

  // ---- A repo's refs (URL routing reads them here, never waking git)

  async refs(repoId: string): Promise<RepoRef[]> {
    return this.db.drizzle
      .select({ refName: t.repoRefs.refName, sha: t.repoRefs.sha, kind: t.repoRefs.kind })
      .from(t.repoRefs)
      .where(eq(t.repoRefs.repoId, repoId))
      .orderBy(asc(t.repoRefs.refName))
      .all();
  }

  /** Replace repo @a repoId's refs with @a refs (git's list after a change). */
  async setRefs(repoId: string, refs: RepoRef[]): Promise<void> {
    // One transaction (on D1: one batch)
    this.db.drizzle.transaction((tx) => {
      tx.delete(t.repoRefs).where(eq(t.repoRefs.repoId, repoId)).run();
      if (refs.length) tx.insert(t.repoRefs).values(refs.map((r) => ({ repoId, ...r }))).run();
    });
  }
}
