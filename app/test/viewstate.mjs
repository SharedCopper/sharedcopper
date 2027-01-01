// SPDX-License-Identifier: AGPL-3.0-or-later
// M6 item 3: each user's view of a board is remembered per board, and is theirs alone. Server + headless
// Chromium (Playwright image), each browser context a separate browser profile:
//   V1  Alice changes her view by mouse and keyboard: hides a net in the ratsnest (a pad's right-click
//       menu), hides a layer, dims inactive layers, sets an opacity and the ratsnest display, turns a selection filter box off, makes B.Cu active, collapses a
//       panel, picks a grid, turns polar coordinates on, zooms and pans, picks the Cairo renderer.
//       None of it is an op (the journal stays empty).
//   V2  Alice reloads: all of it is back, in the page and in the core (layer visibility, filter,
//       display options, active layer).
//   V3  Bob, another browser, opens the same board: none of Alice's view (pcbnew's defaults).
//   V4  "Carol" in Alice's browser: her own view (the key is the user and the board).
//   V5  Alice opens another board (another id): the defaults.
//   V6  a browser whose storage throws: the page works, a change is simply not remembered.
//
//   node viewstate.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --board <pcb> --out <dir>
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
const port = Number(opt("port", "8771"));
await mkdir(out, { recursive: true });
const docDir = join(out, "doc");
await mkdir(docDir, { recursive: true });
const stem = basename(board, ".kicad_pcb");
await copyFile(board, join(docDir, `${stem}.kicad_pcb`));
await copyFile(board.replace(/\.kicad_pcb$/, ".kicad_pro"), join(docDir, `${stem}.kicad_pro`)).catch(() => {});

const server = spawn(
  process.execPath,
  [opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port),
    "--journal", join(out, "journal"), "--doc", `demo=${join(docDir, `${stem}.kicad_pcb`)}`, "--doc", `other=${join(docDir, `${stem}.kicad_pcb`)}`],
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
const result = { board: stem, steps: [] };
const browser = await chromium.launch({ headless: true });
result.browser = `chromium ${browser.version()}`;
const step = (s) => {
  const ok = passed(s);
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${ok ? "" : " " + JSON.stringify(s).slice(0, 1200)}`);
};
const logs = [];

async function context(blockStorage = false) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
  if (blockStorage) {
    await ctx.addInitScript(() => {
      const thrower = () => {
        throw new DOMException("storage blocked (test)", "SecurityError");
      };
      Object.defineProperty(window, "localStorage", { get: thrower, configurable: true });
      Object.defineProperty(window, "sessionStorage", { get: thrower, configurable: true });
    });
  }
  return ctx;
}

async function open(ctx, name, doc = "demo") {
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => logs.push(`${name}: ${m.type()}: ${m.text()}`));
  await page.goto(`${base}/?doc=${encodeURIComponent(doc)}&name=${encodeURIComponent(name)}`);
  await page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 120000 });
  // The view state is applied at the end of the page's start
  await page.waitForFunction(() => window.sharedcopper.collab.display, null, { timeout: 30000 });
  await page.waitForTimeout(300);
  return { page, errors };
}

/** Everything the view state covers, as the page and the core have it now. */
async function snapshot(page) {
  return page.evaluate(async () => {
    const c = window.sharedcopper.collab;
    const core = c.client;
    const { layers } = await core.request("sharedcopper.viewer.v1.Layers", {});
    const silk = layers.find((l) => /^F.Silk/.test(l.canonical));
    const sel = await core.request("sharedcopper.select.v1.Configure", {});
    const r = document.getElementById("stage").getBoundingClientRect();
    const centre = c.view.worldAt(r.width / 2, r.height / 2);
    const active = layers.find((l) => l.id === c.route.activeLayer);
    return {
      silkVisible: silk?.visible,
      silkBox: document.querySelector(`#layers input[data-layer="${silk?.id}"]`)?.checked,
      display: c.display.current,
      ratsnestHidden: (await c.moveFeedback()).highlight.hidden,
      filterTracks: sel.filter.tracks,
      filterChip: document.querySelector('#selection-filter [data-category="tracks"]')?.getAttribute("aria-checked"),
      activeLayer: active?.canonical,
      routeCollapsed: document.getElementById("route-panel").classList.contains("collapsed"),
      displayCollapsed: document.getElementById("display-panel").classList.contains("collapsed"),
      routeToggle: document.querySelector("#route-panel .panel-toggle")?.getAttribute("aria-expanded"),
      grid: document.getElementById("grid").value,
      polar: document.getElementById("polar-toggle").getAttribute("aria-pressed"),
      renderer: c.view.rendererInfo.renderer,
      rendererChoice: document.getElementById("renderer").value,
      centre: centre && { x: Math.round(centre.x), y: Math.round(centre.y) },
      nmPerCss: 1 / c.view.cssPerNm(),
    };
  });
}

const journal = async () => (await journalEntries(join(out, "journal", "demo.jsonl"))).filter((e) => e.seq);

try {
  const ctxA = await context();
  let A = await open(ctxA, "Alice");
  const defaults = await snapshot(A.page);

  // V1: Alice changes her view, by mouse and keyboard
  {
    const p = A.page;
    // pcbnew's Hide Net in Ratsnest, from a pad's right-click menu
    const pad = await p.evaluate(async () => {
      const c = window.sharedcopper.collab;
      const e = (await c.ratsnest()).find((x) => x.aType === "PAD" && x.net > 0 && x.netName);
      if (!e) return null;
      const st = document.getElementById("stage").getBoundingClientRect();
      const nmPerPx = 4e6 / st.width;
      await c.view.setViewport(e.a[0] - (st.width / 2) * nmPerPx, e.a[1] - (st.height / 2) * nmPerPx, nmPerPx);
      await new Promise((r) => setTimeout(r, 200));
      const q = c.toClient(e.a[0], e.a[1]);
      return { net: e.netName, code: e.net, x: q.x, y: q.y };
    });
    if (pad) {
      await p.mouse.click(pad.x, pad.y, { button: "right" });
      await p.waitForFunction(() => window.sharedcopper.collab.contextMenu.isOpen, null, { timeout: 3000 });
      await p.locator('.popup-menu [data-id="hide-net"]').click();
      await p.keyboard.press("Escape");
    }
    result.hiddenNet = pad;
    const ids = await p.evaluate(async () => {
      const { layers } = await window.sharedcopper.collab.client.request("sharedcopper.viewer.v1.Layers", {});
      return { silk: layers.find((l) => /^F.Silk/.test(l.canonical)).id, bcu: layers.find((l) => l.canonical === "B.Cu") };
    });
    await p.click(`#layers input[data-layer="${ids.silk}"]`);
    await p.click("#display-panel .panel-toggle");
    await p.getByRole("radio", { name: "Dim" }).click();
    await p.getByRole("radio", { name: "Visible layers" }).click();
    const zones = p.getByRole("slider", { name: "Zones" });
    await zones.focus();
    for (let i = 0; i < 8; i++) await zones.press("ArrowLeft");
    await p.click('#selection-filter [data-category="tracks"]');
    await p.click(`#layers .layer-activate[aria-label="Set ${ids.bcu.name} as active layer"]`);
    // The grid is in the Routing panel: pick it before collapsing the panel
    await p.selectOption("#grid", "500000");
    await p.click("#route-panel .panel-toggle");
    await p.click("#polar-toggle");
    const r = await p.evaluate(() => document.getElementById("stage").getBoundingClientRect().toJSON());
    await p.mouse.move(r.left + r.width * 0.6, r.top + r.height * 0.4);
    for (let i = 0; i < 3; i++) await p.mouse.wheel(0, -200);
    await p.mouse.move(r.left + 20, r.top + 20);
    await p.mouse.down({ button: "right" });
    await p.mouse.move(r.left + 120, r.top + 80, { steps: 5 });
    await p.mouse.up({ button: "right" });
    await p.click("#settings-btn");
    await p.selectOption("#renderer", "cairo");
    await p.keyboard.press("Escape");
    await p.waitForTimeout(1200);
    const changed = await snapshot(p);
    await p.screenshot({ path: join(out, "v1-changed-Alice.png") });
    const groups = await journal();
    step({
      name: "V1 Alice changes her view (hidden net, layer, display, filter, active layer, panel, grid, polar, viewport, renderer): no ops",
      ok: changed.silkVisible === false && changed.display.highContrast === "dimmed" && changed.display.ratsnestMode === "visible" &&
        Math.abs(changed.display.opacity.zones - 0.6) < 1e-9 && changed.filterTracks === false && changed.activeLayer === "B.Cu" &&
        changed.routeCollapsed && changed.grid === "500000" && changed.polar === "true" && changed.renderer === "cairo" && groups.length === 0 &&
        !!pad && JSON.stringify(changed.display.hiddenNets) === JSON.stringify([pad.net]) && JSON.stringify(changed.ratsnestHidden) === JSON.stringify([pad.code]),
      changed, groups: groups.length,
    });
    result.changed = changed;
  }

  // V2: Alice reloads: her view comes back, in the page and in the core
  {
    await A.page.reload();
    await A.page.waitForFunction(() => window.sharedcopper?.collab?.display, null, { timeout: 120000 });
    await A.page.waitForTimeout(500);
    const back = await snapshot(A.page);
    const c = result.changed;
    const same = (k) => JSON.stringify(back[k]) === JSON.stringify(c[k]);
    const keys = ["silkVisible", "silkBox", "display", "ratsnestHidden", "filterTracks", "filterChip", "activeLayer", "routeCollapsed", "routeToggle", "displayCollapsed", "grid", "polar", "renderer", "rendererChoice"];
    const viewOk = back.centre && Math.abs(back.centre.x - c.centre.x) <= 2 * c.nmPerCss && Math.abs(back.centre.y - c.centre.y) <= 2 * c.nmPerCss &&
      Math.abs(back.nmPerCss / c.nmPerCss - 1) < 0.01;
    await A.page.screenshot({ path: join(out, "v2-reloaded-Alice.png") });
    step({ name: "V2 Alice reloads: all of it is back (page and core), viewport included", ok: keys.every(same) && viewOk && !A.errors.length, differ: keys.filter((k) => !same(k)), back, errors: A.errors });
  }

  // V3: Bob, another browser: none of Alice's view
  {
    const ctxB = await context();
    const B = await open(ctxB, "Bob");
    const b = await snapshot(B.page);
    const same = (k) => JSON.stringify(b[k]) === JSON.stringify(defaults[k]);
    const keys = ["silkVisible", "display", "filterTracks", "activeLayer", "routeCollapsed", "displayCollapsed", "grid", "polar", "rendererChoice"];
    step({ name: "V3 Bob (another browser) sees the defaults, not Alice's view", ok: keys.every(same) && b.silkVisible === true, differ: keys.filter((k) => !same(k)), bob: b, defaults });
    await ctxB.close();
  }

  // V4: Carol in Alice's browser: her own view
  {
    const C = await open(ctxA, "Carol");
    const c = await snapshot(C.page);
    step({ name: "V4 Carol in Alice's browser: her own view (keyed by user and board)", ok: c.silkVisible === true && c.display.highContrast === "normal" && c.filterTracks === true && !c.routeCollapsed, carol: c });
    await C.page.close();
  }

  // V5: another board (another id): the defaults
  {
    const O = await open(ctxA, "Alice", "other");
    const o = await snapshot(O.page);
    step({ name: "V5 Alice on another board id: the defaults", ok: o.silkVisible === true && o.display.highContrast === "normal" && o.grid === "100000", other: o });
    await O.page.close();
  }

  // V6: storage that throws: the page works, a change is not remembered
  {
    const ctxS = await context(true);
    const S = await open(ctxS, "Sam");
    const sid = await S.page.evaluate(async () => (await window.sharedcopper.collab.client.request("sharedcopper.viewer.v1.Layers", {})).layers.find((l) => /^F.Silk/.test(l.canonical)).id);
    await S.page.click(`#layers input[data-layer="${sid}"]`);
    await S.page.click("#display-panel .panel-toggle");
    await S.page.getByRole("radio", { name: "Hide" }).click();
    await S.page.waitForTimeout(800);
    const hidden = await snapshot(S.page);
    await S.page.reload();
    await S.page.waitForFunction(() => window.sharedcopper?.collab?.display, null, { timeout: 120000 });
    await S.page.waitForTimeout(300);
    const after = await snapshot(S.page);
    step({
      name: "V6 storage blocked: the page works (layer hidden, inactive layers hidden), nothing remembered after a reload",
      ok: hidden.silkVisible === false && hidden.display.highContrast === "hidden" && after.silkVisible === true && after.display.highContrast === "normal" && !S.errors.length,
      hidden: { silk: hidden.silkVisible, hc: hidden.display.highContrast }, after: { silk: after.silkVisible, hc: after.display.highContrast }, errors: S.errors,
    });
    await ctxS.close();
  }
  await ctxA.close();
} catch (e) {
  step({ name: "exception", ok: false, error: String(e?.stack ?? e) });
}

result.ok = result.steps.every((s) => s.ok);
await writeFile(join(out, "results.json"), JSON.stringify(result, null, 1));
await writeFile(join(out, "console.txt"), logs.join("\n"));
await writeFile(join(out, "server.log"), serverLog.join(""));
await browser.close();
server.kill();
console.error(result.ok ? "view state test: all steps passed" : "view state test: FAILED");
process.exit(result.ok ? 0 : 1);
