/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper pin swaps on a project's board and schematic together (plans/autoroute.md "Pin swaps"): what the
 * schematic's "Swap" fields let a router trade on the board, and the schematic following what the router traded.
 */

#ifndef SHAREDCOPPER_PROJECT_SWAP_H
#define SHAREDCOPPER_PROJECT_SWAP_H

#include <string>

namespace SHAREDCOPPER
{
/// The swaps a router may make: {"ok": true, "swaps" (autoroute_swap.h), "notes": [text] (parts left out, and why)},
/// or {"ok": false, "error", "errors": [text]} if a tag is wrong or the schematic has no netlist. A part is left out
/// where the board's nets are not the schematic's at those pins: a swap could not be told from the difference.
/// @a aSwapsJson: a list of swaps to look at instead of the fields', for chips whose pins are planned (the page knows
/// what those can do), or empty.
std::string ProjectSwaps( int aBoard, int aSch, const std::string& aSwapsJson );

/// After a router's swaps are on the board (@a aRequestJson: {"swapped" (autoroute_swap.h AutorouteSwapped()),
/// "ops": the board's op group that made them}): the schematic's pins or units swapped the same way, and the board's
/// nets given the names the schematic has for them now (KiCad names a net without a label after one of its pins).
/// Checked before it stands: every pin on the schematic has the connections it had, but for the swaps.
/// {"ok": true, "ops": the board's group with the new names in it, "schOps": the schematic's, "notes": [text]}, or
/// {"ok": false, "error"} with the schematic as it was (taking the board's ops back is the caller's).
std::string ProjectFollowSwaps( int aBoard, int aSch, const std::string& aRequestJson );
} // namespace SHAREDCOPPER

#endif
