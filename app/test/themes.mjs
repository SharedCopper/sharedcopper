// SPDX-License-Identifier: AGPL-3.0-or-later
// Editor light/dark themes and PCB opacity presets end to end (Cairo and WebGPU):
//   T1  Traditional defaults on a project (pic_programmer): darkfield PCB (#001023 background) and
//       brightfield schematic (#f5f4ef background), in Split mode.
//   T2  Brightfield PCB: choosing Light under Appearance turns the board canvas bright (#f6f6f3)
//       and refreshes layer swatches to brightfield tones; schematic stays light.
//   T3  Darkfield schematic: choosing Dark under Appearance turns the schematic canvas dark
//       (#12161c) while PCB stays brightfield.
//   T4  Sync both to system: enabling "Sync both to system" sets both editors to System; emulating
//       OS light mode renders both light, emulating OS dark mode renders both dark live without
//       reloading, and the preference survives a page reload (via /api/viewstate/prefs).
//   T5  /settings page: reflects the saved "Sync both to system" state, toggles it off (restoring
//       traditional defaults), and persists across reload.
//   T6  PCB opacity quick buttons in Display panel: Opaque starts pressed; clicking Translucent
//       sets tasteful opacities (pads 90% > tracks 75% > zones 45%) and updates the rendered board;
//       nudging a slider clears both active states; clicking Opaque restores 100% on all sliders.
//   T7  Color Themes: the catalog's themes, each with a small board and sheet in its colors; choosing one draws the
//       canvas with it at once (its background, its layers' swatches), and only that canvas
//   T8  It's there after a reload, before the account answers too, and in the Gerber viewer; Light goes back
//   T9  A theme from a file: added, used, removed (its canvas goes back); what isn't a theme is refused; the settings
//       page has the same dialog
//   T11 Plots of the board and the sheets in KiCad's themes, SharedCopper's, and the viewer's own; a jobset takes
//       KiCad's only
//   T10 A phone; and without the catalog the rest still works, with a way to try again
//
//   node themes.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                   --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu] [--port 8779]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { TEST_ORG, signedIn, withTestAccount } from "../../server/test/test-org.ts";
import { passed } from "./step-passed.mjs";
import { fakeCatalog } from "./fake-catalog.mjs";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const demos = opt("demos");
const renderer = opt("renderer", "cairo");
const port = Number(opt("port", "8779"));
const serverPath = opt("server");
const { zipSync } = createRequire(serverPath)("fflate");

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const dataDir = join(out, "data");

async function walk(dir) {
  const files = {};
  async function go(d) {
    for (const name of await readdir(d)) {
      const p = join(d, name);
      if ((await stat(p)).isDirectory()) await go(p);
      else files[relative(dir, p).split("\\").join("/")] = await readFile(p);
    }
  }
  await go(dir);
  return files;
}
const picFiles = await walk(join(demos, "pic_programmer"));
const zipPath = join(out, "pic_programmer.zip");
await writeFile(zipPath, zipSync(Object.fromEntries(Object.entries(picFiles).map(([p, d]) => [`pic_programmer/${p}`, d]))));

const color = (r, g, b) => `rgb(${r}, ${g}, ${b})`;
const colorTheme = (name, sections) => new TextEncoder().encode(JSON.stringify({ meta: { name, version: 5 }, ...sections }));
const duskFile = colorTheme("Dusk", {
  board: { background: color(40, 20, 60), copper: { f: color(250, 120, 10), b: color(10, 200, 220) }, f_silks: color(255, 255, 255) },
  schematic: { background: color(255, 230, 200), wire: color(200, 0, 100) },
});
const catalog = await fakeCatalog([
  { identifier: "org.example.dusk", type: "colortheme", name: "Dusk", zip: zipSync({ "colors/dusk.json": duskFile }) },
  { identifier: "org.example.paper", type: "colortheme", name: "Paper", zip: zipSync({ "colors/paper.json": colorTheme("Paper (Schematic only)", { schematic: { background: color(230, 240, 255) } }) }) },
]);

const serverLog = [];
const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", dataDir, "--catalog", catalog.url]),
  { stdio: ["ignore", "pipe", "pipe"] },
);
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
const browser = await chromium.launch({ headless: true, args: renderer === "webgpu" ? WEBGPU_FLAGS : [] });
const result = { renderer, browser: `chromium ${browser.version()}`, steps: [] };
const step = (s) => {
  const ok = passed(s);
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${ok ? "" : " " + JSON.stringify(s).slice(0, 1200)}`);
};
const logs = [];

/** Sample corner background pixels from a viewer surface snapshot (top-left 16x16 mean RGB). */
async function cornerRgb(page, surface) {
  return page.evaluate(async (surf) => {
    const snap = await window.sharedcopper.client.request("sharedcopper.viewer.v1.Snapshot", { surface: surf });
    const d = new Uint8Array(snap.rgba);
    const w = snap.width;
    let r = 0, g = 0, b = 0, n = 0;
    for (let y = 2; y < Math.min(18, snap.height); y++) {
      for (let x = 2; x < Math.min(18, w); x++) {
        const i = (y * w + x) * 4;
        r += d[i];
        g += d[i + 1];
        b += d[i + 2];
        n++;
      }
    }
    return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
  }, surface);
}

const isNear = (rgb, target, tol = 10) => rgb.every((c, i) => Math.abs(c - target[i]) <= tol);

try {
  // Upload pic_programmer through /new using the signed-in test account
  const ctx = await browser.newContext(signedIn({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }));
  const uploader = await ctx.newPage();
  await uploader.goto(`${base}/new`);
  await uploader.click(`#into [data-org="${TEST_ORG}"]`);
  await uploader.setInputFiles("#files", zipPath);
  await Promise.all([uploader.waitForURL((u) => u.pathname.startsWith(`/${TEST_ORG}/`), { timeout: 120000 }), uploader.click("#submit")]);
  const repoPath = new URL(uploader.url()).pathname;
  await uploader.close();
  const projectUrl = `${base}${repoPath}?renderer=${renderer}`;

  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));

  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(projectUrl);
  await page.waitForFunction(() => window.sharedcopper?.collab?.display && window.sharedcopper?.project, null, { timeout: 120000 });
  // Switch to Split so both PCB and schematic canvases are visible together
  await page.click('#view-switch button[data-mode="split"]');
  await page.waitForTimeout(500);

  // T1: traditional defaults (PCB dark #001023, Schematic light #f5f4ef)
  {
    const pcbBg = await cornerRgb(page, "board");
    const schBg = await cornerRgb(page, "sch");
    const attrs = await page.evaluate(() => ({
      pcb: document.getElementById("stage").dataset.theme,
      sch: document.getElementById("sch-stage").dataset.theme,
      fcu: document.querySelector('#layers label.layer .swatch')?.style.backgroundColor ?? "",
      prefs: window.sharedcopper.themes.current,
    }));
    await page.screenshot({ path: join(out, "t1-defaults.png") });
    step({
      name: "T1 traditional defaults: darkfield PCB (#001023) and brightfield schematic (#f5f4ef)",
      ok: attrs.pcb === "dark" && attrs.sch === "light" && isNear(pcbBg, [0, 16, 35]) && isNear(schBg, [245, 244, 239]) &&
        attrs.prefs.pcb === "dark" && attrs.prefs.schematic === "light" && !errors.length,
      pcbBg, schBg, attrs, errors,
    });
  }

  // T2: brightfield PCB
  {
    await page.click("#settings-btn");
    await page.getByRole("radiogroup", { name: "PCB canvas theme" }).getByRole("radio", { name: "Light" }).click();
    await page.waitForTimeout(500);
    const pcbBg = await cornerRgb(page, "board");
    const schBg = await cornerRgb(page, "sch");
    const state = await page.evaluate(async () => {
      const { layers } = await window.sharedcopper.client.request("sharedcopper.viewer.v1.Layers", {});
      const fcu = layers.find((l) => l.canonical === "F.Cu");
      const edge = layers.find((l) => l.canonical === "Edge.Cuts");
      return {
        pcbAttr: document.getElementById("stage").dataset.theme,
        schAttr: document.getElementById("sch-stage").dataset.theme,
        fcuColor: fcu?.color,
        edgeColor: edge?.color,
      };
    });
    await page.screenshot({ path: join(out, "t2-brightfield-pcb.png") });
    step({
      name: "T2 brightfield PCB: light board canvas (#f6f6f3) and refreshed brightfield layer swatches",
      ok: state.pcbAttr === "light" && state.schAttr === "light" && isNear(pcbBg, [246, 246, 243]) &&
        isNear(schBg, [245, 244, 239]) && state.fcuColor === "#c22a2aff" && state.edgeColor === "#20242cff",
      pcbBg, schBg, state,
    });
  }

  // T3: darkfield schematic
  {
    await page.getByRole("radiogroup", { name: "Schematic canvas theme" }).getByRole("radio", { name: "Dark" }).click();
    await page.waitForTimeout(500);
    const pcbBg = await cornerRgb(page, "board");
    const schBg = await cornerRgb(page, "sch");
    const attrs = await page.evaluate(() => ({
      pcb: document.getElementById("stage").dataset.theme,
      sch: document.getElementById("sch-stage").dataset.theme,
    }));
    await page.screenshot({ path: join(out, "t3-darkfield-sch.png") });
    step({
      name: "T3 darkfield schematic: dark schematic canvas (#12161c) alongside brightfield PCB",
      ok: attrs.pcb === "light" && attrs.sch === "dark" && isNear(pcbBg, [246, 246, 243]) && isNear(schBg, [18, 22, 28]),
      pcbBg, schBg, attrs,
    });
  }

  // T4: sync both to system light/dark mode (live switching + reload persistence)
  {
    await page.getByRole("switch", { name: "Sync both to system" }).click();
    await page.waitForTimeout(400);
    // Currently emulated dark -> both should now be dark
    const darkPcb = await cornerRgb(page, "board");
    const darkSch = await cornerRgb(page, "sch");
    // Switch OS to light -> both should switch live to light
    await page.emulateMedia({ colorScheme: "light" });
    await page.waitForTimeout(500);
    const lightPcb = await cornerRgb(page, "board");
    const lightSch = await cornerRgb(page, "sch");
    await page.screenshot({ path: join(out, "t4-sync-light.png") });

    // Close popover, reload, verify preference persists and resolves to light under OS light mode
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    await page.reload();
    await page.waitForFunction(() => window.sharedcopper?.collab?.display && window.sharedcopper?.project, null, { timeout: 120000 });
    await page.waitForTimeout(500);
    const afterReload = await page.evaluate(() => ({
      prefs: window.sharedcopper.themes.current,
      resolved: window.sharedcopper.themes.resolved,
      synced: window.sharedcopper.themes.syncedToSystem,
    }));
    const reloadPcb = await cornerRgb(page, "board");
    const reloadSch = await cornerRgb(page, "sch");
    step({
      name: "T4 sync both to system: live OS dark/light updates and reload persistence",
      ok: isNear(darkPcb, [0, 16, 35]) && isNear(darkSch, [18, 22, 28]) &&
        isNear(lightPcb, [246, 246, 243]) && isNear(lightSch, [245, 244, 239]) &&
        afterReload.synced && afterReload.prefs.pcb === "system" && afterReload.prefs.schematic === "system" &&
        isNear(reloadPcb, [246, 246, 243]) && isNear(reloadSch, [245, 244, 239]),
      darkPcb, darkSch, lightPcb, lightSch, afterReload, reloadPcb, reloadSch,
    });
  }

  // T5: /settings page reflects system sync, toggles it off back to traditional defaults, and persists
  {
    const settings = await ctx.newPage();
    await settings.goto(`${base}/settings`);
    const syncSwitch = settings.getByRole("switch", { name: "Sync both editors to system light/dark mode" });
    await syncSwitch.waitFor({ timeout: 30000 });
    const initialChecked = await syncSwitch.getAttribute("aria-checked");
    await syncSwitch.click();
    await settings.waitForTimeout(500);
    const afterToggle = {
      sync: await syncSwitch.getAttribute("aria-checked"),
      pcbDark: await settings.getByRole("radiogroup", { name: "PCB editor theme" }).getByRole("radio", { name: "Dark (darkfield)" }).getAttribute("aria-checked"),
      schLight: await settings.getByRole("radiogroup", { name: "Schematic editor theme" }).getByRole("radio", { name: "Light (brightfield)" }).getAttribute("aria-checked"),
    };
    await settings.screenshot({ path: join(out, "t5-settings.png") });
    await settings.close();

    // The open editor tab received the cross-tab storage update and returned to traditional defaults
    await page.waitForTimeout(500);
    const editorBack = await page.evaluate(() => window.sharedcopper.themes.current);
    step({
      name: "T5 /settings Editor appearance card syncs with editor and restores traditional defaults",
      ok: initialChecked === "true" && afterToggle.sync === "false" && afterToggle.pcbDark === "true" &&
        afterToggle.schLight === "true" && editorBack.pcb === "dark" && editorBack.schematic === "light",
      initialChecked, afterToggle, editorBack,
    });
  }

  // T6: PCB opacity quick buttons (Opaque and Translucent)
  {
    await page.click('#view-switch button[data-mode="board"]');
    await page.waitForTimeout(300);
    await page.click("#display-panel .panel-toggle");
    const opaqueBtn = page.locator("#opacity-opaque");
    const transBtn = page.locator("#opacity-translucent");
    const before = {
      opaquePressed: await opaqueBtn.getAttribute("aria-pressed"),
      transPressed: await transBtn.getAttribute("aria-pressed"),
      opacity: await page.evaluate(() => window.sharedcopper.collab.display.current.opacity),
    };
    await page.evaluate(() => window.sharedcopper.keepFrame("before-trans"));

    await transBtn.click();
    await page.waitForTimeout(400);
    const afterTrans = {
      opaquePressed: await opaqueBtn.getAttribute("aria-pressed"),
      transPressed: await transBtn.getAttribute("aria-pressed"),
      opacity: await page.evaluate(() => window.sharedcopper.collab.display.current.opacity),
    };
    await page.evaluate(() => window.sharedcopper.keepFrame("after-trans"));
    const diffTrans = await page.evaluate(() => window.sharedcopper.diffFrames("before-trans", "after-trans"));
    await page.screenshot({ path: join(out, "t6-translucent.png") });

    // Nudge one slider so neither preset is active
    const zonesSlider = page.getByRole("slider", { name: "Zones" });
    await zonesSlider.focus();
    await zonesSlider.press("ArrowRight");
    await page.waitForTimeout(200);
    const afterCustom = {
      opaquePressed: await opaqueBtn.getAttribute("aria-pressed"),
      transPressed: await transBtn.getAttribute("aria-pressed"),
    };

    // Click Opaque to restore 100% across all layers
    await opaqueBtn.click();
    await page.waitForTimeout(400);
    const afterOpaque = {
      opaquePressed: await opaqueBtn.getAttribute("aria-pressed"),
      transPressed: await transBtn.getAttribute("aria-pressed"),
      opacity: await page.evaluate(() => window.sharedcopper.collab.display.current.opacity),
    };
    const o = afterTrans.opacity;
    step({
      name: "T6 PCB opacity quick buttons (Opaque & Translucent) update sliders, core, and canvas",
      ok: before.opaquePressed === "true" && before.transPressed === "false" &&
        afterTrans.opaquePressed === "false" && afterTrans.transPressed === "true" &&
        o.pads > o.tracks && o.tracks > o.zones && o.pads === 0.9 && o.tracks === 0.75 && o.zones === 0.45 &&
        diffTrans > 0 &&
        afterCustom.opaquePressed === "false" && afterCustom.transPressed === "false" &&
        afterOpaque.opaquePressed === "true" && afterOpaque.transPressed === "false" &&
        Object.values(afterOpaque.opacity).every((v) => v === 1) && !errors.length,
      before, afterTrans, diffTrans, afterCustom, afterOpaque, errors,
    });
  }

  const openThemes = async (p) => {
    await p.click("#settings-btn");
    await p.click("#color-themes");
    await p.getByRole("dialog", { name: "Color Themes" }).waitFor();
  };
  const canvasOf = (p, name, kind) => p.getByRole("button", { name: `${name} for the ${kind}`, exact: true });
  const pressed = (p, name, kind) => canvasOf(p, name, kind).getAttribute("aria-pressed");
  const fill = (p, name, kind) => canvasOf(p, name, kind).evaluate((b) => b.querySelector("path").getAttribute("fill"));

  // T7: the catalog's themes
  {
    await page.click('#view-switch button[data-mode="split"]');
    await openThemes(page);
    const defaults = [await pressed(page, "Dark", "PCB"), await pressed(page, "Light", "schematic"), await pressed(page, "Light", "PCB")];
    await canvasOf(page, "Dusk", "PCB").waitFor({ timeout: 20000 });
    await page.screenshot({ path: join(out, "t7-dialog.png") });
    const previews = [await fill(page, "Dusk", "PCB"), await fill(page, "Dusk", "schematic"), await fill(page, "Paper", "schematic")];
    const paperPcb = await canvasOf(page, "Paper", "PCB").count();
    const by = await page.locator('.theme-card:has-text("Dusk") a').getAttribute("href");
    await canvasOf(page, "Dusk", "PCB").click();
    await page.waitForTimeout(500);
    const first = { pcb: await cornerRgb(page, "board"), sch: await cornerRgb(page, "sch"), on: await pressed(page, "Dusk", "PCB"), said: await page.textContent(".themes-status") };
    await canvasOf(page, "Paper", "schematic").click();
    await page.waitForTimeout(500);
    const second = { pcb: await cornerRgb(page, "board"), sch: await cornerRgb(page, "sch") };
    await page.keyboard.press("Escape");
    const state = await page.evaluate(async () => {
      const { layers } = await window.sharedcopper.client.request("sharedcopper.viewer.v1.Layers", {});
      return {
        fcu: layers.find((l) => l.canonical === "F.Cu")?.color,
        bcu: layers.find((l) => l.canonical === "B.Cu")?.color,
        // (Left out of the theme: KiCad's)
        mask: layers.find((l) => l.canonical === "F.Mask")?.color,
        stage: getComputedStyle(document.getElementById("stage")).backgroundColor,
        light: [document.getElementById("stage").dataset.theme, document.getElementById("sch-stage").dataset.theme],
        inUse: document.getElementById("color-themes-in-use").textContent,
      };
    });
    await page.screenshot({ path: join(out, "t7-dusk.png") });
    step({
      name: "T7 the catalog's color themes: each with its colors, and a click draws that canvas with it",
      ok: defaults.join() === "true,true,false" && previews.join() === "#28143c,#ffe6c8,#e6f0ff" && paperPcb === 0 && by === "https://org.example.dusk.example" &&
        isNear(first.pcb, [40, 20, 60], 4) && isNear(first.sch, [245, 244, 239], 4) && first.on === "true" && first.said === "PCB: Dusk" &&
        isNear(second.pcb, [40, 20, 60], 4) && isNear(second.sch, [230, 240, 255], 4) &&
        state.fcu === "#fa780aff" && state.bcu === "#0ac8dcff" && state.stage === "rgb(40, 20, 60)" && state.light.join() === "dark,light" &&
        state.inUse === "PCB: Dusk · Schematic: Paper" && !errors.length,
      defaults, previews, paperPcb, by, first, second, state, errors,
    });
  }

  // T11: plots in these colors
  {
    await page.waitForTimeout(1500); // (the account's copy is saved after a moment)
    const saved = async (press) => {
      const [d] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), press()]);
      return (await readFile(await d.path())).toString("utf8").toUpperCase();
    };
    // (Generate closes it)
    const openFab = async () => {
      await page.click("#doc-menu-btn");
      await page.click('.popup-menu [role=menuitem][data-label="Fabrication Outputs…"]');
    };
    await openFab();
    const fab = page.locator("#fab-outputs");
    await fab.locator('.fab-outputs [data-value="plot"]').click();
    await fab.locator('[data-option="plotFormat"] [role=radio]:text-is("SVG")').click();
    await fab.locator('[data-option="plotMode"] [role=radio]').last().click();
    await fab.locator(".fab-layers").fill("F.Cu");
    const theme = fab.locator('select[data-option="theme"]');
    const names = await theme.locator("option").allTextContents();
    const board = {};
    for (const label of names) {
      await theme.selectOption({ label });
      board[label] = await saved(() => fab.locator("button[type=submit]").click());
      await fab.waitFor({ state: "hidden" });
      await openFab();
    }
    await fab.screenshot({ path: join(out, "t11-board.png") });
    await theme.selectOption({ label: "Dusk" });
    await fab.locator(".add-to-jobset").click();
    const jobset = await fab.locator(".dlg-note[role=status]").textContent();
    await fab.locator('[data-option="blackAndWhite"]').click();
    const whenBlack = await theme.count();
    await fab.locator('[data-option="blackAndWhite"]').click();
    await page.keyboard.press("Escape");

    await page.evaluate(() => window.sharedcopper.project.plotPanel.show());
    const plot = page.locator("#sch-plot");
    await plot.locator('[role=radio]:text-is("SVG")').click();
    const schTheme = plot.locator('select[data-option="theme"]');
    const schNames = await schTheme.locator("option").allTextContents();
    const sheet = {};
    for (const label of schNames) {
      await schTheme.selectOption({ label });
      sheet[label] = await saved(() => plot.locator('button:text-is("Plot Current Page")').click());
    }
    await plot.screenshot({ path: join(out, "t11-sheet.png") });
    await page.evaluate(() => window.sharedcopper.project.plotPanel.hide());

    const id = await page.evaluate(() => window.sharedcopper.collab.session.doc);
    const none = await fetch(`${base}/api/boards/${encodeURIComponent(id)}/export/svg?layers=F.Cu&mode-single=true&theme=own:none`);
    const gone = { status: none.status, error: (await none.json()).error };
    // The front copper's color in each
    const copper = { "KiCad Default": "#C83434", "KiCad Classic": "#840000", "SharedCopper Light": "#C22A2A", Dusk: "#FA780A" };
    const colors = Object.fromEntries(Object.entries(board).map(([n, svg]) => [n, Object.values(copper).filter((c) => svg.includes(c)).join()]));
    const has = { dusk: sheet.Dusk?.includes("#FFE6C8"), paper: sheet.Paper?.includes("#E6F0FF"), dark: sheet["SharedCopper Dark"]?.includes("#12161C"), light: sheet["KiCad Default"]?.includes("#F5F4EF") };
    step({
      name: "T11 plots in KiCad's themes, SharedCopper's, and one's own; a jobset takes KiCad's only",
      ok: names.join() === "KiCad Default,KiCad Classic,SharedCopper Light,Dusk" && schNames.join() === "KiCad Default,KiCad Classic,SharedCopper Dark,Dusk,Paper" &&
        names.every((n) => colors[n] === copper[n]) && Object.values(has).every(Boolean) &&
        /can only use the KiCad Default or KiCad Classic color theme/.test(jobset) && whenBlack === 0 && gone.status === 404 && /isn't in your account/.test(gone.error) && !errors.length,
      names, schNames, colors, has, jobset, whenBlack, gone, errors,
    });
  }

  // T8: kept
  {
    await page.waitForTimeout(1500); // (the account's copy is saved after a moment)
    await page.reload();
    const early = await page.evaluate(() => document.getElementById("stage")?.style.background ?? "");
    await page.waitForFunction(() => window.sharedcopper?.collab?.display && window.sharedcopper?.project, null, { timeout: 120000 });
    await page.waitForTimeout(500);
    const kept = { pcb: await cornerRgb(page, "board"), sch: await cornerRgb(page, "sch") };
    // Another browser of theirs
    const other = await browser.newContext(signedIn({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }));
    const theirs = await other.newPage();
    await theirs.goto(projectUrl);
    await theirs.waitForFunction(() => window.sharedcopper?.collab?.display && window.sharedcopper?.project, null, { timeout: 120000 });
    await theirs.waitForTimeout(1000);
    const elsewhere = { pcb: await cornerRgb(theirs, "board"), sch: await cornerRgb(theirs, "sch") };
    await other.close();
    const gerbers = await ctx.newPage();
    await gerbers.goto(`${base}/gerbers?renderer=${renderer}`);
    const stage = await gerbers.evaluate(() => getComputedStyle(document.getElementById("stage")).backgroundColor);
    await gerbers.close();
    await page.click("#settings-btn");
    const none = await page.getByRole("radiogroup", { name: "PCB canvas theme" }).locator('[aria-checked="true"]').count();
    await page.getByRole("radiogroup", { name: "PCB canvas theme" }).getByRole("radio", { name: "Light" }).click();
    await page.waitForTimeout(500);
    const back = { pcb: await cornerRgb(page, "board"), sch: await cornerRgb(page, "sch"), inUse: await page.textContent("#color-themes-in-use") };
    const own = await page.evaluate(() => window.sharedcopper.themes.ownThemes.map((t) => t.name));
    await page.keyboard.press("Escape");
    step({
      name: "T8 a color theme is there after a reload, in another browser, and in the Gerber viewer; Light goes back",
      ok: early.includes("40, 20, 60") && isNear(kept.pcb, [40, 20, 60], 4) && isNear(kept.sch, [230, 240, 255], 4) &&
        isNear(elsewhere.pcb, [40, 20, 60], 4) && isNear(elsewhere.sch, [230, 240, 255], 4) && stage === "rgb(40, 20, 60)" &&
        none === 0 && isNear(back.pcb, [246, 246, 243]) && isNear(back.sch, [230, 240, 255], 4) && back.inUse === "Schematic: Paper" && own.join() === "Paper",
      early, kept, elsewhere, stage, none, back, own,
    });
  }

  // T9: from a file, on the settings page too
  {
    await openThemes(page);
    const mine = colorTheme("Mine", { board: { background: color(5, 60, 5) } });
    await page.setInputFiles('.themes-add input[type="file"]', { name: "mine.json", mimeType: "application/json", buffer: Buffer.from(mine) });
    await canvasOf(page, "Mine", "PCB").waitFor();
    await page.waitForFunction(() => document.querySelector(".themes-status").textContent);
    const said = await page.textContent(".themes-status");
    await canvasOf(page, "Mine", "PCB").click();
    await page.waitForTimeout(500);
    const pcb = await cornerRgb(page, "board");
    await page.setInputFiles('.themes-add input[type="file"]', { name: "notes.json", mimeType: "application/json", buffer: Buffer.from("[1]") });
    await page.waitForFunction(() => document.querySelector(".themes-status.is-wrong"));
    const refused = await page.textContent(".themes-status");
    await page.waitForTimeout(1500);
    const settings = await ctx.newPage();
    await settings.goto(`${base}/settings`);
    await settings.getByRole("button", { name: "Color themes…" }).click();
    await canvasOf(settings, "Mine", "PCB").waitFor();
    const there = await pressed(settings, "Mine", "PCB");
    await settings.screenshot({ path: join(out, "t9-settings.png") });
    await settings.getByRole("button", { name: "Remove…" }).click();
    await settings.getByRole("button", { name: "Remove", exact: true }).click();
    await canvasOf(settings, "Mine", "PCB").waitFor({ state: "detached" });
    await settings.close();
    await page.waitForTimeout(500);
    const removed = { pcb: await cornerRgb(page, "board"), card: await canvasOf(page, "Mine", "PCB").count() };
    await page.keyboard.press("Escape");
    step({
      name: "T9 a theme from a file: used, on the settings page too, and removed; what isn't one is refused",
      ok: said === "Mine added." && isNear(pcb, [5, 60, 5], 4) && /"notes\.json" has no colors/.test(refused) && there === "true" && isNear(removed.pcb, [0, 16, 35], 4) && removed.card === 0,
      said, pcb, refused, there, removed,
    });
  }

  // T10: a phone, without the catalog
  {
    const phone = await browser.newContext(signedIn({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }));
    const p = await phone.newPage();
    let blocked = true;
    await p.route("**/api/catalog/themes", (r) => (blocked ? r.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "KiCad's catalog can't be reached. Try again in a few minutes." }) }) : r.continue()));
    await p.goto(projectUrl);
    await p.waitForFunction(() => window.sharedcopper?.collab?.display, null, { timeout: 120000 });
    await p.evaluate(() => document.getElementById("color-themes").click());
    const again = p.getByRole("button", { name: "Try again" });
    await again.waitFor();
    const note = await p.textContent(".themes-note");
    const dark = await canvasOf(p, "Dark", "PCB").count();
    blocked = false;
    await again.click();
    await canvasOf(p, "Dusk", "PCB").waitFor();
    const fit = await p.evaluate(() => {
      const d = document.querySelector(".themes-dialog");
      return { wide: d.scrollWidth <= d.clientWidth, cut: [...d.querySelectorAll("button, a")].filter((e) => e.offsetParent && e.getBoundingClientRect().right > innerWidth + 1).length };
    });
    await p.screenshot({ path: join(out, "t10-phone.png") });
    await phone.close();
    step({ name: "T10 a phone; without the catalog the rest is there, and it can be tried again", ok: /can't be reached/.test(note) && dark === 1 && fit.wide && fit.cut === 0, note, dark, fit });
  }

  await ctx.close();
} catch (e) {
  step({ name: "exception", ok: false, error: String(e?.stack ?? e) });
}

result.ok = result.steps.every((s) => s.ok);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
await writeFile(join(out, `console-${renderer}.txt`), logs.join("\n"));
await writeFile(join(out, `server-${renderer}.log`), serverLog.join(""));
await browser.close();
catalog.close();
server.kill();
console.error(`themes test (${renderer}): ${result.ok ? "all steps passed" : "FAILED"}`);
process.exit(result.ok ? 0 : 1);
