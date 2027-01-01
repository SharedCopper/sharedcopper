// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The files of somebody's git repository as a zip, for a new project made from its address (New repository, "Git repository"):
// POST /api/git-zip. The page then treats the zip like one that was dropped on it, so choosing a project in it and converting
// another tool's design are the same code.
//
// The address comes from whoever is signed in, so this server only goes where anyone could: https, no address of a private
// network (the name is looked up once, and git is told to connect to what it was then), no redirects, a limit on size and time.
// A token is used for this one fetch and not kept.

import { spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPrivate } from "./catalog.ts";
import { baseEnv, configEnv, MOVED } from "./git.ts";

const TIMEOUT_MS = 120_000;
const AT_ONCE = 3;
/** git's word for an answer that sends it elsewhere, which it doesn't follow here. */

export class GitFetchError extends Error {
  readonly status: number;
  constructor(message: string, status = 422) {
    super(message);
    this.status = status;
  }
}

export interface GitZip {
  /** The repository's name. */
  name: string;
  branch: string;
  commit: string;
  zip: Buffer;
}

export interface GitFetchRequest {
  url: string;
  /** The default branch, if none is given. */
  branch?: string;
  token?: string;
}

async function sizeOf(dir: string): Promise<number> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => []);
  const sizes = await Promise.all(entries.map((e) => (e.isFile() ? stat(join(e.parentPath, e.name)).then((s) => s.size, () => 0) : 0)));
  return sizes.reduce((n, s) => n + s, 0);
}

/** What of its own network this server goes to for somebody: @a loopback, http to this computer (the tests'), and the
 *  @a hosts that its settings name (GIT_PRIVATE_HOSTS). */
export interface Near {
  loopback?: boolean;
  hosts?: readonly string[];
}

/** Whether @a url is http to this computer, where that's allowed. */
export const isLoopback = (url: URL, near: Near) => !!near.loopback && url.protocol === "http:" && url.hostname === "127.0.0.1";

/** Settings that keep git at the address @a url has now: no private one (but @a near), and none it's sent on to. */
export async function reach(url: URL, near: Near): Promise<[string, string][]> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const at = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (!at.length) throw new GitFetchError(`Couldn't find ${host}. Check the address, and try again.`);
  if (!isLoopback(url, near) && !near.hosts?.includes(host) && at.some(isPrivate)) throw new GitFetchError(`${host} is on a private network, which this server can't reach.`);
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return [
    ["http.followRedirects", "false"],
    ...(isIP(host) ? [] : ([["http.curloptResolve", `${host}:${port}:${at.map((a) => (isIP(a) === 6 ? `[${a}]` : a)).join(",")}`]] as [string, string][])),
  ];
}

export class GitFetcher {
  private running = 0;
  private readonly git: string;
  private readonly maxBytes: number;
  private readonly near: Near;

  constructor(opts: { git?: string; maxBytes: number } & Near) {
    this.git = opts.git ?? "git";
    this.maxBytes = opts.maxBytes;
    this.near = { loopback: opts.loopback, hosts: opts.hosts };
  }

  async zip(req: GitFetchRequest): Promise<GitZip> {
    const url = this.address(req.url);
    const branch = req.branch?.trim() || undefined;
    if (branch && (branch.startsWith("-") || /[\x00-\x20~^:?*[\\]|\.\.|@\{/.test(branch))) throw new GitFetchError(`"${branch}" isn't a valid branch name.`, 400);
    if (this.running >= AT_ONCE) throw new GitFetchError("Other repositories are being downloaded right now. Try again in a minute.", 503);
    this.running++;
    const dir = await mkdtemp(join(tmpdir(), "sharedcopper-git-"));
    try {
      const env = await this.env(url, req.token?.trim() || undefined);
      const repo = join(dir, "repo.git");
      const clone = (from: string) =>
        this.run(["clone", "--quiet", "--bare", "--depth", "1", "--single-branch", "--no-tags", "--template=", ...(branch ? ["--branch", branch] : []), "--", from, repo], env, dir);
      let got = await clone(url.href);
      // (GitLab sends a page's address on to the one with .git)
      if (got.code !== 0 && MOVED.test(got.stderr) && !url.pathname.endsWith(".git")) got = await clone(`${url.href.replace(/\/+$/, "")}.git`);
      if (got.code !== 0) throw new GitFetchError(this.reason(got.stderr, url, branch, !!req.token?.trim()));
      const at = await this.run(["--git-dir", repo, "rev-parse", "--verify", "--quiet", "HEAD"], env);
      if (at.code !== 0) throw new GitFetchError("The repository is empty.");
      const name = decodeURIComponent(url.pathname.replace(/\/+$/, "").split("/").at(-1)!).replace(/\.git$/i, "");
      const [head, zip] = await Promise.all([
        this.run(["--git-dir", repo, "rev-parse", "--abbrev-ref", "HEAD"], env),
        this.run(["--git-dir", repo, "archive", "--format=zip", `--prefix=${name}/`, "HEAD"], env),
      ]);
      if (zip.code !== 0) throw new Error(`git archive: exit ${zip.code}: ${zip.stderr.trim()}`);
      return { name, branch: head.stdout.toString().trim(), commit: at.stdout.toString().trim(), zip: zip.stdout };
    } finally {
      this.running--;
      await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch((e) => console.warn(`git-fetch: ${dir} is left behind: ${(e as Error).message}`));
    }
  }

  private address(text: string) {
    let url: URL;
    try {
      url = new URL(text.trim());
    } catch {
      throw new GitFetchError("Enter the repository's web address, such as https://github.com/owner/name.", 400);
    }
    if (url.protocol !== "https:" && !isLoopback(url, this.near)) throw new GitFetchError("The address must start with https://.", 400);
    if (url.username || url.password) throw new GitFetchError("Leave your username and password out of the address, and enter an access token instead.", 400);
    if (url.pathname.length < 2) throw new GitFetchError("That's only a site's address. Enter a repository's address, such as https://github.com/owner/name.", 400);
    url.search = "";
    url.hash = "";
    return url;
  }

  private async env(url: URL, token: string | undefined): Promise<NodeJS.ProcessEnv> {
    const only = await reach(url, this.near);
    return {
      ...baseEnv(),
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_LFS_SKIP_SMUDGE: "1",
      ...configEnv([
        ["credential.helper", ""],
        ...(token ? ([[`http.${url.origin}/.extraHeader`, `Authorization: Basic ${Buffer.from(`git:${token}`).toString("base64")}`]] as [string, string][]) : []),
        ["protocol.allow", "never"],
        [`protocol.${url.protocol.slice(0, -1)}.allow`, "always"],
        ...only,
        ["transfer.fsckObjects", "true"],
        ["http.lowSpeedLimit", "1000"],
        ["http.lowSpeedTime", "30"],
      ]),
    };
  }

  /** git, with what it writes limited: to stdout, and (@a dir) to the disk. */
  private run(args: string[], env: NodeJS.ProcessEnv, dir?: string): Promise<{ code: number; stdout: Buffer; stderr: string }> {
    return new Promise((ok, fail) => {
      const p = spawn(this.git, args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      let stopped: GitFetchError | null = null;
      const stop = (why: GitFetchError) => {
        stopped ??= why;
        p.kill("SIGKILL");
      };
      const tooBig = () => stop(new GitFetchError(`The repository is over ${Math.round(this.maxBytes / 1024 / 1024)} MB, this server's limit. Download it to your computer, then choose the project's folder under Upload files.`, 413));
      const late = setTimeout(() => stop(new GitFetchError("The repository took too long to download. Download it to your computer, then choose the project's folder under Upload files.", 504)), TIMEOUT_MS);
      const watch = dir ? setInterval(() => void sizeOf(dir).then((n) => n > this.maxBytes && tooBig()), 500) : undefined;
      const out: Buffer[] = [];
      let size = 0;
      let err = "";
      p.stdout.on("data", (d: Buffer) => {
        size += d.length;
        if (size > this.maxBytes) tooBig();
        else out.push(d);
      });
      p.stderr.on("data", (d: Buffer) => (err = (err + d.toString()).slice(-4000)));
      const done = () => {
        clearTimeout(late);
        clearInterval(watch);
      };
      p.on("error", (e) => {
        done();
        fail(e);
      });
      p.on("close", (code) => {
        done();
        if (stopped) fail(stopped);
        else ok({ code: code ?? -1, stdout: Buffer.concat(out), stderr: err });
      });
    });
  }

  private reason(stderr: string, url: URL, branch: string | undefined, token: boolean) {
    if (/Remote branch .* not found/i.test(stderr)) return `The repository has no branch named ${branch}.`;
    if (MOVED.test(stderr)) return "The repository has moved. Open its page in a browser, and copy the address from there.";
    if (/could not read Username|Authentication failed|returned error: 40[134]|not found/i.test(stderr))
      return token
        ? "The access token wasn't accepted, or there's no repository at this address."
        : "There's no public repository at this address. If it's private, enter an access token that can read it.";
    console.warn(`git-fetch ${url.host}: ${stderr.trim().split("\n").at(-1)}`);
    if (/not valid: is this a git repository/i.test(stderr)) return "There's no Git repository at this address.";
    return `Couldn't download the repository from ${url.host}. Check the address, and try again.`;
  }
}
