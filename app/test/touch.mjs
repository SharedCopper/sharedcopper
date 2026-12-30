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
//   G1  the schematic: move the sheet, tap, move a symbol, a selection box; no wire starts from a tap on a pin
//   G2  the drawing sheet: the same
//
//   node touch.mjs <library-editor.mjs's arguments>
import { join } from "node:path";
import { base, context, crashed, createProject, ev, finish, out, pageErrors, renderer, runs, site, sleep, step, until, watch } from "./library-harness.mjs";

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
async function send(p, type, points) {
  if (!cdp.has(p.page)) cdp.set(p.page, await p.page.context().newCDPSession(p.page));
  await cdp.get(p.page).send("Input.dispatchTouchEvent", { type, touchPoints: points.map((t, id) => ({ x: t.x, y: t.y, id: t.id ?? id })) });
}
const down = (p, ...points) => send(p, "touchStart", points);
const move = (p, ...points) => send(p, "touchMove", points);
/** @a lifted: which fingers, with their ids; none for all of them. */
const up = (p, ...lifted) => send(p, "touchEnd", lifted);
const between = (a, b, f) => ({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
/** One finger from @a a to @a b, held still for @a pause at the end so that nothing glides. */
async function glideless(p, a, b, { steps = 6, pause = 150 } = {}) {
  for (let i = 1; i <= steps; i++) {
    await move(p, between(a, b, i / steps));
    await sleep(16);
  }
  await sleep(pause);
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

  if (["F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9"].some(runs)) {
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
        await sleep(12);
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
        await sleep(16);
      }
      const k1 = await C(() => window.sharedcopper.collab.view.cssPerNm());
      const same = await place(part);
      // Both down, then one is lifted and the other goes on
      for (let i = 1; i <= 5; i++) await move(p, off(a, -40, 8 * i), off(b, 40, 8 * i));
      await sleep(60);
      const lower = await place(part);
      await up(p, { ...off(b, 40, 40), id: 1 });
      await move(p, off(a, -40, 60));
      await move(p, off(a, -40, 80));
      await sleep(150);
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
        oneEdit: s1 === s0 + 1,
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
      await sleep(HOLD);
      const ring = await mark(p, "#stage");
      await shot(p, "f5-held");
      await up(p);
      const menu = await p.page.getByRole("menuitem", { name: "Flip / Change Side" }).waitFor({ timeout: 5000 }).then(() => true, () => false);
      await shot(p, "f5-menu");
      await p.page.keyboard.press("Escape");
      await sleep(200);
      await select([]);
      const from = off(at, -90, -90);
      await down(p, from);
      await sleep(HOLD);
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
      await move(p, off(at, 14, 0));
      await move(p, off(at, 24, 0));
      await down(p, off(at, 24, 0), off(at, 24, 90));
      await move(p, off(at, 24, 20), off(at, 24, 110));
      await sleep(50);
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
        await sleep(16);
      }
      const k1 = await C(() => window.sharedcopper.collab.view.cssPerNm());
      await sleep(60);
      await up(p);
      await selection();
      const [s1, end] = [await seq(), await place(await where(part.kiid))];
      await C(() => window.sharedcopper.collab.undo?.() ?? window.sharedcopper.collab.session.undo());
      await until(async () => near(await where(part.kiid), w0, 1), 5000);
      step("F6 a second finger takes the view: at once, the part goes back; later, it's still in hand", {
        back: back.seq === s0 && near(back.at, w0, 1),
        zoomed: Math.abs(k1 / k0 - 2) < 0.1,
        inHand: s1 === s0 + 1 && near(end, off(at2, 60, 0), 25),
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

    if (runs("F9")) {
      await zoomTo(part, 40);
      await select([]);
      const at = await place(part);
      await p.page.mouse.move(at.x, at.y);
      await p.page.mouse.down();
      await p.page.mouse.up();
      const on = await selection();
      await p.page.mouse.move(at.x - 100, at.y - 100);
      await select([]);
      await p.page.mouse.down();
      await p.page.mouse.move(at.x, at.y, { steps: 5 });
      await p.page.mouse.move(at.x + 100, at.y + 100, { steps: 5 });
      const during = await place(part);
      await p.page.mouse.up();
      const boxed = await selection();
      step("F9 a mouse clicks and draws a box as ever", { clicks: on.length === 1, box: boxed.includes(part.kiid), viewStays: near(during, at, 1) }, { on, boxed });
    }
    await p.page.close();
  }

  if (runs("G1")) {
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
    await sleep(HOLD);
    await glideless(p, from, off(at, 110, 110));
    await shot(p, "g1-box");
    await up(p);
    const boxed = await until(async () => (await selection()).includes(symbol.kiid), 5000);
    step("G1 the schematic", {
      pans: near(panned, off(at, 50, 60), 2),
      nothingSelected: none.length === 0,
      taps: tapped.length === 1 && !drawing,
      moves: s1 === s0 + 1 && near({ x: (w1.x - w0.x) * k, y: (w1.y - w0.y) * k }, { x: 60, y: 40 }, 25), // (it lands on the grid, or on a pin)
      undone: near(await pos(), w0, 1),
      box: boxed === true,
    }, { symbol, at, panned, none, tapped, drawing, s0, s1, w0, w1, boxed });
    await p.page.close();
  }

  if (runs("G2")) {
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
    await sleep(HOLD);
    await glideless(p, a, b);
    await shot(p, "g2-box");
    await up(p);
    const boxed = await selection();
    step("G2 the drawing sheet", {
      pans: near(panned, off(at, 30, 40), 2),
      nothingSelected: none.length === 0,
      taps: tapped.length === 1 && tapped[0] === title.kiid,
      moves: s1 === s0 + 1 && near(moved, off(at, 30, 30), 8),
      box: boxed.length >= 2,
    }, { at, panned, none, tapped, s0, s1, moved, boxed });
    await p.page.close();
  }
  step("no page errors", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
