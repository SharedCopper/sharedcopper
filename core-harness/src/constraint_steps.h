/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: scripted edits of constrained items for the project-sync smoke (project_sync_script.cpp,
 * scripts/constraints/steps.json).
 */

#ifndef SHAREDCOPPER_CONSTRAINT_STEPS_H
#define SHAREDCOPPER_CONSTRAINT_STEPS_H

#include <nlohmann/json.hpp>

namespace SHAREDCOPPER
{
/// One edit on a board, as the page makes it. Points are in mm from the board outline's top left corner.
/// "items": what it edits: [x, y] (the smallest drawing there), {"group": [x, y]} (that drawing's group) or
/// {"footprint": n} (the n-th by reference).
/// "edit":
///  - "constrain": "type" (the file's token) on "items", or on "members" ([x, y, "point" | "shape"]: the anchor or
///    the shape nearest there); "value" (mm or degrees). Added, then applied, as pcbnew's constraint tools do.
///  - "move": a drag; "events": ["to", dx, dy] (mm from where it began), ["rotate", degrees], ["flip"], ["cancel"]
///  - "rotate" ("degrees"), "flip", "moveExact" ("dx", "dy", "rotation"), "lock" ("mode"), "delete"
///  - "set": "values" by KiCad's property names on the Properties panel's path; "setProps": the same on the
///    older one-item path
///  - "paste": a copy of the items, at "at"
/// "expect": {"points": drawings' anchors that must be there, "absent": anchors that must not, "ops": how many,
/// "types": {type: count} of the ops, "notice": bool, "locked": what EditLock says, "constraints": on the board}.
/// {"ok", "error"?, "result" (the answer less its ops), "constraints", "groups": [ops]}
nlohmann::json ConstraintStep( int aBoard, const nlohmann::json& aStep );

/**
 * The constraint tool (pcb_constraints.h) with the board's viewer, for a step {"calls": [[name, ...], ...]}:
 *
 *   ["select", [items]]                  the board selection (items as ConstraintStep()'s)
 *   ["start", type]  ["motion", x, y]  ["click", x, y]  ["cancel"]  ["stop"]
 *   ["answer", value, driving]  ["answer"]   the value entry's OK (mm or degrees) and Cancel
 *   ["setValue", type, value, driving]  ["remove", type]  ["highlight", type, member]   on the board's
 *                                        constraint of that type (the first by id)
 *   ["pick", x, y]  ["escape"]           the selection tool's click and Escape
 *   ["removeSelected"]  ["removeFromSelection"]  ["show", always]  ["auto", on]  ["hover", x, y]
 *   ["expect", {...}]                    of the last reply: "ok", "picking" (type or null), "picked", "point",
 *                                        "pending" (value in mm or degrees, or null), "notice" (a part of it, or
 *                                        null), "selected" (type or null), "selection" (how many), "any", "auto",
 *                                        "always"; "rows" {type: state}; "changed": the view drew something else
 *                                        since the last "changed"; and ConstraintStep()'s points and counts
 *
 * Returns {"ok", "error", "groups", "constraints", "result"}.
 */
nlohmann::json ConstraintToolStep( int aBoard, const nlohmann::json& aStep );
} // namespace SHAREDCOPPER

#endif
