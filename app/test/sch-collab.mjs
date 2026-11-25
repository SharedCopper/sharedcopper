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
//   D13 everything converged; D14 phone width: the Wire tool, taps, Finish from the hint line
//
//   node sch-collab.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                       --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu] [--port 8774]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";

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
  [serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", dataDir],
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
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${name} ${m.type()}: ${m.text()}`));
  await page.goto(`${base}/p/${projectId}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.kicadweb?.project?.pane?.view?.camera && window.kicadweb.project.session, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  return { ctx, page, name };
}

const serverSheets = async () => (await (await fetch(`${base}/api/projects/${projectId}/schematic`)).json());
const pageSheets = (p) => p.page.evaluate(() => window.kicadweb.project.save());
const settled = (p) => p.page.evaluate(() => window.kicadweb.project.session.settled(20000));
const seqOf = (p) => p.page.evaluate(() => window.kicadweb.project.session.serverSeq);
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

const items = (p, file) => p.page.evaluate((f) => window.kicadweb.project.items(f), file);
const stateOf = (p, kiid) =>
  p.page.evaluate((k) => window.kicadweb.project.stateOf(k), kiid);

let projectId = "";
try {
  // Upload complex_hierarchy (its two sub-sheets share one file) as a zip
  const files = await walk(join(demos, "complex_hierarchy"));
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([p, d]) => [`complex_hierarchy/${p}`, d])));
  const form = new FormData();
  form.append("zip", new Blob([zip]), "complex_hierarchy.zip");
  form.append("by", "Alice");
  const up = await fetch(`${base}/api/projects`, { method: "POST", body: form });
  const meta = await up.json();
  projectId = meta.id;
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
    const r = await alice.page.evaluate((k) => window.kicadweb.project.move([k], 2540000, 1270000), symbol.kiid);
    moveOps = r.ops;
    const c = await converge([alice, bob], "C2");
    const st = await stateOf(bob, symbol.kiid);
    step({ name: "C2 Alice moves a symbol on the shared sheet", ok: r.ok && r.ops.length >= 1 && c.converged && st.parent === shared, ops: r.ops.map((o) => `${o.kind} ${o.type}`), ...c });
  }

  // C3
  {
    const r = await bob.page.evaluate((k) => window.kicadweb.project.remove([k]), wires[0].kiid);
    const c = await converge([alice, bob], "C3");
    const gone = (await stateOf(alice, wires[0].kiid)).state === null;
    step({ name: "C3 Bob deletes a wire (with eeschema's clean-up)", ok: r.ok && gone && c.converged, ops: r.ops.map((o) => `${o.kind} ${o.type}`), ...c });
  }

  // C4
  {
    const r = await alice.page.evaluate((k) => window.kicadweb.project.setProps(k, { Text: "M9_RENAMED" }), label.kiid);
    const c = await converge([alice, bob], "C4");
    step({ name: "C4 Alice renames a label", ok: r.ok && c.converged && r.ops[0]?.props?.includes("Text"), props: r.ops[0]?.props, ...c });
  }

  // C5 concurrent edits of one symbol
  {
    const target = sharedItems.filter((i) => i.class === "SCH_SYMBOL")[1];
    await Promise.all([alice, bob].map((p) => p.page.evaluate(() => window.kicadweb.project.session.hold(true))));
    const ra = await alice.page.evaluate((k) => window.kicadweb.project.move([k], -2540000, 0), target.kiid);
    const rb = await bob.page.evaluate((k) => window.kicadweb.project.setProps(k, { Value: "C5_VALUE" }), target.kiid);
    await Promise.all([alice, bob].map((p) => p.page.evaluate(() => window.kicadweb.project.session.hold(false))));
    const c = await converge([alice, bob], "C5");
    const after = (await alice.page.evaluate(() => window.kicadweb.project.items())).find((i) => i.kiid === target.kiid);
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
    await bob.page.evaluate(() => window.kicadweb.project.session.hold(true));
    const rb = await bob.page.evaluate((k) => window.kicadweb.project.move([k], 0, 1270000), wire.kiid);
    const ra = await alice.page.evaluate((k) => window.kicadweb.project.remove([k]), wire.kiid);
    await alice.page.evaluate(() => window.kicadweb.project.session.settled(20000));
    await bob.page.evaluate(() => window.kicadweb.project.session.hold(false));
    const c = await converge([alice, bob], "C6");
    const rejected = await bob.page.evaluate(() => window.kicadweb.project.session.rejected.length);
    step({ name: "C6 an edit of a deleted wire is rejected and rolled back", ok: ra.ok && rb.ok && rejected >= 1 && c.converged, rejected, ...c });
  }

  // C7 undo/redo
  {
    const undone = await alice.page.evaluate(async () => {
      // Alice's stack: C5 move, C4 label, C2 move (C6 delete on top)
      const p = window.kicadweb.project;
      const r = [];
      for (let i = 0; i < 4; i++) r.push(await p.undo());
      return r;
    });
    let c = await converge([alice, bob], "C7 undo");
    const atStart = (await alice.page.evaluate(() => window.kicadweb.project.items())).find((i) => i.kiid === symbol.kiid);
    const redone = await alice.page.evaluate(() => window.kicadweb.project.redo());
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
      Object.entries(z).filter(([n]) => n.endsWith(".kicad_sch")).map(([n, d]) => [n.replace(/^complex_hierarchy\//, ""), Buffer.from(d).toString("utf8")]),
    );
    await writeFile(join(out, "final-sheets.json"), JSON.stringify(srv, null, 1));
    step({ name: "C9 zip download = server = every page", ok: res.ok && same(zipped, srv.files) && same(a, srv.files) && same(b, srv.files), seq: srv.seq });
  }
  // ---- T1..T7 eeschema's tools by mouse and keyboard
  await alice.page.evaluate(() => window.kicadweb.project.setMode("sch"));
  await bob.page.evaluate(() => window.kicadweb.project.setMode("sch"));
  await alice.page.waitForTimeout(500);
  const rootFile = "complex_hierarchy.kicad_sch";
  const sheetsOf = await alice.page.evaluate(() => window.kicadweb.project.sheets());
  await alice.page.evaluate((p) => window.kicadweb.project.showSheet(p), sheetsOf.find((s) => s.file === shared).path);
  // The whole sheet (the C steps' hooks zoom in on what they edit)
  await alice.page.evaluate(() => window.kicadweb.project.pane.fit());
  await alice.page.waitForTimeout(400);
  const sel = () => alice.page.evaluate(() => window.kicadweb.project.tools.selection);
  const client = (x, y) => alice.page.evaluate(([a, b]) => window.kicadweb.project.toClient(a, b), [x, y]);
  const centre = (it) => ({ x: it.bbox[0] + it.bbox[2] / 2, y: it.bbox[1] + it.bbox[3] / 2 });
  // Symbols a click at their box's centre lands on (a box includes the fields, whose centre can be
  // empty paper), checked with the page's hit test at the zoom shown
  const fresh = async (file) => {
    const symbols = (await items(alice, file)).filter((i) => i.class === "SCH_SYMBOL");
    const hit = await alice.page.evaluate(async (list) => {
      const pr = window.kicadweb.project;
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
    await alice.page.waitForTimeout(300);
    const k = await alice.page.evaluate(() => window.kicadweb.project.pane.view.cssPerNm());
    const before = (await serverSheets()).seq;
    await alice.page.mouse.move(c.x, c.y);
    await alice.page.mouse.down();
    for (let i = 1; i <= 8; i++) await alice.page.mouse.move(c.x + (i * 5080000 * k) / 8, c.y, { steps: 1 });
    await alice.page.mouse.up();
    const r = await settle();
    const ops = await alice.page.evaluate(() => window.kicadweb.project.session.lastOps.map((o) => o.type));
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
    for (let i = 1; i <= 6; i++) await alice.page.mouse.move(a.x + ((b.x - a.x) * i) / 6, a.y + ((b.y - a.y) * i) / 6);
    await alice.page.mouse.up();
    await alice.page.waitForTimeout(600);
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
    const k = await alice.page.evaluate(() => window.kicadweb.project.pane.view.cssPerNm());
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
      const r = await alice.page.evaluate(([x, y]) => window.kicadweb.project.session && window.kicadweb.project.tools &&
        window.kicadweb.project.probeDisambiguate(x, y), [p.x, p.y]);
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
      await alice.page.waitForTimeout(900);
      const open = await alice.page.evaluate(() => window.kicadweb.project.tools.menu.isOpen);
      const labels = await alice.page.evaluate(() => window.kicadweb.project.tools.menu.labels);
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
    await alice.page.evaluate(() => window.kicadweb.project.pane.fit());
    await alice.page.waitForTimeout(400);
    const G = 1270000; // 50 mil, eeschema's wire grid
    const snapG = (v) => Math.round(v / G) * G;
    const sheet = (await alice.page.evaluate(() => window.kicadweb.project.current()));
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
    const drawState = () => alice.page.evaluate(() => window.kicadweb.project.drawing.state);
    const lastOps = () => alice.page.evaluate(() => window.kicadweb.project.session.lastOps.map((o) => ({ kind: o.kind, type: o.type, kiid: o.kiid })));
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
        const removed = await alice.page.evaluate((k) => window.kicadweb.project.remove([k]), junctionKiid);
        await settleEdit();
        await alice.page.evaluate(() => window.kicadweb.project.pane.fit());
        await alice.page.waitForTimeout(300);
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
      await label("D10 note", null);
      await clickAt(at.x, at.y);
      const r = await settleEdit();
      step({ name: "D10 T places text", ok: r.converged && /\(text "D10 note"/.test(await fileNow()), ...r });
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
      const k = await alice.page.evaluate(() => window.kicadweb.project.pane.view.cssPerNm());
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

    {
      const c = await settle();
      step({ name: "D13 everything converged byte-identically after the drawing", ok: c.converged, ...c });
    }
  }

  // T9 phone width
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => logs.push(`phone pageerror: ${e.message}`));
    await page.goto(`${base}/p/${projectId}?name=Phone&renderer=${renderer}`);
    await page.waitForFunction(() => window.kicadweb?.project?.tools, null, { timeout: 180000 });
    await page.waitForTimeout(500);
    await page.evaluate(() => window.kicadweb.project.setMode("sch"));
    await page.waitForTimeout(500);
    await page.evaluate((p) => window.kicadweb.project.showSheet(p), sheetsOf.find((s) => s.file === shared).path);
    await page.waitForTimeout(500);
    const t = (await fresh(shared))[0];
    const p = await page.evaluate(([a, b]) => window.kicadweb.project.toClient(a, b), [centre(t).x, centre(t).y]);
    await page.touchscreen.tap(p.x, p.y);
    await page.waitForTimeout(600);
    // At a phone's zoom a tap often lands on a symbol and its field at once: eeschema asks which
    // (its clarification menu); the symbol is picked from the menu with another tap
    const menu = await page.evaluate(() => {
      const m = window.kicadweb.project.tools.menu;
      return m.isOpen ? m.labels : null;
    });
    if (menu) {
      const i = menu.findIndex((l) => l.startsWith("Symbol"));
      const item = page.locator(".popup-menu [role=menuitem]").nth(Math.max(0, i));
      const box = await item.boundingBox();
      if (box) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(600);
    }
    const s = await page.evaluate(() => window.kicadweb.project.tools.selection);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    await page.screenshot({ path: join(out, `${renderer}-phone.png`) });
    step({ name: "T9 phone width: a tap selects", ok: s.includes(t.kiid) && !overflow, selected: s, overflow });
    // D14 phone: the Wire tool from the toolbar, taps for the points, Finish from the hint line
    {
      const G = 1270000;
      const all2 = await items(alice, shared);
      const x = Math.round((Math.min(...all2.map((i) => i.bbox[0])) + 6 * G) / G) * G;
      const y = Math.round((Math.max(...all2.map((i) => i.bbox[1] + i.bbox[3])) + 20 * G) / G) * G;
      await page.evaluate(([cx, cy]) => window.kicadweb.project.pane.setViewport({ cx, cy, nmPerCssPixel: 50000 }), [x, y]);
      await page.waitForTimeout(400);
      const seq0 = (await serverSheets()).seq;
      const toolbar = await page.locator("#sch-draw").boundingBox();
      await page.locator('#sch-draw [data-tool="wire"]').tap();
      await page.waitForTimeout(300);
      const tapAt = async (wx, wy) => {
        const q = await page.evaluate(([a, b]) => window.kicadweb.project.toClient(a, b), [wx, wy]);
        await page.touchscreen.tap(q.x, q.y);
        await page.waitForTimeout(500);
      };
      await tapAt(x - 4 * G, y);
      await tapAt(x + 4 * G, y);
      const drawing = await page.evaluate(() => window.kicadweb.project.drawing.state.drawing);
      await page.locator("#sch-draw-hint button", { hasText: "Finish" }).tap();
      await page.waitForTimeout(300);
      for (const t0 = Date.now(); (await serverSheets()).seq <= seq0 && Date.now() - t0 < 15000; ) await page.waitForTimeout(100);
      const r = await converge([alice, bob], "D14");
      const ops = await page.evaluate(() => window.kicadweb.project.session.lastOps.map((o) => `${o.kind} ${o.type}`));
      const overflow2 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      await page.screenshot({ path: join(out, `${renderer}-phone-draw.png`) });
      step({
        name: "D14 phone width: the Wire tool, taps for the corners, Finish",
        ok: !!toolbar && toolbar.width <= 390 && drawing === true && r.converged && r.seq === seq0 + 1 && ops.includes("add SCH_LINE") && !overflow2,
        drawing, ops, overflow: overflow2, ...r,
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
      ok: res.ok && /KiCad 10\.0/.test(format) && versions.length === 2 && versions.every(([, v]) => v === want),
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
