// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Repo routes (plans/repo-model.md "URL scheme and canonicalization"; plans/accounts-phase2.md step 4; folders:
// plans/orgs-and-folders.md). A repo's <path> is its org, the folders it's in, and its own name:
// /<org>/<folder>/<subfolder>/<repo>; the walk (accounts-db.ts resolve) takes folders until it meets a repo, and
// what's after the repo is the rest. Below, <repo path> is that whole path.
//
//   /<repo path>[/<project path>]          a page: the app's shell (app/src/repo-urls.ts says which document)
//   /<repo path>/-/board[/<project path>]  a project's board alone (a page)
//   /<repo path>/-/symbols/<path>          a symbol library's editor (a page); ?kicad=<name>: one of KiCad's
//   /<repo path>/-/footprints/<path>       a footprint library's, the same
//   /<repo path>/-/symbols[/<project path>], /-/footprints[/<project path>]: every library a project uses (a page)
//   /<repo path>/-/settings                the repo's settings (a page: the account pages)
//   /<repo path>/-/raw/<ref>/<path>        a file's bytes as git has them (the newest commit SharedCopper made
//                                          or took: reading never commits live edits)
//   /<repo path>/-/blob/<ref>/<path>       the file viewer: on the default branch, a project's directory → its
//                                          page; the bytes for an image (Sec-Fetch-Dest: image) or ?raw=1;
//                                          otherwise /-/raw (no viewer yet: B3d)
//   /<repo path>/-/tree/<ref>[/<path>]     on the default branch, the repo or a project's directory → its page;
//                                          otherwise 404 (no file browser yet: B3d, accounts-phase2.md step 6)
//   /<repo path>.git/...                   git smart HTTP: the repo's KiCad project (git.ts)
//   /<org>/<folder path>                   a folder's page (the account pages), for who may see it
//   GET /api/repos/<repo path>[/<project path>]  the repo and its documents' URLs (RepoInfo): the same for everyone
//   GET /api/repos                          a server admin, every repo; signed in, the viewer's repos; signed out, the public ones
//   PATCH /api/repos/<repo path>           {name?, description?, visibility?, slug?, org?, folder?}: its owners
//                                          (level admin); a new slug renames it, an org or folder moves it (the
//                                          viewer must be able to make repos there); the old path redirects
//   DELETE /api/repos/<repo path>          its owners: its documents and the repo go to the trash
//   GET /api/repos/<repo path>/-/access    what the viewer may do there ({level, read, write, admin, member: their
//                                          own role in this repo alone, or null}): per user
//   /api/repos/<repo path>/-/members, /-/links   its own members and share links (repo-share.ts)
//
// Canonical URLs: a renamed or moved repo's (or folder's) old path (route_redirects) answers 301 (GET, HEAD) or
// 308 (anything else: a git push) to the same path under its new one; a route-shape alias answers 302 (307 for
// anything but GET and HEAD): /<repo path>/<path>?ref=<ref> → /-/tree/<ref>/<path> (the page itself for the
// default branch), a file's path → /-/blob/<default>/<path>, /<repo path>/info/refs and /git-*-pack →
// /<repo path>.git/.... The old /p/<id>, /b/<id> and /git/<id> are gone, with no aliases (repo-model.md).
// An org's alias (org_slug_aliases) answers 302/307 to the same path under its main slug, after the access check.
//
// A <ref> is a branch or tag (the longest name in repo_refs the path starts with; the default branch's before
// git has any) or a commit id (7–40 hex digits; all 40 pin the bytes: class `immutable` once readable).
//
// Who may do what: access.ts (read: every route here; write: git push; admin: PATCH). A repo the viewer can't
// read and one that doesn't exist are the same 404, before any redirect (a redirect would say it exists). git
// gets a 401 with WWW-Authenticate instead while it sent no credentials, so it asks for them (a token as the
// password). A public repo's data is class `public` / `immutable` (http.ts), the same bytes for everyone: nothing
// that depends on the viewer goes into it (that's /-/access, class `private`).

import type { IncomingMessage, ServerResponse } from "node:http";
import { extname } from "node:path";
import type { RepoDeleted, RepoList, RepoSummary } from "../../app/src/account-types.ts";
import { libraryOf } from "./library-docs.ts";
import { libraryProjects, pageUrls, repoBase, resolvePage, type RepoInfo, type RepoOriginal } from "../../app/src/repo-urls.ts";
import { atLeast, type Access, type AccessScope, type CachePurger, type Level, type Viewer } from "./access.ts";
import type { AccountsDb, Repo, RepoRef, RepoVisibility, Resolved } from "./accounts-db.ts";
import { settingsOf } from "./accounts-http.ts";
import type { MetaDb } from "./db.ts";
import type { GitBridge } from "./git.ts";
import { QuotaError, type Quotas } from "./quotas.ts";
import { bad, cacheHeaders, isolation, json, readJson, repoCacheHeaders } from "./http.ts";
import { repoShare } from "./repo-share.ts";
import { SlugError, slugProblem } from "./slugs.ts";

export interface RepoHttp {
  accounts: AccountsDb;
  access: Access;
  purger: CachePurger;
  db: MetaDb;
  git: GitBridge | null;
  /** A repo's thumbnail's URL (thumbnails.ts: its project's), or null. */
  thumbnailOf(repo: string): string | null;
  /** Who sent a request: a token's owner or its session's user (auth.ts), or null; throws a 401 for a bad token. */
  viewer(req: IncomingMessage): Promise<Viewer | null>;
  /** A git client's token (auth.ts Auth.tokenViewer). */
  tokenViewer(req: IncomingMessage): Promise<Viewer | null | "invalid">;
  /** Serve one of the app's pages (index.html: the editor; account.html: the account pages) with these caching
   *  headers; false: this server has no app. */
  shell(req: IncomingMessage, res: ServerResponse, cache: "shell" | "private", page?: "index.html" | "account.html" | "library.html" | "drawing-sheet.html"): boolean;
  /** Move repo @a repo's documents to the trash (their deletion, as DELETE /api/projects/<id> does), and the repo
   *  with them: what went, and the trash folders. */
  trashRepo(repo: Repo): Promise<RepoDeleted>;
  /** Who may read or edit some repos changed: their open documents' connections are checked again (main.ts). */
  accessChanged(scope: AccessScope): Promise<void>;
  /** The usage quotas (quotas.ts), with accounts. */
  quotas: Quotas | null;
}

/** The caching headers of repo @a repo's data (@a immutable: its URL pins the bytes): `public` / `immutable`
 *  when it can be read signed out, else `private`. */
export async function repoHeaders(access: Access, repo: Repo, immutable = false) {
  return repoCacheHeaders({ repoId: repo.id, orgId: repo.orgId, readableSignedOut: await access.isPublic(repo), immutable });
}

/** @a repos as the lists show them (the home page, an org's page), in the same order. */
export async function repoSummaries(access: Access, accounts: AccountsDb, repos: readonly Repo[], thumbnailOf: (repo: string) => string | null): Promise<RepoSummary[]> {
  const names = await accounts.repoNames(repos.map((r) => r.id));
  const allows = new Map<string, boolean>();
  const out: RepoSummary[] = [];
  for (const r of repos) {
    const n = names.get(r.id);
    if (!n) continue;
    if (!allows.has(r.orgId)) allows.set(r.orgId, (await accounts.orgSettings(r.orgId))?.allowPublicRepos ?? false);
    out.push({
      id: r.id,
      org: n.org,
      folder: n.folder,
      slug: n.repo,
      path: n.path,
      name: r.name,
      description: r.description,
      visibility: r.visibility,
      public: access.publicRepos && r.visibility === "public" && allows.get(r.orgId)!,
      url: repoBase(n.path),
      createdAt: r.createdAt,
      thumbnail: thumbnailOf(r.id),
    });
  }
  return out;
}

/** The edge cache's tags on repo @a repo's data (http.ts repoCacheHeaders). */
export const repoTags = (repo: Pick<Repo, "id" | "orgId">) => [`repo-${repo.id}`, `org-${repo.orgId}`];

/** The canonical page URLs of the documents in repos @a repoIds (app/src/repo-urls.ts pageUrls), by repo. */
export async function repoUrls(d: Pick<RepoHttp, "accounts" | "db">, repoIds: readonly string[]) {
  const names = await d.accounts.repoNames(repoIds);
  const out = new Map<string, ReturnType<typeof pageUrls>>();
  for (const [id, n] of names) out.set(id, pageUrls(repoBase(n.path), d.db.repoContent(id)));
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

  const found = await d.accounts.resolve(parts);
  const looksGit = parts.some((p) => /^.+\.git$/.test(p)) || /(^|\/)(info\/refs|git-upload-pack|git-receive-pack)$/.test(parts.join("/"));
  const isGit = found?.kind === "repo" ? found.rest[0] === ".git" || /^(info\/refs|git-upload-pack|git-receive-pack)$/.test(found.rest.join("/")) : looksGit;
  // git sends a token (basic auth); a browser, its session cookie
  let viewer: Viewer | null;
  if (isGit) {
    const v = await d.tokenViewer(req);
    if (v === "invalid") {
      challenge(res, "that token isn't valid (unknown, expired or revoked): make a new one in your account's settings\n");
      return true;
    }
    viewer = v ?? (await d.viewer(req));
  } else viewer = await d.viewer(req);
  const shown = parts.join("/");
  if (found?.kind === "folder" && !isGit) {
    await folderPage(d, req, res, viewer, found, url, parts);
    return true;
  }
  const level = found?.kind === "repo" ? await d.access.level(viewer, found.repo) : null;
  if (found?.kind !== "repo" || !level) {
    // Signed out, git asks for credentials (which says nothing about whether the repo exists)
    if (isGit && !viewer) challenge(res, `sign in with a token as the password (no repo ${shown}, or it isn't public)\n`);
    else text(res, 404, `no repo ${shown}\n`);
    return true;
  }
  const { repo } = found;
  const name = (await d.accounts.repoNames([repo.id])).get(repo.id);
  if (!name) throw new Error(`repo ${repo.id} has no organization`);
  const base = repoBase(name.path);
  const dotGit = found.rest[0] === ".git";
  const rest = dotGit ? found.rest.slice(1) : found.rest;
  if (found.redirect) {
    // The same path under the new name or the org's main slug (the rest as sent: still encoded)
    const raw = url.pathname.split("/").filter(Boolean);
    const restRaw = raw.slice(raw.length - rest.length).join("/");
    (found.redirect === "alias" ? alias : moved)(req, res, `${base}${dotGit ? ".git" : ""}${rest.length ? `/${restRaw}` : ""}${url.search}`);
    return true;
  }

  if (dotGit) {
    await gitRequest(d, req, res, repo, rest.join("/"), url, viewer, level);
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
  await page(d, req, res, repo, base, gitPath, false, url);
  return true;
}

/** /<org>/<folder path>: a folder's page (the account pages: GET /api/folders/... says what's in it) for who may see
 *  it (access.ts canSeeFolder), else the 404 of a path with nothing there; a moved folder's old path: 301. */
async function folderPage(d: RepoHttp, req: IncomingMessage, res: ServerResponse, viewer: Viewer | null, found: Extract<Resolved, { kind: "folder" }>, url: URL, parts: string[]) {
  if (!(await d.access.canSeeFolder(viewer, found.org.id, found.tree, found.folder.id))) return text(res, 404, `no repo ${parts.join("/")}\n`);
  if (!readOnly(req)) return json(res, 405, { error: "method not allowed" });
  const path = `/${encodePath(`${found.org.slug}/${found.tree.path(found.folder.id)}`)}`;
  if (found.redirect) return (found.redirect === "alias" ? alias : moved)(req, res, `${path}${url.search}`);
  // (A trailing segment the walk didn't take is a 404: resolve says nothing's there)
  if (parts.length !== 1 + found.tree.chain(found.folder.id).length) return text(res, 404, `no repo ${parts.join("/")}\n`);
  if (!d.shell(req, res, "private", "account.html")) text(res, 404, "this server has no web app (APP_DIR)\n");
}

/** A page (the app's shell) for the project or board at @a path, if the repo has one there. */
async function page(d: RepoHttp, req: IncomingMessage, res: ServerResponse, repo: Repo, base: string, path: string, board: boolean, url: URL) {
  if (!readOnly(req)) return json(res, 405, { error: "method not allowed" });
  if (resolvePage(d.db.repoContent(repo.id), path, board)) {
    // (A private repo's page is a 200 only for who may read it: no shared cache keeps it)
    if (!d.shell(req, res, (await d.access.isPublic(repo)) ? "shell" : "private")) text(res, 404, "this server has no web app (APP_DIR)\n");
    return;
  }
  // A file's path on the default branch: its viewer
  if (!board && path) return alias(req, res, `${base}/-/blob/${encodePath(repo.defaultBranch)}${under(path)}${url.search}`);
  text(res, 404, board ? "no board there\n" : "this repo has no page of its own yet: open one of its projects\n");
}

/** /<org>/<repo>/-/<what>/... */
async function chrome(d: RepoHttp, req: IncomingMessage, res: ServerResponse, repo: Repo, base: string, segs: string[], url: URL) {
  const [what, ...more] = segs;
  if (what === "board") return await page(d, req, res, repo, base, more.join("/"), true, url);
  if (what === "settings" && !more.length) {
    // The repo's settings page (the account pages; what it may change: /-/access)
    if (!readOnly(req)) return json(res, 405, { error: "method not allowed" });
    if (!d.shell(req, res, "private", "account.html")) text(res, 404, "this server has no web app (APP_DIR)\n");
    return;
  }
  if (what === "files") {
    // Project Files: the page lists them (GET /api/projects/<id>/files), a folder that isn't there too
    if (!readOnly(req)) return json(res, 405, { error: "method not allowed" });
    if (!d.db.repoContent(repo.id).projects.length) return text(res, 404, "a board alone has no project files\n");
    if (!d.shell(req, res, (await d.access.isPublic(repo)) ? "shell" : "private", "account.html")) text(res, 404, "this server has no web app (APP_DIR)\n");
    return;
  }
  // The library editors, at the library's path in the repo (?kicad= names an official one), and the library browsers, at
  // a project's directory
  if (what === "symbols" || what === "footprints") {
    if (!readOnly(req)) return json(res, 405, { error: "method not allowed" });
    const library = more.join("/");
    const at = libraryOf(library);
    const { projects } = d.db.repoContent(repo.id);
    const found =
      at?.path === library
        ? at.kind === what && libraryProjects(projects, library).some(({ project, path }) => d.db.projectFiles(project).some((f) => libraryOf(f.path)?.path === path))
        : !library || projects.some((p) => p.dirPath === library);
    if (!found) return text(res, 404, `no ${what === "symbols" ? "symbol" : "footprint"} library or project there\n`);
    if (!d.shell(req, res, (await d.access.isPublic(repo)) ? "shell" : "private", "library.html")) text(res, 404, "this server has no web app (APP_DIR)\n");
    return;
  }
  if (what === "drawing-sheets") {
    if (!readOnly(req)) return json(res, 405, { error: "method not allowed" });
    const sheet = more.join("/");
    const { projects } = d.db.repoContent(repo.id);
    const found = libraryOf(sheet)?.kind === "sheets" && libraryProjects(projects, sheet).some(({ project, path }) => d.db.projectFiles(project).some((f) => f.path === path));
    if (!found) return text(res, 404, "no drawing sheet there\n");
    if (!d.shell(req, res, (await d.access.isPublic(repo)) ? "shell" : "private", "drawing-sheet.html")) text(res, 404, "this server has no web app (APP_DIR)\n");
    return;
  }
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
    ...(await repoHeaders(d.access, repo, pinned)),
  };
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  res.writeHead(200, { ...headers, "Content-Length": String(file.bytes.length) });
  res.end(req.method === "HEAD" ? undefined : file.bytes);
}

/** git's own 401: it asks for a user name and password (a token) and sends them again. */
function challenge(res: ServerResponse, message: string) {
  res.writeHead(401, { ...isolation, "Content-Type": "text/plain; charset=utf-8", "WWW-Authenticate": 'Basic realm="SharedCopper"', ...cacheHeaders("private") });
  res.end(message);
}

async function gitRequest(d: RepoHttp, req: IncomingMessage, res: ServerResponse, repo: Repo, rest: string, url: URL, viewer: Viewer | null, level: Level) {
  // A push (receive-pack, and its ref advertisement) writes
  const push = rest === "git-receive-pack" || (rest === "info/refs" && url.searchParams.get("service") === "git-receive-pack");
  if (push && !atLeast(level, "write")) {
    if (!viewer) return challenge(res, "sign in to push: use a token as the password\n");
    return text(res, 403, "you can read this repo but not push to it (an editor or owner of its organization can)\n");
  }
  const project = gitProject(d, repo);
  if ("error" in project) return text(res, 404, `${project.error}\n`);
  // A push is imported on the pusher's authority as it is then (removed from the org meanwhile, a token revoked)
  const authorize = async () => {
    let now: Viewer | null;
    try {
      now = await d.viewer(req);
    } catch (e) {
      // (A token revoked meanwhile: no one)
      if ((e as { status?: number }).status !== 401) throw e;
      now = null;
    }
    const r = await d.accounts.repo(repo.id);
    const may = r && !r.trash && now?.userId === viewer?.userId ? await d.access.level(now, r) : null;
    if (!atLeast(may, "write")) return "You can no longer push to this repo: your access changed while the push uploaded.";
    // Its org's storage (quotas.ts): a push adds to it, so none while it's full
    try {
      await d.quotas?.checkStorage(r!.orgId);
    } catch (e) {
      if (e instanceof QuotaError) return e.message;
      throw e;
    }
    return null;
  };
  await d.git!.handle(req, res, project.id, rest, url.searchParams, push ? authorize : undefined);
  // (A push's objects, imported or not, are measured again)
  if (push) d.quotas?.storageChanged(repo.id);
}

/** Drop repo @a repo's data from the edge (who may read it, or where, changed): null, or the 502 to answer when the
 *  purge failed (the change stands). */
async function purgeRepo(d: RepoHttp, repo: Repo): Promise<string | null> {
  try {
    await d.purger.purge(repoTags(repo));
    return null;
  } catch (e) {
    return `saved, but the edge cache wasn't purged: it may serve the repo's old answers for a while (a minute; a pinned file, longer). ${(e as Error).message}`;
  }
}

/** GET /api/repos: a server admin, every repo (they read them all: access.ts); signed in, the repos the viewer
 *  reaches through their orgs and folders; signed out, the public ones (none when the server allows none). Per
 *  viewer: class private. */
async function repoList(d: RepoHttp, req: IncomingMessage, res: ServerResponse) {
  if (!readOnly(req)) return json(res, 405, { error: "method not allowed" });
  const viewer = await d.viewer(req);
  let body: RepoList;
  if (viewer?.admin) body = { scope: "all", repos: await repoSummaries(d.access, d.accounts, await d.accounts.allRepos(), d.thumbnailOf) };
  else if (viewer) body = { scope: "mine", repos: await repoSummaries(d.access, d.accounts, await d.accounts.reposOf(viewer.userId), d.thumbnailOf) };
  else body = { scope: "public", repos: d.access.publicRepos ? await repoSummaries(d.access, d.accounts, await d.accounts.publicRepos(PUBLIC_LIST_LIMIT), d.thumbnailOf) : [] };
  json(res, 200, body);
}

/** The most repos the signed-out home page lists (newest first). */
const PUBLIC_LIST_LIMIT = 100;

/**
 * /api/repos/<repo path>[/<project path>] (GET: RepoInfo, its `rest` the project path asked for), PATCH and DELETE
 * (the repo itself), /api/repos/<repo path>/-/access. A renamed or moved repo's old path finds it: its url says the
 * new one.
 */
async function repoApi(d: RepoHttp, req: IncomingMessage, res: ServerResponse, parts: string[]) {
  if (parts.length === 2) return repoList(d, req, res);
  const segs = parts.slice(2);
  const found = await d.accounts.resolve(segs);
  const viewer = await d.viewer(req);
  const level = found?.kind === "repo" && found.rest[0] !== ".git" ? await d.access.level(viewer, found.repo) : null;
  if (found?.kind !== "repo" || !level) return json(res, 404, { error: `no repo ${segs.join("/")}` });
  const { rest } = found;
  let { repo } = found;
  if (rest[0] === "-") {
    if (await repoShare(d, req, res, { repo, level, viewer }, rest.slice(1))) return;
    if (rest.length !== 2 || rest[1] !== "access") return json(res, 404, { error: "unknown endpoint" });
    if (!readOnly(req)) return json(res, 405, { error: "method not allowed" });
    /** What it's a copy of, when they can view that too. */
    const original = async (): Promise<RepoOriginal | null> => {
      const from = repo.copiedFrom && (await d.accounts.repo(repo.copiedFrom.repo));
      const theirs = from && (await d.access.level(viewer, from));
      const at = theirs && (await d.accounts.repoNames([from.id])).get(from.id);
      return at ? { path: at.path, url: repoBase(at.path), name: from.name, write: atLeast(theirs, "write") } : null;
    };
    return json(res, 200, { signedIn: viewer !== null, level, read: true, write: atLeast(level, "write"), admin: atLeast(level, "admin"), member: viewer && (await d.accounts.repoRole(viewer.userId, repo.id)), copiedFrom: await original() }, cacheHeaders("private"));
  }
  if (rest.length && !readOnly(req)) return json(res, 405, { error: "method not allowed (a repo's settings are at its own path)" });
  if (req.method === "DELETE") {
    if (!atLeast(level, "admin")) return json(res, 403, { error: "only an owner can delete this repo" });
    const gone = await d.trashRepo(repo);
    const failed = await purgeRepo(d, repo);
    return failed ? json(res, 502, { error: failed }) : json(res, 200, gone);
  }
  if (req.method === "PATCH") {
    if (!atLeast(level, "admin")) return json(res, 403, { error: "only an owner can change this repo's settings" });
    const was = repo;
    const body = await readJson(req);
    // (checked before anything changes)
    const settings = body.settings === undefined ? undefined : settingsOf(body.settings, viewer?.via, "repo");
    repo = await updateRepo(d, repo, body, viewer);
    if (settings) await d.accounts.updateRepoSettings(repo.id, settings);
    // Who may read or edit it may have changed (its visibility, its org's or folders' members): open pages find out now
    if (was.visibility !== repo.visibility || was.orgId !== repo.orgId || was.folderId !== repo.folderId) await d.accessChanged({ repoId: repo.id });
    // Who may read it signed out, or where its data is, may have changed: drop it from the edge
    if (was.visibility !== repo.visibility || was.slug !== repo.slug || was.orgId !== repo.orgId || was.folderId !== repo.folderId) {
      const failed = await purgeRepo(d, repo);
      if (failed) return json(res, 502, { error: failed });
    }
  } else if (!readOnly(req)) return json(res, 405, { error: "method not allowed" });
  const name = (await d.accounts.repoNames([repo.id])).get(repo.id);
  if (!name) throw new Error(`repo ${repo.id} has no organization`);
  const base = repoBase(name.path);
  const content = d.db.repoContent(repo.id);
  const urls = pageUrls(base, content);
  const info: RepoInfo = {
    id: repo.id,
    org: name.org,
    sharedOrg: !(await d.accounts.orgById(repo.orgId))?.personalOf,
    folder: name.folder,
    slug: name.repo,
    path: name.path,
    rest: rest.join("/"),
    name: repo.name,
    description: repo.description,
    visibility: repo.visibility,
    defaultBranch: repo.defaultBranch,
    url: base,
    gitUrl: urls.gitUrl,
    projects: content.projects.map((p) => ({ ...p, ...urls.projects.get(p.id)! })),
    boards: content.boards.map((b) => ({ ...b, url: urls.boards.get(b.id)! })),
    settings: await d.accounts.repoSettings(repo.id),
    agentReviewInherited: (await d.accounts.agentReview(repo.id, null)).filter((r) => r.level !== "repo") as RepoInfo["agentReviewInherited"],
  };
  json(res, 200, info, req.method === "PATCH" ? cacheHeaders("private") : await repoHeaders(d.access, repo));
}

/**
 * The folder at @a path (its slugs, "a/b") of org @a orgId: its id, or null for "" (the top level). Throws a 404 for
 * a path with no folder there.
 */
export async function folderAt(accounts: AccountsDb, orgId: string, path: string, shown: string): Promise<string | null> {
  const tree = await accounts.folderTree(orgId);
  let at: string | null = null;
  for (const seg of path.split("/").filter(Boolean)) {
    const f = tree.child(at, seg);
    if (!f) throw bad(404, `no folder ${shown}`);
    at = f.id;
  }
  return at;
}

/**
 * A PATCH's changes to @a repo: name, description, visibility (public needs the server and the org to allow it),
 * slug (a rename), org (a transfer: to its top level unless `folder` says where) and folder (a folder's path in the
 * target org, "" or null for its top level). A move needs @a viewer to be able to make repos where it lands. Its old
 * path redirects.
 */
async function updateRepo(d: RepoHttp, repo: Repo, body: Record<string, unknown>, viewer: Viewer | null): Promise<Repo> {
  const to: { name?: string; description?: string | null; visibility?: RepoVisibility } = {};
  const keys = ["name", "description", "visibility", "slug", "org", "folder", "settings"];
  for (const k of Object.keys(body)) if (!keys.includes(k)) throw bad(400, `unknown setting ${JSON.stringify(k)} (${keys.join(", ")})`);
  const move: { slug?: string; orgId?: string; folderId?: string | null } = {};
  if (body.slug !== undefined) {
    if (typeof body.slug !== "string") throw bad(400, "slug must be a string");
    const p = slugProblem(body.slug);
    if (p) throw bad(400, `slug: ${p}`);
    move.slug = body.slug;
  }
  let orgId = repo.orgId;
  let orgSlug: string | null = null;
  if (body.org !== undefined) {
    if (typeof body.org !== "string") throw bad(400, "org must be an organization's slug");
    const target = await d.accounts.orgBySlug(body.org);
    orgSlug = body.org;
    // (An org the viewer can't see is a 403 below, as one they can't make repos in)
    if (!target) throw bad(403, `you can't move repos into ${body.org}: you need to be an editor or owner there`);
    orgId = target.id;
    if (orgId !== repo.orgId) move.orgId = orgId;
  }
  if (body.folder !== undefined) {
    if (body.folder !== null && typeof body.folder !== "string") throw bad(400, 'folder must be a folder\'s path in the organization ("a/b"), or "" or null for its top level');
    const where = `${orgSlug ?? (await d.accounts.orgById(orgId))?.slug}/${body.folder ?? ""}`;
    try {
      move.folderId = await folderAt(d.accounts, orgId, body.folder ?? "", where);
    } catch (e) {
      // (A folder the viewer can't see: the same answer as one they can't make repos in)
      if ((e as { status?: number }).status === 404) throw bad(403, `you can't move repos into ${where}: you need to be an editor or owner there`);
      throw e;
    }
  }
  const moving = move.orgId !== undefined || (move.folderId !== undefined && move.folderId !== repo.folderId);
  if (moving) {
    const folderId = move.folderId !== undefined ? move.folderId : orgId === repo.orgId ? repo.folderId : null;
    if (!(await d.access.canCreateIn(viewer, orgId, folderId)))
      throw bad(403, `you can't move repos there: you need to be an editor or owner of ${orgSlug ?? "the organization"} or of that folder`);
  }
  const orgAllowsPublic = (await d.accounts.orgSettings(orgId))?.allowPublicRepos ?? false;
  if (body.name !== undefined) {
    if (typeof body.name !== "string" || !body.name.trim()) throw bad(400, "name must be a non-empty string");
    to.name = body.name;
  }
  if (body.description !== undefined) {
    if (body.description !== null && typeof body.description !== "string") throw bad(400, "description must be a string or null");
    to.description = body.description;
  }
  if (body.visibility !== undefined) {
    if (body.visibility !== "public" && body.visibility !== "private") throw bad(400, 'visibility must be "public" or "private"');
    if (body.visibility === "public") {
      if (!d.access.publicRepos) throw bad(400, "this server doesn't allow public repos (PUBLIC_REPOS=deny)");
      if (!orgAllowsPublic) throw bad(400, "this repo's organization doesn't allow public repos (an owner can change that in its settings)");
    }
    to.visibility = body.visibility;
  }
  // Usage quotas (quotas.ts): the org it ends up in needs room for it
  if (d.quotas) {
    const into = orgId !== repo.orgId;
    if ((to.visibility ?? repo.visibility) === "private" && (into || repo.visibility !== "private")) await d.quotas.checkPrivateRepos(orgId);
    if (into) await d.quotas.checkStorage(orgId, await d.quotas.repoBytes(repo.id));
  }
  if (move.slug !== undefined || move.orgId !== undefined || move.folderId !== undefined) {
    try {
      await d.accounts.moveRepo(repo.id, move);
    } catch (e) {
      if (e instanceof SlugError) throw bad(409, e.message);
      throw e;
    }
  }
  return d.accounts.updateRepo(repo.id, to);
}
