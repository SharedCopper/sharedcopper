/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper design blocks on a board (plans/roadmap-push.md, M12 e): a selection or the whole board as a block's
 * layout (PCB_EDIT_FRAME::saveSelectionToDesignBlock(), SaveBoardAsDesignBlock()), what a layout looks like, and
 * placing one (PCB_CONTROL::AppendBoard()), or giving it to the group of a block whose parts are on the board already
 * (PCB_CONTROL::ApplyDesignBlockLayout()). design_blocks.h has what both editors share.
 */

#ifndef SHAREDCOPPER_PCB_DESIGN_BLOCKS_H
#define SHAREDCOPPER_PCB_DESIGN_BLOCKS_H

#include <string>

class BOARD;
class BOARD_COMMIT;
class PCB_GROUP;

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

/// pcbnew's Append Board. What board file @a aText holds, and how it goes with this board: BoardBlockPreview()'s answer,
/// "items", "copperLayersHere", and "sameReferences": [the references both boards use].
std::string BoardAppendPreview( int aBoard, const std::string& aText );

/// Place everything on board @a aText as EditBlockDrag() places a block, with the layers it uses that this board lacks.
/// @a aJson: {"name": the group's name, "group": bool}. {"ok", "kiids", "notice"?} or an error.
std::string EditAppendDrag( int aBoard, const std::string& aText, const std::string& aJson, double aX, double aY );

/// Give @a aGroup the layout of the block it is linked to, staged in @a aCommit: its footprints take the places of the
/// block's, around the first of them, and the block's routing and graphics replace the group's. "", or why not, in words
/// for the user. @a aNetlessCopper: set if copper came that has no net.
std::string ApplyBlockLayout( BOARD& aBoard, int aSch, PCB_GROUP& aGroup, BOARD_COMMIT& aCommit,
                              bool* aNetlessCopper = nullptr );

/// ApplyBlockLayout() as an edit, on the linked groups of @a aKiidsJson. {"ok", "ops", "kiids": the groups, "notice"?:
/// what didn't work} or an error.
std::string EditApplyBlockLayout( int aBoard, int aSch, const std::string& aKiidsJson );
} // namespace SHAREDCOPPER

#endif
