// SPDX-License-Identifier: AGPL-3.0-or-later
// Items 9a and 9b end to end: shapes, text boxes, tables, and images on a schematic sheet, and the points to drag of what is selected
// (app/src/schematic/drawing.ts, tools.ts, context-menu.ts; core-harness/src/sch_drawing.h, sch_points.h,
// sch_table_properties.h), with the document server (data dir) and headless Chromium pages (Alice, Bob), on KiCad's
// complex_hierarchy demo.
//   D1  each shape from the toolbar, click by click: one group each, on Bob's page and in the download; undo takes one back
//   D2  an arc's modes (the hint's menu, Alt+/), Switch Direction, Delete Last Point; Esc drops the shape, then the tool
//   D3  a text box asks for its text; Cancel drops it
//   D4  a table: its dialog, what it refuses, OK, Cancel; Table Properties by E, by a double click, and from the panel
//   D5  points: a rectangle's corner (Esc, then for good; one group, one undo), a sheet's, and an arc's modes
//   D6  a polygon's corners from the right-click menu, and Delete on a corner
//   D7  an image from the file picker, dropped, and pasted; a file that isn't one is refused
//   D8  someone else's edit arrives while a shape is being drawn, and the shape goes on; a table holds edits back
//   D9  the tool goes on, on another sheet
//   D10 watching only: no points, and only what changes nothing in the menu
//   D11 phone width (390 px): a rectangle by taps
//   D12 Align from the menu and from the panel's buttons, for several items
//   D13 Change To and Justify on a label; O, and Insert to repeat it
//   D14 Break and Slice from the menu; Ctrl+4 takes the whole connection
//   D15 a table's rows and columns from the menu, and its CSV file
//   D16 Ctrl+Shift+V asks about the designators; Ctrl+A, Ctrl+Shift+A, Ctrl+Shift+C
//   D23 View's choices: directive labels, simulation marks, and each kind of ERC marker
//
//   node sheet-drawing.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --demos <kicad demos dir>
//                          --out <dir> [--renderer cairo|webgpu] [--only <D..>]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { deflateSync, crc32 } from "node:zlib";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { TEST_ORG, signedIn, testAccount, withTestAccount } from "../../server/test/test-org.ts";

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

/** A PNG of one color. */
function png(width, height, [r, g, b]) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array(width).fill(Buffer.from([r, g, b])))]);
  const data = deflateSync(Buffer.concat(Array(height).fill(row)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", data), chunk("IEND", Buffer.alloc(0))]);
}

const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")]),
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

async function upload(name) {
  const files = await walk(join(demos, name));
  const form = new FormData();
  form.append("zip", new Blob([zipSync(Object.fromEntries(Object.entries(files).map(([p, d]) => [`${name}/${p}`, d])))]), `${name}.zip`);
  form.append("by", "Alice");
  form.set("org", TEST_ORG);
  const res = await fetch(`${base}/api/projects`, { method: "POST", body: form });
  const meta = await res.json();
  if (!res.ok) throw new Error(`upload failed: ${JSON.stringify(meta)}`);
  return meta;
}

/** Where the tests draw: empty paper right of the root sheet's symbols (nm). */
const MM = 1e6;
const AT = { x: 220 * MM, y: 60 * MM };
/** nm per CSS pixel, set for every step. */
const K = 0.17e6;

/** A page on the project's schematic, with the empty paper in view. */
async function open(name, project, o = {}) {
  const { account, ...rest } = o;
  const options = { viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1, ...rest };
  const ctx = await browser.newContext(account ? options : signedIn(options, name));
  if (account) await ctx.addCookies(account.cookie.split(/;\s*/).map((c) => ({ name: c.slice(0, c.indexOf("=")), value: c.slice(c.indexOf("=") + 1), url: base })));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${name} ${m.type()}: ${m.text()}`));
  await page.goto(`${base}${project.url}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.project?.session?.connected && window.sharedcopper.project.pageSettings, null, { timeout: 180000 });
  await page.evaluate(() => window.sharedcopper.project.setMode("sch"));
  const p = { ctx, page, name };
  await view(p);
  return p;
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const view = async (p, at = AT) => {
  await ev(p, ([cx, cy, k]) => window.sharedcopper.project.pane.setViewport({ cx, cy, nmPerCssPixel: k }), [at.x, at.y, K]);
  await p.page.waitForTimeout(300);
};
/** (dx, dy) in mm from the middle of what the step draws, as a point of the page. */
const pt = (p, dx, dy, at = AT) => ev(p, ([x, y]) => window.sharedcopper.project.toClient(x, y), [at.x + dx * MM, at.y + dy * MM]);
const idle = (p) => ev(p, () => window.sharedcopper.project.drawing.queue.then(() => window.sharedcopper.project.session.settled(20000)).then(() => undefined));
async function click(p, dx, dy, o = {}) {
  const c = await pt(p, dx, dy, o.at);
  await p.page.mouse.move(c.x - 6, c.y - 6);
  await p.page.mouse.move(c.x, c.y);
  await p.page.mouse.click(c.x, c.y, { button: o.button ?? "left", clickCount: o.count ?? 1 });
  if (!o.quick) await idle(p);
}
async function drag(p, from, to, o = {}) {
  const [a, b] = [await pt(p, ...from), await pt(p, ...to)];
  await p.page.mouse.move(a.x, a.y);
  await p.page.waitForTimeout(150);
  await p.page.mouse.down();
  for (let i = 1; i <= 5; i++) await p.page.mouse.move(a.x + ((b.x - a.x) * i) / 5, a.y + ((b.y - a.y) * i) / 5);
  if (o.hold) return;
  await p.page.mouse.up();
  await p.page.waitForTimeout(300);
  await idle(p);
}
const key = async (p, k) => {
  await p.page.keyboard.press(k);
  await p.page.waitForTimeout(80);
  await idle(p);
};
const state = (p) => ev(p, () => ({ ...window.sharedcopper.project.drawing.state, ops: undefined }));
const seq = (p) => ev(p, () => window.sharedcopper.project.session.serverSeq);
/** The sheet's items of a class, by KIID. */
const items = async (p, cls) => (await ev(p, () => window.sharedcopper.project.items())).filter((i) => i.class === cls);
const added = (before, after) => after.filter((a) => !before.some((b) => b.kiid === a.kiid));
const stateOf = async (p, kiid) => (await ev(p, (k) => window.sharedcopper.project.stateOf(k), kiid)).state;
/** Its KiCad API message (base64) has the text. */
const says = async (p, kiid, text) => Buffer.from((await stateOf(p, kiid)) ?? "", "base64").includes(text);
const sexpr = (s) => (s ? JSON.stringify(s) : "");
const same = async (kiid, ...pages) => {
  const all = [];
  for (const p of pages) all.push(sexpr(await stateOf(p, kiid)));
  return all.every((s) => s && s === all[0]);
};
/** Bob has what Alice has. */
async function settled(...pages) {
  for (let i = 0; i < 100; i++) {
    for (const p of pages) await idle(p);
    const all = await Promise.all(pages.map(seq));
    if (all.every((s) => s === all[0])) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("the pages did not settle");
}
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
const tool = async (p, name) => {
  const b = p.page.locator(`#sch-draw [data-tool="${name}"]`);
  if (await b.count()) await b.click();
  else {
    await p.page.click('#sch-draw [aria-label="Shapes"]');
    await p.page.click(`.popup-menu [role=menuitem][data-id="${name}"]`);
  }
  await idle(p);
  // (With the Select tool back, the page asks what is selected)
  if (!name) await p.page.waitForTimeout(200);
};
const hint = (p) => p.page.locator("#sch-draw-hint").innerText();
const undo = async (p) => {
  await ev(p, () => window.sharedcopper.project.undo());
  await idle(p);
};
const select = async (p, kiids) => {
  await ev(p, (k) => window.sharedcopper.project.tools.select(k), kiids);
  await p.page.waitForTimeout(150);
};
const points = (p) => ev(p, () => window.sharedcopper.project.tools.points ?? null);
const status = (p) => p.page.locator("#status").innerText();
const download = async (project) => unzipSync(new Uint8Array(await (await fetch(`${base}/api/projects/${project.id}/download?format=native`)).arrayBuffer()));
const rootOf = (files) => new TextDecoder().decode(files[Object.keys(files).find((f) => f.endsWith("complex_hierarchy.kicad_sch"))]);
const DLG = "#sch-table-props";
/** Alice draws a rectangle @a at, and is back with the Select tool. */
async function rectangle(p, x0, y0, x1, y1) {
  const before = await items(p, "SCH_SHAPE");
  await tool(p, "rectangle");
  await click(p, x0, y0);
  await click(p, x1, y1);
  await tool(p, "");
  return added(before, await items(p, "SCH_SHAPE"))[0];
}

let failed = null;
try {
  const project = await upload("complex_hierarchy");
  const alice = await open("Alice", project);
  const bob = await open("Bob", project);
  await shot(alice, "start");

  if (runs("D1")) {
    // Each tool's clicks (mm), and what the file has for it
    const shapes = [
      ["rectangle", [[-40, -30], [-25, -20]], "(rectangle"],
      ["circle", [[-10, -25], [-5, -25]], "(circle"],
      ["ellipse", [[5, -30], [20, -22]], "(ellipse"],
      ["arc", [[30, -25], [35, -25], [30, -30]], "(arc"],
      ["ellipseArc", [[-40, -10], [-25, 0], [-25, -5], [-32, -10]], "(ellipse_arc"],
      ["bezier", [[-10, -10], [-5, 0], [5, -10], [8, 0]], "(bezier"],
      ["polygon", [[20, -10], [30, -10], [30, 0], [20, 0]], "(polyline"],
    ];
    const checks = {};
    const info = {};
    for (const [name, clicks] of shapes) {
      const [before, s0] = [await items(alice, "SCH_SHAPE"), await seq(alice)];
      await tool(alice, name);
      const label = (await hint(alice)).split("\n")[0];
      for (const c of clicks) await click(alice, ...c);
      if (name === "polygon") await key(alice, "End");
      const now = added(before, await items(alice, "SCH_SHAPE"));
      // (KiCad's next curve goes on from this one's end, until Esc)
      if (name === "bezier") await key(alice, "Escape");
      const s = await state(alice);
      await settled(alice, bob);
      checks[`${name}: one shape`] = now.length === 1;
      checks[`${name}: one group`] = (await seq(alice)) === s0 + 1;
      checks[`${name}: the tool goes on`] = s.tool === name && !s.drawing;
      checks[`${name}: Bob has it`] = now.length === 1 && (await same(now[0].kiid, alice, bob));
      info[name] = { label, state: s, n: now.length };
    }
    await shot(alice, "shapes");
    await tool(alice, "");
    checks["the last one is selected"] = (await ev(alice, () => window.sharedcopper.project.tools.selection.length)) === 1;
    checks["its points show"] = ((await points(alice))?.at.length ?? 0) >= 4;
    const text = rootOf(await download(project));
    for (const [name, , word] of shapes) checks[`${name}: in the file`] = text.includes(word);
    const n = (await items(alice, "SCH_SHAPE")).length;
    await undo(alice);
    checks["undo takes one back"] = (await items(alice, "SCH_SHAPE")).length === n - 1;
    step("D1 every shape from the toolbar: one group each, with Bob, and in the file; undo", checks, info);
  }

  if (runs("D2")) {
    const checks = {};
    const info = {};
    await alice.page.click('#sch-draw [aria-label="Shapes"]');
    await alice.page.waitForTimeout(300);
    await shot(alice, "shapes-menu");
    await alice.page.keyboard.press("Escape");
    await tool(alice, "arc");
    info.hint = await hint(alice);
    await alice.page.click('#sch-draw-hint button:has-text("Mode:")');
    await alice.page.waitForTimeout(300);
    await shot(alice, "arc-modes");
    await alice.page.click('.popup-menu [role=menuitem][data-id="startEndMid"]');
    await idle(alice);
    checks["the menu sets the mode"] = (await state(alice)).arcMode === "startEndMid" && (await hint(alice)).includes("a point on the arc");
    await key(alice, "Alt+/");
    checks["Alt+/ is the next one"] = (await state(alice)).arcMode === "startEndCenter";
    await alice.page.click('#sch-draw-hint button:has-text("Mode:")');
    await alice.page.click('.popup-menu [role=menuitem][data-id="center"]');
    await idle(alice);
    await click(alice, -40, 15);
    await click(alice, -35, 15);
    checks["it is being drawn"] = (await state(alice)).drawing === true;
    checks["its buttons"] = /Switch Direction\s+Delete Last Point\s+Cancel/.test(await hint(alice));
    await alice.page.click('#sch-draw-hint button:has-text("Switch Direction")');
    await alice.page.click('#sch-draw-hint button:has-text("Delete Last Point")');
    await idle(alice);
    info.back = await state(alice);
    const before = await items(alice, "SCH_SHAPE");
    await click(alice, -34, 15);
    await click(alice, -40, 10);
    checks["it is drawn after a point was taken back"] = added(before, await items(alice, "SCH_SHAPE")).length === 1;
    await click(alice, -20, 15);
    const [n, s0] = [(await items(alice, "SCH_SHAPE")).length, await seq(alice)];
    await key(alice, "Escape");
    const dropped = await state(alice);
    checks["Esc drops the shape"] = dropped.tool === "arc" && !dropped.drawing && (await items(alice, "SCH_SHAPE")).length === n && (await seq(alice)) === s0;
    await key(alice, "Escape");
    checks["Esc again ends the tool"] = (await state(alice)).tool === "";
    step("D2 an arc's modes, its direction, a point taken back; Esc", checks, info);
  }

  if (runs("D3")) {
    const checks = {};
    const before = await items(alice, "SCH_TEXTBOX");
    await tool(alice, "textBox");
    await click(alice, 0, 10);
    await click(alice, 25, 20, { quick: true });
    await alice.page.waitForSelector("#symbol-text[open]");
    await alice.page.keyboard.type("First line");
    await alice.page.keyboard.press("Enter");
    await alice.page.keyboard.type("second line");
    await alice.page.keyboard.press("Control+Enter");
    await idle(alice);
    const now = added(before, await items(alice, "SCH_TEXTBOX"));
    checks["one text box"] = now.length === 1;
    checks["its text"] = now.length === 1 && (await says(alice, now[0].kiid, "second line"));
    await settled(alice, bob);
    checks["Bob has it"] = now.length === 1 && (await same(now[0].kiid, alice, bob));
    const s0 = await seq(alice);
    await click(alice, 0, 25);
    await click(alice, 25, 30, { quick: true });
    await alice.page.waitForSelector("#symbol-text[open]");
    await alice.page.keyboard.press("Escape");
    await idle(alice);
    checks["Cancel drops it"] = (await items(alice, "SCH_TEXTBOX")).length === before.length + 1 && (await seq(alice)) === s0;
    checks["the tool goes on"] = (await state(alice)).tool === "textBox";
    await tool(alice, "");
    await shot(alice, "text-box");
    step("D3 a text box asks for its text; Cancel drops it", checks);
  }

  if (runs("D4")) {
    const checks = {};
    const info = {};
    const before = await items(alice, "SCH_TABLE");
    const cell = (r, c) => alice.page.locator(`${DLG} textarea[data-row="${r}"][data-col="${c}"]`);
    const ok = async () => {
      await alice.page.click(`${DLG} button[type=submit]`);
      await idle(alice);
    };
    await tool(alice, "table");
    await click(alice, -40, 30);
    checks["it follows the pointer"] = (await state(alice)).placing === true;
    await click(alice, 10, 45, { quick: true });
    await alice.page.waitForSelector(`${DLG}[open]`);
    await alice.page.waitForTimeout(200);
    await shot(alice, "table-dialog");
    checks["no layer to choose"] = (await alice.page.locator(`${DLG} [data-chooser="Layer"]`).count()) === 0;
    await cell(0, 0).fill("Rail");
    await cell(0, 1).fill("Volts");
    await ok();
    const now = added(before, await items(alice, "SCH_TABLE"));
    checks["one table"] = now.length === 1;
    await settled(alice, bob);
    checks["Bob has it"] = now.length === 1 && (await same(now[0].kiid, alice, bob));
    checks["its cells"] = now.length === 1 && (await says(alice, now[0].kiid, "Volts"));
    const s0 = await seq(alice);
    await click(alice, -40, -50);
    await click(alice, -20, -40, { quick: true });
    await alice.page.waitForSelector(`${DLG}[open]`);
    await alice.page.keyboard.press("Escape");
    await idle(alice);
    checks["Cancel drops it"] = (await items(alice, "SCH_TABLE")).length === before.length + 1 && (await seq(alice)) === s0;
    await tool(alice, "");
    // Table Properties: E, a double click on a cell, the panel's button
    const kiid = now[0]?.kiid;
    await select(alice, [kiid]);
    await alice.page.waitForSelector('#sch-props [data-action="tableProperties"]');
    await key(alice, "e");
    await alice.page.waitForSelector(`${DLG}[open]`);
    checks["E: its cells"] = (await cell(0, 1).inputValue()) === "Volts";
    await cell(0, 1).fill("Voltage");
    await ok();
    await settled(alice, bob);
    checks["one group"] = (await seq(alice)) === s0 + 1 && (await says(bob, kiid, "Voltage"));
    await key(alice, "Escape");
    const at = await pt(alice, -38, 31.5);
    await shot(alice, "before-double-click");
    await alice.page.mouse.dblclick(at.x, at.y);
    checks["a double click"] = await alice.page.waitForSelector(`${DLG}[open]`, { timeout: 5000 }).then(() => true, () => false);
    if (checks["a double click"]) await alice.page.click(`${DLG} .dlg-actions button:not([type=submit])`);
    info.selection = await ev(alice, () => window.sharedcopper.project.inspector.actions?.table);
    await alice.page.click('#sch-props [data-action="tableProperties"]').catch(() => undefined);
    checks["the panel's button"] = await alice.page.waitForSelector(`${DLG}[open]`, { timeout: 5000 }).then(() => true, () => false);
    await alice.page.keyboard.press("Escape");
    await undo(alice);
    checks["one undo"] = (await says(alice, kiid, "Volts"));
    await shot(alice, "table");
    step("D4 a table and its properties", checks, info);
  }

  if (runs("D5")) {
    const checks = {};
    const info = {};
    const r = await rectangle(alice, 30, 30, 45, 40);
    const was = sexpr(await stateOf(alice, r.kiid));
    const p0 = await points(alice);
    info.points = p0;
    checks["a rectangle's points"] = (p0?.at.length ?? 0) >= 8;
    await shot(alice, "points");
    const s0 = await seq(alice);
    await drag(alice, [45, 40], [55, 50], { hold: true });
    await alice.page.waitForTimeout(200);
    checks["the pointer has it"] = (await ev(alice, () => window.sharedcopper.project.tools.handle)) === true;
    await alice.page.keyboard.press("Escape");
    await alice.page.waitForTimeout(300);
    await alice.page.mouse.up();
    await idle(alice);
    checks["Esc puts it back"] = sexpr(await stateOf(alice, r.kiid)) === was && (await seq(alice)) === s0;
    checks["the points are there again"] = ((await points(alice))?.at.length ?? 0) >= 8;
    await drag(alice, [45, 40], [55, 50]);
    await settled(alice, bob);
    checks["one group"] = (await seq(alice)) === s0 + 1;
    checks["it is bigger"] = sexpr(await stateOf(alice, r.kiid)) !== was && (await same(r.kiid, alice, bob));
    checks["still selected, with its points"] = ((await points(alice))?.at.length ?? 0) >= 8;
    info.box = (await items(alice, "SCH_SHAPE")).find((i) => i.kiid === r.kiid)?.bbox;
    await undo(alice);
    checks["one undo"] = sexpr(await stateOf(alice, r.kiid)) === was;
    // An arc's points keep its center, its ends, or its angle
    const before = await items(alice, "SCH_SHAPE");
    await tool(alice, "arc");
    for (const c of [[60, 30], [65, 30], [60, 25]]) await click(alice, ...c);
    await tool(alice, "");
    const arc = added(before, await items(alice, "SCH_SHAPE"))[0];
    const mode0 = (await points(alice))?.arcEditMode;
    await key(alice, "Control+Space");
    const mode1 = (await points(alice))?.arcEditMode;
    checks["Ctrl+Space: an arc's mode"] = !!arc && !!mode0 && !!mode1 && mode0 !== mode1;
    info.modes = [mode0, mode1];
    // A sheet's
    const sheet = (await items(alice, "SCH_SHEET"))[0];
    const [bx, by, bw, bh] = sheet.bbox;
    await view(alice, { x: bx + bw / 2, y: by + bh / 2 });
    await select(alice, [sheet.kiid]);
    const sp = await points(alice);
    checks["a sheet's points"] = (sp?.at.length ?? 0) >= 4;
    const right = Math.max(...sp.at.map((a) => a[0]));
    const bottom = Math.max(...sp.at.map((a) => a[1]));
    const toPage = (x, y) => ev(alice, ([x, y]) => window.sharedcopper.project.toClient(x, y), [x, y]);
    const [a, b] = [await toPage(right, bottom), await toPage(right + 10.16e6, bottom + 5.08e6)];
    const sheetWas = sexpr(await stateOf(alice, sheet.kiid));
    await alice.page.mouse.move(a.x, a.y);
    await alice.page.waitForTimeout(150);
    await alice.page.mouse.down();
    await alice.page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2);
    await alice.page.mouse.move(b.x, b.y);
    await alice.page.mouse.up();
    await alice.page.waitForTimeout(300);
    await settled(alice, bob);
    checks["a sheet is resized"] = sexpr(await stateOf(alice, sheet.kiid)) !== sheetWas && (await same(sheet.kiid, alice, bob));
    await shot(alice, "sheet-resized");
    await undo(alice);
    await key(alice, "Escape");
    await view(alice);
    step("D5 points: a rectangle's corner, an arc's modes, a sheet's size", checks, info);
  }

  if (runs("D6")) {
    const checks = {};
    const info = {};
    const before = await items(alice, "SCH_SHAPE");
    await tool(alice, "polygon");
    for (const c of [[-60, -30], [-50, -30], [-50, -20], [-60, -20]]) await click(alice, ...c);
    await key(alice, "End");
    await tool(alice, "");
    const poly = added(before, await items(alice, "SCH_SHAPE"))[0];
    const n = (await points(alice))?.at.length;
    const s0 = await seq(alice);
    const menu = async (dx, dy) => {
      await click(alice, dx, dy, { button: "right" });
      await alice.page.waitForSelector(".popup-menu", { timeout: 5000 });
      return alice.page.locator(".popup-menu [role=menuitem]").evaluateAll((all) => all.map((b) => b.dataset.label));
    };
    info.menu = await menu(-55, -30);
    await shot(alice, "corner-menu");
    checks["the menu has what the selection allows"] = ["Create Corner", "Move", "Rotate Clockwise", "Copy", "Delete"].every((l) => info.menu.includes(l));
    const m = await alice.page.locator(".popup-menu").boundingBox();
    const c = await pt(alice, -55, -30);
    info.menuAt = [m.x - c.x, m.y - c.y];
    // (A long one goes up as far as it needs to fit)
    checks["it opens at the pointer"] = Math.abs(m.x - c.x) < 12 && m.y < c.y + 12 && m.y + m.height > c.y;
    await alice.page.click('.popup-menu [data-id="addCorner"]');
    await alice.page.waitForTimeout(300);
    await settled(alice, bob);
    info.corners = [n, (await points(alice))?.at.length];
    checks["a corner more"] = (await seq(alice)) === s0 + 1 && info.corners[1] > n && (await same(poly.kiid, alice, bob));
    await drag(alice, [-55, -30], [-55, -35]);
    const at = await pt(alice, -55, -35);
    await alice.page.mouse.move(at.x + 3, at.y);
    await alice.page.mouse.move(at.x, at.y);
    await alice.page.waitForTimeout(200);
    await key(alice, "Delete");
    checks["Delete: a corner less"] = (await points(alice))?.at.length === n && (await items(alice, "SCH_SHAPE")).some((i) => i.kiid === poly.kiid);
    info.empty = await menu(70, 60);
    checks["on nothing: what empty paper has"] = info.empty.join() === "Select All,Paste,Paste Special,View,Copy as Image,Download This Sheet";
    await key(alice, "Escape");
    step("D6 a polygon's corners from the menu, and Delete on one", checks, info);
  }

  if (runs("D7")) {
    const checks = {};
    const info = {};
    const red = png(200, 100, [220, 40, 40]);
    const before = await items(alice, "SCH_BITMAP");
    await tool(alice, "image");
    const chooser = alice.page.waitForEvent("filechooser");
    await click(alice, -30, -45, { quick: true });
    await (await chooser).setFiles({ name: "red.png", mimeType: "image/png", buffer: red });
    await alice.page.waitForFunction(() => window.sharedcopper.project.drawing.state.placing, null, { timeout: 10000 });
    await click(alice, -30, -40);
    let now = added(before, await items(alice, "SCH_BITMAP"));
    checks["from the picker"] = now.length === 1 && (await state(alice)).tool === "image";
    await settled(alice, bob);
    checks["Bob has it"] = now.length === 1 && (await same(now[0].kiid, alice, bob));
    await tool(alice, "");
    const file = [...png(120, 120, [40, 90, 220])];
    const drop = (name, type, bytes, [dx, dy]) =>
      pt(alice, dx, dy).then((c) =>
        ev(
          alice,
          ([name, type, bytes, c]) => {
            const data = new DataTransfer();
            data.items.add(new File([new Uint8Array(bytes)], name, { type }));
            const el = document.querySelector("#sch-canvas canvas") ?? document.getElementById("sch-canvas");
            for (const t of ["dragover", "drop"]) el.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, clientX: c.x, clientY: c.y, dataTransfer: data }));
          },
          [name, type, bytes, c],
        ),
      );
    const two = await items(alice, "SCH_BITMAP");
    const s0 = await seq(alice);
    await drop("blue.png", "image/png", file, [10, -40]);
    await alice.page.waitForFunction((s) => window.sharedcopper.project.session.serverSeq > s, s0, { timeout: 10000 }).catch(() => undefined);
    await idle(alice);
    now = added(two, await items(alice, "SCH_BITMAP"));
    checks["dropped: where it was dropped"] = now.length === 1 && Math.abs(now[0].x - (AT.x + 10 * MM)) < 1e6 && Math.abs(now[0].y - (AT.y - 40 * MM)) < 1e6;
    checks["one group, and the Select tool"] = (await seq(alice)) === s0 + 1 && (await state(alice)).tool === "";
    checks["it is selected, with its points"] = ((await points(alice))?.at.length ?? 0) >= 4;
    info.dropped = now;
    await drop("notes.txt", "text/plain", [104, 105], [20, -40]);
    await alice.page.waitForTimeout(300);
    checks["a text file is refused"] = (await status(alice)).includes("Drop a PNG, JPEG, or BMP image");
    await drop("broken.png", "image/png", [1, 2, 3, 4], [20, -40]);
    await alice.page.waitForTimeout(600);
    info.broken = await status(alice);
    checks["a broken image says so"] = info.broken.includes("broken.png") && (await state(alice)).tool === "";
    // Pasted: it follows the pointer until a click
    const three = await items(alice, "SCH_BITMAP");
    const c = await pt(alice, 40, -40);
    await alice.page.mouse.move(c.x, c.y);
    await ev(alice, (bytes) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(bytes)], "image.png", { type: "image/png" }));
      document.body.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
    }, file);
    await alice.page.waitForFunction(() => window.sharedcopper.project.drawing.state.placing, null, { timeout: 10000 });
    await click(alice, 45, -40);
    now = added(three, await items(alice, "SCH_BITMAP"));
    checks["pasted, then placed by a click"] = now.length === 1 && (await state(alice)).tool === "";
    await settled(alice, bob);
    await shot(bob, "images");
    step("D7 images from the picker, dropped, and pasted", checks, info);
  }

  if (runs("D8")) {
    const checks = {};
    const theirs = await rectangle(bob, 60, -30, 70, -25);
    await settled(alice, bob);
    await tool(alice, "rectangle");
    await click(alice, 60, -15);
    await select(bob, [theirs.kiid]);
    const was = sexpr(await stateOf(alice, theirs.kiid));
    await ev(bob, () => window.sharedcopper.project.tools.rotate(false));
    await settled(alice, bob);
    checks["Bob's edit arrives"] = sexpr(await stateOf(alice, theirs.kiid)) !== was;
    checks["the shape is still being drawn"] = (await state(alice)).drawing === true;
    const before = await items(alice, "SCH_SHAPE");
    await click(alice, 75, -5);
    const mine = added(before, await items(alice, "SCH_SHAPE"));
    await settled(alice, bob);
    checks["and it is finished"] = mine.length === 1 && Math.abs(mine[0].bbox[2] - 15 * MM) < 1e6 && (await same(mine[0].kiid, alice, bob));
    await tool(alice, "");
    step("D8 someone else's edit while a shape is being drawn", checks, { mine });
  }

  if (runs("D9")) {
    const checks = {};
    await tool(alice, "circle");
    await click(alice, 60, 40);
    const sheets = await ev(alice, () => window.sharedcopper.project.sheets().map((s) => s.path));
    await ev(alice, (path) => window.sharedcopper.project.showSheet(path), sheets[1]);
    await view(alice);
    const s = await state(alice);
    checks["the tool goes on, with nothing begun"] = s.tool === "circle";
    const before = await items(alice, "SCH_SHAPE");
    await click(alice, 20, 40);
    await click(alice, 25, 40);
    const now = added(before, await items(alice, "SCH_SHAPE"));
    checks["a circle on the other sheet"] = now.length === 1 && now[0].parent !== "complex_hierarchy.kicad_sch";
    await tool(alice, "");
    await ev(alice, (path) => window.sharedcopper.project.showSheet(path), sheets[0]);
    await view(alice);
    await settled(alice, bob);
    step("D9 the tool goes on, on another sheet", checks, { s, now });
  }

  if (runs("D10")) {
    const checks = {};
    const r = await rectangle(alice, 60, 5, 75, 12);
    await settled(alice, bob);
    const vera = await open("Vera", project, { account: testAccount(join(out, "data"), { login: "vera", name: "Vera", role: "viewer" }) });
    checks["she may only watch"] = await ev(vera, () => window.sharedcopper.project.session.readOnly);
    await select(vera, [r.kiid]);
    checks["it is selected, without points"] = (await ev(vera, () => window.sharedcopper.project.tools.selection.length)) === 1 && (await points(vera)) === null;
    checks["no tools"] = await ev(vera, () => document.getElementById("sch-draw").inert);
    await click(vera, 60, 8, { button: "right" });
    await vera.page.waitForSelector(".popup-menu", { timeout: 5000 });
    const menu = await vera.page.locator(".popup-menu [role=menuitem]").evaluateAll((all) => all.map((b) => b.dataset.label ?? b.textContent));
    checks["only what changes nothing"] = menu.join() === "Show History,Select Connection,Copy";
    await vera.page.keyboard.press("Escape");
    const s0 = await seq(alice);
    for (const k of ["Delete", "r", "e"]) await key(vera, k);
    checks["the keys change nothing"] = (await seq(alice)) === s0 && (await vera.page.locator("dialog[open]").count()) === 0;
    await shot(vera, "viewer");
    await vera.ctx.close();
    step("D10 watching only: no points, only Show History, Select Connection, and Copy", checks, { menu });
  }

  if (runs("D11")) {
    const checks = {};
    const phone = await open("Phone", project, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const tap = async (dx, dy) => {
      const c = await pt(phone, dx, dy);
      await phone.page.touchscreen.tap(c.x, c.y);
      await phone.page.waitForTimeout(400);
      await idle(phone);
    };
    const before = await items(phone, "SCH_SHAPE");
    const flyout = phone.page.locator('#sch-draw [aria-label="Shapes"]');
    await flyout.scrollIntoViewIfNeeded();
    await flyout.tap();
    await phone.page.locator('.popup-menu [data-id="rectangle"]').tap();
    await idle(phone);
    await phone.page.waitForTimeout(400);
    await shot(phone, "phone-tool");
    await tap(-10, -5);
    await tap(5, 5);
    await phone.page.locator('#sch-draw-hint button:has-text("Done")').tap();
    await idle(phone);
    checks["a rectangle by taps"] = added(before, await items(phone, "SCH_SHAPE")).length === 1;
    await phone.page.locator('.pane-tabs [data-pane="sheets"]').tap();
    checks["every sheet is listed"] = await ev(phone, () => ((t) => t.childElementCount === 3 && t.scrollHeight <= t.clientHeight + 1)(document.getElementById("sheet-tree")));
    checks["the page doesn't scroll sideways"] = await ev(phone, () => document.documentElement.scrollWidth <= innerWidth);
    await shot(phone, "phone");
    step("D11 phone width: a rectangle by taps", checks);
    await phone.ctx.close();
  }

  // ---- 9b: the menu's commands
  const FONT = "(effects (font (size 1.27 1.27)) (justify left bottom))";
  const uuid = () => `(uuid "${crypto.randomUUID()}")`;
  /** KiCad's clipboard text put down at (dx, dy); the items it made. */
  const place = async (cls, text, dx, dy) => {
    const before = await items(alice, cls);
    const c = await pt(alice, dx, dy);
    await alice.page.mouse.move(c.x - 4, c.y);
    await alice.page.mouse.move(c.x, c.y);
    await ev(alice, (t) => window.sharedcopper.project.tools.paste(t), text);
    await alice.page.waitForTimeout(150);
    await click(alice, dx, dy);
    await settled(alice, bob);
    return added(before, await items(alice, cls));
  };
  /** Right-click there, and choose: a submenu's id and an entry's, or an entry's alone. */
  const choose = async (dx, dy, ...ids) => {
    await click(alice, dx, dy, { button: "right" });
    await alice.page.waitForSelector(".popup-menu", { timeout: 5000 });
    for (const id of ids) await alice.page.locator(`.popup-menu [data-id="${id}"]`).last().click();
    await idle(alice);
  };
  const boxOf = async (kiid) => (await ev(alice, () => window.sharedcopper.project.items())).find((i) => i.kiid === kiid)?.bbox;
  /** Where the middle of an item is, as (dx, dy). */
  const middle = async (kiid) => {
    const [x, y, w, h] = await boxOf(kiid);
    return [(x + w / 2 - AT.x) / MM, (y + h / 2 - AT.y) / MM];
  };

  if (runs("D12")) {
    const checks = {};
    const info = {};
    await view(alice);
    const three = [await rectangle(alice, -60, 32, -55, 35), await rectangle(alice, -50, 37, -40, 40), await rectangle(alice, -30, 42, -25, 47)].map((r) => r.kiid);
    await select(alice, three);
    const before = await Promise.all(three.map(boxOf));
    const s0 = await seq(alice);
    await click(alice, -45, 37, { button: "right" });
    await alice.page.locator('.popup-menu [data-id="align"]').click();
    await alice.page.waitForTimeout(250);
    await shot(alice, "align-menu");
    await alice.page.locator('.popup-menu [data-id="alignLeft"]').click();
    await idle(alice);
    await settled(alice, bob);
    const after = await Promise.all(three.map(boxOf));
    info.left = { before: before.map((b) => b[0]), after: after.map((b) => b[0]) };
    checks["to the one that was clicked"] = after.every((b) => b[0] === before[1][0]);
    checks["one group, with Bob"] = (await seq(alice)) === s0 + 1 && (await same(three[0], alice, bob));
    await undo(alice);
    checks["undo"] = JSON.stringify(await Promise.all(three.map(boxOf))) === JSON.stringify(before);
    await select(alice, three);
    await alice.page.waitForSelector(".props-align button");
    await alice.page.hover('.props-align [data-action="alignTop"]');
    await alice.page.waitForTimeout(400);
    await shot(alice, "align-panel");
    await alice.page.click('.props-align [data-action="alignTop"]');
    await idle(alice);
    checks["from the panel: to the highest"] = (await Promise.all(three.map(boxOf))).every((b) => b[1] === before[0][1]);
    step("D12 Align from the menu and from the panel", checks, info);
  }

  if (runs("D13")) {
    const checks = {};
    const info = {};
    await view(alice);
    const [made] = await place("SCH_LABEL", `(label "ADC7" (at 50.8 50.8 0) ${FONT} ${uuid()})`, -70, 20);
    const s0 = await seq(alice);
    await choose(...(await middle(made.kiid)), "changeTo", "toGlobalLabel");
    await settled(alice, bob);
    const [global] = (await items(alice, "SCH_GLOBALLABEL")).slice(-1);
    checks["a global label in its place, one group"] = !!global && (await seq(alice)) === s0 + 1 && !(await items(alice, "SCH_LABEL")).some((i) => i.kiid === made.kiid);
    checks["Bob has it, with its text"] = await same(global.kiid, alice, bob) && (await says(bob, global.kiid, "ADC7"));
    await shot(alice, "global-label");
    const [text] = await place("SCH_TEXT", `(text "Note" (exclude_from_sim no) (at 50.8 50.8 0) ${FONT} ${uuid()})`, -70, 25);
    await choose(...(await middle(text.kiid)), "justify", "justifyRight");
    await click(alice, ...(await middle(text.kiid)), { button: "right" });
    await alice.page.locator('.popup-menu [data-id="justify"]').click();
    checks["the menu marks how it is justified"] = (await alice.page.locator('.popup-menu [data-id="justifyRight"]').getAttribute("aria-current")) === "true";
    await shot(alice, "justify-menu");
    await key(alice, "Escape");
    await key(alice, "Escape");
    await key(alice, "Escape");
    // Insert: the label drawn last, once more
    const labels = await items(alice, "SCH_LABEL");
    await tool(alice, "label");
    await click(alice, -70, 12, { quick: true });
    await alice.page.waitForSelector("#sch-label-dialog[open]", { timeout: 5000 });
    await alice.page.fill("#sch-label-text", "BIT3");
    await alice.page.keyboard.press("Enter");
    await alice.page.waitForTimeout(200);
    await click(alice, -70, 12);
    await key(alice, "Escape");
    await key(alice, "Escape");
    const drawn = added(labels, await items(alice, "SCH_LABEL"));
    await key(alice, "Insert");
    await key(alice, "Insert");
    await settled(alice, bob);
    const all = added(labels, await items(alice, "SCH_LABEL"));
    info.labels = [drawn.length, all.length];
    checks["Insert: two more, numbered on"] = drawn.length === 1 && all.length === 3 && (await says(bob, all.map((i) => i.kiid).find((k) => !drawn.some((d) => d.kiid === k)), "BIT"));
    const texts = [];
    for (const { kiid } of all) for (const t of ["BIT3", "BIT4", "BIT5"]) if (await says(bob, kiid, t)) texts.push(t);
    checks["BIT3, BIT4, and BIT5"] = texts.sort().join() === "BIT3,BIT4,BIT5";
    info.texts = texts;
    await shot(alice, "repeat");
    step("D13 Change To, Justify, and Insert", checks, info);
  }

  if (runs("D14")) {
    const checks = {};
    const info = {};
    await view(alice);
    const wires = () => items(alice, "SCH_LINE");
    const [w] = await place("SCH_LINE", `(wire (pts (xy 50.8 50.8) (xy 76.2 50.8)) (stroke (width 0) (type default)) ${uuid()})`, -10, 30);
    const [x, y] = await middle(w.kiid);
    const [n, s0] = [(await wires()).length, await seq(alice)];
    await choose(x, y, "break");
    const to = await pt(alice, x, y + 10);
    await alice.page.mouse.move(to.x, to.y, { steps: 4 });
    await alice.page.waitForTimeout(250);
    await shot(alice, "break");
    info.hint = await hint(alice);
    checks["the hint has the next click, and Cancel"] = /Break: Click to place the new corner/.test(info.hint) && /Cancel/.test(info.hint);
    await click(alice, x, y + 10);
    await settled(alice, bob);
    info.broken = [n, (await wires()).length];
    checks["Break: two wires, one group"] = (await wires()).length === n + 1 && (await seq(alice)) === s0 + 1;
    await select(alice, [w.kiid]);
    await alice.page.mouse.move(to.x + 60, to.y + 60);
    await key(alice, "Control+4");
    checks["Ctrl+4: both"] = (await ev(alice, () => window.sharedcopper.project.tools.selection.length)) === 2;
    await undo(alice);
    checks["undo: one wire"] = (await wires()).length === n;
    await choose(x, y, "slice");
    await alice.page.mouse.move(to.x, to.y, { steps: 4 });
    await key(alice, "Escape");
    checks["Esc: not sliced"] = (await wires()).length === n && (await seq(alice)) === s0 + 2;
    step("D14 Break, Slice, and the whole connection", checks, info);
  }

  if (runs("D15")) {
    const checks = {};
    const info = {};
    await view(alice);
    const cell = (t) => `(table_cell "${t}" (exclude_from_sim no) (at 0 0 0) (size 10.16 5.08) (margins 0.9525 0.9525 0.9525 0.9525) (span 1 1) (fill (type none)) (effects (font (size 1.27 1.27)) (justify left top)) ${uuid()})`;
    const [t] = await place(
      "SCH_TABLE",
      `(table (column_count 2) (border (external yes) (header yes) (stroke (width 0) (type solid))) (separators (rows yes) (cols yes) (stroke (width 0) (type solid))) (column_widths 10.16 10.16) (row_heights 5.08 5.08) (cells ${["Pin", "Net", "1", "GND"].map(cell).join(" ")}) ${uuid()})`,
      20,
      35,
    );
    const inCell = async () => {
      const [x0, y0] = await boxOf(t.kiid);
      return [(x0 - AT.x) / MM + 5, (y0 - AT.y) / MM + 7.5];
    };
    const h0 = (await boxOf(t.kiid))[3];
    const s0 = await seq(alice);
    await click(alice, ...(await inCell()), { button: "right" });
    await alice.page.locator('.popup-menu [data-id="table"]').click();
    await alice.page.waitForTimeout(250);
    await shot(alice, "table-menu");
    await alice.page.locator('.popup-menu [data-id="addRowBelow"]').click();
    await idle(alice);
    await settled(alice, bob);
    info.height = [h0, (await boxOf(t.kiid))[3]];
    checks["a row more, one group"] = info.height[1] > h0 && (await seq(alice)) === s0 + 1 && (await same(t.kiid, alice, bob));
    const saving = alice.page.waitForEvent("download");
    await choose(...(await inCell()), "table", "exportTableCsv");
    const file = await saving;
    info.csv = await readFile(await file.path(), "utf8");
    checks["its CSV file"] = file.suggestedFilename() === "table.csv" && /Pin.*Net/.test(info.csv) && info.csv.trim().split(/\r?\n/).length === 3;
    step("D15 a table's rows from the menu, and its CSV file", checks, info);
  }

  if (runs("D16")) {
    const checks = {};
    const info = {};
    await alice.ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
    const symbols = () => items(alice, "SCH_SYMBOL");
    const before = await symbols();
    const source = before.find((i) => !i.power);
    await view(alice);
    await select(alice, [source.kiid]);
    const c = await pt(alice, 50, 35);
    await alice.page.mouse.move(c.x, c.y);
    await key(alice, "Control+c");
    await alice.page.keyboard.press("Control+Shift+v");
    await alice.page.waitForSelector(".popup-menu", { timeout: 5000 });
    info.asked = await alice.page.locator(".popup-menu [role=menuitem]").evaluateAll((all) => all.map((b) => b.dataset.label));
    await shot(alice, "paste-special");
    await alice.page.click('.popup-menu [data-id="remove"]');
    await alice.page.waitForTimeout(300);
    await click(alice, 50, 35);
    await settled(alice, bob);
    const [copy] = added(before, await symbols());
    checks["it asks about the designators"] = info.asked.length === 3;
    checks["pasted without one"] = !!copy && /\?/.test(JSON.stringify(await ev(alice, (k) => window.sharedcopper.project.item?.(k) ?? null, copy.kiid)) + Buffer.from((await stateOf(alice, copy.kiid)) ?? "", "base64").toString("latin1"));
    await key(alice, "Control+a");
    info.all = await ev(alice, () => window.sharedcopper.project.tools.selection.length);
    await key(alice, "Control+Shift+A");
    checks["Ctrl+A, then nothing"] = info.all > 40 && (await ev(alice, () => window.sharedcopper.project.tools.selection.length)) === 0;
    const [note] = await place("SCH_TEXT", `(text "Rev B only" (exclude_from_sim no) (at 50.8 50.8 0) ${FONT} ${uuid()})`, 45, 45);
    await select(alice, [note.kiid]);
    await key(alice, "Control+Shift+C");
    await alice.page.waitForTimeout(200);
    info.text = await ev(alice, () => navigator.clipboard.readText());
    checks["Ctrl+Shift+C: its text"] = info.text === "Rev B only";
    step("D16 Paste Special, Select All, and Copy as Text", checks, info);
  }

  const toolsOf = (p) => ev(p, () => ({ selection: [...window.sharedcopper.project.tools.selection], holding: window.sharedcopper.project.tools.holding, lasso: window.sharedcopper.project.tools.lasso }));
  /** A bus down the sheet from (dx, dy) with its label on it: the bus. */
  const bus = async (label, dx, dy) =>
    (await place("SCH_LINE", `(bus (pts (xy 50.8 50.8) (xy 50.8 76.2)) (stroke (width 0) (type default)) ${uuid()})\n(label "${label}" (at 50.8 50.8 90) ${FONT} ${uuid()})`, dx, dy))[0];

  if (runs("D17")) {
    const checks = {};
    const info = {};
    await view(alice);
    const areas = () => items(alice, "SCH_RULE_AREA");
    const [before, s0] = [await areas(), await seq(alice)];
    await tool(alice, "ruleArea");
    info.hints = [await hint(alice)];
    await click(alice, -20, 40);
    await click(alice, -5, 40);
    info.hints.push(await hint(alice));
    await click(alice, -5, 50);
    await shot(alice, "rule-area");
    await alice.page.click('#sch-draw-hint button:has-text("Finish")');
    await idle(alice);
    await settled(alice, bob);
    const [one] = added(before, await areas());
    checks["one rule area, one group"] = !!one && (await seq(alice)) === s0 + 1 && (await same(one.kiid, alice, bob));
    checks["the tool goes on"] = (await state(alice)).tool === "ruleArea" && /first corner/.test(info.hints[0]) && /Finish/.test(info.hints[1]);
    await tool(alice, "");
    checks["in the file"] = rootOf(await download(project)).includes("(rule_area");
    step("D17 a rule area from the toolbar", checks, info);
  }

  if (runs("D18")) {
    const checks = {};
    const info = {};
    await view(alice);
    const b = await bus("DATA[0..2]", -60, 15);
    const [x, y] = await middle(b.kiid);
    const labels = await items(alice, "SCH_LABEL");
    const s0 = await seq(alice);
    await select(alice, [b.kiid]);
    await click(alice, x, y, { button: "right" });
    await alice.page.waitForSelector(".popup-menu", { timeout: 5000 });
    await alice.page.locator('.popup-menu [data-id="unfold"]').click();
    await alice.page.waitForTimeout(250);
    info.members = await alice.page.locator(".popup-menu").last().locator("[role=menuitem]").evaluateAll((all) => all.map((e) => e.dataset.label));
    await shot(alice, "unfold-menu");
    await alice.page.locator(".popup-menu").last().locator('[data-label="DATA1"]').click();
    await alice.page.waitForTimeout(300);
    const to = await pt(alice, x + 8, y + 3);
    await alice.page.mouse.move(to.x, to.y, { steps: 4 });
    await alice.page.waitForTimeout(200);
    info.hint = await hint(alice);
    checks["only Cancel until the label is placed"] = /wire\s+Cancel$/.test(info.hint.trim());
    checks["the hint says what the click does"] = /Unfold Bus: Click to place the label/.test(info.hint) && (await state(alice)).unfolding === true;
    await shot(alice, "unfold");
    await click(alice, x + 8, y + 3, { quick: true });
    await alice.page.waitForTimeout(200);
    await click(alice, x + 16, y + 3, { quick: true });
    await alice.page.waitForTimeout(200);
    await alice.page.keyboard.press("End");
    await alice.page.waitForTimeout(200);
    await settled(alice, bob);
    const made = added(labels, await items(alice, "SCH_LABEL"));
    checks["the members are in the menu"] = info.members.filter((m) => /^DATA/.test(m)).join() === "DATA0,DATA1,DATA2";
    checks["the member's label, one group, with Bob"] = made.length === 1 && (await says(bob, made[0].kiid, "DATA1")) && (await seq(alice)) === s0 + 1;
    checks["back to Select"] = (await state(alice)).tool === "";
    await shot(alice, "unfolded");
    step("D18 Unfold Bus from its menu", checks, info);
  }

  if (runs("D19")) {
    const checks = {};
    const info = {};
    await view(alice, { x: AT.x, y: AT.y + 60 * MM });
    const at = (dx, dy) => [dx, dy + 60];
    const three = [await rectangle(alice, ...at(-60, 0), ...at(-55, 5)), await rectangle(alice, ...at(-50, 0), ...at(-45, 5)), await rectangle(alice, ...at(-60, 10), ...at(-55, 15))].map((r) => r.kiid);
    await key(alice, "Escape");
    await alice.page.click('#sch-draw [data-tool="lasso"]');
    await idle(alice);
    // Around the first and the third, past the second
    const path = [at(-62, -2), at(-53, -2), at(-53, 7), at(-52, 17), at(-62, 17), at(-62, 0)];
    const [first, ...rest] = await Promise.all(path.map((p) => pt(alice, ...p)));
    await alice.page.mouse.move(first.x, first.y);
    await alice.page.mouse.down();
    await alice.page.mouse.move(first.x + 8, first.y, { steps: 2 });
    await alice.page.waitForTimeout(150);
    for (const p of rest) await alice.page.mouse.move(p.x, p.y, { steps: 8 });
    await alice.page.waitForTimeout(200);
    await shot(alice, "lasso");
    await alice.page.mouse.up();
    await alice.page.waitForTimeout(400);
    info.lasso = await toolsOf(alice);
    checks["the hint has both ways to turn"] = /clockwise.*counterclockwise.*\s+Done$/s.test((await hint(alice)).trim());
    checks["what the lasso goes around"] = info.lasso.selection.join() === [three[0], three[2]].sort().join();
    checks["the tool is pressed, and Select isn't"] =
      (await alice.page.locator('#sch-draw [data-tool="lasso"]').getAttribute("aria-pressed")) === "true" && (await alice.page.locator('#sch-draw [data-tool=""]').getAttribute("aria-pressed")) === "false";
    await tool(alice, "wire");
    await key(alice, "Escape");
    checks["still the lasso after another tool"] = (await toolsOf(alice)).lasso && (await alice.page.locator('#sch-draw [data-tool="lasso"]').getAttribute("aria-pressed")) === "true";
    await alice.page.click('#sch-draw-hint button:has-text("Done")');
    checks["Done: a box again, no hint"] = !(await toolsOf(alice)).lasso && (await alice.page.locator("#sch-draw-hint").isHidden());
    await alice.page.click('#sch-draw [data-tool="lasso"]');
    for (let i = 0; i < 3 && (await toolsOf(alice)).lasso; i++) await key(alice, "Escape");
    checks["Esc: the selection, then the lasso"] = !(await toolsOf(alice)).lasso && !(await toolsOf(alice)).selection.length;
    await alice.page.click('#sch-draw [data-tool="lasso"]');
    await tool(alice, "");
    checks["Select: a box again"] = !(await toolsOf(alice)).lasso;
    step("D19 the lasso selects what it goes around", checks, info);
  }

  if (runs("D20")) {
    const checks = {};
    const info = {};
    const [root, child] = await ev(alice, () => window.sharedcopper.project.pane.sheets.map((s) => ({ path: s.path, name: s.name })));
    const show = (path) => ev(alice, (p) => window.sharedcopper.project.pane.showSheet(p), path);
    await show(child.path);
    await view(alice);
    await place("SCH_HIERLABEL", ["CLK", "RST"].map((s, i) => `(hierarchical_label "${s}" (shape input) (at 50.8 ${50.8 + i * 5.08} 0) (effects (font (size 1.27 1.27)) (justify left)) ${uuid()})`).join("\n"), 0, 0);
    await show(root.path);
    const all = await items(alice, "SCH_SHEET");
    let sheet = null;
    for (const s of all) if (await says(alice, s.kiid, child.name)) sheet = s.kiid;
    const [bx, by, bw, bh] = await boxOf(sheet);
    await view(alice, { x: bx + bw / 2, y: by + bh / 2 });
    const at = (fx, fy) => [(bx + bw * fx - AT.x) / MM, (by + bh * fy - AT.y) / MM];
    const s0 = await seq(alice);
    await select(alice, [sheet]);
    await choose(...at(0.5, 0.5), "placeSheetPin");
    await alice.page.waitForTimeout(300);
    const near = await pt(alice, ...at(0.02, 0.4));
    await alice.page.mouse.move(near.x, near.y, { steps: 4 });
    await alice.page.waitForTimeout(200);
    info.hint = await hint(alice);
    await shot(alice, "sheet-pin");
    await click(alice, ...at(0.02, 0.4), { quick: true });
    for (let n = 0; n < 40; n++) {
      info.after = await state(alice);
      if (info.after.pin === "RST") break;
      await alice.page.waitForTimeout(100);
    }
    checks["the hint names the pin"] = /place CLK/.test(info.hint) && info.after.pin === "RST";
    checks["the next pin follows"] = info.after.tool === "sheetPin" && info.after.placing;
    await click(alice, ...at(0.98, 0.6), { quick: true });
    await alice.page.waitForTimeout(400);
    await settled(alice, bob);
    info.status = await status(alice);
    checks["the last one ends the tool"] = (await state(alice)).tool === "" && /have sheet pins/.test(info.status);
    checks["two pins, two groups, with Bob"] = (await seq(alice)) === s0 + 2 && (await says(bob, sheet, "CLK")) && (await says(bob, sheet, "RST"));
    await shot(alice, "sheet-pins");
    step("D20 the sheet's missing pins, one after another", checks, info);
  }

  if (runs("D21")) {
    const checks = {};
    const info = {};
    await view(alice);
    const settings = (p) => ev(p, () => window.sharedcopper.project.setup.load().then((r) => r.pages["net-settings"]));
    const b = await bus("ADDR[0..3]", -40, 15);
    await choose(...(await middle(b.kiid)), "assignNetClass");
    await alice.page.waitForSelector("#assign-net-class[open]", { timeout: 5000 });
    info.pattern = await alice.page.locator("#assign-net-class input").inputValue();
    await alice.page.waitForTimeout(200);
    await shot(alice, "net-class-none");
    // No class but Default yet: Schematic Setup has them
    await alice.page.click('#assign-net-class button:has-text("Edit Net Classes")');
    await alice.page.waitForSelector("#sch-setup:not([hidden])", { timeout: 5000 });
    await alice.page.click('#sch-setup button:has-text("Add Net Class")');
    const name = alice.page.locator('#sch-setup li[data-netclass^="Untitled"] input').first();
    await name.fill("Fast");
    await alice.page.keyboard.press("Tab");
    await alice.page.click('#sch-setup button:has-text("Apply")');
    await idle(alice);
    await settled(alice, bob);
    info.classes = Object.keys((await settings(alice)).classes ?? {});
    const s0 = await seq(alice);
    await choose(...(await middle(b.kiid)), "assignNetClass");
    await alice.page.waitForSelector("#assign-net-class[open]", { timeout: 5000 });
    await alice.page.waitForTimeout(200);
    await alice.page.click("#assign-net-class .props-menu-btn");
    await alice.page.waitForTimeout(200);
    await shot(alice, "net-class");
    await alice.page.click('#assign-net-class .popup-menu [data-id="Fast"]');
    await alice.page.click('#assign-net-class button[type="submit"]');
    await alice.page.waitForSelector("#assign-net-class", { state: "hidden", timeout: 5000 });
    await settled(alice, bob);
    info.patterns = (await settings(bob)).netclass_patterns;
    info.status = await status(alice);
    checks["the bus's pattern"] = /ADDR\*$/.test(info.pattern);
    checks["Bob has the assignment, one group"] = info.patterns.some((p) => p.pattern === info.pattern && p.netclass === "Fast") && (await seq(alice)) === s0 + 1;
    await undo(alice);
    checks["undo"] = !((await settings(alice)).netclass_patterns ?? []).some((p) => p.netclass === "Fast");
    await alice.page.click('#sch-setup [aria-label="Close"], #sch-setup button:has-text("Close")').catch(() => undefined);
    step("D21 Assign Net Class on a bus", checks, info);
  }

  if (runs("D22")) {
    const checks = {};
    const info = {};
    await view(alice);
    await alice.ctx.route("https://example.com/**", (r) => r.fulfill({ body: "opened", contentType: "text/plain" }));
    const opened = async (act) => {
      const page = alice.ctx.waitForEvent("page", { timeout: 5000 });
      await act();
      const p = await page;
      await p.waitForLoadState().catch(() => undefined);
      const url = p.url();
      const opener = await p.evaluate(() => window.opener === null).catch(() => null);
      await p.close();
      return { url, opener };
    };
    const [t] = await place("SCH_TEXT", `(text "Notes: https://example.com/notes." (exclude_from_sim no) (at 50.8 50.8 0) ${FONT} ${uuid()})`, -10, 45);
    await click(alice, ...(await middle(t.kiid)), { button: "right" });
    await alice.page.waitForTimeout(250);
    await shot(alice, "link-menu");
    await key(alice, "Escape");
    info.link = await opened(async () => choose(...(await middle(t.kiid)), "link:0"));
    checks["Open Link: a new tab of its own"] = info.link.url === "https://example.com/notes" && info.link.opener === true;
    const symbol = (await items(alice, "SCH_SYMBOL")).find((i) => !i.power).kiid;
    await ev(alice, (k) => window.sharedcopper.project.tools.select([k]), symbol);
    await alice.page.waitForSelector("#sch-props .props-field");
    // U, V, F: the symbol's fields, ready to type
    const focused = () => ev(alice, () => document.activeElement?.closest(".props-field")?.querySelector("label")?.textContent ?? "");
    info.fields = [];
    for (const k of ["u", "v", "f"]) {
      await key(alice, k);
      await alice.page.waitForTimeout(150);
      info.fields.push(await focused());
      await alice.page.keyboard.press("Escape");
      await ev(alice, () => document.activeElement?.blur());
    }
    checks["U, V, and F"] = info.fields.join() === "Reference,Value,Footprint";
    const s0 = await seq(alice);
    await ev(alice, (k) => window.sharedcopper.project.setField(k, { name: "Datasheet", text: "https://example.com/part.pdf" }), symbol);
    await settled(alice, bob);
    info.sheet = await opened(() => alice.page.keyboard.press("d"));
    checks["D: the datasheet"] = info.sheet.url === "https://example.com/part.pdf";
    await shot(alice, "datasheet");
    checks["nothing else changed"] = (await seq(alice)) === s0 + 1;
    // Hidden fields: drawn on this browser only, and still after a reload
    await tool(alice, "");
    await key(alice, "Escape");
    const [sx, sy, sw, sh] = await boxOf(symbol);
    await view(alice, { x: sx + sw / 2, y: sy + sh / 2 });
    const picture = async () => (await alice.page.locator("#sch-canvas").screenshot()).toString("base64");
    const plain = await picture();
    await alice.page.click('#sch-draw [data-action="view"]');
    await alice.page.waitForTimeout(200);
    await shot(alice, "view-menu");
    await alice.page.click('.popup-menu [data-id="hiddenFields"]');
    await alice.page.waitForTimeout(500);
    checks["the button shows it"] = (await alice.page.locator('#sch-draw [data-action="view"]').getAttribute("aria-pressed")) === "true";
    checks["hidden fields are drawn"] = (await picture()) !== plain;
    await shot(alice, "hidden-fields");
    await alice.page.click('#sch-draw [data-action="view"]');
    checks["and marked"] = (await alice.page.locator('.popup-menu [data-id="hiddenFields"]').getAttribute("aria-current")) === "true";
    await alice.page.click('.popup-menu [data-id="hiddenFields"]');
    await alice.page.waitForTimeout(500);
    checks["and gone again"] = (await picture()) === plain;
    step("D22 links, the datasheet, the field keys, and hidden fields", checks, info);
  }

  if (runs("D23")) {
    const checks = {};
    const info = {};
    const picture = async () => (await alice.page.locator("#sch-canvas").screenshot()).toString("base64");
    const choice = async (id) => {
      await alice.page.click('#sch-draw [data-action="view"]');
      await alice.page.click(`.popup-menu [data-id="${id}"]`);
      await alice.page.waitForTimeout(400);
    };
    const pressed = () => alice.page.locator('#sch-draw [data-action="view"]').getAttribute("aria-pressed");
    /** How many pixels of two pictures differ. */
    const differing = (a, b) =>
      ev(alice, async (pictures) => {
        const [p, q] = await Promise.all(
          pictures.map(async (data) => {
            const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
            const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d");
            ctx.drawImage(bmp, 0, 0);
            return new Uint32Array(ctx.getImageData(0, 0, bmp.width, bmp.height).data.buffer);
          }),
        );
        return p.reduce((n, v, i) => n + (v !== q[i]), 0);
      }, [a, b]);
    // Where two see-through markers overlap, either may be drawn first: a few pixels
    const FEW = 12;
    /** The picture without @a id, or with it, and as it was afterward. */
    const toggles = async (name, id) => {
      await alice.page.mouse.move(5, 5);
      const before = await picture();
      await choice(id);
      const other = await picture();
      const on = await pressed();
      await choice(id);
      const [off, after] = [await pressed(), await picture()];
      const [drawn, back] = [await differing(before, other), await differing(before, after)];
      checks[name] = drawn > FEW && on === "true" && off !== "true" && back <= FEW;
      if (!checks[name]) {
        info[name] = { drawn, on, off, back };
        for (const [n, p] of Object.entries({ before, other, after })) await writeFile(join(out, `toggle-${id}-${n}.png`), Buffer.from(p, "base64"));
      }
    };
    await tool(alice, "");
    await key(alice, "Escape");
    await view(alice);
    const [flag] = await place("SCH_DIRECTIVE_LABEL", `(netclass_flag "" (length 2.54) (shape round) (at 50.8 50.8 0) (effects (font (size 1.27 1.27)) (justify left bottom)) ${uuid()} (property "Netclass" "Fast" (at 52.07 48.26 0) (effects (font (size 1.27 1.27)) (justify left))))`, -30, 45);
    await key(alice, "Escape");
    await view(alice);
    checks["placed"] = !!flag;
    await toggles("directive labels", "directiveLabels");
    // The marks on a symbol left out of the simulation
    const symbol = (await items(alice, "SCH_SYMBOL")).find((i) => !i.power).kiid;
    await ev(alice, (k) => window.sharedcopper.project.setProps(k, { "Exclude From Simulation": true }), symbol);
    await settled(alice, bob);
    const [sx, sy, sw, sh] = await boxOf(symbol);
    await view(alice, { x: sx + sw / 2, y: sy + sh / 2 });
    await toggles("marks of the simulation", "simExclusions");
    // ERC's markers: each kind where one of its violations is, and an exclusion only when asked for
    await ev(alice, () => window.sharedcopper.project.ercPanel.run());
    const found = async (which) => {
      const v = await ev(alice, (w) => window.sharedcopper.project.ercPanel.report.violations.filter((x) => x.sheet === window.sharedcopper.project.current().path).find((x) => (w === "excluded" ? x.excluded : !x.excluded && x.severity === w)), which);
      if (v) await view(alice, { x: v.x, y: v.y });
      return v;
    };
    info.kinds = [];
    let last;
    for (const [severity, id] of [["error", "ercErrors"], ["warning", "ercWarnings"]]) {
      const v = await found(severity);
      if (!v) continue;
      last = v;
      info.kinds.push(severity);
      await toggles(`ERC ${severity}s`, id);
    }
    checks["some markers"] = !!last;
    const marked = await picture();
    await ev(alice, (k) => window.sharedcopper.project.ercPanel.exclude(k, true), last.key);
    await settled(alice, bob);
    checks["an exclusion"] = !!(await found("excluded"));
    checks["isn't drawn"] = (await picture()) !== marked;
    await toggles("ERC exclusions", "ercExclusions");
    await choice("ercWarnings");
    await shot(alice, "view-choices");
    // (kept for the next page)
    checks["remembered"] = await ev(alice, () => JSON.parse(localStorage.getItem("sharedcopper.sch.view")).ercWarnings === false);
    await choice("ercWarnings");
    step("D23 View: directive labels, simulation marks, and each kind of ERC marker", checks, info);
  }
} catch (e) {
  failed = e;
  console.error("FAIL", e);
} finally {
  await browser.close();
  server.kill();
}
result.logs = logs.slice(-80);
result.ok = !failed && result.steps.length > 0 && result.steps.every((s) => s.ok);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 1));
console.error(`${result.steps.filter((s) => s.ok).length}/${result.steps.length} ${renderer}`);
if (!result.ok) console.error(logs.filter((l) => /pageerror/.test(l)).slice(-10).join("\n"));
process.exit(result.ok ? 0 : 1);
