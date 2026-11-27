// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Hosting phase 1: a data dir from before it, taken into the metadata database on the first start of
// this server, losslessly (plans/hosting-phase1.md, server/src/db-legacy.ts). End to end, through HTTP,
// the WebSocket and the git command line:
//
//  1. the server code before phase 1 (--legacy: its server/ directory, with src/ and git-hooks/)
//     writes a data dir using every feature: a project (the live ESP-XB2 head, downloaded read-only, or
//     the B3a fixture's), a board alone, live edits by two people up to the live project's seqs (board
//     415, schematic 71), named versions (named, renamed, unnamed, seq 0), imports (a library replaced,
//     one removed, the project file), the git remote (clone, a push), a project and a board deleted
//     (the trash), a restart (snapshots); then a push-pending.json as a crash would leave it
//  2. everything the API says about that data (lists, metadata, histories and names, imports and their
//     file versions, every file, the documents at several versions, the project download, the BOM, the
//     git tip and log, the deleted documents) through the old server, then through this one on a copy
//     of the data dir: the same
//  3. the old files are all still there; the database holds every record; the pending push settles
//  4. this server goes on: an edit, a name, an import, a git push; a restart takes nothing in again
//  5. a deleted board restored by hand (moved back, server restarted) is back with its history
//  6. a data dir whose metadata the database cannot hold (an unknown field) stops the server at
//     start-up, saying what differs, with nothing taken in
//
//   node server/test/migrate-test.ts --core <dir> --fonts <dir> --legacy <old server/> \
//     --fixture <esp-xb2-import> [--live <esp-xb2-live>] [--demos <dir>] --out <dir> [--port 8795]
// Writes <out>/results.json; exits 1 if any check fails.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { WebSocket } from "ws";
import type { CanonicalOp, CapturedOp } from "../../app/src/collab/protocol.ts";
import { loadCore, type KiCadCore } from "../src/core.ts";

const { values: opt } = parseArgs({
  options: {
    core: { type: "string" },
    fonts: { type: "string" },
    legacy: { type: "string" },
    fixture: { type: "string" },
    live: { type: "string" },
    demos: { type: "string" },
    out: { type: "string" },
    port: { type: "string", default: "8795" },
    "board-edits": { type: "string", default: "415" },
    "sch-edits": { type: "string", default: "71" },
  },
});
for (const k of ["core", "legacy", "fixture", "out"] as const) if (!opt[k]) throw new Error(`--${k} is required`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { zipSync, unzipSync } = createRequire(join(root, "server/src/main.ts"))("fflate") as typeof import("fflate");
const out = resolve(opt.out!);
mkdirSync(out, { recursive: true });
if (readdirSync(out).length) throw new Error(`${out} is not empty`);
const port = Number(opt.port);
const base = `http://127.0.0.1:${port}`;
const legacyMain = join(resolve(opt.legacy!), "src", "main.ts");
const newMain = join(root, "server/src/main.ts");
if (!existsSync(legacyMain)) throw new Error(`no ${legacyMain}`);

type Core = KiCadCore & {
  editSetProps(h: number, kiid: string, json: string): string;
  schEditSetProps(h: number, kiid: string, json: string): string;
};
const core = (await loadCore({ coreDir: opt.core!, fontsDir: opt.fonts, threads: 4 })) as Core;
const J = JSON.parse;
const checks: { name: string; ok: boolean; detail?: unknown }[] = [];
const results: Record<string, unknown> = { checks };
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks.push({ name, ok, ...(detail !== undefined ? { detail } : {}) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail !== undefined ? ` ${JSON.stringify(detail).slice(0, 700)}` : ""}`);
};
const log = (msg: string) => console.log(`[${new Date().toISOString().slice(11, 19)}Z] ${msg}`);
const sha = (d: Uint8Array | string) => createHash("sha256").update(d).digest("hex");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

// ---- git, as a user runs it
const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(out, "gitconfig"), GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", GIT_CEILING_DIRECTORIES: dirname(out) };
writeFileSync(join(out, "gitconfig"), "[init]\n\tdefaultBranch = master\n");
const gitLog: string[] = [];
function gitOk(cwd: string, args: string[], who = "Carol") {
  const r = spawnSync("git", ["-c", `user.name=${who}`, "-c", `user.email=${who.toLowerCase()}@example.com`, ...args], { cwd, env: gitEnv, encoding: "utf8" });
  gitLog.push(`$ git ${args.join(" ")} (exit ${r.status})\n${r.stdout}${r.stderr}`);
  if (r.status) throw new Error(`git ${args.join(" ")}: exit ${r.status}: ${r.stderr}`);
  return r.stdout + r.stderr;
}

// ---- the servers
const serverLog: string[] = [];
async function startServer(main: string, dataDir: string, env: Record<string, string> = {}) {
  const s = spawn(process.execPath, [main, "--core", opt.core!, "--port", String(port), "--data", dataDir, ...(opt.fonts ? ["--fonts", opt.fonts] : [])], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, SHAREDCOPPER_REVISION: "migrate-test", ...env },
  });
  const lines: string[] = [];
  const tag = main === legacyMain ? "old" : "new";
  s.stdout!.on("data", (d) => (lines.push(String(d)), serverLog.push(`[${tag}] ${d}`)));
  s.stderr!.on("data", (d) => (lines.push(String(d)), serverLog.push(`[${tag}] ${d}`)));
  await new Promise<void>((ok, fail) => {
    const t = setInterval(() => {
      if (lines.join("").includes("listening on")) {
        clearInterval(t);
        ok();
      }
    }, 50);
    s.on("exit", (code) => {
      clearInterval(t);
      fail(new Error(`server exited ${code}: ${lines.join("").slice(-3000)}`));
    });
    setTimeout(() => fail(new Error("the server did not start")), 120000);
  });
  return Object.assign(s, { lines });
}
async function stopServer(s: ChildProcess) {
  if (s.exitCode !== null) return;
  const exited = new Promise((r) => s.once("exit", r));
  s.kill("SIGTERM");
  await exited;
}

// ---- a live collaborator (as git-test.ts): a WebSocket and a copy of the document in this core
let projectFiles: Record<string, Uint8Array> = {};
let rootSheet = "";
class Live {
  ws!: WebSocket;
  h = 0;
  seq = 0;
  kind: "board" | "schematic";
  name: string;
  private waiting = new Map<string, (r: { ok: boolean; error?: string; seq: number }) => void>();
  constructor(kind: "board" | "schematic", name: string) {
    this.kind = kind;
    this.name = name;
  }
  static async join(doc: string, name: string) {
    const c = new Live(doc.startsWith("sch:") ? "schematic" : "board", name);
    c.ws = new WebSocket(`ws://127.0.0.1:${port}/collab`);
    await new Promise<void>((ok, fail) => {
      c.ws.once("open", () => ok());
      c.ws.once("error", fail);
    });
    const welcome = new Promise<Record<string, unknown>>((ok) => {
      c.ws.on("message", (data) => {
        const m = J(String(data)) as Record<string, unknown>;
        if (m.t === "welcome") return ok(m);
        c.onMessage(m);
      });
    });
    c.ws.send(JSON.stringify({ t: "hello", doc, clientId: randomUUID(), name, color: "#888888" }));
    const w = await welcome;
    c.seq = w.seq as number;
    const docData = Buffer.from(w.board as string, "base64");
    if (c.kind === "board") c.h = core.loadBoardNamed(docData, w.pro ? Buffer.from(w.pro as string, "base64") : null, `${w.name}-${name}`);
    else {
      const files: Record<string, Uint8Array> = { ...projectFiles };
      for (const [p, text] of Object.entries(J(docData.toString("utf8")) as Record<string, string>)) files[p] = new TextEncoder().encode(text);
      c.h = core.schLoad(files, rootSheet);
    }
    return c;
  }
  private apply(ops: unknown[]) {
    const r = J(this.kind === "board" ? core.collabApply(this.h, JSON.stringify(ops), false) : core.schCollabApply(this.h, JSON.stringify(ops), false)) as { ok: boolean; error?: string };
    if (!r.ok) throw new Error(`${this.name}: the broadcast does not apply: ${r.error}`);
  }
  private stateOf(kiid: string) {
    return this.kind === "board" ? (J(core.collabStateOf(this.h, kiid)) as unknown) : (J(core.schCollabStateOf(this.h, kiid)) as unknown);
  }
  private onMessage(m: Record<string, unknown>) {
    if (m.t === "ops") {
      const ops = (m.ops as CanonicalOp[]).map((o) =>
        o.kind === "remove"
          ? { kind: "remove", kiid: o.kiid }
          : { kind: this.stateOf(o.kiid) ? "modify" : "add", kiid: o.kiid, state: o.state, ...(o.parent ? { parent: o.parent } : {}), ...(o.files ? { files: o.files } : {}) },
      );
      if (!this.waiting.has(m.gid as string)) this.apply(ops);
      this.seq = m.seq as number;
      this.waiting.get(m.gid as string)?.({ ok: true, seq: m.seq as number });
    } else if (m.t === "reject") this.waiting.get(m.gid as string)?.({ ok: false, error: m.error as string, seq: m.seq as number });
  }
  async set(kiid: string, values: Record<string, string>) {
    const r = J(this.kind === "board" ? core.editSetProps(this.h, kiid, JSON.stringify(values)) : core.schEditSetProps(this.h, kiid, JSON.stringify(values))) as { ok: boolean; ops?: CapturedOp[]; error?: string };
    if (!r.ok || !r.ops?.length) throw new Error(`${this.name}: set ${kiid}: ${r.error}`);
    const gid = randomUUID();
    const done = new Promise<{ ok: boolean; error?: string; seq: number }>((ok) => this.waiting.set(gid, ok));
    this.ws.send(JSON.stringify({ t: "ops", gid, baseSeq: this.seq, ops: r.ops, sentAt: Date.now() }));
    const res = await done;
    this.waiting.delete(gid);
    if (!res.ok) throw new Error(`${this.name}: refused: ${res.error}`);
    return res.seq;
  }
  items(cls: string) {
    return (this.kind === "board" ? J(core.listItems(this.h, cls, 0)) : (J(core.schListItems(this.h, "", 0)) as { class: string }[]).filter((i) => i.class === cls)) as { kiid: string; ref?: string }[];
  }
  close() {
    this.ws.close();
    if (this.kind === "board") core.freeBoard(this.h);
    else core.schFree(this.h);
  }
}

// ---- HTTP
async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, { method, ...(body instanceof FormData ? { body } : body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const type = res.headers.get("content-type") ?? "";
  const data = type.includes("json") ? await res.json() : new Uint8Array(await res.arrayBuffer());
  return { status: res.status, data: data as unknown, headers: res.headers };
}
const getJson = async <T>(path: string) => {
  const r = await api("GET", path);
  if (r.status !== 200) throw new Error(`GET ${path}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data as T;
};
const getBytes = async (path: string) => {
  const r = await api("GET", path);
  return { status: r.status, sha: r.data instanceof Uint8Array ? sha(r.data) : sha(JSON.stringify(r.data)) };
};
/** Every page of a document's history. */
async function history(path: string) {
  const versions: unknown[] = [];
  let before: number | null = null;
  let names: unknown = null;
  for (;;) {
    const page: { versions: unknown[]; next: number | null; names: unknown } = await getJson(`${path}?limit=100${before !== null ? `&before=${before}` : ""}`);
    versions.push(...page.versions);
    names = page.names;
    if (page.next === null) break;
    before = page.next;
  }
  return { versions, names };
}
/** What a hello on a document gets: the deleted notice, or a welcome's seq. */
function hello(doc: string) {
  return new Promise<unknown>((ok, fail) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/collab`);
    ws.once("error", fail);
    ws.once("open", () => ws.send(JSON.stringify({ t: "hello", doc, clientId: randomUUID(), name: "Probe", color: "#888888" })));
    ws.once("message", (d) => {
      const m = J(String(d)) as Record<string, unknown>;
      ws.close();
      ok(m.t === "welcome" ? { t: "welcome", seq: m.seq, gid: m.gid } : m);
    });
  });
}

interface Ids {
  project: string;
  board: string;
  alone: string;
  trashedProject: string;
  trashedProjectBoard: string;
  trashedBoard: string;
  seqs: { board: number[]; sch: number[] };
}

/** Everything the API says about the data (lists first: nothing is open yet). */
async function view(ids: Ids, clone: string) {
  const v: Record<string, unknown> = {};
  const health = await getJson<Record<string, unknown>>("/healthz");
  v.health = { boards: health.boards, projects: health.projects };
  // A board's last change, when its document is not open, is its journal's mtime: compared to the ms
  // (a copy keeps file times to about a microsecond)
  const ms = <T extends { lastChange?: number | null }>(list: T[]) => list.map((x) => ({ ...x, lastChange: x.lastChange == null ? x.lastChange : Math.floor(x.lastChange) }));
  v.boards = ms(await getJson<{ lastChange?: number | null }[]>("/api/boards"));
  // `mirror` (B3c) is newer than the old server: not part of what the migration must keep
  const noMirror = <T extends { mirror?: unknown }>(p: T) => {
    const { mirror: _, ...rest } = p;
    return rest;
  };
  v.projects = ms(await getJson<{ lastChange?: number | null; mirror?: unknown }[]>("/api/projects")).map(noMirror);
  v.project = noMirror(await getJson<{ mirror?: unknown }>(`/api/projects/${ids.project}`));
  v.board = await getJson<Record<string, unknown>>(`/api/boards/${ids.alone}`);
  delete (v.board as Record<string, unknown>).applyMsMedian;
  delete (v.board as Record<string, unknown>).applyMsMax;
  const imports = await getJson<{ files: { sha256?: string; previous?: string }[] }[]>(`/api/projects/${ids.project}/imports`);
  v.imports = imports;
  const blobs: Record<string, unknown> = {};
  for (const r of imports) for (const f of r.files) for (const s of [f.sha256, f.previous]) if (s) blobs[s] = await getBytes(`/api/projects/${ids.project}/imports/blobs/${s}`);
  v.blobs = blobs;
  const meta = v.project as { files: { path: string }[] };
  const files: Record<string, unknown> = {};
  for (const f of meta.files) files[f.path] = await getBytes(`/api/projects/${ids.project}/files/${f.path.split("/").map(encodeURIComponent).join("/")}`);
  v.files = files;
  v.schHistory = await history(`/api/projects/${ids.project}/schematic/history`);
  v.boardHistory = await history(`/api/boards/${ids.board}/history`);
  v.aloneHistory = await history(`/api/boards/${ids.alone}/history`);
  const at: Record<string, unknown> = {};
  for (const s of ids.seqs.board) at[`board@${s}`] = await getBytes(`/api/boards/${ids.board}/download?format=native&seq=${s}`);
  for (const s of ids.seqs.sch) at[`sch@${s}`] = await getBytes(`/api/projects/${ids.project}/schematic?seq=${s}`);
  at.alone = await getBytes(`/api/boards/${ids.alone}/download?format=native`);
  v.versions = at;
  const zip = await api("GET", `/api/projects/${ids.project}/download?format=native`);
  v.download = zip.status === 200 ? Object.fromEntries(Object.entries(unzipSync(zip.data as Uint8Array)).map(([p, d]) => [p, sha(d)])) : zip.status;
  v.bom = await getBytes(`/api/projects/${ids.project}/export/bom`);
  v.deleted = {
    project: (await api("GET", `/api/projects/${ids.trashedProject}`)).status,
    projectBoard: (await api("GET", `/api/boards/${ids.trashedProjectBoard}`)).status,
    board: (await api("GET", `/api/boards/${ids.trashedBoard}`)).status,
    helloBoard: await hello(ids.trashedBoard),
    helloSch: await hello(`sch:${ids.trashedProject}`),
  };
  // The git remote: its tip, and a fetch into the existing clone brings nothing new
  v.gitTip = gitOk(out, ["ls-remote", `${base}/git/${ids.project}`, "refs/heads/master"]).split(/\s/)[0];
  gitOk(clone, ["fetch"]);
  v.gitLog = gitOk(clone, ["log", "--format=%H %an %s", "origin/master"]).trim().split("\n");
  return v;
}

/** Where two views differ, path by path. */
function differences(a: unknown, b: unknown, path = ""): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) === !Array.isArray(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].flatMap((k) => differences((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}/${k}`));
  }
  return [`${path}: ${JSON.stringify(a)?.slice(0, 200)} != ${JSON.stringify(b)?.slice(0, 200)}`];
}

const dbRead = (dataDir: string) => new DatabaseSync(join(dataDir, "sharedcopper.db"), { readOnly: true });

let server: (ChildProcess & { lines: string[] }) | null = null;
let status = 0;
try {
  const old = join(out, "old-data");
  // ---- 1. the old server writes the data dir
  server = await startServer(legacyMain, old);
  const fixture = readTree(join(opt.fixture!, "live"));
  let upload: Record<string, Uint8Array>;
  if (opt.live) {
    const zip = unzipSync(new Uint8Array(readFileSync(join(opt.live, "native.zip"))));
    upload = Object.fromEntries(Object.entries(zip).map(([p, d]) => [p.replace(/^[^/]+\//, ""), d]));
  } else upload = fixture;
  const name = Object.keys(upload).find((p) => p.endsWith(".kicad_pro"))!.replace(/\.kicad_pro$/, "");
  rootSheet = `${name}.kicad_sch`;
  projectFiles = Object.fromEntries(Object.entries(upload).filter(([p]) => !p.endsWith(".kicad_pcb")));
  const zipOf = (files: Record<string, Uint8Array>, dir: string) => zipSync(Object.fromEntries(Object.entries(files).map(([p, d]) => [`${dir}/${p}`, d])));
  const uploadProject = async (files: Record<string, Uint8Array>, title: string, by: string) => {
    const f = new FormData();
    f.set("zip", new Blob([zipOf(files, name)]), `${name}.zip`);
    f.set("title", title);
    f.set("by", by);
    const r = await api("POST", "/api/projects", f);
    if (r.status !== 201) throw new Error(`upload: ${r.status} ${JSON.stringify(r.data)}`);
    return r.data as { id: string; board: string };
  };
  const uploadBoard = async (title: string) => {
    const f = new FormData();
    f.set("pcb", new Blob([fixture["esp-xb2-head.kicad_pcb"]]), "esp-xb2-head.kicad_pcb");
    f.set("pro", new Blob([fixture["esp-xb2-head.kicad_pro"]]), "esp-xb2-head.kicad_pro");
    f.set("title", title);
    f.set("by", "Board uploader");
    const r = await api("POST", "/api/boards", f);
    if (r.status !== 201) throw new Error(`board upload: ${r.status} ${JSON.stringify(r.data)}`);
    return (r.data as { id: string }).id;
  };
  const project = await uploadProject(upload, opt.live ? "ESP-XB2 head (live copy)" : "ESP-XB2 head", "Claude (ESP-XB2 thread)");
  const alone = await uploadBoard("A board alone");
  log(`old server: project ${project.id} (board ${project.board}), board alone ${alone}`);

  // Live edits up to the live project's seqs, by two people
  const t0 = performance.now();
  const alice = await Live.join(`sch:${project.id}`, "Alice");
  const bob = await Live.join(project.board, "Quasar");
  const symbols = alice.items("SCH_SYMBOL").filter((s) => s.ref && !s.ref.startsWith("#"));
  const footprints = bob.items("FOOTPRINT");
  const nSch = Number(opt["sch-edits"]);
  const nBoard = Number(opt["board-edits"]);
  for (let i = 0; i < Math.max(nSch, nBoard); i++) {
    if (i < nSch) await alice.set(symbols[i % symbols.length].kiid, { Value: `S-${i}` });
    if (i < nBoard) await bob.set(footprints[(i * 7) % footprints.length].kiid, { Value: `B-${i}` });
  }
  log(`old server: ${nSch} schematic and ${nBoard} board edits in ${Math.round(performance.now() - t0)} ms`);
  // Names: seq 0, one renamed, one removed
  const nameIt = async (path: string, seq: number, n: string, by: string) => {
    const r = await api("PUT", `${path}/history/names/${seq}`, { name: n, by });
    if (r.status !== 200) throw new Error(`name ${path} ${seq}: ${r.status}`);
  };
  await nameIt(`/api/projects/${project.id}/schematic`, 0, "As uploaded", "Alice");
  await nameIt(`/api/projects/${project.id}/schematic`, Math.min(10, nSch), "Rev A", "Alice");
  await nameIt(`/api/projects/${project.id}/schematic`, Math.min(10, nSch), "Rev A (renamed)", "Bob");
  await nameIt(`/api/boards/${project.board}`, Math.floor(nBoard / 3), "Placement done", "Quasar");
  await nameIt(`/api/boards/${project.board}`, Math.floor((2 * nBoard) / 3), "To unname", "Quasar");
  await api("DELETE", `/api/boards/${project.board}/history/names/${Math.floor((2 * nBoard) / 3)}`);
  await nameIt(`/api/boards/${alone}`, 0, "The board alone", "Board uploader");

  // Imports: a library replaced, one removed, the project file (a rule changed)
  const libs = Object.keys(upload).filter((p) => p.endsWith(".kicad_mod")).sort();
  const pro = J(Buffer.from(upload[`${name}.kicad_pro`]).toString("utf8")) as { board: { design_settings: { rules: { min_clearance: number } } } };
  pro.board.design_settings.rules.min_clearance = 0.11;
  const imp = new FormData();
  imp.append("files", new Blob([Buffer.from(Buffer.from(upload[libs[0]]).toString("utf8").replace(/\(descr "/, '(descr "imported '))]), libs[0]);
  imp.append("files", new Blob([JSON.stringify(pro, null, 2)]), `${name}.kicad_pro`);
  imp.set("remove", JSON.stringify([libs[1]]));
  imp.set("source", "migrate-test@1");
  imp.set("author", "ESP-XB2 thread");
  const imported = await api("POST", `/api/projects/${project.id}/files`, imp);
  check("old server: the import went in", imported.status === 200, imported.status === 200 ? (imported.data as { versions: unknown }).versions : imported.data);
  await sleep(200);

  // The git remote: a clone and a library push
  const clone = join(out, "clone");
  gitOk(out, ["clone", `${base}/git/${project.id}`, "clone"]);
  const lib2 = join(clone, libs[2]);
  writeFileSync(lib2, readFileSync(lib2, "utf8").replace(/\(descr "/, '(descr "pushed '));
  gitOk(clone, ["commit", "-am", "A footprint description"], "Carol");
  gitOk(clone, ["push"]);
  gitOk(clone, ["pull", "--ff-only"]);
  alice.close();
  bob.close();

  // The trash: a project with its board, and a board alone
  const doomed = await uploadProject(fixture, "To delete", "Uploader");
  const doomedBoard = await uploadBoard("Board to delete");
  await nameIt(`/api/boards/${doomedBoard}`, 0, "Named before its deletion", "Uploader");
  const historyOfDoomed = await history(`/api/boards/${doomedBoard}/history`);
  const delP = await api("DELETE", `/api/projects/${doomed.id}`);
  const delB = await api("DELETE", `/api/boards/${doomedBoard}`);
  check("old server: a project and a board deleted", delP.status === 200 && delB.status === 200);
  const ids: Ids = {
    project: project.id,
    board: project.board,
    alone,
    trashedProject: doomed.id,
    trashedProjectBoard: doomed.board,
    trashedBoard: doomedBoard,
    seqs: { board: [0, 1, Math.floor(nBoard / 2), nBoard, nBoard + 1], sch: [0, Math.floor(nSch / 2), nSch, nSch + 1] },
  };
  results.ids = ids;

  // A restart (snapshots), then everything the API says
  await stopServer(server);
  server = await startServer(legacyMain, old);
  const before = await view(ids, clone);
  await stopServer(server);
  server = null;
  // A pushed commit whose receive-pack had not moved master yet (as a crash leaves it): the last one
  const commits = readFileSync(join(old, "projects", ids.project, "git", "commits.jsonl"), "utf8").trim().split("\n");
  writeFileSync(join(old, "projects", ids.project, "git", "push-pending.json"), commits[commits.length - 1]);
  const legacyFiles = (() => {
    const list: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (/^(meta\.json|names\.json|imports\.jsonl|commits\.jsonl|push-pending\.json|deleted\.json)$/.test(n) || p.includes(`${join("projects", ids.project, "files")}`)) list.push(relative(old, p));
      }
    };
    walk(old);
    return list.sort();
  })();

  // ---- 2. this server on a copy
  const data = join(out, "data");
  cpSync(old, data, { recursive: true, preserveTimestamps: true });
  const t1 = performance.now();
  server = await startServer(newMain, data);
  const startMs = Math.round(performance.now() - t1);
  const took = server.lines.join("").match(/data dir: took in the metadata files[^\n]*/)?.[0];
  check("new server: took the metadata files in at start-up", !!took, { took, startMs });
  const after = await view(ids, clone);
  const diff = differences(before, after);
  results.view = { before, differences: diff };
  check("everything the API says is the same through the new server", diff.length === 0, diff.slice(0, 30));

  // ---- 3. the old files, the database, the pending push
  check("the old metadata files are all still there", legacyFiles.every((p) => existsSync(join(data, p))), { files: legacyFiles.length, missing: legacyFiles.filter((p) => !existsSync(join(data, p))) });
  {
    const db = dbRead(data);
    const count = (t: string, where = "") => (db.prepare(`SELECT COUNT(*) AS n FROM ${t} ${where}`).get() as { n: number }).n;
    const counts = {
      boards: count("boards"),
      boardsTrashed: count("boards", "WHERE trash IS NOT NULL"),
      projects: count("projects"),
      projectsTrashed: count("projects", "WHERE trash IS NOT NULL"),
      projectFiles: count("project_files"),
      imports: count("imports"),
      names: count("version_names"),
      commits: count("git_commits"),
      pending: count("git_push_pending"),
      trash: count("trash"),
    };
    const state = J((db.prepare("SELECT value FROM server_state WHERE key = 'legacy-import'").get() as { value: string }).value);
    db.close();
    results.db = { counts, state };
    check(
      "the database holds every record (4 boards, 2 deleted; 2 projects, 1 deleted; imports, names, commits, trash)",
      counts.boards === 4 && counts.boardsTrashed === 2 && counts.projects === 2 && counts.projectsTrashed === 1 && counts.imports === 2 && counts.names === 5 && counts.commits === commits.length && counts.trash === 2,
      counts,
    );
    check("the pending push was taken in, then settled by the first fetch", state.commits === commits.length && counts.pending === 0, { pending: counts.pending });
  }

  // ---- 4. going on
  const alice2 = await Live.join(`sch:${ids.project}`, "Alice");
  const s1 = await alice2.set(alice2.items("SCH_SYMBOL").filter((s) => s.ref && !s.ref.startsWith("#"))[0].kiid, { Value: "AFTER-MIGRATION" });
  await nameIt(`/api/projects/${ids.project}/schematic`, s1, "After the migration", "Alice");
  const imp2 = new FormData();
  imp2.append("files", new Blob([Buffer.from(Buffer.from(upload[libs[3]]).toString("utf8").replace(/\(descr "/, '(descr "imported after '))]), libs[3]);
  imp2.set("author", "ESP-XB2 thread");
  const imported2 = await api("POST", `/api/projects/${ids.project}/files`, imp2);
  gitOk(clone, ["pull", "--ff-only"]);
  const lib4 = join(clone, libs[4]);
  writeFileSync(lib4, readFileSync(lib4, "utf8").replace(/\(descr "/, '(descr "pushed after '));
  gitOk(clone, ["commit", "-am", "After the migration"], "Carol");
  const pushOut = gitOk(clone, ["push"]);
  const imports2 = await getJson<{ n: number; source: string | null }[]>(`/api/projects/${ids.project}/imports`);
  check(
    "after: an edit, a name, an import and a git push",
    (imported2.status as number) === 200 && /SharedCopper: imported/.test(pushOut) && imports2.length === 4 && imports2[3].source?.startsWith("git push") === true &&
      (await history(`/api/projects/${ids.project}/schematic/history`)).versions.length === nSch + 3,
    { import: imported2.status, push: pushOut.split("\n")[0], imports: imports2.map((r) => r.source) },
  );
  alice2.close();
  // The projects' metadata (not the documents' live state, which a restart closes)
  const metas = async () => (await getJson<Record<string, unknown>[]>("/api/projects")).map(({ seq: _s, clients: _c, lastChange: _l, ...m }) => m);
  const listBefore = await metas();
  await stopServer(server);
  server = await startServer(newMain, data);
  const listAfter = await metas();
  check("restart: nothing taken in again, the same projects", !server.lines.join("").includes("took in the metadata files") && JSON.stringify(listAfter) === JSON.stringify(listBefore), differences(listBefore, listAfter));

  // ---- 5. a deleted board restored by hand
  await stopServer(server);
  server = null;
  const folder = readdirSync(join(data, "trash")).find((f) => f.endsWith(`-board-${ids.trashedBoard}`))!;
  renameSync(join(data, "trash", folder, "boards", ids.trashedBoard), join(data, "boards", ids.trashedBoard));
  rmSync(join(data, "trash", folder), { recursive: true });
  server = await startServer(newMain, data);
  const restored = await api("GET", `/api/boards/${ids.trashedBoard}`);
  const restoredHistory = restored.status === 200 ? await history(`/api/boards/${ids.trashedBoard}/history`) : null;
  check(
    "restore by hand: the board is back, with its history and names",
    restored.status === 200 && JSON.stringify(restoredHistory) === JSON.stringify(historyOfDoomed) && server.lines.join("").includes(`board ${ids.trashedBoard}`) &&
      (await getJson<{ id: string }[]>("/api/boards")).some((b) => b.id === ids.trashedBoard),
    { status: restored.status, log: server.lines.join("").match(/trash: [^\n]*/g) },
  );
  await stopServer(server);
  server = null;

  // ---- 6. metadata the database cannot hold
  const bad = join(out, "bad-data");
  cpSync(old, bad, { recursive: true });
  const metaPath = join(bad, "boards", ids.alone, "meta.json");
  writeFileSync(metaPath, JSON.stringify({ ...J(readFileSync(metaPath, "utf8")), colour: "blue" }, null, 2));
  let refused: string | null = null;
  try {
    const s = await startServer(newMain, bad);
    await stopServer(s);
  } catch (e) {
    refused = String((e as Error).message);
  }
  const badDb = dbRead(bad);
  const rows = (badDb.prepare("SELECT COUNT(*) AS n FROM boards").get() as { n: number }).n;
  badDb.close();
  check(
    "metadata the database cannot hold: the server stops at start-up, saying what differs, nothing taken in",
    !!refused && refused.includes("do not fit the database") && refused.includes(`board ${ids.alone}`) && refused.includes("colour") && rows === 0,
    { refused: refused?.slice(0, 600), rows },
  );
} catch (e) {
  status = 1;
  check("the test ran to the end", false, String((e as Error).stack ?? e));
} finally {
  if (server) await stopServer(server).catch(() => undefined);
  writeFileSync(join(out, "git.log"), gitLog.join("\n"));
  writeFileSync(join(out, "server.log"), serverLog.join(""));
  const failed = checks.filter((c) => !c.ok);
  results.summary = `${checks.length - failed.length} of ${checks.length} checks pass`;
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 1));
  console.log(results.summary);
  if (failed.length) status = 1;
  process.exit(status);
}
