// SPDX-License-Identifier: AGPL-3.0-or-later
//
// SharedCopper as a git remote (B3b, Overleaf's git-bridge model; plans/parity.md B3,
// docs/design/collab-protocol.md "Git remote"): `git clone https://<host>/<org>/<repo>.git` gives the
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
//
// with the mapping in the metadata database (db.ts: git_commits, per repo and branch (the project's repo,
// GIT_BRANCH), one row per commit SharedCopper made or took, {sha, state, kind, at}, the truth about which
// commit is which state, master following it; git_push_pending), served by git's own `git http-backend` (the protocol, packs, protocol v2, gzip).
// The mapping belongs to its repository: a sync that finds no repository (a new project, or git/
// removed to make the commits again) forgets the project's mapping and starts from the upload. A sync before
// every ref advertisement makes the commits up to the live state (`git fast-import`, to a hidden
// staging ref, then the mapping, then master). A push runs receive-pack with SharedCopper's
// pre-receive hook (server/git-hooks/pre-receive -> git-hook.ts), which asks this process, over a
// private socket and with a per-push token, to check and import the pushed commit; only then does
// receive-pack move master to it. One lock per project covers syncs and receive-packs.
//
// Every sync also tags the named versions (makeTags, B3c), and syncMirror keeps the repository on
// GitHub or another git host (git-mirror.ts): the mirror's branches fetched into hidden refs
// (refs/sharedcopper/mirror/), master and the tags pushed as fast-forwards, the mirror's new commits
// imported as a push is (importCommit), a diverged mirror given master on a dated branch, never forced.
//
// B3d (plans/repo-model.md, Option C): the repository also keeps files outside the KiCad project
// (README.md, docs/, firmware/, ...: everything projects.ts isProjectPath says no to). repo.git is
// their only home: SharedCopper's commits are tree overlays of their parent (`from <parent>`, the
// project's paths written or deleted, every other path left as it is), a push or a mirror's commit
// that changes only such files is taken without an import (even while the project is being edited
// live: its state stays the one it builds on), and one that changes both imports the project's part.
// The receive-pack advertisement doesn't commit live edits, so such a push stays a fast-forward. A
// mirror whose new commits change only such files, while SharedCopper's change only the project, is
// merged (git merge-tree) instead of diverging. Each sync also keeps SharedCopper's section of README.md
// (git-readme.ts) up to date: in the tip commit SharedCopper makes, or, on a mirror sync, a commit of its
// own after a push or a mirror's commit changed it (not on a fetch: the pusher's next push
// would need a pull first; it comes with SharedCopper's next commit there). The section embeds and links
// SharedCopper's renders of the PCB and schematic and the board's 3D model (B3d-2, B3d-3,
// plans/pcb-3d-export-b3d3.md), which are on a branch of their own (git-readme.ts RENDERS_BRANCH: one commit
// with no parent, replaced when they change, so no history piles up), made at a mirror sync and pushed
// to the mirror forced (only that branch); SharedCopper's own server hides it (its clones don't need it).
// Every message SharedCopper writes says `[skip ci]` (git-plan.ts SKIP_CI): the files passing through
// can include the mirror's workflows, and SharedCopper's pushes start no CI.
//
// In the cloud design (plans/accounts-hosting-parts.md) the same bridge runs in the project's
// container; the mapping is a table in the project's Durable Object and repo.git packs in R2.

import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256, type BlobStore } from "./blobs.ts";
import type { MetaDb } from "./db.ts";
import { cacheHeaders } from "./http.ts";
import { COMMITTER, gitName, joinCommit, mergeCommit, otherFilesCommit, planCommits, readmeCommit, rendersCommit, sameState, type CommitKind, type CommitPlan, type GitState, type GitStep } from "./git-plan.ts";
import {
  detailsReadme,
  formatIndex,
  isGenerated,
  largeKey,
  MAX_FILE_BYTES,
  modelFileName,
  OLD_RENDER_DIR,
  parseIndex,
  README,
  readmeWith,
  type ReadmeInfo,
  RELEASES_PREFIX,
  RENDER_INDEX,
  RENDER_VERSION,
  RENDERS_REF,
  userPart,
  type CoarserModel,
  type RenderIndex,
  type RenderSummary,
} from "./git-readme.ts";
import type { RepoFiles } from "./models.ts";
import { isProjectPath } from "./projects.ts";

// ---- The seam

/** Serves a project's git repository over smart HTTP (`/<org>/<repo>.git/...`, the repo's project: repo-http.ts). */
export interface GitBridge {
  /** One request: @a rest is the path after `/<org>/<repo>.git/` (`info/refs`, `git-upload-pack`,
   *  `git-receive-pack`). A push asks @a authorize again just before it is imported (the pusher's access may have
   *  changed while it uploaded): a message refuses it. */
  handle(req: IncomingMessage, res: ServerResponse, project: string, rest: string, query: URLSearchParams, authorize?: () => Promise<string | null>): Promise<void>;
  /** The file at @a path in commit @a rev (a full ref name, `refs/heads/...` or `refs/tags/...`, or a commit
   *  id) of the project's repository, as git has it (the newest commit SharedCopper made or took: reading
   *  never commits live edits); null when there is no repository yet, no such commit, or no file there. */
  file(project: string, rev: string, path: string): Promise<{ sha: string; bytes: Buffer } | null>;
  /** A file of the project's renders (git-readme.ts): the latest (@a release null) or a release tag's; null: none. */
  renderFile(project: string, release: string | null, name: string): Promise<Uint8Array | null>;
  /** The files outside the KiCad project in the newest commit (none while there is no repository yet), by path. */
  otherFiles(project: string): Promise<OtherFile[]>;
  /** Add, replace, and delete files outside the project, as a commit by @a author on the newest one, and what became of
   *  each. Live edits wait for the next sync, as with a push of such files. Throws OtherFilesError for a path it can't
   *  have. @a dryRun: only check and say. */
  changeOtherFiles(project: string, change: OtherFilesChange, author: string | null, dryRun?: boolean): Promise<OtherFileChange[]>;
  /** Give project @a to the files outside the project that @a from has now, as one commit by @a author, named @a title. */
  copyOtherFiles(from: string, to: string, author: string | null, title: string): Promise<void>;
  close(): Promise<void>;
}

/** The id git gives a file's contents. */
const blobId = (data: Uint8Array) => createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");

/** The files outside the KiCad project at the commit drawn: what one has, and which there are in a folder ("chips/"). */
export type CommitFiles = RepoFiles & { list(folder: string): Promise<OtherFile[]> };

/** A file of a repository that isn't the KiCad project's (B3d). */
export interface OtherFile {
  path: string;
  bytes: number;
  /** git's id for its contents. */
  blob: string;
  /** Not a regular file: a symbolic link, or another repository (a submodule). */
  special?: "link" | "submodule";
}

export interface OtherFilesChange {
  write: Map<string, Uint8Array>;
  remove: string[];
}

/** What a change did to one of them. */
export interface OtherFileChange {
  path: string;
  action: "added" | "replaced" | "removed" | "unchanged";
  bytes: number;
}

/** Why files outside the project can't be changed as asked (a sentence for the person). */
export class OtherFilesError extends Error {
  readonly status = 400;
}

/** A ref of a project's repository (the branches and tags), as repo_refs keeps them for URL routing. */
export interface GitRef {
  refName: string;
  sha: string;
  kind: "branch" | "tag";
}

/** A commit SharedCopper made (from history) or took (a push), and the state it is. */
export interface GitCommitRecord {
  sha: string;
  state: GitState;
  /** render: SharedCopper's section of README.md brought up to date (B3d; the name is from when the renders
   *  were on master); merge: a push's or a mirror's commits merged with what changed here. */
  kind: CommitKind | "push" | "mirror" | "render" | "merge" | "files";
  /** ms since the epoch: the commit's time (made), or when it was pushed. */
  at: number;
}

/** Which commit is which state, per project (db.ts: git_commits; cloud: a Durable Object table). */
export interface GitCommitStore {
  last(project: string): GitCommitRecord | null;
  /** Every commit, oldest first. */
  list(project: string): GitCommitRecord[];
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
  /** The project's files (projects.ts isProjectPath) added or changed since the base commit, by path. */
  changed: Map<string, Uint8Array>;
  /** The project's files deleted since the base commit. */
  removed: string[];
  /** The project's paths in the base commit's tree and in the pushed tree. */
  oldPaths: string[];
  paths: string[];
  /** Other paths added, changed or deleted (README.md, docs/, ...): kept in git, never imported. */
  opaque: string[];
  /** Where it came from, for the import's source (`<via> <sha12>`): "git push", or a mirror's. */
  via: string;
}

/** A version's name (B1), for the tags. */
export interface GitName {
  doc: "schematic" | "board";
  seq: number;
  name: string;
  by: string;
  at: number;
}

/** (conflict: refused because the push and the project changed the same) */
export type PushOutcome = { ok: true; state: GitState; lines: string[] } | { ok: false; lines: string[]; conflict?: boolean };

/** Pictures and the 3D model of a state (git-readme.ts RENDER_FILES and MODEL_FILES names -> bytes), its summary,
 *  and what couldn't be made. */
export interface GitRenders {
  files: Map<string, Uint8Array>;
  summary: RenderSummary;
  /** Why a render is missing (RenderIndex.errors). */
  errors: string[];
  /** Why a 3D model file is missing (RenderIndex.modelErrors). */
  modelErrors: string[];
  /** A render is missing for a reason that may pass: draw them again on the next sync. */
  retry?: boolean;
  /** What each group of files was made from (RenderIndex.inputs). */
  inputs?: Record<string, string>;
  /** Model files made smaller to fit the file limit (RenderIndex.coarser). */
  coarser?: Record<string, CoarserModel>;
  /** The files kept from the previous renders rather than made again (for the log). */
  kept?: string[];
}

/** The renders branch's files, for render() to keep those whose inputs haven't changed. */
/** Renders drawn for a state (FileGitBridge.draw), before their index.json and README.md are added. */
interface Drawn {
  /** The files for git (those too large for it are in the store, listed in next.large). */
  files: Map<string, Uint8Array>;
  next: RenderIndex;
  retry: boolean;
  /** For the log. */
  said: string;
}

export interface PreviousRenders {
  /** Its index (null: none, or not one of ours). */
  index: RenderIndex | null;
  /** A file's bytes, or null when the branch doesn't have it. */
  file(name: string): Promise<Uint8Array | null>;
}

/** A project as the bridge sees it (git-source.ts ProjectGitSource). */
export interface GitProjectSource {
  has(project: string): boolean;
  /** Where the file backend keeps the project's repository (`<dir>/git`). */
  dir(project: string): string;
  /** The project's title (a new README.md's heading). */
  title(project: string): string;
  /** The PCB's and the schematic's renders of a state, from its files (@a tree, as tree() gives them, and @a other,
   *  the files outside the project in the commit drawn: B3d, the board's own 3D models), keeping @a previous ones
   *  whose inputs are the same. @a maxFileBytes is the largest file the renders branch takes: a model file for
   *  viewing is made to fit it. */
  render(project: string, state: GitState, tree: Map<string, Uint8Array>, other: CommitFiles, previous: PreviousRenders, maxFileBytes: number): Promise<GitRenders>;
  state(project: string): Promise<GitState>;
  /** The first commit (the upload) and its state. */
  initial(project: string): Promise<{ state: GitState; plan: CommitPlan }>;
  steps(project: string, from: GitState, to: GitState): Promise<GitStep[]>;
  /** The named versions of both documents. */
  names(project: string): Promise<GitName[]>;
  /** The 3D models among the project's files at a state: any other model in the repository is a file outside the
   *  project (projects.ts isProjectPath). */
  models(project: string, state: GitState): Set<string>;
  /** The project's files at a state, by path. Throws GitError when they can't be made. */
  tree(project: string, state: GitState): Promise<Map<string, Uint8Array>>;
  /** Check a push against the live state and import it, the check and the import together (nothing
   *  can change in between). What changed since the push's base stays, or is a conflict that refuses it. */
  importPush(project: string, push: PushInput): Promise<PushOutcome>;
  /** The import that made @a state: the project's state right before it, when, by whom, and from what. */
  importOf(project: string, state: GitState): { before: GitState; at: number; author: string; source: string | null } | null;
}

/** A failure the git client should show (as "remote error: ..."). */
export class GitError extends Error {}

// ---- The backends

/** The branch the bridge serves (refs/heads/master), the one SharedCopper's live edits are on. The
 *  mapping is kept per repo and branch (plans/repo-model.md: live branches later). */
export const GIT_BRANCH = "master";

/** The mapping in the metadata database: per repo and branch, the project's repo (one project per repo
 *  today: the bridge's unit is the project). */
export class DbGitCommitStore implements GitCommitStore {
  private readonly db: MetaDb;

  constructor(db: MetaDb) {
    this.db = db;
  }

  private repo(project: string) {
    const r = this.db.projectRepo(project);
    if (!r) throw new Error(`no project ${project}`);
    return r;
  }

  last(project: string) {
    return this.db.lastCommit(this.repo(project), GIT_BRANCH);
  }

  list(project: string) {
    return this.db.commits(this.repo(project), GIT_BRANCH);
  }

  append(project: string, r: GitCommitRecord) {
    this.db.appendCommit(this.repo(project), GIT_BRANCH, r);
  }

  clear(project: string) {
    this.db.clearCommits(this.repo(project), GIT_BRANCH);
  }

  pending(project: string) {
    return this.db.pendingPush(this.repo(project), GIT_BRANCH);
  }

  setPending(project: string, r: GitCommitRecord | null) {
    this.db.setPendingPush(this.repo(project), GIT_BRANCH, r);
  }
}

const ZERO = "0".repeat(40);
const HOOKS_DIR = fileURLToPath(new URL("../git-hooks", import.meta.url));
const HOOK_SCRIPT = fileURLToPath(new URL("./git-hook.ts", import.meta.url));
const SERVICES = new Set(["git-upload-pack", "git-receive-pack"]);
/** git's own settings for every SharedCopper repository (a key listed twice has both values, in order), made so
 *  in a repository from before a change (FileGitBridge.configure). */
const REPO_CONFIG: [string, string][] = [
  ["receive.denyNonFastForwards", "true"],
  ["receive.denyDeletes", "true"],
  ["receive.fsckObjects", "true"],
  // SharedCopper's refs hidden: staging, the mirror's branches, and the renders branch (for mirrors only)
  ["transfer.hideRefs", "refs/sharedcopper"],
  ["transfer.hideRefs", RENDERS_REF],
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

/** A version's name as a tag name: what git forbids in a ref name becomes "-" ("Rev A" -> "Rev-A"). */
export function tagName(name: string) {
  let t = name
    .normalize("NFC")
    .replace(/[\s~^:?*[\\/\x00-\x1f\x7f]+/g, "-")
    .replace(/@\{/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/-{2,}/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  if (t === "@") t = "";
  if (t.endsWith(".lock")) t = `${t.slice(0, -5)}-lock`;
  return t.slice(0, 100).replace(/[-.]+$/, "");
}

interface Run {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/** Git's version; throws when git is missing or older than SharedCopper needs (2.38: `merge-tree --write-tree`). */
export async function checkGit(git = "git") {
  let r: Run;
  try {
    r = await run(git, ["version"]);
  } catch (e) {
    throw new Error(`the git remote needs git 2.38 or later on the PATH: ${(e as Error).message}`);
  }
  const m = /git version (\d+)\.(\d+)/.exec(r.stdout.toString());
  if (!m || Number(m[1]) < 2 || (Number(m[1]) === 2 && Number(m[2]) < 38)) throw new Error(`the git remote needs git 2.38 or later (found ${r.stdout.toString().trim() || "none"})`);
  return r.stdout.toString().trim();
}

/** Run a command to completion; stdin from @a input. */
export function run(cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; input?: Buffer | string; cwd?: string; timeoutMs?: number } = {}): Promise<Run> {
  return new Promise((ok, fail) => {
    const p = spawn(cmd, args, { env: opts.env ?? process.env, cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, ...(opts.timeoutMs ? { timeout: opts.timeoutMs } : {}) });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => out.push(d));
    p.stderr.on("data", (d: Buffer) => err.push(d));
    p.on("error", fail);
    p.on("close", (code, signal) =>
      ok({ code: code ?? -1, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString() + (signal && opts.timeoutMs ? `
(stopped after ${Math.round(opts.timeoutMs / 1000)} s)` : "") }),
    );
    p.stdin.on("error", () => {
      // the process exited before reading all of it: its exit code says why
    });
    p.stdin.end(opts.input ?? "");
  });
}

/** git's words for an address that sends it on, where it doesn't follow (git-fetch.ts reach()). */
export const MOVED = /redirect|returned error: 30\d/i;
/** Settings passed to one git process (GIT_CONFIG_COUNT, git 2.31+). */
export function configEnv(settings: [string, string][]) {
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(settings.length) };
  settings.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  return env;
}

/** The environment for git processes: this one's, without any repository it may point at. */
export function baseEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG_COUNT|CONFIG_KEY_|CONFIG_VALUE_|CONFIG_PARAMETERS|NAMESPACE|QUARANTINE_PATH|PROTOCOL|ASKPASS)|SSH_ASKPASS)/.test(k)) delete env[k];
  return env;
}

/** A mirror's remote for one sync (git-mirror.ts GitMirror.remote()). */
export interface MirrorRemote {
  /** https:// (http:// only to this computer, in tests: git-mirror.ts checks). */
  url: string;
  username: string;
  password: string;
  /** The mirror's branch that follows master. */
  branch: string;
  /** For logs and messages, e.g. "github.com/owner/repo". */
  label: string;
  /** More of git's settings: what keeps it at an address that a user gave (git-fetch.ts reach()). */
  config?: [string, string][];
}

/** What a mirror sync did. */
export interface MirrorOutcome {
  /** pushed: master went to the mirror's branch; up-to-date: nothing to push; imported: the mirror's
   *  new commits came in (and SharedCopper's newer ones, if any, went to its branch); merged: both
   *  sides had new commits, the mirror's changing only files outside the project, and a merge of the
   *  two went to its branch; diverged: master went to `branch`; blocked: the mirror is ahead, with
   *  commits that can't be imported (`lines` say why). */
  result: "pushed" | "up-to-date" | "imported" | "merged" | "diverged" | "blocked";
  /** SharedCopper's master after the sync. */
  ours: string;
  /** The mirror's branch before the sync (null: it had none). */
  theirs: string | null;
  /** diverged: the branch that has SharedCopper's master. */
  branch: string | null;
  lines: string[];
  tags: { pushed: string[]; refused: string[] };
  /** A render is missing for a reason that may pass: sync again soon (git-mirror.ts). */
  retry: boolean;
}

/** Where a fetch puts the mirror's branches: hidden like the staging ref (transfer.hideRefs). */
const MIRROR_REFS = "refs/sharedcopper/mirror/";
/** The longest a fetch or push may take. */
const MIRROR_TIMEOUT_MS = 10 * 60_000;

/** git's environment for a mirror's fetch and push: the credentials as a header for that origin only
 *  (never in the URL or argv), no credential helpers or prompts, https (and http) only, objects checked. */
function mirrorEnv(remote: MirrorRemote): NodeJS.ProcessEnv {
  const origin = new URL(remote.url).origin;
  const basic = Buffer.from(`${remote.username}:${remote.password}`).toString("base64");
  return {
    ...baseEnv(),
    GIT_TERMINAL_PROMPT: "0",
    ...configEnv([
      ["credential.helper", ""],
      [`http.${origin}/.extraHeader`, `Authorization: Basic ${basic}`],
      ["protocol.allow", "never"],
      ["protocol.https.allow", "always"],
      ["protocol.http.allow", "always"],
      ["transfer.fsckObjects", "true"],
      ["http.lowSpeedLimit", "1000"],
      ["http.lowSpeedTime", "60"],
      ...(remote.config ?? []),
    ]),
  };
}

/** @a text without the remote's secret (git may echo a header or URL in an error). */
function scrubSecret(text: string, remote: MirrorRemote) {
  const basic = Buffer.from(`${remote.username}:${remote.password}`).toString("base64");
  let out = text;
  for (const s of [remote.password, basic]) if (s) out = out.split(s).join("***");
  return out;
}

/** git's error output as one line, without its "fatal:"/"error:"/"remote:" prefixes. */
const gitReason = (stderr: string) =>
  stderr
    .split(/\r?\n/)
    .map((l) => l.replace(/^(fatal|error|remote|hint): */i, "").trim())
    .filter(Boolean)
    .join(" ");

/** YYYY-MM-DD in US Pacific time (the dated branch of a diverged mirror). */
export const pacificDate = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

interface PushContext {
  project: string;
  repo: string;
  base: GitCommitRecord | null;
  accepted: { sha: string; state: GitState } | null;
  /** May the pusher still push? A message refuses (GitBridge.handle). */
  authorize?: () => Promise<string | null>;
}

/** A tree entry (`git ls-tree -r`). */
interface TreeEntry {
  path: string;
  mode: string;
  blob: string;
}

/** A change in a commit fast-import makes: a file's bytes, an existing object, or a deletion. */
type FiOp = { path: string; data: Uint8Array; mode?: string } | { path: string; blob: string; mode: string } | { path: string; delete: true };

/** A commit for fast-import: on @a from (a commit; null: the first one, or the previous one in the
 *  same run), its changes made when it is written (a project's files are big: one at a time). */
interface FiCommit {
  plan: CommitPlan;
  /** Its second parent, for a merge. */
  merge?: string;
  kind: GitCommitRecord["kind"];
  ops: () => Promise<FiOp[]>;
}

const utf8 = new TextEncoder();

/** SharedCopper's own files on master (a repository from before the renders branch has some): never listed. */
const HIDDEN = /^\.sharedcopper\//;

export class FileGitBridge implements GitBridge {
  private readonly source: GitProjectSource;
  private readonly commits: GitCommitStore;
  private readonly maxBytes: number;
  private readonly log: (msg: string) => void;
  private readonly git: string;
  /** The project's page (PUBLIC_URL and its /<org>/<repo> path), for README.md's link to it; null: no link. */
  private readonly projectUrl: ((project: string) => Promise<string | null>) | null;
  /** Told the repository's branches and tags after every change to them (repo_refs: URL routing reads them). */
  private readonly onRefs: ((project: string, refs: GitRef[]) => Promise<void>) | null;
  /** The server's public origin (PUBLIC_URL), for README.md's link to the project; null: no link. */
  private readonly publicUrl: string | null;
  /** Where render files too large for git go (git-readme.ts largeKey); null: they're left out. */
  private readonly blobs: BlobStore | null;
  /** The largest render file the renders branch takes (MAX_FILE_BYTES; a test sets less). */
  private readonly maxFileBytes: number;
  private readonly locks = new Map<string, Promise<unknown>>();
  /** When each project's repository last dropped replaced renders (ms since the epoch; pruneEveryMs). */
  private readonly pruned = new Map<string, number>();
  /** Replaced renders are dropped at most this often, once older than pruneExpire (git's `--prune=<date>`: a
   *  fetch still sending them keeps working). */
  private readonly pruneEveryMs: number;
  private readonly pruneExpire: string;
  /** One mirror sync at a time per project (its network steps run outside `locks`). */
  private readonly mirrorLocks = new Map<string, Promise<unknown>>();
  private readonly pushes = new Map<string, PushContext>();
  /** Repositories whose settings are REPO_CONFIG's (checked once per process). */
  private readonly configured = new Set<string>();
  private readonly socket: string;
  private readonly hookServer: Server;
  private readonly listening: Promise<void>;

  constructor(opts: {
    source: GitProjectSource;
    commits: GitCommitStore;
    maxBytes: number;
    projectUrl?: ((project: string) => Promise<string | null>) | null;
    onRefs?: ((project: string, refs: GitRef[]) => Promise<void>) | null;
    publicUrl?: string | null;
    /** The server's store, for render files too large for git (none: they're left out, with why). */
    blobs?: BlobStore | null;
    /** Default MAX_FILE_BYTES. */
    maxFileBytes?: number;
    log?: (msg: string) => void;
    git?: string;
    /** Default a day. */
    pruneEveryMs?: number;
    /** Default "1.day.ago". */
    pruneExpire?: string;
  }) {
    this.source = opts.source;
    this.pruneEveryMs = opts.pruneEveryMs ?? 24 * 3600_000;
    this.pruneExpire = opts.pruneExpire ?? "1.day.ago";
    this.commits = opts.commits;
    this.maxBytes = opts.maxBytes;
    this.projectUrl = opts.projectUrl ?? null;
    this.onRefs = opts.onRefs ?? null;
    this.publicUrl = opts.publicUrl?.replace(/\/+$/, "") || null;
    this.blobs = opts.blobs ?? null;
    this.maxFileBytes = opts.maxFileBytes ?? MAX_FILE_BYTES;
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
  private async locked<T>(project: string, f: () => Promise<T>, locks = this.locks): Promise<T> {
    const prev = locks.get(project) ?? Promise.resolve();
    const next = prev.then(f, f);
    const tail = next.catch(() => undefined);
    locks.set(project, tail);
    try {
      return await next;
    } finally {
      if (locks.get(project) === tail) locks.delete(project);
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

  private async ref(repo: string, name = "refs/heads/master") {
    const r = await this.inRepo(repo, ["rev-parse", "--verify", "--quiet", `${name}^{commit}`], { ok: [0, 1] });
    return r.code === 0 ? r.stdout.toString().trim() : null;
  }

  private async isAncestor(repo: string, a: string, b: string) {
    return (await this.inRepo(repo, ["merge-base", "--is-ancestor", a, b], { ok: [0, 1] })).code === 0;
  }

  /** The project's repository, made when there is none: then the mapping (commits of a repository
   *  that is gone) is forgotten, and the commits are made again from the upload. */
  private async ensureRepo(project: string, repo: string) {
    if (existsSync(join(repo, "HEAD"))) return this.configure(project, repo);
    if (this.commits.last(project) || this.commits.pending(project)) {
      this.log(`git ${project}: no repository, but a mapping of its commits: forgotten (its commits are made again from the history)`);
      this.commits.clear(project);
    }
    mkdirSync(repo, { recursive: true });
    const r = await run(this.git, ["init", "--quiet", "--bare", "--initial-branch=master", repo], { env: baseEnv() });
    if (r.code) throw new Error(`git init ${repo}: ${r.stderr.trim()}`);
    for (const [k, v] of REPO_CONFIG) await this.inRepo(repo, ["config", "--add", k, v]);
    this.configured.add(repo);
  }

  /** A repository made before REPO_CONFIG changed: its settings made REPO_CONFIG's (once per process). */
  private async configure(project: string, repo: string) {
    if (this.configured.has(repo)) return;
    for (const key of new Set(REPO_CONFIG.map(([k]) => k))) {
      const want = REPO_CONFIG.filter(([k]) => k === key).map(([, v]) => v);
      const r = await this.inRepo(repo, ["config", "--get-all", key], { ok: [0, 1] });
      const have = r.code ? [] : r.stdout.toString("utf8").split("\n").filter(Boolean);
      if (have.join("\n") === want.join("\n")) continue;
      await this.inRepo(repo, ["config", "--unset-all", key], { ok: [0, 5] });
      for (const v of want) await this.inRepo(repo, ["config", "--add", key, v]);
      this.log(`git ${project}: ${key} was ${JSON.stringify(have)}, now ${JSON.stringify(want)}`);
    }
    this.configured.add(repo);
  }

  /** The repository, a settled pending push, and master where the mapping says (a crash between the
   *  two writes). */
  private async prepare(project: string, repo: string) {
    await this.ensureRepo(project, repo);
    await this.settlePending(project, repo);
    const last = this.commits.last(project);
    const ref = await this.ref(repo);
    if (last && ref !== last.sha) {
      this.log(`git ${project}: master was ${ref ?? "missing"}, the mapping's newest commit is ${last.sha}: master moved there`);
      await this.inRepo(repo, ["update-ref", "refs/heads/master", last.sha]);
    }
    return last;
  }

  /**
   * Make the commits from the newest one the mapping has up to the live state (none if it is that
   * state), each an overlay of its parent (only the project's paths change), the last with README.md's
   * section for its state; or, with @a readmeCommit (a mirror sync), when the live state has its
   * commit already, one bringing README.md up to date if it isn't (after a push or a mirror's commit).
   * Then point master at the newest. @a live false: only the first commit (the upload) when there is
   * none, the live edits left for the next sync (a push's advertisement: B3d). Holds the project's lock
   * (the caller takes it).
   */
  private async sync(project: string, opts: { live?: boolean; readmeCommit?: boolean } = {}): Promise<GitCommitRecord> {
    const p = this.paths(project);
    const last = await this.prepare(project, p.repo);
    if (last && opts.live === false) return last;
    const live = await this.source.state(project);
    const t0 = performance.now();

    const plans: CommitPlan[] = [];
    if (!last) {
      const first = await this.source.initial(project);
      plans.push(first.plan);
      if (!sameState(first.state, live)) plans.push(...planCommits(await this.source.steps(project, first.state, live)));
    } else if (!sameState(last.state, live)) {
      plans.push(...planCommits(await this.source.steps(project, last.state, live)));
      if (!plans.length) throw new Error(`git ${project}: the state moved (${JSON.stringify(last.state)} -> ${JSON.stringify(live)}) without a version or import in between`);
    }

    const commits: FiCommit[] = [];
    if (plans.length) {
      const files = await this.projectOps(project, p.repo, last);
      plans.forEach((plan, i) =>
        commits.push({
          plan,
          kind: plan.kind,
          ops: async () => [...(await files(plan.state)), ...(i === plans.length - 1 ? await this.readmeOps(project, p.repo, last?.sha ?? null, plan.state) : [])],
        }),
      );
    } else if (last && opts.readmeCommit) {
      const ops = await this.readmeOps(project, p.repo, last.sha, last.state);
      if (ops.length) commits.push({ plan: readmeCommit(last.state, last.at), kind: "render", ops: async () => ops });
    }
    if (!commits.length) {
      await this.makeTags(project, p.repo);
      await this.publishRefs(project, p.repo);
      return last!;
    }

    // The commits through fast-import to the hidden staging ref; the mapping first (the truth), then master
    const shas = await this.fastImport(p.repo, p.dir, last?.sha ?? null, commits);
    commits.forEach((c, i) => this.commits.append(project, { sha: shas[i], state: c.plan.state, kind: c.kind, at: c.plan.at }));
    const tip = this.commits.last(project)!;
    await this.inRepo(p.repo, ["update-ref", "refs/heads/master", tip.sha, last?.sha ?? ZERO]);
    await this.inRepo(p.repo, ["update-ref", "-d", "refs/sharedcopper/staging"]);
    await this.inRepo(p.repo, ["gc", "--auto", "--quiet"]);
    this.log(`git ${project}: ${commits.length} commit(s) up to ${JSON.stringify(live)}${plans.length ? "" : " (README)"} in ${(performance.now() - t0).toFixed(0)} ms, master ${tip.sha}`);
    await this.makeTags(project, p.repo);
    await this.publishRefs(project, p.repo);
    return tip;
  }

  /** The project's files at a state, as a commit's changes on the one before: @a last, then each one asked for. */
  private async projectOps(project: string, repo: string, last: GitCommitRecord | null): Promise<(state: GitState) => Promise<FiOp[]>> {
    // The project's paths in the parent: the ones a commit that no longer has them deletes
    let had = new Set(last ? (await this.lsTree(repo, last.sha)).map((e) => e.path).filter(this.projectPaths(project, last.state)) : []);
    return async (state) => {
      const tree = await this.source.tree(project, state);
      const ops: FiOp[] = [...had].filter((path) => !tree.has(path)).sort().map((path) => ({ path, delete: true as const }));
      for (const path of [...tree.keys()].sort()) ops.push({ path, data: tree.get(path)! });
      had = new Set(tree.keys());
      return ops;
    };
  }

  /**
   * Commit @a r.sha is imported (a push's, or a mirror's; @a r.state is the project's state since): the mapping gets it, then
   * master. When the project had changes that the commit doesn't have, those are commits first, as sync() makes them, and a
   * merge of the two follows, so that everything stays a fast-forward for whoever has the commit. Holds the project's lock
   * (the caller takes it).
   */
  private async land(project: string, repo: string, r: GitCommitRecord): Promise<GitCommitRecord> {
    const last = this.commits.last(project)!;
    const made = sameState(r.state, last.state) ? null : this.source.importOf(project, r.state);
    const before = made?.before ?? last.state;
    const onto = await this.ref(repo);
    if (sameState(before, last.state) && (await this.isAncestor(repo, last.sha, r.sha))) {
      // The mapping first (the truth), then master
      this.commits.append(project, r);
      if (onto !== r.sha) await this.inRepo(repo, ["update-ref", "refs/heads/master", r.sha, ...(onto ? [onto] : [])]);
      return r;
    }
    const merged = await this.mergeTree(project, repo, last, r.sha);
    if (!merged) throw new Error(`git ${project}: ${r.sha} doesn't merge with ${last.sha} outside the project`);
    const files = await this.projectOps(project, repo, last);
    const plans = sameState(before, last.state) ? [] : planCommits(await this.source.steps(project, last.state, before));
    const commits: FiCommit[] = plans.map((plan) => ({ plan, kind: plan.kind, ops: () => files(plan.state) }));
    const [was, now] = [new Map((await this.lsTree(repo, last.sha)).map((e) => [e.path, e])), await this.lsTree(repo, merged.tree)];
    const mine = [this.projectPaths(project, last.state), this.projectPaths(project, r.state)];
    const other = (path: string) => !mine.some((is) => is(path));
    const kept = new Set(now.map((e) => e.path));
    commits.push({
      plan: joinCommit(r.state, made?.at ?? r.at, made ? `${made.source ?? r.sha.slice(0, 12)} by ${made.author}` : r.sha.slice(0, 12)),
      kind: "merge",
      merge: r.sha,
      ops: async () => [
        ...(await files(r.state)),
        ...[...was.keys()].filter((path) => other(path) && !kept.has(path)).map((path) => ({ path, delete: true as const })),
        ...now.filter((e) => other(e.path) && (was.get(e.path)?.blob !== e.blob || was.get(e.path)?.mode !== e.mode)),
      ],
    });
    const shas = await this.fastImport(repo, this.paths(project).dir, last.sha, commits);
    commits.forEach((c, i) => this.commits.append(project, { sha: shas[i], state: c.plan.state, kind: c.kind, at: c.plan.at }));
    const tip = this.commits.last(project)!;
    await this.inRepo(repo, ["update-ref", "refs/heads/master", tip.sha, ...(onto ? [onto] : [])]);
    await this.inRepo(repo, ["update-ref", "-d", "refs/sharedcopper/staging"]);
    this.log(`git ${project}: ${r.sha} merged with ${plans.length} commit(s) of changes here${merged.settled.length ? `; conflicts settled: ${merged.settled.join(", ")}` : ""}, master ${tip.sha}`);
    return tip;
  }

  /** The repository's branches and tags to onRefs (a tag as the commit it names), but SharedCopper's hidden ones. */
  private async publishRefs(project: string, repo: string) {
    if (!this.onRefs) return;
    const r = await this.inRepo(repo, ["for-each-ref", "--format=%(objectname) %(*objectname) %(refname)", "refs/heads", "refs/tags"]);
    const refs: GitRef[] = [];
    for (const line of r.stdout.toString().split("\n")) {
      const m = /^([0-9a-f]+) ([0-9a-f]*) (refs\/(heads|tags)\/.+)$/.exec(line.trim());
      // (Not the renders branch: hidden from clones too, transfer.hideRefs)
      if (m && m[3] !== RENDERS_REF) refs.push({ refName: m[3], sha: m[2] || m[1], kind: m[4] === "heads" ? "branch" : "tag" });
    }
    await this.onRefs(project, refs);
  }

  /** Is a path one of the project's files, in a commit of @a state? */
  private projectPaths(project: string, state: GitState): (path: string) => boolean {
    const models = this.source.models(project, state);
    return (path) => isProjectPath(path) || models.has(path);
  }

  async file(project: string, rev: string, path: string): Promise<{ sha: string; bytes: Buffer } | null> {
    // (Only refs SharedCopper listed and commit ids reach here: never an option)
    if (!/^(refs\/(heads|tags)\/[^:]+|[0-9a-f]{7,64})$/.test(rev)) throw new Error(`not a ref or commit id: ${rev}`);
    const { repo } = this.paths(project);
    if (!existsSync(join(repo, "HEAD"))) return null;
    const sha = await this.blobAt(repo, rev, path);
    return sha ? { sha, bytes: await this.readBlob(repo, sha, path) } : null;
  }

  async otherFiles(project: string): Promise<OtherFile[]> {
    const { repo } = this.paths(project);
    const last = this.commits.last(project);
    if (!last || !existsSync(join(repo, "HEAD"))) return [];
    return this.othersIn(repo, last.sha, this.projectPaths(project, last.state));
  }

  /** The files of @a commit that aren't @a ours: all, or those in @a folder ("chips/"). */
  private async othersIn(repo: string, commit: string, ours: (path: string) => boolean, folder?: string): Promise<OtherFile[]> {
    const out = (await this.inRepo(repo, ["ls-tree", "-r", "-l", "-z", "--full-tree", commit, ...(folder ? ["--", folder] : [])])).stdout.toString("utf8");
    const files: OtherFile[] = [];
    for (const line of out.split("\0")) {
      const m = /^(\d+) \w+ ([0-9a-f]+) +(\d+|-)\t([^]*)$/.exec(line);
      if (!m || ours(m[4]) || HIDDEN.test(m[4])) continue;
      const special = m[1] === "120000" ? "link" : m[1] === "160000" ? "submodule" : null;
      files.push({ path: m[4], bytes: Number(m[3]) || 0, blob: m[2], ...(special ? { special } : {}) });
    }
    return files;
  }

  changeOtherFiles(project: string, change: OtherFilesChange, author: string | null, dryRun = false): Promise<OtherFileChange[]> {
    return this.locked(project, async () => {
      const last = await this.sync(project, { live: false });
      const { repo, dir } = this.paths(project);
      const ours = this.projectPaths(project, last.state);
      const have = new Map((await this.lsTree(repo, last.sha)).map((e) => [e.path, e]));
      const removed = new Set(change.remove);
      for (const path of removed) {
        if (!have.has(path)) throw new OtherFilesError(`${path} isn't in the repository anymore`);
        if (ours(path)) throw new OtherFilesError(`${path} belongs to the KiCad project`);
      }
      // What will be there: a file can't share its path with a folder, or git would drop the folder's files
      const left = new Set([...have.keys()].filter((p) => !removed.has(p)));
      const folders = new Set<string>();
      for (const p of [...left, ...change.write.keys()]) for (let at = p.lastIndexOf("/"); at > 0; at = p.lastIndexOf("/", at - 1)) folders.add(p.slice(0, at));
      const ops: FiOp[] = [...removed].map((path) => ({ path, delete: true as const }));
      const done: OtherFileChange[] = [...removed].map((path) => ({ path, action: "removed", bytes: 0 }));
      for (const [path, data] of [...change.write].sort(([a], [b]) => (a < b ? -1 : 1))) {
        if (ours(path)) throw new OtherFilesError(`${path} belongs to the KiCad project`);
        if (path.split("/").some((s) => /^\.git$/i.test(s)) || HIDDEN.test(path)) throw new OtherFilesError(`${path} can't be added: git or SharedCopper keeps its own files there`);
        if (folders.has(path)) throw new OtherFilesError(`${path} can't be added: a folder has that name`);
        for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1))
          if (left.has(path.slice(0, at)) || change.write.has(path.slice(0, at))) throw new OtherFilesError(`${path} can't be added: ${path.slice(0, at)} is a file, not a folder`);
        // (A script stays executable)
        const old = have.get(path);
        const action = !old ? "added" : old.blob !== blobId(data) ? "replaced" : "unchanged";
        done.push({ path, action, bytes: data.length });
        if (action !== "unchanged") ops.push({ path, data, ...(old?.mode === "100755" ? { mode: old.mode } : {}) });
      }
      if (dryRun || !ops.length) return done;
      const verbs = { added: "Added", replaced: "Replaced", removed: "Deleted" };
      const changes = done.flatMap((c) => (c.action === "unchanged" ? [] : [[verbs[c.action], c.path] as const]));
      await this.commitOn(project, repo, dir, last, otherFilesCommit(last.state, Date.now(), author, changes), ops);
      return done;
    });
  }

  async copyOtherFiles(from: string, to: string, author: string | null, title: string): Promise<void> {
    const source = this.commits.last(from);
    const src = this.paths(from).repo;
    if (!source || !existsSync(join(src, "HEAD"))) return;
    const ours = this.projectPaths(from, source.state);
    const files = (await this.lsTree(src, source.sha)).filter((e) => !ours(e.path) && !HIDDEN.test(e.path));
    if (!files.length) return;
    await this.locked(to, async () => {
      const last = await this.sync(to, { live: false });
      const { repo, dir } = this.paths(to);
      // The files' contents, as one pack in the new repository (never through this process: they can be large)
      const blobs = [...new Set(files.filter((e) => e.mode !== "160000").map((e) => e.blob))];
      if (blobs.length) await this.inRepo(src, ["pack-objects", "--quiet", join(repo, "objects/pack/pack")], { input: `${blobs.join("\n")}\n` });
      const ops: FiOp[] = files.map((e) => ({ path: e.path, blob: e.blob, mode: e.mode }));
      // README.md with this project's section in place of the other's
      const rm = ops.findIndex((op) => op.path === README && /^100/.test((op as TreeEntry).mode));
      if (rm >= 0) {
        const text = (await this.inRepo(repo, ["cat-file", "blob", files[rm].blob])).stdout.toString("utf8");
        const mine = readmeWith(text, await this.readmeInfo(to, last.state));
        if (mine !== null) ops[rm] = { path: README, data: utf8.encode(mine) };
      }
      await this.commitOn(to, repo, dir, last, otherFilesCommit(last.state, Date.now(), author, [], title), ops);
    });
  }

  /** One commit of files outside the project on @a last, the newest (the caller holds the project's lock). */
  private async commitOn(project: string, repo: string, dir: string, last: GitCommitRecord, plan: CommitPlan, ops: FiOp[]) {
    const [sha] = await this.fastImport(repo, dir, last.sha, [{ plan, kind: "files", ops: async () => ops }]);
    this.commits.append(project, { sha, state: last.state, kind: "files", at: plan.at });
    await this.inRepo(repo, ["update-ref", "refs/heads/master", sha, last.sha]);
    await this.inRepo(repo, ["update-ref", "-d", "refs/sharedcopper/staging"]);
    await this.publishRefs(project, repo);
    this.log(`git ${project}: ${ops.length} file(s) outside the project changed, master ${sha}`);
  }

  /** The blob at @a path in @a rev (a ref or commit id), or null when it has none there (or not a file). */
  private async blobAt(repo: string, rev: string, path: string): Promise<string | null> {
    const obj = await this.inRepo(repo, ["rev-parse", "--verify", "--quiet", `${rev}:${path}`], { ok: [0, 1, 128] });
    if (obj.code) return null;
    const sha = obj.stdout.toString().trim();
    return (await this.inRepo(repo, ["cat-file", "-t", sha])).stdout.toString().trim() === "blob" ? sha : null;
  }

  /** A blob's bytes (@a path, for the error); throws (413) when it is over maxBytes. */
  private async readBlob(repo: string, sha: string, path: string): Promise<Buffer> {
    const size = Number((await this.inRepo(repo, ["cat-file", "-s", sha])).stdout.toString().trim());
    if (size > this.maxBytes) throw Object.assign(new Error(`${path} is larger than ${this.maxBytes >> 20} MB`), { status: 413 });
    return (await this.inRepo(repo, ["cat-file", "blob", sha])).stdout;
  }

  /** What @a commit has at @a path: a file's blob, or (ending in "/") a folder's tree. Null: nothing. */
  private async otherAt(repo: string, commit: string, path: string): Promise<string | null> {
    if (!path.endsWith("/")) return this.blobAt(repo, commit, path);
    const entry = (await this.inRepo(repo, ["ls-tree", "-z", "--full-tree", commit, "--", path.slice(0, -1)])).stdout.toString("utf8");
    return /^\d+ tree ([0-9a-f]+)\t/.exec(entry)?.[1] ?? null;
  }

  /** Whether @a commit has each of @a files (RenderIndex.otherFiles: path -> id, null for none) as they were. */
  private async sameOtherFiles(repo: string, commit: string, files: Record<string, string | null> | undefined) {
    for (const [path, id] of Object.entries(files ?? {})) if ((await this.otherAt(repo, commit, path)) !== id) return false;
    return true;
  }

  /** Every file of a commit (`git ls-tree -r`; @a paths: only these, @a env: a push's quarantine). */
  private async lsTree(repo: string, commit: string, paths: string[] = [], env?: NodeJS.ProcessEnv): Promise<TreeEntry[]> {
    const out = (await this.inRepo(repo, ["ls-tree", "-r", "-z", "--full-tree", commit, ...(paths.length ? ["--", ...paths] : [])], { env })).stdout.toString("utf8");
    return out
      .split("\0")
      .filter(Boolean)
      .map((l) => {
        const tab = l.indexOf("\t");
        const [mode, , blob] = l.slice(0, tab).split(" ");
        return { mode, blob, path: l.slice(tab + 1) };
      });
  }

  /** Write @a commits with `git fast-import` to the hidden staging ref, the first on @a from (null: a
   *  root commit), each on the one before; their SHAs. */
  private async fastImport(repo: string, dir: string, from: string | null, commits: FiCommit[]): Promise<string[]> {
    const marks = join(dir, "marks.tmp");
    rmSync(marks, { force: true });
    const fi = spawn(this.git, ["--git-dir", repo, "fast-import", "--quiet", "--done", `--export-marks=${marks}`], { env: baseEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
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
      for (let i = 0; i < commits.length; i++) {
        const { plan } = commits[i];
        const ops = await commits[i].ops();
        const secs = Math.floor(plan.at / 1000);
        await write(`commit refs/sharedcopper/staging\nmark :${i + 1}\nauthor ${plan.author} <> ${secs} +0000\ncommitter ${COMMITTER} <> ${secs} +0000\n`);
        await data(Buffer.from(plan.message, "utf8"));
        if (i > 0) await write(`from :${i}\n`);
        else if (from) await write(`from ${from}\n`);
        if (commits[i].merge) await write(`merge ${commits[i].merge}\n`);
        // An overlay of the parent: only these paths change
        for (const op of ops) {
          if ("delete" in op) await write(`D ${quotePath(op.path)}\n`);
          else if ("blob" in op) await write(`M ${op.mode} ${op.blob} ${quotePath(op.path)}\n`);
          else {
            await write(`M ${op.mode ?? "100644"} inline ${quotePath(op.path)}\n`);
            await data(op.data);
          }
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
    return commits.map((_, i) => {
      const sha = shas.get(i + 1);
      if (!sha) throw new Error(`git fast-import gave no commit for mark ${i + 1}`);
      return sha;
    });
  }

  /**
   * What brings SharedCopper's files on master in @a base (a commit; null: none yet) up to date with @a state
   * (git-readme.ts): README.md made, or its section replaced, when it isn't what it should be, and B3d-2's
   * renders (OLD_RENDER_DIR) removed (they are on RENDERS_BRANCH now). None when everything is up to date (no
   * churn).
   */
  private async readmeInfo(project: string, state: GitState): Promise<ReadmeInfo> {
    return {
      title: this.source.title(project),
      url: (await this.projectUrl?.(project)) ?? null,
      board: state.board !== null,
      api: this.publicUrl ? `${this.publicUrl}/api/projects/${encodeURIComponent(project)}` : null,
    };
  }

  private async readmeOps(project: string, repo: string, base: string | null, state: GitState): Promise<FiOp[]> {
    const have = new Map((base ? await this.lsTree(repo, base, [OLD_RENDER_DIR, README]) : []).map((e) => [e.path, e]));
    const ops: FiOp[] = [...have.keys()].filter((p) => p.startsWith(`${OLD_RENDER_DIR}/`)).map((path) => ({ path, delete: true as const }));
    // README.md: SharedCopper's section, unless the file isn't a regular one (then it's the user's)
    const rm = have.get(README);
    if (!rm || /^1006[0-7]{2}$/.test(rm.mode)) {
      const current = rm ? (await this.inRepo(repo, ["cat-file", "blob", rm.blob])).stdout.toString("utf8") : null;
      const want = readmeWith(current, await this.readmeInfo(project, state));
      if (want !== null && want !== current) ops.push({ path: README, data: utf8.encode(want) });
    }
    return ops;
  }

  /**
   * The renders branch (git-readme.ts RENDERS_REF) for @a tip's state: kept when its index says it shows that
   * state and lists the releases there are, given new README.md and index.json files when only the releases
   * changed, else drawn again (draw) into a new commit with no parent, by SharedCopper at the tip's time, that
   * replaces the branch (unless its files came out the same). No reflog: a replaced commit is unreachable at once,
   * and the repository drops it (prune). Its commit (null: none), and whether a render asked for a retry.
   */
  private async updateRenders(project: string, repo: string, tip: GitCommitRecord): Promise<{ commit: string | null; retry: boolean }> {
    const { state } = tip;
    const current = await this.ref(repo, RENDERS_REF);
    const old = current ? await this.rendersAt(project, repo, current) : null;
    const index = old?.index ?? null;
    const releases = await this.releaseFiles(project, repo);
    const same =
      !!index &&
      index.version === RENDER_VERSION &&
      index.schematic === state.schematic &&
      index.board === state.board &&
      !index.retry &&
      (await this.sameOtherFiles(repo, tip.sha, index.otherFiles));
    if (same && JSON.stringify(index.releases ?? {}) === JSON.stringify(releases)) return { commit: current, retry: false };

    let d: Drawn;
    if (same) {
      // Only the releases changed: the same files
      const files = new Map<string, Uint8Array>();
      for (const name of Object.keys(index.files)) files.set(name, (await old!.file(name))!);
      d = { files, next: { ...index }, retry: false, said: `git ${project}: renders of ${JSON.stringify(state)}: the releases` };
    } else d = await this.draw(project, repo, tip, old);
    if (Object.keys(releases).length) d.next.releases = releases;
    else delete d.next.releases;
    const { tree, commit } = await this.commitRenders(project, repo, state, tip.at, d);
    if (current && (await this.inRepo(repo, ["rev-parse", `${current}^{tree}`])).stdout.toString().trim() === tree) {
      this.log(`${d.said}, the same files: ${RENDERS_REF} kept`);
      return { commit: current, retry: d.retry };
    }
    await this.inRepo(repo, ["-c", "core.logAllRefUpdates=false", "update-ref", RENDERS_REF, commit, current ?? ZERO]);
    this.log(`${d.said}, ${RENDERS_REF} ${commit}`);
    if (current) await this.prune(project, repo);
    return { commit, retry: d.retry };
  }

  /**
   * Draw the renders of @a commit's state (GitProjectSource.render, with the commit's files outside the project,
   * keeping @a previous's files whose inputs are the same). A file over maxFileBytes goes to the store
   * (RenderIndex.large), or with no store is left out, with why.
   */
  private async draw(project: string, repo: string, commit: GitCommitRecord, previous: PreviousRenders | null): Promise<Drawn> {
    const { state } = commit;
    const t0 = performance.now();
    let r: GitRenders;
    // The files outside the project that the renders read (the board's own 3D models, and the
    // project's own chip modules), and what git calls their contents: the renders
    // are drawn again when one changes, though the state is the same (RenderIndex.otherFiles)
    const otherFiles: Record<string, string | null> = {};
    const read: RepoFiles = async (path) => {
      if (isProjectPath(path)) return null;
      const blob = await this.blobAt(repo, commit.sha, path);
      otherFiles[path] = blob;
      return blob ? new Uint8Array(await this.readBlob(repo, blob, path)) : null;
    };
    const other: CommitFiles = Object.assign(read, {
      list: async (folder: string) => {
        otherFiles[folder] = await this.otherAt(repo, commit.sha, folder);
        return this.othersIn(repo, commit.sha, this.projectPaths(project, state), folder);
      },
    });
    try {
      // (render() sees every file in `files`, wherever it's kept)
      const index = previous?.index;
      const seen = index && { ...index, files: { ...index.files, ...Object.fromEntries(Object.entries(index.large ?? {}).map(([name, l]) => [name, l.size])) } };
      r = await this.source.render(project, state, await this.source.tree(project, state), other, { index: seen ?? null, file: previous?.file ?? (async () => null) }, this.maxFileBytes);
    } catch (e) {
      if (e instanceof GitError) throw e;
      r = { files: new Map(), summary: { board: null, sheets: 0 }, errors: [`the PCB and schematic: ${(e as Error).message}`], modelErrors: [] };
    }
    const modelErrors = [...r.modelErrors];
    const large: NonNullable<RenderIndex["large"]> = {};
    const files = new Map<string, Uint8Array>();
    for (const [name, data] of [...r.files].sort(([a], [b]) => a.localeCompare(b))) {
      if (data.length <= this.maxFileBytes) files.set(name, data);
      else if (this.blobs) {
        const sha = sha256(data);
        const key = largeKey(project, sha);
        if (!(await this.blobs.has(key))) await this.blobs.put(key, data);
        large[name] = { sha256: sha, size: data.length };
      } else modelErrors.push(`Left out ${modelFileName(name)}: ${(data.length / 1e6).toFixed(0)} MB, over the ${this.maxFileBytes / 1e6} MB file limit`);
    }
    const next: RenderIndex = {
      version: RENDER_VERSION,
      schematic: state.schematic,
      board: state.board,
      summary: r.summary,
      files: Object.fromEntries([...files].map(([name, data]) => [name, data.length])),
      ...(Object.keys(large).length ? { large } : {}),
      ...(r.errors.length ? { errors: r.errors } : {}),
      ...(modelErrors.length ? { modelErrors } : {}),
      ...(r.retry ? { retry: true } : {}),
      ...(r.inputs && Object.keys(r.inputs).length ? { inputs: r.inputs } : {}),
      ...(r.coarser && Object.keys(r.coarser).length ? { coarser: r.coarser } : {}),
      ...(Object.keys(otherFiles).length ? { otherFiles: Object.fromEntries(Object.entries(otherFiles).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) } : {}),
    };
    const problems = [...r.errors.map((e) => `couldn't render ${e}`), ...modelErrors];
    const stored = Object.keys(large).length ? ` (${Object.keys(large).join(", ")} in the store)` : "";
    const said = `git ${project}: renders of ${JSON.stringify(state)}: ${files.size + Object.keys(large).length} file(s)${stored}${r.kept?.length ? ` (kept ${r.kept.join(", ")})` : ""}${problems.length ? `; ${problems.join("; ")}` : ""} in ${(performance.now() - t0).toFixed(0)} ms`;
    return { files, next, retry: !!r.retry, said };
  }

  /** A renders commit (no parent, by SharedCopper at @a at) of @a d's files plus its index.json and README.md. */
  private async commitRenders(project: string, repo: string, state: GitState, at: number, d: Drawn) {
    const files = new Map(d.files);
    files.set(RENDER_INDEX, utf8.encode(formatIndex(d.next)));
    files.set(README, utf8.encode(detailsReadme(await this.readmeInfo(project, state), d.next)));
    const entries: string[] = [];
    for (const [name, data] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
      const blob = (await this.inRepo(repo, ["hash-object", "-w", "--stdin"], { input: Buffer.from(data) })).stdout.toString().trim();
      entries.push(`100644 blob ${blob}\t${name}\n`);
    }
    const tree = (await this.inRepo(repo, ["mktree"], { input: entries.join("") })).stdout.toString().trim();
    const plan = rendersCommit(state, at);
    const when = `${Math.floor(plan.at / 1000)} +0000`;
    const ident = { GIT_AUTHOR_NAME: COMMITTER, GIT_AUTHOR_EMAIL: "", GIT_AUTHOR_DATE: when, GIT_COMMITTER_NAME: COMMITTER, GIT_COMMITTER_EMAIL: "", GIT_COMMITTER_DATE: when };
    const commit = (await this.inRepo(repo, ["commit-tree", tree], { env: { ...baseEnv(), ...ident }, input: plan.message })).stdout.toString().trim();
    return { tree, commit };
  }

  /** The renders at @a ref (a commit or ref name): its index, and its files (those too large for git from the store,
   *  so a kept 3D model reads back wherever it is); null: no such commit. */
  private async rendersAt(project: string, repo: string, ref: string): Promise<PreviousRenders | null> {
    const commit = await this.ref(repo, ref);
    if (!commit) return null;
    const have = new Map((await this.lsTree(repo, commit)).map((e) => [e.path, e]));
    const blob = async (name: string) => {
      const e = have.get(name);
      return e && /^1006[0-7]{2}$/.test(e.mode) ? new Uint8Array((await this.inRepo(repo, ["cat-file", "blob", e.blob])).stdout) : null;
    };
    const bytes = await blob(RENDER_INDEX);
    const index = parseIndex(bytes ? Buffer.from(bytes).toString("utf8") : null);
    const large = index?.large ?? {};
    return {
      index,
      file: async (name) => {
        if (large[name]) return this.blobs ? await this.blobs.get(largeKey(project, large[name].sha256)) : null;
        return index?.files[name] !== undefined || name === RENDER_INDEX || name === README ? blob(name) : null;
      },
    };
  }

  /** The release tags whose renders are kept (RELEASES_PREFIX) -> their commits. */
  private async releaseRefs(repo: string) {
    const out = (await this.inRepo(repo, ["for-each-ref", "--format=%(refname)%00%(objectname)", RELEASES_PREFIX])).stdout.toString("utf8");
    const refs = new Map<string, string>();
    for (const line of out.split("\n")) {
      const [name, sha] = line.split("\0");
      if (name && sha) refs.set(name.slice(RELEASES_PREFIX.length), sha);
    }
    return refs;
  }

  /** RenderIndex.releases: each kept release's files, in tag order. */
  private async releaseFiles(project: string, repo: string) {
    const out: Record<string, string[]> = {};
    for (const [tag, commit] of [...(await this.releaseRefs(repo))].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))) {
      const r = await this.rendersAt(project, repo, commit);
      out[tag] = [...Object.keys(r?.index?.files ?? {}), ...Object.keys(r?.index?.large ?? {})].sort();
    }
    return out;
  }

  /**
   * Keep each release tag's renders (RELEASES_PREFIX; plans/pcb-3d-export-b3d3.md, Q4): a tag without them gets the
   * renders branch's commit @a renders when it shows the tag's state, else renders drawn for its commit (one that
   * asks for a retry waits for the next sync). A release whose tag is gone is dropped. Whether any changed.
   */
  private async updateReleases(project: string, repo: string, renders: string | null): Promise<boolean> {
    const tags = await this.tags(repo);
    const have = await this.releaseRefs(repo);
    let changed = false;
    for (const [tag, sha] of have) {
      if (tags.has(tag)) continue;
      await this.inRepo(repo, ["update-ref", "-d", `${RELEASES_PREFIX}${tag}`, sha]);
      this.log(`git ${project}: release ${tag}: its tag is gone, its renders dropped`);
      changed = true;
    }
    const current = renders ? (await this.rendersAt(project, repo, renders))?.index : null;
    const commits = new Map(this.commits.list(project).map((c) => [c.sha, c]));
    for (const [tag, t] of tags) {
      if (have.has(tag)) continue;
      const record = commits.get(t.target);
      if (!record) continue;
      let commit = renders;
      const { state } = record;
      if (!(current && current.schematic === state.schematic && current.board === state.board && !current.retry && (await this.sameOtherFiles(repo, record.sha, current.otherFiles)))) {
        const d = await this.draw(project, repo, record, null);
        if (d.retry) {
          this.log(`${d.said}; release ${tag} waits for the next sync`);
          continue;
        }
        commit = (await this.commitRenders(project, repo, state, record.at, d)).commit;
        this.log(`${d.said}, release ${tag}`);
      }
      await this.inRepo(repo, ["update-ref", `${RELEASES_PREFIX}${tag}`, commit!, ZERO]);
      changed = true;
    }
    return changed;
  }

  async renderFile(project: string, release: string | null, name: string) {
    if (!this.source.has(project) || name.includes("/")) return null;
    if (release !== null && !(await this.validTag(this.paths(project).repo, release))) return null;
    const { repo } = this.paths(project);
    if (!existsSync(join(repo, "HEAD"))) return null;
    const r = await this.rendersAt(project, repo, release === null ? RENDERS_REF : `${RELEASES_PREFIX}${release}`);
    return r ? r.file(name) : null;
  }

  /** Drop replaced renders (unreachable objects older than pruneExpire, and the store's files too large for git that
   *  neither the renders branch nor a release lists), at most every pruneEveryMs per project. */
  private async prune(project: string, repo: string) {
    const now = Date.now();
    if (now - (this.pruned.get(project) ?? -Infinity) < this.pruneEveryMs) return;
    this.pruned.set(project, now);
    const t0 = performance.now();
    await this.inRepo(repo, ["gc", "--quiet", `--prune=${this.pruneExpire}`]);
    let dropped = 0;
    if (this.blobs) {
      const keep = new Set<string>();
      for (const ref of [RENDERS_REF, ...(await this.releaseRefs(repo)).values()]) {
        const r = await this.rendersAt(project, repo, ref);
        for (const l of Object.values(r?.index?.large ?? {})) keep.add(largeKey(project, l.sha256));
      }
      for (const key of await this.blobs.list(largeKey(project, ""))) {
        if (keep.has(key)) continue;
        await this.blobs.delete(key);
        dropped++;
      }
    }
    this.log(`git ${project}: gc --prune=${this.pruneExpire}${dropped ? `, ${dropped} large file(s) dropped` : ""} in ${(performance.now() - t0).toFixed(0)} ms`);
  }

  /**
   * An annotated tag for each named version that has none yet (B3c; clones and mirrors get them).
   * Tags never move or go away: a renamed version gets another tag, a version whose name another
   * version's tag already has gets `<name>-2`, ... Each points at the first commit whose state has the
   * version; tagger SharedCopper at the name's time, so the same names make the same tags.
   */
  private async makeTags(project: string, repo: string) {
    const names = (await this.source.names(project)).sort((a, b) => a.at - b.at || a.doc.localeCompare(b.doc) || a.seq - b.seq);
    if (!names.length) return;
    const existing = await this.tags(repo);
    const done = new Set([...existing.values()].map((t) => `${t.version}\0${t.subject}`));
    const commits = this.commits.list(project);
    let made = 0;
    for (const n of names) {
      const version = `${n.doc} ${n.seq}`;
      const subject = n.name.replace(/\s+/g, " ").trim();
      if (done.has(`${version}\0${subject}`)) continue;
      const target = commits.find((c) => (n.doc === "schematic" ? c.state.schematic : c.state.board ?? -1) >= n.seq);
      if (!target) continue; // not committed yet (the next sync makes it)
      const at = n.doc === "schematic" ? target.state.schematic : target.state.board!;
      const stem = (await this.validTag(repo, tagName(n.name))) ?? `${n.doc === "board" ? "pcb" : "schematic"}-v${n.seq}`;
      let name = stem;
      for (let i = 2; existing.has(name); i++) {
        const t = existing.get(name)!;
        if (t.target === target.sha && t.subject === subject) break; // the same version under another document's name
        name = `${stem}-${i}`;
      }
      if (existing.get(name)?.target === target.sha) {
        done.add(`${version}\0${subject}`);
        continue;
      }
      const doc = n.doc === "schematic" ? "Schematic" : "PCB";
      const body = [`${doc} version ${n.seq}, named by ${gitName(n.by)}.`];
      if (at !== n.seq) body.push(`This commit also has the ${doc === "PCB" ? "PCB" : "schematic"}'s edits after it, up to version ${at}.`);
      const message = `${subject}\n\n${body.join("\n")}\n\nSharedCopper-Version: ${version}\n`;
      const obj = `object ${target.sha}\ntype commit\ntag ${name}\ntagger ${COMMITTER} <> ${Math.floor(n.at / 1000)} +0000\n\n${message}`;
      const sha = (await this.inRepo(repo, ["mktag"], { input: obj })).stdout.toString().trim();
      await this.inRepo(repo, ["update-ref", `refs/tags/${name}`, sha, ZERO]);
      existing.set(name, { target: target.sha, subject, version });
      done.add(`${version}\0${subject}`);
      made++;
    }
    if (made) this.log(`git ${project}: ${made} tag(s) for named versions`);
  }

  /** The repository's tags: what each points at, its subject, and the version it names. */
  private async tags(repo: string) {
    const out = (await this.inRepo(repo, ["for-each-ref", "--format=%(refname:strip=2)%00%(*objectname)%00%(contents:subject)%00%(contents:body)%00", "refs/tags"])).stdout.toString("utf8");
    const tags = new Map<string, { target: string; subject: string; version: string | null }>();
    for (const rec of out.split("\0\n")) {
      if (!rec.trim()) continue;
      const [name, target, subject, body] = rec.split("\0");
      tags.set(name, { target, subject, version: /^SharedCopper-Version: (.+)$/m.exec(body ?? "")?.[1] ?? null });
    }
    return tags;
  }

  /** @a name if git takes it as a tag name, else null. */
  private async validTag(repo: string, name: string) {
    if (!name) return null;
    const r = await this.inRepo(repo, ["check-ref-format", `refs/tags/${name}`], { ok: [0, 1] });
    return r.code === 0 ? name : null;
  }

  /** A push imported before a crash: master at it means receive-pack finished, so it is the tip. */
  private async settlePending(project: string, repo: string) {
    const pending = this.commits.pending(project);
    if (!pending) return;
    const last = this.commits.last(project);
    // (Already in the mapping: a merge's commits come after the one they merge)
    if ((await this.ref(repo)) === pending.sha && last && !(await this.isAncestor(repo, pending.sha, last.sha))) await this.land(project, repo, pending);
    this.commits.setPending(project, null);
  }

  async handle(req: IncomingMessage, res: ServerResponse, project: string, rest: string, query: URLSearchParams, authorize?: () => Promise<string | null>) {
    if (!this.source.has(project)) return text(res, 404, `no SharedCopper project ${project}\n`);
    if (rest === "info/refs") {
      const service = query.get("service") ?? "";
      if (req.method !== "GET" || !SERVICES.has(service))
        return text(res, 403, "SharedCopper requires Git's smart HTTP protocol (Git 1.6.6 or later). Update Git and try again.\n");
      try {
        // A push's advertisement leaves live edits out (B3d): a push that changes only files outside
        // the project then stays a fast-forward while the project is being edited, and one that
        // changes the project is told which versions to pull (git-source.ts importPush)
        await this.locked(project, () => this.sync(project, { live: service !== "git-receive-pack" }));
      } catch (e) {
        if (!(e instanceof GitError)) this.log(`git ${project}: sync failed: ${(e as Error).stack ?? e}`);
        const msg = e instanceof GitError ? e.message : `SharedCopper couldn't build the git history: ${(e as Error).message}. Try again later.`;
        res.writeHead(200, { "Content-Type": `application/x-${service}-advertisement`, ...cacheHeaders("private") });
        return void res.end(`${pkt(`# service=${service}\n`)}0000${pkt(`ERR ${msg}`)}`);
      }
      return this.backend(req, res, project, rest, query, {});
    }
    if (req.method === "POST" && rest === "git-upload-pack") {
      if (!existsSync(join(this.paths(project).repo, "HEAD"))) return text(res, 404, "fetch the refs first (git clone or git fetch)\n");
      return this.backend(req, res, project, rest, query, {});
    }
    if (req.method === "POST" && rest === "git-receive-pack") return this.locked(project, () => this.receive(req, res, project, rest, query, authorize));
    return text(res, 404, "not a git smart-HTTP request\n");
  }

  /** A push: receive-pack with SharedCopper's pre-receive hook, which calls onHook() with the token. */
  private async receive(req: IncomingMessage, res: ServerResponse, project: string, rest: string, query: URLSearchParams, authorize?: () => Promise<string | null>) {
    await this.listening;
    const p = this.paths(project);
    if (!existsSync(join(p.repo, "HEAD"))) return text(res, 404, "fetch the refs first (git clone or git fetch)\n");
    const token = randomUUID();
    const ctx: PushContext = { project, repo: p.repo, base: this.commits.last(project), accepted: null, authorize };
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
        if (ref === ctx.accepted.sha) await this.land(project, p.repo, { sha: ref, state: ctx.accepted.state, kind: "push", at: Date.now() });
        else this.log(`git ${project}: push ${ctx.accepted.sha} was imported, but receive-pack left master at ${ref}: the next fetch makes a commit for the import`);
        this.commits.setPending(project, null);
      } else if (ctx.base && ref !== ctx.base.sha) {
        // master moved without the hook taking the push (it did not run): never keep that
        this.log(`git ${project}: master moved to ${ref} without SharedCopper's hook taking the push: moved back to ${ctx.base.sha}`);
        await this.inRepo(p.repo, ["update-ref", "refs/heads/master", ctx.base.sha]);
      }
      await this.publishRefs(project, p.repo);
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

    if ((await this.inRepo(ctx.repo, ["merge-base", "--is-ancestor", old, sha], { env, ok: [0, 1] })).code !== 0)
      return reject("SharedCopper doesn't allow replacing existing commits.", "Run git pull, then push without --force.");
    // The pusher's access, again: it may have changed while the pack uploaded
    const refused = await ctx.authorize?.();
    if (refused) return reject(refused);
    const { outcome, author } = await this.importCommit(ctx.project, ctx.repo, env, ctx.base, sha, "git push");
    if (outcome.ok) {
      ctx.accepted = { sha, state: outcome.state };
      this.commits.setPending(ctx.project, { sha, state: outcome.state, kind: "push", at: Date.now() });
      this.log(`git ${ctx.project}: push ${sha} by ${author} imported: ${JSON.stringify(outcome.state)}`);
    } else this.log(`git ${ctx.project}: push ${sha} by ${author} refused: ${outcome.lines.join(" | ")}`);
    return outcome;
  }

  /**
   * B3b's push path, for a push (onPush) and a mirror's new commits (syncMirror): the files @a sha
   * changes from @a base (a descendant of it), checked and imported (GitProjectSource.importPush).
   * @a env: git's environment (a push's objects are still in quarantine).
   */
  private async importCommit(project: string, repo: string, env: NodeJS.ProcessEnv, base: GitCommitRecord, sha: string, via: string): Promise<{ outcome: PushOutcome; author: string }> {
    let author = "someone";
    const reject = (...lines: string[]) => ({ outcome: { ok: false as const, lines }, author });
    const git = (args: string[], opts: { input?: string; ok?: number[] } = {}) => this.inRepo(repo, args, { env, ...opts });
    const old = base.sha;
    author = (await git(["log", "-1", "--format=%an", sha])).stdout.toString().trim() || "someone";

    // What changed: the trees' paths, then the changed project files' contents. Other files (B3d:
    // README.md, docs/, symlinks, submodules) stay in git as they are; only their paths are named
    const before = await this.lsTree(repo, old, [], env);
    const after = await this.lsTree(repo, sha, [], env);
    const was = new Map(before.map((e) => [e.path, `${e.mode} ${e.blob}`]));
    const ours = this.projectPaths(project, base.state);
    const odd = after.filter((e) => ours(e.path) && e.mode !== "100644" && e.mode !== "100755").map((e) => e.path);
    if (odd.length) return reject("SharedCopper can't accept this push:", ...odd.map((p) => `  ${p}: symlink or submodule, not a regular file.`), "Fix the files above, commit, and push again.");
    const now = new Set(after.map((e) => e.path));
    const touched = after.filter((e) => was.get(e.path) !== `${e.mode} ${e.blob}`);
    const gone = before.filter((e) => !now.has(e.path));
    const changedEntries = touched.filter((e) => ours(e.path) && e.blob !== was.get(e.path)?.slice(7));
    const removed = gone.map((e) => e.path).filter(ours);
    const opaque = [...touched, ...gone].map((e) => e.path).filter((p) => !ours(p)).sort();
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

    const outcome = await this.source.importPush(project, {
      base: base.state,
      sha,
      author,
      changed,
      removed,
      oldPaths: before.map((e) => e.path).filter(ours),
      paths: after.map((e) => e.path).filter(ours),
      opaque,
      via,
    });
    return { outcome, author };
  }

  // ---- Mirrors (B3c): the project's master and tags on another git host

  /**
   * Sync the project with its mirror (git-mirror.ts): make the commits and tags up to the live state,
   * fetch the mirror, then
   *  - the mirror's branch is ours or behind it (or missing): push master to it (a fast-forward);
   *  - it is ahead of ours: import its new commits through B3b's push path (importCommit), so master
   *    becomes the mirror's tip; if they can't be imported, nothing moves ("blocked");
   *  - they diverged: merge them, when they didn't change the same (what the mirror's commits change in the
   *    project is imported as a push is); else never force: push master to `sharedcopper/<Pacific date>` (`-2`, ... when that
   *    branch can't take it as a fast-forward), the mirror's branch left alone.
   * Then push every tag (one the mirror has with another target is refused, never replaced). The
   * network steps run outside the project's lock; a push the mirror refuses because it moved since the
   * fetch starts over once.
   */
  async syncMirror(project: string, remote: MirrorRemote, now = new Date()): Promise<MirrorOutcome> {
    return this.locked(
      project,
      async () => {
        for (let attempt = 1; ; attempt++) {
          const r = await this.mirrorOnce(project, remote, now, attempt === 1);
          if (r === "again") continue;
          await this.locked(project, () => this.publishRefs(project, this.paths(project).repo));
          return r;
        }
      },
      this.mirrorLocks,
    );
  }

  private async mirrorOnce(project: string, remote: MirrorRemote, now: Date, first: boolean): Promise<MirrorOutcome | "again"> {
    const { repo } = this.paths(project);
    // A repository to fetch into (live edits wait: see below)
    await this.locked(project, () => this.sync(project, { live: false }));
    const env = mirrorEnv(remote);
    const scrub = (text: string) => scrubSecret(text, remote);
    const net = (args: string[]) => run(this.git, ["--git-dir", repo, ...args], { env, timeoutMs: MIRROR_TIMEOUT_MS });

    // The mirror's branches, into hidden refs (fetching changes nothing on the mirror), but the renders branch: its
    // copy would keep the commit it replaces from being pruned
    const fetchFrom = (url: string) => net(["fetch", "--quiet", "--no-tags", "--prune", "--no-write-fetch-head", url, `+refs/heads/*:${MIRROR_REFS}*`, `^${RENDERS_REF}`]);
    let f = await fetchFrom(remote.url);
    // (GitLab sends a page's address on to the one with .git)
    if (f.code && MOVED.test(f.stderr) && !/\.git\/*$/.test(remote.url)) {
      remote = { ...remote, url: `${remote.url.replace(/\/+$/, "")}.git` };
      f = await fetchFrom(remote.url);
    }
    if (f.code && MOVED.test(f.stderr)) throw new GitError("The repository has moved. Open its page in a browser, and set the mirror to the address there.");
    if (f.code) throw new GitError(`Fetch failed: ${gitReason(scrub(f.stderr)) || `git exited ${f.code}`}`);

    const plan = await this.locked(project, async () => {
      let tip = await this.sync(project, { live: false });
      const theirs = await this.ref(repo, `${MIRROR_REFS}${remote.branch}`);
      const lines: string[] = [];
      let imported = false;
      // The mirror is ahead: its new commits come in before the live edits become a commit, so one that
      // changes only files outside the project (B3d) is a fast-forward even while the project is edited
      if (theirs && theirs !== tip.sha && (await this.isAncestor(repo, tip.sha, theirs))) {
        const { outcome, author } = await this.importCommit(project, repo, baseEnv(), tip, theirs, `mirror ${remote.label}`);
        if (outcome.ok) {
          await this.land(project, repo, { sha: theirs, state: outcome.state, kind: "mirror", at: Date.now() });
          this.log(`git ${project}: ${remote.label}'s ${theirs} by ${author} imported: ${JSON.stringify(outcome.state)}`);
          imported = true;
          lines.push(...outcome.lines);
        } else {
          this.log(`git ${project}: ${remote.label}'s ${theirs} by ${author} not imported: ${outcome.lines.join(" | ")}`);
          // Live edits changed the same (they become a commit below, and then the two have diverged); else blocked
          if (!outcome.conflict)
            return { tip: await this.sync(project, { readmeCommit: true }), theirs, lines: outcome.lines, result: "blocked" as const, target: null };
        }
      }
      // The live edits, the renders and README.md, on top
      tip = await this.sync(project, { readmeCommit: true });
      if (!theirs || theirs === tip.sha || (await this.isAncestor(repo, theirs, tip.sha)))
        return { tip, theirs, lines, result: imported ? ("imported" as const) : ("push" as const), target: theirs === tip.sha ? null : remote.branch };
      // Diverged: merged, unless both sides changed the same
      const merged = (await this.mergeOthers(project, repo, tip, theirs, remote)) ?? (await this.mergeProject(project, repo, tip, theirs, remote));
      if (merged) lines.push(...merged.lines);
      if (merged?.ok) {
        tip = await this.sync(project, { readmeCommit: true });
        return { tip, theirs, lines, result: "merged" as const, target: remote.branch };
      }
      const day = pacificDate(now);
      for (let i = 1; ; i++) {
        const name = `sharedcopper/${day}${i > 1 ? `-${i}` : ""}`;
        const there = await this.ref(repo, `${MIRROR_REFS}${name}`);
        if (!there || there === tip.sha || (await this.isAncestor(repo, there, tip.sha)))
          return { tip, theirs, lines, result: "diverged" as const, target: there === tip.sha ? null : name, branch: name };
      }
    });

    // The renders branch, for a mirror whose branch ends at SharedCopper's master (not one that diverged or is
    // blocked), and each release tag's renders (kept here, never pushed); a new release is listed on the branch
    let renders = plan.result === "blocked" || plan.result === "diverged" ? null : await this.updateRenders(project, repo, plan.tip);
    if (renders && (await this.updateReleases(project, repo, renders.commit))) renders = await this.updateRenders(project, repo, plan.tip);
    const rendersSpec = renders?.commit ? [`+${renders.commit}:${RENDERS_REF}`] : [];
    // The push: master (or the dated branch) and the tags, never forced; the renders branch forced (it replaces its
    // only commit; SharedCopper's alone). A mirror without the branch yet gets it in a second push: an empty
    // repository's host makes the first branch pushed its default
    const pushed = async (refspecs: string[]) => {
      const p = await net(["push", "--porcelain", remote.url, ...refspecs]);
      const refs = p.stdout.toString("utf8").split("\n").map((l) => /^([ +\-*!=])\t([^\t]*)\t(.*)$/.exec(l)).filter((m) => m !== null);
      if (p.code && !refs.length) throw new GitError(`Push failed: ${gitReason(scrub(p.stderr)) || `git exited ${p.code}`}`);
      return refs;
    };
    const refs = await pushed([...(plan.target ? [`${plan.tip.sha}:refs/heads/${plan.target}`] : []), "refs/tags/*:refs/tags/*", ...(plan.theirs ? rendersSpec : [])]);
    const tags = { pushed: [] as string[], refused: [] as string[] };
    const lines = [...plan.lines];
    for (const [, flag, spec, summary] of refs) {
      const to = spec.slice(spec.indexOf(":") + 1);
      if (to === `refs/heads/${plan.target}`) {
        if (flag !== "!") continue;
        if (first) return "again"; // the mirror moved since the fetch
        throw new GitError(`Push of ${plan.target} refused: ${scrub(summary)}`);
      }
      if (!to.startsWith("refs/tags/")) continue;
      if (flag === "*") tags.pushed.push(to.slice(10));
      else if (flag === "!") tags.refused.push(`${to.slice(10)} (${scrub(summary)})`);
    }
    if (rendersSpec.length && !plan.theirs) refs.push(...(await pushed(rendersSpec)));
    const refused = refs.find(([, flag, spec]) => flag === "!" && spec.endsWith(`:${RENDERS_REF}`));
    if (refused) {
      lines.push(`SharedCopper's renders branch was refused: ${scrub(refused[3])}`);
      this.log(`git ${project}: mirror ${remote.label}: ${RENDERS_REF} refused: ${scrub(refused[3])}`);
    }
    const outcome: MirrorOutcome = {
      result: plan.result === "push" ? (plan.target ? "pushed" : "up-to-date") : plan.result,
      ours: plan.tip.sha,
      theirs: plan.theirs,
      branch: "branch" in plan ? (plan.branch ?? null) : null,
      lines,
      tags,
      retry: renders?.retry ?? false,
    };
    this.log(`git ${project}: mirror ${remote.label}: ${outcome.result}${outcome.branch ? ` (${outcome.branch})` : ""}, master ${outcome.ours}, theirs ${outcome.theirs ?? "none"}, tags +${tags.pushed.length}${tags.refused.length ? `, refused ${tags.refused.join(", ")}` : ""}`);
    return outcome;
  }

  /**
   * B3d: merge a mirror's branch that diverged from master when its commits since the two parted change
   * only files outside the project (README.md, docs/, ...; SharedCopper's own commits change the
   * project and its README.md section). git's own merge (mergeTree()). Anything else: null (diverged). The merge
   * commit goes to the mapping, then master; its lines for the status.
   */
  private async mergeOthers(project: string, repo: string, tip: GitCommitRecord, theirs: string, remote: MirrorRemote): Promise<{ ok: true; lines: string[] } | null> {
    const base = (await this.inRepo(repo, ["merge-base", tip.sha, theirs], { ok: [0, 1] })).stdout.toString().trim();
    if (!base) return null;
    const changes = (await this.inRepo(repo, ["diff", "--name-only", "-z", "--no-renames", base, theirs])).stdout.toString("utf8").split("\0").filter(Boolean);
    if (!changes.length || changes.some(this.projectPaths(project, tip.state))) return null;
    const merged = await this.mergeTree(project, repo, tip, theirs);
    if (!merged) return null;
    const { tree, settled } = merged;
    const plan = mergeCommit(tip.state, Date.now(), remote.label, remote.branch);
    const when = `${Math.floor(plan.at / 1000)} +0000`;
    const ident = { GIT_AUTHOR_NAME: COMMITTER, GIT_AUTHOR_EMAIL: "", GIT_AUTHOR_DATE: when, GIT_COMMITTER_NAME: COMMITTER, GIT_COMMITTER_EMAIL: "", GIT_COMMITTER_DATE: when };
    const sha = (await this.inRepo(repo, ["commit-tree", tree, "-p", tip.sha, "-p", theirs], { env: { ...baseEnv(), ...ident }, input: plan.message })).stdout.toString().trim();
    this.commits.append(project, { sha, state: tip.state, kind: "merge", at: plan.at });
    await this.inRepo(repo, ["update-ref", "refs/heads/master", sha, tip.sha]);
    this.log(`git ${project}: ${remote.label}'s ${theirs} merged as ${sha} (${changes.length} file(s) outside the project${settled.length ? `; conflicts settled: ${settled.join(", ")}` : ""})`);
    const names = `${changes.slice(0, 5).join(", ")}${changes.length > 5 ? `, and ${changes.length - 5} more` : ""}`;
    return { ok: true, lines: [`SharedCopper: merged ${theirs.slice(0, 12)}: it changes only files outside the KiCad project (${names}).`] };
  }

  /** Merge a mirror's branch that diverged from master when its commits change the project: what they change since the two
   *  parted is imported as a push of them is, merged with what changed here (land()). Null: the two can't be compared (they
   *  parted at a commit whose state isn't known). */
  private async mergeProject(project: string, repo: string, tip: GitCommitRecord, theirs: string, remote: MirrorRemote): Promise<{ ok: boolean; lines: string[] } | null> {
    const base = (await this.inRepo(repo, ["merge-base", tip.sha, theirs], { ok: [0, 1] })).stdout.toString().trim();
    const from = this.commits.list(project).find((c) => c.sha === base);
    // (Files outside the project that both changed: known before anything is imported)
    if (!from || !(await this.mergeTree(project, repo, tip, theirs))) return null;
    const { outcome, author } = await this.importCommit(project, repo, baseEnv(), from, theirs, `mirror ${remote.label}`);
    if (!outcome.ok) {
      this.log(`git ${project}: ${remote.label}'s ${theirs} by ${author} not merged: ${outcome.lines.join(" | ")}`);
      return outcome;
    }
    // (Nothing of the project in them to import: its state stays)
    const state = sameState(outcome.state, from.state) ? tip.state : outcome.state;
    await this.land(project, repo, { sha: theirs, state, kind: "mirror", at: Date.now() });
    return outcome;
  }

  /**
   * git's merge of @a ours, a commit of master, with @a theirs: its tree, where the project's files count for nothing
   * (whoever asks puts them in). A conflict is settled only in SharedCopper's files: B3d-2's renders under .sharedcopper/
   * (ours, which removes them) and README.md when SharedCopper's side changed only its section there (theirs: the next sync
   * puts the section back). Null: any other conflict, or no common commit.
   */
  private async mergeTree(project: string, repo: string, ours: GitCommitRecord, theirs: string): Promise<{ tree: string; settled: string[] } | null> {
    const base = (await this.inRepo(repo, ["merge-base", ours.sha, theirs], { ok: [0, 1] })).stdout.toString().trim();
    if (!base) return null;
    const m = await this.inRepo(repo, ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", ours.sha, theirs], { ok: [0, 1] });
    const [tree, ...conflicts] = m.stdout.toString("utf8").split("\0").filter(Boolean);
    if (m.code === 0) return { tree, settled: [] };
    const readme = async (commit: string) => {
      const e = (await this.lsTree(repo, commit, [README]))[0];
      return e && /^1006[0-7]{2}$/.test(e.mode) ? (await this.inRepo(repo, ["cat-file", "blob", e.blob])).stdout.toString("utf8") : null;
    };
    const mine = this.projectPaths(project, ours.state);
    const paths = [...new Set(conflicts)];
    for (const path of paths) {
      if (isGenerated(path) || mine(path)) continue;
      if (path !== README) return null;
      const [was, now] = [await readme(base), await readme(ours.sha)];
      if (was === null || now === null ? was !== now : userPart(was) !== userPart(now)) return null;
    }
    // The conflicted paths settled in a temporary index over the merged tree
    const index = join(this.paths(project).dir, "merge.index");
    const env = { ...baseEnv(), GIT_INDEX_FILE: index };
    rmSync(index, { force: true });
    try {
      await this.inRepo(repo, ["read-tree", tree], { env });
      for (const path of paths) {
        const e = (await this.lsTree(repo, path === README ? theirs : ours.sha, [path]))[0];
        if (e) await this.inRepo(repo, ["update-index", "--add", "--cacheinfo", `${e.mode},${e.blob},${path}`], { env });
        else await this.inRepo(repo, ["update-index", "--force-remove", "--", path], { env });
      }
      return { tree: (await this.inRepo(repo, ["write-tree"], { env })).stdout.toString().trim(), settled: paths.filter((path) => !mine(path)) };
    } finally {
      rmSync(index, { force: true });
    }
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
        // git's own caching headers are replaced: a repository's refs and packs are class `private` (http.ts)
        for (const k of Object.keys(headers)) if (/^(cache-control|expires|pragma)$/i.test(k)) delete headers[k];
        res.writeHead(status, { ...headers, ...cacheHeaders("private") });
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
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", ...cacheHeaders("private") });
  res.end(body);
}
