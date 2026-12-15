/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper point editing: pcbnew's PCB_POINT_EDITOR on the selected graphic shapes, driven one UI
 * event per call (KiCad patch 0096 splits OnSelectionChange()'s loop into a set-up, a step per
 * event and an end). Which handles a shape has, which one is under the pointer, how a dragged
 * handle moves (grid, snapping, the 45° constraint and Ctrl's override, the arc edit mode), what
 * the geometric constraints drag along, and the commit when the button goes up are pcbnew's.
 *
 * Points are world coordinates in nm; modifier bits (aMods): 1 Shift (no snapping to items),
 * 2 Ctrl (off the grid, no angle constraint), 4 Alt.
 *
 * Every call returns {"ok", "active" (handles are shown), "hovered" (the handle under the
 * pointer: a drag moves it), "dragging", "points": [[x, y], ...] (the handles), "ops"? (the
 * drag's commit: one op group, as collab.h's), "error"?}.
 */

#ifndef SHAREDCOPPER_POINT_EDIT_H
#define SHAREDCOPPER_POINT_EDIT_H

#include <string>

namespace SHAREDCOPPER
{
/// Show the handles of the selection (the selection tool's, selection.h): graphic shapes, text boxes
/// and generators (M11 a5: a tuning pattern's ends, amplitude and spacing, a via stitch area's outline) only.
/// Called after the selection changed; with nothing to edit "active" is false.
std::string PointEditBegin( int aBoard );

/// One event: {"type": "motion"|"down"|"drag"|"up"|"cancel", "x", "y", "mods"}. "down" is the
/// left button going down (on a hovered handle), "drag" the pointer moving with it down, "up" the
/// button coming up (the drag is committed), "cancel" Esc (a drag in progress is undone).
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
