// SPDX-License-Identifier: AGPL-3.0-or-later
// The board's Footprint Fields Table (app/src/fields/panel.ts, collab/fields-source.ts, core-harness/src/board_fields_table.h)
// on KiCad's complex_hierarchy demo, with Alice and Bob:
//   T1  the menu opens it: a row for each group of equal parts, which opens and closes; nothing is sent. Going to a row
//       selects its parts on the board
//   T2  changed cells and a new field wait in the table, also while Bob changes other parts; Apply is one edit, and Bob's
//       table has it
//   T3  undo takes all of it back in one step, for everyone
//   T4  the selection's table follows what is selected, and doesn't change it
//   T5  with a design variant shown the table is the variant's, and what is applied goes into it
//   T6  a preset saved by Alice is Bob's too, also after a reload, and he deletes it; the export's preview is what the
//       server's BOM export (kicad-cli's options) gives
//   T7  in a project the scopes have its sheets
//   T8  on a phone's width the panel fits, and a tap edits a cell
// Usage: as library-editor.mjs
import { join } from "node:path";
import { TEST_ORG } from "../../server/test/test-org.ts";
import { base, context, crashed, createDemo, demo, ev, finish, out, pageErrors, PROJECT, renderer, runs, site, step, until, watch } from "./library-harness.mjs";

async function open(name, path, more = {}) {
  const p = watch(name, await (await context(name, more)).newPage());
  // (a refill of the zones after an edit is an edit of its own)
  await p.page.addInitScript(() => localStorage.setItem("sharedcopper.autoRefillZones", "0"));
  await p.page.goto(`${base}${path}${path.includes("?") ? "&" : "?"}name=${name}&renderer=${renderer}`);
  await p.page.waitForFunction((project) => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.fieldsTable && (!project || window.sharedcopper.project?.session?.connected), !path.includes("doc="), { timeout: 180000 });
  return p;
}
const synced = (...pages) => Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.session.settled(20000).then(() => null))));
const seq = (p) => ev(p, () => window.sharedcopper.collab.session.serverSeq);
const same = (a, b) => until(async () => (await synced(a, b), (await seq(a)) === (await seq(b))));
const panel = (p) => p.page.locator("#board-fields");
async function show(p) {
  await p.page.locator("#doc-menu-btn").click();
  await p.page.getByRole("menuitem", { name: "Footprint Fields Table", exact: true }).click();
  await p.page.waitForFunction(() => window.sharedcopper.collab.fieldsTable().table, null, { timeout: 60000 });
}
const table = (p) => ev(p, () => window.sharedcopper.collab.fieldsTable().table);
const col = (t, name) => t.columns.findIndex((c) => c.name === name);
const refs = (t, r) => r.cells[col(t, "Reference")].split(/,\s*/);
const rowOf = (t, ref) => t.rows.find((r) => refs(t, r).includes(ref));
const value = async (p, ref, field) => {
  const t = await table(p);
  return rowOf(t, ref)?.cells[col(t, field)];
};
const act = (p, ...actions) => ev(p, (a) => window.sharedcopper.collab.fieldsTable().act(a).then((t) => ({ ok: t.ok, error: t.error })), actions);
/** The cell of the row with @a ref, as a person sees it. */
async function cell(p, ref, field) {
  const t = await table(p);
  return panel(p).locator(`tr[data-keys="${rowOf(t, ref).keys.join("|")}"] td[data-col="${col(t, field)}"]`).first();
}
async function type(p, ref, field, text) {
  await (await cell(p, ref, field)).dblclick();
  await panel(p).locator(".ft-editor").fill(text);
  await panel(p).locator(".ft-editor").press("Enter");
  return until(async () => (await value(p, ref, field)) === text);
}
const apply = async (p) => {
  await panel(p).getByRole("button", { name: "Apply", exact: true }).click();
  return until(async () => !(await table(p)).edited);
};
const partOf = (p, ref) => ev(p, async (ref) => (await window.sharedcopper.collab.list("FOOTPRINT")).find((f) => f.ref === ref).kiid, ref);
const info = (p, kiid) => ev(p, (k) => window.sharedcopper.collab.info(k), kiid);
const selection = (p) => ev(p, () => window.sharedcopper.collab.tool.selection);
const boardText = (p) => ev(p, () => window.sharedcopper.collab.boardText());

let alice, bob;
try {
  if (["T1", "T2", "T3", "T4", "T5", "T6"].some(runs)) {
    const files = await demo();
    const body = new FormData();
    body.append("pcb", new Blob([files[`${PROJECT}.kicad_pcb`]]), `${PROJECT}.kicad_pcb`);
    body.append("pro", new Blob([files[`${PROJECT}.kicad_pro`]]), `${PROJECT}.kicad_pro`);
    body.append("title", "Fields");
    body.set("org", TEST_ORG);
    const { id } = await (await fetch(`${base}/api/boards`, { method: "POST", body })).json();
    [alice, bob] = await Promise.all(["Alice", "Bob"].map((n) => open(n, `/?doc=${id}`)));
    const start = await boardText(alice);
    const at = await seq(alice);

    await show(alice);
    const first = await table(alice);
    const group = first.rows.find((r) => r.state === "group");
    const expander = () => panel(alice).locator(`tr[data-keys="${group.keys.join("|")}"] .ft-expander`).first();
    await expander().click();
    const opened = await until(async () => (await table(alice)).rows.filter((r) => r.state === "child").length === group.keys.length);
    await alice.page.screenshot({ path: join(out, "t1.png") });
    await expander().click();
    const closed = await until(async () => !(await table(alice)).rows.some((r) => r.state === "child"));
    await (await cell(alice, refs(first, group)[0], "Value")).click();
    const picked = await until(async () => (await selection(alice)).length === group.keys.length && selection(alice));
    step("T1 the table: equal parts in a row that opens and closes, and a row selects its parts", {
      "every footprint is in it": first.symbols === (await ev(alice, () => window.sharedcopper.collab.list("FOOTPRINT"))).length,
      opened: opened !== false,
      closed: closed !== false,
      "its parts are selected": !!picked && [...picked].sort().join() === group.keys.map((k) => k.slice(1)).sort().join(),
      "nothing is sent": (await seq(alice)) === at,
      "no sheets for a board alone": (await panel(alice).getByRole("radio", { name: "Current Sheet Only" }).count()) === 0,
    }, { group, picked, n: first.symbols });

    // (complex_hierarchy: C101 is a part of its own, C104 too)
    await show(bob);
    await type(alice, "C101", "Value", "99uF");
    await panel(alice).getByRole("button", { name: "Add Field…" }).click();
    await panel(alice).locator(".ft-confirm input").fill("MPN");
    await panel(alice).locator(".ft-confirm").getByRole("button", { name: "Add Field", exact: true }).click();
    await until(async () => col(await table(alice), "MPN") >= 0);
    await type(alice, "C101", "MPN", "ABC-123");
    await type(bob, "C102", "Value", "1nF");
    const waiting = { alice: (await table(alice)).edited, bob: (await table(bob)).edited, seq: await seq(alice) };
    // (Bob's change of another part comes in the meantime)
    const c104 = await partOf(bob, "C104");
    await ev(bob, (k) => window.sharedcopper.collab.setProps(k, { Value: "7nF" }).then(() => null), c104);
    await same(alice, bob);
    const followed = await until(async () => (await value(alice, "C104", "Value")) === "7nF");
    const stayed = (await value(alice, "C101", "Value")) === "99uF";
    await alice.page.screenshot({ path: join(out, "t2.png") });
    await apply(alice);
    const said = await panel(alice).locator(".dlg-note").first().textContent();
    await same(alice, bob);
    const c101 = await partOf(bob, "C101");
    const got = await until(async () => (await value(bob, "C101", "MPN")) === "ABC-123" && (await value(bob, "C101", "Value")) === "99uF");
    const texts = [await boardText(alice), await boardText(bob)];
    step("T2 changes wait in the table, follow what others do, and are applied as one edit", {
      "nothing is sent before Apply": waiting.alice && waiting.bob && waiting.seq === at,
      "Bob's change shows in Alice's table": followed !== false,
      "hers are still there": stayed,
      "one edit": (await seq(alice)) === at + 2,
      "Bob's table has them": got !== false,
      "and still his own": (await value(bob, "C102", "Value")) === "1nF" && (await table(bob)).edited,
      "the same board": texts[0] === texts[1] && (await info(bob, c101)).value === "99uF",
      "it says how many": /Applied field changes to \d+ footprints\./.test(said),
    }, { waiting, said, seq: await seq(alice), at });
    await panel(bob).getByRole("button", { name: "Discard Changes" }).click();
    await until(async () => (await table(bob))?.edited === false);

    // (One after the other: what is made again after a crossing has teardrops of its own)
    await ev(alice, () => window.sharedcopper.collab.session.undo().then(() => null));
    await same(alice, bob);
    await ev(bob, () => window.sharedcopper.collab.session.undo().then(() => null));
    await same(alice, bob);
    const undone = [await boardText(alice), await boardText(bob)];
    step("T3 undo takes an applied table back in one step", {
      "for everyone": undone[0] === undone[1],
      "as it was": undone[0] === start,
      "the table has it": (await until(async () => (await value(alice, "C101", "Value")) !== "99uF")) !== false,
    });

    const c102 = await partOf(alice, "C102");
    await ev(alice, (k) => window.sharedcopper.collab.select(k), [c101, c102]);
    await panel(alice).getByRole("radio", { name: "Selection", exact: true }).click();
    const two = await until(async () => (await table(alice)).rows.flatMap((r) => r.keys).length === 2);
    await (await cell(alice, "C101", "Value")).click();
    await alice.page.waitForTimeout(300);
    const kept = (await selection(alice)).length;
    await ev(alice, (k) => window.sharedcopper.collab.select(k), [c104]);
    const one = await until(async () => {
      const t = await table(alice);
      return t.rows.length === 1 && refs(t, t.rows[0]).join() === "C104";
    });
    await panel(alice).getByRole("radio", { name: "Entire Board", exact: true }).click();
    step("T4 the selection's table follows the selection, and leaves it alone", { "the two parts": two !== false, "a row selects nothing": kept === 2, "another selection": one !== false }, { kept });
    await until(async () => (await table(alice)).rows.length > 1);

    await ev(alice, () => window.sharedcopper.client.request("sharedcopper.boardvariant.v1.List", {}).then(() => null));
    await alice.page.locator("#doc-menu-btn").click();
    await alice.page.getByRole("menuitem", { name: "Design Variants", exact: true }).click();
    const variants = alice.page.locator("#board-variants");
    await variants.getByRole("button", { name: "Add Variant…" }).click();
    await variants.locator(".variant-form input").first().fill("Lite");
    await variants.locator(".variant-form").getByRole("button", { name: "Add Variant", exact: true }).click();
    await variants.getByRole("radio", { name: "Lite", exact: true }).click();
    await until(async () => (await ev(alice, () => window.sharedcopper.collab.boardVariants.state.current)) === "Lite");
    const plain = await value(alice, "C101", "Value");
    const noted = await until(() => panel(alice).locator(".variant-note").isVisible());
    await type(alice, "C101", "Value", "1uF");
    await apply(alice);
    await same(alice, bob);
    const inLite = (await info(alice, c101)).value;
    const bobs = (await info(bob, c101)).value;
    await variants.getByRole("radio", { name: "<Default>", exact: true }).click();
    const back = await until(async () => (await value(alice, "C101", "Value")) === plain);
    step("T5 the table is of the design variant shown", { "the variant has it": inLite === "1uF", "and is named over the table": noted !== false, "Bob, at the default, doesn't": bobs === plain, "nor the table, at the default": back !== false }, { plain, inLite, bobs });

    await panel(alice).getByRole("radio", { name: "Grouped By Value", exact: true }).click();
    await until(async () => (await ev(alice, () => window.sharedcopper.collab.fieldsTable().table.settings.name)) !== undefined);
    await panel(alice).getByRole("button", { name: "Save Preset…" }).first().click();
    await panel(alice).locator(".ft-confirm input").fill("Buying");
    await panel(alice).locator(".ft-confirm").getByRole("button", { name: "Save Preset", exact: true }).click();
    // (the chosen one has a check mark before its name)
    const chip = (p) => panel(p).getByRole("radio", { name: /Buying$/ });
    const saved = await until(async () => (await chip(alice).count()) === 1 && (await chip(bob).count()) === 1);
    const chips = [await chip(alice).count(), await chip(bob).count(), await ev(bob, () => [window.sharedcopper.collab.fieldsTable().shown, window.sharedcopper.collab.fieldsTable().presets.bom.map((b) => b.name)])];
    await panel(alice).getByRole("radio", { name: "Export", exact: true }).click();
    const preview = await until(() => ev(alice, () => window.sharedcopper.collab.fieldsTable().preview));
    await alice.page.screenshot({ path: join(out, "t6.png") });
    const params = await ev(alice, () => window.sharedcopper.collab.fieldsTable().asJob("board").params);
    await synced(alice);
    const served = await (await fetch(`${base}/api/boards/${id}/export/bom?${params}`)).text();
    await bob.page.reload();
    await bob.page.waitForFunction(() => window.sharedcopper?.collab?.fieldsTable && window.sharedcopper.collab.session.connected, null, { timeout: 120000 });
    await show(bob);
    await chip(bob).click();
    const remove = panel(bob).getByRole("button", { name: "Delete Preset" }).first();
    await until(async () => remove.isEnabled());
    await remove.click();
    await panel(bob).locator(".ft-confirm").getByRole("button", { name: "Delete Preset", exact: true }).click();
    const gone = await until(async () => (await chip(alice).count()) === 0 && (await chip(bob).count()) === 0);
    step("T6 presets are everyone's, and the export is the server's", {
      "saved, for both": saved !== false,
      "the preview is the server's BOM": !!preview && served.replaceAll("\r\n", "\n").trim() === preview.replaceAll("\r\n", "\n").trim(),
      "deleted by Bob": gone !== false,
    }, { chips, preview: String(preview).slice(0, 300), served: served.slice(0, 300), params });
    await Promise.all([alice, bob].map((p) => p.page.context().close()));
  }

  if (["T7", "T8"].some(runs)) {
    await createDemo(PROJECT);
    const p = await open("Alice", site.projectUrl);
    await show(p);
    const all = (await table(p)).rows.flatMap((r) => r.keys).length;
    await panel(p).getByRole("radio", { name: "Current Sheet Only", exact: true }).click();
    const root = await until(async () => {
      const n = (await table(p)).rows.flatMap((r) => r.keys).length;
      return n > 0 && n < all && n;
    });
    await panel(p).getByRole("radio", { name: "Current Sheet and Down", exact: true }).click();
    const down = await until(async () => (await table(p)).rows.flatMap((r) => r.keys).length === all);
    await p.page.screenshot({ path: join(out, "t7.png") });
    step("T7 in a project the scopes have its sheets", { "the sheet shown": !!root, "and those in it": down !== false }, { all, root });
    await p.page.context().close();

    const phone = await open("Alice", site.projectUrl, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await show(phone);
    const target = await cell(phone, "C101", "Value");
    await target.scrollIntoViewIfNeeded();
    await target.tap();
    await target.tap();
    const editor = panel(phone).locator(".ft-editor");
    await until(async () => (await editor.count()) === 1);
    await phone.page.waitForTimeout(300);
    const edits = await editor.evaluate((e) => e === document.activeElement).catch(() => false);
    const box = await panel(phone).boundingBox();
    await phone.page.screenshot({ path: join(out, "t8.png") });
    step("T8 on a phone the panel fits, and a tap edits a cell", { fits: box.x >= 0 && box.x + box.width <= 390, edits }, { box });
    await phone.page.context().close();
  }
  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
