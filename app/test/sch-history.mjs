// SPDX-License-Identifier: AGPL-3.0-or-later
// The schematic's History (plans/history-everywhere.md; app/src/schematic/history.ts, app/src/collab/history-dock.ts), with
// Alice and Bob on KiCad's complex_hierarchy demo: a root sheet, and one file that two of its sheets show.
//   H1  the dock's one History section holds the history of the canvas on screen; side by side, a switch picks
//   H2  the list says who changed what, settings by their name; a version takes the place of the live sheets, all of them to
//       move through; nothing can be edited there, and what Bob does meanwhile waits outside
//   H3  Escape: the live schematic again, with its tools
//   H4  compared with live: the changes are drawn, counted in the Sheets panel, listed by sheet, and a press on one goes to it;
//       Zoom to changes goes from sheet to sheet
//   H5  Restore selection from the sheet's menu: that symbol only, for both pages, then ERC; Ctrl+Z takes it back
//   H6  a version restored for everyone; one version's changes reverted
//   H7  a sheet that a version has and the live schematic doesn't, and the other way round
//   H8  a project without a board has the section too, folded until it's opened, and remembers that
//   H9  a viewer can look at versions and go from sheet to sheet
//   H10 one symbol's history, from the sheet's menu: what each version did to it; a version of it restored alone
//   H11 the same of a footprint on the board
//   H12 a copy of the project from a version: its sheets as they were, and the board as it was then
// Usage: as library-editor.mjs
import { testAccount } from "../../server/test/test-org.ts";
import { base, context, crashed, createDemo, createProject, dataDir, ev, finish, out, pageErrors, renderer, runs, site, sleep, step, until, viewer, watch } from "./library-harness.mjs";
import { join } from "node:path";

const MM = 1e6;

async function open(name, o = {}) {
  const ctx = o.ctx ?? (await context(name, o));
  const p = watch(name, await ctx.newPage());
  p.ctx = ctx;
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=${o.view ?? "sch"}`);
  await p.page.waitForFunction(() => window.sharedcopper?.project?.session?.connected && window.sharedcopper.project.history, null, { timeout: 180000 });
  await ev(p, () => window.sharedcopper.views.set("sch"));
  return p;
}
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });

/** The schematic's history as @a p's page shows it. */
const state = (p) =>
  ev(p, () => {
    const { project, collab } = window.sharedcopper;
    const { history, pane, session } = project;
    const text = (el) => el.textContent.replaceAll("\u00a0", " ");
    const body = document.getElementById("sch-history-body");
    const bar = document.querySelector("#sch-canvas .history-bar");
    return {
      seq: session.serverSeq,
      previewing: history.previewing,
      active: history.active,
      live: history.subject.shown === history.subject.live,
      section: getComputedStyle(document.getElementById("history-panel")).display !== "none",
      folded: document.getElementById("history-panel").classList.contains("collapsed"),
      holds: [!document.getElementById("history-body").hidden && !!collab && "board", !!body && !body.hidden && "sch"].filter(Boolean).join(),
      choice: !document.querySelector(".history-of").hidden,
      rows: [...body.querySelectorAll(".history-list > li > .history-row-line .history-row")].map((r) => ({
        seq: Number(r.dataset.seq),
        author: text(r.querySelector(".history-author")),
        summary: text(r.querySelector(".history-summary")),
      })),
      bar: bar && !bar.hidden ? text(bar) : "",
      sheets: pane.sheets.map((s) => s.name || s.file),
      sheet: pane.current?.path,
      file: pane.current?.file,
      marks: Object.fromEntries([...document.querySelectorAll("#sheet-tree .sheet-item")].filter((r) => r.querySelector(".sheet-marks")).map((r) => [text(r.querySelector(".sheet-name")), text(r.querySelector(".sheet-marks"))])),
      places: [...body.querySelectorAll(".history-changes h4")].filter((h) => h.nextElementSibling?.classList.contains("history-places")).map((h) => [text(h), [...h.nextElementSibling.querySelectorAll("li")].map(text)]),
      counts: [...body.querySelectorAll(".history-counts li")].map(text),
      report: body.querySelector(".history-report") ? text(body.querySelector(".history-report")) : "",
      diff: history.lastDiff,
      viewport: pane.viewport(),
      locked: session.locked,
    };
  });
const press = (p, label) => p.page.click(`#sch-canvas .history-bar button:text-is("${label}")`);
const settled = async (p) => {
  await ev(p, () => window.sharedcopper.project.session.settled(20000));
  await sleep(150);
};
/** Both pages have everything. */
const together = async () => {
  await Promise.all([settled(alice), settled(bob)]);
  await until(async () => (await state(alice)).seq === (await state(bob)).seq, 10000);
};
/** Symbol @a ref on the live schematic of @a p's page. */
const symbol = (p, ref) =>
  ev(
    p,
    async (ref) => {
      const { project } = window.sharedcopper;
      const { items } = await project.items().then((items) => ({ items }));
      const [found] = await project.findSymbols([ref]);
      const item = found && items.find((i) => i.kiid === found.uuid);
      return item ? { kiid: item.kiid, x: item.x, y: item.y, path: found.path, file: item.parent } : null;
    },
    ref,
  );
const move = (p, kiid, dx, dy) => ev(p, ([kiid, dx, dy]) => window.sharedcopper.project.move([kiid], dx, dy).then((r) => r.ok), [kiid, dx, dy]);
const show = (p, path) => ev(p, (path) => window.sharedcopper.project.showSheet(path), path);
const picture = (p) => ev(p, async () => {
  const { rgba } = await window.sharedcopper.project.snapshot();
  const h = await crypto.subtle.digest("SHA-256", rgba);
  return [...new Uint8Array(h)].slice(0, 8).join();
});
const openSection = async (p) => {
  if ((await state(p)).folded) await p.page.click("#history-panel .panel-toggle");
  await until(async () => (await state(p)).rows.length > 0, 10000);
};
const row = (p, seq) => p.page.click(`#sch-history-body .history-row[data-seq="${seq}"]`);
const versionShown = (p, seq) => until(async () => {
  const s = await state(p);
  return s.previewing === seq && !s.live && s.bar.includes("Viewing");
}, 20000);
const liveAgain = (p) => until(async () => {
  const s = await state(p);
  return !s.active && s.live && !s.locked;
}, 20000);
const planShown = (p) => until(async () => ev(p, () => !!window.sharedcopper.project.history.planView?.board), 20000);

let alice;
let bob;
try {
  await createProject("libs/None.kicad_sym", { "libs/None.kicad_sym": '(kicad_symbol_lib (version 20251024) (generator "kicad_symbol_editor") (generator_version "10.0"))\n' }, "");
  [alice, bob] = await Promise.all([open("Alice"), open("Bob")]);
  const start = await state(alice);
  const root = start.sheet;
  const [subA, subB] = await ev(alice, () => window.sharedcopper.project.sheets().filter((s) => s.depth === 1).map((s) => s.path));

  if (runs("H1")) {
    const mode = async (m) => {
      await ev(alice, (m) => window.sharedcopper.views.set(m), m);
      return state(alice);
    };
    const sch = await mode("sch");
    await openSection(alice);
    const opened = await state(alice);
    await shot(alice, "h1-sch");
    const board = await mode("board");
    const split = await mode("split");
    await alice.page.click('.history-of [data-value="sch"]');
    const picked = await state(alice);
    await shot(alice, "h1-split");
    const three = await mode("board");
    const back = await mode("sch");
    step(
      "H1 one section, of the canvas on screen",
      {
        "folded at first": sch.section && sch.folded,
        "the schematic's": sch.holds === "sch" && !sch.choice && opened.rows.length === 1 && opened.rows[0].seq === 0,
        "the board's": board.holds === "board" && !board.choice,
        "side by side: a switch": split.choice && split.holds === "board" && picked.holds === "sch",
        "again": three.holds === "board" && back.holds === "sch" && !back.choice,
      },
      { sch, opened: opened.rows, board: board.holds, split: split.holds, picked: picked.holds, three: three.holds, back: back.holds },
    );
  } else await openSection(alice);

  // The changes: Alice moves one on the root, Bob another on the sheet that is there twice, and a net class gets a new name
  const refs = await ev(alice, async () => {
    const { project } = window.sharedcopper;
    const found = await project.findSymbols(["C1", "R1", "Q1", "D1", "U1", "P1"].flatMap((r) => [r, `${r}01`]).concat("C201", "R201", "Q201"));
    return found.map((s) => [s.ref, s.path]);
  });
  const onRoot = refs.find(([, path]) => path === root)?.[0];
  const onSub = refs.find(([, path]) => path === subA)?.[0];
  const top = await symbol(alice, onRoot);
  const sub = await symbol(bob, onSub);
  if (!top || !sub) throw new Error(`no symbols to change: ${JSON.stringify(refs)}`);
  await move(alice, top.kiid, 5.08 * MM, 0);
  await together();
  const v1 = (await state(alice)).seq;
  await move(bob, sub.kiid, 0, 5.08 * MM);
  await together();
  const v2 = (await state(alice)).seq;
  const renamed = await ev(alice, () => window.sharedcopper.project.session.edit(() => window.sharedcopper.client.request("sharedcopper.schsetup.v1.Set", { kiid: "erc-severities", changes: { "/rule_severities/pin_not_connected": "warning" } })).then((r) => ({ ok: r.ok, error: r.error })));
  await together();
  const v3 = (await state(alice)).seq;
  const moved = { top: await symbol(alice, onRoot), sub: await symbol(alice, onSub) };

  if (runs("H2|H3")) {
    await show(alice, root);
    const live = await picture(alice);
    const before = await state(alice);
    await row(alice, 0);
    await versionShown(alice, 0);
    await sleep(300);
    const shown = await state(alice);
    const then = await picture(alice);
    await shot(alice, "h2");
    const refused = await ev(alice, (kiid) => window.sharedcopper.project.session.edit(() => window.sharedcopper.client.request("sharedcopper.schedit.v1.SetProps", { kiid, values: {} })), top.kiid);
    // Keys: nothing is moved or deleted, but Page Down goes to the next sheet
    await alice.page.locator("#sch-canvas").click({ position: { x: 300, y: 300 } });
    for (const k of ["Delete", "m", "w", "PageDown"]) await alice.page.keyboard.press(k);
    await until(async () => (await state(alice)).sheet !== root, 5000);
    await sleep(300);
    const next = await state(alice);
    const subThen = await picture(alice);
    // Bob goes on meanwhile
    await move(bob, sub.kiid, 2.54 * MM, 0);
    await settled(bob);
    await until(async () => (await state(alice)).seq === v3 + 1, 10000);
    await sleep(300);
    const during = await state(alice);
    const stays = await picture(alice);
    step(
      "H2 a version in place of the live sheets",
      {
        "who changed what": before.rows.find((r) => r.seq === v2)?.author === "Bob" && before.rows.find((r) => r.seq === v1)?.author === "Alice" && before.rows.length === 4,
        "a setting by its name": renamed.ok && /ERC|severit/i.test(before.rows.find((r) => r.seq === v3)?.summary ?? ""),
        "drawn": then !== live && shown.previewing === 0 && shown.sheet === root,
        "says so": /Viewing version 0 \(read-only, only you see this\)/.test(shown.bar),
        "nothing edits": !refused.ok && /You're viewing version 0\. Go back to live to edit\./.test(refused.error) && next.seq === v3,
        "from sheet to sheet": next.sheet === subA && next.sheets.length === before.sheets.length,
        "Bob's edit waits outside": during.rows[0].seq === v3 + 1 && stays === subThen,
      },
      { renamed, before, shown, refused, next, during: during.rows[0] },
    );

    await alice.page.keyboard.press("Escape");
    const back = await liveAgain(alice);
    await settled(alice);
    const s = await state(alice);
    const liveSub = await picture(alice);
    const now = await symbol(alice, onSub);
    // And its tools: a click selects, M moves
    const ok = await move(alice, sub.kiid, -2.54 * MM, 0);
    await settled(alice);
    const after = await symbol(alice, onSub);
    step(
      "H3 back to live",
      {
        "with Escape": !!back && s.bar === "" && s.sheet === subA,
        "Bob's edit is there": liveSub !== subThen && now.x === moved.sub.x + 2.54 * MM,
        "the tools work": ok && after.x === moved.sub.x,
      },
      { s, now, after },
    );
    await together();
  }

  if (runs("H4")) {
    await show(alice, subB);
    await row(alice, 0);
    await versionShown(alice, 0);
    await press(alice, "Compare with live");
    await planShown(alice);
    await sleep(400);
    const c = await state(alice);
    await shot(alice, "h4");
    await press(alice, "Zoom to changes");
    await sleep(400);
    const z1 = await state(alice);
    await press(alice, "Zoom to changes");
    await until(async () => (await state(alice)).sheet !== z1.sheet, 5000);
    await sleep(400);
    const z2 = await state(alice);
    await shot(alice, "h4-zoomed");
    const place = c.places.find(([, items]) => items.includes(onRoot));
    await show(alice, subA);
    await alice.page.click(`#sch-history-body .history-place:text-is("${onRoot}")`);
    await until(async () => (await state(alice)).sheet === root, 5000);
    await sleep(300);
    const went = await state(alice);
    const files = new Set([c.sheet, z1.sheet, z2.sheet]);
    await alice.page.keyboard.press("Escape");
    await liveAgain(alice);
    const gone = await state(alice);
    step(
      "H4 the changes, sheet by sheet",
      {
        "drawn": c.diff?.shapes > 0 && c.live && /Changes from version 0 to live/.test(c.bar),
        "counted in the Sheets panel": Object.keys(c.marks).length === 3 && Object.values(c.marks).every((n) => Number(n) >= 1),
        "listed by sheet": !!place && c.places.some(([h, items]) => /and 1 more sheet using this file/.test(h) && items.length >= 1) && c.places.some(([h]) => h === "Settings"),
        "zoomed, then the next sheet": z1.viewport.nmPerCssPixel < c.viewport.nmPerCssPixel && files.size >= 2,
        "a press goes there": went.sheet === root && Math.abs(went.viewport.cx - (top.x + moved.top.x) / 2) < 20 * MM,
        "and it's over": Object.keys(gone.marks).length === 0 && !gone.places.length,
      },
      { c, z1: [z1.sheet, z1.viewport], z2: [z2.sheet, z2.viewport], went: went.viewport, top, moved },
    );
  }

  if (runs("H5")) {
    await show(alice, root);
    const at = await ev(alice, async (kiid) => {
      const { project } = window.sharedcopper;
      const p = await project.showAndSelect([kiid]);
      return project.toClient(p.x, p.y);
    }, top.kiid);
    await alice.page.mouse.click(at.x, at.y, { button: "right" });
    await alice.page.click('.popup-menu [role=menuitem]:has-text("Restore Selection to Version…")');
    const asked = await alice.page.textContent("#status");
    await row(alice, 0);
    await planShown(alice);
    await sleep(300);
    const plan = await state(alice);
    await shot(alice, "h5-plan");
    await press(alice, "Restore for everyone");
    await liveAgain(alice);
    await until(async () => /ERC/.test((await state(alice)).report) && !/Running/.test((await state(alice)).report), 60000);
    const done = await state(alice);
    await shot(alice, "h5-report");
    await together();
    const [mine, theirs, other] = [await symbol(alice, onRoot), await symbol(bob, onRoot), await symbol(bob, onSub)];
    await ev(alice, () => window.sharedcopper.project.session.undo());
    await together();
    const undone = await symbol(bob, onRoot);
    step(
      "H5 one symbol goes back",
      {
        "asked which version": /Pick a version in History/.test(asked),
        "only it": plan.counts.join() === "Added: 0,Removed: 0,Changed: 1" && /Restore 1 selected item to version 0\?/.test(plan.bar),
        "for both": mine.x === top.x && theirs.x === top.x && other.y === moved.sub.y,
        "in the list": /Restored a selection to version 0/.test(done.rows[0].summary),
        "ERC after it": /^ERC — /.test(done.report) && /violation/.test(done.report),
        "undone": undone.x === moved.top.x,
      },
      { asked, plan: [plan.counts, plan.bar], done: [done.report, done.rows[0]], mine, theirs, top, moved },
    );
    if (done.report) await alice.page.click('#sch-history-body .history-report button:text-is("Dismiss")');
  }

  if (runs("H6")) {
    await row(alice, 0);
    await versionShown(alice, 0);
    await press(alice, "Restore");
    const question = (await state(alice)).bar;
    await press(alice, "Restore for everyone");
    await liveAgain(alice);
    await together();
    const all = [await symbol(bob, onRoot), await symbol(bob, onSub)];
    const restored = (await state(bob)).seq;
    // Take that back as a revert of the restore, from its menu
    await alice.page.click(`#sch-history-body [data-focus="menu-${restored}"]`);
    await alice.page.click('.popup-menu [role=menuitem]:has-text("Revert")');
    await planShown(alice);
    await press(alice, "Revert for everyone");
    await liveAgain(alice);
    await together();
    const again = [await symbol(bob, onRoot), await symbol(bob, onSub)];
    step(
      "H6 restored for everyone, and reverted",
      {
        "asks": /Replace the live schematic with version 0 for everyone\?/.test(question),
        "as it was": all[0].x === top.x && all[1].y === sub.y,
        "and back": again[0].x === moved.top.x && again[1].y === moved.sub.y,
      },
      { question, all, again, top, sub, moved },
    );
  }

  if (runs("H7")) {
    // Bob deletes one of the two sheets that show the same file; Alice is on it, in a version that has it
    const v = (await state(alice)).seq;
    const kiid = subB.split("/").filter(Boolean).at(-1);
    await show(alice, subB);
    await row(alice, v);
    await versionShown(alice, v);
    await ev(bob, (kiid) => window.sharedcopper.project.remove([kiid]), kiid);
    await settled(bob);
    await until(async () => (await state(alice)).seq > v, 10000);
    await sleep(500);
    const during = await state(alice);
    await press(alice, "Compare with live");
    await planShown(alice);
    await sleep(400);
    const compared = await state(alice);
    await shot(alice, "h7");
    await alice.page.keyboard.press("Escape");
    await liveAgain(alice);
    const back = await state(alice);
    // (Back to that version from the live sheets, and to live again)
    await row(alice, v);
    await versionShown(alice, v);
    // (Its sheets come a moment after its bar)
    await until(async () => (await state(alice)).sheets.length === start.sheets.length, 5000);
    const has = await state(alice);
    await alice.page.keyboard.press("Escape");
    await liveAgain(alice);
    await ev(bob, () => window.sharedcopper.project.session.undo());
    await together();
    await until(async () => (await state(alice)).sheets.length === start.sheets.length, 5000);
    step(
      "H7 a sheet that is gone",
      {
        "the version keeps it": during.sheet === subB && during.sheets.length === start.sheets.length,
        "live is without it": compared.sheet === root && compared.sheets.length === start.sheets.length - 1 && compared.diff.shapes > 0,
        "back": back.sheet === root && back.sheets.length === start.sheets.length - 1,
        "there again": has.sheets.length === start.sheets.length,
      },
      { during: [during.sheet, during.sheets], compared: [compared.sheet, compared.sheets, compared.diff, compared.places], back: back.sheets, has: has.sheets },
    );
  }

  if (runs("H10")) {
    await show(alice, root);
    await show(bob, root);
    const setValue = (p, value) =>
      ev(p, ([kiid, value]) => window.sharedcopper.project.session.edit(() => window.sharedcopper.client.request("sharedcopper.schedit.v1.SetProps", { kiid, values: { Value: value } })).then((r) => r.ok), [top.kiid, value]);
    const from = (await state(alice)).seq;
    const was = await symbol(alice, onRoot);
    await setValue(bob, "22k");
    await together();
    await setValue(alice, "33k");
    await together();
    const at = await ev(alice, async (kiid) => {
      const { project } = window.sharedcopper;
      const p = await project.showAndSelect([kiid]);
      return project.toClient(p.x, p.y);
    }, top.kiid);
    await alice.page.mouse.click(at.x, at.y, { button: "right" });
    await alice.page.click('.popup-menu [role=menuitem]:has-text("Show History")');
    const said = (p) => ev(p, () => [...document.querySelectorAll("#sch-history-body .history-summary")].map((e) => e.textContent));
    const heading = (p) => ev(p, () => document.querySelector("#sch-history-body .history-only h3")?.textContent ?? "");
    await until(async () => (await said(alice)).length > 2 && (await heading(alice)).includes(onRoot), 10000);
    const listed = await state(alice);
    const texts = await said(alice);
    await shot(alice, "h10");
    // Someone changes it again, and something else
    await move(bob, sub.kiid, 0, 2.54 * MM);
    await setValue(bob, "44k");
    await together();
    await until(async () => (await said(alice)).length > texts.length, 5000);
    const more = await said(alice);
    // Back to Bob's first value: only this symbol
    await row(alice, from + 1);
    await versionShown(alice, from + 1);
    const bar = (await state(alice)).bar;
    await press(alice, `Restore ${onRoot}…`);
    await planShown(alice);
    await sleep(300);
    const plan = await state(alice);
    await shot(alice, "h10-plan");
    await press(alice, "Restore for everyone");
    await liveAgain(alice);
    await together();
    await until(async () => (await said(alice)).length > more.length, 5000);
    const last = await said(alice);
    const now = await symbol(bob, onRoot);
    await alice.page.click('#sch-history-body button:text-is("Show full history")');
    const all = await state(alice);
    step(
      "H10 one symbol's history",
      {
        "named": listed.rows.length === texts.length && listed.rows[0].seq === from + 2 && listed.rows.at(-1).seq === 0,
        "what each did to it": texts[0] === "Value: 22k → 33k" && / → 22k$/.test(texts[1]) && texts.at(-2) === "Moved",
        "follows": more.length === texts.length + 1 && more[0] === "Value: 33k → 44k",
        "restores it alone": bar.includes(`Restore ${onRoot}…`) && plan.bar.includes(`Restore ${onRoot} to version ${from + 1}`) && plan.counts.some((c) => c === "Changed: 1") && now.x === was.x,
        "and says so": last[0].startsWith(`Restored a selection to version ${from + 1}`) && last[0].endsWith("Value: 44k → 22k"),
        "all again": all.rows.length > last.length - 1 && !(await heading(alice)),
      },
      { from, texts, more, last, bar, plan: [plan.bar, plan.counts], rows: listed.rows.map((r) => r.seq) },
    );
  }

  if (runs("H11")) {
    // The board's, from a pad of a footprint
    await ev(alice, () => window.sharedcopper.views.set("board"));
    const fp = await ev(alice, async () => {
      const { client, collab } = window.sharedcopper;
      const set = (kiid, values) => collab.session.edit(() => client.request("sharedcopper.edit.v1.SetProps", { kiid, values }));
      const fp = (await collab.list("FOOTPRINT")).find((i) => i.ref && !i.locked);
      await set(fp.kiid, { Locked: true });
      await set(fp.kiid, { Locked: false, Value: "Other" });
      await collab.session.settled(10000);
      return { kiid: fp.kiid, ref: fp.ref };
    });
    const said = () => ev(alice, () => [...document.querySelectorAll("#history-body .history-summary")].map((e) => e.textContent));
    await ev(alice, (kiid) => window.sharedcopper.collab.tool.select([kiid]), fp.kiid);
    await until(async () => ev(alice, () => window.sharedcopper.collab.tool.selectedItems.length === 1), 5000);
    const at = await ev(alice, async (kiid) => {
      const { collab } = window.sharedcopper;
      const [x, y, w, h] = collab.tool.selectedItems[0].bbox;
      const r = document.getElementById("stage").getBoundingClientRect();
      const nm = Math.max(w, h) / 300;
      await collab.view.setViewport(x + w / 2 - (r.width / 2) * nm, y + h / 2 - (r.height / 2) * nm, nm);
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, selected: collab.tool.selection, kiid };
    }, fp.kiid);
    await alice.page.mouse.click(at.x, at.y, { button: "right" });
    await alice.page.click('.popup-menu [role=menuitem]:has-text("Show History")');
    await until(async () => (await said()).length === 3, 10000);
    const texts = await said();
    const heading = await ev(alice, () => document.querySelector("#history-body .history-only h3")?.textContent);
    await shot(alice, "h11");
    step("H11 a footprint's history", { "named": heading === `History of ${fp.ref}`, "what each did": /^Unlocked; Value: .* → Other$/.test(texts[0]) && texts[1] === "Locked" }, { heading, texts, at });
    await ev(alice, () => window.sharedcopper.views.set("sch"));
  }

  if (runs("H12")) {
    // The schematic at its first change: the board didn't change until later
    await ev(alice, () => window.sharedcopper.views.set("sch"));
    const part = await ev(alice, async () => {
      const { client, collab } = window.sharedcopper;
      const fp = (await collab.list("FOOTPRINT")).find((i) => i.ref && !i.locked);
      await collab.session.edit(() => client.request("sharedcopper.edit.v1.SetProps", { kiid: fp.kiid, values: { Value: "Later" } }));
      await collab.session.settled(10000);
      return { ref: fp.ref, value: (await collab.footprintInfo(fp.ref)).value };
    });
    const was = await alice.page.evaluate(async ([v, id]) => (await fetch(`/api/projects/${id}/schematic/history/${v}/document`)).json(), [v1, site.projectId]);
    const { page } = alice;
    await page.click(`#sch-history-body .history-row-line:has([data-seq="${v1}"]) .history-row-menu`, { timeout: 3000 }).catch(async () => {
      // (Changes one after the other are one row)
      await page.locator("#sch-history-body .history-expand").last().click();
      await page.click(`#sch-history-body .history-row-line:has([data-seq="${v1}"]) .history-row-menu`);
    });
    await Promise.all([page.waitForURL((u) => u.pathname === "/new", { timeout: 30000 }), page.click('.popup-menu [role=menuitem]:has-text("Make a copy from this version")')]);
    await page.waitForFunction(() => document.getElementById("name").value !== "", null, { timeout: 20000 });
    const about = await page.evaluate(() => document.getElementById("copy-about").textContent);
    await page.screenshot({ path: join(out, "h12-new.png") });
    await page.fill("#name", "From one");
    await Promise.all([page.waitForURL((u) => u.pathname !== "/new", { timeout: 60000 }), page.click("#submit")]);
    await page.waitForFunction(() => window.sharedcopper?.project?.session?.connected && window.sharedcopper?.collab?.session?.connected, null, { timeout: 90000 });
    const copy = await page.evaluate(async (ref) => {
      const { project, collab } = window.sharedcopper;
      const id = (await (await fetch(`/api/repos${location.pathname}`)).json()).projects[0].id;
      return {
        sheets: await (await fetch(`/api/projects/${id}/schematic/history/0/document`)).json(),
        seqs: [project.session.serverSeq, collab.session.serverSeq],
        value: (await collab.footprintInfo(ref)).value,
      };
    }, part.ref);
    const same = (files, name) => Object.entries(files).filter(([p]) => p.endsWith(".kicad_sch")).map(([p, t]) => [p.replace(name, "X"), t.replaceAll(`(project "${name}"`, '(project "X"')]).sort();
    const [a, b] = [same(was, "complex_hierarchy"), same(copy.sheets, "From one")];
    const missing = await page.evaluate(async (path) => (await fetch("/api/projects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ copy: path, name: "No", at: { doc: "schematic", seq: 9999 } }) })).status, site.projectUrl.slice(1));
    step(
      "H12 a copy from a version",
      { "says which": new RegExp(`the schematic at version ${v1} and the board at version 0`).test(about), "the sheets as they were": a.length === 2 && JSON.stringify(a) === JSON.stringify(b), "its own history": copy.seqs.join() === "0,0", "the board as it was": part.value === "Later" && !!copy.value && copy.value !== "Later", "no such version": missing === 404 },
      { about, copy: { ...copy, sheets: Object.keys(copy.sheets) }, sizes: [a, b].map((x) => x.map(([p, t]) => [p, t.length])), missing },
    );
    await page.goto(`${base}${site.projectUrl}?name=Alice&renderer=${renderer}&view=sch`);
    await page.waitForFunction(() => window.sharedcopper?.project?.session?.connected, null, { timeout: 60000 });
  }

  if (runs("H9")) {
    const account = testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" });
    const vera = await open("Vera", { ctx: await viewer(account) });
    await openSection(vera);
    await vera.page.keyboard.press("PageDown");
    const turned = await until(async () => (await state(vera)).sheet !== root, 5000);
    await row(vera, 0);
    await versionShown(vera, 0);
    await vera.page.locator("#sch-canvas").click({ position: { x: 300, y: 300 } });
    await vera.page.keyboard.press("PageDown");
    await sleep(500);
    const v = await state(vera);
    await vera.page.keyboard.press("Escape");
    await until(async () => !(await state(vera)).active, 10000);
    const back = await state(vera);
    step("H9 a viewer looks", { "from sheet to sheet": !!turned && v.sheet === subB, "a version": v.previewing === 0 && !v.live, "back": back.live && back.locked }, { v: [v.sheet, v.bar], back: [back.live, back.locked] });
    await vera.page.close();
  }

  if (runs("H8")) {
    await alice.page.close();
    await bob.page.close();
    await createDemo("complex_hierarchy", { "complex_hierarchy.kicad_pcb": null });
    const carol = await open("Carol");
    const first = await state(carol);
    await openSection(carol);
    const opened = await state(carol);
    await shot(carol, "h8");
    await sleep(1500);
    await carol.page.reload();
    await carol.page.waitForFunction(() => window.sharedcopper?.project?.history?.versions.length > 0, null, { timeout: 60000 }).catch(() => undefined);
    const again = await state(carol);
    step(
      "H8 without a board",
      { "folded": first.section && first.folded && first.holds === "sch", "opens": !opened.folded && opened.rows.length === 1, "stays open": !again.folded && again.rows.length === 1 },
      { first: [first.section, first.folded, first.holds], opened: opened.rows, again: [again.folded, again.rows] },
    );
  }
  if (pageErrors.length) step("no page errors", { none: false }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
