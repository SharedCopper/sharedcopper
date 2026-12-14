/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's track and via edits without a frame (M11 a): Edit Track & Via Properties
 * (DIALOG_GLOBAL_EDIT_TRACKS_AND_VIAS: the tracks and vias it picks by scope and filters, set to given
 * sizes, layer and via settings or to their net class / rule values) and Switch Track Width / Via Size
 * on selected tracks and vias (BOARD_EDITOR_CONTROL's W, Shift+W, ' and \), each one commit.
 */

#ifndef SHAREDCOPPER_TRACK_EDIT_H
#define SHAREDCOPPER_TRACK_EDIT_H

#include <string>

namespace SHAREDCOPPER
{
/// What Edit Track & Via Properties shows before a change: {"ok", "layers": [{"id", "name"}] (copper, in
/// pcbnew's order), "netclasses": [names] (the default first), "netclass" (the current one), "nets":
/// [names], "trackWidths": [{"index", "width"}] and "viaSizes": [{"index", "diameter", "drill"}] (the
/// pre-defined sizes, index 1 on), "annularRings": [labels], "protections": [{"id", "name"}] (IPC-4761)}.
std::string BoardTracksAndViasInfo( int aBoard );

/// Edit Track & Via Properties: {"scope": {"tracks", "throughVias", "microVias", "blindVias",
/// "buriedVias"} (booleans), "filter": {"net"?, "netclass"? (names), "layer"?, "trackWidth"?, "viaSize"?
/// (nm), "selected"? (ids)}, "action": "specified" | "rules", "values": {"trackWidthIndex"?, "viaSizeIndex"?
/// (pre-defined sizes), "annularRings"? (0-3), "protection"? (an id), "layer"?} (left out: unchanged)}.
/// One commit: {"ok", "ops", "count"} (the tracks and vias the scope and filters picked).
std::string BoardEditTracksAndVias( int aBoard, const std::string& aJson );

/// Switch Track Width to Next / Previous, Increase / Decrease Via Size on selected items: {"items": [ids]
/// (tracks, arcs and vias only), "what": "trackWidth" | "viaSize", "increase": bool}. One commit: {"ok",
/// "ops", "changed", "complexPadstacks"} (vias left alone: KiCad's message when none changed).
std::string BoardStepTrackViaSize( int aBoard, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
