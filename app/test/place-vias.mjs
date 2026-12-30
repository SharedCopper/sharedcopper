// SPDX-License-Identifier: AGPL-3.0-or-later
// M11 a3 end to end: pcbnew's Place Vias on the board (app/src/collab/drawing.ts's "via" tool; DrawVia() in the core,
// core-harness/src/pcb_drawing.h), with the document server (data dir) and headless Chromium pages (Alice, Bob) on
// KiCad's video board alone (where both its GND and +5V planes have copper, a via in free space asks which net). The mouse
// and keys are the page's own (Playwright's mouse on the canvas). Points are mm from the board outline's top left.
//   V1 the Draw menu lists Place Vias with its key; chosen, the hint card says what a click does and the via's size
//   V2 a click on a track (44, 67.6): one group, a via on the track's net and the track split in two, in Bob's save
//   V3 a click in free space (232, 64) opens "Select Net:" with GND and +5V; +5V chosen: one group, a +5V via for Bob
//   V4 the menu's Esc (234, 64): no via; Esc again ends the tool (the hint card goes)
//   V5 Ctrl+Shift+X with the pointer at (46, 64): the via starts there; a click, then the menu's 1: a via on the first
//      net listed, for Bob; Alice's undo removes it
//
//   node place-vias.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                       --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { editsSince } from "./edits-since.mjs";
import { TEST_ORG, signedIn, withTestAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const demos = opt("demos");
const renderer = opt("renderer", "cairo");
const port = Number(opt("port", "8799"));
const serverPath = opt("server");
const BOARD = "video";
// The board outline's top left (video.kicad_pcb's Edge.Cuts), nm
const ORIGIN = { x: 53.594e6, y: 56.515e6 };

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")]),
  { stdio: ["ignore", "pipe", "pipe"] },
);
const serverLog = [];
server.stdout.on("data", (d) => serverLog.push(String(d)));
server.stderr.on("data", (d) => serverLog.push(String(d)));
await new Promise((resolve, reject) => {
  const t = setInterval(() => {
    if (serverLog.join("").includes("listening on")) {
      clearInterval(t);
      resolve();
    }
  }, 50);
  server.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.join("")}`)));
  setTimeout(() => reject(new Error(`server did not start: ${serverLog.join("")}`)), 60000);
});
const base = `http://127.0.0.1:${port}`;

const result = { renderer, steps: [] };
const browser = await chromium.launch({ headless: true, args: renderer === "webgpu" ? WEBGPU_FLAGS : [] });
const step = (s) => {
  const ok = s.ok === true;
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${ok ? "" : " " + JSON.stringify(s).slice(0, 2000)}`);
};
const checked = (checks) => ({ ok: Object.values(checks).every((v) => v === true), failedChecks: Object.keys(checks).filter((k) => checks[k] !== true) });
const logs = [];
const live = new Set();

async function open(name, path, viewport = { width: 1400, height: 900 }, touch = false) {
  const ctx = await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  await page.goto(`${base}${path}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.drawing, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  live.add(page);
  page.on("close", () => live.delete(page));
  return { ctx, page, name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const seqOf = (p) => ev(p, () => window.sharedcopper.collab.session.serverSeq);
async function settled(pages) {
  await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.session.settled(20000))));
  const t = Date.now();
  while (Date.now() - t < 20000) {
    const seqs = await Promise.all(pages.map(seqOf));
    if (seqs.every((s) => s === seqs[0])) return;
    await new Promise((r) => setTimeout(r, 200));
  }
}
const nextSeq = (p, s0) => p.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 30000 });
/** The page's drawing tool has handled everything sent so far. */
const idle = (p) => ev(p, () => window.sharedcopper.collab.drawing.idle());
/** A board point, mm from the outline's top left, in nm. */
const bp = (x, y) => ({ x: ORIGIN.x + x * 1e6, y: ORIGIN.y + y * 1e6 });
/** The board's vias ({x, y} nm, net name) and track count, as @a p's core saves it. */
const board = async (p) => {
  const text = await ev(p, () => window.sharedcopper.collab.boardText());
  const nets = new Map([...text.matchAll(/\n\t\(net (\d+) "((?:[^"\\]|\\.)*)"\)/g)].map((m) => [m[1], m[2]]));
  const vias = [...text.matchAll(/\(via\b[\s\S]*?\(at ([-\d.]+) ([-\d.]+)\)[\s\S]*?\(net (\d+|"[^"]*")\)/g)].map((m) => ({
    x: Math.round(Number(m[1]) * 1e6),
    y: Math.round(Number(m[2]) * 1e6),
    net: m[3].startsWith('"') ? m[3].slice(1, -1) : (nets.get(m[3]) ?? m[3]),
  }));
  return { vias, segments: (text.match(/\(segment\b/g) ?? []).length };
};
const near = (v, w, tol = 0.6e6) => Math.hypot(v.x - w.x, v.y - w.y) < tol;
/** Center @a p's view on @a w, @a mmAcross wide. */
async function zoomTo(p, w, mmAcross = 30) {
  await ev(
    p,
    async ([x, y, a]) => {
      const st = document.getElementById("stage").getBoundingClientRect();
      const nmPerPx = (a * 1e6) / st.width;
      await window.sharedcopper.collab.view.setViewport(x - (st.width / 2) * nmPerPx, y - (st.height / 2) * nmPerPx, nmPerPx);
    },
    [w.x, w.y, mmAcross],
  );
  await p.page.waitForTimeout(200);
}
/** The CSS point (page coordinates) of world point @a w on the canvas. */
const at = (p, w) =>
  ev(p, (q) => {
    const v = window.sharedcopper.collab.view;
    const c = v.worldToCss(q.x, q.y);
    const r = v.canvas.getBoundingClientRect();
    return { x: r.left + c.x, y: r.top + c.y };
  }, w);
async function clickAt(p, w) {
  const q = await at(p, w);
  await p.page.mouse.move(q.x, q.y, { steps: 3 });
  await p.page.mouse.click(q.x, q.y);
}
/** Choose @a label (its start) in the open menu. */
async function chooseMenu(p, label) {
  await p.page.locator(`.popup-menu [role="menuitem"][data-label^="${label}"]`).first().click();
}
/** Waits for the page's "Select Net:" menu; its nets. */
const netMenu = (p) =>
  p.page.waitForFunction(() => window.sharedcopper.collab.drawing.netChoices, null, { timeout: 30000 }).then((h) => h.jsonValue());

try {
  const f = new FormData();
  f.append("pcb", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pcb`))]), `${BOARD}.kicad_pcb`);
  f.append("pro", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
  f.append("title", "Place Vias");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const doc = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(doc)}`);
  const alice = await open("Alice", doc.url);
  const bob = await open("Bob", doc.url);
  const before = await board(bob);

  // V1
  {
    await alice.page.locator("#tool-draw").click();
    const labels = await ev(alice, () => window.sharedcopper.collab.drawMenu.labels);
    await chooseMenu(alice, "Place Vias");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "via", null, { timeout: 30000 });
    await zoomTo(alice, bp(44, 67.6));
    const q = await at(alice, bp(44, 64));
    await alice.page.mouse.move(q.x, q.y, { steps: 3 });
    await idle(alice);
    const hint = await alice.page.locator(".board-draw-hint .draw-hint-text").textContent();
    const status = await alice.page.locator(".board-draw-hint .draw-hint-status").textContent();
    const preview = await ev(alice, () => window.sharedcopper.collab.drawing.state.preview?.via ?? null);
    await alice.page.screenshot({ path: join(out, "place-vias.png") });
    step({
      name: "V1 the Draw menu lists Place Vias (Ctrl+Shift+X); the hint card says what a click does and the via's size",
      ...checked({
        listed: labels.some((l) => l.startsWith("Place Vias")),
        hint: /^Place Vias: Click to place a via/.test(hint ?? ""),
        status: /^Via [\d.]+ mm, drill [\d.]+ mm$/.test(status ?? ""),
        preview: !!preview && preview.size > preview.drill && preview.drill > 0,
      }),
      labels,
      hint,
      status,
    });
  }

  // V2
  {
    const s0 = await seqOf(alice);
    await clickAt(alice, bp(44, 67.6));
    await nextSeq(alice, s0);
    await idle(alice);
    await settled([alice, bob]);
    const after = await board(bob);
    const added = after.vias.filter((v) => !before.vias.some((w) => w.x === v.x && w.y === v.y));
    step({
      name: "V2 a click on a track: one group, a via on the track's net and the track split in two, in Bob's save",
      ...checked({
        one: (await editsSince(bob, s0)) === 1,
        via: added.length === 1 && near(added[0], bp(44, 67.564)),
        split: after.segments === before.segments + 1,
        net: added.length === 1 && added[0].net !== "GND" && added[0].net !== "+5V",
      }),
      added,
    });
  }

  // V3
  {
    await zoomTo(alice, bp(233, 64));
    const s0 = await seqOf(alice);
    await clickAt(alice, bp(232, 64));
    const choices = await netMenu(alice);
    const labels = await ev(alice, () => window.sharedcopper.collab.drawing.menu.labels);
    await alice.page.screenshot({ path: join(out, "select-net.png") });
    await chooseMenu(alice, "+5V");
    await nextSeq(alice, s0);
    await idle(alice);
    await settled([alice, bob]);
    const after = await board(bob);
    const placed = after.vias.find((v) => near(v, bp(232, 64)));
    step({
      name: 'V3 a click in free space opens "Select Net:" with GND and +5V; +5V chosen: one group, a +5V via for Bob',
      ...checked({
        choices: choices.map((c) => c.name).sort().join() === "+5V,GND",
        labels: labels.length === 2,
        one: (await editsSince(bob, s0)) === 1,
        placed: placed?.net === "+5V",
      }),
      choices,
      placed,
    });
  }

  // V4
  {
    const s0 = await seqOf(alice);
    await clickAt(alice, bp(234, 64));
    await netMenu(alice);
    await alice.page.keyboard.press("Escape");
    await alice.page.waitForFunction(() => !window.sharedcopper.collab.drawing.netChoices, null, { timeout: 30000 });
    await idle(alice);
    const still = await ev(alice, () => window.sharedcopper.collab.drawing.state.tool);
    await alice.page.keyboard.press("Escape");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "", null, { timeout: 30000 });
    await alice.page.waitForTimeout(300);
    await settled([alice, bob]);
    const after = await board(bob);
    step({
      name: "V4 the menu's Esc places no via; Esc again ends the tool",
      ...checked({
        none: !after.vias.some((v) => near(v, bp(234, 64))),
        noGroup: (await seqOf(bob)) === s0,
        still: still === "via",
        hintGone: await alice.page.locator(".board-draw-hint").isHidden(),
      }),
    });
  }

  // V5
  {
    await zoomTo(alice, bp(46, 64));
    const q = await at(alice, bp(46, 64));
    await alice.page.mouse.move(q.x, q.y, { steps: 3 });
    await alice.page.keyboard.press("Control+Shift+X");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "via", null, { timeout: 30000 });
    await idle(alice);
    const startedAt = await ev(alice, () => window.sharedcopper.collab.drawing.state.preview?.via ?? null);
    const s0 = await seqOf(alice);
    await alice.page.mouse.click(q.x, q.y);
    const choices = await netMenu(alice);
    await alice.page.keyboard.press("1");
    await nextSeq(alice, s0);
    await idle(alice);
    await settled([alice, bob]);
    const placed = (await board(bob)).vias.find((v) => near(v, bp(46, 64)));
    await alice.page.keyboard.press("Escape");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "", null, { timeout: 30000 });
    const s1 = await seqOf(alice);
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await nextSeq(alice, s1);
    await settled([alice, bob]);
    const undone = !(await board(bob)).vias.some((v) => near(v, bp(46, 64)));
    step({
      name: "V5 Ctrl+Shift+X at the pointer starts the via there; a click and the menu's 1: a via on the first net listed, for Bob; undo removes it",
      ...checked({
        started: !!startedAt && near(startedAt, bp(46, 64), 0.2e6),
        placed: !!placed && placed.net === choices[0]?.name,
        undone,
      }),
      startedAt,
      choices,
      placed,
    });
  }
} catch (e) {
  step({ name: "exception", ok: false, error: String(e?.stack || e) });
  let i = 0;
  for (const p of live) await p.screenshot({ path: join(out, `exception-${i++}.png`) }).catch(() => {});
}

result.logs = logs.slice(0, 200);
result.serverLog = serverLog.join("").split("\n").slice(-80);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
await browser.close();
server.kill("SIGTERM");
const failed = result.steps.filter((s) => !s.ok);
console.error(`${result.steps.length - failed.length}/${result.steps.length} steps passed (${renderer})`);
process.exit(failed.length ? 1 : 0);
