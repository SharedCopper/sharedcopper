// SPDX-License-Identifier: AGPL-3.0-or-later
// M10 schematic <-> board end to end: the document server with a data dir + two headless Chromium
// pages (Alice, Bob) on one project (KiCad's complex_hierarchy demo, board and schematic) in Split view.
//   U1  F8 on the schematic opens Update PCB from Schematic: KiCad's options and defaults, a preview
//       of the changes (KiCad's dry run) with its report, nothing sent
//   U2  a symbol's value changed on the schematic: the preview lists the change; Update PCB is one op
//       group on the board, journaled with the schematic's seq it was computed from; Bob's board has it
//   U3  a symbol's footprint changed to one from the official libraries: Update PCB replaces it on the
//       board (the library fetched by the page from /fplib/)
//   U4  a symbol duplicated on the schematic (Ctrl+D): Update PCB adds its footprint, spread below the
//       board, selected on Alice's board; every page's board equals the server's
//   U5  Ctrl+Z on the board undoes the whole update in one step, everywhere
//   U6  Bob changes a footprint's value on the board; Update Schematic from PCB previews and applies it
//       as one op group on the schematic; Alice's schematic has it
//   U7  "Delete footprints with no symbols" and the report's severity chips
//   U8  phone width (390 px): the panel from the edit actions fits the screen; a tap updates the PCB
//   U9  the project's own footprint library on the board: the footprint chooser lists it first (marked),
//       places from it; Change Footprint to one of its footprints; Bob has both; both undone
// Then the project downloaded for KiCad 10.0 (board and schematic) is written to <out>/kicad10/ for
// scripts/compare/sch-v10-check.sh and scripts/compare/v10-check.sh.
//
//   node project-sync.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --fplib <dir>
//                         --app <dist> --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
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
const port = Number(opt("port", "8775"));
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
const journal = async () =>
  (await readFile(join(dataDir, "boards", boardId, "journal.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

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

const fp = (p, ref) => ev(p, (r) => window.sharedcopper.collab.footprintInfo(r), ref);
const panelText = (p, id) => ev(p, (i) => document.getElementById(i)?.textContent ?? "", id);
const reportOf = (p, which) => ev(p, (w) => window.sharedcopper.project[w].last?.report ?? null, which);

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
  for (const p of [alice, bob]) await ev(p, () => window.sharedcopper.project.setMode("split"));

  // Symbols with a footprint on the board: the board's references found on the schematic
  const refs = (await ev(alice, () => window.sharedcopper.collab.list("FOOTPRINT"))).map((f) => f.ref).filter((r) => r && !r.startsWith("#")).sort();
  const places = await ev(alice, (r) => window.sharedcopper.project.findSymbols(r), refs);
  const onBoard = [];
  for (const ref of refs) {
    const place = places.find((x) => x.ref === ref);
    if (place && !onBoard.some((o) => o.kiid === place.uuid)) onBoard.push({ ref, kiid: place.uuid });
  }

  // U1 F8 opens the panel with KiCad's defaults and a preview; nothing is sent
  {
    const seq0 = await boardSeq();
    await alice.page.locator("#sch-canvas").click({ position: { x: 5, y: 5 } });
    await alice.page.keyboard.press("F8");
    await alice.page.waitForFunction(() => window.sharedcopper.project.updatePcb.last, null, { timeout: 60000 });
    const shown = await ev(alice, () => window.sharedcopper.project.updatePcb.shown);
    const report = await reportOf(alice, "updatePcb");
    const text = await panelText(alice, "sch-update-pcb");
    const switches = await ev(alice, () => [...document.querySelectorAll("#sch-update-pcb [role=switch]")].map((s) => [s.textContent, s.getAttribute("aria-checked")]));
    step({
      name: "U1 F8 opens Update PCB from Schematic: KiCad's options, a preview, nothing sent",
      ok: shown && Array.isArray(report) && report.some((l) => /Total warnings/.test(l.text)) && /Changes to Be Applied/.test(text) &&
        switches.length === 7 && switches.find(([t]) => /Replace footprints/.test(t))?.[1] === "true" && (await boardSeq()) === seq0,
      switches,
      report: report?.slice(-6),
    });
  }

  // U2 a value changed on the schematic: Update PCB is one group on the board with its source
  const target = onBoard[0];
  {
    const schSeqBefore = (await schServer()).seq;
    await ev(alice, ([k]) => window.sharedcopper.project.setProps(k, { Value: "M10-U2" }), [target.kiid]);
    await converge([alice, bob]);
    await ev(alice, () => window.sharedcopper.project.updatePcb.preview());
    const preview = await reportOf(alice, "updatePcb");
    const seq0 = await boardSeq();
    // (where each copy's zones come from: the page's and the server's KIIDs)
    const zonesBefore = await ev(alice, async () => {
      const mine = (await window.sharedcopper.collab.list("ZONE")).map((z) => z.kiid).sort();
      const { data } = await window.sharedcopper.collab.session.serverSave();
      const text = new TextDecoder().decode(data);
      const theirs = [...text.matchAll(/\n\t\(zone\n(?:\t\t[^\n]*\n)*?\t\t\(uuid "([^"]+)"\)/g)].map((m) => m[1]).sort();
      return { mine: mine.length, theirs: theirs.length, mineFirst: mine.slice(0, 3), theirsFirst: theirs.slice(0, 3), inServer: mine.filter((k) => text.includes(k)).length };
    });
    const r = await ev(alice, () => window.sharedcopper.project.updatePcb.apply().then((x) => ({ ok: x.ok, error: x.error, ops: x.ops.length, source: x.source })));
    const c = await converge([alice, bob]);
    const last = (await journal()).at(-1);
    const bobFp = await fp(bob, target.ref);
    step({
      name: "U2 a schematic value change: Update PCB is one board group pinned to the schematic's seq; Bob has it",
      ok: preview.some((l) => l.severity === "action" && /M10-U2/.test(l.text)) && r.ok && r.ops >= 1 && c.converged && (await boardSeq()) === seq0 + 1 &&
        last?.source?.doc === `sch:${projectId}` && last.source.seq === schSeqBefore + 1 && bobFp?.value === "M10-U2",
      preview: preview.filter((l) => l.severity === "action"),
      r,
      journal: last?.source,
      bobValue: bobFp?.value,
      zonesBefore,
      board: await ev(alice, () => ({ rejected: window.sharedcopper.collab.session.rejected, pending: window.sharedcopper.collab.session.pendingCount, log: window.sharedcopper.collab.session.log.slice(-6) })),
      ...c,
    });
  }

  // U3 a footprint assignment changed: replaced from the official library
  const target3 = onBoard[1];
  {
    const libId = "Resistor_SMD:R_0603_1608Metric";
    await ev(alice, ([k, id]) => window.sharedcopper.project.setField(k, { name: "Footprint", text: id }), [target3.kiid, libId]);
    await converge([alice, bob]);
    const r = await ev(alice, () => window.sharedcopper.project.updatePcb.apply().then((x) => ({ ok: x.ok, ops: x.ops.length, report: x.report?.filter((l) => l.severity !== "info") })));
    const c = await converge([alice, bob]);
    const bobFp = await fp(bob, target3.ref);
    step({
      name: "U3 a footprint assignment changed: Update PCB replaces the footprint from the official library",
      ok: r.ok && r.ops >= 1 && c.converged && bobFp?.libId === libId,
      r,
      libId: bobFp?.libId,
      ...c,
    });
  }

  // U4 a duplicated symbol: Update PCB adds its footprint, selected on Alice's board
  let added = [];
  {
    const sym = target;
    // (the Schematic view: the drop point stays on the schematic's canvas)
    await ev(alice, () => window.sharedcopper.project.setMode("sch"));
    await alice.page.waitForTimeout(300);
    const at = await ev(alice, (k) => window.sharedcopper.project.showAndSelect([k]), sym.kiid);
    await alice.page.keyboard.press("Escape");
    const G = 1270000;
    const hover = async (x, y) => {
      const p = await ev(alice, ([a, b]) => window.sharedcopper.project.toClient(a, b), [x, y]);
      await alice.page.mouse.move(p.x, p.y, { steps: 2 });
      await alice.page.waitForTimeout(80);
      return p;
    };
    await hover(at.x, at.y);
    await alice.page.keyboard.press("Control+d");
    await alice.page.waitForTimeout(600);
    await hover(at.x + 4 * G, at.y);
    const drop = await hover(at.x + 4 * G, at.y);
    await alice.page.mouse.click(drop.x, drop.y);
    await alice.page.waitForTimeout(400);
    const stillMoving = await ev(alice, () => !!window.sharedcopper.project.tools.moving);
    await ev(alice, () => window.sharedcopper.project.setMode("split"));
    // The duplicate keeps its reference: Annotate (Reset Existing) numbers it, as a user would
    await ev(alice, () => window.sharedcopper.project.annotate({ scope: "all", reset: true }));
    await converge([alice, bob]);
    const n0 = (await ev(alice, () => window.sharedcopper.collab.list("FOOTPRINT"))).length;
    const r = await ev(alice, () => window.sharedcopper.project.updatePcb.apply().then((x) => ({ ok: x.ok, ops: x.ops.length, added: x.added, report: x.report?.filter((l) => l.severity === "action").map((l) => l.text) })));
    added = r.added ?? [];
    const c = await converge([alice, bob]);
    const n1 = (await ev(bob, () => window.sharedcopper.collab.list("FOOTPRINT"))).length;
    step({
      name: "U4 a duplicated symbol: Update PCB adds its footprint; everyone's board equals the server's",
      ok: r.ok && added.length === 1 && n1 === n0 + 1 && c.converged && r.report.some((t) => /^Added /.test(t)),
      r,
      footprints: [n0, n1],
      stillMoving,
      ...c,
    });
  }

  // U5 Ctrl+Z on the board undoes the update in one step
  {
    const n0 = (await ev(bob, () => window.sharedcopper.collab.list("FOOTPRINT"))).length;
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    const c = await converge([alice, bob]);
    const n1 = (await ev(bob, () => window.sharedcopper.collab.list("FOOTPRINT"))).length;
    await ev(alice, () => window.sharedcopper.collab.session.redo());
    const c2 = await converge([alice, bob]);
    const n2 = (await ev(bob, () => window.sharedcopper.collab.list("FOOTPRINT"))).length;
    step({ name: "U5 undo of Update PCB is one step everywhere; redo brings it back", ok: c.converged && c2.converged && n1 === n0 - 1 && n2 === n0, counts: [n0, n1, n2] });
  }

  // U6 Bob changes a footprint's value on the board: Update Schematic from PCB
  {
    // (references were renumbered in U4: a footprint the board has now)
    const ref = (await ev(bob, () => window.sharedcopper.collab.list("FOOTPRINT"))).map((x) => x.ref).filter((r) => /^R\d/.test(r)).sort()[0];
    const f = await fp(bob, ref);
    await ev(bob, ([k]) => window.sharedcopper.collab.setProps(k, { Value: "M10-U6" }), [f.kiid]);
    await converge([alice, bob]);
    await ev(bob, () => window.sharedcopper.project.updateSch.show());
    const preview = await reportOf(bob, "updateSch");
    const schSeq0 = (await schServer()).seq;
    const r = await ev(bob, () => window.sharedcopper.project.updateSch.apply().then((x) => ({ ok: x.ok, ops: x.ops.length })));
    const c = await converge([alice, bob]);
    const file = Object.values((await schServer()).files).join("\n");
    step({
      name: "U6 Update Schematic from PCB: the board's value change, one schematic group; Alice has it",
      ok: preview?.some((l) => l.severity === "action" && /M10-U6/.test(l.text)) && r.ok && r.ops >= 1 && c.converged && c.schSeq === schSeq0 + 1 && /"Value" "M10-U6"/.test(file),
      preview: preview?.filter((l) => l.severity === "action"),
      r,
      ...c,
    });
  }

  // U7 the report's severity chips; "Delete footprints with no symbols" previews a deletion
  {
    await ev(alice, () => window.sharedcopper.project.updatePcb.show());
    await alice.page.locator('#sch-update-pcb .chip[data-severity="info"]').click();
    const lines = await ev(alice, () => [...document.querySelectorAll("#sch-update-pcb .report-lines li")].map((l) => l.className));
    await alice.page.locator('#sch-update-pcb .chip[data-severity="info"]').click();
    await alice.page.locator("#sch-update-pcb [role=switch]", { hasText: "Delete footprints with no symbols" }).click();
    await alice.page.waitForTimeout(500);
    const on = await ev(alice, () => window.sharedcopper.project.updatePcb.options().deleteExtraFootprints);
    await alice.page.locator("#sch-update-pcb [role=switch]", { hasText: "Delete footprints with no symbols" }).click();
    step({ name: "U7 severity chips filter the report; option switches preview again", ok: lines.every((c) => c !== "msg-info") && on === true, lines: lines.length });
    await ev(alice, () => window.sharedcopper.project.updatePcb.hide());
  }

  // U8 phone width: the panel from the edit actions, a tap updates the PCB
  {
    const phone = await open("Phone", { width: 390, height: 844 }, true);
    await ev(phone, () => window.sharedcopper.project.setMode("sch"));
    await ev(phone, ([k]) => window.sharedcopper.project.setProps(k, { Value: "M10-U8" }), [target.kiid]);
    await converge([alice, bob, phone]);
    await phone.page.locator('#sch-draw [data-action="updatePcb"]').tap();
    await phone.page.waitForFunction(() => window.sharedcopper.project.updatePcb.shown && window.sharedcopper.project.updatePcb.last, null, { timeout: 60000 });
    const seq0 = await boardSeq();
    await phone.page.locator("#sch-update-pcb .primary-btn").tap();
    const t0 = Date.now();
    while ((await boardSeq()) === seq0 && Date.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 200));
    const c = await converge([alice, bob, phone]);
    const fit = await ev(phone, () => {
      const d = document.documentElement;
      const panel = document.getElementById("sch-update-pcb").getBoundingClientRect();
      return { client: d.clientWidth, scroll: d.scrollWidth, left: panel.left, right: panel.right };
    });
    step({
      name: "U8 phone width: Update PCB from the edit actions fits the screen; a tap updates the board",
      ok: c.converged && (await boardSeq()) === seq0 + 1 && fit.scroll <= fit.client && fit.left >= 0 && fit.right <= fit.client + 1 && /\(property "Value" "M10-U8"/.test(await ev(bob, () => window.sharedcopper.collab.boardText())),
      fit,
      ...c,
    });
    await phone.ctx.close();
  }

  // U9 the project's own footprint library (complex_hierarchy.pretty, ${KIPRJMOD} in its fp-lib-table) on the board:
  // the chooser lists it first, marked, previews and places from it; Change Footprint picks from it. Both undone.
  {
    const PROJ_FP = "complex_hierarchy:DIP-8_W7.62mm_LongPads";
    const fpsBefore = (await ev(bob, () => window.sharedcopper.collab.list("FOOTPRINT"))).length;
    await ev(alice, () => document.getElementById("add-footprint").click());
    await alice.page.waitForFunction(() => document.getElementById("fp-chooser").open, null, { timeout: 30000 });
    await alice.page.fill("#fp-search", "DIP-8_W7.62mm_LongPads");
    // (the search runs after a short pause in typing: wait for its list, not the one before it)
    await alice.page.waitForFunction(() => { const o = [...document.querySelectorAll("#fp-results [role=option]")]; return o.length > 0 && o.every((x) => x.dataset.id.includes("DIP-8_W7.62mm_LongPads")); }, null, { timeout: 5000 });
    const listed = await ev(alice, () => [...document.querySelectorAll("#fp-results [role=option]")].map((o) => ({ value: o.dataset.id, text: o.querySelector(".sym-name").textContent })));
    await alice.page.click(`#fp-results [data-id="${PROJ_FP}"]`);
    await alice.page.waitForFunction(() => document.getElementById("fp-info").textContent.includes("pads"), null, { timeout: 30000 });
    await alice.page.click("#fp-ok");
    await alice.page.waitForFunction(() => !!window.sharedcopper.collab.placeTool.pending);
    const pending = await ev(alice, () => ({ lib: window.sharedcopper.collab.placeTool.pending.lib, name: window.sharedcopper.collab.placeTool.pending.name }));
    const placedR = await ev(alice, () => window.sharedcopper.collab.placeTool.placeAt({ x: 250e6, y: 40e6 }).then((r) => ({ ok: r?.ok, error: r?.error })));
    const c1 = await converge([alice, bob]);
    const added = (await ev(bob, () => window.sharedcopper.collab.list("FOOTPRINT"))).filter((f) => f.ref === "REF**");
    const addedInfo = added.length === 1 ? await ev(bob, (k) => window.sharedcopper.collab.footprintInfo(k), "REF**") : null;
    const fpsAfter = (await ev(bob, () => window.sharedcopper.collab.list("FOOTPRINT"))).length;

    // Change Footprint on a resistor to another of the project's footprints
    const ref = (await ev(bob, () => window.sharedcopper.collab.list("FOOTPRINT"))).map((x) => x.ref).filter((r) => /^R\d/.test(r)).sort()[0];
    const before = await fp(alice, ref);
    const TO = "complex_hierarchy:D_DO-35_SOD27_P7.62mm_Horizontal";
    await ev(alice, (k) => window.sharedcopper.collab.info(k).then((i) => void window.sharedcopper.collab.exchangeDialog.open(i)), before.kiid);
    await alice.page.waitForFunction(() => document.getElementById("fp-exchange-dialog").open, null, { timeout: 30000 });
    await alice.page.fill("#fpx-search", "D_DO-35_SOD27");
    await alice.page.waitForFunction((id) => !!document.querySelector(`#fpx-results [data-id="${id}"]`), TO, { timeout: 5000 });
    await alice.page.click(`#fpx-results [data-id="${TO}"]`);
    await alice.page.waitForFunction(() => document.getElementById("fp-exchange-dialog").getAttribute("aria-busy") === "false", null, { timeout: 30000 });
    const seq0 = await boardSeq();
    await alice.page.click("#fpx-ok");
    const t0 = Date.now();
    while ((await boardSeq()) === seq0 && Date.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 200));
    const c2 = await converge([alice, bob]);
    const changed = await fp(bob, ref);

    // Both undone (the download below is the project as U8 left it)
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    const c3 = await converge([alice, bob]);
    const restored = await fp(bob, ref);
    const fpsUndone = (await ev(bob, () => window.sharedcopper.collab.list("FOOTPRINT"))).length;
    step({
      name: "U9 the project's own library on the board: the chooser lists it first (marked), places from it; Change Footprint to one of its footprints; Bob has both; undone",
      ok: listed[0]?.value === PROJ_FP && /· project$/.test(listed[0]?.text ?? "") && listed.some((o) => o.value === "Package_DIP:DIP-8_W7.62mm_LongPads") &&
        pending.lib === "complex_hierarchy" && placedR.ok && c1.converged && fpsAfter === fpsBefore + 1 && addedInfo?.libId === PROJ_FP &&
        c2.converged && changed?.libId === TO && before.libId !== TO &&
        c3.converged && restored?.libId === before.libId && fpsUndone === fpsBefore,
      listed: listed.slice(0, 4),
      pending,
      placedR,
      added: addedInfo && { libId: addedInfo.libId },
      change: { ref, from: before.libId, to: changed?.libId, restored: restored?.libId },
      counts: [fpsBefore, fpsAfter, fpsUndone],
    });
  }

  // The project for KiCad 10.0 (board and sheets), for the round trips
  {
    const res = await fetch(`${base}/api/projects/${projectId}/download?format=kicad10&force=1`);
    const z = res.ok ? unzipSync(new Uint8Array(await res.arrayBuffer())) : {};
    const dir = join(out, "kicad10");
    for (const [n, d] of Object.entries(z)) {
      const p = join(dir, n.replace(new RegExp(`^${PROJECT}/`), ""));
      await mkdir(join(p, ".."), { recursive: true });
      await writeFile(p, d);
    }
    step({ name: "the project downloaded for KiCad 10.0", ok: res.ok && Object.keys(z).some((n) => n.endsWith(".kicad_pcb")) && Object.keys(z).some((n) => n.endsWith(".kicad_sch")), files: Object.keys(z) });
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
