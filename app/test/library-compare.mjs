// SPDX-License-Identifier: AGPL-3.0-or-later
// Compare with File on a library's page (app/src/library/compare-file.ts, core-harness/src/lib_compare.h) with the document
// server (data dir) and headless pages: Alice and Bob in one library, Vera who may only view. The project is KiCad's
// complex_hierarchy demo, which has a footprint library, with a symbol library of the test's added.
//   S1  a symbol library's file: what differs, in groups; the arrow keys go through it; the list of what differs in one
//   S2  both drawings, or one in the other's place with /; a unit only the file has; nothing for the side that hasn't it
//   S3  Bob edits a symbol: the comparison follows. Closed, the library is as it was, and its page works on
//   S4  a file with no symbols, and one that isn't a library: why not, and nothing opens
//   S5  Vera can compare, and the file is never sent
//   F1  a footprint library's folder: the footprints and pads that differ
//   F2  a .zip with two libraries in it: the one of this name, and the same as its own
//   F3  on a phone the dialog fits; one footprint's file is compared with that footprint alone
//
//   node library-compare.mjs (the arguments of library-editor.mjs) [--only <regex>]
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testAccount } from "../../server/test/test-org.ts";
import { api, converge, crashed, createProject, dataDir, ev, fileOf, finish, openLibrary, out, pageErrors, runs, site, step, until, viewer, zipSync } from "./library-harness.mjs";

const LIBRARY = "libs/Parts.kicad_sym";
const FOOTPRINTS = "complex_hierarchy.pretty";
const effects = "(effects (font (size 1.27 1.27)))";
const pin = (number, name, y, type = "passive") => `(pin ${type} line (at -7.62 ${y} 0) (length 2.54) (name "${name}" ${effects}) (number "${number}" ${effects}))`;
const symbol = (name, { value = name, pins = [pin(1, "A", 0)], width = 5.08, more = "" } = {}) =>
  `(symbol "${name}" (exclude_from_sim no) (in_bom yes) (on_board yes)
    ${["Reference", "Value", "Footprint", "Datasheet", "Description"].map((f, i) => `(property "${f}" "${["U", value, "", "", ""][i]}" (at 0 ${7.62 - 2.54 * i} 0) (effects (font (size 1.27 1.27))${i > 1 ? " (hide yes)" : ""}))`).join(" ")}
    (symbol "${name}_1_1" (rectangle (start -${width} 5.08) (end ${width} -5.08) (stroke (width 0.254) (type default)) (fill (type background))) ${pins.join(" ")})${more})`;
const library = (...symbols) => `(kicad_symbol_lib (version 20241209) (generator "kicad_symbol_editor") (generator_version "9.0")\n  ${symbols.join("\n  ")}\n)\n`;
const HERE = library(symbol("Same"), symbol("Gone"), symbol("Amp", { pins: [pin(1, "IN", 2.54), pin(2, "OUT", 0), pin(3, "NC", -2.54)] }), symbol("Clock"));
const FILE = library(
  symbol("Same"),
  symbol("New"),
  symbol("Amp", { value: "AMP2", width: 7.62, pins: [pin(1, "IN", 2.54, "input"), pin(2, "OUT", 0)], more: ` (symbol "Amp_2_1" ${pin(4, "VCC", 0)})` }),
  symbol("Clock"),
);
const TABLE = `(sym_lib_table (version 7)\n  (lib (name "Parts") (type "KiCad") (uri "\${KIPRJMOD}/${LIBRARY}") (options "") (descr ""))\n)\n`;

// ---- The dialog, as a person has it
const dialog = (p) => p.page.locator("#library-compare");
const status = (p) => p.page.textContent("#status");
const summary = (p) => dialog(p).locator('.dlg-note[role="status"]').textContent();
/** The list: each group's title and its parts. */
const groups = (p) => dialog(p).getByRole("listbox").getByRole("group").evaluateAll((l) => l.map((g) => [g.firstChild.textContent, ...[...g.querySelectorAll("[role=option]")].map((o) => o.textContent)]));
const chosen = (p) => dialog(p).locator('[role=option][aria-selected="true"]').textContent();
const rows = (p) => dialog(p).locator(".lib-compare-changes tr").evaluateAll((l) => l.map((r) => [...r.children].map((c) => c.textContent).join("|")));
/** The pictures shown: their captions, and whether each has a drawing. */
const pictures = (p) =>
  dialog(p).locator(".compare-picture").evaluateAll((l) => l.filter((f) => !f.hidden).map((f) => `${f.querySelector("figcaption").textContent}: ${[...f.querySelectorAll("canvas, img")].some((d) => !d.hidden && (d.tagName !== "IMG" || d.naturalWidth > 0))}`));
const both = ["In this library: true", "In the file: true"];
const is = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const save = (p, kind) => ev(p, async (type) => (await window.sharedcopperLibrary.client.request(type, {})).save, `sharedcopper.${kind}.v1.Save`);
/** Press the button (and the menu's entry @a item), and give the browser's file dialog @a files. */
async function compare(p, files, item) {
  const asked = p.page.waitForEvent("filechooser");
  await p.page.click("#part-compare");
  if (item) await p.page.click(`.popup-menu [data-id="${item}"]`);
  await (await asked).setFiles(files);
}
const opened = async (p, files, item) => {
  await compare(p, files, item);
  await dialog(p).waitFor();
  await until(async () => (await pictures(p)).some((x) => x.endsWith("true")) || /^No differences/.test(await summary(p)), 8000);
};
const close = async (p) => {
  await dialog(p).getByRole("button", { name: "Close", exact: true }).click();
  await dialog(p).waitFor({ state: "hidden" });
};
const symFile = (text, name = "Parts-old.kicad_sym") => ({ name, mimeType: "application/octet-stream", buffer: Buffer.from(text) });
const picture = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });

try {
  await createProject(LIBRARY, { [LIBRARY]: HERE, "sym-lib-table": TABLE }, "sharedcopper.symlibdoc.v1");
  site.libraryUrl = `${site.projectUrl}/-/symbols/${LIBRARY}`;
  const alice = await openLibrary("Alice");
  const bob = await openLibrary("Bob");

  if (runs("S1")) {
    await opened(alice, symFile(FILE));
    const said = await summary(alice);
    const list = await groups(alice);
    const first = await chosen(alice);
    const what = await rows(alice);
    await picture(alice, "s1");
    await alice.page.keyboard.press("ArrowDown");
    const second = await chosen(alice);
    await alice.page.keyboard.press("End");
    const last = await chosen(alice);
    const focus = await ev(alice, () => document.activeElement.textContent);
    step("S1 what differs from a file, in groups", {
      said: said === "3 symbols differ between this library and Parts-old.kicad_sym. 2 symbols are the same.",
      groups: is(list, [["Changed (1)", "Amp"], ["Only in this library (1)", "Gone"], ["Only in the file (1)", "New"]]),
      keys: is([first, second, last, focus], ["Amp", "Gone", "New", "New"]),
      "a pin's change": what.some((r) => /electrical/i.test(r) && r.endsWith("|Passive|Input")),
      "a pin only here": what.some((r) => /^Pin 3\|Present\|–$/.test(r)),
      "a field's": what.some((r) => r.endsWith("|Amp|AMP2")),
    }, { said, list, what, keys: [first, second, last, focus] });
    await close(alice);
  }

  if (runs("S2")) {
    await opened(alice, symFile(FILE));
    const at = [await pictures(alice)];
    await alice.page.keyboard.press("/");
    at.push(await pictures(alice));
    await alice.page.keyboard.press("/");
    at.push(await pictures(alice));
    await dialog(alice).getByRole("radio", { name: "Side by side" }).click();
    const units = await dialog(alice).getByRole("radiogroup", { name: "Unit" }).getByRole("radio").allTextContents();
    await dialog(alice).getByRole("radiogroup", { name: "Unit" }).getByRole("radio").nth(1).click();
    const unit2 = await until(async () => is(await pictures(alice), ["In this library: false", "In the file: true"]));
    await picture(alice, "s2");
    await dialog(alice).getByRole("option", { name: "New" }).click();
    const only = await until(async () => is(await pictures(alice), ["In the file: true"]));
    const noView = !(await dialog(alice).getByRole("radiogroup", { name: "Show" }).isVisible());
    await dialog(alice).getByRole("option", { name: "Amp" }).click();
    const again = await until(async () => is(await pictures(alice), both));
    step("S2 both drawings, / switches between them, and a unit only the file has", {
      "/": is(at, [both, ["In this library: true"], ["In the file: true"]]), units: units.length === 2, unit2: !!unit2, "one side only": !!only && noView, "back to the first unit": !!again,
    }, { at, units });
    await close(alice);
  }

  if (runs("S3")) {
    const before = await save(alice, "symlibdoc");
    await opened(alice, symFile(FILE));
    const same = (await save(alice, "symlibdoc")) === before;
    await ev(bob, async () => {
      const { editor } = window.sharedcopperLibrary;
      await editor.edit({ op: "delete", kiid: editor.rows.find((r) => r.name === "Gone").kiid });
    });
    const follows = await until(async () => (await groups(alice)).length === 2, 8000);
    const kept = await chosen(alice);
    await alice.page.keyboard.press("Escape");
    await dialog(alice).waitFor({ state: "hidden" });
    await alice.page.click("#parts [role=option] >> text=Clock");
    const works = await until(() => ev(alice, () => window.sharedcopperLibrary.editor.current?.name === "Clock"), 8000);
    await bob.page.click("#undo");
    const back = await until(() => ev(alice, () => window.sharedcopperLibrary.editor.rows.length === 4));
    step("S3 it follows an edit of Bob's, and changes nothing", { "nothing changed": same, follows: !!follows, "the same part shown": kept === "Amp", works: !!works, back: !!back, converged: await converge([alice, bob]) }, { kept });
  }

  if (runs("S4")) {
    const said = [];
    for (const [file, why] of [
      [symFile(library(), "Empty.kicad_sym"), null],
      [symFile("not a library", "Bad.kicad_sym"), /^Couldn't compare: /],
      [{ name: "a.zip", mimeType: "application/zip", buffer: Buffer.from(zipSync({ "readme.txt": new Uint8Array(3) })) }, /No \.kicad_sym file was found/],
    ]) {
      if (why) {
        await compare(alice, file);
        const right = await until(async () => why.test(await status(alice)), 8000);
        said.push([!!right && !(await dialog(alice).isVisible()), await status(alice)]);
      } else {
        await opened(alice, file);
        said.push([(await summary(alice)).startsWith("4 symbols differ"), await summary(alice)]);
        await close(alice);
      }
    }
    step("S4 a library with nothing in it; and what can't be compared says why", { empty: said[0][0], broken: said[1][0], "no library": said[2][0] }, { said });
  }

  if (runs("S5")) {
    const vera = await openLibrary("Vera", { ctx: await viewer(testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" })) });
    const sent = [];
    vera.page.on("request", (r) => r.method() !== "GET" && sent.push(r.url()));
    await opened(vera, symFile(FILE));
    const list = await groups(vera);
    step("S5 who may only view can compare, and nothing is sent", { list: list.length === 3, "nothing sent": !sent.length }, { list, sent });
    await vera.page.context().close();
  }

  if (runs("F1") || runs("F2") || runs("F3")) {
    const { files } = await api("");
    const texts = Object.fromEntries(await Promise.all(files.filter((f) => f.path.startsWith(`${FOOTPRINTS}/`)).map(async (f) => [f.path.split("/")[1], await fileOf(f.path)])));
    const names = Object.keys(texts).sort();
    const changed = names.find((n) => /\(pad "?1"? /.test(texts[n]));
    const gone = names.find((n) => n !== changed);
    const other = { ...texts, [changed]: texts[changed].replace(/(\(pad "?1"? [\s\S]*?\(size )[\d.]+ /, "$13.3 "), "Added.kicad_mod": texts[gone].replace(/^\((footprint|module) ("[^"]*"|\S+)/, '($1 "Added"') };
    delete other[gone];
    const folder = join(out, "sent-back", FOOTPRINTS);
    await mkdir(folder, { recursive: true });
    for (const [name, text] of Object.entries(other)) await writeFile(join(folder, name), text);
    const url = `${site.projectUrl}/-/footprints/${FOOTPRINTS}`;
    const part = (file) => file.replace(/\.kicad_mod$/, "");
    const p = await openLibrary("Alice", { ctx: alice.page.context(), url });

    if (runs("F1")) {
      await opened(p, folder, "folder");
      const list = await groups(p);
      const drawn = await pictures(p);
      const what = await rows(p);
      await picture(p, "f1");
      const texts1 = await ev(p, async (name) => { const r = await window.sharedcopperLibrary.client.request("sharedcopper.libcompare.v1.Part", { name, unit: 1, bodyStyle: 1 }); return [r.here, r.file].map((s) => JSON.stringify(s).length); }, part(changed));
      step("F1 a footprint library against a folder", {
        groups: is(list, [["Changed (1)", part(changed)], ["Only in this library (1)", part(gone)], ["Only in the folder (1)", "Added"]]), drawn: is(drawn, ["In this library: true", "In the folder: true"]),
        "its pad": what.some((r) => /^Pad 1/.test(r)) && what.some((r) => /3\.3/.test(r)), "texts drawn alike": Math.abs(texts1[0] - texts1[1]) < 40, said: (await summary(p)).includes(`and ${FOOTPRINTS}.`),
      }, { list, drawn, what, texts1, said: await summary(p) });
      await close(p);
    }

    if (runs("F2")) {
      const bytes = (all, dir) => Object.fromEntries(Object.entries(all).map(([n, t]) => [`${dir}/${n}`, new TextEncoder().encode(t)]));
      const zip = (o) => ({ name: "project.zip", mimeType: "application/zip", buffer: Buffer.from(zipSync(o)) });
      await opened(p, zip({ ...bytes(texts, `x/${FOOTPRINTS}`), ...bytes(other, "x/Other.pretty") }), "files");
      const said = await summary(p);
      const nothing = !(await dialog(p).getByRole("listbox").isVisible());
      await close(p);
      await compare(p, zip({ ...bytes(texts, "A.pretty"), ...bytes(other, "B.pretty") }), "files");
      const which = await until(async () => /2 footprint libraries were found/.test(await status(p)), 8000);
      step("F2 a .zip: the library of this name, the same as its own; which one, if none is", { said: said === `No differences: all ${names.length} footprints are the same in this library and project.zip.`, nothing, which: !!which }, { said, status: await status(p) });
    }

    if (runs("F3")) {
      const phone = await openLibrary("Alice", { url, context: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } });
      await opened(phone, join(folder, changed), "files");
      const list = await groups(phone);
      const box = await dialog(phone).boundingBox();
      const wide = await ev(phone, () => document.querySelector("#library-compare").scrollWidth - document.querySelector("#library-compare").clientWidth);
      await picture(phone, "f3");
      await close(phone);
      step("F3 on a phone the dialog fits; one footprint's file is compared with that footprint", { list: is(list, [["Changed (1)", part(changed)]]), fits: box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844, "nothing beside it": wide <= 0 }, { list, box, wide });
      await phone.page.context().close();
    }
  }
  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
