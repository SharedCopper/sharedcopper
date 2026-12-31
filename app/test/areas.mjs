// SPDX-License-Identifier: AGPL-3.0-or-later
// Reserved areas (B8 c; app/src/collab/areas.ts), with the document server (data dir) and people's headless pages on
// KiCad's complex_hierarchy demo.
//   A1  Bob reserves an area from his own circle's menu, with a drag that Esc can cancel; Alice hears of it and sees it
//   A2  what's in it stays as it is when Alice deletes it, until she clicks Edit Anyway: then it's done, one undo takes
//       it back, and nobody asks her again
//   A3  moving something in it: M, a drag, and the Move command don't begin; outside it, and a new item in it, are free
//   A4  another area asks again; it lasts over a reload, and is gone when he releases it or leaves
//   A5  a sheet: an area is on that sheet only; keys on what is under the pointer, and wires
//   A6  what Bob is moving can't be taken from him
//   A7  a dialog says so in itself, and applies after Edit Anyway
//   A8  around the selection; a phone draws one with a finger; whoever may only watch has no such commands
//
//   node areas.mjs <library-editor.mjs's arguments>
import { join } from "node:path";
import { base, context, crashed, createProject, dataDir, engine, ev, finish, out, pageErrors, renderer, runs, site, sleep, step, until, viewer, watch } from "./library-harness.mjs";
import { testAccount } from "../../server/test/test-org.ts";

const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
const connected = (p) =>
  p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.project?.session?.connected, null, { timeout: 180000 });
async function open(name, o = {}) {
  const ctx = o.ctx ?? (await context(name, o));
  const p = watch(name, await ctx.newPage());
  p.ctx = ctx;
  p.said = [];
  await p.page.exposeFunction("said", (t) => p.said.push(t));
  await p.page.addInitScript(() =>
    addEventListener("DOMContentLoaded", () => {
      const el = document.getElementById("status");
      if (el) new MutationObserver(() => window.said(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true });
    }),
  );
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=board`);
  await connected(p);
  await show(p, "board");
  return p;
}
const show = (p, view) => p.page.click(`#view-switch [data-mode="${view}"]`);
const settled = (...pages) => Promise.all(pages.flatMap((p) => ["collab", "project"].map((k) => ev(p, (k) => window.sharedcopper[k].session.settled(20000), k))));
const circle = (p) => p.page.locator('#peers-avatars [data-tab="me"]');
const command = async (p, label) => {
  await circle(p).click();
  await p.page.locator(".popup-menu [role=menuitem]", { hasText: label }).click();
};
const heard = (p, text) => until(async () => p.said.some((t) => t.includes(text)), 8000);
const question = (p) => ev(p, () => document.querySelector(".area-question")?.textContent ?? "");
const asked = (p, says) => until(async () => (await question(p)) === `${says}Edit Anyway`, 6000);
const anyway = (p) => p.page.locator(".area-question button").click();
/** Take the question away, once what's under way has been asked about. */
const dismiss = async (p) => {
  await sleep(400);
  await ev(p, () => document.querySelector(".area-question")?.remove());
};
/** Where a point (nm) is on the page. */
const pointAt = (p, x, y, which = "collab") => ev(p, ([x, y, which]) => window.sharedcopper[which].toClient(x, y), [x, y, which]);
async function drag(p, a, b, which) {
  const from = await pointAt(p, ...a, which);
  const to = await pointAt(p, ...b, which);
  await p.page.mouse.move(from.x, from.y);
  await p.page.mouse.down();
  await p.page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await p.page.mouse.move(to.x, to.y, { steps: 4 });
  await p.page.mouse.up();
}
const middle = ([x, y, w, h]) => [x + w / 2, y + h / 2];
const around = ([x, y, w, h], by) => [[x - by, y - by], [x + w + by, y + h + by]];
const info = (p, kiid) => ev(p, (k) => window.sharedcopper.collab.info(k), kiid);
const select = (p, ...kiids) => ev(p, (k) => window.sharedcopper.collab.select(k), kiids);
const selection = (p) => ev(p, () => window.sharedcopper.collab.tool.selection);
/** The area that @a p's page knows @a name to have. */
const areaOf = (p, name, which = "collab") => ev(p, ([n, w]) => [...window.sharedcopper[w].session.peers.values()].find((x) => x.name === n)?.presence.area ?? null, [name, which]);
const release = async (p, seenBy, which) => {
  await command(p, "Release My Area");
  await until(async () => !(await areaOf(seenBy, p.name, which)), 8000);
};
/** Zoom to @a box with room around it. */
const zoomTo = (p, [x, y, w, h]) =>
  ev(p, ([cx, cy, size]) => {
    const { view } = window.sharedcopper.collab;
    const el = document.getElementById("stage");
    return view.showViewport({ cx, cy, nmPerCssPixel: size / Math.min(el.clientWidth, el.clientHeight) });
  }, [...middle([x, y, w, h]), Math.max(w, h) * 5]);

try {
  await createProject("libs/None.kicad_sym", { "libs/None.kicad_sym": '(kicad_symbol_lib (version 20251024) (generator "kicad_symbol_editor") (generator_version "10.0"))\n' }, "");
  const [alice, bob] = await Promise.all([open("Alice"), open("Bob", { viewport: { width: 1200, height: 900 } })]);
  // Two parts far enough from each other: Bob's area is around the first
  const parts = await ev(alice, async () => {
    const all = await window.sharedcopper.collab.list("FOOTPRINT");
    return Promise.all(all.map(async (f) => ({ kiid: f.kiid, bbox: (await window.sharedcopper.collab.info(f.kiid)).bbox })));
  });
  const apart = (a, b) => Math.hypot(...middle(a.bbox).map((v, i) => v - middle(b.bbox)[i]));
  const one = parts.find((a) => parts.every((b) => a === b || apart(a, b) > 0.7 * Math.max(...a.bbox.slice(2))) && Math.max(...a.bbox.slice(2)) < 20e6) ?? parts[0];
  const other = parts.reduce((far, p) => (apart(p, one) > apart(far, one) ? p : far));
  const area = around(one.bbox, 0.5e6);
  const reserve = async (box = area) => {
    await command(bob, "Reserve an Area");
    await drag(bob, ...box);
    return until(() => areaOf(alice, "Bob"), 8000);
  };
  await Promise.all([zoomTo(alice, one.bbox), zoomTo(bob, one.bbox)]);

  if (runs("A1")) {
    await circle(bob).click();
    const menu = await bob.page.locator(".popup-menu [role=menuitem]").allTextContents();
    const nothing = await bob.page.locator(".popup-menu [role=menuitem]", { hasText: "Reserve Around Selection" }).getAttribute("aria-disabled");
    await bob.page.keyboard.press("Escape");
    await command(bob, "Reserve an Area");
    const hint = await bob.page.locator(".step-hint:not([hidden])").textContent();
    await bob.page.keyboard.press("Escape");
    const cancelled = await ev(bob, () => !document.querySelector(".area-layer") && !document.querySelector(".step-hint:not([hidden])"));
    // (A click isn't an area)
    await command(bob, "Reserve an Area");
    const m = await pointAt(bob, ...middle(one.bbox));
    await bob.page.mouse.click(m.x, m.y);
    const waits = (await bob.page.locator(".area-layer").count()) === 1 && !(await areaOf(alice, "Bob"));
    const [a, b] = area;
    await drag(bob, a, b);
    const seen = await until(() => areaOf(alice, "Bob"), 8000);
    const fits = !!seen && [a[0], a[1], b[0] - a[0], b[1] - a[1]].every((v, i) => Math.abs(v - seen.box[i]) < 0.3e6);
    const told = await heard(alice, "Bob reserved an area");
    const his = (await selection(bob)).length === 0;
    await sleep(300);
    await shot(alice, "his-area");
    await shot(bob, "own-area");
    step(
      "A1 Bob reserves an area, and Alice sees it",
      { menu: menu.join() === "Reserve an Area,Reserve Around Selection", nothing: nothing === "true" || nothing === "" || nothing === null, hint: hint.startsWith("Drag across the area to reserve"), cancelled, waits, fits, told, his },
      { menu, nothing, hint, seen, area, said: alice.said.slice(-4) },
    );
  } else await reserve();

  if (runs("A2")) {
    const exists = async (p) => !!(await info(p, one.kiid));
    await select(alice, one.kiid);
    await alice.page.keyboard.press("Delete");
    const says = await asked(alice, "This is in Bob's area.");
    await shot(alice, "question");
    await settled(alice, bob);
    const stays = (await exists(alice)) && (await exists(bob));
    const before = await ev(alice, () => window.sharedcopper.collab.serverHash().then(async (s) => s.hash === (await window.sharedcopper.collab.boardHash())));
    const kept = (await selection(alice)).length;
    await anyway(alice);
    const done = await until(async () => !(await exists(alice)) && !(await exists(bob)), 8000);
    const closed = (await question(alice)) === "";
    await alice.page.keyboard.press("Control+z");
    const back = await until(async () => (await exists(alice)) && (await exists(bob)), 8000);
    await select(alice, one.kiid);
    await alice.page.keyboard.press("Delete");
    const again = await until(async () => !(await exists(bob)), 8000);
    const quiet = (await question(alice)) === "";
    await alice.page.keyboard.press("Control+z");
    await until(() => exists(bob), 8000);
    await settled(alice, bob);
    step("A2 a change in it is asked about, once", { says, stays, "as the server has it": before, done, closed, back, again, quiet }, { kept });
  }

  if (runs("A3")) {
    // (Another area: Alice was let into the last one)
    await reserve(around(one.bbox, 0.8e6));
    const place = async () => (await info(alice, one.kiid)).bbox;
    const was = String(await place());
    const [mx, my] = middle(one.bbox);
    const c = await pointAt(alice, mx, my);
    await select(alice, one.kiid);
    await alice.page.mouse.move(c.x, c.y);
    await alice.page.keyboard.press("m");
    const key = await asked(alice, "This is in Bob's area.");
    await alice.page.mouse.move(c.x + 60, c.y + 60, { steps: 3 });
    const held = !(await until(() => ev(alice, () => !window.sharedcopper.collab.tool.holding), 4000));
    await alice.page.mouse.click(c.x + 90, c.y + 90);
    const closed = (await question(alice)) === "";
    await select(alice, one.kiid);
    await drag(alice, [mx, my], [mx + 4e6, my + 4e6]);
    const dragged = await asked(alice, "This is in Bob's area.");
    await settled(alice, bob);
    const stays = String(await place()) === was;
    // A drag that is known for what it is only once it ends
    await dismiss(alice);
    const late = await ev(alice, (k) => window.sharedcopper.collab.moveBy([k], 1e6, 0), one.kiid);
    await settled(alice, bob);
    const springs = late.ok === false && String(await place()) === was;
    // Rotating it with a key
    await dismiss(alice);
    await select(alice, one.kiid);
    await alice.page.keyboard.press("r");
    const turned = await asked(alice, "This is in Bob's area.");
    await settled(alice, bob);
    const angle = (await info(alice, one.kiid)).bbox;
    // Somewhere else, all is as ever
    await dismiss(alice);
    await select(alice, other.kiid);
    const r = await ev(alice, (k) => window.sharedcopper.collab.moveBy([k], 1e6, 0), other.kiid);
    const free = r.ok === true && (await question(alice)) === "";
    // Something new in it
    const lines = async () => (await ev(bob, () => window.sharedcopper.collab.boardText())).split("(gr_line").length;
    const n = await lines();
    await select(alice);
    await ev(alice, () => window.sharedcopper.collab.startDrawing("line"));
    await ev(alice, () => window.sharedcopper.collab.drawing.idle());
    const a = await pointAt(alice, mx - 5e6, my + 2e6);
    await alice.page.mouse.click(a.x, a.y);
    await ev(alice, () => window.sharedcopper.collab.drawing.idle());
    await alice.page.mouse.move(a.x + 70, a.y, { steps: 3 });
    await alice.page.mouse.click(a.x + 70, a.y);
    await ev(alice, () => window.sharedcopper.collab.drawing.idle());
    await alice.page.keyboard.press("Escape");
    await alice.page.keyboard.press("Escape");
    const drawn = await until(async () => (await lines()) > n, 8000);
    step(
      "A3 what's in it can't be moved, all else can",
      { key, "nothing held": !held, "a press answers": closed, dragged, stays, springs, turned, "not turned": String(angle) === was, free, drawn: drawn && (await question(alice)) === "" },
      { was, angle, free: r.error ?? r.ok, question: await question(alice) },
    );
  }

  if (runs("A4")) {
    await reserve(around(one.bbox, 1.2e6));
    await select(alice, one.kiid);
    await alice.page.keyboard.press("Delete");
    const first = await asked(alice, "This is in Bob's area.");
    await anyway(alice);
    await until(async () => !(await info(bob, one.kiid)), 8000);
    await alice.page.keyboard.press("Control+z");
    await until(() => info(bob, one.kiid), 8000);
    await reserve(around(one.bbox, 0.6e6));
    await until(async () => (await areaOf(alice, "Bob")).box[2] < one.bbox[2] + 2e6, 8000);
    await select(alice, one.kiid);
    await alice.page.keyboard.press("Delete");
    const second = await asked(alice, "This is in Bob's area.");
    const box = String((await areaOf(alice, "Bob")).box);
    await bob.page.reload();
    await connected(bob);
    const lasts = await until(async () => String((await areaOf(alice, "Bob"))?.box) === box, 15000);
    await release(bob, alice);
    const over = await until(async () => (await question(alice)) === "", 4000);
    await select(alice, one.kiid);
    await alice.page.keyboard.press("Delete");
    const free = await until(async () => !(await info(bob, one.kiid)), 8000);
    await alice.page.keyboard.press("Control+z");
    await until(() => info(bob, one.kiid), 8000);
    // Somebody who leaves takes it along
    const cara = await open("Cara");
    await zoomTo(cara, one.bbox);
    await command(cara, "Reserve an Area");
    await drag(cara, ...area);
    const hers = await until(() => areaOf(alice, "Cara"), 8000);
    await cara.page.close();
    const gone = await until(async () => !(await areaOf(alice, "Cara")), 8000);
    await cara.ctx.close();
    await zoomTo(bob, one.bbox);
    step("A4 it lasts until he releases it, or leaves", { first, second, lasts, over, free, hers: !!hers, gone }, { box });
  } else await release(bob, alice);

  if (runs("A5")) {
    await Promise.all([show(alice, "sch"), show(bob, "sch")]);
    const sheets = await ev(alice, () => window.sharedcopper.project.pane.sheets.map((s) => s.path));
    const where = await ev(alice, async () => {
      const { tools, items } = window.sharedcopper.project;
      const { items: all } = { items: await items() };
      const here = [];
      for (const s of all.filter((i) => i.type === "SCH_SYMBOL" || i.class === "SCH_SYMBOL")) {
        await tools.select([s.kiid]);
        if (tools.boxes.length) here.push({ kiid: s.kiid, box: tools.boxes[0] });
      }
      await tools.select([]);
      return here;
    });
    const s = where.sort((a, b) => a.box[2] * a.box[3] - b.box[2] * b.box[3]).find((x) => x.box[2] > 3e6 && x.box[3] > 3e6) ?? where[0];
    const near = async (p) => {
      await ev(p, ([cx, cy]) => window.sharedcopper.project.pane.setViewport({ cx, cy, nmPerCssPixel: 60000 }), middle(s.box));
    };
    await Promise.all([near(alice), near(bob)]);
    await command(bob, "Reserve an Area");
    await drag(bob, ...around(s.box, 2e6), "project");
    const seen = await until(() => areaOf(alice, "Bob", "project"), 8000);
    await sleep(300);
    await shot(alice, "sheet");
    const stateOf = (p) => ev(p, (k) => window.sharedcopper.project.stateOf(k).then((r) => r.state), s.kiid);
    const was = await stateOf(alice);
    // R with nothing selected takes what is under the pointer
    const c = await pointAt(alice, ...middle(s.box), "project");
    await alice.page.mouse.move(c.x - 30, c.y);
    await alice.page.mouse.move(c.x, c.y, { steps: 3 });
    await alice.page.keyboard.press("r");
    const key = await asked(alice, "This is in Bob's area.");
    await settled(alice, bob);
    const stays = (await stateOf(alice)) === was;
    await dismiss(alice);
    await ev(alice, (k) => window.sharedcopper.project.tools.select([k]), s.kiid);
    await alice.page.keyboard.press("m");
    const move = await asked(alice, "This is in Bob's area.");
    const held = await ev(alice, () => window.sharedcopper.project.tools.holding);
    await dismiss(alice);
    await ev(alice, (k) => window.sharedcopper.project.tools.select([k]), s.kiid);
    await alice.page.keyboard.press("Delete");
    await asked(alice, "This is in Bob's area.");
    await anyway(alice);
    const done = await until(async () => (await stateOf(bob)) === null, 8000);
    await alice.page.keyboard.press("Control+z");
    const back = await until(async () => (await stateOf(bob)) === was, 8000);
    // Another sheet has none of it
    await ev(alice, (path) => window.sharedcopper.project.showSheet(path), sheets[1]);
    await sleep(500);
    await shot(alice, "other-sheet");
    await ev(alice, (path) => window.sharedcopper.project.showSheet(path), sheets[0]);
    await release(bob, alice, "project");
    step("A5 an area on a sheet", { seen: !!seen && seen.sheet === sheets[0], key, stays, move, "nothing held": !held, done, back }, { seen, sheets, s, found: where.length });
    await Promise.all([show(alice, "board"), show(bob, "board")]);
  }

  if (runs("A6")) {
    await select(bob, one.kiid);
    const c = await pointAt(bob, ...middle(one.bbox));
    await bob.page.mouse.move(c.x, c.y);
    await bob.page.keyboard.press("m");
    await bob.page.mouse.move(c.x + 30, c.y + 30, { steps: 5 });
    const moving = await until(() => ev(alice, () => [...window.sharedcopper.collab.session.peers.values()].some((p) => p.presence.drag)), 6000);
    await select(alice, one.kiid);
    const at = await pointAt(alice, ...middle(one.bbox));
    await alice.page.mouse.move(at.x, at.y);
    await alice.page.keyboard.press("m");
    const says = await asked(alice, "Bob is moving this.");
    await bob.page.keyboard.press("Escape");
    const over = await until(async () => (await question(alice)) === "", 4000);
    await sleep(300);
    await alice.page.keyboard.press("m");
    const free = await until(() => ev(alice, () => window.sharedcopper.collab.tool.holding), 4000);
    await alice.page.keyboard.press("Escape");
    // Both take it at once: whatever comes of it, nobody is said to move it once both have let go
    const at2 = await pointAt(bob, ...middle(one.bbox));
    await select(bob, one.kiid);
    await Promise.all([bob.page.mouse.move(at2.x, at2.y), alice.page.mouse.move(at.x, at.y)]);
    await Promise.all([bob.page.keyboard.press("m"), alice.page.keyboard.press("m")]);
    await Promise.all([bob.page.mouse.move(at2.x + 30, at2.y + 30, { steps: 5 }), alice.page.mouse.move(at.x + 30, at.y + 30, { steps: 5 })]);
    await sleep(400);
    await Promise.all([bob.page.keyboard.press("Escape"), alice.page.keyboard.press("Escape")]);
    const dragging = (p) => ev(p, () => [...window.sharedcopper.collab.session.peers.values()].some((q) => q.presence.drag));
    const both = !!(await until(async () => !(await dragging(alice)) && !(await dragging(bob)), 4000));
    await dismiss(alice);
    await dismiss(bob);
    step("A6 what Bob is moving stays in his hands", { moving, says, over, free, both });
  }

  if (runs("A7")) {
    await reserve();
    // (A pad: a change of it changes its footprint)
    const pad = await ev(alice, async (fp) => (await window.sharedcopper.collab.list("PAD")).find((p) => p.parent === fp)?.kiid, one.kiid);
    await select(alice, pad);
    await alice.page.keyboard.press("e");
    const dialog = alice.page.locator("dialog[open]");
    const inDialog = await until(async () => (await dialog.count()) === 1, 15000);
    let applied = false, says = false, inside = false, stays = false;
    if (!inDialog) await shot(alice, "no-dialog");
    if (inDialog) {
      await until(() => dialog.locator('input[type="text"]').count(), 4000);
      await dialog.locator('input[type="text"]').first().fill("99");
      const ok = dialog.locator(".primary-btn").last();
      await ok.click();
      says = await asked(alice, "This is in Bob's area.");
      inside = await ev(alice, () => !!document.querySelector("dialog[open] .area-question"));
      stays = (await dialog.count()) === 1;
      await shot(alice, "dialog");
      // (It applies what the dialog holds)
      if (says) await anyway(alice);
      applied = await until(async () => (await dialog.count()) === 0, 6000);
    }
    await settled(alice, bob);
    if (applied) await alice.page.keyboard.press("Control+z");
    else await alice.page.keyboard.press("Escape");
    await settled(alice, bob);
    await release(bob, alice);
    step("A7 a dialog's change", { inDialog, says, inside, stays, applied }, { pad });
  }

  if (runs("A8")) {
    await select(bob, one.kiid);
    await command(bob, "Reserve Around Selection");
    const seen = await until(() => areaOf(alice, "Bob"), 8000);
    const holds = !!seen && one.bbox.slice(0, 2).every((v, i) => seen.box[i] < v && seen.box[i] + seen.box[i + 2] > v + one.bbox[i + 2]);
    await release(bob, alice);

    const phone = await open("Dan", { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
    await zoomTo(phone, one.bbox);
    await circle(phone).tap();
    await phone.page.locator(".popup-menu [role=menuitem]", { hasText: "Reserve an Area" }).tap();
    const [a, b] = await Promise.all(area.map((p) => pointAt(phone, ...p)));
    // (Only Chromium takes a finger that moves from a test)
    const cdp = engine === "chromium" ? await phone.ctx.newCDPSession(phone.page) : null;
    const touch = (type, x, y) => cdp?.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    await touch("touchStart", a.x, a.y);
    for (let i = 1; i <= 5; i++) await touch("touchMove", a.x + ((b.x - a.x) * i) / 5, a.y + ((b.y - a.y) * i) / 5);
    await touch("touchEnd");
    const finger = !cdp || (await until(() => areaOf(alice, "Dan"), 8000));
    await sleep(300);
    await shot(phone, "phone");
    await select(alice, one.kiid);
    await alice.page.keyboard.press("Delete");
    const says = !cdp || (await asked(alice, "This is in Dan's area."));
    const wide = await ev(phone, () => document.documentElement.scrollWidth <= innerWidth);
    await phone.ctx.close();

    const guest = testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" });
    const v = await open("Vera", { ctx: await viewer(guest) });
    const none = (await circle(v).count()) === 0;
    await v.ctx.close();
    step("A8 around the selection, with a finger, and for a viewer", { holds, finger: !!finger, says, wide, none }, { seen, one, finger });
  }
  step("no page errors", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
