/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the footprint editor's pad tools that aren't pointer tools (those are pcb_drawing.h's "pad"): the pad
 * table (DIALOG_FP_EDIT_PAD_TABLE) and Renumber Pads (PAD_TOOL::EnumeratePads()), on the footprint shown.
 *
 * The table is a copy of the footprint's pads, changed one step at a time. Other people may change the footprint
 * meanwhile, so applying it changes only what was changed in the table: a pad's other values, and the pads they added,
 * stay (as sym_pin_table.h).
 */

#ifndef SHAREDCOPPER_FP_PADS_H
#define SHAREDCOPPER_FP_PADS_H

#include <string>

class PAD_TOOL;

namespace SHAREDCOPPER
{
/// The footprint editor's pad tool of a footprint holder, registered on first use: it knows the last pad number and the
/// pads new ones are like. nullptr on any other board.
PAD_TOOL* FpPadTool( int aBoard );

/// One step, @a aJson: {"op": ..., and its own keys}. Every reply has "ok" (or an "error") and the table as it is now:
/// {"rows": [{"pads": [KIID], "cells": [a text for each column], "fixed": [the columns that can't be set]}], "count",
/// "numbers" (in short), "duplicates"}.
///
///  "open" {"kiid" (the footprint shown)}: also "columns": [{"label", "kind": "text" | "choice" | "length", "choices"?}]
///  "view" {"column", "ascending" (the sorting)}, which "open" takes too
///  "set" {"cells": [{"pads": [KIIDs], "column", "value"}]}
///  "add": a pad like the last one, in a row at the end; also "added": its KIID
///  "remove" {"pads": [KIIDs]}
///  "import" {"text" (a CSV or TSV file's), "replace" (or add)}: also "message" (KiCad's warnings)
///  "export": also "csv", and "message" when pads with a complex padstack are left out
///  "apply": closes the table, with the "ops" of what it changed
///  "close"
std::string FpPadTable( int aLib, const std::string& aJson );

/// The library went away
void FpPadsForget( int aLib );

/// Renumber Pads: the pads a pointer that went from one point to another passed over, in its order. @a aJson: {"from":
/// [x, y], "to": [x, y]} (nm): {"ok", "pads": [{"kiid", "number", "x", "y"}]}. Only visible pads that can have a number.
std::string FpPadsAlong( int aLib, const std::string& aJson );

/// Renumber Pads done: [[KIID, number], ...], in the order they were numbered. One edit.
std::string FpRenumberPads( int aLib, const std::string& aJson );

/// Edit Pad as Graphic Shapes (PAD_TOOL::EditPad()). @a aJson: {"kiid"}: that pad's custom shape becomes graphics, and
/// the pad is being edited; {}: the graphics that touch it become its shape, and the mode ends. One edit each: {"ok",
/// "ops", "pad": the KIID of the pad being edited, or "", "layer": its layer}.
/// The mode is this copy's own. It ends without an edit when the pad goes away, or gets its shape back (an undo).
std::string FpEditPadShapes( int aLib, const std::string& aJson );

/// The footprint shown changed, or its board's view was made anew: what the mode shows, again.
void FpEditPadSync( int aLib );

/// The pad being edited, or "".
std::string FpEditedPad( int aLib );
} // namespace SHAREDCOPPER

#endif
