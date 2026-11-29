/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * KiCadWeb: pcbnew's Properties panel (PCB_PROPERTIES_PANEL over PROPERTIES_PANEL) for the page's
 * inspector (M11 d): KiCad's property system (PROPERTY_MANAGER) over one or many items, the
 * properties they all have, each with its common value or "mixed", and one commit that sets them on
 * every item. Board items: footprints, their pads, fields and texts, tracks, vias, zones, drawings.
 */

#ifndef KICADWEB_ITEM_PROPERTIES_H
#define KICADWEB_ITEM_PROPERTIES_H

#include <string>

namespace KICADWEB
{
/// {"ok", "description", "count", "properties": [{"name", "group", "type": "string"|"bool"|"int"|
/// "double"|"distance"|"area"|"angle"|"ratio"|"time"|"color"|"enum", "value" (nm, degrees; left out
/// when the items differ), "mixed"?, "optional"? (an override: null when unset), "writeable",
/// "choices"?: [{"label", "value"}]}]} of the items @a aKiidsJson (an array) names.
std::string BoardItemProperties( int aBoard, const std::string& aKiidsJson );

/// Set properties ({"kiids": [...], "values": {"<name>": value}}; null clears an override) on every
/// item named, one commit: {"ok", "ops"}. A pad's position moves its footprint, as pcbnew's panel
/// does unless free pads are allowed.
std::string BoardSetItemProperties( int aBoard, const std::string& aJson );
} // namespace KICADWEB

#endif
