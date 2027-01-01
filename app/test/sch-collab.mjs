// SPDX-License-Identifier: AGPL-3.0-or-later
// M9 collaborative schematic editing end to end: the document server with a data dir + two headless
// Chromium pages (Alice, Bob) on one project's schematic ("sch:<project>", one document for every
// sheet). Edits go through the pages' collaboration sessions, as the schematic's tools do:
//   C1  both pages load the schematic as the server holds it (byte-identical sheet files)
//   C2  Alice moves a symbol on the shared sheet: Bob, the server and Alice agree
//   C3  Bob deletes a wire: eeschema's clean-up travels with the edit; everyone agrees
//   C4  Alice renames a label (a property edit)
//   C5  concurrent edits of one symbol (Alice moves it while Bob changes its value, both held back
//       until both are made): the server merges them per property, both changes survive
//   C6  a conflict: Bob moves a wire Alice has just deleted: the server rejects Bob's group, Bob's
//       page rolls it back
//   C7  per-user undo/redo: Alice undoes her move (C2) and redoes it; Bob's edits stay
//   C8  a page opened later (Carol) loads the document at the current seq
//   C9  the project zip download has the sheet files as the server holds them, equal to every page's
//   C10 the project downloaded for KiCad 10.0 (KiCad's own schematic export): written to <out>/kicad10/
//       for scripts/compare/sch-v10-check.sh (a real KiCad 10.0.8 loads, re-saves and checks it)
// Then eeschema's tools by mouse and keyboard on Alice's canvas (Schematic view), Bob converging:
//   T1  a click on a symbol selects it (eeschema's selection tool); Esc clears
//   T2  a left drag of the selected symbol is eeschema's Drag: the wires attached to it follow
//   T3  a left drag from empty space draws a selection box; what is inside is selected
//   T4  R rotates the selection, X mirrors it, Delete deletes it; Ctrl+Z undoes, Ctrl+Y redoes
//   T5  M starts a move that follows the pointer; a click drops it
//   T6  a long press where items overlap opens the clarification menu; a number key picks
//   T7  the files converged byte-identically after all of it (server, Alice, Bob)
//   T8  the selection filter: with "Symbols" off a click on a symbol takes nothing and flashes the box
//   T9  phone width (390 px): a tap on a symbol selects it
// Then eeschema's drawing tools (sch_drawing.h) by keyboard and mouse on Alice's canvas:
//   D1  W draws a wire from the pointer, clicks add corners, a double click ends it
//   D2  a wire ending on another wire's middle ends there: a junction, the wire broken
//   D3  L opens the label dialog; the label follows the pointer, R turns it, a click places it
//   D4  Ctrl+L places a global label with the shape chosen; D5 H a hierarchical label
//   D6  Q places a no-connect flag, Q on it again removes it
//   D7  J refuses a junction where nothing joins, places one where wires meet
//   D8  B draws a bus, End finishes it; D9 the Bus Entry tool (R before the click); D10 T text
//   D11 a click on a free wire end starts a wire there; D12 R during a move turns the symbol
//   M1  M where the item under the pointer is ambiguous: the clarification menu, the item picked moves
//   D13 everything converged; D14 phone width: the Wire tool, taps, Finish from the hint line
// Then symbols from the pinned libraries and the Properties panel (increment 4):
//   S1  A opens eeschema's chooser (search, preview); the symbol follows the pointer, R turns it, a
//       click places it annotated; S2 P offers power symbols only; S3 Place All Units places LM358's
//       units one click each; S8 De Morgan's Alternate body style; S7 at phone width; S4 the Properties panel sets a symbol's value, Do not Populate, its
//       footprint field and a new field; S5 a label's text and a global label's shape; S6 Ctrl+Z undoes
// Then the clipboard, annotation and sheets (increment 5):
//   K1  Ctrl+C on a symbol, Ctrl+V on another sheet: KiCad's clipboard text on the system clipboard,
//       the copy follows the pointer, a click drops it; K2 Ctrl+X cuts a wire, Ctrl+V pastes it;
//       K3 Ctrl+D duplicates; K4 Esc drops a paste in progress; K5 the clipboard pastes into another
//       project; K6 at phone width, Duplicate from the edit actions; K7 Import Graphics: an SVG as one group, on
//       the pointer until a click, and with Place at as typed; K8 Convert to Outlines: a pasted image becomes a group of
//       filled shapes
//   N1  the Annotate panel (reset, by Y): references renumbered, eeschema's messages, one undo step;
//       N2 Clear Annotation of the current sheet, then Annotate again; N3 Increment References
//   H1  S draws a hierarchical sheet with a new file (Bob's sheet tree lists it); H2 a sheet linked to
//       a file the project has, after eeschema's question; H3 Sync Sheet Pins adds a pin for a new
//       hierarchical label; H4 a deleted sheet takes its file along, undo brings both back
// Then ERC (increment 6):
//   E1  Run ERC on a page: the violations by severity, markers on the sheets; E2 a violation goes to
//       its marker on its sheet; E3 excluding one (with a comment) is one edit, in the project file;
//       E4 Run on Server: a job at the document's seq, its markers on both pages; E5 an edit marks the
//       result stale; E6 undo and redo of the exclusion; E7 at phone width. The KiCad 10.0 download
//       keeps the exclusion (KiCad 10.0.8 reports the violation as excluded)
//
//   node sch-collab.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                       --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu] [--port 8774]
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
const port = Number(opt("port", "8774"));
const serverPath = opt("server");
const { zipSync, unzipSync } = createRequire(serverPath)("fflate");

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
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), ...(opt("symlib") ? ["--symlib", opt("symlib")] : []), "--app", opt("app"), "--port", String(port), "--data", dataDir]),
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
  const ok = !!s.ok; // a check that came out undefined or null fails
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${ok ? "" : " " + JSON.stringify(s).slice(0, 2000)}`);
};
const logs = [];

async function open(name) {
  const ctx = await browser.newContext(signedIn({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${name} ${m.type()}: ${m.text()}`));
  await page.goto(`${base}${projectUrl}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  return { ctx, page, name };
}

const serverSheets = async () => (await (await fetch(`${base}/api/projects/${projectId}/schematic`)).json());
const pageSheets = (p) => p.page.evaluate(() => window.sharedcopper.project.save());
const settled = (p) => p.page.evaluate(() => window.sharedcopper.project.session.settled(20000));
const seqOf = (p) => p.page.evaluate(() => window.sharedcopper.project.session.serverSeq);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Wait until every page has applied the server's seq and holds the server's sheet files. */
async function converge(pages, label) {
  const t = Date.now();
  let last = null;
  while (Date.now() - t < 30000) {
    await Promise.all(pages.map(settled));
    const srv = await serverSheets();
    const seqs = await Promise.all(pages.map(seqOf));
    if (seqs.every((s) => s === srv.seq)) {
      const files = await Promise.all(pages.map(pageSheets));
      const agree = files.map((f) => same(f, srv.files));
      last = { seq: srv.seq, seqs, agree };
      if (agree.every(Boolean)) return { converged: true, ...last };
    } else last = { seq: srv.seq, seqs };
    await new Promise((r) => setTimeout(r, 200));
  }
  return { converged: false, label, ...last };
}

const items = (p, file) => p.page.evaluate((f) => window.sharedcopper.project.items(f), file);
const stateOf = (p, kiid) =>
  p.page.evaluate((k) => window.sharedcopper.project.stateOf(k), kiid);

let projectId = "";
/** The project's page (the upload's url: /<org>/<repo>). */
let projectUrl = "";
try {
  // Upload complex_hierarchy (its two sub-sheets share one file) as a zip
  const files = await walk(join(demos, "complex_hierarchy"));
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([p, d]) => [`complex_hierarchy/${p}`, d])));
  const form = new FormData();
  form.append("zip", new Blob([zip]), "complex_hierarchy.zip");
  form.append("by", "Alice");
  form.set("org", TEST_ORG);
  const up = await fetch(`${base}/api/projects`, { method: "POST", body: form });
  const meta = await up.json();
  projectId = meta.id;
  projectUrl = meta.url;
  if (!up.ok) throw new Error(`upload failed: ${JSON.stringify(meta)}`);

  const alice = await open("Alice");
  const bob = await open("Bob");

  // C1
  {
    const srv = await serverSheets();
    const [a, b] = await Promise.all([pageSheets(alice), pageSheets(bob)]);
    step({ name: "C1 both pages load the server's sheets", ok: srv.seq === 0 && same(a, srv.files) && same(b, srv.files), files: Object.keys(srv.files) });
  }

  // The shared sheet file and a symbol on it
  const shared = Object.keys((await serverSheets()).files).find((f) => f !== "complex_hierarchy.kicad_sch");
  const sharedItems = await items(alice, shared);
  const symbol = sharedItems.find((i) => i.class === "SCH_SYMBOL");
  const wires = sharedItems.filter((i) => i.class === "SCH_LINE");
  const rootItems = await items(alice, "complex_hierarchy.kicad_sch");
  const label = [...rootItems, ...sharedItems].find((i) => i.class === "SCH_LABEL" || i.class === "SCH_GLOBALLABEL");

  // C2
  let moveOps = null;
  {
    const r = await alice.page.evaluate((k) => window.sharedcopper.project.move([k], 2540000, 1270000), symbol.kiid);
    moveOps = r.ops;
    const c = await converge([alice, bob], "C2");
    const st = await stateOf(bob, symbol.kiid);
    step({ name: "C2 Alice moves a symbol on the shared sheet", ok: r.ok && r.ops.length >= 1 && c.converged && st.parent === shared, ops: r.ops.map((o) => `${o.kind} ${o.type}`), ...c });
  }

  // C3
  {
    const r = await bob.page.evaluate((k) => window.sharedcopper.project.remove([k]), wires[0].kiid);
    const c = await converge([alice, bob], "C3");
    const gone = (await stateOf(alice, wires[0].kiid)).state === null;
    step({ name: "C3 Bob deletes a wire (with eeschema's clean-up)", ok: r.ok && gone && c.converged, ops: r.ops.map((o) => `${o.kind} ${o.type}`), ...c });
  }

  // C4
  {
    const r = await alice.page.evaluate((k) => window.sharedcopper.project.setProps(k, { Text: "M9_RENAMED" }), label.kiid);
    const c = await converge([alice, bob], "C4");
    step({ name: "C4 Alice renames a label", ok: r.ok && c.converged && r.ops[0]?.props?.includes("Text"), props: r.ops[0]?.props, ...c });
  }

  // C5 concurrent edits of one symbol
  {
    const target = sharedItems.filter((i) => i.class === "SCH_SYMBOL")[1];
    await Promise.all([alice, bob].map((p) => p.page.evaluate(() => window.sharedcopper.project.session.hold(true))));
    const ra = await alice.page.evaluate((k) => window.sharedcopper.project.move([k], -2540000, 0), target.kiid);
    const rb = await bob.page.evaluate((k) => window.sharedcopper.project.setProps(k, { Value: "C5_VALUE" }), target.kiid);
    await Promise.all([alice, bob].map((p) => p.page.evaluate(() => window.sharedcopper.project.session.hold(false))));
    const c = await converge([alice, bob], "C5");
    const after = (await alice.page.evaluate(() => window.sharedcopper.project.items())).find((i) => i.kiid === target.kiid);
    const valueKept = (await serverSheets()).files[shared].includes("C5_VALUE");
    step({
      name: "C5 concurrent move + value edit merge per property",
      ok: ra.ok && rb.ok && c.converged && valueKept && after.x === target.x - 2540000,
      aliceProps: ra.ops[0]?.props, bobProps: rb.ops[0]?.props, valueKept, moved: after.x - target.x, ...c,
    });
  }

  // C6 conflict: Bob edits what Alice deleted
  {
    const wire = wires[1];
    await bob.page.evaluate(() => window.sharedcopper.project.session.hold(true));
    const rb = await bob.page.evaluate((k) => window.sharedcopper.project.move([k], 0, 1270000), wire.kiid);
    const ra = await alice.page.evaluate((k) => window.sharedcopper.project.remove([k]), wire.kiid);
    await alice.page.evaluate(() => window.sharedcopper.project.session.settled(20000));
    await bob.page.evaluate(() => window.sharedcopper.project.session.hold(false));
    const c = await converge([alice, bob], "C6");
    const rejected = await bob.page.evaluate(() => window.sharedcopper.project.session.rejected.length);
    step({ name: "C6 an edit of a deleted wire is rejected and rolled back", ok: ra.ok && rb.ok && rejected >= 1 && c.converged, rejected, ...c });
  }

  // C7 undo/redo
  {
    const undone = await alice.page.evaluate(async () => {
      // Alice's stack: C5 move, C4 label, C2 move (C6 delete on top)
      const p = window.sharedcopper.project;
      const r = [];
      for (let i = 0; i < 4; i++) r.push(await p.undo());
      return r;
    });
    let c = await converge([alice, bob], "C7 undo");
    const atStart = (await alice.page.evaluate(() => window.sharedcopper.project.items())).find((i) => i.kiid === symbol.kiid);
    const redone = await alice.page.evaluate(() => window.sharedcopper.project.redo());
    const c2 = await converge([alice, bob], "C7 redo");
    const wireStillGone = (await stateOf(alice, wires[0].kiid)).state === null;
    step({
      name: "C7 Alice undoes her edits and redoes one; Bob's stay",
      ok: undone.every(Boolean) && redone && c.converged && c2.converged && atStart.x === symbol.x && atStart.y === symbol.y && wireStillGone,
      undone, redone, wireStillGone, ...c2,
    });
  }

  // C8 a late joiner
  {
    const carol = await open("Carol");
    const c = await converge([alice, bob, carol], "C8");
    step({ name: "C8 a page opened later loads the current document", ok: c.converged, ...c });
    await carol.ctx.close();
  }

  // C9 download
  {
    const res = await fetch(`${base}/api/projects/${projectId}/download?format=native`);
    const z = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const srv = await serverSheets();
    const [a, b] = await Promise.all([pageSheets(alice), pageSheets(bob)]);
    const zipped = Object.fromEntries(
      Object.entries(z).filter(([n]) => /\.kicad_(sch|pro)$/.test(n)).map(([n, d]) => [n.replace(/^complex_hierarchy\//, ""), Buffer.from(d).toString("utf8")]),
    );
    await writeFile(join(out, "final-sheets.json"), JSON.stringify(srv, null, 1));
    step({ name: "C9 zip download = server = every page", ok: res.ok && same(zipped, srv.files) && same(a, srv.files) && same(b, srv.files), seq: srv.seq });
  }
  // ---- T1..T7 eeschema's tools by mouse and keyboard
  await alice.page.evaluate(() => window.sharedcopper.project.setMode("sch"));
  await bob.page.evaluate(() => window.sharedcopper.project.setMode("sch"));
  await alice.page.waitForTimeout(500);
  const rootFile = "complex_hierarchy.kicad_sch";
  let sheetsOf = await alice.page.evaluate(() => window.sharedcopper.project.sheets());
  await alice.page.evaluate((p) => window.sharedcopper.project.showSheet(p), sheetsOf.find((s) => s.file === shared).path);
  // The whole sheet (the C steps' hooks zoom in on what they edit)
  await alice.page.evaluate(() => window.sharedcopper.project.pane.fit());
  await alice.page.waitForTimeout(400);
  const sel = () => alice.page.evaluate(() => window.sharedcopper.project.tools.selection);
  const client = (x, y) => alice.page.evaluate(([a, b]) => window.sharedcopper.project.toClient(a, b), [x, y]);
  const centre = (it) => ({ x: it.bbox[0] + it.bbox[2] / 2, y: it.bbox[1] + it.bbox[3] / 2 });
  // Symbols a click at their box's centre lands on (a box includes the fields, whose centre can be
  // empty paper), checked with the page's hit test at the zoom shown
  const fresh = async (file) => {
    const symbols = (await items(alice, file)).filter((i) => i.class === "SCH_SYMBOL");
    const hit = await alice.page.evaluate(async (list) => {
      const pr = window.sharedcopper.project;
      const out = [];
      for (const it of list) {
        const p = pr.pane.view.worldToCss(it.bbox[0] + it.bbox[2] / 2, it.bbox[1] + it.bbox[3] / 2);
        const h = p ? await pr.pane.hitTest(p) : null;
        if (h?.symbol?.uuid === it.kiid) out.push(it.kiid);
      }
      return out;
    }, symbols);
    return symbols.filter((s) => hit.includes(s.kiid));
  };
  const settle = () => converge([alice, bob], "T");

  // T1 click selects
  let target = (await fresh(shared))[2];
  {
    const c = await client(centre(target).x, centre(target).y);
    await alice.page.mouse.click(c.x, c.y);
    await alice.page.waitForTimeout(500);
    const s1 = await sel();
    await alice.page.keyboard.press("Escape");
    await alice.page.waitForTimeout(300);
    const s2 = await sel();
    step({ name: "T1 a click selects a symbol; Esc clears", ok: s1.includes(target.kiid) && s2.length === 0, s1, s2 });
  }

  // T2 drag of the selection: eeschema's Drag, wires follow
  {
    const c = await client(centre(target).x, centre(target).y);
    await alice.page.mouse.click(c.x, c.y);
    // (software WebGPU can take longer over a click than a fixed wait)
    await alice.page.waitForFunction((k) => window.sharedcopper.project.tools.selection.includes(k), target.kiid, { timeout: 15000 });
    await alice.page.waitForTimeout(300);
    const k = await alice.page.evaluate(() => window.sharedcopper.project.pane.view.cssPerNm());
    const before = (await serverSheets()).seq;
    await alice.page.mouse.move(c.x, c.y);
    await alice.page.mouse.down();
    for (let i = 1; i <= 8; i++) await alice.page.mouse.move(c.x + (i * 5080000 * k) / 8, c.y, { steps: 1 });
    await alice.page.mouse.up();
    const r = await settle();
    const ops = await alice.page.evaluate(() => window.sharedcopper.project.session.lastOps.map((o) => o.type));
    const after = (await items(alice, shared)).find((i) => i.kiid === target.kiid);
    step({
      name: "T2 dragging the selected symbol drags it, the wires follow",
      ok: r.converged && r.seq > before && after && after.x !== target.x && ops.includes("SCH_SYMBOL") && ops.includes("SCH_LINE"),
      ops, moved: after ? after.x - target.x : null, ...r,
    });
    await alice.page.keyboard.press("Escape");
  }

  // T3 box selection
  {
    const all = await items(alice, shared);
    const xs = all.map((i) => i.bbox[0]), ys = all.map((i) => i.bbox[1]);
    const xe = all.map((i) => i.bbox[0] + i.bbox[2]), ye = all.map((i) => i.bbox[1] + i.bbox[3]);
    const x0 = Math.min(...xs) - 2540000, y0 = Math.min(...ys) - 2540000;
    const x1 = Math.max(...xe) + 2540000, y1 = Math.max(...ye) + 2540000;
    const a = await client(x0, y0), b = await client(x1, y1);
    await alice.page.mouse.move(a.x, a.y);
    await alice.page.mouse.down();
    // (Held still past KiCad's long click: a drag goes on after it)
    await alice.page.waitForTimeout(700);
    for (let i = 1; i <= 6; i++) await alice.page.mouse.move(a.x + ((b.x - a.x) * i) / 6, a.y + ((b.y - a.y) * i) / 6);
    await alice.page.mouse.up();
    // The box's selection is the core's answer to its end
    await alice.page.evaluate(() => window.sharedcopper.project.pane.view.inputSettled());
    const s = await sel();
    step({ name: "T3 a box from empty space selects what is inside", ok: s.length >= all.length / 2, selected: s.length, items: all.length });
    await alice.page.keyboard.press("Escape");
    await alice.page.waitForTimeout(300);
  }

  // T4 R, X, Delete, Ctrl+Z, Ctrl+Y
  {
    target = (await fresh(shared))[3];
    const c = await client(centre(target).x, centre(target).y);
    await alice.page.mouse.click(c.x, c.y);
    await alice.page.waitForTimeout(300);
    const seq0 = (await serverSheets()).seq;
    await alice.page.keyboard.press("r");
    let r = await settle();
    const rotated = r.seq === seq0 + 1;
    await alice.page.keyboard.press("x");
    r = await settle();
    const mirrored = r.seq === seq0 + 2;
    await alice.page.keyboard.press("Delete");
    r = await settle();
    const gone = (await stateOf(bob, target.kiid)).state === null;
    await alice.page.keyboard.press("Control+z");
    r = await settle();
    const back = (await stateOf(bob, target.kiid)).state !== null;
    await alice.page.keyboard.press("Control+y");
    r = await settle();
    const goneAgain = (await stateOf(bob, target.kiid)).state === null;
    await alice.page.keyboard.press("Control+z");
    r = await settle();
    step({ name: "T4 R rotates, X mirrors, Delete deletes, Ctrl+Z / Ctrl+Y undo and redo", ok: rotated && mirrored && gone && back && goneAgain && r.converged, rotated, mirrored, gone, back, goneAgain, ...r });
    await alice.page.keyboard.press("Escape");
  }

  // T5 M: a move that follows the pointer, dropped with a click
  {
    target = (await fresh(shared))[1];
    const c = await client(centre(target).x, centre(target).y);
    const k = await alice.page.evaluate(() => window.sharedcopper.project.pane.view.cssPerNm());
    await alice.page.mouse.move(c.x, c.y);
    await alice.page.waitForTimeout(200);
    await alice.page.keyboard.press("m");
    await alice.page.waitForTimeout(300);
    for (let i = 1; i <= 5; i++) await alice.page.mouse.move(c.x, c.y + (i * 12700000 * k) / 5);
    await alice.page.waitForTimeout(200);
    await alice.page.mouse.click(c.x, c.y + 12700000 * k);
    const r = await settle();
    const after = (await items(alice, shared)).find((i) => i.kiid === target.kiid);
    step({ name: "T5 M moves with the pointer, a click drops", ok: r.converged && after && after.y !== target.y, moved: after ? after.y - target.y : null, ...r });
    await alice.page.keyboard.press("Escape");
  }

  // T6 long press where items overlap: the clarification menu
  {
    const all = await items(alice, shared);
    let found = null;
    for (const it of all) {
      const p = centre(it);
      const r = await alice.page.evaluate(([x, y]) => window.sharedcopper.project.session && window.sharedcopper.project.tools &&
        window.sharedcopper.project.probeDisambiguate(x, y), [p.x, p.y]);
      if (r?.pending?.candidates?.length > 1) {
        found = { p, n: r.pending.candidates.length };
        break;
      }
    }
    if (!found) step({ name: "T6 long press: the clarification menu", ok: false, error: "no point with two candidates" });
    else {
      const c = await client(found.p.x, found.p.y);
      await alice.page.mouse.move(c.x, c.y);
      await alice.page.mouse.down();
      // (Software rendering can be slow to answer: the menu is waited for, not a time)
      const open = await alice.page.waitForFunction(() => window.sharedcopper.project.tools.menu.isOpen, null, { timeout: 10000 }).then(() => true, () => false);
      const labels = await alice.page.evaluate(() => window.sharedcopper.project.tools.menu.labels);
      await alice.page.mouse.up();
      await alice.page.keyboard.press("1");
      await alice.page.waitForTimeout(400);
      const s = await sel();
      step({ name: "T6 a long press where items overlap opens the clarification menu", ok: open && labels.length >= 2 && s.length === 1, labels, selected: s });
      await alice.page.keyboard.press("Escape");
    }
  }

  // T7
  {
    const c = await settle();
    step({ name: "T7 everything converged byte-identically", ok: c.converged, ...c });
  }

  // T8 the selection filter
  {
    // A symbol whose box centre a click selects as the symbol itself (not a field of it, which
    // the filter's Symbols box does not cover)
    target = null;
    for (const t of await fresh(shared)) {
      const p = await client(centre(t).x, centre(t).y);
      await alice.page.mouse.click(p.x, p.y);
      await alice.page.waitForTimeout(300);
      const s = await sel();
      await alice.page.keyboard.press("Escape");
      await alice.page.waitForTimeout(150);
      if (s.length === 1 && s[0] === t.kiid) {
        target = t;
        break;
      }
    }
    if (!target) step({ name: "T8 the selection filter", ok: false, error: "no symbol a click at its centre selects" });
  }
  if (target) {
    const c = await client(centre(target).x, centre(target).y);
    await alice.page.click('#sch-filter [data-category="symbols"]');
    await alice.page.waitForTimeout(300);
    await alice.page.mouse.click(c.x, c.y);
    await alice.page.waitForTimeout(150);
    const flashed = await alice.page.evaluate(() => document.querySelector('#sch-filter [data-category="symbols"]').classList.contains("flash"));
    await alice.page.waitForTimeout(400);
    const s = await sel();
    const tookSymbol = s.includes(target.kiid);
    await alice.page.click('#sch-filter [data-category="symbols"]');
    await alice.page.waitForTimeout(300);
    await alice.page.mouse.click(c.x, c.y);
    await alice.page.waitForTimeout(400);
    const s2 = await sel();
    step({ name: "T8 the selection filter leaves symbols out when off", ok: !tookSymbol && s2.includes(target.kiid), flashed, off: s, on: s2 });
    await alice.page.keyboard.press("Escape");
  }

  // ---- D1..D12 eeschema's drawing tools by mouse and keyboard (Alice), Bob converging
  {
    await alice.page.evaluate(() => window.sharedcopper.project.pane.fit());
    await alice.page.waitForTimeout(400);
    const G = 1270000; // 50 mil, eeschema's wire grid
    const snapG = (v) => Math.round(v / G) * G;
    const sheet = (await alice.page.evaluate(() => window.sharedcopper.project.current()));
    const all = await items(alice, shared);
    const top = Math.min(...all.map((i) => i.bbox[1])), bottom = Math.max(...all.map((i) => i.bbox[1] + i.bbox[3]));
    const left = Math.min(...all.map((i) => i.bbox[0]));
    const pageH = sheet.pageMils[1] * 25400;
    // Empty paper: under everything on the sheet (else above it), at the drawing's left edge
    const freeY = bottom + 12 * G < pageH - 40 * G ? snapG(bottom + 8 * G) : snapG(top - 8 * G);
    const freeX = snapG(left + 4 * G);
    const point = (x, y) => client(x, y);
    const hover = async (x, y) => {
      const p = await point(x, y);
      await alice.page.mouse.move(p.x, p.y, { steps: 2 });
      await alice.page.waitForTimeout(80);
      return p;
    };
    const clickAt = async (x, y, n = 1) => {
      const p = await hover(x, y);
      await alice.page.mouse.click(p.x, p.y, { clickCount: n });
      await alice.page.waitForTimeout(250);
    };
    const drawState = () => alice.page.evaluate(() => window.sharedcopper.project.drawing.state);
    const lastOps = () => alice.page.evaluate(() => window.sharedcopper.project.session.lastOps.map((o) => ({ kind: o.kind, type: o.type, kiid: o.kiid })));
    /** The session's last notes (for a failing step's record). */
    const sessionLog = (p = alice.page) => p.evaluate(() => window.sharedcopper.project.session.log.slice(-8));
    const seqNow = async () => (await serverSheets()).seq;
    const fileNow = async () => (await serverSheets()).files[shared];
    const count = (text, re) => (text.match(re) ?? []).length;
    // An edit reaches the server asynchronously: wait for its seq before checking convergence
    let seqMark = await seqNow();
    const settleEdit = async () => {
      const t0 = Date.now();
      while ((await seqNow()) <= seqMark && Date.now() - t0 < 15000) await new Promise((res) => setTimeout(res, 100));
      const r = await settle();
      seqMark = r.seq ?? seqMark;
      return r;
    };
    const label = async (text, shape) => {
      await alice.page.waitForSelector("#sch-label-dialog[open]", { timeout: 5000 });
      if (text !== null) await alice.page.fill("#sch-label-text", text);
      if (shape) await alice.page.click(`#sch-label-dialog [role=radio][data-value="${shape}"]`);
      await alice.page.keyboard.press("Enter");
      await alice.page.waitForTimeout(300);
    };

    // D1 W where the pointer is: corners at each click, a double click ends the wire
    const a1 = { x: freeX, y: freeY }, b1 = { x: freeX + 10 * G, y: freeY }, c1 = { x: freeX + 10 * G, y: freeY + 6 * G };
    {
      const seq0 = await seqNow();
      await hover(a1.x, a1.y);
      await alice.page.keyboard.press("w");
      await alice.page.waitForTimeout(250);
      const started = await drawState();
      await hover(b1.x, b1.y);
      await clickAt(b1.x, b1.y);
      await hover(c1.x, c1.y);
      const p = await point(c1.x, c1.y);
      await alice.page.mouse.dblclick(p.x, p.y);
      const r = await settleEdit();
      const ops = await lastOps();
      const st = await drawState();
      step({
        name: "D1 W draws a wire from the pointer, clicks add corners, a double click ends it",
        ok: started.tool === "wire" && started.drawing === true && st.drawing === false && r.converged && r.seq === seq0 + 1 &&
          ops.filter((o) => o.kind === "add" && o.type === "SCH_LINE").length >= 2,
        started, ops, ...r,
      });
    }

    // D2 a wire ending on another wire's middle: eeschema ends it there, adds a junction, breaks the wire
    const mid = { x: snapG((a1.x + b1.x) / 2), y: a1.y };
    {
      const seq0 = await seqNow();
      await hover(mid.x, mid.y - 6 * G);
      await alice.page.keyboard.press("w");
      await alice.page.waitForTimeout(200);
      await clickAt(mid.x, mid.y);
      const r = await settleEdit();
      const ops = await lastOps();
      const st = await drawState();
      step({
        name: "D2 a wire ending on a wire ends there, with a junction, the wire broken",
        ok: st.drawing === false && r.converged && r.seq === seq0 + 1 && ops.some((o) => o.kind === "add" && o.type === "SCH_JUNCTION") &&
          ops.some((o) => o.kind === "modify" && o.type === "SCH_LINE") && ops.filter((o) => o.kind === "add" && o.type === "SCH_LINE").length >= 2,
        ops, ...r,
      });
    }
    const junctionKiid = (await lastOps()).find((o) => o.type === "SCH_JUNCTION")?.kiid ?? null;

    // D3 L: eeschema's label dialog, R turns it before the click that places it on the wire
    {
      const at = { x: snapG(a1.x + 2 * G), y: a1.y };
      const before = count(await fileNow(), /\(label "D3_NET"/g);
      await hover(at.x, at.y);
      await alice.page.keyboard.press("l");
      await label("D3_NET", null);
      const placing = (await drawState()).placing;
      await alice.page.keyboard.press("r");
      await alice.page.waitForTimeout(200);
      await clickAt(at.x, at.y);
      const r = await settleEdit();
      const text = await fileNow();
      const angle = /\(label "D3_NET"\s*\(at [-\d.]+ [-\d.]+ (\d+)\)/.exec(text)?.[1] ?? null;
      step({ name: "D3 L opens the label dialog; the label follows, R turns it, a click places it", ok: placing === true && r.converged && count(text, /\(label "D3_NET"/g) === before + 1 && angle !== null && angle !== "0", angle, ...r });
    }

    // D3b several labels at once: Shift+Enter or a pasted list, then a click for each; Esc drops the rest
    {
      const at = (i) => ({ x: freeX + 36 * G, y: freeY + 2 * i * G });
      const seq0 = await seqNow();
      await hover(at(0).x, at(0).y);
      await alice.page.keyboard.press("l");
      await alice.page.waitForSelector("#sch-label-dialog[open]", { timeout: 5000 });
      await alice.page.keyboard.type("D3B_0");
      const one = await alice.page.textContent("#sch-label-note");
      await alice.page.keyboard.press("Shift+Enter");
      await alice.page.keyboard.type("D3B_1");
      await alice.page.keyboard.press("Shift+Enter");
      await alice.page.keyboard.press("Shift+Enter");
      await alice.page.keyboard.type(" D3B_2 ");
      await alice.page.keyboard.press("Shift+Enter");
      await alice.page.keyboard.type("D3B_3");
      const four = await alice.page.textContent("#sch-label-note");
      await alice.page.screenshot({ path: join(out, "several-labels.png") });
      await alice.page.keyboard.press("Enter");
      const nth = () => /\((\d) of 4\)/.exec(document.querySelector("#sch-draw-hint")?.textContent ?? "")?.[1] ?? null;
      const hint = async (n) => {
        await alice.page.waitForFunction((want) => document.querySelector("#sch-draw-hint")?.textContent.includes(`(${want} of 4)`), n, { timeout: 10000 }).catch(() => {});
        return alice.page.evaluate(nth);
      };
      const hints = [];
      for (let i = 0; i < 3; i++) {
        hints.push(await hint(i + 1));
        await hover(at(i).x, at(i).y);
        await clickAt(at(i).x, at(i).y);
      }
      hints.push(await hint(4));
      await alice.page.keyboard.press("Escape");
      const r = await settleEdit();
      const text = await fileNow();
      const placed = [0, 1, 2, 3].map((i) => count(text, new RegExp(`\\(label "D3B_${i}"`, "g")));
      const st = await drawState();
      const seq = await seqNow();
      step({ name: "D3b several labels entered at once follow one after another, each its own edit; Esc drops the rest", ok: r.converged && placed.join() === "1,1,1,0" && hints.join() === "1,2,3,4" && !/\d/.test(one) && /^4 labels/.test(four) && !st.placing && st.tool === "label" && seq === seq0 + 3, placed, hints, one, four, tool: st.tool, edits: seq - seq0 });
      await alice.page.keyboard.press("Escape");
    }

    // D4 Ctrl+L: a global label with the Output shape
    {
      // Off the wire: on it, the wire's driving label (D3) would name it without the dialog
      const at = { x: c1.x + 4 * G, y: c1.y + 4 * G };
      await hover(at.x, at.y);
      await alice.page.keyboard.press("Control+l");
      await label("D4_OUT", "output");
      await clickAt(at.x, at.y);
      const r = await settleEdit();
      const text = await fileNow();
      step({ name: "D4 Ctrl+L places a global label with the shape chosen", ok: r.converged && /\(global_label "D4_OUT"\s*\(shape output\)/.test(text), ...r });
    }

    // D5 H: a hierarchical label, bidirectional
    {
      const at = { x: freeX + 20 * G, y: freeY };
      await hover(at.x, at.y);
      await alice.page.keyboard.press("h");
      await label("D5_HIER", "bidirectional");
      await clickAt(at.x, at.y);
      const r = await settleEdit();
      const text = await fileNow();
      step({ name: "D5 H places a hierarchical label", ok: r.converged && /\(hierarchical_label "D5_HIER"\s*\(shape bidirectional\)/.test(text), ...r });
    }
    await alice.page.keyboard.press("Escape");
    await alice.page.keyboard.press("Escape");
    await alice.page.waitForTimeout(200);

    // D6 Q places a no-connect flag at the pointer; Q there again removes it (eeschema's toggle)
    {
      const at = { x: freeX + 26 * G, y: freeY + 4 * G };
      const before = count(await fileNow(), /\(no_connect/g);
      await hover(at.x, at.y);
      await alice.page.keyboard.press("q");
      let r = await settleEdit();
      const placed = count(await fileNow(), /\(no_connect/g);
      const opsPlaced = await lastOps();
      await alice.page.keyboard.press("q");
      r = await settleEdit();
      const removed = count(await fileNow(), /\(no_connect/g);
      const opsRemoved = await lastOps();
      step({
        name: "D6 Q places a no-connect flag, Q on it again removes it",
        ok: r.converged && placed === before + 1 && removed === before && opsPlaced.some((o) => o.kind === "add" && o.type === "SCH_NO_CONNECT") &&
          opsRemoved.some((o) => o.kind === "remove" && o.type === "SCH_NO_CONNECT"),
        before, placed, removed, ...r,
      });
      await alice.page.keyboard.press("Escape");
    }

    // D7 J: refused where nothing joins (the middle of one wire), placed where wires meet
    {
      const seq0 = await seqNow();
      await hover(c1.x, snapG((b1.y + c1.y) / 2));
      await alice.page.keyboard.press("j");
      await alice.page.waitForTimeout(400);
      const refusedSeq = await seqNow();
      const status = await alice.page.evaluate(() => document.getElementById("status")?.textContent ?? "");
      // The junction D2 made, deleted, then J at that T again
      let replaced = false;
      if (junctionKiid) {
        await alice.page.keyboard.press("Escape");
        const removed = await alice.page.evaluate((k) => window.sharedcopper.project.remove([k]), junctionKiid);
        await settleEdit();
        await alice.page.evaluate(() => window.sharedcopper.project.pane.fit());
        await alice.page.evaluate(() => window.sharedcopper.project.pane.view.drawn());
        await hover(mid.x, mid.y);
        await alice.page.keyboard.press("j");
        await settleEdit();
        replaced = removed.ok && (await lastOps()).some((o) => o.kind === "add" && o.type === "SCH_JUNCTION");
      }
      const r = await settle();
      step({ name: "D7 J refuses a junction where nothing joins and places one where wires meet", ok: refusedSeq === seq0 && /joinable/.test(status) && replaced && r.converged, status, replaced, ...r });
      await alice.page.keyboard.press("Escape");
    }

    // D8 B: a bus, End finishes it
    {
      const before = count(await fileNow(), /\(bus\s/g);
      const a = { x: freeX, y: freeY + 12 * G }, b = { x: freeX + 12 * G, y: freeY + 12 * G };
      await hover(a.x, a.y);
      await alice.page.keyboard.press("b");
      await alice.page.waitForTimeout(200);
      await hover(b.x, b.y);
      await clickAt(b.x, b.y);
      await hover(b.x, b.y + 4 * G);
      await alice.page.keyboard.press("End");
      const r = await settleEdit();
      const after = count(await fileNow(), /\(bus\s/g);
      step({ name: "D8 B draws a bus, End finishes it", ok: r.converged && after >= before + 2 && (await drawState()).drawing === false, before, after, ...r });
    }

    // D9 Z: a wire-to-bus entry on the bus, turned with R before the click
    {
      const before = count(await fileNow(), /\(bus_entry/g);
      const at = { x: freeX + 6 * G, y: freeY + 12 * G };
      await hover(at.x, at.y);
      await alice.page.keyboard.press("Escape");
      await alice.page.waitForTimeout(150);
      await alice.page.click('#sch-draw [data-tool="busEntry"]');
      await alice.page.waitForTimeout(150);
      await hover(at.x, at.y);
      await alice.page.keyboard.press("r");
      await alice.page.waitForTimeout(150);
      await clickAt(at.x, at.y);
      const r = await settleEdit();
      const after = count(await fileNow(), /\(bus_entry/g);
      step({ name: "D9 the Bus Entry tool places a wire-to-bus entry, R turns it first", ok: r.converged && after === before + 1, before, after, ...r });
      await alice.page.keyboard.press("Escape");
    }

    // D10 T: text from the text dialog
    {
      const at = { x: freeX + 30 * G, y: freeY + 10 * G };
      await hover(at.x, at.y);
      await alice.page.keyboard.press("t");
      await alice.page.waitForSelector("#symbol-text[open]", { timeout: 5000 });
      await alice.page.keyboard.type("D10 note");
      await alice.page.keyboard.press("Enter");
      await alice.page.keyboard.type("on two lines");
      await alice.page.keyboard.press("Control+Enter");
      await alice.page.waitForTimeout(300);
      await clickAt(at.x, at.y);
      const r = await settleEdit();
      step({ name: "D10 T places text, on two lines", ok: r.converged && /\(text "D10 note\\non two lines"/.test(await fileNow()), ...r });
      await alice.page.keyboard.press("Escape");
      await alice.page.keyboard.press("Escape");
    }

    // D11 a click on a wire's free end (Select tool) starts a wire there, as eeschema does
    {
      await alice.page.waitForTimeout(200);
      const tool0 = (await drawState()).tool;
      const seq0 = await seqNow();
      await clickAt(a1.x, a1.y);
      const st = await drawState();
      await hover(a1.x - 6 * G, a1.y);
      const p = await point(a1.x - 6 * G, a1.y - 4 * G);
      await alice.page.mouse.move(p.x, p.y, { steps: 2 });
      await alice.page.mouse.dblclick(p.x, p.y);
      const r = await settleEdit();
      step({ name: "D11 a click on a free wire end starts a wire there", ok: tool0 === "" && st.tool === "wire" && st.drawing === true && r.converged && r.seq === seq0 + 1, tool0, st, ...r });
      await alice.page.keyboard.press("Escape");
      await alice.page.keyboard.press("Escape");
    }

    // D12 R during a move turns the moving symbol (eeschema's move loop), the click drops it
    {
      // A symbol a click at its centre takes alone (T8's): M there moves it without the clarification menu
      const t = target ?? (await fresh(shared))[0];
      const angleOf = async (kiid) => {
        const s = await stateOf(alice, kiid);
        const text = s.state ? Buffer.from(s.state, "base64").toString("utf8") : "";
        return /\(lib_id "[^"]*"\)\s*\(at [-\d.]+ [-\d.]+ (\d+)\)/.exec(text)?.[1] ?? null;
      };
      const before = await angleOf(t.kiid);
      const c = await client(centre(t).x, centre(t).y);
      await alice.page.mouse.move(c.x, c.y);
      await alice.page.waitForTimeout(150);
      await alice.page.keyboard.press("m");
      await alice.page.waitForTimeout(300);
      const k = await alice.page.evaluate(() => window.sharedcopper.project.pane.view.cssPerNm());
      await alice.page.mouse.move(c.x + 5080000 * k, c.y, { steps: 3 });
      await alice.page.keyboard.press("r");
      await alice.page.waitForTimeout(300);
      await alice.page.mouse.move(c.x + 7620000 * k, c.y, { steps: 2 });
      await alice.page.mouse.click(c.x + 7620000 * k, c.y);
      const r = await settleEdit();
      const after = await angleOf(t.kiid);
      step({ name: "D12 R during a move turns the moving symbol; a click drops it", ok: r.converged && before !== null && after !== null && before !== after, before, after, ops: await lastOps(), ...r });
      await alice.page.keyboard.press("Escape");
    }

    // M1 M where what is under the pointer is ambiguous: eeschema's clarification menu (the move
    // tool's RequestSelection()), then the item picked moves
    {
      await alice.page.evaluate(() => window.sharedcopper.project.pane.fit());
      await alice.page.waitForTimeout(400);
      const found = await alice.page.evaluate(async (file) => {
        const pr = window.sharedcopper.project;
        const box = document.getElementById("sch-canvas").getBoundingClientRect();
        for (const it of (await pr.items(file)).slice(0, 300)) {
          // on the canvas, where the pointer can be
          const c = pr.toClient(it.x, it.y);
          if (!c || c.x < box.left + 20 || c.y < box.top + 20 || c.x > box.right - 20 || c.y > box.bottom - 20) continue;
          const r = await pr.probeMove(it.x, it.y);
          if (r.pending?.candidates?.length >= 2) return { x: it.x, y: it.y, candidates: r.pending.candidates };
        }
        return null;
      }, shared);
      await alice.page.keyboard.press("Escape");
      if (!found) step({ name: "M1 M where the item is ambiguous: the clarification menu", ok: false, error: "no item position where M asks" });
      else {
        const seq0 = await seqNow();
        const c = await client(found.x, found.y);
        await alice.page.mouse.move(c.x, c.y);
        await alice.page.waitForTimeout(150);
        await alice.page.keyboard.press("m");
        await alice.page.waitForTimeout(400);
        const menu = await alice.page.evaluate(() => {
          const m = window.sharedcopper.project.tools.menu;
          return { open: m.isOpen, labels: m.labels };
        });
        await alice.page.keyboard.press("1");
        await alice.page.waitForTimeout(400);
        const moving = await alice.page.evaluate(() => window.sharedcopper.project.tools.selection);
        const k = await alice.page.evaluate(() => window.sharedcopper.project.pane.view.cssPerNm());
        await alice.page.mouse.move(c.x + 5080000 * k, c.y, { steps: 3 });
        await alice.page.mouse.click(c.x + 5080000 * k, c.y);
        const r = await settleEdit();
        const ops = await lastOps();
        step({
          name: "M1 M where the item is ambiguous opens the clarification menu; the item picked moves",
          ok: menu.open && menu.labels.length >= 2 && moving.length >= 1 && r.converged && r.seq === seq0 + 1 && ops.length > 0,
          menu, moving, picked: found.candidates[0], ops, ...r,
        });
        await alice.page.keyboard.press("Escape");
      }
    }

    {
      const c = await settle();
      step({ name: "D13 everything converged byte-identically after the drawing", ok: c.converged, ...c });
    }

    // ---- S1..S7 symbols from the pinned libraries (eeschema's chooser), the Properties panel
    const chooserOpen = () => alice.page.waitForSelector("#sch-symbol-chooser[open]", { timeout: 15000 });
    const pickSymbol = async (lib, name) => {
      await chooserOpen();
      await alice.page.evaluate(([l, n]) => window.sharedcopper.project.chooser.pick(l, n), [lib, name]);
      await alice.page.waitForTimeout(300);
    };
    const placeButton = async () => {
      await alice.page.click("#sch-symbol-chooser button[type=submit]");
      // The symbol is in hand once the core has it (the chooser closes first)
      await alice.page.waitForFunction(() => window.sharedcopper.project.drawing.state.placing, null, { timeout: 15000 });
    };
    const countIn = async (re) => count(await fileNow(), re);
    /** The server's file once it matches (the last edit may still be on its way), within 10 s. */
    const fileMatching = async (re) => {
      let text = await fileNow();
      for (const t0 = Date.now(); !re.test(text) && Date.now() - t0 < 10000; text = await fileNow()) await new Promise((res) => setTimeout(res, 150));
      return text;
    };
    /** Select an item and wait for the Properties panel to show it. */
    const inspect = async (kiid) => {
      await alice.page.evaluate((k) => window.sharedcopper.project.tools.select([k]), kiid);
      await alice.page.waitForFunction((k) => window.sharedcopper.project.inspector.shown?.kiid === k, kiid, { timeout: 10000 });
    };

    // S1 A: the chooser (search, preview), R before the click, a click places an annotated R
    {
      const at = { x: freeX + 40 * G, y: freeY };
      const before = await countIn(/\(lib_id "Device:R"\)/g);
      await hover(at.x, at.y);
      await alice.page.keyboard.press("a");
      await chooserOpen();
      await alice.page.fill("#sch-symbol-chooser input[type=search]", "Device:R resistor");
      await alice.page.waitForTimeout(400);
      const listed = await alice.page.evaluate(() => [...document.querySelectorAll("#sch-symbol-chooser [role=option] .sym-name")].slice(0, 5).map((e) => e.textContent));
      await pickSymbol("Device", "R");
      const preview = await alice.page.evaluate(() => {
        const img = document.querySelector("#sch-symbol-chooser .sym-preview");
        return { src: img?.getAttribute("src")?.slice(0, 5), w: img?.naturalWidth ?? 0 };
      });
      await placeButton();
      await alice.page.waitForTimeout(400);
      const placing = (await drawState()).placing;
      await alice.page.keyboard.press("r");
      await alice.page.waitForTimeout(200);
      await clickAt(at.x, at.y);
      const r = await settleEdit();
      const text = await fileNow();
      const ops = await lastOps();
      // A symbol in a shared sheet file keeps each placement's reference in its instances
      const annotated = /\(lib_id "Device:R"\)[\s\S]*?\(reference "R\d+"\)/.test(text);
      step({
        name: "S1 A opens the chooser; the symbol follows the pointer, R turns it, a click places it (annotated)",
        ok: listed.includes("Device:R") && preview.src === "blob:" && preview.w > 0 && placing === true && r.converged &&
          (await countIn(/\(lib_id "Device:R"\)/g)) === before + 1 && annotated && ops.some((o) => o.kind === "add" && o.type === "SCH_SYMBOL"),
        listed, preview, ops, placing, annotated, ...r,
      });
      // The tool goes back to the chooser on the next click, as eeschema's: Esc ends it
      await alice.page.keyboard.press("Escape");
      await alice.page.keyboard.press("Escape");
      await alice.page.waitForTimeout(200);
    }

    // S2 P: power symbols only, GND placed
    {
      const at = { x: freeX + 44 * G, y: freeY + 8 * G };
      const before = await countIn(/\(lib_id "power:GND"\)/g);
      await hover(at.x, at.y);
      await alice.page.keyboard.press("p");
      await chooserOpen();
      await alice.page.fill("#sch-symbol-chooser input[type=search]", "GND");
      await alice.page.waitForTimeout(400);
      // eeschema's P filters by the power flag (most power symbols are in the power library, not all)
      // (the project's own power symbols too, marked)
      const onlyPower = await alice.page.evaluate(async () => {
        const symbols = window.sharedcopper.project.symbols;
        const listed = [...window.sharedcopper.project.chooser.list.querySelectorAll(".sym-name")].map((e) => e.textContent);
        const power = new Set(symbols.index.symbols.filter((s) => s[5]).map((s) => `${s[0]}:${s[1]}`));
        const own = (await symbols.core.request("sharedcopper.libs.v1.Symbols", {})).libs;
        for (const l of own) for (const [name, , , , isPower] of l.symbols) if (isPower) power.add(`${l.nickname}:${name} · ${l.scope}`);
        return listed.length > 0 && listed.every((n) => power.has(n)) && listed.includes("power:GND");
      });
      await pickSymbol("power", "GND");
      await placeButton();
      await alice.page.waitForTimeout(400);
      await clickAt(at.x, at.y);
      const r = await settleEdit();
      step({ name: "S2 P offers power symbols only; GND placed", ok: onlyPower && r.converged && (await countIn(/\(lib_id "power:GND"\)/g)) === before + 1, onlyPower, ...r });
      await alice.page.keyboard.press("Escape");
      await alice.page.keyboard.press("Escape");
      await alice.page.waitForTimeout(200);
    }

    // S3 a multi-unit symbol with Place All Units: each click places the next unit
    {
      const at = { x: freeX + 52 * G, y: freeY };
      const before = await countIn(/\(lib_id "Amplifier_Operational:LM358"\)/g);
      await hover(at.x, at.y);
      await alice.page.click('#sch-draw [data-tool="symbol"]');
      await alice.page.waitForTimeout(200);
      await clickAt(at.x, at.y);
      await pickSymbol("Amplifier_Operational", "LM358");
      const units = await alice.page.evaluate(() => document.querySelectorAll("#sch-symbol-chooser .sym-units [role=radio]").length);
      await alice.page.click('#sch-symbol-chooser .sym-options [role=switch]:nth-of-type(2)');
      await placeButton();
      await alice.page.waitForTimeout(400);
      const seq0 = await seqNow();
      const placedUnits = [];
      for (let u = 0; u < units; u++) {
        const st = await drawState();
        placedUnits.push(st.symbol?.unit ?? null);
        await clickAt(at.x + u * 12 * G, at.y);
        await alice.page.waitForTimeout(300);
      }
      const r = await settleEdit();
      const after = await countIn(/\(lib_id "Amplifier_Operational:LM358"\)/g);
      const st = await drawState();
      step({
        name: "S3 Place All Units: each click places the next unit of LM358",
        ok: units >= 2 && after === before + units && placedUnits.join(",") === Array.from({ length: units }, (_, i) => i + 1).join(",") && st.placing === false && r.converged && r.seq >= seq0 + units,
        units, placedUnits, before, after, ...r,
      });
      await alice.page.keyboard.press("Escape");
      await alice.page.waitForTimeout(200);
    }

    // S8 De Morgan: the chooser offers 74LS00's body styles; Alternate is previewed and placed
    {
      // past S3's units, in the same free row
      const at = { x: freeX + 96 * G, y: freeY };
      const re = /\(lib_id "74xx:74LS00"\)[\s\S]{0,200}?\(body_style 2\)/g;
      const before = await countIn(re);
      await hover(at.x, at.y);
      await alice.page.click('#sch-draw [data-tool="symbol"]');
      await alice.page.waitForTimeout(200);
      await clickAt(at.x, at.y);
      await pickSymbol("74xx", "74LS00");
      const styles = alice.page.locator('#sch-symbol-chooser [role=radiogroup][aria-label="Body style"]');
      const offered = (await styles.count()) === 1 ? await styles.locator("[role=radio]").allTextContents() : [];
      const svg0 = await alice.page.evaluate(() => document.querySelector("#sch-symbol-chooser img")?.src ?? "");
      if (offered.length) await styles.locator("[role=radio]", { hasText: "Alternate" }).click();
      await alice.page.waitForTimeout(600);
      const svg1 = await alice.page.evaluate(() => document.querySelector("#sch-symbol-chooser img")?.src ?? "");
      await placeButton();
      await alice.page.waitForTimeout(400);
      const seq0 = await seqNow();
      await clickAt(at.x, at.y);
      // 74LS00 has more units: the tool offers the next one (incoming groups held meanwhile); Esc ends it
      await alice.page.waitForTimeout(300);
      await alice.page.keyboard.press("Escape");
      const r = await settleEdit();
      const after = await countIn(re);
      step({
        name: "S8 De Morgan: the chooser offers Standard and Alternate; the Alternate body is placed",
        ok: offered.join(",") === "Standard,Alternate" && svg1 !== svg0 && after === before + 1 && r.converged && r.seq === seq0 + 1,
        offered, previewChanged: svg1 !== svg0, before, after, ...r,
      });
    }

    // S4 the Properties panel: a symbol's Value, Do not Populate, its Footprint field, a new field
    {
      const t = (await items(alice, shared)).filter((i) => i.class === "SCH_SYMBOL").find((i) => i.kiid);
      await inspect(t.kiid);
      const valueInput = alice.page.locator("#sch-props .props-row", { hasText: "Value" }).first().locator("input");
      await valueInput.fill("S4_VALUE");
      await valueInput.press("Enter");
      let r = await settleEdit();
      const valueSet = (await fileNow()).includes('"S4_VALUE"');
      const dnp0 = await countIn(/\(dnp yes\)/g);
      await alice.page.locator("#sch-props [role=switch]", { hasText: "Do not Populate" }).click();
      r = await settleEdit();
      const dnp = (await countIn(/\(dnp yes\)/g)) === dnp0 + 1;
      const fp = alice.page.locator("#sch-props .props-field", { hasText: "Footprint" }).locator("input");
      await fp.fill("Resistor_SMD:R_0603_1608Metric");
      await fp.press("Enter");
      r = await settleEdit();
      const fpSet = (await fileNow()).includes('"Resistor_SMD:R_0603_1608Metric"');
      await alice.page.fill('#sch-props input[aria-label="New field name"]', "MPN");
      await alice.page.fill('#sch-props input[aria-label="New field value"]', "S4-MPN-1");
      await alice.page.locator("#sch-props button", { hasText: "Add Field" }).click();
      r = await settleEdit();
      const added = /\(property\s+"MPN"\s+"S4-MPN-1"/.test(await fileMatching(/"S4-MPN-1"/));
      const bobSees = (await bob.page.evaluate(() => window.sharedcopper.project.save()))[shared]?.includes('"S4-MPN-1"');
      step({ name: "S4 the Properties panel sets a symbol's value, Do not Populate, its footprint, and a new field", ok: valueSet && dnp && fpSet && added && bobSees === true && r.converged, valueSet, dnp, fpSet, added, bobSees, ...r });
      await alice.page.keyboard.press("Escape");
    }

    // S5 a label's text and a global label's shape from the panel
    {
      const all = await items(alice, shared);
      const glabel = all.find((i) => i.class === "SCH_GLOBALLABEL");
      let shapeSet = false;
      if (glabel) {
        await inspect(glabel.kiid);
        const shapes = alice.page.locator("#sch-props .props-row", { hasText: "Shape" }).first();
        await shapes.locator("[role=radio]", { hasText: "Input" }).click();
        await settleEdit();
        shapeSet = /\(global_label "D4_OUT"\s*\(shape input\)/.test(await fileNow());
      }
      const label = all.find((i) => i.class === "SCH_LABEL");
      await inspect(label.kiid);
      const names = await alice.page.evaluate(() => window.sharedcopper.project.inspector.shown?.properties.map((p) => p.name) ?? []);
      const textInput = alice.page.locator("#sch-props .props-row", { hasText: /^Text/ }).first().locator("input");
      await textInput.fill("S5_NET");
      await textInput.press("Enter");
      const r = await settleEdit();
      const renamed = (await fileMatching(/\(label "S5_NET"/)).includes('(label "S5_NET"');
      step({ name: "S5 a label's text and a global label's shape from the Properties panel", ok: shapeSet && renamed && r.converged, shapeSet, renamed, names, ...r });
      await alice.page.keyboard.press("Escape");
    }

    // S6 Ctrl+Z undoes the panel's edit in one step
    {
      await alice.page.keyboard.press("Control+z");
      const r = await settleEdit();
      step({ name: "S6 Ctrl+Z undoes a Properties edit in one step", ok: r.converged && !(await fileNow()).includes('(label "S5_NET"'), ...r });
    }

    // ---- K1..K6 eeschema's clipboard (Ctrl+C / Ctrl+X / Ctrl+V / Ctrl+D), N1..N2 Annotate,
    // H1..H4 hierarchical sheets and Sync Sheet Pins (increment 5)
    const rootFile = "complex_hierarchy.kicad_sch";
    const rootPath = () => sheetsOf.find((s) => s.file === rootFile).path;
    const sharedPath = () => sheetsOf.find((s) => s.file === shared).path;
    const show = async (path) => {
      await alice.page.evaluate((p) => window.sharedcopper.project.showSheet(p), path);
      await alice.page.waitForTimeout(300);
    };
    const moving = () => alice.page.evaluate(() => !!window.sharedcopper.project.tools.moving);
    const serverFile = async (f) => (await serverSheets()).files[f] ?? "";
    /** Free paper on the root sheet (right of its drawing), on the grid. */
    const rootFree = async (dy = 0) => {
      const all = await items(alice, rootFile);
      const right = Math.max(...all.map((i) => i.bbox[0] + i.bbox[2]));
      const top = Math.min(...all.map((i) => i.bbox[1]));
      return { x: snapG(right + 10 * G), y: snapG(top + 10 * G + dy) };
    };
    const zoomTo = async (p) => {
      await alice.page.evaluate(([cx, cy]) => window.sharedcopper.project.pane.setViewport({ cx, cy, nmPerCssPixel: 25400 }), [p.x, p.y]);
      await alice.page.waitForTimeout(300);
    };
    await alice.ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });

    // K1 Ctrl+C on a symbol of the shared sheet, Ctrl+V on the root: the copy follows the pointer, a click drops it
    let copiedText = "";
    {
      await show(sharedPath());
      const sym = (await items(alice, shared)).filter((i) => i.class === "SCH_SYMBOL")[1];
      const at = await alice.page.evaluate((k) => window.sharedcopper.project.showAndSelect([k]), sym.kiid);
      await hover(at.x, at.y);
      await alice.page.keyboard.press("Control+c");
      await alice.page.waitForTimeout(500);
      copiedText = await alice.page.evaluate(() => navigator.clipboard.readText().catch(() => ""));
      await alice.page.keyboard.press("Escape");
      await show(rootPath());
      const p = await rootFree();
      await zoomTo(p);
      const seq0 = await seqNow();
      const before = count(await serverFile(rootFile), /\(symbol\s*\(lib_id/g);
      await hover(p.x, p.y);
      await alice.page.keyboard.press("Control+v");
      await alice.page.waitForTimeout(600);
      const following = await moving();
      await hover(p.x + 4 * G, p.y + 2 * G);
      await clickAt(p.x + 4 * G, p.y + 2 * G);
      const r = await settleEdit();
      const after = count(await serverFile(rootFile), /\(symbol\s*\(lib_id/g);
      const ops = await lastOps();
      step({
        name: "K1 Ctrl+C on a symbol, Ctrl+V on another sheet: the copy follows the pointer, a click drops it",
        ok: copiedText.includes("(symbol") && following && r.converged && r.seq === seq0 + 1 && after === before + 1 && ops.some((o) => o.kind === "add" && o.type === "SCH_SYMBOL"),
        clipboard: copiedText.slice(0, 80), following, before, after, ops, ...r,
      });
    }

    // K2 Ctrl+X on a wire (gone), Ctrl+V elsewhere on the same sheet (back as a new wire)
    {
      await show(sharedPath());
      const wire = (await items(alice, shared)).filter((i) => i.class === "SCH_LINE")[2];
      const at = await alice.page.evaluate((k) => window.sharedcopper.project.showAndSelect([k]), wire.kiid);
      await hover(at.x, at.y);
      const seq0 = await seqNow();
      await alice.page.keyboard.press("Control+x");
      let r = await settleEdit();
      const gone = (await stateOf(bob, wire.kiid)).state === null;
      const cutText = await alice.page.evaluate(() => navigator.clipboard.readText().catch(() => ""));
      await hover(at.x, at.y + 4 * G);
      await alice.page.keyboard.press("Control+v");
      await alice.page.waitForTimeout(600);
      await clickAt(at.x, at.y + 4 * G);
      r = await settleEdit();
      const ops = await lastOps();
      step({
        name: "K2 Ctrl+X cuts a wire; Ctrl+V pastes it elsewhere",
        ok: gone && /\((wire|bus)\b/.test(cutText) && r.converged && r.seq === seq0 + 2 && ops.some((o) => o.kind === "add" && o.type === "SCH_LINE"),
        gone, ops, cutText: cutText.slice(0, 120), log: await sessionLog(), ...r,
      });
    }

    // K3 Ctrl+D duplicates the item under the pointer; it follows the pointer; K4 Esc drops a paste
    {
      const sym = (await items(alice, shared)).filter((i) => i.class === "SCH_SYMBOL")[2];
      const at = await alice.page.evaluate((k) => window.sharedcopper.project.showAndSelect([k]), sym.kiid);
      await alice.page.keyboard.press("Escape");
      await hover(at.x, at.y);
      const seq0 = await seqNow();
      const before = count(await serverFile(shared), /\(symbol\s*\(lib_id/g);
      await alice.page.keyboard.press("Control+d");
      await alice.page.waitForTimeout(600);
      const following = await moving();
      await hover(at.x + 6 * G, at.y);
      await clickAt(at.x + 6 * G, at.y);
      let r = await settleEdit();
      const after = count(await serverFile(shared), /\(symbol\s*\(lib_id/g);
      step({ name: "K3 Ctrl+D duplicates the symbol under the pointer; a click drops it", ok: following && r.converged && r.seq === seq0 + 1 && after === before + 1, following, before, after, log: await sessionLog(), ...r });

      const seq1 = await seqNow();
      await hover(at.x, at.y + 4 * G);
      await alice.page.keyboard.press("Control+v");
      await alice.page.waitForTimeout(600);
      const started = await moving();
      await alice.page.keyboard.press("Escape");
      await alice.page.waitForTimeout(800);
      r = await converge([alice, bob], "K4");
      step({ name: "K4 Esc drops a paste in progress: nothing changes", ok: started && !(await moving()) && r.converged && r.seq === seq1, started, ...r });
    }

    // K7 Import Graphics: an SVG of two shapes as one group, on the pointer until a click; with Place at, as typed
    {
      await show(rootPath());
      const p = await rootFree();
      await zoomTo(p);
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="5mm" viewBox="0 0 10 5"><path fill="none" stroke="#000" stroke-width="0.2" d="M1 1L10 1L10 5"/><path fill="none" stroke="#000" stroke-width="0.2" d="M1 1L1 5L10 5"/></svg>');
      const importing = (yes) => alice.page.waitForFunction((y) => document.querySelector("#sch-import-gfx").open === y, yes, { timeout: 60000 });
      const importFile = async (placeAt) => {
        await importing(true);
        const picker = alice.page.waitForEvent("filechooser", { timeout: 30000 });
        await alice.page.locator("#sch-import-gfx button", { hasText: "Choose File" }).click();
        await (await picker).setFiles({ name: "corner.svg", mimeType: "image/svg+xml", buffer: svg });
        await alice.page.waitForFunction(() => document.querySelector('#sch-import-gfx input[data-control="width"]').value, null, { timeout: 60000 });
        if (placeAt) {
          await alice.page.locator('#sch-import-gfx [data-control="placeAt"]').click();
          await alice.page.locator('#sch-import-gfx input[data-control="x"]').fill(String(placeAt[0]));
          await alice.page.locator('#sch-import-gfx input[data-control="y"]').fill(String(placeAt[1]));
        }
        await alice.page.screenshot({ path: join(out, "import-graphics.png") });
        await alice.page.locator("#sch-import-gfx button[type=submit]").click();
        await importing(false);
      };
      // (where each polyline starts, and the groups)
      const read = async () => {
        const text = await serverFile(rootFile);
        return { groups: count(text, /\(group "/g), starts: [...text.matchAll(/\(polyline\s*\(pts\s*\(xy ([-\d.]+) ([-\d.]+)\)/g)].map((m) => `${m[1]},${m[2]}`) };
      };
      const before = await read();
      const seq0 = await seqNow();
      await hover(p.x, p.y);
      await alice.page.click('#sch-draw [data-action="importGraphics"]');
      await importFile();
      const following = await moving();
      await hover(p.x + 2 * G, p.y);
      await clickAt(p.x + 2 * G, p.y);
      const r1 = await settleEdit();
      const one = await read();
      // (1 mm in from the drawing's origin)
      const at = `${+((p.x + 2 * G) / 1e6 + 1).toFixed(4)},${+(p.y / 1e6 + 1).toFixed(4)}`;
      await alice.page.keyboard.press("Control+Shift+F");
      await importFile([21.3, 33.7]);
      const r2 = await settleEdit();
      const two = await read();
      await alice.page.keyboard.press("Control+z");
      await settleEdit();
      await alice.page.keyboard.press("Control+z");
      const u = await settleEdit();
      const back = await read();
      const n = (s, w) => s.starts.filter((x) => x === w).length;
      step({
        name: "K7 Import Graphics: an SVG's shapes as one group follow the pointer to a click; with Place at they go where that says",
        ok:
          following && r1.converged && r1.seq === seq0 + 1 && one.groups === before.groups + 1 && one.starts.length === before.starts.length + 4 && n(one, at) === 2 &&
          r2.converged && r2.seq === seq0 + 2 && two.groups === one.groups + 1 && two.starts.length === one.starts.length + 4 && n(two, "22.3,34.7") === 2 &&
          u.converged && back.groups === before.groups && back.starts.length === before.starts.length,
        following, at, before, one, two, back, log: await sessionLog(), ...r2,
      });
    }

    // K8 Convert to Outlines, on an image that comes from KiCad's clipboard (a 24 x 16 px checkerboard)
    {
      const held = await alice.page.evaluate(() => navigator.clipboard.readText());
      const p = await rootFree();
      await zoomTo(p);
      const png = "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAJUlEQVR42mP4jwROaGjAEaniDMPYIEo0I4sPZ4NG09FoOqKCQQDTVA/uj1/8ogAAAABJRU5ErkJggg==";
      await alice.page.evaluate((t) => navigator.clipboard.writeText(t), `(image (at 0 0) (scale 2) (uuid "5d2f0c1e-7a35-4b3a-9a55-0c8f3c6f1b11") (data "${png}"))`);
      const read = async () => {
        const text = await serverFile(rootFile);
        return { images: count(text, /\(image\s/g), groups: count(text, /\(group "/g), polys: count(text, /\(polyline\s/g) };
      };
      await hover(p.x, p.y);
      await alice.page.keyboard.press("Control+v");
      for (const t0 = Date.now(); !(await moving()) && Date.now() - t0 < 15000; ) await alice.page.waitForTimeout(50);
      await clickAt(p.x, p.y);
      await settleEdit();
      const one = await read();
      const seq0 = await seqNow();
      await alice.page.locator('[data-action="imageOutlines"]').click();
      await alice.page.waitForFunction(() => document.querySelector("#sch-image-outlines canvas")?.dataset.drawn, null, { timeout: 30000 });
      await alice.page.screenshot({ path: join(out, "image-outlines.png") });
      await alice.page.locator("#sch-image-outlines button[type=submit]").click();
      await alice.page.waitForFunction(() => !document.querySelector("#sch-image-outlines").open, null, { timeout: 30000 });
      const r = await settleEdit();
      const two = await read();
      await alice.page.screenshot({ path: join(out, "image-outlined.png") });
      await alice.page.keyboard.press("Control+z");
      await settleEdit();
      const back = await read();
      await alice.page.keyboard.press("Control+z");
      const u = await settleEdit();
      const none = await read();
      await alice.page.evaluate((t) => navigator.clipboard.writeText(t), held);
      step({
        name: "K8 Convert to Outlines: an image becomes one group of filled shapes, one edit; undo brings it back",
        ok:
          one.images === none.images + 1 && r.converged && r.seq === seq0 + 1 && two.images === none.images && two.groups === one.groups + 1 && two.polys > one.polys &&
          JSON.stringify(back) === JSON.stringify(one) && u.converged && none.groups === one.groups && none.polys === one.polys,
        one, two, back, none, log: await sessionLog(), ...r,
      });
    }

    // K5 paste into another project (the same clipboard, another project's page)
    {
      const files2 = await walk(join(demos, "complex_hierarchy"));
      const zip2 = zipSync(Object.fromEntries(Object.entries(files2).map(([p, d]) => [`complex_hierarchy/${p}`, d])));
      const form2 = new FormData();
      form2.append("zip", new Blob([zip2]), "complex_hierarchy.zip");
      form2.append("by", "Alice");
      form2.set("org", TEST_ORG);
      const meta2 = await (await fetch(`${base}/api/projects`, { method: "POST", body: form2 })).json();
      const page2 = await alice.ctx.newPage();
      page2.on("pageerror", (e) => logs.push(`Alice/2 pageerror: ${e.message}`));
      await page2.goto(`${base}${meta2.url}?name=Alice&renderer=${renderer}`);
      await page2.waitForFunction(() => window.sharedcopper?.project?.tools, null, { timeout: 180000 });
      await page2.evaluate(() => window.sharedcopper.project.setMode("sch"));
      await page2.waitForTimeout(500);
      const sheet2 = await (await fetch(`${base}/api/projects/${meta2.id}/schematic`)).json();
      // (the clipboard holds K2's cut wire now)
      const pastable = /\(symbol\s*\(lib_id|\(wire\b/g;
      const before = count(sheet2.files[rootFile], pastable);
      const all = await page2.evaluate((f) => window.sharedcopper.project.items(f), rootFile);
      const x = snapG(Math.max(...all.map((i) => i.bbox[0] + i.bbox[2])) + 10 * G), y = snapG(Math.min(...all.map((i) => i.bbox[1])) + 10 * G);
      await page2.evaluate(([cx, cy]) => window.sharedcopper.project.pane.setViewport({ cx, cy, nmPerCssPixel: 25400 }), [x, y]);
      await page2.waitForTimeout(300);
      const q = await page2.evaluate(([a, b]) => window.sharedcopper.project.toClient(a, b), [x, y]);
      await page2.mouse.move(q.x, q.y, { steps: 2 });
      await page2.waitForTimeout(100);
      await page2.keyboard.press("Control+v");
      await page2.waitForTimeout(800);
      await page2.mouse.click(q.x, q.y);
      let sheetAfter = sheet2;
      for (const t0 = Date.now(); sheetAfter.seq === sheet2.seq && Date.now() - t0 < 15000; ) {
        await new Promise((res) => setTimeout(res, 150));
        sheetAfter = await (await fetch(`${base}/api/projects/${meta2.id}/schematic`)).json();
      }
      const after = count(sheetAfter.files[rootFile], pastable);
      const mine = await page2.evaluate(() => window.sharedcopper.project.save());
      // (a pasted wire can merge with one already there: the paste's own group is what counts)
      const pasted = await page2.evaluate(() => window.sharedcopper.project.session.lastOps.map((o) => `${o.kind} ${o.type}`));
      step({
        name: "K5 the clipboard pastes into another project",
        ok: sheetAfter.seq === sheet2.seq + 1 && pasted.some((o) => o === "add SCH_LINE" || o === "add SCH_SYMBOL") && same(mine, sheetAfter.files),
        before, after, pasted, seq: sheetAfter.seq, log: await sessionLog(page2),
      });
      await page2.close();
    }

    // N1 Annotate Schematic: Reset Existing, Sort by Y; the messages; one undo step
    {
      await alice.page.click('#sch-draw [data-action="annotate"]');
      await alice.page.waitForSelector("#sch-annotate:not([hidden])", { timeout: 5000 });
      await alice.page.click('#sch-annotate [role=radio][data-value="reset"]');
      await alice.page.click('#sch-annotate [role=radio][data-value="y"]');
      const refsBefore = (await serverFile(shared)).match(/\(reference "[A-Z]+\d+"/g) ?? [];
      const seq0 = await seqNow();
      await alice.page.click("#sch-annotate button.primary-btn");
      const r = await settleEdit();
      const messages = await alice.page.evaluate(() => window.sharedcopper.project.annotatePanel.lastMessages);
      const listed = await alice.page.evaluate(() => document.querySelectorAll("#sch-annotate .panel-messages li").length);
      const refsAfter = (await serverFile(shared)).match(/\(reference "[A-Z]+\d+"/g) ?? [];
      const changed = JSON.stringify(refsBefore) !== JSON.stringify(refsAfter);
      await alice.page.keyboard.press("Control+z");
      const u = await settleEdit();
      const back = JSON.stringify((await serverFile(shared)).match(/\(reference "[A-Z]+\d+"/g) ?? []) === JSON.stringify(refsBefore);
      step({
        name: "N1 Annotate (reset, by Y) renumbers, lists eeschema's messages, and undoes in one step",
        ok: r.converged && r.seq === seq0 + 1 && changed && messages.length > 0 && listed === messages.length && u.converged && back,
        messages: messages.slice(0, 4), listed, changed, back, ...r,
      });
    }

    // N2 Clear Annotation (the current sheet), then Annotate keeping the rest
    {
      await show(sharedPath());
      await alice.page.click('#sch-annotate [role=radio][data-value="sheet"]');
      await alice.page.click('#sch-annotate [role=radio][data-value="keep"]');
      await alice.page.locator("#sch-annotate button", { hasText: "Clear Annotation" }).click();
      let r = await settleEdit();
      const cleared = /\(reference "[A-Z]+\?"/.test(await serverFile(shared));
      await alice.page.click("#sch-annotate button.primary-btn");
      r = await settleEdit();
      const renumbered = !/\(reference "[A-Z]+\?"/.test(await serverFile(shared));
      step({ name: "N2 Clear Annotation empties the sheet's references; Annotate fills them again", ok: cleared && renumbered && r.converged, cleared, renumbered, ...r });
      await alice.page.click("#sch-annotate .panel-head button");
    }

    // N3 Increment References: what changes is said first; one edit, one undo step
    {
      const numbers = async () => [...(await serverFile(shared)).matchAll(/\(reference "R(\d+)"/g)].map((m) => +m[1]);
      const before = await numbers(), top = Math.max(...before);
      await alice.page.click('#sch-draw [data-action="annotate"]');
      await alice.page.waitForSelector("#sch-annotate:not([hidden])", { timeout: 5000 });
      const part = alice.page.locator("#sch-annotate .annotate-increment");
      const button = part.locator("button", { hasText: /^Increment$/ });
      const says = (...texts) => alice.page.waitForFunction((all) => all.every((t) => document.querySelector(".annotate-increment .dlg-note").textContent.includes(t)), texts, { timeout: 5000 });
      await part.locator("input").first().fill("R");
      await says("such as R5");
      const off = await button.isDisabled();
      await part.locator("input").first().fill(`R${top}`);
      await part.locator("input").nth(1).fill("10");
      await says("become", `R${top + 10}`);
      const said = await part.locator(".dlg-note").textContent();
      await part.scrollIntoViewIfNeeded();
      await alice.page.screenshot({ path: join(out, "n3.png") });
      const seq0 = await seqNow();
      await button.click();
      const r = await settleEdit();
      const after = await numbers();
      await alice.page.click("#sch-annotate .panel-head button");
      await alice.page.keyboard.press("Control+z");
      const u = await settleEdit();
      step({
        name: "N3 Increment References says what changes, changes it in one step, and undoes",
        ok: off && r.converged && r.seq === seq0 + 1 && after.join() === before.map((n) => (n >= top ? n + 10 : n)).join() && u.converged && (await numbers()).join() === before.join(),
        off, said, top, after: after.filter((n) => n >= top), ...r,
      });
    }

    // H1 S draws a hierarchical sheet: two clicks, the sheet dialog, a new file
    let h1Kiid = "";
    {
      await show(rootPath());
      const p = await rootFree(40 * G);
      await zoomTo({ x: p.x + 10 * G, y: p.y + 6 * G });
      const seq0 = await seqNow();
      await hover(p.x, p.y);
      await alice.page.keyboard.press("s");
      await alice.page.waitForTimeout(300);
      await hover(p.x + 20 * G, p.y + 12 * G);
      await clickAt(p.x + 20 * G, p.y + 12 * G);
      await alice.page.waitForSelector("#sch-sheet-dialog[open]", { timeout: 5000 });
      await alice.page.fill("#sch-sheet-name", "H1 Sheet");
      await alice.page.fill("#sch-sheet-file", "h1_sheet.kicad_sch");
      await alice.page.keyboard.press("Enter");
      const r = await settleEdit();
      const srv = await serverSheets();
      const ops = await lastOps();
      h1Kiid = ops.find((o) => o.type === "SCH_SHEET")?.kiid ?? "";
      await bob.page.waitForTimeout(500);
      const bobTree = await bob.page.evaluate(() => window.sharedcopper.project.sheets().map((s) => s.name));
      step({
        name: "H1 S draws a hierarchical sheet; the sheet dialog gives it a new file",
        ok: r.converged && r.seq === seq0 + 1 && "h1_sheet.kicad_sch" in srv.files && /\(sheet\b[\s\S]*"H1 Sheet"/.test(srv.files[rootFile]) && bobTree.includes("H1 Sheet") && !!h1Kiid,
        ops, bobTree, ...r,
      });
      await alice.page.keyboard.press("Escape");
    }

    // H2 a sheet linked to a file the project has: eeschema asks first (the Link button)
    {
      const p = await rootFree(60 * G);
      await zoomTo({ x: p.x + 10 * G, y: p.y + 6 * G });
      const seq0 = await seqNow();
      const instancesBefore = count(await serverFile(shared), /\(path "\//g);
      await hover(p.x, p.y);
      await alice.page.keyboard.press("s");
      await alice.page.waitForTimeout(300);
      await clickAt(p.x + 20 * G, p.y + 12 * G);
      await alice.page.waitForSelector("#sch-sheet-dialog[open]", { timeout: 5000 });
      await alice.page.fill("#sch-sheet-name", "H2 Linked");
      await alice.page.fill("#sch-sheet-file", shared);
      await alice.page.keyboard.press("Enter");
      await alice.page.waitForTimeout(500);
      const asked = await alice.page.evaluate(() => document.querySelector("#sch-sheet-dialog .dlg-error")?.textContent ?? "");
      await alice.page.locator("#sch-sheet-dialog button", { hasText: "Link to This File" }).click();
      const r = await settleEdit();
      const instancesAfter = count(await serverFile(shared), /\(path "\//g);
      step({
        name: "H2 a sheet linked to a file the project has, after eeschema's question",
        ok: /already exists/.test(asked) && r.converged && r.seq === seq0 + 1 && instancesAfter > instancesBefore,
        asked, instancesBefore, instancesAfter, ...r,
      });
      await alice.page.keyboard.press("Escape");
    }

    // H3 a hierarchical label in the new sheet; Sync Sheet Pins adds its pin
    {
      sheetsOf = await alice.page.evaluate(() => window.sharedcopper.project.coreSheets());
      const h1 = sheetsOf.find((s) => s.file === "h1_sheet.kicad_sch");
      await show(h1.path);
      const at = { x: snapG(h1.pageMils[0] * 25400 * 0.3), y: snapG(h1.pageMils[1] * 25400 * 0.3) };
      await zoomTo(at);
      await hover(at.x, at.y);
      await alice.page.keyboard.press("h");
      await label("H3_SIG", "input");
      await clickAt(at.x, at.y);
      let r = await settleEdit();
      await alice.page.keyboard.press("Escape");
      await show(rootPath());
      await alice.page.click('#sch-draw [data-action="syncPins"]');
      await alice.page.waitForSelector("#sch-sync:not([hidden])", { timeout: 5000 });
      await alice.page.locator("#sch-sync [role=radio]", { hasText: "H1 Sheet" }).click();
      await alice.page.waitForTimeout(300);
      const unmatched = await alice.page.evaluate(() => window.sharedcopper.project.sheetPins.current()?.labels.map((l) => l.name) ?? []);
      await alice.page.locator("#sch-sync .sync-option", { hasText: "H3_SIG" }).click();
      await alice.page.locator("#sch-sync button", { hasText: "Add Sheet Pin" }).click();
      r = await settleEdit();
      const matched = await alice.page.evaluate(() => window.sharedcopper.project.sheetPins.current()?.matched.map((m) => m.name) ?? []);
      const pinInRoot = /\(pin "H3_SIG" input/.test(await serverFile(rootFile));
      step({
        name: "H3 Sync Sheet Pins lists the new label and adds its sheet pin",
        ok: unmatched.includes("H3_SIG") && matched.includes("H3_SIG") && pinInRoot && r.converged,
        unmatched, matched, pinInRoot, ...r,
      });
      await alice.page.click("#sch-sync .panel-head button");
    }

    // H4 Bob deletes the new sheet (its file goes), then undoes: the sheet comes back with its file
    {
      const seq0 = await seqNow();
      await bob.page.evaluate(() => window.sharedcopper.project.setMode("sch"));
      const del = await bob.page.evaluate((k) => window.sharedcopper.project.remove([k]), h1Kiid);
      let r = await settleEdit();
      const goneFile = !("h1_sheet.kicad_sch" in (await serverSheets()).files);
      const removeFiles = await bob.page.evaluate(() => Object.keys(window.sharedcopper.project.session.lastOps.find((o) => o.type === "SCH_SHEET")?.files ?? {}));
      await bob.page.evaluate(() => window.sharedcopper.project.undo());
      r = await settleEdit();
      const back = await serverFile("h1_sheet.kicad_sch");
      step({
        name: "H4 deleting a sheet takes its file away; undo brings the sheet back with its contents",
        ok: del.ok && goneFile && removeFiles.includes("h1_sheet.kicad_sch") && /\(hierarchical_label "H3_SIG"/.test(back) && r.converged && r.seq === seq0 + 2,
        goneFile, removeFiles, ...r,
      });
    }

    // ---- E1..E6 eeschema's ERC (increment 6): the panel, markers, exclusions, the server job
    const ercReport = (p) => p.page.evaluate(() => window.sharedcopper.project.ercPanel.report);
    const exclusionsOf = (p) => p.page.evaluate(() => window.sharedcopper.project.stateOf("erc-exclusions").then((r) => r.state));
    let excludedKey = "";

    // E1 Run ERC on Alice's page: the violations by severity, their markers on the sheets
    {
      await alice.page.click('#sch-draw [data-action="erc"]');
      await alice.page.waitForSelector("#sch-erc:not([hidden])", { timeout: 5000 });
      const seq0 = await seqNow();
      await alice.page.locator("#sch-erc button.primary-btn", { hasText: "Run ERC" }).click();
      // (an automatic check's report may be there already)
      await alice.page.waitForFunction(() => window.sharedcopper.project.ercPanel.report !== null && !/Running/.test(document.querySelector("#sch-erc .erc-status").textContent), null, { timeout: 60000 });
      const r = await ercReport(alice);
      const rows = await alice.page.evaluate(() => document.querySelectorAll("#sch-erc .erc-row").length);
      const status = await alice.page.evaluate(() => document.querySelector("#sch-erc .erc-status").textContent);
      const counted = r.errors + r.warnings + r.excluded;
      step({
        name: "E1 Run ERC lists the violations by severity; their markers are on the sheets",
        ok: r.ok && counted > 0 && counted === r.violations.length && rows === r.violations.length && (await seqNow()) === seq0 && /error/.test(status),
        errors: r.errors, warnings: r.warnings, excluded: r.excluded, rows, status,
      });
    }

    // E2 a violation on another sheet: the page shows its sheet, centred on the marker
    {
      const r = await ercReport(alice);
      const here = await alice.page.evaluate(() => window.sharedcopper.project.current().path);
      const v = r.violations.find((x) => x.sheet && x.sheet !== here) ?? r.violations[0];
      await alice.page.locator(`#sch-erc .erc-row[data-key="${v.key.replace(/"/g, '\\"')}"] .erc-go`).click();
      const there = ([x, y]) => {
        const at = window.sharedcopper.project.pane.viewport();
        return !!at && Math.abs(at.cx - x) < 254000 && Math.abs(at.cy - y) < 254000;
      };
      await alice.page.waitForFunction(there, [v.x, v.y], { timeout: 15000 }).catch(() => {});
      const now = await alice.page.evaluate(() => window.sharedcopper.project.current().path);
      const vp = await alice.page.evaluate(() => window.sharedcopper.project.pane.viewport());
      const centred = !!vp && Math.abs(vp.cx - v.x) < 254000 && Math.abs(vp.cy - v.y) < 254000;
      step({ name: "E2 a violation goes to its marker, on its sheet", ok: now === v.sheet && centred, sheet: v.sheet, now, centred });
    }

    // E3 exclude a violation with a comment: one edit; Bob's page and the server have the exclusion
    {
      const r = await ercReport(alice);
      const v = r.violations.find((x) => !x.excluded);
      excludedKey = v.key;
      const seq0 = await seqNow();
      const row = alice.page.locator(`#sch-erc .erc-row[data-key="${v.key.replace(/"/g, '\\"')}"]`);
      await row.locator("button", { hasText: "Exclude…" }).click();
      await alice.page.fill("#sch-erc .erc-comment-input", "E3 reviewed");
      await row.locator("button.primary-btn", { hasText: "Exclude" }).click();
      const c = await settleEdit();
      const after = await ercReport(alice);
      const mine = after.violations.find((x) => x.key === v.key);
      const pro = Object.entries((await serverSheets()).files).find(([p]) => p.endsWith(".kicad_pro"))?.[1] ?? "";
      const [ea, eb] = await Promise.all([exclusionsOf(alice), exclusionsOf(bob)]);
      step({
        name: "E3 excluding a violation (with a comment) is one edit everyone has; the project file keeps it",
        ok: c.converged && c.seq === seq0 + 1 && mine?.excluded === true && mine?.comment === "E3 reviewed" && after.excluded === r.excluded + 1 &&
          /"erc_exclusions":\s*\[\s*\{/.test(pro) && pro.includes("E3 reviewed") && ea === eb && !!ea,
        excluded: after.excluded, before: r.excluded, comment: mine?.comment, seq0,
        proExclusions: (/"erc_exclusions":[^\]]{0,300}/.exec(pro) ?? [""])[0], same: ea === eb, ...c,
      });
    }

    // E4 Run on Server: a job on the document at its seq; every page gets the report and its markers
    {
      const seq0 = await seqNow();
      await alice.page.locator("#sch-erc button", { hasText: "Run on Server" }).click();
      await alice.page.waitForFunction((s) => window.sharedcopper.project.session.erc?.seq === s && window.sharedcopper.project.ercPanel.source?.where === "server", seq0, { timeout: 120000 });
      await bob.page.waitForFunction((s) => window.sharedcopper.project.session.erc?.seq === s, seq0, { timeout: 30000 });
      const srv = await alice.page.evaluate(() => window.sharedcopper.project.session.erc);
      const shownA = await ercReport(alice);
      // Bob's page shows them once his panel is open (the report is there already)
      await bob.page.evaluate(() => window.sharedcopper.project.ercPanel.show());
      await bob.page.waitForFunction(() => window.sharedcopper.project.ercPanel.report !== null, null, { timeout: 30000 });
      const shownB = await ercReport(bob);
      const keys = (r) => r.violations.map((v) => `${v.key}|${v.excluded}`).join("\n");
      const serverExcluded = srv.violations.find((v) => v.key === excludedKey)?.excluded;
      step({
        name: "E4 Run on Server: the report at the document's seq; both pages show its markers",
        ok: srv.seq === seq0 && serverExcluded === true && keys(shownA) === keys({ violations: srv.violations }) && keys(shownB) === keys(shownA),
        seq: srv.seq, violations: srv.violations.length, serverExcluded, serverCounts: [srv.errors, srv.warnings, srv.excluded],
        sameKeyOnServer: srv.violations.filter((v) => v.key === excludedKey).map((v) => `${v.code} ${v.excluded}`),
        pageExcluded: shownA.violations.filter((v) => v.excluded).map((v) => v.code),
      });
    }

    // E5 the document moves on: the result is marked stale
    {
      const t = (await items(alice, shared)).find((i) => i.class === "SCH_LABEL") ?? (await items(alice, shared))[0];
      await alice.page.evaluate(([k]) => window.sharedcopper.project.move([k], 2540000, 0), [t.kiid]);
      await settleEdit();
      await alice.page.waitForTimeout(300);
      const status = await alice.page.evaluate(() => document.querySelector("#sch-erc .erc-status").textContent);
      step({ name: "E5 an edit after the run marks the result stale", ok: /outdated/.test(status), status });
    }

    // E6 Ctrl+Z on the exclusion (after E5's move: two undo steps), then Ctrl+Y: the exclusion
    // comes back (and stays, for the KiCad 10 round trip)
    {
      await alice.page.keyboard.press("Control+z");
      await settleEdit();
      await alice.page.keyboard.press("Control+z");
      let c = await settleEdit();
      const gone = !(await ercReport(alice)).violations.find((v) => v.key === excludedKey)?.excluded;
      const bobGone = !(await bob.page.evaluate(() => window.sharedcopper.project.ercPanel.refresh().then(() => window.sharedcopper.project.ercPanel.report)))
        .violations.find((v) => v.key === excludedKey)?.excluded;
      await alice.page.keyboard.press("Control+y");
      c = await settleEdit();
      const back = (await ercReport(alice)).violations.find((v) => v.key === excludedKey)?.excluded === true;
      step({ name: "E6 undo removes the exclusion everywhere; redo brings it back", ok: gone && bobGone && back && c.converged, gone, bobGone, back, ...c });
      await alice.page.click("#sch-erc .panel-head button");
    }
  }

  // T9 phone width
  {
    const ctx = await browser.newContext(signedIn({ viewport: { width: 390, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true }, "Phone"));
    const page = await ctx.newPage();
    page.on("pageerror", (e) => logs.push(`phone pageerror: ${e.message}`));
    await page.goto(`${base}${projectUrl}?name=Phone&renderer=${renderer}`);
    await page.waitForFunction(() => window.sharedcopper?.project?.tools, null, { timeout: 180000 });
    await page.waitForTimeout(500);
    await page.evaluate(() => window.sharedcopper.project.setMode("sch"));
    await page.waitForTimeout(500);
    await page.evaluate((p) => window.sharedcopper.project.showSheet(p), sheetsOf.find((s) => s.file === shared).path);
    await page.waitForTimeout(500);
    // T8's symbol (a click at its centre takes it alone: not a pin end, where eeschema starts a wire)
    const t = target ?? (await fresh(shared)).find((s) => sharedItems.some((i) => i.kiid === s.kiid));
    const p = await page.evaluate(([a, b]) => window.sharedcopper.project.toClient(a, b), [centre(t).x, centre(t).y]);
    await page.touchscreen.tap(p.x, p.y);
    await page.waitForFunction(() => window.sharedcopper.project.tools.menu.isOpen || window.sharedcopper.project.tools.selection.length, null, { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(300);
    // At a phone's zoom a tap often lands on a symbol and its field at once: eeschema asks which
    // (its clarification menu); the symbol is picked from the menu with another tap
    const menu = await page.evaluate(() => {
      const m = window.sharedcopper.project.tools.menu;
      return m.isOpen ? m.labels : null;
    });
    if (menu) {
      const i = menu.findIndex((l) => l.startsWith("Symbol"));
      const item = page.locator(".popup-menu [role=menuitem]").nth(Math.max(0, i));
      const box = await item.boundingBox();
      if (box) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(600);
    }
    const s = await page.evaluate(() => window.sharedcopper.project.tools.selection);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    await page.screenshot({ path: join(out, `${renderer}-phone.png`) });
    // A tap on a symbol's field selects the field; the Properties panel then shows its symbol
    const inspected = await page.evaluate(() => window.sharedcopper.project.inspector.shown?.kiid ?? null);
    step({ name: "T9 phone width: a tap selects", ok: (s.includes(t.kiid) || (s.length === 1 && inspected === t.kiid)) && !overflow, selected: s, inspected, overflow });
    // D14 phone: the Wire tool from the toolbar, taps for the points, Finish from the hint line
    {
      const G = 1270000;
      const all2 = await items(alice, shared);
      const x = Math.round((Math.min(...all2.map((i) => i.bbox[0])) + 6 * G) / G) * G;
      const y = Math.round((Math.max(...all2.map((i) => i.bbox[1] + i.bbox[3])) + 20 * G) / G) * G;
      await page.evaluate(([cx, cy]) => window.sharedcopper.project.pane.setViewport({ cx, cy, nmPerCssPixel: 50000 }), [x, y]);
      await page.waitForTimeout(400);
      const seq0 = (await serverSheets()).seq;
      // (the tools are one row, which scrolls)
      const toolbar = await page.locator(".toolbar-strip:has(#sch-draw)").boundingBox();
      await page.locator('#sch-draw [data-tool="wire"]').tap();
      await page.waitForTimeout(300);
      const tapAt = async (wx, wy) => {
        const q = await page.evaluate(([a, b]) => window.sharedcopper.project.toClient(a, b), [wx, wy]);
        await page.touchscreen.tap(q.x, q.y);
        await page.waitForTimeout(500);
      };
      await tapAt(x - 4 * G, y);
      await tapAt(x + 4 * G, y);
      const drawing = await page.evaluate(() => window.sharedcopper.project.drawing.state.drawing);
      await page.locator("#sch-draw-hint button", { hasText: "Finish" }).tap();
      await page.waitForTimeout(300);
      for (const t0 = Date.now(); (await serverSheets()).seq <= seq0 && Date.now() - t0 < 15000; ) await page.waitForTimeout(100);
      const r = await converge([alice, bob], "D14");
      const ops = await page.evaluate(() => window.sharedcopper.project.session.lastOps.map((o) => `${o.kind} ${o.type}`));
      const overflow2 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      await page.screenshot({ path: join(out, `${renderer}-phone-draw.png`) });
      step({
        name: "D14 phone width: the Wire tool, taps for the corners, Finish",
        ok: !!toolbar && toolbar.width <= 390 && drawing === true && r.converged && r.seq === seq0 + 1 && ops.includes("add SCH_LINE") && !overflow2,
        drawing, ops, overflow: overflow2, ...r,
      });
    }
    // S7 phone: the Symbol tool from the toolbar, the chooser fits the screen, a tap places
    {
      const G = 1270000;
      const all2 = await items(alice, shared);
      const x = Math.round((Math.min(...all2.map((i) => i.bbox[0])) + 6 * G) / G) * G;
      const y = Math.round((Math.max(...all2.map((i) => i.bbox[1] + i.bbox[3])) + 30 * G) / G) * G;
      await page.evaluate(([cx, cy]) => window.sharedcopper.project.pane.setViewport({ cx, cy, nmPerCssPixel: 50000 }), [x, y]);
      await page.waitForTimeout(400);
      const seq0 = (await serverSheets()).seq;
      await page.locator('#sch-draw [data-tool="symbol"]').tap();
      await page.waitForTimeout(300);
      const q = await page.evaluate(([a, b]) => window.sharedcopper.project.toClient(a, b), [x, y]);
      await page.touchscreen.tap(q.x, q.y);
      await page.waitForSelector("#sch-symbol-chooser[open]", { timeout: 15000 });
      const box = await page.locator("#sch-symbol-chooser").boundingBox();
      await page.evaluate(() => window.sharedcopper.project.chooser.pick("Device", "C"));
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(out, `${renderer}-phone-chooser.png`) });
      await page.locator("#sch-symbol-chooser button[type=submit]").tap();
      await page.waitForFunction(() => window.sharedcopper.project.drawing.state.placing, null, { timeout: 15000 });
      await page.touchscreen.tap(q.x, q.y);
      await page.waitForTimeout(400);
      for (const t0 = Date.now(); (await serverSheets()).seq <= seq0 && Date.now() - t0 < 15000; ) await page.waitForTimeout(100);
      const r = await converge([alice, bob], "S7");
      const ops = await page.evaluate(() => window.sharedcopper.project.session.lastOps.map((o) => `${o.kind} ${o.type}`));
      const overflow3 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      step({
        name: "S7 phone width: the Symbol tool, the chooser fits, a tap places the symbol",
        ok: !!box && box.x >= 0 && box.x + box.width <= 391 && r.converged && r.seq === seq0 + 1 && ops.includes("add SCH_SYMBOL") && !overflow3,
        box, ops, overflow: overflow3, ...r,
      });
    }
    // K6 phone: Duplicate from the edit actions, a tap drops the copy
    {
      const G = 1270000;
      const sym = (await items(alice, shared)).filter((i) => i.class === "SCH_SYMBOL")[0];
      await page.evaluate((p) => window.sharedcopper.project.showSheet(p), sheetsOf.find((s) => s.file === shared).path);
      await page.waitForTimeout(400);
      await page.evaluate((k) => window.sharedcopper.project.showAndSelect([k]), sym.kiid);
      await page.evaluate(([cx, cy]) => window.sharedcopper.project.pane.setViewport({ cx, cy, nmPerCssPixel: 50000 }), [sym.x, sym.y]);
      await page.waitForTimeout(400);
      const seq0 = (await serverSheets()).seq;
      const before = ((await serverSheets()).files[shared].match(/\(symbol\s*\(lib_id/g) ?? []).length;
      const button = page.locator('#sch-draw [data-action="duplicate"]');
      await button.scrollIntoViewIfNeeded();
      const reachable = await button.boundingBox();
      await button.tap();
      await page.waitForTimeout(600);
      const following = await page.evaluate(() => !!window.sharedcopper.project.tools.moving);
      const q = await page.evaluate(([a, b]) => window.sharedcopper.project.toClient(a, b), [sym.x + 2 * G, sym.y + 2 * G]);
      await page.touchscreen.tap(q.x, q.y);
      for (const t0 = Date.now(); (await serverSheets()).seq <= seq0 && Date.now() - t0 < 15000; ) await page.waitForTimeout(100);
      const r = await converge([alice, bob], "K6");
      const after = ((await serverSheets()).files[shared].match(/\(symbol\s*\(lib_id/g) ?? []).length;
      const overflow4 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      await page.screenshot({ path: join(out, `${renderer}-phone-duplicate.png`) });
      step({
        name: "K6 phone width: Duplicate from the edit actions, a tap drops the copy",
        ok: !!reachable && reachable.x >= 0 && reachable.x + reachable.width <= 391 && following && r.converged && after === before + 1 && !overflow4,
        reachable, following, before, after, overflow: overflow4,
        log: await page.evaluate(() => window.sharedcopper.project.session.log.slice(-8)), ...r,
      });
    }
    // E7 phone: the ERC panel from the edit actions, Run ERC, a tap on a violation shows its marker
    {
      const button = page.locator('#sch-draw [data-action="erc"]');
      await button.scrollIntoViewIfNeeded();
      await button.tap();
      await page.waitForSelector("#sch-erc:not([hidden])", { timeout: 5000 });
      const run = page.locator("#sch-erc button.primary-btn", { hasText: "Run ERC" });
      await run.scrollIntoViewIfNeeded();
      await run.tap();
      await page.waitForFunction(() => window.sharedcopper.project.ercPanel.report !== null && window.sharedcopper.project.ercPanel.source?.where === "page", null, { timeout: 60000 });
      const r = await page.evaluate(() => window.sharedcopper.project.ercPanel.report);
      const v = r.violations.find((x) => !x.excluded) ?? r.violations[0];
      const row = page.locator(`#sch-erc .erc-row[data-key="${v.key.replace(/"/g, '\\"')}"] .erc-go`);
      await row.scrollIntoViewIfNeeded();
      await row.tap();
      await page.waitForTimeout(600);
      const now = await page.evaluate(() => window.sharedcopper.project.current().path);
      const panel = await page.locator("#sch-erc").boundingBox();
      const overflow5 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      await page.screenshot({ path: join(out, `${renderer}-phone-erc.png`) });
      step({
        name: "E7 phone width: the ERC panel, Run ERC, a tap goes to the violation's sheet",
        ok: r.violations.length > 0 && now === v.sheet && !!panel && panel.x >= 0 && panel.x + panel.width <= 391 && !overflow5,
        violations: r.violations.length, sheet: v.sheet, now, panel, overflow: overflow5,
        dock: await page.evaluate(() => {
          const d = document.getElementById("right-dock");
          const wide = [...document.querySelectorAll("#sch-erc *")].filter((e) => e.scrollWidth > d.clientWidth).slice(0, 3).map((e) => `${e.tagName}.${e.className} ${e.scrollWidth}`);
          return { client: d.clientWidth, scroll: d.scrollWidth, left: d.scrollLeft, wide };
        }),
      });
    }
    await ctx.close();
  }

  // C10 download for KiCad 10.0
  {
    const res = await fetch(`${base}/api/projects/${projectId}/download?format=kicad10&force=1`);
    const body = res.ok ? null : await res.json();
    const z = res.ok ? unzipSync(new Uint8Array(await res.arrayBuffer())) : {};
    const dir = join(out, "kicad10");
    for (const [n, d] of Object.entries(z)) {
      const p = join(dir, n.replace(/^complex_hierarchy\//, ""));
      await mkdir(join(p, ".."), { recursive: true });
      await writeFile(p, d);
    }
    const versions = Object.entries(z).filter(([n]) => n.endsWith(".kicad_sch")).map(([n, d]) => [n, /\(version (\d+)\)/.exec(Buffer.from(d).toString("utf8"))?.[1]]);
    const format = res.headers.get("X-SharedCopper-Schematic-Format") ?? "";
    const want = /\((\d+)\)/.exec(format)?.[1];
    step({
      name: "C10 download for KiCad 10.0",
      // (every sheet file of the document, the ones sheets added: H1's)
      ok: res.ok && /KiCad 10\.0/.test(format) && versions.length === Object.keys((await serverSheets()).files).filter((f) => f.endsWith(".kicad_sch")).length && versions.length >= 3 &&
        versions.every(([, v]) => v === want),
      format,
      versions,
      error: body,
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
