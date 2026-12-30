/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper autorouting, the board side (plans/autoroute.md): KiCad's own Specctra conversion
 * (pcbnew/specctra_import_export, KiCad patches 0073-0075). A board goes out as a DSN design for an
 * external router (KiCad's Export Specctra DSN, = `kicad-cli pcb export specctra`) and the router's
 * session comes back in as one capturing commit: one op group, one undo step. The router itself runs
 * outside the core (server/src/router/), so any router that speaks Specctra plugs in.
 *
 * Export options JSON (every key optional):
 *   {"name": "<the design's name in the DSN>" (default: "<board stem>.dsn"),
 *    "keepExisting": true   existing tracks and vias go out fixed: the router keeps them and routes
 *                           only what is left,
 *    "nets": ["GND", ...]   route only these nets: the others go out in net classes the router is
 *                           told to ignore ("ignoreClasses"), their tracks fixed,
 *    "boardMinimums": true  the board's minimum clearance and track width (Board Setup >
 *                           Constraints) as floors of every net class in the design. KiCad's DRC
 *                           holds tracks to them; its DSN export writes only the classes' values,
 *                           so a router given a class clearance below the board's routes too close,
 *    "rules": true          also the rules a DSN has no words for ("rules": autoroute_rules.h),
 *    "swaps": [...]         pins whose nets the router may trade (autoroute_swap.h)}
 * With no options the DSN is what kicad-cli pcb export specctra writes.
 * The board is as it was after the export (locks and net classes are changed for the export only).
 *
 * Import options JSON:
 *   {"routable": ["<kiid>", ...],   the tracks and vias the router was free to replace (the export's
 *                                   "routable"); missing: every unlocked track and via,
 *    "swaps": [...]}                 the export's "swaps": what the session may move between pads.
 */

#ifndef SHAREDCOPPER_AUTOROUTE_H
#define SHAREDCOPPER_AUTOROUTE_H

#include <string>

namespace SHAREDCOPPER
{
/// The board as a Specctra DSN design. {"ok", "dsn", "ignoreClasses": [names], "routable": [kiids],
/// "nets": n (nets to route), "minTrackWidth": mm (the board's: Board Setup > Constraints), "report": [{"severity", "text"}], "ms",
/// "rules" (if asked for: autoroute_rules.h), "swaps" (if given: what is left of them, autoroute_swap.h)}, or {"ok": false, "error"}.
std::string AutorouteExportDsn( int aBoard, const std::string& aOptionsJson );

/// Apply a router's session (@a aSes, the .ses text) to the board as one commit. Routes only: the
/// footprints stay where they are (the session's placement comes back rounded to its resolution), unless
/// "placement" is true, as in KiCad's own import: then those it moved by more than that go there.
/// A track or via that the router returned unchanged (same kind, net, layers and size, ends within
/// 1 um) keeps the existing item, so an untouched route is not deleted and re-added. Only tracks and
/// vias in "routable" are removed; one made after the export stays. Nets the session moved between pads
/// (autoroute_swap.h) move in the same commit.
/// {"ok", "ops", "added", "removed", "kept", "moved" (footprints), "skipped" (session items KiCad could not resolve),
///  "unconnected" (after), "swapped" (autoroute_swap.h AutorouteSwapped()), "report", "ms"}, or {"ok": false, "error"} (nothing changed).
std::string AutorouteImportSes( int aBoard, const std::string& aSes, const std::string& aOptionsJson );
} // namespace SHAREDCOPPER

#endif
