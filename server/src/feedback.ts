// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Feedback from the app's Send feedback dialog (plans/app-feedback.md; the dialog: app/src/feedback/). It is
// kept on this server, in the `feedback` table (db/schema.ts) with its screenshots and file in the blob store
// (`feedback/<id>/screenshot-<n>.webp|png`, `feedback/<id>/file/<name>`), and read by the server's admins on
// /admin/feedback. When the sender asks, a copy goes to the SharedCopper developers (FEEDBACK_UPSTREAM_URL): the
// table's upstream columns are its outbox, which FeedbackUpstream sends with backoff.
//
//   GET   /api/feedback                          signed in: what the dialog may offer here (FeedbackConfig)
//   POST  /api/feedback                          signed in: multipart, `feedback` (JSON FeedbackSubmit),
//                                                `screenshot-0`..`screenshot-2` (WebP or PNG), optional `file`;
//                                                201 {id}. At most FEEDBACK_LIMITS.perHour per user per hour (429)
//   GET, POST /api/boards/<board>/mcad/<peer>/report   the same two for an MCAD tool (the SolidWorks add-in's
//                                                problem reports), with its link code instead of an account
//                                                (mcad/api.ts). There is no user: metadata.peer, written here, says
//                                                which tool; the page is its board's; perHour holds for each tool
//   GET   /api/admin/feedback?status=&before=    server admins: the newest first (FeedbackSummary[]), 50 a page
//   GET   /api/admin/feedback/<id>               server admins: one in full (FeedbackDetail)
//   PATCH /api/admin/feedback/<id>               server admins: {status: new|read|done}
//   GET   /api/admin/feedback/<id>/screenshot/<n>, /file   server admins: its screenshots and file
//
// Admin routes answer 401 signed out and 404 to anyone else, as if they weren't there.
//
// The upstream copy (the receiver: sharedcopper.com's POST /api/app-feedback, plans/app-feedback.md "Upstream
// receiver"): multipart, `feedback` (JSON, at most 64 KB: id, instance, revision, kind, text, email only when the
// sender let the developers reply, and the rest as extra keys), `screenshot-<n>` and `file` (at most 10 MB; a
// bigger one stays here, and `fileOmitted` says so). 200/201: sent (the receiver dedupes on instance + id, so a
// retry is safe); 400 or 413: failed for good; anything else (429, 5xx, 404 before the receiver is live, no
// connection): tried again with backoff, until FeedbackUpstream.GIVE_UP_MS after it was sent here.

import { and, asc, count, desc, eq, gt, isNull, lt, lte, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable, Transform } from "node:stream";
import { FEEDBACK_KINDS, FEEDBACK_LIMITS, type FeedbackConfig, type FeedbackDetail, type FeedbackKind, type FeedbackPick, type FeedbackStatus, type FeedbackSubmit, type FeedbackSummary } from "../../app/src/feedback-types.ts";
import type { Viewer } from "./access.ts";
import type { BlobStore } from "./blobs.ts";
import type { MetaDb } from "./db.ts";
import * as t from "./db/schema.ts";
import { bad, cacheHeaders, isolation, json, readJson } from "./http.ts";
import type { ReportingPeer } from "./mcad/api.ts";

/** The receiver's limits (plans/app-feedback.md "Upstream receiver"). */
export const UPSTREAM_LIMITS = { json: 64 * 1024, fileBytes: 10 * 1024 * 1024 };
export const DEFAULT_UPSTREAM_URL = "https://sharedcopper.com/api/app-feedback";

/** A UUIDv7 (RFC 9562): 48 bits of ms since the epoch, then random bits; sorts by time. */
export function uuidv7(now = Date.now()) {
  const b = randomBytes(16);
  b.writeUIntBE(now, 0, 6);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** What an image's bytes are (not what the browser called it): its extension, or null for neither. */
export function imageType(data: Uint8Array): "webp" | "png" | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...data.subarray(from, to));
  if (data.length > 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  if (data.length > 8 && data[0] === 0x89 && ascii(1, 4) === "PNG" && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a) return "png";
  return null;
}

/** A file name safe as a blob key's last part and a download's name: its base name, plain characters only. */
export function safeFileName(name: string) {
  const base = name.split(/[\\/]/).pop() ?? "";
  const safe = base.replace(/[^A-Za-z0-9._ -]/g, "_").replace(/^[. ]+/, "").slice(0, 120).trim();
  return safe || "file";
}

type Row = typeof t.feedback.$inferSelect;

/** The feedback table: global rows, asynchronous as accounts-db.ts (D1 when hosted). */
export class FeedbackDb {
  private readonly db: MetaDb;

  constructor(db: MetaDb) {
    this.db = db;
  }

  private get d() {
    return this.db.drizzle;
  }

  async insert(row: typeof t.feedback.$inferInsert) {
    await this.d.insert(t.feedback).values(row).run();
  }

  /** How many @a userId sent since @a since (ms). */
  async sentSince(userId: string, since: number): Promise<number> {
    return (await this.d.select({ n: count() }).from(t.feedback).where(and(eq(t.feedback.userId, userId), gt(t.feedback.createdAt, since))).get())!.n;
  }

  /** How many MCAD tool @a peerId sent since @a since (ms). */
  async sentByPeerSince(peerId: string, since: number): Promise<number> {
    const isPeer = sql`json_extract(${t.feedback.metadata}, '$.peer.id') = ${peerId}`;
    return (await this.d.select({ n: count() }).from(t.feedback).where(and(isNull(t.feedback.userId), gt(t.feedback.createdAt, since), isPeer)).get())!.n;
  }

  async get(id: string): Promise<Row | null> {
    return (await this.d.select().from(t.feedback).where(eq(t.feedback.id, id)).get()) ?? null;
  }

  /** Newest first: @a limit rows older than @a before (an id: UUIDv7s sort by time), of @a status if given. */
  async list(o: { status?: FeedbackStatus; before?: string; limit: number }): Promise<Row[]> {
    const where = and(o.status ? eq(t.feedback.status, o.status) : undefined, o.before ? lt(t.feedback.id, o.before) : undefined);
    return this.d.select().from(t.feedback).where(where).orderBy(desc(t.feedback.id)).limit(o.limit).all();
  }

  /** Oldest first: @a limit rows newer than @a after (an id; none: from the first). */
  async after(after: string | undefined, limit: number): Promise<Row[]> {
    return this.d.select().from(t.feedback).where(after ? gt(t.feedback.id, after) : undefined).orderBy(asc(t.feedback.id)).limit(limit).all();
  }

  async counts(): Promise<Record<FeedbackStatus, number>> {
    const rows = await this.d.select({ status: t.feedback.status, n: count() }).from(t.feedback).groupBy(t.feedback.status).all();
    const out: Record<FeedbackStatus, number> = { new: 0, read: 0, done: 0 };
    for (const r of rows) out[r.status] = r.n;
    return out;
  }

  async setStatus(id: string, status: FeedbackStatus): Promise<void> {
    await this.d.update(t.feedback).set({ status }).where(eq(t.feedback.id, id)).run();
  }

  /** Copies due to be sent at @a now, oldest first. */
  async due(now: number, limit: number): Promise<Row[]> {
    return this.d.select().from(t.feedback).where(and(eq(t.feedback.upstream, "pending"), lte(t.feedback.upstreamNext, now))).orderBy(asc(t.feedback.upstreamNext)).limit(limit).all();
  }

  /** When the next pending copy is due (ms), or null when none is pending. */
  async nextDue(): Promise<number | null> {
    const r = await this.d.select({ at: t.feedback.upstreamNext }).from(t.feedback).where(eq(t.feedback.upstream, "pending")).orderBy(asc(t.feedback.upstreamNext)).limit(1).get();
    return r?.at ?? null;
  }

  async upstreamResult(id: string, r: { upstream: "pending" | "sent" | "failed"; attempts: number; next: number | null; error: string | null; upstreamId?: string | null }) {
    await this.d
      .update(t.feedback)
      .set({ upstream: r.upstream, upstreamAttempts: r.attempts, upstreamNext: r.next, upstreamError: r.error, ...(r.upstreamId !== undefined ? { upstreamId: r.upstreamId } : {}) })
      .where(eq(t.feedback.id, id))
      .run();
  }

  /** Users by id: name, email, and handle (their personal org's slug). */
  async users(ids: readonly string[]): Promise<Map<string, { name: string; email: string; handle: string | null }>> {
    const out = new Map<string, { name: string; email: string; handle: string | null }>();
    for (const id of new Set(ids)) {
      const u = await this.d.select({ name: t.user.name, email: t.user.email }).from(t.user).where(eq(t.user.id, id)).get();
      if (!u) continue;
      const org = await this.d.select({ slug: t.organization.slug }).from(t.organization).where(eq(t.organization.personalOf, id)).get();
      out.set(id, { name: u.name, email: u.email, handle: org?.slug ?? null });
    }
    return out;
  }
}

export interface FeedbackHttp {
  feedback: FeedbackDb;
  blobs: BlobStore;
  /** Who sent a request (auth.ts Auth.viewer). */
  viewer(req: IncomingMessage): Promise<Viewer | null>;
  /** Copies to the developers are on (FEEDBACK_UPSTREAM_URL); null: off. */
  upstream: FeedbackUpstream | null;
  now?: () => number;
}

/** Answer @a req if it is one of the feedback routes (@a parts: its path's segments); whether it was. */
export async function feedbackRoute(d: FeedbackHttp, req: IncomingMessage, res: ServerResponse, parts: string[], query: URLSearchParams): Promise<boolean> {
  if (parts[0] !== "api") return false;
  if (parts[1] === "feedback" && parts.length === 2) {
    await submitOrConfig(d, req, res);
    return true;
  }
  if (parts[1] === "admin" && parts[2] === "feedback") {
    await admin(d, req, res, parts.slice(3), query);
    return true;
  }
  return false;
}

async function submitOrConfig(d: FeedbackHttp, req: IncomingMessage, res: ServerResponse) {
  const viewer = await d.viewer(req);
  if (!viewer) return json(res, 401, { error: "sign in to send feedback" });
  if (req.method === "GET") return json(res, 200, { upstream: d.upstream !== null } satisfies FeedbackConfig);
  if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
  const now = (d.now ?? Date.now)();
  if ((await d.feedback.sentSince(viewer.userId, now - 3_600_000)) >= FEEDBACK_LIMITS.perHour)
    return json(res, 429, { error: `you've sent ${FEEDBACK_LIMITS.perHour} feedback reports in the last hour: try again later` });
  await receive(d, req, res, now, (s) => {
    // (metadata.peer is this server's own word for an MCAD tool: peerReport)
    const { peer: _peer, ...metadata } = s.metadata;
    return { ...s, metadata, userId: viewer.userId };
  });
}

/**
 * A problem report from MCAD tool @a peer (its link code already checked, mcad/api.ts). GET: what its form may offer;
 * POST: the report, in the form the dialog sends.
 */
export async function peerReport(d: FeedbackHttp, peer: ReportingPeer, req: IncomingMessage, res: ServerResponse) {
  if (req.method === "GET") return json(res, 200, { upstream: d.upstream !== null } satisfies FeedbackConfig);
  const now = (d.now ?? Date.now)();
  if ((await d.feedback.sentByPeerSince(peer.id, now - 3_600_000)) >= FEEDBACK_LIMITS.perHour)
    return json(res, 429, { error: `this link has sent ${FEEDBACK_LIMITS.perHour} reports in the last hour: try again later` });
  // (No account, so no email for a reply)
  await receive(d, req, res, now, (s) => ({ ...s, reply: false, page: `/?doc=${encodeURIComponent(peer.board)}`, metadata: { ...s.metadata, peer }, userId: null }));
}

/** Read, check and keep one feedback; @a from says who sent it, whatever the form claims. */
async function receive(d: FeedbackHttp, req: IncomingMessage, res: ServerResponse, now: number, from: (s: FeedbackSubmit) => FeedbackSubmit & { userId: string | null }) {
  const form = await readLimitedForm(req, FEEDBACK_LIMITS.screenshots * FEEDBACK_LIMITS.screenshotBytes + FEEDBACK_LIMITS.fileBytes + FEEDBACK_LIMITS.json + 256 * 1024);
  const raw = form.get("feedback");
  if (typeof raw !== "string") throw bad(400, "missing the feedback field (JSON)");
  if (Buffer.byteLength(raw) > FEEDBACK_LIMITS.json) throw bad(413, `your message and details are larger than ${FEEDBACK_LIMITS.json >> 10} KB: turn off some details and try again`);
  const s = from(checkSubmit(raw));
  if (s.upstream && !d.upstream) throw bad(400, "this server doesn't send copies to the SharedCopper developers");

  const shots: { name: string; data: Uint8Array }[] = [];
  for (const [k, v] of form.entries()) {
    if (k === "feedback" || k === "file") continue;
    const m = /^screenshot-(\d)$/.exec(k);
    if (!m || !(v instanceof File)) throw bad(400, `unexpected field ${JSON.stringify(k)}`);
    if (Number(m[1]) !== shots.length) throw bad(400, "screenshots go in order: screenshot-0, screenshot-1, ...");
    if (shots.length >= FEEDBACK_LIMITS.screenshots) throw bad(400, `at most ${FEEDBACK_LIMITS.screenshots} screenshots`);
    if (v.size > FEEDBACK_LIMITS.screenshotBytes) throw bad(413, `a screenshot is larger than ${FEEDBACK_LIMITS.screenshotBytes >> 20} MB`);
    const data = new Uint8Array(await v.arrayBuffer());
    const type = imageType(data);
    if (!type) throw bad(400, `${k} isn't a WebP or PNG image`);
    shots.push({ name: `screenshot-${shots.length}.${type}`, data });
  }
  const file = form.get("file");
  let attached: { name: string; data: Uint8Array } | null = null;
  if (file !== null) {
    if (!(file instanceof File)) throw bad(400, "file must be a file");
    if (file.size > FEEDBACK_LIMITS.fileBytes) throw bad(413, `the file is larger than ${FEEDBACK_LIMITS.fileBytes >> 20} MB`);
    attached = { name: safeFileName(file.name), data: new Uint8Array(await file.arrayBuffer()) };
  }

  const id = uuidv7(now);
  for (const shot of shots) await d.blobs.put(`feedback/${id}/${shot.name}`, shot.data);
  if (attached) await d.blobs.put(`feedback/${id}/file/${attached.name}`, attached.data);
  await d.feedback.insert({
    id,
    userId: s.userId,
    kind: s.kind,
    text: s.text,
    page: s.page,
    picks: s.picks,
    metadata: s.metadata,
    screenshots: shots.map((x) => x.name),
    fileName: attached?.name ?? null,
    fileSize: attached?.data.length ?? null,
    createdAt: now,
    status: "new",
    upstream: s.upstream ? "pending" : "none",
    upstreamReply: s.upstream && s.reply,
    upstreamAttempts: 0,
    upstreamNext: s.upstream ? now : null,
    upstreamError: null,
    upstreamId: null,
  });
  if (s.upstream) d.upstream?.wake();
  json(res, 201, { id });
}

/** The `feedback` field, checked: what the dialog sends, nothing else. */
function checkSubmit(raw: string): FeedbackSubmit {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch (e) {
    throw bad(400, `the feedback field isn't JSON: ${(e as Error).message}`);
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw bad(400, "the feedback field must be a JSON object");
  const o = v as Record<string, unknown>;
  if (!FEEDBACK_KINDS.includes(o.kind as FeedbackKind)) throw bad(400, `kind must be one of ${FEEDBACK_KINDS.join(", ")}`);
  const text = typeof o.text === "string" ? o.text.trim() : "";
  if (!text) throw bad(400, "write a message");
  if (text.length > FEEDBACK_LIMITS.text) throw bad(400, `the message is longer than ${FEEDBACK_LIMITS.text} characters`);
  const page = typeof o.page === "string" ? o.page.slice(0, 2000) : "";
  if (!page.startsWith("/")) throw bad(400, "page must be the page's path");
  if (!Array.isArray(o.picks) || o.picks.length > FEEDBACK_LIMITS.picks) throw bad(400, `picks must be a list of at most ${FEEDBACK_LIMITS.picks}`);
  for (const p of o.picks)
    if (!p || typeof p !== "object" || !["board", "schematic", "ui"].includes((p as { kind?: string }).kind ?? "")) throw bad(400, "each pick is a board, schematic, or UI pick");
  if (!o.metadata || typeof o.metadata !== "object" || Array.isArray(o.metadata)) throw bad(400, "metadata must be an object");
  return {
    kind: o.kind as FeedbackKind,
    text,
    page,
    picks: o.picks as FeedbackPick[],
    metadata: o.metadata as Record<string, unknown>,
    upstream: o.upstream === true,
    reply: o.reply === true,
  };
}

/** A multipart body of at most @a max bytes (counted as it streams, whatever Content-Length says). */
async function readLimitedForm(req: IncomingMessage, max: number): Promise<FormData> {
  if (Number(req.headers["content-length"] ?? 0) > max) throw bad(413, `the feedback is larger than ${Math.round(max / 2 ** 20)} MB`);
  if (!/^multipart\/form-data\b/i.test(String(req.headers["content-type"] ?? ""))) throw bad(400, "send multipart/form-data");
  let size = 0;
  const counted = req.pipe(
    new Transform({
      transform(chunk: Buffer, _enc, done) {
        size += chunk.length;
        done(size > max ? bad(413, `the feedback is larger than ${Math.round(max / 2 ** 20)} MB`) : null, chunk);
      },
    }),
  );
  req.on("error", (e) => counted.destroy(e));
  const request = new Request("http://feedback/", {
    method: "POST",
    headers: { "content-type": String(req.headers["content-type"]) },
    body: Readable.toWeb(counted) as ReadableStream,
    duplex: "half",
  } as RequestInit);
  try {
    return await request.formData();
  } catch (e) {
    if (size > max) throw bad(413, `the feedback is larger than ${Math.round(max / 2 ** 20)} MB`);
    throw bad(400, `bad multipart body: ${(e as Error).message}`);
  }
}

/** The MCAD tool a report came from, by its name on the board (null: a person's feedback). */
function toolOf(row: Row): string | null {
  return row.userId === null ? ((row.metadata.peer as ReportingPeer | undefined)?.name ?? null) : null;
}

/** One feedback in full (the admin page's, and support.ts's). */
export async function feedbackDetail(db: FeedbackDb, row: Row): Promise<FeedbackDetail> {
  const u = row.userId ? (await db.users([row.userId])).get(row.userId) : undefined;
  const body: FeedbackDetail = {
    id: row.id,
    kind: row.kind,
    text: row.text,
    page: row.page,
    createdAt: row.createdAt,
    status: row.status,
    user: u && row.userId ? { id: row.userId, ...u } : null,
    tool: toolOf(row),
    screenshots: row.screenshots.length,
    picks: row.picks.length,
    pickList: row.picks as FeedbackPick[],
    metadata: row.metadata,
    hasFile: row.fileName !== null,
    file: row.fileName !== null ? { name: row.fileName, size: row.fileSize ?? 0 } : null,
    upstream: row.upstream,
    upstreamReply: row.upstreamReply,
    upstreamAttempts: row.upstreamAttempts,
    upstreamError: row.upstreamError,
    upstreamId: row.upstreamId,
    upstreamAt: row.upstreamNext,
  };
  return body;
}

async function admin(d: FeedbackHttp, req: IncomingMessage, res: ServerResponse, rest: string[], query: URLSearchParams) {
  const viewer = await d.viewer(req);
  if (!viewer) return json(res, 401, { error: "sign in first" });
  if (!viewer.admin) return json(res, 404, { error: "unknown endpoint" });
  const reading = req.method === "GET" || req.method === "HEAD";
  if (rest.length === 0) {
    if (!reading) return json(res, 405, { error: "method not allowed" });
    const status = query.get("status");
    if (status !== null && status !== "new" && status !== "read" && status !== "done") throw bad(400, "status is new, read or done");
    const before = query.get("before") ?? undefined;
    if (before !== undefined && !UUID.test(before)) throw bad(400, "before is a feedback id");
    const rows = await d.feedback.list({ status: status ?? undefined, before, limit: 50 });
    const users = await d.feedback.users(rows.flatMap((r) => (r.userId ? [r.userId] : [])));
    const items: FeedbackSummary[] = rows.map((r) => {
      const u = r.userId ? users.get(r.userId) : undefined;
      return {
        id: r.id,
        kind: r.kind,
        excerpt: r.text.length > 240 ? `${r.text.slice(0, 240)}…` : r.text,
        page: r.page,
        createdAt: r.createdAt,
        status: r.status,
        user: u && r.userId ? { id: r.userId, name: u.name, handle: u.handle } : null,
        tool: toolOf(r),
        screenshots: r.screenshots.length,
        picks: r.picks.length,
        hasFile: r.fileName !== null,
        upstream: r.upstream,
      };
    });
    return json(res, 200, { items, counts: await d.feedback.counts(), more: rows.length === 50 });
  }
  const id = rest[0];
  const row = UUID.test(id) ? await d.feedback.get(id) : null;
  if (!row) return json(res, 404, { error: "no such feedback" });
  if (rest.length === 1) {
    if (req.method === "PATCH") {
      const b = await readJson(req);
      if (b.status !== "new" && b.status !== "read" && b.status !== "done") throw bad(400, "status is new, read or done");
      await d.feedback.setStatus(id, b.status);
      return json(res, 200, { id, status: b.status });
    }
    if (!reading) return json(res, 405, { error: "method not allowed" });
    return json(res, 200, await feedbackDetail(d.feedback, row));
  }
  if (!reading) return json(res, 405, { error: "method not allowed" });
  let key: string | null = null;
  let type = "application/octet-stream";
  let download: string | null = null;
  if (rest.length === 3 && rest[1] === "screenshot" && /^\d$/.test(rest[2]) && Number(rest[2]) < row.screenshots.length) {
    const name = row.screenshots[Number(rest[2])];
    key = `feedback/${id}/${name}`;
    type = name.endsWith(".png") ? "image/png" : "image/webp";
  } else if (rest.length === 2 && rest[1] === "file" && row.fileName) {
    key = `feedback/${id}/file/${row.fileName}`;
    download = row.fileName;
  }
  const data = key ? await d.blobs.get(key) : null;
  if (!data) return json(res, 404, { error: "no such file" });
  res.writeHead(200, {
    ...isolation,
    "Content-Type": type,
    "Content-Length": String(data.length),
    ...(download ? { "Content-Disposition": `attachment; filename="${download}"` } : {}),
    ...cacheHeaders("private"),
  });
  res.end(req.method === "HEAD" ? undefined : data);
}

/** FEEDBACK_UPSTREAM_URL: the receiver's URL (default: the developers'), or null for "off". */
export function upstreamUrlFromEnv(value: string | undefined, publicUrl: string | null): string | null {
  const v = value?.trim();
  if (v === "off") return null;
  if (v !== undefined && v !== "" && !/^https?:\/\/[^/]+/.test(v)) throw new Error(`FEEDBACK_UPSTREAM_URL must be an http(s) URL or off (got ${JSON.stringify(value)})`);
  if (!publicUrl) {
    // The copy says which server it came from: without PUBLIC_URL it can't
    if (v) throw new Error("FEEDBACK_UPSTREAM_URL needs PUBLIC_URL (each copy names the server it came from); set PUBLIC_URL, or FEEDBACK_UPSTREAM_URL=off");
    return null;
  }
  return v || DEFAULT_UPSTREAM_URL;
}

interface UpstreamOptions {
  url: string;
  /** PUBLIC_URL: the instance the copies come from. */
  instance: string;
  revision: string | null;
  feedback: FeedbackDb;
  blobs: BlobStore;
  log: (line: string) => void;
  fetch?: typeof fetch;
  now?: () => number;
}

/**
 * The outbox's sender: posts each pending copy to the receiver, one at a time (the receiver takes 5 a minute from
 * one address), and records the outcome. Retries back off from a minute, doubling, to two hours apart; a copy is
 * given up (failed, with the last error) once it is GIVE_UP_MS old or has had MAX_ATTEMPTS tries.
 */
export class FeedbackUpstream {
  static readonly GIVE_UP_MS = 24 * 3_600_000;
  static readonly MAX_ATTEMPTS = 20;
  /** Between two sends (the receiver's rate limit is 5 a minute per address). */
  static readonly SPACING_MS = 15_000;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;

  private readonly o: UpstreamOptions;

  constructor(o: UpstreamOptions) {
    this.o = o;
  }

  get url() {
    return this.o.url;
  }

  private now() {
    return (this.o.now ?? Date.now)();
  }

  /** Start sending (what's pending from before a restart too). */
  start() {
    this.stopped = false;
    this.schedule(0);
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** A copy was added: send it soon. */
  wake() {
    if (!this.stopped && !this.running) this.schedule(0);
  }

  private schedule(ms: number) {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, ms);
    this.timer.unref();
  }

  private async run() {
    if (this.running) return;
    this.running = (async () => {
      try {
        const sent = await this.sendNext();
        const next = await this.o.feedback.nextDue();
        if (next !== null) this.schedule(Math.max(sent ? FeedbackUpstream.SPACING_MS : 0, next - this.now()));
      } catch (e) {
        this.o.log(`feedback upstream: ${(e as Error).message}`);
        this.schedule(60_000);
      }
    })();
    try {
      await this.running;
    } finally {
      this.running = null;
    }
  }

  /** Send the oldest due copy, if any; whether one was tried. */
  async sendNext(): Promise<boolean> {
    const [row] = await this.o.feedback.due(this.now(), 1);
    if (!row) return false;
    const attempts = row.upstreamAttempts + 1;
    let outcome: { ok: true; upstreamId: string | null } | { ok: false; error: string; retry: boolean };
    try {
      outcome = await this.post(row);
    } catch (e) {
      outcome = { ok: false, error: (e as Error).message || String(e), retry: true };
    }
    const now = this.now();
    if (outcome.ok) {
      await this.o.feedback.upstreamResult(row.id, { upstream: "sent", attempts, next: now, error: null, upstreamId: outcome.upstreamId });
      this.o.log(`feedback upstream: sent ${row.id}`);
    } else if (!outcome.retry || attempts >= FeedbackUpstream.MAX_ATTEMPTS || now - row.createdAt >= FeedbackUpstream.GIVE_UP_MS) {
      await this.o.feedback.upstreamResult(row.id, { upstream: "failed", attempts, next: now, error: outcome.error });
      this.o.log(`feedback upstream: gave up on ${row.id} after ${attempts} tries: ${outcome.error}`);
    } else {
      const delay = Math.min(60_000 * 2 ** (attempts - 1), 2 * 3_600_000);
      await this.o.feedback.upstreamResult(row.id, { upstream: "pending", attempts, next: now + delay, error: outcome.error });
    }
    return true;
  }

  /** The request for @a row (exported for the tests through sendNext). */
  private async post(row: Row): Promise<{ ok: true; upstreamId: string | null } | { ok: false; error: string; retry: boolean }> {
    const email = row.upstreamReply && row.userId ? ((await this.o.feedback.users([row.userId])).get(row.userId)?.email ?? null) : null;
    const fileTooBig = row.fileName !== null && (row.fileSize ?? 0) > UPSTREAM_LIMITS.fileBytes;
    const body = upstreamJson(row, { instance: this.o.instance, revision: this.o.revision, email, fileOmitted: fileTooBig ? `larger than ${UPSTREAM_LIMITS.fileBytes >> 20} MB: kept on the instance` : null });
    const form = new FormData();
    form.set("feedback", body);
    for (const [n, name] of row.screenshots.entries()) {
      const data = await this.o.blobs.get(`feedback/${row.id}/${name}`);
      if (!data) return { ok: false, error: `screenshot ${name} is missing from the blob store`, retry: false };
      form.set(`screenshot-${n}`, new Blob([data as Uint8Array<ArrayBuffer>], { type: name.endsWith(".png") ? "image/png" : "image/webp" }), name);
    }
    if (row.fileName && !fileTooBig) {
      const data = await this.o.blobs.get(`feedback/${row.id}/file/${row.fileName}`);
      if (!data) return { ok: false, error: `the file ${row.fileName} is missing from the blob store`, retry: false };
      form.set("file", new Blob([data as Uint8Array<ArrayBuffer>], { type: "application/octet-stream" }), row.fileName);
    }
    const r = await (this.o.fetch ?? fetch)(this.o.url, { method: "POST", body: form, signal: AbortSignal.timeout(60_000), redirect: "error" });
    const text = await r.text();
    let answer: { id?: unknown; error?: unknown } = {};
    try {
      answer = JSON.parse(text) as typeof answer;
    } catch {
      // (not JSON: the status says what happened)
    }
    if (r.status === 200 || r.status === 201) return { ok: true, upstreamId: typeof answer.id === "string" ? answer.id : null };
    const error = `${r.status} ${r.statusText}${typeof answer.error === "string" ? `: ${answer.error}` : text && !text.startsWith("<") ? `: ${text.slice(0, 200)}` : ""}`;
    return { ok: false, error, retry: r.status !== 400 && r.status !== 413 };
  }
}

/** The `feedback` field of the upstream copy of @a row (at most UPSTREAM_LIMITS.json: the metadata goes first). */
export function upstreamJson(row: Row, o: { instance: string; revision: string | null; email: string | null; fileOmitted: string | null }): string {
  const base = {
    id: row.id,
    instance: o.instance,
    revision: o.revision ?? "unknown",
    kind: row.kind,
    text: row.text,
    ...(o.email ? { email: o.email } : {}),
    createdAt: new Date(row.createdAt).toISOString(),
    page: row.page,
    screenshots: row.screenshots.length,
    file: row.fileName ? { name: row.fileName, size: row.fileSize ?? 0 } : null,
    ...(o.fileOmitted ? { fileOmitted: o.fileOmitted } : {}),
  };
  // An MCAD tool's copy leaves out who linked it: the copies carry no names (docs/guide/feedback.md)
  const { linkedBy: _linkedBy, ...peer } = (row.metadata.peer ?? {}) as Partial<ReportingPeer>;
  const metadata = row.metadata.peer ? { ...row.metadata, peer } : row.metadata;
  const full = JSON.stringify({ ...base, picks: row.picks, metadata });
  if (Buffer.byteLength(full) <= UPSTREAM_LIMITS.json) return full;
  const noMeta = JSON.stringify({ ...base, picks: row.picks, metadataOmitted: "too large for the copy: kept on the instance" });
  if (Buffer.byteLength(noMeta) <= UPSTREAM_LIMITS.json) return noMeta;
  return JSON.stringify({ ...base, picksOmitted: "too large for the copy: kept on the instance", metadataOmitted: "too large for the copy: kept on the instance" });
}
