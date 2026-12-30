// SPDX-License-Identifier: AGPL-3.0-or-later
// B1 History panel test. Runs in the Playwright image on the build host, headless; nothing opens on
// any screen. Starts the document server with a data dir, uploads a board, opens it in two browser
// contexts ("Alice" and "Bob") and:
//   - edits from both; Alice opens the History panel: authors, summaries, Alice's quick edits grouped
//   - Alice clicks a version: the canvas shows that version (its board's bytes), read-only, with the
//     bar; meanwhile Bob keeps editing and Alice's own held edit stays pending: her live board takes
//     Bob's groups and keeps hers, nothing changes for Bob; editing keys do nothing; UTC one tap away
//   - naming a version (Bob's page gets the name), Esc back to live
//   - restore from the bar with the inline confirm: one new group, both pages converge on the server,
//     the board holds the version's items; one Ctrl+Z on Alice's page takes it back, converged again
//   - screenshots of the panel and the bar (desktop and phone width)
//   - with --demos: a project's schematic history through the API and the project page's session
//     (KiCad's complex_hierarchy): authors and summaries, a name, a restore as one group, its undo
// With --renderer webgpu both pages draw with KiCad's GPU canvas; the run fails on a fallback to Cairo.
// Writes results.json and screenshots to --out.
//
//   node history.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --board <pcb>
//                    --out <dir> [--renderer cairo|webgpu] [--port 8771] [--demos <KiCad demos dir>]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS, LOG_FLAGS } from "./webgpu-flags.mjs";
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
const port = Number(opt("port", "8771"));
const renderer = opt("renderer", "cairo");
await mkdir(out, { recursive: true });
const dataDir = join(out, "data");

const serverLog = [];
const server = spawn(
  process.execPath,
  withTestAccount([opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", dataDir]),
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SHAREDCOPPER_REVISION: "history-test" } },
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

// Upload the board as a user would
const form = new FormData();
form.set("pcb", new Blob([await readFile(boardPath)]), basename(boardPath));
const proPath = boardPath.replace(/\.kicad_pcb$/, ".kicad_pro");
if (existsSync(proPath)) form.set("pro", new Blob([await readFile(proPath)]), basename(proPath));
form.set("by", "Alice");
form.set("org", TEST_ORG);
const up = await fetch(`${base}/api/boards`, { method: "POST", body: form });
if (!up.ok) throw new Error(`upload failed: ${up.status} ${await up.text()}`);
const { id, url: pageUrl } = await up.json();

const result = { board: basename(boardPath), id, renderer, steps: [] };
const browser = await chromium.launch({ headless: true, args: [...(renderer === "webgpu" ? WEBGPU_FLAGS : []), ...LOG_FLAGS] });
result.browser = `chromium ${browser.version()}`;
// A page that dies says only "Target crashed" to its calls: how it ended (the signal's number, or Chromium's code) is here
{
  const cdp = await browser.newBrowserCDPSession();
  cdp.on("Target.targetCrashed", (e) => {
    (result.crashes ??= []).push({ at: new Date().toISOString(), status: e.status, errorCode: e.errorCode });
    console.error(`a page crashed: ${e.status}, code ${e.errorCode}`);
  });
  await cdp.send("Target.setDiscoverTargets", { discover: true });
}

async function openClient(name) {
  const context = await browser.newContext(signedIn({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, timezoneId: "America/Los_Angeles" }, name));
  const page = await context.newPage();
  const logs = [];
  page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  await page.goto(`${base}${pageUrl}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 120000 });
  const drawnWith = await page.evaluate(() => window.sharedcopper.rendererInfo());
  if (drawnWith?.renderer !== renderer) throw new Error(`${name}: asked for ${renderer}, drawn with ${JSON.stringify(drawnWith)}`);
  return { name, page, logs };
}
const A = await openClient("Alice");
const B = await openClient("Bob");

const ev = (c, fn, arg) => c.page.evaluate(fn, arg);
const step = (s) => {
  result.steps.push(s);
  console.error(`${s.ok === false ? "FAIL" : "ok  "} ${s.name}${s.note ? ` (${s.note})` : ""}`);
};
const shot = (c, name) => c.page.screenshot({ path: join(out, `${name}.png`) });
async function waitIn(c, fn, arg, timeout = 20000) {
  const t = Date.now();
  while (!(await c.page.evaluate(fn, arg))) {
    if (Date.now() - t > timeout) throw new Error(`timed out in ${c.name} waiting for ${String(fn).slice(0, 160)}`);
    await new Promise((r) => setTimeout(r, 20));
  }
  return Date.now() - t;
}
const serverSeq = async () => (await (await fetch(`${base}/api/boards/${id}`)).json()).seq;
/** The edits after version @a seq, newest first: not the versions that only filled the zones they left (the server's, where
 *  a page would take long). */
const editsSince = async (seq) => (await (await fetch(`${base}/api/boards/${id}/history?limit=50`)).json()).versions.filter((v) => v.seq > seq && !v.follows);
const lastEdit = async () => (await editsSince(-1))[0];
async function converged(label) {
  for (const c of [A, B]) await ev(c, () => window.sharedcopper.collab.session.settled(20000));
  const seq = await serverSeq();
  for (const c of [A, B]) await waitIn(c, (s) => window.sharedcopper.collab.session.serverSeq >= s, seq);
  for (const c of [A, B]) await ev(c, () => window.sharedcopper.collab.session.settled(20000));
  const a = await ev(A, () => window.sharedcopper.collab.boardHash());
  const b = await ev(B, () => window.sharedcopper.collab.boardHash());
  const s = await ev(A, () => window.sharedcopper.collab.serverHash());
  return { label, ok: a === b && b === s.hash, seq: s.seq, alice: a.slice(0, 12), bob: b.slice(0, 12), server: s.hash.slice(0, 12) };
}
const sha = async (buf) => Buffer.from(await crypto.subtle.digest("SHA-256", buf)).toString("hex");
const fileAt = async (seq) => Buffer.from(await (await fetch(`${base}/api/boards/${id}/download?format=native${seq === undefined ? "" : `&seq=${seq}`}`)).arrayBuffer());
/** The board's top-level items, sorted (a restored item may sit elsewhere in KiCad's lists). */
const topItems = (buf) => {
  const list = [];
  for (const line of buf.toString("utf8").split("\n").slice(1)) {
    if (/^\t\(/.test(line) || !list.length) list.push(line);
    else list[list.length - 1] += `\n${line}`;
  }
  return list.sort();
};
const sameItems = (x, y) => {
  const a = topItems(x);
  const b = topItems(y);
  return a.length === b.length && a.every((v, i) => v === b[i]);
};
const moveBy = (c, kiid, dx, dy) => ev(c, ([k, dx, dy]) => window.sharedcopper.collab.moveBy([k], dx, dy), [kiid, dx, dy]);
const setValue = (c, kiid, v) => ev(c, ([k, v]) => window.sharedcopper.collab.setProps(k, { Value: v }), [kiid, v]);

try {
  const fps = (await ev(A, () => window.sharedcopper.collab.list("FOOTPRINT"))).filter((f) => !f.locked).sort((p, q) => p.x - q.x || p.y - q.y);
  if (fps.length < 6) throw new Error(`need 6 unlocked footprints, have ${fps.length}`);
  const [F1, F2, F3, F4, F5, F6] = fps.slice(0, 6).map((f) => f.kiid);
  const mm = 1_000_000;

  // ---- edits from both: Alice twice in a row (one row in the list), then Bob, then Alice
  await moveBy(A, F1, 2 * mm, 0);
  await moveBy(A, F2, 0, 2 * mm);
  await converged("alice");
  await setValue(B, F3, "BOB-1");
  const c0 = await converged("bob");
  const V = c0.seq; // the version to look at and restore: after Bob's edit
  const fileV = await fileAt(V);
  await moveBy(A, F1, 3 * mm, 0);
  step({ ...(await converged("edits")), name: "edits from both pages" });

  // ---- the panel
  await A.page.click("#history-panel .panel-toggle");
  await waitIn(A, () => document.querySelectorAll("#history-body .history-row").length >= 4);
  const rows = await ev(A, () => [...document.querySelectorAll("#history-body > .history-list > li > .history-row-line > .history-row")].map((b) => ({ seq: Number(b.dataset.seq), text: b.innerText, label: b.getAttribute("aria-label") })));
  result.rows = rows;
  const head = rows[0];
  step({
    name: "History panel: newest first, authors, summaries, Alice's two quick moves grouped, the upload last",
    ok:
      head.seq > V && (await editsSince(V)).length === 1 && /Alice/.test(head.text) && /Moved 1 footprint(?! and)/.test(head.text) &&
      rows.some((r) => r.seq === V && /Bob/.test(r.text) && /Edited 1 footprint(?! and)/.test(r.text)) &&
      rows.some((r) => /Alice/.test(r.text) && /2 versions/.test(r.text)) &&
      /Uploaded board/.test(rows[rows.length - 1].text) &&
      rows.every((r) => / (AM|PM) P[SD]T/.test(r.text)),
    note: rows.map((r) => `${r.seq}: ${r.text.replace(/\s+/g, " ")}`).join(" | "),
  });
  // What the moves did to the pours isn't what changed: it's told apart, and the zoom leaves it out
  {
    const res = await ev(A, async ([id, seq]) => {
      const r = await fetch(`/api/boards/${id}/history/plan`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "compare", seq }) });
      return r.json();
    }, [id, V]);
    const { counts, diff, bbox } = res;
    const made = diff.filter((d) => !d.follows);
    const zones = diff.filter((d) => d.type === "ZONE");
    const largest = Math.max(0, ...zones.map((z) => z.after?.[2] ?? 0));
    step({
      name: "comparing counts what was done, not the zones it refilled",
      ok: made.length === 1 && made[0].kiid === F1 && counts.changed === 1 && !counts.added && !counts.removed && zones.every((z) => z.follows) && (!largest || bbox[2] < largest),
      note: JSON.stringify({ counts, zones: zones.map((z) => z.follows), bbox, largest }),
    });
  }
  await A.page.locator("#history-panel").screenshot({ path: join(out, "panel.png") });

  // ---- preview: Alice holds an edit of her own (pending), then looks at version V
  await ev(A, () => window.sharedcopper.collab.session.hold(true));
  await moveBy(A, F5, 0, -2 * mm);
  const pendingBefore = await ev(A, () => window.sharedcopper.collab.session.pendingCount);
  const liveBefore = await ev(A, () => window.sharedcopper.collab.boardHash());
  const bobSeqBefore = await ev(B, () => window.sharedcopper.collab.session.serverSeq);
  await A.page.click(`#history-body .history-row[data-seq="${V}"]`);
  await waitIn(A, (v) => {
    const bar = document.querySelector(".history-bar");
    return bar && !bar.hidden && bar.innerText.includes(`Viewing version ${v}`) && !bar.innerText.includes("Loading");
  }, V, 60000);
  const shown = await ev(A, () => window.sharedcopper.collab.shownBoardHash());
  step({ name: "preview: the canvas shows version V (its server save, byte for byte)", ok: shown === (await sha(fileV)) });
  await shot(A, "preview-bar");

  // Bob keeps editing meanwhile
  await moveBy(B, F4, -2 * mm, 0);
  await setValue(B, F6, "BOB-2");
  await ev(B, () => window.sharedcopper.collab.session.settled(20000));
  const sNow = await serverSeq();
  await waitIn(A, (s) => window.sharedcopper.collab.session.serverSeq >= s, sNow);
  await ev(A, async () => {
    // the queue has applied Bob's groups
    await window.sharedcopper.collab.session.exclusive(async () => {});
  });
  const shownStill = await ev(A, () => window.sharedcopper.collab.shownBoardHash());
  const f4 = await ev(A, (k) => window.sharedcopper.collab.info(k), F4);
  const f4bob = await ev(B, (k) => window.sharedcopper.collab.info(k), F4);
  const f5 = await ev(A, (k) => window.sharedcopper.collab.info(k), F5);
  const pendingNow = await ev(A, () => window.sharedcopper.collab.session.pendingCount);
  step({
    name: "preview isolation: the version stays on screen, Alice's live board takes Bob's edits, her held edit stays pending",
    ok: shownStill === shown && f4.x === f4bob.x && f4.y === f4bob.y && pendingNow === pendingBefore && pendingBefore === 1 && (await ev(A, () => window.sharedcopper.collab.boardHash())) !== liveBefore,
    note: `pending ${pendingBefore} -> ${pendingNow}; F5 at ${f5.y}`,
  });
  step({
    name: "preview isolation: Bob's page saw no change from the preview (only his own groups)",
    ok: (await ev(B, () => window.sharedcopper.collab.session.serverSeq)) > bobSeqBefore && (await editsSince(bobSeqBefore)).map((v) => v.author).join() === "Bob,Bob",
  });

  // Editing keys do nothing while a version is shown
  await A.page.mouse.move(640, 400);
  await A.page.keyboard.press("Control+z");
  await A.page.keyboard.press("Delete");
  await A.page.keyboard.press("r");
  await new Promise((r) => setTimeout(r, 300));
  step({
    name: "preview is read-only: Ctrl+Z, Delete and R change nothing; the tools are inert",
    ok:
      (await ev(A, () => window.sharedcopper.collab.session.pendingCount)) === 1 &&
      (await ev(A, () => document.getElementById("collab-tools").inert && document.getElementById("collab-panel").inert)),
  });

  // UTC one tap away
  await A.page.click(".history-time-btn");
  const barText = await ev(A, () => document.querySelector(".history-bar").innerText);
  step({ name: "the bar: local time first (12-hour, zone), UTC after one tap", ok: /\d:\d\d (AM|PM) P[SD]T \(\d\d:\d\dZ\)/.test(barText), note: barText.replace(/\s+/g, " ") });

  // Name the version from the bar; Bob's page gets the name
  await A.page.click(".history-bar button:has-text('Add name')");
  await A.page.fill(".history-name-input", "Before Bob's second pass");
  await A.page.keyboard.press("Enter");
  await waitIn(A, (v) => document.querySelector(`#history-body .history-row[data-seq="${v}"]`)?.innerText.includes("Before Bob's second pass"), V);
  await waitIn(B, (v) => window.sharedcopper.collab.session.names.some((n) => n.seq === v && n.name === "Before Bob's second pass"), V);
  const named = await (await fetch(`${base}/api/boards/${id}/history?limit=1`)).json();
  step({ name: "name a version: in Alice's list, sent to Bob's page, kept by the server", ok: named.names.some((n) => n.seq === V && n.by === "Alice") });
  await shot(A, "preview-named");

  // Esc goes back to the live board; Alice's held edit goes through
  await A.page.click("#stage", { position: { x: 30, y: 300 } });
  await A.page.keyboard.press("Escape");
  await waitIn(A, () => document.querySelector(".history-bar").hidden && !document.getElementById("collab-tools").inert);
  step({ name: "Esc: back to the live board, editing on again", ok: (await ev(A, () => window.sharedcopper.collab.shownBoardHash())) === (await ev(A, () => window.sharedcopper.collab.boardHash())) });
  await ev(A, () => window.sharedcopper.collab.session.hold(false));
  step({ ...(await converged("after preview")), name: "after the preview: Alice's held edit reached everyone, converged" });

  // ---- restore version V from the bar, with the inline confirm
  const fileBefore = await fileAt();
  await A.page.click(`#history-body .history-row[data-seq="${V}"]`);
  await waitIn(A, () => !document.querySelector(".history-bar").innerText.includes("Loading") && !document.querySelector(".history-bar").hidden, null, 60000);
  await A.page.locator(".history-bar").getByRole("button", { name: "Restore", exact: true }).click();
  const question = await ev(A, () => document.querySelector(".history-bar-question")?.innerText ?? "");
  await shot(A, "restore-confirm");
  const seqBefore = await serverSeq();
  await A.page.click(".history-bar button:has-text('Restore for everyone')");
  await waitIn(A, () => document.querySelector(".history-bar").hidden, null, 60000);
  const cr = await converged("restore");
  const fileRestored = await fileAt();
  step({ ...cr, name: "restore: one new group, both pages and the server converge", ok: cr.ok && (await editsSince(seqBefore)).length === 1, note: question });
  {
    const a = topItems(fileV);
    const b = topItems(fileRestored);
    // Where each differing item differs: its first lines that are not the other's
    const diffLines = (x, others) => {
      const id = /\(uuid "([^"]+)"/.exec(x)?.[1];
      const other = others.find((o) => id && o.includes(`(uuid "${id}")`));
      if (!other) return x.slice(0, 300);
      const ol = new Set(other.split("\n"));
      return `${id}: ${x.split("\n").filter((l) => !ol.has(l)).slice(0, 6).join(" | ")}`;
    };
    const onlyV = a.filter((x) => !b.includes(x)).map((x) => diffLines(x, b));
    const onlyNow = b.filter((x) => !a.includes(x)).map((x) => diffLines(x, a));
    step({
      name: "restore: the board holds exactly version V's items",
      ok: !onlyV.length && !onlyNow.length,
      ...(onlyV.length || onlyNow.length ? { onlyV, onlyNow } : {}),
    });
  }
  const top = await lastEdit();
  step({ name: "restore: listed as Alice's 'restored version V'", ok: top.author === "Alice" && top.summary === `Restored version ${V} (Before Bob's second pass)`, note: top.summary });
  await waitIn(B, () => !document.getElementById("collab-tools").inert);

  // ---- one Ctrl+Z on Alice's page undoes the restore
  await A.page.click("#stage", { position: { x: 30, y: 300 } });
  await A.page.keyboard.press("Control+z");
  await waitIn(A, (s) => window.sharedcopper.collab.session.serverSeq >= s, cr.seq + 1, 20000);
  const cu = await converged("undo");
  step({ ...cu, name: "one Ctrl+Z undoes the restore: both pages converge", ok: cu.ok && (await editsSince(seqBefore)).length === 2 });
  step({ name: "after the undo: the board holds the items it had before the restore", ok: sameItems(await fileAt(), fileBefore) });

  // ---- the panel after all that, and the phone layout
  await waitIn(A, (s) => Number(document.querySelector("#history-body .history-row")?.dataset.seq) === s, cu.seq);
  await A.page.locator("#history-panel").screenshot({ path: join(out, "panel-after.png") });
  await A.page.setViewportSize({ width: 390, height: 844 });
  // (at this width the dock scrolls under the stacked panels: open the version as its row would)
  await ev(A, (v) => window.sharedcopper.collab.history.preview(v), V);
  await waitIn(A, () => !document.querySelector(".history-bar").hidden && !document.querySelector(".history-bar").innerText.includes("Loading"), null, 60000);
  const fits = await ev(A, () => {
    const r = document.querySelector(".history-bar").getBoundingClientRect();
    return r.left >= 0 && r.right <= window.innerWidth + 0.5;
  });
  step({ name: "phone width: the bar fits the screen", ok: fits });
  await shot(A, "preview-bar-phone");
  await A.page.click(".history-bar button:has-text('Back to live')");
  await waitIn(A, () => document.querySelector(".history-bar").hidden);
  await A.page.setViewportSize({ width: 1280, height: 800 });

  // ---- B1b: area restore, revert, replay, compare, DRC after
  await historyOps(fps.slice(6).map((f) => f.kiid));

  if (opt("vme")) await vmeTiming();

  // ---- a project's schematic history (API + the project page's session; its panel is a follow-up)
  if (opt("demos")) await schematicHistory();
} catch (e) {
  result.error = String(e.stack || e);
  console.error(result.error);
  for (const c of [A, B]) await shot(c, `error-${c.name}`).catch(() => {});
}

/** POST .../history/plan from the test itself (what the server says, to check the page against). */
async function apiPlan(req, docId = id) {
  const res = await fetch(`${base}/api/boards/${docId}/history/plan`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req) });
  if (!res.ok) throw new Error(`plan ${JSON.stringify(req)}: ${res.status} ${await res.text()}`);
  return res.json();
}
function diffSet(p) {
  return p.diff.filter((d) => !d.follows).map((d) => `${d.change}:${d.kiid}`).sort();
}
function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
/** Are these items now as they were at version @a seq? (the server's compare, on just them) */
async function asAt(seq, kiids) {
  return (await apiPlan({ mode: "compare", seq, kiids })).diff.length === 0;
}
/**
 * A footprint's place as the page's core sees it (position, orientation, side, box, value): what a restore
 * brings back.
 */
async function placeOf(kiids) {
  return JSON.stringify(
    await ev(A, async (ks) => Promise.all(ks.map(async (k) => {
      const i = await window.sharedcopper.collab.info(k);
      return i && [i.x, i.y, i.orientation, i.layer, i.bbox, i.value];
    })), kiids),
  );
}
function boxesMeet(a, b) {
  return a[0] <= b[0] + b[2] && b[0] <= a[0] + a[2] && a[1] <= b[1] + b[3] && b[1] <= a[1] + a[3];
}

/** Wait for the panel's plan to be on screen (diff drawn, bar asking). */
async function planShown(c, timeout = 90000) {
  await waitIn(c, () => {
    const h = window.sharedcopper.collab.history;
    const bar = document.querySelector(".history-bar");
    return h.planView?.plan && h.lastDiff && bar && !bar.hidden && !bar.innerText.includes("Calculating");
  }, null, timeout);
  return ev(c, () => {
    const h = window.sharedcopper.collab.history;
    return { plan: h.planView.plan, diff: h.lastDiff, bar: document.querySelector(".history-bar").innerText, panel: document.querySelector(".history-changes")?.innerText ?? "" };
  });
}
/** Confirm the plan on screen from the bar; the group is sequenced and both pages converge. */
async function confirmPlan(label) {
  const seqBefore = await serverSeq();
  await A.page.click(".history-bar .primary-btn");
  await waitIn(A, () => document.querySelector(".history-bar").hidden, null, 60000);
  const c = await converged(label);
  const made = await editsSince(seqBefore);
  return { ...c, ok: c.ok && made.length === 1, seq: made[0]?.seq, seqBefore };
}
/** One Ctrl+Z on Alice's page; both converge. */
async function undoOnce(label) {
  const seqBefore = await serverSeq();
  await A.page.click("#stage", { position: { x: 30, y: 300 } });
  await A.page.keyboard.press("Escape");
  await A.page.keyboard.press("Control+z");
  await waitIn(A, (s) => window.sharedcopper.collab.session.serverSeq >= s, seqBefore + 1, 20000);
  return converged(label);
}
/** Open a version row's menu and choose @a label; false if the row is folded into a group. */
async function rowMenu(seq, label) {
  const more = A.page.locator(`#history-body .history-row-menu[aria-label="More actions for version ${seq}"]`);
  if (!(await more.count())) return false;
  await more.click();
  await A.page.locator(`.popup-menu [role="menuitem"][data-label="${label}"]`).click();
  return true;
}
/** Wait for the DRC report the panel shows after the operation whose group is at @a seq (or later). */
async function reportShown(c, seq) {
  await waitIn(c, (s) => {
    const r = window.sharedcopper.collab.history.report;
    return r && !r.running && r.seq >= s;
  }, seq, 180000);
  return ev(c, () => {
    const r = window.sharedcopper.collab.history.report;
    return { ...r, text: document.querySelector(".history-report")?.innerText ?? "", focus: window.sharedcopper.collab.overlay.focus.length };
  });
}
/** Center the canvas on a box [x, y, w, h] (nm), about @a px CSS pixels across (once its viewer is up). */
async function viewBox(c, b, px = 360) {
  for (let i = 0; ; i++) {
    try {
      return await ev(c, ([b, px]) => {
        const r = document.getElementById("stage").getBoundingClientRect();
        const nm = Math.max(b[2], b[3], 1e5) / px;
        return window.sharedcopper.collab.view.setViewport(b[0] + b[2] / 2 - (r.width / 2) * nm, b[1] + b[3] / 2 - (r.height / 2) * nm, nm);
      }, [b, px]);
    } catch (e) {
      if (i >= 20 || !/no board viewer attached/.test(String(e))) throw e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

/**
 * B1b through the page: an area restore from a box selection and the canvas's menu (a part moved out
 * comes back, a deleted track is recreated, a pasted track goes, a part moved elsewhere stays), with
 * its diff and confirm, converged on both pages, the diff == what the group changed, one Ctrl+Z; a
 * revert with a conflicting later edit (skipped, reported); a replay after a restore with a conflict
 * (skipped, then taken); Compare with live; DRC after a partial restore that leaves a track dangling.
 */
async function historyOps(spare) {
  const mm = 1_000_000;
  const infos = {};
  for (const k of spare) infos[k] = await ev(A, (k) => window.sharedcopper.collab.info(k), k);
  const tracks = (await ev(A, () => window.sharedcopper.collab.list("PCB_TRACK"))).filter((t) => t.class === "PCB_TRACK" && !t.locked);
  const F = spare.find((k) => tracks.some((t) => boxesMeet(t.bbox, infos[k].bbox)));
  const fb = infos[F].bbox;
  const area = [fb[0] - 1 * mm, fb[1] - 1 * mm, fb[2] + 2 * mm, fb[3] + 2 * mm];
  const D = tracks.find((t) => boxesMeet(t.bbox, area)).kiid;
  const far = [area[0] - 25 * mm, area[1] - 25 * mm, area[2] + 50 * mm, area[3] + 50 * mm];
  const G = spare.find((k) => k !== F && !boxesMeet(infos[k].bbox, far));
  const other = tracks.find((t) => !boxesMeet(t.bbox, far)).kiid;
  const rest = spare.filter((k) => k !== F && k !== G);
  await converged("before the area edits");
  const N = await serverSeq();
  const [placeF, placeG] = [await placeOf([F]), await placeOf([G])];

  // ---- area restore. The edits: Bob deletes D, Alice moves F out of the area and pastes a track into it, Bob moves G
  await ev(B, (k) => window.sharedcopper.collab.remove([k]), D);
  await moveBy(A, F, area[2] + 10 * mm, 0);
  const pasted = await ev(A, async ([k, x, y]) => {
    const c = window.sharedcopper.collab;
    const copy = await c.client.request("sharedcopper.edit.v1.Copy", { kiids: [k] });
    return c.session.edit(() => c.client.request("sharedcopper.edit.v1.Paste", { text: copy.text, x, y }));
  }, [other, fb[0] + fb[2] / 2, fb[1] + fb[3] / 2]);
  const X = pasted.kiids?.[0];
  await moveBy(B, G, 0, 5 * mm);
  step({ ...(await converged("area edits")), name: "B1b area restore: the edits (D deleted, F moved out, X pasted in, G moved) converge", note: `N=${N} F=${F.slice(-8)} D=${D.slice(-8)} X=${X?.slice(-8)} G=${G.slice(-8)}` });

  // The box, dragged by mouse from an empty point to an empty point around F's old place
  await ev(A, () => window.sharedcopper.collab.setTool("select"));
  await viewBox(A, area);
  const empty = async (x, y) => !(await ev(A, ([x, y]) => window.sharedcopper.collab.candidates(x, y), [x, y])).length;
  let [x0, y0, x1, y1] = [area[0], area[1], area[0] + area[2], area[1] + area[3]];
  for (let i = 0; i < 20 && !(await empty(x0, y0)); i++) [x0, y0] = [x0 - 0.3 * mm, y0 - 0.3 * mm];
  for (let i = 0; i < 20 && !(await empty(x1, y1)); i++) [x1, y1] = [x1 + 0.3 * mm, y1 + 0.3 * mm];
  const p0 = await ev(A, ([x, y]) => window.sharedcopper.collab.toClient(x, y), [x0, y0]);
  const p1 = await ev(A, ([x, y]) => window.sharedcopper.collab.toClient(x, y), [x1, y1]);
  await A.page.mouse.move(p0.x, p0.y);
  await A.page.mouse.down();
  for (let i = 1; i <= 12; i++) await A.page.mouse.move(p0.x + ((p1.x - p0.x) * i) / 12, p0.y + ((p1.y - p0.y) * i) / 12);
  await A.page.mouse.up();
  await waitIn(A, () => !!window.sharedcopper.collab.tool.lastArea);
  const boxed = await ev(A, () => window.sharedcopper.collab.tool.lastArea);
  // Right-click inside the box (on pic_programmer that is on the ground zone, or a part)
  const at = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
  const before = { lastArea: boxed, selection: await ev(A, () => window.sharedcopper.collab.tool.selection), emptyAt: [await empty(x0, y0), await empty(x1, y1)] };
  await A.page.mouse.click(at.x, at.y, { button: "right" });
  await waitIn(A, () => window.sharedcopper.collab.contextMenu.isOpen);
  const menuLabels = await ev(A, () => window.sharedcopper.collab.contextMenu.menu.labels);
  if (!menuLabels.includes("Restore Area to Version…")) {
    step({ name: "B1b: the canvas menu after a box selection offers Restore Area to Version…", ok: false, note: JSON.stringify({ before, after: await ev(A, () => ({ lastArea: window.sharedcopper.collab.tool.lastArea, selection: window.sharedcopper.collab.tool.selection })), menuLabels }) });
    throw new Error("no Restore Area to Version… in the canvas menu");
  }
  await A.page.locator('.popup-menu [role="menuitem"][data-label="Restore Area to Version…"]').click();
  await waitIn(A, () => document.querySelector(".history-mode")?.innerText.includes("restore the area"));
  step({ name: "B1b: a box selection, then right-click > Restore Area to Version… asks for a version in the panel", ok: menuLabels.includes("Restore Area to Version…") && !!boxed, note: menuLabels.join(" | ") });
  await A.page.locator(`#history-body .history-row[data-seq="${N}"]`).click();
  const shown = await planShown(A);
  const p = shown.plan;
  const byKiid = new Map(p.diff.map((d) => [d.kiid, d.change]));
  step({
    name: "B1b area restore plan: F changed (comes back), D added (recreated), X removed (deleted), G untouched",
    ok: byKiid.get(F) === "changed" && byKiid.get(D) === "added" && byKiid.get(X) === "removed" && !byKiid.has(G),
    note: `${p.diff.map((d) => `${d.change} ${d.label}`).join(", ")}; plan ${p.ms} ms, diff drawn in ${shown.diff.ms.toFixed(1)} ms (${shown.diff.shapes} shapes)`,
  });
  const counts = await ev(A, () => Object.fromEntries([...document.querySelectorAll(".history-counts li")].map((li) => [li.className.replace("diff-", ""), li.querySelector("strong").innerText])));
  step({
    name: "B1b diff view: the panel's counts are the plan's; the bar asks; the diff is on the canvas",
    ok: counts.added === `Added: ${p.counts.added}` && counts.removed === `Removed: ${p.counts.removed}` && counts.changed === `Changed: ${p.counts.changed}` && /Restore this area to version/.test(shown.bar) && shown.diff.shapes >= 3,
    note: `${JSON.stringify(counts)} | ${shown.bar.replace(/\s+/g, " ")}`,
  });
  result.areaRestore = { planMs: p.ms, diffMs: shown.diff.ms, shapes: shown.diff.shapes, counts: p.counts };
  await A.page.click(".history-bar button:has-text('Zoom to changes')");
  await new Promise((r) => setTimeout(r, 400));
  await shot(A, "area-restore-confirm");
  await A.page.locator("#history-panel").screenshot({ path: join(out, "area-restore-panel.png") });
  const fileBeforeArea = await fileAt();
  const cr = await confirmPlan("area restore");
  step({ ...cr, name: "B1b area restore: one new group, both pages and the server converge" });
  step({
    name: "B1b area restore applied: F and D as at version N, X gone on both pages, G still moved",
    ok: (await placeOf([F])) === placeF && (await asAt(N, [D])) && (await placeOf([G])) !== placeG && (await ev(A, (k) => window.sharedcopper.collab.info(k), X)) === null && (await ev(B, (k) => window.sharedcopper.collab.info(k), X)) === null,
  });
  const actual = await apiPlan({ mode: "compare", seq: cr.seqBefore });
  step({ name: "B1b: the diff's counts match what the group changed (compare with the version before it)", ok: same(diffSet(actual), diffSet(p)), note: `plan ${diffSet(p).length}, actual ${diffSet(actual).length}` });
  const top = await lastEdit();
  step({ name: "B1b area restore: listed as Alice's 'Restored an area to version N'", ok: top.author === "Alice" && top.summary.startsWith(`Restored an area to version ${N}`), note: top.summary });
  const rep1 = await reportShown(A, cr.seq);
  step({ name: "B1b: DRC runs after the operation; the panel says what it found where it changed things", ok: /DRC — Restored an area/.test(rep1.text) && rep1.seq >= cr.seq, note: rep1.text.replace(/\s+/g, " ") });
  const cu = await undoOnce("undo area restore");
  step({ ...cu, name: "B1b: one Ctrl+Z undoes the area restore; both converge on the board from before", ok: cu.ok && sameItems(await fileAt(), fileBeforeArea) });
  await ev(A, () => window.sharedcopper.collab.history.dismissReport());

  // ---- revert with a conflicting later edit
  {
    const [F1, F2] = rest.slice(0, 2);
    const placeF1 = await placeOf([F1]);
    await ev(A, ([a, b]) => window.sharedcopper.collab.moveBy([a, b], 0, 3_000_000), [F1, F2]);
    await converged("revert: Alice's edit");
    const [k, edit] = [await serverSeq(), (await lastEdit()).seq];
    await moveBy(B, F2, 2 * mm, 0);
    await converged("revert: Bob's later edit");
    const later = (await lastEdit()).seq;
    const placeF2 = await placeOf([F2]);
    if (!(await rowMenu(k, "Revert this version's changes…"))) await ev(A, (k) => window.sharedcopper.collab.history.plan({ mode: "revert", seqs: [k] }), edit);
    const sr = await planShown(A);
    const c = sr.plan.conflicts[0];
    step({
      name: "B1b revert: the item a later version changed is flagged and skipped (who, which version), the other goes back",
      ok: same(diffSet(sr.plan), [`changed:${F1}`]) && sr.plan.conflicts.length === 1 && c.kiid === F2 && c.by?.seq === later && c.by.author === "Bob" && /1 skipped/.test(sr.bar) && /Changed later in version \d+ by Bob, \d+:\d\d (AM|PM)/.test(sr.panel),
      note: `${sr.bar.replace(/\s+/g, " ")} | ${sr.panel.replace(/\s+/g, " ")}`,
    });
    await shot(A, "revert-confirm");
    const rc = await confirmPlan("revert");
    step({ ...rc, name: "B1b revert: one group, converged; F1 as before the version, F2 keeps Bob's edit", ok: rc.ok && (await placeOf([F1])) === placeF1 && (await placeOf([F2])) === placeF2 });
    await reportShown(A, rc.seq);
    await ev(A, () => window.sharedcopper.collab.history.dismissReport());
  }

  // ---- replay after a restore, with a conflict: skip, undo, then take
  {
    const [F3, F4] = rest.slice(2, 4);
    await converged("replay: start");
    const B0 = await serverSeq();
    const [p0F3, p0F4] = [await placeOf([F3]), await placeOf([F4])];
    await moveBy(A, F3, 1 * mm, 1 * mm);
    await converged("replay v1");
    const [v1, e1] = [await serverSeq(), (await lastEdit()).seq];
    await setValue(B, F3, "BOB-REPLAY");
    await converged("replay v2");
    await ev(A, ([a, b]) => window.sharedcopper.collab.moveBy([a, b], 2_000_000, 0), [F3, F4]);
    await converged("replay v3");
    const [v3, e3] = [await serverSeq(), (await lastEdit()).seq];
    const [p3F3, p3F4] = [await placeOf([F3]), await placeOf([F4])];
    // Alice restores all of B0
    await ev(A, (s) => window.sharedcopper.collab.history.plan({ mode: "restore", seq: s }), B0);
    await planShown(A);
    const rr = await confirmPlan("replay: the restore");
    await reportShown(A, rr.seq);
    // Replay v1 and v3, from the rows: v1's menu, then v3's row
    if (!(await rowMenu(v1, "Choose versions to replay…"))) await ev(A, (s) => window.sharedcopper.collab.history.startReplay(s), e1);
    const row3 = A.page.locator(`#history-body .history-row[data-seq="${v3}"]`);
    if (await row3.count()) await row3.click();
    else await ev(A, (s) => (window.sharedcopper.collab.history.choosing.seqs.add(s), window.sharedcopper.collab.history.render()), e3);
    const go = await ev(A, () => document.querySelector('[data-focus="replay-go"]')?.innerText);
    await A.page.click('[data-focus="replay-go"]');
    const sp = await planShown(A);
    const c = sp.plan.conflicts.find((x) => x.kiid === F3);
    step({
      name: "B1b replay: an unselected version between the chosen ones is reported as a conflict, with Keep live and Apply replay",
      ok: go === "Preview replay (2)" && c?.reason === "between" && c.by?.author === "Bob" && diffSet(sp.plan).includes(`changed:${F4}`) && !diffSet(sp.plan).includes(`changed:${F3}`) && (await ev(A, (k) => !!document.querySelector(`[data-focus="take-${k}"]`), F3)),
      note: `${sp.bar.replace(/\s+/g, " ")} | ${sp.panel.replace(/\s+/g, " ")}`,
    });
    await shot(A, "replay-conflict");
    const rs = await confirmPlan("replay (skip)");
    step({ ...rs, name: "B1b replay (skip): one group, converged; F4 as after v3, F3 left as restored", ok: rs.ok && (await placeOf([F4])) === p3F4 && (await placeOf([F3])) === p0F3 });
    await reportShown(A, rs.seq);
    const ru = await undoOnce("undo replay");
    step({ ...ru, name: "B1b replay: one Ctrl+Z undoes it", ok: ru.ok && (await placeOf([F4])) === p0F4 && (await placeOf([F3])) === p0F3 });
    await ev(A, ([a, b]) => window.sharedcopper.collab.history.plan({ mode: "replay", seqs: [a, b] }), [e1, e3]);
    await planShown(A);
    await A.page.click(`[data-focus="take-${F3}"]`);
    await waitIn(A, (k) => window.sharedcopper.collab.history.planView?.plan?.conflicts.find((x) => x.kiid === k)?.taken === true && !window.sharedcopper.collab.history.busy, F3, 60000);
    const st = await planShown(A);
    step({ name: "B1b replay (take): Apply replay plans it again with the item in", ok: [F3, F4].every((k) => diffSet(st.plan).includes(`changed:${k}`)), note: diffSet(st.plan).join(", ") });
    const rt = await confirmPlan("replay (take)");
    step({ ...rt, name: "B1b replay (take): converged; F3 and F4 as after v3", ok: rt.ok && (await placeOf([F3])) === p3F3 && (await placeOf([F4])) === p3F4 });
    await reportShown(A, rt.seq);
    await ev(A, () => window.sharedcopper.collab.history.dismissReport());
  }

  // ---- Compare with live, from a version row
  {
    const vs = (await (await fetch(`${base}/api/boards/${id}/history?limit=50`)).json()).versions;
    const target = vs.find((v) => v.seq > 0 && v.seq <= N - 2) ?? vs[vs.length - 1];
    if (!(await rowMenu(target.seq, "Compare with live"))) await ev(A, (s) => window.sharedcopper.collab.history.plan({ mode: "compare", seq: s }), target.seq);
    const sc = await planShown(A);
    const api = await apiPlan({ mode: "compare", seq: target.seq });
    step({
      name: "B1b Compare with live: the live board with the diff since that version; counts are the server's",
      ok: same(sc.plan.counts, api.counts) && same(diffSet(sc.plan), diffSet(api)) && /Changes from version \d+ to live/.test(sc.bar) && (await ev(A, () => Promise.all([window.sharedcopper.collab.shownBoardHash(), window.sharedcopper.collab.boardHash()]).then(([a, b]) => a === b))),
      note: `${JSON.stringify(api.counts)}; diff drawn in ${sc.diff.ms.toFixed(1)} ms`,
    });
    result.compare = { planMs: sc.plan.ms, diffMs: sc.diff.ms, shapes: sc.diff.shapes, counts: sc.plan.counts };
    await A.page.click(".history-bar button:has-text('Zoom to changes')");
    await new Promise((r) => setTimeout(r, 400));
    await shot(A, "compare-diff");
    await A.page.click(".history-bar button:has-text('Back to live')");
    await waitIn(A, () => document.querySelector(".history-bar").hidden && !document.getElementById("collab-tools").inert);
  }

  // ---- DRC after a partial restore that leaves a track dangling (the tracks the store test found)
  if (opt("ops")) {
    const ops = JSON.parse(await readFile(opt("ops"), "utf8"));
    const pr = ops.partialRestoreDrc;
    if (!pr?.T) throw new Error(`no partialRestoreDrc in ${opt("ops")}`);
    await converged("dangling: start");
    const N2 = await serverSeq();
    await ev(B, (k) => window.sharedcopper.collab.remove(k), [pr.T, pr.T2]);
    await converged("dangling: Bob deletes the two tracks");
    await ev(A, (a) => window.sharedcopper.collab.history.pickVersion({ area: a }), pr.area);
    await A.page.locator(`#history-body .history-row[data-seq="${N2}"]`).click();
    const sd = await planShown(A);
    step({ name: "B1b partial restore: only the track in the area comes back", ok: same(diffSet(sd.plan), [`added:${pr.T}`]), note: diffSet(sd.plan).join(", ") });
    const dc = await confirmPlan("partial restore");
    const rep = await reportShown(A, dc.seq);
    step({
      ...dc,
      name: "B1b DRC after the partial restore: the panel reports the dangling track it created, ringed on the canvas",
      ok: dc.ok && rep.dangling.some((m) => m.items.includes(pr.T)) && rep.focus >= 1 && /dangling/.test(rep.text),
      note: rep.text.replace(/\s+/g, " "),
    });
    // The dangling track and what is around it, a few millimetres across
    const m = rep.dangling.find((d) => d.items.includes(pr.T)) ?? { x: pr.area[0], y: pr.area[1] };
    await viewBox(A, [m.x - 4_000_000, m.y - 4_000_000, 8_000_000, 8_000_000], 500);
    await new Promise((r) => setTimeout(r, 400));
    await shot(A, "drc-after");
    await A.page.locator("#history-panel").screenshot({ path: join(out, "drc-after-panel.png") });
    await undoOnce("undo partial restore");
    await ev(A, () => window.sharedcopper.collab.history.dismissReport());
  }
}

/** End-to-end times on a bigger board (vme-wren): plan + result board + diff drawn, for Compare with
 *  now and an area restore after some edits. */
async function vmeTiming() {
  const form = new FormData();
  form.set("pcb", new Blob([await readFile(opt("vme"))]), "vme-wren.kicad_pcb");
  const vpro = opt("vme").replace(/\.kicad_pcb$/, ".kicad_pro");
  if (existsSync(vpro)) form.set("pro", new Blob([await readFile(vpro)]), "vme-wren.kicad_pro");
  form.set("org", TEST_ORG);
  const { url: vurl } = await (await fetch(`${base}/api/boards`, { method: "POST", body: form })).json();
  const ctx = await browser.newContext(signedIn({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, timezoneId: "America/Los_Angeles" }, "Carol"));
  const page = await ctx.newPage();
  const C = { name: "Carol-vme", page, logs: [] };
  await page.goto(`${base}${vurl}?name=Carol&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 180000 });
  const vfps = (await ev(C, () => window.sharedcopper.collab.list("FOOTPRINT"))).filter((f) => !f.locked);
  for (let i = 0; i < 40; i++) await ev(C, ([k, d]) => window.sharedcopper.collab.moveBy([k], d, d), [vfps[(i * 37) % vfps.length].kiid, (i % 2 ? 1 : -1) * 254000]);
  await ev(C, () => window.sharedcopper.collab.session.settled(30000));
  const xs = vfps.map((f) => f.bbox[0]);
  const ys = vfps.map((f) => f.bbox[1]);
  const quarter = [Math.min(...xs), Math.min(...ys), (Math.max(...xs) - Math.min(...xs)) / 2, (Math.max(...ys) - Math.min(...ys)) / 2];
  const timing = {};
  for (const [label, req] of [
    ["compare with version 0", { mode: "compare", seq: 0 }],
    ["area restore (a quarter of the board) to version 0", { mode: "restore", seq: 0, area: quarter }],
  ]) {
    const t0 = Date.now();
    await ev(C, (r) => window.sharedcopper.collab.history.plan(r), req);
    const s = await planShown(C, 180000);
    timing[label] = { endToEndMs: Date.now() - t0, planMs: s.plan.ms, diffMs: +s.diff.ms.toFixed(1), shapes: s.diff.shapes, items: s.plan.diff.length };
    await ev(C, () => window.sharedcopper.collab.history.backToLive());
  }
  result.vmeTiming = timing;
  step({ name: "B1b on vme-wren: compare and area restore timed end to end (plan, result board, diff drawn)", ok: Object.keys(timing).length === 2, note: JSON.stringify(timing) });
  await ctx.close();
}

async function schematicHistory() {
  const { zipSync } = createRequire(opt("server"))("fflate");
  const dir = join(opt("demos"), "complex_hierarchy");
  const files = {};
  const walk = async (d) => {
    for (const name of await readdir(d)) {
      const p = join(d, name);
      if ((await stat(p)).isDirectory()) await walk(p);
      else files[`complex_hierarchy/${relative(dir, p).split("\\").join("/")}`] = await readFile(p);
    }
  };
  await walk(dir);
  const zip = new FormData();
  zip.set("zip", new Blob([zipSync(files)]), "complex_hierarchy.zip");
  zip.set("by", "Alice");
  zip.set("org", TEST_ORG);
  const res = await fetch(`${base}/api/projects`, { method: "POST", body: zip });
  if (!res.ok) throw new Error(`project upload: ${res.status} ${await res.text()}`);
  const { id: pid, url: purl } = await res.json();
  const api = `${base}/api/projects/${pid}/schematic`;
  const sheets = async (seq) => (await (await fetch(`${api}${seq === undefined ? "" : `?seq=${seq}`}`)).json()).files;
  const ctx = await browser.newContext(signedIn({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, timezoneId: "America/Los_Angeles" }, "Alice"));
  const page = await ctx.newPage();
  const P = { name: "Alice-project", page, logs: [] };
  page.on("pageerror", (e) => P.logs.push(`pageerror: ${e.message}`));
  await page.goto(`${base}${purl}?name=Alice&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.project?.session?.connected, null, { timeout: 180000 });
  // A symbol, as the page's core lists the schematic's items
  const kiid = (await ev(P, () => window.sharedcopper.project.items())).find((i) => i.class === "SCH_SYMBOL")?.kiid;
  if (!kiid) throw new Error("no symbol in the schematic");
  const setValue = async (v) => {
    await ev(P, ([k, v]) => window.sharedcopper.project.setProps(k, { Value: v }), [kiid, v]);
    await ev(P, () => window.sharedcopper.project.session.settled(20000));
  };
  await setValue("B1-A");
  await setValue("B1-B");
  const page1 = await (await fetch(`${api}/history`)).json();
  step({
    name: "schematic history: versions newest first, Alice's edits summarized, the upload last",
    ok:
      page1.seq === 2 && page1.versions.map((v) => v.seq).join() === "2,1,0" &&
      page1.versions.slice(0, 2).every((v) => v.author === "Alice" && v.summary === "Edited 1 symbol") &&
      page1.versions[2].summary === "Uploaded project",
    note: page1.versions.map((v) => `${v.seq} ${v.author}: ${v.summary}`).join(" | "),
  });
  const named = await fetch(`${api}/history/names/1`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Value A", by: "Alice" }) });
  const r = await (await fetch(`${api}/history/1/restore`)).json();
  const restored = await ev(P, ([at, ops]) => window.sharedcopper.project.session.restore(1, at, ops), [r.seq, r.ops]);
  await ev(P, () => window.sharedcopper.project.session.settled(20000));
  const top = (await (await fetch(`${api}/history?limit=1`)).json()).versions[0];
  const same = (x, y) => JSON.stringify(Object.entries(x).sort()) === JSON.stringify(Object.entries(y).sort());
  step({
    name: "schematic restore: one group, the sheets as they were at version 1, listed by name",
    ok: named.ok && restored.ok && top.seq === 3 && same(await sheets(), await sheets(1)) && top.summary === "Restored version 1 (Value A)",
    note: `${r.ops.length} op(s); ${top.summary}`,
  });
  await ev(P, () => window.sharedcopper.project.session.undo());
  await ev(P, () => window.sharedcopper.project.session.settled(20000));
  step({ name: "schematic restore: one undo takes it back", ok: same(await sheets(), await sheets(2)) && (await sheets()) !== null });
  await ctx.close();
}

for (const c of [A, B]) {
  result[`log${c.name}`] = await ev(c, () => window.sharedcopper.collab?.session.log ?? []).catch(() => []);
  result[`console${c.name}`] = c.logs.filter((l) => /error|warn/i.test(l)).slice(-20);
  result[`drawnWithAtEnd${c.name}`] = await ev(c, () => window.sharedcopper.rendererInfo()).catch(() => null);
}
result.serverLog = serverLog.join("").split("\n").slice(-30);
const kept = [A, B].every((c) => result[`drawnWithAtEnd${c.name}`]?.renderer === renderer);
if (!kept && !result.error) result.error = `a page stopped drawing with ${renderer}`;
result.ok = !result.error && result.steps.every((s) => passed(s));
await writeFile(join(out, "results.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ok: result.ok, error: result.error, steps: result.steps.map((s) => [s.name, passed(s)]) }));
await browser.close();
server.kill("SIGTERM");
process.exit(result.ok ? 0 : 1);
