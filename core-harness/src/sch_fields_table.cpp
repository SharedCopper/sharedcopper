/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the Symbol Fields Table and BOM export (sch_fields_table.h). What the dialog does around
 * KiCad's model follows eeschema/dialogs/dialog_symbol_fields_table.cpp and
 * common/dialogs/dialog_fields_table.cpp at the pinned commit (Copyright The KiCad Developers,
 * GPL-3.0-or-later); the model, the presets and the export are KiCad's own code.
 *
 * Compiled against eeschema's headers only (as schematic.cpp).
 */

#include "sch_fields_table.h"
#include "base64.h"
#include "report_collector.h"
#include "sch_collab.h"
#include "sch_erc.h"
#include "sch_viewer.h"
#include "schematic.h"

#include <cli/exit_codes.h>
#include <common.h>
#include <jobs/job_export_bom.h>
#include <jobs/job_export_sch_pythonbom.h>
#include <project.h>
#include <project/project_file.h>
#include <sch_commit.h>
#include <sch_export_jobs.h>
#include <sch_reference_list.h>
#include <sch_sheet.h>
#include <sch_sheet_path.h>
#include <sch_symbol.h>
#include <schematic.h>
#include <schematic_settings.h>
#include <settings/bom_settings.h>
#include <symbol_fields_data_model.h>
#include <template_fieldnames.h>

#include <nlohmann/json.hpp>

#include <wx/filefn.h>
#include <wx/filename.h>
#include <wx/tokenzr.h>
#include <wx/translation.h>

#include <atomic>
#include <cstdio>
#include <fstream>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <sstream>

using json = nlohmann::json;

namespace
{
std::string utf8( const wxString& aStr )
{
    return aStr.ToStdString( wxConvUTF8 );
}


wxString wx( const std::string& aStr )
{
    return wxString::FromUTF8( aStr );
}


json errorReply( const std::string& aWhy, int aIndex = -1 )
{
    json j = { { "ok", false }, { "error", aWhy } };

    if( aIndex >= 0 )
        j["index"] = aIndex;

    return j;
}


/// An open table: the dialog's model and what the dialog keeps around it, following the schematic as
/// the dialog's SCHEMATIC_LISTENER does.
class FIELDS_TABLE : public SCHEMATIC_LISTENER
{
public:
    FIELDS_TABLE( SCHEMATIC& aSch ) :
            m_sch( aSch ),
            m_templates( aSch.Project().GetProjectFile().m_TemplateFieldNames )
    {
        // DIALOG_SYMBOL_FIELDS_TABLE's constructor: every non-power symbol of the hierarchy (a field case
        // conflict is resolved there by a dialog first; here it is reported)
        m_sch.Hierarchy().GetSymbols( m_symbols, SYMBOL_FILTER_NON_POWER );
        m_conflicts = DetectFieldCaseConflicts( m_symbols ).size();
        m_model = std::make_unique<SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL>( m_symbols );
        loadFieldNames();
        m_sch.AddListener( this );
    }

    ~FIELDS_TABLE() override { m_sch.RemoveListener( this ); }

    SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL& Model() { return *m_model; }
    TEMPLATES&                            Templates() { return m_templates; }
    size_t                                Conflicts() const { return m_conflicts; }

    /// DIALOG_FIELDS_TABLE::AddField() (the view controls' duplicate check, then the model's column)
    bool AddField( const wxString& aName, const wxString& aLabel, bool aAddedByUser )
    {
        for( int col = 0; col < m_model->GetNumberCols(); col++ )
        {
            if( FieldNamesAreDuplicates( m_model->GetColFieldName( col ), aName ) )
                return false;
        }

        m_model->AddColumn( aName, aLabel, aAddedByUser );
        return true;
    }

    /// DIALOG_FIELDS_TABLE::ApplyBomPreset(): an empty preset is KiCad's "Default Editing"
    void ApplyPreset( const BOM_PRESET& aPreset )
    {
        BOM_PRESET preset = aPreset;

        if( preset.fieldsOrdered.empty() )
            preset = BOM_PRESET::DefaultEditing();

        m_model->DisableRebuilds();
        m_model->ApplyBomPreset( preset );
        m_model->EnableRebuilds();
        m_model->RebuildRows();
    }

    void SetScope( SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL::SCOPE aScope, const SCH_SHEET_PATH& aPath )
    {
        // DIALOG_SYMBOL_FIELDS_TABLE::setScope()
        m_model->SetPath( aPath );
        m_model->SetScope( aScope );
        m_model->RebuildRows();
    }

    // SCHEMATIC_LISTENER: DIALOG_SYMBOL_FIELDS_TABLE::OnSchItemsAdded / Removed / Changed
    void OnSchItemsAdded( SCHEMATIC& aSch, std::vector<SCH_ITEM*>& aItems ) override
    {
        follow( aItems, false );
    }

    void OnSchItemsChanged( SCHEMATIC& aSch, std::vector<SCH_ITEM*>& aItems ) override
    {
        follow( aItems, true );
    }

    void OnSchItemsRemoved( SCHEMATIC& aSch, std::vector<SCH_ITEM*>& aItems ) override
    {
        for( SCH_ITEM* item : aItems )
        {
            if( item->Type() == SCH_SYMBOL_T )
                m_model->RemoveSymbol( *static_cast<SCH_SYMBOL*>( item ) );
            else if( item->Type() == SCH_SHEET_T )
                m_model->RemoveReferences(
                        GetSymbolFieldsTableSheetRefs( m_sch.Hierarchy(), *static_cast<SCH_SHEET*>( item ) ) );
        }

        m_model->RebuildRows();
    }

private:
    /// DIALOG_SYMBOL_FIELDS_TABLE::LoadFieldNames()
    void loadFieldNames()
    {
        auto addMandatory = [&]( FIELD_T aId )
        {
            AddField( GetDefaultFieldName( aId, UNTRANSLATED ), GetDefaultFieldName( aId, TRANSLATED ), false );
        };

        addMandatory( FIELD_T::REFERENCE );
        addMandatory( FIELD_T::VALUE );
        addMandatory( FIELD_T::FOOTPRINT );
        addMandatory( FIELD_T::DATASHEET );
        addMandatory( FIELD_T::DESCRIPTION );

        // Generated fields present only in the fields table
        AddField( SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL::QUANTITY_VARIABLE, _( "Qty" ), false );
        AddField( SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL::ITEM_NUMBER_VARIABLE, _( "#" ), false );

        std::set<wxString> userFieldNames;

        for( const SCH_REFERENCE& ref : m_symbols )
        {
            for( const SCH_FIELD& field : ref.GetSymbol()->GetFields() )
            {
                if( !field.IsMandatory() && !field.IsPrivate() )
                    userFieldNames.insert( field.GetName() );
            }
        }

        for( const wxString& name : userFieldNames )
            AddField( name, GetGeneratedFieldDisplayName( name ), false );

        for( const TEMPLATE_FIELDNAME& templateField : m_templates.GetResolvedTemplateFieldNames() )
        {
            if( userFieldNames.count( templateField.m_Name ) == 0 )
                AddField( templateField.m_Name, GetGeneratedFieldDisplayName( templateField.m_Name ), false );
        }
    }

    void addFieldsOf( SCH_SYMBOL* aSymbol )
    {
        // Add all fields again in case this symbol has a new one
        for( SCH_FIELD& field : aSymbol->GetFields() )
        {
            if( !field.IsMandatory() && !field.IsPrivate() )
                AddField( field.GetUntranslatedName(), field.GetName(), false );
        }
    }

    void follow( std::vector<SCH_ITEM*>& aItems, bool aChanged )
    {
        SCH_REFERENCE_LIST allRefs;
        m_sch.Hierarchy().GetSymbols( allRefs, SYMBOL_FILTER_NON_POWER );

        for( SCH_ITEM* item : aItems )
        {
            if( item->Type() == SCH_SYMBOL_T )
            {
                SCH_SYMBOL* symbol = static_cast<SCH_SYMBOL*>( item );

                // Don't add power symbols
                if( !symbol->IsMissingLibSymbol() && symbol->IsPower() )
                    continue;

                addFieldsOf( symbol );
                SCH_REFERENCE_LIST refs = GetSymbolFieldsTableSymbolRefs( symbol, allRefs );

                if( aChanged )
                    m_model->UpdateReferences( refs );
                else
                    m_model->AddReferences( refs );
            }
            else if( item->Type() == SCH_SHEET_T )
            {
                std::set<SCH_SYMBOL*> symbols;
                SCH_REFERENCE_LIST    refs =
                        GetSymbolFieldsTableSheetRefs( m_sch.Hierarchy(), *static_cast<SCH_SHEET*>( item ) );

                for( SCH_REFERENCE& ref : refs )
                    symbols.insert( ref.GetSymbol() );

                for( SCH_SYMBOL* symbol : symbols )
                    addFieldsOf( symbol );

                if( aChanged )
                    m_model->UpdateReferences( refs );
                else
                    m_model->AddReferences( refs );
            }
        }

        m_model->RebuildRows();
    }

    SCHEMATIC&                                            m_sch;
    TEMPLATES&                                            m_templates;
    SCH_REFERENCE_LIST                                    m_symbols;
    std::unique_ptr<SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL> m_model;
    size_t                                                m_conflicts = 0;
};


std::map<int, std::unique_ptr<FIELDS_TABLE>> g_tables;


FIELDS_TABLE* tableOf( int aSch )
{
    auto it = g_tables.find( aSch );
    return it == g_tables.end() ? nullptr : it->second.get();
}


const char* stateName( ROW_STATE aState )
{
    switch( aState )
    {
    case ROW_STATE::GROUP_COLLAPSED:
    case ROW_STATE::GROUP_COLLAPSED_DURING_SORT: return "group";
    case ROW_STATE::GROUP_EXPANDED: return "groupExpanded";
    case ROW_STATE::PARENT_COLLAPSED:
    case ROW_STATE::PARENT_COLLAPSED_DURING_SORT: return "parent";
    case ROW_STATE::PARENT_EXPANDED: return "parentExpanded";
    case ROW_STATE::EXPANDED_CHILD: return "child";
    default: return "single";
    }
}


std::string columnKind( SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL& aModel, int aCol )
{
    const wxString name = aModel.GetColFieldName( aCol );

    if( aModel.ColIsReference( aCol ) )
        return "reference";
    if( aModel.ColIsValue( aCol ) )
        return "value";
    if( aModel.ColIsFootprint( aCol ) )
        return "footprint";
    if( aModel.ColIsQuantity( aCol ) )
        return "quantity";
    if( aModel.ColIsItemNumber( aCol ) )
        return "itemNumber";
    if( aModel.ColIsAttribute( aCol ) )
        return "attribute";
    if( name == GetDefaultFieldName( FIELD_T::DATASHEET, UNTRANSLATED ) )
        return "datasheet";
    if( name == GetDefaultFieldName( FIELD_T::DESCRIPTION, UNTRANSLATED ) )
        return "description";
    return "field";
}


bool isMandatory( const wxString& aName )
{
    for( FIELD_T id : MANDATORY_FIELDS )
    {
        if( aName == GetDefaultFieldName( id, UNTRANSLATED ) )
            return true;
    }

    return false;
}


std::vector<std::string> keysOf( SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL& aModel, int aRow )
{
    std::vector<std::string> keys;

    for( const KIID_PATH& key : aModel.GetRowItemKeys( aRow ) )
        keys.push_back( utf8( key.AsString() ) );

    std::sort( keys.begin(), keys.end() );
    return keys;
}


/// The row whose items are exactly @a aKeys (rows move as collaborators edit; their items do not).
int rowOf( SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL& aModel, const json& aKeys )
{
    std::vector<std::string> want;

    if( aKeys.is_array() )
    {
        for( const json& k : aKeys )
            want.push_back( k.get<std::string>() );
    }

    std::sort( want.begin(), want.end() );

    for( int row = 0; row < aModel.GetNumberRows(); row++ )
    {
        if( keysOf( aModel, row ) == want )
            return row;
    }

    return -1;
}


json view( FIELDS_TABLE& aTable )
{
    SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL& model = aTable.Model();
    json                                   cols = json::array();
    const int                              ncols = model.GetNumberCols();

    for( int col = 0; col < ncols; col++ )
    {
        const wxString name = model.GetColFieldName( col );
        cols.push_back( { { "name", utf8( name ) },
                          { "label", utf8( model.GetColLabelValue( col ) ) },
                          { "show", model.GetShowColumn( col ) },
                          { "group", model.GetGroupColumn( col ) },
                          { "readOnly", model.ColIsReadOnly( col ) },
                          { "kind", columnKind( model, col ) },
                          { "mandatory", isMandatory( name ) } } );
    }

    json rows = json::array();

    for( int row = 0; row < model.GetNumberRows(); row++ )
    {
        json cells = json::array();
        json resolved = json::object();
        json edited = json::array();
        json readOnly = json::array();

        for( int col = 0; col < ncols; col++ )
        {
            wxString value = model.GetValue( row, col );
            cells.push_back( utf8( value ) );

            if( !model.ColIsQuantity( col ) && !model.ColIsItemNumber( col ) )
            {
                wxString shown = model.GetResolvedValue( row, col );

                if( shown != value )
                    resolved[std::to_string( col )] = utf8( shown );

                if( model.IsCellEdited( row, col ) )
                    edited.push_back( col );
            }

            if( !model.ColIsReadOnly( col ) && model.IsCellReadOnly( row, col ) )
                readOnly.push_back( col );
        }

        json r = { { "keys", keysOf( model, row ) }, { "state", stateName( model.GetRowState( row ) ) }, { "cells", cells } };

        if( !resolved.empty() )
            r["resolved"] = resolved;

        if( !edited.empty() )
            r["edited"] = edited;

        if( !readOnly.empty() )
            r["readOnly"] = readOnly;

        rows.push_back( r );
    }

    return { { "ok", true },
             { "columns", cols },
             { "rows", rows },
             { "settings", model.GetBomSettings() },
             { "edited", model.IsEdited() },
             { "symbols", model.GetReferenceList().GetCount() },
             { "fieldCaseConflicts", aTable.Conflicts() } };
}


/// A BOM preset given as KiCad's JSON, or by name (with @a aSch: KiCad's built-in ones, then the
/// project's, as EESCHEMA_JOBS_HANDLER::JobExportBom() looks one up).
bool parsePreset( const json& aJson, BOM_PRESET* aPreset, std::string* aError, SCHEMATIC* aSch = nullptr )
{
    if( aJson.is_string() && aSch )
    {
        wxString                  name = wx( aJson.get<std::string>() );
        std::optional<BOM_PRESET> found;

        for( const BOM_PRESET& p : BOM_PRESET::BuiltInPresets() )
        {
            if( p.name == name )
                found = p;
        }

        for( const BOM_PRESET& p : aSch->Settings().m_BomPresets )
        {
            if( p.name == name )
                found = p;
        }

        if( !found )
        {
            *aError = utf8( wxString::Format( _( "BOM preset '%s' not found" ), name ) );
            return false;
        }

        *aPreset = *found;
        return true;
    }

    try
    {
        *aPreset = aJson.get<BOM_PRESET>();
        return true;
    }
    catch( const std::exception& e )
    {
        *aError = std::string( "not a BOM preset: " ) + e.what();
        return false;
    }
}


bool parseFormat( const json& aJson, BOM_FMT_PRESET* aFormat, std::string* aError )
{
    try
    {
        *aFormat = aJson.get<BOM_FMT_PRESET>();
        return true;
    }
    catch( const std::exception& e )
    {
        *aError = std::string( "not a BOM format preset: " ) + e.what();
        return false;
    }
}


bool scopeOf( SCHEMATIC& aSch, const json& aJson, SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL::SCOPE* aScope,
              SCH_SHEET_PATH* aPath, std::string* aError )
{
    using SCOPE = SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL::SCOPE;
    const std::string scope = aJson.value( "scope", "all" );
    *aPath = aSch.Hierarchy().at( 0 );

    if( scope == "all" )
        *aScope = SCOPE::SCOPE_ALL;
    else if( scope == "sheet" )
        *aScope = SCOPE::SCOPE_SHEET;
    else if( scope == "sheetRecursive" )
        *aScope = SCOPE::SCOPE_SHEET_RECURSIVE;
    else
    {
        *aError = "unknown scope '" + scope + "'";
        return false;
    }

    std::string path = aJson.value( "path", "" );

    if( !path.empty() )
    {
        std::optional<SCH_SHEET_PATH> found = aSch.Hierarchy().GetSheetPathByKIIDPath( KIID_PATH( wx( path ) ) );

        if( !found )
        {
            *aError = "no sheet " + path;
            return false;
        }

        *aPath = *found;
    }

    return true;
}


/// One of the table's actions (sch_fields_table.h), as the dialog's handler for it does; KiCad's
/// message when the dialog refuses it.
std::string doAction( SCHEMATIC& aSch, FIELDS_TABLE& aTable, const json& aAction )
{
    SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL& model = aTable.Model();

    if( !aAction.is_object() || aAction.size() != 1 )
        return "an action is an object with one key";

    const std::string what = aAction.begin().key();
    const json&       arg = aAction.begin().value();

    auto colOf = [&]( const json& aName ) -> int
    {
        return aName.is_string() ? model.GetFieldNameCol( wx( aName.get<std::string>() ) ) : -1;
    };

    if( what == "set" || what == "clear" )
    {
        int row = rowOf( model, arg.value( "keys", json::array() ) );
        int col = colOf( arg.value( "field", json() ) );

        if( row < 0 )
            return "that row is no longer in the table";

        if( col < 0 )
            return "no column " + arg.value( "field", std::string() );

        if( model.ColIsReadOnly( col ) || model.IsCellReadOnly( row, col ) )
            return "that cell is read-only";

        if( what == "set" )
            model.SetValue( row, col, wx( arg.value( "value", std::string() ) ) );
        else if( model.CanClearCell( row, col ) )
            model.ClearCell( row, col );
        else
            return "that field cannot be cleared";

        return "";
    }

    if( what == "revert" || what == "expand" )
    {
        int row = rowOf( model, arg.value( "keys", json::array() ) );

        if( row < 0 )
            return "that row is no longer in the table";

        if( what == "revert" )
            model.RevertRow( row );
        else
            model.ExpandCollapseRow( row );

        return "";
    }

    if( what == "preset" )
    {
        BOM_PRESET  preset;
        std::string err;

        if( !parsePreset( arg, &preset, &err, &aSch ) )
            return err;

        aTable.ApplyPreset( preset );
        return "";
    }

    if( what == "show" || what == "groupBy" || what == "label" || what == "sort" )
    {
        if( !arg.is_array() || arg.size() != 2 )
            return what + " takes [field, value]";

        int col = colOf( arg[0] );

        if( col < 0 )
            return "no column " + arg[0].dump();

        if( what == "show" )
        {
            model.SetShowColumn( col, arg[1].get<bool>() );
        }
        else if( what == "groupBy" )
        {
            // DIALOG_FIELDS_TABLE::OnViewControlsCellChanged()
            bool group = arg[1].get<bool>();

            if( model.ColIsQuantity( col ) && group )
                return utf8( _( "The Quantity column cannot be grouped by." ) );

            if( model.ColIsItemNumber( col ) && group )
                return utf8( _( "The Item Number column cannot be grouped by." ) );

            model.SetGroupColumn( col, group );
        }
        else if( what == "label" )
        {
            model.SetColLabelValue( col, wx( arg[1].get<std::string>() ) );
        }
        else
        {
            // DIALOG_FIELDS_TABLE::OnColSort(): the item number is generated by the sort
            if( model.ColIsItemNumber( col ) )
                return "the item number column cannot be sorted by";

            model.SetSorting( col, arg[1].get<bool>() );
        }

        return "";
    }

    if( what == "order" )
    {
        std::vector<wxString> order;

        for( const json& name : arg )
            order.push_back( wx( name.get<std::string>() ) );

        model.SetFieldsOrder( order );
        return "";
    }

    if( what == "groupSymbols" )
        model.SetGroupingEnabled( arg.get<bool>() );
    else if( what == "filter" )
        model.SetFilter( wx( arg.get<std::string>() ) );
    else if( what == "filterScope" )
    {
        const std::string s = arg.get<std::string>();

        if( s == "reference" )
            model.SetFilterScope( BOM_FILTER_SCOPE::REFERENCE );
        else if( s == "visible" )
            model.SetFilterScope( BOM_FILTER_SCOPE::VISIBLE );
        else if( s == "all" )
            model.SetFilterScope( BOM_FILTER_SCOPE::ALL );
        else
            return "unknown filter scope '" + s + "'";
    }
    else if( what == "excludeDNP" )
        model.SetExcludeDNP( arg.get<bool>() );
    else if( what == "includeExcludedFromBOM" )
        model.SetIncludeExcludedFromBOM( arg.get<bool>() );
    else if( what == "addField" )
    {
        // DIALOG_FIELDS_TABLE::OnAddField()
        wxString name = wx( arg.get<std::string>() );

        if( name.IsEmpty() )
            return utf8( _( "Field must have a name." ) );

        for( int col = 0; col < model.GetNumberCols(); ++col )
        {
            if( FieldNamesAreDuplicates( name, model.GetColFieldName( col ) ) )
                return utf8( wxString::Format( _( "Field name '%s' already in use." ), name ) );
        }

        aTable.AddField( name, GetGeneratedFieldDisplayName( name ), true );
        model.SetShowColumn( model.GetNumberCols() - 1, true );
    }
    else if( what == "removeField" )
    {
        // DIALOG_FIELDS_TABLE::OnRemoveField() (the dialog asks first; the page confirms inline)
        int col = colOf( arg );

        if( col < 0 )
            return "no column " + arg.dump();

        if( isMandatory( model.GetColFieldName( col ) ) )
            return utf8( wxString::Format( _( "The first %d fields are mandatory." ), 5 ) );

        if( model.ColIsItemIdentifier( col ) )
            return utf8( wxString::Format( _( "The '%s' field cannot be removed." ), model.GetColLabelValue( col ) ) );

        model.RemoveColumn( col );
    }
    else if( what == "renameField" )
    {
        // DIALOG_FIELDS_TABLE::OnRenameField()
        if( !arg.is_array() || arg.size() != 2 )
            return "renameField takes [old, new]";

        int col = colOf( arg[0] );

        if( col < 0 )
            return "no column " + arg[0].dump();

        wxString oldName = model.GetColFieldName( col );
        wxString newName = wx( arg[1].get<std::string>() );
        bool     labelIsAutogenerated = model.GetColLabelValue( col ).IsSameAs( GetGeneratedFieldDisplayName( oldName ) );

        if( isMandatory( oldName ) )
            return utf8( wxString::Format( _( "The first %d fields are mandatory and names cannot be changed." ), 5 ) );

        if( model.ColIsItemIdentifier( col ) )
            return utf8( wxString::Format( _( "The '%s' field cannot be renamed." ), model.GetColLabelValue( col ) ) );

        if( newName == oldName )
            return "";

        if( newName.IsEmpty() )
            return utf8( _( "Field must have a name." ) );

        if( model.GetFieldNameCol( newName ) != -1 )
            return utf8( wxString::Format( _( "Field name %s already exists." ), newName ) );

        model.RenameColumn( col, newName );

        if( labelIsAutogenerated )
            model.SetColLabelValue( col, GetGeneratedFieldDisplayName( newName ) );
    }
    else if( what == "scope" )
    {
        SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL::SCOPE scope;
        SCH_SHEET_PATH                              path;
        std::string                                 err;

        if( !scopeOf( aSch, arg, &scope, &path, &err ) )
            return err;

        aTable.SetScope( scope, path );
    }
    else
    {
        return "unknown action '" + what + "'";
    }

    return "";
}


/// kicad-cli's `sch export bom` option defaults (kicad/cli/command_export_bom.cpp).
json bomDefaults()
{
    return { { "preset", "" },
             { "format-preset", "" },
             { "fields", "Reference,Value,Footprint,QUANTITY,DNP" },
             { "labels", "Refs,Value,Footprint,Qty,DNP" },
             { "group-by", "" },
             { "sort-field", "Reference" },
             { "sort-asc", true },
             { "filter", "" },
             { "filter-scope", "reference" },
             { "exclude-dnp", false },
             { "field-delimiter", "," },
             { "string-delimiter", "\"" },
             { "ref-delimiter", "," },
             { "ref-range-delimiter", "-" },
             { "keep-tabs", false },
             { "keep-line-breaks", false },
             { "include-byte-order-mark", false },
             { "variant", "" } };
}


/// CLI::EXPORT_BOM_COMMAND::convertStringList()
std::vector<wxString> stringList( const wxString& aList )
{
    std::vector<wxString> v;

    if( !aList.IsEmpty() )
    {
        wxStringTokenizer tokens( aList, "," );

        while( tokens.HasMoreTokens() )
            v.emplace_back( tokens.GetNextToken() );
    }

    return v;
}


std::string readFile( const wxString& aPath )
{
    std::ifstream      in( aPath.ToStdString( wxConvUTF8 ), std::ios::binary );
    std::ostringstream ss;
    ss << in.rdbuf();
    return ss.str();
}


/// Run an export job into a scratch file: {"ok", "exitCode", "text" (the file), "report"}.
std::string runJob( JOB* aJob, const char* aExt, const std::function<int( REPORTER& )>& aRun )
{
    static std::atomic<int> serial{ 0 };
    wxString out = wxFileName::GetTempDir() + wxS( "/sharedcopper-job-" ) + wxString::Format( "%d", ++serial ) + aExt;
    aJob->SetConfiguredOutputPath( out );

    SHAREDCOPPER::REPORT_COLLECTOR reporter;
    int                        code = aRun( reporter );
    std::string                text = wxFileName::FileExists( out ) ? readFile( out ) : std::string();
    wxRemoveFile( out );

    return json{ { "ok", code == CLI::EXIT_CODES::OK },
                 { "exitCode", code },
                 { "text", text },
                 { "report", reporter.Json() } }
            .dump();
}

} // namespace


std::string SHAREDCOPPER::SchFieldsTableOpen( int aSch, const std::string& aRequestJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    json req = json::parse( aRequestJson.empty() ? "{}" : aRequestJson, nullptr, false );

    if( !req.is_object() )
        return errorReply( "expected a JSON object" ).dump();

    SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL::SCOPE scope;
    SCH_SHEET_PATH                              path;
    std::string                                 err;

    if( !scopeOf( *sch, req, &scope, &path, &err ) )
        return errorReply( err ).dump();

    // TransferDataToWindow(): the stored view first (the project's, or the one asked for)
    BOM_PRESET preset = sch->Settings().m_BomSettings;

    if( req.contains( "preset" ) && !req["preset"].is_null() && !parsePreset( req["preset"], &preset, &err, sch ) )
        return errorReply( err ).dump();

    g_tables.erase( aSch );
    auto table = std::make_unique<FIELDS_TABLE>( *sch );
    table->Model().SetCurrentVariant( sch->GetCurrentVariant() );
    table->ApplyPreset( preset );
    table->SetScope( scope, path );

    json out = view( *table );
    g_tables[aSch] = std::move( table );
    return out.dump();
}


std::string SHAREDCOPPER::SchFieldsTableView( int aSch )
{
    FIELDS_TABLE* table = tableOf( aSch );
    return table ? view( *table ).dump() : errorReply( "no Symbol Fields Table is open" ).dump();
}


std::string SHAREDCOPPER::SchFieldsTableDo( int aSch, const std::string& aActionsJson )
{
    SCHEMATIC*    sch = GetSchematic( aSch );
    FIELDS_TABLE* table = tableOf( aSch );

    if( !sch || !table )
        return errorReply( "no Symbol Fields Table is open" ).dump();

    json req = json::parse( aActionsJson, nullptr, false );

    if( !req.is_object() || !req.contains( "do" ) || !req["do"].is_array() )
        return errorReply( "expected {\"do\": [actions]}" ).dump();

    SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL& model = table->Model();
    std::string                           err;
    int                                   failed = -1;

    model.DisableRebuilds();

    for( size_t i = 0; i < req["do"].size() && err.empty(); i++ )
    {
        try
        {
            err = doAction( *sch, *table, req["do"][i] );
        }
        catch( const std::exception& e )
        {
            err = e.what();
        }

        if( !err.empty() )
            failed = (int) i;
    }

    model.EnableRebuilds();
    model.RebuildRows();

    if( !err.empty() )
        return errorReply( err, failed ).dump();

    return view( *table ).dump();
}


std::string SHAREDCOPPER::SchFieldsTableApply( int aSch )
{
    SCHEMATIC*    sch = GetSchematic( aSch );
    FIELDS_TABLE* table = tableOf( aSch );

    if( !sch || !table )
        return errorReply( "no Symbol Fields Table is open" ).dump();

    // DIALOG_SYMBOL_FIELDS_TABLE::TransferDataFromWindow(): the model's data into one commit
    std::unique_ptr<SCH_COMMIT> commit = SchMakeCaptureCommit( aSch );
    table->Model().ApplyData( *commit, table->Templates() );

    json ops = json::array();
    bool changed = !commit->Empty();

    if( changed )
    {
        ops = SchPushCaptured( aSch, *commit, wxS( "Symbol Fields Table Edit" ) );
        SchViewerRefresh( aSch );
    }

    // The table shows the schematic as it now is (the data store's baselines are the new values)
    table->Model().RebuildRows();
    return json{ { "ok", true }, { "ops", ops }, { "changed", changed } }.dump();
}


std::string SHAREDCOPPER::SchFieldsTableExport( int aSch, const std::string& aFormatJson )
{
    FIELDS_TABLE* table = tableOf( aSch );

    if( !table )
        return errorReply( "no Symbol Fields Table is open" ).dump();

    BOM_FMT_PRESET fmt;
    std::string    err;
    json           in = json::parse( aFormatJson, nullptr, false );

    if( !parseFormat( in, &fmt, &err ) )
        return errorReply( err ).dump();

    // DIALOG_FIELDS_TABLE::PreviewRefresh()
    SYMBOL_FIELDS_EDITOR_GRID_DATA_MODEL& model = table->Model();
    bool                                   include = model.GetIncludeExcludedFromBOM();

    model.SetIncludeExcludedFromBOM( false );
    model.RebuildRows();
    std::string text = utf8( model.Export( fmt ) );

    if( include )
    {
        model.SetIncludeExcludedFromBOM( true );
        model.RebuildRows();
    }

    return json{ { "ok", true }, { "text", text } }.dump();
}


void SHAREDCOPPER::SchFieldsTableVariantsChanged( int aSch )
{
    FIELDS_TABLE* table = tableOf( aSch );
    SCHEMATIC*    sch = GetSchematic( aSch );

    // DIALOG_SYMBOL_FIELDS_TABLE::showSelectedVariant(): the variant's values, pending edits kept
    if( table && sch )
    {
        table->Model().SetCurrentVariant( sch->GetCurrentVariant() );
        table->Model().RebuildRows();
    }
}


void SHAREDCOPPER::SchFieldsTableClose( int aSch )
{
    g_tables.erase( aSch );
}


void SHAREDCOPPER::SchFieldsTableForget( int aSch )
{
    g_tables.erase( aSch );
}


std::unique_ptr<JOB_EXPORT_BOM> SHAREDCOPPER::MakeSchBomJob( const SCHEMATIC& aSch, const std::string& aOptionsJson,
                                                             std::string* aError )
{
    auto refused = [&]( const std::string& aWhy )
    {
        *aError = aWhy;
        return nullptr;
    };

    json in = json::parse( aOptionsJson.empty() ? "{}" : aOptionsJson, nullptr, false );

    if( !in.is_object() )
        return refused( "expected a JSON object" );

    json o = bomDefaults();

    for( const auto& [key, value] : in.items() )
    {
        if( !o.contains( key ) )
            return refused( "unknown option '" + key + "'" );

        if( o[key].is_boolean() != value.is_boolean() )
            return refused( "option '" + key + "' has the wrong type" );

        o[key] = value;
    }

    auto str = [&]( const char* aKey ) { return wx( o[aKey].get<std::string>() ); };

    // CLI::EXPORT_BOM_COMMAND::doPerform()
    auto job = std::make_unique<JOB_EXPORT_BOM>();
    job->m_filename = aSch.GetFileName();
    job->m_bomPresetName = str( "preset" );
    job->m_bomFmtPresetName = str( "format-preset" );
    job->m_fieldDelimiter = str( "field-delimiter" );
    job->m_stringDelimiter = str( "string-delimiter" );
    job->m_refDelimiter = str( "ref-delimiter" );
    job->m_refRangeDelimiter = str( "ref-range-delimiter" );
    job->m_keepTabs = o["keep-tabs"].get<bool>();
    job->m_keepLineBreaks = o["keep-line-breaks"].get<bool>();
    job->m_includeByteOrderMark = o["include-byte-order-mark"].get<bool>();
    job->m_fieldsOrdered = stringList( str( "fields" ) );
    job->m_fieldsLabels = stringList( str( "labels" ) );

    // We only apply the default labels if the default fields are used
    if( in.contains( "fields" ) && !in.contains( "labels" ) )
        job->m_fieldsLabels.clear();

    job->m_fieldsGroupBy = stringList( str( "group-by" ) );
    job->m_sortField = str( "sort-field" );
    job->m_sortAsc = o["sort-asc"].get<bool>();
    job->m_filterString = str( "filter" );

    if( o["filter-scope"] == "visible" )
        job->m_filterScope = BOM_FILTER_SCOPE::VISIBLE;
    else if( o["filter-scope"] == "all" )
        job->m_filterScope = BOM_FILTER_SCOPE::ALL;

    job->m_excludeDNP = o["exclude-dnp"].get<bool>();

    // kicad-cli's --variant (one; the default variant without it). kicad-cli loads the schematic
    // fresh, in the default variant, and the job sets the variant asked for on the schematic: the
    // variant this copy's user views is put back after.
    if( !o["variant"].get<std::string>().empty() )
        job->m_variantNames = { str( "variant" ) };

    return job;
}


std::string SHAREDCOPPER::SchBomJob( int aSch, const std::string& aOptionsJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    std::string                           err;
    const std::unique_ptr<JOB_EXPORT_BOM> job = MakeSchBomJob( *sch, aOptionsJson, &err );

    if( !job )
        return errorReply( err ).dump();

    wxString viewed = sch->GetCurrentVariant();
    sch->SetCurrentVariant( wxEmptyString );
    std::string out = runJob( job.get(), ".csv", [&]( REPORTER& r ) { return RunSchBomJob( job.get(), sch, &r ); } );
    sch->SetCurrentVariant( viewed );
    return out;
}


std::string SHAREDCOPPER::SchBomXml( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    JOB_EXPORT_SCH_PYTHONBOM job;
    job.m_filename = sch->GetFileName();
    return runJob( &job, ".xml", [&]( REPORTER& r ) { return RunSchPythonBomJob( &job, sch, nullptr, &r ); } );
}


std::string SHAREDCOPPER::SchBomPresets( int aSch )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    const SCHEMATIC_SETTINGS& s = sch->Settings();
    json                      bom = json::array(), fmts = json::array();

    // DIALOG_FIELDS_TABLE::loadDefaultBomPresets() and SetUserBomPresets(): KiCad's first, read-only
    for( const BOM_PRESET& p : BOM_PRESET::BuiltInPresets() )
    {
        json j = p;
        j["builtIn"] = true;
        bom.push_back( j );
    }

    for( const BOM_PRESET& p : s.m_BomPresets )
        bom.push_back( json( p ) );

    for( const BOM_FMT_PRESET& p : BOM_FMT_PRESET::BuiltInPresets() )
    {
        json j = p;
        j["builtIn"] = true;
        fmts.push_back( j );
    }

    for( const BOM_FMT_PRESET& p : s.m_BomFmtPresets )
        fmts.push_back( json( p ) );

    return json{ { "ok", true },
                 { "bom", bom },
                 { "formats", fmts },
                 { "view", s.m_BomSettings },
                 { "format", s.m_BomFmtSettings },
                 { "fileName", utf8( s.m_BomExportFileName ) } }
            .dump();
}


std::string SHAREDCOPPER::SchBomPresetsState( SCHEMATIC& aSch )
{
    const SCHEMATIC_SETTINGS& s = aSch.Settings();
    json                      j = { { "bom_presets", s.m_BomPresets }, { "bom_fmt_presets", s.m_BomFmtPresets } };
    return SHAREDCOPPER::Base64Encode( j.dump() );
}


bool SHAREDCOPPER::SchBomSetPresetsState( SCHEMATIC& aSch, const std::string& aState, std::string* aError )
{
    json j = json::parse( SHAREDCOPPER::Base64Decode( aState ), nullptr, false );

    try
    {
        if( !j.is_object() )
            throw std::runtime_error( "not an object" );

        // SCHEMATIC_SETTINGS' bom_presets / bom_fmt_presets parameters' readers
        std::vector<BOM_PRESET>     presets = j.value( "bom_presets", json::array() ).get<std::vector<BOM_PRESET>>();
        std::vector<BOM_FMT_PRESET> fmts = j.value( "bom_fmt_presets", json::array() ).get<std::vector<BOM_FMT_PRESET>>();
        aSch.Settings().m_BomPresets = std::move( presets );
        aSch.Settings().m_BomFmtPresets = std::move( fmts );
        return true;
    }
    catch( const std::exception& e )
    {
        *aError = std::string( "bom-presets: the state is not KiCad's BOM presets: " ) + e.what();
        return false;
    }
}


std::string SHAREDCOPPER::SchBomPresetSave( int aSch, const std::string& aJson )
{
    SCHEMATIC* sch = GetSchematic( aSch );

    if( !sch )
        return errorReply( "bad schematic handle" ).dump();

    json in = json::parse( aJson, nullptr, false );

    if( !in.is_object() )
        return errorReply( "expected a JSON object" ).dump();

    SCHEMATIC_SETTINGS& s = sch->Settings();
    std::string         before = SchBomPresetsState( *sch );
    std::string         err;

    auto builtIn = [&]( const wxString& aName, bool aFormat )
    {
        if( aFormat )
        {
            for( const BOM_FMT_PRESET& p : BOM_FMT_PRESET::BuiltInPresets() )
                if( p.name == aName )
                    return true;
        }
        else
        {
            for( const BOM_PRESET& p : BOM_PRESET::BuiltInPresets() )
                if( p.name == aName )
                    return true;
        }

        return false;
    };

    if( in.contains( "bom" ) )
    {
        BOM_PRESET p;

        if( !parsePreset( in["bom"], &p, &err ) )
            return errorReply( err ).dump();

        if( p.name.IsEmpty() )
            return errorReply( "a preset needs a name" ).dump();

        if( builtIn( p.name, false ) )
            return errorReply( "'" + utf8( p.name ) + "' is a built-in KiCad preset. Choose a different name." ).dump();

        // DIALOG_FIELDS_TABLE's Save preset...: a preset of that name is replaced
        p.readOnly = false;
        std::erase_if( s.m_BomPresets, [&]( const BOM_PRESET& q ) { return q.name == p.name; } );
        s.m_BomPresets.push_back( p );
    }
    else if( in.contains( "format" ) )
    {
        BOM_FMT_PRESET p;

        if( !parseFormat( in["format"], &p, &err ) )
            return errorReply( err ).dump();

        if( p.name.IsEmpty() )
            return errorReply( "a preset needs a name" ).dump();

        if( builtIn( p.name, true ) )
            return errorReply( "'" + utf8( p.name ) + "' is a built-in KiCad preset. Choose a different name." ).dump();

        p.readOnly = false;
        std::erase_if( s.m_BomFmtPresets, [&]( const BOM_FMT_PRESET& q ) { return q.name == p.name; } );
        s.m_BomFmtPresets.push_back( p );
    }
    else if( in.contains( "deleteBom" ) )
    {
        wxString name = wx( in.value( "deleteBom", std::string() ) );
        std::erase_if( s.m_BomPresets, [&]( const BOM_PRESET& q ) { return q.name == name; } );
    }
    else if( in.contains( "deleteFormat" ) )
    {
        wxString name = wx( in.value( "deleteFormat", std::string() ) );
        std::erase_if( s.m_BomFmtPresets, [&]( const BOM_FMT_PRESET& q ) { return q.name == name; } );
    }
    else
    {
        return errorReply( "expected bom, format, deleteBom or deleteFormat" ).dump();
    }

    std::string after = SchBomPresetsState( *sch );
    json        ops = json::array();

    if( after != before )
    {
        ops.push_back( { { "kind", "modify" },
                         { "kiid", BOM_PRESETS_KIID },
                         { "type", "BOM_PRESETS" },
                         { "parent", SchProjectFileRel( *sch ) },
                         { "before", before },
                         { "after", after } } );
    }

    return json{ { "ok", true }, { "ops", ops } }.dump();
}
