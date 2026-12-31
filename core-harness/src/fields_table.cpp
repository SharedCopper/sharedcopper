/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: a table of fields and its bill of materials (fields_table.h). What the dialogs do around KiCad's models
 * follows common/dialogs/dialog_fields_table.cpp at the pinned commit (Copyright The KiCad Developers, GPL-3.0-or-later);
 * the models, the presets, and the export are KiCad's own code.
 *
 * Compiled against the common headers only: the schematic's and the board's tables both use it.
 */

#include "fields_table.h"

#include <common.h>
#include <string_utils.h>

#include <wx/translation.h>

#include <algorithm>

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


std::string columnKind( FIELDS_TABLE_DATA_MODEL_BASE& aModel, int aCol )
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
    if( aModel.ColIsItemIdentifier( aCol ) )
        return "name";
    if( aModel.ColIsItemProperty( aCol ) || name == wxS( "${SYMBOL_PARENT}" ) || name == wxS( "${SYMBOL_ROOT}" ) )
        return "property";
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


std::vector<std::string> keysOf( FIELDS_TABLE_DATA_MODEL_BASE& aModel, int aRow )
{
    std::vector<std::string> keys;

    for( const KIID_PATH& key : aModel.GetRowItemKeys( aRow ) )
        keys.push_back( utf8( key.AsString() ) );

    std::sort( keys.begin(), keys.end() );
    return keys;
}


/// The row whose items are exactly @a aKeys (rows move as collaborators edit; their items do not).
int rowOf( FIELDS_TABLE_DATA_MODEL_BASE& aModel, const json& aKeys )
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


/// @a aPresets has one of that name.
template <typename PRESET>
bool has( const std::vector<PRESET>& aPresets, const wxString& aName )
{
    return std::any_of( aPresets.begin(), aPresets.end(), [&]( const PRESET& p ) { return p.name == aName; } );
}


template <typename PRESET>
json byName( const std::vector<PRESET>& aPresets )
{
    json out = json::object();

    for( const PRESET& preset : aPresets )
        out[utf8( preset.name )] = preset;

    return out;
}


template <typename PRESET>
std::vector<PRESET> listed( const json& aState, const char* aKey )
{
    std::vector<PRESET> out;

    if( aState.contains( aKey ) && aState[aKey].is_object() )
    {
        for( const auto& [name, state] : aState[aKey].items() )
        {
            if( !state.is_object() )
                continue;

            PRESET preset = state.get<PRESET>();
            preset.name = wxString::FromUTF8( name );
            preset.readOnly = false;
            out.push_back( preset );
        }
    }

    return out;
}
} // namespace


namespace SHAREDCOPPER
{
void NameInsteadOfReference( BOM_PRESET& aPreset, const wxString& aName, const wxString& aLabel )
{
    // getBuiltInBomPresets() of KiCad's two library dialogs
    if( aPreset.sortField == GetDefaultFieldName( FIELD_T::REFERENCE, TRANSLATED ) )
        aPreset.sortField = aName;

    for( BOM_FIELD& field : aPreset.fieldsOrdered )
    {
        if( field.name == GetDefaultFieldName( FIELD_T::REFERENCE, UNTRANSLATED ) )
        {
            field.name = aName;
            field.label = aLabel;
            field.groupBy = false;
        }
    }
}


json BomPresetLists( const FIELDS_TABLE_BOM_SETTINGS& aSettings )
{
    return { { "bom", byName( aSettings.m_BomPresets ) }, { "formats", byName( aSettings.m_BomFmtPresets ) } };
}


void SetBomPresetLists( FIELDS_TABLE_BOM_SETTINGS& aSettings, const json& aLists )
{
    aSettings.m_BomPresets = listed<BOM_PRESET>( aLists, "bom" );
    aSettings.m_BomFmtPresets = listed<BOM_FMT_PRESET>( aLists, "formats" );
}


json FieldsTableError( const std::string& aWhy, int aIndex )
{
    json j = { { "ok", false }, { "error", aWhy } };

    if( aIndex >= 0 )
        j["index"] = aIndex;

    return j;
}


bool ParseBomPreset( const json& aJson, BOM_PRESET* aPreset, std::string* aError,
                     const FIELDS_TABLE_BOM_SETTINGS* aSettings, const std::vector<BOM_PRESET>& aBuiltIn )
{
    if( aJson.is_string() && aSettings )
    {
        wxString          name = wx( aJson.get<std::string>() );
        const BOM_PRESET* found = nullptr;

        for( const std::vector<BOM_PRESET>* presets : { &aBuiltIn, &aSettings->m_BomPresets } )
        {
            for( const BOM_PRESET& p : *presets )
            {
                if( p.name == name )
                    found = &p;
            }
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


bool ParseBomFormat( const json& aJson, BOM_FMT_PRESET* aFormat, std::string* aError )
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


json BomPresetsJson( const FIELDS_TABLE_BOM_SETTINGS& aSettings, const std::vector<BOM_PRESET>& aBuiltIn )
{
    // DIALOG_FIELDS_TABLE::loadDefaultBomPresets() and SetUserBomPresets(): KiCad's first, read-only
    json bom = json::array(), fmts = json::array();

    for( const BOM_PRESET& p : aBuiltIn )
    {
        json j = p;
        j["builtIn"] = true;
        bom.push_back( j );
    }

    for( const BOM_PRESET& p : aSettings.m_BomPresets )
        bom.push_back( json( p ) );

    for( const BOM_FMT_PRESET& p : BOM_FMT_PRESET::BuiltInPresets() )
    {
        json j = p;
        j["builtIn"] = true;
        fmts.push_back( j );
    }

    for( const BOM_FMT_PRESET& p : aSettings.m_BomFmtPresets )
        fmts.push_back( json( p ) );

    return { { "ok", true },
             { "bom", bom },
             { "formats", fmts },
             { "view", aSettings.m_BomSettings },
             { "format", aSettings.m_BomFmtSettings },
             { "fileName", utf8( aSettings.m_BomExportFileName ) } };
}


std::string BomPresetSave( FIELDS_TABLE_BOM_SETTINGS& aSettings, const json& aRequest )
{
    std::string err;
    const auto  taken = []( const wxString& aName )
    {
        return "'" + utf8( aName ) + "' is a built-in KiCad preset. Choose a different name.";
    };

    // DIALOG_FIELDS_TABLE's Save preset...: a preset of that name is replaced
    if( aRequest.contains( "bom" ) )
    {
        BOM_PRESET p;

        if( !ParseBomPreset( aRequest["bom"], &p, &err ) )
            return err;

        if( p.name.IsEmpty() )
            return "a preset needs a name";

        if( has( BOM_PRESET::BuiltInPresets(), p.name ) )
            return taken( p.name );

        p.readOnly = false;
        std::erase_if( aSettings.m_BomPresets, [&]( const BOM_PRESET& q ) { return q.name == p.name; } );
        aSettings.m_BomPresets.push_back( p );
    }
    else if( aRequest.contains( "format" ) )
    {
        BOM_FMT_PRESET p;

        if( !ParseBomFormat( aRequest["format"], &p, &err ) )
            return err;

        if( p.name.IsEmpty() )
            return "a preset needs a name";

        if( has( BOM_FMT_PRESET::BuiltInPresets(), p.name ) )
            return taken( p.name );

        p.readOnly = false;
        std::erase_if( aSettings.m_BomFmtPresets, [&]( const BOM_FMT_PRESET& q ) { return q.name == p.name; } );
        aSettings.m_BomFmtPresets.push_back( p );
    }
    else if( aRequest.contains( "deleteBom" ) )
    {
        wxString name = wx( aRequest.value( "deleteBom", std::string() ) );
        std::erase_if( aSettings.m_BomPresets, [&]( const BOM_PRESET& q ) { return q.name == name; } );
    }
    else if( aRequest.contains( "deleteFormat" ) )
    {
        wxString name = wx( aRequest.value( "deleteFormat", std::string() ) );
        std::erase_if( aSettings.m_BomFmtPresets, [&]( const BOM_FMT_PRESET& q ) { return q.name == name; } );
    }
    else
    {
        return "expected bom, format, deleteBom or deleteFormat";
    }

    return "";
}


bool FIELDS_TABLE_SESSION::AddField( const wxString& aName, const wxString& aLabel, bool aAddedByUser )
{
    FIELDS_TABLE_DATA_MODEL_BASE& model = Model();

    for( int col = 0; col < model.GetNumberCols(); col++ )
    {
        if( FieldNamesAreDuplicates( model.GetColFieldName( col ), aName ) )
            return false;
    }

    model.AddColumn( aName, aLabel, aAddedByUser );
    return true;
}


void FIELDS_TABLE_SESSION::AddMandatoryField( FIELD_T aId )
{
    AddField( GetDefaultFieldName( aId, UNTRANSLATED ), GetDefaultFieldName( aId, TRANSLATED ), false );
}


void FIELDS_TABLE_SESSION::ApplyPreset( const BOM_PRESET& aPreset )
{
    FIELDS_TABLE_DATA_MODEL_BASE& model = Model();
    BOM_PRESET                    preset = aPreset;

    // (an empty one is KiCad's "Default Editing")
    if( preset.fieldsOrdered.empty() )
    {
        for( const BOM_PRESET& p : BuiltInPresets() )
        {
            if( p.name == BOM_PRESET::DefaultEditing().name )
                preset = p;
        }
    }

    model.DisableRebuilds();
    model.ApplyBomPreset( preset );
    model.EnableRebuilds();
    model.RebuildRows();
}


std::string FIELDS_TABLE_SESSION::Start( const json& aRequest )
{
    // TransferDataToWindow(): the stored view first (the design's, or the one asked for)
    BOM_PRESET  preset = Settings().m_BomSettings;
    std::string err;

    if( aRequest.contains( "preset" ) && !aRequest["preset"].is_null()
        && !ParseBomPreset( aRequest["preset"], &preset, &err, &Settings(), BuiltInPresets() ) )
    {
        return err;
    }

    ApplyPreset( preset );
    return SetScope( aRequest );
}


json FIELDS_TABLE_SESSION::View()
{
    FIELDS_TABLE_DATA_MODEL_BASE& model = Model();
    json                          cols = json::array();
    const int                     ncols = model.GetNumberCols();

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
        if( IsRowCollapsed( RowState( row ) )
            && std::ranges::any_of( keysOf( model, row ), [&]( const std::string& aKey ) { return m_open.contains( aKey ); } ) )
        {
            model.ExpandCollapseRow( row );
        }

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

        json r = { { "keys", keysOf( model, row ) }, { "state", stateName( RowState( row ) ) }, { "cells", cells } };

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
             { "symbols", Count() },
             { "fieldCaseConflicts", Conflicts() } };
}


/// As the dialog's handler for it does; KiCad's message when the dialog refuses it.
std::string FIELDS_TABLE_SESSION::doAction( const json& aAction )
{
    FIELDS_TABLE_DATA_MODEL_BASE& model = Model();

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
        {
            model.RevertRow( row );
        }
        else
        {
            const std::vector<std::string> keys = keysOf( model, row );
            const bool open = std::ranges::any_of( keys, [&]( const std::string& aKey ) { return m_open.contains( aKey ); } );

            for( const std::string& key : keys )
            {
                if( open )
                    m_open.erase( key );
                else
                    m_open.insert( key );
            }
        }

        return "";
    }

    if( what == "preset" )
    {
        BOM_PRESET  preset;
        std::string err;

        if( !ParseBomPreset( arg, &preset, &err, &Settings(), BuiltInPresets() ) )
            return err;

        ApplyPreset( preset );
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

        AddField( name, GetGeneratedFieldDisplayName( name ), true );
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
        return SetScope( arg );
    }
    else
    {
        return "unknown action '" + what + "'";
    }

    return "";
}


json FIELDS_TABLE_SESSION::Do( const std::string& aActionsJson )
{
    json req = json::parse( aActionsJson, nullptr, false );

    if( !req.is_object() || !req.contains( "do" ) || !req["do"].is_array() )
        return FieldsTableError( "expected {\"do\": [actions]}" );

    FIELDS_TABLE_DATA_MODEL_BASE& model = Model();
    std::string                   err;
    int                           failed = -1;

    model.DisableRebuilds();

    for( size_t i = 0; i < req["do"].size() && err.empty(); i++ )
    {
        try
        {
            err = doAction( req["do"][i] );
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
    return err.empty() ? View() : FieldsTableError( err, failed );
}


json FIELDS_TABLE_SESSION::Export( const std::string& aFormatJson )
{
    BOM_FMT_PRESET fmt;
    std::string    err;
    json           in = json::parse( aFormatJson, nullptr, false );

    if( !ParseBomFormat( in, &fmt, &err ) )
        return FieldsTableError( err );

    // DIALOG_FIELDS_TABLE::PreviewRefresh()
    FIELDS_TABLE_DATA_MODEL_BASE& model = Model();
    bool                          include = model.GetIncludeExcludedFromBOM();

    model.SetIncludeExcludedFromBOM( !ExportsBom() );
    model.RebuildRows();
    std::string text = utf8( model.Export( fmt ) );

    if( include != model.GetIncludeExcludedFromBOM() )
    {
        model.SetIncludeExcludedFromBOM( include );
        model.RebuildRows();
    }

    return { { "ok", true }, { "text", text } };
}
} // namespace SHAREDCOPPER
