/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's Pad Properties dialog (DIALOG_PAD_PROPERTIES) and PAD_TOOL's copy, paste and push of pad
 * properties for the page (M11 d3). The dialog's controls are a request: what initValues() shows, and a set that runs
 * transferDataToPad(), padValuesOK() and TransferDataFromWindow() as one commit. Its window is not in the core.
 */

#ifndef SHAREDCOPPER_PAD_PROPERTIES_H
#define SHAREDCOPPER_PAD_PROPERTIES_H

#include <string>

namespace SHAREDCOPPER
{
/// What DIALOG_PAD_PROPERTIES shows for the pad @a aKiid names: {"ok", "controls": the dialog's controls (choices as
/// the dialog's selection indexes, lengths in nm, angles in degrees, ratios in percent as the dialog shows them, one
/// "layers" entry per edit layer of the padstack mode), "info": {"parent", "flipped", "editLayers" per padstack mode,
/// "copperChoices" per pad type, "typeDefaults" per pad type (the copper choice and technical layers a new type
/// gets), "techLayers", "nets", "legacyTeardrops", "ipcRatio" per edit layer}, "warnings"}.
std::string BoardPadProperties( int aBoard, const std::string& aKiid );

/// Set a pad from the dialog's controls ({"kiid", "controls"}; "controls.layers" holds the edit layers the person
/// visited, the first one F.Cu): {"ok", "ops", "errors", "warnings"}, refused when padValuesOK() has errors. With
/// "check": true nothing changes: the errors and warnings, and the controls as the dialog would show them after.
std::string BoardSetPadProperties( int aBoard, const std::string& aJson );

/// PAD_TOOL's pad actions: {"action": "copy", "kiid"}: {"ok", "buffer"} (Copy Pad Properties to Default: the pad's
/// settings as the tool's buffer pad keeps them, which the page holds); {"action": "paste", "kiids" (the selected
/// pads), "buffer"} (Paste Default Pad Properties to Selected) or {"action": "push", "kiid", "sameFootprints" (Change
/// Pads on Identical Footprints), "filters": {"shape", "size", "layers", "orientation", "type"} (each left out: on)}
/// (Push Pad Properties to Other Pads): one commit, {"ok", "ops", "count"}.
std::string BoardPadSettings( int aBoard, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
