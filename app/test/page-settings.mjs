// SPDX-License-Identifier: AGPL-3.0-or-later
// M16 f end to end: Page Settings and drawing sheets (app/src/page-settings.ts, core-harness/src/drawing_sheets.h,
// board_page.h, sch_page.h) with the document server (data dir) and headless Chromium pages (Alice, Bob), on KiCad's
// interf_u demo, whose project names a drawing sheet of its own, and complex_hierarchy (three sheet files).
//   W1  a project's own drawing sheet: the schematic and the board find it, and the canvas draws it (without it, the
//       default); the server's plot of the sheet has it too
//   W2  Page Settings from the ⋯ menu: the board's paper and title block; the preview follows; the drawing sheet under the
//       pointer in the menu is shown and not kept
//   W3  one of KiCad's drawing sheets chosen: its paper comes with it; OK is one group; the sheet is embedded in the
//       board; Bob's copy and the download have it, and the server's plot; one undo takes everything back
//   W4  title block, Today, and a custom size; a size KiCad refuses is refused, and says so
//   W5  the schematic's: the sheet on the canvas; a field on every sheet reaches each file, the others only this one
//   W6  a drawing sheet from the computer is embedded in the schematic; a file that isn't one is refused
//   W7  the project's drawing sheet replaced (Update Files): the open pages draw the new one
//   W8  watching only: everything shown, no OK
//   W10 Save a Copy: a drawing sheet becomes the project's own file, opens in its editor in a new tab, and what is
//       edited there is on the schematic
//   W9  phone width (390 px): the dialog fits
//
//   node page-settings.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --templates <dir>
//                          --app <dist> --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu] [--only <W..>]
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
const port = Number(opt("port", "8786"));
const only = opt("only", "") && new RegExp(`^(${opt("only")})$`);
const runs = (id) => !only || only.test(id);
const serverPath = opt("server");
const { zipSync, unzipSync } = createRequire(serverPath)("fflate");

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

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
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--templates", opt("templates"), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")]),
  { stdio: ["ignore", "pipe", "pipe"] },
);
const serverLog = [];
for (const stream of [server.stdout, server.stderr]) stream.on("data", (d) => serverLog.push(String(d)));
await new Promise((resolve, reject) => {
  const t = setInterval(() => {
    if (!serverLog.join("").includes("listening on")) return;
    clearInterval(t);
    resolve();
  }, 50);
  server.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.join("")}`)));
  setTimeout(() => reject(new Error(`server did not start: ${serverLog.join("")}`)), 60000);
});
const base = `http://127.0.0.1:${port}`;

const result = { renderer, steps: [] };
const browser = await chromium.launch({ headless: true, args: renderer === "webgpu" ? WEBGPU_FLAGS : [] });
result.browser = `chromium ${browser.version()}`;
/** A step passes when every named check is exactly true. */
const step = (name, checks, info = {}) => {
  const failed = Object.entries(checks).filter(([, v]) => v !== true).map(([k]) => k);
  result.steps.push({ name, ok: !failed.length, failed, ...info });
  console.error(`${failed.length ? "FAIL" : "ok  "} ${name}${failed.length ? ` [${failed.join(", ")}] ${JSON.stringify(info).slice(0, 2500)}` : ""}`);
};
const logs = [];
const live = new Set();

async function upload(name) {
  const files = await walk(join(demos, name));
  const form = new FormData();
  form.append("zip", new Blob([zipSync(Object.fromEntries(Object.entries(files).map(([p, d]) => [`${name}/${p}`, d])))]), `${name}.zip`);
  form.append("by", "Alice");
  form.set("org", TEST_ORG);
  const res = await fetch(`${base}/api/projects`, { method: "POST", body: form });
  const meta = await res.json();
  if (!res.ok) throw new Error(`upload failed: ${JSON.stringify(meta)}`);
  return { ...meta, files };
}

/** A page on the project, its board and schematic sessions connected. */
async function open(name, project, o = {}) {
  const ctx = await browser.newContext(signedIn({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1, ...o }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${name} ${m.type()}: ${m.text()}`));
  await page.goto(`${base}${project.url}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.pageSettings && window.sharedcopper.project?.pageSettings, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  live.add(page);
  page.on("close", () => live.delete(page));
  return { ctx, page, name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const mode = (p, of) => ev(p, (v) => window.sharedcopper.project.setMode(v), of === "board" ? "board" : "sch");
const seqs = (p) => ev(p, () => ({ board: window.sharedcopper.collab.session.serverSeq, sch: window.sharedcopper.project.session.serverSeq }));
/** Every page has the server's latest groups. */
async function settled(...pages) {
  for (const p of pages)
    await ev(p, async () => {
      await window.sharedcopper.collab.session.settled(20000);
      await window.sharedcopper.project.session.settled(20000);
    });
  for (let i = 0; i < 100; i++) {
    const all = await Promise.all(pages.map(seqs));
    if (all.every((s) => s.board === all[0].board && s.sch === all[0].sch)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("the pages did not settle");
}
const boardPage = (p) => ev(p, () => window.sharedcopper.collab.client.request("sharedcopper.page.v1.Get", {}));
const schPage = (p) => ev(p, () => window.sharedcopper.collab.client.request("sharedcopper.schpage.v1.Get", { sheet: window.sharedcopper.project.current().path }));
/** The whole page (A4) in view. */
const whole = (p, of) =>
  ev(
    p,
    (board) => {
      const { collab, project } = window.sharedcopper;
      if (board) return collab.view.setViewport(-20e6, -20e6, 0.45e6);
      project.pane.fit();
    },
    of === "board",
  );
let shots = 0;
/** The canvas as drawn, kept in the page for differs(). */
async function canvas(p, surface) {
  await p.page.waitForTimeout(400);
  await p.page.screenshot({ path: join(out, `canvas-${surface}-${++shots}.png`) });
  return ev(p, async (s) => {
    const r = await window.sharedcopper.collab.client.request("sharedcopper.viewer.v1.Snapshot", { surface: s });
    window.__shots ??= [];
    return window.__shots.push(new Uint32Array(r.rgba)) - 1;
  }, surface);
}
/** How many pixels differ. (A redrawn edge may round otherwise: a few hundred are the same picture, a drawing sheet's thousands
 *  aren't.) */
const differs = (p, a, b) => ev(p, ([x, y]) => window.__shots[x].reduce((n, v, i) => n + (v !== window.__shots[y][i] ? 1 : 0), 0), [a, b]);
const SAME = 300;
const plot = async (project, of) => {
  const url =
    of === "board"
      ? `${base}/api/boards/${project.board}/export/svg?layers=Edge.Cuts&mode-single=true`
      : `${base}/api/projects/${project.id}/export/plot?format=svg&pages=1`;
  const res = await fetch(url);
  const data = new Uint8Array(await res.arrayBuffer());
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status} ${new TextDecoder().decode(data).slice(0, 300)}`);
  const one = data[0] === 0x50 && data[1] === 0x4b ? Object.values(unzipSync(data))[0] : data;
  return new TextDecoder().decode(one);
};

const DLG = { board: "#page-settings", schematic: "#sch-page-settings" };
async function openDialog(p, of, tap = false) {
  await mode(p, of);
  if (of === "board") {
    await p.page.locator("#doc-menu-btn")[tap ? "tap" : "click"]();
    await p.page.locator('.popup-menu [role=menuitem]:has-text("Page Settings…")')[tap ? "tap" : "click"]();
  } else await ev(p, () => document.querySelector('#sch-draw [data-action="pageSettings"]').click());
  await p.page.waitForSelector(`${DLG[of]}[open]`, { timeout: 20000 });
  await drawn(p, of);
}
/** The preview shows what the dialog has now. */
async function drawn(p, of) {
  await p.page.waitForFunction((d) => document.querySelector(`${d} .page-preview`)?.src, DLG[of], { timeout: 20000 });
  await p.page.waitForFunction((k) => window.sharedcopper[k === "board" ? "collab" : "project"].pageSettings.drawing === "no", of, { timeout: 20000 });
}
const preview = async (p, of) => {
  await drawn(p, of);
  return ev(p, async (d) => (await fetch(document.querySelector(`${d} .page-preview`).src)).text(), DLG[of]);
};
const control = (p, of, name) => p.page.locator(`${DLG[of]} [data-control="${name}"]`);
const menuItem = (p, of, label) => p.page.locator(`${DLG[of]} .popup-menu [role=menuitem][data-label="${label}"]`);
const error = (p, of) => p.page.locator(`${DLG[of]} .dlg-error`).textContent();
const ok = async (p, of) => {
  await p.page.click(`${DLG[of]} button[type=submit]`);
  await p.page.waitForSelector(`${DLG[of]}[open]`, { state: "detached", timeout: 20000 }).catch(() => undefined);
};
const cancel = (p, of) => p.page.click(`${DLG[of]} .dlg-actions button:not([type=submit])`);
const download = async (project) => unzipSync(new Uint8Array(await (await fetch(`${base}/api/projects/${project.id}/download?format=native`)).arrayBuffer()));
const text = (files, name) => new TextDecoder().decode(files[Object.keys(files).find((f) => f.endsWith(name))] ?? new Uint8Array());

try {
  const interf = await upload("interf_u");
  const alice = await open("Alice", interf);

  if (runs("W1")) {
    const NAME = "pagelayout_logo.kicad_wks";
    const info = {};
    const checks = {};
    // (the demo names it for its board; the schematic has the default until it's given it)
    for (const [of, surface, get, name] of [["board", "board", boardPage, ""], ["schematic", "sch", schPage, NAME]]) {
      const page = await get(alice);
      await mode(alice, of);
      await whole(alice, of);
      await canvas(alice, surface);
      const before = await canvas(alice, surface);
      const plotted = await plot(interf, of);
      await ev(
        alice,
        ([side, to]) => {
          const { collab, project } = window.sharedcopper;
          const changes = { "/drawing_sheet": to };
          return side === "board"
            ? collab.session.edit(() => collab.client.request("sharedcopper.page.v1.Apply", { changes }))
            : project.session.edit(() => collab.client.request("sharedcopper.schpage.v1.Apply", { changes }));
        },
        [of, name],
      );
      await settled(alice);
      const other = await canvas(alice, surface);
      const found = (await get(alice)).problem;
      const plottedOther = await plot(interf, of);
      await ev(alice, (side) => window.sharedcopper[side === "board" ? "collab" : "project"].session.undo(), of);
      await settled(alice);
      const again = await canvas(alice, surface);
      checks[`${of}Listed`] = page.projectSheets.join() === NAME;
      checks[`${of}Named`] = page.state.drawing_sheet === (of === "board" ? NAME : "");
      checks[`${of}Found`] = page.problem === "" && found === "";
      const pixels = [await differs(alice, before, other), await differs(alice, before, again)];
      checks[`${of}Drawn`] = pixels[0] > SAME * 4;
      checks[`${of}Undone`] = pixels[1] < SAME;
      checks[`${of}Plotted`] = plotted.length !== plottedOther.length;
      info[of] = { sheet: page.state.drawing_sheet, pixels, found, plots: [plotted.length, plottedOther.length] };
    }
    step("W1 a project's own drawing sheet: found in the project, drawn on the canvas, and in the server's plots", checks, info);
  }

  const bob = await open("Bob", interf);

  if (runs("W2")) {
    await openDialog(alice, "board");
    const at = await preview(alice, "board");
    await alice.page.screenshot({ path: join(out, "board.png") });
    await control(alice, "board", "paper").click();
    await menuItem(alice, "board", "A3").click();
    const a3 = await preview(alice, "board");
    await control(alice, "board", "title").fill("Preview title");
    const titled = await preview(alice, "board");
    await control(alice, "board", "drawing-sheet").click();
    await menuItem(alice, "board", "None").hover();
    const hovered = await preview(alice, "board");
    await alice.page.screenshot({ path: join(out, "sheet-menu.png") });
    await alice.page.keyboard.press("Escape");
    const back = await preview(alice, "board");
    const seq = (await seqs(alice)).board;
    await cancel(alice, "board");
    const view = (svg) => /viewBox="([^"]*)"/.exec(svg)?.[1];
    step(
      "W2 Page Settings from the ⋯ menu: the preview follows the paper, the title, and the drawing sheet under the pointer; Cancel changes nothing",
      {
        paper: view(at) !== view(a3),
        title: a3 !== titled,
        hovered: hovered.length < titled.length,
        back: back.length === titled.length,
        nothing: (await seqs(alice)).board === seq,
        safe: !/<script/i.test(titled),
      },
      { views: [view(at), view(a3)], sizes: [at, a3, titled, hovered, back].map((s) => s.length) },
    );
  }

  if (runs("W3")) {
    const before = { page: await boardPage(alice), seq: (await seqs(alice)).board, plot: await plot(interf, "board") };
    await openDialog(alice, "board");
    await control(alice, "board", "drawing-sheet").click();
    await menuItem(alice, "board", "KiCad's Drawing Sheets").click();
    await menuItem(alice, "board", "ISO 7200, English").click();
    await menuItem(alice, "board", "A3").click();
    await alice.page.waitForFunction((d) => /^A3 · /.test(document.querySelector(`${d} [data-control="paper"]`).textContent), DLG.board, { timeout: 20000 });
    await drawn(alice, "board");
    await alice.page.screenshot({ path: join(out, "kicad-sheet.png") });
    const chosen = await control(alice, "board", "drawing-sheet").textContent();
    await ok(alice, "board");
    await settled(alice, bob);
    const FILE = "A3_ISO5457-1999_ISO7200-2004_EN.kicad_wks";
    const [a, b] = [await boardPage(alice), await boardPage(bob)];
    const seq = (await seqs(alice)).board;
    const files = await download(interf);
    const plotted = await plot(interf, "board");
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await settled(alice, bob);
    const undone = await boardPage(bob);
    step(
      "W3 one of KiCad's drawing sheets: the paper it's for, one group, embedded in the board, in Bob's copy, the download, and the server's plot; one undo",
      {
        one: seq === before.seq + 1,
        title: chosen === "A3 · ISO 7200, English",
        paper: a.state.paper.type === "A3" && a.state.paper.portrait === false,
        named: a.state.drawing_sheet === `kicad-embed://${FILE}`,
        embedded: a.embeddedSheets.includes(FILE),
        found: a.problem === "" && b.problem === "",
        bob: JSON.stringify(a.state) === JSON.stringify(b.state) && b.embeddedSheets.includes(FILE),
        boardFile: text(files, "interf_u.kicad_pcb").includes(`(name "${FILE}")`) && /\(paper "A3"\)/.test(text(files, "interf_u.kicad_pcb")),
        projectFile: JSON.parse(text(files, "interf_u.kicad_pro")).pcbnew.page_layout_descr_file === `kicad-embed://${FILE}`,
        plotted: plotted !== before.plot,
        undone: JSON.stringify(undone.state) === JSON.stringify(before.page.state) && !undone.embeddedSheets.includes(FILE),
      },
      { chosen, a, b: b.state, undone: undone.state, seq, before: before.seq },
    );
  }

  if (runs("W4")) {
    await openDialog(alice, "board");
    await control(alice, "board", "title").fill("Interface \"A\" <&>");
    await control(alice, "board", "rev").fill("C");
    await control(alice, "board", "today").click();
    const today = await control(alice, "board", "date").inputValue();
    await control(alice, "board", "paper").click();
    await menuItem(alice, "board", "Custom Size").click();
    await control(alice, "board", "width").fill("9999999");
    await control(alice, "board", "height").fill("150");
    await alice.page.click(`${DLG.board} button[type=submit]`);
    await alice.page.waitForFunction((d) => document.querySelector(`${d} .dlg-error`).textContent, DLG.board, { timeout: 20000 });
    const refused = await error(alice, "board");
    const marked = await control(alice, "board", "width").getAttribute("aria-invalid");
    await alice.page.screenshot({ path: join(out, "refused.png") });
    await control(alice, "board", "width").fill("250");
    await ok(alice, "board");
    await settled(alice, bob);
    const { state } = await boardPage(bob);
    const pcb = text(await download(interf), "interf_u.kicad_pcb");
    step(
      "W4 title block, Today, and a custom size reach Bob and the board file; a page too large is refused",
      {
        refused: refused.length > 10,
        marked: marked === "true",
        paper: state.paper.type === "User" && state.paper.width === 250 && state.paper.height === 150,
        title: state.title_block.title === 'Interface "A" <&>' && state.title_block.rev === "C",
        date: /^\d{4}-\d\d-\d\d$/.test(today) && state.title_block.date === today,
        file: /\(paper "User" 250(\.0*)? 150(\.0*)?\)/.test(pcb) && pcb.includes('(rev "C")'),
      },
      { refused, state, today },
    );
  }

  if (runs("W7")) {
    await mode(alice, "board");
    await whole(alice, "board");
    await canvas(alice, "board");
    const own = await canvas(alice, "board");
    // (KiCad's logo sheet without its picture and half its texts: one line)
    const wks = '(kicad_wks (version 20231118) (generator "pl_editor") (generator_version "9.0") (setup (textsize 1.5 1.5) (linewidth 0.5) (textlinewidth 0.15) (left_margin 10) (right_margin 10) (top_margin 10) (bottom_margin 10)) (rect (name "") (start 0 0 ltcorner) (end 0 0)))\n';
    const form = new FormData();
    form.append("files", new Blob([wks]), "pagelayout_logo.kicad_wks");
    form.append("author", "Alice");
    const res = await fetch(`${base}/api/projects/${interf.id}/files`, { method: "POST", body: form });
    const body = await res.json();
    await alice.page.waitForTimeout(3000);
    const replaced = await canvas(alice, "board");
    const page = await boardPage(alice);
    const pixels = await differs(alice, own, replaced);
    step("W7 the project's drawing sheet replaced: the open page draws the new one", { saved: res.ok, drawn: pixels > SAME * 4, found: page.problem === "" }, { status: res.status, body, pixels, problem: page.problem });
  }

  const complex = await upload("complex_hierarchy");
  const carol = await open("Carol", complex);

  if (runs("W5")) {
    const before = await schPage(carol);
    const seq = (await seqs(carol)).sch;
    await openDialog(carol, "schematic");
    await carol.page.screenshot({ path: join(out, "schematic.png") });
    await control(carol, "schematic", "title").fill("Only here");
    await control(carol, "schematic", "company").fill("Everywhere Ltd");
    await carol.page.click(`${DLG.schematic} [data-everywhere="company"]`);
    await ok(carol, "schematic");
    await settled(carol);
    const after = await schPage(carol);
    const files = await download(complex);
    const others = after.pages.filter((f) => f !== after.page);
    await ev(carol, () => window.sharedcopper.project.session.undo());
    await settled(carol);
    const undone = await schPage(carol);
    step(
      "W5 the schematic's Page Settings: this sheet's title, the company on every sheet, one group, one undo",
      {
        several: after.pages.length > 1 && after.pages[0] === "complex_hierarchy.kicad_sch",
        one: (await seqs(carol)).sch === seq + 2,
        title: after.state.sheets[after.page].title_block.title === "Only here" && others.every((f) => after.state.sheets[f].title_block.title === before.state.sheets[f].title_block.title),
        company: after.pages.every((f) => after.state.sheets[f].title_block.company === "Everywhere Ltd"),
        files: after.pages.every((f) => text(files, f).includes('(company "Everywhere Ltd")')),
        undone: JSON.stringify(undone.state) === JSON.stringify(before.state),
      },
      { page: after.page, pages: after.pages, state: after.state },
    );
  }

  if (runs("W6")) {
    await openDialog(carol, "schematic");
    const input = carol.page.locator(`${DLG.schematic} input[type=file]`);
    await input.setInputFiles({ name: "notes.kicad_wks", mimeType: "text/plain", buffer: Buffer.from("not a drawing sheet") });
    await carol.page.waitForFunction((d) => document.querySelector(`${d} .dlg-error`).textContent, DLG.schematic, { timeout: 20000 });
    const refused = await error(carol, "schematic");
    const kept = await control(carol, "schematic", "drawing-sheet").textContent();
    await input.setInputFiles({ name: "ours.kicad_wks", mimeType: "text/plain", buffer: interf.files["pagelayout_logo.kicad_wks"] });
    await carol.page.waitForFunction((d) => document.querySelector(`${d} [data-control="drawing-sheet"]`).textContent === "ours.kicad_wks", DLG.schematic, { timeout: 20000 });
    await ok(carol, "schematic");
    await settled(carol);
    const after = await schPage(carol);
    const files = await download(complex);
    step(
      "W6 a drawing sheet from the computer is embedded in the schematic; a file that isn't one is refused",
      {
        refused: refused.startsWith("notes.kicad_wks: ") && kept === "Default",
        named: after.state.drawing_sheet === "kicad-embed://ours.kicad_wks",
        found: after.problem === "" && after.embeddedSheets.join() === "ours.kicad_wks",
        file: text(files, "complex_hierarchy.kicad_sch").includes('(name "ours.kicad_wks")'),
        projectFile: JSON.parse(text(files, "complex_hierarchy.kicad_pro")).schematic.page_layout_descr_file === "kicad-embed://ours.kicad_wks",
      },
      { refused, kept, state: after.state.drawing_sheet, embedded: after.embeddedSheets, problem: after.problem },
    );
  }

  if (runs("W10")) {
    const seq = (await seqs(carol)).sch;
    // (KiCad's default, or the one W6 embedded)
    const shown = (await schPage(carol)).state.drawing_sheet?.split("/").pop() || "drawing-sheet.kicad_wks";
    await openDialog(carol, "schematic");
    await control(carol, "schematic", "title").fill("House style");
    const none = await control(carol, "schematic", "edit-sheet").isVisible();
    await control(carol, "schematic", "copy-sheet").click();
    const offered = await control(carol, "schematic", "new-sheet").inputValue();
    await control(carol, "schematic", "new-sheet").fill("a/b");
    await carol.page.keyboard.press("Enter");
    const refused = await carol.page.textContent(`${DLG.schematic} .dlg-error`);
    await control(carol, "schematic", "new-sheet").fill("house");
    await carol.page.screenshot({ path: join(out, "new-sheet.png") });
    await control(carol, "schematic", "create-sheet").click();
    await control(carol, "schematic", "edit-sheet").waitFor({ timeout: 20000 });
    await carol.page.screenshot({ path: join(out, "edit-sheet.png") });
    const [page] = await Promise.all([carol.ctx.waitForEvent("page"), control(carol, "schematic", "edit-sheet").click()]);
    await page.waitForFunction(() => window.sharedcopperSheet, null, { timeout: 60000 });
    const editor = { page, name: "Carol's editor" };
    const at = await ev(editor, () => ({ path: location.pathname, items: window.sharedcopperSheet.painted().items.length, label: document.querySelector('#canvas-tools [data-control="page"]').textContent }));
    await page.screenshot({ path: join(out, "editor.png") });
    await ok(carol, "schematic");
    await settled(carol);
    const named = (await schPage(carol)).state.drawing_sheet;
    const had = await canvas(carol, "sch");
    await ev(editor, async () => {
      const { session, client, refresh } = window.sharedcopperSheet;
      await session.edit(() => client.request("sharedcopper.sheetdoc.v1.Edit", { op: "edit", add: [{ type: "rect", start: { x: 40, y: 40, corner: "lt" }, end: { x: 40, y: 40, corner: "rb" }, lineWidth: 2 }] }));
      await refresh();
    });
    // (Written to the project some 20 s after the last edit)
    let pixels = 0;
    for (let i = 0; i < 45 && pixels <= SAME * 4; i++) {
      await carol.page.waitForTimeout(1000);
      pixels = await differs(carol, had, await canvas(carol, "sch"));
    }
    await page.close();
    await openDialog(carol, "schematic");
    const again = await control(carol, "schematic", "edit-sheet").isVisible();
    await cancel(carol, "schematic");
    step(
      "W10 Save a Copy: the drawing sheet shown as the project's own file, in its editor in a new tab; the schematic follows the edits",
      { none: none === false, offered: offered === shown, refused: /name/.test(refused), address: at.path.endsWith("/-/drawing-sheets/house.kicad_wks"), items: at.items > 10, label: /landscape/.test(at.label), named: named === "house.kicad_wks", one: (await seqs(carol)).sch === seq + 1, follows: pixels > SAME * 4, again },
      { shown, offered, refused, at, named, pixels },
    );
  }

  if (runs("W8")) {
    await ev(carol, () => (window.sharedcopper.project.session.readOnly = true));
    await openDialog(carol, "schematic");
    const s = await ev(carol, (d) => {
      const el = document.querySelector(d);
      return { okShown: el.querySelector("button[type=submit]").checkVisibility(), inert: el.querySelector(".page-settings-fields").inert, close: el.querySelector(".dlg-actions button").textContent };
    }, DLG.schematic);
    await cancel(carol, "schematic");
    await ev(carol, () => (window.sharedcopper.project.session.readOnly = false));
    step("W8 watching only: the settings are shown, and there is no OK", { noOk: s.okShown === false, inert: s.inert === true, close: s.close === "Close" }, s);
  }

  if (runs("W9")) {
    const phone = await open("Phone", complex, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await openDialog(phone, "board", true);
    const board = await ev(phone, (d) => ({ w: document.querySelector(d).scrollWidth - document.querySelector(d).clientWidth, page: document.documentElement.scrollWidth }), DLG.board);
    await phone.page.screenshot({ path: join(out, "phone.png") });
    await cancel(phone, "board");
    await openDialog(phone, "schematic", true);
    const sch = await ev(phone, (d) => ({ w: document.querySelector(d).scrollWidth - document.querySelector(d).clientWidth, page: document.documentElement.scrollWidth }), DLG.schematic);
    await phone.page.screenshot({ path: join(out, "phone-schematic.png") });
    step("W9 phone width (390 px): the dialog fits", { board: board.w <= 0 && board.page <= 390, schematic: sch.w <= 0 && sch.page <= 390 }, { board, sch });
  }
} catch (e) {
  step("exception", { none: false }, { error: String(e?.stack || e) });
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
