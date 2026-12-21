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
//   T11 Vera sees it all and can change nothing, in the page or through the socket
//   T12 one of KiCad's own libraries: read-only; a library that isn't there says so
//   T13 phone width (390 px)
//   T14 the library deleted from the project: the open pages say so
//
//   node library-editor.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --fplib <dir> --symlib <dir>
//                           --app <dist> --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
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
const dialog = "#lib-part-dialog";
async function fill(p, label, value) {
  await p.page.locator(`${dialog} label.field`, { hasText: label }).locator("input").fill(value);
}
const submit = (p) => p.page.click(`${dialog} button[type=submit]`);
const closed = (p) => p.page.waitForSelector(dialog, { state: "detached", timeout: 30000 });
const status = (p) => p.page.textContent("#status");
const settled = (p) => ev(p, () => window.sharedcopperLibrary.session.settled(20000));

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
  {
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
  {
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
  {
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
  {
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
  {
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
  {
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
  {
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
  {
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

  // T11 a viewer
  {
    const vera = testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" });
    const ctx = await viewer(vera);
    const p = await openLibrary("Vera", { ctx });
    await pick(p, "Dual");
    const controls = await ev(p, () => ({ badge: !document.getElementById("view-only").hidden, add: document.getElementById("part-new").hidden, undo: document.getElementById("undo").hidden, actions: document.querySelectorAll("#part-info .lib-actions").length }));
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
      controls: controls.add && controls.undo && controls.actions === 0,
      edit: /read-only/.test(edit),
      socket: socket.includes("welcome") && socket.includes("reject"),
      upload: bad.status === 403,
      unchanged: (await listed(alice)).join() === before.join(),
      converged: await converge([alice, bob]),
    }, { controls, edit, socket, status: bad.status });
  }

  // T12 KiCad's own
  {
    const root = libraryUrl.slice(0, libraryUrl.indexOf("/-/"));
    const p = await openLibrary("Alice", { ctx: aliceCtx, url: `${root}/-/symbols?kicad=Device&symbol=R` });
    const at = await shown(p);
    const r = await picture(p);
    const count = (await listed(p)).length;
    await pick(p, "C");
    const c = await picture(p);
    const controls = await ev(p, () => ({ badge: document.getElementById("official").hidden ? "" : document.getElementById("official").textContent, add: document.getElementById("part-new").hidden, actions: document.querySelectorAll("#part-info .lib-actions").length, history: document.getElementById("history").hidden }));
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
      controls: /read-only/.test(controls.badge) && controls.add && controls.actions === 0 && controls.history,
      noKicad: /no symbol library named NoSuch/.test(noKicad),
      noFile: noFile.status() === 404,
    }, { at, count, controls, noKicad, noFile: noFile.status() });
  }

  // T13 phone width
  {
    const phone = await openLibrary("Alice", { url: `${libraryUrl}?symbol=Dual`, context: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } });
    const fit = await ev(phone, () => {
      const canvas = document.getElementById("canvas").getBoundingClientRect();
      const cut = [...document.querySelectorAll("header button, header a, #part-new, #part-filter, #canvas-bar button, #part-info button")]
        .filter((e) => e.offsetParent && (e.getBoundingClientRect().right > innerWidth + 1 || e.getBoundingClientRect().left < -1))
        .map((e) => e.id || e.textContent);
      return { scroll: document.documentElement.scrollWidth, width: innerWidth, canvas: [canvas.width, canvas.height], cut };
    });
    await phone.page.screenshot({ path: join(out, "phone.png"), fullPage: true });
    await row(phone, "TwoStyles").scrollIntoViewIfNeeded();
    await row(phone, "TwoStyles").tap();
    const picked = await until(async () => (await shown(phone)) === "TwoStyles", 15000);
    await phone.ctx.close();
    step("T13 phone width: nothing is cut off, the canvas has room, and a tap picks a symbol", {
      scroll: fit.scroll <= fit.width + 1,
      canvas: fit.canvas[0] >= 300 && fit.canvas[1] >= 200,
      cut: fit.cut.length === 0,
      picked,
    }, fit);
  }

  // T14 the library gone
  {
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
