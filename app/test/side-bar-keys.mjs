// SPDX-License-Identifier: AGPL-3.0-or-later
// The keys of the side bars' controls (app/src/keys/controls.ts), with the document server (data dir) and headless
// Chromium pages, on KiCad's complex_hierarchy demo.
//   B1  the board's: each key flips or cycles its control, which lights up, and enough presses come back to the start
//   B2  a control that can't be seen: what changed is said over the canvas, and its panel stays closed
//   B3  no key while something is typed or a dialog is open; a tool's own keys come first; a held key doesn't flicker
//   B4  every key is on its control, in one look, readable in the light and the dark theme, and gone for fingers
//   B5  with reduced motion the highlight holds, and goes
//   B6  keys that the editor's own tools take show what they changed too: track width, layer, and route type
//   K1  a key changed in the ? overlay works, is on the control and in the hints, and follows the account
//   K2  a clash is named, and the key can move; reset gives it back
//   K3  what the browser keeps is refused, Esc keeps the key, and a command can have none
//   K4  the search, and everything back to the defaults
//   T1  the 3D view's
//   L1  the footprint editor's and the symbol editor's
//   D1  the drawing sheet editor's
//   G1  the Gerber viewer's
//
//   node side-bar-keys.mjs <library-editor.mjs's arguments>
import { join } from "node:path";
import { base, context, crashed, createProject, ev, finish, out, pageErrors, ready, renderer, runs, site, sleep, step, until, watch } from "./library-harness.mjs";

const SHEET = "company.kicad_wks";
const WKS = `(kicad_wks (version 20231118) (generator "pl_editor") (generator_version "9.0")
  (setup (textsize 1.5 1.5) (linewidth 0.15) (textlinewidth 0.15) (left_margin 10) (right_margin 10) (top_margin 10) (bottom_margin 10))
  (tbtext "\${TITLE}" (name "title") (pos 150 90) (font (size 8 8))))
`;
/** Two copper layers for the Gerber viewer. */
const gerber = (y) => `%FSLAX46Y46*%\n%MOMM*%\n%ADD10C,1.0*%\n%ADD11C,0.3*%\nD10*\nX1000000Y${y}D03*\nX9000000Y${y}D03*\nD11*\nX1000000Y${y}D02*\nX9000000Y${y}D01*\nG36*\nX2000000Y2000000D02*\nX4000000Y2000000D01*\nX4000000Y4000000D01*\nX2000000Y2000000D01*\nG37*\nM02*\n`;

const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
const settle = (p) => p.page.waitForTimeout(120);

/** Watch what lights up and what is said, from now on. */
const spy = (p) =>
  ev(p, () => {
    window.lit = [];
    new MutationObserver((all) => {
      for (const m of all) if (m.target.classList?.contains("key-flash") && !(m.oldValue ?? "").includes("key-flash")) window.lit.push(m.target.dataset.value ?? m.target.textContent.trim().slice(0, 40));
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class"], attributeOldValue: true });
  });

/** The side bars' controls that a key works (not those that open a dialog), as the page has them: the command, its key, what it shows now, and how many there are to choose from. */
const controls = (p, of = "") =>
  ev(
    p,
    (prefix) =>
      [...document.querySelectorAll(`[data-keyed="press"][data-cmd^="${prefix}"]`)]
        .filter((el) => el.hasAttribute("aria-keyshortcuts") && !el.closest("[hidden], [inert]") && !el.disabled && el.ariaHasPopup !== "dialog")
        .map((el) => ({
          id: el.dataset.cmd,
          back: el.getAttribute("aria-keyshortcuts").split(" ").length > 1,
          key: el.getAttribute("aria-keyshortcuts").split(" ")[0],
          other: el.getAttribute("aria-keyshortcuts").split(" ")[1],
          count: el.matches("[role=radiogroup]") ? el.querySelectorAll("[role=radio]:not(:disabled)").length : el instanceof HTMLSelectElement ? el.length : el.matches("[aria-pressed], [aria-checked]") || el.matches("[role=group]") ? 2 : 0,
        })),
    of,
  );
/** What the control of @a id shows. */
const stateOf = (p, id) =>
  ev(p, (cmd) => {
    const el = document.querySelector(`[data-keyed="press"][data-cmd="${cmd}"]`);
    if (el instanceof HTMLSelectElement) return el.value;
    if (el.matches("[role=radiogroup]")) return el.querySelector('[aria-checked="true"]')?.textContent ?? "";
    if (el.matches("[role=group]")) return [...el.querySelectorAll("[aria-pressed], [role=slider]")].map((b) => b.getAttribute("aria-pressed") ?? b.getAttribute("aria-valuenow")).join();
    return el.getAttribute("aria-checked") ?? el.getAttribute("aria-pressed") ?? el.querySelector("[role=slider]")?.getAttribute("aria-valuenow") ?? el.textContent;
  }, id);
const changes = (p, id, was) => until(async () => (await stateOf(p, id)) !== was, 5000);
const press = (p, key) => p.page.keyboard.press(key.replace("Plus", "+"));

/** Every key of @a p's side bars: the control changes, lights up, and is back after a round. */
async function pressAll(p, prefix, skip = []) {
  const list = (await controls(p, prefix)).filter((c) => !skip.includes(c.id));
  const bad = [];
  for (const c of list) {
    const first = await stateOf(p, c.id);
    await ev(p, () => (window.lit.length = 0));
    await press(p, c.key);
    if (!(await changes(p, c.id, first))) {
      bad.push(`${c.id} (${c.key}) stayed ${first}`);
      continue;
    }
    if (!(await ev(p, () => window.lit.length))) bad.push(`${c.id} (${c.key}) didn't light up`);
    if (c.back) await press(p, c.other);
    else
      for (let i = 1; i < c.count; i++) {
        const was = await stateOf(p, c.id);
        await press(p, c.key);
        await changes(p, c.id, was);
      }
    if (!(await until(async () => (await stateOf(p, c.id)) === first, 5000))) bad.push(`${c.id} (${c.key}) ended at ${await stateOf(p, c.id)}, not ${first}`);
  }
  return { count: list.length, bad, keys: list.map((c) => c.key) };
}

/** Every key shown: where it is, its look, and its contrast with what is behind it. */
const caps = async (p) => {
  // (Not while something is lit up)
  await until(() => ev(p, () => !document.querySelector(".key-flash")), 3000);
  await sleep(300);
  return ev(p, () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
    const rgba = (c) => (canvas.clearRect(0, 0, 1, 1), (canvas.fillStyle = c), canvas.fillRect(0, 0, 1, 1), [...canvas.getImageData(0, 0, 1, 1).data]);
    const over = (top, under) => top.map((v, i) => (i === 3 ? 255 : (v * top[3] + under[i] * (255 - top[3])) / 255));
    const behind = (el) => {
      const all = [];
      for (let e = el; e; e = e.parentElement) all.push(rgba(getComputedStyle(e).backgroundColor));
      return all.reverse().reduce((under, top) => over(top, under), [255, 255, 255, 255]);
    };
    const light = (c) => {
      const [r, g, b] = c.map((v) => ((v /= 255), v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    return [...document.querySelectorAll("[data-keycap]")]
      .filter((el) => el.checkVisibility() && !el.closest("[hidden]"))
      .map((el) => {
        const s = getComputedStyle(el, "::after");
        const bg = behind(el);
        const [a, b] = [light(over(rgba(s.color), bg)), light(bg)].sort((x, y) => y - x);
        return { key: el.dataset.keycap, text: el.textContent.trim().slice(0, 30), shown: s.display !== "none" && s.content !== "none", look: `${s.fontSize} ${s.fontFamily.split(",")[0]} ${s.textTransform}`, contrast: Math.round(((a + 0.05) / (b + 0.05)) * 10) / 10, disabled: !!el.closest(":disabled") };
      });
  });
};
const looks = (list) => ({
  shown: list.length > 0 && list.every((c) => c.shown),
  oneLook: new Set(list.map((c) => c.look)).size === 1,
  readable: list.every((c) => c.disabled || c.contrast >= 4.5),
  faintest: list.filter((c) => !c.disabled).sort((a, b) => a.contrast - b.contrast).slice(0, 4),
});

async function board(name, o = {}) {
  const p = watch(name, await (await context(name, o)).newPage());
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=board`);
  await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.project?.session && document.querySelector("#display-options [data-cmd]"), null, { timeout: 180000 });
  await ev(p, () => window.sharedcopper.project.setMode("board"));
  await sleep(500);
  await spy(p);
  return p;
}
const openPanels = (p) =>
  ev(p, () => {
    for (const b of document.querySelectorAll('.panel-toggle[aria-expanded="false"]')) b.click();
  });
/** The label over the canvas, or "". */
const said = (p) => ev(p, () => document.querySelector(".key-change")?.textContent ?? "");
const announced = (p) => ev(p, () => [...document.querySelectorAll('body > [role="status"]')].map((e) => e.textContent).join(""));

try {
  await createProject(SHEET, { [SHEET]: WKS }, "sharedcopper.sheetdoc.v1");

  if (["B1", "B2", "B3", "B4", "B6", "T1"].some(runs)) {
    const p = await board("Alice");
    await openPanels(p);
    if (runs("B1")) {
      // (With no grid set for any kind of item, Item grids asks for one)
      await p.page.click("#item-grids-edit");
      await p.page.locator('#item-grids select[data-kind="vias"]').selectOption({ label: "0.5 mm" });
      await p.page.click('#item-grids button[type="submit"]');
      await p.page.waitForSelector("#item-grids", { state: "hidden", timeout: 5000 });
      const all = await pressAll(p, "board.");
      // The highlight's text for screen readers
      await press(p, "h");
      const says = await announced(p);
      await press(p, "h");
      await press(p, "h");
      step("B1 the board's keys: each control changes, lights up, and comes round", { all: !all.bad.length, many: all.count >= 18, says: says === "Inactive layers: Dim" }, { ...all, says });
    }
    if (runs("B2")) {
      const toggle = p.page.locator("#display-panel .panel-toggle");
      await toggle.click();
      await ev(p, () => document.activeElement?.blur());
      const was = await stateOf(p, "board.ratsnest");
      await press(p, "y");
      const over = await until(() => said(p), 3000);
      await shot(p, "said-over-canvas");
      const closed = (await toggle.getAttribute("aria-expanded")) === "false";
      const now = await stateOf(p, "board.ratsnest");
      const gone = await until(async () => !(await said(p)), 4000);
      await press(p, "k");
      const chip = await until(() => said(p), 3000);
      await press(p, "k");
      await toggle.click();
      await p.page.locator('[data-cmd="board.ratsnest"] [role="radio"]').first().click();
      step("B2 a control out of view: what changed is said over the canvas", { over: over === `Ratsnest: ${now}` && now !== was, closed, gone, chip: chip === "Draw as outlines: Tracks on" }, { over, was, now, chip });
    }
    if (runs("B3")) {
      const was = await stateOf(p, "board.inactiveLayers");
      await press(p, "Control+f");
      await p.page.waitForFunction(() => document.activeElement instanceof HTMLInputElement, null, { timeout: 10000 });
      await p.page.keyboard.type("hy");
      const typed = await stateOf(p, "board.inactiveLayers");
      await press(p, "Escape");
      await ev(p, () => document.activeElement?.blur());
      await p.page.click("#help-btn");
      await p.page.waitForSelector("dialog[open]");
      await press(p, "h");
      await settle(p);
      const inDialog = await stateOf(p, "board.inactiveLayers");
      await press(p, "Escape");
      // (While routing, Q is Custom sizes; idle it does nothing)
      await p.page.keyboard.down("y");
      const once = await until(async () => (await stateOf(p, "board.ratsnest")) !== "All layers", 3000);
      for (let i = 0; i < 4; i++) await p.page.keyboard.down("y");
      const held = await stateOf(p, "board.ratsnest");
      await p.page.keyboard.up("y");
      await press(p, "y");
      // Length tuning has 1 for itself
      const pads = await stateOf(p, "board.snap.pads");
      step("B3 typing, dialogs, and a held key leave the controls alone", { typed: typed === was, inDialog: inDialog === was, held: once && held === "Visible layers", pads: pads === "false" }, { was, typed, inDialog, held, pads });
    }
    if (runs("B4")) {
      await p.page.emulateMedia({ colorScheme: "dark" });
      await settle(p);
      const dark = looks(await caps(p));
      await shot(p, "board-dark");
      await p.page.emulateMedia({ colorScheme: "light" });
      await settle(p);
      const light = looks(await caps(p));
      await shot(p, "board-light");
      await p.page.hover("#display-options .segmented");
      await shot(p, "board-hover");
      const native = await ev(p, () => [...document.querySelectorAll("[title]")].map((e) => e.outerHTML.slice(0, 80)));
      const touch = await board("Tess", { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
      const onTouch = (await caps(touch)).filter((c) => c.shown);
      await touch.page.context().close();
      const ok = (l) => l.shown && l.oneLook && l.readable;
      step("B4 one look, readable in light and dark, and none for fingers", { dark: ok(dark), light: ok(light), fingers: !onTouch.length, native: !native.length }, { dark, light, onTouch, native });
    }
    if (runs("B6")) {
      const seen = async (key) => {
        await ev(p, () => (window.lit.length = 0));
        await press(p, key);
        return until(() => ev(p, () => window.lit.length > 0), 5000);
      };
      const layer = await seen("-");
      const back = await seen("+");
      const pair = await seen("6");
      const lit = await ev(p, () => window.lit.join());
      const track = await seen("x");
      await press(p, "Escape");
      await press(p, "Escape");
      const width = await seen("w");
      const narrower = await seen("Shift+W");
      step("B6 the tools' own keys light up what they changed", { layer, back, pair: pair && lit.includes("Diff pair"), track, width, narrower }, { lit });
    }
    if (runs("T1")) {
      await press(p, "Alt+3");
      await p.page.waitForFunction(() => window.sharedcopper.get3d?.()?.board3d, null, { timeout: 120000 });
      await openPanels(p);
      const all = await pressAll(p, "3d.");
      const look = looks(await caps(p));
      await shot(p, "view3d");
      step("T1 the 3D view's keys", { all: !all.bad.length, many: all.count >= 14, look: look.shown && look.oneLook && look.readable }, { ...all, look });
    }
    await p.ctx.close();
  }

  if (["K1", "K2", "K3", "K4"].some(runs)) {
    const p = await board("Kim");
    await openPanels(p);
    const row = (id) => p.page.locator(`#shortcuts-dialog .key-row[data-id="${id}"]`);
    const openKeys = async () => {
      await ev(p, () => document.activeElement?.blur());
      await p.page.click("#help-btn");
      await p.page.waitForSelector("#shortcuts-dialog[open]");
    };
    const keysOf = (id) => row(id).locator(".chord").allTextContents();
    const says = () => p.page.locator("#shortcuts-dialog .key-asks p").textContent();
    const told = () => p.page.locator("#shortcuts-dialog .shortcuts-said").textContent();
    const change = async (id, key) => {
      await row(id).locator(".key-btn").first().click();
      await press(p, key);
    };
    /** The key shown at a control: on itself, or on its heading. */
    const cap = (id) =>
      ev(p, (cmd) => {
        const el = document.querySelector(`[data-keyed][data-cmd="${cmd}"]`);
        const at = el.dataset.keycap ? el : document.getElementById(el.getAttribute("aria-labelledby")?.split(" ")[0] ?? "");
        return [at?.dataset.keycap ?? "", el.getAttribute("aria-keyshortcuts") ?? ""];
      }, id);
    const hint = () => p.page.locator("#tool-hints").textContent();
    const works = async (key, id = "board.leftDrag") => {
      const was = await stateOf(p, id);
      await press(p, key);
      return !!(await until(async () => (await stateOf(p, id)) !== was, 1500));
    };

    if (runs("K1")) {
      await openKeys();
      const before = await keysOf("board.leftDrag");
      const button = row("board.leftDrag").locator(".key-btn");
      await button.click();
      const waiting = await button.textContent();
      await shot(p, "press-a-key");
      await press(p, "Alt+g");
      const after = await keysOf("board.leftDrag");
      const focused = await ev(p, () => document.activeElement?.closest(".key-row")?.dataset.id);
      const said = await told();
      await change("board.rotateCcw", "Alt+r");
      await press(p, "Escape");
      const closed = await ev(p, () => !document.querySelector("#shortcuts-dialog").open);
      const now = { cap: await cap("board.leftDrag"), hint: await hint(), own: await works("Alt+g"), old: await works("j") };
      // (Another browser of the same account has it, once the server does)
      await sleep(1500);
      const other = await board("Kim");
      const there = await until(() => ev(other, () => document.querySelector('[data-keyed][data-cmd="board.leftDrag"]').getAttribute("aria-keyshortcuts") === "Alt+G"), 10000);
      await other.ctx.close();
      await p.page.reload();
      await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && document.querySelector("#display-options [data-cmd]"), null, { timeout: 180000 });
      await openPanels(p);
      const kept = { own: await works("Alt+g"), old: await works("j"), hint: await hint() };
      step("K1 a changed key works, shows, and stays", {
        before: before.join() === "J", waiting: waiting === "Press a key", after: after.join() === "Alt+G", focused: focused === "board.leftDrag", said: /^Alt\+G: /.test(said), closed,
        shown: now.cap[0] === "Alt+G" && now.cap[1] === "Alt+G", hint: /^Alt\+R rotate · F flip/.test(now.hint), works: now.own && !now.old, there: !!there,
        kept: kept.own && !kept.old && /^Alt\+R rotate/.test(kept.hint),
      }, { before, waiting, after, focused, said, now, kept });
    }
    if (runs("K2")) {
      await openKeys();
      await change("board.leftDrag", "h");
      const asks = await says();
      await shot(p, "clash");
      await p.page.click('#shortcuts-dialog .key-asks button:text-is("Move It Here")');
      const moved = [await keysOf("board.leftDrag"), await keysOf("board.inactiveLayers"), await told()];
      await shot(p, "moved");
      // The other one asks for its key back
      await row("board.inactiveLayers").locator(".key-reset").click();
      const back = [await keysOf("board.leftDrag"), await keysOf("board.inactiveLayers")];
      await row("board.leftDrag").locator(".key-reset").click();
      const reset = [await keysOf("board.leftDrag"), await row("board.leftDrag").locator(".key-reset").count()];
      // (Shift+F is another command's, but only with the Select tool)
      await change("board.posture", "Shift+F");
      const free = await keysOf("board.posture");
      await row("board.posture").locator(".key-reset").click();
      await press(p, "Escape");
      step("K2 a key that was another's", {
        asks: /^H is already the key for “Show, dim, or hide inactive layers”/.test(asks), moved: moved[0].join() === "H" && !moved[1].length && /has no key now/.test(moved[2]),
        back: !back[0].length && back[1].join() === "H", reset: reset[0].join() === "J" && !reset[1], free: free.join() === "Shift+F",
      }, { asks, moved, back, reset, free });
    }
    if (runs("K3")) {
      await openKeys();
      await change("board.leftDrag", "ArrowUp");
      const arrow = await says();
      await press(p, "Control+v");
      const paste = await says();
      await ev(p, () => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "t", code: "KeyT", ctrlKey: true, bubbles: true, cancelable: true })));
      const browser = await says();
      await press(p, "Escape");
      const kept = [await keysOf("board.leftDrag"), await ev(p, () => document.querySelector("#shortcuts-dialog").open)];
      await row("board.leftDrag").locator(".key-btn").click();
      // The buttons under it work with the keyboard
      await press(p, "Tab");
      const on = await ev(p, () => document.activeElement.textContent);
      await press(p, "Enter");
      const none = await row("board.leftDrag").locator(".key-btn").textContent();
      await press(p, "Escape");
      const keyless = { cap: await cap("board.leftDrag"), works: await works("j") };
      await openKeys();
      await change("board.filter.vias", "Alt+v");
      await press(p, "Escape");
      const filter = (await works("Alt+v", "board.filter.vias")) && (await works("Alt+v", "board.filter.vias"));
      step("K3 refused keys, Esc, no key, and a key for what had none", {
        arrow: /arrow keys/.test(arrow), paste: /reserved for pasting/.test(paste), browser: /^Ctrl\+T is reserved by the browser/.test(browser),
        kept: kept[0].join() === "J" && kept[1], on: on === "Remove Key", none: none === "Set key", keyless: !keyless.cap.join("") && !keyless.works, filter,
      }, { arrow, paste, browser, kept, on, none, keyless });
    }
    if (runs("K4")) {
      await openKeys();
      const search = p.page.locator("#shortcuts-search");
      await search.fill("rotate counter");
      const found = await ev(p, () => [...document.querySelectorAll("#shortcuts-dialog .key-row")].map((r) => r.dataset.id));
      await search.fill("no such thing");
      const nothing = await p.page.locator("#shortcuts-dialog .shortcuts-body").textContent();
      await search.fill("");
      await change("board.rotateCcw", "Alt+q");
      const buttons = p.page.locator("#shortcuts-dialog .shortcuts-reset button");
      await buttons.first().click();
      const asked = await p.page.locator("#shortcuts-dialog .shortcuts-reset").textContent();
      await shot(p, "reset-all");
      await buttons.first().click();
      const left = [await p.page.locator("#shortcuts-dialog .key-reset").count(), await buttons.count(), await keysOf("board.rotateCcw")];
      for (const colorScheme of ["dark", "light"]) {
        await p.page.emulateMedia({ colorScheme });
        await settle(p);
        await shot(p, `overlay-${colorScheme}`);
      }
      await press(p, "Escape");
      const after = await hint();
      step("K4 the search, and everything back", {
        found: found.includes("board.rotateCcw") && !found.includes("board.rotateCw"), nothing: /Nothing here matches “no such thing”/.test(nothing),
        asked: /all editors\?/.test(asked), left: left[0] === 0 && left[1] === 0 && left[2].join() === "R", hint: /^R rotate/.test(after),
      }, { found, nothing: nothing.slice(0, 80), asked, left, after });
    }
    await p.ctx.close();
  }

  if (runs("B5")) {
    const p = await board("Ray", { reducedMotion: "reduce" });
    await openPanels(p);
    await press(p, "h");
    const style = await ev(p, () => {
      const s = getComputedStyle(document.querySelector(".key-flash"));
      return { timing: s.animationTimingFunction, name: s.animationName };
    });
    const gone = await until(() => ev(p, () => !document.querySelector(".key-flash")), 4000);
    step("B5 reduced motion: it holds, then it's gone", { holds: style.name === "key-flash" && /^steps\(1/.test(style.timing), gone }, { style });
    await p.ctx.close();
  }

  if (runs("L1")) {
    const f = watch("Alice", await (await context("Alice")).newPage());
    await f.page.goto(`${base}${site.projectUrl}/-/footprints?kicad=Resistor_SMD&name=Alice&renderer=${renderer}`);
    await ready(f);
    await f.page.locator("#parts [role=option]").first().click();
    await f.page.waitForFunction(() => window.sharedcopperLibrary.editor.current && !document.getElementById("layers").hidden, null, { timeout: 30000 });
    await spy(f);
    const all = await pressAll(f, "fp.");
    await ev(f, () => (window.lit.length = 0));
    const grid = await f.page.locator('[data-cmd="fp.gridNext"]').textContent();
    await press(f, "n");
    const next = await until(async () => (await f.page.locator('[data-cmd="fp.gridNext"]').textContent()) !== grid, 5000);
    const lit = await until(() => ev(f, () => window.lit.length > 0), 3000);
    const look = looks(await caps(f));
    await shot(f, "footprints");
    step("L1 the footprint editor's keys", { all: !all.bad.length && all.count >= 1, next, lit, look: look.shown && look.oneLook && look.readable }, { ...all, look });
    await f.ctx.close();
  }

  if (runs("D1")) {
    const s = watch("Alice", await (await context("Alice")).newPage());
    await s.page.goto(`${base}${site.projectUrl}/-/drawing-sheets/${SHEET}?name=Alice&renderer=${renderer}`);
    await s.page.waitForFunction(() => !document.getElementById("canvas-tools").hidden && document.querySelector('[data-cmd="ds.pageShown"]'), null, { timeout: 120000 });
    await spy(s);
    const all = await pressAll(s, "ds.");
    const look = looks(await caps(s));
    await shot(s, "drawing-sheet");
    step("D1 the drawing sheet editor's keys", { all: !all.bad.length, many: all.count === 2, look: look.shown && look.oneLook && look.readable }, { ...all, look });
    await s.ctx.close();
  }

  if (runs("G1")) {
    const g = watch("Alice", await (await context("Alice")).newPage());
    await g.page.goto(`${base}/gerbers?renderer=${renderer}`);
    await g.page.waitForFunction(() => window.sharedcopperGerbers, null, { timeout: 120000 });
    await g.page.locator('input[type="file"]').first().setInputFiles([
      { name: "a-F_Cu.gbr", mimeType: "text/plain", buffer: Buffer.from(gerber(1000000)) },
      { name: "a-B_Cu.gbr", mimeType: "text/plain", buffer: Buffer.from(gerber(8000000)) },
    ]);
    await g.page.waitForFunction(() => window.sharedcopperGerbers.doc.layers.length === 2 && document.querySelector('[data-cmd="gbr.inactiveLayers"]')?.checkVisibility(), null, { timeout: 60000 });
    await sleep(500);
    await spy(g);
    const all = await pressAll(g, "gbr.");
    await press(g, "Shift+Z");
    const flipped = await until(async () => (await g.page.locator("#flip").getAttribute("aria-pressed")) === "true", 5000);
    const look = looks(await caps(g));
    await shot(g, "gerbers");
    step("G1 the Gerber viewer's keys", { all: !all.bad.length, many: all.count === 9, flipped, look: look.shown && look.oneLook && look.readable }, { ...all, look });
    await g.ctx.close();
  }
  if (pageErrors.length) step("no page errors", { none: false }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
