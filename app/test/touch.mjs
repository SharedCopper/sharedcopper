// SPDX-License-Identifier: AGPL-3.0-or-later
// Fingers on the canvases (P5 a; app/src/touch.ts), with the document server (data dir) and a headless Chromium page the
// size of a phone, on KiCad's complex_hierarchy demo. The touches are the browser's own (Input.dispatchTouchEvent), so
// they come to the page as a phone's do.
//   F1  one finger moves the board, and it glides on after a flick; a touch stops it
//   F2  two fingers zoom about the place between them, and move the view; lifting one goes on moving it
//   F3  a tap selects, also a little beside the item, and a tap on nothing deselects
//   F4  a finger on what is selected moves it, one edit; on anything else it moves the view
//   F5  holding still opens the menu, holding and moving draws a selection box
//   F6  two fingers while an item is being moved: right away the item goes back, later the view moves under it
//   F7  with a drawing tool a finger aims with a crosshair above it, and lifting it clicks there; a double tap finishes
//   F8  the browser taking the finger away puts the item back
//   F9  a mouse on the same page works as ever
//   E1  the edit bar (app/src/touch-bar.ts) with something selected: Rotate, Flip, Delete, More, Clear Selection
//   E2  Select More: taps add and take away, a box adds; it ends with the selection
//   E3  Duplicate puts a copy in hand: the bar turns it, Cancel drops it, a tap places it
//   E4  the route tool's bar: Finish, Undo, Via, Switch Layer, Cancel, then Done
//   E5  the schematic's bar
//   E6  the drawing sheet's bar
//   P1  the board's panels (app/src/phone-panes.ts): the canvas has the screen, a panel opens under it and folds away
//   P2  the bar follows a finger, folds when it's dragged down, and is as it was after a reload
//   P3  Properties of the edit bar's menu opens the Inspector; a panel that is asked for opens
//   P4  the schematic's, a library's and the drawing sheet's panels
//   P5  hints say what a finger does
//   M1  a browser that has no 4 GB of memory to share, as an iPhone, opens the board with less (app/src/module-memory.ts)
//   G1  the schematic: move the sheet, tap, move a symbol, a selection box; no wire starts from a tap on a pin
//   G2  the drawing sheet: the same
//
//   node touch.mjs <library-editor.mjs's arguments>
import { join } from "node:path";
import { base, context, crashed, createProject, ev, finish, out, pageErrors, renderer, runs, site, sleep, step, until, watch } from "./library-harness.mjs";
import { editsSince } from "./edits-since.mjs";

const SHEET = "company.kicad_wks";
const WKS = `(kicad_wks (version 20231118) (generator "pl_editor") (generator_version "9.0")
  (setup (textsize 1.5 1.5) (linewidth 0.15) (textlinewidth 0.15) (left_margin 10) (right_margin 10) (top_margin 10) (bottom_margin 10))
  (rect (name "border") (start 0 0 ltcorner) (end 0 0) (comment "The border"))
  (tbtext "Title" (name "title") (pos 150 90) (font (size 8 8)))
  (tbtext "Other" (name "other") (pos 150 150) (font (size 8 8))))
`;
const PHONE = { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true };
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });

// ---- Fingers
const cdp = new WeakMap();
/** A gesture's own time, in seconds, which only wait() moves on: a slow browser takes the events later than the fingers made them. */
const clock = new WeakMap();
async function send(p, type, points) {
  if (type === "touchStart" && !clock.has(p.page)) clock.set(p.page, Date.now() / 1000);
  if (!cdp.has(p.page)) cdp.set(p.page, await p.page.context().newCDPSession(p.page));
  await cdp.get(p.page).send("Input.dispatchTouchEvent", { type, touchPoints: points.map((t, id) => ({ x: t.x, y: t.y, id: t.id ?? id })), timestamp: clock.get(p.page) });
  if (type === "touchCancel" || (type === "touchEnd" && !points.length)) clock.delete(p.page);
}
/** Time goes by in a gesture. */
async function wait(p, ms) {
  clock.set(p.page, clock.get(p.page) + ms / 1000);
  await sleep(ms);
}
const down = (p, ...points) => send(p, "touchStart", points);
const move = (p, ...points) => send(p, "touchMove", points);
/** @a p's edit bar on @a stage: the buttons' names, or "" when it isn't there. */
const barOf = (p, stage) => ev(p, (s) => [...document.querySelectorAll(`${s} .touch-bar:not([hidden]) button`)].map((b) => b.getAttribute("aria-label")).join(", "), stage);
const pressBar = async (p, stage, name) => {
  await p.page.locator(`${stage} .touch-bar button[aria-label="${name}"]`).tap();
};
const SELECTED = (turns) => `Select More, ${turns}, Duplicate, Delete, More Actions, Clear Selection`;
/** @a lifted: which fingers, with their ids; none for all of them. */
const up = (p, ...lifted) => send(p, "touchEnd", lifted);
const between = (a, b, f) => ({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
/** One finger from @a a to @a b, held still for @a pause at the end so that nothing glides. */
async function glideless(p, a, b, { steps = 6, pause = 150 } = {}) {
  for (let i = 1; i <= steps; i++) {
    await move(p, between(a, b, i / steps));
    await wait(p, 16);
  }
  await wait(p, pause);
}
async function drag(p, a, b, o) {
  await down(p, a);
  await glideless(p, a, b, o);
  await up(p);
}
async function tap(p, a) {
  await down(p, a);
  await up(p);
}
const HOLD = 650;
const off = (a, dx, dy) => ({ x: a.x + dx, y: a.y + dy });
const near = (a, b, slack) => Math.hypot(a.x - b.x, a.y - b.y) <= slack;
const mark = (p, stage) => ev(p, (s) => {
  const m = document.querySelector(`${s} .touch-mark:not([hidden])`);
  if (!m) return null;
  const r = m.getBoundingClientRect();
  return { mark: m.dataset.mark, x: r.left, y: r.top };
}, stage);

try {
  await createProject(SHEET, { [SHEET]: WKS }, "sharedcopper.sheetdoc.v1");
  const ctx = await context("Alice", PHONE);

  if (["F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "E1", "E2", "E3", "E4"].some(runs)) {
    const p = watch("Alice", await ctx.newPage());
    await p.page.goto(`${base}${site.projectUrl}?name=Alice&renderer=${renderer}&view=board`);
    await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.project?.session, null, { timeout: 180000 });
    await ev(p, () => window.sharedcopper.project.setMode("board"));
    await sleep(500);
    const C = (fn, arg) => ev(p, fn, arg);
    const place = (w) => C(([x, y]) => window.sharedcopper.collab.toClient(x, y), [w.x, w.y]);
    const selection = async () => {
      await C(() => window.sharedcopper.collab.view.inputSettled());
      return C(() => window.sharedcopper.collab.tool.selection.slice());
    };
    const info = (k) => C((kiid) => window.sharedcopper.collab.info(kiid), k);
    const where = async (k) => ({ x: (await info(k)).x, y: (await info(k)).y });
    const seq = async () => {
      await C(() => window.sharedcopper.collab.session.settled(20000));
      return C(() => window.sharedcopper.collab.session.serverSeq);
    };
    /** @a across mm of the board over the stage's width, about @a w. */
    const zoomTo = (w, across) =>
      C(async ([x, y, mm]) => {
        const st = document.getElementById("stage").getBoundingClientRect();
        const k = (mm * 1e6) / st.width;
        await window.sharedcopper.collab.view.setViewport(x - (st.width / 2) * k, y - (st.height / 2) * k, k);
        await window.sharedcopper.collab.view.drawn();
      }, [w.x, w.y, across]);
    // A part with nothing much around it: R1's middle
    const hits = await C(() => window.sharedcopper.collab.client.request("sharedcopper.pcbfind.v1.Find", { find: "R", values: false, texts: false, markers: false, nets: false }));
    const part = { kiid: hits.hits[0].kiid };
    Object.assign(part, await where(part.kiid));
    const stage = await p.page.locator("#stage").boundingBox();
    const middle = { x: stage.x + stage.width / 2, y: stage.y + stage.height / 2 };
    await zoomTo(part, 30);

    if (runs("F1")) {
      const from = await place(part);
      await drag(p, off(middle, 60, 90), off(middle, -20, -30));
      const after = await place(part);
      await sleep(300);
      const still = await place(part);
      // A flick
      await zoomTo(part, 30);
      await down(p, middle);
      for (let i = 1; i <= 5; i++) {
        await move(p, off(middle, -14 * i, 0));
        await wait(p, 12);
      }
      await up(p);
      const lifted = await place(part);
      await sleep(120);
      const gliding = await place(part);
      await down(p, middle);
      const caught = await place(part);
      await sleep(200);
      const stopped = await place(part);
      await up(p);
      step("F1 one finger moves the board; a flick glides on until a touch", {
        moved: near(after, off(from, -80, -120), 2),
        stays: near(after, still, 0.5),
        nothingSelected: (await selection()).length === 0,
        glides: gliding.x < lifted.x - 10,
        stops: near(caught, stopped, 1),
      }, { from, after, still, lifted, gliding, caught, stopped });
    }

    if (runs("F2")) {
      await zoomTo(part, 30);
      const at = await place(part);
      const k0 = await C(() => window.sharedcopper.collab.view.cssPerNm());
      // Apart by twice as much, about the part
      const [a, b] = [off(at, -40, 0), off(at, 40, 0)];
      await down(p, a);
      await down(p, a, b);
      for (let i = 1; i <= 8; i++) {
        await move(p, off(a, -5 * i, 0), off(b, 5 * i, 0));
        await wait(p, 16);
      }
      // (The page takes the last motion with its next frame)
      const scale = () => C(() => window.sharedcopper.collab.view.cssPerNm());
      await until(async () => Math.abs((await scale()) / k0 - 2) < 0.05, 5000);
      const k1 = await scale();
      const same = await place(part);
      // Both down, then one is lifted and the other goes on
      for (let i = 1; i <= 5; i++) {
        await wait(p, 16);
        await move(p, off(a, -40, 8 * i), off(b, 40, 8 * i));
      }
      await wait(p, 60);
      await until(async () => near(await place(part), off(at, 0, 40), 4), 5000);
      const lower = await place(part);
      await up(p, { ...off(b, 40, 40), id: 1 });
      await wait(p, 16);
      await move(p, off(a, -40, 60));
      await wait(p, 16);
      await move(p, off(a, -40, 80));
      await wait(p, 150);
      await up(p);
      const last = await place(part);
      step("F2 two fingers zoom and move the view, and one goes on moving it", {
        twice: Math.abs(k1 / k0 - 2) < 0.05,
        about: near(at, same, 3),
        moves: near(lower, off(at, 0, 40), 4),
        goesOn: near(last, off(at, 0, 80), 5),
        nothingSelected: (await selection()).length === 0,
      }, { zoom: k1 / k0, at, same, lower, last });
    }

    if (runs("F3")) {
      await zoomTo(part, 60);
      const at = await place(part);
      await tap(p, at);
      const on = await selection();
      // Everything the part covers on the screen, and a tap a finger's width beside it
      const items = await C(async (w) => (await window.sharedcopper.collab.candidates(w.x, w.y)).map((i) => i.kiid), part);
      await sleep(400);
      const empty = await C(async () => {
        const { collab } = window.sharedcopper;
        const st = document.getElementById("stage").getBoundingClientRect();
        for (let y = st.top + 60; y < st.bottom - 120; y += 12)
          for (let x = st.left + 60; x < st.right - 60; x += 12) {
            const w = collab.view.worldAt(x - st.left, y - st.top);
            const r = 22 / collab.view.cssPerNm();
            const all = await Promise.all([[0, 0], [r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, r], [r, -r], [-r, -r]].map(([dx, dy]) => collab.candidates(w.x + dx, w.y + dy)));
            if (all.every((c) => !c.length)) return { x, y };
          }
        return null;
      });
      if (empty) await tap(p, empty);
      const offIt = await selection();
      await shot(p, "f3-tap");
      step("F3 a tap selects, a tap on nothing deselects", {
        selects: on.length === 1 && (on[0] === part.kiid || items.includes(on[0])),
        empty: !!empty,
        deselects: offIt.length === 0,
      }, { on, part: part.kiid, items, empty, offIt });
    }

    const select = async (kiids) => {
      await C((k) => window.sharedcopper.collab.tool.select(k), kiids);
      return selection();
    };
    if (runs("F4")) {
      await zoomTo(part, 40);
      await select([part.kiid]);
      const [s0, w0, at] = [await seq(), await where(part.kiid), await place(part)];
      await drag(p, at, off(at, 70, 50));
      await selection();
      const [s1, w1, moved] = [await seq(), await where(part.kiid), await place(await where(part.kiid))];
      await C(() => window.sharedcopper.collab.undo?.() ?? window.sharedcopper.collab.session.undo());
      await until(async () => near(await where(part.kiid), w0, 1), 5000);
      const w2 = await where(part.kiid);
      // The same without it selected moves the view
      await select([]);
      const [s2, at2] = [await seq(), await place(part)];
      await drag(p, at2, off(at2, 60, 40));
      const at3 = await place(part);
      step("F4 a finger moves what is selected, and the view otherwise", {
        oneEdit: (await editsSince(p, s0, s1)) === 1,
        followed: near(moved, off(at, 70, 50), 12),
        undone: near(w2, w0, 1),
        view: near(at3, off(at2, 60, 40), 2),
        untouched: (await seq()) === s2 && near(await where(part.kiid), w0, 1),
      }, { s0, s1, w0, w1, moved, at, w2, at2, at3 });
    }

    if (runs("F5")) {
      await zoomTo(part, 40);
      await select([]);
      const at = await place(part);
      await down(p, at);
      await wait(p, HOLD);
      const ring = await until(() => mark(p, "#stage"), 5000);
      await shot(p, "f5-held");
      await up(p);
      const menu = await p.page.getByRole("menuitem", { name: "Flip to Other Side" }).waitFor({ timeout: 5000 }).then(() => true, () => false);
      await shot(p, "f5-menu");
      await p.page.keyboard.press("Escape");
      await sleep(200);
      await select([]);
      const from = off(at, -90, -90);
      await down(p, from);
      await wait(p, HOLD);
      await glideless(p, from, off(at, 90, 90));
      await shot(p, "f5-box");
      const during = await place(part);
      await up(p);
      const boxed = await until(async () => {
        const s = await selection();
        return s.includes(part.kiid) ? s : false;
      }, 5000);
      step("F5 holding opens the menu; holding, then moving draws a box", {
        ring: ring?.mark === "hold" && near(ring, at, 1),
        menu: menu === true,
        gone: (await mark(p, "#stage")) === null,
        boxed: !!boxed,
        viewStays: near(during, at, 1),
      }, { ring, menu, boxed, during, at });
    }

    if (runs("F6")) {
      await zoomTo(part, 40);
      await select([part.kiid]);
      const [s0, w0, at] = [await seq(), await where(part.kiid), await place(part)];
      // A second finger right away: both were for the view
      await down(p, at);
      await wait(p, 16);
      await move(p, off(at, 14, 0));
      await wait(p, 16);
      await move(p, off(at, 24, 0));
      await wait(p, 16);
      await down(p, off(at, 24, 0), off(at, 24, 90));
      await wait(p, 16);
      await move(p, off(at, 24, 20), off(at, 24, 110));
      await wait(p, 50);
      await up(p);
      await selection();
      await sleep(200);
      const back = { seq: await seq(), at: await where(part.kiid) };
      // Later: the part stays with its finger, and the other one's motion moves the view
      await zoomTo(part, 40);
      await select([part.kiid]);
      const at2 = await place(part);
      await down(p, at2);
      await glideless(p, at2, off(at2, 60, 0), { pause: 400 });
      const k0 = await C(() => window.sharedcopper.collab.view.cssPerNm());
      await down(p, off(at2, 60, 0), off(at2, 60, 100));
      for (let i = 1; i <= 5; i++) {
        await move(p, off(at2, 60, 0), off(at2, 60, 100 + 20 * i));
        await wait(p, 16);
      }
      const scale = () => C(() => window.sharedcopper.collab.view.cssPerNm());
      await until(async () => (await scale()) / k0 > 1.95, 5000);
      const k1 = await scale();
      await wait(p, 60);
      await up(p);
      await selection();
      const [s1, end] = [await seq(), await place(await where(part.kiid))];
      await C(() => window.sharedcopper.collab.undo?.() ?? window.sharedcopper.collab.session.undo());
      await until(async () => near(await where(part.kiid), w0, 1), 5000);
      step("F6 a second finger takes the view: at once, the part goes back; later, it's still in hand", {
        back: back.seq === s0 && near(back.at, w0, 1),
        zoomed: Math.abs(k1 / k0 - 2) < 0.1,
        inHand: (await editsSince(p, s0, s1)) === 1 && near(end, off(at2, 60, 0), 25),
        undone: near(await where(part.kiid), w0, 1),
      }, { s0, back, w0, zoom: k1 / k0, s1, end, at2 });
    }

    if (runs("F8")) {
      await zoomTo(part, 40);
      await select([part.kiid]);
      const [s0, w0, at] = [await seq(), await where(part.kiid), await place(part)];
      await down(p, at);
      await glideless(p, at, off(at, 50, 30));
      const before = await C(() => window.sharedcopper.collab.tool.autoPan?.() ?? null);
      await send(p, "touchCancel", []);
      await selection();
      await sleep(200);
      step("F8 a finger the browser takes away puts the part back", {
        same: (await seq()) === s0 && near(await where(part.kiid), w0, 1),
        idle: (await C(() => window.sharedcopper.collab.tool.autoPan?.() ?? false)) === false,
      }, { before, w0, now: await where(part.kiid) });
    }

    if (runs("F7")) {
      await zoomTo(part, 40);
      await select([]);
      const count = () => C(() => window.sharedcopper.collab.session.lastOps?.map((o) => `${o.kind} ${o.type}`) ?? []);
      const s0 = await seq();
      await C(() => window.sharedcopper.collab.startDrawing("line"));
      await until(() => C(() => window.sharedcopper.collab.drawing.state.tool === "line" || window.sharedcopper.collab.drawing.active), 5000);
      const a = off(middle, -90, 0);
      await down(p, a);
      await glideless(p, a, off(a, 30, 20));
      const cross = await mark(p, "#stage");
      await shot(p, "f7-aim");
      const view = await place(part);
      await up(p);
      const b = off(middle, 60, 10);
      await down(p, b);
      await glideless(p, b, off(b, 20, 20));
      await shot(p, "f7-line");
      await up(p);
      const viewAfter = await place(part);
      await sleep(400);
      await tap(p, off(middle, 60, -50));
      await sleep(80);
      await tap(p, off(middle, 60, -50));
      const made = await until(async () => (await seq()) > s0, 8000);
      await sleep(300);
      const state = await C(() => window.sharedcopper.collab.drawing.state);
      await p.page.keyboard.press("Escape");
      await p.page.keyboard.press("Escape");
      step("F7 a drawing tool: a crosshair above the finger, a click when it's lifted, a double tap finishes", {
        aims: cross?.mark === "aim" && near(cross, off(a, 30, 20 - 48), 1),
        viewStays: near(view, viewAfter, 1),
        made: made === true,
        gone: (await mark(p, "#stage")) === null,
      }, { cross, made, ops: await count(), state });
    }

    const undo = async () => {
      await C(() => window.sharedcopper.collab.undo?.() ?? window.sharedcopper.collab.session.undo());
      await seq();
    };
    const bar = () => barOf(p, "#stage");
    const press = async (name) => {
      await pressBar(p, "#stage", name);
      await sleep(150);
      await selection();
      return seq();
    };
    if (runs("E1")) {
      await zoomTo(part, 40);
      await select([]);
      const none = await bar();
      await select([part.kiid]);
      await tap(p, await place(part));
      await selection();
      await until(async () => !!(await bar()), 3000);
      const shown = await bar();
      await select([part.kiid]);
      await shot(p, "e1-bar");
      const i0 = await info(part.kiid);
      // A finger that stays on a button sees its name, and doesn't press it
      const rotate = await p.page.locator('#stage .touch-bar button[aria-label="Rotate"]').boundingBox();
      await send(p, "touchStart", [{ x: rotate.x + rotate.width / 2, y: rotate.y + rotate.height / 2 }]);
      await wait(p, 700);
      const held = await p.page.locator("#stage .tooltip:visible").allTextContents();
      await shot(p, "e1-name");
      await up(p);
      await sleep(300);
      const named = { held, orientation: (await info(part.kiid)).orientation, left: await p.page.locator("#stage .tooltip:visible").count() };
      await press("Rotate");
      const i1 = await info(part.kiid);
      await press("Flip to Other Side");
      const i2 = await info(part.kiid);
      await press("Delete");
      const i3 = await info(part.kiid);
      const after = await bar();
      for (let i = 0; i < 3; i++) await undo();
      const i4 = await info(part.kiid);
      await select([part.kiid]);
      await press("More Actions");
      const menu = await p.page.getByRole("menuitem", { name: "Flip to Other Side" }).waitFor({ timeout: 5000 }).then(() => true, () => false);
      await shot(p, "e1-more");
      await p.page.keyboard.press("Escape");
      await sleep(200);
      const kept = await selection();
      await press("Clear Selection");
      const cleared = { selection: await selection(), bar: await bar() };
      step("E1 the edit bar turns, flips, and deletes what is selected, and has its menu", {
        notBefore: none === "",
        buttons: shown === SELECTED("Rotate, Flip to Other Side"),
        named: named.held.join() === "Rotate" && named.orientation === i0.orientation && named.left === 0,
        rotates: Math.abs((((i1.orientation - i0.orientation) % 360) + 360) % 360 - 90) < 0.01,
        flips: i2.layer !== i1.layer,
        deletes: !i3 && after === "",
        undone: i4?.orientation === i0.orientation && i4?.layer === i0.layer,
        menu: menu && kept.length === 1,
        clears: cleared.selection.length === 0 && cleared.bar === "",
      }, { none, shown, named, i0: i0.orientation, i1: i1.orientation, l1: i1.layer, l2: i2.layer, i3: !!i3, after, menu, kept, cleared });
    }

    // Two parts far enough apart to tap each
    const parts = [];
    for (const h of hits.hits) {
      const w = { kiid: h.kiid, ...(await where(h.kiid)) };
      if (parts.every((o) => Math.hypot(o.x - w.x, o.y - w.y) > 8e6 && Math.hypot(o.x - w.x, o.y - w.y) < 25e6)) parts.push(w);
      if (parts.length === 2) break;
    }
    if (runs("E2")) {
      const [a, b] = parts;
      await zoomTo({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, 50);
      await select([a.kiid]);
      await tap(p, off(await place(a), 0, 0));
      const first = await selection();
      await press("Select More");
      const on = await p.page.locator("#stage .touch-bar button[aria-label='Select More']").getAttribute("aria-pressed");
      await sleep(350);
      await tap(p, await place(b));
      const two = await selection();
      await sleep(350);
      await tap(p, await place(b));
      const one = await selection();
      const [pa, pb] = [await place(a), await place(b)];
      const from = { x: Math.min(pa.x, pb.x) - 40, y: Math.min(pa.y, pb.y) - 40 };
      await down(p, from);
      await wait(p, HOLD);
      await glideless(p, from, { x: Math.max(pa.x, pb.x) + 40, y: Math.max(pa.y, pb.y) + 40 });
      await up(p);
      await until(async () => (await selection()).length > one.length, 5000);
      const box = await selection();
      await press("Clear Selection");
      await sleep(350);
      await tap(p, await place(a));
      await selection();
      await sleep(350);
      await tap(p, await place(b));
      const replaced = await selection();
      const off2 = await p.page.locator("#stage .touch-bar button[aria-label='Select More']").getAttribute("aria-pressed");
      step("E2 Select More: taps add and take away, a box adds, and it ends with the selection", {
        on: on === "true",
        adds: first.length === 1 && two.length === 2 && two.includes(first[0]),
        takesAway: one.length === 1 && one[0] === first[0],
        box: box.length > 1 && box.includes(first[0]),
        ends: replaced.length === 1 && off2 === "false",
      }, { first, two, one, box: box.length, replaced, on, off2 });
      await select([]);
    }

    if (runs("E3")) {
      await zoomTo(part, 40);
      await select([part.kiid]);
      await tap(p, await place(part));
      await select([part.kiid]);
      const s0 = await seq();
      await pressBar(p, "#stage", "Duplicate");
      const inHand = await until(async () => (await bar()) === "Rotate, Flip to Other Side, Cancel", 5000);
      await pressBar(p, "#stage", "Rotate");
      await sleep(200);
      await shot(p, "e3-in-hand");
      await pressBar(p, "#stage", "Cancel");
      await sleep(300);
      const s1 = await seq();
      await select([part.kiid]);
      await pressBar(p, "#stage", "Duplicate");
      await until(async () => (await bar()).endsWith("Side, Cancel"), 5000);
      const to = off(await place(part), -80, 60);
      await down(p, to);
      await glideless(p, to, off(to, -10, 10));
      await up(p);
      await until(async () => (await seq()) > s1, 5000);
      const [s2, copy] = [await seq(), await selection()];
      const at = copy.length === 1 && copy[0] !== part.kiid ? await place(await where(copy[0])) : null;
      if (s2 > s1) await undo();
      step("E3 a copy in hand: the bar turns it, Cancel drops it, lifting the finger places it", {
        inHand: inHand === true,
        dropped: s1 === s0,
        placed: (await editsSince(p, s1, s2)) === 1 && !!at && near(at, off(to, -10, 10 - 48), 35), // (KiCad picks it up by its nearest pad)
      }, { s0, s1, s2, copy, at, to });
      await select([]);
    }

    if (runs("E4")) {
      await zoomTo(part, 30);
      const s0 = await seq();
      await C(() => document.getElementById("tool-route").click());
      await sleep(200);
      await tap(p, off(middle, 0, 20));
      await sleep(200);
      if ((await bar()).startsWith("Finish")) await press("Cancel");
      const idle = await bar();
      // From a pad of the part
      const start = await C(async ([x, y]) => {
        const { collab } = window.sharedcopper;
        for (let r = 0; r < 12e6; r += 0.4e6)
          for (let a = 0; a < 6.283; a += 0.4) {
            const w = { x: x + r * Math.cos(a), y: y + r * Math.sin(a) };
            if ((await collab.candidates(w.x, w.y)).some((c) => c.class === "PAD" || c.type === "PAD")) return w;
          }
        return null;
      }, [part.x, part.y]);
      const at = start && (await place(start));
      if (at) await tap(p, at);
      await until(async () => (await bar()).startsWith("Finish Route"), 5000);
      const routing = await bar();
      const to = off(at ?? middle, -20, 70);
      await down(p, to);
      await glideless(p, to, off(to, -10, 0));
      await shot(p, "e4-route");
      await up(p);
      await sleep(200);
      await press("Undo Last Segment");
      await press("Cancel");
      const ended = await bar();
      const s1 = await seq();
      await press("Done");
      const left = { bar: await bar(), tool: await C(() => document.getElementById("tool-select")?.getAttribute("aria-pressed") ?? "") };
      step("E4 the route tool's bar", {
        idle: idle === "Switch Layer, Done",
        routing: routing === "Finish Route, Undo Last Segment, Place Via, Switch Layer, Flip Track Posture, Cancel",
        cancels: ended === "Switch Layer, Done" && s1 === s0,
        done: left.bar === "" && left.tool === "true",
      }, { start, at, idle, routing, ended, s0, s1, left });
    }

    if (runs("F9")) {
      await zoomTo(part, 40);
      await select([]);
      const at = await place(part);
      await tap(p, at);
      const tapped = await selection();
      // (It shows once the page has the selection's details)
      await until(async () => (await bar()) !== "", 5000);
      const byTouch = await bar();
      await sleep(800);
      await p.page.mouse.move(at.x, at.y);
      await p.page.mouse.down();
      await p.page.mouse.up();
      const on = await selection();
      const byMouse = await bar();
      await p.page.mouse.move(at.x - 100, at.y - 100);
      await select([]);
      await p.page.mouse.down();
      await p.page.mouse.move(at.x, at.y, { steps: 5 });
      await p.page.mouse.move(at.x + 100, at.y + 100, { steps: 5 });
      const during = await place(part);
      await p.page.mouse.up();
      const boxed = await selection();
      step("F9 a mouse clicks and draws a box as ever", { clicks: on.length === 1, box: boxed.includes(part.kiid), viewStays: near(during, at, 1), noBar: byTouch !== "" && byMouse === "" }, { on, tapped, at, boxed: boxed.length, byTouch, byMouse });
    }
    await p.page.close();
  }

  if (runs("G1") || runs("E5")) {
    const p = watch("Alice", await ctx.newPage());
    await p.page.goto(`${base}${site.projectUrl}?name=Alice&renderer=${renderer}`);
    await p.page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session?.connected, null, { timeout: 180000 });
    await ev(p, () => window.sharedcopper.project.setMode("sch"));
    // (The page remembers the sheet the board's steps were on)
    await ev(p, () => window.sharedcopper.project.showSheet(window.sharedcopper.project.sheets()[0].path));
    await sleep(500);
    const S = (fn, arg) => ev(p, fn, arg);
    const place = (w) => S(([x, y]) => window.sharedcopper.project.toClient(x, y), [w.x, w.y]);
    const selection = async () => {
      await S(() => window.sharedcopper.project.pane.view.inputSettled());
      return S(() => window.sharedcopper.project.tools.selection.slice());
    };
    const seq = async () => {
      await S(() => window.sharedcopper.project.session.settled(20000));
      return S(() => window.sharedcopper.project.session.serverSeq);
    };
    const sheet = await S(() => window.sharedcopper.project.current());
    const all = await S(() => window.sharedcopper.project.items());
    const symbol = all.find((i) => i.class === "SCH_SYMBOL" && i.parent === sheet.file);
    const pos = async () => {
      const i = (await S(() => window.sharedcopper.project.items())).find((x) => x.kiid === symbol.kiid);
      return { x: i.x, y: i.y };
    };
    const w0 = await pos();
    const zoom = () =>
      S(async ([x, y]) => {
        const { view } = window.sharedcopper.project.pane;
        const r = view.host.getBoundingClientRect();
        const k = (60 * 1e6) / r.width;
        await view.setViewport(x - (r.width / 2) * k, y - (r.height / 2) * k, k);
        await view.drawn();
      }, [w0.x, w0.y]);
    await zoom();
    const at = await place(w0);
    const s0 = await seq();
    await drag(p, at, off(at, 50, 60));
    const panned = await place(w0);
    const none = await selection();
    await zoom();
    await tap(p, at);
    const tapped = await selection();
    const drawing = await S(() => !!window.sharedcopper.project.drawing.active);
    await shot(p, "g1-tap");
    await sleep(400);
    await S((k) => window.sharedcopper.project.tools.select([k]), symbol.kiid);
    await selection();
    await drag(p, at, off(at, 60, 40));
    await selection();
    const s1 = await seq();
    const w1 = await pos();
    const k = await S(() => window.sharedcopper.project.pane.view.cssPerNm());
    await S(() => window.sharedcopper.project.undo());
    await until(async () => near(await pos(), w0, 1), 5000);
    await S(() => window.sharedcopper.project.tools.select([]));
    await zoom();
    const from = off(at, -110, -110);
    await down(p, from);
    await wait(p, HOLD);
    await glideless(p, from, off(at, 110, 110));
    await shot(p, "g1-box");
    await up(p);
    const boxed = await until(async () => (await selection()).includes(symbol.kiid), 5000);
    await S((k) => window.sharedcopper.project.tools.select([k]), symbol.kiid);
    const s2 = await seq();
    await selection();
    const bar = await barOf(p, "#sch-canvas");
    await shot(p, "e5-bar");
    await pressBar(p, "#sch-canvas", "Rotate");
    await until(async () => (await seq()) > s2, 5000);
    const s3 = await seq();
    await pressBar(p, "#sch-canvas", "More Actions");
    const menu = await p.page.getByRole("menuitem", { name: "Mirror Vertically" }).waitFor({ timeout: 5000 }).then(() => true, () => false);
    await shot(p, "e5-more");
    await p.page.keyboard.press("Escape");
    await sleep(200);
    await pressBar(p, "#sch-canvas", "Duplicate");
    const inHand = await until(async () => (await barOf(p, "#sch-canvas")) === "Rotate, Mirror Horizontally, Mirror Vertically", 5000);
    await sleep(200);
    await shot(p, "e5-in-hand");
    await p.page.locator("#sch-draw-hint button", { hasText: "Cancel" }).tap();
    await sleep(300);
    const s4 = await seq();
    await S(() => window.sharedcopper.project.undo());
    step("G1 E5 the schematic, and its edit bar", {
      pans: near(panned, off(at, 50, 60), 2),
      nothingSelected: none.length === 0,
      taps: tapped.length === 1 && !drawing,
      moves: s1 === s0 + 1 && near({ x: (w1.x - w0.x) * k, y: (w1.y - w0.y) * k }, { x: 60, y: 40 }, 25), // (it lands on the grid, or on a pin)
      undone: near(await pos(), w0, 1),
      box: boxed === true,
      buttons: bar === SELECTED("Rotate, Mirror Horizontally, Mirror Vertically"),
      turns: s3 === s2 + 1,
      menu: menu === true,
      inHand: inHand === true,
      dropped: s4 === s3,
    }, { bar, s2, s3, s4, menu, inHand, symbol, at, panned, none, tapped, drawing, s0, s1, w0, w1, boxed });
    await p.page.close();
  }

  if (runs("G2") || runs("E6")) {
    const p = watch("Alice", await ctx.newPage());
    await p.page.goto(`${base}${site.projectUrl}/-/drawing-sheets/${SHEET}?name=Alice`);
    await p.page.waitForFunction(() => window.sharedcopperSheet || document.body.classList.contains("lib-failed"), null, { timeout: 120000 });
    await sleep(500);
    const S = (fn, arg) => ev(p, fn, arg);
    const item = (name) => S((n) => {
      const i = window.sharedcopperSheet.painted().items.find((x) => x.state.name === n);
      const [x, y, w, h] = i.copies[0].box;
      return { kiid: i.kiid, x: x + w / 2, y: y + h / 2 };
    }, name);
    const place = (w) => S(([x, y]) => {
      const r = document.getElementById("canvas").getBoundingClientRect();
      const c = window.sharedcopperSheet.view.worldToCss(x * 1e6, y * 1e6);
      return { x: r.left + c.x, y: r.top + c.y };
    }, [w.x, w.y]);
    const selection = async () => {
      await S(() => window.sharedcopperSheet.idle());
      return S(() => window.sharedcopperSheet.tools.selection.slice());
    };
    const seq = async () => {
      await selection();
      await S(() => window.sharedcopperSheet.session.settled(20000));
      return S(() => window.sharedcopperSheet.session.serverSeq);
    };
    const title = await item("title");
    const [s0, at] = [await seq(), await place(title)];
    await drag(p, at, off(at, 30, 40));
    const panned = await place(title);
    const none = await selection();
    await drag(p, off(at, 30, 40), at);
    // (Beside the text: a finger isn't that exact)
    await tap(p, off(at, 0, 14));
    const tapped = await selection();
    await sleep(400);
    await drag(p, at, off(at, 30, 30));
    const s1 = await seq();
    const moved = await place(await item("title"));
    await shot(p, "g2-moved");
    await S(() => window.sharedcopperSheet.tools.select([]));
    const [t, o] = [await place(await item("title")), await place(await item("other"))];
    const a = { x: Math.min(t.x, o.x) - 30, y: Math.min(t.y, o.y) - 20 };
    const b = { x: Math.max(t.x, o.x) + 30, y: Math.max(t.y, o.y) + 20 };
    await down(p, a);
    await wait(p, HOLD);
    await glideless(p, a, b);
    await shot(p, "g2-box");
    await up(p);
    const boxed = await selection();
    const count = () => S(() => window.sharedcopperSheet.painted().items.length);
    const bar = await barOf(p, "#canvas");
    await shot(p, "e6-bar");
    await pressBar(p, "#canvas", "Delete");
    await seq();
    const [left, gone] = [await count(), await barOf(p, "#canvas")];
    step("G2 E6 the drawing sheet, and its edit bar", {
      pans: near(panned, off(at, 30, 40), 2),
      nothingSelected: none.length === 0,
      taps: tapped.length === 1 && tapped[0] === title.kiid,
      moves: s1 === s0 + 1 && near(moved, off(at, 30, 30), 8),
      box: boxed.length >= 2,
      buttons: bar === SELECTED("Rotate"),
      deletes: left === 1 && gone === "",
    }, { bar, left, gone, at, panned, none, tapped, s0, s1, moved, boxed });
    await p.page.close();
  }
  if (["P1", "P2", "P3", "P4", "P5"].some(runs)) {
    // (Which panel is open is remembered: a browser of its own)
    const phone = await context("Alice", PHONE);
    const p = watch("Alice", await phone.newPage());
    const S = (fn, arg) => ev(p, fn, arg);
    const openBoard = async () => {
      // (The page may get another process, which the old session's touches don't reach)
      cdp.delete(p.page);
      await p.page.goto(`${base}${site.projectUrl}?name=Alice&renderer=${renderer}&view=board`);
      await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.project?.session, null, { timeout: 180000 });
      await S(() => window.sharedcopper.project.setMode("board"));
      await sleep(500);
    };
    /** What's on the screen: the canvas's height, the panel's, the panel's text, the bar's buttons, and which is open. */
    const screen = (q = p) =>
      ev(q, () => {
        const layout = document.querySelector(".with-panes");
        const shown = [...layout.querySelectorAll(":scope > :not(.pane-stage, .pane-bar)")].filter((e) => e.checkVisibility());
        return {
          canvas: document.querySelector(".pane-stage").getBoundingClientRect().height,
          panel: shown.reduce((n, e) => n + e.getBoundingClientRect().height, 0),
          panels: shown.length,
          says: shown.map((e) => e.innerText).join(" ").replace(/\s+/g, " ").slice(0, 200),
          names: [...document.querySelectorAll(".pane-tabs button")].map((b) => b.textContent),
          open: [...document.querySelectorAll('.pane-tabs [aria-expanded="true"]')].map((b) => b.textContent).join(),
          wide: document.documentElement.scrollWidth,
          widest: [...document.querySelectorAll("body *")].filter((e) => e.checkVisibility() && e.getBoundingClientRect().right > 391 && !e.closest(".toolbar-strip, .pane-tabs, .sch-draw, .lib-draw")).slice(0, 4).map((e) => `${e.tagName}#${e.id}.${e.className}`),
          toolbar: document.querySelector(".toolbar").getBoundingClientRect().height,
        };
      });
    const pane = (name, q = p) => q.page.locator(".pane-tabs button", { hasText: new RegExp(`^${name}$`) }).tap();
    const grip = async (q = p) => {
      const r = await q.page.locator(".pane-bar").boundingBox();
      return { x: r.x + r.width / 2, y: r.y + 6 };
    };
    await openBoard();

    if (runs("P1")) {
      /** Where the board is that's in the middle of the canvas. */
      const middleOf = async () => {
        await sleep(300);
        await S(() => window.sharedcopper.collab.view.drawn());
        return S(() => {
          const r = document.getElementById("stage").getBoundingClientRect();
          return window.sharedcopper.collab.view.worldAt(r.width / 2, r.height / 2);
        });
      };
      const first = await screen();
      const m0 = await middleOf();
      await shot(p, "p1-folded");
      await pane("Layers");
      const m1 = await middleOf();
      const layers = await screen();
      await shot(p, "p1-layers");
      await pane("Inspector");
      const inspector = await screen();
      await shot(p, "p1-inspector");
      await pane("Inspector");
      const folded = await screen();
      // The phone on its side
      await p.page.setViewportSize({ width: 844, height: 390 });
      await sleep(500);
      const side = await screen();
      await pane("Layers");
      const sideOpen = await screen();
      await sleep(300);
      await shot(p, "p1-side");
      await pane("Layers");
      await p.page.setViewportSize(PHONE.viewport);
      step("P1 the canvas has the screen, and one panel at a time opens under it", {
        room: first.canvas > 500 && first.open === "" && first.panels === 0,
        names: ["Inspector", "Layers", "Display", "Selection Filter", "History"].every((n) => first.names.includes(n)) && !first.names.includes("Sheets"),
        layers: layers.open === "Layers" && layers.panels === 1 && layers.panel > 200 && /top_copper/.test(layers.says) && !/Selection/.test(layers.says),
        inspector: inspector.open === "Inspector" && inspector.panels === 1 && /Ratsnest/.test(inspector.says),
        middle: near(m0, m1, 1e6),
        folds: folded.open === "" && folded.canvas === first.canvas,
        side: side.canvas > 200 && side.wide <= 844 && sideOpen.panels === 1 && sideOpen.canvas > 90,
        fits: [first, layers, inspector].every((s) => s.wide <= 390 && s.toolbar < 100),
      }, { first, layers, inspector, folded, side, sideOpen, m0, m1 });
    }

    if (runs("P2")) {
      await pane("Layers");
      const at = await grip();
      const before = await screen();
      await drag(p, at, off(at, 0, -140));
      const higher = await screen();
      await shot(p, "p2-higher");
      await openBoard();
      const again = await screen();
      const low = await grip();
      await drag(p, low, { x: low.x, y: 770 });
      const folded = await screen();
      const from = await grip();
      await drag(p, from, off(from, 0, -200));
      const pulled = await screen();
      step("P2 the bar follows a finger, folds, and is remembered", {
        higher: Math.abs(higher.panel - before.panel - 140) < 4 && higher.open === "Layers",
        remembered: Math.abs(again.panel - higher.panel) < 4 && again.open === "Layers",
        folds: folded.open === "" && folded.panels === 0,
        pulls: pulled.open === "Layers" && Math.abs(pulled.panel - 200) < 12,
      }, { before, higher, again, folded, pulled });
      await pane("Layers");
    }

    if (runs("P3")) {
      const kiid = await S(async () => (await window.sharedcopper.collab.client.request("sharedcopper.pcbfind.v1.Find", { find: "R", values: false, texts: false, markers: false, nets: false })).hits[0].kiid);
      await S((k) => window.sharedcopper.collab.tool.select([k]), kiid);
      const stage = await p.page.locator("#stage").boundingBox();
      await down(p, { x: 200, y: stage.y + 40 });
      await glideless(p, { x: 200, y: stage.y + 40 }, { x: 210, y: stage.y + 70 });
      await up(p);
      await pressBar(p, "#stage", "More Actions");
      await p.page.getByRole("menuitem", { name: /^Properties/ }).first().tap();
      await sleep(400);
      const inspector = await screen();
      const typing = await S(() => document.activeElement?.tagName === "INPUT");
      await shot(p, "p3-properties");
      await pane("Inspector");
      await p.page.locator("#drc").tap();
      await p.page.locator("#drc-panel").waitFor({ timeout: 10000 });
      const drc = await screen();
      await shot(p, "p3-drc");
      await pane("Inspector");
      await p.page.locator("#settings-btn").tap();
      await sleep(200);
      const settings = await p.page.locator("#settings-popover").boundingBox();
      await shot(p, "p3-settings");
      await p.page.locator("#settings-btn").tap();
      step("P3 a panel that's asked for opens", {
        properties: inspector.open === "Inspector" && !typing,
        drc: drc.open === "Inspector",
        settings: settings.x >= 0 && settings.x + settings.width <= 390 && settings.y > 0 && settings.y + settings.height <= 780,
      }, { inspector, typing, drc, settings });
    }

    if (runs("P5")) {
      await S(() => window.sharedcopper.project.setMode("board"));
      await p.page.locator("#tool-zone").tap();
      await sleep(300);
      const zone = await S(() => [...document.querySelectorAll("#stage .draw-hint-text")].filter((e) => e.checkVisibility()).map((e) => e.textContent).join(" "));
      await shot(p, "p5-zone");
      await p.page.locator("#tool-select").tap();
      const status = await S(() => document.getElementById("status").textContent);
      step("P5 a hint says tap", { zone: /Tap the first corner/.test(zone) && !/click/i.test(zone) }, { zone, status });
    }

    if (runs("P4")) {
      await S(() => window.sharedcopper.project.setMode("sch"));
      await sleep(800);
      const sch = await screen();
      await pane("Sheets");
      const sheets = await screen();
      await shot(p, "p4-sheets");
      await pane("Properties");
      const properties = await screen();
      await shot(p, "p4-sch-properties");
      await pane("Properties");
      const s = watch("Alice", await phone.newPage());
      await s.page.goto(`${base}${site.projectUrl}/-/drawing-sheets/${SHEET}?name=Alice`);
      await s.page.waitForFunction(() => window.sharedcopperSheet || document.body.classList.contains("lib-failed"), null, { timeout: 120000 });
      await sleep(300);
      const items = await screen(s);
      await shot(s, "p4-sheet");
      await pane("Items", s);
      const wks = await screen(s);
      const l = watch("Alice", await phone.newPage());
      await l.page.goto(`${base}${site.projectUrl}/-/footprints?kicad=Resistor_SMD&name=Alice`);
      await l.page.waitForFunction(() => document.querySelectorAll("#parts [role=option]").length || document.body.classList.contains("lib-failed"), null, { timeout: 120000 });
      await l.page.locator("#parts [role=option]").first().tap();
      await sleep(800);
      const parts = await screen(l);
      await shot(l, "p4-library");
      await pane("Details", l);
      const details = await screen(l);
      await shot(l, "p4-library-details");
      const one = (x, name) => x.open === name && x.panels === 1 && x.wide <= 390;
      step("P4 the other editors' panels", {
        schematic: sch.open === "" && sch.canvas > 480 && ["Sheets", "Properties", "Selection Filter"].every((n) => sch.names.includes(n)) && !sch.names.includes("Layers"),
        sheets: one(sheets, "Sheets") && !/Selection/i.test(sheets.says),
        properties: one(properties, "Properties"),
        sheet: one(items, "Items") && wks.open === "" && wks.canvas > 500,
        library: one(parts, "Library") && one(details, "Details") && parts.canvas > 300,
      }, { sch, sheets, properties, items, wks, parts, details });
      await s.page.close();
      await l.page.close();
    }
    await phone.close();
  }
  if (runs("M1")) {
    const small = await context("Alice", PHONE);
    await small.route("**/core.worker*", async (route) => {
      const r = await route.fetch();
      const refuse = `{ const Memory = WebAssembly.Memory; WebAssembly.Memory = new Proxy(Memory, { construct(M, [d]) {
        const mb = d.maximum / 16;
        console.log("memory", mb);
        if (mb > 1024) throw new RangeError("Out of memory");
        return new M(d);
      } }); }\n`;
      await route.fulfill({ response: r, body: refuse + (await r.text()) });
    });
    const p = watch("Alice", await small.newPage());
    const asked = [];
    p.page.on("console", (m) => /^memory \d/.test(m.text()) && asked.push(Number(m.text().slice(7))));
    await p.page.goto(`${base}${site.projectUrl}?name=Alice&renderer=${renderer}&view=board`);
    await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected, null, { timeout: 180000 });
    const found = await ev(p, async () => (await window.sharedcopper.collab.client.request("sharedcopper.pcbfind.v1.Find", { find: "R", values: false, texts: false, markers: false, nets: false })).hits.length);
    step("M1 a browser that refuses 4 GB of shared memory opens the board with less", { asked: asked.join() === "4096,2048,1024", found: found > 0 }, { asked, found });
    await small.close();
  }
  step("no page errors", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
