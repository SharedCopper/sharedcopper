// SPDX-License-Identifier: AGPL-3.0-or-later
// The arrow keys over a drawing (app/src/arrows.ts), in every editor, with the document server (data dir) and headless
// Chromium pages, on KiCad's complex_hierarchy demo.
//   B1  the board's selection moves by the grid, ten steps with Shift, exactly (from off the grid too); one undo takes it all back
//   B2  Esc puts it back; another key right after finds it dropped, and is an edit of its own; a click drops it
//   B3  seen from the back, right is right
//   B4  with nothing selected they pan, and for whoever only looks; the toolbar's button that was clicked last isn't in the way
//   B5  with a tool in use they step the pointer, Enter clicks there, and the mouse takes it back
//   G1  each kind of item on its own grid: chosen in the dialog, for the arrows and a move, off with the key and kept after a reload
//   G2  the last two grids, and back to an earlier zoom and position and forward again
//   P1  footprints off the board, placed on it automatically, and back with one undo; a locked one stays where it is
//   S1  a schematic's symbol moves by 50 mil with its wires; one undo
//   S2  a wire drawn without the mouse
//   S3  the schematic's grid: lines drawn on it, while symbols keep to 50 mil
//   L1  a symbol's pin, and L2 a footprint's pad
//
//   node arrow-keys.mjs <library-editor.mjs's arguments>
import { join } from "node:path";
import { base, clickAt, context, crashed, createProject, ev, finish, out, pageErrors, ready, renderer, runs, site, sleep, step, until, watch } from "./library-harness.mjs";

const SYMBOLS = "libs/Arrows.kicad_sym";
const effects = "(effects (font (size 1.27 1.27)))";
const ONE = `(kicad_symbol_lib (version 20241209) (generator "kicad_symbol_editor") (generator_version "9.0")
  (symbol "One" (exclude_from_sim no) (in_bom yes) (on_board yes)
    (property "Reference" "U" (at 0 7.62 0) ${effects}) (property "Value" "One" (at 0 -7.62 0) ${effects})
    (symbol "One_1_1" (rectangle (start -5.08 5.08) (end 5.08 -5.08) (stroke (width 0.254) (type default)) (fill (type background)))
      (pin input line (at -10.16 0 0) (length 5.08) (name "IN" ${effects}) (number "1" ${effects}))) (embedded_fonts no)))
`;
const MIL50 = 1270000;
/** Longer than the arrow keys hold the selection after the last one. */
const REST = 700;

const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
const press = async (p, ...list) => {
  for (const key of list) await p.page.keyboard.press(key);
};
const times = (n, key) => Array(n).fill(key);
const settled = (p) => ev(p, () => window.sharedcopper.collab.session.settled(20000));

async function open(name, view, o = {}) {
  const p = watch(name, await (await context(name, o)).newPage());
  await p.page.addInitScript(() => localStorage.setItem("sharedcopper.autoRefillZones", "0"));
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=${view}`);
  await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.project?.session, null, { timeout: 180000 });
  await ev(p, (v) => window.sharedcopper.project.setMode(v), view);
  await sleep(500);
  return p;
}

// ---- The board
const placeOf = async (p, kiid) => {
  const { x, y, orientation } = await ev(p, (k) => window.sharedcopper.collab.info(k), kiid);
  return { x, y, orientation };
};
const select = (p, kiids) =>
  ev(p, async (k) => {
    await window.sharedcopper.collab.select(k);
    await window.sharedcopper.collab.tool.settledSelection();
  }, kiids);
const by = (a, b) => [b.x - a.x, b.y - a.y].join();
const centre = (p) => ev(p, () => { const { view } = window.sharedcopper.collab, v = view.viewport(); return { x: v.cx, y: v.cy }; });
/** The board is where @a to says from @a from, within 10 s. */
const movedBy = (p, kiid, from, to) => until(async () => by(from, await placeOf(p, kiid)) === to, 10000);
const undo = async (p) => {
  await settled(p);
  await press(p, "Control+z");
  await settled(p);
};

try {
  await createProject(SYMBOLS, { [SYMBOLS]: ONE }, "sharedcopper.symlibdoc.v1");

  if (["B1", "B2", "B3", "B4", "B5", "G1", "G2", "P1"].some(runs)) {
    const a = await open("Alice", "board");
    const part = await ev(a, async () => {
      const text = await window.sharedcopper.collab.boardText();
      return text.match(/\n\t\(footprint\b[\s\S]*?\n\t\t\(uuid "([^"]+)"\)/)[1];
    });
    const G = 100000;
    // (Off the grid, for the exact steps)
    await select(a, [part]);
    await ev(a, (k) => window.sharedcopper.collab.moveBy([k], 12345, 6789), part);
    await settled(a);
    const from = await placeOf(a, part);
    const stage = await a.page.locator("#stage").boundingBox();
    await a.page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);

    if (runs("B1")) {
      await press(a, ...times(3, "ArrowRight"), "Shift+ArrowDown", "ArrowUp");
      const held = await ev(a, () => !!window.sharedcopper.collab.tool.selection.length);
      const moved = await movedBy(a, part, from, `${3 * G},${9 * G}`);
      await shot(a, "board");
      await settled(a);
      await undo(a);
      const back = await movedBy(a, part, from, "0,0");
      await press(a, ...times(12, "ArrowLeft"));
      const many = await movedBy(a, part, from, `${-12 * G},0`);
      await undo(a);
      const again = await movedBy(a, part, from, "0,0");
      step("B1 the board's selection moves by the grid", { held, moved, back, many, again }, { from, now: await placeOf(a, part) });
    }

    if (runs("B2")) {
      await select(a, [part]);
      await press(a, "ArrowRight", "ArrowRight", "Escape");
      await sleep(REST);
      await settled(a);
      const put = by(from, await placeOf(a, part)) === "0,0";
      const kept = (await ev(a, () => window.sharedcopper.collab.tool.selection.join())) === part;
      await press(a, "ArrowRight", "ArrowRight", "r");
      const turned = await until(async () => (await placeOf(a, part)).orientation !== from.orientation, 10000);
      const there = by(from, await placeOf(a, part)) === `${2 * G},0`;
      await undo(a);
      const one = await until(async () => (await placeOf(a, part)).orientation === from.orientation, 10000);
      const still = by(from, await placeOf(a, part)) === `${2 * G},0`;
      await undo(a);
      const two = await movedBy(a, part, from, "0,0");
      // Undo right after the arrows takes back what they did
      await press(a, "ArrowDown", "Control+z");
      await sleep(REST);
      await settled(a);
      const undone = by(from, await placeOf(a, part)) === "0,0";
      // A click elsewhere: dropped first, and then deselected
      await press(a, "ArrowDown");
      await a.page.mouse.click(stage.x + 8, stage.y + stage.height - 60);
      const clicked = await movedBy(a, part, from, `0,${G}`);
      await undo(a);
      step("B2 Esc, and what comes next", { put, kept, turned, there, one, still, two, undone, clicked }, { now: await placeOf(a, part), from });
    }

    if (runs("B3")) {
      await press(a, "Shift+Z");
      await until(() => ev(a, () => window.sharedcopper.collab.view.mirrored), 5000);
      await select(a, [part]);
      const css = () => ev(a, async (k) => { const i = await window.sharedcopper.collab.info(k); return window.sharedcopper.collab.view.worldToCss(i.x, i.y).x; }, part);
      const x = await css();
      await press(a, "Shift+ArrowRight", "Shift+ArrowRight");
      const moved = await movedBy(a, part, from, `${-20 * G},0`);
      const right = (await css()) > x;
      await undo(a);
      await press(a, "Shift+Z");
      await until(() => ev(a, () => !window.sharedcopper.collab.view.mirrored), 5000);
      step("B3 seen from the back", { moved, right }, { now: await placeOf(a, part) });
    }

    if (runs("B4")) {
      await press(a, "Escape", "Escape");
      await until(() => ev(a, () => !window.sharedcopper.collab.tool.selection.length), 5000);
      const c = await centre(a);
      await press(a, "ArrowRight", "ArrowDown");
      const panned = await until(async () => { const n = await centre(a); return n.x > c.x && n.y > c.y; }, 5000);
      await press(a, "ArrowLeft", "ArrowUp");
      const near = await until(async () => { const n = await centre(a); return Math.abs(n.x - c.x) < 1000 && Math.abs(n.y - c.y) < 1000; }, 5000);
      step("B4 with nothing selected they pan", { panned, near }, { c, now: await centre(a) });
    }

    if (runs("B5")) {
      const lines = () => ev(a, async () => [...(await window.sharedcopper.collab.boardText()).matchAll(/\n\t\(gr_line\s+\(start (\S+) (\S+)\)\s+\(end (\S+) (\S+)\)/g)].map((m) => m.slice(1).map(Number)));
      const was = (await lines()).map(String);
      const mark = () => a.page.locator(".key-pointer").count();
      await a.page.mouse.move(stage.x + 200, stage.y + 40);
      // (Enter isn't for the button clicked last)
      await a.page.locator("#tool-route").click();
      await a.page.mouse.move(stage.x + 20, stage.y + 20);
      await press(a, "ArrowRight", "Enter");
      await sleep(300);
      const button = (await mark()) === 1 && (await a.page.locator("#tool-route").getAttribute("aria-pressed")) === "true";
      // (One ends the track, once the router has it, and one the tool)
      for (let i = 0; i < 4 && (await a.page.locator("#tool-route").getAttribute("aria-pressed")) === "true"; i++) {
        await press(a, "Escape");
        await sleep(400);
      }
      const gone = await until(async () => (await mark()) === 0, 3000);
      await a.page.mouse.move(stage.x + 200, stage.y + 40);
      await ev(a, () => window.sharedcopper.collab.startDrawing("line"));
      await until(() => ev(a, () => window.sharedcopper.collab.drawing.state.tool === "line"), 5000);
      const none = (await mark()) === 0;
      await press(a, "ArrowRight");
      const shown = (await mark()) === 1;
      await press(a, "Enter", ...times(4, "Shift+ArrowRight"));
      await sleep(200);
      await shot(a, "pointer");
      await press(a, "Enter");
      await ev(a, () => window.sharedcopper.collab.drawing.idle());
      await press(a, "Escape");
      await ev(a, () => window.sharedcopper.collab.drawing.idle());
      await press(a, "Escape");
      const drawn = await until(async () => (await lines()).length === was.length + 1, 10000);
      const line = (await lines()).find((l) => !was.includes(String(l)));
      await a.page.mouse.move(stage.x + 300, stage.y + 220);
      const left = (await mark()) === 0;
      step("B5 with a tool they step the pointer", { button, gone, none, shown, drawn, length: !!line && Math.abs(line[2] - line[0] - 4) < 1e-6 && line[1] === line[3], left }, { line });
    }

    if (runs("G1")) {
      const MM = 1e6;
      const on = () => a.page.locator("#item-grids-on").getAttribute("aria-pressed");
      await select(a, [part]);
      const start = await placeOf(a, part);
      // (With none chosen, the switch opens the dialog)
      await a.page.locator("#item-grids-on").click();
      await a.page.waitForSelector("#item-grids[open]", { timeout: 5000 });
      await a.page.locator('#item-grids select[data-kind="connected"]').selectOption({ label: "1.0 mm" });
      await a.page.locator('#item-grids select[data-kind="text"]').selectOption({ label: "0.5 mm" });
      await shot(a, "item-grids");
      await a.page.click('#item-grids button[type="submit"]');
      const turnedOn = (await on()) === "true";
      await a.page.mouse.move(stage.x + 20, stage.y + 20);
      await press(a, "ArrowRight");
      const step1 = await movedBy(a, part, start, `${MM},0`);
      await undo(a);
      // Picked up by its anchor, it lands on its own grid
      const c = await ev(a, ({ x, y }) => window.sharedcopper.collab.view.worldToCss(x, y), start);
      await a.page.mouse.move(stage.x + c.x, stage.y + c.y);
      await press(a, "m");
      await until(() => ev(a, () => !!window.sharedcopper.collab.tool.keyboardDragging), 5000);
      await a.page.mouse.move(stage.x + c.x + 33, stage.y + c.y + 27, { steps: 4 });
      await a.page.mouse.click(stage.x + c.x + 33, stage.y + c.y + 27);
      await settled(a);
      const landed = await placeOf(a, part);
      const snapped = by(start, landed) !== "0,0" && landed.x % MM === 0 && landed.y % MM === 0;
      await undo(a);
      await movedBy(a, part, start, "0,0");
      await press(a, "Alt+n");
      const off = (await on()) === "false";
      await press(a, "ArrowRight");
      const fine = await movedBy(a, part, start, `${G},0`);
      await undo(a);
      await press(a, "Alt+n");
      await sleep(1500);
      const again = await open("Alice", "board");
      const kept = (await again.page.locator("#item-grids-on").getAttribute("aria-pressed")) === "true";
      await again.ctx.close();
      await press(a, "Alt+n");
      step("G1 a grid for each kind of item", { turnedOn, step1, snapped, off, fine, kept }, { start, landed });
    }

    if (runs("G2")) {
      const grid = () => ev(a, () => document.getElementById("grid").selectedOptions[0].text);
      const g0 = await grid();
      await press(a, "n", "n");
      const g2 = await grid();
      await press(a, "Alt+4");
      const g1 = await grid();
      await press(a, "Alt+4");
      const swapped = g1 !== g2 && g1 !== g0 && (await grid()) === g2;
      const zoom = () => ev(a, () => window.sharedcopper.collab.view.viewport());
      const alike = (p, q) => Math.abs(p.nmPerCssPixel / q.nmPerCssPixel - 1) < 0.003 && Math.hypot(p.cx - q.cx, p.cy - q.cy) < 5 * q.nmPerCssPixel;
      await sleep(600);
      const v0 = await zoom();
      await a.page.mouse.move(stage.x + 300, stage.y + 300);
      await a.page.mouse.wheel(0, -500);
      await sleep(900);
      const v1 = await zoom();
      await press(a, "Escape", "Escape", "ArrowRight");
      await sleep(900);
      const v2 = await zoom();
      await press(a, "Alt+z");
      const one = await until(async () => alike(await zoom(), v1), 5000);
      await sleep(600);
      // (On a busy machine the zoom can rest on its way, which is a view of its own)
      let two = false, back = 1;
      while (!two && back++ < 4) {
        await press(a, "Alt+z");
        two = await until(async () => alike(await zoom(), v0), 3000);
      }
      for (let i = 0; i < back; i++) await press(a, "Alt+Shift+z");
      const ahead = await until(async () => alike(await zoom(), v2), 5000);
      step("G2 the last two grids, and earlier views", { swapped, zoomed: !alike(v0, v1), panned: !alike(v1, v2), one, two, ahead }, { g0, g1, g2, v0, v1, v2, back, now: await zoom() });
    }

    if (runs("P1")) {
      const three = await ev(a, async () => {
        const text = await window.sharedcopper.collab.boardText();
        return [...text.matchAll(/\n\t\(footprint\b[\s\S]*?\n\t\t\(uuid "([^"]+)"\)/g)].slice(3, 6).map((m) => m[1]);
      });
      await select(a, three);
      await ev(a, (k) => window.sharedcopper.collab.moveBy(k, 150e6, 0), three);
      await settled(a);
      const away = await Promise.all(three.map((k) => placeOf(a, k)));
      const gone = away.every((p) => p.x > 220e6);
      const t = Date.now();
      await a.page.locator("#arrange-btn").click();
      await a.page.getByRole("menuitem", { name: "Auto-Place Off-Board Footprints" }).click();
      const placed = await until(async () => /^Placed 3 footprints/.test(await a.page.textContent("#status")), 60000);
      const ms = Date.now() - t;
      await settled(a);
      const now = await Promise.all(three.map((k) => placeOf(a, k)));
      const on = now.every((p) => p.x < 200e6 && p.x > 80e6);
      await shot(a, "placed");
      await undo(a);
      const back = (await Promise.all(three.map((k) => placeOf(a, k)))).every((p, i) => by(p, away[i]) === "0,0");
      await undo(a);
      step("P1 automatic placement", { gone, placed, on, back }, { ms, now, status: await a.page.textContent("#status") });
    }
    await a.ctx.close();
  }

  if (["S1", "S2", "S3"].some(runs)) {
    const s = await open("Alice", "sch");
    const items = () => ev(s, () => window.sharedcopper.project.items(window.sharedcopper.project.current?.file));
    const settledSch = () => ev(s, () => window.sharedcopper.project.session.settled(20000));
    const wires = (list) => list.filter((i) => i.class === "SCH_LINE").map((i) => i.bbox.join()).sort();
    const box = await s.page.locator("#sch-canvas").boundingBox();
    await s.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

    if (runs("S1")) {
      const first = await items();
      const symbol = first.find((i) => i.ref === "P102") ?? first.find((i) => i.class === "SCH_SYMBOL");
      await ev(s, (k) => window.sharedcopper.project.tools.select([k]), symbol.kiid);
      const now = async () => (await items()).find((i) => i.kiid === symbol.kiid);
      await press(s, ...times(2, "ArrowDown"), "ArrowRight");
      const moved = await until(async () => by(symbol, await now()) === `${MIL50},${2 * MIL50}`, 10000);
      await sleep(REST);
      await settledSch();
      const after = await items();
      const follow = wires(after).join(" ") !== wires(first).join(" ");
      await shot(s, "schematic");
      await press(s, "Control+z");
      const back = await until(async () => by(symbol, await now()) === "0,0", 10000);
      const same = await until(async () => wires(await items()).join(" ") === wires(first).join(" "), 5000);
      await ev(s, (k) => window.sharedcopper.project.tools.select([k]), symbol.kiid);
      await press(s, "ArrowDown", "ArrowDown", "Escape");
      await sleep(REST);
      await settledSch();
      const put = by(symbol, await now()) === "0,0";
      step("S1 a symbol moves with its wires", { moved, follow, back, same, put }, { symbol, now: await now() });
    }

    if (runs("S2")) {
      await press(s, "Escape", "Escape");
      const before = wires(await items());
      // (An empty place: the sheet's lower left)
      const spot = await ev(s, () => { const c = window.sharedcopper.project.pane.view.worldToCss(25.4e6, 190.5e6); return c; });
      await s.page.mouse.move(box.x + spot.x, box.y + spot.y);
      await press(s, "w");
      await until(() => ev(s, () => window.sharedcopper.project.drawing.state.tool === "wire" && window.sharedcopper.project.drawing.state.drawing), 10000);
      await press(s, "Shift+ArrowRight", "Enter");
      await ev(s, () => window.sharedcopper.project.drawing.idle?.());
      await sleep(400);
      await shot(s, "wire");
      await press(s, "End");
      await sleep(300);
      await press(s, "Escape");
      await settledSch();
      const drawn = await until(async () => wires(await items()).length > before.length, 5000);
      const wire = (await items()).find((i) => i.class === "SCH_LINE" && !before.includes(i.bbox.join()));
      const gone = await until(async () => (await s.page.locator(".key-pointer").count()) === 0, 3000);
      step("S2 a wire without the mouse", { gone, drawn, long: !!wire && Math.abs(wire.bbox[2] - 10 * MIL50) < 200000 }, { wire, spot });
    }

    if (runs("S3")) {
      await press(s, "Escape", "Escape");
      await s.page.mouse.move(box.x + 300, box.y + 600);
      await press(s, "n");
      const chosen = (await s.page.locator('#sch-grid [aria-checked="true"]').textContent()) === "25";
      await press(s, "Alt+4");
      const back = (await s.page.locator('#sch-grid [aria-checked="true"]').textContent()) === "50";
      await press(s, "Alt+4");
      const symbol = (await items()).find((i) => i.class === "SCH_SYMBOL");
      await ev(s, (k) => window.sharedcopper.project.tools.select([k]), symbol.kiid);
      const keeps = (await ev(s, () => window.sharedcopper.project.tools.selectionGrid)) === MIL50;
      await press(s, "Escape");
      const was = new Set((await items()).map((i) => i.kiid));
      await ev(s, () => window.sharedcopper.project.drawing.setTool("lines"));
      await press(s, "ArrowRight", "Enter", "Shift+ArrowRight", "ArrowRight");
      await sleep(300);
      await press(s, "End");
      await sleep(400);
      await press(s, "Escape", "Escape");
      await settledSch();
      const line = (await items()).find((i) => !was.has(i.kiid));
      const long = !!line && Math.abs(line.bbox[2] - 11 * 635000) < 200000;
      await shot(s, "lines");
      step("S3 the schematic's grid", { chosen, back, keeps, long }, { line });
    }
    await s.ctx.close();
  }

  const library = async (kind, path) => {
    const l = watch("Alice", await (await context("Alice")).newPage());
    await l.page.goto(`${base}${site.projectUrl}/-/${kind}/${path}?name=Alice&renderer=${renderer}`);
    await ready(l);
    await l.page.locator("#parts [role=option]").first().click();
    await l.page.waitForFunction(() => window.sharedcopperLibrary.editor.current, null, { timeout: 30000 });
    await ev(l, () => window.sharedcopperLibrary.view.drawn());
    await sleep(300);
    return l;
  };

  if (runs("L1")) {
    const l = await library("symbols", SYMBOLS);
    const pin = () =>
      ev(l, async () => {
        const { session, client } = window.sharedcopperLibrary;
        const { save } = await session.exclusive(async () => client.request("sharedcopper.symlibdoc.v1.Save", {}));
        return Object.values(JSON.parse(save).files).join("\n").match(/\(pin [\s\S]*?\(at (\S+) (\S+)/).slice(1).join();
      });
    const from = await pin();
    await clickAt(l, -7.5, 0);
    await until(() => ev(l, () => window.sharedcopperLibrary.tools.selection.length === 1), 10000);
    await press(l, "ArrowUp", "ArrowUp", "ArrowLeft");
    const moved = await until(async () => (await pin()) === "-11.43,2.54", 10000);
    await sleep(REST);
    await shot(l, "symbol");
    await press(l, "Control+z");
    const back = await until(async () => (await pin()) === from, 10000);
    step("L1 a symbol's pin", { moved, back }, { from, now: await pin() });
    await l.ctx.close();
  }

  if (runs("L2")) {
    const l = await library("footprints", "complex_hierarchy.pretty");
    await clickAt(l, 0, 0);
    const chosen = await until(() => ev(l, () => window.sharedcopperLibrary.tools.select.selectedItems.length === 1), 10000);
    const kiid = await ev(l, () => window.sharedcopperLibrary.tools.select.selection[0]);
    const pad = async () => {
      await ev(l, async (k) => { const { select } = window.sharedcopperLibrary.tools; await select.select([k]); await select.settledSelection(); }, kiid);
      return ev(l, () => { const { x, y } = window.sharedcopperLibrary.tools.select.selectedItems[0]; return { x, y }; });
    };
    const from = await pad();
    await press(l, "ArrowDown", "ArrowRight", "ArrowRight");
    await sleep(REST + 300);
    const moved = by(from, await pad()) === "1000000,500000";
    await shot(l, "footprint");
    await press(l, "Control+z");
    await sleep(500);
    const back = by(from, await pad()) === "0,0";
    step("L2 a footprint's pad", { chosen, moved, back }, { from, now: await pad() });
    await l.ctx.close();
  }
  if (pageErrors.length) step("no page errors", { none: false }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
