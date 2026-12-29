// SPDX-License-Identifier: AGPL-3.0-or-later
// Item 9a end to end: shapes, text boxes, tables, and images on a schematic sheet, and the points to drag of what is selected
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
//   D10 watching only: no points, and only Copy in the menu
//   D11 phone width (390 px): a rectangle by taps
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
    checks["it opens at the pointer"] = Math.hypot(m.x - c.x, m.y - c.y) < 12;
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
    checks["on nothing: Paste"] = info.empty.length === 1 && info.empty[0] === "Paste";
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
    checks["a text file is refused"] = (await status(alice)).includes("Only images");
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
    const menu = await vera.page.locator(".popup-menu [role=menuitem]").evaluateAll((all) => all.map((b) => b.dataset.label ?? b.textContent));
    checks["only Copy"] = menu.length === 1 && menu[0].startsWith("Copy");
    await vera.page.keyboard.press("Escape");
    const s0 = await seq(alice);
    for (const k of ["Delete", "r", "e"]) await key(vera, k);
    checks["the keys change nothing"] = (await seq(alice)) === s0 && (await vera.page.locator("dialog[open]").count()) === 0;
    await shot(vera, "viewer");
    await vera.ctx.close();
    step("D10 watching only: no points, only Copy", checks, { menu });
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
    checks["every sheet is listed"] = await ev(phone, () => ((t) => t.childElementCount === 3 && t.scrollHeight <= t.clientHeight + 1)(document.getElementById("sheet-tree")));
    checks["the page doesn't scroll sideways"] = await ev(phone, () => document.documentElement.scrollWidth <= innerWidth);
    await shot(phone, "phone");
    step("D11 phone width: a rectangle by taps", checks);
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
