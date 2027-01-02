// SPDX-License-Identifier: AGPL-3.0-or-later
// The command search (app/src/command-search/), in every editor, with the document server (data dir) and headless Chromium
// pages, on KiCad's complex_hierarchy demo.
//   B1  Ctrl+K and the toolbar's button open it; a command is found by other words, and Enter does it
//   B2  the keyboard: the arrows, around the ends, Esc, the key again; the focus goes back where it was
//   B3  what can't be done now is listed with the reason, and choosing it does nothing
//   B4  a command of the other editor, or of the 3D view, shows that first
//   B5  those used recently come first, and stay after a reload
//   B6  with something selected, its commands are there, and act on it
//   B7  tools start without a first point, and a tool in use makes way for a command about the selection
//   O1  the places that are no command (app/src/places/): each opens, in its editor, and changes nothing in the design
//   O2  they keep Split, show an editor alone, aren't there twice, and say why they can't be opened
//   A1  every command that can be done on the board, in the schematic, and in 3D is taken when it is chosen
//   V1  whoever can only view, or looks at an earlier version, has what changes nothing
//   L1  every command of the footprint editor and the symbol editor
//   D1  every command of the drawing sheet editor
//   G1  every command of the Gerber viewer, with nothing open and with files
//   P1  a phone: the button is in view, the box fits above the keyboard, and a tap does it
//   T1  readable in the light and the dark theme
//
//   node command-search.mjs <library-editor.mjs's arguments>
import { join } from "node:path";
import { GROUPS } from "../src/keys/commands.ts";
import { PLACES } from "../src/places/places.ts";
import { base, context, crashed, createProject, ev, finish, out, pageErrors, ready, renderer, runs, site, sleep, step, until, watch } from "./library-harness.mjs";

const SHEET = "company.kicad_wks";
const COMMAND_IDS = new Set(GROUPS.flatMap((g) => Object.keys(g.commands)));
const PLACE = new Map(PLACES.map((p) => [p.id, p]));
const WKS = `(kicad_wks (version 20231118) (generator "pl_editor") (generator_version "9.0")
  (setup (textsize 1.5 1.5) (linewidth 0.15) (textlinewidth 0.15) (left_margin 10) (right_margin 10) (top_margin 10) (bottom_margin 10))
  (tbtext "\${TITLE}" (name "title") (pos 150 90) (font (size 8 8))))
`;
const gerber = (y) => `%FSLAX46Y46*%\n%MOMM*%\n%ADD10C,1.0*%\nD10*\nX1000000Y${y}D03*\nX9000000Y${y}D03*\nX1000000Y${y}D02*\nX9000000Y${y}D01*\nM02*\n`;

const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
const BOX = "#command-search";
const isOpen = (p) => ev(p, () => document.getElementById("command-search").open);
const status = (p) => ev(p, () => document.getElementById("status").textContent);
const press = (p, key) => p.page.keyboard.press(key);

async function open(p) {
  if (!(await isOpen(p))) await press(p, "Control+k");
  await p.page.waitForSelector(`${BOX}[open]`, { timeout: 5000 });
}
/** The options for @a query: id, text, and why it can't be done. */
async function find(p, query) {
  await open(p);
  await p.page.fill(`${BOX} input`, query);
  return options(p);
}
const options = (p) =>
  ev(p, () =>
    [...document.querySelectorAll("#command-search [role=option]")].map((o) => ({
      id: o.dataset.id,
      name: o.querySelector(".cs-name").textContent,
      where: o.querySelector(".cs-where")?.lastChild.textContent ?? "",
      why: o.querySelector(".cs-why")?.lastChild.textContent ?? "",
      off: o.getAttribute("aria-disabled") === "true",
      on: o.getAttribute("aria-selected") === "true",
    })),
  );
const active = (p) => ev(p, () => document.getElementById(document.querySelector("#command-search input").getAttribute("aria-activedescendant") ?? "-")?.dataset.id ?? "");
/** Find @a id by @a query, and choose it with a press. */
async function run(p, id, query) {
  await find(p, query);
  await p.page.click(`${BOX} [role=option][data-id="${id}"]`);
}

/** Back to nothing under way: dialogs, menus, and tools closed. */
async function calm(p) {
  for (let i = 0; i < 5; i++) {
    await ev(p, () => {
      for (const d of document.querySelectorAll("dialog[open]")) d.close();
      document.activeElement?.blur();
    });
    await press(p, "Escape");
    if (!(await ev(p, () => document.querySelector("dialog[open], .popup-menu")))) break;
  }
}

/** What opens a dialog that takes a while. */
const DIALOGS = ["board.addFootprint", "board.getFootprint", "sch.symbol", "sch.power", "board.importGraphics", "sch.importGraphics", "board.zoneManager"];

/**
 * Choose every command of @a editor that can be done now, each by its own name as the box finds it. Those that nothing took
 * say so in the status line, which is what this looks for.
 */
async function runAll(p, editor, { before = async () => {}, skip = [] } = {}) {
  await ev(p, () => {
    window.untaken = [];
    window.open = () => null;
    const el = document.getElementById("status");
    window.watchingStatus?.disconnect();
    window.watchingStatus = new MutationObserver(() => window.untaken.push(el.textContent));
    window.watchingStatus.observe(el, { childList: true, characterData: true, subtree: true });
  });
  await before();
  await find(p, "");
  const all = (await ev(p, (of) => [...document.querySelectorAll("#command-search [role=group]")].flatMap((g) => (g.querySelector(".cs-heading").textContent.startsWith(of) ? [...g.querySelectorAll("[role=option]")].map((o) => ({ id: o.dataset.id, name: o.querySelector(".cs-name").textContent })) : [])), editor)).filter((o) => COMMAND_IDS.has(o.id)); // (O1 has the places)
  await press(p, "Escape");
  const bad = [];
  const off = {};
  let done = 0;
  for (const { id, name } of all) {
    if (skip.includes(id)) continue;
    await before();
    const o = (await find(p, name)).find((x) => x.id === id);
    if (!o) {
      bad.push(`${id}: “${name}” doesn't find it`);
      await press(p, "Escape");
      continue;
    }
    if (o.off) {
      (off[o.why] ??= []).push(id);
      await press(p, "Escape");
      continue;
    }
    await ev(p, () => (window.untaken.length = 0));
    await p.page.click(`${BOX} [role=option][data-id="${id}"]`);
    await sleep(id === "board.tuningSettings" || id === "board.customSizes" ? 1500 : 60);
    // (Its dialog is loaded first: not over the next one)
    if (DIALOGS.includes(id)) await until(() => ev(p, () => !!document.querySelector("dialog[open]")), 10000);
    const said = (await ev(p, () => window.untaken)).filter((t) => t.startsWith(`${name}: `) && /not available right now|first\.$/.test(t));
    if (said.length) bad.push(`${id}: ${said[0]}`);
    done++;
    await calm(p);
  }
  return { listed: all.length, done, off, bad };
}

async function board(name, o = {}, view = "board") {
  const p = watch(name, await (await context(name, o)).newPage());
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=${view}`);
  await loaded(p);
  await ev(p, (v) => window.sharedcopper.project.setMode(v), view);
  await sleep(500);
  return p;
}
const loaded = (p) => p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.project?.session && document.querySelector("#display-options [data-cmd]"), null, { timeout: 180000 });
const tool = (p) => ev(p, () => [...document.querySelectorAll("#collab-tools [aria-pressed=true]")].map((b) => b.id).join());
const mode = (p) => ev(p, () => window.sharedcopper.project.mode());
const footprint = (p, n = 0) => ev(p, async (i) => (await window.sharedcopper.collab.list("FOOTPRINT"))[i].kiid, n);

try {
  await createProject(SHEET, { [SHEET]: WKS }, "sharedcopper.sheetdoc.v1");

  if (["B1", "B2", "B3", "B4", "B5", "B6", "B7", "O1", "O2", "A1", "V1", "T1"].some(runs)) {
    const p = await board("Alice");

    if (runs("B1")) {
      await press(p, "Control+k");
      const byKey = await until(() => isOpen(p), 3000);
      const roles = await ev(p, () => {
        const i = document.querySelector("#command-search input");
        return i === document.activeElement && i.role === "combobox" && document.getElementById(i.getAttribute("aria-controls"))?.role === "listbox";
      });
      await shot(p, "empty");
      const pour = await find(p, "polygon pour");
      await shot(p, "query");
      const typo = (await find(p, "rotue trakcs"))[0]?.id;
      const order = (await find(p, "tracks route"))[0]?.id;
      const none = await find(p, "zzzz");
      const says = await p.page.locator(`${BOX} .cs-empty`).textContent();
      await find(p, "trace");
      await press(p, "Enter");
      const closed = !(await isOpen(p));
      const routes = await until(async () => (await tool(p)).includes("tool-route"), 3000);
      await calm(p);
      await p.page.click("#command-search-btn");
      const byButton = await until(() => isOpen(p), 3000);
      await find(p, "zoom to fit");
      await press(p, "Enter");
      const free = await ev(p, () => document.activeElement === document.body);
      // (A laptop's width: the button mustn't be what makes the toolbar two rows)
      await p.page.setViewportSize({ width: 1440, height: 900 });
      await sleep(500);
      const bar = await ev(p, () => document.querySelector(".toolbar").offsetHeight);
      await shot(p, "laptop");
      await p.page.setViewportSize({ width: 1400, height: 900 });
      step("B1 Ctrl+K and the button open it, and Enter does what is found", { byKey, roles, pour: pour[0]?.id === "board.zone", typo: typo === "board.route", order: order === "board.route", none: !none.length && says === "Nothing matches “zzzz”.", closed, routes, byButton, free, oneRow: bar < 60 }, { bar, pour: pour.slice(0, 4), typo, order, says });
    }

    if (runs("B2")) {
      await ev(p, () => document.getElementById("fit").focus());
      await open(p);
      const list = await find(p, "grid");
      const first = await active(p);
      await press(p, "ArrowDown");
      const second = await active(p);
      await press(p, "ArrowUp");
      await press(p, "ArrowUp");
      const last = await active(p);
      const seen = await ev(p, () => {
        const o = document.querySelector("#command-search [aria-selected=true]").getBoundingClientRect();
        const l = document.querySelector("#command-search .cs-list").getBoundingClientRect();
        return o.top >= l.top && o.bottom <= l.bottom + 1;
      });
      await press(p, "Escape");
      const back = !(await isOpen(p)) && (await ev(p, () => document.activeElement.id === "fit"));
      await ev(p, () => document.activeElement.blur());
      await open(p);
      await press(p, "Control+k");
      const again = !(await isOpen(p));
      // From a text field; but not over another dialog
      await p.page.click("#help-btn");
      await p.page.waitForSelector("#shortcuts-dialog[open]");
      await press(p, "Control+k");
      const overDialog = await isOpen(p);
      await press(p, "Escape");
      await ev(p, () => {
        const i = Object.assign(document.createElement("input"), { id: "typed" });
        document.body.append(i);
        i.focus();
      });
      await press(p, "Control+k");
      const fromField = await isOpen(p);
      await press(p, "Escape");
      const toField = await ev(p, () => document.activeElement.id === "typed");
      await ev(p, () => document.getElementById("typed").remove());
      // An open menu makes way
      await p.page.click("#doc-menu-btn");
      await p.page.waitForSelector(".popup-menu");
      await press(p, "Control+k");
      const menuGone = (await isOpen(p)) && !(await ev(p, () => document.querySelector(".popup-menu")));
      await press(p, "Escape");
      // The editor's keys stay away meanwhile
      await calm(p);
      await open(p);
      await p.page.keyboard.type("x");
      await press(p, "Delete");
      await press(p, "Escape");
      const quiet = !(await tool(p)).includes("tool-route");
      step(
        "B2 the keyboard: arrows, Esc, and the focus back where it was",
        { first: first === list[0].id, second: second === list[1].id, last: last === list.at(-1).id, seen, back, again, overDialog: !overDialog, fromField, toField, menuGone, quiet },
        { first, second, last, n: list.length },
      );
    }

    if (runs("B3")) {
      await ev(p, () => window.sharedcopper.collab.select([]));
      const [rot] = await find(p, "rotate clockwise");
      await press(p, "Enter");
      await sleep(100);
      const stays = await isOpen(p);
      const heard = await ev(p, () => document.querySelector("#command-search [role=status]").textContent);
      await shot(p, "blocked");
      const undo = (await find(p, "undo")).find((o) => o.id === "edit.undo");
      const origin = (await find(p, "local origin"))[0];
      await press(p, "Escape");
      step(
        "B3 what can't be done says why",
        { rot: rot?.id === "board.rotateCw" && rot.off && rot.why === "Select something first", stays, heard: heard === "Rotate clockwise: Select something first", undo: undo?.why === "Nothing to undo", origin: origin?.why === "Point at the canvas and press Space" },
        { rot, heard, undo, origin },
      );
    }

    if (runs("B4")) {
      await run(p, "sch.label", "net label");
      const sch = await until(async () => (await mode(p)) === "sch", 5000);
      const label = await until(() => ev(p, () => window.sharedcopper.project.tools.drawing.state.tool === "label"), 5000);
      await calm(p);
      await run(p, "3d.bottom", "look from the bottom");
      const in3d = await until(async () => (await mode(p)) === "3d", 5000);
      const loaded3d = await until(() => ev(p, () => !!window.sharedcopper.get3d?.()?.board3d), 120000);
      const there = (await find(p, "")).map((o) => o.id);
      await press(p, "Escape");
      await run(p, "3d.back", "close 3d");
      const back = await until(async () => (await mode(p)) === "sch", 5000);
      await run(p, "board.measure", "ruler");
      const onBoard = await until(async () => (await mode(p)) === "board", 5000);
      await calm(p);
      step("B4 another editor's command shows that editor first", { sch, label, in3d, loaded3d, oneWay: there.includes("3d.back") && !there.includes("board.show3d") && !there.includes("view.fit"), back, onBoard }, { mode: await mode(p) });
    }

    if (runs("B5")) {
      await run(p, "board.measure", "ruler");
      await calm(p);
      await run(p, "view.fit", "zoom to fit");
      const lately = () => ev(p, () => [...document.querySelector("#command-search [role=group]").querySelectorAll("[role=option]")].map((o) => o.dataset.id));
      await open(p);
      const now = await lately();
      const heading = await p.page.locator(`${BOX} .cs-heading`).first().textContent();
      await press(p, "Enter");
      await p.page.reload();
      await loaded(p);
      await sleep(500);
      await open(p);
      const after = await lately();
      await press(p, "Escape");
      step("B5 those used recently are first, after a reload too", { now: now[0] === "view.fit" && now[1] === "board.measure", heading: heading === "Recently used", after: after[0] === "view.fit" && after.length <= 5 }, { now, after, heading });
    }

    if (runs("B6")) {
      const id = await footprint(p);
      const angle = () => ev(p, async (k) => (await window.sharedcopper.collab.info(k)).orientation, id);
      await ev(p, (k) => window.sharedcopper.collab.select([k]), id);
      await sleep(300);
      const was = await angle();
      await run(p, "board.rotateCcw", "rotate counter");
      const turned = await until(async () => (await angle()) !== was, 8000);
      const kept = await ev(p, (k) => window.sharedcopper.collab.tool.selection.join() === k, id);
      // (The board shows the turn before the server has it, and the box says what can be done as it opens)
      await until(() => ev(p, () => window.sharedcopper.collab.session.canUndo), 8000);
      await run(p, "edit.undo", "undo");
      const undone = await until(async () => (await angle()) === was, 8000);
      step("B6 a command about the selection acts on it", { turned, kept, undone }, { was, now: await angle() });
    }

    if (runs("B7")) {
      await calm(p);
      // (The pointer rests over the board: what is under it is not what is meant)
      const r = await p.page.locator("#stage").boundingBox();
      await p.page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
      await run(p, "board.line", "draw line");
      const draws = await until(() => ev(p, () => window.sharedcopper.collab.drawing.state.tool === "line"), 5000);
      await sleep(300);
      const point = await ev(p, () => !!window.sharedcopper.collab.drawing.state.inProgress);
      await ev(p, (k) => window.sharedcopper.collab.select([k]), await footprint(p));
      await sleep(300);
      const exact = (await find(p, "move exactly"))[0];
      await press(p, "Enter");
      const dialog = exact.off || (await until(() => ev(p, () => !!document.querySelector("dialog[open]:not(#command-search)")), 5000));
      await calm(p);
      await run(p, "sch.wire", "wire");
      const wires = await until(() => ev(p, () => window.sharedcopper.project.tools.drawing.state.tool === "wire" && !window.sharedcopper.project.tools.drawing.state.drawing), 5000);
      await calm(p);
      await run(p, "board.find", "find footprints");
      await calm(p);
      step("B7 a tool starts without a first point, and makes way", { draws, point: !point, dialog, wires }, { exact });
    }

    if (runs("O1")) {
      const seqs = () => ev(p, () => [window.sharedcopper.collab.session, window.sharedcopper.project.session].map((s) => [s.serverSeq, s.pendingCount]));
      await ev(p, () => {
        window.lit = [];
        new MutationObserver((all) => {
          for (const { target: e } of all) if (e.classList.contains("place-lit") && e.checkVisibility()) window.lit.push(e.id || e.className);
        }).observe(document, { subtree: true, attributes: true, attributeFilter: ["class"] });
      });
      p.page.on("filechooser", () => {});
      /** What is open, pressed, and said on the page. */
      const look = () =>
        ev(p, () => {
          const seen = (e) => e.checkVisibility() && e.getBoundingClientRect().width > 0;
          const name = (e) => e.id || e.getAttribute("aria-label") || e.className;
          return [
            ...[...document.querySelectorAll("dialog[open], [role=dialog], .popup-menu, .sch-panel, .settings-popover, .plugin-panel, aside section, .dock-section, .panel-card, [aria-pressed=true], [aria-expanded=true]")].filter(seen).map(name),
            ...[...document.querySelectorAll("#tool-hints, #sch-draw-hint, .canvas-hint, .step-hint")].filter(seen).map((e) => e.textContent),
          ].join("|");
        });
      const quiet = async () => {
        await calm(p);
        await ev(p, () => {
          for (const b of document.querySelectorAll(".sch-panel button[aria-label=Close], .plugin-panel button[aria-label=Close], .plugin-panel button[aria-label^=Close], .place-note button")) if (b.checkVisibility()) b.click();
          const s = document.getElementById("settings-popover");
          if (!s.hidden) document.getElementById("settings-btn").click();
          delete document.documentElement.dataset.place;
          window.lit = [];
        });
      };
      await quiet();
      await ev(p, () => window.sharedcopper.project.setMode("board"));
      const before = await seqs();
      const listed = (await find(p, "")).filter((o) => PLACE.has(o.id) && !COMMAND_IDS.has(o.id));
      await press(p, "Escape");
      const ids = [...new Set(listed.map((o) => o.id))];
      const bad = [];
      for (const id of ids) {
        const place = PLACE.get(id);
        // (From the board, or for what is on the board from the schematic: it has to come up)
        await ev(p, (m) => window.sharedcopper.project.setMode(m), id === "board" || place.view === "board" ? "sch" : "board");
        await sleep(60);
        const plain = await look();
        const name = listed.find((o) => o.id === id)?.name;
        const o = (await find(p, name)).find((x) => x.id === id);
        if (!o || o.off) {
          bad.push(`${id}: ${o ? o.why : `“${name}” doesn't find it`}`);
          await press(p, "Escape");
          continue;
        }
        const pages = p.ctx.pages().length;
        await p.page.click(`${BOX} [role=option][data-id="${id}"]`);
        const came = await until(() => ev(p, () => document.documentElement.dataset.place), 20000);
        const changed = await until(async () => (await ev(p, () => window.lit.length)) > 0 || (await look()) !== plain, 8000);
        await sleep(150);
        const at = await mode(p);
        const want = id === "split" ? "split" : place.view === "any" ? at : place.view;
        // (What a press outside it closes is still there)
        const open = !/^(settings)$/.test(id) || (await ev(p, () => !document.getElementById("settings-popover").hidden));
        if (came !== `${id} opened` || !changed || at !== want || !open) bad.push(`${id}: ${came}${changed ? "" : ", nothing changed"}${at === want ? "" : `, in ${at}`}${open ? "" : ", closed again"}`);
        if (p.ctx.pages().length !== pages) bad.push(`${id}: opened a page`);
        if (id === "board-setup/stackup") await shot(p, "place-stackup");
        await quiet();
      }
      const after = await seqs();
      const missing = PLACES.filter((x) => !COMMAND_IDS.has(x.id) && !ids.includes(x.id)).map((x) => x.id);
      step("O1 every place opens", { all: !bad.length, many: ids.length > 110, same: JSON.stringify(before) === JSON.stringify(after) }, { bad, n: ids.length, missing, before, after });
      console.error(JSON.stringify({ places: ids.length, missing }));
      await ev(p, () => window.sharedcopper.project.setMode("board"));
    }

    if (runs("O2")) {
      await calm(p);
      const names = async (q) => (await find(p, q)).map((o) => o.id);
      // (As commands only)
      const twice = [];
      for (const [q, id] of [["zone manager", "zone-manager"], ["track skew", "track-skew"], ["measure tool", "measure"], ["find", "find"], ["update pcb from schematic", "sch/update-pcb"], ["3d view", "3d"], ["route tracks", "board.route"]]) {
        const got = await names(q);
        if (id.includes(".") ? got.filter((x) => x === id).length !== 1 : got.includes(id)) twice.push(id);
      }
      await press(p, "Escape");
      await run(p, "split", "side by side");
      const split = await until(async () => (await mode(p)) === "split", 5000);
      await run(p, "net-inspector", "net inspector");
      const stays = (await until(() => ev(p, () => document.documentElement.dataset.place === "net-inspector opened"), 10000)) && (await mode(p)) === "split";
      const noSplit = !(await names("split view")).includes("split");
      await press(p, "Escape");
      await run(p, "schematic", "schematic editor");
      const alone = await until(async () => (await mode(p)) === "sch", 5000);
      const lately = (await find(p, ""))[0];
      await press(p, "Escape");
      await run(p, "board", "board editor");
      const boardAlone = await until(async () => (await mode(p)) === "board", 5000);
      // Whoever can only view, and an earlier version
      const why = async (q, id) => (await find(p, q)).find((o) => o.id === id)?.why;
      const set = (how) => ev(p, (h) => {
        for (const s of [window.sharedcopper.collab.session, window.sharedcopper.project.session]) {
          s.readOnly = h === "view";
          s.viewing = h === "earlier" ? () => "An earlier version is shown" : null;
        }
      }, how);
      await set("view");
      const view = { cleanup: await why("cleanup tracks", "cleanup"), stats: await why("board statistics", "board-stats") };
      await press(p, "Escape");
      await set("earlier");
      const earlier = { cleanup: await why("cleanup tracks", "cleanup"), stats: await why("board statistics", "board-stats") };
      await press(p, "Escape");
      await set("");
      await find(p, "setup net classes");
      await shot(p, "places");
      await press(p, "Escape");
      // A page of its own
      const gerbers = (await find(p, "gerber viewer"))[0];
      await p.page.click(`${BOX} [role=option][data-id="gerbers"]`);
      await p.page.waitForURL((u) => u.pathname === "/gerbers", { timeout: 20000 });
      await p.page.goBack();
      await loaded(p);
      await ev(p, () => window.sharedcopper.project.setMode("board"));
      step(
        "O2 places keep Split, aren't there twice, and say why not",
        { twice: !twice.length, split, stays, noSplit, alone, boardAlone, lately: lately.id === "schematic" || lately.id === "net-inspector", view: view.cleanup === "View only" && view.stats === "", earlier: earlier.cleanup === "Go back to live first" && earlier.stats === "", gerbers: gerbers?.id === "gerbers" },
        { twice, lately, view, earlier, gerbers },
      );
    }

    if (runs("A1")) {
      const use = (m) => () => ev(p, (v) => window.sharedcopper.project.setMode(v), m);
      const some = (kiids) => async () => {
        await use("board")();
        // (The command before may have deleted them)
        const there = () => ev(p, async (k) => (await Promise.all(k.map((id) => window.sharedcopper.collab.info(id)))).every(Boolean), kiids);
        for (let i = 0; i < 5 && !(await there()); i++) await ev(p, () => window.sharedcopper.collab.session.undo());
        await ev(p, (k) => window.sharedcopper.collab.select(k), kiids);
        await sleep(40);
      };
      const everywhere = await runAll(p, "Everywhere", { before: use("board") });
      const plain = await runAll(p, "Board editor", { before: use("board") });
      const two = [await footprint(p, 0), await footprint(p, 1)];
      const selected = await runAll(p, "Board editor", { before: some(two), skip: [] });
      const sch = await runAll(p, "Schematic editor", { before: use("sch") });
      const schSelected = await runAll(p, "Schematic editor", {
        before: async () => {
          await use("sch")();
          for (let i = 0; i < 5; i++) {
            await ev(p, () => window.sharedcopper.project.tools.command("selectAll"));
            await sleep(60);
            if (await ev(p, () => window.sharedcopper.project.tools.selection.length)) break;
            // (The command before deleted it all)
            await ev(p, () => window.sharedcopper.project.undo());
          }
        },
      });
      const in3d = await runAll(p, "3D view", { before: use("3d") });
      const sets = { everywhere, plain, selected, sch, schSelected, in3d };
      step(
        "A1 every command of the board, the schematic, and the 3D view is taken",
        { ...Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, !v.bad.length && v.done > 2])), many: plain.done > 80 && selected.done > plain.done + 15 && sch.done > 40 && schSelected.done > sch.done + 15 && in3d.done > 25 },
        Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, { ...v, off: undefined }])),
      );
      console.error(JSON.stringify(Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, { listed: v.listed, done: v.done, off: v.off }]))));
      await calm(p);
      await use("board")();
    }

    if (runs("T1")) {
      const contrast = () =>
        ev(p, () => {
          const c = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
          const rgba = (v) => (c.clearRect(0, 0, 1, 1), (c.fillStyle = v), c.fillRect(0, 0, 1, 1), [...c.getImageData(0, 0, 1, 1).data]);
          const over = (t, u) => t.map((v, i) => (i === 3 ? 255 : (v * t[3] + u[i] * (255 - t[3])) / 255));
          const light = (q) => q.slice(0, 3).map((v) => ((v /= 255), v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
          const panel = rgba(getComputedStyle(document.getElementById("command-search")).backgroundColor);
          return Math.min(
            ...[...document.querySelectorAll("#command-search :is(.cs-name, .cs-where, .cs-why, .cs-heading, kbd)")].map((el) => {
              const s = getComputedStyle(el);
              const bg = over(rgba(getComputedStyle(el.closest(".cs-option") ?? el).backgroundColor), panel);
              const [a, b] = [light(over(rgba(s.color), bg)), light(bg)].sort((x, y) => y - x);
              return Math.round(((a + 0.05) / (b + 0.05)) * 100) / 100;
            }),
          );
        });
      const lows = {};
      for (const scheme of ["light", "dark"]) {
        await p.page.emulateMedia({ colorScheme: scheme });
        await find(p, "");
        const empty = await contrast();
        await shot(p, `${scheme}-empty`);
        await find(p, "zone");
        lows[scheme] = Math.min(empty, await contrast());
        await shot(p, `${scheme}-query`);
        await press(p, "Escape");
      }
      await p.page.emulateMedia({ colorScheme: null });
      step("T1 readable in the light and the dark theme", { light: lows.light >= 4.5, dark: lows.dark >= 4.5 }, lows);
    }

    if (runs("V1")) {
      const set = (how) =>
        ev(p, (h) => {
          for (const s of [window.sharedcopper.collab.session, window.sharedcopper.project.session]) {
            s.readOnly = h === "view";
            s.viewing = h === "earlier" ? () => "An earlier version is shown" : null;
            s.onViewOnly?.();
          }
        }, how);
      const why = async (id, q) => (await find(p, q)).find((o) => o.id === id)?.why;
      await set("view");
      const watching = { route: await why("board.route", "route tracks"), find: await why("board.find", "find footprints"), ratsnest: await why("board.ratsnest", "ratsnest"), wire: await why("sch.wire", "draw wire"), sheet: await why("sch.nextSheet", "next sheet"), undo: await why("edit.undo", "undo"), schFind: await why("sch.find", "find and replace") };
      await shot(p, "view-only");
      await press(p, "Escape");
      const boards = await runAll(p, "Board editor", { before: () => ev(p, () => window.sharedcopper.project.setMode("board")) });
      const sheets = await runAll(p, "Schematic editor", { before: () => ev(p, () => window.sharedcopper.project.setMode("sch")) });
      await set("earlier");
      const earlier = { route: await why("board.route", "route tracks"), find: await why("board.find", "find footprints"), sheet: await why("sch.nextSheet", "next sheet"), fit: await why("view.fit", "zoom to fit") };
      await press(p, "Escape");
      await set("");
      const only = "View only";
      const first = "Go back to live first";
      step(
        "V1 whoever can only view has what changes nothing",
        {
          watching: watching.route === only && watching.wire === only && watching.undo === only && [watching.find, watching.ratsnest, watching.sheet, watching.schFind].every((w) => w === ""),
          earlier: earlier.route === first && earlier.find === first && earlier.sheet === "" && earlier.fit === "",
          boards: !boards.bad.length && boards.done > 30,
          sheets: !sheets.bad.length && sheets.done > 8,
        },
        { watching, earlier, boards: { ...boards, off: undefined }, sheets: { ...sheets, off: undefined } },
      );
    }
    await p.ctx.close();
  }

  if (runs("L1")) {
    const all = {};
    for (const [kind, lib, editor] of [["footprints", "Resistor_SMD", "Footprint editor"], ["symbols", "Device", "Symbol editor"]]) {
      const f = watch("Alice", await (await context("Alice")).newPage());
      await f.page.goto(`${base}${site.projectUrl}/-/${kind}?kicad=${lib}&name=Alice&renderer=${renderer}`);
      await ready(f);
      await f.page.locator("#parts [role=option]").first().click();
      await f.page.waitForFunction(() => window.sharedcopperLibrary.editor.current, null, { timeout: 30000 });
      const viewed = await runAll(f, editor);
      await shot(f, `${kind}-view-only`);
      // (Nobody can edit KiCad's own libraries: as if this one were the project's, for what the box lists)
      await ev(f, () => Object.defineProperty(window.sharedcopperLibrary.editor, "editable", { get: () => true }));
      const listed = await find(f, "");
      await shot(f, kind);
      await press(f, "Escape");
      all[kind] = { viewed, draw: listed.some((o) => /\.(line|pin)$/.test(o.id) && !o.off), undo: listed.find((o) => o.id === "edit.undo")?.why };
      await f.ctx.close();
    }
    step(
      "L1 the footprint editor's and the symbol editor's",
      Object.fromEntries(Object.entries(all).flatMap(([k, v]) => [[`${k} taken`, !v.viewed.bad.length && v.viewed.done >= 3], [`${k} tools`, v.draw], [`${k} undo`, v.undo === "Nothing to undo"]])),
      all,
    );
  }

  if (runs("D1")) {
    const s = watch("Alice", await (await context("Alice")).newPage());
    await s.page.goto(`${base}${site.projectUrl}/-/drawing-sheets/${SHEET}?name=Alice&renderer=${renderer}`);
    await s.page.waitForFunction(() => !document.getElementById("canvas-tools").hidden && document.querySelector('[data-cmd="ds.pageShown"]'), null, { timeout: 120000 });
    const plain = await runAll(s, "Drawing sheet editor");
    const selected = await runAll(s, "Drawing sheet editor", { before: () => ev(s, () => window.sharedcopperSheet.tools.selectAll()), skip: ["ds.delete", "ds.cut"] });
    await shot(s, "drawing-sheet");
    step("D1 the drawing sheet editor's", { plain: !plain.bad.length && plain.done >= 7, selected: !selected.bad.length && selected.done > plain.done }, { plain, selected });
    await s.ctx.close();
  }

  if (runs("G1")) {
    const g = watch("Alice", await (await context("Alice")).newPage());
    await g.page.goto(`${base}/gerbers?renderer=${renderer}`);
    await g.page.waitForFunction(() => window.sharedcopperGerbers, null, { timeout: 120000 });
    const nothing = await find(g, "");
    await press(g, "Escape");
    await g.page.locator('input[type="file"]').first().setInputFiles([
      { name: "a-F_Cu.gbr", mimeType: "text/plain", buffer: Buffer.from(gerber(1000000)) },
      { name: "a-B_Cu.gbr", mimeType: "text/plain", buffer: Buffer.from(gerber(8000000)) },
    ]);
    await g.page.waitForFunction(() => window.sharedcopperGerbers.doc.layers.length === 2 && document.querySelector('[data-cmd="gbr.inactiveLayers"]')?.checkVisibility(), null, { timeout: 60000 });
    await sleep(500);
    const all = await runAll(g, "Gerber viewer");
    await find(g, "flip");
    await shot(g, "gerbers");
    step(
      "G1 the Gerber viewer's",
      { nothing: nothing.filter((o) => !o.off).map((o) => o.id).sort().join() === "app.shortcuts,gbr.open" && nothing.find((o) => o.id === "gbr.find")?.why === "Open files first", files: !all.bad.length && all.done >= 18 },
      { all, nothing: nothing.filter((o) => !o.off).map((o) => o.id) },
    );
    await g.ctx.close();
  }

  if (runs("P1")) {
    const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
    const checks = {};
    const info = {};
    const fits = async (p, name) => {
      const fingers = await ev(p, () => document.documentElement.classList.contains("fingers"));
      const b = await ev(p, () => {
        const r = document.getElementById("command-search-btn").getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { left: r.left, right: r.right, width: r.width, height: r.height, hit: !!hit?.closest("#command-search-btn") };
      });
      info[`${name} button`] = b;
      await shot(p, `phone-${name}`);
      checks[`${name} button in view`] = b.left >= 0 && b.right <= 390 && b.hit;
      if (!checks[`${name} button in view`]) return;
      await p.page.tap("#command-search-btn");
      await p.page.waitForSelector(`${BOX}[open]`, { timeout: 5000 });
      await shot(p, `phone-${name}-box`);
      await p.page.fill(`${BOX} input`, "grid");
      await sleep(200);
      const r = await p.page.locator(BOX).boundingBox();
      const small = await ev(p, () => [...document.querySelectorAll("#command-search .cs-option")].filter((o) => o.getBoundingClientRect().height < 44).length);
      const wide = await ev(p, () => document.querySelector("#command-search .cs-list").scrollWidth > document.querySelector("#command-search .cs-list").clientWidth || document.documentElement.scrollWidth > 390);
      info[`${name} box`] = { ...r, small, wide };
      checks[`${name} box fits`] = r.x >= 0 && r.x + r.width <= 390 && r.y + r.height <= 844 * 0.6 && !small && !wide;
      checks[`${name} without keys`] = fingers && (await ev(p, () => ![...document.querySelectorAll("#command-search .cs-key")].some((k) => k.checkVisibility())));
      await shot(p, `phone-${name}-query`);
    };
    const p = await board("Pat", phone);
    await fits(p, "board");
    if (await isOpen(p)) {
      await p.page.fill(`${BOX} input`, "measure");
      await p.page.tap(`${BOX} [role=option][data-id="board.measure"]`);
      checks["a tap does it"] = (await until(() => ev(p, () => !document.getElementById("command-search").open), 3000)) && !/not available/.test(await status(p));
      await calm(p);
    }
    await ev(p, () => window.sharedcopper.project.setMode("sch"));
    await sleep(400);
    await fits(p, "sch");
    await p.ctx.close();
    const g = watch("Pat", await (await context("Pat", phone)).newPage());
    await g.page.goto(`${base}/gerbers?renderer=${renderer}`);
    await g.page.waitForFunction(() => window.sharedcopperGerbers, null, { timeout: 120000 });
    await fits(g, "gerbers");
    await g.ctx.close();
    const f = watch("Pat", await (await context("Pat", phone)).newPage());
    await f.page.goto(`${base}${site.projectUrl}/-/footprints?kicad=Resistor_SMD&name=Pat&renderer=${renderer}`);
    await ready(f);
    await fits(f, "library");
    await f.ctx.close();
    const s = watch("Pat", await (await context("Pat", phone)).newPage());
    await s.page.goto(`${base}${site.projectUrl}/-/drawing-sheets/${SHEET}?name=Pat&renderer=${renderer}`);
    await s.page.waitForFunction(() => !document.getElementById("canvas-tools").hidden, null, { timeout: 120000 });
    await fits(s, "sheet");
    await s.ctx.close();
    step("P1 on a phone", checks, info);
  }
  if (pageErrors.length) step("no page errors", { none: false }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
