// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Read-only routes for a support tool (the SharedCopper CRM; docs/deploy.md): it finds the account behind
// an email and reads the feedback sent here, with a support key (auth.ts SUPPORT_PERMISSIONS; made by admin.ts
// `support-key create`, owned by a server admin). A support key works here only, and nothing here takes anything
// else: no session, no ordinary token.
//
//   GET /api/support/accounts?q=<text>   up to 20 accounts (SupportAccount[]): an email (exact, any case), an
//                                        account id, a handle or org slug (its owners), or part of a name
//   GET /api/support/accounts/<id>       one account in full (SupportAccountDetail)
//   GET /api/support/feedback?after=<id> the feedback sent here, oldest first, 50 a page, after @a after (an id;
//                                        none: from the first): {items: FeedbackDetail & {url}[], more}
//
// 401 without a support key, or with any other credential. Every answer is class `private` (http.ts).

import { count, desc, eq, like, max, or } from "drizzle-orm";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { FeedbackDetail } from "../../app/src/feedback-types.ts";
import type { AccountsDb } from "./accounts-db.ts";
import { PASSKEY_EMAIL_DOMAIN, type Auth } from "./auth.ts";
import * as t from "./db/schema.ts";
import { feedbackDetail, type FeedbackDb } from "./feedback.ts";
import { bad, json } from "./http.ts";

/** An account, as a search lists it. */
export interface SupportAccount {
  id: string;
  name: string;
  /** Their handle (their personal org's slug), or null. */
  handle: string | null;
  /** Their email; null for an account made with a passkey alone (it has none). */
  email: string | null;
  /** ms since the epoch (UTC) */
  createdAt: number;
  admin: boolean;
  banned: boolean;
  /** Their page on this server (their personal org), or null without PUBLIC_URL or a handle. */
  url: string | null;
}

/** One account in full. */
export interface SupportAccountDetail extends SupportAccount {
  emailVerified: boolean;
  banReason: string | null;
  /** ms since the epoch, or null: no end. */
  banExpires: number | null;
  /** How they sign in: how many passkeys, and the providers they've linked (github, google, an OIDC id). */
  signIn: { passkeys: number; providers: string[] };
  /** Their latest session's last use, ms since the epoch; null for none. */
  lastActiveAt: number | null;
  orgs: { slug: string; name: string; role: string; personal: boolean; repos: number; url: string | null }[];
  /** The terms they last accepted (effective dates), or null. */
  terms: { terms: string; privacy: string; at: number } | null;
  /** How much feedback they've sent here. */
  feedback: number;
}

export interface SupportHttp {
  auth: Auth;
  accounts: AccountsDb;
  /** The feedback store (feedback.ts), or null on a server without one. */
  feedback: FeedbackDb | null;
  /** PUBLIC_URL, for links into this server. */
  publicUrl: string | null;
}

const SEARCH_LIMIT = 20;
const FEEDBACK_PAGE = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const realEmail = (email: string) => (email.toLowerCase().endsWith(`@${PASSKEY_EMAIL_DOMAIN}`) ? null : email);

/** Answer @a req if it is one of the support routes (@a parts: its path's segments); whether it was. */
export async function supportRoute(d: SupportHttp, req: IncomingMessage, res: ServerResponse, parts: string[], query: URLSearchParams): Promise<boolean> {
  if (parts[0] !== "api" || parts[1] !== "support") return false;
  const key = await d.auth.supportKey(req);
  if (key === null || key === "invalid") {
    json(res, 401, { error: "a support key is required (Authorization: Bearer scp_...; admin.ts support-key create)" }, { "WWW-Authenticate": 'Bearer realm="support"' });
    return true;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    json(res, 405, { error: "method not allowed: the support routes only read" });
    return true;
  }
  const db = new SupportDb(d.accounts, d.publicUrl);
  if (parts[2] === "accounts" && parts.length === 3) {
    const q = (query.get("q") ?? "").trim();
    if (!q) throw bad(400, "q is required: an email, account id, handle, org slug, or part of a name");
    if (q.length > 200) throw bad(400, "q: at most 200 characters");
    json(res, 200, { accounts: await db.search(q) });
    return true;
  }
  if (parts[2] === "accounts" && parts.length === 4) {
    const a = await db.detail(decodeURIComponent(parts[3]), d.feedback);
    if (!a) json(res, 404, { error: "no such account" });
    else json(res, 200, a);
    return true;
  }
  if (parts[2] === "feedback" && parts.length === 3) {
    if (!d.feedback) {
      json(res, 200, { items: [], more: false });
      return true;
    }
    const after = query.get("after") ?? undefined;
    if (after !== undefined && !UUID.test(after)) throw bad(400, "after is a feedback id");
    const rows = await d.feedback.after(after, FEEDBACK_PAGE);
    const items: (FeedbackDetail & { url: string | null })[] = [];
    for (const r of rows) items.push({ ...(await feedbackDetail(d.feedback, r)), url: d.publicUrl ? `${d.publicUrl}/admin/feedback?id=${r.id}` : null });
    json(res, 200, { items, more: rows.length === FEEDBACK_PAGE });
    return true;
  }
  json(res, 404, { error: "unknown endpoint" });
  return true;
}

/** The support routes' queries. */
export class SupportDb {
  private readonly accounts: AccountsDb;
  private readonly publicUrl: string | null;

  constructor(accounts: AccountsDb, publicUrl: string | null) {
    this.accounts = accounts;
    this.publicUrl = publicUrl;
  }

  private get d() {
    return this.accounts.drizzle;
  }

  private url(slug: string | null) {
    return this.publicUrl && slug ? `${this.publicUrl}/${encodeURIComponent(slug)}` : null;
  }

  /** The accounts @a q may mean, best first: by email, id, handle or org slug (its owners), then by name. */
  async search(q: string): Promise<SupportAccount[]> {
    const ids: string[] = [];
    const add = (id: string | null | undefined) => {
      if (id && !ids.includes(id)) ids.push(id);
    };
    if (q.includes("@")) add(await this.accounts.userByEmail(q));
    else {
      add((await this.d.select({ id: t.user.id }).from(t.user).where(eq(t.user.id, q)).get())?.id);
      const org = await this.accounts.orgBySlug(q.toLowerCase()).catch(() => null);
      if (org?.personalOf) add(org.personalOf);
      else if (org) for (const m of await this.accounts.orgMembers(org.id)) if (m.role === "owner") add(m.userId);
      if (q.length >= 2) {
        const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        const named = await this.d
          .select({ id: t.user.id })
          .from(t.user)
          .where(or(like(t.user.name, pattern), like(t.user.login, pattern)))
          .orderBy(desc(t.user.createdAt))
          .limit(SEARCH_LIMIT)
          .all();
        for (const n of named) add(n.id);
      }
    }
    const out: SupportAccount[] = [];
    for (const id of ids.slice(0, SEARCH_LIMIT)) {
      const a = await this.summary(id);
      if (a) out.push(a);
    }
    return out;
  }

  /** Account @a id as a search lists it, or null. */
  async summary(id: string): Promise<SupportAccount | null> {
    const u = await this.d.select().from(t.user).where(eq(t.user.id, id)).get();
    if (!u) return null;
    const handle = (await this.accounts.personalOrg(id))?.slug ?? null;
    return {
      id: u.id,
      name: u.name,
      handle,
      email: realEmail(u.email),
      createdAt: u.createdAt.getTime(),
      admin: u.role === "admin",
      banned: u.banned ?? false,
      url: this.url(handle),
    };
  }

  /** Account @a id in full, or null. */
  async detail(id: string, feedback: FeedbackDb | null): Promise<SupportAccountDetail | null> {
    const base = await this.summary(id);
    if (!base) return null;
    const u = (await this.d.select().from(t.user).where(eq(t.user.id, id)).get())!;
    const providers = await this.d.select({ p: t.account.providerId }).from(t.account).where(eq(t.account.userId, id)).all();
    const passkeys = (await this.d.select({ n: count() }).from(t.passkey).where(eq(t.passkey.userId, id)).get())?.n ?? 0;
    const last = (await this.d.select({ at: max(t.session.updatedAt) }).from(t.session).where(eq(t.session.userId, id)).get())?.at ?? null;
    const terms = await this.d
      .select({ terms: t.termsAcceptances.terms, privacy: t.termsAcceptances.privacy, at: t.termsAcceptances.at })
      .from(t.termsAcceptances)
      .where(eq(t.termsAcceptances.userId, id))
      .orderBy(desc(t.termsAcceptances.at))
      .get();
    const orgs = [];
    for (const o of await this.accounts.userOrgs(id)) {
      const repos = (await this.accounts.orgRepos(o.id)).length;
      orgs.push({ slug: o.slug, name: o.name, role: o.role, personal: o.personalOf === id, repos, url: this.url(o.slug) });
    }
    const sent = feedback ? ((await this.d.select({ n: count() }).from(t.feedback).where(eq(t.feedback.userId, id)).get())?.n ?? 0) : 0;
    return {
      ...base,
      emailVerified: u.emailVerified,
      banReason: u.banReason ?? null,
      banExpires: u.banExpires ? u.banExpires.getTime() : null,
      signIn: { passkeys, providers: [...new Set(providers.map((p) => p.p).filter((p) => p !== "credential"))] },
      lastActiveAt: last === null ? null : last instanceof Date ? last.getTime() : Number(last),
      orgs,
      terms: terms ?? null,
      feedback: sent,
    };
  }

  /** This server's support keys (admin.ts `support-key list`), newest first. */
  async keys(): Promise<{ id: string; name: string | null; owner: string; createdAt: string; lastRequest: string | null; enabled: boolean }[]> {
    const rows = await this.d
      .select({ id: t.apikey.id, name: t.apikey.name, owner: t.user.email, createdAt: t.apikey.createdAt, lastRequest: t.apikey.lastRequest, enabled: t.apikey.enabled, permissions: t.apikey.permissions })
      .from(t.apikey)
      .innerJoin(t.user, eq(t.user.id, t.apikey.referenceId))
      .orderBy(desc(t.apikey.createdAt))
      .all();
    return rows
      .filter((r) => r.permissions && "support" in (JSON.parse(r.permissions) as Record<string, unknown>))
      .map((r) => ({ id: r.id, name: r.name, owner: r.owner, createdAt: r.createdAt.toISOString(), lastRequest: r.lastRequest?.toISOString() ?? null, enabled: r.enabled ?? true }));
  }

  /** Delete support key @a id; whether there was one. */
  async revokeKey(id: string): Promise<boolean> {
    const k = (await this.keys()).find((x) => x.id === id);
    if (!k) return false;
    await this.d.delete(t.apikey).where(eq(t.apikey.id, id)).run();
    return true;
  }
}
