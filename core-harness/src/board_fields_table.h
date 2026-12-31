/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Bulk Edit Footprint Fields (DIALOG_FOOTPRINT_FIELDS_TABLE): the table of a board's footprints and
 * their fields, and the board's bill of materials. The table's JSON and actions are fields_table.h's; here "scope" is
 * {"scope": "all" | "selection" ("items": the footprints' KIIDs) | "sheet" | "sheetRecursive" ("path": the sheet's KIID
 * path, as the schematic has it)}. It follows the board as the dialog does (a BOARD_LISTENER), and shows the design
 * variant that the board does.
 *
 * The board's own presets are one piece, "board-bom-presets" (board_setup.h): {"bom": {"<name>": BOM_PRESET's JSON},
 * "formats": {"<name>": BOM_FMT_PRESET's JSON}}, in the project file's "board.design_settings". Keyed by name, so two
 * people saving different ones both keep theirs. Saving sets "/bom/<name>" whole, and a delete sets it to null.
 */

#ifndef SHAREDCOPPER_BOARD_FIELDS_TABLE_H
#define SHAREDCOPPER_BOARD_FIELDS_TABLE_H

#include <set>
#include <string>

#include <nlohmann/json_fwd.hpp>

class BOARD;

namespace SHAREDCOPPER
{
inline constexpr const char* BOARD_BOM_PRESETS_KIID = "board-bom-presets";

nlohmann::json        BoardBomPresetsJson( BOARD& aBoard );
std::set<std::string> BoardBomPresetsSet( BOARD& aBoard, const nlohmann::json& aState );
std::string           BoardBomPresetsCheck( const nlohmann::json& aState, std::string* aInvalid );

/// Open the table (closing one that was open): FIELDS_TABLE_SESSION::Start()'s request. The view, or an error.
std::string BoardFieldsTableOpen( int aBoard, const std::string& aRequestJson );

/// The table as it is now, after anybody's edits.
std::string BoardFieldsTableView( int aBoard );
std::string BoardFieldsTableDo( int aBoard, const std::string& aActionsJson );
std::string BoardFieldsTableExport( int aBoard, const std::string& aFormatJson );

/// The pending edits as one op group: {"ok", "ops", "changed"}.
std::string BoardFieldsTableApply( int aBoard );

/// The pending edits are dropped, as Cancel does.
void BoardFieldsTableClose( int aBoard );

/// BomPresetsJson().
std::string BoardBomPresets( int aBoard );
} // namespace SHAREDCOPPER

#endif
