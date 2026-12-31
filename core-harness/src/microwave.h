/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's microwave shapes (Draw Microwave Gaps, Stubs, Arc Stubs, Polygonal Shapes, and Lines), the
 * footprints MICROWAVE_TOOL makes from their sizes, on KiCad's code (microwave/microwave_shapes.h, KiCad patch 0206).
 *
 * A shape as JSON (lengths in nm): {"shape": "gap"|"stub"|"arcStub"|"polygon"|"inductor", "width" (the track's; without
 * it, the board's current track width), and
 *   gap, stub: "size";
 *   arcStub:   "size" (the radius), "angle" (degrees, up to 180);
 *   polygon:   "file" (a shape description file's text), "scale"?: [x, y] (in place of the file's own size),
 *              "type"?: "normal"|"symmetrical"|"mirrored";
 *   inductor:  "start": [x, y], "end": [x, y], "length" (of the track), "value"?}.
 */

#ifndef SHAREDCOPPER_MICROWAVE_H
#define SHAREDCOPPER_MICROWAVE_H

#include <string>

namespace SHAREDCOPPER
{
/// What the shape looks like: {"ok", "width", "scale"? (a polygon's: the file's own without one), "preview": as
/// FootprintPreview() has a library's}, or {"ok": false, "error"} with "width" and "scale" still there if known.
std::string BoardMicrowaveShape( int aBoard, const std::string& aJson );

/// Place it: the shape, with "x", "y", "rotation"?, "side"? as EditAddFootprint() has them (an inductor is where its ends
/// are). Returns {"ok", "ops", "kiid"} or {"ok": false, "error"}.
std::string BoardAddMicrowaveShape( int aBoard, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
