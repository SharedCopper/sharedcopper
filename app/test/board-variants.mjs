// SPDX-License-Identifier: AGPL-3.0-or-later
// Design variants on boards (app/src/collab/board-variants.ts, schematic/variants-panel.ts, core-harness/src/board_variants.h)
// on KiCad's complex_hierarchy demo, with Alice and Bob:
//   V1  a board alone: a variant added in the panel is one edit; Bob has it too; Alice shows it, Bob the default
//   V2  what Alice changes meanwhile (a value, Do not Populate) is the variant's: Bob sees it once he shows it, and the
//       default is as before; the Properties panel says so; Bob's own edit of the default stays out of the variant
//   V3  undo takes a variant's change back for everyone, and leaves what others changed; renamed, the one shown stays shown; deleted, the default is
//   V4  Fabrication Outputs and Export 3D offer the variants, the one shown first: its BOM has its value, the default's
//       doesn't; drill files are the same for each, so nothing is offered
//   V5  in a project the variants are the schematic's: the board's panel lists them after Update PCB from Schematic, says
//       so until then, and one variant is shown in both, whichever panel it is chosen in; a reload remembers it
//   V6  on a phone's width the panel fits
// Usage: as library-editor.mjs
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { TEST_ORG } from "../../server/test/test-org.ts";
import { base, context, crashed, createDemo, demo, ev, finish, out, pageErrors, PROJECT, renderer, runs, site, step, until, watch } from "./library-harness.mjs";

async function open(name, path) {
  const p = watch(name, await (await context(name)).newPage());
  await p.page.goto(`${base}${path}${path.includes("?") ? "&" : "?"}name=${name}&renderer=${renderer}`);
  await p.page.waitForFunction((project) => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.boardVariants && (!project || window.sharedcopper.project?.session?.connected), !path.includes("doc="), { timeout: 180000 });
  return p;
}
const synced = (...pages) => Promise.all(pages.map((p) => ev(p, () => Promise.all([window.sharedcopper.collab.session.settled(20000), window.sharedcopper.project?.session.settled(20000)]).then(() => null))));
const seq = (p) => ev(p, () => window.sharedcopper.collab.session.serverSeq);
const same = (a, b) => until(async () => (await synced(a, b), (await seq(a)) === (await seq(b))));
const state = (p) => ev(p, () => window.sharedcopper.collab.boardVariants.state);
const names = async (p) => (await state(p)).variants.map((v) => v.name).join();
const panel = (p, of = "board") => p.page.locator(`#${of}-variants`);
async function menu(p, item) {
  await p.page.locator("#doc-menu-btn").click();
  await p.page.getByRole("menuitem", { name: item, exact: true }).click();
}
const show = async (p, name, of = "board") => {
  await panel(p, of).getByRole("radio", { name, exact: true }).click();
  await p.page.waitForFunction(([of, name]) => (of === "board" ? window.sharedcopper.collab.boardVariants : window.sharedcopper.project.variants).state.current === (name === "<Default>" ? "" : name), [of, name], { timeout: 30000 });
};
const form = (p, of = "board") => panel(p, of).locator(".variant-form");
const partOf = (p, ref) => ev(p, async (ref) => (await window.sharedcopper.collab.list("FOOTPRINT")).find((f) => f.ref === ref).kiid, ref);
const valueOf = (p, kiid) => ev(p, (k) => window.sharedcopper.collab.info(k).then((i) => i.value), kiid);
const boardText = (p) => ev(p, () => window.sharedcopper.collab.boardText());
/** What Fabrication Outputs' @a output saves, as text, and the variant that was chosen when it was opened. */
async function generate(p, output, variant) {
  if (!(await ev(p, () => window.sharedcopper.collab.fabOutputs.shown))) await menu(p, "Fabrication Outputs…");
  await p.page.locator("#fab-outputs .fab-outputs").getByRole("radio", { name: output, exact: true }).click();
  const offered = p.page.locator('#fab-outputs [data-option="variant"]');
  const at = (await offered.count()) ? await offered.locator('[aria-checked="true"]').textContent() : null;
  if (variant) await offered.getByRole("radio", { name: variant, exact: true }).click();
  const [d] = await Promise.all([p.page.waitForEvent("download", { timeout: 120000 }), p.page.locator("#fab-outputs button[type=submit]").click()]);
  return { at, text: (await readFile(await d.path())).toString("latin1") };
}

let alice, bob;
try {
  if (["V1", "V2", "V3", "V4"].some(runs)) {
    const files = await demo();
    const body = new FormData();
    body.append("pcb", new Blob([files[`${PROJECT}.kicad_pcb`]]), `${PROJECT}.kicad_pcb`);
    body.append("pro", new Blob([files[`${PROJECT}.kicad_pro`]]), `${PROJECT}.kicad_pro`);
    body.append("title", "Variants");
    body.set("org", TEST_ORG);
    const { id } = await (await fetch(`${base}/api/boards`, { method: "POST", body })).json();
    [alice, bob] = await Promise.all(["Alice", "Bob"].map((n) => open(n, `/?doc=${id}`)));
    const at = await seq(alice);
    await menu(alice, "Design Variants");
    const none = await until(async () => (await panel(alice).textContent()).includes("No design variants yet"));
    await panel(alice).getByRole("button", { name: "Add Variant…" }).click();
    await form(alice).locator("input").first().fill("Lite");
    await form(alice).locator("input").nth(1).fill("Without the radio");
    await form(alice).getByRole("button", { name: "Add Variant", exact: true }).click();
    await until(async () => (await names(alice)) === "Lite");
    await same(alice, bob);
    await until(async () => (await names(bob)) === "Lite");
    await show(alice, "Lite");
    await alice.page.screenshot({ path: join(out, "v1.png") });
    const now = { alice: await state(alice), bob: await state(bob), seq: await seq(alice) };
    step("V1 a variant added in the panel is one edit; Bob has it too; Alice shows it, Bob the default", {
      "none at first": none !== false,
      "one edit": now.seq === at + 1,
      "Bob has it": now.bob.variants[0]?.description === "Without the radio",
      "Bob shows the default": now.alice.current === "Lite" && now.bob.current === "",
    }, { at, now });

    const part = await partOf(alice, "C201");
    const was = await valueOf(alice, part);
    await ev(alice, (k) => window.sharedcopper.collab.select([k]), part);
    const note = alice.page.locator("#inspector-card .variant-note");
    const said = await note.textContent();
    await alice.page.locator("#prop-value").fill("123uF");
    await alice.page.locator("#prop-value").press("Enter");
    await until(async () => (await valueOf(alice, part)) === "123uF");
    await ev(alice, (k) => window.sharedcopper.collab.setProps(k, { "Do not Populate": true }).then(() => null), part);
    await same(alice, bob);
    const bobs = await valueOf(bob, part);
    // (Bob, at the default, changes its value)
    await ev(bob, (k) => window.sharedcopper.collab.setProps(k, { Value: "99nF" }).then(() => null), part);
    await same(alice, bob);
    const kept = await valueOf(alice, part);
    await menu(bob, "Design Variants");
    await show(bob, "Lite");
    const seen = await valueOf(bob, part);
    await show(bob, "<Default>");
    const texts = [await boardText(alice), await boardText(bob)];
    await alice.page.screenshot({ path: join(out, "v2.png") });
    step("V2 what changes while a variant is shown is the variant's, for everyone", {
      "it says so": said.includes('"Lite"'),
      "Bob's default is as before": bobs === was,
      "Bob's edit stays out of the variant": kept === "123uF" && (await valueOf(bob, part)) === "99nF",
      "Bob sees it in the variant": seen === "123uF",
      "the same board": texts[0] === texts[1],
      "Do not Populate too": /\(variant\s+\(name "Lite"\)[^]*?\(dnp yes\)/.test(texts[1]),
    }, { was, said, bobs, kept, seen });

    if (runs("V4")) {
      const mine = await generate(alice, "BOM");
      const theirs = await generate(alice, "BOM", "<Default>");
      const drill = await generate(alice, "Drill Files");
      await menu(alice, "Fabrication Outputs…");
      await alice.page.locator("#fab-outputs .fab-outputs").getByRole("radio", { name: "BOM", exact: true }).click();
      await alice.page.screenshot({ path: join(out, "v4.png") });
      await ev(alice, () => window.sharedcopper.collab.fabOutputs.close());
      await menu(alice, "Export 3D…");
      const in3d = await alice.page.locator('#export-3d [data-option="variant"] [aria-checked="true"]').textContent();
      await alice.page.screenshot({ path: join(out, "v4-3d.png") });
      await alice.page.keyboard.press("Escape");
      step("V4 the exports offer the variants, the one shown first", {
        "of the one shown": mine.at === "Lite" && mine.text.includes("123uF"),
        "of the default": !theirs.text.includes("123uF") && theirs.text.includes("99nF"),
        "not for drill files": drill.at === null,
        "Export 3D": in3d === "Lite",
      }, { mine: mine.text.slice(0, 600), at: [mine.at, theirs.at, drill.at, in3d] });
    }

    await ev(alice, () => window.sharedcopper.collab.session.undo().then(() => null));
    await same(alice, bob);
    const undone = [await boardText(alice), await boardText(bob)];
    await panel(alice).getByRole("button", { name: "Rename…" }).click();
    await form(alice).locator("input").fill("Basic");
    await form(alice).getByRole("button", { name: "Rename", exact: true }).click();
    await until(async () => (await names(alice)) === "Basic");
    await same(alice, bob);
    await until(async () => (await names(bob)) === "Basic");
    const renamed = { alice: await state(alice), value: await valueOf(alice, part) };
    await panel(alice).getByRole("button", { name: "Delete…" }).click();
    await form(alice).getByRole("button", { name: "Delete Variant" }).click();
    await until(async () => (await names(alice)) === "");
    await same(alice, bob);
    await until(async () => (await names(bob)) === "");
    const gone = { alice: await state(alice), value: await valueOf(alice, part), note: await note.isVisible() };
    step("V3 undone for everyone; renamed, it stays shown; deleted, the default is", {
      "undone for both": undone[0] === undone[1] && !undone[0].includes("(dnp yes)"),
      renamed: renamed.alice.current === "Basic" && renamed.value === "123uF",
      deleted: gone.alice.current === "" && gone.value === "99nF" && !gone.note,
      "Bob's too": (await names(bob)) === "",
    }, { renamed, gone });
    await Promise.all([alice.ctx.close(), bob.ctx.close()]);
  }

  if (["V5", "V6"].some(runs)) {
    await createDemo(PROJECT);
    alice = await open("Alice", `${site.projectUrl}?view=split`);
    await ev(alice, () => window.sharedcopper.project.variants.show().then(() => null));
    await panel(alice, "sch").getByRole("button", { name: "Add Variant…" }).click();
    await form(alice, "sch").locator("input").first().fill("Lite");
    await form(alice, "sch").getByRole("button", { name: "Add Variant", exact: true }).click();
    await until(() => ev(alice, () => window.sharedcopper.project.variants.state.variants.length === 1));
    await show(alice, "Lite", "sch");
    await menu(alice, "Design Variants");
    const badge = () => alice.page.locator("#view-variant").textContent();
    const before = { state: await state(alice), text: await panel(alice).innerText(), badge: await badge() };
    await alice.page.screenshot({ path: join(out, "v5-before.png") });
    await panel(alice).getByRole("button", { name: "Update PCB from Schematic…" }).click();
    const update = alice.page.locator("#sch-update-pcb").getByRole("button", { name: "Update PCB", exact: true });
    await until(async () => (await update.count()) && (await update.isEnabled()));
    await update.click();
    await until(async () => (await state(alice)).current === "Lite", 60000);
    const after = { state: await state(alice), text: await panel(alice).innerText(), badge: await badge() };
    await ev(alice, () => window.sharedcopper.project.updatePcb.hide());
    // (a symbol's properties say which variant they are of)
    const symbol = await ev(alice, async () => {
      const { project } = window.sharedcopper;
      await project.tools.select([(await project.items()).find((i) => i.class === "SCH_SYMBOL" && i.ref === "C101").kiid]);
    }).then(() => until(async () => (await alice.page.locator("#sch-props .variant-note").textContent()).includes('"Lite"'), 10000));
    await show(alice, "<Default>");
    const both = await until(() => ev(alice, () => window.sharedcopper.project.variants.state.current === "" && document.getElementById("view-variant").hidden));
    await show(alice, "Lite");
    await until(() => ev(alice, () => window.sharedcopper.project.variants.state.current === "Lite"));
    await alice.page.screenshot({ path: join(out, "v5.png") });
    await synced(alice);
    await alice.page.reload();
    const back = await until(() => ev(alice, () => window.sharedcopper?.collab?.boardVariants?.state.current === "Lite" && window.sharedcopper.project?.variants?.state.current === "Lite"), 120000);
    step("V5 a project's variants are the schematic's, and one is shown in both", {
      "said until the update": before.state.current === "" && before.text.includes('doesn\'t have "Lite" yet'),
      "not changed here": /Manage variants in the schematic/.test(after.text) && !/Add Variant|Rename…|Delete…/.test(after.text),
      "the status bar names it": before.badge === "Variant: Lite (schematic only)" && after.badge === "Variant: Lite",
      "there after it, and shown": after.state.variants[0]?.name === "Lite" && after.state.current === "Lite",
      "the schematic's properties say so": symbol !== false,
      "chosen on the board, shown on the schematic": both !== false,
      "remembered": back !== false,
    }, { before, after, both, back });

    if (runs("V6")) {
      await alice.page.setViewportSize({ width: 390, height: 844 });
      await ev(alice, () => window.sharedcopper.views.use("board"));
      await ev(alice, () => window.sharedcopper.collab.boardVariants.show().then(() => null));
      await alice.page.waitForTimeout(500);
      await alice.page.screenshot({ path: join(out, "v6.png") });
      const fits = await ev(alice, () => {
        const host = document.querySelector("#board-variants");
        const b = host.getBoundingClientRect();
        return { shown: b.width > 0 && b.height > 0, left: b.left, right: b.right, over: [...host.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length, scroll: document.documentElement.scrollWidth };
      });
      step("V6 on a phone's width the panel fits", { fits: fits.shown && fits.left >= 0 && fits.right <= 391 && !fits.over && fits.scroll <= 391 }, fits);
    }
  }
  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
