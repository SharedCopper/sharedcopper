// SPDX-License-Identifier: AGPL-3.0-or-later
// Sharing one project, end to end (P2; app/src/collab/share-people.ts, app/src/pages/join.ts, server/src/repo-share.ts),
// with the document server (data dir) and headless Chromium pages, on KiCad's complex_hierarchy demo. Alice owns the
// organization, Ed is an editor of it, and Cara and Dora are outside it.
//   S1  the Share dialog: an owner adds someone by handle, changes their role, and removes them; an unknown handle says so
//   S2  an invite link: its role, its end, and how many may join; shown once, and listed without its address
//   S3  the link signed out: who invites to what, and a sign-in that comes back to it
//   S4  the link signed in: nothing happens until Join, which opens the project, read only
//   S5  the same link again goes straight to the project; used up, it says so to the next person
//   S6  an open page follows: its role raised, the page edits; removed, the page stops
//   S7  one of the project's own members sees their role in the dialog, and can leave
//   S8  a revoked link says it doesn't work; who joined stays
//   S9  an editor who isn't an owner isn't shown who else is there
//   S10 on a phone nothing is wider than the screen
//
//   node sharing.mjs <library-editor.mjs's arguments>
import { join } from "node:path";
import { testAccount, testSession } from "../../server/test/test-org.ts";
import { base, browser, context, crashed, dataDir, demo, ev, finish, out, pageErrors, PROJECT, renderer, runs, step, until, viewer, watch, zipSync } from "./library-harness.mjs";

const ORG = "bench";
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
const DIALOG = "#share-dialog";

try {
  const { cookie: admin } = testSession();
  const made = await fetch(`${base}/api/auth/organization/create`, { method: "POST", headers: { cookie: admin, origin: base, "content-type": "application/json" }, body: JSON.stringify({ name: "Bench", slug: ORG }) });
  if (!made.ok) throw new Error(`the organization: HTTP ${made.status} ${await made.text()}`);
  testSession("Alice");
  testAccount(dataDir, { login: "alice", name: "Alice", role: "owner", in: ORG });
  const ed = testAccount(dataDir, { login: "ed", name: "Ed", role: "editor", in: ORG });
  const cara = testAccount(dataDir, { login: "cara", name: "Cara" });
  const dora = testAccount(dataDir, { login: "dora", name: "Dora" });

  const all = await demo();
  const form = new FormData();
  form.append("zip", new Blob([zipSync(Object.fromEntries(Object.entries(all).map(([p, d]) => [`${PROJECT}/${p}`, new Uint8Array(d)])))]), `${PROJECT}.zip`);
  form.set("org", ORG);
  const up = await fetch(`${base}/api/projects`, { method: "POST", body: form });
  if (up.status !== 201) throw new Error(`upload: ${await up.text()}`);
  const project = await up.json();
  const repoApi = `${base}/api/repos${project.url}`;
  const reads = async (who) => (await fetch(repoApi, { headers: { cookie: who.cookie } })).status;

  // ---- Pages
  const connected = (p) => p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected, null, { timeout: 180000 });
  const readOnly = (p) => ev(p, () => window.sharedcopper.collab.session.readOnly);
  async function open(ctx, name, url = project.url) {
    const p = watch(name, await ctx.newPage());
    await p.page.goto(`${base}${url}?renderer=${renderer}`);
    await connected(p);
    return p;
  }
  async function share(p) {
    await p.page.click("#share-btn");
    await p.page.waitForFunction((d) => document.querySelector(d)?.open && !/Loading/.test(document.querySelector(`${d} .share-body`).innerText), DIALOG, { timeout: 30000 });
  }
  const segment = (p, group, label) => p.page.click(`${DIALOG} [role=radiogroup][aria-label="${group}"] button:text-is("${label}")`);
  const said = (p, section, re) => until(async () => re.test(await p.page.innerText(`${section} > .share-status, ${section} .share-status`)), 15000);
  const list = (p, section) => ev(p, (s) => [...document.querySelectorAll(`${s} .share-list li`)].map((li) => li.innerText.replace(/\s+/g, " ").trim()), section);
  /** A link made in @a p's dialog: its address. */
  async function link(p, { role, days, people }) {
    await segment(p, "The link's role", role);
    await segment(p, "When the link expires", days);
    await segment(p, "How many people can join with it", people);
    const before = await p.page.locator("#share-links .share-list li").count();
    await p.page.click('#share-links button:text-is("Create Link")');
    await until(async () => (await p.page.locator("#share-links .share-list li").count()) > before, 15000);
    return p.page.inputValue("#share-links .share-made input");
  }

  const alice = await context("Alice");
  const a = await open(alice, "Alice");
  await share(a);
  await a.page.waitForSelector("#share-people");

  if (runs("S1")) {
    await a.page.fill("#share-people form input", "nobody-here");
    await a.page.keyboard.press("Enter");
    const unknown = await said(a, "#share-people", /Not added: Nobody has the handle @nobody-here/);
    await a.page.fill("#share-people form input", "@cara");
    await a.page.click('#share-people button:text-is("Add")');
    const added = await said(a, "#share-people", /Added @cara as viewer/);
    const listed = await list(a, "#share-people");
    const seen = await reads(cara);
    await shot(a, "s1-people");
    await segment(a, "Cara's role", "Editor");
    const raised = await said(a, "#share-people", /Cara is an editor now/);
    const access = await (await fetch(`${repoApi}/-/access`, { headers: { cookie: cara.cookie } })).json();
    await a.page.click('#share-people button[aria-label="Remove Cara"]');
    await shot(a, "s1-remove");
    await a.page.click('#share-people .confirm button:text-is("Remove")');
    const removed = await said(a, "#share-people", /Removed Cara/);
    step("S1 an owner adds someone by handle, changes their role, and removes them", {
      unknown, added, raised, removed,
      listed: listed.length === 1 && /^Cara @cara/.test(listed[0]),
      reads: seen === 200,
      writes: access.write === true && access.member === "editor",
      gone: (await reads(cara)) === 404 && (await list(a, "#share-people")).length === 0,
    }, { listed, seen, access });
  }

  const once = await link(a, { role: "Viewer", days: "7 days", people: "1" });
  if (runs("S2")) {
    const links = await list(a, "#share-links");
    const focus = await ev(a, () => document.activeElement?.getAttribute("aria-label"));
    await a.page.locator("#share-links").scrollIntoViewIfNeeded();
    await shot(a, "s2-link");
    await a.page.click('#share-links button[aria-label^="Revoke"]');
    await a.page.keyboard.press("Escape");
    const escaped = await ev(a, () => document.getElementById("share-dialog").open && !document.querySelector("#share-links .confirm"));
    const answer = await (await fetch(`${repoApi}/-/members`, { headers: { cookie: testSession("Alice").cookie } })).text();
    step("S2 an invite link, shown once, and listed with its role, its use, and its end", {
      address: once.startsWith(`${base}/join/`) && once.length > `${base}/join/`.length + 20,
      listed: links.length === 1 && /^Viewer link 0 of 1 joined · expires \w+ \d+/.test(links[0]),
      focus: focus === "Copy the invite link",
      escaped,
      secret: !answer.includes(once.split("/").at(-1)),
    }, { once, links, focus });
  }

  if (runs("S3")) {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const p = watch("Signed out", await ctx.newPage());
    await p.page.goto(once);
    await p.page.waitForSelector("#join-sign-in");
    const text = await p.page.innerText("#page");
    await shot(p, "s3-signed-out");
    await p.page.click("#join-sign-in");
    await p.page.waitForURL((u) => u.pathname === "/login");
    await p.page.waitForSelector("#page .notice");
    const login = await p.page.innerText("#page");
    step("S3 signed out: who invites to what, and a sign-in that comes back", {
      says: /complex_hierarchy/.test(text) && /Alice invited you to join complex_hierarchy in Bench as a viewer: you can view and download/.test(text.replace(/\s+/g, " ")),
      back: new URL(p.page.url()).searchParams.get("next") === new URL(once).pathname,
      nothing: (await list(a, "#share-links"))[0].includes("0 of 1"),
      newcomer: /ask a server admin for a sign-up invite/.test(text) && /Sign in to join the project you were invited to/.test(login),
    }, { text, url: p.page.url() });
    await ctx.close();
  }

  const doras = await viewer(dora);
  const d = watch("Dora", await doras.newPage());
  await d.page.goto(once);
  await d.page.waitForSelector("#join");
  const before = await reads(dora);
  await shot(d, "s4-join");
  await d.page.click("#join");
  await d.page.waitForURL((u) => u.pathname === project.url, { timeout: 60000 });
  await connected(d);
  if (runs("S4")) {
    step("S4 signed in: nothing until Join, which opens the project read only", { before: before === 404, after: (await reads(dora)) === 200, readOnly: (await readOnly(d)) === true });
  }

  if (runs("S5")) {
    const again = watch("Dora", await doras.newPage());
    await again.page.goto(once);
    const straight = await again.page.waitForURL((u) => u.pathname === project.url, { timeout: 60000 }).then(() => true, () => false);
    await again.page.close();
    const c = watch("Cara", await (await viewer(cara)).newPage());
    await c.page.goto(once);
    await c.page.waitForSelector("#page .notice + p a");
    const text = await c.page.innerText("#page");
    await shot(c, "s5-used-up");
    step("S5 again: straight to the project; used up for the next person", { straight, says: /This link doesn't work/.test(text) && /used up/.test(text), cara: (await reads(cara)) === 404 }, { text });
    await c.ctx.close();
  }

  if (runs("S6") || runs("S7")) {
    await a.page.click(`${DIALOG} .share-close`);
    await share(a);
    await a.page.waitForSelector('#share-people li[data-handle="dora"]');
    const hidden = !(await a.page.isVisible("#share-links .share-made"));
    await segment(a, "Dora's role", "Editor");
    await said(a, "#share-people", /Dora is an editor now/);
    const edits = await until(async () => (await readOnly(d).catch(() => true)) === false, 60000);
    await shot(d, "s6-editor");

    // S7: her own dialog
    await share(d);
    await d.page.waitForSelector("#share-mine");
    const mine = await d.page.innerText("#share-mine");
    const others = await d.page.locator("#share-people, #share-links").count();
    await shot(d, "s7-mine");

    await a.page.click('#share-people button[aria-label="Remove Dora"]');
    await a.page.click('#share-people .confirm button:text-is("Remove")');
    await said(a, "#share-people", /Removed Dora/);
    const stopped = await until(async () => !(await ev(d, () => window.sharedcopper?.collab?.session?.connected ?? false).catch(() => false)), 60000);
    await d.page.waitForTimeout(1500);
    await shot(d, "s6-removed");
    const closed = await ev(d, () => !document.getElementById("share-dialog").open);
    step("S6 an open page follows: an editor's now, and then no longer connected", { hidden, edits, stopped, closed, reads: (await reads(dora)) === 404 }, { text: (await d.page.innerText("body")).slice(0, 600) });

    await fetch(`${repoApi}/-/members/dora`, { method: "PUT", headers: { cookie: testSession("Alice").cookie, "content-type": "application/json" }, body: JSON.stringify({ role: "viewer" }) });
    await d.page.goto(`${base}${project.url}?renderer=${renderer}`);
    await connected(d);
    await share(d);
    await d.page.click('#share-mine button:text-is("Leave")');
    await d.page.click('#share-mine .confirm button:text-is("Leave")');
    const home = await d.page.waitForURL((u) => u.pathname === "/", { timeout: 30000 }).then(() => true, () => false);
    step("S7 one of its own members sees their role, and can leave", { role: /shared with you as an editor/.test(mine), others: others === 0, home, left: (await reads(dora)) === 404 }, { mine, others });
  }

  if (runs("S8")) {
    const open3 = await link(a, { role: "Editor", days: "Never", people: "No limit" });
    const c = watch("Cara", await (await viewer(cara)).newPage());
    await c.page.goto(open3);
    await c.page.click("#join");
    await c.page.waitForURL((u) => u.pathname === project.url, { timeout: 60000 });
    await a.page.click(`${DIALOG} .share-close`);
    await share(a);
    await a.page.waitForSelector("#share-links li");
    const listed = await list(a, "#share-links");
    await shot(a, "s8-links");
    await a.page.click('#share-links button[aria-label^="Revoke"]');
    await a.page.click('#share-links .confirm button:text-is("Revoke")');
    const revoked = await said(a, "#share-links", /Link revoked/);
    const x = watch("Dora", await doras.newPage());
    await x.page.goto(open3);
    await x.page.waitForSelector("#page .notice");
    const text = await x.page.innerText("#page");
    step("S8 a revoked link doesn't work, and who joined stays", {
      listed: listed.some((l) => /^Viewer link 1 of 1 joined · used up/.test(l)) && listed.some((l) => /^Editor link 1 joined · doesn't expire/.test(l)),
      revoked,
      says: /This link doesn't work/.test(text),
      stays: (await reads(cara)) === 200,
    }, { listed, text });
    await x.page.close();
    await c.ctx.close();
  }

  if (runs("S9")) {
    const p = await open(await viewer(ed), "Ed");
    await share(p);
    await p.page.waitForTimeout(500);
    step("S9 an editor isn't shown who else it's shared with", { settings: !(await p.page.isVisible(`${DIALOG} .share-foot-link`)), sections: (await p.page.locator("#share-people, #share-links, #share-mine").count()) === 0 });
    await p.ctx.close();
  }

  if (runs("S10")) {
    const ctx = await context("Alice", { viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
    const p = await open(ctx, "Alice");
    await ev(p, () => document.getElementById("share-btn").click());
    await p.page.waitForSelector("#share-links");
    const s = await ev(p, () => {
      const body = document.querySelector("#share-dialog .share-body");
      return { page: document.documentElement.scrollWidth, body: body.scrollWidth - body.clientWidth };
    });
    await shot(p, "s10-phone");
    await p.page.locator("#share-links").scrollIntoViewIfNeeded();
    await shot(p, "s10-phone-links");
    step("S10 on a phone nothing is wider than the screen", { page: s.page <= 390, body: s.body <= 0 }, s);
    await ctx.close();
  }

  step("no page error", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
