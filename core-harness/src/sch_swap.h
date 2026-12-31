/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper pin swaps on the schematic (plans/autoroute.md "Pin swaps"): what the symbols' "Swap" fields
 * (swap_tags.h) allow, by pad number, and the schematic's own change once nets have moved between pads.
 *
 * KiCad's Update Schematic from PCB swaps two pins that trade nets, and only with eeschema's "allow unconstrained
 * pin swaps" on; three pins that trade in a ring become label changes, which can rename another part's net. Here a
 * pin takes the place on the symbol of the pin whose net it got (KiCad's SwapPinGeometry(), as eeschema's Swap Pins),
 * and an alike unit takes the other's number (as its unit swaps do), so no wire or label changes.
 *
 * Compiled against eeschema's headers only.
 */

#ifndef SHAREDCOPPER_SCH_SWAP_H
#define SHAREDCOPPER_SCH_SWAP_H

#include <nlohmann/json_fwd.hpp>
#include <wx/string.h>

#include <functional>

class SCH_SHEET_PATH;
class SCH_SYMBOL;

namespace SHAREDCOPPER
{
/// What else changes on a part in the same step: @a edit on each of its placed units, after its pins moved.
struct SCH_PART_EDIT
{
    wxString                                                  part;
    wxString                                                  message; ///< the step's name for Undo
    std::function<void( SCH_SYMBOL&, const SCH_SHEET_PATH& )> edit;
};

/// What the tags allow: {"swaps": [{"name", "part", "kind": "pins" | "units", "units": [[pad number, ...], ...]}],
/// "errors": [text] (tags that are wrong), "notes": [text] (tags that cannot be used here, and why)}. Units of one
/// swap have their pads in matching order; with kind "pins" each is one pad.
nlohmann::json SchSwapTags( int aSch );

/// Follow nets that moved between pads: @a aSwapped is [{"part", "kind", "moves": [{"from": [pads], "to": [pads]}]}],
/// each swap's moves a permutation (what was at "from" is at "to" now), all at once. One op group on the schematic:
/// {"ok": true, "ops"}, or {"ok": false, "error"} with nothing changed.
nlohmann::json SchFollowSwaps( int aSch, const nlohmann::json& aSwapped, const SCH_PART_EDIT* aEdit = nullptr );
} // namespace SHAREDCOPPER

#endif
