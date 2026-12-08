// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Repo routes (plans/repo-model.md "URL scheme and canonicalization"; plans/accounts-phase2.md step 4):
//
//   /<org>/<repo>[/<project path>]          a page: the app's shell (app/src/repo-urls.ts says which document)
//   /<org>/<repo>/-/board[/<project path>]  a project's board alone (a page)
//   /<org>/<repo>/-/raw/<ref>/<path>        a file's bytes as git has them (the newest commit SharedCopper made
//                                           or took: reading never commits live edits)
//   /<org>/<repo>/-/blob/<ref>/<path>       the file viewer: on the default branch, a project's directory → its
//                                           page; the bytes for an image (Sec-Fetch-Dest: image) or ?raw=1;
//                                           otherwise /-/raw (no viewer yet: B3d)
//   /<org>/<repo>/-/tree/<ref>[/<path>]     on the default branch, the repo or a project's directory → its page;
//                                           otherwise 404 (no file browser yet: B3d, accounts-phase2.md step 6)
//   /<org>/<repo>.git/...                   git smart HTTP: the repo's KiCad project (git.ts)
//   GET /api/repos/<org>/<repo>             the repo and its documents' URLs (RepoInfo)
//
// Canonical URLs: a renamed or transferred repo's old name (repo_slug_redirects) answers 301 (GET, HEAD) or
// 308 (anything else: a git push) to the same path under its new one; a route-shape alias answers 302 (307 for
// anything but GET and HEAD): /<org>/<repo>/<path>?ref=<ref> → /-/tree/<ref>/<path> (the page itself for the
// default branch), a file's path → /-/blob/<default>/<path>, /<org>/<repo>/info/refs and /git-*-pack →
// /<org>/<repo>.git/.... The old /p/<id>, /b/<id> and /git/<id> are gone, with no aliases (repo-model.md).
//
// A <ref> is a branch or tag (the longest name in repo_refs the path starts with; the default branch's before
// git has any) or a commit id (7–40 hex digits; all 40 pin the bytes: class `immutable` once readable).
//
// Who may read: step 5 (accounts-phase2.md). Until then readableSignedOut() is false for every repo and every
// response here is class `private` (http.ts); repoCacheHeaders() gives `public` / `immutable` once it isn't.
// A repo that doesn't exist and, after step 5, one the viewer can't read are the same 404.

import type { IncomingMessage, ServerResponse } from "node:http";
import { extname } from "node:path";
import { pageUrls, repoBase, resolvePage, type RepoInfo } from "../../app/src/repo-urls.ts";
import type { AccountsDb, Repo, RepoRef } from "./accounts-db.ts";
import type { MetaDb } from "./db.ts";
import type { GitBridge } from "./git.ts";
import { cacheHeaders, isolation, json, repoCacheHeaders } from "./http.ts";
import { slugProblem } from "./slugs.ts";

export interface RepoHttp {
  accounts: AccountsDb;
  db: MetaDb;
  git: GitBridge | null;
  /** Serve the app's page (index.html, class `shell`); false: this server has no app. */
  shell(req: IncomingMessage, res: ServerResponse): boolean;
}

/** Whether repo @a repo can be read signed out. Step 5: PUBLIC_REPOS=allow, its org allows public repos, and
 *  it is public. Until then: no repo (and every repo response is `private`). */
export function readableSignedOut(_repo: Repo): boolean {
  return false;
}

/** The caching headers of repo @a repo's data (@a immutable: its URL pins the bytes). */
export const repoHeaders = (repo: Repo, immutable = false) =>
  repoCacheHeaders({ repoId: repo.id, orgId: repo.orgId, readableSignedOut: readableSignedOut(repo), immutable });

/** The canonical page URLs of the documents in repos @a repoIds (app/src/repo-urls.ts pageUrls), by repo. */
export async function repoUrls(d: Pick<RepoHttp, "accounts" | "db">, repoIds: readonly string[]) {
  const names = await d.accounts.repoNames(repoIds);
  const out = new Map<string, ReturnType<typeof pageUrls>>();
  for (const [id, n] of names) out.set(id, pageUrls(repoBase(n.org, n.repo), d.db.repoContent(id)));
  return out;
}

/** The branch, tag or commit at the start of @a segs (a /-/tree, /-/blob or /-/raw path), and the path after it. */
export function splitRef(
  refs: readonly Pick<RepoRef, "refName" | "kind">[],
  defaultBranch: string,
  segs: readonly string[],
): { rev: string; name: string; path: string; isDefault: boolean; pinned: boolean } | null {
  const full = new Map<string, string>([[defaultBranch, `refs/heads/${defaultBranch}`]]);
  // (A branch wins over a tag of the same name)
  for (const r of refs) {
    const short = r.refName.replace(/^refs\/(heads|tags)\//, "");
    if (short !== r.refName && (!full.has(short) || r.kind === "branch")) full.set(short, r.refName);
  }
  for (let n = segs.length; n >= 1; n--) {
    const name = segs.slice(0, n).join("/");
    const rev = full.get(name);
    if (rev) return { rev, name, path: segs.slice(n).join("/"), isDefault: rev === `refs/heads/${defaultBranch}`, pinned: false };
  }
  if (segs[0] && /^[0-9a-f]{7,40}$/.test(segs[0])) return { rev: segs[0], name: segs[0], path: segs.slice(1).join("/"), isDefault: false, pinned: segs[0].length === 40 };
  return null;
}

/** The images a raw file is served as (by extension); anything else is text/plain, or bytes when it has a NUL. */
const RAW_TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".avif": "image/avif", ".bmp": "image/bmp", ".ico": "image/x-icon", ".svg": "image/svg+xml",
};

export function rawType(path: string, bytes: Uint8Array): string {
  return RAW_TYPES[extname(path).toLowerCase()] ?? (bytes.subarray(0, 8000).includes(0) ? "application/octet-stream" : "text/plain; charset=utf-8");
}

/** A repo's files are its users' (anything): never a page of this origin, never running a script (an SVG's). */
const RAW_CSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox";

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const under = (path: string) => (path ? `/${encodePath(path)}` : "");
const readOnly = (req: IncomingMessage) => req.method === "GET" || req.method === "HEAD";

function text(res: ServerResponse, status: number, body: string) {
  res.writeHead(status, { ...isolation, "Content-Type": "text/plain; charset=utf-8", ...cacheHeaders("private") });
  res.end(body);
}

function redirect(res: ServerResponse, status: number, to: string) {
  res.writeHead(status, { ...isolation, Location: to, ...cacheHeaders("private") });
  res.end();
}

/** A renamed or transferred repo: 301, or 308 to keep the method (a push). */
const moved = (req: IncomingMessage, res: ServerResponse, to: string) => redirect(res, readOnly(req) ? 301 : 308, to);
/** A route-shape alias: 302, or 307 to keep the method. */
const alias = (req: IncomingMessage, res: ServerResponse, to: string) => redirect(res, readOnly(req) ? 302 : 307, to);

/** Answer @a req if it is one of these routes (@a parts: its path's segments, decoded); whether it was. */
export async function repoRoute(d: RepoHttp, req: IncomingMessage, res: ServerResponse, parts: string[], url: URL): Promise<boolean> {
  if (parts[0] === "api" && parts[1] === "repos") {
    await repoApi(d, req, res, parts);
    return true;
  }
  if (parts.length < 2 || slugProblem(parts[0])) return false;
  const dotGit = /^(.+)\.git$/.exec(parts[1]);
  const slug = dotGit ? dotGit[1] : parts[1];
  if (slugProblem(slug)) return false;

  const found = await d.accounts.repoByPath(parts[0], slug);
  if (!found) {
    text(res, 404, `no repo ${parts[0]}/${slug}\n`);
    return true;
  }
  const { repo } = found;
  const name = (await d.accounts.repoNames([repo.id])).get(repo.id);
  if (!name) throw new Error(`repo ${repo.id} has no organization`);
  const base = repoBase(name.org, name.repo);
  if (found.redirect) {
    // The same path under the new name (as sent: still encoded)
    const restRaw = url.pathname.split("/").slice(3).join("/");
    moved(req, res, `${base}${dotGit ? ".git" : ""}${restRaw ? `/${restRaw}` : ""}${url.search}`);
    return true;
  }

  const rest = parts.slice(2);
  if (dotGit) {
    await gitRequest(d, req, res, repo, rest.join("/"), url);
    return true;
  }
  // git's paths without .git
  const gitPath = rest.join("/");
  if ((gitPath === "info/refs" && url.searchParams.has("service")) || gitPath === "git-upload-pack" || gitPath === "git-receive-pack") {
    alias(req, res, `${base}.git/${gitPath}${url.search}`);
    return true;
  }
  if (rest[0] === "-") {
    await chrome(d, req, res, repo, base, rest.slice(1), url);
    return true;
  }
  const ref = url.searchParams.get("ref");
  if (ref !== null) {
    const query = new URLSearchParams(url.searchParams);
    query.delete("ref");
    const search = query.size ? `?${query}` : "";
    alias(req, res, ref === repo.defaultBranch ? `${base}${under(gitPath)}${search}` : `${base}/-/tree/${encodePath(ref)}${under(gitPath)}${search}`);
    return true;
  }
  page(d, req, res, repo, base, gitPath, false, url);
  return true;
}

/** A page (the app's shell) for the project or board at @a path, if the repo has one there. */
function page(d: RepoHttp, req: IncomingMessage, res: ServerResponse, repo: Repo, base: string, path: string, board: boolean, url: URL) {
  if (!readOnly(req)) return json(res, 405, { error: "method not allowed" });
  if (resolvePage(d.db.repoContent(repo.id), path, board)) {
    if (!d.shell(req, res)) text(res, 404, "this server has no web app (APP_DIR)\n");
    return;
  }
  // A file's path on the default branch: its viewer
  if (!board && path) return alias(req, res, `${base}/-/blob/${encodePath(repo.defaultBranch)}${under(path)}${url.search}`);
  text(res, 404, board ? "no board there\n" : "this repo has no page of its own yet: open one of its projects\n");
}

/** /<org>/<repo>/-/<what>/... */
async function chrome(d: RepoHttp, req: IncomingMessage, res: ServerResponse, repo: Repo, base: string, segs: string[], url: URL) {
  const [what, ...more] = segs;
  if (what === "board") return page(d, req, res, repo, base, more.join("/"), true, url);
  if (what !== "tree" && what !== "blob" && what !== "raw") return text(res, 404, "not a repo page\n");
  if (!readOnly(req)) return json(res, 405, { error: "method not allowed" });
  const r = splitRef(await d.accounts.refs(repo.id), repo.defaultBranch, more);
  if (!r) return text(res, 404, `no branch, tag or commit ${more[0] ?? ""}\n`);
  const projectPage = r.isDefault && (r.path === "" || resolvePage(d.db.repoContent(repo.id), r.path, false) !== null);
  if (what === "tree") {
    if (projectPage) return alias(req, res, `${base}${under(r.path)}${url.search}`);
    return text(res, 404, "no file browser yet\n");
  }
  if (what === "blob") {
    const rawWanted = url.searchParams.get("raw") === "1" || req.headers["sec-fetch-dest"] === "image";
    if (!rawWanted && projectPage && r.path) return alias(req, res, `${base}${under(r.path)}${url.search}`);
    if (!rawWanted) return alias(req, res, `${base}/-/raw/${encodePath(r.name)}${under(r.path)}${url.search}`);
  }
  return raw(d, req, res, repo, r.rev, r.path, r.pinned);
}

/** The repo's KiCad project, which its git repository is (one per repo today: git.ts's unit is the project). */
function gitProject(d: RepoHttp, repo: Repo): { id: string } | { error: string } {
  if (!d.git) return { error: "this server has no git remote" };
  const { projects } = d.db.repoContent(repo.id);
  if (projects.length === 1) return projects[0];
  return { error: projects.length ? "this repo has several KiCad projects: their git remote is still to come" : "this repo has no KiCad project: a board uploaded alone has no git remote" };
}

async function raw(d: RepoHttp, req: IncomingMessage, res: ServerResponse, repo: Repo, rev: string, path: string, pinned: boolean) {
  if (!path) return text(res, 404, "no file there\n");
  const project = gitProject(d, repo);
  if ("error" in project) return text(res, 404, `${project.error}\n`);
  const file = await d.git!.file(project.id, rev, path);
  if (!file) return text(res, 404, "no file there\n");
  const etag = `"${file.sha}"`;
  const headers: Record<string, string> = {
    ...isolation,
    "Content-Type": rawType(path, file.bytes),
    "Content-Security-Policy": RAW_CSP,
    ETag: etag,
    ...repoHeaders(repo, pinned),
  };
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  res.writeHead(200, { ...headers, "Content-Length": String(file.bytes.length) });
  res.end(req.method === "HEAD" ? undefined : file.bytes);
}

async function gitRequest(d: RepoHttp, req: IncomingMessage, res: ServerResponse, repo: Repo, rest: string, url: URL) {
  const project = gitProject(d, repo);
  if ("error" in project) return text(res, 404, `${project.error}\n`);
  return d.git!.handle(req, res, project.id, rest, url.searchParams);
}

/** GET /api/repos/<org>/<repo>: RepoInfo (a renamed repo's old name finds it: its url says the new one). */
async function repoApi(d: RepoHttp, req: IncomingMessage, res: ServerResponse, parts: string[]) {
  if (parts.length !== 4) return json(res, 404, { error: "unknown endpoint" });
  if (!readOnly(req)) return json(res, 405, { error: "method not allowed" });
  const found = await d.accounts.repoByPath(parts[2], parts[3]);
  if (!found) return json(res, 404, { error: `no repo ${parts[2]}/${parts[3]}` });
  const { repo } = found;
  const name = (await d.accounts.repoNames([repo.id])).get(repo.id);
  if (!name) throw new Error(`repo ${repo.id} has no organization`);
  const base = repoBase(name.org, name.repo);
  const content = d.db.repoContent(repo.id);
  const urls = pageUrls(base, content);
  const info: RepoInfo = {
    id: repo.id,
    org: name.org,
    slug: name.repo,
    name: repo.name,
    description: repo.description,
    visibility: repo.visibility,
    defaultBranch: repo.defaultBranch,
    url: base,
    gitUrl: urls.gitUrl,
    projects: content.projects.map((p) => ({ ...p, ...urls.projects.get(p.id)! })),
    boards: content.boards.map((b) => ({ ...b, url: urls.boards.get(b.id)! })),
  };
  json(res, 200, info, repoHeaders(repo));
}
