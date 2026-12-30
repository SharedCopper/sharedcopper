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

const serverLog = [];
const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", dataDir]),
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

  await ctx.close();
} catch (e) {
  step({ name: "exception", ok: false, error: String(e?.stack ?? e) });
}

result.ok = result.steps.every((s) => s.ok);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
await writeFile(join(out, `console-${renderer}.txt`), logs.join("\n"));
await writeFile(join(out, `server-${renderer}.log`), serverLog.join(""));
await browser.close();
server.kill();
console.error(`themes test (${renderer}): ${result.ok ? "all steps passed" : "FAILED"}`);
process.exit(result.ok ? 0 : 1);
