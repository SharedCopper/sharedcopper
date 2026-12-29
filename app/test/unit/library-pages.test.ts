// SPDX-License-Identifier: AGPL-3.0-or-later
// The library editor's URLs (src/repo-urls.ts): what they name, and that a link comes apart the way it was made.

import { expect, test } from "bun:test";
import { drawingSheetUrl, kicadLibraryUrl, libraryProjects, libraryUrl, orgLibraryUrl, parseDrawingSheetPage, parseLibraryPage, parseOwnedLibraryPage, parseRepoPage, userLibraryUrl } from "../../src/repo-urls";

test("a library's page", () => {
  expect(parseLibraryPage("/acme/widget/-/symbols/libs/My%20Parts.kicad_sym")).toEqual({ repo: "acme/widget", kind: "symbols", library: "libs/My Parts.kicad_sym" });
  expect(parseLibraryPage("/acme/boards/widget/-/symbols/a.kicad_symdir")).toEqual({ repo: "acme/boards/widget", kind: "symbols", library: "a.kicad_symdir" });
  // One of KiCad's: named by the query
  expect(parseLibraryPage("/acme/widget/-/symbols")).toEqual({ repo: "acme/widget", kind: "symbols", library: "" });
  for (const other of ["/acme/widget", "/acme/widget/-/board", "/acme/widget/-/settings", "/acme/-/symbols/a.kicad_sym", "/", "/acme/widget/-/symbols/%E0%A4%A"])
    expect(parseLibraryPage(other)).toBeNull();
  expect(parseLibraryPage("/acme/widget/-/footprints/libs/Parts.pretty")).toEqual({ repo: "acme/widget", kind: "footprints", library: "libs/Parts.pretty" });
  for (const other of ["/acme/widget/-/toString/a", "/acme/widget/-"]) expect(parseLibraryPage(other)).toBeNull();
  // The board editor's pages stay its own
  expect(parseRepoPage("/acme/widget/-/symbols/a.kicad_sym")).toBeNull();
});

test("a link comes apart the way it was made", () => {
  const url = new URL(libraryUrl("/acme/widget", "symbols", "hw/main", "libs/50% off #1.kicad_sym", "R&D?"), "https://example.com");
  const page = parseLibraryPage(url.pathname)!;
  expect(page.library).toBe("hw/main/libs/50% off #1.kicad_sym");
  expect(url.searchParams.get("symbol")).toBe("R&D?");
  expect(libraryProjects([{ id: "p", dirPath: "hw/main" }], page.library)).toEqual([{ project: "p", path: "libs/50% off #1.kicad_sym" }]);
});

test("each kind's own query, and the user's and an organization's libraries", () => {
  expect(libraryUrl("/acme/widget", "footprints", "", "libs/Parts.pretty", "SOT-23")).toBe("/acme/widget/-/footprints/libs/Parts.pretty?footprint=SOT-23");
  expect(kicadLibraryUrl("/acme/widget", "footprints", "Package_SO", "SOIC-8")).toBe("/acme/widget/-/footprints?kicad=Package_SO&footprint=SOIC-8");
  expect(kicadLibraryUrl("/acme/widget", "symbols", "Device")).toBe("/acme/widget/-/symbols?kicad=Device");
  expect(userLibraryUrl("footprints", "libs/My Parts.pretty")).toBe("/settings/footprints/My%20Parts.pretty");
  expect(parseOwnedLibraryPage("/settings/footprints/My%20Parts.pretty")).toEqual({ org: null, kind: "footprints", library: "libs/My Parts.pretty" });
  expect(parseOwnedLibraryPage("/settings/symbols/Mine.kicad_sym")).toEqual({ org: null, kind: "symbols", library: "libs/Mine.kicad_sym" });
  expect(orgLibraryUrl("acme", "symbols", "libs/Our Parts.kicad_sym", "R&D")).toBe("/acme/-/symbols/Our%20Parts.kicad_sym?symbol=R%26D");
  expect(parseOwnedLibraryPage("/acme/-/symbols/Our%20Parts.kicad_sym")).toEqual({ org: "acme", kind: "symbols", library: "libs/Our Parts.kicad_sym" });
  for (const other of ["/settings/tokens/x", "/acme/-/usage/x", "/acme/-/symbols", "/acme/widget/-/symbols/a.kicad_sym", "/acme/-/symbols/%E0%A4%A"])
    expect(parseOwnedLibraryPage(other)).toBeNull();
});

test("a drawing sheet's page", () => {
  const url = new URL(drawingSheetUrl("/acme/boards/widget", "hw/main", "sheets/50% off #1.kicad_wks"), "https://example.com");
  expect(parseDrawingSheetPage(url.pathname)).toEqual({ repo: "acme/boards/widget", sheet: "hw/main/sheets/50% off #1.kicad_wks" });
  expect(parseDrawingSheetPage(drawingSheetUrl("/acme/widget", "", "a.kicad_wks"))).toEqual({ repo: "acme/widget", sheet: "a.kicad_wks" });
  for (const other of ["/acme/widget", "/acme/widget/-/drawing-sheets", "/acme/-/drawing-sheets/a.kicad_wks", "/acme/widget/-/symbols/a.kicad_sym", "/acme/widget/-/drawing-sheets/%E0%A4%A"])
    expect(parseDrawingSheetPage(other)).toBeNull();
  expect(parseLibraryPage(url.pathname)).toBeNull();
});

test("the nearest project first", () => {
  const projects = [
    { id: "root", dirPath: "" },
    { id: "hw", dirPath: "hw" },
    { id: "hw2", dirPath: "hw2" },
    { id: "inner", dirPath: "hw/inner" },
  ];
  expect(libraryProjects(projects, "hw/inner/a.kicad_sym")).toEqual([
    { project: "inner", path: "a.kicad_sym" },
    { project: "hw", path: "inner/a.kicad_sym" },
    { project: "root", path: "hw/inner/a.kicad_sym" },
  ]);
  expect(libraryProjects(projects, "hw2/a.kicad_sym").map((p) => p.project)).toEqual(["hw2", "root"]);
});
