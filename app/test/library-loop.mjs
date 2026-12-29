// SPDX-License-Identifier: AGPL-3.0-or-later
// M12 d end to end: between a design and its libraries, with the document server (data dir) and headless Chromium pages of
// Alice and Bob, in a project of KiCad's complex_hierarchy demo (it has libraries of its own).
//   F1  Add Footprint: typing and Enter at once places what was typed; the arrow keys move the pick
//   F2  a symbol's footprint, chosen in the schematic: the one it has first, what fits the symbol, one undo
//   F3  nothing fits: the way to see the rest
//   F4  a footprint chosen in Symbol Properties, in the symbol editor, from the project's footprint library
//   F5  Change Footprint: the footprint it has first; this one, or all with its value
//   E1  from the board: the selected footprint in the footprint editor, by the link, the menu, and the key
//   E2  from the schematic: the selected symbol in the symbol editor, by the link and the key
//   C1  Save a Copy: a symbol of the project's library into a new library of the project's, which opens at it
//   C2  the same name again is refused with a free one; whoever has that library open sees the copy come in
//   C3  a footprint of one of KiCad's libraries into a new library of one's own
//   U1  In use: a footprint changed in its editor goes to the board from there, one or all, at once; one undo each on the board
//   U2  the same for a symbol and the schematic, and a copy of it (Save and Open) used for the symbol it was opened from
//   U3  whoever can only look at the board isn't offered it
//   P1  phone width (390 px)
//
//   node library-loop.mjs <library-editor.mjs's arguments>
import { join } from "node:path";
import { api, base, context, crashed, createProject, ev, fileOf, finish, openLibrary, out, pageErrors, renderer, row, runs, site, step, until, watch } from "./library-harness.mjs";

const OWN = "complex_hierarchy";
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });

async function openProject(name, o = {}) {
  const p = watch(name, await (o.ctx ?? (await context(name, o.context))).newPage());
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}`);
  await p.page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session && window.sharedcopper.collab?.session, null, { timeout: 180000 });
  return p;
}

// ---- The footprint chooser
const opened = (p, id) => p.page.waitForSelector(`${id}[open]`, { timeout: 60000 });
const gone = (p, id) => p.page.waitForSelector(`${id}:not([open])`, { state: "attached", timeout: 30000 });
/** What the chooser @a id shows, once the footprint picked is drawn. */
async function chooser(p, id) {
  await p.page.waitForFunction((d) => document.querySelector(d).getAttribute("aria-busy") === "false", id, { timeout: 30000 });
  return ev(p, (d) => {
    const dialog = document.querySelector(d);
    const options = [...dialog.querySelectorAll("[role=option]")];
    return {
      ids: options.map((o) => o.dataset.id),
      picked: options.find((o) => o.getAttribute("aria-selected") === "true")?.dataset.id ?? null,
      drawn: dialog.querySelector("canvas").getAttribute("aria-label"),
      count: dialog.querySelector(".fp-count").textContent,
      info: dialog.querySelector(".fp-info").textContent,
      none: dialog.querySelector(".sym-none")?.textContent ?? null,
      filters: Object.fromEntries([...dialog.querySelectorAll("[data-filter]")].filter((s) => !s.hidden).map((s) => [s.dataset.filter, `${s.textContent}: ${s.getAttribute("aria-checked")}`])),
    };
  }, id);
}
/** Search, and what the list has once it is that search's. */
async function find(p, id, query) {
  await p.page.fill(`${id} input[type=search]`, query);
  await p.page.waitForTimeout(250); // (the search runs after a pause in typing)
  return chooser(p, id);
}
const FIELD = "#fp-field-chooser";
const fieldOf = (p, ref, name = "Footprint") => ev(p, async ([r, n]) => {
  const { project } = window.sharedcopper;
  await window.sharedcopper.project.inspector.show(r);
  return project.inspector.shown?.fields?.find((f) => f.name === n)?.text ?? null;
}, [ref, name]);

/** A symbol of the sheet shown whose footprint is @a like: selected, with its panel up. */
async function selectSymbol(p, like) {
  await ev(p, () => window.sharedcopper.project.setMode("sch"));
  const kiid = await ev(p, async (src) => {
    const { project } = window.sharedcopper;
    const { items } = await window.sharedcopper.client.request("sharedcopper.schcollab.v1.List", {});
    const { file } = project.pane.current;
    for (const i of items.filter((x) => x.parent === file)) {
      await project.inspector.show(i.kiid);
      const f = project.inspector.shown?.fields?.find((x) => x.name === "Footprint");
      if (f && new RegExp(src).test(f.text)) return i.kiid;
    }
    return null;
  }, like.source);
  if (!kiid) throw new Error(`no symbol with a footprint like ${like}`);
  await ev(p, (k) => window.sharedcopper.project.inspector.select([k]), kiid);
  return kiid;
}
/** The page a new tab opened by @a act shows, once it's the library editor's. */
async function newTab(p, act) {
  const [page] = await Promise.all([p.page.context().waitForEvent("page", { timeout: 15000 }), act()]);
  await page.waitForFunction(() => window.sharedcopperLibrary?.editor.current, null, { timeout: 120000 });
  const at = { url: decodeURIComponent(page.url().replace(base, "")), name: await page.evaluate(() => window.sharedcopperLibrary.editor.current.name) };
  await page.close();
  return at;
}

try {
  await createProject(`${OWN}.kicad_sym`, {}, "sharedcopper.symlibdoc.v1");
  const alice = await openProject("Alice");
  const collab = (p, fn, arg) => ev(p, fn, arg);

  if (runs("F1")) {
    await ev(alice, () => window.sharedcopper.project.setMode("board"));
    await alice.page.click("#add-footprint");
    await opened(alice, "#fp-chooser");
    const first = await chooser(alice, "#fp-chooser");
    await alice.page.keyboard.press("ArrowDown");
    await alice.page.keyboard.press("ArrowDown");
    const third = await chooser(alice, "#fp-chooser");
    const focused = await ev(alice, () => document.activeElement.id);
    await shot(alice, "f1-add-footprint");
    // (No pause between the last letter and Enter)
    await alice.page.keyboard.type("Resistor_SMD:R_0603_1608Metric");
    await alice.page.keyboard.press("Enter");
    await gone(alice, "#fp-chooser");
    await alice.page.waitForFunction(() => window.sharedcopper.collab.placeTool.pending, null, { timeout: 15000 });
    const pending = await collab(alice, () => {
      const { lib, name } = window.sharedcopper.collab.placeTool.pending;
      window.sharedcopper.collab.placeTool.cancel();
      return `${lib}:${name}`;
    });
    step("F1 Add Footprint: the arrow keys move the pick; typing and Enter at once places what was typed", {
      first: first.picked === first.ids[0] && first.drawn === first.picked,
      own: first.ids[0].startsWith(`${OWN}:`),
      moved: third.picked === first.ids[2] && third.drawn === third.picked,
      stillTyping: focused === "fp-search",
      noFilters: Object.keys(first.filters).length === 0,
      placed: pending === "Resistor_SMD:R_0603_1608Metric",
    }, { picked: first.picked, third: third.picked, pending });
  }

  if (runs("F2") || runs("F3")) {
    const kiid = await selectSymbol(alice, /DIP-8/);
    const { symbol } = await ev(alice, () => window.sharedcopper.project.inspector.shown);
    const was = await fieldOf(alice, kiid);
    await alice.page.click("#sch-props .choose-btn");
    await opened(alice, FIELD);
    const now = await chooser(alice, FIELD);
    await shot(alice, "f2-choose-footprint");
    await alice.page.click(`${FIELD} [data-filter=pins]`);
    const anyPads = await chooser(alice, FIELD);
    await alice.page.click(`${FIELD} [data-filter=pins]`);
    const dip = await find(alice, FIELD, "DIP-8_W7.62mm_Socket");
    if (runs("F2")) {
      const target = "Package_DIP:DIP-8_W7.62mm_Socket";
      await alice.page.click(`${FIELD} [data-id="${target}"]`);
      await alice.page.click(`${FIELD} button[type=submit]`);
      await gone(alice, FIELD);
      const changed = await until(async () => (await fieldOf(alice, kiid)) === target, 10000);
      await ev(alice, () => window.sharedcopper.project.session.undo());
      const undone = await until(async () => (await fieldOf(alice, kiid)) === was, 10000);
      step("F2 a symbol's footprint: the one it has first, then what fits the symbol; one undo", {
        needs: symbol.pins === 8 && symbol.filters.length > 0,
        first: now.ids[0] === was && now.picked === was,
        filters: now.filters.pins === "8 pads: true" && now.filters.filters?.endsWith("true") === true,
        fewer: Number(now.count.split(" of ")[1].replace(/,/g, "")) < Number(anyPads.count.split(" of ")[1].replace(/,/g, "")),
        kept: anyPads.picked === was,
        listed: dip.ids.includes(target),
        changed,
        undone,
      }, { symbol, was, ids: now.ids.slice(0, 5), counts: [now.count, anyPads.count] });
    }
    if (runs("F3")) {
      if (runs("F2")) {
        await selectSymbol(alice, /DIP-8/);
        await alice.page.click("#sch-props .choose-btn");
        await opened(alice, FIELD);
      }
      const nothing = await find(alice, FIELD, "R_0603_1608Metric");
      await shot(alice, "f3-nothing-fits");
      await alice.page.click(`${FIELD} .sym-none button`);
      const all = await chooser(alice, FIELD);
      await alice.page.click(`${FIELD} button:text-is("Cancel")`);
      await gone(alice, FIELD);
      // (What the user set for the filters stays)
      await alice.page.click("#sch-props .choose-btn");
      await opened(alice, FIELD);
      const again = await chooser(alice, FIELD);
      await alice.page.click(`${FIELD} button:text-is("Cancel")`);
      await gone(alice, FIELD);
      step("F3 nothing fits the symbol: the way to see the rest, for this time", {
        nothing: nothing.ids.length === 0 && /No matching footprint/.test(nothing.none ?? ""),
        all: all.ids.includes("Resistor_SMD:R_0603_1608Metric") && all.filters.pins === "8 pads: false",
        again: again.filters.pins === "8 pads: true",
      }, { nothing: nothing.none, all: all.ids.length });
    }
  }

  if (runs("F4")) {
    const lib = await openLibrary("Alice", { ctx: alice.page.context(), url: `${site.projectUrl}/-/symbols/${OWN}.kicad_sym` });
    const names = await ev(lib, () => [...document.querySelectorAll("#parts [role=option] .lib-part-name")].map((e) => e.textContent));
    await row(lib, names[0]).click();
    await lib.page.click('#part-info .lib-actions button:text-is("Symbol Properties…")');
    await lib.page.waitForSelector("#symbol-properties[open]");
    await lib.page.click('#symbol-properties [role=radio]:text-is("Fields")');
    await lib.page.click("#symbol-properties .symbol-fields .choose-btn");
    await opened(lib, FIELD);
    for (const name of ["filters", "pins"]) if (await lib.page.locator(`${FIELD} [data-filter=${name}][aria-checked=true]`).isVisible()) await lib.page.click(`${FIELD} [data-filter=${name}]`);
    const own = await find(lib, FIELD, `${OWN}:`);
    await shot(lib, "f4-symbol-properties");
    const target = own.ids[0];
    await lib.page.click(`${FIELD} button[type=submit]`);
    await gone(lib, FIELD);
    const typed = await lib.page.inputValue('#symbol-properties input[aria-label="Footprint: value"]');
    await lib.page.click("#symbol-properties button[type=submit]");
    await lib.page.waitForSelector("#symbol-properties", { state: "detached", timeout: 30000 });
    const saved = await ev(lib, async () => {
      const { client, editor } = window.sharedcopperLibrary;
      const r = await client.request("sharedcopper.symlibdoc.v1.Properties", { op: "get", kiid: editor.current.kiid });
      return r.fields.find((f) => f.name === "Footprint").text;
    });
    await lib.page.close();
    step("F4 Symbol Properties: a footprint from the project's own library", { own: !!target?.startsWith(`${OWN}:`), typed: typed === target, saved: saved === target }, { target, typed, saved, names: names.slice(0, 5) });
  }

  // ---- Save a Copy
  const COPY = "#save-copy";
  const askCopy = async (p) => {
    await p.page.click('#part-info .lib-actions button:text-is("Save a Copy…")');
    await p.page.waitForSelector(`${COPY}[open]`, { timeout: 30000 });
  };
  const copyInto = (p, name) => p.page.click(`${COPY} [role=option]:has(.sym-name:text-is("${name}"))`);
  const field = (p, label) => p.page.locator(`${COPY} label.field`, { hasText: label }).locator("input");
  /** The library page after Save and Open: another library, at the copy. */
  const landed = async (p, part, path) => {
    await p.page.waitForURL((u) => decodeURIComponent(u.pathname).endsWith(path), { timeout: 30000 });
    await p.page.waitForFunction((n) => window.sharedcopperLibrary?.editor.current?.name === n && !document.body.classList.contains("lib-loading"), part, { timeout: 120000 });
    return decodeURIComponent(new URL(p.page.url()).pathname);
  };

  if (runs("C1") || runs("C2")) {
    const lib = await openLibrary("Alice", { ctx: alice.page.context(), url: `${site.projectUrl}/-/symbols/${OWN}.kicad_sym` });
    const part = "LM358N";
    await row(lib, part).click();
    await lib.page.waitForFunction((n) => window.sharedcopperLibrary.editor.current.name === n, part);
    await askCopy(lib);
    const offered = await ev(lib, (d) => [...document.querySelectorAll(`${d} [role=option] .sym-name`)].map((e) => e.textContent), COPY);
    await copyInto(lib, "New library…");
    await field(lib, "Library name").fill("a/b");
    await lib.page.click(`${COPY} button[type=submit]`);
    await lib.page.waitForFunction((d) => document.querySelector(`${d} .dlg-error`).textContent, COPY);
    const badName = await lib.page.textContent(`${COPY} .dlg-error`);
    await field(lib, "Library name").fill("Copies");
    await shot(lib, "c1-save-a-copy");
    await lib.page.click(`${COPY} button[type=submit]`);
    const at = await landed(lib, part, "Copies.kicad_sym");
    const files = await api("");
    const table = await fileOf("sym-lib-table");
    const text = await fileOf("libs/Copies.kicad_sym");
    const created = await ev(lib, () => window.sharedcopperLibrary.editor.rows.length);
    if (runs("C1"))
      step("C1 Save a Copy: into a new library of the project's, in its table; the copy opens there", {
        offered: offered.at(-1) === "New library…" && !offered.includes(OWN),
        badName: /can't start or end with a period/.test(badName),
        at: at === `${site.projectUrl}/-/symbols/libs/Copies.kicad_sym`,
        table: table.includes("${KIPRJMOD}/libs/Copies.kicad_sym") && table.includes(OWN),
        file: files.files.some((f) => f.path === "libs/Copies.kicad_sym") && text.includes(`(symbol "${part}"`),
        alone: created === 1,
      }, { offered, badName, at, table, head: text.slice(0, 200) });
    if (runs("C2")) {
      const bob = await openLibrary("Bob", { url: `${site.projectUrl}/-/symbols/libs/Copies.kicad_sym` });
      const from = await openLibrary("Alice", { ctx: alice.page.context(), url: `${site.projectUrl}/-/symbols/${OWN}.kicad_sym` });
      await row(from, part).click();
      await askCopy(from);
      const remembered = await ev(from, (d) => document.querySelector(`${d} [role=option][aria-selected=true] .sym-name`).textContent, COPY);
      await from.page.click(`${COPY} button:text-is("Save")`);
      await from.page.waitForFunction((d) => document.querySelector(`${d} .dlg-error`).textContent, COPY);
      const refused = await from.page.textContent(`${COPY} .dlg-error`);
      const free = await field(from, "Name").first().inputValue();
      await shot(from, "c2-name-in-use");
      await from.page.click(`${COPY} button:text-is("Save")`);
      await from.page.waitForSelector(COPY, { state: "detached", timeout: 30000 });
      const seen = await bob.page.waitForFunction((n) => window.sharedcopperLibrary.editor.rows.some((r) => r.name === n), `${part}_1`, { timeout: 15000 }).then(() => true, () => false);
      const stayed = decodeURIComponent(new URL(from.page.url()).pathname).endsWith(`${OWN}.kicad_sym`);
      const said = await from.page.textContent("#status");
      const history = await api(`/library/history?path=${encodeURIComponent("libs/Copies.kicad_sym")}`);
      step("C2 a name in use is refused with a free one; the copy comes in where the library is open, and in its history", {
        remembered: remembered === "Copies",
        refused: refused === `Copies already has a symbol named ${part}. ${part}_1 is free.`,
        free: free === `${part}_1`,
        seen,
        stayed,
        said: said === `Saved ${part}_1 in Copies`,
        history: JSON.stringify(history).includes("Save a Copy") && history.versions?.[0]?.author === "Alice",
      }, { remembered, refused, free, said, history: JSON.stringify(history).slice(0, 600) });
      await bob.ctx.close();
      await from.page.close();
    }
    await lib.page.close();
  }

  if (runs("C3")) {
    const part = "R_0603_1608Metric";
    const lib = await openLibrary("Alice", { ctx: alice.page.context(), url: `${site.projectUrl}/-/footprints?kicad=Resistor_SMD&footprint=${part}` });
    await askCopy(lib);
    await copyInto(lib, "New library…");
    await field(lib, "Library name").fill("Mine");
    await lib.page.click(`${COPY} [role=radio]:text-is("All my projects")`);
    await field(lib, "Name").first().fill("R_Mine");
    await shot(lib, "c3-from-kicad");
    await lib.page.click(`${COPY} button[type=submit]`);
    const at = await landed(lib, "R_Mine", "Mine.pretty");
    await shot(lib, "c3-the-copy");
    const mine = await ev(lib, () => fetch("/api/me/libraries?contents=1").then((r) => r.json()));
    const table = mine.files.find((f) => f.path === "fp-lib-table")?.text ?? "";
    step("C3 Save a Copy: a footprint of KiCad's into a new library of one's own", {
      at: at === "/settings/footprints/Mine.pretty",
      file: mine.files.some((f) => f.path === "libs/Mine.pretty/R_Mine.kicad_mod" && f.text.includes('(footprint "R_Mine"')),
      table: table.includes("${SHAREDCOPPER_USER_LIBS}/libs/Mine.pretty") && table.includes("KICAD10_TEMPLATE_DIR"),
      editable: await ev(lib, () => window.sharedcopperLibrary.editor.editable),
    }, { at, files: mine.files.map((f) => f.path), table });
    await lib.page.close();
  }

  // A footprint of the board that is in the project's own library
  const placed = await ev(alice, async (own) => {
    const { collab, client } = window.sharedcopper;
    for (const f of await collab.list("FOOTPRINT")) {
      const { id } = await client.request("sharedcopper.edit.v1.FootprintLibId", { kiid: f.kiid });
      if (id?.lib === own) return { kiid: f.kiid, id: `${id.lib}:${id.name}`, name: id.name };
    }
    return null;
  }, OWN);

  if (runs("F5")) {
    await ev(alice, () => window.sharedcopper.project.setMode("board"));
    await ev(alice, (k) => window.sharedcopper.collab.select([k]), placed.kiid);
    await alice.page.click("#prop-change");
    await opened(alice, "#fp-exchange-dialog");
    const c = await chooser(alice, "#fp-exchange-dialog");
    const scopes = await alice.page.locator("#fp-exchange-dialog .fp-extra [role=radio]").allTextContents();
    await shot(alice, "f5-change-footprint");
    await alice.page.click('#fp-exchange-dialog button:text-is("Cancel")');
    await gone(alice, "#fp-exchange-dialog");
    step("F5 Change Footprint: the footprint it has first; this one, or all like it", { first: c.ids[0] === placed.id && c.picked === placed.id, scopes: scopes.length === 3 }, { placed, scopes, first: c.ids[0] });
  }

  if (runs("E1")) {
    await ev(alice, () => window.sharedcopper.project.setMode("board"));
    await ev(alice, (k) => window.sharedcopper.collab.select([k]), placed.kiid);
    const link = alice.page.locator("#prop-open-lib");
    await link.waitFor({ state: "visible", timeout: 15000 });
    const byLink = await newTab(alice, () => link.click());
    await alice.page.evaluate(() => document.activeElement?.blur());
    const byKey = await newTab(alice, () => alice.page.keyboard.press("Control+Shift+E"));
    const right = (t) => t.name === placed.name && t.url.includes(`/-/footprints/${OWN}.pretty?footprint=${placed.name}`);
    step("E1 the selected footprint opens in the footprint editor, by the link and Ctrl+Shift+E", { byLink: right(byLink), byKey: right(byKey) }, { byLink, byKey });
  }

  if (runs("E2")) {
    await selectSymbol(alice, /DIP-8/);
    const { symbol } = await ev(alice, () => window.sharedcopper.project.inspector.shown);
    const link = alice.page.locator("#sch-props a.sym-open");
    await link.waitFor({ state: "visible", timeout: 15000 });
    const byLink = await newTab(alice, () => link.click());
    await alice.page.evaluate(() => document.activeElement?.blur());
    const byKey = await newTab(alice, () => alice.page.keyboard.press("Control+Shift+E"));
    step("E2 the selected symbol opens in the symbol editor, by the link and Ctrl+Shift+E", { byLink: byLink.name === symbol.name && byLink.url.includes("/-/symbols"), byKey: byKey.name === symbol.name }, { symbol, byLink, byKey });
  }

  // ---- Back to the design from the library
  const DESIGNS = "#part-designs";
  /** What "In use" says and offers, once @a like is in it. */
  const inUse = async (p, like, ms = 30000) => {
    await until(async () => like.test((await p.page.locator(DESIGNS).innerText()) ?? ""), ms);
    return ev(p, (d) => {
      const box = document.querySelector(d);
      return { hidden: box.hidden, text: box.innerText.replace(/\s+/g, " "), buttons: [...box.querySelectorAll("button")].map((b) => b.textContent) };
    }, DESIGNS);
  };
  const press = async (p, label) => {
    await p.page.click(`${DESIGNS} button:text-is("${label}")`);
    await p.page.waitForFunction(() => /^(Updated|Changed|Couldn't|All)/.test(document.querySelector("#status").textContent), null, { timeout: 60000 });
    return p.page.textContent("#status");
  };

  if (runs("U1") || runs("U3")) {
    const pads = (kiid) => ev(alice, async (k) => (await window.sharedcopper.client.request("sharedcopper.edit.v1.FootprintInfo", { kiid: k })).info.pads.map((p) => `${p.number} ${p.net}`), kiid);
    const same = await ev(alice, async (id) => {
      const { collab, client } = window.sharedcopper;
      const out = [];
      for (const f of await collab.list("FOOTPRINT")) {
        const r = await client.request("sharedcopper.edit.v1.FootprintLibId", { kiid: f.kiid });
        if (r.id && `${r.id.lib}:${r.id.name}` === id) out.push({ kiid: f.kiid, ref: f.ref });
      }
      return out;
    }, placed.id);
    const mine = same.find((f) => f.kiid === placed.kiid);
    const url = `${site.projectUrl}/-/footprints/${OWN}.pretty?footprint=${encodeURIComponent(placed.name)}&for=${placed.kiid}`;
    if (runs("U1")) {
      const was = await pads(placed.kiid);
      const lib = await openLibrary("Alice", { ctx: alice.page.context(), url });
      const first = await inUse(lib, /on the board/);
      await shot(lib, "u1-in-use");
      // The first pad gets another number, and the board is updated at once: before the library is in the project's files
      const number = await ev(lib, async () => {
        const { client, session } = window.sharedcopperLibrary;
        const { items } = await client.request("sharedcopper.board.v1.List", { class: "PAD", limit: 0 });
        const r = await session.edit(() => client.request("sharedcopper.fplibdoc.v1.RenumberPads", { numbers: [[items[0].kiid, "Z9"]] }));
        return r.ok ? "Z9" : r.error;
      });
      const changed = async (kiid) => (await pads(kiid)).some((x) => x.startsWith("Z9 "));
      const said = await press(lib, `Update ${mine.ref}`);
      const one = await changed(placed.kiid);
      const rest = await Promise.all(same.filter((f) => f.kiid !== placed.kiid).map((f) => changed(f.kiid)));
      await ev(alice, () => window.sharedcopper.collab.session.undo());
      const undone = await until(async () => JSON.stringify(await pads(placed.kiid)) === JSON.stringify(was), 10000);
      let all = same.length === 1;
      let saidAll = "";
      if (!all) {
        saidAll = await press(lib, `Update All ${same.length}`);
        all = (await Promise.all(same.map((f) => changed(f.kiid)))).every(Boolean);
        await ev(alice, () => window.sharedcopper.collab.session.undo());
        all &&= await until(async () => !(await Promise.all(same.map((f) => changed(f.kiid)))).some(Boolean), 10000);
      }
      await lib.page.close();
      step("U1 a footprint changed in its editor goes to the board from there: the one it was opened from, or all; one undo each", {
        count: first.text.includes(`${same.length} on the board`),
        offered: first.buttons.join() === [`Update ${mine.ref}`, ...(same.length > 1 ? [`Update All ${same.length}`] : [])].join(),
        number: number === "Z9",
        said: said.startsWith(`Updated ${mine.ref} in `),
        one,
        onlyOne: !rest.some(Boolean),
        undone,
        all,
      }, { first, same, said, saidAll, was });
    }
    if (runs("U3")) {
      const { session } = await ev(alice, () => {
        const s = window.sharedcopper.collab.session;
        s.readOnly = true;
        return { session: s.readOnly };
      });
      const lib = await openLibrary("Alice", { ctx: alice.page.context(), url });
      const seen = await inUse(lib, /on the board/);
      await ev(alice, () => void (window.sharedcopper.collab.session.readOnly = false));
      await lib.page.close();
      step("U3 a board that can only be looked at: what it has, and nothing to press", { session, count: seen.text.includes(`${same.length} on the board`), buttons: seen.buttons.length === 0 }, seen);
    }
  }

  if (runs("U2")) {
    const part = "LM358N";
    const { matches } = await ev(alice, () => window.sharedcopper.client.request("sharedcopper.schchange.v1.Info", { mode: "update", match: "all" }));
    const uses = matches.filter((m) => m.libId === `${OWN}:${part}`);
    const target = uses[0];
    const ref = target.references.join(", ");
    // (LM358N has two units, on a sheet used twice: U201 and U301)
    const many = new Set(uses.flatMap((m) => m.references)).size;
    const units = uses.filter((m) => m.references.join(", ") === ref).map((m) => m.kiid);
    const libId = async () => {
      const { matches: m } = await ev(alice, () => window.sharedcopper.client.request("sharedcopper.schchange.v1.Info", { mode: "update", match: "all" }));
      return [...new Set(m.filter((x) => units.includes(x.kiid)).map((x) => x.libId))].join();
    };
    const lib = await openLibrary("Alice", { ctx: alice.page.context(), url: `${site.projectUrl}/-/symbols/${OWN}.kicad_sym?symbol=${part}&for=${target.kiid}` });
    const first = await inUse(lib, /in the schematic/);
    const text = "Changed in the symbol editor";
    const edited = await ev(lib, async (description) => {
      const { client, session, editor } = window.sharedcopperLibrary;
      const { kiid } = editor.current;
      const { fields } = await client.request("sharedcopper.symlibdoc.v1.Properties", { op: "get", kiid });
      const { kiid: field } = fields.find((f) => f.name === "Description");
      const r = await session.edit(() => client.request("sharedcopper.symlibdoc.v1.Properties", { op: "set", kiid, changes: { fields: { set: [{ kiid: field, text: description }] } } }));
      return (r.ok && r.ops.length > 0) || r.error;
    }, text);
    const said = await press(lib, first.buttons.at(-1));
    const described = await fieldOf(alice, target.kiid, "Description");
    // A copy of it, in a library of its own, for the one symbol
    await askCopy(lib);
    await copyInto(lib, "New library…");
    await field(lib, "Library name").fill("Special");
    await field(lib, "Name").first().fill("LM358N_Special");
    await lib.page.click(`${COPY} button[type=submit]`);
    await landed(lib, "LM358N_Special", "Special.kicad_sym");
    const other = await inUse(lib, new RegExp(`${ref} use`));
    await shot(lib, "u2-use-the-copy");
    const saidCopy = await press(lib, `Use for ${ref}`);
    const now = await libId();
    const after = await inUse(lib, /\d in the schematic/);
    await ev(alice, () => window.sharedcopper.project.session.undo());
    const undone = await until(async () => (await libId()) === `${OWN}:${part}`, 10000);
    await lib.page.close();
    step("U2 a symbol changed in its editor goes to the schematic; a copy of it is used for the symbol it was opened from", {
      count: first.text.includes(`${many} in the schematic`),
      units: units.length === 2,
      edited: edited === true,
      said: said.startsWith("Updated "),
      described: described === text,
      other: other.text.includes(`${ref} ${target.references.length > 1 ? "use" : "uses"} ${OWN}:${part}`) && other.buttons.join() === `Use for ${ref}`,
      saidCopy: saidCopy.startsWith(`Changed ${ref} to Special:LM358N_Special in `),
      now: now === "Special:LM358N_Special",
      after: after.buttons.join() === `Update ${ref}`,
      undone,
    }, { first, uses, edited, said, described, other, saidCopy, now, after });
  }

  if (runs("P1")) {
    const phone = await openProject("Bob", { context: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } });
    await ev(phone, () => document.getElementById("add-footprint").click());
    await opened(phone, "#fp-chooser");
    await find(phone, "#fp-chooser", "R_0603_1608Metric");
    const fits = await ev(phone, () => {
      const d = document.querySelector("#fp-chooser");
      const inside = (e) => {
        const r = e.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5;
      };
      return { dialog: inside(d), place: inside(d.querySelector("button[type=submit]")), wide: d.scrollWidth <= d.clientWidth + 1 };
    });
    await shot(phone, "p1-phone");
    await phone.page.context().close();
    step("P1 phone width: the chooser fits, with its buttons on the screen", fits);
  }

  step("no page errors", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
