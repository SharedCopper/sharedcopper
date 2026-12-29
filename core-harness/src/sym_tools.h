/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the symbol editor's tools on a library document's symbol (sym_library.h), in its viewer
 * (sym_viewer.h): eeschema's SCH_SELECTION_TOOL, SYMBOL_EDITOR_MOVE_TOOL, SYMBOL_EDITOR_EDIT_TOOL,
 * SYMBOL_EDITOR_PIN_TOOL, EE_GRAPHIC_TOOL and SCH_POINT_EDITOR, one UI event at a time, as sch_selection.h has the
 * schematic's. SYMBOL_EDIT_HOST (KiCad patches 0144, 0145 and 0148 to 0150) stands in for SYMBOL_EDIT_FRAME.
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
/// One UI event, @a aJson: {"op": ..., and its own keys}. Every reply has "ok", SchSelectionReply()'s keys, "tool" (the
/// drawing tool in use, or ""; with "drawing", "step" (how many points are placed), "needsText" and, for arcs, "arcMode") and, when what is selected has edit
/// points, "points": {"at": [[x, y]], "hovered", "dragging", "corners": {"add", "remove": KiCad would offer it here},
/// "arcEditMode"?}. (Not "moveTo", "placeTo" and "drawMotion", which only follow the pointer.)
///
/// Selecting, as sch_selection.h's calls of these names: "configure" {"dragAction"?, "filter"?, "editable"? (edit points
/// show; off by default), "grid"? (nm), "syncPins"? (KiCad's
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
/// ("ops", "kiid"; or "question", as "moveEnd"), and "placeCancel" drops it. "placeText" {"x", "y", "text"} puts a new text
/// on the pointer the same way.
///
/// Drawing (sym_drawing.cpp): "drawTool" {"tool": "rectangle" | "circle" | "ellipse" | "arc" | "ellipseArc" | "bezier" |
/// "lines" | "polygon" | "textBox" | "" (none), "mode"? (an arc's: "center" | "startEndMid" | "startEndCenter" | "tangent" |
/// "startDirEnd"), "x"?, "y"? (its first click)}, "drawMotion" {"x", "y", "mods"}, "drawClick" {"x", "y", "mods", "double"?},
/// "drawKey" {"key": "finish" | "back" (the last point) | "posture" (an arc the other way round) | "cycle" (the next arc
/// mode) | "mode", with "mode" | "cancel" (the shape, or without one the tool)}. A text box, once drawn, "needsText":
/// "drawText" {"text"}, or without a text to drop it. All but "drawTool" and "drawMotion" reply "ops".
///
/// Edit points: "pointMotion" | "pointDown" (on a hovered one) | "pointDrag" | "pointUp" ("ops") {"x", "y", "mods"},
/// "pointCancel"; "corner" {"what": "add" | "remove", "x", "y"}: "ops"; "arcEdit" {"mode": "center" | "endpoints" | "angle"}:
/// how an arc's points change it from now on.
///
/// "anchor" {"x", "y", "snap"?}: the symbol's origin goes there: "ops", and "at", the point (on the grid).
///
/// The clipboard, KiCad's text: "copy" | "cut" ("ops") the selection, or the item under ("x", "y"): "text"; "paste" {"text",
/// "x", "y"} and "duplicate" {"x", "y"} start a move of the new items.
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
