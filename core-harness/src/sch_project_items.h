/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb: the pieces of a schematic's project file (.kicad_pro) that are collaborative items of its
 * document. Each is one pseudo item, always there, set as a whole: its KIID is a name (not a UUID),
 * its type KiCad's settings' name, its parent the project file, its state the base64 of the piece's JSON
 * as KiCad stores it. Changing one is a `modify` (undo, redo and merge as any modify); the schematic's
 * save carries the project file KiCad's PROJECT_FILE writes. Schematic Setup's settings join this list.
 */

#ifndef KICADWEB_SCH_PROJECT_ITEMS_H
#define KICADWEB_SCH_PROJECT_ITEMS_H

#include <string>
#include <vector>

class SCHEMATIC;

namespace KICADWEB
{
struct SCH_PROJECT_ITEM
{
    const char* kiid;   ///< e.g. "erc-exclusions"
    const char* type;   ///< e.g. "ERC_EXCLUSIONS"
    std::string ( *state )( SCHEMATIC& aSch );
    bool ( *setState )( SCHEMATIC& aSch, const std::string& aState, std::string* aError );
};

/// Every project item: the ERC exclusions (sch_erc.h) and the BOM presets (sch_fields_table.h).
const std::vector<SCH_PROJECT_ITEM>& SchProjectItems();

/// The project item with this KIID, or nullptr.
const SCH_PROJECT_ITEM* SchProjectItem( const std::string& aKiid );
} // namespace KICADWEB

#endif
