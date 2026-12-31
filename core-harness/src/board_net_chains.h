/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a board's net chains, nets joined through parts such as a series resistor. They come from the schematic
 * (Update PCB from Schematic, sch_net_chains.h). One piece, "board-net-chains" (board_setup.h), so that an update's
 * reach every copy: {"chains": {"<name>": {"nets": [names], "pads"?: [the uuids of the pads at its ends],
 * "net_class"?}}}. The nets and pads are in the board file, the net classes in the project file (net_chain_netclasses).
 */

#ifndef SHAREDCOPPER_BOARD_NET_CHAINS_H
#define SHAREDCOPPER_BOARD_NET_CHAINS_H

#include <string>
#include <vector>

#include <nlohmann/json_fwd.hpp>

class BOARD;
class KIID;
class wxString;

namespace SHAREDCOPPER
{
inline constexpr const char* BOARD_NET_CHAINS_KIID = "board-net-chains";

nlohmann::json BoardNetChainsJson( BOARD& aBoard );

/// Set what @a aState has; whether anything changed.
bool        BoardNetChainsSet( BOARD& aBoard, const nlohmann::json& aState );

/// The pads at the ends of a chain, its first and its other one, that the board has.
std::vector<KIID> NetChainEnds( const BOARD& aBoard, const wxString& aChain );

/// pcbnew's Set Terminal Pad: the pad @a aKiid becomes its net chain's first end (0) or its other one (1). The ops.
std::string BoardNetChainEnd( int aBoard, const std::string& aKiid, int aEnd );

std::string BoardNetChainsCheck( const nlohmann::json& aState, std::string* aInvalid );
} // namespace SHAREDCOPPER

#endif
