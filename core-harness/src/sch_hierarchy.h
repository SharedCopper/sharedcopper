/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper schematic annotation and sheet pins: eeschema's Annotate Schematic (its annotation code,
 * AnnotateSchematicSymbols() and DeleteSchematicAnnotation(): KiCad patch 0054 runs
 * SCH_EDIT_FRAME::AnnotateSymbols() and DeleteAnnotation() without the frame) with the Annotate
 * dialog's options, and the Sync Sheet Pins dialog's lists and actions (which sheet pins and
 * hierarchical labels match, using one as the other's template, removing either, placing sheet pins
 * for labels with eeschema's AutoPlaceSheetPins()). Every change is one commit (sch_collab.h).
 */

#ifndef SHAREDCOPPER_SCH_HIERARCHY_H
#define SHAREDCOPPER_SCH_HIERARCHY_H

#include <string>

namespace SHAREDCOPPER
{
/// The Annotate dialog's settings as it opens: {"scope": "all"|"sheet"|"selection", "recursive",
/// "order": "x"|"y", "method": "incremental"|"sheet100"|"sheet1000", "startNumber", "reset": false,
/// "regroup"}: eeschema's annotation panel settings and the project's schematic settings.
std::string SchAnnotateDefaults( int aSch );

/// Annotate (the dialog's Annotate button) with those settings (any left out: the defaults):
/// {"ok", "ops", "messages": [{"severity": "action"|"warning"|"error"|"info", "text"}]}.
std::string SchAnnotate( int aSch, const std::string& aJson );

/// Clear Annotation ({"scope", "recursive"}): the same reply.
std::string SchClearAnnotation( int aSch, const std::string& aJson );

/// Increment Annotations From: every reference with the prefix of {"from" ("R5")} and its number or a higher one goes
/// "by" further ("scope": "all"|"sheet"). {"ok", "ops", "changed": [[old, new]...] (each reference once, in order),
/// "taken": [the new ones that a symbol keeps already]} or {"ok": false, "error"}; with "count", nothing is changed.
std::string SchIncrementAnnotations( int aSch, const std::string& aJson );

/// Sync Sheet Pins: for every sheet below the root (or the one at the sheet path @a aSheetPath), its
/// sheet pins and its file's hierarchical labels as the dialog lists them: [{"path", "sheet" (KIID),
/// "name", "file", "matched": [{"name", "shape", "label", "pin"}], "labels": [{"kiid", "name",
/// "shape"}], "pins": [{"kiid", "name", "shape"}]}] (a label and a pin match by name and shape;
/// labels of the same name listed once).
std::string SchSheetPins( int aSch, const std::string& aSheetPath );

/// One of the dialog's actions on the sheet at {"path"}: {"action": "useLabel" (the pin takes the
/// label's name and shape) | "usePin" (the label takes the pin's) | "removeLabel" | "removePin" |
/// "addPins" (sheet pins for the labels, placed by eeschema's AutoPlaceSheetPins()), "label"?, "pin"?,
/// "labels"?: [KIIDs]}: {"ok", "ops"} or {"ok": false, "error"}.
std::string SchSheetPinsSync( int aSch, const std::string& aJson );
} // namespace SHAREDCOPPER

#endif
