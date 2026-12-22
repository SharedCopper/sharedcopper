/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the footprint editor's dialogs about the footprint shown: Footprint Properties
 * (DIALOG_FOOTPRINT_PROPERTIES_FP_EDITOR with PANEL_FP_PROPERTIES_3D_MODEL), the Footprint Checker
 * (DIALOG_FOOTPRINT_CHECKER) and Cleanup Graphics (DIALOG_CLEANUP_GRAPHICS).
 *
 * Other people may change the footprint while a dialog is open, so the page sends only what was changed in it, as for
 * symbols (sym_properties.h).
 */

#ifndef SHAREDCOPPER_FP_PROPERTIES_H
#define SHAREDCOPPER_FP_PROPERTIES_H

#include <string>

namespace SHAREDCOPPER
{
/// One step, @a aJson: {"op": ..., "kiid": the footprint's, and its own keys}. A refusal is {"ok": false, "error", "at"?
/// (the change's key)}. Lengths are in nm, angles in degrees; a clearance is null for the board's own.
///
///  "get": {"ok", "name", "description", "keywords", "height", "fields": [{"kiid", "name", "mandatory", "text",
///      "visible", "width", "height", "thickness", "italic", "layer", "angle", "upright", "x", "y", "knockout",
///      "mirrored"}], "type": "tht" | "smd" | "", "boardOnly", "excludeFromPosFiles", "excludeFromBOM",
///      "excludeFromSim", "dnp", "clearance", "solderMaskMargin", "solderPasteMargin", "solderPasteRatio" (percent),
///      "zoneConnection": "inherited" | "full" | "thermal" | "none", "allowMissingCourtyard",
///      "allowSolderMaskBridges", "netTieGroups": ["1, 2"], "duplicatePadsAreJumpers", "jumperGroups": ["1, 2"],
///      "pads": [numbers], "privateLayers": [ids], "stackup": null | {"copper" (how many layers), "user": [ids]},
///      "usedStackup" (what a stackup of its own starts with), "models": [{"file", "show", "opacity", "offset" (mm),
///      "scale", "rotation": [x, y, z]}], "body": null | {"height", "standoff", "layer" (the outline's source: "auto",
///      "courtyard", "fab", "silkscreen" or "pads"), "color" ("" for the material's), "material": "plastic" | "matte" |
///      "metal" | "copper", "show", "offset" (mm), "scale", "rotation"}, "embedded" (EmbeddedView()), "layers",
///      "userLayers": [{"id", "name"}]}
///  "set" {"changes"}: any of those keys but "pads", "usedStackup" and the last two. The lists are whole lists, but
///      for "fields": [{"kiid", and what changed}], one with no "kiid" being new, and "removedFields": [KIIDs].
///      "embedded": {"fonts"?, "remove"?: [names], "add"?: [{"name", "data" (base64)}]}. {"ok", "ops"}: one edit.
///  "newField" {"layer" (the active one), "count" (of the fields)}: {"ok", "field"}: as KiCad's dialog adds one
///  "file" {"name"}: {"ok", "data" (base64)}: an embedded file
///  "check": {"ok", "violations": [{"severity": "error" | "warning", "code", "title", "description", "x", "y",
///      "items": [{"kiid", "description"}]}]}
///  "cleanup" {"dryRun", "rectangles", "redundant", "pads"}: {"ok", "ops", "items": [{"code": "null_graphic" |
///      "duplicate_graphic" | "lines_to_rect" | "merge_pad", "text", "kiids"}]}
std::string FpProperties( int aLib, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
