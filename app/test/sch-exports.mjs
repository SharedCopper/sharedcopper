// SPDX-License-Identifier: AGPL-3.0-or-later
// M10 f end to end: eeschema's Plot and Export Netlist as the server's kicad-cli jobs (core-harness/src/
// sch_exports.h, server/src/main.ts export/plot and export/netlist, app/src/schematic/export-panel.ts) with the
// document server (data dir) and headless Chromium pages (Alice, Bob) on KiCad's complex_hierarchy demo.
//   X1  Plot All Pages (PDF): the schematic as the server has it, a page per sheet, the project's name
//   X2  after Bob's edit, Plot All Pages (SVG): a zip of one SVG per sheet at the server's seq
//   X3  Plot Current Page (PDF, no drawing sheet): one page
//   X3c Copy as Image from the same menu: the sheet as a PNG on the clipboard
//   X3b Download This Sheet from the empty sheet's menu: the sheet shown, for KiCad 10.0, with the last edits
//   X4  Export Netlist: KiCad, KiCad XML, SPICE, OrcadPCB2, named by format
//   X5  the endpoints refuse as kicad-cli does (HPGL, an unknown option, a DPI out of range, a format); a PNG page
//   X6  phone width (390 px): both panels fit
//
//   node sch-exports.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --fplib <dir> --symlib <dir>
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
const port = Number(opt("port", "8783"));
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
  await page.waitForFunction(() => window.sharedcopper?.project?.pane?.view?.camera && window.sharedcopper.project.session && window.sharedcopper.project.setup, null, { timeout: 180000 });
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

const fit = (p, id) => ev(p, (panel) => {
  const d = document.documentElement;
  const r = document.getElementById(panel).getBoundingClientRect();
  return { client: d.clientWidth, scroll: d.scrollWidth, left: r.left, right: r.right };
}, id);
const fits = (f) => f.scroll <= f.client && f.left >= 0 && f.right <= f.client + 1;

const exact = (t) => new RegExp(`^${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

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

  const openPanel = async (p, action, id, tap = false) => {
    if (!(await ev(p, (i) => !document.getElementById(i)?.hidden, id))) {
      const b = p.page.locator(`#sch-draw [data-action="${action}"]`);
      await (tap ? b.tap() : b.click());
    }
    await p.page.waitForTimeout(300);
  };
  const chip = (p, id, text) => p.page.locator(`#${id} .segmented [role=radio]`, { hasText: exact(text) });
  const press = (p, id, text) => p.page.locator(`#${id} .dlg-actions button`, { hasText: exact(text) });
  /** Click a panel's button and take the file the page saves. */
  const saved = async (p, id, text) => {
    const [d] = await Promise.all([p.page.waitForEvent("download", { timeout: 120000 }), press(p, id, text).click()]);
    return { name: d.suggestedFilename(), data: await readFile(await d.path()) };
  };

  // X1 Plot All Pages as PDF: the server's job (kicad-cli's `sch export pdf`) on the schematic as it is now, saved
  // under the project's name; a PDF with a page per sheet
  {
    await openPanel(alice, "plot", "sch-plot");
    await chip(alice, "sch-plot", "PDF").click();
    const f = await saved(alice, "sch-plot", "Plot All Pages");
    const text = f.data.toString("latin1");
    const pages = (text.match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    const sheets = (await ev(alice, () => window.sharedcopper.project.sheets())).length;
    const last = await ev(alice, () => window.sharedcopper.project.plotPanel.last);
    step({
      name: "X1 Plot All Pages (PDF): kicad-cli's PDF of the schematic as the server has it, a page per sheet, saved under the project's name",
      ...checked({ name: f.name === `${PROJECT}.pdf`, pdf: text.startsWith("%PDF"), pages: pages === sheets, seq: last?.seq === (await schServer()).seq }),
      pages,
      sheets,
      size: f.data.length,
    });
  }

  // X2 Bob's edit, then Alice's SVG plot: a zip with an SVG per sheet that has Bob's change (the job waits for
  // nothing of Alice's, runs on the server's copy)
  {
    const seq0 = (await schServer()).seq;
    await ev(bob, () => window.sharedcopper.project.setup.show("text-variables"));
    await ev(bob, () => window.sharedcopper.project.setup.set("/text_variables/PLOT_CHECK", "PlottedValue"));
    await bob.page.locator("#sch-setup .dlg-actions .primary-btn", { hasText: "Apply" }).click();
    await bob.page.waitForFunction((s) => window.sharedcopper.project.session.serverSeq > s, seq0, { timeout: 30000 });
    await converge([alice, bob]);
    await chip(alice, "sch-plot", "SVG").click();
    const f = await saved(alice, "sch-plot", "Plot All Pages");
    const z = unzipSync(new Uint8Array(f.data));
    const names = Object.keys(z);
    const sheets = (await ev(alice, () => window.sharedcopper.project.sheets())).length;
    step({
      name: "X2 Plot All Pages (SVG) after Bob's edit: a zip of one SVG per sheet, at the server's seq",
      ...checked({ zip: f.name === `${PROJECT}-svg.zip`, perSheet: names.length === sheets && names.every((n) => n.endsWith(".svg")),
        svg: names.every((n) => new TextDecoder().decode(z[n]).includes("<svg")), seq: (await ev(alice, () => window.sharedcopper.project.plotPanel.last?.seq)) === seq0 + 1 }),
      names,
    });
  }

  // X3 Plot Current Page (PDF, no drawing sheet): one page, the sheet shown
  {
    const sheets = await ev(alice, () => window.sharedcopper.project.sheets());
    const sub = sheets.find((s) => s.depth > 0);
    await ev(alice, (p) => window.sharedcopper.project.showSheet(p), sub.path);
    await chip(alice, "sch-plot", "PDF").click();
    await alice.page.locator('#sch-plot [data-option="drawingSheet"]').click();
    const f = await saved(alice, "sch-plot", "Plot Current Page");
    await alice.page.locator('#sch-plot [data-option="drawingSheet"]').click();
    const pages = (f.data.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    step({ name: "X3 Plot Current Page (PDF, no drawing sheet): one page", ...checked({ one: pages === 1 }), pages, page: sub.page });
  }

  // X3b Download This Sheet: the file of the sheet shown (still X3's)
  {
    const sheet = await ev(alice, () => window.sharedcopper.project.current());
    const box = await alice.page.locator("#sch-canvas").boundingBox();
    await alice.page.keyboard.press("Escape");
    await alice.page.mouse.click(box.x + 12, box.y + box.height - 40, { button: "right" });
    const item = alice.page.locator('.popup-menu [role="menuitem"][data-label="Download This Sheet"]');
    await item.waitFor({ timeout: 10000 });
    await alice.page.screenshot({ path: join(out, "x3b.png") });
    const [download] = await Promise.all([alice.page.waitForEvent("download", { timeout: 60000 }), item.click()]);
    const text = await readFile(await download.path(), "utf8");
    const zip = unzipSync(new Uint8Array(await (await alice.page.request.get(`${base}/api/projects/${projectId}/download?format=kicad10`)).body()));
    const inZip = Object.entries(zip).find(([name]) => name.endsWith(`/${sheet.file}`));
    step({ name: "X3b Download This Sheet: the sheet's file for KiCad 10.0, as it is in the project's download", ...checked({ named: download.suggestedFilename() === sheet.file.split("/").at(-1), same: !!inZip && Buffer.from(inZip[1]).toString("utf8") === text, sheet: /^\(kicad_sch\s/.test(text) }), file: sheet.file, bytes: text.length });
  }

  // X3c Copy as Image: the sheet shown as a PNG on the clipboard
  {
    await alice.page.context().grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => undefined); // (Chromium's)
    const box = await alice.page.locator("#sch-canvas").boundingBox();
    await alice.page.mouse.click(box.x + 12, box.y + box.height - 40, { button: "right" });
    await alice.page.locator('.popup-menu [role="menuitem"][data-label="Copy as Image"]').click();
    const said = await alice.page
      .waitForFunction(() => /Copied the sheet as an image|Couldn't.*|.*blocked.*/.exec(document.getElementById("status").textContent)?.[0], null, { timeout: 60000 })
      .then((h) => h.jsonValue(), () => "");
    const size = await ev(alice, async () => {
      const [item] = await navigator.clipboard.read();
      const picture = await createImageBitmap(await item.getType("image/png"));
      return [picture.width, picture.height];
    });
    // (A4 or larger at 300 DPI, wider than high)
    step({ name: "X3c Copy as Image: a PNG of the sheet on the clipboard", ...checked({ said: said === "Copied the sheet as an image", size: size[0] >= 3300 && size[0] > size[1] }), said, size });
  }

  // X4 Export Netlist: KiCad's, KiCad XML and SPICE, as kicad-cli writes them (the file named by the format)
  {
    await openPanel(alice, "netlist", "sch-netlist");
    const got = {};
    for (const [label, check] of [["KiCad", (n, t) => n === `${PROJECT}.net` && t.startsWith("(export")], ["KiCad XML", (n, t) => n === `${PROJECT}.xml` && t.includes("<export")],
      ["SPICE", (n, t) => n === `${PROJECT}.cir` && /\.end\b/i.test(t)], ["OrcadPCB2", (n, t) => n === `${PROJECT}.net` && t.includes("( {")]]) {
      await chip(alice, "sch-netlist", label).click();
      const f = await saved(alice, "sch-netlist", "Export Netlist");
      got[label] = { name: f.name, ok: check(f.name, f.data.toString("utf8")) };
    }
    step({ name: "X4 Export Netlist: KiCad, KiCad XML, SPICE, and OrcadPCB2 netlists, named by format", ...checked(Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.ok]))), got });
  }

  // X5 the endpoints: kicad-cli's refusals come back as 422 with the reason (HPGL, an unknown option, a bad DPI)
  {
    const api = `${base}/api/projects/${projectId}/export`;
    const hpgl = await fetch(`${api}/plot?format=hpgl`);
    const unknown = await fetch(`${api}/plot?format=pdf&nonsense=1`);
    const dpi = await fetch(`${api}/plot?format=png&dpi=10`);
    const net = await fetch(`${api}/netlist?format=nope`);
    const png = await fetch(`${api}/plot?format=png&dpi=100&pages=1`);
    const pngData = new Uint8Array(await png.arrayBuffer());
    step({
      name: "X5 the export endpoints: kicad-cli's refusals as 422 with the reason; one PNG page as a PNG",
      ...checked({ hpgl: hpgl.status === 422, unknown: unknown.status === 422, dpi: dpi.status === 422, net: net.status === 422,
        png: png.ok && png.headers.get("content-type") === "image/png" && pngData[1] === 0x50 && pngData[2] === 0x4e }),
      statuses: [hpgl.status, unknown.status, dpi.status, net.status, png.status],
    });
  }

  // X6 phone width: the Plot and Export Netlist panels fit
  {
    const phone = await open("Phone", { width: 390, height: 844 }, true);
    await ev(phone, () => window.sharedcopper.project.setMode("sch"));
    await openPanel(phone, "plot", "sch-plot", true);
    const f1 = await fit(phone, "sch-plot");
    await openPanel(phone, "netlist", "sch-netlist", true);
    const f2 = await fit(phone, "sch-netlist");
    step({ name: "X6 phone width (390 px): the Plot and Export Netlist panels fit", ...checked({ plot: fits(f1), netlist: fits(f2) }), f1, f2 });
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
