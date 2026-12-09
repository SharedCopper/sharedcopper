// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Hosting phase 1: idle documents are closed and reopen on their next use (server/src/doc-host.ts,
// plans/hosting-phase1.md).
//
//  1. store level (this process's core, data.ts): a document in use is not closed (a lease, a client,
//     a running job: DRC on the board and ERC on the schematic, each started by a client that then
//     left), and is closed once idle, its snapshot first; it reopens at the same seq with the same
//     save, its history and a version rebuilt as before; a job on the reopened document works
//  2. memory and reopen time, in a fresh process per document kind (--measure): copies of one document
//     opened one after another, each closed before the next (the core's memory a closed document held
//     goes back to its allocator, and the next one takes it), then all of them kept open: the process's
//     growth per document both ways (RSS; the wasm memory never shrinks, so what closing gives back is
//     what the next document does not add), and the time to reopen one from the snapshot its close
//     wrote. On the ESP-XB2 head (the live project's copy with its history, --data) and on vme-wren
//  3. the server (main.ts, DOC_IDLE_S=1), every path that reopens a closed document: a page reconnecting
//     with resume (and a group it sent just before it lost the connection), git clone and push, an
//     import, the history (a page, a name, an old version's download, the same bytes as before), the
//     project download and the BOM export; /healthz counts the open documents
//
//   node --expose-gc server/test/unload-test.ts --core <dir> --fonts <dir> --fixture <esp-xb2-import> \
//     [--data <a data dir with the ESP-XB2 project>] [--vme <vme-wren.kicad_pcb>] --out <dir>
// Writes <out>/results.json; exits 1 if any check fails.

import { execFile, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { WebSocket } from "ws";
import type { CanonicalOp, CapturedOp, ServerMessage } from "../../app/src/collab/protocol.ts";
import { loadCore, type KiCadCore } from "../src/core.ts";
import { openData, type Data } from "../src/data.ts";
import { testRepo, testSession, TEST_ORG, withTestAccount } from "./test-org.ts";
import type { DocLease } from "../src/doc-host.ts";
import { JobRunner } from "../src/jobs.ts";
import type { DocSession } from "../src/session.ts";

const { values: opt } = parseArgs({
  options: {
    core: { type: "string" },
    fonts: { type: "string" },
    fixture: { type: "string" },
    data: { type: "string" },
    vme: { type: "string" },
    out: { type: "string" },
    port: { type: "string", default: "8797" },
    // child mode: measure one document
    measure: { type: "string" },
    ids: { type: "string" },
  },
});
for (const k of ["core", "out"] as const) if (!opt[k]) throw new Error(`--${k} is required`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const out = resolve(opt.out!);
const J = JSON.parse;
const gc = (globalThis as { gc?: () => void }).gc;
if (!gc) throw new Error("run with node --expose-gc");
const mb = (n: number) => +(n / 1048576).toFixed(1);
const mem = () => {
  gc();
  gc();
  const m = process.memoryUsage();
  // external: memory outside V8's heap, the core's wasm memory most of it
  return { rss: m.rss, heap: m.heapUsed, ext: m.external };
};
const quiet = () => {};
const coreOptions = { coreDir: opt.core!, fontsDir: opt.fonts, threads: 4 };
const dataOpts = (dataDir: string) => ({ core: null as unknown as KiCadCore, jobs: null as unknown as JobRunner, dataDir, revision: null, snapshotEvery: 1e9, snapshotIntervalMs: 1e12, checkpointEvery: 200, idleMs: 0, log: quiet });

// ---- 2, in a child process: copies of a document (a board, or a project's two documents)
if (opt.measure) {
  const core = await loadCore(coreOptions);
  const jobs = new JobRunner(coreOptions);
  const d = await openData({ ...dataOpts(opt.measure), core, jobs });
  const docsOf = (id: string) => (d.projects!.has(id) ? [`sch:${id}`, d.projects!.meta(id).board!] : [id]);
  const open = async (id: string) => {
    const t = performance.now();
    const leases = await Promise.all(docsOf(id).map(async (doc) => (await d.host.acquire(doc))!));
    return { leases, ms: Math.round(performance.now() - t) };
  };
  const close = (leases: DocLease[]) => {
    for (const l of leases) l.release();
    return d.host.closeIdle(Date.now(), 0).length;
  };
  const ids = opt.ids!.split(",");
  const m0 = mem();
  // 1. Each document opened, then closed (as the idle timer does), one after another: the core's
  // memory a closed document held goes back to its allocator, and the next one takes it
  const seqs: number[][] = [];
  const unloaded: { id: string; openMs: number; rssMB: number; heapMB: number; extMB: number }[] = [];
  for (const id of ids) {
    const r = await open(id);
    seqs.push(r.leases.map((l) => l.doc.seq));
    const m = mem();
    close(r.leases);
    unloaded.push({ id, openMs: r.ms, rssMB: mb(m.rss - m0.rss), heapMB: mb(m.heap - m0.heap), extMB: mb(m.ext - m0.ext) });
  }
  const afterUnloaded = mem();
  // 2. The first one reopened (from the snapshot its close wrote) and closed again, several times:
  // the time, and what each cycle leaves behind (after the close)
  const reopenMs: number[] = [];
  const cycles: { rssMB: number; heapMB: number; extMB: number }[] = [];
  let reopenSeqs: number[] = [];
  for (let i = 0; i < 6; i++) {
    const r = await open(ids[0]);
    reopenMs.push(r.ms);
    reopenSeqs = r.leases.map((l) => l.doc.seq);
    close(r.leases);
    const m = mem();
    cycles.push({ rssMB: mb(m.rss - m0.rss), heapMB: mb(m.heap - m0.heap), extMB: mb(m.ext - m0.ext) });
  }
  // 3. Every one opened and kept open (no idle close): what they hold together
  const kept: { id: string; rssMB: number; heapMB: number; extMB: number }[] = [];
  const leases: DocLease[] = [];
  for (const id of ids) {
    leases.push(...(await open(id)).leases);
    const m = mem();
    kept.push({ id, rssMB: mb(m.rss - m0.rss), heapMB: mb(m.heap - m0.heap), extMB: mb(m.ext - m0.ext) });
  }
  const allOpen = mem();
  const freed = close(leases);
  const afterClose = mem();
  const docs = ids.map((id) => docsOf(id));
  d.host.close();
  d.db!.close();
  await jobs.close();
  const n = ids.length;
  console.log(
    `MEASURE ${JSON.stringify({
      docs,
      seqs,
      reopenSeqs,
      reopenMs,
      cycles,
      // What one open/close cycle of the same document leaves behind (the last cycles' mean)
      leftPerCycleRssMB: +((cycles[5].rssMB - cycles[2].rssMB) / 3).toFixed(1),
      leftPerCycleExtMB: +((cycles[5].extMB - cycles[2].extMB) / 3).toFixed(1),
      unloaded,
      kept,
      // The process's growth per document after the second (one-time costs are in the first two: the
      // first open of a kind of document, and the allocator's first reuse)
      growthPerDocUnloadedMB: +((unloaded[n - 1].rssMB - unloaded[1].rssMB) / (n - 2)).toFixed(1),
      growthPerDocKeptMB: +((kept[n - 1].rssMB - kept[1].rssMB) / (n - 2)).toFixed(1),
      heapPerDocKeptMB: +((allOpen.heap - afterUnloaded.heap) / 1048576 / (n - 1)).toFixed(2),
      extPerDocKeptMB: +((allOpen.ext - afterUnloaded.ext) / 1048576 / (n - 1)).toFixed(1),
      closedAtEnd: freed,
      heapFreedAtEndMB: mb(allOpen.heap - afterClose.heap),
      rssAfterCloseMB: mb(afterClose.rss - m0.rss),
    })}`,
  );
  process.exit(0);
}

for (const k of ["fixture"] as const) if (!opt[k]) throw new Error(`--${k} is required`);
mkdirSync(out, { recursive: true });
if (readdirSync(out).length) throw new Error(`${out} is not empty`);
type Core = KiCadCore & { editSetProps(h: number, kiid: string, json: string): string; schEditSetProps(h: number, kiid: string, json: string): string };
const core = (await loadCore(coreOptions)) as Core;
const jobs = new JobRunner(coreOptions);
const { zipSync, unzipSync } = createRequire(join(root, "server/src/main.ts"))("fflate") as typeof import("fflate");
const checks: { name: string; ok: boolean; detail?: unknown }[] = [];
const results: Record<string, unknown> = { checks };
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks.push({ name, ok, ...(detail !== undefined ? { detail } : {}) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail !== undefined ? ` ${JSON.stringify(detail).slice(0, 700)}` : ""}`);
};
const log = (msg: string) => console.log(`[${new Date().toISOString().slice(11, 19)}Z] ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

function readTree(dir: string) {
  const files: Record<string, Uint8Array> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      if (name === ".git") continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else files[relative(dir, p).split("\\").join("/")] = new Uint8Array(readFileSync(p));
    }
  };
  walk(dir);
  return files;
}
const fixture = readTree(join(opt.fixture!, "live"));

/** A client of a document in this process: a fake socket keeping what the server sends. */
function fakeClient(s: DocSession, name: string) {
  const msgs: ServerMessage[] = [];
  const ws = { readyState: 1, OPEN: 1, send: (t: string) => msgs.push(J(t) as ServerMessage), close() {} };
  const client = s.join(ws as never, { clientId: randomUUID(), name, color: "#888888" }, { revision: null });
  return { msgs, client };
}
const until = async (f: () => boolean, ms = 120000) => {
  const t = Date.now();
  while (!f()) {
    if (Date.now() - t > ms) return false;
    await sleep(20);
  }
  return true;
};

let status = 0;
let server: (ChildProcess & { lines: string[] }) | null = null;
try {
  // ---- 1. store level
  const dir1 = join(out, "store-data");
  let d: Data = await openData({ ...dataOpts(dir1), core, jobs });
  const meta = await d.projects!.create({ files: new Map(Object.entries(fixture).map(([p, x]) => [`esp-xb2-head/${p}`, x])), title: "Unload test", repo: await testRepo(d.db!) });
  const schId = `sch:${meta.id}`;
  const boardId = meta.board!;
  {
    let lease = (await d.host.acquire(boardId))!;
    const board = lease.doc;
    check("a document with a lease stays open", d.host.closeIdle(Date.now() + 1e9, 0).length === 0 && d.host.peek(boardId) === board);
    // A client's edit, then DRC started by it, and the client gone before the job ends
    const c = fakeClient(board, "Bob");
    const h = board.copyNow("bob");
    const target = (J(core.listItems(h, "FOOTPRINT", 0)) as { kiid: string }[])[0].kiid;
    const r = J(core.editSetProps(h, target, JSON.stringify({ Value: "UNLOAD-1" }))) as { ok: boolean; ops: CapturedOp[] };
    board.model.free(h);
    board.handle(c.client, { t: "ops", gid: randomUUID(), baseSeq: board.seq, ops: r.ops, sentAt: Date.now() });
    const seqEdited = board.seq;
    board.handle(c.client, { t: "job", jid: "drc-1", kind: "drc" });
    board.leave(c.client);
    lease.release();
    const whileJob = { running: board.jobsRunning, closed: d.host.closeIdle(Date.now() + 1e9, 0) };
    check("a document with a running job (DRC, its client gone) stays open", whileJob.running === 1 && whileJob.closed.length === 0 && !!d.host.peek(boardId), whileJob);
    await until(() => c.msgs.some((m) => m.t === "job" && m.status !== "running") || board.jobsRunning === 0);
    const done = board.lastDrc;
    check("the job finished on the open document, pinned to its seq", !!done && done.seq === seqEdited && board.jobsRunning === 0, { seq: done?.seq, seqEdited });
    const saveBefore = board.save().data;
    const histBefore = JSON.stringify(board.history(undefined, 20).versions);
    const atOne = board.save(1).data;
    check("a document idle for less than the idle time stays open", d.host.closeIdle(Date.now(), 60_000).length === 0);
    const closed = d.host.closeIdle(Date.now() + 1e9, 0);
    check("once idle (no lease, client or job) it is closed, its snapshot written first", closed.includes(boardId) && !d.host.peek(boardId) && board.groupsSinceSnapshot === 0, closed);
    lease = (await d.host.acquire(boardId))!;
    const reopened = lease.doc;
    check(
      "it reopens on the next use: the same seq, save, history and old version",
      reopened !== board && reopened.seq === seqEdited && same(reopened.save().data, saveBefore) && JSON.stringify(reopened.history(undefined, 20).versions) === histBefore && same(reopened.save(1).data, atOne),
      { seq: reopened.seq, startedFrom: reopened.startedFrom },
    );
    // A job on the reopened document
    const c2 = fakeClient(reopened, "Bob");
    reopened.handle(c2.client, { t: "job", jid: "drc-2", kind: "drc" });
    await until(() => c2.msgs.some((m) => m.t === "job" && m.status === "done"));
    check("a job on the reopened document works", c2.msgs.some((m) => m.t === "job" && m.status === "done" && m.seq === seqEdited));
    reopened.leave(c2.client);
    lease.release();
  }
  {
    // The schematic: ERC started by a client that leaves at once
    const lease = (await d.host.acquire(schId))!;
    const sch = lease.doc;
    const c = fakeClient(sch, "Alice");
    sch.handle(c.client, { t: "job", jid: "erc-1", kind: "erc" });
    sch.leave(c.client);
    lease.release();
    const kept = d.host.closeIdle(Date.now() + 1e9, 0);
    check("a schematic with a running ERC stays open", !kept.includes(schId) && !!d.host.peek(schId), kept);
    await until(() => sch.jobsRunning === 0);
    check("then the ERC ends and the schematic closes", !!sch.lastErc && d.host.closeIdle(Date.now() + 1e9, 0).includes(schId));
  }
  d.host.close();
  d.db!.close();

  // ---- 2. memory and reopen time, each in a fresh process
  const measure = (dataDir: string, ids: string[]) => {
    const r = spawnSync(process.execPath, ["--expose-gc", fileURLToPath(import.meta.url), "--core", opt.core!, ...(opt.fonts ? ["--fonts", opt.fonts] : []), "--out", out, "--measure", dataDir, "--ids", ids.join(",")], { encoding: "utf8", maxBuffer: 64 << 20 });
    const line = r.stdout.split("\n").find((l) => l.startsWith("MEASURE "));
    if (!line) throw new Error(`measure ${ids[0]}: exit ${r.status}: ${r.stderr.slice(-2000)}`);
    return J(line.slice(8)) as Record<string, unknown>;
  };
  const memory: Record<string, unknown> = {};
  {
    // The ESP-XB2 head with the live project's history (or the fixture's, fresh), and a second copy
    const dir = join(out, "esp-data");
    if (opt.data) cpSync(opt.data, dir, { recursive: true });
    d = await openData({ ...dataOpts(dir), core, jobs });
    const projects = d.projects!.list();
    const a = projects.find((p) => p.name === "esp-xb2-head")?.id ?? (await d.projects!.create({ files: new Map(Object.entries(fixture).map(([p, x]) => [`esp-xb2-head/${p}`, x])), repo: await testRepo(d.db!) })).id;
    // A second project of the same files, as uploaded
    const copyFiles = new Map<string, Uint8Array>();
    for (const f of d.projects!.meta(a).files) copyFiles.set(`esp-xb2-head/${f.path}`, (await d.projects!.file(a, f.path))!);
    const copies: string[] = [];
    for (let i = 1; i < 6; i++) copies.push((await d.projects!.create({ files: copyFiles, title: `Copy ${i}`, repo: await testRepo(d.db!) })).id);
    d.host.close();
    d.db!.close();
    memory.esp = measure(dir, [a, ...copies]);
    log(`ESP-XB2: ${JSON.stringify(memory.esp)}`);
  }
  if (opt.vme) {
    const dir = join(out, "vme-data");
    d = await openData({ ...dataOpts(dir), core, jobs });
    const pcb = readFileSync(opt.vme);
    const proPath = opt.vme.replace(/\.kicad_pcb$/, ".kicad_pro");
    const pro = existsSync(proPath) ? readFileSync(proPath) : null;
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await d.boards!.create({ pcb, pro, fileName: "vme-wren.kicad_pcb", title: `Copy ${i}`, repo: await testRepo(d.db!) })).id);
    d.host.close();
    d.db!.close();
    memory.vme = measure(dir, ids);
    log(`vme-wren: ${JSON.stringify(memory.vme)}`);
  }
  results.memory = memory;
  for (const [k, m] of Object.entries(memory) as [string, Record<string, unknown>][]) {
    check(
      `${k}: reopens at the same seqs; opened one after another with each closed, the process grows at most half what keeping them open costs`,
      JSON.stringify((m.seqs as number[][])[0]) === JSON.stringify(m.reopenSeqs) && (m.growthPerDocUnloadedMB as number) * 2 <= (m.growthPerDocKeptMB as number),
      { growthPerDocUnloadedMB: m.growthPerDocUnloadedMB, growthPerDocKeptMB: m.growthPerDocKeptMB, reopenMs: m.reopenMs },
    );
  }

  // ---- 3. the server, every path that reopens a closed document
  const port = Number(opt.port);
  const base = `http://127.0.0.1:${port}`;
  const dir3 = join(out, "server-data");
  const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(out, "gitconfig"), GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", GIT_CEILING_DIRECTORIES: dirname(out) };
  writeFileSync(join(out, "gitconfig"), "[init]\n\tdefaultBranch = master\n");
  // Asynchronous: a git command that blocked this process (spawnSync) for longer than the server's keep-alive
  // timeout (5 s; a clone renders first) left fetch's pooled socket closed under it ("fetch failed": "other
  // side closed")
  const gitOk = async (cwd: string, args: string[]) => {
    try {
      const r = await promisify(execFile)("git", ["-c", "user.name=Carol", "-c", "user.email=carol@example.com", ...gitAuth, ...args], { cwd, env: gitEnv, encoding: "utf8" });
      return r.stdout + r.stderr;
    } catch (e) {
      throw new Error(`git ${args.join(" ")}: ${(e as { stderr?: string }).stderr ?? e}`);
    }
  };
  // Signed in as Test: this process's fetch, the WebSocket and git (a token as the password)
  const args = withTestAccount([join(root, "server/src/main.ts"), "--core", opt.core!, "--port", String(port), "--data", dir3, ...(opt.fonts ? ["--fonts", opt.fonts] : [])]);
  const gitAuth = ["-c", `http.extraHeader=Authorization: Basic ${Buffer.from(`git:${testSession().token}`).toString("base64")}`];
  const s = spawn(process.execPath, args, {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, DOC_IDLE_S: "1", SHAREDCOPPER_REVISION: "unload-test" },
  });
  server = Object.assign(s, { lines: [] as string[] });
  s.stdout!.on("data", (x) => server!.lines.push(String(x)));
  s.stderr!.on("data", (x) => server!.lines.push(String(x)));
  if (!(await until(() => server!.lines.join("").includes("listening on"), 120000))) throw new Error(`the server did not start: ${server.lines.join("")}`);
  const health = async () => (await (await fetch(`${base}/healthz`)).json()) as { open: number };
  /** Wait until every document is closed (DOC_IDLE_S=1: within a couple of seconds). */
  const allClosed = async () => {
    const t = Date.now();
    while ((await health()).open > 0) {
      if (Date.now() - t > 30000) return false;
      await sleep(200);
    }
    return true;
  };
  const up = new FormData();
  up.set("zip", new Blob([zipSync(Object.fromEntries(Object.entries(fixture).map(([p, x]) => [`esp-xb2-head/${p}`, x])))]), "esp-xb2-head.zip");
  up.set("org", TEST_ORG);
  const created = (await (await fetch(`${base}/api/projects`, { method: "POST", body: up })).json()) as { id: string; board: string; gitUrl: string };
  const sch = `sch:${created.id}`;

  // A page: hello, an edit, then its connection lost right after it sent another group
  const projectFiles = Object.fromEntries(Object.entries(fixture).filter(([p]) => !p.endsWith(".kicad_pcb")));
  const connect = (resume?: { seq: number; gid: string | null; pending: string[] }) =>
    new Promise<{ ws: WebSocket; welcome: Record<string, unknown>; msgs: Record<string, unknown>[] }>((ok, fail) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/collab`, { headers: { cookie: testSession().cookie } });
      const msgs: Record<string, unknown>[] = [];
      ws.once("error", fail);
      ws.on("message", (x) => {
        const m = J(String(x)) as Record<string, unknown>;
        if (m.t === "welcome") ok({ ws, welcome: m, msgs });
        else msgs.push(m);
      });
      ws.once("open", () => ws.send(JSON.stringify({ t: "hello", doc: sch, clientId: "alice-page", name: "Alice", color: "#888888", ...(resume ? { resume } : {}) })));
    });
  const p1 = await connect();
  const files: Record<string, Uint8Array> = { ...projectFiles };
  for (const [p, t] of Object.entries(J(Buffer.from(p1.welcome.board as string, "base64").toString("utf8")) as Record<string, string>)) files[p] = new TextEncoder().encode(t);
  const h = core.schLoad(files, "esp-xb2-head.kicad_sch");
  const symbols = (J(core.schListItems(h, "", 0)) as { kiid: string; class: string; ref?: string }[]).filter((i) => i.class === "SCH_SYMBOL" && i.ref && !i.ref.startsWith("#"));
  const edit = (ws: WebSocket, kiid: string, value: string, baseSeq: number) => {
    const r = J(core.schEditSetProps(h, kiid, JSON.stringify({ Value: value }))) as { ok: boolean; ops: CapturedOp[] };
    const gid = randomUUID();
    ws.send(JSON.stringify({ t: "ops", gid, baseSeq, ops: r.ops, sentAt: Date.now() }));
    return gid;
  };
  const g1 = edit(p1.ws, symbols[0].kiid, "RESUME-1", 0);
  await until(() => p1.msgs.some((m) => m.t === "ops" && m.gid === g1));
  const g2 = edit(p1.ws, symbols[1].kiid, "RESUME-2", 1);
  p1.ws.close(); // gone, right after its second group
  const closed1 = await allClosed();
  const p2 = await connect({ seq: 1, gid: g1, pending: [g2] });
  const resume = p2.welcome.resume as { accepted: string[]; items: CanonicalOp[] } | undefined;
  check(
    "a page reconnecting after its document closed resumes: no whole document, its lost group sequenced, the changed item",
    closed1 && !p2.welcome.board && !!resume && resume.accepted.join() === g2 && p2.welcome.seq === 2 && resume.items.some((i) => i.kiid === symbols[1].kiid),
    { closed1, seq: p2.welcome.seq, accepted: resume?.accepted, items: resume?.items.length },
  );
  p2.ws.close();
  core.schFree(h);

  // The history and an old version, before and after a close
  const boardAt0 = new Uint8Array(await (await fetch(`${base}/api/boards/${created.board}/download?format=native&seq=0`)).arrayBuffer());
  const schAt1 = await (await fetch(`${base}/api/projects/${created.id}/schematic?seq=1`)).text();
  const closed2 = await allClosed();
  const hist = (await (await fetch(`${base}/api/projects/${created.id}/schematic/history`)).json()) as { versions: { seq: number; summary: string }[] };
  const named = await fetch(`${base}/api/projects/${created.id}/schematic/history/names/2`, { method: "PUT", body: JSON.stringify({ name: "After the close", by: "Alice" }) });
  await allClosed();
  const boardAt0b = new Uint8Array(await (await fetch(`${base}/api/boards/${created.board}/download?format=native&seq=0`)).arrayBuffer());
  await allClosed();
  const schAt1b = await (await fetch(`${base}/api/projects/${created.id}/schematic?seq=1`)).text();
  check(
    "history after a close: the page, a name, old versions (the same bytes as before)",
    closed2 && hist.versions[0].seq === 2 && named.status === 200 && same(boardAt0, boardAt0b) && schAt1 === schAt1b,
    { versions: hist.versions.length, named: named.status },
  );

  // Git: clone after a close, a push after another
  await allClosed();
  const clone = join(out, "clone");
  await gitOk(out, ["clone", `${base}${created.gitUrl}`, "clone"]);
  await allClosed();
  const lib = join(clone, "lib/ESP-XB2.pretty/Castellated_1x1.kicad_mod");
  writeFileSync(lib, readFileSync(lib, "utf8").replace(/\(descr "/, '(descr "pushed '));
  await gitOk(clone, ["commit", "-am", "After a close"]);
  const pushed = await gitOk(clone, ["push"]);
  check("git after a close: a clone with the edits, and a push", readFileSync(join(clone, "esp-xb2-head.kicad_sch"), "utf8").includes("RESUME-2") && /SharedCopper: imported/.test(pushed), pushed.split("\n")[0]);

  // An import, the project download and the BOM, each after a close
  await allClosed();
  const imp = new FormData();
  for (const [p, x] of Object.entries(readTree(join(opt.fixture!, "new")))) if (p !== "README") imp.append("files", new Blob([x]), p);
  imp.set("author", "ESP-XB2 thread");
  const imported = await fetch(`${base}/api/projects/${created.id}/files`, { method: "POST", body: imp });
  const importBody = (await imported.json()) as { versions: Record<string, number> };
  await allClosed();
  const zipRes = await fetch(`${base}/api/projects/${created.id}/download`);
  const zipped = zipRes.status === 200 ? Object.keys(unzipSync(new Uint8Array(await zipRes.arrayBuffer()))) : [];
  await allClosed();
  const bom = await fetch(`${base}/api/projects/${created.id}/export/bom`);
  const bomText = await bom.text();
  check(
    "an import, the project download and the BOM, each after a close",
    imported.status === 200 && importBody.versions.schematic! > 2 && zipped.includes("esp-xb2-head/esp-xb2-head.kicad_pcb") && bom.status === 200 && bomText.includes("U8"),
    { import: imported.status, versions: importBody.versions, files: zipped.length, bom: bom.status },
  );
  const closes = (server.lines.join("").match(/closed after \d+ s idle/g) ?? []).length;
  check("the server log names each close", closes >= 8, { closes });
  results.serverClosesLogged = closes;
} catch (e) {
  status = 1;
  const cause = (e as Error).cause;
  check("the test ran to the end", false, String((e as Error).stack ?? e) + (cause ? `\ncause: ${(cause as Error).stack ?? cause}` : ""));
} finally {
  if (server && server.exitCode === null) {
    const exited = new Promise((r) => server!.once("exit", r));
    server.kill("SIGTERM");
    await exited;
  }
  if (server) writeFileSync(join(out, "server.log"), server.lines.join(""));
  await jobs.close();
  const failed = checks.filter((c) => !c.ok);
  results.summary = `${checks.length - failed.length} of ${checks.length} checks pass`;
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 1));
  console.log(results.summary);
  if (failed.length) status = 1;
  process.exit(status);
}
