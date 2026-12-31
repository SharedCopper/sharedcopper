/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: how far one track of a differential pair is ahead of the other along the way (pcbnew's "Show relative
 * skew of diff pair tracks", DIFF_PHASE_SKEW_TOOL), or of two tracks that aren't a pair. The calculation is KiCad's
 * (KiCad patch 0221 lets it run without a frame); the page picks the tracks and draws the result.
 *
 * KiCad needs a pad of the electrical type "source" on each net, to know which end the signal starts at. Here that is
 * one way to say it: without one, the signal starts at the end whose part comes first by its reference designator, and
 * the request can turn it around.
 */

#ifndef SHAREDCOPPER_PCB_SKEW_H
#define SHAREDCOPPER_PCB_SKEW_H

#include <string>

namespace SHAREDCOPPER
{
/// The track under a point: {"x", "y" (nm), "reach" (nm), "layer" (the active one, which comes first), "after"?: a
/// net's name} -> {"ok", "hit": null | {"net", "nets": [codes to highlight], "pair"?: [positive, negative]}}. With
/// "after" (a first track that is in no pair) only another net's track that isn't in one either.
std::string PcbSkewAt( int aBoard, const std::string& aJson );

/// The skew along two tracks: {"a": {"net", "x", "y"}, "b"?: the second track (none: the first one's pair), "turned"?:
/// the signal starts at the other end} -> {"ok", "delay" (values are KiCad's internal units of time, not nm), "max",
/// "tracks": [{"net", "from", "to": {"ref", "pad", "x", "y"}, "total", "segments": [x0, y0, x1, y1, width, value | null,
/// ...]}, ...]} or {"ok": false, "error"}. A value is how much more way (or time) the signal has behind it there than
/// beside it on the other track; null where that isn't known.
std::string PcbSkew( int aBoard, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
