/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's microvia stacks: KiCad's PCB_VIA_STACK generator, one microvia per layer step, on top of each
 * other (stacked) or a pitch apart and joined by short tracks (staggered). The Place Microvia Stack tool is
 * pcb_drawing.h's "viaStack" (KiCad patch 0205), which takes one of the presets of Board Setup's Microvia Stacks page, or
 * asks for the settings (its "dialog", kind "viaStack") when the board has none. Here: DIALOG_MICROVIA_STACK's controls as
 * JSON, that dialog on a placed stack (PCB_VIA_STACK::ShowPropertiesDialog()), and GENERATOR_TOOL's Create Stack from
 * Selection.
 *
 * The dialog: {"ok", "kind": "viaStack", "title", "preset" (the preset the stack was placed from, or ""), "netclassVia":
 * [size, drill] (what the net class gives, nm), "controls": {"startLayer", "endLayer" (layer ids), "staggered",
 * "useNetclass", "viaSize", "viaDrill" (nm), "filled", "capped", "pitch" (nm)}}. Every control is optional on input.
 */

#ifndef SHAREDCOPPER_VIA_STACK_H
#define SHAREDCOPPER_VIA_STACK_H

#include <nlohmann/json_fwd.hpp>

#include <string>

class BOARD;
class PCB_VIA_STACK;

namespace SHAREDCOPPER
{
/// The dialog of @a aStack.
nlohmann::json ViaStackDialogOf( BOARD* aBoard, const PCB_VIA_STACK* aStack );

/// TransferDataFromWindow() with @a aControls onto @a aStack; "" or the error the dialog shows (nothing changed).
std::string ViaStackDialogApply( BOARD* aBoard, PCB_VIA_STACK* aStack, const nlohmann::json& aControls );

/// What the tool places: {"preset" (the current one's index), "presets": [{"name", "from", "to" (layer names),
/// "staggered", "available" (its layers are on this board)}]}.
nlohmann::json ViaStackPresets( BOARD* aBoard );

/// The dialog of the microvia stack {"kiid"} (or of a via or track of it).
std::string BoardViaStackProperties( int aBoard, const std::string& aJson );

/// {"kiid", "controls"}: the dialog's OK on a placed stack, rebuilt, as one commit: {"ok", "ops"} or {"ok": false,
/// "error"} (nothing changes).
std::string BoardSetViaStackProperties( int aBoard, const std::string& aJson );

/// pcbnew's Create Stack from Selection on {"kiids"} (microvias and tracks): {"ok", "ops", "kiid" (the stack)}, or why
/// they make none.
std::string BoardCreateViaStack( int aBoard, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
