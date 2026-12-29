/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: eeschema's properties of a schematic item for the page's inspector, the way KiCad's
 * Properties panel (PROPERTIES_PANEL) lists them: KiCad's property system (PROPERTY_MANAGER) for the
 * item's type, plus a symbol's or sheet's fields. They replace the editor's properties dialogs,
 * which the headless core leaves out (KiCad patch 0049). Changes are commits (sch_collab.h's
 * SchEditSetProps for properties, SchEditSetField for fields): one op group each.
 */

#ifndef SHAREDCOPPER_SCH_PROPERTIES_H
#define SHAREDCOPPER_SCH_PROPERTIES_H

#include <string>

#include <nlohmann/json_fwd.hpp>

class SCH_ITEM;

namespace SHAREDCOPPER
{
/// {"class", "description", "properties"} of an item, on a sheet or in a library's symbol (as SchItemProperties()).
nlohmann::json SchPropertiesOf( SCH_ITEM* aItem, bool aInLibrary = false );

/// Set properties by KiCad's names: {"<name>": value}. What went wrong (the item may have changed by then), or "".
std::string SchSetProperties( SCH_ITEM* aItem, const nlohmann::json& aValues );

/// {"ok", "kiid", "class", "description", "properties": [{"name", "group", "type": "string"|"int"|
/// "double"|"bool"|"enum"|"distance"|"angle", "value" (distances in nm), "writeable", "choices"?:
/// [{"label", "value"}]}], "fields"?: [{"name", "text", "visible", "mandatory"}], "symbol"?: {"lib", "name",
/// "filters": [footprint filters], "pins": how many it has}} of an item on the sheet shown (a top-level item, or a
/// symbol's or sheet's field or pin, or a sheet pin).
std::string SchItemProperties( int aSch, const std::string& aKiid );

/// Set a field of a symbol or sheet (@a aKiid the symbol or sheet): {"name", "text"?, "visible"?}; a
/// field the item does not have is added (a user field), as the properties dialogs add one. The ops.
std::string SchEditSetField( int aSch, const std::string& aKiid, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
