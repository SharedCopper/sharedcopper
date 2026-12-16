/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the pieces of a project file (.kicad_pro) that the schematic and the board share (M10 d2).
 *
 * In KiCad both editors read one PROJECT: a net class or a text variable set in Schematic Setup is the
 * board's at once. Here the schematic's document and the board's each hold a copy of the project file
 * (B3a's "project-file" item), so these pieces are pseudo items of both documents, with the same KIID and
 * the same state, and a change is sent to both (as Update PCB sends the board its group):
 *   "net-settings"    NET_SETTINGS' net classes ("classes", keyed by name here so that two people
 *                     changing different classes both keep theirs), their pattern assignments
 *                     ("netclass_patterns"), the nets' colors ("net_colors", M11 f6) and the net chain
 *                     classes ("net_chain_classes")
 *   "text-variables"  PROJECT_FILE's "text_variables"
 *
 * A net's color (pcbnew's Set Net Color... and Clear Net Color, which APPEARANCE_CONTROLS keeps in the
 * project's NET_SETTINGS by net name) is one change to "net-settings", sent to the board
 * (BoardProjectPieceSet()) and the schematic (SchSetupSet()) as Board Setup sends a net class:
 *   set:    {"kiid": "net-settings", "changes": {"/net_colors/<net name>": "rgb(13, 250, 97)"}}
 *   clear:  {"kiid": "net-settings", "changes": {"/net_colors/<net name>": null}}
 * The name is a JSON pointer token ("~" as "~0", "/" as "~1": "/net_colors/~1CLK" is the net "/CLK"); the
 * color is "#rrggbb", "rgb(r, g, b)" or "rgba(r, g, b, a)" (a 0..1), held as KiCad writes it
 * (COLOR4D::ToCSSString(): "rgb(255, 0, 0)", "rgba(255, 0, 0, 0.500)"). The state's "/net_colors" is
 * {"<net name>": "<color>"}; a name with no net on the board is kept and drawn nowhere, as in pcbnew. A net
 * class's color is the class's "pcb_color" ("rgba(0, 0, 0, 0.000)": none).
 * A state is base64 of KiCad's JSON for those parameters, read and set through KiCad's own PARAM objects
 * (each parameter's Store() and Load(), as the file's save and load do). Ops carry `props` (the JSON
 * pointers that changed) and `complete`, as Schematic Setup's other pages (sch_setup.h).
 *
 * The parameter helpers are the ones sch_setup.cpp uses for the schematic's own settings. Common
 * headers only: the schematic's harness and the board's both call this.
 */

#ifndef SHAREDCOPPER_PROJECT_PIECES_H
#define SHAREDCOPPER_PROJECT_PIECES_H

#include <optional>
#include <set>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

class JSON_SETTINGS;
class PARAM_BASE;
class PROJECT;

namespace SHAREDCOPPER
{
inline constexpr const char* NET_SETTINGS_KIID = "net-settings";
inline constexpr const char* TEXT_VARIABLES_KIID = "text-variables";

/// Whether @a aKiid is a shared piece ("net-settings", "text-variables").
bool ProjectPieceIs( const std::string& aKiid );

/// The piece's type name ("NET_SETTINGS", "TEXT_VARIABLES").
const char* ProjectPieceType( const std::string& aKiid );

/// The piece's JSON paths in its owner, for the checks of which pointers a change may name.
const std::vector<std::string>& ProjectPiecePaths( const std::string& aKiid );

/// The piece as KiCad stores it (the net classes keyed by name).
nlohmann::json ProjectPieceJson( PROJECT& aProject, const std::string& aKiid );

/// KiCad's defaults (a project file without them).
nlohmann::json ProjectPieceDefault( const std::string& aKiid );

/// Set the parameters @a aState has, as loading them does. The JSON paths that changed.
std::set<std::string> ProjectPieceSet( PROJECT& aProject, const std::string& aKiid, const nlohmann::json& aState );

/// Write the net settings piece's parameters into the project file's JSON (as their save would, the rest of
/// the net settings as the file has them): the schematic's save (sch_collab.h SchProjectFileText()).
void ProjectPiecesStoreToProjectFile( PROJECT& aProject );

/// The panels' checks (PANEL_SETUP_NETCLASSES::Validate(), PANEL_TEXT_VARIABLES::TransferDataFromWindow()):
/// KiCad's message, @a aInvalid the pointer refused; empty when the state is fine.
std::string ProjectPieceCheck( const std::string& aKiid, const nlohmann::json& aState, std::string* aInvalid );

/// The values of @a aState in the form KiCad's save writes them (the nets' colors as COLOR4D::ToCSSString(): "#0dfa61"
/// as "rgb(13, 250, 97)"), so a change reads back as set; values that are not valid are left for the check.
void ProjectPieceNormalize( const std::string& aKiid, nlohmann::json& aState );

/// A piece's state with only @a aProps (JSON pointers) taken from @a aTheirs, the rest as @a aNow: the
/// per-property merge of a `props` op. Empty when the states are not objects or a pointer is bad.
std::optional<nlohmann::json> MergeJsonProps( nlohmann::json aNow, const nlohmann::json& aTheirs,
                                              const std::vector<std::string>& aProps );

// ---- KiCad's settings parameters (JSON_SETTINGS keeps them protected)

/// The parameter at @a aPath ("a.b") of @a aSettings, or nullptr.
PARAM_BASE* SettingsParam( JSON_SETTINGS& aSettings, const std::string& aPath );

/// "a.b" as the JSON pointer "/a/b".
nlohmann::json::json_pointer SettingsPointer( const std::string& aPath );

/// The parameters at @a aPaths as KiCad stores them (each one's Store(), then its JSON), nested.
nlohmann::json SettingsParamsJson( JSON_SETTINGS& aSettings, const std::vector<std::string>& aPaths );

/// Set the parameters @a aState has and that differ, as loading them does; the paths that changed.
std::set<std::string> SettingsParamsSet( JSON_SETTINGS& aSettings, const std::vector<std::string>& aPaths,
                                         const nlohmann::json& aState );
} // namespace SHAREDCOPPER

#endif
