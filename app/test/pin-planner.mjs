// SPDX-License-Identifier: AGPL-3.0-or-later
// The pin planner end to end (plans/pin-planner.md): the panel (app/src/schematic/pin-planner-panel.ts), the chip modules
// (chips/), and the core's half (core-harness/src/sch_pins.h) with the document server and headless Chromium pages (Alice,
// Bob) on one project with an STM32G431, an RP2040, an STM32G030, an ESP32-S3, and an iCE40 (pin-planner-project.mjs).
//   P1  the Properties panel offers Plan Pins on a chip; it opens the planner on it; nothing sent
//   P2  a use finds its nets by their names; Apply sets the pins' functions and the field as one edit everyone gets
//   P3  two signals on one pin: the reason is there, and Apply is off; once the flash may move, it does, and Apply moves
//       its nets (every net keeps its label), as one edit
//   P4  undo and redo are one step everywhere, and the panel follows
//   P5  a pin that would stop the chip starting: why, and the lasting setting that frees it
//   P6  pin by pin: a function gives the pin a use
//   P7  a chip whose symbol has no functions (the RP2040): they are in the field
//   P8  Bob moves the chip and edits its plan while Alice plans: hers stays, and it says so; Revert shows his
//   P9  phone width: the planner fits; taps add a use and apply it
//   P10 a pin that joins several pads: KiCad names the pad with the function, and the plan reads back the same
//   P11 a chip with memory inside (the ESP32-S3R8V): its pins are not used, and the fuses it comes with are on and fixed
//   P15 an FPGA: each use has a voltage, and different ones are in different banks
//   P12 the pin map of a named version is what it was then, without anything wrong; the one of now says where the board is
//       not as the schematic; the planner lists what the firmware has to change since that version, and downloads the map
//   P14 a custom use: nets with its name are its signals, a signal is added and named, and one gets another of its pin's
//       functions; Apply writes it and the plan reads back; pin by pin, a pin joins it
//   P13 a router moves the nets that may move, a planned signal only to a pin that can do its job: the plan follows in the
//       same step, and one undo takes all back; a chip whose nets differ on the board stays, and the run says so
//   P16 a chip module of the project's own: its code runs in a box that nothing gets out of, one that is wrong or never
//       ends says so, and nothing is kept until it is added; then everyone plans with it, and the pin map has the chip;
//       one in the repository that is broken says so; removed, the chip is unknown again
// Then the project downloaded for KiCad 10.0 is written to <out>/kicad10/ for scripts/compare/sch-v10-check.sh.
//
//   node pin-planner.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --fplib <dir> --symlib <dir>
//                        --app <dist> --out <dir> [--port <n>] [--router <program> | --router-bin <program>]
// (--router: swap-router.mjs as a program, for Windows, which runs no scripts; --router-bin: SharedCopper Router's)
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { TEST_ORG, signedIn, withTestAccount } from "../../server/test/test-org.ts";
import { chipOf } from "../../chips/modules/index.ts";
import { CHIPS, EX100, PROJECT, pinsProject } from "./pin-planner-project.mjs";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const port = Number(opt("port", "8791"));
const realRouter = opt("router-bin");
const serverPath = opt("server");
const { zipSync, unzipSync } = createRequire(serverPath)("fflate");
const FIELD = "SharedCopper Pins";

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--fplib", opt("fplib"), "--symlib", opt("symlib"), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")]),
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SHAREDCOPPER_ROUTER: realRouter ?? opt("router", fileURLToPath(new URL("swap-router.mjs", import.meta.url))) } },
);
const serverLog = [];
server.stdout.on("data", (d) => serverLog.push(String(d)));
server.stderr.on("data", (d) => serverLog.push(String(d)));
await new Promise((resolve, reject) => {
  const t = setInterval(() => {
    if (serverLog.join("").includes("listening on")) {
      clearInterval(t);
      resolve();
    }
  }, 50);
  server.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.join("")}`)));
  setTimeout(() => reject(new Error(`server did not start: ${serverLog.join("")}`)), 60000);
});
const base = `http://127.0.0.1:${port}`;

const result = { steps: [] };
const browser = await chromium.launch({ headless: true });
const step = (s) => {
  const ok = s.ok === true; // a check that came out undefined or null fails
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${ok ? "" : " " + JSON.stringify(s).slice(0, 3000)}`);
};
const logs = [];
let projectId = "";
let projectUrl = "";

async function open(name, viewport = { width: 1400, height: 900 }, touch = false) {
  const ctx = await browser.newContext(signedIn({ viewport, deviceScaleFactor: touch ? 2 : 1, hasTouch: touch, isMobile: touch }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${name} ${m.type()}: ${m.text()}`));
  await page.goto(`${base}${projectUrl}?name=${name}&renderer=cairo`);
  await page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  await page.evaluate(() => window.sharedcopper.project.setMode("sch"));
  return { ctx, page, name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const schServer = async () => (await fetch(`${base}/api/projects/${projectId}/schematic`)).json();

/** Every page applied the server's latest groups and saves its sheets. */
async function converge(pages) {
  const t = Date.now();
  let last = null;
  while (Date.now() - t < 30000) {
    await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.project.session.settled(20000))));
    const srv = await schServer();
    const sheets = await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.project.save())));
    const agree = sheets.every((f) => JSON.stringify(f) === JSON.stringify(srv.files));
    last = { seq: srv.seq, agree };
    if (agree) return { converged: true, ...last };
    await new Promise((r) => setTimeout(r, 200));
  }
  return { converged: false, ...last };
}

/** A chip's symbol in the server's sheet: its field, the functions set on its pins, and the labels. */
const onServer = async (ref) => {
  const text = Object.values((await schServer()).files).join("\n");
  const symbol = text.split(/\(symbol\s*(?=\(lib_id )/).slice(1).find((s) => s.includes(`(reference "${ref}")`)) ?? "";
  return {
    field: new RegExp(`\\(property\\s+"${FIELD}" "([^"]*)"`).exec(symbol)?.[1] ?? null,
    alts: Object.fromEntries([...symbol.matchAll(/\(pin "([^"]+)"[^()]*(?:\(uuid "[^"]*"\)\s*)?\(alternate "([^"]+)"/g)].map((m) => [m[1], m[2]])),
    labels: [...text.matchAll(/\(label "([^"]+)"\s*\(at ([^)]*)\)/g)].map((m) => `${m[1]} ${m[2]}`).sort(),
  };
};
/** The nets on a chip's pins as a page's core has them. */
const netsOf = (p, ref) =>
  ev(p, async (ref) => {
    const prj = window.sharedcopper.project;
    const planner = prj.pinPlanner;
    await planner.open(ref);
    return Object.fromEntries(planner.view.subject.pins.filter((x) => x.net).map((x) => [x.net.replace(/^\//, ""), x.number]));
  }, ref);

const panel = (p, sel) => p.page.locator(`#sch-pin-planner ${sel}`);
const act = (p, locator) => (p.touch ? locator.tap() : locator.click());
/** Open a menu and choose along its labels (submenus too). */
async function choose(p, from, ...labels) {
  await act(p, from);
  for (const label of labels) {
    const item = p.page.locator(`.popup-menu [role="menuitem"][data-label="${label}"]`).last();
    await item.waitFor({ timeout: 10000 });
    await act(p, item);
  }
}
const pinButton = (p, id) => panel(p, `[data-key="pin-${id}"]`);
const reasons = (p) => panel(p, ".pins-footer [role=status]").innerText();
const applied = async (p, seq) => {
  await act(p, panel(p, '[data-key="apply"]'));
  await p.page.waitForFunction((s) => window.sharedcopper.project.session.serverSeq > s, seq, { timeout: 30000 });
};
const shot = async (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });

try {
  const files = await pinsProject(opt("symlib"));
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([n, d]) => [`${PROJECT}/${n}`, new TextEncoder().encode(d)])));
  const form = new FormData();
  form.append("zip", new Blob([zip]), `${PROJECT}.zip`);
  form.append("by", "Alice");
  form.set("org", TEST_ORG);
  const up = await fetch(`${base}/api/projects`, { method: "POST", body: form });
  const meta = await up.json();
  if (!up.ok) throw new Error(`upload failed: ${JSON.stringify(meta)}`);
  projectId = meta.id;
  projectUrl = meta.url;
  const alice = await open("Alice");
  const bob = await open("Bob");
  const all = [alice, bob];
  const uuidOf = (ref) => ev(alice, (r) => window.sharedcopper.project.findSymbols([r]).then((s) => s[0].uuid), ref);
  const u1 = await uuidOf("U1");
  const start = await onServer("U1");

  // P1 the Properties panel's Plan Pins
  {
    const seq = (await schServer()).seq;
    await ev(alice, (k) => window.sharedcopper.project.showAndSelect([k]), u1);
    await alice.page.locator('#sch-props [data-action="planPins"]').click();
    await panel(alice, ".props-menu-btn").first().waitFor();
    const text = await panel(alice, '[data-key="chip"]').innerText();
    step({ name: "P1 Properties offers Plan Pins on a chip and opens the planner on it, nothing sent", ok: /^U1: STM32G431/.test(text) && (await schServer()).seq === seq, text });
  }

  // P2 a use finds its nets; Apply is one edit
  {
    const { seq } = await schServer();
    await choose(alice, panel(alice, '[data-key="add"]'), "SPI");
    const found = await panel(alice, ".pins-use").innerText();
    // (the new use's name has the focus)
    const focused = await ev(alice, () => document.activeElement?.dataset.key);
    await alice.page.keyboard.press("Control+a");
    await alice.page.keyboard.type("flash");
    // A press on a button right from the entry still does what it says
    await applied(alice, seq);
    const c = await converge(all);
    const s = await onServer("U1");
    await shot(alice, "P2");
    step({
      name: "P2 a use finds its nets by their names; Apply sets functions and field as one edit everyone gets",
      ok: /13 · SPI1_SCK/.test(found) && /FLASH_SCK/.test(found) && focused === "name-0" && c.converged && c.seq === seq + 1 &&
        s.field === "flash: SPI | SCK 13, MOSI 15, MISO 14" && JSON.stringify(s.alts) === JSON.stringify({ 13: "SPI1_SCK", 14: "SPI1_MISO", 15: "SPI1_MOSI" }) &&
        JSON.stringify(s.labels) === JSON.stringify(start.labels),
      found, focused, s, c, seq,
    });
  }

  // (For P12: the board as it is now is Rev A, with the plan)
  {
    const { seq } = await (await fetch(`${base}/api/boards/${meta.board}`)).json();
    const res = await fetch(`${base}/api/boards/${meta.board}/history/names/${seq}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Rev A", by: "Alice" }) });
    if (!res.ok) throw new Error(`naming a version: ${await res.text()}`);
  }

  // P3 a clash, and nets that may move
  {
    const { seq } = await schServer();
    await choose(alice, panel(alice, '[data-key="add"]'), "DAC");
    await choose(alice, pinButton(alice, "dac.OUT"), "Taken by Others", "13 · DAC1_OUT2");
    const why = await reasons(alice);
    const off = await panel(alice, '[data-key="apply"]').isDisabled();
    await shot(alice, "P3-clash");
    for (const s of ["SCK", "MOSI", "MISO"]) {
      await panel(alice, `[data-key="moves-flash.${s}"]`).click();
      await panel(alice, `[data-key="moves-flash.${s}"][aria-pressed="true"]`).waitFor();
    }
    const moves = await reasons(alice);
    await shot(alice, "P3-moves");
    await applied(alice, seq);
    const c = await converge(all);
    const s = await onServer("U1");
    const nets = await netsOf(bob, "U1");
    const at = Object.fromEntries([...(s.field ?? "").matchAll(/(SCK|MOSI|MISO|OUT) (\d+)/g)].map((m) => [m[1], m[2]]));
    step({
      name: "P3 a clash says why and Apply is off; nets that may move do, their labels stay, as one edit",
      ok: /both are on pin 13/.test(why) && off && /FLASH_SCK: pin 13 → /.test(moves) && c.converged && c.seq === seq + 1 && at.OUT === "13" && at.SCK !== "13" &&
        nets.FLASH_SCK === at.SCK && nets.FLASH_MOSI === at.MOSI && nets.FLASH_MISO === at.MISO && nets.LED === "41" && s.alts[13] === "DAC1_OUT2" &&
        /_SCK$/.test(s.alts[at.SCK] ?? "") && JSON.stringify(s.labels) === JSON.stringify(start.labels),
      why, off, moves, at, nets, s, c,
    });
  }

  // P4 undo and redo
  {
    const before = await onServer("U1");
    await ev(alice, () => window.sharedcopper.project.undo());
    const c = await converge(all);
    const undone = await onServer("U1");
    const nets = await netsOf(bob, "U1");
    await alice.page.waitForFunction(() => window.sharedcopper.project.pinPlanner.view?.draft.uses.length === 1, null, { timeout: 10000 });
    await ev(alice, () => window.sharedcopper.project.redo());
    const c2 = await converge(all);
    step({
      name: "P4 undo and redo are one step everywhere, and the panel follows",
      ok: c.converged && c2.converged && undone.field === "flash: SPI | SCK 13, MOSI 15, MISO 14" && nets.FLASH_SCK === "13" && JSON.stringify(await onServer("U1")) === JSON.stringify(before),
      undone, nets,
    });
  }

  // P5 a pin that is read at reset
  {
    const { seq } = await schServer();
    await alice.page.waitForFunction(() => window.sharedcopper.project.pinPlanner.view?.draft.uses.length === 2, null, { timeout: 10000 });
    await panel(alice, '[data-value="pin"]').click();
    await choose(alice, panel(alice, '[data-key="of-46"]'), "CAN", "FDCAN1_RX");
    const why = await reasons(alice);
    const row = await panel(alice, '[data-pin="46"]').innerText();
    await shot(alice, "P5");
    await panel(alice, '[data-key="chip-BOOT0 pin off"]').click();
    const after = await panel(alice, ".pins-footer").innerText();
    await panel(alice, '[data-key="revert"]').click();
    step({
      name: "P5 a pin that would stop the chip starting says why, and the setting that frees it does",
      ok: /Pin 46 \(PB8\) can't be used for/.test(why) && /BOOT0 pin off/.test(why) && /read at reset/.test(row) && !/can't be/.test(after) && (await schServer()).seq === seq,
      why, row, after,
    });
  }

  // P6 pin by pin
  {
    const { seq } = await schServer();
    await choose(alice, panel(alice, '[data-key="of-41"]'), "GPIO", "GPIO");
    const text = await panel(alice, '[data-pin="41"]').innerText();
    await applied(alice, seq);
    const c = await converge(all);
    const s = await onServer("U1");
    step({ name: "P6 pin by pin: a function gives the pin a use", ok: /gpio\.IN/.test(text) && /LED/.test(text) && c.converged && /gpio: GPIO \| IN 41/.test(s.field ?? ""), text, s });
    await panel(alice, '[data-value="use"]').click();
  }

  // P7 a chip whose symbol has no functions
  {
    const { seq } = await schServer();
    await choose(alice, panel(alice, '[data-key="chip"]'), "U2: RP2040");
    await alice.page.waitForFunction(() => window.sharedcopper.project.pinPlanner.view?.ref === "U2", null, { timeout: 10000 });
    await choose(alice, panel(alice, '[data-key="add"]'), "I2C");
    await applied(alice, seq);
    const c = await converge(all);
    const s = await onServer("U2");
    step({ name: "P7 the RP2040's functions are in the field", ok: c.converged && c.seq === seq + 1 && s.field === "i2c: I2C | SDA 4 (I2C1_SDA), SCL 5 (I2C1_SCL)" && !Object.keys(s.alts).length, s });
  }

  // P14 a custom use, on the RP2040; then it is taken back
  {
    const { seq } = await schServer();
    const before = await onServer("U2");
    await choose(alice, panel(alice, '[data-key="add"]'), "Custom");
    await alice.page.keyboard.type("keypad"); // (the new name is selected)
    await alice.page.keyboard.press("Enter");
    const found = await panel(alice, '[data-use="keypad"]').innerText();
    await panel(alice, '[data-key="more-1"]').click();
    await alice.page.keyboard.type("my row");
    await alice.page.keyboard.press("Enter");
    const names = await panel(alice, '[data-use="keypad"] .pins-own input').evaluateAll((l) => l.map((x) => x.value));
    await ev(alice, () => {
      const { pinPlanner } = window.sharedcopper.project;
      pinPlanner.place(1, "my_row", { pins: ["38"], function: "GPIO" });
    });
    await choose(alice, pinButton(alice, "keypad.my_row"), "Function", "ADC_IN0");
    await shot(alice, "P14");
    await panel(alice, '[data-value="pin"]').click();
    await choose(alice, panel(alice, '[data-key="of-27"]'), "Custom: keypad", "GPIO");
    await shot(alice, "P14-pin");
    await panel(alice, '[data-value="use"]').click();
    await applied(alice, seq);
    const c = await converge(all);
    const s = await onServer("U2");
    const shown = await panel(alice, '[data-use="keypad"]').innerText();
    await ev(alice, () => window.sharedcopper.project.undo());
    const c2 = await converge(all);
    step({
      name: "P14 a custom use: signals with names of their own, from the nets, by use, and pin by pin",
      ok: names.join() === "ROW1,ROW2,my_row" && /KEYPAD_ROW2/.test(found) && c.converged && c.seq === seq + 1 && /; keypad: Custom \| ROW1 34, ROW2 35, my_row 38 \(ADC_IN0\), IO1 27$/.test(s.field ?? "") && c2.converged && (await onServer("U2")).field === before.field,
      names, found, s, shown, c,
    });
  }

  // P8 Bob edits while Alice plans
  {
    await ev(alice, () => window.sharedcopper.project.pinPlanner.open("U1"));
    await choose(alice, panel(alice, '[data-key="add"]'), "UART");
    const mine = () => ev(alice, () => window.sharedcopper.project.pinPlanner.view.draft.uses.map((u) => u.name));
    const had = await mine();
    await ev(bob, (k) => window.sharedcopper.project.move([k], 2540000, 0, true), u1);
    await converge(all);
    const kept = await mine();
    const quiet = await panel(alice, ".dlg-confirm").count();
    await ev(bob, ({ k, FIELD }) => window.sharedcopper.project.setField(k, { name: FIELD, text: "" }), { k: u1, FIELD });
    await converge(all);
    await alice.page.waitForFunction(() => window.sharedcopper.project.pinPlanner.view.overtaken, null, { timeout: 10000 });
    const says = await panel(alice, ".dlg-confirm").innerText();
    const still = await mine();
    await panel(alice, '[data-key="revert"]').click();
    const his = await mine();
    await ev(bob, () => window.sharedcopper.project.undo());
    const c = await converge(all);
    step({
      name: "P8 others' edits keep the plan being made and say when theirs changed; Revert shows theirs",
      ok: had.includes("uart") && JSON.stringify(kept) === JSON.stringify(had) && quiet === 0 && /Someone else changed/.test(says) && JSON.stringify(still) === JSON.stringify(had) && his.length === 0 && c.converged,
      had, kept, quiet, says, still, his,
    });
  }

  // P9 phone width
  {
    const phone = { ...(await open("Phone", { width: 390, height: 844 }, true)), touch: true };
    const { seq } = await schServer();
    await phone.page.locator('#sch-draw [data-action="pinPlanner"]').tap();
    await panel(phone, '[data-key="add"]').waitFor();
    await choose(phone, panel(phone, '[data-key="add"]'), "UART");
    const fit = await ev(phone, () => {
      const d = document.documentElement;
      const r = document.getElementById("sch-pin-planner").getBoundingClientRect();
      const wide = [...document.querySelectorAll("#sch-pin-planner *")].filter((e) => e.getBoundingClientRect().right > r.right + 1).map((e) => e.className);
      return { client: d.clientWidth, scroll: d.scrollWidth, left: r.left, right: r.right, wide };
    });
    await shot(phone, "P9");
    await applied(phone, seq);
    const c = await converge([...all, phone]);
    const s = await onServer("U1");
    step({
      name: "P9 phone width: the planner fits; taps add a use and apply it",
      ok: c.converged && /uart: UART \| TX \d+, RX \d+/.test(s.field ?? "") && fit.scroll <= fit.client && fit.left >= 0 && fit.right <= fit.client + 1 && !fit.wide.length,
      fit, s,
    });
    await phone.ctx.close();
  }

  // P10 eight pins, several pads on each
  {
    const { seq } = await schServer();
    // (A change that comes in while it opens doesn't bring back another chip)
    const opened = await ev(alice, async () => {
      const planner = window.sharedcopper.project.pinPlanner;
      await planner.open("U1");
      await Promise.all([planner.open("U3"), planner.refresh()]);
      return planner.view?.ref;
    });
    await choose(alice, panel(alice, '[data-key="add"]'), "UART");
    await applied(alice, seq);
    const c = await converge(all);
    const s = await onServer("U3");
    await ev(bob, () => window.sharedcopper.project.pinPlanner.open("U3"));
    const his = await ev(bob, () => window.sharedcopper.project.pinPlanner.view.draft.uses.flatMap((u) => u.signals.map((x) => `${x.signal} ${x.at} ${x.function}`)));
    const said = await ev(alice, () => document.getElementById("status")?.textContent);
    await shot(bob, "P10");
    await shot(alice, "P10a");
    step({
      name: "P10 a pin of several pads gets the function by KiCad's name for it, and reads back the same",
      ok: opened === "U3" && c.converged && c.seq === seq + 1 && s.field === "uart: UART | TX 5, RX 6" && JSON.stringify(s.alts) === JSON.stringify({ 5: "USART1_TX (PA9)", 6: "USART1_RX (PA10)" }) &&
        JSON.stringify(his) === JSON.stringify(["TX 5 USART1_TX", "RX 6 USART1_RX"]),
      opened, s, his, c, seq, said,
    });
  }

  // P11 memory inside the package
  {
    const { seq } = await schServer();
    await ev(alice, () => window.sharedcopper.project.pinPlanner.open("U4"));
    await choose(alice, panel(alice, '[data-key="add"]'), "Camera");
    const fused = panel(alice, '[data-key="chip-Flash supply fused"]');
    const sw = { on: await fused.getAttribute("aria-checked"), fixed: await fused.isDisabled() };
    await fused.scrollIntoViewIfNeeded();
    await shot(alice, "P11");
    await applied(alice, seq);
    const c = await converge(all);
    const s = await onServer("U4");
    const pins = [...(s.field ?? "").matchAll(/ (\d+) \(CAM_\w+\)/g)].map((m) => Number(m[1]));
    // GPIO26 and GPIO33 to GPIO37 are the PSRAM's, and GPIO47 and GPIO48 work at 1.8 V
    const not = [28, 38, 39, 40, 41, 42, 36, 37];
    step({
      name: "P11 the pins of the memory inside stay free, and the fuses the chip comes with are on and fixed",
      ok: c.converged && c.seq === seq + 1 && pins.length === 12 && !pins.some((p) => not.includes(p)) && sw.on === "true" && sw.fixed,
      s, sw, pins,
    });
  }

  // P15 an FPGA's banks, each a unit of its symbol; the unit with its supply pins is not on the sheet
  {
    const { seq } = await schServer();
    await ev(alice, () => window.sharedcopper.project.pinPlanner.open("U5"));
    for (const kind of ["UART", "SPI"]) await choose(alice, panel(alice, '[data-key="add"]'), kind);
    const text = await panel(alice, ".pins-use").first().innerText();
    for (const [i, voltage] of ["3.3 V", "1V8"].entries()) {
      await panel(alice, `[data-key="setting-${i}"]`).fill(voltage);
      await panel(alice, `[data-key="setting-${i}"]`).press("Enter");
    }
    await shot(alice, "P15");
    await applied(alice, seq);
    const c = await converge(all);
    const s = await onServer("U5");
    const units = await ev(alice, () => [...new Set(window.sharedcopper.project.pinPlanner.view.subject.pins.map((p) => p.unit))].sort());
    const { chip, pkg } = await chipOf(CHIPS.U5.value);
    const banks = Object.fromEntries((s.field ?? "").split("; ").map((line) => [line.split(":")[0], [...new Set([...line.matchAll(/ (\d+)(?= \(|,|$)/g)].map((m) => chip.pads[pkg.pins[m[1]]].bank))]]));
    step({
      name: "P15 uses at different voltages are in different banks of an FPGA",
      ok: c.converged && c.seq === seq + 1 && /Voltage/i.test(text) && units.join() === "1,2,3" && banks.uart?.length > 0 && banks.spi?.length > 0 && !banks.uart.some((b) => banks.spi.includes(b)),
      s, banks, units, text,
    });
  }

  // P12 the pin map, and what changed for the firmware
  const firmware = async () => (await panel(alice, ".pins-firmware").innerText()).replace(/\s+/g, " ");
  {
    const get = async (file, version) => {
      const res = await fetch(`${base}/api/projects/${projectId}/${file}${version ? `?version=${encodeURIComponent(version)}` : ""}`);
      return { status: res.status, body: file.endsWith(".json") || !res.ok ? await res.json() : await res.text() };
    };
    const named = await get("pin-map.json", "Rev A");
    const latest = await get("pin-map.json", "latest");
    const none = await get("pin-map.json", "Rev Z");
    const now = await get("pin-map.json");
    const c = await get("pin-map.h", "Rev A");
    const cNow = await get("pin-map.h");
    const u1Of = (m) => m.body.chips.find((x) => x.ref === "U1");
    const sck = (m) => u1Of(m).pins.find((p) => p.use === "flash" && p.signal === "SCK");
    await ev(alice, () => window.sharedcopper.project.pinPlanner.open("U1"));
    await panel(alice, ".pins-change").first().waitFor({ timeout: 20000 });
    const list = await firmware();
    await panel(alice, '[data-key="pin-map"]').scrollIntoViewIfNeeded();
    await shot(alice, "P12");
    const download = alice.page.waitForEvent("download", { timeout: 20000 });
    await choose(alice, panel(alice, '[data-key="pin-map"]'), "Download Current C Header");
    const file = await download;
    const saved = { name: file.suggestedFilename(), text: await readFile(await file.path(), "utf8") };
    step({
      name: "P12 a named version's pin map is as it was then; the one of now warns where the board differs; the planner lists the firmware's changes",
      ok: named.status === 200 && named.body.revision.name === "Rev A" && latest.body.revision.name === "Rev A" && none.status === 404 &&
        JSON.stringify(sck(named)) === JSON.stringify({ pin: "13", pad: "PA5", net: "/FLASH_SCK", use: "flash", kind: "SPI", signal: "SCK", function: "SPI1_SCK", set: "AF5" }) &&
        u1Of(named).problems.length === 0 && named.body.chips.length === Object.values(CHIPS).filter((c) => !c.unknown).length && /^#define U1_FLASH_SCK_PIN 5$/m.test(c.body) && !/#warning "U1/.test(c.body) &&
        u1Of(now).problems.some((p) => /FLASH_SCK/.test(p) && /on the board/.test(p)) && /#warning "U1: Pin/.test(cNow.body) && sck(now).pin !== "13" &&
        /Pins changed since Rev A\. Update the firmware: .*flash\.SCK PA5 · SPI1_SCK \(AF5\) → P/.test(list) && saved.name === "pin-map.h" && saved.text.includes("#pragma once") && /U1_UART_TX_PIN/.test(saved.text),
      named: u1Of(named), now: u1Of(now), none, list, saved, c: c.body.slice(0, 1500),
    });
  }

  // P13 pins swapped by the router
  {
    const board = () => fetch(`${base}/api/boards/${meta.board}`).then((r) => r.json());
    const run = async () => {
      await ev(alice, () => window.sharedcopper.project.setMode("split"));
      await alice.page.click("#autoroute");
      const which = alice.page.locator(".popup-menu [role=menuitemradio][data-value=sharedcopper]");
      if (await which.count()) await which.click();
      const last = await ev(alice, () => window.sharedcopper.collab.session.autorouteJob?.jid);
      await alice.page.getByRole("menuitem", { name: "Route All Nets" }).click();
      await alice.page.waitForFunction((last) => {
        const j = window.sharedcopper.collab.session.autorouteJob;
        return j && j.jid !== last && (j.status === "error" || (j.status === "done" && j.applied !== undefined));
      }, last, { timeout: 120000 });
      const job = await ev(alice, () => window.sharedcopper.collab.session.autorouteJob);
      return { job, said: await ev(alice, () => document.getElementById("autoroute-summary")?.textContent ?? "") };
    };
    const u1Now = async () => (await (await fetch(`${base}/api/projects/${projectId}/pin-map.json`)).json()).chips.find((x) => x.ref === "U1");

    await ev(alice, (k) => window.sharedcopper.project.setField(k, { name: "Swap", text: "41 42" }), u1);
    await converge(all);
    const first = await run();
    if (first.job.applied) await ev(alice, () => window.sharedcopper.collab.session.undo());
    await converge(all);
    step({
      name: "P13 a chip whose nets on the board are not the schematic's is left as it is, and the run says why",
      ok: first.job.status === "done" && !first.job.result.swapped.length && /Skipped swaps on U1: the board and the schematic have different nets at pin \d+/.test(first.said),
      first,
    });

    const updated = await ev(alice, () => window.sharedcopper.project.updatePcb.apply().then((x) => ({ ok: x.ok, error: x.error, ops: x.ops?.length, report: x.report })));
    await converge(all);
    const agreed = await u1Now();
    const before = await onServer("U1");
    const netsBefore = await netsOf(bob, "U1");
    const was = await firmware();
    const [s0, b0] = [(await schServer()).seq, (await board()).seq];
    const { job, said } = await run();
    const c = await converge(all);
    const after = await onServer("U1");
    const nets = await netsOf(bob, "U1");
    const plan = await ev(bob, () => {
      const v = window.sharedcopper.project.pinPlanner.view;
      return { reasons: v.live.reasons, at: Object.fromEntries(v.draft.uses.flatMap((u) => u.signals.map((s) => [`${u.name}.${s.signal}`, s.at.join("+")]))) };
    });
    const map = await u1Now();
    await alice.page.waitForFunction((was) => (document.querySelector("#sch-pin-planner .pins-firmware")?.innerText ?? "").replace(/\s+/g, " ") !== was, was, { timeout: 20000 }).catch(() => {});
    const list = await firmware();
    await shot(alice, "P13");
    const s1 = c.seq;
    const b1 = (await board()).seq;
    await ev(alice, () => window.sharedcopper.collab.session.undo());
    const c2 = await converge(all);
    const undone = await onServer("U1");
    const moves = new Map((job.result?.swapped ?? []).flatMap((s) => s.moves.flatMap((m) => m.from.map((from, i) => [from, m.to[i]]))));
    const followed = Object.entries(netsBefore).every(([net, pin]) => nets[net] === (moves.get(pin) ?? pin));
    // (the flash's connector is beside pins 13 to 15)
    const far = (n) => ["FLASH_SCK", "FLASH_MISO", "FLASH_MOSI"].reduce((sum, net, i) => sum + Math.abs(Number(n[net]) - 1 - 12 - 2 * i), 0);
    const flash = ["FLASH_SCK", "FLASH_MISO", "FLASH_MOSI"].some((net) => nets[net] !== netsBefore[net]);
    const moved = realRouter
      ? flash && far(nets) < far(netsBefore)
      : flash && nets.LED === "42" && nets.BUTTON === "41" && /gpio\.IN PB3 → PB4/.test(list) && /BUTTON PB4 → PB3/.test(list) && !/gpio\.IN/.test(was);
    step({
      name: "P13 the router moves what may move, only to pins that can do it: the plan follows in the same step and fits, the board agrees, the firmware's list has it, and one undo takes all back",
      ok: agreed.problems.length === 0 && job.status === "done" && c.converged && s1 === s0 + 1 && b1 === b0 + 1 && moved && followed && plan.reasons.length === 0 && map.problems.length === 0 &&
        plan.at["uart.TX"] === "10" && plan.at["uart.RX"] === "11" && plan.at["dac.OUT"] === "13" && /Pins swapped: U1 /.test(said) && /U1's pins moved, so its firmware has to change/.test(said) &&
        c2.converged && JSON.stringify(undone) === JSON.stringify(before),
      updated, agreed: agreed.problems, job: { ...job, result: undefined }, swapped: [...moves], moved, followed, plan, problems: map.problems, said, before, after, undone: JSON.stringify(undone) === JSON.stringify(before), was, list, netsBefore, nets, seqs: [s0, s1, b0, b1], c, c2,
    });
  }

  // P16 a chip module of the project's own
  {
    await ev(alice, () => window.sharedcopper.project.setMode("sch"));
    const got = [];
    alice.ctx.on("response", (r) => r.url().includes("from=box") && got.push(r.url())); // (Chromium tells of requests that it refused)
    const get = async (file) => {
      const res = await fetch(`${base}/api/projects/${projectId}/${file}`);
      return { status: res.status, body: file.endsWith(".h") && res.ok ? await res.text() : await res.json() };
    };
    const inRepo = async () => (await get("chips")).body.files.map((f) => f.path);
    const mapped = (m) => m.body.chips?.find((c) => c.ref === "U6");
    const change = async (path, text) => {
      const form = new FormData();
      if (text !== null) form.append("files", new Blob([text]), path.split("/").at(-1));
      form.append("paths", JSON.stringify(text === null ? [] : [path]));
      form.append("exact", "1");
      form.append("remove", JSON.stringify(text === null ? [path] : []));
      const res = await fetch(`${base}/api/projects/${projectId}/files`, { method: "POST", body: form });
      if (!res.ok) throw new Error(`${path}: ${await res.text()}`);
    };
    const modules = (p) => panel(p, ".pins-modules");
    const give = async (name, text) => {
      await modules(alice).locator("input[type=file]").setInputFiles({ name, mimeType: "text/javascript", buffer: Buffer.from(text) });
      const answer = modules(alice).locator(".dlg-confirm, .dlg-error");
      await answer.waitFor({ timeout: 30000 });
      return (await answer.innerText()).replace(/\s+/g, " ");
    };
    const known = (p) => ev(p, async () => {
      const prj = window.sharedcopper.project;
      await prj.pinPlanner.open();
      const [u6] = await prj.findSymbols(["U6"]);
      return prj.pinPlanner.chipWith(u6.uuid);
    });

    const before = await known(alice);
    const code = EX100(base);
    const wrong = await give("wrong.js", code.replace('pins: { 1: "P0"', 'pins: { 1: "P9"').replace('"GPIO" }, SPI', '"GPIO" }, constructor'));
    const thrown = await give("thrown.js", "export default () => { throw new Error('no such chip') }");
    const endless = await give("endless.js", "while (true);");
    const ours = await give("ours.js", code.replace('"EX100*"', '"STM32G431CB*"'));
    await modules(alice).locator('[data-key="module-cancel"]').click();
    const asks = await give("ex100.js", code);
    await modules(alice).scrollIntoViewIfNeeded();
    await shot(alice, "P16-ask");
    const none = await inRepo();
    await modules(alice).locator('[data-key="module-confirm"]').click();
    await modules(alice).getByText("Used for U6").waitFor({ timeout: 20000 });
    const kept = (await get("chips")).body.files;
    const tried = JSON.parse(JSON.parse(kept[0].text).chip.sources[0].revision);

    const { seq } = await schServer();
    await ev(alice, () => window.sharedcopper.project.pinPlanner.open("U6"));
    await choose(alice, panel(alice, '[data-key="add"]'), "SPI");
    await alice.page.keyboard.type("sense");
    await applied(alice, seq);
    const c = await converge(all);
    const s = await onServer("U6");
    await modules(alice).scrollIntoViewIfNeeded();
    await shot(alice, "P16");
    const [map, header] = [await get("pin-map.json"), await get("pin-map.h")];
    step({
      name: "P16 a module of the project's own: its code gets nowhere, a wrong one says why, and once added everyone plans with it",
      ok: before === null && /Can't add wrong\.js: .*is a word that JavaScript keeps for itself/.test(wrong) && /no such chip/.test(thrown) && /didn't finish within 10 seconds/.test(endless) &&
        /EX100 \(Example\)/.test(ours) && /replaces SharedCopper's own module for U1\./.test(ours) && /it is for U6\./.test(asks) && /checked only the module's format/.test(asks) && !/replaces/.test(asks) && none.length === 0 &&
        kept.length === 1 && kept[0].path === "chips/ex100.json" && JSON.stringify(tried) === JSON.stringify({ fetch: "in", import: "in", storage: "in", page: "in" }) && !got.length &&
        c.converged && s.field === "sense: SPI | SCK 1 (SPI0_SCK), MOSI 2 (SPI0_MOSI)" && (await known(bob)) === "U6" &&
        mapped(map)?.module === "chips/ex100.json" && mapped(map).pins[0].function === "SPI0_SCK" && /U6: EX100-Q8, by this project's chip module chips\/ex100\.json/.test(header.body),
      before, wrong, thrown, endless, ours, asks, none, tried, got, c, s, map: mapped(map), header: header.status,
    });

    // The same chip, pushed as a file with another name, is replaced; a file that is no module isn't
    await change("chips/pushed.json", kept[0].text);
    const again = await give("ex100.js", code);
    await modules(alice).locator('[data-key="module-confirm"]').click();
    await modules(alice).locator('.pins-module[data-module="chips/pushed.json"]').waitFor({ state: "detached", timeout: 20000 });
    const one = await inRepo();
    await change("chips/other.json", '{"unrelated": true}');
    await give("other.js", code.replace(/"EX100"/, '"Other"'));
    await modules(alice).locator('[data-key="module-confirm"]').click();
    await alice.page.getByText("Couldn't add Other").first().waitFor({ timeout: 20000 });
    const other = (await get("chips")).body.files.find((f) => f.path === "chips/other.json").text;
    await modules(alice).locator('[data-key="module-cancel"]').click();
    await change("chips/other.json", null);
    step({
      name: "P16 adding a chip again replaces its module, whatever its file is called, and no other file",
      ok: /It replaces chips\/pushed\.json/.test(again) && /It replaces chips\/ex100\.json/.test(again) && one.join() === "chips/ex100.json" && other === '{"unrelated": true}',
      again, one, other,
    });

    // One that came broken with a push, and the good one removed
    await change("chips/broken.json", kept[0].text.replace('"EX100"', '"EX200"').replace('"SPI#_SCK"', '"##"'));
    await change("chips/notes.json", '{"unrelated": true}');
    await ev(bob, () => window.sharedcopper.project.pinPlanner.open("U1"));
    const said = await modules(bob).innerText();
    const refused = await get("pin-map.json");
    await change("chips/broken.json", null);
    await ev(bob, () => window.sharedcopper.project.pinPlanner.open("U6"));
    await modules(bob).locator('[data-key="module-remove-chips/ex100.json"]').click();
    const removing = (await modules(bob).locator(".dlg-confirm").innerText()).replace(/\s+/g, " ");
    await modules(bob).locator('[data-key="module-confirm"]').click();
    await modules(bob).locator(".pins-module").waitFor({ state: "detached", timeout: 20000 });
    const [after, left, gone] = [await get("pin-map.json"), await inRepo(), await known(alice)];
    step({
      name: "P16 a broken module in the repository says what is wrong, here and for the pin map; without a module the chip is unknown again, and its plan stays",
      ok: /broken\.json\s+Can't be used: .*is not a pattern/.test(said) && !/notes/.test(said) && refused.status === 409 && /chips\/broken\.json can't be used/.test(refused.body.error) &&
        /Remove EX100 from this project for everyone\? U6 will keep/.test(removing) && after.status === 200 && !mapped(after) && left.join() === "chips/notes.json" && gone === null && !!(await onServer("U6")).field,
      said, refused, removing, after: after.status, left, gone,
    });
  }

  // The project for KiCad 10.0, for the round trip
  {
    const res = await fetch(`${base}/api/projects/${projectId}/download?format=kicad10&force=1`);
    const z = res.ok ? unzipSync(new Uint8Array(await res.arrayBuffer())) : {};
    const dir = join(out, "kicad10");
    for (const [n, d] of Object.entries(z)) {
      const p = join(dir, n.replace(new RegExp(`^${PROJECT}/`), ""));
      await mkdir(join(p, ".."), { recursive: true });
      await writeFile(p, d);
    }
    const text = Object.entries(z).filter(([n]) => n.endsWith(".kicad_sch")).map(([, d]) => new TextDecoder().decode(d)).join("\n");
    step({ name: "the project downloaded for KiCad 10.0 has the plans", ok: res.ok && text.split(`"${FIELD}"`).length === Object.values(CHIPS).reduce((n, c) => n + (c.units ?? 1), 1), files: Object.keys(z) });
  }
  step({ name: "no page errors", ok: !logs.some((l) => /pageerror/.test(l)), logs });
} catch (e) {
  step({ name: "exception", ok: false, error: String(e?.stack || e), logs: logs.slice(-10) });
}

result.logs = logs.slice(0, 200);
result.serverLog = serverLog.join("").split("\n").slice(-80);
await writeFile(join(out, "results.json"), JSON.stringify(result, null, 2));
await browser.close();
server.kill("SIGTERM");
const failed = result.steps.filter((s) => !s.ok);
console.error(`${result.steps.length - failed.length}/${result.steps.length} steps passed`);
process.exit(failed.length ? 1 : 0);
