/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's geometric constraint tool (CONSTRAINT_EDIT_TOOL, M11 h2) one call at a time: the 18
 * constraint types, their values, the Constraints panel's rows, and the badges on the canvas (KiCad patches
 * 0139, 0140). What the solver does on other edits is in constraint_solve.h.
 */

#ifndef SHAREDCOPPER_PCB_CONSTRAINTS_H
#define SHAREDCOPPER_PCB_CONSTRAINTS_H

#include <string>

#include <math/vector2d.h>
#include <nlohmann/json.hpp>

namespace SHAREDCOPPER
{
/**
 * One call of the tool; needs the board's viewer. @a aJson is {"do": ...} with:
 *
 *   "state"                          the reply, with "fits": the types the selection can make (the Constraints menu's
 *                                    entries), and "constrained": whether a selected item has a constraint
 *   "start", "type"                  an add action (KiCad's file tokens: "parallel", "fixed_length", …): made from
 *                                    the selection when it fits, else the items are picked on the canvas
 *   "event", "type", "x", "y", "mods"   while picking: "motion", "click" or "cancel" (mods: 1 Shift, 2 Ctrl, 4 Alt)
 *   "stop"                           ends picking and drops a constraint waiting for its value
 *   "answer", "value", "driving"     the value dialog's OK (nm or degrees); without a value, its Cancel
 *   "setValue", "id", "value", "driving"   the value dialog's OK on a constraint of the board
 *   "remove", "id"                   the panel's Delete: one constraint
 *   "removeSelected"                 the badge-selected constraint
 *   "removeFromSelection"            every constraint of the selected items (Remove Geometric Constraints)
 *   "highlight", "id", "member"      the panel's click: selects a member (by index), or all of them (-1), and
 *                                    shows only this constraint's badge
 *   "hover", "x", "y"                the pointer: the badges of the item under it
 *   "show", "always"                 Always Show Geometric Constraints / on Hover Only
 *   "auto", "on"                     Automatic Constraints (while drawing)
 *   "list"                           the panel's rows
 *
 * Reply: {"ok", "error", "picking": null | {"type", "picked", "point"}, "pending": null | {"type", "label",
 * "value", "driving", "length"}, "selected": null | ROW, "notice", "ops", "always", "auto", "any" (the board has
 * constraints), "rows": [ROW] ("list"), "selection" (selection.h's reply, when it changed), "box" ("highlight":
 * [x, y, w, h] of what it selected)}. A ROW is {"id", "type", "label", "items": [text], "members": [kiid],
 * "state": "ok" | "redundant" | "over" | "missing", "value", "driving", "length"}.
 */
std::string PcbConstraints( int aBoard, const std::string& aJson );

/// The selection tool's click: a badge at @a aPos is selected instead of a board item (true); a click that
/// misses every badge clears the badge selection.
bool ConstraintBadgeClick( int aBoard, const VECTOR2I& aPos );

/// The selection tool's Escape: true when a badge was selected, and no longer is.
bool ConstraintBadgeClear( int aBoard );

/// After the selection changed: a board selection supersedes a badge's. The badge-selected constraint (a ROW),
/// or null.
nlohmann::json ConstraintSelected( int aBoard, bool aItemsSelected );

/// The board changed (a local commit or ops): the diagnosis is stale and the badges are drawn again.
void ConstraintsAfterCommit( int aBoard );

/// The board's view goes away (before it does).
void ConstraintsViewChanged( int aBoard );

void ConstraintsForget( int aBoard );
} // namespace SHAREDCOPPER

#endif
