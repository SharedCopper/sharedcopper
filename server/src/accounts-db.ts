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
import { and, asc, eq, isNull } from "drizzle-orm";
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

  /** @a userId's role in org @a orgId, or null when they aren't a member. */
  async role(userId: string, orgId: string): Promise<OrgRole | null> {
    const r = await this.db.drizzle
      .select({ role: t.member.role })
      .from(t.member)
      .where(and(eq(t.member.userId, userId), eq(t.member.organizationId, orgId)))
      .get();
    return (r?.role as OrgRole | undefined) ?? null;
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
      visibility: o.visibility ?? "private",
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

  /** Remove repo @a id for good (an upload KiCad refused: nothing else refers to it yet). */
  async deleteRepo(id: string): Promise<void> {
    await this.db.drizzle.delete(t.repos).where(eq(t.repos.id, id)).run();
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
