// SPDX-License-Identifier: AGPL-3.0-or-later
// Which files the page and the server take for another tool's design (convert-formats.ts), and what a zip holds (convert.ts).
import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { convertedDesign, importFailure, isOlderKicadDesign, isOtherToolDesign, usedInConversion, type ImportReply } from "../../src/convert-formats";
import { zipNames } from "../../src/convert";

const { zipSync } = createRequire(new URL("../../../server/package.json", import.meta.url))("fflate") as typeof import("fflate");

const half = (ok: boolean, error?: string) => ({ ok, error, report: null });
const reply = (r: Partial<ImportReply>): ImportReply => ({
  ok: true, name: "x", sources: [], unused: [], schematic: null, board: null, notes: [], messages: [], files: [], ...r,
});
const files = ["x.kicad_pcb", "x.kicad_pro", "x.kicad_dru", "lib.pretty/a.kicad_mod"].map((name) => ({ name, data: btoa(name) }));

test("another tool's design, not KiCad's own", () => {
  expect(isOtherToolDesign(["amp.sch", "amp.brd"])).toBe(true);
  expect(isOtherToolDesign(["a/Board.PcbDoc", "a/notes.pdf"])).toBe(true);
  expect(isOtherToolDesign(["a/x.kicad_pro", "a/x.kicad_sch", "a/old/x.sch"])).toBe(false);
  expect(isOtherToolDesign(["notes.pdf"])).toBe(false);
});

test("a KiCad project from before KiCad 6", () => {
  for (const old of [
    ["a/x.pro", "a/x.sch", "a/x.kicad_pcb"], ["x.pro", "x.brd"], ["a/X.SCH", "a/X.kicad_pcb"], ["x.sch", "x-cache.lib"], ["x.kicad_pro", "x.sch"],
  ]) expect(isOlderKicadDesign(old)).toBe(true);
  for (const other of [
    ["x.kicad_pro", "x.kicad_sch", "x.pro", "x.sch"], ["x.sch", "x.brd"], ["fw/app.pro", "x.kicad_pro", "x.kicad_pcb"], ["x.kicad_pcb"],
  ]) expect(isOlderKicadDesign(other)).toBe(false);
  const files = ["a/x.pro", "a/x-cache.lib", "a/fp.pretty/r.kicad_mod", "a/3d/case.step.gz", "a/sym-lib-table"];
  expect(files.every((f) => usedInConversion(f, true))).toBe(true);
  expect(files.some((f) => usedInConversion(f))).toBe(false);
  expect(usedInConversion("a/x.net", true)).toBe(false);
});

test("of a folder, only what the converter reads", () => {
  expect(["a/x.SchDoc", "a/logo.png", "a/sym/r.sym", "a/gafrc", "a/x.zip"].every(usedInConversion)).toBe(true);
  expect(["a/case.step", "a/x.pdf", "a/README.md"].some(usedInConversion)).toBe(false);
});

test("a zip's names without unpacking it", async () => {
  const zip = zipSync({ "d/amp.sch": new Uint8Array(3), "d/amp.brd": new Uint8Array(100_000), "d/é.txt": new Uint8Array(0) });
  expect(await zipNames(new Blob([zip as BlobPart]))).toEqual(["d/amp.sch", "d/amp.brd", "d/é.txt"]);
  expect(await zipNames(new Blob(["not a zip"]))).toEqual([]);
});

test("a schematic makes a project; without one it's a board", () => {
  const project = convertedDesign(reply({ schematic: half(true), board: half(true), files }));
  expect(project.kind === "project" && project.files.map((f) => [f.path, f.file.name])).toEqual([
    ["x.kicad_pcb", "x.kicad_pcb"], ["x.kicad_pro", "x.kicad_pro"], ["x.kicad_dru", "x.kicad_dru"], ["lib.pretty/a.kicad_mod", "a.kicad_mod"],
  ]);
  const board = convertedDesign(reply({ schematic: half(false, "bad"), board: half(true), files }));
  expect(board.kind === "board" && [board.pcb.name, board.pro?.name, board.dru?.name]).toEqual(["x.kicad_pcb", "x.kicad_pro", "x.kicad_dru"]);
});

test("why nothing was converted, said once", () => {
  expect(importFailure(reply({ ok: false, error: "No.", schematic: half(false, "No."), board: half(false, "Nor this.") }))).toBe("No. Nor this.");
  expect(importFailure(reply({ ok: false }))).toContain("no reason");
});
