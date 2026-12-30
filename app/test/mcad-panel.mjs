// SPDX-License-Identifier: AGPL-3.0-or-later
// The MCAD panel test (docs/design/mcad-panel.md; plans/mcad-sync.md step 3). Runs in the Playwright image on the
// build host, headless; nothing opens on any screen. Starts the document server with a data dir, uploads a board,
// opens it in two browser contexts ("Alice" and "Bob") and:
//   - Alice links the SolidWorks add-in from the board menu: the inline form, its link and code; Bob's page shows
//     the section; the peer's calls need the code (none 401, wrong 403)
//   - the peer (this script, as the add-in would) takes its baseline and posts two proposals over HTTP in IDX, the
//     second moving a part the first moved too (superseded); both pages show the toolbar badge, the heading count
//     and one merged card with the ME's comment and each change's numbers
//   - Bob moves a part the proposal moves: both cards skip it ("changed on the board since")
//   - Preview shows History's bar and diff; Back to live returns
//   - Alice unchecks one change: "Apply 1 · reject 1"; Apply puts one group in History, "MCAD changes (...)", the
//     part where SolidWorks put it; Bob's card becomes the notice; one Ctrl+Z on Alice's page undoes it
//   - a third proposal, rejected with the inline confirm; the badge goes
//   - screenshots (desktop and phone width)
// Writes results.json and screenshots to --out.
//
//   node mcad-panel.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --board <pcb>
//                       --out <dir> [--port 8773]
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { LOG_FLAGS } from "./webgpu-flags.mjs";
import { TEST_ORG, signedIn, withTestAccount } from "../../server/test/test-org.ts";
import { passed } from "./step-passed.mjs";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const boardPath = opt("board");
const port = Number(opt("port", "8773"));
await mkdir(out, { recursive: true });
const dataDir = join(out, "data");
const serverSrc = dirname(resolve(opt("server")));

// The peer writes its proposals with the server's IDX writer, as the add-in writes IDX
const { formatOf } = await import(pathToFileURL(join(serverSrc, "mcad/format.ts")).href);
await import(pathToFileURL(join(serverSrc, "mcad/idx.ts")).href);
const { diffObjects } = await import(pathToFileURL(join(serverSrc, "mcad/diff.ts")).href);
const idx = formatOf("idx-4.5");

const serverLog = [];
const server = spawn(
  process.execPath,
  withTestAccount([opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", dataDir]),
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SHAREDCOPPER_REVISION: "mcad-panel-test" } },
);
server.stdout.on("data", (d) => serverLog.push(String(d)));
server.stderr.on("data", (d) => serverLog.push(String(d)));
await new Promise((resolve, reject) => {
  const check = setInterval(() => {
    if (serverLog.join("").includes("listening on")) {
      clearInterval(check);
      resolve();
    }
  }, 50);
  server.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.join("")}`)));
  setTimeout(() => reject(new Error(`server did not start: ${serverLog.join("")}`)), 60000);
});
const base = `http://127.0.0.1:${port}`;

const form = new FormData();
form.set("pcb", new Blob([await readFile(boardPath)]), basename(boardPath));
const proPath = boardPath.replace(/\.kicad_pcb$/, ".kicad_pro");
if (existsSync(proPath)) form.set("pro", new Blob([await readFile(proPath)]), basename(proPath));
form.set("org", TEST_ORG);
const up = await fetch(`${base}/api/boards`, { method: "POST", body: form });
if (!up.ok) throw new Error(`upload failed: ${up.status} ${await up.text()}`);
const { id, url: boardUrl } = await up.json();
const meta = await (await fetch(`${base}/api/boards/${id}`)).json();

const result = { board: basename(boardPath), id, steps: [] };
const browser = await chromium.launch({ headless: true, args: [...LOG_FLAGS] });
result.browser = `chromium ${browser.version()}`;

async function openClient(name, viewport = { width: 1280, height: 860 }, extra = {}) {
  const context = await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1, timezoneId: "America/Los_Angeles", ...extra }, name));
  const page = await context.newPage();
  const logs = [];
  page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  // (the full core: the board-only one isn't built on every host)
  await page.goto(`${base}${boardUrl}?core=full`);
  await page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 120000 });
  return { name, page, logs, context };
}
const A = await openClient("Alice");
const B = await openClient("Bob");

const ev = (c, fn, arg) => c.page.evaluate(fn, arg);
const step = (s) => {
  result.steps.push(s);
  console.error(`${s.ok === false ? "FAIL" : "ok  "} ${s.name}${s.note ? ` (${s.note})` : ""}`);
};
const shot = (c, name, selector) => (selector ? c.page.locator(selector).screenshot({ path: join(out, `${name}.png`) }) : c.page.screenshot({ path: join(out, `${name}.png`) }));
async function waitIn(c, fn, arg, timeout = 60000) {
  const t = Date.now();
  while (!(await c.page.evaluate(fn, arg))) {
    if (Date.now() - t > timeout) throw new Error(`timed out in ${c.name} waiting for ${String(fn).slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  return Date.now() - t;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const statusText = (c) => ev(c, () => document.getElementById("status").textContent);
const serverSeq = async () => (await (await fetch(`${base}/api/boards/${id}`)).json()).seq;
async function converged(label) {
  for (const c of [A, B]) await ev(c, () => window.sharedcopper.collab.session.settled(20000));
  const seq = await serverSeq();
  for (const c of [A, B]) await waitIn(c, (s) => window.sharedcopper.collab.session.serverSeq >= s, seq);
  for (const c of [A, B]) await ev(c, () => window.sharedcopper.collab.session.settled(20000));
  const a = await ev(A, () => window.sharedcopper.collab.boardHash());
  const b = await ev(B, () => window.sharedcopper.collab.boardHash());
  const s = await ev(A, () => window.sharedcopper.collab.serverHash());
  return { label, ok: a === b && b === s.hash, seq: s.seq };
}
const footprint = (c, kiid) => ev(c, (k) => window.sharedcopper.collab.list("FOOTPRINT").then((l) => l.find((f) => f.kiid === k)), kiid);
const mm = 1_000_000;
/** The add-in row's switch (Neon-reviewed copy). */
const AUTO_LABEL = "Auto-apply copper and keepouts created in SolidWorks";
/** Toolbar controls on screen that overlap another (none should). */
const toolbarOverlaps = (c) =>
  ev(c, () => {
    const shown = [...document.querySelectorAll(".toolbar button, .toolbar a.brand, .toolbar .presence-pill, .toolbar select, .toolbar label.button")]
      .map((e) => ({ id: e.id || e.getAttribute("aria-label") || e.textContent.trim().slice(0, 12), r: e.getBoundingClientRect() }))
      .filter((x) => x.r.width > 0 && x.r.height > 0);
    const out = [];
    for (let i = 0; i < shown.length; i++)
      for (let j = i + 1; j < shown.length; j++) {
        const a = shown[i].r;
        const b = shown[j].r;
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) out.push(`${shown[i].id} / ${shown[j].id}`);
      }
    return out;
  });

/** The card's rows on a page: what each says, checked, disabled, its numbers and why. */
const cardRows = (c) =>
  ev(c, () =>
    [...document.querySelectorAll("#mcad-body .mcad-card .mcad-change")].map((li) => ({
      what: li.querySelector(".mcad-what")?.textContent ?? "",
      delta: li.querySelector(".mcad-delta")?.textContent ?? "",
      checked: li.querySelector(".mcad-check")?.getAttribute("aria-checked") === "true",
      disabled: li.querySelector(".mcad-check")?.getAttribute("aria-disabled") === "true",
      why: li.querySelector(":scope > .mcad-why")?.textContent ?? "",
    })),
  );
const panelState = (c) =>
  ev(c, () => ({
    shown: !document.getElementById("mcad-panel").hidden,
    badge: document.getElementById("mcad").hidden ? null : document.querySelector("#mcad .drc-badge")?.textContent,
    count: document.querySelector("#mcad-panel .mcad-count:not([hidden])")?.textContent ?? null,
    countLabel: document.querySelector("#mcad-panel .panel-toggle")?.getAttribute("aria-label") ?? null,
    head: document.querySelector("#mcad-body .mcad-card-head")?.textContent ?? null,
    comment: document.querySelector("#mcad-body .mcad-comment")?.textContent ?? null,
    notice: document.querySelector("#mcad-body .mcad-notice p")?.textContent ?? null,
    apply: document.querySelector("#mcad-body .mcad-apply")?.textContent ?? null,
  }));

try {
  // ---- 1. linking the add-in from the board menu
  step({ name: "no MCAD tool linked: the section and the badge are hidden", ok: !(await panelState(A)).shown && (await panelState(A)).badge === null });
  await A.page.click("#doc-menu-btn");
  await A.page.getByRole("menuitem", { name: "Link MCAD tool…" }).click();
  await A.page.locator(".mcad-link-name").fill("SolidWorks — Sam");
  const formatChecked = await ev(A, () => document.querySelector('#mcad-body [role=radio][aria-checked="true"]')?.textContent);
  await shot(A, "link-form", "#mcad-panel");
  await A.page.click('[data-focus="link-go"]');
  await waitIn(A, () => document.querySelectorAll("#mcad-body .mcad-secret").length === 2);
  const [link, code] = await ev(A, () => [...document.querySelectorAll("#mcad-body .mcad-secret")].map((e) => e.textContent));
  const peer = link.split("/").pop();
  step({
    name: "link: the inline form (SolidWorks add-in by default) gives the add-in's link and its code",
    ok: formatChecked === "SolidWorks" && link === `${base}/api/boards/${id}/mcad/${peer}` && /^[\w-]{32,}$/.test(code),
    note: `${formatChecked}; ${link}`,
  });
  await shot(A, "link-code", "#mcad-panel");
  await A.page.click('[data-focus="link-done"]');
  await waitIn(B, () => !document.getElementById("mcad-panel").hidden && document.querySelector("#mcad-body .mcad-peer-name")?.textContent === "SolidWorks — Sam");
  const peerStatus = await ev(B, () => document.querySelector("#mcad-body .mcad-peer-status")?.textContent);
  step({ name: "link: Bob's page shows the section and the tool, waiting for its first sync", ok: peerStatus === "Waiting for first sync", note: peerStatus });

  // ---- 2. the peer: its code, its baseline, its proposals
  const call = (path, { token = code, method = "POST", body } = {}) =>
    fetch(`${link}${path}`, { method, body, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/xml" } : {}) } });
  const none = (await call("/baseline?by=Sam", { token: null })).status;
  const wrong = (await call("/baseline?by=Sam", { token: "not-the-code" })).status;
  const baseline = await call("/baseline?by=Sam");
  const baselineText = await baseline.text();
  step({ name: "link code: the peer's calls need it (none 401, wrong 403, right 200)", ok: none === 401 && wrong === 403 && baseline.status === 200 && baselineText.includes("EDMD"), note: `${none} ${wrong} ${baseline.status}` });
  await waitIn(A, () => /In sync/.test(document.querySelector("#mcad-body .mcad-peer-status")?.textContent ?? ""));

  // The add-in's model is what it took (the exchange's acked objects), its identifiers the exchange's table
  const db = new DatabaseSync(join(dataDir, "sharedcopper.db"), { readOnly: true });
  const ackedNow = async () => new Map(Object.entries(JSON.parse(await readFile(join(dataDir, "boards", id, "mcad", peer, "acked.json"), "utf8"))));
  const idsNow = () => new Map(db.prepare("SELECT object, external, sequence FROM mcad_ids WHERE peer = ?").all(peer).map((r) => [r.object, { external: r.external, sequence: r.sequence }]));
  async function propose(edit, comment) {
    const acked = await ackedNow();
    const edited = new Map([...acked].map(([k, v]) => [k, structuredClone(v)]));
    edit(edited);
    await sleep(5); // another ModifiedDateTime: another proposal id
    const ctx = { board: { id, name: meta.name }, by: "Sam", at: Date.now(), created: meta.createdAt, ids: idsNow(), ...(comment ? { comment } : {}) };
    const res = await call("/proposals", { body: idx.writeProposal(diffObjects(acked, edited), ctx).text });
    if (res.status !== 201) throw new Error(`proposal: ${res.status} ${await res.text()}`);
    return res.json();
  }
  const acked0 = await ackedNow();
  const movable = [...acked0.values()].filter((o) => o.kind === "component" && !o.value.locked).map((o) => o.value).sort((p, q) => p.x - q.x || p.y - q.y);
  if (movable.length < 4) throw new Error(`need 4 unlocked footprints, have ${movable.length}`);
  const [pA, pB, pC, pD] = movable;
  const move = (m, c, dx, dy = 0, drot = 0) => {
    const v = m.get(`component:${c.kiid}`).value;
    v.x += dx;
    v.y += dy;
    if (drot) v.rot = ((v.rot + drot + 180) % 360) - 180;
  };
  const comment = `Shifted ${pA.ref} to clear the boss`;
  const p1 = await propose((m) => {
    move(m, pA, 2.4 * mm, -1.1 * mm, 90);
    move(m, pB, 1 * mm);
    move(m, pC, 1 * mm);
  }, comment);
  const p2 = await propose((m) => move(m, pB, 1.5 * mm));
  step({ name: "the peer's proposals over HTTP in IDX", ok: p1.n > 0 && p2.n === p1.n + 1, note: `messages ${p1.n}, ${p2.n}` });

  // ---- 3. both pages: the badge, the heading count, one merged card with the comment and the numbers
  for (const c of [A, B]) await waitIn(c, () => document.querySelector("#mcad-body .mcad-card-head")?.textContent?.startsWith("Merged 2 proposals"));
  const rowsA = await cardRows(A);
  const rowsB = await cardRows(B);
  const stA = await panelState(A);
  const stB = await panelState(B);
  const rowOf = (rows, ref) => rows.find((r) => new RegExp(`\\b${ref}\\b`).test(r.what));
  const rA = rowOf(rowsA, pA.ref);
  result.card = { state: stA, rows: rowsA };
  step({
    name: "both pages: the toolbar badge, the heading count, the merged card, the ME's comment, the numbers",
    ok:
      [stA, stB].every((s) => s.badge === "1" && s.count === "1" && s.countLabel === "MCAD, 1 proposal waiting" && /^Merged 2 proposals · \d+:\d\d(–\d+:\d\d)? [AP]M P[SD]T$/.test(s.head) && s.comment === `“${comment}”`) &&
      JSON.stringify(rowsA) === JSON.stringify(rowsB) &&
      rowsA.length === 3 &&
      rA?.delta === "+2.40, −1.10 mm · +90°" &&
      rowOf(rowsA, pB.ref)?.delta === "+1.50, 0.00 mm" &&
      rowsA.every((r) => r.checked && !r.disabled),
    note: `${stA.head}; ${rowsA.map((r) => `${r.what} [${r.delta}]`).join(" | ")}`,
  });
  await A.page.locator("#mcad-body .mcad-card-head .history-time-btn").click();
  const utcHead = await ev(A, () => document.querySelector("#mcad-body .mcad-card-head")?.textContent);
  await A.page.locator("#mcad-body .mcad-card-head .history-time-btn").click();
  step({ name: "times: local with the zone, UTC one tap away", ok: /\(\d\d:\d\d(–\d\d:\d\d)?Z\)$/.test(utcHead), note: utcHead });

  // ---- 4. Bob moves a part the proposal moves: skipped on both pages
  await ev(B, ([k, dx]) => window.sharedcopper.collab.moveBy([k], dx, 0), [pC.kiid, 0.5 * mm]);
  step({ ...(await converged("bob moves")), name: "Bob moves a part the proposal moves" });
  for (const c of [A, B]) await waitIn(c, (ref) => [...document.querySelectorAll("#mcad-body .mcad-change")].some((li) => new RegExp(`\\b${ref}\\b`).test(li.textContent) && li.querySelector(".mcad-check").getAttribute("aria-disabled") === "true"), pC.ref);
  const skipped = rowOf(await cardRows(B), pC.ref);
  const described = await ev(B, () => {
    const box = document.querySelector('#mcad-body .mcad-check[aria-disabled="true"]');
    return document.getElementById(box?.getAttribute("aria-describedby") ?? "")?.textContent ?? null;
  });
  step({
    name: "a stale change is skipped (unchecked, disabled, why, the checkbox described by it)",
    ok: !!skipped && !skipped.checked && skipped.disabled && skipped.why === "Skipped: changed on the board since" && described === skipped.why,
    note: skipped?.why,
  });
  const overlapsCard = await toolbarOverlaps(A);
  step({ name: "desktop toolbar with the MCAD badge: no controls overlap", ok: !overlapsCard.length, note: overlapsCard.join(", ") });
  await shot(A, "desktop-card", "#mcad-panel");
  await shot(A, "desktop");

  // ---- 5. hover rings, Enter zooms
  await A.page.locator("#mcad-body .mcad-change .mcad-item").first().hover();
  const ring = await ev(A, () => window.sharedcopper.collab.mcadRing?.() ?? null);
  await A.page.mouse.move(5, 5);
  step({ name: "hovering a change rings it on the canvas", ok: Array.isArray(ring) && ring[2] > 0, note: JSON.stringify(ring) });

  // ---- 6. Preview, Back to live
  await A.page.locator("#mcad-body .mcad-card button", { hasText: /^Preview$/ }).click();
  await waitIn(A, () => {
    const bar = document.querySelector(".history-bar");
    return window.sharedcopper.collab.history.showingExternal && window.sharedcopper.collab.history.planView?.plan && bar && !bar.hidden;
  });
  const bar = await ev(A, () => document.querySelector(".history-bar").innerText.replace(/\s+/g, " "));
  const plan = await ev(A, () => window.sharedcopper.collab.history.planView.plan);
  step({
    name: "Preview: History's bar and diff, the checked changes",
    ok: bar.includes("Previewing MCAD proposal (SolidWorks — Sam)") && bar.includes("Only you see this.") && bar.includes("Apply 2 for everyone") && plan.mode === "mcad" && plan.counts.changed >= 2,
    note: `${bar}; ${JSON.stringify(plan.counts)}`,
  });
  await shot(A, "preview");
  const exitBtn = A.page.locator("#mcad-body .mcad-card .mcad-preview");
  const exitState = { text: await exitBtn.textContent(), pressed: await exitBtn.getAttribute("aria-pressed") };
  const overlapsPreview = await toolbarOverlaps(A);
  step({ name: "previewing: the toolbar's controls don't overlap; the card's button says Exit preview", ok: !overlapsPreview.length && exitState.text === "Exit preview" && exitState.pressed === "true", note: `${overlapsPreview.join(", ")} ${JSON.stringify(exitState)}` });
  await exitBtn.click();
  await waitIn(A, () => !window.sharedcopper.collab.history.active && document.querySelector(".history-bar").hidden);
  await A.page.locator("#mcad-body .mcad-card button", { hasText: /^Preview$/ }).click();
  await waitIn(A, () => window.sharedcopper.collab.history.showingExternal && !document.querySelector(".history-bar").hidden);
  await A.page.locator(".history-bar button", { hasText: "Back to live" }).click();
  await waitIn(A, () => !window.sharedcopper.collab.history.active && document.querySelector(".history-bar").hidden);
  step({ name: "Exit preview and the bar's Back to live both return to the live board", ok: true });

  // ---- 7. one unchecked: "Apply 1 · reject 1", one group, Bob's notice, Ctrl+Z
  const historyBefore = await serverSeq();
  const pAbefore = await footprint(A, pA.kiid);
  await A.page.locator("#mcad-body .mcad-change", { hasText: new RegExp(`\\b${pB.ref}\\b`) }).locator(".mcad-check").click();
  const applyLabel = (await panelState(A)).apply;
  step({ name: "one unchecked: the button says what gets rejected", ok: applyLabel === "Apply 1 · reject 1", note: applyLabel });
  await A.page.locator("#mcad-body .mcad-apply").click();
  await waitIn(A, () => /^Applied 1 MCAD change for everyone\. Press (Ctrl\+Z|⌘Z) to undo\.$/.test(document.getElementById("status").textContent));
  const appliedConv = await converged("applied");
  const top = (await (await fetch(`${base}/api/boards/${id}/history?limit=1`)).json()).versions[0];
  const pAafter = await footprint(B, pA.kiid);
  step({
    name: "Apply: one group in History, MCAD changes (SolidWorks — Sam), by Alice; the part where SolidWorks put it",
    ok: appliedConv.ok && appliedConv.seq === historyBefore + 1 && top.seq === historyBefore + 1 && /^MCAD changes \(SolidWorks — Sam\)/.test(top.summary + (top.source?.what ?? "")) && top.author === "Alice" && Math.abs(pAafter.x - pA.x - 2.4 * mm) < 1000,
    note: `${top.summary}; ${top.source?.what}; x ${pAbefore.x} -> ${pAafter.x}`,
  });
  await waitIn(B, () => !!document.querySelector("#mcad-body .mcad-notice"));
  const notice = (await panelState(B)).notice;
  const bobStatus = await statusText(B);
  step({
    name: "Bob's page: the card becomes the notice, and the toast",
    ok: notice === "Alice accepted 1 MCAD change from SolidWorks — Sam." && bobStatus === notice && (await panelState(B)).badge === null,
    note: `${notice} / ${bobStatus}`,
  });
  await shot(B, "bob-notice", "#mcad-panel");
  // The DRC after it (History's card, in the panel)
  await waitIn(A, () => {
    const r = window.sharedcopper.collab.mcad.report;
    return !r || !("running" in r);
  }, undefined, 200000);
  const report = await ev(A, () => window.sharedcopper.collab.mcad.report?.title ?? null);
  step({ name: "after Apply: DRC and History's card", ok: report === "DRC: SolidWorks — Sam", note: report });
  await shot(A, "applied", "#mcad-panel");
  await ev(A, () => window.sharedcopper.collab.mcad.dismissReport());
  await A.page.locator("#board-stage, .stage").first().focus().catch(() => {});
  await ev(A, () => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await A.page.keyboard.press("Control+z");
  await waitIn(B, ([k, x]) => window.sharedcopper.collab.list("FOOTPRINT").then((l) => Math.abs(l.find((f) => f.kiid === k).x - x) < 1000), [pA.kiid, pAbefore.x]);
  const undoConv = await converged("undo");
  step({ ...undoConv, name: "one Ctrl+Z on Alice's page undoes it, for everyone", ok: undoConv.ok && Math.abs((await footprint(A, pA.kiid)).x - pAbefore.x) < 1000 });

  // ---- 8. a third proposal: phone width, then Reject all with the inline confirm
  const p3 = await propose((m) => move(m, pD, -1 * mm, 0.5 * mm));
  for (const c of [A, B]) await waitIn(c, () => document.querySelector("#mcad-body .mcad-card-head")?.textContent?.startsWith("Proposal"));
  const P = await openClient("Carol", { width: 390, height: 844 }, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await waitIn(P, () => !!document.querySelector("#mcad-body .mcad-card"));
  // (the dock is a short scrolling sheet under the canvas on a phone: the toolbar badge scrolls the section to its top)
  await P.page.locator("#mcad").click();
  await sleep(300);
  const phone = await ev(P, () => {
    const s = document.getElementById("mcad-panel").getBoundingClientRect();
    const card = document.querySelector("#mcad-body .mcad-card").getBoundingClientRect();
    const dock = document.getElementById("right-dock").getBoundingClientRect();
    const head = document.querySelector("#mcad-panel .dock-head").getBoundingClientRect();
    return {
      width: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
      gutter: Math.round(card.left - s.left),
      right: Math.round(s.right - card.right),
      badge: !document.getElementById("mcad").hidden,
      cardShown: card.height > 100 && card.top < dock.bottom && card.bottom > dock.top,
      headShown: head.top >= dock.top - 1 && head.bottom <= dock.bottom,
    };
  });
  await shot(P, "phone");
  await shot(P, "phone-panel", "#right-dock");
  step({
    name: "phone width: the badge scrolls the dock to the section (heading and card shown), no sideways scroll, a 16px gutter",
    ok: phone.scroll <= phone.width && phone.gutter >= 16 && phone.right >= 16 && phone.badge && phone.cardShown && phone.headShown,
    note: JSON.stringify(phone),
  });
  await P.context.close();

  await A.page.locator("#mcad-body .mcad-card button", { hasText: /^Reject all$/ }).click();
  const question = await ev(A, () => document.querySelector("#mcad-body .mcad-question")?.textContent);
  await shot(A, "reject-confirm", "#mcad-panel");
  step({ name: "Reject all asks inline (one change: \"Reject this change\")", ok: question === "Reject this change from SolidWorks — Sam?", note: question });
  await A.page.locator("#mcad-body .mcad-card .danger-btn", { hasText: /^Reject$/ }).click();
  await waitIn(A, () => document.getElementById("status").textContent === "Rejected 1 MCAD change from SolidWorks — Sam.");
  for (const c of [A, B]) await waitIn(c, () => document.getElementById("mcad").hidden && !document.querySelector("#mcad-body .mcad-card:not(.mcad-notice)"));
  const msgs = await (await fetch(`${link}/messages`)).json();
  const answered = msgs.filter((m) => m.direction === "in" && m.kind === "proposal").every((m) => m.status === "answered");
  step({ name: "Reject all: answered no, the badge goes on both pages", ok: answered && msgs.some((m) => m.direction === "out" && m.kind === "response" && m.answers === p3.n), note: `${msgs.length} messages` });

  // ---- 9. live sync: the add-in's event stream through the server; the "without review" switch on both pages
  const events = await fetch(`${link}/events`, { headers: { Authorization: `Bearer ${code}` } });
  const reader = events.body.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  await reader.cancel();
  step({ name: "live: the add-in's event stream (its code) starts with hello", ok: events.status === 200 && /^event: hello\ndata: \{"seq":\d+,"model":\d+,"waiting":0\}\n\n/.test(first), note: first.slice(0, 120) });
  const autoOf = (c) => ev(c, () => {
    const s = document.querySelector("#mcad-body .mcad-peer .mcad-auto");
    return s ? [s.textContent, s.getAttribute("role"), s.getAttribute("aria-checked")] : null;
  });
  const autoBefore = await autoOf(A);
  await A.page.click("#mcad-body .mcad-peer .mcad-auto");
  await waitIn(B, () => document.querySelector("#mcad-body .mcad-peer .mcad-auto")?.getAttribute("aria-checked") === "false");
  const autoStored = db.prepare("SELECT auto_apply FROM mcad_peers WHERE id = ?").get(peer).auto_apply;
  await shot(A, "auto-apply-off", "#mcad-panel");
  await A.page.click("#mcad-body .mcad-peer .mcad-auto");
  await waitIn(B, () => document.querySelector("#mcad-body .mcad-peer .mcad-auto")?.getAttribute("aria-checked") === "true");
  step({
    name: "live: the add-in's row has the without-review switch, on; switched off on one page, it's off on both and stored",
    ok: autoBefore?.[0] === AUTO_LABEL && autoBefore[1] === "switch" && autoBefore[2] === "true" && autoStored === 0,
    note: `${JSON.stringify(autoBefore)}; stored ${autoStored}`,
  });

  // ---- 10. the sync log and unlink (inline confirm)
  await A.page.locator("#mcad-body .mcad-peer .history-row-menu").click();
  await A.page.getByRole("menuitem", { name: "Sync log and IDX files…" }).click();
  await waitIn(A, () => document.querySelectorAll("#mcad-body .mcad-log-list li").length > 0);
  const logRows = await ev(A, () => document.querySelectorAll("#mcad-body .mcad-log-list li").length);
  step({ name: "the sync log lists every message with its file", ok: logRows === msgs.length, note: `${logRows} rows` });
  await shot(A, "sync-log", "#mcad-panel");
  await A.page.locator("#mcad-body .mcad-log button", { hasText: "Close" }).click();
  await A.page.locator("#mcad-body .mcad-peer .history-row-menu").click();
  await A.page.getByRole("menuitem", { name: "Unlink…" }).click();
  const unlinkQ = await ev(A, () => document.querySelector("#mcad-body .mcad-peer .mcad-question")?.textContent);
  await A.page.locator("#mcad-body .mcad-peer .danger-btn", { hasText: "Unlink" }).click();
  for (const c of [A, B]) await waitIn(c, () => !document.querySelector("#mcad-body .mcad-peer"));
  step({ name: "Unlink asks inline; the tool goes on both pages", ok: unlinkQ === "Unlink SolidWorks — Sam? Existing board items stay.", note: unlinkQ });
  db.close();
} catch (e) {
  result.error = String(e?.stack ?? e);
  console.error(`FAIL ${result.error}`);
  for (const c of [A, B]) await shot(c, `error-${c.name}`).catch(() => {});
}

for (const c of [A, B]) {
  result[`console${c.name}`] = c.logs.filter((l) => /error|warn/i.test(l)).slice(-20);
}
result.serverLog = serverLog.join("").split("\n").slice(-40);
result.ok = !result.error && result.steps.every((s) => passed(s));
await writeFile(join(out, "results.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ok: result.ok, error: result.error, steps: result.steps.map((s) => [s.name, passed(s)]) }));
await browser.close();
server.kill("SIGTERM");
process.exit(result.ok ? 0 : 1);
