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
 *  "diffPairs": [{"positive", "negative", "width"?, "gap"?}],
 *  "lengths": [{"net", "min"?, "max"?}]  of the net's tracks: pad-to-die lengths are taken off; vias are not
 *                                       (KiCad's DRC counts both),
 *  "skewGroups": [{"name", "nets", "maxSkew"}],
 *  "zones": [{"net", "layers", "clearance", "minWidth"}]   the zones' own settings,
 *  "noPour": [{"layers", "outline": [[x, y], ...], "holes": [[[x, y], ...], ...]}]   rule areas without fills,
 *  "notSent": [text]}                   length and skew rules that have no form here, and why
 * or {"error": text}: the custom rules do not parse.
 */
nlohmann::json AutorouteRules( BOARD* aBoard, const std::string& aDsn, const std::set<int>& aLeftOut );
} // namespace SHAREDCOPPER

#endif
