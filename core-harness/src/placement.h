/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb placement tools (plans/prototype.md, M6): pcbnew's Align/Distribute on KiCad's own code
 * (ALIGN_DISTRIBUTE_TOOL's rules, split out of the tool by KiCad patch 0034). The items come from
 * SelectionForAction() with the action's own client filter ("align", "distribute"), so they are the
 * ones pcbnew's RequestSelection() would hand the tool. Each action is one capturing commit: one
 * collaboration op group, one undo step. Edits return {"ok", "error"?, "ops"} like the rest of the
 * edit API. Coordinates are board nm.
 */

#ifndef KICADWEB_PLACEMENT_H
#define KICADWEB_PLACEMENT_H

#include <string>

namespace KICADWEB
{
/// Align the items (JSON array of KIIDs) as pcbnew's Align actions: @a aMode "left", "centerX",
/// "right", "top", "centerY" or "bottom". The target edge is a locked item's (the one under the
/// cursor if several are locked), else the item's under the cursor (@a aX, @a aY), else the
/// outermost one's. {"ok", "ops", "moved": items that could move}.
std::string EditAlign( int aBoard, const std::string& aKiidsJson, const std::string& aMode, double aX, double aY );

/// Distribute the items (at least three) between the outer two as pcbnew's Distribute actions:
/// @a aMode "horizontalCenters", "horizontalGaps", "verticalCenters" or "verticalGaps".
std::string EditDistribute( int aBoard, const std::string& aKiidsJson, const std::string& aMode );

/// The boxes the placement tools work with, for tests: [{"kiid", "top" (the footprint of a pad or
/// field, else the item), "box": [left, top, right, bottom] (a footprint's without its texts, as
/// ALIGN_DISTRIBUTE_TOOL measures it), "pos": [x, y], "angle" (degrees), "locked"}].
std::string PlacementBoxes( int aBoard, const std::string& aKiidsJson );
} // namespace KICADWEB

#endif
