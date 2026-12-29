/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Geographical Reannotate, on KiCad's own code (tools/geographical_reannotate.h, split out of
 * DIALOG_BOARD_REANNOTATE by KiCad patch 0184): new references for the footprints by where they are on the board.
 */

#ifndef SHAREDCOPPER_BOARD_REANNOTATE_H
#define SHAREDCOPPER_BOARD_REANNOTATE_H

#include <string>

namespace SHAREDCOPPER
{
/// @a aOptsJson (each optional): "along": "rows" | "columns", "corner": "topLeft" | "topRight" | "bottomLeft" |
/// "bottomRight" (as each side is seen from its own side), "by": "footprint" | "reference", "grid" (nm; positions are
/// rounded to it), "scope": "all" | "front" | "back" | "selection" with "kiids" (footprints, what is in them, or groups),
/// "skipLocked", "skip" (prefixes, or patterns that end in *, separated by spaces or commas), "frontStart", "backStart"
/// (0: goes on from the front), "frontPrefix", "backPrefix", "removeFrontPrefix", "removeBackPrefix", and "schematic":
/// what SchReferences() says, if the page has it: the suffixes of reused sheets, and references not to give out.
///
/// {"ok", "changes": [{"kiid", "from", "to", "front"}] (in the order they are numbered), "parts": footprints in scope,
/// "bad": footprints without a number to change, "unknownSuffix": footprints that keep theirs, as their sheet's suffix
/// can't be told, "ops" (none for a dry run)}, or {"ok": false, "error", "duplicates": [references]}.
std::string BoardReannotate( int aBoard, const std::string& aOptsJson, bool aDryRun );
} // namespace SHAREDCOPPER

#endif
