/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a footprint's 3D models, extruded body, and embedded files (PANEL_FP_PROPERTIES_3D_MODEL and
 * PANEL_EMBEDDED_FILES), for a footprint of a library (fp_properties.h) and for one on a board, and the footprint alone
 * as the 3D scene its dialog shows beside them (PANEL_PREVIEW_3D_MODEL).
 */

#ifndef SHAREDCOPPER_FP_MODELS_H
#define SHAREDCOPPER_FP_MODELS_H

#include <cstdint>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

class FOOTPRINT;

namespace SHAREDCOPPER
{
/// What is wrong with a change of a footprint, and the key of it
struct FP_REFUSED
{
    std::string error;
    std::string at;
};

/// "models" and "body", as fp_properties.h has them
nlohmann::json FpModelsJson( const FOOTPRINT& aFootprint );
nlohmann::json FpBodyJson( const FOOTPRINT& aFootprint );

/// Set those of "embedded", "models" and "body" that @a aChanges has. Throws an FP_REFUSED.
void FpChangeModels( FOOTPRINT& aFootprint, const nlohmann::json& aChanges );

/// One step of the 3D models dialog of a footprint on a board, @a aJson: {"op", "kiid"}. A refusal is {"ok": false,
/// "error", "at"?}.
///  "get": {"ok", "reference", "name" (in its library), "height", "models", "body", "embedded" (EmbeddedView())}
///  "set" {"changes": those of "models", "body" and "embedded" that changed}: {"ok", "ops"}: one edit
///  "file" {"name"}: {"ok", "data" (base64)}: a file embedded in the footprint, else in the board
std::string BoardFootprintModels( int aBoard, const std::string& aJson );

/// The scene (board_scene.h) of footprint @a aJson's "kiid" on @a aBoard, which may be a library's (FpLibBoard()): alone,
/// its front up and not turned, on a piece of board, with the "models" and "body" given in place of its own.
/// @return empty with @a aError set when there is none.
std::vector<uint8_t> FootprintScene( int aBoard, const std::string& aJson, std::string* aError );
} // namespace SHAREDCOPPER

#endif
