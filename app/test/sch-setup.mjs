// SPDX-License-Identifier: AGPL-3.0-or-later
// M10 d end to end: eeschema's Schematic Setup as project-settings ops (core-harness/src/sch_setup.h,
// app/src/schematic/setup-panel.ts) with the document server (data dir) and headless Chromium pages (Alice,
// Bob) on one project (KiCad's complex_hierarchy demo).
//   D1  Formatting: Alice's changes (a chip, two entries) are one op on the page's item, its changed values
//       listed; Bob's copy and panel have them; the project file holds them under KiCad's keys
//   D2  a connection grid under 25 mils is refused with KiCad's message; nothing is sent; Revert
//   D3  two people on one page: Alice's unapplied severity change is kept under Bob's applied one (she is
//       told); both values stay (the per-value merge)
//   D4  undo of Alice's change puts back only her value; Bob's stays
//   D5  Field Name Templates: a name with white space asks KiCad's question and is trimmed; a mandatory
//       field's name is refused with KiCad's message
//   D6  Pin Conflicts Map: a cell cycles to a warning and sets both halves; Compare Symbol with Library
//   D7  Annotation: the unit notation; Annotate's order joins its group as the project's setting
//   D8  after a reload the settings come from the server's copy
//   D9  phone width (390 px): the panel and the pin map fit; a tap changes a page
//   D10 Net Classes (M10 d2): a class added, named, with a wire thickness, a colour and an assignment: one op on
//       the schematic and the same change on the board; Bob's panel, both boards and the project file have it
//   D11 a class name in use is refused with KiCad's message; two people changing different classes keep both
//   D12 Text Variables: Bob's variable is in the project file and on the board; an empty name is refused
//   D13 Bus Alias Definitions: Alice's alias reaches Bob and the project file
//   D14 Embedded Files: two files embedded at once; Bob downloads one (same bytes), removes the other, embeds
//       fonts; the root sheet file holds them
//   D15 Net Chains: a chain made through the core (Create Net Chain) is renamed and given a chain class and a
//       colour by Bob (one group of two ops); the class reaches the board; an invalid name is refused
//   D16 phone width: the Net Classes and Net Chains pages fit
// Then the project downloaded for KiCad 10.0 is written to <out>/kicad10/ for
// scripts/compare/sch-v10-check.sh; its .kicad_pro has the settings.
//
//   node sch-setup.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --fplib <dir> --symlib <dir>
//                      --app <dist> --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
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
const port = Number(opt("port", "8779"));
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

const setupOf = (p) => ev(p, () => {
  const s = window.sharedcopper.project.setup;
  return { page: s.page, base: s.base, draft: s.draft, shown: s.shown };
});
const proOf = (srv) => JSON.parse(srv.files[`${PROJECT}.kicad_pro`] ?? "{}");
const openSetup = async (p, label, tap = false) => {
  const btn = p.page.locator('#sch-draw [data-action="setup"]');
  const opening = !(await ev(p, () => window.sharedcopper.project.setup.shown));
  if (opening) await (tap ? btn.tap() : btn.click());
  await p.page.waitForFunction(() => window.sharedcopper.project.setup.shown && window.sharedcopper.project.setup.setup, null, { timeout: 30000 });
  // (the panel scrolls into view once it has its pages: let it settle before aiming at a chip)
  if (opening) await p.page.waitForTimeout(400);
  const before = await ev(p, () => window.sharedcopper.project.setup.page);
  const tab = p.page.locator("#sch-setup .segmented [role=radio]", { hasText: label });
  await (tap ? tab.first().tap() : tab.first().click());
  await p.page
    .waitForFunction((l) => document.querySelector("#sch-setup .segmented [role=radio][aria-checked=true]")?.textContent === l, label, { timeout: 10000 })
    .catch(async (e) => {
      const pager = await ev(p, () => [...document.querySelectorAll("#sch-setup .segmented")[0].children].map((b) => {
        const r = b.getBoundingClientRect();
        return `${b.textContent}:${b.getAttribute("aria-checked")}@${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)}x${Math.round(r.height)}`;
      }));
      throw new Error(`${e.message}: page before ${before}, after ${await ev(p, () => window.sharedcopper.project.setup.page)}; the page chips ${JSON.stringify(pager)}`);
    });
};
const applySetup = async (p) => {
  const seq0 = await ev(p, () => window.sharedcopper.project.session.serverSeq);
  await p.page.locator("#sch-setup .dlg-actions .primary-btn", { hasText: "Apply" }).click();
  await p.page.waitForFunction((s) => window.sharedcopper.project.session.serverSeq > s, seq0, { timeout: 30000 });
};
const statusOf = (p) => ev(p, () => document.querySelector("#sch-setup [role=status]")?.textContent ?? "");
const exact = (t) => new RegExp(`^${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
const row = (p, title) => p.page.locator("#sch-setup .setup-row", { has: p.page.locator(".setup-label", { hasText: exact(title) }) }).first();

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

  // D1 Formatting: Alice's changes are one op on the page's item; Bob's copy and panel have them; the
  // project file holds them under KiCad's keys
  {
    const seq0 = (await schServer()).seq;
    await openSetup(alice, "Formatting");
    await row(alice, "Junction dot size").locator("[role=radio]", { hasText: "Largest" }).click();
    await alice.page.locator('#sch-setup [data-ptr="/drawing/default_text_size"] input').fill("60");
    await alice.page.locator('#sch-setup [data-ptr="/drawing/label_size_ratio"] input').fill("40");
    await applySetup(alice);
    const c = await converge([alice, bob]);
    const ops = await ev(alice, () => window.sharedcopper.project.session.lastOps?.map((o) => ({ kiid: o.kiid, props: o.props, complete: o.complete })) ?? []);
    await openSetup(bob, "Formatting");
    const sb = await setupOf(bob);
    const pro = proOf(await schServer());
    step({
      name: "D1 Formatting: Alice's changes are one op on the page's item (its changed values listed); Bob's copy and panel have them; the project file holds them",
      ...checked({
        converged: c.converged,
        oneGroup: (await schServer()).seq === seq0 + 1,
        oneOp: ops.length === 1 && ops[0].kiid === "sch-formatting" && ops[0].complete === true,
        props: JSON.stringify([...(ops[0]?.props ?? [])].sort()) === JSON.stringify(["/drawing/default_text_size", "/drawing/junction_size_choice", "/drawing/label_size_ratio"]),
        bobPanel: sb.base["sch-formatting"].drawing.junction_size_choice === 5 && sb.base["sch-formatting"].drawing.default_text_size === 60,
        bobChip: (await row(bob, "Junction dot size").locator("[role=radio][aria-checked=true]").textContent()) === "Largest",
        file: pro.schematic?.drawing?.default_text_size === 60 && pro.schematic?.drawing?.junction_size_choice === 5 && Math.abs(pro.schematic?.drawing?.label_size_ratio - 0.4) < 1e-9,
      }),
      ops,
    });
  }

  // D2 KiCad's checks: a connection grid under 25 mils is refused with KiCad's message, nothing sent
  {
    const seq0 = (await schServer()).seq;
    await alice.page.locator('#sch-setup [data-ptr="/connection_grid_size"] input').fill("10");
    await alice.page.locator("#sch-setup .dlg-actions .primary-btn", { hasText: "Apply" }).click();
    await alice.page.waitForTimeout(300);
    const msg = await statusOf(alice);
    await alice.page.locator("#sch-setup .dlg-actions button", { hasText: "Revert" }).click();
    step({
      name: "D2 a connection grid under 25 mils is refused with KiCad's message; nothing is sent; Revert puts the page back",
      ...checked({
        message: msg === "Connection grid must be at least 25 mils.",
        noOp: (await schServer()).seq === seq0,
        reverted: (await setupOf(alice)).draft["sch-formatting"].connection_grid_size === (await setupOf(alice)).base["sch-formatting"].connection_grid_size,
      }),
      msg,
    });
  }

  // D3 two people on one page: Alice's unapplied severity change survives Bob's applied one, and both stay
  {
    await openSetup(alice, "Violation Severity");
    await openSetup(bob, "Violation Severity");
    const seq0 = (await schServer()).seq;
    await row(alice, "Pin not connected").locator("[role=radio]", { hasText: "Warning" }).click();
    await row(bob, "Input Power pin not driven by any Output Power pins").locator("[role=radio]", { hasText: "Ignore" }).click();
    await applySetup(bob);
    await converge([alice, bob]);
    await alice.page.waitForFunction(() => window.sharedcopper.project.setup.base["erc-severities"].rule_severities.power_pin_not_driven === "ignore", null, { timeout: 30000 });
    const kept = (await setupOf(alice)).draft["erc-severities"].rule_severities;
    const note = await statusOf(alice);
    await applySetup(alice);
    const c = await converge([alice, bob]);
    const pro = proOf(await schServer());
    step({
      name: "D3 two people on one page: Alice's unapplied change is kept under Bob's applied one (and she is told); both values stay",
      ...checked({
        converged: c.converged,
        twoGroups: (await schServer()).seq === seq0 + 2,
        keptWhileOpen: kept.pin_not_connected === "warning" && kept.power_pin_not_driven === "ignore",
        told: note === "Someone else updated these settings. Your unapplied changes were kept.",
        both: pro.erc?.rule_severities?.pin_not_connected === "warning" && pro.erc?.rule_severities?.power_pin_not_driven === "ignore",
      }),
      note,
    });
  }

  // D4 undo puts back only what the op changed: Bob's value stays
  {
    const seq0 = (await schServer()).seq;
    await ev(alice, () => window.sharedcopper.project.undo());
    await alice.page.waitForFunction((s) => window.sharedcopper.project.session.serverSeq > s, seq0, { timeout: 30000 });
    const c = await converge([alice, bob]);
    const pro = proOf(await schServer());
    await alice.page.waitForFunction(() => window.sharedcopper.project.setup.base["erc-severities"].rule_severities.pin_not_connected === "error", null, { timeout: 30000 });
    step({
      name: "D4 undo of Alice's severity change puts back only her value; Bob's stays; her panel follows",
      ...checked({
        converged: c.converged,
        oneGroup: (await schServer()).seq === seq0 + 1,
        hersBack: pro.erc?.rule_severities?.pin_not_connected === "error",
        bobsStays: pro.erc?.rule_severities?.power_pin_not_driven === "ignore",
        chip: (await row(alice, "Pin not connected").locator("[role=radio][aria-checked=true]").textContent()) === "Error",
      }),
    });
  }

  // D5 Field Name Templates: added and named; a name with white space asks KiCad's question; a mandatory
  // field's name is refused with KiCad's message
  {
    await openSetup(bob, "Field Name Templates");
    await bob.page.locator("#sch-setup button", { hasText: "Add Field" }).click();
    await bob.page.locator('#sch-setup li[data-field="0"] input').fill(" MPN ");
    await bob.page.locator("#sch-setup .dlg-actions .primary-btn", { hasText: "Apply" }).click();
    await bob.page.locator("#sch-setup .setup-confirm:not([hidden])").waitFor({ timeout: 10000 });
    const question = await bob.page.locator("#sch-setup .setup-confirm strong").textContent();
    const seq0 = (await schServer()).seq;
    await bob.page.locator("#sch-setup .setup-confirm button", { hasText: "Remove White Space" }).click();
    await bob.page.waitForFunction((s) => window.sharedcopper.project.session.serverSeq > s, seq0, { timeout: 30000 });
    const c = await converge([alice, bob]);
    const pro = proOf(await schServer());
    await bob.page.locator("#sch-setup button", { hasText: "Add Field" }).click();
    await bob.page.locator('#sch-setup li[data-field="1"] input').fill("Value");
    const seq1 = (await schServer()).seq;
    await bob.page.locator("#sch-setup .dlg-actions .primary-btn", { hasText: "Apply" }).click();
    await bob.page.waitForTimeout(500);
    const refused = await statusOf(bob);
    await bob.page.locator("#sch-setup .dlg-actions button", { hasText: "Revert" }).click();
    step({
      name: "D5 Field Name Templates: a name with white space asks KiCad's question and is trimmed; a mandatory field's name is refused with KiCad's message",
      ...checked({
        question: question === "The field name ' MPN ' contains trailing and/or leading white space.",
        converged: c.converged,
        file: JSON.stringify(pro.schematic?.drawing?.field_names) === JSON.stringify([{ name: "MPN", url: false, visible: false }]),
        refused: refused === "Field name template 'Value' already exists as a mandatory field.",
        noOp: (await schServer()).seq === seq1,
      }),
      fieldNames: pro.schematic?.drawing?.field_names,
      refused,
    });
  }

  // D6 Pin Conflicts Map: a cell cycles no error -> warning -> error and sets both halves; Compare Symbol
  // with Library's switches; each Apply one op
  {
    await openSetup(alice, "Pin Conflicts Map");
    const seq0 = (await schServer()).seq;
    // Output (row 2) to Input (column 1): no error -> warning
    await alice.page.locator('#sch-setup [data-ptr="/pin_map/1/0"]').click();
    const label = await alice.page.locator('#sch-setup [data-ptr="/pin_map/1/0"]').getAttribute("aria-label");
    await applySetup(alice);
    await openSetup(alice, "Compare Symbol with Library");
    await alice.page.locator('#sch-setup [data-ptr="/compare_symbols/field_texts"]').click();
    await applySetup(alice);
    const c = await converge([alice, bob]);
    const pro = proOf(await schServer());
    step({
      name: "D6 Pin Conflicts Map: a cell cycles to a warning and sets both halves; Compare Symbol with Library's switch; one op each",
      ...checked({
        converged: c.converged,
        twoGroups: (await schServer()).seq === seq0 + 2,
        label: label === "Output Pin and Input Pin: Generate warning",
        both: pro.erc?.pin_map?.[1]?.[0] === 1 && pro.erc?.pin_map?.[0]?.[1] === 1,
        parity: pro.schematic?.compare_symbols?.field_texts === false,
      }),
      label,
    });
  }

  // D7 Annotation: the unit notation is the project's; Annotate's order and numbering join its group
  {
    await openSetup(bob, "Annotation");
    await row(bob, "Symbol unit notation").locator("[role=radio]", { hasText: ".1" }).click();
    await applySetup(bob);
    const c1 = await converge([alice, bob]);
    const seq0 = (await schServer()).seq;
    await alice.page.locator('#sch-draw [data-action="annotate"]').click();
    await alice.page.locator("#sch-annotate [role=radio]", { hasText: "Sort by Y" }).click();
    await alice.page.locator("#sch-annotate .primary-btn", { hasText: "Annotate" }).click();
    await alice.page.waitForFunction((s) => window.sharedcopper.project.session.serverSeq > s, seq0, { timeout: 30000 });
    const c2 = await converge([alice, bob]);
    const ops = await ev(alice, () => window.sharedcopper.project.session.lastOps?.map((o) => o.kiid) ?? []);
    await bob.page.waitForFunction(() => window.sharedcopper.project.setup.base.annotation.annotation.sort_order === 1, null, { timeout: 30000 });
    const pro = proOf(await schServer());
    step({
      name: "D7 Annotation: the unit notation is the project's (one op); Annotate's order joins its group as the project's; Bob's page follows",
      ...checked({
        converged: c1.converged && c2.converged,
        oneGroup: (await schServer()).seq === seq0 + 1,
        itemOp: ops.includes("annotation"),
        file: pro.schematic?.subpart_id_separator === 46 && pro.schematic?.subpart_first_id === 49 && pro.schematic?.annotation?.sort_order === 1,
        bobChip: (await bob.page.locator("#sch-setup [role=radio][aria-checked=true]", { hasText: "Sort symbols by Y position" }).count()) === 1,
      }),
      ops: ops.slice(0, 6),
    });
  }

  // D8 a page opened again after a reload: the settings came from the server's copy
  {
    await bob.page.reload();
    await bob.page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.setup, null, { timeout: 180000 });
    await ev(bob, () => window.sharedcopper.project.setMode("sch"));
    await openSetup(bob, "Formatting");
    const sb = await setupOf(bob);
    step({
      name: "D8 after a reload Bob's Setup shows the project's settings (the server's copy)",
      ...checked({
        textSize: sb.base["sch-formatting"].drawing.default_text_size === 60,
        severities: sb.base["erc-severities"].rule_severities.power_pin_not_driven === "ignore",
        fields: sb.base["field-templates"].schematic.drawing.field_names[0]?.name === "MPN",
      }),
    });
  }

  // D17 beside the sheet: what a page has in it stays inside the panel, also the pin map's 12 columns
  {
    const beside = await open("Beside", { width: 1280, height: 800 });
    await ev(beside, () => window.sharedcopper.project.setMode("sch"));
    await openSetup(beside, "Net Classes");
    const wide = await tooWide(beside.page, "sch-setup");
    step({ name: "D17 every page of Schematic Setup fits its panel, filled in", ...checked({ fits: !Object.keys(wide).length }), wide });
    await beside.ctx.close();
  }

  // D9 phone width: the panel and the pin map fit; a tap on a chip changes the page
  {
    const phone = await open("Phone", { width: 390, height: 844 }, true);
    await ev(phone, () => window.sharedcopper.project.setMode("sch"));
    await openSetup(phone, "Pin Conflicts Map", true);
    const f1 = await fit(phone, "sch-setup");
    const table = await ev(phone, () => {
      const t = document.querySelector("#sch-setup .pinmap").getBoundingClientRect();
      return { right: t.right, client: document.documentElement.clientWidth };
    });
    await phone.page.locator("#sch-setup .segmented [role=radio]", { hasText: "Formatting" }).tap();
    await phone.page.waitForTimeout(200);
    const f2 = await fit(phone, "sch-setup");
    const seq0 = (await schServer()).seq;
    await row(phone, "Hop-over size").locator("[role=radio]", { hasText: "Small" }).first().tap();
    const dirty = await ev(phone, () => window.sharedcopper.project.setup.dirty());
    step({
      name: "D9 phone width (390 px): the Setup panel and the pin map fit; a tap on a chip changes the page (nothing sent before Apply)",
      ...checked({ pinMap: fits(f1) && table.right <= table.client, formatting: fits(f2), dirty: dirty === true, noOp: (await schServer()).seq === seq0 }),
      f1,
      f2,
      table,
    });
    await phone.ctx.close();
  }

  // ---- M10 d2: the Project and Schematic Data pages
  const boardSeq = (p) => ev(p, () => window.sharedcopper.collab.session.serverSeq);
  const boardSettled = async (pages) => {
    await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.session.settled(20000))));
    const t = Date.now();
    while (Date.now() - t < 20000) {
      const seqs = await Promise.all(pages.map(boardSeq));
      if (seqs.every((s) => s === seqs[0])) return seqs[0];
      await new Promise((r) => setTimeout(r, 200));
    }
    return -1;
  };
  const piecesOf = (p) => ev(p, () => window.sharedcopper.project.boardPieces().then((r) => r.pieces));
  const li = (p, attr, value) => p.page.locator(`#sch-setup li[${attr}="${value}"]`);
  const entry = (loc, label) => loc.locator(".entry", { has: loc.page().locator("label", { hasText: exact(label) }) }).locator("input");

  // D10 Net Classes: a class added, named, given a wire thickness and a colour, an assignment to it; one
  // op on the schematic and the same change on the board; Bob's panel, both boards and the file have it
  {
    const seq0 = (await schServer()).seq;
    const b0 = await boardSeq(alice);
    await openSetup(alice, "Net Classes");
    await alice.page.locator("#sch-setup button", { hasText: "Add Net Class" }).click();
    const row0 = li(alice, "data-netclass", "Untitled Net Class");
    await entry(row0, "Name").fill("HighSpeed");
    const row1 = li(alice, "data-netclass", "HighSpeed");
    await entry(row1, "Wire thickness (mils)").fill("10");
    await entry(row1, "Color").fill("#0000c2");
    await alice.page.locator("#sch-setup button", { hasText: "Add Assignment" }).click();
    await entry(li(alice, "data-pattern", "0"), "Pattern").fill("/VCC*");
    await ev(alice, () => {
      const s = window.sharedcopper.project.setup;
      s.set("/netclass_patterns", s.get("/netclass_patterns").map((p, i) => (i === 0 ? { ...p, netclass: "HighSpeed" } : p)));
    });
    await applySetup(alice);
    const c = await converge([alice, bob]);
    const bs = await boardSettled([alice, bob]);
    const ops = await ev(alice, () => window.sharedcopper.project.session.lastOps?.map((o) => ({ kiid: o.kiid, props: o.props })) ?? []);
    const [pa, pb] = [await piecesOf(alice), await piecesOf(bob)];
    await openSetup(bob, "Net Classes");
    const sb = await setupOf(bob);
    const pro = proOf(await schServer());
    const hs = pro.net_settings?.classes?.find((x) => x.name === "HighSpeed");
    step({
      name: "D10 Net Classes: a class added with a wire thickness, a colour and an assignment is one op on the schematic and the same change on the board; Bob's panel, both boards and the project file have it",
      ...checked({
        converged: c.converged,
        oneGroup: (await schServer()).seq === seq0 + 1,
        oneOp: ops.length === 1 && ops[0].kiid === "net-settings",
        boardGroup: bs === b0 + 1,
        boards: pa?.["net-settings"]?.classes?.HighSpeed?.wire_width === 10 && JSON.stringify(pa) === JSON.stringify(pb),
        bobPanel: sb.base["net-settings"].classes.HighSpeed?.schematic_color === "rgb(0, 0, 194)",
        file: hs?.wire_width === 10 && pro.net_settings?.netclass_patterns?.some((p) => p.pattern === "/VCC*" && p.netclass === "HighSpeed"),
      }),
      ops,
      bs,
      b0,
    });
  }

  // D11 Net Classes, KiCad's checks: a name in use (case aside) is refused with KiCad's message; two people
  // change different classes and both keep theirs
  {
    const seq0 = (await schServer()).seq;
    await alice.page.locator("#sch-setup button", { hasText: "Add Net Class" }).click();
    await entry(li(alice, "data-netclass", "Untitled Net Class"), "Name").fill("highspeed");
    await alice.page.locator("#sch-setup .dlg-actions .primary-btn", { hasText: "Apply" }).click();
    await alice.page.waitForTimeout(300);
    const msg = await statusOf(alice);
    await alice.page.locator("#sch-setup .dlg-actions button", { hasText: "Revert" }).click();
    await entry(li(alice, "data-netclass", "HighSpeed"), "Bus thickness (mils)").fill("16");
    await entry(li(bob, "data-netclass", "Default"), "Wire thickness (mils)").fill("8");
    await applySetup(bob);
    await converge([alice, bob]);
    await alice.page.waitForFunction(() => window.sharedcopper.project.setup.base["net-settings"].classes.Default.wire_width === 8, null, { timeout: 30000 });
    await applySetup(alice);
    const c = await converge([alice, bob]);
    await boardSettled([alice, bob]);
    const pro = proOf(await schServer());
    const cls = Object.fromEntries((pro.net_settings?.classes ?? []).map((x) => [x.name, x]));
    const pa = await piecesOf(alice);
    step({
      name: "D11 Net Classes: a name already in use is refused with KiCad's message; two people changing different classes both keep theirs (schematic and board)",
      ...checked({
        message: msg === "Netclass name already in use.",
        converged: c.converged,
        twoGroups: (await schServer()).seq === seq0 + 2,
        both: cls.Default?.wire_width === 8 && cls.HighSpeed?.bus_width === 16,
        board: pa?.["net-settings"]?.classes?.Default?.wire_width === 8 && pa?.["net-settings"]?.classes?.HighSpeed?.bus_width === 16,
      }),
      msg,
    });
  }

  // D12 Text Variables: Bob adds a variable; the schematic and the board have it; an empty name is refused
  {
    await openSetup(bob, "Text Variables");
    await bob.page.locator("#sch-setup button", { hasText: "Add Variable" }).click();
    const row0 = li(bob, "data-variable", "VARIABLE");
    await entry(row0, "Text Substitution").fill("B");
    await entry(row0, "Variable Name").fill("REVISION");
    await applySetup(bob);
    const c = await converge([alice, bob]);
    await boardSettled([alice, bob]);
    const pro = proOf(await schServer());
    const pa = await piecesOf(alice);
    await bob.page.locator("#sch-setup button", { hasText: "Add Variable" }).click();
    await entry(li(bob, "data-variable", "VARIABLE"), "Variable Name").fill("");
    await bob.page.locator("#sch-setup .dlg-actions .primary-btn", { hasText: "Apply" }).click();
    await bob.page.waitForTimeout(300);
    const msg = await statusOf(bob);
    await bob.page.locator("#sch-setup .dlg-actions button", { hasText: "Revert" }).click();
    step({
      name: "D12 Text Variables: Bob's variable is in the schematic's project file and on the board; an empty name is refused with KiCad's message",
      ...checked({
        converged: c.converged,
        file: pro.text_variables?.REVISION === "B",
        board: pa?.["text-variables"]?.text_variables?.REVISION === "B",
        message: msg === "Variable name cannot be empty.",
      }),
      msg,
    });
  }

  // D13 Bus Alias Definitions: Alice's alias reaches Bob's copy and the project file
  {
    await openSetup(alice, "Bus Alias Definitions");
    await alice.page.locator("#sch-setup button", { hasText: "Add Alias" }).click();
    const row0 = li(alice, "data-alias", "ALIAS");
    await entry(row0, "Members").fill("D0 D1 D2 D3");
    await entry(row0, "Alias").fill("DATA");
    await applySetup(alice);
    const c = await converge([alice, bob]);
    await openSetup(bob, "Bus Alias Definitions");
    const sb = await setupOf(bob);
    const pro = proOf(await schServer());
    step({
      name: "D13 Bus Alias Definitions: Alice's alias reaches Bob's copy and panel and the project file",
      ...checked({
        converged: c.converged,
        bob: JSON.stringify(sb.base["bus-aliases"].schematic?.bus_aliases?.DATA) === JSON.stringify(["D0", "D1", "D2", "D3"]),
        file: JSON.stringify(pro.schematic?.bus_aliases?.DATA) === JSON.stringify(["D0", "D1", "D2", "D3"]),
      }),
    });
  }

  // D14 Embedded Files: Alice embeds two files (at once); Bob downloads one with the same bytes; Bob removes the
  // other and turns on "Embed fonts" (Apply); the root sheet file holds them
  {
    const text = "SharedCopper embedded file\nsecond line\n";
    await openSetup(alice, "Embedded Files");
    await alice.page.locator("#sch-setup input[type=file]").setInputFiles([
      { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from(text) },
      { name: "spare.txt", mimeType: "text/plain", buffer: Buffer.from("spare\n") },
    ]);
    await alice.page.waitForFunction(() => Object.keys(window.sharedcopper.project.setup.base["embedded-files"].files).length === 2, null, { timeout: 30000 });
    let c = await converge([alice, bob]);
    await openSetup(bob, "Embedded Files");
    const [download] = await Promise.all([bob.page.waitForEvent("download"), li(bob, "data-file", "notes.txt").locator("button", { hasText: "Download" }).click()]);
    const got = await readFile(await download.path(), "utf8");
    await li(bob, "data-file", "spare.txt").locator("button", { hasText: "Remove" }).click();
    await bob.page.locator('#sch-setup [data-ptr="/embedded_fonts"]').click();
    await applySetup(bob);
    const c2 = await converge([alice, bob]);
    const root = (await schServer()).files[`${PROJECT}.kicad_sch`] ?? "";
    step({
      name: "D14 Embedded Files: two files embedded at once reach Bob, who downloads one (same bytes), removes the other and embeds fonts; the root sheet file holds them",
      ...checked({
        converged: c.converged && c2.converged,
        download: got === text,
        rootHas: root.includes('(name "notes.txt")') && !root.includes('(name "spare.txt")'),
        fonts: root.includes("(embedded_fonts yes)"),
      }),
    });
  }

  // D15 Net Chains: a chain made by Alice (desktop KiCad's Create Net Chain, through the core) is listed for
  // Bob, who renames it, gives it a chain class and a colour; one group of two ops (the chain, its class) and
  // the class on the board too; an invalid name is refused with KiCad's message
  {
    const made = await ev(alice, () => window.sharedcopper.project.createNetChain("CHAIN_A"));
    let c = await converge([alice, bob]);
    await openSetup(bob, "Net Chains");
    const listed = (await setupOf(bob)).base["net-chains"].chains;
    let renamed = false, cls = false, color = false, board = false, oneGroup = false, msg = "";
    if (made.ok && listed.CHAIN_A) {
      const seq0 = (await schServer()).seq;
      const row0 = li(bob, "data-chain", "CHAIN_A");
      await entry(row0, "Name").fill("CHAIN A");
      await bob.page.locator("#sch-setup .dlg-actions .primary-btn", { hasText: "Apply" }).click();
      await bob.page.waitForTimeout(300);
      msg = await statusOf(bob);
      await entry(row0, "Name").fill("CHAIN_B");
      const row1 = li(bob, "data-chain", "CHAIN_B");
      await entry(row1, "Chain class").fill("Clocks");
      await entry(row1, "Color").fill("#c81e1e");
      await applySetup(bob);
      c = await converge([alice, bob]);
      await boardSettled([alice, bob]);
      const sa = await setupOf(alice);
      const pa = await piecesOf(alice);
      oneGroup = (await schServer()).seq === seq0 + 1;
      renamed = !!sa.base["net-chains"].chains.CHAIN_B && !sa.base["net-chains"].chains.CHAIN_A;
      cls = sa.base["net-chains"].net_chain_classes.CHAIN_B === "Clocks";
      color = sa.base["net-chains"].chains.CHAIN_B?.color === "rgb(200, 30, 30)";
      board = pa?.["net-settings"]?.net_chain_classes?.CHAIN_B === "Clocks";
    }
    const root = (await schServer()).files[`${PROJECT}.kicad_sch`] ?? "";
    step({
      name: "D15 Net Chains: a chain Alice makes is listed for Bob, who renames it and gives it a chain class and a colour (one group); the class is on the board too; an invalid name is refused",
      ...checked({ made: made.ok === true, listed: !!listed.CHAIN_A, converged: c.converged, oneGroup, renamed, cls, color, board,
        message: msg === "Net chain name 'CHAIN A' contains invalid characters.", file: root.includes('(net_chain "CHAIN_B"') }),
      made,
      msg,
    });
  }

  // D16 phone width: the Net Classes and Net Chains pages fit
  {
    const phone = await open("Phone", { width: 390, height: 844 }, true);
    await ev(phone, () => window.sharedcopper.project.setMode("sch"));
    await openSetup(phone, "Net Classes", true);
    const f1 = await fit(phone, "sch-setup");
    await openSetup(phone, "Net Chains", true);
    const f2 = await fit(phone, "sch-setup");
    step({ name: "D16 phone width (390 px): the Net Classes and Net Chains pages fit", ...checked({ netClasses: fits(f1), netChains: fits(f2) }), f1, f2 });
    await phone.ctx.close();
  }

  // The project for KiCad 10.0, for the round trip: its project file has the settings
  {
    const res = await fetch(`${base}/api/projects/${projectId}/download?format=kicad10&force=1`);
    const z = res.ok ? unzipSync(new Uint8Array(await res.arrayBuffer())) : {};
    const dir = join(out, "kicad10");
    for (const [n, d] of Object.entries(z)) {
      const p = join(dir, n.replace(new RegExp(`^${PROJECT}/`), ""));
      await mkdir(join(p, ".."), { recursive: true });
      await writeFile(p, d);
    }
    const proText = Object.entries(z).filter(([n]) => n.endsWith(".kicad_pro")).map(([, d]) => new TextDecoder().decode(d)).join("");
    const pro = proText ? JSON.parse(proText) : {};
    step({
      name: "the project downloaded for KiCad 10.0 has the Setup settings in its project file",
      ...checked({
        ok: res.ok,
        textSize: pro.schematic?.drawing?.default_text_size === 60,
        pinMap: pro.erc?.pin_map?.[1]?.[0] === 1,
        severity: pro.erc?.rule_severities?.power_pin_not_driven === "ignore",
        fields: pro.schematic?.drawing?.field_names?.[0]?.name === "MPN",
      }),
      files: Object.keys(z),
    });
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
