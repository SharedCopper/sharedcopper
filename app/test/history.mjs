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
  [opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", dataDir],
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
const up = await fetch(`${base}/api/boards`, { method: "POST", body: form });
if (!up.ok) throw new Error(`upload failed: ${up.status} ${await up.text()}`);
const { id } = await up.json();

const result = { board: basename(boardPath), id, renderer, steps: [] };
const browser = await chromium.launch({ headless: true, args: [...(renderer === "webgpu" ? WEBGPU_FLAGS : []), ...LOG_FLAGS] });
result.browser = `chromium ${browser.version()}`;

async function openClient(name) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, timezoneId: "America/Los_Angeles" });
  const page = await context.newPage();
  const logs = [];
  page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  await page.goto(`${base}/b/${id}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.kicadweb?.collab, null, { timeout: 120000 });
  const drawnWith = await page.evaluate(() => window.kicadweb.rendererInfo());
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
async function converged(label) {
  for (const c of [A, B]) await ev(c, () => window.kicadweb.collab.session.settled(20000));
  const seq = await serverSeq();
  for (const c of [A, B]) await waitIn(c, (s) => window.kicadweb.collab.session.serverSeq >= s, seq);
  for (const c of [A, B]) await ev(c, () => window.kicadweb.collab.session.settled(20000));
  const a = await ev(A, () => window.kicadweb.collab.boardHash());
  const b = await ev(B, () => window.kicadweb.collab.boardHash());
  const s = await ev(A, () => window.kicadweb.collab.serverHash());
  return { label, ok: a === b && b === s.hash, seq: s.seq, alice: a.slice(0, 12), bob: b.slice(0, 12), server: s.hash.slice(0, 12) };
}
const sha = async (buf) => Buffer.from(await crypto.subtle.digest("SHA-256", buf)).toString("hex");
const fileAt = async (seq) => Buffer.from(await (await fetch(`${base}/api/boards/${id}/download?format=native${seq === undefined ? "" : `&seq=${seq}`}`)).arrayBuffer());
/**
 * A rectangle's corners in one order (as app/test/project-sync.mjs): a rotated footprint's rectangles
 * come back from an op with their corners swapped, same geometry (ISSUES.md, "Protobuf round trip").
 */
function normalizeRects(text) {
  const lines = text.split("\n");
  for (let i = 0; i + 2 < lines.length; i++) {
    if (!lines[i].includes("(fp_rect")) continue;
    const s = /^(\s*)\(start (\S+) (\S+)\)/.exec(lines[i + 1]);
    const e = /^(\s*)\(end (\S+) (\S+)\)/.exec(lines[i + 2]);
    if (!s || !e) continue;
    const [x0, y0, x1, y1] = [s[2], s[3], e[2], e[3]].map(Number);
    lines[i + 1] = `${s[1]}(start ${Math.min(x0, x1)} ${Math.min(y0, y1)})`;
    lines[i + 2] = `${e[1]}(end ${Math.max(x0, x1)} ${Math.max(y0, y1)})`;
  }
  return lines.join("\n");
}

/** The board's top-level items, sorted (a restored item may sit elsewhere in KiCad's lists), with
 *  rectangle corners normalized. */
const topItems = (buf) => {
  const list = [];
  for (const line of normalizeRects(buf.toString("utf8")).split("\n").slice(1)) {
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
const moveBy = (c, kiid, dx, dy) => ev(c, ([k, dx, dy]) => window.kicadweb.collab.moveBy([k], dx, dy), [kiid, dx, dy]);
const setValue = (c, kiid, v) => ev(c, ([k, v]) => window.kicadweb.collab.setProps(k, { Value: v }), [kiid, v]);

try {
  const fps = (await ev(A, () => window.kicadweb.collab.list("FOOTPRINT"))).filter((f) => !f.locked).sort((p, q) => p.x - q.x || p.y - q.y);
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
  const rows = await ev(A, () => [...document.querySelectorAll("#history-body > .history-list > li > .history-row")].map((b) => ({ seq: Number(b.dataset.seq), text: b.innerText, label: b.getAttribute("aria-label") })));
  result.rows = rows;
  const head = rows[0];
  step({
    name: "History panel: newest first, authors, summaries, Alice's two quick moves grouped, the upload last",
    ok:
      head.seq === V + 1 && /Alice/.test(head.text) && /Moved 1 footprint/.test(head.text) &&
      rows.some((r) => r.seq === V && /Bob/.test(r.text) && /Edited 1 footprint/.test(r.text)) &&
      rows.some((r) => /Alice/.test(r.text) && /2 versions/.test(r.text)) &&
      /Uploaded board/.test(rows[rows.length - 1].text) &&
      rows.every((r) => / (AM|PM) P[SD]T/.test(r.text)),
    note: rows.map((r) => `${r.seq}: ${r.text.replace(/\s+/g, " ")}`).join(" | "),
  });
  await A.page.locator("#history-panel").screenshot({ path: join(out, "panel.png") });

  // ---- preview: Alice holds an edit of her own (pending), then looks at version V
  await ev(A, () => window.kicadweb.collab.session.hold(true));
  await moveBy(A, F5, 0, -2 * mm);
  const pendingBefore = await ev(A, () => window.kicadweb.collab.session.pendingCount);
  const liveBefore = await ev(A, () => window.kicadweb.collab.boardHash());
  const bobSeqBefore = await ev(B, () => window.kicadweb.collab.session.serverSeq);
  await A.page.click(`#history-body .history-row[data-seq="${V}"]`);
  await waitIn(A, (v) => {
    const bar = document.querySelector(".history-bar");
    return bar && !bar.hidden && bar.innerText.includes(`Viewing version ${v}`) && !bar.innerText.includes("Loading");
  }, V, 60000);
  const shown = await ev(A, () => window.kicadweb.collab.shownBoardHash());
  step({ name: "preview: the canvas shows version V (its server save, byte for byte)", ok: shown === (await sha(fileV)) });
  await shot(A, "preview-bar");

  // Bob keeps editing meanwhile
  await moveBy(B, F4, -2 * mm, 0);
  await setValue(B, F6, "BOB-2");
  await ev(B, () => window.kicadweb.collab.session.settled(20000));
  const sNow = await serverSeq();
  await waitIn(A, (s) => window.kicadweb.collab.session.serverSeq >= s, sNow);
  await ev(A, async () => {
    // the queue has applied Bob's groups
    await window.kicadweb.collab.session.exclusive(async () => {});
  });
  const shownStill = await ev(A, () => window.kicadweb.collab.shownBoardHash());
  const f4 = await ev(A, (k) => window.kicadweb.collab.info(k), F4);
  const f4bob = await ev(B, (k) => window.kicadweb.collab.info(k), F4);
  const f5 = await ev(A, (k) => window.kicadweb.collab.info(k), F5);
  const pendingNow = await ev(A, () => window.kicadweb.collab.session.pendingCount);
  step({
    name: "preview isolation: the version stays on screen, Alice's live board takes Bob's edits, her held edit stays pending",
    ok: shownStill === shown && f4.x === f4bob.x && f4.y === f4bob.y && pendingNow === pendingBefore && pendingBefore === 1 && (await ev(A, () => window.kicadweb.collab.boardHash())) !== liveBefore,
    note: `pending ${pendingBefore} -> ${pendingNow}; F5 at ${f5.y}`,
  });
  step({
    name: "preview isolation: Bob's page saw no change from the preview (only his own groups)",
    ok: (await ev(B, () => window.kicadweb.collab.session.serverSeq)) === bobSeqBefore + 2,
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
      (await ev(A, () => window.kicadweb.collab.session.pendingCount)) === 1 &&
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
  await waitIn(B, (v) => window.kicadweb.collab.session.names.some((n) => n.seq === v && n.name === "Before Bob's second pass"), V);
  const named = await (await fetch(`${base}/api/boards/${id}/history?limit=1`)).json();
  step({ name: "name a version: in Alice's list, sent to Bob's page, kept by the server", ok: named.names.some((n) => n.seq === V && n.by === "Alice") });
  await shot(A, "preview-named");

  // Esc goes back to the live board; Alice's held edit goes through
  await A.page.click("#stage", { position: { x: 30, y: 300 } });
  await A.page.keyboard.press("Escape");
  await waitIn(A, () => document.querySelector(".history-bar").hidden && !document.getElementById("collab-tools").inert);
  step({ name: "Esc: back to the live board, editing on again", ok: (await ev(A, () => window.kicadweb.collab.shownBoardHash())) === (await ev(A, () => window.kicadweb.collab.boardHash())) });
  await ev(A, () => window.kicadweb.collab.session.hold(false));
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
  step({ ...cr, name: "restore: one new group, both pages and the server converge", ok: cr.ok && cr.seq === seqBefore + 1, note: question });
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
    const rawSame = (x, y) => {
      const p = x.toString("utf8").split("\n").slice(1).sort();
      const q = y.toString("utf8").split("\n").slice(1).sort();
      return p.length === q.length && p.every((l, i) => l === q[i]);
    };
    step({
      name: "restore: the board holds exactly version V's items (rectangle corner order aside)",
      ok: !onlyV.length && !onlyNow.length,
      rectOrderOnly: !rawSame(fileV, fileRestored),
      ...(onlyV.length || onlyNow.length ? { onlyV, onlyNow } : {}),
    });
  }
  const top = (await (await fetch(`${base}/api/boards/${id}/history?limit=1`)).json()).versions[0];
  step({ name: "restore: listed as Alice's 'restored version V'", ok: top.author === "Alice" && top.summary === `Restored version ${V} (Before Bob's second pass)`, note: top.summary });
  await waitIn(B, () => !document.getElementById("collab-tools").inert);

  // ---- one Ctrl+Z on Alice's page undoes the restore
  await A.page.click("#stage", { position: { x: 30, y: 300 } });
  await A.page.keyboard.press("Control+z");
  await waitIn(A, (s) => window.kicadweb.collab.session.serverSeq >= s, seqBefore + 2, 20000);
  const cu = await converged("undo");
  step({ ...cu, name: "one Ctrl+Z undoes the restore: both pages converge", ok: cu.ok && cu.seq === seqBefore + 2 });
  step({ name: "after the undo: the board holds the items it had before the restore", ok: sameItems(await fileAt(), fileBefore) });

  // ---- the panel after all that, and the phone layout
  await waitIn(A, (s) => Number(document.querySelector("#history-body .history-row")?.dataset.seq) === s, seqBefore + 2);
  await A.page.locator("#history-panel").screenshot({ path: join(out, "panel-after.png") });
  await A.page.setViewportSize({ width: 390, height: 844 });
  // (at this width the dock scrolls under the stacked panels: open the version as its row would)
  await ev(A, (v) => window.kicadweb.collab.history.preview(v), V);
  await waitIn(A, () => !document.querySelector(".history-bar").hidden && !document.querySelector(".history-bar").innerText.includes("Loading"), null, 60000);
  const fits = await ev(A, () => {
    const r = document.querySelector(".history-bar").getBoundingClientRect();
    return r.left >= 0 && r.right <= window.innerWidth + 0.5;
  });
  step({ name: "phone width: the bar fits the screen", ok: fits });
  await shot(A, "preview-bar-phone");
  await A.page.click(".history-bar button:has-text('Back to live')");
  await waitIn(A, () => document.querySelector(".history-bar").hidden);

  // ---- a project's schematic history (API + the project page's session; its panel is a follow-up)
  if (opt("demos")) await schematicHistory();
} catch (e) {
  result.error = String(e.stack || e);
  console.error(result.error);
  for (const c of [A, B]) await shot(c, `error-${c.name}`).catch(() => {});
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
  const res = await fetch(`${base}/api/projects`, { method: "POST", body: zip });
  if (!res.ok) throw new Error(`project upload: ${res.status} ${await res.text()}`);
  const pid = (await res.json()).id;
  const api = `${base}/api/projects/${pid}/schematic`;
  const sheets = async (seq) => (await (await fetch(`${api}${seq === undefined ? "" : `?seq=${seq}`}`)).json()).files;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, timezoneId: "America/Los_Angeles" });
  const page = await ctx.newPage();
  const P = { name: "Alice-project", page, logs: [] };
  page.on("pageerror", (e) => P.logs.push(`pageerror: ${e.message}`));
  await page.goto(`${base}/p/${pid}?name=Alice&renderer=${renderer}`);
  await page.waitForFunction(() => window.kicadweb?.project?.session?.connected, null, { timeout: 180000 });
  // A symbol, as the page's core lists the schematic's items
  const kiid = (await ev(P, () => window.kicadweb.project.items())).find((i) => i.class === "SCH_SYMBOL")?.kiid;
  if (!kiid) throw new Error("no symbol in the schematic");
  const setValue = async (v) => {
    await ev(P, ([k, v]) => window.kicadweb.project.setProps(k, { Value: v }), [kiid, v]);
    await ev(P, () => window.kicadweb.project.session.settled(20000));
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
  const restored = await ev(P, ([at, ops]) => window.kicadweb.project.session.restore(1, at, ops), [r.seq, r.ops]);
  await ev(P, () => window.kicadweb.project.session.settled(20000));
  const top = (await (await fetch(`${api}/history?limit=1`)).json()).versions[0];
  const same = (x, y) => JSON.stringify(Object.entries(x).sort()) === JSON.stringify(Object.entries(y).sort());
  step({
    name: "schematic restore: one group, the sheets as they were at version 1, listed by name",
    ok: named.ok && restored.ok && top.seq === 3 && same(await sheets(), await sheets(1)) && top.summary === "Restored version 1 (Value A)",
    note: `${r.ops.length} op(s); ${top.summary}`,
  });
  await ev(P, () => window.kicadweb.project.session.undo());
  await ev(P, () => window.kicadweb.project.session.settled(20000));
  step({ name: "schematic restore: one undo takes it back", ok: same(await sheets(), await sheets(2)) && (await sheets()) !== null });
  await ctx.close();
}

for (const c of [A, B]) {
  result[`log${c.name}`] = await ev(c, () => window.kicadweb.collab?.session.log ?? []).catch(() => []);
  result[`console${c.name}`] = c.logs.filter((l) => /error|warn/i.test(l)).slice(-20);
  result[`drawnWithAtEnd${c.name}`] = await ev(c, () => window.kicadweb.rendererInfo()).catch(() => null);
}
result.serverLog = serverLog.join("").split("\n").slice(-30);
const kept = [A, B].every((c) => result[`drawnWithAtEnd${c.name}`]?.renderer === renderer);
if (!kept && !result.error) result.error = `a page stopped drawing with ${renderer}`;
result.ok = !result.error && result.steps.every((s) => s.ok !== false);
await writeFile(join(out, "results.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ok: result.ok, error: result.error, steps: result.steps.map((s) => [s.name, s.ok !== false]) }));
await browser.close();
server.kill("SIGTERM");
process.exit(result.ok ? 0 : 1);
