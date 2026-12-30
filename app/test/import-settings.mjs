// SPDX-License-Identifier: AGPL-3.0-or-later
// Board Setup's Import from Another Board, end to end (app/src/collab/import-settings-dialog.ts, board-source.ts), with
// two people on KiCad's complex_hierarchy demo, board and schematic.
//
//   I1  what of each group differs from the chosen board; one without a project file; Cancel changes nothing
//   I2  all of it: one edit on the board and one on the schematic, for both people; one undo takes both back
//   I3  a KiCad board's files: the board alone has its layers, and its project and rules files the rest
//   I4  fewer layers: what would be deleted is said, and confirmed by the button; undo brings it back
//   I5  a phone: everything within reach
//
//   node import-settings.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --demos <kicad demos>
//                            --out <dir> [--renderer cairo|webgpu] [--only I1,I2]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS } from "./webgpu-flags.mjs";
import { editsSince } from "./edits-since.mjs";
import { TEST_ORG, signedIn, testAccount, withTestAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const { zipSync } = createRequire(resolve(opt("server")))("fflate");
const renderer = opt("renderer", "cairo");
const only = opt("only", "");
const port = Number(opt("port", "8808"));

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const server = spawn(
  process.execPath,
  withTestAccount([opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")]),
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
const step = (name, checks, more = {}) => {
  const failedChecks = Object.keys(checks).filter((k) => checks[k] !== true);
  const ok = !failedChecks.length;
  result.steps.push({ name, ok, failedChecks, ...more });
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${failedChecks.join(", ")} ${JSON.stringify(more).slice(0, 1500)}`}`);
};
const wanted = (name) => !only || only.split(",").includes(name);
const logs = [];
const live = new Set();

async function open(name, path, ctx) {
  ctx ??= await browser.newContext(signedIn({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  await page.goto(`${base}${path}?name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.layerPairs, null, { timeout: 180000 });
  await page.waitForTimeout(500);
  live.add(page);
  page.on("close", () => live.delete(page));
  return { ctx, page, name };
}
const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shot = (p, name) => p.page.screenshot({ path: join(out, `${name}.png`) });
const seqOf = (p) => ev(p, () => window.sharedcopper.collab.session.serverSeq);
async function settled(pages) {
  await Promise.all(pages.map((p) => ev(p, () => window.sharedcopper.collab.session.settled(20000))));
  const t = Date.now();
  while (Date.now() - t < 20000) {
    const seqs = await Promise.all(pages.map(seqOf));
    if (seqs.every((s) => s === seqs[0])) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}
const status = (p) => p.page.locator("#status").textContent();
const tick = (p) => p.page.waitForTimeout(250);
const request = (p, method, params) => ev(p, ([m, q]) => window.sharedcopper.collab.client.request(m, q), [method, params]);
/** What @a act changes, on both pages. */
async function edit(p, act) {
  const s0 = await seqOf(p);
  await act();
  await p.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 15000 });
  await settled([alice, bob]);
}
const undo = (p) => edit(p, () => ev(p, () => window.sharedcopper.collab.session.undo()));

const okOf = (d) => d.locator('button[type="submit"]');

/** The board's Board Setup, as this person has it. */
const setup = async (p) => (await request(p, "sharedcopper.boardsetup.v1.Get", {})).pages;
const dialog = (p) => p.page.locator("#import-settings");
const group = (p, id) => dialog(p).locator(`.is-row[data-group="${id}"]`);
/** Once the dialog has compared the board that was chosen, or says why not. */
const compared = (p) =>
  p.page.waitForFunction(
    () => {
      const d = document.querySelector("#import-settings");
      return window.sharedcopper.collab.importSettings.changes || d.querySelector(".dlg-error").textContent;
    },
    null,
    { timeout: 60000 },
  );
const counts = (p) => ev(p, () => Object.fromEntries([...document.querySelectorAll("#import-settings .is-row")].map((r) => [r.dataset.group, r.querySelector(".is-count").textContent])));
const warning = (p) => ev(p, () => { const w = document.querySelector("#import-settings .is-warning"); return w.hidden ? "" : w.textContent; });
const ready = (p) => p.page.waitForFunction(() => !document.querySelector('#import-settings button[type="submit"], #import-settings .danger-btn').disabled, null, { timeout: 15000 });

const post = async (path, form) => {
  form.append("by", "Alice");
  form.set("org", TEST_ORG);
  const r = await fetch(`${base}${path}`, { method: "POST", body: form });
  const made = await r.json();
  if (!r.ok) throw new Error(`upload failed: ${JSON.stringify(made)}`);
  return made;
};
async function upload(title, pcb, pro) {
  const f = new FormData();
  f.append("pcb", new Blob([pcb]), "board.kicad_pcb");
  if (pro) f.append("pro", new Blob([pro]), "board.kicad_pro");
  f.append("title", title);
  return post("/api/boards", f);
}

const boardOf = (inner, mask = 0) => `(kicad_pcb (version 20240108) (generator "test") (general (thickness 1.6)) (paper "A4")
  (layers (0 "F.Cu" signal) ${inner} (31 "B.Cu" signal) (36 "B.SilkS" user) (37 "F.SilkS" user) (38 "B.Mask" user) (39 "F.Mask" user) (44 "Edge.Cuts" user) (45 "Margin" user) (46 "B.CrtYd" user) (47 "F.CrtYd" user))
  (setup (pad_to_mask_clearance ${mask}))
  (net 0 ""))`;
const four = boardOf('(1 "In1.Cu" power "Ground") (2 "In2.Cu" signal)', 0.04);
const pro = JSON.stringify({
  board: {
    design_settings: {
      defaults: { silk_line_width: 0.17, zones: { min_clearance: 0.31 } },
      rules: { min_clearance: 0.123, min_track_width: 0.111 },
      track_widths: [0, 0.33, 0.66],
      via_dimensions: [{ diameter: 0, drill: 0 }, { diameter: 0.7, drill: 0.35 }],
      rule_severities: { silk_overlap: "ignore" },
    },
  },
  net_settings: {
    classes: [
      { name: "Default", clearance: 0.19, track_width: 0.21, via_diameter: 0.6, via_drill: 0.3, wire_width: 6, bus_width: 12, line_style: 0 },
      { name: "Power", priority: 0, clearance: 0.3, track_width: 0.8, via_diameter: 0.8, via_drill: 0.4 },
    ],
    netclass_patterns: [{ netclass: "Power", pattern: "VCC" }],
  },
  meta: { filename: "board.kicad_pro", version: 3 },
});
const rules = '(version 1)\n(rule "Edge" (constraint edge_clearance (min 0.4mm)))\n';

let alice, bob;
try {
  const read = (path) => readFile(join(opt("demos"), path));
  const name = "complex_hierarchy";
  const zip = {};
  for (const f of await readdir(join(opt("demos"), name))) if (/\.kicad_(pcb|pro|sch)$/.test(f)) zip[`${name}/${f}`] = await read(`${name}/${f}`);
  const form = new FormData();
  form.append("zip", new Blob([zipSync(zip)]), `${name}.zip`);
  const project = await post("/api/projects", form);
  await upload("House rules", four, pro);
  await upload("Bare", boardOf(""), null);
  const deep = await upload("Video card", await read("video/video.kicad_pcb"), await read("video/video.kicad_pro"));
  [alice, bob] = await Promise.all([open("Alice", project.url), open("Bob", project.url)]);
  const A = alice.page;
  for (const p of [alice, bob]) await p.page.waitForFunction(() => window.sharedcopper.collab.session.schematic, null, { timeout: 60000 });
  const d = dialog(alice);
  const show = async (p = alice) => {
    await ev(p, () => window.sharedcopper.project?.setMode("board"));
    await ev(p, () => window.sharedcopper.collab.boardSetup.show());
    await p.page.getByRole("button", { name: "Import from Another Board…" }).click();
    await dialog(p).waitFor({ state: "visible" });
  };
  const pick = async (name, p = alice) => {
    await dialog(p).getByRole("radio", { name: "Your Boards" }).click();
    const row = dialog(p).locator("#import-settings-list [role=option]", { hasText: name });
    await row.waitFor({ state: "visible" });
    await ev(p, () => (window.sharedcopper.collab.importSettings.changes = null));
    await row.click();
    await compared(p);
  };
  const turnOn = async (id, p = alice) => {
    await group(p, id).getByRole("switch").click();
    await tick(p);
  };
  const cancel = () => d.getByRole("button", { name: "Cancel" }).click();
  const start = await setup(alice);

  if (wanted("I1")) {
    await show();
    const waits = await okOf(d).isDisabled();
    await pick("House rules");
    const n = await counts(alice);
    const none = await okOf(d).isDisabled();
    await turnOn("classes");
    await ready(alice);
    await shot(alice, "dialog");
    await pick("Bare");
    const bare = await counts(alice);
    const why = await d.locator(".is-info").textContent();
    await shot(alice, "bare");
    await cancel();
    step(
      "I1 what of each group differs from the chosen board; one without a project file has its layers only; Cancel changes nothing",
      {
        waits,
        none,
        differs: ["layers", "mask", "constraints", "sizes", "zones", "classes", "defaults"].every((g) => /^\d+ changes?$/.test(n[g])),
        alike: n.components === "Already matches" && n.profiles === "Already matches",
        bare: bare.classes === "No project file" && /\d/.test(bare.layers) && bare.mask === "Already matches" && /has no project file/.test(why),
        nothing: same(await setup(alice), start),
      },
      { n, bare, why },
    );
  }

  if (wanted("I2")) {
    const seqs = () => ev(alice, () => [window.sharedcopper.collab.session.serverSeq, window.sharedcopper.project.session.serverSeq]);
    const [b0, s0] = await seqs();
    await show();
    await pick("House rules");
    await d.getByRole("button", { name: "Select All" }).click();
    await ready(alice);
    const label = await d.getByRole("button", { name: "Deselect All" }).count();
    await shot(alice, "all");
    await edit(alice, () => okOf(d).click());
    await d.waitFor({ state: "hidden" });
    await A.waitForTimeout(500);
    const [mine, theirs] = [await setup(alice), await setup(bob)];
    const [b1, s1] = await seqs();
    const now = await status(alice);
    const inSch = await Promise.all([alice, bob].map((p) => ev(p, async () => Object.keys((await window.sharedcopper.client.request("sharedcopper.schsetup.v1.Get", {})).pages["net-settings"].classes))));
    await shot(alice, "imported");
    await undo(alice);
    await A.waitForTimeout(500);
    const back = [await setup(alice), await setup(bob)];
    const schBack = await ev(alice, async () => Object.keys((await window.sharedcopper.client.request("sharedcopper.schsetup.v1.Get", {})).pages["net-settings"].classes));
    step(
      "I2 all of it: one edit on the board and one on the schematic, for both people; one undo takes both back",
      {
        label: label === 1,
        one: (await editsSince(alice, b0, b1)) === 1 && s1 === s0 + 1,
        same: same(mine, theirs),
        layers: mine["board-stackup"].copper_layers === 4 && mine["board-layers"].copper["In1.Cu"].name === "Ground" && mine["board-layers"].copper["In1.Cu"].type === "power",
        constraints: mine["board-constraints"].rules.min_clearance === 0.123,
        sizes: same(mine["board-sizes"].track_widths, [0, 0.33, 0.66]),
        classes: mine["net-settings"].classes.Power?.track_width === 0.8 && same(mine["net-settings"].netclass_patterns, [{ netclass: "Power", pattern: "VCC" }]),
        schematic: inSch.every((c) => c.includes("Power")),
        said: /^Imported \d+ groups of settings from House rules\.$/.test(now),
        back: back.every((x) => same(x, start)),
        schBack: !schBack.includes("Power"),
      },
      { seqs: [b0, b1, s0, s1], now, inSch, schBack, back: back.map((x) => Object.keys(start).filter((k) => !same(x[k], start[k]))) },
    );
  }

  if (wanted("I3")) {
    await show();
    await d.getByRole("radio", { name: "Local Files" }).click();
    const files = (...list) => d.locator("input[type=file]").setInputFiles(list.map(([name, text]) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) })));
    await files(["house.kicad_pcb", four]);
    await compared(alice);
    const alone = [await counts(alice), await d.locator(".is-info").textContent()];
    await ev(alice, () => (window.sharedcopper.collab.importSettings.changes = null));
    await files(["house.kicad_pcb", four], ["house.kicad_pro", pro], ["house.kicad_dru", rules]);
    await compared(alice);
    const both = await counts(alice);
    await turnOn("rules");
    await ready(alice);
    await shot(alice, "file");
    await edit(alice, () => okOf(d).click());
    const mine = await setup(alice);
    step(
      "I3 a KiCad board's files: the board alone has its layers, and its project and rules files the rest",
      {
        alone: alone[0].classes === "No .kicad_pro file" && alone[0].rules === "No .kicad_dru file" && /\d/.test(alone[0].layers) && /\.kicad_pro/.test(alone[1]),
        both: /\d/.test(both.classes) && /\d/.test(both.rules),
        rules: /rule "?Edge"?/.test(mine["design-rules"].sharedcopper.design_rules),
        only: same({ ...mine, "design-rules": null }, { ...start, "design-rules": null }),
        said: /^Imported custom rules from house\.$/.test(await status(alice)),
      },
      { alone, both, rules: mine["design-rules"], said: await status(alice) },
    );
    await undo(alice);
  }

  if (wanted("I4")) {
    const carol = await open("Carol", deep.url);
    const c = dialog(carol);
    const file = () => ev(carol, async () => new TextDecoder().decode((await window.sharedcopper.collab.client.request("sharedcopper.board.v1.Save", {})).data));
    const was = await file();
    await show(carol);
    await pick("Bare", carol);
    await turnOn("layers", carol);
    await carol.page.waitForFunction(() => !document.querySelector("#import-settings .is-warning").hidden, null, { timeout: 15000 });
    await ready(carol);
    const said = await warning(carol);
    const label = await c.locator(".dlg-actions button").last().textContent();
    await shot(carol, "removes");
    const s0 = await seqOf(carol);
    await c.getByRole("button", { name: "Delete Items and Import" }).click();
    await carol.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, s0, { timeout: 60000 });
    const after = await setup(carol);
    const gone = !/\(layer "In1\.Cu"\)/.test(await file());
    await ev(carol, () => window.sharedcopper.collab.session.undo());
    await carol.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s + 1, s0, { timeout: 60000 });
    const back = await file();
    step(
      "I4 fewer layers: what would be deleted is said, and the button says so; undo brings it back",
      { said: /will be deleted: In1\.Cu \([\d,]+ items?\)/.test(said), label: label === "Delete Items and Import", layers: after["board-stackup"].copper_layers === 2, gone, back: back === was },
      { said, label, sizes: [was.length, back.length] },
    );
    await carol.ctx.close();
  }

  if (wanted("I5")) {
    await A.setViewportSize({ width: 390, height: 844 });
    await ev(alice, () => window.sharedcopper.collab.importSettings.open());
    await d.waitFor({ state: "visible" });
    await pick("House rules");
    await tick(alice);
    await shot(alice, "phone");
    const out = await ev(alice, () => {
      const dlg = document.querySelector("#import-settings");
      const reach = dlg.scrollHeight > dlg.clientHeight ? dlg.scrollHeight : innerHeight;
      return [...dlg.querySelectorAll("button, input:not([type=file])")]
        .filter((e) => e.checkVisibility() && !e.closest(".sym-list"))
        .map((e) => [e.textContent || e.tagName, e.getBoundingClientRect()])
        .filter(([, r]) => r.left < 0 || r.right > innerWidth || r.bottom > reach)
        .map(([name]) => name);
    });
    await cancel();
    step("I5 a phone: everything within reach", { fits: !out.length }, { out });
  }
} catch (e) {
  step("exception", { none: false }, { error: String(e?.stack || e) });
  let i = 0;
  for (const p of live) await p.screenshot({ path: join(out, `exception-${i++}.png`) }).catch(() => {});
}

if (logs.length) step("no page errors", { none: false }, { logs: logs.slice(0, 20) });
result.serverLog = serverLog.join("").split("\n").slice(-80);
await writeFile(join(out, `results-${renderer}.json`), JSON.stringify(result, null, 2));
await browser.close();
server.kill("SIGTERM");
const failed = result.steps.filter((s) => !s.ok);
console.error(`${result.steps.length - failed.length}/${result.steps.length} steps passed (${renderer})`);
process.exit(failed.length ? 1 : 0);
