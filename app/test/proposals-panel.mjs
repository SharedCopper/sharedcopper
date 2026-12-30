// SPDX-License-Identifier: AGPL-3.0-or-later
// The agent proposals panel test (plans/mcp-agents.md step 5d). Runs in the Playwright image on the build host,
// headless; nothing opens on any screen. Starts the document server with a data dir, uploads a board, opens it in
// two browser contexts ("Alice" and "Bob", editors) and:
//   - an agent (Test's API token, over /api/mcp as an MCP client would) proposes moving a footprint, with a note:
//     both pages show the toolbar badge, the section, and the card (author, note, summary); nothing moved
//   - Preview shows History's bar with "Accept for everyone"; Exit preview returns
//   - Alice accepts: one version on the server, the footprint moved on both pages, the badges go, Bob is told
//   - a second proposal: Alice's Reject… asks inline for a reason; the agent reads it (list_proposals)
//   - phone width: the badge scrolls the dock to the card, no sideways scroll
// Writes results.json and screenshots to --out.
//
//   node proposals-panel.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --board <pcb>
//                            --out <dir> [--port 8797]
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { createRequire } from "node:module";
import { LOG_FLAGS } from "./webgpu-flags.mjs";
import { TEST_ORG, signedIn, testSession, withTestAccount } from "../../server/test/test-org.ts";
import { passed } from "./step-passed.mjs";

const { chromium } = createRequire(process.env.PLAYWRIGHT_DIR || "/opt/pw/")("playwright");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const out = opt("out");
const boardPath = opt("board");
const port = Number(opt("port", "8797"));
await mkdir(out, { recursive: true });
const dataDir = join(out, "data");

const serverLog = [];
const server = spawn(
  process.execPath,
  withTestAccount([opt("server"), "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", dataDir]),
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SHAREDCOPPER_REVISION: "proposals-panel-test" } },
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

const form = new FormData();
form.set("pcb", new Blob([await readFile(boardPath)]), basename(boardPath));
const proPath = boardPath.replace(/\.kicad_pcb$/, ".kicad_pro");
if (existsSync(proPath)) form.set("pro", new Blob([await readFile(proPath)]), basename(proPath));
form.set("org", TEST_ORG);
const up = await fetch(`${base}/api/boards`, { method: "POST", body: form });
if (!up.ok) throw new Error(`upload failed: ${up.status} ${await up.text()}`);
const { id, url: boardUrl } = await up.json();

// The agent: Test's API token on the MCP endpoint (stateless: a tools/call per POST, as a client sends after its
// initialize)
const agentToken = testSession("Test").token;
let rpcId = 0;
async function tool(name, args) {
  const res = await fetch(`${base}/api/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${agentToken}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = await res.json();
  if (!res.ok || body.error || body.result?.isError) throw new Error(`${name}: ${res.status} ${JSON.stringify(body.error ?? body.result?.content)}`);
  return body.result.structuredContent;
}

const result = { board: basename(boardPath), id, steps: [] };
const browser = await chromium.launch({ headless: true, args: [...LOG_FLAGS] });
result.browser = `chromium ${browser.version()}`;

async function openClient(name, viewport = { width: 1280, height: 860 }, extra = {}) {
  const context = await browser.newContext(signedIn({ viewport, deviceScaleFactor: 1, timezoneId: "America/Los_Angeles", ...extra }, name));
  const page = await context.newPage();
  const logs = [];
  page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  // (the full core: the board-only one isn't built on every host)
  await page.goto(`${base}${boardUrl}?core=full`);
  await page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 120000 });
  return { name, page, logs, context };
}
const A = await openClient("Alice");
const B = await openClient("Bob");

const ev = (c, fn, arg) => c.page.evaluate(fn, arg);
const step = (s) => {
  result.steps.push(s);
  console.error(`${s.ok === false ? "FAIL" : "ok  "} ${s.name}${s.note ? ` (${s.note})` : ""}`);
};
const shot = (c, name, selector) => (selector ? c.page.locator(selector).screenshot({ path: join(out, `${name}.png`) }) : c.page.screenshot({ path: join(out, `${name}.png`) }));
async function waitIn(c, fn, arg, timeout = 60000) {
  const t = Date.now();
  while (!(await c.page.evaluate(fn, arg))) {
    if (Date.now() - t > timeout) throw new Error(`timed out in ${c.name} waiting for ${String(fn).slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  return Date.now() - t;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const serverSeq = async () => (await (await fetch(`${base}/api/boards/${id}`)).json()).seq;
const footprint = (c, kiid) => ev(c, (k) => window.sharedcopper.collab.list("FOOTPRINT").then((l) => l.find((f) => f.kiid === k)), kiid);
const mm = 1_000_000;
const cardShown = () => !!document.querySelector("#proposals-body .proposal-card") && !document.getElementById("proposals").hidden && !document.getElementById("proposals-panel").hidden;
const noCard = () => !document.querySelector("#proposals-body .proposal-card") && document.getElementById("proposals").hidden;

try {
  const fps = (await ev(A, () => window.sharedcopper.collab.list("FOOTPRINT"))).filter((f) => !f.locked);
  const [f1, f2] = fps;
  const before = await footprint(A, f1.kiid);
  const seq0 = await serverSeq();

  // ---- 1. the agent proposes; both pages show it
  const p1 = await tool("move_items", { board: id, items: [f1.kiid], dxMm: 2, propose: true, note: "Room for the USB connector" });
  for (const c of [A, B]) await waitIn(c, cardShown);
  const card = await ev(A, () => ({
    author: document.querySelector("#proposals-body .proposal-author")?.textContent,
    note: document.querySelector("#proposals-body .proposal-note")?.textContent,
    summary: document.querySelector("#proposals-body .proposal-summary")?.textContent,
    badge: document.querySelector("#proposals .drc-badge")?.textContent,
    count: document.querySelector("#proposals-panel .proposals-count")?.textContent,
  }));
  const still = await footprint(B, f1.kiid);
  step({
    name: "an agent's proposal: the badge, the section and its card on both pages; nothing moved",
    ok: !!p1.proposal && / · Test$/.test(card.author ?? "") && card.note === "“Room for the USB connector”" && card.summary === "Moved 1 footprint · 1 item" && card.badge === "1" && card.count === "1" && still.x === before.x && (await serverSeq()) === seq0,
    note: JSON.stringify(card),
  });
  await shot(A, "card", "#proposals-panel");
  await shot(A, "desktop");

  // ---- 2. Preview, Exit preview
  await A.page.locator("#proposals-body .proposal-card button", { hasText: /^Preview$/ }).click();
  await waitIn(A, () => window.sharedcopper.collab.history.showingExternal && window.sharedcopper.collab.history.planView?.plan && !document.querySelector(".history-bar").hidden);
  const bar = await ev(A, () => document.querySelector(".history-bar").innerText.replace(/\s+/g, " "));
  await shot(A, "preview");
  const exit = await ev(A, () => {
    const b = [...document.querySelectorAll("#proposals-body .proposal-card button")].find((x) => x.textContent === "Exit preview");
    return { text: b?.textContent, pressed: b?.getAttribute("aria-pressed") };
  });
  step({ name: "Preview: History's bar, Accept for everyone; the card's button says Exit preview", ok: /Previewing .* · Test's proposal/.test(bar) && bar.includes("Accept for everyone") && exit.pressed === "true", note: `${bar} ${JSON.stringify(exit)}` });
  await A.page.locator("#proposals-body .proposal-card button", { hasText: /^Exit preview$/ }).click();
  await waitIn(A, () => !window.sharedcopper.collab.history.active && document.querySelector(".history-bar").hidden);

  // ---- 3. Accept: one version, moved everywhere, the badge goes, Bob told
  await A.page.locator("#proposals-body .proposal-card button", { hasText: /^Accept$/ }).click();
  for (const c of [A, B]) await waitIn(c, noCard);
  await waitIn(B, ([k, x]) => window.sharedcopper.collab.list("FOOTPRINT").then((l) => l.find((f) => f.kiid === k).x === x), [f1.kiid, before.x + 2 * mm]);
  const answered = (await (await fetch(`${base}/api/boards/${id}/proposals`)).json()).find((p) => p.id === p1.proposal);
  const bobStatus = await ev(B, () => document.getElementById("status").textContent);
  const aliceStatus = await ev(A, () => document.getElementById("status").textContent);
  step({
    name: "Accept: one version, the footprint moved on both pages, the badge gone, Bob told",
    ok: answered?.status === "accepted" && answered.decided?.by === "Alice" && (await serverSeq()) === seq0 + 1 && /^Someone accepted the proposal from .* · Test\.$/.test(bobStatus) && /^Accepted the proposal from/.test(aliceStatus),
    note: JSON.stringify({ decided: answered?.decided, bobStatus, aliceStatus }),
  });

  // ---- 4. phone width: the badge scrolls the dock to the card
  const p2 = await tool("flip_items", { board: id, items: [f2.kiid], propose: true });
  const P = await openClient("Carol", { width: 390, height: 844 }, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await waitIn(P, cardShown);
  await P.page.locator("#proposals").click();
  await sleep(300);
  const phone = await ev(P, () => {
    const card = document.querySelector("#proposals-body .proposal-card").getBoundingClientRect();
    const dock = document.getElementById("right-dock").getBoundingClientRect();
    const head = document.querySelector("#proposals-panel .dock-head").getBoundingClientRect();
    return {
      width: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
      cardShown: card.height > 60 && card.top >= dock.top && card.bottom <= dock.bottom,
      headShown: head.top >= dock.top - 1 && head.bottom <= dock.bottom,
    };
  });
  await shot(P, "phone");
  await shot(P, "phone-panel", "#right-dock");
  step({ name: "phone width: the badge scrolls the dock to the section (heading and whole card shown), no sideways scroll", ok: phone.scroll <= phone.width && phone.cardShown && phone.headShown, note: JSON.stringify(phone) });
  await P.context.close();

  // ---- 5. Reject with a reason, inline
  for (const c of [A, B]) await waitIn(c, cardShown);
  await A.page.locator("#proposals-body .proposal-card button", { hasText: /^Reject…$/ }).click();
  const asked = await ev(A, () => ({ summary: document.querySelector("#proposals-body .proposal-summary")?.textContent, q: document.querySelector("#proposals-body .proposal-question")?.textContent, focused: document.activeElement?.classList.contains("proposal-reason") }));
  await A.page.keyboard.type("Keep it on the top side");
  await shot(A, "reject", "#proposals-panel");
  await A.page.locator("#proposals-body .proposal-card .danger-btn", { hasText: /^Reject$/ }).click();
  for (const c of [A, B]) await waitIn(c, noCard);
  const listed = (await tool("list_proposals", { board: id })).proposals.find((p) => p.id === p2.proposal);
  step({
    name: "Reject… asks inline, the reason field focused; the agent reads the reason",
    ok: asked.summary === "Flipped 1 footprint · 1 item" && /^Reject the proposal from .* · Test\?$/.test(asked.q ?? "") && asked.focused && listed?.status === "rejected" && listed.decided?.reason === "Keep it on the top side" && listed.decided.by === "Alice" && (await serverSeq()) === seq0 + 1,
    note: JSON.stringify({ asked, decided: listed?.decided }),
  });
} catch (e) {
  result.error = String(e?.stack ?? e);
  console.error(`FAIL ${result.error}`);
  for (const c of [A, B]) await shot(c, `error-${c.name}`).catch(() => {});
}

for (const c of [A, B]) {
  result[`console${c.name}`] = c.logs.filter((l) => /error|warn/i.test(l)).slice(-20);
}
result.serverLog = serverLog.join("").split("\n").slice(-40);
result.ok = !result.error && result.steps.every((s) => passed(s));
await writeFile(join(out, "results.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ok: result.ok, error: result.error, steps: result.steps.map((s) => [s.name, passed(s)]) }));
await browser.close();
server.kill("SIGTERM");
process.exit(result.ok ? 0 : 1);
