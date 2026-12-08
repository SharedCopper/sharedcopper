// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A repo's page URLs (plans/repo-model.md "URL scheme and canonicalization"; accounts-phase2.md step 4),
// shared by the server (its routes, and the URLs its APIs give) and the pages and tools that open them:
//
//   /<org>/<repo>                           the repo's KiCad project when it has one, or the board uploaded alone
//   /<org>/<repo>/<project path>            one of its projects: its directory; `<dir>/<stem>` when several share
//                                           a directory; the root project's stem when others are in directories
//                                           (the root project of a repo that has only it answers there too)
//   /<org>/<repo>/-/board[/<project path>]  a project's board alone (the editor without the schematic)
//
// The server also answers /-/tree, /-/blob and /-/raw/<ref>/<path> and /<org>/<repo>.git/... (server/src/repo-http.ts).
// No imports: the server loads this file as it is.

/** A KiCad project in a repo, as URLs need it. */
export interface RepoProjectEntry {
  id: string;
  /** Its directory in the repo ("": the root). */
  dirPath: string;
  /** The .kicad_pro's stem. */
  name: string;
  /** Its board document, or null. */
  board: string | null;
}

/** What a repo holds: its KiCad projects, and a board uploaded alone (its own repo). */
export interface RepoContent {
  projects: RepoProjectEntry[];
  boards: { id: string }[];
}

/** GET /api/repos/<org>/<repo>: the repo, and each document's canonical URL. */
export interface RepoInfo extends RepoContent {
  id: string;
  /** The org's slug and the repo's (their current names, after a rename or transfer). */
  org: string;
  slug: string;
  name: string;
  description: string | null;
  visibility: "public" | "private";
  defaultBranch: string;
  url: string;
  /** Its git remote (its project's, while a repo's git repository is its one project's: server/src/git.ts). */
  gitUrl: string;
  projects: (RepoProjectEntry & { title: string | null; path: string; url: string; boardUrl: string | null })[];
  boards: { id: string; name: string; title: string | null; url: string }[];
}

/** What a page URL opens: a project (schematic and board), or a board (alone, or a project's without its schematic). */
export type PageTarget = { kind: "project"; id: string } | { kind: "board"; id: string; project: string | null };

/** /<org>/<repo> */
export const repoBase = (org: string, repo: string) => `/${encodeURIComponent(org)}/${encodeURIComponent(repo)}`;

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** Each project's path under its repo (see the top of the file): "" for the only project at the root. */
export function projectPaths(projects: readonly Pick<RepoProjectEntry, "id" | "dirPath" | "name">[]): Map<string, string> {
  const inDir = new Map<string, number>();
  for (const p of projects) inDir.set(p.dirPath, (inDir.get(p.dirPath) ?? 0) + 1);
  const paths = new Map<string, string>();
  for (const p of projects) {
    if (p.dirPath === "") paths.set(p.id, projects.length === 1 ? "" : p.name);
    else paths.set(p.id, inDir.get(p.dirPath)! > 1 ? `${p.dirPath}/${p.name}` : p.dirPath);
  }
  return paths;
}

/** The canonical URLs of a repo's documents (a project's page and its board's, a board alone's page), and its git remote. */
export function pageUrls(base: string, content: RepoContent) {
  const sole = content.projects.length + content.boards.length === 1;
  const paths = projectPaths(content.projects);
  const projects = new Map<string, { path: string; url: string; boardUrl: string | null }>();
  for (const p of content.projects) {
    const path = paths.get(p.id)!;
    const under = sole || path === "" ? "" : `/${encodePath(path)}`;
    projects.set(p.id, { path, url: `${base}${under}`, boardUrl: p.board ? `${base}/-/board${under}` : null });
  }
  // (A board uploaded alone is its repo's only document)
  const boards = new Map(content.boards.map((b) => [b.id, base]));
  return { base, gitUrl: `${base}.git`, projects, boards };
}

/** A repo page's URL, taken apart (no lookup: the server checked the repo before serving the page). */
export interface RepoPageUrl {
  org: string;
  repo: string;
  /** The project path ("": the repo's own page). */
  rest: string;
  /** /-/board: the board alone. */
  board: boolean;
}

export function parseRepoPage(pathname: string): RepoPageUrl | null {
  let parts: string[];
  try {
    parts = pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  const [org, repo, ...more] = parts;
  if (!org || !repo || !/^[a-z0-9-]+$/.test(org) || !/^[a-z0-9-]+$/.test(repo)) return null;
  if (more[0] !== "-") return { org, repo, rest: more.join("/"), board: false };
  return more[1] === "board" ? { org, repo, rest: more.slice(2).join("/"), board: true } : null;
}

/** What the page at @a rest (with @a board: /-/board) of a repo holding @a content opens, or null: nothing there. */
export function resolvePage(content: RepoContent, rest: string, board: boolean): PageTarget | null {
  let project: RepoProjectEntry | undefined;
  if (rest === "") {
    if (content.projects.length === 1) project = content.projects[0];
    else if (!content.projects.length && content.boards.length === 1) return { kind: "board", id: content.boards[0].id, project: null };
    // (Several: the repo's overview, a page still to come)
    else return null;
  } else {
    const paths = projectPaths(content.projects);
    project =
      content.projects.find((p) => paths.get(p.id) === rest) ??
      // A root project by its stem (the link that keeps working once the repo has a second project)
      content.projects.find((p) => p.dirPath === "" && p.name === rest);
    if (!project) return null;
  }
  if (!board) return { kind: "project", id: project.id };
  return project.board ? { kind: "board", id: project.board, project: project.id } : null;
}

/**
 * The document a SharedCopper page URL opens, for the tools that join one (scripts/): a repo page, or
 * /?doc=<id> (a server's documents from files, or any board by id). @a getJson: GET a path of the URL's
 * server as JSON.
 */
export async function documentAt(url: URL, getJson: <T>(path: string) => Promise<T>): Promise<PageTarget> {
  const doc = url.searchParams.get("doc");
  if (url.pathname === "/" && doc) return { kind: "board", id: doc, project: null };
  const page = parseRepoPage(url.pathname);
  if (!page) throw new Error(`not a SharedCopper page (https://host/<org>/<repo>[/<path>], or /?doc=<id>): ${url.href}`);
  const info = await getJson<RepoInfo>(`/api/repos/${encodeURIComponent(page.org)}/${encodeURIComponent(page.repo)}`);
  const target = resolvePage(info, page.rest, page.board);
  if (!target) throw new Error(`no KiCad project or board at ${url.href}`);
  return target;
}
