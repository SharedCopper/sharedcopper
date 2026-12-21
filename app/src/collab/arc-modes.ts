// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's ways to draw an arc, in the board's drawing tools and the symbol editor's.

import type { PcbArcMode } from "../protocol";

/** KiCad's arc modes (the Draw Arc actions' names). */
export const ARC_MODES: { mode: PcbArcMode; label: string }[] = [
  { mode: "center", label: "Center, Start, End" },
  { mode: "startEndMid", label: "Start, End, Midpoint" },
  { mode: "startEndCenter", label: "Start, End, Center" },
  { mode: "tangent", label: "Tangent" },
  { mode: "startDirEnd", label: "Start, Direction, End" },
];

/** What the clicks of each are. */
export const ARC_HINTS: Record<PcbArcMode, string> = {
  center: "Click the center, then the start, then the end",
  startEndMid: "Click the start, then the end, then a point on the arc",
  startEndCenter: "Click the start, then the end, then the center",
  tangent: "Click an endpoint of a line or arc to continue from, then click the arc's end",
  startDirEnd: "Click the start, then a point in the arc's starting direction, then the end",
};
