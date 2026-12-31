// SPDX-License-Identifier: AGPL-3.0-or-later
// Follow mode (B8; app/src/collab/follow.ts), with the document server (data dir) and three people's headless pages on
// KiCad's complex_hierarchy demo.
//   W1  the toolbar shows who is here, once each though a project has two documents; hovering says what a click does
//   W2  Alice follows Bob: her board goes where his does, all of what he sees in view, with his color around it
//   W3  Bob turns to a sheet, moves there, and enters another: so does Alice
//   W4  her own wheel, a press on the canvas, Esc, the chip's button, his face again, and Zoom to Fit each end it, and
//       her view stays where it is
//   W5  two who follow each other stand still, and somebody who follows a follower sees what the first one sees
//   W6  Bob in 3D: Alice is told; and when he leaves
//   W7  with less motion asked for, the view jumps
//   W8  a phone follows a large screen
//   W9  a library: to the symbol and the unit that Bob has open; the drawing sheet; and picking another symbol ends it
//   W10 more people than fit: the rest are in a menu
//
//   node follow.mjs <library-editor.mjs's arguments>
import { join } from "node:path";
import { base, context, crashed, createProject, ev, finish, openLibrary, out, pageErrors, pick, renderer, runs, site, sleep, step, until, watch } from "./library-harness.mjs";

const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
async function open(name, o = {}) {
  const ctx = await context(name, o);
  const p = watch(name, await ctx.newPage());
  p.ctx = ctx;
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=board`);
  await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.project?.session?.connected, null, { timeout: 180000 });
  await show(p, "board");
  return p;
}
const show = (p, view) => p.page.click(`#view-switch [data-mode="${view}"]`);
const mode = (p) => ev(p, () => document.getElementById("stages").dataset.mode);
/** What a canvas shows: its middle and size, nm. */
const seen = (p, which = "board") =>
  ev(p, (which) => {
    const view = which === "board" ? window.sharedcopper.collab.view : window.sharedcopper.project.pane;
    const el = document.getElementById(which === "board" ? "stage" : "sch-canvas");
    const v = view.viewport();
    return { x: v.cx, y: v.cy, w: el.clientWidth * v.nmPerCssPixel, h: el.clientHeight * v.nmPerCssPixel, nm: v.nmPerCssPixel, sheet: window.sharedcopper.project.current()?.path };
  }, which);
const goTo = (p, cx, cy, nmPerCssPixel, which = "board") =>
  ev(p, ([vp, which]) => (which === "board" ? window.sharedcopper.collab.view.showViewport(vp) : window.sharedcopper.project.pane.setViewport(vp)), [{ cx, cy, nmPerCssPixel }, which]);
/** Is all of what @a a sees in @a b's view, as large as it goes? */
const holds = (b, a) => {
  const slack = 2 * b.nm;
  return Math.abs(a.x - b.x) < slack && Math.abs(a.y - b.y) < slack && b.w > a.w - slack && b.h > a.h - slack && (Math.abs(b.w - a.w) < slack || Math.abs(b.h - a.h) < slack);
};
const caughtUp = (b, a, which = "board") => until(async () => holds(await seen(b, which), await seen(a, which)), 8000);
const face = (p, name) => p.page.locator(`#peers-avatars button[aria-label="Follow ${name}"]`);
const chip = (p) => ev(p, () => document.querySelector(".follow-frame:not([hidden]) .follow-chip span")?.textContent ?? "");
const follow = async (p, name) => {
  await until(() => face(p, name).count(), 10000);
  await face(p, name).click();
};
const still = async (p, which = "board") => {
  const a = await seen(p, which);
  await sleep(400);
  const b = await seen(p, which);
  return Math.abs(a.x - b.x) < a.nm && Math.abs(a.y - b.y) < a.nm && Math.abs(a.nm / b.nm - 1) < 0.001;
};

const LIBRARY = "libs/Parts.kicad_sym";
const unit = (name, w) => `(symbol "${name}" (rectangle (start -${w} 5.08) (end ${w} -5.08) (stroke (width 0.254) (type default)) (fill (type background))))`;
const SYMBOLS = `(kicad_symbol_lib (version 20251024) (generator "kicad_symbol_editor") (generator_version "10.0")
  (symbol "Two" (exclude_from_sim no) (in_bom yes) (on_board yes) (property "Reference" "U" (at 0 7.62 0)) (property "Value" "Two" (at 0 -7.62 0)) ${unit("Two_1_1", 7.62)} ${unit("Two_2_1", 5.08)})
  (symbol "One" (exclude_from_sim no) (in_bom yes) (on_board yes) (property "Reference" "U" (at 0 7.62 0)) (property "Value" "One" (at 0 -7.62 0)) ${unit("One_1_1", 2.54)}))
`;
const SHEET = "company.kicad_wks";
const WKS = `(kicad_wks (version 20231118) (generator "pl_editor") (generator_version "9.0")
  (setup (textsize 1.5 1.5) (linewidth 0.15) (textlinewidth 0.15) (left_margin 10) (right_margin 10) (top_margin 10) (bottom_margin 10))
  (rect (name "border") (start 0 0 ltcorner) (end 0 0) (comment "The border"))
  (tbtext "Title" (name "title") (pos 150 90) (font (size 8 8))))
`;

try {
  await createProject(LIBRARY, { [LIBRARY]: SYMBOLS, [SHEET]: WKS }, "");
  const [alice, bob] = await Promise.all([open("Alice"), open("Bob", { viewport: { width: 1000, height: 900 } })]);
  const at = await seen(bob);

  if (runs("W1")) {
    const people = (p) => ev(p, () => [...document.querySelectorAll("#peers-avatars > *")].map((e) => `${e.tagName} ${e.getAttribute("aria-label")}`));
    const both = await until(async () => (await people(alice)).join() === "BUTTON Alice (you),BUTTON Follow Bob", 8000);
    await face(alice, "Bob").hover();
    const tip = await until(() => ev(alice, () => [...document.querySelectorAll(".tooltip:not([hidden])")].some((t) => t.textContent === "Follow Bob")), 3000);
    // Bob's pointer moving about doesn't take the button away from under Alice's
    await ev(alice, () => (window.face = document.querySelector('#peers-avatars [aria-label="Follow Bob"]')));
    const s = await bob.page.locator("#stage").boundingBox();
    for (let i = 0; i < 8; i++) await bob.page.mouse.move(s.x + 200 + i * 20, s.y + 200);
    await sleep(200);
    const kept = await ev(alice, () => window.face.isConnected);
    step("W1 the toolbar shows who is here, and what a click on them does", { both, tip, kept }, { people: await people(alice) });
  }

  if (runs("W2")) {
    await follow(alice, "Bob");
    const came = await caughtUp(alice, bob);
    await goTo(bob, at.x + 12e6, at.y - 9e6, at.nm / 5);
    const moved = await caughtUp(alice, bob);
    // His own wheel
    const s = await bob.page.locator("#stage").boundingBox();
    await bob.page.mouse.move(s.x + 300, s.y + 300);
    for (let i = 0; i < 6; i++) {
      await bob.page.mouse.wheel(0, i < 3 ? -120 : 90);
      await sleep(60);
    }
    const wheeled = await caughtUp(alice, bob);
    const frame = await ev(alice, () => {
      const f = document.querySelector(".follow-frame");
      const r = f.getBoundingClientRect();
      const s = document.getElementById("stages").getBoundingClientRect();
      return { color: getComputedStyle(f).borderTopColor, around: Math.abs(r.width - s.width) < 1 && Math.abs(r.height - s.height) < 1 };
    });
    const color = await face(alice, "Bob").evaluate((e) => getComputedStyle(e).backgroundColor);
    const known = await until(() => ev(bob, () => [...document.querySelectorAll(".tooltip")].some((t) => t.textContent === "Alice is following you")), 4000);
    await shot(alice, "following");
    step(
      "W2 Alice's board goes where Bob's does",
      { came, moved, wheeled, says: (await chip(alice)) === "Following Bob", pressed: (await face(alice, "Bob").getAttribute("aria-pressed")) === "true", around: frame.around, "his color": frame.color === color, known },
      { alice: await seen(alice), bob: await seen(bob), frame, color },
    );
    await alice.page.keyboard.press("Escape");
  }

  if (runs("W3")) {
    await follow(alice, "Bob");
    const sheets = await ev(bob, () => window.sharedcopper.project.pane.sheets.map((s) => s.path));
    await show(bob, "sch");
    const turned = await until(async () => (await mode(alice)) === "sch", 8000);
    await goTo(bob, 100e6, 80e6, 60000, "sch");
    const sheet = await caughtUp(alice, bob, "sch");
    // (While her view is still on its way to where he was)
    await goTo(bob, 60e6, 60e6, 30000, "sch");
    await ev(bob, (path) => window.sharedcopper.project.showSheet(path), sheets[1]);
    const entered = await until(async () => (await seen(alice, "sch")).sheet === sheets[1], 8000);
    await goTo(bob, 120e6, 90e6, 50000, "sch");
    const there = await caughtUp(alice, bob, "sch");
    await shot(alice, "sheet");
    await show(bob, "board");
    const back = await until(async () => (await mode(alice)) === "board", 8000);
    step("W3 to his sheet, into another, and back to the board", { turned, sheet, entered, there, back }, { sheets, alice: await seen(alice, "sch"), bob: await seen(bob, "sch") });
    await alice.page.keyboard.press("Escape");
  }

  if (runs("W4")) {
    const s = await alice.page.locator("#stage").boundingBox();
    const middle = [s.x + s.width / 2, s.y + s.height / 2];
    const ends = {
      wheel: async () => {
        await alice.page.mouse.move(...middle);
        await alice.page.mouse.wheel(0, 120);
      },
      press: () => alice.page.mouse.click(...middle),
      Esc: () => alice.page.keyboard.press("Escape"),
      button: () => alice.page.click(".follow-stop"),
      "his face": () => face(alice, "Bob").click(),
      fit: () => alice.page.click("#fit"),
      "fit on the way": () => ev(alice, () => document.getElementById("fit").click()),
    };
    const checks = {};
    for (const [name, end] of Object.entries(ends)) {
      await follow(alice, "Bob");
      await goTo(bob, at.x + 5e6, at.y, at.nm / 3);
      const way = name.endsWith("on the way");
      const from = await seen(alice);
      const on = (way ? await until(async () => (await seen(alice)).nm !== from.nm, 4000) : await caughtUp(alice, bob)) && (await chip(alice)) === "Following Bob";
      if (!way) await sleep(150);
      await end();
      const off = await until(async () => !(await chip(alice)), 3000);
      await goTo(bob, at.x - 20e6, at.y + 4e6, at.nm / 2);
      checks[name] = on && off && (await still(alice)) && !holds(await seen(alice), await seen(bob));
    }
    step("W4 her own move ends it, and her view stays", checks);
  }

  if (runs("W5")) {
    const cara = await open("Cara");
    await follow(alice, "Bob");
    await follow(cara, "Alice");
    await goTo(bob, at.x + 3e6, at.y + 3e6, at.nm / 4);
    const chain = (await caughtUp(alice, bob)) && (await caughtUp(cara, bob));
    const before = await seen(bob);
    await follow(bob, "Alice");
    const says = await until(async () => (await chip(bob)) === "You and Alice follow each other", 4000);
    await sleep(600);
    const calm = (await still(bob)) && (await still(alice)) && Math.abs((await seen(bob)).nm / before.nm - 1) < 0.01;
    step("W5 a follower's follower sees the first one's view, and two who follow each other stand still", { chain, says, calm }, { bob: await seen(bob), alice: await seen(alice), before });
    for (const p of [alice, bob]) await p.page.keyboard.press("Escape");
    await cara.ctx.close();
  }

  if (runs("W6")) {
    await follow(alice, "Bob");
    await show(bob, "3d");
    const told = await until(async () => (await chip(alice)) === "Bob is in the 3D view", 20000);
    const stays = (await mode(alice)) === "board";
    await bob.ctx.close();
    const left = await until(async () => !(await chip(alice)) && (await alice.page.textContent("#status")) === "Bob left, so you stopped following", 8000);
    const gone = await until(async () => (await face(alice, "Bob").count()) === 0, 5000);
    step("W6 Bob in 3D, then gone", { told, stays, left, gone }, { status: await alice.page.textContent("#status") });
  }

  if (runs("W7") || runs("W8")) {
    const dan = await open("Dan", { viewport: { width: 1600, height: 900 } });
    if (runs("W7")) {
      const eve = await open("Eve", { reducedMotion: "reduce" });
      await follow(eve, "Dan");
      await caughtUp(eve, dan);
      await ev(eve, () => {
        window.steps = new Set();
        const v = window.sharedcopper.collab.view;
        const set = v.showViewport.bind(v);
        v.showViewport = (vp) => (window.steps.add(JSON.stringify(vp)), set(vp));
      });
      await goTo(dan, at.x + 9e6, at.y, at.nm / 3);
      const came = await caughtUp(eve, dan);
      const n = await ev(eve, () => window.steps.size);
      step("W7 with less motion asked for, the view jumps", { came, once: n > 0 && n <= 3 }, { n });
      await eve.ctx.close();
    }
    if (runs("W8")) {
      const fay = await open("Fay", { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
      await until(() => face(fay, "Dan").count(), 10000);
      await face(fay, "Dan").tap();
      await goTo(dan, at.x + 2e6, at.y, at.nm / 2);
      const came = await caughtUp(fay, dan);
      const fits = await ev(fay, () => {
        const c = document.querySelector(".follow-chip").getBoundingClientRect();
        const b = document.querySelector('#peers-avatars [aria-label="Follow Dan"]').getBoundingClientRect();
        return { chip: c.left >= 0 && c.right <= innerWidth, face: b.right <= innerWidth && b.width >= 24, page: document.documentElement.scrollWidth === innerWidth };
      });
      await shot(fay, "phone");
      await fay.page.locator(".follow-stop").tap();
      const off = await until(async () => !(await chip(fay)), 3000);
      step("W8 a phone follows a large screen", { came, ...fits, off });
    }
  }
  if (runs("W9")) {
    const url = `${site.projectUrl}/-/symbols/${LIBRARY}`;
    const [ann, ben] = await Promise.all([openLibrary("Ann", { url: `${url}?symbol=One` }), openLibrary("Ben", { url: `${url}?symbol=Two`, context: { viewport: { width: 1100, height: 700 } } })]);
    const lib = (p) =>
      ev(p, () => {
        const v = window.sharedcopperLibrary.view.viewport();
        const c = document.getElementById("canvas");
        return { x: v.cx, y: v.cy, w: c.clientWidth * v.nmPerCssPixel, h: c.clientHeight * v.nmPerCssPixel, nm: v.nmPerCssPixel, part: window.sharedcopperLibrary.editor.current?.name };
      });
    const view = (p, cx, cy, nmPerCssPixel) => ev(p, (vp) => window.sharedcopperLibrary.view.showViewport(vp), { cx, cy, nmPerCssPixel });
    const together = (part) => until(async () => (await lib(ann)).part === part && holds(await lib(ann), await lib(ben)), 8000);
    const pressed = (p, name) => ev(p, (name) => [...document.querySelectorAll("#canvas-bar [role=radio]")].some((r) => r.textContent === name && r.getAttribute("aria-checked") === "true"), name);
    await follow(ann, "Ben");
    const came = await together("Two");
    const first = [await lib(ann), await lib(ben), await chip(ann)];
    await ben.page.locator('#canvas-bar [role=radio]', { hasText: "Unit B" }).click();
    await view(ben, 1e6, 2e6, 15000);
    const unitB = (await until(() => pressed(ann, "Unit B"), 8000)) && (await together("Two"));
    await shot(ann, "library");
    await pick(ben, "One");
    const other = await together("One");
    await pick(ann, "Two");
    const off = await until(async () => !(await chip(ann)), 3000);
    await view(ben, 3e6, 2e6, 12000);
    await sleep(300);
    const mine = (await lib(ann)).part === "Two";
    const units = await ev(ben, () => document.querySelector("#canvas-bar").textContent);
    await Promise.all([ann.page.close(), ben.page.close()]);

    const sheets = await Promise.all(["Ann", "Ben"].map(async (name) => {
      const p = watch(name, await (await context(name, name === "Ben" ? { viewport: { width: 1000, height: 700 } } : {})).newPage());
      await p.page.goto(`${base}${site.projectUrl}/-/drawing-sheets/${SHEET}?name=${name}`);
      await p.page.waitForFunction(() => window.sharedcopperSheet?.session?.connected, null, { timeout: 60000 });
      return p;
    }));
    const paper = (p) => ev(p, () => {
      const v = window.sharedcopperSheet.view.viewport();
      const c = document.getElementById("canvas");
      return { x: v.cx, y: v.cy, w: c.clientWidth * v.nmPerCssPixel, h: c.clientHeight * v.nmPerCssPixel, nm: v.nmPerCssPixel };
    });
    await follow(sheets[0], "Ben");
    await ev(sheets[1], () => window.sharedcopperSheet.view.showViewport({ cx: 150e6, cy: 90e6, nmPerCssPixel: 60000 }));
    const drawn = await until(async () => holds(await paper(sheets[0]), await paper(sheets[1])), 8000);
    // Closer than a wider canvas can go is as close as it goes
    await shot(sheets[0], "drawing-sheet");
    step("W9 a library's symbol and unit, and a drawing sheet", { came, unitB, other, off, mine, drawn }, { units, first });
    await Promise.all(sheets.map((p) => p.page.context().close()));
  }

  if (runs("W10")) {
    const phone = await open("Gil", { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
    const others = [];
    for (const name of ["Hal", "Ian", "Jo"]) others.push(await open(name));
    const more = phone.page.locator("#peers-avatars .peers-more");
    await until(async () => (await more.count()) && (await phone.page.locator("#peers-avatars button").count()) === 4, 10000);
    const count = await more.textContent();
    await more.tap();
    const names = await phone.page.locator(".popup-menu [role=menuitem]").allTextContents();
    await phone.page.locator(".popup-menu [role=menuitem]", { hasText: "Follow Jo" }).tap();
    const says = await until(async () => (await chip(phone)) === "Following Jo", 4000);
    const inSight = (await face(phone, "Jo").count()) === 1;
    const fits = await ev(phone, () => document.documentElement.scrollWidth === innerWidth && document.querySelector(".peers-more").getBoundingClientRect().right <= innerWidth);
    await shot(phone, "more");
    step("W10 more people than fit are in a menu, and the one followed stays in sight", { count: /^\+\d$/.test(count), names: names.some((n) => n.includes("Follow Jo")), says, inSight, fits }, { count, names });
    for (const p of [phone, ...others]) await p.ctx.close();
  }
  step("no page errors", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
