// SPDX-License-Identifier: AGPL-3.0-or-later
// M11 g end to end: pcbnew's Fabrication Outputs as the server's kicad-cli jobs (core-harness/src/pcb_exports.h,
// server/src/main.ts /api/boards/<id>/export/<command>, app/src/collab/fab-outputs.ts) with the document server
// (data dir) and headless Chromium pages (Alice, Bob) on KiCad's pic_programmer demo board.
//   F1  Gerbers with the board's plot settings (the ⋯ menu's Fabrication Outputs…): a zip of a Gerber X2 file per
//       plotted layer and the job file, named after the board
//   F2  Drill Files (Excellon, a PDF map, a report): a zip of the drill file, its map and the report
//   F3  after Bob moves a footprint, Alice's Component Placement (CSV, mm): the footprint where Bob put it, at the
//       server's seq
//   F4  one-file outputs as themselves: IPC-2581 (XML), ODB++ (zip), IPC-D-356, board statistics (JSON)
//   F5  Plot: PDF with a page per layer in one file; SVG a file per layer in a zip
//   F6  the endpoint refuses as kicad-cli does (HPGL, an unknown option, a choice kicad-cli lacks), and an unknown
//       export is a 404; a refusal shows in the dialog
//   F7  phone width (390 px): the dialog fits
//
//   node pcb-exports.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --demos <kicad demos>
//                        --out <dir> [--renderer cairo|webgpu]
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
const port = Number(opt("port", "8784"));
const serverPath = opt("server");
const { unzipSync } = createRequire(serverPath)("fflate");
const BOARD = "pic_programmer";

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const dataDir = join(out, "data");

const server = spawn(
  process.execPath,
  withTestAccount([serverPath, "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", dataDir]),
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
let boardId = "";

async function open(name, viewport = { width: 1400, height: 900 }, touch = false) {
  const ctx = await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch }, name));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => logs.push(`${name} pageerror: ${e.message}`));
  page.on("console", (m) => /error|warn/i.test(m.type()) && logs.push(`${name} ${m.type()}: ${m.text()}`));
  await page.goto(`${base}/?doc=${boardId}&name=${name}&renderer=${renderer}`);
  await page.waitForFunction(() => window.sharedcopper?.collab?.session?.connected && window.sharedcopper.collab.fabOutputs, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  return { ctx, page, name };
}

const ev = (p, fn, arg) => p.page.evaluate(fn, arg);
const serverSeq = async () => (await (await fetch(`${base}/api/boards/${boardId}`)).json()).seq;
const exact = (t) => new RegExp(`^${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
const text = (d) => new TextDecoder().decode(d);

/** Open Fabrication Outputs from the ⋯ menu (tap on a phone). */
async function openDialog(p, tap = false) {
  if (await ev(p, () => window.sharedcopper.collab.fabOutputs.shown)) return;
  const menu = p.page.locator("#doc-menu-btn");
  await (tap ? menu.tap() : menu.click());
  const item = p.page.locator(".popup-menu [role=menuitem]", { hasText: "Fabrication Outputs…" });
  await (tap ? item.tap() : item.click());
  await p.page.waitForFunction(() => window.sharedcopper.collab.fabOutputs.shown);
}

const chip = (p, label) => p.page.locator("#fab-outputs [role=radio]", { hasText: exact(label) });
const option = (p, key) => p.page.locator(`#fab-outputs [data-option="${key}"]`);

/** Choose an output (and its options with @a setup), Generate, and take the file the page saves. */
async function generate(p, output, setup = async () => {}) {
  await openDialog(p);
  await p.page.locator("#fab-outputs .fab-outputs [role=radio]", { hasText: exact(output) }).click();
  await setup();
  const [d] = await Promise.all([p.page.waitForEvent("download", { timeout: 180000 }), p.page.locator("#fab-outputs button[type=submit]").click()]);
  const last = await ev(p, () => window.sharedcopper.collab.fabOutputs.last);
  return { name: d.suggestedFilename(), data: new Uint8Array(await readFile(await d.path())), last };
}

const setSwitch = async (p, key, on) => {
  const el = option(p, key);
  if ((await el.getAttribute("aria-checked")) !== String(on)) await el.click();
};
const pick = (p, key, label) => p.page.locator(`#fab-outputs [data-option="${key}"] [role=radio]`, { hasText: exact(label) }).click();

try {
  const form = new FormData();
  form.append("pcb", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pcb`))]), `${BOARD}.kicad_pcb`);
  form.append("pro", new Blob([await readFile(join(demos, BOARD, `${BOARD}.kicad_pro`))]), `${BOARD}.kicad_pro`);
  form.append("title", "Fab outputs");
  form.append("by", "Alice");
  form.set("org", TEST_ORG);
  const up = await fetch(`${base}/api/boards`, { method: "POST", body: form });
  const meta = await up.json();
  if (!up.ok) throw new Error(`upload failed: ${JSON.stringify(meta)}`);
  boardId = meta.id;

  const alice = await open("Alice");
  const bob = await open("Bob");

  // F1 Gerbers with the board's plot settings, from the ⋯ menu
  {
    const menuLabels = async (p) => {
      await p.page.click("#doc-menu-btn");
      const labels = await p.page.locator(".popup-menu [role=menuitem]").allTextContents();
      await p.page.keyboard.press("Escape");
      return labels;
    };
    const labels = await menuLabels(alice);
    const f = await generate(alice, "Gerbers", () => setSwitch(alice, "boardPlotParams", true));
    const z = unzipSync(f.data);
    const names = Object.keys(z).sort();
    const gbr = names.filter((n) => n.endsWith(".gbr") || /\.g[tb][lsop]$|\.gm1$|\.g\d+$/i.test(n));
    step({
      name: "F1 Gerbers (the board's plot settings) from the ⋯ menu: a zip of a Gerber X2 file per plotted layer and the job file, named after the board",
      ...checked({
        menu: labels.some((l) => l.includes("Fabrication Outputs…")),
        zip: f.name === `${BOARD}-gerbers.zip`,
        layers: gbr.length >= 2 && names.every((n) => n.startsWith(`${BOARD}-`)),
        x2: gbr.every((n) => text(z[n]).includes("%TF.GenerationSoftware,KiCad,Pcbnew")),
        job: names.some((n) => n.endsWith(".gbrjob")),
        seq: f.last?.seq === (await serverSeq()),
        closed: !(await ev(alice, () => window.sharedcopper.collab.fabOutputs.shown)),
      }),
      labels,
      names,
    });
  }

  // F2 Drill files: Excellon with a PDF map and a report
  {
    const f = await generate(alice, "Drill Files", async () => {
      await pick(alice, "drillFormat", "Excellon");
      await setSwitch(alice, "drillMap", true);
      await pick(alice, "mapFormat", "PDF");
      await setSwitch(alice, "drillReport", true);
    });
    const z = unzipSync(f.data);
    const names = Object.keys(z).sort();
    const drl = names.find((n) => n.endsWith(".drl"));
    step({
      name: "F2 Drill Files (Excellon, a PDF map, a report): a zip of the drill file, its map and the report",
      ...checked({
        zip: f.name === `${BOARD}-drill.zip`,
        excellon: !!drl && text(z[drl]).startsWith("M48"),
        map: names.some((n) => n.endsWith(".pdf") && text(z[n].slice(0, 5)) === "%PDF-"),
        report: names.some((n) => n.endsWith(".rpt")),
      }),
      names,
    });
  }

  // F3 Bob moves a footprint; Alice's Component Placement (CSV, mm) has it where Bob put it
  {
    const fps = await ev(bob, () => window.sharedcopper.collab.list("FOOTPRINT"));
    const fp = fps.find((f) => !f.locked && f.ref && /^[A-Z]+\d+$/.test(f.ref));
    const before = await ev(alice, (k) => window.sharedcopper.collab.info(k), fp.kiid);
    const seq0 = await serverSeq();
    const moved = await ev(bob, (k) => window.sharedcopper.collab.moveBy([k], 2540000, 0), fp.kiid);
    await bob.page.waitForFunction((s) => window.sharedcopper.collab.session.serverSeq > s, seq0, { timeout: 60000 });
    const f = await generate(alice, "Component Placement", async () => {
      await pick(alice, "posFormat", "CSV");
      await pick(alice, "posUnits", "Millimeters");
      await pick(alice, "posSide", "Both");
      await setSwitch(alice, "smdOnly", false);
      await setSwitch(alice, "excludeTh", false);
      await setSwitch(alice, "excludeDnp", false);
      await setSwitch(alice, "posDrillOrigin", false);
    });
    const files = f.name.endsWith(".zip") ? unzipSync(f.data) : { [f.name]: f.data };
    let row = null;
    for (const d of Object.values(files)) {
      for (const line of text(d).split("\n")) {
        const cells = line.split(",").map((c) => c.replace(/^"|"$/g, ""));
        if (cells[0] === fp.ref) row = cells;
      }
    }
    const posX = row ? Number(row[3]) : NaN;
    step({
      name: "F3 after Bob's move, Component Placement (CSV, mm): the footprint where Bob put it, at the server's seq",
      ...checked({
        moved: moved?.ok !== false,
        found: !!row,
        x: Math.abs(posX - (before.x + 2540000) / 1e6) < 0.0015,
        seq: f.last?.seq === seq0 + 1,
        names: Object.keys(files).every((n) => n.startsWith(BOARD) && n.endsWith(".csv")),
      }),
      ref: fp.ref,
      row,
      beforeX: before.x,
      files: Object.keys(files),
    });
  }

  // F4 one-file outputs come as themselves
  {
    const ipc = await generate(alice, "IPC-2581", async () => {
      await pick(alice, "ipcVersion", "C");
      await setSwitch(alice, "ipcCompress", false);
    });
    const odb = await generate(alice, "ODB++", () => pick(alice, "odbCompression", "ZIP"));
    const d356 = await generate(alice, "IPC-D-356");
    const stats = await generate(alice, "Board Statistics", () => pick(alice, "statsFormat", "JSON"));
    const odbNames = Object.keys(unzipSync(odb.data));
    let statsJson = null;
    try {
      statsJson = JSON.parse(text(stats.data));
    } catch {
      // (checked below)
    }
    step({
      name: "F4 one-file outputs as themselves: IPC-2581 (XML), ODB++ (zip), IPC-D-356, board statistics (JSON)",
      ...checked({
        ipc: ipc.name === `${BOARD}.xml` && ipc.last?.type.startsWith("application/xml") && text(ipc.data).includes("<IPC-2581"),
        odb: odb.name === `${BOARD}-odb.zip` && odbNames.some((n) => n.endsWith("misc/info")),
        d356: d356.name.startsWith(BOARD) && text(d356.data).includes("P  JOB"),
        stats: stats.name.endsWith(".json") && statsJson !== null,
      }),
      names: [ipc.name, odb.name, d356.name, stats.name],
      odbFiles: odbNames.length,
    });
  }

  // F5 Plot: a PDF with a page per layer in one file, then SVG a file per layer in a zip
  {
    const layers = "F.Cu,B.Cu,Edge.Cuts";
    const pdf = await generate(alice, "Plot", async () => {
      await pick(alice, "plotFormat", "PDF");
      await alice.page.locator("#fab-outputs .fab-layers").fill(layers);
      await pick(alice, "plotMode", "One file, one page per layer");
    });
    const pages = (text(pdf.data).match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    const svg = await generate(alice, "Plot", async () => {
      await pick(alice, "plotFormat", "SVG");
      await pick(alice, "plotMode", "One file per layer");
    });
    const z = unzipSync(svg.data);
    const names = Object.keys(z);
    step({
      name: "F5 Plot: one PDF with a page per layer; SVG a file per layer in a zip",
      ...checked({
        pdf: pdf.name.endsWith(".pdf") && text(pdf.data.slice(0, 5)) === "%PDF-" && pages === 3,
        svg: svg.name === `${BOARD}-svg.zip` && names.length === 3 && names.every((n) => n.endsWith(".svg") && text(z[n]).includes("<svg")),
      }),
      pages,
      names,
    });
  }

  // F8 the silkscreen without what lies in the solder mask's openings, in a plot and in Gerbers
  {
    const plot = async (on) => {
      const f = await generate(alice, "Plot", async () => {
        await pick(alice, "plotFormat", "SVG");
        await alice.page.locator("#fab-outputs .fab-layers").fill("F.SilkS");
        await pick(alice, "plotMode", "One file per layer");
        await setSwitch(alice, "clipSilkscreen", on);
      });
      return f.name.endsWith(".zip") ? text(Object.values(unzipSync(f.data))[0]) : text(f.data);
    };
    const gerber = async (on) => {
      const f = await generate(alice, "Gerbers", async () => {
        await setSwitch(alice, "boardPlotParams", false);
        await setSwitch(alice, "clipSilkscreen", on);
      });
      const z = unzipSync(f.data);
      const silk = Object.keys(z).find((n) => /\.gto$|F_Silk/i.test(n));
      return silk ? text(z[silk]) : "";
    };
    const drawing = [await plot(false), await plot(true)];
    const gerbers = [await gerber(false), await gerber(true)];
    // (A Gerber takes the openings away with clear polarity)
    const clear = gerbers.map((g) => g.includes("%LPC*%"));
    await openDialog(alice);
    await setSwitch(alice, "clipSilkscreen", false);
    await setSwitch(alice, "boardPlotParams", true);
    await ev(alice, () => window.sharedcopper.collab.fabOutputs.close());
    step({
      name: "F8 Subtract solder mask from silkscreen: a plot's and a Gerber's silkscreen without the mask's openings",
      ...checked({ svg: drawing.every((d) => d.includes("<svg")) && drawing[1].length > drawing[0].length, gerber: !clear[0] && clear[1] }),
      sizes: [...drawing, ...gerbers].map((s) => s.length),
      clear,
    });
  }

  // F6 the endpoint's refusals as kicad-cli's, and one in the dialog
  {
    const api = `${base}/api/boards/${boardId}/export`;
    const hpgl = await fetch(`${api}/hpgl`);
    const hpglBody = await hpgl.json();
    const unknown = await fetch(`${api}/gerbers?nonsense=true`);
    const choice = await fetch(`${api}/odb?compression=rar`);
    const none = await fetch(`${api}/step`);
    await openDialog(alice);
    await alice.page.locator("#fab-outputs .fab-outputs [role=radio]", { hasText: exact("Plot") }).click();
    await alice.page.locator("#fab-outputs .fab-layers").fill("Nope.Cu");
    await alice.page.locator("#fab-outputs button[type=submit]").click();
    await alice.page.waitForFunction(() => document.querySelector("#fab-outputs .dlg-error")?.textContent, null, { timeout: 120000 });
    const shown = await ev(alice, () => ({ error: document.querySelector("#fab-outputs .dlg-error").textContent, open: window.sharedcopper.collab.fabOutputs.shown }));
    await alice.page.locator("#fab-outputs .fab-layers").fill("F.Cu,B.Cu,F.SilkS,B.SilkS,F.Mask,B.Mask,Edge.Cuts");
    await ev(alice, () => window.sharedcopper.collab.fabOutputs.close());
    step({
      name: "F6 kicad-cli's refusals as 422 with its reason (HPGL, an unknown option, a choice), an unknown export 404; the dialog shows a refusal",
      ...checked({
        hpgl: hpgl.status === 422 && /HPGL/i.test(hpglBody.error ?? ""),
        unknown: unknown.status === 422,
        choice: choice.status === 422,
        none: none.status === 404,
        dialog: shown.open && /layer/i.test(shown.error),
      }),
      statuses: [hpgl.status, unknown.status, choice.status, none.status],
      hpglError: hpglBody.error,
      dialogError: shown.error,
    });
  }

  // F7 phone width: the dialog fits
  {
    const phone = await open("Phone", { width: 390, height: 844 }, true);
    await openDialog(phone, true);
    await phone.page.locator("#fab-outputs .fab-outputs [role=radio]", { hasText: exact("Drill Files") }).tap();
    const f = await ev(phone, () => {
      const d = document.documentElement;
      const r = document.getElementById("fab-outputs").getBoundingClientRect();
      return { client: d.clientWidth, scroll: d.scrollWidth, left: r.left, right: r.right };
    });
    step({ name: "F7 phone width (390 px): Fabrication Outputs fits", ...checked({ fits: f.scroll <= f.client && f.left >= 0 && f.right <= f.client + 1 }), f });
    await phone.ctx.close();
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
