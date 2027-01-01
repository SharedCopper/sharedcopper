/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper autorouting: what KiCad's Specctra export leaves out of a design and a router can use
 * (plans/autoroute.md, "Board rules"). As KiCad's DRC engine and zone filler see the board: net classes, Board
 * Setup, and custom rules.
 */

#ifndef SHAREDCOPPER_AUTOROUTE_RULES_H
#define SHAREDCOPPER_AUTOROUTE_RULES_H

#include <nlohmann/json.hpp>

#include <set>
#include <string>

class BOARD;

namespace SHAREDCOPPER
{
/**
 * The board's rules for a router. Lengths are mm, points are the board's (y down), names are the design's.
 * Only nets, copper layers, and zones that are in the design @a aDsn; pairs and lengths only of nets that are to
 * be routed (not in @a aLeftOut, net codes).
 *
 * {"minViaDiameter": mm                 the smallest via every routed net may have (0: no minimum),
 *  "diffPairs": [{"positive", "negative", "width"?, "gap"?, "on"?: [{"layers", "width"?, "gap"?}]}]   the gap is for
 *                                       all copper of the two; "on": layers with other sizes,
 *  "lengths": [{"net", "min"?, "max"?}]  of the net's tracks: pad-to-die lengths are taken off; vias are not
 *                                       (KiCad's DRC counts both),
 *  "skewGroups": [{"name", "nets", "maxSkew"}],
 *  "zones": [{"net", "layers", "clearance", "minWidth", "priority", "pads"?, "thermalGap", "thermalWidth",
 *             "bounds": [x0, y0, x1, y1]}]   the zones' own settings; "pads": none, thermal, thermal_holes, or solid,
 *  "noPour": [{"layers", "outline": [[x, y], ...], "holes": [[[x, y], ...], ...]}]   rule areas without fills,
 *  "leastClearance"                     which no net class goes below,
 *  "edges": [{"nets", "clearance", "vias"?}]   nets with another distance from the board's edge than "edgeClearance",
 *                                       and their vias, if not the same,
 *  "edgeClearance", "holeClearance", "holeToHole", "leastSpokes"?, "leastVia": {"diameter", "drill", "ring"},
 *  "gaps": [{"nets"?, "from"?, "clearance", "layers"?, "area"?, "both"?, "tracksOnly"?, "trackToVia"?}]
 *                                       custom rules' clearances, where they are not the classes': of those that
 *                                       hold, the last counts,
 *  "widths": [{"nets", "layers", "width", "least"?}], "noTracks": [{"nets", "layers"}], "noVias": [net],
 *  "ruleAreas": [{"layers", "outline", "tracks", "vias"}]   whether tracks and vias may be there; around barcodes too,
 *  "keepouts": [{"layers", "points", "width"?, "net"?, "clearance"?, "ownHoles"?, "edge"?}]   only for the net, if any:
 *                                       holes, cutouts, openings in the solder mask, copper over pads; "edge": how far at
 *                                       most the nets of "edges" stay from this piece of the board's edge,
 *  "copper": [{"layers", "points", "width"?, "net"?}]   what is drawn in copper,
 *  "pads": [{"part", "pin", "clearance"?, "trackClearance"?, "holeClearance"?, "zones"?, "spokes"?: {"angle"?, "gap"?,
 *            "width"?, "widest"?, "hole"?}}]     where they differ from their nets, zones, and shapes; angles in degrees,
 *                                       "pin" is the design's ("1@1" for a second "1"); "1" is also for all of that
 *                                       name, for what no entry before it says,
 *  "padShapes": [{"part", "at", "middle", "pieces": [{"points", "width"?}]}]   pads with shapes of their own,
 *  "layerDepths": [mm]                  of each copper layer, front to back; none if vias add no length,
 *  "customRules": n                     how many custom rules the board has that are checked,
 *  "notSent": [text]                    length and skew rules that have no form here, and why,
 *  "notKept": [text]                    custom rules that no router here keeps to, or not everywhere,
 *  "brokenRules"?: text}                why the custom rules were left out (@a aSkipBroken)
 * or {"error": text}: the custom rules do not parse; which rule, and why.
 */
nlohmann::json AutorouteRules( BOARD* aBoard, const std::string& aDsn, const std::set<int>& aLeftOut,
                               bool aSkipBroken );
} // namespace SHAREDCOPPER

#endif
