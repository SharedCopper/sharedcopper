// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, test } from "bun:test";
import { renderPointer } from "../../pointer-plugin";
import { ARROW_POINTERS, CROSS_POINTERS, hotspot, POINTER_SCALES, POINTER_SIZE, POINTERS } from "../../src/pointers/art";
import { boardPointer, schematicPointer, symbolPointer, type BoardPointerState, type SchematicPointerState, type SymbolPointerState } from "../../src/pointers/when";

const SHIFT = 1, CTRL = 2, ALT = 4;
const board = (s: Partial<BoardPointerState>) =>
  boardPointer({ mods: 0, box: null, holding: false, tool: "select", draw: "", drawing: false, handle: false, picking: false, readOnly: false, panning: false, ...s });
const sch = (s: Partial<SchematicPointerState>) =>
  schematicPointer({ mods: 0, box: null, holding: false, draw: "", placing: false, handle: false, picking: false, deleting: false, panning: false, ...s });
const symbol = (s: Partial<SymbolPointerState>) =>
  symbolPointer({ mods: 0, box: null, holding: false, tool: "", placing: false, handle: false, panning: false, ...s });

describe("which pointer", () => {
  test("selecting: the keys show what a click does, in every editor", () => {
    for (const at of [board, sch, symbol]) {
      expect(at({})).toBe("select");
      expect(at({ mods: SHIFT })).toBe("add");
      expect(at({ mods: CTRL })).toBe("toggle");
      expect(at({ mods: SHIFT | CTRL })).toBe("remove");
      expect(at({ mods: ALT })).toBe("select");
    }
  });

  test("a selection box keeps what it began with; either key adds", () => {
    for (const at of [board, sch, symbol]) {
      expect(at({ box: 0, mods: SHIFT })).toBe("select");
      expect(at({ box: SHIFT })).toBe("add");
      expect(at({ box: CTRL })).toBe("add");
      expect(at({ box: SHIFT | CTRL, mods: 0 })).toBe("remove");
    }
  });

  test("moving items, a handle, panning, a dialog's pick, and read-only", () => {
    expect(board({ holding: true, mods: SHIFT })).toBe("move");
    expect(sch({ holding: true, mods: CTRL })).toBe("move");
    expect(board({ handle: true })).toBe("move");
    expect(board({ handle: true, tool: "route" })).toBe("route");
    expect(board({ handle: true, box: 0 })).toBe("select");
    expect(board({ panning: true, tool: "route" })).toBe("grabbing");
    expect(sch({ handle: true, mods: SHIFT })).toBe("move");
    expect(sch({ handle: true, draw: "arc" })).toBe("draw");
    expect(sch({ handle: true, box: 0 })).toBe("select");
    expect(sch({ panning: true, draw: "wire" })).toBe("grabbing");
    expect(board({ picking: true, mods: SHIFT })).toBe("cross");
    expect(sch({ picking: true })).toBe("cross");
    expect(board({ readOnly: true, mods: SHIFT })).toBe("select");
  });

  test("the board's tools", () => {
    expect(board({ tool: "route", mods: SHIFT })).toBe("route");
    expect(board({ tool: "zone" })).toBe("zone");
    expect(board({ tool: "measure" })).toBe("measure");
    expect(board({ tool: "place" })).toBe("cross");
    expect(board({ tool: "constrain" })).toBe("cross");
    expect(board({ tool: "draw", draw: "arc" })).toBe("draw");
    expect(board({ tool: "draw", draw: "text" })).toBe("text");
    expect(board({ tool: "draw", draw: "text", drawing: true })).toBe("cross");
    expect(board({ tool: "draw", draw: "textBox", drawing: true })).toBe("text");
    expect(board({ tool: "draw", draw: "leader" })).toBe("measure");
    expect(board({ tool: "draw", draw: "viaStitch" })).toBe("zone");
    expect(board({ tool: "draw", draw: "via" })).toBe("cross");
    expect(board({ tool: "draw", draw: "viaStack" })).toBe("cross");
    expect(board({ tool: "draw", draw: "tuneSkew" })).toBe("cross");
  });

  test("the schematic's tools", () => {
    expect(sch({ draw: "wire", mods: SHIFT })).toBe("wire");
    expect(sch({ draw: "bus" })).toBe("bus");
    expect(sch({ draw: "lines" })).toBe("draw");
    expect(sch({ draw: "sheet" })).toBe("draw");
    expect(sch({ draw: "globalLabel" })).toBe("text");
    expect(sch({ draw: "globalLabel", placing: true })).toBe("cross");
    expect(sch({ draw: "textBox" })).toBe("text");
    expect(sch({ draw: "table" })).toBe("text");
    expect(sch({ draw: "table", placing: true })).toBe("cross");
    expect(sch({ draw: "bezier" })).toBe("draw");
    expect(sch({ draw: "image" })).toBe("cross");
    expect(sch({ draw: "symbol" })).toBe("cross");
    expect(sch({ draw: "noConnect" })).toBe("cross");
  });

  test("the symbol editor's tools, a move, and an edit point", () => {
    expect(symbol({ tool: "polygon", mods: SHIFT })).toBe("draw");
    expect(symbol({ tool: "text" })).toBe("text");
    expect(symbol({ tool: "text", placing: true })).toBe("cross");
    expect(symbol({ tool: "textBox" })).toBe("text");
    expect(symbol({ tool: "pin" })).toBe("cross");
    expect(symbol({ tool: "anchor" })).toBe("cross");
    expect(symbol({ holding: true, mods: SHIFT })).toBe("move");
    expect(symbol({ handle: true })).toBe("move");
    expect(symbol({ handle: true, box: SHIFT })).toBe("add");
    expect(symbol({ panning: true, tool: "pin" })).toBe("grabbing");
  });

  test("deleting items, which has the canvas as a pick does", () => {
    expect(board({ tool: "deleteItems", picking: true, mods: SHIFT })).toBe("eraser");
    expect(sch({ deleting: true, picking: true })).toBe("eraser");
    expect(symbol({ tool: "deleteItems" })).toBe("eraser");
  });
});

describe("the images", () => {
  const drawn = (name: (typeof POINTERS)[number], theme: "dark" | "light", scale: number) => {
    const img = renderPointer(name, theme, scale);
    const { width, height, pixels } = img;
    return { width, height, alpha: (x: number, y: number) => pixels[(Math.floor(y) * width + Math.floor(x)) * 4 + 3] };
  };

  test("every one is drawn whole: the right size, and nothing cut off at its edges", () => {
    for (const name of POINTERS)
      for (const theme of ["dark", "light"] as const)
        for (const scale of POINTER_SCALES) {
          const img = drawn(name, theme, scale);
          const last = img.width - 1;
          expect([img.width, img.height]).toEqual([POINTER_SIZE * scale, POINTER_SIZE * scale]);
          let edge = 0;
          for (let i = 0; i <= last; i++) edge += img.alpha(i, 0) + img.alpha(0, i) + img.alpha(i, last) + img.alpha(last, i);
          expect(edge, `${name} ${theme} ${scale}x`).toBe(0);
        }
  });

  test("the hotspot is the arrow's tip, and the open centre of the crosshair's arms", () => {
    for (const scale of POINTER_SCALES) {
      const at = (v: number) => (v + 0.5) * scale;
      for (const name of ARROW_POINTERS) {
        const { x, y } = hotspot(name);
        const img = drawn(name, "dark", scale);
        expect(img.alpha(at(x), at(y))).toBeGreaterThan(200);
        // The tip: nothing further up or left than the halo's width
        expect(img.alpha(at(x - 2), at(y - 2))).toBeLessThan(20);
      }
      for (const name of CROSS_POINTERS) {
        const { x, y } = hotspot(name);
        const img = drawn(name, "dark", scale);
        expect(img.alpha(at(x), at(y))).toBe(0);
        for (const [dx, dy] of [[-5, 0], [5, 0], [0, -5], [0, 5]]) expect(img.alpha(at(x + dx), at(y + dy))).toBe(255);
      }
    }
  });
});
