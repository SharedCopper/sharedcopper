// SPDX-License-Identifier: AGPL-3.0-or-later
// M10 g end to end: eeschema's symbol edits (core-harness/src/sch_symbol_edits.h, sch_selection.h) with the
// document server (data dir) and headless Chromium pages (Alice, Bob) on one project (KiCad's
// complex_hierarchy demo).
//   G1  Design Variants: Alice adds a variant from the edit actions' panel (one op on the project's variant
//       list); Bob's panel lists it; Alice shows it, Bob still shows the default (not an op)
//   G2  the Properties panel's selection actions: Alice selects two capacitors; Do not Populate set for her
//       variant only (one op group); Bob's copy has it in that variant, not in the default; the switch is
//       checked for Alice
//   G3  Swap (the selection action, then Alt+S): the two symbols trade places and back (one group each)
//   G4  Change Symbol from the selection: Bob's change to an official library symbol (fetched first), KiCad's
//       report line; Alice converged
//   G4v Set Variant Symbol: in Alice's variant C103 has another symbol; one with other pins is refused in the chooser;
//       Bob's copy has it, his default is as before; Clear Variant Symbol
//   G5  Update Symbols from Library (all, the project's library): one group, KiCad's report; undo is one step
//   G6  a pin's alternate function from the Properties panel (a symbol changed to one whose pins have them)
//   G7  Annotate's Reused Sheets choice is the project's: the op joins the annotation's group; Bob's panel
//       opens with it; the project file has it
//   G9  groups: Ctrl+G groups the two capacitors for Bob too; entered from the panel, a member is selected on its own;
//       Leave Group, Ungroup from the panel, and undo; the panel names the group
//   G8  phone width (390 px): the Design Variants and Update Symbols panels fit; a tap shows a variant
// Then the project downloaded for KiCad 10.0 is written to <out>/kicad10/ for
// scripts/compare/sch-v10-check.sh; its .kicad_pro lists the variant.
//
//   node sch-symbols.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --fplib <dir> --symlib <dir>
//                        --app <dist> --demos <kicad demos dir> --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { TEST_ORG, signedIn, withTestAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const demos = opt("demos");
const renderer = opt("renderer", "cairo");
const port = Number(opt("port", "8779"));
const serverPath = opt("server");
const { zipSync, unzipSync } = createRequire(serverPath)("fflate");
const PROJECT = "complex_hierarchy";

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const dataDir = join(out, "data");

async function walk(dir) {
  const files = {};
  async function go(d) {
    for (const name of await readdir(d)) {
      const p = join(d, name);
      if ((await stat(p)).isDirectory()) await go(p);
      else files[relative(dir, p).split("\\").join("/")] = await readFile(p);
    }
  }
  await go(dir);
  return files;
}

const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--fplib", opt("fplib"), ...(opt("symlib") ? ["--symlib", opt("symlib")] : []), "--app", opt("app"), "--port", String(port), "--data", dataDir]),
  { stdio: ["ignore", "pipe", "pipe"] },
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

const result = { renderer, steps: [] };
const browser = await chromium.launch({ headless: true, args: renderer === "webgpu" ? WEBGPU_FLAGS : [] });
result.browser = `chromium ${browser.version()}`;
const step = (s) => {
  const ok = s.ok === true; // a check that came out undefined or null fails
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${ok ? "" : " " + JSON.stringify(s).slice(0, 2000)}`);
};
const checked = (checks) => ({ ok: Object.values(checks).every((v) => v === true), failedChecks: Object.keys(checks).filter((k) => checks[k] !== true) });
const logs = [];
let projectId = "";
/** The project's page (the upload's url: /<org>/<repo>). */
let projectUrl = "";

async function open(name, viewport = { width: 1400, height: 900 }, touch = false) {
  const ctx = await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${name} ${m.type()}: ${m.text()}`));
  await page.goto(`${base}${projectUrl}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session && window.sharedcopper.project.variants, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  return { ctx, page, name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const schServer = async () => (await (await fetch(`${base}/api/projects/${projectId}/schematic`)).json());

/** Every page applied the server's latest schematic groups and saves what the server saves. */
async function converge(pages) {
  const t = Date.now();
  let last = null;
  while (Date.now() - t < 30000) {
    await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.project.session.settled(20000))));
    const srv = await schServer();
    const seqs = await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.project.session.serverSeq)));
    if (seqs.every((s) => s === srv.seq)) {
      const sheets = await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.project.save())));
      const agree = sheets.every((f) => JSON.stringify(f) === JSON.stringify(srv.files));
      last = { seq: srv.seq, agree };
      if (agree) return { converged: true, ...last };
    } else last = { seq: srv.seq, seqs };
    await new Promise((r) => setTimeout(r, 200));
  }
  return { converged: false, ...last };
}

/** A symbol (by reference, on the first sheet that has it): its KIID and its state's s-expression. */
const symbol = (p, ref) =>
  ev(p, async (r) => {
    const api = window.sharedcopper.project;
    const item = (await api.items()).find((i) => i.class === "SCH_SYMBOL" && i.ref === r);
    if (!item) return null;
    const { state } = await api.stateOf(item.kiid);
    const text = state ? new TextDecoder().decode(Uint8Array.from(atob(state), (c) => c.charCodeAt(0))) : "";
    return { kiid: item.kiid, x: item.x, y: item.y, text };
  }, ref);
const libIdOf = (text) => /\(lib_id "([^"]+)"\)/.exec(text ?? "")?.[1] ?? null;
/** The symbol's own (default variant's) DNP: its first (dnp …); a variant's comes in its instances,
 *  written only where it differs (KiCad's writer). */
const dnp = (text) => /\(dnp (yes|no)\)/.exec(text ?? "")?.[1] === "yes";
const variantDnp = (text, name) => new RegExp(`\\(variant \\(name "${name}"\\)[^]*?\\(dnp yes\\)`).test(text ?? "");
const inspector = (p) => ev(p, () => {
  const i = window.sharedcopper.project.inspector;
  return { actions: i.actions, shown: i.shown ? { kiid: i.shown.kiid, pin: i.shown.pin ?? null } : null };
});
const variantsOf = (p) => ev(p, () => window.sharedcopper.project.variants.state);
const fit = (p, id) => ev(p, (panel) => {
  const d = document.documentElement;
  const r = document.getElementById(panel).getBoundingClientRect();
  return { client: d.clientWidth, scroll: d.scrollWidth, left: r.left, right: r.right };
}, id);
const fits = (f) => f.scroll <= f.client && f.left >= 0 && f.right <= f.client + 1;

try {
  // Upload complex_hierarchy (board + schematic) as a zip
  const files = await walk(join(demos, PROJECT));
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([p, d]) => [`${PROJECT}/${p}`, d])));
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
  for (const p of [alice, bob]) await ev(p, () => window.sharedcopper.project.setMode("sch"));

  // G1 Design Variants: add from the panel (one op); Bob lists it; Alice shows it, Bob the default
  {
    const seq0 = (await schServer()).seq;
    await alice.page.locator('#sch-draw [data-action="variants"]').click();
    await alice.page.locator("#sch-variants button", { hasText: "Add Variant…" }).click();
    await alice.page.locator("#sch-variants .variant-form input").first().fill("Assembly-A");
    await alice.page.locator("#sch-variants .variant-form input").nth(1).fill("First build");
    await alice.page.locator("#sch-variants .variant-form .primary-btn", { hasText: "Add Variant" }).click();
    await alice.page.waitForFunction(() => window.sharedcopper.project.variants.state.variants.some((v) => v.name === "Assembly-A"), null, { timeout: 30000 });
    const c = await converge([alice, bob]);
    await ev(bob, () => window.sharedcopper.project.variants.refresh());
    const seq1 = (await schServer()).seq;
    await alice.page.locator("#sch-variants [role=radio]", { hasText: "Assembly-A" }).click();
    await alice.page.waitForFunction(() => window.sharedcopper.project.variants.state.current === "Assembly-A", null, { timeout: 30000 });
    const va = await variantsOf(alice);
    const vb = await variantsOf(bob);
    step({
      name: "G1 Design Variants: a variant added from the panel is one op; Bob lists it; Alice shows it, Bob still the default (not an op)",
      ...checked({
        converged: c.converged,
        oneOp: seq1 === seq0 + 1,
        bobLists: vb.variants.some((v) => v.name === "Assembly-A" && v.description === "First build"),
        aliceShows: va.current === "Assembly-A",
        bobDefault: vb.current === "",
        showingNoOp: (await schServer()).seq === seq1,
      }),
      va,
      vb,
    });
  }

  // G2 the selection's actions: DNP for Alice's variant only
  const [c101, c102] = [await symbol(alice, "C101"), await symbol(alice, "C102")];
  {
    const seq0 = (await schServer()).seq;
    await ev(alice, (k) => window.sharedcopper.project.showAndSelect(k), [c101.kiid, c102.kiid]);
    await alice.page.waitForFunction(() => window.sharedcopper.project.inspector.actions?.attributes?.dnp === false, null, { timeout: 30000 });
    const before = await inspector(alice);
    await alice.page.locator('#sch-props [data-attribute="dnp"]').click();
    await alice.page.waitForFunction(() => window.sharedcopper.project.inspector.actions?.attributes?.dnp === true, null, { timeout: 30000 });
    const c = await converge([alice, bob]);
    const b1 = await symbol(bob, "C101");
    const b2 = await symbol(bob, "C102");
    step({
      name: "G2 the Properties panel's selection actions: Do not Populate on two symbols for Alice's variant only (one group); the switch checked",
      ...checked({
        converged: c.converged,
        oneGroup: (await schServer()).seq === seq0 + 1,
        actionsOffered: before.actions?.swap === true && before.actions?.symbols === 2 && "excludeFromBOM" in (before.actions?.attributes ?? {}),
        inVariant: variantDnp(b1.text, "Assembly-A") && variantDnp(b2.text, "Assembly-A"),
        notDefault: !dnp(b1.text) && !dnp(b2.text),
      }),
      before: before.actions,
    });
  }

  // G3 Swap: the selection action, then Alt+S swaps them back
  {
    const seq0 = (await schServer()).seq;
    await ev(alice, (k) => window.sharedcopper.project.showAndSelect(k), [c101.kiid, c102.kiid]);
    await alice.page.waitForFunction(() => window.sharedcopper.project.inspector.actions?.swap === true, null, { timeout: 30000 });
    await alice.page.locator('#sch-props [data-action="swap"]').click();
    await alice.page.waitForFunction((s) => window.sharedcopper.project.session.serverSeq > s, seq0, { timeout: 30000 });
    const c1 = await converge([alice, bob]);
    const swapped = [await symbol(bob, "C101"), await symbol(bob, "C102")];
    await alice.page.locator("#sch-canvas").hover();
    await alice.page.keyboard.press("Alt+KeyS");
    await alice.page.waitForFunction((s) => window.sharedcopper.project.session.serverSeq > s + 1, seq0, { timeout: 30000 });
    const c2 = await converge([alice, bob]);
    const back = [await symbol(bob, "C101"), await symbol(bob, "C102")];
    step({
      name: "G3 Swap from the selection's actions, then Alt+S: the two symbols trade places and back (one group each)",
      ...checked({
        converged: c1.converged && c2.converged,
        twoGroups: (await schServer()).seq === seq0 + 2,
        swapped: swapped[0].x === c102.x && swapped[0].y === c102.y && swapped[1].x === c101.x && swapped[1].y === c101.y,
        back: back[0].x === c101.x && back[0].y === c101.y && back[1].x === c102.x && back[1].y === c102.y,
      }),
      positions: { before: [c101.x, c101.y, c102.x, c102.y], swapped: swapped.map((s) => [s.x, s.y]), back: back.map((s) => [s.x, s.y]) },
    });
  }

  // G4 Change Symbol from the selection: an official library symbol (the library fetched first)
  {
    const c103 = await symbol(bob, "C103");
    const seq0 = (await schServer()).seq;
    await ev(bob, (k) => window.sharedcopper.project.showAndSelect(k), [c103.kiid]);
    await bob.page.waitForFunction(() => window.sharedcopper.project.inspector.actions?.symbols === 1, null, { timeout: 30000 });
    await bob.page.locator('#sch-props [data-action="changeSymbols"]').click();
    await bob.page.waitForFunction(() => window.sharedcopper.project.changeSymbols.shown, null, { timeout: 30000 });
    const title = await bob.page.locator("#sch-change-symbols-title").textContent();
    await bob.page.locator("#sch-change-symbols input[placeholder='library:symbol']").last().fill("Device:C");
    await bob.page.locator("#sch-change-symbols .primary-btn", { hasText: "Change" }).click();
    await bob.page.waitForFunction(() => window.sharedcopper.project.changeSymbols.lastReport.length > 0, null, { timeout: 60000 });
    const report = await ev(bob, () => window.sharedcopper.project.changeSymbols.lastReport);
    const c = await converge([alice, bob]);
    const a = await symbol(alice, "C103");
    step({
      name: "G4 Change Symbol from the selection's actions: C103 to Device:C (an official library, fetched), KiCad's report; one group",
      ...checked({
        converged: c.converged,
        oneGroup: (await schServer()).seq === seq0 + 1,
        title: title === "Change Symbols",
        changed: libIdOf(a.text) === "Device:C",
        report: report.some((l) => l.severity === "action" && /Change symbol C103 from '.*' to 'Device:C': OK/.test(l.text)),
      }),
      report,
    });
  }

  // G4v Another symbol in Alice's variant, for the symbol that G4 changed
  {
    const { kiid } = await symbol(alice, "C103");
    const chooser = "#sch-symbol-chooser";
    const offered = (p) => ev(p, () => window.sharedcopper.project.inspector.actions?.variantSymbol ?? null);
    const pick = async (query) => {
      await alice.page.fill(`${chooser} input[type=search]`, query);
      await alice.page.locator(`${chooser} .sym-open[aria-label*="${query}"]`).first().waitFor({ state: "visible", timeout: 60000 });
      await alice.page.locator(`${chooser} .primary-btn`).click();
    };
    const seq0 = (await schServer()).seq;
    for (const p of [alice, bob]) await ev(p, (k) => window.sharedcopper.project.showAndSelect(k), [kiid]);
    await alice.page.waitForFunction(() => window.sharedcopper.project.inspector.actions?.variantSymbol?.libId === "", null, { timeout: 30000 });
    const before = { alice: await offered(alice), bob: await offered(bob) };
    await alice.page.locator('#sch-props [data-action="setVariantSymbol"]').click();
    await alice.page.waitForSelector(`${chooser}[open]`, { timeout: 60000 });
    const words = [await alice.page.locator(`${chooser} h3`).textContent(), await alice.page.locator(`${chooser} .primary-btn`).textContent()];
    await pick("Device:Q_NPN");
    await alice.page.waitForFunction((c) => document.querySelector(`${c} .dlg-error`).textContent, chooser, { timeout: 60000 }).catch(() => {});
    const refused = await alice.page.locator(`${chooser} .dlg-error`).textContent();
    await alice.page.locator(chooser).screenshot({ path: join(out, "variant-symbol-refused.png") });
    await pick("Device:C_Polarized");
    await alice.page.waitForSelector(`${chooser}:not([open])`, { state: "attached", timeout: 60000 });
    await alice.page.waitForFunction(() => window.sharedcopper.project.inspector.actions?.variantSymbol?.libId === "Device:C_Polarized", null, { timeout: 30000 });
    const c1 = await converge([alice, bob]);
    const seq1 = (await schServer()).seq;
    const has = await symbol(bob, "C103");
    await alice.page.screenshot({ path: join(out, "variant-symbol.png") });
    await alice.page.locator('#sch-props [data-action="clearVariantSymbol"]').click();
    await alice.page.waitForFunction(() => window.sharedcopper.project.inspector.actions?.variantSymbol?.libId === "", null, { timeout: 30000 });
    const c2 = await converge([alice, bob]);
    step({
      name: "G4v Set Variant Symbol: another symbol in Alice's variant only, with the same pins; Clear Variant Symbol; one group each",
      ...checked({
        converged: c1.converged && c2.converged,
        offeredInVariant: before.alice?.variant === "Assembly-A" && before.bob === null,
        words: words[0] === "Symbol in “Assembly-A”" && words[1] === "Use Symbol",
        refused: /^Q_NPN needs the same pins as this symbol\. ./.test(refused),
        oneGroup: seq1 === seq0 + 1,
        inVariant: /\(symbol_override "Device:C_Polarized"\)/.test(has.text) && libIdOf(has.text) === "Device:C",
        cleared: !(await symbol(bob, "C103")).text.includes("C_Polarized"),
      }),
      before,
      words,
      refused,
    });
  }

  // G5 Update Symbols from Library (all; the project's own library): one group; undo is one step
  {
    const seq0 = (await schServer()).seq;
    await alice.page.locator('#sch-draw [data-action="changeSymbols"]').click();
    await alice.page.waitForFunction(() => window.sharedcopper.project.changeSymbols.shown, null, { timeout: 30000 });
    await alice.page.locator("#sch-change-symbols [role=radio]", { hasText: "Update all symbols in schematic" }).click();
    await alice.page.waitForTimeout(500);
    await alice.page.locator("#sch-change-symbols .primary-btn", { hasText: "Update" }).click();
    await alice.page.waitForFunction(() => window.sharedcopper.project.changeSymbols.lastReport.length > 0, null, { timeout: 60000 });
    const report = await ev(alice, () => window.sharedcopper.project.changeSymbols.lastReport);
    const c1 = await converge([alice, bob]);
    const seq1 = (await schServer()).seq;
    await ev(alice, () => window.sharedcopper.project.undo());
    const c2 = await converge([alice, bob]);
    step({
      name: "G5 Update Symbols from Library on every symbol: one group, KiCad's report (the project's library); undo is one step",
      ...checked({
        converged: c1.converged && c2.converged,
        oneGroup: seq1 === seq0 + 1,
        undoOne: (await schServer()).seq === seq1 + 1,
        report: report.filter((l) => l.severity === "action" && /^Update symbols? .* from 'complex_hierarchy:/.test(l.text)).length > 10,
      }),
      lines: report.length,
      first: report.slice(0, 3),
      libraries: await ev(alice, () => window.sharedcopper.project.changeSymbols.info?.libraries ?? null),
    });
  }

  // G6 a pin's alternate function from the Properties panel
  {
    const c104 = await symbol(alice, "C104");
    await ev(alice, (k) => window.sharedcopper.project.showAndSelect(k), [c104.kiid]);
    await alice.page.waitForFunction(() => window.sharedcopper.project.inspector.actions?.symbols === 1, null, { timeout: 30000 });
    await alice.page.locator('#sch-props [data-action="changeSymbols"]').click();
    await alice.page.locator("#sch-change-symbols input[placeholder='library:symbol']").last().fill("Connector:Conn_ARM_SWD_TagConnect_TC2030");
    await alice.page.locator("#sch-change-symbols .primary-btn", { hasText: "Change" }).click();
    await alice.page.waitForFunction(() => window.sharedcopper.project.changeSymbols.lastReport.length > 0, null, { timeout: 60000 });
    await converge([alice, bob]);
    const changed = await symbol(alice, "C104");
    // The symbol's pins (their UUIDs are in its state); the first whose function can change
    const pins = [...changed.text.matchAll(/\(pin "([^"]+)"\s*\(uuid "([^"]+)"\)/g)].map((m) => ({ number: m[1], kiid: m[2] }));
    let pin = null;
    for (const p of pins) {
      await ev(alice, (k) => window.sharedcopper.project.tools.select([k]), p.kiid);
      await alice.page.waitForTimeout(150);
      const s = await inspector(alice);
      if (s.shown?.pin?.functions?.length > 1) {
        pin = s.shown.pin;
        break;
      }
    }
    const seq0 = (await schServer()).seq;
    let after = null;
    if (pin) {
      const fn = pin.functions[1];
      // Chips for up to five functions, else a menu button (as the panel's other choices)
      const chips = alice.page.locator('#sch-props [aria-label="Pin function"] [role=radio]', { hasText: fn });
      if (await chips.count()) await chips.first().click();
      else {
        await alice.page.locator('#sch-props .props-menu-btn[aria-label^="Pin function"]').click();
        await alice.page.locator("[role=menuitem]", { hasText: fn }).first().click();
      }
      await alice.page.waitForFunction((s) => window.sharedcopper.project.session.serverSeq > s, seq0, { timeout: 30000 });
      after = { fn, text: (await symbol(bob, "C104")).text };
    }
    const c = await converge([alice, bob]);
    step({
      name: "G6 a pin's alternate function set from the Properties panel (C104 changed to a Tag-Connect SWD connector): one group, Bob has it",
      ...checked({
        converged: c.converged,
        changed: libIdOf(changed.text) === "Connector:Conn_ARM_SWD_TagConnect_TC2030",
        pinWithFunctions: !!pin,
        oneGroup: (await schServer()).seq === seq0 + 1,
        bobHasIt: !!after && new RegExp(`\\(pin "${pin?.number}"\\s*\\(uuid "[^"]+"\\)\\s*\\(alternate "${after.fn.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\)`).test(after.text),
      }),
      libId: libIdOf(changed.text),
      pin,
      pins: pins.length,
    });
  }

  // G7 Annotate's Reused Sheets choice: the project's setting, its op in the annotation's group
  {
    const seq0 = (await schServer()).seq;
    await alice.page.locator('#sch-draw [data-action="annotate"]').click();
    await alice.page.locator("#sch-annotate [role=radio]", { hasText: "Number each file once" }).click();
    await alice.page.locator("#sch-annotate .primary-btn", { hasText: "Annotate" }).click();
    await alice.page.waitForFunction((s) => window.sharedcopper.project.session.serverSeq > s, seq0, { timeout: 30000 });
    const c = await converge([alice, bob]);
    const ops = await ev(alice, () => window.sharedcopper.project.session.lastOps?.map((o) => o.kiid) ?? []);
    await bob.page.locator('#sch-draw [data-action="annotate"]').click();
    await bob.page.waitForTimeout(500);
    const bobChoice = await bob.page.locator("#sch-annotate [role=radio][aria-checked=true]", { hasText: "Number each file once" }).count();
    const pro = await (await fetch(`${base}/api/projects/${projectId}/files/${PROJECT}.kicad_pro`)).text().catch(() => "");
    step({
      name: "G7 Annotate's Reused Sheets choice is a project setting: its op joins the annotation's group; Bob's panel opens with it",
      ...checked({
        converged: c.converged,
        oneGroup: (await schServer()).seq === seq0 + 1,
        itemOp: ops.includes("annotation"),
        bobPanel: bobChoice === 1,
      }),
      ops: ops.slice(0, 8),
      proHasIt: /reused_sheet_suffixes"?\s*:\s*true/.test(pro),
    });
  }

  // G9 groups: Ctrl+G, the panel's actions, the note while inside, undo
  {
    const pair = [c101.kiid, c102.kiid].sort();
    const selected = () => ev(alice, () => [...window.sharedcopper.project.tools.selection].sort());
    const until = (fn, arg) => alice.page.waitForFunction(fn, arg, { timeout: 30000 });
    const isSelected = async (kiids) =>
      until((k) => JSON.stringify([...window.sharedcopper.project.tools.selection].sort()) === k, JSON.stringify([...kiids].sort())).then(() => true, () => false);
    /** The members of a group on a page (the IDs its state has besides its own); null without the group. */
    const membersOf = (p, kiid) => ev(p, async (k) => {
      const s = await window.sharedcopper.project.stateOf(k);
      if (!s?.state) return null;
      return [...atob(s.state).matchAll(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g)].map((m) => m[0]).filter((id) => id !== k).sort();
    }, kiid);
    const action = (id) => alice.page.locator(`#sch-props [data-action="group:${id}"]`);
    const seq0 = (await schServer()).seq;
    await ev(alice, (k) => window.sharedcopper.project.showAndSelect(k), pair);
    await action("group").waitFor({ timeout: 30000 });
    await alice.page.locator("#sch-canvas").hover();
    await alice.page.keyboard.press("Control+KeyG");
    await until(() => window.sharedcopper.project.tools.groups === 1 && window.sharedcopper.project.tools.selection.length === 1);
    const [g] = await selected();
    const c1 = await converge([alice, bob]);
    const made = await membersOf(bob, g);
    const oneGroup = (await schServer()).seq === seq0 + 1;
    await action("enter").waitFor({ timeout: 30000 });
    // The group's name, in the panel
    const nameShown = await alice.page.locator("#sch-props", { hasText: "Name" }).isVisible();
    await alice.page.screenshot({ path: join(out, `g9-group-${renderer}.png`) });
    await action("enter").click();
    await until(() => window.sharedcopper.project.tools.group);
    await ev(alice, (k) => window.sharedcopper.project.showAndSelect([k]), pair[0]);
    const alone = await isSelected([pair[0]]);
    const note = await alice.page.locator(".group-hint:visible").innerText();
    await alice.page.screenshot({ path: join(out, `g9-inside-${renderer}.png`) });
    await alice.page.locator(".group-hint:visible").getByRole("button", { name: "Leave Group" }).click();
    const left = await isSelected([g]);
    const noteGone = (await alice.page.locator(".group-hint:visible").count()) === 0;
    await action("ungroup").click();
    const apart = await isSelected(pair);
    const c2 = await converge([alice, bob]);
    const gone = (await membersOf(bob, g)) === null;
    await alice.page.locator("#sch-canvas").hover();
    await alice.page.keyboard.press("Control+KeyZ");
    await alice.page.waitForFunction((s) => window.sharedcopper.project.session.serverSeq > s + 2, seq0, { timeout: 30000 });
    const c3 = await converge([alice, bob]);
    const back = await membersOf(bob, g);
    await alice.page.keyboard.press("Control+KeyZ");
    await alice.page.waitForFunction((s) => window.sharedcopper.project.session.serverSeq > s + 3, seq0, { timeout: 30000 });
    const c4 = await converge([alice, bob]);
    step({
      name: "G9 groups: Ctrl+G for everyone, enter and leave from the panel and the note, ungroup, undo (one op group each)",
      ...checked({
        converged: [c1, c2, c3, c4].every((c) => c.converged),
        oneGroup,
        made: JSON.stringify(made) === JSON.stringify(pair),
        nameShown,
        alone,
        note: /Inside a group/.test(note),
        left,
        noteGone,
        apart,
        gone,
        back: JSON.stringify(back) === JSON.stringify(pair),
        undone: (await membersOf(bob, g)) === null,
      }),
      made,
      note,
      back,
    });
  }

  // G8 phone width: the panels fit; a tap shows a variant
  {
    const phone = await open("Phone", { width: 390, height: 844 }, true);
    await ev(phone, () => window.sharedcopper.project.setMode("sch"));
    await phone.page.locator('#sch-draw [data-action="variants"]').tap();
    await phone.page.waitForFunction(() => window.sharedcopper.project.variants.shown, null, { timeout: 30000 });
    const seq0 = (await schServer()).seq;
    await phone.page.locator("#sch-variants [role=radio]", { hasText: "Assembly-A" }).tap();
    await phone.page.waitForFunction(() => window.sharedcopper.project.variants.state.current === "Assembly-A", null, { timeout: 30000 });
    const f1 = await fit(phone, "sch-variants");
    await phone.page.locator('#sch-draw [data-action="changeSymbols"]').tap();
    await phone.page.waitForFunction(() => window.sharedcopper.project.changeSymbols.shown, null, { timeout: 30000 });
    const f2 = await fit(phone, "sch-change-symbols");
    step({
      name: "G8 phone width (390 px): the Design Variants and Update Symbols panels fit; a tap shows a variant (no op)",
      ...checked({ variants: fits(f1), change: fits(f2), noOp: (await schServer()).seq === seq0 }),
      f1,
      f2,
    });
    await phone.ctx.close();
  }

  // The project for KiCad 10.0, for the round trip; the variant is in its project file
  {
    const res = await fetch(`${base}/api/projects/${projectId}/download?format=kicad10&force=1`);
    const z = res.ok ? unzipSync(new Uint8Array(await res.arrayBuffer())) : {};
    const dir = join(out, "kicad10");
    for (const [n, d] of Object.entries(z)) {
      const p = join(dir, n.replace(new RegExp(`^${PROJECT}/`), ""));
      await mkdir(join(p, ".."), { recursive: true });
      await writeFile(p, d);
    }
    const text = (suffix) => Object.entries(z).filter(([n]) => n.endsWith(suffix)).map(([, d]) => new TextDecoder().decode(d));
    const pro = text(".kicad_pro").join("");
    const sheets = text(".kicad_sch");
    step({
      name: "the project downloaded for KiCad 10.0 has the variant (project file) and its DNP (sheets)",
      ...checked({
        ok: res.ok,
        variantListed: /"variants"\s*:\s*\[[^\]]*"name"\s*:\s*"Assembly-A"/.test(pro),
        dnpInVariant: sheets.some((t) => /\(variant\s*\(name "Assembly-A"\)[^]*?\(dnp yes\)/.test(t)),
      }),
      files: Object.keys(z),
    });
  }
  await alice.ctx.close();
  await bob.ctx.close();
} catch (e) {
  step({ name: "exception", ok: false, error: String(e?.stack || e) });
}

result.logs = logs.slice(0, 200);
result.serverLog = serverLog.join("").split("\n").slice(-80);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
await browser.close();
server.kill("SIGTERM");
const failed = result.steps.filter((s) => !s.ok);
console.error(`${result.steps.length - failed.length}/${result.steps.length} steps passed (${renderer})`);
process.exit(failed.length ? 1 : 0);
