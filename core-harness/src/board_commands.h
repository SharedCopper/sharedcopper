/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's commands on the selected items: Shape Modification, Create from Selection,
 * Fillet Tracks, Swap, and a track's layer. The work is KiCad's (tools/shape_edit_ops.h and
 * tools/convert_ops.h, KiCad patch 0178); here are the dialogs' values as a request.
 */

#ifndef SHAREDCOPPER_BOARD_COMMANDS_H
#define SHAREDCOPPER_BOARD_COMMANDS_H

#include <deque>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

class BOARD;
class BOARD_COMMIT;
class BOARD_ITEM;
class EDA_ITEM;
struct CONVERT_SETTINGS;

namespace SHAREDCOPPER
{
/// Which commands fit what is selected, by the conditions of KiCad's menus: {"ok", "commands": [names]}: the names
/// of BoardCommand(), of SelectionCommand() (selection.h), and "mirror", "breakTrack", "routeSelected", "deleteFull",
/// "convertToZone", and "convertToRuleArea".
std::string BoardCommandState( int aBoard );

/// Run one: {"command", "items": [KIIDs, as SelectionForAction() gives them], values}. Lengths are in nm.
///   filletTracks {"radius"}; filletLines {"radius"}; chamferLines {"setback"}; dogboneCorners {"radius", "slots"};
///   extendLines; simplifyPolygons {"tolerance"}; healShapes {"tolerance"};
///   mergePolygons, subtractPolygons, intersectPolygons (the first item is the one the others are taken from);
///   swap {"layer"}: the items change places, in order; trackLayer {"layer"};
///   convertToPoly {"strategy": "copyWidth"|"centerline"|"hull", "gap", "width", "layer", "deleteOriginals"};
///   convertToLines, convertToTracks {"layer", "deleteOriginals"}; convertToArc;
///   outsetItems {"distance", "round", "sourceLayers", "sourceWidths", "layer", "width", "grid"?, "deleteOriginals"}.
/// {"ok", "ops", "message"?: why less was done than asked for, "select"?: [KIIDs] to be selected afterwards}.
std::string BoardCommand( int aBoard, const std::string& aJson );

// For zones.cpp, which makes zones from a selection the same way:

/// The request's "items"; "" when all are there, else why not.
std::string ItemsOf( BOARD* aBoard, const nlohmann::json& aRequest, std::vector<BOARD_ITEM*>& aOut );

/// The request's "strategy", "gap", "width", and "deleteOriginals"; "" when fine, else why not.
std::string ConvertSettingsOf( const nlohmann::json& aRequest, CONVERT_SETTINGS& aOut );

/// Why nothing came of a conversion.
std::string NothingMade( const CONVERT_SETTINGS& aSettings );

/// "Delete source objects after conversion": those of @a aItems that were used (@a aUsedOnly), or all. Locked ones stay:
/// true when there were any.
bool RemoveOriginals( const std::deque<EDA_ITEM*>& aItems, BOARD_COMMIT& aCommit, bool aUsedOnly );

extern const char* const LOCKED_ORIGINALS_STAY;
} // namespace SHAREDCOPPER

#endif
