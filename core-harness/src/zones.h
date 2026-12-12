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
 *    "fillMode": "solid|hatch", "islandRemoval": "always|never|area", "minIslandArea",
 *    "ruleArea": bool, "keepout": {"tracks", "vias", "pads", "zoneFills", "footprints": bool}}  (nm, nm²)
 * A rule area (pcbnew's Draw Rule Area) has no net and isn't filled; what it keeps out is DRC's.
 * Outline JSON: {"outline": [[x, y], ...], "holes": [[[x, y], ...], ...]} (the first outline only).
 */

#ifndef SHAREDCOPPER_ZONES_H
#define SHAREDCOPPER_ZONES_H

#include <string>

namespace SHAREDCOPPER
{
/// The board's nets: [{"code", "name", "netclass"}] (code 0, the unconnected net, first).
std::string ListNets( int aBoard );

/// Settings a new zone starts with (the board's defaults), on @a aLayer.
std::string ZoneDefaults( int aBoard, int aLayer );

/// A zone's settings, its outline and whether it is filled: {"kiid", "settings", "outline", "filled"}.
std::string ZoneInfo( int aBoard, const std::string& aKiid );

/// Draw a new zone: begin at a point with its settings (+ "mode": "45" | "free"), add corners with
/// clicks, see the leader follow the pointer; a click on the first corner, or finish, closes it and
/// creates the zone (filled, as pcbnew's automatic refill does). Points snap to the view's grid.
/// Each returns {"ok", "error"?, "drawing", "points", "leader", "loop", "ops"? (when created)}.
/// With "cutout": a zone's KIID in the settings, the outline is pcbnew's Add Zone Cutout: it is taken
/// out of that zone (each piece left a zone of its own, refilled; "kiid" the first, "filled" all).
std::string ZoneDrawBegin( int aBoard, double aX, double aY, const std::string& aSettingsJson );
std::string ZoneDrawMove( int aBoard, double aX, double aY, int aMods );
std::string ZoneDrawClick( int aBoard, double aX, double aY, int aMods );
std::string ZoneDrawUndo( int aBoard );
std::string ZoneDrawFinish( int aBoard );
std::string ZoneDrawCancel( int aBoard );
/// Leader mode while drawing: "45" or "free".
std::string ZoneDrawMode( int aBoard, const std::string& aMode );

/// Change a zone's settings; @a aRefill refills it in the same commit. Returns the ops.
std::string ZoneSetSettings( int aBoard, const std::string& aKiid, const std::string& aSettingsJson, bool aRefill );

/// Replace a zone's outline (corner edits); @a aRefill refills it in the same commit. Returns the ops.
std::string ZoneSetOutline( int aBoard, const std::string& aKiid, const std::string& aOutlineJson, bool aRefill );

/// Fill (or, @a aUnfill, unfill) zones (JSON array of KIIDs; empty: all), as pcbnew's Fill All Zones.
/// Returns the ops (the zones' new states) and "ms".
std::string ZoneFill( int aBoard, const std::string& aKiidsJson, bool aUnfill );

/// pcbnew's "Automatically refill zones" for an edit this copy just made: fill the zones its ops
/// (JSON array, already applied) left stale, except those in @a aExceptJson (KIIDs the edit filled
/// itself), and return {"ok", "ops": the edit's ops and the fills merged into one group, "refilled"}.
std::string ZoneRefillStale( int aBoard, const std::string& aOpsJson, const std::string& aExceptJson );
} // namespace SHAREDCOPPER

#endif
