// SPDX-License-Identifier: AGPL-3.0-or-later
// M11 e1, e2 and e3 end to end: pcbnew's Board Setup (app/src/collab/board-setup.ts; core-harness/src/board_setup.h,
// project_pieces.h, board_file_setup.h), with the document server (data dir) and headless Chromium pages (Alice, Bob)
// on one project (KiCad's complex_hierarchy demo) and on a board alone (pic_programmer).
//   B1  the ⋯ menu's Board Setup… opens the panel on Net Classes with pcbnew's columns (mm) and the Default's values
//   B2  a class added from the page with a clearance, a track width and a PCB colour and an assignment: one op group
//       on the board and one on the schematic; Bob's Board Setup and Schematic Setup panels, both pages' copies of
//       each document have it; the nets the pattern names (the sheets' "/*") take the class
//   B3  the server's DRC (a job on the server's copy of the board and its project file) uses it (1 mm, over the
//       zones' own 0.508 mm): a clearance violation names the new class
//   B4  KiCad's checks: the Default's clearance left empty, a name in use, a clearance over 500 mm (the core's
//       refusal); nothing is sent
//   B5  two people: Bob's applied change to the Default arrives under Alice's unapplied one (she is told), and
//       both are kept
//   B6  Text Variables: Bob's variable reaches the schematic's project file (the project download)
//   B9  Pre-defined Sizes: Bob's track width and via size are one board group (none on the schematic), sorted; Alice
//       has them; the project download's .kicad_pro has them; Bob's undo takes them out again, a redo puts them back
//   B10 Constraints, Zones, Teardrops, Length-tuning Patterns, Defaults and Formatting: a value of each from the page reaches
//       Alice and the download; KiCad's checks refuse a via hole larger than the via and a text too thick
//   B15 Custom Rules: KiCad's syntax check names the line of an error; Bob's rule applied reaches Alice, the server's
//       DRC reports violations of it, and the project downloads <name>.kicad_dru (its .kicad_pro without our key)
//   B16 Update Files with a new .kicad_dru: the board takes it
//   B11 Violation Severity: Clearance set to Ignore: the server's DRC reports no clearance violation
//   B12 the project downloaded for KiCad 10.0 has the board's settings
//   B17 Board Editor Layers: Bob's layer names, type and user layer are one board group; Alice's layer list and the
//       downloaded board have them; a name in use is refused
//   B18 Physical Stackup: four copper layers (the new rows before Apply), a thickness, a material from KiCad's list
//       and a colour; Alice's layers and routing layer choices follow; the downloaded board has the stackup; undo
//       goes back to two layers and redo to four
//   B19 Board Finish, Solder Mask/Paste, Drill Chart, Formatting's dashed lines and Zones' hatch offsets reach
//       Alice and the downloaded board; a paste ratio of -200 % is refused
//   B7  a board alone: Board Setup changes its own project file (no schematic); the note says nothing of one
//   B14 a board alone: the ⋯ menu's Download Project File gives <board>.kicad_pro with its Board Setup values, for
//       KiCad 10.0 and in the nightly's format
//   B13 a board alone, downloading for KiCad 10.0: a lossy export is listed in the page (no alert or confirm): Cancel
//       downloads nothing, Download Anyway downloads with force; a blocked one says why and offers only Close
//   B21 Microvia Stacks and Tuning Profiles: a preset and a profile with a track propagation row; the net class's
//       Tuning Profile; Alice and the downloaded project file have them
//   B22 Component Classes: an assignment with a reference condition reaches Alice and the download; an empty class
//       name is refused
//   B23 Embedded Files: a file added from the page reaches Alice (with its size), downloads byte for byte and is in
//       the downloaded board; removed and applied, it is gone
//   B20 a board alone (KiCad's video demo): two copper layers instead of four asks before deleting the inner
//       layers' items; Cancel sends nothing; confirmed, one group removes them; undo brings them back
//   B8  phone width (390 px): the panel fits (the long pages too), a tap changes the page
//
//   node board-setup.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --fplib <dir> --symlib <dir>
//                        --app <dist> --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { editsSince } from "./edits-since.mjs";
import { tooWide } from "./site-places.mjs";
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
const BOARD = "pic_programmer";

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
/** The pages open now (screenshots when a step throws). */
const live = new Set();

/** A page on @a path, its board session connected (and the project's schematic, on a project page). */
async function open(name, path, viewport = { width: 1400, height: 900 }, touch = false) {
  const ctx = await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${name} ${m.type()}: ${m.text()}`));
  await page.goto(`${base}${path}${path.includes("?") ? "&" : "?"}name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.boardSetup, null, { timeout: 180000 });
  if (path === projectUrl) await page.waitForFunction(() => window.sharedcopper?.project?.session && window.sharedcopper.project.setup, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  live.add(page);
  page.on("close", () => live.delete(page));
  return { ctx, page, name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const exact = (t) => new RegExp(`^${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
const boardSeq = (p) => ev(p, () => window.sharedcopper.collab.session.serverSeq);
/** DRC on the server through the Design Rules Checker: DRC opens the panel, Run on Server starts the job. */
const serverDrc = async (p) => {
  if (await p.page.locator("#drc-panel").isHidden()) await p.page.click("#drc");
  await p.page.click('#drc-panel button:text-is("Run on Server")');
};
const schSeq = (p) => ev(p, () => window.sharedcopper.project.session.serverSeq);
const schServer = async () => (await (await fetch(`${base}/api/projects/${projectId}/schematic`)).json());

/** Every page applied the server's latest groups of the board (and the schematic, on a project page). */
async function settled(pages) {
  await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.session.settled(20000))));
  await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.project?.session?.settled(20000))));
  const t = Date.now();
  while (Date.now() - t < 20000) {
    const seqs = await Promise.all(pages.map(boardSeq));
    if (seqs.every((s) => s === seqs[0])) return seqs[0];
    await new Promise((r) => setTimeout(r, 200));
  }
  return -1;
}

/** Board Setup's state in the page's core and the panel's (base, drafts). */
const boardPieces = (p) => ev(p, () => window.sharedcopper.collab.client.request("sharedcopper.boardsetup.v1.Get", {}).then((r) => r.pages));
const schPieces = (p) => ev(p, () => window.sharedcopper.collab.client.request("sharedcopper.schsetup.v1.Get", {}).then((r) => r.pages));
const panelOf = (p) => ev(p, () => {
  const s = window.sharedcopper.collab.boardSetup;
  return { page: s.page, base: s.base, draft: s.draft, shown: s.shown };
});

/** Open Board Setup from the ⋯ menu and its page @a label (taps on a phone). */
async function openSetup(p, label, tap = false) {
  const opening = !(await ev(p, () => window.sharedcopper.collab.boardSetup.shown));
  if (opening) {
    const menu = p.page.locator("#doc-menu-btn");
    await (tap ? menu.tap() : menu.click());
    const item = p.page.locator(".popup-menu [role=menuitem]", { hasText: "Board Setup…" });
    await (tap ? item.tap() : item.click());
    await p.page.waitForFunction(() => window.sharedcopper.collab.boardSetup.shown && Object.keys(window.sharedcopper.collab.boardSetup.base).length > 0, null, { timeout: 30000 });
    await p.page.waitForTimeout(400);
  }
  const tab = p.page.locator("#board-setup .segmented [role=radio]", { hasText: label });
  await (tap ? tab.first().tap() : tab.first().click());
  await p.page.waitForFunction((l) => document.querySelector("#board-setup .segmented [role=radio][aria-checked=true]")?.textContent === l, label, { timeout: 10000 });
}
const apply = (p) => p.page.locator("#board-setup .dlg-actions .primary-btn", { hasText: "Apply" }).click();
const applyAndWait = async (p) => {
  const seq0 = await boardSeq(p);
  await apply(p);
  await p.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, seq0, { timeout: 30000 });
};
const statusOf = (p) => ev(p, () => document.querySelector("#board-setup [role=status]")?.textContent ?? "");
const li = (p, attr, value) => p.page.locator(`#board-setup li[${attr}="${value}"]`);
const entry = (loc, label) => loc.locator(".entry", { has: loc.page().locator("label", { hasText: exact(label) }) }).locator("input");
const fit = (p, id) => ev(p, (panel) => {
  const d = document.documentElement;
  const r = document.getElementById(panel).getBoundingClientRect();
  return { client: d.clientWidth, scroll: d.scrollWidth, left: r.left, right: r.right };
}, id);
const fits = (f) => f.scroll <= f.client && f.left >= 0 && f.right <= f.client + 1;

try {
  // The project (board + schematic) as a zip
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

  const alice = await open("Alice", projectUrl);
  const bob = await open("Bob", projectUrl);
  for (const p of [alice, bob]) await ev(p, () => window.sharedcopper.project.setMode("board"));
  // The hierarchical sheets' nets ("/…"), in the Default class only (the demo's power nets have a class of their own, which
  // comes first)
  const nets = await ev(alice, () => window.sharedcopper.collab.client.request("sharedcopper.board.v1.Nets", {}).then((r) => r.nets));
  const PATTERN = "/*";
  const sig = nets.find((n) => n.name.startsWith("/") && n.netclass === "Default")?.name;

  // B1 the ⋯ menu's Board Setup… on Net Classes: pcbnew's columns, the Default's values (mm)
  {
    await openSetup(alice, "Net Classes");
    const def = li(alice, "data-netclass", "Default");
    const labels = await def.locator(".entry label").allTextContents();
    const clearance = await entry(def, "Clearance (mm)").inputValue();
    const now = (await boardPieces(alice))["net-settings"].classes.Default;
    const colorRO = await entry(def, "PCB Color").isDisabled();
    step({
      name: "B1 the ⋯ menu's Board Setup… opens on Net Classes with pcbnew's columns in mm and the Default's values; its PCB colour is read only",
      ...checked({
        columns: ["Name", "Clearance (mm)", "Track Width (mm)", "Via Size (mm)", "Via Hole (mm)", "uVia Size (mm)", "uVia Hole (mm)", "DP Width (mm)", "DP Gap (mm)", "PCB Color"].every((l) => labels.includes(l)),
        noSchColumns: !labels.some((l) => /Wire|Bus/.test(l)),
        value: Number(clearance) === now.clearance,
        colorRO,
      }),
      labels,
      clearance,
      sig,
    });
  }

  // B2 a class added with pcbnew's values and an assignment: one group on the board, one on the schematic; Bob's
  // panels and every copy have it; the net takes the class on the board
  {
    const b0 = await boardSeq(alice);
    const s0 = (await schServer()).seq;
    await alice.page.locator("#board-setup button", { hasText: "Add Net Class" }).click();
    await entry(li(alice, "data-netclass", "Untitled Net Class"), "Name").fill("HighCurrent");
    const row = li(alice, "data-netclass", "HighCurrent");
    await entry(row, "Clearance (mm)").fill("1.0");
    await entry(row, "Track Width (mm)").fill("0.6");
    await entry(row, "PCB Color").fill("#c81e1e");
    await alice.page.locator("#board-setup button", { hasText: "Add Assignment" }).click();
    await entry(li(alice, "data-pattern", "0"), "Pattern").fill(PATTERN);
    await ev(alice, () => {
      const s = window.sharedcopper.collab.boardSetup;
      s.set("/netclass_patterns", s.get("/netclass_patterns").map((p, i) => (i === 0 ? { ...p, netclass: "HighCurrent" } : p)));
    });
    await applyAndWait(alice);
    await settled([alice, bob]);
    const ops = await ev(alice, () => window.sharedcopper.collab.session.lastOps?.map((o) => ({ kiid: o.kiid, props: o.props })) ?? []);
    const [ba, bb, sa, sb] = [await boardPieces(alice), await boardPieces(bob), await schPieces(alice), await schPieces(bob)];
    await openSetup(bob, "Net Classes");
    const panel = await panelOf(bob);
    const bobSch = await ev(bob, async () => {
      await window.sharedcopper.project.setup.refresh();
      return window.sharedcopper.project.setup.base["net-settings"]?.classes?.HighCurrent ?? null;
    });
    const netClass = await ev(alice, (n) => window.sharedcopper.collab.client.request("sharedcopper.board.v1.Nets", {}).then((r) => r.nets.find((x) => x.name === n)?.netclass), sig);
    const pro = JSON.parse((await schServer()).files[`${PROJECT}.kicad_pro`] ?? "{}");
    const hc = ba["net-settings"].classes.HighCurrent;
    step({
      name: "B2 a class added with a clearance, a track width, a PCB colour and an assignment is one group on the board and one on the schematic; Bob's panels and every copy have it; the net takes the class",
      ...checked({
        oneBoardGroup: (await editsSince(alice, b0)) === 1,
        oneSchGroup: (await schServer()).seq === s0 + 1,
        oneOp: ops.length === 1 && ops[0].kiid === "net-settings",
        values: hc?.clearance === 1 && hc?.track_width === 0.6 && hc?.pcb_color === "rgb(200, 30, 30)",
        boards: JSON.stringify(ba) === JSON.stringify(bb),
        schematics: JSON.stringify(sa["net-settings"]) === JSON.stringify(sb["net-settings"]) && sa["net-settings"].classes.HighCurrent?.clearance === 1,
        bobPanel: panel.base["net-settings"].classes.HighCurrent?.track_width === 0.6,
        bobSchematicSetup: bobSch?.clearance === 1,
        projectFile: pro.net_settings?.classes?.some((c) => c.name === "HighCurrent" && c.clearance === 1) && pro.net_settings?.netclass_patterns?.some((p) => p.pattern === PATTERN && p.netclass === "HighCurrent"),
        netTakesClass: typeof netClass === "string" && netClass.split(",").includes("HighCurrent"),
      }),
      ops,
      netClass,
    });
  }

  // B2b undo and redo on either document take both copies along: KiCad has one project file, so one set of net classes
  {
    const classes = async (p) => [(await boardPieces(p))["net-settings"].classes.HighCurrent?.clearance ?? null, (await schPieces(p))["net-settings"].classes.HighCurrent?.clearance ?? null];
    const go = async (doc, what) => {
      await ev(alice, ([d, w]) => (d === "board" ? window.sharedcopper.collab.session : window.sharedcopper.project.session)[w](), [doc, what]);
      await settled([alice, bob]);
      return [await classes(alice), await classes(bob)];
    };
    const undone = await go("board", "undo");
    const redone = await go("board", "redo");
    const b0 = await boardSeq(alice);
    const s0 = (await schServer()).seq;
    const sent = await ev(alice, () => window.sharedcopper.project.setup.send("net-settings", { "/classes/HighCurrent/clearance": 1.5 }));
    await settled([alice, bob]);
    const changed = [await classes(alice), await classes(bob)];
    const oneEach = (await editsSince(alice, b0)) === 1 && (await schServer()).seq === s0 + 1;
    const schUndone = await go("schematic", "undo");
    const all = (list, v) => list.flat().every((c) => c === v);
    step({
      name: "B2b a net class added in Board Setup leaves the board and the schematic with one undo and returns with one redo; so does a change from Schematic Setup, undone on the schematic",
      ...checked({ undone: all(undone, null), redone: all(redone, 1), sent: sent.ok, changed: all(changed, 1.5), oneEach, schUndone: all(schUndone, 1) }),
      undone,
      redone,
      sent,
      changed,
      schUndone,
    });
  }

  // B3 the server's DRC job runs with the server's project file: a clearance violation names the new class
  {
    const seq = await boardSeq(alice);
    await serverDrc(alice);
    await alice.page.waitForFunction((s) => (window.sharedcopper.collab.session.drc?.seq ?? -1) >= s, seq, { timeout: 180000 });
    const drc = await ev(alice, () => {
      const d = window.sharedcopper.collab.session.drc;
      return { violations: d.violations, named: d.markers.filter((m) => /netclass 'HighCurrent'/.test(m.description)).map((m) => m.description).slice(0, 3) };
    });
    step({ name: "B3 the server's DRC uses the new class: a clearance violation names it", ...checked({ named: drc.named.length > 0 }), drc });
  }

  // B4 KiCad's checks, nothing sent: the Default's clearance empty, a name in use, a clearance over 500 mm
  {
    const b0 = await boardSeq(alice);
    const def = li(alice, "data-netclass", "Default");
    await entry(def, "Clearance (mm)").fill("");
    await apply(alice);
    await alice.page.waitForTimeout(300);
    const required = await statusOf(alice);
    await alice.page.locator("#board-setup .dlg-actions button", { hasText: "Revert" }).click();
    await alice.page.locator("#board-setup button", { hasText: "Add Net Class" }).click();
    await entry(li(alice, "data-netclass", "Untitled Net Class"), "Name").fill("highcurrent");
    await apply(alice);
    await alice.page.waitForTimeout(300);
    const inUse = await statusOf(alice);
    await alice.page.locator("#board-setup .dlg-actions button", { hasText: "Revert" }).click();
    await entry(li(alice, "data-netclass", "HighCurrent"), "Clearance (mm)").fill("600");
    await apply(alice);
    await alice.page.waitForTimeout(800);
    const tooLarge = await statusOf(alice);
    await alice.page.locator("#board-setup .dlg-actions button", { hasText: "Revert" }).click();
    step({
      name: "B4 KiCad's checks: the Default's clearance left empty, a name in use, a clearance over 500 mm are refused with KiCad's messages; nothing is sent",
      ...checked({
        required: required === "Clearance is required for the Default net class.",
        inUse: inUse === "Netclass name already in use.",
        tooLarge: tooLarge === "Clearance was too large.",
        nothingSent: (await boardSeq(alice)) === b0,
      }),
      required,
      inUse,
      tooLarge,
    });
  }

  // B5 two people: Bob applies a change to the Default while Alice has one unapplied to HighCurrent: she is told, both kept
  {
    const b0 = await boardSeq(alice);
    await entry(li(alice, "data-netclass", "HighCurrent"), "Via Size (mm)").fill("1.2");
    await entry(li(bob, "data-netclass", "Default"), "Track Width (mm)").fill("0.35");
    await applyAndWait(bob);
    await alice.page.waitForFunction(() => window.sharedcopper.collab.boardSetup.base["net-settings"].classes.Default.track_width === 0.35, null, { timeout: 30000 });
    const told = await statusOf(alice);
    const kept = await ev(alice, () => window.sharedcopper.collab.boardSetup.draft["net-settings"].classes.HighCurrent.via_diameter);
    await applyAndWait(alice);
    await settled([alice, bob]);
    const [ba, sb] = [await boardPieces(bob), await schPieces(bob)];
    step({
      name: "B5 two people: Bob's applied change arrives under Alice's unapplied one (she is told); both are kept, on the board and the schematic",
      ...checked({
        told: told === "Someone else updated these settings. Your unapplied changes were kept.",
        kept: kept === 1.2,
        twoGroups: (await editsSince(alice, b0)) === 2,
        board: ba["net-settings"].classes.Default.track_width === 0.35 && ba["net-settings"].classes.HighCurrent.via_diameter === 1.2,
        schematic: sb["net-settings"].classes.Default.track_width === 0.35 && sb["net-settings"].classes.HighCurrent.via_diameter === 1.2,
      }),
      told,
    });
  }

  // B5b what is typed while Apply is under way, or while someone else's change arrives, stays: the value, the text as
  // typed, and the cursor
  {
    const input = entry(li(alice, "data-netclass", "HighCurrent"), "Via Size (mm)");
    await input.fill("1.3");
    const during = await input.evaluate(async (el) => {
      const s = window.sharedcopper.collab.boardSetup;
      const applied = s.applyPage();
      el.focus();
      el.value = "1.4";
      el.dispatchEvent(new Event("input"));
      const { ok } = await applied;
      return { ok, base: s.base["net-settings"].classes.HighCurrent.via_diameter, draft: s.draft["net-settings"].classes.HighCurrent.via_diameter, apply: !document.querySelector("#board-setup .dlg-actions .primary-btn").disabled };
    });
    await input.fill("1.");
    await entry(li(bob, "data-netclass", "Default"), "Track Width (mm)").fill("0.36");
    await applyAndWait(bob);
    await alice.page.waitForFunction(() => window.sharedcopper.collab.boardSetup.base["net-settings"].classes.Default.track_width === 0.36, null, { timeout: 30000 });
    await alice.page.waitForTimeout(300);
    await alice.page.keyboard.type("5");
    const typed = await input.inputValue();
    await applyAndWait(alice);
    await settled([alice, bob]);
    const bobs = (await boardPieces(bob))["net-settings"].classes.HighCurrent.via_diameter;
    step({
      name: "B5b what is typed while Apply is under way or while someone else's change arrives stays, with the cursor in its place",
      ...checked({ applied: during.ok && during.base === 1.3, kept: during.draft === 1.4 && during.apply, typed: typed === "1.5", bobs: bobs === 1.5 }),
      during,
      typed,
      bobs,
    });
  }

  // B6 Text Variables: Bob's variable reaches the board and the schematic's project file (the project download)
  {
    await openSetup(bob, "Text Variables");
    await bob.page.locator("#board-setup button", { hasText: "Add Variable" }).click();
    const row = li(bob, "data-variable", "VARIABLE");
    await entry(row, "Text Substitution").fill("C");
    await entry(row, "Variable Name").fill("BOARD_REV");
    await applyAndWait(bob);
    await settled([alice, bob]);
    const res = await fetch(`${base}/api/projects/${projectId}/download?format=native`);
    const z = res.ok ? unzipSync(new Uint8Array(await res.arrayBuffer())) : {};
    const proText = Object.entries(z).filter(([n]) => n.endsWith(".kicad_pro")).map(([, d]) => new TextDecoder().decode(d)).join("");
    const pro = proText ? JSON.parse(proText) : {};
    const ba = await boardPieces(alice);
    const note = await ev(bob, () => document.querySelector("#board-setup .setup-body .dlg-note:last-child")?.textContent ?? "");
    step({
      name: "B6 Text Variables: Bob's variable is on the board and in the project download's project file",
      ...checked({
        board: ba["text-variables"].text_variables?.BOARD_REV === "C",
        download: res.ok && pro.text_variables?.BOARD_REV === "C",
        note: /Changes here also update the schematic's text variables\./.test(note),
      }),
      files: Object.keys(z),
      note,
    });
  }
  // The project download's .kicad_pro
  const downloadPro = async (format) => {
    const res = await fetch(`${base}/api/projects/${projectId}/download?format=${format}&force=1`);
    if (!res.ok) return { error: `${res.status} ${await res.text()}` };
    const z = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const text = Object.entries(z).filter(([n]) => n.endsWith(".kicad_pro")).map(([, d]) => new TextDecoder().decode(d)).join("");
    return JSON.parse(text);
  };
  const at = (p, ptr) => p.page.locator(`#board-setup [data-ptr="${ptr}"]`);
  const field = (p, ptr) => at(p, ptr).locator("input");
  const radio = (p, ptr, label) => at(p, ptr).locator("[role=radio]", { hasText: exact(label) });

  // B9 Pre-defined Sizes: one board group, none on the schematic, sorted; undo and redo
  {
    await openSetup(bob, "Pre-defined Sizes");
    const b0 = await boardSeq(bob);
    const s0 = (await schServer()).seq;
    const before = (await boardPieces(bob))["board-sizes"].track_widths;
    await bob.page.locator("#board-setup button", { hasText: "Add Track Width" }).click();
    const rows = await bob.page.locator('#board-setup li[data-size^="track_widths-"]').count();
    await entry(li(bob, "data-size", `track_widths-${rows}`), "Width (mm)").fill("0.123");
    await bob.page.locator("#board-setup button", { hasText: "Add Via Size" }).click();
    const vias = await bob.page.locator('#board-setup li[data-size^="via_dimensions-"]').count();
    await entry(li(bob, "data-size", `via_dimensions-${vias}`), "Diameter (mm)").fill("0.7");
    await entry(li(bob, "data-size", `via_dimensions-${vias}`), "Hole (mm)").fill("0.35");
    await applyAndWait(bob);
    await settled([alice, bob]);
    const sizes = (await boardPieces(alice))["board-sizes"];
    const firstRow = await entry(li(bob, "data-size", "track_widths-1"), "Width (mm)").inputValue();
    const pro = await downloadPro("native");
    const ds = pro.board?.design_settings ?? {};
    const oneGroup = (await editsSince(alice, b0)) === 1;
    const noSchGroup = (await schServer()).seq === s0;
    await ev(bob, () => window.sharedcopper.collab.session.undo());
    await settled([alice, bob]);
    const undone = (await boardPieces(alice))["board-sizes"].track_widths;
    await ev(bob, () => window.sharedcopper.collab.session.redo());
    await settled([alice, bob]);
    const redone = (await boardPieces(alice))["board-sizes"].track_widths;
    step({
      name: "B9 Pre-defined Sizes: Bob's track width and via size are one board group, sorted, on Alice's page and in the project download; undo takes them out, redo puts them back",
      ...checked({
        oneGroup,
        noSchGroup,
        sorted: sizes.track_widths[0] === 0 && sizes.track_widths[1] === 0.123 && firstRow === "0.123",
        via: sizes.via_dimensions.some((v) => v.diameter === 0.7 && v.drill === 0.35),
        download: ds.track_widths?.includes(0.123) && ds.via_dimensions?.some((v) => v.diameter === 0.7),
        undone: JSON.stringify(undone) === JSON.stringify(before),
        redone: redone.includes(0.123),
      }),
      before,
      sizes,
      firstRow,
    });
  }

  // B10 a value of each page from the page; KiCad's refusals
  {
    const b0 = await boardSeq(bob);
    await openSetup(bob, "Constraints");
    await field(bob, "/rules/min_track_width").fill("0.22");
    await applyAndWait(bob);
    await field(bob, "/rules/min_clearance").fill("30");
    await apply(bob);
    await bob.page.waitForTimeout(800);
    const constraintRefusal = await statusOf(bob);
    await bob.page.locator("#board-setup .dlg-actions button", { hasText: "Revert" }).click();
    await openSetup(bob, "Zones");
    await field(bob, "/defaults/zones/min_clearance").fill("0.45");
    await radio(bob, "/defaults/zones/pad_connection", "Solid").click();
    await applyAndWait(bob);
    await openSetup(bob, "Teardrops");
    await field(bob, "/teardrop_parameters/td_round_shape/td_length_ratio").fill("65");
    await at(bob, "/teardrop_parameters/td_round_shape/td_curve_segcount").click();
    await applyAndWait(bob);
    await openSetup(bob, "Length-tuning Patterns");
    await field(bob, "/tuning_pattern_settings/single_track_defaults/max_amplitude").fill("2.5");
    await applyAndWait(bob);
    await openSetup(bob, "Defaults");
    await field(bob, "/defaults/silk_line_width").fill("0.18");
    await field(bob, "/defaults/dimensions/arrow_length").fill("1.5");
    await applyAndWait(bob);
    await openSetup(bob, "Formatting");
    const fp = at(bob, "/defaults/apply_defaults_to_fp_fields");
    const fpWas = await fp.getAttribute("aria-checked");
    await fp.click();
    await applyAndWait(bob);
    await settled([alice, bob]);
    const groups = (await boardSeq(alice)) - b0;
    const ba = await boardPieces(alice);
    const pro = await downloadPro("native");
    const ds = pro.board?.design_settings ?? {};
    const round = ds.teardrop_parameters?.find((t) => t.td_target_name === "td_round_shape");
    // KiCad's refusals: nothing sent
    const r0 = await boardSeq(bob);
    await openSetup(bob, "Pre-defined Sizes");
    await entry(li(bob, "data-size", "via_dimensions-1"), "Hole (mm)").fill("5");
    await apply(bob);
    await bob.page.waitForTimeout(800);
    const viaRefusal = await statusOf(bob);
    await bob.page.locator("#board-setup .dlg-actions button", { hasText: "Revert" }).click();
    await openSetup(bob, "Defaults");
    await field(bob, "/defaults/silk_text_thickness").fill("0.9");
    await apply(bob);
    await bob.page.waitForTimeout(800);
    const textRefusal = await statusOf(bob);
    await bob.page.locator("#board-setup .dlg-actions button", { hasText: "Revert" }).click();
    step({
      name: "B10 Constraints, Zones, Teardrops, Length-tuning Patterns, Defaults and Formatting from the page reach Alice and the download; a clearance of 30 mm, a via hole larger than its via and a text too thick are refused",
      ...checked({
        sixGroups: groups === 6,
        constraints: ds.rules?.min_track_width === 0.22,
        constraintRefusal: constraintRefusal === "Minimum clearance is out of range.",
        zones: ba["board-zones"].defaults.zones.min_clearance === 0.45 && ds.defaults?.zones?.min_clearance === 0.45 && ba["board-zones"].defaults.zones.pad_connection === 2,
        teardrops: ba["board-teardrops"].teardrop_parameters.td_round_shape.td_length_ratio === 0.65 && round?.td_length_ratio === 0.65 && round?.td_curve_segcount === 1,
        tuning: ds.tuning_pattern_settings?.single_track_defaults?.max_amplitude === 2.5,
        defaults: ds.defaults?.silk_line_width === 0.18 && ds.defaults?.dimensions?.arrow_length === 1500000,
        formatting: String(ds.defaults?.apply_defaults_to_fp_fields) !== fpWas,
        viaRefusal: /via/i.test(viaRefusal),
        textRefusal: /Silk Layers: text thickness must be between/.test(textRefusal),
        nothingSent: (await boardSeq(bob)) === r0,
      }),
      groups,
      constraintRefusal,
      viaRefusal,
      textRefusal,
    });
  }

  // The project download's files by name (top folder removed)
  const downloadFiles = async (format) => {
    const res = await fetch(`${base}/api/projects/${projectId}/download?format=${format}&force=1`);
    if (!res.ok) return {};
    const z = unzipSync(new Uint8Array(await res.arrayBuffer()));
    return Object.fromEntries(Object.entries(z).map(([n, d]) => [n.split("/").slice(1).join("/"), new TextDecoder().decode(d)]));
  };
  const RULE = "(version 1)\n(rule wide_tracks\n  (constraint track_width (min 2mm)))\n";

  // B15 Custom Rules
  {
    await openSetup(bob, "Custom Rules");
    const editor = bob.page.locator("#board-setup textarea.rules-editor");
    const checkButton = bob.page.locator("#board-setup button", { hasText: "Check Rule Syntax" });
    const messages = bob.page.locator("#board-setup .rules-messages li");
    await editor.fill('(version 1)\n(rule broken\n  (constraint no_such_constraint (min 1mm)))\n');
    await checkButton.click();
    await messages.first().waitFor({ timeout: 30000 });
    const errors = await messages.allTextContents();
    await editor.fill(RULE);
    await checkButton.click();
    await bob.page.waitForFunction(() => document.querySelector("#board-setup .rules-messages")?.textContent.includes("No errors found."), null, { timeout: 30000 });
    await applyAndWait(bob);
    await settled([alice, bob]);
    const alicesRules = (await boardPieces(alice))["design-rules"].sharedcopper.design_rules;
    const seq = await boardSeq(alice);
    await serverDrc(alice);
    await alice.page.waitForFunction((s) => (window.sharedcopper.collab.session.drc?.seq ?? -1) >= s, seq, { timeout: 180000 });
    const named = await ev(alice, () => window.sharedcopper.collab.session.drc.markers.filter((m) => /wide_tracks/.test(m.description)).length);
    const native = await downloadFiles("native");
    const old = await downloadFiles("kicad10");
    step({
      name: "B15 Custom Rules: an error is reported with its line; the applied rule reaches Alice, the server's DRC reports it, and the download has the .kicad_dru (no SharedCopper key in the .kicad_pro)",
      ...checked({
        errorLine: errors.some((t) => /ERROR/.test(t) && /line 3/.test(t)),
        alice: alicesRules === RULE,
        drc: named > 0,
        dru: native[`${PROJECT}.kicad_dru`] === RULE && old[`${PROJECT}.kicad_dru`] === RULE,
        stripped: !("sharedcopper" in JSON.parse(native[`${PROJECT}.kicad_pro`] ?? "{}")) && !("sharedcopper" in JSON.parse(old[`${PROJECT}.kicad_pro`] ?? "{}")),
      }),
      errors,
      named,
    });
  }

  // B16 an imported .kicad_dru is the board's
  {
    const imported = '(version 1)\n(rule imported_rule\n  (constraint track_width (min 0.1mm)))\n';
    const f = new FormData();
    f.append("files", new Blob([imported]), `${PROJECT}.kicad_dru`);
    f.append("paths", JSON.stringify([`${PROJECT}.kicad_dru`]));
    f.append("by", "Carol");
    // (an import of project files reloads the open pages)
    for (const p of [alice, bob]) await ev(p, () => (window.beforeImport = true));
    const res = await fetch(`${base}/api/projects/${projectId}/files`, { method: "POST", body: f });
    const body = await res.json();
    for (const p of [alice, bob]) {
      await p.page.waitForFunction(() => !window.beforeImport && window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.boardSetup && window.sharedcopper.project?.session && window.sharedcopper.project.setup, null, { timeout: 180000 });
      await ev(p, () => window.sharedcopper.project.setMode("board"));
      await p.page.waitForTimeout(300);
    }
    await settled([alice, bob]);
    const ba = (await boardPieces(alice))["design-rules"].sharedcopper.design_rules;
    const native = await downloadFiles("native");
    step({
      name: "B16 Update Files with a new .kicad_dru: the board takes it (a board version), and the download writes it",
      ...checked({ ok: res.ok, board: ba === imported, version: typeof body.versions?.board === "number", download: native[`${PROJECT}.kicad_dru`] === imported }),
      body: JSON.stringify(body).slice(0, 600),
    });
  }

  // B11 Violation Severity: Clearance to Ignore, and the server's DRC reports none
  {
    const drcNow = async () => {
      const seq = await boardSeq(alice);
      await serverDrc(alice);
      await alice.page.waitForFunction((s) => (window.sharedcopper.collab.session.drc?.seq ?? -1) >= s, seq, { timeout: 180000 });
      return ev(alice, () => window.sharedcopper.collab.session.drc.markers.filter((m) => /^Clearance violation/.test(m.description)).length);
    };
    const before = await drcNow();
    await openSetup(bob, "Violation Severity");
    await radio(bob, "/rule_severities/clearance", "Ignore").click();
    await applyAndWait(bob);
    await settled([alice, bob]);
    const after = await drcNow();
    step({
      name: "B11 Violation Severity: Clearance set to Ignore, and the server's DRC reports no clearance violation",
      ...checked({ before: before > 0, after: after === 0, alice: (await boardPieces(alice))["board-severities"].rule_severities.clearance === "ignore" }),
      before,
      after,
    });
  }

  // B12 KiCad 10.0's download has the board's settings
  {
    const pro = await downloadPro("kicad10");
    const ds = pro.board?.design_settings ?? {};
    step({
      name: "B12 the project downloaded for KiCad 10.0 has the board's settings (sizes, zones, severities), and the schematic's text variables",
      ...checked({
        sizes: ds.track_widths?.includes(0.123),
        zones: ds.defaults?.zones?.min_clearance === 0.45,
        severities: ds.rule_severities?.clearance === "ignore",
        variables: pro.text_variables?.BOARD_REV === "C",
      }),
      error: pro.error,
    });
  }
  // The project download's board file
  const downloadPcb = async () => {
    const res = await fetch(`${base}/api/projects/${projectId}/download?format=native&force=1`);
    if (!res.ok) return `${res.status} ${await res.text()}`;
    const z = unzipSync(new Uint8Array(await res.arrayBuffer()));
    return Object.entries(z).filter(([n]) => n.endsWith(".kicad_pcb")).map(([, d]) => new TextDecoder().decode(d)).join("");
  };
  const layerList = (p) => ev(p, () => document.querySelector("#layers")?.textContent ?? "");
  const routeLayers = (p) => ev(p, () => [...document.querySelectorAll("#route-layer option")].map((o) => o.textContent));
  const menuItem = (p, label) => p.page.locator(".popup-menu [role=menuitem]", { hasText: exact(label) });
  const setupButton = (p, label) => p.page.locator("#board-setup button", { hasText: exact(label) });

  // B17 Board Editor Layers
  {
    await openSetup(bob, "Board Editor Layers");
    const b0 = await boardSeq(bob);
    const s0 = (await schServer()).seq;
    await field(bob, "/copper/F.Cu/name").fill("Top Signal");
    await radio(bob, "/copper/B.Cu/type", "Power plane").click();
    await setupButton(bob, "Add User-defined Layer").click();
    await menuItem(bob, "User.1").click();
    await field(bob, "/user/User.1/name").fill("Assembly Notes");
    await applyAndWait(bob);
    await settled([alice, bob]);
    const layers = (await boardPieces(alice))["board-layers"];
    await alice.page.waitForFunction(() => document.querySelector("#layers")?.textContent.includes("Top Signal"), null, { timeout: 30000 });
    const list = await layerList(alice);
    const pcb = await downloadPcb();
    const oneGroup = (await editsSince(alice, b0)) === 1;
    await field(bob, "/copper/B.Cu/name").fill("Top Signal");
    await apply(bob);
    await bob.page.waitForTimeout(800);
    const refusal = await statusOf(bob);
    await bob.page.locator("#board-setup .dlg-actions button", { hasText: "Revert" }).click();
    step({
      name: "B17 Board Editor Layers: Bob's names, type and user layer are one board group, in Alice's layer list and the downloaded board; a name in use is refused",
      ...checked({
        oneGroup,
        noSchGroup: (await schServer()).seq === s0,
        state: layers.copper["F.Cu"].name === "Top Signal" && layers.copper["B.Cu"].type === "power" && layers.user["User.1"]?.name === "Assembly Notes",
        list: list.includes("Top Signal") && list.includes("Assembly Notes"),
        download: /\(0 "F\.Cu" \w+ "Top Signal"\)/.test(pcb) && /"B\.Cu" power/.test(pcb) && /"User\.1" user "Assembly Notes"/.test(pcb),
        refused: refusal === "Layer name 'Top Signal' already in use.",
        nothingSent: (await editsSince(alice, b0)) === 1,
      }),
      refusal,
    });
  }

  // B18 Physical Stackup: four copper layers
  {
    await openSetup(bob, "Physical Stackup");
    const b0 = await boardSeq(bob);
    await bob.page.locator('#board-setup button[aria-label^="Copper layers:"]').click();
    await menuItem(bob, "4").click();
    await bob.page.waitForFunction(() => window.sharedcopper.collab.boardSetup.draft["board-stackup"].layers["In2.Cu"], null, { timeout: 30000 });
    const preview = await ev(bob, () => Object.keys(window.sharedcopper.collab.boardSetup.draft["board-stackup"].layers));
    await field(bob, "/layers/F.Cu/thickness").fill("0.07");
    await setupButton(bob, "dielectric 1 material presets").click();
    await menuItem(bob, "FR408-HR").click();
    await bob.page.locator('#board-setup button[aria-label^="F.Mask color:"]').click();
    await menuItem(bob, "Blue").click();
    const total = await ev(bob, () => document.querySelector("#board-setup [data-thickness]")?.textContent ?? "");
    await bob.page.screenshot({ path: join(out, "stackup.png"), fullPage: true });
    await applyAndWait(bob);
    await settled([alice, bob]);
    const stackup = (await boardPieces(alice))["board-stackup"];
    await alice.page.waitForFunction(() => document.querySelector("#layers")?.textContent.includes("In2.Cu"), null, { timeout: 30000 });
    await alice.page.waitForTimeout(500);
    const route = await routeLayers(alice);
    const pcb = await downloadPcb();
    const oneGroup = (await editsSince(alice, b0)) === 1;
    await ev(bob, () => window.sharedcopper.collab.session.undo());
    await settled([alice, bob]);
    const undone = (await boardPieces(alice))["board-stackup"];
    await ev(bob, () => window.sharedcopper.collab.session.redo());
    await settled([alice, bob]);
    const redone = (await boardPieces(alice))["board-stackup"];
    const d1 = stackup.layers["dielectric 1"]?.sublayers?.[0] ?? {};
    step({
      name: "B18 Physical Stackup: four copper layers with a thickness, a material and a colour reach Alice (layers, routing layers) and the downloaded board; undo and redo",
      ...checked({
        preview: ["In1.Cu", "In2.Cu", "dielectric 3"].every((k) => preview.includes(k)),
        oneGroup,
        state: stackup.copper_layers === 4 && stackup.has_stackup && stackup.layers["F.Cu"].thickness === 0.07 && d1.material === "FR408-HR" && d1.epsilon_r === 3.69 && stackup.layers["F.Mask"].color === "Blue",
        thickness: total === `Board thickness from stackup: ${stackup.thickness} mm`,
        route: route.length === 4,
        download: /\(stackup/.test(pcb) && /"In2\.Cu"/.test(pcb) && /\(material "FR408-HR"\)/.test(pcb) && /\(color "Blue"\)/.test(pcb),
        undone: undone.copper_layers === 2 && !undone.layers["In1.Cu"],
        redone: redone.copper_layers === 4 && redone.layers["F.Cu"].thickness === 0.07,
      }),
      preview,
      total,
      route,
    });
  }

  // B19 the rest of the board file's pages
  {
    const b0 = await boardSeq(bob);
    await openSetup(bob, "Board Finish");
    await bob.page.locator('#board-setup button[aria-label^="Copper finish:"]').click();
    await menuItem(bob, "ENIG").click();
    await radio(bob, "/edge_connector", "Yes, bevelled").click();
    await at(bob, "/fill_vias").click();
    await at(bob, "/cap_vias").click();
    await applyAndWait(bob);
    await openSetup(bob, "Solder Mask/Paste");
    await field(bob, "/solder_mask_expansion").fill("0.06");
    await field(bob, "/solder_paste_margin_ratio").fill("-4");
    await applyAndWait(bob);
    await openSetup(bob, "Drill Chart");
    await radio(bob, "/mark_policy", "Letters").click();
    await field(bob, "/symbol_size").fill("2.2");
    await applyAndWait(bob);
    await openSetup(bob, "Formatting");
    await field(bob, "/plot/dashed_line_dash_ratio").fill("9.5");
    await applyAndWait(bob);
    await openSetup(bob, "Zones");
    await entry(bob.page.locator("#board-setup"), "F.Cu X offset (mm)").fill("0.5");
    await applyAndWait(bob);
    await settled([alice, bob]);
    const groups = (await boardSeq(alice)) - b0;
    const pieces = await boardPieces(alice);
    const pcb = await downloadPcb();
    await openSetup(bob, "Solder Mask/Paste");
    const r0 = await boardSeq(bob);
    await field(bob, "/solder_paste_margin_ratio").fill("-200");
    await apply(bob);
    await bob.page.waitForTimeout(800);
    const refusal = await statusOf(bob);
    await bob.page.locator("#board-setup .dlg-actions button", { hasText: "Revert" }).click();
    step({
      name: "B19 Board Finish, Solder Mask/Paste, Drill Chart, dashed lines and hatch offsets reach Alice and the downloaded board; a paste ratio of -200 % is refused",
      ...checked({
        fiveGroups: groups === 5,
        finish: pieces["board-finish"].finish_type === "ENIG" && pieces["board-finish"].cap_vias === true && pieces["board-finish"].edge_connector === "bevelled",
        mask: pieces["board-mask-paste"].solder_mask_expansion === 0.06 && pieces["board-mask-paste"].solder_paste_margin_ratio === -0.04,
        zones: pieces["board-zones"].zone_layer_offsets["F.Cu"]?.x === 0.5,
        download:
          /\(copper_finish "ENIG"\)/.test(pcb) && /\(edge_connector bevelled\)/.test(pcb) && /\(capping yes\)/.test(pcb) &&
          /\(pad_to_mask_clearance 0\.06\)/.test(pcb) && /\(pad_to_paste_clearance_ratio -0\.04\)/.test(pcb) &&
          /\(default_marks letters\)/.test(pcb) && /\(dashed_line_dash_ratio 9\.5/.test(pcb) && /\(hatch_position\s*\(xy 0\.5 0\)/.test(pcb),
        refused: refusal === "Solder paste relative clearance must be at least -100%.",
        nothingSent: (await boardSeq(alice)) === r0,
      }),
      refusal,
    });
  }
  // B21 Microvia Stacks, Tuning Profiles and the net class's profile
  {
    await openSetup(bob, "Microvia Stacks");
    const b0 = await boardSeq(bob);
    await setupButton(bob, "Add Preset").click();
    await field(bob, "/via_stack_presets/0/name").fill("Signal");
    await at(bob, "/via_stack_presets/0/use_netclass").click();
    await field(bob, "/via_stack_presets/0/via_size").fill("0.3");
    await field(bob, "/via_stack_presets/0/via_drill").fill("0.1");
    await applyAndWait(bob);
    await openSetup(bob, "Tuning Profiles");
    await setupButton(bob, "Add Profile").click();
    const name = entry(bob.page.locator("#board-setup"), "Profile 1 name");
    await name.fill("Fast");
    await name.press("Tab");
    await bob.page.locator('#board-setup [data-ptr="/profiles/Fast/target_impedance"]').waitFor();
    await field(bob, "/profiles/Fast/target_impedance").fill("90");
    await radio(bob, "/profiles/Fast/type", "Differential").click();
    await setupButton(bob, "Add Track Propagation to Fast").click();
    await field(bob, "/profiles/Fast/layer_entries/0/width").fill("0.15");
    await field(bob, "/profiles/Fast/layer_entries/0/delay").fill("60");
    await bob.page.screenshot({ path: join(out, "tuning.png") });
    await applyAndWait(bob);
    await openSetup(bob, "Net Classes");
    const row = li(bob, "data-netclass", "HighCurrent");
    await row.locator('button[aria-label^="Tuning Profile:"]').click();
    await menuItem(bob, "Fast").click();
    await applyAndWait(bob);
    await settled([alice, bob]);
    const pieces = await boardPieces(alice);
    const pro = await downloadPro("native");
    const stack = pro.board?.design_settings?.via_stack_presets?.[0];
    const profile = pro.tuning_profiles?.tuning_profiles_impedance_geometric?.[0];
    step({
      name: "B21 a microvia stack preset, a tuning profile with a track propagation row and the net class's Tuning Profile reach Alice and the downloaded project file",
      ...checked({
        groups: (await editsSince(alice, b0)) === 3,
        stack: pieces["board-via-stacks"].via_stack_presets[0]?.name === "Signal" && stack?.via_size === 0.3 && stack?.use_netclass === false,
        profile: profile?.profile_name === "Fast" && profile?.target_impedance === 90 && profile?.type === 1,
        row: profile?.layer_entries?.[0]?.width === 150000 && profile?.layer_entries?.[0]?.delay === 6000000,
        netclass: pro.net_settings?.classes?.find((c) => c.name === "HighCurrent")?.tuning_profile === "Fast",
      }),
      stack,
      profile,
    });
  }

  // B22 Component Classes
  {
    await openSetup(bob, "Component Classes");
    await setupButton(bob, "Add Custom Assignment").click();
    await field(bob, "/assignments/0/component_class").fill("Bypass");
    await setupButton(bob, "Add Condition to Assignment 1").click();
    await menuItem(bob, "Add Reference Condition").click();
    await field(bob, "/assignments/0/conditions/REFERENCE/primary").fill("C201,C202");
    await applyAndWait(bob);
    await settled([alice, bob]);
    const pieces = await boardPieces(alice);
    const pro = await downloadPro("native");
    const r0 = await boardSeq(bob);
    await field(bob, "/assignments/0/component_class").fill("");
    await apply(bob);
    await bob.page.waitForTimeout(800);
    const refusal = await statusOf(bob);
    await bob.page.locator("#board-setup .dlg-actions button", { hasText: "Revert" }).click();
    step({
      name: "B22 a component class assignment reaches Alice and the download; an empty class name is refused",
      ...checked({
        state: pieces["board-component-classes"].assignments[0]?.component_class === "Bypass",
        download: pro.component_class_settings?.assignments?.[0]?.conditions?.REFERENCE?.primary === "C201,C202",
        refused: refusal === "Assignment 1 needs a component class.",
        nothingSent: (await boardSeq(alice)) === r0,
      }),
      refusal,
    });
  }

  // B23 Embedded Files
  {
    const content = Buffer.from("SharedCopper embedded file\n".repeat(40));
    await openSetup(bob, "Embedded Files");
    const b0 = await boardSeq(bob);
    await bob.page.locator('#board-setup input[type="file"]').setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: content });
    await bob.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, b0, { timeout: 30000 });
    await settled([alice, bob]);
    await openSetup(alice, "Embedded Files");
    const listedText = await alice.page.locator('#board-setup li[data-file="notes.txt"]').textContent();
    const [dl] = await Promise.all([
      alice.page.waitForEvent("download", { timeout: 60000 }),
      alice.page.locator('#board-setup li[data-file="notes.txt"] button', { hasText: "Download" }).click(),
    ]);
    const path = join(out, "notes.txt");
    await dl.saveAs(path);
    const same = Buffer.compare(await readFile(path), content) === 0;
    const pcb = await downloadPcb();
    await bob.page.locator('#board-setup li[data-file="notes.txt"] button', { hasText: "Remove" }).click();
    await applyAndWait(bob);
    await settled([alice, bob]);
    const after = await downloadPcb();
    step({
      name: "B23 an embedded file added from the page reaches Alice with its size, downloads byte for byte and is in the board; removed and applied, it is gone",
      ...checked({
        listed: /notes\.txt/.test(listedText) && /1\.1 KiB/.test(listedText),
        same,
        inBoard: /\(embedded_files/.test(pcb) && /"?notes\.txt"?/.test(pcb),
        removed: !/notes\.txt/.test(after),
      }),
      listedText,
    });
  }
  await alice.ctx.close();
  await bob.ctx.close();

  // B20 a board alone with inner layers: removing them asks, then deletes; undo
  {
    const f = new FormData();
    f.append("pcb", new Blob([await readFile(join(demos, "video", "video.kicad_pcb"))]), "video.kicad_pcb");
    f.append("pro", new Blob([await readFile(join(demos, "video", "video.kicad_pro"))]), "video.kicad_pro");
    f.append("title", "Layers");
    f.append("by", "Erin");
    f.set("org", TEST_ORG);
    const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
    const board = await r.json();
    if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(board)}`);
    const solo = await open("Erin", board.url);
    const inner = async () => {
      const res = await fetch(`${base}/api/boards/${board.id}/download?format=native&force=1`);
      const t = await res.text();
      return (t.match(/\(layers? "In[12]\.Cu"/g) ?? []).length;
    };
    const before = await inner();
    await openSetup(solo, "Physical Stackup");
    const b0 = await boardSeq(solo);
    await solo.page.locator('#board-setup button[aria-label^="Copper layers:"]').click();
    await menuItem(solo, "2").click();
    await solo.page.waitForFunction(() => !window.sharedcopper.collab.boardSetup.draft["board-stackup"].layers["In1.Cu"], null, { timeout: 30000 });
    await apply(solo);
    const confirm = solo.page.locator("#board-setup .setup-confirm");
    await confirm.waitFor({ state: "visible", timeout: 30000 });
    const asked = await confirm.textContent();
    await solo.page.screenshot({ path: join(out, "remove-layers.png") });
    await confirm.locator("button", { hasText: "Cancel" }).click();
    await solo.page.waitForTimeout(500);
    const cancelled = (await boardSeq(solo)) === b0 && !(await confirm.isVisible());
    await apply(solo);
    await confirm.waitFor({ state: "visible", timeout: 30000 });
    await confirm.locator("button", { hasText: "Delete Items and Apply" }).click();
    await solo.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, b0, { timeout: 60000 });
    await settled([solo]);
    const removed = await inner();
    const oneGroup = (await editsSince(solo, b0)) === 1;
    const list = await layerList(solo);
    await ev(solo, () => window.sharedcopper.collab.session.undo());
    await settled([solo]);
    const undone = await inner();
    step({
      name: "B20 two copper layers instead of four: asked before deleting the inner layers' items; Cancel sends nothing; confirmed, one group; undo brings them back",
      ...checked({
        asked: /Board items will be deleted: In1.*\(\d+\), In2.*\(\d+\)\./.test(asked),
        cancelled,
        oneGroup,
        removed: before > 0 && removed === 0,
        list: !list.includes("In1.Cu"),
        undone: undone === before,
      }),
      asked,
      before,
      removed,
      undone,
    });
    await solo.ctx.close();
  }

  // B7 a board alone: its own project file, no schematic
  {
    const f = new FormData();
    f.append("pcb", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pcb`))]), `${BOARD}.kicad_pcb`);
    f.append("pro", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
    f.append("title", "Board Setup");
    f.append("by", "Alice");
    f.set("org", TEST_ORG);
    const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
    const board = await r.json();
    if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(board)}`);
    const solo = await open("Carol", board.url);
    await openSetup(solo, "Net Classes");
    const note = await ev(solo, () => [...document.querySelectorAll("#board-setup .dlg-note")].map((n) => n.textContent).join(" "));
    await entry(li(solo, "data-netclass", "Default"), "Clearance (mm)").fill("0.3");
    await applyAndWait(solo);
    await settled([solo]);
    const other = await open("Dave", board.url);
    const dave = await boardPieces(other);
    step({
      name: "B7 a board alone: Board Setup changes its project file (a second page opened later has it); no word of a schematic",
      ...checked({ value: dave["net-settings"].classes.Default.clearance === 0.3, noSchematic: !/schematic/i.test(note) }),
      note,
    });
    // B14 the board's project file (it has the Default's clearance set in B7)
    {
      const pick = async (value) => {
        await solo.page.selectOption("#download-format", value);
        await solo.page.locator("#doc-menu-btn").click();
        const [dl] = await Promise.all([
          solo.page.waitForEvent("download", { timeout: 60000 }),
          solo.page.locator(".popup-menu [role=menuitem]", { hasText: "Download Project File" }).click(),
        ]);
        const path = join(out, `${value}.kicad_pro`);
        await dl.saveAs(path);
        return { name: dl.suggestedFilename(), pro: JSON.parse(await readFile(path, "utf8")) };
      };
      const native = await pick("native");
      const old = await pick("kicad10");
      await solo.page.selectOption("#download-format", "kicad10");
      const cls = (pro) => pro.net_settings?.classes?.find((c) => c.name === "Default")?.clearance;
      step({
        name: "B14 a board alone: Download Project File gives <board>.kicad_pro with its settings, in the nightly's format and for KiCad 10.0",
        ...checked({
          names: native.name === `${BOARD}.kicad_pro` && old.name === `${BOARD}.kicad_pro`,
          native: cls(native.pro) === 0.3,
          kicad10: cls(old.pro) === 0.3,
        }),
        native: native.name,
      });
    }

    // B13 the export report in the page (the server's compat report replaced by one that is lossy, then blocked)
    {
      const report = (over) => ({ ok: true, targetName: "KiCad 10.0", lossy: true, blocked: false, entries: [{ bucket: "drop", feature: "Test feature", detail: "for this test", count: 2 }], ...over });
      let answer = report({});
      let dialogs = 0;
      const urls = [];
      solo.page.on("dialog", (d) => {
        dialogs++;
        void d.dismiss();
      });
      solo.page.on("request", (q) => /\/download\?/.test(q.url()) && urls.push(q.url()));
      await solo.page.route("**/compat?target=10.0", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(answer) }));
      const box = solo.page.locator("#export-report");
      await solo.page.click("#download");
      await box.waitFor({ timeout: 30000 });
      const shown = await box.textContent();
      await solo.page.screenshot({ path: join(out, "export-report.png") });
      await box.locator("button", { hasText: "Cancel" }).click();
      await solo.page.waitForTimeout(300);
      const cancelled = (await box.count()) === 0 && urls.length === 0;
      await solo.page.click("#download");
      const [dl] = await Promise.all([solo.page.waitForEvent("download", { timeout: 60000 }), box.locator("button", { hasText: "Download Anyway" }).click()]);
      answer = report({ ok: false, blocked: true, entries: [{ bucket: "block", feature: "Test blocker", detail: "", count: 1 }] });
      await solo.page.click("#download");
      await box.waitFor({ timeout: 30000 });
      const blocked = await box.textContent();
      const buttons = await box.locator("button").allTextContents();
      await box.locator("button", { hasText: "Close" }).click();
      await solo.page.unroute("**/compat?target=10.0");
      step({
        name: "B13 a lossy KiCad 10.0 export is listed in the page (Cancel downloads nothing, Download Anyway downloads with force); a blocked one offers only Close; no native dialog",
        ...checked({
          listed: /Saving for KiCad 10\.0 changes these features:/.test(shown) && /dropped: Test feature \(2\): for this test/.test(shown),
          cancelled,
          forced: urls.length === 1 && urls[0].includes("force=1") && dl.suggestedFilename().endsWith(".kicad_pcb"),
          blockedText: /This board cannot be saved for KiCad 10\.0:/.test(blocked) && /blocks export: Test blocker \(1\)/.test(blocked),
          onlyClose: JSON.stringify(buttons) === JSON.stringify(["Close"]),
          noDialog: dialogs === 0,
        }),
        shown,
        urls,
      });
    }
    await solo.ctx.close();

    // B24 beside the board: what a page has in it stays inside the panel, also a button named after what it deletes
    const beside = await open("Beside", board.url, { width: 1280, height: 800 });
    await openSetup(beside, "Net Classes");
    const wide = await tooWide(beside.page, "board-setup");
    step({ name: "B24 every page of Board Setup fits its panel, filled in", ...checked({ fits: !Object.keys(wide).length }), wide });
    await beside.ctx.close();

    // B8 phone width
    await other.ctx.close();
    const phone = await open("Phone", board.url, { width: 390, height: 844 }, true);
    await openSetup(phone, "Net Classes", true);
    const f1 = await fit(phone, "board-setup");
    await openSetup(phone, "Text Variables", true);
    const f2 = await fit(phone, "board-setup");
    const pageNow = await ev(phone, () => window.sharedcopper.collab.boardSetup.page);
    const long = {};
    for (const label of ["Board Editor Layers", "Physical Stackup", "Board Finish", "Defaults", "Pre-defined Sizes", "Microvia Stacks", "Zones", "Teardrops", "Tuning Profiles", "Component Classes", "Violation Severity", "Embedded Files"]) {
      await openSetup(phone, label, true);
      long[label] = fits(await fit(phone, "board-setup"));
    }
    await phone.page.screenshot({ path: join(out, "phone.png") });
    step({ name: "B8 phone width (390 px): the Board Setup panel fits; a tap changes the page", ...checked({ netClasses: fits(f1), textVariables: fits(f2), tapped: pageNow === "text-variables", ...long }), f1, f2 });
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
