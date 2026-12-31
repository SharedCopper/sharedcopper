/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper placement tools (plans/prototype.md, M6): pcbnew's Align/Distribute, Move Exactly, Position
 * Relative To and Create Array on KiCad's own code (split out of ALIGN_DISTRIBUTE_TOOL, EDIT_TOOL,
 * POSITION_RELATIVE_TOOL and ARRAY_TOOL and their dialogs by KiCad patches 0034 and 0035). The items
 * come from SelectionForAction() with the action's own client filter ("align", "distribute",
 * "moveExact", "positionRelative", "createArray"), so they are the ones pcbnew's RequestSelection()
 * would hand the tool. Each action is one capturing commit: one
 * collaboration op group, one undo step. Edits return {"ok", "error"?, "ops"} like the rest of the
 * edit API. Coordinates are board nm.
 */

#ifndef SHAREDCOPPER_PLACEMENT_H
#define SHAREDCOPPER_PLACEMENT_H

#include <string>

namespace SHAREDCOPPER
{
/// Align the items (JSON array of KIIDs) as pcbnew's Align actions: @a aMode "left", "centerX",
/// "right", "top", "centerY" or "bottom". The target edge is a locked item's (the one under the
/// cursor if several are locked), else the item's under the cursor (@a aX, @a aY), else the
/// outermost one's. {"ok", "ops", "moved": items that could move}.
std::string EditAlign( int aBoard, const std::string& aKiidsJson, const std::string& aMode, double aX, double aY );

/// Distribute the items (at least three) between the outer two as pcbnew's Distribute actions:
/// @a aMode "horizontalCenters", "horizontalGaps", "verticalCenters" or "verticalGaps".
/// pcbnew's Auto-Place Footprints: the footprints of @a aKiidsJson, or (null) all whose anchor is off the board; locked ones
/// stay. {ok, error?, ops, placed}
std::string EditAutoplace( int aBoard, const std::string& aKiidsJson );

std::string EditDistribute( int aBoard, const std::string& aKiidsJson, const std::string& aMode );

/// pcbnew's Move Exactly (EDIT_TOOL::MoveExact, KiCad patch 0035), on the items ForAction "moveExact"
/// took. @a aOptsJson: the move as {"dx", "dy"} or {"polar": true, "r", "angle"} (nm, degrees: board
/// coordinates, Y down, as the dialog reads them), "rotation" (degrees, counter-clockwise), "anchor":
/// "item" | "selection" | "localOrigin" | "auxOrigin" (default: the dialog's first choice, the item's
/// anchor for one item and the selection's center for several), "localOrigin": [x, y] (the page's).
/// Refuses a move that would put the selection outside KiCad's coordinate range.
std::string EditMoveExact( int aBoard, const std::string& aKiidsJson, const std::string& aOptsJson );

/// pcbnew's Position Relative To (POSITION_RELATIVE_TOOL, patch 0035), on the items ForAction
/// "positionRelative" took: their anchor (the top-left footprint's position, else a pad's, else an
/// item's) goes to the reference plus the offset. @a aOptsJson: "reference": {"kind": "item", "kiid"}
/// | {"kind": "point", "x", "y"} | {"kind": "localOrigin", "x", "y"} | {"kind": "gridOrigin"}, and the
/// offset as {"dx", "dy"} or {"polar": true, "r", "angle"}.
std::string EditPositionRelative( int aBoard, const std::string& aKiidsJson, const std::string& aOptsJson );

/// What the Position Relative To dialog shows for a reference (as EditPositionRelative's): {"ok",
/// "anchor": [x, y] (the selection's), "reference": [x, y], "referenceText" (KiCad's description of a
/// reference item), "offset": [dx, dy] and "polar": {"r", "angle"} (the selection's anchor now, from
/// the reference: what the dialog's reset buttons fill in)}.
std::string PositionRelativeInfo( int aBoard, const std::string& aKiidsJson, const std::string& aRefJson );

/// pcbnew's Create Array (ARRAY_TOOL, patch 0035) in the board editor, on the items ForAction
/// "createArray" took. @a aOptsJson: "type": "grid" | "circular"; "grid": {"nx", "ny", "dx", "dy",
/// "offsetX", "offsetY", "stagger", "staggerRows", "centred"}; "circular": {"centerX", "centerY",
/// "angle", "fullCircle", "offsetAngle", "clockwise", "count", "rotateItems"} (nm, degrees); "arrange"
/// (move the selected items onto the array instead of copying them), "reannotate" (copies of
/// footprints get unique references), "confirmStacked" (create it although copies would stack). An
/// array that would stack copies answers {"ok": false, "stacked": n} unless confirmed (the dialog's
/// question). {"ok", "ops", "select": KIIDs of the new items and the originals}.
std::string EditCreateArray( int aBoard, const std::string& aKiidsJson, const std::string& aOptsJson );

/// KiCad's polar conversions (the Move Exactly and Position Relative To dialogs'):
/// {"toPolar": [x, y]} -> {"r", "angle"}; {"fromPolar": [r, angle]} -> {"x", "y"} (degrees).
std::string PolarConvert( const std::string& aJson );

/// The boxes the placement tools work with, for tests: [{"kiid", "top" (the footprint of a pad or
/// field, else the item), "box": [left, top, right, bottom] (a footprint's without its texts, as
/// ALIGN_DISTRIBUTE_TOOL measures it), "pos": [x, y], "angle" (degrees), "locked", "ref" (a footprint's
/// reference, else null)}].
std::string PlacementBoxes( int aBoard, const std::string& aKiidsJson );
} // namespace SHAREDCOPPER

#endif
