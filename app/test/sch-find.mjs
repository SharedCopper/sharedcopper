// SPDX-License-Identifier: AGPL-3.0-or-later
// M10 e end to end: eeschema's Find / Find and Replace, the net navigator and the hierarchy navigator's Rename
// and Edit Page Number (core-harness/src/sch_find.h, app/src/schematic/find-panel.ts) with the document server
// (data dir) and headless Chromium pages (Alice, Bob) on KiCad's complex_hierarchy demo.
//   E1  Ctrl+F opens Find (the text focused); Find shows the first match on its sheet, selected; F3 the next
//   E2  Search the current sheet only: that sheet's matches, KiCad's "Reached end of sheet."
//   E3  Replace: the match shown replaced (one group), the next shown; Bob's copy; undo
//   E4  Replace All: one group, KiCad-style count; Bob finds the new text; undo
//   E5  references replaced only with "Replace matches in reference designators"
//   E6  the net navigator: the nets, a wildcard filter, a net's items by sheet; an item shows its sheet and is
//       selected; the net highlighted
//   E6b Tab and Shift+Tab go through the net's items, over its sheets and around; the Net Navigator marks the one gone to
//   E7  Rename and Edit Page Number of a sub-sheet from the item card (a group each); a bad page number refused
//   E8  phone width (390 px): both panels fit
// Then the project downloaded for KiCad 10.0 is written to <out>/kicad10/ for scripts/compare/sch-v10-check.sh.
//
//   node sch-find.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --fplib <dir> --symlib <dir>
//                     --app <dist> --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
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
const port = Number(opt("port", "8781"));
const serverPath = opt("server");
const { zipSync, unzipSync } = createRequire(serverPath)("fflate");
const PROJECT = "complex_hierarchy";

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

const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--fplib", opt("fplib"), ...(opt("symlib") ? ["--symlib", opt("symlib")] : []), "--app", opt("app"), "--port", String(port), "--data", dataDir]),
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
result.browser = `chromium ${browser.version()}`;
const step = (s) => {
  const ok = s.ok === true; // a check that came out undefined or null fails
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${ok ? "" : " " + JSON.stringify(s).slice(0, 2000)}`);
};
const checked = (checks) => ({ ok: Object.values(checks).every((v) => v === true), failedChecks: Object.keys(checks).filter((k) => checks[k] !== true) });
const logs = [];
let projectId = "";
/** The project's page (the upload's url: /<org>/<repo>). */
let projectUrl = "";

async function open(name, viewport = { width: 1400, height: 900 }, touch = false) {
  const ctx = await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${name} ${m.type()}: ${m.text()}`));
  await page.goto(`${base}${projectUrl}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session && window.sharedcopper.project.setup, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  return { ctx, page, name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const schServer = async () => (await (await fetch(`${base}/api/projects/${projectId}/schematic`)).json());

/** Every page applied the server's latest schematic groups and saves what the server saves. */
async function converge(pages) {
  const t = Date.now();
  let last = null;
  while (Date.now() - t < 30000) {
    await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.project.session.settled(20000))));
    const srv = await schServer();
    const seqs = await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.project.session.serverSeq)));
    if (seqs.every((s) => s === srv.seq)) {
      const sheets = await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.project.save())));
      const agree = sheets.every((f) => JSON.stringify(f) === JSON.stringify(srv.files));
      last = { seq: srv.seq, agree };
      if (agree) return { converged: true, ...last };
    } else last = { seq: srv.seq, seqs };
    await new Promise((r) => setTimeout(r, 200));
  }
  return { converged: false, ...last };
}

const fit = (p, id) => ev(p, (panel) => {
  const d = document.documentElement;
  const r = document.getElementById(panel).getBoundingClientRect();
  return { client: d.clientWidth, scroll: d.scrollWidth, left: r.left, right: r.right };
}, id);
const fits = (f) => f.scroll <= f.client && f.left >= 0 && f.right <= f.client + 1;

const exact = (t) => new RegExp(`^${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

try {
  // Upload complex_hierarchy (board + schematic) as a zip
  const files = await walk(join(demos, PROJECT));
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([p, d]) => [`${PROJECT}/${p}`, d])));
  const form = new FormData();
  form.append("zip", new Blob([zip]), `${PROJECT}.zip`);
  form.append("by", "Alice");
  form.set("org", TEST_ORG);
  const up = await fetch(`${base}/api/projects`, { method: "POST", body: form });
  const meta = await up.json();
  if (!up.ok) throw new Error(`upload failed: ${JSON.stringify(meta)}`);
  projectId = meta.id;
  projectUrl = meta.url;

  const alice = await open("Alice");
  const bob = await open("Bob");
  for (const p of [alice, bob]) await ev(p, () => window.sharedcopper.project.setMode("sch"));

  const findOf = (p) => ev(p, () => {
    const f = window.sharedcopper.project.findPanel;
    return { shown: f.shown, index: f.index, count: f.matches.length, match: f.matches[f.index] ?? null, sheet: window.sharedcopper.project.current()?.path ?? "" };
  });
  const findStatus = (p) => ev(p, () => document.querySelector("#sch-find [role=status]")?.textContent ?? "");
  const option = (p, key) => p.page.locator(`#sch-find [data-option="${key}"]`);
  const setOption = async (p, key, on) => {
    const now = await ev(p, (k) => window.sharedcopper.project.findPanel.options[k] === true, key);
    if (now !== on) await option(p, key).click();
  };
  const field = (p, label) => p.page.locator("#sch-find .entry", { has: p.page.locator("label", { hasText: exact(label) }) }).locator("input");
  const findButton = (p, label) => p.page.locator("#sch-find .dlg-actions button", { hasText: exact(label) });
  const selected = (p) => ev(p, () => window.sharedcopper.project.pane.tools?.selection ?? []);
  const sheetText = (srv) => Object.values(srv.files).join("\n");
  const waitSeq = (p, s) => p.page.waitForFunction((x) => window.sharedcopper.project.session.serverSeq > x, s, { timeout: 30000 });

  // E1 Ctrl+F opens Find with the search text focused; Find shows the first match (its sheet, selected), F3 the next
  {
    await alice.page.locator("#sch-canvas").click({ position: { x: 20, y: 20 } });
    await alice.page.keyboard.press("Control+f");
    await alice.page.waitForFunction(() => window.sharedcopper.project.findPanel.shown, null, { timeout: 10000 });
    const focused = await ev(alice, () => document.activeElement?.closest("#sch-find") !== null && document.activeElement?.tagName === "INPUT");
    await setOption(alice, "wholeWords", true);
    await setOption(alice, "matchCase", true);
    // (the power symbols' values are hidden fields in this demo)
    await setOption(alice, "hiddenFields", true);
    await field(alice, "Search for").fill("GND");
    await findButton(alice, "Find").click();
    await alice.page.waitForFunction(() => window.sharedcopper.project.findPanel.index >= 0, null, { timeout: 30000 });
    const first = await findOf(alice);
    // (the match is selected once its sheet is shown)
    await alice.page.waitForFunction((k) => window.sharedcopper.project.pane.tools?.selection.includes(k), first.match?.kiid, { timeout: 30000 }).catch(() => undefined);
    const sel1 = await selected(alice);
    await alice.page.locator("#sch-canvas").click({ position: { x: 20, y: 20 } });
    await alice.page.keyboard.press("F3");
    await alice.page.waitForFunction((i) => window.sharedcopper.project.findPanel.index !== i, first.index, { timeout: 30000 });
    // (the status follows once the match is shown)
    await alice.page.waitForFunction(() => /^Match \d+ of \d+\.$/.test(document.querySelector("#sch-find [role=status]")?.textContent ?? "") &&
      document.querySelector("#sch-find [role=status]").textContent !== `Match 1 of ${window.sharedcopper.project.findPanel.matches.length}.`, null, { timeout: 30000 }).catch(() => undefined);
    const second = await findOf(alice);
    step({
      name: "E1 Ctrl+F opens Find (the search text focused); Find shows the first match on its sheet and selects it; F3 shows the next",
      ...checked({
        focused,
        found: first.count >= 2 && !!first.match,
        onItsSheet: first.sheet === first.match?.sheet,
        selected: sel1.includes(first.match?.kiid),
        next: second.index === first.index + 1 && second.sheet === second.match?.sheet,
        status: (await findStatus(alice)) === `Match ${second.index + 1} of ${second.count}.`,
      }),
      first,
      second,
    });
  }

  // E2 "Search the current sheet only": only the sheet shown, and KiCad's "Reached end of sheet." at the end
  {
    await setOption(alice, "currentSheetOnly", true);
    await findButton(alice, "Find").click();
    await alice.page.waitForTimeout(300);
    const f = await findOf(alice);
    const onSheet = await ev(alice, () => window.sharedcopper.project.findPanel.matches.every((m) => m.sheet === window.sharedcopper.project.current()?.path));
    let status = "";
    for (let i = 0; i <= f.count; i++) {
      await findButton(alice, "Find").click();
      await alice.page.waitForTimeout(150);
      status = await findStatus(alice);
      if (status === "Reached end of sheet.") break;
    }
    await setOption(alice, "currentSheetOnly", false);
    step({ name: "E2 Search the current sheet only: the matches are the sheet's; at the end KiCad's \"Reached end of sheet.\"", ...checked({ some: f.count >= 1, onSheet, wrapped: status === "Reached end of sheet." }), status });
  }

  // E3 Replace: the match shown is replaced (one group) and the next one shown; Bob's copy has it; undo
  {
    const seq0 = (await schServer()).seq;
    await findButton(alice, "Find").click();
    await alice.page.waitForTimeout(300);
    const shown = (await findOf(alice)).match;
    await field(alice, "Replace with").fill("GNDD");
    await findButton(alice, "Replace").click();
    await waitSeq(alice, seq0);
    const c = await converge([alice, bob]);
    const srv = await schServer();
    const after = await findOf(alice);
    const ops = await ev(alice, () => window.sharedcopper.project.session.lastOps?.map((o) => o.kiid) ?? []);
    await ev(alice, () => window.sharedcopper.project.undo());
    await waitSeq(alice, seq0 + 1);
    const c2 = await converge([alice, bob]);
    step({
      name: "E3 Replace: the match shown is replaced (one group, its item), the next match shown; Bob's copy has it; undo puts it back",
      ...checked({
        converged: c.converged && c2.converged,
        oneGroup: srv.seq === seq0 + 1,
        itsItem: ops.length >= 1 && ops.includes(shown?.kiid),
        replaced: sheetText(srv).includes('"GNDD"'),
        nextShown: !!after.match,
        undone: !sheetText(await schServer()).includes('"GNDD"'),
      }),
      ops,
    });
  }

  // E4 Replace All: every GND power symbol and label becomes GND_A in one group; Bob's Find has them; undo
  {
    const seq0 = (await schServer()).seq;
    const before = (await ev(alice, () => window.sharedcopper.project.findPanel.matches.length));
    await field(alice, "Replace with").fill("GND_A");
    await findButton(alice, "Replace All").click();
    await waitSeq(alice, seq0);
    const c = await converge([alice, bob]);
    const msg = await findStatus(alice);
    const srv = await schServer();
    bob.page.keyboard.press("Escape");
    await ev(bob, () => window.sharedcopper.project.findPanel.show("GND_A"));
    await setOption(bob, "wholeWords", true);
    await setOption(bob, "hiddenFields", true);
    await findButton(bob, "Find").click();
    await bob.page.waitForTimeout(400);
    const bobs = await findOf(bob);
    await ev(alice, () => window.sharedcopper.project.undo());
    await waitSeq(alice, seq0 + 1);
    const c2 = await converge([alice, bob]);
    step({
      name: "E4 Replace All: every match replaced in one group (KiCad's count in the status); Bob finds the new text; undo puts them all back",
      ...checked({
        converged: c.converged && c2.converged,
        oneGroup: srv.seq === seq0 + 1,
        message: /^Replaced \d+ matches\.$/.test(msg),
        bobFinds: bobs.count >= 2 && bobs.count <= before,
        undone: !sheetText(await schServer()).includes('"GND_A"'),
      }),
      msg,
      before,
      bob: bobs.count,
    });
  }

  // E5 references: a reference matches but is only replaced with "Replace matches in reference designators"
  {
    const seq0 = (await schServer()).seq;
    await setOption(alice, "wholeWords", false);
    await setOption(alice, "regex", true);
    await field(alice, "Search for").fill("^R([0-9]+)$");
    await field(alice, "Replace with").fill("RX\\1");
    await findButton(alice, "Replace All").click();
    await alice.page.waitForTimeout(500);
    const without = await findStatus(alice);
    const seqWithout = (await schServer()).seq;
    await setOption(alice, "replaceReferences", true);
    await findButton(alice, "Replace All").click();
    await waitSeq(alice, seq0);
    const c = await converge([alice, bob]);
    const srv = await schServer();
    await ev(alice, () => window.sharedcopper.project.undo());
    await waitSeq(alice, seq0 + 1);
    await converge([alice, bob]);
    for (const k of ["regex", "replaceReferences"]) await setOption(alice, k, false);
    step({
      name: "E5 Replace All on references: refused without \"Replace matches in reference designators\" (nothing sent), done with it; undo",
      ...checked({ nothing: without === "No matches found." && seqWithout === seq0, converged: c.converged, replaced: /"RX\d+"/.test(sheetText(srv)) }),
      without,
    });
  }

  // E6 the net navigator: the nets, a filter, GND's items by sheet; an item shows its sheet and selects it;
  // the net is highlighted
  {
    await alice.page.locator('#sch-draw [data-action="netNav"]').click();
    await alice.page.waitForFunction(() => window.sharedcopper.project.netNav.nets.length > 0, null, { timeout: 30000 });
    const nets = await ev(alice, () => window.sharedcopper.project.netNav.nets.length);
    await alice.page.locator("#sch-netnav .entry input").fill("GN*");
    const shown = await alice.page.locator("#sch-netnav .netnav-net").count();
    await alice.page.locator('#sch-netnav .netnav-net[data-net="GND"]').click();
    await alice.page.waitForFunction(() => window.sharedcopper.project.netNav.net === "GND" && window.sharedcopper.project.netNav.items.length > 0, null, { timeout: 30000 });
    const items = await ev(alice, () => window.sharedcopper.project.netNav.items.map((s) => ({ path: s.path, name: s.name, n: s.items.length })));
    const last = items[items.length - 1];
    const item = alice.page.locator("#sch-netnav .panel-group").last().locator(".netnav-item").first();
    const kiid = await item.getAttribute("data-kiid");
    await item.click();
    await alice.page.waitForFunction((k) => (window.sharedcopper.project.pane.tools?.selection ?? []).includes(k), kiid, { timeout: 30000 });
    const sheet = await ev(alice, () => window.sharedcopper.project.current()?.path);
    const net = await ev(alice, () => window.sharedcopper.project.pane.net);
    step({
      name: "E6 the net navigator: every net, a wildcard filter, GND's items by sheet; an item shows its sheet and selects it; GND is highlighted",
      ...checked({ nets: nets >= 5, filtered: shown >= 1 && shown < nets, bySheet: items.length >= 1 && items.every((s) => s.n >= 1), sheet: sheet === last.path, highlighted: net === "GND" }),
      items,
    });
  }

  // E6b Next Net Item: Tab from the item selected, over the sheets and around; Shift+Tab goes back
  {
    const at = () => ev(alice, () => ({ sheet: window.sharedcopper.project.current()?.path, index: [...document.querySelectorAll("#sch-netnav .netnav-item")].findIndex((b) => b.getAttribute("aria-current") === "true") }));
    const all = await ev(alice, () => window.sharedcopper.project.netNav.items.flatMap((s) => s.items.map((i) => ({ sheet: s.path, kiid: i.kiid }))));
    const arrived = (i) =>
      alice.page
        .waitForFunction(([n, k]) => document.querySelectorAll("#sch-netnav .netnav-item")[n]?.getAttribute("aria-current") === "true" && window.sharedcopper.project.pane.tools.selection.join() === k, [i, all[i].kiid], { timeout: 15000 })
        .then(() => true, () => false);
    const from = (await at()).index;
    await ev(alice, () => document.activeElement?.blur());
    const steps = [];
    let i = from;
    for (const key of ["Shift+Tab", "Tab", ...all.slice(from).map(() => "Tab")]) {
      i = (i + (key === "Tab" ? 1 : -1) + all.length) % all.length;
      await alice.page.keyboard.press(key);
      steps.push((await arrived(i)) && (await at()).sheet === all[i].sheet);
      if (!steps.at(-1)) break;
    }
    // Two at once: neither is lost
    await alice.page.keyboard.press("Tab");
    await alice.page.keyboard.press("Tab");
    const twice = await arrived((i + 2) % all.length);
    await alice.page.locator("#sch-info button", { hasText: "Next Item" }).click();
    const button = await arrived((i + 3) % all.length);
    const net = await ev(alice, () => window.sharedcopper.project.pane.net);
    await alice.page.screenshot({ path: join(out, "e6b.png") });
    step({ name: "E6b Tab and Shift+Tab go through the net's items, over its sheets and around", ...checked({ from: from >= 0, steps: steps.length > 1 && steps.every(Boolean), around: i === 0, twice, button, net: net === "GND" }), steps, items: all.length, i });
  }

  // E7 the hierarchy navigator: Bob renames a sub-sheet and edits its page number from the item card (one
  // group each); Alice's Sheets panel follows; a page number with a space is refused
  {
    const sheets = await ev(bob, () => window.sharedcopper.project.sheets());
    const sub = sheets.find((s) => s.depth > 0);
    await ev(bob, (p) => window.sharedcopper.project.showSheet(p), sub.parent);
    // The sheet symbol, picked: its name field's match, then just inside the sheet below it
    await ev(bob, () => window.sharedcopper.project.findPanel.show(""));
    const r = await ev(bob, (name) => window.sharedcopper.project.findPanel.deps.core.request("sharedcopper.schfind.v1.Find", { find: name, options: { wholeWords: true, matchCase: true }, sheet: "" }), sub.name);
    const m = r.matches.find((x) => x.kiid && x.sheet === sub.parent);
    await ev(bob, () => window.sharedcopper.project.findPanel.hide());
    // (in view: the name field and the top of the sheet below it)
    await ev(bob, ({ x, y }) => window.sharedcopper.project.pane.focus([[x - 10_000_000, y - 5_000_000, 20_000_000, 20_000_000]]), m);
    const at = await ev(bob, ({ x, y }) => window.sharedcopper.project.toClient(x, y + 5_000_000), m);
    await bob.page.mouse.click(at.x, at.y);
    await bob.page.locator("#sch-info button", { hasText: "Rename…" }).click({ timeout: 10000 }).catch(async (e) => {
      const card = await ev(bob, () => document.getElementById("sch-info")?.textContent ?? "");
      throw new Error(`${e.message.split("\n")[0]}: the item card says ${JSON.stringify(card)} after a click at ${JSON.stringify(at)} for ${JSON.stringify(m)}`);
    });
    await bob.page.locator("#sch-info .sch-info-edit input").fill("Renamed sheet");
    const seq0 = (await schServer()).seq;
    await bob.page.locator("#sch-info .sch-info-edit button", { hasText: "Apply" }).click();
    await waitSeq(bob, seq0);
    await bob.page.mouse.click(at.x, at.y);
    await bob.page.locator("#sch-info button", { hasText: "Edit Page Number…" }).click();
    await bob.page.locator("#sch-info .sch-info-edit input").fill("7 b");
    await bob.page.locator("#sch-info .sch-info-edit button", { hasText: "Apply" }).click();
    await bob.page.waitForTimeout(300);
    const refused = await ev(bob, () => document.querySelector("#sch-info .sch-info-edit [role=status]")?.textContent ?? "");
    await bob.page.locator("#sch-info .sch-info-edit input").fill("7");
    await bob.page.locator("#sch-info .sch-info-edit button", { hasText: "Apply" }).click();
    await waitSeq(bob, seq0 + 1);
    const c = await converge([alice, bob]);
    await alice.page.waitForFunction((p) => window.sharedcopper.project.sheets().find((s) => s.path === p)?.name === "Renamed sheet", sub.path, { timeout: 30000 });
    const mine = await ev(alice, (p) => window.sharedcopper.project.sheets().find((s) => s.path === p), sub.path);
    step({
      name: "E7 the hierarchy navigator: Bob renames a sub-sheet and sets its page number from the item card (a group each); Alice's sheets follow; \"7 b\" is refused",
      ...checked({ converged: c.converged, twoGroups: (await schServer()).seq === seq0 + 2, name: mine?.name === "Renamed sheet", page: mine?.page === "7", refused: refused === "Page number can contain only letters and digits." }),
      refused,
      mine,
    });
  }

  // E8 phone width: the Find panel and the net navigator fit
  {
    const phone = await open("Phone", { width: 390, height: 844 }, true);
    await ev(phone, () => window.sharedcopper.project.setMode("sch"));
    await phone.page.locator('#sch-draw [data-action="find"]').tap();
    await phone.page.waitForTimeout(300);
    const f1 = await fit(phone, "sch-find");
    await phone.page.locator('#sch-draw [data-action="netNav"]').tap();
    await phone.page.waitForTimeout(500);
    const f2 = await fit(phone, "sch-netnav");
    step({ name: "E8 phone width (390 px): the Find panel and the net navigator fit", ...checked({ find: fits(f1), netNav: fits(f2) }), f1, f2 });
    await phone.ctx.close();
  }

  // The project for KiCad 10.0, for the round trip (the sheet renamed)
  {
    const res = await fetch(`${base}/api/projects/${projectId}/download?format=kicad10&force=1`);
    const z = res.ok ? unzipSync(new Uint8Array(await res.arrayBuffer())) : {};
    const dir = join(out, "kicad10");
    for (const [n, d] of Object.entries(z)) {
      const p = join(dir, n.replace(new RegExp(`^${PROJECT}/`), ""));
      await mkdir(join(p, ".."), { recursive: true });
      await writeFile(p, d);
    }
    const root = Object.entries(z).filter(([n]) => n.endsWith(`${PROJECT}.kicad_sch`)).map(([, d]) => new TextDecoder().decode(d)).join("");
    step({ name: "the project downloaded for KiCad 10.0 has the renamed sheet", ...checked({ ok: res.ok, renamed: root.includes('"Renamed sheet"') }), files: Object.keys(z) });
  }
  await alice.ctx.close();
  await bob.ctx.close();
} catch (e) {
  step({ name: "exception", ok: false, error: String(e?.stack || e) });
}

result.logs = logs.slice(0, 200);
result.serverLog = serverLog.join("").split("\n").slice(-80);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
await browser.close();
server.kill("SIGTERM");
const failed = result.steps.filter((s) => !s.ok);
console.error(`${result.steps.length - failed.length}/${result.steps.length} steps passed (${renderer})`);
process.exit(failed.length ? 1 : 0);
