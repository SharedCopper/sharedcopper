// SPDX-License-Identifier: AGPL-3.0-or-later
// M11 f1 end to end: pcbnew's Design Rules Checker (app/src/collab/drc-panel.ts) on KiCad's code in the core
// (core-harness/src/pcb_drc.h), with the document server (data dir) and headless Chromium pages (Alice, Bob) on
// KiCad's complex_hierarchy board alone.
//   R1  the DRC button opens the panel; Run DRC finds violations in the browser, with markers on the board, and
//       lists them by tab (the counts on the tabs, the chips filter by severity); KiCad's own libraries are there,
//       fetched for it, so only the footprints of the demo's own library are flagged as from one that isn't
//   R2  choosing a violation centres the view on its marker and selects its items
//   X1  Exclude with comment… (the row's ⋯ menu): one group; Bob's DRC finds it excluded with the comment
//   X2  Bob removes the exclusion: Alice's list follows; Bob's undo puts it back
//   S1  Ignore all '<check>' violations: the check is on Ignored Tests, its rows gone on both; undone
//   V1  Run on Server: both pages show the server's report, the exclusion included
//   W1  Save Report: KiCad's text report and JSON report download
//   D1  Delete All Markers: the lists empty, the markers gone
//   P1  phone width (390 px): the panel fits
//
//   node drc.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                --fplib <dir> --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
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
const port = Number(opt("port", "8797"));
const serverPath = opt("server");
const BOARD = "complex_hierarchy";

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--fplib", opt("fplib"), "--port", String(port), "--data", join(out, "data")]),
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
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.drcPanel, null, { timeout: 180000 });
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
/** @a p's report as the panel shows it, in brief. */
const reportOf = (p) =>
  ev(p, () => {
    const d = window.sharedcopper.collab.drcPanel;
    const r = d.report;
    if (!r) return null;
    return {
      ok: r.ok,
      errors: r.errors,
      warnings: r.warnings,
      excluded: r.excluded,
      violations: r.violations.map((v) => ({ key: v.key, code: v.code, description: v.description, excluded: v.excluded, comment: v.comment, severity: v.severity })),
      unconnected: r.unconnected.length,
      ignored: r.ignored.map((t) => t.code),
      source: d.source,
    };
  });
/** The panel's rows on @a p's current tab. */
const rows = (p) => p.page.locator("#drc-panel .erc-row");
/** Open @a key's row menu on @a p and choose the entry whose label starts with @a label. */
const rowMenu = async (p, key, label) => {
  await p.page.locator(`#drc-panel .erc-row[data-key="${key}"] .drc-more`).click();
  const item = p.page.getByRole("menuitem").filter({ hasText: label }).first();
  await item.waitFor({ state: "visible", timeout: 10000 });
  await item.click();
};
/** Wait until @a p's report has @a key excluded (or not). */
const waitExcluded = (p, key, excluded) =>
  p.page
    .waitForFunction(([k, e]) => window.sharedcopper.collab.drcPanel.report?.violations.find((v) => v.key === k)?.excluded === e, [key, excluded], { timeout: 30000 })
    .catch(() => {});

try {
  const f = new FormData();
  // (the demo's footprints are all in its project's own library, which a board alone doesn't have: some go back to KiCad's)
  const official = { R_Axial: "Resistor_THT", C_Disc: "Capacitor_THT", D_DO: "Diode_THT" };
  const pcb = (await readFile(join(demos, BOARD, `${BOARD}.kicad_pcb`), "utf8")).replace(/\(footprint "complex_hierarchy:(R_Axial|C_Disc|D_DO)/g, (_, name) => `(footprint "${official[name]}:${name}`);
  f.append("pcb", new Blob([pcb]), `${BOARD}.kicad_pcb`);
  f.append("pro", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
  f.append("title", "DRC");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const board = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(board)}`);
  const alice = await open("Alice", board.url);
  const bob = await open("Bob", board.url);

  /** The libraries that footprints are flagged for as unknown. */
  const missingLibraries = (r) => [...new Set((r?.violations ?? []).map((v) => /does not include the footprint library '?([^']+?)'?\.?$/.exec(v.description)?.[1]).filter(Boolean))].join();

  // R1
  let first;
  {
    await alice.page.click("#drc");
    const panel = alice.page.locator("#drc-panel");
    await panel.waitFor({ state: "visible", timeout: 10000 });
    const t = Date.now();
    await panel.getByRole("button", { name: "Run DRC", exact: true }).click();
    // (Its own run's: the server's automatic one may have been there before)
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drcPanel.source?.where === "page", null, { timeout: 120000 });
    const ms = Date.now() - t;
    first = await reportOf(alice);
    const listed = await rows(alice).count();
    const tab = await panel.getByRole("tab", { name: /^Violations/ }).textContent();
    // (the chips: Errors off hides the errors)
    const errors = first.violations.filter((v) => v.severity === "error" && !v.excluded).length;
    await panel.locator('.chip[data-severity="error"]').click();
    const withoutErrors = await rows(alice).count();
    await panel.locator('.chip[data-severity="error"]').click();
    const status = await panel.locator(".erc-status").textContent();
    await panel.screenshot({ path: join(out, "drc-panel.png") });
    await alice.page.screenshot({ path: join(out, "drc-board.png") });
    step({
      name: "R1 the DRC button opens the panel; Run DRC lists the violations by tab, the chips filter",
      ...checked({
        ok: first?.ok === true,
        some: first?.violations.length > 0,
        listed: listed === first?.violations.length,
        tabCount: tab === `Violations (${first?.violations.length})`,
        chips: withoutErrors === listed - errors,
        inBrowser: status.includes("in the browser"),
        libraries: missingLibraries(first) === BOARD,
      }),
      ms,
      errors: first?.errors,
      warnings: first?.warnings,
      violations: first?.violations.length,
      unconnected: first?.unconnected,
      codes: [...new Set(first?.violations.map((v) => v.code))],
    });
  }

  // R2
  {
    const v0 = await ev(alice, () => window.sharedcopper.collab.drcPanel.report.violations.find((v) => v.items.some((i) => i.description)));
    await alice.page.locator(`#drc-panel .erc-row[data-key="${v0.key}"] .erc-go`).click();
    await alice.page.waitForTimeout(500);
    const at = await ev(alice, () => {
      const c = window.sharedcopper.collab;
      const r = document.getElementById("stage").getBoundingClientRect();
      return { centre: c.view.worldAt(r.width / 2, r.height / 2), selected: c.tool.selectedItems.map((i) => i.kiid) };
    });
    const want = v0.items.filter((i) => i.description).map((i) => i.kiid);
    const near = Math.hypot(at.centre.x - v0.x, at.centre.y - v0.y) < 0.2e6;
    step({
      name: "R2 choosing a violation centres the view on its marker and selects its items",
      ...checked({ near, selected: want.every((k) => at.selected.includes(k)) && at.selected.length === want.length }),
      marker: { x: v0.x, y: v0.y },
      centre: at.centre,
      selected: at.selected,
      want,
    });
  }

  // X1
  let excludedKey;
  {
    const v = first.violations.find((x) => !x.excluded);
    excludedKey = v.key;
    const s0 = await seqOf(alice);
    await rowMenu(alice, v.key, "Exclude with comment");
    const input = alice.page.locator("#drc-panel .erc-comment-input");
    await input.waitFor({ state: "visible", timeout: 10000 });
    await input.fill("Checked by hand");
    await input.press("Enter");
    await nextSeq(alice, s0);
    await settled([alice, bob]);
    const one = (await editsSince(bob, s0)) === 1;
    const mine = await reportOf(alice);
    await bob.page.click("#drc");
    await bob.page.locator("#drc-panel").getByRole("button", { name: "Run DRC", exact: true }).click();
    await bob.page.waitForFunction(() => window.sharedcopper.collab.drcPanel.report, null, { timeout: 120000 });
    const theirs = await reportOf(bob);
    const row = bob.page.locator(`#drc-panel .erc-row[data-key="${v.key}"]`);
    const comment = await row.locator(".erc-comment").textContent();
    step({
      name: "X1 Exclude with comment: one group; Bob's DRC finds it excluded with the comment",
      ...checked({
        one,
        mine: mine.violations.find((x) => x.key === v.key)?.excluded === true && mine.excluded === first.excluded + 1,
        theirs: theirs.violations.find((x) => x.key === v.key)?.excluded === true,
        theirComment: theirs.violations.find((x) => x.key === v.key)?.comment === "Checked by hand",
        shown: comment === "Checked by hand",
        excludedClass: await row.evaluate((e) => e.classList.contains("erc-excluded")),
      }),
      key: v.key,
      code: v.code,
    });
  }

  // X2
  {
    const s0 = await seqOf(bob);
    await rowMenu(bob, excludedKey, "Remove exclusion");
    await nextSeq(bob, s0);
    await settled([alice, bob]);
    await waitExcluded(alice, excludedKey, false);
    const included = (await reportOf(alice)).violations.find((v) => v.key === excludedKey)?.excluded === false;
    const s1 = await seqOf(bob);
    await ev(bob, () => window.sharedcopper.collab.session.undo());
    await nextSeq(bob, s1);
    await settled([alice, bob]);
    await waitExcluded(alice, excludedKey, true);
    const back = (await reportOf(alice)).violations.find((v) => v.key === excludedKey);
    step({
      name: "X2 Bob removes the exclusion: Alice's list follows; Bob's undo puts it back",
      ...checked({ included, back: back?.excluded === true, comment: back?.comment === "Checked by hand" }),
    });
  }

  // S1
  {
    const r0 = await reportOf(alice);
    const code = r0.violations.find((v) => !v.excluded && v.key !== excludedKey)?.code;
    const v = r0.violations.find((x) => x.code === code);
    const s0 = await seqOf(alice);
    await rowMenu(alice, v.key, "Ignore all");
    await nextSeq(alice, s0);
    await settled([alice, bob]);
    await bob.page
      .waitForFunction((c) => window.sharedcopper.collab.drcPanel.report?.ignored.some((t) => t.code === c), code, { timeout: 30000 })
      .catch(() => {});
    const [a, b] = [await reportOf(alice), await reportOf(bob)];
    await alice.page.locator("#drc-panel").getByRole("tab", { name: /^Ignored Tests/ }).click();
    const listedIgnored = await alice.page.locator(`#drc-panel .drc-ignored[data-code="${code}"]`).count();
    await alice.page.locator("#drc-panel").getByRole("tab", { name: /^Violations/ }).click();
    const s1 = await seqOf(alice);
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await nextSeq(alice, s1);
    await settled([alice, bob]);
    await alice.page.locator("#drc-panel").getByRole("button", { name: "Run DRC", exact: true }).click();
    await alice.page
      .waitForFunction(
        (c) => {
          const r = window.sharedcopper.collab.drcPanel.report;
          return r && !r.ignored.some((t) => t.code === c) && r.violations.some((v) => v.code === c);
        },
        code,
        { timeout: 120000 },
      )
      .catch(() => {});
    const undone = await reportOf(alice);
    step({
      name: "S1 Ignore all of a check: on Ignored Tests, its rows gone on both; undone",
      ...checked({
        ignoredA: a.ignored.includes(code) && !a.violations.some((x) => x.code === code),
        ignoredB: b.ignored.includes(code) && !b.violations.some((x) => x.code === code),
        listedIgnored: listedIgnored === 1,
        undone: !undone.ignored.includes(code) && undone.violations.filter((x) => x.code === code).length === r0.violations.filter((x) => x.code === code).length,
      }),
      code,
    });
  }

  // V1
  {
    const seq = await seqOf(bob);
    await bob.page.locator("#drc-panel").getByRole("button", { name: "Run on Server" }).click();
    const fromServer = (p) => p.page.waitForFunction((s) => window.sharedcopper.collab.drcPanel.source?.where === "server" && window.sharedcopper.collab.drcPanel.source.seq === s, seq, { timeout: 180000 });
    await Promise.all([fromServer(alice), fromServer(bob)]);
    const [a, b, local] = [await reportOf(alice), await reportOf(bob), first];
    const status = await alice.page.locator("#drc-panel .erc-status").textContent();
    await alice.page.locator("#drc-panel").screenshot({ path: join(out, "drc-server.png") });
    step({
      name: "V1 Run on Server: both pages show the server's report, the exclusion included",
      ...checked({
        same: JSON.stringify(a.violations) === JSON.stringify(b.violations),
        asLocal: a.violations.length === local.violations.length,
        libraries: missingLibraries(a) === BOARD,
        excluded: a.violations.find((v) => v.key === excludedKey)?.excluded === true,
        status: status.includes("on the server"),
      }),
      violations: a.violations.length,
      excluded: a.excluded,
    });
  }

  // W1
  {
    const panel = alice.page.locator("#drc-panel");
    const saveAs = async (label) => {
      const [download] = await Promise.all([
        alice.page.waitForEvent("download", { timeout: 30000 }),
        (async () => {
          await panel.getByRole("button", { name: "Save Report…" }).click();
          await alice.page.getByRole("menuitem").filter({ hasText: label }).click();
        })(),
      ]);
      const path = join(out, download.suggestedFilename());
      await download.saveAs(path);
      return { name: download.suggestedFilename(), text: await readFile(path, "utf8") };
    };
    const text = await saveAs("Text report");
    const json = await saveAs("JSON report");
    let parsed = null;
    try {
      parsed = JSON.parse(json.text);
    } catch {}
    step({
      name: "W1 Save Report: KiCad's text and JSON reports download",
      ...checked({
        text: text.name === "drc-report.rpt" && text.text.includes("** Drc report for ") && text.text.includes("Checked by hand"),
        json: json.name === "drc-report.json" && Array.isArray(parsed?.violations),
      }),
    });
  }

  // D1
  {
    await alice.page.locator("#drc-panel").getByRole("button", { name: "Delete All Markers" }).click();
    await alice.page.waitForFunction(() => !window.sharedcopper.collab.drcPanel.report, null, { timeout: 10000 });
    const left = JSON.parse(await ev(alice, () => window.sharedcopper.collab.client.request("sharedcopper.pcbdrc.v1.Report", {}).then((r) => JSON.stringify(r))));
    step({
      name: "D1 Delete All Markers: the list empties, the markers gone",
      ...checked({ rows: (await rows(alice).count()) === 0, markers: left.violations.length === 0 && left.unconnected.length === 0 }),
    });
  }
  await bob.ctx.close();

  // P1
  {
    const phone = await open("Phone", board.url, { width: 390, height: 844 }, true);
    await ev(phone, () => window.sharedcopper.collab.drcPanel.show());
    await ev(phone, () => window.sharedcopper.collab.drcPanel.run());
    await phone.page.waitForTimeout(400);
    const fit = await ev(phone, () => {
      const d = document.documentElement;
      const r = document.getElementById("drc-panel").getBoundingClientRect();
      return { client: d.clientWidth, scroll: d.scrollWidth, left: r.left, right: r.right };
    });
    await phone.page.locator("#drc-panel").screenshot({ path: join(out, "drc-phone.png") });
    step({ name: "P1 phone width (390 px): the panel fits", ...checked({ fits: fit.scroll <= fit.client && fit.left >= 0 && fit.right <= fit.client + 1 }), fit });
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
