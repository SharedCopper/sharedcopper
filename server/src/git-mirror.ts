// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Mirrors (B3c, plans/git-sync-b3c.md): a project's git repository (B3b, git.ts) kept on GitHub or
// another git host, daily and after each named version. The sync itself is FileGitBridge.syncMirror
// (fetch the mirror; push master and the tags as fast-forwards; bring in the mirror's commits through
// B3b's push path; a diverged mirror gets SharedCopper's master on a dated branch, never a force-push).
//
// The seam is GitMirror: where the mirror is, and the remote and credentials for one sync. Two
// backends:
//  - GitHubAppMirror: a GitHub repository through SharedCopper's GitHub App (the server's App id and
//    private key; an installation token limited to that repository, minted per sync by
//    @octokit/auth-app). GitHub Enterprise Server works too (GITHUB_API_URL, GITHUB_URL).
//  - TokenMirror: any git host over HTTPS with a token (GitLab, Gitea, Forgejo/Codeberg, or GitHub
//    with a fine-grained token), the token kept encrypted (MirrorSecrets, the server's MIRROR_KEY_FILE).
// MirrorService keeps each repo's mirror (db.ts git_mirrors, set through the API by the repo's admins; a GitHub App
// mirror also needs their GitHub sign-in to reach that repository), runs the syncs (one at a time per project), the daily schedule (each mirror
// when its last attempt is GIT_MIRROR_EVERY_H old), the sync shortly after a version is named or a push to a GitHub
// mirror (the App's webhook: github-webhook.ts, which also has a GitHub mirror follow its repository's renames and
// transfers, and say when it's deleted), and one more sync a while after one whose renders asked for a retry
// (a library out of reach), and records each outcome for the project list.

import { createAppAuth } from "@octokit/auth-app";
import { request } from "@octokit/request";
import { createCipheriv, createDecipheriv, createPrivateKey, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { MetaDb, MirrorRow } from "./db.ts";
import { GitError, type FileGitBridge, type MirrorOutcome, type MirrorRemote } from "./git.ts";

export type MirrorKind = "github-app" | "token";

// ---- The seam

/** A project's mirror: where it is, and the remote with its credentials for one sync. */
export interface GitMirror {
  readonly kind: MirrorKind;
  /** For people and logs: "github.com/owner/repo". */
  readonly label: string;
  /** The repository's page. */
  readonly webUrl: string;
  /** The mirror's branch that follows SharedCopper's master. */
  readonly branch: string;
  /** The remote and credentials (a GitHub App's token is minted here). Throws GitError, saying what to fix. */
  remote(): Promise<MirrorRemote>;
}

/** Tokens for one repository from a GitHub App's installation on it. */
export interface InstallationTokens {
  /** GitHub's web origin (https://github.com, or a GitHub Enterprise Server's). */
  readonly webUrl: string;
  installationToken(owner: string, repo: string): Promise<string>;
}

/** A label: the URL without its scheme and ".git". */
const labelOf = (url: string) => url.replace(/^[a-z]+:\/\//, "").replace(/\.git$/, "").replace(/\/+$/, "");

// ---- The GitHub App backend

/** SharedCopper's GitHub App (GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY_FILE), through @octokit/auth-app. */
export class GitHubApp implements InstallationTokens {
  readonly webUrl: string;
  private readonly auth: ReturnType<typeof createAppAuth>;
  private readonly request: typeof request;

  constructor(opts: { appId: string; privateKey: string; apiUrl: string; webUrl: string }) {
    // A key that isn't one fails here, at start-up, not at the first sync
    try {
      createPrivateKey(opts.privateKey);
    } catch (e) {
      throw new Error(`GITHUB_APP_PRIVATE_KEY_FILE is not a private key (the .pem GitHub gives): ${(e as Error).message}`);
    }
    this.webUrl = opts.webUrl.replace(/\/+$/, "");
    this.request = request.defaults({ baseUrl: opts.apiUrl.replace(/\/+$/, ""), headers: { "user-agent": "SharedCopper" } });
    this.auth = createAppAuth({ appId: opts.appId, privateKey: opts.privateKey, request: this.request });
  }

  async installationToken(owner: string, repo: string) {
    let installationId: number;
    try {
      const { token: jwt } = await this.auth({ type: "app" });
      const r = await this.request("GET /repos/{owner}/{repo}/installation", { owner, repo, headers: { authorization: `bearer ${jwt}` } });
      installationId = r.data.id;
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 404) throw new GitError(`SharedCopper's GitHub App isn't installed on ${owner}/${repo}. Install it there.`);
      throw new GitError(`GitHub refused SharedCopper's GitHub App (${status ?? "no answer"}): ${(e as Error).message}`);
    }
    try {
      // Limited to this repository, with only what a mirror needs
      const r = await this.auth({ type: "installation", installationId, repositoryNames: [repo], permissions: { contents: "write", metadata: "read" } });
      return r.token;
    } catch (e) {
      throw new GitError(`GitHub gave SharedCopper's GitHub App no token for ${owner}/${repo} (${(e as { status?: number }).status ?? "no answer"}): ${(e as Error).message}. The App needs Contents: read and write.`);
    }
  }

  /**
   * Whether the GitHub user whose token @a userToken is may push to @a owner/@a repo (a mirror's set-up: the App
   * pushes for them, so only someone who could push there themselves may point it there). With the App's own
   * sign-in (GITHUB_CLIENT_ID: the App's client), a user's token sees a repository only through the App's
   * installation on it, and with the user's own permission there. Throws MirrorConfigError saying why not.
   */
  async checkUserCanPush(userToken: string, owner: string, repo: string): Promise<void> {
    let permissions: { push?: boolean; admin?: boolean } | undefined;
    try {
      const r = await this.request("GET /repos/{owner}/{repo}", { owner, repo, headers: { authorization: `bearer ${userToken}` } });
      permissions = r.data.permissions;
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 404 || status === 403)
        throw new MirrorConfigError(`Your GitHub account can't reach ${owner}/${repo} through SharedCopper's GitHub App: install the App there (and have access to it yourself).`);
      if (status === 401) throw new MirrorConfigError("GitHub refused your GitHub sign-in's token (expired or revoked): sign in with GitHub again.");
      throw new MirrorConfigError(`GitHub didn't say whether you can push to ${owner}/${repo} (${status ?? "no answer"}): ${(e as Error).message}`);
    }
    if (!permissions?.push && !permissions?.admin) throw new MirrorConfigError(`Your GitHub account can't push to ${owner}/${repo}, so it can't be this project's mirror.`);
  }
}

export class GitHubAppMirror implements GitMirror {
  readonly kind = "github-app" as const;
  readonly label: string;
  readonly webUrl: string;
  readonly branch: string;
  private readonly app: InstallationTokens;
  private readonly owner: string;
  private readonly repo: string;

  constructor(app: InstallationTokens, fullName: string, branch: string) {
    this.app = app;
    [this.owner, this.repo] = fullName.split("/");
    this.webUrl = `${app.webUrl}/${this.owner}/${this.repo}`;
    this.label = labelOf(this.webUrl);
    this.branch = branch;
  }

  async remote(): Promise<MirrorRemote> {
    const password = await this.app.installationToken(this.owner, this.repo);
    return { url: `${this.webUrl}.git`, username: "x-access-token", password, branch: this.branch, label: this.label };
  }
}

// ---- The plain remote backend

export class TokenMirror implements GitMirror {
  readonly kind = "token" as const;
  readonly label: string;
  readonly webUrl: string;
  readonly branch: string;
  private readonly url: string;
  private readonly username: string;
  private readonly token: string;

  constructor(url: string, username: string, token: string, branch: string) {
    this.url = url;
    this.username = username;
    this.token = token;
    this.branch = branch;
    this.label = labelOf(url);
    this.webUrl = url.replace(/\.git$/, "");
  }

  async remote(): Promise<MirrorRemote> {
    return { url: this.url, username: this.username, password: this.token, branch: this.branch, label: this.label };
  }
}

/** Tokens at rest: AES-256-GCM with the server's key (MIRROR_KEY_FILE), bound to the project. */
export class MirrorSecrets {
  private readonly key: Buffer;

  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error(`MIRROR_KEY_FILE must hold 32 bytes, base64 (openssl rand -base64 32); it holds ${key.length}`);
    this.key = key;
  }

  static fromFile(path: string) {
    let text: string;
    try {
      text = readFileSync(path, "utf8").trim();
    } catch (e) {
      throw new Error(`MIRROR_KEY_FILE ${path}: ${(e as Error).message}`);
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) throw new Error(`MIRROR_KEY_FILE ${path} must hold 32 bytes, base64 (openssl rand -base64 32)`);
    return new MirrorSecrets(Buffer.from(text, "base64"));
  }

  seal(repo: string, secret: string) {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    c.setAAD(Buffer.from(repo, "utf8"));
    const data = Buffer.concat([c.update(secret, "utf8"), c.final()]);
    return `v1:${Buffer.concat([iv, c.getAuthTag(), data]).toString("base64")}`;
  }

  open(repo: string, sealed: string) {
    const raw = Buffer.from(sealed.replace(/^v1:/, ""), "base64");
    const d = createDecipheriv("aes-256-gcm", this.key, raw.subarray(0, 12));
    d.setAAD(Buffer.from(repo, "utf8"));
    d.setAuthTag(raw.subarray(12, 28));
    try {
      return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
    } catch {
      throw new GitError("SharedCopper can't read this mirror's token: MIRROR_KEY_FILE changed since it was set. Set the mirror again with its token.");
    }
  }
}

// ---- Config, status and schedule

/** A bad mirror setting (the API answers 400 with the message). */
export class MirrorConfigError extends Error {}

/** How the last sync went (git_mirrors.status). */
export interface MirrorStatus {
  at: number;
  /** retry: a render asked for one (FileGitBridge's renders branch); push: the GitHub App's webhook; github: GitHub
   *  said the repository was deleted (no sync ran). */
  trigger: "daily" | "named" | "api" | "new" | "retry" | "push" | "github";
  result: MirrorOutcome["result"] | "error";
  /** One line for people. */
  message: string;
  ours?: string;
  theirs?: string | null;
  branch?: string | null;
  lines?: string[];
  tags?: MirrorOutcome["tags"];
}

/** A project's mirror as the API shows it (never the token). */
export interface MirrorInfo {
  kind: MirrorKind;
  label: string;
  webUrl: string;
  branch: string;
  /** owner/name (GitHub App) or the remote URL and username (token). */
  repo?: string;
  url?: string;
  username?: string;
  createdAt: number;
  createdBy: string | null;
  lastAttempt: number | null;
  lastOk: number | null;
  /** ms since the epoch: the next scheduled sync. */
  nextAt: number;
  status: MirrorStatus | null;
}

const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const loopback = (host: string) => host === "localhost" || host === "[::1]" || /^127(\.\d{1,3}){3}$/.test(host);

/** A branch name git takes, other than SharedCopper's own dated branches. */
function branchOf(v: unknown) {
  if (v === undefined || v === null || v === "") return "master";
  if (typeof v !== "string" || !/^[A-Za-z0-9._/-]{1,100}$/.test(v) || /(^|\/)\.|\.\.|\/\/|^\/|\/$|\.lock$|\.$/.test(v))
    throw new MirrorConfigError(`branch must be a plain branch name, such as master or main (got ${JSON.stringify(v)})`);
  if (v.startsWith("sharedcopper/")) throw new MirrorConfigError("branch can't start with sharedcopper/ (SharedCopper uses those branches when the mirror has diverged)");
  return v;
}

/** The message a sync's outcome gets. */
function describe(o: MirrorOutcome, label: string) {
  switch (o.result) {
    case "pushed":
      return `Pushed to ${label}.`;
    case "up-to-date":
      return `Up to date with ${label}.`;
    case "imported":
      return `Imported new commits from ${label}.`;
    case "merged":
      return `Merged ${label}'s new commits (other files only) with SharedCopper's.`;
    case "diverged":
      return `Both sides have new commits: SharedCopper's are on branch ${o.branch} of ${label}.`;
    case "blocked":
      return `Can't import commits from ${label}. ${(o.lines.find((l) => l.startsWith("  ")) ?? o.lines[0] ?? "").trim()}`;
  }
}

export class MirrorService {
  private readonly db: MetaDb;
  private readonly bridge: FileGitBridge;
  private readonly has: (project: string) => boolean;
  private readonly app: InstallationTokens | null;
  private readonly secrets: MirrorSecrets | null;
  private readonly everyMs: number;
  private readonly soonMs: number;
  private readonly retryMs: number;
  private readonly log: (msg: string) => void;
  private readonly fail: (msg: string) => void;
  private timer: NodeJS.Timeout | null = null;
  private readonly soonTimers = new Map<string, NodeJS.Timeout>();
  private readonly pushTimers = new Map<string, NodeJS.Timeout>();
  private readonly retryTimers = new Map<string, NodeJS.Timeout>();
  private readonly running = new Map<string, Promise<MirrorStatus>>();
  private stopped = false;

  constructor(opts: {
    db: MetaDb;
    bridge: FileGitBridge;
    has: (project: string) => boolean;
    app: InstallationTokens | null;
    secrets: MirrorSecrets | null;
    everyMs: number;
    soonMs?: number;
    /** After a sync whose renders asked for a retry: default 10 minutes. */
    retryMs?: number;
    log?: (msg: string) => void;
    fail?: (msg: string) => void;
  }) {
    this.db = opts.db;
    this.bridge = opts.bridge;
    this.has = opts.has;
    this.app = opts.app;
    this.secrets = opts.secrets;
    this.everyMs = opts.everyMs;
    this.soonMs = opts.soonMs ?? 5000;
    this.retryMs = opts.retryMs ?? 10 * 60_000;
    this.log = opts.log ?? console.log;
    this.fail = opts.fail ?? console.error;
    // A mirror the server can't sync stops it at start-up, not silently each day
    for (const row of this.db.mirrors()) {
      if (row.kind === "github-app" && !this.app)
        throw new Error(`repo ${row.repoId} mirrors to ${row.repo} through the GitHub App, but GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY_FILE aren't set (docs/deploy.md, "Mirrors")`);
      if (row.kind === "token" && !this.secrets)
        throw new Error(`repo ${row.repoId} mirrors to ${row.url} with a token, but MIRROR_KEY_FILE isn't set: its token can't be read (docs/deploy.md, "Mirrors")`);
    }
  }

  /** A mirror belongs to its repo (the rows are per repo); the API and the bridge name the repo's project
   *  (one per repo today). */
  private repoOf(project: string): string {
    const repo = this.db.projectRepo(project);
    if (!repo) throw new MirrorConfigError(`There is no project ${project}.`);
    return repo;
  }

  /** The project a mirror row's repo holds (the first, today's only one), or null. */
  private projectOf(row: MirrorRow): string | null {
    return this.db.repoProjects(row.repoId)[0] ?? null;
  }

  /** Start the schedule: every mirror whose last attempt is older than the interval syncs now. */
  start() {
    this.schedule(0);
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    for (const t of [...this.soonTimers.values(), ...this.pushTimers.values(), ...this.retryTimers.values()]) clearTimeout(t);
    await Promise.allSettled(this.running.values());
  }

  private mirrorOf(row: MirrorRow): GitMirror {
    if (row.kind === "github-app") {
      if (!this.app) throw new GitError("This server has no GitHub App (GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY_FILE).");
      return new GitHubAppMirror(this.app, row.repo!, row.branch);
    }
    if (!this.secrets) throw new GitError("This server has no MIRROR_KEY_FILE: the mirror's token can't be read.");
    return new TokenMirror(row.url!, row.username ?? "oauth2", this.secrets.open(row.repoId, row.secret!), row.branch);
  }

  private infoOf(row: MirrorRow): MirrorInfo {
    const m =
      row.kind === "github-app"
        ? { label: labelOf(`${this.app?.webUrl ?? "https://github.com"}/${row.repo}`), webUrl: `${this.app?.webUrl ?? "https://github.com"}/${row.repo}` }
        : { label: labelOf(row.url!), webUrl: row.url!.replace(/\.git$/, "") };
    return {
      kind: row.kind,
      ...m,
      branch: row.branch,
      ...(row.kind === "github-app" ? { repo: row.repo! } : { url: row.url!, username: row.username ?? "oauth2" }),
      createdAt: row.createdAt,
      createdBy: row.createdBy,
      lastAttempt: row.lastAttempt,
      lastOk: row.lastOk,
      nextAt: (row.lastAttempt ?? row.createdAt) + this.everyMs,
      status: (row.status as MirrorStatus | null) ?? null,
    };
  }

  info(project: string): MirrorInfo | null {
    const repo = this.db.projectRepo(project);
    const row = repo ? this.db.mirror(repo) : undefined;
    return row ? this.infoOf(row) : null;
  }

  /**
   * Set a project's mirror from the API's JSON: {kind: "github-app", repo: "owner/name"} or
   * {kind: "token", url: "https://host/owner/name.git", token, username?}, and branch? (master), by?.
   * Syncs it right away (in the background).
   */
  set(project: string, body: Record<string, unknown>): MirrorInfo {
    const branch = branchOf(body.branch);
    const by = typeof body.by === "string" ? body.by.trim().slice(0, 64) || null : null;
    const base = { repoId: this.repoOf(project), branch, createdAt: Date.now(), createdBy: by, lastAttempt: null, lastOk: null, status: null };
    let row: MirrorRow;
    if (body.kind === "github-app") {
      if (!this.app) throw new MirrorConfigError("This server has no GitHub App. Set GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY_FILE (docs/deploy.md), or use kind \"token\".");
      const repo = typeof body.repo === "string" ? body.repo.trim().replace(/\.git$/, "") : "";
      if (!REPO.test(repo)) throw new MirrorConfigError(`repo must be a GitHub repository as owner/name (got ${JSON.stringify(body.repo)})`);
      row = { ...base, kind: "github-app", repo, url: null, username: null, secret: null };
    } else if (body.kind === "token") {
      if (!this.secrets) throw new MirrorConfigError("This server has no MIRROR_KEY_FILE to keep the token encrypted (docs/deploy.md).");
      const raw = typeof body.url === "string" ? body.url.trim() : "";
      let u: URL;
      try {
        u = new URL(raw);
      } catch {
        throw new MirrorConfigError(`url must be the repository's HTTPS URL, such as https://gitlab.com/owner/name.git (got ${JSON.stringify(body.url)})`);
      }
      if (!(u.protocol === "https:" || (u.protocol === "http:" && loopback(u.hostname))))
        throw new MirrorConfigError(`url must be an https:// URL (got ${u.protocol}//...)`);
      if (u.username || u.password) throw new MirrorConfigError("Put the token in token, not in the URL.");
      if (u.search || u.hash || u.pathname.split("/").filter(Boolean).length < 1) throw new MirrorConfigError("url must be a repository's URL, with no query or fragment.");
      const token = typeof body.token === "string" ? body.token.trim() : "";
      if (!token || token.length > 4096 || /\s/.test(token)) throw new MirrorConfigError("token is required: the host's access token with permission to push.");
      const username = body.username === undefined || body.username === null || body.username === "" ? "oauth2" : body.username;
      if (typeof username !== "string" || !/^[^\s:]{1,100}$/.test(username)) throw new MirrorConfigError("username must be one word without spaces or colons.");
      row = { ...base, kind: "token", repo: null, url: u.href, username, secret: this.secrets.seal(base.repoId, token) };
    } else throw new MirrorConfigError(`kind must be "github-app" or "token" (got ${JSON.stringify(body.kind)})`);
    this.db.setMirror(row);
    this.log(`mirror ${project}: set to ${this.infoOf(row).label} (${row.kind}, branch ${branch})${by ? ` by ${by}` : ""}`);
    void this.sync(project, "new").catch(() => undefined);
    return this.infoOf(row);
  }

  remove(project: string) {
    const removed = this.db.removeMirror(this.repoOf(project));
    if (removed) this.log(`mirror ${project}: removed`);
    return removed;
  }

  /** A version was named: sync the project's mirror in a moment (a burst of names syncs once). */
  soon(project: string) {
    const repo = this.db.projectRepo(project);
    if (this.stopped || !repo || !this.db.mirror(repo)) return;
    clearTimeout(this.soonTimers.get(project));
    const t = setTimeout(() => {
      this.soonTimers.delete(project);
      void this.sync(project, "named").catch(() => undefined);
    }, this.soonMs);
    t.unref();
    this.soonTimers.set(project, t);
  }

  /**
   * GitHub says a push to @a fullName (owner/name) moved @a ref to @a after (github-webhook.ts): each project whose
   * GitHub App mirror is that repository's branch syncs in a moment (a burst of pushes syncs once), unless @a after
   * is what SharedCopper's last sync left there (its own push, coming back). The projects that will sync.
   */
  pushed(fullName: string, ref: string, after: string): string[] {
    if (this.stopped) return [];
    const out: string[] = [];
    for (const row of this.db.mirrors()) {
      if (row.kind !== "github-app" || row.repo?.toLowerCase() !== fullName.toLowerCase() || ref !== `refs/heads/${row.branch}`) continue;
      const project = this.projectOf(row);
      if (!project || !this.has(project)) continue;
      out.push(project);
      clearTimeout(this.pushTimers.get(project));
      const t = setTimeout(() => {
        this.pushTimers.delete(project);
        const now = this.db.mirror(row.repoId);
        const last = now?.status as MirrorStatus | null | undefined;
        if (!now || (last && last.result !== "error" && last.ours === after)) return;
        void this.sync(project, "push").catch(() => undefined);
      }, this.soonMs);
      t.unref();
      this.pushTimers.set(project, t);
    }
    return out;
  }

  /** The GitHub App mirrors of repository @a fullName (owner/name, in any case) with their projects. */
  private githubMirrors(fullName: string): { row: MirrorRow; project: string }[] {
    const out: { row: MirrorRow; project: string }[] = [];
    for (const row of this.db.mirrors()) {
      if (row.kind !== "github-app" || row.repo?.toLowerCase() !== fullName.toLowerCase()) continue;
      const project = this.projectOf(row);
      if (project) out.push({ row, project });
    }
    return out;
  }

  /** GitHub says repository @a from is now @a to (renamed or transferred): its mirrors follow. The projects. */
  moved(from: string, to: string): string[] {
    if (!REPO.test(to)) return [];
    return this.githubMirrors(from).map(({ row, project }) => {
      this.db.setMirrorRepo(row.repoId, to);
      this.log(`mirror ${project}: ${row.repo} is now ${to} on GitHub`);
      return project;
    });
  }

  /** GitHub says repository @a fullName was deleted: its mirrors' status says so until they're removed or set
   *  elsewhere (their syncs fail meanwhile). The projects. */
  deleted(fullName: string): string[] {
    return this.githubMirrors(fullName).map(({ row, project }) => {
      const status: MirrorStatus = { at: Date.now(), trigger: "github", result: "error", message: `${row.repo} was deleted on GitHub. Remove this mirror, or set it to another repository.` };
      this.db.setMirrorSync(row.repoId, { status });
      this.fail(`mirror ${project}: ${status.message}`);
      return project;
    });
  }

  /** A render asked for a retry: sync the project's mirror once more in retryMs. */
  private retry(project: string) {
    if (this.stopped) return;
    clearTimeout(this.retryTimers.get(project));
    const t = setTimeout(() => {
      this.retryTimers.delete(project);
      const repo = this.db.projectRepo(project);
      if (repo && this.db.mirror(repo)) void this.sync(project, "retry").catch(() => undefined);
    }, this.retryMs);
    t.unref();
    this.retryTimers.set(project, t);
  }

  /** Sync the project's mirror now (one at a time per project: a second call waits for the first, then runs). */
  sync(project: string, trigger: MirrorStatus["trigger"]): Promise<MirrorStatus> {
    const prev = this.running.get(project) ?? Promise.resolve(null);
    const next = prev.catch(() => null).then(() => this.syncNow(project, trigger));
    this.running.set(project, next);
    void next.finally(() => {
      if (this.running.get(project) === next) this.running.delete(project);
    }).catch(() => undefined);
    return next;
  }

  private async syncNow(project: string, trigger: MirrorStatus["trigger"]): Promise<MirrorStatus> {
    const repo = this.repoOf(project);
    const row = this.db.mirror(repo);
    if (!row) throw new MirrorConfigError("This project has no mirror.");
    const started = Date.now();
    this.db.setMirrorSync(repo, { lastAttempt: started });
    let status: MirrorStatus;
    let label = this.infoOf(row).label;
    try {
      const mirror = this.mirrorOf(row);
      label = mirror.label;
      const o = await this.bridge.syncMirror(project, await mirror.remote(), new Date(started));
      status = { at: started, trigger, result: o.result, message: describe(o, label), ours: o.ours, theirs: o.theirs, branch: o.branch, lines: o.lines, tags: o.tags };
      // Once: a retry that asks again waits for the daily sync
      if (o.retry && trigger !== "retry") this.retry(project);
    } catch (e) {
      const message = e instanceof GitError ? e.message : `SharedCopper couldn't sync with ${label}: ${(e as Error).message}`;
      if (!(e instanceof GitError)) this.fail(`mirror ${project}: ${(e as Error).stack ?? e}`);
      status = { at: started, trigger, result: "error", message };
    }
    // The mirror may have been removed or replaced meanwhile: record only on the same one
    const now = this.db.mirror(repo);
    if (now && now.createdAt === row.createdAt)
      this.db.setMirrorSync(repo, { status, ...(status.result === "error" || status.result === "blocked" ? {} : { lastOk: started }) });
    (status.result === "error" || status.result === "blocked" || status.result === "diverged" ? this.fail : this.log)(`mirror ${project} (${trigger}): ${status.result}: ${status.message}`);
    this.schedule();
    return status;
  }

  /** Wake for the next mirror due (now when @a inMs is 0). */
  private schedule(inMs?: number) {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    const rows = this.db.mirrors();
    const due = rows.map((r) => (r.lastAttempt ?? 0) + this.everyMs);
    const wait = inMs ?? (due.length ? Math.max(0, Math.min(...due) - Date.now()) : 3600_000);
    // At most an hour (a timer's limit is 24.8 days; new mirrors sync when they are set)
    this.timer = setTimeout(() => void this.tick(), Math.min(Math.max(wait, 1000), 3600_000));
    this.timer.unref();
  }

  private async tick() {
    this.timer = null;
    for (const row of this.db.mirrors()) {
      if (this.stopped) return;
      const project = this.projectOf(row);
      if ((row.lastAttempt ?? 0) + this.everyMs > Date.now() || !project || !this.has(project)) continue;
      await this.sync(project, "daily").catch(() => undefined);
    }
    this.schedule();
  }
}
