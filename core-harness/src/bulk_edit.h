/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's bulk edits without a frame, each one commit: Remove Unused Pads
 * (DIALOG_UNUSED_PAD_LAYERS), Swap Layers (GLOBAL_EDIT_TOOL::SwapLayers()), and Global Deletions
 * (DIALOG_GLOBAL_DELETION), with the dialogs' controls as a request; and Embed 3D Models
 * (PCB_CONTROL::CollectAndEmbed3DModels()). "count" is the items the edit changes or
 * deletes; with "dryRun" nothing else happens.
 */

#ifndef SHAREDCOPPER_BULK_EDIT_H
#define SHAREDCOPPER_BULK_EDIT_H

#include <string>

namespace SHAREDCOPPER
{
/// {"dryRun"?, "pads", "vias", "keepOutside" (pads stay on the outer layers), "restore" (all layers again: booleans),
/// "selected"? (ids: only these, and what is in them)}. {"ok", "ops", "count"}: the pads and vias that change.
std::string BoardRemoveUnusedPads( int aBoard, const std::string& aJson );

/// {"dryRun"?, "layers": [[from, to], ...]} (copper layer ids; the others stay). {"ok", "ops", "count"}: the tracks,
/// blind, buried, and micro vias, tuning patterns, zones, and drawings that move. Footprints stay as they are.
std::string BoardSwapLayers( int aBoard, const std::string& aJson );

/// {"dryRun"?, "what": ["tracks" | "vias" | "zones" | "teardrops" | "footprints" | "graphics" | "outline" | "text"],
/// "everything"? (all of the board's items), "locked" (locked ones too), "layer"? (only items on it)}.
/// {"ok", "ops", "count", "left"}: "left" is the locked items that match but stay.
std::string BoardGlobalDeletions( int aBoard, const std::string& aJson );

/// {"dryRun": true}: {"ok", "models": [{"file" (as its footprints name it), "footprints": [id]}]}: the 3D models that
/// aren't embedded. {"models": [{"file", "parts": [{"name", "data" (base64)}]}]}: these are embedded in the board, and
/// the footprints that name "file" use the first of its parts (the others go with it: the STEP file of a VRML model).
/// {"ok", "ops", "count"}: the footprints that change. Files of the same name that differ get a number.
std::string BoardEmbedModels( int aBoard, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
