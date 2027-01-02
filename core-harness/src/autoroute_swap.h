/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper autorouting, pin swaps on the board (plans/autoroute.md "Pin swaps"): the units of a part whose nets
 * a router may trade go out beside the design, and the session says which nets it moved, in Specctra's own words:
 *
 *   (was_is (pins U1-A3 U1-B4) ...)   the net that was at U1-A3 is at U1-B4 now; all moves happen at once
 *
 * KiCad's session reader reads was_is and leaves it out of the import, so it is read here.
 *
 * A swap is {"name", "part": <reference>, "kind": "pins" | "units", "units": [[pad number, ...], ...]}, the pads of
 * its units in matching order. Where the swaps come from: the schematic's tags (project_swap.h).
 *
 * A chip with a pin plan has one swap of single pads with "uses" beside them: what each net may be at, which only the
 * page and the router read (plans/pin-planner.md step 4). Its pads without a connection are free places.
 */

#ifndef SHAREDCOPPER_AUTOROUTE_SWAP_H
#define SHAREDCOPPER_AUTOROUTE_SWAP_H

#include <set>
#include <string>
#include <utility>
#include <vector>

#include <nlohmann/json_fwd.hpp>

class BOARD;
class PAD;

namespace SHAREDCOPPER
{
/// The only footprint with @a aPart as its reference, its pads by number. Throws std::runtime_error, saying why, if
/// there is not exactly one.
std::vector<PAD*> PadsOfPart( const BOARD* aBoard, const std::string& aPart );

/// The one pad of @a aPads numbered @a aNumber. Throws std::runtime_error if there is not exactly one.
PAD* OnlyPad( const std::vector<PAD*>& aPads, const std::string& aPart, const std::string& aNumber );

/// The pads in the swaps with "uses" of @a aSwaps that have only the net KiCad gives a pad that is connected to nothing.
/// A router would take it for a net, and the pad for one that is not free. Throws as AutorouteSwaps().
std::vector<PAD*> FreePads( const BOARD* aBoard, const nlohmann::json& aSwaps );

/// @a aSwaps as this board allows them: without the units that have a net of @a aLeftOut (codes), and without swaps
/// that then have fewer than two; each with "nets", its units' net names now. Throws std::runtime_error on a swap
/// the board does not have the pads of.
nlohmann::json AutorouteSwaps( const BOARD* aBoard, const nlohmann::json& aSwaps, const std::set<int>& aLeftOut );

/// Session @a aSes for KiCad's import, without its was_is: KiCad has no use for the list, and refuses the whole session
/// over a pin in quotes ("U 1-3", where its reader wants "U 1"-"3").
std::string SessionWithoutSwaps( const std::string& aSes );

/// What session @a aSes moved within @a aSwaps (AutorouteSwaps()' result at the export): [{"name", "part", "kind",
/// "moves": [{"from": [pads], "to": [pads], "nets": [names]}]}], each swap's moves a permutation of whole units.
/// @a aPads: every pad whose net changes, with its new net's code. Throws std::runtime_error, saying why, if the
/// session moved anything else, or the nets at these pads are not what they were at the export.
nlohmann::json AutorouteSwapped( const BOARD* aBoard, const std::string& aSes, const nlohmann::json& aSwaps,
                                 std::vector<std::pair<PAD*, int>>& aPads );
} // namespace SHAREDCOPPER

#endif
