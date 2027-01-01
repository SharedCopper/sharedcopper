// SPDX-License-Identifier: AGPL-3.0-or-later
// Sub-grids, on KiCad's kit-dev-coldfire-xilinx_5213 board with Alice and Bob: Place Sub-Grid (drawing.ts's "subGrid") on
// KiCad's code in the core. Points are mm from the board outline's top left; the grids go to the right of the board.
//   G1  Draw > Place Sub-Grid: a click for the center, one for a corner; the grid shows while it is sized; one group, Bob has
//       it, the tool ends, and the grid is selected with its properties in the inspector
//   G2  its spacing typed in the inspector: one group; an undo takes it back
//   G3  a line drawn on it starts at its points, off the board's own grid
//       and so does a track
//   G4  a corner dragged by its handle changes its size; its inside dragged moves it
//   G5  a drag from an empty place inside an unselected sub-grid selects with a box and moves nothing; a click there
//       selects the sub-grid
//   G6  Sub-grids hidden in the layer list: it is gone from the canvas; Place Sub-Grid shows them again; Esc drops one
//       half made and ends the tool
//   G7  a footprint moved onto it turns with it, its outline too; an undo puts it back
//   G8  a new footprint (Draw > Microwave Shapes) does the same before it is placed, and lands as it was shown: also turned
//       by hand and on the back
//   V1  the board's own grid: Display > Grid shows it as dots, lines, or crosses; it is remembered, and nothing changes
//   V2  Custom… in the grid list: a size of one's own, across and down; it is what drawing snaps to, N passes it and not
//       Custom…, and it can be taken out of the list
//   P1  phone width (390 px): the card fits, and two taps place one
// Usage: as library-editor.mjs
import { join } from "node:path";
import { base, context, crashed, createDemo, engine, ev, finish, out, pageErrors, renderer, runs, site, step, until, watch } from "./library-harness.mjs";
import { editsSince } from "./edits-since.mjs";

const BOARD = "kit-dev-coldfire-xilinx_5213";
// The board outline's top left (its Edge.Cuts), nm
const ORIGIN = { x: 71.12e6, y: 55.88e6 };
const MM = 1e6;
const bp = (x, y) => ({ x: ORIGIN.x + x * MM, y: ORIGIN.y + y * MM });

async function open(name, o = {}) {
  const p = watch(name, await (await context(name, o)).newPage());
  // (a refill that takes long is left to the server, as a change of its own: these steps count the changes)
  await p.page.addInitScript(() => localStorage.setItem("sharedcopper.autoRefillZones", "0"));
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=board`);
  await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.drawing, null, { timeout: 180000 });
  await p.page.waitForTimeout(300);
  return p;
}

const seqOf = (p) => ev(p, () => window.sharedcopper.collab.session.serverSeq);
/** Everyone has everything, and the same board. */
const same = async (pages) => {
  for (const p of pages) await ev(p, () => window.sharedcopper.collab.session.settled(20000));
  await until(async () => new Set(await Promise.all(pages.map(seqOf))).size === 1);
  return new Set(await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.boardHash())))).size === 1;
};
const drawing = (p) => ev(p, () => window.sharedcopper.collab.drawing.state);
const idle = (p) => ev(p, () => window.sharedcopper.collab.drawing.idle());
const card = (p) => p.page.locator(".board-draw-hint");
const toolIs = (p, tool) => p.page.waitForFunction((t) => window.sharedcopper.collab.drawing.state.tool === t, tool, { timeout: 30000 });
const selection = (p) => ev(p, () => window.sharedcopper.collab.tool.selection);
const edits = (p, from) => editsSince(p, from);

/** The board's sub-grids: mm and degrees. */
async function grids(p) {
  const text = await ev(p, () => window.sharedcopper.collab.boardText());
  return [...text.matchAll(/^\t\(grid_item [\s\S]*?^\t\)/gm)].map(([t]) => {
    const nums = (k) => (new RegExp(`\\(${k} ([^)]*)\\)`).exec(t)?.[1] ?? "").split(" ").map(Number);
    return { kiid: /\(uuid "([^"]+)"/.exec(t)[1], at: nums("at"), extent: nums("extent"), spacing: nums("spacing"), angle: nums("angle")[0] };
  });
}

/** The view @a across mm wide around @a w. */
async function zoomTo(p, w, across = 40) {
  await ev(
    p,
    async ([x, y, a]) => {
      const { view } = window.sharedcopper.collab;
      const r = document.getElementById("stage").getBoundingClientRect();
      const scale = (a * 1e6) / r.width;
      await view.setViewport(x - (r.width / 2) * scale, y - (r.height / 2) * scale, scale);
    },
    [w.x, w.y, across],
  );
  await p.page.waitForTimeout(200);
}
const at = (p, w) =>
  ev(
    p,
    (w) => {
      const { view } = window.sharedcopper.collab;
      const c = view.worldToCss(w.x, w.y);
      const r = view.canvas.getBoundingClientRect();
      return { x: r.left + c.x, y: r.top + c.y };
    },
    w,
  );
async function moveTo(p, w) {
  const q = await at(p, w);
  await p.page.mouse.move(q.x, q.y, { steps: 4 });
  await idle(p);
  return q;
}
async function clickAt(p, w) {
  const q = await moveTo(p, w);
  await p.page.mouse.click(q.x, q.y);
  await idle(p);
}
async function drag(p, a, b) {
  const [q, r] = [await at(p, a), await at(p, b)];
  await p.page.mouse.move(q.x, q.y, { steps: 3 });
  await p.page.waitForTimeout(150);
  await p.page.mouse.down();
  await p.page.mouse.move((q.x + r.x) / 2, (q.y + r.y) / 2, { steps: 5 });
  await p.page.mouse.move(r.x, r.y, { steps: 5 });
  await p.page.waitForTimeout(150);
  await p.page.mouse.up();
  await ev(p, () => window.sharedcopper.collab.tool.settledSelection());
}
/** How much of the canvas around @a w, @a r mm each way, isn't its background. */
async function inked(p, w, r) {
  const a = await at(p, { x: w.x - r * MM, y: w.y - r * MM });
  const b = await at(p, { x: w.x + r * MM, y: w.y + r * MM });
  await p.page.waitForTimeout(250);
  const png = (await p.page.screenshot({ clip: { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y } })).toString("base64");
  return ev(
    p,
    async (src) => {
      const img = new Image();
      img.src = `data:image/png;base64,${src}`;
      await img.decode();
      const c = new OffscreenCanvas(img.width, img.height).getContext("2d");
      c.drawImage(img, 0, 0);
      const d = c.getImageData(0, 0, img.width, img.height).data;
      const count = new Map();
      for (let i = 0; i < d.length; i += 4) {
        const k = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
        count.set(k, (count.get(k) ?? 0) + 1);
      }
      return d.length / 4 - Math.max(...count.values());
    },
    png,
  );
}
/** Draw > Place Sub-Grid. */
async function start(p, tap = false) {
  const press = (l) => (tap ? l.tap() : l.click());
  await press(p.page.locator("#tool-draw"));
  await press(p.page.locator('.popup-menu [role="menuitem"][data-label^="Place Sub-Grid"]').first());
  await toolIs(p, "subGrid");
}
/** One placed at @a w, its corner at @a corner. */
async function place(p, w, corner) {
  await start(p);
  await clickAt(p, w);
  await clickAt(p, corner);
  await until(async () => (await drawing(p)).tool === "", 5000);
  await ev(p, () => window.sharedcopper.collab.tool.settledSelection());
}
const undo = async (p) => {
  await p.page.keyboard.press("Control+z");
  await ev(p, () => window.sharedcopper.collab.session.settled(20000));
};
const close = (a, b, d = 0.002) => Math.abs(a - b) < d;
// (Firefox gives a click's place in whole pixels)
const PIXEL = engine === "firefox" ? 0.12 : 0.002;

try {
  await createDemo(BOARD);
  const alice = await open("Alice");
  const bob = await open("Bob");
  const spot = bp(200, 40);
  const corner = bp(208, 46);
  await zoomTo(alice, spot);

  {
    const from = await seqOf(alice);
    await start(alice);
    const first = await card(alice).textContent();
    await clickAt(alice, spot);
    await moveTo(alice, corner);
    const second = await card(alice).textContent();
    const sizing = await inked(alice, spot, 5);
    await alice.page.screenshot({ path: join(out, "g1-sizing.png") });
    await clickAt(alice, corner);
    await until(async () => (await drawing(alice)).tool === "", 5000);
    await ev(alice, () => window.sharedcopper.collab.tool.settledSelection());
    await until(async () => /Spacing X/.test((await alice.page.locator("#inspector").textContent()) ?? ""), 8000);
    const [g, ...more] = await grids(alice);
    await alice.page.screenshot({ path: join(out, "g1-placed.png") });
    const panel = await alice.page.locator("#inspector").textContent();
    step("G1 a click for the center and one for a corner place a sub-grid, selected, with its properties", {
      hints: /center/.test(first) && /corner/.test(second),
      sizing: sizing > 300,
      one: !!g && !more.length,
      size: g && close(g.at[0], 271.12, 0.12) && close(g.at[1], 95.88, 0.12) && close(g.extent[0], 10, PIXEL) && close(g.extent[1], 10, PIXEL),
      turned: g && close(((g.angle + 36.8699 + 45) % 90) - 45, 0, 10 * PIXEL),
      ended: (await drawing(alice)).tool === "",
      selected: g && (await selection(alice)).join() === g.kiid,
      inspector: /Spacing X/.test(panel) && /Affects Routing/.test(panel),
      group: (await edits(alice, from)) === 1,
      same: await same([alice, bob]),
    }, { first, second, sizing, g, more, panel: panel?.slice(0, 500) });
  }

  if (runs("G2")) {
    const from = await seqOf(alice);
    const field = (n) => alice.page.locator(`#all-props [data-property="${n}"] input`);
    const settled = () => ev(alice, () => window.sharedcopper.collab.session.settled(20000));
    await field("Spacing X").fill("2 mm");
    // (Going on to the next one applies it. The panel then shows the item again, and what is selected stays selected)
    await field("Spacing Y").evaluate((e) => (e.focus(), e.select()));
    await settled();
    await until(async () => (await grids(alice))[0].spacing[0] === 2, 8000);
    await alice.page.waitForTimeout(300);
    await alice.page.keyboard.type("2 mm");
    await alice.page.keyboard.press("Enter");
    await settled();
    const g = (await grids(alice))[0];
    const made = await edits(alice, from);
    const shared = await same([alice, bob]);
    await alice.page.screenshot({ path: join(out, "g2.png") });
    await alice.page.locator("#board, canvas").first().focus().catch(() => {});
    await ev(alice, () => document.activeElement?.blur());
    await undo(alice);
    const back = (await grids(alice))[0];
    await alice.page.keyboard.press("Control+Shift+z");
    await ev(alice, () => window.sharedcopper.collab.session.settled(20000));
    step("G2 the spacing typed in the inspector, and an undo", { typed: g.spacing.join() === "2,2", groups: made === 2, same: shared, undone: back.spacing.join() === "2,1", redone: (await grids(alice))[0].spacing.join() === "2,2" }, { g, made, back });
  }

  if (runs("G3")) {
    await ev(alice, () => window.sharedcopper.collab.tool.select([]));
    await ev(alice, () => window.sharedcopper.collab.tool.settledSelection());
    const g = (await grids(alice))[0];
    const n = 3 * g.spacing[0];
    const want = [n * 0.8, n * 0.6];
    await alice.page.keyboard.press("Escape");
    await alice.page.locator("#tool-draw").click();
    await alice.page.locator('.popup-menu [role^="menuitem"][data-label^="Draw Lines"]').first().click();
    await toolIs(alice, "line");
    const near = { x: (g.at[0] + want[0] + 0.12) * MM, y: (g.at[1] + want[1] - 0.1) * MM };
    await clickAt(alice, near);
    await moveTo(alice, { x: near.x + 3 * MM, y: near.y - 1 * MM });
    const p = (await drawing(alice)).preview?.lines?.[0]?.[0];
    await alice.page.keyboard.press("Escape");
    await alice.page.keyboard.press("Escape");
    await toolIs(alice, "");
    const got = p && [p[0] / MM - g.at[0], p[1] / MM - g.at[1]];
    // A track from one of its points to another
    const segments = async () => [...(await ev(alice, () => window.sharedcopper.collab.boardText())).matchAll(/^\t\(segment\s+\(start ([-\d.]+) ([-\d.]+)\)\s+\(end ([-\d.]+) ([-\d.]+)\)[\s\S]*?uuid "([^"]+)"/gm)].map((m) => ({ ends: m.slice(1, 5).map(Number), kiid: m[5] }));
    const were = new Set((await segments()).map((t) => t.kiid));
    const other = [want[0] - g.spacing[1] * 0.6 * 4, want[1] + g.spacing[1] * 0.8 * 4];
    const beside = ([x, y]) => ({ x: (g.at[0] + x + 0.12) * MM, y: (g.at[1] + y - 0.1) * MM });
    await moveTo(alice, beside(want));
    await alice.page.keyboard.press("x");
    await alice.page.waitForTimeout(400);
    let q = await at(alice, beside(want));
    await alice.page.mouse.click(q.x, q.y);
    await alice.page.waitForTimeout(400);
    q = await at(alice, beside(other));
    await alice.page.mouse.move(q.x, q.y, { steps: 8 });
    await alice.page.waitForTimeout(400);
    await alice.page.screenshot({ path: join(out, "g3-track.png") });
    await alice.page.keyboard.press("End");
    await alice.page.waitForTimeout(400);
    await alice.page.keyboard.press("Escape");
    await alice.page.keyboard.press("Escape");
    await ev(alice, () => window.sharedcopper.collab.session.settled(20000));
    const track = (await segments()).filter((t) => !were.has(t.kiid));
    const ends = track.flatMap((t) => [t.ends.slice(0, 2), t.ends.slice(2)]).map(([x, y]) => [x - g.at[0], y - g.at[1]]);
    const touches = (w) => ends.some((p) => close(p[0], w[0], PIXEL) && close(p[1], w[1], PIXEL));
    if (track.length) await undo(alice);
    step("G3 a line starts at the sub-grid's point, and a track goes from one to another", { there: !!got && close(got[0], want[0], PIXEL) && close(got[1], want[1], PIXEL), from: touches(want), to: touches(other), undone: (await segments()).length === were.size }, { got, want, other, ends });
  }

  if (runs("G4")) {
    const g = (await grids(alice))[0];
    await ev(alice, (k) => window.sharedcopper.collab.tool.select([k]), g.kiid);
    await ev(alice, () => window.sharedcopper.collab.tool.settledSelection());
    await until(async () => (await ev(alice, () => window.sharedcopper.collab.pointEditor.state.points?.length ?? 0)) > 0, 5000);
    const points = await ev(alice, () => window.sharedcopper.collab.pointEditor.state.points);
    await alice.page.screenshot({ path: join(out, "g4-handles.png") });
    const from = await seqOf(alice);
    // The handle farthest from the center, pulled out by half of that
    const far = points.map((q) => ({ x: q[0] ?? q.x, y: q[1] ?? q.y })).sort((a, b) => Math.hypot(b.x - spot.x, b.y - spot.y) - Math.hypot(a.x - spot.x, a.y - spot.y))[0];
    await drag(alice, far, { x: far.x + (far.x - spot.x) / 4, y: far.y + (far.y - spot.y) / 4 });
    await ev(alice, () => window.sharedcopper.collab.session.settled(20000));
    const wider = (await grids(alice))[0];
    const one = (await edits(alice, from)) === 1;
    await undo(alice);
    // Its inside, off the handles
    await drag(alice, { x: spot.x + 2.3 * MM, y: spot.y + 1.1 * MM }, { x: spot.x + 7.3 * MM, y: spot.y + 1.1 * MM });
    await ev(alice, () => window.sharedcopper.collab.session.settled(20000));
    const moved = (await grids(alice))[0];
    await alice.page.screenshot({ path: join(out, "g4-moved.png") });
    await undo(alice);
    const back = (await grids(alice))[0];
    step("G4 a corner's handle changes the size, and the inside moves it", {
      handles: points.length >= 4,
      wider: wider.extent[0] > g.extent[0] + 1 || wider.extent[1] > g.extent[1] + 1,
      one,
      moved: Math.hypot(moved.at[0] - g.at[0], moved.at[1] - g.at[1]) > 3 && moved.extent.join() === g.extent.join(),
      undone: JSON.stringify(back) === JSON.stringify(g),
      same: await same([alice, bob]),
    }, { points, g, wider, moved, back });
  }

  if (runs("G5")) {
    await ev(alice, () => window.sharedcopper.collab.tool.select([]));
    await ev(alice, () => window.sharedcopper.collab.tool.settledSelection());
    const from = await seqOf(alice);
    await drag(alice, { x: spot.x - 3 * MM, y: spot.y - 1.7 * MM }, { x: spot.x + 2 * MM, y: spot.y + 1.7 * MM });
    await ev(alice, () => window.sharedcopper.collab.session.settled(20000));
    const still = (await edits(alice, from)) === 0;
    const boxed = await selection(alice);
    await ev(alice, () => window.sharedcopper.collab.tool.select([]));
    await clickAt(alice, { x: spot.x + 2.3 * MM, y: spot.y + 1.1 * MM });
    await ev(alice, () => window.sharedcopper.collab.tool.settledSelection());
    const clicked = await selection(alice);
    step("G5 a drag from an empty place inside it moves nothing; a click selects it", { still, clicked: clicked.length === 1 }, { boxed, clicked });
    await ev(alice, () => window.sharedcopper.collab.tool.select([]));
  }

  if (runs("G6")) {
    await ev(alice, () => window.sharedcopper.collab.tool.select([]));
    const box = alice.page.locator("#layers label.layer", { hasText: /^Sub-grids$/ }).locator("input");
    const before = await inked(alice, spot, 5);
    await box.uncheck();
    const hidden = await inked(alice, spot, 5);
    const from = await seqOf(alice);
    await start(alice);
    const shown = await until(() => box.isChecked(), 5000);
    const other = { x: spot.x - 3 * MM, y: spot.y + 14 * MM };
    await clickAt(alice, other);
    await moveTo(alice, { x: other.x + 3 * MM, y: other.y });
    const busy = (await drawing(alice)).inProgress;
    await alice.page.keyboard.press("Escape");
    await idle(alice);
    const dropped = !(await drawing(alice)).inProgress;
    await alice.page.keyboard.press("Escape");
    await idle(alice);
    step("G6 hidden in the layer list; Place Sub-Grid shows them again; Esc drops one half made and ends the tool", {
      hides: before > 300 && hidden < 30,
      shown: !!shown && (await inked(alice, spot, 5)) > 300,
      dropped: busy && dropped,
      ended: (await drawing(alice)).tool === "",
      nothing: (await edits(alice, from)) === 0 && (await grids(alice)).length === 1,
    }, { before, hidden });
  }

  /** The footprints' places: mm and degrees. */
  const footprints = async () => {
    const text = await ev(alice, () => window.sharedcopper.collab.boardText());
    return text
      .split(/^\t(?=\(footprint )/m)
      .slice(1)
      .map((t) => {
        const [x, y, a] = /\(translate ([-\d.]+) ([-\d.]+)\)\s+\(rotate ([-\d.]+)\)/.exec(t).slice(1).map(Number);
        return { kiid: /\n\t\t\(uuid "([^"]+)"/.exec(t)[1], x, y, a };
      });
  };
  /** Whether @a a is @a angle past @a from, whichever quarter turn. */
  const along = (from, a, angle) => close((((((a - from - angle) % 90) + 135) % 90) - 45), 0, 0.02);

  if (runs("G7")) {
    await ev(alice, () => window.sharedcopper.collab.tool.select([]));
    const g = (await grids(alice))[0];
    const all = await footprints();
    // The one nearest to the grid
    const part = all.sort((p, q) => Math.hypot(p.x - g.at[0], p.y - g.at[1]) - Math.hypot(q.x - g.at[0], q.y - g.at[1]))[0];
    await ev(alice, (k) => window.sharedcopper.collab.tool.select([k]), part.kiid);
    await ev(alice, () => window.sharedcopper.collab.tool.settledSelection());
    const from = await seqOf(alice);
    const mid = { x: ((part.x + g.at[0]) / 2) * MM, y: ((part.y + g.at[1]) / 2) * MM };
    await zoomTo(alice, mid, Math.max(Math.abs(part.x - g.at[0]), Math.abs(part.y - g.at[1]) * 1.8) + 40);
    await moveTo(alice, { x: part.x * MM, y: part.y * MM });
    await alice.page.keyboard.press("m");
    await alice.page.waitForTimeout(300);
    const q = await at(alice, spot);
    await alice.page.mouse.move(q.x - 20, q.y, { steps: 5 });
    await alice.page.mouse.move(q.x, q.y, { steps: 3 });
    await alice.page.waitForTimeout(300);
    await alice.page.screenshot({ path: join(out, "g7-moving.png") });
    await alice.page.mouse.click(q.x, q.y);
    await ev(alice, () => window.sharedcopper.collab.tool.settledSelection());
    await ev(alice, () => window.sharedcopper.collab.session.settled(20000));
    const now = (await footprints()).find((f) => f.kiid === part.kiid);
    const one = (await edits(alice, from)) === 1;
    const shared = await same([alice, bob]);
    await undo(alice);
    const back = (await footprints()).find((f) => f.kiid === part.kiid);
    step("G7 a footprint moved onto it turns with it", { there: Math.hypot(now.x - g.at[0], now.y - g.at[1]) < 4, turned: along(part.a, now.a, g.angle) && !along(part.a, now.a, 0), one, same: shared, undone: JSON.stringify(back) === JSON.stringify(part) }, { part, now, back, g });
    await ev(alice, () => window.sharedcopper.collab.tool.select([]));
    await zoomTo(alice, spot);
  }

  if (runs("G8")) {
    const g = (await grids(alice))[0];
    /** The box of what is drawn at the pointer, mm. */
    const outline = () =>
      ev(alice, () => {
        const { placeTool, view } = window.sharedcopper.collab;
        const pts = [];
        const add = (x, y) => pts.push([x, y]);
        placeTool.paint({ save() {}, restore() {}, beginPath() {}, closePath() {}, stroke() {}, moveTo: add, lineTo: add });
        const o = view.worldToCss(0, 0), u = view.worldToCss(1e6, 1e6);
        const xs = pts.map((p) => (p[0] - o.x) / (u.x - o.x)), ys = pts.map((p) => (p[1] - o.y) / (u.y - o.y));
        return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      });
    const results = [];
    for (const [i, keys] of [[], ["r"], ["f"], ["r", "f"], ["f", "r"]].entries()) {
      const were = await footprints();
      await alice.page.locator("#tool-draw").click();
      await alice.page.locator('.popup-menu [role="menuitem"][data-label="Microwave Shapes"]').first().click();
      await alice.page.locator('.popup-menu [role="menuitem"][data-label="Arc Stub…"]').last().click();
      await alice.page.locator("#microwave-shape button", { hasText: /^Place$/ }).click();
      await alice.page.waitForFunction(() => !!window.sharedcopper.collab.placeTool.pending, null, { timeout: 30000 });
      await moveTo(alice, bp(190, 58));
      await alice.page.waitForTimeout(150);
      for (const k of keys) await alice.page.keyboard.press(k);
      const away = await ev(alice, () => window.sharedcopper.collab.placeTool.pending.rotation);
      // (between the grid's points, and off the board's)
      const q = await moveTo(alice, { x: spot.x + 1.7 * MM, y: spot.y + 1.1 * MM });
      await alice.page.waitForTimeout(250);
      const box = await outline();
      if (i === 4) await alice.page.screenshot({ path: join(out, "g8-placing.png") });
      await alice.page.mouse.click(q.x, q.y);
      await alice.page.waitForFunction(() => !window.sharedcopper.collab.placeTool.pending);
      await ev(alice, () => window.sharedcopper.collab.session.settled(20000));
      const now = (await footprints()).find((f) => !were.some((w) => w.kiid === f.kiid));
      const pads = await ev(alice, async (k) => (await window.sharedcopper.collab.boardText()).split(/^\t(?=\(footprint )/m).find((t) => t.includes(k)).split("\n\t)")[0], now.kiid);
      // Where its pad's outline is, from the file: the shape's points, turned
      const a = (now.a * Math.PI) / 180;
      const pts = [...pads.matchAll(/\(xy ([-\d.]+) ([-\d.]+)\)/g)].map((m) => [+m[1], +m[2]]).map(([x, y]) => [now.x + x * Math.cos(a) + y * Math.sin(a), now.y - x * Math.sin(a) + y * Math.cos(a)]);
      const [xs, ys] = [pts.map((p) => p[0]), pts.map((p) => p[1])];
      const real = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      results.push({ keys: keys.join(""), away, now, box, real, turned: along(0, now.a, g.angle) && !along(0, now.a, 0), shown: box.every((v, n) => close(v, real[n], 0.3)) });
      await undo(alice);
    }
    step("G8 a new footprint turns with it and lands as it was shown", { turned: results.every((r) => r.turned), shown: results.every((r) => r.shown), same: await same([alice, bob]) }, { angle: g.angle, results });
  }

  const display = (p, label) => p.page.locator('#display-options [role="radiogroup"][aria-label="Grid"] [role="radio"]', { hasText: new RegExp(`^${label}$`) });
  const openDisplay = async (p) => {
    if (!(await display(p, "Off").isVisible())) await p.page.locator("#display-panel h2").click();
  };
  const clear = bp(200, 120);

  if (runs("V1")) {
    await alice.page.keyboard.press("Escape");
    await ev(alice, () => window.sharedcopper.collab.tool.select([]));
    await alice.page.selectOption("#grid", "2540000");
    await zoomTo(alice, clear);
    const from = await seqOf(alice);
    await openDisplay(alice);
    // (what is drawn there besides the grid: the sheet's lines)
    const bare = await inked(alice, clear, 6);
    const drawn = {};
    for (const style of ["Dots", "Lines", "Crosses"]) {
      await display(alice, style).click();
      drawn[style] = (await inked(alice, clear, 6)) - bare;
      await alice.page.screenshot({ path: join(out, `v1-${style}.png`) });
    }
    await alice.page.waitForTimeout(1500);
    const width = () => ev(alice, () => document.getElementById("stage")?.getBoundingClientRect().width);
    const wide = await width();
    await alice.page.reload();
    await alice.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.drawing, null, { timeout: 180000 });
    // (The schematic comes beside the board a moment later, and takes half of its room)
    await until(async () => (await width()) === wide);
    await alice.page.waitForTimeout(800);
    await zoomTo(alice, clear);
    const after = (await inked(alice, clear, 6)) - bare;
    await openDisplay(alice);
    const kept = await display(alice, "Crosses").getAttribute("aria-checked");
    await display(alice, "Off").click();
    const off = (await inked(alice, clear, 6)) - bare;
    step("V1 the board's grid as dots, lines, or crosses, remembered", {
      hidden: off === 0,
      dots: drawn.Dots > 10 && drawn.Dots < drawn.Crosses,
      lines: drawn.Lines > drawn.Crosses,
      kept: kept === "true" && Math.abs(after - drawn.Crosses) < drawn.Crosses / 2,
      nothing: (await edits(alice, from)) === 0,
    }, { drawn, after, kept, off });
  }

  if (runs("V2")) {
    const list = alice.page.locator("#grid");
    const dialog = alice.page.locator("#custom-grid");
    const field = (n) => dialog.getByLabel(n);
    await list.selectOption("custom");
    await dialog.waitFor({ state: "visible" });
    await field("Horizontal spacing").fill("0");
    await dialog.getByRole("button", { name: "Use Grid" }).click();
    const refused = await dialog.locator(".dlg-error").textContent();
    await field("Horizontal spacing").fill("3.3");
    await field("Vertical spacing").fill("1.7");
    const cleared = (await dialog.locator(".dlg-error").textContent()) === "";
    await alice.page.screenshot({ path: join(out, "v2-dialog.png") });
    await dialog.getByRole("button", { name: "Use Grid" }).click();
    await dialog.waitFor({ state: "hidden" });
    const now = { value: await list.inputValue(), text: await list.locator("option:checked").textContent() };
    await zoomTo(alice, clear);
    await alice.page.locator("#tool-draw").click();
    await alice.page.locator('.popup-menu [role^="menuitem"][data-label^="Draw Lines"]').first().click();
    await toolIs(alice, "line");
    await clickAt(alice, { x: clear.x + 0.2 * MM, y: clear.y });
    await moveTo(alice, { x: clear.x + 5 * MM, y: clear.y + 3 * MM });
    const p = (await drawing(alice)).preview?.lines?.[0]?.[0];
    await alice.page.keyboard.press("Escape");
    await alice.page.keyboard.press("Escape");
    await toolIs(alice, "");
    const on = p && [p[0] / 3.3e6, p[1] / 1.7e6].every((v) => Math.abs(v - Math.round(v)) < 1e-4);
    await alice.page.keyboard.press("n");
    const next = await list.inputValue();
    await alice.page.keyboard.press("Shift+N");
    const back = await list.inputValue();
    await list.selectOption("100000");
    await list.selectOption("custom");
    await dialog.locator('[data-grid="3300000,1700000"]').click();
    const chips = await dialog.locator("[data-grid]").count();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    const gone = !(await list.locator("option").evaluateAll((o) => o.map((x) => x.value))).includes("3300000,1700000");
    step("V2 a grid of one's own: used, in the list, and out of it again", {
      refused: /0\.001/.test(refused) && cleared,
      used: now.value === "3300000,1700000" && now.text === "3.3 × 1.7 mm",
      snaps: !!on,
      next: next === "25400000" && back === now.value,
      gone: gone && chips === 0,
      same: (await list.inputValue()) === "100000",
    }, { refused, now, p, next, back, chips });
  }

  if (runs("P1")) {
    const phone = await open("Carol", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const w = bp(200, 80);
    await zoomTo(phone, w, 30);
    const were = (await grids(phone)).length;
    await start(phone, true);
    await phone.page.waitForTimeout(400);
    const fits = await ev(phone, () => {
      const r = document.querySelector(".board-draw-hint").getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth;
    });
    for (const q of [w, { x: w.x + 6 * MM, y: w.y + 2 * MM }]) {
      const t = await at(phone, q);
      await phone.page.touchscreen.tap(t.x, t.y);
      await phone.page.waitForTimeout(400);
    }
    const made = await until(async () => (await grids(phone)).length === were + 1, 5000);
    await phone.page.screenshot({ path: join(out, "p1.png") });
    step("P1 phone width: the card fits, and two taps place one", { fits, made: !!made });
  }
  step("no page errors", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
