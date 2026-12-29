/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper design blocks on a board (plans/roadmap-push.md, M12 e): a selection or the whole board as a block's
 * layout (PCB_EDIT_FRAME::saveSelectionToDesignBlock(), SaveBoardAsDesignBlock()), what a layout looks like, and
 * placing one (PCB_CONTROL::AppendBoard()). design_blocks.h has what both editors share.
 */

#ifndef SHAREDCOPPER_PCB_DESIGN_BLOCKS_H
#define SHAREDCOPPER_PCB_DESIGN_BLOCKS_H

#include <string>

namespace SHAREDCOPPER
{
/// The layout of a block made from the items of @a aKiidsJson (a JSON array of KIIDs; empty: the whole board), nets
/// and layer names included. A single group is saved as what is in it. {"ok", "text", "count", "name"?, "block"?:
/// DescribeBlockGroup()} or an error.
std::string BoardBlockText( int aBoard, const std::string& aKiidsJson );

/// What the layout of block @a aRefJson ({"lib", "name"}) looks like, as FootprintPreview(): {"ok", "bbox", "layers",
/// "footprints", "copperLayers"} or an error. @a aSch: as LibDesignBlockCatalog()'s.
std::string BoardBlockPreview( int aSch, const std::string& aRefJson );

/// Place a block's layout with its top left item at (@a aX, @a aY), then drag it as EditPasteDrag() does.
/// @a aJson: {"lib", "name", "group": bool}. {"ok", "kiids", "notice"?: what this board has no layers for} or an error.
std::string EditBlockDrag( int aBoard, int aSch, const std::string& aJson, double aX, double aY );
} // namespace SHAREDCOPPER

#endif
