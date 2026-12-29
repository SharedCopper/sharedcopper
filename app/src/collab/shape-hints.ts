// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a click does with KiCad's shape tools, on a sheet and in a symbol. (An arc's clicks: arc-modes.ts.)

/** Before anything is drawn, and once something is. */
export type Hints = [idle: string, busy: string];

export const SHAPE_HINTS = {
  textBox: ["Click a corner", "Click the opposite corner, then enter the text"],
  rectangle: ["Click a corner", "Click the opposite corner"],
  circle: ["Click the center", "Click a point on the circle"],
  ellipse: ["Click a corner of the bounding box", "Click the opposite corner"],
  ellipseArc: ["Click a corner of the bounding box", "Click the opposite corner, then set the start and end angles"],
  bezier: ["Click the start", "Click the first control point, the end, and then the second control point"],
  polygon: ["Click the first corner", "Click the next corner; double-click or press End to close the outline"],
} satisfies Record<string, Hints>;
