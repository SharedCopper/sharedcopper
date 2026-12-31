// SPDX-License-Identifier: AGPL-3.0-or-later
// M11 f6 end to end: net colors and the ratsnest per net and net class (app/src/collab/net-inspector.ts,
// net-color-dialog.ts, display-panel.ts; the core's "net-settings" net_colors and the viewer's netColorMode), two
// pages on KiCad's complex_hierarchy board.
//
//   C1  Set Net Color… from the palette: one op, the row's swatch, Bob's copy
//   C2  a typed color: a bad one refused in the dialog, #00ff00 kept as KiCad writes it
//   C3  Net colors All and None redraw the board; no op; Bob keeps the default
//   C4  a net's eye hides its ratsnest (listed in the Display panel) and shows it again
//   C5  a net class's eye hides every net in it; its chip in the Display panel shows them again
//   C6  Hide Other Nets, Show All Nets; Clear Net Color reaches Bob
//   C7  Ratsnest: Selected (the board without its tracks): no lines with nothing selected, a part's own with it selected
//
//   node net-colors.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                       --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { stageShot } from "./stage-pixels.mjs";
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
const port = Number(opt("port", "8809"));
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

async function open(name, path, ctx) {
  ctx ??= await browser.newContext(signedIn({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  await page.goto(`${base}${path}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.netInspector, null, { timeout: 180000 });
  await page.waitForTimeout(500);
  live.add(page);
  page.on("close", () => live.delete(page));
  return { ctx, page, name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const seqOf = (p) => ev(p, () => window.sharedcopper.collab.session.serverSeq);
const waitFor = (p, fn, arg) => p.page.waitForFunction(fn, arg, { timeout: 20000 });
const display = (p) => ev(p, () => window.sharedcopper.collab.display.current);
const menu = async (p, label, id) => {
  await p.page.locator("#doc-menu-btn").click();
  await p.page.getByRole("menuitem", { name: label }).click();
  await p.page.locator(`#${id}`).waitFor({ state: "visible", timeout: 10000 });
};
const rowMenu = async (p, net, label) => {
  await p.page.locator(`#net-inspector .net-row[data-net="${net}"] .net-more`).click();
  await p.page.getByRole("menuitem", { name: label }).click();
};
const eyeOf = (p, what) => p.page.locator(`#net-inspector .net-eye[aria-label="Show ${what} in the ratsnest"]`);
const colorDialog = (p) => p.page.locator("#net-color");
/** Bob's inspector colors again from his core (a remote op refreshes the core, not his card). */
const bobColors = (p) => ev(p, async () => (await window.sharedcopper.collab.netInspector.refresh(), window.sharedcopper.collab.netInspector.colors));

try {
  const f = new FormData();
  f.append("pcb", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pcb`))]), `${BOARD}.kicad_pcb`);
  f.append("pro", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
  f.append("title", "Net colors");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const board = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(board)}`);
  const alice = await open("Alice", board.url);
  const bob = await open("Bob", board.url);
  const A = alice.page;
  await menu(alice, "Net Inspector", "net-inspector");
  await A.waitForFunction(() => window.sharedcopper.collab.netInspector.nets.length > 0, null, { timeout: 20000 });
  const target = await ev(alice, () => window.sharedcopper.collab.netInspector.visible().find((n) => n.pads >= 2 && !n.name.includes("/") && n.name !== "GND")?.name);
  const RED = "rgb(194, 0, 0)";

  // C1 Set Net Color… from the palette: one op, the swatch, Bob's copy
  {
    const seq0 = await seqOf(alice);
    await rowMenu(alice, target, "Set Net Color…");
    await colorDialog(alice).waitFor({ state: "visible" });
    await colorDialog(alice).getByRole("radio", { name: "Red", exact: true }).click();
    await A.screenshot({ path: join(out, "set-net-color.png") });
    await colorDialog(alice).getByRole("button", { name: "OK" }).click();
    await colorDialog(alice).waitFor({ state: "hidden" });
    await waitFor(alice, ([n, c]) => window.sharedcopper.collab.netInspector.colors.nets[n] === c, [target, RED]);
    // (the panel shows it before the server has it)
    await waitFor(alice, (n) => window.sharedcopper.collab.session.serverSeq > n, seq0).catch(() => {});
    const seq1 = await seqOf(alice);
    // (the row as drawn now: a refresh after the op replaces it)
    const swatchOf = (n) => {
      const s = [...document.querySelectorAll("#net-inspector .net-row")].find((r) => r.dataset.net === n)?.querySelector(".net-swatch");
      return s ? getComputedStyle(s).backgroundColor : "";
    };
    const swatchIs = ([n, c]) => {
      const s = [...document.querySelectorAll("#net-inspector .net-row")].find((r) => r.dataset.net === n)?.querySelector(".net-swatch");
      return !!s && getComputedStyle(s).backgroundColor === c;
    };
    await waitFor(alice, swatchIs, [target, RED]).catch(() => {});
    const swatch = await ev(alice, swatchOf, target);
    await waitFor(bob, (n) => window.sharedcopper.collab.session.serverSeq >= n, seq1);
    const theirs = await bobColors(bob);
    step({
      name: "C1 Set Net Color… from the palette: one op, the row's swatch, Bob's copy",
      ...checked({ oneOp: seq1 === seq0 + 1, swatch: swatch === RED, bob: theirs.nets[target] === RED }),
      target,
      swatch,
    });
  }

  // C2 typed colors: a bad one refused in the dialog, then #00ff00
  {
    await rowMenu(alice, target, "Set Net Color…");
    await colorDialog(alice).waitFor({ state: "visible" });
    const text = colorDialog(alice).getByRole("textbox");
    await text.fill("green-ish");
    await colorDialog(alice).getByRole("button", { name: "OK" }).click();
    const error = await colorDialog(alice).locator(".dlg-error").innerText();
    await text.fill("#00ff00");
    await colorDialog(alice).getByRole("button", { name: "OK" }).click();
    await colorDialog(alice).waitFor({ state: "hidden" });
    await waitFor(alice, (n) => window.sharedcopper.collab.netInspector.colors.nets[n] === "rgb(0, 255, 0)", target);
    step({ name: "C2 a typed color: a bad one refused in the dialog, #00ff00 kept as KiCad writes it", ...checked({ refused: /#rrggbb/.test(error) }), error });
  }

  // C3 Net colors: All / Ratsnest / None in the Display panel (each person's; the canvas changes)
  {
    const before = await stageShot(A);
    const seq0 = await seqOf(alice);
    await ev(alice, () => window.sharedcopper.collab.display.set({ netColorMode: "all" }));
    await A.waitForTimeout(800);
    const all = await stageShot(A);
    await ev(alice, () => window.sharedcopper.collab.display.set({ netColorMode: "off" }));
    await A.waitForTimeout(800);
    const off = await stageShot(A);
    const mode = (await display(alice)).netColorMode;
    step({
      name: "C3 Net colors All and None redraw the board; no op; Bob keeps the default",
      ...checked({ allDiffers: all !== before, offDiffers: off !== all, mode: mode === "off", noOp: (await seqOf(alice)) === seq0, bob: (await display(bob)).netColorMode === "ratsnest" }),
    });
    await ev(alice, () => window.sharedcopper.collab.display.set({ netColorMode: "ratsnest" }));
  }

  // C4 a net's eye hides its ratsnest; the Display panel lists it
  {
    await eyeOf(alice, `net ${target}`).click();
    await waitFor(alice, (n) => window.sharedcopper.collab.display.current.hiddenNets.includes(n), target);
    await eyeOf(alice, `net ${target}`).and(A.locator('[aria-pressed="false"]')).waitFor({ timeout: 10000 }).catch(() => {});
    const pressed = await eyeOf(alice, `net ${target}`).getAttribute("aria-pressed");
    const chip = await A.locator(".hidden-nets .chip", { hasText: target }).count();
    await eyeOf(alice, `net ${target}`).click();
    await waitFor(alice, (n) => !window.sharedcopper.collab.display.current.hiddenNets.includes(n), target);
    step({ name: "C4 a net's eye hides its ratsnest (listed in the Display panel) and shows it again", ...checked({ pressed: pressed === "false", chip: chip === 1, bob: !(await display(bob)).hiddenNets.length }) });
  }

  // C5 grouped: a net class's eye hides all its nets; its chip shows them again
  {
    await A.locator("#net-inspector").getByRole("switch", { name: "Group by net class" }).click();
    const cls = await ev(alice, (n) => window.sharedcopper.collab.netInspector.nets.find((x) => x.name === n).netclass, target);
    const members = await ev(alice, (c) => window.sharedcopper.collab.netInspector.nets.filter((x) => x.netclass.split(",").includes(c)).map((x) => x.name), cls);
    await eyeOf(alice, `net class ${cls}`).click();
    await waitFor(alice, (c) => window.sharedcopper.collab.display.current.hiddenNetclasses.includes(c), cls);
    const hidden = (await display(alice)).hiddenNets;
    if (await A.locator("#display-panel.collapsed").count()) await A.click("#display-panel .panel-toggle");
    await A.locator(".hidden-nets .chip", { hasText: `Class ${cls}` }).click();
    await waitFor(alice, () => !window.sharedcopper.collab.display.current.hiddenNetclasses.length);
    const after = (await display(alice)).hiddenNets;
    step({
      name: "C5 a net class's eye hides every net in it; its chip in the Display panel shows them again",
      ...checked({ all: members.length > 0 && members.every((m) => hidden.includes(m)), shown: !members.some((m) => after.includes(m)) }),
      cls,
      members: members.length,
    });
  }

  // C6 Hide Other Nets, Show All Nets; Clear Net Color (Bob's copy cleared)
  {
    await rowMenu(alice, target, "Hide Other Nets in Ratsnest");
    await waitFor(alice, () => window.sharedcopper.collab.display.current.hiddenNets.length > 0);
    const others = await display(alice);
    const total = await ev(alice, () => window.sharedcopper.collab.netInspector.nets.length);
    await rowMenu(alice, target, "Show All Nets in Ratsnest");
    await waitFor(alice, () => !window.sharedcopper.collab.display.current.hiddenNets.length);
    await rowMenu(alice, target, "Clear Net Color");
    await waitFor(alice, (n) => !window.sharedcopper.collab.netInspector.colors.nets[n], target);
    const seq = await seqOf(alice);
    await waitFor(bob, (n) => window.sharedcopper.collab.session.serverSeq >= n, seq);
    const theirs = await bobColors(bob);
    step({
      name: "C6 Hide Other Nets, Show All Nets; Clear Net Color reaches Bob",
      ...checked({ others: others.hiddenNets.length === total - 1 && !others.hiddenNets.includes(target), bobCleared: !theirs.nets[target] }),
    });
  }

  // C7 the ratsnest of the selection only
  {
    await ev(alice, async () => {
      const { collab } = window.sharedcopper;
      await collab.tool.select((await collab.list("PCB_TRACK")).map((t) => t.kiid));
      await collab.tool.deleteSelection();
      await collab.session.settled(20000);
    });
    const parts = await ev(alice, async () => (await window.sharedcopper.collab.list("FOOTPRINT")).map((f) => f.kiid));
    const nets = await ev(alice, () => window.sharedcopper.collab.netInspector.nets.map((n) => n.name));
    const look = async (ratsnestMode, hiddenNets, select) => {
      await ev(alice, (d) => window.sharedcopper.collab.display.set(d), { ratsnestMode, hiddenNets });
      await ev(alice, (s) => window.sharedcopper.collab.tool.select(s), select);
      await A.waitForTimeout(800);
      return stageShot(A);
    };
    const none = await look("all", nets, []);
    const all = await look("all", [], []);
    const nothing = await look("selected", [], []);
    const [one, other] = [await look("selected", [], [parts[0]]), await look("selected", [], [parts[1]])];
    await A.screenshot({ path: join(out, "ratsnest-selected.png") });
    const oneNone = await look("all", nets, [parts[0]]);
    const oneAll = await look("all", [], [parts[0]]);
    await look("all", [], []);
    step({
      name: "C7 Ratsnest: Selected shows no lines with nothing selected, and a part's own with it selected",
      ...checked({ lines: all !== none, nothing: nothing === none, own: one !== oneNone, onlyOwn: one !== oneAll, follows: one !== other, back: (await look("all", [], [])) === all }),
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
