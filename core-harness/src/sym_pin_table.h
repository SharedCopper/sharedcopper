/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the symbol editor's pin table (DIALOG_LIB_EDIT_PIN_TABLE), for a page that draws the grid: the rows,
 * values, sorting, grouping and CSV are KiCad's (eeschema/pin_table.h, KiCad patch 0146).
 *
 * The table works on copies of the symbol's pins until "apply", as the dialog does until OK. Other people may edit the
 * symbol meanwhile, so applying it changes only what was changed in the table: a pin's other values, and the pins they
 * added, stay.
 */

#ifndef SHAREDCOPPER_SYM_PIN_TABLE_H
#define SHAREDCOPPER_SYM_PIN_TABLE_H

#include <string>

namespace SHAREDCOPPER
{
/// One step, @a aJson: {"op": ..., and its own keys}. Every reply has "ok" (or an "error") and the table as it is now:
/// {"rows": [{"pins": [KIIDs], "cells": [a text for each column]}], "count" (all pins), "numbers" (their numbers in short),
/// "duplicates"}.
///
///  "open" {"kiid" (the symbol)}: also "columns": [{"label", "kind": "text" | "choice" | "length" | "count", "choices"?}]
///  "view" {"group" (by name), "column", "ascending" (the sorting), "unit", "bodyStyle" (0: any; only those pins),
///         "only" (KIIDs: only those pins; [] for all), "together" (KIIDs: those pins in one row, whatever their names)},
///         which "open" takes too
///  "set" {"cells": [{"pins": [KIIDs], "column", "value"}]}: the text for all of a row's pins; a number of grouped
///         pins is a comma separated list, which adds and removes pins
///  "add": a pin like the last one, in a row at the end; also "added": its KIID
///  "remove" {"pins": [KIIDs]}
///  "import" {"text" (a CSV or TSV file's), "replace" (or add)}: also "message" (KiCad's warnings)
///  "export" {"shown" (or all pins)}: also "csv"
///  "apply": closes the table, with the "ops" of what it changed
///  "close"
std::string SymPinTable( int aLib, const std::string& aJson );

/// The library went away
void SymPinTableForget( int aLib );
} // namespace SHAREDCOPPER

#endif
