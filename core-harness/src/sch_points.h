/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the edit points of what is selected on a schematic sheet (a shape's corners, a sheet's, a text box's, an
 * image's, or a table's edges): eeschema's SCH_POINT_EDITOR, registered with the selection tools (sch_selection.h) and
 * driven one UI event per call (KiCad patch 0149). They are there while one item with points is selected and nothing else
 * is under way, once SchSelectionConfigure() has {"editPoints": true} (an editor, not a viewer): each selection reply then
 * has "points" (sch_shape_events.h's pointsJson()).
 */

#ifndef SHAREDCOPPER_SCH_POINTS_H
#define SHAREDCOPPER_SCH_POINTS_H

#include <nlohmann/json_fwd.hpp>

#include <string>

namespace SHAREDCOPPER
{
/// {"event", "x", "y" (nm), "mods"}: "motion" (which point is under the pointer), "down", "drag", "up" (the drag is one
/// commit: its "ops"), "cancel" (the drag is undone), "add" and "remove" (a corner at the pointer: "ops"), or "arcEdit"
/// with "mode" (sch_shape_events.h). Answers the selection reply.
std::string SchPointEvent( int aSch, const std::string& aJson );

/// The tools have a view (sch_selection.cpp).
void SchPointsAttach( int aSch );

/// Show the selection's points, or none unless @a aWanted.
void SchPointsSync( int aSch, bool aWanted );

/// The items are about to change under the points: none until the next SchPointsSync(). Not while the change is the
/// points' own.
void SchPointsSuspend( int aSch );

/// The points shown, or null.
nlohmann::json SchPointsJson( int aSch );
} // namespace SHAREDCOPPER

#endif
