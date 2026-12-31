// SPDX-License-Identifier: AGPL-3.0-or-later
// Microvia stacks, on KiCad's kit-dev-coldfire-xilinx_5213 board (4 copper layers, GND fills on In1.Cu and B.Cu) with Alice
// and Bob: Place Microvia Stacks (drawing.ts's "viaStack"), Microvia Stack Properties (app/src/collab/via-stack-dialog.ts),
// and Create Microvia Stack, on KiCad's code in the core (core-harness/src/via_stack.h). Points are mm from the board
// outline's top left.
//   K1  the Draw menu's Place Microvia Stacks on a board without presets asks for the settings; Cancel ends the tool, and
//       nothing is made
//   K2  the settings typed: a mistake is told in the dialog; the stack follows the pointer with its size on the card; a
//       click places it as one group, with the GND of the fill under it; Bob has it; the tool stays on until Esc
//   K3  E on the stack: its settings; Staggered with a pitch moves the vias apart with tracks between, as one group; an
//       undo takes it back
//   K4  the dialog's Edit Presets… opens Board Setup's Microvia Stacks page; with a staggered preset made there the tool
//       starts without asking, names the preset, and goes via by via; Backspace takes one back
//   K5  the card's Preset menu: the other preset is what is placed then
//   K6  two loose microvias selected: Create Microvia Stack makes one item of them, selected
//   K7  while routing, Ctrl+Shift+V: the next click places the stacked preset, the track goes on at the other end's layer,
//       and the finished route is one group with one stack
//   K8  the right-click menu's Place Microvia Stack > a staggered preset: the track ends, the stack goes on from there via
//       by via, and then a new track starts at its last via
//   P1  phone width (390 px): the card and the dialog fit, and a tap places the stack
// Usage: as library-editor.mjs
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { base, context, crashed, createDemo, ev, finish, opt, out, pageErrors, renderer, runs, site, step, until, watch } from "./library-harness.mjs";
import { editsSince } from "./edits-since.mjs";

const BOARD = "kit-dev-coldfire-xilinx_5213";
// The board outline's top left (its Edge.Cuts), nm
const ORIGIN = { x: 71.12e6, y: 55.88e6 };
const MM = 1e6;
const bp = (x, y) => ({ x: ORIGIN.x + x * MM, y: ORIGIN.y + y * MM });

async function open(name, o = {}) {
  const p = watch(name, await (await context(name, o)).newPage());
  await p.page.goto(`${base}${site.projectUrl}?name=${name}&renderer=${renderer}&view=board`);
  await p.page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.drawing, null, { timeout: 180000 });
  await p.page.waitForTimeout(300);
  return p;
}

const seqOf = (p) => ev(p, () => window.sharedcopper.collab.session.serverSeq);
/** Everyone has everything, and the same board. */
const same = async (pages) => {
  for (const p of pages) await ev(p, () => window.sharedcopper.collab.session.settled(20000));
  await until(async () => new Set(await Promise.all(pages.map(seqOf))).size === 1);
  return new Set(await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.boardHash())))).size === 1;
};
const hash = (p) => ev(p, () => window.sharedcopper.collab.boardHash());
const drawing = (p) => ev(p, () => window.sharedcopper.collab.drawing.state);
const idle = (p) => ev(p, () => window.sharedcopper.collab.drawing.idle());
const card = (p) => p.page.locator(".board-draw-hint");
const dialog = (p) => p.page.locator("#via-stack-props");
const inDialog = (p, label) => dialog(p).locator("button", { hasText: new RegExp(`^${label}$`) });
const field = (p, label) => dialog(p).locator(".entry", { has: p.page.locator("label", { hasText: new RegExp(`^${label}$`) }) }).locator("input");
const dialogShown = (p, shown = true) => p.page.waitForFunction((s) => window.sharedcopper.collab.viaStackDialog.shown === s, shown, { timeout: 30000 });
const toolIs = (p, tool) => p.page.waitForFunction((t) => window.sharedcopper.collab.drawing.state.tool === t, tool, { timeout: 30000 });
const edits = (p, from) => editsSince(p, from);

/** The board's microvia stacks: the place, layers, and net of their vias, and how many tracks. */
async function stacks(p) {
  const text = await ev(p, () => window.sharedcopper.collab.boardText());
  const items = new Map([...text.matchAll(/^\t\((via|segment)\b[\s\S]*?^\t\)/gm)].map((m) => [/\(uuid "([^"]+)"/.exec(m[0])[1], m]));
  const nets = new Map([...text.matchAll(/^\t\(net (\d+) "([^"]*)"\)/gm)].map((m) => [m[1], m[2]]));
  return [...text.matchAll(/^\t\(generated\n([\s\S]*?)^\t\)/gm)]
    .filter((m) => m[1].includes("(type via_stack)"))
    .map((m) => {
      const of = [...m[1].slice(m[1].indexOf("(members")).matchAll(/"([0-9a-f-]{36})"/g)].map((id) => items.get(id[1])).filter(Boolean);
      const vias = of
        .filter((i) => i[1] === "via")
        .map((i) => {
          const net = /\(net (?:(\d+)|"([^"]*)")/.exec(i[0]);
          return {
            at: /\(at ([-\d.]+) ([-\d.]+)/.exec(i[0]).slice(1).map((v) => Math.round(v * MM)),
            layers: [.../\(layers ([^)]*)\)/.exec(i[0])[1].matchAll(/"([^"]+)"/g)].map((l) => l[1]).join(),
            size: Math.round(/\(size ([\d.]+)/.exec(i[0])[1] * MM),
            micro: /^\t\(via micro/.test(i[0]),
            net: net?.[2] ?? nets.get(net?.[1]) ?? "",
          };
        })
        .sort((a, b) => ["F", "I", "B"].indexOf(a.layers[0]) - ["F", "I", "B"].indexOf(b.layers[0]) || (a.layers < b.layers ? -1 : 1));
      return { kiid: /\(uuid "([^"]+)"/.exec(m[1])[1], vias, tracks: of.length - vias.length };
    });
}
const apart = (a, b) => Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1]);

/** The view @a across mm wide around @a w. */
async function zoomTo(p, w, across = 20) {
  await ev(
    p,
    async ([x, y, a]) => {
      const { view } = window.sharedcopper.collab;
      const r = document.getElementById("stage").getBoundingClientRect();
      const scale = (a * 1e6) / r.width;
      await view.setViewport(x - (r.width / 2) * scale, y - (r.height / 2) * scale, scale);
    },
    [w.x, w.y, across],
  );
  await p.page.waitForTimeout(200);
}
const at = (p, w) =>
  ev(
    p,
    (w) => {
      const { view } = window.sharedcopper.collab;
      const c = view.worldToCss(w.x, w.y);
      const r = view.canvas.getBoundingClientRect();
      return { x: r.left + c.x, y: r.top + c.y };
    },
    w,
  );
async function moveTo(p, w) {
  const q = await at(p, w);
  await p.page.mouse.move(q.x, q.y, { steps: 4 });
  await idle(p);
  return q;
}
async function clickAt(p, w, o = {}) {
  const q = await moveTo(p, w);
  await p.page.mouse.click(q.x, q.y, o);
  await idle(p);
}
/** Draw > Place Microvia Stacks. */
async function start(p, tap = false) {
  const press = (l) => (tap ? l.tap() : l.click());
  await press(p.page.locator("#tool-draw"));
  await press(p.page.locator('.popup-menu [role="menuitem"][data-label^="Place Microvia Stacks"]').first());
}
/** The dialog's layer @a label is @a layer. */
async function chooseLayer(p, label, layer) {
  await dialog(p).locator(`[data-chooser="${label}"]`).click();
  await dialog(p).locator(`[role^="menuitem"][data-label="${layer}"]`).click();
}
/** Whether @a selector's element is all on the screen, with nothing of it cut off sideways. */
const fits = (p, selector) =>
  ev(
    p,
    (s) => {
      const el = document.querySelector(s);
      const r = el.getBoundingClientRect();
      return el.scrollWidth <= el.clientWidth + 1 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth;
    },
    selector,
  );

try {
  // Two loose microvias, one on the other, on the GND fills
  const text = await readFile(join(opt("demos"), BOARD, `${BOARD}.kicad_pcb`), "utf8");
  const gnd = /^\t\(net (\d+) "GND"\)/m.exec(text)[1];
  const LOOSE = bp(144, 17);
  const LOOSE_IDS = [1, 2].map((i) => `00000000-0000-4000-8000-00000000000${i}`);
  const loose = [["F.Cu", "In1.Cu"], ["In1.Cu", "In2.Cu"]].map(
    ([a, b], i) => `\t(via micro\n\t\t(at ${LOOSE.x / MM} ${LOOSE.y / MM})\n\t\t(size 0.3)\n\t\t(drill 0.1)\n\t\t(layers "${a}" "${b}")\n\t\t(net ${gnd})\n\t\t(uuid "${LOOSE_IDS[i]}")\n\t)\n`,
  );
  await createDemo(BOARD, { [`${BOARD}.kicad_pcb`]: text.replace(/\t\(embedded_fonts no\)\s*\)\s*$/, (end) => loose.join("") + end) });
  const alice = await open("Alice");
  const bob = await open("Bob");
  const spot = bp(139, 14);

  if (runs("K1")) {
    await zoomTo(alice, spot);
    const from = await seqOf(alice);
    await start(alice);
    await dialogShown(alice);
    await alice.page.screenshot({ path: join(out, "k1.png") });
    const said = await dialog(alice).textContent();
    await inDialog(alice, "Cancel").click();
    await dialogShown(alice, false);
    await until(async () => (await drawing(alice)).tool === "", 5000);
    step("K1 no presets: the settings are asked for; Cancel ends the tool", {
      note: said.includes("Add presets to choose from them while placing."),
      ended: (await drawing(alice)).tool === "",
      nothing: (await edits(alice, from)) === 0,
    }, { said });
  }

  if (runs("K2") || runs("K3")) {
    await zoomTo(alice, spot);
    const from = await seqOf(alice);
    await start(alice);
    await dialogShown(alice);
    const netclass = dialog(alice).locator('[role="switch"]', { hasText: "Use net class sizes" });
    if ((await netclass.getAttribute("aria-checked")) === "true") await netclass.click();
    await field(alice, "Via diameter").fill("0.1");
    await field(alice, "Via hole").fill("0.3");
    await inDialog(alice, "OK").click();
    const mistake = await until(async () => (await dialog(alice).locator(".dlg-error").textContent()).trim(), 5000);
    await field(alice, "Via diameter").fill("0.3");
    await field(alice, "Via hole").fill("0.1");
    await chooseLayer(alice, "End layer", "B.Cu");
    await inDialog(alice, "OK").click();
    await dialogShown(alice, false);
    await moveTo(alice, spot);
    await until(async () => (await drawing(alice)).preview?.stack?.length === 3, 5000);
    const said = await card(alice).textContent();
    await alice.page.screenshot({ path: join(out, "k2.png") });
    await clickAt(alice, spot);
    await until(async () => (await stacks(alice)).length === 1, 5000);
    const on = (await drawing(alice)).tool;
    await alice.page.keyboard.press("Escape");
    await until(async () => (await drawing(alice)).tool === "", 5000);
    const [s] = await stacks(alice);
    const both = await same([alice, bob]);
    step("K2 the settings typed; a click places the stack, with the net under it", {
      mistake: !!mistake,
      card: /3 vias, Top_layer to B\.Cu/.test(said),
      vias: s?.vias.map((v) => v.layers).join(" ") === "F.Cu,In1.Cu In1.Cu,In2.Cu In2.Cu,B.Cu" && s.vias.every((v) => v.micro && v.size === 0.3 * MM && apart(v, s.vias[0]) === 0),
      net: s?.vias.every((v) => v.net === "GND") === true,
      one: (await edits(alice, from)) === 1,
      stays: on === "viaStack",
      ended: (await drawing(alice)).tool === "",
      same: both && (await stacks(bob)).length === 1,
    }, { mistake, said, s });
  }

  if (runs("K3")) {
    const [{ kiid }] = await stacks(alice);
    const before = await hash(alice);
    const from = await seqOf(alice);
    await clickAt(alice, spot);
    await ev(alice, () => window.sharedcopper.collab.tool.settledSelection());
    await alice.page.keyboard.press("e");
    await dialogShown(alice);
    const size = await field(alice, "Via diameter").inputValue();
    const pitchOff = await field(alice, "Pitch").isDisabled();
    await dialog(alice).locator('[role="radio"]', { hasText: "Staggered" }).click();
    await field(alice, "Pitch").fill("0.6");
    await alice.page.screenshot({ path: join(out, "k3-dialog.png") });
    await inDialog(alice, "OK").click();
    await dialogShown(alice, false);
    const both = await same([alice, bob]);
    const [s] = await stacks(alice);
    const n = await edits(alice, from);
    await alice.page.screenshot({ path: join(out, "k3.png") });
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    const back = await same([alice, bob]);
    step("K3 Properties of a stack: staggered, as one group; the undo takes it back", {
      settings: size.startsWith("0.3") && pitchOff,
      apart: s?.kiid === kiid && s.vias.length === 3 && s.tracks === 2 && Math.abs(apart(s.vias[0], s.vias[1]) - 0.6 * MM) < 3,
      one: n === 1,
      same: both,
      undone: back && (await hash(alice)) === before,
    }, { size, pitchOff, s, n });
  }

  if (runs("K4") || runs("K5")) {
    const setup = alice.page.locator("#board-setup");
    const set = (ptr) => setup.locator(`[data-ptr="/via_stack_presets/${ptr}"]`);
    const steps = bp(138, 16);
    await zoomTo(alice, steps, 10);
    await start(alice);
    await dialogShown(alice);
    await inDialog(alice, "Edit Presets…").click();
    await alice.page.waitForFunction(() => window.sharedcopper.collab.boardSetup.shown && Object.keys(window.sharedcopper.collab.boardSetup.base).length > 0, null, { timeout: 30000 });
    const page = await until(() => setup.locator(".segmented [role=radio][aria-checked=true]").first().textContent(), 5000);
    const ended = (await drawing(alice)).tool;
    for (const [i, name] of ["Stairs", "Straight"].entries()) {
      await setup.locator("button", { hasText: /^Add Preset$/ }).click();
      await set(`${i}/name`).locator("input").fill(name);
      await set(`${i}/use_netclass`).click();
      await set(`${i}/via_size`).locator("input").fill("0.3");
      await set(`${i}/via_drill`).locator("input").fill("0.1");
    }
    await set("0/staggered").locator("[role=radio]", { hasText: "Staggered" }).click();
    await set("0/pitch").locator("input").fill("0.5");
    for (const i of [0, 1]) {
      await setup.locator(`button[data-ptr="/via_stack_presets/${i}/end_layer"]`).click();
      await alice.page.locator('.popup-menu:visible [role^="menuitem"]', { hasText: /^B\.Cu/ }).click();
    }
    await alice.page.screenshot({ path: join(out, "k4-setup.png") });
    const from = await seqOf(alice);
    await setup.locator("button", { hasText: /^(Apply|OK)$/ }).first().click();
    await until(async () => (await seqOf(alice)) > from, 20000);
    if (await ev(alice, () => window.sharedcopper.collab.boardSetup.shown)) await alice.page.keyboard.press("Escape");

    const seq = await seqOf(alice);
    const were = (await stacks(alice)).length;
    await start(alice);
    await toolIs(alice, "viaStack");
    const asked = await ev(alice, () => window.sharedcopper.collab.viaStackDialog.shown);
    await clickAt(alice, steps);
    const first = await drawing(alice);
    await moveTo(alice, { x: steps.x + 0.4 * MM, y: steps.y + 0.4 * MM });
    const said = await card(alice).textContent();
    await alice.page.screenshot({ path: join(out, "k4.png") });
    await alice.page.keyboard.press("Backspace");
    await idle(alice);
    const back = await drawing(alice);
    step("K4 Edit Presets… opens Board Setup's page; with a preset the tool doesn't ask, and goes via by via", {
      page: page === "Microvia Stacks" && ended === "",
      asked: !asked,
      preset: first.viaStack?.presets[first.viaStack.preset]?.name === "Stairs" && said.includes("Preset: Stairs"),
      first: first.inProgress === true && first.step === 1 && /Via 2, In1\.Cu to In2\.Cu/.test(said),
      back: back.tool === "viaStack" && back.inProgress === false,
      nothing: (await edits(alice, seq)) === 0,
    }, { page, ended, asked, said, first, back });

    await card(alice).locator("button", { hasText: "Preset:" }).click();
    await alice.page.waitForTimeout(200);
    await alice.page.screenshot({ path: join(out, "k5.png") });
    const entries = alice.page.locator('.popup-menu:visible [role^="menuitem"]');
    const listed = await entries.evaluateAll((l) => l.map((e) => e.dataset.label));
    await entries.filter({ hasText: "Straight" }).click();
    await until(async () => (await drawing(alice)).viaStack?.preset === 1, 5000);
    await clickAt(alice, steps);
    await until(async () => (await stacks(alice)).length === were + 1, 5000);
    await alice.page.keyboard.press("Escape");
    const made = (await stacks(alice)).length;
    step("K5 the card's Preset menu: the other preset is placed", {
      listed: listed.length === 3 && /^Stairs \(Top_layer to .*, staggered\)$/.test(listed[0]) && /^Straight \(Top_layer to .*, stacked\)$/.test(listed[1]) && listed[2] === "Edit Presets…",
      made: made === were + 1,
      same: await same([alice, bob]),
    }, { listed, made, were });
  }

  if (runs("K6")) {
    await zoomTo(bob, LOOSE);
    const from = await seqOf(bob);
    const were = (await stacks(bob)).length;
    await ev(
      bob,
      async (ids) => {
        const { tool } = window.sharedcopper.collab;
        await tool.select(ids);
        await tool.settledSelection();
      },
      LOOSE_IDS,
    );
    await clickAt(bob, LOOSE, { button: "right" });
    const entry = bob.page.locator('[role="menu"] [data-id="stack-create"]');
    await entry.waitFor({ timeout: 10000 });
    await bob.page.screenshot({ path: join(out, "k6.png") });
    await entry.click();
    await until(async () => (await stacks(bob)).length === were + 1, 10000);
    const s = (await stacks(bob)).find((s) => s.vias.length === 2 && apart(s.vias[0], { at: [LOOSE.x, LOOSE.y] }) < 2);
    const picked = await until(async () => (await ev(bob, () => window.sharedcopper.collab.tool.selection)).join() === s?.kiid, 5000);
    step("K6 Create Microvia Stack: two loose microvias are one item, selected", {
      made: !!s,
      selected: picked,
      one: (await edits(bob, from)) === 1,
      same: await same([alice, bob]),
    }, { s });
  }

  const routing = (p) => ev(p, () => window.sharedcopper.collab.route.state);
  /** The board's GND tracks that end at @a w, by layer. */
  const tracksAt = (p, w) =>
    ev(
      p,
      async ({ x, y }) => {
        const text = await window.sharedcopper.collab.boardText();
        const at = `(?:start|end) ${+(x / 1e6).toFixed(6)} ${+(y / 1e6).toFixed(6)}\\)`;
        return [...text.matchAll(/^\t\(segment\b[\s\S]*?^\t\)/gm)].filter((m) => new RegExp(at).test(m[0])).map((m) => /\(layer "([^"]+)"/.exec(m[0])[1]).sort();
      },
      w,
    );
  if (runs("K7") || runs("K8")) {
    const from = await seqOf(alice);
    const were = (await stacks(alice)).map((s) => s.kiid);
    const a = bp(138, 16);
    await zoomTo(alice, a, 14);
    await alice.page.locator("#tool-route").click();
    await ev(alice, () => window.sharedcopper.collab.route.switchLayer(0));
    await clickAt(alice, a);
    await until(async () => (await routing(alice))?.routing, 5000);
    await moveTo(alice, { x: a.x - 3 * MM, y: a.y });
    await alice.page.keyboard.press("Control+Shift+V");
    await until(async () => (await routing(alice))?.placingVia, 5000);
    const armed = await routing(alice);
    await alice.page.screenshot({ path: join(out, "k7.png") });
    await clickAt(alice, { x: a.x - 3 * MM, y: a.y });
    await until(async () => (await routing(alice))?.layer === 2, 5000);
    const after = await routing(alice);
    await moveTo(alice, { x: a.x - 3 * MM, y: a.y - 2 * MM });
    await alice.page.keyboard.press("End");
    await until(async () => (await stacks(alice)).length === were.length + 1, 8000);
    const s = (await stacks(alice)).find((s) => !were.includes(s.kiid));
    const w = s && { x: s.vias[0].at[0], y: s.vias[0].at[1] };
    const ends = w ? await tracksAt(alice, w) : [];
    step("K7 Ctrl+Shift+V while routing: a stack at the track's end, and on at its other layer", {
      armed: armed?.placingVia === true && armed.layer === 0,
      on: after?.routing === true && after.layer === 2,
      stack: s?.vias.map((v) => v.layers).join(" ") === "F.Cu,In1.Cu In1.Cu,In2.Cu In2.Cu,B.Cu" && s.vias.every((v) => v.micro && v.net === "GND" && apart(v, s.vias[0]) === 0),
      tracks: ends.join() === "B.Cu,F.Cu",
      one: (await edits(alice, from)) === 1,
      same: await same([alice, bob]),
    }, { armed, after, s, ends });
  }

  if (runs("K8")) {
    const from = await seqOf(alice);
    const were = (await stacks(alice)).map((s) => s.kiid);
    const a = bp(138, 16);
    const end = { x: a.x + 3 * MM, y: a.y };
    await ev(alice, () => window.sharedcopper.collab.route.switchLayer(0));
    await clickAt(alice, a);
    await until(async () => (await routing(alice))?.routing, 5000);
    await moveTo(alice, end);
    await clickAt(alice, end, { button: "right" });
    await alice.page.locator('[role="menu"] [data-id="via-stack"]').click();
    const choice = alice.page.locator('.popup-menu:visible [role^="menuitem"]', { hasText: "Stairs" });
    await choice.waitFor({ timeout: 5000 });
    await alice.page.screenshot({ path: join(out, "k8-menu.png") });
    await choice.click();
    await toolIs(alice, "viaStack");
    await idle(alice);
    const taken = await drawing(alice);
    await moveTo(alice, { x: end.x + 0.6 * MM, y: end.y });
    await alice.page.screenshot({ path: join(out, "k8.png") });
    await clickAt(alice, { x: end.x + 0.5 * MM, y: end.y });
    await clickAt(alice, { x: end.x + 1 * MM, y: end.y });
    const goesOn = await until(async () => (await routing(alice))?.routing, 8000);
    const again = await routing(alice);
    const s = (await stacks(alice)).find((s) => !were.includes(s.kiid));
    const last = s && { x: s.vias[2].at[0], y: s.vias[2].at[1] };
    await moveTo(alice, { x: end.x + 1 * MM, y: end.y - 2 * MM });
    await alice.page.screenshot({ path: join(out, "k8-on.png") });
    await alice.page.keyboard.press("End");
    await until(async () => !(await routing(alice))?.routing, 5000);
    const ends = last ? await tracksAt(alice, last) : [];
    const first = s ? await tracksAt(alice, { x: s.vias[0].at[0], y: s.vias[0].at[1] }) : [];
    step("K8 a staggered preset from the menu: via by via from the track's end, then on with the track", {
      taken: taken.tool === "viaStack" && taken.inProgress === true && taken.step === 1,
      stack: s?.vias.length === 3 && s.tracks === 2 && s.vias.every((v) => v.net === "GND") && Math.abs(apart(s.vias[0], s.vias[2]) - 1 * MM) < 3,
      goesOn: !!goesOn && again.layer === 2 && !!last && Math.hypot(again.start[0] - last.x, again.start[1] - last.y) < 3,
      tracks: first.includes("F.Cu") && ends.includes("B.Cu"),
      edits: (await edits(alice, from)) === 3,
      same: await same([alice, bob]),
    }, { taken, again, s, ends, first });
    await alice.page.keyboard.press("Escape");
  }

  if (runs("P1")) {
    const phone = await open("Carol", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const w = bp(142, 13);
    await zoomTo(phone, w, 8);
    const were = (await stacks(phone)).map((s) => s.kiid);
    await start(phone, true);
    await toolIs(phone, "viaStack");
    if (await ev(phone, () => window.sharedcopper.collab.viaStackDialog.shown)) await inDialog(phone, "OK").tap();
    else await ev(phone, () => window.sharedcopper.collab.drawing.chooseStackPreset("preset:1"));
    await phone.page.waitForTimeout(400);
    const q = await at(phone, w);
    await phone.page.touchscreen.tap(q.x, q.y);
    const made = await until(async () => (await stacks(phone)).find((s) => !were.includes(s.kiid)), 5000);
    const cardFits = await fits(phone, ".board-draw-hint");
    await phone.page.screenshot({ path: join(out, "p1-card.png") });
    await card(phone).locator("button:visible").last().tap();
    if (made) {
      await ev(phone, (k) => void window.sharedcopper.collab.viaStackDialog.open(k), made.kiid);
      await dialogShown(phone);
      await phone.page.waitForTimeout(400);
      await phone.page.screenshot({ path: join(out, "p1-dialog.png") });
    }
    step("P1 phone width: the card and the dialog fit, and a tap places the stack", {
      placed: !!made,
      card: cardFits,
      dialog: !!made && (await fits(phone, "#via-stack-props")),
    });
  }
  step("no page errors", { none: pageErrors.length === 0 }, { pageErrors });
} catch (e) {
  await crashed(e);
}
await finish();
