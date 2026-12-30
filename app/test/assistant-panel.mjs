// SPDX-License-Identifier: AGPL-3.0-or-later
// The Assistant panel test (plans/ai-allowance.md step 4). Runs in the Playwright image on the build host, headless;
// nothing opens on any screen, and no paid model calls: the server's Anthropic backend talks to a stand-in Messages
// API in this process (ANTHROPIC_BASE_URL) that answers from a script. Starts the document server with a data dir,
// AI on and 5 credits of 1 cent, uploads a board, opens it as "Alice" and:
//   - the Assistant section is there (collapsed), and opens on the allowance and the starter questions
//   - a starter question: the stand-in asks for run_drc, the server runs it on the real board (the tool's answer
//     goes back to the model), and the answer streams in, Markdown shown as headings and lists; what it cost, and
//     the allowance after it
//   - what the server sent: the design named in the first message, the review tools, adaptive thinking, effort,
//     caching, the fallback beta, the user
//   - the allowance used up: the question box says when it's back; the server refuses before any model call
//   - New chat clears the log; phone width: no sideways scroll
//   - an account with no credits at all: the panel and the Usage card say so, with nothing to wait for
//   - her own API key: a bad one refused; saved in Settings, the panel asks with it (the stand-in sees her key, and no
//     credits are used), though she has none; removed, she's back to credits
//   - the board's org turns the assistant off (its owner's switch): the section goes, asking is refused, and a
//     question about another org's board can't read this one's
// Writes results.json and screenshots to --out.
//
//   node assistant-panel.mjs --server <server/src/main.ts> --core <dir> --fonts <dir> --app <dist> --legal <docs/legal> --board <pcb>
//                            --out <dir> [--port 8799]
import { spawn } from "node:child_process";
import { createServer } from "node:http";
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
const port = Number(opt("port", "8799"));
await mkdir(out, { recursive: true });
const dataDir = join(out, "data");

// ---- The stand-in Messages API: each request recorded, each answer from the script (by what the last message is)
const requests = [];
function sse(message) {
  const events = [
    { type: "message_start", message: { id: message.id, type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { ...message.usage, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    // (the text in pieces, as a stream has it)
    ...message.text.match(/[\s\S]{1,12}/g).map((t) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } })),
    { type: "content_block_stop", index: 0 },
    ...(message.tools ?? []).flatMap((t, n) => [
      { type: "content_block_start", index: n + 1, content_block: { type: "tool_use", id: t.id, name: t.name, input: {} } },
      { type: "content_block_delta", index: n + 1, delta: { type: "input_json_delta", partial_json: JSON.stringify(t.input) } },
      { type: "content_block_stop", index: n + 1 },
    ]),
    { type: "message_delta", delta: { stop_reason: message.stop, stop_sequence: null }, usage: message.usage },
    { type: "message_stop" },
  ];
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
}
let boardId = "";
const ANSWER = "## DRC\n\nKiCad's DRC found the board's issues. The ones to fix first:\n\n- **Clearance** near the connector\n- Unconnected items\n\nRun it again after you fix them.";
// A key's check (GET /v1/models/<model>) isn't one of requests
const OWN_KEY = `sk-ant-api03-${"k".repeat(40)}wxyz`;
const keyOf = (req) => String(req.headers["x-api-key"] ?? req.headers.authorization ?? "").replace(/^Bearer /, "");
const api = createServer((req, res) => {
  if (req.method === "GET") {
    const ok = req.url.startsWith("/v1/models/claude-opus-5-5") && keyOf(req) === OWN_KEY;
    res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
    res.end(JSON.stringify(ok ? { type: "model", id: "claude-opus-5-5", display_name: "Claude", created_at: "2026-01-01T00:00:00Z" } : { type: "error", error: { type: "authentication_error", message: "invalid key" } }));
    return;
  }
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const json = JSON.parse(body);
    requests.push({ url: req.url, headers: req.headers, body: json });
    const last = json.messages.at(-1).content;
    const afterTool = Array.isArray(last) && last.some((c) => c.type === "tool_result");
    // Turn 1: 0.4 cents (500 in at $4/MTok, 100 out at $20); turn 2: 5.4 cents (1,000 in, 2,500 out)
    const message = afterTool
      ? { id: "msg_2", text: ANSWER, stop: "end_turn", usage: { input_tokens: 1000, output_tokens: 2500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }
      : { id: "msg_1", text: "Running DRC.", tools: [{ id: "toolu_1", name: "run_drc", input: { board: boardId } }], stop: "tool_use", usage: { input_tokens: 500, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } };
    res.writeHead(200, { "content-type": "text/event-stream", "request-id": `req_${requests.length}` });
    res.end(sse(message));
  });
});
await new Promise((r) => api.listen(0, "127.0.0.1", r));
const apiUrl = `http://127.0.0.1:${api.address().port}`;

const serverLog = [];
const server = spawn(
  process.execPath,
  withTestAccount([
    opt("server"),
    ...["--core", opt("core"), "--fonts", opt("fonts"), "--app", opt("app"), "--port", String(port), "--data", dataDir],
    ...["--quotas", "ai-credits=5", "--ai", "provider=anthropic,model=claude-opus-5-5,pool=$50,credit=$0.01"],
  ]),
  { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SHAREDCOPPER_REVISION: "assistant-panel-test", ANTHROPIC_API_KEY: "sk-ant-test", ANTHROPIC_BASE_URL: apiUrl, TERMS_DIR: opt("legal") } },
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

// The terms, accepted by Test (who uploads the board) and Alice (who opens it)
const legal = await (await fetch(`${base}/api/legal`)).json();
for (const name of ["Test", "Alice"]) {
  const r = await fetch(`${base}/api/legal/accept`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: testSession(name).cookie },
    body: JSON.stringify({ terms: legal.terms.effective, privacy: legal.privacy.effective }),
  });
  if (!r.ok) throw new Error(`${name} accepting the terms failed: ${r.status} ${await r.text()}`);
}

const form = new FormData();
form.set("pcb", new Blob([await readFile(boardPath)]), basename(boardPath));
const proPath = boardPath.replace(/\.kicad_pcb$/, ".kicad_pro");
if (existsSync(proPath)) form.set("pro", new Blob([await readFile(proPath)]), basename(proPath));
form.set("org", TEST_ORG);
const up = await fetch(`${base}/api/boards`, { method: "POST", body: form });
if (!up.ok) throw new Error(`upload failed: ${up.status} ${await up.text()}`);
const { id, url: boardUrl } = await up.json();
boardId = id;

const result = { board: basename(boardPath), id, steps: [] };
const browser = await chromium.launch({ headless: true, args: [...LOG_FLAGS] });
result.browser = `chromium ${browser.version()}`;

const context = await browser.newContext(signedIn({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1, timezoneId: "America/Los_Angeles" }, "Alice"));
const page = await context.newPage();
const logs = [];
page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
await page.goto(`${base}${boardUrl}?core=full`);
await page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 120000 });

const ev = (fn, arg) => page.evaluate(fn, arg);
const step = (s) => {
  result.steps.push(s);
  console.error(`${s.ok === false ? "FAIL" : "ok  "} ${s.name}${s.note ? ` (${s.note})` : ""}`);
};
const shot = (name, selector) => (selector ? page.locator(selector).screenshot({ path: join(out, `${name}.png`) }) : page.screenshot({ path: join(out, `${name}.png`) }));
const text = (sel) => ev((s) => document.querySelector(s)?.textContent ?? null, sel);
const ended = () => !!document.querySelector("#assistant-body .assistant-exchange:last-child :is(.assistant-cost, .assistant-error, .assistant-end)") && document.querySelector("#assistant-body .assistant-row button:first-child")?.textContent === "Ask";

try {
  // ---- 1. the section, collapsed; open: the allowance and the starters
  await page.waitForFunction(() => !document.getElementById("assistant-panel").hidden, null, { timeout: 30000 });
  const startsCollapsed = await ev(() => document.getElementById("assistant-panel").classList.contains("collapsed"));
  await page.locator("#assistant-panel .panel-toggle").click();
  const meter0 = await text("#assistant-body .assistant-meter");
  const starters = await ev(() => [...document.querySelectorAll("#assistant-body .assistant-starters button")].map((b) => b.textContent));
  const creditTerms = await ev(() => document.querySelector("#assistant-body .assistant-note a")?.getAttribute("href") ?? null);
  const fits = await ev(() => ((l) => l.scrollHeight <= l.clientHeight)(document.querySelector("#assistant-body .assistant-log")));
  await shot("open", "#assistant-panel");
  step({
    name: "the Assistant section: collapsed at first; open, the allowance, questions to start from (all in view), and the credit terms",
    ok: startsCollapsed && fits && /^0 of 5 credits used · resets [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2}\s?[AP]M [A-Z]{2,5} · Usage$/.test(meter0 ?? "") && starters.includes("Review this board") && creditTerms === "/terms#ai-credits",
    note: JSON.stringify({ startsCollapsed, fits, meter0, starters, creditTerms }),
  });

  // ---- 2. a starter question: a tool on the real board, the answer streamed and shown
  await page.locator("#assistant-body .assistant-starters button", { hasText: "Review this board" }).click();
  await page.waitForFunction(ended, null, { timeout: 120000 });
  const shown = await ev(() => ({
    question: document.querySelector("#assistant-body .assistant-question")?.textContent,
    steps: [...document.querySelectorAll("#assistant-body .assistant-steps li")].map((l) => l.textContent),
    heading: document.querySelector("#assistant-body .assistant-answer h4")?.textContent,
    bullets: [...document.querySelectorAll("#assistant-body .assistant-answer ul li")].map((l) => l.textContent),
    strong: document.querySelector("#assistant-body .assistant-answer strong")?.textContent,
    first: document.querySelector("#assistant-body .assistant-answer p")?.textContent,
    cost: document.querySelector("#assistant-body .assistant-cost")?.textContent,
  }));
  await page.waitForFunction(() => /^All 5 credits used/.test(document.querySelector("#assistant-body .assistant-meter")?.textContent ?? ""), null, { timeout: 10000 }).catch(() => {});
  const meter1 = await text("#assistant-body .assistant-meter");
  await shot("answer", "#assistant-panel");
  step({
    name: "a starter question: DRC run on the board, the answer streamed with its headings and lists, its cost and the allowance after",
    ok:
      shown.question === "Review this board" &&
      shown.steps.join("|") === "Ran DRC" &&
      shown.first === "Running DRC." &&
      shown.heading === "DRC" &&
      shown.bullets.join("|") === "Clearance near the connector|Unconnected items" &&
      shown.strong === "Clearance" &&
      shown.cost === "This answer: 5 credits" &&
      /^All 5 credits used · resets [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2}\s?[AP]M [A-Z]{2,5} · Usage$/.test(meter1 ?? ""),
    note: JSON.stringify({ shown, meter1 }),
  });

  // ---- 3. what the server sent the provider
  const [r1, r2] = requests;
  const firstText = r1?.body.messages[0].content[0].text ?? "";
  const toolResult = r2?.body.messages.at(-1).content.find((c) => c.type === "tool_result");
  const resultText = (toolResult?.content ?? []).map((c) => c.text ?? "").join("");
  const toolNames = (r1?.body.tools ?? []).map((t) => t.name).sort();
  const checks = {
    two: requests.length === 2,
    url: r1?.url,
    named: firstText.startsWith("The design I have open:") && firstText.endsWith("\n\nReview this board"),
    tools: toolNames.join(",") === "board_summary,find_items,get_item,render_board,run_drc,run_erc,schematic_summary",
    thinking: r1?.body.thinking?.type === "adaptive",
    effort: r1?.body.output_config?.effort === "high",
    cache: r1?.body.cache_control?.type === "ephemeral",
    fallbacks: r1?.body.fallbacks === "default",
    beta: String(r1?.headers["anthropic-beta"]),
    // (SDK 1.x sends the key as a bearer token)
    key: r1?.headers.authorization === "Bearer sk-ant-test" || r1?.headers["x-api-key"] === "sk-ant-test",
    user: typeof r1?.body.metadata?.user_id === "string",
    toolResult: toolResult?.tool_use_id === "toolu_1" && toolResult.is_error === false,
    drc: /violations/.test(resultText),
  };
  step({
    name: "the requests: the design named, the review tools, adaptive thinking at high effort, caching, the fallback beta, the user; DRC's real answer sent back",
    ok: Object.entries(checks).every(([k, v]) => (k === "url" ? /^\/v1\/messages(\?beta=true)?$/.test(v ?? "") : k === "beta" ? v.includes("server-side-fallback-2026-07-01") : v === true)),
    note: JSON.stringify({ checks, firstText: firstText.slice(0, 200), result: resultText.slice(0, 120) }),
  });

  // ---- 4. the allowance used up: the question box says when it's back, and nothing more is sent
  const blocked = await ev(() => {
    const input = document.querySelector("#assistant-body .assistant-input");
    const ask = document.querySelector("#assistant-body .assistant-row button:first-child");
    return { disabled: input.disabled, placeholder: input.placeholder, ask: ask.disabled };
  });
  const cookie = signedIn({}, "Alice").storageState.cookies.filter((c) => c.domain === "127.0.0.1").map((c) => `${c.name}=${c.value}`).join("; ");
  const refused = await fetch(`${base}/api/ai/chat`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ doc: id, question: "And the ERC?" }) }).then((r) => r.text());
  await shot("allowance", "#assistant-panel");
  step({
    name: "the allowance used up: the question box disabled, saying when it's back; the server refuses before any model call",
    ok: blocked.disabled && blocked.ask && /^You can ask again after [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2}\s?[AP]M [A-Z]{2,5}$/.test(blocked.placeholder) && /"kind":"allowance"/.test(refused) && requests.length === 2,
    note: JSON.stringify({ blocked, refused: refused.slice(-300), requests: requests.length }),
  });

  // ---- 5. New chat; phone width
  await page.locator("#assistant-body button", { hasText: /^New chat$/ }).click();
  const cleared = await ev(() => ({ exchanges: document.querySelectorAll("#assistant-body .assistant-exchange").length, intro: !!document.querySelector("#assistant-body .assistant-intro"), focused: document.activeElement?.classList.contains("assistant-input"), disabled: document.querySelector("#assistant-body .assistant-input").disabled }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  const phone = await ev(() => ({ width: window.innerWidth, scroll: document.documentElement.scrollWidth }));
  await shot("phone");
  step({ name: "New chat clears the log and focuses the question; phone width: no sideways scroll", ok: cleared.exchanges === 0 && cleared.intro && (cleared.focused || cleared.disabled) && phone.scroll <= phone.width, note: JSON.stringify({ cleared, phone }) });

  // ---- 6. No credits at all (an admin's limit of 0)
  const credits = async (n) => {
    const r = await fetch(`${base}/api/orgs/alice/quota`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ limits: { aiCredits: n } }) });
    if (!r.ok) throw new Error(`setting Alice's credits failed: ${r.status} ${await r.text()}`);
  };
  await credits(0);
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.reload();
  await page.waitForFunction(() => window.sharedcopper?.collab && !document.getElementById("assistant-panel").hidden, null, { timeout: 120000 });
  if (await ev(() => document.getElementById("assistant-panel").classList.contains("collapsed"))) await page.locator("#assistant-panel .panel-toggle").click();
  const none = await ev(() => {
    const input = document.querySelector("#assistant-body .assistant-input");
    return { meter: document.querySelector("#assistant-body .assistant-meter").textContent, placeholder: input.placeholder, disabled: input.disabled };
  });
  await shot("no-credits", "#assistant-panel");
  const usagePage = await context.newPage();
  await usagePage.goto(`${base}/alice#usage`);
  const row = usagePage.locator('#usage [data-quota="aiCredits"]');
  await row.waitFor();
  const usageRow = await row.evaluate((e) => ({ amount: e.querySelector(".quota-amount").textContent, note: e.querySelector(".quota-note").textContent, meter: !!e.querySelector("[role=meter]") }));
  await usagePage.locator("#usage").screenshot({ path: join(out, "no-credits-usage.png") });
  await usagePage.close();
  step({
    name: "no credits at all: the panel and the Usage card say so, with no reset to wait for",
    ok:
      none.meter === "Your account doesn't get Assistant credits · Usage" &&
      none.disabled &&
      none.placeholder === "You need credits to ask" &&
      usageRow.amount === "5 credits used · none left" &&
      !usageRow.meter &&
      /doesn't get Assistant credits/.test(usageRow.note),
    note: JSON.stringify({ none, usageRow }),
  });

  // ---- 7. Her own API key, with no credits
  const settings = await context.newPage();
  await settings.goto(`${base}/settings#assistant`);
  const keyCard = settings.locator('[data-section-card="assistant"], #assistant').first();
  const keyInput = settings.locator("#assistant-key-input");
  const saveKey = async (k) => {
    await keyInput.fill(k);
    await keyCard.locator("button[type=submit]").click();
  };
  await saveKey(OWN_KEY.replace("wxyz", "dead"));
  await keyCard.getByText("Not saved: Anthropic didn't accept that key.").waitFor();
  await saveKey(OWN_KEY);
  await keyCard.getByText("Key saved. Your questions use it from now on.").waitFor();
  const saved = { row: await settings.locator("#assistant-key").innerText(), input: await keyInput.inputValue(), type: await keyInput.getAttribute("type") };
  await keyCard.screenshot({ path: join(out, "own-key-settings.png") });
  await page.reload();
  await page.waitForFunction(() => window.sharedcopper?.collab && !document.getElementById("assistant-panel").hidden, null, { timeout: 120000 });
  if (await ev(() => document.getElementById("assistant-panel").classList.contains("collapsed"))) await page.locator("#assistant-panel .panel-toggle").click();
  const ownMeter = await text("#assistant-body .assistant-meter");
  await page.locator("#assistant-body .assistant-starters button", { hasText: "Review this board" }).click();
  await page.waitForFunction(() => document.querySelector("#assistant-body .assistant-answer h4") && document.querySelector("#assistant-body .assistant-row button:first-child")?.textContent === "Ask", null, { timeout: 120000 });
  const ownCost = await text("#assistant-body .assistant-cost");
  await shot("own-key", "#assistant-panel");
  const ownKeys = requests.slice(2).map((r) => keyOf(r));
  await keyCard.getByRole("button", { name: "Remove your Claude API key" }).click();
  await keyCard.getByRole("button", { name: "Remove key", exact: true }).click();
  await keyCard.getByText("No key saved.").waitFor();
  await settings.setViewportSize({ width: 390, height: 844 });
  await keyCard.screenshot({ path: join(out, "own-key-phone.png") });
  await settings.close();
  const afterKey = await fetch(`${base}/api/ai?doc=${id}`, { headers: { cookie: signedIn({}, "Alice").storageState.cookies.filter((c) => c.domain === "127.0.0.1").map((c) => `${c.name}=${c.value}`).join("; ") } }).then((r) => r.json());
  step({
    name: "her own API key: a bad one refused; saved, the panel asks with it and takes no credits; removed",
    ok:
      /sk-ant-…wxyz/.test(saved.row) &&
      saved.input === "" &&
      saved.type === "password" &&
      ownMeter === "Using your Claude API key · Settings" &&
      ownCost === null &&
      ownKeys.length === 2 &&
      ownKeys.every((k) => k === OWN_KEY) &&
      requests.slice(0, 2).every((r) => keyOf(r) === "sk-ant-test") &&
      afterKey.ownKey === false &&
      Math.floor(afterKey.usedCredits) === 5,
    note: JSON.stringify({ saved, ownMeter, ownCost, own: ownKeys.map((k) => k === OWN_KEY), afterKey }),
  });

  // ---- 8. The board's org turns the assistant off
  await credits(100);
  const status = (doc) => fetch(`${base}/api/ai?doc=${doc}`, { headers: { cookie } }).then((r) => r.json());
  const ask = (doc) => fetch(`${base}/api/ai/chat`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ doc, question: "Review the other board" }) });
  const onBefore = await status(id);
  const ownerContext = await browser.newContext(signedIn({ viewport: { width: 1280, height: 860 } }));
  const orgPage = await ownerContext.newPage();
  await orgPage.goto(`${base}/${TEST_ORG}`);
  const block = orgPage.locator("#ai-assistant");
  await block.getByRole("switch").click();
  await block.getByRole("status").filter({ hasText: "Saved." }).waitFor();
  await orgPage.locator("#settings").screenshot({ path: join(out, "org-switch.png") });
  await ownerContext.close();
  const offNow = await status(id);
  const askedOff = await ask(id);
  const askedOffBody = await askedOff.text();
  const sentOff = requests.length;
  const heard = page.waitForResponse((r) => r.url().includes("/api/ai?doc="), { timeout: 60000 });
  await page.reload();
  await heard;
  await page.waitForFunction(() => window.sharedcopper?.collab, null, { timeout: 120000 });
  const hidden = await ev(() => document.getElementById("assistant-panel").hidden);
  // From a board of her own, whose org has it on: the script's run_drc names the first board
  const own = new FormData();
  own.set("pcb", new Blob([await readFile(boardPath)]), basename(boardPath));
  own.set("org", "alice");
  const ownUp = await fetch(`${base}/api/boards`, { method: "POST", body: own, headers: { cookie } });
  if (!ownUp.ok) throw new Error(`Alice's upload failed: ${ownUp.status} ${await ownUp.text()}`);
  const other = await (await ask((await ownUp.json()).id)).text();
  const otherResult = requests.at(-1).body.messages.at(-1).content.find((c) => c.type === "tool_result");
  step({
    name: "the org's switch: the section gone, asking refused with nothing sent, and its board out of reach from another org's",
    ok:
      onBefore.on === true &&
      offNow.on === false &&
      offNow.why === "org-off" &&
      askedOff.status === 403 &&
      /turned off for this organization/.test(askedOffBody) &&
      sentOff === 4 &&
      hidden &&
      requests.length === 6 &&
      otherResult?.is_error === true &&
      JSON.stringify(otherResult.content).includes(`no board ${id}`) &&
      /event: done/.test(other),
    note: JSON.stringify({ onBefore: onBefore.on, offNow, asked: [askedOff.status, askedOffBody], sentOff, hidden, requests: requests.length, otherResult }),
  });
} catch (e) {
  result.error = String(e?.stack ?? e);
  console.error(`FAIL ${result.error}`);
  await shot("error").catch(() => {});
}

result.console = logs.filter((l) => /error|warn/i.test(l)).slice(-20);
result.serverLog = serverLog.join("").split("\n").slice(-40);
result.ok = !result.error && result.steps.every((s) => passed(s));
await writeFile(join(out, "results.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ok: result.ok, error: result.error, steps: result.steps.map((s) => [s.name, passed(s)]) }));
await browser.close();
server.kill("SIGTERM");
api.close();
process.exit(result.ok ? 0 : 1);
