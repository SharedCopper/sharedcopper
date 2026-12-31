/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: eeschema's Symbol Fields Table and bill of materials (plans/parity.md M10 c), on KiCad's own
 * model without its dialog.
 *
 * The table is SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL over the hierarchy's non-power symbols, with the
 * columns DIALOG_SYMBOL_FIELDS_TABLE::LoadFieldNames() gives it and a BOM preset applied as the dialog
 * applies one (the model's ApplyBomPreset()). Edits stay in the model's data store until Apply, which is
 * the dialog's TransferDataFromWindow(): ApplyData() into one capturing commit, so the whole table edit
 * is one op group (one undo step for everyone). While a table is open it follows the schematic as the
 * dialog does (a SCHEMATIC_LISTENER: symbols and sheets added, changed or removed by anyone's ops, undo
 * included, reach the model's AddReferences / UpdateReferences / RemoveSymbol / RemoveReferences with the
 * references KiCad patch 0068 finds), so pending edits survive collaborators' edits.
 *
 * The BOM is the model's Export() with a format preset (the dialog's Export tab), or kicad-cli's
 * `sch export bom` (EESCHEMA_JOBS_HANDLER::JobExportBom(), moved out of the jobs handler by KiCad patch
 * 0067 as RunSchBomJob()) for the server's job. The project's own BOM presets and format presets
 * (SCHEMATIC_SETTINGS' bom_presets / bom_fmt_presets in the .kicad_pro) are one collaborative item of
 * the document ("bom-presets", sch_project_items.h): saving or deleting a preset is an edit everyone gets.
 *
 * View JSON: {"ok", "columns": [{"name", "label", "show", "group", "userAdded", "readOnly", "kind"
 * ("reference" | "value" | "footprint" | "datasheet" | "description" | "quantity" | "itemNumber" |
 * "attribute" | "field"), "mandatory"}], "rows": [{"keys": [KIID paths], "state" ("single" | "group" |
 * "groupExpanded" | "parent" | "parentExpanded" | "child"), "cells": [text per column], "resolved"?:
 * {column index: text with variables resolved, where it differs}, "edited"?: [column indexes],
 * "readOnly"?: [column indexes]}], "settings" (the view as a BOM preset: BOM_PRESET's JSON), "edited"
 * (pending edits), "symbols" (references in the table), "fieldCaseConflicts"}.
 */

#ifndef SHAREDCOPPER_SCH_FIELDS_TABLE_H
#define SHAREDCOPPER_SCH_FIELDS_TABLE_H

#include <memory>
#include <string>

class JOB_EXPORT_BOM;
class SCHEMATIC;

namespace SHAREDCOPPER
{
/// The collaborative item that is the project's own BOM presets and format presets.
inline constexpr const char* BOM_PRESETS_KIID = "bom-presets";

/// Open the table (closing one that was open): request {"preset"? (BOM_PRESET JSON, or a built-in or
/// project preset's name; none: the project's stored view, else KiCad's "Default Editing"),"scope"? ("all" | "sheet" | "sheetRecursive"), "path"?
/// (the sheet shown, a KIID path, for the sheet scopes)}. The view, or {"ok": false, "error"}.
std::string SchFieldsTableOpen( int aSch, const std::string& aRequestJson );

/// The table as it is now (after collaborators' ops) or {"ok": false, "error"} when none is open.
std::string SchFieldsTableView( int aSch );

/// Change the table, in order: {"do": [action, ...]}; each action an object with one key:
/// "set" {"keys", "field", "value"} (a cell, the row by its items' KIID paths), "clear" {"keys", "field"},
/// "revert" {"keys"} (a row's edits), "expand" {"keys"} (a group row), "preset" (JSON or a name),
/// "show" [field, bool], "groupBy" [field, bool], "label" [field, text], "order" [fields], "sort"
/// [field, ascending], "groupSymbols" bool, "filter" text, "filterScope" ("reference" | "visible" |
/// "all"), "excludeDNP" bool, "includeExcludedFromBOM" bool, "addField" name, "removeField" name,
/// "renameField" [old, new], "scope" {"scope", "path"?}. The view, or {"ok": false, "error" (KiCad's
/// message), "index"} with the actions before it applied.
std::string SchFieldsTableDo( int aSch, const std::string& aActionsJson );

/// Apply the pending edits (the dialog's OK / Apply): one op group, {"ok", "ops", "changed": bool}.
std::string SchFieldsTableApply( int aSch );

/// The table as the dialog's Export tab writes it (PreviewRefresh(): symbols excluded from the BOM left
/// out) in a format: BOM_FMT_PRESET JSON. {"ok", "text"}.
std::string SchFieldsTableExport( int aSch, const std::string& aFormatJson );

/// The variant this copy shows changed, or the variant set did: the table shows the current variant's
/// values (DIALOG_SYMBOL_FIELDS_TABLE::showSelectedVariant()).
void SchFieldsTableVariantsChanged( int aSch );

/// Close the table (pending edits dropped, as Cancel).
void SchFieldsTableClose( int aSch );

/// The schematic is being freed: drop its table.
void SchFieldsTableForget( int aSch );

/// kicad-cli's `sch export bom` on the schematic as it is (RunSchBomJob(), KiCad patch 0067): options
/// named as kicad-cli's ({"preset", "format-preset", "fields", "labels", "group-by", "sort-field",
/// "sort-asc", "filter", "filter-scope", "exclude-dnp", "field-delimiter", "string-delimiter",
/// "ref-delimiter", "ref-range-delimiter", "keep-tabs", "keep-line-breaks", "include-byte-order-mark",
/// "variant" (one design variant)}, kicad-cli's defaults for any left out; run in the default variant
/// as kicad-cli loads the schematic, this copy's own variant put back after). {"ok", "exitCode", "text", "report": [{"severity", "text"}]}.
std::string SchBomJob( int aSch, const std::string& aOptionsJson );

/// That job, with its options read, or null with why.
std::unique_ptr<JOB_EXPORT_BOM> MakeSchBomJob( const SCHEMATIC& aSch, const std::string& aOptionsJson, std::string* aError );

/// kicad-cli's `sch export python-bom` (RunSchPythonBomJob(), patch 0067): the XML netlist the legacy
/// BOM generator scripts read. {"ok", "exitCode", "text", "report"}.
std::string SchBomXml( int aSch );

/// The presets the table and the export offer: {"bom": [BOM_PRESET JSON with "builtIn"], "formats":
/// [BOM_FMT_PRESET JSON with "builtIn"], "view" (the project's stored view), "format" (its stored
/// format), "fileName" (its export file name)}. Built-in ones first (KiCad's order), then the project's.
std::string SchBomPresets( int aSch );

/// Save or delete one of the project's presets: {"bom" | "format": preset JSON} (a preset of that name is
/// replaced) or {"deleteBom" | "deleteFormat": name}. Built-in names are KiCad's and cannot be taken.
/// {"ok", "ops"} (one op on the preset item; none when nothing changed) or {"ok": false, "error"}.
std::string SchBomPresetSave( int aSch, const std::string& aJson );

/// The project's presets as their op state (base64 of {"bom_presets", "bom_fmt_presets"}, KiCad's JSON).
std::string SchBomPresetsState( SCHEMATIC& aSch );

/// Set them from an op state. False (with why) when the state is not one.
bool SchBomSetPresetsState( SCHEMATIC& aSch, const std::string& aState, std::string* aError );
} // namespace SHAREDCOPPER

#endif
