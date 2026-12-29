/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: eeschema's Table Properties dialog (DIALOG_TABLE_PROPERTIES) on JSON, as the board's is
 * (text_properties.h has the JSON): for a table on the sheet shown as one commit, or for the new table the drawing tool
 * waits with (sch_drawing.h). "layers" is empty: a schematic's table has no layer to choose.
 */

#ifndef SHAREDCOPPER_SCH_TABLE_PROPERTIES_H
#define SHAREDCOPPER_SCH_TABLE_PROPERTIES_H

#include <nlohmann/json_fwd.hpp>

#include <string>

class SCH_TABLE;
class SCHEMATIC;

namespace SHAREDCOPPER
{
/// The dialog of the table {"kiid"} (a cell's: its table's).
std::string SchTableProperties( int aSch, const std::string& aJson );

/// {"kiid", "controls"}: TransferDataFromWindow() as one commit: {"ok", "ops"} or {"ok": false, "error"}.
std::string SchSetTableProperties( int aSch, const std::string& aJson );

nlohmann::json SchTableDialogOf( SCHEMATIC& aSch, SCH_TABLE& aTable );

/// TransferDataFromWindow() with @a aControls onto @a aTable (no commit: the caller's); "" or why not (nothing changed).
std::string SchTableApply( SCHEMATIC& aSch, SCH_TABLE& aTable, const nlohmann::json& aControls );
} // namespace SHAREDCOPPER

#endif
