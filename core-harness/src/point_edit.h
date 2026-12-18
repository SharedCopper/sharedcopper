/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper point editing: pcbnew's PCB_POINT_EDITOR on the selected graphic shape or zone, driven one UI
 * event per call (KiCad patch 0096 splits OnSelectionChange()'s loop into a set-up, a step per
 * event and an end). Which handles a shape has, which one is under the pointer, how a dragged
 * handle moves (grid, snapping, the 45° constraint and Ctrl's override, the arc edit mode), what
 * the geometric constraints drag along, and the commit when the button goes up are pcbnew's.
 *
 * Points are world coordinates in nm; modifier bits (aMods): 1 Shift (no snapping to items),
 * 2 Ctrl (off the grid, no angle constraint), 4 Alt.
 *
 * Every call returns {"ok", "active" (handles are shown), "hovered" (the handle under the
 * pointer: a drag moves it), "dragging", "points": [[x, y], ...] (the handles), "corners" (the corner
 * actions the item's context menu offers here: {"add", "remove", "chamfer": bool}), "outline"? (a zone's,
 * while it is dragged), "ops"? (the drag's
 * or corner action's commit: one op group, as collab.h's), "error"?}.
 */

#ifndef SHAREDCOPPER_POINT_EDIT_H
#define SHAREDCOPPER_POINT_EDIT_H

#include <string>

namespace SHAREDCOPPER
{
/// Show the handles of the selection (the selection tool's, selection.h): graphic shapes, text boxes
/// zones (the outline and its holes) and generators (M11 a5: a tuning pattern's ends, amplitude and spacing, a via stitch area's outline) only.
/// Called after the selection changed; with nothing to edit "active" is false.
std::string PointEditBegin( int aBoard );

/// One event: {"type": "motion"|"down"|"drag"|"up"|"cancel", "x", "y", "mods"}. "down" is the
/// left button going down (on a hovered handle), "drag" the pointer moving with it down, "up" the
/// button coming up (the drag is committed), "cancel" Esc (a drag in progress is undone).
/// {"type": "corner", "action": "add"|"remove"|"chamfer", "x", "y", "mods"}: pcbnew's Create Corner (on the
/// edge nearest the point), Remove Corner (the one there; the last three of a hole take the hole) and
/// Chamfer Corner; not "ok" where the context menu would not offer it.
std::string PointEditEvent( int aBoard, const std::string& aJson );

/// Hide the handles (the selection changed, or another tool).
void PointEditEnd( int aBoard );

/// After a commit on the board (anyone's): the handles follow the item, as pcbnew's editor
/// starts again on the item it reselects. Nothing happens during a drag.
void PointEditAfterCommit( int aBoard );

/// The board's view is about to change or go / the board is freed.
void PointEditViewChanged( int aBoard );
void PointEditForget( int aBoard );
} // namespace SHAREDCOPPER

#endif
