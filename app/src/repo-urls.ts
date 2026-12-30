// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A repo's page URLs (plans/repo-model.md "URL scheme and canonicalization"; accounts-phase2.md step 4),
// shared by the server (its routes, and the URLs its APIs give) and the pages and tools that open them. <repo> here is
// the repo's whole path: its org, the folders it's in, and its own slug (/<org>[/<folder>...]/<slug>:
// plans/orgs-and-folders.md), which only the server can take apart (GET /api/repos/<page path> answers with the repo
// and the rest):
//
//   /<org>/<repo>                           the repo's KiCad project when it has one, or the board uploaded alone
//   /<org>/<repo>/<project path>            one of its projects: its directory; `<dir>/<stem>` when several share
//                                           a directory; the root project's stem when others are in directories
//                                           (the root project of a repo that has only it answers there too)
//   /<org>/<repo>/-/board[/<project path>]  a project's board alone (the editor without the schematic)
//   /<org>/<repo>/-/files[/<folder>]        every file of the repo as it is now, from the folder down
//   /<org>/<repo>/-/symbols/<path>          a symbol library in its editor: its .kicad_sym file or .kicad_symdir
//                                           folder, by its path in the repo; ?symbol=<name> opens at that symbol
//   /<org>/<repo>/-/symbols?kicad=<name>    one of KiCad's own symbol libraries, to look at
//   /<org>/<repo>/-/footprints/<path>       a footprint library in its editor: its .pretty folder; ?footprint=<name>,
//                                           and ?kicad=<name> without a path, as symbols'
//   /<org>/<repo>/-/drawing-sheets/<path>   a drawing sheet in its editor: its .kicad_wks file, by its path in the repo
//   /settings/symbols/<name>                one of the signed-in user's own symbol libraries (no repo's: theirs alone),
//   /settings/footprints/<name>             or footprint libraries
//   /<org>/-/symbols/<name>                 one of an organization's symbol libraries (its members'), or
//   /<org>/-/footprints/<name>              footprint libraries
//
// The server also answers /-/tree, /-/blob and /-/raw/<ref>/<path> and /<org>/<repo>.git/... (server/src/repo-http.ts).
// No imports but of types: the server loads this file as it is.

import type { Settings } from "./account-types.ts";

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

/** GET /api/repos/<repo path>[/<project path>]: the repo, and each document's canonical URL. */
export interface RepoInfo extends RepoContent {
  id: string;
  /** The org's slug, the folder's path in it ("": none), the repo's slug, and its whole path "<org>[/<folder>]/<slug>"
   *  (their current names, after a rename or move). */
  org: string;
  /** Several people's organization, not a person's own: it can have libraries. */
  sharedOrg: boolean;
  folder: string;
  slug: string;
  path: string;
  /** The project path the request named after the repo's ("" for the repo itself). */
  rest: string;
  name: string;
  description: string | null;
  visibility: "public" | "private";
  defaultBranch: string;
  url: string;
  /** Its git remote (its project's, while a repo's git repository is its one project's: server/src/git.ts). */
  gitUrl: string;
  projects: (RepoProjectEntry & { title: string | null; path: string; url: string; boardUrl: string | null })[];
  boards: { id: string; name: string; title: string | null; url: string }[];
  /** Its own. */
  settings: Settings;
  /** The folders it's in and its org that make agents' edits wait for review, nearest first (AgentReviewRule). */
  agentReviewInherited: { level: "token" | "repo" | "folder" | "org"; name: string }[];
}

/** What a repo is a copy of, for who can view that (`write`: and edit it): of GET <repo>/-/access, as it's per viewer. */
export interface RepoOriginal {
  path: string;
  url: string;
  name: string;
  write: boolean;
}

/** What a page URL opens: a project (schematic and board), or a board (alone, or a project's without its schematic). */
export type PageTarget = { kind: "project"; id: string } | { kind: "board"; id: string; project: string | null };

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** /<org>[/<folder>]/<repo>, from the repo's whole path */
export const repoBase = (path: string) => `/${encodePath(path)}`;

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

/**
 * A repo page's URL, taken apart as far as it can be without a lookup: where the repo's own path ends inside `path`
 * only the server knows (folders), so `path` goes to GET /api/repos/<path>, whose `rest` is the project path.
 */
export interface RepoPageUrl {
  /** The segments before /-/ (the repo's path, then a project's path on a project's page), joined by "/". */
  path: string;
  /** /-/board: the board alone. */
  board: boolean;
  /** /-/board/<project path>: the project path ("" for the repo's own). */
  boardRest: string;
}

export function parseRepoPage(pathname: string): RepoPageUrl | null {
  let parts: string[];
  try {
    parts = pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  const dash = parts.indexOf("-");
  const before = dash < 0 ? parts : parts.slice(0, dash);
  if (before.length < 2 || !/^[a-z0-9-]+$/.test(before[0])) return null;
  const path = before.join("/");
  if (dash < 0) return { path, board: false, boardRest: "" };
  return parts[dash + 1] === "board" ? { path, board: true, boardRest: parts.slice(dash + 2).join("/") } : null;
}

/** What a repo page opens, from its URL (parseRepoPage) and the repo's record (GET /api/repos/<page.path>). */
export function pageTargetOf(page: RepoPageUrl, info: RepoInfo): PageTarget | null {
  // (/-/board: the repo's path alone before it)
  if (page.board) return info.rest === "" ? resolvePage(info, page.boardRest, true) : null;
  return resolvePage(info, info.rest, false);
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

/** What /-/<what> calls a kind of library's editor. */
export type LibraryPageKind = "symbols" | "footprints";
/** The query that names the part its page opens at. */
const LIBRARY_PAGES: Record<LibraryPageKind, string> = { symbols: "symbol", footprints: "footprint" };
const isLibraryPage = (kind: string): kind is LibraryPageKind => Object.hasOwn(LIBRARY_PAGES, kind);
const partQuery = (kind: LibraryPageKind, part?: string) => (part ? `?${LIBRARY_PAGES[kind]}=${encodeURIComponent(part)}` : "");

/** A library page's URL, taken apart: the repo's path, and the library's in the repo ("": one of KiCad's, by its query). */
export interface LibraryPageUrl {
  repo: string;
  kind: LibraryPageKind;
  library: string;
}

export function parseLibraryPage(pathname: string): LibraryPageUrl | null {
  let parts: string[];
  try {
    parts = pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  const dash = parts.indexOf("-");
  const kind = parts[dash + 1];
  if (dash < 2 || !kind || !isLibraryPage(kind)) return null;
  return { repo: parts.slice(0, dash).join("/"), kind, library: parts.slice(dash + 2).join("/") };
}

/** The page of the library at @a path in the project whose directory is @a dirPath, in the repo at @a base. */
export const libraryUrl = (base: string, kind: LibraryPageKind, dirPath: string, path: string, part?: string) =>
  `${base}/-/${kind}/${encodePath(dirPath ? `${dirPath}/${path}` : path)}${partQuery(kind, part)}`;

/** The page of the drawing sheet at @a path in the project whose directory is @a dirPath, in the repo at @a base. */
export const drawingSheetUrl = (base: string, dirPath: string, path: string) => `${base}/-/drawing-sheets/${encodePath(dirPath ? `${dirPath}/${path}` : path)}`;

/** A drawing sheet page's URL, taken apart: the repo's path, and the file's in the repo. */
export function parseDrawingSheetPage(pathname: string): { repo: string; sheet: string } | null {
  let parts: string[];
  try {
    parts = pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  const dash = parts.indexOf("-");
  if (dash < 2 || parts[dash + 1] !== "drawing-sheets" || parts.length < dash + 3) return null;
  return { repo: parts.slice(0, dash).join("/"), sheet: parts.slice(dash + 2).join("/") };
}

/** The page of KiCad's own library @a name, in the repo at @a base. */
export const kicadLibraryUrl = (base: string, kind: LibraryPageKind, name: string, part?: string) =>
  `${base}/-/${kind}?${new URLSearchParams({ kicad: name, ...(part ? { [LIBRARY_PAGES[kind]]: part } : {}) })}`;

/** The page with every library of @a kind that the project in the directory @a dirPath uses, at @a part of the library
 *  nicknamed @a library. */
export const browserUrl = (base: string, kind: LibraryPageKind, dirPath: string, library?: string, part?: string) =>
  `${base}/-/${kind}${dirPath ? `/${encodePath(dirPath)}` : ""}${library ? `?${new URLSearchParams({ library, ...(part ? { [LIBRARY_PAGES[kind]]: part } : {}) })}` : ""}`;

/** Does a library page's path name a directory, not a library? Then it's the browser's. */
export const isBrowserPath = (path: string) => !/\.(kicad_sym(dir)?|pretty)$/i.test(path);

/** The page of the signed-in user's own library at @a path among their files ("libs/<name>": server/src/owned-libs.ts). */
export const userLibraryUrl = (kind: LibraryPageKind, path: string, part?: string) =>
  `/settings/${kind}/${encodeURIComponent(path.replace(/^libs\//, ""))}${partQuery(kind, part)}`;

/** The page of organization @a org's library at @a path among its files. */
export const orgLibraryUrl = (org: string, kind: LibraryPageKind, path: string, part?: string) =>
  `/${encodeURIComponent(org)}/-/${kind}/${encodeURIComponent(path.replace(/^libs\//, ""))}${partQuery(kind, part)}`;

/** The library of nobody's project that a page opens: an organization's, or (`org` null) the user's own, by its kind and
 *  its path among its owner's files. Null: another page. */
export function parseOwnedLibraryPage(pathname: string): (Pick<LibraryPageUrl, "kind" | "library"> & { org: string | null }) | null {
  const m = /^\/(?:settings|([a-z0-9-]+)\/-)\/([^/]+)\/([^/]+)\/?$/.exec(pathname);
  if (!m || !isLibraryPage(m[2])) return null;
  try {
    return { org: m[1] ?? null, kind: m[2], library: `libs/${decodeURIComponent(m[3])}` };
  } catch {
    return null;
  }
}

/** The projects a library at @a library in the repo may be a file of, with its path in each: the nearest directory's
 *  first (projects may share a directory, or be inside another's). */
export function libraryProjects(projects: readonly Pick<RepoProjectEntry, "id" | "dirPath">[], library: string): { project: string; path: string }[] {
  return projects
    .filter((p) => p.dirPath === "" || library.startsWith(`${p.dirPath}/`))
    .sort((a, b) => b.dirPath.length - a.dirPath.length)
    .map((p) => ({ project: p.id, path: p.dirPath ? library.slice(p.dirPath.length + 1) : library }));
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
  if (!page) throw new Error(`not a SharedCopper page (https://host/<org>[/<folder>]/<repo>[/<path>], or /?doc=<id>): ${url.href}`);
  const info = await getJson<RepoInfo>(`/api/repos/${encodePath(page.path)}`);
  const target = pageTargetOf(page, info);
  if (!target) throw new Error(`no KiCad project or board at ${url.href}`);
  return target;
}
