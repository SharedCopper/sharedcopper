// SPDX-License-Identifier: AGPL-3.0-or-later
// An agent's edits over MCP, seen in an open editor page (plans/mcp-agents.md step 7). Runs in the Playwright image
// on the build host, headless; nothing opens on any screen. Starts the document server with a data dir, uploads a
// board, opens it in a page signed in as Alice (an editor) with History open, and connects MCP's own client
// (@modelcontextprotocol/client, Streamable HTTP) with Test's API token, as an agent would:
//   L1 a live move_items: the page's board moves the footprint and redraws; History's newest row is the agent's
//   L2 a live set_fields: the footprint's value in the page; History's newest row is the agent's
//   L3 a proposal (move_items, propose: true, with a note): the page's Proposals panel shows it, nothing moved
//   L4 Alice accepts it in the panel: the footprint moved in the page; History's newest row is
//      "<agent> (accepted by Alice)"; the agent's list_proposals says accepted
// server/test/mcp-test.ts checks the same tools against a watcher's WebSocket; this checks the page.
// Writes results.json and screenshots to --out.
//
//   node mcp-live.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --board <pcb>
//                     --out <dir> [--port 8798]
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
const serverMain = opt("server");
const port = Number(opt("port", "8798"));
await mkdir(out, { recursive: true });
const dataDir = join(out, "data");
// MCP's client, from the server's dependencies
const { Client, StreamableHTTPClientTransport } = createRequire(serverMain)("@modelcontextprotocol/client");

const base = `http://127.0.0.1:${port}`;
const serverLog = [];
const server = spawn(
  process.execPath,
  withTestAccount([serverMain, "--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", dataDir]),
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SHAREDCOPPER_REVISION: "mcp-live-test", PUBLIC_URL: base } },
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

const form = new FormData();
form.set("pcb", new Blob([await readFile(boardPath)]), basename(boardPath));
const proPath = boardPath.replace(/\.kicad_pcb$/, ".kicad_pro");
if (existsSync(proPath)) form.set("pro", new Blob([await readFile(proPath)]), basename(proPath));
form.set("org", TEST_ORG);
const up = await fetch(`${base}/api/boards`, { method: "POST", body: form });
if (!up.ok) throw new Error(`upload failed: ${up.status} ${await up.text()}`);
const { id, url: boardUrl } = await up.json();

// The agent: MCP's client with Test's API token
const agent = new Client({ name: "mcp-live-test", version: "1" });
await agent.connect(new StreamableHTTPClientTransport(new URL(`${base}/api/mcp`), { requestInit: { headers: { authorization: `Bearer ${testSession("Test").token}` } } }));
async function tool(name, toolArgs) {
  const r = await agent.callTool({ name, arguments: toolArgs });
  if (r.isError) throw new Error(`${name}: ${r.content?.map((c) => c.text ?? "").join("")}`);
  return r.structuredContent;
}

const result = { board: basename(boardPath), id, steps: [] };
const browser = await chromium.launch({ headless: true, args: [...LOG_FLAGS] });
result.browser = `chromium ${browser.version()}`;

const context = await browser.newContext(signedIn({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1, timezoneId: "America/Los_Angeles" }, "Alice"));
const page = await context.newPage();
const logs = [];
page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
// (the full core: the board-only one isn't built on every host)
await page.goto(`${base}${boardUrl}?core=full`);
await page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 120000 });

const ev = (fn, arg) => page.evaluate(fn, arg);
const step = (s) => {
  result.steps.push(s);
  console.error(`${s.ok === false ? "FAIL" : "ok  "} ${s.name}${s.note ? ` (${s.note})` : ""}`);
};
const shot = (name, selector) => (selector ? page.locator(selector).screenshot({ path: join(out, `${name}.png`) }) : page.screenshot({ path: join(out, `${name}.png`) }));
async function waitIn(fn, arg, timeout = 60000) {
  const t = Date.now();
  while (!(await page.evaluate(fn, arg))) {
    if (Date.now() - t > timeout) throw new Error(`timed out waiting for ${String(fn).slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
  return Date.now() - t;
}
const serverSeq = async () => (await (await fetch(`${base}/api/boards/${id}`)).json()).seq;
const info = (kiid) => ev((k) => window.sharedcopper.collab.info(k), kiid);
/** History's newest row, once it is version @a seq: its author and text as the panel shows them. */
async function newestRow(seq) {
  await waitIn((s) => Number(document.querySelector("#history-body .history-row")?.dataset.seq) >= s, seq);
  return ev(() => {
    const row = document.querySelector("#history-body .history-row");
    return { seq: Number(row.dataset.seq), author: row.querySelector(".history-author")?.textContent, text: row.innerText.replace(/\s+/g, " ") };
  });
}
const mm = 1_000_000;
const cardShown = () => !!document.querySelector("#proposals-body .proposal-card") && !document.getElementById("proposals-panel").hidden;
const noCard = () => !document.querySelector("#proposals-body .proposal-card") && document.getElementById("proposals").hidden;

try {
  await page.click("#history-panel .panel-toggle");
  await waitIn(() => document.querySelectorAll("#history-body .history-row").length >= 1);
  const fps = (await ev(() => window.sharedcopper.collab.list("FOOTPRINT"))).filter((f) => !f.locked);
  const [f1, f2, f3] = fps;
  const seq0 = await serverSeq();
  await shot("before");

  // ---- L1: a live move
  const before1 = await info(f1.kiid);
  const drawn0 = await ev(() => window.sharedcopper.collab.shownBoardHash());
  const t1 = Date.now();
  const moved = await tool("move_items", { board: id, items: [f1.kiid], dxMm: 3, note: "Clear of the mounting hole" });
  await waitIn(([k, x]) => window.sharedcopper.collab.info(k).then((i) => i?.x === x), [f1.kiid, before1.x + 3 * mm]);
  const ms1 = Date.now() - t1;
  const drawn1 = await ev(() => window.sharedcopper.collab.shownBoardHash());
  const row1 = await newestRow(seq0 + 1);
  step({
    name: "L1 a live move_items: the footprint moves in the page and the board redraws; History's newest row is the agent's",
    ok: moved?.applied === true && moved.seq === seq0 + 1 && drawn1 !== drawn0 && / · Test$/.test(row1.author ?? "") && /Moved 1 footprint/.test(row1.text),
    note: JSON.stringify({ ms: ms1, row: row1 }),
  });
  await shot("live-move");

  // ---- L2: a live field change
  const t2 = Date.now();
  const fielded = await tool("set_fields", { board: id, changes: [{ footprint: f2.kiid, fields: { Value: "AGENT-1" } }] });
  await waitIn((k) => window.sharedcopper.collab.info(k).then((i) => i?.value === "AGENT-1"), f2.kiid);
  const ms2 = Date.now() - t2;
  const row2 = await newestRow(fielded.seq);
  step({
    name: "L2 a live set_fields: the footprint's value in the page; History's newest row is the agent's",
    ok: fielded?.applied === true && fielded.seq > moved.seq && row2.author === row1.author,
    note: JSON.stringify({ ms: ms2, row: row2 }),
  });
  await shot("history-live", "#history-panel");

  // ---- L3: a proposal, shown in the page's Proposals panel; nothing moved
  const before3 = await info(f3.kiid);
  const proposed = await tool("move_items", { board: id, items: [f3.kiid], dyMm: 2, propose: true, note: "Shorter trace to U1" });
  const ms3 = await waitIn(cardShown);
  const card = await ev(() => ({
    author: document.querySelector("#proposals-body .proposal-author")?.textContent,
    note: document.querySelector("#proposals-body .proposal-note")?.textContent,
    summary: document.querySelector("#proposals-body .proposal-summary")?.textContent,
  }));
  const still = await info(f3.kiid);
  step({
    name: "L3 a proposal: the page's Proposals panel shows the agent's card; nothing moved",
    ok: !!proposed?.proposal && proposed.status === "pending" && card.author === row1.author && card.note === "“Shorter trace to U1”" && /^Moved 1 footprint/.test(card.summary ?? "") && still.y === before3.y && (await serverSeq()) === seq0 + 2,
    note: JSON.stringify({ ms: ms3, card }),
  });
  await shot("proposal", "#proposals-panel");

  // ---- L4: Alice accepts it in the panel
  await page.locator("#proposals-body .proposal-card button", { hasText: /^Accept$/ }).click();
  await waitIn(noCard);
  await waitIn(([k, y]) => window.sharedcopper.collab.info(k).then((i) => i?.y === y), [f3.kiid, before3.y + 2 * mm]);
  const row4 = await newestRow(seq0 + 3);
  const listed = (await tool("list_proposals", { board: id })).proposals.find((p) => p.id === proposed.proposal);
  step({
    name: "L4 accepted in the panel: the footprint moves in the page; History's newest row is the agent's, accepted by Alice; the agent sees it accepted",
    ok: row4.author === `${row1.author} (accepted by Alice)` && listed?.status === "accepted" && listed.decided?.by === "Alice",
    note: JSON.stringify({ row: row4, decided: listed?.decided }),
  });
  await shot("accepted");
  await shot("history-accepted", "#history-panel");
} catch (e) {
  result.error = String(e?.stack ?? e);
  console.error(`FAIL ${result.error}`);
  await shot("error").catch(() => {});
}

result.console = logs.filter((l) => /error|warn/i.test(l)).slice(-20);
result.serverLog = serverLog.join("").split("\n").slice(-40);
result.ok = !result.error && result.steps.length === 4 && result.steps.every((s) => passed(s));
await writeFile(join(out, "results.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ok: result.ok, error: result.error, steps: result.steps.map((s) => [s.name, passed(s)]) }));
await agent.close();
await browser.close();
server.kill("SIGTERM");
process.exit(result.ok ? 0 : 1);
