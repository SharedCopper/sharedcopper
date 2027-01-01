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
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { createRequire } from "node:module";
import { journalEntries } from "./journal.mjs";
import { passed } from "./step-passed.mjs";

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
  // (a refill that takes long is left to the server, as a change of its own: these steps count the changes)
  await page.addInitScript(() => localStorage.setItem("sharedcopper.autoRefillZones", "0"));
  const logs = [];
  page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  await page.goto(`${base}/?doc=demo&name=${name}`);
  await page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 120000 });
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
  const s0 = await ev(A, () => window.sharedcopper.collab.serverHash());
  for (const c of [A, B]) {
    await c.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq >= s, s0.seq, { timeout: 30000 });
    await ev(c, () => window.sharedcopper.collab.session.settled());
  }
  const a = await ev(A, () => window.sharedcopper.collab.boardHash());
  const b = await ev(B, () => window.sharedcopper.collab.boardHash());
  const s = await ev(A, () => window.sharedcopper.collab.serverHash());
  const ok = a === b && b === s.hash;
  if (!ok) {
    // What differs, for the report
    const tag = label.replace(/\W+/g, "-");
    for (const c of [A, B]) await writeFile(join(out, `diverged-${tag}-${c.name}.kicad_pcb`), await ev(c, () => window.sharedcopper.collab.boardText()));
    const server = await ev(A, async () => new TextDecoder().decode((await window.sharedcopper.collab.session.serverSave()).data));
    await writeFile(join(out, `diverged-${tag}-server.kicad_pcb`), server);
  }
  return { label, converged: ok, seq: s.seq, hash: s.hash.slice(0, 16), alice: a.slice(0, 16), bob: b.slice(0, 16) };
}
const step = (s) => {
  const ok = passed(s);
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${s.note ? ` (${s.note})` : ""}${ok ? "" : " " + JSON.stringify(s).slice(0, 900)}`);
};
const journal = async () => (await journalEntries(join(out, "journal", "demo.jsonl"))).filter((e) => e.seq);
const boxes = (c, kiids) => ev(c, (k) => window.sharedcopper.collab.placementBoxes(k), kiids);
const shot = (c, name) => c.page.screenshot({ path: join(out, `${name}-${c.name}.png`) });
const centre = (b) => ({ x: Math.round((b.box[0] + b.box[2]) / 2), y: Math.round((b.box[1] + b.box[3]) / 2) });

/** A world point inside a footprint's box where a click considers that footprint (dense boards). */
async function pointOn(c, b) {
  for (let i = 1; i < 12; i++) {
    for (let j = 1; j < 12; j++) {
      const p = { x: Math.round(b.box[0] + ((b.box[2] - b.box[0]) * i) / 12), y: Math.round(b.box[1] + ((b.box[3] - b.box[1]) * j) / 12) };
      const cands = await ev(c, ([x, y]) => window.sharedcopper.collab.candidates(x, y), [p.x, p.y]);
      if (cands.length && cands.every((k) => k.top === b.kiid)) return p;
    }
  }
  return null;
}

/** Unlocked footprints at 0° whose boxes don't overlap (byte-for-byte undo checks need 0°, see exchange.mjs). */
async function pickFootprints(n) {
  const fps = await ev(A, () => window.sharedcopper.collab.list("FOOTPRINT"));
  const bx = await boxes(A, fps.filter((f) => !f.locked).map((f) => f.kiid));
  const chosen = [];
  for (const b of bx) {
    if (!b || b.locked || Math.abs(b.angle) > 1e-9) continue;
    const view = await ev(A, ([x, y]) => window.sharedcopper.collab.toClient(x, y), centre(b) && [centre(b).x, centre(b).y]);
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
    await ev(A, (k) => window.sharedcopper.collab.select(k), K);
    const target = S[2];
    const w = target.click;
    const p =await ev(A, ([x, y]) => window.sharedcopper.collab.toClient(x, y), [w.x, w.y]);
    await A.page.mouse.move(p.x, p.y);
    await A.page.mouse.click(p.x, p.y, { button: "right" });
    await A.page.waitForSelector('[role="menu"] [data-id="align-menu"]', { timeout: 10000 }).catch(async (e) => {
      await shot(A, "p1-no-align");
      const why = await ev(A, async ([x, y]) => ({
        header: document.querySelector(".popup-menu-header")?.textContent,
        selection: window.sharedcopper.collab.tool.selection.length,
        candidates: (await window.sharedcopper.collab.candidates(x, y)).map((c) => [c.class, c.top]),
      }), [w.x, w.y]);
      throw new Error(`P1: no Align/Distribute entry: ${JSON.stringify(why)}, target ${target.kiid} ${e}`);
    });
    const selectionKept = await ev(A, () => window.sharedcopper.collab.tool.selection.length);
    await A.page.hover('[role="menu"] [data-id="align-menu"]');
    await A.page.waitForSelector('[role="menu"] [data-id="align-top"]', { timeout: 5000 });
    const labels = await ev(A, () => window.sharedcopper.collab.contextMenu.menu.submenuLabels);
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
    await ev(A, (k) => window.sharedcopper.collab.select(k), K);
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
    await ev(A, () => window.sharedcopper.collab.session.undo());
    await groupsReach(groups0 + 2);
    const u = await converged("P2 undo");
    step({ name: "P2 one undo restores the board", ok: u.hash === start.hash, ...u, start: start.hash });
  }

  // P3: phone width, touch: the Arrange menu's submenu opens in place (a "back" entry on top),
  // stays on screen, and its entries work by tapping
  {
    const P = await openClient("Phone", { width: 390, height: 780 }, { hasTouch: true, isMobile: true });
    const groups0 = (await journal()).length;
    await ev(P, (k) => window.sharedcopper.collab.select(k), K.slice(0, 3));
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
    await ev(P, () => window.sharedcopper.collab.session.undo());
    await groupsReach(groups0 + 2);
    const u = await converged("P3 undo");
    step({ name: "P3 undo from the phone restores the board", ok: u.hash === start.hash, ...u, start: start.hash });
    await P.context.close();
  }

  // ---- M6 item 2: Move Exactly, Position Relative To, Create Array, polar coordinates

  /** Undo Alice's last group and check everyone is back at the start board. */
  async function undoToStart(name) {
    const g = (await journal()).length;
    await A.page.keyboard.press("Control+z");
    await groupsReach(g + 1);
    const u = await converged(`${name} undo`);
    step({ name: `${name}: one undo restores the board`, ok: u.hash === start.hash, ...u, start: start.hash });
  }
  const dlg = (id) => A.page.locator(`#${id}`);

  // P4: Move Exactly by keyboard (Shift+M), Cartesian
  {
    const groups0 = (await journal()).length;
    const two = K.slice(0, 2);
    const before = await boxes(A, two);
    await ev(A, (k) => window.sharedcopper.collab.select(k), two);
    await A.page.locator("#stage .board-canvas").hover();
    await A.page.keyboard.press("Shift+M");
    await dlg("move-exact-dialog").waitFor({ state: "visible", timeout: 5000 });
    await dlg("move-exact-dialog").getByRole("textbox", { name: "Move X", exact: true }).fill("1.27");
    await dlg("move-exact-dialog").getByRole("textbox", { name: "Move Y", exact: true }).fill("-100 mil");
    await dlg("move-exact-dialog").getByRole("textbox", { name: "Move Y", exact: true }).press("Enter");
    await groupsReach(groups0 + 1);
    const c = await converged("P4");
    const after = await boxes(B, two);
    const groups = (await journal()).slice(groups0);
    const moved = after.every((a, i) => a.pos[0] === before[i].pos[0] + 1_270_000 && a.pos[1] === before[i].pos[1] - 2_540_000);
    step({ name: "P4 Move Exactly (Shift+M) by (1.27 mm, -100 mil): one group, both footprints moved exactly", ok: moved && groups.length === 1, groups: groups.length, ...c });
    await undoToStart("P4");
  }

  // P5: Move Exactly from the right-click menu's Position submenu, polar entry, rotation
  {
    const groups0 = (await journal()).length;
    const one = S[2];
    const before = (await boxes(A, [one.kiid]))[0];
    await ev(A, (k) => window.sharedcopper.collab.select(k), [one.kiid]);
    const q = await ev(A, ([x, y]) => window.sharedcopper.collab.toClient(x, y), [one.click.x, one.click.y]);
    await A.page.mouse.click(q.x, q.y, { button: "right" });
    await A.page.locator('[role="menu"] [data-id="position-menu"]').click();
    await A.page.locator('[role="menu"] [data-id="move-exact"]').click();
    const d = dlg("move-exact-dialog");
    await d.waitFor({ state: "visible", timeout: 5000 });
    await d.getByRole("textbox", { name: "Move X", exact: true }).fill("0");
    await d.getByRole("textbox", { name: "Move Y", exact: true }).fill("0");
    await d.getByRole("switch", { name: "Use polar coordinates" }).click();
    await d.getByRole("textbox", { name: "Distance", exact: true }).waitFor({ timeout: 5000 });
    await d.getByRole("textbox", { name: "Distance", exact: true }).fill("5");
    await d.getByRole("textbox", { name: "Angle", exact: true }).fill("30");
    await d.getByRole("textbox", { name: "Rotate", exact: true }).fill("90");
    const anchorText = await d.getByRole("radiogroup", { name: "Rotation anchor" }).locator('[role="radio"]').first().textContent();
    await shot(A, "p5-move-exact-dialog");
    await d.getByRole("button", { name: "Move" }).click();
    await groupsReach(groups0 + 1);
    const c = await converged("P5");
    const after = (await boxes(B, [one.kiid]))[0];
    const want = [before.pos[0] + Math.round(5e6 * Math.cos(Math.PI / 6)), before.pos[1] + Math.round(5e6 * Math.sin(Math.PI / 6))];
    step({
      name: "P5 Move Exactly from Position submenu: 5 mm at 30° (polar), rotated 90° about the item's anchor",
      ok: after.pos[0] === want[0] && after.pos[1] === want[1] && Math.abs((((after.angle - before.angle - 90) % 360) + 360) % 360) < 1e-6 && anchorText === "Item anchor",
      pos: after.pos, want, angle: after.angle, anchorText, ...c,
    });
    // The dialog remembers its entries for the session (polar stays on for the next time)
    await undoToStart("P5");
  }

  // P6: Position Relative To (Shift+P), the reference item picked on the canvas
  {
    const groups0 = (await journal()).length;
    const moving = [K[0]];
    const ref = S[3];
    await ev(A, (k) => window.sharedcopper.collab.select(k), moving);
    await A.page.locator("#stage .board-canvas").hover();
    await A.page.keyboard.press("Shift+P");
    const d = dlg("position-relative-dialog");
    await d.waitFor({ state: "visible", timeout: 5000 });
    await d.getByRole("radio", { name: "Item" }).click();
    await d.getByRole("button", { name: "Select Item…" }).click();
    await d.waitFor({ state: "hidden", timeout: 5000 });
    const q = await ev(A, ([x, y]) => window.sharedcopper.collab.toClient(x, y), [ref.click.x, ref.click.y]);
    await A.page.mouse.click(q.x, q.y);
    await d.waitFor({ state: "visible", timeout: 5000 });
    const refText = await d.locator(".dlg-note").first().textContent();
    if (await d.getByRole("switch", { name: "Use polar coordinates" }).getAttribute("aria-checked") === "true") {
      await d.getByRole("switch", { name: "Use polar coordinates" }).click();
    }
    await d.getByRole("textbox", { name: "Offset X", exact: true }).fill("2");
    await d.getByRole("textbox", { name: "Offset Y", exact: true }).fill("3");
    await d.getByRole("button", { name: "Move" }).click();
    await groupsReach(groups0 + 1);
    const c = await converged("P6");
    const info = await ev(B, ([k, r]) => window.sharedcopper.collab.relativeInfo(k, r), [moving, { kind: "item", kiid: ref.kiid }]);
    step({
      name: "P6 Position Relative To (Shift+P) a picked item, offset (2, 3) mm",
      ok: info.ok && info.offset[0] === 2_000_000 && info.offset[1] === 3_000_000 && /Reference item: /.test(refText) && !/none selected/.test(refText),
      offset: info.offset, refText, ...c,
    });
    await undoToStart("P6");
  }

  // P7: Create Array (Ctrl+T): a 3 x 2 grid, unique references, one group, undo in one step
  {
    const groups0 = (await journal()).length;
    const one = S[1];
    await ev(A, (k) => window.sharedcopper.collab.select(k), [one.kiid]);
    await A.page.locator("#stage .board-canvas").hover();
    await A.page.keyboard.press("Control+t");
    const d = dlg("create-array-dialog");
    await d.waitFor({ state: "visible", timeout: 5000 });
    await d.getByRole("radio", { name: "Grid Array" }).click();
    await d.getByRole("textbox", { name: "Horizontal count", exact: true }).fill("3");
    await d.getByRole("textbox", { name: "Vertical count", exact: true }).fill("2");
    await d.getByRole("textbox", { name: "Horizontal spacing", exact: true }).fill("3");
    await d.getByRole("textbox", { name: "Vertical spacing", exact: true }).fill("4");
    await d.getByRole("textbox", { name: "Horizontal offset", exact: true }).fill("0");
    await d.getByRole("textbox", { name: "Vertical offset", exact: true }).fill("0");
    await d.getByRole("radio", { name: "Source items remain in place" }).click();
    await d.getByRole("radio", { name: "Duplicate selection" }).click();
    await d.getByRole("radio", { name: "Assign unique reference designators" }).click();
    await shot(A, "p7-array-dialog");
    await d.getByRole("button", { name: "Create" }).click();
    await groupsReach(groups0 + 1);
    const c = await converged("P7");
    const groups = (await journal()).slice(groups0);
    const adds = groups[0]?.ops.filter((o) => o.kind === "add").length;
    const fps = await ev(B, () => window.sharedcopper.collab.list("FOOTPRINT"));
    const refs = fps.map((f) => f.ref);
    const selected = await ev(A, () => window.sharedcopper.collab.tool.selection.length);
    step({
      name: "P7 Create Array (Ctrl+T) 3 x 2: five copies in one group, references unique, Bob converges",
      ok: groups.length === 1 && adds === 5 && new Set(refs).size === refs.length && selected === 6,
      adds, selected, footprints: fps.length, ...c,
    });
    await undoToStart("P7");
  }

  // P8: a circular array from the Arrange menu, its centre picked as a point, then stacked copies
  // confirmed inline
  {
    const groups0 = (await journal()).length;
    const one = S[0];
    await ev(A, (k) => window.sharedcopper.collab.select(k), [one.kiid]);
    await A.page.click("#arrange-btn");
    await A.page.locator('[role="menu"] [data-id="create-array"]').click();
    const d = dlg("create-array-dialog");
    await d.waitFor({ state: "visible", timeout: 5000 });
    await d.getByRole("radio", { name: "Circular Array" }).click();
    await d.getByRole("button", { name: "Select Point…" }).click();
    await d.waitFor({ state: "hidden", timeout: 5000 });
    const q = await ev(A, ([x, y]) => window.sharedcopper.collab.toClient(x, y), [one.pos[0] + 5_000_000, one.pos[1]]);
    await A.page.mouse.click(q.x, q.y);
    await d.waitFor({ state: "visible", timeout: 5000 });
    const centre = [await d.getByRole("textbox", { name: "Center pos X", exact: true }).inputValue(), await d.getByRole("textbox", { name: "Center pos Y", exact: true }).inputValue()];
    await d.getByRole("textbox", { name: "Item count", exact: true }).fill("4");
    if ((await d.getByRole("switch", { name: "Full circle" }).getAttribute("aria-checked")) !== "true") await d.getByRole("switch", { name: "Full circle" }).click();
    const angle = await d.getByRole("textbox", { name: "Angle between items", exact: true }).inputValue();
    if ((await d.getByRole("switch", { name: "Rotate items" }).getAttribute("aria-checked")) !== "true") await d.getByRole("switch", { name: "Rotate items" }).click();
    await d.getByRole("button", { name: "Create" }).click();
    await groupsReach(groups0 + 1);
    const c = await converged("P8");
    const groups = (await journal()).slice(groups0);
    step({
      name: "P8 circular array from Arrange menu, centre picked on the canvas, full circle of 4 (90° each)",
      ok: groups.length === 1 && groups[0].ops.filter((o) => o.kind === "add").length === 3 && angle === "90",
      centre, angle, ops: groups[0]?.ops.length, ...c,
    });
    await undoToStart("P8");

    // Stacked copies: the dialog asks inline, "Create anyway" creates them
    const g1 = (await journal()).length;
    await ev(A, (k) => window.sharedcopper.collab.select(k), [one.kiid]);
    await A.page.locator("#stage .board-canvas").hover();
    await A.page.keyboard.press("Control+t");
    await d.waitFor({ state: "visible", timeout: 5000 });
    await d.getByRole("radio", { name: "Grid Array" }).click();
    await d.getByRole("textbox", { name: "Horizontal count", exact: true }).fill("2");
    await d.getByRole("textbox", { name: "Vertical count", exact: true }).fill("1");
    await d.getByRole("textbox", { name: "Horizontal spacing", exact: true }).fill("0");
    await d.getByRole("textbox", { name: "Vertical spacing", exact: true }).fill("0");
    await d.getByRole("button", { name: "Create" }).click();
    await d.locator(".dlg-confirm").waitFor({ state: "visible", timeout: 5000 });
    const question = await d.locator(".dlg-confirm").textContent();
    const noGroupYet = (await journal()).length === g1;
    await d.getByRole("button", { name: "Create anyway" }).click();
    await groupsReach(g1 + 1);
    const c2 = await converged("P8 stacked");
    step({ name: "P8 stacked copies: asked inline, created after 'Create anyway'", ok: noGroupYet && /stacking/.test(question), question, ...c2 });
    await undoToStart("P8 stacked");
  }

  // P9: Space sets the local origin; the status bar shows dx/dy/dist, and r/θ with polar on
  {
    const a = S[0].click, b = S[3].click;
    const pa = await ev(A, ([x, y]) => window.sharedcopper.collab.toClient(x, y), [a.x, a.y]);
    const pb = await ev(A, ([x, y]) => window.sharedcopper.collab.toClient(x, y), [b.x, b.y]);
    await A.page.mouse.move(pa.x, pa.y);
    await A.page.keyboard.press(" ");
    const origin = await ev(A, () => window.sharedcopper.collab.coords.localOrigin);
    await A.page.mouse.move(pb.x, pb.y);
    const cartesian = await A.page.locator("#cursor").textContent();
    await A.page.click("#polar-toggle");
    await A.page.mouse.move(pb.x + 1, pb.y);
    await A.page.mouse.move(pb.x, pb.y);
    const polar = await A.page.locator("#cursor").textContent();
    const pressed = await A.page.locator("#polar-toggle").getAttribute("aria-pressed");
    const last = await ev(A, () => window.sharedcopper.collab.coords.last);
    const dx = last.x - origin.x, dy = last.y - origin.y;
    // (The grid starts at the board's grid origin)
    const from = (await ev(A, () => window.sharedcopper.collab.boardText())).match(/\(grid_origin (\S+) (\S+)\)/)?.slice(1) ?? [0, 0];
    const onGrid = [origin.x, origin.y].every((v, i) => (v - Math.round(from[i] * 1e6)) % 100_000 === 0);
    const r = (Math.hypot(dx, dy) / 1e6).toFixed(4), theta = ((Math.atan2(-dy, dx) * 180) / Math.PI).toFixed(3);
    await shot(A, "p9-polar");
    step({
      name: "P9 Space sets the local origin; dx/dy/dist, and r/θ with polar coordinates on",
      ok: pressed === "true" && /dx .* dy .* dist /.test(cartesian) && polar.includes(`r ${r}`) && polar.includes(`θ ${theta}`) && onGrid,
      origin, from, cartesian, polar, want: { r, theta },
    });
    await A.page.click("#polar-toggle");
  }

  // P10: edits that stay, for the KiCad 10.0.8 round trip: an array of copies and an exact move
  {
    const groups0 = (await journal()).length;
    await ev(A, (k) => window.sharedcopper.collab.select(k), [S[3].kiid]);
    const arr = await ev(A, (k) => window.sharedcopper.collab.session.edit(() =>
      window.sharedcopper.collab.client.request("sharedcopper.edit.v1.CreateArray", {
        kiids: k, type: "grid", arrange: false, reannotate: true,
        grid: { nx: 2, ny: 1, dx: 3_000_000, dy: 0, offsetX: 0, offsetY: 0, stagger: 1, staggerRows: true, centred: false },
      })).then((r) => ({ ok: r.ok, ops: r.ops.length })), [S[3].kiid]);
    const mv = await ev(A, (k) => window.sharedcopper.collab.session.edit(() =>
      window.sharedcopper.collab.client.request("sharedcopper.edit.v1.MoveExact", { kiids: k, dx: 250_000, dy: 0, rotation: 45 }))
      .then((r) => ({ ok: r.ok, ops: r.ops.length })), [S[0].kiid]);
    await groupsReach(groups0 + 2);
    const c = await converged("P10");
    step({ name: "P10 an array and a 45° exact move that stay (for the KiCad 10.0.8 round trip)", ok: arr.ok && mv.ok, arr, mv, ...c });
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
