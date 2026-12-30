// SPDX-License-Identifier: AGPL-3.0-or-later
// M5 two-browser selection test: KiCad's selection tool in the core, driven like a user (mouse and
// keyboard) in two headless Chromium contexts against the document server; nothing opens on any
// screen. What KiCad takes at a point comes from the core itself (its candidates), so the test checks
// that each gesture does what pcbnew's PCB_SELECTION_TOOL does with it:
//   S1 click: a pad, the footprint's body, its reference text, empty space
//   S2 Shift adds, Ctrl+Shift removes, Ctrl toggles
//   S3 box: left to right takes what is inside, right to left what it touches; Shift adds
//   S4 long press on overlapping items: the clarification menu (keyboard and pointer), Select All
//   S5 Alt-click lists the candidates (Linux, as the headless browser reports)
//   S6 selection filter chips (a type off, "All items", "Only …", the flash), applied to clicks
//   S7 Esc clears the selection, then the net highlight (` highlights)
//   S8 left drag "drag selected" (pcbnew's default): an unselected item gives a box, a selected one moves
//   S9 left drag "drag any": an unselected footprint moves
//   S10 double click: the properties panel
//   S11 presence: Bob sees Alice's selection
//   S12 the edit tools' selection: R on a pad rotates its footprint, Delete on a pad selects its footprint
//   S13 phone width: the panel wraps, the menu stays on screen
//   S14 the layer list tints the layers the selected items are on
//   S17 a clicked track stays drawn (selection hides it in the board and draws it on top)
//   S18 Tab (Altium's): a track's connected tracks on its layer, then across vias; a focused control keeps Tab
// After every edit the boards of Alice, Bob and the server must be byte-identical.
//
//   node selection.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --board <pcb> --out <dir>
//                      [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, writeFile, copyFile } from "node:fs/promises";
import { join, basename } from "node:path";
import { createRequire } from "node:module";
import { drawnOver, shown, stageShot, stageShotWithout } from "./stage-pixels.mjs";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { passed } from "./step-passed.mjs";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const board = opt("board");
const renderer = opt("renderer", "cairo");
const port = Number(opt("port", "8767"));
await mkdir(out, { recursive: true });

const docDir = join(out, "doc");
await mkdir(docDir, { recursive: true });
const stem = basename(board, ".kicad_pcb");
await copyFile(board, join(docDir, `${stem}.kicad_pcb`));
await copyFile(board.replace(/\.kicad_pcb$/, ".kicad_pro"), join(docDir, `${stem}.kicad_pro`)).catch(() => {});

const server = spawn(
  process.execPath,
  [opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port),
    "--journal", join(out, "journal"), "--doc", `demo=${join(docDir, `${stem}.kicad_pcb`)}`],
  { stdio: ["ignore", "pipe", "pipe"] },
);
const serverLog = [];
server.stdout.on("data", (d) => serverLog.push(String(d)));
server.stderr.on("data", (d) => serverLog.push(String(d)));
await new Promise((resolve, reject) => {
  const check = setInterval(() => {
    if (serverLog.join("").includes("listening on")) {
      clearInterval(check);
      resolve();
    }
  }, 50);
  server.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.join("")}`)));
  setTimeout(() => reject(new Error(`server did not start: ${serverLog.join("")}`)), 60000);
});
const base = `http://127.0.0.1:${port}`;

const result = { board: stem, renderer, steps: [] };
// WebGPU in headless Chromium: SwiftShader (webgpu-flags.mjs)
const browser = await chromium.launch({ headless: true, args: renderer === "webgpu" ? WEBGPU_FLAGS : [] });
result.browser = `chromium ${browser.version()}`;

async function openClient(name) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const logs = [];
  page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  await page.goto(`${base}/?doc=demo&name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 120000 });
  const drawnWith = await page.evaluate(() => window.sharedcopper.rendererInfo());
  if (drawnWith?.renderer !== renderer) throw new Error(`${name}: asked for ${renderer}, drawn with ${JSON.stringify(drawnWith)}`);
  return { name, page, logs };
}

const A = await openClient("Alice");
const B = await openClient("Bob");

const ev = (c, fn, arg) => c.page.evaluate(fn, arg);
const settle = async () => {
  for (const c of [A, B]) await ev(c, () => window.sharedcopper.collab.session.settled());
  const seq = (await ev(A, () => window.sharedcopper.collab.serverHash())).seq;
  for (const c of [A, B])
    await c.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq >= s, seq, { timeout: 20000 });
  for (const c of [A, B]) await ev(c, () => window.sharedcopper.collab.session.settled());
};
async function converged(label) {
  await settle();
  const a = await ev(A, () => window.sharedcopper.collab.boardHash());
  const b = await ev(B, () => window.sharedcopper.collab.boardHash());
  const s = await ev(A, () => window.sharedcopper.collab.serverHash());
  return { label, converged: a === b && b === s.hash, seq: s.seq, hash: s.hash.slice(0, 16) };
}
const shot = (c, name) => c.page.screenshot({ path: join(out, `${name}-${c.name}.png`) });
const step = (s) => {
  const ok = passed(s);
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${ok ? "" : " " + JSON.stringify(s).slice(0, 700)}`);
};
async function waitIn(c, fn, arg, timeout = 8000) {
  const t = Date.now();
  while (!(await c.page.evaluate(fn, arg))) {
    if (Date.now() - t > timeout) throw new Error(`timed out in ${c.name} waiting for ${String(fn).slice(0, 120)}`);
    await new Promise((r) => setTimeout(r, 5));
  }
  return Date.now() - t;
}
const sel = (c) => ev(c, () => window.sharedcopper.collab.tool.selection);
const sameSet = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const toClient = (c, p) => ev(c, ([x, y]) => window.sharedcopper.collab.toClient(x, y), [p.x, p.y]);
const info = (c, k) => ev(c, (k) => window.sharedcopper.collab.info(k), k);
/** Wait for the core's answer to a gesture: the selection the page mirrors equals `want` (as a set). */
const selectionIs = (c, want, timeout) =>
  waitIn(c, (w) => JSON.stringify([...window.sharedcopper.collab.tool.selection].sort()) === JSON.stringify([...w].sort()), want, timeout)
    .then(() => true, () => false);
/** Wait until the tool has the core's answers to every pointer gesture so far (a click's, a box's, a drag's). */
const inputSettled = (c) => ev(c, () => window.sharedcopper.collab.view.inputSettled());
/** Wait until the frame with everything the core has answered so far is on the canvas. */
const drawn = (c) => ev(c, () => window.sharedcopper.collab.view.drawn());
const menuOpen = (c) => ev(c, () => window.sharedcopper.collab.tool.menu.isOpen);
const menuLabels = (c) => ev(c, () => window.sharedcopper.collab.tool.menu.labels);

async function zoomTo(c, x, y, mmAcross) {
  await ev(c, async ([x, y, w]) => {
    const st = document.getElementById("stage").getBoundingClientRect();
    const nmPerPx = (w * 1e6) / st.width;
    await window.sharedcopper.collab.view.setViewport(x - (st.width / 2) * nmPerPx, y - (st.height / 2) * nmPerPx, nmPerPx);
  }, [x, y, mmAcross]);
  await c.page.waitForTimeout(150);
}

/** Points of a footprint (world nm) where KiCad's best (only) candidate is a pad, the body, a field. */
async function explore(c, fp) {
  return ev(c, async (fp) => {
    const api = window.sharedcopper.collab;
    const st = document.getElementById("stage").getBoundingClientRect();
    const [x, y, w, h] = fp.bbox;
    const found = {};
    for (let i = 1; i < 20; i++) {
      for (let j = 1; j < 20; j++) {
        const p = { x: Math.round(x + (w * i) / 20), y: Math.round(y + (h * j) / 20) };
        const q = api.toClient(p.x, p.y);
        if (!q || q.x < st.left + 8 || q.y < st.top + 8 || q.x > st.right - 8 || q.y > st.bottom - 8) continue;
        const cands = await api.candidates(p.x, p.y);
        if (cands.length !== 1 || cands[0].top !== fp.kiid) continue;
        const k = cands[0];
        if (k.class === "PAD" && !found.pad) found.pad = { ...p, kiid: k.uuid, text: k.text };
        if (k.class === "FOOTPRINT" && !found.body) found.body = { ...p, kiid: k.uuid };
        if (k.class === "PCB_FIELD" && !found.ref) found.ref = { ...p, kiid: k.uuid, text: k.text };
      }
    }
    return found;
  }, fp);
}

/** A point of the view with nothing to select (world nm). */
const emptyPoint = (c) =>
  ev(c, async () => {
    const api = window.sharedcopper.collab;
    const st = document.getElementById("stage").getBoundingClientRect();
    for (const [fx, fy] of [[0.03, 0.05], [0.97, 0.05], [0.03, 0.95], [0.97, 0.95], [0.5, 0.03], [0.03, 0.5]]) {
      const w = api.view.worldAt(st.width * fx, st.height * fy);
      if (w && !(await api.candidates(w.x, w.y)).length) return w;
    }
    return null;
  });

async function clickAt(c, p, modifiers = []) {
  const q = await toClient(c, p);
  for (const m of modifiers) await c.page.keyboard.down(m);
  await c.page.mouse.click(q.x, q.y);
  for (const m of modifiers) await c.page.keyboard.up(m);
  await inputSettled(c);
}

async function dragBetween(c, p0, p1, modifiers = [], steps = 10) {
  const a = await toClient(c, p0), b = await toClient(c, p1);
  for (const m of modifiers) await c.page.keyboard.down(m);
  await c.page.mouse.move(a.x, a.y);
  await c.page.mouse.down();
  for (let i = 1; i <= steps; i++) await c.page.mouse.move(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps);
  await c.page.waitForTimeout(80);
  await c.page.mouse.up();
  for (const m of modifiers) await c.page.keyboard.up(m);
  await inputSettled(c);
}

async function longPress(c, p) {
  const q = await toClient(c, p);
  await c.page.mouse.move(q.x, q.y);
  await c.page.mouse.down();
  await c.page.waitForTimeout(800); // pcbnew's long click is 500 ms
  await c.page.mouse.up();
}

try {
  // ---- S17 a clicked track stays drawn: selected, it is hidden in the board and drawn on top. First,
  // on the fresh page: later steps leave the GPU canvas's overlay to be redrawn anyway, which hid the bug.
  {
    await A.page.keyboard.press("Escape");
    const tracks = (await ev(A, () => window.sharedcopper.collab.list("PCB_TRACK")))
      .filter((t) => !t.locked && Math.max(t.bbox[2], t.bbox[3]) > 1_000_000 && Math.max(t.bbox[2], t.bbox[3]) > 4 * Math.min(t.bbox[2], t.bbox[3]))
      .sort((p, q) => Math.max(q.bbox[2], q.bbox[3]) - Math.max(p.bbox[2], p.bbox[3]));
    let checked = null, tab = null;
    for (const t of tracks.slice(0, 20)) {
      const [bx, by, bw, bh] = t.bbox;
      const horizontal = bw > bh;
      await zoomTo(A, bx + bw / 2, by + bh / 2, (Math.max(bw, bh) / 1e6) * 1.6);
      const p = await toClient(A, { x: bx + bw / 2, y: by + bh / 2 });
      const hit = await A.page.evaluate(async (p) => {
        const st = document.getElementById("stage").getBoundingClientRect();
        return window.sharedcopper.collab.view.hitTest(p.x - st.left, p.y - st.top);
      }, p);
      if (hit?.top !== t.kiid) continue;
      await A.page.mouse.move(p.x, p.y);
      const under = await stageShotWithout(A.page, "Tracks");
      await A.page.mouse.click(p.x, p.y);
      await selectionIs(A, [t.kiid]);
      await drawn(A);
      const selectedShot = await stageShot(A.page);
      await shot(A, "s17-track-selected");
      const centre = horizontal ? [bx, by + bh / 2, bx + bw, by + bh / 2] : [bx + bw / 2, by, bx + bw / 2, by + bh];
      checked = { track: t.kiid, drawn: await drawnOver(A.page, under, selectedShot, [{ pts: centre }]) };

      // ---- S18 Tab (Altium's) on the selected track: its tracks on its layer, then across vias. With a
      // control focused, Tab moves the focus and leaves the selection alone.
      const sel = () => ev(A, () => [...window.sharedcopper.collab.tool.selection]);
      const layer = (await info(A, t.kiid)).layer;
      await A.page.keyboard.press("Tab");
      await A.page.waitForTimeout(400);
      const first = await sel();
      const firstLayers = [...new Set(await Promise.all(first.map(async (k) => (await info(A, k)).layer)))];
      await A.page.keyboard.press("Tab");
      await A.page.waitForTimeout(400);
      const second = await sel();
      await ev(A, () => [...document.querySelectorAll("button")].find((b) => b.offsetParent && !b.disabled && b.tabIndex >= 0)?.focus());
      const focusedBefore = await ev(A, () => ((window.focusedBefore = document.activeElement), document.activeElement?.id || document.activeElement?.tagName));
      await A.page.keyboard.press("Tab");
      await A.page.waitForTimeout(200);
      const focusedAfter = await ev(A, () => document.activeElement?.id || document.activeElement?.tagName);
      // (two buttons without ids are told apart by what they are)
      const moved = await ev(A, () => document.activeElement !== window.focusedBefore);
      const third = await sel();
      await A.page.evaluate(() => document.activeElement?.blur());
      tab = {
        track: t.kiid, layer, first: first.length, firstLayers, second: second.length, third: third.length, focusedBefore, focusedAfter, moved,
        ok: first.includes(t.kiid) && firstLayers.length === 1 && firstLayers[0] === layer && first.every((k) => second.includes(k)) &&
          third.length === second.length && moved,
      };
      await shot(A, "s18-tab");
      await A.page.keyboard.press("Escape");
      break;
    }
    if (!tracks.length) step({ name: "S17 a clicked track stays drawn (no long straight track on this board)", ok: true, note: "no track" });
    else step({ name: "S17 a clicked track stays drawn when selected", ok: !!checked && shown(checked.drawn), ...checked });
    if (tracks.length) step({ name: "S18 Tab: the track's connected tracks on its layer, then across vias; a focused control keeps Tab", ...(tab ?? { ok: false }) });
  }

  const fps = (await ev(A, () => window.sharedcopper.collab.list("FOOTPRINT"))).filter((f) => !f.locked);
  // A footprint with a pad, a body and a reference to click on (at a zoom where they are clickable)
  let F = null, F2 = null;
  for (const fp of fps.sort((p, q) => q.bbox[2] * q.bbox[3] - p.bbox[2] * p.bbox[3]).slice(0, 25)) {
    await zoomTo(A, fp.bbox[0] + fp.bbox[2] / 2, fp.bbox[1] + fp.bbox[3] / 2, Math.max(4, (Math.max(fp.bbox[2], fp.bbox[3]) / 1e6) * 2.5));
    const e = await explore(A, fp);
    if (e.pad && e.body && e.ref) {
      F = { fp, ...e, mm: Math.max(4, (Math.max(fp.bbox[2], fp.bbox[3]) / 1e6) * 2.5) };
      break;
    }
  }
  if (!F) throw new Error("no footprint with a pad, a body and a field to click");
  const zoomF = () => zoomTo(A, F.fp.bbox[0] + F.fp.bbox[2] / 2, F.fp.bbox[1] + F.fp.bbox[3] / 2, F.mm);
  await zoomF();
  for (const fp of fps) {
    if (fp.kiid === F.fp.kiid) continue;
    const e = await explore(A, fp);
    if (e.body) {
      F2 = { fp, ...e };
      break;
    }
  }
  const empty = await emptyPoint(A);
  if (!empty) throw new Error("no empty point in the view");
  result.items = { F: F.fp.ref, pad: F.pad.text, field: F.ref.text, F2: F2?.fp.ref ?? null };
  await A.page.evaluate(() => document.activeElement?.blur());

  // ---- S1 click
  {
    await clickAt(A, F.pad);
    const pad = await selectionIs(A, [F.pad.kiid]);
    await clickAt(A, F.body);
    const body = await selectionIs(A, [F.fp.kiid]);
    await clickAt(A, F.ref);
    const field = await selectionIs(A, [F.ref.kiid]);
    await shot(A, "s1-field");
    await clickAt(A, empty);
    const cleared = await selectionIs(A, []);
    step({ name: "S1 click takes the pad, the footprint's body, its reference text; empty space clears", ok: pad && body && field && cleared,
      pad, body, field, cleared, pick: await ev(A, () => document.getElementById("pick").textContent) });
  }

  // ---- S2 modifiers
  if (F2) {
    await clickAt(A, F.body);
    await selectionIs(A, [F.fp.kiid]);
    await clickAt(A, F2.body, ["Shift"]);
    const added = await selectionIs(A, [F.fp.kiid, F2.fp.kiid]);
    await clickAt(A, F.body, ["Control", "Shift"]);
    const removed = await selectionIs(A, [F2.fp.kiid]);
    await clickAt(A, F.body, ["Control"]);
    const toggledOn = await selectionIs(A, [F.fp.kiid, F2.fp.kiid]);
    await clickAt(A, F.body, ["Control"]);
    const toggledOff = await selectionIs(A, [F2.fp.kiid]);
    step({ name: "S2 Shift adds, Ctrl+Shift removes, Ctrl toggles", ok: added && removed && toggledOn && toggledOff, added, removed, toggledOn, toggledOff });
  } else {
    step({ name: "S2 modifiers", ok: false, note: "no second footprint in view" });
  }

  // ---- S3 box
  {
    await A.page.keyboard.press("Escape");
    const [x, y, w, h] = F.fp.bbox;
    const m = Math.max(w, h) * 0.08;
    await dragBetween(A, { x: x - m, y: y - m }, { x: x + w + m, y: y + h + m });
    const inside = await sel(A);
    const windowOk = inside.includes(F.fp.kiid) && !inside.includes(F.pad.kiid) && !inside.includes(F.ref.kiid);
    await A.page.keyboard.press("Escape");
    // Right to left, ending inside the footprint: what the box touches
    const p0 = await toClient(A, { x: x + w + m, y: y - m }), p1 = await toClient(A, { x: x + w * 0.5, y: y + h * 0.5 });
    await A.page.mouse.move(p0.x, p0.y);
    await A.page.mouse.down();
    for (let i = 1; i <= 10; i++) await A.page.mouse.move(p0.x + ((p1.x - p0.x) * i) / 10, p0.y + ((p1.y - p0.y) * i) / 10);
    // Right to left: the core's answer to a move turns the box to "touching"
    await waitIn(A, () => window.sharedcopper.collab.tool.box?.mode === "touching", null).catch(() => {});
    const boxShown = await ev(A, () => ({ ...window.sharedcopper.collab.tool.box }));
    await shot(A, "s3-crossing");
    await A.page.mouse.up();
    await inputSettled(A);
    const crossing = (await sel(A)).includes(F.fp.kiid);
    let shiftAdds = true;
    if (F2) {
      await A.page.keyboard.press("Escape");
      await clickAt(A, F2.body);
      await selectionIs(A, [F2.fp.kiid]);
      await dragBetween(A, { x: x - m, y: y - m }, { x: x + w + m, y: y + h + m }, ["Shift"]);
      const s = await sel(A);
      shiftAdds = s.includes(F2.fp.kiid) && s.includes(F.fp.kiid);
    }
    step({ name: "S3 box: left to right inside (the footprint, not its children), right to left touching, Shift adds",
      ok: windowOk && crossing && shiftAdds && boxShown.mode === "touching", windowOk, crossing, shiftAdds, boxMode: boxShown.mode });
  }

  // ---- S4 long press: the clarification menu
  {
    await A.page.keyboard.press("Escape");
    await longPress(A, F.pad);
    await waitIn(A, () => window.sharedcopper.collab.tool.menu.isOpen, null, 3000).catch(() => {});
    const labels = await menuLabels(A);
    const role = await ev(A, () => document.querySelector(".popup-menu")?.getAttribute("role"));
    await shot(A, "s4-menu");
    // The pointer over the footprint's entry brightens it in the core; a click selects it
    const fpIndex = labels.findIndex((l) => /^Footprint /.test(l));
    const entries = await A.page.locator('.popup-menu [role="menuitem"]').all();
    if (fpIndex >= 0) await entries[fpIndex].hover();
    await A.page.waitForTimeout(150);
    await shot(A, "s4-menu-hover");
    if (fpIndex >= 0) await entries[fpIndex].click();
    const chosen = await selectionIs(A, [F.fp.kiid]);
    // Keyboard: a digit chooses that entry, Esc closes without a change
    await A.page.keyboard.press("Escape");
    await longPress(A, F.pad);
    await waitIn(A, () => window.sharedcopper.collab.tool.menu.isOpen, null, 3000).catch(() => {});
    await A.page.keyboard.press("Escape");
    const escClosed = !(await menuOpen(A)) && (await sel(A)).length === 0;
    await longPress(A, F.pad);
    await waitIn(A, () => window.sharedcopper.collab.tool.menu.isOpen, null, 3000).catch(() => {});
    await A.page.keyboard.press("1");
    const digit = await waitIn(A, () => !window.sharedcopper.collab.tool.menu.isOpen && window.sharedcopper.collab.tool.selection.length === 1, null).then(() => true, () => false);
    await longPress(A, F.pad);
    await waitIn(A, () => window.sharedcopper.collab.tool.menu.isOpen, null, 3000).catch(() => {});
    await A.page.keyboard.press("a");
    await waitIn(A, () => !window.sharedcopper.collab.tool.menu.isOpen && window.sharedcopper.collab.tool.selection.length >= 2, null).catch(() => {});
    const all = await sel(A);
    step({ name: "S4 long press: the clarification menu lists the candidates, the pointer or a digit chooses, A selects all, Esc cancels",
      ok: role === "menu" && labels.length >= 4 && fpIndex >= 0 && chosen && escClosed && digit && all.length >= 2,
      labels, chosen, escClosed, digit, all: all.length });
  }

  // ---- S5 Alt-click
  {
    await A.page.keyboard.press("Escape");
    await A.page.keyboard.press("Escape");
    await clickAt(A, F.pad, ["Alt"]);
    await waitIn(A, () => window.sharedcopper.collab.tool.menu.isOpen, null, 3000).catch(() => {});
    const open = await menuOpen(A);
    await A.page.keyboard.press("Escape");
    step({ name: "S5 Alt-click lists the candidates (KiCad on Linux and macOS)", ok: open, open });
  }

  // ---- S6 selection filter
  {
    const chip = (c, cat) => A.page.locator(`#selection-filter [data-category="${cat}"]`);
    const checked = (cat) => chip(A, cat).getAttribute("aria-checked");
    // A chip changes once the core has the new filter (Configure answered)
    const becomes = (cat, value) =>
      waitIn(A, ([c, v]) => document.querySelector(`#selection-filter [data-category="${c}"]`)?.getAttribute("aria-checked") === v, [cat, value], 3000)
        .then(() => true, () => false);
    await chip(A, "footprints").click();
    const off = await becomes("footprints", "false");
    const allMixed = (await checked("all")) === "mixed";
    await A.page.evaluate(() => document.activeElement?.blur());
    await clickAt(A, F.body);
    const notFp = !(await sel(A)).includes(F.fp.kiid);
    await A.page.keyboard.press("Escape");
    await chip(A, "all").click(); // all on (it was mixed)
    const allOn = (await becomes("all", "true")) && (await checked("footprints")) === "true";
    await chip(A, "all").click(); // all off
    const allOff = (await becomes("all", "false")) && (await checked("lockedItems")) === "true";
    await A.page.evaluate(() => document.activeElement?.blur());
    await clickAt(A, F.body);
    await waitIn(A, () => document.querySelector('#selection-filter [data-category="footprints"]').classList.contains("flash"), null, 2000).catch(() => {});
    const flashed = await ev(A, () => document.querySelector('#selection-filter [data-category="footprints"]').classList.contains("flash"));
    const nothing = (await sel(A)).length === 0;
    await shot(A, "s6-filter-flash");
    // Right click on a box: "Only pads"
    await chip(A, "pads").click({ button: "right" });
    await waitIn(A, () => !!document.querySelector("body > .popup-menu"), null, 2000).catch(() => {});
    const onlyLabel = await ev(A, () => document.querySelector('body > .popup-menu [role="menuitem"]')?.textContent);
    await A.page.locator('body > .popup-menu [role="menuitem"]').click();
    const onlyPads = (await becomes("pads", "true")) && (await checked("footprints")) === "false" && (await checked("tracks")) === "false";
    await A.page.evaluate(() => document.activeElement?.blur());
    await clickAt(A, F.pad);
    const padOnly = await selectionIs(A, [F.pad.kiid]);
    await chip(A, "all").click(); // everything back on
    const restored = await becomes("all", "true");
    await A.page.evaluate(() => document.activeElement?.blur());
    step({ name: "S6 selection filter: a type off, All items, Only …, the flash when a click is filtered out",
      ok: off && allMixed && notFp && allOn && allOff && flashed && nothing && onlyLabel === "Only pads" && onlyPads && padOnly && restored,
      off, allMixed, notFp, allOn, allOff, flashed, nothing, onlyLabel, onlyPads, padOnly, restored });
  }

  // ---- S7 Esc and the net highlight
  {
    await clickAt(A, F.body);
    await selectionIs(A, [F.fp.kiid]);
    const q = await toClient(A, F.pad);
    await A.page.mouse.move(q.x, q.y);
    await A.page.keyboard.press("`");
    await waitIn(A, () => !!window.sharedcopper.collab.view.highlightedNet, null).catch(() => {});
    const lit = await ev(A, () => window.sharedcopper.collab.view.highlightedNet);
    await A.page.keyboard.press("Escape");
    const cleared = await selectionIs(A, []);
    const stillLit = await ev(A, () => window.sharedcopper.collab.view.highlightedNet);
    await A.page.keyboard.press("Escape");
    await waitIn(A, () => !window.sharedcopper.collab.view.highlightedNet, null).catch(() => {});
    const unlit = await ev(A, () => window.sharedcopper.collab.view.highlightedNet);
    step({ name: "S7 Esc clears the selection, then the net highlight (` highlights the net under the pointer)",
      ok: cleared && (lit === 0 || (stillLit === lit && unlit === 0)), lit, stillLit, unlit, cleared });
  }

  // ---- S8 drag selected (default) / S9 drag any
  {
    await A.page.keyboard.press("Escape");
    const before = await info(B, F.fp.kiid);
    const away = { x: F.body.x + F.fp.bbox[2] * 0.6, y: F.body.y + F.fp.bbox[3] * 0.3 };
    await dragBetween(A, F.body, away);
    const notMoved = (await info(A, F.fp.kiid)).x === before.x;
    await A.page.keyboard.press("Escape");
    await clickAt(A, F.body);
    await selectionIs(A, [F.fp.kiid]);
    await dragBetween(A, F.body, away);
    await waitIn(B, ([k, x]) => window.sharedcopper.collab.info(k).then((i) => i.x !== x), [F.fp.kiid, before.x]);
    const moved = await info(B, F.fp.kiid);
    step({ name: "S8 drag selected (pcbnew's default): an unselected footprint gives a box; selected, it moves; Bob sees it",
      ok: notMoved && moved.x !== before.x, notMoved, ...(await converged("S8")) });

    // Back where it was (undo), then "Drag any"
    await A.page.keyboard.press("Control+z");
    await waitIn(B, ([k, x]) => window.sharedcopper.collab.info(k).then((i) => i.x === x), [F.fp.kiid, before.x]);
    await A.page.locator('#drag-action [data-action="dragAny"]').click();
    await A.page.evaluate(() => document.activeElement?.blur());
    await A.page.keyboard.press("Escape");
    await zoomF();
    await dragBetween(A, F.body, away);
    await waitIn(B, ([k, x]) => window.sharedcopper.collab.info(k).then((i) => i.x !== x), [F.fp.kiid, before.x]).catch(() => {});
    const anyMoved = (await info(B, F.fp.kiid)).x !== before.x;
    const radio = await A.page.locator('#drag-action [data-action="dragAny"]').getAttribute("aria-checked");
    step({ name: "S9 drag any: an unselected footprint moves", ok: anyMoved && radio === "true", anyMoved, radio, ...(await converged("S9")) });
    await A.page.keyboard.press("Control+z");
    await waitIn(B, ([k, x]) => window.sharedcopper.collab.info(k).then((i) => i.x === x), [F.fp.kiid, before.x]);
    await A.page.locator('#drag-action [data-action="dragSelected"]').click();
    await A.page.evaluate(() => document.activeElement?.blur());
    await zoomF();
  }

  // ---- S10 double click: properties
  {
    await A.page.keyboard.press("Escape");
    const q = await toClient(A, F.body);
    await A.page.mouse.dblclick(q.x, q.y);
    await waitIn(A, () => document.activeElement?.id === "prop-reference", null).catch(() => {});
    const focused = await ev(A, () => document.activeElement?.id);
    const propsShown = await ev(A, () => !document.getElementById("props").hidden);
    const selected = await sel(A);
    await A.page.evaluate(() => document.activeElement?.blur());
    step({ name: "S10 double click selects and shows the properties", ok: focused === "prop-reference" && sameSet(selected, [F.fp.kiid]),
      focused, propsShown, selected, want: F.fp.kiid });
  }

  // ---- S11 presence
  {
    await waitIn(B, (k) => [...window.sharedcopper.collab.session.peers.values()].some((p) => (p.presence.selection ?? []).includes(k)), F.fp.kiid, 5000).catch(() => {});
    const seen = await ev(B, (k) => [...window.sharedcopper.collab.session.peers.values()].some((p) => (p.presence.selection ?? []).includes(k)), F.fp.kiid);
    const bobSel = await sel(B);
    step({ name: "S11 selection stays local; Bob sees Alice's selection as presence", ok: seen && !bobSel.includes(F.fp.kiid), seen, bobSel });
  }

  // ---- S12 the edit tools' selection
  {
    await A.page.keyboard.press("Escape");
    await clickAt(A, F.pad);
    await selectionIs(A, [F.pad.kiid]);
    const o0 = (await info(B, F.fp.kiid)).orientation;
    await A.page.keyboard.press("r");
    await waitIn(B, ([k, o]) => window.sharedcopper.collab.info(k).then((i) => i.orientation !== o), [F.fp.kiid, o0]);
    const rotated = (await info(B, F.fp.kiid)).orientation;
    const promotedSel = await sel(A);
    const conv = await converged("S12 rotate");
    await A.page.keyboard.press("Control+z");
    await waitIn(B, ([k, o]) => window.sharedcopper.collab.info(k).then((i) => i.orientation === o), [F.fp.kiid, o0]);
    await zoomF();
    await A.page.keyboard.press("Escape");
    await clickAt(A, F.pad);
    await selectionIs(A, [F.pad.kiid]);
    await A.page.keyboard.press("Delete");
    const toFp = await selectionIs(A, [F.fp.kiid]);
    const stillThere = !!(await info(A, F.fp.kiid));
    step({ name: "S12 R on a pad rotates its footprint; Delete on a pad selects its footprint and deletes nothing",
      ok: ((rotated - o0 + 360) % 360) === 90 && sameSet(promotedSel, [F.fp.kiid]) && toFp && stillThere, rotated, o0, promotedSel, toFp, stillThere, ...conv });
  }

  // ---- S14 the layer list tints the selection's layers
  {
    const tinted = (c, want) =>
      waitIn(c, (w) => JSON.stringify([...document.querySelectorAll("#layers .layer.selected")].map((r) => r.textContent).sort()) === JSON.stringify([...w].sort()), want, 3000)
        .then(() => true, () => false);
    const layerOf = async (kiid) => (await ev(A, (k) => window.sharedcopper.collab.info(k), kiid)).layer;
    await zoomF();
    await A.page.keyboard.press("Escape");
    await clickAt(A, F.body);
    await selectionIs(A, [F.fp.kiid]);
    const bodyLayer = await layerOf(F.fp.kiid);
    const body = await tinted(A, [bodyLayer]);
    await clickAt(A, F.ref);
    await selectionIs(A, [F.ref.kiid]);
    const refLayer = await layerOf(F.ref.kiid);
    const field = await tinted(A, [refLayer]);
    await clickAt(A, F.body, ["Shift"]);
    await selectionIs(A, [F.ref.kiid, F.fp.kiid]);
    const both = await tinted(A, [...new Set([bodyLayer, refLayer])]);
    await shot(A, "s14-layers");
    await A.page.keyboard.press("Escape");
    await selectionIs(A, []);
    const cleared = await tinted(A, []);
    step({ name: "S14 the layer list tints the layers the selected items are on", ok: body && field && both && cleared,
      body, field, both, cleared, bodyLayer, refLayer });
  }

  // ---- S15 right-click context menu (item & board)
  {
    await zoomF();
    await A.page.keyboard.press("Escape");
    await selectionIs(A, []);
    const q = await toClient(A, F.body);
    const o0 = (await info(B, F.fp.kiid)).orientation;
    await A.page.mouse.click(q.x, q.y, { button: "right" });
    await waitIn(A, () => window.sharedcopper.collab.contextMenu.isOpen, null, 3000).catch(() => {});
    const itemMenuOpen = await ev(A, () => window.sharedcopper.collab.contextMenu.isOpen);
    const itemLabels = await ev(A, () => window.sharedcopper.collab.contextMenu.menu.labels);
    await shot(A, "s15-context-menu");
    await A.page.locator('.popup-menu [data-id="rot-ccw"]').click();
    await waitIn(B, ([k, o]) => window.sharedcopper.collab.info(k).then((i) => i.orientation !== o), [F.fp.kiid, o0]);
    const rotated = (await info(B, F.fp.kiid)).orientation;
    const conv = await converged("S15 context-menu rotate");
    await A.page.keyboard.press("Control+z");
    await waitIn(B, ([k, o]) => window.sharedcopper.collab.info(k).then((i) => i.orientation === o), [F.fp.kiid, o0]);

    // Right-click on empty canvas opens the Board menu
    const emptyPt = await ev(A, async () => {
      const st = document.getElementById("stage").getBoundingClientRect();
      for (const [fx, fy] of [[0.03, 0.05], [0.97, 0.05], [0.03, 0.95], [0.97, 0.95]]) {
        const p = { x: st.width * fx, y: st.height * fy };
        if (!(await window.sharedcopper.collab.view.hitTest(p.x, p.y))) return { x: st.left + p.x, y: st.top + p.y };
      }
      return null;
    });
    let boardMenuOk = false;
    if (emptyPt) {
      await A.page.mouse.click(emptyPt.x, emptyPt.y, { button: "right" });
      await waitIn(A, () => window.sharedcopper.collab.contextMenu.isOpen, null, 3000).catch(() => {});
      const boardLabels = await ev(A, () => window.sharedcopper.collab.contextMenu.menu.labels);
      boardMenuOk = boardLabels.includes("Add Footprint…") && boardLabels.includes("Zoom to Fit");
      await A.page.keyboard.press("Escape");
    }
    step({
      name: "S15 right-click context menu: selects & rotates item, shows board menu on empty space",
      ok: itemMenuOpen && itemLabels.includes("Properties…") && itemLabels.includes("Change Footprint…") &&
        ((rotated - o0 + 360) % 360) === 90 && boardMenuOk,
      itemMenuOpen, itemLabels: itemLabels.slice(0, 8), rotated, o0, boardMenuOk, ...conv,
    });
  }

  // ---- S16 universal properties inspector: pad, parent link, footprint X/Y & lock, multi-selection
  {
    await zoomF();
    await A.page.keyboard.press("Escape");
    await clickAt(A, F.pad);
    await selectionIs(A, [F.pad.kiid]);
    await waitIn(A, () => !document.getElementById("item-props").hidden, null, 3000).catch(() => {});
    const padShown = await ev(A, () => !document.getElementById("item-props").hidden && !document.getElementById("item-parent-row").hidden);
    // Click Parent footprint link -> switches selection to footprint and shows #props
    await A.page.click("#item-parent-btn");
    const parentSelected = await selectionIs(A, [F.fp.kiid]);
    await waitIn(A, () => !document.getElementById("props").hidden, null, 3000);
    await shot(A, "s16-inspector");

    // Lock via inspector button, unlock via L key
    await A.page.click("#prop-lock");
    await waitIn(B, (k) => window.sharedcopper.collab.info(k).then((i) => i.locked === true), F.fp.kiid);
    const locked = (await info(B, F.fp.kiid)).locked;
    await A.page.evaluate(() => document.activeElement?.blur());
    await A.page.keyboard.press("l");
    await waitIn(B, (k) => window.sharedcopper.collab.info(k).then((i) => i.locked === false), F.fp.kiid);
    const unlocked = !(await info(B, F.fp.kiid)).locked;

    // Multi-selection shows #multi-props (select field first, then Shift+click body, as S14)
    await clickAt(A, F.ref);
    await selectionIs(A, [F.ref.kiid]);
    await clickAt(A, F.body, ["Shift"]);
    const twoSelected = await selectionIs(A, [F.fp.kiid, F.ref.kiid]);
    await waitIn(A, () => !document.getElementById("multi-props").hidden, null, 3000).catch(() => {});
    const multiShown = await ev(A, () => !document.getElementById("multi-props").hidden && document.getElementById("multi-props-title").textContent.includes("2 items"));
    await A.page.keyboard.press("Escape");
    step({
      name: "S16 properties inspector: pad properties + parent link, lock/unlock, multi-selection summary",
      ok: padShown && parentSelected && locked && unlocked && twoSelected && multiShown,
      padShown, parentSelected, locked, unlocked, twoSelected, multiShown, ...(await converged("S16")),
    });
  }

  // ---- S19 groups: Ctrl+G, a click takes the group, a double click enters it, Esc leaves, the menu, undo
  if (F2) {
    await zoomF();
    await A.page.keyboard.press("Escape");
    await clickAt(A, F.body);
    await clickAt(A, F2.body, ["Shift"]);
    await selectionIs(A, [F.fp.kiid, F2.fp.kiid]);
    await A.page.keyboard.press("Control+g");
    await waitIn(A, () => window.sharedcopper.collab.tool.selectedItems[0]?.class === "PCB_GROUP", null, 8000).catch(() => {});
    const [g] = await sel(A);
    const made = await info(A, g);
    await waitIn(B, (k) => window.sharedcopper.collab.info(k).then((i) => i?.members === 2), g).catch(() => {});
    const seen = (await info(B, g))?.members === 2;
    await A.page.keyboard.press("Escape");
    await clickAt(A, F2.body);
    const asOne = await selectionIs(A, [g]);
    await shot(A, "s19-group");
    // Inside: the member on its own, and the note with the way out
    const q = await toClient(A, F.body);
    await A.page.mouse.dblclick(q.x, q.y);
    await inputSettled(A);
    await waitIn(A, () => window.sharedcopper.collab.tool.group, null, 5000).catch(() => {});
    await clickAt(A, F.body);
    const alone = await selectionIs(A, [F.fp.kiid]);
    const note = await A.page.locator(".group-hint").innerText();
    await shot(A, "s19-inside");
    await A.page.getByRole("button", { name: "Leave Group" }).click();
    const left = await selectionIs(A, [g]);
    const noteGone = await A.page.locator(".group-hint").isHidden();
    // The right click keeps the group, and its menu takes it apart
    await A.page.mouse.click(q.x, q.y, { button: "right" });
    await A.page.getByRole("menuitem", { name: "Grouping" }).click();
    await shot(A, "s19-menu");
    await A.page.getByRole("menuitem", { name: "Ungroup" }).click();
    const apart = await selectionIs(A, [F.fp.kiid, F2.fp.kiid]);
    const gone = !(await info(A, g));
    await A.page.keyboard.press("Control+z");
    await waitIn(A, (k) => window.sharedcopper.collab.info(k).then((i) => i?.members === 2), g).catch(() => {});
    const back = (await info(A, g))?.members === 2;
    await A.page.keyboard.press("Control+z");
    await A.page.keyboard.press("Escape");
    step({
      name: "S19 groups: Ctrl+G, select as one, enter and leave, ungroup from the menu, undo",
      ok: made?.class === "PCB_GROUP" && seen && asOne && alone && /Inside a group/.test(note) && left && noteGone && apart && gone && back,
      made: made?.class, seen, asOne, alone, note, left, noteGone, apart, gone, back, ...(await converged("S19")),
    });
  } else {
    step({ name: "S19 groups", ok: false, note: "no second footprint in view" });
  }

  // ---- S13 phone width
  {
    await A.page.setViewportSize({ width: 390, height: 844 });
    await A.page.click('.pane-tabs [data-pane="selection"]');
    const layout = await ev(A, () => {
      const panel = document.getElementById("selection-filter").getBoundingClientRect();
      return { scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth, panelRight: panel.right };
    });
    await zoomF();
    await A.page.keyboard.press("Escape");
    await longPress(A, F.pad);
    await waitIn(A, () => window.sharedcopper.collab.tool.menu.isOpen, null, 3000).catch(() => {});
    const fit = await ev(A, () => {
      const m = document.querySelector(".popup-menu")?.getBoundingClientRect();
      const st = document.getElementById("stage").getBoundingClientRect();
      return m ? { inside: m.left >= st.left - 1 && m.right <= st.right + 1 && m.top >= st.top - 1 && m.bottom <= st.bottom + 1, m: [m.left, m.top, m.right, m.bottom], st: [st.left, st.top, st.right, st.bottom] } : null;
    });
    await shot(A, "s13-phone-menu");
    await A.page.keyboard.press("Escape");
    step({ name: "S13 phone width: no sideways scroll, the filter wraps, the menu stays on the board",
      ok: layout.scrollW <= layout.clientW && layout.panelRight > 0 && layout.panelRight <= layout.clientW && !!fit?.inside, layout, fit });
    await A.page.setViewportSize({ width: 1400, height: 900 });
  }

  step({ name: "final convergence", ...(await converged("final")) });
} catch (e) {
  result.error = String(e.stack || e);
  console.error(result.error);
  for (const c of [A, B]) await shot(c, "error").catch(() => {});
}

for (const c of [A, B]) result[`console${c.name}`] = c.logs.filter((l) => /error|warn/i.test(l)).slice(-20);
result.serverLog = serverLog.join("").split("\n").slice(-10);
result.ok = !result.error && result.steps.every((s) => s.ok);
await writeFile(join(out, "results.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ok: result.ok, error: result.error, items: result.items, steps: result.steps.map((s) => [s.name, s.ok]) }));
await browser.close();
server.kill("SIGTERM");
process.exit(result.ok ? 0 : 1);
