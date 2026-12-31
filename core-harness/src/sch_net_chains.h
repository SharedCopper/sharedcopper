/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a schematic's net chains, nets joined through parts such as a series resistor (eeschema's Create Net
 * Chain dialog, and its context menu's Net Chain). The chains themselves are Schematic Setup's "net-chains" page
 * (sch_setup.h): making one and moving its ends are changes of that page. Taking a net out blocks the parts that join it
 * to the rest, as eeschema does: an edit of those symbols.
 */

#ifndef SHAREDCOPPER_SCH_NET_CHAINS_H
#define SHAREDCOPPER_SCH_NET_CHAINS_H

#include <string>

#include <nlohmann/json_fwd.hpp>

class SCH_NETCHAIN;
class SCH_SELECTION;
class SCHEMATIC;

namespace SHAREDCOPPER
{
/// The chains there are, and the ones that could be made (DIALOG_CREATE_NET_CHAIN's list, by their ends):
/// {"from"?, "to"?: a part ("R1") or one of its pins ("R1.2"), "net"?} narrows it to the ones at that part, between the two,
/// or with that net. "all": every potential chain, also the ones a chain has taken (tests).
/// {"ok", "chains": [{"name", "from": [reference, pin], "to", "nets": how many, "color"?}],
///  "potentials": [{"name": a suggestion, "from", "to", "nets": [names], "count": with the unnamed ones, "manual"?}],
///  "problem"?: why there is nothing between the two}. "manual": no part joins the two pins; the chain can be made anyway.
std::string SchNetChains( int aSch, const std::string& aJson );

/// Make one of them: {"name", "from", "to", "manual"?} -> {"ok", "ops", "state"} (a net-chains op).
std::string SchNetChainCreate( int aSch, const std::string& aJson );

/// The selected item's net out of its chain (SCH_EDITOR_CONTROL::RemoveFromNetChain()): the parts that join it block. KiCad
/// leaves the chain's nets and ends as they were; here it loses the net, and goes with fewer than two left.
/// {"ok", "ops", "count": the parts, "left": whether there is still a chain}.
std::string SchNetChainTake( int aSch );

/// The selected pin becomes an end of its chain, @a aEnd 0 or 1 (ReplaceTerminalPin()). {"ok", "ops"}.
std::string SchNetChainEnd( int aSch, int aEnd );

/// What the Net Chain menu offers for a selection (null: nothing): {"chain": the one the item's net is in, or "", "take":
/// its net can be taken out, "end": a pin that can become one of its ends, "from"?, "to"?, "net"?: what SchNetChains() is
/// to look for}.
nlohmann::json SchNetChainOffer( SCHEMATIC& aSch, const SCH_SELECTION& aSelection );

/// The chain a request names: {"chain": name} or {"from", "to"} (a potential one); null: none.
const SCH_NETCHAIN* SchNetChainOf( SCHEMATIC& aSch, const nlohmann::json& aRequest );
} // namespace SHAREDCOPPER

#endif
