// SPDX-License-Identifier: AGPL-3.0-or-later
// M11 f2 end to end: pcbnew's Find (app/src/collab/find-panel.ts) and Net Inspector (app/src/collab/net-inspector.ts)
// on KiCad's code in the core (core-harness/src/pcb_find.h, pcb_net_inspector.h), with the document server (data
// dir) and headless Chromium pages (Alice, Bob) on KiCad's complex_hierarchy board alone.
//   F1  Ctrl+F with a footprint selected opens Find with its reference; Find Next selects it and centres it
//   F2  Find Next and Find Previous step through the hits ("Hit(s): i / n"), wrapping at the ends
//   F3  a net found selects all its items
//   N1  the ⋯ menu's Net Inspector lists the nets; a column sorts; the filter narrows; Group by net class groups
//   N2  a row highlights its net, again clears it
//   N3  Rename Net… (the row's ⋯ menu): one group; Bob's inspector lists the new name; Alice's undo restores it
//   N4  a name in use is refused with KiCad's message
//   N5  Delete Net on a net with pads asks inline; Bob's list loses it; undone
//   N6  Select All Items on Net selects the net's items
//   P1  phone width (390 px): both cards fit
//
//   node net-find.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                     --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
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
const port = Number(opt("port", "8801"));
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
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.netInspector, null, { timeout: 180000 });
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
const status = (p, id) => p.page.locator(`#${id} [role="status"]`).first().textContent();
const selection = (p) => ev(p, () => window.sharedcopper.collab.tool.selection.slice());
const menu = async (p, label, id) => {
  await p.page.locator("#doc-menu-btn").click();
  await p.page.getByRole("menuitem", { name: label }).click();
  await p.page.locator(`#${id}`).waitFor({ state: "visible", timeout: 10000 });
};
/** @a p's net inspector rows (net names), as shown. */
const shownNets = (p) => p.page.locator("#net-inspector .net-row").evaluateAll((rows) => rows.map((r) => r.dataset.net));
/** Open @a net's row menu on @a p and choose @a label. */
const rowMenu = async (p, net, label) => {
  await p.page.locator(`#net-inspector .net-row[data-net="${net}"] .net-more`).click();
  await p.page.getByRole("menuitem", { name: label }).click();
};
/** Wait until @a p's inspector (refreshed) has @a net or not. */
const waitNet = (p, net, present) =>
  p.page
    .waitForFunction(([n, on]) => window.sharedcopper.collab.netInspector.nets.some((x) => x.name === n) === on, [net, present], { timeout: 30000 })
    .then(() => true)
    .catch(() => false);

try {
  const f = new FormData();
  f.append("pcb", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pcb`))]), `${BOARD}.kicad_pcb`);
  f.append("pro", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
  f.append("title", "Find");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const board = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(board)}`);
  const alice = await open("Alice", board.url);
  const bob = await open("Bob", board.url);
  const A = alice.page;

  // F1 Ctrl+F with a footprint selected
  {
    const fp = await ev(alice, async () => {
      const c = window.sharedcopper.collab;
      const hits = await c.client.request("sharedcopper.pcbfind.v1.Find", { find: "R", values: false, texts: false, markers: false, nets: false });
      return hits.hits[0];
    });
    await ev(alice, (k) => window.sharedcopper.collab.tool.select([k]), fp.kiid);
    await A.waitForFunction(() => window.sharedcopper.collab.tool.selectedItems.length === 1, null, { timeout: 10000 });
    const ref = await ev(alice, () => window.sharedcopper.collab.tool.selectedItems[0].reference);
    await ev(alice, () => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await A.keyboard.press("Control+f");
    await A.locator("#board-find").waitFor({ state: "visible", timeout: 10000 });
    const text = await A.locator("#board-find input").first().inputValue();
    await A.locator('#board-find button:text-is("Find Next")').click();
    // The status follows the hit's Show (index is set before it)
    await A.waitForFunction(() => /^Hit\(s\)/.test(document.querySelector('#board-find [role="status"]')?.textContent ?? ""), null, { timeout: 10000 }).catch(() => {});
    const sel = await selection(alice);
    const st = await status(alice, "board-find");
    step({ name: "F1 Ctrl+F with a footprint selected opens Find with its reference; Find Next selects it", ...checked({ prefilled: text === ref, selected: sel.length === 1, status: /^Hit\(s\): 1 \/ \d+$/.test(st ?? "") }), ref, text, st });
  }

  // F2 stepping and wrapping
  {
    await A.locator("#board-find input").first().fill("C");
    await A.locator('#board-find button:text-is("Find Next")').click();
    await A.waitForTimeout(300);
    const n = await ev(alice, () => window.sharedcopper.collab.find.hits.length);
    const first = await status(alice, "board-find");
    await A.locator('#board-find button:text-is("Find Next")').click();
    await A.waitForTimeout(200);
    const second = await status(alice, "board-find");
    // (Each step's count says that it is done)
    const says = (count) => A.waitForFunction((t) => document.querySelector('#board-find [role="status"]')?.textContent === t, count, { timeout: 10000 }).catch(() => {});
    await A.locator('#board-find button:text-is("Find Previous")').click();
    await says(`Hit(s): 1 / ${n}`);
    await A.locator('#board-find button:text-is("Find Previous")').click();
    await says(`Hit(s): ${n} / ${n}`);
    const wrapped = await status(alice, "board-find");
    step({ name: "F2 Find Next and Find Previous step through the hits, wrapping at the ends", ...checked({ some: n > 2, first: first === `Hit(s): 1 / ${n}`, second: second === `Hit(s): 2 / ${n}`, wrapped: wrapped === `Hit(s): ${n} / ${n}` }), n, first, second, wrapped });
  }

  // F3 a net found selects its items
  {
    const nets = await ev(alice, () => window.sharedcopper.collab.client.request("sharedcopper.pcbnets.v1.List", {}));
    const net = nets.nets.filter((x) => x.pads >= 3 && !x.name.includes("/") && !x.name.startsWith("unconnected-"))[0]?.name ?? "GND";
    await ev(alice, () => window.sharedcopper.collab.tool.select([]));
    await ev(alice, (n) => {
      const f = window.sharedcopper.collab.find;
      f.options = { ...f.options, references: false, values: false, texts: false, markers: false, nets: true, words: true };
      f.find = n;
      return f.next(true);
    }, net);
    await A.waitForTimeout(300);
    const sel = await selection(alice);
    await ev(alice, () => {
      const f = window.sharedcopper.collab.find;
      f.options = { ...f.options, references: true, values: true, texts: true, markers: true, nets: true, words: false };
    });
    step({ name: "F3 a net found selects all its items", ...checked({ items: sel.length >= 3 }), net, items: sel.length });
  }

  // N1 the Net Inspector
  let target;
  {
    await menu(alice, "Net Inspector", "net-inspector");
    await A.waitForFunction(() => window.sharedcopper.collab.netInspector.nets.length > 0, null, { timeout: 20000 });
    const all = await shownNets(alice);
    await A.locator('#net-inspector .net-sort:text-is("Pad Count")').click();
    await A.locator('#net-inspector .net-sort:text-is("Pad Count")').click();
    const byPads = await ev(alice, () => window.sharedcopper.collab.netInspector.visible().map((n) => n.pads));
    const sortedDown = byPads.every((v, i) => i === 0 || byPads[i - 1] >= v);
    target = await ev(alice, () => window.sharedcopper.collab.netInspector.visible().find((n) => n.pads >= 2 && !n.name.includes("/") && n.name !== "GND")?.name);
    await A.locator("#net-inspector input").first().fill(target);
    const filtered = await shownNets(alice);
    await A.locator("#net-inspector input").first().fill("");
    await A.locator('#net-inspector [data-option="group"]').click();
    const groups = await A.locator("#net-inspector .net-group").count();
    await A.locator('#net-inspector [data-option="group"]').click();
    step({ name: "N1 Net Inspector lists the nets; a column sorts; the filter narrows; grouping by net class", ...checked({ listed: all.length > 10, sortedDown, filtered: filtered.includes(target) && filtered.length < all.length, grouped: groups >= 1 }), nets: all.length, target, filtered: filtered.length, groups });
  }

  // N2 a row highlights its net
  {
    await A.locator(`#net-inspector .net-row[data-net="${target}"] td.net-text`).first().click();
    await A.waitForTimeout(300);
    const on = await ev(alice, () => window.sharedcopper.collab.view.highlightedNet);
    const code = await ev(alice, (n) => window.sharedcopper.collab.netInspector.nets.find((x) => x.name === n).code, target);
    await A.locator(`#net-inspector .net-row[data-net="${target}"] td.net-text`).first().click();
    await A.waitForTimeout(300);
    const off = await ev(alice, () => window.sharedcopper.collab.view.highlightedNet);
    step({ name: "N2 a row highlights its net, again clears it", ...checked({ on: on === code && code > 0, off: !off }), on, off, code });
  }

  // N3 Rename Net
  const renamed = "SC_RENAMED";
  {
    await menu(bob, "Net Inspector", "net-inspector");
    await settled([alice, bob]);
    const s0 = await seqOf(alice);
    await rowMenu(alice, target, "Rename Net…");
    const entry = A.locator("#net-inspector .net-edit input");
    await entry.fill(renamed);
    await A.locator('#net-inspector .net-edit button:text-is("Rename")').click();
    await nextSeq(alice, s0);
    await settled([alice, bob]);
    const groups = await editsSince(alice, s0);
    const bobHas = await waitNet(bob, renamed, true);
    const bobOld = await ev(bob, (n) => window.sharedcopper.collab.netInspector.nets.some((x) => x.name === n), target);
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await settled([alice, bob]);
    const back = await waitNet(bob, target, true);
    const gone = await waitNet(bob, renamed, false);
    step({ name: "N3 Rename Net: one group; Bob lists the new name; Alice's undo restores it", ...checked({ oneGroup: groups === 1, bobHas, bobOldGone: !bobOld, back, gone }), groups });
  }

  // N4 a name in use
  {
    await rowMenu(alice, target, "Rename Net…");
    await A.locator("#net-inspector .net-edit input").fill("GND");
    await A.locator('#net-inspector .net-edit button:text-is("Rename")').click();
    await A.waitForTimeout(300);
    const st = await status(alice, "net-inspector");
    const last = await ev(alice, () => window.sharedcopper.collab.netInspector.last);
    await A.locator('#net-inspector .net-edit button:text-is("Cancel")').click();
    step({ name: "N4 a name in use is refused with KiCad's message", ...checked({ refused: last?.ok === false, message: st === "Net name 'GND' is already in use." }), st });
  }

  // N5 Delete Net asks inline, Bob's list loses it, undone
  {
    const s0 = await seqOf(alice);
    await rowMenu(alice, target, "Delete Net");
    const question = await A.locator("#net-inspector .net-edit .dlg-note").textContent();
    await A.locator('#net-inspector .net-edit button:text-is("Delete")').click();
    await nextSeq(alice, s0);
    await settled([alice, bob]);
    const bobLost = await waitNet(bob, target, false);
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await settled([alice, bob]);
    const back = await waitNet(bob, target, true);
    step({ name: "N5 Delete Net asks inline; Bob's list loses it; undone", ...checked({ asked: question === `Net '${target}' is in use. Delete anyway?`, bobLost, back }), question });
  }

  // N6 Select All Items on Net
  {
    await ev(alice, () => window.sharedcopper.collab.tool.select([]));
    await rowMenu(alice, target, "Select All Items on Net");
    await A.waitForTimeout(400);
    const sel = await selection(alice);
    step({ name: "N6 Select All Items on Net selects the net's items", ...checked({ items: sel.length >= 2 }), items: sel.length });
  }
  await A.locator("#net-inspector").screenshot({ path: join(out, "net-inspector.png") });
  await A.locator("#board-find").screenshot({ path: join(out, "find.png") });

  // P1 phone width
  {
    const phone = await open("Phone", board.url, { width: 390, height: 844 }, true);
    await ev(phone, () => window.sharedcopper.collab.find.show());
    await ev(phone, () => window.sharedcopper.collab.netInspector.show());
    await phone.page.waitForTimeout(400);
    const fit = await ev(phone, () => {
      const d = document.documentElement;
      const r = ["board-find", "net-inspector"].map((id) => document.getElementById(id).getBoundingClientRect());
      return { client: d.clientWidth, scroll: d.scrollWidth, left: Math.min(...r.map((x) => x.left)), right: Math.max(...r.map((x) => x.right)) };
    });
    await phone.page.locator("#net-inspector").screenshot({ path: join(out, "net-inspector-phone.png") });
    step({ name: "P1 phone width (390 px): both cards fit", ...checked({ fits: fit.scroll <= fit.client && fit.left >= 0 && fit.right <= fit.client + 1 }), fit });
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
