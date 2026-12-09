// SPDX-License-Identifier: AGPL-3.0-or-later
//
// B3b, SharedCopper as a git remote, end to end: a server of this checkout (server/src/main.ts) with a
// copy of the ESP-XB2 head project, the git command line as the client, and live collaborators over
// the WebSocket (this process's own core, as a page's), on Linux and on Windows (Git for Windows):
//
// Everyone is signed in (test-org.ts): git with a token as its password, the live clients and the API with a
// session; each named person is an account of that name.
//
//   1. clone: signed out, git is asked for credentials (401); signed in, the project's files, one commit (the upload), the files equal to the project download;
//      B3d: SharedCopper's renders (PCB front and back, root sheet: KiCad SVG plots, deterministic;
//      B3d-2: the 3D views, KiCad's raytracer with kicad-packages3D's models: PNGs) with their index (the state, the board's summary), and a README.md embedding them
//   2. pull after live edits by Alice (schematic) and Bob (PCB): a new commit, its author and co-author
//   3. named versions: one commit per named version, then the edits after it
//   4. an import over HTTP (B3a): its own commit, by its author, with its source
//   5. a push of a schematic change (fast-forward): imported as one version by the pusher (source
//      "git push <sha>"), the remote's tip is the pushed commit (status clean), both live clients of
//      the schematic converge, a live edit after it makes a commit on top of it (the 3D views kept, not
//      drawn again: only the schematic changed)
//   6. a library-only push: no document version, the tip is the pushed commit
//   7. deterministic SHAs: a restart (same refs, nothing new to fetch, a new clone has the same SHAs),
//      and two servers making the same history from scratch make the same commits
//   8. non-fast-forward pushes: git's own refusal, and a forced one refused by SharedCopper
//   9. live edits after the fetch: refused, pull first, naming the version (B3d: a push's
//      advertisement doesn't commit live edits); pull --rebase, push again: taken
//  10. a push racing a live edit (a proxy makes the edit between the advertisement and the push):
//      refused with "pull first", naming the version, nothing imported, master unchanged
//  11. B3d: README prose and firmware pushed: taken, nothing imported, kept by the next live edit's
//      commit (the README's section updated, the prose kept); refused: a second PCB, a sheet KiCad
//      can't read (B3a's 422), a deleted sheet the hierarchy still uses
//  12. a last clone in <out>/clone-final for scripts/git-test.sh to open in kicad-cli 10.0
//
//   node server/test/git-test.ts --core <dir> --fonts <dir> --fixture <dir> --out <dir> [--port 8791]
// --fixture: .cache/testboards/esp-xb2-import (live/: the project, new/: files for the B3a import).
// Writes <out>/results.json; exits 1 if any check fails.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { WebSocket } from "ws";
import type { CanonicalOp, CapturedOp } from "../../app/src/collab/protocol.ts";
import { loadCore, type KiCadCore } from "../src/core.ts";
import { testSession, TEST_ORG, withTestAccount } from "./test-org.ts";

const { values: opt } = parseArgs({
  options: {
    core: { type: "string" },
    fonts: { type: "string" },
    fixture: { type: "string" },
    out: { type: "string" },
    port: { type: "string", default: "8791" },
  },
});
for (const k of ["core", "fixture", "out"] as const) if (!opt[k]) throw new Error(`--${k} is required`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { zipSync, unzipSync } = createRequire(join(root, "server/src/main.ts"))("fflate") as typeof import("fflate");
const out = resolve(opt.out!);
mkdirSync(out, { recursive: true });
if (readdirSync(out).length) throw new Error(`${out} is not empty`);
const port = Number(opt.port);
const base = `http://127.0.0.1:${port}`;

type Core = KiCadCore & {
  editSetProps(h: number, kiid: string, json: string): string;
  schEditSetProps(h: number, kiid: string, json: string): string;
};
const core = (await loadCore({ coreDir: opt.core!, fontsDir: opt.fonts, threads: 4 })) as Core;
const J = JSON.parse;

const checks: { name: string; ok: boolean; detail?: unknown }[] = [];
const results: Record<string, unknown> = { checks, platform: process.platform, git: spawnSync("git", ["version"], { encoding: "utf8" }).stdout.trim() };
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks.push({ name, ok, ...(detail !== undefined ? { detail } : {}) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail !== undefined ? ` ${JSON.stringify(detail).slice(0, 700)}` : ""}`);
};
const log = (msg: string) => console.log(`[${new Date().toISOString().slice(11, 19)}Z] ${msg}`);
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
const same = (a: Uint8Array | undefined, b: Uint8Array | undefined) => !!a && !!b && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

// ---- git, as a user runs it (no system or global config: the identity is per command)
// The git calls below block this process (spawnSync) for as long as the server takes, renders included (seconds):
// the server's keep-alive timeout (5 s) closes fetch's idle connection meanwhile, and fetch would reuse it before
// this process has read the close ("fetch failed": "other side closed"). A turn of the event loop first reads it.
const fetch: typeof globalThis.fetch = async (input, init) => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  return globalThis.fetch(input, init);
};
// GIT_CEILING_DIRECTORIES: <out> may sit in a checkout (whose .git the test must not see)
const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(out, "gitconfig"), GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", GIT_CEILING_DIRECTORIES: dirname(out) };
writeFileSync(join(out, "gitconfig"), "[init]\n\tdefaultBranch = master\n[advice]\n\tdetachedHead = false\n");
const gitLog: string[] = [];
/** git's credentials for the server (startServer), as `-c` options. */
let gitAuth: string[] = [];
function git(cwd: string, args: string[], who = "Carol", auth = gitAuth) {
  const t0 = performance.now();
  const r = spawnSync("git", ["-c", `user.name=${who}`, "-c", `user.email=${who.toLowerCase()}@example.com`, ...auth, ...args], { cwd, env: gitEnv, encoding: "utf8" });
  const ms = performance.now() - t0;
  gitLog.push(`$ git ${args.join(" ")}  (${cwd}, ${(ms / 1000).toFixed(1)} s, exit ${r.status})\n${r.stdout}${r.stderr}`);
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr, ms };
}
/** git without blocking this process (the race's proxy runs in it). */
function gitAsync(cwd: string, args: string[], who = "Carol") {
  return new Promise<{ code: number; out: string; err: string; ms: number }>((ok) => {
    const t0 = performance.now();
    const p = spawn("git", ["-c", `user.name=${who}`, "-c", `user.email=${who.toLowerCase()}@example.com`, ...gitAuth, ...args], { cwd, env: gitEnv });
    let o = "";
    let e = "";
    p.stdout.on("data", (d) => (o += String(d)));
    p.stderr.on("data", (d) => (e += String(d)));
    p.on("close", (code) => {
      const ms = performance.now() - t0;
      gitLog.push(`$ git ${args.join(" ")}  (${cwd}, ${(ms / 1000).toFixed(1)} s, exit ${code})\n${o}${e}`);
      ok({ code: code ?? -1, out: o, err: e, ms });
    });
  });
}
const gitOk = (cwd: string, args: string[], who?: string) => {
  const r = git(cwd, args, who);
  if (r.code) throw new Error(`git ${args.join(" ")}: exit ${r.code}: ${r.err}`);
  return r.out;
};
const head = (cwd: string) => gitOk(cwd, ["rev-parse", "HEAD"]).trim();
const remoteTip = (url: string) => gitOk(out, ["ls-remote", url, "refs/heads/master"]).split(/\s/)[0];
const logOf = (cwd: string, range = "HEAD") =>
  gitOk(cwd, ["log", "--format=%H%x1f%an%x1f%s%x1f%B%x1e", range])
    .split("\x1e")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [sha, author, subject, body] = s.split("\x1f");
      return { sha, author, subject, body };
    });

// ---- the server
let server: ChildProcess | null = null;
const serverLog: string[] = [];
async function startServer(dataDir: string, p = port) {
  // Signed in as Test (this process's fetch), and git with Test's token (basic auth, as git sends a password)
  const args = withTestAccount([join(root, "server/src/main.ts"), "--core", opt.core!, "--port", String(p), "--data", dataDir, ...(opt.fonts ? ["--fonts", opt.fonts] : [])]);
  gitAuth = ["-c", `http.extraHeader=Authorization: Basic ${Buffer.from(`git:${testSession().token}`).toString("base64")}`];
  const s = spawn(process.execPath, args, {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, SHAREDCOPPER_REVISION: "git-test" },
  });
  const lines: string[] = [];
  s.stdout!.on("data", (d) => (lines.push(String(d)), serverLog.push(String(d))));
  s.stderr!.on("data", (d) => (lines.push(String(d)), serverLog.push(String(d))));
  await new Promise<void>((ok, fail) => {
    const t = setInterval(() => {
      if (lines.join("").includes("listening on")) {
        clearInterval(t);
        ok();
      }
    }, 50);
    s.on("exit", (code) => fail(new Error(`server exited ${code}: ${lines.join("")}`)));
    setTimeout(() => fail(new Error("the server did not start")), 90000);
  });
  return s;
}
async function stopServer(s: ChildProcess) {
  const exited = new Promise((r) => s.once("exit", r));
  s.kill("SIGTERM");
  await exited;
}

// ---- a live collaborator: a WebSocket and a copy of the document in this process's core
const projectFiles = (() => {
  const t = readTree(join(opt.fixture!, "live"));
  delete t["esp-xb2-head.kicad_pcb"];
  return t;
})();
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
    // Signed in as the account named @a name (the peer name commits are attributed to)
    c.ws = new WebSocket(`ws://127.0.0.1:${port}/collab`, { headers: { cookie: testSession(name).cookie } });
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
      c.h = core.schLoad(files, "esp-xb2-head.kicad_sch");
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
      // Its own group is already in the copy; anyone else's is applied (the server's canonical items)
      if (!this.waiting.has(m.gid as string)) this.apply(ops);
      this.seq = m.seq as number;
      this.waiting.get(m.gid as string)?.({ ok: true, seq: m.seq as number });
    } else if (m.t === "reject") this.waiting.get(m.gid as string)?.({ ok: false, error: m.error as string, seq: m.seq as number });
  }
  /** Set an item's properties as the page's Properties panel does, and send it; resolves on the echo. */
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
  save(): Uint8Array | Record<string, string> {
    return this.kind === "board" ? core.collabSave(this.h) : (J(core.schCollabSave(this.h)) as Record<string, string>);
  }
  close() {
    this.ws.close();
  }
}

const getJson = async <T>(path: string) => (await (await fetch(`${base}${path}`)).json()) as T;
/** Wait until a live client has caught up with the server's seq. */
async function caughtUp(c: Live, seq: number) {
  for (let i = 0; i < 200 && c.seq < seq; i++) await sleep(25);
  return c.seq >= seq;
}

let status = 0;
try {
  const data = join(out, "data");
  server = await startServer(data);

  // ---- the project as live, and its collaborators
  const live = readTree(join(opt.fixture!, "live"));
  const up = new FormData();
  up.set("zip", new Blob([zipSync(Object.fromEntries(Object.entries(live).map(([p, d]) => [`esp-xb2-head/${p}`, d])))]), "esp-xb2-head.zip");
  up.set("org", TEST_ORG);
  // (By the account named Uploader: the first commit's author)
  const created = (await (await fetch(`${base}/api/projects`, { method: "POST", body: up, headers: { cookie: testSession("Uploader").cookie } })).json()) as { id: string; board: string; url: string; gitUrl: string };
  const id = created.id;
  const url = `${base}${created.gitUrl}`;
  log(`project ${id}, board ${created.board}`);
  const alice = await Live.join(`sch:${id}`, "Alice");
  const dave = await Live.join(`sch:${id}`, "Dave");
  const bob = await Live.join(created.board, "Bob");
  const symbols = alice.items("SCH_SYMBOL").filter((s) => s.ref && !s.ref.startsWith("#"));
  const footprints = bob.items("FOOTPRINT");
  check("live clients joined (Alice and Dave on the schematic, Bob on the PCB)", symbols.length > 10 && footprints.length > 10, { symbols: symbols.length, footprints: footprints.length });

  // ---- 1. clone
  const c1 = join(out, "clone");
  // Without credentials git is asked for them (401, WWW-Authenticate), and has none to give
  let r = git(out, ["clone", url, "clone-anon"], "Carol", []);
  check("clone signed out: git is asked for credentials (401), and fails without them", r.code !== 0 && /could not read Username|Authentication failed/.test(r.err), r.err);
  let t0 = performance.now();
  r = git(out, ["clone", url, "clone"]);
  const cloneMs = performance.now() - t0;
  const tree = readTree(c1);
  const zip = unzipSync(new Uint8Array(await (await fetch(`${base}/api/projects/${id}/download`)).arrayBuffer()));
  const download = Object.fromEntries(Object.entries(zip).map(([p, d]) => [p.replace(/^esp-xb2-head\//, ""), d]));
  const firstLog = logOf(c1);
  const generated = [
    ".sharedcopper/renders/index.json",
    ".sharedcopper/renders/pcb-back.svg",
    ".sharedcopper/renders/pcb-front.svg",
    ".sharedcopper/renders/pcb-iso-back.png",
    ".sharedcopper/renders/pcb-iso-front.png",
    ".sharedcopper/renders/schematic.svg",
    "README.md",
  ];
  const projectPaths = Object.keys(tree).filter((p) => !generated.includes(p)).sort();
  check("clone: the project's files as KiCad lays them out, with SharedCopper's renders and README.md", r.code === 0 && projectPaths.join() === Object.keys(live).sort().join() && generated.every((p) => p in tree), { files: Object.keys(tree).sort(), ms: Math.round(cloneMs) });

  // ---- the repo's URLs on the real server (repo-http.ts; plans/accounts-phase2.md step 4), and their caching classes
  {
    const probe = async (path: string, init: RequestInit = {}) => {
      const res = await fetch(`${base}${path}`, { redirect: "manual", ...init });
      return { status: res.status, cache: res.headers.get("cache-control"), location: res.headers.get("location"), type: res.headers.get("content-type"), body: await res.text() };
    };
    const PRIVATE = "private, no-store";
    const rawReadme = await probe(`${created.url}/-/raw/master/README.md`);
    const info = await probe(`/api/repos/${created.url.slice(1)}`);
    const core = await probe("/core/kicad-web-core.mjs", { method: "HEAD" });
    const page = await probe(created.url);
    const gone = await Promise.all([`/p/${id}`, `/b/${created.board}`, `/git/${id}/info/refs?service=git-upload-pack`].map((path) => probe(path)));
    const alias = await probe(`${created.url}/info/refs?service=git-upload-pack`);
    check(
      "URLs: raw README.md as git has it (private), the repo's API (private), the core (shared), the page (no app here), no /p/ /b/ /git/",
      rawReadme.status === 200 && rawReadme.body === Buffer.from(tree["README.md"]).toString() && rawReadme.cache === PRIVATE && rawReadme.type === "text/plain; charset=utf-8" &&
        info.status === 200 && JSON.parse(info.body).gitUrl === created.gitUrl && info.cache === PRIVATE &&
        core.status === 200 && core.cache === "public, no-cache" &&
        page.status === 404 && /no web app/.test(page.body) &&
        gone.every((g) => g.status === 404 && g.location === null) &&
        alias.status === 302 && alias.location === `${created.gitUrl}/info/refs?service=git-upload-pack`,
      { rawReadme: { ...rawReadme, body: rawReadme.body.slice(0, 80) }, info: info.status, core: core.cache, page, gone: gone.map((g) => g.status), alias },
    );
  }
  // B3d: the renders (the core's `pcb export svg` / `sch export svg`) and the README's section
  const svgOf = (p: string) => Buffer.from(tree[p] ?? new Uint8Array()).toString("utf8");
  const renders = ["pcb-front.svg", "pcb-back.svg", "schematic.svg"].map((n) => ({ n, svg: svgOf(`.sharedcopper/renders/${n}`) }));
  results.renders = Object.fromEntries(renders.map((x) => [x.n, x.svg.length]));
  check(
    "renders: the PCB's front and back and the root sheet are KiCad SVG plots, without the plot's date",
    renders.every((x) => x.svg.length > 10_000 && /<svg[\s>]/.test(x.svg) && x.svg.includes("<title>SharedCopper render</title>") && !/SVG Image created as/.test(x.svg)),
    results.renders,
  );
  // B3d-2: the 3D views (KiCad's raytracer with the footprints' models from kicad-packages3D; the head board's own
  // models are in ../lib, outside the project's repository, so the views go without them)
  const isos = ["pcb-iso-front.png", "pcb-iso-back.png"].map((n) => ({ n, png: Buffer.from(tree[`.sharedcopper/renders/${n}`] ?? new Uint8Array()) }));
  results.isoRenders = Object.fromEntries(isos.map((x) => [x.n, x.png.length]));
  check(
    "renders: the 3D views from the front and the back are PNGs",
    isos.every((x) => x.png.length > 50_000 && x.png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))),
    results.isoRenders,
  );
  const index0 = JSON.parse(svgOf(".sharedcopper/renders/index.json")) as {
    schematic: number;
    board: number;
    summary: { board: { copperLayers: number; widthMm: number; heightMm: number; thicknessMm: number; footprints: { total: number } }; models?: { total: number; missing: { model: string; reason: string }[] }; sheets: number };
    errors?: string[];
  };
  const m0 = index0.summary.models;
  check(
    "renders: the 3D views have KiCad's library models; the index lists the project's own outside the repository",
    !!m0 && m0.total >= 60 && m0.missing.length > 0 && m0.missing.every((m) => m.model.startsWith("${KIPRJMOD}/../") && m.reason === "not in the repository"),
    m0,
  );
  results.renderIndex = index0;
  const b0 = index0.summary.board;
  check(
    "renders: the index names the state and the board's summary (layers, size, footprints)",
    index0.schematic === 0 && index0.board === 0 && !index0.errors && b0.copperLayers >= 2 && b0.widthMm > 5 && b0.heightMm > 5 && b0.thicknessMm > 0 && b0.footprints.total >= footprints.length * 0.8 && index0.summary.sheets >= 1,
    { index0, footprints: footprints.length },
  );
  const readme0 = svgOf("README.md");
  check(
    "README.md: made for the project, embedding the renders and the summary",
    readme0.startsWith("# ") && readme0.includes("<!-- sharedcopper:start -->") && readme0.includes("<!-- sharedcopper:end -->") && ["pcb-iso-front.png", "pcb-iso-back.png", "pcb-front.svg", "pcb-back.svg", "schematic.svg"].every((n) => readme0.includes(`<img src=".sharedcopper/renders/${n}"`)) && new RegExp(`${b0.copperLayers} copper layers · [\\d.]+ × [\\d.]+ mm`).test(readme0),
    readme0,
  );
  check(
    "clone: every file equals the project download (KiCad 10.0)",
    Object.keys(download).length === projectPaths.length && Object.entries(download).every(([p, d]) => same(d, tree[p])),
    Object.entries(download).filter(([p, d]) => !same(d, tree[p])).map(([p]) => p),
  );
  check("clone: one commit, the upload, by the uploader", firstLog.length === 1 && firstLog[0].author === "Uploader" && firstLog[0].subject === "Uploaded esp-xb2-head" && /SharedCopper-Schematic: 0\nSharedCopper-PCB: 0\nSharedCopper-Imports: 0/.test(firstLog[0].body), firstLog);
  check("clone: the files are KiCad 10.0's (sheet 20260306, PCB 20260206)", /\(version 20260306\)/.test(Buffer.from(tree["esp-xb2-head.kicad_sch"]).toString().slice(0, 200)) && /\(version 20260206\)/.test(Buffer.from(tree["esp-xb2-head.kicad_pcb"]).toString().slice(0, 200)), {
    sch: Buffer.from(tree["esp-xb2-head.kicad_sch"]).toString().slice(0, 60),
    pcb: Buffer.from(tree["esp-xb2-head.kicad_pcb"]).toString().slice(0, 60),
  });
  check("clone: committer SharedCopper, no email until accounts", gitOk(c1, ["log", "-1", "--format=%cn <%ce>|%an <%ae>"]).trim() === "SharedCopper <>|Uploader <>");

  // ---- 2. pull after live edits
  const s1 = await alice.set(symbols[0].kiid, { Value: "ALICE-1" });
  const b1 = await bob.set(footprints[0].kiid, { Value: "BOB-1" });
  const s2 = await alice.set(symbols[1].kiid, { Value: "ALICE-2" });
  r = git(c1, ["pull", "--ff-only"]);
  let l = logOf(c1);
  check("pull after live edits: one new commit (the edits are minutes apart at most)", r.code === 0 && l.length === 2, l.map((c) => c.subject));
  check("pull: author Alice (two of three versions), Bob as co-author, the versions listed", l[0].author === "Alice" && /Co-authored-by: Bob <>/.test(l[0].body) && l[0].body.includes(`Schematic version ${s1} by Alice`) && l[0].body.includes(`PCB version ${b1} by Bob`) && l[0].subject === "Edited the schematic and the PCB (3 versions)", l[0]);
  check("pull: the trailers name the state", new RegExp(`SharedCopper-Schematic: ${s2}\\nSharedCopper-PCB: ${b1}\\nSharedCopper-Imports: 0`).test(l[0].body));
  check("pull: the files have the edits", Buffer.from(readFileSync(join(c1, "esp-xb2-head.kicad_sch"))).includes("ALICE-2") && Buffer.from(readFileSync(join(c1, "esp-xb2-head.kicad_pcb"))).includes("BOB-1"));

  // ---- 3. named versions
  const s3 = await alice.set(symbols[2].kiid, { Value: "ALICE-3" });
  await fetch(`${base}/api/projects/${id}/schematic/history/names/${s3}`, { method: "PUT", body: JSON.stringify({ name: "Rev A" }), headers: { cookie: testSession("Alice").cookie } });
  const s4 = await alice.set(symbols[3].kiid, { Value: "ALICE-4" });
  const b2 = await bob.set(footprints[1].kiid, { Value: "BOB-2" });
  await fetch(`${base}/api/boards/${created.board}/history/names/${b2}`, { method: "PUT", body: JSON.stringify({ name: "PCB rev A" }), headers: { cookie: testSession("Bob").cookie } });
  r = git(c1, ["pull", "--ff-only"]);
  l = logOf(c1);
  check("named versions: a commit per name, in order", r.code === 0 && l.length === 4 && l[1].subject === "Rev A" && l[0].subject === "PCB rev A", l.map((c) => c.subject));
  check("named version: its commit ends at that version", new RegExp(`SharedCopper-Schematic: ${s3}\\n`).test(l[1].body) && new RegExp(`SharedCopper-Schematic: ${s4}\\nSharedCopper-PCB: ${b2}`).test(l[0].body), [l[1].body, l[0].body]);
  const rev = gitOk(c1, ["show", `${l[1].sha}:esp-xb2-head.kicad_sch`]);
  check("named version: its files are that version's", rev.includes("ALICE-3") && !rev.includes("ALICE-4"));
  // Its tag reached repo_refs (git.ts onRefs), so the repo's URLs name it; and a commit by its id
  const atTag = await fetch(`${base}${created.url}/-/raw/Rev-A/esp-xb2-head.kicad_sch`);
  const atTagText = await atTag.text();
  const atSha = await fetch(`${base}${created.url}/-/raw/${l[1].sha}/esp-xb2-head.kicad_sch`);
  check(
    "named version: /-/raw/<tag>/ and /-/raw/<commit>/ give its files (private: step 5)",
    atTag.status === 200 && atTagText === rev && (await atSha.text()) === rev && atSha.headers.get("cache-control") === "private, no-store",
    { tag: atTag.status, sha: atSha.status },
  );

  // ---- 4. an import over HTTP (B3a): a commit of its own
  const incoming = readTree(join(opt.fixture!, "new"));
  const form = new FormData();
  for (const [p, d] of Object.entries(incoming)) if (p !== "README") form.append("files", new Blob([d]), p);
  form.set("source", "ESP-XB2@9e93807");
  form.set("author", "ESP-XB2 thread");
  const imp = (await (await fetch(`${base}/api/projects/${id}/files`, { method: "POST", body: form })).json()) as { versions: { schematic?: number; board?: number }; import: number };
  r = git(c1, ["pull", "--ff-only"]);
  l = logOf(c1);
  check("import: its own commit, by its author, with its source", r.code === 0 && l[0].subject === "Update files (ESP-XB2@9e93807)" && l[0].author === "ESP-XB2 thread" && /SharedCopper-Imports: 1/.test(l[0].body) && /Replaced lib\/ESP-XB2.kicad_sym/.test(l[0].body), { imp, commit: l[0] });
  check("import: the library file is the imported one", same(readTree(c1)["lib/ESP-XB2.kicad_sym"], incoming["lib/ESP-XB2.kicad_sym"]));
  await caughtUp(alice, imp.versions.schematic ?? 0);
  await caughtUp(dave, imp.versions.schematic ?? 0);
  await caughtUp(bob, imp.versions.board ?? 0);

  // ---- 5. a push of a schematic change
  const schPath = join(c1, "esp-xb2-head.kicad_sch");
  let text = readFileSync(schPath, "utf8");
  // A placed symbol's Value (not the library cache's): after lib_symbols, the first instance's
  const inst = text.indexOf("\n\t(symbol\n\t\t(lib_id ");
  const valueAt = text.indexOf('(property "Value" "', inst);
  const valueEnd = text.indexOf('"', valueAt + 19);
  const oldValue = text.slice(valueAt + 19, valueEnd);
  text = `${text.slice(0, valueAt + 19)}PUSHED-1${text.slice(valueEnd)}`;
  writeFileSync(schPath, text);
  gitOk(c1, ["commit", "-am", "Carol's value change"], "Carol");
  const pushed = head(c1);
  const schBefore = (await getJson<{ schSeq: number }>(`/api/projects/${id}`)).schSeq;
  r = git(c1, ["push"]);
  const info = await getJson<{ schSeq: number; seq: number }>(`/api/projects/${id}`);
  const hist = await getJson<{ versions: { seq: number; author: string; summary: string; source?: { doc: string; what: string } }[] }>(`/api/projects/${id}/schematic/history?limit=3`);
  check("push: accepted, imported as one schematic version", r.code === 0 && info.schSeq === schBefore + 1 && /SharedCopper: imported [0-9a-f]{12}: schematic version/.test(r.err), { old: oldValue, err: r.err, schSeq: info.schSeq });
  check("push: the history shows it, by the pusher, from the commit", hist.versions[0].author === "Carol" && hist.versions[0].summary.startsWith(`Update files (git push ${pushed.slice(0, 12)})`), hist.versions[0]);
  check("push: the remote's tip is the pushed commit; status clean", remoteTip(url) === pushed && /^## master\.\.\.origin\/master\n$/.test(gitOk(c1, ["status", "-sb"])), gitOk(c1, ["status", "-sb"]));
  r = git(c1, ["pull", "--ff-only"]);
  check("push: a pull after it brings nothing", r.code === 0 && head(c1) === pushed && /Already up to date/.test(r.out), r.out);
  await caughtUp(alice, info.schSeq);
  await caughtUp(dave, info.schSeq);
  const serverSch = (await getJson<{ files: Record<string, string> }>(`/api/projects/${id}/schematic`)).files;
  const a = alice.save() as Record<string, string>;
  const d = dave.save() as Record<string, string>;
  check("push: both live clients of the schematic converge on the server's", JSON.stringify(a) === JSON.stringify(serverSch) && JSON.stringify(d) === JSON.stringify(serverSch) && serverSch["esp-xb2-head.kicad_sch"].includes("PUSHED-1"));
  const s5 = await alice.set(symbols[4].kiid, { Value: "ALICE-5" });
  r = git(c1, ["pull", "--ff-only"]);
  l = logOf(c1);
  check("push: a live edit after it is a commit on top of it", r.code === 0 && l[1].sha === pushed && l[0].author === "Alice" && new RegExp(`SharedCopper-Schematic: ${s5}`).test(l[0].body), l.slice(0, 2).map((c) => c.subject));
  const afterPush = gitOk(c1, ["diff", "--stat", `${pushed}..HEAD`]);
  results.diffAfterPush = afterPush;
  check("push: the next commit changes only what was edited since (the sheet)", /esp-xb2-head\.kicad_sch/.test(afterPush) && !/kicad_pcb|kicad_pro|lib\//.test(afterPush), afterPush);
  // The server's log line (its stdout is read only once the event loop runs again: git ran synchronously)
  let keptLine: string | undefined;
  for (let i = 0; i < 100 && !keptLine; i++, await sleep(50)) keptLine = serverLog.join("").split("\n").find((line) => line.includes(`renders of {"schematic":${s5},`));
  check("schematic only: the 3D views kept from the base commit, not drawn again", /\(kept pcb-iso-front\.png, pcb-iso-back\.png\)/.test(keptLine ?? "") && !/pcb-iso/.test(afterPush), { keptLine, afterPush });

  // ---- 6. a library-only push
  const libPath = join(c1, "lib/ESP-XB2.pretty/Castellated_1x1.kicad_mod");
  writeFileSync(libPath, readFileSync(libPath, "utf8").replace(/\(descr "([^"]*)"/, '(descr "$1 (pushed)"'));
  gitOk(c1, ["commit", "-am", "Footprint description"], "Carol");
  const libPushed = head(c1);
  const imports0 = (await getJson<unknown[]>(`/api/projects/${id}/imports`)).length;
  r = git(c1, ["push"]);
  const imports1 = await getJson<{ versions: object; files: { path: string }[] }[]>(`/api/projects/${id}/imports`);
  check("library push: one import, no document version, the tip is the pushed commit", r.code === 0 && imports1.length === imports0 + 1 && !Object.keys(imports1[imports1.length - 1].versions).length && remoteTip(url) === libPushed, { err: r.err, last: imports1[imports1.length - 1] });
  r = git(c1, ["fetch"]);
  check("library push: nothing new to fetch", r.code === 0 && gitOk(c1, ["rev-parse", "origin/master"]).trim() === libPushed);

  // ---- 7. deterministic SHAs
  const before = gitOk(c1, ["log", "--format=%H", "origin/master"]).trim();
  await stopServer(server);
  server = await startServer(data);
  const tipAfter = remoteTip(url);
  r = git(c1, ["fetch"]);
  check("restart: the same tip, nothing new to fetch", tipAfter === libPushed && r.code === 0 && gitOk(c1, ["log", "--format=%H", "origin/master"]).trim() === before, tipAfter);
  rmSync(join(out, "clone2"), { recursive: true, force: true });
  git(out, ["clone", url, "clone2"]);
  check("restart: a new clone has the same commits", gitOk(join(out, "clone2"), ["log", "--format=%H"]).trim() === before);
  // The same history from scratch, twice: two copies of the data without their git/ directory
  await stopServer(server);
  const shas: string[] = [];
  for (const n of [1, 2]) {
    const copy = join(out, `data-copy${n}`);
    cpSync(data, copy, { recursive: true });
    rmSync(join(copy, "projects", id, "git"), { recursive: true, force: true });
    const s = await startServer(copy, port + n);
    git(out, ["clone", `http://127.0.0.1:${port + n}${created.gitUrl}`, `clone-copy${n}`]);
    shas.push(gitOk(join(out, `clone-copy${n}`), ["log", "--format=%H %s"]).trim());
    await stopServer(s);
  }
  results.fromScratch = shas;
  check("the same history from scratch, twice: the same commits", shas[0] === shas[1] && shas[0].split("\n").length >= 3, shas[0].split("\n"));
  server = await startServer(data);
  // the live clients reconnect to the restarted server
  for (const c of [alice, dave, bob]) c.close();
  const alice2 = await Live.join(`sch:${id}`, "Alice");
  const bob2 = await Live.join(created.board, "Bob");

  // ---- 8. non-fast-forward pushes
  gitOk(c1, ["pull", "--ff-only"]);
  const c3 = join(out, "clone3");
  gitOk(out, ["clone", url, "clone3"]);
  gitOk(c3, ["reset", "--hard", "HEAD~1"]);
  writeFileSync(join(c3, "esp-xb2-head.kicad_sch"), readFileSync(join(c3, "esp-xb2-head.kicad_sch"), "utf8").replace('(property "Value" "PUSHED-1"', '(property "Value" "STALE"'));
  gitOk(c3, ["commit", "-am", "On an old base"], "Erin");
  const tip0 = remoteTip(url);
  r = git(c3, ["push"]);
  check("non-fast-forward: git itself refuses (pull first)", r.code !== 0 && /non-fast-forward|fetch first|rejected/.test(r.err) && remoteTip(url) === tip0, r.err);
  r = git(c3, ["push", "--force"]);
  check("forced non-fast-forward: SharedCopper refuses, pull first", r.code !== 0 && /SharedCopper doesn't allow replacing existing commits/.test(r.err) && /Run git pull, then push without --force/.test(r.err) && remoteTip(url) === tip0, r.err);

  // ---- 9. live edits after the fetch, before the push
  writeFileSync(schPath, readFileSync(schPath, "utf8").replace('(property "Value" "PUSHED-1"', '(property "Value" "PUSHED-2"'));
  gitOk(c1, ["commit", "-am", "Carol again"], "Carol");
  const b3 = await bob2.set(footprints[2].kiid, { Value: "BOB-3" });
  r = git(c1, ["push"]);
  check("live edit after the fetch: refused, pull first, naming the version", r.code !== 0 && /SharedCopper has changes you don't have yet/.test(r.err) && r.err.includes(`PCB version ${b3} by Bob`), r.err);
  r = git(c1, ["pull", "--rebase"]);
  const rebased = r.code === 0;
  r = git(c1, ["push"]);
  check("then pull --rebase and push: taken; the tip is the rebased commit", rebased && r.code === 0 && remoteTip(url) === head(c1) && logOf(c1)[1].body.includes(`PCB version ${b3} by Bob`), r.err);

  // ---- 10. a push racing a live edit
  const proxyPort = port + 10;
  let raced: number | null = null;
  const proxy = createServer((req, res) => {
    const forward = () => {
      const up = request({ host: "127.0.0.1", port, method: req.method, path: req.url, headers: req.headers }, (r2) => {
        res.writeHead(r2.statusCode ?? 502, r2.headers);
        r2.pipe(res);
      });
      req.pipe(up);
    };
    if (req.method === "POST" && req.url?.endsWith("/git-receive-pack") && raced === null) {
      // The advertisement is done; a live edit lands before the push arrives
      req.pause();
      bob2.set(footprints[3].kiid, { Value: "BOB-RACE" }).then((seq) => {
        raced = seq;
        forward();
      });
    } else forward();
  });
  await new Promise<void>((ok) => proxy.listen(proxyPort, "127.0.0.1", ok));
  writeFileSync(schPath, readFileSync(schPath, "utf8").replace('(property "Value" "PUSHED-2"', '(property "Value" "PUSHED-3"'));
  gitOk(c1, ["commit", "-am", "Carol races Bob"], "Carol");
  const tipRace = remoteTip(url);
  const importsRace = (await getJson<unknown[]>(`/api/projects/${id}/imports`)).length;
  r = await gitAsync(c1, ["push", `http://127.0.0.1:${proxyPort}${created.gitUrl}`, "HEAD:master"]);
  proxy.close();
  check(
    "push racing a live edit: refused, pull first, naming the version",
    r.code !== 0 && raced !== null && /SharedCopper has changes you don't have yet/.test(r.err) && r.err.includes(`PCB version ${raced} by Bob`) && /git pull/.test(r.err),
    { raced, err: r.err },
  );
  const carolsRace = head(c1);
  gitOk(c1, ["fetch"]);
  const afterRace = logOf(c1, "origin/master");
  check(
    "push racing a live edit: nothing imported; master moves on with Bob's edit only",
    (await getJson<unknown[]>(`/api/projects/${id}/imports`)).length === importsRace && afterRace[1].sha === tipRace && afterRace[0].author === "Bob" && afterRace[0].sha !== carolsRace,
    afterRace.slice(0, 2).map((c) => `${c.author}: ${c.subject}`),
  );
  r = git(c1, ["pull", "--rebase"]);
  const r2 = git(c1, ["push"]);
  check("then pull --rebase and push: taken", r.code === 0 && r2.code === 0 && remoteTip(url) === head(c1), r2.err);

  // ---- 11. files outside the project (B3d): kept in git, never imported; README prose kept
  const readmeNow = readFileSync(join(c1, "README.md"), "utf8");
  writeFileSync(join(c1, "README.md"), readmeNow.replace(/^(# [^\n]*\n)/, "$1\nCarol's intro.\n") + "\n## Firmware\n\nSee firmware/.\n");
  mkdirSync(join(c1, "firmware"), { recursive: true });
  writeFileSync(join(c1, "firmware/main.c"), "int main(void) { return 0; }\n");
  gitOk(c1, ["add", "-A"]);
  gitOk(c1, ["commit", "-m", "README and firmware"], "Carol");
  const importsOther = (await getJson<unknown[]>(`/api/projects/${id}/imports`)).length;
  const otherPushed = head(c1);
  r = git(c1, ["push"]);
  check(
    "other files: taken, nothing imported, the tip is the pushed commit",
    r.code === 0 && /changes only files outside the KiCad project; nothing to import/.test(r.err) && (await getJson<unknown[]>(`/api/projects/${id}/imports`)).length === importsOther && remoteTip(url) === otherPushed,
    r.err,
  );
  const b4 = await bob2.set(footprints[4].kiid, { Value: "BOB-4" });
  r = git(c1, ["pull", "--ff-only"]);
  const readmeAfter = readFileSync(join(c1, "README.md"), "utf8");
  check(
    "other files: a live edit's commit keeps them; the README's prose kept, its section updated",
    r.code === 0 && logOf(c1)[1].sha === otherPushed && new RegExp(`SharedCopper-PCB: ${b4}`).test(logOf(c1)[0].body) && existsSync(join(c1, "firmware/main.c")) && readmeAfter.includes("Carol's intro.") && readmeAfter.includes("See firmware/.") && readmeAfter.includes("<!-- sharedcopper:start -->"),
    { log: logOf(c1).slice(0, 2).map((c) => c.subject), readmeAfter },
  );
  const tipNow = remoteTip(url);
  writeFileSync(join(c1, "other.kicad_pcb"), "(kicad_pcb (version 20240108))\n");
  gitOk(c1, ["add", "other.kicad_pcb"]);
  gitOk(c1, ["commit", "-m", "A second board"], "Carol");
  r = git(c1, ["push"]);
  check("a second PCB: refused (one board per project)", r.code !== 0 && /SharedCopper can't accept this push:/.test(r.err) && /other\.kicad_pcb: wrong PCB file; this project uses esp-xb2-head\.kicad_pcb/.test(r.err) && remoteTip(url) === tipNow, r.err);
  gitOk(c1, ["reset", "--hard", "origin/master"]);
  writeFileSync(schPath, "(kicad_sch (version 20250114) (this is not a schematic\n");
  gitOk(c1, ["commit", "-am", "A broken sheet"], "Carol");
  r = git(c1, ["push"]);
  check("a sheet KiCad can't read: refused with KiCad's reason (B3a's 422)", r.code !== 0 && /SharedCopper can't import this push: KiCad couldn't read the imported schematic/.test(r.err) && remoteTip(url) === tipNow, r.err);
  gitOk(c1, ["reset", "--hard", "origin/master"]);
  gitOk(c1, ["rm", "-q", "esp-xb2-head.kicad_sch"]);
  gitOk(c1, ["commit", "-m", "No root sheet"], "Carol");
  r = git(c1, ["push"]);
  check("a deleted sheet the hierarchy still uses: refused", r.code !== 0 && /esp-xb2-head\.kicad_sch: deleted, but still referenced by a schematic sheet/.test(r.err) && remoteTip(url) === tipNow, r.err);
  gitOk(c1, ["reset", "--hard", "origin/master"]);
  r = git(c1, ["push", "origin", "HEAD:refs/heads/other"]);
  check("another branch: refused (one branch, master)", r.code !== 0 && /only accepts pushes to master/.test(r.err), r.err);

  // ---- 12. the last clone, for kicad-cli 10.0 (scripts/git-test.sh)
  gitOk(out, ["clone", url, "clone-final"]);
  const finalLog = logOf(join(out, "clone-final"));
  results.finalLog = finalLog.map((c) => `${c.sha.slice(0, 12)} ${c.author}: ${c.subject}`);
  check("final clone: every commit is linear, the tip is the server's", finalLog[0].sha === remoteTip(url) && gitOk(join(out, "clone-final"), ["rev-list", "--merges", "HEAD"]).trim() === "", results.finalLog);
  for (const c of [alice2, bob2]) c.close();
} catch (e) {
  status = 1;
  // fetch's "fetch failed" says why only in its cause
  const cause = (e as Error)?.cause;
  check("the test ran to the end", false, `${String((e as Error).stack ?? e)}${cause ? `
cause: ${String((cause as Error).stack ?? cause)}` : ""}`);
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
