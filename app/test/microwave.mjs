// SPDX-License-Identifier: AGPL-3.0-or-later
// pcbnew's microwave shapes, on KiCad's kit-dev-coldfire-xilinx_5213 board with Alice and Bob: the Draw menu's Microwave
// Shapes (app/src/collab/microwave-dialog.ts), on KiCad's code in the core (core-harness/src/microwave.h). Points are mm
// from the board outline's top left.
//   W1  Gap…: the dialog starts with the board's track width and shows the shape; Place, a turn, and a click put it on the
//       board as one group; Bob has it; an undo takes it away. (In Split: the board has the keys once its tool is chosen)
//   W2  Arc Stub…: a mistake is told over the preview and keeps the dialog open; the sizes placed are there next time
//   W3  Polygon…: nothing to place without a file; the file's own size, another size, and Symmetrical
//   W4  Inductor…: two clicks, then the length; one that's too short says so; it lies between the clicks with its value
//   P1  phone width (390 px): the dialog fits, and taps place a stub
// Usage: as library-editor.mjs
import { join } from "node:path";
import { base, context, crashed, createDemo, ev, finish, out, pageErrors, renderer, runs, site, step, until, watch } from "./library-harness.mjs";
import { editsSince } from "./edits-since.mjs";

const BOARD = "kit-dev-coldfire-xilinx_5213";
// The board outline's top left (its Edge.Cuts), nm
const ORIGIN = { x: 71.12e6, y: 55.88e6 };
const MM = 1e6;
const bp = (x, y) => ({ x: ORIGIN.x + x * MM, y: ORIGIN.y + y * MM });
const FILE = "Unit=MM\nXScale=20\nYScale=2\n$COORD\n0 0.5\n0.25 1\n0.75 1\n1 0.5\n$ENDCOORD\n";

async function open(name, o = {}) {
  const p = watch(name, await (await context(name, o)).newPage());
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
const hash = (p) => ev(p, () => window.sharedcopper.collab.boardHash());
const dialog = (p) => p.page.locator("#microwave-shape");
const inDialog = (p, label) => dialog(p).locator("button", { hasText: new RegExp(`^${label}$`) });
const field = (p, key) => dialog(p).locator(`[data-control="${key}"]`);
const note = async (p) => (await dialog(p).locator(".mw-note").textContent()).trim();
const dialogShown = (p, shown = true) => p.page.waitForFunction((s) => window.sharedcopper.collab.microwaveDialog.isOpen === s, shown, { timeout: 30000 });
const pending = (p) => ev(p, () => window.sharedcopper.collab.placeTool.pending?.name ?? null);
/** How much of the preview is copper. */
const drawn = (p) =>
  ev(p, () => {
    const c = document.querySelector("#microwave-shape canvas");
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 120 && d[i + 1] < 90) n++;
    return n / (c.width * c.height);
  });

/** The board's microwave shapes: what they are called, their pads, and place. */
async function shapes(p) {
  const text = await ev(p, () => window.sharedcopper.collab.boardText());
  return [...text.matchAll(/^\t\(footprint "([^"]*)"\n([\s\S]*?)^\t\)/gm)]
    .filter((m) => /^mu?w(ave)?_/.test(m[1]))
    .map((m) => {
      const at = /\(translate ([-\d.]+) ([-\d.]+)\)\s+\(rotate ([-\d.]+)\)/.exec(m[2]);
      return {
        name: m[1],
        at: [+at[1], +at[2], +at[3]],
        value: /\(property "Value" "([^"]*)"/.exec(m[2])?.[1],
        pads: [...m[2].matchAll(/^\t\t\(pad /gm)].length,
        points: [...m[2].matchAll(/\(xy ([-\d.]+) ([-\d.]+)\)/g)].map((x) => [+x[1], +x[2]]),
        netTie: /net_tie_pad_groups/.test(m[2]),
        text: m[0],
      };
    });
}

async function zoomTo(p, w, across = 25) {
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
  return q;
}
async function clickAt(p, w) {
  const q = await moveTo(p, w);
  await p.page.mouse.click(q.x, q.y);
}
/** Draw > Microwave Shapes > @a label. */
async function choose(p, label, tap = false) {
  const press = (l) => (tap ? l.tap() : l.click());
  await press(p.page.locator("#tool-draw"));
  await press(p.page.locator('.popup-menu [role="menuitem"][data-label="Microwave Shapes"]').first());
  await press(p.page.locator(`.popup-menu [role="menuitem"][data-label="${label}…"]`).last());
}
const placed = (p, were) => until(async () => ((await shapes(p)).length > were ? (await shapes(p)).at(-1) : null), 8000);
const one = async (p, were) => {
  await placed(p, were.length);
  const old = new Set(were.map((s) => s.text));
  const now = (await shapes(p)).filter((s) => !old.has(s.text));
  return now.length === 1 ? now[0] : null;
};
const fits = (p, selector) =>
  ev(
    p,
    (s) => {
      const el = document.querySelector(s);
      const r = el.getBoundingClientRect();
      return el.scrollWidth <= el.clientWidth + 1 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth;
    },
    selector,
  );
const near = (a, b, by = 0.02) => Math.abs(a - b) <= by;

try {
  await createDemo(BOARD);
  const alice = await open("Alice");
  const bob = await open("Bob");
  // (left of the board: nothing to snap to)
  const spot = bp(-30, 40);

  if (runs("W1")) {
    await zoomTo(alice, spot);
    const from = await seqOf(alice), was = await hash(alice), were = await shapes(alice);
    await choose(alice, "Gap");
    await dialogShown(alice);
    const width = await field(alice, "width").inputValue(), first = await drawn(alice);
    await field(alice, "size").fill("1.5");
    await until(async () => (await drawn(alice)) !== first, 5000);
    await alice.page.screenshot({ path: join(out, "w1.png") });
    const wide = await drawn(alice);
    await inDialog(alice, "Place").click();
    await dialogShown(alice, false);
    const name = await pending(alice);
    await moveTo(alice, spot);
    await alice.page.keyboard.press("r");
    await alice.page.waitForTimeout(200);
    await alice.page.screenshot({ path: join(out, "w1-placing.png") });
    await clickAt(alice, spot);
    const made = await one(alice, were);
    const everywhere = await same([alice, bob]);
    const count = await editsSince(alice, from);
    const selected = await until(() => ev(alice, () => window.sharedcopper.collab.tool.selection.length === 1), 5000);
    await alice.page.keyboard.press("Control+z");
    const back = await until(async () => (await hash(alice)) === was, 10000);
    step("W1 Gap…: from the board's track width to a turned gap on the board, one group and one undo", {
      width: +width > 0,
      preview: first > 0 && wide > 0,
      follows: name === "Microwave Gap",
      pads: made?.pads === 2,
      turned: made?.at[2] === 90,
      place: !!made && near(made.at[0], spot.x / MM, 0.7) && near(made.at[1], spot.y / MM, 1.5),
      everywhere,
      count: count === 1,
      selected: !!selected,
      back: !!back,
    }, { width, first, wide, name, made: made?.at, count });
  }

  if (runs("W2")) {
    await zoomTo(alice, spot);
    const were = await shapes(alice);
    await choose(alice, "Arc Stub");
    await dialogShown(alice);
    await field(alice, "angle").fill("200");
    const said = await until(() => note(alice), 5000);
    await inDialog(alice, "Place").click();
    await alice.page.waitForTimeout(300);
    const stays = (await pending(alice)) === null && (await ev(alice, () => window.sharedcopper.collab.microwaveDialog.isOpen));
    await alice.page.screenshot({ path: join(out, "w2-mistake.png") });
    await field(alice, "angle").fill("90");
    await field(alice, "size").fill("4");
    await until(async () => !(await note(alice)), 5000);
    await alice.page.screenshot({ path: join(out, "w2.png") });
    await inDialog(alice, "Place").click();
    await dialogShown(alice, false);
    await clickAt(alice, spot);
    const made = await one(alice, were);
    const everywhere = await same([alice, bob]);
    await choose(alice, "Arc Stub");
    await dialogShown(alice);
    const again = [await field(alice, "size").inputValue(), await field(alice, "angle").inputValue()];
    await inDialog(alice, "Cancel").click();
    await dialogShown(alice, false);
    step("W2 Arc Stub…: 200° is refused where the preview was; the sizes placed are kept", {
      said: /at most 180°/.test(said || ""),
      stays,
      fan: !!made && made.points.length > 15,
      everywhere,
      again: again.join() === "4,90",
      nothing: (await pending(alice)) === null,
    }, { said, again, points: made?.points.length });
  }

  if (runs("W3")) {
    await zoomTo(alice, spot, 45);
    const were = await shapes(alice);
    await choose(alice, "Polygon");
    await dialogShown(alice);
    const empty = await until(() => note(alice), 5000);
    const off = await field(alice, "x").isDisabled();
    await inDialog(alice, "Place").click();
    await alice.page.waitForTimeout(200);
    const stays = await ev(alice, () => window.sharedcopper.collab.microwaveDialog.isOpen);
    const chooser = alice.page.waitForEvent("filechooser");
    await inDialog(alice, "Choose Shape File…").click();
    await (await chooser).setFiles({ name: "taper.txt", mimeType: "text/plain", buffer: Buffer.from(FILE) });
    await until(async () => (await field(alice, "x").inputValue()) === "20", 5000);
    const own = [await field(alice, "x").inputValue(), await field(alice, "y").inputValue()];
    await field(alice, "x").fill("30");
    await dialog(alice).locator('[role="radio"]', { hasText: /^Symmetrical$/ }).click();
    await until(async () => !(await note(alice)), 5000);
    await alice.page.waitForTimeout(300);
    await alice.page.screenshot({ path: join(out, "w3.png") });
    await inDialog(alice, "Place").click();
    await dialogShown(alice, false);
    await clickAt(alice, spot);
    const made = await one(alice, were);
    const xs = made?.points.map((q) => q[0]) ?? [], ys = made?.points.map((q) => q[1]) ?? [];
    const everywhere = await same([alice, bob]);
    step("W3 Polygon…: a file's outline, at another size, on both sides", {
      empty: /Choose a file/.test(empty || ""),
      off,
      stays,
      own: own.join() === "20,2",
      wide: near(Math.max(...xs) - Math.min(...xs), 30),
      both: near(Math.max(...ys), -Math.min(...ys)),
      tie: !!made?.netTie,
      everywhere,
    }, { empty, own, xs, ys });
  }

  if (runs("W4")) {
    await zoomTo(alice, spot);
    const from = await seqOf(alice), were = await shapes(alice);
    const a = bp(-34, 40), b = bp(-26, 40);
    await choose(alice, "Inductor");
    await clickAt(alice, a);
    await alice.page.waitForTimeout(500);
    await moveTo(alice, bp(-29, 40));
    await alice.page.waitForTimeout(300);
    await alice.page.screenshot({ path: join(out, "w4-line.png") });
    await clickAt(alice, b);
    await dialogShown(alice);
    const start = await field(alice, "length").inputValue();
    await field(alice, "length").fill("5");
    const said = await until(() => note(alice), 5000);
    await field(alice, "length").fill("30");
    await field(alice, "value").fill("12n");
    await until(async () => !(await note(alice)), 5000);
    await alice.page.waitForTimeout(300);
    await alice.page.screenshot({ path: join(out, "w4.png") });
    await inDialog(alice, "Place").click();
    await dialogShown(alice, false);
    const made = await one(alice, were);
    const everywhere = await same([alice, bob]);
    await alice.page.waitForTimeout(400);
    await alice.page.screenshot({ path: join(out, "w4-placed.png") });
    step("W4 Inductor…: two clicks and a length; a length that's too short is refused", {
      start: +start >= 20 && +start <= 28,
      said: /minimum length/i.test(said || ""),
      pads: made?.pads === 2,
      value: made?.value === "12n",
      between: !!made && made.at[0] >= a.x / MM - 1 && made.at[0] <= b.x / MM + 1 && near(made.at[1], a.y / MM, 1),
      count: (await editsSince(alice, from)) === 1,
      everywhere,
    }, { start, said, made: made && { at: made.at, value: made.value, pads: made.pads } });
  }

  if (runs("P1")) {
    const phone = await open("Phone", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    await zoomTo(phone, spot, 15);
    const were = await shapes(phone);
    await choose(phone, "Arc Stub", true);
    await dialogShown(phone);
    await phone.page.waitForTimeout(400);
    const small = await fits(phone, "#microwave-shape");
    await phone.page.screenshot({ path: join(out, "p1.png") });
    await inDialog(phone, "Cancel").tap();
    await dialogShown(phone, false);
    await choose(phone, "Stub", true);
    await dialogShown(phone);
    await until(async () => !(await note(phone)) && (await drawn(phone)) > 0, 5000);
    await inDialog(phone, "Place").tap();
    await dialogShown(phone, false);
    const q = await at(phone, spot);
    await phone.page.touchscreen.tap(q.x, q.y);
    const made = await one(phone, were);
    step("P1 phone width: the dialog fits, and taps place a stub", { small, placed: made?.pads === 2 }, { made: made?.at, pads: made?.pads });
  }
  step("no page errors", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
