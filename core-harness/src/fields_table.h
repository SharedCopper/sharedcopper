/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a table of the fields of a design's parts, and its bill of materials, on KiCad's own models without their
 * dialogs. What is in the table differs: a schematic's symbols (sch_fields_table.h), a board's footprints
 * (board_fields_table.h). What is done with it is here: common/dialogs/dialog_fields_table.cpp's part.
 *
 * Edits stay in the model's data store until they are applied, which is one op group. While a table is open it follows
 * its design, so pending edits survive collaborators' edits.
 *
 * View JSON: {"ok", "columns": [{"name", "label", "show", "group", "readOnly", "kind" ("reference" | "value" |
 * "footprint" | "datasheet" | "description" | "quantity" | "itemNumber" | "attribute" | "name" and "property" (a library's part's
 * name, and what else isn't a field) | "field"), "mandatory"}],
 * "rows": [{"keys": [KIID paths], "state" ("single" | "group" | "groupExpanded" | "parent" | "parentExpanded" |
 * "child"), "cells": [text per column], "resolved"?: {column index: text with variables resolved, where it differs},
 * "edited"?: [column indexes], "readOnly"?: [column indexes]}], "settings" (the view as a BOM preset: BOM_PRESET's
 * JSON), "edited" (pending edits), "symbols" (how many parts are in the table), "fieldCaseConflicts"}.
 *
 * Actions, {"do": [action, ...]}, each an object with one key: "set" {"keys", "field", "value"} (a cell, the row by its
 * items' KIID paths), "clear" {"keys", "field"}, "revert" {"keys"} (a row's edits), "expand" {"keys"} (a group row),
 * "preset" (JSON or a name), "show" [field, bool], "groupBy" [field, bool], "label" [field, text], "order" [fields],
 * "sort" [field, ascending], "groupSymbols" bool, "filter" text, "filterScope" ("reference" | "visible" | "all"),
 * "excludeDNP" bool, "includeExcludedFromBOM" bool, "addField" name, "removeField" name, "renameField" [old, new],
 * "scope" (SetScope()'s). The view, or {"ok": false, "error" (KiCad's message), "index"} with the actions before it
 * applied.
 */

#ifndef SHAREDCOPPER_FIELDS_TABLE_H
#define SHAREDCOPPER_FIELDS_TABLE_H

#include <set>
#include <string>
#include <vector>

#include <fields_table_data_model.h>
#include <settings/bom_settings.h>
#include <template_fieldnames.h>

#include <nlohmann/json.hpp>

namespace SHAREDCOPPER
{
/// An open table.
class FIELDS_TABLE_SESSION
{
public:
    virtual ~FIELDS_TABLE_SESSION() = default;

    virtual FIELDS_TABLE_DATA_MODEL_BASE&    Model() = 0;
    virtual ROW_STATE                        RowState( int aRow ) = 0;
    virtual const FIELDS_TABLE_BOM_SETTINGS& Settings() = 0;
    /// Parts in the table.
    virtual size_t Count() = 0;
    /// Parts with field names that differ only in case.
    virtual size_t Conflicts() { return 0; }
    /// {"scope", ...}: which parts are listed. Why not, or "".
    virtual std::string             SetScope( const nlohmann::json& aScope ) = 0;
    /// The export is a BOM, without the parts that are excluded from it.
    virtual bool                    ExportsBom() { return true; }
    virtual std::vector<BOM_PRESET> BuiltInPresets() { return BOM_PRESET::BuiltInPresets(); }

    /// DIALOG_FIELDS_TABLE::AddField() (the view controls' duplicate check, then the model's column)
    bool AddField( const wxString& aName, const wxString& aLabel, bool aAddedByUser );
    void AddMandatoryField( FIELD_T aId );

    /// DIALOG_FIELDS_TABLE::ApplyBomPreset()
    void ApplyPreset( const BOM_PRESET& aPreset );

    /// {"preset"? (BOM_PRESET JSON, or a preset's name; none: the design's stored view, else KiCad's "Default Editing"),
    /// and SetScope()'s}. Why not, or "".
    std::string Start( const nlohmann::json& aRequest );

    nlohmann::json View();
    nlohmann::json Do( const std::string& aActionsJson );

    /// The table as the dialog's Export tab writes it (parts excluded from the BOM left out, but for a library's) in a
    /// format: BOM_FMT_PRESET JSON. {"ok", "text"}.
    nlohmann::json Export( const std::string& aFormatJson );

private:
    std::string doAction( const nlohmann::json& aAction );

    /// The items of the groups that are open: KiCad's models close every row when they build them anew.
    std::set<std::string> m_open;
};

/// One of KiCad's models, after its dialog's OK (KiCad closes the dialog then): a field that was added is one like the
/// others from there on. While it counts as new, each part that comes to the table is given it.
template <typename MODEL>
class LASTING_MODEL : public MODEL
{
public:
    using MODEL::MODEL;

    void Applied()
    {
        for( DATA_MODEL_COL& col : this->m_cols )
            col.m_userAdded = false;
    }
};

/// In a library's table a part goes by its name: KiCad's own presets with that column for the reference's.
void NameInsteadOfReference( BOM_PRESET& aPreset, const wxString& aName, const wxString& aLabel );

nlohmann::json FieldsTableError( const std::string& aWhy, int aIndex = -1 );

/// A BOM preset given as KiCad's JSON, or by name (with @a aSettings: @a aBuiltIn, then the design's).
bool ParseBomPreset( const nlohmann::json& aJson, BOM_PRESET* aPreset, std::string* aError,
                     const FIELDS_TABLE_BOM_SETTINGS* aSettings = nullptr, const std::vector<BOM_PRESET>& aBuiltIn = {} );
bool ParseBomFormat( const nlohmann::json& aJson, BOM_FMT_PRESET* aFormat, std::string* aError );

/// What a table and its export offer: {"bom": [BOM_PRESET JSON with "builtIn"], "formats": [BOM_FMT_PRESET JSON with
/// "builtIn"], "view" (the stored view), "format" (the stored format), "fileName" (the export's)}. Built-in ones first.
nlohmann::json BomPresetsJson( const FIELDS_TABLE_BOM_SETTINGS& aSettings, const std::vector<BOM_PRESET>& aBuiltIn );

/// The presets a design keeps, by name: {"bom": {name: BOM_PRESET JSON}, "formats": {name: BOM_FMT_PRESET JSON}}
nlohmann::json BomPresetLists( const FIELDS_TABLE_BOM_SETTINGS& aSettings );
void           SetBomPresetLists( FIELDS_TABLE_BOM_SETTINGS& aSettings, const nlohmann::json& aLists );

/// Save or delete one of a design's presets: {"bom" | "format": preset JSON} (a preset of that name is replaced) or
/// {"deleteBom" | "deleteFormat": name}. Built-in names are KiCad's and can't be taken. Why not, or "".
std::string BomPresetSave( FIELDS_TABLE_BOM_SETTINGS& aSettings, const nlohmann::json& aRequest );
} // namespace SHAREDCOPPER

#endif
