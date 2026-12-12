// SPDX-License-Identifier: AGPL-3.0-or-later
// Access that changes while a document is open (plans/accounts-phase2.md step 7b; server/src/doc-host.ts recheck):
// raw /collab WebSockets signed in as different users, each change made the way the pages or an admin make it
// (better-auth's endpoints, the repo routes), and what every open connection is told at once:
//   B1  a role cut to viewer: `access` readOnly, edits refused; back to editor: `access` editing again
//   B2  removed from the org; B3 leaving it: `revoked`, closed 4403
//   B4  signing out closes that session's connections, not the same user's other session's
//   B5  an admin revoking a user's sessions; B6 a ban; B7 removing the user: closed
//   B8  a public repo made private: its signed-out watchers closed; B9 the org stops allowing public repos: the same
//   B10 a transfer to an org the editor isn't in: closed; the owner, in both, stays
//   B11 the repo to the trash: `deleted`, closed 4410
//   B12 the page (headless Chromium): a role cut shows "View only" and turns the tools off, without a reload; a
//       removal shows why and the link back, for good
// Run from accounts.mjs (its server, users and browser).
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { TEST_ORG, testAccount } from "../../server/test/test-org.ts";

const WebSocket = createRequire(new URL("../../server/package.json", import.meta.url))("ws");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** @a f's first truthy answer, polled; null after @a ms. */
async function until(f, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(50);
  }
}

/**
 * @param {{ base: string, port: number, board: string, dataDir: string, root: { cookie: string },
 *           step: (s: object) => void, open: (cookie?: string | null) => Promise<{ ctx: any, page: any }>,
 *           shot: (page: any, name: string) => Promise<void>, testCookie: string }} t
 */
export async function accessChanges(t) {
  const { base, port, board, dataDir, root, step, open, shot, testCookie } = t;
  const host = `localhost:${port}`;
  /** A POST to better-auth (or the API) as @a cookie, as the pages send it. */
  const post = (cookie, path, body) =>
    fetch(`${base}${path}`, { method: "POST", headers: { cookie, origin: base, "content-type": "application/json" }, body: JSON.stringify(body) });
  const patchRepo = (url, body) =>
    fetch(`${base}/api/repos${url}`, { method: "PATCH", headers: { cookie: testCookie, "content-type": "application/json" }, body: JSON.stringify(body) });
  const orgPage = async (slug = TEST_ORG) => (await fetch(`${base}/api/orgs/${slug}`, { headers: { cookie: testCookie } })).json();
  const memberOf = async (userId) => (await orgPage()).members.find((m) => m.userId === userId);
  const bytes = await readFile(board);
  /** A new private repo of Test's holding the board: its board's id (the document) and its URL. */
  const upload = async (title) => {
    const form = new FormData();
    form.set("pcb", new Blob([bytes]), `${title}.kicad_pcb`);
    form.set("org", TEST_ORG);
    form.set("title", title);
    const r = await fetch(`${base}/api/boards`, { method: "POST", body: form, headers: { cookie: testCookie } });
    if (r.status !== 201) throw new Error(`upload ${title}: ${r.status} ${await r.text()}`);
    return r.json();
  };
  /** An editor of "test", signed in (a new session each time for the same @a login). */
  const editor = (login, name, role = "editor") => testAccount(dataDir, { login, name, role });

  /** A /collab connection to @a doc as @a cookie (null: signed out), once welcomed. */
  async function connect(cookie, doc) {
    const ws = new WebSocket(`ws://${host}/collab`, { headers: cookie ? { cookie } : {} });
    const c = { ws, msgs: [], closed: null };
    ws.on("message", (d) => c.msgs.push(JSON.parse(String(d))));
    ws.on("close", (code, reason) => (c.closed = { code, reason: String(reason) }));
    ws.on("open", () => ws.send(JSON.stringify({ t: "hello", doc, clientId: randomUUID(), name: "raw", color: "#336699" })));
    c.welcome = await until(() => c.msgs.find((m) => m.t === "welcome") ?? (c.closed && { closed: c.closed }), 120000);
    if (!c.welcome || c.welcome.closed) throw new Error(`no welcome for ${doc}: ${JSON.stringify(c.msgs.slice(-3))} ${JSON.stringify(c.closed)}`);
    c.find = (t) => c.msgs.find((m) => m.t === t);
    c.wait = (t, ms) => until(() => c.find(t), ms);
    c.waitClosed = (ms) => until(() => c.closed, ms);
    c.send = (m) => ws.send(JSON.stringify(m));
    return c;
  }
  /** Did @a c get `revoked` and a 4403 close? */
  const revoked = async (c) => {
    const closed = await c.waitClosed();
    return { ok: !!c.find("revoked") && closed?.code === 4403, reason: c.find("revoked")?.reason ?? null, closed };
  };

  const doc = await upload("access-board");
  const docId = doc.id;

  // ---- B1 role cut to viewer, then back
  {
    const a = editor("ed-role", "Ed Role");
    const c = await connect(a.cookie, docId);
    const m = await memberOf(a.userId);
    const down = await post(testCookie, "/api/auth/organization/update-member-role", { memberId: m.memberId, role: "viewer", organizationId: (await orgPage()).org.id });
    const access = await c.wait("access", 10000);
    c.send({ t: "ops", gid: randomUUID(), baseSeq: c.welcome.seq, ops: [], sentAt: Date.now() });
    const reject = await c.wait("reject", 10000);
    c.msgs.length = 0;
    const up = await post(testCookie, "/api/auth/organization/update-member-role", { memberId: m.memberId, role: "editor", organizationId: (await orgPage()).org.id });
    const again = await c.wait("access", 10000);
    step({
      name: "B1 role to viewer: watch-only at once, edits refused; back to editor: editing again",
      ok: c.welcome.readOnly !== true && down.status === 200 && access?.readOnly === true && /read only/.test(reject?.error ?? "") && up.status === 200 && again?.readOnly === false && !c.closed,
      down: down.status,
      access,
      reject: reject?.error,
      up: up.status,
      again,
      closed: c.closed,
    });
    c.ws.close();
  }

  // ---- B2 removed from the org
  {
    const a = editor("ed-remove", "Ed Remove");
    const c = await connect(a.cookie, docId);
    const m = await memberOf(a.userId);
    const r = await post(testCookie, "/api/auth/organization/remove-member", { memberIdOrEmail: m.memberId, organizationId: (await orgPage()).org.id });
    const v = await revoked(c);
    step({ name: "B2 removed from the org: told why, closed 4403", ok: r.status === 200 && v.ok && /no longer have access/.test(v.reason ?? ""), status: r.status, ...v });
  }

  // ---- B3 leaving the org
  {
    const a = editor("ed-leave", "Ed Leave");
    const c = await connect(a.cookie, docId);
    const r = await post(a.cookie, "/api/auth/organization/leave", { organizationId: (await orgPage()).org.id });
    const v = await revoked(c);
    step({ name: "B3 leaving the org: closed 4403", ok: r.status === 200 && v.ok, status: r.status, ...v });
  }

  // ---- B4 signing out: that session's connections only
  {
    const a = editor("ed-signout", "Ed Signout");
    // (The same user signed in again: a second session)
    const other = testAccount(dataDir, { login: "ed-signout", name: "Ed Signout" });
    const c = await connect(a.cookie, docId);
    const keep = await connect(other.cookie, docId);
    const r = await post(a.cookie, "/api/auth/sign-out", {});
    const v = await revoked(c);
    await sleep(500);
    step({
      name: "B4 sign-out: that session's connection closed (signed out), the other session's stays",
      ok: r.status === 200 && v.ok && /signed out/.test(v.reason ?? "") && !keep.closed && !keep.find("revoked"),
      status: r.status,
      ...v,
      other: keep.closed,
    });
    keep.ws.close();
  }

  // ---- B5 an admin revokes a user's sessions; B6 a ban; B7 the user removed
  for (const [name, login, path] of [
    ["B5 an admin revokes the user's sessions", "ed-revoked", "/api/auth/admin/revoke-user-sessions"],
    ["B6 an admin bans the user", "ed-banned", "/api/auth/admin/ban-user"],
    ["B7 an admin removes the user", "ed-removed", "/api/auth/admin/remove-user"],
  ]) {
    const a = editor(login, login);
    const c = await connect(a.cookie, docId);
    const r = await post(root.cookie, path, { userId: a.userId });
    const v = await revoked(c);
    step({ name: `${name}: closed 4403`, ok: r.status === 200 && v.ok, status: r.status, body: r.status === 200 ? undefined : await r.text(), ...v });
  }

  // ---- B8 a public repo made private: its signed-out watchers
  {
    const pub = await patchRepo(doc.url, { visibility: "public" });
    const guest = await connect(null, docId);
    const priv = await patchRepo(doc.url, { visibility: "private" });
    const v = await revoked(guest);
    step({
      name: "B8 public → private: a signed-out watcher (watch-only) is closed, told why",
      ok: pub.status === 200 && guest.welcome.readOnly === true && priv.status === 200 && v.ok && /no longer public/.test(v.reason ?? ""),
      pub: pub.status,
      readOnly: guest.welcome.readOnly,
      priv: priv.status,
      ...v,
    });
  }

  // ---- B9 the org stops allowing public repos
  {
    const org = (await orgPage()).org;
    const pub = await patchRepo(doc.url, { visibility: "public" });
    const guest = await connect(null, docId);
    const off = await post(testCookie, "/api/auth/organization/update", { data: { allowPublicRepos: false }, organizationId: org.id });
    const v = await revoked(guest);
    const on = await post(testCookie, "/api/auth/organization/update", { data: { allowPublicRepos: true }, organizationId: org.id });
    const priv = await patchRepo(doc.url, { visibility: "private" });
    step({ name: "B9 the org stops allowing public repos: signed-out watchers closed", ok: pub.status === 200 && off.status === 200 && v.ok && on.status === 200 && priv.status === 200, off: off.status, ...v });
  }

  // ---- B10 a transfer to an org the editor isn't in
  {
    const made = await post(testCookie, "/api/auth/organization/create", { name: "Elsewhere", slug: "elsewhere" });
    const a = editor("ed-transfer", "Ed Transfer");
    const c = await connect(a.cookie, docId);
    const owner = await connect(testCookie, docId);
    const moved = await patchRepo(doc.url, { org: "elsewhere" });
    const v = await revoked(c);
    await sleep(500);
    step({
      name: "B10 transferred to an org the editor isn't in: closed; its owner (in both) stays, editing",
      ok: made.status === 200 && moved.status === 200 && v.ok && !owner.closed && !owner.find("revoked") && !owner.find("access"),
      made: made.status,
      moved: moved.status,
      ...v,
      owner: owner.closed,
    });
    owner.ws.close();
    doc.url = (await moved.json()).url;
  }

  // ---- B11 the repo to the trash
  {
    const c = await connect(testCookie, docId);
    const r = await fetch(`${base}/api/repos${doc.url}`, { method: "DELETE", headers: { cookie: testCookie } });
    const closed = await c.waitClosed();
    step({ name: "B11 the repo to the trash: `deleted`, closed 4410", ok: r.status === 200 && !!c.find("deleted") && closed?.code === 4410, status: r.status, closed });
  }

  // ---- B12 the page: View only without a reload, then closed with the reason
  {
    const page2 = await upload("access-page");
    const vera = editor("vera", "Vera Page");
    const { ctx, page } = await open(vera.cookie);
    await page.goto(`${base}${page2.url}`);
    await page.waitForFunction(() => /^Connected/.test(document.getElementById("collab-status")?.textContent ?? ""), null, { timeout: 120000 }).catch(async (e) => {
      // (What the page shows instead, in the failure)
      await shot(page, "access-not-connected");
      const status = await page.evaluate(() => document.getElementById("collab-status")?.textContent ?? `no #collab-status at ${location.pathname}`);
      throw new Error(`B12: not connected (${status}): ${e.message}`);
    });
    const before = await page.evaluate(() => ({ badge: !document.getElementById("view-only").hidden, tools: document.getElementById("collab-tools").inert }));
    const orgId = (await orgPage()).org.id;
    const m = await memberOf(vera.userId);
    await post(testCookie, "/api/auth/organization/update-member-role", { memberId: m.memberId, role: "viewer", organizationId: orgId });
    await page.waitForSelector("#view-only:not([hidden])", { timeout: 10000 });
    const watching = await page.evaluate(() => ({
      badge: document.getElementById("view-only").textContent,
      body: document.body.classList.contains("view-only"),
      tools: document.getElementById("collab-tools").inert,
      status: document.getElementById("collab-status").textContent,
    }));
    await shot(page, "access-view-only");
    await post(testCookie, "/api/auth/organization/update-member-role", { memberId: m.memberId, role: "editor", organizationId: orgId });
    await page.waitForSelector("#view-only", { state: "hidden", timeout: 10000 });
    const editing = await page.evaluate(() => ({ body: document.body.classList.contains("view-only"), tools: document.getElementById("collab-tools").inert }));
    await post(testCookie, "/api/auth/organization/remove-member", { memberIdOrEmail: m.memberId, organizationId: orgId });
    await page.waitForFunction(() => /no longer have access/.test(document.getElementById("status")?.textContent ?? ""), null, { timeout: 10000 });
    const closed = await page.evaluate(() => ({
      status: document.getElementById("status").textContent,
      back: !document.getElementById("status-back").hidden,
      collab: document.getElementById("collab-status").textContent,
    }));
    await shot(page, "access-revoked");
    step({
      name: "B12 the page: View only (tools off) and back without a reload; removed: says why, link back",
      ok: !before.badge && !before.tools && watching.badge === "View only" && watching.body && watching.tools && /view only/.test(watching.status) && !editing.body && !editing.tools && closed.back && /^No access/.test(closed.collab),
      before,
      watching,
      editing,
      closed,
    });
    await ctx.close();
  }
}
