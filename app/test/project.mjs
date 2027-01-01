// SPDX-License-Identifier: AGPL-3.0-or-later
// M8 projects end to end: the document server with a data dir + headless Chromium (Playwright image),
// everything through the real pages, mouse and keyboard:
//   P1  upload a project as a zip from the list page (complex_hierarchy: 3 sheets, one file used by two
//       of them, and a board); the page goes to the project's repo page (/<org>/<repo>)
//   P2  upload another project as a folder (pic_programmer) through "Choose folder…"
//   P3  the list page shows both projects with their sheet hierarchy; a board alone is still listed
//       on its own (P13)
//   P4  the project's page: the schematic's root sheet is drawn next to the live board (Split), the Sheets panel
//       lists the hierarchy, the breadcrumbs say Root
//   P5  sheet navigation: a click in the Sheets panel, Alt+Backspace (leave), a double click on a sheet
//       symbol (enter), Page Down / Page Up (next / previous), Alt+Left (back); the shared sheet's two
//       instances show their own references
//   P6  a click on a symbol: the item card and status bar describe it, and its footprint is selected on
//       the board (cross-probe)
//   P7  a click on a wire: its net is highlighted on the schematic and on the board
//   P8  a footprint selected on the board: the schematic goes to its sheet and selects the symbol
//   P9  a net highlighted on the board: highlighted on the schematic
//   P10 this user's view: Schematic only, another sheet, a zoom; after a reload all of it is back,
//       and none of it is in the board's journal
//   P10b a sheet's link in the list opens the project at that sheet; ?sheet= takes the sheet's file too
//   P11 phone width (390 px): the view switch without Split, the Sheets panel, a sheet entered by tap, the toolbar's buttons named
//   P12 download the project as a zip: every schematic file and the board as the server holds them
//   P13 a board uploaded alone opens as before, with no schematic
//   P14 delete that board from the list page while a page has it open: the row's Delete asks inline
//       ('Delete "video"? This removes it for everyone.'), which a list refresh keeps, Cancel and Esc
//       back out; then Delete: the row goes, 'Deleted "video". …'; the open page says "This board was
//       deleted. An admin can restore it." and opens no new socket, the board 404s and leaves /health, its directory is in
//       <data>/trash and the deletion in the metadata database. A project's board has no row (and no Delete) of its own
//   P15 DELETE a project's board: 409 naming the project
//   P16 delete a project (pic_programmer) from the list page while its page is open: its board and
//       schematic go with it
//   P17 DELETE unknown ids, a bad id, and the same ids again: 404
//   P18 restart the server: still deleted, the other project still there, and a page opened on the
//       deleted board says so and does not retry
//   P19 the list page's Delete on a board deleted meanwhile: the row says it was already deleted
//   P20 the editor's menu: "Delete project…" on a project's page; "Delete board…" on a board alone, its
//       dialog (Esc cancels), then Delete board with a second page open on the board: both pages say
//       "This board was deleted. …" with a link back to the list
//   P21 a new, empty project from /new (Start from: Empty project, named): KiCad's .kicad_pro, .kicad_sch and
//       .kicad_pcb in this KiCad's file versions; its page opens the schematic and the board; bad names are a 400
//   P21b a new project from one of KiCad's templates (Start from: Template): a picture and a text for each, the project
//       named after the one chosen until a name is typed, its files renamed as KiCad renames them; each template makes one
//   P21c KiCad's archive of a project (File > Archive Project: its files, without a folder of their own) uploads, and the
//       download has every file of it again, the workbook of the simulator too
//   P22 Make a Copy on the ⋯ menu opens /new with the project to copy, named after it ("-copy" beside it): the copy has
//       the live edit no upload had, its files, sheets, and board named after it, the repository's other files (pushed
//       with git), and no history; the original stays as it was; a name another sheet has is refused
//   P22b a board alone: copied with its live edits, under the name given
// Run once per renderer (--renderer cairo | webgpu).
//
//   node project.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --templates <dir>
//                    --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu] [--port 8772]
import { execFileSync, spawn } from "node:child_process";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { TEST_ORG, signedIn, testSession, withTestAccount } from "../../server/test/test-org.ts";
import { passed } from "./step-passed.mjs";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const demos = opt("demos");
const renderer = opt("renderer", "cairo");
const port = Number(opt("port", "8772"));
const serverPath = opt("server");
const { zipSync, unzipSync } = createRequire(serverPath)("fflate");

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const dataDir = join(out, "data");

// The projects as a user would hand them over: complex_hierarchy zipped, pic_programmer as a folder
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
const zipFiles = await walk(join(demos, "complex_hierarchy"));
const zipPath = join(out, "complex_hierarchy.zip");
await writeFile(zipPath, zipSync(Object.fromEntries(Object.entries(zipFiles).map(([p, d]) => [`complex_hierarchy/${p}`, d]))));
const folderPath = join(out, "pic_programmer");
await cp(join(demos, "pic_programmer"), folderPath, { recursive: true });

const serverLog = [];
/** Start the document server on the data dir (again, for P18's restart); resolves once it listens. */
async function startServer() {
  const proc = spawn(
    process.execPath,
    withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--templates", opt("templates"), "--port", String(port), "--data", dataDir]),
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const from = serverLog.length;
  proc.stdout.on("data", (d) => serverLog.push(String(d)));
  proc.stderr.on("data", (d) => serverLog.push(String(d)));
  await new Promise((resolve, reject) => {
    const t = setInterval(() => {
      if (serverLog.slice(from).join("").includes("listening on")) {
        clearInterval(t);
        resolve();
      }
    }, 50);
    proc.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.join("")}`)));
    setTimeout(() => reject(new Error(`server did not start: ${serverLog.join("")}`)), 60000);
  });
  return proc;
}
/** SIGTERM (the server snapshots and exits), and wait for it to be gone. */
async function stopServer(proc) {
  if (proc.exitCode !== null) return;
  const exited = new Promise((resolve) => proc.once("exit", resolve));
  proc.kill("SIGTERM");
  await exited;
}
let server = await startServer();
const base = `http://127.0.0.1:${port}`;

const result = { renderer, steps: [] };
const browser = await chromium.launch({ headless: true, args: renderer === "webgpu" ? WEBGPU_FLAGS : [] });
result.browser = `chromium ${browser.version()}`;
const step = (s) => {
  const ok = passed(s);
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${ok ? "" : " " + JSON.stringify(s).slice(0, 1500)}`);
};
const logs = [];
const shot = (page, name) => page.screenshot({ path: join(out, `${renderer}-${name}.png`) });

async function newPage(viewport = { width: 1500, height: 950 }) {
  const ctx = await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1 }));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${m.type()}: ${m.text()}`));
  return { ctx, page };
}

/** The project page is up: schematic loaded and drawn. */
async function projectReady(page) {
  await page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera, null, { timeout: 180000 });
  await page.waitForTimeout(500);
}

const state = (page) =>
  page.evaluate(() => {
    const p = window.sharedcopper.project;
    const crumbs = [...document.querySelectorAll("#sch-crumbs .crumb")].map((c) => c.textContent);
    return {
      mode: p.mode(),
      sheet: p.current()?.path,
      page: p.current()?.page,
      name: p.current()?.name,
      crumbs,
      tree: [...document.querySelectorAll("#sheet-tree [role=treeitem]")].map((r) => ({
        label: r.textContent,
        selected: r.getAttribute("aria-selected"),
      })),
      net: p.pane.net,
      selected: p.pane.selected,
      info: document.getElementById("sch-info").textContent,
      pick: document.getElementById("pick").textContent,
      renderer: p.pane.view.rendererInfo.renderer,
    };
  });

/** Scan the schematic canvas for a hit matching @a want (a predicate source); its CSS point. */
async function findOnCanvas(page, want) {
  return page.evaluate(async (src) => {
    const pred = new Function("hit", `return (${src})(hit)`);
    const p = window.sharedcopper.project;
    const r = document.getElementById("sch-canvas").getBoundingClientRect();
    for (let y = 0.08; y < 0.95; y += 0.025)
      for (let x = 0.05; x < 0.95; x += 0.02) {
        const hit = await p.hitTest(x * r.width, y * r.height);
        if (hit && pred(hit)) return { x: r.left + x * r.width, y: r.top + y * r.height, hit };
      }
    return null;
  }, want.toString());
}

let projectId = "";
/** The project's page (/<org>/<repo>). */
let projectUrl = "";
/** After an upload, the list page goes to the repo's page. */
const onRepoPage = (u) => u.pathname.startsWith(`/${TEST_ORG}/`);
/** A repo page's path and what its repo holds (/api/repos). */
const repoAt = async (page) => {
  const path = new URL(page.url()).pathname;
  return { path, info: await (await fetch(`${base}/api/repos${path}`)).json() };
};
try {
  // ---- P1 zip upload through the list page
  {
    const { page } = await newPage();
    await page.goto(`${base}/new`);
    await page.click(`#into [data-org="${TEST_ORG}"]`);
    await page.setInputFiles("#files", zipPath);
    await page.fill("#title", "Complex hierarchy demo");
    // (What is in the files is read first)
    await page.waitForFunction(() => !document.querySelector("#drop-text").textContent.startsWith("Drop a"), null, { timeout: 15000 });
    const dropText = await page.textContent("#drop-text");
    await Promise.all([page.waitForURL(onRepoPage, { timeout: 120000 }), page.click("#submit")]);
    const at = await repoAt(page);
    projectUrl = at.path;
    projectId = at.info.projects[0].id;
    const meta = await (await fetch(`${base}/api/projects/${projectId}`)).json();
    step({
      name: "P1 zip upload",
      ok: /Project zip/.test(dropText) && meta.sheets.length === 3 && !!meta.board && meta.root === "complex_hierarchy.kicad_sch",
      dropText,
      sheets: meta.sheets.map((s) => `${s.page} ${s.name || "(root)"} ${s.file}`),
      board: meta.board,
      skipped: meta.skipped.length,
    });
    await page.close();
  }

  // ---- P2 folder upload
  let folderId = "";
  let folderUrl = "";
  {
    const { page } = await newPage();
    await page.goto(`${base}/new`);
    await page.click(`#into [data-org="${TEST_ORG}"]`);
    await page.setInputFiles("#folder", folderPath);
    // (What is in the files is read first)
    await page.waitForFunction(() => !document.querySelector("#drop-text").textContent.startsWith("Drop a"), null, { timeout: 15000 });
    const dropText = await page.textContent("#drop-text");
    await Promise.all([page.waitForURL(onRepoPage, { timeout: 120000 }), page.click("#submit")]);
    const at = await repoAt(page);
    folderUrl = at.path;
    folderId = at.info.projects[0].id;
    const meta = await (await fetch(`${base}/api/projects/${folderId}`)).json();
    step({ name: "P2 folder upload", ok: /Project pic_programmer/.test(dropText) && meta.sheets.length === 2 && !!meta.board, dropText, sheets: meta.sheets.length });
    await page.close();
  }

  // ---- P13 (early, for the list) a board alone
  let boardAloneId = "";
  let boardAloneUrl = "";
  {
    const { page } = await newPage();
    await page.goto(`${base}/new`);
    await page.click(`#into [data-org="${TEST_ORG}"]`);
    await page.setInputFiles("#files", [join(demos, "video", "video.kicad_pcb"), join(demos, "video", "video.kicad_pro")]);
    await Promise.all([page.waitForURL(onRepoPage, { timeout: 120000 }), page.click("#submit")]);
    const at = await repoAt(page);
    boardAloneUrl = at.path;
    boardAloneId = at.info.boards[0].id;
    await page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 180000 });
    await page.waitForTimeout(1500);
    const s = await page.evaluate(() => ({
      project: !!window.sharedcopper.project,
      sheetsHidden: document.getElementById("sheets-panel").hidden,
      schHidden: document.getElementById("sch-stage").hidden,
      layers: document.querySelectorAll("#layers .layer").length,
    }));
    step({ name: "P13 board alone opens without a schematic", ok: !s.project && s.sheetsHidden && s.schHidden && s.layers > 5, ...s });
    await page.close();
  }

  // ---- P3 the list
  {
    const { page } = await newPage();
    await page.goto(`${base}/`);
    await page.waitForSelector(".project", { timeout: 30000 });
    await page.click(`details[data-project="${projectId}"] summary`);
    const s = await page.evaluate((id) => ({
      projects: document.querySelectorAll(".project").length,
      summary: document.querySelector(`details[data-project="${id}"] summary`)?.textContent,
      sheets: [...document.querySelectorAll(`details[data-project="${id}"] li`)].map((li) => li.textContent),
      sheetLinks: [...document.querySelectorAll(`details[data-project="${id}"] li a`)].map((a) => a.getAttribute("href")),
      boards: [...document.querySelectorAll("#boards tr a")].map((a) => a.getAttribute("href")),
    }), projectId);
    // The list refreshes every 10 s: the opened sheet list must stay open
    await page.waitForTimeout(10500);
    const stillOpen = await page.evaluate((id) => document.querySelector(`details[data-project="${id}"]`)?.open, projectId);
    step({
      name: "P3 list: projects with their sheets, boards alone",
      ok: s.projects === 2 && s.sheets.length === 3 && s.sheetLinks.every((h) => h.startsWith(`${projectUrl}?sheet=`)) &&
        s.boards.includes(boardAloneUrl) && stillOpen,
      ...s,
      stillOpen,
    });
    await shot(page, "list");
    await page.close();
  }

  // ---- P4 .. P10 the project page
  const url = `${base}${projectUrl}?name=Alice&renderer=${renderer}`;
  let { ctx, page } = await newPage();
  await page.goto(url);
  await projectReady(page);
  let s = await state(page);
  const sheets = await page.evaluate(() => window.sharedcopper.project.sheets());
  step({
    ...s,
    name: "P4 project page: root sheet next to the board",
    ok: s.mode === "split" && s.sheet === sheets[0].path && s.tree.length === 3 && s.tree[0].selected === "true" &&
      s.crumbs.join(" ") === "Root" && s.renderer === renderer &&
      (await page.evaluate(() => !!window.sharedcopper.collab?.view)),
  });
  await shot(page, "project");

  // P5 navigation
  {
    const r = [];
    await page.click(`#sheet-tree [role=treeitem]:nth-child(2)`);
    await page.waitForTimeout(400);
    let a = await state(page);
    r.push({ how: "tree click", page: a.page, crumbs: a.crumbs });
    const refsOnSecond = await page.evaluate(() => window.sharedcopper.project.findSymbols(["R202", "R302"]));
    // Keys go to the canvas last pressed in: an empty corner of the schematic
    const canvas = await page.locator("#sch-canvas").boundingBox();
    await page.mouse.click(canvas.x + 6, canvas.y + 6);
    await page.keyboard.press("Alt+Backspace");
    await page.waitForTimeout(400);
    const left = await state(page);
    r.push({ how: "Alt+Backspace", page: left.page, crumbs: left.crumbs });
    // a sheet symbol on the root: double click it
    await page.evaluate(() => window.sharedcopper.project.pane.fit());
    await page.waitForTimeout(400);
    const sheetHit = await findOnCanvas(page, (hit) => !!hit.sheet);
    if (sheetHit) {
      await page.mouse.dblclick(sheetHit.x, sheetHit.y);
      await page.waitForTimeout(600);
    }
    const entered = await state(page);
    r.push({ how: "double click sheet", target: sheetHit?.hit.sheet, page: entered.page });
    await page.keyboard.press("PageDown");
    await page.waitForTimeout(400);
    const next = await state(page);
    r.push({ how: "PageDown", page: next.page });
    await page.keyboard.press("PageUp");
    await page.waitForTimeout(400);
    const prev = await state(page);
    r.push({ how: "PageUp", page: prev.page });
    await page.keyboard.press("Alt+ArrowLeft");
    await page.waitForTimeout(400);
    const back = await state(page);
    r.push({ how: "Alt+Left", page: back.page });
    step({
      name: "P5 sheet navigation",
      ok: a.page === sheets[1].page && a.crumbs.length === 2 && left.page === sheets[0].page && !!sheetHit &&
        entered.sheet === sheetHit.hit.sheet.path && next.page !== entered.page && prev.page === entered.page &&
        back.page === next.page &&
        // the shared sheet's instances: R202 on one, R302 on the other, both from ampli_ht.kicad_sch
        new Set(refsOnSecond.map((x) => x.path)).size === 2,
      moves: r,
      refsOnSecond,
    });
  }

  // P6 symbol click -> info + board selection
  {
    await page.evaluate((p) => window.sharedcopper.project.showSheet(p), sheets[1].path);
    await page.waitForTimeout(400);
    const [sym] = await page.evaluate(() => window.sharedcopper.project.findSymbols(["R202"]));
    const at = await page.evaluate(([x, y]) => window.sharedcopper.project.toClient(x, y), [sym.bbox[0] + sym.bbox[2] / 2, sym.bbox[1] + sym.bbox[3] / 2]);
    await page.mouse.click(at.x, at.y);
    await page.waitForTimeout(800);
    // eeschema's selection tool (M9) asks which item when the click lands on the symbol and one of
    // its fields at once: pick the symbol, as a user would
    const menu = await page.evaluate(() => {
      const m = window.sharedcopper.project.tools?.menu;
      return m?.isOpen ? m.labels : null;
    });
    if (menu) {
      const i = Math.max(0, menu.findIndex((l) => l.startsWith("Symbol")));
      await page.locator(".popup-menu [role=menuitem]").nth(i).click();
      await page.waitForTimeout(800);
    }
    const a = await state(page);
    const boardSel = await page.evaluate(async () => {
      const sel = await window.sharedcopper.collab.client.request("sharedcopper.select.v1.Get", {});
      const infos = await Promise.all((sel.selection ?? []).map((k) => window.sharedcopper.collab.info(k)));
      return infos.map((i) => i?.reference);
    });
    step({
      name: "P6 symbol click: item card, status, footprint selected on the board",
      ok: a.selected.includes(sym.uuid) && /R202/.test(a.info) && /R202/.test(a.pick) && boardSel.includes("R202"),
      symbol: sym.uuid,
      selected: a.selected,
      info: a.info,
      pick: a.pick,
      boardSel,
      menu,
    });
    await shot(page, "symbol");
  }

  // P7 wire click -> net highlight on both
  {
    const wire = await findOnCanvas(page, (hit) => hit.type === "Wire" && !!hit.net);
    if (wire) await page.mouse.click(wire.x, wire.y);
    await page.waitForTimeout(800);
    const a = await state(page);
    const board = await page.evaluate(async (net) => {
      const { nets } = await window.sharedcopper.collab.client.request("sharedcopper.board.v1.Nets", {});
      const code = nets.find((n) => n.name === net)?.code ?? -1;
      return { code, highlighted: window.sharedcopper.collab.view.highlightedNet };
    }, wire?.hit.net);
    step({
      name: "P7 wire click: net highlighted on schematic and board",
      ok: !!wire && a.net === wire.hit.net && board.code > 0 && board.highlighted === board.code,
      net: wire?.hit.net,
      schNet: a.net,
      board,
    });
    await shot(page, "net");
    await page.keyboard.press("Escape");
  }

  // P8 board selection -> schematic
  {
    await page.evaluate((p) => window.sharedcopper.project.showSheet(p), sheets[0].path);
    const kiid = await page.evaluate(async () => (await window.sharedcopper.collab.footprintInfo("R302"))?.kiid);
    await page.evaluate((k) => window.sharedcopper.collab.select([k]), kiid);
    await page.waitForTimeout(1000);
    const a = await state(page);
    const [sym] = await page.evaluate(() => window.sharedcopper.project.findSymbols(["R302"]));
    step({ name: "P8 footprint selected on the board: schematic goes to its sheet", ok: a.sheet === sym.path && a.selected.includes(sym.uuid), sheet: a.sheet, want: sym.path });
    await page.evaluate(() => window.sharedcopper.collab.select([]));
  }

  // P9 board net highlight -> schematic
  {
    const net = await page.evaluate(async () => {
      const { nets } = await window.sharedcopper.collab.client.request("sharedcopper.board.v1.Nets", {});
      const n = nets.find((x) => x.name.startsWith("/") && x.code > 0) ?? nets.find((x) => x.code > 0);
      await window.sharedcopper.collab.view.highlightNet(n.code);
      return n.name;
    });
    await page.waitForTimeout(800);
    const a = await state(page);
    step({ name: "P9 net highlighted on the board: highlighted on the schematic", ok: a.net === net, net, schNet: a.net });
    await page.evaluate(() => window.sharedcopper.collab.view.highlightNet(0));
  }

  // P10 view state across a reload
  {
    await page.click('#view-switch [data-mode="sch"]');
    await page.evaluate((p) => window.sharedcopper.project.showSheet(p), sheets[2].path);
    await page.waitForTimeout(300);
    const box = await page.locator("#sch-canvas").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -120);
    await page.waitForTimeout(1200);
    const before = { ...(await state(page)), vp: await page.evaluate(() => window.sharedcopper.project.pane.viewport()) };
    await page.waitForTimeout(500);
    await page.reload();
    await projectReady(page);
    const after = { ...(await state(page)), vp: await page.evaluate(() => window.sharedcopper.project.pane.viewport()) };
    const journal = await (await fetch(`${base}/api/boards/${(await (await fetch(`${base}/api/projects/${projectId}`)).json()).board}`)).json();
    const close = (a, b) => Math.abs(a - b) <= Math.max(2, Math.abs(b) * 0.01);
    step({
      name: "P10 view state back after a reload, never an op",
      ok: after.mode === "sch" && after.sheet === sheets[2].path && !!before.vp && !!after.vp &&
        close(after.vp.nmPerCssPixel, before.vp.nmPerCssPixel) && close(after.vp.cx, before.vp.cx) && journal.seq === 0,
      before: { mode: before.mode, sheet: before.sheet, vp: before.vp },
      after: { mode: after.mode, sheet: after.sheet, vp: after.vp },
      seq: journal.seq,
    });
    await shot(page, "reloaded");
  }
  await ctx.close();

  // P10b (after P10: it changes which sheet this user left)
  {
    ({ ctx, page } = await newPage());
    await page.goto(`${base}/`);
    await page.waitForSelector(".project", { timeout: 30000 });
    await page.click(`details[data-project="${projectId}"] summary`);
    const links = await page.evaluate((id) => [...document.querySelectorAll(`details[data-project="${id}"] li a`)].map((a) => a.getAttribute("href")), projectId);
    // A sheet's link opens the project at that sheet, once: a reload comes back to where the page was
    await page.click(`details[data-project="${projectId}"] li:nth-child(3) a`);
    await projectReady(page);
    const shown = () => page.evaluate(() => ({ sheet: window.sharedcopper.project.pane.current?.path, search: location.search, sch: document.querySelector('#view-switch [aria-checked="true"]').dataset.mode }));
    await page.waitForFunction(() => window.sharedcopper.project.pane.current && !location.search.includes("sheet="), null, { timeout: 30000 });
    const linked = await shown();
    const want = new URLSearchParams(links[2].split("?")[1]).get("sheet");
    await page.goto(`${base}${projectUrl}?sheet=ampli_ht.kicad_sch`);
    await projectReady(page);
    await page.waitForFunction(() => !location.search.includes("sheet="), null, { timeout: 30000 });
    const byFile = await shown();
    const second = new URLSearchParams(links[1].split("?")[1]).get("sheet");
    step({
      name: "P10b a sheet's link in the list opens the project at that sheet, by its path or its file",
      ok: linked.sheet === want && want !== second && byFile.sheet === second && ["sch", "split"].includes(linked.sch),
      linked,
      want,
      byFile,
      second,
    });
    await ctx.close();
  }

  // P11 phone width
  {
    ({ ctx, page } = await newPage({ width: 390, height: 844 }));
    await page.goto(`${base}${folderUrl}?name=Phone&renderer=${renderer}`);
    await projectReady(page);
    const split = await page.locator('#view-switch [data-mode="split"]').isVisible();
    await page.click('#view-switch [data-mode="sch"]');
    // (The panels are under the canvas, one at a time: app/src/phone-panes.ts)
    await page.click('.pane-tabs [data-pane="sheets"]');
    const tree = page.locator("#sheet-tree [role=treeitem]").nth(1);
    await tree.scrollIntoViewIfNeeded();
    await tree.click();
    await page.waitForTimeout(600);
    const a = await state(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    await shot(page, "phone");
    // (The toolbar's buttons are icons at this width: each still has its name)
    const nameless = (await page.locator(".toolbar").ariaSnapshot()).split("\n").filter((l) => /^\s*- button(:| \[|$)/.test(l));
    step({ name: "P11 phone width", ok: !split && a.mode === "sch" && a.tree.length === 2 && a.tree[1].selected === "true" && !overflow && !nameless.length, nameless, split, overflow, mode: a.mode });
    await ctx.close();
  }

  // P12 download
  {
    const res = await fetch(`${base}/api/projects/${projectId}/download?format=native`);
    const zip = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const names = Object.keys(zip);
    const sch = names.filter((n) => n.endsWith(".kicad_sch"));
    // The sheets as the schematic document holds them (M9: KiCad's save of the upload, no edits here)
    const live = (await (await fetch(`${base}/api/projects/${projectId}/schematic`)).json()).files;
    const same = sch.every((n) => Buffer.from(zip[n]).toString("utf8") === live[n.replace(/^complex_hierarchy\//, "")]);
    const meta = await (await fetch(`${base}/api/projects/${projectId}`)).json();
    const save = Buffer.from(await (await fetch(`${base}/api/boards/${meta.board}/download?format=native`)).arrayBuffer());
    const board = zip["complex_hierarchy/complex_hierarchy.kicad_pcb"];
    step({
      name: "P12 project zip download",
      ok: res.ok && sch.length === 2 && same && !!board && Buffer.from(board).equals(save) && names.includes("complex_hierarchy/complex_hierarchy.kicad_pro"),
      files: names.length,
      schematics: sch,
      same,
    });
  }

  // ---- P14 .. P18 deleting boards and projects (DELETE /api/boards/<id>, /api/projects/<id>)
  const api = async (method, path) => {
    const res = await fetch(`${base}${path}`, { method });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const health = async () => (await api("GET", "/health")).body;
  const listed = async () => ({
    boards: (await api("GET", "/api/boards")).body.map((b) => b.id),
    projects: (await api("GET", "/api/projects")).body.map((p) => p.id),
  });
  const exists = (p) => stat(p).then(() => true, () => false);
  /** The metadata database's record of a deletion: its folder holds what it names, each marked deleted into it. */
  const trashRecorded = (folder) => {
    const db = new DatabaseSync(join(dataDir, "sharedcopper.db"), { readOnly: true });
    try {
      const r = db.prepare("SELECT deleted FROM trash WHERE folder = ?").get(folder);
      if (!r) return false;
      return JSON.parse(r.deleted).every((d) => db.prepare(`SELECT trash FROM ${d.kind === "board" ? "boards" : "kicad_projects"} WHERE id = ?`).get(d.id)?.trash === folder);
    } finally {
      db.close();
    }
  };
  /** A page open on @a path, counting the WebSockets it opens to /collab. */
  async function livePage(path, ready) {
    const { ctx, page } = await newPage();
    const sockets = { n: 0 };
    page.on("websocket", (ws) => ws.url().includes("/collab") && sockets.n++);
    await page.goto(`${base}${path}`);
    await ready(page);
    return { ctx, page, sockets };
  }
  /** The page says @a text in its status bar, and opens no new socket for 3 s (several retry periods). */
  async function endedQuietly(page, sockets, text) {
    await page.waitForFunction((t) => document.getElementById("status").textContent === t, text, { timeout: 15000 }).catch(() => {});
    const status = await page.evaluate(() => document.getElementById("status").textContent);
    const before = sockets.n;
    await page.waitForTimeout(3000);
    return { status, socketsBefore: before, socketsAfter: sockets.n, ok: status === text && sockets.n === before };
  }
  /** The deleted notice's link back to the list (its href), or null while hidden. */
  const backLink = (page) => page.evaluate(() => {
    const a = document.getElementById("status-back");
    return a && !a.hidden ? a.getAttribute("href") : null;
  });
  const trashFolder = /^\d{8}T\d{6}Z-(board|project)-[a-z0-9]+$/;
  const healthBefore = await health();
  const projectBoard = (await api("GET", `/api/projects/${projectId}`)).body.board;
  const folderBoard = (await api("GET", `/api/projects/${folderId}`)).body.board;

  /** The list page's inline confirm in @a row: its text and the focused control, or null when closed. */
  const confirmState = (row) =>
    row.evaluate((el) => {
      const c = el.querySelector(".confirm");
      return c ? { text: c.querySelector(".confirm-text")?.textContent, focused: document.activeElement?.textContent, buttons: [...c.querySelectorAll("button")].map((b) => b.textContent) } : null;
    });
  /**
   * Delete @a row's item from the list page (@a list): Delete, then the confirm's Delete. Resolves with
   * the server's answer and the page's status line once the row is gone.
   */
  async function deleteFromList(list, row) {
    await row.locator("button.link-btn.danger").click();
    const [res] = await Promise.all([
      list.waitForResponse((r) => r.request().method() === "DELETE", { timeout: 60000 }),
      row.locator(".confirm button.danger-btn").click(),
    ]);
    const answer = { status: res.status(), body: await res.json().catch(() => null) };
    const gone = await row.waitFor({ state: "detached", timeout: 15000 }).then(() => true, () => false);
    return { r: answer, gone, listStatus: await list.textContent("#list-status") };
  }

  // P14 a board alone, deleted from the list page while a page has it open
  {
    const { ctx, page, sockets } = await livePage(`${boardAloneUrl}?name=Dora&renderer=${renderer}`, (p) =>
      p.waitForFunction(() => window.sharedcopper?.collab?.session?.connected, null, { timeout: 180000 }),
    );
    const { ctx: listCtx, page: list } = await newPage();
    await list.goto(`${base}/`);
    const row = list.locator(`#boards tr[data-board="${boardAloneId}"]`);
    await row.waitFor({ timeout: 30000 });
    const ui = {
      projectBoardRow: await list.locator(`#boards tr[data-board="${projectBoard}"]`).count(),
      projectDeletes: await list.locator(`[data-project-card="${projectId}"] button.link-btn.danger`).allTextContents(),
    };
    await row.locator("button.link-btn.danger").click();
    ui.asked = await confirmState(row);
    await shot(list, "list-confirm");
    // The list refreshes every 10 s: an open confirm stays
    await list.waitForTimeout(10500);
    ui.afterRefresh = await confirmState(row);
    await row.locator(".confirm button.quiet-btn").click();
    ui.cancelled = { confirm: await confirmState(row), focused: await list.evaluate(() => document.activeElement?.textContent), still: (await api("GET", `/api/boards/${boardAloneId}`)).status };
    await row.locator("button.link-btn.danger").click();
    await list.keyboard.press("Escape");
    ui.escaped = { confirm: await confirmState(row), still: (await api("GET", `/api/boards/${boardAloneId}`)).status };
    const { r, gone, listStatus } = await deleteFromList(list, row);
    ui.gone = gone;
    ui.listStatus = listStatus;
    await listCtx.close();
    const ended = await endedQuietly(page, sockets, "This board was deleted. An admin can restore it.");
    const notice = await page.evaluate(() => window.sharedcopper.collab.session.deleted);
    await shot(page, "board-deleted");
    await ctx.close();
    const folder = r.body?.trash ?? "";
    const trashed = join(dataDir, "trash", folder);
    const files = {
      base: await exists(join(trashed, "boards", boardAloneId, "base.kicad_pcb")),
      upload: await exists(join(trashed, "boards", boardAloneId, "upload.kicad_pcb")),
      record: trashRecorded(folder),
      gone: !(await exists(join(dataDir, "boards", boardAloneId))),
    };
    const after = { info: (await api("GET", `/api/boards/${boardAloneId}`)).status, download: (await api("GET", `/api/boards/${boardAloneId}/download?format=native`)).status };
    const l = await listed();
    const h = await health();
    const asked = 'Delete "video"? This removes it for everyone.';
    step({
      name: "P14 delete a board alone from the list (inline confirm, Cancel, Esc): the row goes, the open page is told and stops, the board 404s, its files are in the trash",
      ok: ui.projectBoardRow === 0 && ui.projectDeletes.join() === "Delete" &&
        ui.asked?.text === asked && ui.asked.focused === "Cancel" && ui.asked.buttons.join() === "Delete,Cancel" && ui.afterRefresh?.text === asked &&
        ui.cancelled.confirm === null && ui.cancelled.focused === "Delete" && ui.cancelled.still === 200 &&
        ui.escaped.confirm === null && ui.escaped.still === 200 && ui.gone && ui.listStatus === 'Deleted "video". An admin can restore it.' &&
        r.status === 200 && r.body.deleted.length === 1 && r.body.deleted[0].kind === "board" && r.body.deleted[0].id === boardAloneId &&
        r.body.deleted[0].name === "video" && trashFolder.test(folder) && folder.endsWith(`-board-${boardAloneId}`) &&
        ended.ok && notice?.what?.id === boardAloneId && Object.values(files).every(Boolean) &&
        after.info === 404 && after.download === 404 && !l.boards.includes(boardAloneId) && h.boards === healthBefore.boards - 1,
      response: r,
      ui,
      ended,
      notice,
      files,
      after,
      health: { before: healthBefore.boards, after: h.boards },
    });
  }

  // P15 a project's board cannot be deleted on its own
  {
    const r = await api("DELETE", `/api/boards/${projectBoard}`);
    const still = (await api("GET", `/api/boards/${projectBoard}`)).status;
    step({
      name: "P15 delete a project's board: 409 naming the project",
      ok: r.status === 409 && r.body.project?.id === projectId && r.body.error.includes(projectId) && r.body.error.includes("Complex hierarchy demo") && still === 200,
      response: r,
      still,
    });
  }

  // P16 a project, deleted from the list page while its page is open: its board and schematic go with it
  {
    const { ctx, page, sockets } = await livePage(`${folderUrl}?name=Erin&renderer=${renderer}`, async (p) => {
      await projectReady(p);
      await p.waitForFunction(() => window.sharedcopper?.collab?.session?.connected, null, { timeout: 180000 });
    });
    const { ctx: listCtx, page: list } = await newPage();
    await list.goto(`${base}/`);
    const row = list.locator(`[data-project-card="${folderId}"]`);
    await row.waitFor({ timeout: 30000 });
    await row.locator("button.link-btn.danger").click();
    const ui = { asked: await confirmState(row) };
    await row.locator(".confirm button.quiet-btn").click();
    ui.cancelled = await confirmState(row);
    const { r, gone, listStatus } = await deleteFromList(list, row);
    Object.assign(ui, { gone, listStatus, kept: await list.locator(`[data-project-card="${projectId}"]`).count() });
    await listCtx.close();
    const ended = await endedQuietly(page, sockets, "This project was deleted. An admin can restore it.");
    await shot(page, "project-deleted");
    await ctx.close();
    const folder = r.body?.trash ?? "";
    const trashed = join(dataDir, "trash", folder);
    const files = {
      project: await exists(join(trashed, "projects", folderId, "blobs")),
      schematic: await exists(join(trashed, "projects", folderId, "sch", "base.json")),
      board: await exists(join(trashed, "boards", folderBoard, "base.kicad_pcb")),
      record: trashRecorded(folder),
      projectGone: !(await exists(join(dataDir, "projects", folderId))),
      boardGone: !(await exists(join(dataDir, "boards", folderBoard))),
    };
    const after = {
      project: (await api("GET", `/api/projects/${folderId}`)).status,
      schematic: (await api("GET", `/api/projects/${folderId}/schematic`)).status,
      board: (await api("GET", `/api/boards/${folderBoard}`)).status,
    };
    const l = await listed();
    const h = await health();
    step({
      name: "P16 delete a project from the list with its page open: board and schematic go with it, the page is told and stops",
      ok: ui.asked?.text === 'Delete "pic_programmer" with its board and schematic? This removes them for everyone.' && ui.cancelled === null && ui.gone &&
        ui.listStatus === 'Deleted "pic_programmer". An admin can restore it.' && ui.kept === 1 && r.status === 200 && r.body.deleted.map((d) => `${d.kind}:${d.id}`).join() === `project:${folderId},board:${folderBoard}` &&
        r.body.deleted[0].name === "pic_programmer" && trashFolder.test(folder) && folder.endsWith(`-project-${folderId}`) && ended.ok &&
        Object.values(files).every(Boolean) && Object.values(after).every((s) => s === 404) &&
        !l.projects.includes(folderId) && !l.boards.includes(folderBoard) &&
        h.projects === healthBefore.projects - 1 && h.boards === healthBefore.boards - 2,
      response: r,
      ui,
      ended,
      files,
      after,
      health: { before: [healthBefore.projects, healthBefore.boards], after: [h.projects, h.boards] },
    });
  }

  // P17 unknown ids, and deleting twice
  {
    const r = {
      board: (await api("DELETE", "/api/boards/zzzzzz999")).status,
      project: (await api("DELETE", "/api/projects/zzzzzz999")).status,
      badId: (await api("DELETE", "/api/boards/NOT.AN.ID")).status,
      boardAgain: (await api("DELETE", `/api/boards/${boardAloneId}`)).status,
      projectAgain: (await api("DELETE", `/api/projects/${folderId}`)).status,
    };
    step({ name: "P17 delete an unknown id: 404", ok: Object.values(r).every((s) => s === 404), ...r });
  }

  // P18 a restart: still deleted; a page opened on a deleted board is told so and does not retry
  {
    await stopServer(server);
    server = await startServer();
    const l = await listed();
    const h = await health();
    const status = {
      board: (await api("GET", `/api/boards/${boardAloneId}`)).status,
      project: (await api("GET", `/api/projects/${folderId}`)).status,
      projectBoard: (await api("GET", `/api/boards/${folderBoard}`)).status,
      kept: (await api("GET", `/api/projects/${projectId}`)).status,
    };
    // (Its repo has nothing to show now: a page that still has the board, as a stale tab does, by its id)
    const { ctx, page, sockets } = await livePage(`/?doc=${boardAloneId}&name=Dora&renderer=${renderer}`, (p) =>
      p.waitForFunction(() => /deleted/.test(document.getElementById("status").textContent), null, { timeout: 180000 }),
    );
    const before = sockets.n;
    await page.waitForTimeout(3000);
    const pageStatus = await page.evaluate(() => document.getElementById("status").textContent);
    const back = await backLink(page);
    await ctx.close();
    step({
      name: "P18 after a restart: still deleted, the rest still there, a page on the deleted board stops",
      ok: status.board === 404 && status.project === 404 && status.projectBoard === 404 && status.kept === 200 &&
        l.boards.join() === projectBoard && l.projects.join() === projectId && h.boards === 1 && h.projects === 1 &&
        pageStatus === "This board was deleted. An admin can restore it." && back === "/" && before === 1 && sockets.n === 1,
      status,
      listed: l,
      health: h,
      pageStatus,
      back,
      sockets: { before, after: sockets.n },
    });
  }

  /** A board alone, uploaded through the API (the video demo): its id and its page's url. */
  async function uploadBoard(title) {
    const form = new FormData();
    form.append("pcb", new Blob([await readFile(join(demos, "video", "video.kicad_pcb"))]), "video.kicad_pcb");
    form.append("pro", new Blob([await readFile(join(demos, "video", "video.kicad_pro"))]), "video.kicad_pro");
    form.append("title", title);
    form.set("org", TEST_ORG);
    const res = await fetch(`${base}/api/boards`, { method: "POST", body: form });
    const body = await res.json();
    if (!res.ok) throw new Error(`upload: ${res.status} ${JSON.stringify(body)}`);
    return body;
  }

  // P19 the list's Delete on a board someone deleted meanwhile: the server's 404 in the row
  {
    const { id } = await uploadBoard("Gone meanwhile");
    const { ctx, page: list } = await newPage();
    await list.goto(`${base}/`);
    const row = list.locator(`#boards tr[data-board="${id}"]`);
    await row.waitFor({ timeout: 30000 });
    const behind = (await api("DELETE", `/api/boards/${id}`)).status;
    await row.locator("button.link-btn.danger").click();
    const [res] = await Promise.all([
      list.waitForResponse((r) => r.request().method() === "DELETE", { timeout: 60000 }),
      row.locator(".confirm button.danger-btn").click(),
    ]);
    await row.locator(".row-error:not(:empty)").waitFor({ timeout: 15000 }).catch(() => {});
    const s = {
      behind,
      status: res.status(),
      error: await row.locator(".row-error").textContent(),
      confirm: await confirmState(row),
      listStatus: await list.textContent("#list-status"),
    };
    await shot(list, "list-error");
    await ctx.close();
    step({
      name: "P19 list: a delete the server refuses shows its reason in the row",
      ok: behind === 200 && s.status === 404 && s.error === '"Gone meanwhile" was already deleted.' && s.confirm === null && s.listStatus === "",
      ...s,
    });
  }

  // P20 the editor's menu: Delete project… on a project's page; Delete board… with a second page open
  {
    const menuLabels = (page) => page.evaluate(() => [...document.querySelectorAll(".popup-menu [role=menuitem]")].map((b) => b.dataset.label));
    const dialogState = (page) =>
      page.evaluate(() => {
        const d = document.getElementById("delete-doc-dialog");
        return d && { open: d.open, title: d.querySelector("h3")?.textContent, text: d.querySelector(".dlg-question")?.textContent, ok: d.querySelector("button.danger-btn")?.textContent, focused: document.activeElement?.textContent };
      });
    // A project's page offers the project (its board goes with it), and Esc closes the menu
    const { ctx: pCtx, page: p } = await livePage(`${projectUrl}?name=Alice&renderer=${renderer}`, async (pg) => {
      await projectReady(pg);
      await pg.waitForFunction(() => window.sharedcopper?.collab?.session?.connected, null, { timeout: 180000 });
    });
    await p.click("#doc-menu-btn");
    // (the ⋯ menu's setup, inspection and editing entries, in their order)
    const INSPECT = "Find…,Net Inspector,Zone Manager,Geometric Constraints,Design Variants,Footprint Fields Table,Board Statistics,Clearance Resolution,Constraints Resolution,Track Skew,Measure Tool";
    const EDITS = `Board Setup…,Page Settings…,${INSPECT},Edit Track & Via Properties…,Edit Teardrops…,Cleanup Tracks & Vias…,Remove Unused Pads…,Swap Layers…,Global Deletions…,Embed 3D Models…,Rebuild Patterns and Stitching,Edit Text and Graphics Properties…,Reannotate by Position…,Generate Placement Rule Areas…,Repeat Layout…,Order Boards…,Fabrication Outputs…,Export 3D…,Import Netlist…,Import Specctra Session…`;
    const MCAD = "Link MCAD tool…";
    const LIBRARIES = "Manage Symbol Libraries…,Manage Footprint Libraries…,Manage Design Block Libraries…,Save Symbols to Library…,Save Footprints to Library…,Symbol Library Browser,Footprint Library Browser";
    const AREAS = "Reserve an Area,Reserve Around Selection";
    const PLUGINS = "PCB Calculator,Plugins…";
    const SHARE = "Share & access…,Repository settings";
    const projectMenu = await menuLabels(p);
    await p.keyboard.press("Escape");
    const projectMenuClosed = (await menuLabels(p)).length === 0;
    await pCtx.close();

    const { id, url: menuBoardUrl } = await uploadBoard("Menu board");
    const connected = (pg) => pg.waitForFunction(() => window.sharedcopper?.collab?.session?.connected, null, { timeout: 180000 });
    const a = await livePage(`${menuBoardUrl}?name=Alice&renderer=${renderer}`, connected);
    const b = await livePage(`${menuBoardUrl}?name=Bob&renderer=${renderer}`, connected);
    await a.page.click("#doc-menu-btn");
    const boardMenu = await menuLabels(a.page);
    await a.page.click('.popup-menu [role=menuitem][data-label="Delete board…"]');
    const asked = await dialogState(a.page);
    await shot(a.page, "editor-delete-dialog");
    await a.page.keyboard.press("Escape");
    const escaped = { dialog: await dialogState(a.page), still: (await api("GET", `/api/boards/${id}`)).status };
    await a.page.click("#doc-menu-btn");
    await a.page.click('.popup-menu [role=menuitem][data-label="Delete board…"]');
    const [res] = await Promise.all([
      a.page.waitForResponse((r) => r.request().method() === "DELETE", { timeout: 60000 }),
      a.page.click("#delete-doc-dialog button.danger-btn"),
    ]);
    const endedA = await endedQuietly(a.page, a.sockets, "This board was deleted. An admin can restore it.");
    const endedB = await endedQuietly(b.page, b.sockets, "This board was deleted. An admin can restore it.");
    const s = {
      projectMenu,
      projectMenuClosed,
      boardMenu,
      asked,
      escaped,
      status: res.status(),
      dialogAfter: await dialogState(a.page),
      backA: await backLink(a.page),
      backB: await backLink(b.page),
      menuButtonA: await a.page.locator("#doc-menu-btn").isVisible(),
      endedA,
      endedB,
      after: (await api("GET", `/api/boards/${id}`)).status,
    };
    await shot(b.page, "editor-deleted-other-page");
    await a.ctx.close();
    await b.ctx.close();
    step({
      name: "P20 editor menu (Board Setup…, the inspection tools, the bulk edits, Fabrication Outputs… and Export 3D… first): Delete project… on a project, Delete board… (dialog, Esc) with a second page open: both pages say so, with a link back",
      ok: projectMenu.join() === `${EDITS},Jobsets…,${MCAD},${LIBRARIES},${AREAS},PCB Calculator,Simulator,Plugins…,Share & access…,Project Files,Repository settings,Update Files…,Make a Copy,Compare with File…,Delete project…` && projectMenuClosed && boardMenu.join() === `${EDITS},${MCAD},Save Footprints to Library…,${AREAS},${PLUGINS},${SHARE},Download Project File,Add a Schematic…,Make a Copy,Compare with File…,Delete board…` &&
        asked?.open && asked.title === "Delete board" && asked.ok === "Delete board" &&
        asked.text === 'Delete "Menu board"? This removes it for everyone.' && asked.focused === "Cancel" &&
        escaped.dialog?.open === false && escaped.still === 200 && s.status === 200 && s.dialogAfter?.open === false &&
        s.backA === "/" && s.backB === "/" && !s.menuButtonA && endedA.ok && endedB.ok && s.after === 404,
      ...s,
    });
  }

  // ---- P21 a new, empty project from /new (Start from: Empty project)
  {
    const { page } = await newPage();
    await page.goto(`${base}/new`);
    await page.click(`#into [data-org="${TEST_ORG}"]`);
    await page.click('#start [data-value="empty"]');
    const form = await page.evaluate(() => ({
      nameShown: !document.getElementById("name-field").hidden,
      dropHidden: document.getElementById("drop").hidden,
      submitDisabled: document.getElementById("submit").disabled,
      submitText: document.getElementById("submit").textContent,
    }));
    await page.fill("#name", "Blank board");
    await shot(page, "new-empty-project");
    await Promise.all([page.waitForURL(onRepoPage, { timeout: 120000 }), page.click("#submit")]);
    const at = await repoAt(page);
    const id = at.info.projects[0]?.id;
    const meta = await (await fetch(`${base}/api/projects/${id}`)).json();
    await projectReady(page);
    await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected, null, { timeout: 180000 });
    const opened = await page.evaluate(() => ({
      sheets: document.querySelectorAll("#sheet-tree [role=treeitem]").length,
      layers: document.querySelectorAll("#layers .layer").length,
    }));
    const pcb = await (await fetch(`${base}/api/projects/${id}/files/${encodeURIComponent("Blank board.kicad_pcb")}`)).text();
    await shot(page, "new-empty-project-open");
    await page.close();
    const post = async (body) => (await fetch(`${base}/api/projects`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).status;
    const refused = { noName: await post({ org: TEST_ORG }), slash: await post({ name: "a/b", org: TEST_ORG }), dot: await post({ name: ".hidden", org: TEST_ORG }) };
    const s = {
      form,
      path: at.path,
      root: meta.root,
      files: meta.files?.map((f) => f.path),
      sheets: meta.sheets?.length,
      board: meta.board,
      fileVersion: meta.fileVersion,
      pcbHead: pcb.slice(0, 80),
      opened,
      refused,
    };
    step({
      name: "P21 new empty project: KiCad's three files in this KiCad's versions, its schematic and board open; bad names refused",
      ok:
        form.nameShown && form.dropHidden && form.submitDisabled && form.submitText === "Create and open" &&
        meta.root === "Blank board.kicad_sch" && s.files?.join() === "Blank board.kicad_pcb,Blank board.kicad_pro,Blank board.kicad_sch" &&
        s.sheets === 1 && !!meta.board && meta.fileVersion > 20250114 && /^\(kicad_pcb\s*\(version (\d+)\)/.test(pcb) &&
        opened.sheets === 1 && opened.layers > 5 && Object.values(refused).every((c) => c === 400),
      ...s,
    });
  }

  // ---- P21b a new project from one of KiCad's templates (Start from: Template), and every template makes one
  {
    const { page } = await newPage();
    await page.goto(`${base}/new`);
    await page.click(`#into [data-org="${TEST_ORG}"]`);
    await page.click('#start [data-value="template"]');
    await page.waitForSelector("#templates .template");
    const before = await page.evaluate(() => ({ cards: document.querySelectorAll(".template").length, submitDisabled: document.getElementById("submit").disabled }));
    await page.click('[data-template="Arduino_Uno"]');
    const suggested = await page.inputValue("#name");
    await page.keyboard.press("ArrowRight");
    const next = { id: await page.evaluate(() => document.activeElement.dataset.template), name: await page.inputValue("#name") };
    await page.keyboard.press("ArrowLeft");
    const about = await page.textContent(".template-about");
    await page.waitForFunction(() => document.querySelector('[data-template="Arduino_Uno"] img').naturalWidth > 0);
    await shot(page, "new-from-template");
    await page.fill("#name", "Motor shield");
    await Promise.all([page.waitForURL(onRepoPage, { timeout: 120000 }), page.click("#submit")]);
    const id = (await repoAt(page)).info.projects[0]?.id;
    const meta = await (await fetch(`${base}/api/projects/${id}`)).json();
    await projectReady(page);
    await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected, null, { timeout: 180000 });
    await shot(page, "new-from-template-open");
    await page.close();
    const post = (body) => fetch(`${base}/api/projects`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ org: TEST_ORG, ...body }) });
    const { templates } = await (await fetch(`${base}/api/templates`)).json();
    const made = [];
    for (const [i, t] of templates.entries()) {
      const r = await post({ name: `From template ${i}`, template: t.id });
      const p = await r.json();
      made.push({ id: t.id, ok: r.status === 201 && !!p.board && p.root === `From template ${i}.kicad_sch` && !!t.description, error: p.error });
    }
    const unknown = (await post({ name: "Unknown", template: "../Arduino_Uno" })).status;
    const s = { before, suggested, next, about, files: meta.files?.map((f) => f.path), board: meta.board, failed: made.filter((m) => !m.ok), unknown };
    step({
      name: "P21b new project from a template: its files named after the project, its libraries kept; every template makes a project; an unknown one is refused",
      ok:
        before.cards === templates.length && templates.length > 10 && before.submitDisabled && suggested === "Arduino Uno Shield" && next.id !== "Arduino_Uno" && next.name !== suggested &&
        /Arduino Uno Rev3/.test(about) && s.files?.join() === ["Arduino_MountingHole.pretty/MountingHole_1.2mm.kicad_mod", "Arduino_MountingHole.pretty/MountingHole_3.2mm.kicad_mod", "fp-lib-table", "Motor shield.kicad_pcb", "Motor shield.kicad_pro", "Motor shield.kicad_sch"].join() &&
        !!meta.board && s.failed.length === 0 && unknown === 400,
      ...s,
    });

    // P21c KiCad's archive
    const get = async (project) => unzipSync(new Uint8Array(await (await fetch(`${base}/api/projects/${project}/download?format=native`)).arrayBuffer()));
    const bare = (files) => Object.fromEntries(Object.entries(files).map(([p, d]) => [p.replace(/^[^/]+\//, ""), d]));
    const archive = { ...bare(await get(id)), "Motor shield.wbk": Buffer.from('{ "version": 6 }\n') };
    const upload = new FormData();
    upload.set("org", TEST_ORG);
    upload.set("title", "From an archive");
    upload.set("zip", new Blob([zipSync(archive)]), "Motor shield-2026-01-01_120000.zip");
    const unarchived = await fetch(`${base}/api/projects`, { method: "POST", body: upload });
    const project = await unarchived.json();
    const again = unarchived.ok ? bare(await get(project.id)) : {};
    const differ = [...new Set([...Object.keys(archive), ...Object.keys(again)])].filter((p) => !archive[p] || !again[p] || Buffer.compare(Buffer.from(archive[p]), Buffer.from(again[p])) !== 0);
    step({
      name: "P21c KiCad's archive of a project uploads, and the download has every file of it again",
      ok: unarchived.status === 201 && project.skipped?.length === 0 && Object.keys(archive).length === 7 && differ.length === 0,
      status: unarchived.status,
      error: project.error,
      skipped: project.skipped,
      files: Object.keys(archive),
      differ,
    });
  }

  // ---- P22 Make a Copy
  {
    const post = (body) => fetch(`${base}/api/projects`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ org: TEST_ORG, ...body }) });
    const bare = async (project) =>
      Object.fromEntries(
        Object.entries(unzipSync(new Uint8Array(await (await fetch(`${base}/api/projects/${project}/download?format=native`)).arrayBuffer()))).map(([p, d]) => [p.replace(/^[^/]+\//, ""), Buffer.from(d).toString("utf8")]),
      );
    const connected = (pg) => pg.waitForFunction(() => window.sharedcopper?.collab?.session?.connected, null, { timeout: 180000 });
    const upload = new FormData();
    upload.set("org", TEST_ORG);
    upload.set("title", "Hierarchy to copy");
    upload.set("zip", new Blob([await readFile(zipPath)]), "complex_hierarchy.zip");
    const original = await (await fetch(`${base}/api/projects`, { method: "POST", body: upload })).json();
    const path = original.url.slice(1);

    // A file outside the project, pushed with git
    const clone = join(out, "copy-source");
    const git = (...a) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "core.autocrlf=false", "-c", `http.extraHeader=Authorization: Basic ${Buffer.from(`git:${testSession().token}`).toString("base64")}`, ...a], { encoding: "utf8", windowsHide: true });
    git("clone", "-q", `${base}${original.gitUrl}`, clone);
    await mkdir(join(clone, "docs"));
    await writeFile(join(clone, "docs", "bring-up.md"), "Power first.\n");
    git("-C", clone, "add", "docs/bring-up.md");
    git("-C", clone, "commit", "-q", "-m", "Notes");
    git("-C", clone, "push", "-q", "origin", "HEAD:master");

    // A live edit: R302 deleted on the board
    const { ctx, page } = await newPage();
    await page.goto(`${base}${original.url}?renderer=${renderer}`);
    await projectReady(page);
    await connected(page);
    const kiid = await page.evaluate(async () => (await window.sharedcopper.collab.footprintInfo("R302"))?.kiid);
    await page.evaluate((k) => window.sharedcopper.collab.select([k]), kiid);
    await page.click('#view-switch [data-mode="board"]');
    await page.keyboard.press("Delete");
    // (Playwright's waitForFunction doesn't wait for a promise)
    for (const end = Date.now() + 30000; (await (await fetch(`${base}/api/boards/${original.board}`)).json()).seq === 0; await page.waitForTimeout(100))
      if (Date.now() > end) throw new Error("the deletion of R302 never reached the server");

    await page.click("#doc-menu-btn");
    await Promise.all([page.waitForURL((u) => u.pathname === "/new", { timeout: 60000 }), page.click('.popup-menu [role=menuitem][data-label="Make a Copy"]')]);
    await page.click(`#into [data-org="${TEST_ORG}"]`);
    await page.waitForFunction(() => document.getElementById("name").value !== "");
    const form = await page.evaluate(() => ({
      heading: document.getElementById("repos-title").textContent,
      name: document.getElementById("name").value,
      title: document.getElementById("title").value,
      about: document.getElementById("copy-about").textContent,
      start: document.querySelector('#start [aria-checked="true"]').dataset.value,
      submit: document.getElementById("submit").textContent,
    }));
    await shot(page, "make-a-copy");
    // A name one of its sheets has
    await page.fill("#name", "ampli_ht");
    await page.click("#submit");
    await page.waitForSelector("#upload-status.error");
    const taken = await page.textContent("#upload-status");
    await page.fill("#name", "Second try");
    await Promise.all([page.waitForURL((u) => onRepoPage(u) && u.pathname !== original.url, { timeout: 120000 }), page.click("#submit")]);
    const at = await repoAt(page);
    const id = at.info.projects[0]?.id;
    await projectReady(page);
    await connected(page);
    const opened = await page.evaluate(async () => ({ sheets: document.querySelectorAll("#sheet-tree [role=treeitem]").length, r302: (await window.sharedcopper.collab.footprintInfo("R302"))?.kiid ?? null }));
    await shot(page, "make-a-copy-open");
    await ctx.close();

    const [was, now] = [await bare(original.id), await bare(id)];
    const renamed = (p) => p.replace(/^complex_hierarchy\.(?=kicad_(pro|sch|pcb|prl|dru)$)/, "Second try.");
    const copyClone = join(out, "copy-clone");
    git("clone", "-q", `${base}${at.info.gitUrl}`, copyClone);
    const s = {
      form,
      taken,
      path: at.path,
      files: Object.keys(now).sort(),
      want: Object.keys(was).map(renamed).sort(),
      oldNames: Object.entries(now).filter(([p, d]) => /\.kicad_(sch|pcb|pro)$/.test(p) && /\(project "complex_hierarchy"|complex_hierarchy\.kicad_(sch|pro)"/.test(d)).map(([p]) => p),
      instances: /\(project "Second try"/.test(now["ampli_ht.kicad_sch"] ?? ""),
      sheetfile: (now["Second try.kicad_pcb"] ?? "").includes('(sheetfile "Second try.kicad_sch")') || !(was["complex_hierarchy.kicad_pcb"] ?? "").includes('(sheetfile "complex_hierarchy.kicad_sch")'),
      opened,
      notes: await readFile(join(copyClone, "docs", "bring-up.md"), "utf8").catch((e) => String(e)),
      log: git("-C", copyClone, "log", "--format=%s").trim().split("\n"),
      original: (await bare(original.id))["complex_hierarchy.kicad_pro"] === was["complex_hierarchy.kicad_pro"] && !!was["complex_hierarchy.kicad_pcb"],
      seq: (await (await fetch(`${base}/api/projects/${id}`)).json()).seq,
      missing: (await post({ copy: `${TEST_ORG}/nothing-here`, name: "x" })).status,
    };
    step({
      name: "P22 Make a Copy: the project as it is now, live edits and the repository's other files too, under its new name and without its history",
      ok:
        form.heading === "Make a copy" && form.name === "complex_hierarchy-copy" && form.title === "Hierarchy to copy" && form.start === "copy" && form.submit === "Copy and open" && form.about.includes(path) && /private/.test(form.about) &&
        /already has another file named ampli_ht\.kicad_sch/.test(taken) && s.files.join() === s.want.join() && !s.oldNames.length && s.instances && s.sheetfile &&
        opened.sheets === 3 && opened.r302 === null && s.notes === "Power first.\n" && s.log.length === 2 && s.original && s.seq === 0 && s.missing === 404,
      ...s,
    });

    // P22b a board alone
    const { id: boardId, url: boardUrl } = await uploadBoard("Copied alone");
    const made = await post({ copy: boardUrl.slice(1), name: "Alone too", title: "Alone too" });
    const copied = await made.json();
    const native = async (b) => (await (await fetch(`${base}/api/boards/${b}/download?format=native`)).text()).replace(/\s+/g, " ");
    step({
      name: "P22b a board alone copied: the same board under its new name, in a repository of its own",
      ok: made.status === 201 && copied.name === "Alone too" && copied.id !== boardId && copied.url !== boardUrl && (await native(copied.id)) === (await native(boardId)),
      status: made.status,
      copied,
    });
  }
} catch (e) {
  step({ name: "exception", ok: false, error: String(e?.stack || e) });
}

result.logs = logs.slice(0, 200);
result.serverLog = serverLog.join("").split("\n").slice(-60);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
await browser.close();
server.kill("SIGTERM");
const failed = result.steps.filter((s) => !s.ok);
console.error(`${result.steps.length - failed.length}/${result.steps.length} steps passed (${renderer})`);
process.exit(failed.length ? 1 : 0);
