// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The repository of global rows (plans/accounts-phase2.md "Decisions"): users, organizations and their
// members today, repos next. Asynchronous, as Cloudflare D1 is (phase 4), though today's backend is the
// server's SQLite file through MetaDb's Drizzle database: every method awaits its statements, so a D1
// backend changes this file and nothing that calls it. Per-document rows stay with MetaDb (synchronous).
//
// better-auth reads and writes the same tables through its own adapter (auth.ts); this file holds what the
// server asks of them itself.

import { generateId } from "better-auth";
import { and, eq } from "drizzle-orm";
import type { MetaDb } from "./db.ts";
import * as t from "./db/schema.ts";
import type { OrgRole } from "./auth.ts";

export interface Org {
  id: string;
  slug: string;
  name: string;
  /** The user whose personal org this is, or null for a shared org. */
  personalOf: string | null;
}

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
}
