// SPDX-License-Identifier: AGPL-3.0-or-later
// M6 placement tools under collaboration: server + two headless Chromium clients, "Alice" and "Bob"
// (Playwright image). Every edit must converge (Alice, Bob and the server byte-identical, KiCad's
// formatter), be one op group in the journal, and undo in one step.
//   P1  Align to Top from the right-click menu's Align/Distribute submenu (mouse): the item under the
//       cursor is the target; one group; Bob converges; Alice's one undo restores the board
//   P2  Distribute Horizontally with Even Gaps from the toolbar's Arrange menu, by keyboard only
//   P3  phone width (390 px), touch: the Arrange menu's submenu opens in place and works by taps
// Then downloads the board for KiCad 10.0 (download.kicad_pcb) for scripts/compare/v10-check.sh.
//
//   node placement.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                      --board <pcb> --out <dir>
import { spawn } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { createRequire } from "node:module";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const board = opt("board");
const port = Number(opt("port", "8769"));
await mkdir(out, { recursive: true });

const docDir = join(out, "doc");
await mkdir(docDir, { recursive: true });
const stem = basename(board, ".kicad_pcb");
await copyFile(board, join(docDir, `${stem}.kicad_pcb`));
await copyFile(board.replace(/\.kicad_pcb$/, ".kicad_pro"), join(docDir, `${stem}.kicad_pro`)).catch(() => {});

const server = spawn(
  process.execPath,
  [opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port),
    "--journal", join(out, "journal"), "--doc", `demo=${join(docDir, `${stem}.kicad_pcb`)}`],
  { stdio: ["ignore", "pipe", "pipe"] },
);
const serverLog = [];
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

const result = { board: stem, steps: [] };
const browser = await chromium.launch({ headless: true });
result.browser = `chromium ${browser.version()}`;

async function openClient(name, viewport = { width: 1400, height: 900 }, extra = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, ...extra });
  const page = await context.newPage();
  const logs = [];
  page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  await page.goto(`${base}/?doc=demo&name=${name}`);
  await page.waitForFunction(() => window.kicadweb?.collab, null, { timeout: 120000 });
  return { name, page, context, logs };
}

const A = await openClient("Alice");
const B = await openClient("Bob");
const ev = (c, fn, arg) => c.page.evaluate(fn, arg);

/** Wait until the server has accepted @a n groups in all (an edit started by a click or a key). */
async function groupsReach(n, timeout = 30000) {
  const t = Date.now();
  while ((await journal()).length < n) {
    if (Date.now() - t > timeout) throw new Error(`the server has ${(await journal()).length} groups, not ${n}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function converged(label) {
  const s0 = await ev(A, () => window.kicadweb.collab.serverHash());
  for (const c of [A, B]) {
    await c.page.waitForFunction((s) => window.kicadweb.collab.session.serverSeq >= s, s0.seq, { timeout: 30000 });
    await ev(c, () => window.kicadweb.collab.session.settled());
  }
  const a = await ev(A, () => window.kicadweb.collab.boardHash());
  const b = await ev(B, () => window.kicadweb.collab.boardHash());
  const s = await ev(A, () => window.kicadweb.collab.serverHash());
  const ok = a === b && b === s.hash;
  if (!ok) {
    // What differs, for the report
    const tag = label.replace(/\W+/g, "-");
    for (const c of [A, B]) await writeFile(join(out, `diverged-${tag}-${c.name}.kicad_pcb`), await ev(c, () => window.kicadweb.collab.boardText()));
    const server = await ev(A, async () => new TextDecoder().decode((await window.kicadweb.collab.session.serverSave()).data));
    await writeFile(join(out, `diverged-${tag}-server.kicad_pcb`), server);
  }
  return { label, converged: ok, seq: s.seq, hash: s.hash.slice(0, 16), alice: a.slice(0, 16), bob: b.slice(0, 16) };
}
const step = (s) => {
  const ok = s.ok !== false && s.converged !== false;
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${s.note ? ` (${s.note})` : ""}${ok ? "" : " " + JSON.stringify(s).slice(0, 900)}`);
};
const journal = async () =>
  (await readFile(join(out, "journal", "demo.jsonl"), "utf8").catch(() => "")).trim().split("\n").filter(Boolean)
    .map((l) => JSON.parse(l)).filter((e) => e.seq);
const boxes = (c, kiids) => ev(c, (k) => window.kicadweb.collab.placementBoxes(k), kiids);
const shot = (c, name) => c.page.screenshot({ path: join(out, `${name}-${c.name}.png`) });
const centre = (b) => ({ x: Math.round((b.box[0] + b.box[2]) / 2), y: Math.round((b.box[1] + b.box[3]) / 2) });

/** A world point inside a footprint's box where a click considers that footprint (dense boards). */
async function pointOn(c, b) {
  for (let i = 1; i < 12; i++) {
    for (let j = 1; j < 12; j++) {
      const p = { x: Math.round(b.box[0] + ((b.box[2] - b.box[0]) * i) / 12), y: Math.round(b.box[1] + ((b.box[3] - b.box[1]) * j) / 12) };
      const cands = await ev(c, ([x, y]) => window.kicadweb.collab.candidates(x, y), [p.x, p.y]);
      if (cands.length && cands.every((k) => k.top === b.kiid)) return p;
    }
  }
  return null;
}

/** Unlocked footprints at 0° whose boxes don't overlap (byte-for-byte undo checks need 0°, see exchange.mjs). */
async function pickFootprints(n) {
  const fps = await ev(A, () => window.kicadweb.collab.list("FOOTPRINT"));
  const bx = await boxes(A, fps.filter((f) => !f.locked).map((f) => f.kiid));
  const chosen = [];
  for (const b of bx) {
    if (!b || b.locked || Math.abs(b.angle) > 1e-9) continue;
    const view = await ev(A, ([x, y]) => window.kicadweb.collab.toClient(x, y), centre(b) && [centre(b).x, centre(b).y]);
    if (!view || view.x < 300 || view.y < 80 || view.x > 1300 || view.y > 820) continue;
    if (chosen.some((c) => !(b.box[2] < c.box[0] || b.box[0] > c.box[2] || b.box[3] < c.box[1] || b.box[1] > c.box[3]))) continue;
    // A point where a click finds only this footprint (no track over it), for the right-click
    b.click = await pointOn(A, b);
    if (!b.click) continue;
    chosen.push(b);
    if (chosen.length === n) break;
  }
  return chosen;
}

try {
  const start = await converged("start");
  step({ name: "start", ...start });
  const S = await pickFootprints(4);
  if (S.length < 4) throw new Error(`only ${S.length} separate unlocked footprints at 0° in view`);
  const K = S.map((s) => s.kiid);

  // P1: Align to Top from the context menu's submenu; the right-clicked item is the target
  {
    const groups0 = (await journal()).length;
    await ev(A, (k) => window.kicadweb.collab.select(k), K);
    const target = S[2];
    const w = target.click;
    const p =await ev(A, ([x, y]) => window.kicadweb.collab.toClient(x, y), [w.x, w.y]);
    await A.page.mouse.move(p.x, p.y);
    await A.page.mouse.click(p.x, p.y, { button: "right" });
    await A.page.waitForSelector('[role="menu"] [data-id="align-menu"]', { timeout: 10000 }).catch(async (e) => {
      await shot(A, "p1-no-align");
      const why = await ev(A, async ([x, y]) => ({
        header: document.querySelector(".popup-menu-header")?.textContent,
        selection: window.kicadweb.collab.tool.selection.length,
        candidates: (await window.kicadweb.collab.candidates(x, y)).map((c) => [c.class, c.top]),
      }), [w.x, w.y]);
      throw new Error(`P1: no Align/Distribute entry: ${JSON.stringify(why)}, target ${target.kiid} ${e}`);
    });
    const selectionKept = await ev(A, () => window.kicadweb.collab.tool.selection.length);
    await A.page.hover('[role="menu"] [data-id="align-menu"]');
    await A.page.waitForSelector('[role="menu"] [data-id="align-top"]', { timeout: 5000 });
    const labels = await ev(A, () => window.kicadweb.collab.contextMenu.menu.submenuLabels);
    // The entry that opened the submenu has the focus and shows as open
    const opener = await A.page.evaluate(() => ({
      focus: document.activeElement?.dataset?.id,
      expanded: document.querySelector('[data-id="align-menu"]')?.getAttribute("aria-expanded"),
      hover: [...document.querySelectorAll('[role="menuitem"]')].filter((b) => b.matches(":hover")).map((b) => b.dataset.id),
    }));
    await shot(A, "p1-submenu");
    await A.page.click('[role="menu"] [data-id="align-top"]');
    await groupsReach(groups0 + 1);
    const c = await converged("P1");
    const after = await boxes(B, K);
    const groups = (await journal()).slice(groups0);
    // The three that move are in the group, the target is not (the commit may add KiCad's own side
    // effects: items whose net the move changed, as BOARD_COMMIT::Push logs them)
    const inGroup = new Set((groups[0]?.ops ?? []).map((o) => o.kiid));
    step({
      name: "P1 Align to Top from the right-click Align/Distribute submenu: the item under the cursor is the target",
      ok: selectionKept === 4 && after.every((b) => b.box[1] === target.box[1]) && groups.length === 1 &&
        K.filter((k) => k !== target.kiid).every((k) => inGroup.has(k)) && !inGroup.has(target.kiid) &&
        opener.focus === "align-menu" && opener.expanded === "true",
      labels, opener, tops: after.map((b) => b.box[1]), want: target.box[1], groups: groups.length, ops: groups[0]?.ops.length, ...c,
      note: `one group of ${groups[0]?.ops.length} ops (3 footprints${groups[0]?.ops.length > 3 ? " and KiCad's side effects" : ""}), seq ${start.seq} -> ${c.seq}`,
    });
    await A.page.keyboard.press("Control+z");
    await groupsReach(groups0 + 2);
    const u = await converged("P1 undo");
    step({ name: "P1 one undo restores the board", ok: u.hash === start.hash, ...u, start: start.hash });
  }

  // P2: Distribute Horizontally with Even Gaps from the toolbar's Arrange menu, keyboard only
  {
    const groups0 = (await journal()).length;
    await ev(A, (k) => window.kicadweb.collab.select(k), K);
    await A.page.focus("#arrange-btn");
    await A.page.keyboard.press("Enter");
    await A.page.waitForSelector('[role="menu"][aria-label="Arrange"]', { timeout: 5000 });
    await A.page.keyboard.press("ArrowRight");
    await A.page.waitForSelector('[role="menu"][aria-label="Align/Distribute"]', { timeout: 5000 });
    for (let i = 0; i < 7; i++) await A.page.keyboard.press("ArrowDown");
    const focused = await A.page.evaluate(() => document.activeElement?.dataset?.id);
    await A.page.keyboard.press("Enter");
    await groupsReach(groups0 + 1);
    const c = await converged("P2");
    const after = (await boxes(B, K)).sort((a, b) => a.box[0] - b.box[0]);
    const gaps = after.slice(1).map((b, i) => b.box[0] - after[i].box[2]);
    const groups = (await journal()).slice(groups0);
    const focusBack = await A.page.evaluate(() => document.activeElement?.id);
    step({
      name: "P2 Distribute Horizontally with Even Gaps from the Arrange menu by keyboard",
      ok: focused === "distribute-horizontalGaps" && Math.max(...gaps) - Math.min(...gaps) <= 1 && groups.length === 1 && focusBack === "arrange-btn",
      focused, gaps, groups: groups.length, ops: groups[0]?.ops.length, focusBack, ...c,
    });
    await ev(A, () => window.kicadweb.collab.session.undo());
    await groupsReach(groups0 + 2);
    const u = await converged("P2 undo");
    step({ name: "P2 one undo restores the board", ok: u.hash === start.hash, ...u, start: start.hash });
  }

  // P3: phone width, touch: the Arrange menu's submenu opens in place (a "back" entry on top),
  // stays on screen, and its entries work by tapping
  {
    const P = await openClient("Phone", { width: 390, height: 780 }, { hasTouch: true, isMobile: true });
    const groups0 = (await journal()).length;
    await ev(P, (k) => window.kicadweb.collab.select(k), K.slice(0, 3));
    await P.page.tap("#arrange-btn");
    await P.page.waitForSelector('[role="menu"][aria-label="Arrange"]', { timeout: 5000 });
    await P.page.tap('[role="menu"] [data-id="align-menu"]');
    await P.page.waitForSelector('[role="menu"][aria-label="Align/Distribute"]', { timeout: 5000 });
    const geo = await P.page.evaluate(() => ({
      menus: [...document.querySelectorAll('[role="menu"]')].map((m) => m.getBoundingClientRect().toJSON()),
      back: !!document.querySelector('[role="menu"][aria-label="Align/Distribute"] [data-id="back"]'),
      scrollW: document.documentElement.scrollWidth,
      w: window.innerWidth,
    }));
    await shot(P, "p3-phone-submenu");
    await P.page.tap('[role="menu"][aria-label="Align/Distribute"] [data-id="back"]');
    const backClosed = await P.page.evaluate(() => !document.querySelector('[role="menu"][aria-label="Align/Distribute"]'));
    await P.page.tap('[role="menu"] [data-id="align-menu"]');
    await P.page.tap('[role="menu"][aria-label="Align/Distribute"] [data-id="align-left"]');
    await groupsReach(groups0 + 1);
    const c = await converged("P3");
    const after = await boxes(B, K.slice(0, 3));
    const groups = (await journal()).slice(groups0);
    const inside = geo.menus.every((m) => m.left >= 0 && m.right <= geo.w && m.top >= 0);
    step({
      name: "P3 phone width, touch: Arrange > Align/Distribute opens in place, on screen; Align to Left by taps",
      ok: geo.menus.length === 2 && geo.back && inside && geo.scrollW <= geo.w && backClosed &&
        after.every((b) => b.box[0] === after[0].box[0]) && groups.length === 1,
      ...geo, backClosed, lefts: after.map((b) => b.box[0]), groups: groups.length, ...c,
    });
    await ev(P, () => window.kicadweb.collab.session.undo());
    await groupsReach(groups0 + 2);
    const u = await converged("P3 undo");
    step({ name: "P3 undo from the phone restores the board", ok: u.hash === start.hash, ...u, start: start.hash });
    await P.context.close();
  }

  const res = await fetch(`${base}/api/boards/demo/download?format=kicad10`);
  if (res.ok) await writeFile(join(out, "download.kicad_pcb"), Buffer.from(await res.arrayBuffer()));
  step({ name: "download for KiCad 10.0", ok: res.ok, status: res.status });
} catch (e) {
  step({ name: "exception", ok: false, error: String(e?.stack ?? e) });
}

result.ok = result.steps.every((s) => s.ok);
await writeFile(join(out, "results.json"), JSON.stringify(result, null, 1));
for (const c of [A, B]) await writeFile(join(out, `console-${c.name}.txt`), c.logs.join("\n"));
await writeFile(join(out, "server.log"), serverLog.join(""));
await browser.close();
server.kill();
console.error(result.ok ? "placement test: all steps passed" : "placement test: FAILED");
process.exit(result.ok ? 0 : 1);
