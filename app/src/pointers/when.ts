// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Which pointer the editors show, from the page's own state: the active tool, what it holds, and the modifier keys.
// KiCad's choices are the guide (plans/tool-pointers.md has where these differ, and why).

import type { SymbolTool } from "../library/symbol-tools";
import type { PcbDrawToolName, SchDrawToolName } from "../protocol";
import type { SheetTool } from "../sheet/tools";
import type { ArrowPointer, PointerName } from "./art";

/** A drawn pointer, or the system's closed hand while the view is panned. */
export type Shown = PointerName | "grabbing";

/** modsOf()'s bits (collab/tools.ts). */
const SHIFT = 1;
const CTRL = 2;
const BOTH = SHIFT | CTRL;

/** What a click does to the selection: SELECTION_TOOL::setModifiersState(). */
export const clickPointer = (mods: number): ArrowPointer =>
  (mods & BOTH) === BOTH ? "remove" : mods & SHIFT ? "add" : mods & CTRL ? "toggle" : "select";

/** What a selection box does, by the keys held when it began: Shift and Ctrl both add, together they take away. */
export const boxPointer = (mods: number): ArrowPointer => ((mods & BOTH) === BOTH ? "remove" : mods & BOTH ? "add" : "select");

/** What either editor's selection does with the pointer. */
export interface Selecting {
  mods: number;
  /** The modifiers a selection box in progress began with; null: none in progress. */
  box: number | null;
  /** Items follow the pointer. */
  holding: boolean;
}

const selecting = (s: Selecting): PointerName => (s.holding ? "move" : s.box !== null ? boxPointer(s.box) : clickPointer(s.mods));

export interface BoardPointerState extends Selecting {
  tool: "select" | "route" | "zone" | "draw" | "place" | "measure" | "constrain" | "deleteItems";
  /** The drawing tool running (tool "draw"), and whether its item is begun. */
  draw: PcbDrawToolName;
  drawing: boolean;
  /** The point editor's handle is under the pointer. */
  handle: boolean;
  /** A dialog waits for a click on the board. */
  picking: boolean;
  /** Nothing here can change (an old version shown, or a page that only watches). */
  readOnly: boolean;
  panning: boolean;
}

const BOARD_DRAW: Partial<Record<PcbDrawToolName, PointerName>> = {
  line: "draw",
  rectangle: "draw",
  circle: "draw",
  ellipse: "draw",
  arc: "draw",
  ellipseArc: "draw",
  bezier: "draw",
  polygon: "draw",
  text: "text",
  textBox: "text",
  table: "text",
  viaStitch: "zone",
  alignedDimension: "measure",
  orthogonalDimension: "measure",
  centerDimension: "measure",
  radialDimension: "measure",
  leader: "measure",
};

export function boardPointer(s: BoardPointerState): Shown {
  if (s.panning) return "grabbing";
  if (s.tool === "deleteItems") return "eraser";
  if (s.picking) return "cross";
  if (s.readOnly) return "select";
  switch (s.tool) {
    case "select":
      return s.handle && s.box === null ? "move" : selecting(s);
    case "route":
    case "zone":
    case "measure":
      return s.tool;
    case "draw":
      // Text in hand shows where it goes itself: the pointer only marks the point
      return s.draw === "text" && s.drawing ? "cross" : (BOARD_DRAW[s.draw] ?? "cross");
    default:
      return "cross";
  }
}

export interface SchematicPointerState extends Selecting {
  draw: SchDrawToolName;
  /** A label or text follows the pointer. */
  placing: boolean;
  /** A point of what is selected is under the pointer, or being dragged. */
  handle: boolean;
  picking: boolean;
  /** A click deletes what is there. */
  deleting: boolean;
  panning: boolean;
}

const SCHEMATIC_DRAW: Partial<Record<SchDrawToolName, PointerName>> = {
  wire: "wire",
  bus: "bus",
  lines: "draw",
  ruleArea: "draw",
  sheet: "draw",
  label: "text",
  globalLabel: "text",
  hierLabel: "text",
  classLabel: "text",
  text: "text",
  textBox: "text",
  table: "text",
  rectangle: "draw",
  circle: "draw",
  ellipse: "draw",
  arc: "draw",
  ellipseArc: "draw",
  bezier: "draw",
  polygon: "draw",
};

export function schematicPointer(s: SchematicPointerState): Shown {
  if (s.panning) return "grabbing";
  if (s.deleting) return "eraser";
  if (s.picking) return "cross";
  if (!s.draw) return s.handle && s.box === null ? "move" : selecting(s);
  return s.placing ? "cross" : (SCHEMATIC_DRAW[s.draw] ?? "cross");
}

export interface SymbolPointerState extends Selecting {
  tool: SymbolTool;
  /** A new pin or text follows the pointer. */
  placing: boolean;
  /** An edit point is under the pointer, or being dragged. */
  handle: boolean;
  panning: boolean;
}

export function symbolPointer(s: SymbolPointerState): Shown {
  if (s.panning) return "grabbing";
  if (!s.tool) return s.handle && s.box === null ? "move" : selecting(s);
  if (s.tool === "deleteItems") return "eraser";
  if (s.placing || s.tool === "pin" || s.tool === "anchor") return "cross";
  return s.tool === "text" || s.tool === "textBox" ? "text" : "draw";
}

export interface SheetPointerState extends Selecting {
  tool: SheetTool;
  /** A new item follows the pointer. */
  placing: boolean;
  /** The end of a line, or a corner, is under the pointer or being dragged. */
  handle: boolean;
  panning: boolean;
}

/** The drawing sheet editor's. */
export function sheetPointer(s: SheetPointerState): Shown {
  if (s.panning) return "grabbing";
  if (s.placing) return "cross";
  if (!s.tool) return s.handle && s.box === null ? "move" : selecting(s);
  return s.tool === "deleteItems" ? "eraser" : s.tool === "text" ? "text" : "draw";
}
