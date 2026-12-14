/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Cleanup Tracks & Vias and Edit Teardrops without a frame (M11 a2), each one commit:
 * DIALOG_CLEANUP_TRACKS_AND_VIAS's doCleanup() (TRACKS_CLEANER with the dialog's options and filters; a dry
 * run lists the changes) and DIALOG_GLOBAL_EDIT_TEARDROPS' TransferDataFromWindow(), visitItem() and
 * processItem() with the dialogs' controls as a request.
 */

#ifndef SHAREDCOPPER_CLEANUP_EDIT_H
#define SHAREDCOPPER_CLEANUP_EDIT_H

#include <string>

namespace SHAREDCOPPER
{
/// Cleanup Tracks & Vias: {"dryRun": bool, "options": {"shortCircuits", "redundantVias", "danglingVias",
/// "mergeSegments", "unconnected", "tracksInPads"} (booleans, the dialog's checkboxes in its order),
/// "filter": {"net"?, "netclass"? (names), "layer"?, "selected"? (ids)}}. {"ok", "ops", "items": [{"code",
/// "text", "kiids"}]}: the dialog's list of changes; a dry run changes nothing, else one commit.
std::string BoardCleanupTracksAndVias( int aBoard, const std::string& aJson );

/// What Edit Teardrops shows before a change: {"ok", "targets": {"vias", "pthPads", "smdPads", "trackToTrack",
/// "roundShapesOnly"} (the board's design settings), "legacy" (teardrops from KiCad 6/7 on the board)}.
std::string BoardTeardropsInfo( int aBoard );

/// Edit Teardrops: {"targets": {as BoardTeardropsInfo()}, "filter": {"net"?, "netclass"?, "layer"?,
/// "existing"? (only items with teardrops), "selected"? (ids)}, "action": "add" | "specified" | "remove" |
/// "removeAll", "values": {"preferZoneConnection"?, "useNextTrack"?, "curvedEdges"? (booleans),
/// "widthLimit"?, "lengthPercent"?, "heightPercent"? (%), "maxLength"?, "maxHeight"? (nm)} (left out:
/// unchanged)}. One commit; the targets and the board's legacy flag are design settings ("board-teardrops"'s
/// op in the same group). {"ok", "ops", "count"} (the pads and vias the targets and filters picked).
std::string BoardEditTeardrops( int aBoard, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
