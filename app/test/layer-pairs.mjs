// SPDX-License-Identifier: AGPL-3.0-or-later
// M11 f5 end to end: pcbnew's layer pairs (app/src/collab/layer-pairs.ts; the core's "board-layer-pairs" piece of
// the project file), two pages on KiCad's 4-layer video board.
//
//   L1  Set Layer Pair from the route card: two presets added (F.Cu / In1.Cu, In1.Cu / In2.Cu), one named, and the
//       current pair In1.Cu / In2.Cu: one op, the router's pair, the card's text, Alice's view state
//   L2  Bob sees the presets (the project's) and keeps his own current pair (F.Cu / B.Cu)
//   L3  Shift+V cycles the enabled presets, with the pair in the status bar
//   L4  Add is off for a pair that is a preset already (either order); the same layer twice is refused
//   L5  Bob disables a preset (an op): Alice's Shift+V then says it needs two enabled presets
//   L6  the route tool's context menu has Set Layer Pair…; a reload keeps Alice's current pair
//
//   node layer-pairs.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                        --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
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
const port = Number(opt("port", "8807"));
const serverPath = opt("server");
const BOARD = "video";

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
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.layerPairs, null, { timeout: 180000 });
  await page.waitForTimeout(500);
  live.add(page);
  page.on("close", () => live.delete(page));
  return { ctx, page, name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const seqOf = (p) => ev(p, () => window.sharedcopper.collab.session.serverSeq);
const current = (p) => ev(p, () => window.sharedcopper.collab.layerPairs.current);
const presets = (p) => ev(p, () => window.sharedcopper.collab.layerPairs.presets());
/** The router's pair, by canonical name. */
const routerPair = (p) =>
  ev(p, async () => {
    const c = window.sharedcopper.collab;
    const info = await c.route.refreshInfo();
    return info.layerPair.map((id) => c.view.layers.find((l) => l.id === id)?.canonical);
  });
const waitFor = (p, fn, arg) => p.page.waitForFunction(fn, arg, { timeout: 20000 });
const statusText = (p) => p.page.locator("#status").innerText().catch(() => "");
const dialog = (p) => p.page.locator("#layer-pair");
/** Choose @a canonical in the dialog's top or bottom list. */
const choose = (p, which, canonical) =>
  dialog(p).getByRole("radiogroup", { name: which === "top" ? "Top/Front layer" : "Bottom/Back layer" }).locator(`[data-value="${canonical}"]`).click();
const addButton = (p) => dialog(p).getByRole("button", { name: "Add current pair" });
const pairButtonText = (p) => p.page.locator("#route-layer-pair").innerText();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

try {
  const f = new FormData();
  f.append("pcb", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pcb`))]), `${BOARD}.kicad_pcb`);
  f.append("pro", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
  f.append("title", "Layer pairs");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const board = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(board)}`);
  let alice = await open("Alice", board.url);
  const bob = await open("Bob", board.url);
  let A = alice.page;

  // L1 Set Layer Pair from the route card (the Route tool shows the card)
  {
    const seq0 = await seqOf(alice);
    const start = await current(alice);
    await A.locator("#tool-route").click();
    await A.locator("#route-layer-pair").click();
    await dialog(alice).waitFor({ state: "visible" });
    await choose(alice, "top", "F.Cu");
    await choose(alice, "bottom", "In1.Cu");
    await addButton(alice).click();
    await choose(alice, "top", "In1.Cu");
    await choose(alice, "bottom", "In2.Cu");
    await addButton(alice).click();
    await dialog(alice).getByRole("textbox", { name: /^Name: .*\/.*/ }).last().fill("Inner");
    await A.screenshot({ path: join(out, "set-layer-pair.png") });
    await dialog(alice).getByRole("button", { name: "OK" }).click();
    await dialog(alice).waitFor({ state: "hidden" });
    await waitFor(alice, () => window.sharedcopper.collab.layerPairs.current[0] === "In1.Cu");
    await A.waitForTimeout(300);
    const seq1 = await seqOf(alice);
    const list = await presets(alice);
    const saved = await ev(alice, () => window.sharedcopper.collab.viewState?.state?.layerPair ?? null);
    step({
      name: "L1 Set Layer Pair: two presets (one named) in one op; the current pair in the router, the card and the view state",
      ...checked({
        start: same(start, ["F.Cu", "B.Cu"]),
        presets: same(
          list.map((p) => [p.top, p.bottom, p.enabled, p.name ?? null]),
          [
            ["F.Cu", "In1.Cu", true, null],
            ["In1.Cu", "In2.Cu", true, "Inner"],
          ],
        ),
        oneOp: seq1 === seq0 + 1,
        current: same(await current(alice), ["In1.Cu", "In2.Cu"]),
        router: same(await routerPair(alice), ["In1.Cu", "In2.Cu"]),
        card: (await pairButtonText(alice)).includes("/"),
        saved: saved === null || same(saved, ["In1.Cu", "In2.Cu"]),
      }),
      list,
      seq0,
      seq1,
      saved,
    });
  }

  // L2 Bob: the project's presets, his own current pair
  {
    await waitFor(bob, (n) => window.sharedcopper.collab.session.serverSeq >= n, await seqOf(alice));
    const list = await presets(bob);
    step({
      name: "L2 Bob sees the presets and keeps his own current pair",
      ...checked({ presets: list.length === 2, current: same(await current(bob), ["F.Cu", "B.Cu"]), router: same(await routerPair(bob), ["F.Cu", "B.Cu"]) }),
      list,
    });
  }

  // L3 Shift+V cycles the enabled presets
  {
    await A.locator("#stage").hover();
    await A.keyboard.press("Shift+V");
    await waitFor(alice, () => window.sharedcopper.collab.layerPairs.current[0] === "F.Cu");
    const first = await current(alice);
    const status1 = await statusText(alice);
    const router1 = await routerPair(alice);
    await A.keyboard.press("Shift+V");
    await waitFor(alice, () => window.sharedcopper.collab.layerPairs.current[0] === "In1.Cu");
    const status2 = await statusText(alice);
    step({
      name: "L3 Shift+V cycles the enabled presets, with the pair in the status bar",
      ...checked({
        first: same(first, ["F.Cu", "In1.Cu"]),
        router: same(router1, ["F.Cu", "In1.Cu"]),
        status1: /^Layer pair: .+ \/ .+/.test(status1),
        back: same(await current(alice), ["In1.Cu", "In2.Cu"]),
        status2: /\(Inner\)/.test(status2),
      }),
      status1,
      status2,
    });
  }

  // L4 Add is off for a preset (either order); the same layer twice is refused
  {
    const seq0 = await seqOf(alice);
    await A.locator("#route-layer-pair").click();
    await dialog(alice).waitFor({ state: "visible" });
    await choose(alice, "top", "In1.Cu");
    await choose(alice, "bottom", "F.Cu");
    const reversed = await addButton(alice).isDisabled();
    await choose(alice, "top", "B.Cu");
    const fresh = await addButton(alice).isDisabled();
    await choose(alice, "bottom", "B.Cu");
    const twice = await addButton(alice).isDisabled();
    await dialog(alice).getByRole("button", { name: "OK" }).click();
    const error = await dialog(alice).locator(".dlg-error").innerText();
    const stillOpen = await dialog(alice).isVisible();
    await dialog(alice).getByRole("button", { name: "Cancel" }).click();
    await dialog(alice).waitFor({ state: "hidden" });
    step({
      name: "L4 Add is off for a preset in either order; the same layer twice is refused",
      ...checked({ reversed, fresh: !fresh, twice, error: /must be different/.test(error), stillOpen, noOp: (await seqOf(alice)) === seq0, unchanged: same(await current(alice), ["In1.Cu", "In2.Cu"]) }),
      error,
    });
  }

  // L5 Bob disables a preset: Alice's Shift+V needs two enabled presets
  {
    const B = bob.page;
    await B.locator("#tool-route").click();
    await B.locator("#route-layer-pair").click();
    await dialog(bob).waitFor({ state: "visible" });
    await dialog(bob).getByRole("checkbox", { name: /^Enabled: / }).first().click();
    await dialog(bob).getByRole("button", { name: "OK" }).click();
    await dialog(bob).waitFor({ state: "hidden" });
    await waitFor(alice, async () => (await window.sharedcopper.collab.layerPairs.presets()).some((p) => !p.enabled));
    await A.locator("#stage").hover();
    await A.keyboard.press("Shift+V");
    await A.waitForTimeout(500);
    const status = await statusText(alice);
    step({
      name: "L5 Bob disables a preset; Alice's Shift+V then needs two enabled presets",
      ...checked({ message: /two or more enabled presets/.test(status), unchanged: same(await current(alice), ["In1.Cu", "In2.Cu"]), bobPair: same(await current(bob), ["F.Cu", "B.Cu"]) }),
      status,
    });
  }

  // L6 the route menu's Set Layer Pair…; a reload keeps the current pair
  {
    const box = await A.locator("#stage").boundingBox();
    await A.mouse.click(box.x + 60, box.y + 60, { button: "right" });
    const item = A.getByRole("menuitem", { name: "Set Layer Pair…" });
    await item.click();
    // (the dialog opens once the presets are read)
    const opened = await dialog(alice).waitFor({ state: "visible" }).then(() => true, () => false);
    await dialog(alice).getByRole("button", { name: "Cancel" }).click();
    await A.close();
    alice = await open("Alice", board.url, alice.ctx);
    A = alice.page;
    step({
      name: "L6 the route menu has Set Layer Pair…; a reload keeps the current pair",
      ...checked({ opened, current: same(await current(alice), ["In1.Cu", "In2.Cu"]), router: same(await routerPair(alice), ["In1.Cu", "In2.Cu"]) }),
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
