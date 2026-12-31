// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Usage quotas (plans/usage-quotas.md): what each org may use of the server, and what it uses. Five quotas, each
// counted per org (a user's personal org is the user):
//
//   private-repos  its repos that aren't public, outside the trash
//   storage        the bytes of its repos' documents, files, history and git, outside the trash
//   job-minutes    the time its jobs ran on the server's job worker (DRC, ERC, exports, renders, zone fills, MCAD)
//                  or its router (an autoroute), per calendar month (UTC); not their wait in a queue, or paused
//   open-docs      its documents open in a page at once (a WebSocket client on them)
//   ai-credits     the credits its AI use took, per calendar month (UTC) (ai/meter.ts charges them and checks them; a
//                  user's AI use is charged to their personal org, plans/ai-allowance.md)
//
// The limits are the server's (QUOTAS: "off", or e.g. "private-repos=3,storage=500MB,job-minutes=120,open-docs=10";
// a quota left out has no limit; a server admin's personal org has none of them), and a server admin may set an
// org's own over them (org_quota_overrides). That is
// the seam for plans later: limits(orgId) is the one place that says what an org may use.
//
// Going over never takes anything away, and never stops anyone getting their data out: a quota blocks only what
// would use more of it (a new private repo, an upload, an import or a push, one more open document). Job minutes block
// nothing: past them an org's jobs run in the background, after everyone else's (route-queue.ts).
// Downloads, git fetches and the server's own work (thumbnails, README renders, mirrors) are not counted.

import { and, eq, sql } from "drizzle-orm";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { JobKind, OrgUsage, QuotaKind, QuotaLimits } from "../../app/src/account-types.ts";
import { formatBytes } from "../../app/src/bytes.ts";
import type { AccountsDb, Org } from "./accounts-db.ts";
import type { MetaDb } from "./db.ts";
import * as t from "./db/schema.ts";
import type { JobMeter } from "./jobs.ts";
import type { Standing } from "./route-queue.ts";
import { parseOwnedLibraryDoc } from "./library-docs.ts";
import { OWNERS } from "./owned-libs.ts";

export const NO_LIMITS: QuotaLimits = { privateRepos: null, storageBytes: null, jobMinutes: null, openDocs: null, aiCredits: null };

/** QUOTAS's names for the quotas. */
const NAMES: Record<string, QuotaKind> = { "private-repos": "privateRepos", storage: "storageBytes", "job-minutes": "jobMinutes", "open-docs": "openDocs", "ai-credits": "aiCredits" };

/** Storage sizes, in SI units (1 MB = 1,000,000 bytes). */
const UNITS: Record<string, number> = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 };

const QUOTAS_FORMAT =
  'QUOTAS must be "off" (no limits) or limits like "private-repos=3,storage=500MB,job-minutes=120,open-docs=10,ai-credits=500" (a quota left out has no limit)';

/** The server's limits from QUOTAS (required: "off" says there are none). Throws for anything else. */
export function quotasPolicy(value: string | undefined): QuotaLimits {
  if (value === undefined || !value.trim()) throw new Error(`${QUOTAS_FORMAT}; it is not set`);
  if (value.trim() === "off") return { ...NO_LIMITS };
  const limits = { ...NO_LIMITS };
  const seen = new Set<string>();
  for (const part of value.split(",")) {
    const m = /^\s*([a-z-]+)\s*=\s*(\S+)\s*$/.exec(part);
    const kind = m ? NAMES[m[1]] : undefined;
    if (!m || !kind) throw new Error(`${QUOTAS_FORMAT} (got ${JSON.stringify(part.trim())})`);
    if (seen.has(m[1])) throw new Error(`QUOTAS names ${m[1]} twice`);
    seen.add(m[1]);
    if (kind === "storageBytes") {
      const s = /^(\d+(?:\.\d+)?)(B|KB|MB|GB|TB)$/i.exec(m[2]);
      if (!s) throw new Error(`QUOTAS storage must be a size like 500MB or 2GB (got ${JSON.stringify(m[2])})`);
      limits.storageBytes = Math.round(Number(s[1]) * UNITS[s[2].toUpperCase()]);
    } else {
      if (!/^\d+$/.test(m[2])) throw new Error(`QUOTAS ${m[1]} must be a whole number (got ${JSON.stringify(m[2])})`);
      limits[kind] = Number(m[2]);
    }
  }
  return limits;
}

/** What QUOTAS says, for the server's log. */
export function describeLimits(l: QuotaLimits): string {
  if (Object.values(l).every((v) => v === null)) return "none (QUOTAS=off)";
  const one = (name: string, v: number | null, f: (v: number) => string = String) => `${name} ${v === null ? "no limit" : f(v)}`;
  return [
    one("private repos", l.privateRepos),
    one("storage", l.storageBytes, formatBytes),
    one("job minutes a month", l.jobMinutes),
    one("open documents", l.openDocs),
    one("AI credits a month", l.aiCredits),
  ].join(", ");
}

/** Refused for a quota: a 403 naming it, its use and where the org's usage is shown. */
export class QuotaError extends Error {
  readonly status = 403;
  readonly quota: QuotaKind;

  constructor(quota: QuotaKind, message: string) {
    super(message);
    this.name = "QuotaError";
    this.quota = quota;
  }
}

/** The calendar month (UTC) that time @a ms is in: its key ("2026-12"), start and the next one's start. */
export function monthOf(ms: number): { key: string; start: number; resets: number } {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  return { key: `${y}-${String(m + 1).padStart(2, "0")}`, start: Date.UTC(y, m, 1), resets: Date.UTC(y, m + 1, 1) };
}

/** What a repo's storage is measured from: the data directory's paths that hold it (data-dir relative, as blob keys). */
export interface StorageMeter {
  /** The bytes under @a paths (directories or files; missing ones are 0). */
  bytes(paths: readonly string[]): Promise<number>;
}

/** Files under the data directory (blobs.ts FsBlobStore's layout, journals and git beside them). */
export class FsStorageMeter implements StorageMeter {
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  async bytes(paths: readonly string[]): Promise<number> {
    let total = 0;
    for (const p of paths) total += await this.walk(join(this.root, p));
    return total;
  }

  private async walk(path: string): Promise<number> {
    let s;
    try {
      // (lstat: a link is counted as itself, never followed)
      s = await lstat(path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return 0;
      throw e;
    }
    if (!s.isDirectory()) return s.size;
    let total = 0;
    for (const name of await readdir(path)) total += await this.walk(join(path, name));
    return total;
  }
}

export interface QuotasOptions {
  /** The server's limits (QUOTAS). */
  limits: QuotaLimits;
  accounts: AccountsDb;
  db: MetaDb;
  meter: StorageMeter;
  /** The documents open in a page now (doc-host.ts DocHost.inUse). */
  inUse: () => Iterable<string>;
  /** The repo document @a docId is in (main.ts docRepoId), or null. */
  docRepo: (docId: string) => string | null;
  /** Whether the server has AI on (AI; plans/ai-allowance.md): personal orgs' usage shows their AI credits. */
  ai?: boolean;
  /** A repo's measured size is kept this long before it's measured again, unless it changed (ms). */
  storageTtlMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

export class Quotas {
  readonly server: QuotaLimits;
  private readonly opts: QuotasOptions;
  /** Whether the server has the AI assistant (a personal org's credits count, an org's owners can turn it off). */
  readonly hasAi: boolean;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;
  /** Repo id -> its measured bytes, and when; dropped when it changes. */
  private readonly sizes = new Map<string, { bytes: number; at: number }>();
  private readonly ttl: number;

  constructor(opts: QuotasOptions) {
    this.opts = opts;
    this.hasAi = !!opts.ai;
    this.server = opts.limits;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? console.error;
    this.ttl = opts.storageTtlMs ?? 10 * 60_000;
  }

  /** A server admin's limits for org @a orgId (null: none, the server's apply). */
  async override(orgId: string): Promise<Partial<QuotaLimits> | null> {
    const row = await this.opts.accounts.drizzle.select({ limits: t.orgQuotaOverrides.limits }).from(t.orgQuotaOverrides).where(eq(t.orgQuotaOverrides.orgId, orgId)).get();
    return row ? pickLimits(row.limits) : null;
  }

  /** Set org @a orgId's own limits (null: remove them, the server's apply). */
  async setOverride(orgId: string, limits: Partial<QuotaLimits> | null, by: string | null): Promise<void> {
    const d = this.opts.accounts.drizzle;
    if (!limits || !Object.keys(limits).length) {
      await d.delete(t.orgQuotaOverrides).where(eq(t.orgQuotaOverrides.orgId, orgId)).run();
      return;
    }
    const row = { orgId, limits: limits as Record<string, number | null>, at: this.now(), by };
    await d.insert(t.orgQuotaOverrides).values(row).onConflictDoUpdate({ target: t.orgQuotaOverrides.orgId, set: { limits: row.limits, at: row.at, by } }).run();
  }

  /** What org @a orgId may use: the server's limits, with its own over them. A server admin's personal org has none
   *  of the server's (Cameron, 2026-12-12: "i'm admin"); its own, if an admin sets them, still apply. */
  async limits(orgId: string): Promise<QuotaLimits> {
    return { ...(await this.base(orgId)), ...(await this.override(orgId)) };
  }

  /** What org @a orgId may use without its own limits: the server's (none for a server admin's personal org). */
  async base(orgId: string): Promise<QuotaLimits> {
    return (await this.adminsOwn(orgId)) ? { ...NO_LIMITS } : { ...this.server };
  }

  /** Whether org @a orgId is a server admin's personal org. */
  private async adminsOwn(orgId: string): Promise<boolean> {
    const personalOf = (await this.opts.accounts.orgById(orgId))?.personalOf;
    return personalOf ? ((await this.opts.accounts.userInfo(personalOf))?.admin ?? false) : false;
  }

  /** Org @a orgId's private repos outside the trash. */
  async privateRepos(orgId: string): Promise<number> {
    return (await this.opts.accounts.orgRepos(orgId)).filter((r) => r.visibility === "private").length;
  }

  /** Repo @a repoId's bytes: its projects' directories (their files, documents, history, git and thumbnails) and its
   *  boards' (a project's, one uploaded alone), outside the trash. Measured again once old or changed. */
  async repoBytes(repoId: string): Promise<number> {
    const kept = this.sizes.get(repoId);
    if (kept && this.now() - kept.at < this.ttl) return kept.bytes;
    const c = this.opts.db.repoContent(repoId);
    const paths = [
      ...c.projects.map((p) => `projects/${p.id}`),
      ...c.projects.flatMap((p) => (p.board ? [`boards/${p.board}`] : [])),
      ...c.boards.map((b) => `boards/${b.id}`),
    ];
    const bytes = await this.opts.meter.bytes(paths);
    this.sizes.set(repoId, { bytes, at: this.now() });
    return bytes;
  }

  /** Repo @a repoId's files changed (an upload, an import, a push, an edit, a deletion): measure it again. */
  storageChanged(repoId: string) {
    this.sizes.delete(repoId);
  }

  /** Org @a orgId's storage: its repos' bytes, outside the trash, and its libraries', which for a personal org are its
   *  user's own (owned-libs.ts). */
  async storage(orgId: string): Promise<number> {
    let total = await this.libraryBytes(orgId);
    for (const r of await this.opts.accounts.orgRepos(orgId)) total += await this.repoBytes(r.id);
    return total;
  }

  /** The bytes of the libraries of org @a orgId, or of the user whose personal org it is, with the documents of those
   *  that were edited. */
  private async libraryBytes(orgId: string): Promise<number> {
    const user = (await this.opts.accounts.orgById(orgId))?.personalOf;
    const owner = user ?? orgId;
    const { files, dir } = OWNERS[user ? "user" : "org"];
    const row = await this.opts.accounts.drizzle
      .select({ bytes: sql`coalesce(sum(${files.bytes}), 0)`.mapWith(Number) })
      .from(files)
      .where(eq(files.ownerId, owner))
      .get();
    return (row?.bytes ?? 0) + (await this.opts.meter.bytes([`${dir}/${owner}/lib`]));
  }

  /** The ms org @a orgId's jobs ran in the month that time @a at is in. */
  async jobMs(orgId: string, at = this.now()): Promise<number> {
    const row = await this.opts.accounts.drizzle
      .select({ ms: t.jobTime.ms })
      .from(t.jobTime)
      .where(and(eq(t.jobTime.orgId, orgId), eq(t.jobTime.month, monthOf(at).key)))
      .get();
    return row?.ms ?? 0;
  }

  /** The minutes of that by what the jobs were. */
  private async jobKinds(orgId: string, at: number): Promise<OrgUsage["jobKinds"]> {
    const rows = await this.opts.accounts.drizzle
      .select({ kind: t.jobTimeKinds.kind, ms: t.jobTimeKinds.ms })
      .from(t.jobTimeKinds)
      .where(and(eq(t.jobTimeKinds.orgId, orgId), eq(t.jobTimeKinds.month, monthOf(at).key)))
      .all();
    return Object.fromEntries(rows.map((r) => [r.kind, r.ms / 60_000]));
  }

  /** Whether org @a orgId's jobs go in their normal turn now, or in the background. */
  async standing(orgId: string): Promise<Standing> {
    const limit = (await this.limits(orgId)).jobMinutes;
    const usedMs = await this.jobMs(orgId);
    return { orgId, background: limit !== null && usedMs >= limit * 60_000, usedMs };
  }

  /** Add @a ms of a @a kind of job to org @a orgId's job time this month. */
  async charge(orgId: string, kind: JobKind, ms: number): Promise<void> {
    if (!(ms > 0)) return;
    const month = monthOf(this.now()).key;
    await this.opts.accounts.drizzle
      .insert(t.jobTime)
      .values({ orgId, month, ms })
      .onConflictDoUpdate({ target: [t.jobTime.orgId, t.jobTime.month], set: { ms: sql`${t.jobTime.ms} + ${ms}` } })
      .run();
    await this.opts.accounts.drizzle
      .insert(t.jobTimeKinds)
      .values({ orgId, month, kind, ms })
      .onConflictDoUpdate({ target: [t.jobTimeKinds.orgId, t.jobTimeKinds.month, t.jobTimeKinds.kind], set: { ms: sql`${t.jobTimeKinds.ms} + ${ms}` } })
      .run();
  }

  /** The credits org @a orgId's AI use took in the month that time @a at is in (ai/meter.ts charges them). */
  async aiCredits(orgId: string, at = this.now()): Promise<number> {
    const row = await this.opts.accounts.drizzle
      .select({ milli: t.aiCredits.milliCredits })
      .from(t.aiCredits)
      .where(and(eq(t.aiCredits.orgId, orgId), eq(t.aiCredits.month, monthOf(at).key)))
      .get();
    return (row?.milli ?? 0) / 1000;
  }

  /** The org document @a docId's repo is in, or whose library it is (a user's own: their personal org), or null (no such document, or a
   *  --doc one). */
  async docOrg(docId: string): Promise<string | null> {
    const library = parseOwnedLibraryDoc(docId);
    if (library) return library.kind === "org" ? library.owner : ((await this.opts.accounts.personalOrg(library.owner))?.id ?? null);
    const repo = this.opts.docRepo(docId);
    return repo ? ((await this.opts.accounts.repo(repo))?.orgId ?? null) : null;
  }

  /** Org @a orgId's documents open in a page now, but @a except. */
  async openDocs(orgId: string, except?: string): Promise<number> {
    let n = 0;
    for (const id of new Set(this.opts.inUse())) if (id !== except && (await this.docOrg(id)) === orgId) n++;
    return n;
  }

  /** What org @a orgId uses of each quota, and its limits. */
  async usage(orgId: string): Promise<OrgUsage> {
    const now = this.now();
    const month = monthOf(now);
    return {
      limits: await this.limits(orgId),
      privateRepos: await this.privateRepos(orgId),
      storageBytes: await this.storage(orgId),
      jobMinutes: (await this.jobMs(orgId, now)) / 60_000,
      jobKinds: await this.jobKinds(orgId, now),
      month: { start: month.start, resets: month.resets },
      openDocs: await this.openDocs(orgId),
      aiCredits: await this.aiCredits(orgId, now),
      ai: this.hasAi && !!(await this.opts.accounts.orgById(orgId))?.personalOf,
    };
  }

  // ---- Checks: each throws QuotaError when org @a orgId may not use more

  /** Before @a adding more private repos in org @a orgId (a new one, one made private, one moved in). */
  async checkPrivateRepos(orgId: string, adding = 1): Promise<void> {
    const limit = (await this.limits(orgId)).privateRepos;
    if (limit === null || adding <= 0) return;
    const n = await this.privateRepos(orgId);
    if (n + adding > limit) {
      const org = await this.org(orgId);
      throw new QuotaError(
        "privateRepos",
        `${org.label} has ${n} private ${n === 1 ? "repo" : "repos"} (limit ${limit}): make one public or delete one first (${org.usage})`,
      );
    }
  }

  /** Before org @a orgId stores more: @a adding bytes when known (an upload, a repo moved in), otherwise any. */
  async checkStorage(orgId: string, adding = 0): Promise<void> {
    const limit = (await this.limits(orgId)).storageBytes;
    if (limit === null) return;
    const used = await this.storage(orgId);
    if (used >= limit || used + adding > limit) {
      const org = await this.org(orgId);
      const what = adding > 0 && used < limit ? `, and this needs ${formatBytes(adding)}` : "";
      throw new QuotaError("storageBytes", `${org.label} uses ${formatBytes(used)} of ${formatBytes(limit)} of storage${what}: delete something to make room (${org.usage})`);
    }
  }

  /** Whether a page may open document @a docId: null if so, otherwise why not (its org's open documents). */
  async admitDoc(docId: string): Promise<string | null> {
    const orgId = await this.docOrg(docId);
    if (!orgId) return null;
    const limit = (await this.limits(orgId)).openDocs;
    if (limit === null) return null;
    // (A document already open in another page adds nothing)
    if (new Set(this.opts.inUse()).has(docId)) return null;
    const n = await this.openDocs(orgId, docId);
    if (n < limit) return null;
    const org = await this.org(orgId);
    return `${org.label} has ${n} documents open (limit ${limit}): one must close, in any tab or a teammate's, before this one opens (${org.usage})`;
  }

  /** Charges the jobs on document @a docId to its org (its repo's org when each job starts: a repo may move). */
  docMeter(docId: string): JobMeter {
    return {
      standing: async () => {
        const orgId = await this.docOrg(docId);
        return orgId ? this.standing(orgId) : null;
      },
      charge: (who, kind, ms) => this.chargeLater(who.orgId, kind, ms),
    };
  }

  /** Charges jobs to org @a orgId (an autoroute outside any document: its requester's own org). */
  orgMeter(orgId: string): JobMeter {
    return { standing: () => this.standing(orgId), charge: (who, kind, ms) => this.chargeLater(who.orgId, kind, ms) };
  }

  private chargeLater(orgId: string, kind: JobKind, ms: number) {
    this.charge(orgId, kind, ms).catch((e) => this.log(`quotas: couldn't count ${Math.round(ms)} ms of jobs for org ${orgId}: ${(e as Error).stack ?? e}`));
  }

  /** Org @a orgId as messages name it, and where its usage is shown. */
  private async org(orgId: string): Promise<{ label: string; usage: string }> {
    const o: Org | null = await this.opts.accounts.orgById(orgId);
    const slug = o?.slug ?? orgId;
    return { label: `"${slug}"`, usage: `usage: /${slug}#usage` };
  }
}

/** The quota keys of @a v (a stored or sent override), each a whole number 0 or more or null. Throws for others. */
export function pickLimits(v: unknown): Partial<QuotaLimits> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("quota limits: expected an object");
  const out: Partial<QuotaLimits> = {};
  for (const [k, x] of Object.entries(v)) {
    if (!(k in NO_LIMITS)) throw new Error(`quota limits: no quota "${k}" (${Object.keys(NO_LIMITS).join(", ")})`);
    if (x !== null && !(typeof x === "number" && Number.isInteger(x) && x >= 0)) throw new Error(`quota limits: ${k} must be a whole number, 0 or more, or null (no limit)`);
    out[k as QuotaKind] = x;
  }
  return out;
}
