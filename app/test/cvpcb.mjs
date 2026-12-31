// SPDX-License-Identifier: AGPL-3.0-or-later
// M10 b end to end: Assign Footprints (CvPcb's model, core-harness/src/cvpcb.h) with the document server
// (data dir) and headless Chromium pages (Alice, Bob) on one project (KiCad's complex_hierarchy demo).
//   C1  the edit actions open Assign Footprints: CvPcb's symbol list (sorted by reference), every
//       library footprint, CvPcb's three filter toggles off; nothing sent
//   C2  CvPcb's filters on a resistor: its footprint filters (R_*), its pin count, a library with a
//       search text: each narrows the list as KiCad's FOOTPRINT_FILTER does
//   C3  a footprint's preview; Assign Footprint (the button, a double click) keeps the choice in the
//       panel's list and moves to the next symbol; nothing sent
//   C4  Apply: one op group on the schematic; Bob's schematic has both footprints
//   C5  undo of Apply is one step everywhere; redo brings it back
//   C6  Bob's panel shows Alice's assignment; his Delete Footprint Assignment reaches Alice's panel
//   C9  Import File… with an equivalence file: footprints by value, for symbols without one only
//   C8  Import File… stages a footprint association file's footprints that differ, says how many, and sends nothing
//   C7  phone width (390 px): the panel fits; taps pick a footprint and apply it
// Then the project downloaded for KiCad 10.0 is written to <out>/kicad10/ for
// scripts/compare/sch-v10-check.sh.
//
//   node cvpcb.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --fplib <dir> --symlib <dir>
//                  --app <dist> --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { journalEntries } from "./journal.mjs";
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
const port = Number(opt("port", "8776"));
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
const logs = [];
let projectId = "";
/** The project's page (the upload's url: /<org>/<repo>). */
let projectUrl = "";
let boardId = "";

async function open(name, viewport = { width: 1400, height: 900 }, touch = false) {
  const ctx = await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${name} ${m.type()}: ${m.text()}`));
  await page.goto(`${base}${projectUrl}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session && window.sharedcopper.collab?.session, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  return { ctx, page, name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const schServer = async () => (await (await fetch(`${base}/api/projects/${projectId}/schematic`)).json());
const boardServer = async () => (await (await fetch(`${base}/api/boards/${boardId}`)).json());
const boardSeq = async () => (await boardServer()).seq;
const journal = () => journalEntries(join(dataDir, "boards", boardId, "journal.jsonl"));

/** Every page applied the server's latest groups (board and schematic) and agrees with it. */
async function converge(pages) {
  const t = Date.now();
  let last = null;
  while (Date.now() - t < 30000) {
    await Promise.all(pages.map((p) => ev(p, () => Promise.all([window.sharedcopper.project.session.settled(20000), window.sharedcopper.collab.session.settled(20000)]))));
    const srv = await schServer();
    const bseq = await boardSeq();
    const seqs = await Promise.all(pages.map((p) => ev(p, () => [window.sharedcopper.project.session.serverSeq, window.sharedcopper.collab.session.serverSeq])));
    if (seqs.every(([s, b]) => s === srv.seq && b === bseq)) {
      const sheets = await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.project.save())));
      const boards = await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.boardHash())));
      const serverBoard = await ev(pages[0], () => window.sharedcopper.collab.serverHash());
      const schAgree = sheets.every((f) => JSON.stringify(f) === JSON.stringify(srv.files));
      const boardAgree = boards.every((h) => JSON.stringify(h.hash ?? h) === JSON.stringify(serverBoard.hash ?? serverBoard));
      last = { schSeq: srv.seq, boardSeq: bseq, schAgree, boardAgree };
      if (schAgree && boardAgree) return { converged: true, ...last };
    } else last = { schSeq: srv.seq, boardSeq: bseq, seqs };
    await new Promise((r) => setTimeout(r, 200));
  }
  return { converged: false, ...last };
}

const panelText = (p, id) => ev(p, (i) => document.getElementById(i)?.textContent ?? "", id);
const panel = (p) => ev(p, () => {
  const f = window.sharedcopper.project.footprints;
  return {
    shown: f.shown,
    symbols: f.list?.symbols ?? null,
    ok: f.list?.ok,
    error: f.list?.error,
    footprints: f.shownFootprints,
    selectedSymbol: document.querySelector("#sch-cvpcb-symbols [aria-selected=true]")?.textContent ?? null,
    pending: [...f.pending],
    preview: f.preview ? { ok: f.preview.ok, layers: Object.values(f.preview.layers ?? {}).flat().length } : null,
    filters: f.filters(),
  };
});
/** Wait until the panel's footprint list answered for the current filters. */
const listed = async (p) => {
  // (A busy host takes longer than the search's own wait)
  await p.page.waitForFunction(() => { const f = window.sharedcopper.project.footprints; return f.shownFootprints && !f.listing; }, null, { timeout: 30000 });
  return panel(p);
};
const fieldOf = (p, ref) =>
  ev(p, async (r) => {
    const files = await window.sharedcopper.project.save();
    for (const text of Object.values(files)) {
      // the symbol instance with this reference: its Footprint property (the collaborative save is
      // KiCad's s-expression without line breaks; each placed symbol starts "(symbol(lib_id")
      for (const chunk of text.split(/\(symbol\s*\(lib_id /).slice(1)) {
        // (a sheet used twice holds each symbol once, with every instance's reference)
        if (chunk.includes(`(reference "${r}")`) || chunk.includes(`"Reference" "${r}"`)) {
          const fpm = /\(property\s+"Footprint"\s+"([^"]*)"/.exec(chunk);
          return fpm ? fpm[1] : null;
        }
      }
    }
    return null;
  }, ref);
const clickRow = async (p, list, i, dbl = false) => {
  const row = p.page.locator(`#${list} [role=option]`).nth(i);
  await row.scrollIntoViewIfNeeded();
  if (dbl) await row.dblclick();
  else await row.click();
};
const toggle = (p, label) => p.page.locator("#sch-cvpcb [role=switch]", { hasText: label }).click();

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
  boardId = meta.board;

  const alice = await open("Alice");
  const bob = await open("Bob");
  for (const p of [alice, bob]) await ev(p, () => window.sharedcopper.project.setMode("sch"));
  // Start with every filter off (CvPcb's default settings)
  await ev(alice, () => localStorage.removeItem("sharedcopper.cvpcb.filters"));

  // C1 the edit actions open Assign Footprints: CvPcb's symbol list, the footprint list; nothing sent
  let symbols = [];
  let unfiltered = 0;
  {
    const seq0 = (await schServer()).seq;
    await alice.page.locator('#sch-draw [data-action="assignFootprints"]').click();
    await alice.page.waitForFunction(() => window.sharedcopper.project.footprints.list?.ok && window.sharedcopper.project.footprints.shownFootprints, null, { timeout: 90000 });
    const s = await listed(alice);
    symbols = s.symbols ?? [];
    unfiltered = s.footprints?.total ?? 0;
    const rows = await ev(alice, () => document.querySelectorAll("#sch-cvpcb-symbols [role=option]").length);
    const sorted = symbols.map((x) => x.ref);
    const switches = await ev(alice, () => [...document.querySelectorAll("#sch-cvpcb [role=switch]")].map((x) => [x.textContent, x.getAttribute("aria-checked")]));
    step({
      name: "C1 Assign Footprints opens from the edit actions: CvPcb's symbols, every library footprint, nothing sent",
      ok: s.shown && symbols.length > 10 && rows === symbols.length && symbols.every((x) => typeof x.ref === "string" && typeof x.pinCount === "number") &&
        sorted.join() === [...sorted].sort((a, b) => a.localeCompare(b, "en", { numeric: true })).join() && unfiltered > 10000 &&
        switches.length === 3 && switches.every(([, v]) => v === "false") && (await schServer()).seq === seq0,
      symbols: symbols.length,
      unfiltered,
      switches,
      first: symbols.slice(0, 3),
    });
  }

  // C2 CvPcb's filters on a resistor: the symbol's footprint filters, its pin count, a library and text
  const resistor = symbols.find((x) => x.filters.includes("R_*")) ?? symbols.find((x) => /^R\d/.test(x.ref));
  const ri = symbols.indexOf(resistor);
  {
    await clickRow(alice, "sch-cvpcb-symbols", ri);
    await toggle(alice, "Use symbol footprint filters");
    const byFilters = (await listed(alice)).footprints;
    await toggle(alice, "Filter by pin count");
    const byPins = (await listed(alice)).footprints;
    await toggle(alice, "Use symbol footprint filters");
    const pinsOnly = (await listed(alice)).footprints;
    // the library filter with a library chosen, and the search text
    await toggle(alice, "Filter by pin count");
    const libIndex = await ev(alice, () => window.sharedcopper.project.footprints.list.libraries.findIndex((l) => l.nickname === "Resistor_SMD"));
    await clickRow(alice, "sch-cvpcb-libraries", libIndex);
    await toggle(alice, "Filter by library");
    await alice.page.locator("#sch-cvpcb .cv-search").fill("0603 handsolder");
    const byLib = (await listed(alice)).footprints;
    const names = (l) => (l?.footprints ?? []).map(([lib, name]) => `${lib}:${name}`);
    step({
      name: "C2 CvPcb's filters: the symbol's footprint filters, its pin count, a library and search text",
      ok: !!resistor && byFilters?.ok && byFilters.total > 0 && byFilters.total < unfiltered && names(byFilters).every((n) => /:R_/.test(n)) &&
        byPins.total > 0 && byPins.total <= byFilters.total && byPins.footprints.every(([, , pads]) => pads === resistor.pinCount) &&
        pinsOnly.total > byPins.total && pinsOnly.footprints.every(([, , pads]) => pads === resistor.pinCount) &&
        byLib.total > 0 && byLib.total < pinsOnly.total && names(byLib).every((n) => n.startsWith("Resistor_SMD:")) &&
        names(byLib).includes("Resistor_SMD:R_0603_1608Metric_Pad0.98x0.95mm_HandSolder"),
      resistor,
      totals: [unfiltered, byFilters?.total, byPins?.total, pinsOnly?.total, byLib?.total],
      byLib: names(byLib).slice(0, 4),
    });
  }

  // C3 a footprint picked: its preview; Assign Footprint keeps it in the list (not applied) and moves on
  const fpid = "Resistor_SMD:R_0603_1608Metric_Pad0.98x0.95mm_HandSolder";
  const second = symbols[(ri + 1) % symbols.length];
  {
    const seq0 = (await schServer()).seq;
    const list = (await panel(alice)).footprints;
    const fi = list.footprints.findIndex(([lib, name]) => `${lib}:${name}` === fpid);
    await clickRow(alice, "sch-cvpcb-footprints", fi);
    await alice.page.waitForFunction(() => window.sharedcopper.project.footprints.preview?.ok, null, { timeout: 30000 });
    const pv = (await panel(alice)).preview;
    await alice.page.locator("#sch-cvpcb button", { hasText: "Assign Footprint" }).click();
    // the next symbol: a footprint from the whole list (filters off, search cleared)
    await alice.page.locator("#sch-cvpcb .cv-search").fill("R_0805_2012Metric");
    await toggle(alice, "Filter by library");
    const l2 = await listed(alice);
    const f2 = l2.footprints.footprints.findIndex(([lib, name]) => `${lib}:${name}` === "Resistor_SMD:R_0805_2012Metric");
    await clickRow(alice, "sch-cvpcb-footprints", f2, true);
    const s = await panel(alice);
    const text = await panelText(alice, "sch-cvpcb");
    step({
      name: "C3 a footprint's preview; Assign Footprint (button, double click) keeps the choice in the list and moves on; nothing sent",
      ok: fi >= 0 && pv?.ok && pv.layers > 0 && s.pending.length === 2 && s.pending.some(([r, f]) => r === resistor.ref && f === fpid) &&
        s.pending.some(([r, f]) => r === second.ref && f === "Resistor_SMD:R_0805_2012Metric") && /Not applied/.test(text) && /Apply \(2\)/.test(text) &&
        (await schServer()).seq === seq0,
      pending: s.pending,
      preview: pv,
    });
  }

  // C4 Apply: one op group on the schematic; Bob's schematic has both footprints
  {
    const seq0 = (await schServer()).seq;
    await alice.page.locator("#sch-cvpcb .primary-btn").click();
    await alice.page.waitForFunction(() => window.sharedcopper.project.footprints.pending.size === 0, null, { timeout: 30000 });
    const c = await converge([alice, bob]);
    const bobR = await fieldOf(bob, resistor.ref);
    const bob2 = await fieldOf(bob, second.ref);
    const after = (await panel(alice)).symbols;
    step({
      name: "C4 Apply is one op group on the schematic; Bob's schematic has the footprints",
      ok: c.converged && (await schServer()).seq === seq0 + 1 && bobR === fpid && bob2 === "Resistor_SMD:R_0805_2012Metric" &&
        after.find((x) => x.ref === resistor.ref)?.fpid === fpid,
      bob: [bobR, bob2],
      ...c,
    });
  }

  // C5 undo is one step everywhere; redo brings it back
  {
    await ev(alice, () => window.sharedcopper.project.session.undo());
    const c = await converge([alice, bob]);
    const undone = [await fieldOf(bob, resistor.ref), await fieldOf(bob, second.ref)];
    await ev(alice, () => window.sharedcopper.project.session.redo());
    const c2 = await converge([alice, bob]);
    const redone = [await fieldOf(bob, resistor.ref), await fieldOf(bob, second.ref)];
    step({
      name: "C5 undo of Apply is one step everywhere; redo brings it back",
      ok: c.converged && c2.converged && undone[0] === resistor.fpid && undone[1] === second.fpid && redone[0] === fpid && redone[1] === "Resistor_SMD:R_0805_2012Metric",
      undone,
      redone,
    });
  }

  // C6 Bob's panel follows Alice's edit; his Delete Footprint Assignment and Apply reach Alice
  {
    await bob.page.locator('#sch-draw [data-action="assignFootprints"]').click();
    await bob.page.waitForFunction(() => window.sharedcopper.project.footprints.list?.ok, null, { timeout: 90000 });
    const seen = (await panel(bob)).symbols.find((x) => x.ref === second.ref)?.fpid;
    const bi = (await panel(bob)).symbols.findIndex((x) => x.ref === second.ref);
    await clickRow(bob, "sch-cvpcb-symbols", bi);
    await bob.page.locator("#sch-cvpcb button", { hasText: "Delete Footprint Assignment" }).click();
    await bob.page.locator("#sch-cvpcb .primary-btn").click();
    await bob.page.waitForFunction(() => window.sharedcopper.project.footprints.pending.size === 0, null, { timeout: 30000 });
    const c = await converge([alice, bob]);
    await alice.page.waitForTimeout(500);
    const aliceSees = (await panel(alice)).symbols.find((x) => x.ref === second.ref)?.fpid;
    step({
      name: "C6 Bob's panel shows Alice's assignment; his Delete Footprint Assignment reaches Alice's panel",
      ok: seen === "Resistor_SMD:R_0805_2012Metric" && c.converged && (await fieldOf(alice, second.ref)) === "" && aliceSees === "",
      seen,
      aliceSees,
    });
  }

  // C8 a footprint association file's footprints are picks to look over: what differs, nothing sent
  {
    const seq0 = (await schServer()).seq;
    const block = (ref, fp) => `BeginCmp\r\nTimeStamp = 5\r\nPath = /5\r\nReference = ${ref};\r\nValeurCmp = 1K;\r\nIdModule  = ${fp};\r\nEndCmp\r\n\r\n`;
    const text = `Cmp-Mod V01 Created by PcbNew   date = 2026-12-30\r\n\r\n${block(resistor.ref, "Resistor_SMD:R_0402_1005Metric")}${block("X77", "A:B")}EndListe\r\n`;
    const choose = async (name, data) => {
      const [chooser] = await Promise.all([alice.page.waitForEvent("filechooser"), alice.page.locator("#sch-cvpcb button", { hasText: "Import File…" }).click()]);
      await chooser.setFiles([{ name, mimeType: "text/plain", buffer: Buffer.from(data) }]);
      await alice.page.waitForFunction((n) => document.querySelector('#sch-cvpcb [role="status"]').textContent.includes(n), name, { timeout: 15000 });
      return alice.page.locator('#sch-cvpcb [role="status"]').first().textContent();
    };
    const said = await choose("board.cmp", text);
    const pending = await ev(alice, () => [...window.sharedcopper.project.footprints.pending]);
    await alice.page.locator("#sch-cvpcb button", { hasText: "Discard Changes" }).click();
    const none = await choose("notes.cmp", "hello");
    const after = await ev(alice, () => window.sharedcopper.project.footprints.pending.size);
    step({
      name: "C8 a .cmp file's footprints are picks to look over, and nothing is sent",
      ok: JSON.stringify(pending) === JSON.stringify([[resistor.ref, "Resistor_SMD:R_0402_1005Metric"]]) && /^Staged 1 footprint change from .*Skipped 1 part that isn't in this schematic\./.test(said) &&
        none === "notes.cmp has no footprint assignments." && after === 0 && (await schServer()).seq === seq0,
      said,
      none,
      pending,
    });
  }

  // C9 an equivalence file: a value's footprint for the symbols that have none; the symbol's filters choose between two
  {
    const seq0 = (await schServer()).seq;
    const { symbols } = await panel(alice);
    const free = symbols.filter((s) => !s.fpid);
    const target = free.find((s) => s.ref === second.ref);
    const same = symbols.filter((s) => s.value === target.value);
    const lines = ["C_0805_2012Metric", "R_0603_1608Metric"].map((n) => `'${target.value.toLowerCase()}'  '${n[0] === "C" ? "Capacitor" : "Resistor"}_SMD:${n}'\r\n`);
    const choose = async (name, data) => {
      const [chooser] = await Promise.all([alice.page.waitForEvent("filechooser"), alice.page.locator("#sch-cvpcb button", { hasText: "Import File…" }).click()]);
      await chooser.setFiles([{ name, mimeType: "text/plain", buffer: Buffer.from(data) }]);
      await alice.page.waitForFunction((n) => document.querySelector('#sch-cvpcb [role="status"]').textContent.includes(n), name, { timeout: 30000 });
      return alice.page.locator('#sch-cvpcb [role="status"]').first().textContent();
    };
    const said = await choose("parts.equ", `${lines.join("")}'${target.value}' 'Nowhere:R_1'\r\n`);
    const pending = await ev(alice, () => [...window.sharedcopper.project.footprints.pending]);
    await alice.page.locator("#sch-cvpcb button", { hasText: "Discard Changes" }).click();
    const none = await choose("other.equ", "'no such value' 'Resistor_SMD:R_0402_1005Metric'\n");
    const empty = await choose("empty.equ", "hello");
    const mine = pending.find(([ref]) => ref === target.ref);
    step({
      name: "C9 an .equ file's footprints by value go to symbols without one, past the filters' choice",
      ok: mine?.[1] === "Resistor_SMD:R_0603_1608Metric" && pending.every(([ref]) => free.some((s) => s.ref === ref)) &&
        said === `Staged ${pending.length === 1 ? "a footprint for 1 symbol" : `footprints for ${pending.length} symbols`} from parts.equ. Check the list, then click Apply. Not in any library: Nowhere:R_1.` &&
        /^No symbol without a footprint matches a value in other\.equ\.$/.test(none) && empty === "empty.equ has no footprint equivalences." && (await schServer()).seq === seq0,
      said,
      none,
      empty,
      pending,
      filters: target.filters,
      same: same.map((s) => [s.ref, s.fpid]),
    });
  }

  // C7 phone width: the panel from the edit actions fits; taps pick and apply
  {
    const phone = await open("Phone", { width: 390, height: 844 }, true);
    await ev(phone, () => window.sharedcopper.project.setMode("sch"));
    await phone.page.locator('#sch-draw [data-action="assignFootprints"]').tap();
    await phone.page.waitForFunction(() => window.sharedcopper.project.footprints.list?.ok && window.sharedcopper.project.footprints.shownFootprints, null, { timeout: 90000 });
    const pi = (await panel(phone)).symbols.findIndex((x) => x.ref === second.ref);
    await phone.page.locator("#sch-cvpcb-symbols [role=option]").nth(pi).tap();
    await phone.page.locator("#sch-cvpcb .cv-search").fill("R_1206_3216Metric");
    const l = await listed(phone);
    const fi = l.footprints.footprints.findIndex(([lib, name]) => `${lib}:${name}` === "Resistor_SMD:R_1206_3216Metric");
    await phone.page.locator("#sch-cvpcb-footprints [role=option]").nth(fi).tap();
    await phone.page.locator("#sch-cvpcb button", { hasText: "Assign Footprint" }).tap();
    const seq0 = (await schServer()).seq;
    await phone.page.locator("#sch-cvpcb .primary-btn").tap();
    await phone.page.waitForFunction(() => window.sharedcopper.project.footprints.pending.size === 0, null, { timeout: 30000 });
    const c = await converge([alice, bob, phone]);
    const fit = await ev(phone, () => {
      const d = document.documentElement;
      const r = document.getElementById("sch-cvpcb").getBoundingClientRect();
      return { client: d.clientWidth, scroll: d.scrollWidth, left: r.left, right: r.right };
    });
    step({
      name: "C7 phone width: Assign Footprints fits the screen; taps pick a footprint and apply it",
      ok: fi >= 0 && c.converged && (await schServer()).seq === seq0 + 1 && (await fieldOf(alice, second.ref)) === "Resistor_SMD:R_1206_3216Metric" &&
        fit.scroll <= fit.client && fit.left >= 0 && fit.right <= fit.client + 1,
      fit,
      ...c,
    });
    await phone.ctx.close();
  }

  // The project for KiCad 10.0 (its sheets), for the round trip
  {
    const res = await fetch(`${base}/api/projects/${projectId}/download?format=kicad10&force=1`);
    const z = res.ok ? unzipSync(new Uint8Array(await res.arrayBuffer())) : {};
    const dir = join(out, "kicad10");
    for (const [n, d] of Object.entries(z)) {
      const p = join(dir, n.replace(new RegExp(`^${PROJECT}/`), ""));
      await mkdir(join(p, ".."), { recursive: true });
      await writeFile(p, d);
    }
    const sheets = Object.entries(z).filter(([n]) => n.endsWith(".kicad_sch")).map(([, d]) => new TextDecoder().decode(d));
    step({
      name: "the project downloaded for KiCad 10.0 has the assignments",
      ok: res.ok && sheets.length > 0 && sheets.some((t) => t.includes(`"${fpid}"`)) && sheets.some((t) => t.includes('"Resistor_SMD:R_1206_3216Metric"')),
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
