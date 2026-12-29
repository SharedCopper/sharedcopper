// SPDX-License-Identifier: AGPL-3.0-or-later
// Another tool's board from the list page (app/src/boards.ts, convert.worker.ts; server/src/convert.ts),
// with the document server (data dir) and headless Chromium, on KiCad's own importer test data.
//   C1  the list page and a KiCad upload never request the importer module
//   C2  an Altium board chosen: "Convert to KiCad" with "In this browser" checked; converted in a
//       worker of the page (the module requested), only /api/boards posted to, the board opens
//   C3  "On the server" (chosen by the keyboard, remembered after a reload): /api/convert, no module in
//       the page; both boards download the same but for their UUIDs (compared by the caller)
//   C4  an Eagle and a PADS board by each way: the same, and KiCad's notes listed before opening if any
//   C5  a file no importer reads: KiCad's message in the page, in each way, and nothing is added
//   C6  phone width (390 px): the choice fits, no horizontal scroll; nor on the home page at 320 px, header and all
//
//   node convert.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist>
//                    --data <qa/data/pcbnew/plugins> --out <dir>
import { spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { TEST_ORG, signedIn, withTestAccount } from "../../server/test/test-org.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const { unzipSync } = createRequire(opt("server"))("fflate");
const data = opt("data");
const port = Number(opt("port", "8783"));
const base = `http://127.0.0.1:${port}`;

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

const results = { checks: [], boards: {} };
let failed = 0;
const check = (name, ok, detail = "") => {
  results.checks.push({ name, ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

const browser = await chromium.launch({ args: ["--enable-features=SharedArrayBuffer"] });
const context = await browser.newContext(signedIn());
const pageErrors = [];

async function listPage(viewport) {
  const page = await context.newPage();
  if (viewport) await page.setViewportSize(viewport);
  const requests = [];
  page.on("request", (r) => requests.push(`${r.method()} ${new URL(r.url()).pathname}`));
  // the converter's worker's requests
  page.on("worker", (w) => w.on("console", (m) => m.type() === "error" && pageErrors.push(`worker: ${m.text()}`)));
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  await page.goto(`${base}/new`, { waitUntil: "load" });
  return { page, requests };
}

const moduleRequested = (requests) => requests.some((r) => r.includes("kicad-web-import"));
const posted = (requests) => requests.filter((r) => r.startsWith("POST ")).map((r) => r.slice(5));
const boardCount = async () => (await (await fetch(`${base}/api/boards`)).json()).length;

/** Submit and wait for the board's page, or the notes, or a failure. */
async function submit(page) {
  await page.click("#submit");
  const outcome = await page
    .waitForFunction(
      () => {
        // (The upload is at /new; a board's page is its repo's, /<org>/<repo>)
        if (location.pathname !== "/new") return { url: location.pathname };
        const result = document.getElementById("convert-result");
        if (result && !result.hidden) return { url: result.querySelector("a").getAttribute("href"), notes: result.innerText };
        const status = document.getElementById("upload-status")?.textContent ?? "";
        if (status.startsWith("Conversion failed")) return { error: status };
        return null;
      },
      null,
      { timeout: 600000 },
    )
    .then((h) => h.jsonValue());
  return outcome;
}

async function convert(file, where) {
  const { page, requests } = await listPage();
  await page.click(`#into [data-org="${TEST_ORG}"]`);
  await page.setInputFiles("#files", join(data, file));
  if (where === "server") await page.click('#convert-where button[data-where="server"]');
  else await page.click('#convert-where button[data-where="browser"]');
  const t0 = Date.now();
  const outcome = await submit(page);
  const ms = Date.now() - t0;
  // A board alone: its repo's only document
  const id = outcome.url ? (await (await fetch(`${base}/api/repos${outcome.url}`)).json()).boards?.[0]?.id : undefined;
  let board = null;
  if (id) {
    const res = await fetch(`${base}/api/boards/${id}/download?format=native`);
    board = Buffer.from(await res.arrayBuffer());
  }
  await page.close();
  return { outcome, requests, id, board, ms };
}

try {
  // C1
  {
    const { page, requests } = await listPage();
    await page.click(`#into [data-org="${TEST_ORG}"]`);
    await page.setInputFiles("#files", join(data, "../../../../demos/ecc83/ecc83-pp.kicad_pcb"));
    check("C1 the choice is not shown for a KiCad board", await page.isHidden("#convert"));
    await page.click("#submit");
    await page.waitForURL((u) => u.pathname.startsWith(`/${TEST_ORG}/`), { timeout: 120000 });
    check("C1 no importer module for the list page or a KiCad upload", !moduleRequested(requests), requests.filter((r) => r.includes("core/")).join(", "));
    await page.close();
  }

  const files = [
    ["altium", "altium/HiFive/HiFive1.B01.PcbDoc"],
    ["eagle", "eagle/test_eagle_23016/test_eagle.brd"],
    ["pads", "pads/ClaySight_MK1/ClaySight_MK1.asc"],
    // has custom rules (a .kicad_dru), which the board keeps
    ["easyedapro", "easyedapro/ProProject_LS2K0300Core_2025-11-14.epro2"],
  ];

  // C2: the choice's default
  {
    const { page } = await listPage();
    await page.click(`#into [data-org="${TEST_ORG}"]`);
    await page.setInputFiles("#files", join(data, files[0][1]));
    check("C2 the choice is shown, In this browser checked",
      (await page.isVisible("#convert")) && (await page.getAttribute('#convert-where button[data-where="browser"]', "aria-checked")) === "true");
    check("C2 the button says Convert and open", (await page.textContent("#submit")) === "Convert and open");
    await page.screenshot({ path: join(out, "choice.png") });
    await page.close();
  }

  // C3: remembered, and by keyboard
  {
    const { page } = await listPage();
    await page.click(`#into [data-org="${TEST_ORG}"]`);
    await page.setInputFiles("#files", join(data, files[0][1]));
    await page.focus('#convert-where button[data-where="browser"]');
    await page.keyboard.press("ArrowRight");
    check("C3 the arrow keys choose On the server",
      (await page.getAttribute('#convert-where button[data-where="server"]', "aria-checked")) === "true");
    await page.reload();
    await page.click(`#into [data-org="${TEST_ORG}"]`);
    await page.setInputFiles("#files", join(data, files[0][1]));
    check("C3 the choice is remembered after a reload",
      (await page.getAttribute('#convert-where button[data-where="server"]', "aria-checked")) === "true");
    await page.close();
  }

  // C2-C4: each file each way
  for (const [name, file] of files) {
    for (const where of ["browser", "server"]) {
      const r = await convert(file, where);
      check(`C4 ${name} ${where}: converted and added`, !!r.board, r.outcome.error ?? `${r.ms} ms${r.outcome.notes ? ", with notes" : ""}`);
      if (where === "browser") {
        check(`C2 ${name}: the importer module ran in the page`, moduleRequested(r.requests));
        check(`C2 ${name}: only the converted board was uploaded`, posted(r.requests).join() === "/api/boards", posted(r.requests).join());
      } else {
        check(`C3 ${name}: the server converted, no module in the page`, !moduleRequested(r.requests) && posted(r.requests).join() === "/api/convert",
          posted(r.requests).join());
      }
      if (r.board) {
        await writeFile(join(out, `${name}-${where}.kicad_pcb`), r.board);
        results.boards[`${name}-${where}`] = { ms: r.ms, notes: r.outcome.notes ?? null };
        if (name === "easyedapro") {
          const res = await fetch(`${base}/api/boards/${r.id}/project-file?format=native`);
          const zip = res.ok ? unzipSync(new Uint8Array(await res.arrayBuffer())) : {};
          const dru = Object.entries(zip).find(([n]) => n.endsWith(".kicad_dru"));
          check(`C4 ${name} ${where}: the board has the imported custom rules`,
            !!dru && new TextDecoder().decode(dru[1]).includes("EasyEDA safe spacing"), `${res.status} ${Object.keys(zip).join(", ")}`);
        }
      }
    }
  }

  // C5: a file no importer reads
  for (const where of ["browser", "server"]) {
    const before = await boardCount();
    const r = await convert("fakeboard.brd", where);
    check(`C5 ${where}: KiCad's message naming the file, nothing added`,
      !!r.outcome.error?.includes("'fakeboard.brd'") && (await boardCount()) === before, r.outcome.error ?? JSON.stringify(r.outcome));
  }

  // C6
  {
    const { page } = await listPage({ width: 390, height: 800 });
    await page.click(`#into [data-org="${TEST_ORG}"]`);
    await page.setInputFiles("#files", join(data, files[0][1]));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    const box = await page.locator("#convert-where").boundingBox();
    check("C6 phone width: the choice fits", overflow <= 0 && box && box.x + box.width <= 390, `overflow ${overflow}`);
    await page.screenshot({ path: join(out, "choice-phone.png") });
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(base, { waitUntil: "networkidle" });
    const home = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - window.innerWidth, account: document.querySelector(".account-button").getBoundingClientRect().right }));
    check("C6 a small phone: the whole header fits", home.over <= 0 && home.account <= 320, JSON.stringify(home));
    await page.close();
  }

  const health = await (await fetch(`${base}/health`)).json();
  check("health says the server converts", health.convert === true);
  check("no page errors", pageErrors.length === 0, pageErrors.join("; "));
} catch (e) {
  check("run", false, String(e?.stack ?? e));
} finally {
  await browser.close();
  server.kill("SIGTERM");
  await writeFile(join(out, "results.json"), JSON.stringify(results, null, 2));
  await writeFile(join(out, "server.log"), serverLog.join(""));
}
console.log(`${results.checks.length - failed}/${results.checks.length} checks passed`);
process.exit(failed ? 1 : 0);
