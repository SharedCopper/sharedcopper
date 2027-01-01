// SPDX-License-Identifier: AGPL-3.0-or-later
// Delete Items, KiCad's Interactive Delete Tool, in each editor (app/src/collab/delete-items.ts), with the document server
// (data dir) and headless pages: Alice deletes, and Bob sees it. The project is KiCad's complex_hierarchy demo, with a
// board, a symbol library, a footprint library, and a drawing sheet of the test's own in it.
//   B1  the board: the tool and its hint; what a click would take is bright; a click deletes a track, one undo step, for Bob too
//   B2  a pad takes its whole footprint, a line its group; a locked track stays; nothing there, nothing goes; Esc ends it
//   B3  Ctrl+Z while the tool is on; the Select button ends it; someone who can only watch doesn't have it
//   S1  the schematic: a wire and a symbol, each with a click, and Esc
//   L1  the symbol editor: a pin and a rectangle
//   L2  the footprint editor: a pad and a line
//   D1  the drawing sheet editor: a line and a text
//   P1  on a phone (390 px): the tool is in the toolbar, and a tap deletes
//
//   node delete-items.mjs (the arguments of library-editor.mjs) [--only <regex>]
import { join } from "node:path";
import { testAccount } from "../../server/test/test-org.ts";
import * as lib from "./library-harness.mjs";
import { base, context, crashed, createProject, dataDir, engine, ev, finish, openLibrary, out, pageErrors, pick, pointerIs, renderer, runs, site, step, until, viewer, watch } from "./library-harness.mjs";

const SYMBOLS = "libs/Parts.kicad_sym";
const FOOTPRINTS = "libs/Parts.pretty";
const SHEET = "company.kicad_wks";
const effects = "(effects (font (size 1.27 1.27)))";
const LIBRARY = `(kicad_symbol_lib (version 20241209) (generator "kicad_symbol_editor") (generator_version "9.0")
  (symbol "Part" (exclude_from_sim no) (in_bom yes) (on_board yes)
    (property "Reference" "U" (at 0 7.62 0) ${effects}) (property "Value" "Part" (at 0 -7.62 0) ${effects})
    (symbol "Part_1_1" (rectangle (start -5.08 5.08) (end 5.08 -5.08) (stroke (width 0.254) (type default)) (fill (type none)))
      (pin passive line (at -7.62 0 0) (length 2.54) (name "A" ${effects}) (number "1" ${effects})) (pin passive line (at -7.62 2.54 0) (length 2.54) (name "B" ${effects}) (number "2" ${effects})))))
`;
const pad = (n, x) => `(pad "${n}" smd rect (at ${x} 0) (size 2 2) (layers "F.Cu" "F.Mask" "F.Paste"))`;
const FOOTPRINT = `(footprint "Part" (version 20241229) (generator "pcbnew") (generator_version "9.0") (layer "F.Cu")
  (property "Reference" "REF**" (at 0 -6 0) (layer "F.SilkS") (effects (font (size 1 1)))) (property "Value" "Part" (at 0 6 0) (layer "F.Fab") (effects (font (size 1 1))))
  (fp_line (start -5 3) (end 5 3) (stroke (width 0.2) (type solid)) (layer "F.SilkS")) ${pad(1, -3)} ${pad(2, 3)})
`;
const track = (y, more = "") => `(segment (start 10 ${y}) (end 40 ${y}) (width 1) ${more} (layer "F.Cu") (net 0) (uuid "00000000-0000-4000-8000-0000000000${y}"))`;
const line = (y, id) => `(gr_line (start 10 ${y}) (end 40 ${y}) (stroke (width 0.5) (type solid)) (layer "F.SilkS") (uuid "${id}"))`;
const G = ["00000000-0000-4000-8000-0000000000a1", "00000000-0000-4000-8000-0000000000a2"];
const BOARD = `(kicad_pcb (version 20241229) (generator "pcbnew") (generator_version "9.0") (general (thickness 1.6)) (paper "A4")
  (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (5 "F.SilkS" user "F.Silkscreen") (1 "F.Mask" user) (13 "F.Paste" user) (25 "Edge.Cuts" user) (35 "F.Fab" user))
  (setup (pad_to_mask_clearance 0)) (net 0 "")
  (footprint "Parts:Part" (layer "F.Cu") (uuid "00000000-0000-4000-8000-0000000000f1") (at 25 30)
    (property "Reference" "R1" (at 0 -4 0) (layer "F.SilkS") (uuid "00000000-0000-4000-8000-0000000000f2") (effects (font (size 1 1)))) ${pad(1, -3)} ${pad(2, 3)})
  ${track(10)} ${track(15)} ${track(20, "(locked yes)")}
  ${line(40, G[0])} ${line(44, G[1])} (group "" (uuid "00000000-0000-4000-8000-0000000000a0") (members "${G[0]}" "${G[1]}"))
)
`;
const WKS = `(kicad_wks (version 20231118) (generator "pl_editor") (generator_version "9.0")
  (setup (textsize 1.5 1.5) (linewidth 0.15) (textlinewidth 0.15) (left_margin 10) (right_margin 10) (top_margin 10) (bottom_margin 10))
  (rect (name "border") (start 0 0 ltcorner) (end 0 0)) (line (name "rule") (start 50 60 ltcorner) (end 150 60 ltcorner)) (tbtext "Confidential" (name "note") (pos 60 100 ltcorner) (font (size 6 6))))
`;

const HINT = /^Delete Items: (click|tap) an item to delete it\.$/;
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
const status = (p) => p.page.textContent("#status");
const says = (p, re) => until(async () => re.test(await status(p)), 6000);

async function openProject(name, view, o = {}) {
  const p = watch(name, await (o.ctx ?? (await context(name, o))).newPage());
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=${view}`);
  await p.page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session && window.sharedcopper.collab?.session, null, { timeout: 180000 });
  return p;
}
/** The canvas @a which ("board" or "sch") of a project's page: where a point (mm) is, and a view of @a across mm from a corner on. */
const spot = (p, which, x, y) =>
  ev(p, ([w, wx, wy]) => {
    const view = w === "board" ? window.sharedcopper.collab.view : window.sharedcopper.project.pane.view;
    const c = view.worldToCss(wx * 1e6, wy * 1e6), r = view.canvas.getBoundingClientRect();
    return { x: r.left + c.x, y: r.top + c.y };
  }, [which, x, y]);
const show = (p, which, x, y, across) =>
  ev(p, async ([w, x0, y0, a]) => {
    const view = w === "board" ? window.sharedcopper.collab.view : window.sharedcopper.project.pane.view;
    await view.setViewport(x0 * 1e6, y0 * 1e6, (a * 1e6) / view.canvas.getBoundingClientRect().width);
    await view.drawn();
  }, [which, x, y, across]);
const over = async (p, which, x, y) => {
  const c = await spot(p, which, x, y);
  await p.page.mouse.move(c.x, c.y, { steps: 4 });
};
const click = async (p, which, x, y) => {
  await over(p, which, x, y);
  await p.page.mouse.down();
  await p.page.mouse.up();
};
/** What is drawn within 3 mm of a point; the pointer isn't in it. */
async function look(p, which, x, y) {
  const [a, b] = [await spot(p, which, x - 3, y - 3), await spot(p, which, x + 3, y + 3)];
  return (await p.page.screenshot({ clip: { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y } })).toString("base64");
}
/** Whether what is at a point looks different once the pointer is on it. */
async function brightens(p, which, x, y, [ax, ay]) {
  await over(p, which, ax, ay);
  await p.page.waitForTimeout(300);
  const before = await look(p, which, x, y);
  await over(p, which, x, y);
  return !!(await until(async () => (await look(p, which, x, y)) !== before, 4000));
}
const there = (p, kiid) => ev(p, async (id) => !!(await window.sharedcopper.client.request("sharedcopper.edit.v1.ItemInfo", { kiid: id })).info, kiid);
const T = (y) => `00000000-0000-4000-8000-0000000000${y}`;
const stepHint = (p) => p.page.locator(".step-hint:not([hidden]) .draw-hint-text").textContent({ timeout: 500 }).catch(() => "");
const pressed = (p, sel) => p.page.locator(sel).getAttribute("aria-pressed");
const boardPointer = (p) => ev(p, () => getComputedStyle(window.sharedcopper.collab.view.canvas).cursor.slice(0, 9));
const undo = (p) => p.page.keyboard.press("Control+z");

try {
  await createProject(SYMBOLS, { [SYMBOLS]: LIBRARY, [`${FOOTPRINTS}/Part.kicad_mod`]: FOOTPRINT, [SHEET]: WKS, "complex_hierarchy.kicad_pcb": BOARD }, "sharedcopper.symlibdoc.v1");
  let alice, bob;
  if (["B1", "B2", "B3", "S1"].some(runs)) {
    alice = await openProject("Alice", "pcb");
    bob = await openProject("Bob", "pcb");
    await show(alice, "board", 0, 0, 80);
  }

  if (runs("B1")) {
    const seq = await ev(alice, () => window.sharedcopper.collab.session.serverSeq);
    await alice.page.click("#tool-delete");
    const hint = await stepHint(alice);
    const on = [await pressed(alice, "#tool-delete"), await pressed(alice, "#tool-select")].join();
    const bright = await brightens(alice, "board", 25, 10, [60, 50]);
    await shot(alice, "board");
    const cursor = await boardPointer(alice);
    await click(alice, "board", 25, 10);
    const gone = await until(async () => !(await there(alice, T(10))) && !(await there(bob, T(10))));
    const kept = await there(alice, T(15));
    const said = await status(alice);
    const seqs = (await ev(alice, () => window.sharedcopper.collab.session.serverSeq)) - seq;
    await alice.page.click("#undo");
    const back = await until(async () => (await there(alice, T(10))) && (await there(bob, T(10))));
    step("B1 the board: what a click takes is bright, and a click deletes it", {
      hint: HINT.test(hint), on: on === "true,false", bright, cursor: cursor.startsWith("image-set") || engine !== "chromium" || cursor, gone: !!gone, kept, said: said === "Deleted. Undo brings it back.", one: seqs > 0, back: !!back,
      still: HINT.test(await stepHint(alice)),
    }, { hint, on, cursor, said, seqs });
  }

  if (runs("B2")) {
    if ((await pressed(alice, "#tool-delete")) !== "true") await alice.page.click("#tool-delete");
    await click(alice, "board", 25, 20);
    const locked = await says(alice, /^This item is locked\. Unlock it to delete it\.$/);
    const stays = await there(alice, T(20));
    await click(alice, "board", 70, 48);
    const nothing = await says(alice, /^Nothing there to delete\.$/);
    await click(alice, "board", 22, 30);
    const part = await until(async () => !(await there(alice, T("f1"))) && !(await there(bob, T("f1"))));
    await click(alice, "board", 25, 40);
    const group = await until(async () => !(await there(bob, G[0])) && !(await there(bob, G[1])));
    await alice.page.keyboard.press("Escape");
    const over_ = [await stepHint(alice), await pressed(alice, "#tool-delete"), await pressed(alice, "#tool-select")].join();
    await click(alice, "board", 25, 15);
    const selects = await until(() => ev(alice, () => window.sharedcopper.collab.tool.selection.length === 1));
    step("B2 a footprint and a group go as a whole, a locked track stays, and Esc ends it", {
      locked, stays, nothing, part: !!part, group: !!group, over: over_ === ",false,true", selects: !!selects, kept: await there(alice, T(15)),
    }, { over_, status: await status(alice) });
  }

  if (runs("B3")) {
    await alice.page.keyboard.press("Escape");
    await alice.page.click("#tool-delete");
    await click(alice, "board", 25, 15);
    const gone = await until(async () => !(await there(alice, T(15))));
    await undo(alice);
    const back = await until(async () => (await there(alice, T(15))) && (await there(bob, T(15))));
    const still = HINT.test(await stepHint(alice));
    await alice.page.click("#tool-select");
    const ended = [await stepHint(alice), await pressed(alice, "#tool-delete"), await pressed(alice, "#tool-select")].join();
    const ctx = await viewer(testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" }));
    const vera = await openProject("Vera", "pcb", { ctx });
    const offered = await vera.page.click("#tool-delete", { timeout: 2000 }).then(() => true, () => false);
    await ctx.close();
    step("B3 undo while it is on, the Select button, and someone who can only watch", { gone: !!gone, back: !!back, still, ended: ended === ",false,true", watching: !offered && (await there(alice, T(15))) }, { ended, offered });
  }

  if (runs("S1")) {
    const s = await openProject("Sam", "sch");
    const all = await ev(s, () => window.sharedcopper.project.items("complex_hierarchy.kicad_sch"));
    const wires = all.filter((i) => i.class === "SCH_LINE" && i.bbox[2] > 5e6 && i.bbox[3] < 1e6);
    const symbols = all.filter((i) => i.class === "SCH_SYMBOL");
    const mm = (i) => [(i.bbox[0] + i.bbox[2] / 2) / 1e6, (i.bbox[1] + i.bbox[3] / 2) / 1e6];
    const count = (p, id) => ev(p, (k) => window.sharedcopper.project.items("complex_hierarchy.kicad_sch").then((l) => l.some((i) => i.kiid === k)), id);
    const wire = wires[0];
    const [wx, wy] = mm(wire);
    await show(s, "sch", wx - 20, wy - 15, 60);
    const button = s.page.locator('#sch-draw [data-tool="deleteItems"]');
    await button.click();
    await until(async () => HINT.test(await s.page.textContent("#sch-draw-hint .draw-hint-text")), 5000);
    const hint = await s.page.textContent("#sch-draw-hint .draw-hint-text");
    const on = await button.getAttribute("aria-pressed");
    const bright = await brightens(s, "sch", wx, wy, [wx - 18, wy - 12]);
    await shot(s, "schematic");
    await click(s, "sch", wx, wy);
    const wireGone = await until(async () => !(await count(s, wire.kiid)) && !(await count(bob, wire.kiid)));
    // (Over a symbol's middle there may be something else)
    let symbol, sx, sy;
    for (symbol of symbols) {
      [sx, sy] = mm(symbol);
      const hit = await ev(s, (p) => window.sharedcopper.client.request("sharedcopper.schselect.v1.Deletable", p), { x: sx * 1e6, y: sy * 1e6 });
      if (hit.kiid === symbol.kiid) break;
    }
    await show(s, "sch", sx - 30, sy - 20, 60);
    await click(s, "sch", sx, sy);
    const symbolGone = await until(async () => !(await count(bob, symbol.kiid)));
    const picked = await ev(s, () => window.sharedcopper.project.pane.tools.selection.length);
    await undo(s);
    const back = await until(() => count(bob, symbol.kiid));
    await s.page.keyboard.press("Escape");
    const ended = [await s.page.locator("#sch-draw-hint").isVisible(), await button.getAttribute("aria-pressed")].join();
    step("S1 the schematic: a wire and a symbol, each with a click", { hint: HINT.test(hint), on: on === "true", bright, wireGone: !!wireGone, symbolGone: !!symbolGone, none: picked === 0, back: !!back, ended: ended === "false,false" }, { hint, on, ended, picked, said: await status(s) });
    await s.page.close();
  }
  for (const p of [alice, bob]) await p?.ctx.close();

  for (const [id, kind, path, name, first, second] of [
    ["L1", "symbols", SYMBOLS, "Part", [-6.4, 0], [5.08, 0]],
    ["L2", "footprints", FOOTPRINTS, "Part", [-3, 0], [0, 3]],
  ]) {
    if (!runs(id)) continue;
    site.libraryUrl = `${site.projectUrl}/-/${kind}/${path}`;
    const p = await openLibrary("Alice");
    await pick(p, name);
    const button = p.page.locator('#canvas-draw [data-tool="deleteItems"]');
    const boxes = () => ev(p, async (k) => {
      const { client, tools } = window.sharedcopperLibrary;
      await (k === "symbols" ? client.request("sharedcopper.symtool.v1.Event", { op: "get" }) : 0);
      await tools.refresh();
      return window.sharedcopperLibrary.session.serverSeq;
    }, kind);
    const before = await boxes();
    await button.click();
    await until(async () => HINT.test(await p.page.textContent("#draw-hint .draw-hint-text")), 5000);
    const hint = await p.page.textContent("#draw-hint .draw-hint-text");
    await lib.moveTo(p, 0, -1.3);
    await p.page.waitForTimeout(300);
    const plain = await p.page.locator("#canvas").screenshot();
    await lib.moveTo(p, ...first);
    const bright = await until(async () => !plain.equals(await p.page.locator("#canvas").screenshot()), 4000);
    const eraser = await pointerIs(p, "eraser");
    await shot(p, kind);
    const was = await lib.fileOf(kind === "symbols" ? path : `${path}/Part.kicad_mod`);
    await lib.clickAt(p, ...first);
    const one = await until(async () => (await status(p)) === "Deleted. Undo brings it back.");
    await lib.settled(p);
    const after = await boxes();
    await lib.clickAt(p, ...second);
    await until(async () => (await boxes()) > after);
    await lib.settled(p);
    const both = (await boxes()) > after;
    await p.page.click("#undo");
    await lib.settled(p);
    await p.page.keyboard.press("Escape");
    await until(async () => (await button.getAttribute("aria-pressed")) === "false", 5000);
    const ended = [await p.page.locator("#draw-hint").isVisible(), await button.getAttribute("aria-pressed")].join();
    const save = await ev(p, async (k) => (await window.sharedcopperLibrary.client.request(`sharedcopper.${k}.v1.Save`, {})).save, kind === "symbols" ? "symlibdoc" : "fplibdoc");
    const text = typeof save === "string" ? save : JSON.stringify(save);
    const [gone, kept] = kind === "symbols" ? [/number \\?"1\\?"/, /rectangle/] : [/pad \\?"1\\?"/, /fp_line/];
    step(`${id} the ${kind === "symbols" ? "symbol" : "footprint"} editor: two items, and the second one undone`, {
      hint: HINT.test(hint), bright: !!bright, eraser, one: !!one, more: after > before, both, gone: gone.test(was) && !gone.test(text), kept: kept.test(text), ended: ended === "false,false",
    }, { hint, ended, said: await status(p), text: text.slice(0, 700) });
    await p.ctx.close();
  }

  if (runs("D1") || runs("P1")) {
    const open = async (name, o) => {
      const p = watch(name, await (await context(name, o)).newPage());
      await p.page.goto(`${base}${site.projectUrl}/-/drawing-sheets/${SHEET}?name=${name}`);
      await p.page.waitForFunction(() => window.sharedcopperSheet, null, { timeout: 120000 });
      return p;
    };
    const names = (p) => ev(p, () => window.sharedcopperSheet.painted().items.map((i) => i.state.name));
    const at = (p, x, y) => ev(p, ([wx, wy]) => {
      const r = document.getElementById("canvas").getBoundingClientRect(), c = window.sharedcopperSheet.view.worldToCss(wx * 1e6, wy * 1e6);
      return { x: r.left + c.x, y: r.top + c.y };
    }, [x, y]);
    const button = (p) => p.page.locator('#canvas-draw [data-tool="deleteItems"]');
    if (runs("D1")) {
      const p = await open("Alice");
      await button(p).click();
      const hint = await p.page.textContent("#draw-hint .draw-hint-text");
      const c = await at(p, 110, 70);
      await p.page.mouse.move(c.x, c.y, { steps: 3 });
      const hovered = await until(() => ev(p, () => !!window.sharedcopperSheet.tools.hovered));
      await shot(p, "drawing-sheet");
      await p.page.mouse.click(c.x, c.y);
      const gone = await until(async () => !(await names(p)).includes("rule"));
      const none = await ev(p, () => window.sharedcopperSheet.tools.selection.length);
      await p.page.keyboard.press("Escape");
      const ended = [await p.page.locator("#draw-hint").isVisible(), await button(p).getAttribute("aria-pressed")].join();
      step("D1 the drawing sheet editor: a line", { hint: HINT.test(hint), hovered: !!hovered, gone: !!gone, kept: (await names(p)).includes("note"), none: none === 0, ended: ended === "false,false" }, { hint, ended, names: await names(p) });
      await p.ctx.close();
    }
    if (runs("P1")) {
      const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
      const p = await openProject("Pat", "pcb", phone);
      await show(p, "board", 0, 0, 60);
      await p.page.locator("#tool-delete").scrollIntoViewIfNeeded();
      await p.page.locator("#tool-delete").tap();
      const hint = await stepHint(p);
      await p.page.waitForTimeout(200);
      await shot(p, "phone");
      const c = await spot(p, "board", 25, 15);
      await p.page.touchscreen.tap(c.x, c.y);
      const gone = await until(async () => !(await there(p, T(15))));
      await p.page.locator(".step-hint:not([hidden]) button", { hasText: "Done" }).tap();
      const ended = await pressed(p, "#tool-delete");
      const wide = await ev(p, () => document.documentElement.scrollWidth <= innerWidth);
      step("P1 a phone: a tap deletes, and Done ends it", { hint: HINT.test(hint), gone: !!gone, ended: ended === "false", wide }, { hint, ended });
      await p.ctx.close();
    }
  }
  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
