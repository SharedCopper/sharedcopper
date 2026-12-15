/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Find (DIALOG_FIND) without a frame (M11 f2).
 *
 * The hit list is DIALOG_FIND::search()'s on the live board: footprints (reference, value, other texts and
 * fields), board texts and zones (with "other text items"), DRC markers, then nets, each tested with the
 * item's own Matches() on EDA_SEARCH_DATA built from the dialog's options. Nets are the ones board items
 * use (the board file keeps no other), so every copy of a board lists the same hits. The page steps
 * through the list as Find Next / Find Previous do; showing a hit is PCB_SELECTION_TOOL::FindItem's
 * selection (a net: all its items), which is the page's own: nothing here makes an op.
 *
 * Options (JSON): {"find", "matchCase", "words" (Whole words only), "wildcards", "references", "values",
 * "texts" (other text items), "markers", "nets", "hiddenFields" (Include hidden fields)}; the five
 * "Search ..." options default to true as the dialog's.
 */

#ifndef SHAREDCOPPER_PCB_FIND_H
#define SHAREDCOPPER_PCB_FIND_H

#include <string>

namespace SHAREDCOPPER
{
/// Every hit, in the dialog's order: {"ok", "hits": [{"kind": "footprint"|"text"|"zone"|"marker"|"net",
/// "kiid" (not for a net), "net" (a net's name), "text" (KiCad's description of the item), "x", "y" (where
/// FindItem centres the view, nm), "bbox" ([x, y, w, h] nm)}]}.
std::string PcbFind( int aBoard, const std::string& aJson );

/// FindItem on one hit of PcbFind(): {"kiid"} selects the item, {"net"} all items on the net (several
/// names: all of them, as the net inspector's Select All Items on Net). The selection's reply (selection.h)
/// with "x", "y" and "bbox" of what was found; {"ok": false, "error"} for a hit that is gone.
std::string PcbFindShow( int aBoard, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
