// SPDX-License-Identifier: AGPL-3.0-or-later
// M11 f4 end to end: pcbnew's Measure tool (app/src/collab/measure.ts) on KiCad's code in the core
// (core-harness/src/pcb_measure.h), two pages on one board.
//
//   M1  Ctrl+Shift+M, a click and a second click 3 mm x 4 mm away: the ruler drawn, its figures (r 5 mm) in the status
//   M2  a left drag measures from the press to the release (6 mm x 8 mm: r 10 mm)
//   M3  Ctrl+C copies the figures while measuring
//   M4  Esc while measuring clears the ruler; Esc again ends the tool (back to Select), as pcbnew's
//   M5  the ⋯ menu's Measure Tool starts it; nothing is an op and Bob sees no ruler
//
//   node measure.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                    --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { drawnOver, stageShot } from "./stage-pixels.mjs";
import { TEST_ORG, signedIn, withTestAccount } from "../../server/test/test-org.ts";

const MM = 1e6;
const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const demos = opt("demos");
const renderer = opt("renderer", "cairo");
const port = Number(opt("port", "8805"));
const serverPath = opt("server");
const BOARD = "complex_hierarchy";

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
  const ctx = await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch, acceptDownloads: true }, name));
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  await page.goto(`${base}${path}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.measure, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  live.add(page);
  page.on("close", () => live.delete(page));
  return { ctx, page, name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const seqOf = (p) => ev(p, () => window.sharedcopper.collab.session.serverSeq);
const state = (p) => ev(p, () => window.sharedcopper.collab.measure.state);
const menu = async (p, label) => {
  await p.page.locator("#doc-menu-btn").click();
  await p.page.getByRole("menuitem", { name: label, exact: true }).click();
};
/** The CSS point (page coordinates) of world point @a w on the canvas. */
const at = (p, w) =>
  ev(p, (q) => {
    const v = window.sharedcopper.collab.view;
    const c = v.worldToCss(q.x, q.y);
    const r = v.canvas.getBoundingClientRect();
    return { x: r.left + c.x, y: r.top + c.y };
  }, w);
/**
 * A world point on whole millimetres 30 mm up and left of the fitted view's top left corner: well off the board, so
 * nothing in pcbnew's snap distance (screen pixels: tens of µm once zoomed in, millimetres at fit).
 */
const corner = (p) =>
  ev(p, (mm) => {
    const v = window.sharedcopper.collab.view;
    const w = v.worldAt(0, 0);
    return { x: Math.round(w.x / mm) * mm - 30 * mm, y: Math.round(w.y / mm) * mm - 30 * mm };
  }, MM);
/** Center @a p's view on @a w, @a mmAcross wide. */
async function zoomTo(p, w, mmAcross) {
  await ev(
    p,
    async ([x, y, a]) => {
      const st = document.getElementById("stage").getBoundingClientRect();
      const nmPerPx = (a * 1e6) / st.width;
      await window.sharedcopper.collab.view.setViewport(x - (st.width / 2) * nmPerPx, y - (st.height / 2) * nmPerPx, nmPerPx);
    },
    [w.x, w.y, mmAcross],
  );
  await p.page.waitForTimeout(300);
}
const waitFor = (p, fn, arg) => p.page.waitForFunction(fn, arg, { timeout: 20000 });
/** Is the toolbar's Select tool the one pressed (Measure presses none)? */
const selecting = (p) => p.page.locator("#tool-select").getAttribute("aria-pressed").then((v) => v === "true");
const statusText = (p) => p.page.locator("#status").innerText().catch(() => "");

try {
  const f = new FormData();
  f.append("pcb", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pcb`))]), `${BOARD}.kicad_pcb`);
  f.append("pro", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
  f.append("title", "Measure");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const board = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(board)}`);
  const alice = await open("Alice", board.url);
  const bob = await open("Bob", board.url);
  const A = alice.page;
  const seq0 = await seqOf(alice);

  // M1 Ctrl+Shift+M, two clicks (both pages looking at the same empty spot, 40 mm across)
  const o = await corner(alice);
  const e1 = { x: o.x + 3 * MM, y: o.y + 4 * MM };
  const mid = { x: o.x + 4 * MM, y: o.y + 4 * MM };
  await zoomTo(alice, mid, 40);
  await zoomTo(bob, mid, 40);
  const bobBefore = await stageShot(bob.page);
  {
    const q = await at(alice, o);
    await A.mouse.move(q.x, q.y);
    const under = await stageShot(A);
    await A.keyboard.press("Control+Shift+M");
    await waitFor(alice, () => window.sharedcopper.collab.measure.active);
    await A.mouse.click(q.x, q.y);
    await waitFor(alice, () => window.sharedcopper.collab.measure.state.originSet);
    const q1 = await at(alice, e1);
    await A.mouse.move(q1.x, q1.y, { steps: 4 });
    await A.mouse.click(q1.x, q1.y);
    await waitFor(alice, () => {
      const s = window.sharedcopper.collab.measure.state;
      return !s.originSet && s.visible;
    });
    await A.waitForTimeout(300);
    const s = await state(alice);
    const shot = await stageShot(A);
    await A.screenshot({ path: join(out, "measure.png") });
    const drawn = await drawnOver(A, under, shot, [{ pts: [o.x, o.y, e1.x, e1.y] }]);
    const status = await statusText(alice);
    step({
      name: "M1 Ctrl+Shift+M, a click and a second click 3 mm x 4 mm away: the ruler drawn, its figures in the status",
      ...checked({
        tool: !(await selecting(alice)),
        origin: s.origin?.[0] === o.x && s.origin?.[1] === o.y,
        end: s.end?.[0] === e1.x && s.end?.[1] === e1.y,
        r: (s.strings ?? []).some((t) => /^r: 5\.0+ mm$/.test(t)),
        x: (s.strings ?? []).some((t) => /^x: 3\.0+ mm$/.test(t)),
        drawn: drawn.drawn >= drawn.sampled * 0.5,
        status: /r: 5\.0+ mm/.test(status),
      }),
      state: s,
      drawn,
      status,
    });
  }

  // M2 a left drag
  {
    const d0 = { x: o.x + 1 * MM, y: o.y };
    const d1 = { x: d0.x + 6 * MM, y: d0.y + 8 * MM };
    const q0 = await at(alice, d0);
    const q1 = await at(alice, d1);
    await A.mouse.move(q0.x, q0.y);
    await A.mouse.down();
    await A.mouse.move((q0.x + q1.x) / 2, (q0.y + q1.y) / 2, { steps: 4 });
    await A.mouse.move(q1.x, q1.y, { steps: 4 });
    await waitFor(alice, () => window.sharedcopper.collab.measure.state.originSet);
    // M3 Ctrl+C while measuring
    await A.keyboard.press("Control+C");
    await A.waitForTimeout(300);
    const clip = await A.evaluate(() => navigator.clipboard.readText()).catch((e) => `error: ${e}`);
    await A.mouse.up();
    await waitFor(alice, () => !window.sharedcopper.collab.measure.state.originSet);
    const s = await state(alice);
    step({
      name: "M2 a left drag measures from the press to the release",
      ...checked({ r: (s.strings ?? []).some((t) => /^r: 10\.0+ mm$/.test(t)), origin: s.origin?.[0] === d0.x && s.origin?.[1] === d0.y }),
      state: s,
    });
    step({ name: "M3 Ctrl+C copies the figures while measuring", ...checked({ copied: /^x: .*\ny: .*\nr: .*/m.test(clip) && clip.includes("r: ") }), clip });
  }

  // M4 Esc while measuring clears, Esc again ends
  {
    const q = await at(alice, o);
    const q1 = await at(alice, e1);
    await A.mouse.click(q.x, q.y);
    await A.mouse.move(q1.x, q1.y, { steps: 3 });
    await waitFor(alice, () => window.sharedcopper.collab.measure.state.visible);
    await A.keyboard.press("Escape");
    await waitFor(alice, () => !window.sharedcopper.collab.measure.state.visible);
    const cleared = await state(alice);
    await A.keyboard.press("Escape");
    await waitFor(alice, () => !window.sharedcopper.collab.measure.active);
    await A.waitForTimeout(200);
    step({
      name: "M4 Esc while measuring clears the ruler; Esc again ends the tool",
      ...checked({ cleared: cleared.active && !cleared.visible, ended: await selecting(alice) }),
      cleared,
    });
  }

  // M5 the ⋯ menu; nothing is an op, Bob sees no ruler
  {
    await menu(alice, "Measure Tool");
    await waitFor(alice, () => window.sharedcopper.collab.measure.active);
    const q = await at(alice, o);
    const q1 = await at(alice, e1);
    await A.mouse.click(q.x, q.y);
    await A.mouse.move(q1.x, q1.y, { steps: 3 });
    await A.mouse.click(q1.x, q1.y);
    await waitFor(alice, () => window.sharedcopper.collab.measure.state.visible);
    // (Bob's page shows Alice's pointer: it moves off the ruler's path, the finished ruler staying)
    const away = await at(alice, { x: e1.x + 12 * MM, y: e1.y + 6 * MM });
    await A.mouse.move(away.x, away.y, { steps: 3 });
    await bob.page.waitForTimeout(800);
    const bobAfter = await stageShot(bob.page);
    await writeFile(join(out, "bob-after.png"), Buffer.from(bobAfter, "base64"));
    const bobRuler = await drawnOver(bob.page, bobBefore, bobAfter, [{ pts: [o.x, o.y, e1.x, e1.y] }]);
    const seq1 = await seqOf(alice);
    const bobMeasure = await state(bob);
    step({
      name: "M5 the ⋯ menu's Measure Tool starts it; nothing is an op and Bob sees no ruler",
      ...checked({ started: true, noOps: seq1 === seq0, bobNoRuler: bobRuler.sampled > 0 && bobRuler.drawn <= bobRuler.sampled * 0.1, bobIdle: !bobMeasure.active }),
      seq0,
      seq1,
      bobRuler,
    });
    // (a finished measurement: one Esc ends the tool, as pcbnew's)
    await A.keyboard.press("Escape");
    await waitFor(alice, () => !window.sharedcopper.collab.measure.active);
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
