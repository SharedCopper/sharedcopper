// SPDX-License-Identifier: AGPL-3.0-or-later
// The footprint wizard (app/src/library/wizard/) with the document server (data dir) and headless pages: Alice and Bob in a
// footprint library. The project is KiCad's complex_hierarchy demo.
//   T1  every kind, with its own sizes: KiCad reads it, draws it, and its footprint checker finds nothing
//   T2  the picture follows what is typed, with the size that has the keyboard drawn on it; what can't be made says why
//   T3  a name of one's own, and one that is taken
//   T4  Bob has them; one undo takes one away
//   T5  Vera, who may only view, has no wizard
//   T6  phone width (390 px)
//
//   node footprint-wizard.mjs (the arguments of library-editor.mjs) [--only <regex>]
import { join } from "node:path";
import { testAccount } from "../../server/test/test-org.ts";
import { converge, crashed, createProject, dataDir, ev, finish, openLibrary, out, pageErrors, runs, settled, shown, site, step, until, viewer } from "./library-harness.mjs";

const LIBRARY = "libs/New.pretty";
const FIRST = `(footprint "First" (version 20241229) (generator "pcbnew") (layer "F.Cu") (attr smd)
  (property "Reference" "REF**" (at 0 -2 0) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))
  (property "Value" "First" (at 0 2 0) (layer "F.Fab") (effects (font (size 1 1) (thickness 0.15))))
  (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu" "F.Mask" "F.Paste")))\n`;
const TABLE = `(fp_lib_table (version 7)\n  (lib (name "New") (type "KiCad") (uri "\${KIPRJMOD}/${LIBRARY}") (options "") (descr ""))\n)\n`;

const dialog = (p) => p.page.locator("#footprint-wizard");
const open = async (p) => {
  await p.page.click("#part-wizard");
  await dialog(p).locator(".wizard-preview").waitFor();
};
const choose = (p, id) => dialog(p).locator(`[data-kind="${id}"]`).click();
const field = (p, label) => dialog(p).getByLabel(label, { exact: true });
const error = (p) => dialog(p).locator(".dlg-error").textContent();
const facts = (p) => dialog(p).locator(".wizard-facts").textContent();
const button = (p, name) => dialog(p).getByRole("button", { name });
const rows = (p) => ev(p, () => window.sharedcopperLibrary.editor.rows.map((r) => ({ name: r.name, pads: r.pads, type: r.type, kiid: r.kiid })));
const ask = (p, type, payload) => ev(p, ([t, q]) => window.sharedcopperLibrary.client.request(t, q), [`sharedcopper.fplibdoc.v1.${type}`, payload]);
/** How much of the picture isn't its background. */
const ink = (p) =>
  ev(p, () => {
    const c = document.querySelector("#footprint-wizard canvas");
    const { data } = c.getContext("2d").getImageData(0, 0, c.width, c.height);
    let n = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] !== data[0] || data[i + 1] !== data[1] || data[i + 2] !== data[2]) n++;
    return n / (data.length / 4);
  });

try {
  await createProject(LIBRARY, { [`${LIBRARY}/First.kicad_mod`]: FIRST, "fp-lib-table": TABLE }, "sharedcopper.fplibdoc.v1");
  site.libraryUrl = `${site.projectUrl}/-/footprints/${LIBRARY}`;
  const alice = await openLibrary("Alice");
  const bob = await openLibrary("Bob");

  {
    const made = {}, wrong = {};
    await open(alice);
    const kinds = await dialog(alice).locator("[data-kind]").evaluateAll((l) => l.map((e) => e.dataset.kind));
    for (const kind of kinds) {
      if (kind !== kinds[0]) await open(alice);
      await choose(alice, kind);
      const drawn = await until(async () => (await ink(alice)) > 0.01 && !(await error(alice)));
      await alice.page.waitForTimeout(250);
      await dialog(alice).screenshot({ path: join(out, `t1-${kind}.png`) });
      const name = await field(alice, "Name").inputValue();
      const pads = parseInt(await facts(alice));
      await button(alice, "Add to Library").click();
      const here = await until(async () => (await shown(alice)) === name, 8000);
      const row = (await rows(alice)).find((r) => r.name === name);
      const found = row ? await ask(alice, "Properties", { op: "check", kiid: row.kiid }) : null;
      made[name] = [pads, row?.pads, row?.type];
      if (!drawn || !here || row.pads < pads || !found.violations || found.violations.length) wrong[kind] = { drawn: !!drawn, here: !!here, row, error: here ? "" : await error(alice), found: JSON.stringify(found).slice(0, 500) };
      await alice.page.screenshot({ path: join(out, `t1-${kind}-made.png`) });
      if (!here) await button(alice, "Cancel").click();
    }
    step("T1 every kind makes a footprint that KiCad finds nothing wrong with", { all: kinds.length === 11, none: !Object.keys(wrong).length }, { made, wrong });
  }

  if (runs("T2")) {
    await open(alice);
    await choose(alice, "dual");
    await field(alice, "Pins").fill("16");
    await field(alice, "Pins").press("ArrowUp");
    const steps = (await field(alice, "Pins").inputValue()) === "18" && (await facts(alice)) === "18 pads";
    const named = (await field(alice, "Name").inputValue()).startsWith("SO-18_");
    await field(alice, "Body length").fill("11.4");
    await field(alice, "Row spacing").focus();
    await alice.page.waitForTimeout(300);
    await dialog(alice).screenshot({ path: join(out, "t2-dimension.png") });
    await field(alice, "Pad width").fill("1.4");
    const touch = await error(alice);
    const off = await button(alice, "Add to Library").isDisabled();
    await field(alice, "Pad width").fill("x");
    const nan = await error(alice);
    await dialog(alice).screenshot({ path: join(out, "t2-wrong.png") });
    await field(alice, "Pad width").fill("20 mil");
    const back = !(await error(alice)) && (await button(alice, "Add to Library").isEnabled());
    await dialog(alice).getByRole("switch", { name: "Exposed pad" }).click();
    const ep = (await facts(alice)) === "19 pads" && (await dialog(alice).getByRole("switch", { name: "Thermal vias" }).isVisible());
    await button(alice, "Cancel").click();
    await open(alice);
    const kept = (await field(alice, "Pins").inputValue()) === "18" && (await field(alice, "Pad width").inputValue()) === "0.508";
    await button(alice, "Reset Sizes").click();
    const reset = (await field(alice, "Pins").inputValue()) === "8";
    step("T2 the picture follows what is typed, and what can't be made says why", { steps, named, touch: /^Pads 1 and 2 touch\./.test(touch), off, nan: nan === 'Enter a number for "Pad width".', back, ep, kept, reset }, { touch, nan });
    await button(alice, "Cancel").click();
  }

  if (runs("T3")) {
    await open(alice);
    await choose(alice, "chip");
    const taken = await error(alice);
    const off = await button(alice, "Add to Library").isDisabled();
    await field(alice, "Name").fill("My_Chip");
    await field(alice, "Body width").fill("1.3");
    const stays = (await field(alice, "Name").inputValue()) === "My_Chip";
    await alice.page.keyboard.press("Enter");
    const here = await until(async () => (await shown(alice)) === "My_Chip");
    const text = (await ask(alice, "Edit", { op: "copy", kiid: (await rows(alice)).find((r) => r.name === "My_Chip").kiid })).text;
    step("T3 a name of one's own, and one that is taken", { taken: taken === "This library has a footprint with that name.", off, stays, "Enter adds it": !!here, "its value is its name": /"Value" "My_Chip"/.test(text) }, { taken });
  }

  if (runs("T4")) {
    await settled(alice);
    const same = await converge([alice, bob]);
    const before = (await rows(bob)).length;
    await alice.page.click("#undo");
    const gone = await until(async () => (await rows(bob)).length === before - 1);
    step("T4 the others have them, and one undo takes one away", { same, gone: !!gone }, { before });
  }

  if (runs("T5")) {
    const vera = await openLibrary("Vera", { ctx: await viewer(testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" })) });
    step("T5 no wizard for who may only view", { hidden: await vera.page.locator("#part-wizard").isHidden() });
    await vera.page.context().close();
  }

  if (runs("T6")) {
    const phone = await openLibrary("Alice", { context: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } });
    await open(phone);
    await dialog(phone).locator('[data-kind="qfn"]').tap();
    await until(async () => (await ink(phone)) > 0.01);
    await field(phone, "Body width").tap();
    await phone.page.waitForTimeout(300);
    await phone.page.screenshot({ path: join(out, "t6.png") });
    const fits = await ev(phone, () => {
      const d = document.querySelector("#footprint-wizard");
      const box = (s) => d.querySelector(s).getBoundingClientRect();
      return { wide: d.scrollWidth <= d.clientWidth, tall: d.scrollHeight <= d.clientHeight + 1, preview: box("canvas").height > 120, sizes: box(".wizard-sizes").height > 150, apart: box(".wizard-result > .field").top >= box(".wizard-sizes").bottom, button: box("button[type=submit]").bottom <= innerHeight };
    });
    // The name is after the sizes, and the picture stays in view on the way there
    await field(phone, "Name").scrollIntoViewIfNeeded();
    const there = await ev(phone, () => {
      const [canvas, name, ok] = ["canvas", "input[name=name]", "button[type=submit]"].map((s) => document.querySelector(`#footprint-wizard ${s}`).getBoundingClientRect());
      return { name: name.top > canvas.bottom && name.bottom <= ok.top, canvas: canvas.top > 0 };
    });
    await phone.page.screenshot({ path: join(out, "t6-name.png") });
    step("T6 on a phone", { ...fits, reached: there.name && there.canvas }, { there });
    await phone.page.context().close();
  }
  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
