/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a board's two origins, which pcbnew sets with its Drill/Place File Origin and Grid Origin tools: where
 * 0, 0 is in the drill, position, and Gerber files that use it, and where the grid's lines start. Both are in the board
 * file. One piece, "board-origins" (board_setup.h): {"drill": [x, y], "grid": [x, y]}, nm.
 */

#ifndef SHAREDCOPPER_BOARD_ORIGINS_H
#define SHAREDCOPPER_BOARD_ORIGINS_H

#include <string>

#include <nlohmann/json_fwd.hpp>

class BOARD;

namespace SHAREDCOPPER
{
inline constexpr const char* BOARD_ORIGINS_KIID = "board-origins";

nlohmann::json BoardOriginsJson( BOARD& aBoard );
nlohmann::json BoardOriginsDefault();

/// Set what @a aState has; whether anything changed.
bool        BoardOriginsSet( BOARD& aBoard, const nlohmann::json& aState );
std::string BoardOriginsCheck( const nlohmann::json& aState, std::string* aInvalid );

/// {"ok", "drill", "grid"}.
std::string BoardOrigins( int aBoard );

/// Put "drill" or "grid" (@a aWhich) at (@a aX, @a aY). {"ok", "ops"} or an error.
std::string EditBoardOrigin( int aBoard, const std::string& aWhich, double aX, double aY );
} // namespace SHAREDCOPPER

#endif
