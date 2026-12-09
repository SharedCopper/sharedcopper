/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: scripted selection runs (selection_script.cpp), for comparing native and wasm builds.
 */

#ifndef SHAREDCOPPER_SELECTION_SCRIPT_H
#define SHAREDCOPPER_SELECTION_SCRIPT_H

#include <string>

namespace SHAREDCOPPER
{
/// Run {"steps": [{"op", "label"?, ...}]} against the board's selection tool (the viewer @a aViewer
/// shows the board). Ops: configure {config}, click/disambiguate/double/dragStart {x, y, mods},
/// areaMove/areaEnd {x, y}, choose {choice}, cancel, set {kiids}, get, forAction {action, x, y},
/// endAction, candidates {x, y}, activeLayer {layer}, layerVisible {layer, visible}. Returns
/// {"ok", "steps": [{"op", "label", "result"}]} with each call's JSON answer.
std::string SelectionRunScript( int aBoard, int aViewer, const std::string& aScriptJson );
} // namespace SHAREDCOPPER

#endif
