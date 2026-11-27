// SPDX-License-Identifier: AGPL-3.0-or-later
//
// SharedCopper as a git remote (B3b, Overleaf's git-bridge model; plans/parity.md B3,
// docs/design/collab-protocol.md "Git remote"): `git clone https://<host>/git/<project id>` gives the
// project's files as KiCad lays them out, `git pull` brings live edits as commits made from the
// history (git-plan.ts), and `git push` of a fast-forward of the live tip imports the pushed files as
// one version per document (B3a). The documents stay the truth; the repository is a view of them that
// also keeps what was pushed.
//
// The seam is GitBridge (serve one smart-HTTP request) over a GitProjectSource (a project's state,
// history steps, trees, and the import of a push: git-source.ts) and a GitCommitStore (which commit
// is which state, and a push imported while receive-pack still had to move master: a crash then
// leaves it for the next sync to settle). FileGitBridge is the backend for one server with a data
// volume: per project,
//
//   <data>/projects/<id>/git/
//     repo.git/          a bare repository; `master` is the newest commit of the mapping
//     commits.jsonl, push-pending.json   the mapping before hosting phase 1 (read once into the
//                        database by db-legacy.ts; kept, no longer written)
//
// with the mapping in the metadata database (db.ts: git_commits, one row per commit SharedCopper made
// or took, {sha, state, kind, at}, the truth about which commit is which state, master following it;
// git_push_pending), served by git's own `git http-backend` (the protocol, packs, protocol v2, gzip).
// The mapping belongs to its repository: a sync that finds no repository (a new project, or git/
// removed to make the commits again) forgets the project's mapping and starts from the upload. A sync before
// every ref advertisement makes the commits up to the live state (`git fast-import`, to a hidden
// staging ref, then the mapping, then master). A push runs receive-pack with SharedCopper's
// pre-receive hook (server/git-hooks/pre-receive -> git-hook.ts), which asks this process, over a
// private socket and with a per-push token, to check and import the pushed commit; only then does
// receive-pack move master to it. One lock per project covers syncs and receive-packs.
//
// In the cloud design (plans/accounts-hosting-parts.md) the same bridge runs in the project's
// container; the mapping is a table in the project's Durable Object and repo.git packs in R2.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { MetaDb } from "./db.ts";
import { COMMITTER, planCommits, sameState, type CommitKind, type CommitPlan, type GitState, type GitStep } from "./git-plan.ts";

// ---- The seam

/** Serves a project's git repository over smart HTTP (`/git/<project>/...`). */
export interface GitBridge {
  /** One request: @a rest is the path after `/git/<project>/` (`info/refs`, `git-upload-pack`,
   *  `git-receive-pack`). */
  handle(req: IncomingMessage, res: ServerResponse, project: string, rest: string, query: URLSearchParams): Promise<void>;
  close(): Promise<void>;
}

/** A commit SharedCopper made (from history) or took (a push), and the state it is. */
export interface GitCommitRecord {
  sha: string;
  state: GitState;
  kind: CommitKind | "push";
  /** ms since the epoch: the commit's time (made), or when it was pushed. */
  at: number;
}

/** Which commit is which state, per project (db.ts: git_commits; cloud: a Durable Object table). */
export interface GitCommitStore {
  last(project: string): GitCommitRecord | null;
  append(project: string, r: GitCommitRecord): void;
  /** Forget the project's commits (its repository is gone). */
  clear(project: string): void;
  /** A push imported before receive-pack moved master (null: none). */
  pending(project: string): GitCommitRecord | null;
  setPending(project: string, r: GitCommitRecord | null): void;
}

/** What a push brings, for GitProjectSource.importPush. */
export interface PushInput {
  /** The state of the commit the push builds on (the remote's tip when it was made). */
  base: GitState;
  sha: string;
  /** The pushed tip's author name. */
  author: string;
  /** Files added or changed since the base commit, by path. */
  changed: Map<string, Uint8Array>;
  /** Files deleted since the base commit. */
  removed: string[];
  /** Every path of the base commit's tree and of the pushed tree. */
  oldPaths: string[];
  paths: string[];
}

export type PushOutcome = { ok: true; state: GitState; lines: string[] } | { ok: false; lines: string[] };

/** A project as the bridge sees it (git-source.ts ProjectGitSource). */
export interface GitProjectSource {
  has(project: string): boolean;
  /** Where the file backend keeps the project's repository (`<dir>/git`). */
  dir(project: string): string;
  state(project: string): Promise<GitState>;
  /** The first commit (the upload) and its state. */
  initial(project: string): Promise<{ state: GitState; plan: CommitPlan }>;
  steps(project: string, from: GitState, to: GitState): Promise<GitStep[]>;
  /** The project's files at a state, by path. Throws GitError when they can't be made. */
  tree(project: string, state: GitState): Promise<Map<string, Uint8Array>>;
  /** Check a push against the live state and import it, the check and the import together (nothing
   *  can change in between). */
  importPush(project: string, push: PushInput): Promise<PushOutcome>;
}

/** A failure the git client should show (as "remote error: ..."). */
export class GitError extends Error {}

// ---- The backends

/** The mapping in the metadata database. */
export class DbGitCommitStore implements GitCommitStore {
  private readonly db: MetaDb;

  constructor(db: MetaDb) {
    this.db = db;
  }

  last(project: string) {
    return this.db.lastCommit(project);
  }

  append(project: string, r: GitCommitRecord) {
    this.db.appendCommit(project, r);
  }

  clear(project: string) {
    this.db.clearCommits(project);
  }

  pending(project: string) {
    return this.db.pendingPush(project);
  }

  setPending(project: string, r: GitCommitRecord | null) {
    this.db.setPendingPush(project, r);
  }
}

const ZERO = "0".repeat(40);
const HOOKS_DIR = fileURLToPath(new URL("../git-hooks", import.meta.url));
const HOOK_SCRIPT = fileURLToPath(new URL("./git-hook.ts", import.meta.url));
const SERVICES = new Set(["git-upload-pack", "git-receive-pack"]);
/** git's own settings for every SharedCopper repository. */
const REPO_CONFIG: [string, string][] = [
  ["receive.denyNonFastForwards", "true"],
  ["receive.denyDeletes", "true"],
  ["receive.fsckObjects", "true"],
  ["transfer.hideRefs", "refs/sharedcopper"],
  ["http.getanyfile", "false"],
  ["core.logAllRefUpdates", "true"],
];

/** A pkt-line (git's protocol framing). */
const pkt = (s: string) => {
  const n = Buffer.byteLength(s) + 4;
  return n.toString(16).padStart(4, "0") + s;
};

/** A path for fast-import: C-style quoted, every byte outside printable ASCII escaped. */
function quotePath(path: string) {
  let out = '"';
  for (const b of Buffer.from(path, "utf8")) {
    if (b === 0x22) out += '\\"';
    else if (b === 0x5c) out += "\\\\";
    else if (b >= 0x20 && b < 0x7f) out += String.fromCharCode(b);
    else out += `\\${b.toString(8).padStart(3, "0")}`;
  }
  return `${out}"`;
}

interface Run {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/** Git's version as [major, minor]; throws when git is missing or older than SharedCopper needs. */
export async function checkGit(git = "git") {
  let r: Run;
  try {
    r = await run(git, ["version"]);
  } catch (e) {
    throw new Error(`the git remote needs git 2.31 or later on the PATH: ${(e as Error).message}`);
  }
  const m = /git version (\d+)\.(\d+)/.exec(r.stdout.toString());
  if (!m || Number(m[1]) < 2 || (Number(m[1]) === 2 && Number(m[2]) < 31)) throw new Error(`the git remote needs git 2.31 or later (found ${r.stdout.toString().trim() || "none"})`);
  return r.stdout.toString().trim();
}

/** Run a command to completion; stdin from @a input. */
function run(cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; input?: Buffer | string; cwd?: string } = {}): Promise<Run> {
  return new Promise((ok, fail) => {
    const p = spawn(cmd, args, { env: opts.env ?? process.env, cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => out.push(d));
    p.stderr.on("data", (d: Buffer) => err.push(d));
    p.on("error", fail);
    p.on("close", (code) => ok({ code: code ?? -1, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString() }));
    p.stdin.on("error", () => {
      // the process exited before reading all of it: its exit code says why
    });
    p.stdin.end(opts.input ?? "");
  });
}

/** Settings passed to one git process (GIT_CONFIG_COUNT, git 2.31+). */
function configEnv(settings: [string, string][]) {
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(settings.length) };
  settings.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  return env;
}

/** The environment for git processes: this one's, without any repository it may point at. */
function baseEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG_COUNT|CONFIG_KEY_|CONFIG_VALUE_|CONFIG_PARAMETERS|NAMESPACE|QUARANTINE_PATH|PROTOCOL)/.test(k)) delete env[k];
  return env;
}

interface PushContext {
  project: string;
  repo: string;
  base: GitCommitRecord | null;
  accepted: { sha: string; state: GitState } | null;
}

export class FileGitBridge implements GitBridge {
  private readonly source: GitProjectSource;
  private readonly commits: GitCommitStore;
  private readonly maxBytes: number;
  private readonly log: (msg: string) => void;
  private readonly git: string;
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly pushes = new Map<string, PushContext>();
  private readonly socket: string;
  private readonly hookServer: Server;
  private readonly listening: Promise<void>;

  constructor(opts: { source: GitProjectSource; commits: GitCommitStore; maxBytes: number; log?: (msg: string) => void; git?: string }) {
    this.source = opts.source;
    this.commits = opts.commits;
    this.maxBytes = opts.maxBytes;
    this.log = opts.log ?? console.log;
    this.git = opts.git ?? "git";
    // git skips a hook it can't run (and takes the push): refuse to start without it
    if (process.platform !== "win32") {
      try {
        accessSync(join(HOOKS_DIR, "pre-receive"), constants.X_OK);
      } catch (e) {
        throw new Error(`the git remote's hook ${join(HOOKS_DIR, "pre-receive")} is missing or not executable: ${(e as Error).message}`);
      }
    }
    // The hook's way back to this process: a named pipe (Windows) or a socket only this user reaches
    const name = `sharedcopper-git-${process.pid}-${randomUUID().slice(0, 8)}`;
    this.socket = process.platform === "win32" ? `\\\\.\\pipe\\${name}` : join(tmpdir(), `${name}.sock`);
    this.hookServer = createServer((req, res) => void this.onHookRequest(req, res));
    this.listening = new Promise((ok, fail) => {
      this.hookServer.once("error", fail);
      this.hookServer.listen(this.socket, () => ok());
    });
  }

  async close() {
    await new Promise<void>((ok) => this.hookServer.close(() => ok()));
    if (process.platform !== "win32") rmSync(this.socket, { force: true });
  }

  /** Run @a f with the project's lock (syncs and receive-packs one at a time per project). */
  private async locked<T>(project: string, f: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(project) ?? Promise.resolve();
    const next = prev.then(f, f);
    const tail = next.catch(() => undefined);
    this.locks.set(project, tail);
    try {
      return await next;
    } finally {
      if (this.locks.get(project) === tail) this.locks.delete(project);
    }
  }

  private paths(project: string) {
    const dir = join(this.source.dir(project), "git");
    return { dir, repo: join(dir, "repo.git") };
  }

  /** git in the project's repository. */
  private async inRepo(repo: string, args: string[], opts: { env?: NodeJS.ProcessEnv; input?: Buffer | string; ok?: number[] } = {}) {
    const r = await run(this.git, ["--git-dir", repo, ...args], { env: opts.env ?? baseEnv(), input: opts.input });
    if (!(opts.ok ?? [0]).includes(r.code)) throw new Error(`git ${args.join(" ")}: exit ${r.code}: ${r.stderr.trim()}`);
    return r;
  }

  private async ref(repo: string) {
    const r = await this.inRepo(repo, ["rev-parse", "--verify", "--quiet", "refs/heads/master"], { ok: [0, 1] });
    return r.code === 0 ? r.stdout.toString().trim() : null;
  }

  /** The project's repository, made when there is none: then the mapping (commits of a repository
   *  that is gone) is forgotten, and the commits are made again from the upload. */
  private async ensureRepo(project: string, repo: string) {
    if (existsSync(join(repo, "HEAD"))) return;
    if (this.commits.last(project) || this.commits.pending(project)) {
      this.log(`git ${project}: no repository, but a mapping of its commits: forgotten (its commits are made again from the history)`);
      this.commits.clear(project);
    }
    mkdirSync(repo, { recursive: true });
    const r = await run(this.git, ["init", "--quiet", "--bare", "--initial-branch=master", repo], { env: baseEnv() });
    if (r.code) throw new Error(`git init ${repo}: ${r.stderr.trim()}`);
    for (const [k, v] of REPO_CONFIG) await this.inRepo(repo, ["config", k, v]);
  }

  /**
   * Make the commits from the newest one the mapping has up to the live state (none if it is that
   * state), then point master at the newest. Holds the project's lock (the caller takes it).
   */
  private async sync(project: string) {
    const p = this.paths(project);
    await this.ensureRepo(project, p.repo);
    await this.settlePending(project, p.repo);
    const last = this.commits.last(project);
    // master follows the mapping (a crash between the two writes)
    const ref = await this.ref(p.repo);
    if (last && ref !== last.sha) {
      this.log(`git ${project}: master was ${ref ?? "missing"}, the mapping's newest commit is ${last.sha}: master moved there`);
      await this.inRepo(p.repo, ["update-ref", "refs/heads/master", last.sha]);
    }
    const live = await this.source.state(project);
    if (last && sameState(last.state, live)) return last;

    const t0 = performance.now();
    const plans: CommitPlan[] = [];
    if (!last) {
      const first = await this.source.initial(project);
      plans.push(first.plan);
      if (!sameState(first.state, live)) plans.push(...planCommits(await this.source.steps(project, first.state, live)));
    } else plans.push(...planCommits(await this.source.steps(project, last.state, live)));
    if (!plans.length) throw new Error(`git ${project}: the state moved (${JSON.stringify(last?.state)} -> ${JSON.stringify(live)}) without a version or import in between`);

    // The commits, through fast-import to the hidden staging ref
    const marks = join(p.dir, "marks.tmp");
    rmSync(marks, { force: true });
    const fi = spawn(this.git, ["--git-dir", p.repo, "fast-import", "--quiet", "--done", `--export-marks=${marks}`], { env: baseEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const err: Buffer[] = [];
    fi.stderr.on("data", (d: Buffer) => err.push(d));
    fi.stdout.resume();
    const exited = new Promise<number>((ok, fail) => {
      fi.on("error", fail);
      fi.on("close", (code) => ok(code ?? -1));
    });
    const write = async (chunk: string | Uint8Array) => {
      if (fi.stdin.write(chunk)) return;
      await Promise.race([
        once(fi.stdin, "drain"),
        exited.then(() => {
          throw new Error(`git fast-import exited: ${Buffer.concat(err).toString().trim()}`);
        }),
      ]);
    };
    const data = async (bytes: Uint8Array) => {
      await write(`data ${bytes.length}\n`);
      await write(bytes);
      await write("\n");
    };
    try {
      for (let i = 0; i < plans.length; i++) {
        const plan = plans[i];
        const tree = await this.source.tree(project, plan.state);
        const secs = Math.floor(plan.at / 1000);
        await write(`commit refs/sharedcopper/staging\nmark :${i + 1}\nauthor ${plan.author} <> ${secs} +0000\ncommitter ${COMMITTER} <> ${secs} +0000\n`);
        await data(Buffer.from(plan.message, "utf8"));
        if (i > 0) await write(`from :${i}\n`);
        else if (last) await write(`from ${last.sha}\n`);
        await write("deleteall\n");
        for (const path of [...tree.keys()].sort()) {
          await write(`M 100644 inline ${quotePath(path)}\n`);
          await data(tree.get(path)!);
        }
        await write("\n");
      }
      await write("done\n");
      fi.stdin.end();
    } catch (e) {
      fi.kill();
      await exited.catch(() => undefined);
      throw e;
    }
    const code = await exited;
    if (code) throw new Error(`git fast-import: exit ${code}: ${Buffer.concat(err).toString().trim()}`);
    const shas = new Map(
      readFileSync(marks, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => [Number(l.slice(1, l.indexOf(" "))), l.slice(l.indexOf(" ") + 1).trim()] as const),
    );
    rmSync(marks, { force: true });

    // The mapping first (the truth), then master
    for (let i = 0; i < plans.length; i++) {
      const sha = shas.get(i + 1);
      if (!sha) throw new Error(`git fast-import gave no commit for mark ${i + 1}`);
      this.commits.append(project, { sha, state: plans[i].state, kind: plans[i].kind, at: plans[i].at });
    }
    const tip = this.commits.last(project)!;
    await this.inRepo(p.repo, ["update-ref", "refs/heads/master", tip.sha, last?.sha ?? ZERO]);
    await this.inRepo(p.repo, ["update-ref", "-d", "refs/sharedcopper/staging"]);
    await this.inRepo(p.repo, ["gc", "--auto", "--quiet"]);
    this.log(`git ${project}: ${plans.length} commit(s) up to ${JSON.stringify(live)} in ${(performance.now() - t0).toFixed(0)} ms, master ${tip.sha}`);
    return tip;
  }

  /** A push imported before a crash: master at it means receive-pack finished, so it is the tip. */
  private async settlePending(project: string, repo: string) {
    const pending = this.commits.pending(project);
    if (!pending) return;
    if ((await this.ref(repo)) === pending.sha && this.commits.last(project)?.sha !== pending.sha) this.commits.append(project, pending);
    this.commits.setPending(project, null);
  }

  async handle(req: IncomingMessage, res: ServerResponse, project: string, rest: string, query: URLSearchParams) {
    if (!this.source.has(project)) return text(res, 404, `no SharedCopper project ${project}\n`);
    if (rest === "info/refs") {
      const service = query.get("service") ?? "";
      if (req.method !== "GET" || !SERVICES.has(service))
        return text(res, 403, "SharedCopper requires Git's smart HTTP protocol (Git 1.6.6 or later). Update Git and try again.\n");
      try {
        await this.locked(project, () => this.sync(project));
      } catch (e) {
        if (!(e instanceof GitError)) this.log(`git ${project}: sync failed: ${(e as Error).stack ?? e}`);
        const msg = e instanceof GitError ? e.message : `SharedCopper couldn't build the git history: ${(e as Error).message}. Try again later.`;
        res.writeHead(200, { "Content-Type": `application/x-${service}-advertisement`, "Cache-Control": "no-cache" });
        return void res.end(`${pkt(`# service=${service}\n`)}0000${pkt(`ERR ${msg}`)}`);
      }
      return this.backend(req, res, project, rest, query, {});
    }
    if (req.method === "POST" && rest === "git-upload-pack") {
      if (!existsSync(join(this.paths(project).repo, "HEAD"))) return text(res, 404, "fetch the refs first (git clone or git fetch)\n");
      return this.backend(req, res, project, rest, query, {});
    }
    if (req.method === "POST" && rest === "git-receive-pack") return this.locked(project, () => this.receive(req, res, project, rest, query));
    return text(res, 404, "not a git smart-HTTP request\n");
  }

  /** A push: receive-pack with SharedCopper's pre-receive hook, which calls onHook() with the token. */
  private async receive(req: IncomingMessage, res: ServerResponse, project: string, rest: string, query: URLSearchParams) {
    await this.listening;
    const p = this.paths(project);
    if (!existsSync(join(p.repo, "HEAD"))) return text(res, 404, "fetch the refs first (git clone or git fetch)\n");
    const token = randomUUID();
    const ctx: PushContext = { project, repo: p.repo, base: this.commits.last(project), accepted: null };
    this.pushes.set(token, ctx);
    try {
      await this.backend(req, res, project, rest, query, {
        SHAREDCOPPER_NODE: process.execPath,
        SHAREDCOPPER_GIT_HOOK: HOOK_SCRIPT,
        SHAREDCOPPER_GIT_SOCKET: this.socket,
        SHAREDCOPPER_GIT_PUSH: token,
      });
    } finally {
      this.pushes.delete(token);
      const ref = await this.ref(p.repo);
      if (ctx.accepted) {
        if (ref === ctx.accepted.sha) this.commits.append(project, { sha: ref, state: ctx.accepted.state, kind: "push", at: Date.now() });
        else this.log(`git ${project}: push ${ctx.accepted.sha} was imported, but receive-pack left master at ${ref}: the next fetch makes a commit for the import`);
        this.commits.setPending(project, null);
      } else if (ctx.base && ref !== ctx.base.sha) {
        // master moved without the hook taking the push (it did not run): never keep that
        this.log(`git ${project}: master moved to ${ref} without SharedCopper's hook taking the push: moved back to ${ctx.base.sha}`);
        await this.inRepo(p.repo, ["update-ref", "refs/heads/master", ctx.base.sha]);
      }
    }
  }

  private async onHookRequest(req: IncomingMessage, res: ServerResponse) {
    const reply = (ok: boolean, lines: string[]) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok, lines }));
    };
    try {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        token: string;
        updates: { old: string; new: string; ref: string }[];
        objects: string | null;
        alternates: string | null;
      };
      const ctx = this.pushes.get(body.token);
      if (!ctx) return reply(false, ["SharedCopper couldn't check this push: the server isn't expecting it. Try again later."]);
      const r = await this.onPush(ctx, body);
      return reply(r.ok, r.lines);
    } catch (e) {
      this.log(`git push: ${(e as Error).stack ?? e}`);
      return reply(false, [`SharedCopper couldn't import this push: ${(e as Error).message}. Try again later.`]);
    }
  }

  /** Check a push (the pre-receive hook's ref updates, objects still in quarantine) and import it. */
  private async onPush(ctx: PushContext, body: { updates: { old: string; new: string; ref: string }[]; objects: string | null; alternates: string | null }) {
    const reject = (...lines: string[]) => ({ ok: false, lines });
    const pull = "Run git pull, then push again.";
    if (body.updates.length !== 1 || body.updates[0].ref !== "refs/heads/master")
      return reject("SharedCopper only accepts pushes to master. Run: git push <remote> HEAD:master");
    const { old, new: sha } = body.updates[0];
    if (sha === ZERO) return reject("SharedCopper's master branch can't be deleted.");
    if (!ctx.base || old !== ctx.base.sha) return reject("SharedCopper has changes you don't have yet.", pull);

    // The pushed objects are in receive-pack's quarantine until the hook says yes
    const inside = (dir: string | null) => {
      if (!dir) return null;
      const abs = resolve(ctx.repo, dir);
      const real = (d: string) => (process.platform === "win32" ? realpathSync(d).toLowerCase() : realpathSync(d));
      return existsSync(abs) && (real(abs) + sep).startsWith(real(ctx.repo) + sep) ? abs : null;
    };
    const objects = inside(body.objects);
    const alternates = (body.alternates ?? "").split(process.platform === "win32" ? ";" : ":").filter(Boolean).map(inside);
    if (!objects || alternates.some((a) => !a)) throw new Error("the hook's object directories are not in this repository");
    const env = { ...baseEnv(), GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: alternates.join(process.platform === "win32" ? ";" : ":") };
    const git = (args: string[], opts: { input?: string; ok?: number[] } = {}) => this.inRepo(ctx.repo, args, { env, ...opts });

    if ((await git(["merge-base", "--is-ancestor", old, sha], { ok: [0, 1] })).code !== 0)
      return reject("SharedCopper doesn't allow replacing existing commits.", "Run git pull, then push without --force.");
    const author = (await git(["log", "-1", "--format=%an", sha])).stdout.toString().trim() || "someone";

    // What changed: the trees' paths, then the changed files' contents
    const list = async (commit: string) => {
      const out = (await git(["ls-tree", "-r", "-z", "--full-tree", commit])).stdout.toString("utf8").split("\0").filter(Boolean);
      return out.map((l) => {
        const tab = l.indexOf("\t");
        const [mode, , blob] = l.slice(0, tab).split(" ");
        return { mode, blob, path: l.slice(tab + 1) };
      });
    };
    const before = await list(old);
    const after = await list(sha);
    const was = new Map(before.map((e) => [e.path, e.blob]));
    const odd = after.filter((e) => e.mode !== "100644" && e.mode !== "100755").map((e) => e.path);
    if (odd.length) return reject("SharedCopper can't accept this push:", ...odd.map((p) => `  ${p}: symlink or submodule, not a regular file.`), "Fix the files above, commit, and push again.");
    const changedEntries = after.filter((e) => was.get(e.path) !== e.blob);
    const now = new Set(after.map((e) => e.path));
    const removed = before.filter((e) => !now.has(e.path)).map((e) => e.path);
    const changed = new Map<string, Uint8Array>();
    if (changedEntries.length) {
      const out = (await git(["cat-file", "--batch"], { input: changedEntries.map((e) => `${e.blob}\n`).join("") })).stdout;
      let at = 0;
      let total = 0;
      for (const e of changedEntries) {
        const nl = out.indexOf(0x0a, at);
        const [blob, type, size] = out.subarray(at, nl).toString().split(" ");
        if (blob !== e.blob || type !== "blob") throw new Error(`cat-file: expected blob ${e.blob}, got ${blob} ${type}`);
        const n = Number(size);
        total += n;
        if (total > this.maxBytes) return reject(`SharedCopper can't accept this push: changed files total more than ${this.maxBytes >> 20} MB.`, "Remove or shrink large files, commit, and push again.");
        changed.set(e.path, new Uint8Array(out.subarray(nl + 1, nl + 1 + n)));
        at = nl + 1 + n + 1;
      }
    }

    const outcome = await this.source.importPush(ctx.project, {
      base: ctx.base.state,
      sha,
      author,
      changed,
      removed,
      oldPaths: before.map((e) => e.path),
      paths: after.map((e) => e.path),
    });
    if (outcome.ok) {
      ctx.accepted = { sha, state: outcome.state };
      this.commits.setPending(ctx.project, { sha, state: outcome.state, kind: "push", at: Date.now() });
      this.log(`git ${ctx.project}: push ${sha} by ${author} imported: ${JSON.stringify(outcome.state)}`);
    } else this.log(`git ${ctx.project}: push ${sha} by ${author} refused: ${outcome.lines.join(" | ")}`);
    return outcome;
  }

  /** One request through `git http-backend` (CGI), with @a extra in its environment. */
  private backend(req: IncomingMessage, res: ServerResponse, project: string, rest: string, query: URLSearchParams, extra: Record<string, string>) {
    const h = req.headers;
    const service = rest === "info/refs" ? query.get("service") : rest;
    const env: NodeJS.ProcessEnv = {
      ...baseEnv(),
      GIT_PROJECT_ROOT: this.paths(project).dir,
      GIT_HTTP_EXPORT_ALL: "1",
      PATH_INFO: `/repo.git/${rest}`,
      REQUEST_METHOD: req.method ?? "GET",
      QUERY_STRING: query.toString(),
      CONTENT_TYPE: String(h["content-type"] ?? ""),
      REMOTE_ADDR: req.socket.remoteAddress ?? "",
      ...(h["content-length"] !== undefined ? { CONTENT_LENGTH: String(h["content-length"]) } : {}),
      ...(h["content-encoding"] ? { HTTP_CONTENT_ENCODING: String(h["content-encoding"]) } : {}),
      ...(h["git-protocol"] ? { HTTP_GIT_PROTOCOL: String(h["git-protocol"]) } : {}),
      ...configEnv([
        ["http.receivepack", service === "git-receive-pack" ? "true" : "false"],
        ["core.hooksPath", HOOKS_DIR.split(sep).join("/")],
      ]),
      ...extra,
    };
    return new Promise<void>((done) => {
      const cgi = spawn(this.git, ["http-backend"], { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      const err: Buffer[] = [];
      cgi.stderr.on("data", (d: Buffer) => err.push(d));
      let head: Buffer = Buffer.alloc(0);
      let started = false;
      cgi.stdout.on("data", (d: Buffer) => {
        if (started) return void res.write(d);
        head = Buffer.concat([head, d]);
        const crlf = head.indexOf("\r\n\r\n");
        const lf = head.indexOf("\n\n");
        const end = crlf >= 0 && (lf < 0 || crlf < lf) ? crlf + 4 : lf >= 0 ? lf + 2 : -1;
        if (end < 0) return;
        let status = 200;
        const headers: Record<string, string> = {};
        for (const line of head.subarray(0, end).toString("latin1").split(/\r?\n/)) {
          const i = line.indexOf(":");
          if (i <= 0) continue;
          const k = line.slice(0, i).trim();
          const v = line.slice(i + 1).trim();
          if (k.toLowerCase() === "status") status = Number.parseInt(v, 10) || 500;
          else headers[k] = v;
        }
        started = true;
        res.writeHead(status, headers);
        if (end < head.length) res.write(head.subarray(end));
      });
      cgi.on("error", (e) => {
        this.log(`git ${project}: http-backend: ${e}`);
        if (!res.headersSent) text(res, 500, "git http-backend failed\n");
        else res.destroy();
        done();
      });
      cgi.on("close", (code) => {
        const msg = Buffer.concat(err).toString().trim();
        if (code || msg) this.log(`git ${project}: http-backend ${req.method} ${rest}: exit ${code}${msg ? `: ${msg}` : ""}`);
        if (!started) text(res, 500, `git http-backend failed: ${msg}\n`);
        else res.end();
        done();
      });
      // The request body, at most maxBytes
      let size = 0;
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > this.maxBytes) {
          req.unpipe(cgi.stdin);
          cgi.kill();
          if (!res.headersSent) text(res, 413, `the request is larger than ${this.maxBytes >> 20} MB\n`);
          return;
        }
      });
      cgi.stdin.on("error", () => {
        // http-backend stopped reading (an error it reports itself)
      });
      req.pipe(cgi.stdin);
    });
  }
}

function text(res: ServerResponse, status: number, body: string) {
  if (res.headersSent) return void res.end();
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}
