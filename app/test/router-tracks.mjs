// SPDX-License-Identifier: AGPL-3.0-or-later
// The router's settings and what it does to tracks that are there (route.ts, router-settings.ts), with Alice and Bob on a
// board of the test's own in KiCad's complex_hierarchy project: a staircase of short tracks, a pair, a line with an arc,
// a locked line, five tracks side by side, and two with a wall around them. Points are mm on the board.
//   S1  Router Settings… in the Routing card: the switches as the router has them; saved ones hold over a reload, and
//       nothing on the board changes. Ctrl+< opens it too, and Esc leaves the settings alone
//   O1  Optimize Tracks (right-click > Routing) on one track of the staircase: the whole line is simpler, one group, Bob has
//       it, the status says so; an undo gives the staircase back
//   O2  on a pair, a line with an arc, and a locked one: nothing changes, and the status says what was left out
//   T1  Spread Tracks on two of the five: the card says what to click, ] and [ and the box change the gap, a click on the
//       track beside them and one at its end move them away, one group, and the select tool is back
//   T2  Esc before the first click and after it: nothing changed
//   T3  the right-click menu while spreading: the gap wider, and Cancel
//   T4  no room: the card says so, and nothing changes
//   P1  phone width (390 px): the dialog fits
// Usage: as library-editor.mjs
import { join } from "node:path";
import { base, context, crashed, createDemo, ev, finish, out, pageErrors, renderer, runs, site, status, step, until, watch } from "./library-harness.mjs";
import { editsSince } from "./edits-since.mjs";

const BOARD = "complex_hierarchy";
const MM = 1e6;

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const items = [];
const ids = {};
const track = (name, net, x1, y1, x2, y2, locked = false) => {
  const id = uuid();
  (ids[name] ??= []).push(id);
  items.push(`(segment (start ${x1} ${y1}) (end ${x2} ${y2}) (width 0.2)${locked ? " (locked yes)" : ""} (layer "F.Cu") (net "${net}") (uuid "${id}"))`);
};
for (let i = 0; i < 6; i++) {
  track("steps", "STEPS", 10 + i, 10 + i, 11 + i, 10 + i);
  track("steps", "STEPS", 11 + i, 10 + i, 11 + i, 11 + i);
}
track("pair", "USB_P", 10, 30, 20, 30);
track("pair", "USB_N", 10, 30.5, 20, 30.5);
track("arc", "ARC", 30, 10, 30, 14);
ids.arc.push(uuid());
items.push(`(arc (start 30 14) (mid 30.585786 15.414214) (end 32 16) (width 0.2) (layer "F.Cu") (net "ARC") (uuid "${ids.arc[1]}"))`);
track("locked", "LOCKED", 40, 10, 41, 10, true);
track("locked", "LOCKED", 41, 10, 41, 11, true);
for (let i = 1; i <= 5; i++) track(`bus${i}`, `BUS${i}`, 10, 40 + i * 0.5, 50, 40 + i * 0.5);
track("tight1", "TIGHT1", 10, 60, 50, 60);
track("tight2", "TIGHT2", 10, 60.5, 50, 60.5);
for (const w of [[9.5, 59.5, 50.5, 59.5], [50.5, 59.5, 50.5, 61], [50.5, 61, 9.5, 61], [9.5, 61, 9.5, 59.5]]) track("wall", "WALL", ...w, true);
const board = `(kicad_pcb (version 20241229) (generator "pcbnew") (generator_version "9.0") (general (thickness 1.6)) (paper "A4")
(layers (0 "F.Cu" signal) (2 "B.Cu" signal) (9 "F.Adhes" user) (13 "F.Paste" user) (5 "F.SilkS" user) (1 "F.Mask" user) (25 "Edge.Cuts" user) (31 "F.CrtYd" user) (35 "F.Fab" user))
(setup (pad_to_mask_clearance 0))
(gr_rect (start 5 5) (end 55 65) (stroke (width 0.1) (type default)) (fill no) (layer "Edge.Cuts") (uuid "${uuid()}"))
${items.join("\n")}
)`;

async function open(name, o = {}) {
  const p = watch(name, await (await context(name, o)).newPage());
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=board`);
  return up(p);
}
async function up(p) {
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
const hash = (p) => ev(p, () => window.sharedcopper.collab.boardHash());
const info = (p) => ev(p, async () => (await window.sharedcopper.client.request("sharedcopper.router.v1.Info", {})) ?? null);
const spread = (p) => ev(p, () => window.sharedcopper.collab.route.state?.spread ?? false);
const routing = (p) => ev(p, () => window.sharedcopper.collab.route.routing);
const selecting = (p) => p.page.locator("#tool-select").getAttribute("aria-pressed");
/** A net's tracks, mm: [x1, y1, x2, y2]. */
async function segments(p, net) {
  const text = await ev(p, () => window.sharedcopper.collab.boardText());
  return [...text.matchAll(/\(segment\s+\(start (\S+) (\S+)\)\s+\(end (\S+) (\S+)\)[\s\S]*?\(net "([^"]*)"\)/g)].filter((m) => m[5] === net).map((m) => m.slice(1, 5).map(Number));
}
async function zoomTo(p, x, y, across = 50) {
  await ev(
    p,
    async ([x, y, a]) => {
      const { view } = window.sharedcopper.collab;
      const r = document.getElementById("stage").getBoundingClientRect();
      const scale = (a * 1e6) / r.width;
      await view.setViewport(x * 1e6 - (r.width / 2) * scale, y * 1e6 - (r.height / 2) * scale, scale);
    },
    [x, y, across],
  );
  await p.page.waitForTimeout(200);
}
async function pointAt(p, x, y) {
  const q = await ev(
    p,
    ([x, y]) => {
      const { view } = window.sharedcopper.collab;
      const c = view.worldToCss(x * 1e6, y * 1e6);
      const r = view.canvas.getBoundingClientRect();
      return { x: r.left + c.x, y: r.top + c.y };
    },
    [x, y],
  );
  await p.page.mouse.move(q.x, q.y, { steps: 6 });
  await p.page.waitForTimeout(150);
  return q;
}
async function clickAt(p, x, y) {
  const q = await pointAt(p, x, y);
  await p.page.mouse.click(q.x, q.y);
  await p.page.waitForTimeout(250);
}
const select = async (p, kiids) => {
  await ev(p, (k) => window.sharedcopper.collab.tool.select(k), kiids);
  await ev(p, () => window.sharedcopper.collab.tool.settledSelection());
};
/** Right-click at (x, y) mm, then the entries' ids one after another. */
async function menu(p, x, y, ...entries) {
  const q = await pointAt(p, x, y);
  await p.page.mouse.click(q.x, q.y, { button: "right" });
  await p.page.waitForSelector('[role="menu"]', { timeout: 10000 });
  for (const e of entries) await p.page.locator(`[role="menu"] [data-id="${e}"]`).first().click();
}
const undo = async (p) => {
  await p.page.keyboard.press("Control+z");
  await ev(p, () => window.sharedcopper.collab.session.settled(20000));
};
const card = (p) => p.page.locator(".step-hint:visible");
const cardText = (p) => p.page.locator(".step-hint:visible .draw-hint-text").textContent({ timeout: 10000 });
const DIALOG = "#router-settings";
const isOn = (p, name) => p.page.locator(`${DIALOG} [data-setting="${name}"]`).evaluate((el) => (el.matches("[aria-checked]") ? el : el.querySelector("[aria-checked]")).getAttribute("aria-checked") === "true");
const flip = (p, name) => p.page.locator(`${DIALOG} [data-setting="${name}"]`).click();
const opened = (p) => p.page.waitForSelector(DIALOG, { state: "visible", timeout: 10000 });
const closed = (p) => p.page.waitForSelector(DIALOG, { state: "hidden", timeout: 10000 });

try {
  await createDemo(BOARD, { [`${BOARD}.kicad_pcb`]: Buffer.from(board) });
  const alice = await open("Alice");
  const bob = await open("Bob");
  const start = await hash(alice);

  if (runs("S1")) {
    const from = await seqOf(alice);
    await alice.page.click("#tool-route");
    await alice.page.click("#route-settings");
    await opened(alice);
    const was = (await info(alice)).settings;
    const shown = {};
    for (const k of Object.keys(was)) shown[k] = await isOn(alice, k);
    await alice.page.screenshot({ path: join(out, "s1-dialog.png") });
    await flip(alice, "shoveVias");
    await flip(alice, "freeAngle");
    await alice.page.click(`${DIALOG} button[type=submit]`);
    await closed(alice);
    const saved = (await info(alice)).settings;
    await alice.page.reload();
    await up(alice);
    const kept = (await info(alice)).settings;
    await alice.page.locator("#stage canvas").first().focus();
    await alice.page.keyboard.press("Control+Shift+Comma");
    await opened(alice);
    const again = { shoveVias: await isOn(alice, "shoveVias"), freeAngle: await isOn(alice, "freeAngle") };
    await flip(alice, "removeLoops");
    await alice.page.keyboard.press("Escape");
    await closed(alice);
    const left = (await info(alice)).settings;
    step("S1 Router Settings: the router's switches, saved for this browser; Esc changes nothing", {
      twelve: Object.keys(was).length === 12,
      asTheRouterHas: JSON.stringify(shown) === JSON.stringify(was),
      saved: saved.shoveVias === !was.shoveVias && saved.freeAngle === !was.freeAngle && saved.removeLoops === was.removeLoops,
      kept: JSON.stringify(kept) === JSON.stringify(saved),
      shownAgain: again.shoveVias === saved.shoveVias && again.freeAngle === saved.freeAngle,
      escaped: JSON.stringify(left) === JSON.stringify(saved),
      boardAlone: (await seqOf(alice)) === from && (await hash(alice)) === start,
    }, { was, shown, saved, kept, again, left });
  }

  if (runs("O1")) {
    await zoomTo(alice, 13, 13, 30);
    const from = await seqOf(alice);
    await clickAt(alice, 12.5, 12);
    const picked = await ev(alice, () => window.sharedcopper.collab.tool.selection);
    await menu(alice, 12.5, 12, "cmd:routing-menu", "cmd:optimizeTracks");
    await until(async () => (await seqOf(alice)) > from, 10000);
    const both = await same([alice, bob]);
    const now = await segments(bob, "STEPS");
    const ends = now.flatMap(([a, b, c, d]) => [`${a},${b}`, `${c},${d}`]);
    const said = await status(alice);
    const one = (await editsSince(bob, from)) === 1;
    await undo(alice);
    step("O1 Optimize Tracks: the staircase is simpler, for Bob too; undone", {
      onePicked: picked.length === 1,
      simpler: now.length > 0 && now.length < 12,
      sameEnds: ends.includes("10,10") && ends.includes("16,16"),
      oneGroup: one,
      both,
      said: said === "Made 1 track simpler",
      undone: (await same([alice, bob])) && (await hash(alice)) === start,
    }, { picked, now, said });
  }

  if (runs("O2")) {
    const from = await seqOf(alice);
    await zoomTo(alice, 25, 22, 60);
    await select(alice, [...ids.pair, ids.arc[0], ...ids.locked]);
    await menu(alice, 15, 30, "cmd:routing-menu", "cmd:optimizeTracks");
    const said = await until(async () => /^Nothing/.test(await status(alice)) && (await status(alice)), 10000);
    step("O2 Optimize Tracks: a pair, a line with an arc, and a locked line are left out, and said so", {
      said: said === "Nothing to make simpler. Left out: 2 in differential pairs, 1 with arcs, 2 locked",
      nothing: (await seqOf(alice)) === from && (await hash(alice)) === start,
    }, { said, status: await status(alice) });
  }

  if (runs("T1")) {
    await zoomTo(alice, 30, 41.5, 50);
    const from = await seqOf(alice);
    await select(alice, [...ids.bus4, ...ids.bus5]);
    await menu(alice, 30, 42, "cmd:routing-menu", "cmd:spreadTracks");
    await until(() => spread(alice), 10000);
    const first = await cardText(alice);
    const gap = card(alice).locator(".entry input");
    await gap.fill("0.5");
    await gap.press("Enter");
    await until(async () => (await info(alice)).spreadDistance === 500000, 5000);
    const typed = (await info(alice)).spreadDistance;
    await alice.page.locator("#stage canvas").first().focus();
    await clickAt(alice, 12, 41.5);
    await until(() => routing(alice), 10000);
    const second = await cardText(alice);
    const caps = await card(alice).locator("[data-keycap]").evaluateAll((els) => els.map((e) => `${e.textContent} ${e.dataset.keycap}`).join());
    const layer = await alice.page.locator("#route-layer").inputValue();
    await pointAt(alice, 40, 41.5);
    await alice.page.keyboard.press("]");
    const wider = await until(async () => (await info(alice)).spreadDistance > typed, 5000);
    const w = (await info(alice)).spreadDistance;
    await alice.page.keyboard.press("[");
    const back = await until(async () => (await info(alice)).spreadDistance === typed, 5000);
    const box = await until(async () => Number(await gap.inputValue()) === 0.5, 5000);
    await pointAt(alice, 48, 41.5);
    await alice.page.screenshot({ path: join(out, "t1-spreading.png") });
    await clickAt(alice, 48, 41.5);
    await until(async () => (await seqOf(alice)) > from, 10000);
    const both = await same([alice, bob]);
    const moved = await segments(bob, "BUS4");
    const root = await segments(bob, "BUS3");
    const far = Math.max(...moved.flatMap(([, a, , b]) => [a, b]));
    const one = (await editsSince(bob, from)) === 1;
    const over = { spread: await spread(alice), select: await selecting(alice), card: await card(alice).count() };
    await alice.page.screenshot({ path: join(out, "t1-spread.png") });
    await undo(alice);
    step("T1 Spread Tracks: two tracks move away from the one clicked, by the gap; one group; undone", {
      first: first === "Click the track to move these 2 tracks away from",
      second: /^Move along the track/.test(second),
      caps: caps === "Finish End,Cancel Esc",
      layer: layer !== "",
      typed: typed === 500000,
      wider: !!wider,
      narrower: !!back,
      box: !!box,
      moved: Math.abs(far - 42.2) < 0.02,
      rootStays: root.length > 0 && root.every(([, a, , b]) => a === 41.5 && b === 41.5),
      oneGroup: one,
      both,
      over: !over.spread && over.select === "true" && over.card === 0,
      undone: (await same([alice, bob])) && (await hash(alice)) === start,
    }, { first, second, typed, w, box, moved, root, over });
  }

  if (runs("T2")) {
    await zoomTo(alice, 30, 41.5, 50);
    const from = await seqOf(alice);
    await select(alice, ids.bus2);
    await menu(alice, 30, 41, "cmd:routing-menu", "cmd:spreadTracks");
    await until(() => spread(alice), 10000);
    const text = await cardText(alice);
    await alice.page.keyboard.press("Escape");
    const before = await until(async () => !(await spread(alice)) && (await selecting(alice)) === "true", 5000);
    await select(alice, ids.bus2);
    await menu(alice, 30, 41, "cmd:routing-menu", "cmd:spreadTracks");
    await until(() => spread(alice), 10000);
    await clickAt(alice, 12, 40.5);
    await until(() => routing(alice), 10000);
    await pointAt(alice, 40, 40.5);
    await alice.page.keyboard.press("Escape");
    const after = await until(async () => !(await spread(alice)) && (await selecting(alice)) === "true", 5000);
    step("T2 Spread Tracks: Esc before the first click and after it changes nothing", {
      one: text === "Click the track to move this track away from",
      before: !!before,
      after: !!after,
      nothing: (await seqOf(alice)) === from && (await hash(alice)) === start,
      card: (await card(alice).count()) === 0,
    }, { text });
  }

  if (runs("T3")) {
    await zoomTo(alice, 30, 41.5, 50);
    await select(alice, ids.bus2);
    await menu(alice, 30, 41, "cmd:routing-menu", "cmd:spreadTracks");
    await until(() => spread(alice), 10000);
    await clickAt(alice, 12, 40.5);
    await until(() => routing(alice), 10000);
    const was = (await info(alice)).spreadDistance;
    await menu(alice, 40, 40.5, "more");
    const more = await until(async () => (await info(alice)).spreadDistance > was, 5000);
    await menu(alice, 40, 40.5, "cancel");
    const over = await until(async () => !(await spread(alice)), 5000);
    step("T3 the menu while spreading: the gap wider, and Cancel", { more: !!more, over: !!over, nothing: (await hash(alice)) === start });
  }

  if (runs("T4")) {
    await zoomTo(alice, 30, 60, 50);
    const from = await seqOf(alice);
    await select(alice, ids.tight2);
    await menu(alice, 30, 60.5, "cmd:routing-menu", "cmd:spreadTracks");
    await until(() => spread(alice), 10000);
    const gap = card(alice).locator(".entry input");
    await gap.fill("2");
    await gap.press("Enter");
    await until(async () => (await info(alice)).spreadDistance === 2000000, 5000);
    await clickAt(alice, 12, 60);
    await until(() => routing(alice), 10000);
    await pointAt(alice, 45, 60);
    const said = await until(async () => /no room/.test(await cardText(alice)) && cardText(alice), 5000);
    await alice.page.screenshot({ path: join(out, "t4.png") });
    await clickAt(alice, 45, 60);
    const still = await spread(alice);
    await alice.page.keyboard.press("Escape");
    await until(async () => !(await spread(alice)), 5000);
    step("T4 Spread Tracks with no room: the card says so, and nothing changes", { said: !!said, still, nothing: (await seqOf(alice)) === from && (await hash(alice)) === start }, { said, card: await card(alice).count() });
  }

  if (runs("P1")) {
    const phone = await open("Carol", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await phone.page.locator("#stage canvas").first().focus();
    await phone.page.keyboard.press("Control+Shift+Comma");
    await opened(phone);
    await phone.page.waitForTimeout(300);
    const fits = await ev(phone, (d) => {
      const r = document.querySelector(d).getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth;
    }, DIALOG);
    await phone.page.screenshot({ path: join(out, "p1.png") });
    step("P1 phone width: the dialog fits", { fits });
  }
  step("no page errors", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
