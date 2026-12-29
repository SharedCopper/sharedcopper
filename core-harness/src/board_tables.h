/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the tables KiCad makes of a board (PCB_CONTROL::PlaceCharacteristics(), PlaceStackup(),
 * PlaceDrillChart()), its drill maps (PlaceDrillMap()), and the drill symbols both show (DIALOG_DRILL_GROUPS).
 *
 * A stackup table and a drill chart are derived from the board, so no op carries what they say: each copy of the
 * board brings its own up to date after every edit (BoardTablesAfterEdit()), and gives a new cell an id that comes
 * from its table and place, so that the copies stay the same. The symbols are worked out anew from the holes, unless
 * "freeze_assignments" keeps those in "board-drill-chart" (board_file_setup.h).
 */

#ifndef SHAREDCOPPER_BOARD_TABLES_H
#define SHAREDCOPPER_BOARD_TABLES_H

#include <nlohmann/json.hpp>
#include <string>

class BOARD;

namespace SHAREDCOPPER
{
/// A new table follows the pointer as a paste does (EditPlaceDrag(), collab.h):
/// {"kind": "characteristics"|"stackup"|"drillChart", "layer": the active one, "units": "mm"|"in"|"mils", "x", "y"}.
/// {"ok", "kiids", "layer": the one it is on}: the active one, or else the first of the board's documentation layers.
std::string PlaceBoardTable( int aBoard, const std::string& aJson );

/// A drill map, {"layer": the active one}, marks the holes where they are, on a documentation layer without one yet, as
/// one edit: {"ok", "ops", "kiid", "layer"}.
std::string AddDrillMap( int aBoard, const std::string& aJson );

/// DIALOG_GENERATED_TABLE_PROPERTIES of a stackup table or a drill chart {"kiid"}: {"ok", "type": "stackup"|"drillChart",
/// "layers": [{"id", "name"}], "controls"} with {"layer", "locked", "units", "precision", "columns": [{"id", "label",
/// "heading", "align": "left"|"center"|"right", "width": nm (0: as wide as its text), "shown"}] in their order, "border",
/// "headerBorder", "borderWidth": nm or null, "rowSeparators", "colSeparators", "separatorsWidth"}, and for a drill chart
/// "totals" and "filter": {"plated", "nonPlated", "vias", "slots", "backdrills", "castellated"}.
std::string BoardTableProperties( int aBoard, const std::string& aJson );

/// {"kiid", "controls"}: the dialog's OK, one edit: {"ok", "ops"} or why not.
std::string BoardSetTableProperties( int aBoard, const std::string& aJson );

/// The holes in the groups the drill chart has, and their symbols: {"ok", "frozen", "groups": [{"key", "mark":
/// "shape"|"letter"|"size_text", "shape", "letter", "description", "diameter", "slot"?: [w, h], "plated", "from", "to"
/// (layer names), "backdrill", "operations", "sites", "items": [KIIDs]}], "shapes": [an SVG path each, in a circle of
/// radius 1000 about the origin]}. They are set as "board-drill-chart"'s "assignments".
std::string BoardDrillSymbols( int aBoard );

/// The symbols ("board-drill-chart"'s "assignments") of the holes in a drill chart or map that have none yet, on a board
/// that keeps them; else empty.
nlohmann::json DrillSymbolsToKeep( int aBoard );

/// Bring the derived tables and the marks of drill maps up to date with the board, here and in its viewers.
void BoardTablesAfterEdit( int aBoard );

/// The same, of a board without a handle or viewers, before it is saved.
void RefreshBoardTables( BOARD& aBoard );

void BoardTablesForget( int aBoard );
} // namespace SHAREDCOPPER

#endif
