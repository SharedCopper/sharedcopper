/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the symbol editor's tools on a library document's symbol (sym_library.h), in its viewer
 * (sym_viewer.h): eeschema's SCH_SELECTION_TOOL, SYMBOL_EDITOR_MOVE_TOOL, SYMBOL_EDITOR_EDIT_TOOL and
 * SYMBOL_EDITOR_PIN_TOOL, one UI event at a time, as sch_selection.h has the schematic's. SYMBOL_EDIT_HOST
 * (KiCad patches 0144 and 0145) stands in for SYMBOL_EDIT_FRAME.
 *
 * They act on the symbol, unit and body style shown. Points and lengths are nm; modifier bits as sch_selection.h.
 * An edit's ops are what it changed in the symbol (SYM_LIB_EDIT), whatever way the KiCad tool makes it.
 *
 * A change from elsewhere ends a move (the items go back first) and keeps the selection, by KIID.
 */

#ifndef SHAREDCOPPER_SYM_TOOLS_H
#define SHAREDCOPPER_SYM_TOOLS_H

#include <string>

namespace KIGFX
{
class VIEW;
}

namespace SHAREDCOPPER
{
/// One UI event, @a aJson: {"op": ..., and its own keys}. Every reply has "ok", and SchSelectionReply()'s keys.
///
/// Selecting, as sch_selection.h's calls of these names: "configure" {"dragAction"?, "filter"?, "syncPins"? (KiCad's
/// Synchronized Pins Mode, on by default; it does something only where the units are interchangeable)}: also replies
/// "dragAction", "filter", "syncPins" (the setting), "syncable" (the symbol shown has interchangeable units), and
/// "synchronized" (both);
/// "click" | "disambiguate" | "double" ("action": "properties", on an item) | "dragStart" {"x", "y", "mods"}; "choose" {"x", "y", "mods", "kind", "choice",
/// "more"}; "areaMove" | "areaEnd" {"x", "y"}; "cancel"; "set" {"kiids"}; "get".
///
/// Moving: "moveBegin" {"x", "y", "choice"?, "more"?}, "moveTo" {"x", "y", "snap"}, "moveEnd" {"anyway"?}, "moveCancel".
/// "moveEnd" replies "ops"; or not "ok" and KiCad's "question" (a pin dropped on another unit's): the move goes on, until
/// "moveEnd" with "anyway" or "moveCancel".
///
/// Editing the selection, or the item under ("x", "y"); each replies "ops", and "message" where KiCad refuses:
/// "rotate" {"clockwise"}, "mirror" {"vertical"} (both also turn the items of a move, or a new pin, on their way);
/// "swap", "delete", "align", "stack" (KiCad's Convert Stacked Pins), "unstack" (Explode Stacked Pin),
/// "push" {"what": "length" | "nameSize" | "numberSize"} (one pin's, to all pins), "repeat" (KiCad's Repeat Last Item:
/// the pin placed last, again with the next number).
///
/// Properties: "properties" {"kiid"}: SchPropertiesOf()'s, and "pin" for one; "setProperties" {"kiid", "values"}: "ops".
/// "pin" {"kiid"}: {"pin": {"kiid", "name", "number", "nameSize", "numberSize", "x", "y", "length", "orientation", "type",
/// "shape" (indices into "choices"), "allUnits", "allBodyStyles", "visible", "alternates": [{"name", "type", "shape"}]},
/// "choices": {"orientations", "types", "shapes": labels}, "units", "bodyStyles" (how many), "synchronized"}.
/// "setPin" {"kiid", "values": some of "pin"'s keys}: "ops", as the Pin Properties dialog sets them.
///
/// A new pin: "newPin" {"x", "y"}: as "pin", with KiCad's values for a new one (the last pin's); "placeBegin" {"x", "y",
/// "values"} puts it on the pointer, "placeTo" {"x", "y", "snap"} moves it, "placeEnd" {"anyway"?} leaves it there
/// ("ops", "kiid"; or "question", as "moveEnd"), and "placeCancel" drops it.
std::string SymTool( int aLib, const std::string& aJson );

// For the viewer (sch_viewer.cpp):

/// A viewer of the library came, or is about to go
void SymToolsViewAttached( int aLib, KIGFX::VIEW* aView );
void SymToolsViewDetached( int aLib );

/// Another symbol, unit or body style is about to be shown: what is on the way ends, and nothing is selected.
void SymToolsLeave( int aLib );

/// The view was emptied and filled again: the tools put their own things back.
void SymToolsRedrawn( int aLib );

/// SymViewerSuspend() and SymViewerResume(): the symbols may be changed in between.
void SymToolsSuspend( int aLib );
void SymToolsResume( int aLib );
} // namespace SHAREDCOPPER

#endif
