// SPDX-License-Identifier: AGPL-3.0-or-later
// M11 c1 end to end: pcbnew's drawing tools on the board (app/src/collab/drawing.ts, drawing-bar.ts;
// core-harness/src/pcb_drawing.h), with the document server (data dir) and headless Chromium pages (Alice, Bob) on
// KiCad's complex_hierarchy board alone. The mouse and keys are the page's own (Playwright's mouse on the canvas).
//   D1 the toolbar's Draw menu lists pcbnew's tools with their keys; Draw Lines with the layer set to F.Silkscreen
//      from the hint card: two clicks and a third, Esc and Esc: two lines (two groups), in Bob's save; the tool ends
//   D2 while Alice's line is in progress Bob sees it (presence), and the hint card offers Delete Last Point
//   D3 Backspace after a committed line takes it back (Bob's save without it; Alice's undo stack as before)
//   D4 Ctrl+Shift+C with the pointer on the board: a circle from the pointer, one click; pcbnew selects it
//   D5 Draw Arcs in the Start, End, Midpoint mode (the hint card's Mode menu): three clicks, one arc for Bob
//   D6 Draw Polygons: four clicks and a double click: one polygon for Bob; the tool ends with it; undo removes it
//   D7 phone width (390 px, touch): the Draw menu and the hint card fit; taps draw a rectangle
//   M11 c2 (pcbnew's point editor, app/src/collab/point-edit.ts; core-harness/src/point_edit.h):
//   D8 a drawn line, clicked, shows its handles; its end dragged with the mouse is one group, as Bob sees it
//   D9 Esc during a handle drag puts the handle back (no group)
//   D10 pcbnew's Tune Length of a Single Track (7 with the pointer on a track): the card names its net; a click and
//      the pointer along the track show the length; Length Tuning Settings (Ctrl+L) sets a target 2 mm longer, and
//      the card reads tuned; the second click commits one tuning pattern, in Bob's save; undo removes it
//   M11 c3 (texts, text boxes and tables; app/src/collab/text-dialog.ts; core-harness/src/text_properties.h):
//   D11 Alt+Shift+T (browsers keep pcbnew's Ctrl+Shift+T) at the pointer opens Text Properties; after OK the text
//       follows the pointer and a click places it: one group, the text in Bob's save; pcbnew selects it
//   D12 E on the selected text opens its Text Properties; a new height is one group, as Bob sees it
//   D13 Draw Text Boxes: two clicks, then Text Box Properties (text, a border): one text box for Bob
//   D14 Draw Tables: a click, the pointer sizes it, a click, then Table Properties (a cell's text): one table
//   M11 c4 (dimensions; app/src/collab/dimension-dialog.ts; core-harness/src/dimension_properties.h):
//   D15 the Draw menu lists pcbnew's five dimension tools; Draw Aligned Dimensions: start, end and height clicks make
//       one dimension (one group) for Bob; pcbnew selects it
//   D16 E on it opens Dimension Properties, whose preview follows a new prefix; OK is one group, in Bob's save
//   D17 its end dragged with pcbnew's point editor is one group, as Bob sees it
//   D18 Draw Leaders: two clicks, then the leader's Dimension Properties (its text): two groups (pcbnew commits the
//       leader before its dialog), the text in Bob's save
//   M11 c5 (reference images; app/src/collab/image-dialog.ts; core-harness/src/reference_image_properties.h):
//   D19 Place Reference Images: a click opens the file picker; the chosen PNG follows the pointer and the next click
//       places it: one group, the image in Bob's save; pcbnew selects it
//   D20 E on it opens Reference Image Properties: a scale of 2 doubles Width and Height; with Invert Colors, OK is one
//       group, and Bob sees the image twice as wide
//   D20b its right-click menu's Convert to Outlines…: the preview follows Invert colors; Convert is one group: a group of
//       filled shapes on the image's layer, selected, in the image's place in Bob's save; undo brings the image back
//   D21 Import Graphics (the Draw menu's): a DXF chosen in its dialog is read in this browser (its size shows);
//       after OK the graphics follow the pointer and a click places them: one group (a group of the lines and the
//       circle), as Bob sees it
//   D22 Import Graphics with Place at (50, 40) mm: placed at once, one group, the first line at (50, 40) in Bob's save
//   D22b Import Graphics of an image: the preview follows the threshold (a grey square goes white below it); with the
//       ratio unlocked, a height of its own; OK places what is black, as Bob sees it
//   D23 a footprint's right-click menu: Copy Courtyard to Edge.Cuts is one group; Bob sees more Edge.Cuts shapes
//
//   node pcb-drawing.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                        --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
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
const port = Number(opt("port", "8793"));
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
/** The page's drawing tool has handled everything sent so far. */
const idle = (p) => ev(p, () => window.sharedcopper.collab.drawing.idle());
/** How many of each graphic the board's file has (gr_line, gr_arc, gr_circle, gr_poly, gr_rect). */
const graphics = async (p) => {
  const text = await ev(p, () => window.sharedcopper.collab.boardText());
  const count = (kind) => (text.match(new RegExp(`\\(${kind}\\b`, "g")) ?? []).length;
  return {
    line: count("gr_line"),
    arc: count("gr_arc"),
    circle: count("gr_circle"),
    poly: count("gr_poly"),
    rect: count("gr_rect"),
    text: count("gr_text"),
    textBox: count("gr_text_box"),
    table: count("table"),
    dimension: count("dimension"),
    leader: (text.match(/\(type leader\)/g) ?? []).length,
    image: count("image"),
    group: count("group"),
  };
};
/** The CSS point (page coordinates) of world point @a w on the canvas. */
const at = (p, w) =>
  ev(p, (q) => {
    const v = window.sharedcopper.collab.view;
    const c = v.worldToCss(q.x, q.y);
    const r = v.canvas.getBoundingClientRect();
    return { x: r.left + c.x, y: r.top + c.y };
  }, w);
/**
 * Shift held: pcbnew does not snap to the board's own items (the demo is dense), so each point is the one
 * clicked, on the grid.
 */
async function shifted(p, fn) {
  await p.page.keyboard.down("Shift");
  try {
    await fn();
  } finally {
    await p.page.keyboard.up("Shift");
  }
}
async function clickAt(p, w) {
  const q = await at(p, w);
  await shifted(p, async () => {
    await p.page.mouse.move(q.x, q.y);
    await p.page.mouse.click(q.x, q.y);
  });
}
async function moveTo(p, w) {
  const q = await at(p, w);
  await shifted(p, () => p.page.mouse.move(q.x, q.y, { steps: 3 }));
}
async function key(p, k) {
  await p.page.keyboard.press(k);
}
/** Choose @a label (its start) in the open menu. */
async function chooseMenu(p, label) {
  await p.page.locator(`.popup-menu [role="menuitem"][data-label^="${label}"]`).first().click();
}

try {
  const f = new FormData();
  f.append("pcb", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pcb`))]), `${BOARD}.kicad_pcb`);
  f.append("pro", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
  f.append("title", "Drawing");
  f.append("by", "Alice");
  f.set("org", TEST_ORG);
  const r = await fetch(`${base}/api/boards`, { method: "POST", body: f });
  const board = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(board)}`);
  const alice = await open("Alice", board.url);
  const bob = await open("Bob", board.url);
  // An area of the board near the middle of Alice's canvas, on the grid (1 mm)
  const mid = await ev(alice, () => {
    const v = window.sharedcopper.collab.view;
    const r = v.canvas.getBoundingClientRect();
    const w = v.worldAt(r.width / 2, r.height / 2);
    return { x: Math.round(w.x / 1e6) * 1e6, y: Math.round(w.y / 1e6) * 1e6 };
  });
  const pt = (dx, dy) => ({ x: mid.x + dx * 1e6, y: mid.y + dy * 1e6 });
  const before = await graphics(bob);

  // D1
  {
    await alice.page.locator("#tool-draw").click();
    const labels = await ev(alice, () => window.sharedcopper.collab.drawMenu.labels);
    await chooseMenu(alice, "Draw Lines");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "line", null, { timeout: 30000 });
    await alice.page.locator(".board-draw-hint button", { hasText: "Layer:" }).click();
    await chooseMenu(alice, "F.Silkscreen");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.layerName === "F.Silkscreen", null, { timeout: 30000 });
    const s0 = await seqOf(alice);
    await clickAt(alice, pt(-10, -6));
    await moveTo(alice, pt(-4, -6));
    await clickAt(alice, pt(-4, -6));
    await moveTo(alice, pt(-4, 0));
    await clickAt(alice, pt(-4, 0));
    await idle(alice);
    await key(alice, "Escape");
    await key(alice, "Escape");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "", null, { timeout: 30000 });
    await settled([alice, bob]);
    const s1 = await seqOf(alice);
    const after = await graphics(bob);
    const pressed = await alice.page.locator("#tool-select").getAttribute("aria-pressed");
    await alice.page.screenshot({ path: join(out, "lines.png") });
    step({
      name: "D1 Draw menu: Draw Lines on F.Silkscreen, two segments, two groups in Bob's save; Esc twice ends the tool",
      ...checked({
        menu: ["Draw Lines", "Draw Arcs", "Draw Rectangles", "Draw Circles", "Draw Polygons", "Draw Bezier Curve"].every((l) => labels.some((x) => x.startsWith(l))),
        groups: (await editsSince(alice, s0, s1)) === 2,
        lines: after.line - before.line === 2,
        selectTool: pressed === "true",
      }),
      labels,
      before,
      after,
      groups: s1 - s0,
    });
  }

  // D2, D3
  {
    await ev(alice, () => window.sharedcopper.collab.startDrawing("line"));
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "line", null, { timeout: 30000 });
    const undoDepth = await ev(alice, () => window.sharedcopper.collab.session.canUndo);
    const g0 = await graphics(bob);
    await clickAt(alice, pt(2, -6));
    await moveTo(alice, pt(7, -6));
    await clickAt(alice, pt(7, -6));
    await moveTo(alice, pt(7, -2));
    await idle(alice);
    await settled([alice, bob]);
    const mid1 = await graphics(bob);
    // Bob sees Alice's next segment following her pointer
    await bob.page.waitForFunction(
      () => [...window.sharedcopper.collab.session.peers.values()].some((p) => p.presence?.shape?.lines?.length),
      null,
      { timeout: 30000 },
    );
    const undoShown = await alice.page.locator(".board-draw-hint button", { hasText: "Delete Last Point" }).isVisible();
    step({
      name: "D2 a line in progress: Bob sees it (presence); the hint card offers Delete Last Point",
      ...checked({ committed: mid1.line - g0.line === 1, presence: true, undoShown }),
      mid1,
    });
    await key(alice, "Backspace");
    await idle(alice);
    await settled([alice, bob]);
    const mid2 = await graphics(bob);
    await key(alice, "Escape");
    await key(alice, "Escape");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "", null, { timeout: 30000 });
    await settled([alice, bob]);
    const presenceGone = await ev(bob, () => [...window.sharedcopper.collab.session.peers.values()].every((p) => !p.presence?.shape));
    step({
      name: "D3 Backspace after a committed line takes it back for everyone; the undo stack is as before",
      ...checked({
        takenBack: mid2.line === g0.line,
        undo: (await ev(alice, () => window.sharedcopper.collab.session.canUndo)) === undoDepth,
        presenceGone,
      }),
      mid2,
    });
  }

  // D4
  {
    const g0 = await graphics(bob);
    await moveTo(alice, pt(12, -4));
    await alice.page.keyboard.press("Control+Shift+C");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.inProgress, null, { timeout: 30000 });
    await clickAt(alice, pt(15, -4));
    await idle(alice);
    await settled([alice, bob]);
    const g1 = await graphics(bob);
    const selected = await ev(alice, () => window.sharedcopper.collab.tool.selection.length);
    await key(alice, "Escape");
    await alice.page.screenshot({ path: join(out, "circle.png") });
    step({ name: "D4 Ctrl+Shift+C at the pointer: one click makes a circle there; pcbnew selects it", ...checked({ circle: g1.circle - g0.circle === 1, selected: selected === 1 }), g1 });
  }

  // D5
  {
    const g0 = await graphics(bob);
    await ev(alice, () => window.sharedcopper.collab.startDrawing("arc"));
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "arc", null, { timeout: 30000 });
    await alice.page.locator(".board-draw-hint button", { hasText: "Mode:" }).click();
    await chooseMenu(alice, "Start, End, Midpoint");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.arcMode === "startEndMid", null, { timeout: 30000 });
    const s0 = await seqOf(alice);
    await clickAt(alice, pt(2, 4));
    await clickAt(alice, pt(10, 4));
    await moveTo(alice, pt(6, 7));
    await clickAt(alice, pt(6, 7));
    await idle(alice);
    await key(alice, "Escape");
    await key(alice, "Escape");
    await settled([alice, bob]);
    const g1 = await graphics(bob);
    step({ name: "D5 Draw Arcs, Start, End, Midpoint (the Mode menu): three clicks, one arc in one group", ...checked({ arc: g1.arc - g0.arc === 1, one: (await editsSince(alice, s0)) === 1 }), g1 });
  }

  // D6
  {
    const g0 = await graphics(bob);
    await ev(alice, () => window.sharedcopper.collab.startDrawing("polygon"));
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "polygon", null, { timeout: 30000 });
    await clickAt(alice, pt(-10, 4));
    await clickAt(alice, pt(-4, 4));
    await clickAt(alice, pt(-4, 9));
    const q = await at(alice, pt(-10, 9));
    await shifted(alice, async () => {
      await alice.page.mouse.move(q.x, q.y);
      await alice.page.mouse.dblclick(q.x, q.y);
    });
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "", null, { timeout: 30000 });
    await settled([alice, bob]);
    const g1 = await graphics(bob);
    await alice.page.screenshot({ path: join(out, "polygon.png") });
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await settled([alice, bob]);
    const g2 = await graphics(bob);
    step({
      name: "D6 Draw Polygons: four corners and a double click, one polygon for Bob; the tool ends; undo removes it",
      ...checked({ poly: g1.poly - g0.poly === 1, undone: g2.poly === g0.poly }),
      g1,
      g2,
    });
  }

  // D8, D9 (M11 c2): pcbnew's point editor on a drawn line
  {
    await ev(alice, () => window.sharedcopper.collab.startDrawing("line"));
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "line", null, { timeout: 30000 });
    await clickAt(alice, pt(20, -6));
    await clickAt(alice, pt(26, -6));
    await idle(alice);
    await key(alice, "Escape");
    await key(alice, "Escape");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "", null, { timeout: 30000 });
    await settled([alice, bob]);
    // A click on the line selects it; its handles show
    await clickAt(alice, pt(23, -6));
    await alice.page.waitForFunction(() => window.sharedcopper.collab.pointEditor.state.active, null, { timeout: 30000 });
    const kiid = await ev(alice, () => window.sharedcopper.collab.tool.selection[0]);
    const handles = await ev(alice, () => window.sharedcopper.collab.pointEditor.state.points.length);
    await moveTo(alice, pt(26, -6));
    await ev(alice, () => window.sharedcopper.collab.pointEditor.idle());
    const hovered = await ev(alice, () => window.sharedcopper.collab.pointEditor.hovered);
    const s0 = await seqOf(alice);
    const from = await at(alice, pt(26, -6));
    // (at any angle: the line angles are the drawing tools')
    const to = await at(alice, pt(28, -3));
    await shifted(alice, async () => {
      await alice.page.mouse.down();
      await alice.page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
      await alice.page.mouse.move(to.x, to.y, { steps: 4 });
      await alice.page.mouse.up();
    });
    await ev(alice, () => window.sharedcopper.collab.pointEditor.idle());
    await settled([alice, bob]);
    const info = await ev(bob, (k) => window.sharedcopper.collab.info(k), kiid);
    const [bx, by, bw, bh] = info?.bbox ?? [0, 0, 0, 0];
    const end = { x: bx + bw, y: by + bh };
    const near = (a, b) => Math.abs(a - b) < 0.2e6;
    await alice.page.screenshot({ path: join(out, "point-edit.png") });
    step({
      name: "D8 a selected line shows pcbnew's handles; its end dragged to a new point is one group, as Bob sees it",
      ...checked({
        handles: handles >= 2,
        hovered,
        one: (await editsSince(alice, s0)) === 1,
        moved: near(end.x, pt(28, -3).x) && near(end.y, pt(28, -3).y),
      }),
      handles,
      bbox: info?.bbox,
      constraints: (await ev(bob, () => window.sharedcopper.collab.boardText())).match(/\(constraint[\s\S]{0,300}/)?.[0],
    });

    // D9: Esc during a drag puts the handle back
    await moveTo(alice, pt(20, -6));
    await ev(alice, () => window.sharedcopper.collab.pointEditor.idle());
    const s1 = await seqOf(alice);
    const a0 = await at(alice, pt(20, -6));
    const a1 = await at(alice, pt(18, -9));
    await shifted(alice, async () => {
      await alice.page.mouse.down();
      await alice.page.mouse.move(a1.x, a1.y, { steps: 5 });
    });
    await ev(alice, () => window.sharedcopper.collab.pointEditor.idle());
    await key(alice, "Escape");
    await alice.page.mouse.up();
    await ev(alice, () => window.sharedcopper.collab.pointEditor.idle());
    await settled([alice, bob]);
    const back = await ev(alice, (k) => window.sharedcopper.collab.info(k), kiid);
    step({
      name: "D9 Esc during a handle drag puts it back: no group",
      ...checked({ none: (await seqOf(alice)) === s1, back: near(back?.bbox?.[0] ?? 0, pt(20, -6).x) }),
      bbox: back?.bbox,
      a0,
    });
  }

  // D10 length tuning: the longest straight track on Alice's canvas with room beside its second half (no other
  // net's track within 1.2 mm on its layer) for meanders
  {
    const seg = await ev(alice, async () => {
      const v = window.sharedcopper.collab.view;
      const r = v.canvas.getBoundingClientRect();
      const inView = (x, y) => {
        const c = v.worldToCss(x, y);
        return c && c.x > 40 && c.y > 40 && c.x < r.width - 40 && c.y < r.height - 120;
      };
      {
        const text = await window.sharedcopper.collab.boardText();
        const all = [];
        for (const m of text.matchAll(/\n\t\(segment\n([\s\S]*?)\n\t\)/g)) {
          const s = /\(start ([-\d.]+) ([-\d.]+)\)/.exec(m[1]), e = /\(end ([-\d.]+) ([-\d.]+)\)/.exec(m[1]);
          const layer = /\(layer "([^"]+)"\)/.exec(m[1])?.[1], net = /\(net ([^)]+)\)/.exec(m[1])?.[1];
          if (!s || !e) continue;
          const a = { x: +s[1] * 1e6, y: +s[2] * 1e6 }, z = { x: +e[1] * 1e6, y: +e[2] * 1e6 };
          all.push({ a, z, len: Math.hypot(z.x - a.x, z.y - a.y), layer, net });
        }
        const distPtSeg = (p, a, z) => {
          const dx = z.x - a.x, dy = z.y - a.y, l2 = dx * dx + dy * dy;
          const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
          return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
        };
        const along = (g, t) => ({ x: g.a.x + (g.z.x - g.a.x) * t, y: g.a.y + (g.z.y - g.a.y) * t });
        const roomy = (g) => {
          const p = along(g, 0.45), q = along(g, 0.97);
          return all.every((o) => o.layer !== g.layer || o.net === g.net ||
            Math.min(distPtSeg(p, o.a, o.z), distPtSeg(q, o.a, o.z), distPtSeg(o.a, p, q), distPtSeg(o.z, p, q)) > 1.2e6);
        };
        return all.filter((g) => inView(g.a.x, g.a.y) && inView(g.z.x, g.z.y) && roomy(g)).sort((p, q) => q.len - p.len)[0] ?? null;
      }
    });
    const along = (t, side = 0) => {
      const dx = (seg.z.x - seg.a.x) / seg.len, dy = (seg.z.y - seg.a.y) / seg.len;
      return { x: seg.a.x + dx * seg.len * t - dy * side, y: seg.a.y + dy * seg.len * t + dx * side };
    };
    const patterns = async (p) => ((await ev(p, () => window.sharedcopper.collab.boardText())).match(/\(type "?tuning_pattern"?\)/g) ?? []).length;
    const n0 = await patterns(bob);
    // 7 with the pointer on the track (at its middle: pcbnew picks the candidate whose center is nearest)
    let q = await at(alice, along(0.5));
    await alice.page.mouse.move(q.x, q.y);
    await key(alice, "7");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tuning?.picked, null, { timeout: 30000 });
    const picked = await alice.page.locator(".board-draw-hint .draw-hint-status").textContent();
    await alice.page.mouse.click(q.x, q.y);
    // (the app holds a click until it is not a double click: the pointer moves on once the pattern is started)
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tuning?.placing, null, { timeout: 30000 });
    q = await at(alice, along(0.6));
    await alice.page.mouse.move(q.x, q.y);
    await idle(alice);
    await alice.page.waitForFunction(() => typeof window.sharedcopper.collab.drawing.state.tuning?.length === "number", null, { timeout: 30000 });
    const length = await ev(alice, () => window.sharedcopper.collab.drawing.state.tuning.length);
    // Length Tuning Settings: a target 2 mm longer, the rules overridden
    await key(alice, "Control+l");
    const dialog = alice.page.locator("#tuning-settings-dialog");
    await dialog.waitFor({ state: "visible", timeout: 30000 });
    const mm = (nm) => String(+(nm / 1e6).toFixed(4));
    if ((await dialog.locator('[role="switch"]', { hasText: "No target" }).getAttribute("aria-checked")) === "true")
      await dialog.locator('[role="switch"]', { hasText: "No target" }).click();
    await dialog.getByLabel("Minimum", { exact: true }).fill(mm(length + 1.6e6));
    await dialog.getByLabel("Optimum", { exact: true }).fill(mm(length + 2e6));
    await dialog.getByLabel("Maximum", { exact: true }).fill(mm(length + 2.4e6));
    if ((await dialog.locator('[role="switch"]', { hasText: "Override custom rules" }).getAttribute("aria-checked")) !== "true")
      await dialog.locator('[role="switch"]', { hasText: "Override custom rules" }).click();
    await dialog.locator("button[type=submit]").click();
    await dialog.waitFor({ state: "hidden", timeout: 30000 });
    q = await at(alice, along(0.95, 0.3e6));
    await alice.page.mouse.move(q.x, q.y, { steps: 4 });
    await idle(alice);
    const tuned = await alice.page
      .waitForFunction(() => window.sharedcopper.collab.drawing.state.tuning?.status === "tuned", null, { timeout: 30000 })
      .then(() => true, () => false);
    const status = await alice.page.locator(".board-draw-hint .draw-hint-status").textContent();
    await alice.page.screenshot({ path: join(out, "tuning.png") });
    await alice.page.mouse.click(q.x, q.y);
    await idle(alice);
    await settled([alice, bob]);
    const n1 = await patterns(bob);
    await key(alice, "Escape");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "", null, { timeout: 30000 });
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await settled([alice, bob]);
    const n2 = await patterns(bob);
    step({
      name: "D10 Tune Length (7): picked, a target 2 mm longer from Length Tuning Settings, tuned; one pattern for Bob; undo removes it",
      ...checked({ seg: !!seg && seg.len > 4e6, picked: !!picked, tuned, status: /tuned/.test(status ?? ""), added: n1 - n0 === 1, undone: n2 === n0 }),
      seg,
      length,
      picked,
      status,
      n: [n0, n1, n2],
    });
  }

  // D11-D14 (M11 c3): texts, text boxes and tables with their dialogs
  {
    const g0 = await graphics(bob);
    await moveTo(alice, pt(-10, 13));
    await alice.page.keyboard.press("Alt+Shift+T");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.textDialog.kind === "text", null, { timeout: 30000 });
    const title = await alice.page.locator("#text-props-title").textContent();
    await alice.page.locator("#text-props .tp-text").fill("Hello SharedCopper");
    await alice.page.locator("#text-props button[type=submit]").click();
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.inProgress, null, { timeout: 30000 });
    const s0 = await seqOf(alice);
    await moveTo(alice, pt(-8, 14));
    await clickAt(alice, pt(-8, 14));
    await idle(alice);
    await settled([alice, bob]);
    const g1 = await graphics(bob);
    const saved = await ev(bob, () => window.sharedcopper.collab.boardText());
    const selected = await ev(alice, () => window.sharedcopper.collab.tool.selection.length);
    await alice.page.screenshot({ path: join(out, "text.png") });
    step({
      name: "D11 Alt+Shift+T: Text Properties first, then the text follows the pointer; a click places it (one group)",
      ...checked({
        title: title === "Text Properties",
        one: (await editsSince(alice, s0)) === 1,
        text: g1.text - g0.text === 1 && saved.includes("Hello SharedCopper"),
        selected: selected === 1,
      }),
      title,
      g1,
    });
    await key(alice, "Escape");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "", null, { timeout: 30000 });

    // D12: Properties (E) on the text pcbnew selected
    await ev(alice, () => window.sharedcopper.collab.tool.refresh());
    await alice.page.keyboard.press("e");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.textDialog.kind === "text", null, { timeout: 30000 });
    const shownText = await alice.page.locator("#text-props .tp-text").inputValue();
    // (a height the text doesn't have: D11's text on B.Cu is already 2 mm high)
    await alice.page.locator('#text-props input[data-control="height"]').fill("2.5");
    const s1 = await seqOf(alice);
    await alice.page.locator("#text-props button[type=submit]").click();
    await alice.page.waitForFunction(() => !window.sharedcopper.collab.textDialog.shown, null, { timeout: 30000 });
    await settled([alice, bob]);
    const saved2 = await ev(bob, () => window.sharedcopper.collab.boardText());
    step({
      name: "D12 E on the text: its Text Properties; a new height is one group, in Bob's save",
      ...checked({ shown: shownText === "Hello SharedCopper", one: (await editsSince(alice, s1)) === 1, height: /"Hello SharedCopper"[\s\S]*?\(size ([\d.]+) /.exec(saved2)?.[1] === "2.5" }),
      shownText,
    });

    // D13: a text box
    await ev(alice, () => window.sharedcopper.collab.startDrawing("textBox"));
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "textBox", null, { timeout: 30000 });
    await clickAt(alice, pt(2, 12));
    await moveTo(alice, pt(12, 16));
    await clickAt(alice, pt(12, 16));
    await alice.page.waitForFunction(() => window.sharedcopper.collab.textDialog.kind === "textbox", null, { timeout: 30000 });
    await alice.page.locator("#text-props .tp-text").fill("A text box\nwith two lines");
    await alice.page.locator('#text-props button[data-control="border"]').click();
    const s2 = await seqOf(alice);
    await alice.page.locator("#text-props button[type=submit]").click();
    await alice.page.waitForFunction(() => !window.sharedcopper.collab.textDialog.shown, null, { timeout: 30000 });
    await idle(alice);
    await settled([alice, bob]);
    const g2 = await graphics(bob);
    // Esc with nothing in progress ends the tool, and the page goes back to selecting: wait for it before the next tool
    await key(alice, "Escape");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "", null, { timeout: 30000 });
    await idle(alice);
    step({
      name: "D13 Draw Text Boxes: two clicks, Text Box Properties (text, border), one text box for Bob",
      ...checked({ one: (await editsSince(alice, s2)) === 1, box: g2.textBox - g1.textBox === 1 }),
      g2,
    });

    // D14: a table
    await ev(alice, () => window.sharedcopper.collab.startDrawing("table"));
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "table", null, { timeout: 30000 });
    // pcbnew sizes a table in whole cells of 15 by 3 of the layer's text size (the board's: 1 mm on silkscreen, 2 mm
    // on copper): on F.Silkscreen 50 by 9 mm makes three by three
    await alice.page.locator(".board-draw-hint button", { hasText: "Layer:" }).click();
    await chooseMenu(alice, "F.Silkscreen");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.layerName === "F.Silkscreen", null, { timeout: 30000 });
    await clickAt(alice, pt(-10, 8));
    // (the app holds a click until it is not a double click: wait for the table to start before moving)
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.inProgress, null, { timeout: 30000 });
    await moveTo(alice, pt(15, 12));
    await moveTo(alice, pt(40, 17));
    await clickAt(alice, pt(40, 17));
    await alice.page.waitForFunction(() => window.sharedcopper.collab.textDialog.kind === "table", null, { timeout: 30000 });
    const cells = await alice.page.locator("#text-props .tp-cells textarea").count();
    await alice.page.locator('#text-props .tp-cells textarea[data-row="0"][data-col="0"]').fill("Ref");
    const s3 = await seqOf(alice);
    await alice.page.locator("#text-props button[type=submit]").click();
    await alice.page.waitForFunction(() => !window.sharedcopper.collab.textDialog.shown, null, { timeout: 30000 });
    await idle(alice);
    await settled([alice, bob]);
    const g3 = await graphics(bob);
    const saved3 = await ev(bob, () => window.sharedcopper.collab.boardText());
    await alice.page.screenshot({ path: join(out, "table.png") });
    await key(alice, "Escape");
    step({
      name: "D14 Draw Tables: a click, the pointer sizes it, a click, Table Properties (a cell's text): one table for Bob",
      ...checked({ cells: cells >= 2, one: (await editsSince(alice, s3)) === 1, table: g3.table - g2.table === 1 && saved3.includes('"Ref"') }),
      cells,
      g3,
    });
  }

  // M11 c4: dimensions, below the table
  {
    // D15: Draw Aligned Dimensions from the Draw menu: start, end, height
    const g0 = await graphics(bob);
    await alice.page.locator("#tool-draw").click();
    const labels = await ev(alice, () => window.sharedcopper.collab.drawMenu.labels);
    await chooseMenu(alice, "Draw Aligned Dimensions");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "alignedDimension", null, { timeout: 30000 });
    const s0 = await seqOf(alice);
    await clickAt(alice, pt(-20, 28));
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.inProgress, null, { timeout: 30000 });
    // (quick clicks: the pointer is on its way to the height before the end's click is handled)
    await clickAt(alice, pt(-4, 28));
    await clickAt(alice, pt(-12, 24));
    await idle(alice);
    await settled([alice, bob]);
    const g1 = await graphics(bob);
    const selection = await ev(alice, () => window.sharedcopper.collab.tool.selection.slice());
    const box = selection.length === 1 ? (await ev(alice, (k) => window.sharedcopper.collab.info(k), selection[0])).bbox : null;
    await alice.page.screenshot({ path: join(out, "dimension.png") });
    step({
      name: "D15 Draw Aligned Dimensions: start, end and height clicks, one dimension in one group for Bob; pcbnew selects it",
      ...checked({
        menu: ["Draw Aligned Dimensions", "Draw Orthogonal Dimensions", "Draw Center Dimensions", "Draw Radial Dimensions", "Draw Leaders"].every((l) =>
          labels.some((x) => x.startsWith(l)),
        ),
        one: (await editsSince(alice, s0)) === 1,
        dimension: g1.dimension - g0.dimension === 1,
        selected: selection.length === 1,
        "between the points clicked": !!box && box[2] > 15.9e6,
      }),
      g1,
      box,
    });
    await key(alice, "Escape");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "", null, { timeout: 30000 });

    // D16: E on it opens Dimension Properties; a prefix is one group, in Bob's save
    await ev(alice, () => window.sharedcopper.collab.tool.refresh());
    await alice.page.keyboard.press("e");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.dimensionDialog.shown, null, { timeout: 30000 });
    const type = await ev(alice, () => window.sharedcopper.collab.dimensionDialog.type);
    const title = await alice.page.locator("#dim-props-title").textContent();
    await alice.page.locator('#dim-props input[data-control="prefix"]').fill("L=");
    await alice.page.waitForFunction(() => (window.sharedcopper.collab.dimensionDialog.preview ?? "").startsWith("L="), null, { timeout: 30000 });
    const preview = await ev(alice, () => window.sharedcopper.collab.dimensionDialog.preview);
    const s1 = await seqOf(alice);
    await alice.page.locator("#dim-props button[type=submit]").click();
    await alice.page.waitForFunction(() => !window.sharedcopper.collab.dimensionDialog.shown, null, { timeout: 30000 });
    await settled([alice, bob]);
    const saved = await ev(bob, () => window.sharedcopper.collab.boardText());
    await alice.page.screenshot({ path: join(out, "dimension-props.png") });
    step({
      name: "D16 E on the dimension: Dimension Properties with a live preview; a prefix is one group, in Bob's save",
      ...checked({ type: type === "aligned", title: title === "Dimension Properties", one: (await editsSince(alice, s1)) === 1, prefix: saved.includes('(prefix "L=")') }),
      type,
      title,
      preview,
    });

    // D17: the dimension's end (the measured point, not the dimension line's) dragged with pcbnew's point editor
    await alice.page.waitForFunction(() => window.sharedcopper.collab.pointEditor.state.active, null, { timeout: 30000 });
    const kiid = await ev(alice, () => window.sharedcopper.collab.tool.selection[0]);
    const before = await ev(alice, (k) => window.sharedcopper.collab.info(k), kiid);
    await moveTo(alice, pt(-4, 28));
    await ev(alice, () => window.sharedcopper.collab.pointEditor.idle());
    const hovered = await ev(alice, () => window.sharedcopper.collab.pointEditor.hovered);
    const s2 = await seqOf(alice);
    const from = await at(alice, pt(-4, 28));
    const to = await at(alice, pt(2, 28));
    await shifted(alice, async () => {
      await alice.page.mouse.down();
      await alice.page.mouse.move((from.x + to.x) / 2, from.y, { steps: 4 });
      await alice.page.mouse.move(to.x, to.y, { steps: 4 });
      await alice.page.mouse.up();
    });
    await ev(alice, () => window.sharedcopper.collab.pointEditor.idle());
    await settled([alice, bob]);
    const after = await ev(bob, (k) => window.sharedcopper.collab.info(k), kiid);
    const wider = (after?.bbox?.[2] ?? 0) - (before?.bbox?.[2] ?? 0);
    await alice.page.screenshot({ path: join(out, "dimension-edit.png") });
    step({
      name: "D17 the dimension's handles: its end dragged 6 mm is one group, as Bob sees it",
      ...checked({ hovered, one: (await editsSince(alice, s2)) === 1, moved: Math.abs(wider - 6e6) < 0.3e6 }),
      before: before?.bbox,
      after: after?.bbox,
    });
    await key(alice, "Escape");

    // D18: Draw Leaders: two clicks, then the leader's Dimension Properties (its text): two groups, as pcbnew commits
    // the leader before its dialog
    await ev(alice, () => window.sharedcopper.collab.startDrawing("leader"));
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "leader", null, { timeout: 30000 });
    const s3 = await seqOf(alice);
    await clickAt(alice, pt(10, 36));
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.inProgress, null, { timeout: 30000 });
    await moveTo(alice, pt(18, 30));
    await clickAt(alice, pt(18, 30));
    await alice.page.waitForFunction(() => window.sharedcopper.collab.dimensionDialog.shown, null, { timeout: 30000 });
    const leaderType = await ev(alice, () => window.sharedcopper.collab.dimensionDialog.type);
    await alice.page.locator('#dim-props input[data-control="value"]').fill("Shared leader");
    await alice.page.locator("#dim-props button[type=submit]").click();
    await alice.page.waitForFunction(() => !window.sharedcopper.collab.dimensionDialog.shown, null, { timeout: 30000 });
    await idle(alice);
    await settled([alice, bob]);
    const g2 = await graphics(bob);
    const saved2 = await ev(bob, () => window.sharedcopper.collab.boardText());
    await alice.page.screenshot({ path: join(out, "leader.png") });
    await key(alice, "Escape");
    await key(alice, "Escape");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "", null, { timeout: 30000 });
    step({
      name: "D18 Draw Leaders: two clicks, then its Dimension Properties (text): the leader and its text, two groups for Bob",
      ...checked({
        type: leaderType === "leader",
        two: (await editsSince(alice, s3)) === 2,
        leader: g2.leader - g1.leader === 1 && saved2.includes('"Shared leader"'),
      }),
      leaderType,
      g2,
    });
  }

  // M11 c5: a reference image, right of the leader
  {
    // D19: Place Reference Images: a click asks for the file; the image follows the pointer; a click places it
    // (a 24 x 16 px checkerboard PNG)
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAJUlEQVR42mP4jwROaGjAEaniDMPYIEo0I4sPZ4NG09FoOqKCQQDTVA/uj1/8ogAAAABJRU5ErkJggg==", "base64");
    const g0 = await graphics(bob);
    await ev(alice, () => window.sharedcopper.collab.startDrawing("image"));
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "image", null, { timeout: 30000 });
    const s0 = await seqOf(alice);
    const chooser = alice.page.waitForEvent("filechooser", { timeout: 30000 });
    await clickAt(alice, pt(30, 32));
    await (await chooser).setFiles({ name: "checker.png", mimeType: "image/png", buffer: png });
    await alice.page.waitForFunction(() => !window.sharedcopper.collab.drawing.pickingImage && window.sharedcopper.collab.drawing.state.inProgress, null, { timeout: 30000 });
    await idle(alice);
    await moveTo(alice, pt(32, 34));
    await idle(alice);
    await clickAt(alice, pt(32, 34));
    await idle(alice);
    await settled([alice, bob]);
    const g1 = await graphics(bob);
    const selection = await ev(alice, () => window.sharedcopper.collab.tool.selection.slice());
    await alice.page.screenshot({ path: join(out, "image.png") });
    step({
      name: "D19 Place Reference Images: a click picks the file, the image follows the pointer, a click places it: one group for Bob; pcbnew selects it",
      ...checked({ one: (await editsSince(alice, s0)) === 1, image: g1.image - g0.image === 1, selected: selection.length === 1 }),
      g1,
    });
    await key(alice, "Escape");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "", null, { timeout: 30000 });

    // D20: E on it opens Reference Image Properties: Scale 2 doubles Width and Height; Invert Colors; OK is one group
    await ev(alice, () => window.sharedcopper.collab.tool.refresh());
    const kiid = await ev(alice, () => window.sharedcopper.collab.tool.selection[0]);
    const before = await ev(bob, (k) => window.sharedcopper.collab.info(k), kiid);
    await alice.page.keyboard.press("e");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.imageDialog.shown, null, { timeout: 30000 });
    const title = await alice.page.locator("#image-props-title").textContent();
    const width0 = Number(await alice.page.locator('#image-props input[data-control="width"]').inputValue());
    await alice.page.locator('#image-props input[data-control="scale"]').fill("2");
    const width1 = Number(await alice.page.locator('#image-props input[data-control="width"]').inputValue());
    await alice.page.locator("#image-props button", { hasText: "Invert Colors" }).click();
    const s1 = await seqOf(alice);
    await alice.page.locator("#image-props button[type=submit]").click();
    await alice.page.waitForFunction(() => !window.sharedcopper.collab.imageDialog.shown, null, { timeout: 30000 });
    await settled([alice, bob]);
    const after = await ev(bob, (k) => window.sharedcopper.collab.info(k), kiid);
    const w = (b) => b?.[2] ?? 0;
    await alice.page.screenshot({ path: join(out, "image-props.png") });
    step({
      name: "D20 E on the image: Reference Image Properties; Scale 2 doubles Width; with Invert Colors, OK is one group and Bob sees it twice as wide",
      ...checked({
        title: title === "Reference Image Properties",
        width: Math.abs(width1 - 2 * width0) < 0.01,
        one: (await editsSince(alice, s1)) === 1,
        wider: Math.abs(w(after?.bbox) - 2 * w(before?.bbox)) < 0.05e6,
      }),
      width0,
      width1,
      before: before?.bbox,
      after: after?.bbox,
    });
    await key(alice, "Escape");

    // D20b: Convert to Outlines (a part's text lies over the image, which is selected and stays so)
    const g2 = await graphics(bob);
    await ev(alice, async (k) => {
      await window.sharedcopper.collab.tool.select([k]);
      await window.sharedcopper.collab.tool.settledSelection();
    }, kiid);
    const [x, y, bw, bh] = after.bbox;
    const q = await ev(alice, ([a, b]) => window.sharedcopper.collab.toClient(a, b), [x + bw / 2, y + bh / 2]);
    await alice.page.mouse.click(q.x, q.y, { button: "right" });
    await alice.page.locator('.popup-menu [data-id="image-outlines"]').click({ timeout: 10000 });
    const drawn = (inverted) =>
      alice.page.waitForFunction((v) => document.querySelector("#image-outlines canvas")?.dataset.drawn?.endsWith(v), `,${inverted}`, { timeout: 30000 });
    const black = () =>
      ev(alice, () => {
        const c = document.querySelector("#image-outlines canvas");
        const { data } = c.getContext("2d").getImageData(0, 0, c.width, c.height);
        let n = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] < 128) n++;
        return n / (c.width * c.height);
      });
    await drawn(false);
    const black1 = await black();
    await alice.page.locator('#image-outlines [data-control="invert"]').click();
    await drawn(true);
    const black2 = await black();
    await alice.page.screenshot({ path: join(out, "image-outlines.png") });
    const s2 = await seqOf(alice);
    await alice.page.locator("#image-outlines button[type=submit]").click();
    await alice.page.waitForFunction(() => !document.querySelector("#image-outlines").open, null, { timeout: 30000 });
    await settled([alice, bob]);
    const g3 = await graphics(bob);
    const picked = await ev(alice, () => window.sharedcopper.collab.tool.selection.slice());
    const placed = picked.length === 1 ? await ev(bob, (k) => window.sharedcopper.collab.info(k), picked[0]) : null;
    const edits = await editsSince(alice, s2);
    await alice.page.screenshot({ path: join(out, "image-outlined.png") });
    await key(alice, "Control+z");
    await settled([alice, bob]);
    const g4 = await graphics(bob);
    step({
      name: "D20b Convert to Outlines from the image's right-click menu: the preview follows Invert colors; one group of filled shapes takes the image's place, selected; undo brings the image back",
      ...checked({
        preview: black1 > 0.2 && black2 > 0.2 && Math.abs(black1 + black2 - 1) < 0.02,
        one: edits === 1,
        replaced: g3.image === g2.image - 1 && g3.group === g2.group + 1 && g3.poly > g2.poly,
        selected: placed?.class === "PCB_GROUP",
        // (KiCad's box of a group is 0.25 mm larger all around)
        inPlace: !!placed && [x - 25e4, y - 25e4, bw + 5e5, bh + 5e5].every((v, k) => Math.abs(placed.bbox[k] - v) < 2e4),
        undone: g4.image === g2.image && g4.group === g2.group && g4.poly === g2.poly,
      }),
      black1,
      black2,
      g2,
      g3,
      g4,
      placed,
      image: after.bbox,
    });
    await key(alice, "Escape");
  }

  // M11 c5: Import Graphics, a 10 x 8 mm rectangle of lines and a circle in a DXF without units (mm)
  {
    const ent = (type, codes) => ["0", type, "8", "0", ...codes.flatMap(([c, v]) => [String(c), String(v)])];
    const line = (x1, y1, x2, y2) => ent("LINE", [[10, x1], [20, y1], [11, x2], [21, y2]]);
    const dxf = Buffer.from(
      [
        ...["0", "SECTION", "2", "ENTITIES"],
        ...line(0, 0, 10, 0),
        ...line(10, 0, 10, 8),
        ...line(10, 8, 0, 8),
        ...line(0, 8, 0, 0),
        ...ent("CIRCLE", [[10, 5], [20, 4], [40, 2]]),
        ...["0", "ENDSEC", "0", "EOF"],
      ].join("\n") + "\n",
    );
    const chooseDxf = async (name) => {
      const chooser = alice.page.waitForEvent("filechooser", { timeout: 30000 });
      await alice.page.locator("#import-gfx button", { hasText: "Choose File" }).click();
      await (await chooser).setFiles({ name, mimeType: "application/dxf", buffer: dxf });
      // (the importer module read it: its size shows)
      await alice.page.waitForFunction(() => document.querySelector('#import-gfx input[data-control="width"]')?.value, null, { timeout: 120000 });
    };

    // D21: from the Draw menu; the graphics follow the pointer; a click places them
    const g0 = await graphics(bob);
    await alice.page.locator("#tool-draw").click();
    await chooseMenu(alice, "Import Graphics");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.importDialog.shown, null, { timeout: 30000 });
    const title = await alice.page.locator("#import-gfx-title").textContent();
    await chooseDxf("outline.dxf");
    // (the file names no units: pcbnew's dialog starts on Inches, so 10 x 8 reads as 254 x 203.2 mm; Millimeters
    // reads it again)
    const size = async () => [
      Number(await alice.page.locator('#import-gfx input[data-control="width"]').inputValue()),
      Number(await alice.page.locator('#import-gfx input[data-control="height"]').inputValue()),
    ];
    const [inchW, inchH] = await size();
    await alice.page.locator('#import-gfx [data-chooser="DXF default units"]').click();
    await alice.page.locator('.popup-menu [data-id="2"]').click();
    await alice.page.waitForFunction(
      () => Math.abs(Number(document.querySelector('#import-gfx input[data-control="width"]').value) - 10) < 0.01,
      null,
      { timeout: 30000 },
    ).catch(() => {});
    const [width, height] = await size();
    const s0 = await seqOf(alice);
    await alice.page.locator("#import-gfx button[type=submit]").click();
    await alice.page.waitForFunction(() => !window.sharedcopper.collab.importDialog.shown, null, { timeout: 60000 });
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "importGraphics" && window.sharedcopper.collab.drawing.state.inProgress, null, { timeout: 30000 });
    await moveTo(alice, pt(40, 30));
    await idle(alice);
    await clickAt(alice, pt(40, 30));
    await idle(alice);
    await settled([alice, bob]);
    const g1 = await graphics(bob);
    await alice.page.screenshot({ path: join(out, "import-graphics.png") });
    step({
      name: "D21 Import Graphics: a DXF read in this browser (Inches, then Millimeters: 10 x 8 mm), its graphics follow the pointer, a click places them: one group for Bob",
      ...checked({
        title: title === "Import Graphics",
        inches: Math.abs(inchW - 254) < 0.01 && Math.abs(inchH - 203.2) < 0.01,
        size: Math.abs(width - 10) < 0.01 && Math.abs(height - 8) < 0.01,
        one: (await editsSince(alice, s0)) === 1,
        items: g1.line - g0.line === 4 && g1.circle - g0.circle === 1 && g1.group - g0.group === 1,
      }),
      inchW,
      inchH,
      width,
      height,
      g1,
    });
    await alice.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "", null, { timeout: 30000 }).catch(() => {});

    // D22: Place at (50, 40) mm: placed by OK, one group
    await alice.page.keyboard.press("Control+Shift+F");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.importDialog.shown, null, { timeout: 30000 });
    await chooseDxf("outline.dxf");
    await alice.page.locator('#import-gfx [data-control="placeAt"]').click();
    await alice.page.locator('#import-gfx input[data-control="x"]').fill("50");
    await alice.page.locator('#import-gfx input[data-control="y"]').fill("40");
    const s1 = await seqOf(alice);
    await alice.page.locator("#import-gfx button[type=submit]").click();
    await alice.page.waitForFunction(() => !window.sharedcopper.collab.importDialog.shown, null, { timeout: 60000 });
    await idle(alice);
    await settled([alice, bob]);
    const g2 = await graphics(bob);
    const saved = await ev(bob, () => window.sharedcopper.collab.boardText());
    step({
      name: "D22 Import Graphics with Place at (50, 40) mm: placed at once, one group, the first line at (50, 40) in Bob's save",
      ...checked({
        one: (await editsSince(alice, s1)) === 1,
        items: g2.line - g1.line === 4 && g2.group - g1.group === 1,
        at: /\(gr_line\s+\(start 50 40\)/.test(saved),
      }),
      g2,
    });

    // D22b: a black and a grey square, 60 x 30 px (5.08 x 2.54 mm at KiCad's 300 dpi)
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAADwAAAAeCAIAAAD/+uoYAAAAUElEQVR42u3YMQrAIAxAUVO8dE6QY6d7BwdBivD+5hLeYJZEd4/besaFQUMvmp93RGzPWu90Zm5PrirfAxoaGhoaGhoaGhoa+njhWAMN/X8vKn4MN1bD+2YAAAAASUVORK5CYII=", "base64");
    await alice.page.keyboard.press("Control+Shift+F");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.importDialog.shown, null, { timeout: 30000 });
    const picker = alice.page.waitForEvent("filechooser", { timeout: 30000 });
    await alice.page.locator("#import-gfx button", { hasText: "Choose File" }).click();
    await (await picker).setFiles({ name: "squares.png", mimeType: "image/png", buffer: png });
    // (the middles of the two squares, once the preview shows these settings)
    const preview = async (drawn) => {
      await alice.page.waitForFunction((d) => document.querySelector("#import-gfx canvas")?.dataset.drawn === d, drawn, { timeout: 60000 });
      return ev(alice, () => {
        const c = document.querySelector("#import-gfx canvas");
        return [15, 45].map((x) => c.getContext("2d").getImageData((x / 60) * c.width, c.height / 2, 1, 1).data[0]);
      });
    };
    const both = await preview("0.5,false");
    await alice.page.locator('#import-gfx [data-control="threshold"] [role="slider"]').focus();
    for (let i = 0; i < 4; i++) await alice.page.keyboard.press("ArrowLeft");
    const black = await preview("0.3,false");
    await alice.page.locator('#import-gfx [data-control="lockRatio"]').click();
    await alice.page.locator('#import-gfx input[data-control="height"]').fill("10");
    const imageWidth = Number(await alice.page.locator('#import-gfx input[data-control="width"]').inputValue());
    await alice.page.screenshot({ path: join(out, "import-image.png") });
    const s2 = await seqOf(alice);
    await alice.page.locator("#import-gfx button[type=submit]").click();
    await alice.page.waitForFunction(() => !window.sharedcopper.collab.importDialog.shown, null, { timeout: 60000 });
    await idle(alice);
    await settled([alice, bob]);
    const g3 = await graphics(bob);
    // (Place at is still on: the black square's corner is at 5 px, 5/60 of the width and 5/30 of the height)
    const polys = ((await ev(bob, () => window.sharedcopper.collab.boardText())).match(/\(gr_poly[\s\S]*?\(layer/g) ?? []).map((p) =>
      [...p.matchAll(/\(xy ([-\d.]+) ([-\d.]+)\)/g)].map((m) => [Number(m[1]), Number(m[2])]),
    );
    const near = (a, b) => Math.abs(a - b) < 0.2;
    step({
      name: "D22b Import Graphics of an image: the preview follows the threshold, the height is its own, and the black square is placed",
      ...checked({
        both: both.every((v) => v === 0),
        black: black[0] === 0 && black[1] === 255,
        width: Math.abs(imageWidth - 5.08) < 0.01,
        one: (await editsSince(alice, s2)) === 1,
        items: g3.poly - g2.poly === 1,
        placed: polys.some((p) => near(Math.min(...p.map((q) => q[0])), 50 + 5.08 / 12) && near(Math.min(...p.map((q) => q[1])), 40 + 10 / 6) && near(Math.max(...p.map((q) => q[1])), 40 + 10 * (25 / 30))),
      }),
      both,
      black,
      imageWidth,
      g3,
    });
  }

  // D23: Copy Courtyard to Edge.Cuts from a footprint's right-click menu (the biggest footprints first: a
  // right-click on the middle of one is on its body, not a pad)
  {
    const edges = async (p) => ((await ev(p, () => window.sharedcopper.collab.boardText())).match(/\(layer "Edge\.Cuts"\)/g) ?? []).length;
    const e0 = await edges(bob);
    const fps = (await ev(alice, () => window.sharedcopper.collab.list("FOOTPRINT"))).sort(
      (p, q) => q.bbox[2] * q.bbox[3] - p.bbox[2] * p.bbox[3],
    );
    let ref = null;
    for (const fp of fps.slice(0, 10)) {
      const cx = fp.bbox[0] + fp.bbox[2] / 2;
      const cy = fp.bbox[1] + fp.bbox[3] / 2;
      await ev(alice, async ([x, y, w]) => {
        const st = document.getElementById("stage").getBoundingClientRect();
        const nmPerPx = (w * 1e6) / st.width;
        await window.sharedcopper.collab.view.setViewport(x - (st.width / 2) * nmPerPx, y - (st.height / 2) * nmPerPx, nmPerPx);
      }, [cx, cy, Math.max(4, (Math.max(fp.bbox[2], fp.bbox[3]) / 1e6) * 2.5)]);
      await alice.page.waitForTimeout(150);
      const q = await ev(alice, ([x, y]) => window.sharedcopper.collab.toClient(x, y), [cx, cy]);
      await alice.page.mouse.click(q.x, q.y, { button: "right" });
      await alice.page.waitForFunction(() => window.sharedcopper.collab.contextMenu.isOpen, null, { timeout: 5000 }).catch(() => {});
      const labels = await ev(alice, () => window.sharedcopper.collab.contextMenu.menu.labels);
      if (labels.includes("Copy Courtyard to Edge.Cuts")) {
        ref = fp.ref ?? fp.kiid;
        break;
      }
      await alice.page.keyboard.press("Escape");
    }
    const s1 = await seqOf(alice);
    if (ref) await alice.page.locator('.popup-menu [data-id="courtyard-outline"]').click();
    await settled([alice, bob]);
    const e1 = await edges(bob);
    step({
      name: "D23 a footprint's right-click menu: Copy Courtyard to Edge.Cuts is one group; Bob sees more Edge.Cuts shapes",
      ...checked({ menu: !!ref, one: (await editsSince(alice, s1)) === 1, edges: e1 > e0 }),
      ref,
      e0,
      e1,
    });
    await alice.page.keyboard.press("Escape");
  }

  // D7 phone width
  {
    const phone = await open("Phone", board.url, { width: 390, height: 844 }, true);
    const g0 = await graphics(phone);
    await phone.page.locator("#tool-draw").tap();
    await phone.page.waitForTimeout(300);
    const menuFit = await ev(phone, () => {
      const m = document.querySelector(".popup-menu").getBoundingClientRect();
      return { left: m.left, right: m.right, width: document.documentElement.clientWidth };
    });
    await phone.page.locator('.popup-menu [role="menuitem"][data-label^="Draw Rectangles"]').tap();
    await phone.page.waitForFunction(() => window.sharedcopper.collab.drawing.state.tool === "rectangle", null, { timeout: 30000 });
    const center = await ev(phone, () => {
      const v = window.sharedcopper.collab.view;
      const r = v.canvas.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await phone.page.touchscreen.tap(center.x - 40, center.y - 30);
    await phone.page.waitForTimeout(400);
    await phone.page.touchscreen.tap(center.x + 40, center.y + 30);
    await phone.page.waitForTimeout(400);
    await idle(phone);
    await settled([phone, bob]);
    const g1 = await graphics(bob);
    const fit = await ev(phone, () => {
      const d = document.documentElement;
      const r = document.querySelector(".board-draw-hint").getBoundingClientRect();
      return { client: d.clientWidth, scroll: d.scrollWidth, left: r.left, right: r.right };
    });
    await phone.page.screenshot({ path: join(out, "phone.png") });
    step({
      name: "D7 phone width (390 px): the Draw menu and the hint card fit; two taps draw a rectangle",
      ...checked({
        menu: menuFit.left >= 0 && menuFit.right <= menuFit.width + 1,
        hint: fit.scroll <= fit.client && fit.left >= 0 && fit.right <= fit.client + 1,
        rect: g1.rect - g0.rect === 1,
      }),
      menuFit,
      fit,
      g1,
    });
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
