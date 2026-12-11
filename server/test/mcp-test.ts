// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Agents over MCP (plans/mcp-agents.md, server/src/mcp.ts) on the running server: a server of this checkout with a
// data dir, a board uploaded into the org "test" by its owner, and MCP's own client (@modelcontextprotocol/client,
// Streamable HTTP) signed in with API tokens as test-org.ts makes them.
//
//   M1 no token: 401 with WWW-Authenticate   M2 a token that isn't one: 401   M3 a session cookie alone: 401
//   M4 a browser page from another site: 403 M5 GET: 405
//   M6 the owner's client: initialize, the tools listed (read-only hints)
//   M7 list_boards and list_projects: the board, with its page's absolute URL
//   M8 board_summary: footprints with references, item counts    M9 find_items by reference (a regex) and class
//   M10 get_item: KiCad's description of a footprint            M11 a bad regex, an unknown KIID: tool errors
//   M12 another org's user: the board isn't listed, and board_summary on it is a tool error
//
//   node server/test/mcp-test.ts --core <dir> [--fonts <dir>] --board <file.kicad_pcb> --out <dir> [--port 8796]
// Writes <out>/results.json; exits 1 if any check fails.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { testAccount, TEST_ORG, withTestAccount, type TestAccount } from "./test-org.ts";

const { values: opt } = parseArgs({
  options: {
    core: { type: "string" },
    fonts: { type: "string" },
    board: { type: "string" },
    out: { type: "string" },
    port: { type: "string", default: "8796" },
  },
});
for (const k of ["core", "board", "out"] as const) if (!opt[k]) throw new Error(`--${k} is required`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const out = resolve(opt.out!);
mkdirSync(out, { recursive: true });
if (readdirSync(out).length) throw new Error(`${out} is not empty`);
const port = Number(opt.port);
const base = `http://127.0.0.1:${port}`;
const endpoint = `${base}/api/mcp`;

const checks: { name: string; ok: boolean; detail?: unknown }[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks.push({ name, ok, ...(detail !== undefined ? { detail } : {}) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail !== undefined ? ` ${JSON.stringify(detail).slice(0, 900)}` : ""}`);
};

// ---- The server
const data = join(out, "data");
const app = join(out, "app");
mkdirSync(app);
writeFileSync(join(app, "index.html"), "<!doctype html><title>SharedCopper</title>");
const serverLog: string[] = [];
let server: ChildProcess | null = null;

async function startServer() {
  const args = withTestAccount([join(root, "server/src/main.ts"), "--core", opt.core!, "--port", String(port), "--data", data, "--app", app, ...(opt.fonts ? ["--fonts", opt.fonts] : [])]);
  const s = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SHAREDCOPPER_REVISION: "mcp-test", PUBLIC_URL: base } });
  s.stdout!.on("data", (d) => serverLog.push(String(d)));
  s.stderr!.on("data", (d) => serverLog.push(String(d)));
  await new Promise<void>((ok, fail) => {
    const t = setInterval(() => {
      if (serverLog.join("").includes("listening on")) {
        clearInterval(t);
        ok();
      }
    }, 50);
    s.on("exit", (code) => {
      clearInterval(t);
      fail(new Error(`server exited ${code}: ${serverLog.join("").slice(-2000)}`));
    });
    setTimeout(() => fail(new Error("the server did not start")), 120000);
  });
  return s;
}

/** An MCP client signed in with @a who's token. */
async function client(who: TestAccount) {
  const c = new Client({ name: "mcp-test", version: "1" });
  await c.connect(new StreamableHTTPClientTransport(new URL(endpoint), { requestInit: { headers: { authorization: `Bearer ${who.token}` } } }));
  return c;
}

type ToolResult = { isError?: boolean; structuredContent?: Record<string, unknown>; content?: { type: string; text?: string }[] };
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })) as ToolResult;
const text = (r: ToolResult) => r.content?.map((x) => x.text ?? "").join("") ?? "";

let status = 0;
try {
  server = await startServer();
  const owner = testAccount(data, { login: "test", name: "Test" });
  const other = testAccount(data, { login: "bob", name: "Bob" });

  // ---- The board, uploaded by its org's owner
  const pcb = resolve(opt.board!);
  const pro = pcb.replace(/\.kicad_pcb$/, ".kicad_pro");
  const up = new FormData();
  up.set("pcb", new Blob([readFileSync(pcb)]), basename(pcb));
  if (existsSync(pro)) up.set("pro", new Blob([readFileSync(pro)]), basename(pro));
  up.set("org", TEST_ORG);
  const res = await fetch(`${base}/api/boards`, { method: "POST", body: up, headers: { cookie: owner.cookie } });
  const board = (await res.json()) as { id: string; url: string };
  check("upload: the owner's board", res.status === 201, { status: res.status, board });

  // ---- M1–M5: who may reach the endpoint
  const initialize = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "1" } } });
  const post = (headers: Record<string, string>) =>
    fetch(endpoint, { method: "POST", body: initialize, headers: { "content-type": "application/json", accept: "application/json, text/event-stream", cookie: "", ...headers } });
  const none = await post({});
  check("M1 no token: 401 with WWW-Authenticate", none.status === 401 && /^Bearer /.test(none.headers.get("www-authenticate") ?? ""), { status: none.status, auth: none.headers.get("www-authenticate") });
  const bad = await post({ authorization: "Bearer scp_not-a-token" });
  check("M2 a token that isn't one: 401", bad.status === 401, { status: bad.status, body: await bad.text() });
  const cookieOnly = await post({ cookie: owner.cookie });
  check("M3 a session cookie alone: 401", cookieOnly.status === 401, { status: cookieOnly.status });
  const crossSite = await post({ authorization: `Bearer ${owner.token}`, origin: "https://evil.example" });
  check("M4 a page on another site: 403", crossSite.status === 403, { status: crossSite.status });
  const get = await fetch(endpoint, { headers: { authorization: `Bearer ${owner.token}`, accept: "text/event-stream" } });
  check("M5 GET: 405", get.status === 405, { status: get.status });

  // ---- M6–M11: the owner's agent
  const c = await client(owner);
  const tools = (await c.listTools()).tools;
  const names = tools.map((t) => t.name).sort();
  check(
    "M6 initialize, tools listed (read-only)",
    JSON.stringify(names) === JSON.stringify(["board_summary", "find_items", "get_item", "list_boards", "list_projects"]) && tools.every((t) => t.annotations?.readOnlyHint === true),
    { names, server: c.getServerVersion() },
  );

  const boards = await call(c, "list_boards");
  const listed = (boards.structuredContent?.boards as { id: string; url: string }[] | undefined)?.find((b) => b.id === board.id);
  const projects = await call(c, "list_projects");
  check("M7 list_boards: the board, its page's absolute URL; list_projects answers", !!listed && listed.url === new URL(board.url, base).href && Array.isArray(projects.structuredContent?.projects), {
    listed,
    projects: projects.structuredContent,
  });

  const summary = await call(c, "board_summary", { board: board.id });
  const s = summary.structuredContent as { counts: Record<string, number>; footprints: { kiid: string; ref?: string; xMm?: number }[]; seq: number } | undefined;
  const fp = s?.footprints.find((f) => f.ref);
  check("M8 board_summary: footprints with references and positions, counts", !summary.isError && !!fp && typeof fp.xMm === "number" && (s?.counts.FOOTPRINT ?? 0) === s?.footprints.length, {
    counts: s?.counts,
    first: s?.footprints.slice(0, 3),
    error: summary.isError ? text(summary) : undefined,
  });

  const ref = fp?.ref ?? "";
  const prefix = ref.replace(/[0-9]+$/, "");
  const found = await call(c, "find_items", { board: board.id, ref: `^${prefix}[0-9]+$` });
  const f = found.structuredContent as { total: number; items: { ref?: string; class: string }[] } | undefined;
  const tracks = await call(c, "find_items", { board: board.id, class: "PCB_TRACK", limit: 3 });
  const t = tracks.structuredContent as { total: number; items: { class: string }[]; truncated: boolean } | undefined;
  check(
    "M9 find_items by reference regex and by class",
    !!f && f.total > 0 && f.items.every((i) => i.class === "FOOTPRINT" && new RegExp(`^${prefix}[0-9]+$`, "i").test(i.ref ?? "")) && !!t && t.items.length <= 3 && t.items.every((i) => i.class === "PCB_TRACK") && t.truncated === t.total > 3,
    { prefix, found: f?.total, tracks: t?.total },
  );

  const item = await call(c, "get_item", { board: board.id, kiid: fp?.kiid ?? "" });
  const detail = item.structuredContent?.item as { class?: string; reference?: string } | undefined;
  check("M10 get_item: KiCad's description", detail?.class === "FOOTPRINT" && detail.reference === ref, { detail });

  const badRe = await call(c, "find_items", { board: board.id, ref: "([" });
  const noItem = await call(c, "get_item", { board: board.id, kiid: "00000000-0000-0000-0000-000000000000" });
  check("M11 a bad regex, an unknown KIID: tool errors", !!badRe.isError && /regular expression/.test(text(badRe)) && !!noItem.isError, { badRe: text(badRe), noItem: text(noItem) });
  await c.close();

  // ---- M12: another org's user
  const o = await client(other);
  const theirs = await call(o, "list_boards");
  const otherSummary = await call(o, "board_summary", { board: board.id });
  check(
    "M12 another org's user: not listed, board_summary refused",
    !(theirs.structuredContent?.boards as { id: string }[]).some((b) => b.id === board.id) && !!otherSummary.isError && /can't read/.test(text(otherSummary)),
    { listed: theirs.structuredContent, summary: text(otherSummary) },
  );
  await o.close();
} catch (e) {
  check("exception", false, String((e as Error).stack ?? e));
} finally {
  if (server) {
    server.kill("SIGTERM");
    await new Promise((r) => server!.once("exit", r));
  }
  writeFileSync(join(out, "server.log"), serverLog.join(""));
  if (checks.some((x) => !x.ok)) status = 1;
  writeFileSync(join(out, "results.json"), JSON.stringify({ checks }, null, 2));
  console.log(`${checks.filter((x) => x.ok).length}/${checks.length} checks passed`);
}
process.exit(status);
