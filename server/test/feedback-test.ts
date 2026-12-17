// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Feedback (server/src/feedback.ts, plans/app-feedback.md), on a fresh database, without the core, through the same
// handler main.ts mounts (the viewer comes from a test header instead of a session):
//
//  - GET /api/feedback: signed in only; says whether copies for the developers are on
//  - POST /api/feedback: the message, screenshots (checked by their bytes: WebP or PNG), a file; what's refused
//    (kind, empty or long text, screenshots out of order, too many, too big, not images, a copy when copies are off)
//  - the per-user hourly limit
//  - the admin routes: 401 signed out, 404 for non-admins; the list, a feedback in full, status, its files
//  - the upstream outbox: what the copy holds (the email only when the sender let the developers reply), sent on
//    201 with the receiver's id, retried with backoff on 5xx, 429 and no connection, failed for good on 400 and 413
//    and after a day; the JSON kept under the receiver's 64 KB
//  - an MCAD tool's problem reports (mcad/api.ts GET, POST /mcad/<peer>/report): its link code only, kept under the
//    tool's name, its own hourly limit, and a copy that doesn't name who linked it
//  - FEEDBACK_UPSTREAM_URL: the default, off, a bad value, and the need for PUBLIC_URL
//
//   node --test server/test/feedback-test.ts

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FeedbackDetail, FeedbackSummary } from "../../app/src/feedback-types.ts";
import type { Viewer } from "../src/access.ts";
import { FsBlobStore } from "../src/blobs.ts";
import { DB_FILE, MetaDb } from "../src/db.ts";
import * as t from "../src/db/schema.ts";
import { DEFAULT_UPSTREAM_URL, FeedbackDb, feedbackRoute, FeedbackUpstream, imageType, peerReport, safeFileName, upstreamJson, upstreamUrlFromEnv, uuidv7, type FeedbackHttp } from "../src/feedback.ts";
import { mcadApi, mcadPeerCall } from "../src/mcad/api.ts";
import { McadError, type McadExchange } from "../src/mcad/exchange.ts";

const dir = mkdtempSync(join(tmpdir(), "sc-feedback-"));
const meta = new MetaDb(join(dir, DB_FILE));
const blobs = new FsBlobStore(dir);
const feedback = new FeedbackDb(meta);

const users: Record<string, Viewer> = {
  ada: { userId: "u-ada", name: "Ada", admin: false, via: "session" },
  root: { userId: "u-root", name: "Root", admin: true, via: "session" },
  bob: { userId: "u-bob", name: "Bob", admin: false, via: "session" },
};
for (const [handle, v] of Object.entries(users)) {
  meta.drizzle.insert(t.user).values({ id: v.userId, name: v.name, email: `${handle}@example.com`, emailVerified: true, createdAt: new Date(), updatedAt: new Date(), role: v.admin ? "admin" : null }).run();
  meta.drizzle.insert(t.organization).values({ id: `o-${handle}`, name: v.name, slug: handle, createdAt: new Date(), personalOf: v.userId }).run();
}

let clock = Date.UTC(2026, 11, 10, 12);
const viewer = async (req: IncomingMessage) => users[String(req.headers["x-test-user"] ?? "")] ?? null;
/** The upstream copies' requests, and what the mock receiver answers next. */
const sent: { url: string; form: FormData }[] = [];
let answer: () => Response = () => new Response(JSON.stringify({ id: "r-1" }), { status: 201 });
const upstream = new FeedbackUpstream({
  url: "https://receiver.test/api/app-feedback",
  instance: "https://app.example.com",
  revision: "abc1234",
  feedback,
  blobs,
  log: () => {},
  now: () => clock,
  fetch: (async (url: string, init: RequestInit) => {
    sent.push({ url, form: init.body as FormData });
    return answer();
  }) as typeof fetch,
});
// (No timer: the tests call sendNext themselves)
upstream.stop();
const d: FeedbackHttp = { feedback, blobs, viewer, upstream, now: () => clock };
let upstreamOn = true;

/** Board b1's MCAD tools: what mcad/api.ts asks the exchange (its own tests: mcad-test.ts). */
const peers: Record<string, { code: string | null; name: string }> = { sw: { code: "c0de", name: "SolidWorks on Bench" }, file: { code: null, name: "CircuitWorks" } };
const exchange = {
  isGone: (_b: string, p: string) => !(p in peers),
  hasLinkCode: (_b: string, p: string) => !!peers[p]?.code,
  isLinkCode: (_b: string, p: string, token: string | null) => !!token && peers[p]?.code === token,
  authorize(board: string, p: string, token: string | null) {
    if (peers[p].code && !token) throw new McadError(401, "no code");
    if (peers[p].code && peers[p].code !== token) throw new McadError(403, "wrong code");
    return { id: p, board, name: peers[p].name, createdBy: "Ada", tokenHash: peers[p].code };
  },
} as unknown as McadExchange;

const http = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const parts = url.pathname.split("/").filter(Boolean);
  void (async () => {
    try {
      const fd = { ...d, upstream: upstreamOn ? upstream : null };
      if (await feedbackRoute(fd, req, res, parts, url.searchParams)) return;
      if (parts[1] === "boards" && parts[3] === "mcad") {
        const rest = parts.slice(4);
        // As main.ts: not the tool's own call, so the board's access (here: nobody's)
        if (!mcadPeerCall(exchange, req, parts[2], rest)) return void res.writeHead(404).end("{}");
        return void (await mcadApi(exchange, (r, s, b) => void r.writeHead(s, { "content-type": "application/json" }).end(JSON.stringify(b)), req, res, parts[2], rest, url.searchParams, null, (p, rq, rs) => peerReport(fd, p, rq, rs)));
      }
      res.writeHead(404).end();
    } catch (e) {
      const status = (e as { status?: number }).status ?? 500;
      if (!res.headersSent) res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: (e as Error).message }));
      else res.destroy();
    }
  })();
});
let base = "";
before(async () => {
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
});
after(() => {
  http.close();
  meta.close();
});

const webp = (n = 32) => {
  const b = new Uint8Array(n);
  b.set(new TextEncoder().encode("RIFF"), 0);
  b.set(new TextEncoder().encode("WEBP"), 8);
  return b;
};
const png = () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

const body = (o: Record<string, unknown> = {}) => ({ kind: "bug", text: "The ratsnest stays after routing", page: "/acme/board", picks: [], metadata: { app: { revision: "abc1234" } }, upstream: false, reply: false, ...o });

async function post(who: string | null, fb: unknown, files: Record<string, Uint8Array | string> = {}) {
  const form = new FormData();
  form.set("feedback", typeof fb === "string" ? fb : JSON.stringify(fb));
  for (const [k, v] of Object.entries(files)) form.set(k, new Blob([typeof v === "string" ? v : (v as Uint8Array<ArrayBuffer>)]), k === "file" ? "../evil/board?.kicad_pcb" : `${k}.webp`);
  const r = await fetch(`${base}/api/feedback`, { method: "POST", body: form, headers: who ? { "x-test-user": who } : {} });
  return { status: r.status, body: (await r.json()) as { id?: string; error?: string } };
}

const get = async (path: string, who: string | null) => {
  const r = await fetch(`${base}${path}`, { headers: who ? { "x-test-user": who } : {} });
  return r;
};

test("GET /api/feedback: signed in only, and whether copies for the developers are on", async () => {
  assert.equal((await get("/api/feedback", null)).status, 401);
  assert.deepEqual(await (await get("/api/feedback", "ada")).json(), { upstream: true });
  upstreamOn = false;
  assert.deepEqual(await (await get("/api/feedback", "ada")).json(), { upstream: false });
  upstreamOn = true;
});

let first = "";
test("POST /api/feedback stores the message, screenshots by their bytes, and the file", async () => {
  assert.equal((await post(null, body())).status, 401);
  const r = await post("ada", body({ picks: [{ kind: "ui", name: "Route", role: "button", path: "#tool-route" }] }), { "screenshot-0": webp(), "screenshot-1": png(), file: "(kicad_pcb)" });
  assert.equal(r.status, 201, r.body.error);
  first = r.body.id!;
  assert.match(first, /^[0-9a-f-]{36}$/);
  assert.ok(await blobs.has(`feedback/${first}/screenshot-0.webp`));
  assert.ok(await blobs.has(`feedback/${first}/screenshot-1.png`));
  // The file's name: its base name, plain characters only
  assert.equal(new TextDecoder().decode((await blobs.get(`feedback/${first}/file/board_.kicad_pcb`))!), "(kicad_pcb)");
  const row = (await feedback.get(first))!;
  assert.equal(row.upstream, "none");
  assert.equal(row.status, "new");
  assert.deepEqual(row.screenshots, ["screenshot-0.webp", "screenshot-1.png"]);
});

test("POST /api/feedback refuses what the dialog never sends", async () => {
  const refused = async (fb: unknown, files: Record<string, Uint8Array | string>, status: number, error: RegExp) => {
    const r = await post("bob", fb, files);
    assert.equal(r.status, status, JSON.stringify(r.body));
    assert.match(r.body.error ?? "", error);
  };
  await refused(body({ kind: "rant" }), {}, 400, /kind must be/);
  await refused(body({ text: "   " }), {}, 400, /write a message/);
  await refused(body({ text: "x".repeat(5001) }), {}, 400, /longer than 5000/);
  await refused("{not json", {}, 400, /isn't JSON/);
  await refused(body({ picks: [{ kind: "elsewhere" }] }), {}, 400, /each pick/);
  await refused(body(), { "screenshot-1": webp() }, 400, /in order/);
  await refused(body(), { "screenshot-0": new TextEncoder().encode("<svg/>") }, 400, /isn't a WebP or PNG/);
  await refused(body(), { "screenshot-0": webp(), "screenshot-1": webp(), "screenshot-2": webp(), "screenshot-3": webp() }, 400, /at most 3/);
  await refused(body(), { "screenshot-0": webp(2 * 1024 * 1024 + 1) }, 413, /larger than 2 MB/);
  await refused(body(), { other: "x" }, 400, /unexpected field/);
  upstreamOn = false;
  await refused(body({ upstream: true }), {}, 400, /doesn't send copies/);
  upstreamOn = true;
  // (Nothing refused was kept)
  assert.equal(await feedback.sentSince("u-bob", 0), 0);
});

test("at most 10 an hour per user", async () => {
  clock += 1000;
  for (let i = 0; i < 10; i++) assert.equal((await post("bob", body({ text: `n${i}` }))).status, 201);
  const r = await post("bob", body());
  assert.equal(r.status, 429);
  assert.match(r.body.error!, /last hour/);
  // (Another user isn't affected; an hour later, Bob may again)
  assert.equal((await post("root", body({ kind: "idea", text: "dark mode for the guide" }))).status, 201);
  clock += 3_600_000;
  assert.equal((await post("bob", body({ kind: "question", text: "after the hour" }))).status, 201);
});

test("admin routes: 401 signed out, 404 for everyone but server admins", async () => {
  assert.equal((await get("/api/admin/feedback", null)).status, 401);
  assert.equal((await get("/api/admin/feedback", "ada")).status, 404);
  assert.equal((await get(`/api/admin/feedback/${first}`, "ada")).status, 404);
  assert.equal((await get(`/api/admin/feedback/${first}/screenshot/0`, "bob")).status, 404);
  const r = await fetch(`${base}/api/admin/feedback/${first}`, { method: "PATCH", headers: { "x-test-user": "ada", "content-type": "application/json" }, body: JSON.stringify({ status: "done" }) });
  assert.equal(r.status, 404);
});

test("admin: the list (newest first, by status, in pages), one in full, its files, its status", async () => {
  const list = (await (await get("/api/admin/feedback", "root")).json()) as { items: FeedbackSummary[]; counts: Record<string, number>; more: boolean };
  assert.equal(list.items.length, 13);
  assert.equal("text" in list.items[0], false);
  assert.equal(list.items[0].excerpt, "after the hour");
  assert.equal(list.items.at(-1)!.id, first);
  assert.deepEqual(list.items.at(-1)!.user, { id: "u-ada", name: "Ada", handle: "ada" });
  assert.equal(list.items.at(-1)!.screenshots, 2);
  assert.equal(list.items.at(-1)!.hasFile, true);
  assert.deepEqual(list.counts, { new: 13, read: 0, done: 0 });
  assert.equal(list.more, false);
  const page2 = (await (await get(`/api/admin/feedback?before=${list.items[4].id}`, "root")).json()) as { items: FeedbackSummary[] };
  assert.equal(page2.items[0].id, list.items[5].id);

  const detail = (await (await get(`/api/admin/feedback/${first}`, "root")).json()) as FeedbackDetail;
  assert.equal(detail.text, "The ratsnest stays after routing");
  assert.equal(detail.user!.email, "ada@example.com");
  assert.deepEqual(detail.pickList, [{ kind: "ui", name: "Route", role: "button", path: "#tool-route" }]);
  assert.deepEqual(detail.file, { name: "board_.kicad_pcb", size: 11 });

  const shot = await get(`/api/admin/feedback/${first}/screenshot/1`, "root");
  assert.equal(shot.headers.get("content-type"), "image/png");
  assert.deepEqual(new Uint8Array(await shot.arrayBuffer()), png());
  assert.equal((await get(`/api/admin/feedback/${first}/screenshot/2`, "root")).status, 404);
  const file = await get(`/api/admin/feedback/${first}/file`, "root");
  assert.match(file.headers.get("content-disposition")!, /attachment; filename="board_.kicad_pcb"/);

  const patch = await fetch(`${base}/api/admin/feedback/${first}`, { method: "PATCH", headers: { "x-test-user": "root", "content-type": "application/json" }, body: JSON.stringify({ status: "done" }) });
  assert.equal(patch.status, 200);
  const done = (await (await get("/api/admin/feedback?status=done", "root")).json()) as { items: FeedbackSummary[]; counts: Record<string, number> };
  assert.deepEqual(done.items.map((i) => i.id), [first]);
  assert.equal(done.counts.done, 1);
  assert.equal((await get("/api/admin/feedback?status=lost", "root")).status, 400);
  assert.equal((await get("/api/admin/feedback/not-an-id", "root")).status, 404);
});

const copyJson = (i: number) => JSON.parse(sent[i].form.get("feedback") as string) as Record<string, unknown>;

test("upstream: the copy, sent once, with the email only when the sender let the developers reply", async () => {
  clock += 1000;
  const a = await post("ada", body({ upstream: true, reply: false, text: "copy without email" }), { "screenshot-0": webp() });
  clock += 1000;
  const b = await post("ada", body({ upstream: true, reply: true, text: "copy with email" }), { file: "(kicad_pcb)" });
  assert.equal(a.status, 201);
  assert.equal((await feedback.get(a.body.id!))!.upstream, "pending");
  sent.length = 0;
  answer = () => new Response(JSON.stringify({ id: "r-a" }), { status: 201 });
  assert.equal(await upstream.sendNext(), true);
  answer = () => new Response(JSON.stringify({ id: "r-b" }), { status: 200 });
  assert.equal(await upstream.sendNext(), true);
  assert.equal(await upstream.sendNext(), false);

  assert.equal(sent[0].url, "https://receiver.test/api/app-feedback");
  const ca = copyJson(0);
  assert.equal(ca.id, a.body.id);
  assert.equal(ca.instance, "https://app.example.com");
  assert.equal(ca.revision, "abc1234");
  assert.equal(ca.kind, "bug");
  assert.equal(ca.text, "copy without email");
  assert.equal("email" in ca, false);
  assert.ok(sent[0].form.get("screenshot-0") instanceof File);
  assert.equal(sent[0].form.get("file"), null);
  const cb = copyJson(1);
  assert.equal(cb.email, "ada@example.com");
  assert.equal(await (sent[1].form.get("file") as File).text(), "(kicad_pcb)");

  const ra = (await feedback.get(a.body.id!))!;
  assert.equal(ra.upstream, "sent");
  assert.equal(ra.upstreamId, "r-a");
  assert.equal(ra.upstreamAttempts, 1);
  assert.equal((await feedback.get(b.body.id!))!.upstreamId, "r-b");
});

test("upstream: retried with backoff on 5xx, 429, 404 and no connection; failed for good on 400, 413 and after a day", async () => {
  clock += 1000;
  const { body: c } = await post("bob", body({ upstream: true, text: "retry me" }));
  const row = async () => (await feedback.get(c.id!))!;
  answer = () => new Response("<html>bad gateway</html>", { status: 502, statusText: "Bad Gateway" });
  await upstream.sendNext();
  let r = await row();
  assert.equal(r.upstream, "pending");
  assert.equal(r.upstreamAttempts, 1);
  assert.equal(r.upstreamNext, clock + 60_000);
  assert.equal(r.upstreamError, "502 Bad Gateway");
  // (Not due yet)
  assert.equal(await upstream.sendNext(), false);
  clock += 60_000;
  answer = () => {
    throw new TypeError("fetch failed");
  };
  await upstream.sendNext();
  r = await row();
  assert.equal(r.upstreamAttempts, 2);
  assert.equal(r.upstreamNext, clock + 120_000);
  assert.equal(r.upstreamError, "fetch failed");
  clock += 120_000;
  answer = () => new Response(JSON.stringify({ error: "slow down" }), { status: 429, statusText: "Too Many Requests" });
  await upstream.sendNext();
  assert.equal((await row()).upstreamError, "429 Too Many Requests: slow down");
  // A day after it was sent here: given up
  clock = r.createdAt + FeedbackUpstream.GIVE_UP_MS;
  answer = () => new Response("not found", { status: 404, statusText: "Not Found" });
  await upstream.sendNext();
  r = await row();
  assert.equal(r.upstream, "failed");
  assert.equal(r.upstreamError, "404 Not Found: not found");

  const { body: e } = await post("root", body({ upstream: true, text: "refused" }));
  answer = () => new Response(JSON.stringify({ error: "text too long" }), { status: 400, statusText: "Bad Request" });
  await upstream.sendNext();
  const re = (await feedback.get(e.id!))!;
  assert.equal(re.upstream, "failed");
  assert.equal(re.upstreamAttempts, 1);
  assert.equal(re.upstreamError, "400 Bad Request: text too long");
});

test("an MCAD tool's reports: its link code only, under its name, with their own limit and no names in the copy", async () => {
  clock += 1000;
  const at = `${base}/api/boards/b1/mcad`;
  const call = async (peer: string, code: string | null, fb?: unknown, file?: string) => {
    const form = new FormData();
    if (fb) form.set("feedback", JSON.stringify(fb));
    if (file) form.set("file", new Blob([file]), "sharedcopper-report.zip");
    const r = await fetch(`${at}/${peer}/report`, { ...(fb ? { method: "POST", body: form } : {}), headers: code ? { authorization: `Bearer ${code}` } : {} });
    return { status: r.status, body: JSON.parse((await r.text()) || "{}") as { id?: string; upstream?: boolean; error?: string } };
  };
  assert.deepEqual((await call("sw", "c0de")).body, { upstream: true });
  assert.equal((await call("sw", null)).status, 404);
  assert.equal((await call("file", null)).status, 404);
  // What the form claims about the sender doesn't count: no reply, the board's page, the server's own peer
  const report = body({ text: "Import stopped", page: "/elsewhere", upstream: true, reply: true, metadata: { solidworks: { revision: "31.5.0" }, peer: { id: "other", name: "Someone else" } } });
  assert.equal((await call("sw", null, report)).status, 401);
  assert.equal((await call("sw", "nope", report)).status, 403);
  assert.equal((await call("gone", "c0de", report)).status, 410);
  const r = await call("sw", "c0de", report, "zip");
  assert.equal(r.status, 201, r.body.error);
  const row = (await feedback.get(r.body.id!))!;
  assert.equal(row.userId, null);
  assert.equal(row.page, "/?doc=b1");
  assert.equal(row.upstreamReply, false);
  assert.deepEqual(row.metadata.peer, { id: "sw", name: "SolidWorks on Bench", board: "b1", linkedBy: "Ada" });
  const detail = (await (await get(`/api/admin/feedback/${r.body.id}`, "root")).json()) as FeedbackDetail;
  assert.equal(detail.user, null);
  assert.equal(detail.tool, "SolidWorks on Bench");
  assert.deepEqual(detail.file, { name: "sharedcopper-report.zip", size: 3 });
  const list = (await (await get("/api/admin/feedback", "root")).json()) as { items: FeedbackSummary[] };
  assert.equal(list.items[0].tool, "SolidWorks on Bench");
  assert.equal(list.items.find((i) => i.user)!.tool, null);

  sent.length = 0;
  answer = () => new Response(JSON.stringify({ id: "r-sw" }), { status: 201 });
  await upstream.sendNext();
  const copy = copyJson(0);
  assert.equal(copy.id, r.body.id);
  assert.deepEqual((copy.metadata as { peer: unknown }).peer, { id: "sw", name: "SolidWorks on Bench", board: "b1" });
  assert.ok(!JSON.stringify(copy).includes("Ada"));

  // A person can't pass for a tool
  const forged = await post("ada", body({ metadata: { peer: { id: "sw", name: "SolidWorks on Bench" } } }));
  assert.equal("peer" in (await feedback.get(forged.body.id!))!.metadata, false);
  for (let i = 1; i < 10; i++) assert.equal((await call("sw", "c0de", body({ text: `n${i}` }))).status, 201);
  const over = await call("sw", "c0de", body());
  assert.equal(over.status, 429);
  assert.match(over.body.error!, /last hour/);
});

test("upstream JSON stays under the receiver's 64 KB", () => {
  const row = { id: uuidv7(), userId: null, kind: "bug" as const, text: "t", page: "/", picks: [], metadata: { errors: "x".repeat(70_000) }, screenshots: [], fileName: "big.kicad_pcb", fileSize: 11 * 2 ** 20, createdAt: 0, status: "new" as const, upstream: "pending" as const, upstreamReply: false, upstreamAttempts: 0, upstreamNext: 0, upstreamError: null, upstreamId: null };
  const j = JSON.parse(upstreamJson(row, { instance: "https://a.example", revision: null, email: null, fileOmitted: "larger than 10 MB: kept on the instance" }));
  assert.equal(j.revision, "unknown");
  assert.equal(j.metadata, undefined);
  assert.match(j.metadataOmitted, /too large/);
  assert.match(j.fileOmitted, /10 MB/);
});

test("FEEDBACK_UPSTREAM_URL, ids, image types and file names", () => {
  assert.equal(upstreamUrlFromEnv(undefined, "https://a.example"), DEFAULT_UPSTREAM_URL);
  assert.equal(upstreamUrlFromEnv("", "https://a.example"), DEFAULT_UPSTREAM_URL);
  assert.equal(upstreamUrlFromEnv("off", "https://a.example"), null);
  assert.equal(upstreamUrlFromEnv("http://10.0.0.2:8787/api/app-feedback", "https://a.example"), "http://10.0.0.2:8787/api/app-feedback");
  assert.throws(() => upstreamUrlFromEnv("sharedcopper.com", "https://a.example"), /http\(s\) URL or off/);
  // Without PUBLIC_URL a copy can't say where it came from: off by default, refused when asked for
  assert.equal(upstreamUrlFromEnv(undefined, null), null);
  assert.equal(upstreamUrlFromEnv("off", null), null);
  assert.throws(() => upstreamUrlFromEnv("https://sharedcopper.com/api/app-feedback", null), /needs PUBLIC_URL/);

  const id = uuidv7(Date.UTC(2026, 0, 1));
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.ok(uuidv7(Date.UTC(2026, 0, 2)) > id);
  assert.equal(imageType(webp()), "webp");
  assert.equal(imageType(png()), "png");
  assert.equal(imageType(new Uint8Array(4)), null);
  assert.equal(safeFileName("C:\\Users\\me\\board.kicad_pcb"), "board.kicad_pcb");
  assert.equal(safeFileName("../.."), "file");
  assert.equal(safeFileName("..hidden"), "hidden");
});
