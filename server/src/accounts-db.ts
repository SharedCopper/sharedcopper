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
import { and, asc, count, desc, eq, gt, inArray, isNull, like, lt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { createHash, randomBytes } from "node:crypto";
import type { MetaDb } from "./db.ts";
import * as t from "./db/schema.ts";
import type { OrgRole } from "./auth.ts";
import { checkSlug, SlugError, slugProblem, toSlug } from "./slugs.ts";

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

const codeHash = (code: string) => createHash("sha256").update(code).digest("hex");

export type RepoVisibility = "public" | "private";
export type MirrorMergePolicy = "auto-disjoint" | "ff-only";

export interface Repo {
  id: string;
  orgId: string;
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
  slug: t.repos.slug,
  name: t.repos.name,
  description: t.repos.description,
  visibility: t.repos.visibility,
  defaultBranch: t.repos.defaultBranch,
  mirrorMergePolicy: t.repos.mirrorMergePolicy,
  createdAt: t.repos.createdAt,
  createdBy: t.repos.createdBy,
  trash: t.repos.trash,
};

const orgColumns = {
  id: t.organization.id,
  slug: t.organization.slug,
  name: t.organization.name,
  personalOf: t.organization.personalOf,
  allowPublicRepos: t.organization.allowPublicRepos,
  defaultVisibility: t.organization.defaultVisibility,
};

/** An org row with its settings (rows made before the columns had defaults: public repos allowed, new ones private). */
const orgRow = (r: { id: string; slug: string; name: string; personalOf: string | null; allowPublicRepos: boolean | null; defaultVisibility: string | null }): Org & OrgSettings => ({
  id: r.id,
  slug: r.slug,
  name: r.name,
  personalOf: r.personalOf,
  allowPublicRepos: r.allowPublicRepos ?? true,
  defaultVisibility: r.defaultVisibility === "public" ? "public" : "private",
});

/** The branch a new repo starts on: master, as SharedCopper's git remote serves (git.ts GIT_BRANCH). */
export const DEFAULT_BRANCH = "master";

export class AccountsDb {
  private readonly db: MetaDb;

  constructor(db: MetaDb) {
    this.db = db;
  }

  /** For better-auth's adapter. */
  get drizzle() {
    return this.db.drizzle;
  }

  async orgSlugTaken(slug: string): Promise<boolean> {
    const r = await this.db.drizzle.select({ id: t.organization.id }).from(t.organization).where(eq(t.organization.slug, slug)).get();
    return r !== undefined;
  }

  async orgBySlug(slug: string): Promise<Org | null> {
    const r = await this.db.drizzle
      .select({ id: t.organization.id, slug: t.organization.slug, name: t.organization.name, personalOf: t.organization.personalOf })
      .from(t.organization)
      .where(eq(t.organization.slug, slug))
      .get();
    return r ?? null;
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
      .select({ allowPublicRepos: t.organization.allowPublicRepos, defaultVisibility: t.organization.defaultVisibility })
      .from(t.organization)
      .where(eq(t.organization.id, orgId))
      .get();
    if (!r) return null;
    // (Rows made before the columns had their defaults: an org allows public repos; new repos are private)
    return { allowPublicRepos: r.allowPublicRepos ?? true, defaultVisibility: r.defaultVisibility === "public" ? "public" : "private" };
  }

  /** Change org @a orgId's visibility settings (the server's own path; owners also change them through
   *  better-auth's organization update, whose hook purges the same way). */
  async setOrgSettings(orgId: string, s: Partial<OrgSettings>): Promise<void> {
    const set: Partial<typeof t.organization.$inferInsert> = {};
    if (s.allowPublicRepos !== undefined) set.allowPublicRepos = s.allowPublicRepos;
    if (s.defaultVisibility !== undefined) set.defaultVisibility = s.defaultVisibility;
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

  /** @a slug if no repo of org @a orgId has it (nor had it: a redirect), else the first of slug-2, slug-3... free. */
  async freeRepoSlug(orgId: string, slug: string): Promise<string> {
    const org = await this.db.drizzle.select({ slug: t.organization.slug }).from(t.organization).where(eq(t.organization.id, orgId)).get();
    if (!org) throw new Error(`no organization ${orgId}`);
    const taken = async (s: string) =>
      (await this.db.drizzle.select({ id: t.repos.id }).from(t.repos).where(and(eq(t.repos.orgId, orgId), eq(t.repos.slug, s))).get()) !== undefined ||
      (await this.db.drizzle
        .select({ id: t.repoSlugRedirects.repoId })
        .from(t.repoSlugRedirects)
        .where(and(eq(t.repoSlugRedirects.orgSlug, org.slug), eq(t.repoSlugRedirects.repoSlug, s)))
        .get()) !== undefined;
    let s = slug;
    for (let n = 2; slugProblem(s) || (await taken(s)); n++) s = `${slug.slice(0, 39 - String(n).length - 1).replace(/-+$/, "")}-${n}`;
    return s;
  }

  /**
   * A new repo in org @a o.orgId. Its slug is @a o.slug, or one made from its name, numbered when taken.
   * Throws SlugError for an explicit slug that can't name a repo, and when it's taken.
   */
  async createRepo(o: {
    orgId: string;
    name: string;
    slug?: string;
    description?: string | null;
    visibility?: RepoVisibility;
    createdBy?: string | null;
  }): Promise<Repo> {
    let slug: string;
    if (o.slug !== undefined) {
      slug = checkSlug(o.slug);
      if ((await this.freeRepoSlug(o.orgId, slug)) !== slug) throw new SlugError(`"${slug}" is taken in this organization`);
    } else slug = await this.freeRepoSlug(o.orgId, toSlug(o.name) || "repo");
    const repo: Repo = {
      id: generateId(),
      orgId: o.orgId,
      slug,
      name: o.name.trim().slice(0, 200) || slug,
      description: o.description ?? null,
      visibility: o.visibility ?? (await this.orgSettings(o.orgId))?.defaultVisibility ?? "private",
      defaultBranch: DEFAULT_BRANCH,
      mirrorMergePolicy: "auto-disjoint",
      createdAt: Date.now(),
      createdBy: o.createdBy ?? null,
      trash: null,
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

  /** The repo /<orgSlug>/<repoSlug> names now, or the one it named before a rename or transfer
   *  (`redirect`: answer with a 301/308 to its current name). Null: none. Repos in the trash aren't found. */
  async repoByPath(orgSlug: string, repoSlug: string): Promise<{ repo: Repo; redirect: boolean } | null> {
    const now = await this.db.drizzle
      .select(repoColumns)
      .from(t.repos)
      .innerJoin(t.organization, eq(t.organization.id, t.repos.orgId))
      .where(and(eq(t.organization.slug, orgSlug), eq(t.repos.slug, repoSlug), isNull(t.repos.trash)))
      .get();
    if (now) return { repo: now, redirect: false };
    const old = await this.db.drizzle
      .select({ repoId: t.repoSlugRedirects.repoId })
      .from(t.repoSlugRedirects)
      .where(and(eq(t.repoSlugRedirects.orgSlug, orgSlug), eq(t.repoSlugRedirects.repoSlug, repoSlug)))
      .get();
    const r = old && (await this.repo(old.repoId));
    return r && !r.trash ? { repo: r, redirect: true } : null;
  }

  /** The current /<org>/<repo> names of repos @a ids (a repo that's gone is left out). */
  async repoNames(ids: readonly string[]): Promise<Map<string, { org: string; repo: string; orgId: string }>> {
    const out = new Map<string, { org: string; repo: string; orgId: string }>();
    if (!ids.length) return out;
    const rows = await this.db.drizzle
      .select({ id: t.repos.id, repo: t.repos.slug, org: t.organization.slug, orgId: t.organization.id })
      .from(t.repos)
      .innerJoin(t.organization, eq(t.organization.id, t.repos.orgId))
      .where(inArray(t.repos.id, [...new Set(ids)]))
      .all();
    for (const r of rows) out.set(r.id, { org: r.org, repo: r.repo, orgId: r.orgId });
    return out;
  }

  /** Org @a orgId's repos not in the trash, by slug. */
  async orgRepos(orgId: string): Promise<Repo[]> {
    return this.db.drizzle.select(repoColumns).from(t.repos).where(and(eq(t.repos.orgId, orgId), isNull(t.repos.trash))).orderBy(asc(t.repos.slug)).all();
  }

  /** Rename repo @a id to @a slug, or move it to org @a orgId: its old /<org>/<repo> keeps redirecting to it. */
  async moveRepo(id: string, to: { slug?: string; orgId?: string }): Promise<Repo> {
    const r = await this.repo(id);
    if (!r) throw new Error(`no repo ${id}`);
    const orgId = to.orgId ?? r.orgId;
    const slug = to.slug === undefined ? r.slug : checkSlug(to.slug);
    if (orgId === r.orgId && slug === r.slug) return r;
    const oldOrg = await this.db.drizzle.select({ slug: t.organization.slug }).from(t.organization).where(eq(t.organization.id, r.orgId)).get();
    const newOrg = await this.db.drizzle.select({ slug: t.organization.slug }).from(t.organization).where(eq(t.organization.id, orgId)).get();
    if (!oldOrg || !newOrg) throw new Error(`no organization ${!oldOrg ? r.orgId : orgId}`);
    // The new name may be one this repo had before (its own redirect, dropped); anything else must be free
    const ownOld = await this.db.drizzle
      .select({ repoId: t.repoSlugRedirects.repoId })
      .from(t.repoSlugRedirects)
      .where(and(eq(t.repoSlugRedirects.orgSlug, newOrg.slug), eq(t.repoSlugRedirects.repoSlug, slug)))
      .get();
    if (!(ownOld?.repoId === id) && (await this.freeRepoSlug(orgId, slug)) !== slug) throw new SlugError(`"${slug}" is taken in this organization`);
    const now = Date.now();
    // One transaction (on D1: one batch)
    this.db.drizzle.transaction((tx) => {
      tx.delete(t.repoSlugRedirects).where(and(eq(t.repoSlugRedirects.orgSlug, newOrg.slug), eq(t.repoSlugRedirects.repoSlug, slug))).run();
      tx.insert(t.repoSlugRedirects).values({ orgSlug: oldOrg.slug, repoSlug: r.slug, repoId: id, createdAt: now }).run();
      tx.update(t.repos).set({ orgId, slug }).where(eq(t.repos.id, id)).run();
    });
    return { ...r, orgId, slug };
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

  /** Remove repo @a id for good (an upload KiCad refused, or an empty repo deleted: nothing refers to it). */
  async deleteRepo(id: string): Promise<void> {
    await this.db.drizzle.delete(t.repos).where(eq(t.repos.id, id)).run();
  }

  /** Put repo @a id in trash folder @a folder (its documents' deletion: trash.ts), or take it out (null). Its
   *  name stays taken meanwhile (freeRepoSlug), so a restore gets it back. */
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

  /** Org @a slug with its settings, or null. */
  async orgWithSettings(slug: string): Promise<(Org & OrgSettings) | null> {
    const r = await this.db.drizzle.select(orgColumns).from(t.organization).where(eq(t.organization.slug, slug)).get();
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
    const r = await this.db.drizzle
      .select({ id: t.user.id, name: t.user.name, email: t.user.email })
      .from(t.organization)
      .innerJoin(t.user, eq(t.user.id, t.organization.personalOf))
      .where(eq(t.organization.slug, handle))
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
