// SPDX-License-Identifier: AGPL-3.0-or-later
// M11 d1 end to end: pcbnew's Properties panel in the board inspector (app/src/collab/item-properties.ts;
// core-harness/src/item_properties.h), with the document server (data dir) and headless Chromium pages (Alice,
// Bob) on KiCad's complex_hierarchy board alone.
//   I1  one footprint selected: the Properties disclosure lists KiCad's groups and properties; its Clearance
//       Override is empty ("Default")
//   I2  three footprints: the reference is "Mixed"; a Clearance Override typed sets all three in one group, which
//       Bob's core has; undo takes it off all three
//   I3  three tracks: a Width typed is on all three for Bob
//   I4  a pad: its Position X typed moves its footprint (as pcbnew does)
//   I5  phone width (390 px): the inspector with the properties fits
//
//   node item-properties.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                            --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
const port = Number(opt("port", "8791"));
const serverPath = opt("server");
const BOARD = "complex_hierarchy";

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const server = spawn(
  process.execPath,
  [serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")],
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
const step = (s) => {
  const ok = s.ok === true;
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${ok ? "" : " " + JSON.stringify(s).slice(0, 2000)}`);
};
const checked = (checks) => ({ ok: Object.values(checks).every((v) => v === true), failedChecks: Object.keys(checks).filter((k) => checks[k] !== true) });
const logs = [];
const live = new Set();

async function open(name, path, viewport = { width: 1400, height: 900 }, touch = false) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  await page.goto(`${base}${path}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.kicadweb?.collab?.session?.connected && window.kicadweb.collab.itemProperties, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  live.add(page);
  page.on("close", () => live.delete(page));
  return { ctx, page, name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const seqOf = (p) => ev(p, () => window.kicadweb.collab.session.serverSeq);
async function settled(pages) {
  await Promise.all(pages.map((p) => ev(p, () => window.kicadweb.collab.session.settled(20000))));
  const t = Date.now();
  while (Date.now() - t < 20000) {
    const seqs = await Promise.all(pages.map(seqOf));
    if (seqs.every((s) => s === seqs[0])) return;
    await new Promise((r) => setTimeout(r, 200));
  }
}
const list = (p, cls) => ev(p, (c) => window.kicadweb.collab.client.request("kicadweb.board.v1.List", { class: c }).then((r) => r.items), cls);
const props = (p, kiids) => ev(p, (k) => window.kicadweb.collab.client.request("kicadweb.edit.v1.Properties", { kiids: k }), kiids);
const valueOf = (r, name) => {
  const found = r.properties.find((x) => x.name === name);
  return found?.mixed ? "mixed" : found?.value;
};
/** Select @a kiids (as a click and box selection do) and open the Properties disclosure. */
async function select(p, kiids) {
  await ev(p, (k) => window.kicadweb.collab.tool.select(k), kiids);
  await p.page.waitForFunction((n) => window.kicadweb.collab.itemProperties.kiids.length === n, kiids.length, { timeout: 30000 });
  const details = p.page.locator("#all-props");
  if (!(await details.evaluate((d) => d.open))) await details.locator("summary").click();
  await p.page.waitForFunction((n) => {
    const ip = window.kicadweb.collab.itemProperties;
    return ip.kiids.length === n && ip.shown.length > 0 && document.querySelector("#all-props .props-title");
  }, kiids.length, { timeout: 30000 });
  await p.page.waitForTimeout(300);
}
const row = (p, name) => p.page.locator(`#all-props [data-property="${name}"]`);
const type = async (p, name, value) => {
  const input = row(p, name).locator("input");
  await input.fill(value);
  const s0 = await seqOf(p);
  await input.press("Enter");
  await p.page.waitForFunction((s) => window.kicadweb.collab.session.serverSeq > s, s0, { timeout: 30000 });
};

try {
  const f = new FormData();
  f.append("pcb", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pcb`))]), `${BOARD}.kicad_pcb`);
  f.append("pro", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
  f.append("title", "Properties");
  f.append("by", "Alice");
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const board = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(board)}`);
  const alice = await open("Alice", `/b/${board.id}`);
  const bob = await open("Bob", `/b/${board.id}`);
  const footprints = (await list(alice, "FOOTPRINT")).sort((a, b) => String(a.ref).localeCompare(String(b.ref)));

  // I1
  {
    await select(alice, [footprints[0].kiid]);
    const title = await alice.page.locator("#all-props .props-title").textContent();
    const groups = await alice.page.locator("#all-props .props-group").allTextContents();
    const placeholder = await row(alice, "Clearance Override").locator("input").getAttribute("placeholder");
    const names = await ev(alice, () => window.kicadweb.collab.itemProperties.shown.map((p) => p.name));
    await alice.page.screenshot({ path: join(out, "one.png") });
    step({
      name: "I1 one footprint: KiCad's groups and properties; its Clearance Override is the default (empty)",
      ...checked({
        title: title === "Footprint",
        groups: groups.length > 1,
        names: ["Position X", "Position Y", "Orientation", "Reference", "Value", "Clearance Override"].every((n) => names.includes(n)),
        placeholder: placeholder === "Default",
      }),
      title,
      groups,
      names,
    });
  }

  // I2
  {
    const three = footprints.slice(0, 3).map((x) => x.kiid);
    await select(alice, three);
    const mixed = await row(alice, "Reference").locator("input").getAttribute("placeholder");
    const s0 = await seqOf(alice);
    await type(alice, "Clearance Override", "0.3");
    await settled([alice, bob]);
    const one = (await seqOf(bob)) === s0 + 1;
    const after = valueOf(await props(bob, three), "Clearance Override");
    await ev(alice, () => window.kicadweb.collab.session.undo());
    await settled([alice, bob]);
    const undone = valueOf(await props(bob, three), "Clearance Override");
    await alice.page.screenshot({ path: join(out, "three.png") });
    step({
      name: "I2 three footprints: the reference is Mixed; a Clearance Override sets all three in one group; undo takes it off",
      ...checked({ mixed: mixed === "Mixed", one, after: after === 300000, undone: undone === null }),
      mixed,
      after,
      undone,
    });
  }

  // I3
  {
    const tracks = (await list(alice, "PCB_TRACK")).slice(0, 3).map((x) => x.kiid);
    await select(alice, tracks);
    await type(alice, "Width", "0.42");
    await settled([alice, bob]);
    const width = valueOf(await props(bob, tracks), "Width");
    step({ name: "I3 three tracks: a Width typed is on all three for Bob", ...checked({ width: width === 420000 }), width });
  }

  // I4
  {
    const pad = (await list(alice, "PAD")).find((p) => p.parent === footprints[0].kiid);
    await select(alice, [pad.kiid]);
    const before = (await list(bob, "FOOTPRINT")).find((x) => x.kiid === footprints[0].kiid);
    const x0 = Number(await row(alice, "Position X").locator("input").inputValue());
    await type(alice, "Position X", String(+(x0 + 1.27).toFixed(4)));
    await settled([alice, bob]);
    const after = (await list(bob, "FOOTPRINT")).find((x) => x.kiid === footprints[0].kiid);
    step({
      name: "I4 a pad's Position X moves its footprint",
      ...checked({ moved: after.x - before.x === 1270000 && after.y === before.y }),
      before: [before.x, before.y],
      after: [after.x, after.y],
    });
  }

  await alice.ctx.close();
  await bob.ctx.close();

  // I5 phone width
  {
    const phone = await open("Phone", `/b/${board.id}`, { width: 390, height: 844 }, true);
    await ev(phone, (k) => window.kicadweb.collab.tool.select([k]), footprints[0].kiid);
    const details = phone.page.locator("#all-props");
    await details.locator("summary").scrollIntoViewIfNeeded();
    if (!(await details.evaluate((d) => d.open))) await details.locator("summary").tap();
    await phone.page.waitForFunction(() => window.kicadweb.collab.itemProperties.shown.length > 0, null, { timeout: 30000 });
    await phone.page.waitForTimeout(400);
    const fit = await ev(phone, () => {
      const d = document.documentElement;
      const r = document.getElementById("all-props").getBoundingClientRect();
      return { client: d.clientWidth, scroll: d.scrollWidth, left: r.left, right: r.right };
    });
    await phone.page.screenshot({ path: join(out, "phone.png") });
    step({ name: "I5 phone width (390 px): the inspector with the properties fits", ...checked({ fits: fit.scroll <= fit.client && fit.left >= 0 && fit.right <= fit.client + 1 }), fit });
    await phone.ctx.close();
  }
} catch (e) {
  step({ name: "exception", ok: false, error: String(e?.stack || e) });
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
