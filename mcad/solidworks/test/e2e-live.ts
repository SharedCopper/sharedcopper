// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Live sync end to end against a real SharedCopper server (plans/mcad-sync.md step 6, last sub-step), in a hidden
// SolidWorks through SwHarness, on a test board someone linked on the board page (MCAD panel, Link SolidWorks):
//
//   SC_LINK=<link> SC_CODE_FILE=<file> SC_TOKEN_FILE=<file> [SC_ASM=<assembly>] node mcad/solidworks/test/e2e-live.ts <work dir>
//
// SC_CODE_FILE holds the link's code, SC_TOKEN_FILE an API token (Settings, API keys) of an account that can edit
// the board: it stands in for the person on the board page (the review's answer, the Auto-apply switch, Unlink:
// the MCAD panel's calls) and moves a footprint as an editor would (MCP move_items). SC_ASM skips the import and uses an
// assembly already imported from this link (link-import) and still in sync with the board: a real board can take half
// an hour to import (131 footprints and 703 pads: 34 minutes).
//
//  1. link and import; mates on the board's side, top, a top edge, a hole and a component (MateFixture.BuildAny)
//  2. pull (nothing new); SolidWorks moves component S: it goes for review, the review accepts it, the answer comes
//  3. live: the board moves component M (the one with the lid): applied in place, every mate kept
//  4. a new copper area goes in at once (auto-apply); a mixed proposal (copper + a move) waits for review
//  5. with Auto-apply off, a change to that copper area waits
//  6. everything put back: S and M where they were, the copper area deleted (auto-applied); Auto-apply on
//  7. unlink: live sync stops and forgets the link code
// What stays: the board's history of these edits (each undone), and nothing else. Exits 1 if any check fails.

import { execFile, spawn } from "node:child_process";
import { createWriteStream, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const harness = resolve(here, "../bin/harness/Debug/SwHarness.exe");
const work = resolve(process.argv[2] ?? join(here, "../bin/e2e-live"));
mkdirSync(work, { recursive: true });

const env = (k: string) => process.env[k] || (console.error(`${k} is required`), process.exit(2));
const LINK = env("SC_LINK").trim();
const CODE = readFileSync(env("SC_CODE_FILE"), "utf8").trim();
const TOKEN = readFileSync(env("SC_TOKEN_FILE"), "utf8").trim();
const m = /^(https?:\/\/[^/]+)\/api\/boards\/([^/]+)\/mcad\/([^/]+)\/?$/.exec(LINK);
if (!m) throw new Error(`not a link: ${LINK}`);
const [, ORIGIN, BOARD, PEER] = m;
const PEER_API = `${ORIGIN}/api/boards/${BOARD}/mcad/${PEER}`;

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

function run(...args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((done) =>
    execFile(harness, args, { encoding: "utf8", timeout: 3_600_000 }, (err, stdout, stderr) => {
      done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: `${stdout ?? ""}${stderr ?? ""}` });
    }),
  );
}

/** The board page's calls, as the token's account. */
async function api(method: string, path: string, body?: unknown) {
  const r = await fetch(`${PEER_API}${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

/** An MCP tool, as the token's account. */
async function mcp(name: string, args: Record<string, unknown>) {
  const r = await fetch(`${ORIGIN}/api/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`MCP ${name}: ${r.status} ${text}`);
  const json = (r.headers.get("content-type") ?? "").includes("event-stream")
    ? JSON.parse(text.split("\n").filter((l) => l.startsWith("data:")).pop()!.slice(5))
    : JSON.parse(text);
  if (json.error) throw new Error(`MCP ${name}: ${JSON.stringify(json.error)}`);
  const res = json.result;
  if (res.isError) throw new Error(`MCP ${name}: ${res.content?.map((c: { text?: string }) => c.text).join(" ")}`);
  return res.structuredContent ?? JSON.parse(res.content[0].text);
}

type Footprint = { ref?: string; kiid: string; xMm: number; yMm: number };
const footprints = async () => ((await mcp("board_summary", { board: BOARD })) as { footprints: Footprint[] }).footprints;
/** The board's zones and graphic shapes: a copper area without a net is a filled shape on its copper layer. */
const copper = async () => {
  const of = async (cls: string) => ((await mcp("find_items", { board: BOARD, class: cls })) as { items: { kiid: string }[] }).items.map((i) => i.kiid);
  return [...(await of("ZONE")), ...(await of("PCB_SHAPE"))];
};

/** What the test changed on the board and hasn't put back yet: undone on the server (as the page would) if it fails. */
const undo = new Map<string, () => Promise<unknown>>();

/** Accept every waiting change of the peer (the review's Apply), or none. */
async function review(accept: boolean) {
  const r = (await api("GET", "/review")) as { proposals: { n: number }[]; changes: { key: string; what: string; ok: boolean }[] };
  const proposals = r.proposals.map((p) => p.n);
  if (!proposals.length) return { proposals, changes: [] as string[], result: null };
  const result = await api("POST", "/review/answer", { accept: accept ? r.changes.filter((c) => c.ok).map((c) => c.key) : [], proposals, by: "e2e-live" });
  return { proposals, changes: r.changes.map((c) => c.what), result };
}

// ---- The live harness: its stdout lines, and waiting for one
const lines: { t: number; text: string }[] = [];
let seen = 0;
const waiters: (() => void)[] = [];
// A footprint's move brings each of its pads too (a 100-pin connector: 101 changes, a minute and a half to apply)
function waitFor(re: RegExp, ms = 600_000): Promise<{ t: number; text: string } | null> {
  return new Promise((done) => {
    const from = seen;
    const look = () => {
      for (let i = from; i < lines.length; i++)
        if (re.test(lines[i].text)) {
          seen = i + 1;
          done(lines[i]);
          return true;
        }
      return false;
    };
    if (look()) return;
    const poke = () => {
      if (look()) {
        clearTimeout(timer);
        waiters.splice(waiters.indexOf(poke), 1);
      }
    };
    const timer = setTimeout(() => {
      waiters.splice(waiters.indexOf(poke), 1);
      done(null);
    }, ms);
    waiters.push(poke);
  });
}
async function quiet(ms = 3000) {
  for (let n = -1; n !== lines.length; ) {
    n = lines.length;
    await new Promise((r) => setTimeout(r, ms));
  }
  seen = lines.length;
}
const last = (re: RegExp) => lines.filter((l) => re.test(l.text)).pop()?.text;

let live: ReturnType<typeof spawn> | null = null;
const say = (cmd: string) => live!.stdin!.write(cmd + "\n");
let asm = "";
try {
  const peer = await api("GET", "");
  check("the link's peer, through the board page's API", peer?.id === PEER && peer.link === "api", `${peer?.name}, autoApply ${peer?.autoApply}`);
  const before = await footprints();

  // 1
  if (process.env.SC_ASM) asm = resolve(process.env.SC_ASM);
  else {
    const into = join(work, `board-${Date.now()}`);
    const imp = await run("link-import", LINK, CODE, into, "e2e");
    check("link and import", imp.code === 0 && /ok {3}import/.test(imp.out), imp.out.split("\n").filter((l) => /ok|FAIL|Exception/.test(l)).join(" | "));
    asm = join(into, "e2e.SLDASM");
  }
  const dir = dirname(asm);
  const listed = (await run("components", asm)).out.split("\n");
  const box = listed.map((l) => /^board (\S+) (\S+) (\S+) (\S+)/.exec(l.trim())).find((x) => !!x);
  if (!box) throw new Error("the assembly has no board outline");
  const comps = listed
    .map((l) => /^component (\S+) (\S+) (\S+) (top|bottom)/.exec(l.trim()))
    .filter((x): x is RegExpExecArray => !!x)
    .map((x) => ({ ref: x[1], x: Number(x[2]), y: Number(x[3]), top: x[4] === "top" }));
  // Mounting holes (H1...) last: they're holes in the board too, a poor stand-in for a component.
  const hole = (ref: string) => Number(/^H\d/.test(ref));
  const tops = comps.filter((c) => c.top && before.some((f) => f.ref === c.ref)).sort((a, b) => hole(a.ref) - hole(b.ref));
  if (tops.length < 2) throw new Error(`the test board needs two top-side footprints; it has ${tops.map((c) => c.ref).join(", ") || "none"}`);
  const M = tops[0].ref;
  const S = tops[1].ref;
  // The copper area goes on the board (some parts may sit off it)
  const cx = (Number(box[1]) + Number(box[3])) / 2;
  const cy = (Number(box[2]) + Number(box[4])) / 2;
  console.log(`     board ${BOARD}: ${comps.length} components; M = ${M} (moved on the board, lid on it), S = ${S} (moved in SolidWorks)`);
  const snapshot = join(dir, "mates.txt");
  const mb = await run("mates-build-any", asm, snapshot, M);
  check("mates added", mb.code === 0 && /none in error/.test(mb.out), mb.out.split("\n").filter((l) => /^mate |ok|FAIL|Exception/.test(l)).join(" | "));

  // 2
  const pull = await run("link-pull", asm);
  check("pull", pull.code === 0, pull.out.split("\n").filter((l) => /In sync|Applied|ok|FAIL|Exception/.test(l)).join(" | "));

  const trace = createWriteStream(join(work, "live-harness.log"));
  live = spawn(harness, ["live", asm], { stdio: ["pipe", "pipe", "pipe"] });
  let partial = "";
  live.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
    trace.write(chunk);
    partial += chunk;
    const parts = partial.split(/\r?\n/);
    partial = parts.pop()!;
    for (const p of parts) {
      const x = /^\[(\d+) ms\] (.*)$/.exec(p);
      lines.push({ t: x ? Number(x[1]) : NaN, text: x ? x[2] : p });
      if (/FAIL|Exception/.test(p)) console.log("     harness: " + p);
    }
    for (const w of [...waiters]) w();
  });
  live.stderr!.setEncoding("utf8").on("data", (chunk: string) => trace.write(chunk));
  const hello = await waitFor(/^live: event hello/);
  check("live: connected to the server's stream", !!hello, hello?.text);
  await waitFor(/^live: pulled: /);
  await quiet();

  say(`nudge ${S} 2 0`);
  const sent = await waitFor(/^live: Sent 1 change\(s\) for review/);
  check(`SolidWorks moves ${S}: sent for review`, !!sent, sent?.text ?? last(/Sent|failed/));
  const rv = await review(true);
  undo.set(S, () => mcp("move_items", { board: BOARD, items: [S], dxMm: -2, dyMm: 0, note: "MCAD e2e test: put back" }));
  check(`the review lists ${S}'s move, and applies it`, rv.changes.some((w) => w.includes(S)) && !!rv.result, `${rv.changes.join(", ")} -> ${JSON.stringify(rv.result)}`);
  const took = await waitFor(/^live: answers: .*1 accepted/);
  check("the board's answer comes back as an event and is taken", !!took, took?.text ?? last(/answers|failed/));
  const moved = (await footprints()).find((f) => f.ref === S)!;
  const was = before.find((f) => f.ref === S)!;
  check(`${S} moved on the board`, Math.abs(moved.xMm - was.xMm - 2) < 1e-3 && Math.abs(moved.yMm - was.yMm) < 1e-3, `(${was.xMm}, ${was.yMm}) -> (${moved.xMm}, ${moved.yMm})`);
  await quiet();

  // 3
  await mcp("move_items", { board: BOARD, items: [M], dxMm: 1.5, dyMm: -1, note: "MCAD e2e test: moved, then moved back" });
  undo.set(M, () => mcp("move_items", { board: BOARD, items: [M], dxMm: -1.5, dyMm: 1, note: "MCAD e2e test: moved back" }));
  // The footprint and each of its pads
  const applied = await waitFor(/^live: Applied the board's changes: \d+ accepted\.$/);
  check(`the board moves ${M}: applied in SolidWorks, live`, !!applied, applied?.text ?? last(/Applied|held|failed/));
  say(`mates ${snapshot}`);
  const kept = await waitFor(/^mates /);
  check("every mate kept", kept?.text === "mates ok", kept?.text);
  await quiet();

  // 4
  const copperBefore = await copper();
  const [x0, y0] = [Math.round(cx) - 2, Math.round(cy) - 2];
  say(`copper ${x0} ${y0} ${x0 + 4} ${y0 + 4} -`);
  const feature = /^feature (\d+)/.exec((await waitFor(/^feature \d+/))?.text ?? "")?.[1] ?? "0";
  const auto = await waitFor(/^live: Sent 1 change\(s\): applied on the board \(1 accepted\)/);
  check("a new copper area goes in at once (auto-apply)", !!auto, auto?.text ?? last(/Sent|failed/));
  const made = (await copper()).filter((k) => !copperBefore.includes(k));
  if (made.length) undo.set("copper", () => mcp("delete_items", { board: BOARD, items: made, note: "MCAD e2e test: put back" }));
  await waitFor(/^live: answers: /);
  await quiet();

  say("busy on");
  say(`nudge ${S} -2 0`);
  say(`drag ${feature} ${x0 + 4} ${y0 + 4} ${x0 + 5} ${y0 + 5}`);
  await waitFor(/^done drag/);
  say("send-whole");
  const whole = await waitFor(/^send-whole: /);
  check("a mixed proposal (copper + a move) waits for review", !!whole && /Sent 2 change\(s\) for review/.test(whole.text), whole?.text);
  const rv2 = await review(true);
  check("the review lists both, and applies them", rv2.changes.length === 2 && !!rv2.result, `${rv2.changes.join(", ")} -> ${JSON.stringify(rv2.result)}`);
  undo.delete(S); // back where it was
  say("busy off");
  await waitFor(/^live: answers: .*2 accepted/);
  await quiet();

  // 5
  await api("PATCH", "", { autoApply: false });
  undo.set("autoApply", () => api("PATCH", "", { autoApply: true }));
  say(`drag ${feature} ${x0 + 5} ${y0 + 5} ${x0 + 4} ${y0 + 4}`);
  const off = await waitFor(/^live: Sent 1 change\(s\)/);
  check("Auto-apply off: a change to SolidWorks' own copper waits", !!off && /for review/.test(off.text), off?.text);
  const rv3 = await review(true);
  check("the review lists it, and applies it", rv3.changes.length === 1 && !!rv3.result, `${rv3.changes.join(", ")} -> ${JSON.stringify(rv3.result)}`);
  await waitFor(/^live: answers: .*1 accepted/);
  await api("PATCH", "", { autoApply: true });
  undo.delete("autoApply");
  await quiet();

  // 6
  await undo.get(M)!();
  undo.delete(M);
  const back = await waitFor(/^live: Applied the board's changes: \d+ accepted\.$/);
  say(`mates ${snapshot}`);
  const kept2 = await waitFor(/^mates /);
  check(`the board moves ${M} back: applied, every mate kept`, !!back && kept2?.text === "mates ok", `${back?.text}; ${kept2?.text}`);
  await quiet();
  say(`delete ${feature}`);
  const gone = await waitFor(/^live: Sent 1 change\(s\): applied on the board \(1 accepted\)/);
  check("deleting SolidWorks' copper area goes in at once", !!gone, gone?.text ?? last(/Sent|failed/));
  if (gone) undo.delete("copper");
  await waitFor(/^live: answers: /);
  await quiet();
  const after = await footprints();
  const same = before.every((f) => after.some((g) => g.kiid === f.kiid && Math.abs(g.xMm - f.xMm) < 1e-3 && Math.abs(g.yMm - f.yMm) < 1e-3)) && after.length === before.length;
  const copperAfter = await copper();
  check("the board's zones and shapes are as they were", copperAfter.length === copperBefore.length && copperAfter.every((k) => copperBefore.includes(k)), `${copperBefore.length} -> ${copperAfter.length}`);
  check("the board's footprints are where they were", same, after.filter((g) => !before.some((f) => f.kiid === g.kiid && f.xMm === g.xMm && f.yMm === g.yMm)).map((g) => `${g.ref} (${g.xMm}, ${g.yMm})`).join(", "));

  // 7
  await api("DELETE", "");
  const unlinked = await waitFor(/^live: event unlinked/);
  say("status");
  const state = await waitFor(/^state /);
  check("unlink: live sync stops", !!unlinked && state?.text === "state unlinked", state?.text);
  say("quit");
  const stopped = await waitFor(/^stopped; link code /);
  check("unlink: the link code is forgotten", stopped?.text === "stopped; link code forgotten", stopped?.text);
} catch (e) {
  failed++;
  console.log(`FAIL ${(e as Error).stack ?? e}`);
} finally {
  // Whatever wasn't put back: put it back on the server (and say so)
  for (const [what, u] of [...undo].reverse()) {
    try {
      await u();
      console.log(`     put back after a failure: ${what}`);
    } catch (e) {
      console.log(`LEFT ON THE BOARD (couldn't put back): ${what}: ${(e as Error).message}`);
    }
  }
  if (live && live.exitCode === null) {
    say("quit");
    await new Promise((r) => setTimeout(r, 15_000));
    if (live.exitCode === null) live.kill();
  }
}
process.exit(failed ? 1 : 0);
