/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: Board Setup's pages as project-settings pieces of the board document (M11 e). A piece is a
 * pseudo item with its own KIID whose state is base64 of KiCad's JSON for its parameters, as the pieces
 * the schematic shares (project_pieces.h, which these include): read and set through KiCad's own PARAM
 * objects of BOARD_DESIGN_SETTINGS ("board.design_settings" in the project file). Ops carry `props` (the
 * JSON pointers that changed) and `complete`. The board-only pieces:
 *   "board-defaults"    Text & Graphics: Defaults (line widths, text sizes, dimension defaults)
 *   "board-formatting"  Text & Graphics: Formatting (board defaults for added footprints)
 *   "board-constraints" Design Rules: Constraints (the board's minimums and fill and length options)
 *   "board-sizes"       Pre-defined Sizes (track widths, via sizes, differential pairs)
 *   "board-zones"       Zones (the defaults of a new zone)
 *   "board-teardrops"   Teardrops (keyed by target here, so two people changing different shapes both
 *                       keep theirs)
 *   "board-tuning"      Length-tuning Patterns
 *   "board-severities"  Violation Severity
 *   "board-drc-exclusions"  the DRC panel's exclusions (pcb_drc.h; keyed by sort key)
 *   "design-rules"      Custom Rules (the board's .kicad_dru, in the project file: design_rules.h)
 *   "board-via-stacks"  Microvia Stacks
 *   "board-tuning-profiles"    Tuning Profiles (the project file's "tuning_profiles", keyed by name)
 *   "board-component-classes"  Component Classes (the project file's "component_class_settings")
 *   "board-embedded-files"     Embedded Files (the board file's; embedded_piece.h)
 *   "board-layer-pairs"        the layer pair presets (the project file's "board.layer_pairs", PARAM_LAYER_PAIRS;
 *                              pcbnew's Set Layer Pair dialog edits them, Shift+V cycles the enabled ones in order):
 *                              {"pairs": {"<key>": {"top", "bottom" (canonical copper layer names, "In1.Cu"),
 *                              "enabled", "order" (the list's place: ties in key order), "name"? (none: unnamed)}}}.
 *                              <key> is the two names, the upper one in the stack (F.Cu, In1.Cu .. B.Cu) first,
 *                              joined by "," ("F.Cu,B.Cu"), so a pair in either order is one preset and two people
 *                              adding different pairs both keep theirs. An add sets "/pairs/<key>" whole ("order"
 *                              and "enabled" may be left out: after the others, enabled); a pair that is a preset
 *                              already is refused, as one naming a layer that is not one of the board's copper
 *                              layers, or one layer twice. Edits set its fields ("/pairs/<key>/name", null to
 *                              unname; "/pairs/<key>/enabled"); a delete sets "/pairs/<key>" to null.
 *   "board-layer-presets" and "board-viewports": the Appearance panel's (saved_views.h)
 *   "board-bom-presets": the views and formats of the Footprint Fields Table (board_fields_table.h)
 * and the pages kept in the board file (board_file_setup.h): "board-stackup", "board-layers",
 * "board-finish", "board-mask-paste", "board-drill-chart" (and "board-formatting"'s dashed lines and
 * "board-zones"' hatch offsets).
 * The schematic has none of these: a project's download takes the "board" section of the project file
 * from the board's copy (project_file.h ProjectFileWithBoard()); the board file is the board's.
 */

#ifndef SHAREDCOPPER_BOARD_SETUP_H
#define SHAREDCOPPER_BOARD_SETUP_H

#include <functional>
#include <set>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

class BOARD;

namespace SHAREDCOPPER
{
/// Every piece the board has: the board-only ones, then the ones the schematic shares.
const std::vector<std::string>& BoardPieceKiids();

/// Whether @a aKiid is one of them.
bool BoardPieceIs( const std::string& aKiid );

/// The piece's type name ("TRACK_VIA_SIZES", ...).
const char* BoardPieceType( const std::string& aKiid );

/// The piece's state as KiCad stores its parameters.
nlohmann::json BoardPieceJson( BOARD& aBoard, const std::string& aKiid );

/// KiCad's defaults (a new board's, as the dialog's Reset to Defaults; the board-file pages' are the
/// board's layers with KiCad's values).
nlohmann::json BoardPieceDefault( BOARD& aBoard, const std::string& aKiid );

/// The op of a piece this copy changed from @a aBefore to what it is now (collab.cpp): for an edit that
/// changes a piece beside items (Edit Teardrops' targets), in the same op group.
nlohmann::json BoardPieceOp( BOARD& aBoard, const std::string& aKiid, const nlohmann::json& aBefore );

/// Change what the board file's setup pages hold (@a aEdit sets pieces with BoardPieceSet()): one op group, with every
/// piece that changed by it, and what was on layers it disabled removed.
nlohmann::json EditBoardFile( int aBoard, const std::function<void( BOARD& )>& aEdit );

/// Set the parameters @a aState has, as loading them does. The JSON paths that changed.
std::set<std::string> BoardPieceSet( BOARD& aBoard, const std::string& aKiid, const nlohmann::json& aState );

/// The JSON pointers a change of the piece may name are under these.
std::vector<std::string> BoardPiecePointers( const std::string& aKiid );

/// A new state as the piece's panel keeps it (Pre-defined Sizes' lists sorted, empty rows dropped,
/// "use netclass" first).
void BoardPieceNormalize( const std::string& aKiid, nlohmann::json& aState );

/// The panel's checks: KiCad's message, @a aInvalid the pointer refused; empty when the state is fine.
/// With @a aBoard, layers a piece names must be the board's.
std::string BoardPieceCheck( const std::string& aKiid, const nlohmann::json& aState, std::string* aInvalid,
                             BOARD* aBoard = nullptr );

/// The checks of a change for what it replaces (@a aBefore the piece's state, @a aChanges Board
/// Setup's {"<JSON pointer>": value}): a layer pair preset added again. KiCad's message, or "".
std::string BoardPieceCheckChanges( const std::string& aKiid, const nlohmann::json& aBefore,
                                    const nlohmann::json& aChanges, std::string* aInvalid );

/// Violation Severity's rows (PANEL_SETUP_SEVERITIES over DRC_ITEM's items with severities):
/// [{"key", "title", "heading"?}].
nlohmann::json BoardSeverityRows();
} // namespace SHAREDCOPPER

#endif
