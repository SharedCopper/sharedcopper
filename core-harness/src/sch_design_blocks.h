/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper design blocks on a sheet (plans/roadmap-push.md, M12 e): a selection or a whole sheet as a block's
 * schematic (SCH_EDIT_FRAME::SaveSelectionAsDesignBlock(), SaveSheetAsDesignBlock()), what one looks like, and what
 * placing one takes from it. SchBlockPlace() (sch_clipboard.h) places it as items, the sheet tool (sch_drawing.h) as a
 * sheet of its own. design_blocks.h has what both editors share.
 */

#ifndef SHAREDCOPPER_SCH_DESIGN_BLOCKS_H
#define SHAREDCOPPER_SCH_DESIGN_BLOCKS_H

#include "design_blocks.h"

#include <string>

namespace SHAREDCOPPER
{
/// The schematic of a block made from the items of @a aKiidsJson (a JSON array of KIIDs) on the sheet shown; empty:
/// that whole sheet. A single group is saved as what is in it, a single sheet symbol as the sheet it shows. {"ok",
/// "text", "name"?: what the block would be called, "block"?: DescribeBlockGroup(), "fields": the sheet's own [[name,
/// value], ...]} or an error (KiCad has no blocks with sheets in them).
std::string SchBlockText( int aSch, const std::string& aKiidsJson );

/// What the schematic of block @a aRefJson ({"lib", "name"}) looks like, in KiCad's default colors: {"ok", "svg",
/// "bbox": [x, y, width, height] of what is on it, in the SVG's mm, "symbols"} or an error.
std::string SchBlockPreview( int aSch, const std::string& aRefJson );

/// A block's schematic to place, every item with a KIID of its own: @a aItems as the clipboard holds them (their
/// references in their fields), @a aSheet as a sheet file. Either may be nullptr. False with @a aError.
bool SchBlockContent( int aSch, const DESIGN_BLOCK_REF& aRef, std::string* aItems, std::string* aSheet,
                      std::string* aError );
} // namespace SHAREDCOPPER

#endif
