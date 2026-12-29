/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a board's page (pcbnew's Page Settings): paper and title block, kept in the board file, and the
 * drawing sheet, named in the project file (pcbnew.page_layout_descr_file). One piece, "board-page"
 * (board_setup.h): {"paper", "title_block"} (drawing_sheets.h PageJson()) and "drawing_sheet".
 */

#ifndef SHAREDCOPPER_BOARD_PAGE_H
#define SHAREDCOPPER_BOARD_PAGE_H

#include "drawing_sheets.h"

class BOARD;

namespace SHAREDCOPPER
{
inline constexpr const char* BOARD_PAGE_KIID = "board-page";
inline constexpr const char* BOARD_EMBEDDED_FILES_KIID = "board-embedded-files";

/// The board's drawing sheet (UseDrawingSheet()).
DRAWING_SHEET BoardDrawingSheet( BOARD& aBoard );

nlohmann::json BoardPageJson( BOARD& aBoard );
nlohmann::json BoardPageDefault();

/// Set what @a aState has; whether anything changed.
bool        BoardPageSet( BOARD& aBoard, const nlohmann::json& aState );
std::string BoardPageCheck( const nlohmann::json& aState, std::string* aInvalid );

/// Page Settings: {"ok", "state", ...PageChoices()}.
std::string BoardPageSettings( int aBoard );

/// Change it: {"changes": {"<JSON pointer>": value}, "embed"?: {"name", "data" (base64)}} (a drawing sheet to embed
/// in the board first). {"ok", "ops", "state"} or {"ok": false, "error", "invalid"?}.
std::string BoardPageApply( int aBoard, const std::string& aJson );

/// The dialog's preview: {"state": {"paper", "title_block"}, "drawing_sheet", "layout"? (a .kicad_wks file's
/// text)} -> PagePreview().
std::string BoardPagePreview( int aBoard, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
