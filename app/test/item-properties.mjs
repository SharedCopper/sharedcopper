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
//   I15 a track's Layer and Net are chosen from lists of the board's layers and nets; Bob's track has them; undo
//   I5  phone width (390 px): the inspector with the properties fits
//   M11 d2:
//   I6  Add Field: a name typed in the Fields group's add row adds the field (a rename/remove menu on its row);
//       a value typed; Bob has both
//   I7  the field renamed and removed from its menu, as Bob sees it; undo brings it back with its value
//   I8  Add Custom Property on a track (the group shows without members), its value; a used name refused
//   I9  Edit Text and Graphics Properties from the ⋯ menu: every reference designator 1.5 mm high and italic,
//       one group, in Bob's save
//   M11 d3:
//   I10 a pad's Properties… (its context menu) opens Pad Properties: a rounded rectangle 2 mm wide, one group, as
//       Bob's core shows it
//   I11 a pad size of 0: KiCad's check refuses it in the dialog (no op); E opens the dialog on a pad
//   I12 Copy Pad Properties to Default on one pad, Paste Default Pad Properties to Selected on another: one group,
//       Bob's pad has the shape; undo
//   I13 Push Pad Properties to Other Pads… (Change Pads on Current Footprint): the footprint's pads like the first
//   I14 phone width (390 px): the Pad Properties dialog fits
//
//   node item-properties.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                            --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { editsSince } from "./edits-since.mjs";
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
const port = Number(opt("port", "8791"));
const serverPath = opt("server");
const BOARD = "complex_hierarchy";

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")]),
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
  const ctx = await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  await page.goto(`${base}${path}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.itemProperties, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  live.add(page);
  page.on("close", () => live.delete(page));
  return { ctx, page, name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const seqOf = (p) => ev(p, () => window.sharedcopper.collab.session.serverSeq);
async function settled(pages) {
  await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.session.settled(20000))));
  const t = Date.now();
  while (Date.now() - t < 20000) {
    const seqs = await Promise.all(pages.map(seqOf));
    if (seqs.every((s) => s === seqs[0])) return;
    await new Promise((r) => setTimeout(r, 200));
  }
}
const list = (p, cls) => ev(p, (c) => window.sharedcopper.collab.client.request("sharedcopper.board.v1.List", { class: c }).then((r) => r.items), cls);
const props = (p, kiids) => ev(p, (k) => window.sharedcopper.collab.client.request("sharedcopper.edit.v1.Properties", { kiids: k }), kiids);
const valueOf = (r, name) => {
  const found = r.properties.find((x) => x.name === name);
  return found?.mixed ? "mixed" : found?.value;
};
/** Select @a kiids (as a click and box selection do) and open the Properties disclosure. */
async function select(p, kiids) {
  await ev(p, (k) => window.sharedcopper.collab.tool.select(k), kiids);
  await p.page.waitForFunction((n) => window.sharedcopper.collab.itemProperties.kiids.length === n, kiids.length, { timeout: 30000 });
  const details = p.page.locator("#all-props");
  if (!(await details.evaluate((d) => d.open))) await details.locator("> summary").click();
  await p.page.waitForFunction((n) => {
    const ip = window.sharedcopper.collab.itemProperties;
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
  await p.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 30000 });
};

try {
  const f = new FormData();
  f.append("pcb", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pcb`))]), `${BOARD}.kicad_pcb`);
  f.append("pro", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
  f.append("title", "Properties");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const board = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(board)}`);
  const alice = await open("Alice", board.url);
  const bob = await open("Bob", board.url);
  const footprints = (await list(alice, "FOOTPRINT")).sort((a, b) => String(a.ref).localeCompare(String(b.ref)));

  // I1
  {
    await select(alice, [footprints[0].kiid]);
    const title = await alice.page.locator("#all-props .props-title").textContent();
    const groups = await alice.page.locator("#all-props .props-group").allTextContents();
    const placeholder = await row(alice, "Clearance Override").locator("input").getAttribute("placeholder");
    const names = await ev(alice, () => window.sharedcopper.collab.itemProperties.shown.map((p) => p.name));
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
    const one = (await editsSince(bob, s0)) === 1;
    const after = valueOf(await props(bob, three), "Clearance Override");
    await ev(alice, () => window.sharedcopper.collab.session.undo());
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

  // I15
  {
    const info = (p, kiid) => ev(p, (kiid) => window.sharedcopper.client.request("sharedcopper.edit.v1.ItemInfo", { kiid }).then((r) => r.info), kiid);
    const track = await info(alice, (await list(alice, "PCB_TRACK"))[0].kiid);
    await select(alice, [track.kiid]);
    const others = row(alice, "Layer").locator('[role="radio"]');
    const layers = await others.count();
    const from = await row(alice, "Layer").locator('[aria-checked="true"]').textContent();
    await row(alice, "Layer").locator('[aria-checked="false"]').first().click();
    await settled([alice, bob]);
    const { layer } = await info(bob, track.kiid);
    const net = row(alice, "Net").locator("button");
    const was = await net.textContent();
    await net.click();
    await alice.page.getByRole("menuitem", { name: "GND", exact: true }).click();
    await settled([alice, bob]);
    const { net: now } = await info(bob, track.kiid);
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await settled([alice, bob]);
    const back = await info(bob, track.kiid);
    step({
      name: "I15 a track's Layer and Net are chosen from the board's own",
      ...checked({ layers: layers === 2, layer: layer !== track.layer, named: !/^\d+$/.test(was), net: now === "GND", undone: back.layer === track.layer && back.net === track.net }),
      from,
      layer,
      was,
      now,
    });
  }

  // I6
  const fp = footprints[1].kiid;
  {
    await select(alice, [fp]);
    const s0 = await seqOf(alice);
    const add = alice.page.locator('#all-props [data-add="Fields"]');
    await add.locator("input").fill("MPN");
    await add.locator("button").click();
    await alice.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 30000 });
    await alice.page.waitForFunction(() => window.sharedcopper.collab.itemProperties.shown.some((p) => p.name === "MPN"), null, { timeout: 30000 });
    await type(alice, "MPN", "PN-100");
    await settled([alice, bob]);
    const bobs = await props(bob, [fp]);
    const mpn = bobs.properties.find((p) => p.name === "MPN");
    step({
      name: "I6 Add Field: a field named first, in Fields with a rename/remove menu; its value typed; Bob has both",
      ...checked({ group: mpn?.group === "Fields", key: mpn?.key === true, value: mpn?.value === "PN-100", menu: (await row(alice, "MPN").locator(".props-key-btn").count()) === 1 }),
      mpn,
    });
  }

  // I7
  {
    await row(alice, "MPN").locator(".props-key-btn").click();
    await alice.page.getByRole("menuitem", { name: "Rename…" }).click();
    const input = alice.page.locator('#all-props input[aria-label="New name for MPN"]');
    await input.waitFor({ timeout: 10000 });
    await input.fill("Manufacturer PN");
    let s0 = await seqOf(alice);
    await input.press("Enter");
    await alice.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 30000 });
    await settled([alice, bob]);
    const renamed = await props(bob, [fp]);
    await alice.page.waitForFunction(() => window.sharedcopper.collab.itemProperties.shown.some((p) => p.name === "Manufacturer PN"), null, { timeout: 30000 });
    await row(alice, "Manufacturer PN").locator(".props-key-btn").click();
    s0 = await seqOf(alice);
    await alice.page.getByRole("menuitem", { name: "Remove Field" }).click();
    await alice.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 30000 });
    await settled([alice, bob]);
    const removed = await props(bob, [fp]);
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await settled([alice, bob]);
    const back = await props(bob, [fp]);
    const names = (r) => r.properties.map((p) => p.name);
    step({
      name: "I7 a field renamed and removed from its menu, as Bob sees it; undo brings it back with its value",
      ...checked({
        renamed: names(renamed).includes("Manufacturer PN") && !names(renamed).includes("MPN"),
        removed: !names(removed).includes("Manufacturer PN"),
        back: valueOf(back, "Manufacturer PN") === "PN-100",
      }),
    });
  }

  // I8
  {
    const track = (await list(alice, "PCB_TRACK"))[0].kiid;
    await select(alice, [track]);
    const add = alice.page.locator('#all-props [data-add="Custom Properties"]');
    const s0 = await seqOf(alice);
    await add.locator("input").fill("Review");
    await add.locator("input").press("Enter");
    await alice.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 30000 });
    await alice.page.waitForFunction(() => window.sharedcopper.collab.itemProperties.shown.some((p) => p.name === "Review"), null, { timeout: 30000 });
    await type(alice, "Review", "check width");
    await settled([alice, bob]);
    const review = (await props(bob, [track])).properties.find((p) => p.name === "Review");
    const refused = await ev(alice, (k) => window.sharedcopper.collab.itemProperties.key("addCustomProperty", "Width").then((r) => r.ok), track);
    step({
      name: "I8 Add Custom Property on a track (the group is shown without members); a used name is refused",
      ...checked({ group: review?.group === "Custom Properties", value: review?.value === "check width", refused: refused === false }),
      review,
    });
  }

  // I9
  {
    await alice.page.locator("#doc-menu-btn").click();
    await alice.page.getByRole("menuitem", { name: "Edit Text and Graphics Properties…" }).click();
    const dialog = alice.page.locator("#text-graphics");
    await dialog.waitFor({ state: "visible", timeout: 10000 });
    await dialog.locator('[data-scope="references"]').click();
    await dialog.locator('input[data-length="textHeight"]').fill("1.5");
    await dialog.locator('[data-option="italic"] [data-value="on"]').click();
    const s0 = await seqOf(alice);
    await dialog.screenshot({ path: join(out, "text-graphics.png") });
    await dialog.getByRole("button", { name: "Apply and Close" }).click();
    await alice.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 30000 });
    await settled([alice, bob]);
    const closed = !(await dialog.evaluate((d) => d.open));
    const last = await ev(alice, () => window.sharedcopper.collab.textGraphics.last);
    const text = new TextDecoder().decode(await ev(bob, () => window.sharedcopper.collab.client.request("sharedcopper.board.v1.Save", {}).then((r) => Array.from(new Uint8Array(r.data)))).then((a) => new Uint8Array(a)));
    const refs = text.split('(property "Reference"').slice(1).map((s) => s.slice(0, s.indexOf("(property ") > 0 ? s.indexOf("(property ") : 800));
    // (KiCad writes a text's size height first; the dialog also takes footprint texts that show ${REFERENCE})
    const done = refs.filter((s) => /\(size 1\.5 [\d.]+\)/.test(s) && /\(italic yes\)/.test(s)).length;
    step({
      name: "I9 Edit Text and Graphics Properties (⋯ menu): every reference designator 1.5 mm high and italic, one group, as Bob saves it",
      ...checked({ closed, count: last?.ok === true && last.count >= footprints.length, one: (await editsSince(bob, s0)) === 1, refs: refs.length === footprints.length && done === refs.length }),
      last,
      refs: refs.length,
      done,
    });
  }

  // I9b: an outline font set mid-session. The pages' cores have only the fonts' index and fetch a font's file
  // when a text first uses it (app/src/fonts.ts): Bob's core lays out the references with the file it fetched,
  // and its glyph outlines (render_cache) must equal those of the server's core, which reads the fonts from disk.
  {
    await alice.page.locator("#doc-menu-btn").click();
    await alice.page.getByRole("menuitem", { name: "Edit Text and Graphics Properties…" }).click();
    const dialog = alice.page.locator("#text-graphics");
    await dialog.waitFor({ state: "visible", timeout: 10000 });
    if (!(await dialog.locator('[data-scope="references"] [aria-checked="true"], [data-scope="references"][aria-checked="true"]').count()))
      await dialog.locator('[data-scope="references"]').click();
    await dialog.locator('button[aria-label^="Font:"]').click();
    await alice.page.getByRole("menuitem", { name: "Liberation Sans", exact: true }).click();
    const s0 = await seqOf(alice);
    await dialog.getByRole("button", { name: "Apply and Close" }).click();
    await alice.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 30000 });
    await settled([alice, bob]);
    const refsOf = (text) =>
      text.split('(property "Reference"').slice(1).map((s) => s.slice(0, s.indexOf("(property ") > 0 ? s.indexOf("(property ") : 4000));
    const bobText = new TextDecoder().decode(await ev(bob, () => window.sharedcopper.collab.client.request("sharedcopper.board.v1.Save", {}).then((r) => Array.from(new Uint8Array(r.data)))).then((a) => new Uint8Array(a)));
    const dl = await fetch(`${base}/api/boards/${board.id}/download?format=native`);
    const serverText = dl.ok ? await dl.text() : "";
    const bobRefs = refsOf(bobText);
    const serverRefs = refsOf(serverText);
    const outline = bobRefs.filter((s) => s.includes('(face "Liberation Sans")') && s.includes("(render_cache")).length;
    step({
      name: "I9b Edit Text and Graphics: every reference in Liberation Sans; Bob's core fetched the font and lays the texts out as the server's",
      ...checked({
        downloaded: dl.ok,
        outline: bobRefs.length === footprints.length && outline === bobRefs.length,
        same: JSON.stringify(bobRefs) === JSON.stringify(serverRefs),
      }),
      refs: bobRefs.length,
      outline,
    });
  }

  // M11 d3: Pad Properties on the footprint with the most pads
  const allPads = await list(alice, "PAD");
  const padCount = new Map();
  for (const p of allPads) padCount.set(p.parent, (padCount.get(p.parent) ?? 0) + 1);
  const padFp = footprints.reduce((best, f) => ((padCount.get(f.kiid) ?? 0) > (padCount.get(best.kiid) ?? 0) ? f : best), footprints[0]);
  const fpPads = allPads.filter((p) => p.parent === padFp.kiid);
  const padInfo = (p, kiid) => ev(p, (k) => window.sharedcopper.collab.client.request("sharedcopper.edit.v1.PadProperties", { kiid: k }), kiid);
  const menuOn = async (p, pad, label) => {
    await ev(p, (k) => window.sharedcopper.collab.tool.select([k]), pad.kiid);
    await ev(p, async ([x, y]) => {
      const c = window.sharedcopper.collab;
      await c.tool.settledSelection();
      await c.contextMenu.openSelect({ x, y }, c.toClient(x, y));
    }, [pad.x, pad.y]);
    await p.page.waitForFunction(() => window.sharedcopper.collab.contextMenu.isOpen, null, { timeout: 10000 });
    const labels = await ev(p, () => window.sharedcopper.collab.contextMenu.menu.labels);
    await p.page.locator(`.popup-menu [role="menuitem"][data-label="${label}"]`).click();
    return labels;
  };
  const dlg = (p) => p.page.locator("#pad-properties");

  // I10
  {
    const pad = fpPads[0];
    const labels = await menuOn(alice, pad, "Properties…");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.padDialog.shown, null, { timeout: 30000 });
    const number = await dlg(alice).locator('[data-control="number"]').inputValue();
    await dlg(alice).locator('.props-menu-btn[aria-label^="Pad shape"]').click();
    await alice.page.locator('.popup-menu [role="menuitem"][data-label="Rounded rectangle"]').click();
    const size = dlg(alice).locator('[data-control="sizeX"]');
    await size.fill("2");
    await size.press("Tab");
    await alice.page.waitForTimeout(600);
    const s0 = await seqOf(alice);
    await alice.page.screenshot({ path: join(out, "pad-dialog.png") });
    await dlg(alice).locator(".primary-btn").click();
    await alice.page.waitForFunction(() => !window.sharedcopper.collab.padDialog.shown, null, { timeout: 30000 });
    await settled([alice, bob]);
    const shown = await padInfo(bob, pad.kiid);
    const l0 = shown.controls.layers[0];
    step({
      name: "I10 a pad's Properties… opens Pad Properties: a rounded rectangle 2 mm wide, one group, in Bob's core",
      ...checked({
        menu: labels.includes("Copy Pad Properties to Default") && labels.includes("Push Pad Properties to Other Pads…"),
        number: number === shown.controls.number,
        one: (await editsSince(bob, s0)) === 1,
        shape: l0.shape === 4,
        size: l0.sizeX === 2000000,
      }),
      labels,
      layer: l0,
      last: await ev(alice, () => window.sharedcopper.collab.padDialog.last),
    });
  }

  // I11
  {
    const pad = fpPads[1];
    await ev(alice, (k) => window.sharedcopper.collab.tool.select([k]), pad.kiid);
    await ev(alice, () => window.sharedcopper.collab.tool.settledSelection());
    await alice.page.locator("#stage").focus().catch(() => {});
    await alice.page.keyboard.press("e");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.padDialog.shown, null, { timeout: 30000 });
    const size = dlg(alice).locator('[data-control="sizeX"]');
    await size.fill("0");
    await size.press("Tab");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.padDialog.messages.errors.length > 0, null, { timeout: 30000 });
    const live = await ev(alice, () => window.sharedcopper.collab.padDialog.messages);
    const s0 = await seqOf(alice);
    await dlg(alice).locator(".primary-btn").click();
    await alice.page.waitForFunction(() => window.sharedcopper.collab.padDialog.last !== null, null, { timeout: 30000 });
    const last = await ev(alice, () => window.sharedcopper.collab.padDialog.last);
    const stillOpen = await ev(alice, () => window.sharedcopper.collab.padDialog.shown);
    const shownErrors = await dlg(alice).locator(".pad-messages .pad-error").count();
    await dlg(alice).locator("button", { hasText: "Cancel" }).click();
    await alice.page.waitForTimeout(300);
    step({
      name: "I11 E on a pad opens Pad Properties; a size of 0 is refused by KiCad's check in the dialog (no op)",
      ...checked({ live: live.errors.length > 0, refused: last?.ok === false, stillOpen, shownErrors: shownErrors > 0, noOp: (await seqOf(alice)) === s0 }),
      live,
      last,
    });
  }

  // I12
  {
    const target = fpPads[2] ?? fpPads[1];
    const before = (await padInfo(bob, target.kiid)).controls.layers[0].shape;
    await menuOn(alice, fpPads[0], "Copy Pad Properties to Default");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.padActions.buffer !== null, null, { timeout: 30000 });
    const s0 = await seqOf(alice);
    await menuOn(alice, target, "Paste Default Pad Properties to Selected");
    await alice.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 30000 });
    await settled([alice, bob]);
    const pasted = (await padInfo(bob, target.kiid)).controls.layers[0];
    const one = (await editsSince(bob, s0)) === 1;
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await settled([alice, bob]);
    const undone = (await padInfo(bob, target.kiid)).controls.layers[0].shape;
    step({
      name: "I12 Copy Pad Properties to Default, then Paste Default Pad Properties to Selected on another pad: one group, Bob has it; undo",
      ...checked({ one, pasted: pasted.shape === 4 && pasted.sizeX === 2000000, undone: undone === before }),
      before,
      pasted,
      undone,
    });
  }

  // I13
  {
    await menuOn(alice, fpPads[0], "Push Pad Properties to Other Pads…");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.padActions.pushShown, null, { timeout: 30000 });
    const push = alice.page.locator("#push-pad-properties");
    await push.locator('[data-filter="shape"]').click();
    await push.locator('[data-filter="size"]').click();
    const s0 = await seqOf(alice);
    await push.locator(".primary-btn").click();
    await alice.page.waitForFunction(() => !window.sharedcopper.collab.padActions.pushShown, null, { timeout: 30000 });
    await settled([alice, bob]);
    const last = await ev(alice, () => window.sharedcopper.collab.padActions.last);
    const shapes = await Promise.all(fpPads.map(async (p) => (await padInfo(bob, p.kiid)).controls.layers[0].shape));
    step({
      name: "I13 Push Pad Properties to Other Pads… on the current footprint (shape and size filters off): one group, Bob's pads alike",
      ...checked({ one: (await editsSince(bob, s0)) === 1, count: (last?.count ?? 0) >= 2, alike: shapes.filter((s) => s === 4).length === last?.count }),
      last,
      shapes,
    });
  }

  await alice.ctx.close();
  await bob.ctx.close();

  // I14 phone width
  {
    const phone = await open("Phone", board.url, { width: 390, height: 844 }, true);
    await ev(phone, (k) => window.sharedcopper.collab.padDialog.open(k), fpPads[0].kiid);
    await phone.page.waitForFunction(() => window.sharedcopper.collab.padDialog.shown, null, { timeout: 30000 });
    await phone.page.waitForTimeout(400);
    const fit = await ev(phone, () => {
      const d = document.documentElement;
      const r = document.getElementById("pad-properties").getBoundingClientRect();
      return { client: d.clientWidth, scroll: d.scrollWidth, left: r.left, right: r.right };
    });
    await phone.page.screenshot({ path: join(out, "pad-phone.png") });
    step({ name: "I14 phone width (390 px): the Pad Properties dialog fits", ...checked({ fits: fit.scroll <= fit.client && fit.left >= 0 && fit.right <= fit.client + 1 }), fit });
    await phone.ctx.close();
  }

  // I5 phone width
  {
    const phone = await open("Phone", board.url, { width: 390, height: 844 }, true);
    await ev(phone, (k) => window.sharedcopper.collab.tool.select([k]), footprints[0].kiid);
    const details = phone.page.locator("#all-props");
    await phone.page.locator('.pane-tabs [data-pane="inspector"]').tap();
    await details.locator("> summary").scrollIntoViewIfNeeded();
    if (!(await details.evaluate((d) => d.open))) await details.locator("> summary").tap();
    await phone.page.waitForFunction(() => window.sharedcopper.collab.itemProperties.shown.length > 0, null, { timeout: 30000 });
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
