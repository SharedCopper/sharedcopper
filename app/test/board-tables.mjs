// SPDX-License-Identifier: AGPL-3.0-or-later
// Draw > Board Information, end to end (app/src/collab/board-table-dialogs.ts), with two people on the board of the
// commands' tests: what KiCad makes of a board for its fabrication drawing.
//
//   T1  Drill Chart follows the pointer, a click places it: one edit, on a layer for drawings, which shows now
//   T2  both people's charts count again after either one's edit of the holes, and undo brings the numbers back
//   T3  Drill Chart Properties: units, a heading, the order of the columns, and no column at all
//   T4  Drill Map: on its layer, selected; its properties in the inspector
//   T5  Drill Symbols from the map's menu: a letter, two that look the same, and Save and Select Holes
//   T6  Group Holes By… leads to Board Setup's Drill Chart page
//   T7  Stackup Table and Board Characteristics, Esc while placing, and the stackup table's properties by double-click
//
//   node board-tables.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --out <dir>
//                         [--renderer cairo|webgpu] [--only T1,T2]
import { spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { board, id } from "../../core-harness/test/board-commands-board.mjs";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { editsSince } from "./edits-since.mjs";
import { TEST_ORG, signedIn, testAccount, withTestAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const renderer = opt("renderer", "cairo");
const only = opt("only", "");
const port = Number(opt("port", "8804"));

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const server = spawn(
  process.execPath,
  withTestAccount([opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")]),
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
const step = (name, checks, more = {}) => {
  const failedChecks = Object.keys(checks).filter((k) => checks[k] !== true);
  const ok = !failedChecks.length;
  result.steps.push({ name, ok, failedChecks, ...more });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${failedChecks.join(", ")} ${JSON.stringify(more).slice(0, 1500)}`}`);
};
const wanted = (name) => !only || only.split(",").includes(name);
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
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
const seqOf = (p) => ev(p, () => window.sharedcopper.collab.session.serverSeq);
async function settled(pages) {
  await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.session.settled(20000))));
  const t = Date.now();
  while (Date.now() - t < 20000) {
    const seqs = await Promise.all(pages.map(seqOf));
    if (seqs.every((s) => s === seqs[0])) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}
const status = (p) => p.page.locator("#status").textContent();
const tick = (p) => p.page.waitForTimeout(250);
const request = (p, method, params) => ev(p, ([m, q]) => window.sharedcopper.collab.client.request(m, q), [method, params]);
const selected = (p) => ev(p, () => window.sharedcopper.collab.tool.selectedItems.map((i) => ({ kiid: i.kiid, class: i.class })));
async function select(p, ...kiids) {
  await ev(p, (k) => window.sharedcopper.collab.select(k), kiids);
  await ev(p, () => window.sharedcopper.collab.tool.settledSelection());
}
async function zoomTo(p, x0, y0, across) {
  await ev(
    p,
    async ([x, y, a]) => {
      const st = document.getElementById("stage").getBoundingClientRect();
      await window.sharedcopper.collab.view.setViewport(x * 1e6, y * 1e6, (a * 1e6) / st.width);
    },
    [x0, y0, across],
  );
  await tick(p);
}
const at = (p, x, y) =>
  ev(
    p,
    (q) => {
      const v = window.sharedcopper.collab.view;
      const c = v.worldToCss(q[0] * 1e6, q[1] * 1e6);
      const r = v.canvas.getBoundingClientRect();
      return { x: r.left + c.x, y: r.top + c.y };
    },
    [x, y],
  );
/** What @a act changes, on both pages. */
async function edit(p, act) {
  const s0 = await seqOf(p);
  await act();
  await p.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 15000 });
  await settled([alice, bob]);
}
const undo = (p) => edit(p, () => ev(p, () => window.sharedcopper.collab.session.undo()));

/** Choose @a ids one after another in the Draw menu. */
async function draw(p, ...ids) {
  await p.page.locator("#tool-draw").click();
  for (const i of ids) await p.page.locator(`[role="menu"] [data-id="${i}"]`).last().click();
}
const infoOf = (p, name) => draw(p, "board-tables", name);
/** Move there and click: what follows the pointer is placed. */
async function drop(p, x, y) {
  await p.page.waitForFunction(() => window.sharedcopper.collab.tool.selectedItems.length === 1, null, { timeout: 15000 });
  const q = await at(p, x, y);
  await p.page.mouse.move(q.x, q.y, { steps: 4 });
  await tick(p);
  await p.page.mouse.click(q.x, q.y);
}
/** Every cell of the first item of @a type in the board's file (id, text), as this person has it. */
const cells = (p, type) =>
  ev(
    p,
    async (type) => {
      const { client } = window.sharedcopper.collab;
      const r = await client.request("sharedcopper.board.v1.Save", {});
      const file = new TextDecoder().decode(r.data);
      const from = file.indexOf(`\n\t(${type}`);
      if (from < 0) return null;
      const part = file.slice(from, file.indexOf("\n\t)", from));
      return [...part.matchAll(/\(table_cell "((?:[^"\\]|\\.)*)"[\s\S]*?\(uuid "([^"]+)"\)/g)].map((m) => [m[2], m[1]]);
    },
    type,
  );
const texts = async (p, type) => (await cells(p, type))?.map((c) => c[1]);
const table = (p) => p.page.locator("#board-table-props");
const symbols = (p) => p.page.locator("#drill-symbols");
const okOf = (d) => d.locator('button[type="submit"]');

let alice, bob;
try {
  const f = new FormData();
  const via = (n, x, y, drill) => `(via (at ${x} ${y}) (size ${drill + 0.4}) (drill ${drill}) (layers "F.Cu" "B.Cu") (net 1) (uuid "${id(n)}"))`;
  f.append("pcb", new Blob([board.replace(/\)\s*$/, `${via(600, 90, 90, 0.6)}\n${via(601, 94, 90, 0.6)}\n${via(602, 98, 90, 1)}\n)`)]), "tables.kicad_pcb");
  f.append("pro", new Blob(['{ "meta": { "filename": "tables.kicad_pro", "version": 3 } }']), "tables.kicad_pro");
  f.append("title", "Board tables");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const made = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(made)}`);
  [alice, bob] = await Promise.all([open("Alice", made.url), open("Bob", made.url)]);
  const A = alice.page;
  await zoomTo(alice, 0, 20, 230);
  const layer = (p, name) => ev(p, (n) => window.sharedcopper.collab.view.layers.find((l) => (l.canonical ?? l.name) === n)?.visible, name);

  {
    // (the others need it)
    await ev(alice, () => document.querySelector('#layers input[data-layer]') && window.sharedcopper.collab.view.layers.find((l) => (l.canonical ?? l.name) === "Dwgs.User" || l.canonical === "User.Drawings"));
    const name = await ev(alice, () => window.sharedcopper.collab.view.layers.map((l) => l.canonical ?? l.name).find((n) => n === "Dwgs.User" || n === "User.Drawings"));
    const box = A.locator(`input[data-layer="${await ev(alice, (n) => window.sharedcopper.collab.view.layers.find((l) => (l.canonical ?? l.name) === n).id, name)}"]`);
    if (await box.isChecked()) await box.uncheck();
    const hidden = (await layer(alice, name)) === false;
    await infoOf(alice, "board-table:drillChart");
    await A.waitForFunction(() => /Placing the drill chart/.test(document.querySelector("#status").textContent), null, { timeout: 15000 }).catch(() => {});
    const placing = await status(alice);
    await shot(alice, "placing");
    const s0 = await seqOf(alice);
    await edit(alice, () => drop(alice, 40, 105));
    const [a, b] = [await cells(alice, "drill_chart"), await cells(bob, "drill_chart")];
    if (wanted("T1"))
      step(
        "T1 a drill chart follows the pointer, and a click places it: one edit, on a layer for drawings that shows now",
        { hidden, placing: /click to place/.test(placing), oneEdit: (await editsSince(alice, s0)) === 1, shows: await layer(alice, name), box: await box.isChecked(), same: a?.length > 10 && same(a, b), selected: (await selected(alice))[0]?.class === "PCB_DRILL_CHART", said: /^Placed the drill chart/.test(await status(alice)) },
        { placing, a, b, name },
      );
    await shot(alice, "chart");
  }
  const chart = (await selected(alice))[0]?.kiid;

  if (wanted("T2")) {
    const before = await texts(alice, "drill_chart");
    await select(bob, id(602));
    await edit(bob, () => bob.page.keyboard.press("Delete"));
    const [a, b] = [await cells(alice, "drill_chart"), await cells(bob, "drill_chart")];
    await undo(bob);
    const back = await texts(alice, "drill_chart");
    step(
      "T2 both charts count again after an edit, with the same cells, and undo brings the numbers back",
      { fewer: a.length < before.length, same: same(a, b), back: same(back, before) },
      { before, a, back },
    );
  }

  if (wanted("T3")) {
    await select(alice, chart);
    await A.keyboard.press("e");
    const d = table(alice);
    await d.waitFor({ state: "visible" });
    const title = await d.locator("h3").textContent();
    await shot(alice, "chart-properties");
    await d.getByRole("radio", { name: "mils" }).click();
    const names = () => d.locator(".bt-columns .switch").evaluateAll((els) => els.map((e) => e.dataset.column));
    const order = await names();
    await d.locator(`[data-key="${order[1]}:up"]`).click();
    const moved = await names();
    const focus = await ev(alice, () => document.activeElement?.dataset.key ?? null);
    await d.locator(".bt-columns input").first().fill("DRILL");
    await edit(alice, () => okOf(d).click());
    const now = await texts(alice, "drill_chart");
    const shared = same(await cells(alice, "drill_chart"), await cells(bob, "drill_chart"));
    // none at all
    await A.keyboard.press("e");
    await d.waitFor({ state: "visible" });
    const switches = d.locator('.bt-columns .switch[aria-checked="true"]');
    while (await switches.count()) await switches.first().click();
    await okOf(d).click();
    const refused = await d.locator(".dlg-error").textContent();
    await d.getByRole("button", { name: "Cancel" }).click();
    await undo(alice);
    step(
      "T3 Drill Chart Properties: units, a heading, the columns' order; a table keeps a column",
      { title: title === "Drill Chart Properties", moved: moved[0] === order[1] && moved[1] === order[0], focus: focus === `${order[1]}:down`, heading: now[0] === "DRILL", units: now.some((t) => /mil/.test(t)), shared, refused: refused === "Show at least one column." },
      { title, order, moved, focus, now, refused },
    );
  }

  let map = null;
  {
    const s0 = await seqOf(alice);
    await edit(alice, () => infoOf(alice, "drill-map"));
    await A.waitForFunction(() => window.sharedcopper.collab.tool.selectedItems[0]?.class === "PCB_DRILL_MAP", null, { timeout: 15000 }).catch(() => {});
    map = (await selected(alice))[0];
    await tick(alice);
    const props = await request(alice, "sharedcopper.edit.v1.Properties", { kiids: [map.kiid] });
    const panel = await A.locator("#properties, #item-properties, .item-props").allTextContents();
    await shot(alice, "map");
    if (wanted("T4"))
      step(
        "T4 a drill map is one edit, selected, with its symbol size in the properties",
        { oneEdit: (await editsSince(alice, s0)) === 1, selected: map?.class === "PCB_DRILL_MAP", said: /^Drill map added on /.test(await status(alice)), size: JSON.stringify(props).includes("Symbol Size") },
        { map, status: await status(alice), panel: panel.map((t) => t.slice(0, 300)) },
      );
  }

  if (wanted("T5")) {
    const d = symbols(alice);
    await infoOf(alice, "drill-symbols");
    await d.waitFor({ state: "visible" });
    const rows = d.locator(".ds-row");
    const n = await rows.count();
    const sizes = await rows.locator("b").allTextContents();
    await shot(alice, "symbols");
    await rows.nth(1).click();
    await d.getByRole("radio", { name: "Letter" }).click();
    await okOf(d).click();
    const empty = await d.locator(".dlg-error").textContent();
    const letter = d.locator('[data-control="letter"]');
    await letter.focus();
    await A.keyboard.type("Q");
    const typed = await letter.inputValue();
    await d.locator('[data-control="description"]').focus();
    await A.keyboard.type("Test points");
    await rows.nth(0).click();
    await d.getByRole("radio", { name: "Letter" }).click();
    await d.locator('[data-control="letter"]').focus();
    await A.keyboard.type("Q");
    const twin = await d.locator(".ds-same").allTextContents();
    await A.keyboard.press("Backspace");
    await A.keyboard.type("R");
    const none = await d.locator(".ds-same").count();
    await shot(alice, "symbols-letters");
    await rows.nth(1).click();
    const button = d.getByRole("button", { name: "Save and Select Holes" });
    await edit(alice, () => button.click());
    await d.waitFor({ state: "hidden" });
    const holes = (await selected(alice)).map((i) => i.kiid);
    const [a, b] = [await cells(alice, "drill_chart"), await cells(bob, "drill_chart")];
    await shot(alice, "letters");
    step(
      "T5 Drill Symbols: letters, two that look the same, and Save and Select Holes",
      {
        rows: n === 3, sizes: sizes.every((t) => / mm$/.test(t)), empty: /one to three characters/.test(empty), typed: typed === "Q",
        twin: twin.length === 2 && twin.every((t) => /^Same symbol as .*\. Choose another mark\.$/.test(t)), none: none === 0,
        holes: same([...holes].sort(), [id(600), id(601)]), chart: a.some((c) => c[1] === "Q") && a.some((c) => c[1] === "R"), same: same(a, b),
      },
      { n, sizes, empty, typed, twin, holes, a },
    );
    await undo(alice);
  }

  if (wanted("T6")) {
    await select(alice, chart);
    await A.keyboard.press("e");
    await table(alice).getByRole("button", { name: "Group Holes By…" }).click();
    await A.waitForSelector("#board-setup:not([hidden])", { timeout: 15000 }).catch(() => {});
    const page = await ev(alice, () => window.sharedcopper.collab.boardSetup.page);
    step("T6 Group Holes By… opens Board Setup's Drill Chart page", { page: page === "board-drill-chart", closed: !(await table(alice).isVisible()) }, { page });
    await ev(alice, () => window.sharedcopper.collab.boardSetup.hide());
  }

  if (wanted("T7")) {
    await A.evaluate(() => document.activeElement?.blur());
    await infoOf(alice, "board-table:stackup");
    await A.waitForFunction(() => window.sharedcopper.collab.tool.selectedItems[0]?.class === "PCB_STACKUP_TABLE", null, { timeout: 15000 });
    await A.keyboard.press("Escape");
    await tick(alice);
    const canceled = (await cells(alice, "stackup_table")) === null;
    await infoOf(alice, "board-table:stackup");
    await A.waitForFunction(() => window.sharedcopper.collab.tool.selectedItems[0]?.class === "PCB_STACKUP_TABLE", null, { timeout: 15000 });
    await edit(alice, () => drop(alice, 60, 125));
    const stackup = (await selected(alice))[0];
    const [a, b] = [await cells(alice, "stackup_table"), await cells(bob, "stackup_table")];
    await infoOf(alice, "board-table:characteristics");
    await A.waitForFunction(() => window.sharedcopper.collab.tool.selectedItems[0]?.class === "PCB_TABLE", null, { timeout: 15000 });
    await edit(alice, () => drop(alice, 60, 165));
    const plain = await texts(alice, "table\n");
    await zoomTo(alice, 0, 60, 230);
    await shot(alice, "tables");
    await select(alice, stackup.kiid);
    await A.keyboard.press("e");
    await table(alice).waitFor({ state: "visible" });
    const title = await table(alice).locator("h3").textContent();
    await shot(alice, "stackup-properties");
    await A.keyboard.press("Escape");
    step(
      "T7 a stackup table and the board's characteristics; Esc places nothing",
      { canceled, stackup: a?.some((c) => /Cu/.test(c[1])), same: same(a, b), plain: plain?.some((t) => /BOARD CHARACTERISTICS|Copper Layer Count/i.test(t)), title: title === "Stackup Table Properties" },
      { a, plain, title },
    );
  }
} catch (e) {
  step("exception", { none: false }, { error: String(e?.stack || e) });
  let i = 0;
  for (const p of live) await p.screenshot({ path: join(out, `exception-${i++}.png`) }).catch(() => {});
}

if (logs.length) step("no page errors", { none: false }, { logs: logs.slice(0, 20) });
result.serverLog = serverLog.join("").split("\n").slice(-80);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
await browser.close();
server.kill("SIGTERM");
const failed = result.steps.filter((s) => !s.ok);
console.error(`${result.steps.length - failed.length}/${result.steps.length} steps passed (${renderer})`);
process.exit(failed.length ? 1 : 0);
