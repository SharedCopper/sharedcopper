/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the pieces of a schematic's project file (.kicad_pro) that are collaborative items of its
 * document. Each is one pseudo item, always there, set as a whole: its KIID is a name (not a UUID),
 * its type KiCad's settings' name, its parent the project file, its state the base64 of the piece's JSON
 * as KiCad stores it. Changing one is a `modify` (undo, redo and merge as any modify); the schematic's
 * save carries the project file KiCad's PROJECT_FILE writes. Schematic Setup's pages are here too
 * (sch_setup.h): their ops carry `props` (the JSON pointers that changed) and `complete`, so a `props`
 * op (the server's per-property merge, undo) sets only those values.
 */

#ifndef SHAREDCOPPER_SCH_PROJECT_ITEMS_H
#define SHAREDCOPPER_SCH_PROJECT_ITEMS_H

#include <functional>
#include <string>
#include <vector>

class SCHEMATIC;

namespace SHAREDCOPPER
{
struct SCH_PROJECT_ITEM
{
    const char* kiid;   ///< e.g. "erc-exclusions"
    const char* type;   ///< e.g. "ERC_EXCLUSIONS"
    std::function<std::string( SCHEMATIC& aSch )>                                         state;
    std::function<bool( SCHEMATIC& aSch, const std::string& aState, std::string* aError )> setState;
    bool mergeable = false; ///< its state is a JSON object whose values merge one by one (props)
};

/// Every project item: the ERC exclusions (sch_erc.h), the BOM presets (sch_fields_table.h), the variants
/// (sch_symbol_edits.h) and Schematic Setup's pages (sch_setup.h, the annotation options among them).
const std::vector<SCH_PROJECT_ITEM>& SchProjectItems();

/// The project item with this KIID, or nullptr.
const SCH_PROJECT_ITEM* SchProjectItem( const std::string& aKiid );
} // namespace SHAREDCOPPER

#endif
