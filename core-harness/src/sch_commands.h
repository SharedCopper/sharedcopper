/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the commands of the schematic's menus that act at once on the selection (or on the item under the
 * pointer): align, justify, change a text's type, lock, table rows and columns, select a connection, repeat the last
 * item, and what goes to the clipboard as text. Each is eeschema's own handler (SCH_ALIGN_TOOL, SCH_EDIT_TOOL,
 * SCH_EDIT_TABLE_TOOL, SCH_SELECTION_TOOL; KiCad patch 0175) run without its frame, except Repeat, whose handler is the
 * frame's.
 */

#ifndef SHAREDCOPPER_SCH_COMMANDS_H
#define SHAREDCOPPER_SCH_COMMANDS_H

#include <nlohmann/json_fwd.hpp>

#include <string>

namespace SHAREDCOPPER
{
/// Run a command. @a aJson: {"command", "x", "y" (nm: the pointer)}, with "command" one of
///   "alignLeft", "alignCenterX", "alignRight", "alignTop", "alignCenterY", "alignBottom" (to the locked item, the one
///   under the pointer, or else the outermost), "alignToGrid"; "justifyLeft", "justifyCenter", "justifyRight";
///   "autoplaceFields"; "toLabel", "toGlobalLabel", "toHierLabel", "toDirectiveLabel", "toText", "toTextBox";
///   "increment", "decrement" (the last number in a label or text); "lock", "unlock";
///   "placeSheetPins" (the pins a sheet lacks for its hierarchical labels), "cleanupSheetPins" (removes those without one);
///   "addRowAbove", "addRowBelow", "addColBefore", "addColAfter", "deleteRows", "deleteColumns", "mergeCells",
///   "unmergeCells" (of the selected table cells);
///   "selectConnection" (again: further along it), "selectRows", "selectColumns", "selectTable", "selectAll",
///   "unselectAll"; "copyAsText", "exportTableCsv": "text" in the reply;
///   "repeat": the last item drawn or placed once more, a label's number one higher. A symbol is to follow the pointer:
///   the reply is {"follow": true}, and "repeatSymbol" starts that move (as SchClipboardPaste()).
///   "netPatterns": "patterns" in the reply, which take the selection's nets into a net class; "datasheet": the "link"
///   (sch_links.h) of the symbol selected or under the pointer; "linkFile" {"name"}: the "file" a link names.
/// The reply: the selection (sch_selection.h), "ops", and "message" where eeschema says why it did nothing.
std::string SchCommand( int aSch, const std::string& aJson );

/// Into @a aActions, for the selection: "commands": the ones that would do something, with "break" and "slice"
/// (SchMoveBegin()), "placeSheetPin" (sch_drawing.h's tool), and "assignNetClass" ("netPatterns"); "justify": "left" |
/// "center" | "right" | "" (mixed, or nothing to justify); "cells": how many "rows" and "cols" the selected cells span;
/// "unfold": a bus's members, [{"net", "label"} | {"label", "members": [...]}]; "links": what one item leads to;
/// "datasheet": whether one symbol has any.
void SchCommandsOffered( int aSch, nlohmann::json& aActions );

/// The tools were made: what they push, and what they keep for "repeat", comes here.
void SchCommandsAttach( int aSch );

/// The schematic goes: forget what was to be repeated.
void SchCommandsForget( int aSch );
} // namespace SHAREDCOPPER

#endif
