/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a schematic's pages (eeschema's Page Settings): each sheet file's paper and title block, and the
 * drawing sheet they all have, named in the project file (schematic.page_layout_descr_file). One piece, "sch-page"
 * (sch_setup.h): {"sheets": {"<file, relative to the project>": {"paper", "title_block"}}, "drawing_sheet"}
 * (drawing_sheets.h PageJson()).
 */

#ifndef SHAREDCOPPER_SCH_PAGE_H
#define SHAREDCOPPER_SCH_PAGE_H

#include "drawing_sheets.h"

class SCHEMATIC;

namespace SHAREDCOPPER
{
inline constexpr const char* SCH_PAGE_KIID = "sch-page";

/// The schematic's drawing sheet (UseDrawingSheet()).
DRAWING_SHEET SchDrawingSheet( SCHEMATIC& aSch );

nlohmann::json SchPageJson( SCHEMATIC& aSch );

/// Set what @a aState has (a sheet file the schematic no longer has is left out); whether anything changed.
bool        SchPageSet( SCHEMATIC& aSch, const nlohmann::json& aState );
std::string SchPageCheck( const nlohmann::json& aState, std::string* aInvalid );

/// Page Settings for the sheet at @a aSheetPath: {"ok", "state", "page": its file, "pages": [every sheet file],
/// ...PageChoices()}.
std::string SchPageSettings( int aSch, const std::string& aSheetPath );

/// Change them: {"changes": {"<JSON pointer>": value}, "embed"?: {"name", "data" (base64)}} (a drawing sheet to embed
/// in the schematic first). {"ok", "ops", "state"} or {"ok": false, "error", "invalid"?}.
std::string SchPageApply( int aSch, const std::string& aJson );

/// The dialog's preview: {"sheet" (its path), "state": {"paper", "title_block"}, "drawing_sheet", "layout"? (a
/// .kicad_wks file's text)} -> PagePreview().
std::string SchPagePreview( int aSch, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
