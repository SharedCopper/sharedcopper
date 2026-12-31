// SPDX-License-Identifier: AGPL-3.0-or-later
// Edit Library Links (app/src/schematic/symbol-links.ts) and Compare with Library (app/src/collab/compare-library.ts) on
// KiCad's complex_hierarchy demo with Alice and Bob. Beside the project's own symbol library, where the capacitor changed
// after it was placed and the 7805 is gone, there is one named "other" that still has both. KiCad's code is tested in
// core-harness/test/library-links-smoke.mjs.
//   L1  Edit Library Links lists each library symbol in use once, the one its library no longer has first; Apply waits for
//       a change
//   L2  Find Missing Symbols finds it in the other library; Apply points the symbols there as one group, which Bob has too;
//       an undo takes it back
//   L3  a symbol that isn't in the library is refused with a reason, and changes nothing; what isn't library:symbol is said
//   C1  Compare with Library on a symbol, from its panel: both drawings at one scale, what differs, and "/" puts one in the
//       other's place
//   C2  Update from Library is one group; the drawings are the same then, on Bob's page too; an undo brings the old one back
//   C3  a symbol the library no longer has is said
//   C4  Compare with Library on a footprint, from its menu
//   V1  someone who can only view compares too, and has no Update
//   P1  phone width (390 px): the dialog and the panel fit
// Usage: as library-editor.mjs
import { join } from "node:path";
import { testAccount } from "../../server/test/test-org.ts";
import { base, context, crashed, createDemo, dataDir, demo, ev, finish, out, pageErrors, PROJECT, renderer, runs, site, step, until, viewer, watch } from "./library-harness.mjs";

async function open(name, o = {}, ctx, view = "sch") {
  const p = watch(name, await (ctx ?? (await context(name, o))).newPage());
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=${view}`);
  await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.project?.session?.connected, null, { timeout: 180000 });
  return p;
}
const seqOf = (p) =>
  ev(p, async () => {
    const { session } = window.sharedcopper.project;
    await session.settled(20000);
    return session.serverSeq;
  });
/** The schematic's items as their fingerprints, once both pages are at the same version. */
const items = (p) => ev(p, async () => (await window.sharedcopper.client.request("sharedcopper.schcollab.v1.List", {})).items.map((i) => `${i.kiid} ${i.fp}`).sort().join("\n"));
const same = async (...pages) => {
  await until(async () => new Set(await Promise.all(pages.map(seqOf))).size === 1);
  return new Set(await Promise.all(pages.map(items))).size === 1;
};
const undo = async (p) => {
  const s = await seqOf(p);
  await ev(p, () => window.sharedcopper.project.session.undo());
  await until(async () => (await seqOf(p)) > s);
};
const symbols = (p, refs) => ev(p, (r) => window.sharedcopper.project.findSymbols(r), refs);
const libIdOf = (p, kiid) => ev(p, async (k) => (await window.sharedcopper.client.request("sharedcopper.schchange.v1.Compare", { kiid: k })), kiid);

const PANEL = "#sch-change-symbols";
const panel = (p) => p.page.locator(PANEL);
const rows = (p) => ev(p, () => window.sharedcopper.project.changeSymbols.links.rows.map((r) => ({ id: r.link.libId, found: !!r.link.found, symbols: r.link.symbols, to: r.input.value })));
const line = (p) => ev(p, (q) => document.querySelector(`${q} [role=status]`)?.textContent ?? "", PANEL);
async function openLinks(p) {
  await ev(p, () => window.sharedcopper.project.changeSymbols.show("links"));
  await until(async () => (await rows(p)).length > 0);
}
const applyButton = (p) => panel(p).locator(".dlg-actions .primary-btn");

const dialog = (p, kind) => p.page.locator(`#compare-${kind}`);
/** What the dialog shows. */
const compared = (p, kind) =>
  dialog(p, kind).evaluate((d) => {
    const seen = (el) => !!el && el.getClientRects().length > 0;
    const pictures = [...d.querySelectorAll(".compare-pictures > *")];
    return {
      name: d.querySelector(".compare-name").textContent,
      note: d.querySelector("[role=status]").textContent,
      differences: [...d.querySelectorAll(".compare-differences li")].map((l) => l.textContent),
      pictures: pictures.map((el) => ({ seen: seen(el), drawn: !!el.querySelector("svg *, canvas"), size: ((r) => [Math.round(r.width), Math.round(r.height)])(el.getBoundingClientRect()) })),
      update: ((b) => (b && seen(b) ? { enabled: !b.disabled } : null))(d.querySelector("button[type=submit]")),
      fits: d.getBoundingClientRect().right <= innerWidth && d.getBoundingClientRect().left >= 0 && d.scrollWidth <= d.clientWidth + 1,
    };
  });
/** Select a symbol and press its panel's Compare with Library…. */
async function compareSymbol(p, kiid) {
  await ev(p, (k) => window.sharedcopper.project.showAndSelect([k]), kiid);
  const b = p.page.getByRole("button", { name: "Compare with Library…" }).first();
  await b.waitFor({ timeout: 20000 });
  await b.click();
  await dialog(p, "symbol").waitFor({ timeout: 30000 });
}
const close = async (p, kind) => {
  await dialog(p, kind).getByRole("button", { name: "Close", exact: true }).click();
  await until(async () => !(await dialog(p, kind).isVisible()));
};

let alice, bob;
try {
  const files = await demo();
  const text = Buffer.from(files[`${PROJECT}.kicad_sym`]).toString().replaceAll("\r\n", "\n");
  const symbol = (id) => {
    const from = text.indexOf(`\n\t(symbol "${id}"`);
    return text.slice(from, text.indexOf("\n\t)", from) + 3);
  };
  // The capacitor's plates are further apart than when it was placed
  const plates = symbol("C").replace("(xy -2.032 0.762) (xy 2.032 0.762)", "(xy -2.032 1.27) (xy 2.032 1.27)");
  if (plates === symbol("C")) throw new Error("the demo's capacitor isn't as this test knows it");
  await createDemo(PROJECT, {
    "other.kicad_sym": text,
    [`${PROJECT}.kicad_sym`]: text.replace(symbol("C"), plates).replace(symbol("7805"), ""),
    "sym-lib-table": Buffer.from(files["sym-lib-table"]).toString().replace(/\)\s*$/, '  (lib (name "other")(type "KiCad")(uri "${KIPRJMOD}/other.kicad_sym")(options "")(descr ""))\n)\n'),
  });
  alice = await open("Alice");
  bob = await open("Bob");
  const [regulator] = await symbols(alice, ["U101"]);
  const [cap] = await symbols(alice, ["C201"]);

  if (runs("L1") || runs("L2")) {
    await openLinks(alice);
    const list = await rows(alice);
    const summary = await panel(alice).locator(".symbol-links .dlg-note").first().textContent();
    await alice.page.screenshot({ path: join(out, "l1-links.png") });
    step("L1 every library symbol in use is listed once, the missing one first", {
      once: new Set(list.map((r) => r.id)).size === list.length && list.length === 17,
      missing: list[0].id === `${PROJECT}:7805` && !list[0].found && list.slice(1).every((r) => r.found),
      said: summary === "1 library symbol of 17 can't be found.",
      waits: await applyButton(alice).isDisabled(),
    }, { list: list.slice(0, 4), n: list.length, summary });

    const [s0, i0] = [await seqOf(alice), await items(alice)];
    await panel(alice).getByRole("button", { name: "Find Missing Symbols" }).click();
    await until(async () => (await rows(alice))[0].to !== "");
    const found = (await rows(alice))[0];
    const says = await line(alice);
    await applyButton(alice).click();
    await until(async () => (await seqOf(alice)) > s0);
    await until(async () => /linked/.test(await line(alice)));
    const [s1, after, done] = [await seqOf(alice), await rows(alice), await line(alice)];
    const converged = await same(alice, bob);
    const there = (await libIdOf(bob, regulator.uuid));
    await undo(alice);
    const back = await same(alice, bob);
    step("L2 the missing one is found in the other library, and its symbol points there for everyone", {
      found: found.id === `${PROJECT}:7805` && found.to === "other:7805",
      says: /same name/.test(says),
      one: s1 === s0 + 1,
      "all found then": after.every((r) => r.found) && after.some((r) => r.id === "other:7805"),
      done: done === "1 symbol linked to its new library symbol.",
      converged,
      "Bob has it": there?.lib === "other" && there.name === "7805",
      undone: back && (await items(alice)) === i0,
    }, { found, says, s0, s1, done, there: there && { ...there, placed: "", saved: "" } });
  }

  if (runs("L3")) {
    await openLinks(alice);
    const s0 = await seqOf(alice);
    const input = panel(alice).getByRole("textbox", { name: `New library symbol for ${PROJECT}:POT` });
    await input.fill("other");
    await applyButton(alice).click();
    await until(async () => /library:symbol/.test(await line(alice)));
    const asked = await line(alice);
    await input.fill("other:Nothing");
    await applyButton(alice).click();
    await until(async () => (await panel(alice).locator(".report-lines li").count()) > 0);
    const report = await panel(alice).locator(".report-lines li").allTextContents();
    await input.fill("");
    step("L3 what can't be linked is refused with a reason", {
      asked: asked.includes("“other” isn't a library link"),
      reason: report.some((l) => l.includes("other:Nothing") && /not found/.test(l)),
      "nothing changed": (await seqOf(alice)) === s0,
    }, { asked, report });
    await ev(alice, () => window.sharedcopper.project.changeSymbols.toggle());
  }

  if (runs("C1")) {
    await compareSymbol(alice, cap.uuid);
    const both = await compared(alice, "symbol");
    await alice.page.screenshot({ path: join(out, "c1-symbol.png") });
    await alice.page.keyboard.press("/");
    const one = await compared(alice, "symbol");
    await alice.page.keyboard.press("/");
    const other = await compared(alice, "symbol");
    await close(alice, "symbol");
    step("C1 a symbol beside its library's: both drawings, and what differs", {
      named: both.name.includes("C201") && both.name.includes(`${PROJECT}:C`),
      drawn: both.pictures.length === 2 && both.pictures.every((q) => q.seen && q.drawn && q.size[1] > 80),
      "one scale": both.pictures[0].size.join() === both.pictures[1].size.join(),
      differs: both.differences.some((d) => /Graphic item/.test(d)) && /differences? from the library/.test(both.note),
      readable: both.differences.includes("Value: 15nF (library: C)") && both.differences.some((d) => d.endsWith("(library: empty)")),
      "can update": both.update?.enabled === true,
      "in the other's place": one.pictures.filter((q) => q.seen).length === 1 && other.pictures.filter((q) => q.seen).length === 1 && one.pictures[0].seen !== other.pictures[0].seen,
    }, { both, one: one.pictures, other: other.pictures });
  }

  if (runs("C2")) {
    const [s0, i0] = [await seqOf(alice), await items(alice)];
    await compareSymbol(alice, cap.uuid);
    await dialog(alice, "symbol").getByRole("button", { name: "Update from Library" }).click();
    await until(async () => (await seqOf(alice)) > s0);
    await until(async () => !(await dialog(alice, "symbol").isVisible()));
    const closed = !(await dialog(alice, "symbol").isVisible());
    const line = await alice.page.textContent("#status");
    const s1 = await seqOf(alice);
    const converged = await same(alice, bob);
    const [a, b] = [await libIdOf(alice, cap.uuid), await libIdOf(bob, cap.uuid)];
    await undo(alice);
    const back = await same(alice, bob);
    const c = await libIdOf(bob, cap.uuid);
    step("C2 Update from Library gives everyone the library's drawing", {
      one: s1 === s0 + 1,
      converged,
      done: closed && line === "Updated C201 from the library.",
      "same drawing": a.same || a.fieldsOnly === true,
      "Bob's too": b.same || b.fieldsOnly === true,
      undone: back && (await items(alice)) === i0 && c.placed !== b.placed && !c.fieldsOnly,
    }, { closed, line, s0, s1, a: { ...a, placed: "", saved: "" }, c: { ...c, placed: "", saved: "" } });
  }

  if (runs("C3")) {
    await compareSymbol(alice, regulator.uuid);
    const r = await compared(alice, "symbol");
    await close(alice, "symbol");
    step("C3 a symbol its library no longer has is said, with the placed drawing", {
      said: r.note === "The library no longer has 7805.",
      drawn: r.pictures[0].seen && r.pictures[0].drawn && !r.pictures[1].seen,
      "nothing to update": r.update?.enabled !== true,
    }, r);
  }

  if (runs("C4")) {
    await ev(alice, () => window.sharedcopper.project.setMode("board"));
    const fp = await ev(alice, async () => {
      const { hits } = await window.sharedcopper.client.request("sharedcopper.pcbfind.v1.Find", { find: "R201", values: false, texts: false, markers: false, nets: false, wholeWord: true });
      const { collab } = window.sharedcopper;
      await collab.select([hits[0].kiid]);
      await collab.tool.settledSelection();
      return hits[0].kiid;
    });
    const where = () => ev(alice, async (k) => {
      const { collab } = window.sharedcopper;
      const [x, y, w, h] = (await collab.info(k)).bbox;
      const r = collab.view.canvas.getBoundingClientRect(), c = collab.view.worldToCss(x + w / 2, y + h / 2);
      return { x: r.left + c.x, y: r.top + c.y };
    }, fp);
    // (the board's canvas has just come on: its view settles in a frame or two)
    let q = await where();
    await until(async () => {
      const before = q;
      await alice.page.waitForTimeout(100);
      q = await where();
      return Math.hypot(q.x - before.x, q.y - before.y) < 0.5;
    });
    await alice.page.mouse.move(q.x, q.y, { steps: 3 });
    await alice.page.mouse.click(q.x, q.y, { button: "right" });
    await alice.page.waitForSelector('[role="menu"]', { timeout: 10000 });
    await alice.page.screenshot({ path: join(out, "c4-menu.png") });
    await alice.page.locator('[role="menu"] [data-id="compare-fp"]').click();
    await dialog(alice, "footprint").waitFor({ timeout: 30000 });
    const r = await compared(alice, "footprint");
    await alice.page.screenshot({ path: join(out, "c4-footprint.png") });
    await close(alice, "footprint");
    step("C4 a footprint beside its library's, from its menu", {
      named: r.name.includes("R201 ") && r.name.includes(`${PROJECT}:R_Axial`),
      drawn: r.pictures.every((x) => x.seen && x.drawn && x.size[1] > 80),
      said: r.differences.length ? /from the library/.test(r.note) : r.note === "No differences.",
    }, r);
  }

  if (runs("V1")) {
    const vera = await open("Vera", {}, await viewer(testAccount(dataDir, { login: "vera", name: "Vera", role: "viewer" })));
    await ev(vera, (k) => window.sharedcopper.project.compareSymbol.open(k), cap.uuid);
    await dialog(vera, "symbol").waitFor({ timeout: 30000 });
    const r = await compared(vera, "symbol");
    step("V1 someone who can only view compares too, and can't update", { drawn: r.pictures.every((x) => x.drawn), "no update": r.update === null }, r);
    await vera.page.close();
  }

  if (runs("P1")) {
    const phone = await open("Alice", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await ev(phone, (k) => window.sharedcopper.project.compareSymbol.open(k), cap.uuid);
    await dialog(phone, "symbol").waitFor({ timeout: 30000 });
    const r = await compared(phone, "symbol");
    await phone.page.screenshot({ path: join(out, "p1-dialog.png") });
    await close(phone, "symbol");
    await ev(phone, () => window.sharedcopper.project.setMode("sch"));
    await openLinks(phone);
    const wide = await panel(phone).evaluate((el) => el.getClientRects().length > 0 && el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1);
    await phone.page.screenshot({ path: join(out, "p1-links.png") });
    step("P1 on a phone the dialog and the panel fit", { dialog: r.fits && r.pictures.every((x) => x.drawn), panel: wide }, r);
    await phone.page.close();
  }

  step("no page errors", { none: !pageErrors.length }, { pageErrors });
} catch (e) {
  await crashed(e);
} finally {
  await finish();
}
