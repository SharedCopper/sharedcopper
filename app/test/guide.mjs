// SPDX-License-Identifier: AGPL-3.0-or-later
// The user guide and contextual help in the real app (plans/app-docs.md): the server with the built app in
// headless Chromium (Playwright image). Nothing opens on any screen.
//   G1  /docs: the guide's index, its page list, no console errors
//   G2  /docs/<page>#<anchor>: the page, its heading, scrolled to it
//   G3  /docs/<missing>: the not-found page
//   G4  /docs at phone width (390 px): no horizontal scroll
//   G5  /docs in dark mode: renders (screenshot)
//   G6  the editor: ? opens the keyboard shortcuts (board first), the Schematic option switches tables, Esc closes;
//       the toolbar's help button opens it too; ? typed in a text field doesn't
//   G7  the editor's help links (History, MCAD) point into the guide
//
//   node guide.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --board <pcb> --out <dir>
import { spawn } from "node:child_process";
import { mkdir, writeFile, copyFile } from "node:fs/promises";
import { join, basename } from "node:path";
import { createRequire } from "node:module";
import { passed } from "./step-passed.mjs";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const board = opt("board");
const port = Number(opt("port", "8771"));
await mkdir(out, { recursive: true });
const docDir = join(out, "doc");
await mkdir(docDir, { recursive: true });
const stem = basename(board, ".kicad_pcb");
await copyFile(board, join(docDir, `${stem}.kicad_pcb`));

const server = spawn(
  process.execPath,
  [opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port),
    "--journal", join(out, "journal"), "--doc", `demo=${join(docDir, `${stem}.kicad_pcb`)}`],
  { stdio: ["ignore", "pipe", "pipe"] },
);
const serverLog = [];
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

const result = { steps: [] };
const step = (s) => {
  const ok = passed(s);
  result.steps.push({ ...s, ok });
  console.error(`${ok ? "ok  " : "FAIL"} ${s.name}${ok ? "" : " " + JSON.stringify(s).slice(0, 800)}`);
};
const browser = await chromium.launch({ headless: true });
result.browser = `chromium ${browser.version()}`;

async function open(path, ctxOpts = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1, ...ctxOpts });
  const page = await context.newPage();
  const errors = [];
  // (a failed request is reported by its URL below; /api/me's 404 is how a server without accounts says so)
  page.on("console", (m) => m.type() === "error" && !m.text().startsWith("Failed to load resource") && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("response", (r) => r.status() >= 400 && new URL(r.url()).pathname !== "/api/me" && errors.push(`${r.status()} ${r.url()}`));
  const res = await page.goto(`${base}${path}`);
  return { context, page, errors, status: res?.status() };
}

try {
  // G1
  {
    const { context, page, errors, status } = await open("/docs");
    await page.waitForSelector("main[aria-busy=false]");
    const s = await page.evaluate(() => ({
      title: document.title,
      h1: document.querySelector("article h1")?.textContent,
      nav: [...document.querySelectorAll("#docs-nav a")].map((a) => [a.textContent, a.getAttribute("href"), a.getAttribute("aria-current")]),
      links: document.querySelectorAll("article a[href^='/docs/']").length,
    }));
    await page.screenshot({ path: join(out, "g1-index.png"), fullPage: true });
    step({ name: "G1 /docs", ok: status === 200 && !!s.h1 && s.nav.length >= 9 && s.nav[0][0] === "Getting started" && s.nav[0][2] === "page" && s.links > 0 && !errors.length, status, ...s, errors });
    await context.close();
  }
  // G2
  {
    const { context, page, errors, status } = await open("/docs/board-editor#routing-tracks");
    await page.waitForSelector("main[aria-busy=false]");
    const s = await page.evaluate(() => {
      const h = document.getElementById("routing-tracks");
      return { title: document.title, heading: h?.textContent, top: h ? Math.round(h.getBoundingClientRect().top) : null, current: document.querySelector("#docs-nav a[aria-current=page]")?.getAttribute("href") };
    });
    step({ name: "G2 a section", ok: status === 200 && s.heading === "Routing tracks" && s.top !== null && s.top < 200 && s.current === "/docs/board-editor" && !errors.length, status, ...s, errors });
    await context.close();
  }
  // G3
  {
    const { context, page, status } = await open("/docs/no-such-page");
    await page.waitForSelector("main[aria-busy=false]");
    const h1 = await page.textContent("main h1");
    step({ name: "G3 not found", ok: status === 200 && h1 === "Page not found", status, h1 });
    await context.close();
  }
  // G4
  {
    const { context, page } = await open("/docs/shortcuts", { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    await page.waitForSelector("main[aria-busy=false]");
    const s = await page.evaluate(() => ({ scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth }));
    await page.screenshot({ path: join(out, "g4-phone.png"), fullPage: false });
    step({ name: "G4 phone width", ok: s.scrollW <= s.clientW, ...s });
    await context.close();
  }
  // G5
  {
    const { context, page, errors } = await open("/docs/history", { colorScheme: "dark" });
    await page.waitForSelector("main[aria-busy=false]");
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await page.screenshot({ path: join(out, "g5-dark.png"), fullPage: false });
    step({ name: "G5 dark mode", ok: bg !== "rgb(241, 243, 246)" && !errors.length, bg, errors });
    await context.close();
  }
  // G6, G7
  {
    const { context, page, errors } = await open("/?doc=demo&name=Alice");
    await page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 120000 });
    await page.mouse.move(640, 430);
    await page.keyboard.press("?");
    await page.waitForSelector("#shortcuts-dialog[open]", { timeout: 5000 });
    const read = () =>
      page.evaluate(() => ({
        title: document.querySelector("#shortcuts-title")?.textContent,
        checked: document.querySelector("#shortcuts-dialog [role=radio][aria-checked=true]")?.textContent,
        rows: document.querySelectorAll("#shortcuts-dialog .shortcuts-body > div:not(.segmented) dt").length,
        everywhere: document.querySelector(".shortcut-everywhere")?.textContent,
        kbd: document.querySelectorAll("#shortcuts-dialog kbd").length,
      }));
    const board = await read();
    await page.screenshot({ path: join(out, "g6-overlay.png") });
    await page.click('#shortcuts-dialog [role=radio]:text-is("Schematic")');
    const sch = await read();
    await page.keyboard.press("Escape");
    const closed = await page.evaluate(() => !document.querySelector("#shortcuts-dialog").open);
    await page.click("#help-btn");
    const viaButton = await page.evaluate(() => document.querySelector("#shortcuts-dialog").open);
    await page.keyboard.press("Escape");
    // ? in a text field is a character
    const typed = await page.evaluate(() => {
      const i = document.createElement("input");
      i.id = "guide-probe";
      document.body.append(i);
      i.focus();
      return true;
    });
    await page.keyboard.press("?");
    const notInField = await page.evaluate(() => !document.querySelector("#shortcuts-dialog").open && document.getElementById("guide-probe").value === "?");
    // (the editor's own console, the core's wx asserts and a server without accounts' session check, isn't this
    // test's: only uncaught exceptions fail it)
    const thrown = errors.filter((e) => e.startsWith("pageerror"));
    step({
      name: "G6 shortcuts overlay",
      ok: board.title === "Keyboard Shortcuts" && board.checked === "Board" && board.rows > 10 && board.everywhere === "Everywhere" && board.kbd > 10 &&
        sch.checked === "Schematic" && sch.rows > 10 && closed && viaButton && typed && notInField && !thrown.length,
      board, sch, closed, viaButton, notInField, thrown,
    });
    const links = await page.evaluate(() => [...document.querySelectorAll("a.help-btn")].map((a) => [a.getAttribute("href"), a.target, a.getAttribute("aria-label")]));
    step({ name: "G7 help links", ok: links.some(([h]) => h === "/docs/history") && links.every(([h, t]) => h.startsWith("/docs") && t === "_blank"), links });
    await context.close();
  }
} catch (e) {
  step({ name: "error", ok: false, error: String(e?.stack ?? e) });
} finally {
  await browser.close();
  server.kill();
  result.ok = result.steps.every((s) => s.ok);
  await writeFile(join(out, "results.json"), JSON.stringify(result, null, 2));
  await writeFile(join(out, "server.log"), serverLog.join(""));
  process.exit(result.ok ? 0 : 1);
}
