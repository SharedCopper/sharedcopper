/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper editing basics (plans/prototype.md, M4 increment 4): rotate, flip, box selection, copy and
 * paste in KiCad's clipboard format. Edits return {"ok", "error"?, "ops"} like the rest of the edit API.
 */

#ifndef SHAREDCOPPER_BASICS_H
#define SHAREDCOPPER_BASICS_H

#include <core/mirror.h>

#include "design_blocks.h"

#include <string>
#include <vector>

class BOARD;
class BOARD_ITEM;

namespace SHAREDCOPPER
{
/// The flip direction of the editor settings (pcbnew's m_FlipDirection).
FLIP_DIRECTION FlipDirectionOf( int aBoard );

/// Rotate items (JSON array of KIIDs: top-level items, footprint fields and texts) by @a aDegrees
/// (counter-clockwise, KiCad's sense) about a lone item's position, else the selection's centre (on
/// the grid).
std::string EditRotate( int aBoard, const std::string& aKiidsJson, double aDegrees );

/// EDIT_TOOL::Mirror (KiCad patch 0178): about a vertical axis through the selection, or a horizontal one (@a aVertical:
/// Mirror Vertically). Footprints aren't mirrored: "message" says what was left out.
std::string EditMirror( int aBoard, const std::string& aKiidsJson, bool aVertical );
/// EDIT_TOOL::MirrorInteractive: about the line through two points (nm).
std::string EditMirrorLine( int aBoard, const std::string& aKiidsJson, double aX1, double aY1, double aX2, double aY2 );

/// Flip items to the other side (footprints change side), about the same point, in the flip
/// direction of the editor settings.
std::string EditFlip( int aBoard, const std::string& aKiidsJson );

/// The items in KiCad's clipboard format (what pcbnew puts on the clipboard), relative to the centre
/// of the selection: {"ok", "text", "count"}.
std::string EditCopy( int aBoard, const std::string& aKiidsJson );
/// The same relative to a point the user picked (pcbnew's Copy with Reference), nm.
std::string EditCopyFrom( int aBoard, const std::string& aKiidsJson, double aX, double aY );

/// Paste KiCad clipboard text with its reference point at (@a aX, @a aY): new UUIDs, nets matched by
/// name. In the footprint editor what is pasted goes into the footprint, and @a aMode says what it is: "" a paste,
/// "duplicate", or "increment" (a duplicate whose pads get the next numbers). {"ok", "ops", "kiids"}.
std::string EditPaste( int aBoard, const std::string& aText, double aX, double aY, const std::string& aMode );

/// A design block's layout to place (pcb_design_blocks.h), or another board (@a board: ref.name is its name).
struct BLOCK_PLACE
{
    DESIGN_BLOCK_REF ref;
    bool             group = false; ///< as one group, named after the block (and linked to it) or the board
    bool             board = false; ///< the layers it uses that this board lacks are added
};

/// EditPaste() of a design block's layout, a whole board file: its top left item under the point, and its automatic net
/// names renamed where the board has a net of that name, which is another part's. {..., "notice"?: some items were on
/// layers this board doesn't have}. Of a board, all of it comes: with the layers this board lacks (PCB_CONTROL::AppendBoard()).
std::string EditPasteBlock( int aBoard, const std::string& aText, double aX, double aY, const BLOCK_PLACE& aBlock );

/// PCB_CONTROL::pruneItemLayers(): keep of @a aItems, which are on no board yet, those @a aBoard has layers for, confined
/// to them; the others are deleted. Were there any?
bool PruneItemLayers( const BOARD& aBoard, std::vector<BOARD_ITEM*>& aItems );
} // namespace SHAREDCOPPER

#endif
