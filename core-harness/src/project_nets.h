/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the board's net names following the schematic's. KiCad names a net without a label after one of its
 * pins ("Net-(D10-K)"), so an edit that swaps pins or gives a part another reference renames nets on the schematic;
 * on the board the same copper then needs the new names.
 */

#ifndef SHAREDCOPPER_PROJECT_NETS_H
#define SHAREDCOPPER_PROJECT_NETS_H

#include <footprint.h>
#include <kiid.h>

#include <nlohmann/json.hpp>

#include <map>
#include <string>
#include <utility>
#include <vector>

namespace SHAREDCOPPER
{
/// A pad: its part's reference and its number.
using PAD_ID = std::pair<wxString, wxString>;

/// What the schematic says of a part: the symbol its footprint belongs to (its first unit's), the pins of its units, and
/// the sheet and symbols of all of them.
struct SCH_PART
{
    KIID_PATH                            path;
    std::vector<FOOTPRINT::FP_UNIT_INFO> units;
    KIID_PATH                            sheet;
    std::vector<KIID>                    symbols;
};

/// The schematic's net at every pad, as Update PCB from Schematic would set it. Throws std::runtime_error if the
/// schematic has no netlist (@a aNotAnnotated: the message if symbols are not annotated). @a aParts: its parts by
/// reference, likewise.
std::map<PAD_ID, wxString> SchematicPadNets( int aSch, const wxString& aNotAnnotated,
                                             std::map<wxString, SCH_PART>* aParts = nullptr );

/// How each net's name changed: a net is what its pads are joined to, so the two sides must pair up one to one.
/// @a aCameFrom: the pad each pad has its net from, if another. Throws std::runtime_error if any connection differs.
std::map<wxString, wxString> RenamedNets( const std::map<PAD_ID, wxString>& aBefore,
                                          const std::map<PAD_ID, wxString>& aAfter,
                                          const std::map<PAD_ID, PAD_ID>&   aCameFrom );

/// Give the board's nets their new names, and the footprints that agreed with the schematic about their part (@a aWas)
/// what it says now (@a aIs): one op group. @a aNotes: a net whose class changes with its name. Throws
/// std::runtime_error, with the board as it was, if it has another net of a new name.
nlohmann::json RenameBoardNets( int aBoard, const std::map<wxString, wxString>& aNames,
                                const std::map<wxString, SCH_PART>& aWas, const std::map<wxString, SCH_PART>& aIs,
                                const wxString& aMessage, nlohmann::json& aNotes );

/// Take back an op group that only this copy of the schematic has.
void SchTakeBack( int aSch, const nlohmann::json& aOps );
} // namespace SHAREDCOPPER

#endif
