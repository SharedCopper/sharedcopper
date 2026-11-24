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
  const ok = s.ok !== false;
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
