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
/// "convertToZone", "convertToRuleArea", and "matchProperties" (properties_tools.h).
std::string BoardCommandState( int aBoard );

/// Run one: {"command", "items": [KIIDs, as SelectionForAction() gives them], values}. Lengths are in nm.
///   filletTracks {"radius"}; filletLines {"radius"}; chamferLines {"setback"}; dogboneCorners {"radius", "slots"};
///   extendLines; simplifyPolygons {"tolerance"}; healShapes {"tolerance"};
///   mergePolygons, subtractPolygons, intersectPolygons (the first item is the one the others are taken from);
///   swap {"layer"}: the items change places, in order; trackLayer {"layer"};
///   increment {"delta": 1|-1}: the last number of each text, and in the footprint editor of each pad's;
///   setCorner {"corner", "x", "y"}: one corner of a polygon or a zone, as BoardCorners() counts them;
///   convertToPoly {"strategy": "copyWidth"|"centerline"|"hull", "gap", "width", "layer", "deleteOriginals"};
///   convertToLines, convertToTracks {"layer", "deleteOriginals"}; convertToArc;
///   outsetItems {"distance", "round", "sourceLayers", "sourceWidths", "layer", "width", "grid"?, "deleteOriginals"}.
///   rebuild (one item): a tuning pattern, via stitching, or a microvia stack made anew from its settings, on the board as
///   it is now. Each takes a while on a large board, so several are a request each, and MergeOps() makes them one edit.
/// {"ok", "ops", "message"?: why less was done than asked for, "select"?: [KIIDs] to be selected afterwards}.
std::string BoardCommand( int aBoard, const std::string& aJson );

/// The board's tuning patterns, via stitching, and microvia stacks: {"ok", "items": [{"kiid", "type"}]}.
std::string BoardGenerators( int aBoard );

/// The op groups of edits made one after the other, as one edit's: [[op]] to {"ok", "ops"}.
std::string BoardMergeOps( int aBoard, const std::string& aGroups );

/// The corners of a polygon or a zone, as KiCad's corners table lists them: {"ok", "corners": [[x, y]], "contours":
/// [{"at": the first corner's index, "hole"}], "locked"}.
std::string BoardCorners( int aBoard, const std::string& aKiid );

/// What Copy as Text puts on the clipboard for these items: {"ok", "text"}, a line for each, a table's cells by tabs.
std::string BoardItemsText( int aBoard, const std::string& aKiids );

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
