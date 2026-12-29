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
