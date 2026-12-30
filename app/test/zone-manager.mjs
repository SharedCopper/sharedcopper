// SPDX-License-Identifier: AGPL-3.0-or-later
// M11 b end to end: zones (app/src/collab/zone-manager.ts, zone-dialog.ts, point-edit.ts; core-harness/src/zones.h), with
// the document server (data dir) and headless Chromium pages (Alice, Bob) on KiCad's multichannel mixer board (a vbias zone
// on F.Cu over a GND zone on both layers, and four placement rule areas). The mouse and keys are the page's own.
// Points are mm from the board outline's top left.
//   M1 the Copper Zones card's Zone Manager button opens the list: vbias above GND, the rule areas under "No
//      priority"; the filter and its chips, and the layer menu; a row selects its zone on the board
//   M2 Alice draws a +12V zone with Priority blank: it gets the lowest priority no other zone has (as pcbnew's) and is
//      last in the list, also in Bob's open Zone Manager
//   M3 Move up, then Move to top: one op group each, Bob's list follows, the button keeps the focus; undo
//   M4 Auto-assign says what it did, one op group (KiCad's swaps unranked zones on every run: docs/upstream/README.md)
//   M5 E opens Copper Zone Properties: a name in use is made unique, a fillet and a hatched fill with a layer offset
//      reach Bob, filled; a hatch gap below the minimum width keeps the dialog open with the core's reason
//   M6 Zones > Duplicate Zone onto Layer... from the right-click menu: a copy on F.Cu for Bob
//   M7 a cutout with Shift+C; its corner dragged with the mouse (Bob sees the outline move), a corner added with Insert, and
//      Chamfer Corner and Remove Corner from the right-click menu; removing down to the third corner takes the hole away
//   M8 Add a Similar Zone overlapping it, then Merge Zones on both: one zone for Bob, one undo step
//   M9 Zone Priority > Move to Bottom from the right-click menu
//   M11 Rule Area Properties' Placement, and Generate Placement Rule Areas (the ... menu's dialog), with its refusals
//   M12 a copper thieving zone from the card's Kind, its pattern set in its properties
//   M10 Delete in the Zone Manager asks inline; Delete there removes it for Bob
//
//   node zone-manager.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                         --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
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
const port = Number(opt("port", "8811"));
const serverPath = opt("server");
const BOARD = "multichannel_mixer";
// The board outline's top left (multichannel_mixer.kicad_pcb's Edge.Cuts), nm
const ORIGIN = { x: 89.46e6, y: 43.66e6 };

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
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.drawing, null, { timeout: 180000 });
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
const nextSeq = (p, s0) => p.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 30000 });
/** A board point, mm from the outline's top left, in nm. */
const bp = (x, y) => ({ x: ORIGIN.x + x * 1e6, y: ORIGIN.y + y * 1e6 });
/** Center @a p's view on @a w, @a mmAcross wide. */
async function zoomTo(p, w, mmAcross = 30) {
  await ev(
    p,
    async ([x, y, a]) => {
      const st = document.getElementById("stage").getBoundingClientRect();
      const nmPerPx = (a * 1e6) / st.width;
      await window.sharedcopper.collab.view.setViewport(x - (st.width / 2) * nmPerPx, y - (st.height / 2) * nmPerPx, nmPerPx);
    },
    [w.x, w.y, mmAcross],
  );
  await p.page.waitForTimeout(200);
}
/** The CSS point (page coordinates) of world point @a w on the canvas. */
const at = (p, w) =>
  ev(p, (q) => {
    const v = window.sharedcopper.collab.view;
    const c = v.worldToCss(q.x, q.y);
    const r = v.canvas.getBoundingClientRect();
    return { x: r.left + c.x, y: r.top + c.y };
  }, w);
async function clickAt(p, w) {
  const q = await at(p, w);
  await p.page.mouse.move(q.x, q.y, { steps: 3 });
  await p.page.mouse.click(q.x, q.y);
}
/** The zones @a p's core has: the manager's rows, in its order. */
const zonesOf = (p) => ev(p, () => window.sharedcopper.client.request("sharedcopper.zone.v1.List", {}).then((r) => r.zones));
const named = async (p, name) => (await zonesOf(p)).find((z) => z.name === name) ?? null;
const infoOf = (p, kiid) => ev(p, (k) => window.sharedcopper.collab.zoneInfo(k), kiid);
/** The zones named in a page's Zone Manager, in the order shown. */
const rowsOf = (p) => ev(p, () => [...document.querySelectorAll("#zone-manager .zone-row")].map((r) => ({ kiid: r.dataset.kiid, kind: r.dataset.kind, cells: [...r.cells].map((c) => c.textContent) })));
const managerNote = (p) => p.page.locator('#zone-manager [role="status"]').textContent();
/** An action's edit: one op group more on the server, the same board for both. */
async function edit(p, pages, run) {
  const s0 = await seqOf(p);
  await run();
  await nextSeq(p, s0);
  await settled(pages);
  return (await editsSince(p, s0));
}
const undo = (p, pages) => edit(p, pages, () => ev(p, () => window.sharedcopper.collab.session.undo()));
const selectZone = async (p, kiid) => {
  await ev(p, (k) => window.sharedcopper.collab.selectZone(k), kiid);
  await p.page.waitForFunction((k) => window.sharedcopper.collab.pointEditor.state.active && window.sharedcopper.collab.tool.selectedItems.some((i) => i.kiid === k), kiid, { timeout: 30000 });
};
const blur = (p) => p.page.evaluate(() => document.activeElement?.blur());
const esc = async (p) => {
  await blur(p);
  await p.page.keyboard.press("Escape");
  await p.page.waitForFunction(() => document.getElementById("tool-select").getAttribute("aria-pressed") === "true", null, { timeout: 30000 });
};
/** Click a closed outline with the zone tool: each corner, then the first again. */
async function clickOutline(p, pts) {
  for (const w of [...pts, pts[0]]) {
    const q = await at(p, w);
    await p.page.mouse.move(q.x - 8, q.y - 5, { steps: 2 });
    await p.page.mouse.move(q.x, q.y, { steps: 2 });
    await p.page.mouse.click(q.x, q.y);
    await p.page.waitForTimeout(80);
  }
}
/** Right-click at @a w and choose an entry (by id) of the menu, or of one of its submenus. */
async function contextChoose(p, w, id, submenu = "") {
  const q = await at(p, w);
  await p.page.mouse.move(q.x, q.y, { steps: 3 });
  await p.page.mouse.click(q.x, q.y, { button: "right" });
  await p.page.waitForFunction(() => window.sharedcopper.collab.contextMenu.isOpen, null, { timeout: 30000 });
  const labels = await ev(p, () => window.sharedcopper.collab.contextMenu.menu.labels);
  let sub = [];
  if (submenu) {
    await ev(p, (s) => window.sharedcopper.collab.contextMenu.menu.openSubmenuById(s), submenu);
    sub = await ev(p, () => window.sharedcopper.collab.contextMenu.menu.submenuLabels);
  }
  await p.page.locator(`[role="menuitem"][data-id="${id}"]:visible`).first().click();
  return { labels, sub };
}
const order = (rows, ...kiids) => rows.filter((r) => kiids.includes(r.kiid)).map((r) => kiids.indexOf(r.kiid)).join();
const near = (v, w, tol = 0.15e6) => Math.hypot(v[0] - w.x, v[1] - w.y) < tol;
/** Choose @a label (its start) in the open menu. */
async function chooseMenu(p, label) {
  await p.page.locator(`.popup-menu [role="menuitem"][data-label^="${label}"]`).first().click();
}


try {
  const f = new FormData();
  f.append("pcb", new Blob([await readFile(join(demos, "multichannel", `${BOARD}.kicad_pcb`))]), `${BOARD}.kicad_pcb`);
  f.append("pro", new Blob([await readFile(join(demos, "multichannel", `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
  f.append("title", "Zones");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const doc = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(doc)}`);
  const alice = await open("Alice", doc.url);
  const bob = await open("Bob", doc.url);
  const both = [alice, bob];
  const start = await zonesOf(bob);
  const bias = start.find((z) => z.net === "vbias");
  const plane = start.find((z) => z.net === "GND");
  const manager = alice.page.locator("#zone-manager");

  // M1
  {
    await ev(alice, () => document.getElementById("zone-manager-open").closest("details, [hidden]")?.setAttribute("open", ""));
    await alice.page.locator("#zone-manager-open").click();
    await alice.page.waitForFunction(() => document.querySelectorAll("#zone-manager .zone-row").length > 0, null, { timeout: 30000 });
    const all = await rowsOf(alice);
    await manager.screenshot({ path: join(out, "zone-manager.png") });
    await manager.getByPlaceholder("Zone or net name").fill("gnd");
    const gnd = await rowsOf(alice);
    await manager.locator('[data-by="net"]').click();
    const byName = await rowsOf(alice);
    await manager.locator('[data-by="net"]').click();
    await manager.getByPlaceholder("Zone or net name").fill("");
    await manager.locator('[data-filter="layer"]').click();
    await chooseMenu(alice, "B.Cu");
    const onB = await rowsOf(alice);
    await manager.locator('[data-filter="layer"]').click();
    await chooseMenu(alice, "All layers");
    await manager.locator(`.zone-row[data-kiid="${bias.kiid}"]`).click();
    await alice.page.waitForFunction((k) => window.sharedcopper.collab.tool.selectedItems.some((i) => i.kiid === k), bias.kiid, { timeout: 30000 }).catch(() => {});
    const selected = await ev(alice, () => window.sharedcopper.collab.tool.selectedItems.map((i) => i.kiid));
    const group = await manager.locator(".net-group th").textContent();
    step({
      name: "M1 the Zone Manager lists vbias above GND and the rule areas under No priority; filters by name, net, and layer; a row selects its zone",
      ...checked({
        rows: all.length === 6 && order(all, bias.kiid, plane.kiid) === "0,1" && all.slice(2).every((r) => r.kind === "rule"),
        group: group === "No priority",
        gnd: gnd.length === 1 && gnd[0].kiid === plane.kiid,
        byName: byName.length === 0 || byName.every((r) => r.kiid !== plane.kiid),
        layer: !onB.some((r) => r.kiid === bias.kiid) && onB.some((r) => r.kiid === plane.kiid),
        selected: selected.join() === bias.kiid,
      }),
      all,
      gnd,
      byName,
      selected,
    });
  }

  // M2
  let zone;
  {
    await ev(bob, () => window.sharedcopper.collab.zoneManager.show());
    for (const p of both) await zoomTo(p, bp(35, 72), 70);
    await esc(alice);
    await alice.page.keyboard.press("z");
    await alice.page.selectOption('#zone-form select[name="net"]', "+12V");
    const priority = await alice.page.locator('#zone-form input[name="priority"]').inputValue();
    await ev(alice, () => {
      // (B.Cu on first: the last layer can't be turned off)
      const chip = (l) => document.querySelector(`#zone-layers [data-layer="${l}"]`);
      if (chip(2).getAttribute("aria-checked") !== "true") chip(2).click();
      for (const b of document.querySelectorAll("#zone-layers [data-layer]")) if (b.dataset.layer !== "2" && b.getAttribute("aria-checked") === "true") b.click();
    });
    const groups = await edit(alice, both, () => clickOutline(alice, [bp(10, 60), bp(30, 60), bp(30, 80), bp(10, 80)]));
    await esc(alice);
    zone = (await zonesOf(bob)).find((z) => !start.some((s) => s.kiid === z.kiid));
    const taken = start.map((z) => z.priority);
    await bob.page.waitForFunction((k) => document.querySelector(`#zone-manager .zone-row[data-kiid="${k}"]`), zone?.kiid, { timeout: 30000 }).catch(() => {});
    const rows = await rowsOf(bob);
    step({
      name: "M2 a zone drawn with Priority blank gets the lowest priority no other zone has (as pcbnew's) and is last in the list, in Bob's open Zone Manager too",
      ...checked({
        blank: priority === "",
        one: groups === 1,
        zone: zone?.net === "+12V" && zone.layers.join() === "2" && zone.filled,
        priority: zone?.priority === 0 && !start.some((z) => z.kind === "copper" && z.priority === 0),
        last: rows.filter((r) => r.kind === "copper").at(-1)?.kiid === zone?.kiid,
      }),
      zone,
      taken,
      rows,
    });
  }

  // M3
  {
    await manager.locator(`.zone-row[data-kiid="${zone.kiid}"]`).click();
    const ids = [zone.kiid, bias.kiid, plane.kiid];
    const up = await edit(alice, both, () => manager.locator('[data-action="up"]').click());
    const afterUp = await zonesOf(bob);
    await alice.page.waitForFunction(() => !document.querySelector('#zone-manager [data-action="top"]').disabled, null, { timeout: 30000 });
    const focus = await ev(alice, () => document.activeElement?.dataset.action ?? "");
    const top = await edit(alice, both, () => manager.locator('[data-action="top"]').click());
    const afterTop = await zonesOf(bob);
    await bob.page.waitForFunction((k) => document.querySelector('#zone-manager .zone-row[data-kind="copper"]')?.dataset.kiid === k, zone.kiid, { timeout: 30000 }).catch(() => {});
    const bobRows = await rowsOf(bob);
    const disabled = await manager.locator('[data-action="up"]').isDisabled();
    await undo(alice, both);
    await undo(alice, both);
    const back = await zonesOf(bob);
    step({
      name: "M3 Move up and Move to top: one op group each, Bob's list follows, the button keeps the focus; two undos put it back",
      ...checked({
        groups: up === 1 && top === 1,
        up: order(afterUp, ...ids) === "1,0,2",
        focus: focus === "up",
        top: order(afterTop, ...ids) === "0,1,2",
        bobList: order(bobRows, ...ids) === "0,1,2",
        disabled,
        back: order(back, ...ids) === "1,2,0",
        filled: afterTop.filter((z) => z.kind === "copper").every((z) => z.filled),
      }),
      focus,
      afterUp,
      afterTop,
    });
  }

  // M4
  {
    const s0 = await seqOf(alice);
    await manager.locator('[data-action="auto"]').click();
    await alice.page.waitForFunction(() => document.querySelector('#zone-manager [role="status"]').textContent, null, { timeout: 30000 });
    const first = await managerNote(alice);
    await settled(both);
    const changed = await editsSince(alice, s0);
    await manager.locator('[data-action="auto"]').click();
    await settled(both);
    const second = await managerNote(alice);
    // (KiCad's Auto-assign swaps zones that nothing ranks on every run, docs/upstream/README.md: what the second
    // run says matches what it did)
    const again = (await editsSince(alice, s0)) - changed;
    const none = again === 0 ? /^No priority/.test(second) : again === 1 && /assigned\.$/.test(second);
    const same = JSON.stringify(await zonesOf(alice)) === JSON.stringify(await zonesOf(bob));
    step({
      name: "M4 Auto-assign says what it did, one op group (or none and says so) each time; both have the same priorities",
      ...checked({ first: changed ? changed === 1 && /assigned\.$/.test(first) : /^No priority/.test(first), none, same }),
      first,
      second,
    });
  }

  // M5
  {
    const biasName = "Bias";
    await edit(alice, both, () => ev(alice, ([k, name]) => window.sharedcopper.collab.session.edit(() => window.sharedcopper.client.request("sharedcopper.zone.v1.SetSettings", { kiid: k, settings: { name }, refill: false })), [bias.kiid, biasName]));
    await esc(alice);
    await selectZone(alice, zone.kiid);
    await alice.page.keyboard.press("e");
    const dialog = alice.page.locator("#zone-props");
    await dialog.waitFor({ state: "visible" });
    const title = await dialog.locator("h3").textContent();
    await dialog.locator("#zone-props-name").fill(biasName);
    await dialog.getByRole("radio", { name: "Fillet", exact: true }).click();
    await dialog.getByLabel("Fillet radius").fill("2");
    await dialog.getByRole("radio", { name: "Hatched", exact: true }).first().click();
    await dialog.getByLabel("Hatch width").fill("0.6");
    await dialog.getByLabel("Hatch gap").fill("0.05");
    await dialog.locator('[data-action="add-offset"]').click();
    await chooseMenu(alice, "B.Cu");
    await dialog.getByLabel("B.Cu X offset").fill("0.3");
    await dialog.getByRole("button", { name: "OK", exact: true }).click();
    await alice.page.waitForFunction(() => document.querySelector("#zone-props .dlg-error")?.textContent, null, { timeout: 30000 }).catch(() => {});
    const refused = await dialog.locator(".dlg-error").textContent();
    const stillOpen = await dialog.isVisible();
    await alice.page.screenshot({ path: join(out, "zone-properties.png") });
    await dialog.getByLabel("Hatch gap").fill("0.8");
    const groups = await edit(alice, both, () => dialog.getByRole("button", { name: "OK", exact: true }).click());
    await dialog.waitFor({ state: "hidden" });
    const info = await infoOf(bob, zone.kiid);
    const s = info.settings;
    step({
      name: "M5 E opens Copper Zone Properties: a name in use is made unique, the fillet and the hatched fill with its offset reach Bob, filled; a hatch gap below the minimum width keeps the dialog open",
      ...checked({
        title: title === "Copper Zone Properties",
        refused: /hatch width and gap/i.test(refused ?? "") && stillOpen,
        one: groups === 1,
        name: s.name !== biasName && s.name.startsWith(biasName),
        fillet: s.cornerSmoothing === "fillet" && s.cornerRadius === 2e6,
        hatch: s.fillMode === "hatch" && s.hatchThickness === 0.6e6 && s.hatchGap === 0.8e6,
        offset: JSON.stringify(s.hatchOffsets) === '[{"layer":2,"x":300000,"y":0}]',
        filled: info.filled,
      }),
      title,
      refused,
      settings: s,
    });
  }

  // M6
  {
    await esc(alice);
    await selectZone(alice, zone.kiid);
    const menu = await contextChoose(alice, bp(10, 72), "zone-duplicate", "zones-menu");
    const dialog = alice.page.locator("#zone-props");
    await dialog.waitFor({ state: "visible" });
    const title = await dialog.locator("h3").textContent();
    // (by layer id: a chip's check mark is part of its name)
    const layers = dialog.getByRole("group", { name: "Layers", exact: true });
    await layers.locator('[data-value="0"]').click();
    await layers.locator('[data-value="2"]').click();
    await dialog.locator("#zone-props-name").fill("Copy");
    const groups = await edit(alice, both, () => dialog.getByRole("button", { name: "OK", exact: true }).click());
    const copy = await named(bob, "Copy");
    const info = copy ? await infoOf(bob, copy.kiid) : null;
    const original = await infoOf(bob, zone.kiid);
    step({
      name: "M6 Zones > Duplicate Zone onto Layer… makes a copy on F.Cu for Bob",
      ...checked({
        menu: ["Fill Selected Zone", "Duplicate Zone onto Layer…", "Add a Zone Cutout", "Add a Similar Zone", "Zone Manager"].every((l) => menu.sub.some((s) => s.startsWith(l))),
        title: title === "Duplicate Zone onto Layer",
        one: groups === 1,
        copy: copy?.layers.join() === "0" && copy.net === "+12V",
        outline: JSON.stringify(info?.outline) === JSON.stringify(original.outline),
      }),
      menu,
      copy,
    });
    await undo(alice, both);
  }

  // M7
  {
    await esc(alice);
    for (const p of both) await zoomTo(p, bp(20, 70), 30);
    await selectZone(alice, zone.kiid);
    await alice.page.keyboard.press("Shift+C");
    await edit(alice, both, () => clickOutline(alice, [bp(16, 66), bp(24, 66), bp(24, 74), bp(16, 74)]));
    await esc(alice);
    const cut = await infoOf(bob, zone.kiid);
    await selectZone(alice, zone.kiid);

    // Drag the hole's corner at (24, 74)
    const from = await at(alice, bp(24, 74));
    const to = await at(alice, bp(26, 76));
    await alice.page.mouse.move(from.x - 3, from.y, { steps: 2 });
    await alice.page.mouse.move(from.x, from.y, { steps: 2 });
    await ev(alice, () => window.sharedcopper.collab.pointEditor.idle());
    const s0 = await seqOf(alice);
    await alice.page.mouse.down();
    await alice.page.mouse.move(to.x, to.y, { steps: 8 });
    await ev(alice, () => window.sharedcopper.collab.pointEditor.idle());
    await alice.page.waitForTimeout(300);
    const seen = await ev(bob, () => [...window.sharedcopper.collab.session.peers.values()].map((p) => p.presence.polygon?.points?.length ?? 0).find(Boolean) ?? 0);
    await alice.page.screenshot({ path: join(out, "hole-corner.png") });
    await alice.page.mouse.up();
    await nextSeq(alice, s0);
    await settled(both);
    const dragged = await infoOf(bob, zone.kiid);

    // Insert: a corner on the hole's left edge at (16, 70)
    const edge = await at(alice, bp(16, 70));
    await alice.page.mouse.move(edge.x, edge.y, { steps: 3 });
    await ev(alice, () => window.sharedcopper.collab.pointEditor.idle());
    await edit(alice, both, () => alice.page.keyboard.press("Insert"));
    const added = await infoOf(bob, zone.kiid);

    // The right-click menu on corners: chamfer (16, 66), then remove down to nothing
    const menu = await contextChoose(alice, bp(16, 66), "corner:chamfer").catch((e) => ({ error: String(e), labels: [] }));
    await settled(both);
    await alice.page.waitForTimeout(300);
    await settled(both);
    const chamfered = await infoOf(bob, zone.kiid);
    await undo(alice, both);
    const counts = [];
    for (const w of [bp(16, 70), bp(24, 66), bp(16, 66)]) {
      await edit(alice, both, () => contextChoose(alice, w, "corner:remove"));
      counts.push((await infoOf(bob, zone.kiid)).holes.map((h) => h.length).join());
    }
    const end = await infoOf(bob, zone.kiid);
    step({
      name: "M7 a hole's corner is dragged (Bob sees it move), one is added with Insert, and the right-click menu chamfers and removes; with its third corner gone so is the hole",
      ...checked({
        hole: cut.holes.length === 1 && cut.holes[0].length === 4 && cut.filled,
        seen: seen > 3,
        dragged: dragged.holes[0].some((q) => near(q, bp(26, 76), 0.6e6)) && dragged.filled && dragged.outline.length === cut.outline.length,
        added: added.holes[0].length === 5,
        menu: ["Create Corner", "Remove Corner", "Chamfer Corner"].filter((l) => menu.labels.some((m) => m.startsWith(l))).join() .includes("Remove Corner,Chamfer Corner"),
        chamfered: chamfered.holes[0].length === 6,
        removed: counts.join("/") === "4/3/",
        gone: end.holes.length === 0 && end.filled,
      }),
      seen,
      hole: cut.holes,
      dragged: dragged.holes,
      menu,
      counts,
    });
  }

  // M8
  let merged;
  {
    await esc(alice);
    for (const p of both) await zoomTo(p, bp(35, 72), 70);
    await selectZone(alice, zone.kiid);
    await contextChoose(alice, bp(10, 72), "zone-similar", "zones-menu");
    await alice.page.waitForFunction(() => document.getElementById("tool-zone").getAttribute("aria-pressed") === "true", null, { timeout: 30000 });
    await edit(alice, both, () => clickOutline(alice, [bp(25, 70), bp(45, 70), bp(45, 85), bp(25, 85)]));
    await esc(alice);
    const list = await zonesOf(bob);
    const before = await infoOf(bob, zone.kiid);
    const other = list.find((z) => z.net === "+12V" && z.kiid !== zone.kiid);
    const otherInfo = other ? await infoOf(bob, other.kiid) : null;
    await ev(alice, (k) => window.sharedcopper.collab.tool.select(k), [zone.kiid, other.kiid]);
    await alice.page.waitForFunction(() => window.sharedcopper.collab.tool.selectedItems.length === 2, null, { timeout: 30000 });
    const groups = await edit(alice, both, () => contextChoose(alice, bp(10, 72), "zone-merge", "zones-menu"));
    const after = (await zonesOf(bob)).filter((z) => z.net === "+12V");
    merged = after[0];
    const info = merged ? await infoOf(bob, merged.kiid) : null;
    step({
      name: "M8 Add a Similar Zone copies the settings; Merge Zones makes one of the two for Bob, refilled, in one op group",
      ...checked({
        similar: otherInfo?.settings.fillMode === "hatch" && otherInfo.settings.cornerSmoothing === "fillet" && otherInfo.settings.name !== before.settings.name,
        one: groups === 1,
        merged: after.length === 1 && info.outline.length === 8 && info.filled,
      }),
      similar: otherInfo?.settings,
      after,
      corners: info?.outline.length,
    });
  }

  // M9
  {
    await esc(alice);
    await selectZone(alice, merged.kiid);
    const before = await zonesOf(bob);
    const menu = await contextChoose(alice, bp(10, 72), "zone-priority:bottom", "zone-priority-menu");
    await alice.page.waitForFunction(() => /priority/i.test(document.getElementById("status").textContent), null, { timeout: 30000 }).catch(() => {});
    await settled(both);
    const after = await zonesOf(bob);
    const p = (list, k) => list.find((z) => z.kiid === k).priority;
    step({
      name: "M9 Zone Priority > Move to Bottom puts it below the GND zone it overlaps",
      ...checked({
        menu: menu.sub.join() === "Move to Top,Raise,Lower,Move to Bottom",
        below: p(after, merged.kiid) < p(after, plane.kiid) || (p(after, merged.kiid) === p(before, merged.kiid) && p(before, merged.kiid) < p(before, plane.kiid)),
        filled: after.find((z) => z.kiid === merged.kiid).filled,
      }),
      menu,
      before,
      after,
    });
  }

  // M11 (placement rule areas, before M10 deletes the merged zone)
  {
    await esc(alice);
    const rule = start.find((z) => z.name === "auto-placement-area-/CH1/");
    await selectZone(alice, rule.kiid);
    await alice.page.keyboard.press("e");
    const props = alice.page.locator("#zone-props");
    await props.waitFor({ state: "visible" });
    const title = await props.locator("h3").textContent();
    const source = await props.locator('[data-chooser="Placement"]').textContent();
    await props.getByRole("radio", { name: "Group", exact: true }).click();
    const noGroups = await props.getByText("No footprints belong to a named group.").isVisible();
    await props.getByRole("radio", { name: "Sheet", exact: true }).click();
    await props.locator('[data-chooser="Placement"]').click();
    await chooseMenu(alice, "/CH2/");
    await alice.page.screenshot({ path: join(out, "rule-area-properties.png") });
    const one = await edit(alice, both, () => props.getByRole("button", { name: "OK", exact: true }).click());
    const placed = (await infoOf(bob, rule.kiid)).settings.placement;

    // Generate: /CH1/ has none now; /CH2/ has two, replaced by one
    await ev(alice, () => window.sharedcopper.collab.placementAreas.open());
    const dialog = alice.page.locator("#placement-areas");
    await dialog.waitFor({ state: "visible" });
    const offered = await dialog.locator("[data-source]").evaluateAll((els) => els.map((e) => [e.dataset.source, e.textContent]));
    await dialog.getByRole("button", { name: "Generate", exact: true }).click();
    const nothing = await dialog.locator(".dlg-error").textContent();
    await dialog.locator('[data-source="/CH2/"]').click();
    await dialog.getByRole("button", { name: "Generate", exact: true }).click();
    const there = await dialog.locator(".dlg-error").textContent();
    await dialog.locator('[data-source="/CH1/"]').click();
    await dialog.getByRole("switch", { name: /^Replace existing/ }).click();
    await alice.page.screenshot({ path: join(out, "placement-areas.png") });
    const made = await edit(alice, both, () => dialog.getByRole("button", { name: "Generate", exact: true }).click());
    await dialog.waitFor({ state: "hidden" });
    const areas = (await zonesOf(bob)).filter((z) => z.placement);
    const selected = await ev(alice, () => window.sharedcopper.collab.tool.selectedItems.length);
    step({
      name: "M11 Rule Area Properties puts another sheet's footprints in an area; Generate Placement Rule Areas makes and replaces areas in one op group",
      ...checked({
        title: title === "Rule Area Properties",
        source: source === "/CH1/" && noGroups,
        one: one === 1,
        placed: placed.enabled && placed.sourceType === "sheet" && placed.source === "/CH2/",
        offered: ["/CH1/", "/CH2/", "/CH3/", "/CH4/"].every((s) => offered.some(([o]) => o === s)) && /area exists/.test(offered.find(([o]) => o === "/CH2/")?.[1] ?? ""),
        refusals: /^Select at least one/.test(nothing ?? "") && /already has an area/.test(there ?? ""),
        made: made === 1 && selected === 2,
        areas: areas.map((z) => z.placement.source).sort().join() === "/CH1/,/CH2/,/CH3/,/CH4/",
      }),
      source,
      placed,
      offered,
      there,
      areas,
    });
    await undo(alice, both);
    await undo(alice, both);
  }

  // M12 (copper thieving)
  {
    await esc(alice);
    for (const p of both) await zoomTo(p, bp(98, 90), 40);
    await alice.page.keyboard.press("z");
    await alice.page.locator('#zone-kind [data-kind="thieving"]').click();
    const netHidden = await ev(alice, () => document.querySelector('#zone-form select[name="net"]').closest("label").hidden);
    await ev(alice, () => document.querySelector('#zone-layers [data-layer="0"]').getAttribute("aria-checked") === "true" || document.querySelector('#zone-layers [data-layer="0"]').click());
    const layers = await ev(alice, () => [...document.querySelectorAll('#zone-layers [aria-checked="true"]')].map((b) => b.dataset.layer).join());
    const known = (await zonesOf(bob)).map((z) => z.kiid);
    await edit(alice, both, () => clickOutline(alice, [bp(89, 80), bp(107, 80), bp(107, 100), bp(89, 100)]));
    await alice.page.locator('#zone-kind [data-kind="copper"]').click();
    await esc(alice);
    const t = (await zonesOf(bob)).find((z) => !known.includes(z.kiid));
    await selectZone(alice, t.kiid);
    await alice.page.keyboard.press("e");
    const props = alice.page.locator("#zone-props");
    await props.waitFor({ state: "visible" });
    const title = await props.locator("h3").textContent();
    await props.getByRole("radio", { name: "Squares", exact: true }).click();
    const lineOff = await props.getByLabel("Line width").isDisabled();
    await props.getByLabel("Element size").fill("1");
    await props.getByLabel("Gap", { exact: true }).fill("0.6");
    await props.getByRole("switch", { name: "Stagger rows" }).click();
    await alice.page.screenshot({ path: join(out, "thieving-properties.png") });
    const one = await edit(alice, both, () => props.getByRole("button", { name: "OK", exact: true }).click());
    const info = await infoOf(bob, t.kiid);
    const s = info.settings;
    await bob.page.waitForTimeout(400);
    await bob.page.screenshot({ path: join(out, "thieving.png") });
    step({
      name: "M12 a Thieving zone: one layer, no net; its pattern set in Copper Thieving Zone Properties, filled for Bob",
      ...checked({
        card: netHidden && layers === "0",
        zone: t.kind === "thieving" && t.net === "" && t.layers.join() === "0" && t.filled,
        title: title === "Copper Thieving Zone Properties",
        lineOff,
        one: one === 1,
        pattern: s.thieving.pattern === "squares" && s.thieving.elementSize === 1e6 && s.thieving.gap === 0.6e6 && s.thieving.stagger === true && s.fillMode === "thieving",
        filled: info.filled,
      }),
      zone: t,
      settings: s,
    });
    await undo(alice, both);
    await undo(alice, both);
  }

  // M10
  {
    await ev(alice, () => window.sharedcopper.collab.zoneManager.show());
    await manager.locator(`.zone-row[data-kiid="${merged.kiid}"]`).click();
    const s0 = await seqOf(alice);
    await manager.locator('[data-action="delete"]').click();
    const question = await manager.locator(".zone-manager-confirm span").textContent();
    await manager.getByRole("button", { name: "Cancel", exact: true }).click();
    const kept = (await seqOf(alice)) === s0 && (await zonesOf(alice)).some((z) => z.kiid === merged.kiid);
    await manager.locator('[data-action="delete"]').click();
    const groups = await edit(alice, both, () => manager.locator('[data-action="confirm-delete"]').click());
    const left = await zonesOf(bob);
    const texts = await Promise.all(both.map((p) => ev(p, () => window.sharedcopper.collab.boardText())));
    step({
      name: "M10 Delete in the Zone Manager asks first; Delete there removes it for Bob, the zones under it refilled; both have the same board",
      ...checked({
        question: /^Delete .+\?$/.test(question ?? ""),
        kept,
        one: groups === 1,
        gone: !left.some((z) => z.kiid === merged.kiid) && left.length === start.length,
        filled: left.filter((z) => z.kind === "copper").every((z) => z.filled),
        same: texts[0] === texts[1],
      }),
      question,
    });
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
