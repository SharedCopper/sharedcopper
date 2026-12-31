// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the next click does with KiCad's shape tools, on a sheet, in a symbol, and on a board.

import type { CommandId } from "../keys/commands";
import type { PcbArcMode } from "../protocol";

/** Before anything is drawn, and once something is. */
export type Hints = [idle: string, busy: string];

/** For each click: how many points are placed before it. */
const STEPS: Record<"ellipseArc" | "bezier", string[]> = {
  ellipseArc: ["Click a corner of the bounding box", "Click the opposite corner", "Click where the arc starts", "Click where the arc ends"],
  bezier: ["Click the start", "Click the first control point", "Click the end", "Click the second control point"],
};

/** (The first says what the mode's clicks are.) */
const ARC_STEPS: Record<PcbArcMode, string[]> = {
  center: ["Click the center, then the start, then the end", "Click the start", "Click the end"],
  startEndMid: ["Click the start, then the end, then a point on the arc", "Click the end", "Click a point on the arc"],
  startEndCenter: ["Click the start, then the end, then the center", "Click the end", "Click the center"],
  tangent: [
    "Click an endpoint of a line or arc to continue from, then click the arc's end",
    "Click a point in the arc's starting direction",
    "Click the end",
  ],
  startDirEnd: [
    "Click the start, then a point in the arc's starting direction, then the end",
    "Click a point in the arc's starting direction",
    "Click the end",
  ],
};

/** What the next click does with an arc, an elliptical arc, or a curve; undefined for the tools with two clicks. */
export function stepHint(tool: string, s: { busy: boolean; step?: number; arcMode?: PcbArcMode }): string | undefined {
  // (An arc that continues a line has its start and direction, so its end is all that's missing)
  if (tool === "arc" && s.busy && !s.step) return "Click the end";
  const steps = tool === "arc" ? ARC_STEPS[s.arcMode ?? "center"] : tool === "ellipseArc" || tool === "bezier" ? STEPS[tool] : undefined;
  return steps?.[Math.min(s.busy ? (s.step ?? 0) : 0, steps.length - 1)];
}

export const SHAPE_HINTS = {
  textBox: ["Click a corner", "Click the opposite corner, then enter the text"],
  rectangle: ["Click a corner", "Click the opposite corner"],
  circle: ["Click the center", "Click a point on the circle"],
  ellipse: ["Click a corner of the bounding box", "Click the opposite corner"],
} satisfies Record<string, Hints>;

/** @a finish: the editor's command that ends it. */
export const polygonHints = (finish: CommandId): Hints => ["Click the first corner", `Click the next corner; to finish, double-click[ or press {${finish}}]`];
