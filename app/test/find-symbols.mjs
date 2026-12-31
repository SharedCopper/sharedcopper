// SPDX-License-Identifier: AGPL-3.0-or-later
// Find Symbols on a footprint (app/src/library/find-symbols.ts; core-harness/src/sch_symbols.h LibSymbolUses(), and
// scripts/symlib/bundle.mjs's uses.json) with the document server (data dir) and headless pages. The project is KiCad's
// complex_hierarchy demo with a footprint library and a symbol library of the test's.
//   U1  by a filter, by the Footprint field, and by a pin map, from the project's library and KiCad's; as many pins first
//   U2  each of the three on its own, and only those with as many pins
//   U3  one is picked: its drawing, why it's listed, its page in the symbol editor, its name copied; the search
//   U4  a footprint that no symbol can use
//   U5  one of KiCad's footprints in the footprint browser: by its library's name too
//   U6  on a phone the dialog fits
//
//   node find-symbols.mjs (the arguments of library-editor.mjs) [--only <regex>]
import { join } from "node:path";
import { allowClipboard, clipboardText, crashed, createProject, ev, finish, openLibrary, out, pageErrors, pick, runs, site, step, until } from "./library-harness.mjs";

const LIBRARY = "libs/Mine.pretty";
const SYMBOLS = "libs/Parts.kicad_sym";
const NAME = "SOIC-8_3.9x4.9mm_P1.27mm";
const font = "(effects (font (size 1 1) (thickness 0.15)))";
const footprint = (name, pads) => `(footprint "${name}" (version 20241229) (generator "pcbnew") (layer "F.Cu") (attr smd)
  (property "Reference" "REF**" (at 0 -2 0) (layer "F.SilkS") ${font}) (property "Value" "${name}" (at 0 2 0) (layer "F.Fab") ${font})
  ${Array.from({ length: pads }, (_, i) => `(pad "${i + 1}" smd rect (at ${i * 1.27} 0) (size 0.8 1) (layers "F.Cu" "F.Mask" "F.Paste"))`).join("\n  ")})\n`;
const effects = "(effects (font (size 1.27 1.27)))";
const symbol = (name, pins, { field = "", filters = "", maps = "" } = {}) =>
  `(symbol "${name}" (exclude_from_sim no) (in_bom yes) (on_board yes) (property "Reference" "U" (at 0 5 0) ${effects}) (property "Value" "${name}" (at 0 -5 0) ${effects})
    (property "Footprint" "${field}" (at 0 0 0) ${effects}) (property "Datasheet" "" (at 0 0 0) ${effects}) (property "Description" "the ${name}" (at 0 0 0) ${effects})
    ${filters && `(property "ki_fp_filters" "${filters}" (at 0 0 0) ${effects})`} ${maps}
    (symbol "${name}_1_1" ${Array.from({ length: pins }, (_, i) => `(pin passive line (at -5.08 ${i * 2.54} 0) (length 2.54) (name "P" ${effects}) (number "${i + 1}" ${effects}))`).join(" ")}))`;
const TEXT = `(kicad_symbol_lib (version 20260501) (generator "test")
  ${[
    symbol("ByFilter", 8, { filters: "QFN* soic-8*" }),
    symbol("Few", 5, { filters: "SOIC*" }),
    symbol("ByField", 3, { field: `Mine:${NAME}` }),
    symbol("Elsewhere", 8, { field: `Other:${NAME}` }),
    symbol("ByMap", 8, { maps: `(associated_footprints (footprint "Mine:${NAME}" (map "Small"))) (pin_maps (pin_map "Small" (entry "1" "2")))` }),
    symbol("None", 8, { filters: "DIP*" }),
  ].join("\n  ")}\n)\n`;
const table = (kind, name, uri) => `(${kind}_lib_table (version 7)\n  (lib (name "${name}") (type "KiCad") (uri "\${KIPRJMOD}/${uri}") (options "") (descr ""))\n)\n`;

// ---- The dialog, as a person has it
const dialog = (p) => p.page.locator("#find-symbols");
const listed = (p) => dialog(p).locator("[role=option]").evaluateAll((l) => l.map((o) => [o.dataset.id, o.querySelector(".sym-descr").textContent]));
const count = (p) => dialog(p).locator(".fp-count").textContent();
const total = async (p) => Number((await count(p)).split(" of ")[1].replace(/,/g, ""));
const flip = (p, name) => dialog(p).getByRole("switch", { name, exact: true }).click();
const own = (list) => list.map(([id]) => id).filter((id) => id.startsWith("Parts:")).map((id) => id.slice(6)).sort().join();
const info = (p) => dialog(p).locator(".fp-info > div").allTextContents();
const busy = async (p) => /^Searching/.test((await dialog(p).locator(".sym-none").textContent({ timeout: 200 }).catch(() => "")) ?? "");
async function find(p) {
  await p.page.locator("#part-info").getByRole("button", { name: "Find Symbols…" }).click();
  await dialog(p).waitFor();
  await until(async () => !(await busy(p)), 60000);
}
const close = async (p) => {
  await dialog(p).getByRole("button", { name: "Close", exact: true }).click();
  await dialog(p).waitFor({ state: "hidden" });
};
const search = async (p, text) => {
  await dialog(p).getByRole("combobox").fill(text);
  await p.page.waitForTimeout(300);
};
const picture = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });

try {
  await createProject(
    LIBRARY,
    { [`${LIBRARY}/${NAME}.kicad_mod`]: footprint(NAME, 8), [`${LIBRARY}/Odd_One.kicad_mod`]: footprint("Odd_One", 2), [SYMBOLS]: TEXT, "fp-lib-table": table("fp", "Mine", LIBRARY), "sym-lib-table": table("sym", "Parts", SYMBOLS) },
    "sharedcopper.fplibdoc.v1",
  );
  site.libraryUrl = `${site.projectUrl}/-/footprints/${LIBRARY}`;
  const alice = await openLibrary("Alice");
  await allowClipboard(alice.page.context());
  await pick(alice, NAME);

  if (runs("U1") || runs("U2") || runs("U3")) await find(alice);
  if (runs("U1")) {
    const list = await listed(alice);
    const all = await total(alice);
    const by = Object.fromEntries(list);
    await search(alice, "Parts:");
    const mine = await listed(alice);
    await search(alice, "Amplifier_Operational LM358");
    const lm358 = await listed(alice);
    await search(alice, "");
    await picture(alice, "u1");
    step("U1 the symbols of the project's library and KiCad's that can use the footprint, as many pins first", {
      mine: own(mine) === "ByField,ByFilter,ByMap,Few", filter: by["Parts:ByFilter"] === "8 pins · filter: soic-8*", map: by["Parts:ByMap"] === "8 pins · pin map: Small",
      field: Object.fromEntries(mine)["Parts:ByField"] === "3 pins · Footprint field", "KiCad's": lm358.some(([id, why]) => id === "Amplifier_Operational:LM358" && /^8 pins · filter: SOIC\*3\.9x4\.9mm\*P1\.27mm\*$/.test(why)),
      "as many pins first": mine.at(-1)[1].startsWith("3 pins") || mine.at(-1)[1].startsWith("5 pins"), many: all > 1000, first: own(list) !== "" && list.every(([, why]) => why.startsWith("8 pins")),
    }, { all, count: await count(alice), mine, lm358, first: list.slice(0, 5) });
  }

  if (runs("U2")) {
    const all = await total(alice);
    await flip(alice, "Footprint filter");
    const some = own(await listed(alice));
    const n = (await listed(alice)).length;
    const two = await total(alice);
    await flip(alice, "Footprint field");
    const map = own(await listed(alice));
    await flip(alice, "Pin map");
    const none = await dialog(alice).locator(".sym-none").textContent();
    for (const s of ["Pin map", "Footprint filter", "Footprint field"]) await flip(alice, s);
    await search(alice, "Parts:");
    await flip(alice, "8 pins only");
    const same = own(await listed(alice));
    await flip(alice, "8 pins only");
    const back = own(await listed(alice));
    await search(alice, "");
    step("U2 each way on its own, and only as many pins", { some: some === "ByField,ByMap" && n === 2, map: map === "ByMap", counted: two === 2, none: none === "Turn on at least one kind of match above.", same: same === "ByFilter,ByMap", back: back === "ByField,ByFilter,ByMap,Few", all: (await total(alice)) === all }, { some, n, two, map, none, same, back });
  }

  if (runs("U3")) {
    await search(alice, "Parts:ByFilter");
    const drawn = await until(() => dialog(alice).locator("img.sym-preview").evaluate((i) => i.naturalWidth > 1), 20000);
    const mine = (await info(alice)).join("|");
    const page = await dialog(alice).getByRole("link", { name: "Open in Symbol Editor" }).getAttribute("href");
    await dialog(alice).getByRole("button", { name: "Copy Name" }).click();
    const copied = await until(async () => (await dialog(alice).getByRole("button", { name: "Copied" }).count()) === 1, 5000);
    await picture(alice, "u3");
    await search(alice, "LM358");
    await dialog(alice).locator('[role=option][data-id="Amplifier_Operational:LM358"]').click();
    const kicad = await until(async () => (await info(alice)).includes("Derived from another symbol") && (await dialog(alice).getByRole("link", { name: "Open in Symbol Editor" }).getAttribute("href")), 30000);
    await search(alice, "no such thing");
    await alice.page.keyboard.press("Enter");
    const none = await dialog(alice).locator(".sym-none").textContent();
    // (Outside Chromium it's pasted into a box of the page's, which an open dialog keeps from the keyboard)
    await close(alice);
    const text = await clipboardText(alice);
    step("U3 one picked: its drawing, why, its page, its name", {
      drawn: !!drawn, why: mine === "the ByFilter|8 pins (matches the pad count)|Matches footprint filter: soic-8*", page: page === `${site.projectUrl}/-/symbols/${SYMBOLS}?symbol=ByFilter`, copied: !!copied && text === "Parts:ByFilter",
      "KiCad's page": /\/-\/symbols\?kicad=Amplifier_Operational&symbol=LM358$/.test(kicad), none: none === "No symbol matches “no such thing”.",
    }, { mine, page, text, kicad, none });
  }
  if (await dialog(alice).isVisible()) await close(alice);

  if (runs("U4")) {
    await pick(alice, "Odd_One");
    await find(alice);
    const none = await dialog(alice).locator(".sym-none").textContent();
    const said = await dialog(alice).locator(".dlg-note").textContent();
    await alice.page.keyboard.press("Escape");
    await dialog(alice).waitFor({ state: "hidden" });
    step("U4 no symbol for a footprint", { none: none === "No symbols in the enabled libraries can use this footprint.", said: said === "Symbols for Odd_One (2 numbered pads)" }, { none, said });
  }

  if (runs("U5")) {
    const p = await openLibrary("Alice", { ctx: alice.page.context(), url: `${site.projectUrl}/-/footprints?library=Package_SO&footprint=${NAME}` });
    await find(p);
    await flip(p, "Footprint filter");
    const byField = await listed(p);
    await picture(p, "u5");
    step("U5 a footprint of KiCad's: the symbols whose Footprint field is it", { some: byField.length > 50, right: byField.every(([, why]) => / · Footprint field$/.test(why)), "not another library's": !byField.some(([id]) => id === "Parts:Elsewhere" || id === "Parts:ByField") }, { n: byField.length, first: byField.slice(0, 4) });
    await p.page.close();
  }

  if (runs("U6")) {
    const phone = await openLibrary("Alice", { url: `${site.libraryUrl}?footprint=${NAME}`, context: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } });
    // (What is said of the footprint is another pane there)
    await ev(phone, () => [...document.querySelectorAll("#part-info .lib-actions button")].find((b) => b.textContent === "Find Symbols…").click());
    await dialog(phone).waitFor();
    await until(async () => !(await busy(phone)), 60000);
    await phone.page.waitForTimeout(800);
    const box = await dialog(phone).boundingBox();
    const wide = await dialog(phone).evaluate((d) => d.scrollWidth - d.clientWidth);
    const way = await dialog(phone).getByRole("button", { name: "Close", exact: true }).boundingBox();
    await picture(phone, "u6");
    step("U6 on a phone the dialog fits", { fits: box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844, "nothing beside it": wide <= 0, "Close is there": way.y + way.height <= box.y + box.height, some: (await listed(phone)).length > 0 }, { box, wide, way });
    await phone.page.context().close();
  }
  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
