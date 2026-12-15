// SPDX-License-Identifier: AGPL-3.0-or-later
// M11 f3 end to end: pcbnew's Board Statistics and inspection reports (app/src/collab/board-stats.ts,
// inspect-report.ts) on KiCad's code in the core (core-harness/src/pcb_inspect.h), two pages on one board.
//
//   S1  the ⋯ menu's Board Statistics lists the dialog's tables; an option recomputes; the figures follow Bob's edit
//   S2  Generate Report File… downloads KiCad's text report
//   C1  Clearance Resolution with two pads selected: the Clearance Report with the resolved clearance
//   C2  Clearance Resolution with nothing selected picks the first and second items as they are selected
//   K1  Constraints Resolution with a track selected: the Constraints Report's pages, the track width resolved
//   D1  a custom rule's DRC violation: the row's Constraints Resolution opens the Violation Report naming the rule;
//       its "Show design rules." link opens Board Setup's Custom Rules
//   P1  phone width (390 px): both cards fit
//
//   node inspect.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                    --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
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
const port = Number(opt("port", "8803"));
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
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  await page.goto(`${base}${path}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.boardStats, null, { timeout: 180000 });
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
const menu = async (p, label) => {
  await p.page.locator("#doc-menu-btn").click();
  await p.page.getByRole("menuitem", { name: label, exact: true }).click();
};
/** The report card's text (the page shown). */
const reportText = (p) => p.page.locator("#inspect-report .report-body").innerText();
const reportTitle = (p) => p.page.locator("#inspect-report-title").textContent();
/** Forget the last report, so waitReport() waits for the next. */
const clearReport = (p) => ev(p, () => (window.sharedcopper.collab.inspectReport.report = null));
const waitReport = (p) =>
  p.page.waitForFunction(() => window.sharedcopper.collab.inspectReport.report?.pages?.length > 0, null, { timeout: 30000 });
/** Two pads of one footprint on different nets (board.v1.List's pads, ItemInfo's nets). */
async function padsOfTwoNets(p) {
  return ev(p, async () => {
    const c = window.sharedcopper.collab;
    const { items } = await c.client.request("sharedcopper.board.v1.List", { class: "PAD", limit: 400 });
    const byFootprint = new Map();
    for (const pad of items) {
      const info = (await c.client.request("sharedcopper.edit.v1.ItemInfo", { kiid: pad.kiid })).info;
      if (!info?.net || info.net.startsWith("unconnected")) continue;
      const seen = byFootprint.get(pad.parent) ?? [];
      const other = seen.find((x) => x.net !== info.net);
      if (other) return [other.kiid, pad.kiid];
      byFootprint.set(pad.parent, [...seen, { kiid: pad.kiid, net: info.net }]);
    }
    return [];
  });
}
async function trackOf(p) {
  return ev(p, async () => {
    const c = window.sharedcopper.collab;
    for (const n of (await c.client.request("sharedcopper.pcbnets.v1.List", {})).nets) {
      if (!n.trackLength) continue;
      c.tool.adopt(await c.client.request("sharedcopper.pcbfind.v1.Show", { net: n.name }));
      await c.tool.published;
      const t = c.tool.selectedItems.find((i) => i.class === "PCB_TRACK");
      if (t) {
        c.tool.select([]);
        return t.kiid;
      }
    }
    return null;
  });
}

try {
  const f = new FormData();
  f.append("pcb", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pcb`))]), `${BOARD}.kicad_pcb`);
  f.append("pro", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
  f.append("title", "Inspect");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const board = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(board)}`);
  const alice = await open("Alice", board.url);
  const bob = await open("Bob", board.url);
  const A = alice.page;

  // S1 Board Statistics
  {
    await menu(alice, "Board Statistics");
    await A.locator("#board-stats").waitFor({ state: "visible", timeout: 10000 });
    await A.waitForFunction(() => window.sharedcopper.collab.boardStats.stats, null, { timeout: 30000 });
    const s = await ev(alice, () => window.sharedcopper.collab.boardStats.stats);
    const tables = await A.locator("#board-stats .stats-general .stats-table").count();
    const drillRows = await A.locator("#board-stats .stats-drills tbody tr").count();
    const total = s.components.at(-1);
    // (Exclude footprints with no pads: a recompute with the option)
    await A.locator('#board-stats [data-option="excludeNoPads"]').click();
    await A.waitForFunction((t) => window.sharedcopper.collab.boardStats.options.excludeNoPads && window.sharedcopper.collab.boardStats.stats.components.at(-1).total <= t, total.total, { timeout: 30000 });
    await A.locator('#board-stats [data-option="excludeNoPads"]').click();
    // (Bob deletes a footprint: Alice's figures follow)
    const fp = await ev(bob, async () => {
      const c = window.sharedcopper.collab;
      const hits = (await c.client.request("sharedcopper.pcbfind.v1.Find", { find: "R", values: false, texts: false, markers: false, nets: false })).hits;
      return hits[0]?.kiid ?? null;
    });
    let followed = null;
    if (fp) {
      await ev(bob, (k) => window.sharedcopper.collab.tool.select([k]), fp);
      await bob.page.waitForFunction(() => window.sharedcopper.collab.tool.selectedItems.length === 1, null, { timeout: 10000 });
      await bob.page.locator("#delete").click();
      await settled([alice, bob]);
      followed = await A.waitForFunction((n) => window.sharedcopper.collab.boardStats.stats.components.at(-1).total === n - 1, total.total, { timeout: 30000 }).then(
        () => true,
        () => false,
      );
      await ev(bob, () => window.sharedcopper.collab.session.undo());
      await settled([alice, bob]);
    }
    await A.locator("#board-stats").screenshot({ path: join(out, "board-stats.png") });
    step({
      name: "S1 Board Statistics lists the dialog's tables; an option recomputes; the figures follow Bob's edit",
      ...checked({ ok: s.ok === true, tables: tables === 4, components: total.title === "Total:" && total.total > 0, drills: drillRows === s.drills.length && drillRows > 0, footprint: fp !== null, followed }),
      total,
      drills: s.drills.length,
    });
  }

  // S2 Generate Report File…
  {
    const [download] = await Promise.all([A.waitForEvent("download", { timeout: 15000 }), A.locator('#board-stats button:text-is("Generate Report File…")').click()]);
    const path = join(out, download.suggestedFilename());
    await download.saveAs(path);
    const text = await readFile(path, "utf8");
    step({
      name: "S2 Generate Report File… downloads KiCad's text report",
      ...checked({ name: download.suggestedFilename() === `${BOARD}_report.txt`, text: text.startsWith("PCB statistics report") }),
      file: download.suggestedFilename(),
      head: text.slice(0, 80),
    });
  }

  // C1 Clearance Resolution with two pads selected
  let pads = [];
  {
    pads = await padsOfTwoNets(alice);
    await ev(alice, (k) => window.sharedcopper.collab.tool.select(k), pads);
    const two = await A.waitForFunction(() => window.sharedcopper.collab.tool.selectedItems.length === 2, null, { timeout: 10000 }).then(
      () => true,
      () => false,
    );
    if (!two) {
      const why = await ev(alice, () => ({ selection: window.sharedcopper.collab.tool.selection, items: window.sharedcopper.collab.tool.selectedItems.map((i) => i.class) }));
      throw new Error(`two pads not selected: pads ${JSON.stringify(pads)}, ${JSON.stringify(why)}`);
    }
    await clearReport(alice);
    await menu(alice, "Clearance Resolution");
    await waitReport(alice);
    const title = await reportTitle(alice);
    const text = await reportText(alice);
    await A.locator("#inspect-report").screenshot({ path: join(out, "clearance-report.png") });
    step({
      name: "C1 Clearance Resolution with two pads selected: the Clearance Report",
      ...checked({ pads: pads.length === 2, title: title === "Clearance Report", resolved: /Resolved min clearance: [\d.]+ mm\./.test(text), heading: text.includes("Clearance resolution for:") }),
      title,
      text: text.slice(0, 600),
    });
  }

  // C2 picking
  {
    await ev(alice, () => window.sharedcopper.collab.tool.select([]));
    await A.waitForFunction(() => window.sharedcopper.collab.tool.selectedItems.length === 0, null, { timeout: 10000 });
    await clearReport(alice);
    await menu(alice, "Clearance Resolution");
    const first = await A.locator("#inspect-report [role='status']").textContent();
    await ev(alice, (k) => window.sharedcopper.collab.tool.select([k]), pads[0]);
    await A.waitForFunction(() => document.querySelector("#inspect-report [role='status']").textContent.startsWith("Select second"), null, { timeout: 10000 });
    await ev(alice, (k) => window.sharedcopper.collab.tool.select([k]), pads[1]);
    await waitReport(alice);
    const text = await reportText(alice);
    step({
      name: "C2 Clearance Resolution with nothing selected picks the first and second items as they are selected",
      ...checked({ prompt: first === "Select first item for clearance resolution...", resolved: text.includes("Resolved min clearance") }),
      first,
    });
  }

  // K1 Constraints Resolution with a track selected
  {
    const track = await trackOf(alice);
    await ev(alice, (k) => window.sharedcopper.collab.tool.select([k]), track);
    await A.waitForFunction(() => window.sharedcopper.collab.tool.selectedItems.length === 1, null, { timeout: 10000 });
    await clearReport(alice);
    await menu(alice, "Constraints Resolution");
    await waitReport(alice);
    const pages = await ev(alice, () => window.sharedcopper.collab.inspectReport.report.pages.map((p) => p.title));
    const title = await reportTitle(alice);
    await A.locator("#inspect-report .report-tab", { hasText: "Track Width" }).click();
    const text = await reportText(alice);
    await A.locator("#inspect-report").screenshot({ path: join(out, "constraints-report.png") });
    step({
      name: "K1 Constraints Resolution with a track selected: the Constraints Report's pages",
      ...checked({ track: !!track, title: title === "Constraints Report", tabs: pages.length > 1 && pages.includes("Track Width"), resolved: text.includes("Resolved width constraints") }),
      pages,
      text: text.slice(0, 400),
    });
  }

  // D1 a custom rule's violation, inspected from the DRC panel
  {
    const rules = "(version 1)\n(rule sc_wide\n  (constraint track_width (min 5mm)))\n";
    await ev(
      alice,
      (text) => window.sharedcopper.collab.session.edit(() => window.sharedcopper.collab.client.request("sharedcopper.boardsetup.v1.Set", { kiid: "design-rules", changes: { "/sharedcopper/design_rules": text } })),
      rules,
    );
    await settled([alice, bob]);
    await A.click("#drc");
    const panel = A.locator("#drc-panel");
    await panel.waitFor({ state: "visible", timeout: 10000 });
    await panel.getByRole("button", { name: "Run DRC", exact: true }).click();
    await A.waitForFunction(() => window.sharedcopper.collab.drcPanel.report?.violations?.some((v) => v.code === "track_width"), null, { timeout: 120000 });
    const v = await ev(alice, () => window.sharedcopper.collab.drcPanel.report.violations.find((x) => x.code === "track_width"));
    await A.locator(`#drc-panel .erc-row[data-key="${v.key}"] .drc-more`).click();
    const entry = A.getByRole("menuitem", { name: "Constraints Resolution" });
    const hasEntry = (await entry.count()) === 1;
    await clearReport(alice);
    await entry.click();
    await waitReport(alice);
    const title = await reportTitle(alice);
    const text = await reportText(alice);
    await A.locator("#inspect-report").screenshot({ path: join(out, "violation-report.png") });
    // (a report whose rules don't compile links to Custom Rules; any report's link opens it)
    const link = A.locator("#inspect-report .link-btn");
    let opened = null;
    if ((await link.count()) > 0) {
      await link.first().click();
      opened = await A.locator("#board-setup").isVisible();
    }
    step({
      name: "D1 a custom rule's violation: the DRC row's Constraints Resolution opens the Violation Report",
      ...checked({ hasEntry, title: title === "Violation Report", rule: text.includes("sc_wide"), resolved: /Resolved width constraints: min 5[.0]* mm/.test(text), link: opened !== false }),
      title,
      text: text.slice(0, 600),
    });
  }

  // P1 phone width
  {
    const phone = await open("Phone", board.url, { width: 390, height: 844 }, true);
    await ev(phone, () => window.sharedcopper.collab.boardStats.show());
    await ev(phone, (k) => window.sharedcopper.collab.inspectReport.clearance(k), pads);
    await phone.page.waitForTimeout(600);
    const fit = await ev(phone, () => {
      const d = document.documentElement;
      const r = ["board-stats", "inspect-report"].map((id) => document.getElementById(id).getBoundingClientRect());
      return { client: d.clientWidth, scroll: d.scrollWidth, left: Math.min(...r.map((x) => x.left)), right: Math.max(...r.map((x) => x.right)) };
    });
    await phone.page.locator("#board-stats").screenshot({ path: join(out, "board-stats-phone.png") });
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
