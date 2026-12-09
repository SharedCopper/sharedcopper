// SPDX-License-Identifier: AGPL-3.0-or-later
// B3a, the project page's Update Files…. Runs in the Playwright image on the build host, headless;
// nothing opens on any screen. Starts the document server with a data dir, uploads the ESP-XB2 head
// as live (the fixture's live/), opens it in two browser contexts ("Alice" and "Bob") and:
//   - Alice opens ⋯ > Update Files… and chooses the desktop commit's files one by one (the libraries
//     by their names only: the server finds them in the project); the dry run's summary names the
//     new parts, the PCB's project settings and the replaced libraries, and nothing changes yet
//   - Update: one schematic version and one PCB version by Alice; both pages reload the project's
//     files (Bob's on his own), Alice's comes back on the last step; both converge on the server
//   - Update PCB from Schematic… opens pcbnew's Update PCB panel with KiCad's report
//   - undo: restoring the versions before the import (B1) brings the sheets and the rules back
//   - screenshots of the summary and the last step, desktop and phone width
// With --renderer webgpu both pages draw with KiCad's GPU canvas; the run fails on a fallback to Cairo.
// Writes results.json and screenshots to --out.
//
//   node update-files.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --fplib <dir> --app <dist>
//                         --fixture <dir> --out <dir> [--renderer cairo|webgpu] [--port 8775]
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { WEBGPU_FLAGS, LOG_FLAGS } from "./webgpu-flags.mjs";
import { TEST_ORG, signedIn, withTestAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const fixture = opt("fixture");
const port = Number(opt("port", "8775"));
const renderer = opt("renderer", "cairo");
await mkdir(out, { recursive: true });
const { zipSync, unzipSync } = createRequire(opt("server"))("fflate");

const serverLog = [];
const server = spawn(
  process.execPath,
  withTestAccount([opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--fplib", opt("fplib"), "--app", opt("app"), "--port", String(port), "--data", join(out, "data")]),
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SHAREDCOPPER_REVISION: "update-files-test" } },
);
server.stdout.on("data", (d) => serverLog.push(String(d)));
server.stderr.on("data", (d) => serverLog.push(String(d)));
await new Promise((resolve, reject) => {
  const check = setInterval(() => {
    if (serverLog.join("").includes("listening on")) {
      clearInterval(check);
      resolve();
    }
  }, 50);
  server.on("exit", (code) => reject(new Error(`server exited ${code}: ${serverLog.join("")}`)));
  setTimeout(() => reject(new Error(`server did not start: ${serverLog.join("")}`)), 60000);
});
const base = `http://127.0.0.1:${port}`;

async function readTree(dir) {
  const files = {};
  const walk = async (d) => {
    for (const name of await readdir(d)) {
      const p = join(d, name);
      if ((await stat(p)).isDirectory()) await walk(p);
      else files[relative(dir, p).split("\\").join("/")] = await readFile(p);
    }
  };
  await walk(dir);
  return files;
}

// The project as live
const live = await readTree(join(fixture, "live"));
const up = new FormData();
up.set("zip", new Blob([zipSync(Object.fromEntries(Object.entries(live).map(([p, d]) => [`esp-xb2-head/${p}`, new Uint8Array(d)])))]), "esp-xb2-head.zip");
up.set("by", "Alice");
up.set("org", TEST_ORG);
const upRes = await fetch(`${base}/api/projects`, { method: "POST", body: up });
if (!upRes.ok) throw new Error(`upload: ${upRes.status} ${await upRes.text()}`);
const project = await upRes.json();
const id = project.id;
const boardId = project.board;

const result = { project: id, renderer, steps: [] };
const browser = await chromium.launch({ headless: true, args: [...(renderer === "webgpu" ? WEBGPU_FLAGS : []), ...LOG_FLAGS] });
result.browser = `chromium ${browser.version()}`;

const ready = (c) =>
  c.page.waitForFunction(() => window.sharedcopper?.project?.session?.connected && window.sharedcopper?.collab?.session?.connected, null, { timeout: 180000 });
async function openClient(name) {
  const context = await browser.newContext(signedIn({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, timezoneId: "America/Los_Angeles" }, name));
  const page = await context.newPage();
  const logs = [];
  page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  await page.goto(`${base}${project.url}?name=${name}&renderer=${renderer}`);
  const c = { name, page, logs };
  await ready(c);
  const drawnWith = await page.evaluate(() => window.sharedcopper.rendererInfo());
  if (drawnWith?.renderer !== renderer) throw new Error(`${name}: asked for ${renderer}, drawn with ${JSON.stringify(drawnWith)}`);
  return c;
}
const A = await openClient("Alice");
const B = await openClient("Bob");

const ev = (c, fn, arg) => c.page.evaluate(fn, arg);
const step = (s) => {
  result.steps.push(s);
  console.error(`${s.ok === false ? "FAIL" : "ok  "} ${s.name}${s.note ? ` (${s.note})` : ""}`);
};
async function waitIn(c, fn, arg, timeout = 30000) {
  const t = Date.now();
  for (;;) {
    try {
      if (await c.page.evaluate(fn, arg)) return Date.now() - t;
    } catch {
      // a navigation (the reload) in between
    }
    if (Date.now() - t > timeout) throw new Error(`timed out in ${c.name} waiting for ${String(fn).slice(0, 160)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
const info = async () => (await fetch(`${base}/api/projects/${id}`)).json();
const serverSheets = async () => (await (await fetch(`${base}/api/projects/${id}/schematic`)).json()).files;
const sameFiles = (x, y) => JSON.stringify(Object.entries(x).sort()) === JSON.stringify(Object.entries(y).sort());
async function converged(label) {
  for (const c of [A, B]) {
    await ev(c, () => window.sharedcopper.project.session.settled(20000));
    await ev(c, () => window.sharedcopper.collab.session.settled(20000));
  }
  const i = await info();
  for (const c of [A, B]) await waitIn(c, ([s, b]) => window.sharedcopper.project.session.serverSeq >= s && window.sharedcopper.collab.session.serverSeq >= b, [i.schSeq, i.seq]);
  const srv = await serverSheets();
  const sheets = await Promise.all([A, B].map((c) => ev(c, () => window.sharedcopper.project.save())));
  const boards = await Promise.all([A, B].map((c) => ev(c, () => window.sharedcopper.collab.boardHash())));
  const sh = await ev(A, () => window.sharedcopper.collab.serverHash());
  return { label, ok: sheets.every((s) => sameFiles(s, srv)) && boards.every((b) => b === sh.hash), schSeq: i.schSeq, boardSeq: i.seq };
}
const proRules = async () => {
  const zip = unzipSync(new Uint8Array(await (await fetch(`${base}/api/projects/${id}/download?format=native`)).arrayBuffer()));
  return JSON.parse(Buffer.from(zip["esp-xb2-head/esp-xb2-head.kicad_pro"]).toString("utf8")).board.design_settings.rules;
};

try {
  const before = await serverSheets();
  // ---- the dialog, the files, the dry run
  await A.page.click("#doc-menu-btn");
  await A.page.click('[role="menuitem"]:has-text("Update Files")');
  await A.page.waitForSelector("#update-files-dialog[open]");
  const incoming = await readTree(join(fixture, "new"));
  const chosen = Object.entries(incoming).map(([p, d]) => ({ name: p.split("/").pop(), mimeType: "application/octet-stream", buffer: d }));
  await A.page.locator("#update-files-dialog input[type=file]:not([webkitdirectory])").setInputFiles(chosen);
  await waitIn(A, () => document.querySelectorAll("#update-files-dialog .update-doc").length >= 2 && document.querySelector("#update-files-dialog .primary-btn")?.textContent === "Update Files", null, 120000);
  const preview = await ev(A, () => document.querySelector("#update-files-dialog .update-preview").innerText);
  result.preview = preview;
  const i0 = await info();
  step({
    name: "dry run: the summary names the new parts, the PCB's settings, the libraries; nothing changed",
    ok:
      /Schematic/.test(preview) && /Adds .*U8/.test(preview) && /C33/.test(preview) && /^Edits \d+ symbols/m.test(preview) &&
      /Replace esp-xb2-head\.kicad_pro \(the PCB's design rules/.test(preview) &&
      /Replace lib\/ESP-XB2\.kicad_sym/.test(preview) && /Replace lib\/ESP-XB2\.pretty\/Castellated_1x1\.kicad_mod/.test(preview) &&
      /will update lib\/ESP-XB2\.kicad_sym/.test(preview) && /reload this project for everyone/.test(preview) && i0.schSeq === 0 && i0.seq === 0,
    note: preview.replace(/\s+/g, " ").slice(0, 400),
  });
  await A.page.locator("#update-files-dialog").screenshot({ path: join(out, "summary.png") });

  // ---- confirm: the import, the reloads, the last step
  for (const c of [A, B]) await ev(c, () => (window.__beforeImport = true));
  await A.page.click("#update-files-dialog .primary-btn");
  // Alice's page shows the last step, reloads (the libraries changed), and comes back on it
  await waitIn(
    A,
    () =>
      window.__beforeImport === undefined && /The page reloaded/.test(document.querySelector("#update-files-dialog[open]")?.innerText ?? "") &&
      !!document.querySelector("#update-files-dialog .update-next button") && window.sharedcopper?.project?.session?.connected && window.sharedcopper?.collab?.session?.connected,
    null,
    180000,
  );
  await ready(B);
  await waitIn(B, () => window.__beforeImport === undefined && window.sharedcopper?.project?.session?.connected, null, 180000);
  const i1 = await info();
  const hist = await (await fetch(`${base}/api/projects/${id}/schematic/history?limit=1`)).json();
  const bhist = await (await fetch(`${base}/api/boards/${boardId}/history?limit=1`)).json();
  step({
    name: "import: one schematic and one PCB version by Alice; both pages reloaded the files",
    ok: i1.schSeq === 1 && i1.seq === 1 && hist.versions[0].author === "Alice" && /^Update files: /.test(hist.versions[0].summary) && bhist.versions[0].summary === "Update files: changed the project settings",
    note: `${hist.versions[0].summary} | ${bhist.versions[0].summary}`,
  });
  const last = await ev(A, () => document.querySelector("#update-files-dialog").innerText);
  step({
    name: "after the reload: what the import made, and Update PCB from Schematic next",
    ok: /Files updated: schematic version 1 and PCB version 1\. The page reloaded for library changes\./.test(last) && /Next, run Update PCB from Schematic/.test(last),
    note: last.replace(/\s+/g, " ").slice(0, 300),
  });
  await A.page.locator("#update-files-dialog").screenshot({ path: join(out, "done.png") });
  step({ ...(await converged("import")), name: "both pages converge on the server (schematic and PCB)" });
  step({ name: "the project's rules are the imported ones", ok: (await proRules()).min_clearance === 0.09 });

  // ---- Update PCB from Schematic…
  await A.page.click("#update-files-dialog .update-next button");
  await waitIn(A, () => {
    const p = document.getElementById("sch-update-pcb");
    return p && !p.hidden && p.offsetParent !== null && /Changes to Be Applied/i.test(p.innerText);
  }, null, 120000);
  step({ name: "Update PCB from Schematic… opens the Update PCB panel with KiCad's report", ok: true });
  await A.page.screenshot({ path: join(out, "update-pcb.png") });

  // ---- phone width
  await A.page.setViewportSize({ width: 390, height: 844 });
  await A.page.click("#doc-menu-btn");
  await A.page.click('[role="menuitem"]:has-text("Update Files")');
  await A.page.waitForSelector("#update-files-dialog[open]");
  await A.page.locator("#update-files-dialog input[type=file]:not([webkitdirectory])").setInputFiles(chosen);
  await waitIn(A, () => document.querySelector("#update-files-dialog .primary-btn")?.textContent === "Update Files", null, 120000);
  const fits = await ev(A, () => {
    const d = document.querySelector("#update-files-dialog").getBoundingClientRect();
    return d.left >= 0 && d.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
  });
  const again = await ev(A, () => document.querySelector("#update-files-dialog .update-preview").innerText);
  const disabled = await ev(A, () => document.querySelector("#update-files-dialog .primary-btn").disabled);
  step({ name: "phone width: the dialog fits; the same files again: nothing to update", ok: fits && disabled && /already match the project\. Nothing to update\./.test(again), note: again.replace(/\s+/g, " ").slice(0, 160) });
  await A.page.locator("#update-files-dialog").screenshot({ path: join(out, "phone.png") });
  await A.page.keyboard.press("Escape");
  await A.page.setViewportSize({ width: 1280, height: 800 });

  // ---- undo: restore the versions before the import, as one group each (B1)
  const r = await (await fetch(`${base}/api/projects/${id}/schematic/history/0/restore`)).json();
  const sr = await ev(A, ([at, ops]) => window.sharedcopper.project.session.restore(0, at, ops), [r.seq, r.ops]);
  const rb = await (await fetch(`${base}/api/boards/${boardId}/history/0/restore`)).json();
  const br = await ev(A, ([at, ops]) => window.sharedcopper.collab.session.restore(0, at, ops), [rb.seq, rb.ops]);
  const c2 = await converged("undo");
  step({
    name: "undo: the restore gives back the sheets and the old rules, one group per document",
    ok: sr.ok && br.ok && rb.ops.length === 1 && c2.ok && sameFiles(await serverSheets(), before) && (await proRules()).min_clearance === 0.15,
    note: `${r.ops.length} schematic op(s), ${rb.ops.length} board op(s)`,
  });
} catch (e) {
  result.error = String(e.stack || e);
  console.error(result.error);
  for (const c of [A, B]) await c.page.screenshot({ path: join(out, `error-${c.name}.png`) }).catch(() => {});
}

for (const c of [A, B]) {
  result[`console${c.name}`] = c.logs.filter((l) => /error|warn/i.test(l)).slice(-20);
  result[`drawnWithAtEnd${c.name}`] = await ev(c, () => window.sharedcopper.rendererInfo()).catch(() => null);
}
result.serverLog = serverLog.join("").split("\n").filter((l) => !/assert|schema file|Fork failed/.test(l)).slice(-30);
const kept = [A, B].every((c) => result[`drawnWithAtEnd${c.name}`]?.renderer === renderer);
if (!kept && !result.error) result.error = `a page stopped drawing with ${renderer}`;
result.ok = !result.error && result.steps.every((s) => s.ok !== false);
await writeFile(join(out, "results.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ok: result.ok, error: result.error, steps: result.steps.map((s) => [s.name, s.ok !== false]) }));
await browser.close();
server.kill("SIGTERM");
process.exit(result.ok ? 0 : 1);
