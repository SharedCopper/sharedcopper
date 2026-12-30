/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper zone tools (plans/prototype.md, M4 increment 2): draw a zone outline with KiCad's polygon
 * geometry manager (45° or free leader, as pcbnew's zone tool), zone settings (KiCad's ZONE_SETTINGS),
 * outline edits, and fills with KiCad's ZONE_FILLER. Every edit is a capturing commit, so it comes
 * back as collaboration ops; a fill is an edit of the zones' states (their filled polygons travel in
 * the protobuf state), so every copy of the board ends up with the same fill.
 *
 * Zone settings JSON (in and out; every key optional on input):
 *   {"net": "GND", "layers": [ids], "name", "priority", "clearance", "minWidth",
 *    "padConnection": "thermal|solid|none|pth", "thermalGap", "thermalSpokeWidth",
 *    "fillMode": "solid|hatch|thieving", "islandRemoval": "always|never|area", "minIslandArea",
 *    "cornerSmoothing": "none|chamfer|fillet", "cornerRadius", "locked",
 *    "borderStyle": "none|edge|full", "borderPitch" (how the outline is drawn),
 *    "hatchThickness", "hatchGap", "hatchOrientation", "hatchSmoothingLevel": 0..3,
 *    "hatchSmoothingValue": 0..1, "hatchOffsets": [{"layer", "x", "y"}] (the layers with their own),
 *    "thieving": {"pattern": "dots|squares|hatch", "elementSize", "gap", "lineWidth", "stagger": bool,
 *                 "orientation"},
 *    "ruleArea": bool, "keepout": {"tracks", "vias", "pads", "zoneFills", "footprints": bool},
 *    "placement": {"enabled": bool, "sourceType": "sheet|class|group", "source"}}  (nm, nm², degrees)
 * A rule area (pcbnew's Draw Rule Area) has no net and isn't filled; what it keeps out is DRC's, and
 * with "placement" it holds the footprints of a sheet, a component class or a group. A thieving zone
 * (copper stamps for even plating) has no net and one layer. A name is made unique on the board, as
 * pcbnew does. The limits are pcbnew's zone dialogs'.
 * Outline JSON: {"outline": [[x, y], ...], "holes": [[[x, y], ...], ...]} (the first outline only).
 */

#ifndef SHAREDCOPPER_ZONES_H
#define SHAREDCOPPER_ZONES_H

#include <geometry/geometry_utils.h>

#include <string>

namespace SHAREDCOPPER
{
/// The board's nets: [{"code", "name", "netclass"}] (code 0, the unconnected net, first).
std::string ListNets( int aBoard );

/// Settings a new zone starts with (the board's defaults), on @a aLayer.
std::string ZoneDefaults( int aBoard, int aLayer );

/// A zone's settings, its outline and whether it is filled: {"kiid", "settings", "outline", "filled"}.
std::string ZoneInfo( int aBoard, const std::string& aKiid );

/// Draw a new zone: begin at a point with its settings (+ "mode": "45" | "90" | "free"), add corners with
/// clicks, see the leader follow the pointer; a click on the first corner, or finish, closes it and
/// creates the zone (filled, as pcbnew's automatic refill does). Points snap to the view's grid.
/// Each returns {"ok", "error"?, "drawing", "points", "leader", "loop", "ops"? (when created)}.
/// With "cutout": a zone's KIID in the settings, the outline is pcbnew's Add Zone Cutout: it is taken
/// out of that zone (each piece left a zone of its own, refilled; "kiid" the first, "filled" all).
/// With "similar": a zone's KIID, pcbnew's Add a Similar Zone: the new zone has that one's settings.
/// Without a "priority" the zone gets the lowest one no other zone has, as pcbnew's.
std::string ZoneDrawBegin( int aBoard, double aX, double aY, const std::string& aSettingsJson );
std::string ZoneDrawMove( int aBoard, double aX, double aY, int aMods );
std::string ZoneDrawClick( int aBoard, double aX, double aY, int aMods );
std::string ZoneDrawUndo( int aBoard );
std::string ZoneDrawFinish( int aBoard );
std::string ZoneDrawCancel( int aBoard );
/// KiCad's angle snap mode by its name: "45", "90", or "free".
LEADER_MODE LeaderMode( const std::string& aName );
const char* LeaderModeName( LEADER_MODE aMode );

/// The same while drawing.
std::string ZoneDrawMode( int aBoard, const std::string& aMode );

/// Change a zone's settings; @a aRefill refills it in the same commit. Returns the ops.
std::string ZoneSetSettings( int aBoard, const std::string& aKiid, const std::string& aSettingsJson, bool aRefill );

/// Replace a zone's outline (corner edits); @a aRefill refills it in the same commit. Returns the ops.
std::string ZoneSetOutline( int aBoard, const std::string& aKiid, const std::string& aOutlineJson, bool aRefill );

/// The board's zones, for pcbnew's Zone Manager: {"ok", "zones": [{"kiid", "kind": "copper|rule|thieving|
/// teardrop|graphic", "name", "net", "layers", "priority", "filled", "locked", "placement"?}]}. The copper
/// zones come first, highest priority first (the manager's order); the others have no place in it.
std::string ZoneList( int aBoard );

/// pcbnew's Zone Priority menu: move a zone to "top", "raise", "lower" or to "bottom" among the zones it
/// overlaps. Returns the ops (none when it is already there).
std::string ZonePriority( int aBoard, const std::string& aKiid, const std::string& aMove );

/// The Zone Manager's Move Up, Move Down, Move to Top and Move to Bottom ("up", "down", "top", "bottom")
/// among the rows its filters show (@a aAmongJson, KIIDs; empty: all). The zones are numbered afresh,
/// the last 0, as the manager does. Returns the ops.
std::string ZoneReorder( int aBoard, const std::string& aKiid, const std::string& aMove, const std::string& aAmongJson );

/// The Zone Manager's Auto-Assign: priorities from what the overlaps connect. Returns the ops.
std::string ZoneAutoPriorities( int aBoard );

/// pcbnew's Merge Zones: the zones (JSON array of KIIDs) that overlap the first, with its net, layers and
/// kind, become one. Returns the ops, "kiid" (the zone left) and "skipped" (why others weren't merged).
std::string ZoneMerge( int aBoard, const std::string& aKiidsJson );

/// pcbnew's Duplicate Zone onto Layer: an unfilled copy with these settings, moved by 1 mm if it is on
/// the same layers. Returns the ops and "kiid".
std::string ZoneDuplicate( int aBoard, const std::string& aKiid, const std::string& aSettingsJson );

/// What a placement rule area can hold the footprints of: {"ok", "sheets", "classes", "groups"} (names).
std::string ZonePlacementSources( int aBoard );

/// pcbnew's Create Zone from Selection and Create Rule Area from Selection (KiCad patch 0178): {"items", "strategy",
/// "gap", "width", "deleteOriginals": as BoardCommand()'s convertToPoly, "settings": as ZoneSetSettings()}. The new
/// zones are filled: {"ok", "ops", "select": [KIIDs], "filled": [KIIDs], "message"?}.
std::string ZonesFromItems( int aBoard, const std::string& aJson );

/// pcbnew's Generate Placement Rule Areas: the areas that could be made, {"ok", "areas": [{"sourceType",
/// "source", "sheetFile", "footprints", "exists"}]}, and making some: {"areas": [{"sourceType", "source"}],
/// "replaceExisting", "groupItems"}, which returns the ops and "kiids" (the new areas).
std::string ZonePotentialAreas( int aBoard );
std::string ZoneGenerateAreas( int aBoard, const std::string& aJson );

/// Fill (or, @a aUnfill, unfill) zones (JSON array of KIIDs; empty: all), as pcbnew's Fill All Zones.
/// Returns the ops (the zones' new states) and "ms".
std::string ZoneFill( int aBoard, const std::string& aKiidsJson, bool aUnfill );
/// About how long that fill takes here: {"ok", "ms"}. @a aCostsJson: {KIID: ms}, what zones took the last time; the
/// others' is a guess from the size of the fills they have.
std::string ZoneFillCost( int aBoard, const std::string& aKiidsJson, const std::string& aCostsJson );

/// pcbnew's "Automatically refill zones" for an edit this copy just made: fill the zones its ops
/// (JSON array, already applied) left stale, and return {"ok", "ops": the edit's ops and the fills merged
/// into one group, "refilled", "zones": [KIIDs]}. @a aOptionsJson: {"except"?: [KIIDs the edit filled itself],
/// "limit"?: ms, "costs"?: {KIID: ms}}. A fill that would take longer than the limit isn't done: "later" has
/// its zones instead (as ZoneFillCost has it).
std::string ZoneRefillStale( int aBoard, const std::string& aOpsJson, const std::string& aOptionsJson );
} // namespace SHAREDCOPPER

#endif
