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
// Covers: a clone's README.md and renders; no churn without changes; live edits as overlay commits
// that keep other files; opaque-only pushes (also while the project is edited live), mixed pushes, the
// README's section kept to SharedCopper while the user's prose stays; a README without markers left
// alone; the renders redrawn only when the PCB or schematic changes (or one is edited by hand), the 3D
// views kept from the base commit when the board hasn't changed; the 3D model on its own ref (advertised, not
// cloned, linked from the README, kept or replaced with the board, refused to pushes, forced to the mirror, un-hidden
// in an older repository); a
// mirror's opaque-only commits imported as a fast-forward and, when both sides moved, merged (a README
// conflict settled in SharedCopper's section); a mirror whose project files diverged still goes to a
// dated branch.

import { spawn, type ChildProcess } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { FileGitBridge, type GitCommitRecord, type GitCommitStore, type GitName, type GitProjectSource, type GitRenders, type MirrorRemote, type PreviousRenders, type PushInput, type PushOutcome } from "../src/git.ts";
import { sameState, timeline, uploadCommit, type GitState, type GitStep, type GitVersion } from "../src/git-plan.ts";
import { MARK_END, MARK_START } from "../src/git-readme.ts";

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

// ---- the fake project: a schematic and a PCB whose files say their version
const T0 = Date.UTC(2026, 10, 1, 12);
class FakeSource implements GitProjectSource {
  sch = new Map<number, string>([[0, "(kicad_sch (version 0))\n"]]);
  pcb = new Map<number, string>([[0, "(kicad_pcb (version 0))\n"]]);
  versions: GitVersion[] = [];
  renders = 0;
  /** 3D views drawn (not kept from the base commit). */
  isoDrawn = 0;
  /** 3D models made (not kept from the model ref). */
  modelsMade = 0;
  renderError: string | null = null;
  /** The 3D views' model library out of reach: no 3D views, drawn again on the next sync. */
  renderRetry = false;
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
    return id === "p1";
  }
  dir() {
    return join(out, "p1");
  }
  title() {
    return "Fake Board";
  }
  async state() {
    return this.live();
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
    return [];
  }
  async tree(_id: string, s: GitState) {
    const t = new Map<string, Uint8Array>();
    t.set("fake.kicad_pro", Buffer.from("{}\n"));
    t.set("fake.kicad_sch", Buffer.from(this.sch.get(s.schematic)!));
    t.set("fake.kicad_pcb", Buffer.from(this.pcb.get(s.board!)!));
    return t;
  }
  async render(_id: string, s: GitState, _tree: Map<string, Uint8Array>, previous: PreviousRenders): Promise<GitRenders> {
    this.renders++;
    const files = new Map<string, Uint8Array>();
    const errors = this.renderError ? [this.renderError] : [];
    if (!this.renderError) files.set("pcb-front.svg", Buffer.from(`<svg>front ${s.board}</svg>\n`));
    files.set("pcb-back.svg", Buffer.from(`<svg>back ${s.board}</svg>\n`));
    // The 3D views as git-source.ts draws them: kept from the base commit when drawn from the same inputs (the board)
    const iso = `board ${s.board}`;
    const kept: string[] = [];
    if (this.renderRetry) errors.push("the PCB's 3D views: kicad-packages3D 10.0.8 was unreachable; will retry on the next sync");
    else {
      const old = previous.index?.inputs?.["3d"] === iso ? await Promise.all(ISO.map(async (n) => [n, await previous.file(n)] as const)) : [];
      if (old.length && old.every(([, d]) => d)) for (const [n, d] of old) files.set(n, d!), kept.push(n);
      else {
        this.isoDrawn++;
        files.set("pcb-iso-front.png", Buffer.from(`PNG iso front ${s.board}\n`));
        files.set("pcb-iso-back.png", Buffer.from(`PNG iso back ${s.board}\n`));
      }
    }
    files.set("schematic.svg", Buffer.from(`<svg>schematic ${s.schematic}</svg>\n`));
    const models = { total: 3, missing: this.renderRetry ? [] : [{ reference: "J1", model: "${KIPRJMOD}/../lib/3d/J1.step", reason: "not in the repository" }] };
    // The 3D model as git-source.ts makes it: kept when made from the same inputs (the board), none while the library
    // is out of reach
    let model: GitRenders["model"];
    const modelInputs = `model of board ${s.board}`;
    if (this.renderRetry) model = { files: new Map(), models, failed: new Map() };
    else if (previous.model?.inputs === modelInputs) model = "kept";
    else {
      this.modelsMade++;
      const files = new Map([["pcb.stl", Buffer.from(`STL board ${s.board}\n`)]]);
      if (!this.renderError) files.set("pcb.step", Buffer.from(`STEP board ${s.board}\n`));
      model = { files, inputs: modelInputs, models, failed: new Map(this.renderError ? [["pcb.step", "no board outline"]] : []) };
    }
    return {
      files,
      summary: { board: { copperLayers: 2, widthMm: 50, heightMm: 30.5, thicknessMm: 1.6, footprints: { front: s.board!, back: 1, total: s.board! + 1 } }, models, sheets: 1 },
      errors,
      ...(this.renderRetry ? { retry: true } : { inputs: { "3d": iso } }),
      kept,
      model,
    };
  }
  async importPush(_id: string, push: PushInput): Promise<PushOutcome> {
    const live = this.live();
    const changed = push.changed.size > 0 || push.removed.length > 0;
    if (changed && !sameState(live, push.base)) return { ok: false, lines: ["SharedCopper has changes you don't have yet:", "Run git pull, then push again."] };
    for (const [path, data] of push.changed) {
      if (path === "fake.kicad_sch") this.edit("schematic", push.author, Buffer.from(data).toString());
      else if (path === "fake.kicad_pcb") this.edit("board", push.author, Buffer.from(data).toString());
      else return { ok: false, lines: ["SharedCopper can't accept this push:", `  ${path}: the fake keeps only its sheet and PCB.`] };
    }
    if (push.removed.length) return { ok: false, lines: ["SharedCopper can't accept this push:", `  ${push.removed[0]}: required project file; can't be deleted.`] };
    return { ok: true, state: changed ? this.live() : push.base, lines: [changed ? "SharedCopper: imported." : "SharedCopper: nothing to import.", ...(push.opaque.length ? [`  kept as they are: ${push.opaque.join(", ")}`] : [])] };
  }
}

class MemCommits implements GitCommitStore {
  rows: GitCommitRecord[] = [];
  pend: GitCommitRecord | null = null;
  last() {
    return this.rows[this.rows.length - 1] ?? null;
  }
  list() {
    return [...this.rows];
  }
  append(_p: string, r: GitCommitRecord) {
    this.rows.push(r);
  }
  clear() {
    this.rows = [];
  }
  pending() {
    return this.pend;
  }
  setPending(_p: string, r: GitCommitRecord | null) {
    this.pend = r;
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
const bridge = new FileGitBridge({ source, commits, maxBytes: 50 << 20, publicUrl: "https://sc.example/", log: (m) => serverLog.push(m), renderRetryMs: 0 });
const server = createServer((req, res) => {
  const u = new URL(req.url ?? "/", "http://x");
  const m = /^\/git\/([^/]+)\/(.*)$/.exec(u.pathname);
  if (!m) return void res.writeHead(404).end();
  void bridge.handle(req, res, m[1], m[2], u.searchParams);
});
await new Promise<void>((ok) => server.listen(port, "127.0.0.1", ok));
const url = `http://127.0.0.1:${port}/git/p1`;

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

  // ---- 1. clone: the project, the renders, a README.md made for it
  const c1 = join(out, "c1");
  await gitOk(out, ["clone", "-q", url, c1]);
  const files = (await gitOk(c1, ["ls-files"])).trim().split("\n").sort();
  check(
    "clone: the project's files, the renders with their index, and README.md",
    files.join() ===
      [
        ".sharedcopper/renders/index.json",
        ".sharedcopper/renders/pcb-back.svg",
        ".sharedcopper/renders/pcb-front.svg",
        ".sharedcopper/renders/pcb-iso-back.png",
        ".sharedcopper/renders/pcb-iso-front.png",
        ".sharedcopper/renders/schematic.svg",
        "README.md",
        "fake.kicad_pcb",
        "fake.kicad_pro",
        "fake.kicad_sch",
      ].join(),
    files,
  );
  const readme1 = read(c1, "README.md")!;
  check(
    "clone: README.md has a title, SharedCopper's section with the renders, the summary, and the link",
    readme1.startsWith("# Fake Board\n\n" + MARK_START) &&
      readme1.trimEnd().endsWith(MARK_END) &&
      readme1.includes('<img src=".sharedcopper/renders/pcb-front.svg"') &&
      readme1.includes('<img src=".sharedcopper/renders/pcb-back.svg"') &&
      readme1.includes('<img src=".sharedcopper/renders/schematic.svg"') &&
      readme1.includes(
        `| <img src=".sharedcopper/renders/pcb-iso-front.png" alt="Front 3D view of the PCB"> | <img src=".sharedcopper/renders/pcb-iso-back.png" alt="Back 3D view of the PCB"> |\n| <img src=".sharedcopper/renders/pcb-front.svg"`,
      ) &&
      readme1.includes("The 3D views are missing 1 of 3 models (listed with reasons in [`.sharedcopper/renders/index.json`](.sharedcopper/renders/index.json)).") &&
      readme1.includes("2 copper layers · 50 × 30.5 mm · 1.6 mm thick · 1 footprint (0 front, 1 back)") &&
      readme1.includes("https://sc.example/p/p1"),
    readme1,
  );
  check("clone: one commit (the upload, renders included), rendered once", (await subjects(c1)).length === 1 && source.renders === 1, { log: await subjects(c1), renders: source.renders });
  const index1 = JSON.parse(read(c1, ".sharedcopper/renders/index.json")!);
  check("clone: the index names the state and each render's blob", index1.schematic === 0 && index1.board === 0 && index1.version === 2 && Object.keys(index1.files).length === 5 && index1.summary.models?.missing.length === 1, index1);

  // ---- 1b. the 3D model: a commit of its own on refs/sharedcopper/model, advertised but not cloned; the README links it
  const modelRef = async () => /^([0-9a-f]{40})\trefs\/sharedcopper\/model$/m.exec(await gitOk(c1, ["ls-remote", url]))?.[1] ?? null;
  const lsRemote1 = await gitOk(c1, ["ls-remote", url]);
  const model1 = await modelRef();
  check("model: advertised on refs/sharedcopper/model; SharedCopper's other refs still hidden", !!model1 && !/refs\/sharedcopper\/(staging|mirror)/.test(lsRemote1) && index1.model?.commit === model1, { lsRemote1, model: index1.model });
  check("model: not in the clone", !(await gitOk(c1, ["for-each-ref"])).includes("sharedcopper") && (await git(c1, ["cat-file", "-e", model1 ?? "0"])).code !== 0);
  await gitOk(c1, ["fetch", "-q", "origin", "refs/sharedcopper/model:refs/model"]);
  const modelFiles = (await gitOk(c1, ["ls-tree", "--name-only", "refs/model"])).trim().split("\n");
  const modelParents = (await gitOk(c1, ["log", "-1", "--format=%P", "refs/model"])).trim();
  const modelIndex = JSON.parse(await gitOk(c1, ["show", "refs/model:index.json"]));
  check(
    "model: fetched by name, a commit with no parent of pcb.step, pcb.stl and index.json, made once",
    modelFiles.join() === "index.json,pcb.step,pcb.stl" && modelParents === "" && (await gitOk(c1, ["show", "refs/model:pcb.stl"])) === "STL board 0\n" && modelIndex.files["pcb.step"] === 13 && modelIndex.board === 0 && source.modelsMade === 1,
    { modelFiles, modelParents, modelIndex, made: source.modelsMade },
  );
  check("model: the README links it on the host (blob/ for the STL, raw/ for the STEP)", readme1.includes(`3D model: [View STL](../${model1}/pcb.stl) · [Download STEP](../../raw/${model1}/pcb.step) (0.1 MB)`), readme1);
  // (forced, or git itself stops it as a non-fast-forward before asking the server)
  const r1b = await git(c1, ["push", "origin", "+HEAD:refs/sharedcopper/model"]);
  check("model: a push to its ref is refused", r1b.code !== 0 && /only accepts pushes to master|non-fast-forward/.test(r1b.err) && (await modelRef()) === model1, r1b.err);

  // ---- 2. no churn: a fetch with nothing new makes nothing, draws nothing
  const tip1 = await head(c1);
  await gitOk(c1, ["pull", "-q"]);
  check("no changes: a pull brings nothing and draws nothing", (await head(c1)) === tip1 && source.renders === 1, { renders: source.renders });

  // ---- 3. opaque-only push: README prose, docs, firmware, an executable script, a symlink
  write(c1, "README.md", `# Fake Board\n\nMy own intro.\n\n${readme1.slice(readme1.indexOf(MARK_START))}\n## Notes\n\nKeep this.\n`);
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
  check("opaque push: a pull after it brings nothing (the README's section is intact)", r.code === 0 && (await head(c1)) === pushed && source.renders === 1, { renders: source.renders });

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
    "live edits: drawn again; the README's section updated, the user's prose kept",
    source.renders === 2 && readme4.startsWith("# Fake Board\n\nMy own intro.\n\n" + MARK_START) && readme4.endsWith(`${MARK_END}\n\n## Notes\n\nKeep this.\n`) && readme4.includes("2 footprints (1 front, 1 back)") && read(c1, ".sharedcopper/renders/pcb-front.svg") === "<svg>front 1</svg>\n",
    { renders: source.renders, readme4 },
  );
  const model4 = await modelRef();
  check("model: a PCB edit makes a new snapshot, the ref replaced, the README links it", !!model4 && model4 !== model1 && source.modelsMade === 2 && readme4.includes(`(../${model4}/pcb.stl)`) && !readme4.includes(model1!), { model4, made: source.modelsMade });
  const editCommitFiles = (await gitOk(c1, ["show", "--name-only", "--format=", "HEAD"])).trim().split("\n").sort();
  check("live edits: the commit changes only the project, the renders and README.md", editCommitFiles.every((f) => /^(fake\.kicad_(sch|pcb)|\.sharedcopper\/renders\/|README\.md$)/.test(f)), editCommitFiles);

  // ---- 5. an opaque-only push while the project is being edited live: a fast-forward
  const before5 = await head(c1);
  source.edit("schematic", "Alice");
  write(c1, "docs/notes.md", "notes, v2\n");
  await gitOk(c1, ["commit", "-q", "-am", "Notes v2"]);
  r = await git(c1, ["push", "-q", "origin", "HEAD:master"]);
  const pushed5 = await head(c1);
  check("opaque push during live edits: taken as a fast-forward (the live edit waits)", r.code === 0 && (await head(c1, "origin/master")) === pushed5 && (await gitOk(c1, ["rev-parse", `${pushed5}^`])).trim() === before5, r.err);
  check("opaque push during live edits: recorded with the state it builds on", JSON.stringify(commits.last()!.state) === JSON.stringify({ schematic: 1, board: 1, imports: 0 }) && commits.last()!.kind === "push", commits.last());
  await gitOk(c1, ["pull", "-q"]);
  check("then a pull: the live edit on top of the push, the notes kept", (await gitOk(c1, ["rev-parse", "HEAD^"])).trim() === pushed5 && read(c1, "docs/notes.md") === "notes, v2\n" && read(c1, "fake.kicad_sch")!.includes("(version 2)"));

  // ---- 6. a project push while the project moved: pull first
  source.edit("board", "Bob");
  write(c1, "fake.kicad_pcb", "(kicad_pcb (version 99))\n");
  await gitOk(c1, ["commit", "-q", "-am", "PCB from git"]);
  r = await git(c1, ["push", "-q", "origin", "HEAD:master"]);
  check("project push while the project moved: refused, pull first", r.code !== 0 && /SharedCopper has changes you don't have yet/.test(r.err), r.err);
  await gitOk(c1, ["reset", "-q", "--hard", "HEAD^"]);
  await gitOk(c1, ["pull", "-q"]);

  // ---- 7. a mixed push: the sheet imported, the docs kept; its renders come with SharedCopper's next commit
  const rendersBefore = source.renders;
  write(c1, "fake.kicad_sch", '(kicad_sch (version 50) (by "Carol"))\n');
  write(c1, "docs/more.md", "more\n");
  await gitOk(c1, ["add", "-A"]);
  await gitOk(c1, ["commit", "-q", "-m", "Sheet and docs"]);
  r = await git(c1, ["push", "-q", "origin", "HEAD:master"]);
  const pushed7 = await head(c1);
  check("mixed push: taken; the sheet imported, the docs kept", r.code === 0 && /imported/.test(r.err) && /kept as they are: docs\/more\.md/.test(r.err) && source.sch.get(source.live().schematic)!.includes("Carol"), r.err);
  await gitOk(c1, ["pull", "-q"]);
  check("mixed push: a pull after it brings nothing (the pusher can push again at once)", (await head(c1)) === pushed7 && source.renders === rendersBefore, { renders: source.renders });
  const pushedSheet = source.live().schematic;
  source.edit("board", "Bob");
  await gitOk(c1, ["pull", "-q"]);
  check(
    "mixed push: SharedCopper's next commit has the renders of the pushed sheet",
    (await gitOk(c1, ["rev-parse", "HEAD^"])).trim() === pushed7 && source.renders === rendersBefore + 1 && read(c1, ".sharedcopper/renders/schematic.svg") === `<svg>schematic ${pushedSheet}</svg>\n`,
    { log: (await subjects(c1)).slice(0, 3), renders: source.renders },
  );
  const tip7 = await head(c1);
  await gitOk(c1, ["pull", "-q"]);
  check("and then nothing: no churn", (await head(c1)) === tip7 && source.renders === rendersBefore + 1);

  // ---- 8. the section edited by hand, a render deleted by hand: put back, the prose kept
  const readme8 = read(c1, "README.md")!;
  write(c1, "README.md", readme8.replace("2 copper layers", "TWO copper layers").replace("Keep this.", "Keep this, too."));
  await gitOk(c1, ["rm", "-q", ".sharedcopper/renders/pcb-back.svg"]);
  await gitOk(c1, ["commit", "-q", "-am", "Hand edits"]);
  r = await git(c1, ["push", "-q", "origin", "HEAD:master"]);
  const renders8 = source.renders;
  source.edit("schematic", "Alice");
  await gitOk(c1, ["pull", "-q"]);
  const readme8b = read(c1, "README.md")!;
  check(
    "hand edits: the section and the render put back by SharedCopper's next commit, the prose edit kept",
    r.code === 0 && readme8b.includes("2 copper layers") && !readme8b.includes("TWO") && readme8b.includes("Keep this, too.") && read(c1, ".sharedcopper/renders/pcb-back.svg") !== null && source.renders === renders8 + 1,
    { err: r.err, readme8b },
  );

  // ---- 9. a README without the markers is the user's: never touched again
  write(c1, "README.md", "# Mine\n\nNo section here.\n");
  await gitOk(c1, ["commit", "-q", "-am", "My README"]);
  await gitOk(c1, ["push", "-q", "origin", "HEAD:master"]);
  source.edit("board", "Bob");
  await gitOk(c1, ["pull", "-q"]);
  const changed9 = (await gitOk(c1, ["show", "--name-only", "--format=", "HEAD"])).trim().split("\n");
  check("no markers: the README is left alone; the renders still follow the PCB", read(c1, "README.md") === "# Mine\n\nNo section here.\n" && !changed9.includes("README.md") && changed9.includes(".sharedcopper/renders/pcb-front.svg"), changed9);
  // back to a section (an empty pair of markers is enough)
  write(c1, "README.md", `# Mine\n\n${MARK_START}${MARK_END}\n\nAfter.\n`);
  await gitOk(c1, ["commit", "-q", "-am", "Section back"]);
  await gitOk(c1, ["push", "-q", "origin", "HEAD:master"]);
  source.edit("schematic", "Alice");
  await gitOk(c1, ["pull", "-q"]);
  const readme9 = read(c1, "README.md")!;
  check("an empty pair of markers: the section filled in between (SharedCopper's next commit)", readme9.startsWith(`# Mine\n\n${MARK_START}\n`) && readme9.endsWith(`${MARK_END}\n\nAfter.\n`) && readme9.includes("pcb-front.svg"), readme9);

  // ---- 10. a render that fails: the README says so
  source.renderError = "the PCB's front: no outline";
  source.edit("board", "Bob");
  await gitOk(c1, ["pull", "-q"]);
  const readme10 = read(c1, "README.md")!;
  check("a failed render: left out, the README says why", !readme10.includes("pcb-front.svg") && readme10.includes("> Couldn't render the PCB's front: no outline") && read(c1, ".sharedcopper/renders/pcb-front.svg") === null, readme10);
  check(
    "a failed model export: the other file linked, the README says why",
    readme10.includes("3D model: [View STL](../") && !readme10.includes("Download STEP") && readme10.includes("> Couldn't export the STEP file: no board outline"),
    readme10,
  );
  source.renderError = null;
  source.edit("board", "Bob");
  await gitOk(c1, ["pull", "-q"]);

  // ---- 10b. the 3D views' library out of reach: no 3D views, and drawn again on the next sync though nothing changed
  source.renderRetry = true;
  source.edit("board", "Bob");
  await gitOk(c1, ["pull", "-q"]);
  const index10 = JSON.parse(read(c1, ".sharedcopper/renders/index.json")!);
  const readme10b = read(c1, "README.md")!;
  check(
    "library out of reach: no 3D views, the README says why, the index asks for a retry",
    index10.retry === true &&
      read(c1, ".sharedcopper/renders/pcb-iso-front.png") === null &&
      readme10b.includes("> Couldn't render the PCB's 3D views: kicad-packages3D 10.0.8 was unreachable; will retry on the next sync") &&
      !readme10b.includes("pcb-iso-front.png") &&
      !readme10b.includes("are missing") &&
      !readme10b.includes("View STL") &&
      index10.model === null,
    { index10, readme10b },
  );
  source.renderRetry = false;
  const renders10 = source.renders;
  await gitOk(c1, ["pull", "-q"]);
  const index10c = JSON.parse(read(c1, ".sharedcopper/renders/index.json")!);
  check(
    "library back: the next sync draws the 3D views, no state change needed",
    source.renders === renders10 + 1 && index10c.retry === undefined && read(c1, ".sharedcopper/renders/pcb-iso-front.png") !== null,
    { renders: source.renders, index10c },
  );
  const tip10 = await head(c1);
  await gitOk(c1, ["pull", "-q"]);
  check("and then nothing: no churn", (await head(c1)) === tip10 && source.renders === renders10 + 1, { renders: source.renders });

  // ---- 10c. a schematic-only change keeps the 3D views (seconds each to draw); one changed by hand is drawn again
  const drawn10 = source.isoDrawn;
  const made10 = source.modelsMade;
  const model10 = await modelRef();
  source.edit("schematic", "Alice");
  await gitOk(c1, ["pull", "-q"]);
  const changed10c = (await gitOk(c1, ["show", "--name-only", "--format=", "HEAD"])).trim().split("\n");
  check(
    "schematic only: the 3D views kept from the base commit, not drawn again",
    source.isoDrawn === drawn10 && changed10c.includes(".sharedcopper/renders/schematic.svg") && !changed10c.some((f) => f.includes("pcb-iso")) && JSON.parse(read(c1, ".sharedcopper/renders/index.json")!).inputs?.["3d"] !== undefined,
    { isoDrawn: source.isoDrawn, changed10c },
  );
  check(
    "schematic only: the 3D model kept (the same snapshot, not made again)",
    source.modelsMade === made10 && (await modelRef()) === model10 && JSON.parse(read(c1, ".sharedcopper/renders/index.json")!).model?.commit === model10,
    { made: source.modelsMade, made10, model10 },
  );
  write(c1, ".sharedcopper/renders/pcb-iso-front.png", "not a PNG\n");
  await gitOk(c1, ["commit", "-q", "-am", "Hand-edited 3D view"]);
  await gitOk(c1, ["push", "-q", "origin", "HEAD:master"]);
  source.edit("schematic", "Alice");
  await gitOk(c1, ["pull", "-q"]);
  check(
    "a 3D view changed by hand: drawn again on the next commit",
    source.isoDrawn === drawn10 + 1 && read(c1, ".sharedcopper/renders/pcb-iso-front.png")!.startsWith("PNG iso front"),
    { isoDrawn: source.isoDrawn },
  );

  // ---- 11. the mirror: pushed with everything
  let st = await bridge.syncMirror("p1", remote);
  const m1 = join(out, "m1");
  await gitOk(out, [...adminArgs, "clone", "-q", mirrorUrl, m1]);
  check("mirror: pushed master, README and docs included", st.result === "pushed" && (await head(m1)) === (await head(c1, "origin/master")) && read(m1, "docs/notes.md") === "notes, v2\n" && read(m1, "README.md")!.includes(MARK_START), st);
  const mirrorModel = async () => /^([0-9a-f]{40})\trefs\/sharedcopper\/model$/m.exec(await gitOk(out, [...adminArgs, "ls-remote", mirrorUrl]))?.[1] ?? null;
  check("mirror: the 3D model's ref pushed too", (await mirrorModel()) === (await modelRef()) && !!(await modelRef()));

  // ---- 12. a README edit on the mirror while SharedCopper has live edits: a fast-forward, then ours on top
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
  const mergeSha = commits.list().find((c) => c.kind === "merge")?.sha;
  const mergeParents = mergeSha ? (await gitOk(m1, ["log", "-1", "--format=%P", mergeSha])).trim().split(" ") : [];
  check(
    "diverged with docs only on the mirror: merged, never forced; the mirror's master is the merge",
    st.result === "merged" && (await head(m1)) === st.ours && mergeParents.join() === [ours13, erin2].join() && read(m1, "docs/from-github.md") === "hello\n" && read(m1, "fake.kicad_pcb")!.includes(`(version ${source.live().board})`),
    { st, parents, mergeParents, ours13, erin2 },
  );
  const model13 = await modelRef();
  check("mirror: a PCB edit's new 3D model replaces the mirror's (only that ref forced)", !!model13 && model13 !== model10 && (await mirrorModel()) === model13, { model13, model10, mirror: await mirrorModel() });

  // ---- 14. diverged, both sides changed the README's section: the conflict settled in SharedCopper's section
  const r14 = read(m1, "README.md")!;
  write(m1, "README.md", r14.replace(/\d+ footprints \(/, "MANY footprints (").replace("After, edited on GitHub.", "After, edited twice."));
  await gitOk(m1, ["commit", "-q", "-am", "README section on GitHub"], "Erin");
  await gitOk(m1, [...adminArgs, "push", "-q", "origin", "master"], "Erin");
  source.edit("board", "Bob"); // changes the footprint count in our section
  await gitOk(c1, ["pull", "-q"]);
  st = await bridge.syncMirror("p1", remote);
  await gitOk(m1, [...adminArgs, "pull", "-q"]);
  const r14b = read(m1, "README.md")!;
  check(
    "README conflict: merged; the section is SharedCopper's again, the mirror's prose kept",
    st.result === "merged" && serverLog.some((l) => l.includes("conflicts settled: README.md")) && (await head(m1)) === st.ours && !r14b.includes("MANY") && !r14b.includes("<<<<<<<") && r14b.includes("After, edited twice.") && r14b.includes(`${source.live().board! + 1} footprints (${source.live().board} front, 1 back)`),
    { st, r14b },
  );

  // ---- 15a. a sheet changed on the mirror: imported, then SharedCopper's renders for it on top, pushed
  await gitOk(c1, ["pull", "-q"]);
  st = await bridge.syncMirror("p1", remote);
  await gitOk(m1, [...adminArgs, "pull", "-q"]);
  write(m1, "fake.kicad_sch", '(kicad_sch (version 60) (by "Erin"))\n');
  await gitOk(m1, ["commit", "-q", "-am", "Sheet on GitHub"], "Erin");
  await gitOk(m1, [...adminArgs, "push", "-q", "origin", "master"], "Erin");
  const erinSheet = await head(m1);
  st = await bridge.syncMirror("p1", remote);
  await gitOk(m1, [...adminArgs, "pull", "-q"]);
  check(
    "a sheet on the mirror: imported; SharedCopper's renders commit on top of it, pushed",
    st.result === "imported" && (await gitOk(m1, ["rev-parse", "HEAD^"])).trim() === erinSheet && (await subjects(m1))[0] === "Update renders and README" && commits.last()!.kind === "render" && read(m1, ".sharedcopper/renders/schematic.svg") === `<svg>schematic ${source.live().schematic}</svg>\n`,
    { st, log: (await subjects(m1)).slice(0, 3) },
  );
  st = await bridge.syncMirror("p1", remote);
  check("and the next mirror sync: up to date, nothing drawn", st.result === "up-to-date", st);

  // ---- 15. diverged with a project file on the mirror: a dated branch, as before
  write(m1, "fake.kicad_sch", '(kicad_sch (version 77) (by "Erin"))\n');
  await gitOk(m1, ["commit", "-q", "-am", "Sheet on GitHub"], "Erin");
  await gitOk(m1, [...adminArgs, "push", "-q", "origin", "master"], "Erin");
  const erin3 = await head(m1);
  source.edit("schematic", "Alice");
  await gitOk(c1, ["pull", "-q"]);
  st = await bridge.syncMirror("p1", remote);
  check("diverged with a project file on the mirror: SharedCopper's master on a dated branch, the mirror's left alone", st.result === "diverged" && !!st.branch?.startsWith("sharedcopper/") && (await gitOk(out, [...adminArgs, "ls-remote", mirrorUrl, "refs/heads/master"])).startsWith(erin3), st);

  // ---- 15b. a repository from before the model ref (its transfer.hideRefs hid it): set as REPO_CONFIG says
  const repoDir = join(out, "p1/git/repo.git");
  await gitOk(repoDir, ["config", "--unset-all", "transfer.hideRefs"]);
  await gitOk(repoDir, ["config", "transfer.hideRefs", "refs/sharedcopper"]);
  const bridge2 = new FileGitBridge({ source, commits, maxBytes: 50 << 20, log: (m) => serverLog.push(m) });
  try {
    await bridge2.syncMirror("p1", remote);
  } finally {
    await bridge2.close();
  }
  const hide = (await gitOk(repoDir, ["config", "--get-all", "transfer.hideRefs"])).trim().split("\n");
  check("an older repository: the model ref un-hidden on the next sync", hide.join() === "refs/sharedcopper,!refs/sharedcopper/model", hide);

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
