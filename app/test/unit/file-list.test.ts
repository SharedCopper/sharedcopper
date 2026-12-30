// SPDX-License-Identifier: AGPL-3.0-or-later
// Project Files' list: a folder's rows, what each is called, where it opens and downloads from, and where added files go.
import { expect, test } from "bun:test";
import type { RepoInfo } from "../../src/repo-urls";
import { deletable, describe, downloadUrl, folderEditor, folderRows, opens, placeOf, projectFolderIn, type FileRow, type ProjectFile } from "../../src/pages/file-list";

const file = (path: string, kind: ProjectFile["kind"], special?: ProjectFile["special"]): ProjectFile => ({ path, kind, bytes: 10, ...(special ? { special } : {}) });
const files = [
  file("README.md", "other"),
  file("amp.kicad_pcb", "board"),
  file("amp.kicad_pro", "project"),
  file("amp.kicad_sch", "schematic"),
  file("sheets/out 2.kicad_sch", "schematic"),
  file("lib/R10.kicad_mod", "library"),
  file("lib/parts.kicad_sym", "library"),
  file("lib/parts.pretty/R2.kicad_mod", "library"),
  file("lib/parts.pretty/R10.kicad_mod", "library"),
  file("lib/split.kicad_symdir/A.kicad_sym", "library"),
  file("frame.kicad_wks", "library"),
  file("3d/U1.step", "model"),
  file("sym-lib-table", "settings"),
  file("current", "other", "link"),
];
const project = { id: "p1", dirPath: "", name: "amp", board: "b1", title: null, path: "", url: "/acme/amp", boardUrl: "/acme/amp/-/board" };
const repo = { url: "/acme/amp", defaultBranch: "master" } as RepoInfo;
const row = (path: string): FileRow => ({ name: path.split("/").at(-1)!, path, file: files.find((f) => f.path === path)! });

test("a folder's rows: folders first, by name, numbers as numbers", () => {
  expect(folderRows(files, "").map((r) => r.name)).toEqual(["3d", "lib", "sheets", "amp.kicad_pcb", "amp.kicad_pro", "amp.kicad_sch", "current", "frame.kicad_wks", "README.md", "sym-lib-table"]);
  expect(folderRows(files, "lib/parts.pretty").map((r) => r.name)).toEqual(["R2.kicad_mod", "R10.kicad_mod"]);
  const lib = folderRows(files, "")[1];
  expect("files" in lib && lib.files.length).toBe(5);
  expect(folderRows(files, "li")).toEqual([]);
});

test("what each is called", () => {
  const what = (r: FileRow) => describe(r, "amp").what;
  expect(["amp.kicad_sch", "sheets/out 2.kicad_sch", "lib/parts.kicad_sym", "frame.kicad_wks", "sym-lib-table", "3d/U1.step", "README.md", "current"].map((p) => what(row(p)))).toEqual([
    "Main schematic sheet",
    "Schematic sheet",
    "Symbol library",
    "Drawing sheet",
    "Library table",
    "3D model",
    "MD file",
    "Link to another file",
  ]);
  expect(what({ name: "parts.pretty", path: "lib/parts.pretty", files: [] })).toBe("Footprint library");
});

test("where each opens", () => {
  const to = (p: string) => opens(row(p), repo, project)?.href ?? null;
  expect(to("amp.kicad_pro")).toBe("/acme/amp");
  expect(to("amp.kicad_pcb")).toBe("/acme/amp/-/board");
  expect(to("sheets/out 2.kicad_sch")).toBe("/acme/amp?sheet=sheets%2Fout%202.kicad_sch");
  expect(to("lib/parts.kicad_sym")).toBe("/acme/amp/-/symbols/lib/parts.kicad_sym");
  expect(to("lib/split.kicad_symdir/A.kicad_sym")).toBe("/acme/amp/-/symbols/lib/split.kicad_symdir");
  expect(to("lib/parts.pretty/R2.kicad_mod")).toBe("/acme/amp/-/footprints/lib/parts.pretty?footprint=R2");
  expect(to("lib/R10.kicad_mod")).toBeNull();
  expect(to("frame.kicad_wks")).toBe("/acme/amp/-/drawing-sheets/frame.kicad_wks");
  expect(opens(row("README.md"), repo, project)).toEqual({ href: "/acme/amp/-/raw/master/README.md", tab: true });
  expect(to("current")).toBeNull();
  expect(folderEditor("lib/parts.pretty", repo, "")?.href).toBe("/acme/amp/-/footprints/lib/parts.pretty");
  expect(folderEditor("lib", repo, "")).toBeNull();
});

test("where each downloads from, and which can be deleted", () => {
  const from = (p: string) => downloadUrl(row(p).file, repo, project);
  expect(from("amp.kicad_pcb")).toBe("/api/boards/b1/download?format=kicad10&save=1");
  expect(from("sheets/out 2.kicad_sch")).toBe("/api/projects/p1/download?format=kicad10&save=1&path=sheets%2Fout%202.kicad_sch");
  expect(from("3d/U1.step")).toBe("/api/projects/p1/files/3d/U1.step?save=1");
  expect(from("README.md")).toBe("/acme/amp/-/raw/master/README.md");
  expect(from("current")).toBeNull();
  expect(files.filter((f) => !deletable(f)).map((f) => f.path)).toEqual(["amp.kicad_pcb", "amp.kicad_pro", "amp.kicad_sch", "sheets/out 2.kicad_sch"]);
});

test("where added files go", () => {
  expect(placeOf("notes.md", "docs")).toBe("docs/notes.md");
  expect(placeOf("fw/src/main.c", "")).toBe("fw/src/main.c");
  expect(placeOf("fw/.git/HEAD", "")).toBeNull();
  expect(placeOf("fw/.DS_Store", "")).toBeNull();
  // The project's own folder is the project, not a folder in it
  expect(projectFolderIn(["amp/amp.kicad_pro", "amp/lib/a.kicad_sym"], "amp")).toBe("amp/");
  expect(projectFolderIn(["amp/amp.kicad_pro", "other/a.txt"], "amp")).toBe("");
  expect(projectFolderIn(["fw/main.c"], "amp")).toBe("");
});
