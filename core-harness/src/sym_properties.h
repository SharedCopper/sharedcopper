/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the symbol editor's edits of a symbol as a whole, one step per call: Symbol Properties
 * (DIALOG_LIB_SYMBOL_PROPERTIES), Update Symbol Fields (DIALOG_UPDATE_SYMBOL_FIELDS), Flatten Symbol
 * (SYMBOL_EDITOR_CONTROL::FlattenSymbol()) and the Symbol Checker (symbol_checker.cpp).
 *
 * The page's dialog sends back only what was changed in it, so what somebody else changed meanwhile stays.
 */

#ifndef SHAREDCOPPER_SYM_PROPERTIES_H
#define SHAREDCOPPER_SYM_PROPERTIES_H

#include <string>

namespace SHAREDCOPPER
{
/// @a aJson: {"op": ..., "kiid" (the symbol), and its own keys}. Replies {"ok": true, ...} or {"ok": false, "error",
/// "at"? (the key it is about)}; a step that changes the symbol has its "ops".
///
///  "get": {
///      "name", "parent": {"kiid", "name"} or null (a base symbol), "parents": [{"kiid", "name"}] (it could derive from),
///      "fields": [{"kiid", "name", "text", "visible", "nameShown", "mandatory", "inheritedFrom" ("" or a symbol's name:
///                 the row shows that symbol's field, and this one has none)}],
///      "keywords", "keywordsFrom": {"name", "text"} or null (what it inherits while its own are empty),
///      "filters": [..], "filtersFrom" ("" or the symbol they are inherited from),
///      "units", "unitNames": {"<unit>": name}, "interchangeable",
///      "bodyStyles": "single" | "demorgan" | "custom", "bodyStyleNames": [..],
///      "power": "" | "global" | "local",
///      "excludeFromSim", "excludeFromBOM", "excludeFromBoard", "excludeFromPosFiles",
///      "showPinNumbers", "showPinNames", "pinNamesInside", "pinNameOffset" (nm),
///      "duplicatePinsAreJumpers", "jumperGroups": ["1, 2"],
///      "pins": [{"number", "name", "unit"}] (as the pin maps list them),
///      "pinMaps": [{"name", "footprint", "pads": {"<pin>": pad}}], "pinMapsFrom" ("" or the symbol they are inherited
///                 from),
///      "embedded": {"embedded_fonts", "files": {"<name>": {"type", "checksum", "size"}}}}
///
///  "set" {"changes": {any of "name", "parent" (a KIID), "keywords", "filters", "units", "unitNames", "interchangeable",
///         "bodyStyles", "bodyStyleNames", "power", the flags, "pinNameOffset", "jumperGroups" and "pinMaps", as above;
///         "fields": {"set": [{"kiid" or "inherited" (a name), "name"?, "text"?, "visible"?, "nameShown"?}],
///                    "add": [{"name", "text", "visible"?, "nameShown"?}], "remove": [KIIDs],
///                    "order": [names of the fields that aren't KiCad's own]},
///         "embedded": {"fonts"?: bool, "add"?: [{"name", "data" (base64)}], "remove"?: [names]}}}
///
///  "file" {"name"}: an embedded file's "data" (base64)
///
///  "inherited": the "fields" [{"name", "mandatory"}] Update Symbol Fields can take from the parent
///  "update" {"fields": [names], "removeExtra", "text", "emptyText", "visibility", "effects", "positions"}
///
///  "flatten": a derived symbol made a base symbol, with its parent's pins, graphics and what it inherits
///
///  "check" {"grid" (nm)}: "messages": [{"info": bool, "text"}], in KiCad's words
std::string SymProperties( int aLib, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
