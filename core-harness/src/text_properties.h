/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: pcbnew's text dialogs (M11 c3): DIALOG_TEXT_PROPERTIES (a board text, a footprint's
 * text or field), DIALOG_TEXTBOX_PROPERTIES and DIALOG_TABLE_PROPERTIES with their controls as JSON.
 * What TransferDataToWindow() shows, and TransferDataFromWindow() onto the item: on an item of the
 * board as one commit (pcbnew's Properties..., E), or on the new item the drawing tool waits with
 * (pcb_drawing.h). The dialogs' windows are not in the core (plans/core-size.md).
 *
 * The dialog: {"ok", "kind": "text"|"textbox"|"table", "title" (pcbnew's), "layers": [{"id",
 * "name"}], "fonts": [...] (text, textbox), "lineStyles": [{"id", "label"}] (textbox, table),
 * "defaultLineWidth" (nm: what a border or separator checked on gets), "controls"} with, for a
 * text: {"text", "locked", "layer", "knockout", "font" (null: a font that is not found, kept),
 * "width", "height", "autoThickness", "thickness", "x", "y" (nm; a footprint item's are relative
 * to it), "orientation" (degrees), "bold", "italic", "hAlign": "left"|"center"|"right", "vAlign":
 * "top"|"center"|"bottom", "mirrored", "visible"? (fields), "keepUpright"? (footprint items)} and
 * "textLabel" ("Text", "Reference", "Value"), "multiLine", "relative", "status"? (the footprint
 * line); a text box: the text's but position, visibility and keep upright, and {"border",
 * "borderWidth", "borderStyle"}; a table: {"layer", "locked", "cells": [[text, ...], ...] (rows in
 * the dialog's order; a back layer's columns mirrored), "border", "headerBorder", "borderWidth",
 * "borderStyle", "rowSeparators", "colSeparators", "separatorsWidth", "separatorsStyle"} and
 * "covered": [[bool]] (cells a span covers: not edited), "colWidths", "rowHeights" (nm).
 */

#ifndef SHAREDCOPPER_TEXT_PROPERTIES_H
#define SHAREDCOPPER_TEXT_PROPERTIES_H

#include <nlohmann/json_fwd.hpp>

#include <string>

class BOARD;
class BOARD_ITEM;

namespace SHAREDCOPPER
{
/// The dialog of the text, field, text box or table {"kiid"} (a table cell's: its table's, as pcbnew's Edit
/// Table...).
std::string BoardTextProperties( int aBoard, const std::string& aJson );

/// {"kiid", "controls"}: TransferDataFromWindow() as one commit: {"ok", "ops", "warnings"?} or
/// {"ok": false, "error"} (what the dialog refuses: nothing changes).
std::string BoardSetTextProperties( int aBoard, const std::string& aJson );

/// The dialog of @a aItem (a PCB_TEXT, PCB_FIELD, PCB_TEXTBOX or PCB_TABLE), or null.
nlohmann::json TextDialogOf( BOARD* aBoard, BOARD_ITEM* aItem );

/// TransferDataFromWindow() with @a aControls onto @a aItem (no commit: the caller's); "" or the
/// error the dialog shows (nothing changed). @a aWarnings gets what it shows and goes on with.
std::string TextDialogApply( BOARD* aBoard, BOARD_ITEM* aItem, const nlohmann::json& aControls,
                             nlohmann::json& aWarnings );
} // namespace SHAREDCOPPER

#endif
