/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the layer presets and viewports of pcbnew's Appearance panel, kept in the project file, as two of the
 * board's shared pieces (board_setup.h):
 *   "board-layer-presets"  "board.layer_presets" (PARAM_LAYER_PRESET): {"presets": {"<name>": {"layers": [canonical
 *                          layer names], "objects": {"<KiCad's name of an object, as "tracks">": shown?}, "flip",
 *                          "active"? (a canonical layer name)}}}. An object that isn't named is as KiCad shows it by
 *                          default.
 *   "board-viewports"      "board.viewports" (PARAM_VIEWPORT): {"viewports": {"<name>": {"x", "y", "w", "h"}}}, nm.
 * Both are keyed by name, as pcbnew keeps them (and lists them, sorted), so two people saving different ones both keep
 * theirs. Saving sets "/presets/<name>" whole, and a delete sets it to null.
 */

#ifndef SHAREDCOPPER_SAVED_VIEWS_H
#define SHAREDCOPPER_SAVED_VIEWS_H

#include <set>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

#include <layer_ids.h>

class BOARD;

namespace SHAREDCOPPER
{
const std::vector<std::string>& SavedViewsKiids();
bool                            SavedViewsIs( const std::string& aKiid );
const char*                     SavedViewsType( const std::string& aKiid );
std::string                     SavedViewsPointer( const std::string& aKiid );

nlohmann::json        SavedViewsJson( BOARD& aBoard, const std::string& aKiid );
nlohmann::json        SavedViewsDefault( const std::string& aKiid );
std::set<std::string> SavedViewsSet( BOARD& aBoard, const std::string& aKiid, const nlohmann::json& aState );
std::string           SavedViewsCheck( const std::string& aKiid, const nlohmann::json& aState,
                                       std::string* aInvalid );

/// KiCad's own layer presets (APPEARANCE_CONTROLS), in its order: [{"name", "layers", "flip", "active"?}]. They
/// leave the objects as they are.
std::string BuiltinLayerPresets();

/// KiCad's name of an object in a project file ("tracks"), or "" for one of ours.
std::string ObjectName( GAL_LAYER_ID aLayer );

/// Whether KiCad shows it by default.
bool ObjectDefault( GAL_LAYER_ID aLayer );
}

#endif
