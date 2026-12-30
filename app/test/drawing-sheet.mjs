// SPDX-License-Identifier: AGPL-3.0-or-later
// M16 g end to end: the drawing sheet editor (app/src/sheet/, core-harness/src/wks_document.h) with the document server
// (data dir) and headless Chromium pages (Alice, Bob), on a drawing sheet in KiCad's complex_hierarchy demo project.
//   D1  the page: the sheet is drawn, everything on it is in the list, and nothing says it failed
//   D2  a text is dragged along the grid, for Bob too, who sees it move first; arrow keys; one undo each
//   D3  a line by two clicks, a rectangle by a drag, and a text that is typed over at once
//   D4  the properties: the page follows what is typed before it's an edit, Escape gives it up, a corner to measure from
//       moves nothing, what is refused says why, several items at once, and the margins
//   D5  an end of a line dragged, a box selection, and what is under what
//   D6  copy and paste, duplicate, and delete; an image, another drawing sheet's items, and an imported SVG
//   D7  the other pages, texts with their variables, and another paper to try it on, which this browser keeps
//   D8  the pointer says what a click does
//   D9  the history: an older version comes back, and one undo takes it away; the project's file has the edits
//   D10 watching only: everything shown, and nothing to change it with
//   D11 phone width (390 px): the canvas, and under it the list, the properties, or the history
//
//   node drawing-sheet.mjs <library-editor.mjs's arguments>
import { join } from "node:path";
import { base, context, crashed, createProject, ev, fileOf, finish, out, pageErrors, runs, site, sleep, step, until, watch } from "./library-harness.mjs";

const SHEET = "company.kicad_wks";
/** On A4 landscape with margins of 10 mm: a border, ticks along the top, and two texts of the title block. */
const WKS = `(kicad_wks (version 20231118) (generator "pl_editor") (generator_version "9.0")
  (setup (textsize 1.5 1.5) (linewidth 0.15) (textlinewidth 0.15) (left_margin 10) (right_margin 10) (top_margin 10) (bottom_margin 10))
  (rect (name "border") (start 0 0 ltcorner) (end 0 0) (comment "The border"))
  (line (name "ticks") (start 50 2 ltcorner) (end 50 0 ltcorner) (repeat 5) (incrx 50))
  (tbtext "\${TITLE}" (name "title") (pos 100 20) (font (size 4 4)))
  (tbtext "Rev \${REVISION}" (name "rev") (pos 100 10) (option page1only)))
`;
const OTHER = `(kicad_wks (version 20231118) (generator "pl_editor") (generator_version "9.0")
  (setup (textsize 1.5 1.5) (linewidth 0.15) (textlinewidth 0.15) (left_margin 10) (right_margin 10) (top_margin 10) (bottom_margin 10))
  (tbtext "Confidential" (name "") (pos 20 30 ltcorner)) (rect (name "") (start 18 26 ltcorner) (end 60 34 ltcorner)))
`;
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="10mm" viewBox="0 0 20 10"><path d="M0 0H20V10H0Z" fill="#000"/><path d="M2 5H18" fill="none" stroke="#fff"/></svg>';
/** 20 x 10 pixels. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABQAAAAKCAIAAAA7N+mxAAAAFUlEQVR4nGNQSDhANmIY1TyqmRACAHDJ+gHzW5aFAAAAAElFTkSuQmCC", "base64");

async function open(name, o = {}) {
  const p = watch(name, await (o.ctx ?? (await context(name, o))).newPage());
  await p.page.goto(`${base}${site.projectUrl}/-/drawing-sheets/${SHEET}?name=${name}`);
  await p.page.waitForFunction(() => window.sharedcopperSheet || document.body.classList.contains("lib-failed"), null, { timeout: 120000 });
  const failed = await ev(p, () => (window.sharedcopperSheet ? "" : document.querySelector("#placeholder").textContent));
  if (failed) throw new Error(`${name}: the page says "${failed}"`);
  return p;
}
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
/** The page as it is drawn: every item's state, by name or type and number. */
const items = (p) => ev(p, () => window.sharedcopperSheet.painted().items.map((i) => ({ kiid: i.kiid, shown: i.shown, copies: i.copies.length, box: i.copies[0]?.box, ...i.state })));
const item = async (p, which) => (await items(p)).find((i) => i.name === which || i.text === which || i.kiid === which);
const setup = (p) => ev(p, () => window.sharedcopperSheet.painted().setup);
const selection = (p) => ev(p, () => window.sharedcopperSheet.tools.selection);
const seq = (p) => ev(p, () => window.sharedcopperSheet.session.serverSeq);
const status = (p) => p.page.textContent("#status");
const settled = async (...pages) => {
  for (const p of pages) await ev(p, () => window.sharedcopperSheet.idle());
  for (const p of pages) await ev(p, () => window.sharedcopperSheet.session.settled(20000));
  if (!(await until(async () => new Set(await Promise.all(pages.map(seq))).size === 1, 20000))) throw new Error("the pages did not settle");
  for (const p of pages) await ev(p, () => window.sharedcopperSheet.refresh());
};
const same = async (a, b) => JSON.stringify(await items(a)) === JSON.stringify(await items(b)) && JSON.stringify(await setup(a)) === JSON.stringify(await setup(b));
/** Where a point of the page (mm) is on the screen. */
const at = (p, x, y) =>
  ev(p, ([wx, wy]) => {
    const r = document.getElementById("canvas").getBoundingClientRect();
    const c = window.sharedcopperSheet.view.worldToCss(wx * 1e6, wy * 1e6);
    return { x: r.left + c.x, y: r.top + c.y };
  }, [x, y]);
const moveTo = async (p, x, y) => {
  const c = await at(p, x, y);
  await p.page.mouse.move(c.x, c.y, { steps: 4 });
};
const click = async (p, x, y, o) => {
  await moveTo(p, x, y);
  await p.page.mouse.down(o);
  await p.page.mouse.up(o);
};
const drag = async (p, [x0, y0], [x1, y1], midway = async () => {}) => {
  await moveTo(p, x0, y0);
  await p.page.mouse.down();
  await moveTo(p, (x0 + x1) / 2, (y0 + y1) / 2);
  await moveTo(p, x1, y1);
  await midway();
  await p.page.mouse.up();
};
const middle = ([x, y, w, h]) => [x + w / 2, y + h / 2];
const control = (p, name) => p.page.locator(`#item-info [data-control="${name}"]`);
const choose = (p, name, value) => control(p, name).locator(`[data-value="${value}"]`).click();
const tool = (p, label) => p.page.click(`#canvas-draw button[aria-label^="${label}"]`);
const near = (a, b, slack = 1e-6) => Math.abs(a - b) <= slack;
const row = (p, text) => p.page.locator("#parts [role=option]", { hasText: text });

try {
  await createProject(SHEET, { [SHEET]: WKS }, "sharedcopper.sheetdoc.v1");
  const alice = await open("Alice", { permissions: ["clipboard-read", "clipboard-write"] });
  const undo = async (p = alice) => {
    await p.page.keyboard.press("Control+z");
    await settled(p);
  };
  const count = async () => (await items(alice)).length;

  if (runs("D1")) {
    await shot(alice, "page");
    const s = await ev(alice, () => ({
      title: document.title,
      name: document.getElementById("library-name").textContent,
      rows: [...document.querySelectorAll("#parts [role=option]")].map((r) => [...r.children].slice(1).map((c) => c.textContent)),
      count: document.getElementById("part-count").textContent,
      strokes: document.querySelectorAll(".sheet-canvas .sheet-stroke").length,
      texts: document.querySelectorAll(".sheet-canvas .sheet-fill, .sheet-canvas .sheet-stroke").length,
      placeholder: document.getElementById("placeholder").hidden,
      panel: document.querySelector("#item-info h3").textContent,
      wide: document.documentElement.scrollWidth <= innerWidth,
    }));
    const title = await item(alice, "title");
    step(
      "D1 the page: the sheet is drawn, and everything on it is in the list",
      { title: s.title.startsWith(`${SHEET} · `), name: s.name === SHEET, rows: s.rows.length === 4 && s.count === "4 items", ticks: (await item(alice, "ticks")).copies === 5, drawn: s.strokes >= 6, shown: s.placeholder === true, panel: s.panel === "Drawing sheet", place: near(title.box[0], 187, 1), wide: s.wide, quiet: pageErrors.length === 0 },
      { ...s, title: title, pageErrors },
    );
  }

  const bob = await open("Bob");

  if (runs("D2")) {
    const before = await item(alice, "title");
    const [x, y] = middle(before.box);
    let seen = null;
    const from = await seq(alice);
    await drag(alice, [x, y], [x - 20.2, y - 9.8], async () => {
      seen = await until(() => ev(bob, () => [...window.sharedcopperSheet.session.peers.values()].some((p) => p.presence.drag?.kiids?.length === 1)), 5000);
      await shot(alice, "moving");
    });
    await settled(alice, bob);
    const moved = await item(alice, "title");
    const one = (await seq(alice)) === from + 1;
    await alice.page.keyboard.press("ArrowRight");
    await alice.page.keyboard.press("Shift+ArrowUp");
    await settled(alice, bob);
    const nudged = await item(alice, "title");
    const both = await same(alice, bob);
    await undo();
    await undo();
    for (let i = 0; i < 3 && (await item(alice, "title")).start.x !== before.start.x; i++) await undo();
    const back = await item(alice, "title");
    step(
      "D2 a text is dragged along the grid, for Bob too; arrow keys; undo",
      { seen: !!seen, grid: moved.start.x === 120 && moved.start.y === 30, one, nudged: nudged.start.x === 119 && nudged.start.y === 40, both, back: JSON.stringify(back.start) === JSON.stringify(before.start), selected: (await selection(alice)).length === 1 },
      { before: before.start, moved: moved.start, nudged: nudged.start, back: back.start },
    );
  }

  if (runs("D3")) {
    const n = await count();
    await alice.page.keyboard.press("Escape");
    await tool(alice, "Draw Lines");
    await click(alice, 40.1, 60.2);
    await moveTo(alice, 70, 80);
    const hint = await alice.page.textContent("#draw-hint .draw-hint-text");
    await click(alice, 89.8, 60.1);
    await settled(alice);
    await tool(alice, "Draw Rectangles");
    await drag(alice, [40, 90], [80, 110], () => shot(alice, "drawing"));
    await settled(alice);
    await tool(alice, "Add Text");
    await click(alice, 100, 100);
    await until(() => ev(alice, () => document.activeElement?.dataset.control === "text"), 5000);
    await alice.page.keyboard.type("Company Ltd");
    await until(async () => (await ev(alice, () => document.querySelector("#item-info textarea").value)) === "Company Ltd", 5000);
    await shot(alice, "typing");
    await alice.page.keyboard.press("Control+Enter");
    await settled(alice, bob);
    const all = await items(alice);
    const [line, rect, text] = all.slice(n);
    step(
      "D3 a line by two clicks, a rectangle by a drag, and a text typed over at once",
      {
        hint: hint === "Draw Lines: click the end",
        line: line?.type === "line" && line.start.corner === "lt" && line.start.x === 30 && line.start.y === 50 && line.end.x === 80 && line.end.y === 50,
        rect: rect?.type === "rect" && rect.start.x === 30 && rect.start.y === 80 && rect.end.x === 70 && rect.end.y === 100,
        text: text?.text === "Company Ltd" && text.start.x === 90 && text.start.y === 90,
        bob: await same(alice, bob),
        listed: (await row(alice, "Company Ltd").count()) === 1,
        selectTool: (await ev(alice, () => window.sharedcopperSheet.tools.tool)) === "",
      },
      { hint, line, rect, text },
    );
  }

  if (runs("D4")) {
    await row(alice, "${TITLE}").click();
    const from = await seq(alice);
    const before = await item(alice, "title");
    const drawn = () => ev(alice, (k) => document.querySelector(`.sheet-canvas [data-kiid="${k}"]`).innerHTML, before.kiid);
    const was = await drawn();
    await control(alice, "width").fill("8");
    const previewed = await until(async () => (await drawn()) !== was, 5000);
    const quiet = (await seq(alice)) === from && (await item(alice, "title")).width === before.width;
    await alice.page.keyboard.press("Escape");
    const dropped = await until(async () => (await drawn()) === was, 5000);
    await control(alice, "width").fill("5mm");
    await alice.page.keyboard.press("Enter");
    await settled(alice);
    const wide = (await item(alice, "title")).width === 5;
    const box = (await item(alice, "title")).box;
    await choose(alice, "start.corner", "lt");
    await settled(alice);
    const cornered = await item(alice, "title");
    await shot(alice, "properties");
    await control(alice, "repeat").fill("0");
    await alice.page.keyboard.press("Enter");
    const why = await until(async () => (await alice.page.textContent("#item-info .sheet-problem")) || false, 5000);
    await alice.page.keyboard.press("Escape");
    // Two texts at once
    await row(alice, "Rev ${REVISION}").click({ modifiers: ["Control"] });
    const mixed = await control(alice, "width").getAttribute("placeholder");
    await alice.page.click('#item-info [data-control="italic"]');
    await settled(alice);
    const both = [(await item(alice, "title")).italic, (await item(alice, "rev")).italic];
    await alice.page.keyboard.press("Escape");
    await alice.page.click("#parts [role=option]");
    await click(alice, 150, 3);
    const none = (await selection(alice)).length === 0;
    await control(alice, "setup.left").fill("20");
    await alice.page.keyboard.press("Enter");
    await settled(alice, bob);
    const margins = await setup(bob);
    const border = await item(alice, "border");
    for (let i = 0; i < 4; i++) await undo();
    const after = await item(alice, "title");
    step(
      "D4 the properties: drawn while they're typed, one edit on Enter, refused with the reason, several items, and the margins",
      {
        previewed: !!previewed, quiet, dropped: !!dropped, wide,
        cornered: cornered.start.corner === "lt" && cornered.box.every((v, i) => near(v, box[i], 1e-3)),
        refused: typeof why === "string" && why.length > 5,
        mixed: mixed === "Mixed", both: both.every((v) => v === true), none,
        margins: margins.left === 20, border: near(border.box[0], 20, 0.2),
        undone: after.width === before.width && after.start.corner === "rb" && !after.italic && (await setup(alice)).left === 10,
      },
      { why, mixed, margins, cornered: [cornered.start, cornered.box, box], after },
    );
  }

  if (runs("D5")) {
    await alice.page.keyboard.press("Escape");
    const n = await count();
    await ev(alice, () => window.sharedcopperSheet.session.edit(() => window.sharedcopperSheet.client.request("sharedcopper.sheetdoc.v1.Edit", { op: "edit", add: [{ type: "line", name: "mine", start: { x: 100, y: 130, corner: "lt" }, end: { x: 150, y: 130, corner: "lt" } }] })).then(() => window.sharedcopperSheet.refresh()));
    await click(alice, 130, 140);
    const picked = (await selection(alice)).length === 1;
    await drag(alice, [160, 140], [180, 150]);
    await settled(alice, bob);
    const line = await item(alice, "mine");
    // From left to right: what is all in it; from right to left: what it touches
    await drag(alice, [105, 135], [150, 155]);
    const inside = (await selection(alice)).length;
    await drag(alice, [150, 155], [105, 135]);
    const touched = await selection(alice);
    // The border is under everything along it: right-click names what is there
    await click(alice, 60, 10);
    await click(alice, 60, 10, { button: "right" });
    const menu = await ev(alice, () => [...document.querySelectorAll(".popup-menu [role=menuitem]")].map((e) => e.textContent));
    await shot(alice, "menu");
    await alice.page.keyboard.press("Escape");
    await alice.page.keyboard.press("Escape");
    await row(alice, "Line").last().click();
    await alice.page.keyboard.press("Delete");
    await settled(alice, bob);
    step(
      "D5 an end of a line dragged; a box selects what is in it, or what it touches; the menu names what is under the pointer",
      { picked, end: line.end.x === 170 && line.end.y === 140 && line.start.x === 100, inside: inside === 0, touched: touched.length === 1 && touched[0] === line.kiid, menu: menu.some((t) => t.startsWith("Move")) && menu.some((t) => t.startsWith("Select")), gone: (await count()) === n && (await same(alice, bob)) },
      { line, inside, touched, menu },
    );
  }

  if (runs("D6")) {
    const n = await count();
    const added = async () => (await items(alice)).slice(n);
    await row(alice, "Rev ${REVISION}").click();
    await alice.page.keyboard.press("Control+c");
    const copied = await until(async () => (await status(alice)) === "Copied 1 item", 5000);
    await alice.page.locator("#canvas").hover();
    await alice.page.keyboard.press("Control+v");
    await until(() => ev(alice, () => window.sharedcopperSheet.tools.placingNow), 5000);
    await moveTo(alice, 100, 170);
    await shot(alice, "pasting");
    await click(alice, 100, 170);
    await settled(alice);
    const [pasted] = await added();
    await alice.page.keyboard.press("Control+d");
    await until(() => ev(alice, () => window.sharedcopperSheet.tools.placingNow), 5000);
    await click(alice, 100, 180);
    await settled(alice);
    const twice = await added();
    // An image, from the computer
    const file = async (label, f) => {
      const [chooser] = await Promise.all([alice.page.waitForEvent("filechooser"), tool(alice, label)]);
      await chooser.setFiles(f);
    };
    await file("Add Image", { name: "logo.png", mimeType: "image/png", buffer: PNG });
    await until(() => ev(alice, () => window.sharedcopperSheet.tools.placingNow), 5000);
    await click(alice, 200, 100);
    await settled(alice, bob);
    const image = (await added()).at(-1);
    await control(alice, "image.width").fill("30");
    await alice.page.keyboard.press("Enter");
    await settled(alice, bob);
    const scaled = (await added()).at(-1);
    const there = await until(() => ev(bob, () => document.querySelector(".sheet-canvas image")?.getAttribute("href")?.startsWith("blob:")), 5000);
    // Another drawing sheet's items, where they are there
    await file("Append Drawing Sheet", { name: "other.kicad_wks", mimeType: "text/plain", buffer: Buffer.from(OTHER) });
    await until(async () => /^Added 2 items/.test(await status(alice)), 5000);
    await settled(alice);
    const more = (await added()).slice(-2);
    const chosen = (await selection(alice)).length;
    // Import Graphics: on the pointer, then with Place at
    const svg = { name: "mark.svg", mimeType: "image/svg+xml", buffer: Buffer.from(SVG) };
    const imported = async (place) => {
      await alice.page.keyboard.press("Control+Shift+f");
      await alice.page.waitForSelector("#import-gfx[open]");
      const [chooser] = await Promise.all([alice.page.waitForEvent("filechooser"), alice.page.click('#import-gfx button:text-is("Choose File…")')]);
      await chooser.setFiles(svg);
      await until(async () => (await alice.page.inputValue('#import-gfx [data-control="width"]')) !== "", 20000);
      if (place) {
        if ((await alice.page.getAttribute('#import-gfx [data-control="placeAt"]', "aria-checked")) !== "true") await alice.page.click('#import-gfx [data-control="placeAt"]');
        await alice.page.fill('#import-gfx [data-control="x"]', String(place[0]));
        await alice.page.fill('#import-gfx [data-control="y"]', String(place[1]));
      }
      await shot(alice, "import");
      await alice.page.click("#import-gfx button[type=submit]");
      await alice.page.waitForSelector("#import-gfx:not([open])", { state: "attached", timeout: 20000 });
    };
    const before = await count();
    await imported(null);
    const follows = await until(() => ev(alice, () => window.sharedcopperSheet.tools.placingNow), 5000);
    await click(alice, 220, 150);
    await settled(alice);
    const free = (await items(alice)).slice(before);
    await imported([120, 40]);
    await settled(alice, bob);
    const placed = (await items(alice)).slice(before + free.length).sort((a, b) => b.type.localeCompare(a.type));
    const kinds = placed.map((i) => i.type).join();
    await shot(alice, "added");
    // Everything new, gone
    const extra = (await added()).map((i) => i.kiid);
    await ev(alice, (k) => window.sharedcopperSheet.tools.select(k), extra);
    await alice.page.locator("#canvas").focus().catch(() => {});
    await alice.page.keyboard.press("Delete");
    await settled(alice, bob);
    const [px, py] = middle(pasted.box);
    const [fx, fy] = middle(free[0]?.box ?? [0, 0, 0, 0]);
    step(
      "D6 copy, paste, duplicate, and delete; an image, another drawing sheet's items, and an imported SVG",
      {
        copied: !!copied, pasted: pasted?.text === "Rev ${REVISION}" && pasted.start.corner === "rb" && near(px, 100, 1) && near(py, 170, 1),
        twice: twice.length === 2, image: image?.type === "bitmap" && near(image.box[0] + image.box[2] / 2, 200, 1),
        scaled: near(scaled.box[2], 30, 0.1), there: !!there,
        more: more[0]?.text === "Confidential" && more[0].start.x === 20 && more[1].type === "rect", chosen: chosen === 2,
        follows: !!follows, free: near(fx, 220, 1.5) && near(fy, 150, 1.5),
        placed: kinds === "polygon,line" && near(placed[0].box[0], 130, 0.1) && near(placed[0].box[1], 50, 0.1) && near(placed[0].box[2], 20, 0.1),
        gone: (await count()) === n && (await same(alice, bob)),
      },
      { pasted, image: { ...image, data: undefined }, scaled: scaled?.box, more, free: free.map((i) => [i.type, i.box]), placed: placed.map((i) => [i.type, i.start, i.end, i.box]) },
    );
  }

  if (runs("D7")) {
    await alice.page.keyboard.press("Escape");
    await alice.page.click('#canvas-tools [data-value="other"]');
    await until(async () => !(await item(alice, "rev")).shown, 5000);
    const other = { rev: (await item(alice, "rev")).shown, ticks: (await item(alice, "ticks")).shown, row: await row(alice, "Rev ${REVISION}").getAttribute("class") };
    await alice.page.click('#canvas-tools [data-value="first"]');
    const width = async () => (await item(alice, "title")).box[2];
    const value = await width();
    await alice.page.click('#canvas-tools [data-value="variables"]');
    const variables = await until(async () => (await width()) !== value, 5000);
    await alice.page.click('#canvas-tools [data-value="values"]');
    await until(async () => (await width()) === value, 5000);
    await alice.page.click('#canvas-tools [data-control="page"]');
    await alice.page.waitForSelector("#sheet-page[open]");
    await alice.page.fill('#sheet-page [data-control="title"]', "A longer title for this page");
    await alice.page.click('#sheet-page [data-control="paper"]');
    await alice.page.click('.popup-menu [role=menuitem]:has-text("A3")');
    await alice.page.click('#sheet-page [data-value="portrait"]');
    const portrait = await alice.page.getAttribute('#sheet-page [data-value="portrait"]', "aria-checked");
    await sleep(300);
    await shot(alice, "preview-page");
    await alice.page.click("#sheet-page button[type=submit]");
    const seqBefore = await seq(alice);
    const size = await until(() => ev(alice, () => ((p) => (Math.round(p.width) === 297 && Math.round(p.height) === 420 ? p : false))(window.sharedcopperSheet.painted().page)), 5000);
    const longer = (await width()) > value * 1.5;
    await alice.page.reload();
    await alice.page.waitForFunction(() => window.sharedcopperSheet, null, { timeout: 60000 });
    const kept = await ev(alice, () => window.sharedcopperSheet.painted().page);
    const label = await alice.page.textContent('#canvas-tools [data-control="page"]');
    await ev(alice, () => localStorage.clear());
    await alice.page.reload();
    await alice.page.waitForFunction(() => window.sharedcopperSheet, null, { timeout: 60000 });
    step(
      "D7 the other pages, texts with their variables, and another paper to try it on, which this browser keeps",
      { other: other.rev === false && other.ticks === true && other.row.includes("elsewhere"), variables: !!variables, portrait: portrait === "true", size: !!size, longer, kept: near(kept?.width, 297, 0.1) && near(kept.height, 420, 0.1), label: label === "Preview: A3 portrait…", unedited: (await seq(alice)) === seqBefore },
      { other, value, size, kept, label },
    );
  }

  if (runs("D8")) {
    const pointer = () => ev(alice, () => window.sharedcopperSheet.pointer.shown);
    await alice.page.keyboard.press("Escape");
    await moveTo(alice, 150, 100);
    const plain = await pointer();
    await tool(alice, "Draw Lines");
    await moveTo(alice, 151, 100);
    const line = await pointer();
    await tool(alice, "Add Text");
    await moveTo(alice, 150, 100);
    const text = await pointer();
    await alice.page.keyboard.press("Escape");
    await alice.page.keyboard.down("Shift");
    const shift = await pointer();
    await alice.page.keyboard.up("Shift");
    const where = await alice.page.textContent("#pointer-at");
    step("D8 the pointer says what a click does, and the status line where it is", { plain: plain === "select", line: line === "draw", text: text === "text", shift: shift === "add", where: /^X \d+\.\d\d, Y \d+\.\d\d mm from/.test(where) }, { plain, line, text, shift, where });
  }

  if (runs("D9")) {
    await row(alice, "Rev ${REVISION}").click();
    const was = await item(alice, "rev");
    await control(alice, "text").fill("Revision ${REVISION}");
    await alice.page.keyboard.press("Control+Enter");
    await settled(alice, bob);
    await control(alice, "comment").fill("For the release");
    await alice.page.keyboard.press("Enter");
    await settled(alice, bob);
    await alice.page.click("#history > summary");
    const versions = await until(async () => {
      const v = await ev(alice, () => [...document.querySelectorAll(".lib-version-what")].map((e) => e.textContent));
      return v.length > 1 && v;
    }, 10000);
    await alice.page.locator("#history").scrollIntoViewIfNeeded();
    await shot(alice, "history");
    await alice.page.click('.lib-version:last-child button:has-text("Restore")');
    await alice.page.click('.lib-version:last-child button:has-text("Restore")').catch(() => {});
    const restored = await until(async () => (await item(alice, "border")) && !(await item(alice, "rev"))?.comment && (await item(alice, "rev"))?.text === was.text, 20000);
    await settled(alice, bob);
    await alice.page.locator("#library-name").click();
    await undo();
    const back = await until(async () => (await item(alice, "rev"))?.comment === "For the release", 10000);
    const written = await until(async () => /Revision \$\{REVISION\}/.test(await fileOf(SHEET)), 60000);
    const file = await fileOf(SHEET);
    step("D9 the history: an older version comes back, and one undo takes it away; the project's file has the edits", { versions: !!versions, restored: !!restored, back: !!back, written: !!written, file: file.includes('(comment "For the release")') && file.startsWith("(kicad_wks") }, { versions, file: file.slice(0, 1500) });
  }

  if (runs("D10")) {
    await ev(alice, () => window.sharedcopperSheet.tools.select([]));
    await row(alice, "border").first().click().catch(() => {});
    await ev(alice, () => {
      const { session } = window.sharedcopperSheet;
      session.readOnly = true;
      session.onViewOnly?.();
    });
    const from = await seq(alice);
    await ev(alice, () => window.sharedcopperSheet.tools.selectAll());
    await alice.page.keyboard.press("Delete");
    await alice.page.keyboard.press("m");
    await alice.page.keyboard.press("ArrowLeft");
    await sleep(500);
    step("D10 watching only: nothing can be changed", { same: (await seq(alice)) === from, busy: (await ev(alice, () => window.sharedcopperSheet.tools.busy)) === false }, {});
    await ev(alice, () => (window.sharedcopperSheet.session.readOnly = false));
  }

  if (runs("D11")) {
    const phone = await open("Phone", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await shot(phone, "phone");
    await phone.page.locator("#parts [role=option]").nth(2).tap();
    await sleep(300);
    await shot(phone, "phone-item");
    const pane = () => ev(phone, () => ["parts", "item-info", "history"].filter((id) => document.getElementById(id).getBoundingClientRect().height > 100).join());
    const listed = await pane();
    await phone.page.click('.pane-tabs [data-pane="properties"]');
    const chosen = await pane();
    await shot(phone, "phone-properties");
    const back = await phone.page.locator("#back").isVisible();
    const s = await ev(phone, () => ({ page: document.documentElement.scrollWidth, canvas: document.getElementById("canvas").getBoundingClientRect().height, panel: document.getElementById("item-info").scrollWidth - document.getElementById("item-info").clientWidth }));
    step("D11 phone width (390 px): the canvas, and under it the list or the properties", { listed: listed === "parts", chosen: chosen === "item-info", back, page: s.page <= 390, canvas: s.canvas > 150, panel: s.panel <= 0 }, s);
  }
  step("no page errors", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
