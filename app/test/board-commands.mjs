// SPDX-License-Identifier: AGPL-3.0-or-later
// The board's commands on what is selected, end to end (board-commands.ts and its dialogs; the core's
// core-harness/src/board_commands.cpp): the right-click menu's Select, Routing, Modify Shapes, and Create from Selection
// submenus, Mirror, and Swap, and their keys, with the document server (data dir) and two headless Chromium pages
// (Alice, Bob) on a small board made for it (core-harness/test/board-commands-board.mjs). Every step is one op group that
// Bob gets, and Alice's undo takes back.
//   B1 a track's menu: Routing > Break Track: two halves; Routing > Move to Layer > B.Cu
//   B2 U selects a track's connection; O the parts a part is still to be connected to; Select > Items on the Same Sheet
//   B3 Backspace on a track: it goes, and the next one is selected; Shift+Delete: the whole connection goes
//   B4 two lines: Modify Shapes > Fillet Lines…: a length that is none stays in the dialog, 2 mm is one group
//   B5 two rectangles: Merge Polygons; Mirror Horizontally; two tracks: Fillet Tracks…
//   B6 a rectangle: Create from Selection > Zone…: one dialog, with the outline's choices: a filled zone in one group
//   B7 an open shape: Create from Selection > Polygon…: the dialog says why not; Around the items makes one
//   B8 Outsets…, Lines…, and Tracks…, with their layers
//   B9 Alt+S: two parts change places
//   B10 on a phone's width the dialogs fit
//   B11 Trim Shape, and Extend Line or Arc: tools that stay on
//   B12 the lasso: clockwise and counterclockwise
//   B13 lines at 45°, 90°, or any angle: one setting for lines and zones
//   B14 Add Barcode, and Barcode Properties (E)
//   B15 Edit Corners, Copy as Text, and Increase and Decrease Number
//   B16 Draw > Origins: the drill/place origin and the grid origin, set with a click and reset; the grid follows
//   B17 ~: the net highlighted last again, and the one before it
//
//   node board-commands.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --out <dir>
//                           [--renderer cairo|webgpu] [--only B4]
import { spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { editsSince } from "./edits-since.mjs";
import { board, id } from "../../core-harness/test/board-commands-board.mjs";
import { TEST_ORG, signedIn, withTestAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const renderer = opt("renderer", "cairo");
const only = opt("only", "");
const port = Number(opt("port", "8799"));

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const server = spawn(
  process.execPath,
  withTestAccount([opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")]),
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
const step = (name, checks, more = {}) => {
  const failedChecks = Object.keys(checks).filter((k) => checks[k] !== true);
  const ok = !failedChecks.length;
  result.steps.push({ name, ok, failedChecks, ...more });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${failedChecks.join(", ")} ${JSON.stringify(more).slice(0, 1500)}`}`);
};
const logs = [];
const live = new Set();

async function open(name, path, viewport = { width: 1400, height: 900 }) {
  const ctx = await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1 }, name));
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
    await new Promise((r) => setTimeout(r, 100));
  }
}
const info = (p, kiid) => ev(p, (k) => window.sharedcopper.collab.info(k), typeof kiid === "number" ? id(kiid) : kiid);
/** Every item of the board, by the end of its KIID or (a new one) all of it, with its class and layer. */
const items = async (p) => {
  const text = await ev(p, () => window.sharedcopper.collab.boardText());
  return [...text.matchAll(/\n\t\((segment|arc|via|gr_line|gr_arc|gr_rect|gr_poly|zone|footprint|barcode)\b[\s\S]*?\n\t\)/g)].map(([t, kind]) => ({
    kind,
    kiid: t.match(/\(uuid "([^"]+)"\)/)?.[1],
    layer: t.match(/\(layers? "([^"]+)"/)?.[1],
    filled: t.includes("(filled_polygon"),
    net: t.match(/\(net (?:\d+ )?"([^"]*)"\)/)?.[1],
  }));
};
const count = (list, kind) => list.filter((i) => i.kind === kind).length;
const selected = (p) =>
  ev(p, async () => {
    const { tool } = window.sharedcopper.collab;
    await tool.settledSelection();
    return tool.selection;
  });
const selectedNumbers = async (p) => (await selected(p)).map((k) => Number(k.slice(-12))).sort((a, b) => a - b);
const status = (p) => p.page.locator("#status").textContent();
async function select(p, ...n) {
  await ev(p, (k) => window.sharedcopper.collab.select(k), n.map(id));
  await ev(p, () => window.sharedcopper.collab.tool.settledSelection());
}

/** The view from (x0, y0), in mm, @a across mm wide. */
async function zoomTo(p, x0, y0, across) {
  await ev(
    p,
    async ([x, y, a]) => {
      const st = document.getElementById("stage").getBoundingClientRect();
      const nmPerPx = (a * 1e6) / st.width;
      await window.sharedcopper.collab.view.setViewport(x * 1e6, y * 1e6, nmPerPx);
    },
    [x0, y0, across],
  );
  await p.page.waitForTimeout(150);
}
const at = (p, x, y) =>
  ev(
    p,
    (q) => {
      const v = window.sharedcopper.collab.view;
      const c = v.worldToCss(q[0] * 1e6, q[1] * 1e6);
      const r = v.canvas.getBoundingClientRect();
      return { x: r.left + c.x, y: r.top + c.y };
    },
    [x, y],
  );
async function pointAt(p, x, y) {
  const q = await at(p, x, y);
  await p.page.mouse.move(q.x, q.y, { steps: 3 });
  await p.page.waitForTimeout(50);
  return q;
}
const entry = (p, name) => p.page.locator(`[role="menu"] [data-id="${name}"]`);
/** Right-click at (x, y) mm, then the entries' ids one after another: submenus, and at last a command. */
async function menu(p, x, y, ...ids) {
  const q = await pointAt(p, x, y);
  await p.page.mouse.click(q.x, q.y, { button: "right" });
  await p.page.waitForSelector('[role="menu"]', { timeout: 10000 });
  for (const i of ids) await entry(p, i).first().click();
}
const labels = (p) => p.page.locator('[role="menu"]').last().locator('[role^="menuitem"]').evaluateAll((els) => els.map((e) => e.dataset.label ?? e.textContent));

let alice, bob;
/** Do @a act on Alice's page: one group, which @a look checks on Bob's; then Alice's undo gives the board back. */
async function change(name, act, look) {
  const s0 = await seqOf(alice);
  const before = await items(bob);
  const print = JSON.stringify(before);
  await act();
  await alice.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 15000 }).catch(() => {});
  await settled([alice, bob]);
  const one = (await editsSince(bob, s0)) === 1;
  const after = await items(bob);
  const checks = await look(after, before);
  await ev(alice, () => window.sharedcopper.collab.session.undo());
  await alice.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0 + 1, { timeout: 15000 }).catch(() => {});
  await settled([alice, bob]);
  const undone = JSON.stringify(await items(bob)) === print;
  step(name, { oneGroup: one, ...checks, undone }, { status: await status(alice), after: after.filter((i) => !print.includes(i.kiid)) });
}
const dialog = (p, name) => p.page.locator(`#command-${name}`);
const ok = (d) => d.locator('button[type="submit"]').click();
async function enter(d, label, text) {
  const e = d.getByLabel(label, { exact: true });
  await e.fill(text);
  await e.dispatchEvent("change");
}
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
const wanted = (name) => !only || only.split(",").includes(name);

try {
  const f = new FormData();
  f.append("pcb", new Blob([board]), "commands.kicad_pcb");
  f.append("title", "Board commands");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const doc = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(doc)}`);
  alice = await open("Alice", doc.url);
  bob = await open("Bob", doc.url);

  if (wanted("B1")) {
    await zoomTo(alice, 10, 45, 60);
    await menu(alice, 30, 60, "cmd:routing-menu");
    const routing = await labels(alice);
    await shot(alice, "routing-menu");
    await change("B1 a track's menu: Routing > Break Track: two halves", () => entry(alice, "cmd:breakTrack").click(), (now, was) => ({
      listed: ["Route Selected", "Break Track", "Move to Layer", "Unroute Segment", "Unroute Selected"].every((l) => routing.some((x) => x.startsWith(l))),
      notListed: !routing.some((x) => x.startsWith("Fillet Tracks")),
      halves: count(now, "segment") === count(was, "segment") + 1,
    }));
    await change("B1 Routing > Move to Layer > B.Cu", () => menu(alice, 30, 60, "cmd:routing-menu", "cmd:trackLayer", "cmd:trackLayer:2"), (now) => ({
      layer: now.find((i) => i.kiid === id(210))?.layer === "B.Cu",
    }));
  }

  if (wanted("B2")) {
    await zoomTo(alice, 10, 5, 60);
    await select(alice);
    await pointAt(alice, 25, 20);
    await alice.page.keyboard.press("u");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.tool.selection.length > 1, null, { timeout: 5000 }).catch(() => {});
    const connection = await selectedNumbers(alice);
    await select(alice, 100);
    await alice.page.keyboard.press("o");
    await alice.page.waitForFunction((k) => window.sharedcopper.collab.tool.selection.join() !== k, id(100), { timeout: 5000 }).catch(() => {});
    const unconnected = await selectedNumbers(alice);
    await select(alice, 100);
    await menu(alice, 20, 20.8, "cmd:select-menu", "cmd:selectSameSheet");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.tool.selection.length > 1, null, { timeout: 5000 }).catch(() => {});
    const sheet = await selectedNumbers(alice);
    step("B2 U, O, and Select > Items on the Same Schematic Sheet", {
      connection: [200, 201].every((n) => connection.includes(n)) && !connection.includes(210),
      unconnected: unconnected.some((n) => n === 110 || n === 120),
      sheet: sheet.includes(100) && sheet.includes(110) && !sheet.includes(120),
    }, { connection, unconnected, sheet });
  }

  if (wanted("B3")) {
    await zoomTo(alice, 10, 5, 60);
    await select(alice, 200);
    let next = [];
    await change("B3 Backspace on a track: it goes, and the next one is selected", async () => {
      await alice.page.keyboard.press("Backspace");
      await alice.page.waitForFunction((k) => !window.sharedcopper.collab.tool.selection.includes(k), id(200), { timeout: 5000 }).catch(() => {});
      await alice.page.waitForTimeout(200);
      next = await selectedNumbers(alice);
    }, (now, was) => ({ one: count(now, "segment") === count(was, "segment") - 1 && !now.some((i) => i.kiid === id(200)), next: next.includes(201) }));
    await select(alice, 200);
    await change("B3 Shift+Delete: the whole connection goes", () => alice.page.keyboard.press("Shift+Delete"), (now) => ({
      gone: ![200, 201].some((n) => now.some((i) => i.kiid === id(n))),
      kept: now.some((i) => i.kiid === id(210)) && count(now, "footprint") === 3,
    }));
  }

  if (wanted("B4")) {
    await zoomTo(alice, 90, 10, 60);
    await select(alice, 300, 301);
    let refused = "";
    await change("B4 Modify Shapes > Fillet Lines…: one arc between two shorter lines", async () => {
      await menu(alice, 105, 20, "cmd:shape-menu");
      await shot(alice, "shapes-menu");
      await entry(alice, "cmd:filletLines").click();
      const d = dialog(alice, "filletLines");
      await d.waitFor();
      await enter(d, "Radius", "0");
      await ok(d);
      refused = await d.locator(".dlg-error").textContent();
      await enter(d, "Radius", "2");
      await shot(alice, "fillet-lines");
      await ok(d);
      await d.waitFor({ state: "hidden" });
    }, async (now, was) => ({
      refused: /greater than 0/.test(refused),
      arc: count(now, "gr_arc") === count(was, "gr_arc") + 1,
      shorter: Math.abs((await info(bob, 300)).bbox[2] - 8.2e6) < 1e5,
    }));
  }

  if (wanted("B5")) {
    await zoomTo(alice, 120, 10, 60);
    await select(alice, 400, 401);
    await change("B5 Modify Shapes > Merge Polygons", () => menu(alice, 130, 24, "cmd:shape-menu", "cmd:mergePolygons"), (now, was) => ({
      polygon: count(now, "gr_poly") === count(was, "gr_poly") + 1 && count(now, "gr_rect") === count(was, "gr_rect") - 2,
    }));
    await zoomTo(alice, 90, 10, 60);
    await select(alice, 300, 301);
    await change("B5 Mirror Horizontally", () => menu(alice, 105, 20, "cmd:mirror:h"), async () => ({
      left: (await info(bob, 301)).bbox[0] < 101e6,
    }));
    await zoomTo(alice, 10, 5, 60);
    await select(alice, 200, 201);
    await change("B5 Routing > Fillet Tracks…", async () => {
      await menu(alice, 25, 20, "cmd:routing-menu", "cmd:filletTracks");
      const d = dialog(alice, "filletTracks");
      await d.waitFor();
      await enter(d, "Radius", "1.5");
      await ok(d);
      await d.waitFor({ state: "hidden" });
    }, (now, was) => ({ arc: count(now, "arc") === count(was, "arc") + 1 }));
  }

  if (wanted("B6")) {
    await zoomTo(alice, 120, 40, 60);
    await select(alice, 410);
    let title = "";
    const make = async (command) => {
      await menu(alice, 130, 55, "cmd:create-menu", `cmd:${command}`);
      const d = alice.page.locator("dialog[open]");
      await d.waitFor();
      title = await d.locator("h3").textContent();
      return d;
    };
    await change("B6 Create from Selection > Zone…: one dialog, one filled zone in the rectangle's place", async () => {
      const d = await make("convertToZone");
      await d.getByRole("button", { name: /^Net:/ }).click();
      await alice.page.locator('[role="menu"] [data-label="/A"]').click();
      await shot(alice, "create-zone");
      await ok(d);
      await d.waitFor({ state: "hidden" });
    }, (now) => ({
      title: title === "Create Zone",
      zone: count(now, "zone") === 1 && now.find((i) => i.kind === "zone").net === "/A",
      original: !now.some((i) => i.kiid === id(410)),
    }));
    await select(alice, 410);
    await change("B6 Create from Selection > Rule Area…, the original kept", async () => {
      const d = await make("convertToRuleArea");
      await d.getByRole("switch", { name: "Delete the original" }).click();
      await ok(d);
      await d.waitFor({ state: "hidden" });
    }, (now) => ({ title: title === "Create Rule Area", area: count(now, "zone") === 1, original: now.some((i) => i.kiid === id(410)) }));
  }

  if (wanted("B7")) {
    await zoomTo(alice, 90, 10, 60);
    await select(alice, 300, 301);
    let why = "";
    await change("B7 Create from Selection > Polygon…: an open shape's dialog says why not; Around the items makes one", async () => {
      await menu(alice, 105, 20, "cmd:create-menu", "cmd:convertToPoly");
      const d = dialog(alice, "convertToPoly");
      await d.waitFor();
      await d.getByRole("radio", { name: "Along the lines", exact: true }).click();
      await ok(d);
      await alice.page.waitForFunction(() => document.querySelector("#command-convertToPoly .dlg-error")?.textContent, null, { timeout: 10000 });
      why = await d.locator(".dlg-error").textContent();
      await d.getByRole("radio", { name: "Around the items" }).click();
      await enter(d, "Gap", "0.5");
      await alice.page.waitForTimeout(250);
      await shot(alice, "create-polygon");
      await ok(d);
      await d.waitFor({ state: "hidden" });
    }, (now, was) => ({
      why: /closed shape/.test(why),
      polygon: count(now, "gr_poly") === count(was, "gr_poly") + 1,
      layer: now.find((i) => i.kind === "gr_poly" && i.kiid !== id(430))?.layer === "F.SilkS",
    }));
  }

  if (wanted("B8")) {
    await zoomTo(alice, 120, 40, 60);
    const from = async (command, fill) => {
      await select(alice, 410);
      await menu(alice, 130, 55, "cmd:create-menu", `cmd:${command}`);
      const d = dialog(alice, command);
      await d.waitFor();
      await fill?.(d);
      await shot(alice, command);
      await ok(d);
      await d.waitFor({ state: "hidden" });
    };
    await change("B8 Create from Selection > Outsets…: on the same layer, the original kept", () => from("outsetItems", (d) => enter(d, "Distance", "2")), (now, was) => {
      const made = now.filter((i) => !was.some((w) => w.kiid === i.kiid));
      return { made: made.length >= 1 && made.every((i) => i.layer === "F.SilkS"), original: now.some((i) => i.kiid === id(410)) };
    });
    await change("B8 Create from Selection > Lines…: four lines in the rectangle's place", () => from("convertToLines"), (now, was) => ({
      lines: count(now, "gr_line") === count(was, "gr_line") + 4,
      original: !now.some((i) => i.kiid === id(410)),
    }));
    await change("B8 Create from Selection > Tracks…: four on the layer chosen", () => from("convertToTracks", async (d) => {
      await d.locator('[data-control="layer"]').click();
      await d.locator('[role="menu"] [data-label="B.Cu"]').click();
    }), (now, was) => {
      const made = now.filter((i) => i.kind === "segment" && !was.some((w) => w.kiid === i.kiid));
      return { tracks: made.length === 4 && made.every((i) => i.layer === "B.Cu") };
    });
  }

  if (wanted("B9")) {
    await zoomTo(alice, 10, 5, 60);
    await select(alice, 100, 110);
    const x = async (n) => (await info(bob, n)).x;
    const was = [await x(100), await x(110)];
    await change("B9 Alt+S: two parts change places", () => alice.page.keyboard.press("Alt+s"), async () => ({ swapped: (await x(100)) === was[1] && (await x(110)) === was[0] }));
  }

  if (wanted("B11")) {
    const hint = () => alice.page.locator(".board-draw-hint .draw-hint-text").textContent();
    const toolOf = () => ev(alice, () => window.sharedcopper.collab.drawing.idle().then((s) => s.tool));
    const click = async (x, y) => {
      const q = await pointAt(alice, x, y);
      await alice.page.mouse.click(q.x, q.y);
      await toolOf();
    };
    await zoomTo(alice, 120, 10, 60);
    await select(alice, 400);
    await change("B11 Modify Shapes > Trim Shape: the part pointed at goes, and the tool stays on", async () => {
      await menu(alice, 130, 27, "cmd:shape-menu", "cmd:trim");
      await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "trim", null, { timeout: 5000 });
      await pointAt(alice, 140, 28);
      await toolOf();
      await shot(alice, "trim");
      await click(140, 28);
    }, async (now, was) => ({
      opened: count(now, "gr_rect") === count(was, "gr_rect") - 1 && count(now, "gr_line") > count(was, "gr_line"),
      stays: (await toolOf()) === "trim",
      hint: (await hint()).startsWith("Trim Shape: "),
      nothingSelected: (await ev(alice, () => window.sharedcopper.collab.tool.selection.length)) === 0,
      footer: (await alice.page.locator("#tool-hints").textContent()).includes("Esc done"),
    }));
    await click(150, 55);
    const locked = await status(alice);
    await zoomTo(alice, 90, 40, 60);
    await alice.page.locator("#tool-draw").click();
    await alice.page.locator('[role="menu"] [data-id="extend"]').click();
    await change("B11 Draw > Extend Line or Arc: a line reaches the next shape", async () => {
      await pointAt(alice, 109, 60);
      await toolOf();
      await shot(alice, "extend");
      await click(109, 60);
    }, async () => {
      const { bbox } = await info(bob, 320);
      return { reaches: Math.abs((bbox[0] + bbox[2]) / 1e6 - 110.6) < 0.01, locked: locked.includes("locked") };
    });
    await alice.page.keyboard.press("Escape");
    step("B11 Esc ends the tool", { ended: (await toolOf()) === "" });
    await alice.page.locator("#tool-select").click();
  }

  if (wanted("B12")) {
    await zoomTo(alice, 110, 10, 80);
    await select(alice);
    /** The mouse along @a path (mm), its button down; then what is selected, once @a last is (or in 5 s). */
    const around = async (picture, last, ...path) => {
      const [first, ...rest] = await Promise.all(path.map(([x, y]) => at(alice, x, y)));
      await alice.page.mouse.move(first.x, first.y);
      await alice.page.mouse.down();
      for (const q of rest) await alice.page.mouse.move(q.x, q.y, { steps: 8 });
      await alice.page.waitForTimeout(200);
      if (picture) await shot(alice, picture);
      await alice.page.mouse.up();
      await alice.page.waitForFunction((k) => !window.sharedcopper.collab.tool.box && window.sharedcopper.collab.tool.selection.includes(k), id(last), { timeout: 5000 }).catch(() => {});
      await ev(alice, () => window.sharedcopper.collab.tool.settledSelection());
      return selectedNumbers(alice);
    };
    const pressed = (id) => alice.page.locator(`#${id}`).getAttribute("aria-pressed");
    const hint = alice.page.locator(".step-hint:not([hidden])");
    await alice.page.locator("#tool-lasso").click();
    const says = await hint.textContent();
    const on = [await pressed("tool-lasso"), await pressed("tool-select")].join();
    // Clockwise around 400 (130..140, 20..30), with a corner of 401
    const inside = await around("lasso", 400, [128, 18], [142, 18], [142, 32], [128, 32], [128, 20]);
    // The other way around what is between them: both have a corner in it. (Nothing selected first: a drag that starts
    // within the grip margin of a selected item moves that item, as in KiCad)
    await select(alice);
    const touched = await around("", 401, [141, 22], [134, 22], [134, 31], [141, 31], [141, 24]);
    await alice.page.keyboard.press("x");
    await alice.page.locator('#tool-route[aria-pressed="true"]').waitFor();
    await alice.page.waitForTimeout(300);
    await alice.page.keyboard.press("Escape");
    await alice.page.locator('#tool-route[aria-pressed="false"]').waitFor();
    const kept = await pressed("tool-lasso");
    // Esc: the selection first, then the lasso
    await select(alice, 400);
    await alice.page.keyboard.press("Escape");
    await alice.page.waitForFunction(() => !window.sharedcopper.collab.tool.selection.length);
    const still = await pressed("tool-lasso");
    await alice.page.keyboard.press("Escape");
    step("B12 the lasso: clockwise takes what is inside, counterclockwise what it touches", {
      says: /clockwise.*counterclockwise.*Done/s.test(says.trim()),
      on: on === "true,false",
      inside: inside.includes(400) && !inside.includes(401),
      touched: touched.includes(400) && touched.includes(401),
      kept: kept === "true" && still === "true",
      done: (await pressed("tool-lasso")) === "false" && (await pressed("tool-select")) === "true" && (await hint.count()) === 0,
    }, { says, on, inside, touched, kept });
    await select(alice);
  }

  if (wanted("B13")) {
    await zoomTo(alice, 60, 80, 60);
    const angle = (name) => alice.page.locator('.board-draw-hint [role="radio"], .step-hint:not([hidden]) [role="radio"]').filter({ hasText: name });
    const chosen = () => alice.page.locator('.step-hint:not([hidden]) [aria-checked="true"]').textContent();
    const idle = () => ev(alice, () => window.sharedcopper.collab.drawing.idle());
    const click = async (x, y, n = 1) => {
      const q = await pointAt(alice, x, y);
      await alice.page.mouse.click(q.x, q.y, { clickCount: n });
      await idle();
    };
    const lines = async () => [...(await ev(bob, () => window.sharedcopper.collab.boardText())).matchAll(/\(gr_line\s+\(start (\S+) (\S+)\)\s+\(end (\S+) (\S+)\)/g)].map((m) => m.slice(1).map(Number));
    const drawn = {};
    const pick = { "45°": [], "90°": [], Any: [] };
    for (const name of Object.keys(pick)) {
      await alice.page.locator("#tool-draw").click();
      await alice.page.locator('[role="menu"] [data-id="line"]').click();
      await idle();
      await angle(name).first().click();
      const were = (await lines()).map(String);
      const before = were.length;
      await click(70, 90);
      await click(80, 93.3);
      if (name === "45°") await shot(alice, "line-angles");
      await alice.page.keyboard.press("Escape");
      await idle();
      await alice.page.keyboard.press("Escape");
      await settled([alice, bob]);
      const all = await lines();
      drawn[name] = { n: all.length - before, slope: all.filter((l) => !were.includes(String(l))).map(([a, b, c, d]) => [Math.abs(c - a), Math.abs(d - b)]) };
      while ((await lines()).length > before) {
        await ev(alice, () => window.sharedcopper.collab.session.undo());
        await settled([alice, bob]);
      }
    }
    const level = ([x, y]) => x < 1e-6 || y < 1e-6;
    // The same setting is the zone tool's; / takes the next one (and the next zone isn't a rule area for one that was selected)
    const rule = await ev(alice, async (kiid) => {
      const { client, session } = window.sharedcopper.collab;
      const { settings } = await client.request("sharedcopper.zone.v1.Defaults", { layer: 0 });
      const r = await session.edit(() => client.request("sharedcopper.zone.v1.FromItems", { items: [kiid], strategy: "centerline", gap: 0, deleteOriginals: false, settings: { ...settings, ruleArea: true, keepout: { tracks: true } } }));
      if (!r.ok) throw new Error(r.error);
      return r.ops.find((o) => o.kind === "add")?.kiid;
    }, id(410));
    await ev(alice, (k) => window.sharedcopper.collab.select([k]), rule);
    const kind = (name) => alice.page.waitForFunction((k) => document.querySelector(`#zone-kind [data-kind="${k}"]`)?.getAttribute("aria-checked") === "true", name, { timeout: 5000 }).then(() => true, () => false);
    const asRule = await kind("rule");
    await alice.page.keyboard.press("z");
    await alice.page.waitForTimeout(200);
    const zoneHint = (await alice.page.locator(".step-hint:not([hidden])").textContent()).trim();
    const same = await chosen();
    await alice.page.keyboard.press("/");
    // (The core has it first, then the hint)
    for (let i = 0; i < 50 && (await chosen()) === same; i++) await alice.page.waitForTimeout(100);
    const next = await chosen();
    await shot(alice, "zone-hint");
    await alice.page.keyboard.press("Escape");
    step("B13 lines at 45°, 90°, or any angle: one setting, for zones too", {
      at45: drawn["45°"].slope.length > 0 && drawn["45°"].slope.every((s) => level(s) || Math.abs(s[0] - s[1]) < 1e-6),
      at90: drawn["90°"].slope.length > 0 && drawn["90°"].slope.every(level),
      any: drawn.Any.slope.length === 1 && !level(drawn.Any.slope[0]) && Math.abs(drawn.Any.slope[0][0] - drawn.Any.slope[0][1]) > 1,
      "a rule area was selected": asRule,
      zone: zoneHint.startsWith("Draw Zone: Click the first corner"),
      same: same === "Any",
      next: next === "45°",
      over: (await alice.page.locator(".step-hint:not([hidden])").count()) === 0,
    }, { drawn, zoneHint, same, next });
  }

  if (wanted("B14")) {
    const d = alice.page.locator("#barcode-props");
    const kind = (name) => d.getByRole("radio", { name, exact: true });
    const note = d.locator(".barcode-note");
    const field = (name) => d.locator(`[data-control="${name}"]`);
    const drawnPath = () => d.locator(".barcode-preview path").getAttribute("d");
    await zoomTo(alice, 60, 80, 60);
    let first;
    await change("B14 Draw > Add Barcode: a click, its text, and it is there, selected", async () => {
      await alice.page.locator("#tool-draw").click();
      await alice.page.locator('[role="menu"] [data-id="barcode"]').click();
      await alice.page.locator(".step-hint:not([hidden])", { hasText: "center of the barcode" }).waitFor();
      const q = await pointAt(alice, 80, 95);
      await alice.page.mouse.click(q.x, q.y);
      await d.waitFor();
      await d.locator(".barcode-note:not(:empty)").waitFor();
      first = { empty: await note.textContent(), focus: await field("text").evaluate((e) => e === document.activeElement) };
      await field("text").fill("https://example.com/board/1");
      await alice.page.waitForFunction(() => document.querySelector("#barcode-props .barcode-note").textContent === "");
      first.preview = (await drawnPath()).length;
      await shot(alice, "barcode");
      // Micro QR can't hold it
      await kind("Micro QR Code").click();
      await alice.page.waitForFunction(() => document.querySelector("#barcode-props .barcode-note").textContent !== "");
      first.long = await note.textContent();
      first.high = await kind("High").isDisabled();
      first.square = (await d.getByLabel("Size", { exact: true }).isVisible()) && !(await field("height").isVisible());
      await ok(d);
      await d.locator(".dlg-error:not(:empty)").waitFor();
      await kind("QR Code").click();
      await ok(d);
      await d.waitFor({ state: "hidden" });
    }, async (now, was) => ({
      added: count(now, "barcode") === count(was, "barcode") + 1,
      selected: (await selected(alice)).join() === now.find((i) => i.kind === "barcode")?.kiid,
      empty: first.empty === "Enter the text to encode.",
      focus: first.focus,
      preview: first.preview > 500,
      long: first.long.length > 5,
      high: first.high,
      square: first.square,
    }));
    // Another: it starts as the last one was; E changes it
    await ev(alice, () => window.sharedcopper.collab.session.redo());
    await settled([alice, bob]);
    const kiid = (await items(bob)).find((i) => i.kind === "barcode").kiid;
    await ev(alice, (k) => window.sharedcopper.collab.select([k]), kiid);
    await change("B14 E: a barcode's properties", async () => {
      await alice.page.keyboard.press("e");
      await d.waitFor();
      await field("text").fill("SC-0042");
      await kind("Code 128").click();
      await field("width").fill("30");
      await field("height").fill("6");
      if ((await field("showText").getAttribute("aria-checked")) !== "true") await field("showText").click();
      await field("knockout").click();
      await alice.page.waitForTimeout(300);
      await shot(alice, "barcode-128");
      await ok(d);
      await d.waitFor({ state: "hidden" });
    }, async () => {
      const text = await ev(bob, () => window.sharedcopper.collab.boardText());
      const it = text.match(/\n\t\(barcode[\s\S]*?\n\t\)/)?.[0] ?? "";
      return { text: it.includes('"SC-0042"'), kind: /code128/i.test(it), size: /\(size 30 6\)/.test(it), knockout: /knockout/.test(it) };
    });
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await settled([alice, bob]);
  }

  if (wanted("B15")) {
    const entryOf = (corner, axis) => alice.page.locator(`#all-props .corners input[aria-label="Corner ${corner} ${axis}, mm"]`);
    const outline = async () => (await ev(bob, () => window.sharedcopper.collab.boardText())).match(/\(gr_poly\s+\(pts\s+([\s\S]*?)\n\t\t\)/)[1].replace(/\s+/g, " ").trim();
    await zoomTo(alice, 150, 5, 60);
    await select(alice, 430);
    let first;
    await change("B15 Modify Shapes > Edit Corners: a table; an entry moves that corner", async () => {
      await menu(alice, 180, 25, "cmd:shape-menu", "cmd:editCorners");
      await entryOf(1, "X").waitFor();
      await alice.page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Corner 1 X, mm");
      first = { rows: await alice.page.locator("#all-props .corners input").count(), title: await alice.page.locator("#all-props .corners summary").textContent() };
      await entryOf(2, "Y").fill("wide");
      await entryOf(2, "Y").press("Enter");
      first.wrong = await entryOf(2, "Y").getAttribute("aria-invalid");
      await entryOf(2, "Y").fill("15");
      await entryOf(2, "Y").press("Enter");
      first.next = await alice.page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
      await alice.page.waitForTimeout(300);
      await shot(alice, "corners");
    }, async () => ({
      rows: first.rows === 10 && first.title === "Corners (5)",
      wrong: first.wrong === "true",
      next: first.next === "Corner 3 Y, mm",
      moved: (await outline()) === "(xy 170 20) (xy 175 15) (xy 180 20) (xy 180 30) (xy 170 30)",
    }));
    await alice.page.waitForFunction(() => document.querySelector('#all-props .corners input[aria-label="Corner 2 Y, mm"]').value === "20.1", null, { timeout: 5000 }).catch(() => {});
    step("B15 undo is in the table too", { back: (await entryOf(2, "Y").inputValue()) === "20.1" });
    await alice.page.evaluate(() => document.activeElement?.blur());

    // A text's words, and its number up and down
    await alice.ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
    await zoomTo(alice, 150, 35, 60);
    await select(alice, 440);
    await menu(alice, 171, 50, "cmd:copyAsText");
    await alice.page.waitForFunction(() => document.querySelector("#status").textContent === "Text copied", null, { timeout: 5000 }).catch(() => {});
    step("B15 Copy as Text", { copied: (await alice.page.evaluate(() => navigator.clipboard.readText())) === "ABC" }, { status: await status(alice) });
    await ev(alice, (k) => window.sharedcopper.collab.itemProperties.kiids.includes(k) && window.sharedcopper.collab.itemProperties.set("Text", "TP9"), id(440));
    await settled([alice, bob]);
    const words = async () => (await ev(bob, () => window.sharedcopper.collab.boardText())).match(/\(gr_text "([^"]*)"/)[1];
    await change("B15 Increase Number: TP9 is TP10", () => menu(alice, 171, 50, "cmd:increment"), async () => ({ up: (await words()) === "TP10" }));
    await change("B15 Decrease Number: TP9 is TP8", () => menu(alice, 171, 50, "cmd:decrement"), async () => ({ down: (await words()) === "TP8" }));
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await settled([alice, bob]);
  }

  if (wanted("B16")) {
    const origins = (p) => ev(p, () => window.sharedcopper.client.request("sharedcopper.board.v1.Origins", {}));
    const draw = async (...ids) => {
      await alice.page.click("#tool-draw");
      for (const i of ids) await entry(alice, i).first().click();
    };
    await zoomTo(alice, 60, 70, 60);
    await draw("origins");
    const none = await entry(alice, "origin-reset:drill").getAttribute("aria-disabled");
    await shot(alice, "b16-menu");
    await entry(alice, "origin:drill").click();
    await alice.page.waitForSelector(".step-hint:not([hidden])");
    const says = await alice.page.locator(".step-hint:not([hidden]) .draw-hint-text").textContent();
    const to = await pointAt(alice, 80, 90);
    const s0 = await seqOf(alice);
    await alice.page.mouse.click(to.x, to.y);
    await alice.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 15000 });
    await settled([alice, bob]);
    const [hers, his] = [await origins(alice), await origins(bob)];
    await draw("origins", "origin:grid");
    await alice.page.waitForSelector(".step-hint:not([hidden])");
    const start = await pointAt(alice, 90.03, 95);
    await alice.page.keyboard.down("Control");
    await alice.page.mouse.click(start.x, start.y);
    await alice.page.keyboard.up("Control");
    await alice.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0 + 1, { timeout: 15000 });
    await settled([alice, bob]);
    const grid = (await origins(bob)).grid;
    await shot(alice, "b16-origins");
    // (the local origin goes to the grid's nearest point)
    await pointAt(alice, 85, 85);
    await alice.page.keyboard.press("Space");
    const local = await ev(alice, () => /Local origin set \(([\d.]+), ([\d.]+) mm\)/.exec(document.querySelector("#status").textContent)?.slice(1).map(Number));
    const off = local?.map((v, i) => Math.abs(((v * 1e6 - grid[i]) / 1e5) % 1));
    const file = await ev(bob, () => window.sharedcopper.collab.boardText());
    await draw("origins", "origin-reset:drill");
    await alice.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0 + 2, { timeout: 15000 });
    const reset = (await origins(alice)).drill;
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await settled([alice, bob]);
    const undone = (await origins(bob)).drill;
    step("B16 the drill/place and grid origins: set, on the grid, reset, and undone", {
      nothingToReset: none === "true",
      says: /drill and position files/.test(says),
      set: hers.drill.join() === "80000000,90000000" && his.drill.join() === hers.drill.join(),
      grid: grid.some((v) => v !== 0),
      snaps: !!off && off.every((v) => v < 0.01 || v > 0.99),
      file: file.includes("(aux_axis_origin 80 90)") && file.includes("(grid_origin "),
      reset: reset.join() === "0,0",
      undone: undone.join() === "80000000,90000000",
    }, { says, hers, his, grid, local, off });
    for (let i = 0; i < 2; i++) await ev(alice, () => window.sharedcopper.collab.session.undo());
    await settled([alice, bob]);
  }

  if (wanted("B17")) {
    const lit = () => ev(alice, () => window.sharedcopper.collab.view.highlightedNet);
    await zoomTo(alice, 10, 10, 80);
    // (Esc clears a selection first)
    await ev(alice, () => window.sharedcopper.collab.select([]));
    const press = async (key) => {
      await alice.page.keyboard.press(key);
      await alice.page.waitForTimeout(200);
      return lit();
    };
    await pointAt(alice, 25, 20);
    const b = await press("`");
    await pointAt(alice, 30, 60);
    const a = await press("`");
    const seen = [await press("~"), await press("~"), await press("Escape"), await press("~")];
    step("B17 ~ goes between the last two nets, and brings the last one back", { two: a > 0 && b > 0 && a !== b, seen: seen.join() === [b, a, 0, a].join() }, { a, b, seen });
    await press("Escape");
  }

  if (wanted("B10")) {
    const phone = await open("Phone", doc.url, { width: 390, height: 780 });
    const fits = {};
    for (const [command, n] of [["outsetItems", 410], ["convertToPoly", 410], ["dogboneCorners", 410], ["convertToZone", 410]]) {
      await select(phone, n);
      await ev(phone, (c) => void window.sharedcopper.collab.commands.run(`cmd:${c}`), command);
      const d = phone.page.locator("dialog[open]");
      await d.waitFor();
      fits[command] = await d.evaluate((e) => {
        const r = e.getBoundingClientRect();
        return e.scrollWidth <= e.clientWidth && r.left >= 0 && r.right <= innerWidth && [...e.querySelectorAll("button, input")].filter((b) => b.offsetParent).every((b) => b.scrollWidth <= b.clientWidth + 1);
      });
      await shot(phone, `phone-${command}`);
      await d.getByRole("button", { name: "Cancel" }).click();
      await d.waitFor({ state: "hidden" });
    }
    await ev(phone, () => void window.sharedcopper.collab.barcodeDialog.show(null, { x: 80e6, y: 95e6, layer: 5 }));
    const barcode = phone.page.locator("#barcode-props");
    await barcode.waitFor();
    await barcode.locator('[data-control="text"]').fill("SC-0042");
    await phone.page.waitForTimeout(300);
    fits.barcode = await barcode.evaluate((e) => e.scrollWidth <= e.clientWidth && [...e.querySelectorAll("button, input")].filter((b) => b.offsetParent).every((b) => b.scrollWidth <= b.clientWidth + 1));
    await shot(phone, "phone-barcode");
    await barcode.getByRole("button", { name: "Cancel" }).click();
    step("B10 on a phone's width the dialogs fit", fits);
    await phone.ctx.close();
  }
} catch (e) {
  step("exception", { none: false }, { error: String(e?.stack || e) });
  let i = 0;
  for (const p of live) await p.screenshot({ path: join(out, `exception-${i++}.png`) }).catch(() => {});
}
if (logs.length) step("no page errors", { none: false }, { logs: logs.slice(0, 5) });

result.logs = logs.slice(0, 200);
result.serverLog = serverLog.join("").split("\n").slice(-80);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
await browser.close();
server.kill("SIGTERM");
const failed = result.steps.filter((s) => !s.ok);
console.error(`${result.steps.length - failed.length}/${result.steps.length} steps passed (${renderer})`);
process.exit(failed.length ? 1 : 0);
