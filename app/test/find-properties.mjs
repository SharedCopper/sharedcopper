// SPDX-License-Identifier: AGPL-3.0-or-later
// Items by their properties, on KiCad's complex_hierarchy board with Alice and Bob: Find's Properties and Expression
// (app/src/collab/find-properties.ts), the kinds of what is selected (inspector.ts), and Match Properties
// (match-properties.ts), on KiCad's code in the core (core-harness/src/properties_tools.h).
//   Q1  the menu's Items with the Same Properties… opens Find on the selected part's properties; one that must be the
//       same counts, and Select selects those that have it
//   Q2  one that must be different, too; pressed again, it doesn't count
//   Q3  Edit as Expression: the same search as an expression, with the same count, and it finds the same items
//   Q4  an expression typed: names are suggested after "A."; a mistake is told; thinner tracks are found; it is offered
//       again when there is nothing typed
//   Q5  Add to the selection keeps what was selected; Zoom to the items found shows them
//   K1  several kinds selected: a kind's button keeps only that kind, its × deselects it, and so for the locked ones
//   M1  Match Properties: a track's width goes to the track clicked, as one group; Bob has it; the tool stays on;
//       an undo takes it back
//   M2  a box over several tracks: all of them in one group; Esc ends it, with the source selected again
//   M3  Choose Properties…: what is turned off isn't copied, and that is remembered
//   P1  phone width (390 px): the panel fits, with every way to search
// Usage: as library-editor.mjs
import { join } from "node:path";
import { base, context, crashed, createDemo, ev, finish, out, pageErrors, renderer, runs, site, step, until, watch } from "./library-harness.mjs";
import { editsSince } from "./edits-since.mjs";

async function open(name, o = {}) {
  const p = watch(name, await (await context(name, o)).newPage());
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=board`);
  await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.find, null, { timeout: 180000 });
  return p;
}

const seqOf = (p) => ev(p, () => window.sharedcopper.collab.session.serverSeq);
const selection = (p) => ev(p, () => window.sharedcopper.collab.tool.selection.slice().sort());
const selected = (p) =>
  ev(p, async () => {
    const { tool } = window.sharedcopper.collab;
    await tool.settledSelection();
    return tool.selectedItems;
  });
const select = (p, kiids) =>
  ev(p, async (k) => {
    const { tool } = window.sharedcopper.collab;
    await tool.select(k);
    await tool.settledSelection();
  }, kiids);
/** The items @a query is true for; the selection is as before. */
async function itemsOf(p, query) {
  const before = await selection(p);
  const r = await ev(p, (query) => window.sharedcopper.client.request("sharedcopper.pcbfind.v1.ByProperties", { query, select: true }), query);
  await select(p, r.selection);
  const items = await selected(p);
  await select(p, before);
  return items;
}
const same = async (pages) => {
  for (const p of pages) await ev(p, () => window.sharedcopper.collab.session.settled(20000));
  await until(async () => new Set(await Promise.all(pages.map(seqOf))).size === 1);
  return new Set(await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.boardHash())))).size === 1;
};
const count = (p) => ev(p, () => window.sharedcopper.collab.find.properties.count);
/** The count, once it isn't @a before. */
async function counted(p, before = null) {
  await until(async () => (await count(p)) !== before, 10000);
  return count(p);
}
const panel = (p) => p.page.locator("#board-find");
const property = (p, name, how) => panel(p).locator(`.like-row[data-property="${name}"] [data-how="${how}"]`);
const entry = (p) => panel(p).getByRole("combobox", { name: "Expression" });
const way = (p, name) => panel(p).getByRole("radio", { name, exact: true });
const go = (p) => panel(p).locator(".primary-btn:visible");
const said = (p) => panel(p).locator('[role="status"]:visible').textContent();

/** The view @a across mm wide around a point (nm). */
const zoomTo = (p, x, y, across) =>
  ev(
    p,
    async ([x, y, a]) => {
      const { view } = window.sharedcopper.collab;
      const r = document.getElementById("stage").getBoundingClientRect();
      const scale = (a * 1e6) / r.width;
      await view.setViewport(x - (r.width / 2) * scale, y - (r.height / 2) * scale, scale);
    },
    [x, y, across],
  );
async function pointAt(p, x, y) {
  const q = await ev(
    p,
    ([x, y]) => {
      const { view } = window.sharedcopper.collab;
      const c = view.worldToCss(x, y);
      const r = view.canvas.getBoundingClientRect();
      return { x: r.left + c.x, y: r.top + c.y };
    },
    [x, y],
  );
  await p.page.mouse.move(q.x, q.y, { steps: 4 });
  return q;
}
async function click(p, x, y) {
  await pointAt(p, x, y);
  await p.page.mouse.down();
  await p.page.mouse.up();
}
/** The selection's menu, and the entries' ids one after another. */
async function menu(p, item, ...ids) {
  await zoomTo(p, item.x, item.y, 25);
  const q = await pointAt(p, item.x, item.y);
  await p.page.mouse.click(q.x, q.y, { button: "right" });
  await p.page.waitForSelector('[role="menu"]', { timeout: 10000 });
  for (const id of ids) await p.page.locator(`[role="menu"] [data-id="${id}"]`).first().click();
}

try {
  await createDemo("complex_hierarchy");
  const alice = await open("Alice");
  const bob = await open("Bob");

  const parts = await itemsOf(alice, "A.Type == 'Footprint'");
  const byValue = Map.groupBy(parts, (f) => f.value);
  const [value, like] = [...byValue].find(([, of]) => of.length > 1 && of.length < parts.length);
  const kiids = (items) => items.map((i) => i.kiid).sort().join();

  if (runs("Q")) {
    await select(alice, [like[0].kiid]);
    await menu(alice, like[0], "cmd:select-menu", "cmd:selectSimilar");
    await property(alice, "Value", "same").waitFor({ timeout: 10000 });
    const none = await count(alice);
    await property(alice, "Value", "same").click();
    const n = await counted(alice, none);
    await go(alice).click();
    await until(async () => (await selection(alice)).length === like.length, 5000);
    await alice.page.screenshot({ path: join(out, "q1.png") });
    step("Q1 the properties of the selected part; those with the same value are counted, and selected", {
      count: n === like.length,
      selected: (await selection(alice)).join() === kiids(like),
      // (the search is still about the part it started from)
      about: (await ev(alice, () => window.sharedcopper.collab.find.properties.like)).join() === like[0].kiid,
      said: (await said(alice)) === `${n} items selected`,
    }, { value, count: n, said: await said(alice) });

    // Q2
    await property(alice, "Reference", "different").click();
    const others = await counted(alice, n);
    await property(alice, "Reference", "different").click();
    const again = await counted(alice, others);
    await property(alice, "Reference", "different").click();
    await counted(alice, again);
    step("Q2 one that must be different, too; pressed again, it doesn't count", { fewer: others === n - 1, again: again === n }, { others, again });

    // Q3
    await go(alice).click();
    await until(async () => (await selection(alice)).length === n - 1, 5000);
    const found = await selection(alice);
    await panel(alice).getByRole("button", { name: "Edit as Expression" }).click();
    const text = await entry(alice).inputValue();
    const asExpression = await counted(alice);
    await select(alice, []);
    await entry(alice).press("Enter");
    await until(async () => (await selection(alice)).length > 0, 5000);
    step("Q3 the same search as an expression", {
      expression: text.includes(`A.getField('Value') == '${value}'`) && text.includes("A.Reference != "),
      shown: (await way(alice, "Expression").getAttribute("aria-checked")) === "true",
      count: asExpression === n - 1,
      found: (await selection(alice)).join() === found.join(),
    }, { text, asExpression });

    // Q4
    await entry(alice).fill("");
    await entry(alice).pressSequentially("A.Wid");
    const offered = await panel(alice).locator("[role=option]").allTextContents();
    await entry(alice).press("Enter");
    const taken = await entry(alice).inputValue();
    await entry(alice).pressSequentially(" <");
    await until(async () => (await entry(alice).getAttribute("aria-invalid")) === "true", 5000);
    const mistake = { invalid: await entry(alice).getAttribute("aria-invalid"), said: await said(alice) };
    await entry(alice).fill("A.Type == 'Track' && A.Width < 0.41mm");
    await until(async () => (await count(alice)) > 0, 5000);
    const thin = await count(alice);
    await go(alice).click();
    await until(async () => (await selection(alice)).length === thin, 5000);
    const tracks = await selected(alice);
    await entry(alice).fill("");
    const recent = await panel(alice).locator(".expression-start code").first().textContent();
    await alice.page.screenshot({ path: join(out, "q4.png") });
    step("Q4 an expression typed: suggestions, a mistake told, tracks found, and offered again", {
      offered: offered[0] === "Width",
      taken: taken === "A.Width",
      mistake: mistake.invalid === "true" && mistake.said.length > 5,
      found: thin > 0 && tracks.length === thin && tracks.every((t) => t.width < 410000 && /TRACK|ARC/.test(t.class)),
      recent: recent === "A.Type == 'Track' && A.Width < 0.41mm",
    }, { offered, taken, mistake, thin, recent });

    // Q5
    await select(alice, [like[0].kiid]);
    await zoomTo(alice, 0, 0, 5);
    await panel(alice).locator('[data-option="add"]').click();
    await panel(alice).locator('[data-option="zoom"]').click();
    await entry(alice).fill(`A.Reference == '${like[1].reference}'`);
    await until(async () => (await count(alice)) === 1, 5000);
    await go(alice).click();
    await until(async () => (await selection(alice)).length === 2, 5000);
    const both = await selection(alice);
    const visible = await until(
      () =>
        ev(alice, ([x, y]) => {
          const { view } = window.sharedcopper.collab;
          const c = view.worldToCss(x, y);
          const r = document.getElementById("stage").getBoundingClientRect();
          return c.x > 0 && c.y > 0 && c.x < r.width && c.y < r.height;
        }, [like[1].x, like[1].y]),
      5000,
    );
    await panel(alice).locator('[data-option="add"]').click();
    await panel(alice).locator('[data-option="zoom"]').click();
    step("Q5 Add to the selection keeps it; Zoom to the items found shows them", { both: both.join() === kiids(like.slice(0, 2)), visible: visible !== false }, { both });
  }

  const tracks = await itemsOf(alice, "A.Type == 'Track' && A.Layer == 'B.Cu'");
  if (runs("K")) {
    const pill = (name) => alice.page.locator(`#multi-props-breakdown [role=group][aria-label="${name}"]`);
    const locked = parts[0].kiid;
    await select(alice, [locked]);
    await ev(alice, (k) => window.sharedcopper.collab.session.edit(() => window.sharedcopper.client.request("sharedcopper.edit.v1.Lock", { kiids: [k], mode: "lock" })), locked);
    const mixed = [...parts.slice(0, 3), ...tracks.slice(0, 2)];
    await select(alice, mixed.map((i) => i.kiid));
    const pills = await alice.page.locator("#multi-props-breakdown").innerText();
    await alice.page.screenshot({ path: join(out, "k1.png") });
    await pill("2 Tracks").getByRole("button", { name: "2 Tracks", exact: true }).click();
    await until(async () => (await selection(alice)).length === 2, 5000);
    const only = await selection(alice);
    await select(alice, mixed.map((i) => i.kiid));
    await pill("2 Tracks").getByRole("button", { name: "Deselect 2 Tracks" }).click();
    await until(async () => (await selection(alice)).length === 3, 5000);
    const without = await selection(alice);
    await pill("1 locked").getByRole("button", { name: "Deselect 1 locked" }).click();
    await until(async () => (await selection(alice)).length === 2, 5000);
    step("K1 a kind of what is selected: only that, or without it", {
      only: only.join() === kiids(tracks.slice(0, 2)),
      without: without.join() === kiids(parts.slice(0, 3)),
      locked: (await selection(alice)).join() === kiids(parts.slice(1, 3)),
    }, { pills });
    await ev(alice, () => window.sharedcopper.collab.session.undo());
  }

  if (runs("M")) {
    const hint = alice.page.locator(".step-hint:visible");
    const widthOf = async (p, kiid) => (await itemsOf(p, "A.Type == 'Track'")).find((t) => t.kiid === kiid)?.width;
    // A source and a target of different widths, and long enough to click
    const length = (t) => Math.hypot(t.bbox[2], t.bbox[3]);
    const long = tracks.filter((t) => length(t) > 5e6).sort((a, b) => length(b) - length(a));
    const middle = (t) => [t.bbox[0] + t.bbox[2] / 2, t.bbox[1] + t.bbox[3] / 2];
    const target = long[0];
    const source = long.find((t) => t.width !== target.width) ?? long[1];
    if (source.width === target.width) {
      await select(alice, [source.kiid]);
      await ev(alice, (k) => window.sharedcopper.collab.session.edit(() => window.sharedcopper.client.request("sharedcopper.edit.v1.SetProperties", { kiids: [k], values: { Width: 700000 } })), source.kiid);
      source.width = 700000;
    }
    await same([alice, bob]);
    const s0 = await seqOf(alice);
    await select(alice, [source.kiid]);
    const [sx, sy] = middle(source);
    await menu(alice, { x: sx, y: sy }, "cmd:matchProperties");
    await hint.waitFor({ timeout: 10000 });
    const prompt = await hint.innerText();
    const [tx, ty] = middle(target);
    await zoomTo(alice, tx, ty, 30);
    await click(alice, tx, ty);
    await until(async () => (await seqOf(alice)) > s0, 10000);
    const converged = await same([alice, bob]);
    const m1 = { edits: await editsSince(bob, s0), width: await widthOf(bob, target.kiid) };
    await alice.page.screenshot({ path: join(out, "m1.png") });
    const on = await hint.isVisible();
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await until(async () => (await seqOf(alice)) > s0 + 1, 10000);
    await same([alice, bob]);
    step("M1 a track's width goes to the track clicked, as one group; the tool stays; an undo takes it back", {
      group: m1.edits === 1,
      width: m1.width === source.width,
      converged,
      stays: on,
      undone: (await widthOf(bob, target.kiid)) === target.width,
    }, { ...m1, prompt, from: source.width, was: target.width });

    // M2: a box around the target takes what it touches
    const s1 = await seqOf(alice);
    const before = await itemsOf(alice, "A.Type == 'Track'");
    const reach = Math.max(target.bbox[2], target.bbox[3]) / 2 + 2e6;
    await zoomTo(alice, tx, ty, (reach * 3) / 1e6);
    await pointAt(alice, tx + reach, ty + reach);
    await alice.page.mouse.down();
    await pointAt(alice, tx, ty);
    await pointAt(alice, tx - reach, ty - reach);
    await alice.page.screenshot({ path: join(out, "m2.png") });
    await alice.page.mouse.up();
    await until(async () => (await seqOf(alice)) > s1, 10000);
    await same([alice, bob]);
    const now = new Map((await itemsOf(bob, "A.Type == 'Track'")).map((t) => [t.kiid, t.width]));
    const changed = before.filter((t) => now.get(t.kiid) !== t.width);
    const message = await alice.page.textContent("#status");
    // (graphics have a line width too: a board outline in the box takes it as well)
    const taken = await ev(alice, () => window.sharedcopper.collab.session.lastOps.filter((o) => o.type !== "ZONE").length);
    const m2 = await editsSince(bob, s1);
    await alice.page.keyboard.press("Escape");
    await hint.waitFor({ state: "hidden", timeout: 5000 });
    await until(async () => (await selection(alice)).length === 1, 5000);
    step("M2 a box over several tracks: one group; Esc ends it, with the source selected", {
      group: m2 === 1,
      several: changed.length > 1 && changed.every((t) => now.get(t.kiid) === source.width),
      said: taken >= changed.length && message === `Copied to ${taken} items`,
      source: (await selection(alice)).join() === source.kiid,
    }, { edits: m2, changed: changed.length, taken, message });
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    await same([alice, bob]);

    // M3
    const start = async () => {
      await select(alice, [source.kiid]);
      await menu(alice, { x: sx, y: sy }, "cmd:matchProperties");
      await hint.waitFor({ timeout: 10000 });
    };
    await start();
    await hint.getByRole("button", { name: "Choose Properties…" }).click();
    const dialog = alice.page.locator("#match-properties-dialog");
    await dialog.waitFor({ timeout: 5000 });
    await dialog.getByRole("button", { name: "Clear All" }).click();
    await alice.page.screenshot({ path: join(out, "m3.png") });
    await dialog.getByRole("button", { name: "Done" }).click();
    await dialog.waitFor({ state: "hidden", timeout: 5000 });
    await until(async () => (await hint.innerText()).startsWith("Choose what"), 5000);
    const none = await hint.innerText();
    const s2 = await seqOf(alice);
    await zoomTo(alice, tx, ty, 30);
    await click(alice, tx, ty);
    await until(async () => /at least one/.test(await alice.page.textContent("#status")), 5000);
    const refused = await alice.page.textContent("#status");
    await alice.page.keyboard.press("Escape");
    await start();
    const remembered = await hint.innerText();
    await alice.page.keyboard.press("Escape");
    step("M3 what is turned off isn't copied, and that is remembered", {
      nothing: (await seqOf(alice)) === s2 && (await widthOf(alice, target.kiid)) === target.width,
      told: /at least one/.test(refused),
      remembered: none.startsWith("Choose what to copy") && remembered.startsWith("Choose what to copy"),
    }, { none, refused, remembered });
  }

  if (runs("P1")) {
    const phone = await open("Carol", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await select(phone, [like[0].kiid]);
    const fits = {};
    for (const mode of ["properties", "expression", "text"]) {
      await ev(phone, (m) => window.sharedcopper.collab.find.open(m), mode);
      await phone.page.waitForTimeout(500);
      fits[mode] = await ev(phone, () => {
        const el = document.getElementById("board-find");
        const r = el.getBoundingClientRect();
        return el.scrollWidth <= el.clientWidth && r.left >= 0 && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
      });
      await phone.page.screenshot({ path: join(out, `p1-${mode}.png`) });
    }
    step("P1 phone width: the panel fits", fits);
  }
  step("no page errors", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
