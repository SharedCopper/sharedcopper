// SPDX-License-Identifier: AGPL-3.0-or-later
// The fields tables of a symbol library and a footprint library (app/src/library/fields-source.ts, on app/src/fields/panel.ts;
// core-harness/src/lib_fields_table.h) with the document server (data dir) and headless pages: Alice and Bob in one library,
// Vera who may only view. The project is KiCad's complex_hierarchy demo, which has a footprint library, with a symbol library
// of the test's added.
//   T1  the button opens the table beside the canvas: a row per symbol, KiCad's columns, nothing of a design's (DNP, jobsets)
//   T2  typing in a cell replaces it, Delete empties it, and neither reaches the drawing; Apply is one edit, and Bob has it
//   T3  a row shows its symbol on the canvas
//   T4  a derived symbol's cell has its parent's value, its own, and its parent's again; its flags are its parent's
//   T5  Related Symbols Only is the shown symbol's family, and follows it
//   T6  a new field while Bob changes a value: both stay; one undo takes the field away
//   T7  a preset is the user's: in Alice's other browser, not in Bob's
//   T8  the table as a file
//   T9  Vera, and one of KiCad's libraries: to look at, with nothing to apply
//   F1  a footprint library: edits of the footprint on the canvas and of others, one undo
//   F2  on a phone the panel fits, and a tap edits a cell
//
//   node library-fields.mjs (the arguments of library-editor.mjs) [--only <regex>]
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { testAccount } from "../../server/test/test-org.ts";
import { context, converge, crashed, createProject, dataDir, ev, finish, openLibrary, out, pageErrors, runs, settled, shown, site, step, until, viewer } from "./library-harness.mjs";

const LIBRARY = "libs/Parts.kicad_sym";
const effects = "(effects (font (size 1.27 1.27)))";
const hidden = "(effects (font (size 1.27 1.27)) (hide yes))";
const fields = (name, datasheet) =>
  `(property "Reference" "U" (at 0 7.62 0) ${effects}) (property "Value" "${name}" (at 0 -7.62 0) ${effects}) (property "Footprint" "" (at 0 0 0) ${hidden})
    (property "Datasheet" "${datasheet}" (at 0 0 0) ${hidden}) (property "Description" "the ${name}" (at 0 0 0) ${hidden})`;
const body = (name) =>
  `(symbol "${name}_1_1" (rectangle (start -5.08 5.08) (end 5.08 -5.08) (stroke (width 0.254) (type default)) (fill (type background))) (pin input line (at -7.62 0 0) (length 2.54) (name "A" ${effects}) (number "1" ${effects})))`;
const whole = (name) => `(symbol "${name}" (exclude_from_sim no) (in_bom yes) (on_board yes) ${fields(name, "")} ${body(name)} (embedded_fonts no))`;
const NAMES = ["Amp", "Buffer", "Clock", "Driver"];
const TEXT = `(kicad_symbol_lib (version 20241209) (generator "kicad_symbol_editor") (generator_version "9.0")\n  ${[
  ...NAMES.map(whole),
  `(symbol "Amp_LowNoise" (extends "Amp") ${fields("Amp_LowNoise", "")} (embedded_fonts no))`,
].join("\n  ")}\n)\n`;
const TABLE = `(sym_lib_table (version 7)\n  (lib (name "Parts") (type "KiCad") (uri "\${KIPRJMOD}/${LIBRARY}") (options "") (descr ""))\n)\n`;

// ---- The table, as a person has it
const panel = (p) => p.page.locator("#lib-fields");
const table = (p) => ev(p, () => window.sharedcopperLibrary.fields.table);
const col = (t, field) => t.columns.findIndex((c) => c.name === field);
const nameCol = (t) => t.columns.findIndex((c) => c.kind === "name");
const rowOf = (t, name) => t.rows.find((r) => r.cells[nameCol(t)] === name);
const value = async (p, name, field) => {
  const t = await table(p);
  return rowOf(t, name)?.cells[col(t, field)];
};
async function cell(p, name, field) {
  const t = await table(p);
  return panel(p).locator(`tr[data-keys="${rowOf(t, name).keys.join("|")}"] td[data-col="${col(t, field)}"]`);
}
async function show(p) {
  await p.page.click("#part-fields");
  await panel(p).locator(".ft-grid tbody tr").first().waitFor();
}
/** Type over a cell, as in a spreadsheet. */
async function type(p, name, field, text) {
  await (await cell(p, name, field)).click();
  await p.page.keyboard.type(text);
  await p.page.keyboard.press("Enter");
  return until(async () => (await value(p, name, field)) === text);
}
const button = (p, name) => panel(p).getByRole("button", { name, exact: true });
const apply = async (p) => {
  await button(p, "Apply").click();
  return until(async () => !(await table(p)).edited);
};
const undo = (p) => p.page.click("#undo");
const parts = (p) => ev(p, () => window.sharedcopperLibrary.editor.rows.map((r) => r.name));
const chips = (p) => panel(p).getByRole("radiogroup", { name: "View presets" }).getByRole("radio").allTextContents();
const saveOf = (p) =>
  ev(p, () => {
    const { session, client } = window.sharedcopperLibrary;
    return session.exclusive(async () => (await client.request(`sharedcopper.${location.pathname.includes("/symbols/") ? "sym" : "fp"}libdoc.v1.Save`, {})).save);
  });

let alice, bob;
try {
  await createProject(LIBRARY, { [LIBRARY]: TEXT, "sym-lib-table": TABLE }, "sharedcopper.symlibdoc.v1");
  site.libraryUrl = `${site.projectUrl}/-/symbols/${LIBRARY}`;
  alice = await openLibrary("Alice");
  bob = await openLibrary("Bob");

  {
    await show(alice);
    const t = await table(alice);
    const box = await panel(alice).boundingBox();
    const canvas = await alice.page.locator("#canvas").boundingBox();
    const text = await panel(alice).innerText();
    const [headers] = [await panel(alice).locator("thead th").allTextContents()];
    await alice.page.screenshot({ path: join(out, "t1.png") });
    step("T1 the table of a symbol library, beside the canvas", {
      "a row per symbol": t.rows.length === 5 && [...NAMES, "Amp_LowNoise"].every((n) => rowOf(t, n)),
      "KiCad's columns": ["Symbol Name", "Value", "Footprint", "Datasheet", "Keywords", "Exclude From BOM", "Power Symbol"].every((h) => headers.includes(h)),
      wide: box.width > 600 && canvas.width > 300,
      "nothing of a design's": !/DNP|jobset|References/i.test(text) && /Names/.test(text),
      "the name isn't a field to remove": (await panel(alice).locator('.ft-field[data-field="${SYMBOL_NAME}"]').getByRole("button").count()) === 0,
    }, { box, canvas, headers });
  }

  if (runs("T2")) {
    await show(bob);
    await (await cell(alice, "Amp", "Footprint")).scrollIntoViewIfNeeded();
    const typed = await type(alice, "Amp", "Footprint", "Package_SO:SOIC-8");
    const second = await type(alice, "Buffer", "${SYMBOL_KEYWORDS}", "rail to rail");
    await (await cell(alice, "Buffer", "Value")).click();
    await alice.page.keyboard.press("Delete");
    const emptied = await until(async () => (await value(alice, "Buffer", "Value")) === "");
    await type(alice, "Buffer", "Value", "BUF1");
    await (await cell(alice, "Clock", "${EXCLUDE_FROM_BOM}")).click();
    await until(async () => (await value(alice, "Clock", "${EXCLUDE_FROM_BOM}")) === "1");
    const before = await saveOf(bob);
    const waits = !(await value(bob, "Amp", "Footprint"));
    await apply(alice);
    const there = await until(async () => (await value(bob, "Amp", "Footprint")) === "Package_SO:SOIC-8" && (await value(bob, "Clock", "${EXCLUDE_FROM_BOM}")) === "1" && (await value(bob, "Buffer", "Value")) === "BUF1");
    const same = await converge([alice, bob]);
    const all = (await parts(alice)).length;
    const said = await panel(alice).locator('.dlg-note[role="status"]').textContent();
    await undo(alice);
    const back = await until(async () => !(await value(alice, "Amp", "Footprint")) && !(await value(bob, "Amp", "Footprint")));
    await converge([alice, bob]);
    step("T2 typing and Delete are the table's; Apply is one edit for everyone, and one undo", {
      typed: !!typed && !!second, emptied: !!emptied, "it waits until Apply": waits, there: !!there, same, "no symbol was deleted": all === 5,
      "it says how many": said === "Applied field changes to 3 symbols.", back: !!back && (await saveOf(bob)) === before,
    }, { said, all });
  }

  if (runs("T3")) {
    await (await cell(alice, "Driver", "${SYMBOL_NAME}")).click();
    const driver = await until(async () => (await shown(alice)) === "Driver");
    await alice.page.keyboard.press("ArrowUp");
    const next = await until(async () => (await shown(alice)) === "Clock");
    const marked = await panel(alice).locator("tr.ft-current").allInnerTexts();
    step("T3 a row shows its symbol", { "its row is marked": marked.length === 1 && marked[0].startsWith("Clock"), driver: !!driver, "with the arrow keys too": !!next, focus: await ev(alice, () => document.activeElement?.getAttribute("role") === "gridcell") });
  }

  if (runs("T4")) {
    await type(alice, "Amp", "Datasheet", "https://example.com/amp.pdf");
    const child = await cell(alice, "Amp_LowNoise", "Datasheet");
    const waits = (await child.textContent()) === "https://example.com/amp.pdf" && (await child.getAttribute("class")).includes("ft-inherited");
    await type(alice, "Amp_LowNoise", "Datasheet", "https://example.com/low.pdf");
    await (await cell(alice, "Amp", "${EXCLUDE_FROM_BOM}")).click();
    await until(async () => (await value(alice, "Amp", "${EXCLUDE_FROM_BOM}")) === "1");
    await apply(alice);
    const flag = await cell(alice, "Amp_LowNoise", "${EXCLUDE_FROM_BOM}");
    const flags = (await value(alice, "Amp_LowNoise", "${EXCLUDE_FROM_BOM}")) === "1" && (await flag.getAttribute("aria-readonly")) === "true";
    const own = (await value(alice, "Amp_LowNoise", "Datasheet")) === "https://example.com/low.pdf" && !(await (await cell(alice, "Amp_LowNoise", "Datasheet")).getAttribute("class"))?.includes("ft-inherited");
    await (await cell(alice, "Amp_LowNoise", "Datasheet")).click();
    await alice.page.keyboard.press("Backspace");
    await until(async () => (await value(alice, "Amp_LowNoise", "Datasheet")) === "");
    await apply(alice);
    const again = (await (await cell(alice, "Amp_LowNoise", "Datasheet")).textContent()) === "https://example.com/amp.pdf";
    await alice.page.screenshot({ path: join(out, "t4.png") });
    step("T4 a derived symbol has its parent's values until it has its own", { "before Apply": waits, own, again, "its flags are its parent's": flags, same: await converge([alice, bob]) });
  }

  if (runs("T5")) {
    await (await cell(alice, "Amp", "${SYMBOL_NAME}")).click();
    await until(async () => (await shown(alice)) === "Amp");
    await panel(alice).getByRole("radio", { name: /Related Symbols Only$/ }).click();
    const names = async () => (await table(alice)).rows.map((r) => r.cells[1] && r.cells[0]).sort().join();
    const family = await until(async () => (await table(alice)).rows.length === 2 && !!rowOf(await table(alice), "Amp_LowNoise"));
    await alice.page.locator("#parts [role=option]", { hasText: "Driver" }).click();
    const follows = await until(async () => (await table(alice)).rows.length === 1 && !!rowOf(await table(alice), "Driver"));
    await panel(alice).getByRole("radio", { name: /Whole Library$/ }).click();
    const all = await until(async () => (await table(alice)).rows.length === 5);
    step("T5 Related Symbols Only follows the symbol shown", { family: !!family, follows: !!follows, all: !!all }, { names: await names() });
  }

  if (runs("T6")) {
    const before = await saveOf(alice);
    await button(alice, "Add Field…").click();
    await panel(alice).getByLabel("New field name:").fill("MPN");
    await button(alice, "Add Field").click();
    await until(async () => col(await table(alice), "MPN") >= 0);
    await type(alice, "Clock", "MPN", "SIT8008");
    // Bob's edit comes while Alice's waits
    if (await panel(bob).isHidden()) await show(bob);
    await type(bob, "Clock", "${SYMBOL_KEYWORDS}", "oscillator");
    await apply(bob);
    const beside = await until(async () => (await value(alice, "Clock", "${SYMBOL_KEYWORDS}")) === "oscillator" && (await value(alice, "Clock", "MPN")) === "SIT8008" && (await table(alice)).edited);
    await apply(alice);
    const there = await until(async () => (await value(bob, "Clock", "MPN")) === "SIT8008");
    const same = await converge([alice, bob]);
    await undo(alice);
    const back = await until(async () => !(await value(bob, "Clock", "MPN")) && (await value(bob, "Clock", "${SYMBOL_KEYWORDS}")) === "oscillator");
    step("T6 a new field, and Bob's edit meanwhile: both stay, and one undo takes the field away", { beside: !!beside, there: !!there, same, back: !!back }, { before: before.length });
  }

  if (runs("T7")) {
    await panel(alice).getByRole("switch", { name: "Show Description" }).click();
    await until(async () => (await table(alice)).columns[col(await table(alice), "Description")].show);
    await button(alice, "Save Preset…").first().click();
    const asks = await panel(alice).locator(".ft-confirm").innerText();
    await panel(alice).getByLabel("Preset name:").fill("With descriptions");
    await button(alice, "Save Preset").click();
    const saved = await until(async () => (await chips(alice)).includes("With descriptions"));
    await alice.page.waitForTimeout(1500);
    const other = await openLibrary("Alice", { ctx: await context("Alice") });
    await show(other);
    const mine = await until(async () => (await chips(other)).includes("With descriptions"));
    await other.page.context().close();
    const theirs = (await chips(bob)).includes("With descriptions");
    await button(alice, "Delete Preset").first().click();
    await panel(alice).locator(".ft-confirm").getByRole("button", { name: "Delete Preset" }).click();
    const gone = await until(async () => !(await chips(alice)).includes("With descriptions"));
    step("T7 a preset is the user's own", { saved: !!saved, "says so": /for your own use/.test(asks), "in Alice's other browser": !!mine, "not in Bob's": !theirs, gone: !!gone }, { asks });
  }

  if (runs("T8")) {
    // (the table, not a BOM: also what is excluded from one)
    await (await cell(alice, "Driver", "${EXCLUDE_FROM_BOM}")).click();
    await until(async () => (await value(alice, "Driver", "${EXCLUDE_FROM_BOM}")) === "1");
    await apply(alice);
    await panel(alice).getByRole("radio", { name: /Export$/ }).click();
    const [download] = await Promise.all([alice.page.waitForEvent("download"), button(alice, "Download Table").click()]);
    const text = await readFile(await download.path(), "utf8");
    await alice.page.screenshot({ path: join(out, "t8.png") });
    await panel(alice).getByRole("radio", { name: /Edit$/ }).click();
    step("T8 the table as a file", { name: download.suggestedFilename() === "Parts.csv", commas: /^"?Symbol Name"?,"?Value"?,/m.test(text), names: /Symbol Name/.test(text) && [...NAMES, "Amp_LowNoise"].every((n) => text.includes(n)) }, { text: text.slice(0, 400), name: download.suggestedFilename() });
  }

  if (runs("T9")) {
    const vera = await openLibrary("Vera", { ctx: await viewer(testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" })) });
    await show(vera);
    const looks = async (p) => {
      const c = await cell(p, (await table(p)).rows[0].cells[nameCol(await table(p))], "Value");
      await c.dblclick();
      await p.page.keyboard.type("x");
      return (await panel(p).locator(".ft-editor").count()) === 0 && (await button(p, "Apply").isHidden()) && (await button(p, "Add Field…").isHidden()) && (await panel(p).getByRole("radio", { name: /Table$/ }).count()) === 1;
    };
    const veras = await looks(vera);
    await vera.page.context().close();
    const kicad = await openLibrary("Alice", { ctx: alice.page.context(), url: `${site.projectUrl}/-/symbols?kicad=Device` });
    await show(kicad);
    const many = (await table(kicad)).rows.length;
    const theirs = await looks(kicad);
    await kicad.page.screenshot({ path: join(out, "t9.png") });
    await kicad.page.close();
    step("T9 a library to look at has a table to look at", { "Vera's": veras, "KiCad's": theirs, rows: many > 100 }, { many });
  }

  if (runs("F1") || runs("F2")) {
    const url = `${site.projectUrl}/-/footprints/complex_hierarchy.pretty`;
    const fa = await openLibrary("Alice", { ctx: alice.page.context(), url });
    const fb = await openLibrary("Bob", { ctx: bob.page.context(), url });
    await show(fa);
    const t = await table(fa);
    const names = t.rows.map((r) => r.cells[nameCol(t)]);
    const before = await saveOf(fa);
    const [one] = [await shown(fa)];
    const two = names.find((n) => n !== one);
    await type(fa, one, "${FOOTPRINT_KEYWORDS}", "on the canvas");
    await type(fa, two, "${FOOTPRINT_KEYWORDS}", "another");
    await type(fa, one, "Value", "NEW");
    await apply(fa);
    const facts = await until(() => ev(fb, ([a, b]) => { const r = window.sharedcopperLibrary.editor.rows; return r.find((x) => x.name === a).keywords === "on the canvas" && r.find((x) => x.name === b).keywords === "another"; }, [one, two]));
    await settled(fa);
    await settled(fb);
    const same = (await saveOf(fa)) === (await saveOf(fb));
    await fa.page.screenshot({ path: join(out, "f1.png") });
    await undo(fa);
    const back = await until(async () => (await saveOf(fa)) === before);
    // (the canvas's tools still have what they show)
    await fa.page.locator("#parts [role=option]", { hasText: two }).first().click();
    const goes = await until(async () => (await shown(fa)) === two);
    step("F1 a footprint library: the one on the canvas and another, one undo", { rows: names.length > 1, scopes: (await panel(fa).getByRole("radiogroup", { name: "Scope" }).count()) === 0, facts: !!facts, same, back: !!back, goes: !!goes }, { one, two });
    await fb.page.close();
    await fa.page.close();
    const phone = await openLibrary("Alice", { url, context: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } });
    await show(phone);
    const target = await cell(phone, two, "Value");
    await target.scrollIntoViewIfNeeded();
    await target.tap();
    await target.tap();
    await until(async () => (await panel(phone).locator(".ft-editor").count()) === 1);
    await phone.page.waitForTimeout(300);
    const edits = await panel(phone).locator(".ft-editor").evaluate((e) => e === document.activeElement).catch(() => false);
    const box = await panel(phone).boundingBox();
    await phone.page.screenshot({ path: join(out, "f2.png") });
    step("F2 on a phone the panel fits, and a tap edits a cell", { fits: box.x >= 0 && box.x + box.width <= 390, edits }, { box });
    await phone.page.context().close();
  }
  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
