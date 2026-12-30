// SPDX-License-Identifier: AGPL-3.0-or-later
// The simulator (plugins/simulator) on a schematic's page, with KiCad's own simulation demos:
//   S1  "Simulator" in More actions opens it with what the project says to run and to show; Run draws the curves, and they
//       are the native ngspice's (core-harness/test/simulation-expected.json)
//   S2  signals are picked in the list, found by their names, and taken out at the chart; each keeps its color; voltages
//       and currents have a chart each, over one time axis
//   S3  the chart: values at the pointer, zoomed by dragging and by the wheel, moved, all of it again; the cursors
//   S4  the same with the keyboard alone, and it says the values
//   S5  a long run draws while it goes on, and Stop ends it; what there is stays
//   S6  a value changed on the sheet: a quick run is done again by itself, and the zoom stays; a note changed: nothing is
//   S7  an AC sweep: decibels and phase over a logarithmic axis, as the filter should be
//   S8  the operating point: every value; a DC sweep, and noise; a command that is typed, with the sheet's names
//   S9  what can't run says why, in the sheet's names: no ground, a field left empty, a model without its file
//   S10 a circuit with digital parts runs without its currents, and says so
//   S11 closed and opened again: the analysis and the signals are as they were left
//   S12 a phone: nothing is wider than the screen; the chart comes before the signals, and a finger moves it; the sheet has
//       the screen while something is picked on it
//   S13 picked on the sheet: the pointer says what a click gives, a click shows it, and the next takes it back; Esc or a
//       drawing tool ends it
//   S14 the operating point's values are on the sheet, until they are turned off
//   S16 values are turned: picked on the sheet or from the menu, dragged while the curves follow, typed, and stepped with
//       the keys, and the curves are what those values give; kept, one is on the sheet, as one edit; turned off, the
//       sheet's curves are back; on a phone, nothing is wider than the screen
//   S17 a part's simulation model, from its properties: its value, a built-in model with its parameters and pins, and one
//       from a file that is added there; each saved as one edit; and from the simulator, picked on the sheet
//   S18 the model of a part on another sheet than the one on screen
//   S19 the project's workbook: each of its analyses with its own signals; a signal of one's own; measurements; a new
//       analysis; saved as KiCad reads it, and there for somebody else, who has the window open, at once; changed on both
//       sides, it says so
//   S15 it is under the sheet, as high as somebody makes it, or a window, as it was left
// Usage: as library-editor.mjs
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { base, context, crashed, createDemo, engine, ev, fileOf, finish, out, pageErrors, renderer, runs, site, sleep, step, until, watch } from "./library-harness.mjs";

const PANEL = ".plugin-panel";
const native = JSON.parse(readFileSync(new URL("../../core-harness/test/simulation-expected.json", import.meta.url), "utf8"));

async function open(name, o = {}) {
  const ctx = o.ctx ?? (await context(name, o));
  const p = watch(name, await ctx.newPage());
  p.said = [];
  p.page.on("console", (m) => /^Simulator:/.test(m.text()) && p.said.push(m.text()));
  await load(p);
  return p;
}
async function load(p) {
  await p.page.goto(`${base}${site.projectUrl}?name=${p.name}&renderer=${renderer}&view=schematic`);
  await p.page.waitForFunction(() => window.sharedcopper?.plugins && window.sharedcopper.project?.session?.connected, null, { timeout: 180000 });
}
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
async function simulator(p) {
  await p.page.click("#doc-menu-btn");
  await p.page.locator(".popup-menu [role=menuitem]", { hasText: "Simulator" }).click();
  await p.page.waitForSelector(`${PANEL} .pv-split`, { timeout: 60000 });
}
const closePanel = (p) => p.page.locator(`${PANEL} > header button`).last().click();
const button = (p, name) => p.page.locator(PANEL).getByRole("button", { name, exact: true });
const running = (p) => button(p, "Stop").count();
async function run(p, ms = 60000) {
  const before = await lastRun(p);
  await button(p, "Run").click();
  await until(async () => (await lastRun(p)) > before || (await texts(p, "error")).length, ms);
  await until(async () => !(await running(p)), ms);
  await sleep(150);
}
const texts = (p, tone) => ev(p, (t) => [...document.querySelectorAll(`.plugin-panel .pv-text[data-tone="${t}"]`)].map((e) => e.textContent), tone);
/** The page's curves are named "<run> <part> <signal>". */
const lastRun = (p) => ev(p, () => Math.max(0, ...[...([...window.sharedcopper.plugins.running.values()][0]?.curves.all.keys() ?? [])].map((k) => parseInt(k, 10))));
/** @a signal of the last run over its x: mean, RMS, the least and the largest, and how many points. */
const curve = (p, signal, part = "") =>
  ev(
    p,
    ([s, part]) => {
      const { all } = [...window.sharedcopper.plugins.running.values()][0].curves;
      const last = Math.max(...[...all.keys()].map((k) => parseInt(k, 10)));
      const [x, y] = [all.get(`${last}  x`), all.get(`${last} ${part} ${s}`)];
      if (!x || !y) return null;
      const n = Math.min(x.length, y.length);
      let [area, square, span] = [0, 0, 0];
      for (let i = 1; i < n; i++) {
        const d = Math.abs(x.values[i] - x.values[i - 1]);
        area += (d * (y.values[i] + y.values[i - 1])) / 2;
        square += (d * (y.values[i] ** 2 + y.values[i - 1] ** 2)) / 2;
        span += d;
      }
      const [least, most] = y.extent(0, n);
      return { mean: area / span, rms: Math.sqrt(square / span), least, most, points: n, end: x.values[n - 1] };
    },
    [signal, part],
  );
const near = (a, b, by) => Math.abs(a - b) <= by;
const field = (p, label, nth = 0) => p.page.locator(`${PANEL} .pv-bar .pv-field`, { has: p.page.locator(`label:text-is("${label}")`) }).nth(nth).locator("input");
async function analysis(p, name) {
  await p.page.locator(`${PANEL} .pv-bar .props-menu-btn`).first().click();
  await p.page.locator(`.popup-menu [data-label="${name}"]`).click();
  await sleep(200);
}
/** Which signals are on in the list, and their colors. */
const picked = (p) => ev(p, () => Object.fromEntries([...document.querySelectorAll('.pv-list-item[aria-selected="true"]')].map((e) => [e.dataset.value, e.querySelector("i").style.background])));
const pick = async (p, id) => {
  await p.page.locator(`${PANEL} .pv-list-item[data-value="${id}"]`).click();
  await sleep(250);
};
/** The charts: the name of the y axis, the lines, and what they say of the pointer's place. */
const charts = (p) => ev(p, () => [...document.querySelectorAll(".pv-chart-one")].map((c) => ({ y: c.querySelector(".pv-chart-axis").textContent, lines: [...c.querySelectorAll(".pv-chart-name")].map((e) => e.textContent), values: [...c.querySelectorAll(".pv-chart-value")].map((e) => e.textContent.replace(/\s/g, " ")), height: c.offsetHeight })));
/** What is in view of x, as the strip has it: null for all of it. */
const view = (p) => ev(p, () => !document.querySelector(".pv-chart-strip").hidden);
/** How many pixels of a chart have the color of a line. */
const inked = (p, nth, series) =>
  ev(
    p,
    ([nth, series]) => {
      const c = document.querySelectorAll(".pv-chart-canvas")[nth];
      const hex = getComputedStyle(document.querySelector(".plugin-panel")).getPropertyValue(`--series-${series}`).trim();
      const want = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      const { data } = c.getContext("2d").getImageData(0, 0, c.width, c.height);
      let n = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 200 && want.every((v, j) => Math.abs(data[i + j] - v) < 12)) n++;
      return n;
    },
    [nth, series],
  );
/** Where the circuit's nets and pins are, in the page's px. */
const sheetPlaces = (p) =>
  ev(p, async () => {
    const { client, project } = window.sharedcopper;
    // (An earlier step may have gone to one part)
    project.pane.fit();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const ask = (absent) => client.request("sharedcopper.sim.v1.Circuit", { options: { absent }, files: {} });
    const first = await ask([]);
    const { places } = first.wants ? await ask(first.wants.map((w) => w.path)) : first;
    const r = document.getElementById("sch-canvas").getBoundingClientRect();
    return places.map((q) => {
      const c = project.pane.view.worldToCss(...q.at);
      return { ...q, x: r.x + c.x, y: r.y + c.y };
    });
  });
/** Where the part @a ref is on the screen: in the middle of its pins. */
const partAt = async (p, ref) => {
  const pins = (await sheetPlaces(p)).filter((q) => q.reference === ref);
  return ["x", "y"].map((k) => pins.reduce((n, q) => n + q[k], 0) / pins.length);
};
/** What the sheets say of a part's model: KiCad's own reading of its fields. */
const modelOf = (p, reference) =>
  ev(
    p,
    async (reference) => {
      const ask = (absent) => window.sharedcopper.client.request("sharedcopper.sim.v1.Model", { options: { reference, absent }, files: {} });
      const first = await ask([]);
      return first.wants ? ask(first.wants.map((w) => w.path)) : first;
    },
    reference,
  );
const canvas = (p, nth = 0) => p.page.locator(`${PANEL} .pv-chart-canvas`).nth(nth).boundingBox();
const cursorTable = (p) => ev(p, () => [...document.querySelectorAll(".pv-chart-between tbody tr")].map((r) => [...r.children].map((c) => c.textContent.replace(/\s/g, " "))));
/** "4.27 ms" as a number. */
const quantity = (t) => {
  const m = /^(-?[\d.e-]+)\s*([fpnµmkMGT]?)/.exec(t.replace("\u2212", "-"));
  return m ? Number(m[1]) * { "": 1, f: 1e-15, p: 1e-12, n: 1e-9, µ: 1e-6, m: 1e-3, k: 1e3, M: 1e6, G: 1e9, T: 1e12 }[m[2]] : NaN;
};

try {
  if (["S1", "S2", "S3", "S4", "S5", "S6", "S8", "S9", "S11", "S12", "S13", "S14", "S15"].some(runs)) {
    await createDemo("simulation/rectifier");
    const alice = await open("Alice");
    await simulator(alice);
    const stop = await field(alice, "Stop time").inputValue();
    const first = { kind: await alice.page.locator(`${PANEL} .pv-bar .props-menu-btn`).first().innerText(), stop, step: await field(alice, "Step").inputValue(), picked: Object.keys(await picked(alice)) };
    await run(alice);
    const [mean, rms] = native["simulation/rectifier .tran 1u 10m"].voltages["/rect_out"];
    if (runs("S1")) {
      const got = await curve(alice, "V(/rect_out)");
      await shot(alice, "s1");
      step(
        "S1 the project's analysis runs, and gives what the native ngspice does",
        {
          analysis: /Transient/.test(first.kind) && first.stop === "10" && first.step === "1",
          "the workbook's signals": first.picked.sort().join() === "V(/rect_out),V(/signal_in)",
          "as the native one": near(got.mean, mean, 0.002) && near(got.rms, rms, 0.002),
          "to the end": near(got.end, 0.01, 1e-7),
          drawn: (await inked(alice, 0, 1)) > 300 && (await inked(alice, 0, 2)) > 300,
          "no trouble": !(await texts(alice, "error")).length && !alice.said.length,
        },
        { first, got, mean, rms, said: alice.said },
      );
    }

    if (runs("S2")) {
      const before = await picked(alice);
      await pick(alice, "I(D1)");
      const two = await charts(alice);
      await pick(alice, "V(/signal_in)");
      await pick(alice, "V(Net-(D1-A))");
      const after = await picked(alice);
      const find = alice.page.locator(`${PANEL} .pv-find input`);
      await find.fill("r1");
      const found = await ev(alice, () => [...document.querySelectorAll(".pv-list-item:not([hidden])")].map((e) => e.dataset.value));
      await find.press("Escape");
      const stays = (await alice.page.locator(PANEL).count()) === 1 && (await find.inputValue()) === "";
      const chip = alice.page.locator(`${PANEL} .pv-chart-chip`, { hasText: "V(Net-(D1-A))" });
      await chip.hover();
      await chip.locator("button").click();
      await sleep(250);
      const out1 = await charts(alice);
      await pick(alice, "V(/signal_in)");
      const current = await curve(alice, "I(D1)");
      step(
        "S2 signals: picked, found, taken out",
        {
          "a chart for each quantity": two.length === 2 && two[0].y === "Voltage" && two[1].y === "Current" && two[1].lines.join() === "I(D1)",
          "a color stays": after["V(/rect_out)"] === before["V(/rect_out)"] && after["I(D1)"] !== before["V(/rect_out)"],
          "a free color is taken again": after["V(Net-(D1-A))"] === before["V(/signal_in)"],
          found: found.sort().join() === "I(R1),P(R1)",
          "Escape empties the field and closes nothing": stays,
          "out at the chart": !out1[0].lines.includes("V(Net-(D1-A))") && !(await picked(alice))["V(Net-(D1-A))"],
          "the diode's current": current.most > 1e-5 && current.least > -current.most / 10,
        },
        { two, after, found, out1, current },
      );
      await pick(alice, "I(D1)");
    }

    if (runs("S3")) {
      const b = await canvas(alice);
      const [left, right] = [b.x + 62, b.x + b.width - 14];
      const at = (f) => left + f * (right - left);
      const y = b.y + b.height * 0.4;
      // (The source's first peak: 1 kHz, so at 0.25 ms of 10)
      await alice.page.mouse.move(at(0.025), y);
      await sleep(150);
      const peak = (await charts(alice))[0];
      await alice.page.mouse.move(at(0.2), y);
      await alice.page.mouse.down();
      await alice.page.mouse.move(at(0.3), y, { steps: 6 });
      await shot(alice, "s3-drag");
      await alice.page.mouse.up();
      await sleep(400);
      const zoomed = await view(alice);
      // (Now from 2 to 3 ms: a peak at 2.25 ms)
      await alice.page.mouse.move(at(0.25), y);
      await sleep(150);
      const inside = (await charts(alice))[0];
      await alice.page.mouse.wheel(0, -300);
      await sleep(300);
      const closer = (await charts(alice))[0];
      await alice.page.mouse.down({ button: "middle" });
      await alice.page.mouse.move(at(0.75), y, { steps: 6 });
      await alice.page.mouse.up({ button: "middle" });
      await sleep(150);
      const moved = (await charts(alice))[0];
      await shot(alice, "s3-zoomed");
      await alice.page.mouse.dblclick(at(0.5), y);
      await sleep(400);
      const all = !(await view(alice));
      await alice.page.click(`${PANEL} [aria-label="Cursors"]`);
      const drag = async (from, to) => {
        await alice.page.mouse.move(at(from), y);
        await alice.page.mouse.down();
        await alice.page.mouse.move(at(to), y, { steps: 6 });
        await alice.page.mouse.up();
        await sleep(100);
      };
      await drag(1 / 3, 0.425);
      await drag(2 / 3, 0.525);
      const table = await cursorTable(alice);
      await shot(alice, "s3-cursors");
      const still = !(await view(alice));
      await alice.page.click(`${PANEL} [aria-label="Cursors"]`);
      const input = (c) => quantity(c.values[c.lines.indexOf("V(signal_in)")]);
      step(
        "S3 the chart: values, zoom, cursors",
        {
          "the value at the pointer": near(input(peak), 1, 0.01),
          "dragged over: closer": zoomed && near(input(inside), 1, 0.01),
          "the wheel keeps what is under the pointer": near(input(closer), 1, 0.01),
          "the middle button takes it along": near(input(moved), 1, 0.01),
          "a double click: all of it": all,
          cursors: table.length === 3 && near(quantity(table[0][1]), 4.25e-3, 4e-5) && near(quantity(table[0][2]), 5.25e-3, 4e-5) && near(quantity(table[0][3]), 1e-3, 6e-5),
          "as a frequency too": /1(\.0\d*)? kHz|9\d\d(\.\d+)? Hz/.test(table[0][3]),
          "a cursor's drag doesn't zoom": still,
        },
        { peak, inside, closer, moved, table },
      );
    }

    if (runs("S4")) {
      await ev(alice, () => document.querySelector(".pv-chart-bar button:last-child").focus());
      const { keyboard } = alice.page;
      await alice.page.locator(`${PANEL} .pv-chart-stage`).focus();
      await keyboard.press("Home");
      for (let i = 0; i < 5; i++) await keyboard.press("ArrowRight");
      await sleep(150);
      const said = await ev(alice, () => document.querySelector(".pv-chart [aria-live]").textContent.replace(/\s/g, " "));
      await keyboard.press("a");
      await keyboard.press("Shift+ArrowRight");
      await keyboard.press("b");
      await sleep(150);
      const table = await cursorTable(alice);
      await keyboard.press("+");
      await sleep(300);
      const zoomed = await view(alice);
      await keyboard.press("0");
      await sleep(300);
      const all = !(await view(alice));
      await alice.page.click(`${PANEL} [aria-label="Cursors"]`);
      const list = alice.page.locator(`${PANEL} .pv-list-item[tabindex="0"]`);
      await list.focus();
      await keyboard.press("End");
      const last = await ev(alice, () => document.activeElement.dataset.value);
      await keyboard.press(" ");
      await sleep(250);
      const on = !!(await picked(alice))[last];
      await keyboard.press(" ");
      await sleep(250);
      step(
        "S4 the keyboard",
        {
          "says the values": /^500 µs: V\(rect_out\) .* V\(signal_in\)/.test(said),
          cursors: near(quantity(table[0][1]), 5e-4, 1e-6) && near(quantity(table[0][2]), 1.5e-3, 1e-6),
          zooms: zoomed && all,
          "the list": last?.startsWith("P(") && on && !(await picked(alice))[last],
        },
        { said, table, last },
      );
    }

    if (runs("S5")) {
      await field(alice, "Stop time").fill("500 ms");
      await button(alice, "Run").click();
      await until(async () => ((await curve(alice, "V(/rect_out)"))?.end ?? 0) > 0.011, 30000);
      const early = await curve(alice, "V(/rect_out)");
      await sleep(600);
      const later = await curve(alice, "V(/rect_out)");
      const progress = await ev(alice, () => Number(document.querySelector(".pv-progress").getAttribute("aria-valuenow")));
      await shot(alice, "s5");
      const began = Date.now();
      await button(alice, "Stop").click();
      await button(alice, "Run").waitFor({ timeout: 5000 });
      const took = Date.now() - began;
      const end = await curve(alice, "V(/rect_out)");
      await sleep(500);
      const after = await curve(alice, "V(/rect_out)");
      step(
        "S5 a long run",
        { grows: later.points > early.points, "not at its end": later.end < 0.5, "Stop ends it": took < 1000 && after.points === end.points, "what there is stays": (await inked(alice, 0, 1)) > 20 && progress > 0 },
        { early, later, progress, took, end },
      );
      await field(alice, "Stop time").fill("10 ms");
      await run(alice);
    }

    if (runs("S6")) {
      const b = await canvas(alice);
      await alice.page.mouse.move(b.x + b.width * 0.5, b.y + 60);
      await alice.page.mouse.wheel(0, -300);
      await sleep(300);
      const before = { run: await lastRun(alice), out: await curve(alice, "V(/rect_out)") };
      const project = (what, ...args) => ev(alice, ([what, args]) => window.sharedcopper.project[what](...args), [what, args]);
      const symbol = async (ref) => (await project("findSymbols", [ref]))[0].uuid;
      // The load from 100k to 1k: the capacitor is emptied much faster
      const r2 = await symbol("R2");
      await project("setProps", r2, { Value: "1k" });
      const again = await until(async () => (await lastRun(alice)) > before.run && !(await running(alice)), 15000);
      await sleep(400);
      const after = { run: await lastRun(alice), out: await curve(alice, "V(/rect_out)"), zoomed: await view(alice) };
      await shot(alice, "s6");
      await project("setField", r2, { name: "Note", text: "The load" });
      await sleep(1500);
      const noted = await lastRun(alice);
      await project("setProps", r2, { Value: "100k" });
      await until(async () => (await lastRun(alice)) > after.run && !(await running(alice)), 15000);
      step(
        "S6 a value changed on the sheet",
        { "runs again by itself": !!again && after.run > before.run, "with the new value": after.out.mean < before.out.mean / 2, "the zoom stays": after.zoomed, "a note: nothing to do": noted === after.run, "and back": near((await curve(alice, "V(/rect_out)")).mean, before.out.mean, 1e-6) },
        { before, after, noted },
      );
      await alice.page.click(`${PANEL} [aria-label="Show all"]`);
    }

    if (runs("S8")) {
      await analysis(alice, "Operating point");
      await run(alice);
      const rows = await ev(alice, () => [...document.querySelectorAll(".plugin-panel .pv-result")].map((r) => r.innerText.replace(/\s+/g, " ").trim()));
      await shot(alice, "s8-op");
      await analysis(alice, "DC sweep");
      await field(alice, "From").fill("");
      const disabled = !!(await until(() => button(alice, "Run").isDisabled(), 3000));
      await alice.page.locator(`${PANEL} .pv-choice`, { hasText: "Source" }).locator("button").first().click();
      const v1 = alice.page.locator('.popup-menu [data-label="V1"], .segmented button:text-is("V1")').first();
      if (await v1.isVisible()) await v1.click();
      await sleep(200);
      await field(alice, "From").fill("-2");
      await field(alice, "To").fill("2");
      await field(alice, "Step").fill("0.1");
      await run(alice);
      const dc = await curve(alice, "V(/rect_out)");
      const dcCharts = await charts(alice);
      await shot(alice, "s8-dc");
      await analysis(alice, "Noise");
      const choose = async (label, option) => {
        const f = alice.page.locator(`${PANEL} .pv-choice`, { hasText: label }).first();
        if (await f.locator(".segmented").count()) return f.locator("button", { hasText: option }).first().click();
        await f.locator("button").first().click();
        await alice.page.locator(`.popup-menu [data-label="${option}"]`).click();
      };
      await choose("Output net", "rect_out");
      await sleep(200);
      await choose("Input source", "V1");
      await sleep(200);
      await run(alice);
      const noise = await curve(alice, "onoise");
      const noiseCharts = await charts(alice);
      await shot(alice, "s8-noise");
      await analysis(alice, "Custom command");
      await alice.page.locator(PANEL).getByRole("textbox", { name: "Command", exact: true }).fill(".tf V(rect_out) V1");
      await sleep(200);
      await run(alice);
      const single = await ev(alice, () => [...document.querySelectorAll(".plugin-panel .pv-result")].map((r) => r.innerText.replace(/\s+/g, " ").trim()));
      await shot(alice, "s8-custom");
      step(
        "S8 operating point, DC sweep, noise",
        {
          "every value": rows.length === 13 && rows.some((r) => /^V\(signal_in\) 0 V$/.test(r)),
          "a number missing, nothing to run": disabled,
          "the diode's knee": dc?.points === 41 && dc.most > 0.8 && dc.most < 2 && dc.least > -0.1 && dcCharts[0].y === "Voltage",
          noise: noise?.points > 20 && noise.most > 0 && noiseCharts.length === 1 && noiseCharts[0].lines.join() === "Output noise,Input noise",
          "a transfer function": single.length === 3 && single.some((r) => /^Transfer function /.test(r)),
          "no trouble": !(await texts(alice, "error")).length,
        },
        { rows, dc, dcCharts, noise, noiseCharts, single, errors: await texts(alice, "error") },
      );
    }

    if (runs("S11")) {
      await analysis(alice, "AC sweep");
      await field(alice, "To").fill("2 MHz");
      await pick(alice, "I(V1)");
      const before = Object.keys(await picked(alice));
      await sleep(900);
      await closePanel(alice);
      await until(async () => !(await alice.page.locator(PANEL).count()));
      await load(alice);
      await simulator(alice);
      const again = { kind: await alice.page.locator(`${PANEL} .pv-bar .props-menu-btn`).first().innerText(), to: await field(alice, "To").inputValue(), picked: Object.keys(await picked(alice)) };
      step("S11 opened again", { analysis: /AC sweep/.test(again.kind) && again.to === "2", signals: again.picked.sort().join() === before.sort().join() }, { before, again });
    }

    if (runs("S9")) {
      const project = (what, ...args) => ev(alice, ([what, args]) => window.sharedcopper.project[what](...args), [what, args]);
      await analysis(alice, "Transient");
      await field(alice, "Stop time").fill("");
      await sleep(200);
      const empty = { disabled: await button(alice, "Run").isDisabled(), note: await alice.page.locator(`${PANEL} .pv-bar .pv-note.is-problem`).allInnerTexts() };
      await field(alice, "Stop time").fill("10 ms");
      await sleep(200);
      const [{ uuid } = {}] = await project("findSymbols", ["#PWR01", "#PWR1", "#GND1", "#PWR02"]);
      if (uuid) await project("remove", [uuid]);
      await sleep(1500);
      await button(alice, "Run").click();
      // (The change had said it already, and a new run begins without it)
      const none = (await until(async () => ((said) => said.length && said)(!(await running(alice)) && (await texts(alice, "error"))), 15000)) || [];
      const warned = await ev(alice, () => document.querySelector(".plugin-panel").innerText.slice(0, 600));
      await shot(alice, "s9-ground");
      if (uuid) await project("undo");
      await sleep(1500);
      await run(alice);
      step(
        "S9 what can't run says why",
        { "a field left empty": empty.disabled && empty.note.join().includes("Required"), "no ground": /no ground/.test(none.join()), "and once it's there": !(await texts(alice, "error")).length && (await curve(alice, "V(/rect_out)"))?.points > 100 },
        { empty, none, uuid, warned, there: await texts(alice, "note") },
      );
    }

    if (runs("S13")) {
      await analysis(alice, "Transient");
      await run(alice);
      const begun = Object.keys(await picked(alice));
      const places = await sheetPlaces(alice);
      const at = (what) => places.find((q) => Object.entries(what).every(([k, v]) => q[k] === v));
      const over = async (p) => {
        await alice.page.mouse.move(p.x, p.y, { steps: 3 });
        await sleep(400);
        return ev(alice, () => document.querySelector(".pick-tip:not([hidden])")?.textContent ?? null);
      };
      await button(alice, "Probe").click();
      await alice.page.waitForSelector(".pick-bar");
      const [wire, pin] = [at({ net: "/signal_in" }), at({ reference: "C1", pin: "1" })];
      const names = { wire: await over(wire), pin: await over(pin), nothing: await over({ x: wire.x, y: wire.y - 60 }) };
      await alice.page.mouse.click(pin.x, pin.y);
      await until(async () => "I(C1)" in (await picked(alice)));
      const clicked = Object.keys(await picked(alice));
      const after = await over(pin);
      await shot(alice, "s13-probe");
      const shown = (await charts(alice)).length;
      await alice.page.mouse.click(pin.x, pin.y);
      await until(async () => !("I(C1)" in (await picked(alice))));
      const selected = await ev(alice, () => window.sharedcopper.project.tools.selection.length);
      await alice.page.keyboard.press("Escape");
      await sleep(200);
      const ended = { bar: await alice.page.locator(".pick-bar").count(), pressed: await button(alice, "Probe").getAttribute("aria-pressed") };
      // A drawing tool takes the canvas back
      await button(alice, "Probe").click();
      await alice.page.waitForSelector(".pick-bar");
      await ev(alice, () => window.sharedcopper.project.drawing.setTool("wire"));
      const drawing = await until(async () => !(await alice.page.locator(".pick-bar").count()), 3000);
      await ev(alice, () => window.sharedcopper.project.drawing.setTool(""));
      step(
        "S13 picked on the sheet",
        {
          "a wire": names.wire === (begun.includes("V(/signal_in)") ? "Remove V(signal_in)" : "V(signal_in)"),
          "a pin": names.pin === "I(C1)",
          nothing: names.nothing === null,
          "a click shows it": clicked.includes("I(C1)") && shown === 2,
          "and the next takes it back": after === "Remove I(C1)",
          "nothing selected": selected === 0,
          "Esc ends it": ended.bar === 0 && ended.pressed === "false",
          "a tool ends it": !!drawing,
        },
        { begun, names, clicked, after, shown, ended, drawing },
      );
    }

    if (runs("S14")) {
      await analysis(alice, "Operating point");
      await run(alice);
      const card = alice.page.locator(".plugin-layers", { hasText: "Operating point" });
      await card.waitFor({ timeout: 5000 });
      const wire = (await sheetPlaces(alice)).find((q) => q.net === "/rect_out");
      // (The dark that a value is on, beside the middle of its net)
      const value = () =>
        ev(
          alice,
          ({ x, y }) =>
            [...document.querySelectorAll("#sch-canvas canvas")].some((c) => {
              const r = c.getBoundingClientRect();
              const g = r.width && c.getContext("2d");
              return !!g && g.getImageData(((x + 8 - r.x) * c.width) / r.width, ((y - 7 - r.y) * c.height) / r.height, 1, 1).data[3] > 150;
            }),
          wire,
        );
      const there = await until(value, 3000);
      await shot(alice, "s14-sheet");
      await button(alice, "Show on sheets").click();
      const off = await until(async () => !(await card.locator(":scope > *").count()) && !(await value()), 3000);
      await button(alice, "Show on sheets").click();
      await until(async () => (await card.locator(":scope > *").count()) === 1);
      await card.locator('[aria-label^="Remove"]').first().click();
      const removed = await until(async () => (await button(alice, "Show on sheets").getAttribute("aria-pressed")) === "false", 3000);
      step("S14 the operating point on the sheet", { "a value at the net": !!there, "turned off": !!off, "removed on its card": !!removed });
      await analysis(alice, "Transient");
    }

    if (runs("S15")) {
      const boxes = () => ev(alice, () => Object.fromEntries([["sheet", "#sch-stage"], ["panel", ".plugin-panel"]].map(([k, s]) => [k, document.querySelector(s).getBoundingClientRect().toJSON()])));
      const under = await boxes();
      const edge = await alice.page.locator(".plugin-panel-edge").boundingBox();
      await alice.page.mouse.move(edge.x + 300, edge.y + 3);
      await alice.page.mouse.down();
      await alice.page.mouse.move(edge.x + 300, edge.y - 77, { steps: 4 });
      await alice.page.mouse.up();
      const higher = await boxes();
      await alice.page.locator('.plugin-panel [aria-label="Float over the design"]').click();
      const free = await boxes();
      const role = await alice.page.locator(PANEL).getAttribute("role");
      await closePanel(alice);
      await until(async () => !(await alice.page.locator(PANEL).count()));
      await simulator(alice);
      const again = await boxes();
      await alice.page.locator('.plugin-panel [aria-label="Dock under the design"]').click();
      const back = await boxes();
      await shot(alice, "s15-under");
      step(
        "S15 under the sheet, and as a window",
        {
          "under it": near(under.panel.top, under.sheet.bottom, 1) && near(under.panel.width, under.sheet.width, 1),
          "its edge moves": near(higher.panel.height, under.panel.height + 80, 4) && near(higher.sheet.bottom, higher.panel.top, 1),
          "a window": free.sheet.height > higher.sheet.height + 200 && role === "dialog",
          "is one again": near(again.panel.width, free.panel.width, 2) && again.sheet.height === free.sheet.height,
          "and back, as high as before": near(back.panel.height, higher.panel.height, 2),
        },
        { under, higher, free, again, back, role },
      );
    }

    if (runs("S12")) {
      const phone = await open("Phone", { viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: engine !== "firefox" });
      await simulator(phone);
      await run(phone);
      const wide = await ev(phone, () => [document.documentElement.scrollWidth, ...[...document.querySelectorAll(".plugin-panel *")].filter((e) => e.checkVisibility()).map((e) => e.getBoundingClientRect().right)].reduce((a, b) => Math.max(a, b)));
      const order = await ev(phone, () => document.querySelector(".pv-main").getBoundingClientRect().top < document.querySelector(".pv-side").getBoundingClientRect().top);
      await shot(phone, "s12");
      const b = await canvas(phone);
      await phone.page.click(`${PANEL} [aria-label="Zoom in"]`);
      await sleep(300);
      await phone.page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
      await sleep(200);
      const touched = (await charts(phone))[0];
      const zoomed = await view(phone);
      // The sheet has the screen while something is picked on it
      await button(phone, "Probe").click();
      await phone.page.waitForSelector(".pick-bar");
      const pin = (await sheetPlaces(phone)).find((q) => q.reference === "C1" && q.pin === "1");
      const hidden = !(await phone.page.locator(PANEL).isVisible());
      await shot(phone, "s12-pick");
      // (The part, below its pin: at this size a finger can't tell the pin from the wire at its end)
      await phone.page.touchscreen.tap(Math.round(pin.x), Math.round(pin.y + 5));
      await sleep(500);
      await phone.page.locator(".pick-bar button").click();
      await phone.page.waitForSelector(PANEL, { state: "visible" });
      const tapped = Object.keys(await picked(phone));
      step(
        "S12 a phone",
        { "nothing wider": wide <= 391, "the chart first": order, "a tap reads the values": touched.values.every((v) => /V$/.test(v)), zoomed, "the sheet to pick on": hidden, "a tap picks": tapped.includes("P(C1)") },
        { wide, touched, pin, tapped },
      );
      await phone.page.context().close();
    }
    await alice.page.context().close();
  }

  if (runs("S7")) {
    await createDemo("simulation/sallen_key");
    const p = await open("Bob");
    await simulator(p);
    const first = { kind: await p.page.locator(`${PANEL} .pv-bar .props-menu-btn`).first().innerText(), points: await field(p, "Points").inputValue(), picked: Object.keys(await picked(p)) };
    await run(p);
    const [size, phase] = [await curve(p, "V(/lowpass)", "dB"), await curve(p, "V(/lowpass)", "deg")];
    const b = await canvas(p);
    // 1 Hz to 1 MHz, six decades: 100 Hz is a third of the way
    await p.page.mouse.move(b.x + 62 + (b.width - 76) / 3, b.y + 40);
    await sleep(200);
    const at100 = await charts(p);
    await shot(p, "s7");
    step(
      "S7 an AC sweep",
      {
        "the sheet's analysis": /AC sweep/.test(first.kind) && first.points === "10",
        "what varies is shown": first.picked.join() === "V(/lowpass)",
        "a low pass": near(size.most, 0, 0.5) && size.least < -30,
        "its phase, without jumps": phase.most <= 1 && phase.least < -170,
        "two charts, a logarithmic axis": at100.length === 2 && at100[1].y === "Phase" && at100[0].values.every((v) => near(quantity(v), 0, 1)),
        "no trouble": !(await texts(p, "error")).length,
      },
      { first, size, phase, at100, errors: await texts(p, "error") },
    );
    await p.page.context().close();
  }

  if (runs("S16")) {
    await createDemo("simulation/sallen_key");
    const p = await open("Erin");
    await simulator(p);
    await run(p);
    const slider = (ref) => p.page.locator(`${PANEL} .pv-slider`, { hasText: ref });
    const thumb = (ref) => slider(ref).getByRole("slider");
    const now = async (ref) => Number(await thumb(ref).getAttribute("aria-valuenow"));
    /** How far the curve is from what a Sallen-Key filter with these parts gives, dB, up to 20 kHz (where the amplifier is ideal). */
    const off = (r1, r2 = 1e3, c1 = 1e-7, c2 = 1e-7) =>
      ev(
        p,
        ([r1, r2, c1, c2]) => {
          const { all } = [...window.sharedcopper.plugins.running.values()][0].curves;
          // (The last run may be the one behind the curves, with the sheet's values)
          const runs = [...new Set([...all.keys()].map((k) => parseInt(k, 10)))].sort((a, b) => b - a).slice(0, 2);
          return Math.min(
            ...runs.map((run) => {
              const [x, y] = [all.get(`${run}  x`), all.get(`${run} dB V(/lowpass)`)];
              if (!x || !y || x.length !== y.length) return Infinity;
              let most = 0;
              for (let i = 0; i < x.length && x.values[i] < 2e4; i++) {
                const w = 2 * Math.PI * x.values[i];
                most = Math.max(most, Math.abs(y.values[i] + 20 * Math.log10(Math.hypot(1 - w * w * r1 * r2 * c1 * c2, w * c2 * (r1 + r2)))));
              }
              return most;
            }),
          );
        },
        [r1, r2, c1, c2],
      );
    const value = (ref) => ev(p, async (ref) => (await window.sharedcopper.client.request("sharedcopper.sim.v1.Model", { options: { reference: ref }, files: {} })).value, ref);
    const sheets = await off(1e3);
    await button(p, "Tune").click();
    await p.page.waitForSelector(".pick-bar");
    const pins = (await sheetPlaces(p)).filter((q) => q.reference === "R1");
    const [x, y] = [(pins[0].x + pins[1].x) / 2, (pins[0].y + pins[1].y) / 2];
    await p.page.mouse.move(x, y, { steps: 3 });
    await sleep(400);
    const named = await ev(p, () => document.querySelector(".pick-tip:not([hidden])")?.textContent ?? null);
    await p.page.mouse.click(x, y);
    await slider("R1").waitFor();
    await p.page.keyboard.press("Escape");
    // Dragged: the curves are the ones of the value under the finger before it is let go
    const track = await slider("R1").locator(".slider-track").boundingBox();
    const before = await lastRun(p);
    await p.page.mouse.move(track.x + track.width / 2, track.y + track.height / 2);
    await p.page.mouse.down();
    await p.page.mouse.move(track.x + track.width * 0.8, track.y + track.height / 2, { steps: 10 });
    const dragged = await until(async () => (await lastRun(p)) > before && (await off(await now("R1"))) < 0.2 && now("R1"), 8000);
    const kept = await ev(p, () => new Set([...[...window.sharedcopper.plugins.running.values()][0].curves.all.keys()].map((k) => parseInt(k, 10))).size);
    const legend = (await charts(p)).map((c) => c.lines.length);
    await shot(p, "s16-drag");
    await p.page.mouse.up();
    // The keys: the next of the usual values; and typed, past the end of the track
    await thumb("R1").press("ArrowRight");
    const next = await now("R1");
    const input = slider("R1").locator("input");
    await input.fill("10k");
    await input.press("Enter");
    const typed = { fits: await until(async () => (await off(1e4)) < 0.2, 8000), most: await until(async () => (await thumb("R1").getAttribute("aria-valuemax")) === "20000", 3000), text: await input.inputValue() };
    await input.fill("ten");
    await input.press("Enter");
    const wrong = await input.getAttribute("aria-invalid");
    await input.press("Escape");
    const untouched = await value("R1");
    // Another one from the menu, and both at once
    await p.page.locator(`${PANEL} .props-menu-btn`, { hasText: "Add a part" }).click();
    await p.page.locator(".popup-menu [role^=menuitem]", { hasText: "C2" }).click();
    await slider("C2").locator("input").fill("22n");
    await slider("C2").locator("input").press("Enter");
    const both = await until(async () => (await off(1e4, 1e3, 1e-7, 2.2e-8)) < 0.2, 8000);
    await shot(p, "s16-two");
    // Kept, it is on the sheet
    await button(p, "Keep").first().click();
    const written = await until(async () => (await value("R1")) === "10k" && "10k", 8000);
    const after = await until(async () => (await off(1e4, 1e3, 1e-7, 2.2e-8)) < 0.2 && (await button(p, "Keep").first().isDisabled()), 8000);
    // Turned off, the curves are the sheet's again; and an undo goes through to them
    await button(p, "Tune").click();
    const back = await until(async () => (await off(1e4)) < 0.2, 8000);
    const gone = await until(async () => !(await p.page.locator(`${PANEL} .pv-slider`).count()), 3000);
    await ev(p, () => window.sharedcopper.project.undo());
    const undone = await until(async () => (await value("R1")) === "1k" && (await off(1e3)) < 0.2, 8000);
    await button(p, "Tune").click();
    const again = [await now("R1"), await now("C2")];
    await p.page.setViewportSize({ width: 390, height: 800 });
    await sleep(500);
    const wide = await ev(p, () => Math.max(...[...document.querySelectorAll(".plugin-panel *")].filter((e) => e.checkVisibility()).map((e) => e.getBoundingClientRect().right)));
    await shot(p, "s16-phone");
    step(
      "S16 values turned",
      {
        "the filter first": sheets < 0.2,
        "its name on the sheet": /^R1\s+1 k\u03a9$/.test(named ?? ""),
        "follows a drag": dragged > 1.4e3 && dragged < 1.7e3,
        "the sheet's curves stay behind": kept >= 2 && legend.join() === "1,1",
        "a key goes a step": next > dragged && [1.6e3, 1.8e3].includes(next),
        typed: !!typed.fits && !!typed.most && typed.text.replace(/\s/g, " ") === "10 k\u03a9",
        "what isn't a number": wrong === "true",
        "the sheet is as it was": untouched === "1k",
        "two at once": !!both,
        "kept on the sheet": written === "10k" && !!after,
        "off again": !!back && !!gone,
        undone: !!undone,
        "the parts are remembered": again.join() === "1000,1e-7",
        "a phone": wide <= 391,
        "no trouble": !(await texts(p, "error")).length,
      },
      { sheets, named, dragged, kept, legend, next, typed, wrong, written, again, wide, errors: await texts(p, "error"), notes: await texts(p, "warning") },
    );
    await p.page.context().close();
  }

  if (["S17", "S18"].some(runs)) {
    const panel = (p) => p.page.locator(PANEL, { hasText: "Simulation model:" });
    const saver = (p) => panel(p).getByRole("button", { name: "Save", exact: true });
    const fieldOf = (p, label) => panel(p).locator(".pv-field", { hasText: label }).locator("input, textarea");
    const menuOf = (p, label) => panel(p).locator(".pv-field", { has: p.page.getByText(label, { exact: true }) }).locator(".props-menu-btn");
    const choose = async (p, label, item) => {
      await menuOf(p, label).click();
      await p.page.locator('.popup-menu [role^="menuitem"]').filter({ hasText: new RegExp(`^\\s*${item.replace(/[-+.]/g, "\\$&")}\\s*$`) }).first().click();
    };
    const from = (p, label) => panel(p).getByRole("radio", { name: label, exact: true }).click();
    const edit = async (p, ref) => {
      await p.page.mouse.click(...(await partAt(p, ref)));
      await p.page.getByRole("button", { name: "Simulation Model…", exact: true }).click();
      await panel(p).getByText("Model from").waitFor();
    };
    const save = async (p) => {
      await until(async () => !(await saver(p).isDisabled()), 5000);
      await saver(p).click();
      return until(async () => !(await panel(p).count()), 8000);
    };
    const undo = (p) => ev(p, () => window.sharedcopper.project.undo());

    if (runs("S17")) {
      await createDemo("simulation/sallen_key");
      const p = await open("Frank");
      // Its value: what isn't one, and another number
      await edit(p, "R1");
      const unchanged = await saver(p).isDisabled();
      const resistance = fieldOf(p, "Resistance");
      await resistance.fill("ten");
      const wrong = await until(async () => (await resistance.getAttribute("aria-invalid")) === "true" && (await saver(p).isDisabled()), 5000);
      await resistance.fill("");
      await resistance.pressSequentially("2.2 kΩ", { delay: 60 });
      const typed = await resistance.inputValue();
      await shot(p, "s17-value");
      const saved = await save(p);
      const value = await until(async () => (await modelOf(p, "R1")).value === "2.2k" && modelOf(p, "R1"), 5000);
      await undo(p);
      const undone = await until(async () => (await modelOf(p, "R1")).value === "1k", 5000);
      // Built in: another kind of part, with its parameters, and its pins the other way around
      await edit(p, "R2");
      await from(p, "Built-in");
      await choose(p, "Device", "Voltage Source");
      await until(async () => (await menuOf(p, "Device").innerText()).includes("Voltage"), 5000);
      await choose(p, "Type", "Sine");
      await fieldOf(p, "Amplitude").fill("5");
      await fieldOf(p, "Frequency").fill("10k");
      await choose(p, "1", "-");
      const swapped = await until(async () => (await menuOf(p, "2").innerText()).includes("+"), 5000);
      await panel(p).getByRole("button", { name: "SPICE code", exact: true }).click();
      const code = await panel(p).locator(".is-code").innerText({ timeout: 5000 });
      await shot(p, "s17-builtin");
      await save(p);
      const sine = await until(async () => (await modelOf(p, "R2")).type === "V_SIN" && modelOf(p, "R2"), 5000);
      const param = (m, name) => m?.params?.find((o) => o.name === name)?.value;
      // A file that is added there, with more models than fit a menu
      await edit(p, "R2");
      await from(p, "File");
      const models = Array.from({ length: 30 }, (_, i) => `.model D${i + 1}N D(IS=${i + 1}e-14 N=1.1)`).join("\n");
      const [chooser] = await Promise.all([p.page.waitForEvent("filechooser"), choose(p, "File", "Add a file…")]);
      await chooser.setFiles({ name: "diodes.lib", mimeType: "text/plain", buffer: Buffer.from(models) });
      const items = panel(p).locator(".pv-list-item");
      await items.first().waitFor({ timeout: 10000 });
      const listed = await items.count();
      await panel(p).locator(".pv-find input").fill("d17");
      await panel(p).locator(".pv-list-item:not([hidden])").first().click();
      const picked = await until(async () => (await panel(p).innerText()).includes("(is)") && panel(p).locator('.pv-list-item[aria-selected="true"]').allInnerTexts(), 5000);
      await shot(p, "s17-file");
      await save(p);
      const library = await until(async () => (await modelOf(p, "R2")).library === "diodes.lib" && modelOf(p, "R2"), 5000);
      const files = await ev(p, async (id) => (await (await fetch(`/api/projects/${id}/files`)).json()).files.map((f) => f.path), site.projectId);
      await undo(p);
      const oneEdit = await until(async () => (await modelOf(p, "R2")).type === "V_SIN", 5000);
      // From the simulator, a part picked on the sheet; and on a phone
      await simulator(p);
      await button(p, "Model").click();
      await p.page.waitForSelector(".pick-bar");
      await p.page.mouse.click(...(await partAt(p, "U1")));
      await panel(p).getByText("Model from").waitFor();
      const amplifier = { file: await menuOf(p, "File").innerText(), picking: await p.page.locator(".pick-bar").count() };
      const dialect = "SPICE dialect (all of the project's files)";
      const was = (await menuOf(p, dialect).innerText()).trim();
      await choose(p, dialect, "PSpice");
      await p.page.setViewportSize({ width: 390, height: 800 });
      await sleep(500);
      const wide = await ev(p, () => Math.max(...[...document.querySelectorAll(".plugin-panel *")].filter((e) => e.checkVisibility()).map((e) => e.getBoundingClientRect().right)));
      await shot(p, "s17-phone");
      await save(p);
      const written = await until(async () => (await modelOf(p, "U1")).compatibility === "pspice" && "pspice", 8000);
      step(
        "S17 a part's model",
        {
          "nothing to save yet": unchanged,
          "what isn't a number": !!wrong,
          "typed as it is": typed === "2.2 kΩ",
          "its value": !!saved && value?.value === "2.2k" && value.source === "value",
          undone: !!undone,
          "a built-in model": param(sine, "ampl") === "5" && param(sine, "f") === "10k" && sine.source === "builtin",
          "the pins change places": !!swapped && sine?.pins.map((o) => o.to).join() === "1,0",
          "its code": /SIN\(.*5 10k/i.test(code),
          "a file added": listed === 30 && files.includes("diodes.lib"),
          "one of its models": picked?.length === 1 && library?.name === "D17N" && library.source === "library",
          "one edit": !!oneEdit,
          "the dialect of the files": was === "PSpice and LTspice" && !!written,
          "from the simulator": /ad8051\.lib/.test(amplifier.file) && !amplifier.picking,
          "a phone": wide <= 391,
          "no trouble": !(await texts(p, "error")).length,
        },
        { typed, value: value?.value, sine: sine && { params: sine.params?.filter((o) => o.value), pins: sine.pins }, code, listed, picked, files, library: library && { name: library.name, problems: library.problems }, amplifier, dialect: { was, written, now: (await modelOf(p, "U1")).compatibility }, wide, errors: await texts(p, "error") },
      );
      await p.page.context().close();
    }

    if (runs("S18")) {
      await createDemo("simulation/subsheets");
      const p = watch("Grace", await (await context("Grace")).newPage());
      await p.page.goto(`${base}${site.projectUrl}?name=Grace&renderer=${renderer}&view=schematic&sheet=subsheet1.kicad_sch`);
      await p.page.waitForFunction(() => window.sharedcopper?.plugins && window.sharedcopper.project?.session?.connected, null, { timeout: 180000 });
      await sleep(500);
      await edit(p, "R4");
      await fieldOf(p, "Resistance").fill("330");
      const from = await ev(p, () => window.sharedcopper.project.pane.current.path);
      await ev(p, () => window.sharedcopper.project.pane.showSheet(window.sharedcopper.project.pane.sheets[0].path));
      await sleep(500);
      const to = await ev(p, () => window.sharedcopper.project.pane.current.path);
      await save(p);
      const value = await until(async () => (await modelOf(p, "R4")).value === "330" && "330", 5000);
      const others = [(await modelOf(p, "R1")).value, (await modelOf(p, "R6")).value];
      await undo(p);
      const undone = await until(async () => (await modelOf(p, "R4")).value === "100", 5000);
      step("S18 a part on another sheet", { "another sheet is on screen": from !== to, saved: value === "330", "no other part": others.join() === "100,100", undone: !!undone }, { from, to, value, others, undone });
      await p.page.context().close();
    }
  }

  if (runs("S19")) {
    await createDemo("simulation/generic_models");
    const p = await open("Heidi");
    await simulator(p);
    const bar = (name) => p.page.locator(PANEL).getByRole("radio", { name, exact: true });
    const analyses = (p) => ev(p, () => [...document.querySelectorAll('.plugin-panel [role=radiogroup][aria-label="Analyses"] [role=radio]')].map((e) => `${e.textContent}${e.getAttribute("aria-checked") === "true" ? "*" : ""}`));
    const measured = (p) => ev(p, () => [...document.querySelectorAll(".plugin-panel .pv-result")].map((e) => `${e.querySelector(".pv-label").textContent}: ${e.querySelector(".pv-value").textContent}`.replace(/\s/g, " ")));
    const listed = (p) => ev(p, () => [...document.querySelectorAll(".pv-list-group")].at(-1).textContent);
    const tabs = await analyses(p);
    const clean = await button(p, "Save to project").count();
    // Each analysis is by itself, and what it gave stays
    await run(p);
    const time = await charts(p);
    await bar("AC sweep").click();
    await sleep(300);
    const empty = await charts(p);
    const frequencies = await field(p, "Points").inputValue();
    await run(p);
    const sweep = await charts(p);
    await bar("Transient").click();
    const again = await until(async () => JSON.stringify((await charts(p)).map((c) => c.y)) === JSON.stringify(time.map((c) => c.y)), 5000);
    // A signal of one's own: one that isn't right says why, and Enter adds it
    await button(p, "New signal…").click();
    const typing = p.page.locator(PANEL).getByRole("textbox", { name: "New signal" });
    const focused = await until(() => typing.evaluate((e) => e === document.activeElement), 3000);
    const tell = async (text) => {
      await typing.fill(text);
      await typing.press("Enter");
      await sleep(400);
      return (await typing.count()) ? p.page.locator(`${PANEL} .pv-note.is-problem`).allInnerTexts() : [];
    };
    const wrong = [await tell("V(nothere)*2"), await tell("2+2"), await tell("V(out)-(")].map((t) => t.join());
    await shot(p, "s19-wrong");
    await tell("v(out)-V(IN)");
    const own = await until(async () => /Your own.*V\(out\)-V\(in\)/.test(await listed(p)) && listed(p), 5000);
    const drawn = (await charts(p)).flatMap((c) => c.lines).join();
    // Measured: a function of a signal, one that SPICE has, and one that there can't be
    await button(p, "Measure").click();
    await button(p, "Add").click();
    const menu = async (nth, name) => {
      await p.page.locator(`${PANEL} .pv-bar`, { hasText: "Measure" }).last().locator(".props-menu-btn").nth(nth).click();
      await p.page.locator('.popup-menu [role^="menuitem"]').filter({ hasText: name }).first().click();
      await sleep(250);
    };
    await menu(0, "Peak-to-peak");
    await menu(1, "V(out)-V(in)");
    await button(p, "Add").click();
    await menu(0, "SPICE expression…");
    const measurement = p.page.locator(PANEL).getByRole("textbox", { name: "Measurement" });
    for (const text of ["WHEN V(in)=0.05 RISE=1", "WHEN V(in)=7 RISE=1"]) {
      await measurement.fill(text);
      await measurement.press("Enter");
      await sleep(300);
    }
    const values = await measured(p);
    await shot(p, "s19-measured");
    await p.page.locator(`${PANEL} .pv-result`, { hasText: "=7" }).hover();
    await p.page.getByRole("button", { name: "Remove WHEN V(in)=7 RISE=1", exact: true }).click();
    const fewer = await until(async () => (await measured(p)).length === 3, 3000);
    // Another analysis, and all of it saved. Ivan has the window open, and changed nothing
    const ivan = await open("Ivan");
    await simulator(ivan);
    const theirs = await analyses(ivan);
    await button(p, "New analysis").click();
    await sleep(300);
    const three = await analyses(p);
    await button(p, "Save to project").click();
    const saved = await until(async () => !(await button(p, "Save to project").count()), 15000);
    const book = JSON.parse(await fileOf("generic_opamp_bip.wbk"));
    const follows = await until(async () => (await analyses(ivan)).length === 3 && analyses(ivan), 15000);
    // (Everyone keeps the analysis that they are on)
    const ivans = { tabs: follows, own: await listed(ivan), dirty: await button(ivan, "Save to project").count() };
    // Both change something: the second to save is told
    await pick(ivan, "V(/out)");
    await button(p, "Remove DC sweep").click();
    await button(p, "Save to project").click();
    await until(async () => !(await button(p, "Save to project").count()), 15000);
    const told = await until(async () => /have changed/.test((await texts(ivan, "note")).join()), 15000);
    const kept = await analyses(ivan);
    await shot(ivan, "s19-theirs");
    await button(ivan, "Revert").click();
    const reverted = await until(async () => (await analyses(ivan)).length === 2 && !(await button(ivan, "Revert").count()), 5000);
    // Unsaved, it is there after a reload; and on a phone
    await p.page.locator(`${PANEL} .pv-list-item[data-value="V(/out)-V(/in)"]`).hover();
    await p.page.getByRole("button", { name: "Remove V(out)-V(in)", exact: true }).click();
    await sleep(900);
    await load(p);
    await simulator(p);
    const reloaded = { tabs: await analyses(p), own: await listed(p), dirty: await button(p, "Save to project").count() };
    await p.page.setViewportSize({ width: 390, height: 800 });
    await sleep(500);
    const wide = await ev(p, () => Math.max(...[...document.querySelectorAll(".plugin-panel *")].filter((e) => e.checkVisibility()).map((e) => e.getBoundingClientRect().right)));
    await shot(p, "s19-phone");
    const [tran, , dc] = [0, 1, 2].map((i) => book.tabs[i]);
    const names = (tab) => tab?.traces.map((t) => t.signal);
    step(
      "S19 the project's workbook",
      {
        "both analyses": tabs.join() === "Transient*,AC sweep" && frequencies === "10" && !clean,
        "each by itself": time.length === 1 && time[0].y.startsWith("Voltage") && !empty.length && sweep.some((c) => c.y.startsWith("Phase")) && !!again,
        "typed at once": !!focused,
        "says what is wrong": /V\(nothere\)/.test(wrong[0]) && /Name a signal/.test(wrong[1]) && !!wrong[2],
        "one's own": !!own && drawn.includes("V(out)-V(in)"),
        measured: /^Maximum of V\(in\): 9\d\.?\d* mV$/.test(values[0]) && /^Peak-to-peak of V\(out\)-V\(in\): 2\.\d+ V$/.test(values[1]) && /^WHEN V\(in\)=0\.05 RISE=1: 83\.?\d* µs$/.test(values[2]),
        "and what can't be": /Not in these results/.test(values[3]) && !!fewer,
        "a new analysis": theirs.length === 2 && three.length === 3,
        "saved as KiCad has it":
          !!saved &&
          book.user_defined_signals.join() === "V(/out)-V(/in)" &&
          tran.commands[0] === ".tran 10u 10m" &&
          tran.commands.includes(".save all") &&
          tran.measurements.map((m) => m.expr).join() === "MAX V(/in),PP V(/out)-V(/in),WHEN V(/in)=0.05 RISE=1" &&
          names(tran).includes("V(/out)-V(/in)") &&
          book.tabs.some((t) => t.analysis === "AC" && names(t).join() === "V(/out),V(/out)"),
        "somebody else has it at once": ivans.tabs?.length === 3 && /V\(out\)-V\(in\)/.test(ivans.own) && !ivans.dirty,
        "changed on both sides": !!told && kept.length === 3 && !!reverted,
        "unsaved, it stays": reloaded.tabs.length === 2 && !/Your own/.test(reloaded.own) && reloaded.dirty === 1,
        "a phone": wide <= 391,
        "no trouble": !(await texts(p, "error")).length,
      },
      { tabs, clean, time, empty, sweep, frequencies, wrong, own, drawn, values, theirs, three, book: book.tabs.map((t) => [t.analysis, t.commands, names(t)]), dc: dc?.commands, ivans, told, kept, reverted, reloaded, wide, errors: await texts(p, "error") },
    );
    await ivan.page.context().close();
    await p.page.context().close();
  }

  if (runs("S9")) {
    await createDemo("simulation/sallen_key", { "ad8051.lib": null });
    const p = await open("Carol");
    await simulator(p);
    await button(p, "Run").click();
    await until(async () => (await texts(p, "error")).length, 15000);
    await sleep(300);
    const said = (await texts(p, "error")).join();
    await shot(p, "s9-model");
    step("S9 a model without its file", { named: /ad8051\.lib/.test(said), "isn't running": !(await running(p)) }, { said });
    await p.page.context().close();
  }

  if (runs("S10")) {
    await createDemo("simulation/up-down-counter");
    const p = await open("Dave");
    await simulator(p);
    const first = { stop: await field(p, "Stop time").inputValue(), picked: Object.keys(await picked(p)) };
    await run(p);
    const clock = await curve(p, "V(/clk)");
    const notes = await texts(p, "warning");
    await shot(p, "s10");
    // The workbook has two signals of its own: V(/ud)+6, and the count
    const [up, count] = [await curve(p, "sharedcopper_1"), await curve(p, "sharedcopper_2")];
    step("S10 digital parts", { "the workbook's own signals": near(up?.least, 6, 0.1) && near(up?.most, 11, 0.3) && count?.least > 11 && count?.most > 20, "the workbook's": first.stop === "2" && first.picked.includes("V(/clk)"), runs: near(clock.most, 5, 0.3) && clock.points > 100, "says that there are no currents": /digital/.test(notes.join()) && !(await texts(p, "error")).length }, { first, clock, notes });
    await p.page.context().close();
  }
} catch (e) {
  await crashed(e);
}
step("no errors on the pages", { none: !pageErrors.length }, { pageErrors, engine });
await finish();
