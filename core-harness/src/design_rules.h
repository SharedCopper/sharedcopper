/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a board's custom design rules (KiCad's <board>.kicad_dru) inside the board document's project
 * file, under "sharedcopper.design_rules" (M11 e2b). The project file is what every load of the board takes
 * (the editor's copies, the server's document, its history and its jobs), so the rules travel with it:
 * loading a board writes them to <board>.kicad_dru, where KiCad's DRC engine reads them; Board Setup's
 * Custom Rules page sets them as the "design-rules" piece (board_setup.h); downloads and git commits write
 * <project>.kicad_dru again and a .kicad_pro without the key (StripDesignRules()).
 */

#ifndef SHAREDCOPPER_DESIGN_RULES_H
#define SHAREDCOPPER_DESIGN_RULES_H

#include <optional>
#include <string>

class BOARD;

namespace SHAREDCOPPER
{
/// The rules a project file's text holds, or nothing when it has none of them (a project file as KiCad
/// writes one).
std::optional<std::string> ProjectFileRules( const std::string& aProjectFile );

/// @a aProjectFile with @a aRules as its rules (KiCad's formatting); empty if it is not a JSON object.
std::string ProjectFileWithRules( const std::string& aProjectFile, const std::string& aRules );

/// JSON {"text": the project file without our key, "rules": the rules or null}; "" for a bad file. The
/// downloads' form: text a KiCad project file, rules its .kicad_dru.
std::string ProjectFileSplitRules( const std::string& aProjectFile );

/// Before KiCad loads @a aBoardPath: the rules of the project file next to it into <board>.kicad_dru (empty
/// rules remove the file). Nothing when the project file holds none.
void WriteRulesForBoard( const std::string& aBoardPath );

/// The board's rules: the project's, else its .kicad_dru file's (a board loaded from KiCad's own folder).
std::string BoardRules( BOARD& aBoard );

/// Set the board's rules (in its project and its .kicad_dru file).
void SetBoardRules( BOARD& aBoard, const std::string& aRules );

/// PANEL_SETUP_RULES' "Check rule syntax": KiCad's parser and its plausibility checks over @a aRules on the
/// board, JSON {"ok": no error, "messages": [{"severity": "error"|"warning"|"info", "text", "line"?,
/// "column"?}]}.
std::string CheckDesignRules( int aBoard, const std::string& aRules );
} // namespace SHAREDCOPPER

#endif
