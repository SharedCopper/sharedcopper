// SPDX-License-Identifier: AGPL-3.0-or-later
//
// B3d (plans/repo-model.md, plans/git-overlay-b3d.md): the git bridge (git.ts FileGitBridge) with files
// outside the KiCad project, its renders and its README.md section, against a fake project (no KiCad
// core: GitProjectSource is a seam) so it runs in seconds anywhere git does (Windows included). The
// real project, core and renders: server/test/git-test.ts and mirror-test.ts (scripts/git-test.sh,
// scripts/mirror-test.sh).
//
//   node server/test/git-overlay-test.ts --out <dir> [--port 18700]
//
// Covers: a clone's README.md (its section linking the renders branch) and nothing drawn for a fetch; no
// churn without changes; live edits as overlay commits that keep other files (and remove B3d-2's renders
// from master); opaque-only pushes (also while the project is edited live), mixed pushes, the README's
// section kept to SharedCopper while the user's prose stays; a README without markers left alone; the
// renders branch (plans/pcb-3d-export-b3d3.md) made at a mirror sync: one commit with no parent, hidden on
// SharedCopper, refused to pushes, without a reflog, pushed to the mirror after master and forced there,
// redrawn only when the state changes (or the board's own 3D model beside the project, read from the commit drawn),
// the 3D views and model kept when the board hasn't, a failed render and
// a retry said in its README.md, replaced commits pruned, hidden in an older repository too; a mirror's
// opaque-only commits imported as a fast-forward and, when both sides moved, merged (a README conflict
// settled in SharedCopper's section); a mirror whose project files diverged still goes to a dated branch,
// without the renders.

import { spawn, type ChildProcess } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { FsBlobStore } from "../src/blobs.ts";
import { type CommitFiles, FileGitBridge, type GitRef, type GitCommitRecord, type GitCommitStore, type GitName, type GitProjectSource, type GitRenders, type MirrorRemote, type PreviousRenders, type PushInput, type PushOutcome } from "../src/git.ts";
import { sameState, timeline, uploadCommit, type GitState, type GitStep, type GitVersion } from "../src/git-plan.ts";
import { MARK_END, MARK_START, RENDERS_REF, type CoarserModel } from "../src/git-readme.ts";

const { values: opt } = parseArgs({ options: { out: { type: "string" }, port: { type: "string", default: "18700" } } });
if (!opt.out) throw new Error("--out is required");
const out = resolve(opt.out);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const port = Number(opt.port);
const hostPort = port + 1;

const results: { name: string; ok: boolean; detail?: unknown }[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  results.push({ name, ok, ...(ok ? {} : { detail }) });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `\n     ${JSON.stringify(detail)?.slice(0, 1500)}`}`);
};

const ISO = ["pcb-iso-front.png", "pcb-iso-back.png"];
const MODEL = ["pcb.step", "pcb.stl"];
/** The bridge's file limit here, and a file over it. */
const LIMIT = 4096;
const BIG = 5000;
/** The fake board's own 3D model, beside the project's KiCad files (B3d: outside them, so only in git). */
const U1_MODEL = "lib/3d/U1.step";

// ---- the fake project: a schematic and a PCB whose files say their version
const T0 = Date.UTC(2026, 10, 1, 12);
class FakeSource implements GitProjectSource {
  sch = new Map<number, string>([[0, "(kicad_sch (version 0))\n"]]);
  pcb = new Map<number, string>([[0, "(kicad_pcb (version 0))\n"]]);
  versions: GitVersion[] = [];
  renders = 0;
  /** 3D views drawn (not kept from the renders branch). */
  isoDrawn = 0;
  /** 3D models made (not kept from the renders branch). */
  modelsMade = 0;
  renderError: string | null = null;
  /** The 3D views' model library out of reach: no 3D views, drawn again on the next sync. */
  renderRetry = false;
  /** An STL over the bridge's file limit (BIG bytes). */
  bigStl = false;
  /** The STL made coarser to fit (git-source.ts SMALLER), as render() says. */
  coarseStl: CoarserModel | null = null;
  /** The file limit render() was last given. */
  maxFileBytes = 0;
  /** What each render() read of U1_MODEL from the commit (null: none there). */
  u1: (string | null)[] = [];
  /** What each render() found in the commit's chips/ folder (the project's own chip modules). */
  chips: string[][] = [];
  /** What render() last got asking for a project file as a file outside the project (none: those are tree()'s). */
  projectFileAsOther: Uint8Array | null | undefined;
  /** Named versions (tags). */
  named: GitName[] = [];
  private clock = T0;

  live(): GitState {
    return { schematic: Math.max(...this.sch.keys()), board: Math.max(...this.pcb.keys()), imports: 0 };
  }
  edit(doc: "schematic" | "board", author: string, text?: string) {
    const m = doc === "schematic" ? this.sch : this.pcb;
    const seq = Math.max(...m.keys()) + 1;
    m.set(seq, text ?? `(${doc === "schematic" ? "kicad_sch" : "kicad_pcb"} (version ${seq}) (by "${author}"))\n`);
    this.clock += 60_000;
    this.versions.push({ doc, seq, at: this.clock, author, summary: `Edit ${seq}` });
    return seq;
  }
  has(id: string) {
    return id === "p1" || id === "p2";
  }
  dir(id: string) {
    return join(out, id);
  }
  title() {
    return "Fake Board";
  }
  async state() {
    return this.live();
  }
  /** The 3D models the project has. */
  owned = new Set<string>();
  models() {
    return this.owned;
  }
  async initial() {
    const state = { schematic: 0, board: 0, imports: 0 };
    return { state, plan: uploadCommit({ state, at: T0, by: "Uploader", title: "fake" }) };
  }
  async steps(_id: string, from: GitState, to: GitState): Promise<GitStep[]> {
    const pick = (doc: GitVersion["doc"], a: number | null, b: number | null) => this.versions.filter((v) => v.doc === doc && v.seq > (a ?? 0) && v.seq <= (b ?? 0));
    return timeline(from, pick("schematic", from.schematic, to.schematic), pick("board", from.board, to.board), []);
  }
  async names(): Promise<GitName[]> {
    return this.named;
  }
  async tree(_id: string, s: GitState) {
    const t = new Map<string, Uint8Array>();
    t.set("fake.kicad_pro", Buffer.from("{}\n"));
    t.set("fake.kicad_sch", Buffer.from(this.sch.get(s.schematic)!));
    t.set("fake.kicad_pcb", Buffer.from(this.pcb.get(s.board!)!));
    return t;
  }
  async render(_id: string, s: GitState, _tree: Map<string, Uint8Array>, other: CommitFiles, previous: PreviousRenders, maxFileBytes: number): Promise<GitRenders> {
    this.renders++;
    // The board's own 3D model (U1: `${KIPRJMOD}/lib/3d/U1.step`) from the commit drawn, as git-source.ts reads it
    const u1Data = await other(U1_MODEL);
    const u1 = u1Data ? Buffer.from(u1Data).toString() : null;
    this.u1.push(u1);
    this.chips.push((await other.list("chips/")).map((f) => f.path));
    this.projectFileAsOther = await other("fake.kicad_pcb");
    this.maxFileBytes = maxFileBytes;
    let coarser: GitRenders["coarser"];
    const files = new Map<string, Uint8Array>();
    const errors = this.renderError ? [this.renderError] : [];
    if (!this.renderError) files.set("pcb-front.svg", Buffer.from(`<svg>front ${s.board}</svg>\n`));
    files.set("pcb-back.svg", Buffer.from(`<svg>back ${s.board}</svg>\n`));
    // The 3D views and model as git-source.ts makes them: kept from the renders branch when made from the same
    // inputs (the board), none while the library is out of reach
    const kept: string[] = [];
    const modelErrors: string[] = [];
    const inputs: Record<string, string> = {};
    const keep = async (group: string, hash: string, names: string[]) => {
      if (previous.index?.inputs?.[group] !== hash) return false;
      const old = await Promise.all(names.filter((n) => previous.index!.files[n] !== undefined).map(async (n) => [n, await previous.file(n)] as const));
      if (!old.every(([, d]) => d)) return false;
      for (const [n, d] of old) files.set(n, d!), kept.push(n);
      return true;
    };
    if (this.renderRetry) errors.push("the PCB's 3D views: kicad-packages3D 10.0.8 was unreachable; will retry on the next sync");
    else {
      inputs["3d"] = `board ${s.board}${u1 === null ? "" : `, U1 ${u1}`}`;
      if (!(await keep("3d", inputs["3d"], ISO))) {
        this.isoDrawn++;
        files.set("pcb-iso-front.png", Buffer.from(`PNG iso front ${s.board}\n`));
        files.set("pcb-iso-back.png", Buffer.from(`PNG iso back ${s.board}\n`));
      }
      inputs.model = `model of board ${s.board}${u1 === null ? "" : `, U1 ${u1}`}`;
      if (await keep("model", inputs.model, MODEL)) {
        modelErrors.push(...(previous.index!.modelErrors ?? []));
        coarser = previous.index!.coarser;
      } else {
        this.modelsMade++;
        if (this.coarseStl) coarser = { "pcb.stl": this.coarseStl };
        files.set("pcb.stl", Buffer.from(`STL board ${s.board}\n`.padEnd(this.bigStl ? BIG : 0, ".")));
        if (!this.renderError) files.set("pcb.step", Buffer.from(`STEP board ${s.board}\n`));
        else modelErrors.push("Couldn't export the STEP file: no board outline");
      }
    }
    files.set("schematic.svg", Buffer.from(`<svg>schematic ${s.schematic}</svg>\n`));
    const missing = [{ reference: "J1", model: "${KIPRJMOD}/../lib/3d/J1.step", reason: "not in the repository" }];
    if (u1 === null) missing.push({ reference: "U1", model: `\${KIPRJMOD}/${U1_MODEL}`, reason: "not in the repository" });
    const models = { total: 3, missing: this.renderRetry ? [] : missing };
    return {
      files,
      summary: { board: { copperLayers: 2, widthMm: 50, heightMm: 30.5, thicknessMm: 1.6, footprints: { front: s.board!, back: 1, total: s.board! + 1 } }, models, sheets: 1 },
      errors,
      modelErrors,
      ...(this.renderRetry ? { retry: true } : {}),
      inputs,
      kept,
      ...(coarser ? { coarser } : {}),
    };
  }
  private imported: ({ state: GitState } & NonNullable<ReturnType<GitProjectSource["importOf"]>>) | null = null;
  importOf(_id: string, state: GitState) {
    return this.imported && sameState(this.imported.state, state) ? this.imported : null;
  }
  async importPush(_id: string, push: PushInput): Promise<PushOutcome> {
    const live = this.live();
    const changed = push.changed.size > 0 || push.removed.length > 0;
    // (Each file is one item: both sides changing it is a conflict)
    const both = (["schematic", "board"] as const).some((doc) => push.changed.has(`fake.kicad_${doc === "board" ? "pcb" : "sch"}`) && live[doc] !== push.base[doc]);
    if (both) return { ok: false, conflict: true, lines: ["SharedCopper has newer changes to the same items:", "Run git pull, then push again."] };
    for (const [path, data] of push.changed) {
      if (path === "fake.kicad_sch") this.edit("schematic", push.author, Buffer.from(data).toString());
      else if (path === "fake.kicad_pcb") this.edit("board", push.author, Buffer.from(data).toString());
      else return { ok: false, lines: ["SharedCopper can't accept this push:", `  ${path}: the fake keeps only its sheet and PCB.`] };
    }
    if (push.removed.length) return { ok: false, lines: ["SharedCopper can't accept this push:", `  ${push.removed[0]}: required project file; can't be deleted.`] };
    if (changed) this.imported = { state: this.live(), before: live, at: this.clock, author: push.author, source: `${push.via} ${push.sha.slice(0, 12)}` };
    return { ok: true, state: changed ? this.live() : push.base, lines: [changed ? "SharedCopper: imported." : "SharedCopper: nothing to import.", ...(push.opaque.length ? [`  kept as they are: ${push.opaque.join(", ")}`] : [])] };
  }
}

/** Of p1, unless another project is named (p2: a copy). */
class MemCommits implements GitCommitStore {
  readonly rows = new Map<string, GitCommitRecord[]>();
  readonly pend = new Map<string, GitCommitRecord | null>();
  last(p = "p1") {
    return this.rows.get(p)?.at(-1) ?? null;
  }
  list(p = "p1") {
    return [...(this.rows.get(p) ?? [])];
  }
  append(p: string, r: GitCommitRecord) {
    this.rows.set(p, [...this.list(p), r]);
  }
  clear(p: string) {
    this.rows.delete(p);
  }
  pending(p = "p1") {
    return this.pend.get(p) ?? null;
  }
  setPending(p: string, r: GitCommitRecord | null) {
    this.pend.set(p, r);
  }
}

// ---- git, as a user runs it (async: the bridge's hook answers in this process)
const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(out, "gitconfig"), GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", GIT_CEILING_DIRECTORIES: dirname(out) };
writeFileSync(join(out, "gitconfig"), "[init]\n\tdefaultBranch = master\n[advice]\n\tdetachedHead = false\n[core]\n\tautocrlf = false\n\tsymlinks = true\n");
const gitLog: string[] = [];
function git(cwd: string, args: string[], who = "Carol"): Promise<{ code: number; out: string; err: string }> {
  return new Promise((ok) => {
    const p = spawn("git", ["-c", `user.name=${who}`, "-c", `user.email=${who.toLowerCase()}@example.com`, ...args], { cwd, env: gitEnv, windowsHide: true });
    let o = "";
    let e = "";
    p.stdout.on("data", (d) => (o += d));
    p.stderr.on("data", (d) => (e += d));
    p.on("close", (code) => {
      gitLog.push(`$ git ${args.join(" ")}  (${cwd}, exit ${code})\n${o}${e}`);
      ok({ code: code ?? -1, out: o, err: e });
    });
  });
}
async function gitOk(cwd: string, args: string[], who?: string) {
  const r = await git(cwd, args, who);
  if (r.code) throw new Error(`git ${args.join(" ")}: exit ${r.code}: ${r.err}`);
  return r.out;
}
const head = async (cwd: string, ref = "HEAD") => (await gitOk(cwd, ["rev-parse", ref])).trim();
const subjects = async (cwd: string, range = "HEAD") => (await gitOk(cwd, ["log", "--format=%s", range])).trim().split("\n");
const read = (cwd: string, path: string) => (existsSync(join(cwd, path)) ? readFileSync(join(cwd, path), "utf8") : null);
const write = (cwd: string, path: string, text: string) => {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), text);
};

// ---- the bridge behind HTTP
const source = new FakeSource();
const commits = new MemCommits();
const serverLog: string[] = [];
const blobs = new FsBlobStore(join(out, "blobs"));
/** The refs the bridge said the repository has, after each change (repo_refs, for the repo's URLs). */
const published: GitRef[][] = [];
const bridge = new FileGitBridge({
  source,
  commits,
  maxBytes: 50 << 20,
  publicUrl: "https://sc.example/",
  blobs,
  maxFileBytes: LIMIT,
  projectUrl: async (p) => `https://sc.example/alice/${p}`,
  onRefs: async (_p, refs) => void published.push(refs),
  log: (m) => serverLog.push(m),
  pruneEveryMs: 0,
  pruneExpire: "now",
});
/** Set: the pusher's access is gone by the time a push is imported (repo-http.ts asks again then), with this reason. */
let refusePush: string | null = null;
// (As the server mounts it: /<org>/<repo>.git, the repo's project; repo-http.ts)
const server = createServer((req, res) => {
  const u = new URL(req.url ?? "/", "http://x");
  const m = /^\/alice\/([^/]+)\.git\/(.*)$/.exec(u.pathname);
  if (!m) return void res.writeHead(404).end();
  void bridge.handle(req, res, m[1], m[2], u.searchParams, async () => refusePush);
});
await new Promise<void>((ok) => server.listen(port, "127.0.0.1", ok));
const url = `http://127.0.0.1:${port}/alice/p1.git`;

// ---- the mirror's host (server/test/mirror-host.ts)
const TOKEN = `glpat-${randomBytes(12).toString("hex")}`;
const ADMIN = `admin-${randomBytes(12).toString("hex")}`;
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
writeFileSync(join(out, "app.pub.pem"), keys.publicKey.export({ type: "spki", format: "pem" }));
mkdirSync(join(out, "host/gl/acme"), { recursive: true });
await gitOk(out, ["init", "-q", "--bare", join(out, "host/gl/acme/board.git")]);
const hostBase = `http://127.0.0.1:${hostPort}`;
const mirrorUrl = `${hostBase}/gl/acme/board.git`;
const adminArgs = ["-c", `http.${hostBase}/.extraHeader=Authorization: Basic ${Buffer.from(`admin:${ADMIN}`).toString("base64")}`];
writeFileSync(join(out, "host.jsonl"), "");
let hostProc: ChildProcess | null = null;
const remote: MirrorRemote = { url: mirrorUrl, username: "sc-bot", password: TOKEN, branch: "master", label: "acme/board" };

let failed = false;
try {
  hostProc = spawn(process.execPath, [join(root, "server/test/mirror-host.ts"), "--port", String(hostPort), "--root", join(out, "host"), "--token", TOKEN, "--admin", ADMIN, "--app-id", "1", "--public-key", join(out, "app.pub.pem"), "--log", join(out, "host.jsonl")], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((ok, fail) => {
    hostProc!.stdout!.on("data", (d) => String(d).includes("listening") && ok());
    hostProc!.on("exit", (code) => fail(new Error(`the host exited ${code}`)));
  });

  // ---- 1. clone: the project and a README.md made for it, whose section embeds the renders branch; nothing drawn
  const c1 = join(out, "c1");
  await gitOk(out, ["clone", "-q", url, c1]);
  const files = (await gitOk(c1, ["ls-files"])).trim().split("\n").sort();
  check("clone: the project's files and README.md, no renders", files.join() === ["README.md", "fake.kicad_pcb", "fake.kicad_pro", "fake.kicad_sch"].join(), files);
  const readme1 = read(c1, "README.md")!;
  const on = (name: string) => `../sharedcopper/renders/${name}`;
  check(
    "clone: README.md has a title and SharedCopper's section: the renders and the 3D model by the branch's name, the details, the link",
    readme1.startsWith("# Fake Board\n\n" + MARK_START) &&
      readme1.trimEnd().endsWith(MARK_END) &&
      readme1.includes(`| <img src="${on("pcb-iso-front.png")}" alt="Front 3D view of the PCB"> | <img src="${on("pcb-iso-back.png")}" alt="Back 3D view of the PCB"> |\n| <img src="${on("pcb-front.svg")}" alt="Front 2D plot of the PCB"> | <img src="${on("pcb-back.svg")}"`) &&
      readme1.includes(`3D model: [View STL](${on("pcb.stl")}) · [Download STEP](../../raw/sharedcopper/renders/pcb.step)`) &&
      readme1.includes(`<img src="${on("schematic.svg")}" alt="Schematic">`) &&
      readme1.includes("[sharedcopper/renders](../../tree/sharedcopper/renders)") &&
      readme1.includes("https://sc.example/alice/p1"),
    readme1,
  );
  check("clone: one commit (the upload), nothing drawn (the renders are for mirrors)", (await subjects(c1)).length === 1 && source.renders === 0, { log: await subjects(c1), renders: source.renders });
  check("clone: SharedCopper's refs hidden", !(await gitOk(c1, ["ls-remote", url])).includes("sharedcopper"));
  const master1 = await head(c1);
  const refs1 = published.at(-1);
  check("clone: the bridge published the repository's refs (not the hidden renders branch)", refs1?.length === 1 && refs1[0].refName === "refs/heads/master" && refs1[0].sha === master1 && refs1[0].kind === "branch", published);
  const raw1 = await bridge.file("p1", "refs/heads/master", "README.md");
  const byId = await bridge.file("p1", master1, "fake.kicad_pro");
  check(
    "file(): a file at a ref or a commit as git has it; none for a missing path or a missing ref",
    raw1?.bytes.toString() === readme1 &&
      byId?.bytes.toString() === read(c1, "fake.kicad_pro") &&
      (await bridge.file("p1", "refs/heads/master", "nope.txt")) === null &&
      (await bridge.file("p1", "refs/heads/nope", "README.md")) === null,
    { raw1: raw1?.sha, byId: byId?.sha },
  );

  // ---- 2. no churn: a fetch with nothing new makes nothing
  const tip1 = await head(c1);
  await gitOk(c1, ["pull", "-q"]);
  check("no changes: a pull brings nothing and draws nothing", (await head(c1)) === tip1 && source.renders === 0, { renders: source.renders });

  // ---- 3. opaque-only push: README prose, docs, firmware, an executable script, a symlink, and B3d-2's renders on
  // master (as a repository from before the renders branch has them)
  write(c1, "README.md", `# Fake Board\n\nMy own intro.\n\n${readme1.slice(readme1.indexOf(MARK_START))}\n## Notes\n\nKeep this.\n`);
  write(c1, ".sharedcopper/renders/pcb-front.svg", "<svg>B3d-2</svg>\n");
  write(c1, ".sharedcopper/renders/index.json", "{}\n");
  write(c1, "docs/notes.md", "notes\n");
  write(c1, "firmware/main.c", "int main(void) { return 0; }\n");
  write(c1, "scripts/build.sh", "#!/bin/sh\necho hi\n");
  if (process.platform !== "win32") chmodSync(join(c1, "scripts/build.sh"), 0o755);
  await gitOk(c1, ["add", "-A"]);
  await gitOk(c1, ["update-index", "--chmod=+x", "scripts/build.sh"]);
  await gitOk(c1, ["commit", "-q", "-m", "Docs and firmware"]);
  // a symlink as git stores it (no symlink rights needed on Windows)
  const blob = await new Promise<string>((ok) => {
    const p = spawn("git", ["hash-object", "-w", "--stdin"], { cwd: c1, env: gitEnv });
    let o = "";
    p.stdout.on("data", (d) => (o += d));
    p.on("close", () => ok(o.trim()));
    p.stdin.end("docs/notes.md");
  });
  await gitOk(c1, ["update-index", "--add", "--cacheinfo", `120000,${blob},notes-link`]);
  await gitOk(c1, ["commit", "-q", "-m", "A symlink"]);
  let r = await git(c1, ["push", "-q", "origin", "HEAD:master"]);
  const pushed = await head(c1);
  check("opaque push: taken, nothing imported, the remote's tip is the pushed commit", r.code === 0 && /changes only files outside|nothing to import/.test(r.err) && (await head(c1, "origin/master")) === pushed && source.live().schematic === 0, r.err);
  r = await git(c1, ["pull", "-q"]);
  check("opaque push: a pull after it brings nothing (the README's section is intact)", r.code === 0 && (await head(c1)) === pushed && source.renders === 0, { renders: source.renders });

  // ---- 4. live edits: an overlay commit that keeps everything else
  source.edit("schematic", "Alice");
  source.edit("board", "Bob");
  await gitOk(c1, ["pull", "-q"]);
  const after = (await gitOk(c1, ["ls-tree", "-r", "HEAD"])).trim();
  const readme4 = read(c1, "README.md")!;
  check(
    "live edits: one commit; docs, firmware, the script's x bit and the symlink kept",
    (await subjects(c1))[0].startsWith("Edited") && read(c1, "docs/notes.md") === "notes\n" && read(c1, "firmware/main.c") !== null && /^100755 blob \S+\tscripts\/build\.sh$/m.test(after) && /^120000 blob \S+\tnotes-link$/m.test(after),
    { log: await subjects(c1), after },
  );
  check("live edits: the files are the new versions", read(c1, "fake.kicad_sch")!.includes('(by "Alice")') && read(c1, "fake.kicad_pcb")!.includes('(by "Bob")'));
  check(
    "live edits: nothing drawn; README.md as it was (the section doesn't change with an edit), the user's prose kept",
    source.renders === 0 && readme4.startsWith("# Fake Board\n\nMy own intro.\n\n" + MARK_START) && readme4.endsWith(`${MARK_END}\n\n## Notes\n\nKeep this.\n`),
    { renders: source.renders, readme4 },
  );
  const editCommitFiles = (await gitOk(c1, ["show", "--name-status", "--format=", "HEAD"])).trim().split("\n").sort();
  check(
    "live edits: the commit changes the project and removes B3d-2's renders from master, nothing else",
    editCommitFiles.join() === ["D\t.sharedcopper/renders/index.json", "D\t.sharedcopper/renders/pcb-front.svg", "M\tfake.kicad_pcb", "M\tfake.kicad_sch"].join() && !existsSync(join(c1, ".sharedcopper")),
    editCommitFiles,
  );

  // ---- 5. an opaque-only push while the project is being edited live: a fast-forward
  const before5 = await head(c1);
  source.edit("schematic", "Alice");
  write(c1, "docs/notes.md", "notes, v2\n");
  await gitOk(c1, ["commit", "-q", "-am", "Notes v2"]);
  r = await git(c1, ["push", "-q", "origin", "HEAD:master"]);
  const pushed5 = await head(c1);
  check("opaque push during live edits: taken as a fast-forward (the live edit waits)", r.code === 0 && (await head(c1, "origin/master")) === pushed5 && (await gitOk(c1, ["rev-parse", `${pushed5}^`])).trim() === before5, r.err);
  // (The push's own answer comes a moment before the record)
  for (let i = 0; i < 50 && commits.last()!.sha !== pushed5; i++) await new Promise((r) => setTimeout(r, 100));
  check("opaque push during live edits: recorded with the state it builds on", JSON.stringify(commits.last()!.state) === JSON.stringify({ schematic: 1, board: 1, imports: 0 }) && commits.last()!.kind === "push", commits.last());
  await gitOk(c1, ["pull", "-q"]);
  check("then a pull: the live edit on top of the push, the notes kept", (await gitOk(c1, ["rev-parse", "HEAD^"])).trim() === pushed5 && read(c1, "docs/notes.md") === "notes, v2\n" && read(c1, "fake.kicad_sch")!.includes("(version 2)"));

  // ---- 6. a project push while the same file changed here: pull first
  source.edit("board", "Bob");
  write(c1, "fake.kicad_pcb", "(kicad_pcb (version 99))\n");
  await gitOk(c1, ["commit", "-q", "-am", "PCB from git"]);
  r = await git(c1, ["push", "-q", "origin", "HEAD:master"]);
  check("project push while the same changed here: refused, pull first", r.code !== 0 && /SharedCopper has newer changes to the same items/.test(r.err), r.err);
  await gitOk(c1, ["reset", "-q", "--hard", "HEAD^"]);
  await gitOk(c1, ["pull", "-q"]);

  // ---- 6b. a project push while something else changed here: merged, a fast-forward for the pusher
  const board6 = source.edit("board", "Bob");
  const base6 = await head(c1);
  write(c1, "fake.kicad_sch", '(kicad_sch (version 49) (by "Carol"))\n');
  write(c1, "firmware/main.c", "int main() { return 6; }\n");
  await gitOk(c1, ["commit", "-q", "-am", "Sheet and firmware from git"]);
  const pushed6 = await head(c1);
  r = await git(c1, ["push", "-q", "origin", "HEAD:master"]);
  await gitOk(c1, ["pull", "-q", "--ff-only"]);
  const last6 = commits.last()!;
  const listed6 = commits.list().slice(-2);
  const parents6 = (await gitOk(c1, ["log", "-1", "--format=%P"])).trim().split(" ");
  check(
    "project push while something else changed here: a merge commit of both",
    r.code === 0 && (await head(c1)) === last6.sha && last6.kind === "merge" && sameState(last6.state, source.live()) && parents6.join() === [listed6[0].sha, pushed6].join() && (await head(c1, `${parents6[0]}^`)) === base6,
    { r, listed6, parents6, pushed6, base6 },
  );
  check(
    "with the files of both",
    read(c1, "fake.kicad_pcb")!.includes(`(version ${board6})`) && read(c1, "fake.kicad_sch")!.includes("(version 49)") && read(c1, "firmware/main.c") === "int main() { return 6; }\n" && read(c1, "README.md") !== null,
    await gitOk(c1, ["log", "-3", "--stat"]),
  );
  check("its message says whose", (await subjects(c1, "-1"))[0] === `Merge git push ${pushed6.slice(0, 12)} by Carol`, await subjects(c1, "-3"));

  // ---- 6c. the server stops after git took such a push, before its merge commit: made at the next fetch
  const repo6 = join(out, "p1/git/repo.git");
  const last6c = commits.last()!;
  source.edit("board", "Bob");
  write(c1, "fake.kicad_sch", '(kicad_sch (version 51) (by "Carol"))\n');
  await gitOk(c1, ["commit", "-q", "-am", "Sheet before a crash"]);
  const pushed6c = await head(c1);
  const paths6c = ["fake.kicad_pro", "fake.kicad_sch", "fake.kicad_pcb"];
  const crash = await source.importPush("p1", {
    base: last6c.state, sha: pushed6c, author: "Carol", via: "git push", removed: [], opaque: [], oldPaths: paths6c, paths: paths6c,
    changed: new Map([["fake.kicad_sch", readFileSync(join(c1, "fake.kicad_sch"))]]),
  });
  await gitOk(repo6, ["fetch", "-q", c1, "HEAD"]);
  await gitOk(repo6, ["update-ref", "refs/heads/master", pushed6c]);
  commits.setPending("p1", { sha: pushed6c, state: (crash as { state: GitState }).state, kind: "push", at: Date.now() });
  await gitOk(c1, ["pull", "-q", "--ff-only"]);
  check(
    "a crash before the merge commit: made at the next fetch",
    crash.ok && !commits.pending() && commits.last()!.kind === "merge" && (await head(c1)) === commits.last()!.sha && (await gitOk(c1, ["log", "-1", "--format=%P"])).trim().endsWith(` ${pushed6c}`) && sameState(commits.last()!.state, source.live()),
    { crash, last: commits.list().slice(-3), log: await subjects(c1, "-4") },
  );

  // ---- 7. a mixed push: the sheet imported, the docs kept
  write(c1, "fake.kicad_sch", '(kicad_sch (version 50) (by "Carol"))\n');
  write(c1, "docs/more.md", "more\n");
  await gitOk(c1, ["add", "-A"]);
  await gitOk(c1, ["commit", "-q", "-m", "Sheet and docs"]);
  r = await git(c1, ["push", "-q", "origin", "HEAD:master"]);
  const pushed7 = await head(c1);
  check("mixed push: taken; the sheet imported, the docs kept", r.code === 0 && /imported/.test(r.err) && /kept as they are: docs\/more\.md/.test(r.err) && source.sch.get(source.live().schematic)!.includes("Carol"), r.err);
  await gitOk(c1, ["pull", "-q"]);
  check("mixed push: a pull after it brings nothing (the pusher can push again at once)", (await head(c1)) === pushed7, await subjects(c1, "-2"));
  source.edit("board", "Bob");
  await gitOk(c1, ["pull", "-q"]);
  check("mixed push: SharedCopper's next commit on top of it", (await gitOk(c1, ["rev-parse", "HEAD^"])).trim() === pushed7, (await subjects(c1)).slice(0, 3));

  // ---- 7b. the Project Files page: files outside the project listed, added, replaced, and deleted as commits
  const listed = await bridge.otherFiles("p1");
  check(
    "other files: listed with their sizes, without the project's; a link said to be one",
    listed.filter((f) => !f.special).map((f) => f.path).join() === ["README.md", "docs/more.md", "docs/notes.md", "firmware/main.c", "scripts/build.sh"].join() &&
      listed.find((f) => f.path === "docs/more.md")?.bytes === 5 &&
      // (Windows without the right to make links: the commit in step 5 dropped it)
      listed.filter((f) => f.special).map((f) => `${f.path} ${f.special}`).join() === (/^120000/m.test(await gitOk(c1, ["ls-tree", "-r", "HEAD"])) ? "notes-link link" : ""),
    listed,
  );
  const text7 = (t: string) => new TextEncoder().encode(t);
  source.edit("schematic", "Alice");
  await bridge.changeOtherFiles("p1", { write: new Map([["docs/a b.txt", text7("spaces\n")], ["scripts/build.sh", text7("#!/bin/sh\necho bye\n")]]), remove: ["docs/more.md"] }, "Dave");
  const log7 = (await gitOk(c1, ["fetch", "-q"]), (await gitOk(c1, ["log", "-2", "--format=%an|%s", "origin/master"])).trim().split("\n"));
  await gitOk(c1, ["pull", "-q"]);
  check(
    "other files: one commit by who changed them, under the live edit that waited",
    log7[0].startsWith("Alice|") && log7[1] === "Dave|Changed 3 files" && read(c1, "docs/a b.txt") === "spaces\n" && read(c1, "docs/more.md") === null && read(c1, "docs/notes.md") === "notes, v2\n",
    log7,
  );
  check("other files: a replaced script stays executable", /^100755 blob \S+\tscripts\/build\.sh$/m.test(await gitOk(c1, ["ls-tree", "-r", "HEAD"])));
  const refused7 = async (write: [string, string][], remove: string[] = []) => bridge.changeOtherFiles("p1", { write: new Map(write.map(([p, t]) => [p, text7(t)])), remove }, "Dave").then(() => "", (e) => String(e.message));
  const why7 = [
    await refused7([["fake.kicad_sch", "x"]]),
    await refused7([["docs", "x"]]),
    await refused7([["docs/notes.md/x", "x"]]),
    await refused7([["a/.git/config", "x"]]),
    await refused7([[".sharedcopper/x", "x"]]),
    await refused7([], ["nope.txt"]),
    await refused7([], ["fake.kicad_pcb"]),
  ];
  check("other files: refused with a reason: the project's own, a file where a folder is (and the reverse), git's, one that isn't there", why7.every(Boolean) && /folder has that name/.test(why7[1]) && /is a file, not a folder/.test(why7[2]), why7);
  check("other files: a refusal changes nothing", (await bridge.otherFiles("p1")).length === listed.length && (await gitOk(c1, ["fetch", "-q"]), await head(c1, "origin/master")) === (await head(c1)));
  await bridge.changeOtherFiles("p1", { write: new Map(), remove: ["docs/a b.txt"] }, null);
  await gitOk(c1, ["pull", "-q"]);
  check("other files: deleting one is named after it", (await subjects(c1))[0] === "Deleted docs/a b.txt" && read(c1, "docs/a b.txt") === null, (await subjects(c1)).slice(0, 2));
  const tip7 = await head(c1);
  await gitOk(c1, ["pull", "-q"]);
  check("and then nothing: no churn", (await head(c1)) === tip7 && source.renders === 0);

  // Make a Copy: another project's repository gets them, in one commit after its first
  await bridge.copyOtherFiles("p1", "p2", "Erin", "Add the copied project's other files");
  const c2p = join(out, "c2p");
  await gitOk(out, ["clone", "-q", url.replace("p1.git", "p2.git"), c2p]);
  const stage = async (cwd: string) => (await gitOk(cwd, ["ls-tree", "-r", "HEAD"])).split("\n").filter((l) => l && !/\t(fake\.kicad_\w+|README\.md)$/.test(l)).join("\n");
  const readmes = [read(c1, "README.md")!, read(c2p, "README.md")!];
  check(
    "a copy: the other files, each as it was (links and scripts too), in one commit by who made it",
    (await stage(c2p)) === (await stage(c1)) && (await gitOk(c2p, ["log", "--format=%an|%s"])).trim().split("\n")[0] === "Erin|Add the copied project's other files" && (await subjects(c2p)).filter((l) => /other files/.test(l)).length === 1,
    { log: await subjects(c2p), was: await stage(c1), is: await stage(c2p) },
  );
  check("a copy: README.md keeps its text, and its section is the copy's", readmes[1].includes("https://sc.example/alice/p2") && !readmes[1].includes("alice/p1") && readmes[1].replaceAll("alice/p2", "alice/p1") === readmes[0], readmes);
  await gitOk(join(out, "p2/git/repo.git"), ["fsck", "--strict", "--no-dangling"]);

  // ---- 7a. a 3D model: a file like any other when only the repository has it, the project's when the project does
  write(c1, "lib/3d/J9.step", "J9 v1\n");
  await gitOk(c1, ["add", "-A"]);
  await gitOk(c1, ["commit", "-q", "-m", "A model"]);
  r = await git(c1, ["push", "-q", "origin", "HEAD:master"]);
  check("a model only the repository has: kept as it is, not imported", r.code === 0 && /nothing to import/.test(r.err) && /kept as they are: lib\/3d\/J9\.step/.test(r.err), r.err);
  source.owned.add("lib/3d/J9.step");
  write(c1, "lib/3d/J9.step", "J9 v2\n");
  await gitOk(c1, ["commit", "-q", "-am", "The project's model"]);
  r = await git(c1, ["push", "-q", "origin", "HEAD:master"]);
  check("a model the project has: the push imports it (which the fake refuses)", r.code !== 0 && /lib\/3d\/J9\.step: the fake keeps only/.test(r.err), r.err);
  source.owned.clear();
  await gitOk(c1, ["reset", "-q", "--hard", "HEAD^"]);

  // ---- 7b. the pusher's access gone while the push uploaded: refused at the import, master unchanged
  write(c1, "docs/late.md", "late\n");
  await gitOk(c1, ["add", "-A"]);
  await gitOk(c1, ["commit", "-q", "-m", "Too late"]);
  const before7b = commits.last()!.sha;
  refusePush = "You can no longer push to this repo: your access changed while the push uploaded.";
  r = await git(c1, ["push", "-q", "origin", "HEAD:master"]);
  refusePush = null;
  check("a push whose pusher lost access meanwhile: refused with the reason, master unchanged", r.code !== 0 && /can no longer push to this repo/.test(r.err) && commits.last()!.sha === before7b, r.err);
  await gitOk(c1, ["reset", "-q", "--hard", "HEAD^"]);

  // ---- 8. the section edited by hand: put back, the prose kept
  const readme8 = read(c1, "README.md")!;
  write(c1, "README.md", readme8.replace("[View STL]", "[SEE STL]").replace("Keep this.", "Keep this, too."));
  await gitOk(c1, ["commit", "-q", "-am", "Hand edits"]);
  r = await git(c1, ["push", "-q", "origin", "HEAD:master"]);
  source.edit("schematic", "Alice");
  await gitOk(c1, ["pull", "-q"]);
  const readme8b = read(c1, "README.md")!;
  check(
    "hand edits: the section put back by SharedCopper's next commit, the prose edit kept",
    r.code === 0 && readme8b.includes("[View STL]") && !readme8b.includes("SEE") && readme8b.includes("Keep this, too."),
    { err: r.err, readme8b },
  );

  // ---- 9. a README without the markers is the user's: never touched again
  write(c1, "README.md", "# Mine\n\nNo section here.\n");
  await gitOk(c1, ["commit", "-q", "-am", "My README"]);
  await gitOk(c1, ["push", "-q", "origin", "HEAD:master"]);
  source.edit("board", "Bob");
  await gitOk(c1, ["pull", "-q"]);
  const changed9 = (await gitOk(c1, ["show", "--name-only", "--format=", "HEAD"])).trim().split("\n");
  check("no markers: the README is left alone", read(c1, "README.md") === "# Mine\n\nNo section here.\n" && changed9.join() === "fake.kicad_pcb", changed9);
  // back to a section (an empty pair of markers is enough)
  write(c1, "README.md", `# Mine\n\n${MARK_START}${MARK_END}\n\nAfter.\n`);
  await gitOk(c1, ["commit", "-q", "-am", "Section back"]);
  await gitOk(c1, ["push", "-q", "origin", "HEAD:master"]);
  source.edit("schematic", "Alice");
  await gitOk(c1, ["pull", "-q"]);
  const readme9 = read(c1, "README.md")!;
  check("an empty pair of markers: the section filled in between (SharedCopper's next commit)", readme9.startsWith(`# Mine\n\n${MARK_START}\n`) && readme9.endsWith(`${MARK_END}\n\nAfter.\n`) && readme9.includes("pcb-front.svg"), readme9);

  // ---- 10. the mirror's first sync: master, then the renders branch in a second push (an empty repository's host
  // makes the first branch pushed its default); the renders drawn once
  const repoDir = join(out, "p1/git/repo.git");
  const receivePacks = () => readFileSync(join(out, "host.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { rest?: string; method?: string }).filter((e) => e.rest === "git-receive-pack" && e.method === "POST").length;
  const ours = async () => (await git(repoDir, ["rev-parse", "--verify", "--quiet", RENDERS_REF])).out.trim() || null;
  const theirs = async () => /^([0-9a-f]{40})\trefs\/heads\/sharedcopper\/renders$/m.exec(await gitOk(out, [...adminArgs, "ls-remote", mirrorUrl]))?.[1] ?? null;
  const show = async (rev: string, path: string) => (await git(repoDir, ["show", `${rev}:${path}`])).out;
  const branchFiles = async (rev: string) => (await gitOk(repoDir, ["ls-tree", "--name-only", rev])).trim().split("\n");
  const parentsOf = async (rev: string) => (await gitOk(repoDir, ["log", "-1", "--format=%P", rev])).trim();
  const pushes10 = receivePacks();
  let st = await bridge.syncMirror("p1", remote);
  const m1 = join(out, "m1");
  await gitOk(out, [...adminArgs, "clone", "-q", mirrorUrl, m1]);
  check("mirror: pushed master, README and docs included", st.result === "pushed" && (await head(m1)) === (await head(c1, "origin/master")) && read(m1, "docs/notes.md") === "notes, v2\n" && read(m1, "README.md")!.includes(MARK_START), st);
  const r10 = await ours();
  check(
    "renders: drawn once, at the mirror sync; on the mirror after master, in a second push",
    !!r10 && source.renders === 1 && (await theirs()) === r10 && receivePacks() - pushes10 === 2 && st.retry === false,
    { r10, renders: source.renders, pushes: receivePacks() - pushes10, st },
  );
  const live10 = source.live();
  const index10 = JSON.parse(await show(r10!, "index.json"));
  check(
    "renders: one commit with no parent of the renders, the 3D model, index.json and README.md, for the tip's state",
    (await branchFiles(r10!)).join() === ["README.md", "index.json", "pcb-back.svg", "pcb-front.svg", "pcb-iso-back.png", "pcb-iso-front.png", "pcb.step", "pcb.stl", "schematic.svg"].join() &&
      (await parentsOf(r10!)) === "" &&
      index10.schematic === live10.schematic &&
      index10.board === live10.board &&
      index10.files["pcb.stl"] === `STL board ${live10.board}\n`.length,
    { files: await branchFiles(r10!), index10 },
  );
  const message10 = await gitOk(repoDir, ["log", "-1", "--format=%s%n%b", r10!]);
  check("renders: its commit says what it shows and skips CI", message10.startsWith(`Renders of schematic version ${live10.schematic} and PCB version ${live10.board}\n`) && message10.includes("[skip ci]"), message10);
  const details10 = await show(r10!, "README.md");
  check(
    "renders: its README.md has the board's facts, the files and their sizes, and the missing model",
    details10.startsWith("# Fake Board: renders\n") &&
      details10.includes(`2 copper layers · 50 × 30.5 mm · 1.6 mm thick · ${live10.board! + 1} footprints (${live10.board} front, 1 back)`) &&
      details10.includes(`- [pcb.step](pcb.step): STEP 3D model of the board and parts, for mechanical CAD (${`STEP board ${live10.board}\n`.length} bytes)`) &&
      details10.includes("[Open in SharedCopper](https://sc.example/alice/p1)") &&
      details10.includes(
        "2 of 3 3D models are missing from the 3D views and the STEP and STL files:\n\n- J1: `${KIPRJMOD}/../lib/3d/J1.step` (not in the repository)\n- U1: `${KIPRJMOD}/lib/3d/U1.step` (not in the repository)\n",
      ) &&
      index10.otherFiles?.[U1_MODEL] === null &&
      !details10.includes("## Errors"),
    details10,
  );
  check("renders: hidden on SharedCopper (not advertised), no reflog", !(await gitOk(c1, ["ls-remote", url])).includes("renders") && !existsSync(join(repoDir, "logs/refs/heads/sharedcopper/renders")));
  const r10p = await git(c1, ["push", "origin", "HEAD:refs/heads/sharedcopper/renders"]);
  check("renders: a push to the branch on SharedCopper is refused", r10p.code !== 0 && /only accepts pushes to master|hidden ref/.test(r10p.err) && (await ours()) === r10, r10p.err);

  // ---- 10b. nothing new: nothing drawn, the branch kept
  st = await bridge.syncMirror("p1", remote);
  check("renders: a sync with nothing new is up to date, draws nothing, keeps the branch", st.result === "up-to-date" && source.renders === 1 && (await ours()) === r10 && (await theirs()) === r10, st);

  // ---- 10c. a schematic-only change keeps the 3D views and model (seconds each to make); a new commit replaces the
  // branch, forced on the mirror, and the replaced one is pruned
  const drawn10 = source.isoDrawn;
  const made10 = source.modelsMade;
  source.edit("schematic", "Alice");
  st = await bridge.syncMirror("p1", remote);
  const r10c = (await ours())!;
  check(
    "schematic only: a new commit with no parent replaces the branch; the 3D views and model kept, the schematic new",
    r10c !== r10 && (await parentsOf(r10c)) === "" && source.isoDrawn === drawn10 && source.modelsMade === made10 && (await show(r10c, "pcb.stl")) === `STL board ${live10.board}\n` && (await show(r10c, "schematic.svg")) === `<svg>schematic ${source.live().schematic}</svg>\n`,
    { isoDrawn: source.isoDrawn, made: source.modelsMade },
  );
  check("schematic only: the mirror's branch forced to it; the replaced commit pruned on SharedCopper", (await theirs()) === r10c && (await git(repoDir, ["cat-file", "-e", r10!])).code !== 0 && serverLog.some((l) => l.includes("gc --prune=now")), { theirs: await theirs(), r10c });

  // ---- 10d. a PCB edit: the 3D views and model made again
  source.edit("board", "Bob");
  st = await bridge.syncMirror("p1", remote);
  const r10d = (await ours())!;
  check(
    "a PCB edit: the 3D views and model made again, the branch replaced on both sides",
    source.isoDrawn === drawn10 + 1 && source.modelsMade === made10 + 1 && r10d !== r10c && (await theirs()) === r10d && (await show(r10d, "pcb.stl")) === `STL board ${source.live().board}\n`,
    { isoDrawn: source.isoDrawn, made: source.modelsMade },
  );

  // ---- 10e. a render and an export that fail: left out, the branch's README.md says why
  source.renderError = "the PCB's front: no outline";
  source.edit("board", "Bob");
  await bridge.syncMirror("p1", remote);
  const r10e = (await ours())!;
  const details10e = await show(r10e, "README.md");
  check(
    "a failed render and model export: left out, the branch's README.md says why",
    !(await branchFiles(r10e)).includes("pcb-front.svg") && !(await branchFiles(r10e)).includes("pcb.step") && details10e.includes("## Errors\n\n- Couldn't render the PCB's front: no outline\n- Couldn't export the STEP file: no board outline\n"),
    details10e,
  );
  source.renderError = null;
  source.edit("board", "Bob");
  await bridge.syncMirror("p1", remote);

  // ---- 10f. the 3D views' library out of reach: none, and drawn again on the next sync though nothing changed
  source.renderRetry = true;
  source.edit("board", "Bob");
  st = await bridge.syncMirror("p1", remote);
  const r10f = (await ours())!;
  const index10f = JSON.parse(await show(r10f, "index.json"));
  check(
    "library out of reach: no 3D views or model, the branch's README.md says why, the sync asks for a retry",
    st.retry === true &&
      index10f.retry === true &&
      !(await branchFiles(r10f)).some((f) => f.startsWith("pcb-iso") || f.startsWith("pcb.st")) &&
      (await show(r10f, "README.md")).includes("- Couldn't render the PCB's 3D views: kicad-packages3D 10.0.8 was unreachable; will retry on the next sync"),
    { st, index10f },
  );
  source.renderRetry = false;
  const renders10 = source.renders;
  st = await bridge.syncMirror("p1", remote);
  check(
    "library back: the next sync draws them, no state change needed",
    st.retry === false && source.renders === renders10 + 1 && (await branchFiles((await ours())!)).includes("pcb-iso-front.png") && (await theirs()) === (await ours()),
    { st, renders: source.renders },
  );
  st = await bridge.syncMirror("p1", remote);
  check("and then nothing: no churn", st.result === "up-to-date" && source.renders === renders10 + 1, { st, renders: source.renders });

  // ---- 10g. a 3D model over the file limit: in SharedCopper's store, linked from the branch's README.md
  source.bigStl = true;
  source.edit("board", "Bob");
  st = await bridge.syncMirror("p1", remote);
  const r10g = (await ours())!;
  const index10g = JSON.parse(await show(r10g, "index.json"));
  const details10g = await show(r10g, "README.md");
  const stored = async () => (await blobs.list("projects/p1/renders/")).length;
  check(
    "a 3D model over the limit: not on the branch but in the store, listed, linked, and served",
    (await theirs()) === r10g &&
      !(await branchFiles(r10g)).includes("pcb.stl") &&
      index10g.large?.["pcb.stl"]?.size === BIG &&
      (await stored()) === 1 &&
      (await bridge.renderFile("p1", null, "pcb.stl"))?.length === BIG &&
      details10g.includes(`- [pcb.stl](https://sc.example/api/projects/p1/renders/pcb.stl): STL 3D mesh of the board and parts, with the copper, silkscreen, and solder mask (5 KB), too large for git, on SharedCopper`),
    { index10g, details10g },
  );
  const made10g = source.modelsMade;
  source.edit("schematic", "Alice");
  await bridge.syncMirror("p1", remote);
  const index10g2 = JSON.parse(await show((await ours())!, "index.json"));
  check(
    "a schematic edit keeps it (read back from the store)",
    source.modelsMade === made10g && index10g2.large?.["pcb.stl"]?.sha256 === index10g.large["pcb.stl"].sha256 && (await stored()) === 1,
    { made: source.modelsMade, index10g2 },
  );
  source.bigStl = false;
  source.edit("board", "Bob");
  await bridge.syncMirror("p1", remote);
  check(
    "back under the limit: on the branch again, the store's copy dropped",
    (await branchFiles((await ours())!)).includes("pcb.stl") && (await stored()) === 0 && serverLog.some((l) => l.includes("1 large file(s) dropped")),
    { stored: await stored() },
  );

  // ---- 10g2. a viewing STL made coarser to fit the limit: recorded, said on the branch's README.md, kept with it
  source.coarseStl = { limitBytes: LIMIT, deflectionMm: 2, angleDeg: 90, detail: false };
  source.edit("board", "Bob");
  await bridge.syncMirror("p1", remote);
  const coarse = async () => {
    const r = (await ours())!;
    return { index: JSON.parse(await show(r, "index.json")), details: await show(r, "README.md") };
  };
  const c10g = await coarse();
  check(
    "a coarser STL: render() gets the limit; the index records how, the README says so",
    source.maxFileBytes === LIMIT &&
      c10g.index.coarser?.["pcb.stl"]?.detail === false &&
      /- \[pcb\.stl\]\(pcb\.stl\): Coarser STL 3D mesh of the board and parts, without the copper, silkscreen, or solder mask \([^,)]+, reduced to fit the 0\.004096 MB file limit\)\n/.test(c10g.details),
    c10g,
  );
  source.edit("schematic", "Alice");
  await bridge.syncMirror("p1", remote);
  check("a schematic edit keeps it, still said", (await coarse()).index.coarser?.["pcb.stl"]?.deflectionMm === 2);
  source.coarseStl = null;
  source.edit("board", "Bob");
  await bridge.syncMirror("p1", remote);
  const c10g3 = await coarse();
  check("made at full detail again: nothing said", c10g3.index.coarser === undefined && !/coarser|reduced/i.test(c10g3.details), c10g3);

  // ---- 10h. releases: each tag's renders kept on SharedCopper (never pushed), listed on the branch, served
  const rev = source.live();
  source.named.push({ doc: "board", seq: rev.board!, name: "Rev A", by: "Bob", at: T0 + 3600_000 });
  source.named.push({ doc: "board", seq: 1, name: "Proto", by: "Bob", at: T0 + 3600_000 });
  const renders10h = source.renders;
  st = await bridge.syncMirror("p1", remote);
  const r10h = (await ours())!;
  const details10h = await show(r10h, "README.md");
  const index10h = JSON.parse(await show(r10h, "index.json"));
  const step = async (tag: string) => Buffer.from((await bridge.renderFile("p1", tag, "pcb.step")) ?? []).toString();
  const hostRefs = await gitOk(out, [...adminArgs, "ls-remote", mirrorUrl]);
  const protoBoard = /version (\d+)/.exec(await show("refs/tags/Proto^{commit}", "fake.kicad_pcb"))?.[1];
  check(
    "releases: kept for each tag (the current renders for Rev-A, drawn for Proto's older PCB), listed and served",
    (await theirs()) === r10h &&
      source.renders === renders10h + 1 &&
      (await step("Rev-A")) === `STEP board ${rev.board}\n` &&
      (await step("Proto")) === `STEP board ${protoBoard}\n` &&
      Object.keys(index10h.releases ?? {}).join() === "Proto,Rev-A" &&
      details10h.includes("## Releases\n\nSharedCopper keeps each release's renders and 3D model:\n\n- Proto: [pcb-back.svg](https://sc.example/api/projects/p1/releases/Proto/pcb-back.svg) · ") &&
      details10h.includes("[pcb.step](https://sc.example/api/projects/p1/releases/Rev-A/pcb.step)") &&
      !hostRefs.includes("releases"),
    { renders: source.renders - renders10h, index10h, details10h, hostRefs },
  );
  source.edit("board", "Bob");
  st = await bridge.syncMirror("p1", remote);
  check(
    "a later PCB edit: the releases keep theirs, the branch shows the new one",
    (await step("Rev-A")) === `STEP board ${rev.board}\n` && Buffer.from((await bridge.renderFile("p1", null, "pcb.step")) ?? []).toString() === `STEP board ${source.live().board}\n` && (await bridge.renderFile("p1", "Rev-B", "pcb.step")) === null,
    st,
  );
  st = await bridge.syncMirror("p1", remote);
  check("and then nothing: no churn", st.result === "up-to-date", st);

  // ---- 10i. the board's own 3D model beside the project (lib/3d/, outside the KiCad files, so only in git): render()
  // reads it from the commit drawn, and a push that adds or changes only it draws the renders again, though the
  // project's state is the same; a change to a file they don't read draws nothing
  const pushModel = async (text: string) => {
    await gitOk(c1, ["pull", "-q"]);
    write(c1, U1_MODEL, text);
    await gitOk(c1, ["add", U1_MODEL]);
    await gitOk(c1, ["commit", "-q", "-m", "U1's 3D model"]);
    const p = await git(c1, ["push", "-q", "origin", "HEAD:master"]);
    if (p.code) throw new Error(`push: ${p.err}`);
    return (await gitOk(c1, ["rev-parse", `HEAD:${U1_MODEL}`])).trim();
  };
  const renders10i = source.renders;
  const drawn10i = source.isoDrawn;
  const made10i = source.modelsMade;
  const state10i = JSON.stringify(source.live());
  const u1v1 = await pushModel("ISO-10303-21; U1 v1\n");
  st = await bridge.syncMirror("p1", remote);
  const r10i = (await ours())!;
  const index10i = JSON.parse(await show(r10i, "index.json"));
  const details10i = await show(r10i, "README.md");
  check(
    "own 3D model pushed alone: render() reads it from the commit (and no project file through it); the 3D views and model made again; no longer missing",
    JSON.stringify(source.live()) === state10i &&
      source.renders === renders10i + 1 &&
      source.isoDrawn === drawn10i + 1 &&
      source.modelsMade === made10i + 1 &&
      source.u1.at(-1) === "ISO-10303-21; U1 v1\n" &&
      source.projectFileAsOther === null &&
      index10i.otherFiles?.[U1_MODEL] === u1v1 &&
      details10i.includes("1 of 3 3D models is missing") &&
      !details10i.includes("- U1:") &&
      (await theirs()) === r10i,
    { renders: source.renders - renders10i, u1: source.u1.at(-1), index10i, details10i },
  );
  st = await bridge.syncMirror("p1", remote);
  check("and then nothing: no churn", st.result === "up-to-date" && source.renders === renders10i + 1, { st, renders: source.renders });
  const u1v2 = await pushModel("ISO-10303-21; U1 v2\n");
  st = await bridge.syncMirror("p1", remote);
  check(
    "own 3D model changed alone: drawn again with the new file",
    source.renders === renders10i + 2 && source.u1.at(-1) === "ISO-10303-21; U1 v2\n" && JSON.parse(await show((await ours())!, "index.json")).otherFiles?.[U1_MODEL] === u1v2 && (await theirs()) === (await ours()),
    { renders: source.renders - renders10i, u1: source.u1.at(-1) },
  );
  // The project's own chip modules: a folder that the renders list, so a file added to it, changed, or removed redraws
  await gitOk(c1, ["pull", "-q"]);
  const chipsNow = async () => JSON.parse(await show((await ours())!, "index.json")).otherFiles?.["chips/"];
  const chips10i: unknown[] = [source.chips.at(-1), await chipsNow()];
  for (const text of ["{}", "{ }", null]) {
    if (text === null) await gitOk(c1, ["rm", "-q", "chips/x.json"]);
    else {
      write(c1, "chips/x.json", text);
      await gitOk(c1, ["add", "chips/x.json"]);
    }
    await gitOk(c1, ["commit", "-q", "-m", "A chip module"]);
    await gitOk(c1, ["push", "-q", "origin", "HEAD:master"]);
    const tree = text === null ? null : (await gitOk(c1, ["rev-parse", "HEAD:chips"])).trim();
    const n = source.renders;
    await bridge.syncMirror("p1", remote);
    chips10i.push([source.renders - n, source.chips.at(-1), (await chipsNow()) === tree]);
  }
  check("chip modules added, changed, and removed alone: drawn again each time", JSON.stringify(chips10i) === JSON.stringify([[], null, [1, ["chips/x.json"], true], [1, ["chips/x.json"], true], [1, [], true]]), chips10i);
  const renders10j = source.renders;
  await gitOk(c1, ["pull", "-q"]);
  write(c1, "docs/assembly.md", "Solder U1 first.\n");
  await gitOk(c1, ["add", "docs/assembly.md"]);
  await gitOk(c1, ["commit", "-q", "-m", "Assembly notes"]);
  await gitOk(c1, ["push", "-q", "origin", "HEAD:master"]);
  st = await bridge.syncMirror("p1", remote);
  check("a file the renders don't read, changed alone: pushed, nothing drawn", st.result === "pushed" && source.renders === renders10j, { st, renders: source.renders - renders10j });

  // ---- 12. a README edit on the mirror while SharedCopper has live edits: a fast-forward, then ours on top
  await gitOk(m1, [...adminArgs, "pull", "-q"]);
  write(m1, "README.md", read(m1, "README.md")!.replace("After.", "After, edited on GitHub."));
  await gitOk(m1, ["commit", "-q", "-am", "README on GitHub"], "Erin");
  await gitOk(m1, [...adminArgs, "push", "-q", "origin", "master"], "Erin");
  const erin1 = await head(m1);
  source.edit("schematic", "Alice");
  st = await bridge.syncMirror("p1", remote);
  await gitOk(m1, [...adminArgs, "pull", "-q"]);
  check(
    "mirror ahead with a README edit, live edits pending: imported, then SharedCopper's commit on top, pushed",
    st.result === "imported" && st.theirs === erin1 && (await gitOk(m1, ["rev-parse", "HEAD^"])).trim() === erin1 && read(m1, "README.md")!.includes("After, edited on GitHub.") && read(m1, "fake.kicad_sch")!.includes(`(version ${source.live().schematic})`),
    { st, log: await subjects(m1, "-3") },
  );

  // ---- 13. diverged, the mirror's side only docs: merged
  await gitOk(c1, ["pull", "-q"]);
  write(m1, "docs/from-github.md", "hello\n");
  await gitOk(m1, ["add", "-A"]);
  await gitOk(m1, ["commit", "-q", "-m", "Docs on GitHub"], "Erin");
  await gitOk(m1, [...adminArgs, "push", "-q", "origin", "master"], "Erin");
  const erin2 = await head(m1);
  source.edit("board", "Bob");
  await gitOk(c1, ["pull", "-q"]); // SharedCopper commits the edit first: the two sides diverge
  const ours13 = await head(c1);
  st = await bridge.syncMirror("p1", remote);
  await gitOk(m1, [...adminArgs, "pull", "-q"]);
  const parents = (await gitOk(m1, ["log", "-1", "--format=%P", st.ours])).trim().split(" ");
  const mergeSha = commits.list().findLast((c) => c.kind === "merge")?.sha;
  const mergeParents = mergeSha ? (await gitOk(m1, ["log", "-1", "--format=%P", mergeSha])).trim().split(" ") : [];
  check(
    "diverged with docs only on the mirror: merged, never forced; the mirror's master is the merge",
    st.result === "merged" && (await head(m1)) === st.ours && mergeParents.join() === [ours13, erin2].join() && read(m1, "docs/from-github.md") === "hello\n" && read(m1, "fake.kicad_pcb")!.includes(`(version ${source.live().board})`),
    { st, parents, mergeParents, ours13, erin2 },
  );
  check("merged: the renders branch drawn for the merge's state and pushed", JSON.parse(await show((await ours())!, "index.json")).board === source.live().board && (await theirs()) === (await ours()));

  // ---- 14a. a sheet changed on the mirror: imported, no commit on top (README.md's section is as it was), the
  // renders branch drawn for it
  await gitOk(c1, ["pull", "-q"]);
  write(m1, "fake.kicad_sch", '(kicad_sch (version 60) (by "Erin"))\n');
  await gitOk(m1, ["commit", "-q", "-am", "Sheet on GitHub"], "Erin");
  await gitOk(m1, [...adminArgs, "push", "-q", "origin", "master"], "Erin");
  const erinSheet = await head(m1);
  st = await bridge.syncMirror("p1", remote);
  await gitOk(m1, [...adminArgs, "pull", "-q"]);
  check(
    "a sheet on the mirror: imported, nothing on top; the renders branch shows it",
    st.result === "imported" && (await head(m1)) === erinSheet && (await show((await ours())!, "schematic.svg")) === `<svg>schematic ${source.live().schematic}</svg>\n` && (await theirs()) === (await ours()),
    { st, log: (await subjects(m1)).slice(0, 3) },
  );
  st = await bridge.syncMirror("p1", remote);
  check("and the next mirror sync: up to date", st.result === "up-to-date", st);

  // ---- 14b. a push that edits the section: SharedCopper's README commit on top, at the next mirror sync
  write(m1, "README.md", read(m1, "README.md")!.replace("[View STL]", "[SEE STL]"));
  await gitOk(m1, ["commit", "-q", "-am", "Section on GitHub"], "Erin");
  await gitOk(m1, [...adminArgs, "push", "-q", "origin", "master"], "Erin");
  const erinSection = await head(m1);
  st = await bridge.syncMirror("p1", remote);
  await gitOk(m1, [...adminArgs, "pull", "-q"]);
  check(
    "the section edited on the mirror: imported, then SharedCopper's README commit puts it back",
    st.result === "imported" && (await gitOk(m1, ["rev-parse", "HEAD^"])).trim() === erinSection && (await subjects(m1))[0] === "Update README" && commits.last()!.kind === "render" && !read(m1, "README.md")!.includes("SEE"),
    { st, log: (await subjects(m1)).slice(0, 3) },
  );

  // ---- 14c. diverged, both sides changed the README's section (SharedCopper's because its address changed): the
  // conflict settled in SharedCopper's section
  await gitOk(c1, ["pull", "-q"]);
  write(m1, "README.md", read(m1, "README.md")!.replace("[Open in SharedCopper]", "[SEE it in SharedCopper]").replace("After, edited on GitHub.", "After, edited twice."));
  await gitOk(m1, ["commit", "-q", "-am", "README section on GitHub"], "Erin");
  await gitOk(m1, [...adminArgs, "push", "-q", "origin", "master"], "Erin");
  source.edit("board", "Bob");
  await gitOk(c1, ["pull", "-q"]); // SharedCopper commits the edit first: the two sides diverge
  const bridge3 = new FileGitBridge({ source, commits, maxBytes: 50 << 20, projectUrl: async (p) => `https://sc2.example/alice/${p}`, log: (m) => serverLog.push(m) });
  try {
    st = await bridge3.syncMirror("p1", remote);
  } finally {
    await bridge3.close();
  }
  await gitOk(m1, [...adminArgs, "pull", "-q"]);
  const r14 = read(m1, "README.md")!;
  check(
    "README conflict: merged; the section is SharedCopper's again, the mirror's prose kept",
    st.result === "merged" && serverLog.some((l) => l.includes("conflicts settled: README.md")) && (await head(m1)) === st.ours && !r14.includes("SEE") && !r14.includes("<<<<<<<") && r14.includes("After, edited twice.") && r14.includes("https://sc2.example/alice/p1"),
    { st, r14 },
  );

  // ---- 14d. diverged with a project file on the mirror, and something else changed here: merged
  await gitOk(c1, ["pull", "-q"]);
  write(m1, "fake.kicad_sch", '(kicad_sch (version 76) (by "Erin"))\n');
  write(m1, "docs/from-github.md", "hello again\n");
  await gitOk(m1, ["commit", "-q", "-am", "Sheet and docs on GitHub"], "Erin");
  await gitOk(m1, [...adminArgs, "push", "-q", "origin", "master"], "Erin");
  const erin14 = await head(m1);
  const board14 = source.edit("board", "Bob");
  await gitOk(c1, ["pull", "-q"]);
  const ours14 = await head(c1);
  st = await bridge.syncMirror("p1", remote);
  await gitOk(m1, [...adminArgs, "pull", "-q", "--ff-only"]);
  const merge14 = commits.list().findLast((c) => c.kind === "merge")!;
  check(
    "diverged with a project file on the mirror: merged, and pushed as a fast-forward",
    st.result === "merged" && (await head(m1)) === st.ours && (await gitOk(m1, ["log", "-1", "--format=%P", merge14.sha])).trim() === [ours14, erin14].join(" ") && sameState(merge14.state, source.live()),
    { st, merge14, ours14, erin14 },
  );
  check(
    "with the files of both sides",
    read(m1, "fake.kicad_sch")!.includes("(version 76)") && read(m1, "fake.kicad_pcb")!.includes(`(version ${board14})`) && read(m1, "docs/from-github.md") === "hello again\n",
  );
  st = await bridge.syncMirror("p1", remote);
  check("and the next mirror sync: up to date again", st.result === "up-to-date", st);

  // ---- 15. diverged with the same project file changed on both sides: a dated branch, and no renders
  await gitOk(c1, ["pull", "-q"]);
  write(m1, "fake.kicad_sch", '(kicad_sch (version 77) (by "Erin"))\n');
  await gitOk(m1, ["commit", "-q", "-am", "Sheet on GitHub"], "Erin");
  await gitOk(m1, [...adminArgs, "push", "-q", "origin", "master"], "Erin");
  const erin3 = await head(m1);
  const renders15 = source.renders;
  const theirs15 = await theirs();
  source.edit("schematic", "Alice");
  await gitOk(c1, ["pull", "-q"]);
  st = await bridge.syncMirror("p1", remote);
  check(
    "diverged with the same project file changed on both sides: SharedCopper's master on a dated branch, the mirror's left alone, no renders",
    st.result === "diverged" && !!st.branch?.startsWith("sharedcopper/") && (await gitOk(out, [...adminArgs, "ls-remote", mirrorUrl, "refs/heads/master"])).startsWith(erin3) && source.renders === renders15 && (await theirs()) === theirs15,
    st,
  );

  // ---- 15b. a repository from before the renders branch (its transfer.hideRefs hid only refs/sharedcopper): set as
  // REPO_CONFIG says
  await gitOk(repoDir, ["config", "--unset-all", "transfer.hideRefs"]);
  await gitOk(repoDir, ["config", "transfer.hideRefs", "refs/sharedcopper"]);
  const bridge2 = new FileGitBridge({ source, commits, maxBytes: 50 << 20, log: (m) => serverLog.push(m) });
  try {
    await bridge2.syncMirror("p1", remote);
  } finally {
    await bridge2.close();
  }
  const hide = (await gitOk(repoDir, ["config", "--get-all", "transfer.hideRefs"])).trim().split("\n");
  check("an older repository: the renders branch hidden on the next sync", hide.join() === `refs/sharedcopper,${RENDERS_REF}`, hide);

  // ---- 16. the history is linear where SharedCopper made it, and git fsck is happy
  const fsck = await git(repoDir, ["fsck", "--strict", "--no-progress"]);
  check("git fsck --strict on SharedCopper's repository", fsck.code === 0, fsck.err);
} catch (e) {
  failed = true;
  check("the test ran to the end", false, String((e as Error).stack ?? e));
} finally {
  hostProc?.kill();
  await bridge.close();
  server.close();
  writeFileSync(join(out, "git.log"), gitLog.join("\n"));
  writeFileSync(join(out, "server.log"), serverLog.join("\n"));
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2));
}
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} passed`);
process.exit(bad.length || failed ? 1 : 0);
