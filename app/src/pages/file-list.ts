// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Project Files' list (files.ts): the rows of one folder of a repository, what each file is called, and where it opens.
// Nothing of the page: test/unit/file-list.test.ts.

import type { ProjectFiles } from "../account-types";
import type { IconName } from "../icons";
import { drawingSheetUrl, libraryUrl, type RepoInfo } from "../repo-urls";

export type ProjectFile = ProjectFiles["files"][number];

/** A row: a file, or a folder with every file under it. */
export type FileRow = { name: string; path: string } & ({ file: ProjectFile } | { files: ProjectFile[] });

const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" }).compare;
const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const stem = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.[^.]*$/, "");
const dirOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** What's in the folder at @a folder ("": the repository's root), folders first, each by name. */
export function folderRows(files: readonly ProjectFile[], folder: string): FileRow[] {
  const under = folder ? `${folder}/` : "";
  const folders = new Map<string, ProjectFile[]>();
  const rows: FileRow[] = [];
  for (const f of files) {
    if (!f.path.startsWith(under)) continue;
    const rest = f.path.slice(under.length);
    const slash = rest.indexOf("/");
    if (slash < 0) rows.push({ name: rest, path: f.path, file: f });
    else {
      const name = rest.slice(0, slash);
      const have = folders.get(name);
      if (have) have.push(f);
      else folders.set(name, [f]);
    }
  }
  rows.sort((a, b) => byName(a.name, b.name));
  return [...[...folders].map(([name, inside]) => ({ name, path: under + name, files: inside })).sort((a, b) => byName(a.name, b.name)), ...rows];
}

/** What a file or a folder is, in a word or two, and its icon. @a root: the project's name (its first sheet's). */
export function describe(row: FileRow, root: string): { what: string; icon: IconName } {
  const ext = /\.([^./]+)$/.exec(row.name)?.[1].toLowerCase() ?? "";
  if ("files" in row) {
    if (ext === "pretty") return { what: "Footprint library", icon: "footprint" };
    if (ext === "kicad_symdir") return { what: "Symbol library", icon: "symbol" };
    if (ext === "kicad_blocks") return { what: "Design block library", icon: "designBlock" };
    if (ext === "kicad_block") return { what: "Design block", icon: "designBlock" };
    return { what: "Folder", icon: "folder" };
  }
  if (row.file.special === "link") return { what: "Link to another file", icon: "link" };
  if (row.file.special === "submodule") return { what: "Git submodule", icon: "git" };
  switch (row.file.kind) {
    case "project":
      return { what: "Project file", icon: "repo" };
    case "schematic":
      return { what: row.path === `${root}.kicad_sch` ? "Main schematic sheet" : "Schematic sheet", icon: "sheet" };
    case "board":
      return { what: "Board", icon: "layers" };
    case "library":
      if (ext === "kicad_sym") return { what: "Symbol library", icon: "symbol" };
      if (ext === "kicad_mod") return { what: "Footprint", icon: "footprint" };
      if (ext === "kicad_wks") return { what: "Drawing sheet", icon: "pageSettings" };
      if (ext === "kicad_dbl" || ext === "kicad_httplib") return { what: "Database library", icon: "symbol" };
      return { what: "Design block file", icon: "designBlock" };
    case "settings":
      return { what: /lib-table$/.test(row.name) ? "Library table" : ext === "kicad_dru" ? "Custom design rules" : ext === "wbk" ? "Simulator workbook" : ext === "kicad_jobset" ? "Jobset" : "Settings", icon: ext === "wbk" ? "simulator" : "settings" };
    case "model":
      return { what: "3D model", icon: "model" };
    case "simulation":
      return { what: "Simulation model", icon: "simulator" };
    default:
      return { what: ext ? `${ext.toUpperCase()} file` : "File", icon: "datasheet" };
  }
}

/** Where @a row opens (@a tab: in a tab of its own, as git has it), or null: nothing here shows it. */
export function opens(row: FileRow, repo: Pick<RepoInfo, "url" | "defaultBranch">, project: RepoInfo["projects"][number]): { href: string; tab?: boolean } | null {
  const { dirPath } = project;
  if ("files" in row) return { href: `${repo.url}/-/files/${encodePath(row.path)}` };
  const { file, path } = row;
  if (file.special) return null;
  if (file.kind === "project") return { href: project.url };
  if (file.kind === "schematic") return { href: `${project.url}?sheet=${encodeURIComponent(path)}` };
  if (file.kind === "board") return project.boardUrl ? { href: project.boardUrl } : null;
  if (file.kind === "other") return { href: `${repo.url}/-/raw/${encodeURIComponent(repo.defaultBranch)}/${encodePath(dirPath ? `${dirPath}/${path}` : path)}`, tab: true };
  const dir = dirOf(path);
  if (/\.kicad_sym$/i.test(path)) return { href: /\.kicad_symdir$/i.test(dir) ? libraryUrl(repo.url, "symbols", dirPath, dir) : libraryUrl(repo.url, "symbols", dirPath, path) };
  if (/\.kicad_mod$/i.test(path)) return /\.pretty$/i.test(dir) ? { href: libraryUrl(repo.url, "footprints", dirPath, dir, stem(path)) } : null;
  if (/\.kicad_wks$/i.test(path)) return { href: drawingSheetUrl(repo.url, dirPath, path) };
  return null;
}

/** The editor of the library that the folder at @a path is, or null: it's no library. */
export function folderEditor(path: string, repo: Pick<RepoInfo, "url">, dirPath: string) {
  if (/\.pretty$/i.test(path)) return { href: libraryUrl(repo.url, "footprints", dirPath, path), label: "Open in Footprint Editor" };
  if (/\.kicad_symdir$/i.test(path)) return { href: libraryUrl(repo.url, "symbols", dirPath, path), label: "Open in Symbol Editor" };
  return null;
}

/** Where @a file downloads from: KiCad's documents as they are now, in KiCad 10's format. */
export function downloadUrl(file: ProjectFile, repo: Pick<RepoInfo, "url" | "defaultBranch">, project: RepoInfo["projects"][number]): string | null {
  if (file.special) return null;
  const api = `/api/projects/${encodeURIComponent(project.id)}`;
  if (file.kind === "board") return project.board ? `/api/boards/${encodeURIComponent(project.board)}/download?format=kicad10&save=1` : null;
  if (file.kind === "schematic" || file.kind === "project") return `${api}/download?format=kicad10&save=1&path=${encodeURIComponent(file.path)}`;
  if (file.kind === "other") return opens({ name: file.path, path: file.path, file }, repo, project)!.href;
  return `${api}/files/${encodePath(file.path)}?save=1`;
}

/** Can it be deleted here? The project's documents and their settings go in the editors, or with the project. */
export const deletable = (f: ProjectFile) => f.kind === "library" || f.kind === "settings" || f.kind === "model" || f.kind === "simulation" || f.kind === "other";

/** Where a chosen file goes: under @a folder, by its path in the folder it was chosen with. Null: not one to add (a
 *  repository's own folder, or what an operating system leaves in one). */
export function placeOf(path: string, folder: string): string | null {
  const parts = path.split("/").filter(Boolean);
  if (!parts.length || parts.includes(".git") || /^(\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(parts.at(-1)!)) return null;
  return folder ? `${folder}/${parts.join("/")}` : parts.join("/");
}

/** The folder in @a paths that is the project itself (it has the project's file), so that its files go where the project's
 *  are: "esp/" of esp/esp.kicad_pro. "" for none. */
export function projectFolderIn(paths: readonly string[], projectName: string) {
  const at = paths.filter((p) => p.endsWith(`/${projectName}.kicad_pro`)).sort((a, b) => a.length - b.length)[0];
  const top = at ? `${dirOf(at)}/` : "";
  return top && paths.every((p) => p.startsWith(top)) ? top : "";
}
