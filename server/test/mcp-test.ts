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
//   M13 run_drc: KiCad's DRC counts, markers with positions; the editor is told (a watcher's job messages)
//   M14 run_erc on an uploaded project's schematic: eeschema's counts and violations
//   M15 render_board: a PNG of each side, the width asked for (saved as <out>/render-<side>.png)
//   M16 place_footprints, dryRun: what would change, nothing changed
//   M17 place_footprints: position, orientation and side as asked, one group by the agent, live to a watcher
//   M18 set_fields, move_items, set_properties: the footprint's value, offset, lock
//   M19 delete_items by reference: gone; an unknown reference: a tool error, nothing changed
//   M20 a viewer's agent: edits refused, reads allowed
//   M21 propose: nothing changes; the page is told; list_proposals has it pending, with the agent's note
//   M22 the page's preview (a History plan) and accept: one group "<agent> (accepted by Test)", applied
//   M23 a proposal whose item changed since: accepting is a 409; rejecting with a reason the agent reads
//   M24 a viewer can't answer a proposal
//   M25 schematic_summary: the project's symbols, each with its reference and fields
//   M26 set_symbol_fields: dryRun changes nothing; then Value and a new custom field, one version by the agent
//   M27 review on the repo (a session's PATCH; a token's is refused): an edit becomes a proposal, saying why
//   M28 review on a folder the repo is in, then on the org (better-auth's update): the same
//   M29 review on the token (Settings' PATCH /api/me/tokens/<id>): the same; GET /api/me/tokens lists it
//   M30 a schematic under review: set_symbol_fields refused but for dryRun
//
//   node server/test/mcp-test.ts --core <dir> [--fonts <dir>] --board <file.kicad_pcb> --project <dir> --out <dir>
//     [--port 8796]
// --project: a KiCad project's folder (KiCad's demos/pic_programmer).
// Writes <out>/results.json; exits 1 if any check fails.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { WebSocket } from "ws";
import { testAccount, TEST_ORG, withTestAccount, type TestAccount } from "./test-org.ts";

const { values: opt } = parseArgs({
  options: {
    core: { type: "string" },
    fonts: { type: "string" },
    board: { type: "string" },
    project: { type: "string" },
    out: { type: "string" },
    port: { type: "string", default: "8796" },
  },
});
for (const k of ["core", "board", "project", "out"] as const) if (!opt[k]) throw new Error(`--${k} is required`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { zipSync } = createRequire(join(root, "server/src/main.ts"))("fflate") as typeof import("fflate");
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
  const viewer = testAccount(data, { login: "vera", name: "Vera", role: "viewer" });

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
    JSON.stringify(names) === JSON.stringify(["board_summary", "delete_items", "find_items", "flip_items", "get_item", "list_boards", "list_projects", "list_proposals", "move_items", "place_footprints", "render_board", "run_drc", "run_erc", "schematic_summary", "set_fields", "set_properties", "set_symbol_fields"]) && tools.filter((t) => !/^(place|move|flip|set|delete)_/.test(t.name)).every((t) => t.annotations?.readOnlyHint === true),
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

  // ---- M13: DRC, with a watcher in the editor
  const ws = new WebSocket(`ws://127.0.0.1:${port}/collab`, { headers: { cookie: owner.cookie } });
  const seen: { t: string; kind?: string; status?: string; by?: string }[] = [];
  ws.on("message", (m) => seen.push(JSON.parse(String(m)) as (typeof seen)[number]));
  await new Promise<void>((ok, fail) => {
    ws.once("open", () => ok());
    ws.once("error", fail);
  });
  ws.send(JSON.stringify({ t: "hello", doc: board.id, clientId: "watcher", name: "Watcher", color: "#123456" }));
  for (const t0 = Date.now(); !seen.some((m) => m.t === "welcome") && Date.now() - t0 < 60000; ) await new Promise((r) => setTimeout(r, 25));
  const c2 = await client(owner);
  const drc = await call(c2, "run_drc", { board: board.id, limit: 5 });
  const dr = drc.structuredContent as { violations: number; unconnected: number; markers: { type: string; xMm: number }[]; truncated: boolean } | undefined;
  for (const t0 = Date.now(); !seen.some((m) => m.t === "job" && m.status === "done") && Date.now() - t0 < 10000; ) await new Promise((r) => setTimeout(r, 25));
  const jobs = seen.filter((m) => m.t === "job").map((m) => ({ kind: m.kind, status: m.status, by: m.by }));
  ws.close();
  check(
    "M13 run_drc: counts and markers; the editor told",
    !drc.isError && typeof dr?.violations === "number" && dr.markers.length <= 5 && dr.markers.every((m) => typeof m.xMm === "number" && !!m.type) && jobs.some((j) => j.kind === "drc" && j.status === "done" && /^agent:.+ · Test$/.test(j.by ?? "")),
    { violations: dr?.violations, unconnected: dr?.unconnected, first: dr?.markers[0], jobs, error: drc.isError ? text(drc) : undefined },
  );

  // ---- M14: ERC on a project's schematic
  const dir = resolve(opt.project!);
  const files: Record<string, Uint8Array> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else files[`${basename(dir)}/${relative(dir, p).split("\\").join("/")}`] = new Uint8Array(readFileSync(p));
    }
  };
  walk(dir);
  const pup = new FormData();
  pup.set("zip", new Blob([zipSync(files)]), `${basename(dir)}.zip`);
  pup.set("org", TEST_ORG);
  const pres = await fetch(`${base}/api/projects`, { method: "POST", body: pup, headers: { cookie: owner.cookie } });
  const project = (await pres.json()) as { id: string };
  const listedProject = ((await call(c2, "list_projects")).structuredContent?.projects as { id: string; board: string | null }[]).find((p) => p.id === project.id);
  const erc = await call(c2, "run_erc", { project: project.id });
  const er = erc.structuredContent as { errors: number; warnings: number; violations: { code: string; severity: string; sheet: string; xMm: number; marker?: string; key?: string }[] } | undefined;
  check(
    "M14 run_erc: eeschema's counts and violations; list_projects lists the project and its board",
    pres.status === 201 && !!listedProject?.board && !erc.isError && typeof er?.errors === "number" && er.violations.length <= 200 && er.violations.every((v) => !!v.code && !!v.severity && typeof v.xMm === "number" && v.marker === undefined && v.key === undefined),
    { status: pres.status, listedProject, errors: er?.errors, warnings: er?.warnings, first: er?.violations[0], error: erc.isError ? text(erc) : undefined },
  );
  // ---- M25–M26: the project's schematic
  type SchSymbol = { reference: string | null; kiid: string; sheet: string | null; fields: Record<string, string> };
  const schSummary = async () => (await call(c2, "schematic_summary", { project: project.id })).structuredContent as { seq: number; counts: Record<string, number>; symbols: SchSymbol[] } | undefined;
  const sum0 = await schSummary();
  const sym = sum0?.symbols.find((x) => x.reference && !x.reference.startsWith("#"));
  check(
    "M25 schematic_summary: symbols with references and fields",
    !!sym && (sum0?.counts.SCH_SYMBOL ?? 0) === sum0?.symbols.length && typeof sym.fields.Value === "string" && !!sym.sheet,
    { seq: sum0?.seq, counts: sum0?.counts, first: sym },
  );
  const schDry = await call(c2, "set_symbol_fields", { project: project.id, changes: [{ symbol: sym!.reference, fields: { Value: "AGENT-1" } }], dryRun: true });
  const sum1 = await schSummary();
  const schSet = await call(c2, "set_symbol_fields", { project: project.id, changes: [{ symbol: sym!.reference, fields: { Value: "AGENT-1", MPN: "ABC-123" } }], note: "Parts from the BOM" });
  const sum2 = await schSummary();
  const sym2 = sum2?.symbols.find((x) => x.kiid === sym!.kiid);
  const setOut = schSet.structuredContent as { applied: boolean; summary: string } | undefined;
  check(
    "M26 set_symbol_fields: dryRun changes nothing; then Value and a new field, one version",
    !schDry.isError && sum1?.seq === sum0?.seq && !schSet.isError && setOut?.applied === true && sum2?.seq === (sum0?.seq ?? 0) + 1 && sym2?.fields.Value === "AGENT-1" && sym2.fields.MPN === "ABC-123",
    { dry: schDry.isError ? text(schDry) : schDry.structuredContent?.summary, set: schSet.isError ? text(schSet) : setOut, after: sym2?.fields, seqs: [sum0?.seq, sum1?.seq, sum2?.seq] },
  );

  // ---- M15: pictures
  const renders: Record<string, unknown> = {};
  let rendered = true;
  for (const side of ["top", "bottom"]) {
    const r = (await c2.callTool({ name: "render_board", arguments: { board: board.id, side, width: 800 } })) as { isError?: boolean; content: { type: string; data?: string; mimeType?: string; text?: string }[] };
    const img = r.content.find((x) => x.type === "image");
    const png = img?.data ? Buffer.from(img.data, "base64") : null;
    if (png) writeFileSync(join(out, `render-${side}.png`), png);
    const w = png && png.subarray(1, 4).toString() === "PNG" ? png.readUInt32BE(16) : null;
    renders[side] = { error: r.isError ? text(r as ToolResult) : undefined, mimeType: img?.mimeType, width: w, bytes: png?.length };
    rendered &&= !r.isError && img?.mimeType === "image/png" && w === 800 && (png?.length ?? 0) > 5000;
  }
  check("M15 render_board: a PNG of each side, 800 px wide", rendered, renders);

  // ---- M16–M19: edits, with a watcher in the editor
  const ws2 = new WebSocket(`ws://127.0.0.1:${port}/collab`, { headers: { cookie: owner.cookie } });
  const live: { t: string; author?: string; seq?: number; ops?: { kiid: string }[]; summary?: string }[] = [];
  ws2.on("message", (m) => live.push(JSON.parse(String(m)) as (typeof live)[number]));
  await new Promise<void>((ok, fail) => {
    ws2.once("open", () => ok());
    ws2.once("error", fail);
  });
  ws2.send(JSON.stringify({ t: "hello", doc: board.id, clientId: "watcher-2", name: "Watcher", color: "#123456" }));
  for (const t0 = Date.now(); !live.some((m) => m.t === "welcome") && Date.now() - t0 < 60000; ) await new Promise((r) => setTimeout(r, 25));
  const seqNow = async () => ((await call(c2, "board_summary", { board: board.id })).structuredContent as { seq: number }).seq;
  const itemNow = async (kiid: string) => (await call(c2, "get_item", { board: board.id, kiid })).structuredContent?.item as { x: number; y: number; orientation: number; layer: string; value: string; locked: boolean } | undefined;

  const before = await seqNow();
  const target = { footprint: ref, xMm: 12.5, yMm: -7.25, rotationDeg: 90, side: "back" as const };
  const dry = await call(c2, "place_footprints", { board: board.id, placements: [target], dryRun: true });
  const dryOut = dry.structuredContent as { applied: boolean; changed: { kiid: string }[]; summary: string } | undefined;
  check("M16 place_footprints dryRun: what would change, nothing changed", !dry.isError && dryOut?.applied === false && dryOut.changed.some((x) => x.kiid === fp?.kiid) && (await seqNow()) === before, {
    dry: dryOut,
    error: dry.isError ? text(dry) : undefined,
  });

  const placed = await call(c2, "place_footprints", { board: board.id, placements: [target] });
  const placedOut = placed.structuredContent as { applied: boolean; seq: number; summary: string } | undefined;
  const after = await itemNow(fp!.kiid);
  for (const t0 = Date.now(); !live.some((m) => m.t === "ops" && m.seq === placedOut?.seq) && Date.now() - t0 < 10000; ) await new Promise((r) => setTimeout(r, 25));
  const pushed = live.find((m) => m.t === "ops" && m.seq === placedOut?.seq);
  check(
    "M17 place_footprints: position, orientation, side; one group by the agent, live to a watcher",
    !placed.isError && placedOut?.applied === true && placedOut.seq === before + 1 && after?.x === 12_500_000 && after.y === -7_250_000 && Math.round(after.orientation) === 90 && after.layer === "B.Cu" && /^.+ · Test$/.test(pushed?.author ?? "") && !!pushed?.ops?.some((o) => o.kiid === fp?.kiid),
    { out: placedOut, after, pushed: pushed && { author: pushed.author, summary: pushed.summary, ops: pushed.ops?.length }, error: placed.isError ? text(placed) : undefined },
  );

  const fields = await call(c2, "set_fields", { board: board.id, changes: [{ footprint: ref, fields: { Value: "2k2", Datasheet: "https://example.com/r.pdf", MPN: "RC0402FR-071K" } }] });
  const moved = await call(c2, "move_items", { board: board.id, items: [ref], dxMm: 1, dyMm: 2 });
  const locked = await call(c2, "set_properties", { board: board.id, items: [fp!.kiid], values: { Locked: true } });
  const after2 = await itemNow(fp!.kiid);
  check(
    "M18 set_fields, move_items, set_properties: value, offset, lock",
    !fields.isError && !moved.isError && !locked.isError && after2?.value === "2k2" && after2.x === 13_500_000 && after2.y === -5_250_000 && after2.locked === true,
    { after2, errors: [fields, moved, locked].filter((r) => r.isError).map(text) },
  );

  const seqBefore = await seqNow();
  const unknown = await call(c2, "delete_items", { board: board.id, items: ["NOPE999"] });
  const unchanged = (await seqNow()) === seqBefore;
  const deleted = await call(c2, "delete_items", { board: board.id, items: [ref] });
  const gone = await call(c2, "get_item", { board: board.id, kiid: fp!.kiid });
  check("M19 delete_items: gone; an unknown reference: a tool error, nothing changed", !!unknown.isError && unchanged && !deleted.isError && !!gone.isError, {
    unknown: text(unknown),
    deleted: deleted.structuredContent,
    gone: text(gone),
  });
  // ---- M21–M24: proposals
  const other1 = s!.footprints.find((f) => f.kiid !== fp!.kiid && f.ref)!;
  const other2 = s!.footprints.find((f) => f.kiid !== fp!.kiid && f.kiid !== other1.kiid && f.ref)!;
  const p0 = await seqNow();
  const proposed = await call(c2, "move_items", { board: board.id, items: [other1.ref], dxMm: 3, propose: true, note: "Room for the connector" });
  const pOut = proposed.structuredContent as { proposal?: string; status?: string; applied: boolean } | undefined;
  for (const t0 = Date.now(); !live.some((m) => m.t === "proposals") && Date.now() - t0 < 10000; ) await new Promise((r) => setTimeout(r, 25));
  const listed1 = ((await call(c2, "list_proposals", { board: board.id, status: "pending" })).structuredContent?.proposals as { id: string; note: string; author: string; changed: { kiid: string }[] }[]) ?? [];
  const mine = listed1.find((x) => x.id === pOut?.proposal);
  check(
    "M21 propose: nothing changes, the page told, pending with its note",
    !proposed.isError && !!pOut?.proposal && pOut.applied === false && (await seqNow()) === p0 && live.some((m) => m.t === "proposals") && mine?.note === "Room for the connector" && !!mine.changed.some((x) => x.kiid === other1.kiid),
    { out: pOut, mine, error: proposed.isError ? text(proposed) : undefined },
  );

  const page = (path: string, body: unknown, who = owner) =>
    fetch(`${base}/api/boards/${board.id}/proposals/${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", cookie: who.cookie } });
  const before1 = await itemNow(other1.kiid);
  const plan = await page(`${pOut?.proposal}/plan`, {});
  const planBody = (await plan.json()) as { id?: string; diff?: unknown[] };
  const accept = await page(`${pOut?.proposal}/answer`, { accept: true });
  const accepted = (await accept.json()) as { status?: string; decided?: { by: string; seq?: number } };
  const after1 = await itemNow(other1.kiid);
  for (const t0 = Date.now(); !live.some((m) => m.t === "ops" && m.seq === accepted.decided?.seq) && Date.now() - t0 < 10000; ) await new Promise((r) => setTimeout(r, 25));
  const acceptedGroup = live.find((m) => m.t === "ops" && m.seq === accepted.decided?.seq);
  check(
    "M22 preview and accept: one group by the agent, accepted by Test",
    plan.status === 200 && !!planBody.id && accept.status === 200 && accepted.status === "accepted" && accepted.decided?.seq === p0 + 1 && after1!.x - before1!.x === 3_000_000 && / \(accepted by Test\)$/.test(acceptedGroup?.author ?? ""),
    { plan: plan.status, accepted, moved: after1 && before1 && after1.x - before1.x, author: acceptedGroup?.author },
  );

  const stale = await call(c2, "move_items", { board: board.id, items: [other2.ref], dxMm: 1, propose: true });
  const staleId = (stale.structuredContent as { proposal?: string } | undefined)?.proposal;
  await call(c2, "move_items", { board: board.id, items: [other2.ref], dyMm: 1 });
  const staleAccept = await page(`${staleId}/answer`, { accept: true });
  const reject = await page(`${staleId}/answer`, { accept: false, reason: "Moved it myself" });
  const listed2 = ((await call(c2, "list_proposals", { board: board.id })).structuredContent?.proposals as { id: string; status: string; decided?: { reason?: string; by: string } }[]) ?? [];
  const rejected = listed2.find((x) => x.id === staleId);
  check(
    "M23 changed since: accepting is a 409; rejected with a reason the agent reads",
    staleAccept.status === 409 && reject.status === 200 && rejected?.status === "rejected" && rejected.decided?.reason === "Moved it myself" && rejected.decided.by === "Test",
    { staleAccept: [staleAccept.status, await staleAccept.text()], rejected },
  );

  const third = await call(c2, "flip_items", { board: board.id, items: [other2.ref], propose: true });
  const thirdId = (third.structuredContent as { proposal?: string } | undefined)?.proposal;
  const byViewer = await page(`${thirdId}/answer`, { accept: true }, viewer);
  check("M24 a viewer can't answer a proposal", byViewer.status === 403, { status: byViewer.status, body: await byViewer.text() });
  ws2.close();

  // ---- M27–M30: review settings (plans/mcp-agents.md step 5a)
  const session = (method: string, path: string, body: unknown, cookie = owner.cookie) =>
    fetch(`${base}${path}`, { method, headers: { cookie, origin: base, "content-type": "application/json" }, body: JSON.stringify(body) });
  const repos = ((await (await fetch(`${base}/api/repos`, { headers: { cookie: owner.cookie } })).json()) as { repos: { path: string }[] }).repos;
  const repoPath = (await Promise.all(repos.map(async (r) => ({ r, info: (await (await fetch(`${base}/api/repos/${r.path}`, { headers: { cookie: owner.cookie } })).json()) as { boards: { id: string }[] } }))))
    .find((x) => x.info.boards.some((b) => b.id === board.id))!.r.path;
  const reviewed = s!.footprints.find((f) => f.ref && f.kiid !== fp!.kiid && f.kiid !== other1.kiid && f.kiid !== other2.kiid)!;
  /** move_items without propose: held (a proposal, nothing changed) or applied. */
  const tryEdit = async () => {
    const seq = await seqNow();
    const r = await call(c2, "move_items", { board: board.id, items: [reviewed.ref], dxMm: 0.5 });
    const out = r.structuredContent as { applied?: boolean; proposal?: string; reviewRequired?: string } | undefined;
    return { held: !r.isError && !!out?.proposal && out.applied === false && (await seqNow()) === seq, applied: !!out?.applied, why: out?.reviewRequired, error: r.isError ? text(r) : undefined };
  };
  const byToken = await fetch(`${base}/api/repos/${repoPath}`, { method: "PATCH", headers: { authorization: `Bearer ${owner.token}`, "content-type": "application/json" }, body: JSON.stringify({ settings: { agentReview: "review" } }) });
  const repoOn = await session("PATCH", `/api/repos/${repoPath}`, { settings: { agentReview: "review" } });
  const heldRepo = await tryEdit();
  const repoOff = await session("PATCH", `/api/repos/${repoPath}`, { settings: { agentReview: null } });
  const liveAgain = await tryEdit();
  check(
    "M27 review on the repo: a token can't set it; a session can; the edit is held, saying why; unset, live again",
    byToken.status === 403 && repoOn.status === 200 && heldRepo.held && /repo /.test(heldRepo.why ?? "") && repoOff.status === 200 && liveAgain.applied,
    { byToken: [byToken.status, await byToken.text()], repoOn: repoOn.status, heldRepo, liveAgain },
  );

  const made = await session("POST", `/api/orgs/${TEST_ORG}/folders`, { name: "Reviewed", slug: "reviewed" });
  const movedRepo = await session("PATCH", `/api/repos/${repoPath}`, { folder: "reviewed" });
  const movedPath = ((await movedRepo.json()) as { path?: string }).path;
  const folderOn = await session("PATCH", `/api/folders/${TEST_ORG}/reviewed`, { settings: { agentReview: "review" } });
  const heldFolder = await tryEdit();
  await session("PATCH", `/api/folders/${TEST_ORG}/reviewed`, { settings: { agentReview: null } });
  const orgId = ((await (await fetch(`${base}/api/orgs/${TEST_ORG}`, { headers: { cookie: owner.cookie } })).json()) as { org: { id: string } }).org.id;
  const badOrg = await session("POST", "/api/auth/organization/update", { organizationId: orgId, data: { agentReview: "sometimes" } });
  const orgOn = await session("POST", "/api/auth/organization/update", { organizationId: orgId, data: { agentReview: "review" } });
  const orgPage = (await (await fetch(`${base}/api/orgs/${TEST_ORG}`, { headers: { cookie: owner.cookie } })).json()) as { org: { agentReview: string } };
  const heldOrg = await tryEdit();
  const repoInfo = (await (await fetch(`${base}/api/repos/${movedPath}`, { headers: { cookie: owner.cookie } })).json()) as { agentReviewInherited?: { level: string }[] };
  await session("POST", "/api/auth/organization/update", { organizationId: orgId, data: { agentReview: "live" } });
  check(
    "M28 review on a folder the repo is in, then on the org: held each time; the repo's page says where",
    made.status === 201 && movedRepo.status === 200 && folderOn.status === 200 && heldFolder.held && /folder reviewed/.test(heldFolder.why ?? "") && badOrg.status === 400 && orgOn.ok && orgPage.org.agentReview === "review" && heldOrg.held && /org test/.test(heldOrg.why ?? "") && !!repoInfo.agentReviewInherited?.some((r) => r.level === "org"),
    { made: made.status, movedRepo: movedRepo.status, folderOn: folderOn.status, heldFolder, badOrg: badOrg.status, orgOn: orgOn.status, heldOrg, inherited: repoInfo.agentReviewInherited },
  );

  const keys = (await (await fetch(`${base}/api/auth/api-key/list`, { headers: { cookie: owner.cookie } })).json()) as { apiKeys?: { id: string; start: string | null }[] } | { id: string; start: string | null }[];
  const keyList = Array.isArray(keys) ? keys : (keys.apiKeys ?? []);
  // (the account has a token per sign-in the tests made: the agent's is the one its token starts as)
  const keyId = keyList.find((k) => !!k.start && owner.token.startsWith(k.start))?.id;
  const tokenSelf = await fetch(`${base}/api/me/tokens/${keyId}`, { method: "PATCH", headers: { authorization: `Bearer ${owner.token}`, "content-type": "application/json" }, body: JSON.stringify({ settings: { agentReview: null } }) });
  const tokenOn = await session("PATCH", `/api/me/tokens/${keyId}`, { settings: { agentReview: "review" } });
  const listedTokens = (await (await fetch(`${base}/api/me/tokens`, { headers: { cookie: owner.cookie } })).json()) as Record<string, { agentReview?: string }>;
  const heldToken = await tryEdit();
  const schUnderReview = await call(c2, "set_symbol_fields", { project: project.id, changes: [{ symbol: sym!.reference, fields: { Value: "AGENT-2" } }] });
  const schDryOk = await call(c2, "set_symbol_fields", { project: project.id, changes: [{ symbol: sym!.reference, fields: { Value: "AGENT-2" } }], dryRun: true });
  const tokenOff = await session("PATCH", `/api/me/tokens/${keyId}`, { settings: { agentReview: null } });
  check(
    "M29 review on the token: a token can't change it; held; GET /api/me/tokens lists it",
    !!keyId && tokenSelf.status === 403 && tokenOn.status === 200 && listedTokens[keyId!]?.agentReview === "review" && heldToken.held && /token /.test(heldToken.why ?? "") && tokenOff.status === 200,
    { keys: keyList.length, tokenSelf: tokenSelf.status, tokenOn: tokenOn.status, listedTokens, heldToken },
  );
  check("M30 a schematic under review: set_symbol_fields refused, dryRun allowed", !!schUnderReview.isError && /wait for review/.test(text(schUnderReview)) && !schDryOk.isError, {
    refused: text(schUnderReview),
  });

  // ---- M20: a viewer's agent
  const v = await client(viewer);
  const vRead = await call(v, "board_summary", { board: board.id });
  const vEdit = await call(v, "move_items", { board: board.id, items: [fp!.kiid === "" ? "x" : (s?.footprints[1]?.kiid ?? "")], dxMm: 1 });
  check("M20 a viewer's agent: reads, but edits refused", !vRead.isError && !!vEdit.isError && /can view board .* but not change it/.test(text(vEdit)), { edit: text(vEdit) });
  await v.close();
  await c2.close();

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
