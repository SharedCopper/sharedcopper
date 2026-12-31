// SPDX-License-Identifier: AGPL-3.0-or-later
// M12 e end to end: design blocks in both editors (app/src/collab/design-block-dialogs.ts), with the document server (data
// dir) and headless Chromium pages of Alice and Bob in a project of KiCad's complex_hierarchy demo.
//   S1  two symbols saved as a block in a new library of the project's: the group is linked, and Bob has the block at once
//   S2  the block placed as a group: found, drawn, follows the pointer to the click; one undo
//   S3  the block placed as a sheet of its own, its dialog filled in
//   B1  part of the board saved under the same name: it is the block's layout, and its schematic stays
//   B2  the layout placed twice in a row, then Esc
//   B3  a placed layout with a part moved: Design Block > Apply Layout puts it back; one undo
//   B4  a linked group updates its block, and places another of it; Replace Layout… in the dialog
//   U1  Update PCB from Schematic: its option for layouts, only with the one for groups
//   D1  its details changed, its name too; then deleted, asked first
//   D2  a block of Alice's own is not Bob's
//   P1  phone width (390 px): both dialogs fit
//
//   node design-blocks.mjs <library-editor.mjs's arguments>
import { join } from "node:path";
import { api, base, context, crashed, createProject, ev, finish, out, pageErrors, renderer, runs, site, step, until, watch } from "./library-harness.mjs";

const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
async function openProject(name, o = {}) {
  const p = watch(name, await (o.ctx ?? (await context(name, o.context))).newPage());
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}`);
  await p.page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session && window.sharedcopper.collab?.session, null, { timeout: 180000 });
  return p;
}
const CHOOSER = { sheet: "#blocks-sheet-dialog", layout: "#blocks-layout-dialog" };
const SAVE = "#block-save";
const opened = (p, id) => p.page.waitForSelector(`${id}[open]`, { timeout: 60000 });
const gone = (p, id) => p.page.waitForFunction((d) => !document.querySelector(`${d}[open]`), id, { timeout: 60000 });
const field = (p, id, label) => p.page.locator(`${id} label.field`, { hasText: label }).locator("input");
const button = (p, id, text) => p.page.click(`${id} button:text-is("${text}"):visible`);
const mode = (p, m) => ev(p, (x) => window.sharedcopper.project.setMode(x), m);
/** The project's and the user's blocks: "Library:Block" -> [description, has a sheet, has a layout]. */
const blocks = (p) =>
  ev(p, async () => {
    const { libs } = await window.sharedcopper.client.request("sharedcopper.libs.v1.DesignBlocks", {});
    return Object.fromEntries(libs.flatMap((l) => l.blocks.map((b) => [`${l.nickname}:${b[0]}`, [b[1], b[3], b[4]]])));
  });
const items = (p, cls) => ev(p, (c) => window.sharedcopper.project.items(window.sharedcopper.project.pane.current.file).then((l) => l.filter((i) => i.class === c).map((i) => i.kiid)), cls);
const linksOf = (text) => [...text.matchAll(/\(group "[^"]*"[^]*?\(lib_id "([^"]*)"\)/g)].map((m) => m[1]);
const sheetLinks = (p) => ev(p, () => window.sharedcopper.project.save().then((f) => Object.values(f).join("\n"))).then(linksOf);
const boardLinks = (p) => ev(p, async () => new TextDecoder().decode((await window.sharedcopper.client.request("sharedcopper.board.v1.Save", {})).data)).then(linksOf);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** Both have the same sheets and board. */
const converged = (...pages) =>
  until(async () => {
    await Promise.all(pages.map((p) => ev(p, () => Promise.all([window.sharedcopper.project.session.settled(20000), window.sharedcopper.collab.session.settled(20000)]))));
    const [a, b] = await Promise.all(pages.map((p) => ev(p, async () => JSON.stringify([await window.sharedcopper.project.save(), await window.sharedcopper.collab.boardHash()]))));
    return a === b;
  });
/** The dialog once the block picked is drawn. */
async function chooser(p, half) {
  await p.page.waitForTimeout(200); // (the search runs after a pause in typing)
  await ev(p, (h) => (h === "sheet" ? window.sharedcopper.project.blockChooser : window.sharedcopper.collab.blockChooser()).loading, half);
  return ev(p, (d) => {
    const dialog = document.querySelector(d);
    return {
      ids: [...dialog.querySelectorAll("[role=option]")].map((o) => o.dataset.id),
      picked: dialog.querySelector("[role=option][aria-selected=true]")?.dataset.id ?? null,
      drawn: dialog.querySelector("canvas")?.getAttribute("aria-label") ?? dialog.querySelector("img").alt,
      size: dialog.querySelector("img")?.naturalWidth ?? 1,
      info: dialog.querySelector(".fp-info").innerText,
      none: dialog.querySelector(".sym-none")?.textContent ?? "",
      place: !dialog.querySelector("button[type=submit]").disabled,
      error: dialog.querySelector(".dlg-error").textContent,
    };
  }, CHOOSER[half]);
}
/** Inside the window, with nothing of it past its own edge. */
const fits = (p, id) =>
  ev(p, (d) => {
    const el = document.querySelector(d);
    const r = el.getBoundingClientRect();
    return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && el.scrollWidth <= el.clientWidth;
  }, id);
const canvasPoint = async (p, id, fx, fy) => {
  const b = await p.page.locator(id).boundingBox();
  return [b.x + b.width * fx, b.y + b.height * fy];
};
const clickAt = async (p, id, fx, fy) => {
  const [x, y] = await canvasPoint(p, id, fx, fy);
  await p.page.mouse.move(x, y, { steps: 4 });
  await p.page.mouse.click(x, y);
};
/** What @a act does goes out as one change of the schematic's or the board's. */
async function change(p, which, act) {
  const seq = () => ev(p, (w) => (w === "sheet" ? window.sharedcopper.project.session : window.sharedcopper.collab.session).serverSeq, which);
  const before = await seq();
  await act();
  return until(async () => (await seq()) > before);
}
const openSheetChooser = async (p) => {
  await p.page.click('#sch-draw [data-action="designBlock"]');
  await opened(p, CHOOSER.sheet);
};
const openBoardChooser = async (p) => {
  await p.page.click("#tool-draw");
  await p.page.click('[role=menuitem][data-id="design-block"]');
  await opened(p, CHOOSER.layout);
};

try {
  await createProject("complex_hierarchy.kicad_sym", {}, "sharedcopper.symlibdoc.v1");
  const [alice, bob] = await Promise.all([openProject("Alice"), openProject("Bob")]);
  await ev(alice, () => (window.__same = true));
  await ev(bob, () => (window.__same = true));

  // S1 (the rest needs the block it makes)
  {
    await mode(alice, "sch");
    await openSheetChooser(alice);
    const empty = await chooser(alice, "sheet");
    await shot(alice, "s1-none");
    await button(alice, CHOOSER.sheet, "Cancel");
    const two = (await items(alice, "SCH_SYMBOL")).slice(0, 2);
    await ev(alice, (k) => window.sharedcopper.project.showAndSelect(k), two);
    await alice.page.click('#sch-props [data-action="saveDesignBlock"]');
    await opened(alice, SAVE);
    // Nothing is saved without a name, or without the new library's
    await alice.page.click(`${SAVE} button[type=submit]`);
    const unnamed = await until(() => alice.page.locator(`${SAVE} .dlg-error`).textContent());
    await field(alice, SAVE, "Name").first().fill("Filter");
    await field(alice, SAVE, "Description").fill("an input filter");
    await field(alice, SAVE, "Keywords").fill("power emi");
    await alice.page.click(`${SAVE} button[type=submit]`);
    const noLibrary = await until(async () => /library/.test(await alice.page.locator(`${SAVE} .dlg-error`).textContent()) && alice.page.locator(`${SAVE} .dlg-error`).textContent());
    await field(alice, SAVE, "Library name").fill("Blocks");
    await shot(alice, "s1-save");
    await alice.page.click(`${SAVE} button[type=submit]`);
    await gone(alice, SAVE);
    const his = await until(async () => (await blocks(bob))["Blocks:Filter"]);
    const linked = await until(async () => same(await sheetLinks(alice), ["Blocks:Filter"]));
    const { files } = await api("");
    step("S1 a selection saved as a block in a new library: its group is linked, and Bob has it at once", {
      empty: /No design blocks yet/.test(empty.none) && !empty.place,
      unnamed: /needs a name/.test(unnamed || ""),
      noLibrary: /new library needs a name/.test(noLibrary || ""),
      his: same(his, ["an input filter", true, false]),
      files: ["Filter.kicad_sch", "Filter.json"].every((f) => files.some((x) => x.path === `libs/Blocks.kicad_blocks/Filter.kicad_block/${f}`)) && files.some((x) => x.path === "design-block-lib-table"),
      linked: linked === true,
      converged: await converged(alice, bob),
      noReload: await ev(bob, () => window.__same === true),
    }, { empty, unnamed, noLibrary, his });
  }

  if (runs("S2")) {
    await openSheetChooser(alice);
    await alice.page.fill(`${CHOOSER.sheet} input[type=search]`, "emi");
    const c = await chooser(alice, "sheet");
    await shot(alice, "s2-place");
    const n = (await items(alice, "SCH_SYMBOL")).length; // (before the block is in hand)
    await alice.page.click(`${CHOOSER.sheet} [role=radio][data-value=group]`);
    await alice.page.keyboard.press("Enter");
    await gone(alice, CHOOSER.sheet);
    await alice.page.waitForFunction(() => window.sharedcopper.project.tools.holding, null, { timeout: 30000 });
    const sent = await change(alice, "sheet", () => clickAt(alice, "#sch-canvas", 0.7, 0.3));
    const now = (await items(alice, "SCH_SYMBOL")).length;
    const links = await sheetLinks(alice);
    const both = await converged(alice, bob);
    await change(alice, "sheet", () => alice.page.keyboard.press("Control+z"));
    step("S2 a block placed as a group: found, drawn, and one undo", {
      found: same(c.ids, ["Blocks:Filter"]) && c.picked === "Blocks:Filter",
      drawn: c.drawn === "Blocks:Filter" && c.size > 0 && /2 symbols/.test(c.info) && c.place,
      placed: sent === true && now === n + 2,
      linked: same(links, ["Blocks:Filter", "Blocks:Filter"]),
      converged: both,
      undone: (await items(alice, "SCH_SYMBOL")).length === n,
    }, { c, n, now, links });
  }

  if (runs("S3")) {
    const before = await ev(alice, () => window.sharedcopper.project.coreSheets().then((s) => s.length));
    await openSheetChooser(alice);
    await chooser(alice, "sheet");
    await alice.page.click(`${CHOOSER.sheet} [role=radio][data-value=sheet]`);
    await alice.page.click(`${CHOOSER.sheet} button[type=submit]`);
    await gone(alice, CHOOSER.sheet);
    await alice.page.waitForFunction(() => window.sharedcopper.project.drawing.state.tool === "sheet", null, { timeout: 15000 });
    await clickAt(alice, "#sch-canvas", 0.55, 0.55);
    await clickAt(alice, "#sch-canvas", 0.8, 0.8);
    await opened(alice, "#sch-sheet-dialog");
    const asked = await ev(alice, () => ["name", "file"].map((k) => document.querySelector(`#sch-sheet-${k}`).value));
    await change(alice, "sheet", () => alice.page.click("#sch-sheet-dialog button[type=submit]"));
    const sheets = await ev(alice, () => window.sharedcopper.project.coreSheets());
    const inside = await ev(alice, () => window.sharedcopper.project.items("Filter.kicad_sch").then((l) => l.filter((i) => i.class === "SCH_SYMBOL").length));
    const tool = await until(() => ev(alice, () => window.sharedcopper.project.drawing.state.tool === ""));
    step("S3 a block placed as a sheet of its own, its dialog filled in", {
      asked: same(asked, ["Filter", "Filter.kicad_sch"]),
      sheet: sheets.length === before + 1 && inside === 2,
      toolEnds: tool === true,
      converged: await converged(alice, bob),
    }, { asked, sheets: sheets.length, before, inside });
  }

  /** Right-click the board where @a kiid is, in the middle of the view. */
  const rightClick = async (kiid) => {
    const at = await ev(alice, async (k) => {
      const { info } = await window.sharedcopper.client.request("sharedcopper.edit.v1.ItemInfo", { kiid: k });
      const { view } = window.sharedcopper.collab;
      const r = document.getElementById("stage").getBoundingClientRect();
      await view.setViewport(info.x - (r.width / 2) * 100000, info.y - (r.height / 2) * 100000, 100000);
      const c = view.worldToCss(info.x, info.y);
      return [r.left + c.x, r.top + c.y];
    }, kiid);
    await alice.page.mouse.click(at[0], at[1], { button: "right" });
  };
  let layout; // B1's two footprints, and their group
  // B1 (B2 and B3 need its layout)
  if (runs("B1|B2|B3|B4")) {
    await mode(alice, "board");
    const two = await ev(alice, () => window.sharedcopper.client.request("sharedcopper.board.v1.List", { class: "FOOTPRINT" }).then((r) => r.items.slice(0, 2).map((i) => i.kiid)));
    await ev(alice, (k) => window.sharedcopper.collab.select(k), two);
    await rightClick(two[0]);
    await alice.page.click('[role=menuitem][data-id="save-block"]');
    await opened(alice, SAVE);
    await field(alice, SAVE, "Name").first().fill("Filter");
    const says = await alice.page.locator(`${SAVE} .dlg-note[role=status]`).textContent();
    const label = await alice.page.locator(`${SAVE} button[type=submit]`).textContent();
    const kept = await field(alice, SAVE, "Description").inputValue();
    await shot(alice, "b1-save");
    await alice.page.click(`${SAVE} button[type=submit]`);
    await gone(alice, SAVE);
    const his = await until(async () => (await blocks(bob))["Blocks:Filter"]?.[2] && (await blocks(bob))["Blocks:Filter"]);
    step("B1 part of the board saved under the same name: the block's layout, and its schematic stays", {
      says: /adds this layout and keeps its schematic/.test(says) && label === "Add to Block",
      kept: kept === "an input filter",
      his: same(his, ["an input filter", true, true]),
      linked: (await until(async () => same(await boardLinks(alice), ["Blocks:Filter"]))) === true,
      converged: await converged(alice, bob),
    }, { says, label, kept, his });
    const groups = await ev(alice, () => window.sharedcopper.client.request("sharedcopper.board.v1.List", { class: "*" }).then((r) => r.items.filter((i) => i.class === "PCB_GROUP").map((i) => i.kiid)));
    layout = { group: groups[0], parts: two };
  }

  if (runs("B2")) {
    const count = () => ev(alice, () => window.sharedcopper.client.request("sharedcopper.board.v1.List", { class: "FOOTPRINT" }).then((r) => r.items.length));
    const n = await count();
    await openBoardChooser(alice);
    const c = await chooser(alice, "layout");
    await shot(alice, "b2-place");
    await alice.page.click(`${CHOOSER.layout} [role=switch]:has-text("Place more than one")`);
    await alice.page.click(`${CHOOSER.layout} button[type=submit]`);
    await gone(alice, CHOOSER.layout);
    for (const [fx, fy] of [[0.25, 0.25], [0.75, 0.75]]) {
      await alice.page.waitForFunction(() => window.sharedcopper.collab.tool.holding, null, { timeout: 30000 });
      await change(alice, "layout", () => clickAt(alice, "#stage", fx, fy));
    }
    await alice.page.waitForFunction(() => window.sharedcopper.collab.tool.holding, null, { timeout: 30000 });
    await alice.page.keyboard.press("Escape");
    await alice.page.waitForFunction(() => !window.sharedcopper.collab.tool.holding, null, { timeout: 30000 });
    // (the copy that was held is taken off after the pointer lets go of it)
    const now = (await until(async () => (await count()) === n + 4 && n + 4)) || (await count());
    step("B2 the layout placed twice in a row, then Esc", {
      drawn: c.drawn === "Blocks:Filter" && /2 footprints/.test(c.info) && c.place,
      placed: now === n + 4,
      linked: (await boardLinks(alice)).length === 3,
      converged: await converged(alice, bob),
    }, { c, n, now });
  }

  if (runs("B3")) {
    // B1's group is linked to the block its layout came from
    const { group, parts } = layout;
    const apart = (p) =>
      ev(p, async ([a, b]) => {
        const [i, j] = await Promise.all([a, b].map((kiid) => window.sharedcopper.client.request("sharedcopper.edit.v1.ItemInfo", { kiid }).then((r) => r.info)));
        return [j.x - i.x, j.y - i.y];
      }, parts);
    const was = await apart(alice);
    await change(alice, "layout", () =>
      ev(alice, (k) => window.sharedcopper.collab.session.edit(() => window.sharedcopper.client.request("sharedcopper.edit.v1.MoveExact", { kiids: [k], dx: 3000000, dy: 0 })), parts[1]));
    const moved = await apart(alice);
    await ev(alice, (k) => window.sharedcopper.collab.select([k]), group);
    await rightClick(parts[0]);
    await alice.page.click('[role=menuitem][data-id="block-menu"]');
    await alice.page.waitForSelector('[role=menuitem][data-id="apply-block"]');
    await shot(alice, "b3-menu");
    const sent = await change(alice, "layout", () => alice.page.click('[role=menuitem][data-id="apply-block"]'));
    const both = await converged(alice, bob);
    const [hers, his] = await Promise.all([apart(alice), apart(bob)]);
    await change(alice, "layout", () => alice.page.keyboard.press("Control+z"));
    const undone = await apart(alice);
    step("B3 a placed layout with a part moved: the block's again, and one undo", {
      moved: !same(moved, was),
      sent: sent === true,
      back: same(hers, was) && same(his, was),
      converged: both,
      undone: same(undone, moved),
    }, { was, moved, hers, his, undone });
  }

  // B4 the block a group is linked to: updated from the group, and placed again; the dialog's Replace Layout…
  if (runs("B4")) {
    const { group, parts } = layout;
    const count = () => ev(alice, () => window.sharedcopper.client.request("sharedcopper.board.v1.List", { class: "FOOTPRINT" }).then((r) => r.items.length));
    const menu = async (id) => {
      await ev(alice, (k) => window.sharedcopper.collab.select([k]), group);
      await rightClick(parts[0]);
      await alice.page.click('[role=menuitem][data-id="block-menu"]');
      const item = alice.page.locator(`[role=menuitem][data-id="${id}"]`);
      const label = (await item.innerText()).trim();
      await shot(alice, `b4-${id}`);
      await item.click();
      return label;
    };
    const update = await menu("update-block");
    await opened(alice, SAVE);
    const filled = {
      title: await alice.page.locator(`${SAVE} h3`).textContent(),
      name: await field(alice, SAVE, "Name").first().inputValue(),
      ok: await alice.page.locator(`${SAVE} button[type=submit]`).textContent(),
      says: await alice.page.locator(`${SAVE} .dlg-note[role=status]`).textContent(),
    };
    await field(alice, SAVE, "Description").fill("a quieter input filter");
    await shot(alice, "b4-update");
    await alice.page.click(`${SAVE} button[type=submit]`);
    await gone(alice, SAVE);
    const his = await until(async () => (await blocks(bob))["Blocks:Filter"]?.[0] === "a quieter input filter" && (await blocks(bob))["Blocks:Filter"]);
    const n = await count();
    const again = await menu("place-block");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.tool.holding, null, { timeout: 30000 });
    await change(alice, "layout", () => clickAt(alice, "#stage", 0.3, 0.7));
    const placed = (await until(async () => (await count()) === n + 2)) === true;
    const both = await converged(alice, bob);
    await change(alice, "layout", () => alice.page.keyboard.press("Control+z"));
    await openBoardChooser(alice);
    await chooser(alice, "layout");
    await button(alice, CHOOSER.layout, "Replace Layout…");
    await opened(alice, SAVE);
    const fromDialog = await field(alice, SAVE, "Name").first().inputValue();
    await button(alice, SAVE, "Cancel");
    await gone(alice, SAVE);
    step("B4 a linked group updates its block, and places another; the dialog replaces a block's layout", {
      menu: update === "Update “Filter”…" && again === "Place Another “Filter”",
      filled: filled.title === "Update Design Block" && filled.name === "Filter" && filled.ok === "Replace" && /replaces its layout and keeps its schematic/.test(filled.says),
      his: same(his, ["a quieter input filter", true, true]),
      placed,
      converged: both,
      fromDialog: fromDialog === "Filter",
    }, { update, again, filled, his, fromDialog });
  }

  if (runs("U1")) {
    await mode(alice, "sch");
    await ev(alice, () => window.sharedcopper.project.updatePcb.show());
    const sw = (label) => alice.page.locator("#sch-update-pcb [role=switch]", { hasText: label });
    const layouts = sw("Apply design block layouts to new groups");
    const off = await layouts.isDisabled();
    await sw("Group footprints based on symbol group").click();
    const on = !(await layouts.isDisabled());
    await layouts.click();
    const asked = await ev(alice, () => window.sharedcopper.project.updatePcb.options());
    await shot(alice, "u1-options");
    await sw("Group footprints based on symbol group").click();
    const none = await ev(alice, () => window.sharedcopper.project.updatePcb.options());
    await ev(alice, () => window.sharedcopper.project.updatePcb.hide());
    step("U1 Update PCB: layouts for new groups, only when groups come along", {
      off,
      on,
      asked: asked.transferGroups === true && asked.applyBlockLayouts === true,
      none: none.transferGroups === false && none.applyBlockLayouts === false && (await layouts.isDisabled()),
    }, { asked, none });
  }

  if (runs("D1")) {
    await mode(alice, "sch");
    await openSheetChooser(alice);
    await chooser(alice, "sheet");
    await button(alice, CHOOSER.sheet, "Edit Details…");
    await opened(alice, "#block-details");
    await field(alice, "#block-details", "Name").first().fill("Input stage");
    await button(alice, "#block-details", "Save");
    await gone(alice, "#block-details");
    const renamed = await until(async () => (await blocks(bob))["Blocks:Input stage"]);
    const c = await chooser(alice, "sheet");
    const old = (await blocks(bob))["Blocks:Filter"];
    await button(alice, CHOOSER.sheet, "Delete…");
    await shot(alice, "d1-delete");
    const asks = await alice.page.locator(`${CHOOSER.sheet} .dlg-confirm`).innerText();
    await alice.page.click(`${CHOOSER.sheet} .dlg-confirm button:text-is("Delete")`);
    const deleted = await until(async () => Object.keys(await blocks(bob)).length === 0);
    const after = await chooser(alice, "sheet");
    await button(alice, CHOOSER.sheet, "Cancel");
    step("D1 a block renamed, then deleted once asked", {
      renamed: !!renamed && !old && c.picked === "Blocks:Input stage" && c.drawn === c.picked,
      asks: /Delete Blocks:Input stage\?/.test(asks),
      deleted: deleted === true && !after.ids.length,
      placedStays: (await sheetLinks(alice)).length > 0,
    }, { renamed, old, c, asks });
  }

  if (runs("D2")) {
    await mode(alice, "sch");
    await ev(alice, () => window.sharedcopper.project.tools.select([]));
    await openSheetChooser(alice);
    await button(alice, CHOOSER.sheet, "Save as Design Block…");
    await opened(alice, SAVE);
    // The sheet has sheets in it: KiCad has no blocks of those
    const refused = await until(() => alice.page.locator(`${SAVE} .dlg-error`).textContent());
    await button(alice, SAVE, "Cancel");
    await gone(alice, SAVE);
    const one = (await items(alice, "SCH_SYMBOL")).slice(2, 4);
    await ev(alice, (k) => window.sharedcopper.project.showAndSelect(k), one);
    await alice.page.click('#sch-props [data-action="saveDesignBlock"]');
    await opened(alice, SAVE);
    await field(alice, SAVE, "Name").first().fill("Mine");
    await alice.page.locator(`${SAVE} [role=option]`).last().click();
    await field(alice, SAVE, "Library name").fill("Own");
    await alice.page.click(`${SAVE} [role=radio][data-value=user]`);
    await alice.page.click(`${SAVE} button[type=submit]`);
    await gone(alice, SAVE);
    const hers = await until(async () => (await blocks(alice))["Own:Mine"]);
    step("D2 a block of Alice's own isn't Bob's; a sheet with sheets in it is refused", {
      refused: !!refused,
      hers: !!hers,
      his: !(await blocks(bob))["Own:Mine"],
      notInProject: !(await api("")).files.some((f) => f.path.includes("Own.kicad_blocks")),
    }, { refused, hers });
  }

  if (runs("P1")) {
    const phone = await openProject("Alice", { context: { viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true } });
    await mode(phone, "sch");
    await phone.page.locator('#sch-draw [data-action="designBlock"]').scrollIntoViewIfNeeded();
    await openSheetChooser(phone);
    await chooser(phone, "sheet");
    const place = await fits(phone, CHOOSER.sheet);
    await shot(phone, "p1-place");
    await button(phone, CHOOSER.sheet, "Save as Design Block…");
    await opened(phone, SAVE);
    const save = await fits(phone, SAVE);
    await shot(phone, "p1-save");
    step("P1 phone width: both dialogs fit", { place, save });
    await phone.ctx.close();
  }
  step("no page broke", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
