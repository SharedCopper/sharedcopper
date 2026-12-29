// SPDX-License-Identifier: AGPL-3.0-or-later
// What the Gerber viewer calls things (app/src/gerber/names.ts).

import { describe, expect, test } from "bun:test";
import { apertureText, boardLayerTitle, filesTitle, functionTitle, itemTitle, layerTitle, lengthText, openedNotes, sideOf } from "../../src/gerber/names";
import type { GerberItem } from "../../src/gerber/types";

const file = (name: string, archive = "") => ({ name, archive });
const layer = (change: Partial<Parameters<typeof layerTitle>[0]>) => ({ boardLayer: null, function: [], name: "a.gbr", drill: false, ...change });
const item = (change: Partial<GerberItem>) => ({ layer: 1, index: 0, shape: "line", clear: false, bbox: [0, 0, 1, 1], ...change }) as GerberItem;

test("layers are named by what they are on the board, else by their file", () => {
  expect(["F.Cu", "In3.Cu", "B.SilkS", "Edge.Cuts", "User.2", "Something"].map(boardLayerTitle)).toEqual(["Front copper", "Inner copper 3", "Back silkscreen", "Board outline", "User 2", "Something"]);
  expect(layerTitle(layer({ boardLayer: "F.Mask" }))).toBe("Front solder mask");
  expect(layerTitle(layer({ name: "fab/top.art" }))).toBe("top.art");
  expect(layerTitle(layer({ drill: true, function: ["NonPlated", "1", "4", "NPTH"] }))).toBe("Non-plated holes");
  expect(layerTitle(layer({ drill: true, function: ["Plated", "1", "2", "Blind"] }))).toBe("Blind holes, layers 1 to 2");
  expect(layerTitle(layer({ drill: true }))).toBe("Holes");
});

test("holes and the outline are on both sides of the board", () => {
  expect(["F.Cu", "B.Paste", "In1.Cu", "Edge.Cuts", "holes", null].map((boardLayer) => sideOf({ boardLayer, drill: false }))).toEqual(["front", "back", "inner", "both", "both", "both"]);
});

test("what the files are together", () => {
  expect(filesTitle([], null)).toBe("");
  expect(filesTitle([file("a.gbr", "fab.zip"), file("b.gbr", "fab.zip")], { name: "Board" })).toBe("fab.zip");
  expect(filesTitle([file("a.gbr"), file("b.gbr")], { name: "Board" })).toBe("Board");
  expect(filesTitle([file("x/usb-hub-F_Cu.gbr"), file("x/usb-hub-B_Cu.gbr")], null)).toBe("usb-hub");
  // (Not half a word: "front" and "frame" share "fr")
  expect(filesTitle([file("front.gbr"), file("frame.gbr")], null)).toBe("2 files");
  expect(filesTitle([file("board.gbr")], null)).toBe("board.gbr");
});

test("X2's functions in words", () => {
  expect(functionTitle("SMDPad,CuDef")).toBe("SMD pad, copper-defined");
  expect(functionTitle("Plated,PTH,ViaDrill")).toBe("Via hole, plated");
  expect(functionTitle("NonPlated,NPTH,ComponentDrill,PressFit")).toBe("Component hole, non-plated, press-fit");
  expect(functionTitle("SomethingNew")).toBe("Something new");
});

describe("lengths", () => {
  test("in the unit in use, without zeros at the end unless they're wanted", () => {
    expect(lengthText(200_000, "mm")).toBe("0.2");
    expect(lengthText(200_000, "mm", true)).toBe("0.2000");
    expect(lengthText(25_400_000, "in")).toBe("1");
    expect(lengthText(254_000, "mils")).toBe("10");
    expect(lengthText(100_000_000, "mm")).toBe("100");
  });
  test("zero has no sign", () => {
    expect(lengthText(-0, "mm")).toBe("0");
    expect(lengthText(-10, "mm", true)).toBe("0.0000");
    expect(lengthText(-100, "mm")).toBe("-0.0001");
  });
  test("apertures", () => {
    const a = { dcode: 10, type: "rect" as const, size: [1_000_000, 500_000] as [number, number] };
    expect(apertureText(a, "mm")).toBe("Rectangle, 1 × 0.5\u00a0mm");
    expect(apertureText({ ...a, size: [1_000_000, 1_000_000] }, "mm")).toBe("Square, 1\u00a0mm");
    expect(apertureText({ ...a, type: "circle" }, "mm", true)).toBe("Drill, 1\u00a0mm");
  });
});

test("what an item is depends on its layer", () => {
  const copper = { drill: false, boardLayer: "F.Cu" };
  const ink = { drill: false, boardLayer: "F.SilkS" };
  expect(itemTitle(item({ function: "Conductor" }), copper)).toBe("Track");
  expect(itemTitle(item({}), ink)).toBe("Line");
  expect(itemTitle(item({ shape: "region" }), copper)).toBe("Copper area");
  expect(itemTitle(item({ shape: "region" }), ink)).toBe("Filled area");
  expect(itemTitle(item({ shape: "flash", function: "ViaPad" }), copper)).toBe("Via pad");
  expect(itemTitle(item({ clear: true }), copper)).toBe("Cleared area");
  expect(itemTitle(item({ shape: "flash" }), { drill: true, boardLayer: "holes" })).toBe("Hole");
});

test("files that didn't open are told of together, by what's wrong", () => {
  expect(openedNotes([])).toEqual([]);
  expect(
    openedNotes([
      { file: "a/readme.txt", kind: "unknown" },
      { file: "bom.csv", kind: "unknown" },
      { file: "x.pdf", kind: "unknown" },
      { file: "y.pdf", kind: "unknown" },
      { file: "bad.zip", kind: "zip-bad" },
      { file: "ok.gbrjob", kind: "job" },
    ]),
  ).toEqual(["readme.txt, bom.csv, and 2 others aren't Gerber or drill files, so they weren't opened.", "bad.zip couldn't be unzipped. It may be damaged."]);
});
