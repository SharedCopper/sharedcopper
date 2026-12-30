// SPDX-License-Identifier: AGPL-3.0-or-later
// M12 a end to end: Manage Symbol Libraries and Manage Footprint Libraries (app/src/collab/library-tables-dialog.ts)
// with the document server (data dir) and headless Chromium pages (Alice, Bob; Vera may only view) on one project
// (KiCad's complex_hierarchy demo, which has a library of its own).
//   T1  Alice adds a footprint library folder to the project: one import (the library's files and the table's row);
//       nobody's page reloads
//   T2  Bob uses it at once: the board's chooser lists it (marked), it places, and Assign Footprints has it
//   T3  Alice adds a symbol library; Bob's chooser finds its symbol, and placing it converges
//   T4  both edit the table: the second save is refused and saves nothing; loading the new version, then saving, and
//       saving over it
//   T5  what the dialog refuses: a library KiCad can't read, a nickname used twice; rows naming something outside the
//       project (a path, "..", a URL) say so and are no library, and nothing is fetched from elsewhere
//   T6  Alice's own library: in her chooser (marked), in her other tab, not in Bob's; a symbol placed from it is in
//       Bob's schematic, and his Update Symbols from Library says the library isn't in his tables
//   T7  precedence: the project's library of the same name is used, and one turned off hides Alice's
//   T8  one of KiCad's libraries turned off, for Alice only
//   T9  Vera sees the project's table and can't change it, or save through the API
//   T10 removing a library with its files; the project's download has the table and the libraries
//   T11 phone width (390 px): the dialog fits
//   T12 a board without a project (the smaller core, kicad-web-board): Alice's own footprint library and KiCad's
//   T13 a design block library: added to the project as a folder, its blocks known to Bob at once; its sheets aren't the
//       project's; one of Alice's own; both in their tables, and the project's in the download
//   T14 a package from KiCad's catalog (a catalog of the test's): its symbols and footprints go into the project in one
//       import, called PCM_<name> as KiCad calls them; then into Alice's own; a file KiCad can't read, and the width of a
//       phone
// Then the project downloaded for KiCad 10.0 is written to <out>/kicad10/ for scripts/compare/sch-v10-check.sh.
//
//   node library-tables.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --fplib <dir> --symlib <dir>
//                           --app <dist> --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { fakeCatalog } from "./fake-catalog.mjs";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { TEST_ORG, signedIn, testAccount, withTestAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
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

// ---- The libraries added: each has one symbol or footprint X, `width` telling them apart
const symbolLib = (width, name = "X", fp = "") => `(kicad_symbol_lib (version 20241209) (generator "kicad_symbol_editor") (generator_version "9.0")
  (symbol "${name}" (exclude_from_sim no) (in_bom yes) (on_board yes)
    (property "Reference" "U" (at 0 5.08 0) (effects (font (size 1.27 1.27))))
    (property "Value" "${name}" (at 0 -5.08 0) (effects (font (size 1.27 1.27))))
    (property "Footprint" "${fp}" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
    (property "Datasheet" "" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
    (property "Description" "library test part ${width}" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))
    (symbol "${name}_0_1" (rectangle (start 0 0) (end ${width * 2.54} 2.54) (stroke (width 0) (type default)) (fill (type none))))
    (symbol "${name}_1_1" (pin passive line (at -2.54 0 0) (length 2.54) (name "A" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27))))))
    (embedded_fonts no)))
`;
const footprint = (width, more = "") => `(footprint "X" (version 20241229) (generator "pcbnew") (generator_version "9.0") (layer "F.Cu")
  (descr "library test part ${width}") (attr smd)
  (property "Reference" "REF**" (at 0 -2 0) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))
  (property "Value" "X" (at 0 2 0) (layer "F.Fab") (effects (font (size 1 1) (thickness 0.15))))
  (pad "1" smd rect (at 0 0) (size ${width} 1) (layers "F.Cu" "F.Mask" "F.Paste"))${more})
`;
const libraries = join(out, "libraries");
await mkdir(join(libraries, "Parts.pretty"), { recursive: true });
await writeFile(join(libraries, "Parts.pretty", "X.kicad_mod"), footprint(3));
// A design block library: one block with a sheet, and what it says about itself
const blockSheet = `(kicad_sch (version 20250114) (generator "eeschema") (generator_version "9.0") (uuid "00000000-0000-4000-8000-000000000b10") (paper "A4") (lib_symbols) (embedded_fonts no))\n`;
const blockFiles = (name) => ({ [`${name}.kicad_sch`]: blockSheet, [`${name}.json`]: JSON.stringify({ description: `block ${name}`, keywords: "test", fields: { Vout: "5V" } }) });
for (const [lib, block] of [["Blocks", "Filter"], ["Own blocks", "Mine"]]) {
  const dir = join(libraries, `${lib}.kicad_blocks`, `${block}.kicad_block`);
  await mkdir(dir, { recursive: true });
  for (const [n, text] of Object.entries(blockFiles(block))) await writeFile(join(dir, n), text);
}
const symFile = (name, text) => ({ name, mimeType: "application/octet-stream", buffer: Buffer.from(text) });

// KiCad's catalog: a package with both kinds, one that has a file KiCad can't read, and one that's no library
const MODEL = "3dmodels/com_example_sensors/Sensors.3dshapes/X.wrl";
const TRIANGLE = `#VRML V2.0 utf8
Shape { appearance Appearance { material Material { diffuseColor 0.8 0.2 0.2 } }
  geometry IndexedFaceSet { coord Coordinate { point [ 0 0 0, 1 0 0, 0 1 0.5 ] } coordIndex [ 0, 1, 2, -1 ] } }
`;
const bytes = (s) => new TextEncoder().encode(s);
const catalog = await fakeCatalog([
  {
    identifier: "com.example.sensors",
    type: "library",
    name: "Example Sensors",
    description: "Sensors for the test",
    zip: zipSync({
      "metadata.json": bytes("{}"),
      "symbols/Sensors.kicad_sym": bytes(symbolLib(7, "CatalogSensor", "PCM_Sensors:X")),
      "footprints/Sensors.pretty/X.kicad_mod": bytes(footprint(7, `\n  (model "\${KICAD9_3RD_PARTY}/${MODEL}" (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0)))`)),
      "3dmodels/Sensors.3dshapes/X.wrl": bytes(TRIANGLE),
    }),
  },
  { identifier: "com.example.broken", type: "library", name: "Broken Parts", description: "It can't be read", zip: zipSync({ "symbols/Broken.kicad_sym": bytes("(kicad_symbol_lib (version") }) },
  { identifier: "com.example.theme", type: "colortheme", name: "Some Theme", zip: zipSync({ "colors/some.json": bytes("{}") }) },
]);

const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--fplib", opt("fplib"), "--symlib", opt("symlib"), "--app", opt("app"), "--port", String(port), "--data", dataDir, "--catalog", catalog.url]),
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
/** A step passes when every named check is exactly true. */
const step = (name, checks, info = {}) => {
  const failed = Object.entries(checks).filter(([, v]) => v !== true).map(([k]) => k);
  result.steps.push({ name, ok: !failed.length, failed, ...info });
  console.error(`${failed.length ? "FAIL" : "ok  "} ${name}${failed.length ? ` [${failed.join(", ")}] ${JSON.stringify(info).slice(0, 2500)}` : ""}`);
};
const logs = [];
/** Requests to anywhere but the test's server. */
const elsewhere = [];
let projectId = "", projectUrl = "", boardId = "";

async function open(name, o = {}) {
  const ctx = o.ctx ?? (await browser.newContext(signedIn({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1, ...o.context }, name)));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${name} ${m.type()}: ${m.text()}`));
  page.on("request", (r) => /^https?:/.test(r.url()) && !r.url().startsWith(base) && elsewhere.push(r.url()));
  await page.goto(`${base}${projectUrl}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session && window.sharedcopper.collab?.session, null, { timeout: 180000 });
  const drawn = await page.evaluate(() => window.sharedcopper.rendererInfo());
  if (drawn?.renderer !== renderer) throw new Error(`${name}: asked for ${renderer}, drawn with ${JSON.stringify(drawn)}`);
  await page.evaluate(() => (window.__same = true)); // (gone after a reload)
  return { ctx, page, name };
}
const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const schServer = async () => (await fetch(`${base}/api/projects/${projectId}/schematic`)).json();
const info = async () => (await fetch(`${base}/api/projects/${projectId}`)).json();
const paths = async () => (await info()).files.map((f) => f.path);
const tableOf = async (file) => (await fetch(`${base}/api/projects/${projectId}/files/${file}`)).text();
const imports = async () => (await (await fetch(`${base}/api/projects/${projectId}/imports`)).json()).length;
const reloaded = async (...pages) => (await Promise.all(pages.map((p) => ev(p, () => window.__same !== true)))).some(Boolean);

async function converge(pages) {
  let last = null;
  for (const t = Date.now(); Date.now() - t < 30000; ) {
    await Promise.all(pages.map((p) => ev(p, () => Promise.all([window.sharedcopper.project.session.settled(20000), window.sharedcopper.collab.session.settled(20000)]))));
    const i = await info();
    const seqs = await Promise.all(pages.map((p) => ev(p, () => [window.sharedcopper.project.session.serverSeq, window.sharedcopper.collab.session.serverSeq])));
    last = { schSeq: i.schSeq, boardSeq: i.seq, seqs };
    if (seqs.every(([s, b]) => s === i.schSeq && b === i.seq)) {
      const srv = await schServer();
      const sheets = await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.project.save())));
      const boards = await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.boardHash())));
      if (sheets.every((f) => JSON.stringify(f) === JSON.stringify(srv.files)) && boards.every((h) => JSON.stringify(h) === JSON.stringify(boards[0]))) return true;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  result.diverged = last;
  return false;
}

// ---- The dialog
const dlg = (kind) => `#${kind}-libraries-dialog`;
const NOUN = { symbol: "Symbol", footprint: "Footprint", block: "Design Block" };
async function manage(p, kind) {
  await p.page.click("#doc-menu-btn");
  await p.page.click(`[role="menuitem"]:has-text("Manage ${NOUN[kind]} Libraries")`);
  // (a project without design block libraries has no rows)
  await p.page.waitForSelector(`${dlg(kind)}[open] ${kind === "block" ? ".lib-bar" : ".lib-row"}`, { timeout: 60000 });
}
const tab = (p, kind, side) => p.page.click(`${dlg(kind)} [role=radio][data-value=${side}]`);
const save = (p, kind) => p.page.click(`${dlg(kind)} button[type=submit]`);
const closed = (p, kind) => p.page.waitForSelector(`${dlg(kind)}:not([open])`, { state: "attached", timeout: 30000 });
const cancel = async (p, kind) => {
  await p.page.click(`${dlg(kind)} button:text-is("Cancel")`);
  await closed(p, kind);
};
/** Rows as shown: nickname, path, what is under it. */
const rows = (p, kind) =>
  ev(p, (d) => [...document.querySelectorAll(`${d} .lib-row[data-row]`)].map((r) => ({
    nickname: r.querySelector(".lib-nickname input").value,
    uri: r.querySelector(".lib-uri input").value,
    state: r.querySelector(".lib-state").textContent,
    enabled: r.querySelector("[role=switch]").getAttribute("aria-checked") === "true",
  })), dlg(kind));
/** Wait for the row of @a nickname, and for what's under it to match. */
const rowState = async (p, kind, nickname, re) => {
  await p.page.waitForFunction(([d, n, src]) => [...document.querySelectorAll(`${d} .lib-row[data-row]`)].some((r) => r.querySelector(".lib-nickname input").value === n && new RegExp(src).test(r.querySelector(".lib-state").textContent)), [dlg(kind), nickname, re.source], { timeout: 30000 });
};
const rowOf = (p, kind, i) => p.page.locator(`${dlg(kind)} .lib-row[data-row="${i}"]`);
const errorOf = (p, kind) => p.page.locator(`${dlg(kind)} .dlg-error`).textContent();
const addSymbols = (p, files) => p.page.locator(`${dlg("symbol")} input[type=file]:not([webkitdirectory])`).setInputFiles(files);
const emptyRow = async (p, kind, nickname, uri) => {
  await p.page.click(`${dlg(kind)} button:text-is("Add Empty Row")`);
  const row = p.page.locator(`${dlg(kind)} .lib-row[data-row]`).last();
  await row.locator(".lib-nickname input").fill(nickname);
  await row.locator(".lib-uri input").fill(uri);
};

// ---- The choosers
/** What the symbol chooser lists for @a query, opened and cancelled as a user does. */
async function symbolsFor(p, query) {
  await ev(p, () => {
    window.__pick = window.sharedcopper.project.chooser.choose(false);
  });
  await p.page.waitForSelector("#sch-symbol-chooser[open]", { timeout: 60000 });
  await p.page.fill("#sch-symbol-chooser input[type=search]", query);
  await p.page.waitForTimeout(350); // (the search runs after a pause in typing)
  const listed = await ev(p, () => [...document.querySelectorAll("#sch-symbol-chooser [role=option] .sym-name")].map((e) => e.textContent));
  await p.page.click('#sch-symbol-chooser button:text-is("Cancel")'); // (Escape first clears the search)
  await p.page.waitForSelector("#sch-symbol-chooser:not([open])", { state: "attached" });
  return listed;
}
/** Place lib:name at (x, y) nm, as the chooser and a click do; the library symbol's description it shows. */
async function placeSymbol(p, lib, name, x, y) {
  await ev(p, () => window.sharedcopper.project.setMode("sch"));
  await p.page.hover("#sch-canvas");
  await p.page.keyboard.press("a");
  await p.page.waitForSelector("#sch-symbol-chooser[open]", { timeout: 60000 });
  await ev(p, ([l, n]) => window.sharedcopper.project.chooser.pick(l, n), [lib, name]);
  const shown = await p.page.locator("#sch-symbol-chooser .fp-info").textContent();
  await p.page.click("#sch-symbol-chooser button[type=submit]");
  await p.page.waitForFunction(() => window.sharedcopper.project.drawing.state.placing, null, { timeout: 15000 });
  const seq = await ev(p, () => window.sharedcopper.project.session.serverSeq);
  const at = await ev(p, ([wx, wy]) => {
    const c = window.sharedcopper.project.pane.view.worldToCss(wx, wy);
    const r = document.getElementById("sch-canvas").getBoundingClientRect();
    return { x: r.left + c.x, y: r.top + c.y };
  }, [x, y]);
  await p.page.mouse.move(at.x, at.y);
  await p.page.mouse.click(at.x, at.y);
  await p.page.waitForFunction((s) => window.sharedcopper.project.session.serverSeq > s, seq, { timeout: 30000 });
  await p.page.keyboard.press("Escape");
  await p.page.keyboard.press("Escape");
  return shown;
}
const placedLibs = (p) => ev(p, async () => Object.values(await window.sharedcopper.project.save()).flatMap((t) => [...t.matchAll(/\(lib_id "([^"]+)"\)/g)].map((m) => m[1])));

try {
  const files = await walk(join(opt("demos"), PROJECT));
  const form = new FormData();
  form.append("zip", new Blob([zipSync(Object.fromEntries(Object.entries(files).map(([p, d]) => [`${PROJECT}/${p}`, d])))]), `${PROJECT}.zip`);
  form.append("by", "Alice");
  form.set("org", TEST_ORG);
  const up = await fetch(`${base}/api/projects`, { method: "POST", body: form });
  const meta = await up.json();
  if (!up.ok) throw new Error(`upload failed: ${JSON.stringify(meta)}`);
  projectId = meta.id;
  projectUrl = meta.url;
  boardId = meta.board;

  const [alice, bob] = await Promise.all([open("Alice"), open("Bob")]);

  // T1 a footprint library folder into the project
  {
    await manage(alice, "footprint");
    const before = await rows(alice, "footprint");
    await alice.page.locator(`${dlg("footprint")} input[webkitdirectory]`).setInputFiles(join(libraries, "Parts.pretty"));
    await rowState(alice, "footprint", "Parts", /Uploads when you save/);
    await alice.page.locator(dlg("footprint")).screenshot({ path: join(out, "dialog-footprint.png") });
    const n0 = await imports();
    await save(alice, "footprint");
    await closed(alice, "footprint");
    await bob.page.waitForFunction(() => /updated the project's libraries/.test(document.getElementById("status")?.textContent ?? "") || window.__same !== true, null, { timeout: 30000 });
    const table = await tableOf("fp-lib-table");
    step("T1 a footprint library added to the project: one import, its files and its row; nobody's page reloads", {
      own: before.length === 1 && before[0].nickname === PROJECT && before[0].state === "",
      files: (await paths()).includes("libs/Parts.pretty/X.kicad_mod"),
      row: /\(name "Parts"\)\s*\(type "KiCad"\)\s*\(uri "\$\{KIPRJMOD\}\/libs\/Parts\.pretty"\)/.test(table),
      kept: table.includes(`(name "${PROJECT}")`),
      oneImport: (await imports()) === n0 + 1,
      noReload: !(await reloaded(alice, bob)),
    }, { before, table });
  }

  // T2 Bob uses it
  {
    await ev(bob, () => document.getElementById("add-footprint").click());
    await bob.page.waitForFunction(() => document.getElementById("fp-chooser").open, null, { timeout: 60000 });
    await bob.page.fill("#fp-search", "Parts:X");
    await bob.page.waitForFunction(() => !!document.querySelector('#fp-results [data-id="Parts:X"]'), null, { timeout: 5000 });
    const text = await ev(bob, () => document.querySelector('#fp-results [data-id="Parts:X"] .sym-name').textContent);
    await bob.page.click('#fp-results [data-id="Parts:X"]');
    await bob.page.waitForFunction(() => document.getElementById("fp-info").textContent.includes("library test part 3"), null, { timeout: 30000 });
    await bob.page.click("#fp-ok");
    await bob.page.waitForFunction(() => !!window.sharedcopper.collab.placeTool.pending);
    const placed = await ev(bob, () => window.sharedcopper.collab.placeTool.placeAt({ x: 250e6, y: 40e6 }).then((r) => r?.ok));
    const converged = await converge([alice, bob]);
    const libId = await ev(alice, () => window.sharedcopper.collab.footprintInfo("REF**").then((f) => f?.libId));
    await ev(bob, () => window.sharedcopper.project.setMode("sch"));
    await bob.page.locator('#sch-draw [data-action="assignFootprints"]').click();
    await bob.page.waitForFunction(() => window.sharedcopper.project.footprints.list?.ok, null, { timeout: 90000 });
    const lib = await ev(bob, () => window.sharedcopper.project.footprints.list.libraries.find((l) => l.nickname === "Parts"));
    await ev(bob, () => window.sharedcopper.project.footprints.hide());
    step("T2 Bob uses it at once: the chooser lists it (marked) and places it; Assign Footprints has it", {
      marked: text === "Parts:X · project",
      placed: placed === true,
      converged,
      libId: libId === "Parts:X",
      assign: lib?.scope === "project",
    }, { text, libId, lib });
  }

  // T3 a symbol library
  {
    await manage(alice, "symbol");
    await addSymbols(alice, [symFile("Parts.kicad_sym", symbolLib(3))]);
    await rowState(alice, "symbol", "Parts", /Uploads when you save/);
    const v = await ev(bob, () => window.sharedcopper.project.libraries.version);
    await save(alice, "symbol");
    await closed(alice, "symbol");
    await bob.page.waitForFunction((x) => window.sharedcopper.project.libraries.version > x, v, { timeout: 30000 });
    const listed = await symbolsFor(bob, "library test part");
    const shown = await placeSymbol(bob, "Parts", "X", 40e6, 40e6);
    const converged = await converge([alice, bob]);
    step("T3 a symbol library added: Bob's chooser finds its symbol; placing it converges", {
      listed: listed.length === 1 && listed[0] === "Parts:X · project",
      shown: shown.includes("library test part 3"),
      converged,
      placed: (await placedLibs(alice)).includes("Parts:X"),
      noReload: !(await reloaded(alice, bob)),
    }, { listed, shown });
  }

  // T4 both edit the table
  {
    await Promise.all([manage(alice, "symbol"), manage(bob, "symbol")]);
    const at = (await rows(alice, "symbol")).findIndex((r) => r.nickname === "Parts");
    // (Bob has an edit of his own, so Alice's save doesn't replace what he is looking at)
    await rowOf(bob, "symbol", at).locator(".lib-more summary").click();
    await rowOf(bob, "symbol", at).locator(".lib-descr input").fill("Bob's note");
    await rowOf(alice, "symbol", at).locator(".lib-more summary").click();
    await rowOf(alice, "symbol", at).locator(".lib-descr input").fill("Alice's note");
    await save(alice, "symbol");
    await closed(alice, "symbol");
    const n0 = await imports();
    await save(bob, "symbol");
    await bob.page.waitForSelector(`${dlg("symbol")} .dlg-confirm:not([hidden])`, { timeout: 30000 });
    const refused = (await imports()) === n0 && (await tableOf("sym-lib-table")).includes("Alice's note");
    const saveOff = () => bob.page.locator(`${dlg("symbol")} button[type=submit]`).isDisabled();
    const waits = await saveOff();
    await bob.page.locator(dlg("symbol")).screenshot({ path: join(out, "conflict.png") });
    await bob.page.click(`${dlg("symbol")} button:text-is("Discard Mine and Load")`);
    await bob.page.waitForFunction(([d, i]) => document.querySelector(`${d} [data-row="${i}"] .lib-descr input`)?.value === "Alice's note", [dlg("symbol"), at], { timeout: 30000 });
    const saves = !(await saveOff());
    await rowOf(bob, "symbol", at).locator(".lib-more summary").click();
    await rowOf(bob, "symbol", at).locator(".lib-descr input").fill("Bob's second note");
    await save(bob, "symbol");
    await closed(bob, "symbol");
    const second = (await tableOf("sym-lib-table")).includes("Bob's second note");
    // Saving over it
    await Promise.all([manage(alice, "symbol"), manage(bob, "symbol")]);
    await rowOf(bob, "symbol", at).locator(".lib-more summary").click();
    await rowOf(bob, "symbol", at).locator(".lib-descr input").fill("Bob's third note");
    await rowOf(alice, "symbol", at).locator(".lib-more summary").click();
    await rowOf(alice, "symbol", at).locator(".lib-descr input").fill("Alice's third note");
    await save(alice, "symbol");
    await closed(alice, "symbol");
    await save(bob, "symbol");
    await bob.page.waitForSelector(`${dlg("symbol")} .dlg-confirm:not([hidden])`, { timeout: 30000 });
    await bob.page.click(`${dlg("symbol")} button:text-is("Overwrite with Mine")`);
    await closed(bob, "symbol");
    const third = await tableOf("sym-lib-table");
    step("T4 both edit the table: the second save is refused and saves nothing; the new version, then a save; a save over it", {
      refused,
      saveWaits: waits && saves,
      second,
      third: third.includes("Bob's third note") && !third.includes("Alice's third note"),
    }, { third });
  }

  // T5 what is refused
  {
    await manage(alice, "symbol");
    const n0 = await imports();
    const count = (await rows(alice, "symbol")).length;
    await addSymbols(alice, [symFile("Broken.kicad_sym", "(kicad_symbol_lib (version 20241209) (symbol ")]);
    await alice.page.waitForFunction((d) => document.querySelector(`${d} .dlg-error`).textContent !== "", dlg("symbol"), { timeout: 30000 });
    const broken = await errorOf(alice, "symbol");
    const notAdded = (await rows(alice, "symbol")).length === count;
    const outside = ["/etc/passwd", "${KIPRJMOD}/../other/Secret.kicad_sym", "https://example.com/Secret.kicad_sym", "${KICAD10_SYMBOL_DIR}/../../etc/Secret.kicad_sym", "file:///etc/passwd"];
    for (const [i, uri] of outside.entries()) await emptyRow(alice, "symbol", `Out${i}`, uri);
    // (a new row first says it has no path: what the path names comes a moment after it's typed)
    for (const i of outside.keys()) await rowState(alice, "symbol", `Out${i}`, /^(?!Enter a path)./);
    const states = (await rows(alice, "symbol")).filter((r) => /^Out/.test(r.nickname)).map((r) => r.state);
    await alice.page.locator(dlg("symbol")).screenshot({ path: join(out, "outside.png") });
    await emptyRow(alice, "symbol", "Parts", "${KIPRJMOD}/libs/Parts.kicad_sym");
    await save(alice, "symbol");
    await alice.page.waitForFunction((d) => /Parts/.test(document.querySelector(`${d} .dlg-error`).textContent), dlg("symbol"), { timeout: 30000 });
    const twice = await errorOf(alice, "symbol");
    const marked = await ev(alice, (d) => document.querySelectorAll(`${d} .lib-nickname input[aria-invalid=true]`).length, dlg("symbol"));
    const nothing = (await imports()) === n0;
    // Saved without the second Parts, as KiCad keeps rows it can't open: they are no library here
    await alice.page.locator(`${dlg("symbol")} .lib-row[data-row]`).last().locator('[aria-label^="Remove"]').click();
    await save(alice, "symbol");
    await closed(alice, "symbol");
    const listed = await symbolsFor(alice, "Out0:");
    const opened = await ev(alice, () => window.sharedcopper.project.symbols.ensure("Out2").then(() => "opened", (e) => String(e)));
    step("T5 refused: a library KiCad can't read, a nickname used twice; rows outside the project say so, and nothing is fetched", {
      broken: /Broken\.kicad_sym: ./.test(broken) && !broken.includes("/libcheck"),
      notAdded,
      outside: states.length === outside.length && states.every((s) => /isn't in the project or your libraries/.test(s)),
      twice: /Parts/.test(twice) && marked === 1,
      nothing,
      noLibrary: listed.length === 0 && /isn't in the project or your libraries/.test(opened),
      noFetch: !elsewhere.some((u) => /example\.com/.test(u)),
    }, { broken, states, twice, listed, opened });
  }

  // T6 Alice's own library
  const alice2 = await open("Alice", { ctx: alice.ctx });
  {
    await symbolsFor(alice2, "Device:R"); // (the other tab uses libraries already)
    await manage(alice, "symbol");
    await tab(alice, "symbol", "user");
    const start = await rows(alice, "symbol");
    await addSymbols(alice, [symFile("Mine.kicad_sym", symbolLib(5)), symFile("Parts.kicad_sym", symbolLib(7))]);
    await rowState(alice, "symbol", "Mine", /Uploads when you save/);
    const v = await ev(alice2, () => window.sharedcopper.project.libraries.version);
    const n0 = await imports();
    await save(alice, "symbol");
    await closed(alice, "symbol");
    await alice2.page.waitForFunction((x) => window.sharedcopper.project.libraries.version > x, v, { timeout: 30000 });
    const [hers, other, bobs] = await Promise.all([symbolsFor(alice, "library test part"), symbolsFor(alice2, "library test part"), symbolsFor(bob, "library test part")]);
    await placeSymbol(alice, "Mine", "X", 60e6, 40e6);
    const converged = await converge([alice, bob, alice2]);
    // Bob's Update Symbols from Library: KiCad's message for a library he doesn't have
    await bob.page.locator('#sch-draw [data-action="changeSymbols"]').click();
    await bob.page.waitForFunction(() => window.sharedcopper.project.changeSymbols.shown && window.sharedcopper.project.changeSymbols.info, null, { timeout: 60000 });
    await bob.page.locator("#sch-change-symbols [role=radio]", { hasText: "Update all symbols in schematic" }).click();
    await bob.page.waitForFunction(() => window.sharedcopper.project.changeSymbols.info.matches.length > 5, null, { timeout: 30000 });
    await bob.page.locator("#sch-change-symbols .primary-btn", { hasText: "Update" }).click();
    await bob.page.waitForFunction(() => window.sharedcopper.project.changeSymbols.lastReport.length > 0, null, { timeout: 60000 });
    const report = (await ev(bob, () => window.sharedcopper.project.changeSymbols.lastReport)).filter((l) => /Mine:X/.test(l.text));
    await ev(bob, () => window.sharedcopper.project.changeSymbols.hide());
    const api = await (await fetch(`${base}/api/me/libraries`)).json(); // (Test's own: nobody else's files)
    step("T6 Alice's own library: hers in every tab and nobody else's; a symbol placed from it is in Bob's schematic, and his update says the library isn't there", {
      start: start.length === 1 && start[0].nickname === "KiCad",
      notTheProjects: (await imports()) === n0 && !(await paths()).some((p) => /Mine/.test(p)),
      hers: hers.includes("Mine:X · yours"),
      otherTab: other.includes("Mine:X · yours"),
      notBobs: !bobs.some((x) => x.startsWith("Mine:")) && bobs.includes("Parts:X · project"),
      converged,
      placed: (await placedLibs(bob)).includes("Mine:X"),
      report: report.length > 0 && report.some((l) => l.severity === "error"),
      private: api.files.length === 0,
    }, { start, hers, other, bobs, report });
  }

  // T7 the project's of the same name, then turned off
  {
    const before = await symbolsFor(alice, "library test part");
    const project = await ev(alice, () => window.sharedcopper.project.symbols.preview("Parts", "X").then((p) => p.description));
    await manage(alice, "symbol");
    await tab(alice, "symbol", "user");
    await rowState(alice, "symbol", "Parts", /Overridden by a library/);
    await tab(alice, "symbol", "project");
    const at = (await rows(alice, "symbol")).findIndex((r) => r.nickname === "Parts");
    await rowOf(alice, "symbol", at).locator("[role=switch]").first().click();
    await save(alice, "symbol");
    await closed(alice, "symbol");
    const off = await symbolsFor(alice, "library test part");
    const why = await ev(alice, () => window.sharedcopper.project.symbols.ensure("Parts").then(() => "opened", (e) => String(e)));
    step("T7 the project's library of the same name is used, not Alice's; turned off, it hides hers", {
      projects: before.filter((x) => x.startsWith("Parts:")).join() === "Parts:X · project" && project === "library test part 3",
      hidden: !off.some((x) => x.startsWith("Parts:")) && off.includes("Mine:X · yours"),
      why: /turned off/.test(why),
      table: /\(name "Parts"\)[\s\S]*?\(disabled\)/.test(await tableOf("sym-lib-table")),
    }, { before, off, project, why });
  }

  // T8 one of KiCad's libraries turned off by Alice
  {
    await manage(alice, "symbol");
    await tab(alice, "symbol", "user");
    await alice.page.click(`${dlg("symbol")} .lib-stock summary`);
    await alice.page.fill(`${dlg("symbol")} .lib-stock input`, "Device");
    await alice.page.click(`${dlg("symbol")} .lib-stock-row[data-library="Device"] [role=switch]`);
    await alice.page.locator(dlg("symbol")).screenshot({ path: join(out, "own.png") });
    await save(alice, "symbol");
    await closed(alice, "symbol");
    const [hers, bobs] = await Promise.all([symbolsFor(alice, "Device:R"), symbolsFor(bob, "Device:R")]);
    step("T8 one of KiCad's libraries turned off, for Alice only", {
      hers: !hers.includes("Device:R"),
      bobs: bobs.includes("Device:R"),
    }, { hers: hers.slice(0, 5), bobs: bobs.slice(0, 5) });
  }

  // T9 a viewer
  {
    const vera = testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" });
    const p = await open("Vera", { ctx: await viewer(vera) });
    await manage(p, "footprint");
    const t = await rows(p, "footprint");
    const locked = await ev(p, (d) => ({ inputs: [...document.querySelectorAll(`${d} .lib-row input`)].every((i) => i.disabled), tools: document.querySelector(`${d} .lib-tools`).hidden, note: document.querySelector(`${d} .dlg-note`).textContent }), dlg("footprint"));
    const f = new FormData();
    f.append("files", new Blob(["(fp_lib_table (version 7))"]), "fp-lib-table");
    f.append("paths", JSON.stringify(["fp-lib-table"]));
    const res = await fetch(`${base}/api/projects/${projectId}/files`, { method: "POST", body: f, headers: { cookie: vera.cookie } });
    const signedOut = await fetch(`${base}/api/me/libraries`, { headers: { cookie: "" } });
    await p.ctx.close();
    step("T9 a viewer sees the project's table, and can't change it in the dialog or through the API", {
      rows: t.some((r) => r.nickname === "Parts"),
      locked: locked.inputs && locked.tools && /not change/.test(locked.note),
      refused: res.status === 403 && (await tableOf("fp-lib-table")).includes("Parts"),
      signedOut: signedOut.status === 401,
    }, { t, locked, status: res.status });
  }

  // T10 removed with its files; the download
  {
    await manage(alice, "footprint");
    const at = (await rows(alice, "footprint")).findIndex((r) => r.nickname === "Parts");
    await rowOf(alice, "footprint", at).locator('[aria-label^="Remove"]').click();
    await alice.page.click(`${dlg("footprint")} .lib-removed [role=switch]`);
    const v = await ev(bob, () => window.sharedcopper.project.libraries.version);
    await save(alice, "footprint");
    await closed(alice, "footprint");
    await bob.page.waitForFunction((x) => window.sharedcopper.project.libraries.version > x, v, { timeout: 30000 });
    const gone = await ev(bob, () => window.sharedcopper.collab.fplib.ensure("Parts").then(() => "opened", (e) => String(e)));
    const res = await fetch(`${base}/api/projects/${projectId}/download?format=native`);
    const z = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const text = (n) => Buffer.from(z[`${PROJECT}/${n}`] ?? []).toString("utf8");
    step("T10 a library removed with its files; the project's download has the tables and the libraries", {
      files: !(await paths()).some((p) => p.startsWith("libs/Parts.pretty")),
      gone: /isn't in the project's library table/.test(gone),
      table: text("sym-lib-table").includes("${KIPRJMOD}/libs/Parts.kicad_sym"),
      library: text("libs/Parts.kicad_sym") === symbolLib(3),
      noReload: !(await reloaded(alice, bob, alice2)),
    }, { gone, files: Object.keys(z) });
  }

  // T11 phone width
  {
    const phone = await open("Alice", { context: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } });
    await phone.page.tap("#doc-menu-btn");
    await phone.page.tap('[role="menuitem"]:has-text("Manage Symbol Libraries")');
    await phone.page.waitForSelector(`${dlg("symbol")}[open] .lib-row`, { timeout: 60000 });
    const fit = await ev(phone, (d) => {
      const r = document.querySelector(d).getBoundingClientRect();
      const inner = [...document.querySelectorAll(`${d} .lib-row`)].every((x) => x.scrollWidth <= x.clientWidth + 1);
      return { left: r.left, right: r.right, bottom: r.bottom, width: innerWidth, height: innerHeight, inner, scroll: document.documentElement.scrollWidth };
    }, dlg("symbol"));
    await phone.page.locator(dlg("symbol")).screenshot({ path: join(out, "phone.png") });
    await cancel(phone, "symbol");
    await phone.ctx.close();
    step("T11 phone width: the dialog fits", { fits: fit.left >= 0 && fit.right <= fit.width + 1 && fit.bottom <= fit.height + 1 && fit.inner && fit.scroll <= fit.width }, fit);
  }

  // T12 a board alone: its page has the core without the schematic half
  {
    const pcb = new FormData();
    pcb.append("pcb", new Blob([await readFile(join(opt("demos"), PROJECT, `${PROJECT}.kicad_pcb`))]), "alone.kicad_pcb");
    pcb.append("title", "Alone");
    pcb.set("org", TEST_ORG);
    const res = await fetch(`${base}/api/boards`, { method: "POST", body: pcb });
    const board = await res.json();
    if (!res.ok) throw new Error(`board upload: ${res.status} ${JSON.stringify(board)}`);
    const saved = await ev(alice, async (text) => {
      const table = `(fp_lib_table\n  (version 7)\n  (lib (name "KiCad") (type "Table") (uri "\${KICAD10_TEMPLATE_DIR}/fp-lib-table") (options "") (descr ""))\n` +
        `  (lib (name "Own") (type "KiCad") (uri "\${SHAREDCOPPER_USER_LIBS}/libs/Own.pretty") (options "") (descr ""))\n)\n`;
      const form = new FormData();
      form.append("files", new Blob([table]), "fp-lib-table");
      form.append("files", new Blob([text]), "X.kicad_mod");
      form.append("paths", JSON.stringify(["fp-lib-table", "libs/Own.pretty/X.kicad_mod"]));
      return (await fetch("/api/me/libraries", { method: "POST", body: form })).status;
    }, footprint(9));
    const page = await alice.ctx.newPage();
    page.on("pageerror", (e) => logs.push(`Alice (board) pageerror: ${e.message}`));
    const cores = [];
    page.on("request", (r) => /kicad-web-[a-z]+\.wasm/.test(r.url()) && cores.push(r.url().match(/kicad-web-[a-z]+/)[0]));
    const a = { page };
    await page.goto(`${base}${board.url}?name=Alice&renderer=${renderer}`);
    await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected, null, { timeout: 180000 });
    await ev(a, () => document.getElementById("add-footprint").click());
    await page.waitForFunction(() => document.getElementById("fp-chooser").open, null, { timeout: 30000 });
    const find = async (query, value) => {
      await page.fill("#fp-search", query);
      await page.waitForFunction((v) => !!document.querySelector(`#fp-results [data-id="${v}"]`), value, { timeout: 10000 });
      return ev(a, (v) => document.querySelector(`#fp-results [data-id="${v}"] .sym-name`).textContent, value);
    };
    const official = await find("R_0603_1608Metric resistor", "Resistor_SMD:R_0603_1608Metric");
    const own = await find("Own:X", "Own:X");
    await page.click('#fp-results [data-id="Own:X"]');
    await page.waitForFunction(() => document.getElementById("fp-info").textContent.includes("library test part 9"), null, { timeout: 30000 });
    await page.click("#fp-ok");
    await page.waitForFunction(() => !!window.sharedcopper.collab.placeTool.pending);
    const placed = await ev(a, () => window.sharedcopper.collab.placeTool.placeAt({ x: 250e6, y: 40e6 }).then((r) => r?.ok));
    const libId = await ev(a, () => window.sharedcopper.collab.footprintInfo("REF**").then((f) => f?.libId));
    await page.close();
    step("T12 a board without a project, in the smaller core: the chooser has Alice's own footprint library and KiCad's, and places from hers", {
      saved: saved === 200,
      core: cores.includes("kicad-web-board") && !cores.includes("kicad-web-core"),
      official: official === "Resistor_SMD:R_0603_1608Metric",
      own: own === "Own:X · yours",
      placed: placed === true,
      libId: libId === "Own:X",
    }, { saved, cores, official, own, libId });
  }

  // T13 design block libraries
  {
    const blocks = (p) => ev(p, () => window.sharedcopper.project.libraries.core.request("sharedcopper.libs.v1.DesignBlocks", {}));
    const sheets0 = (await schServer()).files;
    await manage(alice, "block");
    const empty = await alice.page.locator(`${dlg("block")} .lib-rows`).innerText();
    await alice.page.locator(`${dlg("block")} input[webkitdirectory]`).setInputFiles(join(libraries, "Blocks.kicad_blocks"));
    await rowState(alice, "block", "Blocks", /Uploads when you save/);
    await tab(alice, "block", "user");
    await alice.page.locator(`${dlg("block")} input[webkitdirectory]`).setInputFiles(join(libraries, "Own blocks.kicad_blocks"));
    await rowState(alice, "block", "Own blocks", /Uploads when you save/);
    await tab(alice, "block", "project");
    await alice.page.locator(dlg("block")).screenshot({ path: join(out, "dialog-block.png") });
    const v = await ev(bob, () => window.sharedcopper.project.libraries.version);
    await save(alice, "block");
    await closed(alice, "block");
    await bob.page.waitForFunction((x) => window.sharedcopper.project.libraries.version > x, v, { timeout: 30000 });
    const [hers, his] = [await blocks(alice), await blocks(bob)];
    const row = (name) => [name, `block ${name}`, "test", true, false, { Vout: "5V" }];
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    await manage(alice, "block");
    const state = (await rows(alice, "block"))[0]?.state;
    await cancel(alice, "block");
    const z = unzipSync(new Uint8Array(await (await fetch(`${base}/api/projects/${projectId}/download?format=native`)).arrayBuffer()));
    const at = `${PROJECT}/libs/Blocks.kicad_blocks/Filter.kicad_block`;
    step("T13 design block libraries, the project's and Alice's own: Bob has the project's at once; a block's sheet isn't the project's; in the download", {
      empty: /No libraries yet/.test(empty),
      hers: same(hers.libs.map((l) => [l.nickname, l.scope, l.blocks]), [["Own blocks", "user", [row("Mine")]], ["Blocks", "project", [row("Filter")]]]),
      his: same(his.libs.map((l) => [l.nickname, l.scope, l.blocks]), [["Blocks", "project", [row("Filter")]]]),
      state: state === "",
      sheets: same(Object.keys((await schServer()).files), Object.keys(sheets0)),
      download: ["Filter.kicad_sch", "Filter.json"].every((n) => Buffer.from(z[`${at}/${n}`] ?? []).toString("utf8") === blockFiles("Filter")[n]) && !!z[`${PROJECT}/design-block-lib-table`],
      noReload: !(await reloaded(alice, bob)),
    }, { empty, hers, his, state });
  }

  // T14 a package from KiCad's catalog
  {
    const view = (p, kind) => p.page.locator(`${dlg(kind)} .lib-catalog`);
    /** The catalog, from the dialog's table of @a side. */
    const browse = async (p, kind, side) => {
      await manage(p, kind);
      await tab(p, kind, side);
      await p.page.click(`${dlg(kind)} .lib-from-catalog`);
      await view(p, kind).locator(".lib-package").first().waitFor({ timeout: 30000 });
    };
    const pick = async (p, kind, name) => {
      await view(p, kind).locator(`.lib-package:has(b:text-is("${name}"))`).click();
      await view(p, kind).locator(".primary-btn").waitFor({ timeout: 30000 });
    };
    const names = (p, kind) => view(p, kind).locator(".lib-package b").allTextContents();
    const add = (p, kind) => view(p, kind).locator(".primary-btn").click();
    /** The libraries of the package shown: file, chosen, there before. */
    const offered = (p, kind) =>
      view(p, kind).locator(".lib-stock-row").evaluateAll((e) => e.map((r) => [r.dataset.library, r.querySelector("[role=switch]").getAttribute("aria-checked") === "true", /already added/.test(r.textContent)]));
    const has = async (p, kind, nickname) => (await rows(p, kind)).some((r) => r.nickname === nickname);
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

    await browse(alice, "symbol", "project");
    const all = await names(alice, "symbol");
    const saveOff = await alice.page.locator(`${dlg("symbol")} button[type=submit]`).isHidden();
    await alice.page.locator(dlg("symbol")).screenshot({ path: join(out, "catalog-list.png") });
    await view(alice, "symbol").locator("input[type=search]").fill("sens");
    const filtered = await names(alice, "symbol");
    await pick(alice, "symbol", "Example Sensors");
    const first = await offered(alice, "symbol");
    const label = await view(alice, "symbol").locator(".primary-btn").textContent();
    await alice.page.locator(dlg("symbol")).screenshot({ path: join(out, "catalog-package.png") });
    await add(alice, "symbol");
    await rowState(alice, "symbol", "PCM_Sensors", /Uploads when you save/);
    const also = await alice.page.locator(`${dlg("symbol")} .lib-also`).textContent();
    await alice.page.locator(dlg("symbol")).screenshot({ path: join(out, "catalog-added.png") });
    const [n0, v] = [await imports(), await ev(bob, () => window.sharedcopper.project.libraries.version)];
    await save(alice, "symbol");
    await closed(alice, "symbol");
    await bob.page.waitForFunction((x) => window.sharedcopper.project.libraries.version > x, v, { timeout: 30000 });
    const n1 = await imports();
    const tables = [await tableOf("sym-lib-table"), await tableOf("fp-lib-table")];
    const have = await paths();
    const bobs = await symbolsFor(bob, "CatalogSensor");

    // (its 3D model stays in the package, and is shown from there)
    const model = await fetch(`${base}/api/models3d/3rd-party/${MODEL}`);

    // They're there now, and the footprints' dialog knows it too
    await browse(alice, "footprint", "project");
    await pick(alice, "footprint", "Example Sensors");
    const again = await offered(alice, "footprint");
    await view(alice, "footprint").locator('button:text-is("Back")').click();
    await view(alice, "footprint").locator('button:text-is("Back")').click();
    const back = await alice.page.locator(`${dlg("footprint")} .lib-rows`).isVisible();
    await cancel(alice, "footprint");

    // Alice's own, without the symbols
    await browse(alice, "footprint", "user");
    await pick(alice, "footprint", "Example Sensors");
    await add(alice, "footprint");
    await rowState(alice, "footprint", "PCM_Sensors", /Uploads when you save/);
    await alice.page.click(`${dlg("footprint")} .lib-also button`);
    const leftOut = (await alice.page.locator(`${dlg("footprint")} .lib-also`).count()) === 0;
    await save(alice, "footprint");
    await closed(alice, "footprint");
    await manage(alice, "footprint");
    await tab(alice, "footprint", "user");
    const own = { footprints: await has(alice, "footprint", "PCM_Sensors") };
    await cancel(alice, "footprint");

    // One that can't be read
    await browse(alice, "symbol", "user");
    await pick(alice, "symbol", "Broken Parts");
    await add(alice, "symbol");
    await alice.page.waitForFunction((d) => document.querySelector(`${d} .dlg-error`).textContent, dlg("symbol"), { timeout: 30000 });
    const broken = { error: await errorOf(alice, "symbol"), added: await has(alice, "symbol", "PCM_Broken") };
    own.symbols = await has(alice, "symbol", "PCM_Sensors");
    await cancel(alice, "symbol");

    // On a phone
    const phone = await open("Alice", { context: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } });
    await browse(phone, "symbol", "project");
    await phone.page.screenshot({ path: join(out, "phone-catalog-list.png") });
    await pick(phone, "symbol", "Example Sensors");
    await phone.page.screenshot({ path: join(out, "phone-catalog-package.png") });
    const fits = await ev(phone, (d) => {
      const e = document.querySelector(d);
      return e.getBoundingClientRect().right <= innerWidth && e.scrollWidth <= e.clientWidth && document.documentElement.scrollWidth <= innerWidth;
    }, dlg("symbol"));
    await phone.ctx.close();

    step("T14 a package from KiCad's catalog: symbols and footprints in one import, as PCM_<name>; Alice's own; an unreadable library", {
      all: same(all, ["Broken Parts", "Example Sensors"]),
      saveOff: saveOff === true,
      filtered: same(filtered, ["Example Sensors"]),
      first: same(first, [["PCM_Sensors.kicad_sym", true, false], ["PCM_Sensors.pretty", true, false]]),
      label: label === "Add 2 Libraries to This Project",
      also: /Save also adds 1 library to Footprint Libraries: PCM_Sensors\./.test(also),
      oneImport: n1 === n0 + 1,
      tables: ["PCM_Sensors.kicad_sym", "PCM_Sensors.pretty"].every((f, i) => tables[i].includes(`\${KIPRJMOD}/libs/${f}`) && tables[i].includes("Example Sensors 1.0") && tables[i].includes(`(name "${PROJECT}`)),
      files: ["libs/PCM_Sensors.kicad_sym", "libs/PCM_Sensors.pretty/X.kicad_mod"].every((f) => have.includes(f)) && !have.some((f) => f.endsWith(".wrl")),
      model: model.status === 200 && /gltf-binary/.test(model.headers.get("content-type")),
      bobs: same(bobs, ["PCM_Sensors:CatalogSensor · project"]),
      again: same(again, [["PCM_Sensors.pretty", false, true], ["PCM_Sensors.kicad_sym", false, true]]),
      back: back === true,
      leftOut,
      own: own.footprints && !own.symbols,
      broken: /PCM_Broken\.kicad_sym: ./.test(broken.error) && !broken.added,
      fits: fits === true,
      noReload: !(await reloaded(alice, bob)),
    }, { all, filtered, first, label, also, imports: [n0, n1], tables, bobs, again, own, broken });
  }

  // The project for KiCad 10.0, for the round trip
  {
    const res = await fetch(`${base}/api/projects/${projectId}/download?format=kicad10&force=1`);
    const z = res.ok ? unzipSync(new Uint8Array(await res.arrayBuffer())) : {};
    for (const [n, d] of Object.entries(z)) {
      const p = join(out, "kicad10", n.replace(new RegExp(`^${PROJECT}/`), ""));
      await mkdir(join(p, ".."), { recursive: true });
      await writeFile(p, d);
    }
    step("the project downloads for KiCad 10.0 with its tables", { ok: res.ok, table: Object.keys(z).some((n) => n.endsWith("/sym-lib-table")) }, { files: Object.keys(z) });
  }
  for (const p of [alice, bob]) await p.ctx.close();
} catch (e) {
  step("exception", { none: false }, { error: String(e?.stack || e) });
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
result.elsewhere = elsewhere.slice(0, 50);
result.serverLog = serverLog.join("").split("\n").slice(-80);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
await browser.close();
server.kill("SIGTERM");
const failed = result.steps.filter((s) => !s.ok);
console.error(`${result.steps.length - failed.length}/${result.steps.length} steps passed (${renderer})`);
process.exit(failed.length ? 1 : 0);
