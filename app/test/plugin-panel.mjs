// SPDX-License-Identifier: AGPL-3.0-or-later
// A plugin's panel (app/src/plugins/panel.ts, draw.ts) on a board's page: with the PCB Calculator (plugins/calculator), and
// with plugins written to do in it what they shouldn't.
//   N1  "PCB Calculator" in More actions opens it: its name is in the heading, its first field has the focus; what is typed
//       is worked out at once, and the focus and the text stay
//   N2  units: typed ones, another one picked (the number is converted; right after typing it is kept)
//   N3  every page draws, with no complaint from the app or the plugin
//   N4  KiCad's engine: a width for 50 Ω gives 50 Ω; dividers; a resistance from others; what can't be says so
//   N5  closed and opened again, and after a reload: the page, the values, the unit, and the window's place are as they were
//   N6  the keyboard: the list of pages, a menu, Escape closes and gives the focus back; the editor hears none of it, on
//       the board and on the schematic, with something selected
//   N7  a phone's width: the whole screen, the pages in a menu, nothing wider than the screen
//   N8  a panel that isn't right is refused, and the one before it stays; markup is text
//   N9  an answer that is late doesn't put back what was typed since
//   N10 one that fails says so, and Start again starts it; one that answers nothing for a while can be stopped, and one
//       that was only busy goes on
//   N12 a text of many lines that grows shows its new end, unless the person scrolled up in it
//   N11 a plugin ends when its last panel is closed; two of them stand beside each other; no more than there may be
// Usage: as library-editor.mjs
import { join } from "node:path";
import { allowClipboard, base, clipboardText, context, crashed, createProject, engine, ev, finish, opt, out, pageErrors, renderer, runs, site, sleep, step, until, watch } from "./library-harness.mjs";

const PAGES = "tracks,vias,cables,fusing,regulators,lines,attenuators,wavelength,resistors,dividers,eseries,colors,spacing,insulation,holes,classes,corrosion".split(",");
const PANEL = ".plugin-panel";

async function open(name, o = {}) {
  const ctx = o.ctx ?? (await context(name, o));
  const p = watch(name, await ctx.newPage());
  p.said = [];
  p.page.on("console", (m) => /PCB Calculator|Test Plugin/.test(m.text()) && p.said.push(m.text()));
  await load(p);
  return p;
}
async function load(p) {
  await p.page.goto(`${base}${site.projectUrl}?name=${p.name}&renderer=${renderer}&view=board`);
  await p.page.waitForFunction(() => window.sharedcopper?.plugins && window.sharedcopper.collab?.session?.connected, null, { timeout: 180000 });
}
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
const calculator = async (p, page) => {
  await p.page.click("#doc-menu-btn");
  await p.page.locator(".popup-menu [role=menuitem]", { hasText: "PCB Calculator" }).click();
  await p.page.waitForSelector(`${PANEL} .pv-pages`, { timeout: 30000 });
  if (page) await go(p, page);
};
/** (The list isn't there on a phone) */
const go = async (p, page) => {
  await ev(p, (id) => document.querySelector(`.pv-nav button[data-page="${id}"]`).click(), page);
  await until(() => ev(p, (id) => !!document.querySelector(`.pv-nav button[data-page="${id}"][aria-current]`), page));
  await sleep(120);
};
const field = (p, label, nth = 0) => p.page.locator(`${PANEL} .pv-field`, { has: p.page.locator(`label:text-is("${label}")`) }).nth(nth).locator("input");
const value = (p, label, nth) => field(p, label, nth).inputValue();
const result = (p, label, nth = 0) => p.page.locator(`${PANEL} .pv-result`, { has: p.page.locator(`.pv-label:text-is("${label}")`) }).nth(nth).locator(".pv-value").innerText().then((t) => t.replace(/\s+/g, " ").trim());
const type = async (p, label, text, nth) => {
  await field(p, label, nth).fill(text);
  await sleep(120);
};
const choose = async (p, label, option) => {
  const f = p.page.locator(`${PANEL} .pv-choice`, { has: p.page.locator(`.pv-label:text-is("${label}")`) });
  if (await f.locator(".segmented").count()) await f.locator("button", { hasText: option }).first().click();
  else {
    await f.locator("button").click();
    await p.page.locator(`.popup-menu [data-label="${option}"]`).click();
  }
  await sleep(120);
};
const unit = async (p, label, name, nth = 0) => {
  await p.page.locator(`${PANEL} [aria-label^="Unit of ${label}:"]`).nth(nth).click();
  await p.page.locator(`.popup-menu [data-label="${name}"]`).click();
  await sleep(120);
};
const closePanel = (p) => p.page.locator(`${PANEL} > header button`).last().click();
/** Every plugin's script begins with this: the least that shows a panel. */
const START = `let port, n = 0; const waiting = new Map();
  const ask = (method, body) => new Promise((yes, no) => { const id = ++n; waiting.set(id, [yes, no]); port.postMessage({ t: "call", id, method, body: JSON.stringify(body) }); });
  let shown = 0;
  const show = (items, more) => ask("panel.show", { panel: "main", title: "Main", seen: shown, items, ...more });
  let input = () => {}, run = () => {};
  onmessage = (e) => {
    if (port || !e.ports[0]) return;
    port = e.ports[0];
    port.onmessage = async ({ data: m }) => {
      const body = m.body && JSON.parse(m.body);
      if (m.t === "reply") { const [yes, no] = waiting.get(m.id); waiting.delete(m.id); return m.error ? no(new Error(m.error.code + ": " + m.error.message)) : yes(body); }
      if (m.t === "event") return m.method === "panel.input" && input(body);
      try { await run(body.action); port.postMessage({ t: "reply", id: m.id }); }
      catch (x) { port.postMessage({ t: "reply", id: m.id, error: { code: "failed", message: String(x.message) } }); }
    };
    port.postMessage({ t: "event", method: "ready" });
  };\n`;
/** Run a plugin of @a script. */
let plugins = 0;
const plugin = (p, script, id = `test.plugin${++plugins}`, name = "Test Plugin") =>
  ev(p, ([script, id, name]) => void window.sharedcopper.plugins.run({ key: id, version: "1", manifest: { identifier: id, name, description: "", runtime: "web", main: "main.js", permissions: [], actions: [] }, allowed: [], script: async () => script, file: async () => { throw new Error("none"); } }, "go"), [START + script, id, name]);
const panels = (p) => p.page.locator(PANEL).count();
const text = (p) => p.page.locator(PANEL).last().innerText();

try {
  await createProject("libs/None.kicad_sym", { "libs/None.kicad_sym": '(kicad_symbol_lib (version 20251024) (generator "kicad_symbol_editor") (generator_version "10.0"))\n' }, "");
  const p = await open("Alice");
  await allowClipboard(p.ctx);

  if (runs("N1")) {
    await calculator(p);
    const heading = await p.page.locator(`${PANEL} > header`).innerText();
    const focused = await until(() => ev(p, () => document.activeElement?.closest(".pv-field")?.querySelector("label")?.textContent === "Current"), 5000);
    const before = await value(p, "Track width");
    await p.page.keyboard.type("2.50", { delay: 30 });
    await until(async () => (await value(p, "Track width")) !== before, 5000);
    const got = { typed: await value(p, "Current"), width: Number(await value(p, "Track width")), inner: Number(await value(p, "Track width", 1)), still: await ev(p, () => document.activeElement.value) };
    // One of the widths drives instead
    await type(p, "Track width", "1");
    const current = Number(await value(p, "Current"));
    await field(p, "Current").press("Enter");
    await p.page.locator(`${PANEL} .pv-value`).first().click();
    const copied = await until(() => clipboardText(p), 3000);
    await shot(p, "calculator");
    step(
      "N1 opens from the menu, and works while one types",
      { named: /PCB Calculator/.test(heading) && /Plugin/.test(heading), focused: !!focused, typed: got.typed === "2.50" && got.still === "2.50", width: Math.abs(got.width - 1.36) < 0.05, inner: got.inner > 0.5, "a width gives the current": current > 1.9 && current < 2.4, copied: engine !== "chromium" || /mm\u00b2$/.test(copied) },
      { heading, before, got, current, copied },
    );
    await closePanel(p);
  }

  if (runs("N2")) {
    await calculator(p, "tracks");
    await type(p, "Length", "2 in");
    const inches = await result(p, "Voltage drop");
    await field(p, "Length").press("Enter");
    const mm = await value(p, "Length");
    await unit(p, "Length", "in");
    const converted = await value(p, "Length");
    // Right after typing, the number is meant in the unit that is picked next
    await type(p, "Length", "3");
    await unit(p, "Length", "cm");
    const kept = await value(p, "Length");
    const three = Number((await result(p, "Voltage drop")).split(" ")[0]);
    await type(p, "Length", "abc");
    const wrong = await p.page.locator(`${PANEL} .pv-note.is-problem`).innerText();
    const none = await result(p, "Voltage drop");
    await type(p, "Length", "-3");
    const below = await p.page.locator(`${PANEL} .pv-note.is-problem`).innerText();
    await type(p, "Length", "0.02 m");
    step(
      "N2 units",
      { mm: mm === "50.8", converted: converted === "2", kept: kept === "3", three: Math.abs(three / Number(inches.split(" ")[0]) - 3 / 5.08) < 0.01, wrong: wrong === "This isn't a number, or its unit doesn't fit", none: none === "\u2013", below: below === "This must be above 0" },
      { inches, mm, converted, kept, three, wrong, none, below },
    );
    await unit(p, "Length", "mm");
    await closePanel(p);
  }

  if (runs("N3")) {
    p.said.length = 0;
    await calculator(p);
    const drawn = {};
    for (const id of PAGES) {
      await go(p, id);
      drawn[id] = await ev(p, () => {
        const page = document.querySelector(".pv-page");
        return { views: page.querySelectorAll(".pv-field, .pv-results, .pv-table").length, wide: page.scrollWidth <= page.clientWidth };
      });
      await p.page.locator(PANEL).screenshot({ path: join(out, `page-${id}.png`) });
    }
    // Each kind of line, and each size that can be asked for
    await go(p, "lines");
    const kinds = {};
    for (const kind of ["Coupled microstrip", "Stripline", "Coupled stripline", "Coplanar waveguide", "Rectangular waveguide", "Coaxial cable", "Twisted pair", "Microstrip"]) {
      await choose(p, "Line", kind);
      kinds[kind] = await value(p, /^Coupled/.test(kind) ? "Differential impedance" : "Impedance (Z\u2080)");
    }
    const count = await p.page.locator(".pv-nav button").count();
    step(
      "N3 every page draws",
      { all: count === PAGES.length && Object.values(drawn).every((d) => d.views > 0), "none is too wide": Object.values(drawn).every((d) => d.wide), "every line has an impedance": Object.values(kinds).filter((v) => Number(v) > 0).length === 7, "no complaint": !p.said.length },
      { drawn, kinds, said: p.said.slice(0, 5) },
    );
    await closePanel(p);
  }

  if (runs("N4")) {
    await calculator(p, "lines");
    await choose(p, "Find", "Width");
    await type(p, "Impedance (Z\u2080)", "50");
    const width = Number(await value(p, "Track width (W)"));
    await choose(p, "Find", "Impedance");
    const z = Number(await value(p, "Impedance (Z\u2080)"));
    await choose(p, "Find", "Width");
    await type(p, "Impedance (Z\u2080)", "5000");
    const cannot = await p.page.locator(`${PANEL} .pv-note.is-problem`).innerText();
    await type(p, "Impedance (Z\u2080)", "50");
    await type(p, "Electrical length", "90");
    const length = Number(await value(p, "Length (L)"));
    await choose(p, "Find", "Impedance");

    await go(p, "dividers");
    await type(p, "Input voltage", "12");
    await type(p, "Output voltage", "3.3");
    const rows = () => ev(p, () => [...document.querySelectorAll(".pv-table tbody tr")].map((r) => [...r.children].map((c) => c.textContent.replace(/\u00a0/g, " "))));
    const divider = await rows();
    await type(p, "Output voltage", "15");
    const above = await p.page.locator(`${PANEL} .pv-note.is-problem`).innerText();
    await go(p, "resistors");
    await type(p, "Resistance", "3k14");
    const made = await rows();
    step(
      "N4 KiCad's engine",
      { width: width > 0.3 && width < 0.4, z: Math.abs(z - 50) < 0.5, cannot: cannot.startsWith("No size gives this"), length: length > 35 && length < 45, dividers: divider.length > 2 && /^3\.\d+ V$/.test(divider[0][2]), above: above === "This must be below the input voltage", made: made[0][0] === "Two" && / (\+|\|\|) /.test(made[0][1]) },
      { width, z, cannot, length, divider: divider.slice(0, 3), above, made },
    );
    await closePanel(p);
  }

  if (runs("N5")) {
    await calculator(p, "wavelength");
    await type(p, "Frequency", "2.45 GHz");
    await field(p, "Frequency").press("Enter");
    await unit(p, "Frequency", "MHz");
    const head = await p.page.locator(`${PANEL} > header`).boundingBox();
    await p.page.mouse.move(head.x + 200, head.y + 12);
    await p.page.mouse.down();
    await p.page.mouse.move(head.x + 120, head.y - 30, { steps: 4 });
    await p.page.mouse.up();
    const place = await p.page.locator(PANEL).boundingBox();
    const look = async () => ({ page: await ev(p, () => document.querySelector(".pv-nav [aria-current]").textContent), f: await value(p, "Frequency"), place: await p.page.locator(PANEL).boundingBox() });
    const same = (l) => l.page === "Wavelength" && l.f === "2450" && Math.hypot(l.place.x - place.x, l.place.y - place.y) < 2;
    // (Closed at once: what was typed last is kept all the same)
    await type(p, "Dielectric constant (\u03b5r)", "3.3");
    await closePanel(p);
    await sleep(200);
    await calculator(p);
    const again = await look();
    await closePanel(p);
    await until(async () => (await ev(p, () => window.sharedcopper.plugins.running.size)) === 0, 8000);
    await load(p);
    await calculator(p);
    const reloaded = { ...(await look()), er: await value(p, "Dielectric constant (\u03b5r)") };
    step("N5 it is as it was", { moved: Math.abs(place.x - head.x + 80) < 3, again: same(again), reloaded: same(reloaded) && reloaded.er === "3.3" }, { head, place, again, reloaded });
    await closePanel(p);
  }

  if (runs("N6")) {
    await p.page.focus("#doc-menu-btn");
    await p.page.keyboard.press("Enter");
    await p.page.waitForSelector(".popup-menu");
    await p.page.locator(".popup-menu [role=menuitem]", { hasText: "PCB Calculator" }).focus();
    await p.page.keyboard.press("Enter");
    await p.page.waitForSelector(`${PANEL} .pv-pages`, { timeout: 30000 });
    await go(p, "tracks");
    await p.page.focus('.pv-nav button[data-page="tracks"]');
    await p.page.keyboard.press("ArrowDown");
    await p.page.keyboard.press("Enter");
    await until(() => ev(p, () => !!document.querySelector('.pv-nav button[data-page="vias"][aria-current]')), 4000);
    const page = await ev(p, () => document.activeElement.textContent);
    // What the editors do with these: a track, a move, a rotation, all of it selected, the selection deleted
    const heard = {};
    for (const mode of ["board", "sch"]) {
      const look = () =>
        ev(p, (mode) => {
          const { collab, project } = window.sharedcopper;
          const { session } = mode === "sch" ? project : collab;
          return { selected: mode === "sch" ? project.tools.boxes.length : collab.tool.selectedItems.length, edits: session.serverSeq + session.pendingCount };
        }, mode);
      await ev(p, async (mode) => {
        const { collab, project, views } = window.sharedcopper;
        views.set(mode);
        if (mode === "board") return collab.select([(await collab.list("FOOTPRINT"))[0].kiid]);
        for (const s of (await project.items()).filter((i) => (i.type ?? i.class) === "SCH_SYMBOL")) {
          await project.tools.select([s.kiid]);
          if (project.tools.boxes.length) return;
        }
      }, mode);
      await until(async () => (await look()).selected === 1, 5000);
      const before = await look();
      await p.page.focus('.pv-nav button[data-page="vias"]');
      for (const key of ["Delete", "x", "m", "r", "Control+a"]) await p.page.keyboard.press(key);
      await sleep(400);
      heard[mode] = { before, after: await look(), hint: await ev(p, () => !!document.querySelector(".step-hint:not([hidden])")) };
    }
    await p.page.focus(`${PANEL} [aria-label^="Values for Plating resistivity"]`);
    await p.page.keyboard.press("Enter");
    await p.page.waitForSelector(".popup-menu");
    await p.page.keyboard.press("Escape");
    await sleep(150);
    const stays = (await panels(p)) === 1 && (await ev(p, () => document.activeElement.getAttribute("aria-label"))) === "Values for Plating resistivity";
    await p.page.keyboard.press("Escape");
    await sleep(150);
    const gone = (await panels(p)) === 0;
    const back = await ev(p, () => document.activeElement?.id);
    step("N6 the keyboard", { page: page === "Via Size", "the editors hear nothing": Object.values(heard).every((h) => h.before.selected === 1 && h.after.selected === 1 && h.after.edits === h.before.edits && !h.hint), "Escape closes the menu first": stays, "then the panel": gone, back: back === "doc-menu-btn" }, { page, heard, back });
  }

  if (runs("N7")) {
    const phone = await open("Dan", { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
    await ev(phone, () => window.sharedcopper.plugins.choose("plugin:com.sharedcopper.calculator:calculator"));
    await phone.page.waitForSelector(`${PANEL} .pv-pages`, { timeout: 30000 });
    const box = await phone.page.locator(PANEL).boundingBox();
    const unfocused = await ev(phone, () => document.activeElement?.tagName !== "INPUT");
    await phone.page.locator(".pv-nav-menu").tap();
    await phone.page.locator(".popup-menu [role^=menuitem]", { hasText: "Regulators" }).tap();
    await until(async () => (await phone.page.locator(".pv-nav-menu").innerText()) === "Regulators", 4000);
    const wide = {};
    for (const id of PAGES) {
      await go(phone, id);
      wide[id] = await ev(phone, () => {
        const page = document.querySelector(".pv-page");
        return Math.max(page.scrollWidth - page.clientWidth, document.documentElement.scrollWidth - innerWidth);
      });
    }
    await shot(phone, "phone");
    const small = await ev(phone, () => [...document.querySelectorAll(".pv-field input")].filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16).length);
    step("N7 a phone's width", { "the whole screen": box.x === 0 && box.y === 0 && box.width === 390 && box.height === 780, "no keyboard at first": unfocused, "nothing is wider": Object.values(wide).every((w) => w <= 0), "no zoom into a field": engine === "firefox" || small === 0 }, { box, wide, small });
    await phone.ctx.close();
  }

  if (runs("N8")) {
    await plugin(p, `run = async () => {
      await show([{ type: "text", text: "<img src=x onerror='window.hacked=1'><b>bold</b>" }, { type: "button", id: "b", label: "Go" }]);
      const why = [];
      for (const items of [[{ type: "iframe", src: "https://a.example" }], [{ type: "number", id: "a", label: "A", value: "1" }], "x", [{ type: "drawing", label: "D", width: 1, height: 1, shapes: [{ path: [[0, 0]], stroke: "url(#x)" }] }]])
        await show(items).then(() => why.push("taken"), (x) => why.push(x.message));
      input = () => show([{ type: "text", text: why.join("\\n") }]);
    };`);
    await until(async () => /bold/.test(await text(p)), 8000);
    await sleep(300);
    const first = await text(p);
    const markup = await ev(p, () => !document.querySelector(".plugin-panel img, .plugin-panel b") && !window.hacked);
    await p.page.locator(`${PANEL} button`, { hasText: "Go" }).click();
    await until(async () => /bad-request/.test(await text(p)), 5000);
    const why = (await text(p)).split("\n").filter((l) => /bad-request|taken/.test(l));
    await closePanel(p);
    step("N8 a panel that isn't right", { "markup is text": markup && first.includes("<b>bold</b>"), "names the plugin": first.includes("Test Plugin"), refused: why.length === 4 && why.every((w) => w.startsWith("bad-request: ")), "with the reason": /has no type/.test(why[0]) && /must be a number/.test(why[1]) }, { first, why });
  }

  if (runs("N12")) {
    await plugin(p, `let count = 5; const view = () => [{ type: "entry", id: "log", label: "Log", lines: 6, value: Array.from({ length: count }, (_, i) => "line " + i).join("\\n") }, { type: "button", id: "more", label: "More" }];
      run = () => show(view());
      input = () => { count += 20; show(view()); };`);
    const log = p.page.locator(`${PANEL} textarea`);
    await log.waitFor();
    const more = async (lines) => {
      await p.page.locator(`${PANEL} button`, { hasText: "More" }).click();
      await until(async () => (await log.inputValue()).endsWith(`line ${lines - 1}`), 5000);
      return log.evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop < 4);
    };
    const follows = [await more(25), await more(45)];
    await log.evaluate((e) => (e.scrollTop = 40));
    const stays = !(await more(65)) && (await log.evaluate((e) => Math.abs(e.scrollTop - 40) < 2));
    await closePanel(p);
    step("N12 a log", { "shows its end": follows.every(Boolean), "stays where the person looks": stays }, { follows, stays });
  }

  if (runs("N9")) {
    await plugin(p, `let v = 1; const view = () => [{ type: "number", id: "a", label: "Slow", value: v }, { type: "entry", id: "t", label: "Words", value: words }, { type: "results", rows: [{ label: "Twice", value: v * 2 }] }];
      let words = "";
      run = () => show(view());
      input = (m) => setTimeout(() => { if (m.id === "a") v = m.value; else words = m.value.toUpperCase(); shown = m.n; show(view()); }, 250);`);
    await p.page.waitForSelector(`${PANEL} .pv-field`);
    await field(p, "Slow").click();
    await p.page.keyboard.press("ControlOrMeta+a");
    const seen = new Set();
    for (const c of "123456") {
      await p.page.keyboard.type(c);
      await sleep(90);
      seen.add(await value(p, "Slow"));
    }
    await until(async () => (await result(p, "Twice")) === "246900", 5000);
    const typed = await value(p, "Slow");
    await field(p, "Words").click();
    for (const c of "hello") {
      await p.page.keyboard.type(c);
      await sleep(90);
    }
    const early = await value(p, "Words");
    await until(async () => (await value(p, "Words")) === "HELLO", 5000);
    const words = await value(p, "Words");
    await closePanel(p);
    step("N9 answers that are late", { typed: typed === "123456" && [...seen].join() === "1,12,123,1234,12345,123456", "a text isn't put back": /^hello$/i.test(early), "the last answer counts": words === "HELLO" }, { seen: [...seen], typed, early, words });
  }

  if (runs("N10")) {
    await plugin(p, `run = () => { throw new Error("no luck"); };`);
    await until(async () => /no luck/.test(await text(p)), 8000);
    const failed = await text(p);
    await p.page.locator(`${PANEL} button`, { hasText: "Start again" }).click();
    await sleep(600);
    const again = { panels: await panels(p), text: await text(p) };
    await closePanel(p);
    await until(async () => (await panels(p)) === 0);

    await plugin(p, `run = () => show([{ type: "button", id: "b", label: "Hang" }]); input = () => { for (const t = Date.now(); Date.now() - t < 4000; ); show([{ type: "button", id: "b", label: "Done" }]); input = () => { for (;;); }; };`);
    await p.page.locator(`${PANEL} .pv-button`).click();
    const message = () => p.page.locator(`${PANEL} .plugin-panel-message`).innerText();
    const busy = await until(async () => /Test Plugin isn't responding/.test(await message()), 3500);
    const goesOn = await until(async () => /Done/.test(await text(p)) && !(await message()), 8000);
    await p.page.locator(`${PANEL} .pv-button`).click();
    await until(async () => /isn't responding/.test(await message()), 5000);
    await shot(p, "busy");
    await p.page.locator(`${PANEL} button`, { hasText: "Stop" }).click();
    const stopped = await until(async () => /Start again/.test(await text(p)), 3000);
    const says = await message();
    const inert = await ev(p, () => document.querySelector(".plugin-panel-body").inert);
    await shot(p, "stopped");
    await p.page.locator(`${PANEL} button`, { hasText: "Start again" }).click();
    await until(async () => !/Start again/.test(await text(p)), 8000);
    await p.page.waitForSelector(`${PANEL} .pv-button`);
    const fresh = await ev(p, () => !document.querySelector(".plugin-panel-body").inert);
    await closePanel(p);
    step("N10 one that fails", { failed: /Test Plugin: no luck/.test(failed), "again, once": again.panels === 1 && /no luck/.test(again.text), busy: !!busy, "goes on": !!goesOn, stopped: !!stopped && inert, "names it": /^Test Plugin was stopped/.test(says), fresh }, { failed, again, says });
  }

  if (runs("N11")) {
    const running = () => ev(p, () => window.sharedcopper.plugins.running.size);
    await until(async () => (await running()) === 0, 8000);
    await plugin(p, `run = async () => { const why = []; for (let i = 0; i < 12; i++) await show([{ type: "text", text: "Panel " + i }], { panel: "p" + i, title: "Panel " + i }).catch((x) => why.push(x.message)); };`);
    await until(async () => (await panels(p)) === 8, 8000);
    await sleep(300);
    const most = await panels(p);
    await plugin(p, `run = () => show([{ type: "text", text: "Other" }]);`, "test.other", "Other Plugin");
    await until(async () => (await panels(p)) === 9, 8000);
    const beside = { panels: await panels(p), running: await running() };
    const boxes = await ev(p, () => document.querySelectorAll("iframe").length);
    while (await panels(p)) await closePanel(p);
    const ended = await until(async () => (await running()) === 0, 8000);
    const left = await ev(p, () => document.querySelectorAll("iframe").length);
    step("N11 its panels, and its end", { most: most === 8, beside: beside.panels === 9 && beside.running === 2, boxes: boxes >= 2, ended: !!ended, "no box is left": left === 0 }, { most, beside, boxes, left });
  }
  step("no page errors", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
