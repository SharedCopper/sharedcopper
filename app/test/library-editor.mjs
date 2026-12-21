// SPDX-License-Identifier: AGPL-3.0-or-later
// M12 b end to end: a symbol library as a live document (app/src/library/, server/src/library-docs.ts) with the
// document server (data dir) and headless Chromium pages: Alice and Bob in one library, Vera who may only view. The
// project is KiCad's complex_hierarchy demo with a library of the test's added (Parts: a symbol with two units, one
// derived from it, and one with two body styles).
//   T1  Open in Manage Symbol Libraries opens the library in a new tab: its symbols, one drawn; units and body styles
//   T2  Bob opens it too: each sees where the other is
//   T3  new (with a name taken refused), duplicate, rename: both have the same document
//   T4  undo and redo are one's own
//   T5  a symbol with others derived from it deleted with them, after asking, and back with one undo
//   T6  the edits reach the project's file on their own as one import, in KiCad 10's format, and a download at once;
//       the schematic keeps its symbols
//   T7  a new version of the library's file comes into the open document as one change
//   T8  git: the edits as a commit by their author; a pushed library arrives in the open editors
//   T9  the server killed between the edit and its write-out: nothing lost, and written once after the start
//   T10 History: the versions, one restored for everyone, and undone
//   P1  Draw Pins: a new pin's properties, then its place; Insert repeats it; everyone has them
//   P2  pins selected with a click and a box, dragged (the others see it on the way), turned, and moved with M
//   P3  Pin Properties, and the panel, on one pin at the same time: both changes stay
//   P4  Push Pin Length, Convert Stacked Pins and back, Delete; undo
//   P5  the pin table: cells, a pin added and one deleted, CSV out and in, someone else's edit meanwhile; one undo
//   P6  Sync Pins: a pin in every unit, or in one; a pin where another unit has one asks first
//   P7  a derived symbol has its parent's pins
//   G1  Draw Rectangles, Draw Lines (a double click ends them), and Draw Polygons with its keys; everyone has them
//   G2  Draw Arcs: its modes, and Esc: first the arc, then the tool
//   G3  text and a text box: the text asked for, then placed; the panel has the rest
//   G4  edit points: a corner dragged, one added from the context menu and taken away with Delete, Esc
//   G5  the clipboard: graphics into another symbol, a symbol as a whole, Cut and Duplicate
//   G6  the anchor moved with the picture staying; a derived symbol's fields, and nothing else of it
//   G7  the grid (N) and the View menu
//   S1  Symbol Properties: a name in use refused; a new name, a field, and someone else's keywords meanwhile all stay
//   S2  units added, named, and taken away; body styles; undo
//   S3  footprint filters, a pin map, and an embedded file, as someone else opens them; one undo
//   S4  a symbol derived from another: a field of its own, another parent, Update Symbol Fields, Flatten Symbol
//   S5  the Symbol Checker
//   U1  Alice's own library opens from Manage Symbol Libraries; her edit is in the symbol chooser of another tab, whose
//       link opens that symbol; KiCad's symbols have the link too
//   U2  nobody else can open it, in the page or through the socket
//   U3  a new version of its file comes into the open document, and History has it; the library removed says so
//   T11 Vera sees it all and can change nothing, in the page or through the socket
//   T12 one of KiCad's own libraries: read-only; a library that isn't there says so
//   T13 phone width (390 px)
//   T14 the library deleted from the project: the open pages say so
//
//   node library-editor.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --fplib <dir> --symlib <dir>
//                           --app <dist> --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
//                           [--only <regex>]   (just these steps, and T1 and T2, while working on one of them)
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { TEST_ORG, signedIn, testAccount, testSession, withTestAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const renderer = opt("renderer", "cairo");
const port = Number(opt("port", "8778"));
const only = opt("only", "") && new RegExp(`^(T1|T2|${opt("only")})$`);
const runs = (id) => !only || only.test(id);
const serverPath = opt("server");
const { zipSync, unzipSync } = createRequire(serverPath)("fflate");
const PROJECT = "complex_hierarchy";
const LIBRARY = "libs/Parts.kicad_sym";
/** A library is written this long after its last edit (server/src/library-docs.ts WRITE_AFTER_MS). */
const WRITE_AFTER_MS = 20_000;

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const dataDir = join(out, "data");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

// ---- The library
const effects = "(effects (font (size 1.27 1.27)))";
const fields = (name, description) =>
  `(property "Reference" "U" (at 0 7.62 0) ${effects}) (property "Value" "${name}" (at 0 -7.62 0) ${effects}) (property "Footprint" "" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
    (property "Datasheet" "" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes))) (property "Description" "${description}" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))`;
const box = (w) => `(rectangle (start -${w} 5.08) (end ${w} -5.08) (stroke (width 0.254) (type default)) (fill (type background)))`;
const pin = (n, y) => `(pin input line (at -10.16 ${y} 0) (length 2.54) (name "P${n}" ${effects}) (number "${n}" ${effects}))`;
const flags = "(exclude_from_sim no) (in_bom yes) (on_board yes)";
const TWO = `(symbol "TwoUnits" ${flags} ${fields("TwoUnits", "two units")}
    (symbol "TwoUnits_1_1" ${box(7.62)} ${pin(1, 0)}) (symbol "TwoUnits_2_1" ${box(5.08)} ${pin(2, 2.54)} ${pin(3, -2.54)}) (embedded_fonts no))`;
const DERIVED = `(symbol "Derived" (extends "TwoUnits") ${fields("Derived", "derived from TwoUnits")} (embedded_fonts no))`;
const STYLES = `(symbol "TwoStyles" ${flags} ${fields("TwoStyles", "two body styles")}
    (symbol "TwoStyles_1_1" ${box(7.62)} ${pin(1, 0)}) (symbol "TwoStyles_1_2" (circle (center 0 0) (radius 7.62) (stroke (width 0.254) (type default)) (fill (type none))) ${pin(1, 0)}) (embedded_fonts no))`;
const plain = (name, description) => `(symbol "${name}" ${flags} ${fields(name, description)} (symbol "${name}_1_1" ${box(2.54)} ${pin(1, 0)}) (embedded_fonts no))`;
const library = (...symbols) => `(kicad_symbol_lib (version 20241209) (generator "kicad_symbol_editor") (generator_version "9.0")\n  ${symbols.join("\n  ")}\n)\n`;
/** A library's text with one more symbol. */
const withSymbol = (text, symbol) => text.replace(/\)\s*$/, `  ${symbol}\n)\n`);
const namesIn = (text) => [...text.matchAll(/^\t\(symbol "([^"]+)"/gm)].map((m) => m[1]).sort();

// ---- The server, which this test also kills and starts again
const serverArgs = withTestAccount([
  serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--fplib", opt("fplib"), "--symlib", opt("symlib"), "--app", opt("app"), "--port", String(port), "--data", dataDir,
]);
const serverLog = [];
let server = null;
async function start() {
  const s = spawn(process.execPath, serverArgs, { stdio: ["ignore", "pipe", "pipe"] });
  let mine = "";
  for (const stream of [s.stdout, s.stderr])
    stream.on("data", (d) => {
      mine += d;
      serverLog.push(String(d));
    });
  await new Promise((resolve, reject) => {
    const late = setTimeout(() => done(new Error(`server did not start: ${mine}`)), 60000);
    const t = setInterval(() => mine.includes("listening on") && done(), 50);
    const exited = (code) => done(new Error(`server exited ${code}: ${mine}`));
    const done = (e) => {
      clearInterval(t);
      clearTimeout(late);
      s.off("exit", exited);
      if (e) reject(e);
      else resolve();
    };
    s.on("exit", exited);
  });
  server = s;
}
const stop = (signal) => new Promise((resolve) => (server.once("exit", resolve), server.kill(signal)));
await start();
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
const pageErrors = [];
let projectId = "", projectUrl = "", libraryUrl = "";

const context = (name, o = {}) => browser.newContext(signedIn({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1, ...o }, name));
function watch(name, page) {
  page.on("pageerror", (e) => pageErrors.push(`${name}: ${e.message}`));
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${name} ${m.type()}: ${m.text()}`));
  return { ctx: page.context(), page, name };
}
/** The library page is up: the symbol drawn, with the renderer asked for. */
async function ready(p) {
  await p.page.waitForFunction(() => window.sharedcopperLibrary, null, { timeout: 180000 });
  const drawn = await p.page.textContent("#renderer-status");
  if (drawn.toLowerCase() !== renderer) throw new Error(`${p.name}: asked for ${renderer}, drawn with ${drawn}`);
  await p.page.evaluate(() => (window.__same = true)); // (gone after a reload)
  return p;
}
async function openLibrary(name, o = {}) {
  const p = watch(name, await (o.ctx ?? (await context(name, o.context))).newPage());
  await p.page.goto(`${base}${o.url ?? libraryUrl}${(o.url ?? libraryUrl).includes("?") ? "&" : "?"}name=${name}&renderer=${renderer}`);
  return ready(p);
}
const ev = (p, fn, arg) => p.page.evaluate(fn, arg);

// ---- The page, as a user has it
const listed = (p) => ev(p, () => [...document.querySelectorAll("#parts [role=option] .lib-part-name")].map((e) => e.textContent));
const has = (p, name, there = true) =>
  p.page.waitForFunction(([n, t]) => [...document.querySelectorAll("#parts [role=option] .lib-part-name")].some((e) => e.textContent === n) === t, [name, there], { timeout: 30000 });
const shown = (p) => ev(p, () => window.sharedcopperLibrary.editor.current?.name ?? null);
const row = (p, name) => p.page.locator("#parts [role=option]", { has: p.page.locator(`.lib-part-name:text-is("${name}")`) });
async function pick(p, name) {
  await row(p, name).click();
  await p.page.waitForFunction((n) => window.sharedcopperLibrary.editor.current?.name === n && document.querySelector(".lib-info-name")?.textContent === n, name, { timeout: 15000 });
  await ev(p, () => window.sharedcopperLibrary.view.drawn());
}
/** The canvas as pixels (no cursor or peers over it): what is drawn differs when these do. */
async function picture(p) {
  await p.page.mouse.move(5, 5);
  await ev(p, () => window.sharedcopperLibrary.view.drawn());
  await sleep(200);
  return (await p.page.locator("#canvas").screenshot()).toString("base64");
}
const action = (p, name) => p.page.click(`#part-info .lib-actions button:text-is("${name}")`);
/** What there is to do with a symbol of a library that's only read. */
const LOOKS = "Symbol Properties…,Symbol Checker,Copy";
const dialog = "#lib-part-dialog";
async function fill(p, label, value) {
  await p.page.locator(`${dialog} label.field`, { hasText: label }).locator("input").fill(value);
}
const submit = (p) => p.page.click(`${dialog} button[type=submit]`);
const closed = (p) => p.page.waitForSelector(dialog, { state: "detached", timeout: 30000 });
const status = (p) => p.page.textContent("#status");
const settled = (p) => ev(p, () => window.sharedcopperLibrary.session.settled(20000));

// ---- Pins
const MM = 1e6;
/** The pins of the symbol @a name in @a p's own copy of the library, by unit and number: positions in mm, y down. */
const pinsOf = async (p, name) => {
  const save = await ev(p, () =>
    window.sharedcopperLibrary.session.exclusive(async () => (await window.sharedcopperLibrary.client.request("sharedcopper.symlibdoc.v1.Save", {})).save),
  );
  const text = Object.values(JSON.parse(save).files).join("\n");
  const from = text.indexOf(`\t(symbol "${name}"\n`);
  const pins = [];
  let unit = 0, pin = null;
  for (const line of from < 0 ? [] : text.slice(from, text.indexOf("\n\t)", from)).split("\n")) {
    let m;
    if ((m = line.match(/^\t\t\(symbol ".*_(\d+)_\d+"/))) unit = Number(m[1]);
    else if ((m = line.match(/^\t\t\t\(pin (\S+) (\S+)/))) pins.push((pin = { unit, type: m[1], shape: m[2] }));
    else if (!pin) continue;
    else if ((m = line.match(/^\t{4}\(at (\S+) (\S+) (\S+)\)/))) Object.assign(pin, { x: Number(m[1]), y: 0 - Number(m[2]), angle: Number(m[3]) });
    else if ((m = line.match(/^\t{4}\(length (\S+)\)/))) pin.length = Number(m[1]);
    else if ((m = line.match(/^\t{4}\((name|number) "(.*)"/))) pin[m[1]] = m[2];
  }
  return pins.sort((a, b) => a.unit - b.unit || a.number.localeCompare(b.number, "en", { numeric: true }));
};
const pinIn = async (p, name, number, unit = 1) => (await pinsOf(p, name)).find((x) => x.number === number && x.unit === unit);
const numbers = async (p, name) => (await pinsOf(p, name)).map((x) => x.number).join();
/** Where a point of the symbol (mm, y down) is on the page. */
async function at(p, x, y) {
  const css = await ev(p, ([wx, wy]) => {
    const box = document.getElementById("canvas").getBoundingClientRect();
    const c = window.sharedcopperLibrary.view.worldToCss(wx, wy);
    return { x: box.left + c.x, y: box.top + c.y, there: c.x > 0 && c.y > 0 && c.x < box.width && c.y < box.height };
  }, [x * MM, y * MM]);
  if (!css.there) throw new Error(`${p.name}: (${x}, ${y}) mm isn't on the canvas`);
  return css;
}
const moveTo = async (p, x, y) => {
  const c = await at(p, x, y);
  await p.page.mouse.move(c.x, c.y, { steps: 5 });
};
const clickAt = async (p, x, y) => {
  await moveTo(p, x, y);
  await p.page.mouse.down();
  await p.page.mouse.up();
};
/** A box around everything the canvas shows. */
async function boxAll(p) {
  const box = await p.page.locator("#canvas").boundingBox();
  await p.page.mouse.move(box.x + 6, box.y + 6);
  await p.page.mouse.down();
  await p.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
  await p.page.mouse.move(box.x + box.width - 6, box.y + box.height - 6, { steps: 5 });
  await p.page.mouse.up();
}
/** A left drag between two points (mm); @a midway runs before the button goes up. */
async function dragBetween(p, [x0, y0], [x1, y1], midway = async () => {}) {
  await moveTo(p, x0, y0);
  await p.page.mouse.down();
  await moveTo(p, (x0 + x1) / 2, (y0 + y1) / 2);
  await moveTo(p, x1, y1);
  await midway();
  await p.page.mouse.up();
}
const selects = (p, n) => until(() => ev(p, (k) => window.sharedcopperLibrary.tools.selection.length === k, n), 10000);
const deselect = (p) => ev(p, () => window.sharedcopperLibrary.tools.cancel());
/** The middle of a pin (its position is its end's). */
const middle = (pin) => [pin.x + (Math.cos((pin.angle * Math.PI) / 180) * pin.length) / 2, pin.y - (Math.sin((pin.angle * Math.PI) / 180) * pin.length) / 2];
async function pickPin(p, name, number, unit = 1) {
  const pin = await pinIn(p, name, number, unit);
  await deselect(p);
  await clickAt(p, ...middle(pin));
  if (!(await selects(p, 1))) throw new Error(`${p.name}: pin ${number} of ${name} wasn't selected`);
  return pin;
}
const PIN = "#pin-properties";
const TABLE = "#pin-table";
const opened = (p, id) => p.page.waitForSelector(`${id}[open]`, { timeout: 15000 });
const shut = (p, id) => p.page.waitForSelector(id, { state: "detached", timeout: 15000 });
/** Pin Properties (or New Pin) filled in and sent. */
async function pinValues(p, values) {
  await opened(p, PIN);
  for (const [label, value] of Object.entries(values)) await p.page.locator(PIN).getByRole("textbox", { name: label, exact: true }).fill(value);
  await p.page.click(`${PIN} button[type=submit]`);
  await shut(p, PIN);
}
const itemAction = (p, name) => p.page.click(`#item-info .props-actions button:text-is("${name}")`);
const drawButton = (name) => `#canvas-draw [aria-label="${name}"]`;
/** The graphics of the symbol @a name in @a p's own copy, as "kind numbers…" (mm, y up as the file has them), sorted. */
const graphicsOf = async (p, name) => {
  const save = await ev(p, () =>
    window.sharedcopperLibrary.session.exclusive(async () => (await window.sharedcopperLibrary.client.request("sharedcopper.symlibdoc.v1.Save", {})).save),
  );
  const text = Object.values(JSON.parse(save).files).join("\n");
  const from = text.indexOf(`\t(symbol "${name}"\n`);
  const body = from < 0 ? "" : text.slice(from, text.indexOf("\n\t)", from));
  return [...body.matchAll(/^\t\t\t\((rectangle|circle|arc|polyline|bezier|text|text_box)\b([^]*?)^\t\t\t\)/gm)]
    .map(([, kind, rest]) => {
      const words = rest.match(/^ "(.*)"/)?.[1];
      const points = [...rest.matchAll(/\((?:start|mid|end|center|radius|xy|at|size) ([-\d. ]+)\)/g)].map((m) => m[1]);
      // (A text's size is its font's)
      return [kind, ...(words === undefined ? [] : [JSON.stringify(words)]), ...(kind === "text" ? points.slice(0, 1) : points)].join(" ");
    })
    .sort();
};
const draws = (p, name, want) => until(async () => (await graphicsOf(p, name)).join("; ") === [...want].sort().join("; "), 15000);
const hint = (p) => ev(p, () => (document.getElementById("draw-hint").hidden ? "" : document.querySelector("#draw-hint .draw-hint-text").textContent));
const pointsOf = (p) => ev(p, () => window.sharedcopperLibrary.tools.points ?? null);
const toolOf = (p) => ev(p, () => window.sharedcopperLibrary.tools.tool);
const TEXT = "#symbol-text";
async function giveText(p, text) {
  await opened(p, TEXT);
  await p.page.fill(`${TEXT} textarea`, text);
  await p.page.click(`${TEXT} button[type=submit]`);
  await shut(p, TEXT);
}
const field = (p, name, label) =>
  ev(p, async ([n, l]) => {
    const { client, session } = window.sharedcopperLibrary;
    const { save } = await session.exclusive(() => client.request("sharedcopper.symlibdoc.v1.Save", {}));
    const text = Object.values(JSON.parse(save).files).join("\n");
    const body = text.slice(text.indexOf(`\t(symbol "${n}"\n`));
    return body.match(new RegExp(`\\(property "${l}" "(.*)"\\n\\s*\\(at ([^)]*)\\)`))?.slice(1) ?? null;
  }, [name, label]);
// ---- Symbol Properties
const SYMBOL = "#symbol-properties";
const rowOf = (p, name) => ev(p, (n) => window.sharedcopperLibrary.editor.rows.find((r) => r.name === n) ?? null, name);
/** A new symbol, made without the dialog, and shown. */
async function makeSymbol(p, name) {
  const error = await ev(p, (n) => window.sharedcopperLibrary.editor.edit({ op: "new", name: n, reference: "U" }), name);
  if (error) throw new Error(`${p.name}: ${name}: ${error}`);
  await p.page.waitForFunction((n) => window.sharedcopperLibrary.editor.current?.name === n, name, { timeout: 15000 });
}
const props = (p) => p.page.locator(SYMBOL);
async function openProps(p, page) {
  await action(p, "Symbol Properties…");
  await opened(p, SYMBOL);
  if (page) await propsPage(p, page);
}
const propsPage = (p, page) => props(p).getByRole("radiogroup", { name: "Pages" }).getByRole("radio", { name: page, exact: true }).click();
const textbox = (p, name) => props(p).getByRole("textbox", { name, exact: true });
async function okProps(p) {
  await p.page.click(`${SYMBOL} button[type=submit]`);
  await shut(p, SYMBOL);
}
/** What Symbol Properties reads of a symbol. */
const readProps = (p, name) =>
  ev(p, async (n) => {
    const { editor, client, session } = window.sharedcopperLibrary;
    const { kiid } = editor.rows.find((r) => r.name === n);
    return session.exclusive(() => client.request("sharedcopper.symlibdoc.v1.Properties", { op: "get", kiid }));
  }, name);
/** The units and body styles to choose from above the canvas. */
const choices = (p) => ev(p, () => [...document.querySelectorAll("#canvas-bar [role=radiogroup]")].map((g) => `${g.ariaLabel}: ${[...g.children].map((b) => b.textContent).join(", ")}`).join("; "));
const toolButton = (name) => `#canvas-tools button:text-is("${name}")`;
const toolsShown = (p) => ev(p, () => [...document.querySelectorAll("#canvas-tools > *")].filter((e) => e.offsetParent).map((e) => e.textContent));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const api = async (path) => (await fetch(`${base}/api/projects/${projectId}${path}`)).json();
const fileOf = async (path = LIBRARY) => (await fetch(`${base}/api/projects/${projectId}/files/${path}`)).text();
const importLog = () => api("/imports");
const written = async () => (await importLog()).filter((i) => i.source === "Library edits");
/** Wait until @a fn gives something true, which is returned; false after @a ms. */
async function until(fn, ms = 30000) {
  for (const t = Date.now(); Date.now() - t < ms; await sleep(200)) {
    const v = await fn().catch(() => false);
    if (v) return v;
  }
  return false;
}
/** Every page's document is the same, and what a page that opens it now would get from the server. */
async function converge(pages) {
  for (const t = Date.now(); Date.now() - t < 30000; await sleep(150)) {
    await Promise.all(pages.map(settled));
    const at = await Promise.all(
      pages.map((p) => ev(p, () => window.sharedcopperLibrary.session.exclusive(async () => ({ seq: window.sharedcopperLibrary.session.serverSeq, save: (await window.sharedcopperLibrary.client.request("sharedcopper.symlibdoc.v1.Save", {})).save })))),
    );
    if (at.some((a) => a.seq !== at[0].seq)) continue;
    const { versions } = await api(`/library/history?path=${encodeURIComponent(LIBRARY)}`);
    if (Math.max(0, ...versions.map((v) => v.seq)) === at[0].seq) {
      if (at.every((a) => a.save === at[0].save)) return true;
      result.diverged = { seq: at[0].seq, saves: at.map((a) => a.save.slice(0, 4000)) };
      return false;
    }
  }
  return false;
}
/** A new version of project files, as "Add files" sends them. */
async function upload(files, remove = [], who = {}) {
  const form = new FormData();
  for (const [path, text] of Object.entries(files)) form.append("files", new Blob([text]), path.split("/").pop());
  form.append("paths", JSON.stringify(Object.keys(files)));
  if (remove.length) form.append("remove", JSON.stringify(remove));
  form.append("force", "1");
  const res = await fetch(`${base}/api/projects/${projectId}/files`, { method: "POST", body: form, ...who });
  return { status: res.status, body: await res.json().catch(() => null) };
}

/** git, as a user runs it with Alice's token. (Not a blocking call: this process also answers the pages.) */
async function git(cwd, ...argv) {
  const auth = `http.extraHeader=Authorization: Basic ${Buffer.from(`git:${testSession("Alice").token}`).toString("base64")}`;
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(out, "gitconfig"), GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", GIT_CEILING_DIRECTORIES: dirname(out) };
  const p = spawn("git", ["-c", "user.name=Alice", "-c", "user.email=alice@example.com", "-c", auth, ...argv], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  let text = "", err = "";
  p.stdout.on("data", (d) => (text += d));
  p.stderr.on("data", (d) => (err += d));
  const code = await new Promise((resolve, reject) => (p.on("close", resolve), p.on("error", reject)));
  if (code) throw new Error(`git ${argv.join(" ")} failed (${code}): ${err}${text}`);
  return text;
}

try {
  const files = await walk(join(opt("demos"), PROJECT));
  files[LIBRARY] = Buffer.from(library(DERIVED, STYLES, TWO));
  files["sym-lib-table"] = Buffer.from(String(files["sym-lib-table"]).replace(/\)\s*$/, `  (lib (name "Parts")(type "KiCad")(uri "\${KIPRJMOD}/${LIBRARY}")(options "")(descr ""))\n)\n`));
  const form = new FormData();
  form.append("zip", new Blob([zipSync(Object.fromEntries(Object.entries(files).map(([p, d]) => [`${PROJECT}/${p}`, new Uint8Array(d)])))]), `${PROJECT}.zip`);
  form.append("by", "Alice");
  form.set("org", TEST_ORG);
  const up = await fetch(`${base}/api/projects`, { method: "POST", body: form });
  const meta = await up.json();
  if (!up.ok) throw new Error(`upload failed: ${JSON.stringify(meta)}`);
  projectId = meta.id;
  projectUrl = meta.url;

  // T1 from the project's dialog
  const aliceCtx = await context("Alice");
  await aliceCtx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  let alice;
  {
    const project = watch("Alice (project)", await aliceCtx.newPage());
    await project.page.goto(`${base}${projectUrl}?name=Alice&renderer=${renderer}`);
    await project.page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session, null, { timeout: 180000 });
    await project.page.click("#doc-menu-btn");
    await project.page.click('[role="menuitem"]:has-text("Manage Symbol Libraries")');
    const link = project.page.locator('#symbol-libraries-dialog a.lib-open[aria-label^="Open Parts "]');
    await link.waitFor({ state: "visible", timeout: 60000 });
    await project.page.locator("#symbol-libraries-dialog").screenshot({ path: join(out, "open-link.png") });
    const [tab] = await Promise.all([aliceCtx.waitForEvent("page"), link.click()]);
    libraryUrl = new URL(tab.url() === "about:blank" ? await link.getAttribute("href") : tab.url(), base).pathname;
    alice = watch("Alice", tab);
    // (The link carries no renderer: the page draws with the test's from its own address)
    await tab.goto(`${base}${libraryUrl}?name=Alice&renderer=${renderer}`);
    await ready(alice);
    await project.page.close();
    const names = await listed(alice);
    const first = await shown(alice);
    await pick(alice, "TwoUnits");
    const unitA = await picture(alice);
    await alice.page.screenshot({ path: join(out, "page.png") });
    await alice.page.locator("#canvas-bar [role=radio]").nth(1).click();
    const unitB = await picture(alice);
    await pick(alice, "TwoStyles");
    const styles = await alice.page.locator("#canvas-bar [role=radio]").count();
    const standard = await picture(alice);
    await alice.page.locator("#canvas-bar [role=radio]").nth(1).click();
    const alternate = await picture(alice);
    await pick(alice, "Derived");
    const derived = await alice.page.textContent("#part-info .lib-facts");
    await alice.page.fill("#part-filter", "body styles");
    const filtered = await listed(alice);
    await alice.page.fill("#part-filter", "");
    step("T1 Open in the dialog opens the library: its symbols, one drawn, each unit and body style as itself", {
      url: libraryUrl.endsWith(`/-/symbols/${LIBRARY}`),
      title: (await alice.page.locator("#library-name").isVisible()) && (await alice.page.textContent("#library-name")) === "Parts",
      names: names.join() === "Derived,TwoStyles,TwoUnits",
      first: first === "Derived",
      units: unitA !== unitB,
      styles: styles === 2 && standard !== alternate && standard !== unitA,
      derived: /Derived from\s*TwoUnits/.test(derived) && /Units\s*2/.test(derived),
      filtered: filtered.join() === "TwoStyles",
      address: new URL(alice.page.url()).searchParams.get("symbol") === "Derived",
      nothingWritten: (await written()).length === 0,
    }, { libraryUrl, names, first, styles, derived, filtered });
  }

  // T2 together
  const bob = await openLibrary("Bob", { url: `${libraryUrl}?symbol=TwoStyles` });
  {
    const opened = await shown(bob);
    const here = (p, name, who) =>
      p.page.waitForFunction(([n, w]) => [...document.querySelectorAll("#parts [role=option]")].some((r) => r.querySelector(".lib-part-name").textContent === n && r.querySelector(`.lib-part-peers [aria-label="${w} is here"]`)), [name, who], { timeout: 15000 }).then(() => true, () => false);
    const seen = await here(alice, "TwoStyles", "Bob");
    await pick(alice, "TwoUnits");
    const moved = await here(bob, "TwoUnits", "Alice");
    const people = await ev(bob, () => [...document.querySelectorAll("#peers-avatars [aria-label]")].map((e) => e.getAttribute("aria-label")));
    step("T2 Bob opens it at a symbol: each sees which symbol the other has open", {
      opened: opened === "TwoStyles",
      seen,
      moved,
      people: people.join() === "Bob (you),Alice",
      converged: await converge([alice, bob]),
    }, { opened, people });
  }

  // T3 whole symbols
  if (runs("T3")) {
    await alice.page.click("#part-new");
    await fill(alice, "Name", "TwoUnits");
    await submit(alice);
    await alice.page.waitForFunction((d) => document.querySelector(`${d} .dlg-error`)?.textContent, dialog, { timeout: 15000 });
    const taken = await alice.page.textContent(`${dialog} .dlg-error`);
    await alice.page.locator(dialog).screenshot({ path: join(out, "new.png") });
    await fill(alice, "Name", "Sensor/A");
    await fill(alice, "Reference designator", "IC");
    await submit(alice);
    await closed(alice);
    await has(bob, "Sensor/A");
    const added = await shown(alice);
    await pick(bob, "TwoStyles");
    await action(bob, "Duplicate");
    await has(alice, "TwoStyles_1");
    const copied = await until(async () => (await shown(bob)) === "TwoStyles_1");
    await pick(alice, "TwoUnits");
    await action(alice, "Rename…");
    await fill(alice, "Name", "Dual");
    await submit(alice);
    await closed(alice);
    await has(bob, "Dual");
    await pick(bob, "Derived");
    const follows = await bob.page.textContent("#part-info .lib-facts");
    step("T3 new, duplicate, and rename reach everyone; a name in use is refused", {
      taken: /already has a symbol named TwoUnits/.test(taken),
      added: added === "Sensor/A",
      copied,
      names: (await listed(bob)).join() === "Derived,Dual,Sensor/A,TwoStyles,TwoStyles_1",
      follows: /Derived from\s*Dual/.test(follows),
      converged: await converge([alice, bob]),
    }, { taken, added, names: await listed(bob), follows });
  }

  // T4 undo
  if (runs("T4")) {
    await bob.page.click("#fit");
    await bob.page.keyboard.press("Control+z");
    await has(alice, "TwoStyles_1", false);
    const others = await listed(alice);
    await alice.page.click("#undo");
    await has(bob, "TwoUnits");
    await alice.page.click("#redo");
    await has(bob, "Dual");
    await bob.page.keyboard.press("Control+Shift+z");
    await has(alice, "TwoStyles_1");
    step("T4 undo and redo are one's own", {
      others: others.join() === "Derived,Dual,Sensor/A,TwoStyles",
      names: (await listed(alice)).join() === "Derived,Dual,Sensor/A,TwoStyles,TwoStyles_1",
      converged: await converge([alice, bob]),
    }, { others });
  }

  // T5 a base symbol deleted
  if (runs("T5")) {
    await pick(bob, "Derived");
    await pick(alice, "Dual");
    await action(alice, "Delete…");
    const asks = await alice.page.textContent("#part-info .lib-confirm");
    const safe = await ev(alice, () => document.activeElement?.textContent);
    await alice.page.screenshot({ path: join(out, "delete.png") });
    await action(alice, "Cancel");
    const kept = (await listed(alice)).includes("Dual");
    await action(alice, "Delete…");
    await action(alice, "Delete");
    await has(bob, "Derived", false);
    const gone = !(await listed(bob)).includes("Dual");
    const says = await status(bob);
    const next = await until(async () => (await shown(bob)) !== null && (await shown(bob)) !== "Derived");
    await alice.page.click("#undo");
    await has(bob, "Derived");
    step("T5 a symbol deleted with the one derived from it, after asking; one undo brings both back", {
      asks: /Derived is derived from it and will be deleted too/.test(asks),
      safe: safe === "Cancel",
      kept,
      gone,
      says: /Derived was deleted/.test(says),
      next,
      back: (await listed(bob)).includes("Dual"),
      converged: await converge([alice, bob]),
    }, { asks, safe, says });
  }

  // T6 the project's file
  if (runs("T6")) {
    const sheets = JSON.stringify((await api("/schematic")).files);
    const early = (await written()).length;
    const t0 = Date.now();
    const log = await until(async () => (await written()).length > early && written(), WRITE_AFTER_MS + 25000);
    const waited = Date.now() - t0;
    const text = await fileOf();
    const names = namesIn(text);
    // A download has an edit made a moment ago
    await pick(alice, "Sensor/A");
    await action(alice, "Duplicate");
    await has(bob, "Sensor/A_1");
    await settled(alice);
    const res = await fetch(`${base}/api/projects/${projectId}/download?format=native`);
    const zip = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const inZip = namesIn(Buffer.from(zip[`${PROJECT}/${LIBRARY}`] ?? []).toString("utf8"));
    const last = (await written()).at(-1);
    await writeFile(join(out, "Parts.kicad_sym"), zip[`${PROJECT}/${LIBRARY}`] ?? "");
    step("T6 the edits are written to the project's file as one import, for KiCad 10, and before a download; the schematic is untouched", {
      written: Array.isArray(log) && log.length === early + 1,
      names: names.join() === "Derived,Dual,Sensor/A,TwoStyles,TwoStyles_1",
      version: /\(version 20251024\)/.test(text),
      download: inZip.includes("Sensor/A_1"),
      author: last?.author === "Alice",
      schematic: JSON.stringify((await api("/schematic")).files) === sheets,
      noReload: !(await Promise.all([alice, bob].map((p) => ev(p, () => window.__same !== true)))).some(Boolean),
      sameDocument: await converge([alice, bob]),
    }, { waited, names, inZip, log, last });
  }

  // T7 the file changed from outside, with an edit not written yet
  if (runs("T7")) {
    await pick(bob, "Sensor/A_1");
    await action(bob, "Delete…");
    await action(bob, "Delete");
    await has(alice, "Sensor/A_1", false);
    const n0 = (await importLog()).length;
    const was = await ev(alice, () => window.sharedcopperLibrary.editor.rows.map((r) => [r.name, r.kiid]));
    const sent = await upload({ [LIBRARY]: withSymbol((await fileOf()).replace('"two body styles"', '"two body styles, changed"'), plain("Imported", "from a file")) });
    await Promise.all([has(alice, "Imported"), has(bob, "Imported")]);
    await pick(alice, "TwoStyles");
    const changed = await until(async () => /two body styles, changed/.test(await alice.page.textContent("#part-info")), 10000);
    const now = new Map(await ev(alice, () => window.sharedcopperLibrary.editor.rows.map((r) => [r.name, r.kiid])));
    const log = await importLog();
    step("T7 a new version of the file comes into the open document: Bob's edit was written first, and symbols keep their identity", {
      sent: sent.status === 200,
      changed,
      // (Bob's write-out, then the upload; the uploaded file still has the symbol he deleted, so it's back)
      imports: log.length === n0 + 2 && log.at(-2).source === "Library edits" && log.at(-2).author === "Bob",
      theirs: (await listed(bob)).includes("Sensor/A_1"),
      same: was.every(([name, kiid]) => now.get(name) === kiid),
      converged: await converge([alice, bob]),
    }, { status: sent.status, body: sent.body, log: log.slice(n0) });
  }

  // T8 git
  if (runs("T8")) {
    await writeFile(join(out, "gitconfig"), "[init]\n\tdefaultBranch = master\n");
    await pick(alice, "Imported");
    await action(alice, "Rename…");
    await fill(alice, "Name", "ForGit");
    await submit(alice);
    await closed(alice);
    await settled(alice);
    const clone = join(out, "clone");
    await git(out, "clone", "-q", `${base}${projectUrl}.git`, clone);
    const inClone = namesIn(await readFile(join(clone, LIBRARY), "utf8"));
    const commits = (await git(clone, "log", "--format=%an%x09%s%x09%b%x00", "--", LIBRARY)).split("\0").map((c) => c.trim()).filter(Boolean);
    await writeFile(join(clone, LIBRARY), withSymbol(await readFile(join(clone, LIBRARY), "utf8"), plain("Pushed", "from git")));
    await git(clone, "commit", "-q", "-am", "A symbol from git");
    await git(clone, "push", "-q", "origin", "HEAD");
    const arrived = await Promise.all([has(alice, "Pushed"), has(bob, "Pushed")]).then(() => true, () => false);
    // Nothing came back the other way: the editors' document is what was pushed
    await git(clone, "fetch", "-q");
    const ahead = (await git(clone, "log", "--format=%s", "HEAD..origin/HEAD", "--", LIBRARY)).trim();
    step("T8 git has the edits as a commit by their author, and a push arrives in the open editors", {
      inClone: inClone.includes("ForGit"),
      author: commits.some((c) => c.startsWith("Alice\t") && c.includes(LIBRARY)),
      arrived,
      settled: ahead === "",
      converged: await converge([alice, bob]),
    }, { inClone, commits, ahead });
  }

  // T9 the server dies before the write-out
  if (runs("T9")) {
    const n0 = (await written()).length;
    await pick(bob, "ForGit");
    await action(bob, "Duplicate");
    await has(alice, "ForGit_1");
    await settled(bob);
    await stop("SIGKILL");
    const offline = await alice.page.waitForFunction(() => /Reconnecting/.test(document.getElementById("sync").textContent), null, { timeout: 30000 }).then(() => true, () => false);
    await start();
    const back = await Promise.all([alice, bob].map((p) => p.page.waitForFunction(() => window.sharedcopperLibrary?.session.connected, null, { timeout: 60000 }))).then(() => true, () => false);
    // (Killed before it was written, and written by the new server: once)
    const log = await until(async () => (await written()).length > n0 && written(), WRITE_AFTER_MS + 40000);
    await sleep(1500);
    step("T9 the server killed before the edit was written to the file: nothing lost, and written once after it starts", {
      offline,
      back,
      kept: (await listed(alice)).includes("ForGit_1") && (await listed(bob)).includes("ForGit_1"),
      once: Array.isArray(log) && (await written()).length === n0 + 1,
      file: namesIn(await fileOf()).includes("ForGit_1"),
      converged: await converge([alice, bob]),
    }, { n0, now: (await written()).length });
  }

  // T10 history
  if (runs("T10")) {
    await bob.page.click("#history summary");
    await bob.page.waitForSelector("#history .lib-version", { timeout: 30000 });
    const n = await bob.page.locator("#history .lib-version").count();
    const text = await bob.page.textContent("#history .lib-versions");
    await bob.page.locator("#history").screenshot({ path: join(out, "history.png") });
    const last = bob.page.locator("#history .lib-version").last();
    const oldest = await last.textContent();
    await last.locator('button[aria-label^="Restore the version"]').click();
    const asks = await bob.page.textContent("#history .lib-confirm");
    const before = await listed(alice);
    await bob.page.click('#history .lib-actions button:text-is("Restore")');
    const restored = await until(async () => (await listed(alice)).length !== before.length);
    const old = await listed(alice);
    await bob.page.click("#undo");
    const undone = await until(async () => (await listed(alice)).join() === before.join());
    step("T10 History lists the versions; an old one restored reaches everyone, and one undo takes it back", {
      several: n >= 4,
      authors: /Alice/.test(text) && /Bob/.test(text),
      asks: /for everyone/.test(asks),
      restored: restored === true && !old.includes("ForGit"),
      undone,
      converged: await converge([alice, bob]),
    }, { n, text: text.slice(0, 600), oldest, old, before });
  }

  // P1 new pins
  if (runs("P1")) {
    await alice.page.click("#part-new");
    await fill(alice, "Name", "Pins");
    await submit(alice);
    await closed(alice);
    await has(bob, "Pins");
    await pick(bob, "Pins");
    await until(async () => (await shown(alice)) === "Pins");
    const controls = await until(async () => (await toolsShown(alice)).length === 2 && toolsShown(alice), 10000);
    const bar = await ev(alice, () => [...document.querySelectorAll("#canvas-draw button")].map((b) => b.ariaLabel));
    await alice.page.click(drawButton("Draw Pins"));
    const on = await alice.page.getAttribute(drawButton("Draw Pins"), "aria-pressed");
    await clickAt(alice, -5.08, 0);
    await opened(alice, PIN);
    await alice.page.click(`${PIN} button:text-is("Add Alternate Function")`);
    await alice.page.click(`${PIN} button[type=submit]`);
    const unnamed = await until(() => alice.page.textContent(`${PIN} .dlg-error`));
    await alice.page.locator(PIN).screenshot({ path: join(out, "new-pin-alternate.png") });
    await alice.page.click(`${PIN} [aria-label="Remove Alternate Function"]`);
    await pinValues(alice, { Number: "1", Name: "IN", "Pin length": "2.54" });
    // It follows the pointer until the click
    await moveTo(alice, -2.54, 2.54);
    const early = (await pinsOf(bob, "Pins")).length;
    await clickAt(alice, -5.08, 0);
    const one = await until(async () => (await numbers(bob, "Pins")) === "1");
    await alice.page.keyboard.press("Escape");
    const off = await until(async () => (await alice.page.getAttribute(drawButton("Draw Pins"), "aria-pressed")) === "false", 5000);
    await alice.page.keyboard.press("Insert");
    await until(async () => (await numbers(bob, "Pins")) === "1,2");
    await alice.page.keyboard.press("Insert");
    const three = await until(async () => (await numbers(bob, "Pins")) === "1,2,3");
    const pins = await pinsOf(bob, "Pins");
    const facts = await until(async () => /Pins\s*3/.test(await bob.page.textContent("#part-info .lib-facts")), 10000);
    await alice.page.screenshot({ path: join(out, "pins.png") });
    step("P1 Draw Pins asks for the pin's properties and puts it where the click is; Insert repeats it", {
      controls: Array.isArray(controls) && controls.join() === "Pin Table…,View" && bar.length === 13,
      on: on === "true",
      unnamed: /name/.test(unnamed),
      early: early === 0,
      one,
      off,
      three,
      placed: pins[0]?.x === -5.08 && pins[0].y === 0 && pins[0].name === "IN" && pins[0].length === 2.54,
      apart: new Set(pins.map((x) => `${x.x} ${x.y}`)).size === 3,
      facts,
      converged: await converge([alice, bob]),
    }, { controls, bar, on, unnamed, early, pins });
  }

  // P2 select and move
  if (runs("P2")) {
    const before = await pickPin(bob, "Pins", "1");
    const panel = await until(async () => (await bob.page.locator("#item-info").isVisible()) && bob.page.textContent("#item-info"), 10000);
    // 2.54 mm right and 5.08 mm up, but for a little: it lands on the grid
    const [mx, my] = middle(before);
    let seen = false;
    await dragBetween(bob, [mx, my], [mx + 2.6, my - 5.0], async () => {
      seen = await until(() => ev(alice, () => [...window.sharedcopperLibrary.session.peers.values()].some((q) => q.presence.drag?.kiids.length === 1)), 10000);
    });
    await until(async () => !same(await pinIn(alice, "Pins", "1"), before));
    const dragged = await pinIn(alice, "Pins", "1");
    // M, then Esc: back where it was. M and R, then a click
    const moving = (yes) => until(() => ev(bob, (y) => !!window.sharedcopperLibrary.tools.moving === y, yes), 10000);
    await bob.page.keyboard.press("m");
    await moving(true);
    await moveTo(bob, 2.54, 0);
    await bob.page.keyboard.press("Escape");
    await moving(false);
    const kept = await pinIn(bob, "Pins", "1");
    await bob.page.keyboard.press("m");
    await moving(true);
    await moveTo(bob, 2.54, 0);
    await bob.page.keyboard.press("r");
    await clickAt(bob, 2.54, 2.54);
    await until(async () => !same(await pinIn(alice, "Pins", "1"), dragged));
    const turned = await pinIn(alice, "Pins", "1");
    await bob.page.keyboard.press("Control+z");
    const undone = await until(async () => same(await pinIn(alice, "Pins", "1"), dragged));
    // A box around the other two (left to right: what is inside)
    await deselect(bob);
    const others = (await pinsOf(bob, "Pins")).slice(1);
    const xs = others.map((x) => x.x), ys = others.map((x) => x.y);
    await dragBetween(bob, [Math.min(...xs) - 1.2, Math.min(...ys) - 1.1], [Math.max(...xs) + 4, Math.max(...ys) + 1.1]);
    const boxed = await selects(bob, 2);
    const many = await until(async () => /2 items selected/.test(await bob.page.textContent("#item-info")), 10000);
    await bob.page.screenshot({ path: join(out, "pins-selected.png") });
    step("P2 a pin dragged lands on the grid, and the others see it on the way; M, R, and Esc; a box selects", {
      panel: /Pin Number/.test(panel) && /Pin Properties…/.test(panel),
      seen,
      dragged: dragged.x === before.x + 2.54 && dragged.y === before.y - 5.08,
      kept: same(kept, dragged),
      turned: turned.angle !== dragged.angle,
      undone,
      boxed,
      many,
      converged: await converge([alice, bob]),
    }, { panel: String(panel).slice(0, 400), before, dragged, kept, turned });
  }

  // P3 one pin's properties, from both sides
  if (runs("P3")) {
    const pin = await pinIn(alice, "Pins", "1");
    await deselect(alice);
    const c = await at(alice, ...middle(pin));
    await alice.page.mouse.dblclick(c.x, c.y);
    await opened(alice, PIN);
    await alice.page.screenshot({ path: join(out, "pin-properties.png") });
    // Bob, in the panel meanwhile
    await pickPin(bob, "Pins", "1");
    await bob.page.locator('#item-info [aria-label^="Electrical Type"]').click();
    await bob.page.click('[role="menuitem"]:has-text("Power input")');
    const theirs = await until(async () => (await pinIn(alice, "Pins", "1")).type === "power_in");
    await pinValues(alice, { Name: "~{EN}", "Pin length": "200 mil" });
    await until(async () => (await pinIn(bob, "Pins", "1")).name === "~{EN}");
    const now = await pinIn(bob, "Pins", "1");
    // A length that isn't one goes nowhere
    await selects(alice, 1);
    await alice.page.keyboard.press("e");
    await opened(alice, PIN);
    await alice.page.locator(PIN).getByRole("textbox", { name: "Pin length", exact: true }).fill("long");
    await alice.page.click(`${PIN} button[type=submit]`);
    const refused = await until(() => alice.page.textContent(`${PIN} .dlg-error`));
    await alice.page.keyboard.press("Escape");
    await shut(alice, PIN);
    step("P3 Pin Properties and someone else's change of the same pin: both stay", {
      theirs,
      both: now.type === "power_in" && now.name === "~{EN}" && now.length === 5.08,
      refused: /enter a length/.test(refused),
      converged: await converge([alice, bob]),
    }, { now, refused });
  }

  // P4 the panel's actions
  if (runs("P4")) {
    const n0 = await numbers(alice, "Pins");
    await pickPin(alice, "Pins", "1");
    await itemAction(alice, "Push Pin Length");
    const pushed = await until(async () => (await pinsOf(bob, "Pins")).every((x) => x.length === 5.08));
    // Pins 2 and 3 in one place become one, and two again
    const two = await pinIn(alice, "Pins", "2");
    const three = await pickPin(alice, "Pins", "3");
    await alice.page.keyboard.press("e");
    await pinValues(alice, { "X position": String(two.x), "Y position": String(two.y), Name: two.name });
    await until(async () => (await pinIn(alice, "Pins", "3")).y === two.y);
    await deselect(alice);
    await dragBetween(alice, [two.x - 1.2, two.y - 1.1], [two.x + 7, two.y + 1.1]);
    const stacked = await selects(alice, 2);
    await itemAction(alice, "Convert Stacked Pins");
    const one = await until(async () => /\[2,3\]/.test(await numbers(bob, "Pins")));
    // (KiCad leaves nothing selected)
    await selects(alice, 0);
    await pickPin(alice, "Pins", "[2,3]");
    await itemAction(alice, "Explode Stacked Pin");
    const again = await until(async () => (await numbers(bob, "Pins")) === n0);
    await pickPin(alice, "Pins", "1");
    await alice.page.keyboard.press("Delete");
    const gone = await until(async () => (await numbers(bob, "Pins")) === "2,3");
    for (let i = 0; i < 4; i++) await alice.page.click("#undo");
    const back = await until(async () => same(await pinIn(bob, "Pins", "3"), three));
    step("P4 Push Pin Length, stacked pins to one and back, and Delete; undo takes them back one by one", {
      pushed,
      stacked,
      one,
      again,
      gone,
      back,
      numbers: (await numbers(bob, "Pins")) === n0,
      converged: await converge([alice, bob]),
    }, { pins: await pinsOf(bob, "Pins"), three });
  }

  // P5 the pin table
  if (runs("P5")) {
    const page = alice.page;
    const cell = (number, col) => page.locator(`${TABLE} tbody tr`, { has: page.locator(`td[data-col="1"]:text-is("${number}")`) }).locator(`td[data-col="${col}"]`);
    const reads = (number, col, text) => until(async () => (await cell(number, col).textContent()) === text, 10000);
    const rows = (n) => until(async () => (await page.locator(`${TABLE} tbody tr`).count()) === n, 10000);
    const enter = async (text) => {
      await page.locator(`${TABLE} input.ft-editor`).fill(text);
      await page.keyboard.press("Enter");
    };
    const openTable = async () => {
      await page.click(toolButton("Pin Table…"));
      await opened(alice, TABLE);
    };
    const ok = async () => {
      await page.click(`${TABLE} button[type=submit]`);
      await shut(alice, TABLE);
    };
    await deselect(alice);
    await openTable();
    const group = page.locator(`${TABLE} [role=switch]:has-text("Group by name")`);
    if ((await group.getAttribute("aria-checked")) === "true") await group.click();
    const single = await rows(3);
    await cell("2", 2).dblclick();
    await enter("SCL");
    const typed = await reads("2", 2, "SCL");
    // A choice, by the keyboard
    await cell("2", 3).focus();
    await page.keyboard.press("Enter");
    await page.click(`${TABLE} [role="menuitem"]:has-text("Bidirectional")`);
    const chosen = await reads("2", 3, "Bidirectional");
    // Meanwhile, Bob's changes of the same pin: one of a value Alice has changed too, and one of another
    await pickPin(bob, "Pins", "2");
    await bob.page.keyboard.press("e");
    await pinValues(bob, { Name: "THEIRS", "Pin length": "7.62" });
    await until(async () => (await pinIn(alice, "Pins", "2")).length === 7.62);
    await page.click(`${TABLE} button:text-is("Add Pin")`);
    await enter("4");
    const added = await rows(4);
    await page.click(`${TABLE} [aria-label="Select pin 3"]`);
    await page.click(`${TABLE} button:text-is("Delete Pin")`);
    await rows(3);
    const summary = await page.locator(`${TABLE} .dlg-note`).first().textContent();
    await page.locator(TABLE).screenshot({ path: join(out, "pin-table.png") });
    const untouched = (await numbers(bob, "Pins")) === "1,2,3";
    await ok();
    const applied = await until(async () => (await numbers(bob, "Pins")) === "1,2,4");
    const merged = await pinIn(bob, "Pins", "2");

    // Out as CSV, and back in changed
    await openTable();
    await page.click(`${TABLE} summary:has-text("Import and export")`);
    const [download] = await Promise.all([page.waitForEvent("download"), page.click(`${TABLE} button:text-is("Download CSV")`)]);
    await download.saveAs(join(out, "Pins.csv"));
    const csv = await readFile(join(out, "Pins.csv"), "utf8");
    await page.click(`${TABLE} [role=switch]:has-text("Replace all pins")`);
    await page.setInputFiles(`${TABLE} input[type=file]`, { name: "Pins.csv", mimeType: "text/csv", buffer: Buffer.from(csv.replace("SCL", "SDA")) });
    const says = await until(async () => {
      const notes = (await page.locator(`${TABLE} .dlg-note`).allTextContents()).join(" ");
      return /imported/.test(notes) && notes;
    });
    await page.locator(TABLE).screenshot({ path: join(out, "pin-table-csv.png") });
    await ok();
    // (KiCad's import puts a pin of a symbol with one unit in "all units")
    const imported = await until(async () => (await pinIn(bob, "Pins", "2", 0))?.name === "SDA");
    const after = await pinsOf(bob, "Pins");
    await page.click("#undo");
    const one = await until(async () => (await pinIn(bob, "Pins", "2"))?.name === "SCL");
    await page.click("#undo");
    const all = await until(async () => (await numbers(bob, "Pins")) === "1,2,3");
    step("P5 the pin table: nothing changes until OK, which is one undo; someone else's edits stay; CSV out and in", {
      single,
      typed,
      chosen,
      added,
      summary: /3 pins/.test(summary) && /No duplicates/.test(summary),
      untouched,
      applied,
      merged: merged?.name === "SCL" && merged.type === "bidirectional" && merged.length === 7.62,
      csv: /Number/.test(csv.split("\n")[0]) && csv.trim().split(/\r?\n/).length === 4,
      says: /3 pins imported/.test(says),
      imported,
      everything: after.map((x) => x.number).join() === "1,2,4",
      one,
      all,
      converged: await converge([alice, bob]),
    }, { summary, merged, csv, says, after });
  }

  const dual = runs("T3") ? "Dual" : "TwoUnits";

  // P6 units
  if (runs("P6")) {
    await pick(alice, dual);
    await pick(bob, dual);
    const sync = alice.page.locator('#canvas-tools [role=switch]:has-text("Sync Pins")');
    const on = (await until(() => sync.isVisible(), 10000)) && (await sync.getAttribute("aria-checked")) === "true";
    const draw = async (number, x, y) => {
      await alice.page.click(drawButton("Draw Pins"));
      await clickAt(alice, x, y);
      await pinValues(alice, { Number: number, Name: `P${number}`, "Pin length": "2.54" });
      await clickAt(alice, x, y);
    };
    const stop = () => ev(alice, () => window.sharedcopperLibrary.tools.setTool(""));
    const having = (key, value, n) => until(async () => (await pinsOf(bob, dual)).filter((x) => x[key] === value).length === n);
    await draw("9", -10.16, 5.08);
    // (KiCad gives the other unit's a number of its own, to be changed)
    const everywhere = await until(async () => !!(await pinIn(bob, dual, "9")) && !!(await pinIn(bob, dual, "9-UB", 2)));
    await stop();
    // Unit B's pin 2 is where this one goes: KiCad asks
    await draw("8", -10.16, -2.54);
    const asks = await alice.page.waitForSelector("#pin-occupied[open]", { timeout: 10000 }).then(() => alice.page.textContent("#pin-occupied"), () => "");
    if (asks) {
      await alice.page.screenshot({ path: join(out, "pin-occupied.png") });
      await alice.page.click("#pin-occupied button:text-is('Cancel')");
    }
    await stop();
    const dropped = !(await pinsOf(alice, dual)).some((x) => x.number === "8");
    await sync.click();
    await until(async () => (await sync.getAttribute("aria-checked")) === "false");
    await draw("7", -10.16, -5.08);
    const alone = await having("number", "7", 1);
    await stop();
    await alice.page.screenshot({ path: join(out, "units.png") });
    await sync.click();
    await pickPin(alice, dual, "9");
    await alice.page.keyboard.press("e");
    await pinValues(alice, { Name: "BOTH" });
    const both = await having("name", "BOTH", 2);
    step("P6 with Sync Pins on, a pin is made and changed in every unit, and one where another unit has a pin asks first; off, in one unit", {
      on,
      everywhere,
      asks: /already occupied by another pin, in Unit B\./.test(asks) && /Sync Pins/.test(asks),
      dropped,
      alone,
      both,
      converged: await converge([alice, bob]),
    }, { on, asks, pins: await pinsOf(bob, dual) });
  }

  // P7 a derived symbol
  if (runs("P7")) {
    await pick(alice, "Derived");
    const none = await until(async () => (await toolsShown(alice)).join() === "View" && !(await alice.page.locator("#canvas-draw").isVisible()), 10000);
    await alice.page.keyboard.press("p");
    const drawing = await toolOf(alice);
    await pick(alice, "Pins");
    step("P7 a derived symbol's pins are its parent's: no pin tools on it", { none, drawing: drawing === "", converged: await converge([alice, bob]) }, { tools: await toolsShown(alice), drawing });
  }

  // G1 shapes
  const RECT = "rectangle -7.62 5.08 7.62 -5.08";
  if (["G1", "G2", "G3", "G4", "G5", "G6"].some(runs)) {
    await alice.page.click("#part-new");
    await fill(alice, "Name", "Shapes");
    await submit(alice);
    await closed(alice);
    await has(bob, "Shapes");
    await pick(bob, "Shapes");
    await until(async () => (await shown(alice)) === "Shapes");
  }
  if (runs("G1")) {
    await alice.page.click(drawButton("Draw Rectangles"));
    const idle = await until(async () => /Click a corner/.test(await hint(alice)) && hint(alice), 10000);
    await clickAt(alice, -7.62, -5.08);
    const busy = await until(async () => /opposite corner/.test(await hint(alice)) && hint(alice), 10000);
    await clickAt(alice, 7.62, 5.08);
    const rect = await draws(bob, "Shapes", [RECT]);
    // Lines, ended by the double click
    await alice.page.click(drawButton("Draw Lines"));
    await clickAt(alice, -5.08, 0);
    await clickAt(alice, 0, 2.54);
    await moveTo(alice, 5.08, 0);
    const c = await at(alice, 5.08, 0);
    await alice.page.mouse.dblclick(c.x, c.y);
    const LINES = "polyline -5.08 0 0 -2.54 5.08 0";
    const lines = await draws(bob, "Shapes", [RECT, LINES]);
    // A polygon: Ctrl+Z drops the one under way, End closes the next
    await alice.page.click(drawButton("Draw Polygons"));
    await clickAt(alice, -2.54, -1.27);
    await clickAt(alice, 2.54, -1.27);
    await alice.page.keyboard.press("Control+z");
    await until(async () => /first corner/.test(await hint(alice)), 10000);
    await clickAt(alice, -2.54, -1.27);
    await clickAt(alice, 2.54, -1.27);
    await clickAt(alice, 0, -3.81);
    await alice.page.screenshot({ path: join(out, "drawing.png") });
    await alice.page.keyboard.press("End");
    const all = await until(async () => (await graphicsOf(bob, "Shapes")).length === 3);
    const polygon = (await graphicsOf(bob, "Shapes")).find((g) => /1\.27/.test(g)) ?? "";
    await alice.page.keyboard.press("Escape");
    const off = await until(async () => (await toolOf(alice)) === "" && (await hint(alice)) === "", 10000);
    await alice.page.keyboard.press("Control+z");
    const undone = await draws(bob, "Shapes", [RECT, LINES]);
    await alice.page.keyboard.press("Control+Shift+z");
    await until(async () => (await graphicsOf(bob, "Shapes")).length === 3);
    step("G1 a rectangle, lines ended by a double click, and a polygon by its keys: everyone has them; undo takes the last", {
      hints: !!idle && !!busy,
      rect,
      lines,
      polygon: all && /-2\.54 1\.27 2\.54 1\.27 0 3\.81 -2\.54 1\.27$/.test(polygon) && !/7\.62/.test(polygon),
      off,
      undone,
      converged: await converge([alice, bob]),
    }, { idle, busy, graphics: await graphicsOf(bob, "Shapes") });
  }

  // G2 arcs
  if (runs("G2")) {
    const n = (await graphicsOf(bob, "Shapes")).length;
    await alice.page.click(drawButton("Draw Arcs"));
    await alice.page.click('#draw-hint button:has-text("Mode: ")');
    await alice.page.screenshot({ path: join(out, "arc-modes.png") });
    await alice.page.click('[role="menuitem"]:has-text("Start, End, Midpoint")');
    const mode = await until(async () => /then a point on the arc/.test(await hint(alice)), 10000);
    await clickAt(alice, 10.16, -5.08);
    await clickAt(alice, 10.16, 5.08);
    await clickAt(alice, 13.97, 0);
    const arc = await until(async () => (await graphicsOf(bob, "Shapes")).some((g) => /^arc .*10\.16/.test(g)));
    // The next mode; Esc drops an arc begun, then the tool
    await alice.page.keyboard.press("Alt+Slash");
    const next = await until(async () => /then the center/.test(await hint(alice)), 10000);
    await clickAt(alice, -10.16, -5.08);
    await clickAt(alice, -10.16, 5.08);
    await until(() => ev(alice, () => window.sharedcopperLibrary.tools.drawing), 10000);
    await alice.page.keyboard.press("Escape");
    const dropped = await until(() => ev(alice, () => window.sharedcopperLibrary.tools.tool === "arc" && !window.sharedcopperLibrary.tools.drawing), 10000);
    await alice.page.keyboard.press("Escape");
    const off = await until(async () => (await toolOf(alice)) === "", 10000);
    step("G2 an arc in the mode picked; Alt+/ for the next one; Esc drops the arc, then the tool", {
      mode,
      arc,
      next,
      dropped,
      off,
      one: (await graphicsOf(bob, "Shapes")).length === n + 1,
      converged: await converge([alice, bob]),
    }, { hint: await hint(alice), graphics: await graphicsOf(bob, "Shapes") });
  }

  // G3 text
  if (runs("G3")) {
    const texts = async () => (await graphicsOf(bob, "Shapes")).filter((g) => g.startsWith("text"));
    await alice.page.click(drawButton("Draw Text"));
    await clickAt(alice, 0, 7.62);
    await opened(alice, TEXT);
    await alice.page.click(`${TEXT} button[type=submit]`);
    const empty = await until(() => alice.page.textContent(`${TEXT} .dlg-error`), 10000);
    await alice.page.screenshot({ path: join(out, "new-text.png") });
    await giveText(alice, "Gate");
    await until(() => ev(alice, () => !!window.sharedcopperLibrary.tools.placing), 10000);
    await clickAt(alice, 0, 7.62);
    const text = await until(async () => (await texts()).join() === 'text "Gate" 0 -7.62 0');
    await alice.page.click(drawButton("Draw Text Boxes"));
    await clickAt(alice, -7.62, 10.16);
    await clickAt(alice, 7.62, 15.24);
    await giveText(alice, "Two\nlines");
    const box = await until(async () => (await texts()).some((g) => g.startsWith('text_box "Two\\\\nlines"')));
    // Without a text the box goes
    await clickAt(alice, -7.62, 16.51);
    await clickAt(alice, 7.62, 17.78);
    await opened(alice, TEXT);
    await alice.page.keyboard.press("Escape");
    await shut(alice, TEXT);
    await alice.page.keyboard.press("Escape");
    await until(async () => (await toolOf(alice)) === "", 10000);
    // The rest is in the panel
    await clickAt(alice, 0, 7.62);
    await selects(alice, 1);
    const panel = await until(async () => /Text/.test(await alice.page.textContent("#item-info")) && alice.page.textContent("#item-info"), 10000);
    await alice.page.screenshot({ path: join(out, "text.png") });
    // Its font, from the ones there are: a menu, or a few choices side by side
    const fonts = alice.page.locator('#item-info button[aria-label^="Font:"]');
    if (await fonts.isVisible()) {
      await fonts.click();
      await alice.page.screenshot({ path: join(out, "fonts.png") });
      await alice.page.click('[role="menuitem"]:has-text("KiCad Font")');
    } else await alice.page.click('#item-info [role=radiogroup][aria-label="Font"] [role=radio]:has-text("KiCad Font")', { timeout: 10000 });
    const face = await until(async () => /\(face "KiCad Font"\)/.test(await ev(bob, async () => (await window.sharedcopperLibrary.client.request("sharedcopper.symlibdoc.v1.Save", {})).save.replaceAll('\\"', '"'))));
    step("G3 a text and a text box ask for their text; a box without one goes; the panel has the rest", {
      empty: /Enter some text/.test(empty),
      text,
      box,
      two: (await texts()).length === 2,
      panel: /Bold/.test(panel) && /Private/.test(panel),
      face,
      converged: await converge([alice, bob]),
    }, { empty, texts: await texts(), panel: String(panel).slice(0, 600) });
  }

  // G4 edit points
  if (runs("G4")) {
    if (!(await graphicsOf(alice, "Shapes")).includes(RECT)) {
      await alice.page.click(drawButton("Draw Rectangles"));
      await clickAt(alice, -7.62, -5.08);
      await clickAt(alice, 7.62, 5.08);
      await alice.page.keyboard.press("Escape");
    }
    await deselect(alice);
    await clickAt(alice, -7.62, 3.81);
    const points = await until(async () => (await pointsOf(alice))?.at.length >= 4 && pointsOf(alice), 10000);
    await alice.page.screenshot({ path: join(out, "points.png") });
    // Esc on the way: as it was. Bob draws meanwhile, and that waits for the drag's end
    const before = await graphicsOf(bob, "Shapes");
    await moveTo(alice, 7.62, 5.08);
    await alice.page.mouse.down();
    await moveTo(alice, 10.16, 7.62);
    const dragging = await until(() => ev(alice, () => !!window.sharedcopperLibrary.tools.dragged), 10000);
    await alice.page.keyboard.press("Escape");
    await until(() => ev(alice, () => !window.sharedcopperLibrary.tools.dragged), 10000);
    await alice.page.mouse.up();
    const kept = (await graphicsOf(alice, "Shapes")).join() === before.join();
    await until(async () => !!(await pointsOf(alice)), 10000);
    await dragBetween(alice, [7.62, 5.08], [10.16, 7.62]);
    const RECT2 = "rectangle -7.62 5.08 10.16 -7.62";
    const dragged = await until(async () => (await graphicsOf(bob, "Shapes")).includes(RECT2));
    // Bob's line: a corner from the context menu, dragged, and taken away with Delete
    await bob.page.click(drawButton("Draw Lines"));
    await clickAt(bob, -5.08, -10.16);
    const end = await at(bob, 5.08, -10.16);
    await moveTo(bob, 5.08, -10.16);
    await bob.page.mouse.dblclick(end.x, end.y);
    await bob.page.keyboard.press("Escape");
    await until(async () => (await toolOf(bob)) === "", 10000);
    await clickAt(bob, -2.54, -10.16);
    await until(async () => !!(await pointsOf(bob)), 10000);
    const mid = await at(bob, 0, -10.16);
    await bob.page.mouse.click(mid.x, mid.y, { button: "right" });
    await bob.page.waitForSelector('[role="menuitem"]:has-text("Create Corner")', { timeout: 10000 });
    await bob.page.screenshot({ path: join(out, "context-menu.png") });
    await bob.page.click('[role="menuitem"]:has-text("Create Corner")');
    const line = async () => (await graphicsOf(alice, "Shapes")).find((g) => /^polyline .*10\.16/.test(g)) ?? "";
    const cornered = await until(async () => (await line()) === "polyline -5.08 10.16 0 10.16 5.08 10.16");
    await dragBetween(bob, [0, -10.16], [0, -12.7]);
    const bent = await until(async () => (await line()) === "polyline -5.08 10.16 0 12.7 5.08 10.16");
    await moveTo(bob, 0, -12.7);
    await until(async () => (await pointsOf(bob))?.corners.remove, 10000);
    await bob.page.keyboard.press("Delete");
    const straight = await until(async () => (await line()) === "polyline -5.08 10.16 5.08 10.16");
    step("G4 edit points: a corner dragged, one from the context menu, and one gone with Delete; Esc puts the drag back", {
      points: !!points,
      dragging,
      kept,
      dragged,
      cornered,
      bent,
      straight,
      converged: await converge([alice, bob]),
    }, { points, line: await line(), graphics: await graphicsOf(bob, "Shapes") });
  }

  // G5 the clipboard
  if (runs("G5")) {
    const from = (await graphicsOf(alice, "Shapes")).filter((g) => g.startsWith("rectangle"));
    await deselect(alice);
    await clickAt(alice, -7.62, 3.81);
    await selects(alice, 1);
    await alice.page.keyboard.press("Control+c");
    const text = await until(() => ev(alice, async () => { const t = await navigator.clipboard.readText(); return /rectangle/.test(t) && t; }), 10000);
    await alice.page.click("#part-new");
    await fill(alice, "Name", "Pasted");
    await submit(alice);
    await closed(alice);
    await until(async () => (await shown(alice)) === "Pasted");
    await moveTo(alice, 0, 0);
    await alice.page.keyboard.press("Control+v");
    await until(() => ev(alice, () => !!window.sharedcopperLibrary.tools.moving), 10000);
    await moveTo(alice, 2.54, 2.54);
    await clickAt(alice, 0, 0);
    const pasted = await until(async () => (await graphicsOf(bob, "Pasted")).filter((g) => g.startsWith("rectangle")).length === from.length);
    // Duplicate follows the pointer too; Esc drops the copy
    await until(() => ev(alice, () => window.sharedcopperLibrary.tools.selection.length === 1 && !window.sharedcopperLibrary.tools.moving), 10000);
    await alice.page.keyboard.press("Control+d");
    const second = await until(() => ev(alice, () => !!window.sharedcopperLibrary.tools.moving), 10000);
    await alice.page.keyboard.press("Escape");
    await until(() => ev(alice, () => !window.sharedcopperLibrary.tools.moving), 10000);
    // (The page is done with the move before KiCad is)
    const one = second && (await until(async () => (await graphicsOf(alice, "Pasted")).length === from.length, 10000));
    // The symbol as a whole, from the list
    await row(alice, "Pasted").click();
    await alice.page.keyboard.press("Control+c");
    await until(async () => /Copied Pasted/.test(await status(alice)), 10000);
    await alice.page.keyboard.press("Control+v");
    const whole = await until(async () => (await listed(bob)).filter((n) => n.startsWith("Pasted")).length === 2);
    const copy = (await listed(bob)).find((n) => n !== "Pasted" && n.startsWith("Pasted"));
    const same2 = copy && (await graphicsOf(bob, copy)).join() === (await graphicsOf(bob, "Pasted")).join();
    // Cut takes it all away, for everyone
    await until(async () => (await shown(alice)) === copy, 10000);
    await boxAll(alice);
    await until(() => ev(alice, () => window.sharedcopperLibrary.tools.selection.length > 0), 10000);
    await alice.page.keyboard.press("Control+x");
    const cut = await until(async () => (await graphicsOf(bob, copy)).length === 0);
    await alice.page.keyboard.press("Control+z");
    const back = await until(async () => (await graphicsOf(bob, copy)).length === from.length);
    step("G5 a shape copied into another symbol; a symbol copied and pasted in the list; Cut, and undo", {
      text: !!text,
      pasted,
      second,
      one,
      whole,
      same: !!same2,
      cut,
      back,
      converged: await converge([alice, bob]),
    }, { text: String(text).slice(0, 200), copy, graphics: await graphicsOf(bob, "Pasted") });
  }

  // G6 the anchor, and a derived symbol's fields
  if (runs("G6")) {
    await pick(alice, "Pins");
    await pick(bob, "Pins");
    const before = await pinIn(alice, "Pins", "1");
    const was = await at(alice, before.x, before.y);
    await alice.page.click(drawButton("Move Symbol Anchor"));
    await clickAt(alice, 2.54, 2.54);
    const moved = await until(async () => (await pinIn(bob, "Pins", "1")).x === before.x - 2.54 && (await pinIn(bob, "Pins", "1")).y === before.y - 2.54);
    await ev(alice, () => window.sharedcopperLibrary.view.drawn());
    const is = await at(alice, before.x - 2.54, before.y - 2.54);
    await alice.page.keyboard.press("Escape");
    await alice.page.click("#undo");
    await until(async () => same(await pinIn(bob, "Pins", "1"), before));
    // The derived symbol: its value is a field of its own
    await pick(alice, "Derived");
    await alice.page.click("#fit");
    await ev(alice, () => window.sharedcopperLibrary.view.drawn());
    const [, spot] = await field(alice, "Derived", "Value");
    const [fx, fy] = spot.split(" ").map(Number);
    await clickAt(alice, fx, -fy);
    const selected = await selects(alice, 1);
    await alice.page.screenshot({ path: join(out, "field.png") });
    await dragBetween(alice, [fx, -fy], [fx + 2.54, -fy + 5.08]);
    const drags = await until(async () => (await field(bob, "Derived", "Value"))[1] !== spot);
    await alice.page.keyboard.press("Control+v");
    const refuses = await until(async () => /parent's pins and graphics/.test(await status(alice)) && status(alice), 10000);
    step("G6 the anchor goes where the click is, and the picture stays; a derived symbol's field moves, and nothing is pasted into it", {
      moved,
      stays: Math.hypot(is.x - was.x, is.y - was.y) < 1.5,
      selected,
      drags,
      refuses: !!refuses,
      converged: await converge([alice, bob]),
    }, { was, is, spot, now: await field(bob, "Derived", "Value"), says: await status(alice) });
    await pick(alice, "Pins");
  }

  // G7 the grid and the View menu
  if (runs("G7")) {
    await pick(alice, "Pins");
    const plain = await picture(alice);
    await alice.page.click(toolButton("View"));
    await alice.page.waitForSelector('[role="menuitem"]:has-text("Pin Electrical Types")');
    await alice.page.screenshot({ path: join(out, "view-menu.png") });
    await alice.page.click('[role="menuitem"]:has-text("Pin Electrical Types")');
    const types = await until(async () => (await picture(alice)) !== plain, 10000);
    await alice.page.click(toolButton("View"));
    await alice.page.click('[role="menuitem"]:has-text("Pin Electrical Types")');
    await until(async () => (await picture(alice)) === plain, 10000);
    await alice.page.keyboard.press("n");
    const finer = await until(async () => (await status(alice)) === "Grid: 25 mil", 10000);
    const grid = await until(async () => (await picture(alice)) !== plain, 10000);
    await alice.page.keyboard.press("Shift+N");
    const back = await until(async () => (await status(alice)) === "Grid: 50 mil" && (await picture(alice)) === plain, 10000);
    step("G7 View hides the pins' electrical types; N and Shift+N change the grid", { types, finer, grid, back }, { says: await status(alice) });
  }

  // S1 a symbol's properties, by two people at once
  if (runs("S1")) {
    await makeSymbol(alice, "Props");
    await has(bob, "Props");
    await pick(bob, "Props");
    await openProps(alice);
    await textbox(alice, "Name").fill("TwoStyles");
    await alice.page.click(`${SYMBOL} button[type=submit]`);
    const refused = await until(async () => /TwoStyles/.test(await props(alice).locator(".dlg-error").textContent()) && props(alice).locator(".dlg-error").textContent(), 10000);
    await props(alice).screenshot({ path: join(out, "symbol-properties.png") });
    // Bob's keywords, while Alice's dialog is open
    await openProps(bob);
    await textbox(bob, "Keywords").fill("sensor analog");
    await okProps(bob);
    await until(async () => (await rowOf(alice, "Props"))?.keywords === "sensor analog");
    await textbox(alice, "Name").fill("Props/A");
    await propsPage(alice, "Fields");
    await props(alice).getByRole("button", { name: "Add Field" }).click();
    await textbox(alice, "Field name").fill("MPN");
    await textbox(alice, "New field: value").fill("AB-1");
    await props(alice).screenshot({ path: join(out, "symbol-fields.png") });
    await okProps(alice);
    await has(bob, "Props/A");
    const now = await until(async () => (await rowOf(bob, "Props/A"))?.keywords === "sensor analog" && rowOf(bob, "Props/A"));
    const mpn = await until(() => field(bob, "Props/A", "MPN"));
    // Nothing changed: no edit
    const seq = await ev(alice, () => window.sharedcopperLibrary.session.serverSeq);
    await openProps(alice);
    await okProps(alice);
    await settled(alice);
    step("S1 Symbol Properties: a name in use is refused; a name and a field, and someone else's keywords meanwhile, all stay", {
      refused: !!refused,
      both: !!now,
      field: mpn?.[0] === "AB-1",
      nothing: (await ev(alice, () => window.sharedcopperLibrary.session.serverSeq)) === seq,
      converged: await converge([alice, bob]),
    }, { refused, now, mpn });
  }

  // S2 units and body styles
  if (runs("S2")) {
    await pick(alice, dual);
    await pick(bob, dual);
    const pins = await numbers(alice, dual);
    await openProps(alice, "Units");
    await textbox(alice, "Number of units").fill("3");
    await textbox(alice, "Unit B").fill("Power");
    await props(alice).screenshot({ path: join(out, "symbol-units.png") });
    await okProps(alice);
    const three = await until(async () => (await choices(bob)) === "Unit: Unit A, Power, Unit C");
    const of = async (unit) => (await pinsOf(bob, dual)).filter((x) => x.unit === unit).length;
    const copied = (await of(3)) === (await of(1));
    await openProps(alice, "Units");
    await textbox(alice, "Number of units").fill("1");
    const warns = await props(alice).locator(".dlg-note:visible").allTextContents();
    await okProps(alice);
    const one = await until(async () => (await choices(bob)) === "" && (await pinsOf(bob, dual)).every((x) => x.unit === 1));
    await alice.page.click("#undo");
    await alice.page.click("#undo");
    const back = await until(async () => (await numbers(bob, dual)) === pins && (await choices(bob)) === "Unit: Unit A, Unit B");
    await openProps(alice, "Units");
    await props(alice).getByRole("radio", { name: "Custom", exact: true }).click();
    for (const [i, n] of ["Wide", "Tall"].entries()) {
      await props(alice).getByRole("button", { name: "Add Body Style" }).click();
      await textbox(alice, `Body Style ${i + 1}`).fill(n);
    }
    await props(alice).screenshot({ path: join(out, "symbol-body-styles.png") });
    await okProps(alice);
    const styles = await until(async () => (await choices(bob)) === "Unit: Unit A, Unit B; Body style: Wide, Tall");
    await alice.page.click("#undo");
    const plain = await until(async () => (await numbers(bob, dual)) === pins && (await choices(bob)) === "Unit: Unit A, Unit B");
    step("S2 a unit added, a copy of the first, and one named; units taken away, saying what goes; body styles; undo", {
      three,
      copied,
      warns: warns.some((w) => /deletes units B to C/.test(w)),
      one,
      back,
      styles,
      plain,
      converged: await converge([alice, bob]),
    }, { warns, choices: await choices(bob), pins, now: await numbers(bob, dual) });
  }

  // S3 filters, a pin map, and a file
  if (runs("S3")) {
    await pick(alice, "Pins");
    await pick(bob, "Pins");
    const before = await readProps(bob, "Pins");
    await openProps(alice, "Footprints");
    await props(alice).getByRole("button", { name: "Add Filter" }).click();
    await textbox(alice, `Filter ${before.filters.length + 1}`).fill("SOIC*");
    await props(alice).screenshot({ path: join(out, "symbol-footprints.png") });
    await propsPage(alice, "Pin Map");
    await props(alice).getByRole("button", { name: "Add Pin Map" }).click();
    await textbox(alice, "Pin map name").fill("SOIC");
    await textbox(alice, "map1: footprint").fill("Package_SO:SOIC-8_3.9x4.9mm_P1.27mm");
    await textbox(alice, "map1: pad of pin 1").fill("8");
    await props(alice).screenshot({ path: join(out, "symbol-pin-map.png") });
    await propsPage(alice, "Files");
    await props(alice).locator("input[type=file]").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("read me") });
    await props(alice).locator('[data-file="notes.txt"]').waitFor();
    await props(alice).screenshot({ path: join(out, "symbol-files.png") });
    await okProps(alice);
    const got = await until(async () => {
      const r = await readProps(bob, "Pins");
      return r.pinMaps.length === 1 && r;
    });
    await openProps(bob, "Files");
    const [download] = await Promise.all([bob.page.waitForEvent("download"), props(bob).getByRole("button", { name: "Download notes.txt" }).click()]);
    const text = await readFile(await download.path(), "utf8");
    await bob.page.click(`${SYMBOL} button:text-is("Cancel")`);
    await shut(bob, SYMBOL);
    await alice.page.click("#undo");
    const back = await until(async () => same(await readProps(bob, "Pins"), before));
    step("S3 a footprint filter, a pin map, and an embedded file reach the others; one undo takes them back", {
      filter: !!got && got.filters.includes("SOIC*"),
      map: !!got && got.pinMaps[0].name === "SOIC" && same(got.pinMaps[0].pads, { 1: "8" }) && got.pinMaps[0].footprint.startsWith("Package_SO:"),
      file: text === "read me",
      back,
      converged: await converge([alice, bob]),
    }, { before, got, text });
  }

  // S4 derived symbols
  if (runs("S4")) {
    await makeSymbol(alice, "Base");
    await openProps(alice, "Fields");
    await props(alice).getByRole("button", { name: "Add Field" }).click();
    await textbox(alice, "Field name").fill("MPN");
    await textbox(alice, "New field: value").fill("AB-1");
    await okProps(alice);
    await action(alice, "Derive Symbol…");
    await fill(alice, "Name", "Child");
    await submit(alice);
    await closed(alice);
    const derived = await until(async () => (await rowOf(bob, "Child"))?.parent === (await rowOf(bob, "Base")).kiid);
    await openProps(alice, "Fields");
    const from = await props(alice).locator("tr.inherited").allTextContents();
    await textbox(alice, "MPN: value").fill("AB-2");
    await props(alice).screenshot({ path: join(out, "derived-fields.png") });
    await okProps(alice);
    const own = await until(async () => (await field(bob, "Child", "MPN"))?.[0] === "AB-2" && (await field(bob, "Base", "MPN"))?.[0] === "AB-1");
    // Another parent, by part of its name
    await openProps(alice);
    const parent = props(alice).getByRole("combobox", { name: "Derived from" });
    await parent.fill(dual.slice(0, 3));
    await props(alice).screenshot({ path: join(out, "derived-from.png") });
    await props(alice).getByRole("option", { name: dual, exact: true }).click();
    const picked = await parent.inputValue();
    await okProps(alice);
    const moved = await until(async () => (await rowOf(bob, "Child")).parent === (await rowOf(bob, dual)).kiid);
    await action(alice, "Update Symbol Fields…");
    await opened(alice, "#symbol-update-fields");
    await alice.page.locator("#symbol-update-fields").screenshot({ path: join(out, "update-fields.png") });
    await alice.page.click("#symbol-update-fields button[type=submit]");
    await shut(alice, "#symbol-update-fields");
    const updated = await until(async () => (await rowOf(bob, "Child")).description === (await rowOf(bob, dual)).description);
    await alice.page.locator("#part-info").screenshot({ path: join(out, "derived-actions.png") });
    await action(alice, "Flatten Symbol");
    const flat = await until(async () => !(await rowOf(bob, "Child")).parent && (await numbers(bob, "Child")) === (await numbers(bob, dual)));
    step("S4 a derived symbol: a field of its own, another parent, its fields updated from it, and flattened", {
      derived,
      from: from.some((f) => /MPN/.test(f) && /From Base/.test(f)),
      own,
      picked: picked === dual,
      moved,
      updated,
      flat,
      converged: await converge([alice, bob]),
    }, { from, picked, child: await rowOf(bob, "Child"), says: await status(alice) });
  }

  // S5 the Symbol Checker
  if (runs("S5")) {
    const check = async (shot) => {
      await action(alice, "Symbol Checker");
      await opened(alice, "#symbol-check");
      const text = await alice.page.textContent("#symbol-check .dlg-stack");
      await alice.page.locator("#symbol-check").screenshot({ path: join(out, `${shot}.png`) });
      await alice.page.click("#symbol-check button[type=submit]");
      await shut(alice, "#symbol-check");
      return text;
    };
    await makeSymbol(alice, "Checked");
    const fine = await check("check-fine");
    await openProps(alice);
    await props(alice).getByRole("radiogroup", { name: "Power symbol" }).getByRole("radio", { name: "Global", exact: true }).click();
    const sets = await props(alice).getByRole("switch", { name: "Exclude from bill of materials" }).getAttribute("aria-checked");
    await okProps(alice);
    await until(async () => (await rowOf(alice, "Checked")).power);
    const issue = await check("check-issue");
    step("S5 the Symbol Checker: nothing on a plain symbol; a power symbol needs a pin", {
      fine: /No symbol issues found/.test(fine),
      power: sets === "true",
      issue: /Power Symbol should have exactly one pin/.test(issue) && !/<\/?b/.test(issue),
      converged: await converge([alice, bob]),
    }, { fine, sets, issue });
  }

  // U1 to U3 a user's own library
  const MINE = "libs/Mine.kicad_sym";
  const mineUrl = "/settings/symbols/Mine.kicad_sym";
  const saveMine = (files, remove = []) =>
    ev(alice, async ([list, gone]) => {
      const form = new FormData();
      for (const [path, text] of Object.entries(list)) form.append("files", new Blob([text]), path.split("/").pop());
      form.append("paths", JSON.stringify(Object.keys(list)));
      if (gone.length) form.append("remove", JSON.stringify(gone));
      return (await fetch("/api/me/libraries", { method: "POST", body: form })).status;
    }, [files, remove]);
  const myFile = () => ev(alice, async (path) => (await (await fetch("/api/me/libraries?contents=1")).json()).files.find((f) => f.path === path)?.text ?? "", MINE);
  let mine = null;
  if (runs("U1") || runs("U2") || runs("U3")) {
    const table = `(sym_lib_table\n  (version 7)\n  (lib (name "KiCad")(type "Table")(uri "\${KICAD10_TEMPLATE_DIR}/sym-lib-table")(options "")(descr ""))\n  (lib (name "Mine")(type "KiCad")(uri "\${SHAREDCOPPER_USER_LIBS}/${MINE}")(options "")(descr ""))\n)\n`;
    const status = await saveMine({ "sym-lib-table": table, [MINE]: library(TWO, plain("Lone", "a symbol of Alice's")) });
    if (status !== 200) throw new Error(`Alice's own library: HTTP ${status}`);
  }
  if (runs("U1")) {
    const project = watch("Alice (own)", await aliceCtx.newPage());
    await project.page.goto(`${base}${projectUrl}?name=Alice&renderer=${renderer}`);
    await project.page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session, null, { timeout: 180000 });
    await project.page.click("#doc-menu-btn");
    await project.page.click('[role="menuitem"]:has-text("Manage Symbol Libraries")');
    await project.page.click('#symbol-libraries-dialog [role=radio]:has-text("All My Projects")');
    const link = project.page.locator('#symbol-libraries-dialog a.lib-open[aria-label^="Open Mine "]');
    await link.waitFor({ state: "visible", timeout: 60000 });
    const href = await link.getAttribute("href");
    await project.page.click('#symbol-libraries-dialog button:text-is("Cancel")');
    mine = await openLibrary("Alice", { ctx: aliceCtx, url: href });
    const names = await listed(mine);
    const crumbs = await mine.page.textContent("#repo-crumbs");
    // What the chooser of the other tab has, and where its link goes
    const chooser = "#sch-symbol-chooser";
    const find = async (query) => {
      await ev(project, () => void (window.__pick = window.sharedcopper.project.chooser.choose(false)));
      await project.page.waitForSelector(`${chooser}[open]`, { timeout: 60000 });
      await project.page.fill(`${chooser} input[type=search]`, query);
      const there = await project.page.waitForFunction(([c, q]) => document.querySelector(`${c} [role=option] .sym-name`)?.textContent.startsWith(q), [chooser, query], { timeout: 3000 }).then(() => true, () => false);
      // (Its preview comes a moment after it is picked)
      const open = project.page.locator(`${chooser} .sym-open[aria-label*="${query}"]`);
      const goes = there ? await open.waitFor({ state: "visible", timeout: 10000 }).then(() => open.getAttribute("href"), () => null) : null;
      await project.page.locator(chooser).screenshot({ path: join(out, `chooser-${query.replace(/\W/g, "-")}.png`) });
      await project.page.click(`${chooser} button:text-is("Cancel")`);
      await project.page.waitForSelector(`${chooser}:not([open])`, { state: "attached" });
      return there && goes;
    };
    const before = await find("Mine:Fresh");
    await makeSymbol(mine, "Fresh");
    const fresh = await until(() => find("Mine:Fresh"), 30000);
    const kicad = await find("Device:R");
    const theirs = await find("Parts:TwoStyles");
    await mine.page.screenshot({ path: join(out, "own-library.png") });
    await project.page.close();
    step("U1 Alice's own library opens from the dialog; her edit is soon in another tab's chooser, whose link opens the symbol", {
      href: href === mineUrl,
      names: names.join() === "Lone,TwoUnits",
      crumbs: /Your libraries/.test(crumbs),
      before: before === false,
      fresh: fresh === `${mineUrl}?symbol=Fresh`,
      kicad: /\/-\/symbols\?kicad=Device&symbol=R$/.test(kicad),
      project: theirs === `${libraryUrl}?symbol=TwoStyles`,
      written: /\(symbol "Fresh"/.test(await myFile()),
    }, { href, names, crumbs, before, fresh, kicad, theirs });
  }
  if (runs("U2")) {
    const page = watch("Bob (not his)", await bob.ctx.newPage());
    await page.page.goto(`${base}${mineUrl}`);
    const says = await until(async () => /have a library named Mine/.test(await page.page.textContent("#placeholder")) && page.page.textContent("#placeholder"), 60000);
    await page.page.screenshot({ path: join(out, "not-mine.png") });
    const { user } = await ev(alice, async () => (await fetch("/api/me/libraries")).json());
    const socket = await ev(page, (doc) =>
      new Promise((resolve) => {
        const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/collab`);
        const got = [];
        ws.onopen = () => ws.send(JSON.stringify({ t: "hello", doc, clientId: crypto.randomUUID(), name: "Bob", color: "#888888" }));
        ws.onmessage = (m) => got.push(JSON.parse(m.data).t);
        ws.onclose = () => resolve(got);
        setTimeout(() => ws.close(), 5000);
      }), `ulib:${user}/${MINE}`);
    await page.page.close();
    const signedOut = await fetch(`${base}/api/me/libraries/history?path=${encodeURIComponent(MINE)}`, { headers: { cookie: "" } });
    step("U2 nobody else opens it: not the page, not the socket, not its history", { says: !!says, user: !!user, socket: !socket.includes("welcome"), history: signedOut.status === 401 }, { says, socket, history: signedOut.status });
  }
  if (runs("U3")) {
    mine ??= await openLibrary("Alice", { ctx: aliceCtx, url: mineUrl });
    // An edit that isn't in the file yet, then a new version of the file: the edit is in the history
    await makeSymbol(mine, "Unwritten");
    await settled(mine);
    const status = await saveMine({ [MINE]: library(plain("Lone", "changed"), plain("Added", "in the new file")) });
    const taken = await until(async () => same((await listed(mine)).sort(), ["Added", "Lone"]) && (await rowOf(mine, "Lone")).description === "changed");
    await mine.page.click("#history summary");
    const versions = await until(async () => {
      const list = await mine.page.locator("#history .lib-version").allTextContents();
      return list.length > 1 && list;
    });
    // Removed, as Manage Symbol Libraries does
    await saveMine({}, [MINE]);
    const gone = await until(async () => /library was removed/.test(await mine.page.textContent("#placeholder")), 20000);
    await mine.page.screenshot({ path: join(out, "own-removed.png") });
    await sleep(WRITE_AFTER_MS + 2000);
    const stays = (await myFile()) === "";
    await mine.page.close();
    step("U3 a new version of its file comes into the open document, and History has both; removed, the page says so", {
      saved: status === 200,
      taken,
      history: !!versions,
      gone,
      stays,
    }, { status, versions });
  }

  // T11 a viewer
  if (runs("T11")) {
    const vera = testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" });
    const ctx = await viewer(vera);
    const p = await openLibrary("Vera", { ctx });
    await pick(p, dual);
    const controls = await ev(p, () => ({ badge: !document.getElementById("view-only").hidden, add: document.getElementById("part-new").hidden, undo: document.getElementById("undo").hidden, actions: [...document.querySelectorAll("#part-info .lib-actions button")].map((b) => b.textContent).join(), draw: document.getElementById("canvas-draw").hidden }));
    // The pins are there to look at
    await pick(p, "Pins");
    await pickPin(p, "Pins", "1");
    const looks = await until(async () => /Pin Number/.test(await p.page.textContent("#item-info")), 10000);
    const entries = await ev(p, () => [...document.querySelectorAll("#item-info input")].every((e) => e.readOnly) && !document.querySelector("#item-info .props-actions"));
    await p.page.keyboard.press("Delete");
    await p.page.click(toolButton("Pin Table…"));
    await opened(p, TABLE);
    const table = await ev(p, () => ({ rows: document.querySelectorAll("#pin-table tbody tr").length, buttons: document.querySelectorAll("#pin-table .props-actions button").length, ok: document.querySelector("#pin-table [type=submit]").textContent }));
    await p.page.locator(TABLE).screenshot({ path: join(out, "pin-table-viewer.png") });
    await p.page.click(`${TABLE} [type=submit]`);
    await shut(p, TABLE);
    // Symbol Properties, to look at
    await openProps(p, "Fields");
    const looked = await ev(p, (q) => ({ open: [...document.querySelectorAll(`${q} .dlg-stack .dlg-stack :is(input, button)`)].filter((e) => !e.disabled).length, ok: document.querySelector(`${q} [type=submit]`).textContent }), SYMBOL);
    await props(p).screenshot({ path: join(out, "symbol-properties-viewer.png") });
    await okProps(p);
    await pick(p, dual);
    const before = await listed(alice);
    const edit = await ev(p, () => window.sharedcopperLibrary.editor.edit({ op: "delete", kiid: window.sharedcopperLibrary.editor.current.kiid }));
    // Past the page's own checks: the server must refuse too
    const socket = await ev(p, (doc) =>
      new Promise((resolve) => {
        const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/collab`);
        const got = [];
        const row = window.sharedcopperLibrary.editor.current.kiid;
        ws.onopen = () => ws.send(JSON.stringify({ t: "hello", doc, clientId: crypto.randomUUID(), name: "Vera", color: "#888888" }));
        ws.onmessage = (m) => {
          const msg = JSON.parse(m.data);
          got.push(msg.t);
          if (msg.t === "welcome") ws.send(JSON.stringify({ t: "ops", gid: crypto.randomUUID(), baseSeq: msg.seq, ops: [{ kind: "remove", kiid: row }], sentAt: Date.now() }));
          if (msg.t === "reject") ws.close();
        };
        ws.onclose = () => resolve(got);
        setTimeout(() => ws.close(), 10000);
      }), `lib:${projectId}/${LIBRARY}`);
    const bad = await upload({ [LIBRARY]: library(STYLES) }, [], { headers: { cookie: vera.cookie } });
    await ctx.close();
    step("T11 a viewer sees the library and can't change it: in the page, through the socket, or with a file", {
      badge: controls.badge,
      controls: controls.add && controls.undo && controls.draw && controls.actions === LOOKS,
      pins: looks === true && entries && table.rows > 0 && table.buttons === 0 && table.ok === "Done" && (await numbers(alice, "Pins")) === "1,2,3",
      properties: looked.open === 0 && looked.ok === "Done",
      edit: /read-only/.test(edit),
      socket: socket.includes("welcome") && socket.includes("reject"),
      upload: bad.status === 403,
      unchanged: (await listed(alice)).join() === before.join(),
      converged: await converge([alice, bob]),
    }, { controls, looks, entries, table, looked, edit, socket, status: bad.status });
  }

  // T12 KiCad's own
  if (runs("T12")) {
    const root = libraryUrl.slice(0, libraryUrl.indexOf("/-/"));
    const p = await openLibrary("Alice", { ctx: aliceCtx, url: `${root}/-/symbols?kicad=Device&symbol=R` });
    const at = await shown(p);
    const r = await picture(p);
    const count = (await listed(p)).length;
    await pick(p, "C");
    const c = await picture(p);
    const controls = await ev(p, () => ({ badge: document.getElementById("official").hidden ? "" : document.getElementById("official").textContent, add: document.getElementById("part-new").hidden, actions: [...document.querySelectorAll("#part-info .lib-actions button")].map((b) => b.textContent).join(), history: document.getElementById("history").hidden }));
    await p.page.screenshot({ path: join(out, "kicad.png") });
    await p.page.close();
    const missing = watch("Alice (missing)", await aliceCtx.newPage());
    const says = async (url) => {
      await missing.page.goto(`${base}${url}`);
      await missing.page.waitForFunction(() => /Couldn't open/.test(document.getElementById("placeholder")?.textContent), null, { timeout: 60000 });
      return missing.page.textContent("#placeholder");
    };
    const noKicad = await says(`${root}/-/symbols?kicad=NoSuch`);
    await missing.page.screenshot({ path: join(out, "missing.png") });
    const noFile = await aliceCtx.request.get(`${base}${root}/-/symbols/libs/NoSuch.kicad_sym`);
    await missing.page.close();
    step("T12 KiCad's Device opens to look at: read-only, drawn; a library that isn't there says so", {
      at: at === "R",
      count: count > 100,
      drawn: r !== c,
      controls: /read-only/.test(controls.badge) && controls.add && controls.actions === LOOKS && controls.history,
      noKicad: /no symbol library named NoSuch/.test(noKicad),
      noFile: noFile.status() === 404,
    }, { at, count, controls, noKicad, noFile: noFile.status() });
  }

  // T13 phone width
  if (runs("T13")) {
    const phone = await openLibrary("Alice", { url: `${libraryUrl}?symbol=${dual}`, context: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } });
    const fit = await ev(phone, () => {
      const canvas = document.getElementById("canvas").getBoundingClientRect();
      const cut = [...document.querySelectorAll("header button, header a, #part-new, #part-filter, #canvas-bar button, #canvas-draw button, #canvas-tools button, #part-paste, #part-info button")]
        .filter((e) => e.offsetParent && (e.getBoundingClientRect().right > innerWidth + 1 || e.getBoundingClientRect().left < -1))
        .map((e) => e.id || e.textContent);
      return { scroll: document.documentElement.scrollWidth, width: innerWidth, canvas: [canvas.width, canvas.height], cut };
    });
    await phone.page.screenshot({ path: join(out, "phone.png"), fullPage: true });
    await row(phone, "TwoStyles").scrollIntoViewIfNeeded();
    await row(phone, "TwoStyles").tap();
    const picked = await until(async () => (await shown(phone)) === "TwoStyles", 15000);
    // The dialogs at this width
    const width = async (id) => {
      await opened(phone, id);
      const box = await ev(phone, (q) => {
        const d = document.querySelector(q);
        const r = d.getBoundingClientRect();
        const cut = [...d.querySelectorAll("button, input")]
          .filter((e) => e.offsetParent && !e.closest(".ft-scroll") && (e.getBoundingClientRect().right > innerWidth + 1 || e.getBoundingClientRect().left < -1))
          .map((e) => e.textContent || e.ariaLabel || e.id);
        return { left: r.left, right: r.right, cut };
      }, id);
      await phone.page.screenshot({ path: join(out, `phone-${id.slice(1)}.png`) });
      await ev(phone, (q) => document.querySelector(q).close("cancel"), id);
      await shut(phone, id);
      return box;
    };
    await row(phone, "Pins").scrollIntoViewIfNeeded();
    await row(phone, "Pins").tap();
    await until(async () => (await shown(phone)) === "Pins", 15000);
    await ev(phone, () => window.sharedcopperLibrary.view.drawn());
    await phone.page.locator(toolButton("Pin Table…")).tap();
    const table = await width(TABLE);
    await phone.page.locator("#canvas").scrollIntoViewIfNeeded();
    const c = await at(phone, ...middle(await pinIn(phone, "Pins", "1")));
    await phone.page.touchscreen.tap(c.x, c.y);
    const tapped = await selects(phone, 1);
    await phone.page.locator('#item-info button:text-is("Pin Properties…")').tap();
    const properties = await width(PIN);
    await phone.page.locator('#part-info button:text-is("Symbol Properties…")').tap();
    const symbol = await width(SYMBOL);
    await phone.ctx.close();
    step("T13 phone width: nothing is cut off, the canvas has room, and a tap picks a symbol", {
      scroll: fit.scroll <= fit.width + 1,
      canvas: fit.canvas[0] >= 300 && fit.canvas[1] >= 200,
      cut: fit.cut.length === 0,
      picked,
      tapped,
      dialogs: [table, properties, symbol].every((b) => b.left >= -1 && b.right <= fit.width + 1 && !b.cut.length),
    }, { ...fit, table, properties, symbol });
  }

  // T14 the library gone
  if (runs("T14")) {
    const sent = await upload({}, [LIBRARY]);
    const says = await Promise.all([alice, bob].map((p) => until(async () => /removed from the project/.test(await p.page.textContent("#placeholder")) && p.page.locator("#placeholder").isVisible(), 20000)));
    const editable = await ev(alice, () => window.sharedcopperLibrary.editor.editable);
    await alice.page.screenshot({ path: join(out, "deleted.png") });
    await sleep(WRITE_AFTER_MS + 2000);
    step("T14 the library deleted from the project: the open pages say so and stop editing, and it doesn't come back", {
      sent: sent.status === 200,
      says: says.every((s) => s === true),
      stopped: editable === false,
      stays: !(await api("")).files.some((f) => f.path === LIBRARY),
    }, { status: sent.status, body: sent.body, says, editable });
  }
  step("no page had an uncaught error", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  step("exception", { none: false }, { error: String(e?.stack || e), pageErrors });
  for (const [i, p] of browser.contexts().flatMap((c) => c.pages()).entries()) await p.screenshot({ path: join(out, `error-${i}.png`) }).catch(() => {});
}

/** A browser context signed in as @a account (a role signedIn() doesn't make). */
function viewer(account) {
  const cookies = account.cookie.split(/;\s*/).map((c) => {
    const eq = c.indexOf("=");
    return { name: c.slice(0, eq), value: c.slice(eq + 1), domain: "127.0.0.1", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" };
  });
  return browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1, storageState: { cookies, origins: [] } });
}

result.logs = logs.slice(0, 200);
result.serverLog = serverLog.join("").split("\n").slice(-120);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
await browser.close();
server.kill("SIGTERM");
const failed = result.steps.filter((s) => !s.ok);
console.error(`${result.steps.length - failed.length}/${result.steps.length} steps passed (${renderer})`);
process.exit(failed.length ? 1 : 0);
