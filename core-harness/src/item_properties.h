/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Properties panel (PCB_PROPERTIES_PANEL over PROPERTIES_PANEL) for the page's
 * inspector (M11 d): KiCad's property system (PROPERTY_MANAGER) over one or many items, the
 * properties they all have, each with its common value or "mixed", and one commit that sets them on
 * every item. Board items: footprints, their pads, fields and texts, tracks, vias, zones, drawings.
 */

#ifndef SHAREDCOPPER_ITEM_PROPERTIES_H
#define SHAREDCOPPER_ITEM_PROPERTIES_H

#include <string>

namespace SHAREDCOPPER
{
/// {"ok", "description", "count", "properties": [{"name", "group", "type": "string"|"bool"|"int"|
/// "double"|"distance"|"area"|"angle"|"ratio"|"time"|"color"|"enum", "value" (nm, degrees; left out
/// when the items differ), "mixed"?, "optional"? (an override: null when unset), "writeable",
/// "choices"?: [{"label", "value"}], "key"? (a field or custom property that can be renamed and
/// removed)}], "add": the groups with an add button ("Fields", "Custom Properties")} of the items
/// @a aKiidsJson (an array) names.
std::string BoardItemProperties( int aBoard, const std::string& aKiidsJson );

/// Set properties ({"kiids": [...], "values": {"<name>": value}}; null clears an override) on every
/// item named, one commit: {"ok", "ops"}. A pad's position moves its footprint, as pcbnew's panel
/// does unless free pads are allowed.
std::string BoardSetItemProperties( int aBoard, const std::string& aJson );

/// The panel's keys, one commit (PCB_PROPERTIES_PANEL): {"kiids", "action": "addField" (a hidden,
/// empty field on every footprint) | "addCustomProperty" (an empty one on every item) | "removeField" |
/// "removeCustomProperty" | "rename" (with "newName"), "name"}: {"ok", "ops"}. A new name must not be
/// one of the first item's properties.
std::string BoardItemPropertyKey( int aBoard, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
