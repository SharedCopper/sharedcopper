// SPDX-License-Identifier: AGPL-3.0-or-later
// M11 a1 end to end: track and via sizes (app/src/collab/route.ts, track-size-dialog.ts, context-menu.ts) and Edit
// Track & Via Properties (app/src/collab/track-via-dialog.ts; core-harness/src/track_edit.h), with the document
// server (data dir) and headless Chromium pages (Alice, Bob) on KiCad's complex_hierarchy board alone.
//   T1  Board Setup's Pre-defined Sizes (0.2, 0.4, 0.8 mm; vias 0.6/0.3, 1.0/0.5): the Routing card lists them
//   T2  three 0.4318 mm tracks selected, W: all three 0.8 mm for Bob (the next size up: the Default net class's
//       0.4 mm, then the list), one group; Ctrl+Z puts them back
//   T3  nothing selected, W then ': the router's width and via are the first pre-defined ones
//   T4  Q in the route tool: Custom Track & Via Size; a hole as big as the via refused in the dialog; 0.25 mm,
//       0.7/0.3 mm taken: the Routing card shows them
//   T5  the route tool's right-click Select Track/Via Width: Use Net Class Values (the custom sizes checked before)
//   T6  Auto width (pcbnew's Automatically Select Track Width) on and off
//   T7  Edit Track & Via Properties (⋯ menu): tracks only, filtered by width 0.6 mm, set to 0.4 mm: every such track
//       for Bob, one group; Alice's undo puts them back
//   T8  phone width (390 px): the dialog fits
//
//   node track-via.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                      --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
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
const port = Number(opt("port", "8795"));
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
  const ctx = await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  await page.goto(`${base}${path}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.trackVia, null, { timeout: 180000 });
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
/** The board as @a p's core saves it. */
const saved = async (p) =>
  new TextDecoder().decode(
    new Uint8Array(await ev(p, () => window.sharedcopper.collab.client.request("sharedcopper.board.v1.Save", {}).then((r) => Array.from(new Uint8Array(r.data))))),
  );
/** Each track segment's width (mm) by its uuid, as @a p's core saves the board. */
const segments = async (p) => {
  const m = new Map();
  for (const s of (await saved(p)).split("(segment").slice(1)) {
    const w = /\(width ([\d.]+)\)/.exec(s);
    const u = /\(uuid "([^"]+)"\)/.exec(s);
    if (w && u) m.set(u[1], Number(w[1]));
  }
  return m;
};
const routerInfo = (p) => ev(p, () => window.sharedcopper.collab.route.refreshInfo());
const selectValue = (p, id) => p.page.locator(`#${id}`).inputValue();

try {
  const f = new FormData();
  f.append("pcb", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pcb`))]), `${BOARD}.kicad_pcb`);
  f.append("pro", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
  f.append("title", "Track and via sizes");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const board = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(board)}`);
  const alice = await open("Alice", board.url);
  const bob = await open("Bob", board.url);

  // T1
  {
    const s0 = await seqOf(alice);
    const set = await ev(alice, () =>
      window.sharedcopper.collab.session.edit(() =>
        window.sharedcopper.collab.client.request("sharedcopper.boardsetup.v1.Set", {
          kiid: "board-sizes",
          changes: {
            "/track_widths": [0, 0.2, 0.4, 0.8],
            "/via_dimensions": [
              { diameter: 0, drill: 0 },
              { diameter: 0.6, drill: 0.3 },
              { diameter: 1.0, drill: 0.5 },
            ],
          },
        }),
      ),
    );
    await nextSeq(alice, s0);
    await settled([alice, bob]);
    await alice.page.waitForFunction(() => document.querySelectorAll("#route-width option").length === 4, null, { timeout: 30000 });
    await bob.page.waitForFunction(() => document.querySelectorAll("#route-via option").length === 3, null, { timeout: 30000 });
    const widths = await alice.page.locator("#route-width option").allTextContents();
    const vias = await bob.page.locator("#route-via option").allTextContents();
    step({
      name: "T1 Pre-defined Sizes set: the Routing card lists them (Alice and Bob)",
      ...checked({ set: set.ok === true, widths: widths.join("|") === "Net class width|0.2 mm|0.4 mm|0.8 mm", vias: vias.length === 3 && vias[2] === "1 mm / 0.5 mm" }),
      set,
      widths,
      vias,
    });
  }

  const before = await segments(bob);
  const thin = [...before].filter(([, w]) => w === 0.4318).map(([k]) => k);

  // T2
  {
    const three = thin.slice(0, 3);
    if (three.length < 3) throw new Error(`the board has ${thin.length} tracks 0.4318 mm wide`);
    await ev(alice, (k) => window.sharedcopper.collab.tool.select(k), three);
    await alice.page.waitForFunction((n) => window.sharedcopper.collab.tool.selectedItems.length === n, three.length, { timeout: 30000 });
    const s0 = await seqOf(alice);
    await alice.page.keyboard.press("w");
    await nextSeq(alice, s0);
    await settled([alice, bob]);
    const after = await segments(bob);
    const one = (await editsSince(bob, s0)) === 1;
    const s1 = await seqOf(alice);
    await alice.page.keyboard.press("Control+z");
    await nextSeq(alice, s1);
    await settled([alice, bob]);
    const undone = await segments(bob);
    step({
      name: "T2 three 0.4318 mm tracks selected, W: 0.8 mm for Bob in one group; Ctrl+Z puts them back",
      ...checked({
        three: three.length === 3,
        stepped: three.every((k) => after.get(k) === 0.8),
        others: thin.slice(3).every((k) => after.get(k) === 0.4318),
        one,
        undone: three.every((k) => undone.get(k) === 0.4318),
      }),
      widths: three.map((k) => [after.get(k), undone.get(k)]),
    });
  }

  // T3
  {
    await ev(alice, () => window.sharedcopper.collab.tool.select([]));
    await alice.page.waitForFunction(() => window.sharedcopper.collab.tool.selectedItems.length === 0, null, { timeout: 30000 });
    const s0 = await seqOf(alice);
    await alice.page.keyboard.press("w");
    await alice.page.keyboard.press("'");
    await alice.page.waitForFunction(() => document.querySelector("#route-via").value === "1", null, { timeout: 30000 });
    const info = await routerInfo(alice);
    step({
      name: "T3 nothing selected, W and ': the router's width and via are the first pre-defined ones (no edit)",
      ...checked({
        width: info.trackWidthIndex === 1 && (await selectValue(alice, "route-width")) === "1",
        via: info.viaSizeIndex === 1,
        noEdit: (await seqOf(alice)) === s0,
      }),
      info: { trackWidthIndex: info.trackWidthIndex, viaSizeIndex: info.viaSizeIndex },
    });
  }

  // T4
  {
    await alice.page.keyboard.press("x");
    await alice.page.waitForTimeout(200);
    await alice.page.keyboard.press("q");
    const dialog = alice.page.locator("#track-size");
    await dialog.waitFor({ state: "visible", timeout: 10000 });
    const field = (label) => dialog.getByLabel(label);
    await field("Track width").fill("0.25");
    await field("Via diameter").fill("0.7");
    await field("Via hole").fill("0.7");
    await dialog.getByRole("button", { name: "OK" }).click();
    await alice.page.waitForFunction(() => document.querySelector("#track-size .dlg-error")?.textContent, null, { timeout: 10000 });
    const refused = await dialog.locator(".dlg-error").textContent();
    const stillOpen = await dialog.evaluate((d) => d.open);
    await field("Via hole").fill("0.3");
    await dialog.screenshot({ path: join(out, "custom-sizes.png") });
    await dialog.getByRole("button", { name: "OK" }).click();
    await alice.page.waitForFunction(() => !document.querySelector("#track-size").open, null, { timeout: 10000 });
    await alice.page.waitForFunction(() => document.querySelector("#route-width").value === "custom", null, { timeout: 10000 });
    const info = await routerInfo(alice);
    const width = await alice.page.locator("#route-width option:checked").textContent();
    const via = await alice.page.locator("#route-via option:checked").textContent();
    step({
      name: "T4 Q: Custom Track & Via Size; a hole as big as the via refused; 0.25 mm, 0.7/0.3 mm taken and shown",
      ...checked({
        refused: !!refused && stillOpen,
        custom: info.useCustom === true && info.custom.track === 250000 && info.custom.via === 700000 && info.custom.drill === 300000,
        shown: width === "Custom: 0.25 mm" && via === "Custom: 0.7 mm / 0.3 mm",
      }),
      refused,
      width,
      via,
    });
  }

  // T5
  {
    const fp = (await ev(alice, () => window.sharedcopper.collab.client.request("sharedcopper.board.v1.List", { class: "FOOTPRINT" }).then((r) => r.items)))[0];
    const at = await ev(alice, ([x, y]) => window.sharedcopper.collab.toClient(x, y), [fp.x, fp.y]);
    await alice.page.mouse.move(at.x, at.y);
    await alice.page.mouse.click(at.x, at.y, { button: "right" });
    await alice.page.getByRole("menuitem", { name: "Select Track/Via Width" }).click();
    const custom = alice.page.getByRole("menuitem", { name: "Use Custom Values…" });
    await custom.waitFor({ state: "visible", timeout: 10000 });
    const checkedBefore = await custom.locator("svg").count();
    await alice.page.screenshot({ path: join(out, "width-menu.png") });
    await alice.page.getByRole("menuitem", { name: "Use Net Class Values" }).click();
    await alice.page.waitForFunction(() => document.querySelector("#route-width").value === "0", null, { timeout: 10000 });
    const info = await routerInfo(alice);
    step({
      name: "T5 right-click Select Track/Via Width: Use Custom Values… checked, Use Net Class Values chosen",
      ...checked({ checkedBefore: checkedBefore === 1, netclass: !info.useCustom && info.trackWidthIndex === 0 && info.viaSizeIndex === 0 }),
      checkedBefore,
    });
  }

  // T6
  {
    const button = alice.page.locator("#route-auto-width");
    await button.click();
    await alice.page.waitForFunction(() => document.querySelector("#route-auto-width").getAttribute("aria-pressed") === "true", null, { timeout: 10000 });
    const on = (await routerInfo(alice)).useConnectedWidth;
    await button.click();
    await alice.page.waitForFunction(() => document.querySelector("#route-auto-width").getAttribute("aria-pressed") === "false", null, { timeout: 10000 });
    const off = (await routerInfo(alice)).useConnectedWidth;
    step({ name: "T6 Auto width on and off", ...checked({ on: on === true, off: off === false }) });
    await alice.page.keyboard.press("Escape");
  }

  // T7
  {
    const tenths = [...(await segments(bob))].filter(([, w]) => w === 0.6).map(([k]) => k);
    await alice.page.locator("#doc-menu-btn").click();
    await alice.page.getByRole("menuitem", { name: "Edit Track & Via Properties…" }).click();
    const dialog = alice.page.locator("#track-via");
    await dialog.waitFor({ state: "visible", timeout: 10000 });
    await dialog.locator('[data-scope="vias"]').click();
    await dialog.locator('input[data-filter="trackWidth"]').fill("0.6");
    await dialog.locator('[data-chooser="Track width"]').click();
    await alice.page.getByRole("menuitem", { name: "0.4 mm", exact: true }).click();
    await dialog.screenshot({ path: join(out, "track-via.png") });
    const s0 = await seqOf(alice);
    await dialog.getByRole("button", { name: "Apply and Close" }).click();
    await nextSeq(alice, s0);
    await settled([alice, bob]);
    const closed = !(await dialog.evaluate((d) => d.open));
    const last = await ev(alice, () => window.sharedcopper.collab.trackVia.last);
    const after = await segments(bob);
    const one = (await editsSince(bob, s0)) === 1;
    // (undo is each user's own: Alice's takes her edit back, as Bob sees it)
    const s1 = await seqOf(alice);
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await nextSeq(alice, s1);
    await settled([alice, bob]);
    const undone = await segments(bob);
    step({
      name: "T7 Edit Track & Via Properties: tracks of 0.6 mm set to 0.4 mm for Bob, one group; Alice's undo puts them back",
      ...checked({
        some: tenths.length >= 10,
        closed,
        count: last?.ok === true && last.count === tenths.length,
        set: tenths.every((k) => after.get(k) === 0.4),
        others: [...after].filter(([k]) => !tenths.includes(k)).every(([k, w]) => w === before.get(k)),
        one,
        undone: tenths.every((k) => undone.get(k) === 0.6),
      }),
      tracks: tenths.length,
      last,
    });
  }
  await bob.ctx.close();

  // T8 phone width
  {
    const phone = await open("Phone", board.url, { width: 390, height: 844 }, true);
    await ev(phone, () => window.sharedcopper.collab.trackVia.open());
    await phone.page.waitForFunction(() => window.sharedcopper.collab.trackVia.shown, null, { timeout: 30000 });
    await phone.page.waitForTimeout(400);
    const fit = await ev(phone, () => {
      const d = document.documentElement;
      const r = document.getElementById("track-via").getBoundingClientRect();
      return { client: d.clientWidth, scroll: d.scrollWidth, left: r.left, right: r.right };
    });
    await phone.page.screenshot({ path: join(out, "track-via-phone.png") });
    step({ name: "T8 phone width (390 px): Edit Track & Via Properties fits", ...checked({ fits: fit.scroll <= fit.client && fit.left >= 0 && fit.right <= fit.client + 1 }), fit });
    await phone.ctx.close();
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
