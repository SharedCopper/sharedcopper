// SPDX-License-Identifier: AGPL-3.0-or-later
// M11 a4 end to end: pcbnew's via stitching on the board (the Draw menu's Draw Via Stitch Area, drawing.ts's
// "viaStitch" tool; the Via Stitching Properties dialog, via-stitch-dialog.ts; KiCad's PCB_VIA_STITCH generator in
// the core, core-harness/src/via_stitch.h), with the document server (data dir) and headless Chromium pages (Alice,
// Bob) on KiCad's kit-dev-coldfire-xilinx_5213 board (GND fills on B.Cu and In1.Cu: a stitch via joins them). The mouse and keys are the page's own. Points are mm from the board outline's top left.
//   S1 the Draw menu lists Draw Via Stitch Area; its outline (136, 12)-(146, 18) closed with the card's Close Outline
//      opens Via Stitching Properties; GND, a 2 mm pitch, the preview drawn: OK is one group, GND vias in the area
//      for Bob, and the tool ends
//   S2 a stitch via's right-click menu: Exclude From Stitching: one group, that via gone for Bob
//   S3 the stitch selected, its right-click menu: Clear Via Stitching Exclusions: one group, the via back
//   S4 E on a stitch via: the dialog shows GND; Staggered grid: one group, the vias move; Alice's undo restores them
//   S5 a second area's dialog: Guard turns the guard net on and the pattern off; Cancel: nothing made, the tool ends
//
//   node via-stitch.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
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
const BOARD = "kit-dev-coldfire-xilinx_5213";
// The board outline's top left (its Edge.Cuts), nm
const ORIGIN = { x: 71.12e6, y: 55.88e6 };
// The stitch area (mm from the outline's top left): inside the GND fills of B.Cu and In1.Cu, no track of its own
const AREA = { x0: 136, y0: 12, x1: 146, y1: 18 };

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
/** @a text without its generators' blocks (a via stitch keeps its via template there: a via at 0, 0 on no net). */
function withoutGenerators(text) {
  let out = "";
  let i = 0;
  for (let at = text.indexOf("(generated", i); at >= 0; at = text.indexOf("(generated", i)) {
    out += text.slice(i, at);
    let depth = 0;
    let j = at;
    for (; j < text.length; j++) {
      if (text[j] === "(") depth++;
      else if (text[j] === ")" && --depth === 0) break;
    }
    // The type stays, for counting the stitches
    out += (text.slice(at, j + 1).match(/\(type "?[\w]+"?\)/) ?? [""])[0];
    i = j + 1;
  }
  return out + text.slice(i);
}
/** The board's vias ({x, y} nm, net name) and its via stitches, as @a p's core saves it. */
const board = async (p) => {
  const text = withoutGenerators(await ev(p, () => window.sharedcopper.collab.boardText()));
  const nets = new Map([...text.matchAll(/\n\t\(net (\d+) "((?:[^"\\]|\\.)*)"\)/g)].map((m) => [m[1], m[2]]));
  const vias = [...text.matchAll(/\(via\b[\s\S]*?\(at ([-\d.]+) ([-\d.]+)\)[\s\S]*?\(net (\d+|"[^"]*")\)/g)].map((m) => ({
    x: Math.round(Number(m[1]) * 1e6),
    y: Math.round(Number(m[2]) * 1e6),
    net: m[3].startsWith('"') ? m[3].slice(1, -1) : (nets.get(m[3]) ?? m[3]),
  }));
  return { vias, stitches: (text.match(/\(type "?via_stitch"?\)/g) ?? []).length };
};
const inArea = (v) => v.x > bp(AREA.x0, 0).x && v.x < bp(AREA.x1, 0).x && v.y > bp(0, AREA.y0).y && v.y < bp(0, AREA.y1).y;
const key = (v) => `${v.x},${v.y}`;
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
async function clickAt(p, w, opts = {}) {
  const q = await at(p, w);
  await p.page.mouse.move(q.x, q.y, { steps: 3 });
  await p.page.mouse.click(q.x, q.y, opts);
}
/** Choose @a label (its start) in the open menu. */
async function chooseMenu(p, label) {
  await p.page.locator(`.popup-menu [role="menuitem"][data-label^="${label}"]`).first().click();
}
const dialogShown = (p, shown = true) =>
  p.page.waitForFunction((s) => window.sharedcopper.collab.viaStitchDialog.shown === s, shown, { timeout: 30000 });
/** Draw the area's outline with clicks and the card's Close Outline. */
async function drawArea(p, a) {
  await p.page.locator("#tool-draw").click();
  await chooseMenu(p, "Draw Via Stitch Area");
  await p.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "viaStitch", null, { timeout: 30000 });
  for (const [x, y] of [[a.x0, a.y0], [a.x1, a.y0], [a.x1, a.y1], [a.x0, a.y1]]) {
    await clickAt(p, bp(x, y));
    await idle(p);
  }
  await p.page.locator(".board-draw-hint button", { hasText: "Close Outline" }).click();
}

try {
  const f = new FormData();
  f.append("pcb", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pcb`))]), `${BOARD}.kicad_pcb`);
  f.append("pro", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
  f.append("title", "Via stitching");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const doc = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(doc)}`);
  const alice = await open("Alice", doc.url);
  const bob = await open("Bob", doc.url);
  const before = await board(bob);
  const dlg = (p) => p.page.locator("#via-stitch-props");
  let stitchVias = [];

  // S1
  {
    await zoomTo(alice, bp(141, 15), 20);
    await alice.page.locator("#tool-draw").click();
    const labels = await ev(alice, () => window.sharedcopper.collab.drawMenu.labels);
    await alice.page.keyboard.press("Escape");
    await drawArea(alice, AREA);
    await dialogShown(alice);
    await dlg(alice).locator('[data-chooser="Stitch net"]').click();
    await chooseMenu(alice, "GND");
    const pitch = dlg(alice).getByLabel("Pitch");
    await pitch.fill("2");
    await pitch.dispatchEvent("change");
    await alice.page.waitForFunction(() => document.querySelectorAll("#via-stitch-props .via-stitch-preview circle.via").length > 0, null, { timeout: 30000 });
    const guardDisabled = await dlg(alice).locator('[data-chooser="Guard net"]').isDisabled();
    await alice.page.screenshot({ path: join(out, "via-stitch-dialog.png") });
    const s0 = await seqOf(alice);
    await dlg(alice).locator('button[type="submit"]').click();
    await dialogShown(alice, false);
    await nextSeq(alice, s0);
    await idle(alice);
    await settled([alice, bob]);
    const after = await board(bob);
    const old = new Set(before.vias.map(key));
    stitchVias = after.vias.filter((v) => !old.has(key(v)));
    await alice.page.screenshot({ path: join(out, "via-stitch.png") });
    step({
      name: "S1 Draw Via Stitch Area's outline opens Via Stitching Properties; GND at 2 mm: one group, GND vias in the area for Bob",
      ...checked({
        listed: labels.some((l) => l.startsWith("Draw Via Stitch Area")),
        guardDisabled,
        one: (await editsSince(bob, s0)) === 1,
        vias: stitchVias.length >= 4 && stitchVias.every((v) => v.net === "GND" && inArea(v)),
        stitch: after.stitches === before.stitches + 1,
        toolEnded: (await ev(alice, () => window.sharedcopper.collab.drawing.state.tool)) === "",
      }),
      count: stitchVias.length,
      stitches: after.stitches,
      odd: stitchVias.filter((v) => !(v.net === "GND" && inArea(v))).slice(0, 4),
    });
  }

  // S2
  const target = [...stitchVias].sort((a, b) => a.y - b.y || a.x - b.x)[Math.min(2, stitchVias.length - 1)];
  let stitchKiid = "";
  {
    await clickAt(bob, target, { button: "right" });
    await bob.page.waitForSelector('[role="menu"] [data-id="stitch-exclude"]', { timeout: 10000 });
    stitchKiid = await ev(bob, () => window.sharedcopper.collab.tool.selectedItems[0]?.stitch?.kiid ?? "");
    const s0 = await seqOf(bob);
    await bob.page.locator('[role="menu"] [data-id="stitch-exclude"]').click();
    await nextSeq(bob, s0);
    await settled([alice, bob]);
    const after = await board(alice);
    step({
      name: "S2 a stitch via's right-click menu: Exclude From Stitching: one group, that via gone for Alice",
      ...checked({
        stitch: !!stitchKiid,
        one: (await editsSince(alice, s0)) === 1,
        gone: !after.vias.some((v) => key(v) === key(target)),
        others: after.vias.filter(inArea).length === stitchVias.length - 1,
      }),
    });
  }

  // S3
  {
    await ev(bob, (k) => window.sharedcopper.collab.select([k]), stitchKiid);
    await clickAt(bob, target, { button: "right" });
    await bob.page.waitForSelector('[role="menu"] [data-id="stitch-clear"]', { timeout: 10000 });
    const s0 = await seqOf(bob);
    await bob.page.locator('[role="menu"] [data-id="stitch-clear"]').click();
    await nextSeq(bob, s0);
    await settled([alice, bob]);
    const after = await board(alice);
    step({
      name: "S3 the stitch selected, its right-click menu: Clear Via Stitching Exclusions: one group, the via back",
      ...checked({
        one: (await editsSince(alice, s0)) === 1,
        back: after.vias.some((v) => key(v) === key(target)),
        all: after.vias.filter(inArea).length === stitchVias.length,
      }),
    });
  }

  // S4
  {
    await ev(alice, () => window.sharedcopper.collab.select([]));
    await clickAt(alice, target);
    await alice.page.waitForFunction(() => window.sharedcopper.collab.tool.selectedItems[0]?.stitch, null, { timeout: 10000 });
    await alice.page.keyboard.press("e");
    await dialogShown(alice);
    const net = await dlg(alice).locator('[data-chooser="Stitch net"]').textContent();
    await dlg(alice).getByRole("radio", { name: "Staggered grid" }).click();
    const s0 = await seqOf(alice);
    await dlg(alice).locator('button[type="submit"]').click();
    await dialogShown(alice, false);
    await nextSeq(alice, s0);
    await settled([alice, bob]);
    const staggered = (await board(bob)).vias.filter(inArea);
    const s1 = await seqOf(alice);
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await nextSeq(alice, s1);
    await settled([alice, bob]);
    const undone = (await board(bob)).vias.filter(inArea);
    const same = (a, b) => a.map(key).sort().join() === b.map(key).sort().join();
    step({
      name: "S4 E on a stitch via: the dialog shows GND; Staggered grid: one group, the vias move; Alice's undo restores them",
      ...checked({
        net: net === "GND",
        one: (await editsSince(alice, s0, s1)) === 1,
        moved: staggered.length > 0 && !same(staggered, stitchVias),
        restored: same(undone, stitchVias),
      }),
      net,
    });
  }

  // S5
  {
    await ev(alice, () => window.sharedcopper.collab.select([]));
    const s0 = await seqOf(alice);
    await zoomTo(alice, bp(105, 44), 20);
    await drawArea(alice, { x0: 100, y0: 40, x1: 110, y1: 48 });
    await dialogShown(alice);
    await dlg(alice).getByRole("radio", { name: "Guard" }).click();
    const guardEnabled = await dlg(alice).locator('[data-chooser="Guard net"]').isEnabled();
    const patternDisabled = await dlg(alice).getByRole("radio", { name: "Normal grid" }).isDisabled();
    await dlg(alice).getByRole("button", { name: "Cancel" }).click();
    await dialogShown(alice, false);
    await idle(alice);
    await alice.page.waitForTimeout(300);
    await settled([alice, bob]);
    step({
      name: "S5 a second area's dialog: Guard turns the guard net on and the pattern off; Cancel: nothing made, the tool ends",
      ...checked({
        guardEnabled,
        patternDisabled,
        nothing: (await seqOf(bob)) === s0 && (await board(bob)).stitches === before.stitches + 1,
        toolEnded: (await ev(alice, () => window.sharedcopper.collab.drawing.state.tool)) === "",
      }),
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
